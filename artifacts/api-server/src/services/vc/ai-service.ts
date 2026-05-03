/**
 * Virtual Consultation (VC) — AI service layer (the 16 functions).
 *
 * **Single point of egress** for every AI call the VC addon makes.
 * Routes/controllers/services that need an AI result MUST go through
 * one of the typed functions here and explicitly handle the
 * `{ success: false }` fallback. Direct `axios` / `fetch` calls to
 * any AI endpoint from anywhere else in the VC codebase are a layering
 * violation and will be flagged in review.
 *
 * Why this layer exists:
 *   - Per-function feature flags (`org_settings.vc_ai_*`) AND the
 *     master `vc_ai_enabled` switch are checked here, in one place.
 *     A toggle flipped in Settings takes effect on the very next call
 *     to the matching function.
 *   - Every call writes one row to `vc_ai_logs` (status: ok | error |
 *     disabled), with model, latency, and a redacted snapshot — used
 *     by the compliance dashboard and the AI-usage report (Tasks #6 / #9).
 *   - Per-function timeouts (8 s default; 30 s for image analysis;
 *     60 s for SOAP) keep slow upstream models from blocking the API.
 *   - Response payloads are validated against per-function Zod schemas
 *     before they leave the service. A schema-mismatch is treated as a
 *     failure (logged with `error` status, fallback returned) rather
 *     than poisoning downstream rendering.
 *   - Fail-open is FORBIDDEN. Every documented failure path returns
 *     `{ success: false, data: null, reason }` with a fallback recipe
 *     each caller renders manually (the non-AI variant).
 *
 * Endpoint mapping for THIS codebase (NOT spec ports 8001/8002/8003):
 *   - SOAP notes  → existing  POST {AI_SERVICE_URL}/medasr/summarize-consultation
 *   - All others  → new       POST {AI_SERVICE_URL}/ai/<sub-route>
 *   - Image       → new       POST {AI_SERVICE_URL}/ai/analyse-image (multipart)
 * Single port; AI_SERVICE_URL has the same default as the rest of the
 * api-server (`routes/ai.ts`), and is overridden in production.
 *
 * vc_ai_logs row contract:
 *   Every call writes one row carrying `endpoint_called` (the HTTP
 *   path we POSTed to), `success` (boolean — true iff status='ok'),
 *   and `response_preview` (≤500-char redacted projection of the
 *   parsed payload OR the failure message). These three columns are
 *   what the admin AI-Logs view filters and renders; the existing
 *   categorical `status` enum and the JSONB snapshots remain for
 *   deeper analysis.
 */

import axios, { AxiosError } from "axios";
import { z, type ZodType } from "zod";
import { db } from "@workspace/db";
import { vcAiLogsTable } from "@workspace/db";
import { getVcAiToggles, type VcAiToggleKey } from "./settings";
import { VC_AI_PROMPTS, type VcAiPromptKey } from "./ai-prompts";

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

// 500-char cap on the redacted snapshot stored in vc_ai_logs.
// Keeps the table from blowing up on long transcripts; the full
// transcript is already on the session row that the log links to.
const SNAPSHOT_PREVIEW_CHARS = 500;

/**
 * Build the `response_preview` column value: a length-capped string
 * derived from the already-redacted output snapshot (success path) or
 * from the failure message (error paths). Always ≤ SNAPSHOT_PREVIEW_CHARS;
 * never reflects raw model output, since the snapshot it consumes has
 * already been format-guarded by `redactOutputForLog`.
 */
function buildResponsePreview(source: unknown): string {
  if (source === null || source === undefined) return "";
  const str = typeof source === "string" ? source : JSON.stringify(source);
  return str.length > SNAPSHOT_PREVIEW_CHARS ? str.slice(0, SNAPSHOT_PREVIEW_CHARS) : str;
}

/**
 * Discriminated result from every public function in this module.
 * Callers MUST narrow on `success` before touching `data`.
 */
export type VcAiResult<T> =
  | { success: true; data: T; modelUsed: string; latencyMs: number }
  | {
      success: false;
      data: null;
      reason: "disabled" | "timeout" | "http_error" | "schema_error" | "unknown";
      message: string;
    };

/**
 * Per-call context the route layer threads through so the log row
 * can be joined back to the right tenant / appointment / actor.
 * `orgId` is required; everything else is best-effort.
 */
export interface VcAiCallContext {
  orgId: number;
  branchId?: number | null;
  appointmentId?: number | null;
  sessionId?: number | null;
  patientId?: number | null;
  doctorId?: number | null;
  invokedBy?: number | null;
}

interface CallAiOptions<TPayload, TOut> {
  endpoint: string;
  payload: TPayload;
  toggleKey: VcAiToggleKey | null;
  functionKey: VcAiPromptKey;
  responseSchema: ZodType<TOut>;
  timeoutMs?: number;
  modelTier?: "local_llm" | "local_vision" | "local_ml" | "external";
  modelName?: string;
  ctx: VcAiCallContext;
}

/**
 * Internal: describe a single field's shape without leaking its value.
 * Used by `redactInputForLog` so vc_ai_logs never persists chief
 * complaints, transcripts, image bytes, or other PHI.
 */
function describeField(v: unknown): { type: string; size?: number } {
  if (v === null || v === undefined) return { type: "null" };
  if (Array.isArray(v)) return { type: "array", size: v.length };
  if (typeof v === "string") return { type: "string", size: v.length };
  if (typeof v === "object") return { type: "object", size: Object.keys(v as object).length };
  return { type: typeof v };
}

/**
 * Redact an AI call's INPUT down to metadata only — field names + their
 * shapes (string-length, array-length, etc). The vc_ai_logs row is read
 * by the compliance dashboard / admin reports; storing raw payload values
 * (chief complaint, transcript, image base64, prescription text…) would
 * make non-clinical report viewers PHI-equivalent. The full payload is
 * already on the linked appointment / session row for clinicians who
 * actually need it.
 *
 * Static `system_prompt` is dropped — it never varies per call and just
 * bloats the row.
 */
function redactInputForLog(payload: unknown): object {
  if (payload === null || payload === undefined) return { _redacted: true, type: typeof payload };
  if (typeof payload !== "object") return { _redacted: true, type: typeof payload };
  const fields: Record<string, { type: string; size?: number }> = {};
  for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
    if (k === "system_prompt") continue;
    fields[k] = describeField(v);
  }
  return { _redacted: true, fields };
}

/**
 * Per-function allowlist of categorical / numeric output fields that are
 * safe to surface in vc_ai_logs.outputSnapshot. Anything not on the
 * allowlist (rationales, summaries, body text, translated prose,
 * description, etc) is dropped. Array-valued fields collapse to
 * `<key>_count` so reviewers can see "5 differentials suggested" without
 * the names.
 *
 * Functions that produce ONLY narrative output (patient_context_brief,
 * patient_summary, differential_diagnosis names, soap notes) get an
 * empty allowlist; the snapshot then carries only `_redacted: true`
 * plus array counts.
 */
const SAFE_OUTPUT_KEYS: Record<VcAiPromptKey, readonly string[]> = {
  smart_triage: ["risk_level", "recommended_consult_minutes", "escalate_to_in_person"],
  patient_context_brief: [],
  soap_notes: [],
  session_transcription: [],
  drug_interaction: ["overall_safe"],
  icd10_suggest: ["needs_doctor_review"],
  prescription_compliance: ["block_dispense"],
  differential_diagnosis: [],
  patient_summary: [],
  followup_letter: ["followup_date_suggested"],
  no_show_predict: ["no_show_probability", "recommended_action"],
  subscription_upsell: ["should_upsell", "target_tier"],
  slot_optimiser: ["expected_load_change_pct"],
  corporate_utilisation: ["risk", "recommended_action"],
  chronic_trajectory: ["trajectory", "next_review_in_days"],
  analyse_image: ["requires_in_person_review"],
  multilingual_summary: ["target_language_code"],
};

/**
 * Strict format guards for allowlisted output STRING fields. Booleans
 * and numbers on the allowlist are intrinsically safe; strings are not
 * — if the model drifts or is prompt-injected and stuffs narrative/PHI
 * into a "risk level" / "tier" / "language code" field, we MUST NOT
 * persist it verbatim. Per-field patterns below override the default.
 *
 * The default pattern accepts short lower-case categorical enums
 * ("low", "high", "monitor", "stable", "improving", etc); anything
 * longer or with unexpected characters is reduced to metadata-only.
 */
const DEFAULT_SAFE_ENUM_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

const SAFE_STRING_FIELD_PATTERNS: Record<string, RegExp> = {
  // ISO-8601 date or empty (the schema allows empty).
  followup_date_suggested: /^(\d{4}-\d{2}-\d{2})?$/,
  // Strict ISO-639-1 / -2 (2-3 lowercase letters) with optional ISO-3166
  // region. Anything broader admits short PHI-like words ("ravi") so we
  // keep the upper bound tight.
  target_language_code: /^[a-z]{2,3}(-[A-Z]{2})?$/,
};

/**
 * Hardcoded allowlist for `target_tier`. Tier names are system-controlled
 * product identifiers — they don't need to be free-form. A pattern broad
 * enough to accept "Pro_Annual" would also accept "JaneDoe", so we use
 * a strict membership check. New tiers must be added here explicitly.
 */
const KNOWN_PRODUCT_TIERS = new Set([
  "Free",
  "Basic",
  "Standard",
  "Plus",
  "Pro",
  "Premium",
  "Enterprise",
  "Plus_Annual",
  "Pro_Annual",
  "Premium_Annual",
  "Enterprise_Annual",
]);

function safeStringValue(key: string, value: string): unknown {
  if (key === "target_tier") {
    return KNOWN_PRODUCT_TIERS.has(value)
      ? value
      : { _redactedString: true, size: value.length };
  }
  const pattern = SAFE_STRING_FIELD_PATTERNS[key] ?? DEFAULT_SAFE_ENUM_PATTERN;
  if (pattern.test(value)) return value;
  // Failed format guard: persist metadata only, never the raw string.
  return { _redactedString: true, size: value.length };
}

function redactOutputForLog(functionKey: VcAiPromptKey, parsed: unknown): object {
  if (parsed === null || parsed === undefined || typeof parsed !== "object") {
    return { _redacted: true };
  }
  const p = parsed as Record<string, unknown>;
  const out: Record<string, unknown> = { _redacted: true };
  for (const k of SAFE_OUTPUT_KEYS[functionKey] ?? []) {
    if (!(k in p)) continue;
    const v = p[k];
    if (typeof v === "string") {
      out[k] = safeStringValue(k, v);
    } else {
      // Booleans, numbers, enums (which are strings but match patterns
      // above), and small primitive shapes are safe to keep verbatim.
      out[k] = v;
    }
  }
  for (const [k, v] of Object.entries(p)) {
    if (Array.isArray(v)) out[`${k}_count`] = v.length;
  }
  return out;
}

/**
 * Schema-error redaction: store only the failing field PATH and the
 * Zod issue CODE, never the offending value or the AI's raw output
 * (which the model may have wrapped around PHI from the input).
 */
function redactSchemaIssues(issues: ReadonlyArray<{ path: ReadonlyArray<string | number>; code: string }>) {
  return issues.slice(0, 8).map((i) => ({ path: i.path.join("."), code: i.code }));
}

/**
 * Internal: write one row to `vc_ai_logs`. Never throws — a logging
 * failure must not turn a successful AI call into a caller-visible
 * failure. Errors are surfaced to stderr instead.
 */
async function writeLog(row: typeof vcAiLogsTable.$inferInsert): Promise<void> {
  try {
    await db.insert(vcAiLogsTable).values(row);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[vcAiService] vc_ai_logs insert failed:", e);
  }
}

/**
 * Internal: classify an axios error into one of the discriminated
 * `reason` slots so callers can render different fallback copy.
 */
type VcAiFailureReason = Extract<VcAiResult<never>, { success: false }>["reason"];

function classifyAxiosError(e: unknown): { reason: VcAiFailureReason; message: string } {
  if (axios.isAxiosError(e)) {
    const ax = e as AxiosError;
    if (ax.code === "ECONNABORTED" || ax.code === "ETIMEDOUT") {
      return { reason: "timeout", message: ax.message };
    }
    if (ax.response) {
      return {
        reason: "http_error",
        message: `HTTP ${ax.response.status}: ${ax.message}`,
      };
    }
    return { reason: "unknown", message: ax.message };
  }
  return { reason: "unknown", message: e instanceof Error ? e.message : String(e) };
}

/**
 * Shared core every public function delegates to. Exported for the
 * test suite — production callers should never invoke it directly.
 */
export async function callAi<TPayload, TOut>(
  opts: CallAiOptions<TPayload, TOut>,
): Promise<VcAiResult<TOut>> {
  const startedAt = Date.now();
  const tier = opts.modelTier ?? "external";
  const model = opts.modelName ?? "gpt-4o-mini";

  // ── 1. Feature-flag gate ──────────────────────────────────────────
  // Master `vcAiEnabled` is the kill switch for every function.
  // Per-function toggles let admins disable an individual capability
  // without taking VC-AI down entirely. A null toggleKey means the
  // function is gated only by the master.
  const toggles = await getVcAiToggles(opts.ctx.orgId).catch(() => null);
  const masterOff = !toggles || !toggles.vcAiEnabled;
  const perFunctionOff = !!toggles && !!opts.toggleKey && !toggles[opts.toggleKey];
  if (masterOff || perFunctionOff) {
    // Master kill switch wins the error message — flipping the master
    // off should always read as a master-level event in the audit log,
    // even if the per-function toggle also happens to be off.
    const disabledReason = masterOff
      ? "vcAiEnabled is off"
      : `toggle ${opts.toggleKey} is off`;
    await writeLog({
      orgId: opts.ctx.orgId,
      branchId: opts.ctx.branchId ?? null,
      functionKey: opts.functionKey,
      modelTier: tier,
      modelName: model,
      appointmentId: opts.ctx.appointmentId ?? null,
      sessionId: opts.ctx.sessionId ?? null,
      patientId: opts.ctx.patientId ?? null,
      doctorId: opts.ctx.doctorId ?? null,
      invokedBy: opts.ctx.invokedBy ?? null,
      status: "disabled",
      success: false,
      endpointCalled: opts.endpoint,
      responsePreview: buildResponsePreview(disabledReason),
      errorMessage: disabledReason,
      latencyMs: Date.now() - startedAt,
      inputSnapshot: redactInputForLog(opts.payload),
    });
    return {
      success: false,
      data: null,
      reason: "disabled",
      message: disabledReason,
    };
  }

  // ── 2. HTTP call (timeout-bounded) ────────────────────────────────
  let raw: unknown;
  try {
    // The image-analysis function passes a pre-built FormData payload
    // (multipart per spec); axios infers the multipart boundary from
    // the body and sets the right Content-Type header automatically,
    // so we only force application/json for the JSON wrappers.
    const isFormData =
      typeof FormData !== "undefined" && opts.payload instanceof FormData;
    const resp = await axios.post(`${AI_SERVICE_URL}${opts.endpoint}`, opts.payload, {
      timeout: opts.timeoutMs ?? 8000,
      headers: isFormData ? undefined : { "Content-Type": "application/json" },
    });
    raw = resp.data;
  } catch (e) {
    const { reason, message } = classifyAxiosError(e);
    await writeLog({
      orgId: opts.ctx.orgId,
      branchId: opts.ctx.branchId ?? null,
      functionKey: opts.functionKey,
      modelTier: tier,
      modelName: model,
      appointmentId: opts.ctx.appointmentId ?? null,
      sessionId: opts.ctx.sessionId ?? null,
      patientId: opts.ctx.patientId ?? null,
      doctorId: opts.ctx.doctorId ?? null,
      invokedBy: opts.ctx.invokedBy ?? null,
      status: reason === "timeout" ? "rate_limited" : "error",
      success: false,
      endpointCalled: opts.endpoint,
      responsePreview: buildResponsePreview(message),
      errorMessage: message,
      latencyMs: Date.now() - startedAt,
      inputSnapshot: redactInputForLog(opts.payload),
    });
    return { success: false, data: null, reason, message };
  }

  // ── 3. Schema validation ─────────────────────────────────────────
  // A model that drifts off-format is treated as a failure (logged
  // with full validation errors) rather than poisoning the caller's
  // render path with malformed data.
  const parsed = opts.responseSchema.safeParse(raw);
  if (!parsed.success) {
    await writeLog({
      orgId: opts.ctx.orgId,
      branchId: opts.ctx.branchId ?? null,
      functionKey: opts.functionKey,
      modelTier: tier,
      modelName: model,
      appointmentId: opts.ctx.appointmentId ?? null,
      sessionId: opts.ctx.sessionId ?? null,
      patientId: opts.ctx.patientId ?? null,
      doctorId: opts.ctx.doctorId ?? null,
      invokedBy: opts.ctx.invokedBy ?? null,
      status: "error",
      success: false,
      endpointCalled: opts.endpoint,
      // Build the message from issue PATHS only — never include the
      // offending value, which often quotes back PHI from the AI's reply.
      errorMessage:
        "schema_error: " +
        parsed.error.issues
          .slice(0, 8)
          .map((i) => `${i.path.join(".") || "(root)"}=${i.code}`)
          .join("; ")
          .slice(0, 500),
      responsePreview: buildResponsePreview(
        "schema_error: " +
          parsed.error.issues
            .slice(0, 8)
            .map((i) => `${i.path.join(".") || "(root)"}=${i.code}`)
            .join("; "),
      ),
      latencyMs: Date.now() - startedAt,
      inputSnapshot: redactInputForLog(opts.payload),
      outputSnapshot: { _redacted: true, schemaIssues: redactSchemaIssues(parsed.error.issues) },
    });
    return {
      success: false,
      data: null,
      reason: "schema_error",
      message: "schema mismatch",
    };
  }

  // ── 4. Success path ──────────────────────────────────────────────
  const latencyMs = Date.now() - startedAt;
  const successOutputSnapshot = redactOutputForLog(opts.functionKey, parsed.data);
  await writeLog({
    orgId: opts.ctx.orgId,
    branchId: opts.ctx.branchId ?? null,
    functionKey: opts.functionKey,
    modelTier: tier,
    modelName: model,
    appointmentId: opts.ctx.appointmentId ?? null,
    sessionId: opts.ctx.sessionId ?? null,
    patientId: opts.ctx.patientId ?? null,
    doctorId: opts.ctx.doctorId ?? null,
    invokedBy: opts.ctx.invokedBy ?? null,
    status: "ok",
    success: true,
    endpointCalled: opts.endpoint,
    // Preview is derived from the already-redacted snapshot, never
    // from the raw model output. ≤500 chars to fit the column hint.
    responsePreview: buildResponsePreview(successOutputSnapshot),
    latencyMs,
    inputSnapshot: redactInputForLog(opts.payload),
    outputSnapshot: successOutputSnapshot,
  });

  return { success: true, data: parsed.data, modelUsed: model, latencyMs };
}

// ────────────────────────────────────────────────────────────────────
// Zod response schemas (one per function). Kept here rather than
// alongside their function so the schemas themselves can be exported
// to the frontend (when we add a typed client later).
// ────────────────────────────────────────────────────────────────────

export const triageRiskSchema = z.object({
  risk_level: z.enum(["low", "medium", "high", "redirect_in_person"]),
  rationale: z.string(),
  red_flags: z.array(z.string()),
  recommended_consult_minutes: z.number().int().min(5).max(60),
  escalate_to_in_person: z.boolean(),
});
export type TriageRiskOutput = z.infer<typeof triageRiskSchema>;

export const patientContextBriefSchema = z.object({
  one_line_summary: z.string(),
  key_history_bullets: z.array(z.string()),
  active_meds_summary: z.string(),
  allergies_summary: z.string(),
});
export type PatientContextBriefOutput = z.infer<typeof patientContextBriefSchema>;

export const transcribeAudioSchema = z.object({
  text: z.string(),
  confidence: z.number().min(0).max(1),
  duration_seconds: z.number().min(0),
});
export type TranscribeAudioOutput = z.infer<typeof transcribeAudioSchema>;

export const soapNotesSchema = z.object({
  subjective: z.string(),
  objective: z.string(),
  assessment: z.string(),
  plan: z.string(),
  diagnosis_codes: z.array(z.string()),
  medications_mentioned: z.array(z.string()),
  prescriptions: z.array(z.unknown()).default([]),
  investigations: z.array(z.unknown()).default([]),
  follow_up_date: z.string().default(""),
  follow_up_notes: z.string().default(""),
});
export type SoapNotesOutput = z.infer<typeof soapNotesSchema>;

export const drugInteractionSchema = z.object({
  interactions: z.array(
    z.object({
      severity: z.enum(["minor", "moderate", "major", "contraindicated"]),
      drugs: z.array(z.string()),
      description: z.string(),
      recommendation: z.string(),
    }),
  ),
  overall_safe: z.boolean(),
  summary: z.string(),
});
export type DrugInteractionOutput = z.infer<typeof drugInteractionSchema>;

export const icd10SuggestSchema = z.object({
  primary: z.object({ code: z.string(), description: z.string(), confidence: z.number().min(0).max(1) }),
  secondary: z.array(
    z.object({ code: z.string(), description: z.string(), confidence: z.number().min(0).max(1) }),
  ),
  needs_doctor_review: z.boolean(),
});
export type Icd10SuggestOutput = z.infer<typeof icd10SuggestSchema>;

export const prescriptionComplianceSchema = z.object({
  issues: z.array(
    z.object({
      item_index: z.number().int(),
      severity: z.enum(["info", "warn", "block"]),
      rule: z.string(),
      message: z.string(),
    }),
  ),
  block_dispense: z.boolean(),
  summary: z.string(),
});
export type PrescriptionComplianceOutput = z.infer<typeof prescriptionComplianceSchema>;

export const differentialDiagnosisSchema = z.object({
  differentials: z.array(
    z.object({
      name: z.string(),
      likelihood: z.enum(["low", "med", "high"]),
      rationale: z.string(),
      next_test: z.string(),
    }),
  ),
  recommended_next_step: z.string(),
});
export type DifferentialDiagnosisOutput = z.infer<typeof differentialDiagnosisSchema>;

export const patientSummarySchema = z.object({
  greeting: z.string(),
  what_we_discussed: z.string(),
  your_plan_bullets: z.array(z.string()),
  when_to_seek_help: z.array(z.string()),
  closing: z.string(),
});
export type PatientSummaryOutput = z.infer<typeof patientSummarySchema>;

export const followupLetterSchema = z.object({
  subject: z.string(),
  body_html: z.string(),
  followup_date_suggested: z.string(),
});
export type FollowupLetterOutput = z.infer<typeof followupLetterSchema>;

export const noShowPredictSchema = z.object({
  no_show_probability: z.number().min(0).max(1),
  top_factors: z.array(z.string()),
  recommended_action: z.enum(["none", "send_extra_reminder", "call_to_confirm", "overbook_slot"]),
});
export type NoShowPredictOutput = z.infer<typeof noShowPredictSchema>;

export const subscriptionUpsellSchema = z.object({
  should_upsell: z.boolean(),
  target_tier: z.string(),
  patient_message: z.string(),
  internal_notes: z.string(),
});
export type SubscriptionUpsellOutput = z.infer<typeof subscriptionUpsellSchema>;

export const slotOptimiserSchema = z.object({
  suggestions: z.array(
    z.object({
      day: z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]),
      change: z.string(),
      reason: z.string(),
    }),
  ),
  expected_load_change_pct: z.number().int().min(-100).max(100),
  summary: z.string(),
});
export type SlotOptimiserOutput = z.infer<typeof slotOptimiserSchema>;

export const corporateUtilisationSchema = z.object({
  risk: z.enum(["low", "medium", "high"]),
  top_factors: z.array(z.string()),
  recommended_action: z.enum(["monitor", "renewal_outreach", "expansion_pitch", "downgrade_warning"]),
  summary: z.string(),
});
export type CorporateUtilisationOutput = z.infer<typeof corporateUtilisationSchema>;

export const chronicTrajectorySchema = z.object({
  trajectory: z.enum(["improving", "stable", "worsening"]),
  key_changes: z.array(z.string()),
  recommended_action: z.string(),
  next_review_in_days: z.number().int().min(7).max(180),
});
export type ChronicTrajectoryOutput = z.infer<typeof chronicTrajectorySchema>;

export const analyseImageSchema = z.object({
  description: z.string(),
  notable_findings: z.array(z.string()),
  requires_in_person_review: z.boolean(),
  safety_disclaimer: z.string(),
});
export type AnalyseImageOutput = z.infer<typeof analyseImageSchema>;

export const multilingualSummarySchema = z.object({
  target_language_code: z.string(),
  translated_greeting: z.string(),
  translated_body: z.string(),
  translated_closing: z.string(),
});
export type MultilingualSummaryOutput = z.infer<typeof multilingualSummarySchema>;

// ────────────────────────────────────────────────────────────────────
// Public API — the 16 functions. Each is a thin typed wrapper over
// `callAi`. Inputs are deliberately `unknown`/structural — the caller
// owns the shape, the Python service owns the prompting, and only the
// RESPONSE shape is contractually fixed (via the Zod schemas above).
// ────────────────────────────────────────────────────────────────────

export interface SmartTriageInput {
  patientHistorySummary?: string;
  vitals?: Record<string, unknown>;
  chiefComplaint: string;
  age?: number;
  sex?: string;
}
/** Function 1 — pre-consult triage risk classification. */
export async function analyseTriageRisk(input: SmartTriageInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/triage-risk",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.smart_triage },
    toggleKey: "vcAiSmartTriage",
    functionKey: "smart_triage",
    responseSchema: triageRiskSchema,
    ctx,
  });
}

export interface PatientContextBriefInput {
  recentHistorySummary: string;
  activeMedications: string[];
  allergies: string[];
  lastVisitNotes?: string;
}
/** Function 2 — 4-6 line context brief for the doctor. */
export async function generatePatientContextBrief(input: PatientContextBriefInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/patient-context-brief",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.patient_context_brief },
    toggleKey: "vcAiClinicalSummary",
    functionKey: "patient_context_brief",
    responseSchema: patientContextBriefSchema,
    ctx,
  });
}

export interface TranscribeAudioInput {
  /** WAV bytes (16 kHz mono 16-bit PCM expected by MedASR). */
  audio: Buffer;
  /** ISO-639-1 language tag — defaults to "en". */
  language?: string;
  /** Filename hint forwarded to the multipart part. */
  filename?: string;
}
/** Function 3a — speech-to-text for the stitched session WAV (Task #982).
 *  Routes to the MedASR `/medasr/transcribe` endpoint via multipart.
 *  Uses the longer 60s timeout because the audio file can be many
 *  minutes long and the upstream model is the slowest call here. */
export async function transcribeConsultationAudio(
  input: TranscribeAudioInput,
  ctx: VcAiCallContext,
) {
  const fd = new FormData();
  // Node 18+ ships native Blob/FormData; Buffer is a Uint8Array so the
  // Blob constructor accepts it directly.
  const blob = new Blob([new Uint8Array(input.audio)], { type: "audio/wav" });
  fd.append("audio", blob, input.filename ?? "session.wav");
  fd.append("language", input.language ?? "en");
  return callAi({
    endpoint: "/medasr/transcribe",
    payload: fd,
    toggleKey: "vcAiSessionTranscription",
    functionKey: "session_transcription",
    responseSchema: transcribeAudioSchema,
    timeoutMs: 60_000,
    ctx,
  });
}

export interface SoapNotesInput {
  transcript: string;
  patientContext?: string;
  /** Pre-consult triage summary (chief complaint, red flags, …)
   *  passed straight through to the SOAP author so the model can
   *  reconcile what triage flagged before the visit with what the
   *  doctor actually heard. Optional — older callers can omit it. */
  triageSummary?: string;
}
/** Function 3 — SOAP notes from a consultation transcript.
 *  Routes to the existing /medasr/summarize-consultation endpoint.
 *  Uses the longer 60s timeout because LLM-based summarisation of a
 *  full transcript is the slowest call in the suite. */
export async function generateSoapNotes(input: SoapNotesInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/medasr/summarize-consultation",
    payload: {
      transcript: input.transcript,
      patient_context: input.patientContext ?? null,
      triage_summary: input.triageSummary ?? null,
    },
    toggleKey: "vcAiClinicalSummary",
    functionKey: "soap_notes",
    responseSchema: soapNotesSchema,
    timeoutMs: 60_000,
    ctx,
  });
}

export interface DrugInteractionInput {
  currentMedications: { name: string; dose?: string }[];
  proposedPrescriptions: { name: string; dose?: string }[];
  patientAllergies?: string[];
}
/** Function 4 — drug-drug interaction + contraindication check. */
export async function checkDrugInteractions(input: DrugInteractionInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/drug-interactions",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.drug_interaction },
    toggleKey: "vcAiDrugInteraction",
    functionKey: "drug_interaction",
    responseSchema: drugInteractionSchema,
    ctx,
  });
}

export interface Icd10SuggestInput {
  soapSummary: string;
  doctorImpression?: string;
}
/** Function 5 — ICD-10 code suggestion. */
export async function suggestIcd10Code(input: Icd10SuggestInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/icd10-suggest",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.icd10_suggest },
    toggleKey: "vcAiDiagnosisSuggest",
    functionKey: "icd10_suggest",
    responseSchema: icd10SuggestSchema,
    ctx,
  });
}

export interface PrescriptionComplianceInput {
  prescriptions: { name: string; dose?: string; frequency?: string; duration?: string; route?: string }[];
  patientAge?: number;
  patientSex?: string;
}
/** Function 6 — prescription audit (missing fields, narcotic conflicts, …). */
export async function checkPrescriptionCompliance(input: PrescriptionComplianceInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/prescription-compliance",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.prescription_compliance },
    toggleKey: "vcAiPrescriptionSuggest",
    functionKey: "prescription_compliance",
    responseSchema: prescriptionComplianceSchema,
    ctx,
  });
}

export interface DifferentialDiagnosisInput {
  soapSummary: string;
  vitals?: Record<string, unknown>;
  doctorImpression?: string;
}
/** Function 7 — top 3-5 differential diagnoses. */
export async function generateDifferentialDiagnosis(input: DifferentialDiagnosisInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/differentials",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.differential_diagnosis },
    toggleKey: "vcAiDiagnosisSuggest",
    functionKey: "differential_diagnosis",
    responseSchema: differentialDiagnosisSchema,
    ctx,
  });
}

export interface PatientSummaryInput {
  consultationSummary: string;
  prescriptions: { name: string; instructions?: string }[];
  followUpPlan?: string;
  patientName?: string;
}
/** Function 8 — patient-facing visit summary. */
export async function generatePatientSummary(input: PatientSummaryInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/patient-summary",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.patient_summary },
    toggleKey: "vcAiPatientSummaryEmail",
    functionKey: "patient_summary",
    responseSchema: patientSummarySchema,
    ctx,
  });
}

export interface FollowupLetterInput {
  diagnosis: string;
  visitSummary: string;
  doctorName: string;
  patientFirstName?: string;
}
/** Function 9 — short follow-up email body. */
export async function generateFollowUpLetter(input: FollowupLetterInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/followup-letter",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.followup_letter },
    toggleKey: "vcAiFollowupPlanner",
    functionKey: "followup_letter",
    responseSchema: followupLetterSchema,
    ctx,
  });
}

export interface NoShowPredictInput {
  patientStats: { totalAppointments: number; noShows: number; lateCancels: number; daysSinceLast?: number };
  appointmentMeta: { dayOfWeek: number; hour: number; daysAhead: number; bookingChannel?: string };
}
/** Function 10 — no-show probability for an upcoming appointment. */
export async function predictNoShow(input: NoShowPredictInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/no-show-predict",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.no_show_predict },
    toggleKey: "vcAiNoShowPredictor",
    functionKey: "no_show_predict",
    responseSchema: noShowPredictSchema,
    modelTier: "local_ml",
    ctx,
  });
}

export interface SubscriptionUpsellInput {
  patientName?: string;
  currentTier: string;
  consultationsLast90Days: number;
  averageMonthlySpend?: number;
}
/** Function 11 — should-we-upsell + talking points. Master toggle only. */
export async function suggestSubscriptionUpsell(input: SubscriptionUpsellInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/upsell-message",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.subscription_upsell },
    toggleKey: null,
    functionKey: "subscription_upsell",
    responseSchema: subscriptionUpsellSchema,
    ctx,
  });
}

export interface SlotOptimiserInput {
  doctorId: number;
  last30dStats: { totalSessions: number; avgDurationMin: number; noShowRate: number; avgFeedback?: number };
  currentSchedule: { day: string; slots: number }[];
}
/** Function 12 — schedule tweak suggestions for the upcoming week. Master toggle only. */
export async function optimiseSlotSchedule(input: SlotOptimiserInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/slot-optimiser",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.slot_optimiser },
    toggleKey: null,
    functionKey: "slot_optimiser",
    responseSchema: slotOptimiserSchema,
    ctx,
  });
}

export interface CorporateUtilisationInput {
  planName: string;
  contractedSeats: number;
  activeUsers30d: number;
  avgConsultsPerUser30d: number;
  contractMonthsRemaining: number;
}
/** Function 13 — corporate plan churn / overuse risk. Master toggle only. */
export async function flagCorporateUtilisationRisk(input: CorporateUtilisationInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/corporate-utilisation",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.corporate_utilisation },
    toggleKey: null,
    functionKey: "corporate_utilisation",
    responseSchema: corporateUtilisationSchema,
    ctx,
  });
}

export interface ChronicTrajectoryInput {
  conditionName: string;
  patientId?: number;
  visitTimeline: { date: string; vitals?: Record<string, unknown>; note?: string }[];
}
/** Function 14 — chronic-disease trajectory + monitoring action. Master toggle only. */
export async function analyseChronicDiseaseTrajectory(input: ChronicTrajectoryInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/chronic-trajectory",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.chronic_trajectory },
    toggleKey: null,
    functionKey: "chronic_trajectory",
    responseSchema: chronicTrajectorySchema,
    ctx,
  });
}

export interface AnalyseImageInput {
  /** Base64-encoded image bytes (PNG / JPG). The api-server decodes
   *  this, wraps it in a multipart/form-data body, and POSTs to the
   *  Python `/ai/analyse-image` endpoint. The wire format is multipart
   *  per spec; the base64 input here is purely a convenience for HTTP
   *  callers that don't want to assemble multipart on their side. */
  imageBase64: string;
  /** Optional MIME type for the file part. Defaults to image/png. */
  imageMime?: string;
  /** Optional original filename (also forwarded as the multipart name). */
  imageFilename?: string;
  bodyRegion?: string;
}
/** Function 15 — describe an uploaded image (NOT diagnose). 30s timeout.
 *  Uses native FormData (Node ≥ 18) so axios sets the multipart
 *  Content-Type with its own boundary. The base64 string is decoded
 *  to a Buffer before being wrapped in a Blob — never sent to the
 *  Python side as JSON. */
export async function analyseUploadedMedicalImage(input: AnalyseImageInput, ctx: VcAiCallContext) {
  const buf = Buffer.from(input.imageBase64, "base64");
  const mime = input.imageMime ?? "image/png";
  const filename = input.imageFilename ?? "upload.png";
  const form = new FormData();
  // Wrap the Buffer in a Blob so undici/axios serialise it as the
  // file part. Using Buffer directly works in some axios versions
  // but Blob is the documented contract for native FormData.
  form.append("image", new Blob([new Uint8Array(buf)], { type: mime }), filename);
  form.append("body_region", input.bodyRegion ?? "");
  form.append("system_prompt", VC_AI_PROMPTS.analyse_image);
  return callAi({
    endpoint: "/ai/analyse-image",
    payload: form,
    toggleKey: "vcAiEligibilityExtract",
    functionKey: "analyse_image",
    responseSchema: analyseImageSchema,
    timeoutMs: 30_000,
    modelTier: "local_vision",
    ctx,
  });
}

export interface MultilingualSummaryInput {
  englishSummary: { greeting: string; body: string; closing: string };
  /** ISO-639-1 (en, hi, ta, te, bn, …) */
  targetLanguage: string;
}
/** Function 16 — translate a patient summary into the target language. */
export async function generateMultilingualPatientSummary(input: MultilingualSummaryInput, ctx: VcAiCallContext) {
  return callAi({
    endpoint: "/ai/multilingual-summary",
    payload: { ...input, system_prompt: VC_AI_PROMPTS.multilingual_summary },
    toggleKey: "vcAiTranslation",
    functionKey: "multilingual_summary",
    responseSchema: multilingualSummarySchema,
    ctx,
  });
}

/**
 * Bag namespace export so callers can do `vcAiService.analyseTriageRisk(...)`
 * if they prefer that over the named-import style. Both work.
 */
export const vcAiService = {
  analyseTriageRisk,
  generatePatientContextBrief,
  generateSoapNotes,
  checkDrugInteractions,
  suggestIcd10Code,
  checkPrescriptionCompliance,
  generateDifferentialDiagnosis,
  generatePatientSummary,
  generateFollowUpLetter,
  predictNoShow,
  suggestSubscriptionUpsell,
  optimiseSlotSchedule,
  flagCorporateUtilisationRisk,
  analyseChronicDiseaseTrajectory,
  analyseUploadedMedicalImage,
  generateMultilingualPatientSummary,
};
