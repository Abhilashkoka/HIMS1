/**
 * Public corporate routes (Task #962).
 *
 * Three surfaces, all unauthenticated and rate-limited:
 *   - POST /api/public/vc/corporate/enroll
 *       Employee self-enrolment via `company_code`. Creates the
 *       patient + employee + active VC subscription (corporate_assigned).
 *   - GET  /api/public/vc/hr/:companyToken/summary
 *       HR portal dashboard data — KPIs, monthly trend, zero-usage list.
 *   - GET  /api/public/vc/hr/:companyToken/employees
 *       Roster as JSON.
 *   - POST /api/public/vc/hr/:companyToken/employees
 *       HR adds an employee directly from the portal.
 *   - GET  /api/public/vc/hr/:companyToken/invoices
 *       Past invoice list.
 *
 * Security:
 *   - Mounted under the existing `portalIpLimiter` + `portalTokenLimiter`
 *     stack in `vc-public.ts`.
 *   - HR portal endpoints validate the token against
 *     `vc_corporate_plans.hr_portal_token` and bind the response to
 *     that plan only — no path-traversal or IDOR risk.
 *   - The portal never returns PHI for individual employees beyond
 *     the HR-shared identifiers (employee_code, name, email,
 *     department) which the corporate already supplies in HRIS.
 */
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import {
  enrollCorporateEmployee,
  getCorporatePlanByToken,
  getHrPortalSummary,
} from "../../services/vc/corporate";
import { db, vcCorporateEmployeesTable, vcCorporateInvoicesTable } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { ensureVcTables } from "../../services/vc/bootstrap";

const router = Router();

const enrollBody = z.object({
  companyCode: z.string().min(3).max(40),
  employeeCode: z.string().min(1).max(50),
  fullName: z.string().min(1).max(200),
  email: z.string().email().max(200),
  phone: z.string().max(30).optional(),
  department: z.string().max(100).optional(),
  designation: z.string().max(100).optional(),
});

router.post("/public/vc/corporate/enroll", async (req: Request, res: Response) => {
  await ensureVcTables();
  const parsed = enrollBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
    return;
  }
  try {
    const result = await enrollCorporateEmployee(parsed.data);
    res.status(201).json({
      ok: true,
      patientId: result.patientId,
      subscriptionId: result.subscriptionId,
      corporateName: result.corporateName,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "INVALID_COMPANY_CODE" || msg === "PLAN_INACTIVE") {
      res.status(404).json({ code: msg });
      return;
    }
    if (msg === "SEAT_CAP_REACHED") {
      res.status(409).json({ code: msg });
      return;
    }
    // eslint-disable-next-line no-console
    console.error("[corporate-public enroll]", e);
    res.status(400).json({ code: "ENROLL_FAILED", message: msg });
  }
});

/** Token-format guard mirroring `vc-public-token`. Keeps junk traffic out of the DB. */
function isWellFormedToken(token: string): boolean {
  return typeof token === "string" && token.length > 8 && token.length <= 80 && /^[A-Za-z0-9_-]+$/.test(token);
}

/**
 * Resolve + authorise an HR portal request. Returns the plan row or
 * sends a 4xx and returns null. Centralised here so every HR endpoint
 * has identical token validation semantics.
 */
async function resolveHrPortalPlan(req: Request, res: Response) {
  await ensureVcTables();
  const token = String(req.params["companyToken"] ?? "");
  if (!isWellFormedToken(token)) {
    res.status(404).json({ error: "INVALID_HR_TOKEN" });
    return null;
  }
  const plan = await getCorporatePlanByToken(token);
  if (!plan) {
    res.status(404).json({ error: "INVALID_HR_TOKEN" });
    return null;
  }
  if (plan.status !== "active") {
    res.status(410).json({ error: "PLAN_INACTIVE", status: plan.status });
    return null;
  }
  return plan;
}

router.get("/public/vc/hr/:companyToken/summary", async (req, res) => {
  const plan = await resolveHrPortalPlan(req, res);
  if (!plan) return;
  const summary = await getHrPortalSummary(plan.id);
  if (!summary) {
    res.status(404).json({ error: "PLAN_NOT_FOUND" });
    return;
  }
  res.json({ ...summary, companyCode: plan.companyCode });
});

router.get("/public/vc/hr/:companyToken/employees", async (req, res) => {
  const plan = await resolveHrPortalPlan(req, res);
  if (!plan) return;
  const rows = await db
    .select()
    .from(vcCorporateEmployeesTable)
    .where(eq(vcCorporateEmployeesTable.corporatePlanId, plan.id))
    .orderBy(desc(vcCorporateEmployeesTable.id))
    .limit(500);
  res.json({ rows });
});

router.post("/public/vc/hr/:companyToken/employees", async (req, res) => {
  const plan = await resolveHrPortalPlan(req, res);
  if (!plan) return;
  if (!plan.companyCode) {
    res.status(409).json({ error: "PLAN_HAS_NO_COMPANY_CODE" });
    return;
  }
  const parsed = enrollBody.omit({ companyCode: true }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
    return;
  }
  try {
    const result = await enrollCorporateEmployee({
      ...parsed.data,
      companyCode: plan.companyCode,
    });
    res.status(201).json({
      ok: true,
      employeeId: result.employeeId,
      patientId: result.patientId,
      subscriptionId: result.subscriptionId,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "SEAT_CAP_REACHED") {
      res.status(409).json({ code: msg });
      return;
    }
    res.status(400).json({ code: "ENROLL_FAILED", message: msg });
  }
});

router.patch("/public/vc/hr/:companyToken/employees/:id", async (req, res) => {
  const plan = await resolveHrPortalPlan(req, res);
  if (!plan) return;
  const id = Number(req.params["id"]);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ code: "INVALID_ID" });
    return;
  }
  const body = z
    .object({
      status: z.enum(["active", "inactive", "terminated"]).optional(),
      department: z.string().max(100).nullable().optional(),
      designation: z.string().max(100).nullable().optional(),
    })
    .safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ code: "INVALID_BODY" });
    return;
  }
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (body.data.status !== undefined) {
    set.status = body.data.status;
    if (body.data.status !== "active") set.deactivatedAt = new Date();
  }
  if (body.data.department !== undefined) set.department = body.data.department;
  if (body.data.designation !== undefined) set.designation = body.data.designation;
  const [row] = await db
    .update(vcCorporateEmployeesTable)
    .set(set)
    .where(
      and(
        eq(vcCorporateEmployeesTable.id, id),
        eq(vcCorporateEmployeesTable.corporatePlanId, plan.id),
      ),
    )
    .returning();
  if (!row) {
    res.status(404).json({ code: "EMPLOYEE_NOT_FOUND" });
    return;
  }
  res.json(row);
});

router.get("/public/vc/hr/:companyToken/invoices", async (req, res) => {
  const plan = await resolveHrPortalPlan(req, res);
  if (!plan) return;
  const rows = await db
    .select()
    .from(vcCorporateInvoicesTable)
    .where(eq(vcCorporateInvoicesTable.corporatePlanId, plan.id))
    .orderBy(desc(vcCorporateInvoicesTable.billingMonth))
    .limit(60);
  res.json({ rows });
});

export default router;
