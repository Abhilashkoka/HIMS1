/**
 * Task #1166 — Ratcheting guard against boot-time / runtime DDL.
 *
 * Schema changes for the HIMS API server must live in versioned Drizzle
 * migrations under `lib/db/drizzle/`, NOT be executed at runtime via
 * `db.execute(sql`CREATE ...`)` or `pool.query(`ALTER TABLE ...`)`.
 *
 * This guard scans the api-server production source for CREATE-/ALTER-style
 * DDL keywords (ignoring comments) and fails when a file that is NOT on the
 * allowlist contains runtime DDL. The allowlist captures the pre-existing
 * offenders that are scheduled for migration in follow-up batches; it is a
 * ratchet, so the set may only shrink. Adding new runtime DDL anywhere — or to
 * a non-allowlisted file — fails CI.
 *
 * Usage:
 *   tsx ./src/check-runtime-ddl.ts          # CI mode (exit 1 on new offenders)
 *   tsx ./src/check-runtime-ddl.ts --list   # print every current offender
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "..", "..");
const SCAN_ROOT = join(REPO_ROOT, "artifacts", "api-server", "src");

// Files allowed to still contain runtime DDL (pre-existing, pending migration
// in follow-up batches). This list is a RATCHET: only remove entries, never
// add. Paths are relative to the repo root.
const ALLOWLIST: string[] = [
  "artifacts/api-server/src/routes/accounts-receivable.ts",
  "artifacts/api-server/src/routes/billing-engine.ts",
  "artifacts/api-server/src/routes/billing-overrides.ts",
  "artifacts/api-server/src/routes/claim-submission.ts",
  "artifacts/api-server/src/routes/dashboard-mgmt.ts",
  "artifacts/api-server/src/routes/finance.ts",
  "artifacts/api-server/src/routes/financial-reports.ts",
  "artifacts/api-server/src/routes/fraud-audit.ts",
  "artifacts/api-server/src/routes/government-schemes.ts",
  "artifacts/api-server/src/routes/inventory.ts",
  "artifacts/api-server/src/routes/notifications.ts",
  "artifacts/api-server/src/routes/opd-appointments.ts",
  "artifacts/api-server/src/routes/opd-visits.ts",
  "artifacts/api-server/src/routes/pharmacy-lasa.ts",
  "artifacts/api-server/src/routes/pharmacy-med-recon.ts",
  "artifacts/api-server/src/routes/pharmacy-udd.ts",
  "artifacts/api-server/src/routes/preauth.ts",
  "artifacts/api-server/src/routes/procedure-master.ts",
  "artifacts/api-server/src/routes/referral.ts",
  "artifacts/api-server/src/routes/tpa-integration.ts",
  "artifacts/api-server/src/seed/fleet-seed.ts",
  "artifacts/api-server/src/seed/government-schemes-seed.ts",
  "artifacts/api-server/src/seed/pathology-tests-seed.ts",
  "artifacts/api-server/src/seed/radiology-investigations-seed.ts",
  "artifacts/api-server/src/seed/test-aliases-seed.ts",
  "artifacts/api-server/src/seed/tpa-seed.ts",
  "artifacts/api-server/src/services/abdm/consent-ledger.ts",
  "artifacts/api-server/src/services/abdm/hip-storage.ts",
  "artifacts/api-server/src/services/admin-alert-digest.ts",
  "artifacts/api-server/src/services/admin-alerts.ts",
  "artifacts/api-server/src/services/ai-model-settings.ts",
  "artifacts/api-server/src/services/bills-slow-queries-digest.ts",
  "artifacts/api-server/src/services/crm/customerHealthSavedViews.ts",
  "artifacts/api-server/src/services/crm/followupDigestService.ts",
  "artifacts/api-server/src/services/crm/healthDropDigestService.ts",
  "artifacts/api-server/src/services/crm/healthRecomputeAlerts.ts",
  "artifacts/api-server/src/services/finance-override-digest.ts",
  "artifacts/api-server/src/services/ipd/bed-blocking.ts",
  "artifacts/api-server/src/services/module-toggles.ts",
  "artifacts/api-server/src/services/payments/sandbox-probe.ts",
  "artifacts/api-server/src/services/physio/documents.ts",
  "artifacts/api-server/src/services/public-api/api-keys.ts",
  "artifacts/api-server/src/services/public-api/audit-history-filters.ts",
  "artifacts/api-server/src/services/public-api/bills-indexes.ts",
  "artifacts/api-server/src/services/public-api/bills-slow-queries.ts",
  "artifacts/api-server/src/services/public-api/cancellation-categories.ts",
  "artifacts/api-server/src/services/public-api/default-view.ts",
  "artifacts/api-server/src/services/public-api/delivery-failure-alerts.ts",
  "artifacts/api-server/src/services/public-api/patients-registered-at-indexes.ts",
  "artifacts/api-server/src/services/public-api/patients-slow-queries.ts",
  "artifacts/api-server/src/services/public-api/purger-failure-alerts.ts",
  "artifacts/api-server/src/services/public-api/saved-views-author-digest.ts",
  "artifacts/api-server/src/services/public-api/saved-views.ts",
  "artifacts/api-server/src/services/public-api/visits-patients-indexes.ts",
  "artifacts/api-server/src/services/public-api/visits-slow-queries.ts",
  "artifacts/api-server/src/services/public-api/ward-care-levels.ts",
  "artifacts/api-server/src/services/public-api/webhooks.ts",
  "artifacts/api-server/src/services/rbac/seed-runner.ts",
  "artifacts/api-server/src/services/symptom-photos.ts",
  "artifacts/api-server/src/services/webhook-filter-rescue-digest.ts",
  "artifacts/api-server/src/services/webhook-purger-alert.ts",
  "artifacts/api-server/src/services/webhook-purger-digest-overdue-alert.ts",
  "artifacts/api-server/src/services/webhook-purger-digest.ts",
  "artifacts/api-server/src/services/webhook-purger-stall-count-alert.ts",
];

const DDL_RE =
  /\b(?:CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER|SEQUENCE|EXTENSION|MATERIALIZED\s+VIEW|VIEW)|CREATE\s+OR\s+REPLACE\s+(?:FUNCTION|TRIGGER|VIEW|PROCEDURE)|ALTER\s+TABLE)\b/i;

function stripComments(src: string): string {
  // Block comments.
  let out = src.replace(/\/\*[\s\S]*?\*\//g, "");
  // Line comments (leave `://` in URLs alone).
  out = out.replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  return out;
}

function isTestFile(path: string): boolean {
  return (
    path.includes(`${"/"}__tests__/`) ||
    path.endsWith(".test.ts") ||
    path.endsWith(".spec.ts")
  );
}

function walk(dir: string, acc: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, acc);
    } else if (full.endsWith(".ts") && !isTestFile(full)) {
      acc.push(full);
    }
  }
}

function main(): void {
  const listMode = process.argv.includes("--list");
  const files: string[] = [];
  walk(SCAN_ROOT, files);

  const offenders: string[] = [];
  for (const file of files) {
    const code = stripComments(readFileSync(file, "utf8"));
    if (DDL_RE.test(code)) {
      offenders.push(relative(REPO_ROOT, file).split("\\").join("/"));
    }
  }
  offenders.sort();

  const allow = new Set(ALLOWLIST.filter((p) => p !== "__ALLOWLIST_PLACEHOLDER__"));

  if (listMode) {
    console.log(`Found ${offenders.length} file(s) with runtime DDL:`);
    for (const o of offenders) console.log(`  ${o}`);
    return;
  }

  const newOffenders = offenders.filter((o) => !allow.has(o));
  const stale = [...allow].filter((p) => !offenders.includes(p)).sort();

  if (stale.length > 0) {
    console.warn(
      `[check-runtime-ddl] ${stale.length} allowlist entr(y/ies) no longer ` +
        `contain runtime DDL — please remove them to keep the ratchet tight:`,
    );
    for (const s of stale) console.warn(`  - ${s}`);
  }

  if (newOffenders.length > 0) {
    console.error(
      `\n[check-runtime-ddl] FAIL: ${newOffenders.length} file(s) execute ` +
        `runtime DDL but are not on the allowlist.\n` +
        `Move the schema change into a versioned migration under ` +
        `lib/db/drizzle/ instead of running CREATE/ALTER at runtime:\n`,
    );
    for (const o of newOffenders) console.error(`  - ${o}`);
    process.exit(1);
  }

  console.log(
    `[check-runtime-ddl] OK — no new runtime DDL ` +
      `(${allow.size} allowlisted offender(s) pending migration).`,
  );
}

main();
