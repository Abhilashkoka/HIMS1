import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, and, sql, desc } from "drizzle-orm";
import { db, opdQueueTable, patientsTable, doctorsTable, activityLogTable, ipdAdmissionsTable, prescriptionsTable, labReportsTable, vitalsTable, casesTable } from "@workspace/db";
import {
  ListOpdQueueQueryParams,
  ListOpdQueueResponse,
  AddToOpdQueueBody,
  UpdateQueueEntryParams,
  UpdateQueueEntryBody,
  UpdateQueueEntryResponse,
  RemoveFromOpdQueueParams,
  GetQueueStatsResponse,
} from "@workspace/api-zod";
import { branchScopeWhere, resolveRequestBranchScope } from "../lib/branch-scope";

const router: IRouter = Router();

function getUserBranchId(req: any, fallback?: number | null): number | null {
  const u = req.user;
  if (!u) return null;
  if (u.role === "org_admin" || u.role === "super_admin") {
    return fallback ?? u.branchId ?? null;
  }
  return u.branchId ?? fallback ?? null;
}

router.get("/opd/queue", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListOpdQueueQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let conditions = [];
  if (params.data.status) conditions.push(eq(opdQueueTable.status, params.data.status));
  if (params.data.doctorId) conditions.push(eq(opdQueueTable.doctorId, params.data.doctorId));
  if (params.data.date) {
    const dateStart = new Date(params.data.date);
    dateStart.setHours(0, 0, 0, 0);
    const dateEnd = new Date(params.data.date);
    dateEnd.setHours(23, 59, 59, 999);
    conditions.push(sql`${opdQueueTable.checkInTime} >= ${dateStart}`);
    conditions.push(sql`${opdQueueTable.checkInTime} <= ${dateEnd}`);
  }

  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(opdQueueTable.branchId, scope);
  if (branchClause) conditions.push(branchClause);

  const query = db
    .select({
      id: opdQueueTable.id,
      patientId: opdQueueTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      patientGender: patientsTable.gender,
      patientPhone: patientsTable.phone,
      patientDateOfBirth: patientsTable.dateOfBirth,
      patientBloodGroup: patientsTable.bloodGroup,
      caseId: opdQueueTable.caseId,
      caseNumber: casesTable.caseNumber,
      doctorId: opdQueueTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      tokenNumber: opdQueueTable.tokenNumber,
      status: opdQueueTable.status,
      priority: opdQueueTable.priority,
      chiefComplaint: opdQueueTable.chiefComplaint,
      symptomsType: opdQueueTable.symptomsType,
      symptomsTitle: opdQueueTable.symptomsTitle,
      symptomsDescription: opdQueueTable.symptomsDescription,
      consultationNotes: opdQueueTable.consultationNotes,
      knownAllergies: opdQueueTable.knownAllergies,
      checkInTime: opdQueueTable.checkInTime,
      consultationStartTime: opdQueueTable.consultationStartTime,
      consultationEndTime: opdQueueTable.consultationEndTime,
      createdAt: opdQueueTable.createdAt,
    })
    .from(opdQueueTable)
    .leftJoin(patientsTable, eq(opdQueueTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(opdQueueTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(opdQueueTable.caseId, casesTable.id))
    .orderBy(opdQueueTable.tokenNumber);

  const entries = conditions.length > 0
    ? await query.where(and(...conditions))
    : await query;

  res.json(ListOpdQueueResponse.parse(entries));
});

router.post("/opd/queue", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = AddToOpdQueueBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const bodyBranchId = (req.body && (req.body.branch_id ?? req.body.branchId)) ?? null;
  const branchId = getUserBranchId(req, bodyBranchId);
  if (branchId == null) {
    res.status(400).json({ error: "branch_id is required" });
    return;
  }
  if (!assertBranchAllowed(req, res, branchId)) return;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const [maxToken] = await db
    .select({ max: sql<number>`COALESCE(MAX(${opdQueueTable.tokenNumber}), 0)` })
    .from(opdQueueTable)
    .where(and(
      sql`${opdQueueTable.checkInTime} >= ${today}`,
      sql`${opdQueueTable.checkInTime} <= ${todayEnd}`,
      eq(opdQueueTable.branchId, branchId),
    ));

  const tokenNumber = (maxToken?.max ?? 0) + 1;

  const seqResult = await db.execute(sql`SELECT nextval('case_number_seq') as seq`);
  const nextCaseNum = `CASE-${String(Number(seqResult.rows[0].seq)).padStart(5, "0")}`;
  const [newCase] = await db.insert(casesTable).values({
    caseNumber: nextCaseNum,
    patientId: parsed.data.patientId,
    type: "opd",
  }).returning();

  const [entry] = await db.insert(opdQueueTable).values({
    branchId,
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    caseId: newCase.id,
    tokenNumber,
    priority: parsed.data.priority || "normal",
    chiefComplaint: parsed.data.chiefComplaint,
  }).returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  await db.insert(activityLogTable).values({
    type: "queue_add",
    description: `Patient ${patient?.firstName} ${patient?.lastName} added to OPD queue (Token #${tokenNumber})`,
    patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
  });

  res.status(201).json(entry);
});

async function loadQueueEntryForBranchCheck(id: number) {
  const [row] = await db
    .select({ id: opdQueueTable.id, branchId: opdQueueTable.branchId })
    .from(opdQueueTable)
    .where(eq(opdQueueTable.id, id));
  return row;
}

router.patch("/opd/queue/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdateQueueEntryParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateQueueEntryBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const existing = await loadQueueEntryForBranchCheck(params.data.id);
  if (!existing) { res.status(404).json({ error: "Queue entry not found" }); return; }
  if (!assertBranchAllowed(req, res, existing.branchId)) return;

  const updates: Record<string, unknown> = {};
  if (parsed.data.status) {
    updates.status = parsed.data.status;
    if (parsed.data.status === "in_consultation") {
      updates.consultationStartTime = new Date();
    } else if (parsed.data.status === "completed") {
      updates.consultationEndTime = new Date();
    }
  }
  if (parsed.data.symptomsType !== undefined) updates.symptomsType = parsed.data.symptomsType;
  if (parsed.data.symptomsTitle !== undefined) updates.symptomsTitle = parsed.data.symptomsTitle;
  if (parsed.data.symptomsDescription !== undefined) updates.symptomsDescription = parsed.data.symptomsDescription;
  if (parsed.data.consultationNotes !== undefined) updates.consultationNotes = parsed.data.consultationNotes;
  if (parsed.data.knownAllergies !== undefined) updates.knownAllergies = parsed.data.knownAllergies;

  const [entry] = await db.update(opdQueueTable).set(updates).where(eq(opdQueueTable.id, params.data.id)).returning();
  if (!entry) {
    res.status(404).json({ error: "Queue entry not found" });
    return;
  }

  res.json(UpdateQueueEntryResponse.parse(entry));
});

router.delete("/opd/queue/:id", requireAuth, requireRbac("opd",null,null,"void"), async (req, res): Promise<void> => {
  const params = RemoveFromOpdQueueParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const existing = await loadQueueEntryForBranchCheck(params.data.id);
  if (!existing) { res.status(404).json({ error: "Queue entry not found" }); return; }
  if (!assertBranchAllowed(req, res, existing.branchId)) return;

  const [entry] = await db.delete(opdQueueTable).where(eq(opdQueueTable.id, params.data.id)).returning();
  if (!entry) {
    res.status(404).json({ error: "Queue entry not found" });
    return;
  }

  res.sendStatus(204);
});

router.get("/opd/queue/stats", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(opdQueueTable.branchId, scope);

  const todayCondition = and(
    sql`${opdQueueTable.checkInTime} >= ${today}`,
    sql`${opdQueueTable.checkInTime} <= ${todayEnd}`,
    ...(branchClause ? [branchClause] : []),
  );

  const [stats] = await db
    .select({
      totalWaiting: sql<number>`COUNT(*) FILTER (WHERE ${opdQueueTable.status} = 'waiting')`,
      totalInConsultation: sql<number>`COUNT(*) FILTER (WHERE ${opdQueueTable.status} = 'in_consultation')`,
      totalCompleted: sql<number>`COUNT(*) FILTER (WHERE ${opdQueueTable.status} = 'completed')`,
      totalToday: sql<number>`COUNT(*)`,
      averageWaitTime: sql<number>`COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(${opdQueueTable.consultationStartTime}, NOW()) - ${opdQueueTable.checkInTime})) / 60) FILTER (WHERE ${opdQueueTable.status} != 'cancelled'), 0)`,
    })
    .from(opdQueueTable)
    .where(todayCondition!);

  res.json(GetQueueStatsResponse.parse({
    totalWaiting: Number(stats?.totalWaiting ?? 0),
    totalInConsultation: Number(stats?.totalInConsultation ?? 0),
    totalCompleted: Number(stats?.totalCompleted ?? 0),
    totalToday: Number(stats?.totalToday ?? 0),
    averageWaitTime: Math.round(Number(stats?.averageWaitTime ?? 0)),
  }));
});

router.post("/opd/queue/:id/transfer-to-ipd", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const queueId = parseInt(req.params.id);
  if (isNaN(queueId)) {
    res.status(400).json({ error: "Invalid queue ID" });
    return;
  }

  const [queueEntry] = await db
    .select({
      id: opdQueueTable.id,
      branchId: opdQueueTable.branchId,
      patientId: opdQueueTable.patientId,
      doctorId: opdQueueTable.doctorId,
      chiefComplaint: opdQueueTable.chiefComplaint,
      consultationNotes: opdQueueTable.consultationNotes,
      status: opdQueueTable.status,
    })
    .from(opdQueueTable)
    .where(eq(opdQueueTable.id, queueId));

  if (!queueEntry) {
    res.status(404).json({ error: "Queue entry not found" });
    return;
  }

  if (!assertBranchAllowed(req, res, queueEntry.branchId)) return;

  const { diagnosis, notes } = req.body || {};

  const [admission] = await db.insert(ipdAdmissionsTable).values({
    patientId: queueEntry.patientId,
    doctorId: queueEntry.doctorId,
    diagnosis: diagnosis || queueEntry.chiefComplaint || null,
    notes: notes || queueEntry.consultationNotes || null,
  }).returning();

  await db.update(opdQueueTable).set({
    status: "completed",
    consultationEndTime: new Date(),
  }).where(eq(opdQueueTable.id, queueId));

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, queueEntry.patientId));
  const patientName = patient ? `${patient.firstName} ${patient.lastName}` : "Unknown";

  await db.insert(activityLogTable).values({
    type: "transfer",
    description: `Patient ${patientName} transferred from OPD to IPD (Admission #${admission.id})`,
    patientName,
  });

  res.status(201).json({
    message: "Patient transferred to IPD successfully",
    admissionId: admission.id,
    patientName,
  });
});

export default router;
