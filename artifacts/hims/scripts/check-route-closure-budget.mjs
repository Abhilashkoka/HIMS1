#!/usr/bin/env node
/**
 * check-route-closure-budget.mjs
 *
 * Build-time guardrail that fails the HIMS build when a critical
 * route's *initial-load closure* — every chunk the browser is
 * forced to download synchronously to render that route on a cold
 * visit — grows past its gzipped budget.
 *
 * Background — `check-chunk-budget.mjs` (Task #1206) catches the
 * regression where one *single* chunk balloons past 1 MB raw /
 * 350 KB gzipped. That misses the other common shape of regression:
 * a route that pulls in 4–5 chunks each just under the per-chunk
 * budget but which, summed, ship multiple MB on first paint. For
 * example, a route that statically imports `exceljs-vendor`
 * (≈ 269 KB gz) + `charts-vendor` (≈ 113 KB gz) + `jspdf-vendor`
 * (≈ 132 KB gz) would still pass every per-chunk check but ship
 * over 500 KB of vendor JS on top of the entry shell.
 *
 * `check-portal-budget.mjs` already enforces a closure-style budget
 * for the patient portal initial load. This script extends the same
 * idea to other documented critical routes (/login, /admin shell,
 * /opd home, /dashboard, /ipd, /pharmacy, /billing) — those are the
 * surfaces a clinician hits first thing in the morning, so a
 * multi-MB regression there directly hurts time-to-first-interactive
 * on slow hospital Wi-Fi.
 *
 * What this script does:
 *
 *   1. Walks `dist/public/assets/` and locates each critical route's
 *      page chunk by name (e.g. `Login-<hash>.js`).
 *   2. BFS-walks the transitive STATIC import graph from that page
 *      chunk. A "static" import is anything the browser must
 *      evaluate before the route can render — `from "./X.js"` /
 *      `export ... from "./X.js"` / bare `import "./X.js"`. Dynamic
 *      `import("./X.js")` calls and `__vite__mapDeps` preload
 *      metadata are ignored (those load lazily). The walk reuses the
 *      same parser as `check-sw-precache-graph.mjs` so the two
 *      scripts agree on what "static" means.
 *   3. Adds the entry CSS to the closure (Vite emits exactly one
 *      `index-<hash>.css` and the browser blocks first paint on it).
 *   4. Sums the gzipped size of every chunk in the closure.
 *   5. Fails (exit code 1) if the gzipped total exceeds the route's
 *      budget. The error message names which chunk in the closure
 *      contributed the most gzipped bytes, so it's obvious whether
 *      the right fix is to (a) split the heavy chunk further, (b)
 *      convert a static import inside the route to a dynamic
 *      `import()`, or (c) bump the budget intentionally.
 *
 * Why this is a sibling of `check-portal-budget.mjs` and not just an
 * extension of it — the patient portal closure is hand-curated
 * (entry CSS + entry JS + a fixed list of vendor chunks + the
 * `portal-*` chunk) because the portal is also the SW precache
 * surface and the two budgets need to stay in lockstep. Critical
 * admin/clinician routes are NOT precached and the set of chunks
 * each one pulls is dictated by Vite's `manualChunks` splitter —
 * walking the actual build output is the only way to track them
 * accurately.
 *
 * Updating a budget — when an intentional change pushes a route
 * over its budget you have three options:
 *   - prefer splitting (`manualChunks` in
 *     `artifacts/hims/vite.config.ts`, or moving the offending
 *     import inside the route behind a dynamic `import()`).
 *   - bump the per-route `gzipBudgetBytes` in CRITICAL_ROUTES
 *     below with a short justification, OR
 *   - if the route was renamed, rename the entry in CRITICAL_ROUTES
 *     to match.
 *
 * Exit codes:
 *   0 — every critical route's closure is within budget.
 *   1 — at least one route's closure is over budget.
 *   2 — internal error (no dist/, expected page chunk missing,
 *       referenced chunk missing on disk, …).
 */

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
// `ROUTE_CLOSURE_DIST_DIR` is a test-only override so the unit
// tests can point the script at a synthetic dist tree. Production
// builds leave this unset and use the real `dist/public/`.
const DIST = process.env.ROUTE_CLOSURE_DIST_DIR
  ? resolve(process.env.ROUTE_CLOSURE_DIST_DIR)
  : resolve(ROOT, "dist", "public");
const ASSETS = resolve(DIST, "assets");
// The closure report is written one level up from the served
// `public/` dir (i.e. `dist/route-closure-report.{json,md}`) so it
// ships as a build artifact without being served to browsers. CI
// uploads these files so per-route closure sizes can be tracked
// day-over-day without re-running the build. In tests `DIST` points
// at a synthetic `<tmp>/dist/public`, so its parent is `<tmp>/dist`
// — the report lands there too, keeping the layout identical.
const REPORT_DIR = resolve(DIST, "..");
const REPORT_JSON = resolve(REPORT_DIR, "route-closure-report.json");
const REPORT_MD = resolve(REPORT_DIR, "route-closure-report.md");

// Critical routes whose initial-load closure we budget. Each entry:
//   - `route`            human-readable URL for log lines and errors.
//   - `pageChunkName`    base name of the lazy-loaded page chunk
//                        emitted by Vite for this route (matched as
//                        `^<name>-<hash>.js$`). Must exist exactly
//                        once in `dist/public/assets/`.
//   - `gzipBudgetBytes`  hard ceiling on the gzipped sum of every
//                        chunk in the route's transitive static
//                        import graph (plus the entry CSS).
//   - `notes`            short justification for the budget value
//                        — what the closure looks like today and
//                        why this headroom was chosen.
//
// Budgets were picked at the end of Task #1211 with ~20–25 %
// headroom over the then-current closure size, so organic growth
// (a few new components, a translation key bump, …) does not
// trigger the build but a heavy vendor chunk being pulled in
// statically does.
const CRITICAL_ROUTES = [
  {
    route: "/login",
    pageChunkName: "Login",
    // Today (May 2026) /login closure ≈ 402 KB gz. The page is
    // intentionally minimal — anything that pushes it past 500 KB
    // gz almost certainly means an admin/CRM module leaked into
    // the auth path.
    gzipBudgetBytes: 500 * 1024,
    notes: "auth path; should stay minimal",
  },
  {
    route: "/admin",
    pageChunkName: "Administration",
    // Today closure ≈ 418 KB gz. Admin shell is a tabbed landing
    // page; 525 KB gz leaves room for one more sub-section without
    // tripping, but a charts-vendor / exceljs-vendor static import
    // would push it well past.
    gzipBudgetBytes: 525 * 1024,
    notes: "admin landing; tabs lazy-load their own chunks",
  },
  {
    route: "/opd",
    pageChunkName: "OPDModule",
    // Today closure ≈ 455 KB gz. OPD home statically imports the
    // patient flow pipeline and registration form — that is the
    // baseline; 575 KB gz keeps room for those to grow modestly
    // without letting a heavy export lib (exceljs / html2canvas)
    // creep in.
    gzipBudgetBytes: 575 * 1024,
    notes: "OPD home; pulls patient pipeline + registration form",
  },
  {
    route: "/dashboard",
    pageChunkName: "Dashboard",
    // Today closure ≈ 529 KB gz. Dashboard renders charts on first
    // paint, so `charts-vendor` is in the closure intentionally;
    // 650 KB gz leaves room for a couple more widgets but stops
    // short of a second 100+ KB vendor riding in for free.
    gzipBudgetBytes: 650 * 1024,
    notes: "dashboard; charts-vendor in closure by design",
  },
  {
    route: "/ipd",
    pageChunkName: "IpdModule",
    // Today (Jun 2026) /ipd closure ≈ 292 KB gz. IPD home pulls the
    // bed-board, admissions list, and the shared gateway-checkout
    // component; 360 KB gz (~20 % headroom) absorbs those growing
    // modestly but trips if exceljs-vendor / charts-vendor / qr-vendor
    // leaks into the static graph.
    gzipBudgetBytes: 360 * 1024,
    notes: "IPD home; bed board + admissions + gateway checkout",
  },
  {
    route: "/pharmacy",
    pageChunkName: "Pharmacy",
    // Today (Jun 2026) /pharmacy closure ≈ 286 KB gz — the QR designer
    // and barcode scanner are already lazy (see
    // check-page-chunk-budget.mjs). 350 KB gz (~20 % headroom) keeps
    // room for organic growth but catches the QR/barcode tooling or a
    // heavy export vendor being pulled back in statically.
    gzipBudgetBytes: 350 * 1024,
    notes: "pharmacy home; QR/barcode tooling stays lazy",
  },
  {
    route: "/billing",
    pageChunkName: "Billing",
    // Today (Jun 2026) /billing closure ≈ 326 KB gz. Billing renders
    // the invoice workspace + payment-collection dialog on first
    // paint; 400 KB gz (~20 % headroom) leaves room for those to grow
    // without letting a PDF/Excel export vendor ride in for free.
    gzipBudgetBytes: 400 * 1024,
    notes: "billing home; invoice workspace + payment dialog",
  },
];

// Vite hashes are 8+ chars of [A-Za-z0-9_-]; matching at least 6
// keeps us robust to length changes. The leading `-` prevents us
// from matching e.g. `LoginAudit-<hash>.js` when looking for
// `Login-<hash>.js`.
function pageChunkPattern(name) {
  return new RegExp(`^${name}-[A-Za-z0-9_-]{6,}\\.js$`);
}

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
      `[check-route-closure-budget] assets directory missing: ${ASSETS}`,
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

// Extract the set of sibling chunks this chunk imports STATICALLY.
// Mirrors `staticImportsOf` in `check-sw-precache-graph.mjs` — see
// that file for the rationale on which forms count as "static".
function staticImportsOf(chunkRel) {
  const full = resolve(ASSETS, chunkRel);
  const src = readFileSync(full, "utf8");
  const out = new Set();
  const fromRe = /\bfrom\s*["']\.\/([^"'\\\n]+\.js)["']/g;
  const sideRe = /(^|[^.\w$])import\s*["']\.\/([^"'\\\n]+\.js)["']/g;
  let m;
  while ((m = fromRe.exec(src))) out.add(m[1]);
  while ((m = sideRe.exec(src))) out.add(m[2]);
  return [...out];
}

// BFS-walk the transitive static import graph starting from
// `start` (a chunk filename relative to `assets/`). Returns the set
// of chunk filenames in the closure (including `start`). Throws on
// missing files so the caller can map that to exit code 2.
function walkClosure(start) {
  const visited = new Set();
  const queue = [start];
  while (queue.length > 0) {
    const chunk = queue.shift();
    if (visited.has(chunk)) continue;
    visited.add(chunk);
    const full = resolve(ASSETS, chunk);
    if (!safeStat(full)?.isFile()) {
      const err = new Error(
        `referenced chunk missing on disk: ${chunk}`,
      );
      err.chunk = chunk;
      throw err;
    }
    for (const imp of staticImportsOf(chunk)) {
      if (!visited.has(imp)) queue.push(imp);
    }
  }
  return [...visited];
}

// Vite emits exactly one entry CSS file (`index-<hash>.css`) and
// the browser blocks first paint on it. It is not part of the JS
// import graph but it IS part of every route's initial load, so
// the closure budget has to include it.
function findEntryCss(files) {
  const re = /^index-[A-Za-z0-9_-]{6,}\.css$/;
  return files.filter((f) => re.test(f));
}

// Render the machine-readable JSON report. `routes` is the per-route
// data collected in `main()`; each entry already carries its closure
// chunk list, totals, budget and status. The JSON is the source of
// truth for tracking day-over-day deltas; the Markdown sibling below
// is a human-friendly rendering of the same numbers.
function buildReportJson(routes, entryCssRows) {
  return {
    generatedAt: new Date().toISOString(),
    schemaVersion: 1,
    entryCss: entryCssRows.map((r) => ({
      name: r.name,
      rawBytes: r.raw,
      gzBytes: r.gz,
    })),
    routes: routes.map((r) => ({
      route: r.route,
      pageChunkName: r.pageChunkName,
      pageChunk: r.pageChunk,
      chunkCount: r.rows.length,
      totalRawBytes: r.totalRaw,
      totalGzBytes: r.totalGz,
      budgetGzBytes: r.budgetGz,
      // Positive = bytes of gzipped headroom left under budget;
      // negative = bytes over budget.
      headroomGzBytes: r.budgetGz - r.totalGz,
      headroomPct:
        r.budgetGz > 0
          ? Number(
              (((r.budgetGz - r.totalGz) / r.budgetGz) * 100).toFixed(1),
            )
          : 0,
      status: r.totalGz > r.budgetGz ? "over" : "ok",
      heaviestChunk: r.rows.length
        ? { name: r.rows[0].name, gzBytes: r.rows[0].gz }
        : null,
      notes: r.notes,
      chunks: r.rows.map((c) => ({
        name: c.name,
        kind: c.kind,
        rawBytes: c.raw,
        gzBytes: c.gz,
      })),
    })),
  };
}

// Render the human-readable Markdown report — a single table with one
// row per critical route plus a generated-at line, so a reviewer
// browsing the CI artifact can eyeball the closure sizes and headroom
// without parsing JSON.
function buildReportMarkdown(report) {
  const lines = [];
  lines.push("# HIMS critical-route closure report");
  lines.push("");
  lines.push(`_Generated: ${report.generatedAt}_`);
  lines.push("");
  lines.push(
    "Each row is a critical route's initial-load closure — the gzipped sum of every chunk the browser downloads synchronously to render that route on a cold visit, plus the entry CSS.",
  );
  lines.push("");
  lines.push(
    "| Route | Chunks | Raw | Gzipped | Budget (gz) | Headroom (gz) | Status |",
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | :---: |");
  for (const r of report.routes) {
    const headroom = r.headroomGzBytes;
    const headroomStr =
      (headroom >= 0 ? "" : "-") +
      fmtKB(Math.abs(headroom)) +
      ` (${r.headroomPct}%)`;
    lines.push(
      `| \`${r.route}\` | ${r.chunkCount} | ${fmtKB(
        r.totalRawBytes,
      )} | ${fmtKB(r.totalGzBytes)} | ${fmtKB(r.budgetGzBytes)} | ${headroomStr} | ${
        r.status === "over" ? "⚠️ OVER" : "✅ ok"
      } |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

// Persist both report formats next to dist/. Best-effort: a write
// failure (read-only FS, etc.) must NOT change the pass/fail verdict
// the budget check itself produced, so we warn and carry on rather
// than exit non-zero.
function writeReports(routes, entryCssRows) {
  const report = buildReportJson(routes, entryCssRows);
  try {
    writeFileSync(REPORT_JSON, JSON.stringify(report, null, 2) + "\n");
    writeFileSync(REPORT_MD, buildReportMarkdown(report));
    console.log(
      `[check-route-closure-budget] wrote closure report → ${REPORT_JSON} (+ .md)`,
    );
  } catch (err) {
    console.warn(
      `[check-route-closure-budget] could not write closure report: ${
        err && err.message ? err.message : err
      } — continuing.`,
    );
  }
}

function main() {
  const files = listAssets();
  const jsFiles = files.filter((f) => f.endsWith(".js"));

  if (jsFiles.length === 0) {
    console.error(
      "[check-route-closure-budget] no .js chunks found in dist/public/assets — Vite build produced no output?",
    );
    process.exit(2);
  }

  const entryCss = findEntryCss(files);
  if (entryCss.length === 0) {
    console.error(
      "[check-route-closure-budget] expected exactly one `index-*.css` entry style sheet in dist/public/assets, found 0 — chunk naming changed?",
    );
    process.exit(2);
  }

  /** @type {string[]} */
  const failures = [];
  // Per-route closure data accumulated for the build report
  // (dist/route-closure-report.{json,md}). One entry per critical
  // route, in declaration order.
  const reportRoutes = [];

  // Entry CSS rows (raw + gzipped) recorded once so the report can
  // surface the shared first-paint stylesheet cost separately.
  const entryCssRows = entryCss.map((name) => {
    const buf = readFileSync(resolve(ASSETS, name));
    return { name, raw: buf.length, gz: gzipSize(buf) };
  });

  console.log(
    `[check-route-closure-budget] checking ${CRITICAL_ROUTES.length} critical route closure(s).\n`,
  );

  for (const route of CRITICAL_ROUTES) {
    const pattern = pageChunkPattern(route.pageChunkName);
    const matches = jsFiles.filter((f) => pattern.test(f));
    if (matches.length === 0) {
      console.error(
        `[check-route-closure-budget] expected exactly one chunk matching ${pattern} for route ${route.route} ("${route.pageChunkName}"), found 0 — was the route renamed or removed?`,
      );
      console.error(
        "Update CRITICAL_ROUTES in this script (and the matching `lazy(() => import(...))` in artifacts/hims/src/App.tsx).",
      );
      process.exit(2);
    }
    if (matches.length > 1) {
      console.error(
        `[check-route-closure-budget] expected exactly one chunk matching ${pattern} for route ${route.route} ("${route.pageChunkName}"), found ${matches.length}: ${matches.join(", ")}.`,
      );
      console.error(
        "Tighten `pageChunkName` in CRITICAL_ROUTES so it picks exactly one.",
      );
      process.exit(2);
    }
    const startChunk = matches[0];

    let closure;
    try {
      closure = walkClosure(startChunk);
    } catch (err) {
      console.error(
        `[check-route-closure-budget] ${err && err.message ? err.message : err}.`,
      );
      console.error(
        "Either the build is partial/stale, or Vite renamed a chunk between emit and this script's run.",
      );
      process.exit(2);
    }

    const rows = [
      ...closure.map((c) => {
        const buf = readFileSync(resolve(ASSETS, c));
        return { name: c, kind: "js", raw: buf.length, gz: gzipSize(buf) };
      }),
      // Reuse the entry CSS rows measured once above rather than
      // re-reading + re-gzipping the same file for every route.
      ...entryCssRows.map((r) => ({ ...r, kind: "css" })),
    ];
    rows.sort((a, b) => b.gz - a.gz);

    let totalRaw = 0;
    let totalGz = 0;
    for (const r of rows) {
      totalRaw += r.raw;
      totalGz += r.gz;
    }

    const overBy = totalGz - route.gzipBudgetBytes;
    const status = overBy > 0 ? "OVER" : "ok";
    console.log(
      `  ${route.route.padEnd(14)}  ${rows.length.toString().padStart(2)} chunk(s)  ${fmtKB(totalRaw).padStart(10)} raw  ${fmtKB(totalGz).padStart(10)} gz  / budget ${fmtKB(route.gzipBudgetBytes).padStart(10)} gz  ${status}`,
    );

    reportRoutes.push({
      route: route.route,
      pageChunkName: route.pageChunkName,
      pageChunk: startChunk,
      notes: route.notes,
      budgetGz: route.gzipBudgetBytes,
      totalRaw,
      totalGz,
      rows,
    });

    if (overBy > 0) {
      const heaviest = rows[0];
      failures.push(
        `route ${route.route} closure is ${fmtKB(totalGz)} gzipped (over budget by ${fmtKB(overBy)}); heaviest chunk is ${heaviest.name} at ${fmtKB(heaviest.gz)} gz.`,
      );
    }
  }

  // Emit the build report before the pass/fail verdict so the numbers
  // are captured whether or not a route is over budget. Write failures
  // (exit 2) earlier in the loop bail before this point, which is fine —
  // a partial/stale build has nothing meaningful to report.
  writeReports(reportRoutes, entryCssRows);

  console.log("");

  if (failures.length > 0) {
    console.error(
      `[check-route-closure-budget] FAIL — ${failures.length} route(s) over their closure budget:`,
    );
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    console.error("");
    console.error(
      "Likely cause: a new static `import` inside the route (or one of its synchronously-",
    );
    console.error(
      "imported children) pulled a heavy vendor chunk — exceljs-vendor, charts-vendor,",
    );
    console.error(
      "html2canvas-vendor, qr-vendor, etc. — into the route's static graph. Convert the",
    );
    console.error(
      "offending import to a dynamic `await import(...)` so the chunk only downloads when",
    );
    console.error(
      "the user actually opens that feature, OR move the dependency behind a route boundary.",
    );
    console.error("");
    console.error(
      "If the growth is intentional, bump `gzipBudgetBytes` for the affected route in",
    );
    console.error(
      "CRITICAL_ROUTES (artifacts/hims/scripts/check-route-closure-budget.mjs) with a short",
    );
    console.error("justification.");
    process.exit(1);
  }

  console.log(
    `[check-route-closure-budget] OK — every critical route within its closure budget.`,
  );
}

main();
