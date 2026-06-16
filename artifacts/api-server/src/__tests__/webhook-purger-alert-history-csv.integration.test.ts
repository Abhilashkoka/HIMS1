import "./setup";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #1299 — Lock down the contract of the CSV companion to the
 * `/public-api/webhooks/purger-alert-history` JSON route.
 *
 * The matching "Download CSV" button on PurgerAlertHistoryPanel forwards
 * the panel's current `purgerKey` filter into the request, and on-call
 * leads import the resulting file into Excel for post-incident reviews.
 * Without coverage a future refactor could quietly:
 *
 *   1. drop the role gate (org/super_admin only),
 *   2. ignore the `purgerKey` filter and dump every purger's rows,
 *   3. lose the leading UTF-8 BOM (Excel on Windows then garbles
 *      non-Latin error messages),
 *   4. shuffle the header row (the spreadsheet would silently
 *      misalign), or
 *   5. write a broken empty file.
 *
 * This file pins all five down end-to-end against the real Express app
 * and the real `purger_failure_alert_history` Postgres table.
 */

const TAG = `__pahcsv__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let supertest: any;

let orgId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

let nurseUserId = 0;
let nurseSessionId = 0;
let nurseToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function ensureHistoryTable() {
  // The service module creates the table lazily on first read/write —
  // force it to exist before our seed/clear hooks touch it directly.
  const { listPurgerAlertHistory } = await import(
    "../services/public-api/purger-failure-alerts"
  );
  await listPurgerAlertHistory({ limit: 1 });
}

async function clearHistory() {
  // Targeted cleanup: only drop rows tagged by this test. The dev DB
  // may carry alert history from neighbouring suites we do NOT want
  // to disturb (the route's `?limit=200` window would otherwise mix
  // them into our assertions).
  await pool.query(
    `DELETE FROM purger_failure_alert_history WHERE latest_error LIKE $1`,
    [`${TAG}-%`],
  );
}

async function seedHistoryRow(input: {
  purger: "delivery_body" | "shared_view_events" | "filter_rescue";
  eventType: "alerted" | "recovered";
  severity: "warning" | "critical" | null;
  streakCount: number;
  failureHoursElapsed: number | null;
  latestError: string | null;
  emailRecipientCount: number;
  occurredMinAgo: number;
}) {
  const occurredAt = new Date(Date.now() - input.occurredMinAgo * 60_000);
  await pool.query(
    `INSERT INTO purger_failure_alert_history
       (purger_key, event_type, severity, streak_count, streak_started_at,
        failure_hours_elapsed, latest_error,
        email_attempted, email_sent, email_recipient_count,
        slack_attempted, slack_sent,
        webhook_attempted, webhook_sent, escalated, occurred_at)
     VALUES
       ($1, $2, $3, $4, $5,
        $6, $7,
        true, true, $8,
        false, false,
        false, false, false, $9)`,
    [
      input.purger,
      input.eventType,
      input.severity,
      input.streakCount,
      new Date(occurredAt.getTime() - 60 * 60 * 1000).toISOString(),
      input.failureHoursElapsed,
      input.latestError,
      input.emailRecipientCount,
      occurredAt.toISOString(),
    ],
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  await ensureHistoryTable();

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'CSV Admin', ${opsEmail}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminUserId = Number((ua.rows[0] as any).id);

  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((sa.rows[0] as any).id);

  adminToken = jwt.sign(
    {
      userId: adminUserId,
      username: `${TAG}-adm`,
      role: "org_admin",
      branchId: null,
      sessionId: adminSessionId,
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // A non-admin caller used to assert the role gate is enforced.
  // `nurse` has no relationship to this feature in the RBAC matrix,
  // so requireRole("org_admin","super_admin") must reject it.
  const nu = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-nrs`}, 'x', 'CSV Nurse', ${`${TAG.toLowerCase()}-n@example.com`}, 'nurse', NULL, true)
    RETURNING id
  `);
  nurseUserId = Number((nu.rows[0] as any).id);

  const ns = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${nurseUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  nurseSessionId = Number((ns.rows[0] as any).id);

  nurseToken = jwt.sign(
    {
      userId: nurseUserId,
      username: `${TAG}-nrs`,
      role: "nurse",
      branchId: null,
      sessionId: nurseSessionId,
      orgId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

afterAll(async () => {
  await clearHistory();
  try {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id IN (${adminUserId}, ${nurseUserId})`);
    await exec(sql`DELETE FROM auth_users WHERE id IN (${adminUserId}, ${nurseUserId})`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch {}
});

beforeEach(async () => {
  await clearHistory();
});

const EXPECTED_HEADER = [
  "timestamp",
  "purger",
  "event_type",
  "severity",
  "streak_count",
  "failure_hours_elapsed",
  "email_attempted",
  "email_sent",
  "email_recipient_count",
  "slack_attempted",
  "slack_sent",
  "webhook_attempted",
  "webhook_sent",
  "latest_error",
].join(",");

describe("Task #1299 — GET /public-api/webhooks/purger-alert-history.csv", () => {
  it("rejects callers without the org/super-admin role", async () => {
    // 401 without any token — `requireAuth` short-circuits.
    const anon = await request().get(
      "/api/public-api/webhooks/purger-alert-history.csv",
    );
    expect(anon.status).toBe(401);

    // 403 with a valid session that lacks the role gate. We assert
    // 4xx (and not 200) because either status is a legitimate
    // "denied" — what we never want is to silently leak the export.
    const denied = await request()
      .get("/api/public-api/webhooks/purger-alert-history.csv")
      .set("Authorization", `Bearer ${nurseToken}`);
    expect(denied.status).toBeGreaterThanOrEqual(400);
    expect(denied.status).toBeLessThan(500);
    expect(denied.status).not.toBe(200);
  });

  it("emits the canonical header row, UTF-8 BOM, and CSV content type even when empty", async () => {
    // No rows seeded — the route must still write a well-formed
    // file the panel's `<a download>` workflow can hand to Excel.
    const r = await request()
      .get("/api/public-api/webhooks/purger-alert-history.csv")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);
    expect(r.headers["content-type"]).toMatch(/charset=utf-8/);
    expect(r.headers["content-disposition"]).toMatch(
      /attachment;\s*filename=.*purger-alert-history-\d{4}-\d{2}-\d{2}\.csv/,
    );

    const body: string = r.text;
    // Excel on Windows needs the BOM up front to detect UTF-8 and
    // render non-Latin error messages without mojibake.
    expect(body.charCodeAt(0)).toBe(0xfeff);

    // Strip the BOM and assert the header row is exactly what the
    // panel and downstream spreadsheets expect — column order is a
    // public contract the moment the file leaves the server.
    const withoutBom = body.slice(1);
    const lines = withoutBom.split("\n");
    expect(lines[0]).toBe(EXPECTED_HEADER);
    // Empty result → exactly the header line plus one trailing
    // newline (route writes "\n" after the header). We accept any
    // trailing empty token from the split but never a second data
    // line.
    const dataLines = lines.slice(1).filter(l => l.length > 0);
    expect(dataLines).toHaveLength(0);
  });

  it("threads ?purgerKey=delivery_body so shared-view rows never appear in the export", async () => {
    // Mix three purgers in the table; the panel's filter sends
    // `purgerKey=delivery_body`, so the CSV must include exactly
    // the delivery_body rows and exclude every shared-view /
    // filter-rescue row — that's the whole point of "stays in sync
    // with the panel filter".
    await seedHistoryRow({
      purger: "delivery_body",
      eventType: "alerted",
      severity: "warning",
      streakCount: 3,
      failureHoursElapsed: 6,
      latestError: `${TAG}-delivery-stall`,
      emailRecipientCount: 2,
      occurredMinAgo: 30,
    });
    await seedHistoryRow({
      purger: "delivery_body",
      eventType: "recovered",
      severity: null,
      streakCount: 0,
      failureHoursElapsed: null,
      latestError: `${TAG}-delivery-recovery`,
      emailRecipientCount: 2,
      occurredMinAgo: 5,
    });
    await seedHistoryRow({
      purger: "shared_view_events",
      eventType: "alerted",
      severity: "critical",
      streakCount: 5,
      failureHoursElapsed: 12,
      latestError: `${TAG}-shared-stall`,
      emailRecipientCount: 1,
      occurredMinAgo: 20,
    });
    await seedHistoryRow({
      purger: "filter_rescue",
      eventType: "alerted",
      severity: "warning",
      streakCount: 4,
      failureHoursElapsed: 8,
      latestError: `${TAG}-filter-stall`,
      emailRecipientCount: 1,
      occurredMinAgo: 10,
    });

    const filtered = await request()
      .get(
        "/api/public-api/webhooks/purger-alert-history.csv?purgerKey=delivery_body",
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(filtered.status).toBe(200);

    const body = filtered.text.slice(1); // strip BOM
    const dataLines = body.split("\n").slice(1).filter((l: any) => l.length > 0);

    // Only our two TAG-tagged delivery_body rows should be
    // present — assert against the marker we control rather than
    // the row count, so any unrelated history the dev DB picked up
    // doesn't poison the assertion.
    const ours = dataLines.filter((l: any) => l.includes(TAG));
    expect(ours).toHaveLength(2);
    for (const line of ours) {
      // Every CSV row's second column is the purger key. Bail loud
      // if the route ever lets a different purger leak through.
      const cols = line.split(",");
      expect(cols[1]).toBe("delivery_body");
    }
    // And the negative side of the same coin — none of the
    // shared-view / filter-rescue markers we seeded may appear.
    expect(filtered.text).not.toContain(`${TAG}-shared-stall`);
    expect(filtered.text).not.toContain(`${TAG}-filter-stall`);
    // Both delivery_body markers must be present.
    expect(filtered.text).toContain(`${TAG}-delivery-stall`);
    expect(filtered.text).toContain(`${TAG}-delivery-recovery`);
  });

  it("rejects an unknown purgerKey with 400 instead of silently dumping every row", async () => {
    await seedHistoryRow({
      purger: "delivery_body",
      eventType: "alerted",
      severity: "warning",
      streakCount: 3,
      failureHoursElapsed: 6,
      latestError: `${TAG}-bad-key-leak`,
      emailRecipientCount: 1,
      occurredMinAgo: 5,
    });

    const r = await request()
      .get("/api/public-api/webhooks/purger-alert-history.csv?purgerKey=bogus")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(400);
    // The seeded row's marker must NOT show up — the failure mode
    // we're guarding against is "unknown filter is ignored, full
    // table is exported".
    expect(r.text).not.toContain(`${TAG}-bad-key-leak`);
  });

  // Task #1336 — when the underlying history table holds more rows
  // than the route's hard cap can return, the CSV must announce the
  // clip on TWO surfaces: the X-Purger-Alert-History-Truncated
  // response header (so the panel can toast the admin) AND a sentinel
  // "TRUNCATED" data row at the end of the body (so an on-call lead
  // who opens the file directly in Excel without inspecting headers
  // still sees the warning). The previous behaviour was to silently
  // clip and emit a file that looked complete.
  describe("truncation signal when more rows exist than the cap returns", () => {
    it("flags truncation in headers and appends an in-band TRUNCATED row when limit overflows", async () => {
      // Seed enough rows that ?limit=2 would overflow. Three is the
      // minimum to prove "we asked for 2 and there were more".
      for (let i = 0; i < 3; i++) {
        await seedHistoryRow({
          purger: "delivery_body",
          eventType: "alerted",
          severity: "warning",
          streakCount: 3 + i,
          failureHoursElapsed: 6 + i,
          latestError: `${TAG}-overflow-${i}`,
          emailRecipientCount: 1,
          // Stagger the timestamps so DESC order is deterministic.
          occurredMinAgo: 30 - i,
        });
      }

      const r = await request()
        .get(
          "/api/public-api/webhooks/purger-alert-history.csv?purgerKey=delivery_body&limit=2",
        )
        .set("Authorization", `Bearer ${adminToken}`);
      expect(r.status).toBe(200);

      // Header surface: machine-readable signal for the panel toast.
      expect(r.headers["x-purger-alert-history-truncated"]).toBe("true");
      expect(r.headers["x-purger-alert-history-limit"]).toBe("2");
      // The cap header should be a positive integer so the panel can
      // word the toast as "showing N of up to MAX rows".
      expect(Number(r.headers["x-purger-alert-history-max"])).toBeGreaterThan(
        0,
      );
      // CORS expose list must mention all three so a browser fetch in
      // production can actually read the headers we just set.
      expect(r.headers["access-control-expose-headers"]).toContain(
        "X-Purger-Alert-History-Truncated",
      );

      // In-band surface: the last data row is the TRUNCATED sentinel
      // and carries the warning text in the latest_error column.
      const body = r.text.slice(1); // strip BOM
      const dataLines = body.split("\n").slice(1).filter((l: any) => l.length > 0);
      // 2 capped real rows + 1 sentinel = 3 lines.
      expect(dataLines).toHaveLength(3);
      const sentinel = dataLines[dataLines.length - 1];
      const cols = sentinel.split(",");
      expect(cols[1]).toBe("TRUNCATED");
      expect(cols[0]).toBe(""); // empty timestamp — clearly not a real event
      // The notice mentions the limit AND tells the admin how to
      // recover (narrow the filter). Without these two phrases the
      // sentinel would be cryptic when read in Excel.
      expect(sentinel.toLowerCase()).toContain("truncated");
      expect(sentinel.toLowerCase()).toContain("narrow");
    });

    it("does not flag truncation when the result fits inside the requested limit", async () => {
      // One row, ?limit=10 — the cap is never reached, so neither the
      // header nor the sentinel row should appear. This is the
      // "happy path" guard against a regression that would otherwise
      // make every export look clipped.
      await seedHistoryRow({
        purger: "delivery_body",
        eventType: "alerted",
        severity: "warning",
        streakCount: 3,
        failureHoursElapsed: 6,
        latestError: `${TAG}-no-overflow`,
        emailRecipientCount: 1,
        occurredMinAgo: 5,
      });

      const r = await request()
        .get(
          "/api/public-api/webhooks/purger-alert-history.csv?purgerKey=delivery_body&limit=10",
        )
        .set("Authorization", `Bearer ${adminToken}`);
      expect(r.status).toBe(200);
      expect(r.headers["x-purger-alert-history-truncated"]).toBe("false");
      // No sentinel row — the only data line is the real seeded row.
      expect(r.text).not.toContain(",TRUNCATED,");
    });
  });
});
