import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, ilike, or, desc } from "drizzle-orm";
import { db, patientsTable, vitalsTable, opdVisitsTable, prescriptionsTable, labReportsTable, ipdAdmissionsTable } from "@workspace/db";
import {
  ListPatientsQueryParams,
  ListPatientsResponse,
  CreatePatientBody,
  GetPatientParams,
  GetPatientResponse,
  UpdatePatientParams,
  UpdatePatientBody,
  UpdatePatientResponse,
  DeletePatientParams,
  GetPatientTimelineParams,
  GetPatientTimelineResponse,
  GetPatientVitalsParams,
  GetPatientVitalsResponse,
  RecordVitalsParams,
  RecordVitalsBody,
} from "@workspace/api-zod";

const router: IRouter = Router();

function generateMRN(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `MRN-${timestamp}${random}`;
}

router.get("/patients", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListPatientsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const { search, limit, offset } = params.data;
  let query = db.select().from(patientsTable).orderBy(desc(patientsTable.createdAt)).$dynamic();

  if (search) {
    query = query.where(
      or(
        ilike(patientsTable.firstName, `%${search}%`),
        ilike(patientsTable.lastName, `%${search}%`),
        ilike(patientsTable.mrn, `%${search}%`),
        ilike(patientsTable.phone, `%${search}%`)
      )
    );
  }

  const patients = await query.limit(limit ?? 50).offset(offset ?? 0);
  const genderMap: Record<string, string> = { M: "male", F: "female", O: "other" };
  const mapped = patients.map((p: any) => ({
    ...p,
    gender: genderMap[p.gender] || p.gender,
  }));
  const parsed = ListPatientsResponse.safeParse(mapped);
  res.json(parsed.success ? parsed.data : mapped);
});

router.post("/patients", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreatePatientBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [patient] = await db.insert(patientsTable).values({
    ...parsed.data,
    mrn: generateMRN(),
    dateOfBirth: new Date(parsed.data.dateOfBirth),
  }).returning();

  res.status(201).json(GetPatientResponse.parse(patient));
});

router.get("/patients/:id", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetPatientParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, params.data.id));
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  res.json(GetPatientResponse.parse(patient));
});

router.patch("/patients/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdatePatientParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdatePatientBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [patient] = await db.update(patientsTable).set(parsed.data).where(eq(patientsTable.id, params.data.id)).returning();
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  res.json(UpdatePatientResponse.parse(patient));
});

router.delete("/patients/:id", requireAuth, requireRbac("opd",null,null,"void"), async (req, res): Promise<void> => {
  const params = DeletePatientParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [patient] = await db.delete(patientsTable).where(eq(patientsTable.id, params.data.id)).returning();
  if (!patient) {
    res.status(404).json({ error: "Patient not found" });
    return;
  }

  res.sendStatus(204);
});

router.get("/patients/:id/timeline", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetPatientTimelineParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const patientId = params.data.id;
  const timeline: Array<{ id: number; patientId: number; type: string; title: string; description: string | null; date: string; metadata: string | null }> = [];

  const visits = await db.select().from(opdVisitsTable).where(eq(opdVisitsTable.patientId, patientId));
  for (const v of visits) {
    timeline.push({
      id: v.id,
      patientId,
      type: "visit",
      title: `OPD Visit - ${v.chiefComplaint || "General Consultation"}`,
      description: v.diagnosis || v.notes || null,
      date: v.visitDate.toISOString(),
      metadata: null,
    });
  }

  const prescriptions = await db.select().from(prescriptionsTable).where(eq(prescriptionsTable.patientId, patientId));
  for (const p of prescriptions) {
    timeline.push({
      id: p.id + 10000,
      patientId,
      type: "prescription",
      title: `Prescription - ${p.diagnosis || "Medication Prescribed"}`,
      description: p.instructions || null,
      date: p.createdAt.toISOString(),
      metadata: null,
    });
  }

  const labs = await db.select().from(labReportsTable).where(eq(labReportsTable.patientId, patientId));
  for (const l of labs) {
    timeline.push({
      id: l.id + 20000,
      patientId,
      type: "lab_report",
      title: `Lab: ${l.testName}`,
      description: l.results || `Status: ${l.status}`,
      date: l.orderedAt.toISOString(),
      metadata: null,
    });
  }

  const admissions = await db.select().from(ipdAdmissionsTable).where(eq(ipdAdmissionsTable.patientId, patientId));
  for (const a of admissions) {
    timeline.push({
      id: a.id + 30000,
      patientId,
      type: "admission",
      title: `IPD Admission - ${a.diagnosis || "Admitted"}`,
      description: a.notes || null,
      date: a.admissionDate.toISOString(),
      metadata: null,
    });
    if (a.dischargeDate) {
      timeline.push({
        id: a.id + 40000,
        patientId,
        type: "discharge",
        title: "Discharged from IPD",
        description: a.notes || null,
        date: a.dischargeDate.toISOString(),
        metadata: null,
      });
    }
  }

  const vitals = await db.select().from(vitalsTable).where(eq(vitalsTable.patientId, patientId));
  for (const v of vitals) {
    const parts: string[] = [];
    if (v.bloodPressureSystolic && v.bloodPressureDiastolic) parts.push(`BP: ${v.bloodPressureSystolic}/${v.bloodPressureDiastolic}`);
    if (v.heartRate) parts.push(`HR: ${v.heartRate}`);
    if (v.temperature) parts.push(`Temp: ${v.temperature}°F`);
    timeline.push({
      id: v.id + 50000,
      patientId,
      type: "vitals",
      title: "Vitals Recorded",
      description: parts.join(", ") || null,
      date: v.recordedAt.toISOString(),
      metadata: null,
    });
  }

  timeline.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  res.json(GetPatientTimelineResponse.parse(timeline));
});

router.get("/patients/:id/vitals", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetPatientVitalsParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const vitals = await db.select().from(vitalsTable).where(eq(vitalsTable.patientId, params.data.id)).orderBy(desc(vitalsTable.recordedAt));
  res.json(GetPatientVitalsResponse.parse(vitals));
});

router.post("/patients/:id/vitals", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const params = RecordVitalsParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = RecordVitalsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [vitals] = await db.insert(vitalsTable).values({
    ...parsed.data,
    patientId: params.data.id,
  }).returning();

  res.status(201).json(vitals);
});

export default router;
