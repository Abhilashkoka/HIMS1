import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__purgerlog690__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_690;
const PERIOD_RECENT = `${TAG}-2026-05-27`;
const PERIOD_OLDER = `${TAG}-2026-05-26`;
const DIGEST_DATE_RECENT = "2126-05-27";
const DIGEST_DATE_OLDER = "2126-05-26";

let adminUserId = 0;
let adminToken = "";
let viewerUserId = 0;
let viewerToken = "";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: ReturnType<typeof sql>): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

function makeToken(userId: number, sessionId: number, username: string, role: string) {
  return jwt.sign(
    { userId, username, role, branchId: null, sessionId, orgId: ORG_ID },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

interface PurgerDigestLogEntry {
  digestDate: string;
  periodId: string;
  status: string;
  recipients: number;
  deliveryRuns: number;
  deliveryCleared: number;
  deliveryFailures: number;
  deliveryNearCap: number;
  sharedRuns: number;
  sharedCleared: number;
  sharedFailures: number;
  sentAt: string;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  // The log table is created lazily on the first read/write through the
  // helper, so trigger that here before our INSERT.
  const svc = await import("../services/webhook-purger-digest");
  await svc.listPurgerDigestLog(1);

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-adm`}, 'x', ${`${TAG}-adm`}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number(ua.rows[0]!.id);
  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminToken = makeToken(adminUserId, Number(sa.rows[0]!.id), `${TAG}-adm`, "org_admin");

  // requireRole auto-allows org_admin/super_admin, so a non-admin role
  // (doctor) is needed to exercise the 403 path.
  const uv = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-doc`}, 'x', ${`${TAG}-doc`}, 'doctor', NULL, true) RETURNING id
  `);
  viewerUserId = Number(uv.rows[0]!.id);
  const sv = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${viewerUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  viewerToken = makeToken(viewerUserId, Number(sv.rows[0]!.id), `${TAG}-doc`, "doctor");

  await exec(sql`
    DELETE FROM webhook_purger_digest_log WHERE period_id LIKE ${`${TAG}%`}
  `);

  // Future sent_at values keep these rows globally newest, so limit=1
  // and the default-limit assertions can match them deterministically
  // against pollution from other tests in the same vitest run. The
  // purger digest is process-global (no org_id), so we just key our
  // seeded rows by the PID-tagged period_id.
  await exec(sql`
    INSERT INTO webhook_purger_digest_log
      (digest_date, period_id, status, recipients,
       delivery_runs, delivery_cleared, delivery_failures, delivery_near_cap,
       shared_runs, shared_cleared, shared_failures, sent_at)
    VALUES
      (${DIGEST_DATE_OLDER}, ${PERIOD_OLDER}, 'sent', 3,
       7, 5, 2, 1, 4, 3, 1, NOW() + interval '1 hour'),
      (${DIGEST_DATE_RECENT}, ${PERIOD_RECENT}, 'skipped_no_activity', 0,
       0, 0, 0, 0, 0, 0, 0, NOW() + interval '2 hours')
  `);
});

afterAll(async () => {
  try {
    await exec(sql`
      DELETE FROM webhook_purger_digest_log WHERE period_id LIKE ${`${TAG}%`}
    `);
    if (viewerUserId) {
      await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${viewerUserId}`);
      await exec(sql`DELETE FROM auth_users WHERE id = ${viewerUserId}`);
    }
    if (adminUserId) {
      await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
      await exec(sql`DELETE FROM auth_users WHERE id = ${adminUserId}`);
    }
  } catch { /* best-effort */ }
});

describe("GET /api/admin/webhook-purger-digest-log", () => {
  it("returns both seeded rows ordered by sent_at DESC with the documented wire shape", async () => {
    const res = await request()
      .get("/api/admin/webhook-purger-digest-log?limit=100")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(typeof res.body.smtpConfigured).toBe("boolean");
    expect(Array.isArray(res.body.entries)).toBe(true);

    const entries: PurgerDigestLogEntry[] = res.body.entries;
    const ours = entries.filter(e => e.periodId.startsWith(TAG));
    expect(ours).toHaveLength(2);

    expect(ours[0]!.periodId).toBe(PERIOD_RECENT);
    expect(ours[1]!.periodId).toBe(PERIOD_OLDER);
    expect(new Date(ours[0]!.sentAt).getTime()).toBeGreaterThan(
      new Date(ours[1]!.sentAt).getTime(),
    );

    for (const e of ours) {
      expect(typeof e.digestDate).toBe("string");
      expect(typeof e.periodId).toBe("string");
      expect(typeof e.status).toBe("string");
      expect(typeof e.recipients).toBe("number");
      expect(typeof e.deliveryRuns).toBe("number");
      expect(typeof e.deliveryCleared).toBe("number");
      expect(typeof e.deliveryFailures).toBe("number");
      expect(typeof e.deliveryNearCap).toBe("number");
      expect(typeof e.sharedRuns).toBe("number");
      expect(typeof e.sharedCleared).toBe("number");
      expect(typeof e.sharedFailures).toBe("number");
      expect(typeof e.sentAt).toBe("string");
      expect(Number.isFinite(new Date(e.sentAt).getTime())).toBe(true);
    }

    const recent = ours.find(e => e.periodId === PERIOD_RECENT)!;
    const older = ours.find(e => e.periodId === PERIOD_OLDER)!;
    expect(recent.digestDate).toBe(DIGEST_DATE_RECENT);
    expect(recent.status).toBe("skipped_no_activity");
    expect(recent.recipients).toBe(0);
    expect(recent.deliveryRuns).toBe(0);
    expect(recent.deliveryCleared).toBe(0);
    expect(recent.deliveryFailures).toBe(0);
    expect(recent.deliveryNearCap).toBe(0);
    expect(recent.sharedRuns).toBe(0);
    expect(recent.sharedCleared).toBe(0);
    expect(recent.sharedFailures).toBe(0);
    expect(older.digestDate).toBe(DIGEST_DATE_OLDER);
    expect(older.status).toBe("sent");
    expect(older.recipients).toBe(3);
    expect(older.deliveryRuns).toBe(7);
    expect(older.deliveryCleared).toBe(5);
    expect(older.deliveryFailures).toBe(2);
    expect(older.deliveryNearCap).toBe(1);
    expect(older.sharedRuns).toBe(4);
    expect(older.sharedCleared).toBe(3);
    expect(older.sharedFailures).toBe(1);
  });

  it("rejects callers without an admin role with 403", async () => {
    const res = await request()
      .get("/api/admin/webhook-purger-digest-log")
      .set("Authorization", `Bearer ${viewerToken}`);

    expect(res.status).toBe(403);
    expect(res.body?.entries).toBeUndefined();
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request().get("/api/admin/webhook-purger-digest-log");
    expect(res.status).toBe(401);
    expect(res.body?.entries).toBeUndefined();
  });

  it("honours ?limit=1 by returning only the most recent row", async () => {
    const res = await request()
      .get("/api/admin/webhook-purger-digest-log?limit=1")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const entries: PurgerDigestLogEntry[] = res.body.entries;
    expect(entries).toHaveLength(1);
    // PERIOD_RECENT is the globally newest row (NOW + 2h).
    expect(entries[0]!.periodId).toBe(PERIOD_RECENT);
    expect(entries[0]!.status).toBe("skipped_no_activity");
  });

  it("falls back to safe defaults when ?limit= is invalid or absurd", async () => {
    // NaN / negative / zero -> route default of 20.
    for (const q of ["abc", "-5", "0"]) {
      const res = await request()
        .get(`/api/admin/webhook-purger-digest-log?limit=${q}`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(res.status).toBe(200);
      const entries: PurgerDigestLogEntry[] = res.body.entries;
      expect(entries.length).toBeLessThanOrEqual(20);
      expect(entries.filter(e => e.periodId.startsWith(TAG))).toHaveLength(2);
    }

    // Helper-side clamp at 100 keeps a huge limit from dumping the
    // entire table to the admin browser.
    const huge = await request()
      .get("/api/admin/webhook-purger-digest-log?limit=999999")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(huge.status).toBe(200);
    const hugeEntries: PurgerDigestLogEntry[] = huge.body.entries;
    expect(hugeEntries.length).toBeLessThanOrEqual(100);
    expect(hugeEntries.filter(e => e.periodId.startsWith(TAG))).toHaveLength(2);
  });
});
