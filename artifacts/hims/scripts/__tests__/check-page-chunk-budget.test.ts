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
const SCRIPT_SRC = resolve(__dirname, "..", "check-page-chunk-budget.mjs");

interface Fixture {
  root: string;
  scriptCopy: string;
  assetsDir: string;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "page-chunk-budget-test-"));
  const scriptsDir = join(root, "scripts");
  const assetsDir = join(root, "dist", "public", "assets");
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(assetsDir, { recursive: true });
  const scriptCopy = join(scriptsDir, "check-page-chunk-budget.mjs");
  // Copy the script into the fixture so its `__dirname`-relative
  // `dist/public/assets` resolves to the fixture's tree, not the
  // real build output.
  copyFileSync(SCRIPT_SRC, scriptCopy);
  return { root, scriptCopy, assetsDir };
}

function writeChunk(assetsDir: string, file: string, size: number): void {
  writeFileSync(join(assetsDir, file), Buffer.alloc(size, 0));
}

// Write the minimum set of chunks that satisfies every assertion in
// the script: one chunk per budgeted page plus the two lazy chunks
// (QrTemplateDesigner, BarcodeScanner). Sizes default to safely
// under each page's budget.
function writeAllPassingChunks(assetsDir: string): void {
  writeChunk(assetsDir, "Pharmacy-abc123ZZ.js", 16 * 1024);
  writeChunk(assetsDir, "Inventory-def456ZZ.js", 22 * 1024);
  writeChunk(assetsDir, "Billing-mno345ZZ.js", 180 * 1024);
  writeChunk(assetsDir, "Dashboard-pqr678ZZ.js", 13 * 1024);
  writeChunk(assetsDir, "DashboardManagement-stu901ZZ.js", 2 * 1024);
  writeChunk(assetsDir, "BloodBank-vwx234ZZ.js", 210 * 1024);
  writeChunk(assetsDir, "QrTemplateDesigner-ghi789ZZ.js", 39 * 1024);
  writeChunk(assetsDir, "BarcodeScanner-jkl012ZZ.js", 4 * 1024);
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

describe("check-page-chunk-budget.mjs", () => {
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

  it("exits 0 when every budgeted page chunk and lazy chunk exist and sizes are under budget", () => {
    writeAllPassingChunks(fixture!.assetsDir);

    const { status, stdout, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(0);
    expect(stdout).toContain("OK");
    expect(stderr).toBe("");
  });

  it("exits 1 when the Pharmacy entry chunk exceeds the per-page budget", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    // Inflate Pharmacy past 60 KB raw (e.g. someone re-inlined the
    // QR designer into the page entry chunk).
    writeChunk(fixture!.assetsDir, "Pharmacy-abc123ZZ.js", 80 * 1024);

    const { status, stdout, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("Pharmacy-abc123ZZ.js");
    expect(stderr).toContain("over the");
    expect(stdout).toContain("OVER");
  });

  it("exits 1 when a larger page (BloodBank) exceeds its own per-page budget", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    // BloodBank's budget is 420 KB; inflate it past that to simulate
    // a heavy module being statically imported back into the page.
    writeChunk(fixture!.assetsDir, "BloodBank-vwx234ZZ.js", 500 * 1024);

    const { status, stdout, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("BloodBank-vwx234ZZ.js");
    expect(stderr).toContain("over the");
    expect(stdout).toContain("OVER");
  });

  it("applies each page's own budget, not a shared one (Dashboard at 180 KB is over even though Billing allows it)", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    // 180 KB is comfortably under Billing's 360 KB budget but well
    // over Dashboard's 28 KB budget — proves budgets are per-page.
    writeChunk(fixture!.assetsDir, "Dashboard-pqr678ZZ.js", 180 * 1024);

    const { status, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("Dashboard-pqr678ZZ.js");
    expect(stderr).toContain("over the");
  });

  it("exits 1 when QrTemplateDesigner is no longer split into its own chunk", () => {
    // Leave every budgeted page chunk + BarcodeScanner in place but
    // drop the QrTemplateDesigner chunk entirely — this is what
    // would happen if a future change replaced its dynamic import
    // with a static one (the module would get inlined into a page
    // entry chunk).
    writeAllPassingChunks(fixture!.assetsDir);
    rmSync(join(fixture!.assetsDir, "QrTemplateDesigner-ghi789ZZ.js"));

    const { status, stdout, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("QrTemplateDesigner");
    expect(stdout).toContain("NOT SPLIT");
  });

  it("exits 1 when the Inventory page chunk is missing entirely", () => {
    writeAllPassingChunks(fixture!.assetsDir);
    rmSync(join(fixture!.assetsDir, "Inventory-def456ZZ.js"));

    const { status, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("Inventory");
  });

  it("exits 2 when the assets directory does not exist", () => {
    rmSync(fixture!.assetsDir, { recursive: true, force: true });

    const { status, stderr } = runScript(fixture!.scriptCopy);

    expect(status).toBe(2);
    expect(stderr).toContain("assets directory missing");
  });
});
