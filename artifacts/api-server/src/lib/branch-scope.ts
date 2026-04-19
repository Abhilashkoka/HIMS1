import { sql, type SQL, type AnyColumn } from "drizzle-orm";

export type BranchScope = number[] | null;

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
