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
import { listPurgerAlertHistory } from "../services/webhook-purger-alert";

/**
 * Task #1319 — Cover the purger alert-history filters end-to-end.
 *
 * Task #1310 added a purger dropdown and `from`/`to` date-range filters
 * to the "Recent purger alerts" table (GET
 * /admin/webhook-purger-alert-history, backed by
 * `webhook_purger_alert_history` and `listPurgerAlertHistory`). The
 * paging/ordering contract is pinned by
 * `webhook-purger-alert-history.integration.test.ts` (Task #1312), but
 * nothing exercises the new query params against a real DB. Without
 * this, a refactor could silently drop `purgerType`/`from`/`to` and the
 * audit list would quietly return the whole table again.
 *
 * This file pins down:
 *   1. `?purgerType=` narrows to a single purger and excludes the rest.
 *   2. `?from=&to=` narrows to rows whose `sent_at` falls inside the
 *      inclusive window (rows just outside are excluded).
 *   3. The three filters compose (purger AND window together).
 *   4. Omitting all three restores the full list (clearing the filters).
 *
 * Assertions key off TAG-scoped `message` markers rather than absolute
 * row counts so unrelated rows in the shared dev DB don't poison the
 * suite.
 */

const TAG = `__pahf__${process.pid}`;
const opsEmail = `${TAG.toLowerCase()}-ops@example.com`;
const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

let app: any;
let request: any;
let supertest: any;

let orgId = 0;
let adminUserId = 0;
let adminSessionId = 0;
let adminToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

async function clearOurHistory() {
  // Targeted cleanup tied to this test's TAG so we don't disturb rows
  // seeded by neighbouring suites that share the same dev DB.
  await pool.query(
    `DELETE FROM webhook_purger_alert_history WHERE message LIKE $1`,
    [`${TAG}-%`],
  );
}

/**
 * Insert a synthetic history row at a precise `sent_at` so we control
 * the window math deterministically. `message` carries the TAG marker
 * we assert against.
 */
async function seedRow(input: {
  marker: string;
  purger: "delivery_body" | "shared_view_events" | "filter_rescue";
  kind: "stall" | "consecutive_failures" | "recovery";
  sentAt: Date;
}) {
  await pool.query(
    `INSERT INTO webhook_purger_alert_history
       (purger_type, kind, message, recipients_count, sent_at)
     VALUES ($1, $2, $3, 1, $4)`,
    [
      input.purger,
      input.kind,
      `${TAG}-${input.marker}`,
      input.sentAt.toISOString(),
    ],
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  // Surface route handler errors as JSON so failing assertions point at
  // the real cause instead of an opaque 500 HTML page.
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  // Force the history table to exist before our seed/clear hooks touch
  // it directly — the service creates it lazily on first read/write.
  await listPurgerAlertHistory({ limit: 1, offset: 0 });

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`.slice(0, 12)}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, branch_id, is_active)
    VALUES (${orgId}, ${`${TAG}-adm`}, 'x', 'Filters Admin', ${opsEmail}, 'org_admin', NULL, true)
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
});

afterAll(async () => {
  await clearOurHistory();
  try {
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_organizations WHERE id = ${orgId}`);
  } catch {}
});

beforeEach(async () => {
  await clearOurHistory();
});

/** Pull only the markers this suite seeded out of the route response. */
function ourMarkers(body: any): string[] {
  const rows: Array<{ message: string | null }> = body?.rows ?? [];
  return rows
    .map((r) => r.message ?? "")
    .filter((m) => m.startsWith(`${TAG}-`));
}

describe("Task #1319 — GET /admin/webhook-purger-alert-history filters", () => {
  // A fixed historical window so the date math is deterministic.
  const WINDOW_FROM = new Date("2025-03-10T00:00:00.000Z");
  const WINDOW_TO = new Date("2025-03-10T23:59:59.999Z");
  const INSIDE = new Date("2025-03-10T12:00:00.000Z");
  const BEFORE = new Date("2025-03-09T12:00:00.000Z");
  const AFTER = new Date("2025-03-11T12:00:00.000Z");

  it("?purgerType= narrows to a single purger and excludes the others", async () => {
    await seedRow({ marker: "db", purger: "delivery_body", kind: "stall", sentAt: INSIDE });
    await seedRow({ marker: "shared", purger: "shared_view_events", kind: "consecutive_failures", sentAt: INSIDE });
    await seedRow({ marker: "rescue", purger: "filter_rescue", kind: "recovery", sentAt: INSIDE });

    const r = await request()
      .get("/api/admin/webhook-purger-alert-history?purgerType=delivery_body&limit=50")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    const markers = ourMarkers(r.body);
    expect(markers).toContain(`${TAG}-db`);
    expect(markers).not.toContain(`${TAG}-shared`);
    expect(markers).not.toContain(`${TAG}-rescue`);
    // Every returned row really is the requested purger type.
    for (const row of r.body.rows) {
      expect(row.purgerType).toBe("delivery_body");
    }
  });

  it("?from=&to= returns only rows whose sent_at falls inside the window", async () => {
    await seedRow({ marker: "before", purger: "delivery_body", kind: "stall", sentAt: BEFORE });
    await seedRow({ marker: "inside", purger: "delivery_body", kind: "stall", sentAt: INSIDE });
    await seedRow({ marker: "after", purger: "delivery_body", kind: "stall", sentAt: AFTER });

    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-history?from=${encodeURIComponent(
          WINDOW_FROM.toISOString(),
        )}&to=${encodeURIComponent(WINDOW_TO.toISOString())}&limit=50`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    const markers = ourMarkers(r.body);
    expect(markers).toEqual([`${TAG}-inside`]);
  });

  it("composes purgerType AND the date window together", async () => {
    // Two rows inside the window but different purgers, plus a matching
    // purger outside the window. Only the row that satisfies BOTH the
    // purger and the window must survive.
    await seedRow({ marker: "match", purger: "delivery_body", kind: "stall", sentAt: INSIDE });
    await seedRow({ marker: "wrong-purger", purger: "shared_view_events", kind: "stall", sentAt: INSIDE });
    await seedRow({ marker: "wrong-window", purger: "delivery_body", kind: "stall", sentAt: AFTER });

    const r = await request()
      .get(
        `/api/admin/webhook-purger-alert-history?purgerType=delivery_body&from=${encodeURIComponent(
          WINDOW_FROM.toISOString(),
        )}&to=${encodeURIComponent(WINDOW_TO.toISOString())}&limit=50`,
      )
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    const markers = ourMarkers(r.body);
    expect(markers).toEqual([`${TAG}-match`]);
  });

  it("restores the full list when all filters are omitted (clear)", async () => {
    await seedRow({ marker: "db", purger: "delivery_body", kind: "stall", sentAt: INSIDE });
    await seedRow({ marker: "shared", purger: "shared_view_events", kind: "consecutive_failures", sentAt: INSIDE });
    await seedRow({ marker: "rescue", purger: "filter_rescue", kind: "recovery", sentAt: INSIDE });

    const r = await request()
      .get("/api/admin/webhook-purger-alert-history?limit=50")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    const markers = ourMarkers(r.body).sort();
    expect(markers).toEqual(
      [`${TAG}-db`, `${TAG}-rescue`, `${TAG}-shared`].sort(),
    );
  });

  it("ignores an unknown purgerType (falls through to no filter)", async () => {
    await seedRow({ marker: "db", purger: "delivery_body", kind: "stall", sentAt: INSIDE });
    await seedRow({ marker: "shared", purger: "shared_view_events", kind: "stall", sentAt: INSIDE });

    const r = await request()
      .get("/api/admin/webhook-purger-alert-history?purgerType=bogus&limit=50")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(r.status).toBe(200);

    const markers = ourMarkers(r.body).sort();
    expect(markers).toEqual([`${TAG}-db`, `${TAG}-shared`].sort());
  });
});
