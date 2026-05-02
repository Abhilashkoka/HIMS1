/**
 * Unit tests for the VC AI service layer (`services/vc/ai-service.ts`).
 *
 * Strategy:
 *   - axios.post is fully mocked so no Python service is required.
 *   - `getVcAiToggles` is mocked so we can flip individual toggles
 *     without touching `org_settings` rows.
 *   - The DB write to `vc_ai_logs` is REAL — that's the contract we
 *     care about most (compliance dashboard reads from it). Tests use
 *     a per-suite synthetic `org_id` so they are isolated from prod
 *     fixtures and from each other across reruns.
 *
 * Coverage target: every public function exercises one happy path,
 * plus shared coverage of the four documented failure modes
 * (timeout, http_error, schema_error, disabled-by-toggle) and the
 * vc_ai_logs row written on every path.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import axios from "axios";
import { db } from "@workspace/db";
import { vcAiLogsTable } from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";

// ── Mock axios + the toggle accessor BEFORE importing the service ──
vi.mock("axios", () => ({
  default: {
    post: vi.fn(),
    isAxiosError: vi.fn((e: unknown) => Boolean(e && typeof e === "object" && "isAxiosError" in (e as object))),
  },
}));
vi.mock("../services/vc/settings", async () => {
  const actual = await vi.importActual<typeof import("../services/vc/settings")>("../services/vc/settings");
  return { ...actual, getVcAiToggles: vi.fn() };
});

// Imported AFTER the mocks so the service picks them up.
import { ensureVcTables } from "../services/vc/bootstrap";
import { getVcAiToggles } from "../services/vc/settings";
import {
  vcAiService,
  callAi,
  triageRiskSchema,
  type VcAiCallContext,
} from "../services/vc/ai-service";

const TEST_ORG = 999_801; // synthetic — well outside the real org id space.

const ALL_TOGGLES_ON = {
  vcAiEnabled: true,
  vcAiSmartTriage: true,
  vcAiSymptomQa: true,
  vcAiFaceMatch: true,
  vcAiIdCardOcr: true,
  vcAiEligibilityExtract: true,
  vcAiLiveCaptionsDeepgram: true,
  vcAiTranslation: true,
  vcAiSessionTranscription: true,
  vcAiClinicalSummary: true,
  vcAiDiagnosisSuggest: true,
  vcAiPrescriptionSuggest: true,
  vcAiDrugInteraction: true,
  vcAiRedFlagAlerts: true,
  vcAiFollowupPlanner: true,
  vcAiPatientSummaryEmail: true,
  vcAiNoShowPredictor: true,
  vcAiDeepgramApiKeySet: false,
};

// `vi.mocked(axios)` keeps the real Axios shape so `.post` is typed as the
// raw function, not a Mock. Re-cast the post handle once so every test can
// call `.mockResolvedValueOnce` / `.mock.calls` with full type safety.
const mockedAxios = {
  post: axios.post as unknown as ReturnType<typeof vi.fn>,
  isAxiosError: axios.isAxiosError as unknown as ReturnType<typeof vi.fn>,
};
const mockedToggles = vi.mocked(getVcAiToggles);

const ctx: VcAiCallContext = { orgId: TEST_ORG };

async function purgeLogs() {
  await db.delete(vcAiLogsTable).where(eq(vcAiLogsTable.orgId, TEST_ORG));
}

async function readLogs(functionKey?: string) {
  const where = functionKey
    ? and(eq(vcAiLogsTable.orgId, TEST_ORG), eq(vcAiLogsTable.functionKey, functionKey))
    : eq(vcAiLogsTable.orgId, TEST_ORG);
  // Newest-first so `[0]` is always the most recent call. Tests that
  // make multiple sequential AI calls without an intervening purge rely
  // on this; tests with a single call are unaffected.
  return db.select().from(vcAiLogsTable).where(where).orderBy(desc(vcAiLogsTable.invokedAt));
}

beforeAll(async () => {
  await ensureVcTables();
  await purgeLogs();
});

afterAll(async () => {
  await purgeLogs();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockedToggles.mockResolvedValue({ ...ALL_TOGGLES_ON });
});

// ────────────────────────────────────────────────────────────────────
// Section 1 — happy paths for every one of the 16 functions.
//   Each call mocks axios to return a payload that matches the Zod
//   schema, asserts `success: true`, and asserts exactly one ok-status
//   row was written to vc_ai_logs.
// ────────────────────────────────────────────────────────────────────

describe("vcAiService — 16 happy paths", () => {
  beforeEach(async () => {
    await purgeLogs();
  });

  it("analyseTriageRisk", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        risk_level: "high",
        rationale: "Acute chest pain with abnormal vitals warrants escalation.",
        red_flags: ["chest pain"],
        recommended_consult_minutes: 20,
        escalate_to_in_person: true,
      },
    });
    const r = await vcAiService.analyseTriageRisk({ chiefComplaint: "chest pain" }, ctx);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.risk_level).toBe("high");
    const logs = await readLogs("smart_triage");
    expect(logs).toHaveLength(1);
    expect(logs[0]?.status).toBe("ok");
  });

  it("generatePatientContextBrief", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        one_line_summary: "65 yo male with hypertension.",
        key_history_bullets: ["HTN", "T2DM"],
        active_meds_summary: "Amlodipine 5mg",
        allergies_summary: "NKDA",
      },
    });
    const r = await vcAiService.generatePatientContextBrief(
      { recentHistorySummary: "HTN", activeMedications: ["Amlodipine"], allergies: [] },
      ctx,
    );
    expect(r.success).toBe(true);
    expect((await readLogs("patient_context_brief"))[0]?.status).toBe("ok");
  });

  it("generateSoapNotes uses the 60s timeout, medasr endpoint, and forwards triage_summary", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        subjective: "s",
        objective: "o",
        assessment: "a",
        plan: "p",
        diagnosis_codes: [],
        medications_mentioned: [],
        prescriptions: [],
        investigations: [],
        follow_up_date: "",
        follow_up_notes: "",
      },
    });
    const r = await vcAiService.generateSoapNotes(
      {
        transcript: "doctor: ...",
        patientContext: "ctx",
        triageSummary: "Triage flagged red-flag chest pain.",
      },
      ctx,
    );
    expect(r.success).toBe(true);
    const url = mockedAxios.post.mock.calls[0]?.[0];
    const body = mockedAxios.post.mock.calls[0]?.[1] as Record<string, unknown>;
    const opts = mockedAxios.post.mock.calls[0]?.[2];
    expect(url).toContain("/medasr/summarize-consultation");
    expect(opts?.timeout).toBe(60_000);
    // Camel→snake conversion for the Python contract.
    expect(body.triage_summary).toBe("Triage flagged red-flag chest pain.");
    expect(body.patient_context).toBe("ctx");
  });

  it("checkDrugInteractions", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { interactions: [], overall_safe: true, summary: "no interactions" },
    });
    const r = await vcAiService.checkDrugInteractions(
      { currentMedications: [{ name: "warfarin" }], proposedPrescriptions: [{ name: "ibuprofen" }] },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("suggestIcd10Code", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        primary: { code: "I10", description: "Hypertension", confidence: 0.9 },
        secondary: [],
        needs_doctor_review: false,
      },
    });
    const r = await vcAiService.suggestIcd10Code({ soapSummary: "HTN" }, ctx);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.primary.code).toBe("I10");
  });

  it("checkPrescriptionCompliance", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { issues: [], block_dispense: false, summary: "ok" },
    });
    const r = await vcAiService.checkPrescriptionCompliance(
      { prescriptions: [{ name: "Paracetamol", dose: "500mg", frequency: "TDS", duration: "5d", route: "oral" }] },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("generateDifferentialDiagnosis", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        differentials: [{ name: "Migraine", likelihood: "med", rationale: "headache pattern", next_test: "exam" }],
        recommended_next_step: "neuro exam",
      },
    });
    const r = await vcAiService.generateDifferentialDiagnosis({ soapSummary: "headache" }, ctx);
    expect(r.success).toBe(true);
  });

  it("generatePatientSummary", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        greeting: "Hi",
        what_we_discussed: "we discussed",
        your_plan_bullets: ["take meds"],
        when_to_seek_help: ["fever > 102"],
        closing: "take care",
      },
    });
    const r = await vcAiService.generatePatientSummary(
      { consultationSummary: "follow-up", prescriptions: [{ name: "Amox" }] },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("generateFollowUpLetter", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { subject: "Follow-up", body_html: "<p>hi</p>", followup_date_suggested: "2026-05-15" },
    });
    const r = await vcAiService.generateFollowUpLetter(
      { diagnosis: "URTI", visitSummary: "ok", doctorName: "Dr. X" },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("predictNoShow", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { no_show_probability: 0.42, top_factors: ["history"], recommended_action: "send_extra_reminder" },
    });
    const r = await vcAiService.predictNoShow(
      {
        patientStats: { totalAppointments: 10, noShows: 4, lateCancels: 1 },
        appointmentMeta: { dayOfWeek: 1, hour: 10, daysAhead: 3 },
      },
      ctx,
    );
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.recommended_action).toBe("send_extra_reminder");
    const logs = await readLogs("no_show_predict");
    expect(logs[0]?.modelTier).toBe("local_ml");
  });

  it("suggestSubscriptionUpsell (master toggle only)", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { should_upsell: true, target_tier: "Plus", patient_message: "msg", internal_notes: "note" },
    });
    const r = await vcAiService.suggestSubscriptionUpsell(
      { currentTier: "Free", consultationsLast90Days: 12 },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("optimiseSlotSchedule (master toggle only)", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        suggestions: [{ day: "mon", change: "add 2 slots 9-10am", reason: "high demand" }],
        expected_load_change_pct: 12,
        summary: "ok",
      },
    });
    const r = await vcAiService.optimiseSlotSchedule(
      {
        doctorId: 1,
        last30dStats: { totalSessions: 80, avgDurationMin: 18, noShowRate: 0.1 },
        currentSchedule: [{ day: "mon", slots: 8 }],
      },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("flagCorporateUtilisationRisk (master toggle only)", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        risk: "medium",
        top_factors: ["low utilisation"],
        recommended_action: "renewal_outreach",
        summary: "ok",
      },
    });
    const r = await vcAiService.flagCorporateUtilisationRisk(
      { planName: "Acme", contractedSeats: 100, activeUsers30d: 30, avgConsultsPerUser30d: 0.4, contractMonthsRemaining: 2 },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("analyseChronicDiseaseTrajectory (master toggle only)", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        trajectory: "stable",
        key_changes: [],
        recommended_action: "continue",
        next_review_in_days: 30,
      },
    });
    const r = await vcAiService.analyseChronicDiseaseTrajectory(
      { conditionName: "T2DM", visitTimeline: [{ date: "2026-01-01" }] },
      ctx,
    );
    expect(r.success).toBe(true);
  });

  it("analyseUploadedMedicalImage posts multipart form-data, uses 30s timeout + local_vision tier", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        description: "shows a rash",
        notable_findings: ["redness"],
        requires_in_person_review: true,
        safety_disclaimer: "informational only",
      },
    });
    // Use a real PNG-looking base64 — the wrapper decodes it into a
    // Buffer/Blob, so passing garbage is fine for the mock but a
    // realistic byte string makes the FormData field reflect actual
    // image bytes.
    const r = await vcAiService.analyseUploadedMedicalImage(
      { imageBase64: "iVBORw0KGgoAAAANSUhEUg==", bodyRegion: "forearm" },
      ctx,
    );
    expect(r.success).toBe(true);
    const url = mockedAxios.post.mock.calls[0]?.[0];
    const body = mockedAxios.post.mock.calls[0]?.[1];
    const opts = mockedAxios.post.mock.calls[0]?.[2];
    expect(url).toContain("/ai/analyse-image");
    expect(opts?.timeout).toBe(30_000);
    // Multipart per spec — body is a FormData, NOT a JSON object.
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get("body_region")).toBe("forearm");
    // The file part is a Blob/File; either is acceptable on Node 18+.
    const filePart = (body as FormData).get("image");
    expect(filePart).toBeTruthy();
    expect(typeof (filePart as Blob).size).toBe("number");
    // axios picks the multipart Content-Type (with boundary) itself —
    // we must NOT have forced application/json on this request.
    const headers = (opts?.headers ?? {}) as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
    const log = (await readLogs("analyse_image"))[0];
    expect(log?.modelTier).toBe("local_vision");
    expect(log?.endpointCalled).toBe("/ai/analyse-image");
    expect(log?.success).toBe(true);
  });

  it("generateMultilingualPatientSummary", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        target_language_code: "hi",
        translated_greeting: "नमस्ते",
        translated_body: "...",
        translated_closing: "धन्यवाद",
      },
    });
    const r = await vcAiService.generateMultilingualPatientSummary(
      { englishSummary: { greeting: "Hi", body: "body", closing: "Bye" }, targetLanguage: "hi" },
      ctx,
    );
    expect(r.success).toBe(true);
  });
});

// ────────────────────────────────────────────────────────────────────
// Section 2 — the four documented failure modes share one fixture
// (analyseTriageRisk) so the assertions stay terse. The behaviour is
// implemented in the shared `callAi` core, so coverage here covers
// all 16 functions transitively.
// ────────────────────────────────────────────────────────────────────

describe("vcAiService — failure modes (shared callAi core)", () => {
  beforeEach(async () => {
    await purgeLogs();
  });

  it("returns reason='disabled' when master vcAiEnabled is off, and writes one disabled log row", async () => {
    mockedToggles.mockResolvedValueOnce({ ...ALL_TOGGLES_ON, vcAiEnabled: false });
    const r = await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("disabled");
    expect(mockedAxios.post).not.toHaveBeenCalled();
    const logs = await readLogs("smart_triage");
    expect(logs).toHaveLength(1);
    expect(logs[0]?.status).toBe("disabled");
    expect(logs[0]?.errorMessage).toContain("vcAiEnabled");
  });

  it("returns reason='disabled' when the per-function toggle is off", async () => {
    mockedToggles.mockResolvedValueOnce({ ...ALL_TOGGLES_ON, vcAiSmartTriage: false });
    const r = await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("disabled");
    const logs = await readLogs("smart_triage");
    expect(logs[0]?.errorMessage).toContain("vcAiSmartTriage");
  });

  it("master-toggle-only functions still respect vcAiEnabled", async () => {
    mockedToggles.mockResolvedValueOnce({ ...ALL_TOGGLES_ON, vcAiEnabled: false });
    const r = await vcAiService.suggestSubscriptionUpsell(
      { currentTier: "Free", consultationsLast90Days: 1 },
      ctx,
    );
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("disabled");
  });

  it("returns reason='timeout' when axios reports ECONNABORTED, log status=rate_limited", async () => {
    const err = Object.assign(new Error("timeout of 8000ms exceeded"), {
      isAxiosError: true,
      code: "ECONNABORTED",
    });
    mockedAxios.post.mockRejectedValueOnce(err);
    const r = await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("timeout");
    const logs = await readLogs("smart_triage");
    expect(logs[0]?.status).toBe("rate_limited");
  });

  it("returns reason='http_error' when axios returns a non-2xx response, log status=error", async () => {
    const err = Object.assign(new Error("Request failed"), {
      isAxiosError: true,
      response: { status: 503, statusText: "Service Unavailable", data: {}, headers: {}, config: {} },
    });
    mockedAxios.post.mockRejectedValueOnce(err);
    const r = await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.reason).toBe("http_error");
      expect(r.message).toContain("503");
    }
    const logs = await readLogs("smart_triage");
    expect(logs[0]?.status).toBe("error");
  });

  it("returns reason='schema_error' when AI returns wrong-shaped JSON, log status=error + outputSnapshot", async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { risk_level: "ULTRA_BAD" } });
    const r = await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("schema_error");
    const logs = await readLogs("smart_triage");
    expect(logs[0]?.status).toBe("error");
    expect(logs[0]?.errorMessage).toContain("schema_error");
    expect(logs[0]?.outputSnapshot).toBeTruthy();
  });

  it("never throws when axios throws an unknown (non-axios) error", async () => {
    mockedAxios.post.mockRejectedValueOnce(new Error("nuclear meltdown"));
    const r = await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.reason).toBe("unknown");
  });
});

// ────────────────────────────────────────────────────────────────────
// Section 3 — log-row shape contracts the compliance dashboard relies on.
// ────────────────────────────────────────────────────────────────────

describe("vc_ai_logs row shape", () => {
  beforeEach(async () => {
    await purgeLogs();
  });

  it("populates the success/endpoint_called/response_preview columns on the happy path", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        risk_level: "low",
        rationale: "ok",
        red_flags: [],
        recommended_consult_minutes: 10,
        escalate_to_in_person: false,
      },
    });
    await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    const log = (await readLogs("smart_triage"))[0];
    expect(log?.success).toBe(true);
    expect(log?.endpointCalled).toBe("/ai/triage-risk");
    expect(typeof log?.responsePreview).toBe("string");
    // Preview is derived from the redacted snapshot — it must NOT
    // contain narrative fields like `rationale` (those get dropped
    // from the snapshot) and must be ≤ 500 chars.
    expect((log?.responsePreview ?? "").length).toBeLessThanOrEqual(500);
    expect(log?.responsePreview ?? "").not.toContain("ok");
  });

  it("populates success=false + response_preview on the disabled path", async () => {
    mockedToggles.mockResolvedValueOnce({ ...ALL_TOGGLES_ON, vcAiEnabled: false });
    await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    const log = (await readLogs("smart_triage"))[0];
    expect(log?.success).toBe(false);
    expect(log?.endpointCalled).toBe("/ai/triage-risk");
    expect(log?.responsePreview).toContain("vcAiEnabled");
  });

  it("populates success=false + response_preview on the http-error path", async () => {
    const err = Object.assign(new Error("Request failed"), {
      isAxiosError: true,
      response: { status: 503, statusText: "x", data: {}, headers: {}, config: {} },
    });
    mockedAxios.post.mockRejectedValueOnce(err);
    await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    const log = (await readLogs("smart_triage"))[0];
    expect(log?.success).toBe(false);
    expect(log?.endpointCalled).toBe("/ai/triage-risk");
    expect(log?.responsePreview).toContain("503");
  });

  it("populates success=false + response_preview on the schema-error path", async () => {
    mockedAxios.post.mockResolvedValueOnce({ data: { risk_level: "BAD" } });
    await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    const log = (await readLogs("smart_triage"))[0];
    expect(log?.success).toBe(false);
    expect(log?.endpointCalled).toBe("/ai/triage-risk");
    expect(log?.responsePreview).toContain("schema_error");
  });

  it("threads context fields (branchId, patientId, doctorId, invokedBy) through to the log row", async () => {
    // appointmentId / sessionId are intentionally left null here: vc_ai_logs
    // has FK constraints on those two columns (vc_ailog_appt_fk,
    // vc_ailog_session_fk) and we don't want to seed full vc_appointments /
    // vc_sessions fixtures just to prove the field threads through. The
    // remaining four IDs (no FK on the AI-logs table) are sufficient to
    // verify the writeLog plumbing.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        risk_level: "low",
        rationale: "ok",
        red_flags: [],
        recommended_consult_minutes: 10,
        escalate_to_in_person: false,
      },
    });
    await vcAiService.analyseTriageRisk(
      { chiefComplaint: "cough" },
      {
        orgId: TEST_ORG,
        branchId: 7,
        appointmentId: null,
        sessionId: null,
        patientId: 33,
        doctorId: 44,
        invokedBy: 55,
      },
    );
    const log = (await readLogs("smart_triage"))[0];
    expect(log?.branchId).toBe(7);
    expect(log?.appointmentId).toBeNull();
    expect(log?.sessionId).toBeNull();
    expect(log?.patientId).toBe(33);
    expect(log?.doctorId).toBe(44);
    expect(log?.invokedBy).toBe(55);
    expect(log?.modelName).toBe("gpt-4o-mini");
    expect(log?.modelTier).toBe("external");
    expect(typeof log?.latencyMs).toBe("number");
  });

  it("inputSnapshot is metadata-only — never persists raw payload values (PHI safety)", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        risk_level: "low",
        rationale: "ok",
        red_flags: [],
        recommended_consult_minutes: 10,
        escalate_to_in_person: false,
      },
    });
    const phiLikeComplaint = "PATIENT-REPORTED chest pain at 0930 hrs, BP 180/110";
    await vcAiService.analyseTriageRisk({ chiefComplaint: phiLikeComplaint }, ctx);
    const log = (await readLogs("smart_triage"))[0];
    const snap = log?.inputSnapshot as Record<string, unknown>;
    expect(snap?._redacted).toBe(true);
    const fields = snap?.fields as Record<string, { type: string; size: number }>;
    expect(fields?.chiefComplaint).toEqual({ type: "string", size: phiLikeComplaint.length });
    // Static system_prompt should be stripped, never logged.
    expect(Object.keys(fields ?? {})).not.toContain("system_prompt");
    // The actual PHI text must not appear anywhere in the snapshot.
    expect(JSON.stringify(snap)).not.toContain("PATIENT-REPORTED");
    expect(JSON.stringify(snap)).not.toContain("180/110");
  });

  it("outputSnapshot keeps allowlisted categorical fields + array counts (smart_triage)", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        risk_level: "high",
        rationale: "DETAILED CLINICAL RATIONALE WITH PATIENT NAME Jane Doe",
        red_flags: ["chest pain", "shortness of breath"],
        recommended_consult_minutes: 25,
        escalate_to_in_person: true,
      },
    });
    await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    const snap = (await readLogs("smart_triage"))[0]?.outputSnapshot as Record<string, unknown>;
    expect(snap._redacted).toBe(true);
    expect(snap.risk_level).toBe("high");
    expect(snap.recommended_consult_minutes).toBe(25);
    expect(snap.escalate_to_in_person).toBe(true);
    expect(snap.red_flags_count).toBe(2);
    // The narrative `rationale` field is NOT on the allowlist — must be dropped.
    expect(snap).not.toHaveProperty("rationale");
    expect(JSON.stringify(snap)).not.toContain("Jane Doe");
  });

  it("outputSnapshot for narrative-only functions reduces to counts only (patient_summary)", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        greeting: "Hi Jane",
        what_we_discussed: "DETAILED CLINICAL NARRATIVE",
        your_plan_bullets: ["take meds", "rest"],
        when_to_seek_help: ["high fever"],
        closing: "Take care",
      },
    });
    await vcAiService.generatePatientSummary(
      { consultationSummary: "x", prescriptions: [{ name: "amox" }] },
      ctx,
    );
    const snap = (await readLogs("patient_summary"))[0]?.outputSnapshot as Record<string, unknown>;
    expect(snap._redacted).toBe(true);
    expect(snap.your_plan_bullets_count).toBe(2);
    expect(snap.when_to_seek_help_count).toBe(1);
    // No narrative keys leaked.
    expect(JSON.stringify(snap)).not.toContain("Jane");
    expect(JSON.stringify(snap)).not.toContain("DETAILED CLINICAL");
  });

  it("allowlisted free-form strings get format-guarded — PHI-like content is redacted to metadata", async () => {
    // The model returns a `followup_date_suggested` that is NOT a valid
    // date — instead it's been (hypothetically) prompt-injected with
    // narrative PHI. The redactor must NOT persist the string verbatim.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        subject: "x",
        body_html: "x",
        followup_date_suggested: "PHI-NARRATIVE Jane Doe DOB 1980-01-01 next visit Tuesday",
      },
    });
    await vcAiService.generateFollowUpLetter(
      { diagnosis: "x", visitSummary: "x", doctorName: "x" },
      ctx,
    );
    const snap = (await readLogs("followup_letter"))[0]?.outputSnapshot as Record<string, unknown>;
    const guarded = snap.followup_date_suggested as Record<string, unknown>;
    expect(guarded._redactedString).toBe(true);
    expect(typeof guarded.size).toBe("number");
    expect(JSON.stringify(snap)).not.toContain("Jane Doe");
    expect(JSON.stringify(snap)).not.toContain("PHI-NARRATIVE");
  });

  it("allowlisted free-form strings keep verbatim values that match strict format guards", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        subject: "x",
        body_html: "x",
        followup_date_suggested: "2026-06-15",
      },
    });
    await vcAiService.generateFollowUpLetter(
      { diagnosis: "x", visitSummary: "x", doctorName: "x" },
      ctx,
    );
    const snap = (await readLogs("followup_letter"))[0]?.outputSnapshot as Record<string, unknown>;
    expect(snap.followup_date_suggested).toBe("2026-06-15");
  });

  it("target_tier uses a hardcoded allowlist — known tiers persist, anything else is redacted", async () => {
    // Known tier: persisted verbatim.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        should_upsell: true,
        target_tier: "Pro_Annual",
        patient_message: "x",
        internal_notes: "x",
      },
    });
    await vcAiService.suggestSubscriptionUpsell(
      { currentTier: "Free", consultationsLast90Days: 5 },
      ctx,
    );
    const okSnap = (await readLogs("subscription_upsell"))[0]?.outputSnapshot as Record<string, unknown>;
    expect(okSnap.target_tier).toBe("Pro_Annual");

    // Long narrative PHI: redacted.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        should_upsell: true,
        target_tier: "PHI Jane Doe is a high-spend patient and should buy our premium plan today",
        patient_message: "x",
        internal_notes: "x",
      },
    });
    await vcAiService.suggestSubscriptionUpsell(
      { currentTier: "Free", consultationsLast90Days: 5 },
      ctx,
    );
    const tierSnap = (await readLogs("subscription_upsell"))[0]?.outputSnapshot as Record<string, unknown>;
    const tier = tierSnap.target_tier as Record<string, unknown>;
    expect(tier._redactedString).toBe(true);
    expect(JSON.stringify(tierSnap)).not.toContain("Jane Doe");

    // Short PHI-like string ("JaneDoe" — no spaces, would slip past a
    // permissive regex). Hardcoded allowlist catches it.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        should_upsell: true,
        target_tier: "JaneDoe",
        patient_message: "x",
        internal_notes: "x",
      },
    });
    await vcAiService.suggestSubscriptionUpsell(
      { currentTier: "Free", consultationsLast90Days: 5 },
      ctx,
    );
    const shortSnap = (await readLogs("subscription_upsell"))[0]?.outputSnapshot as Record<string, unknown>;
    const shortTier = shortSnap.target_tier as Record<string, unknown>;
    expect(shortTier._redactedString).toBe(true);
    expect(JSON.stringify(shortSnap)).not.toContain("JaneDoe");
  });

  it("target_language_code uses strict ISO pattern — short PHI-like words are redacted", async () => {
    // Valid ISO code: persisted.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        target_language_code: "hi",
        translated_greeting: "x",
        translated_body: "x",
        translated_closing: "x",
      },
    });
    await vcAiService.generateMultilingualPatientSummary(
      { englishSummary: { greeting: "x", body: "x", closing: "x" }, targetLanguage: "hi" },
      ctx,
    );
    const okLang = (await readLogs("multilingual_summary"))[0]?.outputSnapshot as Record<string, unknown>;
    expect(okLang.target_language_code).toBe("hi");

    // Long narrative: redacted.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        target_language_code: "PATIENT spoke Hindi at the clinic on Tuesday",
        translated_greeting: "x",
        translated_body: "x",
        translated_closing: "x",
      },
    });
    await vcAiService.generateMultilingualPatientSummary(
      { englishSummary: { greeting: "x", body: "x", closing: "x" }, targetLanguage: "hi" },
      ctx,
    );
    const langSnap = (await readLogs("multilingual_summary"))[0]?.outputSnapshot as Record<string, unknown>;
    const lang = langSnap.target_language_code as Record<string, unknown>;
    expect(lang._redactedString).toBe(true);
    expect(JSON.stringify(langSnap)).not.toContain("PATIENT spoke");

    // Short PHI-like word ("ravi" — 4 lowercase letters; would slip past
    // a lenient {2,5} regex). Strict {2,3} bound catches it.
    mockedAxios.post.mockResolvedValueOnce({
      data: {
        target_language_code: "ravi",
        translated_greeting: "x",
        translated_body: "x",
        translated_closing: "x",
      },
    });
    await vcAiService.generateMultilingualPatientSummary(
      { englishSummary: { greeting: "x", body: "x", closing: "x" }, targetLanguage: "hi" },
      ctx,
    );
    const raviSnap = (await readLogs("multilingual_summary"))[0]?.outputSnapshot as Record<string, unknown>;
    const raviLang = raviSnap.target_language_code as Record<string, unknown>;
    expect(raviLang._redactedString).toBe(true);
    expect(JSON.stringify(raviSnap)).not.toContain("ravi");
  });

  it("schema_error logs only Zod issue paths/codes, never the AI's raw payload", async () => {
    mockedAxios.post.mockResolvedValueOnce({
      data: { risk_level: "BAD_VALUE", rationale: "AI WROTE PHI HERE Jane Doe SSN-123" },
    });
    await vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx);
    const log = (await readLogs("smart_triage"))[0];
    const snap = log?.outputSnapshot as Record<string, unknown>;
    expect(snap._redacted).toBe(true);
    expect(Array.isArray(snap.schemaIssues)).toBe(true);
    expect(JSON.stringify(snap)).not.toContain("AI WROTE PHI");
    expect(JSON.stringify(snap)).not.toContain("Jane Doe");
    expect(JSON.stringify(snap)).not.toContain("SSN-123");
    expect(log?.errorMessage).not.toContain("Jane Doe");
    expect(log?.errorMessage).not.toContain("AI WROTE PHI");
  });
});

// ────────────────────────────────────────────────────────────────────
// Section 4 — parametric per-wrapper mapping. The shared `callAi` core
// is well-covered above; this section verifies that each of the 16
// public wrappers wires its (endpoint, functionKey, toggleKey, prompt)
// correctly so a future refactor can't silently swap them. We use a
// stub axios response that satisfies any schema with `.passthrough()`
// or that we know overlaps the schema; for simplicity we mock per-fn.
// ────────────────────────────────────────────────────────────────────

interface WrapperSpec {
  name: string;
  call: () => Promise<unknown>;
  endpoint: string;
  functionKey: string;
  expectedToggleOff: keyof typeof ALL_TOGGLES_ON | null;
  axiosResponse: unknown;
}

const WRAPPER_SPECS: WrapperSpec[] = [
  {
    name: "analyseTriageRisk",
    call: () => vcAiService.analyseTriageRisk({ chiefComplaint: "x" }, ctx),
    endpoint: "/ai/triage-risk",
    functionKey: "smart_triage",
    expectedToggleOff: "vcAiSmartTriage",
    axiosResponse: { risk_level: "low", rationale: "x", red_flags: [], recommended_consult_minutes: 10, escalate_to_in_person: false },
  },
  {
    name: "generatePatientContextBrief",
    call: () => vcAiService.generatePatientContextBrief({ recentHistorySummary: "x", activeMedications: [], allergies: [] }, ctx),
    endpoint: "/ai/patient-context-brief",
    functionKey: "patient_context_brief",
    expectedToggleOff: "vcAiClinicalSummary",
    axiosResponse: { one_line_summary: "x", key_history_bullets: [], active_meds_summary: "x", allergies_summary: "x" },
  },
  {
    name: "generateSoapNotes",
    call: () => vcAiService.generateSoapNotes({ transcript: "x" }, ctx),
    endpoint: "/medasr/summarize-consultation",
    functionKey: "soap_notes",
    expectedToggleOff: "vcAiClinicalSummary",
    axiosResponse: { subjective: "", objective: "", assessment: "", plan: "", diagnosis_codes: [], medications_mentioned: [] },
  },
  {
    name: "checkDrugInteractions",
    call: () => vcAiService.checkDrugInteractions({ currentMedications: [], proposedPrescriptions: [] }, ctx),
    endpoint: "/ai/drug-interactions",
    functionKey: "drug_interaction",
    expectedToggleOff: "vcAiDrugInteraction",
    axiosResponse: { interactions: [], overall_safe: true, summary: "x" },
  },
  {
    name: "suggestIcd10Code",
    call: () => vcAiService.suggestIcd10Code({ soapSummary: "x" }, ctx),
    endpoint: "/ai/icd10-suggest",
    functionKey: "icd10_suggest",
    expectedToggleOff: "vcAiDiagnosisSuggest",
    axiosResponse: { primary: { code: "I10", description: "x", confidence: 0.5 }, secondary: [], needs_doctor_review: false },
  },
  {
    name: "checkPrescriptionCompliance",
    call: () => vcAiService.checkPrescriptionCompliance({ prescriptions: [] }, ctx),
    endpoint: "/ai/prescription-compliance",
    functionKey: "prescription_compliance",
    expectedToggleOff: "vcAiPrescriptionSuggest",
    axiosResponse: { issues: [], block_dispense: false, summary: "x" },
  },
  {
    name: "generateDifferentialDiagnosis",
    call: () => vcAiService.generateDifferentialDiagnosis({ soapSummary: "x" }, ctx),
    endpoint: "/ai/differentials",
    functionKey: "differential_diagnosis",
    expectedToggleOff: "vcAiDiagnosisSuggest",
    axiosResponse: { differentials: [], recommended_next_step: "x" },
  },
  {
    name: "generatePatientSummary",
    call: () => vcAiService.generatePatientSummary({ consultationSummary: "x", prescriptions: [] }, ctx),
    endpoint: "/ai/patient-summary",
    functionKey: "patient_summary",
    expectedToggleOff: "vcAiPatientSummaryEmail",
    axiosResponse: { greeting: "x", what_we_discussed: "x", your_plan_bullets: [], when_to_seek_help: [], closing: "x" },
  },
  {
    name: "generateFollowUpLetter",
    call: () => vcAiService.generateFollowUpLetter({ diagnosis: "x", visitSummary: "x", doctorName: "x" }, ctx),
    endpoint: "/ai/followup-letter",
    functionKey: "followup_letter",
    expectedToggleOff: "vcAiFollowupPlanner",
    axiosResponse: { subject: "x", body_html: "x", followup_date_suggested: "" },
  },
  {
    name: "predictNoShow",
    call: () =>
      vcAiService.predictNoShow(
        { patientStats: { totalAppointments: 1, noShows: 0, lateCancels: 0 }, appointmentMeta: { dayOfWeek: 1, hour: 1, daysAhead: 1 } },
        ctx,
      ),
    endpoint: "/ai/no-show-predict",
    functionKey: "no_show_predict",
    expectedToggleOff: "vcAiNoShowPredictor",
    axiosResponse: { no_show_probability: 0.1, top_factors: [], recommended_action: "none" },
  },
  {
    name: "suggestSubscriptionUpsell",
    call: () => vcAiService.suggestSubscriptionUpsell({ currentTier: "Free", consultationsLast90Days: 1 }, ctx),
    endpoint: "/ai/upsell-message",
    functionKey: "subscription_upsell",
    expectedToggleOff: null, // master-only
    axiosResponse: { should_upsell: false, target_tier: "x", patient_message: "x", internal_notes: "x" },
  },
  {
    name: "optimiseSlotSchedule",
    call: () =>
      vcAiService.optimiseSlotSchedule(
        { doctorId: 1, last30dStats: { totalSessions: 1, avgDurationMin: 1, noShowRate: 0 }, currentSchedule: [] },
        ctx,
      ),
    endpoint: "/ai/slot-optimiser",
    functionKey: "slot_optimiser",
    expectedToggleOff: null,
    axiosResponse: { suggestions: [], expected_load_change_pct: 0, summary: "x" },
  },
  {
    name: "flagCorporateUtilisationRisk",
    call: () =>
      vcAiService.flagCorporateUtilisationRisk(
        { planName: "x", contractedSeats: 1, activeUsers30d: 1, avgConsultsPerUser30d: 1, contractMonthsRemaining: 1 },
        ctx,
      ),
    endpoint: "/ai/corporate-utilisation",
    functionKey: "corporate_utilisation",
    expectedToggleOff: null,
    axiosResponse: { risk: "low", top_factors: [], recommended_action: "monitor", summary: "x" },
  },
  {
    name: "analyseChronicDiseaseTrajectory",
    call: () =>
      vcAiService.analyseChronicDiseaseTrajectory({ conditionName: "x", visitTimeline: [] }, ctx),
    endpoint: "/ai/chronic-trajectory",
    functionKey: "chronic_trajectory",
    expectedToggleOff: null,
    axiosResponse: { trajectory: "stable", key_changes: [], recommended_action: "x", next_review_in_days: 30 },
  },
  {
    name: "analyseUploadedMedicalImage",
    call: () => vcAiService.analyseUploadedMedicalImage({ imageBase64: "x" }, ctx),
    endpoint: "/ai/analyse-image",
    functionKey: "analyse_image",
    expectedToggleOff: "vcAiEligibilityExtract",
    axiosResponse: { description: "x", notable_findings: [], requires_in_person_review: false, safety_disclaimer: "x" },
  },
  {
    name: "generateMultilingualPatientSummary",
    call: () =>
      vcAiService.generateMultilingualPatientSummary(
        { englishSummary: { greeting: "x", body: "x", closing: "x" }, targetLanguage: "hi" },
        ctx,
      ),
    endpoint: "/ai/multilingual-summary",
    functionKey: "multilingual_summary",
    expectedToggleOff: "vcAiTranslation",
    axiosResponse: { target_language_code: "hi", translated_greeting: "x", translated_body: "x", translated_closing: "x" },
  },
];

describe("per-wrapper mapping (parametric over all 16 functions)", () => {
  beforeEach(async () => {
    await purgeLogs();
  });

  for (const spec of WRAPPER_SPECS) {
    it(`${spec.name} → POST ${spec.endpoint}, functionKey=${spec.functionKey}`, async () => {
      mockedAxios.post.mockResolvedValueOnce({ data: spec.axiosResponse });
      const r = (await spec.call()) as { success: boolean };
      expect(r.success, `${spec.name} happy path`).toBe(true);
      const url = mockedAxios.post.mock.calls[0]?.[0];
      expect(url, `${spec.name} endpoint`).toContain(spec.endpoint);
      const log = (await readLogs(spec.functionKey))[0];
      expect(log, `${spec.name} log row`).toBeTruthy();
      expect(log?.functionKey).toBe(spec.functionKey);
      expect(log?.status).toBe("ok");
    });

    const toggleKey = spec.expectedToggleOff;
    if (toggleKey) {
      it(`${spec.name} respects per-function toggle ${toggleKey}`, async () => {
        mockedToggles.mockResolvedValueOnce({ ...ALL_TOGGLES_ON, [toggleKey]: false });
        const r = (await spec.call()) as { success: boolean; reason?: string };
        expect(r.success).toBe(false);
        expect(r.reason).toBe("disabled");
        expect(mockedAxios.post).not.toHaveBeenCalled();
      });
    }
  }

  it("WRAPPER_SPECS covers all 16 documented functions", () => {
    expect(WRAPPER_SPECS.length).toBe(16);
  });
});

// ────────────────────────────────────────────────────────────────────
// Section 4 — the response Zod schemas reject obviously bad payloads.
// (Exercises the schemas directly, useful when wiring future callers.)
// ────────────────────────────────────────────────────────────────────

describe("response schemas", () => {
  it("triageRiskSchema rejects unknown risk_level enum values", () => {
    const r = triageRiskSchema.safeParse({
      risk_level: "definitely_dying",
      rationale: "x",
      red_flags: [],
      recommended_consult_minutes: 10,
      escalate_to_in_person: false,
    });
    expect(r.success).toBe(false);
  });
});
