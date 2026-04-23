import { Router, type IRouter } from "express";
import { eq, desc, and, sql, isNull, or, gte, lte } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import {
  db,
  serviceCategoriesTable,
  serviceRateMasterTable,
  patientCategoryRatesTable,
  doctorConsultationRatesTable,
  advanceDepositRulesTable,
  surgeryAdvanceRulesTable,
  healthCheckupPackagesTable,
  taxConfigurationTable,
  billsTable,
} from "@workspace/db";
import { paramId } from "../lib/query";

const router: IRouter = Router();

router.use("/billing/config", requireAuth);
router.use("/billing/gate", requireAuth);


router.get("/billing/gate/check/:serviceType/:serviceId", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const { serviceType, serviceId } = req.params;
    const sid = parseInt(String(serviceId));

    const result = await db.execute(sql`
      SELECT id, bill_number, total_amount, paid_amount, payment_status
      FROM bills
      WHERE bill_type = ${serviceType}
      AND id = ${sid}
      ORDER BY created_at DESC
      LIMIT 1
    `);

    const bill = result.rows?.[0] as any;

    if (!bill) {
      res.json({
        access_granted: false,
        payment_status: "PENDING",
        paid_amount: 0,
        balance_due: 0,
        receipt_number: null,
        gate_message: "No billing record found. Payment required before service access.",
      });
      return;
    }

    const totalAmount = parseFloat(bill.total_amount || "0");
    const paidAmount = parseFloat(bill.paid_amount || "0");
    const balanceDue = totalAmount - paidAmount;
    const status = bill.payment_status;

    let accessGranted = false;
    let paymentStatus = "PENDING";
    let gateMessage = "Payment required before service access.";

    if (status === "paid") {
      accessGranted = true;
      paymentStatus = "PAID";
      gateMessage = "Payment cleared. Service access granted.";
    } else if (status === "partial") {
      accessGranted = false;
      paymentStatus = "PARTIAL";
      gateMessage = `Partial payment received. Balance due: ${balanceDue.toFixed(2)}`;
    } else if (status === "waived") {
      accessGranted = true;
      paymentStatus = "WAIVED";
      gateMessage = "Payment waived. Service access granted.";
    } else if (status === "insurance_cleared") {
      accessGranted = true;
      paymentStatus = "INSURANCE_CLEARED";
      gateMessage = "Insurance clearance confirmed. Service access granted.";
    }

    const overrideResult = await db.execute(sql`
      SELECT id FROM payment_gate_overrides
      WHERE service_type = ${serviceType} AND service_id = ${sid}
      ORDER BY created_at DESC LIMIT 1
    `);
    if (overrideResult.rows?.length > 0) {
      accessGranted = true;
      gateMessage = "Emergency override active. Service access granted.";
    }

    res.json({
      access_granted: accessGranted,
      payment_status: paymentStatus,
      paid_amount: paidAmount,
      balance_due: balanceDue,
      receipt_number: bill.bill_number || null,
      gate_message: gateMessage,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/gate/override", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can grant emergency overrides" });
      return;
    }

    const { serviceType, serviceId, reason } = req.body;
    if (!serviceType || !serviceId || !reason) {
      res.status(400).json({ error: "serviceType, serviceId, and reason are required" });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO payment_gate_overrides (service_type, service_id, overridden_by, override_reason)
      VALUES (${serviceType}, ${parseInt(serviceId)}, ${req.user.userId}, ${reason})
      RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/categories", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    const categories = await db.select().from(serviceCategoriesTable)
      .orderBy(serviceCategoriesTable.name);
    res.json(categories);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/categories", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { name, department } = req.body;
    const [cat] = await db.insert(serviceCategoriesTable).values({ name, department }).returning();
    res.status(201).json(cat);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/categories/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { name, department, isActive } = req.body;
    const updates: any = {};
    if (name !== undefined) updates.name = name;
    if (department !== undefined) updates.department = department;
    if (isActive !== undefined) updates.isActive = isActive;

    const [cat] = await db.update(serviceCategoriesTable).set(updates)
      .where(eq(serviceCategoriesTable.id, id)).returning();
    if (!cat) { res.status(404).json({ error: "Category not found" }); return; }
    res.json(cat);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/rates", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const dept = req.query.department as string | undefined;
    const serviceType = req.query.serviceType as string | undefined;
    const activeOnly = req.query.activeOnly !== "false";

    let conditions = [];
    if (dept) conditions.push(eq(serviceRateMasterTable.department, dept));
    if (serviceType) conditions.push(eq(serviceRateMasterTable.serviceType, serviceType));
    if (activeOnly) conditions.push(eq(serviceRateMasterTable.isActive, true));

    const rates = await db.select({
      id: serviceRateMasterTable.id,
      serviceCode: serviceRateMasterTable.serviceCode,
      serviceName: serviceRateMasterTable.serviceName,
      serviceCategoryId: serviceRateMasterTable.serviceCategoryId,
      categoryName: serviceCategoriesTable.name,
      department: serviceRateMasterTable.department,
      serviceType: serviceRateMasterTable.serviceType,
      baseRate: serviceRateMasterTable.baseRate,
      isGstApplicable: serviceRateMasterTable.isGstApplicable,
      gstRate: serviceRateMasterTable.gstRate,
      gstHsnCode: serviceRateMasterTable.gstHsnCode,
      isActive: serviceRateMasterTable.isActive,
      effectiveFrom: serviceRateMasterTable.effectiveFrom,
      effectiveTo: serviceRateMasterTable.effectiveTo,
      createdAt: serviceRateMasterTable.createdAt,
    })
      .from(serviceRateMasterTable)
      .leftJoin(serviceCategoriesTable, eq(serviceRateMasterTable.serviceCategoryId, serviceCategoriesTable.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(serviceRateMasterTable.department, serviceRateMasterTable.serviceName);

    res.json(rates);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/rates", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { serviceName, serviceCategoryId, department, serviceType, baseRate,
            isGstApplicable, gstRate, gstHsnCode, effectiveFrom, effectiveTo, branchId } = req.body;

    const seqResult = await db.execute(sql`SELECT nextval('service_code_seq') as seq`);
    const seq = String((seqResult.rows[0] as any).seq).padStart(4, "0");
    const deptCode = (department || "OTH").toUpperCase().substring(0, 3);
    const serviceCode = `SVC/${deptCode}/${seq}`;

    const [rate] = await db.insert(serviceRateMasterTable).values({
      serviceName,
      serviceCode,
      serviceCategoryId: serviceCategoryId ? parseInt(serviceCategoryId) : null,
      department,
      serviceType,
      baseRate: String(baseRate || 0),
      isGstApplicable: isGstApplicable || false,
      gstRate: String(gstRate || 0),
      gstHsnCode,
      effectiveFrom: effectiveFrom || new Date().toISOString().split("T")[0],
      effectiveTo: effectiveTo || null,
      branchId: branchId ? parseInt(branchId) : null,
      createdBy: req.user?.userId,
    }).returning();

    res.status(201).json(rate);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/rates/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { serviceName, serviceCategoryId, department, serviceType, baseRate,
            isGstApplicable, gstRate, gstHsnCode, effectiveFrom, effectiveTo, isActive } = req.body;

    const [existing] = await db.select().from(serviceRateMasterTable).where(eq(serviceRateMasterTable.id, id));
    if (!existing) { res.status(404).json({ error: "Rate not found" }); return; }

    if (baseRate !== undefined && String(baseRate) !== String(existing.baseRate)) {
      await db.execute(sql`
        INSERT INTO service_rate_history (service_rate_id, old_rate, new_rate, changed_by, change_reason)
        VALUES (${id}, ${existing.baseRate}, ${String(baseRate)}, ${req.user?.userId || null}, ${req.body.changeReason || 'Rate updated'})
      `);
    }

    const updates: any = { updatedAt: new Date() };
    if (serviceName !== undefined) updates.serviceName = serviceName;
    if (serviceCategoryId !== undefined) updates.serviceCategoryId = parseInt(serviceCategoryId);
    if (department !== undefined) updates.department = department;
    if (serviceType !== undefined) updates.serviceType = serviceType;
    if (baseRate !== undefined) updates.baseRate = String(baseRate);
    if (isGstApplicable !== undefined) updates.isGstApplicable = isGstApplicable;
    if (gstRate !== undefined) updates.gstRate = String(gstRate);
    if (gstHsnCode !== undefined) updates.gstHsnCode = gstHsnCode;
    if (effectiveFrom !== undefined) updates.effectiveFrom = effectiveFrom;
    if (effectiveTo !== undefined) updates.effectiveTo = effectiveTo;
    if (isActive !== undefined) updates.isActive = isActive;

    const [updated] = await db.update(serviceRateMasterTable).set(updates)
      .where(eq(serviceRateMasterTable.id, id)).returning();
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/config/rates/:id/history", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const result = await db.execute(sql`
      SELECT h.*, u.full_name as changed_by_name
      FROM service_rate_history h
      LEFT JOIN auth_users u ON h.changed_by = u.id
      WHERE h.service_rate_id = ${id}
      ORDER BY h.changed_at DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/patient-category-rates", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const serviceRateId = req.query.serviceRateId ? parseInt(req.query.serviceRateId as string) : undefined;

    const result = await db.execute(sql`
      SELECT pcr.*, srm.service_name, srm.service_code, srm.base_rate, srm.department
      FROM patient_category_rates pcr
      JOIN service_rate_master srm ON pcr.service_rate_id = srm.id
      ${serviceRateId ? sql`WHERE pcr.service_rate_id = ${serviceRateId}` : sql``}
      ORDER BY srm.service_name, pcr.patient_category
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/patient-category-rates", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { serviceRateId, patientCategory, rate, discountPercent } = req.body;
    const [pcr] = await db.insert(patientCategoryRatesTable).values({
      serviceRateId: parseInt(serviceRateId),
      patientCategory,
      rate: String(rate || 0),
      discountPercent: String(discountPercent || 0),
    }).returning();
    res.status(201).json(pcr);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/patient-category-rates/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { rate, discountPercent } = req.body;
    const updates: any = {};
    if (rate !== undefined) updates.rate = String(rate);
    if (discountPercent !== undefined) updates.discountPercent = String(discountPercent);

    const [updated] = await db.update(patientCategoryRatesTable).set(updates)
      .where(eq(patientCategoryRatesTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/patient-category-rates/bulk", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { rates } = req.body;
    if (!Array.isArray(rates) || rates.length === 0) {
      res.status(400).json({ error: "rates array required" });
      return;
    }

    const results = [];
    for (const r of rates) {
      if (r.id) {
        const [updated] = await db.update(patientCategoryRatesTable).set({
          rate: String(r.rate),
          discountPercent: String(r.discountPercent || 0),
        }).where(eq(patientCategoryRatesTable.id, r.id)).returning();
        results.push(updated);
      } else {
        const [inserted] = await db.insert(patientCategoryRatesTable).values({
          serviceRateId: parseInt(r.serviceRateId),
          patientCategory: r.patientCategory,
          rate: String(r.rate || 0),
          discountPercent: String(r.discountPercent || 0),
        }).returning();
        results.push(inserted);
      }
    }
    res.json(results);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/doctor-rates", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const doctorId = req.query.doctorId ? parseInt(req.query.doctorId as string) : undefined;

    const result = await db.execute(sql`
      SELECT dcr.*, concat(d.first_name, ' ', d.last_name) as doctor_name
      FROM doctor_consultation_rates dcr
      LEFT JOIN doctors d ON dcr.doctor_id = d.id
      ${doctorId ? sql`WHERE dcr.doctor_id = ${doctorId}` : sql``}
      ORDER BY dcr.doctor_id, dcr.visit_type
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/doctor-rates", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { doctorId, visitType, patientCategory, rate, validFrom, validTo } = req.body;
    const [dcr] = await db.insert(doctorConsultationRatesTable).values({
      doctorId: parseInt(doctorId),
      visitType,
      patientCategory: patientCategory || "general",
      rate: String(rate || 0),
      validFrom: validFrom || new Date().toISOString().split("T")[0],
      validTo: validTo || null,
    }).returning();
    res.status(201).json(dcr);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/doctor-rates/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { visitType, patientCategory, rate, validFrom, validTo, isActive } = req.body;
    const updates: any = {};
    if (visitType !== undefined) updates.visitType = visitType;
    if (patientCategory !== undefined) updates.patientCategory = patientCategory;
    if (rate !== undefined) updates.rate = String(rate);
    if (validFrom !== undefined) updates.validFrom = validFrom;
    if (validTo !== undefined) updates.validTo = validTo;
    if (isActive !== undefined) updates.isActive = isActive;

    const [updated] = await db.update(doctorConsultationRatesTable).set(updates)
      .where(eq(doctorConsultationRatesTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/billing/config/doctor-rates/:id", requireRbac("billing",null,null,"void"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    await db.delete(doctorConsultationRatesTable).where(eq(doctorConsultationRatesTable.id, id));
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/advance-rules", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    const rules = await db.select().from(advanceDepositRulesTable)
      .orderBy(advanceDepositRulesTable.admissionType);
    res.json(rules);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/advance-rules", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { admissionType, depositType, fixedAmount, percentage, minimumDeposit, topUpTriggerPercent } = req.body;
    const [rule] = await db.insert(advanceDepositRulesTable).values({
      admissionType,
      depositType,
      fixedAmount: fixedAmount ? String(fixedAmount) : null,
      percentage: percentage ? String(percentage) : null,
      minimumDeposit: String(minimumDeposit || 0),
      topUpTriggerPercent: String(topUpTriggerPercent || 80),
    }).returning();
    res.status(201).json(rule);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/advance-rules/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { admissionType, depositType, fixedAmount, percentage, minimumDeposit, topUpTriggerPercent, isActive } = req.body;
    const updates: any = {};
    if (admissionType !== undefined) updates.admissionType = admissionType;
    if (depositType !== undefined) updates.depositType = depositType;
    if (fixedAmount !== undefined) updates.fixedAmount = fixedAmount ? String(fixedAmount) : null;
    if (percentage !== undefined) updates.percentage = percentage ? String(percentage) : null;
    if (minimumDeposit !== undefined) updates.minimumDeposit = String(minimumDeposit);
    if (topUpTriggerPercent !== undefined) updates.topUpTriggerPercent = String(topUpTriggerPercent);
    if (isActive !== undefined) updates.isActive = isActive;

    const [updated] = await db.update(advanceDepositRulesTable).set(updates)
      .where(eq(advanceDepositRulesTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/surgery-rules", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    const rules = await db.select().from(surgeryAdvanceRulesTable)
      .orderBy(surgeryAdvanceRulesTable.procedureName);
    res.json(rules);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/surgery-rules", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { procedureName, icd10Code, cptCode, advancePercent, minimumAdvance, cancellationPolicy } = req.body;
    const [rule] = await db.insert(surgeryAdvanceRulesTable).values({
      procedureName,
      icd10Code,
      cptCode,
      advancePercent: String(advancePercent || 50),
      minimumAdvance: String(minimumAdvance || 0),
      cancellationPolicy: cancellationPolicy || [],
    }).returning();
    res.status(201).json(rule);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/surgery-rules/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { procedureName, icd10Code, cptCode, advancePercent, minimumAdvance, cancellationPolicy, isActive } = req.body;
    const updates: any = {};
    if (procedureName !== undefined) updates.procedureName = procedureName;
    if (icd10Code !== undefined) updates.icd10Code = icd10Code;
    if (cptCode !== undefined) updates.cptCode = cptCode;
    if (advancePercent !== undefined) updates.advancePercent = String(advancePercent);
    if (minimumAdvance !== undefined) updates.minimumAdvance = String(minimumAdvance);
    if (cancellationPolicy !== undefined) updates.cancellationPolicy = cancellationPolicy;
    if (isActive !== undefined) updates.isActive = isActive;

    const [updated] = await db.update(surgeryAdvanceRulesTable).set(updates)
      .where(eq(surgeryAdvanceRulesTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/packages", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    const packages = await db.select().from(healthCheckupPackagesTable)
      .orderBy(healthCheckupPackagesTable.packageName);
    res.json(packages);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/packages", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { packageName, description, includedServices, packageRate, validForDays, branchId } = req.body;

    const seqResult = await db.execute(sql`SELECT nextval('package_code_seq') as seq`);
    const seq = String((seqResult.rows[0] as any).seq).padStart(4, "0");
    const packageCode = `PKG/HC/${seq}`;

    const [pkg] = await db.insert(healthCheckupPackagesTable).values({
      packageName,
      packageCode,
      description,
      includedServices: includedServices || [],
      packageRate: String(packageRate || 0),
      validForDays: validForDays || 365,
      branchId: branchId ? parseInt(branchId) : null,
    }).returning();
    res.status(201).json(pkg);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/packages/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { packageName, description, includedServices, packageRate, validForDays, isActive } = req.body;
    const updates: any = {};
    if (packageName !== undefined) updates.packageName = packageName;
    if (description !== undefined) updates.description = description;
    if (includedServices !== undefined) updates.includedServices = includedServices;
    if (packageRate !== undefined) updates.packageRate = String(packageRate);
    if (validForDays !== undefined) updates.validForDays = validForDays;
    if (isActive !== undefined) updates.isActive = isActive;

    const [updated] = await db.update(healthCheckupPackagesTable).set(updates)
      .where(eq(healthCheckupPackagesTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/tax", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    const configs = await db.select().from(taxConfigurationTable)
      .orderBy(taxConfigurationTable.serviceCategory);
    res.json(configs);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/config/tax", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { serviceCategory, isExempt, gstRate, hsnSacCode, effectiveFrom } = req.body;
    const [config] = await db.insert(taxConfigurationTable).values({
      serviceCategory,
      isExempt: isExempt !== false,
      gstRate: String(gstRate || 0),
      hsnSacCode,
      effectiveFrom: effectiveFrom || new Date().toISOString().split("T")[0],
    }).returning();
    res.status(201).json(config);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/config/tax/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { serviceCategory, isExempt, gstRate, hsnSacCode, effectiveFrom } = req.body;
    const updates: any = {};
    if (serviceCategory !== undefined) updates.serviceCategory = serviceCategory;
    if (isExempt !== undefined) updates.isExempt = isExempt;
    if (gstRate !== undefined) updates.gstRate = String(gstRate);
    if (hsnSacCode !== undefined) updates.hsnSacCode = hsnSacCode;
    if (effectiveFrom !== undefined) updates.effectiveFrom = effectiveFrom;

    const [updated] = await db.update(taxConfigurationTable).set(updates)
      .where(eq(taxConfigurationTable.id, id)).returning();
    if (!updated) { res.status(404).json({ error: "Not found" }); return; }
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/config/stats", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM service_rate_master WHERE is_active = true) as active_services,
        (SELECT COUNT(*) FROM service_categories WHERE is_active = true) as active_categories,
        (SELECT COUNT(*) FROM doctor_consultation_rates WHERE is_active = true) as doctor_rates,
        (SELECT COUNT(*) FROM health_checkup_packages WHERE is_active = true) as active_packages,
        (SELECT COUNT(*) FROM advance_deposit_rules WHERE is_active = true) as deposit_rules,
        (SELECT COUNT(*) FROM surgery_advance_rules WHERE is_active = true) as surgery_rules,
        (SELECT COUNT(*) FROM tax_configuration) as tax_configs,
        (SELECT COUNT(*) FROM patient_category_rates) as category_rates,
        (SELECT COUNT(*) FROM service_rate_history) as rate_changes
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/config/departments", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    res.json([
      { value: "OPD", label: "OPD" },
      { value: "lab", label: "Laboratory" },
      { value: "radiology", label: "Radiology" },
      { value: "IPD", label: "IPD" },
      { value: "OT", label: "Operation Theater" },
      { value: "pharmacy", label: "Pharmacy" },
      { value: "health_checkup", label: "Health Checkup" },
      { value: "ambulance", label: "Ambulance" },
      { value: "other", label: "Other" },
    ]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
