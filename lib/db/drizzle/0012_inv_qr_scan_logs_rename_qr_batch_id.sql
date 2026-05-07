-- Task #1170 — Repair inv_qr_scan_logs schema drift.
--
-- Some dev databases were created via an older `drizzle-kit push` that
-- named the FK column `qr_batch_id` instead of the canonical
-- `vendor_qr_batch_id` declared in lib/db/src/schema/inventory.ts and
-- migration 0000_jazzy_prism.sql. On those drifted databases,
-- `pnpm db:migrate` cannot replay 0000 because the FK statement
-- references a column that does not exist.
--
-- This migration is idempotent: it only renames when the drifted
-- column is present, drops the legacy FK if any, and (re)creates the
-- canonical FK + index expected by the schema. Fresh and
-- already-correct databases skip every step.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'inv_qr_scan_logs'
      AND column_name = 'qr_batch_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'inv_qr_scan_logs'
      AND column_name = 'vendor_qr_batch_id'
  ) THEN
    ALTER TABLE "inv_qr_scan_logs"
      RENAME COLUMN "qr_batch_id" TO "vendor_qr_batch_id";
  END IF;
END $$;
--> statement-breakpoint

-- Drop every plausible legacy FK name on the old column so we converge
-- on a single canonical constraint regardless of how the drifted DB
-- was originally provisioned. PostgreSQL auto-names FKs as
-- "<table>_<column>_fkey", but `drizzle-kit push` historically used a
-- longer "<table>_<column>_<reftable>_<refcolumn>_fk" form. Both are
-- removed here if present so we don't end up with two FKs after the
-- rename.
ALTER TABLE "inv_qr_scan_logs"
  DROP CONSTRAINT IF EXISTS "inv_qr_scan_logs_qr_batch_id_fkey";
--> statement-breakpoint
ALTER TABLE "inv_qr_scan_logs"
  DROP CONSTRAINT IF EXISTS "inv_qr_scan_logs_qr_batch_id_inv_vendor_qr_batches_id_fk";
--> statement-breakpoint
-- Also drop the legacy index name if any (drizzle-kit push may have
-- created `idx_qr_scan_logs_batch` against the old column; that index
-- moves with the rename automatically, but if a DB has a different
-- legacy index name it should be cleaned up here as needed).
DROP INDEX IF EXISTS "inv_qr_scan_logs_qr_batch_id_idx";
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'inv_qr_scan_logs'
      AND column_name = 'vendor_qr_batch_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'inv_qr_scan_logs_vendor_qr_batch_id_inv_vendor_qr_batches_id_fk'
  ) THEN
    ALTER TABLE "inv_qr_scan_logs"
      ADD CONSTRAINT "inv_qr_scan_logs_vendor_qr_batch_id_inv_vendor_qr_batches_id_fk"
      FOREIGN KEY ("vendor_qr_batch_id")
      REFERENCES "public"."inv_vendor_qr_batches"("id")
      ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "idx_qr_scan_logs_batch"
  ON "inv_qr_scan_logs" USING btree ("vendor_qr_batch_id");
