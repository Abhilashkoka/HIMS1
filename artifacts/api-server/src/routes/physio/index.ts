import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import settingsRouter from "./settings";
import referralsRouter from "./referrals";
import episodesRouter from "./episodes";
import assessmentsRouter from "./assessments";
import plansRouter from "./plans";
import sessionsRouter from "./sessions";
import appointmentsRouter from "./appointments";
import reviewsRouter from "./reviews";
import hepRouter from "./hep";
import dischargeRouter from "./discharge";
import outcomesRouter from "./outcomes";
import libraryRouter from "./library";
import aiRouter from "./ai";
import reportsRouter from "./reports";
import billingRouter from "./billing";
import ipdOrdersRouter from "./ipd-orders";
import notificationsRouter from "./notifications";
import pushSubscriptionsRouter from "./push-subscriptions";
import snoozesRouter from "./snoozes";
import documentsRouter from "./documents";
import { ensurePhysioTables } from "../../services/physio/bootstrap";

/**
 * Physiotherapy & Rehabilitation addon — top-level Express router.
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

router.use(referralsRouter);
router.use(episodesRouter);
router.use(assessmentsRouter);
router.use(plansRouter);
router.use(sessionsRouter);
router.use(appointmentsRouter);
router.use(reviewsRouter);
router.use(hepRouter);
router.use(dischargeRouter);
router.use(outcomesRouter);
router.use(libraryRouter);
router.use(aiRouter);
router.use(reportsRouter);
router.use(billingRouter);
router.use(ipdOrdersRouter);
router.use(notificationsRouter);
router.use(pushSubscriptionsRouter);
router.use(snoozesRouter);
router.use(documentsRouter);

export default router;
export { settingsRouter as physioSettingsRouter };
