// SCOPE: branch-scoped — most HR tables carry a `branch_id` and reads filter
// by the caller's allowed branch scope; writes stamp the caller's branch via
// `requireUserBranchId`. Org/super admins bypass the filter (scope === null).
//
// EXCEPTION (product decision, task #115): The HR *configuration masters*
// `hr_designations`, `hr_leave_types` and `hr_shifts` are treated as
// **org-wide shared catalogs**. These are typically defined once at the org
// level (e.g. "Annual Leave", "Night Shift", "Senior Consultant") and reused
// across every branch — forcing each branch to redefine them would be
// duplicative and error-prone. Their `branch_id` column is nullable: a NULL
// value means "shared across all branches", and a concrete value means the
// row was created by a single-branch user and is owned by that branch (only
// visible to that branch and to org/super admins — not to other branches).
// Reads use `branchScopeWhereNullable` so callers see both shared (NULL)
// rows and rows owned by branches in their scope. By default writes pin to
// the caller's branch, but org_admin / super_admin may publish a truly
// org-wide (NULL) row by sending `scope: "org"` in the create body — see
// `requireSharedCatalogBranchId` (task #121). Branch-scoped users that send
// `scope: "org"` are rejected with 403, preserving per-branch isolation.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, resolveScopeWithQuery, branchScopeWhere, branchScopeWhereNullable, requireUserBranchId, requireSharedCatalogBranchId, assertHrConfigInScope } from "../lib/branch-scope";
import { qStr, qInt, paramId, InvalidQueryParamError } from "../lib/query";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { eq, desc, and, gte, lte, sql, ilike, or } from "drizzle-orm";
import {
  hrEmployeesTable, hrDesignationsTable, hrRolesTable,
  hrShiftsTable, hrAttendanceTable,
  hrBiometricDevicesTable, hrBiometricLogsTable,
  hrLeaveTypesTable, hrLeavesTable,
  hrDutyRosterTable,
  hrPayrollTable, hrPayslipsTable,
  hrRecruitmentTable, hrApplicantsTable,
  hrTrainingProgramsTable, hrCertificationsTable, hrTrainingAssignmentsTable,
  hrComplianceRecordsTable,
  hrSeparationsTable, hrClearanceItemsTable, hrFnfSettlementsTable,
  hrAppraisalCyclesTable, hrKrasTable, hrAppraisalsTable,
  departmentsTable,
  authBranchesTable,
} from "@workspace/db";
import type { AnyColumn } from "drizzle-orm";

const router = Router();
const validId = (v: unknown) => paramId(v);
const dbError = (res: any, err: any) => {
  // Surface query-validation errors (e.g. ?cycleId=1&cycleId=2) as a proper
  // 400 instead of swallowing them as a generic "Database error" 500. Several
  // handlers below call qInt/qStr inside their try block, so we have to
  // recognise the typed error here as well as in the global error handler.
  if (err instanceof InvalidQueryParamError) { res.status(400).json({ error: err.message }); return; }
  console.error(err); res.status(500).json({ error: "Database error" });
};
const emptyToNull = (v: string | undefined | null) => (v === "" || v === undefined) ? null : v;
const optDate = z.string().optional().transform(v => emptyToNull(v));
const optStr = z.string().optional().transform(v => emptyToNull(v));
const stripNulls = (obj: Record<string, any>) => Object.fromEntries(Object.entries(obj).filter(([_, v]) => v !== null && v !== undefined));

// ─── HR Dashboard Stats ───
router.get("/hr/stats", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sEmp = branchScopeWhere(hrEmployeesTable.branchId, scope);
    const sLv = branchScopeWhere(hrLeavesTable.branchId, scope);
    const sRec = branchScopeWhere(hrRecruitmentTable.branchId, scope);
    const sCmp = branchScopeWhere(hrComplianceRecordsTable.branchId, scope);
    const sAtt = branchScopeWhere(hrAttendanceTable.branchId, scope);
    const [empCount] = await db.select({ count: sql<number>`count(*)::int` }).from(hrEmployeesTable).where(and(eq(hrEmployeesTable.status, "active"), sEmp));
    const [leaveCount] = await db.select({ count: sql<number>`count(*)::int` }).from(hrLeavesTable).where(and(eq(hrLeavesTable.status, "pending"), sLv));
    const [openJobs] = await db.select({ count: sql<number>`count(*)::int` }).from(hrRecruitmentTable).where(and(eq(hrRecruitmentTable.status, "open"), sRec));
    const [compPending] = await db.select({ count: sql<number>`count(*)::int` }).from(hrComplianceRecordsTable).where(and(eq(hrComplianceRecordsTable.status, "pending"), sCmp));
    const [todayAttendance] = await db.select({ count: sql<number>`count(*)::int` }).from(hrAttendanceTable).where(and(eq(hrAttendanceTable.date, sql`CURRENT_DATE`), sAtt));
    res.json({
      totalEmployees: empCount.count,
      pendingLeaves: leaveCount.count,
      openPositions: openJobs.count,
      pendingCompliance: compPending.count,
      todayAttendance: todayAttendance.count,
    });
  } catch (err) { dbError(res, err); }
});

// ─── HR Analytics ───
router.get("/hr/analytics", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sEmp = branchScopeWhere(hrEmployeesTable.branchId, scope);
    const sLv = branchScopeWhere(hrLeavesTable.branchId, scope);
    const sPay = branchScopeWhere(hrPayrollTable.branchId, scope);
    const sCmp = branchScopeWhere(hrComplianceRecordsTable.branchId, scope);
    const sSep = branchScopeWhere(hrSeparationsTable.branchId, scope);
    const sTr = branchScopeWhere(hrTrainingProgramsTable.branchId, scope);
    const sRec = branchScopeWhere(hrRecruitmentTable.branchId, scope);
    const sApp = branchScopeWhere(hrApplicantsTable.branchId, scope);
    const [totalActive] = await db.select({ count: sql<number>`count(*)::int` }).from(hrEmployeesTable).where(and(eq(hrEmployeesTable.status, "active"), sEmp));
    const [totalInactive] = await db.select({ count: sql<number>`count(*)::int` }).from(hrEmployeesTable).where(and(eq(hrEmployeesTable.status, "inactive"), sEmp));

    const deptBreakdown = await db.select({
      department: sql<string>`COALESCE(${departmentsTable.name}, 'Unassigned')`,
      count: sql<number>`count(*)::int`,
    }).from(hrEmployeesTable)
      .leftJoin(departmentsTable, eq(hrEmployeesTable.departmentId, departmentsTable.id))
      .where(and(eq(hrEmployeesTable.status, "active"), sEmp))
      .groupBy(departmentsTable.name);

    const typeBreakdown = await db.select({
      type: hrEmployeesTable.employmentType,
      count: sql<number>`count(*)::int`,
    }).from(hrEmployeesTable)
      .where(and(eq(hrEmployeesTable.status, "active"), sEmp))
      .groupBy(hrEmployeesTable.employmentType);

    const genderBreakdown = await db.select({
      gender: sql<string>`COALESCE(gender, 'Not Specified')`,
      count: sql<number>`count(*)::int`,
    }).from(hrEmployeesTable)
      .where(and(eq(hrEmployeesTable.status, "active"), sEmp))
      .groupBy(sql`gender`);

    const monthlyJoining = await db.select({
      month: sql<string>`TO_CHAR(date_of_joining, 'YYYY-MM')`,
      count: sql<number>`count(*)::int`,
    }).from(hrEmployeesTable)
      .where(and(gte(hrEmployeesTable.dateOfJoining, sql`CURRENT_DATE - INTERVAL '12 months'`), sEmp))
      .groupBy(sql`TO_CHAR(date_of_joining, 'YYYY-MM')`)
      .orderBy(sql`TO_CHAR(date_of_joining, 'YYYY-MM')`);

    const monthlyAttrition = await db.select({
      month: sql<string>`TO_CHAR(date_of_leaving, 'YYYY-MM')`,
      count: sql<number>`count(*)::int`,
    }).from(hrEmployeesTable)
      .where(and(
        eq(hrEmployeesTable.status, "inactive"),
        gte(hrEmployeesTable.dateOfLeaving, sql`CURRENT_DATE - INTERVAL '12 months'`),
        sEmp,
      ))
      .groupBy(sql`TO_CHAR(date_of_leaving, 'YYYY-MM')`)
      .orderBy(sql`TO_CHAR(date_of_leaving, 'YYYY-MM')`);

    const attritionRate = totalActive.count > 0
      ? ((totalInactive.count / (totalActive.count + totalInactive.count)) * 100).toFixed(1)
      : "0.0";

    const avgTenure = await db.select({
      avg: sql<number>`ROUND(AVG(EXTRACT(YEAR FROM AGE(COALESCE(date_of_leaving, CURRENT_DATE), date_of_joining)))::numeric, 1)`,
    }).from(hrEmployeesTable).where(sEmp);

    const payrollSummary = await db.select({
      month: sql<string>`TO_CHAR(MAKE_DATE(year, month, 1), 'YYYY-MM')`,
      totalGross: sql<string>`COALESCE(total_gross, '0')`,
      totalNet: sql<string>`COALESCE(total_net, '0')`,
      totalDeductions: sql<string>`COALESCE(total_deductions, '0')`,
      employees: hrPayrollTable.totalEmployees,
      status: hrPayrollTable.status,
    }).from(hrPayrollTable)
      .where(sPay)
      .orderBy(desc(hrPayrollTable.year), desc(hrPayrollTable.month))
      .limit(12);

    const totalPayrollCost = await db.select({
      total: sql<string>`COALESCE(SUM(total_gross::numeric), 0)::text`,
    }).from(hrPayrollTable)
      .where(and(eq(hrPayrollTable.status, "processed"), sPay));

    const leaveStats = await db.select({
      status: hrLeavesTable.status,
      count: sql<number>`count(*)::int`,
    }).from(hrLeavesTable).where(sLv).groupBy(hrLeavesTable.status);

    const leaveByType = await db.select({
      type: hrLeaveTypesTable.name,
      count: sql<number>`count(*)::int`,
      totalDays: sql<string>`COALESCE(SUM(hr_leaves.days), 0)::text`,
    }).from(hrLeavesTable)
      .leftJoin(hrLeaveTypesTable, eq(hrLeavesTable.leaveTypeId, hrLeaveTypesTable.id))
      .where(sLv)
      .groupBy(hrLeaveTypesTable.name);

    const complianceByStatus = await db.select({
      status: hrComplianceRecordsTable.status,
      count: sql<number>`count(*)::int`,
    }).from(hrComplianceRecordsTable).where(sCmp).groupBy(hrComplianceRecordsTable.status);

    const complianceByType = await db.select({
      type: hrComplianceRecordsTable.type,
      total: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) FILTER (WHERE status = 'pending')::int`,
      completed: sql<number>`count(*) FILTER (WHERE status = 'completed')::int`,
      overdue: sql<number>`count(*) FILTER (WHERE status = 'overdue')::int`,
    }).from(hrComplianceRecordsTable).where(sCmp).groupBy(hrComplianceRecordsTable.type);

    const separationStats = await db.select({
      status: hrSeparationsTable.status,
      count: sql<number>`count(*)::int`,
    }).from(hrSeparationsTable).where(sSep).groupBy(hrSeparationsTable.status);

    const separationByType = await db.select({
      type: hrSeparationsTable.type,
      count: sql<number>`count(*)::int`,
    }).from(hrSeparationsTable).where(sSep).groupBy(hrSeparationsTable.type);

    const trainingStats = await db.select({
      total: sql<number>`count(*)::int`,
      upcoming: sql<number>`count(*) FILTER (WHERE status = 'upcoming')::int`,
      ongoing: sql<number>`count(*) FILTER (WHERE status = 'ongoing')::int`,
      completed: sql<number>`count(*) FILTER (WHERE status = 'completed')::int`,
    }).from(hrTrainingProgramsTable).where(sTr);

    const openPositions = await db.select({
      count: sql<number>`count(*)::int`,
      totalPositions: sql<number>`COALESCE(SUM(positions), 0)::int`,
    }).from(hrRecruitmentTable).where(and(eq(hrRecruitmentTable.status, "open"), sRec));

    const totalApplicants = await db.select({
      count: sql<number>`count(*)::int`,
    }).from(hrApplicantsTable).where(sApp);

    res.json({
      headcount: {
        active: totalActive.count,
        inactive: totalInactive.count,
        total: totalActive.count + totalInactive.count,
        byDepartment: deptBreakdown,
        byType: typeBreakdown,
        byGender: genderBreakdown,
      },
      attrition: {
        rate: attritionRate,
        avgTenureYears: avgTenure[0]?.avg || 0,
        monthlyJoining,
        monthlyAttrition,
        separationStats,
        separationByType,
      },
      payroll: {
        totalCost: totalPayrollCost[0]?.total || "0",
        monthlySummary: payrollSummary.reverse(),
      },
      leaves: {
        byStatus: leaveStats,
        byType: leaveByType,
      },
      compliance: {
        byStatus: complianceByStatus,
        byType: complianceByType,
      },
      training: trainingStats[0] || { total: 0, upcoming: 0, ongoing: 0, completed: 0 },
      recruitment: {
        openJobs: openPositions[0]?.count || 0,
        totalPositions: openPositions[0]?.totalPositions || 0,
        totalApplicants: totalApplicants[0]?.count || 0,
      },
    });
  } catch (err) { dbError(res, err); }
});

// ─── Designations ─── (org-wide shared master, see file header for rationale)
router.get("/hr/designations", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const rows = await db.select().from(hrDesignationsTable)
      .where(branchScopeWhereNullable(hrDesignationsTable.branchId, scope))
      .orderBy(hrDesignationsTable.category, hrDesignationsTable.level);
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/designations", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  try {
    const body = z.object({
      title: z.string().min(1), category: z.string().optional(), level: z.number().optional(),
      scope: z.enum(["org", "branch"]).optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const r = requireSharedCatalogBranchId(req, res, req.body.branchId, body.data.scope);
    if (!r.ok) return;
    const { scope: _scope, ...values } = body.data;
    const [row] = await db.insert(hrDesignationsTable).values({ ...values, branchId: r.branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// Edit / retire a designation. Branch users may only mutate branch-owned rows
// in their scope (org-wide NULL rows are read-only for them via branchScopeWhere
// excluding NULL); admins (scope === null) may mutate any row. `branchId` is
// never re-assignable. Setting isActive=false soft-deletes (retires) the row.
router.patch("/hr/designations/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    title: z.string().min(1).optional(),
    category: z.string().optional(),
    level: z.number().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  const updates = stripNulls(body.data);
  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No fields to update" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db.update(hrDesignationsTable).set(updates)
      .where(and(eq(hrDesignationsTable.id, id), branchScopeWhere(hrDesignationsTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Designation not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Shared catalog usage counts ───
// Show admins how many records (and which branches) reference a shared HR
// catalog entry (designation / leave type / shift) before they retire or
// rename it. Counts are filtered to the caller's branch scope: org/super
// admins (scope === null) see every branch; branch-scoped users only see
// usage within their own branch(es). The per-branch breakdown lets an org
// admin spot which branches would be affected by a change.
async function respondCatalogUsage(
  req: any, res: any,
  catalogTable: any, catalogBranchCol: any,
  refTable: any, refFkCol: any, refBranchCol: any,
  label: string,
) {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
  // The catalog row must be visible to the caller (shared NULL rows + own
  // branch rows), otherwise deny existence — matching the list endpoints.
  const [cat] = await db.select({ id: catalogTable.id }).from(catalogTable)
    .where(and(eq(catalogTable.id, id), branchScopeWhereNullable(catalogBranchCol, scope)));
  if (!cat) { res.status(404).json({ error: "Not found" }); return; }
  const conds: any[] = [eq(refFkCol, id)];
  const sCond = branchScopeWhere(refBranchCol, scope);
  if (sCond) conds.push(sCond);
  const rows = await db.select({
    branchId: refBranchCol,
    branchName: authBranchesTable.name,
    count: sql<number>`count(*)::int`,
  }).from(refTable)
    .leftJoin(authBranchesTable, eq(refBranchCol, authBranchesTable.id))
    .where(and(...conds))
    .groupBy(refBranchCol, authBranchesTable.name)
    .orderBy(desc(sql`count(*)`));
  const total = rows.reduce((s, r) => s + Number(r.count ?? 0), 0);
  res.json({
    label,
    total,
    byBranch: rows.map(r => ({
      branchId: r.branchId,
      branchName: r.branchName ?? "Unassigned",
      count: Number(r.count ?? 0),
    })),
  });
}

router.get("/hr/designations/:id/usage", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    await respondCatalogUsage(req, res,
      hrDesignationsTable, hrDesignationsTable.branchId,
      hrEmployeesTable, hrEmployeesTable.designationId, hrEmployeesTable.branchId,
      "employees");
  } catch (err) { dbError(res, err); }
});

router.get("/hr/leave-types/:id/usage", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    await respondCatalogUsage(req, res,
      hrLeaveTypesTable, hrLeaveTypesTable.branchId,
      hrLeavesTable, hrLeavesTable.leaveTypeId, hrLeavesTable.branchId,
      "leaves");
  } catch (err) { dbError(res, err); }
});

router.get("/hr/shifts/:id/usage", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    await respondCatalogUsage(req, res,
      hrShiftsTable, hrShiftsTable.branchId,
      hrAttendanceTable, hrAttendanceTable.shiftId, hrAttendanceTable.branchId,
      "attendance records");
  } catch (err) { dbError(res, err); }
});

// ─── Employees ───
router.get("/hr/employees", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const search = qStr(req.query.search, "search");
    const status = qStr(req.query.status, "status");
    const deptId = qInt(req.query.departmentId, "departmentId");
    const empType = qStr(req.query.employmentType, "employmentType");

    let query = db
      .select({
        employee: hrEmployeesTable,
        department: departmentsTable.name,
        designation: hrDesignationsTable.title,
      })
      .from(hrEmployeesTable)
      .leftJoin(departmentsTable, eq(hrEmployeesTable.departmentId, departmentsTable.id))
      .leftJoin(hrDesignationsTable, eq(hrEmployeesTable.designationId, hrDesignationsTable.id))
      .orderBy(desc(hrEmployeesTable.createdAt))
      .$dynamic();

    const conditions: any[] = [];
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sCond = branchScopeWhere(hrEmployeesTable.branchId, scope);
    if (sCond) conditions.push(sCond);
    if (status) conditions.push(eq(hrEmployeesTable.status, status));
    if (deptId) conditions.push(eq(hrEmployeesTable.departmentId, deptId));
    if (empType) conditions.push(eq(hrEmployeesTable.employmentType, empType));
    if (search) conditions.push(or(
      ilike(hrEmployeesTable.firstName, `%${search}%`),
      ilike(hrEmployeesTable.lastName, `%${search}%`),
      ilike(hrEmployeesTable.employeeCode, `%${search}%`)
    ));
    if (conditions.length > 0) query = query.where(and(...conditions));

    const rows = await query;
    res.json(rows.map((r) => ({ ...r.employee, departmentName: r.department, designationTitle: r.designation })));
  } catch (err) { dbError(res, err); }
});

router.get("/hr/employees/:id", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db
      .select({
        employee: hrEmployeesTable,
        department: departmentsTable.name,
        designation: hrDesignationsTable.title,
      })
      .from(hrEmployeesTable)
      .leftJoin(departmentsTable, eq(hrEmployeesTable.departmentId, departmentsTable.id))
      .leftJoin(hrDesignationsTable, eq(hrEmployeesTable.designationId, hrDesignationsTable.id))
      .where(and(eq(hrEmployeesTable.id, id), branchScopeWhere(hrEmployeesTable.branchId, scope)));
    if (!row) { res.status(404).json({ error: "Employee not found" }); return; }
    res.json({ ...row.employee, departmentName: row.department, designationTitle: row.designation });
  } catch (err) { dbError(res, err); }
});

const EmployeeBody = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: optStr,
  phone: optStr,
  gender: optStr,
  dateOfBirth: optDate,
  dateOfJoining: z.string(),
  departmentId: z.number().optional(),
  designationId: z.number().optional(),
  specialization: optStr,
  employmentType: optStr,
  reportingTo: z.number().optional(),
  doctorId: z.number().optional(),
  aadhaarNumber: optStr,
  panNumber: optStr,
  bankAccountNumber: optStr,
  bankName: optStr,
  ifscCode: optStr,
  pfNumber: optStr,
  esiNumber: optStr,
  uanNumber: optStr,
  baseSalary: optStr,
  address: optStr,
  emergencyContact: optStr,
  emergencyPhone: optStr,
  bloodGroup: optStr,
});

router.post("/hr/employees", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = EmployeeBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    if (!(await assertHrConfigInScope(req, res, "hr_designations", body.data.designationId))) return;
    const [maxCode] = await db.select({ max: sql<string>`MAX(employee_code)` }).from(hrEmployeesTable);
    const nextNum = maxCode?.max ? parseInt(maxCode.max.replace("EMP-", "")) + 1 : 1;
    const employeeCode = `EMP-${String(nextNum).padStart(5, "0")}`;
    const [row] = await db.insert(hrEmployeesTable).values({ ...stripNulls(body.data), employeeCode, branchId } as any).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/employees/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const allowedFields = ["firstName","lastName","email","phone","gender","dateOfBirth","dateOfJoining","dateOfLeaving","departmentId","designationId","specialization","employmentType","reportingTo","aadhaarNumber","panNumber","bankAccountNumber","bankName","ifscCode","pfNumber","esiNumber","uanNumber","baseSalary","address","emergencyContact","emergencyPhone","bloodGroup","status","photo"];
    const updates = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowedFields.includes(k)));
    if ("designationId" in updates) {
      if (!(await assertHrConfigInScope(req, res, "hr_designations", updates.designationId))) return;
    }
    const [row] = await db.update(hrEmployeesTable).set(updates)
      .where(and(eq(hrEmployeesTable.id, id), branchScopeWhere(hrEmployeesTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Employee not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── HR Roles ───
router.get("/hr/roles", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const empId = qInt(req.query.employeeId, "employeeId");
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const conds: any[] = [];
    const s = branchScopeWhere(hrRolesTable.branchId, scope);
    if (s) conds.push(s);
    if (empId) conds.push(eq(hrRolesTable.employeeId, empId));
    let q = db.select().from(hrRolesTable).$dynamic();
    if (conds.length) q = q.where(and(...conds));
    res.json(await q);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/roles", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({ employeeId: z.number(), role: z.string(), permissions: z.array(z.string()).optional() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrRolesTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Shifts ─── (org-wide shared master, see file header for rationale)
router.get("/hr/shifts", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    res.json(await db.select().from(hrShiftsTable)
      .where(branchScopeWhereNullable(hrShiftsTable.branchId, scope))
      .orderBy(hrShiftsTable.startTime));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/shifts", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    name: z.string().min(1), startTime: z.string(), endTime: z.string(),
    breakMinutes: z.number().optional(), isNightShift: z.boolean().optional(),
    scope: z.enum(["org", "branch"]).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const r = requireSharedCatalogBranchId(req, res, req.body.branchId, body.data.scope);
    if (!r.ok) return;
    const { scope: _scope, ...values } = body.data;
    const [row] = await db.insert(hrShiftsTable).values({ ...values, branchId: r.branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// Edit / retire a shift (same scoping contract as designations PATCH above).
router.patch("/hr/shifts/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    name: z.string().min(1).optional(),
    startTime: z.string().optional(),
    endTime: z.string().optional(),
    breakMinutes: z.number().optional(),
    isNightShift: z.boolean().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  const updates = stripNulls(body.data);
  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No fields to update" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db.update(hrShiftsTable).set(updates)
      .where(and(eq(hrShiftsTable.id, id), branchScopeWhere(hrShiftsTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Shift not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Attendance ───
router.get("/hr/attendance", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const dateStr = qStr(req.query.date, "date");
  const empId = qInt(req.query.employeeId, "employeeId");
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    let q = db
      .select({ attendance: hrAttendanceTable, employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`, employeeCode: hrEmployeesTable.employeeCode, shiftName: hrShiftsTable.name })
      .from(hrAttendanceTable)
      .leftJoin(hrEmployeesTable, eq(hrAttendanceTable.employeeId, hrEmployeesTable.id))
      .leftJoin(hrShiftsTable, eq(hrAttendanceTable.shiftId, hrShiftsTable.id))
      .orderBy(desc(hrAttendanceTable.date))
      .$dynamic();
    const conds: any[] = [];
    const sCond = branchScopeWhere(hrAttendanceTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (dateStr) conds.push(eq(hrAttendanceTable.date, dateStr));
    if (empId) conds.push(eq(hrAttendanceTable.employeeId, empId));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map((r) => ({ ...r.attendance, employeeName: r.employeeName, employeeCode: r.employeeCode, shiftName: r.shiftName })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/attendance", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    employeeId: z.number(), date: z.string(), shiftId: z.number().optional(),
    checkIn: z.string().optional(), checkOut: z.string().optional(),
    status: z.string().optional(), source: z.string().optional(), remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    if (!(await assertHrConfigInScope(req, res, "hr_shifts", body.data.shiftId))) return;
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrAttendanceTable).values({ ...body.data, branchId } as any).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/attendance/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const { branchId: _ignoredBranchId, ...patch } = req.body ?? {};
    const [row] = await db.update(hrAttendanceTable).set(patch)
      .where(and(eq(hrAttendanceTable.id, id), branchScopeWhere(hrAttendanceTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Leave Types ─── (org-wide shared master, see file header for rationale)
router.get("/hr/leave-types", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    res.json(await db.select().from(hrLeaveTypesTable).where(branchScopeWhereNullable(hrLeaveTypesTable.branchId, scope)));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/leave-types", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    name: z.string().min(1),
    code: z.string().min(1).max(10),
    annualQuota: z.number().int().min(0).optional(),
    carryForward: z.boolean().optional(),
    isPaid: z.boolean().optional(),
    isActive: z.boolean().optional(),
    scope: z.enum(["org", "branch"]).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const r = requireSharedCatalogBranchId(req, res, req.body.branchId, body.data.scope);
    if (!r.ok) return;
    const { scope: _scope, ...values } = body.data;
    const [row] = await db.insert(hrLeaveTypesTable).values({ ...values, branchId: r.branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// Edit / retire a leave type (same scoping contract as designations PATCH above).
router.patch("/hr/leave-types/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    name: z.string().min(1).optional(),
    code: z.string().min(1).max(10).optional(),
    annualQuota: z.number().int().min(0).optional(),
    carryForward: z.boolean().optional(),
    isPaid: z.boolean().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  const updates = stripNulls(body.data);
  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No fields to update" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db.update(hrLeaveTypesTable).set(updates)
      .where(and(eq(hrLeaveTypesTable.id, id), branchScopeWhere(hrLeaveTypesTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Leave type not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Leaves ───
router.get("/hr/leaves", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const empId = qInt(req.query.employeeId, "employeeId");
  const status = qStr(req.query.status, "status");
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    let q = db
      .select({
        leave: hrLeavesTable,
        employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`,
        employeeCode: hrEmployeesTable.employeeCode,
        leaveTypeName: hrLeaveTypesTable.name,
      })
      .from(hrLeavesTable)
      .leftJoin(hrEmployeesTable, eq(hrLeavesTable.employeeId, hrEmployeesTable.id))
      .leftJoin(hrLeaveTypesTable, eq(hrLeavesTable.leaveTypeId, hrLeaveTypesTable.id))
      .orderBy(desc(hrLeavesTable.appliedAt))
      .$dynamic();
    const conds: any[] = [];
    const sCond = branchScopeWhere(hrLeavesTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (empId) conds.push(eq(hrLeavesTable.employeeId, empId));
    if (status) conds.push(eq(hrLeavesTable.status, status));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map((r) => ({ ...r.leave, employeeName: r.employeeName, employeeCode: r.employeeCode, leaveTypeName: r.leaveTypeName })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/leaves", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    employeeId: z.number(), leaveTypeId: z.number(), fromDate: z.string(), toDate: z.string(),
    days: z.string(), reason: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    if (!(await assertHrConfigInScope(req, res, "hr_leave_types", body.data.leaveTypeId))) return;
    const [row] = await db.insert(hrLeavesTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/leaves/:id/approve", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ approvedBy: z.number() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db.update(hrLeavesTable).set({ status: "approved", approvedBy: body.data.approvedBy, approvedAt: new Date() })
      .where(and(eq(hrLeavesTable.id, id), eq(hrLeavesTable.status, "pending"), branchScopeWhere(hrLeavesTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Leave not found or not pending" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/leaves/:id/reject", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ rejectionReason: z.string().optional() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db.update(hrLeavesTable).set({ status: "rejected", rejectionReason: body.data.rejectionReason })
      .where(and(eq(hrLeavesTable.id, id), eq(hrLeavesTable.status, "pending"), branchScopeWhere(hrLeavesTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Leave not found or not pending" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Duty Roster ───
router.get("/hr/duty-roster", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const dateFrom = qStr(req.query.from, "from");
  const dateTo = qStr(req.query.to, "to");
  const deptId = qInt(req.query.departmentId, "departmentId");
  try {
    let q = db
      .select({
        roster: hrDutyRosterTable,
        employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`,
        shiftName: hrShiftsTable.name,
        shiftStart: hrShiftsTable.startTime,
        shiftEnd: hrShiftsTable.endTime,
        departmentName: departmentsTable.name,
      })
      .from(hrDutyRosterTable)
      .leftJoin(hrEmployeesTable, eq(hrDutyRosterTable.employeeId, hrEmployeesTable.id))
      .leftJoin(hrShiftsTable, eq(hrDutyRosterTable.shiftId, hrShiftsTable.id))
      .leftJoin(departmentsTable, eq(hrDutyRosterTable.departmentId, departmentsTable.id))
      .orderBy(hrDutyRosterTable.date)
      .$dynamic();
    const conds: any[] = [];
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sCond = branchScopeWhere(hrDutyRosterTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (dateFrom) conds.push(gte(hrDutyRosterTable.date, dateFrom));
    if (dateTo) conds.push(lte(hrDutyRosterTable.date, dateTo));
    if (deptId) conds.push(eq(hrDutyRosterTable.departmentId, deptId));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map((r) => ({
      ...r.roster, employeeName: r.employeeName, shiftName: r.shiftName,
      shiftStart: r.shiftStart, shiftEnd: r.shiftEnd, departmentName: r.departmentName,
    })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/duty-roster", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    employeeId: z.number(), shiftId: z.number(), date: z.string(),
    departmentId: z.number().optional(), createdBy: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    if (!(await assertHrConfigInScope(req, res, "hr_shifts", body.data.shiftId))) return;
    const [row] = await db.insert(hrDutyRosterTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Payroll ───
router.get("/hr/payroll", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    res.json(await db.select().from(hrPayrollTable)
      .where(branchScopeWhere(hrPayrollTable.branchId, scope))
      .orderBy(desc(hrPayrollTable.year), desc(hrPayrollTable.month)));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/payroll", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({ month: z.number(), year: z.number() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrPayrollTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/payroll/:id/process", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [payroll] = await db.select().from(hrPayrollTable)
      .where(and(eq(hrPayrollTable.id, id), branchScopeWhere(hrPayrollTable.branchId, scope)));
    if (!payroll) { res.status(404).json({ error: "Payroll not found" }); return; }
    if (payroll.status !== "draft") { res.status(400).json({ error: "Only draft payrolls can be processed" }); return; }

    const existingSlips = await db.select({ id: hrPayslipsTable.id }).from(hrPayslipsTable).where(eq(hrPayslipsTable.payrollId, id));
    if (existingSlips.length > 0) { res.status(400).json({ error: "Payslips already exist for this payroll" }); return; }

    // Only run payroll for employees within the payroll's branch (or all employees for org-wide payrolls).
    const employees = await db.select().from(hrEmployeesTable).where(and(
      eq(hrEmployeesTable.status, "active"),
      payroll.branchId != null ? eq(hrEmployeesTable.branchId, payroll.branchId) : undefined,
    ));
    let totalGross = 0, totalDed = 0, totalNet = 0;
    for (const emp of employees) {
      const basic = parseFloat(emp.baseSalary || "0");
      const hra = basic * 0.4;
      const conveyance = 1600;
      const medical = 1250;
      const gross = basic + hra + conveyance + medical;
      const pf = basic * 0.12;
      const esi = gross <= 21000 ? gross * 0.0075 : 0;
      const pt = gross > 15000 ? 200 : 0;
      const tds = gross > 50000 ? (gross - 50000) * 0.1 : 0;
      const totalDeductions = pf + esi + pt + tds;
      const net = gross - totalDeductions;

      await db.insert(hrPayslipsTable).values({
        payrollId: id, employeeId: emp.id, branchId: emp.branchId ?? payroll.branchId, month: payroll.month, year: payroll.year,
        basicPay: basic.toFixed(2), hra: hra.toFixed(2), conveyance: conveyance.toFixed(2),
        medicalAllowance: medical.toFixed(2), grossPay: gross.toFixed(2),
        pfDeduction: pf.toFixed(2), esiDeduction: esi.toFixed(2),
        tds: tds.toFixed(2), professionalTax: pt.toFixed(2),
        totalDeductions: totalDeductions.toFixed(2), netPay: net.toFixed(2),
      });
      totalGross += gross; totalDed += totalDeductions; totalNet += net;
    }

    const [updated] = await db.update(hrPayrollTable).set({
      status: "processed", totalEmployees: employees.length,
      totalGross: totalGross.toFixed(2), totalDeductions: totalDed.toFixed(2), totalNet: totalNet.toFixed(2),
      processedBy: req.body.processedBy || "System", processedAt: new Date(),
    }).where(eq(hrPayrollTable.id, id)).returning();

    res.json(updated);
  } catch (err) { dbError(res, err); }
});

// ─── Payslips ───
router.get("/hr/payslips", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const empId = qInt(req.query.employeeId, "employeeId");
  const payrollId = qInt(req.query.payrollId, "payrollId");
  try {
    let q = db
      .select({
        payslip: hrPayslipsTable,
        employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`,
        employeeCode: hrEmployeesTable.employeeCode,
      })
      .from(hrPayslipsTable)
      .leftJoin(hrEmployeesTable, eq(hrPayslipsTable.employeeId, hrEmployeesTable.id))
      .orderBy(desc(hrPayslipsTable.createdAt))
      .$dynamic();
    const conds: any[] = [];
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sCond = branchScopeWhere(hrPayslipsTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (empId) conds.push(eq(hrPayslipsTable.employeeId, empId));
    if (payrollId) conds.push(eq(hrPayslipsTable.payrollId, payrollId));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map((r) => ({ ...r.payslip, employeeName: r.employeeName, employeeCode: r.employeeCode })));
  } catch (err) { dbError(res, err); }
});

// ─── Recruitment ───
router.get("/hr/recruitment", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const rows = await db
      .select({ job: hrRecruitmentTable, departmentName: departmentsTable.name, designationTitle: hrDesignationsTable.title })
      .from(hrRecruitmentTable)
      .leftJoin(departmentsTable, eq(hrRecruitmentTable.departmentId, departmentsTable.id))
      .leftJoin(hrDesignationsTable, eq(hrRecruitmentTable.designationId, hrDesignationsTable.id))
      .where(branchScopeWhere(hrRecruitmentTable.branchId, scope))
      .orderBy(desc(hrRecruitmentTable.createdAt));
    res.json(rows.map((r) => ({ ...r.job, departmentName: r.departmentName, designationTitle: r.designationTitle })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/recruitment", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    title: z.string().min(1), departmentId: z.number().optional(), designationId: z.number().optional(),
    positions: z.number().optional(), employmentType: z.string().optional(),
    description: optStr, requirements: optStr,
    salaryRange: optStr, postedBy: optStr, closingDate: optDate,
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    if (!(await assertHrConfigInScope(req, res, "hr_designations", body.data.designationId))) return;
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrRecruitmentTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/recruitment/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const allowedFields = ["title","departmentId","designationId","positions","employmentType","description","requirements","salaryRange","postedBy","closingDate","status"];
    const updates: Record<string, any> = {};
    for (const f of allowedFields) if (f in (req.body ?? {})) updates[f] = req.body[f];
    if ("designationId" in updates) {
      if (!(await assertHrConfigInScope(req, res, "hr_designations", updates.designationId))) return;
    }
    const [row] = await db.update(hrRecruitmentTable).set(updates)
      .where(and(eq(hrRecruitmentTable.id, id), branchScopeWhere(hrRecruitmentTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Applicants ───
router.get("/hr/applicants", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const jobId = qInt(req.query.recruitmentId, "recruitmentId");
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const conds: any[] = [];
    const sCond = branchScopeWhere(hrApplicantsTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (jobId) conds.push(eq(hrApplicantsTable.recruitmentId, jobId));
    let q = db.select().from(hrApplicantsTable).orderBy(desc(hrApplicantsTable.createdAt)).$dynamic();
    if (conds.length) q = q.where(and(...conds));
    res.json(await q);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/applicants", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    recruitmentId: z.number(), name: z.string().min(1), email: z.string().optional(),
    phone: z.string().optional(), experience: z.string().optional(), qualification: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrApplicantsTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/applicants/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const { branchId: _ignoredBranchId, ...patch } = req.body ?? {};
    const [row] = await db.update(hrApplicantsTable).set(patch)
      .where(and(eq(hrApplicantsTable.id, id), branchScopeWhere(hrApplicantsTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Training Programs ───
router.get("/hr/training", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const rows = await db
      .select({ program: hrTrainingProgramsTable, departmentName: departmentsTable.name })
      .from(hrTrainingProgramsTable)
      .leftJoin(departmentsTable, eq(hrTrainingProgramsTable.departmentId, departmentsTable.id))
      .where(branchScopeWhere(hrTrainingProgramsTable.branchId, scope))
      .orderBy(desc(hrTrainingProgramsTable.createdAt));
    res.json(rows.map((r) => ({ ...r.program, departmentName: r.departmentName })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/training", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    title: z.string().min(1), description: optStr, trainer: optStr,
    departmentId: z.number().optional(), startDate: optDate, endDate: optDate,
    maxParticipants: z.number().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrTrainingProgramsTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Training Assignments ───
router.get("/hr/training-assignments", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const progId = qInt(req.query.programId, "programId");
  const empId = qInt(req.query.employeeId, "employeeId");
  try {
    let q = db
      .select({
        assignment: hrTrainingAssignmentsTable,
        employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`,
        programTitle: hrTrainingProgramsTable.title,
      })
      .from(hrTrainingAssignmentsTable)
      .leftJoin(hrEmployeesTable, eq(hrTrainingAssignmentsTable.employeeId, hrEmployeesTable.id))
      .leftJoin(hrTrainingProgramsTable, eq(hrTrainingAssignmentsTable.programId, hrTrainingProgramsTable.id))
      .$dynamic();
    const conds: any[] = [];
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sCond = branchScopeWhere(hrTrainingAssignmentsTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (progId) conds.push(eq(hrTrainingAssignmentsTable.programId, progId));
    if (empId) conds.push(eq(hrTrainingAssignmentsTable.employeeId, empId));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map((r) => ({ ...r.assignment, employeeName: r.employeeName, programTitle: r.programTitle })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/training-assignments", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({ programId: z.number(), employeeId: z.number() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrTrainingAssignmentsTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Certifications ───
router.get("/hr/certifications", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const empId = qInt(req.query.employeeId, "employeeId");
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const conds: any[] = [];
    const sCond = branchScopeWhere(hrCertificationsTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (empId) conds.push(eq(hrCertificationsTable.employeeId, empId));
    let q = db
      .select({
        cert: hrCertificationsTable,
        employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`,
      })
      .from(hrCertificationsTable)
      .leftJoin(hrEmployeesTable, eq(hrCertificationsTable.employeeId, hrEmployeesTable.id))
      .orderBy(desc(hrCertificationsTable.createdAt))
      .$dynamic();
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map((r) => ({ ...r.cert, employeeName: r.employeeName })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/certifications", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    employeeId: z.number(), name: z.string().min(1), issuingAuthority: z.string().optional(),
    certificateNumber: optStr, issueDate: optDate, expiryDate: optDate,
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrCertificationsTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Compliance ───
router.get("/hr/compliance", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const status = qStr(req.query.status, "status");
  const type = qStr(req.query.type, "type");
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    let q = db.select().from(hrComplianceRecordsTable).orderBy(desc(hrComplianceRecordsTable.createdAt)).$dynamic();
    const conds: any[] = [];
    const sCond = branchScopeWhere(hrComplianceRecordsTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (status) conds.push(eq(hrComplianceRecordsTable.status, status));
    if (type) conds.push(eq(hrComplianceRecordsTable.type, type));
    if (conds.length) q = q.where(and(...conds));
    res.json(await q);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/compliance", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    type: z.string(), title: z.string().min(1), description: optStr,
    dueDate: optDate, assignedTo: optStr,
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrComplianceRecordsTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/compliance/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const { branchId: _ignoredBranchId, ...patch } = req.body ?? {};
    const [row] = await db.update(hrComplianceRecordsTable).set(patch)
      .where(and(eq(hrComplianceRecordsTable.id, id), branchScopeWhere(hrComplianceRecordsTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Separation / Exit Management ───

const DEFAULT_CLEARANCE_ITEMS = [
  { department: "IT Department", item: "Return laptop, access card, and revoke system access" },
  { department: "IT Department", item: "Revoke email and application credentials" },
  { department: "Finance", item: "Settle pending expense claims and advances" },
  { department: "Finance", item: "Return corporate credit card" },
  { department: "HR Department", item: "Collect resignation letter and acceptance" },
  { department: "HR Department", item: "Update employee records and exit formalities" },
  { department: "HR Department", item: "Conduct exit interview" },
  { department: "Admin / Facilities", item: "Return ID badge, keys, and parking pass" },
  { department: "Admin / Facilities", item: "Vacate company accommodation (if applicable)" },
  { department: "Library / Records", item: "Return any borrowed books or materials" },
  { department: "Reporting Manager", item: "Knowledge transfer and handover completed" },
  { department: "Reporting Manager", item: "Pending work reassigned" },
];

router.get("/hr/separations", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const statusFilter = qStr(req.query.status, "status");
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    let q = db.select({
      separation: hrSeparationsTable,
      employeeFirstName: hrEmployeesTable.firstName,
      employeeLastName: hrEmployeesTable.lastName,
      employeeCode: hrEmployeesTable.employeeCode,
    }).from(hrSeparationsTable)
      .leftJoin(hrEmployeesTable, eq(hrSeparationsTable.employeeId, hrEmployeesTable.id))
      .orderBy(desc(hrSeparationsTable.createdAt)).$dynamic();
    const conds: any[] = [];
    const sCond = branchScopeWhere(hrSeparationsTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (statusFilter && statusFilter !== "all") conds.push(eq(hrSeparationsTable.status, statusFilter));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map(r => ({
      ...r.separation,
      employeeName: `${r.employeeFirstName} ${r.employeeLastName}`,
      employeeCode: r.employeeCode,
    })));
  } catch (err) { dbError(res, err); }
});

router.get("/hr/separations/:id", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [sep] = await db.select({
      separation: hrSeparationsTable,
      employeeFirstName: hrEmployeesTable.firstName,
      employeeLastName: hrEmployeesTable.lastName,
      employeeCode: hrEmployeesTable.employeeCode,
      departmentName: departmentsTable.name,
      designationTitle: hrDesignationsTable.title,
      baseSalary: hrEmployeesTable.baseSalary,
      dateOfJoining: hrEmployeesTable.dateOfJoining,
    }).from(hrSeparationsTable)
      .leftJoin(hrEmployeesTable, eq(hrSeparationsTable.employeeId, hrEmployeesTable.id))
      .leftJoin(departmentsTable, eq(hrEmployeesTable.departmentId, departmentsTable.id))
      .leftJoin(hrDesignationsTable, eq(hrEmployeesTable.designationId, hrDesignationsTable.id))
      .where(and(eq(hrSeparationsTable.id, id), branchScopeWhere(hrSeparationsTable.branchId, scope)));
    if (!sep) { res.status(404).json({ error: "Not found" }); return; }

    const clearanceItems = await db.select().from(hrClearanceItemsTable)
      .where(eq(hrClearanceItemsTable.separationId, id))
      .orderBy(hrClearanceItemsTable.department, hrClearanceItemsTable.id);

    const [fnf] = await db.select().from(hrFnfSettlementsTable)
      .where(eq(hrFnfSettlementsTable.separationId, id));

    res.json({
      ...sep.separation,
      employeeName: `${sep.employeeFirstName} ${sep.employeeLastName}`,
      employeeCode: sep.employeeCode,
      departmentName: sep.departmentName,
      designationTitle: sep.designationTitle,
      baseSalary: sep.baseSalary,
      dateOfJoining: sep.dateOfJoining,
      clearanceItems,
      fnfSettlement: fnf || null,
    });
  } catch (err) { dbError(res, err); }
});

router.post("/hr/separations", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    employeeId: z.number(),
    type: z.string().optional(),
    reason: optStr,
    resignationDate: optDate,
    lastWorkingDate: optDate,
    noticePeriodDays: z.number().optional(),
    initiatedBy: optStr,
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const scope = resolveRequestBranchScope(req);
    const [emp] = await db.select({ id: hrEmployeesTable.id })
      .from(hrEmployeesTable)
      .where(and(eq(hrEmployeesTable.id, body.data.employeeId), branchScopeWhere(hrEmployeesTable.branchId, scope)));
    if (!emp) { res.status(404).json({ error: "Employee not found" }); return; }
    const [sep] = await db.insert(hrSeparationsTable).values({ ...stripNulls(body.data), branchId } as any).returning();

    const clearanceValues = DEFAULT_CLEARANCE_ITEMS.map(ci => ({
      separationId: sep.id,
      branchId,
      department: ci.department,
      item: ci.item,
    }));
    await db.insert(hrClearanceItemsTable).values(clearanceValues);

    await db.insert(hrFnfSettlementsTable).values({
      separationId: sep.id,
      branchId,
      employeeId: body.data.employeeId,
    });

    res.status(201).json(sep);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/separations/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const allowed = ["type","reason","resignationDate","lastWorkingDate","noticePeriodDays","noticePeriodWaived","exitInterviewDone","exitInterviewNotes","status","approvedBy"];
    const updates: any = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));
    if (updates.status === "approved") { updates.approvedAt = new Date(); }
    updates.updatedAt = new Date();
    const [row] = await db.update(hrSeparationsTable).set(updates)
      .where(and(eq(hrSeparationsTable.id, id), branchScopeWhere(hrSeparationsTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }

    if (updates.status === "completed") {
      await db.update(hrEmployeesTable).set({
        status: "inactive",
        dateOfLeaving: row.lastWorkingDate || new Date().toISOString().split("T")[0],
      }).where(and(
        eq(hrEmployeesTable.id, row.employeeId),
        eq(hrEmployeesTable.branchId, row.branchId as number),
      ));
    }

    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/clearance/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const updates: any = {};
    if (req.body.status) updates.status = req.body.status;
    if (req.body.clearedBy) updates.clearedBy = req.body.clearedBy;
    if (req.body.remarks) updates.remarks = req.body.remarks;
    if (req.body.status === "cleared") updates.clearedAt = new Date();
    const [row] = await db.update(hrClearanceItemsTable).set(updates)
      .where(and(eq(hrClearanceItemsTable.id, id), branchScopeWhere(hrClearanceItemsTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/fnf/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const allowed = ["lastSalary","leaveEncashment","bonus","gratuity","otherEarnings","pfDeduction","taxDeduction","noticePeriodRecovery","otherDeductions","remarks","status","processedBy"];
    const updates: any = Object.fromEntries(Object.entries(req.body).filter(([k]) => allowed.includes(k)));

    const ls = parseFloat(updates.lastSalary || req.body.lastSalary || "0");
    const le = parseFloat(updates.leaveEncashment || req.body.leaveEncashment || "0");
    const bn = parseFloat(updates.bonus || req.body.bonus || "0");
    const gr = parseFloat(updates.gratuity || req.body.gratuity || "0");
    const oe = parseFloat(updates.otherEarnings || req.body.otherEarnings || "0");
    const pf = parseFloat(updates.pfDeduction || req.body.pfDeduction || "0");
    const tx = parseFloat(updates.taxDeduction || req.body.taxDeduction || "0");
    const np = parseFloat(updates.noticePeriodRecovery || req.body.noticePeriodRecovery || "0");
    const od = parseFloat(updates.otherDeductions || req.body.otherDeductions || "0");

    updates.totalEarnings = (ls + le + bn + gr + oe).toFixed(2);
    updates.totalDeductions = (pf + tx + np + od).toFixed(2);
    updates.netPayable = (parseFloat(updates.totalEarnings) - parseFloat(updates.totalDeductions)).toFixed(2);

    if (updates.status === "processed") updates.processedAt = new Date();

    const [row] = await db.update(hrFnfSettlementsTable).set(updates)
      .where(and(eq(hrFnfSettlementsTable.id, id), branchScopeWhere(hrFnfSettlementsTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Appraisal Cycles ───
router.get("/hr/appraisal-cycles", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const rows = await db.select().from(hrAppraisalCyclesTable)
      .where(branchScopeWhere(hrAppraisalCyclesTable.branchId, scope))
      .orderBy(desc(hrAppraisalCyclesTable.createdAt));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/appraisal-cycles", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  try {
    const body = z.object({
      title: z.string().min(1),
      type: z.string().optional(),
      startDate: z.string().min(1),
      endDate: z.string().min(1),
      status: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrAppraisalCyclesTable).values({ ...stripNulls(body.data), branchId } as any).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/appraisal-cycles/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  try {
    const id = validId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const scope = resolveRequestBranchScope(req);
    const allowed = ["title", "type", "startDate", "endDate", "status"];
    const updates: any = {};
    for (const k of allowed) { if (req.body[k] !== undefined) updates[k] = req.body[k]; }
    const [row] = await db.update(hrAppraisalCyclesTable).set(updates)
      .where(and(eq(hrAppraisalCyclesTable.id, id), branchScopeWhere(hrAppraisalCyclesTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Appraisals ───
router.get("/hr/appraisals", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const cycleId = qInt(req.query.cycleId, "cycleId");
    const status = qStr(req.query.status, "status");

    let query = db.select({
      appraisal: hrAppraisalsTable,
      employeeFirst: hrEmployeesTable.firstName,
      employeeLast: hrEmployeesTable.lastName,
      employeeCode: hrEmployeesTable.employeeCode,
      department: departmentsTable.name,
    }).from(hrAppraisalsTable)
      .leftJoin(hrEmployeesTable, eq(hrAppraisalsTable.employeeId, hrEmployeesTable.id))
      .leftJoin(departmentsTable, eq(hrEmployeesTable.departmentId, departmentsTable.id))
      .orderBy(desc(hrAppraisalsTable.createdAt))
      .$dynamic();

    const conditions: any[] = [];
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sCond = branchScopeWhere(hrAppraisalsTable.branchId, scope);
    if (sCond) conditions.push(sCond);
    if (cycleId) conditions.push(eq(hrAppraisalsTable.cycleId, cycleId));
    if (status) conditions.push(eq(hrAppraisalsTable.status, status));
    if (conditions.length) query = query.where(and(...conditions));

    const rows = await query;
    res.json(rows.map(r => ({ ...r.appraisal, employeeName: `${r.employeeFirst} ${r.employeeLast}`, employeeCode: r.employeeCode, department: r.department })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/appraisals", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  try {
    const body = z.object({
      employeeId: z.number(),
      cycleId: z.number(),
      peerReviewerId: z.number().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrAppraisalsTable).values({ ...stripNulls(body.data), branchId } as any).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/appraisals/bulk-create", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  try {
    const body = z.object({
      cycleId: z.number(),
      employeeIds: z.array(z.number()).min(1),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const values = body.data.employeeIds.map(eid => ({ employeeId: eid, cycleId: body.data.cycleId, branchId }));
    const rows = await db.insert(hrAppraisalsTable).values(values).onConflictDoNothing().returning();
    res.status(201).json({ created: rows.length });
  } catch (err) { dbError(res, err); }
});

router.get("/hr/appraisals/:id", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const id = validId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const scope = resolveRequestBranchScope(req);
    const rows = await db.select({
      appraisal: hrAppraisalsTable,
      employeeFirst: hrEmployeesTable.firstName,
      employeeLast: hrEmployeesTable.lastName,
      employeeCode: hrEmployeesTable.employeeCode,
      department: departmentsTable.name,
      designation: hrDesignationsTable.title,
    }).from(hrAppraisalsTable)
      .leftJoin(hrEmployeesTable, eq(hrAppraisalsTable.employeeId, hrEmployeesTable.id))
      .leftJoin(departmentsTable, eq(hrEmployeesTable.departmentId, departmentsTable.id))
      .leftJoin(hrDesignationsTable, eq(hrEmployeesTable.designationId, hrDesignationsTable.id))
      .where(and(eq(hrAppraisalsTable.id, id), branchScopeWhere(hrAppraisalsTable.branchId, scope)));
    if (!rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const r = rows[0];
    const kras = await db.select().from(hrKrasTable).where(and(eq(hrKrasTable.employeeId, r.appraisal.employeeId), eq(hrKrasTable.cycleId, r.appraisal.cycleId))).orderBy(hrKrasTable.id);

    let peerName = null;
    if (r.appraisal.peerReviewerId) {
      const [peer] = await db.select({ firstName: hrEmployeesTable.firstName, lastName: hrEmployeesTable.lastName }).from(hrEmployeesTable).where(eq(hrEmployeesTable.id, r.appraisal.peerReviewerId));
      if (peer) peerName = `${peer.firstName} ${peer.lastName}`;
    }

    res.json({
      ...r.appraisal,
      employeeName: `${r.employeeFirst} ${r.employeeLast}`,
      employeeCode: r.employeeCode,
      department: r.department,
      designation: r.designation,
      peerReviewerName: peerName,
      kras,
    });
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/appraisals/:id/self-assess", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  try {
    const id = validId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const body = z.object({
      selfRating: z.number().min(0).max(10),
      selfComments: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

    const scope = resolveRequestBranchScope(req);
    const [existing] = await db.select().from(hrAppraisalsTable)
      .where(and(eq(hrAppraisalsTable.id, id), branchScopeWhere(hrAppraisalsTable.branchId, scope)));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status !== "pending") { res.status(400).json({ error: "Self-assessment only allowed in pending status" }); return; }

    const [row] = await db.update(hrAppraisalsTable).set({
      selfRating: body.data.selfRating.toFixed(2),
      selfComments: body.data.selfComments || null,
      selfSubmittedAt: new Date(),
      status: "self-assessed",
    }).where(eq(hrAppraisalsTable.id, id)).returning();
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/appraisals/:id/peer-review", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  try {
    const id = validId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const body = z.object({
      peerReviewerId: z.number().optional(),
      peerRating: z.number().min(0).max(10),
      peerComments: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

    const scope = resolveRequestBranchScope(req);
    const [existing] = await db.select().from(hrAppraisalsTable)
      .where(and(eq(hrAppraisalsTable.id, id), branchScopeWhere(hrAppraisalsTable.branchId, scope)));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status !== "self-assessed") { res.status(400).json({ error: "Peer review only after self-assessment" }); return; }

    const updates: any = {
      peerRating: body.data.peerRating.toFixed(2),
      peerComments: body.data.peerComments || null,
      peerSubmittedAt: new Date(),
      status: "peer-reviewed",
    };
    if (body.data.peerReviewerId) updates.peerReviewerId = body.data.peerReviewerId;

    const [row] = await db.update(hrAppraisalsTable).set(updates).where(eq(hrAppraisalsTable.id, id)).returning();
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/appraisals/:id/hod-signoff", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  try {
    const id = validId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const body = z.object({
      hodRating: z.number().min(0).max(10),
      hodComments: z.string().optional(),
      finalRating: z.number().min(0).max(10),
      recommendation: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

    const scope = resolveRequestBranchScope(req);
    const [existing] = await db.select().from(hrAppraisalsTable)
      .where(and(eq(hrAppraisalsTable.id, id), branchScopeWhere(hrAppraisalsTable.branchId, scope)));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status !== "peer-reviewed") { res.status(400).json({ error: "HOD sign-off only after peer review" }); return; }

    const [row] = await db.update(hrAppraisalsTable).set({
      hodRating: body.data.hodRating.toFixed(2),
      hodComments: body.data.hodComments || null,
      hodSignedOffAt: new Date(),
      finalRating: body.data.finalRating.toFixed(2),
      recommendation: body.data.recommendation || null,
      status: "completed",
    }).where(eq(hrAppraisalsTable.id, id)).returning();
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── KRAs ───
router.get("/hr/kras", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const employeeId = qInt(req.query.employeeId, "employeeId");
    const cycleId = qInt(req.query.cycleId, "cycleId");
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    let query = db.select().from(hrKrasTable).orderBy(hrKrasTable.id).$dynamic();
    const conditions: any[] = [];
    const sCond = branchScopeWhere(hrKrasTable.branchId, scope);
    if (sCond) conditions.push(sCond);
    if (employeeId) conditions.push(eq(hrKrasTable.employeeId, employeeId));
    if (cycleId) conditions.push(eq(hrKrasTable.cycleId, cycleId));
    if (conditions.length) query = query.where(and(...conditions));
    const rows = await query;
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/kras", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  try {
    const body = z.object({
      employeeId: z.number(),
      cycleId: z.number(),
      title: z.string().min(1),
      description: optStr,
      weightage: z.number().min(0).max(100).optional(),
      target: optStr,
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrKrasTable).values({ ...stripNulls(body.data), branchId } as any).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/kras/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  try {
    const id = validId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const scope = resolveRequestBranchScope(req);
    const allowed = ["title", "description", "weightage", "target", "achievement", "selfScore", "reviewerScore"];
    const updates: any = {};
    for (const k of allowed) { if (req.body[k] !== undefined) updates[k] = req.body[k]; }
    const [row] = await db.update(hrKrasTable).set(updates)
      .where(and(eq(hrKrasTable.id, id), branchScopeWhere(hrKrasTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.delete("/hr/kras/:id", requireAuth, requireRbac("hr",null,null,"void"), async (req, res) => {
  try {
    const id = validId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const scope = resolveRequestBranchScope(req);
    const r = await db.delete(hrKrasTable)
      .where(and(eq(hrKrasTable.id, id), branchScopeWhere(hrKrasTable.branchId, scope))).returning({ id: hrKrasTable.id });
    if (r.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

// ─── Biometric Devices ───
router.get("/hr/biometric-devices", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const rows = await db
      .select({
        device: hrBiometricDevicesTable,
        departmentName: departmentsTable.name,
      })
      .from(hrBiometricDevicesTable)
      .leftJoin(departmentsTable, eq(hrBiometricDevicesTable.departmentId, departmentsTable.id))
      .where(branchScopeWhere(hrBiometricDevicesTable.branchId, scope))
      .orderBy(hrBiometricDevicesTable.name);
    res.json(rows.map((r) => ({ ...r.device, departmentName: r.departmentName })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/biometric-devices", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    deviceCode: z.string(), name: z.string(), type: z.string().optional(),
    location: z.string().optional(), departmentId: z.number().optional(),
    ipAddress: z.string().optional(), serialNumber: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrBiometricDevicesTable).values({ ...body.data, branchId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/hr/biometric-devices/:id", requireAuth, requireRbac("hr",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    name: z.string().optional(), status: z.string().optional(),
    location: z.string().optional(), ipAddress: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db.update(hrBiometricDevicesTable).set(body.data)
      .where(and(eq(hrBiometricDevicesTable.id, id), branchScopeWhere(hrBiometricDevicesTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Device not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.post("/hr/biometric-devices/:id/sync", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const [row] = await db.update(hrBiometricDevicesTable)
      .set({ lastSync: new Date(), status: "active" })
      .where(and(eq(hrBiometricDevicesTable.id, id), branchScopeWhere(hrBiometricDevicesTable.branchId, scope))).returning();
    if (!row) { res.status(404).json({ error: "Device not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Biometric Logs ───
router.get("/hr/biometric-logs", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const dateStr = qStr(req.query.date, "date");
  const empId = qInt(req.query.employeeId, "employeeId");
  const deviceId = qInt(req.query.deviceId, "deviceId");
  try {
    let q = db
      .select({
        log: hrBiometricLogsTable,
        employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`,
        employeeCode: hrEmployeesTable.employeeCode,
        deviceName: hrBiometricDevicesTable.name,
        deviceLocation: hrBiometricDevicesTable.location,
      })
      .from(hrBiometricLogsTable)
      .leftJoin(hrEmployeesTable, eq(hrBiometricLogsTable.employeeId, hrEmployeesTable.id))
      .leftJoin(hrBiometricDevicesTable, eq(hrBiometricLogsTable.deviceId, hrBiometricDevicesTable.id))
      .orderBy(desc(hrBiometricLogsTable.punchTime))
      .$dynamic();
    const conds: any[] = [];
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sCond = branchScopeWhere(hrBiometricLogsTable.branchId, scope);
    if (sCond) conds.push(sCond);
    if (dateStr) {
      conds.push(gte(hrBiometricLogsTable.punchTime, new Date(dateStr + "T00:00:00")));
      conds.push(lte(hrBiometricLogsTable.punchTime, new Date(dateStr + "T23:59:59")));
    }
    if (empId) conds.push(eq(hrBiometricLogsTable.employeeId, empId));
    if (deviceId) conds.push(eq(hrBiometricLogsTable.deviceId, deviceId));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map((r) => ({
      ...r.log, employeeName: r.employeeName, employeeCode: r.employeeCode,
      deviceName: r.deviceName, deviceLocation: r.deviceLocation,
    })));
  } catch (err) { dbError(res, err); }
});

router.post("/hr/biometric-logs", requireAuth, requireRbac("hr",null,null,"create"), async (req, res) => {
  const body = z.object({
    deviceId: z.number(), employeeId: z.number(),
    punchType: z.enum(["in", "out"]),
    punchTime: z.string(),
    verificationMode: z.string().optional(),
    temperature: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const branchId = requireUserBranchId(req, res, req.body.branchId);
    if (branchId === null) return;
    const [row] = await db.insert(hrBiometricLogsTable).values({
      ...body.data,
      branchId,
      punchTime: new Date(body.data.punchTime),
    }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Attendance Dashboard (real-time stats) ───
router.get("/hr/attendance-dashboard", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const dateStr = qStr(req.query.date, "date") || new Date().toISOString().split("T")[0];
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const sEmp = branchScopeWhere(hrEmployeesTable.branchId, scope);
    const sAtt = branchScopeWhere(hrAttendanceTable.branchId, scope);
    const sLog = branchScopeWhere(hrBiometricLogsTable.branchId, scope);
    const sDev = branchScopeWhere(hrBiometricDevicesTable.branchId, scope);
    const totalActive = await db.select({ count: sql<number>`count(*)::int` })
      .from(hrEmployeesTable)
      .where(and(eq(hrEmployeesTable.status, "active"), sEmp));

    const attendanceRows = await db
      .select({
        attendance: hrAttendanceTable,
        shiftName: hrShiftsTable.name,
        shiftStart: hrShiftsTable.startTime,
        shiftEnd: hrShiftsTable.endTime,
        departmentId: hrEmployeesTable.departmentId,
      })
      .from(hrAttendanceTable)
      .leftJoin(hrEmployeesTable, eq(hrAttendanceTable.employeeId, hrEmployeesTable.id))
      .leftJoin(hrShiftsTable, eq(hrAttendanceTable.shiftId, hrShiftsTable.id))
      .where(and(eq(hrAttendanceTable.date, dateStr), sAtt));

    const present = attendanceRows.filter(r => r.attendance.status === "present").length;
    const absent = attendanceRows.filter(r => r.attendance.status === "absent").length;
    const late = attendanceRows.filter(r => r.attendance.status === "late").length;
    const halfDay = attendanceRows.filter(r => r.attendance.status === "half-day").length;
    const onLeave = attendanceRows.filter(r => r.attendance.status === "on-leave").length;
    const totalEmp = totalActive[0]?.count ?? 0;
    const notMarked = totalEmp - attendanceRows.length;

    const shiftBreakdown: Record<string, { total: number; present: number; late: number; absent: number }> = {};
    attendanceRows.forEach(r => {
      const sn = r.shiftName || "Unassigned";
      if (!shiftBreakdown[sn]) shiftBreakdown[sn] = { total: 0, present: 0, late: 0, absent: 0 };
      shiftBreakdown[sn].total++;
      if (r.attendance.status === "present") shiftBreakdown[sn].present++;
      else if (r.attendance.status === "late") shiftBreakdown[sn].late++;
      else if (r.attendance.status === "absent") shiftBreakdown[sn].absent++;
    });

    const deptBreakdown: Record<number, { present: number; absent: number; late: number }> = {};
    attendanceRows.forEach(r => {
      const did = r.departmentId ?? 0;
      if (!deptBreakdown[did]) deptBreakdown[did] = { present: 0, absent: 0, late: 0 };
      if (r.attendance.status === "present") deptBreakdown[did].present++;
      else if (r.attendance.status === "absent") deptBreakdown[did].absent++;
      else if (r.attendance.status === "late") deptBreakdown[did].late++;
    });

    const departments = await db.select().from(departmentsTable);
    const deptMap = Object.fromEntries(departments.map(d => [d.id, d.name]));

    const deptStats = Object.entries(deptBreakdown).map(([did, v]) => ({
      departmentId: parseInt(did),
      departmentName: deptMap[parseInt(did)] || "Unknown",
      ...v,
    }));

    const biometricLogs = await db.select({ count: sql<number>`count(*)::int` })
      .from(hrBiometricLogsTable)
      .where(and(
        gte(hrBiometricLogsTable.punchTime, new Date(dateStr + "T00:00:00")),
        lte(hrBiometricLogsTable.punchTime, new Date(dateStr + "T23:59:59")),
        sLog,
      ));

    const devices = await db.select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where status = 'active')::int`,
      offline: sql<number>`count(*) filter (where status = 'offline')::int`,
    }).from(hrBiometricDevicesTable).where(sDev);

    const sourceBreakdown = await db.select({
      source: hrAttendanceTable.source,
      count: sql<number>`count(*)::int`,
    }).from(hrAttendanceTable)
      .where(and(eq(hrAttendanceTable.date, dateStr), sAtt))
      .groupBy(hrAttendanceTable.source);

    const weeklyTrend = await db.select({
      date: hrAttendanceTable.date,
      present: sql<number>`count(*) filter (where ${hrAttendanceTable.status} = 'present')::int`,
      absent: sql<number>`count(*) filter (where ${hrAttendanceTable.status} = 'absent')::int`,
      late: sql<number>`count(*) filter (where ${hrAttendanceTable.status} = 'late')::int`,
    }).from(hrAttendanceTable)
      .where(and(gte(hrAttendanceTable.date, sql`(${dateStr}::date - interval '6 days')::date`), sAtt))
      .groupBy(hrAttendanceTable.date)
      .orderBy(hrAttendanceTable.date);

    res.json({
      date: dateStr,
      totalEmployees: totalEmp,
      present, absent, late, halfDay, onLeave, notMarked,
      attendanceRate: totalEmp > 0 ? Math.round((present + late) / totalEmp * 100) : 0,
      shiftBreakdown: Object.entries(shiftBreakdown).map(([name, data]) => ({ shiftName: name, ...data })),
      departmentBreakdown: deptStats,
      sourceBreakdown,
      biometricPunches: biometricLogs[0]?.count ?? 0,
      devices: devices[0] ?? { total: 0, active: 0, offline: 0 },
      weeklyTrend,
    });
  } catch (err) { dbError(res, err); }
});

// ─── Shift-wise attendance summary ───
router.get("/hr/attendance-by-shift", requireAuth, requireRbac("hr",null,null,"view"), async (req, res) => {
  const dateStr = qStr(req.query.date, "date") || new Date().toISOString().split("T")[0];
  try {
    const sr = resolveScopeWithQuery(req, res); if (!sr.ok) return; const scope = sr.scope;
    const rows = await db
      .select({
        shiftId: hrAttendanceTable.shiftId,
        shiftName: hrShiftsTable.name,
        shiftStart: hrShiftsTable.startTime,
        shiftEnd: hrShiftsTable.endTime,
        isNightShift: hrShiftsTable.isNightShift,
        employeeId: hrAttendanceTable.employeeId,
        employeeName: sql<string>`hr_employees.first_name || ' ' || hr_employees.last_name`,
        employeeCode: hrEmployeesTable.employeeCode,
        departmentName: departmentsTable.name,
        status: hrAttendanceTable.status,
        checkIn: hrAttendanceTable.checkIn,
        checkOut: hrAttendanceTable.checkOut,
        overtime: hrAttendanceTable.overtime,
        source: hrAttendanceTable.source,
      })
      .from(hrAttendanceTable)
      .leftJoin(hrEmployeesTable, eq(hrAttendanceTable.employeeId, hrEmployeesTable.id))
      .leftJoin(hrShiftsTable, eq(hrAttendanceTable.shiftId, hrShiftsTable.id))
      .leftJoin(departmentsTable, eq(hrEmployeesTable.departmentId, departmentsTable.id))
      .where(and(eq(hrAttendanceTable.date, dateStr), branchScopeWhere(hrAttendanceTable.branchId, scope)))
      .orderBy(hrShiftsTable.startTime, hrAttendanceTable.employeeId);
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

export default router;
