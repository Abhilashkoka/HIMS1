#!/usr/bin/env node
/**
 * check-portal-budget.mjs
 *
 * Build-time guardrail that fails the HIMS build when the patient
 * portal's initial download grows past its byte budget.
 *
 * Background — Task #1142 split the giant 8.77 MB JS bundle into
 * per-page chunks and shrunk the patient portal initial download to
 * roughly 580 KB gzipped (entry shell + react-vendor + query-vendor +
 * portal-physio chunk + the entry CSS). Without an automated check,
 * an unrelated commit can quietly re-introduce a static import from a
 * portal file into a heavy admin module — putting the portal back
 * over 1 MB on 4G — and nobody notices until a patient complains.
 *
 * What this script does:
 *
 *   1. Walks `dist/public/assets/` (i.e. the freshly-emitted Vite
 *      build output).
 *   2. Picks the files that make up the patient-portal initial load
 *      closure (see PORTAL_PATTERNS below).
 *   3. Computes the raw, gzip, and brotli size of each file and the
 *      sum across them.
 *   4. Fails (exit code 1) if the gzipped total exceeds
 *      GZIP_BUDGET_BYTES.
 *
 * Important — the portal initial-load closure tracked here is a
 * *subset* of the SW precache list (`globPatterns` in
 * `artifacts/hims/vite.config.ts`). The precache list also pulls
 * radix-vendor / icons-vendor / style-utils-vendor / router-vendor so
 * the portal works fully offline, but those vendors are also pulled
 * by every other route and are not the early-warning signal we want.
 * The closure below is the *minimum* set the portal needs to first
 * paint, which is exactly the set that grows when a portal file
 * accidentally imports an admin module.
 *
 * Updating the budget — when an intentional change pushes the portal
 * over the budget (new portal feature, dependency upgrade, etc),
 * bump GZIP_BUDGET_BYTES below AND update the matching `globPatterns`
 * comment in `artifacts/hims/vite.config.ts` so the next person
 * touching the SW precache list knows where the budget lives.
 *
 * Exit codes:
 *   0 — under budget
 *   1 — over budget (gzipped total > GZIP_BUDGET_BYTES)
 *   2 — internal error (no dist/, expected chunk naming missing, ...)
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  gzipSync,
  brotliCompressSync,
  constants as zlibConstants,
} from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DIST = resolve(ROOT, "dist", "public");
const ASSETS = resolve(DIST, "assets");

// 700 KB gzipped — generous headroom over the ~580 KB measured at the
// end of Task #1142. If you need to bump this, also bump the matching
// note in `artifacts/hims/vite.config.ts` (`globPatterns`) so the SW
// precache list and this budget stay in sync.
const GZIP_BUDGET_BYTES = 700 * 1024;

// Patterns that together describe the assets a patient portal route
// pulls in synchronously on first load. Order matters only for the
// summary table — duplicates are de-duped by file name.
const PORTAL_PATTERNS = [
  // Vite emits exactly one entry CSS file (`index-<hash>.css`).
  { id: "entry-css", regex: /^index-[A-Za-z0-9_-]+\.css$/ },
  // Vite emits exactly one entry JS file (`index-<hash>.js`); other
  // index-prefixed chunks (`index.es-*`, `index-<hash>.css`) are
  // matched separately or ignored.
  { id: "entry-js", regex: /^index-[A-Za-z0-9_-]+\.js$/ },
  { id: "react-vendor", regex: /^react-vendor-[A-Za-z0-9_-]+\.js$/ },
  { id: "query-vendor", regex: /^query-vendor-[A-Za-z0-9_-]+\.js$/ },
  // Patient portal pages share one `portal-physio-*.js` chunk today,
  // but the glob covers any future `portal-<name>-*.js` siblings so
  // the budget keeps tracking the full portal closure.
  { id: "portal", regex: /^portal-[A-Za-z0-9_-]+\.js$/ },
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
      `[check-portal-budget] assets directory missing: ${ASSETS}`,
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

function brotliSize(buf) {
  return brotliCompressSync(buf, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
    },
  }).length;
}

function main() {
  const files = listAssets();

  // Each pattern must hit at least one file. If a manualChunks
  // rename in vite.config.ts drops `portal-*` (or renames
  // `react-vendor` to `vendor-react`), this script would silently
  // report "0 KB" and falsely pass. Bail loudly instead.
  const missing = PORTAL_PATTERNS.filter(
    (p) => !files.some((f) => p.regex.test(f)),
  );
  if (missing.length > 0) {
    console.error(
      "[check-portal-budget] expected portal asset patterns missing in dist/public/assets — chunk naming changed?",
    );
    for (const p of missing) {
      console.error(`  - ${p.id} (${p.regex})`);
    }
    console.error(
      "Update PORTAL_PATTERNS in this script and the matching `globPatterns` in artifacts/hims/vite.config.ts.",
    );
    process.exit(2);
  }

  const matched = [];
  for (const pattern of PORTAL_PATTERNS) {
    for (const f of files) {
      if (!pattern.regex.test(f)) continue;
      if (matched.some((m) => m.name === f)) continue;
      matched.push({ name: f, patternId: pattern.id });
    }
  }

  const rows = matched
    .map((m) => {
      const buf = readFileSync(join(ASSETS, m.name));
      return {
        name: m.name,
        patternId: m.patternId,
        raw: buf.length,
        gz: gzipSize(buf),
        br: brotliSize(buf),
      };
    })
    .sort((a, b) => b.gz - a.gz);

  let totalRaw = 0;
  let totalGz = 0;
  let totalBr = 0;
  for (const r of rows) {
    totalRaw += r.raw;
    totalGz += r.gz;
    totalBr += r.br;
  }

  const namePad = Math.max(
    20,
    ...rows.map((r) => r.name.length),
    "TOTAL".length,
  );
  console.log(
    `[check-portal-budget] patient portal initial-load closure (${rows.length} asset(s)):\n`,
  );
  console.log(
    "  " +
      "asset".padEnd(namePad) +
      "  " +
      "raw".padStart(10) +
      "  " +
      "gzip".padStart(10) +
      "  " +
      "brotli".padStart(10),
  );
  for (const r of rows) {
    console.log(
      "  " +
        r.name.padEnd(namePad) +
        "  " +
        fmtKB(r.raw).padStart(10) +
        "  " +
        fmtKB(r.gz).padStart(10) +
        "  " +
        fmtKB(r.br).padStart(10),
    );
  }
  console.log(
    "  " +
      "TOTAL".padEnd(namePad) +
      "  " +
      fmtKB(totalRaw).padStart(10) +
      "  " +
      fmtKB(totalGz).padStart(10) +
      "  " +
      fmtKB(totalBr).padStart(10),
  );
  console.log("");
  console.log(`Budget: ${fmtKB(GZIP_BUDGET_BYTES)} gzipped.`);

  if (totalGz > GZIP_BUDGET_BYTES) {
    console.error(
      `[check-portal-budget] FAIL — gzipped total ${fmtKB(totalGz)} > budget ${fmtKB(GZIP_BUDGET_BYTES)} ` +
        `(over by ${fmtKB(totalGz - GZIP_BUDGET_BYTES)}).`,
    );
    console.error("");
    console.error(
      "Likely cause: a patient-portal file (artifacts/hims/src/pages/physio/Patient*,",
    );
    console.error(
      "artifacts/hims/src/lib/physio-portal-*) gained a static import that pulls a heavy",
    );
    console.error(
      "admin/CRM module into the `portal-*` chunk. Convert the offending import to a",
    );
    console.error(
      "dynamic `import()` or move the dependency behind a route boundary.",
    );
    console.error("");
    console.error(
      "If the growth is intentional, bump GZIP_BUDGET_BYTES in this file AND update the",
    );
    console.error(
      "`globPatterns` comment in artifacts/hims/vite.config.ts so the SW precache list",
    );
    console.error("and this budget stay in sync.");
    process.exit(1);
  }

  console.log(
    `[check-portal-budget] OK — under budget by ${fmtKB(GZIP_BUDGET_BYTES - totalGz)} gzipped.`,
  );
}

main();
