// Helpers for the "send the admin back where they were going" login flow.
//
// When an admin lands on `/login` (whether by typing it, following a logout
// link, or being kicked out by a session expiry) we want to remember the URL
// they were originally trying to reach and send them there after they sign in.
// We use a `?redirect=<in-app path>` query param so the intent survives full
// page reloads and is bookmarkable.
//
// All helpers here treat the redirect target strictly as an *in-app* path
// (relative to wouter's base) so we never round-trip an off-site URL through
// our auth flow. That keeps us safe from open-redirect attacks like
// `/login?redirect=https://evil.example` or `/login?redirect=//evil.example`.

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
 * when the supplied target is safe.
 */
export function buildLoginRedirectPath(target: string | null | undefined): string {
  if (target && isSafeRedirectTarget(target)) {
    return `/login?redirect=${encodeURIComponent(target)}`;
  }
  return "/login";
}
