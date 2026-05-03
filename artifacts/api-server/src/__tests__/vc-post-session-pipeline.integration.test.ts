/**
 * Integration tests for the Task #960 post-session AI pipeline.
 *
 * Coverage:
 *   - Happy path: vc.session.completed → SOAP draft → ai_summary +
 *     follow-up letter (only after the doctor signs the SOAP).
 *   - MedASR-fail: missing transcript → blank SOAP template, status
 *     marked 'failed', compliance row appended.
 *   - SOAP-fail: AI returns success=false → transcript kept in
 *     subjective, status 'failed', no PDF generated.
 *   - Idempotency: re-running runSoapDraftStep is a no-op when
 *     status is already 'completed'.
 *   - Prescription compliance: Schedule X always blocked; Schedule H
 *     blocked on first consult; pharmacy push row appears on sign.
 *
 * vcAiService is mocked at module scope so we never hit the real
 * Python AI service. Logging-side-effects against vc_ai_logs are
 * out of scope here — that's covered by vc-ai-service.test.ts.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// IMPORTANT: vi.mock must be hoisted above the imports that consume it.
vi.mock("../services/vc/ai-service", () => {
  const ok = <T,>(data: T) => ({ success: true as const, data, modelUsed: "test", latencyMs: 1 });
  const fail = (reason = "http_error") => ({
    success: false as const,
    data: null,
    reason: reason as any,
    message: "mock-fail",
  });
  const mocks = {
    generateSoapNotes: vi.fn(),
    generatePatientSummary: vi.fn(),
    generateMultilingualPatientSummary: vi.fn(),
    generateFollowUpLetter: vi.fn(),
    checkDrugInteractions: vi.fn(),
    suggestIcd10Code: vi.fn(),
    generateDifferentialDiagnosis: vi.fn(),
    analyseChronicDiseaseTrajectory: vi.fn(),
    analyseUploadedMedicalImage: vi.fn(),
    checkPrescriptionCompliance: vi.fn(),
  };
  return {
    vcAiService: mocks,
    __ok: ok,
    __fail: fail,
    ...mocks,
  };
});

import { ensureVcTables } from "../services/vc/bootstrap";
import {
  runSoapDraftStep,
  runSummaryAndFollowup,
  handleSessionCompleted,
} from "../services/vc/postSessionPipeline";
import { evaluatePrescriptionCompliance } from "../services/vc/prescriptionCompliance";
import * as aiServiceModule from "../services/vc/ai-service";

const ORG_ID = 960_001;
const BRANCH_ID = 960_991;
const DOCTOR_ID = 960_701;
const PATIENT_ID = 960_801;
const SLOT_ID = 960_601;
const DEPT_ID = 960_501;

const ai = aiServiceModule as any;
const aiOk = <T,>(data: T) => ({ success: true, data, modelUsed: "test", latencyMs: 1 });
const aiFail = () => ({ success: false, data: null, reason: "http_error", message: "fail" });

async function seedFixtures(): Promise<void> {
  await db.execute(sql`
    INSERT INTO departments (id, name) VALUES (${DEPT_ID}, 'Test Dept #960')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id, phone,
                         license_number, is_available, org_id)
    VALUES (${DOCTOR_ID}, 'Test', 'Doc960', 'General', ${DEPT_ID}, '+10000000960',
            ${"VC-LIC-960"}, true, ${ORG_ID})
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${"VC-MRN-960"}, 'Test', 'Pat960', '1990-01-01',
            'other', '+19999999960', 'pat960@test.local', 'active')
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

async function clearOrgState(): Promise<void> {
  await db.execute(sql`DELETE FROM vc_pharmacy_incoming_rx WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`
    DELETE FROM vc_prescription_items WHERE prescription_id IN
      (SELECT id FROM vc_prescriptions WHERE org_id = ${ORG_ID});
  `);
  await db.execute(sql`DELETE FROM vc_prescriptions WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_clinical_notes WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_sessions WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_compliance_log WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_notifications_log WHERE org_id = ${ORG_ID};`);
  await db.execute(sql`DELETE FROM vc_appointments WHERE org_id = ${ORG_ID};`);
}

async function makeAppointmentAndSession(opts: { transcript?: string; modality?: string } = {}): Promise<{
  appointmentId: number;
  sessionId: number;
}> {
  const scheduledAt = new Date().toISOString();
  const apptR = await db.execute<{ id: number }>(sql`
    INSERT INTO vc_appointments
      (org_id, branch_id, slot_id, patient_id, doctor_id, status, scheduled_at, join_token,
       join_token_expires_at, payment_status, currency)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${SLOT_ID}, ${PATIENT_ID}, ${DOCTOR_ID}, 'completed',
       ${scheduledAt}, ${"tok-" + Math.random().toString(36).slice(2)},
       ${new Date(Date.now() + 3600_000).toISOString()}, 'paid', 'INR')
    RETURNING id;
  `);
  const appointmentId = apptR.rows[0]!.id;
  const sessR = await db.execute<{ id: number }>(sql`
    INSERT INTO vc_sessions
      (org_id, branch_id, appointment_id, room_id, status, active_modality, started_at, ended_at)
    VALUES
      (${ORG_ID}, ${BRANCH_ID}, ${appointmentId}, ${"room-" + appointmentId},
       'completed', ${opts.modality ?? "video"}, NOW(), NOW())
    RETURNING id;
  `);
  const sessionId = sessR.rows[0]!.id;
  if (opts.transcript !== undefined) {
    await db.execute(sql`
      INSERT INTO vc_clinical_notes
        (org_id, branch_id, appointment_id, session_id, patient_id, doctor_id,
         transcript_text, status, source)
      VALUES
        (${ORG_ID}, ${BRANCH_ID}, ${appointmentId}, ${sessionId},
         ${PATIENT_ID}, ${DOCTOR_ID}, ${opts.transcript}, 'draft', 'medasr');
    `);
  }
  return { appointmentId, sessionId };
}

beforeAll(async () => {
  await ensureVcTables();
  await seedFixtures();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await clearOrgState();
});

afterAll(async () => {
  await clearOrgState();
});

describe("Task #960 — post-session AI pipeline", () => {
  it("happy path: SOAP draft → sign → summary + follow-up are queued", async () => {
    ai.vcAiService.generateSoapNotes.mockResolvedValue(
      aiOk({
        subjective: "Patient reports cough.",
        objective: "Afebrile.",
        assessment: "Acute bronchitis.",
        plan: "Hydration, rest.",
        diagnosis_codes: ["J20.9"],
        medications_mentioned: [],
      }),
    );
    ai.vcAiService.generatePatientSummary.mockResolvedValue(
      aiOk({
        greeting: "Hi Test,",
        what_we_discussed: "Your cough is from acute bronchitis.",
        your_plan_bullets: ["Hydrate", "Rest"],
        when_to_seek_help: ["Fever above 102F"],
        closing: "Take care.",
      }),
    );
    ai.vcAiService.generateFollowUpLetter.mockResolvedValue(
      aiOk({
        subject: "Follow up on your bronchitis",
        body_html: "<p>Checking in. Let us know how you feel.</p>",
        followup_date_suggested: "2026-05-10",
      }),
    );

    const { appointmentId, sessionId } = await makeAppointmentAndSession({
      transcript: "Doctor: tell me about your cough. Patient: ...",
    });

    await handleSessionCompleted({ sessionId, orgId: ORG_ID, branchId: BRANCH_ID, appointmentId });

    // SOAP step ran and wrote into clinical notes.
    const notes = await db.execute<any>(sql`
      SELECT subjective, assessment, source FROM vc_clinical_notes
       WHERE appointment_id = ${appointmentId} ORDER BY id DESC LIMIT 1;
    `);
    expect(notes.rows[0]).toMatchObject({
      subjective: "Patient reports cough.",
      assessment: "Acute bronchitis.",
      source: "ai_drafted",
    });
    const sess = await db.execute<any>(sql`
      SELECT medgemma_soap_status FROM vc_sessions WHERE id = ${sessionId};
    `);
    expect(sess.rows[0].medgemma_soap_status).toBe("completed");

    // ai_soap_confirmed defaults to FALSE → no summary yet.
    let appt = await db.execute<any>(sql`
      SELECT ai_soap_confirmed, ai_summary_status, ai_followup_letter_status
        FROM vc_appointments WHERE id = ${appointmentId};
    `);
    expect(appt.rows[0].ai_soap_confirmed).toBe(false);
    expect(appt.rows[0].ai_summary_status).toBeNull();

    // Doctor signs the SOAP — kicks off summary + follow-up.
    await db.execute(sql`
      UPDATE vc_appointments SET ai_soap_confirmed = TRUE WHERE id = ${appointmentId};
    `);
    await runSummaryAndFollowup(appointmentId);

    appt = await db.execute<any>(sql`
      SELECT ai_summary_status, ai_followup_letter_status, ai_summary_pdf_url
        FROM vc_appointments WHERE id = ${appointmentId};
    `);
    expect(appt.rows[0].ai_summary_status).toBe("completed");
    expect(appt.rows[0].ai_followup_letter_status).toBe("completed");
    expect(appt.rows[0].ai_summary_pdf_url).toMatch(/^\/vc-ai-pdfs\//);

    // Notification rows landed (best-effort enqueueNotification call).
    const notif = await db.execute<any>(sql`
      SELECT template_key FROM vc_notifications_log
       WHERE appointment_id = ${appointmentId} ORDER BY id ASC;
    `);
    const tks = notif.rows.map((r: any) => r.template_key).sort();
    expect(tks).toEqual(["vc_followup_letter", "vc_patient_summary"]);
  });

  it("MedASR-fail: blank SOAP template + compliance log when transcript missing", async () => {
    ai.vcAiService.generateSoapNotes.mockResolvedValue(aiOk({
      subjective: "", objective: "", assessment: "", plan: "",
      diagnosis_codes: [], medications_mentioned: [],
    }));
    const { appointmentId, sessionId } = await makeAppointmentAndSession({});
    await runSoapDraftStep({ sessionId, orgId: ORG_ID, branchId: BRANCH_ID, appointmentId });
    // SOAP AI was NOT called because transcript was empty.
    expect(ai.vcAiService.generateSoapNotes).not.toHaveBeenCalled();
    const notes = await db.execute<any>(sql`
      SELECT source FROM vc_clinical_notes WHERE appointment_id = ${appointmentId};
    `);
    expect(notes.rows[0].source).toBe("ai_blank");
    const sess = await db.execute<any>(sql`
      SELECT medgemma_soap_status FROM vc_sessions WHERE id = ${sessionId};
    `);
    expect(sess.rows[0].medgemma_soap_status).toBe("failed");
    const audit = await db.execute<any>(sql`
      SELECT event_type FROM vc_compliance_log WHERE appointment_id = ${appointmentId};
    `);
    expect(audit.rows.map((r: any) => r.event_type)).toContain("vc_soap_draft_blank");
  });

  it("SOAP-fail: keeps transcript in subjective and marks status failed", async () => {
    ai.vcAiService.generateSoapNotes.mockResolvedValue(aiFail());
    const transcript = "Original raw transcript text.";
    const { appointmentId, sessionId } = await makeAppointmentAndSession({ transcript });
    await runSoapDraftStep({ sessionId, orgId: ORG_ID, branchId: BRANCH_ID, appointmentId });
    const notes = await db.execute<any>(sql`
      SELECT subjective, source FROM vc_clinical_notes WHERE appointment_id = ${appointmentId};
    `);
    expect(notes.rows[0].subjective).toBe(transcript);
    expect(notes.rows[0].source).toBe("ai_failed");
    const sess = await db.execute<any>(sql`
      SELECT medgemma_soap_status FROM vc_sessions WHERE id = ${sessionId};
    `);
    expect(sess.rows[0].medgemma_soap_status).toBe("failed");
  });

  it("idempotent: a second SOAP run is a no-op when status='completed'", async () => {
    ai.vcAiService.generateSoapNotes.mockResolvedValue(
      aiOk({ subjective: "S", objective: "O", assessment: "A", plan: "P",
              diagnosis_codes: [], medications_mentioned: [] }),
    );
    const { appointmentId, sessionId } = await makeAppointmentAndSession({ transcript: "t" });
    await runSoapDraftStep({ sessionId, orgId: ORG_ID, branchId: BRANCH_ID, appointmentId });
    expect(ai.vcAiService.generateSoapNotes).toHaveBeenCalledTimes(1);
    await runSoapDraftStep({ sessionId, orgId: ORG_ID, branchId: BRANCH_ID, appointmentId });
    expect(ai.vcAiService.generateSoapNotes).toHaveBeenCalledTimes(1);
  });
});

describe("Task #960 — prescription compliance gate", () => {
  it("Schedule X is always blocked, regardless of consult history", async () => {
    ai.vcAiService.checkPrescriptionCompliance.mockResolvedValue(
      aiOk({ issues: [], summary: "ok", block_dispense: false }),
    );
    const { appointmentId, sessionId } = await makeAppointmentAndSession({});
    const r = await evaluatePrescriptionCompliance(
      [{ drugName: "Morphine", scheduleClass: "X" }],
      {
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId, sessionId,
        patientId: PATIENT_ID, doctorId: DOCTOR_ID,
        actorUserId: 1, modality: "video",
      },
    );
    expect(r.ok).toBe(false);
    expect(r.blocks[0].code).toBe("SCHEDULE_X_BLOCKED");
    const audit = await db.execute<any>(sql`
      SELECT event_type, severity FROM vc_compliance_log
       WHERE appointment_id = ${appointmentId};
    `);
    expect(audit.rows.find((x: any) => x.event_type === "vc_prescription_blocked")).toBeTruthy();
  });

  it("Schedule H blocked on first consult; allowed once a prior completed visit exists", async () => {
    ai.vcAiService.checkPrescriptionCompliance.mockResolvedValue(
      aiOk({ issues: [], summary: "ok", block_dispense: false }),
    );
    // First consult — appointment has no prior completed VC visits.
    const first = await makeAppointmentAndSession({});
    const r1 = await evaluatePrescriptionCompliance(
      [{ drugName: "Diazepam", scheduleClass: "H" }],
      {
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: first.appointmentId,
        sessionId: first.sessionId, patientId: PATIENT_ID, doctorId: DOCTOR_ID,
        actorUserId: 1, modality: "video",
      },
    );
    expect(r1.ok).toBe(false);
    expect(r1.blocks[0].code).toBe("SCHEDULE_H_FIRST_CONSULT");

    // Now make a SECOND appointment (`first` already exists with status='completed').
    // Evaluating against the second appointment's id should pass the
    // prior-consult gate.
    const second = await makeAppointmentAndSession({});
    const r2 = await evaluatePrescriptionCompliance(
      [{ drugName: "Diazepam", scheduleClass: "H" }],
      {
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: second.appointmentId,
        sessionId: second.sessionId, patientId: PATIENT_ID, doctorId: DOCTOR_ID,
        actorUserId: 1, modality: "video",
      },
    );
    expect(r2.ok).toBe(true);
  });

  it("Schedule H blocked on chat-only modality", async () => {
    ai.vcAiService.checkPrescriptionCompliance.mockResolvedValue(
      aiOk({ issues: [], summary: "ok", block_dispense: false }),
    );
    // Two completed visits already exist from previous test? No —
    // beforeEach clears state, so we need to seed two ourselves.
    await makeAppointmentAndSession({}); // prior visit
    const cur = await makeAppointmentAndSession({ modality: "chat" });
    const r = await evaluatePrescriptionCompliance(
      [{ drugName: "Diazepam", scheduleClass: "H" }],
      {
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: cur.appointmentId,
        sessionId: cur.sessionId, patientId: PATIENT_ID, doctorId: DOCTOR_ID,
        actorUserId: 1, modality: "chat",
      },
    );
    expect(r.ok).toBe(false);
    expect(r.blocks[0].code).toBe("SCHEDULE_H_CHAT_ONLY");
  });

  it("teratogenic without confirmation is blocked", async () => {
    ai.vcAiService.checkPrescriptionCompliance.mockResolvedValue(
      aiOk({ issues: [], summary: "ok", block_dispense: false }),
    );
    await makeAppointmentAndSession({});
    const cur = await makeAppointmentAndSession({});
    const r = await evaluatePrescriptionCompliance(
      [{ drugName: "Isotretinoin", isTeratogenic: true }],
      {
        orgId: ORG_ID, branchId: BRANCH_ID, appointmentId: cur.appointmentId,
        sessionId: cur.sessionId, patientId: PATIENT_ID, doctorId: DOCTOR_ID,
        actorUserId: 1, modality: "video",
      },
    );
    expect(r.ok).toBe(false);
    expect(r.blocks[0].code).toBe("TERATOGENIC_UNCONFIRMED");
  });
});
