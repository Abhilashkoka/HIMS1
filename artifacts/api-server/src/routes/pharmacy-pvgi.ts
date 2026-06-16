import { paramId } from "../lib/query";
// SCOPE: org-wide — PvGI (PharmacoVigilance) ADR reports are submitted to the
// national programme; tables have no branch_id. Patient-linked rows inherit
// scope via patient_id FK where applicable.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const router = Router();
router.use("/pharmacy/pvgi", requireAuth, requirePharmacyAccess("pvgi"));

function dbError(res: Response, e: unknown) {
  console.error(e);
  res.status(500).json({ error: "Database error" });
}
function validId(v: string) { const n = parseInt(v, 10); return n > 0 ? n : null; }

// ═══════════════════════════════════════════════════════════════
//  DRUG QUALITY COMPLAINTS
// ═══════════════════════════════════════════════════════════════

router.get("/pharmacy/pvgi/complaints", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const { status } = req.query;
  try {
    let q = sql`SELECT * FROM drug_quality_complaints`;
    if (status && status !== 'all') q = sql`SELECT * FROM drug_quality_complaints WHERE status = ${status}`;
    q = sql`${q} ORDER BY created_at DESC LIMIT 200`;
    const r = await db.execute(q);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/pvgi/complaints/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`SELECT * FROM drug_quality_complaints WHERE id = ${id}`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/pvgi/complaints", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const {
    drug_master_id, drug_name, batch_no, manufacturer,
    complaint_type, description, quantity_affected,
    complaint_source, reported_by, action_taken
  } = req.body;
  if (!complaint_type || !description || !reported_by) {
    return res.status(400).json({ error: "complaint_type, description, reported_by required" });
  }
  const validTypes = ['substandard','spurious','falsely_labelled','falsified','counterfeit','packaging_defect','other'];
  if (!validTypes.includes(complaint_type)) return res.status(400).json({ error: "Invalid complaint_type" });
  const validSources = ['patient','staff','internal_inspection','regulatory_alert'];
  if (complaint_source && !validSources.includes(complaint_source)) return res.status(400).json({ error: "Invalid complaint_source" });
  try {
    const seqR = await db.execute(sql`SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM drug_quality_complaints`);
    const nextId = (seqR.rows[0] as any).next_id;
    const complaint_number = `DQC-${new Date().getFullYear()}-${String(nextId).padStart(5, '0')}`;

    const r = await db.execute(sql`
      INSERT INTO drug_quality_complaints (complaint_number, drug_master_id, drug_name, batch_no, manufacturer,
        complaint_type, description, quantity_affected, complaint_source, reported_by, action_taken)
      VALUES (${complaint_number}, ${drug_master_id || null}, ${drug_name || null}, ${batch_no || null},
        ${manufacturer || null}, ${complaint_type}, ${description}, ${quantity_affected || null},
        ${complaint_source || 'internal_inspection'}, ${reported_by}, ${action_taken || 'quarantine'})
      RETURNING *
    `);
    return res.status(201).json({ message: "Drug quality complaint registered", complaint: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/pvgi/complaints/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const {
    action_taken, reported_to_manufacturer, manufacturer_reference,
    manufacturer_response, manufacturer_response_date,
    reported_to_sdc, sdc_reference, reported_to_cdsco, cdsco_reference,
    resolution, status
  } = req.body;

  const parts: any[] = [];
  if (action_taken !== undefined) parts.push(sql`action_taken = ${action_taken}`);
  if (reported_to_manufacturer !== undefined) parts.push(sql`reported_to_manufacturer = ${!!reported_to_manufacturer}`);
  if (manufacturer_reference !== undefined) parts.push(sql`manufacturer_reference = ${manufacturer_reference}`);
  if (manufacturer_response !== undefined) parts.push(sql`manufacturer_response = ${manufacturer_response}`);
  if (manufacturer_response_date !== undefined) parts.push(sql`manufacturer_response_date = ${manufacturer_response_date}`);
  if (reported_to_sdc !== undefined) parts.push(sql`reported_to_sdc = ${!!reported_to_sdc}`);
  if (sdc_reference !== undefined) parts.push(sql`sdc_reference = ${sdc_reference}`);
  if (reported_to_cdsco !== undefined) parts.push(sql`reported_to_cdsco = ${!!reported_to_cdsco}`);
  if (cdsco_reference !== undefined) parts.push(sql`cdsco_reference = ${cdsco_reference}`);
  if (resolution !== undefined) parts.push(sql`resolution = ${resolution}`);
  if (status !== undefined) {
    const validStatuses = ['open','under_investigation','reported','resolved','closed'];
    if (!validStatuses.includes(status)) return res.status(400).json({ error: "Invalid status" });
    parts.push(sql`status = ${status}`);
    if (status === 'resolved' || status === 'closed') parts.push(sql`resolved_at = NOW()`);
  }
  parts.push(sql`updated_at = NOW()`);

  if (parts.length <= 1) return res.status(400).json({ error: "No fields to update" });

  try {
    const setClauses = sql.join(parts, sql`, `);
    const r = await db.execute(sql`UPDATE drug_quality_complaints SET ${setClauses} WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json({ message: "Complaint updated", complaint: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.get("/pharmacy/pvgi/complaints/batch-check/:batchNo", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const batchNo = req.params.batchNo;
  try {
    const r = await db.execute(sql`
      SELECT id, complaint_number, drug_name, complaint_type, status, action_taken
      FROM drug_quality_complaints
      WHERE batch_no = ${batchNo} AND status NOT IN ('closed')
      ORDER BY created_at DESC
    `);
    res.json({ flagged: r.rows.length > 0, complaints: r.rows });
  } catch (e) { dbError(res, e); }
});

// ═══════════════════════════════════════════════════════════════
//  PvPI ADR REPORTS
// ═══════════════════════════════════════════════════════════════

const NARANJO_QUESTIONS = [
  "Are there previous conclusive reports on this reaction?",
  "Did the adverse event appear after the suspected drug was administered?",
  "Did the adverse reaction improve when the drug was discontinued or a specific antagonist was administered?",
  "Did the adverse reaction reappear when the drug was re-administered?",
  "Are there alternative causes (other than the drug) that could on their own have caused the reaction?",
  "Did the reaction reappear when a placebo was given?",
  "Was the drug detected in the blood (or other fluids) in concentrations known to be toxic?",
  "Was the reaction more severe when the dose was increased, or less severe when the dose was decreased?",
  "Did the patient have a similar reaction to the same or similar drugs in any previous exposure?",
  "Was the adverse event confirmed by any objective evidence?"
];

function calculateNaranjoScore(answers: number[]): { score: number; causality: string } {
  const score = answers.reduce((sum, a) => sum + (a || 0), 0);
  let causality = 'doubtful';
  if (score >= 9) causality = 'certain';
  else if (score >= 5) causality = 'probable';
  else if (score >= 1) causality = 'possible';
  return { score, causality };
}

router.get("/pharmacy/pvgi/adr-reports", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const { status } = req.query;
  try {
    let q = sql`SELECT * FROM pvpi_adr_reports`;
    if (status && status !== 'all') q = sql`SELECT * FROM pvpi_adr_reports WHERE status = ${status}`;
    q = sql`${q} ORDER BY created_at DESC LIMIT 200`;
    const r = await db.execute(q);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/pvgi/adr-reports/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`SELECT * FROM pvpi_adr_reports WHERE id = ${id}`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/pvgi/adr-reports", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const {
    patient_id, patient_name, patient_age, patient_gender, patient_weight,
    suspect_drug_id, suspect_drug_name, batch_no, dose, frequency, route,
    indication, therapy_start_date, therapy_end_date,
    concomitant_drugs, reaction_description, reaction_start_date, reaction_end_date,
    reaction_outcome, seriousness, serious_criteria,
    naranjo_answers, who_causality, action_taken_with_drug,
    rechallenge, rechallenge_result, reported_by
  } = req.body;

  if (!reaction_description || !reported_by || !suspect_drug_name) {
    return res.status(400).json({ error: "suspect_drug_name, reaction_description, reported_by required" });
  }

  const { score: naranjo_score, causality: naranjo_causality } = calculateNaranjoScore(naranjo_answers || []);

  try {
    const seqR = await db.execute(sql`SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM pvpi_adr_reports`);
    const nextId = (seqR.rows[0] as any).next_id;
    const report_number = `ADR-${new Date().getFullYear()}-${String(nextId).padStart(5, '0')}`;

    const r = await db.execute(sql`
      INSERT INTO pvpi_adr_reports (report_number, patient_id, patient_name, patient_age, patient_gender, patient_weight,
        suspect_drug_id, suspect_drug_name, batch_no, dose, frequency, route,
        indication, therapy_start_date, therapy_end_date,
        concomitant_drugs, reaction_description, reaction_start_date, reaction_end_date,
        reaction_outcome, seriousness, serious_criteria,
        naranjo_answers, naranjo_score, naranjo_causality,
        who_causality, action_taken_with_drug, rechallenge, rechallenge_result, reported_by)
      VALUES (${report_number}, ${patient_id || null}, ${patient_name || null},
        ${patient_age || null}, ${patient_gender || null}, ${patient_weight || null},
        ${suspect_drug_id || null}, ${suspect_drug_name}, ${batch_no || null},
        ${dose || null}, ${frequency || null}, ${route || null},
        ${indication || null}, ${therapy_start_date || null}, ${therapy_end_date || null},
        ${JSON.stringify(concomitant_drugs || [])}, ${reaction_description},
        ${reaction_start_date || null}, ${reaction_end_date || null},
        ${reaction_outcome || 'unknown'}, ${seriousness || 'non_serious'},
        ${JSON.stringify(serious_criteria || [])},
        ${JSON.stringify(naranjo_answers || [])}, ${naranjo_score}, ${naranjo_causality},
        ${who_causality || null}, ${action_taken_with_drug || 'unknown'},
        ${rechallenge || 'unknown'}, ${rechallenge_result || null}, ${reported_by})
      RETURNING *
    `);
    return res.status(201).json({ message: "ADR report created", report: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/pvgi/adr-reports/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });

  const {
    reaction_outcome, seriousness, serious_criteria,
    naranjo_answers, who_causality, action_taken_with_drug,
    rechallenge, rechallenge_result,
    pvpi_submission_id, pvpi_submitted_at, amc_acknowledgement, status
  } = req.body;

  const parts: any[] = [];
  if (reaction_outcome) parts.push(sql`reaction_outcome = ${reaction_outcome}`);
  if (seriousness) parts.push(sql`seriousness = ${seriousness}`);
  if (serious_criteria) parts.push(sql`serious_criteria = ${JSON.stringify(serious_criteria)}`);
  if (naranjo_answers) {
    const { score, causality } = calculateNaranjoScore(naranjo_answers);
    parts.push(sql`naranjo_answers = ${JSON.stringify(naranjo_answers)}`);
    parts.push(sql`naranjo_score = ${score}`);
    parts.push(sql`naranjo_causality = ${causality}`);
  }
  if (who_causality) parts.push(sql`who_causality = ${who_causality}`);
  if (action_taken_with_drug) parts.push(sql`action_taken_with_drug = ${action_taken_with_drug}`);
  if (rechallenge) parts.push(sql`rechallenge = ${rechallenge}`);
  if (rechallenge_result !== undefined) parts.push(sql`rechallenge_result = ${rechallenge_result}`);
  if (pvpi_submission_id) parts.push(sql`pvpi_submission_id = ${pvpi_submission_id}`);
  if (pvpi_submitted_at) parts.push(sql`pvpi_submitted_at = ${pvpi_submitted_at}`);
  if (amc_acknowledgement) parts.push(sql`amc_acknowledgement = ${amc_acknowledgement}`);
  if (status) {
    const validS = ['draft','submitted','acknowledged','closed'];
    if (!validS.includes(status)) return res.status(400).json({ error: "Invalid status" });
    parts.push(sql`status = ${status}`);
  }
  parts.push(sql`updated_at = NOW()`);
  if (parts.length <= 1) return res.status(400).json({ error: "No fields to update" });

  try {
    const setClauses = sql.join(parts, sql`, `);
    const r = await db.execute(sql`UPDATE pvpi_adr_reports SET ${setClauses} WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json({ message: "ADR report updated", report: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/pvgi/adr-reports/:id/submit-pvpi", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const check = await db.execute(sql`SELECT * FROM pvpi_adr_reports WHERE id = ${id}`);
    if (!check.rows.length) return res.status(404).json({ error: "Not found" });
    const report = check.rows[0] as any;
    if (report.status === 'submitted') return res.status(400).json({ error: "Already submitted" });

    const submissionId = `PVPI-${Date.now()}-${id}`;
    const r = await db.execute(sql`
      UPDATE pvpi_adr_reports SET status = 'submitted', pvpi_submission_id = ${submissionId},
        pvpi_submitted_at = NOW(), updated_at = NOW()
      WHERE id = ${id} RETURNING *
    `);
    return res.json({ message: "Report submitted to PvPI", report: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ═══════════════════════════════════════════════════════════════
//  NARANJO CALCULATOR (standalone)
// ═══════════════════════════════════════════════════════════════

router.post("/pharmacy/pvgi/naranjo-calculate", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const { answers } = req.body;
  if (!Array.isArray(answers) || answers.length !== 10) {
    return res.status(400).json({ error: "Exactly 10 answers required (each: -1, 0, 1, or 2)" });
  }
  const { score, causality } = calculateNaranjoScore(answers);
  return res.json({ score, causality, questions: NARANJO_QUESTIONS });
});

router.get("/pharmacy/pvgi/naranjo-questions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  res.json({ questions: NARANJO_QUESTIONS });
});

// ═══════════════════════════════════════════════════════════════
//  SIGNAL DETECTION
// ═══════════════════════════════════════════════════════════════

router.get("/pharmacy/pvgi/signals", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT suspect_drug_name, suspect_drug_id,
        COUNT(*) as adr_count,
        COUNT(CASE WHEN seriousness = 'serious' THEN 1 END) as serious_count,
        ARRAY_AGG(DISTINCT reaction_description) as reactions,
        ARRAY_AGG(DISTINCT naranjo_causality) as causalities,
        MAX(report_date) as latest_report
      FROM pvpi_adr_reports
      WHERE status != 'closed'
      GROUP BY suspect_drug_name, suspect_drug_id
      HAVING COUNT(*) >= 3
      ORDER BY COUNT(*) DESC
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

// ═══════════════════════════════════════════════════════════════
//  DASHBOARD & REPORTS
// ═══════════════════════════════════════════════════════════════

router.get("/pharmacy/pvgi/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const complaints = await db.execute(sql`
      SELECT status, COUNT(*) as count FROM drug_quality_complaints GROUP BY status
    `);
    const adrs = await db.execute(sql`
      SELECT status, COUNT(*) as count FROM pvpi_adr_reports GROUP BY status
    `);
    const recentComplaints = await db.execute(sql`
      SELECT id, complaint_number, drug_name, complaint_type, status, created_at
      FROM drug_quality_complaints ORDER BY created_at DESC LIMIT 5
    `);
    const recentADRs = await db.execute(sql`
      SELECT id, report_number, suspect_drug_name, naranjo_causality, seriousness, status, created_at
      FROM pvpi_adr_reports ORDER BY created_at DESC LIMIT 5
    `);
    const signals = await db.execute(sql`
      SELECT suspect_drug_name, COUNT(*) as adr_count
      FROM pvpi_adr_reports WHERE status != 'closed'
      GROUP BY suspect_drug_name HAVING COUNT(*) >= 3
    `);
    const causalitySummary = await db.execute(sql`
      SELECT naranjo_causality, COUNT(*) as count
      FROM pvpi_adr_reports WHERE naranjo_causality IS NOT NULL
      GROUP BY naranjo_causality
    `);

    res.json({
      complaint_counts: complaints.rows,
      adr_counts: adrs.rows,
      recent_complaints: recentComplaints.rows,
      recent_adrs: recentADRs.rows,
      signal_count: signals.rows.length,
      signals: signals.rows,
      causality_summary: causalitySummary.rows,
    });
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/pvgi/reports/complaint-log", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const { from, to } = req.query;
  try {
    let q = sql`SELECT * FROM drug_quality_complaints`;
    if (from && to) q = sql`${q} WHERE report_date BETWEEN ${from} AND ${to}`;
    q = sql`${q} ORDER BY report_date DESC`;
    const r = await db.execute(q);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/pvgi/reports/adr-log", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const { from, to } = req.query;
  try {
    let q = sql`SELECT * FROM pvpi_adr_reports`;
    if (from && to) q = sql`${q} WHERE report_date BETWEEN ${from} AND ${to}`;
    q = sql`${q} ORDER BY report_date DESC`;
    const r = await db.execute(q);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/pvgi/reports/annual-summary", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const year = req.query.year || new Date().getFullYear();
  try {
    const complaints = await db.execute(sql`
      SELECT complaint_type, status, COUNT(*) as count
      FROM drug_quality_complaints
      WHERE EXTRACT(YEAR FROM report_date) = ${year}
      GROUP BY complaint_type, status
    `);
    const adrs = await db.execute(sql`
      SELECT naranjo_causality, seriousness, reaction_outcome, COUNT(*) as count
      FROM pvpi_adr_reports
      WHERE EXTRACT(YEAR FROM report_date) = ${year}
      GROUP BY naranjo_causality, seriousness, reaction_outcome
    `);
    const monthlyComplaints = await db.execute(sql`
      SELECT EXTRACT(MONTH FROM report_date) as month, COUNT(*) as count
      FROM drug_quality_complaints
      WHERE EXTRACT(YEAR FROM report_date) = ${year}
      GROUP BY EXTRACT(MONTH FROM report_date) ORDER BY month
    `);
    const monthlyADRs = await db.execute(sql`
      SELECT EXTRACT(MONTH FROM report_date) as month, COUNT(*) as count
      FROM pvpi_adr_reports
      WHERE EXTRACT(YEAR FROM report_date) = ${year}
      GROUP BY EXTRACT(MONTH FROM report_date) ORDER BY month
    `);
    res.json({
      year,
      complaint_summary: complaints.rows,
      adr_summary: adrs.rows,
      monthly_complaints: monthlyComplaints.rows,
      monthly_adrs: monthlyADRs.rows,
    });
  } catch (e) { dbError(res, e); }
});

export default router;
