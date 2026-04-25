import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { vi } from "vitest";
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
import { getApiReplicaUptime } from "../services/public-api/system-status";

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
