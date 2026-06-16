import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed, patientInScope } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/med-reconciliation", requireAuth, requirePharmacyAccess("med_recon"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const validIntParam = (v: any) => { if (!v) return null; const n = parseInt(v as string); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

(async () => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS medication_reconciliations (
        id SERIAL PRIMARY KEY,
        admission_id INTEGER NOT NULL REFERENCES ipd_admissions(id),
        patient_id INTEGER NOT NULL REFERENCES patients(id),
        org_id INTEGER,
        branch_id INTEGER,
        reconciliation_type VARCHAR(20) NOT NULL DEFAULT 'admission' CHECK (reconciliation_type IN ('admission','transfer','discharge')),
        status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','pharmacist_reviewed','doctor_signed_off','completed')),
        pharmacist_id INTEGER REFERENCES auth_users(id),
        pharmacist_name VARCHAR(200),
        pharmacist_reviewed_at TIMESTAMPTZ,
        doctor_id INTEGER REFERENCES auth_users(id),
        doctor_name VARCHAR(200),
        doctor_approved_at TIMESTAMPTZ,
        doctor_sign_off_at TIMESTAMPTZ,
        from_ward_id INTEGER,
        to_ward_id INTEGER,
        discharge_med_list JSONB,
        discharge_counselling_done BOOLEAN NOT NULL DEFAULT false,
        discharge_counselling_notes TEXT,
        language VARCHAR(10) NOT NULL DEFAULT 'en',
        notes TEXT,
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`ALTER TABLE medication_reconciliations ADD COLUMN IF NOT EXISTS org_id INTEGER`);
    await db.execute(sql`ALTER TABLE medication_reconciliations ADD COLUMN IF NOT EXISTS branch_id INTEGER`);
    await db.execute(sql`ALTER TABLE medication_reconciliations ADD COLUMN IF NOT EXISTS pharmacist_reviewed_at TIMESTAMPTZ`);
    await db.execute(sql`ALTER TABLE medication_reconciliations ADD COLUMN IF NOT EXISTS doctor_approved_at TIMESTAMPTZ`);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS home_medications (
        id SERIAL PRIMARY KEY,
        reconciliation_id INTEGER NOT NULL REFERENCES medication_reconciliations(id),
        patient_id INTEGER NOT NULL REFERENCES patients(id),
        drug_name VARCHAR(255) NOT NULL,
        generic_name VARCHAR(255),
        strength VARCHAR(100),
        dosage_form VARCHAR(50),
        dose VARCHAR(100) NOT NULL,
        route VARCHAR(50) NOT NULL DEFAULT 'oral',
        frequency VARCHAR(50) NOT NULL,
        indication TEXT,
        prescribed_by VARCHAR(200),
        duration_of_use VARCHAR(100),
        last_taken VARCHAR(100),
        adherence VARCHAR(20),
        source VARCHAR(50) NOT NULL DEFAULT 'patient_interview',
        source_reliability VARCHAR(20) NOT NULL DEFAULT 'moderate',
        is_otc BOOLEAN NOT NULL DEFAULT false,
        is_herbal_supplement BOOLEAN NOT NULL DEFAULT false,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS reconciliation_discrepancies (
        id SERIAL PRIMARY KEY,
        reconciliation_id INTEGER NOT NULL REFERENCES medication_reconciliations(id),
        home_medication_id INTEGER REFERENCES home_medications(id),
        hospital_order_id INTEGER,
        discrepancy_type VARCHAR(30) NOT NULL CHECK (discrepancy_type IN ('omission','duplication','interaction','dose_change','frequency_change','new_drug','therapeutic_substitution')),
        severity VARCHAR(10) NOT NULL DEFAULT 'yellow' CHECK (severity IN ('red','orange','yellow')),
        description TEXT NOT NULL,
        drug_name VARCHAR(255),
        home_dose VARCHAR(100),
        hospital_dose VARCHAR(100),
        home_frequency VARCHAR(50),
        hospital_frequency VARCHAR(50),
        status VARCHAR(20) NOT NULL DEFAULT 'flagged' CHECK (status IN ('flagged','pharmacist_reviewed','resolved','accepted')),
        reviewed_by_pharmacist VARCHAR(200),
        pharmacist_review_at TIMESTAMPTZ,
        pharmacist_notes TEXT,
        resolved_by_doctor VARCHAR(200),
        doctor_resolution_at TIMESTAMPTZ,
        resolution_action VARCHAR(30),
        resolution_notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_med_recon_admission ON medication_reconciliations(admission_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_med_recon_patient ON medication_reconciliations(patient_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_med_recon_status ON medication_reconciliations(status)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_med_recon_type ON medication_reconciliations(reconciliation_type)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_med_recon_org_branch ON medication_reconciliations(org_id, branch_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_home_meds_recon ON home_medications(reconciliation_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_home_meds_patient ON home_medications(patient_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_recon_disc_recon ON reconciliation_discrepancies(reconciliation_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_recon_disc_status ON reconciliation_discrepancies(status)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_recon_disc_type ON reconciliation_discrepancies(discrepancy_type)`);
    await db.execute(sql`ALTER TABLE ipd_admissions ADD COLUMN IF NOT EXISTS discharge_medications JSONB`);
    console.log("[MedRecon] Tables and indexes created/verified");
  } catch (err) {
    console.error("[MedRecon] Table creation error:", err);
  }
})();

router.get("/pharmacy/med-reconciliation/quality-metrics", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const totalAdmissions = await db.execute(sql`
      SELECT count(*) AS total FROM ipd_admissions WHERE status = 'admitted' OR discharge_date > NOW() - INTERVAL '30 days'
    `);

    const reconciledWithin24h = await db.execute(sql`
      SELECT count(DISTINCT mr.admission_id) AS count
      FROM medication_reconciliations mr
      JOIN ipd_admissions a ON a.id = mr.admission_id
      WHERE mr.reconciliation_type = 'admission'
        AND mr.created_at <= a.admission_date + INTERVAL '24 hours'
    `);

    const totalReconciliations = await db.execute(sql`
      SELECT count(*) AS total,
        count(*) FILTER (WHERE status = 'completed') AS completed,
        count(*) FILTER (WHERE status = 'pending') AS pending,
        count(*) FILTER (WHERE status = 'in_progress') AS in_progress
      FROM medication_reconciliations
      WHERE created_at > NOW() - INTERVAL '30 days'
    `);

    const discrepancyStats = await db.execute(sql`
      SELECT
        count(*) AS total_discrepancies,
        count(*) FILTER (WHERE status = 'resolved' OR status = 'accepted') AS resolved,
        count(*) FILTER (WHERE status = 'flagged') AS unresolved,
        ROUND(AVG(CASE WHEN reconciliation_id IS NOT NULL THEN 1 ELSE 0 END)::numeric, 2) AS avg_per_recon
      FROM reconciliation_discrepancies
      WHERE created_at > NOW() - INTERVAL '30 days'
    `);

    const avgDiscrepanciesPerAdmission = await db.execute(sql`
      SELECT ROUND(AVG(disc_count)::numeric, 1) AS avg_discrepancies
      FROM (
        SELECT mr.id, count(rd.id) AS disc_count
        FROM medication_reconciliations mr
        LEFT JOIN reconciliation_discrepancies rd ON rd.reconciliation_id = mr.id
        WHERE mr.created_at > NOW() - INTERVAL '30 days'
        GROUP BY mr.id
      ) sub
    `);

    const resolvedBeforeDischarge = await db.execute(sql`
      SELECT count(DISTINCT mr.id) AS count
      FROM medication_reconciliations mr
      JOIN ipd_admissions a ON a.id = mr.admission_id
      WHERE a.status = 'discharged'
        AND a.discharge_date > NOW() - INTERVAL '30 days'
        AND NOT EXISTS (
          SELECT 1 FROM reconciliation_discrepancies rd
          WHERE rd.reconciliation_id = mr.id AND rd.status = 'flagged'
        )
    `);

    const totalDischarged = await db.execute(sql`
      SELECT count(*) AS count FROM ipd_admissions WHERE status = 'discharged' AND discharge_date > NOW() - INTERVAL '30 days'
    `);

    const pharmacistProductivity = await db.execute(sql`
      SELECT pharmacist_name, count(*) AS reconciliations_done,
        count(*) FILTER (WHERE status = 'completed') AS completed
      FROM medication_reconciliations
      WHERE pharmacist_name IS NOT NULL AND created_at > NOW() - INTERVAL '30 days'
      GROUP BY pharmacist_name
      ORDER BY reconciliations_done DESC
    `);

    const total = parseInt((totalAdmissions.rows[0] as any)?.total || "0");
    const reconIn24h = parseInt((reconciledWithin24h.rows[0] as any)?.count || "0");
    const reconStats = totalReconciliations.rows[0] as any;
    const discStats = discrepancyStats.rows[0] as any;
    const avgDisc = (avgDiscrepanciesPerAdmission.rows[0] as any)?.avg_discrepancies || 0;
    const resolvedBD = parseInt((resolvedBeforeDischarge.rows[0] as any)?.count || "0");
    const totalDisch = parseInt((totalDischarged.rows[0] as any)?.count || "0");

    res.json({
      admissionsReconciledWithin24hPercent: total > 0 ? Math.round((reconIn24h / total) * 100) : 0,
      totalAdmissions: total,
      reconciledWithin24h: reconIn24h,
      totalReconciliations: parseInt(reconStats?.total || "0"),
      completedReconciliations: parseInt(reconStats?.completed || "0"),
      pendingReconciliations: parseInt(reconStats?.pending || "0"),
      inProgressReconciliations: parseInt(reconStats?.in_progress || "0"),
      totalDiscrepancies: parseInt(discStats?.total_discrepancies || "0"),
      resolvedDiscrepancies: parseInt(discStats?.resolved || "0"),
      unresolvedDiscrepancies: parseInt(discStats?.unresolved || "0"),
      avgDiscrepanciesPerAdmission: parseFloat(avgDisc) || 0,
      resolvedBeforeDischargePercent: totalDisch > 0 ? Math.round((resolvedBD / totalDisch) * 100) : 0,
      pharmacistProductivity: pharmacistProductivity.rows,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/med-reconciliation/admission-status/:admissionId", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const admissionId = paramId(req.params.admissionId);
  if (!admissionId) return res.status(400).json({ error: "Invalid ID" });
  try {
    const result = await db.execute(sql`
      SELECT mr.id, mr.reconciliation_type, mr.status, mr.created_at,
        (SELECT count(*) FROM reconciliation_discrepancies rd WHERE rd.reconciliation_id = mr.id AND rd.status = 'flagged') AS unresolved_discrepancies
      FROM medication_reconciliations mr
      WHERE mr.admission_id = ${admissionId}
      ORDER BY mr.created_at DESC
    `);
    const reconciliations = result.rows;
    const hasAdmission = reconciliations.some((r: any) => r.reconciliation_type === "admission");
    const allCompleted = reconciliations.length > 0 && reconciliations.every((r: any) => r.status === "completed");
    const anyPending = reconciliations.some((r: any) => r.status === "pending" || r.status === "in_progress");
    const totalUnresolved = reconciliations.reduce((sum: number, r: any) => sum + parseInt(r.unresolved_discrepancies || "0"), 0);

    let overallStatus = "not_started";
    if (allCompleted) overallStatus = "completed";
    else if (anyPending) overallStatus = "in_progress";
    else if (hasAdmission) overallStatus = "partial";

    return res.json({
      overallStatus,
      hasAdmissionReconciliation: hasAdmission,
      totalReconciliations: reconciliations.length,
      unresolvedDiscrepancies: totalUnresolved,
      reconciliations,
    });
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/med-reconciliation/trigger-transfer", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    admissionId: z.number(),
    patientId: z.number(),
    fromWardId: z.number(),
    toWardId: z.number(),
    pharmacistName: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;

    const sendingOrders = await db.execute(sql`
      SELECT * FROM udd_medication_orders
      WHERE admission_id = ${d.admissionId} AND status = 'active'
      ORDER BY drug_name
    `);

    const reconResult = await db.execute(sql`
      INSERT INTO medication_reconciliations (admission_id, patient_id, reconciliation_type, from_ward_id, to_ward_id, pharmacist_name, status, notes)
      VALUES (${d.admissionId}, ${d.patientId}, 'transfer', ${d.fromWardId}, ${d.toWardId},
        ${d.pharmacistName || null}, 'pending',
        ${'Auto-generated on ward transfer from ward ' + d.fromWardId + ' to ward ' + d.toWardId})
      RETURNING *
    `);
    const recon = reconResult.rows[0] as any;

    const sendingMeds = sendingOrders.rows as any[];
    const transferDiscrepancies: any[] = [];

    for (const med of sendingMeds) {
      transferDiscrepancies.push({
        reconciliationId: recon.id,
        hospitalOrderId: med.id,
        discrepancyType: "new_drug",
        severity: "yellow",
        description: `Transfer review required: "${med.drug_name}" (${med.dose} ${med.frequency}) - verify continuation in receiving ward`,
        drugName: med.drug_name,
        hospitalDose: med.dose,
        hospitalFrequency: med.frequency,
      });
    }

    for (const disc of transferDiscrepancies) {
      await db.execute(sql`
        INSERT INTO reconciliation_discrepancies (reconciliation_id, hospital_order_id,
          discrepancy_type, severity, description, drug_name, hospital_dose, hospital_frequency)
        VALUES (${disc.reconciliationId}, ${disc.hospitalOrderId || null},
          ${disc.discrepancyType}, ${disc.severity}, ${disc.description}, ${disc.drugName || null},
          ${disc.hospitalDose || null}, ${disc.hospitalFrequency || null})
      `);
    }

    return res.status(201).json({
      reconciliation: recon,
      sendingWardMedications: sendingMeds.length,
      discrepanciesGenerated: transferDiscrepancies.length,
    });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/med-reconciliation", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { status, type, admissionId, patientId } = req.query;
    const st = status ? (status as string) : null;
    const tp = type ? (type as string) : null;
    const aId = validIntParam(admissionId);
    const pId = validIntParam(patientId);
    const scope = resolveRequestBranchScope(req);
    const bc = branchScopeRawClause(scope, "p.registration_branch_id");
    const result = await db.execute(sql`
      SELECT mr.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
        a.status AS admission_status, a.admission_date,
        b.bed_number, w.name AS ward_name,
        (SELECT count(*) FROM home_medications hm WHERE hm.reconciliation_id = mr.id) AS home_med_count,
        (SELECT count(*) FROM reconciliation_discrepancies rd WHERE rd.reconciliation_id = mr.id) AS discrepancy_count,
        (SELECT count(*) FROM reconciliation_discrepancies rd WHERE rd.reconciliation_id = mr.id AND rd.status = 'flagged') AS unresolved_count
      FROM medication_reconciliations mr
      JOIN patients p ON p.id = mr.patient_id
      JOIN ipd_admissions a ON a.id = mr.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      LEFT JOIN wards w ON w.id = b.ward_id
      WHERE (p.registration_branch_id IS NULL OR ${sql.raw(bc)})
        AND (${st}::text IS NULL OR mr.status = ${st})
        AND (${tp}::text IS NULL OR mr.reconciliation_type = ${tp})
        AND (${aId}::int IS NULL OR mr.admission_id = ${aId})
        AND (${pId}::int IS NULL OR mr.patient_id = ${pId})
      ORDER BY mr.created_at DESC
    `);
    res.json(result.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/med-reconciliation/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const result = await db.execute(sql`
      SELECT mr.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
        a.status AS admission_status, a.admission_date,
        b.bed_number, w.name AS ward_name
      FROM medication_reconciliations mr
      JOIN patients p ON p.id = mr.patient_id
      JOIN ipd_admissions a ON a.id = mr.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      LEFT JOIN wards w ON w.id = b.ward_id
      WHERE mr.id = ${id}
    `);
    if (result.rows.length === 0) return res.status(404).json({ error: "Not found" });

    const homeMeds = await db.execute(sql`SELECT * FROM home_medications WHERE reconciliation_id = ${id} ORDER BY drug_name`);
    const discrepancies = await db.execute(sql`SELECT * FROM reconciliation_discrepancies WHERE reconciliation_id = ${id} ORDER BY severity DESC, created_at`);

    const recon = result.rows[0] as any;
    const hospitalOrders = await db.execute(sql`
      SELECT * FROM udd_medication_orders WHERE admission_id = ${recon.admission_id} AND status = 'active' ORDER BY drug_name
    `);

    return res.json({
      ...recon,
      homeMedications: homeMeds.rows,
      discrepancies: discrepancies.rows,
      hospitalOrders: hospitalOrders.rows,
    });
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/med-reconciliation", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    admissionId: z.number(),
    patientId: z.number(),
    reconciliationType: z.enum(["admission", "transfer", "discharge"]).optional(),
    pharmacistName: z.string().optional(),
    fromWardId: z.number().optional(),
    toWardId: z.number().optional(),
    orgId: z.number().optional(),
    branchId: z.number().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    if (!(await patientInScope(req, res, d.patientId))) return;
    const scope = resolveRequestBranchScope(req);
    if (d.branchId && !isBranchAllowed(scope, d.branchId)) return res.status(403).json({ error: "Branch not allowed" });
    const result = await db.execute(sql`
      INSERT INTO medication_reconciliations (admission_id, patient_id, reconciliation_type, pharmacist_name, from_ward_id, to_ward_id, org_id, branch_id, notes)
      VALUES (${d.admissionId}, ${d.patientId}, ${d.reconciliationType || 'admission'}, ${d.pharmacistName || null},
        ${d.fromWardId || null}, ${d.toWardId || null}, ${d.orgId || null}, ${d.branchId || null}, ${d.notes || null})
      RETURNING *
    `);
    return res.status(201).json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/med-reconciliation/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const body = z.object({
    status: z.enum(["pending", "in_progress", "pharmacist_reviewed", "doctor_signed_off", "completed"]).optional(),
    pharmacistName: z.string().optional(),
    doctorName: z.string().optional(),
    notes: z.string().optional(),
    dischargeCounsellingDone: z.boolean().optional(),
    dischargeCounsellingNotes: z.string().optional(),
    language: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;

    if (d.status === "completed" || d.status === "doctor_signed_off") {
      const unresolvedCheck = await db.execute(sql`
        SELECT count(*) AS cnt FROM reconciliation_discrepancies
        WHERE reconciliation_id = ${id} AND status = 'flagged'
      `);
      const unresolvedCount = parseInt((unresolvedCheck.rows[0] as any)?.cnt || "0");
      if (unresolvedCount > 0) {
        return res.status(400).json({
          error: `Cannot ${d.status === "completed" ? "complete" : "sign off"}: ${unresolvedCount} unresolved discrepancies remain. All discrepancies must have documented resolution before ${d.status === "completed" ? "completion" : "doctor sign-off"}.`
        });
      }
    }

    const sets: any[] = [sql`updated_at = NOW()`];
    if (d.status) sets.push(sql`status = ${d.status}`);
    if (d.pharmacistName) {
      sets.push(sql`pharmacist_name = ${d.pharmacistName}`);
      sets.push(sql`pharmacist_reviewed_at = NOW()`);
    }
    if (d.doctorName) {
      sets.push(sql`doctor_name = ${d.doctorName}`);
      sets.push(sql`doctor_sign_off_at = NOW()`);
      sets.push(sql`doctor_approved_at = NOW()`);
    }
    if (d.notes !== undefined) sets.push(sql`notes = ${d.notes}`);
    if (d.dischargeCounsellingDone !== undefined) sets.push(sql`discharge_counselling_done = ${d.dischargeCounsellingDone}`);
    if (d.dischargeCounsellingNotes !== undefined) sets.push(sql`discharge_counselling_notes = ${d.dischargeCounsellingNotes}`);
    if (d.language) sets.push(sql`language = ${d.language}`);
    if (d.status === "completed") sets.push(sql`completed_at = NOW()`);
    const result = await db.execute(sql`UPDATE medication_reconciliations SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    if (result.rows.length === 0) return res.status(404).json({ error: "Not found" });
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/med-reconciliation/:id/home-medications", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const reconId = paramId(req.params.id);
  if (!reconId) return res.status(400).json({ error: "Invalid ID" });
  const body = z.object({
    patientId: z.number(),
    drugName: z.string().min(1),
    genericName: z.string().optional(),
    strength: z.string().optional(),
    dosageForm: z.string().optional(),
    dose: z.string().min(1),
    route: z.string().optional(),
    frequency: z.string().min(1),
    indication: z.string().optional(),
    prescribedBy: z.string().optional(),
    durationOfUse: z.string().optional(),
    lastTaken: z.string().optional(),
    adherence: z.enum(["good", "moderate", "poor", "unknown"]).optional(),
    source: z.enum(["patient_interview", "caregiver", "pharmacy_records", "prescription_bottle", "medication_list", "referral_letter", "other"]).optional(),
    sourceReliability: z.enum(["high", "moderate", "low"]).optional(),
    isOtc: z.boolean().optional(),
    isHerbalSupplement: z.boolean().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO home_medications (reconciliation_id, patient_id, drug_name, generic_name, strength, dosage_form,
        dose, route, frequency, indication, prescribed_by, duration_of_use, last_taken, adherence,
        source, source_reliability, is_otc, is_herbal_supplement, notes)
      VALUES (${reconId}, ${d.patientId}, ${d.drugName}, ${d.genericName || null}, ${d.strength || null},
        ${d.dosageForm || null}, ${d.dose}, ${d.route || 'oral'}, ${d.frequency}, ${d.indication || null},
        ${d.prescribedBy || null}, ${d.durationOfUse || null}, ${d.lastTaken || null}, ${d.adherence || 'unknown'},
        ${d.source || 'patient_interview'}, ${d.sourceReliability || 'moderate'}, ${d.isOtc || false},
        ${d.isHerbalSupplement || false}, ${d.notes || null})
      RETURNING *
    `);
    return res.status(201).json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.delete("/pharmacy/med-reconciliation/home-medications/:id", requireAuth, requireRbac("pharmacy",null,null,"void"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    await db.execute(sql`DELETE FROM reconciliation_discrepancies WHERE home_medication_id = ${id}`);
    await db.execute(sql`DELETE FROM home_medications WHERE id = ${id}`);
    return res.json({ success: true });
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/med-reconciliation/:id/detect-discrepancies", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const reconId = paramId(req.params.id);
  if (!reconId) return res.status(400).json({ error: "Invalid ID" });
  try {
    const recon = await db.execute(sql`SELECT * FROM medication_reconciliations WHERE id = ${reconId}`);
    if (recon.rows.length === 0) return res.status(404).json({ error: "Not found" });
    const r = recon.rows[0] as any;

    const homeMeds = await db.execute(sql`SELECT * FROM home_medications WHERE reconciliation_id = ${reconId}`);
    const hospitalOrders = await db.execute(sql`
      SELECT * FROM udd_medication_orders WHERE admission_id = ${r.admission_id} AND status = 'active'
    `);

    await db.execute(sql`DELETE FROM reconciliation_discrepancies WHERE reconciliation_id = ${reconId}`);

    const discrepancies: any[] = [];
    const home = homeMeds.rows as any[];
    const hospital = hospitalOrders.rows as any[];

    const normalizeGeneric = (name: string) => (name || "").toLowerCase().trim().split(/\s+/)[0];

    for (const hm of home) {
      const hmGeneric = normalizeGeneric(hm.generic_name || hm.drug_name);
      const matches = hospital.filter(ho =>
        normalizeGeneric(ho.generic_name || ho.drug_name) === hmGeneric ||
        (ho.drug_name || "").toLowerCase().includes(hmGeneric) ||
        (hm.drug_name || "").toLowerCase().includes(normalizeGeneric(ho.generic_name || ho.drug_name))
      );

      if (matches.length === 0) {
        discrepancies.push({
          reconciliationId: reconId,
          homeMedicationId: hm.id,
          hospitalOrderId: null,
          discrepancyType: "omission",
          severity: "red",
          description: `Home medication "${hm.drug_name}" (${hm.dose} ${hm.frequency}) not found in hospital orders`,
          drugName: hm.drug_name,
          homeDose: hm.dose,
          homeFrequency: hm.frequency,
        });
      } else {
        for (const match of matches) {
          if (hm.dose && match.dose && hm.dose.toLowerCase() !== match.dose.toLowerCase()) {
            discrepancies.push({
              reconciliationId: reconId,
              homeMedicationId: hm.id,
              hospitalOrderId: match.id,
              discrepancyType: "dose_change",
              severity: "orange",
              description: `Dose change for "${hm.drug_name}": home ${hm.dose} vs hospital ${match.dose}`,
              drugName: hm.drug_name,
              homeDose: hm.dose,
              hospitalDose: match.dose,
              homeFrequency: hm.frequency,
              hospitalFrequency: match.frequency,
            });
          }
          if (hm.frequency && match.frequency && hm.frequency.toLowerCase() !== match.frequency.toLowerCase()) {
            discrepancies.push({
              reconciliationId: reconId,
              homeMedicationId: hm.id,
              hospitalOrderId: match.id,
              discrepancyType: "frequency_change",
              severity: "yellow",
              description: `Frequency change for "${hm.drug_name}": home ${hm.frequency} vs hospital ${match.frequency}`,
              drugName: hm.drug_name,
              homeDose: hm.dose,
              hospitalDose: match.dose,
              homeFrequency: hm.frequency,
              hospitalFrequency: match.frequency,
            });
          }
        }

        if (matches.length > 1) {
          discrepancies.push({
            reconciliationId: reconId,
            homeMedicationId: hm.id,
            hospitalOrderId: matches[0].id,
            discrepancyType: "duplication",
            severity: "orange",
            description: `Possible duplication: "${hm.drug_name}" matches ${matches.length} hospital orders`,
            drugName: hm.drug_name,
            homeDose: hm.dose,
            hospitalDose: matches[0].dose,
          });
        }
      }
    }

    const therapeuticClasses: Record<string, string[]> = {
      "ace_inhibitor": ["enalapril", "lisinopril", "ramipril", "captopril", "perindopril", "fosinopril", "benazepril", "quinapril"],
      "arb": ["losartan", "valsartan", "telmisartan", "olmesartan", "irbesartan", "candesartan", "azilsartan"],
      "statin": ["atorvastatin", "rosuvastatin", "simvastatin", "pravastatin", "fluvastatin", "lovastatin", "pitavastatin"],
      "ppi": ["omeprazole", "pantoprazole", "esomeprazole", "rabeprazole", "lansoprazole", "dexlansoprazole"],
      "ssri": ["fluoxetine", "sertraline", "paroxetine", "citalopram", "escitalopram", "fluvoxamine"],
      "beta_blocker": ["metoprolol", "atenolol", "propranolol", "bisoprolol", "carvedilol", "nebivolol", "labetalol"],
      "ccb": ["amlodipine", "nifedipine", "diltiazem", "verapamil", "felodipine", "nicardipine"],
      "thiazide": ["hydrochlorothiazide", "chlorthalidone", "indapamide", "metolazone"],
      "nsaid": ["ibuprofen", "naproxen", "diclofenac", "meloxicam", "celecoxib", "piroxicam", "indomethacin", "ketorolac"],
      "opioid": ["morphine", "codeine", "tramadol", "fentanyl", "oxycodone", "hydrocodone", "hydromorphone", "buprenorphine"],
      "benzodiazepine": ["diazepam", "lorazepam", "alprazolam", "clonazepam", "midazolam", "oxazepam"],
      "sulfonylurea": ["glimepiride", "gliclazide", "glipizide", "glyburide", "glibenclamide"],
    };

    const getTherapeuticClass = (drugName: string): string | null => {
      const lower = drugName.toLowerCase().trim();
      for (const [cls, drugs] of Object.entries(therapeuticClasses)) {
        if (drugs.some(d => lower.includes(d))) return cls;
      }
      return null;
    };

    for (const ho of hospital) {
      const hoGeneric = normalizeGeneric(ho.generic_name || ho.drug_name);
      const matchesHome = home.some(hm =>
        normalizeGeneric(hm.generic_name || hm.drug_name) === hoGeneric ||
        (hm.drug_name || "").toLowerCase().includes(hoGeneric) ||
        (ho.drug_name || "").toLowerCase().includes(normalizeGeneric(hm.generic_name || hm.drug_name))
      );
      if (!matchesHome) {
        const hoClass = getTherapeuticClass(ho.generic_name || ho.drug_name);
        const therapeuticMatch = hoClass ? home.find(hm => getTherapeuticClass(hm.generic_name || hm.drug_name) === hoClass) : null;

        if (therapeuticMatch) {
          discrepancies.push({
            reconciliationId: reconId,
            homeMedicationId: therapeuticMatch.id,
            hospitalOrderId: ho.id,
            discrepancyType: "therapeutic_substitution",
            severity: "orange",
            description: `Therapeutic substitution: home "${therapeuticMatch.drug_name}" replaced with hospital "${ho.drug_name}" (same class: ${hoClass?.replace(/_/g, ' ')})`,
            drugName: `${therapeuticMatch.drug_name} → ${ho.drug_name}`,
            homeDose: therapeuticMatch.dose,
            hospitalDose: ho.dose,
            homeFrequency: therapeuticMatch.frequency,
            hospitalFrequency: ho.frequency,
          });
        } else {
          const hasIndication = ho.indication || ho.notes;
          discrepancies.push({
            reconciliationId: reconId,
            hospitalOrderId: ho.id,
            discrepancyType: "new_drug",
            severity: hasIndication ? "yellow" : "orange",
            description: hasIndication
              ? `New hospital medication "${ho.drug_name}" (${ho.dose} ${ho.frequency}) not in home medication list`
              : `New hospital medication "${ho.drug_name}" (${ho.dose} ${ho.frequency}) with no documented indication - requires clinical review`,
            drugName: ho.drug_name,
            hospitalDose: ho.dose,
            hospitalFrequency: ho.frequency,
          });
        }
      }
    }

    const interactionChecks: { drugA: string; drugB: string }[] = [];
    const allDrugs = [...home.map(h => h.generic_name || h.drug_name), ...hospital.map(h => h.generic_name || h.drug_name)];
    const uniqueDrugs = [...new Set(allDrugs.map(d => (d || "").toLowerCase().trim()))].filter(Boolean);
    for (let i = 0; i < uniqueDrugs.length; i++) {
      for (let j = i + 1; j < uniqueDrugs.length; j++) {
        interactionChecks.push({ drugA: uniqueDrugs[i], drugB: uniqueDrugs[j] });
      }
    }

    for (const pair of interactionChecks) {
      const interactions = await db.execute(sql`
        SELECT * FROM drug_interactions
        WHERE (drug_a_generic ILIKE ${'%' + pair.drugA + '%'} AND drug_b_generic ILIKE ${'%' + pair.drugB + '%'})
           OR (drug_a_generic ILIKE ${'%' + pair.drugB + '%'} AND drug_b_generic ILIKE ${'%' + pair.drugA + '%'})
        LIMIT 1
      `);
      if (interactions.rows.length > 0) {
        const interaction = interactions.rows[0] as any;
        discrepancies.push({
          reconciliationId: reconId,
          discrepancyType: "interaction",
          severity: interaction.severity === "severe" || interaction.severity === "contraindicated" ? "red" : "orange",
          description: `Drug interaction: ${pair.drugA} + ${pair.drugB} - ${interaction.interaction_description || interaction.severity}`,
          drugName: `${pair.drugA} / ${pair.drugB}`,
        });
      }
    }

    for (const disc of discrepancies) {
      await db.execute(sql`
        INSERT INTO reconciliation_discrepancies (reconciliation_id, home_medication_id, hospital_order_id,
          discrepancy_type, severity, description, drug_name, home_dose, hospital_dose, home_frequency, hospital_frequency)
        VALUES (${disc.reconciliationId}, ${disc.homeMedicationId || null}, ${disc.hospitalOrderId || null},
          ${disc.discrepancyType}, ${disc.severity}, ${disc.description}, ${disc.drugName || null},
          ${disc.homeDose || null}, ${disc.hospitalDose || null}, ${disc.homeFrequency || null}, ${disc.hospitalFrequency || null})
      `);
    }

    await db.execute(sql`UPDATE medication_reconciliations SET status = 'in_progress', updated_at = NOW() WHERE id = ${reconId} AND status = 'pending'`);

    return res.json({ detected: discrepancies.length, discrepancies });
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/med-reconciliation/discrepancies/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const body = z.object({
    status: z.enum(["flagged", "pharmacist_reviewed", "resolved", "accepted"]).optional(),
    reviewedByPharmacist: z.string().optional(),
    pharmacistNotes: z.string().optional(),
    resolvedByDoctor: z.string().optional(),
    resolutionAction: z.enum(["continue_home", "continue_hospital", "modify", "discontinue", "add_new", "no_action"]).optional(),
    resolutionNotes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const sets: any[] = [sql`updated_at = NOW()`];
    if (d.status) sets.push(sql`status = ${d.status}`);
    if (d.reviewedByPharmacist) {
      sets.push(sql`reviewed_by_pharmacist = ${d.reviewedByPharmacist}`);
      sets.push(sql`pharmacist_review_at = NOW()`);
    }
    if (d.pharmacistNotes !== undefined) sets.push(sql`pharmacist_notes = ${d.pharmacistNotes}`);
    if (d.resolvedByDoctor) {
      sets.push(sql`resolved_by_doctor = ${d.resolvedByDoctor}`);
      sets.push(sql`doctor_resolution_at = NOW()`);
    }
    if (d.resolutionAction) sets.push(sql`resolution_action = ${d.resolutionAction}`);
    if (d.resolutionNotes !== undefined) sets.push(sql`resolution_notes = ${d.resolutionNotes}`);
    const result = await db.execute(sql`UPDATE reconciliation_discrepancies SET ${sql.join(sets, sql`, `)} WHERE id = ${id} RETURNING *`);
    if (result.rows.length === 0) return res.status(404).json({ error: "Not found" });
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/med-reconciliation/:id/generate-discharge-list", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const reconId = paramId(req.params.id);
  if (!reconId) return res.status(400).json({ error: "Invalid ID" });
  try {
    const recon = await db.execute(sql`SELECT * FROM medication_reconciliations WHERE id = ${reconId}`);
    if (recon.rows.length === 0) return res.status(404).json({ error: "Not found" });
    const r = recon.rows[0] as any;

    const homeMeds = await db.execute(sql`SELECT * FROM home_medications WHERE reconciliation_id = ${reconId}`);
    const hospitalOrders = await db.execute(sql`
      SELECT * FROM udd_medication_orders WHERE admission_id = ${r.admission_id} ORDER BY drug_name
    `);

    const normalizeGeneric = (name: string) => (name || "").toLowerCase().trim().split(/\s+/)[0];

    const dischargeMeds: any[] = [];
    const home = homeMeds.rows as any[];
    const hospital = hospitalOrders.rows as any[];

    const matchedHospitalIds = new Set<number>();

    for (const ho of hospital) {
      if (ho.status === "discontinued") {
        dischargeMeds.push({ ...ho, action: "stop", source: "hospital" });
        continue;
      }
      const hoGeneric = normalizeGeneric(ho.generic_name || ho.drug_name);
      const homeMatch = home.find(hm =>
        normalizeGeneric(hm.generic_name || hm.drug_name) === hoGeneric
      );

      if (homeMatch) {
        matchedHospitalIds.add(ho.id);
        const doseChanged = homeMatch.dose?.toLowerCase() !== ho.dose?.toLowerCase();
        dischargeMeds.push({
          drugName: ho.drug_name,
          genericName: ho.generic_name,
          dose: ho.dose,
          route: ho.route,
          frequency: ho.frequency,
          instructions: ho.instructions,
          action: doseChanged ? "modified" : "continue",
          previousDose: doseChanged ? homeMatch.dose : null,
          source: "hospital",
          strength: ho.strength,
          dosageForm: ho.dosage_form,
        });
      } else if (ho.status === "active") {
        dischargeMeds.push({
          drugName: ho.drug_name,
          genericName: ho.generic_name,
          dose: ho.dose,
          route: ho.route,
          frequency: ho.frequency,
          instructions: ho.instructions,
          action: "new",
          source: "hospital",
          strength: ho.strength,
          dosageForm: ho.dosage_form,
        });
      }
    }

    for (const hm of home) {
      const hmGeneric = normalizeGeneric(hm.generic_name || hm.drug_name);
      const hospitalMatch = hospital.find(ho =>
        normalizeGeneric(ho.generic_name || ho.drug_name) === hmGeneric && ho.status !== "discontinued"
      );
      if (!hospitalMatch) {
        dischargeMeds.push({
          drugName: hm.drug_name,
          genericName: hm.generic_name,
          dose: hm.dose,
          route: hm.route,
          frequency: hm.frequency,
          action: "continue",
          source: "home",
          strength: hm.strength,
          dosageForm: hm.dosage_form,
        });
      }
    }

    await db.execute(sql`
      UPDATE medication_reconciliations SET discharge_med_list = ${JSON.stringify(dischargeMeds)}::jsonb, updated_at = NOW()
      WHERE id = ${reconId}
    `);

    return res.json({ dischargeMeds });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/med-reconciliation/:id/discharge-card", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const reconId = paramId(req.params.id);
  if (!reconId) return res.status(400).json({ error: "Invalid ID" });
  const lang = (req.query.lang as string) || "en";
  try {
    const recon = await db.execute(sql`
      SELECT mr.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn, p.phone,
        p.date_of_birth, p.gender, a.admission_date, a.discharge_date,
        d.first_name || ' ' || d.last_name AS attending_doctor
      FROM medication_reconciliations mr
      JOIN patients p ON p.id = mr.patient_id
      JOIN ipd_admissions a ON a.id = mr.admission_id
      LEFT JOIN doctors d ON d.id = a.doctor_id
      WHERE mr.id = ${reconId}
    `);
    if (recon.rows.length === 0) return res.status(404).json({ error: "Not found" });
    const r = recon.rows[0] as any;

    const LABELS: Record<string, Record<string, string>> = {
      en: { title: "Discharge Medication Card", patient: "Patient", mrn: "MRN", doctor: "Doctor", admitted: "Admitted", discharged: "Discharged", medication: "Medication", dose: "Dose", morning: "Morning", afternoon: "Afternoon", evening: "Evening", night: "Night", instructions: "Special Instructions", continue: "Continue", stop: "Stop", new: "New", modified: "Modified" },
      te: { title: "డిశ్చార్జ్ మందుల కార్డు", patient: "రోగి", mrn: "MRN", doctor: "వైద్యుడు", admitted: "చేరిక", discharged: "డిశ్చార్జ్", medication: "మందు", dose: "మోతాదు", morning: "ఉదయం", afternoon: "మధ్యాహ్నం", evening: "సాయంత్రం", night: "రాత్రి", instructions: "ప్రత్యేక సూచనలు", continue: "కొనసాగించు", stop: "ఆపు", new: "కొత్త", modified: "మార్పు" },
      hi: { title: "डिस्चार्ज दवा कार्ड", patient: "मरीज़", mrn: "MRN", doctor: "डॉक्टर", admitted: "भर्ती", discharged: "डिस्चार्ज", medication: "दवा", dose: "खुराक", morning: "सुबह", afternoon: "दोपहर", evening: "शाम", night: "रात", instructions: "विशेष निर्देश", continue: "जारी रखें", stop: "बंद करें", new: "नई", modified: "संशोधित" },
    };

    const labels = LABELS[lang] || LABELS.en;
    const meds = (r.discharge_med_list || []) as any[];

    const FREQ_SCHEDULE: Record<string, { morning: boolean; afternoon: boolean; evening: boolean; night: boolean }> = {
      OD: { morning: true, afternoon: false, evening: false, night: false },
      BD: { morning: true, afternoon: false, evening: true, night: false },
      TDS: { morning: true, afternoon: true, evening: true, night: false },
      QDS: { morning: true, afternoon: true, evening: true, night: true },
      QID: { morning: true, afternoon: true, evening: true, night: true },
      HS: { morning: false, afternoon: false, evening: false, night: true },
    };

    const doseSchedule = meds.filter(m => m.action !== "stop").map(m => {
      const sched = FREQ_SCHEDULE[(m.frequency || "").toUpperCase()] || { morning: true, afternoon: false, evening: false, night: false };
      return {
        drugName: m.drugName,
        dose: m.dose,
        action: m.action,
        morning: sched.morning ? m.dose : null,
        afternoon: sched.afternoon ? m.dose : null,
        evening: sched.evening ? m.dose : null,
        night: sched.night ? m.dose : null,
        instructions: m.instructions,
      };
    });

    return res.json({
      labels,
      patient: {
        name: r.patient_name,
        mrn: r.mrn,
        phone: r.phone,
        dateOfBirth: r.date_of_birth,
        gender: r.gender,
      },
      admissionDate: r.admission_date,
      dischargeDate: r.discharge_date,
      attendingDoctor: r.attending_doctor,
      medications: meds,
      doseSchedule,
      language: lang,
    });
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/med-reconciliation/:id/push-to-discharge-summary", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const reconId = paramId(req.params.id);
  if (!reconId) return res.status(400).json({ error: "Invalid ID" });
  try {
    const recon = await db.execute(sql`SELECT * FROM medication_reconciliations WHERE id = ${reconId}`);
    if (recon.rows.length === 0) return res.status(404).json({ error: "Not found" });
    const r = recon.rows[0] as any;
    const dischargeMeds = r.discharge_med_list || [];

    const unresolvedCheck = await db.execute(sql`
      SELECT count(*) AS cnt FROM reconciliation_discrepancies
      WHERE reconciliation_id = ${reconId} AND status = 'flagged'
    `);
    const unresolvedCount = parseInt((unresolvedCheck.rows[0] as any)?.cnt || "0");
    if (unresolvedCount > 0) {
      return res.status(400).json({
        error: `Cannot push to discharge summary: ${unresolvedCount} unresolved discrepancies remain.`
      });
    }

    const structuredMeds = (dischargeMeds as any[]).map(m => ({
      drugName: m.drugName,
      genericName: m.genericName || null,
      dose: m.dose,
      route: m.route || "oral",
      frequency: m.frequency,
      instructions: m.instructions || null,
      action: m.action,
      strength: m.strength || null,
      dosageForm: m.dosageForm || null,
    }));

    await db.execute(sql`
      UPDATE ipd_admissions
      SET discharge_medications = ${JSON.stringify(structuredMeds)}::jsonb,
          updated_at = NOW()
      WHERE id = ${r.admission_id}
    `);

    return res.json({ success: true, medicationCount: structuredMeds.length });
  } catch (err) { return dbError(res, err); }
});

export default router;
