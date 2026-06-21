#!/usr/bin/env node
/**
 * check-page-chunk-budget.mjs
 *
 * Build-time guardrail that keeps heavy, user-facing landing pages
 * snappy on first open.
 *
 * Background — Task #1201 lazy-loaded the heavy QR/barcode tooling
 * out of the Pharmacy and Inventory page entry chunks so those two
 * pages stay well under their JavaScript download budget. Today
 * Pharmacy-*.js and Inventory-*.js each emit at well below 60 KB
 * raw, and QrTemplateDesigner-*.js / BarcodeScanner-*.js emit as
 * their own separate chunks (so they only download when the user
 * actually opens those features).
 *
 * Task #1235 extended the same regression protection to other
 * top-level navigable landing pages (Billing, Dashboard,
 * DashboardManagement, BloodBank). Each of those is a page a user
 * lands on directly, so a routine static `import` that silently
 * bloats its first-open download would hurt every visit.
 *
 * Nothing prevents a future change from regressing that — a fresh
 * static `import` of the QR designer, the barcode scanner, or any
 * other heavy module would silently pull tens of kilobytes back
 * into a page entry chunk, slowing the first open for every user.
 * The sibling `check-chunk-budget.mjs` only catches very large
 * chunks (1 MB raw); these per-page budgets are tighter so a
 * smaller regression still fails the build.
 *
 * What this script asserts:
 *
 *   1. Exactly one `<Page>-<hash>.js` chunk is emitted for each
 *      budgeted page, and each is at most its raw budget (the
 *      page's explicit `budget`, or `PAGE_BUDGET_BYTES` — default
 *      60 KB — when none is set). The "exactly one" check protects
 *      against a rename that would cause the `pattern.test` check
 *      to silently match nothing.
 *   2. `QrTemplateDesigner-<hash>.js` and `BarcodeScanner-<hash>.js`
 *      still exist as their own separate chunks (i.e. they were not
 *      inlined back into a page entry chunk or merged into a shared
 *      bundle). We do not budget their size — the point is only
 *      that they remain lazy.
 *
 * Each page's budget is sized at roughly 2x its size today: enough
 * headroom for organic growth (a few new components, a translation
 * key bump, ...) while still catching a meaningful regression such
 * as a heavy module being pulled back into the entry chunk.
 *
 * Updating the budget — if an intentional change pushes a page past
 * its budget the right fix is almost always to lazy-load the new
 * code (route boundary or dynamic `import()`). Only bump the
 * budget if you have weighed the cost to first-open latency and
 * accepted it.
 *
 * Exit codes:
 *   0 — every assertion holds.
 *   1 — at least one assertion failed.
 *   2 — internal error (no dist/, no JS chunks emitted, ...).
 */

import { readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DIST = resolve(ROOT, "dist", "public");
const ASSETS = resolve(DIST, "assets");

const KB = 1024;

// Default per-page raw budget for pages that do not set their own.
// Today (May 2026) Pharmacy and Inventory each emit at ~16 KB and
// ~22 KB respectively, so 60 KB leaves generous headroom for
// organic growth (a few new components, a translation key bump,
// ...) while still catching any regression that pulls the QR
// designer or barcode scanner back into the entry chunk — those
// alone weigh tens of kilobytes.
const PAGE_BUDGET_BYTES = 60 * KB;

// Vite hashes are 8+ chars of [A-Za-z0-9_-]; matching at least 6
// keeps us robust to length changes. The leading `-` prevents us
// from matching e.g. `PharmacyAbdm-<hash>.js` when looking for
// `Pharmacy-<hash>.js`.
function pageChunkPattern(name) {
  return new RegExp(`^${name}-[A-Za-z0-9_-]{6,}\\.js$`);
}

// Pages with a per-chunk size budget. The chunk name must match
// `pageChunkPattern(name)` AND must be at most its budget raw (the
// page's explicit `budget`, falling back to PAGE_BUDGET_BYTES).
// Exactly one matching chunk must exist — see the rationale in the
// file header.
//
// Each `budget` below is ~2x the chunk's size at the time it was
// added, so it absorbs organic growth but still trips on a
// meaningful regression (e.g. a heavy module statically imported
// back into the page entry chunk).
const BUDGETED_PAGES = [
  // ~16 KB today — uses the 60 KB default.
  { name: "Pharmacy" },
  // ~22 KB today — uses the 60 KB default.
  { name: "Inventory" },
  // ~180 KB today (Jun 2026).
  { name: "Billing", budget: 360 * KB },
  // ~13 KB today (Jun 2026).
  { name: "Dashboard", budget: 28 * KB },
  // ~1.5 KB today (Jun 2026) — already heavily code-split; this
  // guards it from inlining the drag-and-drop designer.
  { name: "DashboardManagement", budget: 4 * KB },
  // ~210 KB today (Jun 2026).
  { name: "BloodBank", budget: 420 * KB },
];

// Modules that must remain in their own lazy-loaded chunks (i.e.
// not inlined into a page entry chunk and not merged into a shared
// vendor bundle). Exactly one matching chunk must exist for each
// — that is the proof they are still split out and downloaded only
// when the relevant feature is opened.
const LAZY_CHUNKS = [
  { name: "QrTemplateDesigner" },
  { name: "BarcodeScanner" },
];

function safeStat(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function listAssets() {
  const stat = safeStat(ASSETS);
  if (!stat || !stat.isDirectory()) {
    console.error(
      `[check-page-chunk-budget] assets directory missing: ${ASSETS}`,
    );
    console.error(
      "Run `pnpm --filter @workspace/hims run build` (or the Vite build that calls this script) first.",
    );
    process.exit(2);
  }
  return readdirSync(ASSETS);
}

function fmtKB(bytes) {
  return (bytes / 1024).toFixed(1) + " KB";
}

function findChunks(files, pattern) {
  return files.filter((f) => pattern.test(f));
}

function main() {
  const files = listAssets();
  const jsFiles = files.filter((f) => f.endsWith(".js"));

  if (jsFiles.length === 0) {
    console.error(
      "[check-page-chunk-budget] no .js chunks found in dist/public/assets — Vite build produced no output?",
    );
    process.exit(2);
  }

  /** @type {string[]} */
  const failures = [];

  console.log(
    `[check-page-chunk-budget] checking per-page entry budgets and lazy-chunk split-out for ${BUDGETED_PAGES.length + LAZY_CHUNKS.length} chunk(s).\n`,
  );

  for (const page of BUDGETED_PAGES) {
    const budget = page.budget ?? PAGE_BUDGET_BYTES;
    const pattern = pageChunkPattern(page.name);
    const matches = findChunks(jsFiles, pattern);
    if (matches.length === 0) {
      failures.push(
        `expected exactly one chunk matching ${pattern} (page "${page.name}"), found 0 — was the page renamed or removed?`,
      );
      console.log(`  ${page.name.padEnd(24)}  MISSING`);
      continue;
    }
    if (matches.length > 1) {
      failures.push(
        `expected exactly one chunk matching ${pattern} (page "${page.name}"), found ${matches.length}: ${matches.join(", ")}`,
      );
      console.log(
        `  ${page.name.padEnd(24)}  DUPLICATE (${matches.length})`,
      );
      continue;
    }
    const file = matches[0];
    const size = statSync(join(ASSETS, file)).size;
    const status =
      size > budget
        ? `OVER (raw ${fmtKB(size)} > ${fmtKB(budget)})`
        : `ok (raw ${fmtKB(size)} ≤ ${fmtKB(budget)})`;
    console.log(`  ${file.padEnd(40)}  ${status}`);
    if (size > budget) {
      failures.push(
        `${file} is ${fmtKB(size)} raw, over the ${fmtKB(budget)} per-page budget for "${page.name}". A heavy module was likely pulled back into the page entry chunk — restore the dynamic import / route split.`,
      );
    }
  }

  for (const chunk of LAZY_CHUNKS) {
    const pattern = pageChunkPattern(chunk.name);
    const matches = findChunks(jsFiles, pattern);
    if (matches.length === 0) {
      failures.push(
        `expected exactly one chunk matching ${pattern} ("${chunk.name}"), found 0 — it was likely inlined back into a page entry chunk. Restore the dynamic import so it stays lazy.`,
      );
      console.log(`  ${chunk.name.padEnd(24)}  NOT SPLIT`);
      continue;
    }
    if (matches.length > 1) {
      failures.push(
        `expected exactly one chunk matching ${pattern} ("${chunk.name}"), found ${matches.length}: ${matches.join(", ")}`,
      );
      console.log(
        `  ${chunk.name.padEnd(24)}  DUPLICATE (${matches.length})`,
      );
      continue;
    }
    const file = matches[0];
    const size = statSync(join(ASSETS, file)).size;
    console.log(`  ${file.padEnd(40)}  lazy (raw ${fmtKB(size)})`);
  }

  console.log("");

  if (failures.length > 0) {
    console.error(
      `[check-page-chunk-budget] FAIL — ${failures.length} assertion(s) did not hold:`,
    );
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    console.error("");
    console.error(
      "Likely cause: a new static import pulled the QR designer, the barcode scanner,",
    );
    console.error(
      "or another heavy module into one of the budgeted page entry chunks (or one of",
    );
    console.error(
      "their synchronously-imported children). Restore the lazy boundary with a dynamic",
    );
    console.error(
      "`import()` (e.g. `const QrTemplateDesigner = lazy(() => import(\"./QrTemplateDesigner\"));`)",
    );
    console.error(
      "so the chunk only downloads when the user actually opens that feature.",
    );
    process.exit(1);
  }

  const pageNames = BUDGETED_PAGES.map((p) => p.name).join(", ");
  console.log(
    `[check-page-chunk-budget] OK — ${pageNames} entry chunks within budget and QrTemplateDesigner/BarcodeScanner remain lazy.`,
  );
}

main();
