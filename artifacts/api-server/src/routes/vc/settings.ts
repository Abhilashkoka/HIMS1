import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  getVcAiToggles,
  updateVcAiToggles,
  VC_AI_TOGGLE_KEYS,
  type VcAiToggleKey,
} from "../../services/vc/settings";

/**
 * VC settings router: AI sub-feature toggles + Deepgram credential
 * management.
 *
 * Spec §7 says writes must be gated on `vc.settings.manage` (read on
 * `vc.settings.view`). In this codebase RBAC permissions are
 * materialised as (module × screen × tab × action) tuples by the seed
 * runner — the equivalents are:
 *
 *   - read  → requireRbac("vc", "vc_settings", "vc_ai_toggles", "view")
 *   - write → requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure")
 *
 * `requireRbac` automatically bypasses for super_admin / org_admin and
 * checks the permission engine for everyone else, so admins of orgs
 * with the addon enabled can always reach this endpoint while
 * non-admins need an explicit role grant.
 *
 * The Deepgram key is never returned in plaintext — we only surface a
 * `vcAiDeepgramApiKeySet` boolean. The key column is plain TEXT today;
 * see TODO(security) on the bootstrap migration for the migration plan
 * to envelope-encrypted secrets.
 */
const router = Router();

router.get(
  "/vc/settings/ai-toggles",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "view"),
  async (req, res) => {
    try {
      const state = await getVcAiToggles(req.user?.orgId);
      res.json(state);
    } catch (err) {
      console.error("[vc/settings] GET failed", err);
      res.status(500).json({ code: "VC_SETTINGS_LOAD_FAILED", message: "Failed to load VC AI toggles" });
    }
  },
);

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

router.put(
  "/vc/settings/ai-toggles",
  requireAuth,
  requireRbac("vc", "vc_settings", "vc_ai_toggles", "configure"),
  async (req, res) => {
    try {
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const next = await updateVcAiToggles(req.user?.orgId, {
        toggles: parsed.data.toggles as Partial<Record<VcAiToggleKey, boolean>> | undefined,
        deepgramApiKey: parsed.data.deepgramApiKey,
      });
      res.json(next);
    } catch (err) {
      console.error("[vc/settings] PUT failed", err);
      res.status(500).json({ code: "VC_SETTINGS_UPDATE_FAILED", message: "Failed to update VC AI toggles" });
    }
  },
);

export default router;
