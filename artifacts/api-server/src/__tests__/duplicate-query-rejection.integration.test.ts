import "./setup";
import { describe, it, expect, beforeAll } from "vitest";

let app: any;
let request: any;

beforeAll(async () => {
  app = (await import("../app")).default;
  const supertest = (await import("supertest")).default;
  request = supertest(app);
});

/**
 * The middleware mounted in `app.ts` rejects any repeated top-level query key
 * with HTTP 400 before the request reaches a route handler. We exercise this
 * against `/api/healthz`, which does NOT use `qInt`/`qStr`/`parseBranchIdQuery`,
 * to prove the protection lives at the request layer rather than per-handler.
 */
describe("global duplicate query parameter rejection", () => {
  it("returns 200 for a single value", async () => {
    const res = await request.get("/api/healthz?foo=1");
    expect(res.status).toBe(200);
  });

  it("rejects a duplicated key with 400 even on a route that never reads query params", async () => {
    const res = await request.get("/api/healthz?foo=1&foo=2");
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Duplicate query parameter: foo" });
  });

  it("rejects duplicates on routes that read req.query directly without qInt/qStr", async () => {
    // /api/healthz exists and does not parse query params at all — proves the
    // check runs before the handler regardless of how the handler treats query.
    const res = await request.get("/api/healthz?branchId=1&branchId=2");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Duplicate query parameter: branchId");
  });
});
