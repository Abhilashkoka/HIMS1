import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, ilike, or, desc, and, type SQL } from "drizzle-orm";
import { db, patientsTable, vitalsTable, opdVisitsTable, prescriptionsTable, labReportsTable, ipdAdmissionsTable } from "@workspace/db";
import { resolveRequestBranchScope, branchScopeWhereNullable, isBranchAllowed } from "../lib/branch-scope";
import { isBeforeRegisteredAtFloor, registeredAtFloorError } from "../lib/registered-at-floor";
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
import { z } from "zod";

const router: IRouter = Router();

function generateMRN(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `MRN-${timestamp}${random}`;
}

type RegisteredAtParse =
  | { ok: true; value: Date | null }
  | { ok: false; error: string };

function parseOptionalRegisteredAt(raw: unknown): RegisteredAtParse {
  if (raw == null || raw === "") return { ok: true, value: null };
  const d = raw instanceof Date ? raw : new Date(raw as string);
  if (Number.isNaN(d.getTime())) {
    return { ok: false, error: "Invalid registeredAt timestamp" };
  }
  if (d.getTime() > Date.now() + 60_000) {
    return { ok: false, error: "registeredAt cannot be in the future" };
  }
  // Task #1065: reject obviously-bad backdated typos (e.g. 1925 / 0202)
  // that would otherwise pollute partner exports.
  if (isBeforeRegisteredAtFloor(d)) {
    return { ok: false, error: registeredAtFloorError() };
  }
  return { ok: true, value: d };
}

type PatientInsert = typeof patientsTable.$inferInsert;

router.get("/patients", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListPatientsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const { search, limit, offset } = params.data;
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhereNullable(patientsTable.registrationBranchId, scope);
  const searchClause = search
    ? or(
        ilike(patientsTable.firstName, `%${search}%`),
        ilike(patientsTable.lastName, `%${search}%`),
        ilike(patientsTable.mrn, `%${search}%`),
        ilike(patientsTable.phone, `%${search}%`)
      )
    : undefined;
  const where = branchClause && searchClause
    ? and(branchClause, searchClause)
    : (branchClause ?? searchClause);
  let query = db.select().from(patientsTable).orderBy(desc(patientsTable.createdAt)).$dynamic();
  if (where) query = query.where(where as SQL);

  const patients = await query.limit(limit ?? 50).offset(offset ?? 0);
  const genderMap: Record<string, string> = { M: "male", F: "female", O: "other" };
  const mapped = patients.map((p: any) => ({
    ...p,
    gender: genderMap[p.gender] || p.gender,
  }));
  const parsed = ListPatientsResponse.safeParse(mapped);
  res.json(parsed.success ? parsed.data : mapped);
});

// Helper: load a patient and verify the caller's branch scope. Returns the
// patient row or sends 404 (to avoid leaking existence) and returns null.
async function loadPatientInScope(req: any, res: any, id: number) {
  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, id));
  if (!patient) { res.status(404).json({ error: "Patient not found" }); return null; }
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return patient;
  if (patient.registrationBranchId == null) return patient; // legacy unbranded
  if (!isBranchAllowed(scope, patient.registrationBranchId)) {
    res.status(404).json({ error: "Patient not found" });
    return null;
  }
  return patient;
}

router.post("/patients", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreatePatientBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const scope = resolveRequestBranchScope(req);
  // For non-admins, force the patient's registration branch to the caller's branch
  // (or first allowed branch). Admins use whatever the body provides (or null).
  let registrationBranchId: number | null = (parsed.data as any).registrationBranchId ?? null;
  if (scope !== null) {
    const callerBranch = (req as any).user?.branchId ?? scope[0];
    if (!callerBranch) { res.status(403).json({ error: "Caller has no branch assigned" }); return; }
    if (registrationBranchId != null && !isBranchAllowed(scope, registrationBranchId)) {
      res.status(403).json({ error: "Cannot create patient in another branch" });
      return;
    }
    registrationBranchId = registrationBranchId ?? callerBranch;
  }

  const raParse = parseOptionalRegisteredAt(
    (parsed.data as { registeredAt?: string | null }).registeredAt,
  );
  if (!raParse.ok) {
    res.status(400).json({ error: raParse.error });
    return;
  }

  const { registeredAt: _omit, ...patientFields } = parsed.data as
    & typeof parsed.data
    & { registeredAt?: unknown };
  void _omit;

  const insertValues: PatientInsert = {
    ...patientFields,
    mrn: generateMRN(),
    dateOfBirth: new Date(parsed.data.dateOfBirth),
    registrationBranchId,
    ...(raParse.value ? { registeredAt: raParse.value } : {}),
  };

  const [patient] = await db.insert(patientsTable).values(insertValues).returning();

  res.status(201).json(GetPatientResponse.parse(patient));
});

// Bulk import endpoint for backfilling patients migrated from another
// EMR. Each row is processed independently so a single bad row does
// not poison the rest. Rows accept either `registeredAt` (camelCase,
// matching the JSON API) or `registered_at` (snake_case, matching the
// OPD route and typical CSV/legacy-export shapes).
const BulkImportPatientsBody = z.object({
  patients: z.array(z.record(z.string(), z.unknown())).min(1).max(500),
});

router.post(
  "/patients/bulk-import",
  requireAuth,
  requireRbac("opd", null, null, "create"),
  async (req, res): Promise<void> => {
    const bodyParsed = BulkImportPatientsBody.safeParse(req.body);
    if (!bodyParsed.success) {
      res.status(400).json({ error: bodyParsed.error.message });
      return;
    }

    const scope = resolveRequestBranchScope(req);
    const callerBranch = (req as any).user?.branchId ?? (scope?.[0] ?? null);

    const results: Array<{
      index: number;
      ok: boolean;
      id?: number;
      mrn?: string;
      registeredAt?: string;
      error?: string;
    }> = [];

    for (let i = 0; i < bodyParsed.data.patients.length; i++) {
      const row = bodyParsed.data.patients[i];
      // Accept snake_case `registered_at` as a synonym for the
      // camelCase `registeredAt` field. CSV importers and partner
      // migration scripts typically emit snake_case.
      const normalizedRow: Record<string, unknown> = { ...row };
      if (
        normalizedRow.registeredAt === undefined &&
        normalizedRow.registered_at !== undefined
      ) {
        normalizedRow.registeredAt = normalizedRow.registered_at;
      }
      delete normalizedRow.registered_at;

      const parsed = CreatePatientBody.safeParse(normalizedRow);
      if (!parsed.success) {
        results.push({ index: i, ok: false, error: parsed.error.message });
        continue;
      }

      let registrationBranchId: number | null =
        (parsed.data as { registrationBranchId?: number | null })
          .registrationBranchId ?? null;
      if (scope !== null) {
        if (!callerBranch) {
          results.push({ index: i, ok: false, error: "Caller has no branch assigned" });
          continue;
        }
        if (
          registrationBranchId != null &&
          !isBranchAllowed(scope, registrationBranchId)
        ) {
          results.push({
            index: i,
            ok: false,
            error: "Cannot create patient in another branch",
          });
          continue;
        }
        registrationBranchId = registrationBranchId ?? callerBranch;
      }

      const raParse = parseOptionalRegisteredAt(
        (parsed.data as { registeredAt?: string | null }).registeredAt,
      );
      if (!raParse.ok) {
        results.push({ index: i, ok: false, error: raParse.error });
        continue;
      }

      const { registeredAt: _omit, ...patientFields } = parsed.data as
        & typeof parsed.data
        & { registeredAt?: unknown };
      void _omit;

      const insertValues: PatientInsert = {
        ...patientFields,
        mrn: generateMRN(),
        dateOfBirth: new Date(parsed.data.dateOfBirth),
        registrationBranchId,
        ...(raParse.value ? { registeredAt: raParse.value } : {}),
      };

      try {
        const [patient] = await db
          .insert(patientsTable)
          .values(insertValues)
          .returning();
        results.push({
          index: i,
          ok: true,
          id: Number(patient.id),
          mrn: patient.mrn,
          registeredAt: patient.registeredAt.toISOString(),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Insert failed";
        results.push({ index: i, ok: false, error: message });
      }
    }

    const created = results.filter((r) => r.ok).length;
    const failed = results.length - created;
    res.status(failed === 0 ? 201 : 207).json({
      total: results.length,
      created,
      failed,
      results,
    });
  },
);

router.get("/patients/:id", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetPatientParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const patient = await loadPatientInScope(req, res, params.data.id);
  if (!patient) return;
  res.json(GetPatientResponse.parse(patient));
});

router.patch("/patients/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdatePatientParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }
  const parsed = UpdatePatientBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const existing = await loadPatientInScope(req, res, params.data.id);
  if (!existing) return;
  // Prevent branch-scoped users from re-assigning a patient to another branch
  const scope = resolveRequestBranchScope(req);
  const newBranchId = (parsed.data as any).registrationBranchId;
  if (scope !== null && newBranchId != null && !isBranchAllowed(scope, newBranchId)) {
    res.status(403).json({ error: "Cannot move patient to a branch outside your scope" });
    return;
  }

  const [patient] = await db.update(patientsTable).set(parsed.data).where(eq(patientsTable.id, params.data.id)).returning();
  if (!patient) { res.status(404).json({ error: "Patient not found" }); return; }
  res.json(UpdatePatientResponse.parse(patient));
});

router.delete("/patients/:id", requireAuth, requireRbac("opd",null,null,"void"), async (req, res): Promise<void> => {
  const params = DeletePatientParams.safeParse(req.params);
  if (!params.success) { res.status(400).json({ error: params.error.message }); return; }

  const existing = await loadPatientInScope(req, res, params.data.id);
  if (!existing) return;

  const [patient] = await db.delete(patientsTable).where(eq(patientsTable.id, params.data.id)).returning();
  if (!patient) { res.status(404).json({ error: "Patient not found" }); return; }
  res.sendStatus(204);
});

router.get("/patients/:id/timeline", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetPatientTimelineParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const gate = await loadPatientInScope(req, res, params.data.id);
  if (!gate) return;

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
  if (!(await loadPatientInScope(req, res, params.data.id))) return;

  const vitals = await db.select().from(vitalsTable).where(eq(vitalsTable.patientId, params.data.id)).orderBy(desc(vitalsTable.recordedAt));
  res.json(GetPatientVitalsResponse.parse(vitals));
});

router.post("/patients/:id/vitals", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const params = RecordVitalsParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  if (!(await loadPatientInScope(req, res, params.data.id))) return;

  const parsed = RecordVitalsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const u = (req as any).user || {};
  const [pat] = await db.select({ b: patientsTable.registrationBranchId }).from(patientsTable).where(eq(patientsTable.id, params.data.id));
  const [vitals] = await db.insert(vitalsTable).values({
    ...parsed.data,
    patientId: params.data.id,
    orgId: u.orgId ?? null,
    entityId: u.entityId ?? null,
    branchId: pat?.b ?? u.branchId ?? null,
  } as any).returning();

  res.status(201).json(vitals);
});

export default router;
