import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(
  here,
  "..",
  "..",
  "scripts",
  "check-sw-precache-budget.mjs",
);

// Every entry in `SW_PRECACHE_GLOBS` (in the script under test) must
// match at least one file or the script bails with exit 2 — so the
// fixture dist tree below names one file per glob. Sizes are tweaked
// per-test by `makeDist({ "<rel>": <bytes> })`.
const REQUIRED_GLOB_FILES = [
  "index.html",
  "manifest.json",
  "favicon.svg",
  "assets/index-abc123.css",
  "assets/index-abc123.js",
  "assets/react-vendor-abc123.js",
  "assets/query-vendor-abc123.js",
  "assets/router-vendor-abc123.js",
  "assets/radix-vendor-abc123.js",
  "assets/icons-vendor-abc123.js",
  "assets/style-utils-vendor-abc123.js",
  "assets/i18n-vendor-abc123.js",
  "assets/portal-abc123.js",
];

function makeDist(sizes: Record<string, number>): string {
  const dir = mkdtempSync(join(tmpdir(), "sw-precache-budget-test-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  for (const rel of REQUIRED_GLOB_FILES) {
    const size = sizes[rel] ?? 16;
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    // Use random bytes so gzip ≈ raw — the budget thresholds in
    // these tests are picked assuming the fixture is incompressible.
    writeFileSync(full, randomBytes(size));
  }
  return dir;
}

function runScript(distDir: string, env: Record<string, string>) {
  return spawnSync(process.execPath, [SCRIPT], {
    env: {
      ...process.env,
      SW_PRECACHE_DIST_DIR: distDir,
      ...env,
    },
    encoding: "utf8",
  });
}

// Tiny synthetic budget so each test only writes a few hundred KB of
// fixture bytes. Soft threshold @ 0.8 ratio = 80 KB raw / 80 KB gzip.
const TEST_BUDGET_ENV = {
  SW_PRECACHE_RAW_BUDGET_BYTES: String(100 * 1024),
  SW_PRECACHE_GZIP_BUDGET_BYTES: String(100 * 1024),
  SW_PRECACHE_SOFT_WARN_RATIO: "0.8",
};

describe("check-sw-precache-budget script", () => {
  let distDir: string | undefined;
  afterEach(() => {
    if (distDir) {
      rmSync(distDir, { recursive: true, force: true });
      distDir = undefined;
    }
  });

  it("does not WARN when totals are under the soft threshold", () => {
    // ~50 KB total — well under 80 KB soft threshold.
    distDir = makeDist({ "assets/portal-abc123.js": 50 * 1024 });
    const r = runScript(distDir, TEST_BUDGET_ENV);

    expect(r.status).toBe(0);
    const combined = r.stdout + r.stderr;
    expect(combined).not.toMatch(/WARN/);
    expect(r.stdout).toMatch(/OK — under budget/);
  });

  it("WARNs (and still exits 0) when totals are between soft and hard, naming the biggest contributor", () => {
    // ~90 KB total — over the 80 KB soft threshold but under the
    // 100 KB hard cap.
    distDir = makeDist({ "assets/portal-abc123.js": 90 * 1024 });
    const r = runScript(distDir, TEST_BUDGET_ENV);

    expect(r.status).toBe(0);
    const combined = r.stdout + r.stderr;
    expect(combined).toMatch(/WARN — raw total/);
    expect(combined).toMatch(
      /Biggest contributor: assets\/portal-abc123\.js/,
    );
    expect(r.stdout).toMatch(/OK — under budget/);
  });

  it("FAILs (exit 1) when totals exceed the hard budget", () => {
    // ~200 KB total — well over the 100 KB hard cap.
    distDir = makeDist({ "assets/portal-abc123.js": 200 * 1024 });
    const r = runScript(distDir, TEST_BUDGET_ENV);

    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/FAIL — raw total/);
  });
});
