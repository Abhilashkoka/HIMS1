import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, desc, sql, max, inArray, and } from "drizzle-orm";
import { db, prescriptionsTable, patientsTable, doctorsTable, activityLogTable } from "@workspace/db";
import { pathOrdersTable, pathOrderTestsTable, pathTestMasterTable } from "@workspace/db";
import { resolveRequestBranchScope, branchScopeWhere, patientInScope } from "../lib/branch-scope";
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

router.get("/prescriptions", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListPrescriptionsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let conditions: any[] = [];
  if (params.data.patientId) conditions.push(eq(prescriptionsTable.patientId, params.data.patientId));
  if (params.data.visitId) conditions.push(eq(prescriptionsTable.visitId, params.data.visitId));
  const branchWhere = branchScopeWhere(patientsTable.registrationBranchId, resolveRequestBranchScope(req));
  if (branchWhere) conditions.push(branchWhere);

  const baseQuery = db
    .select(prescriptionSelect)
    .from(prescriptionsTable)
    .leftJoin(patientsTable, eq(prescriptionsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(prescriptionsTable.doctorId, doctorsTable.id))
    .orderBy(desc(prescriptionsTable.createdAt));

  const prescriptions = conditions.length > 0
    ? await baseQuery.where(conditions.length === 1 ? conditions[0] : and(...conditions))
    : await baseQuery;

  res.json(prescriptions);
});

router.post("/prescriptions", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreatePrescriptionBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  try {
    if (!(await patientInScope(req, res, parsed.data.patientId))) return;
    const { labReportsTable } = await import("@workspace/db");

    const u = (req as any).user || {};
    // Source branch from patient registration as the canonical anchor
    const [pat] = await db.select({ b: patientsTable.registrationBranchId }).from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
    const result = await db.transaction(async (tx) => {
      const [prescription] = await tx.insert(prescriptionsTable).values({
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
        orgId: u.orgId ?? null,
        entityId: u.entityId ?? null,
        branchId: pat?.b ?? u.branchId ?? null,
      } as any).returning();

      const [patient] = await tx.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
      const patientName = patient ? `${patient.firstName} ${patient.lastName}` : null;

      await tx.insert(activityLogTable).values({
        type: "prescription",
        description: `${parsed.data.prescriptionType === "manual" ? "Manual" : "Digital"} prescription created for ${patientName}`,
        patientName,
      });

      if (parsed.data.pathologyTests && parsed.data.pathologyTests.length > 0) {
        for (const testName of parsed.data.pathologyTests) {
          await tx.insert(labReportsTable).values({
            patientId: parsed.data.patientId,
            doctorId: parsed.data.doctorId,
            testName,
            testCategory: "pathology",
            orgId: u.orgId ?? null,
            entityId: u.entityId ?? null,
            branchId: pat?.b ?? u.branchId ?? null,
          } as any);
        }

        const matchedTests = await tx
          .select({ id: pathTestMasterTable.id, name: pathTestMasterTable.name })
          .from(pathTestMasterTable)
          .where(inArray(pathTestMasterTable.name, parsed.data.pathologyTests));

        if (matchedTests.length > 0) {
          const [maxRow] = await tx
            .select({ maxNum: max(pathOrdersTable.orderNumber) })
            .from(pathOrdersTable);
          let nextNum = 1;
          if (maxRow?.maxNum) {
            const m = maxRow.maxNum.match(/(\d+)$/);
            if (m) nextNum = parseInt(m[1], 10) + 1;
          }
          const orderNumber = `LO-${String(nextNum).padStart(5, "0")}`;

          const visitType = parsed.data.visitId ? "opd" : "ipd";

          const [pathOrder] = await tx
            .insert(pathOrdersTable)
            .values({
              orderNumber,
              patientId: parsed.data.patientId,
              doctorId: parsed.data.doctorId,
              visitType,
              caseId: (parsed.data as any).caseId || null,
              priority: "routine",
            })
            .returning();

          await tx.insert(pathOrderTestsTable).values(
            matchedTests.map((t) => ({
              orderId: pathOrder.id,
              testId: t.id,
            }))
          );

          await tx.insert(activityLogTable).values({
            type: "path_order_created",
            description: `Lab order ${orderNumber} created with ${matchedTests.length} tests`,
            patientName,
          });
        }
      }

      if (parsed.data.radiologyTests && parsed.data.radiologyTests.length > 0) {
        for (const testName of parsed.data.radiologyTests) {
          await tx.insert(labReportsTable).values({
            patientId: parsed.data.patientId,
            doctorId: parsed.data.doctorId,
            testName,
            testCategory: "radiology",
            orgId: u.orgId ?? null,
            entityId: u.entityId ?? null,
            branchId: pat?.b ?? u.branchId ?? null,
          } as any);
        }
      }

      return prescription;
    });

    res.status(201).json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || "Failed to create prescription" });
  }
});

router.get("/prescriptions/:id", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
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

  if (prescription.patientId != null && !(await patientInScope(req, res, prescription.patientId))) return;

  res.json(prescription);
});

export default router;
