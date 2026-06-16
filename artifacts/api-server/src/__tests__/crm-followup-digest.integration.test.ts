import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

/**
 * End-to-end integration tests for the daily follow-up digest (Task #589).
 *
 * The unit suite in `crm-followup-digest.test.ts` only exercises the pure
 * renderer. This suite drives `runFollowupDigest()` against a real Postgres
 * so the SQL in `loadDigestPayloads`, the lazy `crm_followup_digest_log`
 * table init, and the `settings.enable_email_notifications` honour are all
 * covered. Mirrors the style of `finance-override-digest.integration.test.ts`.
 *
 * Stub the SMTP transport so `runFollowupDigest` actually reaches the per-user
 * branch instead of short-circuiting on missing email config. We also assert
 * on the spy to verify which recipients were actually emailed.
 */
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async () => true),
  getMailTransport: () => null,
}));

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  runFollowupDigest,
  ensureNotificationPrefsTable,
  __resetLogTableReadyForTests,
} from "../services/crm/followupDigestService";
import { sendMail } from "../services/email";
import type { MailMessage } from "../services/email";

function recipientsOf(spy: ReturnType<typeof vi.mocked<typeof sendMail>>): string[] {
  return spy.mock.calls.map(([msg]: [MailMessage]) => msg.to as string);
}

const TAG = `__fudtest__${process.pid}`;
const SHORT_A = `fudA${process.pid}`.slice(0, 20);
const SHORT_B = `fudB${process.pid}`.slice(0, 20);

let orgAId = 0;
let orgBId = 0;
let branchAId = 0;
let branchBId = 0;

let userAId = 0; // org A, has email + overdue task -> should receive digest
let userBId = 0; // org B, has email + overdue task -> should receive digest
let userCId = 0; // org A, NO email + overdue task  -> skipped_no_email
let userDId = 0; // org A, has email but ONLY upcoming -> not in payloads at all
let userEId = 0; // org A, has email + overdue, opted out -> skipped_user_opted_out

const userAEmail = `${TAG}-userA@example.com`;
const userBEmail = `${TAG}-userB@example.com`;
const userDEmail = `${TAG}-userD@example.com`;
const userEEmail = `${TAG}-userE@example.com`;

let accountAId = 0;
let accountBId = 0;

// Snapshot of the existing settings row (if any) so we can restore the
// `enable_email_notifications` flag at the end. Other integration tests in
// the same fork share this single global table.
let originalEmailNotifEnabled: boolean | null = null;
let settingsRowExisted = false;

interface IdRow {
  id: number | string;
}
interface SettingsFlagRow {
  v: boolean | null;
}

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

function pickInsertedId(rows: readonly Record<string, unknown>[]): number {
  const row = rows[0] as unknown as IdRow;
  return Number(row.id);
}

async function captureSettingsState() {
  const tbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='settings'
  `);
  if (tbl.rows.length === 0) return; // schema not migrated; nothing to do
  const r = await db.execute(sql`
    SELECT enable_email_notifications AS v FROM settings ORDER BY id LIMIT 1
  `);
  if (r.rows.length === 0) {
    settingsRowExisted = false;
    return;
  }
  settingsRowExisted = true;
  const row = r.rows[0] as unknown as SettingsFlagRow;
  originalEmailNotifEnabled = row.v;
}

async function setEmailNotificationsEnabled(value: boolean) {
  // `isEmailNotificationsEnabled` reads the lowest-id row; set that one. If
  // none exists, insert one so toggling has an effect.
  const r = await db.execute(sql`SELECT id FROM settings ORDER BY id LIMIT 1`);
  if (r.rows.length === 0) {
    await db.execute(sql`
      INSERT INTO settings (enable_email_notifications) VALUES (${value})
    `);
  } else {
    const id = pickInsertedId(r.rows);
    await db.execute(sql`
      UPDATE settings SET enable_email_notifications = ${value} WHERE id = ${id}
    `);
  }
}

async function restoreSettingsState() {
  if (!settingsRowExisted) {
    // We may have inserted a row during the disabled-flag test; reset the
    // flag on whatever row exists back to the schema default so we don't
    // leak state into sibling tests in the same fork.
    const r = await db.execute(sql`SELECT id FROM settings ORDER BY id LIMIT 1`);
    if (r.rows.length > 0) {
      const id = pickInsertedId(r.rows);
      await db.execute(sql`
        UPDATE settings SET enable_email_notifications = true WHERE id = ${id}
      `);
    }
    return;
  }
  await setEmailNotificationsEnabled(originalEmailNotifEnabled !== false);
}

beforeAll(async () => {
  await captureSettingsState();

  // Make sure the email-notifications flag is enabled for the seed/happy
  // path (matches the schema default but the row may have been flipped by
  // a previous test run).
  await setEmailNotificationsEnabled(true);

  // Two organisations.
  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgA`}, ${SHORT_A}, true) RETURNING id
  `);
  orgAId = pickInsertedId(oa.rows);

  const ob = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgB`}, ${SHORT_B}, true) RETURNING id
  `);
  orgBId = pickInsertedId(ob.rows);

  // One branch per org.
  const ba = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgAId}, ${`${TAG}-brA`}, ${`${TAG} branch A`}, 'branch', true)
    RETURNING id
  `);
  branchAId = pickInsertedId(ba.rows);

  const bb = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgBId}, ${`${TAG}-brB`}, ${`${TAG} branch B`}, 'branch', true)
    RETURNING id
  `);
  branchBId = pickInsertedId(bb.rows);

  // userA: org A, has email + overdue + upcoming
  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgAId}, ${`${TAG}-userA`}, 'x', 'Asha Patel', ${userAEmail}, 'sales_rep', ${branchAId}, true)
    RETURNING id
  `);
  userAId = pickInsertedId(ua.rows);

  // userB: org B, has email + overdue
  const ub = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgBId}, ${`${TAG}-userB`}, 'x', 'Bilal Rao', ${userBEmail}, 'sales_rep', ${branchBId}, true)
    RETURNING id
  `);
  userBId = pickInsertedId(ub.rows);

  // userC: org A, NO email + overdue -> skipped_no_email
  const uc = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgAId}, ${`${TAG}-userC`}, 'x', 'Chitra No-Email', 'sales_rep', ${branchAId}, true)
    RETURNING id
  `);
  userCId = pickInsertedId(uc.rows);

  // userD: org A, has email but only an upcoming task (no overdue) -> not in payloads
  const ud = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgAId}, ${`${TAG}-userD`}, 'x', 'Dev Quiet', ${userDEmail}, 'sales_rep', ${branchAId}, true)
    RETURNING id
  `);
  userDId = pickInsertedId(ud.rows);

  // userE: org A, has email + overdue, but opts out of the digest via
  // user_notification_prefs.followup_digest_email = false (Task #636).
  const ue = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgAId}, ${`${TAG}-userE`}, 'x', 'Eve Optout', ${userEEmail}, 'sales_rep', ${branchAId}, true)
    RETURNING id
  `);
  userEId = pickInsertedId(ue.rows);

  // Account in each org so the renderer has a populated entity name on the
  // overdue rows (also exercises the LEFT JOIN org-scoping).
  const accA = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, account_name, assigned_to, created_by, updated_by)
    VALUES (${orgAId}, ${branchAId}, ${`${TAG}-acctA`}, ${userAId}, ${userAId}, ${userAId})
    RETURNING id
  `);
  accountAId = pickInsertedId(accA.rows);

  const accB = await exec(sql`
    INSERT INTO crm_accounts (org_id, branch_id, account_name, assigned_to, created_by, updated_by)
    VALUES (${orgBId}, ${branchBId}, ${`${TAG}-acctB`}, ${userBId}, ${userBId}, ${userBId})
    RETURNING id
  `);
  accountBId = pickInsertedId(accB.rows);

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const inThreeDays = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();

  // Overdue task for userA + an upcoming task too (to verify upcoming pull).
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, priority, status, due_date, account_id, assigned_to, created_by)
    VALUES (${orgAId}, ${branchAId}, ${`${TAG}-A-overdue`}, 'follow_up', 'high', 'overdue', ${yesterday}::timestamptz, ${accountAId}, ${userAId}, ${userAId})
  `);
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, priority, status, due_date, account_id, assigned_to, created_by)
    VALUES (${orgAId}, ${branchAId}, ${`${TAG}-A-upcoming`}, 'call', 'medium', 'pending', ${inThreeDays}::timestamptz, ${accountAId}, ${userAId}, ${userAId})
  `);

  // Overdue task for userB.
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, priority, status, due_date, account_id, assigned_to, created_by)
    VALUES (${orgBId}, ${branchBId}, ${`${TAG}-B-overdue`}, 'follow_up', 'urgent', 'overdue', ${yesterday}::timestamptz, ${accountBId}, ${userBId}, ${userBId})
  `);

  // Overdue task for userC (no email).
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, priority, status, due_date, assigned_to, created_by)
    VALUES (${orgAId}, ${branchAId}, ${`${TAG}-C-overdue`}, 'follow_up', 'high', 'overdue', ${yesterday}::timestamptz, ${userCId}, ${userCId})
  `);

  // userD: ONLY an upcoming task -> excluded by the (overdue) membership
  // sub-select in `loadDigestPayloads`, so they should not appear at all.
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, priority, status, due_date, assigned_to, created_by)
    VALUES (${orgAId}, ${branchAId}, ${`${TAG}-D-upcoming`}, 'call', 'medium', 'pending', ${inThreeDays}::timestamptz, ${userDId}, ${userDId})
  `);

  // userE: overdue task — but they are opted out of the digest via
  // user_notification_prefs (Task #636).
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, priority, status, due_date, assigned_to, created_by)
    VALUES (${orgAId}, ${branchAId}, ${`${TAG}-E-overdue`}, 'follow_up', 'high', 'overdue', ${yesterday}::timestamptz, ${userEId}, ${userEId})
  `);

  // Belt-and-braces: clear the lazy-init cache so that `ensureLogTable`
  // re-issues the CREATE TABLE IF NOT EXISTS in this fork, in case a
  // sibling test imported the module before us.
  __resetLogTableReadyForTests();

  // Make sure the prefs table exists, then opt userE out. ON CONFLICT
  // keeps this idempotent in case a sibling spec also seeded a row.
  await ensureNotificationPrefsTable();
  await exec(sql`
    INSERT INTO user_notification_prefs (user_id, followup_digest_email, updated_at)
    VALUES (${userEId}, FALSE, NOW())
    ON CONFLICT (user_id) DO UPDATE
       SET followup_digest_email = EXCLUDED.followup_digest_email,
           updated_at = NOW()
  `);
});

afterAll(async () => {
  // Clean up in dependency order. Restrict everything by the seeded TAG /
  // ids so we never touch unrelated data.
  await pool.query(`DELETE FROM crm_followup_digest_log WHERE user_id = ANY($1::int[])`, [
    [userAId, userBId, userCId, userDId, userEId],
  ]);
  await pool.query(`DELETE FROM user_notification_prefs WHERE user_id = ANY($1::int[])`, [
    [userAId, userBId, userCId, userDId, userEId],
  ]);
  await pool.query(`DELETE FROM crm_tasks WHERE org_id = ANY($1::int[])`, [
    [orgAId, orgBId],
  ]);
  await pool.query(`DELETE FROM crm_accounts WHERE org_id = ANY($1::int[])`, [
    [orgAId, orgBId],
  ]);
  await pool.query(`DELETE FROM auth_users WHERE id = ANY($1::int[])`, [
    [userAId, userBId, userCId, userDId, userEId],
  ]);
  await pool.query(`DELETE FROM auth_branches WHERE id = ANY($1::int[])`, [
    [branchAId, branchBId],
  ]);
  await pool.query(`DELETE FROM auth_organizations WHERE id = ANY($1::int[])`, [
    [orgAId, orgBId],
  ]);

  await restoreSettingsState();
});

describe("runFollowupDigest end-to-end against real Postgres", () => {
  // Single shared "today" so the idempotency-key (UTC date) lines up across
  // both the first and the second invocation in this suite. Picking a fixed
  // `now` also avoids a flake at midnight UTC.
  const now = new Date();

  it("first run sends one email per (user, org) with overdue tasks", async () => {
    const sendSpy = vi.mocked(sendMail);
    sendSpy.mockClear();

    const summary = await runFollowupDigest({ now });

    const ours = summary.results.filter(r =>
      [userAId, userBId, userCId, userDId, userEId].includes(r.userId),
    );
    const byUser = new Map(ours.map(r => [`${r.userId}:${r.orgId}`, r]));

    // userA in orgA -> sent
    const a = byUser.get(`${userAId}:${orgAId}`);
    expect(a?.status).toBe("sent");
    expect(a?.overdueCount).toBe(1);
    expect(a?.upcomingCount).toBe(1); // upcoming task within the lookahead

    // userB in orgB -> sent
    const b = byUser.get(`${userBId}:${orgBId}`);
    expect(b?.status).toBe("sent");
    expect(b?.overdueCount).toBe(1);
    expect(b?.upcomingCount).toBe(0);

    // userC has overdue but no email -> skipped_no_email, no send
    const c = byUser.get(`${userCId}:${orgAId}`);
    expect(c?.status).toBe("skipped_no_email");

    // userD has only an upcoming task and is filtered out by the overdue
    // membership sub-select, so they don't appear in the results at all.
    expect(byUser.has(`${userDId}:${orgAId}`)).toBe(false);

    // userE has overdue + email but opted out -> skipped_user_opted_out
    // (Task #636). The org-wide email-notifications flag is on for this
    // run, so the per-user opt-out is the reason we skip.
    const e = byUser.get(`${userEId}:${orgAId}`);
    expect(e?.status).toBe("skipped_user_opted_out");
    expect(e?.overdueCount).toBe(1);

    // Confirm exactly the two valid recipients were emailed (and not
    // the opted-out user).
    const recipients = recipientsOf(sendSpy);
    expect(recipients).toContain(userAEmail);
    expect(recipients).toContain(userBEmail);
    expect(recipients).not.toContain(userDEmail);
    expect(recipients).not.toContain(userEEmail);
    // We should not have emailed userC (no email on file).
    expect(
      recipients.filter(r => r === userAEmail || r === userBEmail).length,
    ).toBe(2);

    // Idempotency log:
    //   - sent rows for A and B
    //   - a `skipped_no_email` row for C (so admins can later answer
    //     "why didn't user X get the email today?")
    //   - NO row for D (excluded from payloads entirely)
    //   - NO row for E (opted out — Task #636 — so they can flip the
    //     toggle back on tomorrow and still receive the next digest)
    const log = await pool.query(
      `SELECT user_id, org_id, status, overdue_count
         FROM crm_followup_digest_log
        WHERE user_id = ANY($1::int[]) AND digest_date = $2::date
        ORDER BY user_id`,
      [[userAId, userBId, userCId, userDId, userEId], now.toISOString().slice(0, 10)],
    );
    const logged = log.rows.map(r => ({
      userId: Number(r.user_id),
      orgId: Number(r.org_id),
      status: r.status as string,
    }));
    expect(logged).toHaveLength(3);
    expect(logged).toContainEqual({ userId: userAId, orgId: orgAId, status: "sent" });
    expect(logged).toContainEqual({ userId: userBId, orgId: orgBId, status: "sent" });
    expect(logged).toContainEqual({ userId: userCId, orgId: orgAId, status: "skipped_no_email" });
    expect(logged.find(l => l.userId === userDId)).toBeUndefined();
    expect(logged.find(l => l.userId === userEId)).toBeUndefined();
  });

  it("second invocation on the same UTC day is a no-op (skipped_already_sent)", async () => {
    const sendSpy = vi.mocked(sendMail);
    sendSpy.mockClear();

    const summary = await runFollowupDigest({ now });

    const ours = summary.results.filter(r =>
      [userAId, userBId].includes(r.userId),
    );
    const byUser = new Map(ours.map(r => [`${r.userId}:${r.orgId}`, r]));

    expect(byUser.get(`${userAId}:${orgAId}`)?.status).toBe("skipped_already_sent");
    expect(byUser.get(`${userBId}:${orgBId}`)?.status).toBe("skipped_already_sent");

    // No new emails should have been sent for our test users.
    const recipients = recipientsOf(sendSpy);
    expect(recipients).not.toContain(userAEmail);
    expect(recipients).not.toContain(userBEmail);

    // Log should still have exactly the two rows from the first run, no
    // duplicates inserted by the second invocation.
    const log = await pool.query(
      `SELECT COUNT(*)::int AS c FROM crm_followup_digest_log
        WHERE user_id = ANY($1::int[]) AND digest_date = $2::date`,
      [[userAId, userBId], now.toISOString().slice(0, 10)],
    );
    expect(log.rows[0].c).toBe(2);
  });

  it("when settings.enable_email_notifications is false, no emails are sent — and the hospital-wide flag trumps per-user opt-outs", async () => {
    const sendSpy = vi.mocked(sendMail);
    sendSpy.mockClear();

    await setEmailNotificationsEnabled(false);
    try {
      // Use `force: true` so we exercise the email-disabled guard rather
      // than the same-day idempotency log we already populated above.
      const summary = await runFollowupDigest({ now, force: true });

      const ours = summary.results.filter(r =>
        [userAId, userBId, userCId, userEId].includes(r.userId),
      );
      // Every payload-bearing user should be marked skipped because the
      // hospital-wide flag is off — including userE who is also
      // individually opted out. The hospital-wide kill-switch is
      // checked first in `runFollowupDigest`, so it wins over the
      // per-user pref and the result reads `skipped_email_disabled_org`
      // (Task #636 acceptance: "the hospital-wide flag still trumps
      // individual preferences when disabled").
      for (const r of ours) {
        expect(r.status).toBe("skipped_email_disabled_org");
      }
      const byUser = new Map(ours.map(r => [`${r.userId}:${r.orgId}`, r]));
      expect(byUser.get(`${userAId}:${orgAId}`)?.status).toBe(
        "skipped_email_disabled_org",
      );
      expect(byUser.get(`${userBId}:${orgBId}`)?.status).toBe(
        "skipped_email_disabled_org",
      );
      // userE is opted out, but the org-wide gate fires first.
      expect(byUser.get(`${userEId}:${orgAId}`)?.status).toBe(
        "skipped_email_disabled_org",
      );

      const recipients = recipientsOf(sendSpy);
      expect(recipients).not.toContain(userAEmail);
      expect(recipients).not.toContain(userBEmail);
      expect(recipients).not.toContain(userEEmail);
    } finally {
      await setEmailNotificationsEnabled(true);
    }
  });
});
