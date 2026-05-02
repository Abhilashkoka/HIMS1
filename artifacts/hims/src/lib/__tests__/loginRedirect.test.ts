import { describe, it, expect, beforeEach } from "vitest";
import {
  isSafeRedirectTarget,
  getSafeRedirectFromSearch,
  getCurrentInAppPath,
  buildLoginRedirectPath,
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
