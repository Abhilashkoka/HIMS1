/**
 * Physio AI client (Phase 10).
 *
 * Mirrors the pattern used by `services/inventory-ai.ts` and
 * `services/vc/ai-service.ts`:
 *   1. POST to the out-of-process Python service at
 *      `${PHYSIO_AI_URL}/ai/<fn>` with a short axios timeout.
 *   2. On any error (timeout, HTTP 5xx, unreachable, body parse) fall
 *      through to the in-process rule engine in `aiFallback.ts`.
 *   3. Persist a row in `physio_ai_logs` capturing what was called,
 *      latency, success, and a redacted preview of the response.
 *
 * The route layer is the trust boundary — `routes/physio/ai.ts`
 * validates inputs with Zod before calling here.
 */
import axios, { type AxiosError } from "axios";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "./bootstrap";
import { getPhysioSettings } from "./settings";
import { fallbackInProc } from "./aiFallback";
import { PHYSIO_AI_FUNCTIONS, type PhysioAiFn } from "./aiTypes";

const PHYSIO_AI_URL = process.env.PHYSIO_AI_URL ?? "http://localhost:8003";
const TIMEOUT_MS = Number(process.env.PHYSIO_AI_TIMEOUT_MS ?? "8000");

export interface PhysioAiCallContext {
  orgId?: number | null;
  episodeId?: number | null;
  sessionId?: number | null;
  userId?: number | null;
}

export interface PhysioAiCallResult<T = unknown> {
  ok: true;
  data: T;
  source: "physio_ai" | "fallback_inproc";
  modelUsed: string;
  latencyMs: number;
}

export function isValidPhysioAiFn(fn: string): fn is PhysioAiFn {
  return (PHYSIO_AI_FUNCTIONS as readonly string[]).includes(fn);
}

/**
 * Execute a physio AI function. Always resolves; never throws so the
 * caller doesn't need to wrap each call. AI is best-effort by
 * design — every consumer must already have a safe non-AI codepath.
 */
export async function callPhysioAi<T = unknown>(
  fn: PhysioAiFn,
  body: unknown,
  ctx: PhysioAiCallContext = {},
): Promise<PhysioAiCallResult<T>> {
  await ensurePhysioTables();

  // Org-level kill switch — `physio_ai_master_enabled = false` short-
  // circuits straight to the in-proc fallback. Per-function toggles
  // (e.g. physio_ai_soap_enabled) are checked at the route layer so
  // we can return a clean "feature_disabled" body to the caller.
  const settings = await safeGetSettings(ctx.orgId).catch(() => null);
  const aiMasterOn = settings?.physioAiMasterEnabled ?? true;

  const start = Date.now();
  let result: PhysioAiCallResult<T>;
  let logError: string | null = null;
  let preview: string | null = null;

  if (aiMasterOn && PHYSIO_AI_URL) {
    try {
      const url = `${PHYSIO_AI_URL.replace(/\/$/, "")}/ai/${fn}`;
      const resp = await axios.post(url, body ?? {}, {
        timeout: TIMEOUT_MS,
        headers: { "content-type": "application/json" },
        validateStatus: (s) => s >= 200 && s < 300,
      });
      const data = resp.data as { model_used?: string } & T;
      result = {
        ok: true,
        data,
        source: "physio_ai",
        modelUsed: typeof data?.model_used === "string" ? data.model_used : "unknown",
        latencyMs: Date.now() - start,
      };
      preview = safePreview(data);
    } catch (err) {
      logError = describeError(err);
      const data = fallbackInProc<T>(fn, body);
      result = {
        ok: true,
        data,
        source: "fallback_inproc",
        modelUsed: ((data as unknown) as { model_used?: string })?.model_used ?? "rule_engine_inproc",
        latencyMs: Date.now() - start,
      };
      preview = safePreview(data);
    }
  } else {
    const data = fallbackInProc<T>(fn, body);
    result = {
      ok: true,
      data,
      source: "fallback_inproc",
      modelUsed: ((data as unknown) as { model_used?: string })?.model_used ?? "rule_engine_inproc",
      latencyMs: Date.now() - start,
    };
    preview = safePreview(data);
    logError = aiMasterOn ? null : "ai_disabled_by_org_settings";
  }

  // Best-effort log — never fail the caller because logging failed.
  void logAiCall({
    orgId: ctx.orgId ?? null,
    episodeId: ctx.episodeId ?? null,
    sessionId: ctx.sessionId ?? null,
    aiFunction: fn,
    modelUsed: result.modelUsed,
    endpointCalled: result.source === "physio_ai" ? `${PHYSIO_AI_URL}/ai/${fn}` : "inproc:" + fn,
    latencyMs: result.latencyMs,
    success: result.source === "physio_ai",
    errorMessage: logError,
    responsePreview: preview,
  }).catch((e) => {
    // eslint-disable-next-line no-console
    console.warn("[physio/aiService] log write failed", e);
  });

  return result;
}

async function safeGetSettings(orgId: number | null | undefined) {
  return getPhysioSettings(orgId ?? undefined);
}

function safePreview(data: unknown): string | null {
  try {
    const s = JSON.stringify(data);
    return s.length > 400 ? s.slice(0, 400) + "…" : s;
  } catch {
    return null;
  }
}

function describeError(err: unknown): string {
  const ax = err as AxiosError;
  if (ax?.code) {
    return `${ax.code}${ax.message ? ":" + ax.message.slice(0, 100) : ""}`;
  }
  return String((err as Error)?.message ?? err).slice(0, 200);
}

interface LogRow {
  orgId: number | null;
  episodeId: number | null;
  sessionId: number | null;
  aiFunction: string;
  modelUsed: string;
  endpointCalled: string;
  latencyMs: number;
  success: boolean;
  errorMessage: string | null;
  responsePreview: string | null;
}

async function logAiCall(row: LogRow): Promise<void> {
  await db.execute(sql`
    INSERT INTO physio_ai_logs (
      org_id, episode_id, session_id, ai_function, model_used,
      endpoint_called, latency_ms, success, error_message, response_preview
    ) VALUES (
      ${row.orgId ?? 1}, ${row.episodeId}, ${row.sessionId}, ${row.aiFunction},
      ${row.modelUsed}, ${row.endpointCalled}, ${row.latencyMs}, ${row.success},
      ${row.errorMessage}, ${row.responsePreview}
    )
  `);
}

/**
 * Lightweight ping for the admin/system page. Never throws.
 */
export async function probePhysioAi(): Promise<{
  reachable: boolean;
  latencyMs: number | null;
  url: string;
  info: unknown | null;
  error: string | null;
}> {
  const start = Date.now();
  try {
    const resp = await axios.get(`${PHYSIO_AI_URL.replace(/\/$/, "")}/info`, { timeout: 1500 });
    return {
      reachable: true,
      latencyMs: Date.now() - start,
      url: PHYSIO_AI_URL,
      info: resp.data,
      error: null,
    };
  } catch (err) {
    return {
      reachable: false,
      latencyMs: null,
      url: PHYSIO_AI_URL,
      info: null,
      error: describeError(err),
    };
  }
}
