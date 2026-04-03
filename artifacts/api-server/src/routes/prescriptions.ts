import { Router, type IRouter } from "express";
import { eq, desc, sql } from "drizzle-orm";
import { db, prescriptionsTable, patientsTable, doctorsTable, activityLogTable } from "@workspace/db";
import {
  ListPrescriptionsQueryParams,
  ListPrescriptionsResponse,
  CreatePrescriptionBody,
  GetPrescriptionParams,
  GetPrescriptionResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/prescriptions", async (req, res): Promise<void> => {
  const params = ListPrescriptionsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let conditions = [];
  if (params.data.patientId) conditions.push(eq(prescriptionsTable.patientId, params.data.patientId));
  if (params.data.visitId) conditions.push(eq(prescriptionsTable.visitId, params.data.visitId));

  const baseQuery = db
    .select({
      id: prescriptionsTable.id,
      patientId: prescriptionsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: prescriptionsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      visitId: prescriptionsTable.visitId,
      medications: prescriptionsTable.medications,
      instructions: prescriptionsTable.instructions,
      diagnosis: prescriptionsTable.diagnosis,
      createdAt: prescriptionsTable.createdAt,
    })
    .from(prescriptionsTable)
    .leftJoin(patientsTable, eq(prescriptionsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(prescriptionsTable.doctorId, doctorsTable.id))
    .orderBy(desc(prescriptionsTable.createdAt));

  const prescriptions = conditions.length > 0
    ? await baseQuery.where(conditions[0])
    : await baseQuery;

  res.json(ListPrescriptionsResponse.parse(prescriptions));
});

router.post("/prescriptions", async (req, res): Promise<void> => {
  const parsed = CreatePrescriptionBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [prescription] = await db.insert(prescriptionsTable).values({
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    visitId: parsed.data.visitId,
    medications: parsed.data.medications,
    instructions: parsed.data.instructions,
    diagnosis: parsed.data.diagnosis,
  }).returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  await db.insert(activityLogTable).values({
    type: "prescription",
    description: `Prescription created for ${patient?.firstName} ${patient?.lastName}`,
    patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
  });

  res.status(201).json(prescription);
});

router.get("/prescriptions/:id", async (req, res): Promise<void> => {
  const params = GetPrescriptionParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [prescription] = await db
    .select({
      id: prescriptionsTable.id,
      patientId: prescriptionsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: prescriptionsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      visitId: prescriptionsTable.visitId,
      medications: prescriptionsTable.medications,
      instructions: prescriptionsTable.instructions,
      diagnosis: prescriptionsTable.diagnosis,
      createdAt: prescriptionsTable.createdAt,
    })
    .from(prescriptionsTable)
    .leftJoin(patientsTable, eq(prescriptionsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(prescriptionsTable.doctorId, doctorsTable.id))
    .where(eq(prescriptionsTable.id, params.data.id));

  if (!prescription) {
    res.status(404).json({ error: "Prescription not found" });
    return;
  }

  res.json(GetPrescriptionResponse.parse(prescription));
});

export default router;
