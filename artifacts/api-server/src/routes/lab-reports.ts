import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, desc, sql, and, inArray } from "drizzle-orm";
import { db, labReportsTable, patientsTable, doctorsTable, activityLogTable } from "@workspace/db";
import { updateCheckupServiceByOrder } from "./health-checkup-billing";
import { resolveRequestBranchScope } from "../lib/branch-scope";
import { assertBranchAllowed } from "../middleware/require-permission";
import { emitLabResultFinalised } from "../services/public-api/domain-events";
import {
  ListLabReportsQueryParams,
  ListLabReportsResponse,
  CreateLabReportBody,
  GetLabReportParams,
  GetLabReportResponse,
  UpdateLabReportParams,
  UpdateLabReportBody,
  UpdateLabReportResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/lab-reports", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListLabReportsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let conditions: any[] = [];
  if (params.data.patientId) conditions.push(eq(labReportsTable.patientId, params.data.patientId));
  if (params.data.status) conditions.push(eq(labReportsTable.status, params.data.status));

  const branchScope = resolveRequestBranchScope(req);
  if (branchScope !== null) {
    if (branchScope.length === 0) { res.json([]); return; }
    conditions.push(inArray(patientsTable.registrationBranchId, branchScope));
  }

  const baseQuery = db
    .select({
      id: labReportsTable.id,
      patientId: labReportsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: labReportsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      testName: labReportsTable.testName,
      testCategory: labReportsTable.testCategory,
      status: labReportsTable.status,
      results: labReportsTable.results,
      normalRange: labReportsTable.normalRange,
      remarks: labReportsTable.remarks,
      orderedAt: labReportsTable.orderedAt,
      completedAt: labReportsTable.completedAt,
      createdAt: labReportsTable.createdAt,
    })
    .from(labReportsTable)
    .leftJoin(patientsTable, eq(labReportsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(labReportsTable.doctorId, doctorsTable.id))
    .orderBy(desc(labReportsTable.orderedAt));

  const reports = conditions.length > 0
    ? await baseQuery.where(and(...conditions))
    : await baseQuery;

  res.json(ListLabReportsResponse.parse(reports));
});

router.post("/lab-reports", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreateLabReportBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [targetPatient] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(patientsTable)
    .where(eq(patientsTable.id, parsed.data.patientId));
  if (!targetPatient) { res.status(404).json({ error: "Patient not found" }); return; }
  if (targetPatient.branchId != null && !assertBranchAllowed(req, res, targetPatient.branchId)) return;

  const u = (req as any).user || {};
  const [report] = await db.insert(labReportsTable).values({
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    testName: parsed.data.testName,
    testCategory: parsed.data.testCategory,
    normalRange: parsed.data.normalRange,
    orgId: u.orgId ?? null,
    entityId: u.entityId ?? null,
    branchId: targetPatient.branchId ?? u.branchId ?? null,
  } as any).returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  await db.insert(activityLogTable).values({
    type: "lab_report",
    description: `Lab test "${parsed.data.testName}" ordered for ${patient?.firstName} ${patient?.lastName}`,
    patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
  });

  res.status(201).json(report);
});

router.get("/lab-reports/:id", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetLabReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [report] = await db
    .select({
      id: labReportsTable.id,
      patientId: labReportsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: labReportsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      testName: labReportsTable.testName,
      testCategory: labReportsTable.testCategory,
      status: labReportsTable.status,
      results: labReportsTable.results,
      normalRange: labReportsTable.normalRange,
      remarks: labReportsTable.remarks,
      orderedAt: labReportsTable.orderedAt,
      completedAt: labReportsTable.completedAt,
      createdAt: labReportsTable.createdAt,
    })
    .from(labReportsTable)
    .leftJoin(patientsTable, eq(labReportsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(labReportsTable.doctorId, doctorsTable.id))
    .where(eq(labReportsTable.id, params.data.id));

  if (!report) {
    res.status(404).json({ error: "Lab report not found" });
    return;
  }

  const [pat] = await db.select({ branchId: patientsTable.registrationBranchId }).from(patientsTable).where(eq(patientsTable.id, report.patientId));
  if (pat?.branchId != null && !assertBranchAllowed(req, res, pat.branchId)) return;

  res.json(GetLabReportResponse.parse(report));
});

router.patch("/lab-reports/:id", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdateLabReportParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateLabReportBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [existing] = await db
    .select({
      patientId: labReportsTable.patientId,
      branchId: patientsTable.registrationBranchId,
      reportBranchId: labReportsTable.branchId,
      reportOrgId: labReportsTable.orgId,
    })
    .from(labReportsTable)
    .leftJoin(patientsTable, eq(labReportsTable.patientId, patientsTable.id))
    .where(eq(labReportsTable.id, params.data.id));
  if (!existing) { res.status(404).json({ error: "Lab report not found" }); return; }
  if (existing.branchId != null && !assertBranchAllowed(req, res, existing.branchId)) return;

  const updates: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.status === "completed") {
    updates.completedAt = new Date();
  }

  const [report] = await db.update(labReportsTable).set(updates).where(eq(labReportsTable.id, params.data.id)).returning();
  if (!report) {
    res.status(404).json({ error: "Lab report not found" });
    return;
  }

  if (parsed.data.status === "completed") {
    updateCheckupServiceByOrder(params.data.id, report.testCategory || "lab").catch(() => {});
    const u = (req as any).user || {};
    emitLabResultFinalised({
      orgId: Number(u.orgId ?? existing.reportOrgId ?? 0),
      report: {
        id: report.id,
        patient_id: report.patientId,
        doctor_id: report.doctorId,
        test_name: report.testName,
        test_category: report.testCategory,
        branch_id: existing.reportBranchId ?? existing.branchId ?? null,
        completed_at: report.completedAt,
      },
    });
  }

  res.json(UpdateLabReportResponse.parse(report));
});

export default router;
