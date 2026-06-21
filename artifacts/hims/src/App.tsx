import { lazy, Suspense, useEffect } from "react";
import { Switch, Route, Router as WouterRouter, useLocation, useSearch } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Layout } from "@/components/layout/Layout";
import { ModuleGate } from "@/components/ModuleGate";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { AppearanceProvider } from "@/contexts/AppearanceContext";
import { BranchProvider } from "@/contexts/BranchContext";
import { EntityProvider } from "@/contexts/EntityContext";
import { getSafeRedirectFromSearch } from "@/lib/loginRedirect";
import { setAuthTokenGetter } from "@workspace/api-client-react";

setAuthTokenGetter(() =>
  typeof window !== "undefined"
    ? window.localStorage.getItem("hims_access_token")
    : null,
);

// Task #1142 — every page is lazy-imported so the patient portal (which
// lives outside the authenticated shell) doesn't have to download the
// entire admin/CRM/inventory app before it can render. Each `lazy()`
// becomes its own dynamic chunk; Rollup also pulls shared deps out into
// vendor chunks (see vite.config.ts `manualChunks`).
const Login = lazy(() => import("@/pages/Login"));
const NotFound = lazy(() => import("@/pages/not-found"));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const Patients = lazy(() => import("@/pages/Patients"));
const PatientDetail = lazy(() => import("@/pages/PatientDetail"));
const Doctors = lazy(() => import("@/pages/Doctors"));
const VisitHistory = lazy(() => import("@/pages/VisitHistory"));
const Prescriptions = lazy(() => import("@/pages/Prescriptions"));
const IpdModule = lazy(() => import("@/pages/IpdModule"));
const Settings = lazy(() => import("@/pages/Settings"));
const VcDashboard = lazy(() => import("@/pages/VcDashboard"));
const VcCompliance = lazy(() => import("@/pages/VcCompliance"));
const VcReports = lazy(() => import("@/pages/VcReports"));
const VcSettings = lazy(() => import("@/pages/VcSettings"));
const VcIceServers = lazy(() => import("@/pages/VcIceServers"));
const VcSchedule = lazy(() => import("@/pages/VcSchedule"));
const VcAppointmentList = lazy(() => import("@/pages/VcAppointmentList"));
const VcSubscriptions = lazy(() => import("@/pages/VcSubscriptions"));
const VcCorporatePlans = lazy(() => import("@/pages/vc/CorporatePlans"));
const VcSubscribePage = lazy(() => import("@/pages/vc-portal/SubscribePage"));
const VcConsultationRoom = lazy(() => import("@/pages/vc/VcConsultationRoom"));
const VcAiReview = lazy(() => import("@/pages/vc/VcAiReview"));
const VcPostConsult = lazy(() => import("@/pages/vc/VcPostConsult"));
const PhysioDashboard = lazy(() => import("@/pages/physio/PhysioDashboard"));
const PhysioReferrals = lazy(() => import("@/pages/physio/PhysioReferrals"));
const PhysioReferralDetail = lazy(() => import("@/pages/physio/PhysioReferralDetail"));
const PhysioEpisodes = lazy(() => import("@/pages/physio/PhysioEpisodes"));
const PhysioEpisodeDetail = lazy(() => import("@/pages/physio/PhysioEpisodeDetail"));
const PhysioReports = lazy(() => import("@/pages/physio/PhysioReports"));
const PhysioNotifications = lazy(() => import("@/pages/physio/PhysioNotifications"));
const PhysioSnoozes = lazy(() => import("@/pages/physio/PhysioSnoozes"));
const PhysioSettings = lazy(() => import("@/pages/physio/PhysioSettings"));
const PhysioSchedule = lazy(() => import("@/pages/physio/PhysioSchedule"));
const PhysioInitialAssessment = lazy(() => import("@/pages/physio/PhysioInitialAssessment"));
const PhysioTreatmentPlan = lazy(() => import("@/pages/physio/PhysioTreatmentPlan"));
const PhysioSessionNote = lazy(() => import("@/pages/physio/PhysioSessionNote"));
const PhysioAiSoapReview = lazy(() => import("@/pages/physio/PhysioAiSoapReview"));
const PhysioProgressReview = lazy(() => import("@/pages/physio/PhysioProgressReview"));
const PhysioOutcomeTracker = lazy(() => import("@/pages/physio/PhysioOutcomeTracker"));
const PhysioDischarge = lazy(() => import("@/pages/physio/PhysioDischarge"));
const PhysioIpdOrders = lazy(() => import("@/pages/physio/PhysioIpdOrders"));
const PhysioExerciseLibrary = lazy(() => import("@/pages/physio/PhysioExerciseLibrary"));
const PhysioHepBuilder = lazy(() => import("@/pages/physio/PhysioHepBuilder"));
const PatientHepPortal = lazy(() => import("@/pages/physio/PatientHepPortal"));
const PatientProgressView = lazy(() => import("@/pages/physio/PatientProgressView"));
const PatientAppointmentsView = lazy(() => import("@/pages/physio/PatientAppointmentsView"));
const MchDashboard = lazy(() => import("@/pages/mch/MchDashboard"));
const MchCouples = lazy(() => import("@/pages/mch/MchCouples"));
const MchFertilityCycles = lazy(() => import("@/pages/mch/MchFertilityCycles"));
const MchEmbryology = lazy(() => import("@/pages/mch/MchEmbryology"));
const MchPregnancies = lazy(() => import("@/pages/mch/MchPregnancies"));
const MchAnc = lazy(() => import("@/pages/mch/MchAnc"));
const MchLabor = lazy(() => import("@/pages/mch/MchLabor"));
const MchNewborns = lazy(() => import("@/pages/mch/MchNewborns"));
const MchNicu = lazy(() => import("@/pages/mch/MchNicu"));
const MchPediatrics = lazy(() => import("@/pages/mch/MchPediatrics"));
const MchVaccinations = lazy(() => import("@/pages/mch/MchVaccinations"));
const Consultation = lazy(() => import("@/pages/Consultation"));
const Pathology = lazy(() => import("@/pages/Pathology"));
const Radiology = lazy(() => import("@/pages/Radiology"));
const IpdPatient = lazy(() => import("@/pages/IpdPatient"));
const OperationTheater = lazy(() => import("@/pages/OperationTheater"));
const HumanResources = lazy(() => import("@/pages/HumanResources"));
const Inventory = lazy(() => import("@/pages/Inventory"));
const BudgetControl = lazy(() => import("@/pages/BudgetControl"));
const Administration = lazy(() => import("@/pages/Administration"));
const RbacModule = lazy(() => import("@/pages/admin/RbacModule"));
const WebhookSubscriptions = lazy(() => import("@/pages/admin/WebhookSubscriptions"));
const WebhookSubscriptionDetail = lazy(() => import("@/pages/admin/WebhookSubscriptionDetail"));
const CancellationMappings = lazy(() => import("@/pages/admin/CancellationMappings"));
const PhraseMatchedBills = lazy(() => import("@/pages/admin/PhraseMatchedBills"));
const WardCareLevelMappings = lazy(() => import("@/pages/admin/WardCareLevelMappings"));
const BillsExplain = lazy(() => import("@/pages/admin/BillsExplain"));
const SystemStatus = lazy(() => import("@/pages/admin/SystemStatus"));
const PaymentGateways = lazy(() => import("@/pages/admin/PaymentGateways"));
const PaymentsPending = lazy(() => import("@/pages/admin/PaymentsPending"));
const WebhookEvents = lazy(() => import("@/pages/admin/WebhookEvents"));
const Pharmacy = lazy(() => import("@/pages/Pharmacy"));
const TpaInsurance = lazy(() => import("@/pages/TpaInsurance"));
const Billing = lazy(() => import("@/pages/Billing"));
const IpdAdvanceDeposits = lazy(() => import("@/pages/IpdAdvanceDeposits"));
const PaymentReturn = lazy(() => import("@/pages/PaymentReturn"));
const Mobile = lazy(() => import("@/pages/Mobile"));
const FinancialReports = lazy(() => import("@/pages/FinancialReports"));
const BloodBank = lazy(() => import("@/pages/BloodBank"));
const Fleet = lazy(() => import("@/pages/Fleet"));
const DutyRoster = lazy(() => import("@/pages/DutyRoster"));
const OPDModule = lazy(() => import("@/pages/OPDModule"));
const OPDAppointments = lazy(() => import("@/pages/OPDAppointments"));
const ReferralManagement = lazy(() => import("@/pages/ReferralManagement"));
const Finance = lazy(() => import("@/pages/Finance"));
const DashboardManagement = lazy(() => import("@/pages/DashboardManagement"));
const VendorPortal = lazy(() => import("@/pages/vendor-portal"));
const VcJoinConsultation = lazy(() => import("@/pages/vc-portal/JoinConsultation"));
const VcTriageForm = lazy(() => import("@/pages/vc-portal/TriageForm"));
const VcConsentForm = lazy(() => import("@/pages/vc-portal/ConsentForm"));
const VcOtpVerify = lazy(() => import("@/pages/vc-portal/OtpVerify"));
const VcWaitingRoomLanding = lazy(() => import("@/pages/vc-portal/WaitingRoomLanding"));
const VcFeedbackForm = lazy(() => import("@/pages/vc-portal/FeedbackForm"));
const VcHrPortal = lazy(() => import("@/pages/vc-portal/HrPortal"));
const CrmLeads = lazy(() => import("@/pages/crm/Leads"));
const CrmAccounts = lazy(() => import("@/pages/crm/Accounts"));
const CrmAccountDetail = lazy(() => import("@/pages/crm/AccountDetail"));
const CrmPipelines = lazy(() => import("@/pages/crm/Pipelines"));
const CrmDeals = lazy(() => import("@/pages/crm/Deals"));
const CrmCampaigns = lazy(() => import("@/pages/crm/Campaigns"));
const CrmProposals = lazy(() => import("@/pages/crm/Proposals"));
const CrmOnboarding = lazy(() => import("@/pages/crm/Onboarding"));
const CrmCustomerHealth = lazy(() => import("@/pages/crm/CustomerHealth"));
const CrmPartners = lazy(() => import("@/pages/crm/Partners"));
const CrmReports = lazy(() => import("@/pages/crm/Reports"));

// Keep dashboards and lists fresh:
// - `refetchOnWindowFocus`: when the user comes back to the tab (or the
//   preview iframe), every visible query refetches automatically so
//   counters, queues and dashboard widgets reflect what happened
//   elsewhere while they were away.
// - `refetchOnReconnect`: same idea after a network drop.
// - `staleTime: 30s`: avoids a refetch storm on every render but is
//   short enough that focus-triggered refetches actually re-hit the
//   API (otherwise React Query treats the data as fresh and skips).
// Login and logout (see AuthContext) additionally invalidate / clear
// the cache so per-user data never leaks across sessions.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      // staleTime: 0 — every refetch trigger (focus, reconnect, manual
      // header refresh, route change) actually hits the server instead
      // of being short-circuited by RQ's "fresh enough" heuristic.
      // The 30s window we had before meant that when the app is
      // embedded in an iframe (Replit Canvas, the published app inside
      // an external host, etc.) the visibility/focus event still fired
      // but RQ would skip the refetch — which is exactly what users
      // were reporting as "data not refreshing".
      staleTime: 0,
    },
  },
});

// Shared spinner used by Suspense fallbacks while a route's chunk
// is downloading. Mirrors the auth-bootstrap spinner so the visual
// transition between "loading auth" and "loading the page" is seamless.
function PageLoading() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="flex flex-col items-center gap-3">
        <div className="h-8 w-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        <p className="text-sm text-muted-foreground">Loading...</p>
      </div>
    </div>
  );
}

// When an already-signed-in admin lands on `/login` (bookmark, back button,
// stale deep link, etc.) the protected route tree has no `/login` entry, so
// without this it would fall through to the catch-all NotFound page. Bounce
// them to the dashboard instead — honouring any safe `?redirect=<path>` so
// links like `/login?redirect=/admin/webhooks` still route correctly.
function AuthenticatedLoginRedirect() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  useEffect(() => {
    const target = getSafeRedirectFromSearch(search) || "/";
    setLocation(target, { replace: true });
  }, [search, setLocation]);
  return null;
}

function ProtectedRoutes() {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <PageLoading />;
  }

  if (!isAuthenticated) {
    return <Login />;
  }

  return (
    <Switch>
      <Route path="/login" component={AuthenticatedLoginRedirect} />
      <Route path="/mobile" component={Mobile} />
      <Route>
        <Layout>
          <ModuleGate>
          <Switch>
            <Route path="/" component={Dashboard} />
            <Route path="/patients" component={Patients} />
            <Route path="/patients/:id" component={PatientDetail} />
            <Route path="/opd/module" component={OPDModule} />
            <Route path="/opd/consultation/:queueId" component={Consultation} />
            <Route path="/opd/visits" component={VisitHistory} />
            <Route path="/opd/prescriptions" component={Prescriptions} />
            <Route path="/opd" component={OPDModule} />
            <Route path="/doctors" component={Doctors} />
            <Route path="/pathology" component={Pathology} />
            <Route path="/radiology" component={Radiology} />
            <Route path="/ipd" component={IpdModule} />
            <Route path="/ipd/patient/:admissionId" component={IpdPatient} />
            <Route path="/ipd/admissions" component={IpdModule} />
            <Route path="/ipd/advance-deposits" component={IpdAdvanceDeposits} />
            <Route path="/payments/return/success">
              <PaymentReturn expected="success" />
            </Route>
            <Route path="/payments/return/failure">
              <PaymentReturn expected="failure" />
            </Route>
            <Route path="/operation-theater" component={OperationTheater} />
            <Route path="/book-appointments" component={OPDAppointments} />
            <Route path="/inventory" component={Inventory} />
            <Route path="/pharmacy" component={Pharmacy} />
            <Route path="/tpa-insurance" component={TpaInsurance} />
            <Route path="/billing" component={Billing} />
            <Route path="/vc" component={VcDashboard} />
            <Route path="/vc/compliance" component={VcCompliance} />
            <Route path="/vc/reports" component={VcReports} />
            <Route path="/vc/schedule" component={VcSchedule} />
            <Route path="/vc/appointments" component={VcAppointmentList} />
            <Route path="/vc/subscriptions" component={VcSubscriptions} />
            <Route path="/vc/subscribe" component={VcSubscribePage} />
            <Route path="/vc/room/:appointmentId" component={VcConsultationRoom} />
            <Route path="/vc/ai-review/:appointmentId" component={VcAiReview} />
            <Route path="/vc/post-consult/:sessionId" component={VcPostConsult} />
            <Route path="/vc/settings" component={VcSettings} />
            <Route path="/vc/corporate" component={VcCorporatePlans} />
            <Route path="/vc/settings/ice-servers" component={VcIceServers} />
            <Route path="/physio" component={PhysioDashboard} />
            <Route path="/physio/referrals" component={PhysioReferrals} />
            <Route path="/physio/referrals/:id" component={PhysioReferralDetail} />
            <Route path="/physio/episodes" component={PhysioEpisodes} />
            <Route path="/physio/episodes/:episodeId/assessment/new" component={PhysioInitialAssessment} />
            <Route path="/physio/episodes/:episodeId/assessment/:assessmentId" component={PhysioInitialAssessment} />
            <Route path="/physio/episodes/:episodeId/plan/new" component={PhysioTreatmentPlan} />
            <Route path="/physio/episodes/:episodeId/plan/:planId" component={PhysioTreatmentPlan} />
            <Route path="/physio/episodes/:episodeId/session/new" component={PhysioSessionNote} />
            <Route path="/physio/episodes/:episodeId/session/:sessionId/soap-review" component={PhysioAiSoapReview} />
            <Route path="/physio/episodes/:episodeId/session/:sessionId" component={PhysioSessionNote} />
            <Route path="/physio/episodes/:episodeId/progress/new" component={PhysioProgressReview} />
            <Route path="/physio/episodes/:episodeId/progress/:reviewId" component={PhysioProgressReview} />
            <Route path="/physio/episodes/:episodeId/outcomes" component={PhysioOutcomeTracker} />
            <Route path="/physio/episodes/:episodeId/discharge/new" component={PhysioDischarge} />
            <Route path="/physio/episodes/:episodeId/discharge/:dischargeId" component={PhysioDischarge} />
            <Route path="/physio/episodes/:episodeId/hep/new" component={PhysioHepBuilder} />
            <Route path="/physio/episodes/:episodeId/hep/:hepId" component={PhysioHepBuilder} />
            <Route path="/physio/episodes/:id" component={PhysioEpisodeDetail} />
            <Route path="/physio/ipd-orders" component={PhysioIpdOrders} />
            <Route path="/physio/library" component={PhysioExerciseLibrary} />
            <Route path="/physio/schedule" component={PhysioSchedule} />
            <Route path="/physio/reports" component={PhysioReports} />
            <Route path="/physio/notifications" component={PhysioNotifications} />
            <Route path="/physio/snoozes" component={PhysioSnoozes} />
            <Route path="/physio/settings" component={PhysioSettings} />
            <Route path="/mch" component={MchDashboard} />
            <Route path="/mch/couples" component={MchCouples} />
            <Route path="/mch/fertility-cycles" component={MchFertilityCycles} />
            <Route path="/mch/embryology" component={MchEmbryology} />
            <Route path="/mch/pregnancies" component={MchPregnancies} />
            <Route path="/mch/anc" component={MchAnc} />
            <Route path="/mch/labor" component={MchLabor} />
            <Route path="/mch/newborns" component={MchNewborns} />
            <Route path="/mch/nicu" component={MchNicu} />
            <Route path="/mch/pediatrics" component={MchPediatrics} />
            <Route path="/mch/vaccinations" component={MchVaccinations} />
            <Route path="/finance" component={Finance} />
            <Route path="/financial-reports" component={FinancialReports} />
            <Route path="/blood-bank" component={BloodBank} />
            <Route path="/fleet" component={Fleet} />
            <Route path="/duty-roster" component={DutyRoster} />
            <Route path="/budget-control" component={BudgetControl} />
            <Route path="/hr" component={HumanResources} />
            <Route path="/admin/rbac" component={RbacModule} />
            <Route path="/admin/rbac/roles" component={RbacModule} />
            <Route path="/admin/rbac/permissions" component={RbacModule} />
            <Route path="/admin/rbac/users" component={RbacModule} />
            <Route path="/admin/rbac/audit" component={RbacModule} />
            <Route path="/admin/webhooks" component={WebhookSubscriptions} />
            <Route path="/admin/webhooks/cancellation-mappings" component={CancellationMappings} />
            <Route path="/admin/webhooks/cancellation-mappings/preview-matches" component={PhraseMatchedBills} />
            <Route path="/admin/webhooks/ward-care-levels" component={WardCareLevelMappings} />
            <Route path="/admin/webhooks/bills-explain" component={BillsExplain} />
            <Route path="/admin/webhooks/:id" component={WebhookSubscriptionDetail} />
            <Route path="/admin/system" component={SystemStatus} />
            <Route path="/admin/payment-gateways" component={PaymentGateways} />
            <Route path="/admin/payments-pending" component={PaymentsPending} />
            <Route path="/admin/webhook-events" component={WebhookEvents} />
            <Route path="/admin" component={Administration} />
            <Route path="/crm/leads" component={CrmLeads} />
            <Route path="/crm/accounts" component={CrmAccounts} />
            <Route path="/crm/accounts/:id" component={CrmAccountDetail} />
            <Route path="/crm/pipelines" component={CrmPipelines} />
            <Route path="/crm/deals" component={CrmDeals} />
            <Route path="/crm/campaigns" component={CrmCampaigns} />
            <Route path="/crm/proposals" component={CrmProposals} />
            <Route path="/crm/onboarding" component={CrmOnboarding} />
            <Route path="/crm/customer-health" component={CrmCustomerHealth} />
            <Route path="/crm/partners" component={CrmPartners} />
            <Route path="/crm/reports" component={CrmReports} />
            <Route path="/crm" component={CrmLeads} />
            <Route path="/referral-management" component={ReferralManagement} />
            <Route path="/dashboard-management" component={DashboardManagement} />
            <Route path="/settings" component={Settings} />
            <Route component={NotFound} />
          </Switch>
          </ModuleGate>
        </Layout>
      </Route>
    </Switch>
  );
}

function AppRoutes() {
  return (
    // Single Suspense boundary at the top of the route tree so any
    // lazy-loaded page (portal or admin) shows the same shell-level
    // spinner while its chunk downloads, instead of unmounting the
    // surrounding providers.
    <Suspense fallback={<PageLoading />}>
      <Switch>
        <Route path="/vendor-portal/*?" component={VendorPortal} />
        {/* VC patient portal (Task #958). These routes live OUTSIDE the
            authenticated HMS shell — the patient identifies via the
            one-time `:token` URL param validated by the public API. */}
        <Route path="/vc/join/:token" component={VcJoinConsultation} />
        <Route path="/vc/triage/:token" component={VcTriageForm} />
        <Route path="/vc/consent/:token" component={VcConsentForm} />
        <Route path="/vc/otp/:token" component={VcOtpVerify} />
        <Route path="/vc/waiting-room/:token" component={VcWaitingRoomLanding} />
        <Route path="/vc/feedback/:token" component={VcFeedbackForm} />
        <Route path="/vc/hr/:companyToken" component={VcHrPortal} />
        {/* Physio patient portal (Task #1009). Token-gated, no auth. */}
        <Route path="/physio/portal/hep/:token" component={PatientHepPortal} />
        <Route path="/physio/portal/progress/:token" component={PatientProgressView} />
        <Route path="/physio/portal/appointments/:token" component={PatientAppointmentsView} />
        <Route>
          <ProtectedRoutes />
        </Route>
      </Switch>
    </Suspense>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <BranchProvider>
            <EntityProvider>
              <AppearanceProvider>
                <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
                  <AppRoutes />
                </WouterRouter>
                <Toaster />
              </AppearanceProvider>
            </EntityProvider>
          </BranchProvider>
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
