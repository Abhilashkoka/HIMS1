// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT_SRC = resolve(__dirname, "..", "check-sw-precache-graph.mjs");

interface Fixture {
  root: string;
  distDir: string;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "sw-precache-graph-test-"));
  const distDir = join(root, "dist", "public");
  mkdirSync(join(distDir, "assets"), { recursive: true });
  return { root, distDir };
}

// Write `dist/public/index.html` with the Vite-style entry `<script>` tag
// pointing at the given entry chunk path. The script extracts the entry by
// matching `assets/index-*.js` so the filename must follow that pattern.
function writeIndexHtml(distDir: string, entryRel: string): void {
  writeFileSync(
    join(distDir, "index.html"),
    [
      "<!doctype html><html><head>",
      `<script type="module" src="/${entryRel}"></script>`,
      "</head><body><div id=\"root\"></div></body></html>",
    ].join("\n"),
  );
}

function writeChunk(distDir: string, rel: string, source: string): void {
  const full = join(distDir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, source);
}

// The script reads `dist/public` relative to its own location UNLESS
// `SW_PRECACHE_GRAPH_DIST_DIR` is set, which points it at our synthetic
// tree. We run the real script (not a copy) so the test always exercises
// the production SW_PRECACHE_GLOBS list.
function runScript(distDir: string): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, [SCRIPT_SRC], {
    encoding: "utf8",
    env: { ...process.env, SW_PRECACHE_GRAPH_DIST_DIR: distDir },
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

describe("check-sw-precache-graph.mjs", () => {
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

  it("exits 0 when the entry's transitive static graph is fully precached", () => {
    // index -> react-vendor (both precached); react-vendor pulls nothing else.
    writeIndexHtml(fixture!.distDir, "assets/index-abc123.js");
    writeChunk(
      fixture!.distDir,
      "assets/index-abc123.js",
      'import"./react-vendor-abc123.js";\nconsole.log("entry");',
    );
    writeChunk(
      fixture!.distDir,
      "assets/react-vendor-abc123.js",
      'export const x=1;',
    );

    const { status, stdout, stderr } = runScript(fixture!.distDir);

    expect(status).toBe(0);
    expect(stdout).toContain("OK");
    expect(stderr).toBe("");
  });

  it("exits 1 when the entry statically imports a non-precached chunk (Task #1225 regression)", () => {
    // jspdf-vendor is NOT in SW_PRECACHE_GLOBS — a static import of it from
    // the entry is exactly the offline blank-page regression this guards.
    writeIndexHtml(fixture!.distDir, "assets/index-abc123.js");
    writeChunk(
      fixture!.distDir,
      "assets/index-abc123.js",
      'import{jsPDF}from"./jspdf-vendor-abc123.js";\nconsole.log(jsPDF);',
    );
    writeChunk(
      fixture!.distDir,
      "assets/jspdf-vendor-abc123.js",
      'export const jsPDF=1;',
    );

    const { status, stdout: _stdout, stderr } = runScript(fixture!.distDir);

    expect(status).toBe(1);
    expect(stderr).toContain("FAIL");
    expect(stderr).toContain("assets/jspdf-vendor-abc123.js");
    // The culprit chunk that pulled it in is named so the fix is obvious.
    expect(stderr).toContain("assets/index-abc123.js");
  });

  it("ignores dynamic imports of non-precached chunks (exits 0)", () => {
    // A lazily `import("./jspdf-vendor.js")`-ed chunk only breaks the page
    // that triggers it, not the shell, so it must NOT trip the guardrail.
    writeIndexHtml(fixture!.distDir, "assets/index-abc123.js");
    writeChunk(
      fixture!.distDir,
      "assets/index-abc123.js",
      'export const lazy=()=>import("./jspdf-vendor-abc123.js");',
    );
    writeChunk(
      fixture!.distDir,
      "assets/jspdf-vendor-abc123.js",
      'export const jsPDF=1;',
    );

    const { status, stdout, stderr } = runScript(fixture!.distDir);

    expect(status).toBe(0);
    expect(stdout).toContain("OK");
    expect(stderr).toBe("");
  });

  it("exits 2 when the dist directory is missing", () => {
    const missing = join(fixture!.root, "dist", "does-not-exist");

    const { status, stderr } = runScript(missing);

    expect(status).toBe(2);
    expect(stderr).toContain("dist directory missing");
  });

  it("exits 2 when index.html has no entry chunk tag", () => {
    writeFileSync(
      join(fixture!.distDir, "index.html"),
      "<!doctype html><html><head></head><body></body></html>",
    );

    const { status, stderr } = runScript(fixture!.distDir);

    expect(status).toBe(2);
    expect(stderr).toContain("could not find an `assets/index-*.js`");
  });
});
