#!/usr/bin/env node
/**
 * check-sw-precache-graph.mjs
 *
 * Build-time guardrail that fails the HIMS build when the entry
 * chunk's transitive STATIC import graph references any chunk that
 * the service worker does not precache.
 *
 * Background — Task #1225 traced a fully-blank patient PWA on
 * offline reload to a single static `import` that the production
 * entry chunk (`assets/index-*.js`) had picked up at build time
 * pointing into `assets/jspdf-vendor-*.js`. The SW precaches
 * `index.html`, the entry chunk, and a hand-curated list of vendor
 * chunks — but `jspdf-vendor` was NOT on that list, so an offline
 * reload would serve the precached `/index.html`, the browser would
 * try to fetch `assets/jspdf-vendor-*.js` over the network, the
 * fetch would fail, the entry chunk would never finish evaluating,
 * React would never mount, and the patient would see a blank page.
 *
 * The same failure mode could come back at any time: a future code
 * change that adds a static `import` of a heavy lib (or that lets
 * Vite hoist the `__vitePreload` helper into a non-precached chunk
 * via `manualChunks`) will silently re-break the patient portal
 * offline. Catching it today required hand-tracing the entry's
 * static imports and running the slow
 * `portal-hep-offline-fresh-device*` Playwright specs. This script
 * makes the check fast and automatic.
 *
 * What this script does:
 *
 *   1. Reads `dist/public/index.html` to find the entry chunk(s)
 *      Vite stamped into the shell.
 *   2. BFS-walks the transitive STATIC import graph of those entry
 *      chunks. A "static" import here is anything the browser is
 *      forced to evaluate before the entry finishes — namely
 *      `from "./X.js"` (named/default/namespace imports and
 *      re-exports) and bare side-effect `import "./X.js"`. Dynamic
 *      `import("./X.js")` calls and `__vite__mapDeps` preload
 *      metadata are ignored, because those are fetched lazily and a
 *      missing one only breaks the page that triggers them, not the
 *      shell.
 *   3. Fails (exit code 1) if any chunk in that transitive graph is
 *      not matched by the SW precache `globPatterns` mirror below.
 *      The error message names the offending chunk and which chunk
 *      pulled it in, so it's obvious whether to (a) add a glob to
 *      the SW precache list (and the `check-sw-precache-budget.mjs`
 *      mirror) or (b) convert the offending source `import` into a
 *      dynamic `await import(...)` so it stops riding inside the
 *      entry's static graph.
 *
 * Why this catches what `check-sw-precache-budget.mjs` misses —
 * the budget script only verifies that the *precached* chunks fit
 * under the install cap. It cannot tell whether the entry chunk
 * needs something *outside* that precache list to even finish
 * evaluating. That's exactly the regression Task #1225 hit: the
 * precache was well under budget, the offline install succeeded,
 * the SW served `/index.html` from cache — but the entry chunk
 * statically referenced `jspdf-vendor` which the SW had never
 * downloaded.
 *
 * Mirror of `globPatterns` — keep `SW_PRECACHE_GLOBS` below in
 * lockstep with the same list in:
 *   - `artifacts/hims/vite.config.ts`
 *     (`VitePWA({ injectManifest: { globPatterns } })`)
 *   - `artifacts/hims/scripts/check-sw-precache-budget.mjs`
 *     (`SW_PRECACHE_GLOBS`)
 *
 * Exit codes:
 *   0 — entry chunk's transitive static import graph is fully
 *       contained in the SW precache.
 *   1 — at least one chunk in the graph is not precached.
 *   2 — internal error (no dist/, no entry chunk in index.html,
 *       chunk file referenced but missing on disk, …).
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
// `SW_PRECACHE_GRAPH_DIST_DIR` is a test-only override so the unit
// tests can point the script at a synthetic dist tree. Production
// builds leave this unset and use the real `dist/public/` from the
// Vite output.
const DIST = process.env.SW_PRECACHE_GRAPH_DIST_DIR
  ? resolve(process.env.SW_PRECACHE_GRAPH_DIST_DIR)
  : resolve(ROOT, "dist", "public");

// Mirror of the `globPatterns` array in `artifacts/hims/vite.config.ts`
// (`VitePWA({ injectManifest: { globPatterns } })`) — see the file
// header for the keep-in-sync rule.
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

// Convert a `vite-plugin-pwa` glob (single `*` matches anything
// except a path separator) into a regex anchored against the file's
// path relative to `dist/public/`.
function globToRegex(glob) {
  let pattern = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  pattern = pattern.replace(/\*/g, "[^/]*");
  return new RegExp("^" + pattern + "$");
}

function matchesAnyGlob(rel, regexes) {
  return regexes.some((r) => r.test(rel));
}

// Find the entry chunk(s) Vite stamped into the served HTML shell.
// `vite-plugin-pwa` precaches `index.html`, so whatever the browser
// loads from there on a cold offline reload is what the entry's
// transitive static graph has to be reachable from. Most builds emit
// a single entry; we still collect all of them so a future
// multi-entry split doesn't silently bypass the check.
function findEntryChunks() {
  const indexHtml = resolve(DIST, "index.html");
  if (!safeStat(indexHtml)?.isFile()) {
    console.error(
      `[check-sw-precache-graph] dist HTML missing: ${indexHtml}`,
    );
    console.error(
      "Run `pnpm --filter @workspace/hims run build` (or the Vite build that calls this script) first.",
    );
    process.exit(2);
  }
  const html = readFileSync(indexHtml, "utf8");
  // Match `<script type="module" src="/.../assets/index-XYZ.js">`
  // and the matching `<link rel="modulepreload" href="...">` tags
  // Vite injects. Both forms reference the entry as `assets/index-*.js`.
  const out = new Set();
  const re = /(?:src|href)\s*=\s*["']([^"']*\/assets\/index-[A-Za-z0-9_-]+\.js)["']/g;
  let m;
  while ((m = re.exec(html))) {
    // Strip everything before `assets/` so the result is the
    // dist-relative path our globs and on-disk lookups expect.
    const rel = m[1].replace(/^.*?assets\//, "assets/");
    out.add(rel);
  }
  if (out.size === 0) {
    console.error(
      "[check-sw-precache-graph] could not find an `assets/index-*.js` <script>/<link> tag in dist/public/index.html.",
    );
    console.error(
      "If Vite started emitting the entry chunk under a different name, update the regex in this script (and the matching `assets/index-*.js` glob in artifacts/hims/vite.config.ts).",
    );
    process.exit(2);
  }
  return [...out];
}

// Extract the set of sibling chunks this chunk imports STATICALLY.
// We only care about imports that the browser is forced to evaluate
// before the entry finishes — namely:
//   - `from "./X.js"`            (named/default/namespace imports)
//   - `export ... from "./X.js"` (re-exports — `from` keyword still matches)
//   - `import "./X.js"`          (bare side-effect import)
// We DO NOT count:
//   - `import("./X.js")` dynamic imports
//   - `__vite__mapDeps([...])` preload metadata strings (those are
//     ferried to `__vitePreload` and only fetched if/when the
//     dynamic import that uses them actually runs)
// The chunk filenames Vite emits never contain quotes, slashes (other
// than the leading `./`), or backslashes, so a simple regex over the
// minified source is sufficient and avoids pulling in a JS parser.
function staticImportsOf(chunkRel) {
  const full = resolve(DIST, chunkRel);
  const src = readFileSync(full, "utf8");
  const out = new Set();
  // `from "./X.js"` / `from'./X.js'` — covers both `import ... from`
  // and `export ... from` because both use the `from` keyword.
  const fromRe = /\bfrom\s*["']\.\/([^"'\\\n]+\.js)["']/g;
  // Bare side-effect `import "./X.js"`. The leading boundary
  // (`(^|[^.\w$])`) prevents matching the trailing `import` inside
  // `dynamicImport` or property accesses like `obj.import`. We also
  // explicitly exclude `import(` (dynamic) by requiring a quote
  // immediately after the optional whitespace.
  const sideRe = /(^|[^.\w$])import\s*["']\.\/([^"'\\\n]+\.js)["']/g;
  let m;
  while ((m = fromRe.exec(src))) out.add(posix.join("assets", m[1]));
  while ((m = sideRe.exec(src))) out.add(posix.join("assets", m[2]));
  // Defensive sanity check — if this chunk lives under
  // `assets/` (the only place Vite emits chunks today) but a sibling
  // import resolves outside `assets/`, something has changed
  // upstream we should know about. Today every entry-graph chunk is
  // a direct sibling of the entry under `assets/`, so the
  // `posix.join("assets", ...)` above is correct.
  return [...out];
}

function main() {
  const distStat = safeStat(DIST);
  if (!distStat || !distStat.isDirectory()) {
    console.error(
      `[check-sw-precache-graph] dist directory missing: ${DIST}`,
    );
    console.error(
      "Run `pnpm --filter @workspace/hims run build` (or the Vite build that calls this script) first.",
    );
    process.exit(2);
  }

  const entryChunks = findEntryChunks();
  const regexes = SW_PRECACHE_GLOBS.map(globToRegex);

  // BFS the static import graph. `visited` tracks chunks we've
  // already parsed so cycles (Rollup occasionally emits chunks that
  // re-export from a sibling that re-imports back) don't hang the
  // walk. `importedBy` records the first chunk that pulled each
  // node in, purely so the failure message can name a culprit.
  const visited = new Set();
  const importedBy = new Map();
  const offenders = [];
  const queue = [];
  for (const e of entryChunks) {
    importedBy.set(e, "dist/public/index.html");
    queue.push(e);
  }

  while (queue.length > 0) {
    const chunk = queue.shift();
    if (visited.has(chunk)) continue;
    visited.add(chunk);

    if (!matchesAnyGlob(chunk, regexes)) {
      offenders.push({ chunk, importedBy: importedBy.get(chunk) });
      // Keep walking — a single offender is enough to fail the
      // build, but listing every offender at once helps the
      // engineer fix them in one pass instead of rebuild-fail-fix
      // ping-pong.
    }

    const full = resolve(DIST, chunk);
    if (!safeStat(full)?.isFile()) {
      console.error(
        `[check-sw-precache-graph] referenced chunk missing on disk: ${chunk} (imported by ${importedBy.get(chunk)}).`,
      );
      console.error(
        "Either the build is partial/stale, or Vite renamed an entry-graph chunk between emit and this script's run.",
      );
      process.exit(2);
    }

    let imports;
    try {
      imports = staticImportsOf(chunk);
    } catch (err) {
      console.error(
        `[check-sw-precache-graph] failed to read ${chunk}: ${err && err.message ? err.message : err}`,
      );
      process.exit(2);
    }
    for (const imp of imports) {
      if (!importedBy.has(imp)) importedBy.set(imp, chunk);
      if (!visited.has(imp)) queue.push(imp);
    }
  }

  if (offenders.length > 0) {
    console.error(
      `[check-sw-precache-graph] FAIL — entry chunk's transitive static import graph references ${offenders.length} chunk(s) that the service worker does NOT precache:`,
    );
    for (const o of offenders) {
      console.error(`  - ${o.chunk}  (imported by ${o.importedBy})`);
    }
    console.error("");
    console.error(
      "On a cold offline reload the SW serves `/index.html` from the precache, the browser tries to fetch the chunks above over the network, the fetch fails, the entry chunk never finishes evaluating, React never mounts, and the patient sees a blank page (Task #1225).",
    );
    console.error("");
    console.error("Fix one of two ways:");
    console.error(
      "  1. Convert the offending source `import` to a dynamic `await import(...)` so it stops riding inside the entry's static graph (preferred — keeps the precache small).",
    );
    console.error(
      "  2. Add a matching glob to `globPatterns` in artifacts/hims/vite.config.ts AND to `SW_PRECACHE_GLOBS` in this script AND in artifacts/hims/scripts/check-sw-precache-budget.mjs (and confirm the new asset still fits under that script's raw/gzip budget).",
    );
    process.exit(1);
  }

  console.log(
    `[check-sw-precache-graph] OK — entry chunk's transitive static import graph (${visited.size} chunk(s)) is fully contained in the SW precache.`,
  );
}

main();
