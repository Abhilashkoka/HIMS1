/**
 * Shared types for CRM service callers.
 *
 * These mirror the platform's auth context: every CRM service takes a
 * `CrmActor` describing who is making the call (org / branch / role) so the
 * services can scope writes correctly without re-deriving it from request
 * objects.
 */
export interface CrmActor {
  userId: number;
  orgId: number;
  branchId?: number | null;
  role?: string | null;
}

/** Roles that bypass branch filters (HQ-wide visibility). */
export const HQ_ROLES = ["super_admin", "org_admin", "hq_manager"] as const;

export function isHqRole(role: string | null | undefined): boolean {
  return !!role && (HQ_ROLES as readonly string[]).includes(role);
}

/**
 * Standard CRM error envelope. Service-layer functions that may fail in
 * predictable ways (validation, not-found, authorization, conflict)
 * should return this shape rather than throwing raw errors that could
 * leak internals to API callers.
 *
 * Codes used:
 *   - "not_found"            row missing or filtered out by branch scope
 *   - "validation"           caller-supplied input invalid
 *   - "branch_forbidden"     row exists but actor cannot see it
 *   - "conflict"             unique-key / state-machine violation
 *   - "internal"             unexpected — log + retry
 */
export type CrmServiceError = {
  success: false;
  error: string;
  code: "not_found" | "validation" | "branch_forbidden" | "conflict" | "internal";
};

export type CrmServiceOk<T> = { success: true; data: T };

export type CrmServiceResult<T> = CrmServiceOk<T> | CrmServiceError;

export function ok<T>(data: T): CrmServiceOk<T> {
  return { success: true, data };
}

export function err(
  message: string,
  code: CrmServiceError["code"] = "internal",
): CrmServiceError {
  return { success: false, error: message, code };
}

/**
 * Wrap a throwing async service body and convert raw errors into the
 * standard CRM envelope. The service body should still throw rich
 * diagnostic Errors internally; this helper classifies them by message
 * heuristics into one of the envelope codes so API callers see a stable
 * `{ success, error, code }` contract instead of leaking DB / FK details.
 *
 * Use this at the public entry point of every CRM service operation that
 * may fail in a caller-visible way. Internal helpers (used only by the
 * scheduler / other services) can keep throwing — they have no public
 * contract to honour.
 */
export async function runCrmOp<T>(
  fn: () => Promise<T>,
): Promise<CrmServiceResult<T>> {
  try {
    return ok(await fn());
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const lower = msg.toLowerCase();
    let code: CrmServiceError["code"] = "internal";
    if (lower.includes("not found")) code = "not_found";
    else if (
      lower.includes("already") ||
      lower.includes("duplicate") ||
      lower.includes("unique") ||
      lower.includes("conflict") ||
      lower.includes("cannot launch")
    ) {
      code = "conflict";
    } else if (
      lower.includes("invalid") ||
      lower.includes("must") ||
      lower.includes("required") ||
      lower.includes("does not belong") ||
      lower.includes("belongs to pipeline")
    ) {
      code = "validation";
    } else if (
      lower.includes("forbidden") ||
      lower.includes("not allowed") ||
      lower.includes("permission")
    ) {
      code = "branch_forbidden";
    }
    return err(msg, code);
  }
}
