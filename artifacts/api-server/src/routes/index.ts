import { Router, type IRouter } from "express";
import healthRouter from "./health";
import patientsRouter from "./patients";
import departmentsRouter from "./departments";
import doctorsRouter from "./doctors";
import opdQueueRouter from "./opd-queue";
import opdVisitsRouter from "./opd-visits";
import prescriptionsRouter from "./prescriptions";
import labReportsRouter from "./lab-reports";
import billingRouter from "./billing";
import pathologyRouter from "./pathology";
import radiologyRouter from "./radiology";
import ipdRouter from "./ipd";
import appointmentsRouter from "./appointments";
import settingsRouter from "./settings";
import dashboardRouter from "./dashboard";
import aiRouter from "./ai";

const router: IRouter = Router();

router.use(healthRouter);
router.use(patientsRouter);
router.use(departmentsRouter);
router.use(doctorsRouter);
router.use(opdQueueRouter);
router.use(opdVisitsRouter);
router.use(prescriptionsRouter);
router.use(labReportsRouter);
router.use(billingRouter);
router.use(pathologyRouter);
router.use(radiologyRouter);
router.use(ipdRouter);
router.use(appointmentsRouter);
router.use(settingsRouter);
router.use(dashboardRouter);
router.use(aiRouter);

export default router;
