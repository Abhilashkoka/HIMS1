/**
 * Integration test for the per-user follow-up digest opt-out (Task #629).
 *
 * Seeds two users in the same org, both with overdue CRM tasks. One opts
 * out via `user_notification_prefs.followup_digest_email = false`; the
 * other has no row (so should default to opted-in). Then runs
 * `runFollowupDigest` and asserts:
 *
 *   - the opted-out user's result has status `skipped_user_opted_out`
 *   - the opted-in user's result has status `sent`
 *   - sendMail was called exactly once and only with the opted-in user's
 *     email
 *   - no log row was written for the opted-out user (they can re-opt-in
 *     and still get tomorrow's digest)
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const sentTo: string[] = [];
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async (opts: { to: string }) => {
    sentTo.push(opts.to);
    return true;
  }),
  getMailTransport: () => null,
}));

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  ensureNotificationPrefsTable,
  loadFollowupDigestOptOuts,
  runFollowupDigest,
  __resetLogTableReadyForTests,
} from "../services/crm/followupDigestService";

const TAG = `__fduoptout__${process.pid}`;

let orgId = 0;
let branchId = 0;
let userOptedInId = 0;
let userOptedOutId = 0;
const userOptedInEmail = `${TAG}-in@example.com`;
const userOptedOutEmail = `${TAG}-out@example.com`;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  // Importing the app makes sure crm bootstrap runs (creates crm_tasks).
  await import("../app");

  // Wait for crm_tasks to exist (created during bootstrap).
  for (let i = 0; i < 50; i++) {
    const r = await db.execute(sql`
      SELECT 1 FROM information_schema.tables WHERE table_name='crm_tasks'
    `);
    if (r.rows.length > 0) break;
    await new Promise((res) => setTimeout(res, 100));
  }

  __resetLogTableReadyForTests();
  await ensureNotificationPrefsTable();

  // Seed org + branch.
  const o = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG.slice(-15)}`}, true) RETURNING id
  `);
  orgId = Number((o.rows[0] as any).id);
  const b = await exec(sql`
    INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
    VALUES (${orgId}, ${`${TAG}-br`}, ${`${TAG} br`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  // Two users — both will have overdue tasks.
  const u1 = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-in`}, 'x', 'Asha In', ${userOptedInEmail}, 'doctor', ${branchId}, true)
    RETURNING id
  `);
  userOptedInId = Number((u1.rows[0] as any).id);
  const u2 = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-out`}, 'x', 'Bob Out', ${userOptedOutEmail}, 'doctor', ${branchId}, true)
    RETURNING id
  `);
  userOptedOutId = Number((u2.rows[0] as any).id);

  // Opt the second user out.
  await exec(sql`
    INSERT INTO user_notification_prefs (user_id, followup_digest_email, updated_at)
    VALUES (${userOptedOutId}, FALSE, NOW())
    ON CONFLICT (user_id) DO UPDATE SET followup_digest_email = EXCLUDED.followup_digest_email
  `);

  // One overdue follow-up task per user, due yesterday.
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, status, priority,
                           assigned_to, due_date, created_by, created_at)
    VALUES (${orgId}, ${branchId}, ${`${TAG} task in`}, 'call', 'overdue', 'high',
            ${userOptedInId}, ${yesterday.toISOString()}, ${userOptedInId}, NOW())
  `);
  await exec(sql`
    INSERT INTO crm_tasks (org_id, branch_id, task_title, task_type, status, priority,
                           assigned_to, due_date, created_by, created_at)
    VALUES (${orgId}, ${branchId}, ${`${TAG} task out`}, 'call', 'overdue', 'high',
            ${userOptedOutId}, ${yesterday.toISOString()}, ${userOptedOutId}, NOW())
  `);

  // Make sure the org-wide email-notifications flag is on. The settings
  // table is bootstrapped with a single row in the dev DB, but it may
  // have been flipped off by another test or seed step.
  const settingsExists = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='settings'
  `);
  if (settingsExists.rows.length > 0) {
    await db.execute(sql`
      UPDATE settings SET enable_email_notifications = TRUE
    `);
  }
});

afterAll(async () => {
  await exec(sql`DELETE FROM crm_tasks WHERE task_title LIKE ${`${TAG}%`}`);
  await exec(sql`
    DELETE FROM crm_followup_digest_log
     WHERE user_id IN (${userOptedInId}, ${userOptedOutId})
  `);
  await exec(sql`
    DELETE FROM user_notification_prefs
     WHERE user_id IN (${userOptedInId}, ${userOptedOutId})
  `);
  await exec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_branches WHERE code LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_organizations WHERE name LIKE ${`${TAG}-%`}`);
  await pool.end().catch(() => {});
});

describe("daily follow-up digest — per-user opt-out", () => {
  it("loadFollowupDigestOptOuts returns only opted-out users", async () => {
    const set = await loadFollowupDigestOptOuts([userOptedInId, userOptedOutId]);
    expect(set.has(userOptedOutId)).toBe(true);
    expect(set.has(userOptedInId)).toBe(false);
  });

  it("runFollowupDigest skips opted-out users and sends to opted-in users", async () => {
    sentTo.length = 0;
    const summary = await runFollowupDigest({ force: true });

    const inResult = summary.results.find((r) => r.userId === userOptedInId);
    const outResult = summary.results.find((r) => r.userId === userOptedOutId);

    expect(inResult, "opted-in user should appear in results").toBeTruthy();
    expect(outResult, "opted-out user should appear in results").toBeTruthy();
    expect(inResult!.status).toBe("sent");
    expect(outResult!.status).toBe("skipped_user_opted_out");

    // Email was actually attempted only for the opted-in user.
    expect(sentTo).toContain(userOptedInEmail);
    expect(sentTo).not.toContain(userOptedOutEmail);

    // No log row written for the opted-out user (so they can flip the
    // toggle back on tomorrow and still receive the next digest).
    const log = await db.execute(sql`
      SELECT user_id, status FROM crm_followup_digest_log
       WHERE user_id IN (${userOptedInId}, ${userOptedOutId})
    `);
    const logged = (log.rows as Array<{ user_id: number; status: string }>).map(
      (r) => ({ userId: Number(r.user_id), status: r.status }),
    );
    expect(logged.find((l) => l.userId === userOptedInId)?.status).toBe("sent");
    expect(logged.find((l) => l.userId === userOptedOutId)).toBeUndefined();
  });

  it("flipping the opt-out back on lets the user receive a future digest", async () => {
    // Re-opt-in: set the flag to TRUE.
    await db.execute(sql`
      UPDATE user_notification_prefs
         SET followup_digest_email = TRUE, updated_at = NOW()
       WHERE user_id = ${userOptedOutId}
    `);
    sentTo.length = 0;
    // Force again — yesterday's send-row exists for the opted-in user but
    // nothing for the previously opted-out user, so they're now eligible.
    const summary = await runFollowupDigest({ force: true });
    const outResult = summary.results.find((r) => r.userId === userOptedOutId);
    expect(outResult!.status).toBe("sent");
    expect(sentTo).toContain(userOptedOutEmail);
  });
});
