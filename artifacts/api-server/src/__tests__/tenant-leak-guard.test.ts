/**
 * Phase 2c CI guard: prevent regressions of the `org_id ?? 1` /
 * hardcoded `VALUES (1, ...)` family of multi-tenant data-leak bugs in
 * route handlers.
 *
 * If this test fails, you have either:
 *  - reintroduced a forbidden pattern, or
 *  - added a new write site that silently defaults org_id to 1.
 *
 * The fix in either case is to use `requireUserOrgId(req, res)` (from
 * `lib/tenant-scope`) and pass that explicitly to the INSERT/UPDATE.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROUTES_DIR = resolve(__dirname, "..", "routes");

function listRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...listRouteFiles(full));
    else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

interface Finding {
  file: string;
  line: number;
  text: string;
  rule: string;
}

/**
 * Parse a line for a tenant-leak-guard allowance marker and decide whether
 * it is still in effect today. Supported forms:
 *
 *   tenant-leak-guard:allow                        // permanent (discouraged)
 *   tenant-leak-guard:allow <reason>               // permanent (discouraged)
 *   tenant-leak-guard:allow-until-YYYYMMDD         // self-expires after date
 *   tenant-leak-guard:allow-<id>-until-YYYYMMDD    // tagged + self-expires
 *
 * Returns:
 *   - { kind: "none" }    — no marker on the line
 *   - { kind: "active" }  — marker present and not yet expired
 *   - { kind: "expired", expiredOn } — marker present but past expiry
 */
type AllowanceState =
  | { kind: "none" }
  | { kind: "active" }
  | { kind: "expired"; expiredOn: string };

export function parseAllowance(line: string, today: Date = new Date()): AllowanceState {
  // Dated form: `allow-until-YYYYMMDD` or `allow-<id>-until-YYYYMMDD`
  const dated = /tenant-leak-guard:allow(?:-[\w-]+?)?-until-(\d{4})(\d{2})(\d{2})\b/.exec(line);
  if (dated) {
    const [, y, m, d] = dated;
    const expiry = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    const todayUTC = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    if (todayUTC > expiry.getTime()) {
      return { kind: "expired", expiredOn: `${y}-${m}-${d}` };
    }
    return { kind: "active" };
  }

  // Plain form: `allow` (permanent)
  if (/tenant-leak-guard:allow\b/.test(line)) {
    return { kind: "active" };
  }

  return { kind: "none" };
}

function scanFile(file: string, today: Date = new Date()): Finding[] {
  return scanContent(readFileSync(file, "utf8"), file, today);
}

export function scanContent(raw: string, file: string, today: Date = new Date()): Finding[] {
  const findings: Finding[] = [];
  const lines = raw.split(/\r?\n/);

  // Allow an explicit per-line escape hatch if there's a justified case:
  //   // tenant-leak-guard:allow  reason here
  //   // tenant-leak-guard:allow-until-20260101  auto-expires after date
  //   // tenant-leak-guard:allow-TCKT123-until-20260101
  const isAllowed = (line: string) => parseAllowance(line, today).kind === "active";
  const allowanceOn = (line: string) => parseAllowance(line, today);
  // Skip pure comment lines.
  const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

  // Per-line rules (Rules 1 & 2): nullish/template fallbacks.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const allowance = allowanceOn(line);
    // Rule 6: expired dated allowance marker — flag even if no other rule fires,
    // so stale escape hatches get reviewed.
    if (allowance.kind === "expired") {
      findings.push({
        file,
        line: i + 1,
        text: line.trim(),
        rule: `expired_allowance_${allowance.expiredOn}`,
      });
    }
    if (allowance.kind === "active" || isComment(line)) continue;

    // Rule 1: `org_id ?? 1` or `orgId ?? 1` — silent fallback into org 1.
    // (Allow `?? 0` / `?? null` — those produce empty result sets instead.)
    if (/\b(org_id|orgId)\s*\?\?\s*1\b/.test(line)) {
      findings.push({ file, line: i + 1, text: line.trim(), rule: "org_id_nullish_one" });
    }

    // Rule 2: drizzle-style `${...org_id ?? 1}` interpolation.
    if (/\$\{[^}]*\b(org_id|orgId)\s*\?\?\s*1\b[^}]*\}/.test(line)) {
      findings.push({ file, line: i + 1, text: line.trim(), rule: "org_id_template_one" });
    }

    // Rule 5: `branch_id ?? 1` / `branchId ?? 1` — silent fallback into branch 1.
    // Writes must use resolveWriteBranch (fail-closed); reads may use `?? null`.
    if (/\b(branch_id|branchId)\s*\?\?\s*1\b/.test(line)) {
      findings.push({ file, line: i + 1, text: line.trim(), rule: "branch_id_nullish_one" });
    }

    // Rule 6: `org_id || 1` / `orgId || 1` — silent fallback into org 1 via OR.
    if (/\b(org_id|orgId)\s*\|\|\s*1\b/.test(line)) {
      findings.push({ file, line: i + 1, text: line.trim(), rule: "org_id_or_one" });
    }

    // Rule 7: `branch_id || 1` / `branchId || 1` / `fromBranchId || 1` /
    // `toBranchId || 1` — silent fallback into branch 1 via OR.
    if (/\b(branch_id|branchId|fromBranchId|toBranchId|from_branch_id|to_branch_id)\s*\|\|\s*1\b/.test(line)) {
      findings.push({ file, line: i + 1, text: line.trim(), rule: "branch_id_or_one" });
    }

    // Rule 8: transformed-coercion fallbacks. Catches `Number(branchId) || 1`,
    // `parseInt(orgId, 10) || 1`, `parseFloat(branch_id) || 1`, and the unary
    // plus form `+branchId || 1`. The regex matches a coercion call that
    // contains a tenant-key identifier in its argument list, immediately
    // followed by `|| 1`.
    if (
      /(?:Number|parseInt|parseFloat|String)\s*\([^)\n]*\b(org_id|orgId|branch_id|branchId|fromBranchId|toBranchId|from_branch_id|to_branch_id)\b[^)\n]*\)\s*\|\|\s*1\b/.test(line) ||
      /(?<![\w.])\+\s*(org_id|orgId|branch_id|branchId|fromBranchId|toBranchId|from_branch_id|to_branch_id)\b\s*\|\|\s*1\b/.test(line)
    ) {
      findings.push({ file, line: i + 1, text: line.trim(), rule: "tenant_coerced_or_one" });
    }

    // Rule 9: plain hardcoded tenant-org default — `const orgId = 1`,
    // `const ORG_ID = 1`, `invitingOrgId = 1`, or object-literal `orgId: 1`.
    // This is the blind spot the `?? 1`/`|| 1` rules never caught: admin
    // routes pinned the org to 1 with a bare assignment and no fallback
    // operator at all. Both reads and writes must derive the org from the
    // caller via `requireUserOrgId(req, res)` / `getUserOrgId(req)`.
    // Comparisons (`=== 1`, `== 1`, `>= 1`, `<= 1`, `!= 1`) and any literal
    // other than 1 are deliberately not matched.
    if (
      /\b\w*org_?id\b\s*=(?!=)\s*1\b/i.test(line) ||
      /\b\w*org_?id\b\s*:\s*1\b/i.test(line)
    ) {
      findings.push({ file, line: i + 1, text: line.trim(), rule: "hardcoded_org_id_assignment" });
    }
  }

  // Multi-line OR-fallback (e.g. `branchId ||\n  1`). Scan the normalized text.
  const normalizedForOr = raw.replace(/\s+/g, " ");
  const lineStartsForOr: number[] = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\n") lineStartsForOr.push(i + 1);
  }
  const charToLineForOr = (charIdx: number): number => {
    let raw_i = 0, norm_i = 0;
    while (raw_i < raw.length && norm_i < charIdx) {
      if (/\s/.test(raw[raw_i]!)) {
        while (raw_i < raw.length && /\s/.test(raw[raw_i]!)) raw_i++;
        norm_i++;
      } else { raw_i++; norm_i++; }
    }
    let lo = 0, hi = lineStartsForOr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStartsForOr[mid]! <= raw_i) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const orRule = /\b(org_id|orgId|branch_id|branchId|fromBranchId|toBranchId|from_branch_id|to_branch_id)\s*\|\|\s+1\b/g;
  let mo: RegExpExecArray | null;
  while ((mo = orRule.exec(normalizedForOr)) !== null) {
    const sl = charToLineForOr(mo.index);
    const el = charToLineForOr(mo.index + mo[0].length);
    if (sl === el) continue; // already caught per-line
    const lo = Math.max(0, sl - 1), hi = Math.min(lines.length - 1, el);
    let allowed = false;
    for (let k = lo; k <= hi; k++) if (isAllowed(lines[k] ?? "")) { allowed = true; break; }
    if (allowed) continue;
    findings.push({ file, line: sl, text: mo[0], rule: "tenant_or_one_multiline" });
  }

  // Multi-line rules: scan over normalized whole-file text. Many INSERT
  // statements span 2-6 lines (column list on one line, VALUES on the next),
  // so per-line scans miss them. We collapse whitespace and walk pattern
  // matches, then map character offsets back to line numbers.
  const normalized = raw.replace(/\s+/g, " ");
  const lineStarts: number[] = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\n") lineStarts.push(i + 1);
  }
  const charToLine = (charIdx: number): number => {
    // approximation: find the original char offset corresponding to the
    // normalized offset by walking raw; cheap enough for a CI check.
    let raw_i = 0, norm_i = 0;
    while (raw_i < raw.length && norm_i < charIdx) {
      if (/\s/.test(raw[raw_i]!)) {
        // Skip run of whitespace in raw, count as 1 char in normalized.
        while (raw_i < raw.length && /\s/.test(raw[raw_i]!)) raw_i++;
        norm_i++;
      } else {
        raw_i++;
        norm_i++;
      }
    }
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= raw_i) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  // Allowance check: marker may live on any line within the matched span
  // (start line .. end line + 1), since SQL template literals span multiple
  // lines and the marker is usually adjacent to the offending literal.
  // An *expired* dated marker does NOT suppress the finding — the caller also
  // emits a separate `expired_allowance_*` finding from the per-line loop.
  const spanAllowed = (startLine: number, endLine: number): boolean => {
    const lo = Math.max(0, startLine - 1);
    const hi = Math.min(lines.length - 1, endLine);
    for (let k = lo; k <= hi; k++) {
      if (isAllowed(lines[k] ?? "")) return true;
    }
    return false;
  };

  // Rule 3: `INSERT INTO <tbl> (org_id, ...) VALUES (1, ...)` across lines.
  const rule3 = /INSERT\s+INTO\s+\w+\s*\(\s*org_id\b[^)]*\)\s*VALUES\s*\(\s*1\s*,/gi;
  let m: RegExpExecArray | null;
  while ((m = rule3.exec(normalized)) !== null) {
    const startLine = charToLine(m.index);
    const endLine = charToLine(m.index + m[0].length);
    if (spanAllowed(startLine, endLine)) continue;
    findings.push({
      file,
      line: startLine,
      text: m[0].slice(0, 160),
      rule: "hardcoded_org_id_one_multiline",
    });
  }

  // Rule 4: `UPDATE <tbl> SET ... org_id = 1 ...` — hardcoded write to org 1.
  const rule4 = /UPDATE\s+\w+\s+SET\s+[^;]*\borg_id\s*=\s*1\b/gi;
  while ((m = rule4.exec(normalized)) !== null) {
    const startLine = charToLine(m.index);
    const endLine = charToLine(m.index + m[0].length);
    if (spanAllowed(startLine, endLine)) continue;
    findings.push({
      file,
      line: startLine,
      text: m[0].slice(0, 160),
      rule: "update_org_id_one",
    });
  }

  return findings;
}

describe("tenant-leak guard (CI)", () => {
  it("no route file may use `org_id ?? 1`, `orgId ?? 1`, `branch_id ?? 1`, or hardcoded `VALUES (1, ...)` for org_id", () => {
    const files = listRouteFiles(ROUTES_DIR);
    expect(files.length).toBeGreaterThan(0);

    const allFindings: Finding[] = [];
    for (const f of files) allFindings.push(...scanFile(f));

    if (allFindings.length > 0) {
      const grouped = allFindings
        .map(
          (f) =>
            `  [${f.rule}] ${f.file.replace(ROUTES_DIR, "src/routes")}:${f.line}\n    ${f.text}`,
        )
        .join("\n");
      throw new Error(
        `Tenant-leak guard found ${allFindings.length} forbidden pattern(s):\n${grouped}\n\n` +
          "Fix: replace with `const orgId = requireUserOrgId(req, res); if (orgId === null) return;` " +
          "and pass `orgId` to the INSERT/UPDATE. Or, if intentional and safe, append " +
          "`// tenant-leak-guard:allow <reason>` to the line. For time-boxed exceptions " +
          "use `// tenant-leak-guard:allow-until-YYYYMMDD` or " +
          "`// tenant-leak-guard:allow-<id>-until-YYYYMMDD`; these self-expire.",
      );
    }
  });
});

describe("tenant-leak guard: scanContent (Rule 8 — coerced fallbacks)", () => {
  const today = new Date(Date.UTC(2026, 3, 22));

  it("flags Number(branchId) || 1", () => {
    const f = scanContent(`const b = Number(branchId) || 1;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(true);
  });

  it("flags parseInt(orgId, 10) || 1", () => {
    const f = scanContent(`const o = parseInt(orgId, 10) || 1;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(true);
  });

  it("flags parseFloat(branch_id) || 1", () => {
    const f = scanContent(`const b = parseFloat(branch_id) || 1;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(true);
  });

  it("flags Number(req.body.fromBranchId) || 1 with member access", () => {
    const f = scanContent(`const x = Number(req.body.fromBranchId) || 1;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(true);
  });

  it("flags +branchId || 1 (unary plus form)", () => {
    const f = scanContent(`const b = +branchId || 1;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(true);
  });

  it("does NOT flag Number(somethingElse) || 1 (no tenant key)", () => {
    const f = scanContent(`const x = Number(quantity) || 1;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(false);
  });

  it("does NOT flag Number(branchId) || 0 (safe fallback)", () => {
    const f = scanContent(`const b = Number(branchId) || 0;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(false);
  });

  it("does NOT flag x.branchId.toString() where there is no || 1 fallback", () => {
    const f = scanContent(`const b = String(branchId);\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(false);
  });

  it("does NOT flag a +branchId || 1 when prefix `+` is part of binary `+` (still flagged conservatively)", () => {
    // Regex flags this because `+branchId || 1` is a real unary coercion bug
    // pattern. We document the conservative behavior here so future changes
    // don't accidentally relax the rule.
    const f = scanContent(`const x = a +branchId || 1;\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(true);
  });

  it("respects an active allowance marker", () => {
    const f = scanContent(`const b = Number(branchId) || 1; // tenant-leak-guard:allow seed\n`, "x.ts", today);
    expect(f.some(x => x.rule === "tenant_coerced_or_one")).toBe(false);
  });
});

describe("tenant-leak guard: scanContent (Rule 9 — plain hardcoded org default)", () => {
  const today = new Date(Date.UTC(2026, 5, 25));
  const isHit = (src: string) =>
    scanContent(src, "x.ts", today).some((x) => x.rule === "hardcoded_org_id_assignment");

  it("flags `const orgId = 1`", () => {
    expect(isHit(`const orgId = 1;\n`)).toBe(true);
  });

  it("flags `const ORG_ID = 1`", () => {
    expect(isHit(`const ORG_ID = 1;\n`)).toBe(true);
  });

  it("flags `const org_id = 1`", () => {
    expect(isHit(`const org_id = 1;\n`)).toBe(true);
  });

  it("flags `invitingOrgId = 1` (suffixed identifier)", () => {
    expect(isHit(`    const invitingOrgId = 1;\n`)).toBe(true);
  });

  it("flags object-literal `orgId: 1`", () => {
    expect(isHit(`await db.insert(t).values({ orgId: 1, name });\n`)).toBe(true);
  });

  it("flags object-literal `org_id: 1`", () => {
    expect(isHit(`const payload = { org_id: 1, branch_ids };\n`)).toBe(true);
  });

  it("does NOT flag `orgId === 1` comparison", () => {
    expect(isHit(`if (orgId === 1) return;\n`)).toBe(false);
  });

  it("does NOT flag `orgId == 1` comparison", () => {
    expect(isHit(`if (orgId == 1) doThing();\n`)).toBe(false);
  });

  it("does NOT flag `orgId >= 1` / `orgId <= 1` / `orgId != 1`", () => {
    expect(isHit(`if (orgId >= 1) {}\n`)).toBe(false);
    expect(isHit(`if (orgId <= 1) {}\n`)).toBe(false);
    expect(isHit(`if (orgId != 1) {}\n`)).toBe(false);
  });

  it("does NOT flag `orgId = 10` (literal other than 1)", () => {
    expect(isHit(`const orgId = 10;\n`)).toBe(false);
  });

  it("does NOT flag a drizzle `eq(t.orgId, 1)` filter (no assignment/key)", () => {
    expect(isHit(`.where(eq(t.orgId, 1))\n`)).toBe(false);
  });

  it("does NOT flag `branchId = 1` (org-only rule)", () => {
    expect(isHit(`const branchId = 1;\n`)).toBe(false);
  });

  it("respects an active allowance marker", () => {
    expect(isHit(`const ORG_ID = 1; // tenant-leak-guard:allow single-tenant fallback\n`)).toBe(false);
  });
});

describe("tenant-leak guard: parseAllowance", () => {
  const fixed = new Date(Date.UTC(2026, 3, 21)); // 2026-04-21 (today per session header)

  it("returns none when no marker present", () => {
    expect(parseAllowance("const x = 1;", fixed).kind).toBe("none");
    expect(parseAllowance("// just a regular comment", fixed).kind).toBe("none");
  });

  it("treats bare `allow` as active (permanent)", () => {
    expect(parseAllowance("// tenant-leak-guard:allow", fixed).kind).toBe("active");
    expect(parseAllowance("/* tenant-leak-guard:allow seed-bootstrap */", fixed).kind).toBe("active");
  });

  it("treats `allow-until-YYYYMMDD` before expiry as active", () => {
    expect(parseAllowance("// tenant-leak-guard:allow-until-20261231", fixed).kind).toBe("active");
    expect(parseAllowance("// tenant-leak-guard:allow-until-20260421", fixed).kind).toBe("active"); // on-expiry = still active
  });

  it("treats `allow-until-YYYYMMDD` past expiry as expired", () => {
    const r = parseAllowance("// tenant-leak-guard:allow-until-20260101", fixed);
    expect(r.kind).toBe("expired");
    if (r.kind === "expired") expect(r.expiredOn).toBe("2026-01-01");
  });

  it("supports `allow-<id>-until-YYYYMMDD` tagged form", () => {
    expect(parseAllowance("/* tenant-leak-guard:allow-TCKT123-until-20261231 */", fixed).kind).toBe("active");
    const r = parseAllowance("/* tenant-leak-guard:allow-TCKT123-until-20251231 */", fixed);
    expect(r.kind).toBe("expired");
    if (r.kind === "expired") expect(r.expiredOn).toBe("2025-12-31");
  });

  it("supports multi-segment ids like `allow-phase-2c-until-YYYYMMDD`", () => {
    expect(parseAllowance("/* tenant-leak-guard:allow-phase-2c-until-20261231 */", fixed).kind).toBe("active");
  });
});
