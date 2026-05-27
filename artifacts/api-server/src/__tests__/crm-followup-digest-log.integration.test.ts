import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Integration test: the new admin readout for the CRM follow-up digest
 * (Task #630).
 *
 * Validates two contracts the code review flagged as critical:
 *
 *   1. `runFollowupDigest` persists ALL outcomes (sent / send_failed /
 *      skipped_no_email / skipped_email_disabled_org), not just
 *      successful sends. Without this, the admin readout cannot answer
 *      "why didn't user X get the email?".
 *
 *   2. `listFollowupDigestLog` aggregates the per-row log into per-day
 *      buckets correctly (status breakdown + sent/failed/skipped totals)
 *      and is tenant-scoped — an admin from one org never sees another
 *      org's rows.
 */

// SMTP transport: succeed for everyone except a sentinel address so we
// can also verify the `send_failed` persistence path.
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(
    async (msg: { to: string | string[]; subject: string; text: string }) => {
      const to = Array.isArray(msg.to) ? msg.to : [msg.to];
      // Bounce anything addressed to the sentinel inbox.
      if (to.some(t => t.includes("bounce@"))) return false;
      return true;
    },
  ),
}));

const TAG = `__cfd_log__${process.pid}`;
let orgA = 0;
let orgB = 0;
const userIds: number[] = [];
let prevEmailEnabled: boolean | null = null;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function seedUser(
  username: string,
  email: string | null,
  orgId: number,
): Promise<number> {
  const r = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, email, role, org_id, is_active)
    VALUES (${username}, 'x', ${username}, ${email}, 'sales_rep', ${orgId}, true)
    RETURNING id
  `);
  const id = Number((r.rows[0] as { id: number }).id);
  userIds.push(id);
  return id;
}

async function seedOverdueTask(
  userId: number,
  orgId: number,
  title: string,
): Promise<void> {
  await exec(sql`
    INSERT INTO crm_tasks (org_id, task_title, task_type, priority, status,
                           due_date, assigned_to, created_at, updated_at)
    VALUES (${orgId}, ${title}, 'call', 'high', 'overdue',
            NOW() - INTERVAL '1 day', ${userId}, NOW(), NOW())
  `);
}

beforeAll(async () => {
  await import("../app");

  // FK target — auth_users.org_id REFERENCES auth_organizations.id, so
  // seed the two test orgs (with auto-generated ids) before any user
  // inserts. `short_code` is unique and capped, so derive a short
  // suffix from the PID-tagged TAG.
  const shortBase = (TAG.replace(/[^A-Za-z0-9]/g, "").slice(-6) || "cfd").toUpperCase();
  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgA`}, ${`${shortBase}A`.slice(0, 12)}, true)
    RETURNING id
  `);
  orgA = Number((oa.rows[0] as { id: number }).id);
  const ob = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgB`}, ${`${shortBase}B`.slice(0, 12)}, true)
    RETURNING id
  `);
  orgB = Number((ob.rows[0] as { id: number }).id);

  // The log table is lazily created on the first `runFollowupDigest`
  // call via `ensureLogTable`. The seeding helpers in this suite
  // INSERT into it directly, so trigger one no-op run first to make
  // sure DDL has executed.
  const { runFollowupDigest, __resetLogTableReadyForTests } = await import(
    "../services/crm/followupDigestService"
  );
  __resetLogTableReadyForTests();
  await runFollowupDigest();

  // `isEmailNotificationsEnabled()` reads the singleton `settings` row
  // for the global on/off switch. The dev DB used by tests has it
  // OFF, which would short-circuit every send to
  // `skipped_email_disabled_org` and prevent us from exercising the
  // sent / send_failed / skipped_no_email branches. Save the prior
  // value and force it on for the duration of the suite.
  const prev = await pool.query(
    `SELECT enable_email_notifications AS v FROM settings ORDER BY id LIMIT 1`,
  );
  prevEmailEnabled = prev.rows[0]?.v ?? null;
  await pool.query(
    `UPDATE settings SET enable_email_notifications = true
       WHERE id = (SELECT id FROM settings ORDER BY id LIMIT 1)`,
  );
});

beforeEach(async () => {
  // Clear our test rows from any previous run within the same suite.
  await pool.query(
    `DELETE FROM crm_followup_digest_log WHERE org_id IN ($1, $2)`,
    [orgA, orgB],
  );
  if (userIds.length > 0) {
    await pool.query(
      `DELETE FROM crm_tasks WHERE assigned_to = ANY($1::int[])`,
      [userIds],
    );
  }
});

afterAll(async () => {
  await pool.query(
    `DELETE FROM crm_followup_digest_log WHERE org_id IN ($1, $2)`,
    [orgA, orgB],
  );
  if (userIds.length > 0) {
    await pool.query(
      `DELETE FROM crm_tasks WHERE assigned_to = ANY($1::int[])`,
      [userIds],
    );
    await pool.query(
      `DELETE FROM auth_users WHERE id = ANY($1::int[])`,
      [userIds],
    );
  }
  await pool.query(
    `DELETE FROM auth_organizations WHERE id IN ($1, $2)`,
    [orgA, orgB],
  );
  if (prevEmailEnabled !== null) {
    await pool.query(
      `UPDATE settings SET enable_email_notifications = $1
         WHERE id = (SELECT id FROM settings ORDER BY id LIMIT 1)`,
      [prevEmailEnabled],
    );
  }
});

describe("CRM follow-up digest: admin log readout", () => {
  it("persists every outcome (sent / send_failed / skipped_no_email) so the readout can explain misses", async () => {
    const { runFollowupDigest, listFollowupDigestLog } = await import(
      "../services/crm/followupDigestService"
    );

    const goodUser = await seedUser(
      `${TAG}-good`,
      `${TAG.toLowerCase()}-good@test.local`,
      orgA,
    );
    const bouncedUser = await seedUser(
      `${TAG}-bounce`,
      `${TAG.toLowerCase()}-bounce@bounce.local`,
      orgA,
    );
    const noEmailUser = await seedUser(`${TAG}-noemail`, null, orgA);

    await seedOverdueTask(goodUser, orgA, `${TAG} good task`);
    await seedOverdueTask(bouncedUser, orgA, `${TAG} bounced task`);
    await seedOverdueTask(noEmailUser, orgA, `${TAG} no-email task`);

    const summary = await runFollowupDigest({ force: true });
    const ourResults = summary.results.filter(
      r => r.userId === goodUser || r.userId === bouncedUser || r.userId === noEmailUser,
    );
    expect(ourResults.length).toBe(3);
    // Sanity: each of our three users got the expected outcome.
    const byUserStatus = new Map(ourResults.map(r => [r.userId, r.status]));
    expect(byUserStatus.get(goodUser)).toBe("sent");
    expect(byUserStatus.get(bouncedUser)).toBe("send_failed");
    expect(byUserStatus.get(noEmailUser)).toBe("skipped_no_email");

    const entries = await listFollowupDigestLog(orgA, 7);
    expect(entries.length).toBeGreaterThan(0);
    const today = entries[0]!;

    // All three users have a row persisted for today (one per status).
    expect(today.sentCount).toBeGreaterThanOrEqual(1);
    expect(today.failedCount).toBeGreaterThanOrEqual(1);
    expect(today.skippedCount).toBeGreaterThanOrEqual(1);
    expect(today.totalRecipients).toBeGreaterThanOrEqual(3);
    expect(today.statusBreakdown["sent"]).toBeGreaterThanOrEqual(1);
    expect(today.statusBreakdown["send_failed"]).toBeGreaterThanOrEqual(1);
    expect(today.statusBreakdown["skipped_no_email"]).toBeGreaterThanOrEqual(1);

    // Confirm the underlying rows exist for each of our seeded users.
    const dbRows = await pool.query(
      `SELECT user_id, status FROM crm_followup_digest_log
        WHERE org_id = $1 AND user_id = ANY($2::int[])`,
      [orgA, [goodUser, bouncedUser, noEmailUser]],
    );
    const byUser = new Map<number, string>(
      dbRows.rows.map((r: { user_id: number; status: string }) => [
        Number(r.user_id),
        r.status,
      ]),
    );
    expect(byUser.get(goodUser)).toBe("sent");
    expect(byUser.get(bouncedUser)).toBe("send_failed");
    expect(byUser.get(noEmailUser)).toBe("skipped_no_email");
  });

  it("upserts a previously-failed row to 'sent' on a successful retry", async () => {
    const { runFollowupDigest, listFollowupDigestLog } = await import(
      "../services/crm/followupDigestService"
    );

    // Seed a row directly as if a previous run had failed.
    const retryUser = await seedUser(
      `${TAG}-retry`,
      `${TAG.toLowerCase()}-retry@test.local`,
      orgA,
    );
    await seedOverdueTask(retryUser, orgA, `${TAG} retry task`);
    const today = new Date().toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO crm_followup_digest_log
         (digest_date, org_id, user_id, overdue_count, upcoming_count, status)
       VALUES ($1::date, $2, $3, 1, 0, 'send_failed')`,
      [today, orgA, retryUser],
    );

    // Now run the digest — sendMail will succeed for this address.
    await runFollowupDigest({ force: true });

    const entries = await listFollowupDigestLog(orgA, 1);
    const todayEntry = entries[0]!;
    expect(todayEntry.statusBreakdown["sent"]).toBeGreaterThanOrEqual(1);

    const r = await pool.query(
      `SELECT status FROM crm_followup_digest_log
        WHERE org_id = $1 AND user_id = $2 AND digest_date = $3::date`,
      [orgA, retryUser, today],
    );
    expect((r.rows[0] as { status: string }).status).toBe("sent");
  });

  it("per-user drill-down (Task #643) returns name/email and respects tenant scoping + date filter", async () => {
    const {
      runFollowupDigest,
      listFollowupDigestLogByUser,
    } = await import("../services/crm/followupDigestService");

    const sentUser = await seedUser(
      `${TAG}-byuser-sent`,
      `${TAG.toLowerCase()}-byuser-sent@test.local`,
      orgA,
    );
    const bouncedUser = await seedUser(
      `${TAG}-byuser-bounce`,
      `${TAG.toLowerCase()}-byuser-bounce@bounce.local`,
      orgA,
    );
    const noEmailUser = await seedUser(`${TAG}-byuser-noemail`, null, orgA);
    const otherOrgUser = await seedUser(
      `${TAG}-byuser-otherorg`,
      `${TAG.toLowerCase()}-byuser-otherorg@test.local`,
      orgB,
    );

    await seedOverdueTask(sentUser, orgA, `${TAG} byuser sent task`);
    await seedOverdueTask(bouncedUser, orgA, `${TAG} byuser bounced task`);
    await seedOverdueTask(noEmailUser, orgA, `${TAG} byuser no-email task`);
    await seedOverdueTask(otherOrgUser, orgB, `${TAG} byuser other-org task`);

    await runFollowupDigest({ force: true });

    const today = new Date().toISOString().slice(0, 10);
    const rows = await listFollowupDigestLogByUser(orgA, { digestDate: today });
    const ourRows = rows.filter(r =>
      [sentUser, bouncedUser, noEmailUser].includes(r.userId),
    );
    expect(ourRows.length).toBe(3);

    const byUser = new Map(ourRows.map(r => [r.userId, r]));
    expect(byUser.get(sentUser)?.status).toBe("sent");
    expect(byUser.get(sentUser)?.email).toContain("byuser-sent");
    expect(byUser.get(sentUser)?.fullName).toContain("byuser-sent");
    expect(byUser.get(bouncedUser)?.status).toBe("send_failed");
    expect(byUser.get(noEmailUser)?.status).toBe("skipped_no_email");
    expect(byUser.get(noEmailUser)?.email).toBeNull();

    // Tenant scoping: org A's per-user readout never includes orgB's user.
    expect(rows.find(r => r.userId === otherOrgUser)).toBeUndefined();

    // Date filter rejects malformed input.
    await expect(
      listFollowupDigestLogByUser(orgA, { digestDate: "2026-1-1" }),
    ).rejects.toThrow(/YYYY-MM-DD/);

    // Without a digestDate, the windowed lookup still returns our rows.
    const windowed = await listFollowupDigestLogByUser(orgA, { days: 1 });
    expect(windowed.some(r => r.userId === sentUser && r.status === "sent")).toBe(
      true,
    );
  });

  it("is tenant-scoped: org A's readout never includes org B's rows", async () => {
    const { listFollowupDigestLog } = await import(
      "../services/crm/followupDigestService"
    );

    const userInA = await seedUser(
      `${TAG}-ten-a`,
      `${TAG.toLowerCase()}-ten-a@test.local`,
      orgA,
    );
    const userInB = await seedUser(
      `${TAG}-ten-b`,
      `${TAG.toLowerCase()}-ten-b@test.local`,
      orgB,
    );
    const today = new Date().toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO crm_followup_digest_log
         (digest_date, org_id, user_id, overdue_count, upcoming_count, status)
       VALUES ($1::date, $2, $3, 5, 1, 'sent'),
              ($1::date, $4, $5, 9, 2, 'sent')`,
      [today, orgA, userInA, orgB, userInB],
    );

    const aEntries = await listFollowupDigestLog(orgA, 1);
    const bEntries = await listFollowupDigestLog(orgB, 1);

    expect(aEntries.length).toBe(1);
    expect(bEntries.length).toBe(1);
    expect(aEntries[0]!.totalRecipients).toBe(1);
    expect(aEntries[0]!.overdueTotal).toBe(5);
    expect(bEntries[0]!.totalRecipients).toBe(1);
    expect(bEntries[0]!.overdueTotal).toBe(9);

    // Cross-check: the raw DB rows for each org are disjoint.
    const aRows = await pool.query(
      `SELECT user_id FROM crm_followup_digest_log WHERE org_id = $1`,
      [orgA],
    );
    const bRows = await pool.query(
      `SELECT user_id FROM crm_followup_digest_log WHERE org_id = $1`,
      [orgB],
    );
    const aUserIds = new Set(
      aRows.rows.map((r: { user_id: number }) => Number(r.user_id)),
    );
    const bUserIds = new Set(
      bRows.rows.map((r: { user_id: number }) => Number(r.user_id)),
    );
    expect(aUserIds.has(userInA)).toBe(true);
    expect(aUserIds.has(userInB)).toBe(false);
    expect(bUserIds.has(userInB)).toBe(true);
    expect(bUserIds.has(userInA)).toBe(false);
  });
});
