/**
 * Task #1126 — late-arrival therapist notification.
 *
 * When sessions.ts auto-promotes attendance from `present` → `late`
 * (because the recorded check-in time is past the configured grace
 * window), the route MUST enqueue a `physio_late_arrival` row in
 * `physio_notifications_log` for the assigned therapist with the
 * patient name, scheduled time, and minutes late embedded in the
 * payload + message — UNLESS the per-org Physio Settings toggle
 * `physioLateArrivalNotifyEnabled` is OFF, in which case no row is
 * written.
 *
 * Notes:
 *   - We only assert the in-app row exists (channel="in_app") since
 *     the WhatsApp row depends on the dispatcher's provider seam,
 *     which is mocked separately in the dispatcher test.
 *   - On-time check-ins must NOT enqueue a row.
 *   - PUT re-evaluation that flips present → late MUST notify.
 *   - PUT re-evaluation that flips late → present (caller corrects
 *     the time) MUST NOT re-notify.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { updatePhysioSettings } from "../services/physio/settings";
import { setNotificationMute } from "../services/physio/snoozes";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1126${process.pid}`;

// Namespaced into the 1_126_xxx range so cleanup is precise and
// fixtures don't collide with other physio tests (e.g. 1_092_xxx).
const ORG_ID = 1_126_001;
const BRANCH_ID = 1_126_991;
const DOCTOR_ID = 1_126_701;
const PATIENT_ID = 1_126_801;
const DEPT_ID = 1_126_501;

let app: any;
let request: any;
let token = "";
let userId = 0;
let sessionId = 0;

async function seedFixtures(): Promise<void> {
  // `org_settings.org_id` and the unique index that the physio
  // settings upserts rely on are part of the real schema (migration
  // `lib/db/drizzle/0005_org_settings_org_id.sql`), and Task #1148
  // removed the last `id`-keyed reader/writer, so no per-test DDL
  // patch is needed here anymore.
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio Late Notif ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Late', 'Therapist', 'Physiotherapy', ${DEPT_ID}, '+10000001126',
            ${`PHY-LN-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-${TAG}`}, 'Riya', 'Sharma', '1990-01-01',
            'female', '+19999991126', ${`p1126@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    physioGracePeriodMinutes: 10,
    physioLateArrivalNotifyEnabled: true,
  });
}

async function createEpisode(): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'outpatient', 'active', CURRENT_DATE, ${DOCTOR_ID})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function createAppointment(args: {
  episodeId: number;
  date: string;
  startTime: string;
}): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_appointments
      (org_id, branch_id, episode_id, patient_id, physio_id, appointment_type,
       appointment_date, start_time, duration_minutes, appointment_status)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${args.episodeId}, ${PATIENT_ID}, ${DOCTOR_ID},
       'session', ${args.date}, ${args.startTime}, 30, 'scheduled')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

interface NotifRow {
  notification_type: string;
  channel: string;
  recipient_type: string | null;
  recipient_id: number | null;
  message: string | null;
  payload: Record<string, unknown> | null;
}

async function fetchLateArrivalNotifs(appointmentId: number): Promise<NotifRow[]> {
  const r = await db.execute(sql`
    SELECT notification_type, channel, recipient_type, recipient_id, message, payload
      FROM physio_notifications_log
     WHERE org_id = ${ORG_ID}
       AND appointment_id = ${appointmentId}
       AND notification_type = 'physio_late_arrival'
     ORDER BY id ASC
  `);
  return ((r as unknown as { rows: NotifRow[] }).rows) ?? [];
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_session_notes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_appointments WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
  await updatePhysioSettings(ORG_ID, {
    physioGracePeriodMinutes: 10,
    physioLateArrivalNotifyEnabled: true,
  });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
  await seedFixtures();
  const u = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-${TAG}`}, 'x', 'Physio Late Notif', 'physiotherapist', NULL, true)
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
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: null,
      orgId: ORG_ID,
      sessionId,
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
  if (sessionId) {
    await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId};`).catch(() => {});
  }
  if (userId) {
    await db.execute(sql`DELETE FROM auth_users WHERE id = ${userId};`).catch(() => {});
  }
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

describe("Task #1126 — late-arrival therapist notification", () => {
  it("enqueues a physio_late_arrival row to the assigned therapist when present is auto-promoted to late", async () => {
    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "09:00:00",
    });

    const res = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "09:25",
        attendanceStatus: "present",
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.attendanceStatus).toBe("late");

    const notifs = await fetchLateArrivalNotifs(apptId);
    // Registry: in_app + whatsapp + push ⇒ three rows per event.
    // Task #1209 added the push channel so off-app therapists get a
    // browser-level nudge as well; the dispatcher routes the push
    // row to whichever Web Push subscriptions the assigned therapist
    // has registered.
    expect(notifs.length).toBe(3);
    const channels = notifs.map((n) => n.channel).sort();
    expect(channels).toEqual(["in_app", "push", "whatsapp"]);

    const inApp = notifs.find((n) => n.channel === "in_app")!;
    expect(inApp.recipient_type).toBe("physio");
    expect(inApp.recipient_id).toBe(DOCTOR_ID);
    // Patient name + scheduled slot + minutes-late are baked into the
    // human-readable detail so the in-app notification list is useful
    // without opening the appointment.
    expect(inApp.message).toContain("Riya Sharma");
    expect(inApp.message).toContain("09:00");
    expect(inApp.message).toContain("25");

    const payload = inApp.payload ?? {};
    expect(payload["patient_name"]).toBe("Riya Sharma");
    expect(payload["scheduled_time"]).toBe("09:00");
    expect(payload["minutes_late"]).toBe(25);
    expect(payload["patient_id"]).toBe(PATIENT_ID);
  });

  it("does not enqueue a notification when the check-in is inside the grace window", async () => {
    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "10:00:00",
    });

    const res = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "10:08",
        attendanceStatus: "present",
      });
    expect(res.status).toBe(201);
    expect(res.body.attendanceStatus).toBe("present");

    const notifs = await fetchLateArrivalNotifs(apptId);
    expect(notifs).toEqual([]);
  });

  it("does not enqueue when the org-level toggle physioLateArrivalNotifyEnabled is OFF", async () => {
    await updatePhysioSettings(ORG_ID, { physioLateArrivalNotifyEnabled: false });

    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "11:00:00",
    });

    const res = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "11:25",
        attendanceStatus: "present",
      });
    expect(res.status).toBe(201);
    // The auto-promote MUST still happen — the toggle only suppresses
    // the comms, not the clinical state change.
    expect(res.body.attendanceStatus).toBe("late");

    const notifs = await fetchLateArrivalNotifs(apptId);
    expect(notifs).toEqual([]);
  });

  it("PUT /api/physio/settings round-trips physioLateArrivalNotifyEnabled and the toggle gates notifications end-to-end", async () => {
    // 1. Setting starts ON via beforeEach reseed; flip it OFF via the
    //    public PUT route to prove the zod schema accepts the field
    //    and the column round-trips.
    const off = await request()
      .put("/api/physio/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ physioLateArrivalNotifyEnabled: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.physioLateArrivalNotifyEnabled).toBe(false);

    // GET should reflect the new value.
    const getOff = await request()
      .get("/api/physio/settings")
      .set("Authorization", `Bearer ${token}`);
    expect(getOff.status).toBe(200);
    expect(getOff.body.physioLateArrivalNotifyEnabled).toBe(false);

    // Auto-promote a session; notifications must NOT be enqueued.
    const ep1 = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const appt1 = await createAppointment({
      episodeId: ep1,
      date: today,
      startTime: "08:00:00",
    });
    const r1 = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: ep1,
        sessionDate: today,
        sessionTime: "08:25",
        attendanceStatus: "present",
      });
    expect(r1.status).toBe(201);
    expect(r1.body.attendanceStatus).toBe("late");
    expect(await fetchLateArrivalNotifs(appt1)).toEqual([]);

    // 2. Flip it back ON via the API and prove notifications resume.
    const on = await request()
      .put("/api/physio/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ physioLateArrivalNotifyEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body.physioLateArrivalNotifyEnabled).toBe(true);

    const ep2 = await createEpisode();
    const appt2 = await createAppointment({
      episodeId: ep2,
      date: today,
      startTime: "12:00:00",
    });
    const r2 = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: ep2,
        sessionDate: today,
        sessionTime: "12:25",
        attendanceStatus: "present",
      });
    expect(r2.status).toBe(201);
    expect(r2.body.attendanceStatus).toBe("late");
    const notifs = await fetchLateArrivalNotifs(appt2);
    expect(notifs.length).toBe(3);
  });

  it("does not enqueue when the assigned therapist has personally muted physio_late_arrival (Task #1202)", async () => {
    // Org-wide toggle is ON via beforeEach; only the per-physio mute
    // for this therapist should silence the ping. Other therapists in
    // the same org continue to receive late-arrival alerts.
    await setNotificationMute({
      orgId: ORG_ID,
      physioId: DOCTOR_ID,
      notificationType: "physio_late_arrival",
      muted: true,
    });
    try {
      const epId = await createEpisode();
      const today = new Date().toISOString().slice(0, 10);
      const apptId = await createAppointment({
        episodeId: epId,
        date: today,
        startTime: "13:00:00",
      });
      const res = await request()
        .post("/api/physio/sessions")
        .set("Authorization", `Bearer ${token}`)
        .send({
          episodeId: epId,
          sessionDate: today,
          sessionTime: "13:25",
          attendanceStatus: "present",
        });
      expect(res.status).toBe(201);
      // Auto-promote still happens — the mute only suppresses comms,
      // not the clinical state change.
      expect(res.body.attendanceStatus).toBe("late");
      expect(await fetchLateArrivalNotifs(apptId)).toEqual([]);

      // Un-mute and confirm the next late check-in resumes the ping.
      await setNotificationMute({
        orgId: ORG_ID,
        physioId: DOCTOR_ID,
        notificationType: "physio_late_arrival",
        muted: false,
      });
      const ep2 = await createEpisode();
      const appt2 = await createAppointment({
        episodeId: ep2,
        date: today,
        startTime: "15:00:00",
      });
      const res2 = await request()
        .post("/api/physio/sessions")
        .set("Authorization", `Bearer ${token}`)
        .send({
          episodeId: ep2,
          sessionDate: today,
          sessionTime: "15:25",
          attendanceStatus: "present",
        });
      expect(res2.status).toBe(201);
      expect(res2.body.attendanceStatus).toBe("late");
      // Registry fans out in_app + whatsapp + push (Task #1209) ⇒ three rows
      // once the mute is lifted, matching every other fresh-event assertion
      // in this file (the count here had lagged the push-channel addition).
      expect((await fetchLateArrivalNotifs(appt2)).length).toBe(3);
    } finally {
      // Belt-and-braces cleanup so a failure mid-test doesn't leak the
      // mute row into the next test's beforeEach (which clears
      // notifications_log + appointments but not the mutes table).
      await setNotificationMute({
        orgId: ORG_ID,
        physioId: DOCTOR_ID,
        notificationType: "physio_late_arrival",
        muted: false,
      });
    }
  });

  it("PUT re-evaluation enqueues a notification when the edit flips present → late, but not when it flips late → present", async () => {
    const epId = await createEpisode();
    const today = new Date().toISOString().slice(0, 10);
    const apptId = await createAppointment({
      episodeId: epId,
      date: today,
      startTime: "14:00:00",
    });

    // Start on-time: no notification yet.
    const create = await request()
      .post("/api/physio/sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episodeId: epId,
        sessionDate: today,
        sessionTime: "14:05",
        attendanceStatus: "present",
      });
    expect(create.status).toBe(201);
    expect(create.body.attendanceStatus).toBe("present");
    expect((await fetchLateArrivalNotifs(apptId)).length).toBe(0);

    // Push the time past the grace window → should notify.
    const sid = Number(create.body.id);
    const update = await request()
      .put(`/api/physio/sessions/${sid}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ sessionTime: "14:40" });
    expect(update.status).toBe(200);
    expect(update.body.attendanceStatus).toBe("late");

    const afterFlip = await fetchLateArrivalNotifs(apptId);
    expect(afterFlip.length).toBe(3);
    const inApp = afterFlip.find((n) => n.channel === "in_app")!;
    expect(inApp.payload?.["minutes_late"]).toBe(40);

    // Pull the time back inside the window → must NOT add another row.
    const fix = await request()
      .put(`/api/physio/sessions/${sid}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ sessionTime: "14:07" });
    expect(fix.status).toBe(200);
    expect(fix.body.attendanceStatus).toBe("present");

    const afterFix = await fetchLateArrivalNotifs(apptId);
    expect(afterFix.length).toBe(3); // unchanged
  });
});
