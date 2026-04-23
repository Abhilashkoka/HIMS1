/**
 * Tiny coercion helpers for Express `req.query.*` values, which are typed
 * `string | string[] | ParsedQs | ParsedQs[] | undefined`. These return a
 * narrow `string | undefined` / `number | undefined` so handlers can pass them
 * straight to helpers typed as plain `string`/`number` without TS2345 errors.
 *
 * Arrays, nested query objects and empty strings are treated as "not provided".
 * Use alongside `parseBranchIdQuery` for the standard `?branchId=N` policy.
 */
export function qStr(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v === "" ? undefined : v;
  return undefined;
}

export function qInt(v: unknown): number | undefined {
  const s = qStr(v);
  if (s === undefined) return undefined;
  if (!/^-?\d+$/.test(s)) return undefined;
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : undefined;
}

/** Coerce a path/route parameter (`req.params.foo`) to a positive integer id. */
export function paramId(v: unknown): number | null {
  if (typeof v !== "string") return null;
  if (!/^\d+$/.test(v)) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}
