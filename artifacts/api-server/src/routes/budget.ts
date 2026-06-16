import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { eq, and, sql, desc } from "drizzle-orm";
import {
  budgetAllocationsTable,
  budgetUtilizationTable,
  budgetRevisionRequestsTable,
  departmentsTable,
  authBranchesTable,
  BUDGET_HEADS,
} from "@workspace/db";
import { paramId } from "../lib/query";
import { resolveRequestBranchScope, branchScopeWhere, branchScopeSql, isBranchAllowed, type BranchScope } from "../lib/branch-scope";
import type { SQL } from "drizzle-orm";

function effectiveBranchClause(scope: BranchScope, userBranch: number | null): SQL {
  if (userBranch != null) {
    if (!isBranchAllowed(scope, userBranch)) return sql`FALSE`;
    return sql`ba.branch_id = ${userBranch}`;
  }
  return branchScopeSql(scope, "ba.branch_id") ?? sql`TRUE`;
}

function parseBranchIdParam(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const n = parseInt(String(raw));
  return Number.isFinite(n) ? n : null;
}

const router = Router();
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

function getCurrentFinancialYear(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  if (month >= 4) return `${year}-${(year + 1).toString().slice(2)}`;
  return `${year - 1}-${year.toString().slice(2)}`;
}

router.get("/budget/allocations", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { branchId, financialYear } = req.query;
    const fy = (financialYear as string) || getCurrentFinancialYear();
    const scope = resolveRequestBranchScope(req);
    const conds: any[] = [eq(budgetAllocationsTable.financialYear, fy)];
    if (branchId) {
      const bId = parseInt(branchId as string);
      if (!isBranchAllowed(scope, bId)) return res.json([]);
      conds.push(eq(budgetAllocationsTable.branchId, bId));
    } else {
      const w = branchScopeWhere(budgetAllocationsTable.branchId, scope);
      if (w) conds.push(w);
    }

    const rows = await db.select({
      allocation: budgetAllocationsTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
    }).from(budgetAllocationsTable)
      .leftJoin(departmentsTable, eq(budgetAllocationsTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(budgetAllocationsTable.branchId, authBranchesTable.id))
      .where(and(...conds))
      .orderBy(departmentsTable.name);

    return res.json(rows.map(r => ({ ...r.allocation, departmentName: r.departmentName, branchName: r.branchName })));
  } catch (err) { return dbError(res, err); }
});

router.post("/budget/allocations", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const body = z.object({
    branchId: z.number().optional().nullable(),
    departmentId: z.number(),
    financialYear: z.string(),
    budgetHead: z.string(),
    allocatedAmount: z.string(),
    approvedBy: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  const scope = resolveRequestBranchScope(req);
  if (body.data.branchId != null && !isBranchAllowed(scope, body.data.branchId)) { res.status(403).json({ error: "Branch not allowed" }); return; }
  try {
    const [row] = await db.insert(budgetAllocationsTable).values(body.data).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.post("/budget/allocations/bulk", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const body = z.object({
    allocations: z.array(z.object({
      id: z.number().optional(),
      branchId: z.number().optional().nullable(),
      departmentId: z.number(),
      financialYear: z.string(),
      budgetHead: z.string(),
      allocatedAmount: z.string(),
      approvedBy: z.string().optional(),
    })),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  const scope = resolveRequestBranchScope(req);
  for (const alloc of body.data.allocations) {
    if (alloc.branchId != null && !isBranchAllowed(scope, alloc.branchId)) {
      return res.status(403).json({ error: `Branch ${alloc.branchId} not allowed` });
    }
    if (alloc.id) {
      const [existingRow] = await db.select({ branchId: budgetAllocationsTable.branchId }).from(budgetAllocationsTable).where(eq(budgetAllocationsTable.id, alloc.id));
      if (existingRow && !isBranchAllowed(scope, existingRow.branchId)) {
        return res.status(403).json({ error: `Allocation ${alloc.id} is in another branch` });
      }
    }
  }
  try {
    const results = [];
    for (const alloc of body.data.allocations) {
      if (alloc.id) {
        const [row] = await db.update(budgetAllocationsTable)
          .set({ allocatedAmount: alloc.allocatedAmount, approvedBy: alloc.approvedBy, updatedAt: new Date() })
          .where(eq(budgetAllocationsTable.id, alloc.id)).returning();
        if (row) results.push(row);
      } else {
        const existing = await db.select().from(budgetAllocationsTable).where(and(
          eq(budgetAllocationsTable.departmentId, alloc.departmentId),
          eq(budgetAllocationsTable.financialYear, alloc.financialYear),
          eq(budgetAllocationsTable.budgetHead, alloc.budgetHead),
          alloc.branchId ? eq(budgetAllocationsTable.branchId, alloc.branchId) : sql`${budgetAllocationsTable.branchId} IS NULL`,
        ));
        if (existing.length > 0) {
          const [row] = await db.update(budgetAllocationsTable)
            .set({ allocatedAmount: alloc.allocatedAmount, approvedBy: alloc.approvedBy, updatedAt: new Date() })
            .where(eq(budgetAllocationsTable.id, existing[0].id)).returning();
          if (row) results.push(row);
        } else {
          const [row] = await db.insert(budgetAllocationsTable).values(alloc).returning();
          results.push(row);
        }
      }
    }
    return res.json(results);
  } catch (err) { return dbError(res, err); }
});

router.patch("/budget/allocations/:id", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    allocatedAmount: z.string().optional(),
    revisedAmount: z.string().optional().nullable(),
    approvedBy: z.string().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [row] = await db.update(budgetAllocationsTable)
      .set({ ...body.data, updatedAt: new Date() })
      .where(eq(budgetAllocationsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.get("/budget/utilization-summary", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { branchId, financialYear } = req.query;
    const fy = (financialYear as string) || getCurrentFinancialYear();

    const rows = await db.execute(sql`
      SELECT 
        ba.id as allocation_id,
        ba.department_id,
        d.name as department_name,
        ba.budget_head,
        ba.allocated_amount::numeric,
        COALESCE(ba.revised_amount, ba.allocated_amount)::numeric as effective_amount,
        COALESCE(SUM(bu.amount), 0)::numeric as utilized_amount,
        (COALESCE(ba.revised_amount, ba.allocated_amount)::numeric - COALESCE(SUM(bu.amount), 0)::numeric) as remaining_amount,
        CASE 
          WHEN COALESCE(ba.revised_amount, ba.allocated_amount)::numeric > 0 
          THEN ROUND((COALESCE(SUM(bu.amount), 0)::numeric / COALESCE(ba.revised_amount, ba.allocated_amount)::numeric) * 100, 2)
          ELSE 0 
        END as utilization_pct
      FROM budget_allocations ba
      LEFT JOIN budget_utilization bu ON bu.allocation_id = ba.id
      LEFT JOIN departments d ON d.id = ba.department_id
      WHERE ba.financial_year = ${fy}
        AND ba.is_active = true
        ${branchId ? sql`AND ba.branch_id = ${parseInt(branchId as string)}` : sql``}
      GROUP BY ba.id, ba.department_id, d.name, ba.budget_head, ba.allocated_amount, ba.revised_amount
      ORDER BY d.name, ba.budget_head
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/budget/gate-check", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { departmentId, budgetHead, branchId, financialYear } = req.query;
    if (!departmentId) { res.status(400).json({ error: "departmentId is required" }); return; }

    const fy = (financialYear as string) || getCurrentFinancialYear();
    const deptId = parseInt(departmentId as string);

    const headConds = budgetHead
      ? sql`AND ba.budget_head = ${budgetHead as string}`
      : sql``;
    const branchConds = sql`AND ${effectiveBranchClause(resolveRequestBranchScope(req), parseBranchIdParam(req.query.branchId))}`;

    const rows = await db.execute(sql`
      SELECT 
        ba.id as allocation_id,
        ba.budget_head,
        ba.allocated_amount::numeric,
        COALESCE(ba.revised_amount, ba.allocated_amount)::numeric as effective_amount,
        COALESCE(SUM(bu.amount), 0)::numeric as utilized_amount,
        CASE 
          WHEN COALESCE(ba.revised_amount, ba.allocated_amount)::numeric > 0 
          THEN ROUND((COALESCE(SUM(bu.amount), 0)::numeric / COALESCE(ba.revised_amount, ba.allocated_amount)::numeric) * 100, 2)
          ELSE 0 
        END as utilization_pct
      FROM budget_allocations ba
      LEFT JOIN budget_utilization bu ON bu.allocation_id = ba.id
      WHERE ba.department_id = ${deptId}
        AND ba.financial_year = ${fy}
        AND ba.is_active = true
        ${headConds}
        ${branchConds}
      GROUP BY ba.id, ba.budget_head, ba.allocated_amount, ba.revised_amount
    `);

    const results = (rows.rows as any[]).map(r => ({
      ...r,
      status: parseFloat(r.utilization_pct) > 100 ? "blocked" : parseFloat(r.utilization_pct) > 90 ? "warning" : "ok",
    }));

    const overallBlocked = results.some(r => r.status === "blocked");
    const overallWarning = results.some(r => r.status === "warning");

    res.json({
      budgetHeads: results,
      overallStatus: overallBlocked ? "blocked" : overallWarning ? "warning" : "ok",
      message: overallBlocked ? "Budget exceeded (>100%). Requires org_admin override." : overallWarning ? "Budget utilization >90%. Proceed with caution." : "Within budget.",
    });
  } catch (err) { dbError(res, err); }
});

router.get("/budget/revision-requests", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { status, financialYear } = req.query;
    const fy = (financialYear as string) || getCurrentFinancialYear();

    const rows = await db.execute(sql`
      SELECT 
        brr.*,
        ba.budget_head,
        ba.financial_year,
        ba.department_id,
        d.name as department_name,
        b.name as branch_name
      FROM budget_revision_requests brr
      JOIN budget_allocations ba ON ba.id = brr.allocation_id
      LEFT JOIN departments d ON d.id = ba.department_id
      LEFT JOIN auth_branches b ON b.id = ba.branch_id
      WHERE ba.financial_year = ${fy}
        ${status && status !== "all" ? sql`AND brr.status = ${status as string}` : sql``}
      ORDER BY brr.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/budget/revision-requests", requireAuth, requireRbac("finance",null,null,"create"), async (req, res) => {
  const body = z.object({
    allocationId: z.number(),
    requestedBy: z.string(),
    currentAmount: z.string(),
    requestedAmount: z.string(),
    justification: z.string().min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [row] = await db.insert(budgetRevisionRequestsTable).values(body.data).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/budget/revision-requests/:id/approve", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    approvedBy: z.string(),
    remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [request] = await db.select().from(budgetRevisionRequestsTable).where(eq(budgetRevisionRequestsTable.id, id));
    if (!request) { res.status(404).json({ error: "Not found" }); return; }
    if (request.status !== "pending") { res.status(400).json({ error: "Request is not pending" }); return; }

    const [updated] = await db.update(budgetRevisionRequestsTable).set({
      status: "approved",
      approvedBy: body.data.approvedBy,
      approvedAt: new Date(),
      remarks: body.data.remarks,
    }).where(eq(budgetRevisionRequestsTable.id, id)).returning();

    await db.update(budgetAllocationsTable).set({
      revisedAmount: request.requestedAmount,
      updatedAt: new Date(),
    }).where(eq(budgetAllocationsTable.id, request.allocationId));

    res.json(updated);
  } catch (err) { dbError(res, err); }
});

router.patch("/budget/revision-requests/:id/reject", requireAuth, requireRbac("finance",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    approvedBy: z.string(),
    remarks: z.string(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [updated] = await db.update(budgetRevisionRequestsTable).set({
      status: "rejected",
      approvedBy: body.data.approvedBy,
      approvedAt: new Date(),
      remarks: body.data.remarks,
    }).where(eq(budgetRevisionRequestsTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json(updated);
  } catch (err) { dbError(res, err); }
});

router.get("/budget/dashboard", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { branchId, financialYear } = req.query;
    const fy = (financialYear as string) || getCurrentFinancialYear();
    const branchConds = sql`AND ${effectiveBranchClause(resolveRequestBranchScope(req), parseBranchIdParam(branchId))}`;

    const gaugeData = await db.execute(sql`
      SELECT 
        ba.department_id,
        d.name as department_name,
        SUM(COALESCE(ba.revised_amount, ba.allocated_amount)::numeric) as total_budget,
        COALESCE(SUM(bu_sum.utilized), 0)::numeric as total_utilized,
        CASE 
          WHEN SUM(COALESCE(ba.revised_amount, ba.allocated_amount)::numeric) > 0 
          THEN ROUND(COALESCE(SUM(bu_sum.utilized), 0)::numeric / SUM(COALESCE(ba.revised_amount, ba.allocated_amount)::numeric) * 100, 2)
          ELSE 0 
        END as utilization_pct
      FROM budget_allocations ba
      LEFT JOIN departments d ON d.id = ba.department_id
      LEFT JOIN (
        SELECT allocation_id, SUM(amount) as utilized
        FROM budget_utilization
        GROUP BY allocation_id
      ) bu_sum ON bu_sum.allocation_id = ba.id
      WHERE ba.financial_year = ${fy} AND ba.is_active = true ${branchConds}
      GROUP BY ba.department_id, d.name
      ORDER BY d.name
    `);

    const monthlyTrend = await db.execute(sql`
      SELECT 
        EXTRACT(MONTH FROM bu.created_at)::int as month,
        EXTRACT(YEAR FROM bu.created_at)::int as year,
        SUM(bu.amount)::numeric as total_spend
      FROM budget_utilization bu
      JOIN budget_allocations ba ON ba.id = bu.allocation_id
      WHERE ba.financial_year = ${fy} AND ba.is_active = true ${branchConds}
      GROUP BY EXTRACT(MONTH FROM bu.created_at), EXTRACT(YEAR FROM bu.created_at)
      ORDER BY year, month
    `);

    const topItems = await db.execute(sql`
      SELECT 
        bu.description,
        bu.reference_type,
        bu.amount::numeric,
        bu.created_at
      FROM budget_utilization bu
      JOIN budget_allocations ba ON ba.id = bu.allocation_id
      WHERE ba.financial_year = ${fy} AND ba.is_active = true ${branchConds}
      ORDER BY bu.amount DESC
      LIMIT 5
    `);

    res.json({
      gaugeData: gaugeData.rows,
      monthlyTrend: monthlyTrend.rows,
      topItems: topItems.rows,
      financialYear: fy,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/budget/reports/budget-vs-actual", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { branchId, financialYear } = req.query;
    const fy = (financialYear as string) || getCurrentFinancialYear();
    const branchConds = sql`AND ${effectiveBranchClause(resolveRequestBranchScope(req), parseBranchIdParam(branchId))}`;

    const rows = await db.execute(sql`
      SELECT 
        d.name as department_name,
        ba.budget_head,
        ba.allocated_amount::numeric,
        COALESCE(ba.revised_amount, ba.allocated_amount)::numeric as effective_amount,
        COALESCE(SUM(bu.amount), 0)::numeric as actual_amount,
        (COALESCE(ba.revised_amount, ba.allocated_amount)::numeric - COALESCE(SUM(bu.amount), 0)::numeric) as variance,
        CASE 
          WHEN COALESCE(ba.revised_amount, ba.allocated_amount)::numeric > 0 
          THEN ROUND(COALESCE(SUM(bu.amount), 0)::numeric / COALESCE(ba.revised_amount, ba.allocated_amount)::numeric * 100, 2)
          ELSE 0 
        END as utilization_pct
      FROM budget_allocations ba
      LEFT JOIN departments d ON d.id = ba.department_id
      LEFT JOIN budget_utilization bu ON bu.allocation_id = ba.id
      WHERE ba.financial_year = ${fy} AND ba.is_active = true ${branchConds}
      GROUP BY d.name, ba.budget_head, ba.allocated_amount, ba.revised_amount
      ORDER BY d.name, ba.budget_head
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/budget/reports/over-budget", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { branchId, financialYear } = req.query;
    const fy = (financialYear as string) || getCurrentFinancialYear();
    const branchConds = sql`AND ${effectiveBranchClause(resolveRequestBranchScope(req), parseBranchIdParam(branchId))}`;

    const rows = await db.execute(sql`
      SELECT 
        d.name as department_name,
        ba.budget_head,
        COALESCE(ba.revised_amount, ba.allocated_amount)::numeric as effective_amount,
        COALESCE(SUM(bu.amount), 0)::numeric as actual_amount,
        (COALESCE(SUM(bu.amount), 0)::numeric - COALESCE(ba.revised_amount, ba.allocated_amount)::numeric) as over_amount,
        ROUND(COALESCE(SUM(bu.amount), 0)::numeric / COALESCE(ba.revised_amount, ba.allocated_amount)::numeric * 100, 2) as utilization_pct
      FROM budget_allocations ba
      LEFT JOIN departments d ON d.id = ba.department_id
      LEFT JOIN budget_utilization bu ON bu.allocation_id = ba.id
      WHERE ba.financial_year = ${fy} AND ba.is_active = true ${branchConds}
      GROUP BY d.name, ba.budget_head, ba.allocated_amount, ba.revised_amount
      HAVING COALESCE(SUM(bu.amount), 0)::numeric > COALESCE(ba.revised_amount, ba.allocated_amount)::numeric
      ORDER BY (COALESCE(SUM(bu.amount), 0)::numeric - COALESCE(ba.revised_amount, ba.allocated_amount)::numeric) DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/budget/reports/revision-history", requireAuth, requireRbac("finance",null,null,"view"), async (req, res) => {
  try {
    const { financialYear } = req.query;
    const fy = (financialYear as string) || getCurrentFinancialYear();

    const rows = await db.execute(sql`
      SELECT 
        brr.*,
        ba.budget_head,
        d.name as department_name,
        b.name as branch_name
      FROM budget_revision_requests brr
      JOIN budget_allocations ba ON ba.id = brr.allocation_id
      LEFT JOIN departments d ON d.id = ba.department_id
      LEFT JOIN auth_branches b ON b.id = ba.branch_id
      WHERE ba.financial_year = ${fy}
      ORDER BY brr.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/budget/financial-years", requireAuth, requireRbac("finance",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT DISTINCT financial_year FROM budget_allocations ORDER BY financial_year DESC
    `);
    const currentFY = getCurrentFinancialYear();
    const years = (rows.rows as any[]).map(r => r.financial_year);
    if (!years.includes(currentFY)) years.unshift(currentFY);
    res.json(years);
  } catch (err) { dbError(res, err); }
});

router.get("/budget/heads", requireAuth, requireRbac("finance",null,null,"view"), async (_req, res) => {
  res.json(BUDGET_HEADS);
});

export default router;
