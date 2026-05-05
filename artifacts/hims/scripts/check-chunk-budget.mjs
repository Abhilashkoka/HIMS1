#!/usr/bin/env node
/**
 * check-chunk-budget.mjs
 *
 * Build-time guardrail that fails the HIMS build when any single
 * emitted JS chunk grows past the safe-to-ship size.
 *
 * Background — Vite's `chunkSizeWarningLimit` (set to 1000 KB in
 * `artifacts/hims/vite.config.ts`) only WARNS when a chunk crosses
 * the threshold; nothing fails. Today's build already has chunks
 * within striking distance of 1 MB raw — `exceljs-vendor` ≈ 936 KB,
 * `Pharmacy` ≈ 842 KB, `qr-vendor` ≈ 768 KB — and a routine
 * dependency upgrade could push any of them over the line without
 * anyone catching it during code review. Task #1200 protects the
 * patient-portal closure (see `check-portal-budget.mjs`); this
 * script extends the same kind of hard failure to *every* chunk a
 * user has to download in one shot.
 *
 * What this script does:
 *
 *   1. Walks `dist/public/assets/` (i.e. the freshly-emitted Vite
 *      build output) and picks every JS chunk.
 *   2. Computes the raw and gzipped size of each chunk.
 *   3. Fails (exit code 1) if any single chunk's raw size exceeds
 *      RAW_BUDGET_BYTES OR its gzipped size exceeds
 *      GZIP_BUDGET_BYTES, unless the chunk is named in the
 *      ALLOWLIST below.
 *
 * Allowlist — a chunk that intentionally exceeds the budget must
 * be added to ALLOWLIST below WITH a one-line justification (why
 * splitting further is impractical, what page pulls it, who owns
 * it). The allowlist is a regex on the chunk's *base name without
 * the content hash* (e.g. `exceljs-vendor`, `Pharmacy`, not the
 * hashed file name). Without an explicit allowlist entry the build
 * fails — making it hard to silently bypass the budget.
 *
 * Updating the budget — when an intentional change pushes a chunk
 * over the budget you have two options:
 *   - prefer splitting (`manualChunks` in
 *     `artifacts/hims/vite.config.ts`, or a dynamic `import()`
 *     boundary inside the page), OR
 *   - add the chunk to ALLOWLIST below with a justification AND
 *     bump the matching `chunkSizeWarningLimit` comment in
 *     `artifacts/hims/vite.config.ts` if you also need the Vite
 *     warning to stop firing locally.
 * The portal's initial-load closure budget lives next door in
 * `scripts/check-portal-budget.mjs` (`GZIP_BUDGET_BYTES`); the two
 * scripts are siblings on purpose so a future maintainer touches
 * one folder.
 *
 * Exit codes:
 *   0 — every chunk within budget (or explicitly allowlisted).
 *   1 — at least one chunk over budget without an allowlist entry.
 *   2 — internal error (no dist/, no JS chunks emitted, ...).
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DIST = resolve(ROOT, "dist", "public");
const ASSETS = resolve(DIST, "assets");

// Per-chunk budgets. A chunk fails the build if EITHER bound is
// exceeded — raw bytes drive parse/compile cost on low-end devices
// while gzipped bytes drive download cost on slow networks, and we
// want both to stay sane.
//
// 1 MB raw / 350 KB gzipped — chosen so today's largest legitimate
// chunks (exceljs-vendor ≈ 936 KB raw / 269 KB gz, Pharmacy ≈ 842 KB
// raw / 150 KB gz, qr-vendor ≈ 768 KB raw / 215 KB gz) all pass with
// breathing room, but a routine dependency bump that pushes any of
// them past 1 MB raw fails the build instead of silently shipping.
const RAW_BUDGET_BYTES = 1024 * 1024;
const GZIP_BUDGET_BYTES = 350 * 1024;

// Chunks intentionally over budget. Each entry MUST include a
// one-line justification explaining why splitting further is
// impractical and which page(s) pull the chunk. The `pattern`
// matches the chunk's logical name (the part of the filename
// before the `-<contentHash>.js` suffix Rollup appends) — e.g.
// `exceljs-vendor` or `Pharmacy`. Currently empty: every chunk
// emitted by today's build fits inside RAW_BUDGET_BYTES /
// GZIP_BUDGET_BYTES.
/** @type {Array<{ pattern: RegExp, justification: string }>} */
const ALLOWLIST = [];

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
      `[check-chunk-budget] assets directory missing: ${ASSETS}`,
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

function gzipSize(buf) {
  return gzipSync(buf, { level: 9 }).length;
}

// Strip Vite's `-<contentHash>.js` suffix so the allowlist /
// summary table use stable logical names (`exceljs-vendor`,
// `Pharmacy`) instead of hashed file names that change every build.
// Vite hashes are 8+ chars of [A-Za-z0-9_-]; matching at least 6
// keeps us robust to length changes while still rejecting plain
// dotted names like `index.es.js`.
const HASH_SUFFIX_RE = /-[A-Za-z0-9_-]{6,}\.js$/;
function logicalName(file) {
  return file.replace(HASH_SUFFIX_RE, "");
}

function isAllowlisted(name) {
  for (const entry of ALLOWLIST) {
    if (entry.pattern.test(name)) return entry;
  }
  return null;
}

function main() {
  const files = listAssets();
  const jsFiles = files.filter((f) => f.endsWith(".js"));

  if (jsFiles.length === 0) {
    console.error(
      "[check-chunk-budget] no .js chunks found in dist/public/assets — Vite build produced no output?",
    );
    process.exit(2);
  }

  const rows = jsFiles
    .map((f) => {
      const buf = readFileSync(join(ASSETS, f));
      return {
        file: f,
        name: logicalName(f),
        raw: buf.length,
        gz: gzipSize(buf),
      };
    })
    .sort((a, b) => b.raw - a.raw);

  const namePad = Math.max(
    20,
    ...rows.map((r) => r.file.length),
  );
  console.log(
    `[check-chunk-budget] scanning ${rows.length} JS chunk(s); budget per chunk: ${fmtKB(RAW_BUDGET_BYTES)} raw / ${fmtKB(GZIP_BUDGET_BYTES)} gzipped.\n`,
  );
  console.log(
    "  " +
      "chunk".padEnd(namePad) +
      "  " +
      "raw".padStart(10) +
      "  " +
      "gzip".padStart(10) +
      "  status",
  );

  /** @type {Array<{ row: typeof rows[number], reason: string }>} */
  const failures = [];
  /** @type {Array<{ row: typeof rows[number], entry: { pattern: RegExp, justification: string } }>} */
  const allowed = [];

  for (const r of rows) {
    const overRaw = r.raw > RAW_BUDGET_BYTES;
    const overGz = r.gz > GZIP_BUDGET_BYTES;
    let status = "ok";
    if (overRaw || overGz) {
      const allow = isAllowlisted(r.name);
      const reasons = [];
      if (overRaw)
        reasons.push(
          `raw ${fmtKB(r.raw)} > ${fmtKB(RAW_BUDGET_BYTES)}`,
        );
      if (overGz)
        reasons.push(
          `gzip ${fmtKB(r.gz)} > ${fmtKB(GZIP_BUDGET_BYTES)}`,
        );
      const reason = reasons.join(", ");
      if (allow) {
        status = "ALLOWED";
        allowed.push({ row: r, entry: allow });
      } else {
        status = "OVER";
        failures.push({ row: r, reason });
      }
    }
    console.log(
      "  " +
        r.file.padEnd(namePad) +
        "  " +
        fmtKB(r.raw).padStart(10) +
        "  " +
        fmtKB(r.gz).padStart(10) +
        "  " +
        status,
    );
  }
  console.log("");

  if (allowed.length > 0) {
    console.log(
      `[check-chunk-budget] ${allowed.length} chunk(s) over budget but explicitly allowlisted:`,
    );
    for (const a of allowed) {
      console.log(
        `  - ${a.row.file} (${fmtKB(a.row.raw)} raw / ${fmtKB(a.row.gz)} gzip): ${a.entry.justification}`,
      );
    }
    console.log("");
  }

  if (failures.length > 0) {
    console.error(
      `[check-chunk-budget] FAIL — ${failures.length} chunk(s) over the per-chunk budget:`,
    );
    for (const f of failures) {
      console.error(`  - ${f.row.file} (${f.row.name}): ${f.reason}`);
    }
    console.error("");
    console.error(
      "Likely cause: a dependency upgrade or a new static import pulled a heavy module",
    );
    console.error(
      "into an existing chunk. Prefer splitting it: add a `manualChunks` entry in",
    );
    console.error(
      "artifacts/hims/vite.config.ts, or move the offending import behind a dynamic",
    );
    console.error("`import()` / route boundary.");
    console.error("");
    console.error(
      "If the growth is unavoidable (e.g. a vendor lib that cannot be split further),",
    );
    console.error(
      "add the chunk to ALLOWLIST in this file with a one-line justification — that way",
    );
    console.error("the next reviewer can see why the budget was waived.");
    process.exit(1);
  }

  console.log(
    `[check-chunk-budget] OK — every chunk within ${fmtKB(RAW_BUDGET_BYTES)} raw / ${fmtKB(GZIP_BUDGET_BYTES)} gzipped.`,
  );
}

main();
