import { backfillUserRoleBranches } from "../services/rbac/branch-backfill";

(async () => {
  try {
    const result = await backfillUserRoleBranches();
    console.log("[Backfill] Done:", result);
    process.exit(0);
  } catch (e) {
    console.error("[Backfill] Failed:", e);
    process.exit(1);
  }
})();
