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
import billingOverridesRouter from "./billing-overrides";
import pathologyRouter from "./pathology";
import radiologyRouter from "./radiology";
import catalogMatchRouter from "./catalog-match";
import ipdRouter from "./ipd";
import appointmentsRouter from "./appointments";
import settingsRouter from "./settings";
import dashboardRouter from "./dashboard";
import aiRouter from "./ai";
import translateRouter from "./translate";
import casesRouter from "./cases";
import otRouter from "./operation-theater";
import hrRouter from "./hr";
import inventoryRouter from "./inventory";
import budgetRouter from "./budget";
import authRouter from "./auth";
import adminRouter from "./admin";
import pharmacyRouter from "./pharmacy";
import pharmacyBillingRouter from "./pharmacy-billing";
import pharmacyReturnsRouter from "./pharmacy-returns";
import pharmacyInventoryRouter from "./pharmacy-inventory";
import pharmacyCounsellingRouter from "./pharmacy-counselling";
import pharmacyReportsRouter from "./pharmacy-reports";
import pharmacyBranchesRouter from "./pharmacy-branches";
import pharmacyIntegrationsRouter from "./pharmacy-integrations";
import pharmacyHighAlertRouter from "./pharmacy-high-alert";
import pharmacyLasaRouter from "./pharmacy-lasa";
import pharmacyAdeRouter from "./pharmacy-ade";
import pharmacyCrashCartRouter from "./pharmacy-crash-cart";
import pharmacyCompoundingRouter from "./pharmacy-compounding";
import abhaRouter from "./abha";
import fhirRouter from "./fhir";
import abdmHipRouter from "./abdm-hip";
import publicApiRouter from "./public-api";
import pharmacyUddRouter from "./pharmacy-udd";
import pharmacyPvgiRouter from "./pharmacy-pvgi";
import pharmacyBufferRouter from "./pharmacy-buffer";
import pharmacyFormularyRouter from "./pharmacy-formulary";
import pharmacyMedReconRouter from "./pharmacy-med-recon";
import pharmacyVialTrackingRouter from "./pharmacy-vial-tracking";
import pharmacyAbdmRouter from "./pharmacy-abdm";
import tpaInsuranceRouter from "./tpa-insurance";
import patientInsuranceRouter from "./patient-insurance";
import claimSubmissionRouter from "./claim-submission";
import cashlessBillingRouter from "./cashless-billing";
import preauthRouter from "./preauth";
import accountsReceivableRouter from "./accounts-receivable";
import governmentSchemesRouter from "./government-schemes";
import tpaReportsRouter from "./tpa-reports";
import fraudAuditRouter from "./fraud-audit";
import notificationsRouter from "./notifications";
import tpaIntegrationRouter from "./tpa-integration";
import billingConfigRouter from "./billing-config";
import billingEngineRouter from "./billing-engine";
import ipdAdvanceDepositsRouter from "./ipd-advance-deposits";
import healthCheckupBillingRouter from "./health-checkup-billing";
import financialReportsRouter from "./financial-reports";
import bloodBankRouter from "./blood-bank";
import fleetRouter from "./fleet";
import rosterRouter from "./roster";
import rosterAttendanceRouter from "./roster-attendance";
import rosterHandoverRouter from "./roster-handover";
import rosterComplianceRouter from "./roster-compliance";
import rosterPayrollRouter from "./roster-payroll";
import rosterBranchRouter from "./roster-branch";
import rosterAnalyticsRouter from "./roster-analytics";
import rosterOptimizerRouter from "./roster-optimizer";
import rosterLocumRouter from "./roster-locum";
import rosterFatigueRouter from "./roster-fatigue";
import rosterTemplatesRouter from "./roster-templates";
import rosterEmergencyRouter from "./roster-emergency";
import rosterTrainingRouter from "./roster-training";
import opdPatientsRouter from "./opd-patients";
import opdAppointmentsRouter from "./opd-appointments";
import opdConsentRouter from "./opd-consent";
import opdCdssRouter from "./opd-cdss";
import opdGrievanceRouter from "./opd-grievance";
import opdProceduresRouter from "./opd-procedures";
import opdSoapMlcRouter from "./opd-soap-mlc";
import opdSymptomPhotosRouter from "./opd-symptom-photos";
import opdPrescriptionAiRouter from "./opd-prescription-ai";
import procedureMasterRouter from "./procedure-master";
import referralRouter from "./referral";
import aiHubRouter from "./ai-hub";
import financeRouter from "./finance";
import dashboardMgmtRouter from "./dashboard-mgmt";
import vendorPortalRouter from "./vendor-portal";
import inventoryAiRouter from "./inventory-ai";
import rbacRouter from "./rbac";
import brandingRouter from "./branding";
import crmRouter from "./crm";
import paymentsRouter from "./payments";
import moduleTogglesRouter from "./module-toggles";
import aiModelSettingsRouter from "./ai-model-settings";
import vcRouter from "./vc";
import vcPublicRouter from "./vc-public";
import vcPortalAuthPublicRouter from "./vc-portal-auth-public";
import physioPublicRouter from "./physio-public";
import physioRouter, { physioSettingsRouter } from "./physio";
import mchRouter, { mchSettingsRouter } from "./mch";
import previewRouter from "./preview";
import patientPortalRouter from "./patient-portal";
import { moduleGate } from "../middleware/module-gate";
import { vcFeatureGuard } from "../middleware/vc-feature-guard";
import { physioFeatureGuard } from "../middleware/physio-feature-guard";
import { mchFeatureGuard } from "../middleware/mch-feature-guard";

const router: IRouter = Router();

// Payments routes must be mounted FIRST. The `/payments/webhooks/:gateway`
// endpoint is unauthenticated (auth = HMAC signature on raw body) and uses
// `express.raw` to keep the body intact for signature verification. If we
// mount it later, it never gets reached because some upstream router in this
// monorepo has a catch-style middleware that swallows the request before
// payments is consulted. Mounting first also ensures webhook processing isn't
// gated by RBAC or branch-scope middleware that other routers attach.
router.use(paymentsRouter);

// VC public patient portal (Task #958). Mounted BEFORE the staff auth
// router so the patient-facing routes (`/api/public/vc/*`) never see
// `requireAuth`. Each route inside `vcPublicRouter` validates a
// one-time `join_token` URL param via `requireValidJoinToken`, which
// also re-checks the org/branch VC module toggle so this surface
// can NOT be used to side-step `vcFeatureGuard`.
router.use(vcPublicRouter);
router.use(vcPortalAuthPublicRouter);

// Physio public patient portal (Task #1009). Same pattern as the VC
// portal: mounted BEFORE staff auth, every route gated by an HMAC
// token derived from the HEP id.
router.use(physioPublicRouter);

router.use(authRouter);
router.use(adminRouter);
router.use(moduleTogglesRouter);
router.use(aiModelSettingsRouter);
router.use(healthRouter);

// Module on/off enforcement (Task #943). Mounted AFTER the routers that
// must always be reachable (payments webhooks, auth, admin including
// /admin/module-toggles itself, health) so admins can still manage and
// re-enable disabled modules. For any module-scoped path the middleware
// 403s non-admin callers when the module is disabled for their branch.
// Virtual Consultation addon — mounted BEFORE the generic `moduleGate`
// so VC-specific error envelopes (`VC_MODULE_DISABLED`, `BRANCH_VC_DISABLED`)
// are emitted instead of the generic `MODULE_DISABLED` from `moduleGate`.
// `vcFeatureGuard` is path-scoped to `/vc/*` (which arrives here without
// the `/api` prefix because that's stripped upstream). Unlike `moduleGate`
// this guard does NOT exempt admins — VC is a paid addon, so orgs that
// haven't bought it are blocked at the API edge regardless of caller role.
// `vcRouter` is mounted (no path prefix) right after so the guard fires
// for every `/vc/*` route the router registers.
router.use("/vc", vcFeatureGuard);
router.use(vcRouter);

// Physiotherapy & Rehabilitation addon. Settings router is mounted
// OUTSIDE the feature guard so an Org Admin can flip the master flag
// back on while the module is disabled. The feature guard then fires
// for every other `/physio/*` route the addon registers.
//
// `physioFeatureGuard` (strict, no admin bypass) runs FIRST. The generic
// `moduleGate` is then mounted on `/physio` as a second layer of defense
// so `/api/physio/*` is covered by the MODULE_REGISTRY-driven gate too
// (Task #1024). Because the strict guard already 403s when physio is
// disabled, this generic gate is effectively redundant in the normal
// path — but it ensures consistent gate coverage if the dedicated guard
// is ever accidentally dropped from a new physio route file. It must be
// mounted here (before `physioRouter`) rather than relying on the global
// `moduleGate` below, which never reaches `/physio` because `physioRouter`
// handles those requests first.
router.use(physioSettingsRouter);
router.use("/physio", physioFeatureGuard);
router.use("/physio", moduleGate);
router.use(physioRouter);

// Mother & Child Care (MCH). Same pattern as physio: settings router
// is mounted OUTSIDE the gate so Org Admins can re-enable the module
// while it is disabled. The generic moduleGate (`/api/mch/*`) is
// inherited from MODULE_REGISTRY auto-wiring.
router.use(mchSettingsRouter);
router.use("/mch", mchFeatureGuard);
router.use(mchRouter);

router.use(moduleGate);
router.use(casesRouter);
router.use(otRouter);
router.use(patientsRouter);
router.use(departmentsRouter);
router.use(doctorsRouter);
router.use(opdQueueRouter);
router.use(opdVisitsRouter);
router.use(opdSymptomPhotosRouter);
router.use(prescriptionsRouter);
router.use(labReportsRouter);
router.use(billingRouter);
router.use(billingOverridesRouter);
router.use(pathologyRouter);
router.use(radiologyRouter);
router.use(catalogMatchRouter);
router.use(ipdRouter);
router.use(appointmentsRouter);
router.use(settingsRouter);
router.use(brandingRouter);
router.use(dashboardRouter);
router.use(aiRouter);
router.use(translateRouter);
router.use(hrRouter);
router.use(inventoryRouter);
router.use(budgetRouter);
router.use(pharmacyRouter);
router.use(pharmacyBillingRouter);
router.use(pharmacyReturnsRouter);
router.use(pharmacyInventoryRouter);
router.use(pharmacyCounsellingRouter);
router.use(pharmacyReportsRouter);
router.use(pharmacyBranchesRouter);
router.use(pharmacyIntegrationsRouter);
router.use(pharmacyHighAlertRouter);
router.use(pharmacyLasaRouter);
router.use(pharmacyAdeRouter);
router.use(pharmacyCrashCartRouter);
router.use(pharmacyCompoundingRouter);
router.use(abhaRouter);
router.use(fhirRouter);
router.use(abdmHipRouter);
router.use(publicApiRouter);
router.use(pharmacyUddRouter);
router.use(pharmacyPvgiRouter);
router.use(pharmacyBufferRouter);
router.use(pharmacyFormularyRouter);
router.use(pharmacyMedReconRouter);
router.use(pharmacyVialTrackingRouter);
router.use(pharmacyAbdmRouter);
router.use(tpaInsuranceRouter);
router.use(patientInsuranceRouter);
router.use(cashlessBillingRouter);
router.use(claimSubmissionRouter);
router.use(preauthRouter);
router.use(accountsReceivableRouter);
router.use(governmentSchemesRouter);
router.use(tpaReportsRouter);
router.use(fraudAuditRouter);
router.use(notificationsRouter);
router.use(tpaIntegrationRouter);
router.use(billingConfigRouter);
router.use(billingEngineRouter);
router.use(ipdAdvanceDepositsRouter);
router.use(healthCheckupBillingRouter);
router.use(financialReportsRouter);
router.use(bloodBankRouter);
router.use(fleetRouter);
router.use(rosterRouter);
router.use(rosterAttendanceRouter);
router.use(rosterHandoverRouter);
router.use(rosterComplianceRouter);
router.use(rosterPayrollRouter);
router.use(rosterBranchRouter);
router.use(rosterAnalyticsRouter);
router.use(rosterOptimizerRouter);
router.use(rosterLocumRouter);
router.use(rosterFatigueRouter);
router.use(rosterTemplatesRouter);
router.use(rosterEmergencyRouter);
router.use(rosterTrainingRouter);
router.use(opdPatientsRouter);
router.use(opdAppointmentsRouter);
router.use(opdConsentRouter);
router.use(opdCdssRouter);
router.use(opdGrievanceRouter);
router.use(opdProceduresRouter);
router.use(opdSoapMlcRouter);
router.use(opdPrescriptionAiRouter);
router.use(procedureMasterRouter);
router.use(referralRouter);
router.use(aiHubRouter);
router.use(financeRouter);
router.use("/dashboards", dashboardMgmtRouter);
router.use(vendorPortalRouter);
router.use(inventoryAiRouter);
router.use(rbacRouter);
router.use(crmRouter);
// Task #594 — static "API spec preview" landing page served at the
// root of the API router (i.e. GET /api). Mounted last so it only
// resolves when no other prefixed route matched.
router.use(patientPortalRouter);
router.use(previewRouter);
export default router;
