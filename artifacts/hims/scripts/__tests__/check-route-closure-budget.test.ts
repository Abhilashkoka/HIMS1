// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT_SRC = resolve(
  __dirname,
  "..",
  "check-route-closure-budget.mjs",
);

interface Fixture {
  root: string;
  scriptCopy: string;
  assetsDir: string;
  distDir: string;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "route-closure-budget-test-"));
  const scriptsDir = join(root, "scripts");
  const distDir = join(root, "dist", "public");
  const assetsDir = join(distDir, "assets");
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(assetsDir, { recursive: true });
  const scriptCopy = join(scriptsDir, "check-route-closure-budget.mjs");
  copyFileSync(SCRIPT_SRC, scriptCopy);
  return { root, scriptCopy, assetsDir, distDir };
}

// Build a JS chunk whose source contains a static `from "./X.js"`
// import for each entry in `imports`. Pads the file so its raw
// (and therefore gzipped) size is at least `padBytes` — `Z` is
// highly compressible so use distinct payload bytes if you need a
// big gzipped contribution.
function writeJsChunk(
  assetsDir: string,
  file: string,
  imports: string[] = [],
  padBytes = 64,
  padByte = 0x5a, // 'Z'
): void {
  const importLines = imports
    .map((i) => `import "./${i}";\n`)
    .join("");
  const head = Buffer.from(importLines, "utf8");
  const pad = Buffer.alloc(padBytes, padByte);
  writeFileSync(join(assetsDir, file), Buffer.concat([head, pad]));
}

// Build a JS chunk padded with random-ish bytes so gzip cannot
// compress it down to nothing. Returns the gzipped size so tests
// can assert against the closure total without re-implementing
// the compressor.
function writeIncompressibleChunk(
  assetsDir: string,
  file: string,
  imports: string[],
  rawBytes: number,
): number {
  const importLines = imports
    .map((i) => `import "./${i}";\n`)
    .join("");
  const head = Buffer.from(importLines, "utf8");
  const remaining = Math.max(0, rawBytes - head.length);
  // Cryptographically random payload — gzip cannot meaningfully
  // compress it, so the gzipped size is roughly `rawBytes`. A
  // deterministic LCG-style fill gets too compressible at level 9.
  const pad = randomBytes(remaining);
  const buf = Buffer.concat([head, pad]);
  writeFileSync(join(assetsDir, file), buf);
  return gzipSync(buf, { level: 9 }).length;
}

// Write the minimum set of chunks that satisfies every assertion in
// the script: one entry CSS, one entry JS, and one chunk per
// critical route, all small enough to fit any reasonable budget.
function writeAllPassingChunks(assetsDir: string): void {
  writeFileSync(
    join(assetsDir, "index-aaaaaaZZ.css"),
    Buffer.alloc(1024, 0x5a),
  );
  writeJsChunk(assetsDir, "index-bbbbbbZZ.js", []);
  writeJsChunk(assetsDir, "Login-ccccccZZ.js", ["index-bbbbbbZZ.js"]);
  writeJsChunk(assetsDir, "Administration-ddddddZZ.js", [
    "index-bbbbbbZZ.js",
  ]);
  writeJsChunk(assetsDir, "OPDModule-eeeeeeZZ.js", [
    "index-bbbbbbZZ.js",
  ]);
  writeJsChunk(assetsDir, "Dashboard-ffffffZZ.js", [
    "index-bbbbbbZZ.js",
  ]);
  writeJsChunk(assetsDir, "IpdModule-ggggggZZ.js", [
    "index-bbbbbbZZ.js",
  ]);
  writeJsChunk(assetsDir, "Pharmacy-hhhhhhZZ.js", [
    "index-bbbbbbZZ.js",
  ]);
  writeJsChunk(assetsDir, "Billing-iiiiiiZZ.js", [
    "index-bbbbbbZZ.js",
  ]);
}

function runScript(fixture: Fixture): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [fixture.scriptCopy], {
    encoding: "utf8",
    env: {
      ...process.env,
      ROUTE_CLOSURE_DIST_DIR: fixture.distDir,
    },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("check-route-closure-budget.mjs", () => {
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

  it("exits 0 when every critical route's closure is well under budget", () => {
    writeAllPassingChunks(fixture!.assetsDir);

    const { status, stdout, stderr } = runScript(fixture!);

    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toContain("OK");
    expect(stdout).toContain("/login");
    expect(stdout).toContain("/dashboard");
  });

  it("writes a JSON + Markdown closure report alongside dist/ on a passing build", () => {
    writeAllPassingChunks(fixture!.assetsDir);

    const { status } = runScript(fixture!);
    expect(status).toBe(0);

    // Reports land one level up from dist/public (i.e. <root>/dist).
    const reportRoot = join(fixture!.root, "dist");
    const jsonPath = join(reportRoot, "route-closure-report.json");
    const mdPath = join(reportRoot, "route-closure-report.md");
    expect(existsSync(jsonPath)).toBe(true);
    expect(existsSync(mdPath)).toBe(true);

    const report = JSON.parse(readFileSync(jsonPath, "utf8"));
    expect(report.schemaVersion).toBe(1);
    expect(typeof report.generatedAt).toBe("string");
    // One entry per critical route, in declaration order.
    expect(report.routes.map((r: { route: string }) => r.route)).toEqual([
      "/login",
      "/admin",
      "/opd",
      "/dashboard",
      "/ipd",
      "/pharmacy",
      "/billing",
    ]);

    const login = report.routes.find(
      (r: { route: string }) => r.route === "/login",
    );
    expect(login.status).toBe("ok");
    expect(login.totalGzBytes).toBeGreaterThan(0);
    expect(login.budgetGzBytes).toBeGreaterThan(0);
    // Passing build → positive gzipped headroom under budget.
    expect(login.headroomGzBytes).toBe(
      login.budgetGzBytes - login.totalGzBytes,
    );
    expect(login.headroomGzBytes).toBeGreaterThan(0);
    expect(login.chunkCount).toBe(login.chunks.length);
    expect(login.heaviestChunk).not.toBeNull();
    // Entry CSS is part of every closure and surfaced separately too.
    expect(report.entryCss.length).toBeGreaterThan(0);

    const md = readFileSync(mdPath, "utf8");
    expect(md).toContain("# HIMS critical-route closure report");
    expect(md).toContain("`/login`");
    expect(md).toContain("`/dashboard`");
  });

  it("records the over-budget route in the report with negative headroom", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    writeIncompressibleChunk(
      fixture!.assetsDir,
      "exceljs-vendor-zzzzzzZZ.js",
      [],
      600 * 1024,
    );
    writeJsChunk(fixture!.assetsDir, "Login-ccccccZZ.js", [
      "index-bbbbbbZZ.js",
      "exceljs-vendor-zzzzzzZZ.js",
    ]);

    // Over budget → exit 1, but the report must still be written so the
    // numbers are captured for day-over-day tracking.
    const { status } = runScript(fixture!);
    expect(status).toBe(1);

    const jsonPath = join(
      fixture!.root,
      "dist",
      "route-closure-report.json",
    );
    expect(existsSync(jsonPath)).toBe(true);
    const report = JSON.parse(readFileSync(jsonPath, "utf8"));
    const login = report.routes.find(
      (r: { route: string }) => r.route === "/login",
    );
    expect(login.status).toBe("over");
    expect(login.headroomGzBytes).toBeLessThan(0);
    expect(login.heaviestChunk.name).toBe("exceljs-vendor-zzzzzzZZ.js");
  });

  it("exits 1 when a route statically pulls a heavy vendor chunk that pushes its closure over budget", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    // Drop in a pretend `exceljs-vendor` chunk and re-emit the
    // /login page chunk so it statically imports it. This is the
    // exact regression the task description calls out — a vendor
    // chunk just under the per-chunk budget riding into a route
    // for free.
    writeIncompressibleChunk(
      fixture!.assetsDir,
      "exceljs-vendor-zzzzzzZZ.js",
      [],
      // 600 KB raw → ≈ 600 KB gz (incompressible) — comfortably
      // over the /login budget (500 KB gz) on its own.
      600 * 1024,
    );
    writeJsChunk(fixture!.assetsDir, "Login-ccccccZZ.js", [
      "index-bbbbbbZZ.js",
      "exceljs-vendor-zzzzzzZZ.js",
    ]);

    const { status, stdout, stderr } = runScript(fixture!);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("/login");
    expect(stderr).toContain("exceljs-vendor-zzzzzzZZ.js");
    expect(stdout).toContain("OVER");
  });

  it("exits 1 when a clinician route (e.g. /billing) statically pulls a heavy vendor over budget", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    writeIncompressibleChunk(
      fixture!.assetsDir,
      "jspdf-vendor-yyyyyyZZ.js",
      [],
      // 500 KB raw → ≈ 500 KB gz (incompressible) — over the
      // /billing budget (400 KB gz) on its own.
      500 * 1024,
    );
    writeJsChunk(fixture!.assetsDir, "Billing-iiiiiiZZ.js", [
      "index-bbbbbbZZ.js",
      "jspdf-vendor-yyyyyyZZ.js",
    ]);

    const { status, stdout, stderr } = runScript(fixture!);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("/billing");
    expect(stderr).toContain("jspdf-vendor-yyyyyyZZ.js");
    expect(stdout).toContain("OVER");
  });

  it("exits 2 when a critical route's page chunk is missing entirely", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    rmSync(join(fixture!.assetsDir, "Administration-ddddddZZ.js"));

    const { status, stderr } = runScript(fixture!);

    expect(status).toBe(2);
    expect(stderr).toContain("Administration");
    expect(stderr).toContain("found 0");
  });

  it("exits 2 when the assets directory does not exist", () => {
    rmSync(fixture!.assetsDir, { recursive: true, force: true });

    const { status, stderr } = runScript(fixture!);

    expect(status).toBe(2);
    expect(stderr).toContain("assets directory missing");
  });

  it("exits 2 when no entry CSS file is emitted", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    rmSync(join(fixture!.assetsDir, "index-aaaaaaZZ.css"));

    const { status, stderr } = runScript(fixture!);

    expect(status).toBe(2);
    expect(stderr).toContain("index-*.css");
  });

  it("exits 2 when a route page chunk references a sibling that is not on disk", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    // Edit /opd's page chunk to import a chunk that doesn't exist —
    // simulates a partial / stale build.
    writeJsChunk(fixture!.assetsDir, "OPDModule-eeeeeeZZ.js", [
      "index-bbbbbbZZ.js",
      "ghost-vendor-9999999.js",
    ]);

    const { status, stderr } = runScript(fixture!);

    expect(status).toBe(2);
    expect(stderr).toContain("ghost-vendor-9999999.js");
    expect(stderr).toContain("missing on disk");
  });
});
