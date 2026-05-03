import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import settingsRouter from "./settings";
import { ensurePhysioTables } from "../../services/physio/bootstrap";

/**
 * Physiotherapy & Rehabilitation addon — top-level Express router.
 *
 * Foundation scope: settings + healthz only. Clinical sub-routers
 * (referrals, episodes, assessments, plans, sessions, HEP, IPD, AI,
 * reports) will be mounted here as their respective tasks land.
 *
 * Mounted from `routes/index.ts` AFTER `physioFeatureGuard`. The
 * settings sub-router is mounted OUTSIDE the guard (in `routes/index.ts`)
 * because Org Admins must be able to reach it to toggle the module
 * back on while it is disabled.
 */
const router = Router();

router.get("/physio/healthz", requireAuth, async (_req, res) => {
  await ensurePhysioTables();
  res.json({ physio: "ok" });
});

export default router;
export { settingsRouter as physioSettingsRouter };
