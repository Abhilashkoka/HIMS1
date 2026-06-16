import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { assertPaidOrOverridden } from "../lib/payment-gate";
import { Router, type IRouter } from "express";
import { eq, desc, sql, and, count, max, lte, gte, inArray } from "drizzle-orm";
import { generateLabReportPdf } from "../services/labReportPdf";
import { enqueueLabReportPdf } from "../services/jobs";
import { db } from "@workspace/db";
import {
  pathTestMasterTable,
  pathOrdersTable,
  pathOrderTestsTable,
  pathSamplesTable,
  pathResultsTable,
  pathReferenceRangesTable,
  pathBillingTable,
  pathReportsTable,
  pathQcLogTable,
  pathCriticalAlertsTable,
  pathSampleEventsTable,
  pathTatConfigTable,
  patientsTable,
  doctorsTable,
  casesTable,
  labReportsTable,
  activityLogTable,
} from "@workspace/db/schema";
import { paramId } from "../lib/query";
import { mirrorLabTestToSrm } from "../lib/srm-mirror";
import {
  CreatePathTestMasterBody,
  UpdatePathTestMasterBody,
  CreatePathOrderBody,
  UpdatePathOrderBody,
  CreatePathSampleBody,
  UpdatePathSampleBody,
  CreatePathResultsBody,
  SubmitPathResultBody,
  RejectPathResultBody,
  ApprovePathResultBody,
  CreatePathBillBody,
  UpdatePathBillBody,
  CreatePathReportBody,
  CreatePathQcLogBody,
  CreatePathCriticalAlertBody,
  AcknowledgePathCriticalAlertBody,
  UpsertPathTatConfigBody,
} from "@workspace/api-zod";
import { resolveRequestBranchScope } from "../lib/branch-scope";
import { assertBranchAllowed } from "../middleware/require-permission";

const router: IRouter = Router();

/**
 * Path/Lab tables (path_orders, path_samples, path_results, path_billing, path_reports,
 * lab_reports) do not carry their own branch_id column. They are scoped indirectly
 * through the linked patient's `patients.registration_branch_id`. Org/super admins
 * (resolveRequestBranchScope === null) bypass this filter.
 */
function patientBranchInArray(scope: number[]) {
  return inArray(patientsTable.registrationBranchId, scope);
}

function validId(val: string | number): number | null {
  const n = Number(val);
  if (isNaN(n) || n <= 0 || !Number.isInteger(n)) return null;
  return n;
}

async function nextSeqNumber(
  table: any,
  column: any,
  prefix: string,
  pad: number
): Promise<string> {
  const [row] = await db
    .select({ maxNum: max(column) })
    .from(table);
  const last = row?.maxNum;
  let next = 1;
  if (last) {
    const m = last.match(/(\d+)$/);
    if (m) next = parseInt(m[1], 10) + 1;
  }
  return `${prefix}${String(next).padStart(pad, "0")}`;
}

function dbError(res: any, err: any) {
  if (err?.code === "23503") {
    res.status(400).json({ error: "Referenced record does not exist" });
  } else if (err?.code === "23505") {
    res.status(409).json({ error: "Duplicate entry" });
  } else {
    console.error("DB error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
}

router.get("/pathology/test-master", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const department = req.query.department as string | undefined;
  const active = req.query.active as string | undefined;

  const conditions: any[] = [];
  if (department) conditions.push(eq(pathTestMasterTable.department, department));
  if (active !== undefined) conditions.push(eq(pathTestMasterTable.isActive, active === "true"));

  const tests = await db
    .select()
    .from(pathTestMasterTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(pathTestMasterTable.name);

  res.json(tests);
});

router.get("/pathology/test-master/:id", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid test ID" }); return; }
  const [test] = await db.select().from(pathTestMasterTable).where(eq(pathTestMasterTable.id, id));
  if (!test) { res.status(404).json({ error: "Test not found" }); return; }
  res.json(test);
});

router.post("/pathology/test-master", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathTestMasterBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [test] = await db.insert(pathTestMasterTable).values(body.data as any).returning();
    if (test?.id) await mirrorLabTestToSrm(test.id);
    res.status(201).json(test);
  } catch (err: any) { dbError(res, err); }
});

router.patch("/pathology/test-master/:id", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid test ID" }); return; }
  const body = UpdatePathTestMasterBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { parameters, ...rest } = body.data;
    const updates: Partial<typeof pathTestMasterTable.$inferInsert> = { ...rest };
    if (parameters !== undefined) {
      updates.parameters = parameters === null
        ? null
        : parameters.map((p) => ({
            name: p.name ?? "",
            unit: p.unit ?? "",
            normalRange: p.normalRange ?? "",
            method: p.method,
          }));
    }
    const [test] = await db
      .update(pathTestMasterTable)
      .set(updates)
      .where(eq(pathTestMasterTable.id, id))
      .returning();
    if (!test) { res.status(404).json({ error: "Test not found" }); return; }
    await mirrorLabTestToSrm(test.id);
    res.json(test);
  } catch (err: any) { dbError(res, err); }
});

router.get("/pathology/orders", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? validId(req.query.patientId as string) : undefined;
  const status = req.query.status as string | undefined;
  const priority = req.query.priority as string | undefined;

  const conditions: any[] = [];
  if (patientId) conditions.push(eq(pathOrdersTable.patientId, patientId));
  if (status) conditions.push(eq(pathOrdersTable.status, status));
  if (priority) conditions.push(eq(pathOrdersTable.priority, priority));

  const branchScope = resolveRequestBranchScope(req);
  if (branchScope !== null) {
    if (branchScope.length === 0) { res.json([]); return; }
    conditions.push(patientBranchInArray(branchScope));
  }

  const orders = await db
    .select({
      id: pathOrdersTable.id,
      orderNumber: pathOrdersTable.orderNumber,
      patientId: pathOrdersTable.patientId,
      doctorId: pathOrdersTable.doctorId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorName: sql<string>`concat('Dr. ', ${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      visitType: pathOrdersTable.visitType,
      caseId: pathOrdersTable.caseId,
      caseNumber: casesTable.caseNumber,
      priority: pathOrdersTable.priority,
      status: pathOrdersTable.status,
      testCount: sql<number>`(SELECT count(*) FROM path_order_tests WHERE order_id = ${pathOrdersTable.id})::int`,
      tubeColours: sql<string[]>`(SELECT COALESCE(array_agg(DISTINCT tm.tube_colour) FILTER (WHERE tm.tube_colour IS NOT NULL), '{}') FROM path_order_tests ot JOIN path_test_master tm ON tm.id = ot.test_id WHERE ot.order_id = ${pathOrdersTable.id})`,
      createdAt: pathOrdersTable.createdAt,
    })
    .from(pathOrdersTable)
    .leftJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(pathOrdersTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(pathOrdersTable.caseId, casesTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathOrdersTable.createdAt));

  res.json(orders);
});

router.get("/pathology/orders/:id", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid order ID" }); return; }

  const [order] = await db
    .select({
      id: pathOrdersTable.id,
      orderNumber: pathOrdersTable.orderNumber,
      patientId: pathOrdersTable.patientId,
      doctorId: pathOrdersTable.doctorId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorName: sql<string>`concat('Dr. ', ${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      visitType: pathOrdersTable.visitType,
      caseId: pathOrdersTable.caseId,
      caseNumber: casesTable.caseNumber,
      priority: pathOrdersTable.priority,
      status: pathOrdersTable.status,
      createdAt: pathOrdersTable.createdAt,
    })
    .from(pathOrdersTable)
    .leftJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(pathOrdersTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(pathOrdersTable.caseId, casesTable.id))
    .where(eq(pathOrdersTable.id, id));

  if (!order) { res.status(404).json({ error: "Order not found" }); return; }

  const [pat] = await db.select({ branchId: patientsTable.registrationBranchId }).from(patientsTable).where(eq(patientsTable.id, order.patientId));
  if (pat?.branchId != null && !assertBranchAllowed(req, res, pat.branchId)) return;

  const tests = await db
    .select({
      id: pathOrderTestsTable.id,
      testId: pathOrderTestsTable.testId,
      testName: pathTestMasterTable.name,
      status: pathOrderTestsTable.status,
    })
    .from(pathOrderTestsTable)
    .leftJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
    .where(eq(pathOrderTestsTable.orderId, id));

  const samples = await db
    .select()
    .from(pathSamplesTable)
    .where(eq(pathSamplesTable.orderId, id))
    .orderBy(desc(pathSamplesTable.createdAt));

  res.json({ ...order, tests, samples });
});

router.post("/pathology/orders", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathOrderBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [pat] = await db
      .select({ branchId: patientsTable.registrationBranchId })
      .from(patientsTable)
      .where(eq(patientsTable.id, body.data.patientId));
    if (!pat) { res.status(404).json({ error: "Patient not found" }); return; }
    if (pat.branchId != null && !assertBranchAllowed(req, res, pat.branchId)) return;

    let validatedCaseId: number | null = null;
    if (body.data.caseId) {
      const [linkedCase] = await db
        .select({ id: casesTable.id })
        .from(casesTable)
        .where(and(eq(casesTable.id, body.data.caseId), eq(casesTable.patientId, body.data.patientId)));
      if (!linkedCase) {
        res.status(400).json({ error: "Case does not belong to this patient" });
        return;
      }
      validatedCaseId = linkedCase.id;
    }

    const result = await db.transaction(async (tx) => {
      const orderNumber = await nextSeqNumber(pathOrdersTable, pathOrdersTable.orderNumber, "LO-", 5);
      const [order] = await tx
        .insert(pathOrdersTable)
        .values({
          orderNumber,
          patientId: body.data.patientId,
          doctorId: body.data.doctorId,
          visitType: body.data.visitType || "opd",
          caseId: validatedCaseId,
          priority: body.data.priority || "routine",
        })
        .returning();

      if (body.data.testIds && body.data.testIds.length > 0) {
        await tx.insert(pathOrderTestsTable).values(
          body.data.testIds.map((testId: number) => ({
            orderId: order.id,
            testId,
          }))
        );
      }

      await tx.insert(activityLogTable).values({
        type: "path_order_created",
        description: `Lab order ${orderNumber} created with ${body.data.testIds?.length || 0} tests`,
      });

      return { ...order, testCount: body.data.testIds?.length || 0 };
    });

    res.status(201).json(result);
  } catch (err: any) { dbError(res, err); }
});

router.patch("/pathology/orders/:id", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid order ID" }); return; }
  const body = UpdatePathOrderBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [existing] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(pathOrdersTable)
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .where(eq(pathOrdersTable.id, id));
  if (!existing) { res.status(404).json({ error: "Order not found" }); return; }
  if (existing.branchId != null && !assertBranchAllowed(req, res, existing.branchId)) return;

  const [order] = await db
    .update(pathOrdersTable)
    .set(body.data)
    .where(eq(pathOrdersTable.id, id))
    .returning();
  if (!order) { res.status(404).json({ error: "Order not found" }); return; }
  res.json(order);
});

router.get("/pathology/samples", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const orderId = req.query.orderId ? validId(req.query.orderId as string) : undefined;
  const conditions: any[] = [];
  if (orderId) conditions.push(eq(pathSamplesTable.orderId, orderId));

  const branchScope = resolveRequestBranchScope(req);
  if (branchScope !== null) {
    if (branchScope.length === 0) { res.json([]); return; }
    const allowedOrders = await db
      .select({ id: pathOrdersTable.id })
      .from(pathOrdersTable)
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(patientBranchInArray(branchScope));
    const ids = allowedOrders.map(o => o.id);
    if (ids.length === 0) { res.json([]); return; }
    conditions.push(inArray(pathSamplesTable.orderId, ids));
  }

  const samples = await db
    .select()
    .from(pathSamplesTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathSamplesTable.createdAt));
  res.json(samples);
});

function getTatForPriority(priority: string, tatConfig: any, fallback: number): number {
  if (!tatConfig) return fallback;
  if (priority === "stat") return tatConfig.statTat || fallback;
  if (priority === "urgent") return tatConfig.urgentTat || fallback;
  return tatConfig.routineTat || fallback;
}

function computeTatStatus(startTime: Date | string, tatMinutes: number): { elapsed: number; remaining: number; pct: number; status: "on_time" | "at_risk" | "breached" } {
  const elapsed = Math.floor((Date.now() - new Date(startTime).getTime()) / 60000);
  const remaining = tatMinutes - elapsed;
  const pct = Math.round((elapsed / tatMinutes) * 100);
  let status: "on_time" | "at_risk" | "breached" = "on_time";
  if (pct >= 100) status = "breached";
  else if (pct >= 75) status = "at_risk";
  return { elapsed, remaining, pct, status };
}

router.get("/pathology/work-queue", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const department = req.query.department as string | undefined;
  const status = req.query.status as string | undefined;

  const conditions: any[] = [];
  if (department) conditions.push(eq(pathTestMasterTable.department, department));
  if (status) conditions.push(eq(pathOrdersTable.status, status));

  const branchScope = resolveRequestBranchScope(req);
  if (branchScope !== null) {
    if (branchScope.length === 0) { res.json([]); return; }
    conditions.push(patientBranchInArray(branchScope));
  }

  const tatConfigs = await db.select().from(pathTatConfigTable);
  const tatMap = new Map<number, any>();
  for (const c of tatConfigs) tatMap.set(c.testId, c);

  const rows = await db
    .select({
      sampleId: pathSamplesTable.id,
      sampleNumber: pathSamplesTable.sampleNumber,
      barcode: pathSamplesTable.barcode,
      orderId: pathOrdersTable.id,
      orderNumber: pathOrdersTable.orderNumber,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      department: pathTestMasterTable.department,
      testName: pathTestMasterTable.name,
      testId: pathTestMasterTable.id,
      priority: pathOrdersTable.priority,
      orderStatus: pathOrdersTable.status,
      tubeColour: pathSamplesTable.tubeColour,
      collectedBy: pathSamplesTable.collectedBy,
      collectedAt: pathSamplesTable.collectedAt,
      assignedTechnician: pathSamplesTable.assignedTechnician,
      tatMinutes: pathTestMasterTable.tatMinutes,
      accepted: pathSamplesTable.accepted,
      sampleCreatedAt: pathSamplesTable.createdAt,
    })
    .from(pathSamplesTable)
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .innerJoin(pathOrderTestsTable, eq(pathOrderTestsTable.orderId, pathOrdersTable.id))
    .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathSamplesTable.createdAt));

  const grouped = new Map<string, any>();
  for (const row of rows) {
    const key = `${row.sampleId}-${row.department}`;
    const tatConfig = tatMap.get(row.testId);
    const effectiveTat = getTatForPriority(row.priority, tatConfig, row.tatMinutes);
    const startTime = row.collectedAt || row.sampleCreatedAt;
    const tatStatus = computeTatStatus(startTime, effectiveTat);

    if (!grouped.has(key)) {
      grouped.set(key, {
        id: row.sampleId,
        sampleNumber: row.sampleNumber,
        barcode: row.barcode,
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        patientName: row.patientName,
        department: row.department,
        testNames: [row.testName],
        priority: row.priority,
        status: row.orderStatus,
        tubeColour: row.tubeColour,
        collectedBy: row.collectedBy,
        collectedAt: row.collectedAt,
        assignedTechnician: row.assignedTechnician,
        tatMinutes: effectiveTat,
        accepted: row.accepted,
        createdAt: row.sampleCreatedAt,
        tatElapsed: tatStatus.elapsed,
        tatRemaining: tatStatus.remaining,
        tatPct: tatStatus.pct,
        tatStatus: tatStatus.status,
      });
    } else {
      const existing = grouped.get(key);
      if (!existing.testNames.includes(row.testName)) {
        existing.testNames.push(row.testName);
      }
      const statusPriority = { breached: 2, at_risk: 1, on_time: 0 } as const;
      const existingPrio = statusPriority[existing.tatStatus as keyof typeof statusPriority] ?? 0;
      const newPrio = statusPriority[tatStatus.status] ?? 0;
      if (newPrio > existingPrio || (newPrio === existingPrio && tatStatus.pct > existing.tatPct)) {
        existing.tatMinutes = effectiveTat;
        existing.tatElapsed = tatStatus.elapsed;
        existing.tatRemaining = tatStatus.remaining;
        existing.tatPct = tatStatus.pct;
        existing.tatStatus = tatStatus.status;
      }
    }
  }

  res.json(Array.from(grouped.values()));
});

router.post("/pathology/samples", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathSampleBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [ord] = await db
      .select({ branchId: patientsTable.registrationBranchId })
      .from(pathOrdersTable)
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(eq(pathOrdersTable.id, body.data.orderId));
    if (!ord) { res.status(404).json({ error: "Order not found" }); return; }
    if (ord.branchId != null && !assertBranchAllowed(req, res, ord.branchId)) return;

    // Phase 2 payment gate (HARD): block sample collection unless this path_order
    // has been paid (succeeded intent with metadata.source_module='pathology')
    // OR a billing-staff override is on file.
    const gate = await assertPaidOrOverridden(req, res, {
      module: "pathology",
      referenceType: "path_order",
      referenceId: body.data.orderId,
      mode: "hard",
      orgId: (req as any).user?.orgId ?? null,
    });
    if (!gate.ok) return;

    const result = await db.transaction(async (tx) => {
      const orderTests = await tx
        .select({ tubeColour: pathTestMasterTable.tubeColour })
        .from(pathOrderTestsTable)
        .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
        .where(eq(pathOrderTestsTable.orderId, body.data.orderId));

      const uniqueTubes: string[] = [];
      if (body.data.tubeColour) {
        uniqueTubes.push(body.data.tubeColour);
      } else {
        const seen = new Set<string>();
        for (const t of orderTests) {
          const tube = t.tubeColour || "Unknown";
          if (!seen.has(tube)) {
            seen.add(tube);
            uniqueTubes.push(tube);
          }
        }
        if (uniqueTubes.length === 0) uniqueTubes.push("Unknown");
      }

      const samples: any[] = [];
      const baseSampleNum = await nextSeqNumber(pathSamplesTable, pathSamplesTable.sampleNumber, "SMP-", 5);
      const baseNum = parseInt(baseSampleNum.replace("SMP-", ""), 10);
      let offset = 0;
      for (const tube of uniqueTubes) {
        const sampleNumber = `SMP-${String(baseNum + offset).padStart(5, "0")}`;
        offset++;
        const [sample] = await tx
          .insert(pathSamplesTable)
          .values({
            sampleNumber,
            orderId: body.data.orderId,
            tubeColour: tube === "Unknown" ? null : tube,
            collectedBy: body.data.collectedBy,
            collectedAt: new Date(),
            barcode: sampleNumber,
          })
          .returning();

        await tx.insert(pathSampleEventsTable).values({
          sampleId: sample.id,
          eventName: "collected",
          actorId: body.data.collectedBy,
        });

        samples.push(sample);
      }

      await tx
        .update(pathOrdersTable)
        .set({ status: "sample_collected" })
        .where(eq(pathOrdersTable.id, body.data.orderId));

      return samples.length === 1 ? samples[0] : samples;
    });

    try {
      const [order] = await db.select({ patientId: pathOrdersTable.patientId }).from(pathOrdersTable).where(eq(pathOrdersTable.id, body.data.orderId));
      if (order) {
        const orderTestNames = await db
          .select({ name: pathTestMasterTable.name })
          .from(pathOrderTestsTable)
          .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
          .where(eq(pathOrderTestsTable.orderId, body.data.orderId));
        for (const t of orderTestNames) {
          await syncLabReportStatus(order.patientId, t.name, "processing");
        }
      }
    } catch (e) { console.error("Lab report sync on collection failed:", e); }

    res.status(201).json(result);
  } catch (err: any) { dbError(res, err); }
});

router.patch("/pathology/samples/:id", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid sample ID" }); return; }
  const body = UpdatePathSampleBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [smp] = await db
      .select({ branchId: patientsTable.registrationBranchId })
      .from(pathSamplesTable)
      .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(eq(pathSamplesTable.id, id));
    if (!smp) { res.status(404).json({ error: "Sample not found" }); return; }
    if (smp.branchId != null && !assertBranchAllowed(req, res, smp.branchId)) return;

    const result = await db.transaction(async (tx) => {
      const [sample] = await tx
        .update(pathSamplesTable)
        .set(body.data)
        .where(eq(pathSamplesTable.id, id))
        .returning();
      if (!sample) return null;

      const eventName = body.data.accepted === true ? "accepted" : body.data.accepted === false ? "rejected" : "updated";
      await tx.insert(pathSampleEventsTable).values({
        sampleId: id,
        eventName,
        actorId: body.data.collectedBy || null,
      });

      if (body.data.accepted === true) {
        await tx
          .update(pathOrdersTable)
          .set({ status: "processing" })
          .where(eq(pathOrdersTable.id, sample.orderId));
      }

      return sample;
    });

    if (!result) { res.status(404).json({ error: "Sample not found" }); return; }
    res.json(result);
  } catch (err: any) { dbError(res, err); }
});

function computeFlag(value: string, range: { lowCritical: string | null; low: string | null; high: string | null; highCritical: string | null }): string {
  const v = parseFloat(value);
  if (isNaN(v)) return "normal";
  const lc = range.lowCritical ? parseFloat(range.lowCritical) : null;
  const lo = range.low ? parseFloat(range.low) : null;
  const hi = range.high ? parseFloat(range.high) : null;
  const hc = range.highCritical ? parseFloat(range.highCritical) : null;
  if (lc !== null && v < lc) return "critical_low";
  if (hc !== null && v > hc) return "critical_high";
  if (lo !== null && v < lo) return "low";
  if (hi !== null && v > hi) return "high";
  return "normal";
}

function formatRange(range: { low: string | null; high: string | null }): string {
  if (range.low && range.high) return `${range.low}-${range.high}`;
  if (range.low) return `>${range.low}`;
  if (range.high) return `<${range.high}`;
  return "";
}

router.get("/pathology/results", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const sampleId = validId(req.query.sampleId as string);
  if (!sampleId) { res.status(400).json({ error: "Valid sampleId query is required" }); return; }

  const [smp] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(pathSamplesTable)
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .where(eq(pathSamplesTable.id, sampleId));
  if (!smp) { res.status(404).json({ error: "Sample not found" }); return; }
  if (smp.branchId != null && !assertBranchAllowed(req, res, smp.branchId)) return;

  const results = await db
    .select()
    .from(pathResultsTable)
    .where(eq(pathResultsTable.sampleId, sampleId))
    .orderBy(pathResultsTable.parameter);
  res.json(results);
});

router.get("/pathology/reference-ranges", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const testId = validId(req.query.testId as string);
  if (!testId) { res.status(400).json({ error: "Valid testId is required" }); return; }
  const parameter = req.query.parameter as string | undefined;
  const age = req.query.age ? parseInt(req.query.age as string, 10) : undefined;
  const gender = req.query.gender as string | undefined;

  const conditions: any[] = [eq(pathReferenceRangesTable.testId, testId)];
  if (parameter) conditions.push(eq(pathReferenceRangesTable.parameter, parameter));
  if (age !== undefined) {
    conditions.push(lte(pathReferenceRangesTable.ageMin, age));
    conditions.push(gte(pathReferenceRangesTable.ageMax, age));
  }
  if (gender) {
    conditions.push(
      sql`(${pathReferenceRangesTable.gender} = ${gender} OR ${pathReferenceRangesTable.gender} = 'all')`
    );
  }

  const ranges = await db
    .select()
    .from(pathReferenceRangesTable)
    .where(and(...conditions));
  res.json(ranges);
});

router.get("/pathology/results/:testId/delta-check", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const testId = paramId(req.params.testId);
  const patientId = validId(req.query.patientId as string);
  if (!testId || !patientId) { res.status(400).json({ error: "Valid testId and patientId required" }); return; }

  const patientSamples = await db
    .select({ sampleId: pathSamplesTable.id })
    .from(pathSamplesTable)
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .where(eq(pathOrdersTable.patientId, patientId));

  const sampleIds = patientSamples.map(s => s.sampleId);
  if (sampleIds.length === 0) { res.json([]); return; }

  const prevResults = await db
    .select()
    .from(pathResultsTable)
    .where(
      and(
        eq(pathResultsTable.testId, testId),
        inArray(pathResultsTable.sampleId, sampleIds),
        eq(pathResultsTable.status, "approved")
      )
    )
    .orderBy(desc(pathResultsTable.approvedAt));

  const ranges = await db
    .select()
    .from(pathReferenceRangesTable)
    .where(eq(pathReferenceRangesTable.testId, testId));

  const paramGroups = new Map<string, typeof prevResults>();
  for (const r of prevResults) {
    if (!paramGroups.has(r.parameter)) paramGroups.set(r.parameter, []);
    paramGroups.get(r.parameter)!.push(r);
  }

  const deltaResults = Array.from(paramGroups.entries()).map(([param, results]) => {
    const latest = results[0];
    const rangeRow = ranges.find(r => r.parameter === param);
    const thresholdPct = rangeRow?.deltaThresholdPct ? parseFloat(rangeRow.deltaThresholdPct) : null;
    return {
      parameter: param,
      previousValue: latest?.value || null,
      previousDate: latest?.approvedAt?.toISOString() || latest?.enteredAt?.toISOString() || null,
      deltaPercent: null as number | null,
      thresholdPct,
      exceeded: false,
    };
  });

  res.json(deltaResults);
});

router.post("/pathology/results", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathResultsBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [smp] = await db
      .select({ branchId: patientsTable.registrationBranchId })
      .from(pathSamplesTable)
      .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(eq(pathSamplesTable.id, body.data.sampleId));
    if (!smp) { res.status(404).json({ error: "Sample not found" }); return; }
    if (smp.branchId != null && !assertBranchAllowed(req, res, smp.branchId)) return;

    let refRanges: any[] = [];
    let age = body.data.patientAge;
    let gender = body.data.patientGender;

    if (body.data.patientId && (age === undefined || !gender)) {
      const [patient] = await db
        .select({ dateOfBirth: patientsTable.dateOfBirth, gender: patientsTable.gender })
        .from(patientsTable)
        .where(eq(patientsTable.id, body.data.patientId));
      if (patient) {
        if (age === undefined && patient.dateOfBirth) {
          const dob = new Date(patient.dateOfBirth);
          age = Math.floor((Date.now() - dob.getTime()) / (365.25 * 24 * 60 * 60 * 1000));
        }
        if (!gender && patient.gender) {
          gender = patient.gender.toLowerCase();
        }
      }
    }

    const rangeConditions: any[] = [eq(pathReferenceRangesTable.testId, body.data.testId)];
    if (age !== undefined) {
      rangeConditions.push(lte(pathReferenceRangesTable.ageMin, age));
      rangeConditions.push(gte(pathReferenceRangesTable.ageMax, age));
    }
    if (gender) {
      rangeConditions.push(
        sql`(${pathReferenceRangesTable.gender} = ${gender} OR ${pathReferenceRangesTable.gender} = 'all')`
      );
    }
    refRanges = await db.select().from(pathReferenceRangesTable).where(and(...rangeConditions));

    const rows = body.data.results.map((r: any) => {
      const range = refRanges.find((rr: any) => rr.parameter === r.parameter);
      let flag = r.flag || null;
      let normalRange = r.normalRange || null;

      if (range && r.value) {
        flag = computeFlag(r.value, range);
        normalRange = formatRange(range);
      } else if (!range && r.value && normalRange) {
        const dashM = normalRange.match(/^(\d+\.?\d*)\s*[-\u2013]\s*(\d+\.?\d*)$/);
        if (dashM) {
          flag = computeFlag(r.value, { lowCritical: null, low: dashM[1], high: dashM[2], highCritical: null });
        } else {
          const ltM = normalRange.match(/^[<]\s*(\d+\.?\d*)$/);
          const gtM = normalRange.match(/^[>]\s*(\d+\.?\d*)$/);
          if (ltM) flag = computeFlag(r.value, { lowCritical: null, low: null, high: ltM[1], highCritical: null });
          else if (gtM) flag = computeFlag(r.value, { lowCritical: null, low: gtM[1], high: null, highCritical: null });
        }
      }

      return {
        sampleId: body.data.sampleId,
        testId: body.data.testId,
        parameter: r.parameter,
        value: r.value || null,
        unit: r.unit || (range?.unit) || null,
        normalRange,
        flag,
        status: "pending" as const,
        enteredBy: body.data.enteredBy || null,
        enteredAt: new Date(),
      };
    });

    const result = await db.transaction(async (tx) => {
      const results = await tx.insert(pathResultsTable).values(rows).returning();

      const [sampleRow] = await tx
        .select({ orderId: pathSamplesTable.orderId })
        .from(pathSamplesTable)
        .where(eq(pathSamplesTable.id, body.data.sampleId))
        .limit(1);

      if (sampleRow) {
        await tx
          .update(pathOrderTestsTable)
          .set({ status: "result_entered" })
          .where(
            and(
              eq(pathOrderTestsTable.testId, body.data.testId),
              eq(pathOrderTestsTable.orderId, sampleRow.orderId)
            )
          );
      }

      return results;
    });

    res.status(201).json(result);
  } catch (err: any) { dbError(res, err); }
});

async function createCriticalAlertForResult(resultId: number) {
  const [r] = await db.select().from(pathResultsTable).where(eq(pathResultsTable.id, resultId));
  if (!r || !r.flag) return;
  const isCritical = ["critical_low", "critical_high", "LL", "HH"].includes(r.flag);
  if (!isCritical) return;

  const [existing] = await db
    .select({ id: pathCriticalAlertsTable.id })
    .from(pathCriticalAlertsTable)
    .where(eq(pathCriticalAlertsTable.resultId, resultId))
    .limit(1);
  if (existing) return;

  const [sample] = await db
    .select({ orderId: pathSamplesTable.orderId })
    .from(pathSamplesTable)
    .where(eq(pathSamplesTable.id, r.sampleId!))
    .limit(1);

  let orderRow: any = null;
  let patientRow: any = null;
  let testRow: any = null;
  let doctorRow: any = null;

  if (sample?.orderId) {
    [orderRow] = await db
      .select({
        id: pathOrdersTable.id,
        patientId: pathOrdersTable.patientId,
        doctorId: pathOrdersTable.doctorId,
      })
      .from(pathOrdersTable)
      .where(eq(pathOrdersTable.id, sample.orderId));
  }

  if (r.testId) {
    [testRow] = await db
      .select({ name: pathTestMasterTable.name })
      .from(pathTestMasterTable)
      .where(eq(pathTestMasterTable.id, r.testId));
  }

  if (orderRow?.patientId) {
    [patientRow] = await db
      .select({
        name: sql<string>`concat_ws(' ', ${patientsTable.firstName}, ${patientsTable.lastName})`,
        phone: patientsTable.phone,
      })
      .from(patientsTable)
      .where(eq(patientsTable.id, orderRow.patientId));
  }

  if (orderRow?.doctorId) {
    [doctorRow] = await db
      .select({
        name: sql<string>`concat_ws(' ', ${doctorsTable.firstName}, ${doctorsTable.lastName})`,
        phone: doctorsTable.phone,
      })
      .from(doctorsTable)
      .where(eq(doctorsTable.id, orderRow.doctorId));
  }

  const sentTo = [doctorRow?.name, patientRow?.name].filter(Boolean).join(", ");

  await db.insert(pathCriticalAlertsTable).values({
    resultId,
    orderId: sample?.orderId || null,
    patientId: orderRow?.patientId || null,
    patientName: patientRow?.name || null,
    testName: testRow?.name || null,
    parameter: r.parameter || null,
    criticalValue: r.value || null,
    unit: r.unit || null,
    flag: r.flag,
    normalRange: r.normalRange || null,
    doctorName: doctorRow?.name || null,
    sentTo,
    smsPatientPhone: patientRow?.phone || null,
    smsDoctorPhone: doctorRow?.phone || null,
    smsStatus: "not_configured",
  });

  await db.insert(activityLogTable).values({
    type: "critical_alert",
    description: `CRITICAL: ${testRow?.name || "Lab"} - ${r.parameter} = ${r.value} ${r.unit || ""} (${r.flag}) for patient ${orderRow?.patientName || "Unknown"}`,
  });
}

async function autoGenerateReport(approvedResult: any) {
  const [sample] = await db
    .select()
    .from(pathSamplesTable)
    .where(eq(pathSamplesTable.id, approvedResult.sampleId))
    .limit(1);
  if (!sample?.orderId) return;

  const allResults = await db
    .select()
    .from(pathResultsTable)
    .where(
      and(
        eq(pathResultsTable.sampleId, approvedResult.sampleId),
        eq(pathResultsTable.testId, approvedResult.testId)
      )
    );

  const activeResults = allResults.filter((r) => r.status !== "rejected");
  const allApproved = activeResults.length > 0 && activeResults.every((r) => r.status === "approved");
  if (!allApproved) return;

  const [order] = await db
    .select()
    .from(pathOrdersTable)
    .where(eq(pathOrdersTable.id, sample.orderId));
  if (!order) return;

  const [patient] = await db
    .select()
    .from(patientsTable)
    .where(eq(patientsTable.id, order.patientId));
  if (!patient) return;

  const [test] = await db
    .select()
    .from(pathTestMasterTable)
    .where(eq(pathTestMasterTable.id, approvedResult.testId));

  let pdfUrl: string | undefined;
  try {
    const pdfBuf = await generateLabReportPdf({
      patient: {
        mrn: patient.mrn,
        firstName: patient.firstName,
        lastName: patient.lastName,
        dateOfBirth: patient.dateOfBirth,
        gender: patient.gender,
        phone: patient.phone,
        aadhaarNumber: patient.aadhaarNumber,
      },
      order: {
        orderNumber: order.orderNumber,
        createdAt: order.createdAt,
        priority: order.priority,
      },
      sample: {
        sampleNumber: sample.sampleNumber,
        sampleType: sample.sampleType,
        barcode: sample.barcode,
        collectedAt: sample.collectedAt,
      },
      test: {
        name: test?.name || "Laboratory Test",
        department: test?.department || "General",
      },
      results: activeResults.map((r) => ({
        parameter: r.parameter,
        value: r.value,
        unit: r.unit,
        normalRange: r.normalRange,
        flag: r.flag,
      })),
      approvedBy: approvedResult.approvedBy || "Pathologist",
      approvedAt: approvedResult.approvedAt || new Date(),
      reportDate: new Date(),
    });

    const fs = await import("fs");
    const path = await import("path");
    const reportsDir = path.join(process.cwd(), "reports");
    if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });

    const fileName = `${order.orderNumber}_${test?.name?.replace(/[^a-zA-Z0-9]/g, "_") || "test"}_${Date.now()}.pdf`;
    const filePath = path.join(reportsDir, fileName);
    fs.writeFileSync(filePath, pdfBuf);

    pdfUrl = `/api/pathology/reports/pdf/${fileName}`;
  } catch (pdfErr) {
    console.error("PDF file generation failed:", pdfErr);
  }

  if (pdfUrl) {
    try {
      const [existing] = await db
        .select({ id: pathReportsTable.id })
        .from(pathReportsTable)
        .where(eq(pathReportsTable.orderId, sample.orderId))
        .limit(1);

      if (!existing) {
        await db.insert(pathReportsTable).values({
          orderId: sample.orderId,
          pdfUrl,
          dispatchedVia: "auto",
          dispatchedAt: new Date(),
        });
      } else {
        await db
          .update(pathReportsTable)
          .set({ pdfUrl, dispatchedAt: new Date() })
          .where(eq(pathReportsTable.id, existing.id));
      }

      await db.insert(activityLogTable).values({
        type: "report_generated",
        description: `PDF report auto-generated for ${test?.name || "Lab Test"} - ${order.orderNumber} (Patient: ${patient.firstName} ${patient.lastName})`,
      });
    } catch (dbErr) {
      console.error("Failed to persist report record:", dbErr);
    }
  }

  await syncLabReportStatus(order.patientId, test?.name || "", "completed", activeResults, pdfUrl);
}

async function syncLabReportStatus(
  patientId: number,
  testName: string,
  status: string,
  results?: Array<{ parameter: string; value: string | null; unit: string | null; normalRange: string | null; flag: string | null }>,
  pdfUrl?: string
) {
  try {
    const validPriorStates =
      status === "processing" ? ["pending", "processing"] :
      status === "completed" ? ["pending", "processing"] :
      ["pending"];

    const matchingReports = await db
      .select({ id: labReportsTable.id })
      .from(labReportsTable)
      .where(
        and(
          eq(labReportsTable.patientId, patientId),
          eq(labReportsTable.testName, testName),
          eq(labReportsTable.testCategory, "pathology"),
          inArray(labReportsTable.status, validPriorStates)
        )
      )
      .orderBy(desc(labReportsTable.createdAt))
      .limit(1);

    if (matchingReports.length === 0) return;

    const updates: Record<string, unknown> = { status };

    if (status === "completed") {
      updates.completedAt = new Date();
    }

    if (results && results.length > 0) {
      const formatted = results
        .map((r) => {
          let line = `${r.parameter}: ${r.value || "--"}`;
          if (r.unit) line += ` ${r.unit}`;
          if (r.normalRange) line += ` (Ref: ${r.normalRange})`;
          if (r.flag && r.flag !== "normal") line += ` [${r.flag.toUpperCase()}]`;
          return line;
        })
        .join("\n");
      updates.results = formatted;

      const ranges = results
        .filter((r) => r.normalRange)
        .map((r) => `${r.parameter}: ${r.normalRange}`)
        .join("; ");
      if (ranges) updates.normalRange = ranges;
    }

    if (pdfUrl) {
      updates.remarks = `PDF Report: ${pdfUrl}`;
    }

    await db
      .update(labReportsTable)
      .set(updates)
      .where(eq(labReportsTable.id, matchingReports[0].id));
  } catch (e) {
    console.error("Failed to sync lab report status:", e);
  }
}

router.get("/pathology/reports/pdf/:filename", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const fs = await import("fs");
  const path = await import("path");
  const fileName = req.params.filename;

  if (fileName.includes("..") || fileName.includes("/")) {
    res.status(400).json({ error: "Invalid filename" });
    return;
  }

  const filePath = path.join(process.cwd(), "reports", String(fileName));
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Report not found" });
    return;
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
  const stream = fs.createReadStream(filePath);
  stream.pipe(res);
});

router.patch("/pathology/results/:id/submit", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid result ID" }); return; }
  const body = SubmitPathResultBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [scopeRow] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(pathResultsTable)
    .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .where(eq(pathResultsTable.id, id));
  if (!scopeRow) { res.status(404).json({ error: "Result not found" }); return; }
  if (scopeRow.branchId != null && !assertBranchAllowed(req, res, scopeRow.branchId)) return;

  const [result] = await db
    .update(pathResultsTable)
    .set({ status: "submitted", submittedBy: body.data.submittedBy, submittedAt: new Date() })
    .where(and(eq(pathResultsTable.id, id), eq(pathResultsTable.status, "pending")))
    .returning();
  if (!result) { res.status(404).json({ error: "Result not found or not in pending status" }); return; }

  try { await createCriticalAlertForResult(id); } catch (e) { console.error("Critical alert creation failed:", e); }

  try {
    const [sample] = await db.select().from(pathSamplesTable).where(eq(pathSamplesTable.id, result.sampleId)).limit(1);
    if (sample?.orderId) {
      const [order] = await db.select().from(pathOrdersTable).where(eq(pathOrdersTable.id, sample.orderId));
      const [test] = await db.select().from(pathTestMasterTable).where(eq(pathTestMasterTable.id, result.testId));
      if (order && test) {
        await syncLabReportStatus(order.patientId, test.name, "processing");
      }
    }
  } catch (e) { console.error("Lab report sync on submit failed:", e); }

  res.json(result);
});

router.patch("/pathology/results/:id/approve", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid result ID" }); return; }
  const body = ApprovePathResultBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [scopeRow] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(pathResultsTable)
    .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .where(eq(pathResultsTable.id, id));
  if (!scopeRow) { res.status(404).json({ error: "Result not found" }); return; }
  if (scopeRow.branchId != null && !assertBranchAllowed(req, res, scopeRow.branchId)) return;

  const [result] = await db
    .update(pathResultsTable)
    .set({ status: "approved", approvedBy: body.data.approvedBy, approvedAt: new Date() })
    .where(and(eq(pathResultsTable.id, id), eq(pathResultsTable.status, "submitted")))
    .returning();
  if (!result) { res.status(404).json({ error: "Result not found or not in submitted status" }); return; }

  try { await createCriticalAlertForResult(id); } catch (e) { console.error("Critical alert creation failed:", e); }

  // Heavy work (PDF render + disk I/O + DB updates) runs out-of-band so the
  // approving pathologist gets an immediate response. The handler in
  // services/jobs/labReportPdfJob.ts re-fetches the result by id, so retries
  // see the latest state.
  enqueueLabReportPdf({
    resultId: result.id,
    approvedBy: result.approvedBy ?? undefined,
    approvedAt: result.approvedAt ? new Date(result.approvedAt).toISOString() : undefined,
  }).catch((e) => console.error("Enqueue lab-report PDF failed:", e));

  try {
    const [sample] = await db.select().from(pathSamplesTable).where(eq(pathSamplesTable.id, result.sampleId)).limit(1);
    if (sample?.orderId) {
      const [order] = await db.select().from(pathOrdersTable).where(eq(pathOrdersTable.id, sample.orderId));
      const [test] = await db.select().from(pathTestMasterTable).where(eq(pathTestMasterTable.id, result.testId));
      if (order && test) {
        const allTestResults = await db.select().from(pathResultsTable)
          .where(and(eq(pathResultsTable.sampleId, result.sampleId), eq(pathResultsTable.testId, result.testId)));
        const active = allTestResults.filter((r) => r.status !== "rejected");
        const allDone = active.length > 0 && active.every((r) => r.status === "approved");
        if (!allDone) {
          await syncLabReportStatus(order.patientId, test.name, "processing", active.filter(r => r.status === "approved"));
        }
      }
    }
  } catch (e) { console.error("Partial lab report sync failed:", e); }

  res.json(result);
});

router.patch("/pathology/results/:id/reject", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid result ID" }); return; }
  const body = RejectPathResultBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [scopeRow] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(pathResultsTable)
    .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .where(eq(pathResultsTable.id, id));
  if (!scopeRow) { res.status(404).json({ error: "Result not found" }); return; }
  if (scopeRow.branchId != null && !assertBranchAllowed(req, res, scopeRow.branchId)) return;

  const [result] = await db
    .update(pathResultsTable)
    .set({ status: "rejected", rejectedReason: body.data.rejectedReason })
    .where(and(eq(pathResultsTable.id, id), eq(pathResultsTable.status, "submitted")))
    .returning();
  if (!result) { res.status(404).json({ error: "Result not found or not in submitted status" }); return; }
  res.json(result);
});

router.post("/pathology/results/:id/rerun", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid result ID" }); return; }

  const [original] = await db
    .select()
    .from(pathResultsTable)
    .where(eq(pathResultsTable.id, id));
  if (!original) { res.status(404).json({ error: "Result not found" }); return; }

  const [scopeRow] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(pathSamplesTable)
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .where(eq(pathSamplesTable.id, original.sampleId));
  if (scopeRow?.branchId != null && !assertBranchAllowed(req, res, scopeRow.branchId)) return;

  const [rerun] = await db
    .insert(pathResultsTable)
    .values({
      sampleId: original.sampleId,
      testId: original.testId,
      parameter: original.parameter,
      unit: original.unit,
      normalRange: original.normalRange,
      status: "pending",
      rerunOf: id,
    })
    .returning();

  res.status(201).json(rerun);
});

router.get("/pathology/billing", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const orderId = req.query.orderId ? validId(req.query.orderId as string) : undefined;
  const status = req.query.status as string | undefined;
  const conditions: any[] = [];
  if (orderId) conditions.push(eq(pathBillingTable.orderId, orderId));
  if (status) conditions.push(eq(pathBillingTable.status, status));

  const branchScope = resolveRequestBranchScope(req);
  if (branchScope !== null) {
    if (branchScope.length === 0) { res.json([]); return; }
    const allowedOrders = await db
      .select({ id: pathOrdersTable.id })
      .from(pathOrdersTable)
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(patientBranchInArray(branchScope));
    const ids = allowedOrders.map(o => o.id);
    if (ids.length === 0) { res.json([]); return; }
    conditions.push(inArray(pathBillingTable.orderId, ids));
  }

  const bills = await db
    .select()
    .from(pathBillingTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathBillingTable.createdAt));
  res.json(bills);
});

router.post("/pathology/billing", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathBillBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [ord] = await db
      .select({ branchId: patientsTable.registrationBranchId })
      .from(pathOrdersTable)
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(eq(pathOrdersTable.id, body.data.orderId));
    if (!ord) { res.status(404).json({ error: "Order not found" }); return; }
    if (ord.branchId != null && !assertBranchAllowed(req, res, ord.branchId)) return;

    const billNumber = await nextSeqNumber(pathBillingTable, pathBillingTable.billNumber, "PB-", 5);
    const [bill] = await db
      .insert(pathBillingTable)
      .values({
        billNumber,
        orderId: body.data.orderId,
        total: body.data.total,
        discount: body.data.discount || "0.00",
        paymentMode: body.data.paymentMode,
      })
      .returning();
    res.status(201).json(bill);
  } catch (err: any) { dbError(res, err); }
});

router.patch("/pathology/billing/:id", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid bill ID" }); return; }
  const body = UpdatePathBillBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [scopeRow] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(pathBillingTable)
    .innerJoin(pathOrdersTable, eq(pathBillingTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .where(eq(pathBillingTable.id, id));
  if (!scopeRow) { res.status(404).json({ error: "Bill not found" }); return; }
  if (scopeRow.branchId != null && !assertBranchAllowed(req, res, scopeRow.branchId)) return;

  const [bill] = await db
    .update(pathBillingTable)
    .set(body.data)
    .where(eq(pathBillingTable.id, id))
    .returning();
  if (!bill) { res.status(404).json({ error: "Bill not found" }); return; }
  res.json(bill);
});

router.get("/pathology/reports", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const orderId = req.query.orderId ? validId(req.query.orderId as string) : undefined;
  const conditions: any[] = [];
  if (orderId) conditions.push(eq(pathReportsTable.orderId, orderId));

  const branchScope = resolveRequestBranchScope(req);
  if (branchScope !== null) {
    if (branchScope.length === 0) { res.json([]); return; }
    const allowedOrders = await db
      .select({ id: pathOrdersTable.id })
      .from(pathOrdersTable)
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(patientBranchInArray(branchScope));
    const ids = allowedOrders.map(o => o.id);
    if (ids.length === 0) { res.json([]); return; }
    conditions.push(inArray(pathReportsTable.orderId, ids));
  }

  const reports = await db
    .select()
    .from(pathReportsTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathReportsTable.createdAt));
  res.json(reports);
});

router.post("/pathology/reports", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathReportBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [ord] = await db
      .select({ branchId: patientsTable.registrationBranchId })
      .from(pathOrdersTable)
      .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
      .where(eq(pathOrdersTable.id, body.data.orderId));
    if (!ord) { res.status(404).json({ error: "Order not found" }); return; }
    if (ord.branchId != null && !assertBranchAllowed(req, res, ord.branchId)) return;

    const result = await db.transaction(async (tx) => {
      const [report] = await tx
        .insert(pathReportsTable)
        .values({
          orderId: body.data.orderId,
          pdfUrl: body.data.pdfUrl,
          dispatchedVia: body.data.dispatchedVia,
          dispatchedAt: body.data.dispatchedVia ? new Date() : null,
        })
        .returning();

      await tx
        .update(pathOrdersTable)
        .set({ status: "completed" })
        .where(eq(pathOrdersTable.id, body.data.orderId));

      return report;
    });

    res.status(201).json(result);
  } catch (err: any) { dbError(res, err); }
});

router.post("/pathology/reports/:id/regenerate", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid report ID" }); return; }

  const [report] = await db.select().from(pathReportsTable).where(eq(pathReportsTable.id, id));
  if (!report) { res.status(404).json({ error: "Report not found" }); return; }

  const [order] = await db.select().from(pathOrdersTable).where(eq(pathOrdersTable.id, report.orderId));
  if (!order) { res.status(404).json({ error: "Order not found" }); return; }

  const [pat] = await db.select({ branchId: patientsTable.registrationBranchId }).from(patientsTable).where(eq(patientsTable.id, order.patientId));
  if (pat?.branchId != null && !assertBranchAllowed(req, res, pat.branchId)) return;

  const results = await db
    .select()
    .from(pathResultsTable)
    .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
    .where(
      and(
        eq(pathSamplesTable.orderId, report.orderId),
        eq(pathResultsTable.status, "approved")
      )
    );

  if (results.length === 0) {
    res.status(400).json({ error: "No approved results found for this order" });
    return;
  }

  const firstResult = results[0];
  const fakeApproved = {
    ...firstResult.path_results,
    sampleId: firstResult.path_results.sampleId,
    testId: firstResult.path_results.testId,
    approvedBy: firstResult.path_results.approvedBy || "Pathologist",
    approvedAt: firstResult.path_results.approvedAt || new Date(),
  };

  try {
    await autoGenerateReport(fakeApproved);
    const [updated] = await db.select().from(pathReportsTable).where(eq(pathReportsTable.id, id));
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: "Failed to regenerate report" });
  }
});

router.get("/pathology/qc-log", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const testId = req.query.testId ? validId(req.query.testId as string) : undefined;
  const conditions: any[] = [];
  if (testId) conditions.push(eq(pathQcLogTable.testId, testId));

  const logs = await db
    .select({
      id: pathQcLogTable.id,
      testId: pathQcLogTable.testId,
      testName: pathTestMasterTable.name,
      batchId: pathQcLogTable.batchId,
      controlLevel: pathQcLogTable.controlLevel,
      controlLot: pathQcLogTable.controlLot,
      parameter: pathQcLogTable.parameter,
      expectedMean: pathQcLogTable.expectedMean,
      expectedSd: pathQcLogTable.expectedSd,
      expectedRange: pathQcLogTable.expectedRange,
      actualValue: pathQcLogTable.actualValue,
      passFail: pathQcLogTable.passFail,
      loggedBy: pathQcLogTable.loggedBy,
      loggedAt: pathQcLogTable.loggedAt,
    })
    .from(pathQcLogTable)
    .leftJoin(pathTestMasterTable, eq(pathQcLogTable.testId, pathTestMasterTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathQcLogTable.loggedAt));
  res.json(logs);
});

router.post("/pathology/qc-log", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathQcLogBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const data = { ...body.data } as any;
    if (data.expectedMean != null && data.expectedSd != null && data.actualValue != null) {
      const mean = parseFloat(String(data.expectedMean));
      const sd = parseFloat(String(data.expectedSd));
      const actual = parseFloat(String(data.actualValue));
      if (!isNaN(mean) && !isNaN(sd) && !isNaN(actual) && sd > 0) {
        const z = Math.abs((actual - mean) / sd);
        data.passFail = z <= 2 ? "pass" : "fail";
        data.expectedRange = `${(mean - 2 * sd).toFixed(2)} - ${(mean + 2 * sd).toFixed(2)}`;
      }
    }
    const [entry] = await db.insert(pathQcLogTable).values(data).returning();
    const [testName] = await db.select({ name: pathTestMasterTable.name }).from(pathTestMasterTable).where(eq(pathTestMasterTable.id, body.data.testId));
    res.status(201).json({ ...entry, testName: testName?.name || "" });
  } catch (err: any) { dbError(res, err); }
});

router.get("/pathology/analytics", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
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

router.get("/pathology/critical-alerts", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) {
    const alerts = await db
      .select()
      .from(pathCriticalAlertsTable)
      .orderBy(desc(pathCriticalAlertsTable.sentAt));
    res.json(alerts);
    return;
  }
  // No branch_id on path_critical_alerts — scope via patient registration branch.
  const ids = scope.length === 0 ? [-1] : scope;
  const result = await db.execute(sql`
    SELECT a.* FROM path_critical_alerts a
    LEFT JOIN patients p ON p.id = a.patient_id
    WHERE p.id IS NULL OR p.registration_branch_id IS NULL
       OR p.registration_branch_id = ANY(ARRAY[${sql.join(ids.map(id => sql`${id}`), sql`, `)}]::int[])
    ORDER BY a.sent_at DESC
  `);
  res.json(result.rows);
});

router.post("/pathology/critical-alerts", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreatePathCriticalAlertBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [alert] = await db
      .insert(pathCriticalAlertsTable)
      .values({
        resultId: body.data.resultId,
        sentTo: body.data.sentTo,
      })
      .returning();
    res.status(201).json(alert);
  } catch (err: any) { dbError(res, err); }
});

router.patch("/pathology/critical-alerts/:id/acknowledge", requireAuth, requireRbac("lab",null,null,"edit"), async (req, res): Promise<void> => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid alert ID" }); return; }
  const body = AcknowledgePathCriticalAlertBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [alert] = await db
    .update(pathCriticalAlertsTable)
    .set({ acknowledgedBy: body.data.acknowledgedBy, acknowledgedAt: new Date() })
    .where(eq(pathCriticalAlertsTable.id, id))
    .returning();
  if (!alert) { res.status(404).json({ error: "Alert not found" }); return; }
  res.json(alert);
});

router.get("/pathology/sample-events", requireAuth, requireRbac("lab",null,null,"view"), async (req, res): Promise<void> => {
  const sampleId = validId(req.query.sampleId as string);
  if (!sampleId) { res.status(400).json({ error: "Valid sampleId query is required" }); return; }
  const events = await db
    .select()
    .from(pathSampleEventsTable)
    .where(eq(pathSampleEventsTable.sampleId, sampleId))
    .orderBy(desc(pathSampleEventsTable.timestamp));
  res.json(events);
});

router.get("/pathology/tat-summary", requireAuth, requireRbac("lab",null,null,"view"), async (_req, res): Promise<void> => {
  const tatConfigs = await db.select().from(pathTatConfigTable);
  const tatMap = new Map<number, any>();
  for (const c of tatConfigs) tatMap.set(c.testId, c);

  const rows = await db
    .select({
      sampleId: pathSamplesTable.id,
      orderId: pathSamplesTable.orderId,
      collectedAt: pathSamplesTable.collectedAt,
      sampleCreatedAt: pathSamplesTable.createdAt,
      assignedTechnician: pathSamplesTable.assignedTechnician,
      testId: pathOrderTestsTable.testId,
      testName: pathTestMasterTable.name,
      department: pathTestMasterTable.department,
      tatMinutes: pathTestMasterTable.tatMinutes,
      priority: pathOrdersTable.priority,
      orderStatus: pathOrdersTable.status,
      reportDispatchedAt: pathReportsTable.dispatchedAt,
    })
    .from(pathSamplesTable)
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(pathOrderTestsTable, eq(pathOrderTestsTable.orderId, pathOrdersTable.id))
    .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
    .leftJoin(pathReportsTable, eq(pathReportsTable.orderId, pathOrdersTable.id))
    .orderBy(desc(pathSamplesTable.createdAt));

  const byTest = new Map<string, { testName: string; department: string; tatTarget: number; actualTats: number[]; breached: number; total: number }>();
  const byTech = new Map<string, { technician: string; actualTats: number[]; breached: number; total: number }>();
  const byDept = new Map<string, { department: string; actualTats: number[]; breached: number; total: number }>();

  let totalOnTime = 0;
  let totalAtRisk = 0;
  let totalBreached = 0;
  let totalSamples = 0;

  const seen = new Set<string>();

  for (const row of rows) {
    const key = `${row.sampleId}-${row.testId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const tatConfig = tatMap.get(row.testId);
    const tatTarget = getTatForPriority(row.priority, tatConfig, row.tatMinutes);
    const startTime = row.collectedAt || row.sampleCreatedAt;
    const isCompleted = row.orderStatus === "completed" || row.orderStatus === "dispatched";
    const endTime = row.reportDispatchedAt;

    let actualTat: number;
    if (endTime) {
      actualTat = Math.floor((new Date(endTime).getTime() - new Date(startTime).getTime()) / 60000);
    } else {
      actualTat = Math.floor((Date.now() - new Date(startTime).getTime()) / 60000);
    }

    let sampleStatus: "on_time" | "at_risk" | "breached";
    if (isCompleted && endTime) {
      sampleStatus = actualTat >= tatTarget ? "breached" : (actualTat >= tatTarget * 0.75 ? "at_risk" : "on_time");
    } else {
      const live = computeTatStatus(startTime, tatTarget);
      sampleStatus = live.status;
    }

    if (sampleStatus === "breached") totalBreached++;
    else if (sampleStatus === "at_risk") totalAtRisk++;
    else totalOnTime++;
    totalSamples++;

    const testKey = row.testName;
    if (!byTest.has(testKey)) {
      byTest.set(testKey, { testName: row.testName, department: row.department, tatTarget, actualTats: [], breached: 0, total: 0 });
    }
    const t = byTest.get(testKey)!;
    t.actualTats.push(actualTat);
    if (sampleStatus === "breached") t.breached++;
    t.total++;

    const tech = row.assignedTechnician || "Unassigned";
    if (!byTech.has(tech)) {
      byTech.set(tech, { technician: tech, actualTats: [], breached: 0, total: 0 });
    }
    const tc = byTech.get(tech)!;
    tc.actualTats.push(actualTat);
    if (sampleStatus === "breached") tc.breached++;
    tc.total++;

    const dept = row.department;
    if (!byDept.has(dept)) {
      byDept.set(dept, { department: dept, actualTats: [], breached: 0, total: 0 });
    }
    const d = byDept.get(dept)!;
    d.actualTats.push(actualTat);
    if (sampleStatus === "breached") d.breached++;
    d.total++;
  }

  function avg(arr: number[]): number {
    if (arr.length === 0) return 0;
    return Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
  }

  res.json({
    overview: { totalSamples, onTime: totalOnTime, atRisk: totalAtRisk, breached: totalBreached },
    byTest: Array.from(byTest.values()).map(t => ({
      testName: t.testName,
      department: t.department,
      tatTarget: t.tatTarget,
      avgTat: avg(t.actualTats),
      breached: t.breached,
      total: t.total,
      compliancePct: t.total > 0 ? Math.round(((t.total - t.breached) / t.total) * 100) : 100,
    })),
    byTechnician: Array.from(byTech.values()).map(t => ({
      technician: t.technician,
      avgTat: avg(t.actualTats),
      breached: t.breached,
      total: t.total,
      compliancePct: t.total > 0 ? Math.round(((t.total - t.breached) / t.total) * 100) : 100,
    })),
    byDepartment: Array.from(byDept.values()).map(d => ({
      department: d.department,
      avgTat: avg(d.actualTats),
      breached: d.breached,
      total: d.total,
      compliancePct: d.total > 0 ? Math.round(((d.total - d.breached) / d.total) * 100) : 100,
    })),
  });
});

router.post("/pathology/tat-breach-check", requireAuth, requireRbac("lab",null,null,"create"), async (_req, res): Promise<void> => {
  const tatConfigs = await db.select().from(pathTatConfigTable);
  const tatMap = new Map<number, any>();
  for (const c of tatConfigs) tatMap.set(c.testId, c);

  const activeSamples = await db
    .select({
      sampleId: pathSamplesTable.id,
      sampleNumber: pathSamplesTable.sampleNumber,
      collectedAt: pathSamplesTable.collectedAt,
      sampleCreatedAt: pathSamplesTable.createdAt,
      orderId: pathOrdersTable.id,
      orderNumber: pathOrdersTable.orderNumber,
      priority: pathOrdersTable.priority,
      orderStatus: pathOrdersTable.status,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      testId: pathOrderTestsTable.testId,
      testName: pathTestMasterTable.name,
      tatMinutes: pathTestMasterTable.tatMinutes,
      department: pathTestMasterTable.department,
    })
    .from(pathSamplesTable)
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .innerJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .innerJoin(pathOrderTestsTable, eq(pathOrderTestsTable.orderId, pathOrdersTable.id))
    .innerJoin(pathTestMasterTable, eq(pathOrderTestsTable.testId, pathTestMasterTable.id))
    .where(
      and(
        inArray(pathOrdersTable.status, ["pending", "sample_collected", "processing", "result_entered"])
      )
    );

  const breached: any[] = [];
  const seen = new Set<string>();

  for (const row of activeSamples) {
    const key = `${row.sampleId}-${row.testId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const tatConfig = tatMap.get(row.testId);
    const tatTarget = getTatForPriority(row.priority, tatConfig, row.tatMinutes);
    const startTime = row.collectedAt || row.sampleCreatedAt;
    const tatStatus = computeTatStatus(startTime, tatTarget);

    if (tatStatus.status === "breached") {
      breached.push({
        sampleId: row.sampleId,
        sampleNumber: row.sampleNumber,
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        patientName: row.patientName,
        testName: row.testName,
        department: row.department,
        priority: row.priority,
        tatTarget,
        tatElapsed: tatStatus.elapsed,
        overdueMins: tatStatus.elapsed - tatTarget,
      });
    }
  }

  let newlyLogged = 0;
  if (breached.length > 0) {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const recentLogs = await db
      .select({ description: activityLogTable.description })
      .from(activityLogTable)
      .where(
        and(
          eq(activityLogTable.type, "tat_breach"),
          gte(activityLogTable.timestamp, oneHourAgo)
        )
      );
    const recentDescs = new Set(recentLogs.map(l => l.description));

    for (const b of breached) {
      const desc = `TAT BREACHED: ${b.testName} for ${b.patientName} (${b.orderNumber}) - ${b.tatElapsed}min elapsed vs ${b.tatTarget}min target. Overdue by ${b.overdueMins}min.`;
      if (!recentDescs.has(desc)) {
        await db.insert(activityLogTable).values({ type: "tat_breach", description: desc });
        newlyLogged++;
      }
    }
  }

  res.json({ breachedCount: breached.length, newlyLogged, breached });
});

router.get("/pathology/tat-config", requireAuth, requireRbac("lab",null,null,"view"), async (_req, res): Promise<void> => {
  const configs = await db
    .select({
      id: pathTatConfigTable.id,
      testId: pathTatConfigTable.testId,
      testName: pathTestMasterTable.name,
      routineTat: pathTatConfigTable.routineTat,
      urgentTat: pathTatConfigTable.urgentTat,
      statTat: pathTatConfigTable.statTat,
    })
    .from(pathTatConfigTable)
    .leftJoin(pathTestMasterTable, eq(pathTatConfigTable.testId, pathTestMasterTable.id))
    .orderBy(pathTestMasterTable.name);
  res.json(configs);
});

router.post("/pathology/tat-config", requireAuth, requireRbac("lab",null,null,"create"), async (req, res): Promise<void> => {
  const body = UpsertPathTatConfigBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const existing = await db
      .select()
      .from(pathTatConfigTable)
      .where(eq(pathTatConfigTable.testId, body.data.testId))
      .limit(1);

    let config;
    if (existing.length > 0) {
      [config] = await db
        .update(pathTatConfigTable)
        .set(body.data)
        .where(eq(pathTatConfigTable.testId, body.data.testId))
        .returning();
    } else {
      [config] = await db.insert(pathTatConfigTable).values(body.data).returning();
    }

    const [testName] = await db.select({ name: pathTestMasterTable.name }).from(pathTestMasterTable).where(eq(pathTestMasterTable.id, body.data.testId));
    res.json({ ...config, testName: testName?.name || "" });
  } catch (err: any) { dbError(res, err); }
});

export default router;
