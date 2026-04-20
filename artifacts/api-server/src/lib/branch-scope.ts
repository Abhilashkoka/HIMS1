import { sql, type SQL, type AnyColumn } from "drizzle-orm";
import type { Request } from "express";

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

import { db } from "@workspace/db";
import type { Response } from "express";
import { assertBranchAllowed } from "../middleware/require-permission";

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
