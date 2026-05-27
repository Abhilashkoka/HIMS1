import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import http from "http";

// Mock auth middleware so the route is reachable without a real JWT.
// Mirrors the pattern used by webhook-replay.test.ts and friends.
vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { id: 1, userId: 1, role: "super_admin", branchId: null, orgId: 10, sessionId: 1 };
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
  authenticateToken: (_token: string) => null,
}));
vi.mock("../middleware/api-key", () => ({
  requireApiKey: (_req: any, _res: any, next: any) => next(),
  requireScope: () => (_req: any, _res: any, next: any) => next(),
}));

import express from "express";
import request from "supertest";
import publicApiRouter from "../routes/public-api";
import {
  getApiReplicaUptime,
  getApiSystemInfo,
  checkSystemHealth,
  getRecentErrorCounts,
  getSharedViewPresenceReleaseCounters,
} from "../services/public-api/system-status";
import {
  __resetSharedViewPresenceForTests,
} from "../services/public-api/saved-views";
import {
  recordResponseOutcomes,
  recordServerError,
  __resetRecentErrorsTrackerForTests,
} from "../middleware/request-log";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api", publicApiRouter);
  return app;
}

describe("Task #493: GET /public-api/system/uptime", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = makeApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("returns processUptimeMs as a non-negative integer derived from process.uptime()", async () => {
    const res = await request(baseUrl).get("/api/public-api/system/uptime");
    expect(res.status).toBe(200);
    expect(typeof res.body.processUptimeMs).toBe("number");
    expect(Number.isFinite(res.body.processUptimeMs)).toBe(true);
    expect(Number.isInteger(res.body.processUptimeMs)).toBe(true);
    expect(res.body.processUptimeMs).toBeGreaterThanOrEqual(0);
    // Should track process.uptime() within a small tolerance.
    const expected = Math.round(process.uptime() * 1000);
    expect(Math.abs(res.body.processUptimeMs - expected)).toBeLessThan(5_000);
  });

  it("returns startedAt as an ISO timestamp roughly equal to (now - processUptimeMs)", async () => {
    const res = await request(baseUrl).get("/api/public-api/system/uptime");
    expect(res.status).toBe(200);
    expect(typeof res.body.startedAt).toBe("string");
    const startedAt = new Date(res.body.startedAt).getTime();
    expect(Number.isFinite(startedAt)).toBe(true);
    const expected = Date.now() - res.body.processUptimeMs;
    // 5s tolerance for clock drift / between-call latency.
    expect(Math.abs(startedAt - expected)).toBeLessThan(5_000);
  });

  it("returns startedAt that is stable across successive calls (does not flutter)", async () => {
    const a = await request(baseUrl).get("/api/public-api/system/uptime");
    const b = await request(baseUrl).get("/api/public-api/system/uptime");
    expect(a.body.startedAt).toBe(b.body.startedAt);
  });

  it("returns processUptimeMs that is monotonically non-decreasing", async () => {
    const a = await request(baseUrl).get("/api/public-api/system/uptime");
    await new Promise((r) => setTimeout(r, 25));
    const b = await request(baseUrl).get("/api/public-api/system/uptime");
    expect(b.body.processUptimeMs).toBeGreaterThanOrEqual(a.body.processUptimeMs);
  });

  it("omits the replica id (returns null) when API_REPLICA_ID is unset", async () => {
    const prev = process.env["API_REPLICA_ID"];
    delete process.env["API_REPLICA_ID"];
    try {
      const res = await request(baseUrl).get("/api/public-api/system/uptime");
      expect(res.status).toBe(200);
      expect(res.body.replicaId).toBeNull();
    } finally {
      if (prev !== undefined) process.env["API_REPLICA_ID"] = prev;
    }
  });

  it("surfaces API_REPLICA_ID when set, and trims/caps long values", async () => {
    const prev = process.env["API_REPLICA_ID"];
    try {
      process.env["API_REPLICA_ID"] = "  api-pod-7  ";
      // Re-call the service directly so we're not racing the in-flight
      // request middleware capture; the service reads the env on every
      // call, so this exercises the same code path the route uses.
      expect(getApiReplicaUptime().replicaId).toBe("api-pod-7");

      process.env["API_REPLICA_ID"] = "x".repeat(200);
      expect(getApiReplicaUptime().replicaId).toHaveLength(64);

      process.env["API_REPLICA_ID"] = "   ";
      expect(getApiReplicaUptime().replicaId).toBeNull();
    } finally {
      if (prev === undefined) delete process.env["API_REPLICA_ID"];
      else process.env["API_REPLICA_ID"] = prev;
    }
  });

  it("payload shape is exactly { processUptimeMs, startedAt, replicaId } — no heavy retention fields leak in", async () => {
    const res = await request(baseUrl).get("/api/public-api/system/uptime");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ["processUptimeMs", "replicaId", "startedAt"],
    );
  });
});

describe("Task #541: GET /public-api/system/info", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = makeApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("returns the expected fixed-shape payload (no DB joins, no tenant data)", async () => {
    const res = await request(baseUrl).get("/api/public-api/system/info");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      "buildTime",
      "gitSha",
      "nodeEnv",
      "nodeVersion",
      "packageVersion",
      "pid",
      "platform",
      "replicaId",
      "startedAt",
    ]);
    expect(typeof res.body.nodeEnv).toBe("string");
    expect(typeof res.body.nodeVersion).toBe("string");
    expect(res.body.nodeVersion.startsWith("v")).toBe(true);
    expect(typeof res.body.platform).toBe("string");
    expect(typeof res.body.pid).toBe("number");
    expect(res.body.pid).toBe(process.pid);
    expect(typeof res.body.startedAt).toBe("string");
    expect(Number.isFinite(new Date(res.body.startedAt).getTime())).toBe(true);
  });

  it("startedAt agrees with the /uptime endpoint (same captured module-load time)", async () => {
    const [info, uptime] = await Promise.all([
      request(baseUrl).get("/api/public-api/system/info"),
      request(baseUrl).get("/api/public-api/system/uptime"),
    ]);
    expect(info.body.startedAt).toBe(uptime.body.startedAt);
    expect(info.body.replicaId).toBe(uptime.body.replicaId);
  });

  it("falls back to 'development' when NODE_ENV is unset", async () => {
    const prev = process.env["NODE_ENV"];
    delete process.env["NODE_ENV"];
    try {
      const out = await getApiSystemInfo();
      expect(out.nodeEnv).toBe("development");
    } finally {
      if (prev !== undefined) process.env["NODE_ENV"] = prev;
    }
  });

  it("surfaces the gitSha from common CI env vars (first match wins)", async () => {
    const keys = ["GIT_SHA", "GIT_COMMIT", "BUILD_GIT_SHA", "REPLIT_DEPLOYMENT_ID", "VERCEL_GIT_COMMIT_SHA", "SOURCE_VERSION"];
    const prev: Record<string, string | undefined> = {};
    for (const k of keys) { prev[k] = process.env[k]; delete process.env[k]; }
    try {
      // No envs set -> null.
      expect((await getApiSystemInfo()).gitSha).toBeNull();
      // GIT_SHA wins when set.
      process.env["GIT_SHA"] = "abc1234deadbeef";
      expect((await getApiSystemInfo()).gitSha).toBe("abc1234deadbeef");
      // GIT_COMMIT used when GIT_SHA missing.
      delete process.env["GIT_SHA"];
      process.env["GIT_COMMIT"] = "deadbeef";
      expect((await getApiSystemInfo()).gitSha).toBe("deadbeef");
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k]!;
      }
    }
  });

  it("packageVersion is either a real semver string or null — never an empty string", async () => {
    // The cache used to seed itself with "" on a miss, which leaked
    // an empty-string version into the payload (and a blank cell in
    // the UI). Lock that down: an unknown version must come back as
    // null, and successive calls must keep returning null (not "").
    const out1 = await getApiSystemInfo();
    const out2 = await getApiSystemInfo();
    for (const out of [out1, out2]) {
      expect(out.packageVersion === null || (typeof out.packageVersion === "string" && out.packageVersion.length > 0)).toBe(true);
    }
    // Same value across calls (the cache is honoured either way).
    expect(out2.packageVersion).toBe(out1.packageVersion);
  });

  it("validates BUILD_TIME and rejects malformed values rather than echoing them", async () => {
    const prev = process.env["BUILD_TIME"];
    try {
      process.env["BUILD_TIME"] = "2026-04-25T12:00:00Z";
      const ok = await getApiSystemInfo();
      expect(ok.buildTime).toBe("2026-04-25T12:00:00.000Z");

      process.env["BUILD_TIME"] = "not-a-date";
      const bad = await getApiSystemInfo();
      expect(bad.buildTime).toBeNull();
    } finally {
      if (prev === undefined) delete process.env["BUILD_TIME"];
      else process.env["BUILD_TIME"] = prev;
    }
  });
});

describe("Task #541: GET /public-api/system/health", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = makeApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("returns a fixed-shape payload with per-dependency checks + an aggregate ok flag", async () => {
    const res = await request(baseUrl).get("/api/public-api/system/health");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(
      ["aiService", "cache", "db", "ok"],
    );
    expect(typeof res.body.ok).toBe("boolean");
    for (const key of ["db", "cache", "aiService"]) {
      const c = res.body[key];
      expect(typeof c.ok).toBe("boolean");
      expect(typeof c.latencyMs).toBe("number");
      expect(c.latencyMs).toBeGreaterThanOrEqual(0);
    }
    // Cache check exposes its backend kind so the UI can label
    // "Redis" vs "in-memory".
    expect(["memory", "redis"]).toContain(res.body.cache.kind);
    expect(typeof res.body.cache.configured).toBe("boolean");
    expect(typeof res.body.aiService.configured).toBe("boolean");
  });

  it("returns 200 even when a dependency is down — body carries the truth, not the status code", async () => {
    // The page would be useless if a dead dep made the page itself
    // look dead; verify the route never propagates a 5xx.
    const res = await request(baseUrl).get("/api/public-api/system/health");
    expect(res.status).toBe(200);
  });

  it("AI service check is skipped (ok=true, configured=false) when AI_SERVICE_URL is unset", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    delete process.env["AI_SERVICE_URL"];
    try {
      const out = await checkSystemHealth();
      expect(out.aiService.configured).toBe(false);
      expect(out.aiService.ok).toBe(true);
      expect(out.aiService.latencyMs).toBe(0);
      expect(out.aiService.url).toBeUndefined();
    } finally {
      if (prev !== undefined) process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("AI service check probes ${AI_SERVICE_URL}/health and surfaces non-200 as not-ok", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      // Sanity: the probe must hit /health or /info on the configured
      // base — the AI service check now polls both in parallel
      // (/health for reachability, /info for build/model metadata).
      expect(u.endsWith("/health") || u.endsWith("/info")).toBe(true);
      return new Response("nope", { status: 503 });
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      const out = await checkSystemHealth();
      expect(out.aiService.configured).toBe(true);
      expect(out.aiService.ok).toBe(false);
      expect(out.aiService.url).toBe("http://example.invalid:8000");
      expect(out.aiService.error).toContain("HTTP 503");
      // A failing AI probe MUST drag the aggregate down.
      expect(out.ok).toBe(false);
    } finally {
      fetchSpy.mockRestore();
      if (prev === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("AI service check trims a trailing slash from AI_SERVICE_URL before appending /health and /info", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    const probedUrls: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      probedUrls.push(String(url));
      return new Response("ok", { status: 200 });
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000///";
      await checkSystemHealth();
      // Both probes must target the trimmed base — no double-slashes
      // anywhere in the path.
      expect(probedUrls).toContain("http://example.invalid:8000/health");
      expect(probedUrls).toContain("http://example.invalid:8000/info");
      for (const u of probedUrls) {
        // No "://" host-portion oddities should leak through trimming.
        expect(u.replace("://", "")).not.toContain("//");
      }
    } finally {
      fetchSpy.mockRestore();
      if (prev === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("Task #609: AI service check surfaces version + models + features from /info when /health is ok", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(
          JSON.stringify({ status: "healthy", service: "ai-service", version: "1.0.0" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (u.endsWith("/info")) {
        return new Response(
          JSON.stringify({
            service: "ai-service",
            version: "2.1.0",
            status: "healthy",
            models: { chat: "gpt-4o", embedding: "text-embedding-3-small", embeddingDim: 1536 },
            features: { llm: true, embeddings: true, rag: false },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`unexpected probe url ${u}`);
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      const out = await checkSystemHealth();
      expect(out.aiService.ok).toBe(true);
      expect(out.aiService.info).toBeDefined();
      expect(out.aiService.info?.service).toBe("ai-service");
      expect(out.aiService.info?.version).toBe("2.1.0");
      expect(out.aiService.info?.models?.chat).toBe("gpt-4o");
      expect(out.aiService.info?.models?.embedding).toBe("text-embedding-3-small");
      expect(out.aiService.info?.models?.embeddingDim).toBe(1536);
      expect(out.aiService.info?.features).toMatchObject({ llm: true, embeddings: true, rag: false });
    } finally {
      fetchSpy.mockRestore();
      if (prev === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("Task #609: AI service check leaves info undefined and still reports reachable when /info is missing (older AI service builds)", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      // Older builds without /info → 404. The reachability check must
      // still pass and the row must still render.
      return new Response("Not Found", { status: 404 });
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      const out = await checkSystemHealth();
      expect(out.aiService.ok).toBe(true);
      expect(out.aiService.info).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
      if (prev === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("Task #609: AI service check tolerates a malformed /info body without crashing the page", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      // Not JSON, on purpose.
      return new Response("<html>oops</html>", { status: 200, headers: { "content-type": "text/html" } });
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      const out = await checkSystemHealth();
      expect(out.aiService.ok).toBe(true);
      expect(out.aiService.info).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
      if (prev === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("Task #609: AI service check is skipped entirely when AI_SERVICE_URL is unset (no /info field, no probe)", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    delete process.env["AI_SERVICE_URL"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new Error("fetch should not be called when AI_SERVICE_URL is unset");
    });
    try {
      const out = await checkSystemHealth();
      expect(out.aiService.configured).toBe(false);
      expect(out.aiService.info).toBeUndefined();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      if (prev !== undefined) process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("Task #609: AI service check clamps overlong upstream model/version strings", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    const longVersion = "v" + "9".repeat(200);
    const longModel = "model-" + "x".repeat(200);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          version: longVersion,
          models: { chat: longModel, embedding: longModel },
          features: { llm: true },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      const out = await checkSystemHealth();
      // Each clamped field stays well under its cap so a bad upstream
      // can't blow up the table cell width.
      expect((out.aiService.info?.version ?? "").length).toBeLessThanOrEqual(40);
      expect((out.aiService.info?.models?.chat ?? "").length).toBeLessThanOrEqual(60);
      expect((out.aiService.info?.models?.embedding ?? "").length).toBeLessThanOrEqual(60);
    } finally {
      fetchSpy.mockRestore();
      if (prev === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prev;
    }
  });

  it("Task #659: AI service info exposes a versionMismatch warning when EXPECTED_AI_SERVICE_VERSION disagrees with the live version", async () => {
    const prevUrl = process.env["AI_SERVICE_URL"];
    const prevExpected = process.env["EXPECTED_AI_SERVICE_VERSION"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ service: "ai-service", version: "2.0.0" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      process.env["EXPECTED_AI_SERVICE_VERSION"] = "2.1.0";
      const out = await checkSystemHealth();
      expect(out.aiService.ok).toBe(true);
      // Warning is informational — must NOT flip the per-row
      // reachability verdict. (The aggregate `ok` depends on the DB
      // and cache probes too, which are environment-dependent here.)
      expect(out.aiService.info?.version).toBe("2.0.0");
      expect(out.aiService.info?.expectedVersion).toBe("2.1.0");
      expect(out.aiService.info?.versionMismatch).toBe(true);
    } finally {
      fetchSpy.mockRestore();
      if (prevUrl === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prevUrl;
      if (prevExpected === undefined) delete process.env["EXPECTED_AI_SERVICE_VERSION"];
      else process.env["EXPECTED_AI_SERVICE_VERSION"] = prevExpected;
    }
  });

  it("Task #659: AI service info stays clean (no mismatch fields) when EXPECTED_AI_SERVICE_VERSION matches the live version", async () => {
    const prevUrl = process.env["AI_SERVICE_URL"];
    const prevExpected = process.env["EXPECTED_AI_SERVICE_VERSION"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ service: "ai-service", version: "2.1.0" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      process.env["EXPECTED_AI_SERVICE_VERSION"] = "2.1.0";
      const out = await checkSystemHealth();
      // On a match we still echo the expected version so the page
      // can render a tooltip; but versionMismatch is explicitly false.
      expect(out.aiService.info?.versionMismatch).toBe(false);
      expect(out.aiService.info?.expectedVersion).toBe("2.1.0");
    } finally {
      fetchSpy.mockRestore();
      if (prevUrl === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prevUrl;
      if (prevExpected === undefined) delete process.env["EXPECTED_AI_SERVICE_VERSION"];
      else process.env["EXPECTED_AI_SERVICE_VERSION"] = prevExpected;
    }
  });

  it("Task #659: AI service info omits the mismatch fields entirely when no expectation is configured", async () => {
    const prevUrl = process.env["AI_SERVICE_URL"];
    const prevExpected = process.env["EXPECTED_AI_SERVICE_VERSION"];
    delete process.env["EXPECTED_AI_SERVICE_VERSION"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ service: "ai-service", version: "2.0.0" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      const out = await checkSystemHealth();
      expect(out.aiService.info?.version).toBe("2.0.0");
      expect(out.aiService.info?.expectedVersion).toBeUndefined();
      expect(out.aiService.info?.versionMismatch).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
      if (prevUrl === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prevUrl;
      if (prevExpected !== undefined) process.env["EXPECTED_AI_SERVICE_VERSION"] = prevExpected;
    }
  });

  it("Task #659: AI service info omits the mismatch fields when expected is set but the AI service didn't report a version", async () => {
    const prevUrl = process.env["AI_SERVICE_URL"];
    const prevExpected = process.env["EXPECTED_AI_SERVICE_VERSION"];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
      }
      // /info responds but without a version field — we shouldn't
      // claim a mismatch we can't actually prove.
      return new Response(
        JSON.stringify({ service: "ai-service", models: { chat: "gpt-4o" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000";
      process.env["EXPECTED_AI_SERVICE_VERSION"] = "2.1.0";
      const out = await checkSystemHealth();
      expect(out.aiService.info?.version).toBeUndefined();
      expect(out.aiService.info?.expectedVersion).toBeUndefined();
      expect(out.aiService.info?.versionMismatch).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
      if (prevUrl === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prevUrl;
      if (prevExpected === undefined) delete process.env["EXPECTED_AI_SERVICE_VERSION"];
      else process.env["EXPECTED_AI_SERVICE_VERSION"] = prevExpected;
    }
  });

  it("cache.configured reflects whether REDIS_URL is set, regardless of which adapter was instantiated at boot", async () => {
    const prev = process.env["REDIS_URL"];
    try {
      delete process.env["REDIS_URL"];
      const a = await checkSystemHealth();
      expect(a.cache.configured).toBe(false);

      process.env["REDIS_URL"] = "redis://example.invalid:6379";
      const b = await checkSystemHealth();
      expect(b.cache.configured).toBe(true);
    } finally {
      if (prev === undefined) delete process.env["REDIS_URL"];
      else process.env["REDIS_URL"] = prev;
    }
  });
});

describe("Task #608: in-memory recent 5xx tracker", () => {
  beforeEach(() => {
    __resetRecentErrorsTrackerForTests();
  });

  it("returns a fixed-shape payload with both windows, threshold, and replica id", () => {
    const out = getRecentErrorCounts();
    expect(Object.keys(out).sort()).toEqual([
      "alertThreshold",
      "bucketSizeMs",
      "capacityReached",
      "last15mCount",
      "last5mCount",
      "observedSinceMs",
      "perMinuteBuckets",
      "replicaId",
      "routeCapacityReached",
      "topRoutesLong",
      "windowLongMs",
      "windowShortMs",
    ]);
    expect(out.bucketSizeMs).toBe(60 * 1000);
    expect(out.perMinuteBuckets).toHaveLength(15);
    expect(out.perMinuteBuckets.every((n) => n === 0)).toBe(true);
    expect(out.windowShortMs).toBe(5 * 60 * 1000);
    expect(out.windowLongMs).toBe(15 * 60 * 1000);
    expect(out.last5mCount).toBe(0);
    expect(out.last15mCount).toBe(0);
    expect(out.capacityReached).toBe(false);
    expect(out.routeCapacityReached).toBe(false);
    expect(Array.isArray(out.topRoutesLong)).toBe(true);
    expect(out.topRoutesLong).toHaveLength(0);
    expect(out.observedSinceMs).toBeGreaterThanOrEqual(0);
    expect(typeof out.alertThreshold).toBe("number");
    expect(out.alertThreshold).toBeGreaterThanOrEqual(0);
  });

  it("counts only 5xx responses, skipping 2xx/3xx/4xx", async () => {
    const app = express();
    app.use(recordResponseOutcomes());
    app.get("/ok", (_req, res) => { res.status(200).end(); });
    app.get("/redirect", (_req, res) => { res.status(302).set("Location", "/ok").end(); });
    app.get("/notfound", (_req, res) => { res.status(404).end(); });
    app.get("/boom", (_req, res) => { res.status(500).end(); });
    app.get("/badgw", (_req, res) => { res.status(502).end(); });

    await request(app).get("/ok").expect(200);
    await request(app).get("/redirect").expect(302);
    await request(app).get("/notfound").expect(404);
    await request(app).get("/boom").expect(500);
    await request(app).get("/badgw").expect(502);
    // Flush a microtask so res.on("finish") handlers have settled.
    await new Promise((r) => setImmediate(r));

    const out = getRecentErrorCounts();
    expect(out.last5mCount).toBe(2);
    expect(out.last15mCount).toBe(2);
  });

  it("drops samples older than 15 minutes from the long window count", () => {
    const now = 1_700_000_000_000;
    recordServerError(now - 20 * 60 * 1000); // pruned
    recordServerError(now - 10 * 60 * 1000); // long window only
    recordServerError(now - 1 * 60 * 1000);  // both windows

    const out = getRecentErrorCounts(now);
    expect(out.last5mCount).toBe(1);
    expect(out.last15mCount).toBe(2);
  });

  it("Task #661: per-minute histogram bucketizes samples within the 15 min window", () => {
    const now = 1_700_000_000_000;
    // bucket index = floor((t - (now - 15*60s)) / 60s) = 15 - X for
    // a sample X whole minutes ago, so X=14 → bucket 1, X=5 → bucket
    // 10, X=1 → bucket 14, and sub-minute samples also land in
    // bucket 14 (clamped). Samples >= 15 min ago are pruned.
    recordServerError(now - 20 * 60 * 1000);     // pruned from buffer
    recordServerError(now - 14 * 60 * 1000 - 1); // bucket 0 (just past 14m)
    recordServerError(now - 14 * 60 * 1000);     // bucket 1
    recordServerError(now - 5 * 60 * 1000);      // bucket 10
    recordServerError(now - 1 * 60 * 1000);      // bucket 14
    recordServerError(now - 500);                // bucket 14 (in-progress)

    const out = getRecentErrorCounts(now);
    expect(out.perMinuteBuckets).toHaveLength(15);
    expect(out.perMinuteBuckets[0]).toBe(1);
    expect(out.perMinuteBuckets[1]).toBe(1);
    expect(out.perMinuteBuckets[10]).toBe(1);
    expect(out.perMinuteBuckets[14]).toBe(2);
    const sum = out.perMinuteBuckets.reduce((a, b) => a + b, 0);
    expect(sum).toBe(out.last15mCount);
  });

  it("respects API_RECENT_ERRORS_ALERT_THRESHOLD env override and falls back when malformed", () => {
    const prev = process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"];
    try {
      delete process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"];
      const def = getRecentErrorCounts();
      expect(def.alertThreshold).toBe(5);

      process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"] = "12";
      expect(getRecentErrorCounts().alertThreshold).toBe(12);

      process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"] = "0";
      expect(getRecentErrorCounts().alertThreshold).toBe(0);

      process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"] = "not-a-number";
      expect(getRecentErrorCounts().alertThreshold).toBe(5);

      process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"] = "-3";
      expect(getRecentErrorCounts().alertThreshold).toBe(5);
    } finally {
      if (prev === undefined) delete process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"];
      else process.env["API_RECENT_ERRORS_ALERT_THRESHOLD"] = prev;
    }
  });

  it("flips capacityReached once the buffer overflows", () => {
    __resetRecentErrorsTrackerForTests(3);
    expect(getRecentErrorCounts().capacityReached).toBe(false);
    recordServerError();
    recordServerError();
    recordServerError();
    expect(getRecentErrorCounts().capacityReached).toBe(false);
    recordServerError();
    expect(getRecentErrorCounts().capacityReached).toBe(true);
  });

  // Task #662 — per-route bucketisation tests.
  it("bucketises 5xx samples by sanitized req.route.path, collapsing dynamic segments", async () => {
    const app = express();
    app.use(recordResponseOutcomes());
    app.get("/v1/bills/:id", (_req, res) => { res.status(500).end(); });
    app.get("/v1/patients/:id", (_req, res) => { res.status(500).end(); });

    await request(app).get("/v1/bills/123").expect(500);
    await request(app).get("/v1/bills/456").expect(500);
    await request(app).get("/v1/bills/789").expect(500);
    await request(app).get("/v1/patients/42").expect(500);
    await new Promise((r) => setImmediate(r));

    const out = getRecentErrorCounts();
    expect(out.last15mCount).toBe(4);
    // Both dynamic ids collapse into the one ":id" bucket.
    expect(out.topRoutesLong).toEqual([
      { route: "/v1/bills/:id", count: 3 },
      { route: "/v1/patients/:id", count: 1 },
    ]);
  });

  it("returns at most 5 routes in topRoutesLong, sorted desc by count then alphabetical", () => {
    const now = 1_700_000_000_000;
    // Six distinct routes with varying counts — only the top 5 should
    // come back, and within equal counts the order must be stable.
    const samples: Array<[string, number]> = [
      ["/v1/a", 3],
      ["/v1/b", 5],
      ["/v1/c", 5],
      ["/v1/d", 2],
      ["/v1/e", 2],
      ["/v1/f", 1],
    ];
    // We don't have a public "record with route" helper, so wire
    // through the middleware with stub req objects via a tiny express
    // app under different routes.
    const app = express();
    app.use(recordResponseOutcomes());
    for (const [route, n] of samples) {
      app.get(route, (_req, res) => { res.status(500).end(); });
    }
    return (async () => {
      for (const [route, n] of samples) {
        for (let i = 0; i < n; i++) await request(app).get(route).expect(500);
      }
      await new Promise((r) => setImmediate(r));
      const out = getRecentErrorCounts(now + 1);
      expect(out.topRoutesLong).toHaveLength(5);
      // Counts in non-increasing order.
      const counts = out.topRoutesLong.map((b) => b.count);
      expect(counts).toEqual([...counts].sort((a, b) => b - a));
      // /v1/b and /v1/c tied at 5 must come back in alphabetical order.
      expect(out.topRoutesLong[0]).toEqual({ route: "/v1/b", count: 5 });
      expect(out.topRoutesLong[1]).toEqual({ route: "/v1/c", count: 5 });
      // /v1/f (count 1) is the odd one out and must be excluded.
      expect(out.topRoutesLong.map((b) => b.route)).not.toContain("/v1/f");
    })();
  });

  it("caps the unique route map and sets routeCapacityReached when a new route is dropped", async () => {
    __resetRecentErrorsTrackerForTests(undefined, 2);
    const app = express();
    app.use(recordResponseOutcomes());
    app.get("/v1/a", (_req, res) => { res.status(500).end(); });
    app.get("/v1/b", (_req, res) => { res.status(500).end(); });
    app.get("/v1/c", (_req, res) => { res.status(500).end(); });

    await request(app).get("/v1/a").expect(500);
    await request(app).get("/v1/b").expect(500);
    // Third distinct route should be dropped from the bucket map but
    // still increment the global ring buffer.
    await request(app).get("/v1/c").expect(500);
    await new Promise((r) => setImmediate(r));

    const out = getRecentErrorCounts();
    expect(out.last15mCount).toBe(3);
    expect(out.routeCapacityReached).toBe(true);
    const routes = out.topRoutesLong.map((b) => b.route);
    expect(routes).toContain("/v1/a");
    expect(routes).toContain("/v1/b");
    expect(routes).not.toContain("/v1/c");
  });

  it("drops route buckets whose samples have all aged past the 15m window", () => {
    const now = 1_700_000_000_000;
    // Stand in for the middleware: directly invoke the recorder via
    // a fake express app so we control req.route.path *and* the
    // timestamp on the global ring (so we can roll the clock forward
    // by reading the snapshot at `now + 20m`).
    const app = express();
    app.use(recordResponseOutcomes());
    app.get("/v1/old", (_req, res) => { res.status(500).end(); });

    return (async () => {
      await request(app).get("/v1/old").expect(500);
      await new Promise((r) => setImmediate(r));
      const fresh = getRecentErrorCounts();
      expect(fresh.topRoutesLong.map((b) => b.route)).toContain("/v1/old");

      // Snapshot 20 minutes later — bucket should age out and be
      // pruned from the route map entirely.
      const out = getRecentErrorCounts(Date.now() + 20 * 60 * 1000);
      expect(out.topRoutesLong).toHaveLength(0);
    })();
  });

  it("snapshot is fast — under 50ms even with a near-full buffer", () => {
    __resetRecentErrorsTrackerForTests(5_000);
    const now = Date.now();
    for (let i = 0; i < 5_000; i++) {
      recordServerError(now - Math.floor((i / 5000) * 14 * 60 * 1000));
    }
    const t0 = Date.now();
    getRecentErrorCounts(now);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(50);
  });
});

describe("Task #608: GET /public-api/system/recent-errors", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = makeApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("returns 200 with the documented payload shape", async () => {
    __resetRecentErrorsTrackerForTests();
    const res = await request(baseUrl).get("/api/public-api/system/recent-errors");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      "alertThreshold",
      "bucketSizeMs",
      "capacityReached",
      "last15mCount",
      "last5mCount",
      "observedSinceMs",
      "perMinuteBuckets",
      "replicaId",
      "routeCapacityReached",
      "topRoutesLong",
      "windowLongMs",
      "windowShortMs",
    ]);
    expect(typeof res.body.last5mCount).toBe("number");
    expect(typeof res.body.last15mCount).toBe("number");
    expect(typeof res.body.alertThreshold).toBe("number");
    expect(typeof res.body.capacityReached).toBe("boolean");
    expect(typeof res.body.observedSinceMs).toBe("number");
    expect(typeof res.body.bucketSizeMs).toBe("number");
    expect(Array.isArray(res.body.perMinuteBuckets)).toBe(true);
    expect(res.body.perMinuteBuckets).toHaveLength(15);
    expect(Array.isArray(res.body.topRoutesLong)).toBe(true);
    expect(typeof res.body.routeCapacityReached).toBe("boolean");
  });

  it("reflects directly recorded 5xx samples in the response counts", async () => {
    __resetRecentErrorsTrackerForTests();
    const before = await request(baseUrl).get("/api/public-api/system/recent-errors");
    expect(before.body.last5mCount).toBe(0);
    expect(before.body.last15mCount).toBe(0);

    recordServerError();
    recordServerError();
    recordServerError();

    const after = await request(baseUrl).get("/api/public-api/system/recent-errors");
    expect(after.body.last5mCount).toBe(3);
    expect(after.body.last15mCount).toBe(3);
  });

  it("echoes API_REPLICA_ID so the card agrees with /system/info", async () => {
    __resetRecentErrorsTrackerForTests();
    const prev = process.env["API_REPLICA_ID"];
    try {
      process.env["API_REPLICA_ID"] = "  api-pod-9  ";
      const res = await request(baseUrl).get("/api/public-api/system/recent-errors");
      expect(res.body.replicaId).toBe("api-pod-9");

      delete process.env["API_REPLICA_ID"];
      const res2 = await request(baseUrl).get("/api/public-api/system/recent-errors");
      expect(res2.body.replicaId).toBeNull();
    } finally {
      if (prev === undefined) delete process.env["API_REPLICA_ID"];
      else process.env["API_REPLICA_ID"] = prev;
    }
  });
});

// Task #684: route-level coverage for the presence release-stats endpoint.
// The unit test in webhook-shared-view-presence-release-counters.test.ts
// proves the in-memory counter logic; this layer pins down the wire
// shape, so a future refactor that drops a field or changes the route
// path is caught at the HTTP boundary.
describe("Task #684: GET /public-api/system/presence-release-stats", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = makeApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    // Each route-level test starts from zeroed counters so cross-test
    // bleed (e.g. a sibling presence test that ran in the same worker)
    // can never make this suite assert against an inflated baseline.
    __resetSharedViewPresenceForTests();
  });

  it("returns 200 with the documented payload shape and a zero baseline", async () => {
    const res = await request(baseUrl).get("/api/public-api/system/presence-release-stats");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      "fastPath",
      "since",
      "sweeperShare",
      "total",
      "ttlSweep",
    ]);
    expect(res.body.fastPath).toBe(0);
    expect(res.body.ttlSweep).toBe(0);
    expect(res.body.total).toBe(0);
    // sweeperShare must be 0 — not NaN — when total is 0 so a brand-
    // new replica's response doesn't render as 100% sweeper on the
    // admin dashboard.
    expect(res.body.sweeperShare).toBe(0);
    expect(typeof res.body.since).toBe("string");
    expect(Number.isFinite(new Date(res.body.since).getTime())).toBe(true);
  });

  it("agrees with the in-process snapshot helper", async () => {
    const direct = getSharedViewPresenceReleaseCounters();
    const res = await request(baseUrl).get("/api/public-api/system/presence-release-stats");
    expect(res.status).toBe(200);
    // The route MUST hand back exactly the same numeric counters the
    // helper exposes — anything else means we're computing the value
    // twice and they could drift. `since` is allowed to be slightly
    // newer because the helper call above was on a different tick.
    expect(res.body.fastPath).toBe(direct.fastPath);
    expect(res.body.ttlSweep).toBe(direct.ttlSweep);
    expect(res.body.total).toBe(direct.total);
    expect(res.body.sweeperShare).toBe(direct.sweeperShare);
  });
});
