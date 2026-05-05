// Helpers for the "send the user back where they were going" login flow.
//
// When a user lands on a login page (whether by typing it, following a logout
// link, or being kicked out by a session expiry) we want to remember the URL
// they were originally trying to reach and send them there after they sign in.
// We use a `?redirect=<in-app path>` query param so the intent survives full
// page reloads and is bookmarkable.
//
// All helpers here treat the redirect target strictly as an *in-app* path
// (relative to wouter's base) so we never round-trip an off-site URL through
// our auth flow. That keeps us safe from open-redirect attacks like
// `/login?redirect=https://evil.example` or `/login?redirect=//evil.example`.
//
// The vendor portal has its own login page at `/vendor-portal/login` with a
// parallel set of helpers (`*Vendor*`) that additionally constrain the
// redirect target to paths inside `/vendor-portal/` so vendors can never be
// bounced to admin routes.

/** wouter is configured with this same base in App.tsx. */
export const ROUTER_BASE = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");

/**
 * Decide whether the given value is safe to use as a post-login redirect
 * target. Only same-app, single-leading-slash paths are accepted. This
 * intentionally rejects:
 *   - non-strings / empty strings
 *   - protocol-relative URLs (`//evil.example/...`)
 *   - absolute URLs (`https://...`, `javascript:...`)
 *   - backslash-prefixed paths that some browsers normalise weirdly
 *   - the login route itself, to prevent post-login → /login → loop
 */
export function isSafeRedirectTarget(target: unknown): target is string {
  if (typeof target !== "string") return false;
  if (target.length === 0 || target.length > 2048) return false;
  if (!target.startsWith("/")) return false;
  if (target.startsWith("//")) return false;
  if (target.includes("\\")) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false;
  // Strip query/hash before comparing to avoid `/login?x=1` slipping through.
  const pathOnly = target.split(/[?#]/, 1)[0];
  if (pathOnly === "/login") return false;
  return true;
}

/**
 * Pull the `redirect` query param out of a search string (with or without a
 * leading `?`) and return it only if it passes `isSafeRedirectTarget`.
 */
export function getSafeRedirectFromSearch(search: string | null | undefined): string | null {
  if (!search) return null;
  const qs = search.startsWith("?") ? search.slice(1) : search;
  if (!qs) return null;
  let target: string | null;
  try {
    target = new URLSearchParams(qs).get("redirect");
  } catch {
    return null;
  }
  if (!target) return null;
  return isSafeRedirectTarget(target) ? target : null;
}

/**
 * Convert `window.location` into the in-app path that wouter would produce
 * for the same URL (i.e. with the router base stripped). Returns null when
 * the user is already on `/login` so we never capture login-as-its-own-target.
 */
export function getCurrentInAppPath(): string | null {
  if (typeof window === "undefined") return null;
  let path = window.location.pathname || "/";
  if (ROUTER_BASE && path.startsWith(ROUTER_BASE)) {
    path = path.slice(ROUTER_BASE.length) || "/";
  }
  if (!path.startsWith("/")) path = "/" + path;
  if (path === "/login") return null;
  const search = window.location.search || "";
  const hash = window.location.hash || "";
  return `${path}${search}${hash}`;
}

/**
 * Build the in-app `/login` path, optionally embedding a `?redirect=` param
 * when the supplied target is safe and a `?reason=` param when provided.
 */
export function buildLoginRedirectPath(
  target: string | null | undefined,
  options?: { reason?: string },
): string {
  const params = new URLSearchParams();
  if (target && isSafeRedirectTarget(target)) {
    params.set("redirect", target);
  }
  if (options?.reason) {
    params.set("reason", options.reason);
  }
  const qs = params.toString();
  return qs ? `/login?${qs}` : "/login";
}

// ---------------------------------------------------------------------------
// Vendor-portal variants
// ---------------------------------------------------------------------------

const VENDOR_PREFIX = "/vendor-portal";
const VENDOR_LOGIN_PATH = "/vendor-portal/login";

/**
 * Stricter variant of `isSafeRedirectTarget` for the vendor portal.
 * In addition to all the base checks it requires the path to stay inside
 * `/vendor-portal/` and rejects the vendor login route itself to prevent
 * redirect loops.
 */
export function isSafeVendorRedirectTarget(target: unknown): target is string {
  if (!isSafeRedirectTarget(target)) return false;
  const pathOnly = (target as string).split(/[?#]/, 1)[0];
  if (pathOnly === VENDOR_LOGIN_PATH) return false;
  if (pathOnly !== VENDOR_PREFIX && !pathOnly.startsWith(VENDOR_PREFIX + "/")) return false;
  return true;
}

/**
 * Pull the `redirect` query param and return it only if it passes
 * `isSafeVendorRedirectTarget`.
 */
export function getSafeVendorRedirectFromSearch(search: string | null | undefined): string | null {
  if (!search) return null;
  const qs = search.startsWith("?") ? search.slice(1) : search;
  if (!qs) return null;
  let target: string | null;
  try {
    target = new URLSearchParams(qs).get("redirect");
  } catch {
    return null;
  }
  if (!target) return null;
  return isSafeVendorRedirectTarget(target) ? target : null;
}

/**
 * Capture the current browser URL as an in-app vendor-portal path.
 * Returns `null` when the user is already on `/vendor-portal/login` (no
 * self-loops) or when the current path is outside the vendor portal.
 */
export function getCurrentVendorInAppPath(): string | null {
  if (typeof window === "undefined") return null;
  let path = window.location.pathname || "/";
  if (ROUTER_BASE && path.startsWith(ROUTER_BASE)) {
    path = path.slice(ROUTER_BASE.length) || "/";
  }
  if (!path.startsWith("/")) path = "/" + path;
  if (path === VENDOR_LOGIN_PATH) return null;
  if (path !== VENDOR_PREFIX && !path.startsWith(VENDOR_PREFIX + "/")) return null;
  const search = window.location.search || "";
  const hash = window.location.hash || "";
  return `${path}${search}${hash}`;
}

/**
 * Build the in-app `/vendor-portal/login` path, optionally embedding a
 * `?redirect=` param when the supplied target is safe for the vendor portal.
 */
export function buildVendorLoginRedirectPath(target: string | null | undefined): string {
  if (target && isSafeVendorRedirectTarget(target)) {
    return `${VENDOR_LOGIN_PATH}?redirect=${encodeURIComponent(target)}`;
  }
  return VENDOR_LOGIN_PATH;
}
