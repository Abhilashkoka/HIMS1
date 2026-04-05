import { Router, type IRouter } from "express";
import { eq, desc, sql, and, count, max } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  pathTestMasterTable,
  pathOrdersTable,
  pathOrderTestsTable,
  pathSamplesTable,
  pathResultsTable,
  pathBillingTable,
  pathReportsTable,
  pathQcLogTable,
  pathCriticalAlertsTable,
  pathSampleEventsTable,
  pathTatConfigTable,
  patientsTable,
  doctorsTable,
  activityLogTable,
} from "@workspace/db/schema";
import {
  CreatePathTestMasterBody,
  UpdatePathTestMasterBody,
  CreatePathOrderBody,
  UpdatePathOrderBody,
  CreatePathSampleBody,
  UpdatePathSampleBody,
  CreatePathResultsBody,
  ApprovePathResultBody,
  CreatePathBillBody,
  UpdatePathBillBody,
  CreatePathReportBody,
  CreatePathQcLogBody,
  CreatePathCriticalAlertBody,
  AcknowledgePathCriticalAlertBody,
  UpsertPathTatConfigBody,
} from "@workspace/api-zod";

const router: IRouter = Router();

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

router.get("/pathology/test-master", async (req, res): Promise<void> => {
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

router.get("/pathology/test-master/:id", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid test ID" }); return; }
  const [test] = await db.select().from(pathTestMasterTable).where(eq(pathTestMasterTable.id, id));
  if (!test) { res.status(404).json({ error: "Test not found" }); return; }
  res.json(test);
});

router.post("/pathology/test-master", async (req, res): Promise<void> => {
  const body = CreatePathTestMasterBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [test] = await db.insert(pathTestMasterTable).values(body.data).returning();
    res.status(201).json(test);
  } catch (err: any) { dbError(res, err); }
});

router.patch("/pathology/test-master/:id", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid test ID" }); return; }
  const body = UpdatePathTestMasterBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [test] = await db
      .update(pathTestMasterTable)
      .set(body.data)
      .where(eq(pathTestMasterTable.id, id))
      .returning();
    if (!test) { res.status(404).json({ error: "Test not found" }); return; }
    res.json(test);
  } catch (err: any) { dbError(res, err); }
});

router.get("/pathology/orders", async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? validId(req.query.patientId as string) : undefined;
  const status = req.query.status as string | undefined;
  const priority = req.query.priority as string | undefined;

  const conditions: any[] = [];
  if (patientId) conditions.push(eq(pathOrdersTable.patientId, patientId));
  if (status) conditions.push(eq(pathOrdersTable.status, status));
  if (priority) conditions.push(eq(pathOrdersTable.priority, priority));

  const orders = await db
    .select({
      id: pathOrdersTable.id,
      orderNumber: pathOrdersTable.orderNumber,
      patientId: pathOrdersTable.patientId,
      doctorId: pathOrdersTable.doctorId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorName: sql<string>`concat('Dr. ', ${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      visitType: pathOrdersTable.visitType,
      priority: pathOrdersTable.priority,
      status: pathOrdersTable.status,
      testCount: sql<number>`(SELECT count(*) FROM path_order_tests WHERE order_id = ${pathOrdersTable.id})::int`,
      createdAt: pathOrdersTable.createdAt,
    })
    .from(pathOrdersTable)
    .leftJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(pathOrdersTable.doctorId, doctorsTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathOrdersTable.createdAt));

  res.json(orders);
});

router.get("/pathology/orders/:id", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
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
      priority: pathOrdersTable.priority,
      status: pathOrdersTable.status,
      createdAt: pathOrdersTable.createdAt,
    })
    .from(pathOrdersTable)
    .leftJoin(patientsTable, eq(pathOrdersTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(pathOrdersTable.doctorId, doctorsTable.id))
    .where(eq(pathOrdersTable.id, id));

  if (!order) { res.status(404).json({ error: "Order not found" }); return; }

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

router.post("/pathology/orders", async (req, res): Promise<void> => {
  const body = CreatePathOrderBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const result = await db.transaction(async (tx) => {
      const orderNumber = await nextSeqNumber(pathOrdersTable, pathOrdersTable.orderNumber, "LO-", 5);
      const [order] = await tx
        .insert(pathOrdersTable)
        .values({
          orderNumber,
          patientId: body.data.patientId,
          doctorId: body.data.doctorId,
          visitType: body.data.visitType || "opd",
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

router.patch("/pathology/orders/:id", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid order ID" }); return; }
  const body = UpdatePathOrderBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [order] = await db
    .update(pathOrdersTable)
    .set(body.data)
    .where(eq(pathOrdersTable.id, id))
    .returning();
  if (!order) { res.status(404).json({ error: "Order not found" }); return; }
  res.json(order);
});

router.get("/pathology/samples", async (req, res): Promise<void> => {
  const orderId = req.query.orderId ? validId(req.query.orderId as string) : undefined;
  const conditions: any[] = [];
  if (orderId) conditions.push(eq(pathSamplesTable.orderId, orderId));

  const samples = await db
    .select()
    .from(pathSamplesTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathSamplesTable.createdAt));
  res.json(samples);
});

router.get("/pathology/work-queue", async (req, res): Promise<void> => {
  const department = req.query.department as string | undefined;
  const status = req.query.status as string | undefined;

  const conditions: any[] = [];
  if (department) conditions.push(eq(pathTestMasterTable.department, department));
  if (status) conditions.push(eq(pathOrdersTable.status, status));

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
        tatMinutes: row.tatMinutes,
        accepted: row.accepted,
        createdAt: row.sampleCreatedAt,
      });
    } else {
      const existing = grouped.get(key);
      if (!existing.testNames.includes(row.testName)) {
        existing.testNames.push(row.testName);
      }
      if (row.tatMinutes && (!existing.tatMinutes || row.tatMinutes > existing.tatMinutes)) {
        existing.tatMinutes = row.tatMinutes;
      }
    }
  }

  res.json(Array.from(grouped.values()));
});

router.post("/pathology/samples", async (req, res): Promise<void> => {
  const body = CreatePathSampleBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const result = await db.transaction(async (tx) => {
      const sampleNumber = await nextSeqNumber(pathSamplesTable, pathSamplesTable.sampleNumber, "SMP-", 5);
      const [sample] = await tx
        .insert(pathSamplesTable)
        .values({
          sampleNumber,
          orderId: body.data.orderId,
          tubeColour: body.data.tubeColour,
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

      await tx
        .update(pathOrdersTable)
        .set({ status: "sample_collected" })
        .where(eq(pathOrdersTable.id, body.data.orderId));

      return sample;
    });

    res.status(201).json(result);
  } catch (err: any) { dbError(res, err); }
});

router.patch("/pathology/samples/:id", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid sample ID" }); return; }
  const body = UpdatePathSampleBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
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

router.get("/pathology/results", async (req, res): Promise<void> => {
  const sampleId = validId(req.query.sampleId as string);
  if (!sampleId) { res.status(400).json({ error: "Valid sampleId query is required" }); return; }
  const results = await db
    .select()
    .from(pathResultsTable)
    .where(eq(pathResultsTable.sampleId, sampleId))
    .orderBy(pathResultsTable.parameter);
  res.json(results);
});

router.post("/pathology/results", async (req, res): Promise<void> => {
  const body = CreatePathResultsBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const rows = body.data.results.map((r: any) => ({
      sampleId: body.data.sampleId,
      testId: body.data.testId,
      parameter: r.parameter,
      value: r.value || null,
      unit: r.unit || null,
      normalRange: r.normalRange || null,
      flag: r.flag || null,
      enteredBy: body.data.enteredBy || null,
      enteredAt: new Date(),
    }));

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

router.patch("/pathology/results/:id/approve", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid result ID" }); return; }
  const body = ApprovePathResultBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [result] = await db
    .update(pathResultsTable)
    .set({ approvedBy: body.data.approvedBy, approvedAt: new Date() })
    .where(eq(pathResultsTable.id, id))
    .returning();
  if (!result) { res.status(404).json({ error: "Result not found" }); return; }
  res.json(result);
});

router.get("/pathology/billing", async (req, res): Promise<void> => {
  const orderId = req.query.orderId ? validId(req.query.orderId as string) : undefined;
  const status = req.query.status as string | undefined;
  const conditions: any[] = [];
  if (orderId) conditions.push(eq(pathBillingTable.orderId, orderId));
  if (status) conditions.push(eq(pathBillingTable.status, status));

  const bills = await db
    .select()
    .from(pathBillingTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathBillingTable.createdAt));
  res.json(bills);
});

router.post("/pathology/billing", async (req, res): Promise<void> => {
  const body = CreatePathBillBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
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

router.patch("/pathology/billing/:id", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid bill ID" }); return; }
  const body = UpdatePathBillBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const [bill] = await db
    .update(pathBillingTable)
    .set(body.data)
    .where(eq(pathBillingTable.id, id))
    .returning();
  if (!bill) { res.status(404).json({ error: "Bill not found" }); return; }
  res.json(bill);
});

router.get("/pathology/reports", async (req, res): Promise<void> => {
  const orderId = req.query.orderId ? validId(req.query.orderId as string) : undefined;
  const conditions: any[] = [];
  if (orderId) conditions.push(eq(pathReportsTable.orderId, orderId));

  const reports = await db
    .select()
    .from(pathReportsTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(pathReportsTable.createdAt));
  res.json(reports);
});

router.post("/pathology/reports", async (req, res): Promise<void> => {
  const body = CreatePathReportBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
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

router.get("/pathology/qc-log", async (req, res): Promise<void> => {
  const testId = req.query.testId ? validId(req.query.testId as string) : undefined;
  const conditions: any[] = [];
  if (testId) conditions.push(eq(pathQcLogTable.testId, testId));

  const logs = await db
    .select({
      id: pathQcLogTable.id,
      testId: pathQcLogTable.testId,
      testName: pathTestMasterTable.name,
      controlLot: pathQcLogTable.controlLot,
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

router.post("/pathology/qc-log", async (req, res): Promise<void> => {
  const body = CreatePathQcLogBody.safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [entry] = await db.insert(pathQcLogTable).values(body.data).returning();
    const [testName] = await db.select({ name: pathTestMasterTable.name }).from(pathTestMasterTable).where(eq(pathTestMasterTable.id, body.data.testId));
    res.status(201).json({ ...entry, testName: testName?.name || "" });
  } catch (err: any) { dbError(res, err); }
});

router.get("/pathology/critical-alerts", async (_req, res): Promise<void> => {
  const alerts = await db
    .select()
    .from(pathCriticalAlertsTable)
    .orderBy(desc(pathCriticalAlertsTable.sentAt));
  res.json(alerts);
});

router.post("/pathology/critical-alerts", async (req, res): Promise<void> => {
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

router.patch("/pathology/critical-alerts/:id/acknowledge", async (req, res): Promise<void> => {
  const id = validId(req.params.id);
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

router.get("/pathology/sample-events", async (req, res): Promise<void> => {
  const sampleId = validId(req.query.sampleId as string);
  if (!sampleId) { res.status(400).json({ error: "Valid sampleId query is required" }); return; }
  const events = await db
    .select()
    .from(pathSampleEventsTable)
    .where(eq(pathSampleEventsTable.sampleId, sampleId))
    .orderBy(desc(pathSampleEventsTable.timestamp));
  res.json(events);
});

router.get("/pathology/tat-config", async (_req, res): Promise<void> => {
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

router.post("/pathology/tat-config", async (req, res): Promise<void> => {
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
