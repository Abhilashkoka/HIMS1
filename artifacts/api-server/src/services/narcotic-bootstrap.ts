import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Provision the narcotic-register tables that ship in the Drizzle schema
 * (`lib/db/src/schema/inventory.ts`) but are not part of the legacy
 * `0000_parched_runaways.sql` baseline. Without this bootstrap the tables
 * are missing on fresh / pre-Phase-2 databases and every narcotic-register
 * endpoint fails with `relation "narcotic_register" does not exist`.
 *
 * Mirrors the Drizzle definitions exactly (column names, types, defaults,
 * NOT NULL flags, indexes). FK + immutability trigger setup lives in
 * `routes/inventory.ts` and runs on the next boot once these tables exist.
 *
 * Idempotent — safe to run on every startup.
 */
export async function bootstrapNarcoticTables(): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS narcotic_register (
      id                  SERIAL PRIMARY KEY,
      item_id             INTEGER NOT NULL REFERENCES inv_items(id),
      branch_id           INTEGER REFERENCES auth_branches(id),
      batch_no            VARCHAR(50),
      transaction_type    VARCHAR(20) NOT NULL,
      transaction_date    DATE NOT NULL,
      quantity            NUMERIC(12,2) NOT NULL,
      balance_after       NUMERIC(12,2) NOT NULL,
      patient_name        VARCHAR(200),
      patient_age         INTEGER,
      patient_id          VARCHAR(50),
      patient_ref_id      INTEGER REFERENCES patients(id),
      prescription_number VARCHAR(100),
      doctor_name         VARCHAR(200),
      doctor_reg_number   VARCHAR(100),
      witness_name        VARCHAR(200),
      witness_designation VARCHAR(100),
      entered_by          VARCHAR(150),
      is_locked           BOOLEAN NOT NULL DEFAULT true,
      is_correction       BOOLEAN NOT NULL DEFAULT false,
      correction_ref_id   INTEGER,
      correction_reason   TEXT,
      countersigned_by    VARCHAR(150),
      destruction_witness1 VARCHAR(200),
      destruction_witness2 VARCHAR(200),
      destruction_method  VARCHAR(100),
      remarks             TEXT,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS narcotic_stock_reconciliation (
      id                   SERIAL PRIMARY KEY,
      item_id              INTEGER NOT NULL REFERENCES inv_items(id),
      branch_id            INTEGER REFERENCES auth_branches(id),
      batch_no             VARCHAR(50),
      reconciliation_date  DATE NOT NULL,
      reconciliation_type  VARCHAR(20) NOT NULL DEFAULT 'daily',
      system_balance       NUMERIC(12,2) NOT NULL,
      physical_count       NUMERIC(12,2) NOT NULL,
      variance             NUMERIC(12,2) NOT NULL,
      witness_name         VARCHAR(200) NOT NULL,
      witness_designation  VARCHAR(100),
      performed_by         VARCHAR(150) NOT NULL,
      remarks              TEXT,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS narcotic_variance_alerts (
      id                SERIAL PRIMARY KEY,
      reconciliation_id INTEGER NOT NULL REFERENCES narcotic_stock_reconciliation(id),
      item_id           INTEGER NOT NULL REFERENCES inv_items(id),
      branch_id         INTEGER REFERENCES auth_branches(id),
      variance          NUMERIC(12,2) NOT NULL,
      system_balance    NUMERIC(12,2) NOT NULL,
      physical_count    NUMERIC(12,2) NOT NULL,
      severity          VARCHAR(20) NOT NULL DEFAULT 'warning',
      status            VARCHAR(20) NOT NULL DEFAULT 'open',
      acknowledged_by   VARCHAR(150),
      acknowledged_at   TIMESTAMPTZ,
      resolution        TEXT,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  // Indexes (mirror Drizzle schema).
  const indexes: Array<[string, string]> = [
    ["idx_narcotic_register_item_id", "narcotic_register(item_id)"],
    ["idx_narcotic_register_branch_id", "narcotic_register(branch_id)"],
    ["idx_narcotic_register_batch_no", "narcotic_register(batch_no)"],
    ["idx_narcotic_register_transaction_date", "narcotic_register(transaction_date)"],
    ["idx_narcotic_register_transaction_type", "narcotic_register(transaction_type)"],
    ["idx_narcotic_register_item_branch_batch", "narcotic_register(item_id, branch_id, batch_no, transaction_date, id)"],
    ["idx_narcotic_register_date", "narcotic_register(transaction_date, id)"],
    ["idx_narcotic_recon_item_id", "narcotic_stock_reconciliation(item_id)"],
    ["idx_narcotic_recon_branch_id", "narcotic_stock_reconciliation(branch_id)"],
    ["idx_narcotic_recon_date", "narcotic_stock_reconciliation(reconciliation_date)"],
    ["idx_narcotic_alerts_status", "narcotic_variance_alerts(status)"],
    ["idx_narcotic_alerts_severity", "narcotic_variance_alerts(severity)"],
    ["idx_narcotic_alerts_recon_id", "narcotic_variance_alerts(reconciliation_id)"],
  ];
  for (const [name, target] of indexes) {
    await db.execute(sql.raw(`CREATE INDEX IF NOT EXISTS ${name} ON ${target}`));
  }

  console.log("[Narcotic Bootstrap] narcotic_register / reconciliation / alerts ensured.");
}
