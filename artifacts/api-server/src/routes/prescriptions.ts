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

const prescriptionSelect = {
  id: prescriptionsTable.id,
  patientId: prescriptionsTable.patientId,
  patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
  doctorId: prescriptionsTable.doctorId,
  doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
  visitId: prescriptionsTable.visitId,
  prescriptionType: prescriptionsTable.prescriptionType,
  medications: prescriptionsTable.medications,
  headerNote: prescriptionsTable.headerNote,
  footerNote: prescriptionsTable.footerNote,
  instructions: prescriptionsTable.instructions,
  diagnosis: prescriptionsTable.diagnosis,
  surgeryRecommendation: prescriptionsTable.surgeryRecommendation,
  pathologyTests: prescriptionsTable.pathologyTests,
  radiologyTests: prescriptionsTable.radiologyTests,
  notifyTo: prescriptionsTable.notifyTo,
  createdAt: prescriptionsTable.createdAt,
};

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
    .select(prescriptionSelect)
    .from(prescriptionsTable)
    .leftJoin(patientsTable, eq(prescriptionsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(prescriptionsTable.doctorId, doctorsTable.id))
    .orderBy(desc(prescriptionsTable.createdAt));

  const prescriptions = conditions.length > 0
    ? await baseQuery.where(conditions[0])
    : await baseQuery;

  res.json(prescriptions);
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
    prescriptionType: parsed.data.prescriptionType || "digital",
    medications: parsed.data.medications,
    headerNote: parsed.data.headerNote,
    footerNote: parsed.data.footerNote,
    instructions: parsed.data.instructions,
    diagnosis: parsed.data.diagnosis,
    surgeryRecommendation: parsed.data.surgeryRecommendation,
    pathologyTests: parsed.data.pathologyTests,
    radiologyTests: parsed.data.radiologyTests,
    notifyTo: parsed.data.notifyTo,
  }).returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  await db.insert(activityLogTable).values({
    type: "prescription",
    description: `${parsed.data.prescriptionType === "manual" ? "Manual" : "Digital"} prescription created for ${patient?.firstName} ${patient?.lastName}`,
    patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
  });

  if (parsed.data.pathologyTests && parsed.data.pathologyTests.length > 0) {
    const { labReportsTable } = await import("@workspace/db");
    for (const testName of parsed.data.pathologyTests) {
      await db.insert(labReportsTable).values({
        patientId: parsed.data.patientId,
        doctorId: parsed.data.doctorId,
        testName,
        testCategory: "pathology",
      });
    }
  }
  if (parsed.data.radiologyTests && parsed.data.radiologyTests.length > 0) {
    const { labReportsTable } = await import("@workspace/db");
    for (const testName of parsed.data.radiologyTests) {
      await db.insert(labReportsTable).values({
        patientId: parsed.data.patientId,
        doctorId: parsed.data.doctorId,
        testName,
        testCategory: "radiology",
      });
    }
  }

  res.status(201).json(prescription);
});

router.get("/prescriptions/:id", async (req, res): Promise<void> => {
  const params = GetPrescriptionParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [prescription] = await db
    .select(prescriptionSelect)
    .from(prescriptionsTable)
    .leftJoin(patientsTable, eq(prescriptionsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(prescriptionsTable.doctorId, doctorsTable.id))
    .where(eq(prescriptionsTable.id, params.data.id));

  if (!prescription) {
    res.status(404).json({ error: "Prescription not found" });
    return;
  }

  res.json(prescription);
});

export default router;
