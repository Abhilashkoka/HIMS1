import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import jwt from "jsonwebtoken";
import supertest from "supertest";
import type { Express } from "express";

vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async () => true),
  getMailTransport: () => null,
}));

import * as emailService from "../services/email";
const sentMail = emailService.sendMail as unknown as ReturnType<typeof vi.fn>;

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  collectPurgerActivity,
  getPurgerDigestRecipients,
  getPurgerDigestSettings,
  listPurgerDigestLog,
  runPurgerDigest,
  updatePurgerDigestSettings,
} from "../services/webhook-purger-digest";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
let app: Express;
let request: () => ReturnType<typeof supertest>;
let adminUserId = 0;
let adminToken = "";

const TAG = `__pdtest__${process.pid}`;
const userEmail = `${TAG}-fin@example.com`;
const otherOrgUserEmail = `${TAG}-fin2@example.com`;
let orgId = 0;
let otherOrgId = 0;
let userId = 0;
let otherUserId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  // Importing the app triggers webhook bootstrap (creates webhook_purge_runs +
  // webhook_shared_view_events_purge_history).
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  // Ensure the purger history tables actually exist before we seed into
  // them — bootstrap runs asynchronously during app import.
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_purge_runs') AS d,
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_shared_view_events_purge_history') AS s
    `);
    const row = r.rows[0] as { d: number | null; s: number | null };
    if (row?.d && row?.s) break;
    await new Promise(res => setTimeout(res, 100));
  }

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES (${orgId}, ${`${TAG}-fin`}, 'x', 'Finance', ${userEmail}, 'finance_manager', true)
    RETURNING id
  `);
  userId = Number((ua.rows[0] as any).id);

  // Org admin in org A so the supertest-based hit on the
  // /admin/webhook-purger-digest-activity route below can clear the
  // adminOnly (`org_admin`/`super_admin`) gate. The earlier finance
  // user is intentionally a finance_manager — distinct seam from
  // the admin role. A live session row is required for the
  // requireAuth middleware's lookup; we mint a JWT bearing that
  // session id so the route accepts the request.
  const adm = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'Admin', ${`${TAG}-adm@example.com`}, 'org_admin', true)
    RETURNING id
  `);
  adminUserId = Number((adm.rows[0] as any).id);
  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sessionId = Number((sa.rows[0] as any).id);
  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId,
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Second org with its own finance lead — used to assert that the
  // global purger digest never leaks org A's recipient email into
  // org B's inbox (or vice versa) via a shared `To` header.
  const ob = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org2`}, ${`${TAG}P`}, true) RETURNING id
  `);
  otherOrgId = Number((ob.rows[0] as any).id);
  const ub = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES (${otherOrgId}, ${`${TAG}-fin2`}, 'x', 'Finance B', ${otherOrgUserEmail}, 'finance_manager', true)
    RETURNING id
  `);
  otherUserId = Number((ub.rows[0] as any).id);

  // Seed purger run rows: a recent successful tick + a recent failed tick
  // for delivery-body, and one recent successful shared-view-events tick.
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '1 hour', 100, 50, true, NULL),
            (NOW() - INTERVAL '2 hours', 0, 5, false, $1)`,
    [`${TAG}-boom`],
  );
  await pool.query(
    `INSERT INTO webhook_shared_view_events_purge_history
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '90 minutes', 7, 12, true, NULL)`,
  );

  // Task #1309 — seed deterministic rows in the *previous-7d* window
  // (now-24h … now-24h-7d) so the `baseline=avg7d` integration test
  // can prove the route per-day-scales the previous block instead of
  // shipping the raw 7-day totals to the card. Each insert is tagged
  // via the `error` column so afterAll can clean up exactly the rows
  // we added without disturbing pre-existing fixtures from other
  // suites. The cleared totals (700 across 7 delivery-body successes,
  // 490 across 7 shared-view-events successes) are large enough that
  // the scaled value (~100, ~70) is unambiguously distinguishable
  // from a regression that dropped the `/ 7` and shipped 700/490 to
  // the card.
  const sevenDayTag = `${TAG}-7d`;
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '36 hours', 100, 50, true, $1),
            (NOW() - INTERVAL '60 hours', 100, 50, true, $1),
            (NOW() - INTERVAL '84 hours', 100, 50, true, $1),
            (NOW() - INTERVAL '108 hours', 100, 50, true, $1),
            (NOW() - INTERVAL '132 hours', 100, 50, true, $1),
            (NOW() - INTERVAL '156 hours', 100, 50, true, $1),
            (NOW() - INTERVAL '180 hours', 100, 50, true, $1),
            (NOW() - INTERVAL '37 hours', 0, 5, false, $1),
            (NOW() - INTERVAL '61 hours', 0, 5, false, $1),
            (NOW() - INTERVAL '85 hours', 0, 5, false, $1),
            (NOW() - INTERVAL '109 hours', 0, 5, false, $1),
            (NOW() - INTERVAL '133 hours', 0, 5, false, $1),
            (NOW() - INTERVAL '157 hours', 0, 5, false, $1),
            (NOW() - INTERVAL '181 hours', 0, 5, false, $1)`,
    [sevenDayTag],
  );
  await pool.query(
    `INSERT INTO webhook_shared_view_events_purge_history
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '36 hours', 70, 12, true, $1),
            (NOW() - INTERVAL '60 hours', 70, 12, true, $1),
            (NOW() - INTERVAL '84 hours', 70, 12, true, $1),
            (NOW() - INTERVAL '108 hours', 70, 12, true, $1),
            (NOW() - INTERVAL '132 hours', 70, 12, true, $1),
            (NOW() - INTERVAL '156 hours', 70, 12, true, $1),
            (NOW() - INTERVAL '180 hours', 70, 12, true, $1)`,
    [sevenDayTag],
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM webhook_purge_runs WHERE error = $1`, [`${TAG}-boom`]);
  // Task #1309: clean up the prev-7d seeds inserted for the avg7d test.
  await pool.query(`DELETE FROM webhook_purge_runs WHERE error = $1`, [`${TAG}-7d`]);
  await pool.query(
    `DELETE FROM webhook_shared_view_events_purge_history WHERE error = $1`,
    [`${TAG}-7d`],
  );
  // Best-effort: prune log rows created during the test.
  await db.execute(sql`
    DELETE FROM webhook_purger_digest_log
     WHERE period_id LIKE ${`${TAG}%`}
  `);
  if (adminUserId) {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
  }
  await exec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_organizations WHERE short_code LIKE ${`${TAG}%`}`);
});

describe("webhook purger digest activity collection", () => {
  it("aggregates the previous 24h of ticks across both purger types", async () => {
    const to = new Date();
    const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
    const a = await collectPurgerActivity(from, to);
    expect(a.deliveryBody.ticks).toBeGreaterThanOrEqual(2);
    expect(a.deliveryBody.cleared).toBeGreaterThanOrEqual(100);
    expect(a.deliveryBody.failures).toBeGreaterThanOrEqual(1);
    expect(a.sharedViewEvents.ticks).toBeGreaterThanOrEqual(1);
    expect(a.sharedViewEvents.cleared).toBeGreaterThanOrEqual(7);
  });
});

describe("webhook purger digest recipient resolution", () => {
  it("includes the seeded finance lead", async () => {
    const r = await getPurgerDigestRecipients([]);
    expect(r).toContain(userEmail.toLowerCase());
  });

  it("unions in operator-configured extras and dedupes case-insensitively", async () => {
    const r = await getPurgerDigestRecipients(["Ops@Example.COM", userEmail.toUpperCase()]);
    expect(r).toContain("ops@example.com");
    expect(r).toContain(userEmail.toLowerCase());
    // No dupes from case differences
    expect(r.filter(e => e === userEmail.toLowerCase())).toHaveLength(1);
  });
});

describe("webhook purger digest settings persistence", () => {
  let originalEnabled = true;
  let originalHour = 7;
  let originalMinute = 0;
  let originalTz = "UTC";
  let originalExtras: string[] = [];

  beforeAll(async () => {
    const cur = await getPurgerDigestSettings();
    originalEnabled = cur.enabled;
    originalHour = cur.hourOfDay;
    originalMinute = cur.minuteOfHour;
    originalTz = cur.timezone;
    originalExtras = cur.extraRecipients;
  });

  afterAll(async () => {
    await updatePurgerDigestSettings({
      enabled: originalEnabled,
      hourOfDay: originalHour,
      minuteOfHour: originalMinute,
      timezone: originalTz,
      extraRecipients: originalExtras,
    });
  });

  it("normalises and persists extra recipients", async () => {
    const u = await updatePurgerDigestSettings({
      extraRecipients: ["Ops@Example.COM", "  finance-watch@example.com  ", "not-an-email"],
    });
    expect(u.extraRecipients).toEqual([
      "finance-watch@example.com",
      "ops@example.com",
    ]);
    const re = await getPurgerDigestSettings();
    expect(re.extraRecipients).toEqual([
      "finance-watch@example.com",
      "ops@example.com",
    ]);
  });

  it("rejects an invalid timezone", async () => {
    await expect(
      updatePurgerDigestSettings({ timezone: "Mars/Olympus_Mons" }),
    ).rejects.toThrow(/Unknown timezone/);
  });
});

describe("webhook purger digest force-send", () => {
  it("sends a digest, writes a log row and reports the recipient count", async () => {
    sentMail.mockClear();
    await updatePurgerDigestSettings({ extraRecipients: ["ops@example.com"] });

    const r = await runPurgerDigest({ force: true });
    expect(r.status).toBe("sent");
    // Org A's finance lead + Org B's finance lead + ops extra = at least 3
    expect(r.recipientCount).toBeGreaterThanOrEqual(3);

    // Each recipient must receive their own send so that one tenant's
    // admin email never appears in another tenant's `To` header. Verify:
    //   1. sendMail was called once per resolved recipient.
    //   2. Each call's `to` is a single address (string or 1-element array),
    //      never a multi-address list.
    //   3. Both org A's user, org B's user and the ops extra each got
    //      exactly one delivery, with no recipient receiving someone else's
    //      address in their To header.
    expect(sentMail.mock.calls.length).toBe(r.recipientCount);
    const recipientsFlat: string[] = [];
    for (const call of sentMail.mock.calls) {
      const arg = (call as unknown as Array<{ to: string | string[]; subject: string }>)[0];
      const toList = Array.isArray(arg.to) ? arg.to : [arg.to];
      expect(toList.length).toBe(1);
      expect(arg.subject).toContain("Webhook purger");
      recipientsFlat.push(toList[0]!);
    }
    expect(recipientsFlat).toContain("ops@example.com");
    expect(recipientsFlat).toContain(userEmail.toLowerCase());
    expect(recipientsFlat).toContain(otherOrgUserEmail.toLowerCase());
    // No recipient appears more than once (UNION-deduped earlier).
    expect(new Set(recipientsFlat).size).toBe(recipientsFlat.length);

    const log = await listPurgerDigestLog(20);
    const today = new Date().toISOString().slice(0, 10);
    const todays = log.filter(e => e.digestDate === today && (e.status === "sent" || e.status === "sent_partial"));
    expect(todays.length).toBeGreaterThanOrEqual(1);
  });
});

// Task #1309 — pin the wire shape of the new `baseline=avg7d` branch on
// /admin/webhook-purger-digest-activity. Task #1297 added the
// per-day-scaled "vs 7-day average" comparison window; the
// frontend test (WebhookSubscriptions.test.tsx) covers the selector
// re-fetch + tooltip rewording, but the server side previously had no
// integration coverage of its own. This test asserts:
//   1. response carries `baseline: "avg7d"` so the frontend's
//      cache key + label switch can rely on it,
//   2. the `previous` block is present and per-day-scaled (the
//      raw 7-day window is /7'd into a per-day equivalent so the
//      existing delta math on the card keeps working).
describe("GET /api/admin/webhook-purger-digest-activity?baseline=avg7d", () => {
  it("returns baseline=avg7d and a per-day-scaled previous block", async () => {
    const res = await request()
      .get("/api/admin/webhook-purger-digest-activity?baseline=avg7d")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.baseline).toBe("avg7d");
    expect(res.body.previous).toBeDefined();
    expect(res.body.previous.deliveryBody).toBeDefined();
    expect(res.body.previous.sharedViewEvents).toBeDefined();

    // The previous block is built from the 7 days immediately
    // preceding the current 24h window, with tick-counted metrics
    // divided by 7 and rounded so the card's delta math keeps
    // comparing per-day quantities. Re-run the same `collectPurgerActivity`
    // helper over the exact window the route returned to obtain the
    // raw 7-day totals, then assert the response's previous block
    // matches the per-day-scaled (`Math.round(raw / 7)`) values
    // exactly. This is the strongest possible check: a regression
    // that dropped the `/ 7` and shipped the raw 7-day totals would
    // fail with a numeric mismatch (e.g. 700 vs 100), not just a
    // non-negative-integer assertion.
    const prevFrom = new Date(res.body.previous.windowFrom);
    const prevTo = new Date(res.body.previous.windowTo);
    const raw = await collectPurgerActivity(prevFrom, prevTo);

    expect(res.body.previous.deliveryBody.cleared).toBe(
      Math.round(raw.deliveryBody.cleared / 7),
    );
    expect(res.body.previous.deliveryBody.ticks).toBe(
      Math.round(raw.deliveryBody.ticks / 7),
    );
    expect(res.body.previous.deliveryBody.failures).toBe(
      Math.round(raw.deliveryBody.failures / 7),
    );
    expect(res.body.previous.deliveryBody.nearCap).toBe(
      Math.round(raw.deliveryBody.nearCap / 7),
    );
    expect(res.body.previous.sharedViewEvents.cleared).toBe(
      Math.round(raw.sharedViewEvents.cleared / 7),
    );
    expect(res.body.previous.sharedViewEvents.ticks).toBe(
      Math.round(raw.sharedViewEvents.ticks / 7),
    );

    // Sanity bookends — the seeded data alone contributes 700 cleared +
    // 14 ticks (7 success * 100 cleared + 7 failure ticks) on the
    // delivery-body side and 490 cleared + 7 ticks on the
    // shared-view-events side, so the raw 7d totals must clear
    // those floors. After scaling, `previous` is *strictly less* than
    // the raw 7d totals: this is what proves the `/ 7` scaling is
    // actually applied (a regression that shipped raw totals would
    // make the two equal, failing this check).
    expect(raw.deliveryBody.cleared).toBeGreaterThanOrEqual(700);
    expect(raw.deliveryBody.ticks).toBeGreaterThanOrEqual(14);
    expect(raw.sharedViewEvents.cleared).toBeGreaterThanOrEqual(490);
    expect(raw.sharedViewEvents.ticks).toBeGreaterThanOrEqual(7);
    expect(res.body.previous.deliveryBody.cleared).toBeLessThan(
      raw.deliveryBody.cleared,
    );
    expect(res.body.previous.sharedViewEvents.cleared).toBeLessThan(
      raw.sharedViewEvents.cleared,
    );

    // Sanity: the current-window block keeps the documented shape so
    // a regression that broke the spread `{ ...activity, baseline,
    // previous }` would also surface here.
    expect(res.body.deliveryBody).toBeDefined();
    expect(res.body.sharedViewEvents).toBeDefined();
    expect(typeof res.body.windowFrom).toBe("string");
    expect(typeof res.body.windowTo).toBe("string");
  });
});
