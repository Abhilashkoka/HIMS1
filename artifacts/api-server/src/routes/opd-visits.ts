import { Router, type IRouter } from "express";
import { eq, desc, sql } from "drizzle-orm";
import { db, opdVisitsTable, patientsTable, doctorsTable, activityLogTable } from "@workspace/db";
import {
  ListOpdVisitsQueryParams,
  ListOpdVisitsResponse,
  CreateOpdVisitBody,
  GetOpdVisitParams,
  GetOpdVisitResponse,
  UpdateOpdVisitParams,
  UpdateOpdVisitBody,
  UpdateOpdVisitResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/opd/visits", async (req, res): Promise<void> => {
  const params = ListOpdVisitsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let conditions = [];
  if (params.data.patientId) conditions.push(eq(opdVisitsTable.patientId, params.data.patientId));
  if (params.data.doctorId) conditions.push(eq(opdVisitsTable.doctorId, params.data.doctorId));

  const baseQuery = db
    .select({
      id: opdVisitsTable.id,
      patientId: opdVisitsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: opdVisitsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      visitDate: opdVisitsTable.visitDate,
      chiefComplaint: opdVisitsTable.chiefComplaint,
      diagnosis: opdVisitsTable.diagnosis,
      notes: opdVisitsTable.notes,
      followUpDate: opdVisitsTable.followUpDate,
      status: opdVisitsTable.status,
      createdAt: opdVisitsTable.createdAt,
      updatedAt: opdVisitsTable.updatedAt,
    })
    .from(opdVisitsTable)
    .leftJoin(patientsTable, eq(opdVisitsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(opdVisitsTable.doctorId, doctorsTable.id))
    .orderBy(desc(opdVisitsTable.visitDate));

  const visits = conditions.length > 0
    ? await baseQuery.where(conditions.length === 1 ? conditions[0] : undefined)
    : await baseQuery;

  res.json(ListOpdVisitsResponse.parse(visits));
});

router.post("/opd/visits", async (req, res): Promise<void> => {
  const parsed = CreateOpdVisitBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [visit] = await db.insert(opdVisitsTable).values({
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    chiefComplaint: parsed.data.chiefComplaint,
    diagnosis: parsed.data.diagnosis,
    notes: parsed.data.notes,
    followUpDate: parsed.data.followUpDate ? new Date(parsed.data.followUpDate) : null,
  }).returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  const [doctor] = await db.select().from(doctorsTable).where(eq(doctorsTable.id, parsed.data.doctorId));
  await db.insert(activityLogTable).values({
    type: "opd_visit",
    description: `OPD visit created for ${patient?.firstName} ${patient?.lastName}`,
    patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
    doctorName: doctor ? `Dr. ${doctor.firstName} ${doctor.lastName}` : null,
  });

  res.status(201).json(visit);
});

router.get("/opd/visits/:id", async (req, res): Promise<void> => {
  const params = GetOpdVisitParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [visit] = await db
    .select({
      id: opdVisitsTable.id,
      patientId: opdVisitsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: opdVisitsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      visitDate: opdVisitsTable.visitDate,
      chiefComplaint: opdVisitsTable.chiefComplaint,
      diagnosis: opdVisitsTable.diagnosis,
      notes: opdVisitsTable.notes,
      followUpDate: opdVisitsTable.followUpDate,
      status: opdVisitsTable.status,
      createdAt: opdVisitsTable.createdAt,
      updatedAt: opdVisitsTable.updatedAt,
    })
    .from(opdVisitsTable)
    .leftJoin(patientsTable, eq(opdVisitsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(opdVisitsTable.doctorId, doctorsTable.id))
    .where(eq(opdVisitsTable.id, params.data.id));

  if (!visit) {
    res.status(404).json({ error: "Visit not found" });
    return;
  }

  res.json(GetOpdVisitResponse.parse(visit));
});

router.patch("/opd/visits/:id", async (req, res): Promise<void> => {
  const params = UpdateOpdVisitParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateOpdVisitBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const updates: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.followUpDate) {
    updates.followUpDate = new Date(parsed.data.followUpDate);
  }

  const [visit] = await db.update(opdVisitsTable).set(updates).where(eq(opdVisitsTable.id, params.data.id)).returning();
  if (!visit) {
    res.status(404).json({ error: "Visit not found" });
    return;
  }

  res.json(UpdateOpdVisitResponse.parse(visit));
});

export default router;
