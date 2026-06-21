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
 *
 * Task #1244 — the same endpoint now accepts a `recipientType` query
 * param so receptionists and clinic admins get an org-wide inbox bell
 * (`coordinator` for reception staff, `department` for admins). The
 * additional suite proves the role-gating and the org-wide bucket
 * behaviour:
 *
 *   5. A receptionist can list + clear `coordinator` rows but is
 *      forbidden (403) from `department`.
 *   6. An admin can list + clear `department` rows.
 *   7. A therapist asking for `coordinator`/`department` is forbidden.
 *   8. Org-wide rows show up for every eligible user in the org and
 *      never leak across orgs (org_id is the boundary; the per-user
 *      recipient_id filter is dropped for org-wide buckets).
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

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

// Task #1244 — role-scoped (org-wide) inbox callers.
let receptionToken = "";
let reception2Token = "";
let adminToken = "";
let otherOrgReceptionToken = "";
let receptionUserId = 0;
let reception2UserId = 0;
let adminUserId = 0;
let otherOrgReceptionUserId = 0;
let receptionSessionId = 0;
let reception2SessionId = 0;
let adminSessionId = 0;
let otherOrgReceptionSessionId = 0;

async function seedFixtures(): Promise<void> {
  // `org_settings.org_id` + its unique index are now provided by
  // migration 0005 (lib/db/drizzle/0005_org_settings_org_id.sql), so no
  // in-test ALTER is required here.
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
  // Task #1244 — the inbox routes sit behind the physio feature guard
  // (PHYSIO_MODULE_DISABLED), so the cross-org test's OTHER_ORG_ID
  // receptionist also needs the module enabled or every request 403s
  // before the role-gate runs.
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${OTHER_ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(OTHER_ORG_ID, {
    physioModuleEnabled: true,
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

  // Task #1244 — role-scoped callers. Each gets a real session row so
  // requireAuth passes; the JWT `role` is what the inbox role-gate
  // keys off. We mint a receptionist + a second receptionist (to prove
  // org-wide rows fan out to every eligible user), an org admin, and a
  // receptionist in a DIFFERENT org (to prove org-wide rows never
  // leak across tenants).
  async function mkUser(
    username: string,
    role: string,
    orgId: number,
  ): Promise<{ userId: number; sessionId: number; jwtToken: string }> {
    const ures = await db.execute<{ id: number }>(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${username}, 'x', ${username}, ${role}, NULL, true)
      RETURNING id
    `);
    const uid = Number(ures.rows[0]!.id);
    const sres = await db.execute<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${uid}, NULL, now(), now() + interval '1 hour', true)
      RETURNING id
    `);
    const sid = Number(sres.rows[0]!.id);
    const jwtToken = jwt.sign(
      { userId: uid, username, role, branchId: null, orgId, sessionId: sid },
      JWT_SECRET,
      { expiresIn: "1h" },
    );
    return { userId: uid, sessionId: sid, jwtToken };
  }

  const recA = await mkUser(`rcp-${TAG}-a`, "receptionist", ORG_ID);
  receptionUserId = recA.userId;
  receptionSessionId = recA.sessionId;
  receptionToken = recA.jwtToken;

  const recB = await mkUser(`rcp-${TAG}-b`, "receptionist", ORG_ID);
  reception2UserId = recB.userId;
  reception2SessionId = recB.sessionId;
  reception2Token = recB.jwtToken;

  const adm = await mkUser(`adm-${TAG}`, "org_admin", ORG_ID);
  adminUserId = adm.userId;
  adminSessionId = adm.sessionId;
  adminToken = adm.jwtToken;

  const recOther = await mkUser(`rcp-${TAG}-o`, "receptionist", OTHER_ORG_ID);
  otherOrgReceptionUserId = recOther.userId;
  otherOrgReceptionSessionId = recOther.sessionId;
  otherOrgReceptionToken = recOther.jwtToken;
});

beforeEach(async () => {
  await clearOrgState();
});

afterAll(async () => {
  await clearOrgState();
  for (const sid of [
    sessionId,
    otherSessionId,
    receptionSessionId,
    reception2SessionId,
    adminSessionId,
    otherOrgReceptionSessionId,
  ]) {
    if (sid) await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sid};`).catch(() => {});
  }
  for (const uid of [
    userId,
    otherUserId,
    receptionUserId,
    reception2UserId,
    adminUserId,
    otherOrgReceptionUserId,
  ]) {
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

// Task #1244 — org-wide (coordinator / department) inbox buckets.
// These rows carry NO recipient_id; the dispatcher addresses them to
// the organisation, and the inbox route drops the per-user filter when
// the requested recipientType is org-wide. Access is role-gated.
async function recordCoordinatorEvent(orgId: number, detail: string): Promise<void> {
  // `physio_self_rebooked` is registered as an in_app coordinator
  // event, so this writes exactly the org-wide reception-inbox row the
  // dispatcher produces in production (recipient_id null).
  await recordPhysioEvent("physio_self_rebooked", {
    orgId,
    recipientType: "coordinator",
    recipientId: null,
    message: detail,
    payload: { detail },
  });
}

async function recordDepartmentEvent(orgId: number, detail: string): Promise<void> {
  // `physio_referral_created` is registered as an in_app department
  // event — the admin-facing org-wide inbox row.
  await recordPhysioEvent("physio_referral_created", {
    orgId,
    recipientType: "department",
    recipientId: null,
    message: detail,
    payload: { detail },
  });
}

describe("Task #1244 — role-scoped org-wide notification inbox", () => {
  it("lets a receptionist list and clear coordinator rows", async () => {
    await recordCoordinatorEvent(ORG_ID, "Coord 1");
    await recordCoordinatorEvent(ORG_ID, "Coord 2");
    // A therapist-targeted row in the same org must NOT bleed into the
    // coordinator bucket.
    await recordLateArrival(userId, ORG_ID, "Therapist only");

    const list = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.rows).toHaveLength(2);
    expect(list.body.unreadCount).toBe(2);
    const messages = list.body.rows.map((r: any) => r.message).sort();
    expect(messages).toEqual(["Coord 1", "Coord 2"]);

    // read-all on the coordinator bucket clears every coordinator row.
    const clear = await request()
      .post("/api/physio/notifications/inbox/read-all?recipientType=coordinator")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(clear.status, JSON.stringify(clear.body)).toBe(200);
    expect(clear.body.updated).toBe(2);

    const after = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(after.body.unreadCount).toBe(0);
    expect(after.body.rows).toHaveLength(0);
  });

  it("lets a receptionist clear a single coordinator row by id", async () => {
    await recordCoordinatorEvent(ORG_ID, "Coord single");

    const list = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(list.body.rows).toHaveLength(1);
    const targetId = list.body.rows[0].id;

    const mark = await request()
      .post(`/api/physio/notifications/inbox/${targetId}/read?recipientType=coordinator`)
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(mark.status, JSON.stringify(mark.body)).toBe(200);
    expect(mark.body.id).toBe(targetId);
    expect(mark.body.readAt).not.toBeNull();

    const after = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(after.body.unreadCount).toBe(0);
  });

  it("forbids a receptionist from the department bucket", async () => {
    await recordDepartmentEvent(ORG_ID, "Dept row");

    const list = await request()
      .get("/api/physio/notifications/inbox?recipientType=department")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(list.status).toBe(403);
    expect(list.body.code).toBe("INBOX_FORBIDDEN_FOR_ROLE");

    // The clear mutations are gated the same way.
    const clearAll = await request()
      .post("/api/physio/notifications/inbox/read-all?recipientType=department")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(clearAll.status).toBe(403);

    const clearOne = await request()
      .post("/api/physio/notifications/inbox/1/read?recipientType=department")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(clearOne.status).toBe(403);
  });

  it("lets an admin list and clear department rows", async () => {
    await recordDepartmentEvent(ORG_ID, "Dept 1");
    await recordDepartmentEvent(ORG_ID, "Dept 2");

    const list = await request()
      .get("/api/physio/notifications/inbox?recipientType=department")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.rows).toHaveLength(2);
    expect(list.body.unreadCount).toBe(2);

    const clear = await request()
      .post("/api/physio/notifications/inbox/read-all?recipientType=department")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(clear.status, JSON.stringify(clear.body)).toBe(200);
    expect(clear.body.updated).toBe(2);

    const after = await request()
      .get("/api/physio/notifications/inbox?recipientType=department")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(after.body.unreadCount).toBe(0);
  });

  it("lets an admin also read the coordinator bucket", async () => {
    // Admins are eligible for both org-wide buckets.
    await recordCoordinatorEvent(ORG_ID, "Coord for admin");

    const list = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.unreadCount).toBe(1);
  });

  it("forbids a therapist from coordinator and department buckets", async () => {
    await recordCoordinatorEvent(ORG_ID, "Coord");
    await recordDepartmentEvent(ORG_ID, "Dept");

    const coord = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${token}`);
    expect(coord.status).toBe(403);
    expect(coord.body.code).toBe("INBOX_FORBIDDEN_FOR_ROLE");

    const dept = await request()
      .get("/api/physio/notifications/inbox?recipientType=department")
      .set("Authorization", `Bearer ${token}`);
    expect(dept.status).toBe(403);
    expect(dept.body.code).toBe("INBOX_FORBIDDEN_FOR_ROLE");

    // The therapist's own personal inbox is still reachable.
    const own = await request()
      .get("/api/physio/notifications/inbox")
      .set("Authorization", `Bearer ${token}`);
    expect(own.status).toBe(200);
  });

  it("shows org-wide rows to every eligible user and never across orgs", async () => {
    await recordCoordinatorEvent(ORG_ID, "Org-wide coord");
    // Same recipientType, different org — must stay invisible to ORG_ID
    // callers and visible to the OTHER_ORG receptionist.
    await recordCoordinatorEvent(OTHER_ORG_ID, "Other org coord");

    // Both eligible users in ORG_ID see the single org-wide row...
    const recA = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(recA.body.unreadCount).toBe(1);
    expect(recA.body.rows.map((r: any) => r.message)).toEqual(["Org-wide coord"]);

    const recB = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${reception2Token}`);
    expect(recB.body.unreadCount).toBe(1);
    expect(recB.body.rows.map((r: any) => r.message)).toEqual(["Org-wide coord"]);

    // ...and the other org's receptionist sees only their own org's row.
    const recOther = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${otherOrgReceptionToken}`);
    expect(recOther.body.unreadCount).toBe(1);
    expect(recOther.body.rows.map((r: any) => r.message)).toEqual(["Other org coord"]);

    // When the first receptionist clears the bucket, it clears for the
    // whole org (the second receptionist also sees zero) but the other
    // org is untouched.
    const clear = await request()
      .post("/api/physio/notifications/inbox/read-all?recipientType=coordinator")
      .set("Authorization", `Bearer ${receptionToken}`);
    expect(clear.body.updated).toBe(1);

    const recBAfter = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${reception2Token}`);
    expect(recBAfter.body.unreadCount).toBe(0);

    const recOtherAfter = await request()
      .get("/api/physio/notifications/inbox?recipientType=coordinator")
      .set("Authorization", `Bearer ${otherOrgReceptionToken}`);
    expect(recOtherAfter.body.unreadCount).toBe(1);
  });
});
