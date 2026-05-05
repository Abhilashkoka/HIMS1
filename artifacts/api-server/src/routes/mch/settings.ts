import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { getMchSettings, updateMchSettings } from "../../services/mch/settings";

/**
 * MCH module Settings router. Mounted OUTSIDE the mch feature gate so
 * Org Admins can re-enable the module while it is disabled.
 */
const router = Router();

router.get("/mch/settings", requireAuth, requireRbac("mch", "settings", null, "view"), async (req, res) => {
  try {
    const orgId = req.user?.orgId ?? 1;
    res.json(await getMchSettings(orgId));
  } catch (e) {
    req.log?.error({ err: e }, "[mch/settings] read failed");
    res.status(500).json({ error: "Failed to load MCH settings" });
  }
});

const UpdateSchema = z.object({
  mchModuleEnabled: z.boolean().optional(),
  mchEnabledBranches: z.array(z.number().int()).optional(),
  mchFertilityEnabled: z.boolean().optional(),
  mchAncEnabled: z.boolean().optional(),
  mchDeliveryEnabled: z.boolean().optional(),
  mchNicuEnabled: z.boolean().optional(),
  mchPediatricsEnabled: z.boolean().optional(),
  mchPatientPwaEnabled: z.boolean().optional(),
  mch3dVisualizationsEnabled: z.boolean().optional(),
  mchAutoActivateBySpecialty: z.boolean().optional(),
});

router.put("/mch/settings", requireAuth, requireRbac("mch", "settings", null, "edit"), async (req, res) => {
  if (!req.user || !["super_admin", "hospital_admin"].includes(req.user.role)) {
    res.status(403).json({ error: "Org Admin role required" });
    return;
  }
  const parsed = UpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
    return;
  }
  try {
    const orgId = req.user.orgId ?? 1;
    const updated = await updateMchSettings(orgId, {
      ...parsed.data,
      actingUserId: req.user.userId ?? null,
    });
    res.json(updated);
  } catch (e) {
    req.log?.error({ err: e }, "[mch/settings] update failed");
    res.status(500).json({ error: "Failed to update MCH settings" });
  }
});

export default router;
