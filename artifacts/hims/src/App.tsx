import { useEffect } from "react";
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

import Login from "@/pages/Login";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/Dashboard";
import Patients from "@/pages/Patients";
import PatientDetail from "@/pages/PatientDetail";
import Doctors from "@/pages/Doctors";
import VisitHistory from "@/pages/VisitHistory";
import Prescriptions from "@/pages/Prescriptions";
import IpdModule from "@/pages/IpdModule";
import Settings from "@/pages/Settings";
import VcDashboard from "@/pages/VcDashboard";
import VcCompliance from "@/pages/VcCompliance";
import VcReports from "@/pages/VcReports";
import VcSettings from "@/pages/VcSettings";
import VcIceServers from "@/pages/VcIceServers";
import VcSchedule from "@/pages/VcSchedule";
import VcAppointmentList from "@/pages/VcAppointmentList";
import VcSubscriptions from "@/pages/VcSubscriptions";
import VcCorporatePlans from "@/pages/vc/CorporatePlans";
import VcSubscribePage from "@/pages/vc-portal/SubscribePage";
import VcConsultationRoom from "@/pages/vc/VcConsultationRoom";
import VcAiReview from "@/pages/vc/VcAiReview";
import VcPostConsult from "@/pages/vc/VcPostConsult";
import PhysioDashboard from "@/pages/physio/PhysioDashboard";
import PhysioReferrals from "@/pages/physio/PhysioReferrals";
import PhysioReferralDetail from "@/pages/physio/PhysioReferralDetail";
import PhysioEpisodes from "@/pages/physio/PhysioEpisodes";
import PhysioEpisodeDetail from "@/pages/physio/PhysioEpisodeDetail";
import PhysioReports from "@/pages/physio/PhysioReports";
import PhysioNotifications from "@/pages/physio/PhysioNotifications";
import PhysioSettings from "@/pages/physio/PhysioSettings";
import PhysioSchedule from "@/pages/physio/PhysioSchedule";
import PhysioInitialAssessment from "@/pages/physio/PhysioInitialAssessment";
import PhysioTreatmentPlan from "@/pages/physio/PhysioTreatmentPlan";
import PhysioSessionNote from "@/pages/physio/PhysioSessionNote";
import PhysioAiSoapReview from "@/pages/physio/PhysioAiSoapReview";
import PhysioProgressReview from "@/pages/physio/PhysioProgressReview";
import PhysioOutcomeTracker from "@/pages/physio/PhysioOutcomeTracker";
import PhysioDischarge from "@/pages/physio/PhysioDischarge";
import PhysioIpdOrders from "@/pages/physio/PhysioIpdOrders";
import PhysioExerciseLibrary from "@/pages/physio/PhysioExerciseLibrary";
import PhysioHepBuilder from "@/pages/physio/PhysioHepBuilder";
import PatientHepPortal from "@/pages/physio/PatientHepPortal";
import PatientProgressView from "@/pages/physio/PatientProgressView";
import PatientAppointmentsView from "@/pages/physio/PatientAppointmentsView";
import MchDashboard from "@/pages/mch/MchDashboard";
import MchCouples from "@/pages/mch/MchCouples";
import MchFertilityCycles from "@/pages/mch/MchFertilityCycles";
import MchEmbryology from "@/pages/mch/MchEmbryology";
import MchPregnancies from "@/pages/mch/MchPregnancies";
import MchAnc from "@/pages/mch/MchAnc";
import MchLabor from "@/pages/mch/MchLabor";
import MchNewborns from "@/pages/mch/MchNewborns";
import MchNicu from "@/pages/mch/MchNicu";
import MchPediatrics from "@/pages/mch/MchPediatrics";
import MchVaccinations from "@/pages/mch/MchVaccinations";
import Consultation from "@/pages/Consultation";
import Pathology from "@/pages/Pathology";
import Radiology from "@/pages/Radiology";
import IpdPatient from "@/pages/IpdPatient";
import OperationTheater from "@/pages/OperationTheater";
import HumanResources from "@/pages/HumanResources";
import Inventory from "@/pages/Inventory";
import BudgetControl from "@/pages/BudgetControl";
import Administration from "@/pages/Administration";
import RbacModule from "@/pages/admin/RbacModule";
import WebhookSubscriptions from "@/pages/admin/WebhookSubscriptions";
import WebhookSubscriptionDetail from "@/pages/admin/WebhookSubscriptionDetail";
import CancellationMappings from "@/pages/admin/CancellationMappings";
import BillsExplain from "@/pages/admin/BillsExplain";
import SystemStatus from "@/pages/admin/SystemStatus";
import PaymentGateways from "@/pages/admin/PaymentGateways";
import PaymentsPending from "@/pages/admin/PaymentsPending";
import Pharmacy from "@/pages/Pharmacy";
import TpaInsurance from "@/pages/TpaInsurance";
import Billing from "@/pages/Billing";
import IpdAdvanceDeposits from "@/pages/IpdAdvanceDeposits";
import PaymentReturn from "@/pages/PaymentReturn";
import Mobile from "@/pages/Mobile";
import FinancialReports from "@/pages/FinancialReports";
import BloodBank from "@/pages/BloodBank";
import Fleet from "@/pages/Fleet";
import DutyRoster from "@/pages/DutyRoster";
import OPDModule from "@/pages/OPDModule";
import OPDAppointments from "@/pages/OPDAppointments";
import ReferralManagement from "@/pages/ReferralManagement";
import Finance from "@/pages/Finance";
import DashboardManagement from "@/pages/DashboardManagement";
import VendorPortal from "@/pages/vendor-portal";
import VcJoinConsultation from "@/pages/vc-portal/JoinConsultation";
import VcTriageForm from "@/pages/vc-portal/TriageForm";
import VcConsentForm from "@/pages/vc-portal/ConsentForm";
import VcOtpVerify from "@/pages/vc-portal/OtpVerify";
import VcWaitingRoomLanding from "@/pages/vc-portal/WaitingRoomLanding";
import VcFeedbackForm from "@/pages/vc-portal/FeedbackForm";
import VcHrPortal from "@/pages/vc-portal/HrPortal";
import CrmLeads from "@/pages/crm/Leads";
import CrmAccounts from "@/pages/crm/Accounts";
import CrmAccountDetail from "@/pages/crm/AccountDetail";
import CrmPipelines from "@/pages/crm/Pipelines";
import CrmDeals from "@/pages/crm/Deals";
import CrmCampaigns from "@/pages/crm/Campaigns";
import CrmProposals from "@/pages/crm/Proposals";
import CrmOnboarding from "@/pages/crm/Onboarding";
import CrmCustomerHealth from "@/pages/crm/CustomerHealth";
import CrmPartners from "@/pages/crm/Partners";
import CrmReports from "@/pages/crm/Reports";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
    },
  },
});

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
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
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
            <Route path="/admin/webhooks/bills-explain" component={BillsExplain} />
            <Route path="/admin/webhooks/:id" component={WebhookSubscriptionDetail} />
            <Route path="/admin/system" component={SystemStatus} />
            <Route path="/admin/payment-gateways" component={PaymentGateways} />
            <Route path="/admin/payments-pending" component={PaymentsPending} />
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
