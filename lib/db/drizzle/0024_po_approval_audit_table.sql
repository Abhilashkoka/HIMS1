-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `bootstrapPoApprovalAuditTable` from
-- `artifacts/api-server/src/services/po-approval-audit-bootstrap.ts`, which
-- ran on every API boot and logged "[PO Approval Audit] … bootstrapped".
-- Mirrors the Drizzle definition in `lib/db/src/schema/inventory.ts`.
-- Idempotent.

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
