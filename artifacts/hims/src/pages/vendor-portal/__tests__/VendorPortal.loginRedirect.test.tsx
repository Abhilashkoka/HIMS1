import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor } from "@testing-library/react";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";

// Task #394 follow-up (#947): when a vendor who is already signed in revisits
// `/vendor-portal/login`, bounce them to the vendor dashboard instead of
// rendering the sign-in form again. Mirrors the admin-side fix in App.tsx.

vi.mock("@/contexts/VendorAuthContext", () => ({
  VendorAuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useVendorAuth: () => ({ isAuthenticated: true, isLoading: false }),
}));

vi.mock("@/components/vendor-portal/VendorLayout", () => ({
  VendorLayout: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="vendor-layout">{children}</div>
  ),
}));

vi.mock("../VendorLogin", () => ({
  default: () => <div data-testid="vendor-login">vendor-login</div>,
}));
vi.mock("../VendorAcceptInvite", () => ({
  default: () => <div data-testid="vendor-accept-invite">vendor-accept-invite</div>,
}));
vi.mock("../VendorDashboard", () => ({
  default: () => <div data-testid="vendor-dashboard">vendor-dashboard</div>,
}));
vi.mock("../VendorPurchaseOrders", () => ({
  default: () => <div data-testid="vendor-purchase-orders">vendor-purchase-orders</div>,
}));
vi.mock("../VendorPODetail", () => ({
  default: () => <div data-testid="vendor-po-detail">vendor-po-detail</div>,
}));
vi.mock("../VendorQRGenerator", () => ({
  default: () => <div data-testid="vendor-qr">vendor-qr</div>,
}));
vi.mock("../VendorDispatchNotes", () => ({
  default: () => <div data-testid="vendor-dispatch-notes">vendor-dispatch-notes</div>,
}));
vi.mock("../VendorProfile", () => ({
  default: () => <div data-testid="vendor-profile">vendor-profile</div>,
}));

import VendorPortal from "../index";

function renderAt(path: string) {
  const { hook, history } = memoryLocation({ path, record: true });
  const utils = render(
    <Router hook={hook}>
      <VendorPortal />
    </Router>,
  );
  return { ...utils, history };
}

describe("VendorPortal — authenticated /vendor-portal/login bounces to the vendor dashboard", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    cleanup();
  });

  it("redirects an authenticated vendor from /vendor-portal/login to /vendor-portal", async () => {
    const { history, queryByTestId, findByTestId } = renderAt("/vendor-portal/login");

    await findByTestId("vendor-dashboard");
    expect(queryByTestId("vendor-login")).toBeNull();
    await waitFor(() => {
      expect(history[history.length - 1]).toBe("/vendor-portal");
    });
  });

  it("honours a safe ?redirect= param on /vendor-portal/login for an authenticated vendor", async () => {
    const { history, findByTestId } = renderAt(
      "/vendor-portal/login?redirect=%2Fvendor-portal%2Fpurchase-orders",
    );

    await findByTestId("vendor-purchase-orders");
    await waitFor(() => {
      expect(history[history.length - 1]).toBe("/vendor-portal/purchase-orders");
    });
  });

  it("ignores an admin-route ?redirect= and falls back to /vendor-portal", async () => {
    const { history, findByTestId } = renderAt(
      "/vendor-portal/login?redirect=%2Fadmin%2Fwebhooks",
    );

    await findByTestId("vendor-dashboard");
    await waitFor(() => {
      expect(history[history.length - 1]).toBe("/vendor-portal");
    });
  });

  it("still renders /vendor-portal/accept-invite for an authenticated vendor", async () => {
    const { findByTestId, queryByTestId } = renderAt(
      "/vendor-portal/accept-invite?token=abc123",
    );

    await findByTestId("vendor-accept-invite");
    expect(queryByTestId("vendor-dashboard")).toBeNull();
  });

  it("renders the vendor dashboard for an authenticated vendor on /vendor-portal", async () => {
    const { findByTestId, queryByTestId } = renderAt("/vendor-portal");

    await findByTestId("vendor-dashboard");
    expect(queryByTestId("vendor-login")).toBeNull();
  });
});
