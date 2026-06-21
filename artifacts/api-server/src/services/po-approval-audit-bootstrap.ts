// Task #1166: the inv_po_approval_audit table this function used to create at
// boot now lives in a versioned Drizzle migration
// (lib/db/drizzle/0024_po_approval_audit_table.sql). Kept as a no-op so the
// boot orchestration in index.ts stays stable.
const NOOP = Promise.resolve();

export function bootstrapPoApprovalAuditTable(): Promise<void> {
  return NOOP;
}
