// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT_SRC = resolve(__dirname, "..", "check-sw-precache-budget.mjs");
// The script imports its glob patterns from the sibling
// `sw-precache-globs.mjs`, so the fixture must copy that dependency
// next to the script copy or the spawned process throws
// ERR_MODULE_NOT_FOUND.
const GLOBS_SRC = resolve(__dirname, "..", "sw-precache-globs.mjs");

// Files that, taken together, satisfy every entry in
// SW_PRECACHE_GLOBS in check-sw-precache-budget.mjs. Keep this in
// lockstep with that array — if a glob is added/removed there, mirror
// it here so the under/over-budget tests still cover every glob.
const FIXTURE_FILES: ReadonlyArray<{ rel: string; size: number }> = [
  { rel: "index.html", size: 1024 },
  { rel: "manifest.json", size: 512 },
  { rel: "favicon.svg", size: 256 },
  { rel: "assets/index-abc123.css", size: 4 * 1024 },
  { rel: "assets/index-abc123.js", size: 8 * 1024 },
  { rel: "assets/react-vendor-abc123.js", size: 8 * 1024 },
  { rel: "assets/query-vendor-abc123.js", size: 4 * 1024 },
  { rel: "assets/router-vendor-abc123.js", size: 4 * 1024 },
  { rel: "assets/radix-vendor-abc123.js", size: 4 * 1024 },
  { rel: "assets/icons-vendor-abc123.js", size: 4 * 1024 },
  { rel: "assets/style-utils-vendor-abc123.js", size: 4 * 1024 },
  { rel: "assets/i18n-vendor-abc123.js", size: 4 * 1024 },
  { rel: "assets/jspdf-vendor-abc123.js", size: 4 * 1024 },
  { rel: "assets/portal-physio-abc123.js", size: 4 * 1024 },
];

interface Fixture {
  root: string;
  scriptCopy: string;
  distDir: string;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "sw-precache-budget-test-"));
  const scriptsDir = join(root, "scripts");
  const distDir = join(root, "dist", "public");
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(join(distDir, "assets"), { recursive: true });
  const scriptCopy = join(scriptsDir, "check-sw-precache-budget.mjs");
  // Copy the script into the fixture so its `__dirname`-relative
  // `dist/public` resolves to the fixture's tree, not the real build.
  copyFileSync(SCRIPT_SRC, scriptCopy);
  // Copy the sibling glob source the script imports, otherwise the
  // spawned process fails to resolve `./sw-precache-globs.mjs`.
  copyFileSync(GLOBS_SRC, join(scriptsDir, "sw-precache-globs.mjs"));
  return { root, scriptCopy, distDir };
}

function writeFixtureFile(distDir: string, rel: string, size: number): void {
  // Zero-filled buffers compress to a tiny gzip/brotli payload, so
  // raw vs compressed budgets can be exercised independently. The
  // raw byte count is what fails the "too big" case; the gzipped
  // total stays well under its budget regardless of file size.
  const full = join(distDir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, Buffer.alloc(size, 0));
}

function writeAllFixtureFiles(distDir: string): void {
  for (const f of FIXTURE_FILES) {
    writeFixtureFile(distDir, f.rel, f.size);
  }
}

function runScript(scriptCopy: string): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [scriptCopy], {
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("check-sw-precache-budget.mjs", () => {
  let fixture: Fixture | null = null;

  beforeEach(() => {
    fixture = makeFixture();
  });

  afterEach(() => {
    if (fixture) {
      rmSync(fixture.root, { recursive: true, force: true });
      fixture = null;
    }
  });

  it("exits 0 when every glob matches and totals are under budget", () => {
    writeAllFixtureFiles(fixture!.distDir);

    const { status, stdout, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(0);
    expect(stdout).toContain("OK — under budget");
    expect(stderr).toBe("");
  });

  it("exits 1 with FAIL diagnostic when raw total exceeds the budget", () => {
    writeAllFixtureFiles(fixture!.distDir);
    // Inflate one precached chunk past the 1.5 MB raw budget. Zeros
    // compress to almost nothing so the gzip total stays well under
    // its own cap and only the raw guardrail trips.
    writeFixtureFile(
      fixture!.distDir,
      "assets/portal-physio-abc123.js",
      2 * 1024 * 1024,
    );

    const { status, stdout, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("raw total");
    // The summary table is still printed before the failure so
    // operators can see which chunk grew.
    expect(stdout).toContain("portal-physio-abc123.js");
  });

  it("exits 2 when one of the precache globs matches no files", () => {
    // Drop the portal-* chunk so the SW_PRECACHE_GLOBS entry for
    // `assets/portal-*.js` matches nothing. This is the silent-
    // regression guard — if a future manualChunks rename drops the
    // pattern, the script must bail loudly instead of reporting 0 KB.
    for (const f of FIXTURE_FILES) {
      if (f.rel.startsWith("assets/portal-")) continue;
      writeFixtureFile(fixture!.distDir, f.rel, f.size);
    }

    const { status, stdout: _stdout, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(2);
    expect(stderr).toContain("matched no files");
    expect(stderr).toContain("assets/portal-*.js");
  });
});
