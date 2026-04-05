import { Router, type IRouter } from "express";
import { sql, eq, desc, isNull } from "drizzle-orm";
import { db, patientsTable, doctorsTable, opdVisitsTable, ipdAdmissionsTable, bedsTable, labReportsTable, appointmentsTable, opdQueueTable, activityLogTable, departmentsTable } from "@workspace/db";
import { pathCriticalAlertsTable } from "@workspace/db/schema";
import {
  GetDashboardStatsResponse,
  GetRecentActivityQueryParams,
  GetRecentActivityResponse,
  GetDepartmentStatsResponse,
  GetOpdTrendsResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/dashboard/stats", async (_req, res): Promise<void> => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const [patientCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(patientsTable);
  const [doctorCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(doctorsTable);

  const [opdToday] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdVisitsTable)
    .where(sql`${opdVisitsTable.visitDate} >= ${today} AND ${opdVisitsTable.visitDate} <= ${todayEnd}`);

  const [ipdActive] = await db.select({ count: sql<number>`COUNT(*)` }).from(ipdAdmissionsTable)
    .where(eq(ipdAdmissionsTable.status, "admitted"));

  const [availBeds] = await db.select({ count: sql<number>`COUNT(*)` }).from(bedsTable)
    .where(eq(bedsTable.status, "available"));

  const [totalBeds] = await db.select({ count: sql<number>`COUNT(*)` }).from(bedsTable);

  const [pendingLabs] = await db.select({ count: sql<number>`COUNT(*)` }).from(labReportsTable)
    .where(eq(labReportsTable.status, "pending"));

  const [apptToday] = await db.select({ count: sql<number>`COUNT(*)` }).from(appointmentsTable)
    .where(sql`${appointmentsTable.appointmentDate} >= ${today} AND ${appointmentsTable.appointmentDate} <= ${todayEnd}`);

  const [queueWaiting] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdQueueTable)
    .where(eq(opdQueueTable.status, "waiting"));

  const [avgWait] = await db.select({
    avg: sql<number>`COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(${opdQueueTable.consultationStartTime}, NOW()) - ${opdQueueTable.checkInTime})) / 60), 0)`,
  }).from(opdQueueTable)
    .where(sql`${opdQueueTable.checkInTime} >= ${today} AND ${opdQueueTable.status} != 'cancelled'`);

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

router.get("/dashboard/recent-activity", async (req, res): Promise<void> => {
  const params = GetRecentActivityQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const limit = params.data.limit ?? 20;
  const activities = await db.select().from(activityLogTable).orderBy(desc(activityLogTable.timestamp)).limit(limit);
  res.json(GetRecentActivityResponse.parse(activities));
});

router.get("/dashboard/department-stats", async (_req, res): Promise<void> => {
  const departments = await db.select().from(departmentsTable);

  const stats = await Promise.all(departments.map(async (dept) => {
    const [opdCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdVisitsTable)
      .innerJoin(doctorsTable, eq(opdVisitsTable.doctorId, doctorsTable.id))
      .where(eq(doctorsTable.departmentId, dept.id));

    const [ipdCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(ipdAdmissionsTable)
      .innerJoin(doctorsTable, eq(ipdAdmissionsTable.doctorId, doctorsTable.id))
      .where(eq(doctorsTable.departmentId, dept.id));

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

router.get("/dashboard/opd-trends", async (_req, res): Promise<void> => {
  const trends = [];
  for (let i = 6; i >= 0; i--) {
    const date = new Date();
    date.setDate(date.getDate() - i);
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(date);
    end.setHours(23, 59, 59, 999);

    const [count] = await db.select({ count: sql<number>`COUNT(*)` }).from(opdVisitsTable)
      .where(sql`${opdVisitsTable.visitDate} >= ${start} AND ${opdVisitsTable.visitDate} <= ${end}`);

    trends.push({
      date: date.toISOString().split("T")[0],
      count: Number(count?.count ?? 0),
    });
  }

  res.json(GetOpdTrendsResponse.parse(trends));
});

router.get("/dashboard/critical-alerts", async (_req, res): Promise<void> => {
  const alerts = await db
    .select()
    .from(pathCriticalAlertsTable)
    .where(isNull(pathCriticalAlertsTable.acknowledgedBy))
    .orderBy(desc(pathCriticalAlertsTable.sentAt))
    .limit(20);
  res.json(alerts);
});

export default router;
