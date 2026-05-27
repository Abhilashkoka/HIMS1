/**
 * Route-level integration test for the admin readout of the CRM
 * daily follow-up digest log (Task #644).
 *
 * The service-level aggregation (`listFollowupDigestLog`) and the
 * scheduler's persistence of every status are exercised by
 * `crm-followup-digest-log.integration.test.ts`. This file covers the
 * surface those tests do not touch:
 *
 *   - `GET /api/crm/tasks/followup-digest/log` rejects non-admin
 *     callers with 403 (so a sales rep who can read their own
 *     follow-ups via `/my-followups` cannot promote that to the
 *     org-wide admin readout).
 *   - An org admin sees only their own tenant's per-day rollups; rows
 *     belonging to a sibling org are never leaked through the
 *     endpoint, even when both orgs have entries for the same date.
 *
 * A future refactor to `runFollowupDigest` that renames a status
 * (e.g. `sent` → `delivered`) or changes the column vocabulary would
 * either break this suite or surface as a test failure because the
 * admin readout's aggregation buckets are pinned here.
 */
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
import type { Express } from "express";
import supertest from "supertest";

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__cfd_log_rt__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

interface ExecResult<T = Record<string, unknown>> {
  rows: T[];
}
async function exec<T = Record<string, unknown>>(
  q: ReturnType<typeof sql>,
): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

let orgA = 0;
let orgB = 0;
let adminAUserId = 0;
let adminAToken = "";
let adminBUserId = 0;
let adminBToken = "";
let salesRepUserId = 0;
let salesRepToken = "";

function makeToken(
  userId: number,
  sessionId: number,
  username: string,
  role: string,
  oId: number,
): string {
  return jwt.sign(
    { userId, username, role, branchId: null, sessionId, orgId: oId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  // The log table is created lazily by `runFollowupDigest` via
  // `ensureLogTable`, but that function bails out before the DDL when
  // SMTP isn't configured in the test environment. Create the table
  // directly so the route-layer assertions can seed and query it.
  await exec(sql`
    CREATE TABLE IF NOT EXISTS crm_followup_digest_log (
      digest_date     DATE NOT NULL,
      org_id          INTEGER NOT NULL,
      user_id         INTEGER NOT NULL,
      overdue_count   INTEGER NOT NULL DEFAULT 0,
      upcoming_count  INTEGER NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'sent',
      sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (digest_date, org_id, user_id)
    )
  `);

  const shortBase =
    (TAG.replace(/[^A-Za-z0-9]/g, "").slice(-6) || "cfdr").toUpperCase();

  const oa = await exec<{ id: number }>(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgA`}, ${`${shortBase}A`.slice(0, 12)}, true)
    RETURNING id
  `);
  orgA = Number(oa.rows[0]!.id);
  const ob = await exec<{ id: number }>(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-orgB`}, ${`${shortBase}B`.slice(0, 12)}, true)
    RETURNING id
  `);
  orgB = Number(ob.rows[0]!.id);

  // Org A admin
  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgA}, ${`${TAG}-adm-a`}, 'x', ${`${TAG}-adm-a`}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminAUserId = Number(ua.rows[0]!.id);
  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminAUserId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  adminAToken = makeToken(
    adminAUserId,
    Number(sa.rows[0]!.id),
    `${TAG}-adm-a`,
    "org_admin",
    orgA,
  );

  // Org B admin (so we can cross-check tenant isolation at the route layer).
  const ub = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgB}, ${`${TAG}-adm-b`}, 'x', ${`${TAG}-adm-b`}, 'org_admin', NULL, true)
    RETURNING id
  `);
  adminBUserId = Number(ub.rows[0]!.id);
  const sb = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminBUserId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  adminBToken = makeToken(
    adminBUserId,
    Number(sb.rows[0]!.id),
    `${TAG}-adm-b`,
    "org_admin",
    orgB,
  );

  // Org A sales rep — authenticated but not an admin; should get 403.
  const ur = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${orgA}, ${`${TAG}-rep`}, 'x', ${`${TAG}-rep`}, 'sales_rep', NULL, true)
    RETURNING id
  `);
  salesRepUserId = Number(ur.rows[0]!.id);
  const sr = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${salesRepUserId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  salesRepToken = makeToken(
    salesRepUserId,
    Number(sr.rows[0]!.id),
    `${TAG}-rep`,
    "sales_rep",
    orgA,
  );
});

beforeEach(async () => {
  // Clear our test log rows so per-test seeding is deterministic.
  await pool.query(
    `DELETE FROM crm_followup_digest_log WHERE org_id IN ($1, $2)`,
    [orgA, orgB],
  );
});

afterAll(async () => {
  try {
    await pool.query(
      `DELETE FROM crm_followup_digest_log WHERE org_id IN ($1, $2)`,
      [orgA, orgB],
    );
    for (const uid of [salesRepUserId, adminBUserId, adminAUserId]) {
      if (uid) {
        await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${uid}`);
        await exec(sql`DELETE FROM auth_users WHERE id = ${uid}`);
      }
    }
    if (orgA || orgB) {
      await exec(
        sql`DELETE FROM auth_organizations WHERE id IN (${orgA}, ${orgB})`,
      );
    }
  } catch {
    /* best-effort */
  }
});

interface LogEntry {
  digestDate: string;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  statusBreakdown: Record<string, number>;
  overdueTotal: number;
  upcomingTotal: number;
  lastSentAt: string;
}

describe("GET /api/crm/tasks/followup-digest/log (route layer)", () => {
  it("rejects a non-admin caller with 403", async () => {
    // Seed rows so we can also confirm no data leaks in the error body.
    const today = new Date().toISOString().slice(0, 10);
    await pool.query(
      `INSERT INTO crm_followup_digest_log
         (digest_date, org_id, user_id, overdue_count, upcoming_count, status)
       VALUES ($1::date, $2, $3, 2, 1, 'sent')`,
      [today, orgA, salesRepUserId],
    );

    const res = await request()
      .get("/api/crm/tasks/followup-digest/log")
      .set("Authorization", `Bearer ${salesRepToken}`);
    expect(res.status).toBe(403);
    expect(res.body?.entries).toBeUndefined();
  });

  it("returns 401 for unauthenticated callers", async () => {
    const res = await request().get("/api/crm/tasks/followup-digest/log");
    expect(res.status).toBe(401);
  });

  it("org admin sees only their tenant's per-day rollups, never sibling orgs", async () => {
    const today = new Date().toISOString().slice(0, 10);
    // Two rows for org A (one sent, one skipped) and one row for org B
    // on the same date. A's readout must aggregate A's two rows into
    // one date bucket and never include B's row.
    await pool.query(
      `INSERT INTO crm_followup_digest_log
         (digest_date, org_id, user_id, overdue_count, upcoming_count, status)
       VALUES ($1::date, $2, $3, 4, 2, 'sent'),
              ($1::date, $2, $4, 0, 0, 'skipped_no_email'),
              ($1::date, $5, $6, 9, 3, 'sent')`,
      [today, orgA, adminAUserId, salesRepUserId, orgB, adminBUserId],
    );

    const aRes = await request()
      .get("/api/crm/tasks/followup-digest/log?days=2")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(aRes.status).toBe(200);
    expect(Array.isArray(aRes.body.entries)).toBe(true);
    expect(typeof aRes.body.smtpConfigured).toBe("boolean");

    const aEntries = aRes.body.entries as LogEntry[];
    const aToday = aEntries.find((e) => e.digestDate === today);
    expect(aToday).toBeDefined();
    // A's two rows aggregate into a single date bucket.
    expect(aToday!.totalRecipients).toBe(2);
    expect(aToday!.sentCount).toBe(1);
    expect(aToday!.skippedCount).toBe(1);
    expect(aToday!.failedCount).toBe(0);
    expect(aToday!.overdueTotal).toBe(4);
    expect(aToday!.upcomingTotal).toBe(2);
    expect(aToday!.statusBreakdown["sent"]).toBe(1);
    expect(aToday!.statusBreakdown["skipped_no_email"]).toBe(1);
    // B's overdue_total (9) must NOT bleed into A's bucket.
    expect(aToday!.overdueTotal).not.toBe(9);

    // Mirror request as org B's admin to confirm B sees its own row and
    // not A's.
    const bRes = await request()
      .get("/api/crm/tasks/followup-digest/log?days=2")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(bRes.status).toBe(200);
    const bEntries = bRes.body.entries as LogEntry[];
    const bToday = bEntries.find((e) => e.digestDate === today);
    expect(bToday).toBeDefined();
    expect(bToday!.totalRecipients).toBe(1);
    expect(bToday!.sentCount).toBe(1);
    expect(bToday!.overdueTotal).toBe(9);
    expect(bToday!.upcomingTotal).toBe(3);
  });
});
