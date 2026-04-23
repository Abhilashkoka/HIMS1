/**
 * Tiny coercion helpers for Express `req.query.*` values, which are typed
 * `string | string[] | ParsedQs | ParsedQs[] | undefined`. These return a
 * narrow `string | undefined` / `number | undefined` so handlers can pass them
 * straight to helpers typed as plain `string`/`number` without TS2345 errors.
 *
 * Empty strings and nested query objects are treated as "not provided".
 * Array values (e.g. a key sent twice as `?id=1&id=2`) throw an
 * `InvalidQueryParamError` which the global error handler in `app.ts`
 * converts into a 400 "Invalid <name>" response — fail-closed instead of
 * silently dropping the parameter and behaving as "no filter".
 * Use alongside `parseBranchIdQuery` for the standard `?branchId=N` policy.
 */
/**
 * Thrown by `qInt`/`qStr` when a query parameter is sent as an array
 * (e.g. `?id=1&id=2`). The global error handler in `app.ts` turns this
 * into a 400 "Invalid <name>" response so list endpoints fail closed
 * instead of silently dropping the parameter.
 */
export class InvalidQueryParamError extends Error {
  status = 400;
  paramName: string;
  constructor(paramName: string) {
    super(`Invalid ${paramName}`);
    this.name = "InvalidQueryParamError";
    this.paramName = paramName;
  }
}

export function qStr(v: unknown, name = "query parameter"): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) throw new InvalidQueryParamError(name);
  if (typeof v === "string") return v === "" ? undefined : v;
  return undefined;
}

export function qInt(v: unknown, name = "query parameter"): number | undefined {
  // Array detection happens inside `qStr`; it throws `InvalidQueryParamError`
  // before we ever try to coerce to a number.
  const s = qStr(v, name);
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
