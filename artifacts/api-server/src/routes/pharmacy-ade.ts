import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/ade", requireAuth, requirePharmacyAccess("ade"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const ERROR_TYPES = ['wrong_drug','wrong_dose','wrong_patient','wrong_route','wrong_time','omission','extra_dose','deteriorated_drug','wrong_form','wrong_preparation'] as const;
const ERROR_STAGES = ['prescribing','transcribing','dispensing','administration','monitoring'] as const;
const DISCOVERY_STAGES = ['prescribing','dispensing','administration','patient_report'] as const;
const SEVERITIES = ['near_miss','no_harm','temporary_harm','prolonged_harm','permanent_harm','death'] as const;
const REACTION_TYPES = ['allergic','anaphylaxis','toxicity','side_effect','interaction','idiosyncratic'] as const;
const ONSETS = ['immediate','accelerated','delayed'] as const;
const ADE_SEVERITIES = ['mild','moderate','severe','life_threatening','fatal'] as const;
const OUTCOMES = ['recovered','recovering','not_recovered','recovered_with_sequelae','fatal'] as const;
const ME_STATUSES = ['draft','submitted','under_review','rca_in_progress','closed'] as const;
const RCA_STATUSES = ['open','in_progress','completed','approved'] as const;

const NARANJO_QUESTIONS = [
  "Are there previous conclusive reports on this reaction?",
  "Did the adverse event appear after the suspected drug was administered?",
  "Did the adverse reaction improve when the drug was discontinued or a specific antagonist was administered?",
  "Did the adverse reaction reappear when the drug was re-administered?",
  "Are there alternative causes that could have caused the reaction?",
  "Did the reaction reappear when a placebo was given?",
  "Was the drug detected in blood or other fluids in concentrations known to be toxic?",
  "Was the reaction more severe when the dose was increased or less severe when the dose was decreased?",
  "Did the patient have a similar reaction to the same or similar drugs in any previous exposure?",
  "Was the adverse event confirmed by any objective evidence?"
];

const meCreateSchema = z.object({
  error_type: z.enum(ERROR_TYPES),
  error_stage: z.enum(ERROR_STAGES),
  discovery_stage: z.enum(DISCOVERY_STAGES),
  severity: z.enum(SEVERITIES),
  reported_by: z.string().min(1),
  incident_date: z.string().min(1),
  incident_time: z.string().optional(),
  patient_id: z.number().int().positive().optional(),
  patient_age: z.number().int().min(0).optional(),
  patient_condition: z.string().optional(),
  drug_involved_id: z.number().int().positive().optional(),
  drug_intended_id: z.number().int().positive().optional(),
  dose_prescribed: z.string().optional(),
  dose_given: z.string().optional(),
  prescriber_id: z.number().int().positive().optional(),
  dispenser_id: z.number().int().positive().optional(),
  description: z.string().min(1),
  immediate_action_taken: z.string().optional(),
  patient_outcome: z.string().optional(),
  is_anonymous: z.boolean().optional(),
  status: z.enum(ME_STATUSES).optional(),
  branch_id: z.number().int().positive().optional(),
});

const adeCreateSchema = z.object({
  patient_id: z.number().int().positive(),
  drug_master_id: z.number().int().positive(),
  batch_no: z.string().optional(),
  reaction_type: z.enum(REACTION_TYPES),
  onset: z.enum(ONSETS),
  severity: z.enum(ADE_SEVERITIES),
  description: z.string().min(1),
  treatment_given: z.string().optional(),
  outcome: z.enum(OUTCOMES),
  naranjo_answers: z.array(z.number().int().min(-1).max(2)).length(10).optional(),
  reported_by: z.string().min(1),
  branch_id: z.number().int().positive().optional(),
});

const rcaCreateSchema = z.object({
  error_id: z.number().int().positive().optional(),
  ade_id: z.number().int().positive().optional(),
  assigned_to: z.string().min(1),
});

function computeNaranjo(answers: number[]): { score: number; causality: string } {
  const score = answers.reduce((s, v) => s + v, 0);
  let causality = "doubtful";
  if (score >= 9) causality = "definite";
  else if (score >= 5) causality = "probable";
  else if (score >= 1) causality = "possible";
  return { score, causality };
}

// ───── Medication Error endpoints ─────

function maskAnonymous(rows: any[]): any[] {
  return rows.map(r => {
    if (r.is_anonymous) {
      return { ...r, reported_by: "Anonymous" };
    }
    return r;
  });
}

router.get("/pharmacy/ade/errors", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const scope = resolveRequestBranchScope(_req);
    const bc = branchScopeRawClause(scope, "me.branch_id");
    const r = await db.execute(sql`
      SELECT me.*, 
        dm1.brand_name AS drug_involved_name,
        dm2.brand_name AS drug_intended_name
      FROM medication_errors me
      LEFT JOIN drug_master dm1 ON dm1.id = me.drug_involved_id
      LEFT JOIN drug_master dm2 ON dm2.id = me.drug_intended_id
      WHERE (me.branch_id IS NULL OR ${sql.raw(bc)})
      ORDER BY me.created_at DESC
      LIMIT 200
    `);
    res.json(maskAnonymous(r.rows));
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/ade/errors/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT me.*,
        dm1.brand_name AS drug_involved_name,
        dm2.brand_name AS drug_intended_name
      FROM medication_errors me
      LEFT JOIN drug_master dm1 ON dm1.id = me.drug_involved_id
      LEFT JOIN drug_master dm2 ON dm2.id = me.drug_intended_id
      WHERE me.id = ${id}
    `);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(maskAnonymous(r.rows)[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/ade/errors", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const p = meCreateSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;
  const scope = resolveRequestBranchScope(req);
  if (d.branch_id && !isBranchAllowed(scope, Number(d.branch_id))) return res.status(403).json({ error: "Branch not allowed" });
  try {
    const numR = await db.execute(sql`SELECT COALESCE(MAX(id),0)+1 AS next FROM medication_errors`);
    const reportNum = `ME-${String(numR.rows[0].next).padStart(5, '0')}`;
    const r = await db.execute(sql`
      INSERT INTO medication_errors (
        report_number, error_type, error_stage, discovery_stage, severity,
        reported_by, incident_date, incident_time, patient_id, patient_age,
        patient_condition, drug_involved_id, drug_intended_id, dose_prescribed,
        dose_given, prescriber_id, dispenser_id, description,
        immediate_action_taken, patient_outcome, is_anonymous, status, branch_id
      ) VALUES (
        ${reportNum}, ${d.error_type}, ${d.error_stage}, ${d.discovery_stage}, ${d.severity},
        ${d.reported_by}, ${d.incident_date}, ${d.incident_time || null}, ${d.patient_id || null}, ${d.patient_age || null},
        ${d.patient_condition || null}, ${d.drug_involved_id || null}, ${d.drug_intended_id || null}, ${d.dose_prescribed || null},
        ${d.dose_given || null}, ${d.prescriber_id || null}, ${d.dispenser_id || null}, ${d.description},
        ${d.immediate_action_taken || null}, ${d.patient_outcome || null}, ${d.is_anonymous || false}, ${d.status || 'draft'}, ${d.branch_id || null}
      ) RETURNING *
    `);
    const row = r.rows[0] as any;
    if (['temporary_harm','prolonged_harm','permanent_harm','death'].includes(d.severity)) {
      const rcaNum = `RCA-${reportNum}`;
      await db.execute(sql`
        INSERT INTO rca_investigations (error_id, rca_number, assigned_to, status)
        VALUES (${row.id}, ${rcaNum}, ${d.reported_by}, 'open')
      `);
    }
    return res.status(201).json({ message: "Medication error reported", report: row });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/ade/errors/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const allowed = ['status', 'description', 'immediate_action_taken', 'patient_outcome', 'error_type', 'error_stage', 'discovery_stage', 'severity'];
  const parts: any[] = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) {
      parts.push(sql`${sql.raw(k)} = ${req.body[k]}`);
    }
  }
  if (!parts.length) return res.status(400).json({ error: "No fields to update" });
  parts.push(sql`updated_at = NOW()`);
  try {
    const setCl = sql.join(parts, sql`, `);
    const r = await db.execute(sql`UPDATE medication_errors SET ${setCl} WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/ade/errors/:id/submit", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      UPDATE medication_errors SET status = 'submitted', updated_at = NOW()
      WHERE id = ${id} AND status = 'draft' RETURNING *
    `);
    if (!r.rows.length) return res.status(400).json({ error: "Can only submit draft reports" });
    return res.json({ message: "Report submitted", report: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── ADE Report endpoints ─────

router.get("/pharmacy/ade/reports", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const scope = resolveRequestBranchScope(_req);
    const bc = branchScopeRawClause(scope, "a.branch_id");
    const r = await db.execute(sql`
      SELECT a.*, dm.brand_name AS drug_name
      FROM ade_reports a
      LEFT JOIN drug_master dm ON dm.id = a.drug_master_id
      WHERE (a.branch_id IS NULL OR ${sql.raw(bc)})
      ORDER BY a.created_at DESC
      LIMIT 200
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/ade/reports/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT a.*, dm.brand_name AS drug_name
      FROM ade_reports a
      LEFT JOIN drug_master dm ON dm.id = a.drug_master_id
      WHERE a.id = ${id}
    `);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/ade/reports", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const p = adeCreateSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;
  const scope = resolveRequestBranchScope(req);
  if ((d as any).branch_id && !isBranchAllowed(scope, Number((d as any).branch_id))) return res.status(403).json({ error: "Branch not allowed" });
  let naranjoScore: number | null = null;
  let causality: string | null = null;
  if (d.naranjo_answers) {
    const nr = computeNaranjo(d.naranjo_answers);
    naranjoScore = nr.score;
    causality = nr.causality;
  }
  try {
    const numR = await db.execute(sql`SELECT COALESCE(MAX(id),0)+1 AS next FROM ade_reports`);
    const reportNum = `ADE-${String(numR.rows[0].next).padStart(5, '0')}`;
    const r = await db.execute(sql`
      INSERT INTO ade_reports (
        report_number, patient_id, drug_master_id, batch_no,
        reaction_type, onset, severity, description, treatment_given,
        outcome, naranjo_score, naranjo_answers, causality,
        reported_by, branch_id
      ) VALUES (
        ${reportNum}, ${d.patient_id}, ${d.drug_master_id}, ${d.batch_no || null},
        ${d.reaction_type}, ${d.onset}, ${d.severity}, ${d.description}, ${d.treatment_given || null},
        ${d.outcome}, ${naranjoScore}, ${d.naranjo_answers ? JSON.stringify(d.naranjo_answers) : null}::jsonb, ${causality},
        ${d.reported_by}, ${d.branch_id || null}
      ) RETURNING *
    `);
    const row = r.rows[0] as any;
    if (['severe','life_threatening','fatal'].includes(d.severity)) {
      const rcaNum = `RCA-${reportNum}`;
      await db.execute(sql`
        INSERT INTO rca_investigations (ade_id, rca_number, assigned_to, status)
        VALUES (${row.id}, ${rcaNum}, ${d.reported_by}, 'open')
      `);
    }
    return res.status(201).json({ message: "ADE reported", report: row });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/ade/reports/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const allowed = ['status', 'reported_to_pvpi', 'pvpi_reference_number', 'treatment_given', 'outcome'];
  const parts: any[] = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) parts.push(sql`${sql.raw(k)} = ${req.body[k]}`);
  }
  if (!parts.length) return res.status(400).json({ error: "No fields to update" });
  parts.push(sql`updated_at = NOW()`);
  try {
    const setCl = sql.join(parts, sql`, `);
    const r = await db.execute(sql`UPDATE ade_reports SET ${setCl} WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/ade/reports/:id/pvpi", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const existing = await db.execute(sql`SELECT * FROM ade_reports WHERE id = ${id}`);
    if (!existing.rows.length) return res.status(404).json({ error: "Not found" });
    const report = existing.rows[0] as any;
    const pvpiRef = `PVPI-${new Date().getFullYear()}-${String(id).padStart(5, '0')}`;
    await db.execute(sql`
      UPDATE ade_reports SET reported_to_pvpi = true, pvpi_reference_number = ${pvpiRef}, updated_at = NOW()
      WHERE id = ${id}
    `);
    return res.json({
      message: "Reported to PvPI",
      pvpi_reference_number: pvpiRef,
      pvpi_report: {
        reference: pvpiRef,
        patient_id: report.patient_id,
        drug_id: report.drug_master_id,
        reaction_type: report.reaction_type,
        severity: report.severity,
        onset: report.onset,
        outcome: report.outcome,
        naranjo_causality: report.causality,
        naranjo_score: report.naranjo_score,
        report_date: report.report_date,
      }
    });
  } catch (e) { return dbError(res, e); }
});

// ───── RCA Investigation endpoints ─────

router.get("/pharmacy/ade/rca", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT rca.*,
        me.report_number AS error_report_number, me.error_type, me.severity AS error_severity,
        ade.report_number AS ade_report_number, ade.reaction_type, ade.severity AS ade_severity
      FROM rca_investigations rca
      LEFT JOIN medication_errors me ON me.id = rca.error_id
      LEFT JOIN ade_reports ade ON ade.id = rca.ade_id
      ORDER BY rca.created_at DESC
      LIMIT 200
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/ade/rca/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT rca.*,
        me.report_number AS error_report_number, me.error_type, me.severity AS error_severity, me.description AS error_description,
        ade.report_number AS ade_report_number, ade.reaction_type, ade.severity AS ade_severity, ade.description AS ade_description
      FROM rca_investigations rca
      LEFT JOIN medication_errors me ON me.id = rca.error_id
      LEFT JOIN ade_reports ade ON ade.id = rca.ade_id
      WHERE rca.id = ${id}
    `);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/ade/rca", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const p = rcaCreateSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;
  if (!d.error_id && !d.ade_id) return res.status(400).json({ error: "Must link to either a medication error or ADE report" });
  try {
    const numR = await db.execute(sql`SELECT COALESCE(MAX(id),0)+1 AS next FROM rca_investigations`);
    const rcaNum = `RCA-${String(numR.rows[0].next).padStart(5, '0')}`;
    const r = await db.execute(sql`
      INSERT INTO rca_investigations (error_id, ade_id, rca_number, assigned_to, status)
      VALUES (${d.error_id || null}, ${d.ade_id || null}, ${rcaNum}, ${d.assigned_to}, 'open')
      RETURNING *
    `);
    if (d.error_id) {
      await db.execute(sql`UPDATE medication_errors SET status = 'rca_in_progress', updated_at = NOW() WHERE id = ${d.error_id}`);
    }
    return res.status(201).json({ message: "RCA investigation created", rca: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/ade/rca/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const allowed = ['root_causes', 'contributing_factors', 'corrective_actions', 'preventive_actions', 'status', 'assigned_to'];
  const parts: any[] = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) {
      if (['root_causes','contributing_factors','corrective_actions','preventive_actions'].includes(k)) {
        parts.push(sql`${sql.raw(k)} = ${JSON.stringify(req.body[k])}::jsonb`);
      } else {
        parts.push(sql`${sql.raw(k)} = ${req.body[k]}`);
      }
    }
  }
  if (req.body.status === 'completed' && req.body.completed_by) {
    parts.push(sql`rca_completed_by = ${req.body.completed_by}`);
    parts.push(sql`rca_completed_at = NOW()`);
  }
  if (req.body.status === 'approved' && req.body.approved_by) {
    parts.push(sql`approved_by = ${req.body.approved_by}`);
    parts.push(sql`approved_at = NOW()`);
  }
  if (!parts.length) return res.status(400).json({ error: "No fields to update" });
  parts.push(sql`updated_at = NOW()`);
  try {
    const setCl = sql.join(parts, sql`, `);
    const r = await db.execute(sql`UPDATE rca_investigations SET ${setCl} WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    const rca = r.rows[0] as any;
    if (rca.status === 'approved' && rca.error_id) {
      await db.execute(sql`UPDATE medication_errors SET status = 'closed', updated_at = NOW() WHERE id = ${rca.error_id}`);
    }
    return res.json(rca);
  } catch (e) { return dbError(res, e); }
});

// ───── Dashboard & Reports ─────

router.get("/pharmacy/ade/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const days = parseInt(req.query.days as string) || 30;
  try {
    const [errorsByType, errorsByStage, errorsBySeverity, adesBySeverity, openRcas, trend, nearMissRate] = await Promise.all([
      db.execute(sql`SELECT error_type, COUNT(*)::int AS count FROM medication_errors WHERE created_at >= NOW() - ${days + ' days'}::interval GROUP BY error_type ORDER BY count DESC`),
      db.execute(sql`SELECT error_stage, COUNT(*)::int AS count FROM medication_errors WHERE created_at >= NOW() - ${days + ' days'}::interval GROUP BY error_stage ORDER BY count DESC`),
      db.execute(sql`SELECT severity, COUNT(*)::int AS count FROM medication_errors WHERE created_at >= NOW() - ${days + ' days'}::interval GROUP BY severity ORDER BY count DESC`),
      db.execute(sql`SELECT severity, COUNT(*)::int AS count FROM ade_reports WHERE created_at >= NOW() - ${days + ' days'}::interval GROUP BY severity ORDER BY count DESC`),
      db.execute(sql`
        SELECT COUNT(*)::int AS total,
          SUM(CASE WHEN created_at < NOW() - INTERVAL '7 days' AND status IN ('open','in_progress') THEN 1 ELSE 0 END)::int AS overdue
        FROM rca_investigations WHERE status IN ('open','in_progress')
      `),
      db.execute(sql`
        SELECT DATE_TRUNC('month', created_at)::date AS month,
          COUNT(*)::int AS error_count,
          SUM(CASE WHEN severity = 'near_miss' THEN 1 ELSE 0 END)::int AS near_miss_count
        FROM medication_errors
        WHERE created_at >= NOW() - INTERVAL '12 months'
        GROUP BY DATE_TRUNC('month', created_at)
        ORDER BY month
      `),
      db.execute(sql`
        SELECT
          COUNT(*)::int AS total,
          SUM(CASE WHEN severity = 'near_miss' THEN 1 ELSE 0 END)::int AS near_miss
        FROM medication_errors
        WHERE created_at >= NOW() - ${days + ' days'}::interval
      `),
    ]);
    const nmr = nearMissRate.rows[0] as any;
    res.json({
      period_days: days,
      errors_by_type: errorsByType.rows,
      errors_by_stage: errorsByStage.rows,
      errors_by_severity: errorsBySeverity.rows,
      ades_by_severity: adesBySeverity.rows,
      open_rcas: openRcas.rows[0],
      monthly_trend: trend.rows,
      near_miss_rate: nmr.total > 0 ? Math.round((nmr.near_miss / nmr.total) * 100 * 10) / 10 : 0,
      total_errors: nmr.total,
      total_near_misses: nmr.near_miss,
    });
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/ade/capa-status", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT rca.id, rca.rca_number, rca.status, rca.assigned_to, rca.created_at,
        rca.corrective_actions, rca.preventive_actions,
        me.report_number AS error_report_number,
        ade.report_number AS ade_report_number
      FROM rca_investigations rca
      LEFT JOIN medication_errors me ON me.id = rca.error_id
      LEFT JOIN ade_reports ade ON ade.id = rca.ade_id
      ORDER BY
        CASE rca.status WHEN 'open' THEN 1 WHEN 'in_progress' THEN 2 WHEN 'completed' THEN 3 WHEN 'approved' THEN 4 END,
        rca.created_at DESC
      LIMIT 100
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/ade/naranjo-questions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  res.json(NARANJO_QUESTIONS);
});

export default router;
