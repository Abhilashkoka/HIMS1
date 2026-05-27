import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Stub the SMTP transport so `runFilterRescueDigest` actually reaches the
// per-recipient send loop instead of short-circuiting on missing email
// config. Each test asserts on `sendMailMock.mock.calls` to verify the
// outbound recipient list and subject.
const sendMailMock = vi.fn(async (_msg: unknown) => true);
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: (msg: unknown) => sendMailMock(msg),
  getMailTransport: () => null,
}));

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  collectOrgFilterRescueData,
  getOrgAdminEmails,
  listFilterRescueDigestLog,
  runFilterRescueDigest,
} from "../services/webhook-filter-rescue-digest";
import {
  getDigestSettings,
  updateDigestSettings,
} from "../services/admin-alert-digest";

/**
 * End-to-end coverage for the weekly filter dead-end digest pipeline.
 *
 * Seeds three orgs:
 *   - org A: admin + recent rescue events  → sent
 *   - org B: admin + recent rescue events  → sent (proves per-org isolation)
 *   - org C: NO admin + recent rescue events → skipped_no_recipients
 *   - org D: admin + ONLY out-of-window rescue events → not processed
 *            (covers the "no events" skip — orgs with no in-window events
 *            are never even listed by `listOrgsWithRescueEvents`)
 *
 * Asserts:
 *   - per-org recipient resolution does not leak cross-tenant
 *   - one `sendMail` invocation per recipient (no shared `To` header)
 *   - a `webhook_filter_rescue_digest_log` row is written per org with
 *     the right combo/totals/recipient counts and status
 *   - a second run of the same period is idempotent (skipped_already_sent)
 */

const TAG = `__frdtest__${process.pid}`;

let orgAId = 0;
let orgBId = 0;
let orgCId = 0;
let orgDId = 0;
let adminAEmail = "";
let adminBEmail = "";
let adminDEmail = "";
let originalExcludedRecipients: string[] = [];

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  // Importing the app triggers webhook bootstrap which creates
  // `webhook_filter_rescue_events`. We poll until that table exists
  // before seeding so the test isn't racing the async ALTERs.
  await import("../app");
  for (let i = 0; i < 30; i++) {
    const r = await exec(sql`
      SELECT 1 FROM information_schema.tables
       WHERE table_name='webhook_filter_rescue_events'
    `);
    if (r.rows.length > 0) break;
    await new Promise((res) => setTimeout(res, 100));
  }

  // Ensure the centralized cross-digest opt-out list is empty so our
  // recipient assertions are deterministic (other suites may have left
  // entries behind in a shared DB). Capture the prior value so afterAll
  // can restore it and avoid leaking test state into other suites.
  const prior = await getDigestSettings();
  originalExcludedRecipients = prior.excludedRecipients;
  await updateDigestSettings({ excludedRecipients: [] });

  // Four organisations.
  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgA`}, ${`${TAG}A`}, true) RETURNING id
  `);
  orgAId = Number((oa.rows[0] as { id: number }).id);
  const ob = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgB`}, ${`${TAG}B`}, true) RETURNING id
  `);
  orgBId = Number((ob.rows[0] as { id: number }).id);
  const oc = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgC`}, ${`${TAG}C`}, true) RETURNING id
  `);
  orgCId = Number((oc.rows[0] as { id: number }).id);
  const od = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgD`}, ${`${TAG}D`}, true) RETURNING id
  `);
  orgDId = Number((od.rows[0] as { id: number }).id);

  // Admin user per org (except C — used to prove "no recipients").
  adminAEmail = `${TAG}-adminA@example.com`;
  await exec(sql`
    INSERT INTO auth_users
      (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES
      (${orgAId}, ${`${TAG}-admA`}, 'x', 'Admin A', ${adminAEmail},
       'org_admin', true)
  `);
  adminBEmail = `${TAG}-adminB@example.com`;
  await exec(sql`
    INSERT INTO auth_users
      (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES
      (${orgBId}, ${`${TAG}-admB`}, 'x', 'Admin B', ${adminBEmail},
       'org_admin', true)
  `);
  adminDEmail = `${TAG}-adminD@example.com`;
  await exec(sql`
    INSERT INTO auth_users
      (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES
      (${orgDId}, ${`${TAG}-admD`}, 'x', 'Admin D', ${adminDEmail},
       'org_admin', true)
  `);

  // Seed in-window rescue events for A (two combos: 2 deliveries + 1 subs),
  // B (1 combo), C (1 combo — but no admin → no recipients).
  await pool.query(
    `INSERT INTO webhook_filter_rescue_events
       (org_id, surface, action, filter_shape, filter_signature)
     VALUES
       ($1,'deliveries','shown', '{"url":true}'::jsonb, $2),
       ($1,'deliveries','reset', '{"url":true}'::jsonb, $2),
       ($1,'subscriptions','shown','{"status":"all"}'::jsonb, $3)`,
    [orgAId, `${TAG}-sigA1`, `${TAG}-sigA2`],
  );
  await pool.query(
    `INSERT INTO webhook_filter_rescue_events
       (org_id, surface, action, filter_shape, filter_signature)
     VALUES ($1,'deliveries','shown','{"url":true}'::jsonb, $2)`,
    [orgBId, `${TAG}-sigB1`],
  );
  await pool.query(
    `INSERT INTO webhook_filter_rescue_events
       (org_id, surface, action, filter_shape, filter_signature)
     VALUES ($1,'deliveries','shown','{"url":true}'::jsonb, $2)`,
    [orgCId, `${TAG}-sigC1`],
  );

  // Org D's only rescue event is well outside the 7-day window — the
  // digest's candidate-org query (`listOrgsWithRescueEvents`) must
  // filter it out, so org D should never appear in the results array.
  await pool.query(
    `INSERT INTO webhook_filter_rescue_events
       (org_id, surface, action, filter_shape, filter_signature, created_at)
     VALUES ($1,'deliveries','shown','{"url":true}'::jsonb, $2,
             NOW() - INTERVAL '30 days')`,
    [orgDId, `${TAG}-sigD1`],
  );

  // Clear any prior log rows for these orgs (in case a prior failed run
  // left stale rows).
  await pool.query(
    `DELETE FROM webhook_filter_rescue_digest_log
      WHERE org_id = ANY($1::int[])`,
    [[orgAId, orgBId, orgCId, orgDId]],
  );
});

afterAll(async () => {
  // Restore the centralized cross-digest opt-out list so this suite
  // does not leak state into others sharing the same DB.
  await updateDigestSettings({
    excludedRecipients: originalExcludedRecipients,
  });
  await pool.query(
    `DELETE FROM webhook_filter_rescue_events WHERE filter_signature LIKE $1`,
    [`${TAG}-%`],
  );
  await pool.query(
    `DELETE FROM webhook_filter_rescue_digest_log
      WHERE org_id = ANY($1::int[])`,
    [[orgAId, orgBId, orgCId, orgDId]],
  );
  await exec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_organizations WHERE short_code LIKE ${`${TAG}%`}`);
});

describe("filter rescue digest recipient resolution", () => {
  it("only returns the org's own admin email (no cross-tenant leak)", async () => {
    const a = await getOrgAdminEmails(orgAId);
    expect(a).toContain(adminAEmail.toLowerCase());
    expect(a).not.toContain(adminBEmail.toLowerCase());
    expect(a).not.toContain(adminDEmail.toLowerCase());

    const b = await getOrgAdminEmails(orgBId);
    expect(b).toContain(adminBEmail.toLowerCase());
    expect(b).not.toContain(adminAEmail.toLowerCase());

    const c = await getOrgAdminEmails(orgCId);
    expect(c).toEqual([]);
  });

  it("collectOrgFilterRescueData only sees the org's own events", async () => {
    const a = await collectOrgFilterRescueData(orgAId);
    // 2 delivery events + 1 subscriptions event, two distinct combos.
    expect(a.totals.deliveries).toBe(2);
    expect(a.totals.subscriptions).toBe(1);
    expect(a.combos.length).toBe(2);

    const b = await collectOrgFilterRescueData(orgBId);
    expect(b.totals.deliveries).toBe(1);
    expect(b.totals.subscriptions).toBe(0);
    expect(b.combos.length).toBe(1);
  });
});

describe("filter rescue digest end-to-end run", () => {
  it("sends one email per recipient per org and writes log rows", async () => {
    sendMailMock.mockClear();

    const results = await runFilterRescueDigest();

    const a = results.find((r) => r.orgId === orgAId);
    const b = results.find((r) => r.orgId === orgBId);
    const c = results.find((r) => r.orgId === orgCId);
    const d = results.find((r) => r.orgId === orgDId);

    // Orgs A, B, C had in-window events; D had only an out-of-window event.
    expect(a?.status).toBe("sent");
    expect(a?.recipientCount).toBe(1);
    expect(a?.comboCount).toBe(2);
    expect(a?.deliveriesTotal).toBe(2);
    expect(a?.subscriptionsTotal).toBe(1);

    expect(b?.status).toBe("sent");
    expect(b?.recipientCount).toBe(1);
    expect(b?.comboCount).toBe(1);

    expect(c?.status).toBe("skipped_no_recipients");
    expect(c?.recipientCount).toBe(0);
    expect(c?.comboCount).toBeGreaterThanOrEqual(1);

    // "no events" skip: org D should never have been listed.
    expect(d).toBeUndefined();

    // One sendMail call per recipient. Each call must have exactly one
    // address in `to` — admins from different orgs must never share a
    // `To` header.
    expect(sendMailMock.mock.calls.length).toBe(2);
    const flat: string[] = [];
    for (const call of sendMailMock.mock.calls) {
      const arg = (call as unknown as Array<{
        to: string | string[];
        subject: string;
      }>)[0];
      const toList = Array.isArray(arg.to) ? arg.to : [arg.to];
      expect(toList.length).toBe(1);
      flat.push(toList[0]!);
    }
    expect(flat.sort()).toEqual(
      [adminAEmail.toLowerCase(), adminBEmail.toLowerCase()].sort(),
    );

    // Each org's email subject must mention its own org name (the
    // render path embeds `org.name` — proves we didn't accidentally
    // collapse to a single shared subject).
    const subjectsByRecipient = new Map<string, string>();
    for (const call of sendMailMock.mock.calls) {
      const arg = (call as unknown as Array<{
        to: string | string[];
        subject: string;
      }>)[0];
      const to = Array.isArray(arg.to) ? arg.to[0]! : arg.to;
      subjectsByRecipient.set(to, arg.subject);
    }
    expect(subjectsByRecipient.get(adminAEmail.toLowerCase()))
      .toContain(`${TAG}-orgA`);
    expect(subjectsByRecipient.get(adminBEmail.toLowerCase()))
      .toContain(`${TAG}-orgB`);

    // Log rows must reflect what we just did.
    const log = await listFilterRescueDigestLog(200);
    const logA = log.find((r) => r.orgId === orgAId);
    const logB = log.find((r) => r.orgId === orgBId);
    const logC = log.find((r) => r.orgId === orgCId);
    const logD = log.find((r) => r.orgId === orgDId);

    expect(logA?.status).toBe("sent");
    expect(logA?.recipientCount).toBe(1);
    expect(logA?.comboCount).toBe(2);
    expect(logA?.deliveriesTotal).toBe(2);
    expect(logA?.subscriptionsTotal).toBe(1);

    expect(logB?.status).toBe("sent");
    expect(logB?.recipientCount).toBe(1);
    expect(logB?.comboCount).toBe(1);

    expect(logC?.status).toBe("skipped_no_recipients");
    expect(logC?.recipientCount).toBe(0);

    // Org D was filtered out before runForOrg, so it never wrote a row.
    expect(logD).toBeUndefined();
  });

  it("persists a send_failed row under a distinct period_id so admins can see it without blocking retries", async () => {
    // Simulate an SMTP outage: every send fails. We seed a fresh org so
    // the existing "already sent" rows from prior tests don't short-
    // circuit the run.
    const failTag = `${TAG}-fail`;
    const oF = await exec(sql`
      INSERT INTO auth_organizations (name, short_code, is_active)
      VALUES (${`${failTag}-org`}, ${`${failTag}`}, true) RETURNING id
    `);
    const orgFId = Number((oF.rows[0] as { id: number }).id);
    const adminFEmail = `${failTag}-admin@example.com`;
    await exec(sql`
      INSERT INTO auth_users
        (org_id, username, password_hash, full_name, email, role, is_active)
      VALUES
        (${orgFId}, ${`${failTag}-adm`}, 'x', 'Admin F', ${adminFEmail},
         'org_admin', true)
    `);
    await pool.query(
      `INSERT INTO webhook_filter_rescue_events
         (org_id, surface, action, filter_shape, filter_signature)
       VALUES ($1,'deliveries','shown','{"url":true}'::jsonb, $2)`,
      [orgFId, `${failTag}-sig`],
    );

    try {
      sendMailMock.mockClear();
      sendMailMock.mockImplementationOnce(async () => false);

      const results = await runFilterRescueDigest();
      const f = results.find((r) => r.orgId === orgFId);
      expect(f?.status).toBe("send_failed");
      expect(f?.recipientCount).toBe(1);

      // A row must have landed in the history table with status
      // `send_failed` so the admin UI shows it and Resend has something
      // to recover.
      const log = await listFilterRescueDigestLog(200);
      const failedRow = log.find(
        (r) => r.orgId === orgFId && r.status === "send_failed",
      );
      expect(failedRow).toBeDefined();
      expect(failedRow?.recipientCount).toBe(1);

      // Retry posture: the failed row uses a synthesised period_id
      // (`${periodId}-failed-<iso>`) — NOT the canonical periodId — so
      // the scheduler's "skip orgs already logged for this period"
      // check still sees the org as pending. A second run with email
      // working should send successfully.
      sendMailMock.mockClear();
      sendMailMock.mockImplementation(async () => true);
      const retry = await runFilterRescueDigest();
      const fRetry = retry.find((r) => r.orgId === orgFId);
      expect(fRetry?.status).toBe("sent");
      expect(sendMailMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    } finally {
      await pool.query(
        `DELETE FROM webhook_filter_rescue_events WHERE org_id = $1`,
        [orgFId],
      );
      await pool.query(
        `DELETE FROM webhook_filter_rescue_digest_log WHERE org_id = $1`,
        [orgFId],
      );
      await exec(sql`DELETE FROM auth_users WHERE org_id = ${orgFId}`);
      await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgFId}`);
      sendMailMock.mockImplementation(async () => true);
    }
  });

  it("is idempotent: a second run within the same period skips already-sent orgs", async () => {
    sendMailMock.mockClear();

    const results = await runFilterRescueDigest();

    const a = results.find((r) => r.orgId === orgAId);
    const b = results.find((r) => r.orgId === orgBId);
    const c = results.find((r) => r.orgId === orgCId);

    expect(a?.status).toBe("skipped_already_sent");
    expect(b?.status).toBe("skipped_already_sent");
    expect(c?.status).toBe("skipped_already_sent");

    // Critically: no fresh emails should go out on the second run.
    expect(sendMailMock.mock.calls.length).toBe(0);
  });
});
