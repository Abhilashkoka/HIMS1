import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

// Task #394: when an admin who is already signed in revisits `/login`
// (bookmark, back button, deep link), the protected route tree must bounce
// them to the dashboard instead of falling through to NotFound. This pins
// the AuthenticatedLoginRedirect mounted inside ProtectedRoutes.

// Mock auth so the routing tree thinks we're already authenticated.
vi.mock("@/contexts/AuthContext", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));

// Stub the rest of the App's heavy providers / pages so the test only
// exercises the routing decision.
vi.mock("@/contexts/AppearanceContext", () => ({
  AppearanceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/contexts/BranchContext", () => ({
  BranchProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/contexts/EntityContext", () => ({
  EntityProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/layout/Layout", () => ({
  Layout: ({ children }: { children: React.ReactNode }) => <div data-testid="layout">{children}</div>,
}));
vi.mock("@/components/ui/toaster", () => ({ Toaster: () => null }));
vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: () => {},
}));
vi.mock("@/pages/Login", () => ({
  default: () => <div data-testid="login-page">login</div>,
}));
vi.mock("@/pages/not-found", () => ({
  default: () => <div data-testid="not-found">page not found</div>,
}));
vi.mock("@/pages/Dashboard", () => ({
  default: () => <div data-testid="dashboard">dashboard</div>,
}));

// Pages referenced by route table — stubbed to lightweight markers so we can
// pin where the router actually sends an authenticated visitor to /login.
// (Factories are hoisted by Vitest, so each stub is inlined here.)
vi.mock("@/pages/Patients", () => ({ default: () => <div data-testid="patients">patients</div> }));
vi.mock("@/pages/PatientDetail", () => ({ default: () => <div data-testid="patient-detail">patient-detail</div> }));
vi.mock("@/pages/Doctors", () => ({ default: () => <div data-testid="doctors">doctors</div> }));
vi.mock("@/pages/VisitHistory", () => ({ default: () => <div data-testid="visit-history">visit-history</div> }));
vi.mock("@/pages/Prescriptions", () => ({ default: () => <div data-testid="prescriptions">prescriptions</div> }));
vi.mock("@/pages/IpdModule", () => ({ default: () => <div data-testid="ipd-module">ipd-module</div> }));
vi.mock("@/pages/Settings", () => ({ default: () => <div data-testid="settings">settings</div> }));
vi.mock("@/pages/Consultation", () => ({ default: () => <div data-testid="consultation">consultation</div> }));
vi.mock("@/pages/Pathology", () => ({ default: () => <div data-testid="pathology">pathology</div> }));
vi.mock("@/pages/Radiology", () => ({ default: () => <div data-testid="radiology">radiology</div> }));
vi.mock("@/pages/IpdPatient", () => ({ default: () => <div data-testid="ipd-patient">ipd-patient</div> }));
vi.mock("@/pages/OperationTheater", () => ({ default: () => <div data-testid="operation-theater">operation-theater</div> }));
vi.mock("@/pages/HumanResources", () => ({ default: () => <div data-testid="hr">hr</div> }));
vi.mock("@/pages/Inventory", () => ({ default: () => <div data-testid="inventory">inventory</div> }));
vi.mock("@/pages/BudgetControl", () => ({ default: () => <div data-testid="budget-control">budget-control</div> }));
vi.mock("@/pages/Administration", () => ({ default: () => <div data-testid="administration">administration</div> }));
vi.mock("@/pages/admin/RbacModule", () => ({ default: () => <div data-testid="rbac">rbac</div> }));
vi.mock("@/pages/admin/WebhookSubscriptions", () => ({ default: () => <div data-testid="webhooks">webhooks</div> }));
vi.mock("@/pages/admin/WebhookSubscriptionDetail", () => ({ default: () => <div data-testid="webhook-detail">webhook-detail</div> }));
vi.mock("@/pages/admin/CancellationMappings", () => ({ default: () => <div data-testid="cancellation-mappings">cancellation-mappings</div> }));
vi.mock("@/pages/admin/BillsExplain", () => ({ default: () => <div data-testid="bills-explain">bills-explain</div> }));
vi.mock("@/pages/admin/SystemStatus", () => ({ default: () => <div data-testid="system-status">system-status</div> }));
vi.mock("@/pages/admin/PaymentGateways", () => ({ default: () => <div data-testid="payment-gateways">payment-gateways</div> }));
vi.mock("@/pages/Pharmacy", () => ({ default: () => <div data-testid="pharmacy">pharmacy</div> }));
vi.mock("@/pages/TpaInsurance", () => ({ default: () => <div data-testid="tpa-insurance">tpa-insurance</div> }));
vi.mock("@/pages/Billing", () => ({ default: () => <div data-testid="billing">billing</div> }));
vi.mock("@/pages/IpdAdvanceDeposits", () => ({ default: () => <div data-testid="ipd-advance">ipd-advance</div> }));
vi.mock("@/pages/PaymentReturn", () => ({ default: () => <div data-testid="payment-return">payment-return</div> }));
vi.mock("@/pages/Mobile", () => ({ default: () => <div data-testid="mobile">mobile</div> }));
vi.mock("@/pages/FinancialReports", () => ({ default: () => <div data-testid="financial-reports">financial-reports</div> }));
vi.mock("@/pages/BloodBank", () => ({ default: () => <div data-testid="blood-bank">blood-bank</div> }));
vi.mock("@/pages/Fleet", () => ({ default: () => <div data-testid="fleet">fleet</div> }));
vi.mock("@/pages/DutyRoster", () => ({ default: () => <div data-testid="duty-roster">duty-roster</div> }));
vi.mock("@/pages/OPDModule", () => ({ default: () => <div data-testid="opd-module">opd-module</div> }));
vi.mock("@/pages/OPDAppointments", () => ({ default: () => <div data-testid="opd-appointments">opd-appointments</div> }));
vi.mock("@/pages/ReferralManagement", () => ({ default: () => <div data-testid="referral-management">referral-management</div> }));
vi.mock("@/pages/Finance", () => ({ default: () => <div data-testid="finance">finance</div> }));
vi.mock("@/pages/DashboardManagement", () => ({ default: () => <div data-testid="dashboard-management">dashboard-management</div> }));
vi.mock("@/pages/vendor-portal", () => ({ default: () => <div data-testid="vendor-portal">vendor-portal</div> }));
vi.mock("@/pages/crm/Leads", () => ({ default: () => <div data-testid="crm-leads">crm-leads</div> }));
vi.mock("@/pages/crm/Accounts", () => ({ default: () => <div data-testid="crm-accounts">crm-accounts</div> }));
vi.mock("@/pages/crm/AccountDetail", () => ({ default: () => <div data-testid="crm-account-detail">crm-account-detail</div> }));
vi.mock("@/pages/crm/Pipelines", () => ({ default: () => <div data-testid="crm-pipelines">crm-pipelines</div> }));
vi.mock("@/pages/crm/Deals", () => ({ default: () => <div data-testid="crm-deals">crm-deals</div> }));
vi.mock("@/pages/crm/Campaigns", () => ({ default: () => <div data-testid="crm-campaigns">crm-campaigns</div> }));
vi.mock("@/pages/crm/Proposals", () => ({ default: () => <div data-testid="crm-proposals">crm-proposals</div> }));
vi.mock("@/pages/crm/Onboarding", () => ({ default: () => <div data-testid="crm-onboarding">crm-onboarding</div> }));
vi.mock("@/pages/crm/CustomerHealth", () => ({ default: () => <div data-testid="crm-customer-health">crm-customer-health</div> }));
vi.mock("@/pages/crm/Partners", () => ({ default: () => <div data-testid="crm-partners">crm-partners</div> }));
vi.mock("@/pages/crm/Reports", () => ({ default: () => <div data-testid="crm-reports">crm-reports</div> }));

// QueryClientProvider stub — we don't need real react-query for routing tests.
vi.mock("@tanstack/react-query", () => ({
  QueryClient: class { constructor(_opts?: unknown) {} },
  QueryClientProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import App from "../App";

// Render App with a wouter memory router so we can drive the URL from the
// test and assert what the authenticated /login route actually resolves to,
// without touching window.location.
function renderRoutesAt(path: string) {
  const { hook, history } = memoryLocation({ path, record: true });
  const utils = render(
    <Router hook={hook}>
      <App />
    </Router>,
  );
  return { ...utils, history };
}

describe("Task #394 — authenticated /login bounces to the dashboard", () => {
  beforeEach(() => {
    // Reset URL so wouter's default browser hook (used by the inner Router
    // in App.tsx if it overrides) doesn't carry state across tests.
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    cleanup();
  });

  it("redirects an authenticated visitor from /login to / instead of NotFound", async () => {
    const { history, queryByTestId, findByTestId } = renderRoutesAt("/login");

    await findByTestId("dashboard");
    expect(queryByTestId("not-found")).toBeNull();
    expect(queryByTestId("login-page")).toBeNull();
    // memory history should show the redirect ended up on "/"
    await waitFor(() => {
      expect(history[history.length - 1]).toBe("/");
    });
  });

  it("honours a safe ?redirect= target on /login when authenticated", async () => {
    const { history, findByTestId, queryByTestId } = renderRoutesAt(
      "/login?redirect=%2Fadmin%2Fwebhooks",
    );

    await findByTestId("webhooks");
    expect(queryByTestId("not-found")).toBeNull();
    expect(queryByTestId("login-page")).toBeNull();
    await waitFor(() => {
      const last = history[history.length - 1];
      expect(last === "/admin/webhooks" || last?.startsWith("/admin/webhooks")).toBe(true);
    });
  });

  it("ignores an unsafe ?redirect= and falls back to /", async () => {
    const { history, findByTestId, queryByTestId } = renderRoutesAt(
      "/login?redirect=https%3A%2F%2Fevil.example",
    );

    await findByTestId("dashboard");
    expect(queryByTestId("not-found")).toBeNull();
    await waitFor(() => {
      expect(history[history.length - 1]).toBe("/");
    });
  });
});
