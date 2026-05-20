import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "http";
import express from "express";
import request from "supertest";
import previewRouter from "../routes/preview";

// Task #594 — the api-server's preview path (`/api`) used to return
// 404 because every router was mounted at a more specific prefix.
// The preview router renders a tiny HTML landing page so admins who
// land here directly during triage see the same "API replica
// started X ago" badge that the HIMS desktop + mobile shells now
// show (Tasks #493 and #542). These tests pin the shape of that
// page so future refactors don't quietly regress the badge.

function makeApp() {
  const app = express();
  app.use("/api", previewRouter);
  return app;
}

describe("Task #594: GET /api (standalone API spec preview)", () => {
  let server: http.Server;
  let baseUrl = "";

  beforeAll(async () => {
    server = http.createServer(makeApp());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("serves an HTML landing page at the API root", async () => {
    const res = await request(baseUrl).get("/api");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/html/);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.text).toContain("<!doctype html>");
    expect(res.text).toContain("HIMS API Server");
  });

  it("also responds to the trailing-slash variant /api/", async () => {
    const res = await request(baseUrl).get("/api/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("HIMS API Server");
  });

  it("includes a hidden-by-default uptime badge wired to the same testids as the React component", async () => {
    const res = await request(baseUrl).get("/api");
    // Mirrors the data-testids on artifacts/hims/src/components/ApiReplicaUptime.tsx
    // so the same e2e selectors work against this surface.
    expect(res.text).toContain('data-testid="badge-api-replica-uptime"');
    expect(res.text).toContain('data-testid="text-api-replica-uptime"');
    expect(res.text).toContain('data-testid="text-api-replica-id"');
    // Hidden until the fetch succeeds — same "fail-closed" behaviour
    // as the React component (any non-2xx hides the badge).
    expect(res.text).toContain('aria-hidden="true"');
  });

  it("fetches /api/public-api/system/uptime from inline client script", async () => {
    const res = await request(baseUrl).get("/api");
    expect(res.text).toContain('"/api/public-api/system/uptime"');
    // 60s refetch mirrors the React component so the two surfaces
    // stay in sync when an admin flips between them.
    expect(res.text).toContain("setInterval(refresh, 60000)");
  });
});
