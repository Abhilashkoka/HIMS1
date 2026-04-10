import { Switch, Route, Router as WouterRouter, Redirect } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Layout } from "@/components/layout/Layout";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";

import Login from "@/pages/Login";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/Dashboard";
import Patients from "@/pages/Patients";
import PatientDetail from "@/pages/PatientDetail";
import Doctors from "@/pages/Doctors";
import OpdQueue from "@/pages/OpdQueue";
import VisitHistory from "@/pages/VisitHistory";
import Prescriptions from "@/pages/Prescriptions";
import IpdModule from "@/pages/IpdModule";
import Appointments from "@/pages/Appointments";
import Settings from "@/pages/Settings";
import Consultation from "@/pages/Consultation";
import Pathology from "@/pages/Pathology";
import Radiology from "@/pages/Radiology";
import IpdPatient from "@/pages/IpdPatient";
import OperationTheater from "@/pages/OperationTheater";
import HumanResources from "@/pages/HumanResources";
import Inventory from "@/pages/Inventory";
import BudgetControl from "@/pages/BudgetControl";
import Administration from "@/pages/Administration";
import Pharmacy from "@/pages/Pharmacy";
import TpaInsurance from "@/pages/TpaInsurance";
import PatientInsurance from "@/pages/PatientInsurance";
import CashlessBilling from "@/pages/CashlessBilling";
import ClaimSubmission from "@/pages/ClaimSubmission";
import PreAuth from "@/pages/PreAuth";
import AccountsReceivable from "@/pages/AccountsReceivable";
import GovernmentSchemes from "@/pages/GovernmentSchemes";
import FraudDashboard from "@/pages/FraudDashboard";
import AuditTrail from "@/pages/AuditTrail";
import BillAmendments from "@/pages/BillAmendments";
import TpaReports from "@/pages/TpaReports";
import TpaReportCenter from "@/pages/TpaReportCenter";
import Mobile from "@/pages/Mobile";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
    },
  },
});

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
      <Route path="/mobile" component={Mobile} />
      <Route>
        <Layout>
          <Switch>
            <Route path="/" component={Dashboard} />
            <Route path="/patients" component={Patients} />
            <Route path="/patients/:id" component={PatientDetail} />
            <Route path="/opd" component={OpdQueue} />
            <Route path="/opd/consultation/:queueId" component={Consultation} />
            <Route path="/opd/visits" component={VisitHistory} />
            <Route path="/opd/prescriptions" component={Prescriptions} />
            <Route path="/doctors" component={Doctors} />
            <Route path="/pathology" component={Pathology} />
            <Route path="/radiology" component={Radiology} />
            <Route path="/ipd" component={IpdModule} />
            <Route path="/ipd/patient/:admissionId" component={IpdPatient} />
            <Route path="/ipd/admissions" component={IpdModule} />
            <Route path="/operation-theater" component={OperationTheater} />
            <Route path="/appointments" component={Appointments} />
            <Route path="/inventory" component={Inventory} />
            <Route path="/pharmacy" component={Pharmacy} />
            <Route path="/tpa-insurance" component={TpaInsurance} />
            <Route path="/tpa-report-center" component={TpaReportCenter} />
            <Route path="/patient-insurance" component={PatientInsurance} />
            <Route path="/cashless-billing" component={CashlessBilling} />
            <Route path="/claim-submission" component={ClaimSubmission} />
            <Route path="/pre-auth" component={PreAuth} />
            <Route path="/accounts-receivable" component={AccountsReceivable} />
            <Route path="/government-schemes" component={GovernmentSchemes} />
            <Route path="/fraud-dashboard" component={FraudDashboard} />
            <Route path="/audit-trail" component={AuditTrail} />
            <Route path="/bill-amendments" component={BillAmendments} />
            <Route path="/tpa-reports" component={TpaReports} />
            <Route path="/budget-control" component={BudgetControl} />
            <Route path="/hr" component={HumanResources} />
            <Route path="/admin" component={Administration} />
            <Route path="/settings" component={Settings} />
            <Route component={NotFound} />
          </Switch>
        </Layout>
      </Route>
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <ProtectedRoutes />
          </WouterRouter>
          <Toaster />
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
