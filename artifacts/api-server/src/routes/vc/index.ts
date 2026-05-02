import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import settingsRouter from "./settings";
import aiLogsRouter from "./ai-logs";
import { ensureVcTables } from "../../services/vc/bootstrap";

/**
 * Virtual Consultation (VC) addon — top-level Express router.
 *
 * Mounted from `routes/index.ts` AFTER the global module gate AND after
 * the addon-specific `vcFeatureGuard` so by the time we reach this router
 * the org/branch has VC turned on. Per-route auth is still enforced by
 * `requireAuth` since the gate intentionally doesn't 401 on missing
 * tokens (so the gate's responsibility stays narrow).
 *
 * The `healthz` route exists today as a smoke test for the gate wiring;
 * future tasks will hang booking/session/AI/subscription/corporate routes
 * off this same router.
 */
const router = Router();

router.get("/vc/healthz", requireAuth, async (_req, res) => {
  // Touch the bootstrap so the first call also triggers DDL when the
  // server has been up but the addon is freshly enabled.
  await ensureVcTables();
  res.json({ vc: "ok" });
});

router.use(settingsRouter);
router.use(aiLogsRouter);

export default router;
