/**
 * Task #1180 — physioFeatureGuard fails closed on resolver errors.
 *
 * Before this task the guard wrapped `resolvePhysioGate` in a
 * try/catch that swallowed any failure and called `next()`, so a
 * schema regression in `org_settings` would silently let traffic
 * through the strict addon gate. The fix is to fail closed: respond
 * 503 PHYSIO_GATE_UNAVAILABLE so the next regression is loud.
 *
 * This is a unit test against the middleware in isolation — we mock
 * `resolvePhysioGate` and drive the middleware with hand-rolled
 * req/res doubles so the assertion is about the gate's behaviour and
 * not the surrounding router/DB stack.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import jwt from "jsonwebtoken";

vi.mock("../services/physio/settings", () => ({
  resolvePhysioGate: vi.fn(),
}));

import { physioFeatureGuard } from "../middleware/physio-feature-guard";
import { resolvePhysioGate } from "../services/physio/settings";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

function makeReq(token: string): any {
  return {
    headers: { authorization: `Bearer ${token}` },
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  };
}

function makeRes(): { status: any; json: any; statusCode: number | null; body: unknown } {
  const o: any = { statusCode: null, body: null };
  o.status = vi.fn((code: number) => {
    o.statusCode = code;
    return o;
  });
  o.json = vi.fn((b: unknown) => {
    o.body = b;
    return o;
  });
  return o;
}

describe("physioFeatureGuard fail-closed (Task #1180)", () => {
  const token = jwt.sign(
    { userId: 1, role: "physiotherapist", branchId: 1, orgId: 1, sessionId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  beforeEach(() => {
    vi.mocked(resolvePhysioGate).mockReset();
  });

  it("returns 503 PHYSIO_GATE_UNAVAILABLE when the resolver throws and does NOT call next", async () => {
    vi.mocked(resolvePhysioGate).mockRejectedValueOnce(
      new Error("simulated org_settings schema regression"),
    );
    const req = makeReq(token);
    const res = makeRes();
    const next = vi.fn();

    await physioFeatureGuard(req, res as any, next);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(res.body).toMatchObject({
      code: "PHYSIO_GATE_UNAVAILABLE",
      moduleKey: "physio",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("calls next() normally when the resolver reports the org+branch are enabled", async () => {
    vi.mocked(resolvePhysioGate).mockResolvedValueOnce({
      orgEnabled: true,
      branchEnabled: true,
    } as any);
    const req = makeReq(token);
    const res = makeRes();
    const next = vi.fn();

    await physioFeatureGuard(req, res as any, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it("still returns the existing 403 PHYSIO_MODULE_DISABLED when the org is off", async () => {
    vi.mocked(resolvePhysioGate).mockResolvedValueOnce({
      orgEnabled: false,
      branchEnabled: false,
    } as any);
    const req = makeReq(token);
    const res = makeRes();
    const next = vi.fn();

    await physioFeatureGuard(req, res as any, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.body).toMatchObject({ code: "PHYSIO_MODULE_DISABLED" });
    expect(next).not.toHaveBeenCalled();
  });
});
