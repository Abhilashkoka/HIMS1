/**
 * Backfill payload sizes for old webhook deliveries.
 *
 * Background:
 *   `webhook_deliveries.request_body_bytes` (BIGINT, nullable) was added
 *   later and is populated by the flusher on every new delivery. Rows that
 *   existed before that column was introduced have `request_body_bytes IS
 *   NULL`, so the admin drawer renders a blank size instead of the
 *   "Body NN KB, cap MM KB" note.
 *
 *   For any historical row whose payload body is still stored
 *   (`request_body IS NOT NULL`) the size is recoverable: it is simply
 *   `octet_length(request_body)`. This one-shot computes and writes that
 *   value.
 *
 *   Rows where the body was already dropped (`request_body IS NULL` —
 *   truncated because it was too large, or expired by the delivery-body
 *   purger) have an unrecoverable size and are deliberately left NULL. The
 *   UI already renders those gracefully (no size note).
 *
 * Idempotency:
 *   The UPDATE only touches rows where `request_body IS NOT NULL AND
 *   request_body_bytes IS NULL`. Once a row is filled it no longer matches,
 *   so re-running is a no-op (0 rows updated). Safe to run repeatedly.
 *
 * Usage:
 *   pnpm --filter @workspace/scripts run backfill-webhook-payload-sizes
 *   pnpm --filter @workspace/scripts run backfill-webhook-payload-sizes -- --dry-run
 *
 * Flags:
 *   --dry-run   Report how many rows would be backfilled without writing.
 *   -h, --help  Print this help.
 *
 * Requires DATABASE_URL in the environment (same as the API server / migrate).
 */

import { parseArgs } from "node:util";
import pg from "pg";

function die(msg: string): never {
  process.stderr.write(`\n[backfill] ERROR: ${msg}\n\n`);
  process.exit(1);
}

function printHelp(): void {
  process.stdout.write(
    `backfill-webhook-payload-sizes — fill request_body_bytes for old webhook deliveries.\n\n` +
      `Usage:\n` +
      `  pnpm --filter @workspace/scripts run backfill-webhook-payload-sizes [-- --dry-run]\n\n` +
      `Computes octet_length(request_body) for rows where request_body IS NOT NULL\n` +
      `and request_body_bytes IS NULL. Rows whose body was already dropped stay NULL.\n` +
      `Idempotent: safe to re-run.\n`,
  );
}

async function main(): Promise<void> {
  // pnpm forwards the literal `--` separator into argv; strip it so both
  // `run <script> -- --dry-run` and `exec tsx ... --dry-run` work.
  const argv = process.argv.slice(2).filter((a) => a !== "--");
  const { values } = parseArgs({
    args: argv,
    options: {
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false, short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const url = process.env.DATABASE_URL;
  if (!url) die("DATABASE_URL is required (did you forget to provision a database?)");

  const dryRun = Boolean(values["dry-run"]);
  const pool = new pg.Pool({ connectionString: url, max: 2 });

  try {
    // Confirm the table/column exist before touching anything — keeps the
    // failure mode obvious if run against a database that never bootstrapped
    // the webhooks module.
    const colCheck = await pool.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_name = 'webhook_deliveries'
           AND column_name = 'request_body_bytes'
       ) AS exists`,
    );
    if (!colCheck.rows[0]?.exists) {
      die(
        "webhook_deliveries.request_body_bytes does not exist. Start the API server " +
          "once (it runs bootstrapWebhooks) or apply the schema before backfilling.",
      );
    }

    // How many rows are recoverable (body still stored, size missing).
    const pending = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
         FROM webhook_deliveries
        WHERE request_body IS NOT NULL
          AND request_body_bytes IS NULL`,
    );
    const pendingCount = Number(pending.rows[0]?.count ?? "0");

    // How many rows are unrecoverable (body dropped) and will stay blank.
    const unrecoverable = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
         FROM webhook_deliveries
        WHERE request_body IS NULL
          AND request_body_bytes IS NULL`,
    );
    const unrecoverableCount = Number(unrecoverable.rows[0]?.count ?? "0");

    process.stdout.write(
      `[backfill] recoverable rows (body stored, size missing): ${pendingCount}\n` +
        `[backfill] unrecoverable rows (body dropped, stays blank): ${unrecoverableCount}\n`,
    );

    if (dryRun) {
      process.stdout.write(
        `[backfill] --dry-run: would set request_body_bytes on ${pendingCount} row(s). No changes written.\n`,
      );
      return;
    }

    if (pendingCount === 0) {
      process.stdout.write(`[backfill] Nothing to do — no recoverable rows. (Already idempotent.)\n`);
      return;
    }

    const result = await pool.query(
      `UPDATE webhook_deliveries
          SET request_body_bytes = octet_length(request_body)
        WHERE request_body IS NOT NULL
          AND request_body_bytes IS NULL`,
    );
    process.stdout.write(`[backfill] Done. Updated ${result.rowCount ?? 0} row(s).\n`);
  } finally {
    await pool.end();
  }
}

main().catch((e: unknown) => {
  const msg = e instanceof Error ? e.stack ?? e.message : String(e);
  process.stderr.write(`\n[backfill] uncaught error:\n${msg}\n`);
  process.exit(1);
});
