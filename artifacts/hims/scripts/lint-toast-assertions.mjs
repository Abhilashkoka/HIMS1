#!/usr/bin/env node
/**
 * lint-toast-assertions.mjs
 *
 * Static guard that prevents the strict-mode flake in
 * webhook-subs-copy-link.spec.ts from creeping back into the
 * artifacts/hims/e2e/ suite. The shadcn/Radix Toast pipeline mounts
 * a hidden sr-only "announce" mirror alongside the visible toast
 * root, so toast title + description text appears twice in the DOM.
 * A naive `page.getByText(...)` assertion against toast copy
 * therefore resolves to two elements and trips Playwright's
 * strict-mode check — see artifacts/hims/e2e/_helpers/toast.ts and
 * the gotcha comment in artifacts/hims/src/components/ui/toast.tsx.
 *
 * What we forbid (in artifacts/hims/e2e/*.spec.ts only):
 *
 *   1. `getByRole("status")` outside the helper — the helper is the
 *      single canonical scoping point. If you need the status role
 *      elsewhere, use `expectToast` / `toastLocator` from
 *      `_helpers/toast.ts` instead.
 *
 *   2. `[data-component-name="ToastTitle"]` selectors — that
 *      attribute is injected by a Replit dev plugin
 *      (vite-plugin-cartographer) and is NOT portable. The original
 *      saved-views migration spec used it as a workaround; it is
 *      banned now that the helper exists.
 *
 *   3. `getByText(...)` calls whose argument matches a toast title
 *      we found by harvesting `toast({...})` invocations across
 *      `artifacts/hims/src/`. Anything that the app shows as a toast
 *      title must go through `expectToast`.
 *
 * Escape hatch:
 *
 *   Add `// allow-direct-toast-locator` on the SAME line as the
 *   forbidden call (or on the line immediately above it) to silence
 *   the rule for that call site. Use sparingly and explain why
 *   inline.
 *
 * Exit codes:
 *   0 — clean
 *   1 — at least one violation
 *   2 — internal error (bad config, no specs found, ...)
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const E2E_DIR = join(ROOT, "e2e");
const HELPER_FILE = join(E2E_DIR, "_helpers", "toast.ts");
const SRC_DIR = join(ROOT, "src");
const ESCAPE_TAG = "allow-direct-toast-locator";

const FORBIDDEN_PATTERNS = [
  {
    id: "direct-status-role",
    regex: /getByRole\(\s*["']status["']/g,
    message:
      'Use `expectToast(page, …)` from e2e/_helpers/toast.ts instead of calling `getByRole("status")` directly.',
  },
  {
    id: "data-component-name-toast",
    regex: /data-component-name=["']Toast(Title|Description|Root)["']/g,
    message:
      "`data-component-name` is injected by a Replit dev plugin and is not portable. Use `expectToast` from e2e/_helpers/toast.ts.",
  },
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function harvestToastTitles() {
  const titles = new Set();
  if (!safeStat(SRC_DIR)) return titles;
  // Match `title: "…"` and `title: '…'` occurrences inside source
  // files. We do not try to parse TypeScript — a syntactic regex on
  // single-line title strings catches the vast majority of `toast({
  // title: "…" })` callsites and is good enough for a lint check.
  const titleRegex = /title:\s*(["'])((?:\\.|(?!\1).)*)\1/g;
  for (const file of walk(SRC_DIR)) {
    if (!/\.(t|j)sx?$/.test(file)) continue;
    let body;
    try {
      body = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const match of body.matchAll(titleRegex)) {
      const title = match[2];
      if (
        title &&
        // Toast titles are short, human-readable strings. Filter out
        // obviously-not-toast candidates (URLs, paths, css classes,
        // i18n keys, single words like "id" used as React props).
        title.length >= 4 &&
        title.length <= 120 &&
        / /.test(title) &&
        !/^https?:\/\//.test(title) &&
        !/^[a-z][a-z0-9_-]*$/.test(title)
      ) {
        titles.add(title);
      }
    }
  }
  return titles;
}

function safeStat(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function escapeForRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildToastTextRegex(titles) {
  if (titles.size === 0) return null;
  // Match `<page-like>.getByText("…")` against a known toast title.
  // We deliberately scope to Page-like receivers (page, pageA, tabB,
  // otherPage, …) because `<scopedLocator>.getByText(...)` — e.g.
  // `conflictDialog.getByText(...)` — is already strict-mode safe:
  // the announce mirror lives outside the dialog/locator subtree, so
  // the scoped match can only resolve to the intended node.
  //
  // Receiver heuristic: any identifier whose name contains the
  // substring "page" or "tab" (case-insensitive). This covers every
  // Page-variable name in the current suite without a maintained
  // allowlist. Genuine non-Page locators that happen to embed "page"
  // (e.g. a hypothetical `pageHeader`) can opt out via the
  // `// allow-direct-toast-locator` escape hatch.
  //
  // We also do not match regex-form arguments — those are usually
  // deliberate scoped regexes and the helper is the recommended
  // upgrade path for them via code review, not lint.
  const alternation = [...titles]
    .map((t) => escapeForRegex(t))
    .join("|");
  return new RegExp(
    // \b lets the identifier start with the keyword itself (`page.`,
    // `tab.`) instead of requiring a prefix.
    String.raw`\b[\w$]*(?:[Pp]age|[Tt]ab)[\w$]*\.getByText\(\s*(["'])(?:` +
      alternation +
      String.raw`)\1`,
    "g",
  );
}

function lineOf(body, index) {
  return body.slice(0, index).split("\n").length;
}

function lineHasEscape(lines, oneIndexedLine) {
  const i = oneIndexedLine - 1;
  if (i < 0 || i >= lines.length) return false;
  if (lines[i].includes(ESCAPE_TAG)) return true;
  if (i > 0 && lines[i - 1].includes(ESCAPE_TAG)) return true;
  return false;
}

function lintFile(file, toastTextRegex) {
  const violations = [];
  let body;
  try {
    body = readFileSync(file, "utf8");
  } catch (e) {
    return [{ line: 0, message: `Could not read file: ${e.message}` }];
  }
  const lines = body.split("\n");
  const helperFile = resolve(file) === resolve(HELPER_FILE);

  for (const rule of FORBIDDEN_PATTERNS) {
    if (helperFile && rule.id === "direct-status-role") continue;
    rule.regex.lastIndex = 0;
    let m;
    while ((m = rule.regex.exec(body)) !== null) {
      const line = lineOf(body, m.index);
      if (lineHasEscape(lines, line)) continue;
      violations.push({ line, ruleId: rule.id, message: rule.message });
    }
  }

  if (toastTextRegex && !helperFile) {
    toastTextRegex.lastIndex = 0;
    let m;
    while ((m = toastTextRegex.exec(body)) !== null) {
      const line = lineOf(body, m.index);
      if (lineHasEscape(lines, line)) continue;
      violations.push({
        line,
        ruleId: "getbytext-toast-title",
        message:
          "`getByText(...)` argument matches a known toast title. Use `expectToast(page, …)` from e2e/_helpers/toast.ts.",
      });
    }
  }
  return violations;
}

function main() {
  const stat = safeStat(E2E_DIR);
  if (!stat || !stat.isDirectory()) {
    console.error(`[lint-toast-assertions] e2e dir not found: ${E2E_DIR}`);
    process.exit(2);
  }

  const titles = harvestToastTitles();
  const toastTextRegex = buildToastTextRegex(titles);

  const specs = walk(E2E_DIR).filter((f) => /\.spec\.ts$/.test(f));
  if (specs.length === 0) {
    console.error("[lint-toast-assertions] no spec files matched");
    process.exit(2);
  }

  const allViolations = [];
  for (const file of specs) {
    const v = lintFile(file, toastTextRegex);
    for (const item of v) {
      allViolations.push({ file, ...item });
    }
  }

  if (allViolations.length === 0) {
    console.log(
      `[lint-toast-assertions] OK — checked ${specs.length} spec(s) against ${titles.size} known toast title(s).`,
    );
    process.exit(0);
  }

  console.error(
    `[lint-toast-assertions] ${allViolations.length} violation(s):\n`,
  );
  for (const v of allViolations) {
    const rel = relative(process.cwd(), v.file);
    console.error(`  ${rel}:${v.line}  [${v.ruleId}]`);
    console.error(`    ${v.message}`);
  }
  console.error(
    `\nAdd \`// ${ESCAPE_TAG}\` on the offending line (or the line above) to silence the rule when truly necessary.`,
  );
  process.exit(1);
}

main();
