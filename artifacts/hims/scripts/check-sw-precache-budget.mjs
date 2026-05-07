#!/usr/bin/env node
/**
 * check-sw-precache-budget.mjs
 *
 * Build-time guardrail that fails the HIMS build when the service
 * worker's precache manifest grows past its byte budget.
 *
 * Background — Task #1200 added `check-portal-budget.mjs`, which
 * tracks the patient-portal *initial-load closure* (entry shell +
 * react-vendor + query-vendor + portal-* chunks + entry CSS). The SW
 * precache list (`globPatterns` in `artifacts/hims/vite.config.ts`)
 * is a strict superset of that closure: it also pulls
 * `radix-vendor`, `icons-vendor`, `style-utils-vendor`, and
 * `router-vendor` so the patient portal works fully offline. At the
 * time this script was added the precache total was ~1016 KiB raw
 * (the `vite-plugin-pwa` build log line "precache 14 entries
 * (1016.71 KiB)"), uncomfortably close to iOS Safari's ~50 MB total
 * + per-install cache headroom — a single chunky upgrade
 * (lucide-react adding hundreds of icons, a radix-ui major bump, …)
 * could push the install over the limit and start failing offline
 * installs silently.
 *
 * What this script does:
 *
 *   1. Walks `dist/public/` recursively (i.e. the freshly-emitted
 *      Vite build output that the SW precaches against).
 *   2. Picks the files that match the SW's `globPatterns` (mirrored
 *      from `artifacts/hims/vite.config.ts` — see SW_PRECACHE_GLOBS
 *      below). The matching is glob-against-relative-path so the
 *      list stays in lockstep with what `vite-plugin-pwa` actually
 *      stamps into `self.__WB_MANIFEST`.
 *   3. Computes the raw, gzip, and brotli size of each file and the
 *      sum across them.
 *   4. Fails (exit code 1) if either the raw total exceeds
 *      RAW_BUDGET_BYTES or the gzipped total exceeds
 *      GZIP_BUDGET_BYTES.
 *   5. Prints a WARN line (and still exits 0) if either total is
 *      above SOFT_WARN_RATIO of its budget but still under the hard
 *      cap, so admins get a heads-up before the next chunky upgrade
 *      actually breaks the build.
 *
 * Why both raw *and* gzipped — iOS Safari counts uncompressed bytes
 * against its per-origin cache cap, so the raw total is what
 * actually decides whether an offline install succeeds. The gzipped
 * total is the secondary signal that mirrors what slow-network
 * patients actually download on the first install.
 *
 * Updating the budget — when an intentional change pushes the SW
 * precache over the budget (new vendor pinned for offline, new
 * portal page, dependency upgrade, …), bump RAW_BUDGET_BYTES /
 * GZIP_BUDGET_BYTES below AND update the matching note next to the
 * `globPatterns` block in `artifacts/hims/vite.config.ts` so the SW
 * precache list and this budget stay in sync.
 *
 * Exit codes:
 *   0 — under budget
 *   1 — over budget (raw or gzipped total exceeds its cap)
 *   2 — internal error (no dist/, expected pattern matched no files,
 *       …)
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  gzipSync,
  brotliCompressSync,
  constants as zlibConstants,
} from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
// `SW_PRECACHE_DIST_DIR` is a test-only override so the soft-warn /
// hard-fail unit tests can point the script at a synthetic dist tree
// without having to run a full Vite build. Production builds leave
// this unset and use the real `dist/public/` from the Vite output.
const DIST = process.env.SW_PRECACHE_DIST_DIR
  ? resolve(process.env.SW_PRECACHE_DIST_DIR)
  : resolve(ROOT, "dist", "public");

// 1.5 MB raw / 500 KB gzipped — generous headroom over the
// ~1016 KiB raw / ~310 KiB gzipped measured at the time this script
// was added, but well under iOS Safari's per-install cache headroom.
// If you bump these, also bump the matching note next to the
// `globPatterns` block in `artifacts/hims/vite.config.ts` so the SW
// precache list and this budget stay in sync.
//
// SOFT_WARN_RATIO — Task #1212. When the raw or gzipped total
// crosses this fraction of its hard budget but is still under the
// cap, the script prints a WARN line (and still exits 0) so admins
// see the precache creeping up *before* the next chunky upgrade
// actually fails the build. Currently 0.8 (i.e. 80% of budget —
// ~1228.8 KB raw / 400 KB gzipped). Move this in lockstep with the
// hard budget below; the same matching note next to `globPatterns`
// in `artifacts/hims/vite.config.ts` calls out both numbers.
// `SW_PRECACHE_RAW_BUDGET_BYTES` / `SW_PRECACHE_GZIP_BUDGET_BYTES` /
// `SW_PRECACHE_SOFT_WARN_RATIO` are test-only overrides so the unit
// tests can drive the under-soft / soft-warn / hard-fail branches
// against a tiny synthetic dist tree without having to assemble
// >1.2 MB of fixture bytes. Production builds leave them unset.
function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}
const RAW_BUDGET_BYTES = envNumber("SW_PRECACHE_RAW_BUDGET_BYTES", 1536 * 1024);
const GZIP_BUDGET_BYTES = envNumber("SW_PRECACHE_GZIP_BUDGET_BYTES", 500 * 1024);
const SOFT_WARN_RATIO = envNumber("SW_PRECACHE_SOFT_WARN_RATIO", 0.8);

// Mirror of the `globPatterns` array in `artifacts/hims/vite.config.ts`
// (`VitePWA({ injectManifest: { globPatterns } })`). Keep these two
// lists in lockstep — `vite-plugin-pwa` uses these globs to decide
// what gets stamped into `self.__WB_MANIFEST` (and therefore what
// the service worker downloads on install), and this script uses
// them to total what that download will weigh.
const SW_PRECACHE_GLOBS = [
  "index.html",
  "manifest.json",
  "favicon.svg",
  "assets/index-*.css",
  "assets/index-*.js",
  "assets/react-vendor-*.js",
  "assets/query-vendor-*.js",
  "assets/router-vendor-*.js",
  "assets/radix-vendor-*.js",
  "assets/icons-vendor-*.js",
  "assets/style-utils-vendor-*.js",
  // i18n-vendor is statically referenced by the entry chunk
  // (`src/main.tsx` does `import "./i18n";`); without precaching it
  // an offline reload boots the SW shell but fails to fetch
  // `i18n-vendor-*.js`, the React app never mounts, and the
  // `portal-hep-offline-fresh-device*` specs go red. Keep this in
  // lockstep with the matching glob in `artifacts/hims/vite.config.ts`
  // (Task #1225).
  "assets/i18n-vendor-*.js",
  "assets/portal-*.js",
];

function safeStat(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function listDistFiles() {
  const stat = safeStat(DIST);
  if (!stat || !stat.isDirectory()) {
    console.error(
      `[check-sw-precache-budget] dist directory missing: ${DIST}`,
    );
    console.error(
      "Run `pnpm --filter @workspace/hims run build` (or the Vite build that calls this script) first.",
    );
    process.exit(2);
  }
  const out = [];
  function walk(dir) {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const s = safeStat(full);
      if (!s) continue;
      if (s.isDirectory()) {
        walk(full);
      } else if (s.isFile()) {
        out.push(full);
      }
    }
  }
  walk(DIST);
  return out;
}

// Convert a `vite-plugin-pwa` glob (which uses the same syntax as
// `workbox-build` — single `*` matches anything except a path
// separator) into a regex anchored against the file's path relative
// to `dist/public/`. Our globs only use literal characters and `*`,
// so this minimal converter is sufficient — if the globPatterns list
// ever grows `**` or `?` syntax, expand this here too.
function globToRegex(glob) {
  let pattern = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  pattern = pattern.replace(/\*/g, "[^/]*");
  return new RegExp("^" + pattern + "$");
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
  const allFiles = listDistFiles();
  // File paths normalized to POSIX-style relative paths so the globs
  // (which are POSIX-style) compare correctly on every host.
  const relFiles = allFiles.map((full) => ({
    full,
    rel: relative(DIST, full).split(sep).join("/"),
  }));

  const compiledGlobs = SW_PRECACHE_GLOBS.map((g) => ({
    glob: g,
    regex: globToRegex(g),
  }));

  // Each glob must hit at least one file. If a `manualChunks` rename
  // in vite.config.ts drops `portal-*` (or renames `react-vendor` to
  // `vendor-react`), this script would silently report "0 KB" for
  // that pattern and falsely pass. Bail loudly instead.
  const missing = compiledGlobs.filter(
    (g) => !relFiles.some((f) => g.regex.test(f.rel)),
  );
  if (missing.length > 0) {
    console.error(
      "[check-sw-precache-budget] expected SW precache globs matched no files in dist/public — chunk naming or globPatterns changed?",
    );
    for (const g of missing) {
      console.error(`  - ${g.glob}`);
    }
    console.error(
      "Update SW_PRECACHE_GLOBS in this script and the matching `globPatterns` block in artifacts/hims/vite.config.ts.",
    );
    process.exit(2);
  }

  // De-dupe across globs by relative path — `vite-plugin-pwa` only
  // precaches each asset once even when multiple globs match it.
  const matchedByPath = new Map();
  for (const g of compiledGlobs) {
    for (const f of relFiles) {
      if (!g.regex.test(f.rel)) continue;
      if (matchedByPath.has(f.rel)) continue;
      matchedByPath.set(f.rel, { rel: f.rel, full: f.full, glob: g.glob });
    }
  }

  const rows = Array.from(matchedByPath.values())
    .map((m) => {
      const buf = readFileSync(m.full);
      return {
        rel: m.rel,
        glob: m.glob,
        raw: buf.length,
        gz: gzipSize(buf),
        br: brotliSize(buf),
      };
    })
    .sort((a, b) => b.raw - a.raw);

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
    ...rows.map((r) => r.rel.length),
    "TOTAL".length,
  );
  console.log(
    `[check-sw-precache-budget] service worker precache manifest (${rows.length} asset(s)):\n`,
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
        r.rel.padEnd(namePad) +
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
  console.log(
    `Budget: ${fmtKB(RAW_BUDGET_BYTES)} raw, ${fmtKB(GZIP_BUDGET_BYTES)} gzipped.`,
  );

  const overRaw = totalRaw > RAW_BUDGET_BYTES;
  const overGz = totalGz > GZIP_BUDGET_BYTES;
  if (overRaw || overGz) {
    if (overRaw) {
      console.error(
        `[check-sw-precache-budget] FAIL — raw total ${fmtKB(totalRaw)} > budget ${fmtKB(RAW_BUDGET_BYTES)} ` +
          `(over by ${fmtKB(totalRaw - RAW_BUDGET_BYTES)}).`,
      );
    }
    if (overGz) {
      console.error(
        `[check-sw-precache-budget] FAIL — gzipped total ${fmtKB(totalGz)} > budget ${fmtKB(GZIP_BUDGET_BYTES)} ` +
          `(over by ${fmtKB(totalGz - GZIP_BUDGET_BYTES)}).`,
      );
    }
    console.error("");
    console.error(
      "The SW precache list grew past its install cap. The biggest contributors",
    );
    console.error(
      "are at the top of the table above — usually a vendor chunk that pulled",
    );
    console.error(
      "in extra dependencies (radix-vendor, icons-vendor, style-utils-vendor),",
    );
    console.error(
      "a fattened portal-* chunk, or a new asset that started matching one of",
    );
    console.error("the globs.");
    console.error("");
    console.error(
      "If the growth is intentional, bump RAW_BUDGET_BYTES / GZIP_BUDGET_BYTES",
    );
    console.error(
      "in this file AND update the matching note next to `globPatterns` in",
    );
    console.error(
      "artifacts/hims/vite.config.ts so the SW precache list and this budget",
    );
    console.error("stay in sync.");
    process.exit(1);
  }

  // Soft-warn (Task #1212) — flag when either total has crept past
  // SOFT_WARN_RATIO of its hard budget but is still under the cap,
  // so admins see the precache approaching the limit before the next
  // chunky upgrade actually fails the build. Name the biggest
  // contributor (rows are already sorted by raw size, descending) so
  // it's obvious which vendor is closing in on the cap.
  const rawSoftLimit = RAW_BUDGET_BYTES * SOFT_WARN_RATIO;
  const gzSoftLimit = GZIP_BUDGET_BYTES * SOFT_WARN_RATIO;
  const softRaw = totalRaw > rawSoftLimit;
  const softGz = totalGz > gzSoftLimit;
  if (softRaw || softGz) {
    const biggestRaw = rows[0];
    const biggestGz = rows.reduce((a, b) => (b.gz > a.gz ? b : a), rows[0]);
    const pct = (n, d) => ((n / d) * 100).toFixed(1) + "%";
    if (softRaw) {
      console.warn(
        `[check-sw-precache-budget] WARN — raw total ${fmtKB(totalRaw)} is ${pct(totalRaw, RAW_BUDGET_BYTES)} of budget ${fmtKB(RAW_BUDGET_BYTES)} ` +
          `(soft threshold ${fmtKB(rawSoftLimit)} = ${(SOFT_WARN_RATIO * 100).toFixed(0)}%). ` +
          `Biggest contributor: ${biggestRaw.rel} (${fmtKB(biggestRaw.raw)} raw).`,
      );
    }
    if (softGz) {
      console.warn(
        `[check-sw-precache-budget] WARN — gzipped total ${fmtKB(totalGz)} is ${pct(totalGz, GZIP_BUDGET_BYTES)} of budget ${fmtKB(GZIP_BUDGET_BYTES)} ` +
          `(soft threshold ${fmtKB(gzSoftLimit)} = ${(SOFT_WARN_RATIO * 100).toFixed(0)}%). ` +
          `Biggest contributor: ${biggestGz.rel} (${fmtKB(biggestGz.gz)} gzipped).`,
      );
    }
    console.warn(
      "[check-sw-precache-budget] WARN — investigate the next chunky upgrade before it pushes the precache over the hard cap.",
    );
  }

  console.log(
    `[check-sw-precache-budget] OK — under budget by ${fmtKB(RAW_BUDGET_BYTES - totalRaw)} raw, ${fmtKB(GZIP_BUDGET_BYTES - totalGz)} gzipped.`,
  );
}

main();
