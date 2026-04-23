import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * Reject requests that repeat the same query-string key more than once
 * (e.g. `?branchId=1&branchId=2`). Express + qs parses such repeats into an
 * array, which any handler that reads `req.query.foo` directly will silently
 * mis-handle. We fail closed at the request layer with a 400 so the whole
 * class of "duplicate key" bugs is impossible to reach a route handler.
 *
 * Nested object values (e.g. `?filter[a]=1`) are intentionally NOT rejected
 * here — only top-level array values are. Pass parameter names in
 * `allowList` if a route legitimately accepts repeated keys (none today).
 */
export function rejectDuplicateQueryParams(
  options: { allowList?: readonly string[] } = {},
): RequestHandler {
  const allow = new Set(options.allowList ?? []);
  return function noDuplicateQueryParams(req: Request, res: Response, next: NextFunction) {
    const q = req.query as Record<string, unknown>;
    for (const key of Object.keys(q)) {
      if (allow.has(key)) continue;
      if (Array.isArray(q[key])) {
        return res.status(400).json({ error: `Duplicate query parameter: ${key}` });
      }
    }
    return next();
  };
}
