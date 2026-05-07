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
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensurePhysioTables } from "../services/physio/bootstrap";
import { updatePhysioSettings } from "../services/physio/settings";
import { buildPhysioEpisodeSoapDraftUrl } from "../services/physio/scheduler";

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
  await ensurePhysioTables();
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, ${`Physio AI SOAP ${TAG}`})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'AI', 'Therapist', 'Physiotherapy', ${DEPT_ID}, '+10000001233',
            ${`PHY-AI-${TAG}`}, true, ${ORG_ID})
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
    // Registry: physio_ai_soap_ready ships in_app only.
    expect(notifs).toHaveLength(1);
    const row = notifs[0]!;
    expect(row.channel).toBe("in_app");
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

  it("does not stack the inbox when the same session is regenerated", async () => {
    const epId = await createEpisode(DOCTOR_ID);
    const sId = await createSession(epId);

    let res = await callGenerateSoap(epId, sId);
    expect(res.status).toBe(200);
    await flushEmit();
    expect(await fetchSoapReadyNotifs()).toHaveLength(1);

    res = await callGenerateSoap(epId, sId);
    expect(res.status).toBe(200);
    // Give the second emit a chance to (try to) write a row.
    await new Promise((r) => setTimeout(r, 200));
    expect(await fetchSoapReadyNotifs()).toHaveLength(1);
  });

  it("skips when the episode has no primary physio", async () => {
    const epId = await createEpisode(null);
    const sId = await createSession(epId);

    const res = await callGenerateSoap(epId, sId);
    expect(res.status).toBe(200);

    await new Promise((r) => setTimeout(r, 200));
    expect(await fetchSoapReadyNotifs()).toEqual([]);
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
