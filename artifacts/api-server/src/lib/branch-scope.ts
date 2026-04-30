import { sql, type SQL, type AnyColumn } from "drizzle-orm";
import type { Request, Response } from "express";

export type BranchScope = number[] | null;

/**
 * Resolve the effective branch scope for the current request.
 *  - org_admin / super_admin → null  (all branches)
 *  - middleware populated `req.allowedBranchIds` → use as-is
 *  - else fall back to JWT branchId (single-branch user)
 *  - else empty array (deny-all)
 */
export function resolveRequestBranchScope(req: Request): BranchScope {
  const u = (req as any).user;
  if (!u) return [];
  if (u.role === "org_admin" || u.role === "super_admin") return null;
  const scope = (req as any).allowedBranchIds as BranchScope | undefined;
  if (scope === null) return null;
  if (Array.isArray(scope)) return scope;
  return u.branchId ? [u.branchId] : [];
}

/**
 * Build a raw-SQL branch filter clause for `pool.query` style code.
 *   const bf = branchFilterRaw(req, "v", paramOffset);
 *   sql += ` AND ${bf.clause}`;
 *   params.push(...bf.params);
 *   nextParamIndex = bf.nextParam;
 *
 * Falls back to "1=1" for org/super admins or when scope === null.
 * Returns "FALSE" if the user has no allowed branches.
 */
export function branchFilterRaw(
  req: Request,
  alias = "",
  paramOffset = 1,
  column = "branch_id",
): { clause: string; params: any[]; nextParam: number } {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return { clause: "1=1", params: [], nextParam: paramOffset };
  const col = alias ? `${alias}.${column}` : column;
  if (scope.length === 0) return { clause: "FALSE", params: [], nextParam: paramOffset };
  return {
    clause: `${col} = ANY($${paramOffset}::int[])`,
    params: [scope],
    nextParam: paramOffset + 1,
  };
}

export function isAllBranches(scope: BranchScope): boolean {
  return scope === null;
}

export function branchScopeWhere(column: AnyColumn, scope: BranchScope): SQL | undefined {
  if (scope === null) return undefined;
  if (scope.length === 0) return sql`FALSE`;
  if (scope.length === 1) return sql`${column} = ${scope[0]}`;
  return sql`${column} = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
}

export function branchScopeWhereNullable(column: AnyColumn, scope: BranchScope): SQL | undefined {
  if (scope === null) return undefined;
  if (scope.length === 0) return sql`${column} IS NULL`;
  if (scope.length === 1) return sql`(${column} IS NULL OR ${column} = ${scope[0]})`;
  return sql`(${column} IS NULL OR ${column} = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[]))`;
}

/**
 * Build a Drizzle `sql` fragment that filters a raw (aliased) column by the
 * caller's branch scope. Returns `undefined` for org/super admins so callers
 * can simply drop the clause when there's nothing to filter on.
 *
 *   const bf = branchScopeSql(scope, "fa.branch_id");
 *   if (bf) conds.push(bf);
 */
export function branchScopeSql(scope: BranchScope, columnExpr: string): SQL | undefined {
  if (scope === null) return undefined;
  if (scope.length === 0) return sql`FALSE`;
  return sql`${sql.raw(columnExpr)} = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
}

export function branchScopeRawClause(scope: BranchScope, columnExpr = "branch_id"): string {
  if (scope === null) return "TRUE";
  if (scope.length === 0) return "FALSE";
  const ids = scope.map(n => Number(n)).filter(n => Number.isFinite(n));
  if (ids.length === 0) return "FALSE";
  return `${columnExpr} = ANY(ARRAY[${ids.join(",")}]::int[])`;
}

export function isBranchAllowed(scope: BranchScope, branchId: number | null | undefined): boolean {
  if (scope === null) return true;
  if (branchId == null) return false;
  return scope.includes(Number(branchId));
}

/**
 * Parse and validate a `branchId` query-string filter against the caller's
 * branch scope. Policy applied uniformly across inventory list endpoints:
 *   - missing/empty   → returns `{ ok: true, branchId: undefined }` (no filter)
 *   - non-numeric     → 400 "Invalid branchId"
 *   - out-of-scope    → 403 "Access to this branch is not permitted"
 *   - in-scope or admin → returns `{ ok: true, branchId: <number> }`
 *
 * On 400/403 the response is already sent and `{ ok: false }` is returned;
 * the caller must `return` immediately.
 */
export function parseBranchIdQuery(
  req: Request, res: Response, scope: BranchScope,
): { ok: true; branchId: number | undefined } | { ok: false } {
  const raw = req.query.branchId;
  if (raw === undefined || raw === null || raw === "") return { ok: true, branchId: undefined };
  // Reject array inputs (e.g. `?branchId=1&branchId=2`) explicitly: silently
  // dropping them would behave as "no filter" and bypass branch isolation.
  if (Array.isArray(raw)) {
    res.status(400).json({ error: "Invalid branchId" });
    return { ok: false };
  }
  // Strict integer: reject partial-numeric strings ("1abc"), whitespace,
  // floats, and non-positive ids. Only ASCII digits accepted.
  const s = typeof raw === "string" ? raw : String(raw);
  if (!/^[0-9]+$/.test(s)) {
    res.status(400).json({ error: "Invalid branchId" });
    return { ok: false };
  }
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
    res.status(400).json({ error: "Invalid branchId" });
    return { ok: false };
  }
  if (!isBranchAllowed(scope, n)) {
    res.status(403).json({
      error: "Access to this branch is not permitted",
      branchId: n,
      allowedBranchIds: scope,
    });
    return { ok: false };
  }
  return { ok: true, branchId: n };
}

/**
 * Combine `resolveRequestBranchScope` with the `?branchId=N` query-param
 * policy in one call. Returns the effective scope to apply on a list endpoint:
 *   - no `?branchId` → caller's full scope
 *   - valid in-scope `?branchId=N` → single-branch scope `[N]`
 *   - invalid (non-numeric) → 400 (already sent), `{ ok: false }`
 *   - out-of-scope         → 403 (already sent), `{ ok: false }`
 *
 * Use everywhere a list endpoint would call `resolveRequestBranchScope` so
 * the optional `?branchId` filter behaves identically across the API.
 */
export function resolveScopeWithQuery(
  req: Request, res: Response,
): { ok: true; scope: BranchScope } | { ok: false } {
  const scope = resolveRequestBranchScope(req);
  const parsed = parseBranchIdQuery(req, res, scope);
  if (!parsed.ok) return { ok: false };
  if (parsed.branchId !== undefined) return { ok: true, scope: [parsed.branchId] };
  return { ok: true, scope };
}

/**
 * Resolve the concrete branch_id this caller is writing to, with strict tenant
 * tagging. Branch-scoped users always use their JWT branch (any body override
 * would be a branch-injection attempt and is ignored). Org/super admins may
 * pass an explicit body branchId; if neither is available a 400 is emitted.
 *
 * Returns null AFTER writing a 4xx response, so callers MUST early-return
 * when the result is null:
 *
 *   const branchId = requireUserBranchId(req, res, req.body.branch_id);
 *   if (branchId === null) return;
 *
 * Replaces the legacy per-file `getUserBranchId(...) || 1` pattern that
 * silently tagged writes to branch 1.
 */
export function requireUserBranchId(
  req: Request,
  res: Response,
  bodyBranchId?: any,
): number | null {
  const u = (req as any).user;
  if (!u) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  const isAdmin = u.role === "org_admin" || u.role === "super_admin";
  const body = bodyBranchId != null ? Number(bodyBranchId) : NaN;
  const bodyValid = Number.isFinite(body) && body > 0;

  // Admins may target any branch via body, else default to their JWT branch.
  if (isAdmin) {
    if (bodyValid) return body;
    if (typeof u.branchId === "number") return u.branchId;
    res.status(400).json({ error: "branchId is required" });
    return null;
  }

  // Non-admins: never let an arbitrary body branchId through.
  // Common case: user has a JWT branchId — silently force to that (the body
  // value is ignored, so spoofing has no effect and the write is tagged
  // correctly). This preserves the documented "branch users can't spoof"
  // contract without rejecting otherwise-valid forms that happen to ship a
  // stale branchId.
  if (typeof u.branchId === "number") return u.branchId;

  // Edge case: non-admin with no JWT branchId (e.g. multi-branch role from
  // RBAC). Use req.allowedBranchIds (populated by attachBranchScope) to
  // validate the body branchId. Fail closed if scope is unknown/empty.
  const scope = (req as any).allowedBranchIds as BranchScope | undefined;
  if (scope === null) {
    // All-branches (unusual for a non-admin); accept body if present.
    if (bodyValid) return body;
    res.status(400).json({ error: "branchId is required" });
    return null;
  }
  if (Array.isArray(scope) && scope.length > 0) {
    if (bodyValid) {
      if (!scope.includes(body)) {
        res.status(403).json({
          error: "Access to this branch is not permitted",
          branchId: body,
          allowedBranchIds: scope,
        });
        return null;
      }
      return body;
    }
    if (scope.length === 1) return scope[0];
    res.status(400).json({ error: "branchId is required" });
    return null;
  }
  res.status(403).json({ error: "Branch scope unavailable for this user" });
  return null;
}

/**
 * Resolve the write branch_id for a row that lives in a table treated as an
 * **org-wide shared catalog** (per task #115: hr_designations, hr_leave_types,
 * hr_shifts). The caller may pass `scope: "org"` in the request body to opt
 * into publishing a row with `branch_id = NULL` (visible to every branch),
 * but only org_admin / super_admin are allowed to do so. Any other role that
 * passes `scope: "org"` is rejected with 403, preserving the existing
 * per-branch isolation for branch-scoped users.
 *
 * Returns `{ ok: true, branchId }` where `branchId` is either NULL (org-wide)
 * or a concrete number (branch-owned). On 4xx the response is already sent
 * and `{ ok: false }` is returned; the caller MUST early-return.
 */
export function requireSharedCatalogBranchId(
  req: Request,
  res: Response,
  bodyBranchId?: any,
  bodyScope?: any,
): { ok: true; branchId: number | null } | { ok: false } {
  const u = (req as any).user;
  if (!u) {
    res.status(401).json({ error: "Authentication required" });
    return { ok: false };
  }
  if (bodyScope === "org") {
    if (u.role !== "org_admin" && u.role !== "super_admin") {
      res.status(403).json({
        error: "Only org_admin or super_admin may publish org-wide rows",
      });
      return { ok: false };
    }
    return { ok: true, branchId: null };
  }
  // Default behaviour: pin to caller's branch, identical to other HR writes.
  const bid = requireUserBranchId(req, res, bodyBranchId);
  if (bid === null) return { ok: false };
  return { ok: true, branchId: bid };
}

import { db, patientsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { assertBranchAllowed } from "../middleware/require-permission";

/**
 * Verify that the caller may operate on records belonging to a given patient,
 * by checking the patient's `registration_branch_id` against the request scope.
 * Sends 404/403 and returns false if disallowed; returns true otherwise.
 *
 * For org_admin/super_admin (scope === null) → always true (no DB hit).
 * Patients with NULL `registration_branch_id` (legacy) are treated as allowed.
 */
export async function patientInScope(req: Request, res: Response, patientId: number | string): Promise<boolean> {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return true;
  const id = Number(patientId);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid patientId" }); return false; }
  const [p] = await db.select({ b: patientsTable.registrationBranchId }).from(patientsTable).where(eq(patientsTable.id, id));
  if (!p) { res.status(404).json({ error: "Patient not found" }); return false; }
  if (p.b == null) return true;
  if (!isBranchAllowed(scope, p.b)) { res.status(403).json({ error: "Patient is in another branch" }); return false; }
  return true;
}

/**
 * Verify caller may operate on records keyed by an IPD admission id.
 * Resolves admission → patient → registration_branch_id and applies branch scope.
 * Returns true / false; on false sends a 404 (not found) or 403 (other branch).
 */
export async function admissionInScope(req: Request, res: Response, admissionId: number | string): Promise<boolean> {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return true;
  const id = Number(admissionId);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid admissionId" }); return false; }
  const r = await db.execute(sql`
    SELECT a.branch_id, p.registration_branch_id
    FROM ipd_admissions a
    LEFT JOIN patients p ON p.id = a.patient_id
    WHERE a.id = ${id}
  `);
  if (!r.rows[0]) { res.status(404).json({ error: "Admission not found" }); return false; }
  const row = r.rows[0] as any;
  const aBranch = row.branch_id as number | null;
  const pBranch = row.registration_branch_id as number | null;
  // Prefer admission branch; fall back to patient registration branch
  const effective = aBranch ?? pBranch;
  if (effective == null) return true;
  if (!isBranchAllowed(scope, effective)) { res.status(403).json({ error: "Admission is in another branch" }); return false; }
  return true;
}

/**
 * Verify that a referenced HR config row (designations / leave types / shifts)
 * is in scope for the caller. These three masters are org-wide shared catalogs
 * (task #115): a NULL `branch_id` means visible to every branch, a concrete
 * `branch_id` means owned by that branch and visible only to that branch (and
 * to org/super admins). On a write that takes one of these as a foreign key,
 * we must reject ids that point at another branch's row — otherwise a
 * branch-A user could submit a branch-B-owned `shiftId` / `leaveTypeId` /
 * `designationId` and the resulting row would be created (then invisible to
 * the branch-A UI).
 *
 * - `id` null/undefined → returns true (caller chose not to set the FK)
 * - row missing → 404 + false
 * - row branch is NULL → true (org-wide)
 * - org/super admin → true
 * - row branch in caller scope → true
 * - else → 404 + false (deny existence to other branches, matching what they
 *   would see in their own list endpoints)
 *
 * Sends the response on failure, so callers MUST early-return when result is
 * false.
 */
export async function assertHrConfigInScope(
  req: Request,
  res: Response,
  table: "hr_designations" | "hr_leave_types" | "hr_shifts",
  id: unknown,
): Promise<boolean> {
  if (id === null || id === undefined) return true;
  const numId = typeof id === "number" ? id : Number(id);
  if (!Number.isFinite(numId) || numId <= 0 || !Number.isInteger(numId)) {
    res.status(400).json({ error: "Invalid HR config id" });
    return false;
  }
  const r = await db.execute(sql`SELECT branch_id FROM ${sql.identifier(table)} WHERE id = ${numId}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Referenced HR config not found" }); return false; }
  const rowBranch = (r.rows[0] as any).branch_id as number | null;
  if (rowBranch == null) return true;
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return true;
  if (!isBranchAllowed(scope, rowBranch)) {
    res.status(404).json({ error: "Referenced HR config not found" });
    return false;
  }
  return true;
}

/**
 * Load `branch_id` for a record by primary key from `table` and apply
 * `assertBranchAllowed`. Returns true if the caller may operate on it,
 * otherwise sends a 403/404 response and returns false.
 *
 * Use immediately after entering a write handler that mutates a TPA-related
 * row by ID, to prevent IDOR-style cross-branch writes.
 */
export async function assertEntityBranchAllowed(
  req: Request,
  res: Response,
  table: "preauth_requests" | "insurance_bills" | "bill_non_payables" | "preauth_queries" | "preauth_documents" | "bill_items" | "claim_submissions" | "claim_queries" | "claim_disputes" | "claim_settlements" | "claim_document_checklist",
  id: number | string,
  opts: { allowNull?: boolean } = { allowNull: false },
): Promise<boolean> {
  const numId = Number(id);
  if (!Number.isFinite(numId)) {
    res.status(400).json({ error: "Invalid id" });
    return false;
  }
  let branchId: number | null = null;
  switch (table) {
    case "preauth_requests":
    case "insurance_bills":
    case "bill_non_payables":
    case "claim_submissions": {
      const r = await db.execute(sql`SELECT branch_id FROM ${sql.identifier(table)} WHERE id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
    case "claim_queries": {
      const r = await db.execute(sql`SELECT cs.branch_id FROM claim_queries cq JOIN claim_submissions cs ON cq.claim_id = cs.id WHERE cq.id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
    case "claim_disputes": {
      const r = await db.execute(sql`SELECT cs.branch_id FROM claim_disputes cd JOIN claim_submissions cs ON cd.claim_id = cs.id WHERE cd.id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
    case "claim_settlements": {
      const r = await db.execute(sql`SELECT cs.branch_id FROM claim_settlements cst JOIN claim_submissions cs ON cst.claim_id = cs.id WHERE cst.id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
    case "claim_document_checklist": {
      const r = await db.execute(sql`SELECT cs.branch_id FROM claim_document_checklist cdc JOIN claim_submissions cs ON cdc.claim_id = cs.id WHERE cdc.id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
    case "preauth_queries": {
      const r = await db.execute(sql`SELECT pr.branch_id FROM preauth_queries pq JOIN preauth_requests pr ON pq.preauth_id = pr.id WHERE pq.id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
    case "preauth_documents": {
      const r = await db.execute(sql`SELECT pr.branch_id FROM preauth_documents pd JOIN preauth_requests pr ON pd.preauth_id = pr.id WHERE pd.id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
    case "bill_items": {
      const r = await db.execute(sql`SELECT ib.branch_id FROM insurance_bill_items bi JOIN insurance_bills ib ON bi.bill_id = ib.id WHERE bi.id = ${numId}`);
      if (!r.rows[0]) { res.status(404).json({ error: "Not found" }); return false; }
      branchId = (r.rows[0] as any).branch_id ?? null;
      break;
    }
  }
  return assertBranchAllowed(req, res, branchId, { allowNull: opts.allowNull ?? false });
}
