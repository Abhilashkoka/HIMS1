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

/**
 * Token-scoped invoice download. Redirects to the stored `pdf_url`
 * when present; otherwise renders a printable HTML invoice page so the
 * HR contact always has an accessible artefact from the email link.
 * `?format=html` forces the HTML page even when a PDF exists.
 */
router.get("/public/vc/hr/:companyToken/invoices/:id", async (req, res) => {
  const plan = await resolveHrPortalPlan(req, res);
  if (!plan) return;
  const id = Number(req.params["id"]);
  if (!Number.isFinite(id) || id <= 0) {
    res.status(400).json({ code: "INVALID_ID" });
    return;
  }
  const [row] = await db
    .select()
    .from(vcCorporateInvoicesTable)
    .where(
      and(
        eq(vcCorporateInvoicesTable.id, id),
        eq(vcCorporateInvoicesTable.corporatePlanId, plan.id),
      ),
    )
    .limit(1);
  if (!row) {
    res.status(404).json({ code: "INVOICE_NOT_FOUND" });
    return;
  }
  if (row.pdfUrl && req.query["format"] !== "html") {
    res.redirect(302, row.pdfUrl);
    return;
  }
  res
    .status(200)
    .type("html")
    .send(renderInvoiceHtml(plan.corporateName, plan.contractCode, row));
});

function escapeHtml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface InvoiceRow {
  invoiceNo: string;
  billingMonth: string;
  status: string;
  baseFee: string;
  usageFee: string;
  taxAmount: string;
  totalAmount: string;
  currency: string;
  lineItems: unknown;
}

function renderInvoiceHtml(
  corporateName: string,
  contractCode: string,
  inv: InvoiceRow,
): string {
  const items = Array.isArray(inv.lineItems)
    ? (inv.lineItems as Array<{ name?: string; employeeCode?: string; visits?: number; amount?: number }>)
    : [];
  const rows = items
    .map(
      (li) =>
        `<tr><td>${escapeHtml(li.name ?? "")}</td>` +
        `<td>${escapeHtml(li.employeeCode ?? "")}</td>` +
        `<td style="text-align:right">${Number(li.visits ?? 0)}</td>` +
        `<td style="text-align:right">${Number(li.amount ?? 0).toFixed(2)}</td></tr>`,
    )
    .join("");
  const billing = String(inv.billingMonth).slice(0, 7);
  return (
    `<!doctype html><html><head><meta charset="utf-8"/>` +
    `<title>Invoice ${escapeHtml(inv.invoiceNo)}</title>` +
    `<style>body{font-family:system-ui,sans-serif;padding:32px;color:#0f172a}` +
    `table{border-collapse:collapse;width:100%;margin-top:16px}` +
    `th,td{border:1px solid #e2e8f0;padding:8px;text-align:left;font-size:14px}` +
    `th{background:#f1f5f9}.totals td{font-weight:600}` +
    `.print{margin-top:24px}@media print{.print{display:none}}` +
    `</style></head><body>` +
    `<h1 style="margin:0">Invoice ${escapeHtml(inv.invoiceNo)}</h1>` +
    `<p style="color:#475569">${escapeHtml(corporateName)} · contract ` +
    `<code>${escapeHtml(contractCode)}</code></p>` +
    `<p>Billing month: <strong>${escapeHtml(billing)}</strong> · ` +
    `Status: <strong>${escapeHtml(inv.status)}</strong></p>` +
    `<table><thead><tr><th>Employee</th><th>Code</th>` +
    `<th style="text-align:right">Visits</th>` +
    `<th style="text-align:right">Amount</th></tr></thead>` +
    `<tbody>${rows || `<tr><td colspan="4" style="text-align:center;color:#64748b">No usage line items</td></tr>`}</tbody></table>` +
    `<table style="margin-top:16px;width:auto;margin-left:auto" class="totals">` +
    `<tr><td>Base fee</td><td style="text-align:right">${escapeHtml(inv.currency)} ${Number(inv.baseFee).toFixed(2)}</td></tr>` +
    `<tr><td>Usage fee</td><td style="text-align:right">${escapeHtml(inv.currency)} ${Number(inv.usageFee).toFixed(2)}</td></tr>` +
    `<tr><td>GST</td><td style="text-align:right">${escapeHtml(inv.currency)} ${Number(inv.taxAmount).toFixed(2)}</td></tr>` +
    `<tr><td>Total</td><td style="text-align:right">${escapeHtml(inv.currency)} ${Number(inv.totalAmount).toFixed(2)}</td></tr>` +
    `</table>` +
    `<button class="print" onclick="window.print()">Print / Save as PDF</button>` +
    `</body></html>`
  );
}

export default router;
