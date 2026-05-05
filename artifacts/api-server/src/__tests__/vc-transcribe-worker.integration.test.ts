/**
 * Task #982 — `vc.session.completed` MedASR worker.
 *
 * Coverage:
 *   - happy path: transcribe + summarise → row flips to `done` with
 *     transcript_text + clinical_summary populated.
 *   - upstream transcribe failure → row flips to `failed` with the
 *     error message captured in `medasr_error`.
 *   - non-pending rows (e.g. status already `done`) are skipped — the
 *     worker is idempotent across re-emits.
 *   - non-`completed` events (dropped / no_show) are no-ops.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

vi.mock("axios", () => {
  const post = vi.fn();
  const isAxiosError = (e: unknown): boolean =>
    !!e && typeof e === "object" && (e as { isAxiosError?: boolean }).isAxiosError === true;
  return { default: { post, isAxiosError }, post, isAxiosError };
});
import axios from "axios";

import { ensureVcTables } from "../services/vc/bootstrap";
import { handleSessionCompleted } from "../services/vc/transcribe-worker";

const ORG_ID = 982_001;
const BRANCH_ID = 982_991;
const DEPT_ID = 982_501;
const DOCTOR_ID = 982_701;
const PATIENT_ID = 982_801;
const SLOT_ID = 982_601;
let APPT_ID = 0;

let tmp: string;

async function seedFixtures(): Promise<void> {
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, 'VC982 Dept')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'VC', 'Doc', 'General', ${DEPT_ID}, '+10000000982',
            'VC-TEST-LIC-982', true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, 'VC-TEST-MRN-982', 'VC', 'Pat', '1990-01-01',
            'other', '+19999999982', 'patient982@test.local', 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  const start = new Date(Date.now() + 60_000);
  const end = new Date(start.getTime() + 15 * 60_000);
  await db.execute(sql`
    INSERT INTO vc_slots (id, org_id, branch_id, doctor_id, slot_date, start_at, end_at,
                          duration_mins, status, currency)
    VALUES (${SLOT_ID}, ${ORG_ID}, ${BRANCH_ID}, ${DOCTOR_ID},
            ${start.toISOString().slice(0, 10)}, ${start.toISOString()},
            ${end.toISOString()}, 15, 'booked', 'INR')
    ON CONFLICT (id) DO NOTHING;
  `);
  const inserted = await db.execute<{ id: number }>(sql`
    INSERT INTO vc_appointments
      (org_id, branch_id, slot_id, patient_id, doctor_id, status, scheduled_at, join_token,
       join_token_expires_at, payment_status, currency)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${SLOT_ID}, ${PATIENT_ID}, ${DOCTOR_ID}, 'scheduled',
       ${start.toISOString()}, ${`vc982-${Date.now()}`},
       ${new Date(Date.now() + 60 * 60_000).toISOString()}, 'pending', 'INR')
    RETURNING id;
  `);
  APPT_ID = inserted.rows[0]!.id;
}

async function seedSessionWithAudio(audioPath: string | null, status = "pending"): Promise<number> {
  const r = await db.execute<{ id: number }>(sql`
    INSERT INTO vc_sessions
      (org_id, branch_id, appointment_id, room_id, status, audio_file_path,
       medasr_transcript_status, audio_duration_secs)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${APPT_ID}, ${`vc982-${Date.now()}-${Math.random()}`},
       'completed', ${audioPath}, ${status}, 12)
    RETURNING id;
  `);
  return r.rows[0]!.id;
}

async function readSession(id: number) {
  const r = await db.execute<{
    medasr_transcript_status: string | null;
    transcript_text: string | null;
    transcript_language: string | null;
    clinical_summary: Record<string, unknown> | null;
    medasr_error: string | null;
    medasr_processed_at: Date | null;
  }>(sql`
    SELECT medasr_transcript_status, transcript_text, transcript_language,
           clinical_summary, medasr_error, medasr_processed_at
      FROM vc_sessions WHERE id = ${id} LIMIT 1;
  `);
  return r.rows[0]!;
}

describe("VC transcribe worker (Task #982)", () => {
  beforeAll(async () => {
    await ensureVcTables();
    await seedFixtures();
    tmp = mkdtempSync(join(tmpdir(), "vc982-"));
    // The worker reads org settings via callAi → settings.ts. Make sure
    // both toggles are on so the AI calls go through to (mocked) axios.
    // Per Task #1148, settings code paths key on `org_settings.org_id`
    // (the multi-tenant discriminator); the surrogate `id` PK is not
    // referenced, so we upsert on `org_id` only.
    await db.execute(sql`
      INSERT INTO org_settings (org_id, vc_ai_session_transcription, vc_ai_clinical_summary)
      VALUES (${ORG_ID}, TRUE, TRUE)
      ON CONFLICT (org_id) DO UPDATE
        SET vc_ai_session_transcription = TRUE,
            vc_ai_clinical_summary = TRUE;
    `);
  });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM vc_sessions WHERE org_id = ${ORG_ID};`);
    await db.execute(sql`DELETE FROM vc_appointments WHERE org_id = ${ORG_ID};`);
    await db.execute(sql`DELETE FROM vc_slots WHERE id = ${SLOT_ID};`);
    await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`);
    await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`);
    await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`);
    rmSync(tmp, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM vc_sessions WHERE org_id = ${ORG_ID};`);
    vi.mocked(axios.post).mockReset();
  });

  afterEach(() => {
    vi.mocked(axios.post).mockReset();
  });

  it("transcribes + summarises a completed session and writes results to the row", async () => {
    const audioPath = join(tmp, "session.wav");
    writeFileSync(audioPath, Buffer.from("RIFFxxxxWAVEfake-bytes"));
    const sessionId = await seedSessionWithAudio(audioPath);

    vi.mocked(axios.post)
      // 1st call: /medasr/transcribe
      .mockResolvedValueOnce({
        data: { text: "Patient reports cough x 3 days.", confidence: 0.91, duration_seconds: 12 },
      })
      // 2nd call: /medasr/summarize-consultation
      .mockResolvedValueOnce({
        data: {
          subjective: "Cough x 3 days",
          objective: "Vitals stable",
          assessment: "Likely viral URI",
          plan: "Supportive care; follow up if worse",
          diagnosis_codes: ["J06.9"],
          medications_mentioned: [],
          follow_up_date: "",
          follow_up_notes: "",
        },
      });

    await handleSessionCompleted({
      sessionId,
      orgId: ORG_ID,
      branchId: BRANCH_ID,
      appointmentId: APPT_ID,
      status: "completed",
      endedReason: "doctor_ended",
      endedByUserId: null,
      durationSecs: 12,
    });

    const row = await readSession(sessionId);
    expect(row.medasr_transcript_status).toBe("done");
    expect(row.transcript_text).toContain("cough");
    expect(row.transcript_language).toBe("en");
    expect(row.clinical_summary).toMatchObject({
      assessment: expect.stringContaining("viral"),
      plan: expect.stringContaining("Supportive"),
    });
    expect(row.medasr_error).toBeNull();
    // pg returns timestamps as strings via raw db.execute — assert presence.
    expect(row.medasr_processed_at).not.toBeNull();

    const calls = vi.mocked(axios.post).mock.calls;
    expect(calls[0]![0]).toContain("/medasr/transcribe");
    expect(calls[1]![0]).toContain("/medasr/summarize-consultation");
  });

  it("marks the row failed when MedASR transcribe rejects", async () => {
    const audioPath = join(tmp, "session-fail.wav");
    writeFileSync(audioPath, Buffer.from("RIFFxxxxWAVEbad"));
    const sessionId = await seedSessionWithAudio(audioPath);

    vi.mocked(axios.post).mockRejectedValueOnce(new Error("upstream 500"));

    await handleSessionCompleted({
      sessionId,
      orgId: ORG_ID,
      branchId: BRANCH_ID,
      appointmentId: APPT_ID,
      status: "completed",
      endedReason: "doctor_ended",
      endedByUserId: null,
      durationSecs: 5,
    });

    const row = await readSession(sessionId);
    expect(row.medasr_transcript_status).toBe("failed");
    expect(row.transcript_text).toBeNull();
    expect(row.medasr_error ?? "").toMatch(/transcribe_/);
  });

  it("is idempotent — non-pending rows are skipped without calling MedASR", async () => {
    const sessionId = await seedSessionWithAudio(join(tmp, "ignored.wav"), "done");

    await handleSessionCompleted({
      sessionId,
      orgId: ORG_ID,
      branchId: BRANCH_ID,
      appointmentId: APPT_ID,
      status: "completed",
      endedReason: "doctor_ended",
      endedByUserId: null,
      durationSecs: 1,
    });

    expect(vi.mocked(axios.post)).not.toHaveBeenCalled();
    const row = await readSession(sessionId);
    expect(row.medasr_transcript_status).toBe("done");
  });

  it("ignores non-completed events (dropped / no_show)", async () => {
    const sessionId = await seedSessionWithAudio(join(tmp, "x.wav"));

    await handleSessionCompleted({
      sessionId,
      orgId: ORG_ID,
      branchId: BRANCH_ID,
      appointmentId: APPT_ID,
      status: "dropped",
      endedReason: "network",
      endedByUserId: null,
      durationSecs: null,
    });

    expect(vi.mocked(axios.post)).not.toHaveBeenCalled();
    const row = await readSession(sessionId);
    expect(row.medasr_transcript_status).toBe("pending");
  });
});
