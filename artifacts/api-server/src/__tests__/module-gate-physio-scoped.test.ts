/**
 * Task #1024 — generic `moduleGate` provides second-layer coverage for
 * `/api/physio/*` when mounted path-scoped (`router.use("/physio", moduleGate)`).
 *
 * Express strips the mount prefix from `req.path` for path-scoped
 * middleware, so a naive `findModuleForPath(req.path)` would receive the
 * stripped remainder (e.g. `/sessions`) and resolve to `null`, silently
 * skipping the gate. The gate reconstructs the `/api`-relative path from
 * `req.baseUrl + req.path` so resolution works under BOTH the global
 * mount and the path-scoped physio mount.
 *
 * These are unit tests against the middleware in isolation: the
 * module-toggle resolver service is mocked and the middleware is driven
 * with hand-rolled req/res doubles that simulate each mount style.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import jwt from "jsonwebtoken";

vi.mock("../services/module-toggles", () => ({
  ensureModuleTogglesTable: vi.fn().mockResolvedValue(undefined),
  resolveModuleEnabled: vi.fn(),
}));

import { moduleGate } from "../middleware/module-gate";
import {
  ensureModuleTogglesTable,
  resolveModuleEnabled,
} from "../services/module-toggles";

const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

function makeReq(token: string, baseUrl: string, path: string): any {
  return {
    headers: { authorization: `Bearer ${token}` },
    baseUrl,
    path,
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

describe("moduleGate physio scoped-mount coverage (Task #1024)", () => {
  const token = jwt.sign(
    { userId: 1, role: "physiotherapist", branchId: 1, orgId: 1, sessionId: 1 },
    JWT_SECRET,
    { expiresIn: "1h" },
  );

  beforeEach(() => {
    vi.mocked(ensureModuleTogglesTable).mockClear();
    vi.mocked(resolveModuleEnabled).mockReset();
  });

  it("resolves the physio module key under a path-scoped mount and 403s when disabled", async () => {
    vi.mocked(resolveModuleEnabled).mockResolvedValueOnce(false);
    // Path-scoped mount: router.use("/physio", moduleGate) within the /api
    // router => baseUrl "/api/physio", path stripped to "/sessions".
    const req = makeReq(token, "/api/physio", "/sessions");
    const res = makeRes();
    const next = vi.fn();

    await moduleGate(req, res as any, next);

    expect(resolveModuleEnabled).toHaveBeenCalledWith(1, 1, "physio");
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.body).toMatchObject({
      error: "MODULE_DISABLED",
      moduleKey: "physio",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("passes through under a path-scoped mount when physio is enabled", async () => {
    vi.mocked(resolveModuleEnabled).mockResolvedValueOnce(true);
    const req = makeReq(token, "/api/physio", "/episodes/42");
    const res = makeRes();
    const next = vi.fn();

    await moduleGate(req, res as any, next);

    expect(resolveModuleEnabled).toHaveBeenCalledWith(1, 1, "physio");
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it("still resolves physio under the global /api mount (req.path carries the prefix)", async () => {
    vi.mocked(resolveModuleEnabled).mockResolvedValueOnce(false);
    // Global mount: router.use(moduleGate) within the /api router =>
    // baseUrl "/api", path "/physio/sessions".
    const req = makeReq(token, "/api", "/physio/sessions");
    const res = makeRes();
    const next = vi.fn();

    await moduleGate(req, res as any, next);

    expect(resolveModuleEnabled).toHaveBeenCalledWith(1, 1, "physio");
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.body).toMatchObject({ moduleKey: "physio" });
    expect(next).not.toHaveBeenCalled();
  });
});
