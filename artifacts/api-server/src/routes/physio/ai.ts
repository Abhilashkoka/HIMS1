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
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { callPhysioAi, isValidPhysioAiFn, probePhysioAi } from "../../services/physio/aiService";
import {
  getPhysioSettings,
  type PhysioSettings,
} from "../../services/physio/settings";
import type { PhysioAiFn } from "../../services/physio/aiTypes";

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
    res.json({
      data: result.data,
      source: result.source,
      modelUsed: result.modelUsed,
      latencyMs: result.latencyMs,
    });
  },
);

function parseIntField(body: unknown, key: string): number | null {
  if (!body || typeof body !== "object") return null;
  const v = (body as Record<string, unknown>)[key];
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v);
  return null;
}

export default router;
