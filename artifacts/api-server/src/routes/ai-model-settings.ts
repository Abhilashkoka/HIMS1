import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import {
  getAiProvider,
  getAiTask,
  isBuiltinVisionModel,
  isKnownAiProvider,
  isKnownAiTask,
  type AiProviderId,
} from "@workspace/shared";
import {
  ensureAiModelTables,
  loadAiSettingsForOrg,
  resolveModelForTask,
  upsertTaskRoute,
  upsertProviderSetting,
} from "../services/ai-model-settings";
import aiHub from "../services/aiHub";
import { requireUserOrgId } from "../lib/tenant-scope";

const router: IRouter = Router();

/**
 * RBAC gate mirroring module-toggles: only Org Admin / Super Admin may read or
 * mutate AI model routing — picking which LLM serves clinical tasks is an
 * org-level governance action.
 */
function requireOrgOrSuperAdmin(req: Request, res: Response, next: () => void) {
  if (!req.user) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (req.user.role !== "org_admin" && req.user.role !== "super_admin") {
    res.status(403).json({ error: "Only Org Admin and Super Admin may manage AI models" });
    return;
  }
  next();
}

/**
 * GET /api/admin/ai-models
 *
 * Returns provider cards (status + config, never the stored key) and the
 * per-task routing table for the Settings → AI Models panel.
 */
router.get(
  "/admin/ai-models",
  requireAuth,
  requireOrgOrSuperAdmin,
  async (req: Request, res: Response) => {
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      await ensureAiModelTables();
      const view = await loadAiSettingsForOrg(orgId);
      res.json(view);
    } catch (err: unknown) {
      console.error("[ai-models GET]", err);
      res.status(500).json({ error: "Failed to load AI model settings" });
    }
  },
);

const routeSchema = z.object({
  taskKey: z.string().min(1).max(64),
  providerId: z.string().min(1).max(32),
  modelId: z.string().min(1).max(128),
}).strict();

/**
 * PUT /api/admin/ai-models/route
 *
 * Upsert the org-level provider+model for one AI task. Multimodal tasks are
 * refused a text-only model so the routing table can't strand image analysis.
 */
router.put(
  "/admin/ai-models/route",
  requireAuth,
  requireOrgOrSuperAdmin,
  async (req: Request, res: Response) => {
    const parsed = routeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
      return;
    }
    const { taskKey, providerId, modelId } = parsed.data;
    if (!isKnownAiTask(taskKey)) {
      res.status(400).json({ error: `Unknown AI task: ${taskKey}` });
      return;
    }
    if (!isKnownAiProvider(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const task = getAiTask(taskKey)!;
    const provider = getAiProvider(providerId)!;
    // Validate the model belongs to the provider (built-in providers only; the
    // local provider's model is operator-defined so any string is accepted).
    if (!provider.isLocal && !provider.models.some((m) => m.id === modelId)) {
      res.status(400).json({ error: `Model '${modelId}' is not available for ${provider.label}` });
      return;
    }
    // Vision guard for multimodal tasks.
    if (task.multimodal && !provider.isLocal && !isBuiltinVisionModel(providerId, modelId)) {
      res.status(400).json({
        error: `Task '${task.label}' analyzes images and needs a vision-capable model.`,
      });
      return;
    }
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      await ensureAiModelTables();
      await upsertTaskRoute({
        orgId,
        taskKey,
        providerId: providerId as AiProviderId,
        modelId,
        updatedBy: req.user!.userId,
      });
      res.json({ ok: true, taskKey, providerId, modelId });
    } catch (err: unknown) {
      console.error("[ai-models route PUT]", err);
      res.status(500).json({ error: "Failed to save AI task route" });
    }
  },
);

const providerSchema = z.object({
  providerId: z.string().min(1).max(32),
  isEnabled: z.boolean(),
  baseUrl: z.string().max(512).nullable().optional(),
  model: z.string().max(128).nullable().optional(),
  /** Omit to keep the stored key; null to clear; string to set. */
  apiKey: z.string().max(512).nullable().optional(),
  supportsVision: z.boolean().optional(),
}).strict();

/**
 * PUT /api/admin/ai-models/provider
 *
 * Upsert org-level provider config. For the `local` provider this captures the
 * OpenAI-compatible base URL, default model, optional key, and vision flag.
 */
router.put(
  "/admin/ai-models/provider",
  requireAuth,
  requireOrgOrSuperAdmin,
  async (req: Request, res: Response) => {
    const parsed = providerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
      return;
    }
    const { providerId, isEnabled, baseUrl, model, apiKey, supportsVision } = parsed.data;
    if (!isKnownAiProvider(providerId)) {
      res.status(400).json({ error: `Unknown provider: ${providerId}` });
      return;
    }
    const provider = getAiProvider(providerId)!;
    if (provider.isLocal && isEnabled && (!baseUrl || !model)) {
      res.status(400).json({
        error: "Local provider needs a base URL and model name before it can be enabled.",
      });
      return;
    }
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      await ensureAiModelTables();
      await upsertProviderSetting({
        orgId,
        providerId: providerId as AiProviderId,
        isEnabled,
        baseUrl: provider.isLocal ? baseUrl ?? null : null,
        model: provider.isLocal ? model ?? null : null,
        apiKey: provider.isLocal ? apiKey : undefined,
        supportsVision: supportsVision ?? false,
        updatedBy: req.user!.userId,
      });
      res.json({ ok: true, providerId, isEnabled });
    } catch (err: unknown) {
      console.error("[ai-models provider PUT]", err);
      res.status(500).json({ error: "Failed to save provider settings" });
    }
  },
);

const testSchema = z.object({
  taskKey: z.string().min(1).max(64).optional(),
}).strict();

/**
 * POST /api/admin/ai-models/test
 *
 * Resolve a task to its effective provider/model and run a tiny round-trip
 * through the AI service so admins can confirm a route (especially a freshly
 * configured local endpoint) actually answers.
 */
router.post(
  "/admin/ai-models/test",
  requireAuth,
  requireOrgOrSuperAdmin,
  async (req: Request, res: Response) => {
    const parsed = testSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
      return;
    }
    const taskKey = parsed.data.taskKey ?? "general_query";
    if (!isKnownAiTask(taskKey)) {
      res.status(400).json({ error: `Unknown AI task: ${taskKey}` });
      return;
    }
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      await ensureAiModelTables();
      const resolved = await resolveModelForTask(orgId, req.user!.branchId ?? null, taskKey);
      const result = await aiHub.queryMedGemma({
        module: "settings",
        task: taskKey,
        custom_prompt: "Reply with the single word: OK",
        org_id: orgId,
        branch_id: req.user!.branchId ?? undefined,
        user_id: req.user!.userId,
        timeout_ms: 20000,
      });
      res.json({
        ok: result.status === "success",
        resolved,
        serviceStatus: result.status,
        error: result.error,
      });
    } catch (err: unknown) {
      console.error("[ai-models test POST]", err);
      res.status(500).json({ error: "Failed to test AI route" });
    }
  },
);

export default router;
