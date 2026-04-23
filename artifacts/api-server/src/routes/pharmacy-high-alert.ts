import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/high-alert", requireAuth, requirePharmacyAccess("high_alert"));
const dbErr = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const alertCategoryEnum = z.enum([
  "concentrated_electrolyte", "anticoagulant", "insulin", "chemotherapy",
  "neuromuscular_blocker", "opioid", "sedative", "thrombolytic", "custom"
]);

const highAlertSchema = z.object({
  drug_master_id: z.number().int().positive(),
  alert_category: alertCategoryEnum,
  risk_rationale: z.string().optional(),
  double_check_required: z.boolean().default(true),
  special_storage_required: z.boolean().default(false),
  special_storage_notes: z.string().optional(),
  warning_label_text: z.string().optional(),
  reference_source: z.enum(["ISMP", "NABH", "internal"]).default("internal"),
});

const doubleCheckFirstSchema = z.object({
  drug_master_id: z.number().int().positive(),
  dispense_item_id: z.number().int().optional(),
  patient_id: z.number().int().optional(),
  prescription_id: z.number().int().optional(),
  first_check_by: z.string().min(1),
  first_check_notes: z.string().optional(),
});

const doubleCheckSecondSchema = z.object({
  double_check_id: z.number().int().positive(),
  second_check_by: z.string().min(1),
  second_check_notes: z.string().optional(),
});

const overrideSchema = z.object({
  double_check_id: z.number().int().positive(),
  override_reason: z.string().min(5),
  override_approved_by: z.string().min(1),
});

const storageLogSchema = z.object({
  drug_master_id: z.number().int().positive(),
  branch_id: z.number().int().optional(),
  storage_location_id: z.number().int().optional(),
  verified_by: z.string().min(1),
  is_separately_stored: z.boolean(),
  is_labeled: z.boolean(),
  remarks: z.string().optional(),
});

router.get("/pharmacy/high-alert/drugs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const activeOnly = req.query.active !== "false";
    const category = req.query.category as string | undefined;

    let conditions = sql`1=1`;
    if (activeOnly) conditions = sql`${conditions} AND ha.is_active = true`;
    if (category) conditions = sql`${conditions} AND ha.alert_category = ${category}`;

    const rows = await db.execute(sql`
      SELECT ha.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form, dm.schedule_type
      FROM high_alert_drugs ha
      LEFT JOIN drug_master dm ON ha.drug_master_id = dm.id
      WHERE ${conditions}
      ORDER BY ha.alert_category, dm.brand_name
    `);
    res.json(rows.rows);
  } catch (err) { dbErr(res, err); }
});

router.get("/pharmacy/high-alert/drugs/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const row = await db.execute(sql`
      SELECT ha.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form, dm.schedule_type
      FROM high_alert_drugs ha
      LEFT JOIN drug_master dm ON ha.drug_master_id = dm.id
      WHERE ha.id = ${id}
    `);
    if (row.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row.rows[0]);
  } catch (err) { dbErr(res, err); }
});

router.post("/pharmacy/high-alert/drugs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = highAlertSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const d = parsed.data;
  const user = (req as any).user?.username || req.body.added_by || "system";
  try {
    const existing = await db.execute(sql`
      SELECT id FROM high_alert_drugs WHERE drug_master_id = ${d.drug_master_id} AND is_active = true
    `);
    if (existing.rows.length > 0) {
      res.status(409).json({ error: "Drug already flagged as high-alert" }); return;
    }

    const result = await db.execute(sql`
      INSERT INTO high_alert_drugs (drug_master_id, alert_category, risk_rationale, double_check_required, special_storage_required, special_storage_notes, warning_label_text, added_by, reference_source)
      VALUES (${d.drug_master_id}, ${d.alert_category}, ${d.risk_rationale || null}, ${d.double_check_required}, ${d.special_storage_required}, ${d.special_storage_notes || null}, ${d.warning_label_text || null}, ${user}, ${d.reference_source})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbErr(res, err); }
});

router.put("/pharmacy/high-alert/drugs/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = highAlertSchema.partial().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const d = parsed.data;
  try {
    const parts: any[] = [];
    if (d.alert_category !== undefined) parts.push(sql`alert_category = ${d.alert_category}`);
    if (d.risk_rationale !== undefined) parts.push(sql`risk_rationale = ${d.risk_rationale}`);
    if (d.double_check_required !== undefined) parts.push(sql`double_check_required = ${d.double_check_required}`);
    if (d.special_storage_required !== undefined) parts.push(sql`special_storage_required = ${d.special_storage_required}`);
    if (d.special_storage_notes !== undefined) parts.push(sql`special_storage_notes = ${d.special_storage_notes}`);
    if (d.warning_label_text !== undefined) parts.push(sql`warning_label_text = ${d.warning_label_text}`);
    if (d.reference_source !== undefined) parts.push(sql`reference_source = ${d.reference_source}`);
    parts.push(sql`updated_at = now()`);

    if (parts.length === 1) { res.status(400).json({ error: "No fields to update" }); return; }

    const setClauses = sql.join(parts, sql`, `);
    const result = await db.execute(sql`
      UPDATE high_alert_drugs SET ${setClauses} WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbErr(res, err); }
});

router.patch("/pharmacy/high-alert/drugs/:id/deactivate", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const result = await db.execute(sql`
      UPDATE high_alert_drugs SET is_active = false, updated_at = now() WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbErr(res, err); }
});

router.patch("/pharmacy/high-alert/drugs/:id/activate", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const result = await db.execute(sql`
      UPDATE high_alert_drugs SET is_active = true, updated_at = now() WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbErr(res, err); }
});

router.get("/pharmacy/high-alert/check/:drugMasterId", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const drugId = (paramId(req.params.drugMasterId) ?? NaN);
  if (isNaN(drugId)) { res.status(400).json({ error: "Invalid drug ID" }); return; }
  try {
    const row = await db.execute(sql`
      SELECT ha.*, dm.brand_name, dm.generic_name, dm.strength
      FROM high_alert_drugs ha
      LEFT JOIN drug_master dm ON ha.drug_master_id = dm.id
      WHERE ha.drug_master_id = ${drugId} AND ha.is_active = true
    `);
    if (row.rows.length === 0) {
      res.json({ is_high_alert: false, drug_master_id: drugId }); return;
    }
    res.json({ is_high_alert: true, drug_master_id: drugId, alert: row.rows[0] });
  } catch (err) { dbErr(res, err); }
});

router.post("/pharmacy/high-alert/double-check/first", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = doubleCheckFirstSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const d = parsed.data;
  try {
    const ha = await db.execute(sql`
      SELECT id, double_check_required FROM high_alert_drugs WHERE drug_master_id = ${d.drug_master_id} AND is_active = true
    `);
    if (ha.rows.length === 0) { res.status(400).json({ error: "Drug is not flagged as high-alert" }); return; }

    const result = await db.execute(sql`
      INSERT INTO high_alert_double_checks (drug_master_id, dispense_item_id, patient_id, prescription_id, first_check_by, first_check_at, first_check_notes)
      VALUES (${d.drug_master_id}, ${d.dispense_item_id || null}, ${d.patient_id || null}, ${d.prescription_id || null}, ${d.first_check_by}, now(), ${d.first_check_notes || null})
      RETURNING *
    `);
    res.status(201).json({ message: "First check recorded. Awaiting second pharmacist verification.", check: result.rows[0] });
  } catch (err) { dbErr(res, err); }
});

router.post("/pharmacy/high-alert/double-check/second", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = doubleCheckSecondSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const d = parsed.data;
  try {
    const check = await db.execute(sql`
      SELECT * FROM high_alert_double_checks WHERE id = ${d.double_check_id} AND both_checks_passed = false AND second_check_by IS NULL
    `);
    if (check.rows.length === 0) { res.status(404).json({ error: "Pending double-check not found or already completed" }); return; }

    const c = check.rows[0] as any;
    if (c.first_check_by === d.second_check_by) {
      res.status(400).json({ error: "Second check must be performed by a different pharmacist" }); return;
    }

    const result = await db.execute(sql`
      UPDATE high_alert_double_checks
      SET second_check_by = ${d.second_check_by}, second_check_at = now(), second_check_notes = ${d.second_check_notes || null}, both_checks_passed = true
      WHERE id = ${d.double_check_id}
      RETURNING *
    `);
    res.json({ message: "Double-check verification complete. Dispensing authorized.", check: result.rows[0] });
  } catch (err) { dbErr(res, err); }
});

router.post("/pharmacy/high-alert/double-check/override", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = overrideSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const d = parsed.data;
  try {
    const check = await db.execute(sql`
      SELECT * FROM high_alert_double_checks WHERE id = ${d.double_check_id} AND both_checks_passed = false
    `);
    if (check.rows.length === 0) { res.status(404).json({ error: "Pending double-check not found or already completed" }); return; }

    const result = await db.execute(sql`
      UPDATE high_alert_double_checks
      SET both_checks_passed = true, override_reason = ${d.override_reason}, override_approved_by = ${d.override_approved_by}, second_check_at = now()
      WHERE id = ${d.double_check_id}
      RETURNING *
    `);
    res.json({ message: "Override approved. Dispensing authorized with audit record.", check: result.rows[0] });
  } catch (err) { dbErr(res, err); }
});

router.get("/pharmacy/high-alert/double-checks", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { drug_master_id, patient_id, pending, limit: lim } = req.query;
    let conditions = sql`1=1`;
    if (drug_master_id) conditions = sql`${conditions} AND dc.drug_master_id = ${parseInt(drug_master_id as string)}`;
    if (patient_id) conditions = sql`${conditions} AND dc.patient_id = ${parseInt(patient_id as string)}`;
    if (pending === "true") conditions = sql`${conditions} AND dc.both_checks_passed = false`;

    const rows = await db.execute(sql`
      SELECT dc.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        pt.first_name || ' ' || pt.last_name AS patient_name
      FROM high_alert_double_checks dc
      LEFT JOIN drug_master dm ON dc.drug_master_id = dm.id
      LEFT JOIN patients pt ON dc.patient_id = pt.id
      WHERE ${conditions}
      ORDER BY dc.created_at DESC
      LIMIT ${parseInt(lim as string) || 100}
    `);
    res.json(rows.rows);
  } catch (err) { dbErr(res, err); }
});

router.post("/pharmacy/high-alert/storage-log", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const parsed = storageLogSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.errors[0].message }); return; }
  const d = parsed.data;
  const scope = resolveRequestBranchScope(req);
  if (d.branch_id && !isBranchAllowed(scope, Number(d.branch_id))) { res.status(403).json({ error: "Branch not allowed" }); return; }
  // Resolve a concrete branch_id — never fall back to tenant 1 (cross-branch leak).
  let resolvedBranch: number | null = d.branch_id != null ? Number(d.branch_id) : null;
  if (resolvedBranch == null) {
    const u = (req as any).user;
    if (typeof u?.branchId === "number") resolvedBranch = u.branchId;
    else if (Array.isArray(scope) && scope.length === 1) resolvedBranch = scope[0];
  }
  if (resolvedBranch == null) {
    res.status(400).json({ error: "branch_id is required" });
    return;
  }
  try {
    const result = await db.execute(sql`
      INSERT INTO high_alert_storage_log (drug_master_id, branch_id, storage_location_id, verified_by, is_separately_stored, is_labeled, remarks)
      VALUES (${d.drug_master_id}, ${resolvedBranch}, ${d.storage_location_id || null}, ${d.verified_by}, ${d.is_separately_stored}, ${d.is_labeled}, ${d.remarks || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbErr(res, err); }
});

router.get("/pharmacy/high-alert/storage-logs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { drug_master_id, date, branch_id } = req.query;
    const scope = resolveRequestBranchScope(req);
    let conditions = sql`${sql.raw(branchScopeRawClause(scope, "sl.branch_id"))}`;
    if (drug_master_id) conditions = sql`${conditions} AND sl.drug_master_id = ${parseInt(drug_master_id as string)}`;
    if (branch_id && (scope === null || scope.includes(parseInt(branch_id as string)))) conditions = sql`${conditions} AND sl.branch_id = ${parseInt(branch_id as string)}`;
    if (date) conditions = sql`${conditions} AND sl.verified_at::date = ${date as string}::date`;

    const rows = await db.execute(sql`
      SELECT sl.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        ha.alert_category, ha.special_storage_notes
      FROM high_alert_storage_log sl
      LEFT JOIN drug_master dm ON sl.drug_master_id = dm.id
      LEFT JOIN high_alert_drugs ha ON ha.drug_master_id = sl.drug_master_id AND ha.is_active = true
      WHERE ${conditions}
      ORDER BY sl.verified_at DESC
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbErr(res, err); }
});

router.get("/pharmacy/high-alert/dispense-log", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { drug_master_id, from_date, to_date, pharmacist } = req.query;
    let conditions = sql`dc.both_checks_passed = true`;
    if (drug_master_id) conditions = sql`${conditions} AND dc.drug_master_id = ${parseInt(drug_master_id as string)}`;
    if (from_date) conditions = sql`${conditions} AND dc.created_at >= ${from_date as string}::date`;
    if (to_date) conditions = sql`${conditions} AND dc.created_at <= (${to_date as string}::date + interval '1 day')`;
    if (pharmacist) conditions = sql`${conditions} AND (dc.first_check_by ILIKE ${'%' + pharmacist + '%'} OR dc.second_check_by ILIKE ${'%' + pharmacist + '%'})`;

    const rows = await db.execute(sql`
      SELECT dc.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        ha.alert_category, ha.warning_label_text,
        pt.first_name || ' ' || pt.last_name AS patient_name, pt.mrn
      FROM high_alert_double_checks dc
      LEFT JOIN drug_master dm ON dc.drug_master_id = dm.id
      LEFT JOIN high_alert_drugs ha ON ha.drug_master_id = dc.drug_master_id AND ha.is_active = true
      LEFT JOIN patients pt ON dc.patient_id = pt.id
      WHERE ${conditions}
      ORDER BY dc.created_at DESC
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbErr(res, err); }
});

router.get("/pharmacy/high-alert/compliance-report", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const month = req.query.month as string || new Date().toISOString().slice(0, 7);
    const startDate = `${month}-01`;
    const endDate = `${month}-01::date + interval '1 month'`;

    const total = await db.execute(sql`
      SELECT count(*) AS total FROM high_alert_double_checks
      WHERE created_at >= ${startDate}::date AND created_at < ${startDate}::date + interval '1 month'
    `);
    const passed = await db.execute(sql`
      SELECT count(*) AS total FROM high_alert_double_checks
      WHERE created_at >= ${startDate}::date AND created_at < ${startDate}::date + interval '1 month'
        AND both_checks_passed = true AND override_reason IS NULL
    `);
    const overrides = await db.execute(sql`
      SELECT count(*) AS total FROM high_alert_double_checks
      WHERE created_at >= ${startDate}::date AND created_at < ${startDate}::date + interval '1 month'
        AND override_reason IS NOT NULL
    `);

    const byCategory = await db.execute(sql`
      SELECT ha.alert_category, count(*) AS total,
        count(*) FILTER (WHERE dc.both_checks_passed = true AND dc.override_reason IS NULL) AS proper_checks,
        count(*) FILTER (WHERE dc.override_reason IS NOT NULL) AS overrides
      FROM high_alert_double_checks dc
      LEFT JOIN high_alert_drugs ha ON ha.drug_master_id = dc.drug_master_id AND ha.is_active = true
      WHERE dc.created_at >= ${startDate}::date AND dc.created_at < ${startDate}::date + interval '1 month'
      GROUP BY ha.alert_category
    `);

    const storageCompliance = await db.execute(sql`
      SELECT count(*) AS total,
        count(*) FILTER (WHERE is_separately_stored = true AND is_labeled = true) AS compliant
      FROM high_alert_storage_log
      WHERE verified_at >= ${startDate}::date AND verified_at < ${startDate}::date + interval '1 month'
    `);

    const totalNum = Number((total.rows[0] as any).total);
    const passedNum = Number((passed.rows[0] as any).total);
    const overrideNum = Number((overrides.rows[0] as any).total);
    const storageTotal = Number((storageCompliance.rows[0] as any).total);
    const storageCompliant = Number((storageCompliance.rows[0] as any).compliant);

    res.json({
      month,
      double_check: {
        total: totalNum,
        proper_checks: passedNum,
        overrides: overrideNum,
        compliance_rate: totalNum > 0 ? Math.round((passedNum / totalNum) * 100 * 10) / 10 : 100,
      },
      storage: {
        total_checks: storageTotal,
        compliant: storageCompliant,
        compliance_rate: storageTotal > 0 ? Math.round((storageCompliant / storageTotal) * 100 * 10) / 10 : 100,
      },
      by_category: byCategory.rows,
    });
  } catch (err) { dbErr(res, err); }
});

router.post("/pharmacy/high-alert/seed-ismp", requireAuth, requireRbac("pharmacy",null,null,"create"), async (_req, res) => {
  try {
    const ismpDrugs = [
      { name: "Potassium Chloride", category: "concentrated_electrolyte", rationale: "Concentrated electrolyte - fatal if given undiluted IV push", storage: true, storageNotes: "Store in red-lidded bins, separate from general stock. Locked cabinet required.", label: "CONCENTRATED ELECTROLYTE - Must be diluted before use" },
      { name: "Sodium Chloride Hypertonic", category: "concentrated_electrolyte", rationale: "Concentrated electrolyte - risk of osmotic demyelination if given too rapidly", storage: true, storageNotes: "Store separately from normal saline. Red-lidded bins.", label: "CONCENTRATED ELECTROLYTE - Must be diluted before use" },
      { name: "Heparin", category: "anticoagulant", rationale: "Narrow therapeutic index - risk of fatal bleeding", storage: false, storageNotes: null, label: "ANTICOAGULANT - Verify dose and units carefully" },
      { name: "Warfarin", category: "anticoagulant", rationale: "Narrow therapeutic index - multiple drug interactions, requires INR monitoring", storage: false, storageNotes: null, label: "ANTICOAGULANT - Check INR before dispensing" },
      { name: "Enoxaparin", category: "anticoagulant", rationale: "Low molecular weight heparin - dose-dependent bleeding risk", storage: false, storageNotes: null, label: "ANTICOAGULANT - Verify dose by weight" },
      { name: "Insulin Regular", category: "insulin", rationale: "Look-alike/sound-alike risk between insulin types, fatal hypoglycemia risk", storage: true, storageNotes: "Store separately by insulin type. Refrigerate. Color-coded bins.", label: "INSULIN - Verify type, dose, and units" },
      { name: "Insulin Glargine", category: "insulin", rationale: "Long-acting insulin - must not be confused with rapid-acting types", storage: true, storageNotes: "Store separately from rapid-acting insulin. Clear labeling required.", label: "INSULIN - Long-acting. Verify type and dose." },
      { name: "Methotrexate", category: "chemotherapy", rationale: "Cytotoxic agent - fatal in accidental daily (vs weekly) dosing", storage: true, storageNotes: "Handle with PPE. Separate from non-cytotoxic drugs. Spill kit nearby.", label: "CHEMOTHERAPY - Handle with PPE. Weekly dosing for non-oncology use." },
      { name: "Cisplatin", category: "chemotherapy", rationale: "Cytotoxic - nephrotoxic, ototoxic. Must not be confused with carboplatin.", storage: true, storageNotes: "Handle with PPE. Cytotoxic spill kit required. Separate storage.", label: "CHEMOTHERAPY - Handle with PPE" },
      { name: "Succinylcholine", category: "neuromuscular_blocker", rationale: "Causes paralysis - must only be used with intubation equipment available", storage: true, storageNotes: "Locked storage. Separate from all other medications. Warning sticker on container.", label: "NEUROMUSCULAR BLOCKER - Causes paralysis. OR/ICU use only." },
      { name: "Vecuronium", category: "neuromuscular_blocker", rationale: "Causes paralysis - fatal if given in error outside controlled setting", storage: true, storageNotes: "Locked storage. Separate from look-alike drugs.", label: "NEUROMUSCULAR BLOCKER - Causes paralysis. Restricted area use only." },
      { name: "Morphine", category: "opioid", rationale: "Respiratory depression risk - dose-dependent. Schedule H1/NDPS drug.", storage: true, storageNotes: "NDPS locked cabinet. Double-lock system. Narcotic register.", label: "OPIOID - Monitor respiratory rate. NDPS Act controlled." },
      { name: "Fentanyl", category: "opioid", rationale: "Ultra-potent opioid - 100x morphine potency. Fatal in microgram errors.", storage: true, storageNotes: "NDPS locked cabinet. Separate from morphine patches.", label: "OPIOID - Ultra-potent. Verify dose in micrograms." },
      { name: "Midazolam", category: "sedative", rationale: "Rapid-onset sedative - respiratory depression risk, especially with opioids", storage: false, storageNotes: null, label: "SEDATIVE - Monitor respiratory status. Reversal agent (flumazenil) must be available." },
      { name: "Propofol", category: "sedative", rationale: "IV anesthetic/sedative - cardiovascular and respiratory depression", storage: false, storageNotes: null, label: "SEDATIVE/ANESTHETIC - ICU/OR use only. Monitor vitals continuously." },
      { name: "Alteplase", category: "thrombolytic", rationale: "Thrombolytic - major bleeding risk including intracranial hemorrhage", storage: true, storageNotes: "Refrigerate. Separate area. Emergency use labeling.", label: "THROMBOLYTIC - Major bleeding risk. Emergency use protocol required." },
      { name: "Tenecteplase", category: "thrombolytic", rationale: "Thrombolytic - irreversible fibrinolysis, bleeding risk", storage: true, storageNotes: "Refrigerate. Emergency drugs area.", label: "THROMBOLYTIC - Major bleeding risk. Single bolus dosing." },
    ];

    let seeded = 0;
    let skipped = 0;
    for (const drug of ismpDrugs) {
      const match = await db.execute(sql`
        SELECT id FROM drug_master WHERE brand_name ILIKE ${drug.name} OR generic_name ILIKE ${drug.name} LIMIT 1
      `);

      let drugId: number;
      if (match.rows.length > 0) {
        drugId = (match.rows[0] as any).id;
      } else {
        const ins = await db.execute(sql`
          INSERT INTO drug_master (brand_name, generic_name, dosage_form, strength, unit_of_measure, is_formulary, is_active)
          VALUES (${drug.name}, ${drug.name}, 'injection', 'Standard', 'each', true, true)
          RETURNING id
        `);
        drugId = (ins.rows[0] as any).id;
      }

      const existing = await db.execute(sql`
        SELECT id FROM high_alert_drugs WHERE drug_master_id = ${drugId} AND is_active = true
      `);
      if (existing.rows.length > 0) { skipped++; continue; }

      await db.execute(sql`
        INSERT INTO high_alert_drugs (drug_master_id, alert_category, risk_rationale, double_check_required, special_storage_required, special_storage_notes, warning_label_text, added_by, reference_source)
        VALUES (${drugId}, ${drug.category}, ${drug.rationale}, true, ${drug.storage}, ${drug.storageNotes}, ${drug.label}, 'ISMP_SEED', 'ISMP')
      `);
      seeded++;
    }

    res.json({ message: `ISMP high-alert drug list seeded`, seeded, skipped, total: ismpDrugs.length });
  } catch (err) { dbErr(res, err); }
});

export default router;
