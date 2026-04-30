import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__rescuelog646__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_646;
const PERIOD_RECENT = `${TAG}-2026-W18`;
const PERIOD_OLDER = `${TAG}-2026-W17`;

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

interface DigestLogEntry {
  orgId: number;
  periodId: string;
  comboCount: number;
  deliveriesTotal: number;
  subscriptionsTotal: number;
  recipientCount: number;
  status: string;
  sentAt: string;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  // The log table is created lazily on the first read/write through the
  // helper, so trigger that here before our INSERT.
  const svc = await import("../services/webhook-filter-rescue-digest");
  await svc.listFilterRescueDigestLog(1);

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

  await exec(sql`DELETE FROM webhook_filter_rescue_digest_log WHERE org_id = ${ORG_ID}`);

  // Future sent_at values keep these rows globally newest, so limit=1
  // and the default-limit assertions can match them deterministically
  // against pollution from other tests in the same vitest run.
  await exec(sql`
    INSERT INTO webhook_filter_rescue_digest_log
      (org_id, period_id, combo_count, deliveries_total, subscriptions_total,
       recipient_count, status, sent_at)
    VALUES
      (${ORG_ID}, ${PERIOD_OLDER}, 4, 12, 3, 2, 'sent',
       NOW() + interval '1 hour'),
      (${ORG_ID}, ${PERIOD_RECENT}, 0, 0, 0, 0, 'skipped_no_events',
       NOW() + interval '2 hours')
  `);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_filter_rescue_digest_log WHERE org_id = ${ORG_ID}`);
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

describe("GET /api/admin/webhook-filter-rescue-digest-log", () => {
  it("returns both seeded rows ordered by sent_at DESC with the documented wire shape", async () => {
    const res = await request()
      .get("/api/admin/webhook-filter-rescue-digest-log?limit=200")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.entries)).toBe(true);

    const entries: DigestLogEntry[] = res.body.entries;
    const ours = entries.filter(e => e.orgId === ORG_ID);
    expect(ours).toHaveLength(2);

    expect(ours[0]!.periodId).toBe(PERIOD_RECENT);
    expect(ours[1]!.periodId).toBe(PERIOD_OLDER);
    expect(new Date(ours[0]!.sentAt).getTime()).toBeGreaterThan(
      new Date(ours[1]!.sentAt).getTime(),
    );

    for (const e of ours) {
      expect(typeof e.orgId).toBe("number");
      expect(typeof e.periodId).toBe("string");
      expect(typeof e.comboCount).toBe("number");
      expect(typeof e.deliveriesTotal).toBe("number");
      expect(typeof e.subscriptionsTotal).toBe("number");
      expect(typeof e.recipientCount).toBe("number");
      expect(typeof e.status).toBe("string");
      expect(typeof e.sentAt).toBe("string");
      expect(Number.isFinite(new Date(e.sentAt).getTime())).toBe(true);
    }

    const recent = ours.find(e => e.periodId === PERIOD_RECENT)!;
    const older = ours.find(e => e.periodId === PERIOD_OLDER)!;
    expect(recent.status).toBe("skipped_no_events");
    expect(recent.comboCount).toBe(0);
    expect(recent.deliveriesTotal).toBe(0);
    expect(recent.subscriptionsTotal).toBe(0);
    expect(recent.recipientCount).toBe(0);
    expect(older.status).toBe("sent");
    expect(older.comboCount).toBe(4);
    expect(older.deliveriesTotal).toBe(12);
    expect(older.subscriptionsTotal).toBe(3);
    expect(older.recipientCount).toBe(2);
  });

  it("rejects callers without an admin role with 403", async () => {
    const res = await request()
      .get("/api/admin/webhook-filter-rescue-digest-log")
      .set("Authorization", `Bearer ${viewerToken}`);

    expect(res.status).toBe(403);
    expect(res.body?.entries).toBeUndefined();
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request().get("/api/admin/webhook-filter-rescue-digest-log");
    expect(res.status).toBe(401);
    expect(res.body?.entries).toBeUndefined();
  });

  it("honours ?limit=1 by returning only the most recent row", async () => {
    const res = await request()
      .get("/api/admin/webhook-filter-rescue-digest-log?limit=1")
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const entries: DigestLogEntry[] = res.body.entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.orgId).toBe(ORG_ID);
    expect(entries[0]!.periodId).toBe(PERIOD_RECENT);
    expect(entries[0]!.status).toBe("skipped_no_events");
  });

  it("falls back to safe defaults when ?limit= is invalid or absurd", async () => {
    // NaN / negative / zero -> route default of 20.
    for (const q of ["abc", "-5", "0"]) {
      const res = await request()
        .get(`/api/admin/webhook-filter-rescue-digest-log?limit=${q}`)
        .set("Authorization", `Bearer ${adminToken}`);
      expect(res.status).toBe(200);
      const entries: DigestLogEntry[] = res.body.entries;
      expect(entries.length).toBeLessThanOrEqual(20);
      expect(entries.filter(e => e.orgId === ORG_ID)).toHaveLength(2);
    }

    // Helper-side clamp at 200 keeps a huge limit from dumping the
    // entire table to the admin browser.
    const huge = await request()
      .get("/api/admin/webhook-filter-rescue-digest-log?limit=999999")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(huge.status).toBe(200);
    const hugeEntries: DigestLogEntry[] = huge.body.entries;
    expect(hugeEntries.length).toBeLessThanOrEqual(200);
    expect(hugeEntries.filter(e => e.orgId === ORG_ID)).toHaveLength(2);
  });
});
