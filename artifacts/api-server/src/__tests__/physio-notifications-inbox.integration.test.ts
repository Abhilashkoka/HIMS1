/**
 * Task #1147 — therapist in-app notification inbox.
 *
 * The endpoint surfaces unread `recipient_type='physio'` rows from
 * `physio_notifications_log` for the calling user as the dashboard's
 * bell feed. Tests cover:
 *
 *   1. The unread inbox returns rows targeted at this physio and
 *      DOES NOT leak rows targeted at another physio (or another
 *      org) — recipient_id+org are the security boundary.
 *   2. POST /inbox/:id/read flips one row to read; the next list
 *      returns it only when `unread=false`.
 *   3. POST /inbox/read-all clears the whole unread set in one call.
 *   4. The unread count is returned alongside `rows` so the bell
 *      badge stays accurate when the list is paginated.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";
import { recordPhysioEvent } from "../services/physio/notificationTypes";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1147${process.pid}`;

// Namespaced into the 1_147_xxx range so cleanup is precise.
const ORG_ID = 1_147_001;
const OTHER_ORG_ID = 1_147_002;
const DEPT_ID = 1_147_501;
const DOCTOR_ID = 1_147_701;
const PATIENT_ID = 1_147_801;

let app: any;
let request: any;
let token = "";
let otherToken = "";
let userId = 0;
let otherUserId = 0;
let sessionId = 0;
let otherSessionId = 0;

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  // The original org_settings table was a single-row config and
  // didn't have an `org_id` column. The multi-tenant physio settings
  // helpers expect to read/write per-org rows keyed on org_id, so
  // make sure the column + uniqueness exist before seeding. (Mirrors
  // physio-reviews-crud.integration.test.ts.)
  await db.execute(sql`
    ALTER TABLE org_settings
      ADD COLUMN IF NOT EXISTS org_id INTEGER;
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS org_settings_org_id_uq
      ON org_settings(org_id);
  `);
  // Task #1147 — apply the read_at column + partial unread index
  // (migration 0010) on test DBs that haven't run the migration. The
  // bootstrap helper only ensures the original 0006 shape, so we
  // patch in the new column the same way 0010 does in production.
  await db.execute(sql`
    ALTER TABLE physio_notifications_log
      ADD COLUMN IF NOT EXISTS read_at TIMESTAMPTZ;
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS physio_notif_inbox_unread_idx
      ON physio_notifications_log(org_id, recipient_type, recipient_id, channel)
      WHERE read_at IS NULL;
  `);
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Inbox ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Inbox', 'Therapist', 'Physiotherapy', ${DEPT_ID}, '+10000001147',
            ${`PHY-IN-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-${TAG}`}, 'Inbox', 'Patient', '1990-01-01',
            'female', '+19999991147', ${`p1147@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    physioLateArrivalNotifyEnabled: true,
  });
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID});`);
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();

  const u = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-${TAG}-a`}, 'x', 'Physio Inbox A', 'physiotherapist', NULL, true)
    RETURNING id
  `);
  userId = Number(u.rows[0]!.id);
  const s = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  sessionId = Number(s.rows[0]!.id);
  token = jwt.sign(
    {
      userId,
      username: `phy-${TAG}-a`,
      role: "physiotherapist",
      branchId: null,
      orgId: ORG_ID,
      sessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  // Second user — used to prove the inbox doesn't leak across
  // physios. Same org so we can write rows for them and confirm the
  // first user's inbox stays clean.
  const u2 = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-${TAG}-b`}, 'x', 'Physio Inbox B', 'physiotherapist', NULL, true)
    RETURNING id
  `);
  otherUserId = Number(u2.rows[0]!.id);
  const s2 = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${otherUserId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  otherSessionId = Number(s2.rows[0]!.id);
  otherToken = jwt.sign(
    {
      userId: otherUserId,
      username: `phy-${TAG}-b`,
      role: "physiotherapist",
      branchId: null,
      orgId: ORG_ID,
      sessionId: otherSessionId,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
});

beforeEach(async () => {
  await clearOrgState();
});

afterAll(async () => {
  await clearOrgState();
  for (const sid of [sessionId, otherSessionId]) {
    if (sid) await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sid};`).catch(() => {});
  }
  for (const uid of [userId, otherUserId]) {
    if (uid) await db.execute(sql`DELETE FROM auth_users WHERE id = ${uid};`).catch(() => {});
  }
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

async function recordLateArrival(forUserId: number, orgId: number, detail: string): Promise<void> {
  // Use the same helper the late-arrival path uses so we exercise
  // the real persistence shape (status='sent', delivered=true,
  // payload jsonb). recordPhysioEvent fans out to all registered
  // channels; the inbox query filters to channel='in_app' so the
  // whatsapp row is implicitly ignored.
  await recordPhysioEvent("physio_late_arrival", {
    orgId,
    appointmentId: null,
    recipientType: "physio",
    recipientId: forUserId,
    message: detail,
    payload: { detail, minutes_late: 5 },
  });
}

describe("Task #1147 — physio in-app notification inbox", () => {
  it("returns only rows addressed to the calling physio in their own org", async () => {
    await recordLateArrival(userId, ORG_ID, "Mine 1");
    await recordLateArrival(userId, ORG_ID, "Mine 2");
    await recordLateArrival(otherUserId, ORG_ID, "Theirs same org");
    await recordLateArrival(userId, OTHER_ORG_ID, "Mine other org");

    const res = await request()
      .get("/api/physio/notifications/inbox")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.unreadCount).toBe(2);
    const messages = res.body.rows.map((r: any) => r.message).sort();
    expect(messages).toEqual(["Mine 1", "Mine 2"]);
    for (const r of res.body.rows) {
      expect(r.notificationType).toBe("physio_late_arrival");
      expect(r.readAt).toBeNull();
    }
  });

  it("marks a single row as read and stops returning it on the unread feed", async () => {
    await recordLateArrival(userId, ORG_ID, "Row A");
    await recordLateArrival(userId, ORG_ID, "Row B");

    const list1 = await request()
      .get("/api/physio/notifications/inbox")
      .set("Authorization", `Bearer ${token}`);
    expect(list1.body.unreadCount).toBe(2);
    const targetId = list1.body.rows[0].id;

    const mark = await request()
      .post(`/api/physio/notifications/inbox/${targetId}/read`)
      .set("Authorization", `Bearer ${token}`);
    expect(mark.status, JSON.stringify(mark.body)).toBe(200);
    expect(mark.body.id).toBe(targetId);
    expect(mark.body.readAt).not.toBeNull();

    const list2 = await request()
      .get("/api/physio/notifications/inbox")
      .set("Authorization", `Bearer ${token}`);
    expect(list2.body.rows).toHaveLength(1);
    expect(list2.body.unreadCount).toBe(1);

    // unread=false includes the now-read row alongside the still-unread one.
    const list3 = await request()
      .get("/api/physio/notifications/inbox?unread=false")
      .set("Authorization", `Bearer ${token}`);
    expect(list3.body.rows).toHaveLength(2);
    // unreadCount stays scoped to truly unread rows even when
    // `unread=false` widens the list.
    expect(list3.body.unreadCount).toBe(1);
  });

  it("refuses to mark another physio's row as read", async () => {
    await recordLateArrival(otherUserId, ORG_ID, "Theirs");
    const r = await db.execute<{ id: number }>(sql`
      SELECT id FROM physio_notifications_log
       WHERE org_id = ${ORG_ID} AND recipient_id = ${otherUserId}
       ORDER BY id DESC LIMIT 1
    `);
    const otherRowId = r.rows[0]!.id;

    const res = await request()
      .post(`/api/physio/notifications/inbox/${otherRowId}/read`)
      .set("Authorization", `Bearer ${token}`);
    // 404, not 403, so we don't leak whether the row exists.
    expect(res.status).toBe(404);

    // The row is still unread for its actual owner.
    const ownerList = await request()
      .get("/api/physio/notifications/inbox")
      .set("Authorization", `Bearer ${otherToken}`);
    expect(ownerList.body.unreadCount).toBe(1);
  });

  it("clears every unread row for the caller via read-all", async () => {
    await recordLateArrival(userId, ORG_ID, "x1");
    await recordLateArrival(userId, ORG_ID, "x2");
    await recordLateArrival(userId, ORG_ID, "x3");
    await recordLateArrival(otherUserId, ORG_ID, "not mine");

    const res = await request()
      .post(`/api/physio/notifications/inbox/read-all`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.updated).toBe(3);

    const after = await request()
      .get("/api/physio/notifications/inbox")
      .set("Authorization", `Bearer ${token}`);
    expect(after.body.unreadCount).toBe(0);
    expect(after.body.rows).toHaveLength(0);

    // The other physio's row is untouched.
    const others = await request()
      .get("/api/physio/notifications/inbox")
      .set("Authorization", `Bearer ${otherToken}`);
    expect(others.body.unreadCount).toBe(1);
  });

  it("rejects unauthenticated callers with 401", async () => {
    const res = await request().get("/api/physio/notifications/inbox");
    expect(res.status).toBe(401);
  });
});
