/**
 * Task #1233 — therapist gets an in-app nudge when an AI SOAP draft
 * is ready to review.
 *
 * The route POST /api/physio/ai/generateSoapNotes runs the AI
 * fallback rule engine in tests (no out-of-process MedASR / Gemma
 * service is up), and on success emits a `physio_ai_soap_ready` row
 * for the episode's primary physio. The payload carries the
 * (episodeId, sessionId) the inbox link helper needs so the deep-
 * link lands on the Sessions tab with the matching session card
 * highlighted.
 *
 * Coverage:
 *   1. Successful generateSoapNotes call writes one in_app row to
 *      the assigned physio with episode+session ids and a deep-link
 *      shaped exactly like `inboxRowLink` consumes
 *      (`?tab=sessions&soapDraftId=<sessionId>`).
 *   2. Re-running the call against the same session is a no-op
 *      (per-(org, episode, sessionId) dedup) so a therapist clicking
 *      "Generate AI SOAP" twice doesn't stack the inbox.
 *   3. An episode with no `primary_physio_id` writes nothing — there
 *      is nobody to notify.
 *   4. Calling a non-SOAP function (e.g. generateTreatmentPlan) does
 *      NOT emit a `physio_ai_soap_ready` row.
 *
 * Task #1239 — the emit hook also honours BOTH per-(physio, episode)
 * snoozes and the per-physio mute on `physio_ai_soap_ready` (via
 * `getReviewSilenceReason`), so a therapist who parked the nudge on one
 * episode, or muted the type org-wide, sees no row even on regenerate:
 *   5. An active (physio, episode) snooze suppresses the row.
 *   6. A per-physio mute on `physio_ai_soap_ready` suppresses the row.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { updatePhysioSettings } from "../services/physio/settings";
import { buildPhysioEpisodeSoapDraftUrl } from "../services/physio/scheduler";
import { renderForRow } from "../services/physio/notifications-dispatcher";
import {
  setNotificationMute,
  snoozeReviewForPhysio,
} from "../services/physio/snoozes";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";
const TAG = `1233${process.pid}`;

const ORG_ID = 1_233_001;
const BRANCH_ID = 1_233_991;
const DEPT_ID = 1_233_501;
const DOCTOR_ID = 1_233_701;
const PATIENT_ID = 1_233_801;

let app: any;
let request: any;
let token = "";
let userId = 0;
let authSessionId = 0;

async function seedFixtures(): Promise<void> {
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio AI SOAP ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, email, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'AI', 'Therapist', 'Physiotherapy', ${DEPT_ID}, '+10000001233',
            ${`phy-ai-${TAG}@test.local`}, ${`PHY-AI-${TAG}`}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${`PHY-${TAG}`}, 'Sona', 'Kapoor', '1990-01-01',
            'female', '+19999991233', ${`p1233@test.local`}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${ORG_ID})
    ON CONFLICT (org_id) DO NOTHING;
  `);
  // Master AI flag + the per-function SOAP toggle must both be on so
  // the route layer doesn't 403 before our emit hook runs. Pointing
  // PHYSIO_AI_URL at an unreachable host keeps the call on the in-
  // process rule-engine fallback (which always returns SOAP text).
  await updatePhysioSettings(ORG_ID, {
    physioModuleEnabled: true,
    physioAiMasterEnabled: true,
    physioAiSoapEnabled: true,
  });
}

async function createEpisode(primaryPhysioId: number | null): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, branch_id, patient_id, episode_type, episode_status, start_date, primary_physio_id)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'outpatient', 'active', CURRENT_DATE, ${primaryPhysioId})
    RETURNING id
  `);
  return r.rows[0]!.id;
}

async function createSession(episodeId: number): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO physio_session_notes
      (org_id, branch_id, episode_id, patient_id, physio_id, session_date, session_time,
       attendance_status, session_number)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${episodeId}, ${PATIENT_ID}, ${DOCTOR_ID},
       CURRENT_DATE, '09:00', 'present', 1)
    RETURNING id
  `);
  return r.rows[0]!.id;
}

interface NotifRow {
  id: number;
  notification_type: string;
  channel: string;
  recipient_type: string | null;
  recipient_id: number | null;
  episode_id: number | null;
  message: string | null;
  payload: Record<string, unknown> | null;
}

async function fetchSoapReadyNotifs(): Promise<NotifRow[]> {
  const r = await db.execute(sql`
    SELECT id, notification_type, channel, recipient_type, recipient_id,
           episode_id, message, payload
      FROM physio_notifications_log
     WHERE org_id = ${ORG_ID}
       AND notification_type = 'physio_ai_soap_ready'
     ORDER BY id ASC
  `);
  return ((r as unknown as { rows: NotifRow[] }).rows) ?? [];
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_ai_logs WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_session_notes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID};`);
}

beforeAll(async () => {
  // Force the AI client onto its in-proc fallback for the whole
  // test file — there is no Python service running in CI and the
  // emit hook only fires for non-empty drafts (the fallback rule
  // engine always returns one).
  process.env["PHYSIO_AI_URL"] = "http://127.0.0.1:1";

  const mod = await import("../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  await seedFixtures();

  const u = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`phy-${TAG}`}, 'x', 'Physio AI SOAP', 'physiotherapist', NULL, true)
    RETURNING id
  `);
  userId = Number(u.rows[0]!.id);
  const s = await db.execute<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userId}, NULL, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  authSessionId = Number(s.rows[0]!.id);
  token = jwt.sign(
    {
      userId,
      username: `phy-${TAG}`,
      role: "physiotherapist",
      branchId: null,
      orgId: ORG_ID,
      sessionId: authSessionId,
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
  if (authSessionId) {
    await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${authSessionId};`).catch(() => {});
  }
  if (userId) {
    await db.execute(sql`DELETE FROM auth_users WHERE id = ${userId};`).catch(() => {});
  }
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`).catch(() => {});
  await db.execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID};`).catch(() => {});
});

async function callGenerateSoap(episodeId: number, sessionId: number) {
  return request()
    .post("/api/physio/ai/generateSoapNotes")
    .set("Authorization", `Bearer ${token}`)
    .send({
      episode_id: episodeId,
      session_id: sessionId,
      transcript: "Patient reports right knee pain 4/10 after exercises.",
      session_context: { pain_score: 4 },
    });
}

// Wait for the fire-and-forget emit promise scheduled inside the
// route handler to settle. The handler awaits the AI call but emits
// the notification with `void emitPhysioAiSoapReady(...)` so the
// HTTP response can return without waiting on a DB write the client
// doesn't care about. A short tick lets that microtask flush before
// we read the notifications log.
async function flushEmit(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    const rows = await fetchSoapReadyNotifs();
    if (rows.length > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("Task #1233 — physio_ai_soap_ready emit", () => {
  it("notifies the assigned physio in-app with a Sessions-tab deep-link", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId = await createSession(epId);

    const res = await callGenerateSoap(epId, sId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // The fallback rule engine populates SOAP text, so the emit
    // gate (`hasSoapDraftContent`) opens.
    expect(typeof res.body?.data?.subjective).toBe("string");

    await flushEmit();

    const notifs = await fetchSoapReadyNotifs();
    // Task #1240 — the registry now fans out in_app + email.
    expect(notifs).toHaveLength(2);
    const row = notifs.find((n) => n.channel === "in_app")!;
    expect(row).toBeTruthy();
    expect(row.recipient_type).toBe("physio");
    expect(row.recipient_id).toBe(DOCTOR_ID);
    expect(row.episode_id).toBe(epId);
    expect(row.message).toMatch(/AI SOAP draft/i);

    const payload = row.payload ?? {};
    expect(payload["sessionId"]).toBe(sId);
    expect(payload["soapDraftId"]).toBe(sId);
    expect(payload["episodeId"]).toBe(epId);
    // The deep-link is exactly what `inboxRowLink` rebuilds when the
    // therapist taps the row, so this asserts the wire shape the
    // PhysioInbox helper expects.
    expect(payload["link"]).toBe(buildPhysioEpisodeSoapDraftUrl(epId, sId));
    expect(String(payload["link"])).toContain(`/physio/episodes/${epId}`);
    expect(String(payload["link"])).toContain("tab=sessions");
    expect(String(payload["link"])).toContain(`soapDraftId=${sId}`);
  });

  it("also emails the assigned physio with the deep-link in the body", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId = await createSession(epId);

    const res = await callGenerateSoap(epId, sId);
    expect(res.status).toBe(200);
    await flushEmit();

    const notifs = await fetchSoapReadyNotifs();
    const email = notifs.find((n) => n.channel === "email")!;
    expect(email, "expected an email row").toBeTruthy();
    expect(email.recipient_type).toBe("physio");
    expect(email.recipient_id).toBe(DOCTOR_ID);
    expect(email.episode_id).toBe(epId);
    const link = buildPhysioEpisodeSoapDraftUrl(epId, sId);
    expect(email.payload?.["link"]).toBe(link);

    // Body shape: the dispatcher renderer produces a subject + a
    // plaintext "Open: <link>" line and an HTML anchor to the same
    // deep-link, so a therapist who hasn't opened HIMS today can
    // jump straight to the draft from their inbox.
    const rendered = renderForRow({
      id: email.id,
      org_id: ORG_ID,
      episode_id: email.episode_id,
      appointment_id: null,
      recipient_type: email.recipient_type,
      recipient_id: email.recipient_id,
      recipient: `phy-ai-${TAG}@test.local`,
      notification_type: "physio_ai_soap_ready",
      channel: "email",
      message: email.message,
      payload: email.payload,
    } as any);
    expect(rendered.subject).toMatch(/AI SOAP draft/i);
    expect(rendered.text).toContain(`Open: ${link}`);
    // The HTML anchor href escapes `&` to `&amp;`, so assert on the
    // un-escaped path segments rather than the whole URL string.
    expect(rendered.html).toContain(`/physio/episodes/${epId}`);
    expect(rendered.html).toContain(`soapDraftId=${sId}`);
    expect(rendered.html).toContain("Open in HIMS");
  });

  it("emails the physio at most once per day across multiple sessions", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId1 = await createSession(epId);
    const sId2 = await createSession(epId);

    let res = await callGenerateSoap(epId, sId1);
    expect(res.status).toBe(200);
    await flushEmit();

    res = await callGenerateSoap(epId, sId2);
    expect(res.status).toBe(200);
    // Give the second emit a chance to write its rows.
    await new Promise((r) => setTimeout(r, 200));

    const notifs = await fetchSoapReadyNotifs();
    const inApp = notifs.filter((n) => n.channel === "in_app");
    const emails = notifs.filter((n) => n.channel === "email");
    // Both sessions light up the bell, but only the first session
    // ships an email — the per-(org, physio, day) dedup suppresses
    // the second.
    expect(inApp).toHaveLength(2);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.payload?.["sessionId"]).toBe(sId1);
  });

  it("does not stack the inbox when the same session is regenerated", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId = await createSession(epId);

    let res = await callGenerateSoap(epId, sId);
    expect(res.status).toBe(200);
    await flushEmit();
    // First generation writes both the in_app + email rows.
    expect(await fetchSoapReadyNotifs()).toHaveLength(2);

    res = await callGenerateSoap(epId, sId);
    expect(res.status).toBe(200);
    // Give the second emit a chance to (try to) write a row.
    await new Promise((r) => setTimeout(r, 200));
    // Per-session dedup blocks the whole event, so still 2 rows.
    expect(await fetchSoapReadyNotifs()).toHaveLength(2);
  });

  it("skips when the episode has no primary physio", async () => {
    const epId = await createEpisode(null);
    const sId = await createSession(epId);

    const res = await callGenerateSoap(epId, sId);
    expect(res.status).toBe(200);

    await new Promise((r) => setTimeout(r, 200));
    expect(await fetchSoapReadyNotifs()).toEqual([]);
  });

  it("suppresses the nudge when the physio snoozed this episode", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId = await createSession(epId);

    // Park the nudge on this one episode for the assigned physio.
    await snoozeReviewForPhysio({
      orgId: ORG_ID,
      physioId: DOCTOR_ID,
      episodeId: epId,
      days: 3,
      reason: "ignoring AI drafts here",
    });

    const res = await callGenerateSoap(epId, sId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(typeof res.body?.data?.subjective).toBe("string");

    // Even a non-empty draft writes no audit row — the snooze is
    // checked before the row is inserted.
    await new Promise((r) => setTimeout(r, 200));
    expect(await fetchSoapReadyNotifs()).toEqual([]);

    await db.execute(
      sql`DELETE FROM physio_review_snoozes WHERE org_id = ${ORG_ID};`,
    );
  });

  it("suppresses the nudge when the physio muted physio_ai_soap_ready", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId = await createSession(epId);

    // Blanket mute the type for this physio across every episode.
    await setNotificationMute({
      orgId: ORG_ID,
      physioId: DOCTOR_ID,
      notificationType: "physio_ai_soap_ready",
      muted: true,
    });

    const res = await callGenerateSoap(epId, sId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(typeof res.body?.data?.subjective).toBe("string");

    await new Promise((r) => setTimeout(r, 200));
    expect(await fetchSoapReadyNotifs()).toEqual([]);

    // Clearing the mute restores the nudge on a fresh regenerate.
    await setNotificationMute({
      orgId: ORG_ID,
      physioId: DOCTOR_ID,
      notificationType: "physio_ai_soap_ready",
      muted: false,
    });
    const res2 = await callGenerateSoap(epId, sId);
    expect(res2.status).toBe(200);
    await flushEmit();
    expect(await fetchSoapReadyNotifs()).toHaveLength(1);
  });

  it("does not emit physio_ai_soap_ready for a different AI function", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId = await createSession(epId);

    const res = await request()
      .post("/api/physio/ai/generateTreatmentPlan")
      .set("Authorization", `Bearer ${token}`)
      .send({
        episode_id: epId,
        session_id: sId,
        current_problems: ["right knee pain"],
      });
    expect(res.status).toBe(200);

    await new Promise((r) => setTimeout(r, 200));
    expect(await fetchSoapReadyNotifs()).toEqual([]);
  });
});
