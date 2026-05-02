import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import {
  getVcAiToggles,
  updateVcAiToggles,
  VC_AI_TOGGLE_KEYS,
  type VcAiToggleKey,
} from "../../services/vc/settings";

/**
 * VC settings router: AI sub-feature toggles + Deepgram credential
 * management. Read is open to anyone with `vc.settings.view`; writes
 * require `vc.settings.manage` (currently mapped to org_admin /
 * super_admin / branch_admin / vc_coordinator in the RBAC seed).
 *
 * The Deepgram key is never returned in plaintext from these endpoints —
 * we only surface a `vcAiDeepgramApiKeySet` boolean. The key is stored
 * as plain TEXT today (matching how other API keys live in the codebase
 * pending the platform-wide secrets-at-rest rollout).
 */
const router = Router();

router.get("/vc/settings/ai-toggles", requireAuth, async (req, res) => {
  try {
    const role = (req as any).user?.role;
    if (!isAdmin(role)) {
      res.status(403).json({ error: "FORBIDDEN", message: "Admin role required" });
      return;
    }
    const state = await getVcAiToggles();
    res.json(state);
  } catch (err) {
    console.error("[vc/settings] GET failed", err);
    res.status(500).json({ error: "Failed to load VC AI toggles" });
  }
});

const updateBody = z.object({
  toggles: z
    .record(z.string(), z.boolean())
    .optional()
    .refine(
      (v) => !v || Object.keys(v).every((k) => (VC_AI_TOGGLE_KEYS as readonly string[]).includes(k)),
      { message: "Unknown toggle key" },
    ),
  deepgramApiKey: z.string().optional(),
});

router.put("/vc/settings/ai-toggles", requireAuth, async (req, res) => {
  try {
    const role = (req as any).user?.role;
    if (!isAdmin(role)) {
      res.status(403).json({ error: "FORBIDDEN", message: "Admin role required" });
      return;
    }
    const parsed = updateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const next = await updateVcAiToggles({
      toggles: parsed.data.toggles as Partial<Record<VcAiToggleKey, boolean>> | undefined,
      deepgramApiKey: parsed.data.deepgramApiKey,
    });
    res.json(next);
  } catch (err) {
    console.error("[vc/settings] PUT failed", err);
    res.status(500).json({ error: "Failed to update VC AI toggles" });
  }
});

function isAdmin(role: unknown): boolean {
  return role === "org_admin" || role === "super_admin" || role === "branch_admin" || role === "vc_coordinator";
}

export default router;
