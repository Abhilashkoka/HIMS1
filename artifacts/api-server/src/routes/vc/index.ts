import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import settingsRouter from "./settings";
import iceServersRouter from "./ice-servers";
import aiLogsRouter from "./ai-logs";
import slotsRouter from "./slots";
import appointmentsRouter from "./appointments";
import triageRouter from "./triage";
import consentRouter from "./consent";
import subscriptionPlansRouter from "./subscription-plans";
import subscriptionsRouter from "./subscriptions";
import sessionsRouter from "./sessions";
import corporatePlansRouter from "./corporate-plans";
import aiRouter from "./ai";
import clinicalRouter from "./clinical";
import pharmacyIncomingRouter from "./pharmacy-incoming";
import notificationsRouter from "./notifications";
import dashboardRouter from "./dashboard";
import complianceRouter from "./compliance";
import reportsRouter from "./reports";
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
 * Public token-gated routers (`triage`, `consent`) are mounted FIRST.
 * They authenticate via the appointment's `joinToken` rather than a
 * Bearer JWT, so they have no `requireAuth` middleware. The
 * `vcFeatureGuard` upstream lets requests through when there's no
 * Bearer header — that's the path patient-portal calls take.
 */
const router = Router();

router.get("/vc/healthz", requireAuth, async (_req, res) => {
  await ensureVcTables();
  res.json({ vc: "ok" });
});

// Public (token-gated) routers — no requireAuth.
router.use(triageRouter);
router.use(consentRouter);

// Authenticated routers.
router.use(settingsRouter);
router.use(iceServersRouter);
router.use(aiLogsRouter);
router.use(slotsRouter);
router.use(appointmentsRouter);
router.use(subscriptionPlansRouter);
router.use(subscriptionsRouter);
router.use(sessionsRouter);
router.use(corporatePlansRouter);
router.use(aiRouter);
router.use(clinicalRouter);
router.use(pharmacyIncomingRouter);
router.use(notificationsRouter);
router.use(dashboardRouter);
router.use(complianceRouter);
router.use(reportsRouter);

export default router;
