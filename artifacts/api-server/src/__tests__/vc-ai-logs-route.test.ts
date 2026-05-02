/**
 * Integration tests for `GET /api/vc/admin/ai-logs`.
 *
 * The route's primary security contract is the PHI-safe SELECT
 * projection — `inputSnapshot`, `outputSnapshot`, and `errorMessage`
 * are deliberately excluded from the default response so the broad
 * `vc.vc_reports.vc_ai_usage:view` permission cannot leak clinical
 * content stored in the table.
 *
 * Auth + RBAC middleware are stubbed via vi.mock so the test focuses
 * on the projection + tenant isolation contract; the real RBAC seed
 * is exercised in the vc-feature-guard test and not duplicated here.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import request from "supertest";
import { db } from "@workspace/db";
import { vcAiLogsTable } from "@workspace/db";
import { eq, or } from "drizzle-orm";

let TEST_USER_ORG = 999_701;

// Stub auth + RBAC so the route handler runs without a real JWT/seed.
vi.mock("../middleware/auth", () => ({
  requireAuth: (req: { user?: { orgId: number; userId: number; role: string } }, _res: unknown, next: () => void) => {
    req.user = { orgId: TEST_USER_ORG, userId: 1, role: "vc_coordinator" };
    next();
  },
}));
vi.mock("../middleware/require-permission", () => ({
  requireRbac: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

// Imported AFTER the mocks so the router picks them up.
import vcAiLogsRouter from "../routes/vc/ai-logs";
import { ensureVcTables } from "../services/vc/bootstrap";

const ORG_A = 999_701;
const ORG_B = 999_702;

function buildApp() {
  const app = express();
  app.use("/api", vcAiLogsRouter);
  return app;
}

async function purgeLogs() {
  await db
    .delete(vcAiLogsTable)
    .where(or(eq(vcAiLogsTable.orgId, ORG_A), eq(vcAiLogsTable.orgId, ORG_B)));
}

async function seedLog(orgId: number, opts: { functionKey?: string; status?: "ok" | "error" } = {}) {
  await db.insert(vcAiLogsTable).values({
    orgId,
    branchId: null,
    functionKey: opts.functionKey ?? "smart_triage",
    modelName: "gpt-4o-mini",
    modelTier: "external",
    appointmentId: null,
    sessionId: null,
    patientId: null,
    doctorId: null,
    invokedBy: null,
    status: opts.status ?? "ok",
    errorMessage: "ERROR-MESSAGE-PHI-LIKE-Jane-Doe",
    latencyMs: 100,
    // These two are the fields the route MUST not return:
    inputSnapshot: { _redacted: false, raw: "PHI-INPUT-SHOULD-NOT-LEAK" },
    outputSnapshot: { _redacted: false, raw: "PHI-OUTPUT-SHOULD-NOT-LEAK" },
  });
}

beforeAll(async () => {
  await ensureVcTables();
  await purgeLogs();
});

afterAll(async () => {
  await purgeLogs();
});

describe("GET /api/vc/admin/ai-logs", () => {
  it("response excludes inputSnapshot, outputSnapshot, and errorMessage by default (PHI safety)", async () => {
    await purgeLogs();
    await seedLog(ORG_A);
    TEST_USER_ORG = ORG_A;

    const res = await request(buildApp()).get("/api/vc/admin/ai-logs");
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    const row = res.body.rows[0];
    expect(row).not.toHaveProperty("inputSnapshot");
    expect(row).not.toHaveProperty("outputSnapshot");
    expect(row).not.toHaveProperty("errorMessage");
    // Fields that ARE on the safe projection.
    expect(row.functionKey).toBe("smart_triage");
    expect(row.status).toBe("ok");
    expect(row.modelName).toBe("gpt-4o-mini");
    expect(typeof row.latencyMs).toBe("number");
    // Sanity: none of the seeded PHI-like strings appear in the response body.
    const body = JSON.stringify(res.body);
    expect(body).not.toContain("PHI-INPUT-SHOULD-NOT-LEAK");
    expect(body).not.toContain("PHI-OUTPUT-SHOULD-NOT-LEAK");
    expect(body).not.toContain("ERROR-MESSAGE-PHI-LIKE-Jane-Doe");
  });

  it("enforces tenant isolation — org A cannot see org B's logs", async () => {
    await purgeLogs();
    await seedLog(ORG_A, { functionKey: "smart_triage" });
    await seedLog(ORG_A, { functionKey: "icd10_suggest" });
    await seedLog(ORG_B, { functionKey: "drug_interaction" });
    await seedLog(ORG_B, { functionKey: "no_show_predict" });

    TEST_USER_ORG = ORG_A;
    const aRes = await request(buildApp()).get("/api/vc/admin/ai-logs");
    expect(aRes.status).toBe(200);
    expect(aRes.body.total).toBe(2);
    for (const row of aRes.body.rows) {
      expect(row.orgId).toBe(ORG_A);
    }

    TEST_USER_ORG = ORG_B;
    const bRes = await request(buildApp()).get("/api/vc/admin/ai-logs");
    expect(bRes.status).toBe(200);
    expect(bRes.body.total).toBe(2);
    for (const row of bRes.body.rows) {
      expect(row.orgId).toBe(ORG_B);
    }
  });

  it("applies functionKey + status filters", async () => {
    await purgeLogs();
    await seedLog(ORG_A, { functionKey: "smart_triage", status: "ok" });
    await seedLog(ORG_A, { functionKey: "smart_triage", status: "error" });
    await seedLog(ORG_A, { functionKey: "icd10_suggest", status: "ok" });
    TEST_USER_ORG = ORG_A;

    const r1 = await request(buildApp()).get("/api/vc/admin/ai-logs?functionKey=smart_triage");
    expect(r1.status).toBe(200);
    expect(r1.body.total).toBe(2);

    const r2 = await request(buildApp()).get("/api/vc/admin/ai-logs?functionKey=smart_triage&status=error");
    expect(r2.status).toBe(200);
    expect(r2.body.total).toBe(1);
    expect(r2.body.rows[0].status).toBe("error");
  });

  it("rejects invalid query params with 400 INVALID_QUERY", async () => {
    TEST_USER_ORG = ORG_A;
    const r = await request(buildApp()).get("/api/vc/admin/ai-logs?status=not_a_real_status");
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("INVALID_QUERY");
  });
});
