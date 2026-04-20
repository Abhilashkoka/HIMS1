import { vi } from "vitest";

// Surface unhandled async errors thrown by route handlers so failing tests
// show the actual cause instead of an opaque 500 HTML page.
process.on("unhandledRejection", (err) => {
  console.error("UNHANDLED REJECTION:", err);
});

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
