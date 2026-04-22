import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";

const router = Router();
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

import { branchFilterRaw as branchFilter } from "../lib/branch-scope";
import { assertBranchAllowed } from "../middleware/require-permission";

async function ensureVisitAllowed(req: Request, res: Response, visitId: any): Promise<boolean> {
  const r = await pool.query("SELECT branch_id FROM opd_visits WHERE id = $1", [visitId]);
  if (r.rows.length === 0) { res.status(404).json({ error: "Visit not found" }); return false; }
  const b = r.rows[0].branch_id;
  if (b == null) return true;
  return assertBranchAllowed(req, res, b);
}
async function ensurePatientAllowed(req: Request, res: Response, patientId: any): Promise<boolean> {
  const r = await pool.query("SELECT registration_branch_id FROM patients WHERE id = $1", [patientId]);
  if (r.rows.length === 0) { res.status(404).json({ error: "Patient not found" }); return false; }
  const b = r.rows[0].registration_branch_id;
  if (b == null) return true;
  return assertBranchAllowed(req, res, b);
}

import { requireUserBranchId } from "../lib/branch-scope";
import type { Response } from "express";

function getUserBranchId(req: Request, res: Response, bodyBranchId?: any): number | null {
  return requireUserBranchId(req, res, bodyBranchId);
}

router.get("/opd/consent/templates", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM consent_form_templates WHERE is_active = true ORDER BY template_name"
    );
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/consent/generate", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { template_id, patient_id, visit_id, preferred_language } = req.body;
    if (!(await ensurePatientAllowed(req, res, patient_id))) return;
    if (visit_id != null && !(await ensureVisitAllowed(req, res, visit_id))) return;
    const tpl = await pool.query("SELECT * FROM consent_form_templates WHERE id = $1", [template_id]);
    if (!tpl.rows[0]) return res.status(404).json({ error: "Template not found" });

    const patient = await pool.query(
      "SELECT id, first_name, last_name, date_of_birth, gender, known_allergies, chronic_conditions FROM patients WHERE id = $1",
      [patient_id]
    );
    if (!patient.rows[0]) return res.status(404).json({ error: "Patient not found" });
    const p = patient.rows[0];
    const age = p.date_of_birth ? Math.floor((Date.now() - new Date(p.date_of_birth).getTime()) / 31557600000) : null;

    const aiBody = {
      module: "opd",
      task: "consent_generate",
      patient_context: {
        age: age || "Unknown",
        gender: p.gender || "",
        chronic_conditions: p.chronic_conditions || [],
        known_allergies: p.known_allergies || []
      },
      clinical_context: {
        procedure: tpl.rows[0].template_name,
        procedure_category: tpl.rows[0].procedure_category,
        base_content: tpl.rows[0].base_content,
        risk_factors: tpl.rows[0].risk_factors
      },
      preferred_language: preferred_language || "en",
      patient_id,
      entity_type: "visit",
      entity_id: visit_id,
      user_id: (req as any).user?.id
    };

    let aiResult: any = null;
    let aiLogId: number | null = null;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(aiBody)
      });
      if (aiResp.ok) {
        const data = await aiResp.json();
        aiResult = data.result;
        aiLogId = data.interaction_log_id;
      }
    } catch {}

    const baseContent = tpl.rows[0].base_content;
    const personalizedContent = aiResult
      ? `${baseContent}\n\n--- AI-Personalized Information ---\n\n${
          aiResult.procedure_explanation || ""
        }\n\nRisks: ${(aiResult.risks || []).join("; ")}\n\nAlternatives: ${(aiResult.alternatives || []).join("; ")}\n\nExpected Outcomes: ${aiResult.expected_outcomes || ""}`
      : baseContent;

    res.json({
      template: tpl.rows[0],
      ai_content: aiResult,
      ai_log_id: aiLogId,
      personalized_content: personalizedContent,
      comprehension_questions: aiResult?.comprehension_questions || []
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/consent/sign", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const {
      template_id, patient_id, visit_id, consent_type, final_content,
      language_used, patient_signature, consent_given,
      guardian_name, guardian_relation, guardian_signature,
      ai_personalised_content, ai_interaction_log_id,
      comprehension_questions, comprehension_answers, comprehension_score,
      is_minor, emergency_override, emergency_override_reason
    } = req.body;
    if (!(await ensurePatientAllowed(req, res, patient_id))) return;
    if (visit_id != null && !(await ensureVisitAllowed(req, res, visit_id))) return;
    const branchId = getUserBranchId(req, res); if (branchId === null) return;
    const userId = (req as any).user?.id;

    const { rows } = await pool.query(`
      INSERT INTO patient_consents (
        branch_id, patient_id, visit_id, template_id, consent_type,
        ai_generated, ai_personalised_content, ai_interaction_log_id,
        final_content, language_used,
        comprehension_check_done, comprehension_score, comprehension_questions, comprehension_answers,
        patient_signature, patient_signed_at,
        guardian_name, guardian_relation, guardian_signature, guardian_signed_at,
        doctor_user_id, doctor_signed_at,
        consent_given, consent_given_at,
        is_minor, guardian_required,
        emergency_override, emergency_override_reason, emergency_override_by,
        created_by
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        $9, $10,
        $11, $12, $13, $14,
        $15, CASE WHEN $15 IS NOT NULL THEN NOW() END,
        $16, $17, $18, CASE WHEN $18 IS NOT NULL THEN NOW() END,
        $19, NOW(),
        $20, NOW(),
        $21, $21,
        $22, $23, CASE WHEN $22 THEN $19 END,
        $19
      ) RETURNING *
    `, [
      branchId, patient_id, visit_id, template_id, consent_type || 'procedure',
      !!ai_personalised_content, ai_personalised_content, ai_interaction_log_id,
      final_content, language_used || 'en',
      !!(comprehension_answers), comprehension_score || null,
      JSON.stringify(comprehension_questions || []), JSON.stringify(comprehension_answers || []),
      patient_signature || null,
      guardian_name || null, guardian_relation || null, guardian_signature || null,
      userId,
      consent_given !== false,
      is_minor || false,
      emergency_override || false, emergency_override_reason || null
    ]);

    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/consent/check/:visitId", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { visitId } = req.params;
    if (!(await ensureVisitAllowed(req, res, visitId))) return;
    const { rows: consents } = await pool.query(
      `SELECT pc.*, cft.template_name, cft.template_code, cft.procedure_category
       FROM patient_consents pc
       JOIN consent_form_templates cft ON pc.template_id = cft.id
       WHERE pc.visit_id = $1
       ORDER BY pc.created_at DESC`,
      [visitId]
    );
    const { rows: templates } = await pool.query(
      "SELECT * FROM consent_form_templates WHERE is_active = true ORDER BY template_name"
    );

    const obtained = consents.filter((c: any) => c.consent_given && c.patient_signature);
    const pending = consents.filter((c: any) => !c.consent_given || !c.patient_signature);

    res.json({
      consents,
      templates,
      obtained: obtained.length,
      pending: pending.length,
      total: consents.length
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/consent/visit/:visitId", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureVisitAllowed(req, res, req.params.visitId))) return;
    const { rows } = await pool.query(
      `SELECT pc.*, cft.template_name, cft.template_code
       FROM patient_consents pc
       JOIN consent_form_templates cft ON pc.template_id = cft.id
       WHERE pc.visit_id = $1 ORDER BY pc.created_at DESC`,
      [req.params.visitId]
    );
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/consent/compliance/report", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "", 1);
    const { rows } = await pool.query(`
      SELECT 
        COUNT(DISTINCT pc.visit_id) as total_visits_with_consent,
        COUNT(pc.id) as total_consents,
        COUNT(pc.id) FILTER (WHERE pc.consent_given AND pc.patient_signature IS NOT NULL) as signed_consents,
        COUNT(pc.id) FILTER (WHERE NOT pc.consent_given OR pc.patient_signature IS NULL) as pending_consents,
        ROUND(
          COUNT(pc.id) FILTER (WHERE pc.consent_given AND pc.patient_signature IS NOT NULL)::decimal / 
          NULLIF(COUNT(pc.id), 0) * 100, 1
        ) as compliance_percent
      FROM patient_consents pc
      WHERE ${bf.clause}
    `, bf.params);
    res.json(rows[0] || { total_visits_with_consent: 0, compliance_percent: 0 });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
