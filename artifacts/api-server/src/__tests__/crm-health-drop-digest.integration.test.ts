/**
 * Integration test for the weekly health-drop digest. Seeds two CSMs
 * (default vs 30 pt threshold), each with one account dropping by
 * 22 pts, and verifies payload selection, send, ISO-week idempotency,
 * and opt-out behavior.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

interface SentMail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}
const sent: SentMail[] = [];
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async (msg: SentMail) => {
    sent.push(msg);
    return true;
  }),
  getMailTransport: () => null,
}));

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  __resetHealthDropDigestForTests,
  ensureHealthDropPrefsColumns,
  isoWeekId,
  loadHealthDropPayloads,
  loadHealthDropThresholds,
  runHealthDropDigest,
  DEFAULT_DROP_THRESHOLD,
} from "../services/crm/healthDropDigestService";
import { ensureNotificationPrefsTable } from "../services/crm/followupDigestService";

const TAG = `__hddigest__${process.pid}`;

let orgId = 0;
let branchId = 0;
let csmDefaultId = 0; // uses system default threshold; should receive
let csmHighId = 0; // override 30 pts; account drops 22 → should NOT receive
let acctDefault = 0;
let acctHigh = 0;
const csmDefaultEmail = `${TAG}-def@example.com`;
const csmHighEmail = `${TAG}-hi@example.com`;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  // Importing the app makes sure CRM bootstrap runs (creates crm_*).
  await import("../app");

  // Wait for crm_account_health_scores to exist.
  for (let i = 0; i < 50; i++) {
    const r = await db.execute(sql`
      SELECT 1 FROM information_schema.tables
       WHERE table_name='crm_account_health_scores'
    `);
    if (r.rows.length > 0) break;
    await new Promise((res) => setTimeout(res, 100));
  }

  __resetHealthDropDigestForTests();
  await ensureNotificationPrefsTable();
  await ensureHealthDropPrefsColumns();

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

  const u1 = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-def`}, 'x', 'Asha Default', ${csmDefaultEmail}, 'doctor', ${branchId}, true)
    RETURNING id
  `);
  csmDefaultId = Number((u1.rows[0] as any).id);
  const u2 = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-hi`}, 'x', 'Bob HighBar', ${csmHighEmail}, 'doctor', ${branchId}, true)
    RETURNING id
  `);
  csmHighId = Number((u2.rows[0] as any).id);

  // High-bar CSM: per-user threshold = 30 pts.
  await exec(sql`
    INSERT INTO user_notification_prefs
      (user_id, followup_digest_email, health_drop_digest_email, health_drop_threshold, updated_at)
    VALUES (${csmHighId}, TRUE, TRUE, 30, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      health_drop_threshold = EXCLUDED.health_drop_threshold,
      health_drop_digest_email = EXCLUDED.health_drop_digest_email
  `);

  // Two customer accounts, one per CSM.
  const a1 = await exec(sql`
    INSERT INTO crm_accounts
      (org_id, branch_id, account_name, account_code, account_type, assigned_to, created_at)
    VALUES (${orgId}, ${branchId}, ${`${TAG} Acct Def`}, ${`${TAG}-D`}, 'customer',
            ${csmDefaultId}, NOW())
    RETURNING id
  `);
  acctDefault = Number((a1.rows[0] as any).id);
  const a2 = await exec(sql`
    INSERT INTO crm_accounts
      (org_id, branch_id, account_name, account_code, account_type, assigned_to, created_at)
    VALUES (${orgId}, ${branchId}, ${`${TAG} Acct Hi`}, ${`${TAG}-H`}, 'customer',
            ${csmHighId}, NOW())
    RETURNING id
  `);
  acctHigh = Number((a2.rows[0] as any).id);

  // Two snapshots per account: previous 7 days ago, latest now. Each
  // account dropped Payments by 22 pts (and nothing rose by more).
  const prevAt = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const nowAt = new Date().toISOString();
  for (const accId of [acctDefault, acctHigh]) {
    await exec(sql`
      INSERT INTO crm_account_health_scores
        (org_id, account_id, usage_score, payment_score, support_score,
         engagement_score, nps_score, composite_score, score_grade, churn_risk,
         trend, computed_at)
      VALUES (${orgId}, ${accId}, 70, 80, 70, 70, 70, 72, 'B', 'low',
              'flat', ${prevAt})
    `);
    await exec(sql`
      INSERT INTO crm_account_health_scores
        (org_id, account_id, usage_score, payment_score, support_score,
         engagement_score, nps_score, composite_score, score_grade, churn_risk,
         trend, computed_at)
      VALUES (${orgId}, ${accId}, 70, 58, 70, 70, 70, 65, 'C', 'medium',
              'declining', ${nowAt})
    `);
  }

  // Make sure org-wide email-notifications is on.
  const settingsExists = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='settings'
  `);
  if (settingsExists.rows.length > 0) {
    await db.execute(sql`UPDATE settings SET enable_email_notifications = TRUE`);
  }
});

afterAll(async () => {
  // Cleanup is best-effort: a test that fails before tables are
  // created should not mask its own root cause with secondary errors.
  const tryExec = async (q: ReturnType<typeof sql>) => {
    try { await exec(q); } catch { /* ignore */ }
  };
  await tryExec(sql`DELETE FROM crm_account_health_scores
                     WHERE account_id IN (${acctDefault}, ${acctHigh})`);
  await tryExec(sql`DELETE FROM crm_accounts WHERE id IN (${acctDefault}, ${acctHigh})`);
  await tryExec(sql`DELETE FROM crm_health_drop_digest_log
                     WHERE user_id IN (${csmDefaultId}, ${csmHighId})`);
  await tryExec(sql`DELETE FROM user_notification_prefs
                     WHERE user_id IN (${csmDefaultId}, ${csmHighId})`);
  await tryExec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await tryExec(sql`DELETE FROM auth_branches WHERE code LIKE ${`${TAG}-%`}`);
  await tryExec(sql`DELETE FROM auth_organizations WHERE name LIKE ${`${TAG}-%`}`);
  await pool.end().catch(() => {});
});

describe("weekly health-drop digest — payload selection", () => {
  it("loadHealthDropThresholds returns only users with a per-user override", async () => {
    const map = await loadHealthDropThresholds([csmDefaultId, csmHighId]);
    expect(map.get(csmHighId)).toBe(30);
    expect(map.has(csmDefaultId)).toBe(false);
  });

  it("loadHealthDropPayloads excludes accounts whose drop is below the owner's threshold", async () => {
    const thresholds = await loadHealthDropThresholds([
      csmDefaultId,
      csmHighId,
    ]);
    const payloads = await loadHealthDropPayloads(
      thresholds,
      DEFAULT_DROP_THRESHOLD,
    );
    const defaultPayload = payloads.find((p) => p.userId === csmDefaultId);
    const highPayload = payloads.find((p) => p.userId === csmHighId);

    expect(defaultPayload, "default-threshold CSM should have a payload").toBeTruthy();
    expect(defaultPayload!.accounts).toHaveLength(1);
    expect(defaultPayload!.accounts[0]!.accountId).toBe(acctDefault);
    expect(defaultPayload!.accounts[0]!.topMoverLabel).toBe("Payments");
    expect(defaultPayload!.accounts[0]!.topMoverDelta).toBe(-22);
    expect(defaultPayload!.thresholdPts).toBe(DEFAULT_DROP_THRESHOLD);

    // High-bar CSM (threshold 30) should be filtered out — their
    // account dropped only 22 pts.
    expect(highPayload, "high-threshold CSM should be filtered").toBeUndefined();
  });

  it("excludes accounts whose latest snapshot is older than the freshness window", async () => {
    // Push the default CSM's account snapshots back ~10 days so the
    // latest one falls outside the 8-day freshness window. The 'high'
    // CSM's snapshots stay fresh as a control.
    const stalePrev = new Date(
      Date.now() - 17 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const staleLatest = new Date(
      Date.now() - 10 * 24 * 60 * 60 * 1000,
    ).toISOString();
    await exec(sql`
      UPDATE crm_account_health_scores
         SET computed_at = ${stalePrev}
       WHERE account_id = ${acctDefault}
         AND computed_at = (
           SELECT MIN(computed_at) FROM crm_account_health_scores
            WHERE account_id = ${acctDefault}
         )
    `);
    await exec(sql`
      UPDATE crm_account_health_scores
         SET computed_at = ${staleLatest}
       WHERE account_id = ${acctDefault}
         AND computed_at = (
           SELECT MAX(computed_at) FROM crm_account_health_scores
            WHERE account_id = ${acctDefault}
         )
    `);
    try {
      const thresholds = await loadHealthDropThresholds([
        csmDefaultId,
        csmHighId,
      ]);
      const payloads = await loadHealthDropPayloads(
        thresholds,
        DEFAULT_DROP_THRESHOLD,
      );
      const defaultPayload = payloads.find((p) => p.userId === csmDefaultId);
      expect(
        defaultPayload,
        "stale-snapshot CSM should be filtered out",
      ).toBeUndefined();
    } finally {
      // Restore fresh snapshots for subsequent tests.
      const prevAt = new Date(
        Date.now() - 7 * 24 * 60 * 60 * 1000,
      ).toISOString();
      const nowAt = new Date().toISOString();
      await exec(sql`
        UPDATE crm_account_health_scores
           SET computed_at = ${prevAt}
         WHERE account_id = ${acctDefault}
           AND computed_at = ${stalePrev}
      `);
      await exec(sql`
        UPDATE crm_account_health_scores
           SET computed_at = ${nowAt}
         WHERE account_id = ${acctDefault}
           AND computed_at = ${staleLatest}
      `);
    }
  });
});

describe("weekly health-drop digest — send + idempotency", () => {
  it("sends to the default-threshold CSM and skips the high-threshold one", async () => {
    sent.length = 0;
    const summary = await runHealthDropDigest({ force: true });

    const def = summary.results.find((r) => r.userId === csmDefaultId);
    expect(def?.status).toBe("sent");
    // High-threshold CSM's account did not pass the filter, so they
    // produce no payload at all and don't appear in results.
    expect(summary.results.find((r) => r.userId === csmHighId)).toBeUndefined();

    expect(sent.find((m) => m.to === csmDefaultEmail)).toBeTruthy();
    expect(sent.find((m) => m.to === csmHighEmail)).toBeUndefined();
    // The email mirrors the "Payments -22" top-mover line.
    const mail = sent.find((m) => m.to === csmDefaultEmail)!;
    expect(mail.text).toContain("Payments -22 pts");
    expect(mail.subject).toContain("≥ 5 pts");

    // Log row exists for this ISO week.
    const week = isoWeekId(new Date());
    const logged = await db.execute(sql`
      SELECT status FROM crm_health_drop_digest_log
       WHERE digest_week = ${week} AND user_id = ${csmDefaultId}
    `);
    expect(logged.rows).toHaveLength(1);
    expect((logged.rows[0] as any).status).toBe("sent");
  });

  it("re-running the same week without force is a no-op", async () => {
    sent.length = 0;
    const summary = await runHealthDropDigest();
    const def = summary.results.find((r) => r.userId === csmDefaultId);
    expect(def?.status).toBe("skipped_already_sent");
    expect(sent).toHaveLength(0);
  });

  it("opting out (health_drop_digest_email = FALSE) skips the user even with force", async () => {
    await db.execute(sql`
      UPDATE user_notification_prefs
         SET health_drop_digest_email = FALSE
       WHERE user_id = ${csmDefaultId}
    `);
    // Insert prefs row for the default CSM if it didn't exist before.
    await db.execute(sql`
      INSERT INTO user_notification_prefs
        (user_id, followup_digest_email, health_drop_digest_email,
         health_drop_threshold, updated_at)
      VALUES (${csmDefaultId}, TRUE, FALSE, NULL, NOW())
      ON CONFLICT (user_id) DO UPDATE SET
        health_drop_digest_email = EXCLUDED.health_drop_digest_email
    `);
    sent.length = 0;
    const summary = await runHealthDropDigest({ force: true });
    const def = summary.results.find((r) => r.userId === csmDefaultId);
    expect(def?.status).toBe("skipped_user_opted_out");
    expect(sent.find((m) => m.to === csmDefaultEmail)).toBeUndefined();
  });
});
