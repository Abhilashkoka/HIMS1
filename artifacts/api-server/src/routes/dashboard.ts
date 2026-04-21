import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { sql, eq, desc, and } from "drizzle-orm";
import { db, patientsTable, doctorsTable, opdVisitsTable, ipdAdmissionsTable, bedsTable, labReportsTable, appointmentsTable, opdQueueTable, activityLogTable, departmentsTable } from "@workspace/db";
import {
  GetDashboardStatsResponse,
  GetRecentActivityQueryParams,
  GetRecentActivityResponse,
  GetDepartmentStatsResponse,
  GetOpdTrendsResponse,
} from "@workspace/api-zod";
import { resolveRequestBranchScope, branchScopeWhere, branchScopeWhereNullable, branchScopeRawClause } from "../lib/branch-scope";

const router: IRouter = Router();

router.get("/dashboard/stats", requireAuth, requireRbac("dashboard",null,null,"view"), async (req, res): Promise<void> => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const scope = resolveRequestBranchScope(req);
  const patientScope = branchScopeWhereNullable(patientsTable.registrationBranchId, scope);
  const opdScope = branchScopeWhere(opdVisitsTable.branchId, scope);
  const ipdScope = branchScopeWhere(ipdAdmissionsTable.branchId, scope);
  const queueScope = branchScopeWhere(opdQueueTable.branchId, scope);
  // beds, lab_reports, appointments — no branch_id; scope via patient join
  const bedsScope = scope === null ? undefined : sql`${bedsTable.patientId} IS NULL OR ${bedsTable.patientId} IN (SELECT id FROM patients WHERE ${branchScopeWhereNullable(patientsTable.registrationBranchId, scope) ?? sql`TRUE`})`;
  const labClause = scope === null ? sql`TRUE` : sql`${labReportsTable.patientId} IN (SELECT id FROM patients WHERE ${branchScopeWhereNullable(patientsTable.registrationBranchId, scope) ?? sql`TRUE`})`;
  const apptClause = scope === null ? sql`TRUE` : sql`${appointmentsTable.patientId} IN (SELECT id FROM patients WHERE ${branchScopeWhereNullable(patientsTable.registrationBranchId, scope) ?? sql`TRUE`})`;

  const [patientCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(patientsTable)
    .where(patientScope);
  const [doctorCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(doctorsTable);

  const [opdToday] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdVisitsTable)
    .where(and(sql`${opdVisitsTable.visitDate} >= ${today} AND ${opdVisitsTable.visitDate} <= ${todayEnd}`, opdScope));

  const [ipdActive] = await db.select({ count: sql<number>`COUNT(*)` }).from(ipdAdmissionsTable)
    .where(and(eq(ipdAdmissionsTable.status, "admitted"), ipdScope));

  const [availBeds] = await db.select({ count: sql<number>`COUNT(*)` }).from(bedsTable)
    .where(and(eq(bedsTable.status, "available"), bedsScope));

  const [totalBeds] = await db.select({ count: sql<number>`COUNT(*)` }).from(bedsTable);

  const [pendingLabs] = await db.select({ count: sql<number>`COUNT(*)` }).from(labReportsTable)
    .where(and(eq(labReportsTable.status, "pending"), labClause));

  const [apptToday] = await db.select({ count: sql<number>`COUNT(*)` }).from(appointmentsTable)
    .where(and(sql`${appointmentsTable.appointmentDate} >= ${today} AND ${appointmentsTable.appointmentDate} <= ${todayEnd}`, apptClause));

  const [queueWaiting] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdQueueTable)
    .where(and(eq(opdQueueTable.status, "waiting"), queueScope));

  const [avgWait] = await db.select({
    avg: sql<number>`COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(${opdQueueTable.consultationStartTime}, NOW()) - ${opdQueueTable.checkInTime})) / 60), 0)`,
  }).from(opdQueueTable)
    .where(and(sql`${opdQueueTable.checkInTime} >= ${today} AND ${opdQueueTable.status} != 'cancelled'`, queueScope));

  res.json(GetDashboardStatsResponse.parse({
    totalPatients: Number(patientCount?.count ?? 0),
    totalDoctors: Number(doctorCount?.count ?? 0),
    opdVisitsToday: Number(opdToday?.count ?? 0),
    ipdAdmissions: Number(ipdActive?.count ?? 0),
    availableBeds: Number(availBeds?.count ?? 0),
    totalBeds: Number(totalBeds?.count ?? 0),
    pendingLabReports: Number(pendingLabs?.count ?? 0),
    appointmentsToday: Number(apptToday?.count ?? 0),
    queueWaiting: Number(queueWaiting?.count ?? 0),
    averageWaitTime: Math.round(Number(avgWait?.avg ?? 0)),
  }));
});

router.get("/dashboard/recent-activity", requireAuth, requireRbac("dashboard",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetRecentActivityQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const limit = params.data.limit ?? 20;
  const scope = resolveRequestBranchScope(req);
  // Allow legacy rows (NULL branch_id) through so historical activity remains visible.
  const activityScope = branchScopeWhereNullable(activityLogTable.branchId, scope);
  const query = db.select().from(activityLogTable);
  const activities = await (activityScope ? query.where(activityScope) : query)
    .orderBy(desc(activityLogTable.timestamp)).limit(limit);
  res.json(GetRecentActivityResponse.parse(activities));
});

router.get("/dashboard/department-stats", requireAuth, requireRbac("dashboard",null,null,"view"), async (req, res): Promise<void> => {
  const scope = resolveRequestBranchScope(req);
  const opdScope = branchScopeWhere(opdVisitsTable.branchId, scope);
  const ipdScope = branchScopeWhere(ipdAdmissionsTable.branchId, scope);
  const departments = await db.select().from(departmentsTable);

  const stats = await Promise.all(departments.map(async (dept) => {
    const [opdCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdVisitsTable)
      .innerJoin(doctorsTable, eq(opdVisitsTable.doctorId, doctorsTable.id))
      .where(and(eq(doctorsTable.departmentId, dept.id), opdScope));

    const [ipdCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(ipdAdmissionsTable)
      .innerJoin(doctorsTable, eq(ipdAdmissionsTable.doctorId, doctorsTable.id))
      .where(and(eq(doctorsTable.departmentId, dept.id), ipdScope));

    const [docCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(doctorsTable)
      .where(eq(doctorsTable.departmentId, dept.id));

    return {
      departmentId: dept.id,
      departmentName: dept.name,
      opdVisits: Number(opdCount?.count ?? 0),
      ipdAdmissions: Number(ipdCount?.count ?? 0),
      doctorCount: Number(docCount?.count ?? 0),
    };
  }));

  res.json(GetDepartmentStatsResponse.parse(stats));
});

router.get("/dashboard/opd-trends", requireAuth, requireRbac("dashboard",null,null,"view"), async (req, res): Promise<void> => {
  const scope = resolveRequestBranchScope(req);
  const opdScope = branchScopeWhere(opdVisitsTable.branchId, scope);
  const trends = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(date);
    end.setHours(23, 59, 59, 999);

    const [count] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdVisitsTable)
      .where(and(sql`${opdVisitsTable.visitDate} >= ${start} AND ${opdVisitsTable.visitDate} <= ${end}`, opdScope));

    trends.push({
      date: date.toISOString().split("T")[0],
      count: Number(count?.count ?? 0),
    });
  }

  res.json(GetOpdTrendsResponse.parse(trends));
});

export default router;
