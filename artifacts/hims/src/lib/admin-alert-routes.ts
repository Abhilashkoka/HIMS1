/**
 * Central registry mapping admin alert `code` values (produced by the API
 * in `artifacts/api-server/src/services/admin-alerts.ts`) to a destination
 * route within the HIMS app where an admin can act on the alert.
 *
 * To add a new clickable alert: add an entry below keyed by the alert code,
 * either as a static path string or as a function that derives the path
 * from the alert payload.
 *
 * If a code is not in this registry, the resolver falls back to a
 * `remediationUrl` field on the alert's payload (when present), so a new
 * API-side alert producer can opt in by including that field without
 * requiring a frontend change.
 */

export type AdminAlertRouteResolver =
  | string
  | ((payload: Record<string, unknown>) => string | null | undefined);

export const ADMIN_ALERT_ROUTES: Record<string, AdminAlertRouteResolver> = {
  "webhook.delivery_body.stall_count_24h": "/admin?tab=purger-digest",
  ot_rooms_unassigned_branch: payload => {
    const rooms = Array.isArray(payload.rooms) ? payload.rooms : [];
    const ids = rooms
      .map(r => {
        if (r && typeof r === "object" && "id" in r) {
          const id = (r as { id: unknown }).id;
          const n = typeof id === "number" ? id : Number(id);
          return Number.isFinite(n) ? n : null;
        }
        return null;
      })
      .filter((n): n is number => n !== null);
    if (ids.length === 0) return "/operation-theater";
    return `/operation-theater?highlight=${ids.join(",")}`;
  },
};

function isSafeInternalPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    path.startsWith("/") &&
    !path.startsWith("//")
  );
}

export function getAdminAlertRoute(alert: {
  code: string;
  payload?: Record<string, unknown> | null;
}): string | null {
  const resolver = ADMIN_ALERT_ROUTES[alert.code];
  const payload = alert.payload ?? {};
  if (resolver) {
    const path = typeof resolver === "function" ? resolver(payload) : resolver;
    if (isSafeInternalPath(path)) return path;
  }
  const fallback = payload.remediationUrl;
  if (isSafeInternalPath(fallback)) return fallback;
  return null;
}
