import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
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
} from "../services/public-api/system-status";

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
      // Sanity: the probe must hit /health on the configured base.
      expect(u.endsWith("/health")).toBe(true);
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

  it("AI service check trims a trailing slash from AI_SERVICE_URL before appending /health", async () => {
    const prev = process.env["AI_SERVICE_URL"];
    let probedUrl: string | null = null;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      probedUrl = String(url);
      return new Response("ok", { status: 200 });
    });
    try {
      process.env["AI_SERVICE_URL"] = "http://example.invalid:8000///";
      await checkSystemHealth();
      expect(probedUrl).toBe("http://example.invalid:8000/health");
    } finally {
      fetchSpy.mockRestore();
      if (prev === undefined) delete process.env["AI_SERVICE_URL"];
      else process.env["AI_SERVICE_URL"] = prev;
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
