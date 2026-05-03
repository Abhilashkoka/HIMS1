import "../setup";
import { describe, it, expect, beforeAll } from "vitest";

/**
 * Task #924: ensure GET /api/payments/intents/pending is reachable.
 *
 * Originally the new listing route was registered AFTER the dynamic
 * `GET /payments/intents/:id` handler, so Express matched
 * `/payments/intents/pending` as `:id = "pending"` and returned the
 * dynamic route's `400 invalid id` response — the listing handler
 * never ran. We fixed it by constraining the dynamic route to numeric
 * IDs (`:id(\\d+)`).
 *
 * This test guards against a regression by hitting the endpoint
 * unauthenticated. The auth middleware must reach this route and
 * reject with 401 — anything else (notably a 400 with "invalid id")
 * means the dynamic `:id` route is swallowing it again.
 */

let app: any;
let request: any;

beforeAll(async () => {
  const mod = await import("../../app");
  app = mod.default;
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);
});

describe("GET /api/payments/intents/pending route ordering", () => {
  it("is not captured by GET /payments/intents/:id (returns 401 auth, not 400 invalid id)", async () => {
    const res = await request().get("/api/payments/intents/pending");
    // Without an auth token we expect a 401 from `requireAuth`. The
    // crucial part is we must NOT receive `{ error: "invalid id" }`
    // from the `/:id` handler — that would mean the route ordering
    // bug is back.
    expect(res.status).toBe(401);
    expect(res.body?.error).not.toBe("invalid id");
  });

  it("the numeric :id route still works for non-numeric ids by 404 (route not matched)", async () => {
    // A non-numeric id like "abc" should not match `:id(\\d+)`. With no
    // other handler claiming it, Express falls through. The 404 vs 401
    // distinction is less important than confirming the dynamic route
    // is correctly constrained — but we keep this here as belt and braces.
    const res = await request().get("/api/payments/intents/abc");
    expect([401, 404]).toContain(res.status);
    expect(res.body?.error).not.toBe("invalid id");
  });
});
