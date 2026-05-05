/**
 * Task #1209 — Web Push delivery of `physio_late_arrival` rows.
 *
 * The notifications dispatcher must:
 *   1. fan a `channel='push'` log row out to every browser/device
 *      subscription the assigned therapist has registered;
 *   2. mark the row `sent` when at least one endpoint accepts the
 *      message (and refresh `last_seen_at` on those subs);
 *   3. prune subscriptions the push service rejects with HTTP 410
 *      (gone) so we don't churn forever; OTHER errors must not
 *      silently delete the row;
 *   4. mark the row `skipped` when the addressed therapist has zero
 *      registered subscriptions, so the in-app + WhatsApp channels
 *      still ship cleanly and the dispatcher viewer surfaces the
 *      gap;
 *   5. carry a deep-link in the payload that lands on
 *      /physio/schedule?appointmentId=N for `physio_late_arrival`,
 *      and a stable `tag` so successive nudges collapse on the OS
 *      shelf.
 *
 * The push transport is mocked via `setPhysioPushProvider` (the
 * same seam pattern used by SMS/WhatsApp tests) so this suite is
 * fully hermetic and never touches a real push service.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { recordPhysioEvent } from "../services/physio/notificationTypes";
import { dispatchPendingPhysioNotifications } from "../services/physio/notifications-dispatcher";
import {
  resetPhysioPushProvider,
  setPhysioPushProvider,
  type PhysioPushPayload,
  type PhysioPushSubscription,
} from "../services/physio/push-provider";
import {
  listSubscriptionsForUser,
  upsertPushSubscription,
} from "../services/physio/push-subscriptions";

const TAG = `1209${process.pid}`;
const ORG_ID = 1_209_001;
const BRANCH_ID = 1_209_991;
const DOCTOR_ID = 1_209_701;
const PATIENT_ID = 1_209_801;
const DEPT_ID = 1_209_501;

interface CapturedSend {
  sub: PhysioPushSubscription;
  payload: PhysioPushPayload;
}

async function ensurePushTable(): Promise<void> {
  // Mirror the migration so the test suite doesn't depend on the
  // production migration runner having executed on this DB. Idempotent.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_push_subscriptions (
      id          SERIAL PRIMARY KEY,
      org_id      INTEGER NOT NULL,
      user_id     INTEGER NOT NULL,
      kind        VARCHAR(16) NOT NULL DEFAULT 'web',
      endpoint    TEXT NOT NULL,
      p256dh_key  TEXT,
      auth_key    TEXT,
      user_agent  TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS physio_push_subs_org_endpoint_uq
      ON physio_push_subscriptions (org_id, endpoint);
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS physio_push_subs_org_user_idx
      ON physio_push_subscriptions (org_id, user_id);
  `);
}

async function seedFixtures(): Promise<void> {
  await ensurePhysioTables();
  await ensurePushTable();
  await db.execute(sql`
    INSERT INTO departments (id, name)
    VALUES (${DEPT_ID}, ${`Physio Push ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors
      (id, first_name, last_name, specialization, department_id, phone,
       license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Push', 'Therapist', 'Physiotherapy', ${DEPT_ID},
            '+10000001209', ${`PHY-PSH-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients
      (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-${TAG}`}, 'Anjali', 'Rao', '1992-03-04',
            'female', '+19999991209', ${`p1209@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_appointments WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_push_subscriptions WHERE org_id = ${ORG_ID};`);
}

async function createEpisode(): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status,
       start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'outpatient', 'active',
       CURRENT_DATE, ${DOCTOR_ID})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function createAppointment(episodeId: number): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_appointments
      (org_id, branch_id, episode_id, patient_id, physio_id,
       appointment_type, appointment_date, start_time, duration_minutes,
       appointment_status)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${episodeId}, ${PATIENT_ID}, ${DOCTOR_ID},
       'session', CURRENT_DATE, '09:00:00', 30, 'scheduled')
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function recordLateArrival(args: {
  episodeId: number;
  appointmentId: number;
}): Promise<void> {
  // Mirror the shape `sessions.ts` produces when it auto-promotes
  // present → late. We only enqueue the rows here; dispatching is the
  // unit-under-test below.
  await recordPhysioEvent("physio_late_arrival", {
    orgId: ORG_ID,
    episodeId: args.episodeId,
    appointmentId: args.appointmentId,
    recipientId: DOCTOR_ID,
    payload: {
      patient_name: "Anjali Rao",
      scheduled_time: "09:00",
      minutes_late: 25,
      patient_id: PATIENT_ID,
    },
    message: "Anjali Rao is 25 min late for the 09:00 session.",
  });
}

async function fetchPushRow(appointmentId: number): Promise<{
  status: string;
  error_message: string | null;
} | null> {
  const r = await db.execute(sql`
    SELECT status, error_message
      FROM physio_notifications_log
     WHERE org_id = ${ORG_ID}
       AND appointment_id = ${appointmentId}
       AND notification_type = 'physio_late_arrival'
       AND channel = 'push'
     ORDER BY id DESC
     LIMIT 1
  `);
  const rows = (r as unknown as {
    rows: Array<{ status: string; error_message: string | null }>;
  }).rows;
  return rows[0] ?? null;
}

beforeAll(async () => {
  // Touch app to ensure module side-effects + DB are warm. Not used
  // for HTTP here — we drive the dispatcher directly.
  await import("../app");
  await seedFixtures();
});

beforeEach(async () => {
  await clearOrgState();
  resetPhysioPushProvider();
});

afterAll(async () => {
  resetPhysioPushProvider();
  await clearOrgState();
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
});

describe("Task #1209 — push delivery for physio_late_arrival", () => {
  it("fans a push row out to every registered subscription and marks it sent with the correct deep-link + tag", async () => {
    const captured: CapturedSend[] = [];
    setPhysioPushProvider({
      async send(sub, payload) {
        captured.push({ sub, payload });
        return { ok: true };
      },
    });
    // Two subscriptions on the same therapist (work laptop + home).
    await upsertPushSubscription({
      orgId: ORG_ID,
      userId: DOCTOR_ID,
      kind: "web",
      endpoint: `https://push.example/work-${TAG}`,
      p256dhKey: "p256dh-work",
      authKey: "auth-work",
      userAgent: "WorkChrome",
    });
    await upsertPushSubscription({
      orgId: ORG_ID,
      userId: DOCTOR_ID,
      kind: "web",
      endpoint: `https://push.example/home-${TAG}`,
      p256dhKey: "p256dh-home",
      authKey: "auth-home",
      userAgent: "HomeChrome",
    });

    const episodeId = await createEpisode();
    const appointmentId = await createAppointment(episodeId);
    await recordLateArrival({ episodeId, appointmentId });

    // Drain the queue. The dispatcher batches every queued row in
    // the org, so push + whatsapp + (in_app already-sent) are
    // walked in a single pass.
    const result = await dispatchPendingPhysioNotifications({
      limit: 50,
      orgId: ORG_ID,
    });
    expect(result.scanned).toBeGreaterThan(0);

    // Both subscriptions received one ping each.
    expect(captured.length).toBe(2);
    const endpoints = captured.map((c) => c.sub.endpoint).sort();
    expect(endpoints).toEqual(
      [`https://push.example/home-${TAG}`, `https://push.example/work-${TAG}`].sort(),
    );

    // Payload shape is identical for both; assert on one.
    const p = captured[0]!.payload;
    expect(p.url).toBe(`/physio/schedule?appointmentId=${appointmentId}`);
    expect(p.tag).toBe(`physio_late_arrival:${appointmentId}`);
    expect(p.title.length).toBeGreaterThan(0);
    expect(p.body).toContain("Anjali Rao");
    expect(p.data).toMatchObject({
      notificationType: "physio_late_arrival",
      appointmentId,
      url: `/physio/schedule?appointmentId=${appointmentId}`,
    });

    const row = await fetchPushRow(appointmentId);
    expect(row?.status).toBe("sent");
    expect(row?.error_message).toBeNull();
  });

  it("marks the push row 'skipped' (no push subscriptions) when the therapist hasn't opted in", async () => {
    let calls = 0;
    setPhysioPushProvider({
      async send() {
        calls++;
        return { ok: true };
      },
    });

    const episodeId = await createEpisode();
    const appointmentId = await createAppointment(episodeId);
    await recordLateArrival({ episodeId, appointmentId });

    await dispatchPendingPhysioNotifications({ limit: 50, orgId: ORG_ID });

    expect(calls).toBe(0);
    const row = await fetchPushRow(appointmentId);
    expect(row?.status).toBe("skipped");
    expect(row?.error_message ?? "").toMatch(/no push subscriptions/i);
  });

  it("prunes subscriptions returning HTTP 410 (gone) and marks the row 'failed' when every endpoint dies", async () => {
    setPhysioPushProvider({
      async send() {
        return { ok: false, gone: true, error: "web-push HTTP 410" };
      },
    });
    await upsertPushSubscription({
      orgId: ORG_ID,
      userId: DOCTOR_ID,
      kind: "web",
      endpoint: `https://push.example/dead-${TAG}`,
      p256dhKey: "p256dh-dead",
      authKey: "auth-dead",
      userAgent: "OldBrowser",
    });

    const episodeId = await createEpisode();
    const appointmentId = await createAppointment(episodeId);
    await recordLateArrival({ episodeId, appointmentId });

    await dispatchPendingPhysioNotifications({ limit: 50, orgId: ORG_ID });

    // The dead subscription is gone from the table.
    const remaining = await listSubscriptionsForUser(ORG_ID, DOCTOR_ID);
    expect(remaining.length).toBe(0);

    const row = await fetchPushRow(appointmentId);
    expect(row?.status).toBe("failed");
    expect(row?.error_message ?? "").toMatch(/410/);
  });

  it("keeps the subscription on a transient failure (no 'gone' flag) and marks the row 'failed'", async () => {
    setPhysioPushProvider({
      async send() {
        return { ok: false, error: "transient: network hiccup" };
      },
    });
    await upsertPushSubscription({
      orgId: ORG_ID,
      userId: DOCTOR_ID,
      kind: "web",
      endpoint: `https://push.example/flaky-${TAG}`,
      p256dhKey: "p256dh-flaky",
      authKey: "auth-flaky",
      userAgent: "FlakyBrowser",
    });

    const episodeId = await createEpisode();
    const appointmentId = await createAppointment(episodeId);
    await recordLateArrival({ episodeId, appointmentId });

    await dispatchPendingPhysioNotifications({ limit: 50, orgId: ORG_ID });

    // Subscription is still around — transient failures must not
    // cause us to evict the user's device.
    const remaining = await listSubscriptionsForUser(ORG_ID, DOCTOR_ID);
    expect(remaining.length).toBe(1);

    const row = await fetchPushRow(appointmentId);
    expect(row?.status).toBe("failed");
    expect(row?.error_message ?? "").toMatch(/network hiccup/);
  });

  it("marks the row 'sent' if AT LEAST ONE subscription accepts, even when others fail", async () => {
    let i = 0;
    setPhysioPushProvider({
      async send() {
        i++;
        // First sub fails transiently, second sub succeeds.
        if (i === 1) return { ok: false, error: "transient" };
        return { ok: true };
      },
    });
    await upsertPushSubscription({
      orgId: ORG_ID,
      userId: DOCTOR_ID,
      kind: "web",
      endpoint: `https://push.example/a-${TAG}`,
      p256dhKey: "k1",
      authKey: "a1",
      userAgent: null,
    });
    await upsertPushSubscription({
      orgId: ORG_ID,
      userId: DOCTOR_ID,
      kind: "web",
      endpoint: `https://push.example/b-${TAG}`,
      p256dhKey: "k2",
      authKey: "a2",
      userAgent: null,
    });

    const episodeId = await createEpisode();
    const appointmentId = await createAppointment(episodeId);
    await recordLateArrival({ episodeId, appointmentId });

    await dispatchPendingPhysioNotifications({ limit: 50, orgId: ORG_ID });

    const row = await fetchPushRow(appointmentId);
    expect(row?.status).toBe("sent");
  });
});
