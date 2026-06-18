import { pool } from "@workspace/db";
import {
  ensureAiModelTables,
  resolveModelForTask,
  type ResolvedModel,
} from "./ai-model-settings";

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";
const ML_SERVICE_URL = process.env.ML_SERVICE_URL || "http://localhost:8001";
const VISION_SERVICE_URL = process.env.VISION_SERVICE_URL || "http://localhost:8002";

const DEFAULT_TIMEOUT_MS = 15000;

interface AiCallOptions {
  module: string;
  task: string;
  patient_context?: Record<string, any>;
  clinical_context?: Record<string, any>;
  custom_prompt?: string;
  patient_id?: number;
  entity_type?: string;
  entity_id?: number;
  user_id?: number;
  org_id?: number;
  branch_id?: number;
  preferred_language?: string;
  timeout_ms?: number;
}

interface AiResponse {
  result: any;
  interaction_log_id?: number;
  latency_ms: number;
  service: string;
  status: "success" | "error" | "timeout" | "unavailable";
  error?: string;
}

interface MlPredictOptions {
  model: string;
  features: Record<string, any>;
  org_id?: number;
  branch_id?: number;
  patient_id?: number;
  timeout_ms?: number;
}

interface VisionAnalyzeOptions {
  endpoint: string;
  image_data?: string;
  image_url?: string;
  metadata?: Record<string, any>;
  org_id?: number;
  branch_id?: number;
  patient_id?: number;
  timeout_ms?: number;
}

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
    return resp;
  } finally {
    clearTimeout(timer);
  }
}

async function logInteraction(opts: {
  org_id?: number;
  branch_id?: number;
  module: string;
  task: string;
  entity_type?: string;
  entity_id?: number;
  patient_id?: number;
  user_id?: number;
  context_summary?: string;
  latency_ms: number;
  model_version?: string;
  suggestion_shown?: boolean;
  accepted_by_user?: boolean | null;
  safety_filter_triggered?: boolean;
  service: string;
  status: string;
  error_message?: string;
}): Promise<number | null> {
  try {
    // Tenant tagging is mandatory — silently dropping the log beats writing
    // it under the legacy tenant-1 fallback (which would expose it cross-org).
    if (typeof opts.org_id !== "number" || typeof opts.branch_id !== "number") {
      console.warn("[aiHub] logInteraction skipped: missing org_id/branch_id", {
        module: opts.module, task: opts.task,
      });
      return null;
    }
    const { rows } = await pool.query(`
      INSERT INTO ai_interaction_log (
        org_id, branch_id, module, task, entity_type, entity_id,
        patient_id, user_id, context_summary, latency_ms,
        model_version, suggestion_shown, accepted_by_user,
        safety_filter_triggered, service, status, error_message
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      RETURNING id
    `, [
      opts.org_id, opts.branch_id, opts.module, opts.task,
      opts.entity_type || null, opts.entity_id || null,
      opts.patient_id || null, opts.user_id || null,
      opts.context_summary || null, opts.latency_ms,
      opts.model_version || null, opts.suggestion_shown ?? true,
      opts.accepted_by_user ?? null, opts.safety_filter_triggered ?? false,
      opts.service, opts.status, opts.error_message || null
    ]);
    return rows[0]?.id || null;
  } catch (e) {
    console.error("[aiHub] Failed to log interaction:", e);
    return null;
  }
}

export async function updateInteractionAcceptance(
  logId: number, accepted: boolean, editMade?: boolean,
  orgId?: number, branchId?: number, userId?: number
): Promise<void> {
  try {
    const conditions = ["id = $3"];
    const params: any[] = [accepted, editMade ?? false, logId];
    if (orgId) {
      params.push(orgId);
      conditions.push(`org_id = $${params.length}`);
    }
    if (branchId) {
      params.push(branchId);
      conditions.push(`branch_id = $${params.length}`);
    }
    await pool.query(
      `UPDATE ai_interaction_log SET accepted_by_user = $1, edit_made = $2 WHERE ${conditions.join(" AND ")}`,
      params
    );
  } catch (e) {
    console.error("[aiHub] Failed to update acceptance:", e);
  }
}

/**
 * Resolve the configured provider+model for a task, returning a routing payload
 * the Python AI service understands. Best-effort: any failure (missing tenant
 * context, unknown task, DB hiccup) yields `null` so the AI service falls back
 * to its built-in default model. Cloud creds live in the AI service's env; only
 * the local provider's endpoint/key are forwarded.
 */
async function resolveRouting(
  task: string,
  orgId?: number,
  branchId?: number,
): Promise<{ payload: Record<string, unknown>; resolved: ResolvedModel } | null> {
  if (typeof orgId !== "number") return null;
  try {
    await ensureAiModelTables();
    const resolved = await resolveModelForTask(orgId, branchId ?? null, task);
    return {
      resolved,
      payload: {
        provider: resolved.providerId,
        model: resolved.modelId,
        ...(resolved.isLocal
          ? { base_url: resolved.baseUrl, api_key: resolved.apiKey }
          : {}),
      },
    };
  } catch (e) {
    console.warn("[aiHub] routing resolution failed; using AI service default:", (e as Error).message);
    return null;
  }
}

export async function queryMedGemma(opts: AiCallOptions): Promise<AiResponse> {
  const startTime = Date.now();
  const timeout = opts.timeout_ms || DEFAULT_TIMEOUT_MS;
  try {
    const routing = await resolveRouting(opts.task, opts.org_id, opts.branch_id);
    const resp = await fetchWithTimeout(`${AI_SERVICE_URL}/ai/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        module: opts.module,
        task: opts.task,
        patient_context: opts.patient_context,
        clinical_context: opts.clinical_context,
        custom_prompt: opts.custom_prompt,
        patient_id: opts.patient_id,
        entity_type: opts.entity_type,
        entity_id: opts.entity_id,
        user_id: opts.user_id,
        preferred_language: opts.preferred_language || "en",
        ...(routing?.payload ?? {}),
      }),
    }, timeout);

    const latency = Date.now() - startTime;

    if (resp.ok) {
      const data = await resp.json() as any;
      const logId = await logInteraction({
        ...opts, latency_ms: latency, service: "medgemma",
        status: "success", model_version: data.model_version || "medgemma",
      });
      return { result: data.result, interaction_log_id: logId ?? data.interaction_log_id, latency_ms: latency, service: "medgemma", status: "success" };
    }

    const latencyErr = Date.now() - startTime;
    await logInteraction({ ...opts, latency_ms: latencyErr, service: "medgemma", status: "error", error_message: `HTTP ${resp.status}` });
    return { result: null, latency_ms: latencyErr, service: "medgemma", status: "error", error: `AI service returned ${resp.status}` };
  } catch (e: any) {
    const latency = Date.now() - startTime;
    const status = e.name === "AbortError" ? "timeout" : "unavailable";
    await logInteraction({ ...opts, latency_ms: latency, service: "medgemma", status, error_message: e.message });
    return { result: null, latency_ms: latency, service: "medgemma", status, error: e.message };
  }
}

export interface AnalyzeImagesOptions {
  /** Routable AI task — picks the vision model. Defaults to symptom_photo_diagnosis. */
  task?: string;
  /** Images as data URLs or http(s) URLs. */
  images: Array<{ url?: string; data?: string; mime_type?: string }>;
  /** Free-text instruction for the model (what to look for). */
  prompt?: string;
  /** Optional structured clinical context merged into the prompt. */
  clinical_context?: Record<string, any>;
  patient_context?: Record<string, any>;
  module?: string;
  patient_id?: number;
  entity_type?: string;
  entity_id?: number;
  user_id?: number;
  org_id?: number;
  branch_id?: number;
  preferred_language?: string;
  timeout_ms?: number;
}

/**
 * Multimodal analysis of one or more images. Resolves the configured
 * vision-capable provider/model for the task and posts to the AI service's
 * `/ai/multimodal` endpoint. Returns the same `AiResponse` envelope as the
 * text path so callers and the interaction log stay uniform.
 */
export async function analyzeImages(opts: AnalyzeImagesOptions): Promise<AiResponse & { resolved?: ResolvedModel }> {
  const startTime = Date.now();
  const timeout = opts.timeout_ms || 30000;
  const task = opts.task || "symptom_photo_diagnosis";
  const module = opts.module || "vision";
  try {
    const routing = await resolveRouting(task, opts.org_id, opts.branch_id);
    const resp = await fetchWithTimeout(`${AI_SERVICE_URL}/ai/multimodal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        task,
        module,
        images: opts.images,
        prompt: opts.prompt,
        clinical_context: opts.clinical_context,
        patient_context: opts.patient_context,
        preferred_language: opts.preferred_language || "en",
        ...(routing?.payload ?? {}),
      }),
    }, timeout);

    const latency = Date.now() - startTime;
    if (resp.ok) {
      const data = await resp.json() as any;
      const logId = await logInteraction({
        org_id: opts.org_id, branch_id: opts.branch_id, module, task,
        entity_type: opts.entity_type, entity_id: opts.entity_id,
        patient_id: opts.patient_id, user_id: opts.user_id,
        latency_ms: latency, service: "multimodal", status: "success",
        model_version: data.model || routing?.resolved.modelId,
      });
      return {
        result: data.result, interaction_log_id: logId ?? data.interaction_log_id,
        latency_ms: latency, service: "multimodal", status: "success",
        resolved: routing?.resolved,
      };
    }

    const latencyErr = Date.now() - startTime;
    await logInteraction({
      org_id: opts.org_id, branch_id: opts.branch_id, module, task,
      patient_id: opts.patient_id, user_id: opts.user_id,
      latency_ms: latencyErr, service: "multimodal", status: "error",
      error_message: `HTTP ${resp.status}`,
    });
    return { result: null, latency_ms: latencyErr, service: "multimodal", status: "error", error: `AI service returned ${resp.status}`, resolved: routing?.resolved };
  } catch (e: any) {
    const latency = Date.now() - startTime;
    const status = e.name === "AbortError" ? "timeout" : "unavailable";
    await logInteraction({
      org_id: opts.org_id, branch_id: opts.branch_id, module, task,
      patient_id: opts.patient_id, user_id: opts.user_id,
      latency_ms: latency, service: "multimodal", status, error_message: e.message,
    });
    return { result: null, latency_ms: latency, service: "multimodal", status, error: e.message };
  }
}

export async function predictML(opts: MlPredictOptions): Promise<AiResponse> {
  const startTime = Date.now();
  const timeout = opts.timeout_ms || DEFAULT_TIMEOUT_MS;
  try {
    const resp = await fetchWithTimeout(`${ML_SERVICE_URL}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: opts.model, features: opts.features }),
    }, timeout);

    const latency = Date.now() - startTime;
    if (resp.ok) {
      const data = await resp.json();
      const logId = await logInteraction({
        org_id: opts.org_id, branch_id: opts.branch_id, module: "ml",
        task: opts.model, patient_id: opts.patient_id,
        latency_ms: latency, service: "ml", status: "success",
        model_version: opts.model,
      });
      return { result: data, interaction_log_id: logId ?? undefined, latency_ms: latency, service: "ml", status: "success" };
    }

    const latencyErr = Date.now() - startTime;
    await logInteraction({
      org_id: opts.org_id, branch_id: opts.branch_id, module: "ml",
      task: opts.model, patient_id: opts.patient_id,
      latency_ms: latencyErr, service: "ml", status: "error",
      error_message: `HTTP ${resp.status}`,
    });
    return { result: null, latency_ms: latencyErr, service: "ml", status: "error", error: `ML service returned ${resp.status}` };
  } catch (e: any) {
    const latency = Date.now() - startTime;
    const status = e.name === "AbortError" ? "timeout" : "unavailable";
    await logInteraction({
      org_id: opts.org_id, branch_id: opts.branch_id, module: "ml",
      task: opts.model, patient_id: opts.patient_id,
      latency_ms: latency, service: "ml", status,
      error_message: e.message,
    });
    return { result: null, latency_ms: latency, service: "ml", status, error: e.message };
  }
}

export async function analyzeVision(opts: VisionAnalyzeOptions): Promise<AiResponse> {
  const startTime = Date.now();
  const timeout = opts.timeout_ms || DEFAULT_TIMEOUT_MS;
  try {
    const resp = await fetchWithTimeout(`${VISION_SERVICE_URL}${opts.endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image_data: opts.image_data,
        image_url: opts.image_url,
        metadata: opts.metadata,
      }),
    }, timeout);

    const latency = Date.now() - startTime;
    if (resp.ok) {
      const data = await resp.json();
      const logId = await logInteraction({
        org_id: opts.org_id, branch_id: opts.branch_id, module: "vision",
        task: opts.endpoint, patient_id: opts.patient_id,
        latency_ms: latency, service: "vision", status: "success",
      });
      return { result: data, interaction_log_id: logId ?? undefined, latency_ms: latency, service: "vision", status: "success" };
    }

    const latencyErr = Date.now() - startTime;
    await logInteraction({
      org_id: opts.org_id, branch_id: opts.branch_id, module: "vision",
      task: opts.endpoint, patient_id: opts.patient_id,
      latency_ms: latencyErr, service: "vision", status: "error",
      error_message: `HTTP ${resp.status}`,
    });
    return { result: null, latency_ms: latencyErr, service: "vision", status: "error", error: `Vision service returned ${resp.status}` };
  } catch (e: any) {
    const latency = Date.now() - startTime;
    const status = e.name === "AbortError" ? "timeout" : "unavailable";
    await logInteraction({
      org_id: opts.org_id, branch_id: opts.branch_id, module: "vision",
      task: opts.endpoint, patient_id: opts.patient_id,
      latency_ms: latency, service: "vision", status,
      error_message: e.message,
    });
    return { result: null, latency_ms: latency, service: "vision", status, error: e.message };
  }
}

export async function checkAllServicesHealth(): Promise<{
  overall: "healthy" | "degraded" | "unhealthy";
  services: Record<string, { status: string; latency_ms: number; details?: any }>;
}> {
  const results: Record<string, { status: string; latency_ms: number; details?: any }> = {};

  const checks = [
    { name: "medgemma", url: `${AI_SERVICE_URL}/health` },
    { name: "ml", url: `${ML_SERVICE_URL}/health` },
    { name: "vision", url: `${VISION_SERVICE_URL}/health` },
  ];

  await Promise.all(checks.map(async (svc) => {
    const start = Date.now();
    try {
      const resp = await fetchWithTimeout(svc.url, { method: "GET" }, 5000);
      const latency = Date.now() - start;
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}));
        results[svc.name] = { status: "healthy", latency_ms: latency, details: data };
      } else {
        results[svc.name] = { status: "unhealthy", latency_ms: latency, details: { httpStatus: resp.status } };
      }
    } catch (e: any) {
      results[svc.name] = { status: "unavailable", latency_ms: Date.now() - start, details: { error: e.message } };
    }
  }));

  const statuses = Object.values(results).map(r => r.status);
  const healthyCount = statuses.filter(s => s === "healthy").length;
  let overall: "healthy" | "degraded" | "unhealthy" = "unhealthy";
  if (healthyCount === statuses.length) overall = "healthy";
  else if (healthyCount > 0) overall = "degraded";

  return { overall, services: results };
}

export function getPatientContext(patient: any): Record<string, any> {
  const age = patient.date_of_birth
    ? Math.floor((Date.now() - new Date(patient.date_of_birth).getTime()) / 31557600000)
    : null;
  return {
    age: age || "Unknown",
    gender: patient.gender || "",
    chronic_conditions: patient.chronic_conditions || [],
    known_allergies: patient.known_allergies || [],
  };
}

export function calculateMEWS(vitals: any): { score: number; level: string; alert: boolean } {
  let score = 0;

  const hr = parseFloat(vitals.pulse || vitals.heart_rate || 0);
  if (hr) {
    if (hr < 40) score += 2;
    else if (hr <= 50) score += 1;
    else if (hr <= 100) score += 0;
    else if (hr <= 110) score += 1;
    else if (hr <= 129) score += 2;
    else score += 3;
  }

  const sbp = parseFloat(vitals.systolic_bp || vitals.blood_pressure_systolic || 0);
  if (sbp) {
    if (sbp < 70) score += 3;
    else if (sbp <= 80) score += 2;
    else if (sbp <= 100) score += 1;
    else if (sbp <= 199) score += 0;
    else score += 2;
  }

  const rr = parseFloat(vitals.respiratory_rate || 0);
  if (rr) {
    if (rr < 9) score += 2;
    else if (rr <= 14) score += 0;
    else if (rr <= 20) score += 1;
    else if (rr <= 29) score += 2;
    else score += 3;
  }

  const temp = parseFloat(vitals.temperature || 0);
  if (temp) {
    if (temp < 35) score += 2;
    else if (temp <= 38.4) score += 0;
    else score += 2;
  }

  const avpu = (vitals.consciousness || vitals.avpu || "A").toUpperCase();
  if (avpu === "V") score += 1;
  else if (avpu === "P") score += 2;
  else if (avpu === "U") score += 3;

  let level = "low";
  if (score >= 7) level = "critical";
  else if (score >= 5) level = "high";
  else if (score >= 3) level = "medium";

  return { score, level, alert: score >= 5 };
}

export const aiHub = {
  queryMedGemma,
  analyzeImages,
  predictML,
  analyzeVision,
  checkAllServicesHealth,
  updateInteractionAcceptance,
  getPatientContext,
  calculateMEWS,
  logInteraction,
};

export default aiHub;
