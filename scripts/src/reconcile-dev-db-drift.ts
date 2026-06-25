/**
 * Reconcile dev-database schema drift for legacy `drizzle-kit push` tables.
 *
 * Some dev databases were originally provisioned with an older
 * `drizzle-kit push` that created a handful of tables in a shape that
 * predates the canonical definitions in `lib/db/src/schema/*.ts` and
 * migration `0000_jazzy_prism.sql`. On those drifted databases,
 * `pnpm --filter @workspace/db run migrate` cannot replay 0000 because
 * its `ADD CONSTRAINT ... FOREIGN KEY` statements reference canonical
 * columns that do not yet exist on the live table (PostgreSQL raises
 * `undefined_column` / 42703, which the migration's idempotency wrapper
 * does not catch, rolling back the whole transaction).
 *
 * This script idempotently converges those tables to the canonical
 * column set so that `migrate` can replay cleanly. It is:
 *   - NON-DESTRUCTIVE: it only renames known legacy columns and ADDs
 *     missing canonical columns. It never drops columns, tables, or rows.
 *     Legacy/extra columns are left in place (harmless; they do not block
 *     migrate). NOT NULL columns without a canonical default are added,
 *     backfilled with a type-appropriate placeholder for any pre-existing
 *     rows, and then marked NOT NULL with no default to match canonical.
 *   - IDEMPOTENT: safe to run any number of times. On a fresh or
 *     already-correct database every step is a no-op (tables that do not
 *     exist are skipped; `ADD COLUMN IF NOT EXISTS` skips present columns).
 *
 * Run it before `migrate` (e.g. `pnpm --filter @workspace/scripts run
 * reconcile-dev-db-drift && pnpm --filter @workspace/db run migrate`).
 */
import { Pool } from "pg";

type ColumnSpec = {
  name: string;
  /** SQL type, e.g. `integer`, `varchar(255)`, `timestamp with time zone`. */
  type: string;
  notNull?: boolean;
  /** Canonical DEFAULT expression, verbatim, e.g. `0`, `'exclusion'`, `now()`. */
  default?: string;
  /**
   * Placeholder used to backfill pre-existing rows when the column is
   * NOT NULL but has no canonical default. Required when notNull is true
   * and default is undefined.
   */
  backfill?: string;
};

type RenameSpec = { from: string; to: string };

type TableSpec = {
  table: string;
  renames?: RenameSpec[];
  columns: ColumnSpec[];
};

// Canonical column sets mirror lib/db/drizzle/0000_jazzy_prism.sql.
const TABLES: TableSpec[] = [
  {
    table: "inv_qr_scan_logs",
    renames: [{ from: "qr_batch_id", to: "vendor_qr_batch_id" }],
    columns: [
      { name: "qr_uid", type: "varchar(60)", notNull: true, backfill: "''" },
      { name: "vendor_qr_batch_id", type: "integer" },
      { name: "purchase_order_id", type: "integer" },
      { name: "po_line_item_id", type: "integer" },
      { name: "scanned_by_user_id", type: "integer" },
      { name: "scan_context", type: "varchar(20)", notNull: true, default: "'grn_receiving'" },
      { name: "grn_id", type: "integer" },
      { name: "org_id", type: "integer", default: "1" },
      { name: "scanned_data", type: "jsonb", default: "'{}'::jsonb" },
      { name: "scan_result", type: "varchar(20)", notNull: true, backfill: "'success'" },
      { name: "scan_notes", type: "text" },
      { name: "scanned_at", type: "timestamp with time zone", notNull: true, default: "now()" },
      { name: "created_at", type: "timestamp with time zone", notNull: true, default: "now()" },
    ],
  },
  {
    table: "bill_non_payables",
    columns: [
      { name: "bill_id", type: "integer", notNull: true, backfill: "0" },
      { name: "bill_item_id", type: "integer" },
      { name: "admission_id", type: "integer", notNull: true, backfill: "0" },
      { name: "branch_id", type: "integer", notNull: true, backfill: "0" },
      { name: "item_name", type: "varchar(255)", notNull: true, backfill: "''" },
      { name: "amount", type: "real", notNull: true, default: "0" },
      { name: "reason", type: "varchar(255)", notNull: true, backfill: "''" },
      { name: "reason_category", type: "varchar(30)", notNull: true, default: "'exclusion'" },
      { name: "tpa_rule_id", type: "integer" },
      { name: "is_disputed", type: "boolean", notNull: true, default: "false" },
      { name: "dispute_notes", type: "text" },
      { name: "created_at", type: "timestamp with time zone", notNull: true, default: "now()" },
    ],
  },
  {
    table: "insurance_bill_items",
    columns: [
      { name: "bill_id", type: "integer", notNull: true, backfill: "0" },
      { name: "admission_id", type: "integer", notNull: true, backfill: "0" },
      { name: "charge_date", type: "timestamp with time zone", notNull: true, default: "now()" },
      { name: "charge_source", type: "varchar(30)", notNull: true, default: "'billing'" },
      { name: "source_reference_id", type: "integer" },
      { name: "item_category", type: "varchar(30)", notNull: true, default: "'general'" },
      { name: "item_code", type: "varchar(30)" },
      { name: "item_name", type: "varchar(255)", notNull: true, backfill: "''" },
      { name: "quantity", type: "real", notNull: true, default: "1" },
      { name: "unit_rate", type: "real", notNull: true, default: "0" },
      { name: "gross_amount", type: "real", notNull: true, default: "0" },
      { name: "tpa_rate", type: "real" },
      { name: "tpa_payable", type: "real", notNull: true, default: "0" },
      { name: "patient_payable", type: "real", notNull: true, default: "0" },
      { name: "copay_amount", type: "real", notNull: true, default: "0" },
      { name: "is_excluded", type: "boolean", notNull: true, default: "false" },
      { name: "exclusion_reason", type: "varchar(255)" },
      { name: "is_package_item", type: "boolean", notNull: true, default: "false" },
      { name: "package_group_id", type: "integer" },
      { name: "is_room_charge", type: "boolean", notNull: true, default: "false" },
      { name: "room_upgrade_excess", type: "real", notNull: true, default: "0" },
      { name: "is_implant", type: "boolean", notNull: true, default: "false" },
      { name: "payable_classification", type: "varchar(20)", notNull: true, default: "'tpa_payable'" },
      { name: "notes", type: "text" },
      { name: "created_at", type: "timestamp with time zone", notNull: true, default: "now()" },
    ],
  },
  {
    table: "package_billing_groups",
    columns: [
      { name: "bill_id", type: "integer", notNull: true, backfill: "0" },
      { name: "admission_id", type: "integer", notNull: true, backfill: "0" },
      { name: "package_code", type: "varchar(50)" },
      { name: "package_name", type: "varchar(255)", notNull: true, backfill: "''" },
      { name: "procedure_rate_id", type: "integer" },
      { name: "package_rate", type: "real", notNull: true, default: "0" },
      { name: "actual_charges_total", type: "real", notNull: true, default: "0" },
      { name: "package_savings", type: "real", notNull: true, default: "0" },
      { name: "excess_over_package", type: "real", notNull: true, default: "0" },
      { name: "includes_room", type: "boolean", notNull: true, default: "false" },
      { name: "includes_pharmacy", type: "boolean", notNull: true, default: "false" },
      { name: "includes_consumables", type: "boolean", notNull: true, default: "false" },
      { name: "includes_doctor_fee", type: "boolean", notNull: true, default: "false" },
      { name: "max_stay_days", type: "integer" },
      { name: "implants_billed_separately", type: "boolean", notNull: true, default: "true" },
      { name: "status", type: "varchar(20)", notNull: true, default: "'active'" },
      { name: "created_at", type: "timestamp with time zone", notNull: true, default: "now()" },
    ],
  },
];

async function tableExists(pool: Pool, table: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  return (res.rowCount ?? 0) > 0;
}

async function columnExists(pool: Pool, table: string, column: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
    [table, column],
  );
  return (res.rowCount ?? 0) > 0;
}

async function reconcileTable(pool: Pool, spec: TableSpec): Promise<string[]> {
  const actions: string[] = [];

  if (!(await tableExists(pool, spec.table))) {
    // Fresh DB: migrate's CREATE TABLE will build it canonically. Nothing to do.
    return actions;
  }

  // 1) Renames: only when the legacy column is present and the canonical name is absent.
  for (const rn of spec.renames ?? []) {
    const hasLegacy = await columnExists(pool, spec.table, rn.from);
    const hasCanonical = await columnExists(pool, spec.table, rn.to);
    if (hasLegacy && !hasCanonical) {
      await pool.query(`ALTER TABLE "${spec.table}" RENAME COLUMN "${rn.from}" TO "${rn.to}"`);
      actions.push(`renamed ${spec.table}.${rn.from} -> ${rn.to}`);
    }
  }

  // 2) Additive column convergence.
  for (const col of spec.columns) {
    if (await columnExists(pool, spec.table, col.name)) continue;

    if (col.default !== undefined) {
      const nn = col.notNull ? " NOT NULL" : "";
      await pool.query(
        `ALTER TABLE "${spec.table}" ADD COLUMN IF NOT EXISTS "${col.name}" ${col.type}${nn} DEFAULT ${col.default}`,
      );
      actions.push(`added ${spec.table}.${col.name} (${col.type}${nn} default ${col.default})`);
    } else if (col.notNull) {
      if (col.backfill === undefined) {
        throw new Error(
          `Column ${spec.table}.${col.name} is NOT NULL without a default and has no backfill placeholder defined.`,
        );
      }
      // Add nullable, backfill any existing rows, then enforce NOT NULL (no default, matching canonical).
      await pool.query(`ALTER TABLE "${spec.table}" ADD COLUMN IF NOT EXISTS "${col.name}" ${col.type}`);
      await pool.query(
        `UPDATE "${spec.table}" SET "${col.name}" = ${col.backfill} WHERE "${col.name}" IS NULL`,
      );
      await pool.query(`ALTER TABLE "${spec.table}" ALTER COLUMN "${col.name}" SET NOT NULL`);
      actions.push(`added ${spec.table}.${col.name} (${col.type} NOT NULL, backfilled ${col.backfill})`);
    } else {
      await pool.query(`ALTER TABLE "${spec.table}" ADD COLUMN IF NOT EXISTS "${col.name}" ${col.type}`);
      actions.push(`added ${spec.table}.${col.name} (${col.type})`);
    }
  }

  return actions;
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set.");
  }

  const pool = new Pool({ connectionString });
  try {
    let total = 0;
    for (const spec of TABLES) {
      const actions = await reconcileTable(pool, spec);
      if (actions.length === 0) {
        console.log(`[reconcile] ${spec.table}: no drift (skipped)`);
      } else {
        total += actions.length;
        for (const a of actions) console.log(`[reconcile] ${a}`);
      }
    }
    console.log(
      total === 0
        ? "[reconcile] Done. No drift found; database already matches the canonical schema."
        : `[reconcile] Done. Applied ${total} non-destructive change(s).`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[reconcile] Failed:", err);
  process.exit(1);
});
