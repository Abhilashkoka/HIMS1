/**
 * Physiotherapy & Rehab addon — AI proxy routes (Phase 10).
 *
 * Single endpoint: POST /api/physio/ai/:fn
 *
 * The route layer is the trust boundary. We:
 *   1. Reject unknown function names with 404.
 *   2. Reject calls when the per-function org_settings toggle is off
 *      (e.g. `physio_ai_soap_enabled`) with 403 carrying a stable
 *      error code so the UI can render a "feature off" panel.
 *   3. Hand off to `services/physio/aiService.ts` which handles
 *      timeout, fallback, and audit logging.
 *
 * No Zod schema per-function: the upstream service (real or
 * fallback) is intentionally lax about extra fields. We *do* require
 * the body to be a JSON object so axios doesn't accidentally serialise
 * a primitive.
 */
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { callPhysioAi, isValidPhysioAiFn, probePhysioAi } from "../../services/physio/aiService";
import {
  getPhysioSettings,
  type PhysioSettings,
} from "../../services/physio/settings";
import type { PhysioAiFn } from "../../services/physio/aiTypes";
import { recordPhysioEvent } from "../../services/physio/notificationTypes";
import { buildPhysioEpisodeSoapDraftUrl } from "../../services/physio/scheduler";
import { isNotificationMuted } from "../../services/physio/snoozes";

const router = Router();

/**
 * Map each AI function to the org_settings flag that gates it. When
 * the flag is `false`, the route returns 403 PHYSIO_AI_FUNCTION_DISABLED.
 * Functions not in the map are gated only by `physioAiMasterEnabled`.
 */
const FN_GATE: Partial<Record<PhysioAiFn, keyof PhysioSettings>> = {
  generateSoapNotes: "physioAiSoapEnabled",
  suggestAssessmentTools: "physioAiAssessmentToolsEnabled",
  generateTreatmentPlan: "physioAiTreatmentPlanEnabled",
  suggestHepExercises: "physioAiHepSuggestEnabled",
  interpretOutcomeScore: "physioAiOutcomeInterpretEnabled",
  predictNoShow: "physioAiNoShowEnabled",
  predictRecoveryTimeline: "physioAiRecoveryTimelineEnabled",
  generateDischargeSummary: "physioAiDischargeEnabled",
  monitorHepCompliance: "physioAiHepComplianceEnabled",
  analyseProgressTrajectory: "physioAiTrajectoryEnabled",
  suggestIpdProtocol: "physioAiIpdProtocolEnabled",
  checkPhaseAdvancement: "physioAiPhaseAdvanceEnabled",
  generateSurgeonAlert: "physioAiSurgeonAlertEnabled",
  generatePopulationAnalytics: "physioAiAnalyticsEnabled",
  analyseMovementVideo: "physioAiMovementVideoEnabled",
  generateMultilingualContent: "physioAiTranslateEnabled",
};

router.get(
  "/physio/ai/health",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "view"),
  async (_req, res) => {
    const probe = await probePhysioAi();
    res.json(probe);
  },
);

router.post(
  "/physio/ai/:fn",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    const fn = String(req.params.fn ?? "");
    if (!isValidPhysioAiFn(fn)) {
      res.status(404).json({
        code: "PHYSIO_AI_UNKNOWN_FUNCTION",
        message: `Unknown physio AI function: ${fn}`,
      });
      return;
    }

    if (req.body == null || typeof req.body !== "object" || Array.isArray(req.body)) {
      res.status(400).json({
        code: "PHYSIO_AI_INVALID_BODY",
        message: "Request body must be a JSON object",
      });
      return;
    }

    const settings = await getPhysioSettings(req.user?.orgId);
    if (settings.physioAiMasterEnabled === false) {
      res.status(403).json({
        code: "PHYSIO_AI_DISABLED",
        message: "AI assistance is disabled for this organisation",
      });
      return;
    }
    const gate = FN_GATE[fn];
    if (gate && settings[gate] === false) {
      res.status(403).json({
        code: "PHYSIO_AI_FUNCTION_DISABLED",
        message: `AI function '${fn}' is disabled for this organisation`,
        function: fn,
      });
      return;
    }

    const ctx = {
      orgId: req.user?.orgId ?? null,
      episodeId: parseIntField(req.body, "episode_id") ?? parseIntField(req.body, "episodeId"),
      sessionId: parseIntField(req.body, "session_id") ?? parseIntField(req.body, "sessionId"),
      userId: req.user?.userId ?? null,
    };
    const result = await callPhysioAi(fn, req.body, ctx);

    // When an AI SOAP draft has been generated for a known session,
    // nudge the episode's primary physio so a therapist who didn't
    // initiate the call (e.g. the post-session pipeline ran for a
    // colleague's session) sees an in-app inbox row pointing straight
    // at the draft. Best-effort — never block the AI response.
    if (
      fn === "generateSoapNotes" &&
      ctx.episodeId != null &&
      ctx.sessionId != null &&
      hasSoapDraftContent(result.data)
    ) {
      void emitPhysioAiSoapReady({
        orgId: ctx.orgId ?? null,
        episodeId: ctx.episodeId,
        sessionId: ctx.sessionId,
      }).catch((e) => {
        // eslint-disable-next-line no-console
        console.warn("[physio/ai] soap-ready notify failed", e);
      });
    }

    res.json({
      data: result.data,
      source: result.source,
      modelUsed: result.modelUsed,
      latencyMs: result.latencyMs,
    });
  },
);

/**
 * The fallback rule engine returns the same shape as the real
 * service (`{subjective, objective, assessment, plan, ...}`). We
 * only fire the inbox nudge when the draft actually has clinician-
 * usable text in at least one section — a fully-empty payload
 * means the AI call effectively returned nothing for the therapist
 * to review.
 */
function hasSoapDraftContent(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const d = data as Record<string, unknown>;
  for (const key of ["subjective", "objective", "assessment", "plan"]) {
    const v = d[key];
    if (typeof v === "string" && v.trim().length > 0) return true;
  }
  return false;
}

/**
 * Emit `physio_ai_soap_ready` for the assigned physio of the
 * episode the SOAP draft belongs to.
 *
 * Idempotency: skipped if any `physio_ai_soap_ready` row already
 * exists for the same (org_id, episode_id, payload.sessionId), so
 * a therapist re-clicking "Generate AI SOAP" on the same session
 * does not stack the inbox.
 *
 * Recipient resolution: the episode's `primary_physio_id` is the
 * "owning physio" the task brief calls out — the user who initiated
 * the AI call may be a covering colleague, registrar, or admin. If
 * the episode has no assigned physio we silently skip (parity with
 * J4's `skippedNoPhysio` branch).
 */
async function emitPhysioAiSoapReady(p: {
  orgId: number | null;
  episodeId: number;
  sessionId: number;
}): Promise<void> {
  if (p.orgId == null) return;

  const epRes = await db.execute<{ primary_physio_id: number | null }>(sql`
    SELECT primary_physio_id
      FROM physio_care_episodes
     WHERE id = ${p.episodeId} AND org_id = ${p.orgId}
     LIMIT 1
  `);
  const epRows =
    (epRes as unknown as { rows?: Array<{ primary_physio_id: number | null }> })
      .rows ?? [];
  const physioId = epRows[0]?.primary_physio_id ?? null;
  if (physioId == null) return;

  // Task #1210 — honour the per-physio mute on `physio_ai_soap_ready`
  // from their personal Notification preferences. Skip before the
  // dupe check so a muted therapist sees no audit row at all (same
  // semantics as the late-arrival mute in `routes/physio/sessions.ts`).
  if (
    await isNotificationMuted({
      orgId: p.orgId,
      physioId,
      notificationType: "physio_ai_soap_ready",
    })
  ) {
    return;
  }

  const dupeRes = await db.execute<{ n: number }>(sql`
    SELECT 1 AS n
      FROM physio_notifications_log
     WHERE org_id = ${p.orgId}
       AND episode_id = ${p.episodeId}
       AND notification_type = 'physio_ai_soap_ready'
       AND (payload->>'sessionId')::int = ${p.sessionId}
     LIMIT 1
  `);
  const dupeRows = (dupeRes as unknown as { rows?: Array<{ n: number }> }).rows ?? [];
  if (dupeRows.length > 0) return;

  const link = buildPhysioEpisodeSoapDraftUrl(p.episodeId, p.sessionId);
  await recordPhysioEvent("physio_ai_soap_ready", {
    orgId: p.orgId,
    episodeId: p.episodeId,
    recipientId: physioId,
    message: "AI SOAP draft ready for review",
    payload: {
      detail: "AI SOAP draft ready for review",
      sessionId: p.sessionId,
      soapDraftId: p.sessionId,
      episodeId: p.episodeId,
      link,
    },
  });
}

function parseIntField(body: unknown, key: string): number | null {
  if (!body || typeof body !== "object") return null;
  const v = (body as Record<string, unknown>)[key];
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v);
  return null;
}

export default router;
