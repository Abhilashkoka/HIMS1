import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, act, cleanup } from "@testing-library/react";
import { VendorAuthProvider, useVendorAuth } from "../VendorAuthContext";

// Task #1037: the vendor auth context now mirrors the admin AuthContext's
// inactivity timer. After 30 minutes with no qualifying interaction the vendor
// is signed out via `logout({ keepIntent: true })`, which preserves the page
// they were on as a `?redirect=` param so they land back on it after signing in.

const INACTIVITY_TIMEOUT = 30 * 60 * 1000;

function Probe() {
  const { isAuthenticated } = useVendorAuth();
  return <div data-testid="auth">{isAuthenticated ? "yes" : "no"}</div>;
}

function seedVendorSession() {
  localStorage.setItem("vendor_portal_token", "vtoken");
  localStorage.setItem(
    "vendor_portal_user",
    JSON.stringify({
      id: 1,
      name: "Acme Supplies",
      email: "vendor@example.com",
      role: "vendor_admin",
      vendor_name: "Acme",
      vendor_id: 9,
    }),
  );
}

describe("VendorAuthContext — inactivity timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    window.history.replaceState({}, "", "/vendor-portal/purchase-orders");
  });

  afterEach(() => {
    cleanup();
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    localStorage.clear();
  });

  it("logs the vendor out after the inactivity timeout, preserving the current page", () => {
    seedVendorSession();
    const { getByTestId } = render(
      <VendorAuthProvider>
        <Probe />
      </VendorAuthProvider>,
    );

    expect(getByTestId("auth").textContent).toBe("yes");

    act(() => {
      vi.advanceTimersByTime(INACTIVITY_TIMEOUT);
    });

    expect(getByTestId("auth").textContent).toBe("no");
    expect(localStorage.getItem("vendor_portal_token")).toBeNull();
    expect(window.location.pathname).toBe("/vendor-portal/login");
    const redirect = new URLSearchParams(window.location.search).get("redirect");
    expect(redirect).toBe("/vendor-portal/purchase-orders");
  });

  it("does not log the vendor out before the timeout elapses", () => {
    seedVendorSession();
    const { getByTestId } = render(
      <VendorAuthProvider>
        <Probe />
      </VendorAuthProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(INACTIVITY_TIMEOUT - 1000);
    });

    expect(getByTestId("auth").textContent).toBe("yes");
    expect(window.location.pathname).toBe("/vendor-portal/purchase-orders");
  });

  it("resets the countdown on user interaction", () => {
    seedVendorSession();
    const { getByTestId } = render(
      <VendorAuthProvider>
        <Probe />
      </VendorAuthProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(INACTIVITY_TIMEOUT - 1000);
      window.dispatchEvent(new Event("keydown"));
    });

    // The interaction re-armed the timer, so the original deadline passes
    // without a logout.
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(getByTestId("auth").textContent).toBe("yes");

    // A fresh full timeout from the interaction still logs out.
    act(() => {
      vi.advanceTimersByTime(INACTIVITY_TIMEOUT);
    });
    expect(getByTestId("auth").textContent).toBe("no");
    expect(window.location.pathname).toBe("/vendor-portal/login");
  });

  it("does not arm a timer when there is no vendor session", () => {
    const { getByTestId } = render(
      <VendorAuthProvider>
        <Probe />
      </VendorAuthProvider>,
    );

    expect(getByTestId("auth").textContent).toBe("no");

    act(() => {
      vi.advanceTimersByTime(INACTIVITY_TIMEOUT * 2);
    });

    expect(getByTestId("auth").textContent).toBe("no");
    expect(window.location.pathname).toBe("/vendor-portal/purchase-orders");
  });
});
