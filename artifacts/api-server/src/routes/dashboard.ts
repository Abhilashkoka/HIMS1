import { Router, type IRouter } from "express";
import { sql, eq, desc, isNull, and, gte, lte, count as drizzleCount } from "drizzle-orm";
import { db, patientsTable, doctorsTable, opdVisitsTable, ipdAdmissionsTable, bedsTable, labReportsTable, appointmentsTable, opdQueueTable, activityLogTable, departmentsTable } from "@workspace/db";
import { pathCriticalAlertsTable, pathOrdersTable, pathOrderTestsTable, pathSamplesTable, pathBillingTable, pathQcLogTable, pathTestMasterTable, pathTatConfigTable, pathReportsTable } from "@workspace/db/schema";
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

function getTatForPriority(priority: string, tatConfig: any, fallback: number): number {
  if (!tatConfig) return fallback;
  if (priority === "stat") return tatConfig.statTat || fallback;
  if (priority === "urgent") return tatConfig.urgentTat || fallback;
  return tatConfig.routineTat || fallback;
}

router.get("/dashboard/pathology-analytics", async (req, res): Promise<void> => {
  const range = (req.query.range as string) || "daily";
  const now = new Date();
  const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date(now); todayEnd.setHours(23, 59, 59, 999);

  let rangeStart: Date;
  if (range === "monthly") {
    rangeStart = new Date(now.getFullYear(), now.getMonth(), 1);
  } else if (range === "weekly") {
    rangeStart = new Date(now); rangeStart.setDate(now.getDate() - 7); rangeStart.setHours(0, 0, 0, 0);
  } else {
    rangeStart = todayStart;
  }

  const [totalSamples] = await db.select({ count: sql<number>`count(*)` }).from(pathSamplesTable)
    .where(gte(pathSamplesTable.createdAt, rangeStart));
  const [pendingSamples] = await db.select({ count: sql<number>`count(*)` }).from(pathOrdersTable)
    .where(and(gte(pathOrdersTable.createdAt, rangeStart), sql`${pathOrdersTable.status} IN ('pending', 'sample_collected', 'processing', 'result_entered')`));
  const [completedSamples] = await db.select({ count: sql<number>`count(*)` }).from(pathOrdersTable)
    .where(and(gte(pathOrdersTable.createdAt, rangeStart), eq(pathOrdersTable.status, "completed")));
  const rejectedRows = await db.select({ id: pathSamplesTable.id, rejectionReason: pathSamplesTable.rejectionReason })
    .from(pathSamplesTable)
    .where(and(gte(pathSamplesTable.createdAt, rangeStart), eq(pathSamplesTable.accepted, false)));

  const rejectionReasons: Record<string, number> = {};
  for (const r of rejectedRows) {
    const reason = r.rejectionReason || "Not specified";
    rejectionReasons[reason] = (rejectionReasons[reason] || 0) + 1;
  }

  const billingRows = await db.select({
    total: pathBillingTable.total,
    paid: pathBillingTable.paid,
    status: pathBillingTable.status,
  }).from(pathBillingTable).where(gte(pathBillingTable.createdAt, rangeStart));

  let totalRevenue = 0, collectedRevenue = 0, pendingRevenue = 0;
  for (const b of billingRows) {
    const t = parseFloat(b.total as string) || 0;
    const p = parseFloat(b.paid as string) || 0;
    totalRevenue += t;
    collectedRevenue += p;
    if (b.status !== "paid") pendingRevenue += (t - p);
  }

  const dailyRevenue: { date: string; collected: number; total: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i);
    const ds = new Date(d); ds.setHours(0, 0, 0, 0);
    const de = new Date(d); de.setHours(23, 59, 59, 999);
    const dayBills = await db.select({ total: pathBillingTable.total, paid: pathBillingTable.paid })
      .from(pathBillingTable)
      .where(and(gte(pathBillingTable.createdAt, ds), lte(pathBillingTable.createdAt, de)));
    let dc = 0, dt = 0;
    for (const b of dayBills) { dt += parseFloat(b.total as string) || 0; dc += parseFloat(b.paid as string) || 0; }
    dailyRevenue.push({ date: d.toISOString().split("T")[0], collected: Math.round(dc * 100) / 100, total: Math.round(dt * 100) / 100 });
  }

  const testVolume = await db
    .select({
      testName: pathTestMasterTable.name,
      department: pathTestMasterTable.department,
      count: sql<number>`count(*)`,
    })
    .from(pathOrderTestsTable)
    .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
    .innerJoin(pathOrdersTable, eq(pathOrderTestsTable.orderId, pathOrdersTable.id))
    .where(gte(pathOrdersTable.createdAt, rangeStart))
    .groupBy(pathTestMasterTable.name, pathTestMasterTable.department)
    .orderBy(desc(sql`count(*)`))
    .limit(15);

  const deptVolume = await db
    .select({
      department: pathTestMasterTable.department,
      count: sql<number>`count(*)`,
    })
    .from(pathOrderTestsTable)
    .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
    .innerJoin(pathOrdersTable, eq(pathOrderTestsTable.orderId, pathOrdersTable.id))
    .where(gte(pathOrdersTable.createdAt, rangeStart))
    .groupBy(pathTestMasterTable.department)
    .orderBy(desc(sql`count(*)`));

  const tatConfigs = await db.select().from(pathTatConfigTable);
  const tatMap = new Map<number, any>();
  for (const c of tatConfigs) tatMap.set(c.testId, c);

  const tatRows = await db
    .select({
      department: pathTestMasterTable.department,
      testId: pathOrderTestsTable.testId,
      priority: pathOrdersTable.priority,
      tatMinutes: pathTestMasterTable.tatMinutes,
      collectedAt: pathSamplesTable.collectedAt,
      sampleCreatedAt: pathSamplesTable.createdAt,
      orderStatus: pathOrdersTable.status,
      dispatchedAt: pathReportsTable.dispatchedAt,
    })
    .from(pathSamplesTable)
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(pathOrderTestsTable, eq(pathOrderTestsTable.orderId, pathOrdersTable.id))
    .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
    .leftJoin(pathReportsTable, eq(pathReportsTable.orderId, pathOrdersTable.id))
    .where(gte(pathSamplesTable.createdAt, rangeStart));

  const deptTat: Record<string, { total: number; compliant: number }> = {};
  const seenTat = new Set<string>();
  for (const r of tatRows) {
    const key = `${r.department}-${r.testId}-${r.collectedAt || r.sampleCreatedAt}`;
    if (seenTat.has(key)) continue;
    seenTat.add(key);

    const tatConfig = tatMap.get(r.testId);
    const tatTarget = getTatForPriority(r.priority, tatConfig, r.tatMinutes);
    const startTime = r.collectedAt || r.sampleCreatedAt;
    const isCompleted = r.orderStatus === "completed" || r.orderStatus === "dispatched";
    const endTime = r.dispatchedAt;

    let actualTat: number;
    if (isCompleted && endTime) {
      actualTat = Math.floor((new Date(endTime).getTime() - new Date(startTime!).getTime()) / 60000);
    } else {
      actualTat = Math.floor((Date.now() - new Date(startTime!).getTime()) / 60000);
    }

    if (!deptTat[r.department]) deptTat[r.department] = { total: 0, compliant: 0 };
    deptTat[r.department].total++;
    if (actualTat <= tatTarget) deptTat[r.department].compliant++;
  }

  const tatCompliance = Object.entries(deptTat).map(([dept, v]) => ({
    department: dept,
    total: v.total,
    compliant: v.compliant,
    compliancePct: v.total > 0 ? Math.round((v.compliant / v.total) * 100) : 100,
  }));

  const qcRows = await db
    .select({
      passFail: pathQcLogTable.passFail,
      loggedAt: pathQcLogTable.loggedAt,
    })
    .from(pathQcLogTable)
    .where(gte(pathQcLogTable.loggedAt, rangeStart));

  let qcPass = 0, qcFail = 0;
  const qcDaily: Record<string, { pass: number; fail: number }> = {};
  for (const q of qcRows) {
    if (q.passFail === "pass") qcPass++;
    else qcFail++;
    const day = new Date(q.loggedAt).toISOString().split("T")[0];
    if (!qcDaily[day]) qcDaily[day] = { pass: 0, fail: 0 };
    if (q.passFail === "pass") qcDaily[day].pass++;
    else qcDaily[day].fail++;
  }

  const qcTrends: { date: string; pass: number; fail: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i);
    const day = d.toISOString().split("T")[0];
    qcTrends.push({ date: day, pass: qcDaily[day]?.pass || 0, fail: qcDaily[day]?.fail || 0 });
  }

  const dailySampleTrend: { date: string; received: number; completed: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i);
    const ds = new Date(d); ds.setHours(0, 0, 0, 0);
    const de = new Date(d); de.setHours(23, 59, 59, 999);
    const [recv] = await db.select({ count: sql<number>`count(*)` }).from(pathSamplesTable)
      .where(and(gte(pathSamplesTable.createdAt, ds), lte(pathSamplesTable.createdAt, de)));
    const [comp] = await db.select({ count: sql<number>`count(*)` }).from(pathOrdersTable)
      .where(and(gte(pathOrdersTable.createdAt, ds), lte(pathOrdersTable.createdAt, de), eq(pathOrdersTable.status, "completed")));
    dailySampleTrend.push({ date: d.toISOString().split("T")[0], received: Number(recv?.count ?? 0), completed: Number(comp?.count ?? 0) });
  }

  res.json({
    summary: {
      totalSamples: Number(totalSamples?.count ?? 0),
      pending: Number(pendingSamples?.count ?? 0),
      completed: Number(completedSamples?.count ?? 0),
      rejected: rejectedRows.length,
    },
    revenue: {
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      collected: Math.round(collectedRevenue * 100) / 100,
      pending: Math.round(pendingRevenue * 100) / 100,
      dailyTrend: dailyRevenue,
    },
    testVolume: testVolume.map(t => ({ testName: t.testName, department: t.department, count: Number(t.count) })),
    departmentVolume: deptVolume.map(d => ({ department: d.department, count: Number(d.count) })),
    tatCompliance,
    qc: {
      pass: qcPass,
      fail: qcFail,
      passPct: (qcPass + qcFail) > 0 ? Math.round((qcPass / (qcPass + qcFail)) * 100) : 100,
      trends: qcTrends,
    },
    sampleRejection: {
      total: rejectedRows.length,
      rate: Number(totalSamples?.count ?? 0) > 0 ? Math.round((rejectedRows.length / Number(totalSamples?.count ?? 0)) * 100) : 0,
      reasons: Object.entries(rejectionReasons).map(([reason, count]) => ({ reason, count })),
    },
    dailySampleTrend,
  });
});

export default router;
