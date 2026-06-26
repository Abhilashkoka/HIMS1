import { vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// Surface unhandled async errors thrown by route handlers so failing tests
// show the actual cause instead of an opaque 500 HTML page.
process.on("unhandledRejection", (err) => {
  console.error("UNHANDLED REJECTION:", err);
});

/**
 * Enable the Physiotherapy addon for a test org.
 *
 * The strict `physioFeatureGuard` mounted on `/api/physio/*` 403s every
 * request with `PHYSIO_MODULE_DISABLED` when `org_settings.physio_module_enabled`
 * is off, and physio defaults to OFF in the module registry. Integration tests
 * that forget to flip this flag don't actually exercise the routes they claim
 * to test — they silently assert against a 403 instead of the real handler
 * (the bug Task #1191 caught in the /physio/reports/* branch-isolation suite,
 * which was failing 12/12 in main for exactly this reason).
 *
 * Call this in `beforeAll` instead of hand-writing the `INSERT ... ON CONFLICT`
 * so the flag (and the empty `physio_enabled_branches` allow-list, which makes
 * every branch pass the per-branch sub-check) is set in one place. The returned
 * disposer restores the prior `org_settings` state — deleting the row if it
 * didn't exist before — so wire it into `afterAll`:
 *
 *   let disablePhysio: () => Promise<void>;
 *   beforeAll(async () => { disablePhysio = await enablePhysioForOrg(ORG_ID); });
 *   afterAll(async () => { await disablePhysio(); });
 */
export async function enablePhysioForOrg(
  orgId: number,
  opts: { branches?: number[] } = {},
): Promise<() => Promise<void>> {
  const branches = JSON.stringify(opts.branches ?? []);

  // Capture the prior row (if any) so cleanup restores it exactly rather
  // than blanket-deleting — protects shared/seeded orgs from teardown.
  const existing = await db.execute<{
    physio_module_enabled: boolean | null;
    physio_enabled_branches: unknown;
  }>(sql`
    SELECT physio_module_enabled, physio_enabled_branches
    FROM org_settings
    WHERE org_id = ${orgId}
  `);
  const prior = (existing as { rows: Array<{
    physio_module_enabled: boolean | null;
    physio_enabled_branches: unknown;
  }> }).rows[0];

  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled, physio_enabled_branches)
    VALUES (${orgId}, TRUE, ${branches}::jsonb)
    ON CONFLICT (org_id) DO UPDATE
      SET physio_module_enabled  = TRUE,
          physio_enabled_branches = EXCLUDED.physio_enabled_branches
  `);

  return async () => {
    if (!prior) {
      await db
        .execute(sql`DELETE FROM org_settings WHERE org_id = ${orgId}`)
        .catch(() => {});
      return;
    }
    const priorBranches = JSON.stringify(
      Array.isArray(prior.physio_enabled_branches)
        ? prior.physio_enabled_branches
        : [],
    );
    await db
      .execute(sql`
        UPDATE org_settings
        SET physio_module_enabled  = ${prior.physio_module_enabled ?? false},
            physio_enabled_branches = ${priorBranches}::jsonb
        WHERE org_id = ${orgId}
      `)
      .catch(() => {});
  };
}

// Mock the RBAC engine BEFORE app modules load. This isolates branch-isolation
// behavior from the full role/permission seed data, which is not present in
// every environment. The mock keeps the real `getUserBranchScope` so that the
// `auth_users.branch_id` fallback continues to drive the scope, but forces
// `hasPermission` to always allow so we can exercise route handlers regardless
// of the user's role assignments.
vi.mock("../services/rbac/engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/rbac/engine")>();
  return {
    ...actual,
    hasPermission: vi.fn(async () => ({ allowed: true })),
    logPermissionCheck: vi.fn(async () => {}),
    getUserPermissionMap: vi.fn(async () => ({} as Record<string, boolean>)),
    invalidateUserCache: vi.fn(async () => {}),
    invalidateAllCaches: vi.fn(async () => {}),
  };
});
