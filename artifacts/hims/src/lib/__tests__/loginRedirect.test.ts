import { describe, it, expect, beforeEach } from "vitest";
import {
  isSafeRedirectTarget,
  getSafeRedirectFromSearch,
  getCurrentInAppPath,
  buildLoginRedirectPath,
  isSafeVendorRedirectTarget,
  getSafeVendorRedirectFromSearch,
  getCurrentVendorInAppPath,
  buildVendorLoginRedirectPath,
} from "../loginRedirect";

// Task #385: when an admin lands on `/login` we want to send them back to
// the URL they were originally trying to reach. These helpers do the URL
// parsing/validation that lets us safely round-trip an in-app path through
// a `?redirect=` query param without opening up an open-redirect hole.

describe("isSafeRedirectTarget", () => {
  it("accepts ordinary in-app paths", () => {
    expect(isSafeRedirectTarget("/admin/webhooks")).toBe(true);
    expect(isSafeRedirectTarget("/admin/webhooks?tab=deliveries")).toBe(true);
    expect(isSafeRedirectTarget("/")).toBe(true);
    expect(isSafeRedirectTarget("/patients/42#vitals")).toBe(true);
  });

  it("rejects non-string and empty values", () => {
    expect(isSafeRedirectTarget(undefined)).toBe(false);
    expect(isSafeRedirectTarget(null)).toBe(false);
    expect(isSafeRedirectTarget(42 as unknown)).toBe(false);
    expect(isSafeRedirectTarget("")).toBe(false);
  });

  it("rejects targets that don't start with a single slash", () => {
    expect(isSafeRedirectTarget("admin/webhooks")).toBe(false);
    expect(isSafeRedirectTarget("../admin")).toBe(false);
  });

  it("rejects open-redirect attempts", () => {
    expect(isSafeRedirectTarget("//evil.example/admin")).toBe(false);
    expect(isSafeRedirectTarget("https://evil.example/admin")).toBe(false);
    expect(isSafeRedirectTarget("javascript:alert(1)")).toBe(false);
    expect(isSafeRedirectTarget("data:text/html,<script>")).toBe(false);
    // Some browsers normalise backslashes the wrong way.
    expect(isSafeRedirectTarget("/\\evil.example")).toBe(false);
    expect(isSafeRedirectTarget("/admin\\..\\evil")).toBe(false);
  });

  it("rejects /login itself to prevent post-login → /login loops", () => {
    expect(isSafeRedirectTarget("/login")).toBe(false);
    expect(isSafeRedirectTarget("/login?redirect=/admin")).toBe(false);
    expect(isSafeRedirectTarget("/login#anything")).toBe(false);
  });

  it("rejects absurdly long inputs", () => {
    expect(isSafeRedirectTarget("/" + "a".repeat(5000))).toBe(false);
  });
});

describe("getSafeRedirectFromSearch", () => {
  it("returns the redirect target when it's safe", () => {
    expect(getSafeRedirectFromSearch("?redirect=/admin/webhooks")).toBe("/admin/webhooks");
    expect(getSafeRedirectFromSearch("redirect=/admin/webhooks")).toBe("/admin/webhooks");
    expect(getSafeRedirectFromSearch("?foo=1&redirect=%2Fpatients%2F42")).toBe("/patients/42");
  });

  it("returns null for missing or unsafe redirects", () => {
    expect(getSafeRedirectFromSearch("")).toBeNull();
    expect(getSafeRedirectFromSearch(null)).toBeNull();
    expect(getSafeRedirectFromSearch(undefined)).toBeNull();
    expect(getSafeRedirectFromSearch("?foo=1")).toBeNull();
    expect(getSafeRedirectFromSearch("?redirect=https://evil.example")).toBeNull();
    expect(getSafeRedirectFromSearch("?redirect=//evil.example")).toBeNull();
    expect(getSafeRedirectFromSearch("?redirect=/login")).toBeNull();
  });
});

describe("buildLoginRedirectPath", () => {
  it("includes the redirect param for safe targets", () => {
    expect(buildLoginRedirectPath("/admin/webhooks")).toBe("/login?redirect=%2Fadmin%2Fwebhooks");
    expect(buildLoginRedirectPath("/patients/42?tab=visits")).toBe(
      "/login?redirect=%2Fpatients%2F42%3Ftab%3Dvisits",
    );
  });

  it("falls back to a bare /login when the target is missing or unsafe", () => {
    expect(buildLoginRedirectPath(null)).toBe("/login");
    expect(buildLoginRedirectPath(undefined)).toBe("/login");
    expect(buildLoginRedirectPath("")).toBe("/login");
    expect(buildLoginRedirectPath("//evil.example")).toBe("/login");
    expect(buildLoginRedirectPath("https://evil.example")).toBe("/login");
    expect(buildLoginRedirectPath("/login")).toBe("/login");
  });

  it("appends reason=expired when the option is provided", () => {
    const url = buildLoginRedirectPath("/admin/webhooks", { reason: "expired" });
    expect(url).toContain("reason=expired");
    expect(url).toContain("redirect=");
    expect(url).toMatch(/^\/login\?/);
  });

  it("includes only reason when there is no safe redirect target", () => {
    expect(buildLoginRedirectPath(null, { reason: "expired" })).toBe("/login?reason=expired");
    expect(buildLoginRedirectPath(undefined, { reason: "expired" })).toBe("/login?reason=expired");
  });

  it("omits reason when the option is not provided", () => {
    expect(buildLoginRedirectPath("/admin/webhooks")).not.toContain("reason=");
  });
});

describe("getCurrentInAppPath", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
  });

  it("returns the current pathname plus search/hash for protected routes", () => {
    window.history.replaceState({}, "", "/admin/webhooks?tab=deliveries");
    expect(getCurrentInAppPath()).toBe("/admin/webhooks?tab=deliveries");
  });

  it("returns null when the user is already on /login (no self-loops)", () => {
    window.history.replaceState({}, "", "/login?redirect=%2Fadmin");
    expect(getCurrentInAppPath()).toBeNull();
  });

  it("returns '/' for the bare root", () => {
    window.history.replaceState({}, "", "/");
    expect(getCurrentInAppPath()).toBe("/");
  });
});

// ---------------------------------------------------------------------------
// Vendor-portal variants (Task #897)
// ---------------------------------------------------------------------------

describe("isSafeVendorRedirectTarget", () => {
  it("accepts vendor-portal paths", () => {
    expect(isSafeVendorRedirectTarget("/vendor-portal")).toBe(true);
    expect(isSafeVendorRedirectTarget("/vendor-portal/purchase-orders")).toBe(true);
    expect(isSafeVendorRedirectTarget("/vendor-portal/purchase-orders/42")).toBe(true);
    expect(isSafeVendorRedirectTarget("/vendor-portal/profile?tab=settings")).toBe(true);
    expect(isSafeVendorRedirectTarget("/vendor-portal/dispatch-notes#recent")).toBe(true);
  });

  it("rejects /vendor-portal/login to prevent redirect loops", () => {
    expect(isSafeVendorRedirectTarget("/vendor-portal/login")).toBe(false);
    expect(isSafeVendorRedirectTarget("/vendor-portal/login?redirect=/vendor-portal")).toBe(false);
  });

  it("rejects admin routes — vendors must stay inside the vendor portal", () => {
    expect(isSafeVendorRedirectTarget("/")).toBe(false);
    expect(isSafeVendorRedirectTarget("/admin/webhooks")).toBe(false);
    expect(isSafeVendorRedirectTarget("/patients/42")).toBe(false);
    expect(isSafeVendorRedirectTarget("/settings")).toBe(false);
    expect(isSafeVendorRedirectTarget("/login")).toBe(false);
  });

  it("rejects open-redirect attempts (inherits base checks)", () => {
    expect(isSafeVendorRedirectTarget("//evil.example/vendor-portal")).toBe(false);
    expect(isSafeVendorRedirectTarget("https://evil.example/vendor-portal")).toBe(false);
    expect(isSafeVendorRedirectTarget("javascript:alert(1)")).toBe(false);
  });

  it("rejects non-string and empty values", () => {
    expect(isSafeVendorRedirectTarget(undefined)).toBe(false);
    expect(isSafeVendorRedirectTarget(null)).toBe(false);
    expect(isSafeVendorRedirectTarget("")).toBe(false);
  });
});

describe("getSafeVendorRedirectFromSearch", () => {
  it("returns the redirect target when it points inside the vendor portal", () => {
    expect(getSafeVendorRedirectFromSearch("?redirect=/vendor-portal/purchase-orders")).toBe(
      "/vendor-portal/purchase-orders",
    );
    expect(getSafeVendorRedirectFromSearch("redirect=%2Fvendor-portal%2Fprofile")).toBe(
      "/vendor-portal/profile",
    );
  });

  it("returns null for admin-route redirects", () => {
    expect(getSafeVendorRedirectFromSearch("?redirect=/admin/webhooks")).toBeNull();
    expect(getSafeVendorRedirectFromSearch("?redirect=/")).toBeNull();
  });

  it("returns null for missing or unsafe redirects", () => {
    expect(getSafeVendorRedirectFromSearch("")).toBeNull();
    expect(getSafeVendorRedirectFromSearch(null)).toBeNull();
    expect(getSafeVendorRedirectFromSearch(undefined)).toBeNull();
    expect(getSafeVendorRedirectFromSearch("?redirect=https://evil.example")).toBeNull();
    expect(getSafeVendorRedirectFromSearch("?redirect=/vendor-portal/login")).toBeNull();
  });
});

describe("buildVendorLoginRedirectPath", () => {
  it("includes the redirect param for safe vendor targets", () => {
    expect(buildVendorLoginRedirectPath("/vendor-portal/purchase-orders")).toBe(
      "/vendor-portal/login?redirect=%2Fvendor-portal%2Fpurchase-orders",
    );
    expect(buildVendorLoginRedirectPath("/vendor-portal/purchase-orders/42?tab=items")).toBe(
      "/vendor-portal/login?redirect=%2Fvendor-portal%2Fpurchase-orders%2F42%3Ftab%3Ditems",
    );
  });

  it("falls back to bare /vendor-portal/login when the target is missing or unsafe", () => {
    expect(buildVendorLoginRedirectPath(null)).toBe("/vendor-portal/login");
    expect(buildVendorLoginRedirectPath(undefined)).toBe("/vendor-portal/login");
    expect(buildVendorLoginRedirectPath("")).toBe("/vendor-portal/login");
    expect(buildVendorLoginRedirectPath("/admin/webhooks")).toBe("/vendor-portal/login");
    expect(buildVendorLoginRedirectPath("/vendor-portal/login")).toBe("/vendor-portal/login");
  });
});

describe("getCurrentVendorInAppPath", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
  });

  it("returns the current vendor-portal path with search/hash", () => {
    window.history.replaceState({}, "", "/vendor-portal/purchase-orders?status=pending");
    expect(getCurrentVendorInAppPath()).toBe("/vendor-portal/purchase-orders?status=pending");
  });

  it("returns null when on /vendor-portal/login (no self-loops)", () => {
    window.history.replaceState({}, "", "/vendor-portal/login");
    expect(getCurrentVendorInAppPath()).toBeNull();
  });

  it("returns null when on an admin route (outside vendor portal)", () => {
    window.history.replaceState({}, "", "/admin/webhooks");
    expect(getCurrentVendorInAppPath()).toBeNull();
  });

  it("returns /vendor-portal for the vendor root", () => {
    window.history.replaceState({}, "", "/vendor-portal");
    expect(getCurrentVendorInAppPath()).toBe("/vendor-portal");
  });
});
