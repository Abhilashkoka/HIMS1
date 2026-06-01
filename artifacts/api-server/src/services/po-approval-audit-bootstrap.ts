import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Provision the inv_po_approval_audit table that ships in the Drizzle schema
 * (`lib/db/src/schema/inventory.ts`) but is not part of the SQL baseline.
 *
 * Every PATCH that targets status="approved" on a purchase order writes one
 * row here — including duplicate/no-op re-approvals — so finance leads always
 * have an immutable trail of who approved (or re-approved) each PO and when.
 *
 * Mirrors the Drizzle definition exactly. Idempotent — safe on every startup.
 */
export async function bootstrapPoApprovalAuditTable(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS inv_po_approval_audit (
      id                SERIAL PRIMARY KEY,
      po_id             INTEGER NOT NULL REFERENCES inv_purchase_orders(id),
      po_number         VARCHAR(30),
      branch_id         INTEGER REFERENCES auth_branches(id),
      prior_status      VARCHAR(20),
      target_status     VARCHAR(20) NOT NULL,
      is_noop           BOOLEAN NOT NULL DEFAULT false,
      approver_user_id  INTEGER,
      approver_name     VARCHAR(150),
      approval_comments TEXT,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_po_approval_audit_po ON inv_po_approval_audit(po_id, created_at);
  `);
  console.log("[PO Approval Audit] inv_po_approval_audit table bootstrapped");
}
