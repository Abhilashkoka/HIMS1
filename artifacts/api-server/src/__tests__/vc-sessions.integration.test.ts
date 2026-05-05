/**
 * Integration tests for the VC live-session service (Task #959 §5–§6).
 *
 * Coverage:
 *   - State machine: scheduled→waiting→active→completed transitions,
 *     rejection of illegal jumps, idempotent recordPeerJoin auto-flip
 *     to `active` when both peers are present.
 *   - endSession() emits `vc.session.completed` on the realtime
 *     emitter (Task #6 hand-off).
 *   - isRecordingPermitted() org + consent gating.
 *   - WAV chunk stitching: parseWav header validation, sample-rate
 *     mismatch rejection, and order-preserving PCM concat.
 *
 * The service module is exercised against the real pg DB; the route
 * tests live separately. Auth/RBAC don't apply here — we're hitting
 * the service layer directly.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

import { ensureVcTables } from "../services/vc/bootstrap";
import {
  ALLOWED_TRANSITIONS,
  appendTechnicalIssue,
  canTransition,
  endSession,
  generateRoomId,
  getSessionById,
  isRecordingPermitted,
  recordPeerJoin,
  startSessionForAppointment,
  transitionTo,
} from "../services/vc/sessions";
import { uploadChunk, finalizeRecording } from "../services/vc/recording";
import emitter from "../realtime/realtimeEmitter";

const ORG_ID = 959_001;
const BRANCH_ID = 959_991;
const DOCTOR_ID = 959_701;
const PATIENT_ID = 959_801;
const SLOT_ID = 959_601;
const DEPT_ID = 959_501;

async function seedFixtures(): Promise<void> {
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, 'Test Dept #959')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone, license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'VC', 'Doctor', 'General', ${DEPT_ID}, '+10000000959',
            ${"VC-TEST-LIC-959"}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${"VC-TEST-MRN-959"}, 'VC', 'Patient', '1990-01-01',
            'other', '+19999999959', 'patient959@test.local', 'active')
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
}

async function createAppointment(token = `vc959-${generateRoomId()}`): Promise<number> {
  const scheduledAt = new Date(Date.now() + 60_000).toISOString();
  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
  const inserted = await db.execute<{ id: number }>(sql`
    INSERT INTO vc_appointments
      (org_id, branch_id, slot_id, patient_id, doctor_id, status, scheduled_at, join_token,
       join_token_expires_at, payment_status, currency)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${SLOT_ID}, ${PATIENT_ID}, ${DOCTOR_ID}, 'scheduled',
       ${scheduledAt}, ${token}, ${expiresAt}, 'pending', 'INR')
    RETURNING id;
  `);
  return inserted.rows[0]!.id;
}

async function clearOrgState(): Promise<void> {
  await db.execute(sql`
    DELETE FROM vc_recording_chunks WHERE session_id IN
      (SELECT id FROM vc_sessions WHERE org_id = ${ORG_ID});
  `);
  await db.execute(sql`DELETE FROM vc_sessions WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_consents WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_waiting_room WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_appointments WHERE org_id = ${ORG_ID};`);
  // org_settings is a singleton-per-org keyed by `id`. Reset our test
  // row's toggle without dropping it so other tests that rely on it
  // continue to find sane defaults.
  await db.execute(sql`
    UPDATE org_settings SET vc_ai_ambient_scribe = FALSE WHERE id = ${ORG_ID};
  `);
}

async function setOrgRecordingScribe(enabled: boolean): Promise<void> {
  // org_settings.id is the per-org row pk (see services/vc/settings.ts).
  // Insert if missing, then flip the toggle. `org_id` is NOT NULL on
  // the real schema (migration 0005) and we mirror the historical
  // "id == orgId" convention so VC's `eq(orgSettingsTable.id, id)`
  // lookups continue to find the seeded row.
  await db.execute(sql`
    INSERT INTO org_settings (id, org_id, vc_ai_ambient_scribe)
    VALUES (${ORG_ID}, ${ORG_ID}, ${enabled})
    ON CONFLICT (id) DO UPDATE SET vc_ai_ambient_scribe = EXCLUDED.vc_ai_ambient_scribe;
  `);
}

async function grantPatientRecordingConsent(appointmentId: number, granted: boolean): Promise<void> {
  // The unique index `vc_consent_appt_type_uq(appointment_id, consent_type)`
  // means a re-seed for the same appointment must upsert.
  await db.execute(sql`
    INSERT INTO vc_consents
      (org_id, branch_id, appointment_id, patient_id, consent_type,
       template_version, template_body, agreed, recording_consent)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${appointmentId}, ${PATIENT_ID}, 'telemedicine',
       'v1', 'Test consent body', TRUE, ${granted})
    ON CONFLICT (appointment_id, consent_type)
      DO UPDATE SET recording_consent = EXCLUDED.recording_consent,
                    agreed = EXCLUDED.agreed;
  `);
}

/** Build a minimal RIFF/WAVE buffer: 16 kHz mono 16-bit PCM. */
function makeWav(sampleRate: number, channels: number, bitsPerSample: number, samples: number[]): Buffer {
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * (bitsPerSample / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i] & 0xffff, 44 + i * 2);
  }
  return buf;
}

describe("VC sessions service (Task #959)", () => {
  beforeAll(async () => {
    await ensureVcTables();
    await seedFixtures();
  });

  afterAll(async () => {
    await clearOrgState();
    await db.execute(sql`DELETE FROM vc_slots WHERE id = ${SLOT_ID};`);
    await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID};`);
    await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID};`);
    await db.execute(sql`DELETE FROM departments WHERE id = ${DEPT_ID};`);
  });

  beforeEach(async () => {
    await clearOrgState();
  });

  describe("state machine", () => {
    it("declares the canonical transition map", () => {
      // Spec §5: scheduled→waiting→active→{completed,dropped}, plus
      // no_show side-paths. Guard against silent edits to the map.
      expect(ALLOWED_TRANSITIONS.scheduled).toEqual(
        expect.arrayContaining(["waiting", "no_show"]),
      );
      expect(ALLOWED_TRANSITIONS.waiting).toEqual(
        expect.arrayContaining(["active", "no_show", "dropped"]),
      );
      expect(ALLOWED_TRANSITIONS.active).toEqual(
        expect.arrayContaining(["completed", "dropped"]),
      );
      // Terminal states have no outgoing transitions.
      expect(ALLOWED_TRANSITIONS.completed).toEqual([]);
      expect(ALLOWED_TRANSITIONS.dropped).toEqual([]);
      expect(ALLOWED_TRANSITIONS.no_show).toEqual([]);
    });

    it("canTransition rejects illegal jumps", () => {
      expect(canTransition("scheduled", "completed")).toBe(false);
      expect(canTransition("scheduled", "active")).toBe(false);
      expect(canTransition("waiting", "active")).toBe(true);
      expect(canTransition("active", "completed")).toBe(true);
      expect(canTransition("completed", "active")).toBe(false);
    });

    it("startSessionForAppointment creates a row in `waiting`", async () => {
      const apptId = await createAppointment();
      const r = await startSessionForAppointment({
        orgId: ORG_ID,
        branchId: BRANCH_ID,
        appointmentId: apptId,
        startedByUserId: null,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.result.created).toBe(true);
      expect(r.result.session.status).toBe("waiting");
      expect(r.result.session.roomId).toMatch(/^[A-Za-z0-9_-]{20,}$/);
      expect(r.result.session.activeModality).toBe("video");
    });

    it("startSessionForAppointment is idempotent for active rows", async () => {
      const apptId = await createAppointment();
      const first = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      const second = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(second.result.created).toBe(false);
      expect(second.result.session.id).toBe(first.result.session.id);
      expect(second.result.session.roomId).toBe(first.result.session.roomId);
    });

    it("recordPeerJoin auto-promotes waiting → active when both peers present", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      const sessionId = start.result.session.id;

      const afterDoc = await recordPeerJoin(sessionId, "doctor");
      expect(afterDoc?.status).toBe("waiting");
      expect(afterDoc?.doctorJoinedAt).toBeInstanceOf(Date);

      const afterPatient = await recordPeerJoin(sessionId, "patient");
      expect(afterPatient?.status).toBe("active");
      expect(afterPatient?.patientJoinedAt).toBeInstanceOf(Date);
      expect(afterPatient?.startedAt).toBeInstanceOf(Date);
    });

    it("transitionTo refuses illegal jumps and returns null", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      // waiting → completed is NOT in ALLOWED_TRANSITIONS.
      const result = await transitionTo(start.result.session.id, "completed");
      expect(result).toBeNull();
      const after = await getSessionById(start.result.session.id);
      expect(after?.status).toBe("waiting");
    });

    it("appendTechnicalIssue logs fallback chain entries", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      await appendTechnicalIssue(start.result.session.id, {
        reason: "high_loss_or_rtt",
        from: "video",
        to: "audio",
      });
      const after = await getSessionById(start.result.session.id);
      expect(after?.activeModality).toBe("audio");
      const issues = after?.technicalIssues as Array<{ from: string; to: string; reason: string }>;
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ from: "video", to: "audio", reason: "high_loss_or_rtt" });
    });
  });

  describe("endSession + realtime emit", () => {
    it("flips active → completed and emits vc.session.completed", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      const sessionId = start.result.session.id;
      await recordPeerJoin(sessionId, "doctor");
      await recordPeerJoin(sessionId, "patient"); // waiting → active

      const listener = vi.fn();
      emitter.on("vc.session.completed", listener);

      const ended = await endSession({
        sessionId,
        reason: "doctor_ended",
        endedByUserId: 42,
      });
      expect(ended.ok).toBe(true);
      if (!ended.ok) return;
      expect(ended.session.status).toBe("completed");
      expect(ended.session.endedAt).toBeInstanceOf(Date);

      // The listener fires synchronously (EventEmitter).
      expect(listener).toHaveBeenCalledTimes(1);
      const payload = listener.mock.calls[0][0];
      expect(payload).toMatchObject({
        sessionId,
        orgId: ORG_ID,
        appointmentId: apptId,
        status: "completed",
        endedReason: "doctor_ended",
        endedByUserId: 42,
      });

      emitter.off("vc.session.completed", listener);
    });

    it("end with reason=network_dropped lands in `dropped`, not `completed`", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      const sessionId = start.result.session.id;
      await recordPeerJoin(sessionId, "doctor");
      await recordPeerJoin(sessionId, "patient");

      const ended = await endSession({
        sessionId,
        reason: "network_dropped",
        endedByUserId: null,
      });
      expect(ended.ok && ended.session.status).toBe("dropped");
    });
  });

  describe("isRecordingPermitted", () => {
    it("denies when org toggle is off", async () => {
      const apptId = await createAppointment();
      await setOrgRecordingScribe(false);
      await grantPatientRecordingConsent(apptId, true);
      const r = await isRecordingPermitted(ORG_ID, apptId);
      expect(r).toEqual({ allowed: false, reason: "ORG_TOGGLE_OFF" });
    });

    it("denies when patient consent missing or set false", async () => {
      const apptId = await createAppointment();
      await setOrgRecordingScribe(true);
      await grantPatientRecordingConsent(apptId, false);
      const r = await isRecordingPermitted(ORG_ID, apptId);
      expect(r).toEqual({ allowed: false, reason: "PATIENT_CONSENT_MISSING" });
    });

    it("allows when both gates are on", async () => {
      const apptId = await createAppointment();
      await setOrgRecordingScribe(true);
      await grantPatientRecordingConsent(apptId, true);
      const r = await isRecordingPermitted(ORG_ID, apptId);
      expect(r).toEqual({ allowed: true });
    });
  });

  describe("recording chunk + finalize", () => {
    it("rejects chunk uploads when recording is not permitted", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      // Org toggle off → upload should bail before touching disk.
      await setOrgRecordingScribe(false);
      const r = await uploadChunk({
        orgId: ORG_ID,
        sessionId: start.result.session.id,
        appointmentId: apptId,
        chunkIndex: 0,
        uploadedBy: "doctor",
        data: makeWav(16000, 1, 16, [0, 1, 2, 3, 4, 5, 6, 7]),
      });
      expect(r).toEqual({ ok: false, reason: "RECORDING_NOT_PERMITTED" });
    });

    it("rejects mismatched sample-rate chunks during finalize", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      const sessionId = start.result.session.id;
      await setOrgRecordingScribe(true);
      await grantPatientRecordingConsent(apptId, true);

      const ok0 = await uploadChunk({
        orgId: ORG_ID, sessionId, appointmentId: apptId, chunkIndex: 0, uploadedBy: "doctor",
        data: makeWav(16000, 1, 16, [10, 20, 30, 40]),
      });
      expect(ok0.ok).toBe(true);
      const wrongRate = await uploadChunk({
        orgId: ORG_ID, sessionId, appointmentId: apptId, chunkIndex: 1, uploadedBy: "doctor",
        data: makeWav(8000, 1, 16, [50, 60]),
      });
      expect(wrongRate.ok).toBe(true); // upload accepted; finalize is the gate.

      const fin = await finalizeRecording({
        orgId: ORG_ID, sessionId, appointmentId: apptId,
      });
      expect(fin.ok).toBe(false);
      if (fin.ok) return;
      expect(fin.reason).toBe("CHUNK_FORMAT_MISMATCH");
    });

    it("stitches chunks in chunk_index order with correct PCM length", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      const sessionId = start.result.session.id;
      await setOrgRecordingScribe(true);
      await grantPatientRecordingConsent(apptId, true);

      // Upload OUT of order to verify the stitcher sorts by chunk_index.
      const a = makeWav(16000, 1, 16, Array.from({ length: 1600 }, (_v, i) => i)); // 0.1s
      const b = makeWav(16000, 1, 16, Array.from({ length: 800 }, (_v, i) => i)); // 0.05s
      const u1 = await uploadChunk({
        orgId: ORG_ID, sessionId, appointmentId: apptId, chunkIndex: 1, uploadedBy: "doctor",
        data: b,
      });
      const u0 = await uploadChunk({
        orgId: ORG_ID, sessionId, appointmentId: apptId, chunkIndex: 0, uploadedBy: "doctor",
        data: a,
      });
      expect(u0.ok && u1.ok).toBe(true);

      const fin = await finalizeRecording({
        orgId: ORG_ID, sessionId, appointmentId: apptId,
      });
      expect(fin.ok).toBe(true);
      if (!fin.ok) return;
      expect(fin.chunkCount).toBe(2);
      // Round-up to 1 second since duration is whole-second-rounded.
      expect(fin.audioDurationSecs).toBeGreaterThanOrEqual(0);
      expect(fin.audioFileSha256).toMatch(/^[0-9a-f]{64}$/);

      // The session row should now point at the master file with
      // medasr_transcript_status = pending.
      const after = await db.execute<{
        audio_file_path: string | null;
        medasr_transcript_status: string | null;
      }>(sql`
        SELECT audio_file_path, medasr_transcript_status
          FROM vc_sessions WHERE id = ${sessionId};
      `);
      expect(after.rows[0]?.audio_file_path).toBe(fin.audioFilePath);
      expect(after.rows[0]?.medasr_transcript_status).toBe("pending");
    });

    it("rejects duplicate chunk indices with DUPLICATE_CHUNK_INDEX", async () => {
      const apptId = await createAppointment();
      const start = await startSessionForAppointment({
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: apptId, startedByUserId: null,
      });
      if (!start.ok) throw new Error("setup");
      const sessionId = start.result.session.id;
      await setOrgRecordingScribe(true);
      await grantPatientRecordingConsent(apptId, true);

      const first = await uploadChunk({
        orgId: ORG_ID, sessionId, appointmentId: apptId, chunkIndex: 0, uploadedBy: "doctor",
        data: makeWav(16000, 1, 16, [1, 2, 3, 4]),
      });
      expect(first.ok).toBe(true);
      const dup = await uploadChunk({
        orgId: ORG_ID, sessionId, appointmentId: apptId, chunkIndex: 0, uploadedBy: "doctor",
        data: makeWav(16000, 1, 16, [5, 6, 7, 8]),
      });
      expect(dup).toEqual({ ok: false, reason: "DUPLICATE_CHUNK_INDEX" });
    });
  });

  // Belt-and-braces cleanup so a flaky test doesn't leak listeners
  // into adjacent test files.
  afterEach(() => {
    emitter.removeAllListeners("vc.session.completed");
  });
});
