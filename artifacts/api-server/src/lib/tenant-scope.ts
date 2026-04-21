import { sql, type SQL, type AnyColumn, eq, and } from "drizzle-orm";
import type { Request, Response } from "express";
import { db, authBranchEntityLinksTable, authEntitiesTable } from "@workspace/db";
import type { EntityRoleGrant } from "../middleware/auth";

/**
 * Phase 2 multi-tenancy helpers.
 *
 * The four-level model is:
 *   Org → Entities + Branches → BranchEntityLinks (M:N) → User entity-role grants.
 *
 * These helpers operate alongside (not as a replacement for) `lib/branch-scope.ts`.
 * Branch isolation continues to work exactly as before; entity isolation layers
 * on top for financial documents in Phase 2c.
 *
 * Backward-compatibility contract for Phase 2b:
 *   Legacy JWTs minted before Phase 2b have no `orgId` / `entityRoles` /
 *   `tokenVersion` fields. The helpers fall back gracefully:
 *     - `requireUserOrgId` returns null and writes 403 only if the route
 *       calls it explicitly. No route does so yet (Phase 2c sweep handles it).
 *     - `resolveRequestEntityScope` returns `null` (all entities) for legacy
 *       tokens — same behavior as today.
 */

export type EntityScope = number[] | null;

/**
 * Return the user's org_id from the JWT, or null if the token is legacy
 * (pre-Phase-2b) or unauthenticated. Writes a 403 response when called for an
 * authenticated user with no orgId — used at the top of write handlers in
 * the Phase 2c sweep. Reads should usually use `getUserOrgId` instead.
 */
export function requireUserOrgId(req: Request, res: Response): number | null {
  const u = (req as any).user;
  if (!u) {
    res.status(401).json({ error: "Authentication required" });
    return null;
  }
  if (typeof u.orgId !== "number") {
    res.status(403).json({ error: "User has no organization assignment" });
    return null;
  }
  return u.orgId;
}

/**
 * Same as `requireUserOrgId` but does not write a response. Returns the
 * user's org_id or null. Use in read handlers that may proceed without
 * an org_id during the Phase 2b grace period.
 */
export function getUserOrgId(req: Request): number | null {
  const u = (req as any).user;
  if (!u || typeof u.orgId !== "number") return null;
  return u.orgId;
}

/**
 * Resolve which entities the current request may operate on.
 *   - org_admin / super_admin → null (all entities in the org)
 *   - explicit `req.allowedEntityIds` from upstream middleware → use as-is
 *   - else derive from JWT entityRoles (the active grants for the user)
 *   - legacy token (no entityRoles) → null (back-compat: no entity check)
 *   - empty array means "deny-all" (user has zero entity grants)
 */
export function resolveRequestEntityScope(req: Request): EntityScope {
  const u = (req as any).user;
  if (!u) return [];
  if (u.role === "org_admin" || u.role === "super_admin") return null;
  const explicit = (req as any).allowedEntityIds as EntityScope | undefined;
  if (explicit === null) return null;
  if (Array.isArray(explicit)) return explicit;
  const grants = u.entityRoles as EntityRoleGrant[] | undefined;
  if (!grants) return null;                       // legacy token grace
  if (grants.length === 0) return [];
  return grants.map(g => g.entityId);
}

/**
 * Honor the `X-Entity-Id` header, narrowing scope to a single entity if
 * provided AND the user is allowed to act on it. Returns:
 *   - null if no header (caller uses full scope)
 *   - number if the header is valid and allowed
 *   - false (with a 403 already sent) if the header references an entity
 *     outside the user's scope.
 */
export function readActiveEntityHeader(req: Request, res: Response): number | null | false {
  const raw = req.header("x-entity-id");
  if (!raw) return null;
  const id = Number(raw);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ error: "Invalid X-Entity-Id header" });
    return false;
  }
  const scope = resolveRequestEntityScope(req);
  if (scope !== null && !scope.includes(id)) {
    res.status(403).json({ error: "Entity not in your scope" });
    return false;
  }
  return id;
}

export function isEntityAllowed(scope: EntityScope, entityId: number | null | undefined): boolean {
  if (scope === null) return true;
  if (entityId == null) return false;
  return scope.includes(Number(entityId));
}

/**
 * Assert the caller may act on `entityId`. Sends a 403 and returns false
 * when not allowed; returns true otherwise. Used immediately after
 * resolving a target entity for a write.
 */
export function assertEntityAllowed(req: Request, res: Response, entityId: number | null | undefined): boolean {
  const scope = resolveRequestEntityScope(req);
  if (isEntityAllowed(scope, entityId)) return true;
  res.status(403).json({ error: "Entity is outside your scope" });
  return false;
}

/**
 * Build a Drizzle WHERE fragment that restricts a column to the caller's
 * entity scope. Returns undefined for "all entities" (org/super admin or
 * legacy token), `FALSE` for deny-all.
 */
export function entityScopeWhere(column: AnyColumn, scope: EntityScope): SQL | undefined {
  if (scope === null) return undefined;
  if (scope.length === 0) return sql`FALSE`;
  if (scope.length === 1) return sql`${column} = ${scope[0]}`;
  return sql`${column} = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
}

/**
 * Raw-SQL variant of `entityScopeWhere` for `pool.query` style code paths.
 * Mirrors `branchFilterRaw` in lib/branch-scope.ts.
 */
export function entityFilterRaw(
  req: Request,
  alias = "",
  paramOffset = 1,
  column = "entity_id",
): { clause: string; params: any[]; nextParam: number } {
  const scope = resolveRequestEntityScope(req);
  if (scope === null) return { clause: "1=1", params: [], nextParam: paramOffset };
  const col = alias ? `${alias}.${column}` : column;
  if (scope.length === 0) return { clause: "FALSE", params: [], nextParam: paramOffset };
  return {
    clause: `${col} = ANY($${paramOffset}::int[])`,
    params: [scope],
    nextParam: paramOffset + 1,
  };
}

/**
 * Verify a (branch, entity, service_line) combination is registered as an
 * active link. Required on every financial write so an invoice can never
 * be booked under an entity that is not actually authorized to bill at
 * that branch (or for that service line).
 *
 * Sends 403/404 + returns false on failure; returns true otherwise.
 */
export async function assertBranchEntityLink(
  req: Request,
  res: Response,
  branchId: number,
  entityId: number,
  serviceLine: string,
): Promise<boolean> {
  if (!Number.isFinite(branchId) || !Number.isFinite(entityId)) {
    res.status(400).json({ error: "Invalid branchId or entityId" });
    return false;
  }
  const [link] = await db.select({ id: authBranchEntityLinksTable.id })
    .from(authBranchEntityLinksTable)
    .where(and(
      eq(authBranchEntityLinksTable.branchId, branchId),
      eq(authBranchEntityLinksTable.entityId, entityId),
      eq(authBranchEntityLinksTable.serviceLine, serviceLine),
      eq(authBranchEntityLinksTable.isActive, true),
    ))
    .limit(1);
  if (!link) {
    res.status(403).json({ error: `Entity ${entityId} is not authorized for service '${serviceLine}' at branch ${branchId}` });
    return false;
  }
  return true;
}

/**
 * Resolve the user's "default" entity for a given branch + service line.
 * Returns the primary link's entity_id, or null when no link exists.
 * Used by handlers that need a sensible default before falling back to
 * `X-Entity-Id`.
 */
export async function resolvePrimaryEntityForBranch(
  branchId: number,
  serviceLine: string,
): Promise<number | null> {
  const [link] = await db.select({ entityId: authBranchEntityLinksTable.entityId })
    .from(authBranchEntityLinksTable)
    .where(and(
      eq(authBranchEntityLinksTable.branchId, branchId),
      eq(authBranchEntityLinksTable.serviceLine, serviceLine),
      eq(authBranchEntityLinksTable.isActive, true),
      eq(authBranchEntityLinksTable.isPrimary, true),
    ))
    .limit(1);
  return link?.entityId ?? null;
}

/**
 * Load an entity row, restricting by org_id (and optional entity scope).
 * Returns null when not found / out of scope. Sends no response.
 */
export async function loadEntityInScope(
  req: Request,
  entityId: number | string,
): Promise<{ id: number; orgId: number; name: string } | null> {
  const id = Number(entityId);
  if (!Number.isFinite(id)) return null;
  const orgId = getUserOrgId(req);
  const [e] = await db.select({
    id: authEntitiesTable.id,
    orgId: authEntitiesTable.orgId,
    name: authEntitiesTable.name,
  }).from(authEntitiesTable).where(eq(authEntitiesTable.id, id)).limit(1);
  if (!e) return null;
  if (orgId != null && e.orgId !== orgId) return null;
  const scope = resolveRequestEntityScope(req);
  if (scope !== null && !scope.includes(e.id)) return null;
  return e;
}
