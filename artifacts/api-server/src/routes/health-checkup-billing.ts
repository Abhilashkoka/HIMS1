import { Router, type IRouter } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import {
  db,
  healthCheckupBillsTable,
  patientBillsTable,
  healthCheckupPackagesTable,
  serviceRateMasterTable,
  patientsTable,
  labReportsTable,
  appointmentsTable,
  pathOrdersTable,
  pathOrderTestsTable,
  activityLogTable,
} from "@workspace/db";
import { paramId } from "../lib/query";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed, patientInScope } from "../lib/branch-scope";
import { emitBillingPosted } from "../services/public-api/domain-events";

const router: IRouter = Router();

router.use("/billing/health-checkup", requireAuth);

async function generateBillNumber(branchId?: number): Promise<string> {
  const seqResult = await db.execute(sql`SELECT nextval('patient_bill_seq') as seq`);
  const seq = String((seqResult.rows[0] as any).seq).padStart(4, "0");
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  return `HC/${year}/${branch}/${seq}`;
}

router.get("/billing/health-checkup", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
    const status = req.query.status as string | undefined;
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const offset = (page - 1) * limit;

    const scope = resolveRequestBranchScope(req);
    let conditions = [sql`hcb.id IS NOT NULL`];
    if (scope !== null) conditions.push(sql`(hcb.branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "hcb.branch_id"))})`);
    if (patientId) conditions.push(sql`hcb.patient_id = ${patientId}`);
    if (status === "active") conditions.push(sql`hcb.valid_until >= NOW()`);
    if (status === "expired") conditions.push(sql`hcb.valid_until < NOW()`);
    if (status === "completed") conditions.push(sql`hcb.completion_percentage = 100`);
    if (status === "pending") conditions.push(sql`hcb.completion_percentage < 100 AND hcb.valid_until >= NOW()`);

    const whereClause = sql.join(conditions, sql` AND `);

    const result = await db.execute(sql`
      SELECT hcb.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        p.phone as patient_phone,
        pb.bill_number,
        pb.payment_status,
        pb.net_amount as bill_amount,
        pb.amount_paid,
        u.full_name as created_by_name
      FROM health_checkup_bills hcb
      LEFT JOIN patients p ON hcb.patient_id = p.id
      LEFT JOIN patient_bills pb ON hcb.bill_id = pb.id
      LEFT JOIN auth_users u ON hcb.created_by = u.id
      WHERE ${whereClause}
      ORDER BY hcb.created_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `);

    const countResult = await db.execute(sql`
      SELECT COUNT(*) as total FROM health_checkup_bills hcb WHERE ${whereClause}
    `);

    res.json({
      checkups: result.rows,
      total: parseInt((countResult.rows[0] as any).total),
      page,
      limit,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/health-checkup/:id", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const scope = resolveRequestBranchScope(req);
    if (scope !== null) {
      const c = await db.execute(sql`SELECT branch_id FROM health_checkup_bills WHERE id = ${id}`);
      if (!c.rows[0]) { res.status(404).json({ error: "Health checkup bill not found" }); return; }
      const bid = (c.rows[0] as any).branch_id as number | null;
      if (bid != null && !isBranchAllowed(scope, bid)) { res.status(403).json({ error: "Forbidden" }); return; }
    }
    const result = await db.execute(sql`
      SELECT hcb.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        p.phone as patient_phone,
        pb.bill_number,
        pb.payment_status,
        pb.net_amount as bill_amount,
        pb.amount_paid,
        u.full_name as created_by_name
      FROM health_checkup_bills hcb
      LEFT JOIN patients p ON hcb.patient_id = p.id
      LEFT JOIN patient_bills pb ON hcb.bill_id = pb.id
      LEFT JOIN auth_users u ON hcb.created_by = u.id
      WHERE hcb.id = ${id}
    `);

    if (!result.rows.length) {
      res.status(404).json({ error: "Health checkup bill not found" });
      return;
    }

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/health-checkup", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { patientId, packageId, validForDays } = req.body;

    if (!patientId || !packageId) {
      res.status(400).json({ error: "patientId and packageId are required" });
      return;
    }

    const [pkg] = await db.select().from(healthCheckupPackagesTable)
      .where(and(eq(healthCheckupPackagesTable.id, packageId), eq(healthCheckupPackagesTable.isActive, true)));

    if (!pkg) {
      res.status(404).json({ error: "Health checkup package not found or inactive" });
      return;
    }

    const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, patientId));
    if (!patient) {
      res.status(404).json({ error: "Patient not found" });
      return;
    }

    if (!(await patientInScope(req, res, patientId))) return;

    const serviceIds = pkg.includedServices || [];
    let services: any[] = [];
    let individualTotal = 0;

    if (serviceIds.length > 0) {
      const serviceResults = await db.select().from(serviceRateMasterTable)
        .where(sql`${serviceRateMasterTable.id} IN (${sql.join(serviceIds.map((id: number) => sql`${id}`), sql`, `)})`);

      services = serviceResults.map((s) => {
        const rate = Number(s.baseRate) || 0;
        individualTotal += rate;
        return {
          serviceType: s.serviceType,
          serviceId: s.id,
          serviceName: s.serviceName,
          serviceRateId: s.id,
          department: s.department,
          rate,
          status: "unlocked" as const,
          completedAt: null,
          linkedOrderId: null,
        };
      });
    }

    const packageRate = Number(pkg.packageRate) || 0;
    const savings = individualTotal - packageRate;
    const validity = validForDays || pkg.validForDays || 7;
    const validFrom = new Date();
    const validUntil = new Date();
    validUntil.setDate(validUntil.getDate() + validity);

    const billItems = services.map((s) => ({
      serviceId: s.serviceId,
      serviceName: s.serviceName,
      quantity: 1,
      unitRate: s.rate,
      discountPercent: 0,
      discountAmount: 0,
      taxableAmount: s.rate,
      gstRate: 0,
      gstAmount: 0,
      netAmount: s.rate,
    }));

    const billNumber = await generateBillNumber(req.user?.branchId || undefined);

    const billResult = await db.execute(sql`
      INSERT INTO patient_bills (
        bill_number, patient_id, bill_type, patient_category,
        items, subtotal, discount_amount, concession_amount, taxable_amount, gst_amount,
        net_amount, amount_paid, balance_due, payment_status,
        created_by, is_draft
      ) VALUES (
        ${billNumber}, ${patientId}, ${"health_checkup"}, ${"general"},
        ${JSON.stringify(billItems)}::jsonb,
        ${String(individualTotal)}, ${String(savings)}, ${"0"},
        ${String(packageRate)}, ${"0"},
        ${String(packageRate)}, ${"0"}, ${String(packageRate)},
        ${"pending"},
        ${req.user?.userId || null}, ${false}
      ) RETURNING *
    `);

    const bill = billResult.rows[0] as any;
    emitBillingPosted({
      orgId: Number((req as any).user?.orgId ?? bill?.org_id ?? 0),
      bill: { ...bill, branch_id: req.user?.branchId ?? bill?.branch_id ?? null },
    });

    const [checkupBill] = await db.insert(healthCheckupBillsTable).values({
      billId: bill.id,
      packageId,
      patientId,
      servicesUnlocked: services,
      validFrom,
      validUntil,
      totalServices: services.length,
      completedServices: 0,
      completionPercentage: 0,
      packageName: pkg.packageName,
      packageRate: String(packageRate),
      individualTotal: String(individualTotal),
      savings: String(savings),
      createdBy: req.user?.userId || null,
      branchId: req.user?.branchId || null,
    }).returning();

    await db.insert(activityLogTable).values({
      type: "health_checkup_bill",
      description: `Health checkup package "${pkg.packageName}" billed for ${patient.firstName} ${patient.lastName}`,
      patientName: `${patient.firstName} ${patient.lastName}`,
    });

    res.status(201).json({
      ...checkupBill,
      bill,
      patient_name: `${patient.firstName} ${patient.lastName}`,
      patient_mrn: patient.mrn,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/health-checkup/unlock-all/:id", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);

    const [checkup] = await db.select().from(healthCheckupBillsTable)
      .where(eq(healthCheckupBillsTable.id, id));

    if (!checkup) {
      res.status(404).json({ error: "Health checkup bill not found" });
      return;
    }

    const scope0 = resolveRequestBranchScope(req);
    if (scope0 !== null && checkup.branchId != null && !isBranchAllowed(scope0, checkup.branchId)) {
      res.status(403).json({ error: "Forbidden" }); return;
    }

    const billResult = await db.execute(sql`
      SELECT payment_status FROM patient_bills WHERE id = ${checkup.billId}
    `);
    const bill = billResult.rows[0] as any;

    if (!bill || bill.payment_status !== "paid") {
      res.status(400).json({ error: "Bill must be paid before unlocking services" });
      return;
    }

    const services = checkup.servicesUnlocked as any[];
    const updatedServices = [...services];
    const createdOrders: any[] = [];

    for (let i = 0; i < updatedServices.length; i++) {
      const svc = updatedServices[i];

      try {
        if (svc.department === "lab" || svc.department === "pathology") {
          const orderResult = await db.execute(sql`
            INSERT INTO lab_reports (patient_id, test_name, test_category, status, ordered_at)
            VALUES (${checkup.patientId}, ${svc.serviceName}, ${"lab"}, ${"ordered"}, NOW())
            RETURNING id
          `);
          const orderId = (orderResult.rows[0] as any).id;
          updatedServices[i] = { ...svc, linkedOrderId: orderId };
          createdOrders.push({ type: "lab", id: orderId, serviceName: svc.serviceName });

        } else if (svc.department === "radiology") {
          const orderResult = await db.execute(sql`
            INSERT INTO lab_reports (patient_id, test_name, test_category, status, ordered_at)
            VALUES (${checkup.patientId}, ${svc.serviceName}, ${"radiology"}, ${"ordered"}, NOW())
            RETURNING id
          `);
          const orderId = (orderResult.rows[0] as any).id;
          updatedServices[i] = { ...svc, linkedOrderId: orderId };
          createdOrders.push({ type: "radiology", id: orderId, serviceName: svc.serviceName });

        } else if (svc.department === "OPD" || svc.serviceType === "consultation") {
          const appointmentResult = await db.execute(sql`
            INSERT INTO appointments (patient_id, appointment_date, type, status, notes)
            VALUES (${checkup.patientId}, ${new Date().toISOString()}, ${"health_checkup"}, ${"confirmed"}, ${`Health checkup package: ${checkup.packageName} - ${svc.serviceName}`})
            RETURNING id
          `);
          const appointmentId = (appointmentResult.rows[0] as any).id;
          updatedServices[i] = { ...svc, linkedOrderId: appointmentId };
          createdOrders.push({ type: "appointment", id: appointmentId, serviceName: svc.serviceName });
        }
      } catch (orderErr: any) {
        console.error(`Failed to create order for service ${svc.serviceName}:`, orderErr.message);
      }
    }

    await db.update(healthCheckupBillsTable)
      .set({ servicesUnlocked: updatedServices, updatedAt: new Date() })
      .where(eq(healthCheckupBillsTable.id, id));

    await db.insert(activityLogTable).values({
      type: "health_checkup_unlock",
      description: `All services unlocked for health checkup #${id}: ${createdOrders.length} orders created`,
    });

    res.json({
      success: true,
      checkupId: id,
      ordersCreated: createdOrders,
      services: updatedServices,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/billing/health-checkup/:id/service-status", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { serviceIndex, status } = req.body;

    if (serviceIndex === undefined || !status) {
      res.status(400).json({ error: "serviceIndex and status are required" });
      return;
    }

    const [checkup] = await db.select().from(healthCheckupBillsTable)
      .where(eq(healthCheckupBillsTable.id, id));

    if (!checkup) {
      res.status(404).json({ error: "Health checkup bill not found" });
      return;
    }

    {
      const s = resolveRequestBranchScope(req);
      if (s !== null && checkup.branchId != null && !isBranchAllowed(s, checkup.branchId)) {
        res.status(403).json({ error: "Forbidden" }); return;
      }
    }

    const services = [...(checkup.servicesUnlocked as any[])];
    if (serviceIndex < 0 || serviceIndex >= services.length) {
      res.status(400).json({ error: "Invalid service index" });
      return;
    }

    services[serviceIndex] = {
      ...services[serviceIndex],
      status,
      completedAt: status === "completed" ? new Date().toISOString() : null,
    };

    const completedCount = services.filter((s: any) => s.status === "completed").length;
    const completionPct = services.length > 0 ? Math.round((completedCount / services.length) * 100) : 0;
    const reportStatus = completionPct === 100 ? "ready" : "pending";

    await db.update(healthCheckupBillsTable)
      .set({
        servicesUnlocked: services,
        completedServices: completedCount,
        completionPercentage: completionPct,
        reportStatus,
        updatedAt: new Date(),
      })
      .where(eq(healthCheckupBillsTable.id, id));

    res.json({
      success: true,
      completedServices: completedCount,
      totalServices: services.length,
      completionPercentage: completionPct,
      reportStatus,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/health-checkup/:id/complete-by-order", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { linkedOrderId, department } = req.body;

    if (!linkedOrderId) {
      res.status(400).json({ error: "linkedOrderId is required" });
      return;
    }

    const [checkup] = await db.select().from(healthCheckupBillsTable)
      .where(eq(healthCheckupBillsTable.id, id));

    if (!checkup) {
      res.status(404).json({ error: "Health checkup bill not found" });
      return;
    }

    {
      const s = resolveRequestBranchScope(req);
      if (s !== null && checkup.branchId != null && !isBranchAllowed(s, checkup.branchId)) {
        res.status(403).json({ error: "Forbidden" }); return;
      }
    }

    const services = [...(checkup.servicesUnlocked as any[])];
    let found = false;

    for (let i = 0; i < services.length; i++) {
      if (services[i].linkedOrderId === linkedOrderId) {
        services[i] = {
          ...services[i],
          status: "completed",
          completedAt: new Date().toISOString(),
        };
        found = true;
        break;
      }
    }

    if (!found) {
      res.status(404).json({ error: "No matching service found for this order" });
      return;
    }

    const completedCount = services.filter((s: any) => s.status === "completed").length;
    const completionPct = services.length > 0 ? Math.round((completedCount / services.length) * 100) : 0;
    const reportStatus = completionPct === 100 ? "ready" : "pending";

    await db.update(healthCheckupBillsTable)
      .set({
        servicesUnlocked: services,
        completedServices: completedCount,
        completionPercentage: completionPct,
        reportStatus,
        updatedAt: new Date(),
      })
      .where(eq(healthCheckupBillsTable.id, id));

    res.json({
      success: true,
      completedServices: completedCount,
      totalServices: services.length,
      completionPercentage: completionPct,
      reportStatus,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/health-checkup/reports/pending", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const scope = resolveRequestBranchScope(req);
    const branchClause = scope === null
      ? sql`TRUE`
      : sql`(hcb.branch_id IS NULL OR ${sql.raw(branchScopeRawClause(scope, "hcb.branch_id"))})`;
    const result = await db.execute(sql`
      SELECT hcb.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        p.phone as patient_phone,
        pb.bill_number
      FROM health_checkup_bills hcb
      LEFT JOIN patients p ON hcb.patient_id = p.id
      LEFT JOIN patient_bills pb ON hcb.bill_id = pb.id
      WHERE hcb.completion_percentage = 100 AND hcb.report_status != 'generated' AND ${branchClause}
      ORDER BY hcb.updated_at DESC
    `);

    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/health-checkup/:id/generate-report", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);

    const [checkup] = await db.select().from(healthCheckupBillsTable)
      .where(eq(healthCheckupBillsTable.id, id));

    if (!checkup) {
      res.status(404).json({ error: "Health checkup bill not found" });
      return;
    }

    {
      const s = resolveRequestBranchScope(req);
      if (s !== null && checkup.branchId != null && !isBranchAllowed(s, checkup.branchId)) {
        res.status(403).json({ error: "Forbidden" }); return;
      }
    }

    const services = checkup.servicesUnlocked as any[];
    const labReports: any[] = [];
    const radiologyReports: any[] = [];
    const consultationNotes: any[] = [];

    for (const svc of services) {
      if (!svc.linkedOrderId) continue;

      if (svc.department === "lab" || svc.department === "pathology") {
        const reportResult = await db.execute(sql`
          SELECT * FROM lab_reports WHERE id = ${svc.linkedOrderId}
        `);
        if (reportResult.rows.length > 0) labReports.push(reportResult.rows[0]);
      } else if (svc.department === "radiology") {
        const reportResult = await db.execute(sql`
          SELECT * FROM lab_reports WHERE id = ${svc.linkedOrderId}
        `);
        if (reportResult.rows.length > 0) radiologyReports.push(reportResult.rows[0]);
      } else if (svc.department === "OPD" || svc.serviceType === "consultation") {
        const aptResult = await db.execute(sql`
          SELECT * FROM appointments WHERE id = ${svc.linkedOrderId}
        `);
        if (aptResult.rows.length > 0) consultationNotes.push(aptResult.rows[0]);
      }
    }

    await db.update(healthCheckupBillsTable)
      .set({
        reportStatus: "generated",
        reportGeneratedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(healthCheckupBillsTable.id, id));

    const [patient] = await db.select().from(patientsTable)
      .where(eq(patientsTable.id, checkup.patientId));

    res.json({
      checkupId: id,
      patient: patient ? {
        name: `${patient.firstName} ${patient.lastName}`,
        mrn: patient.mrn,
        phone: patient.phone,
      } : null,
      packageName: checkup.packageName,
      packageRate: checkup.packageRate,
      validFrom: checkup.validFrom,
      validUntil: checkup.validUntil,
      services: services,
      labReports,
      radiologyReports,
      consultationNotes,
      generatedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export async function updateCheckupServiceByOrder(linkedOrderId: number, department: string): Promise<void> {
  try {
    const result = await db.execute(sql`
      SELECT id, services_unlocked, total_services FROM health_checkup_bills
      WHERE services_unlocked::text LIKE ${'%"linkedOrderId":' + linkedOrderId + '%'}
      AND valid_until >= NOW()
    `);

    if (result.rows.length === 0) return;

    for (const row of result.rows) {
      const checkup = row as any;
      const services = (typeof checkup.services_unlocked === 'string'
        ? JSON.parse(checkup.services_unlocked)
        : checkup.services_unlocked) as any[];

      let changed = false;
      for (let i = 0; i < services.length; i++) {
        if (services[i].linkedOrderId === linkedOrderId && services[i].status !== "completed") {
          services[i] = {
            ...services[i],
            status: "completed",
            completedAt: new Date().toISOString(),
          };
          changed = true;
        }
      }

      if (changed) {
        const completedCount = services.filter((s: any) => s.status === "completed").length;
        const completionPct = services.length > 0 ? Math.round((completedCount / services.length) * 100) : 0;
        const reportStatus = completionPct === 100 ? "ready" : "pending";

        await db.execute(sql`
          UPDATE health_checkup_bills SET
            services_unlocked = ${JSON.stringify(services)}::jsonb,
            completed_services = ${completedCount},
            completion_percentage = ${completionPct},
            report_status = ${reportStatus},
            updated_at = NOW()
          WHERE id = ${checkup.id}
        `);
      }
    }
  } catch (err: any) {
    console.error("Error updating health checkup service status:", err.message);
  }
}

export default router;
