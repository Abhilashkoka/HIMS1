import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { pool } from "@workspace/db";
import { branchFilterRaw as branchFilter, resolveRequestBranchScope, branchScopeRawClause } from "../lib/branch-scope";

const router = Router();
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

async function ensureVisitAllowed(req: Request, res: Response, visitId: any): Promise<boolean> {
  if (visitId == null) {
    res.status(400).json({ error: "visit_id is required" });
    return false;
  }
  const r = await pool.query("SELECT branch_id FROM opd_visits WHERE id = $1", [visitId]);
  if (r.rows.length === 0) { res.status(404).json({ error: "Visit not found" }); return false; }
  return assertBranchAllowed(req, res, r.rows[0].branch_id);
}

function calculateNEWS(vitals: any) {
  let total = 0;
  const rr = vitals.respiratory_rate || vitals.rr;
  if (rr != null) {
    if (rr <= 8) total += 3;
    else if (rr <= 11) total += 1;
    else if (rr <= 20) total += 0;
    else if (rr <= 24) total += 2;
    else total += 3;
  }
  const spo2 = vitals.spo2 || vitals.oxygen_saturation;
  if (spo2 != null) {
    if (spo2 <= 91) total += 3;
    else if (spo2 <= 93) total += 2;
    else if (spo2 <= 94) total += 1;
    else total += 0;
  }
  const temp = vitals.temperature;
  if (temp != null) {
    if (temp < 35) total += 3;
    else if (temp <= 36) total += 1;
    else if (temp <= 38) total += 0;
    else if (temp <= 39) total += 1;
    else total += 2;
  }
  const sbp = vitals.bp_systolic || vitals.systolic;
  if (sbp != null) {
    if (sbp <= 90) total += 3;
    else if (sbp <= 100) total += 2;
    else if (sbp <= 110) total += 1;
    else if (sbp <= 219) total += 0;
    else total += 3;
  }
  const pulse = vitals.pulse_rate || vitals.pulse || vitals.heart_rate;
  if (pulse != null) {
    if (pulse <= 40) total += 3;
    else if (pulse <= 50) total += 1;
    else if (pulse <= 90) total += 0;
    else if (pulse <= 110) total += 1;
    else if (pulse <= 130) total += 2;
    else total += 3;
  }
  const level = total <= 4 ? "low" : total <= 6 ? "medium" : "high";
  return { total, level, color: level === "low" ? "green" : level === "medium" ? "amber" : "red" };
}

function calculateQSOFA(vitals: any) {
  let total = 0;
  const rr = vitals.respiratory_rate || vitals.rr;
  if (rr != null && rr > 22) total++;
  const sbp = vitals.bp_systolic || vitals.systolic;
  if (sbp != null && sbp < 100) total++;
  return { total, level: total >= 2 ? "sepsis_risk" : "low" };
}

router.post("/opd/cdss/analyse-vitals", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { visit_id, patient_id, vitals } = req.body;
    if (!(await ensureVisitAllowed(req, res, visit_id))) return;
    const newsScore = calculateNEWS(vitals);
    const qSofaScore = calculateQSOFA(vitals);

    const scores = [
      { visit_id, patient_id, score_type: "news", score_value: newsScore.total, score_interpretation: newsScore.level, inputs_used: vitals, alert_triggered: newsScore.total >= 7 },
      { visit_id, patient_id, score_type: "qsofa", score_value: qSofaScore.total, score_interpretation: qSofaScore.level, inputs_used: vitals, alert_triggered: qSofaScore.total >= 2 }
    ];

    for (const s of scores) {
      await pool.query(`
        INSERT INTO risk_scores (visit_id, patient_id, score_type, score_value, score_interpretation, inputs_used, alert_triggered)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
      `, [s.visit_id, s.patient_id, s.score_type, s.score_value, s.score_interpretation, JSON.stringify(s.inputs_used), s.alert_triggered]);
    }

    res.json({
      news: newsScore,
      qsofa: qSofaScore,
      critical: newsScore.total >= 7 || qSofaScore.total >= 2,
      alerts: [
        ...(newsScore.total >= 7 ? [`CRITICAL: NEWS score ${newsScore.total} - immediate clinical review required`] : []),
        ...(newsScore.total >= 5 && newsScore.total < 7 ? [`WARNING: NEWS score ${newsScore.total} - increased monitoring recommended`] : []),
        ...(qSofaScore.total >= 2 ? ["ALERT: qSOFA >= 2 - sepsis risk, consider further assessment"] : [])
      ]
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/cdss/analyse-diagnosis", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { visit_id, patient_id, diagnosis, patient_context, clinical_context } = req.body;
    if (!(await ensureVisitAllowed(req, res, visit_id))) return;
    const userId = (req as any).user?.id;

    let aiDiagnosis: any = null;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "opd",
          task: "diagnosis_assist",
          patient_context: patient_context || {},
          clinical_context: { ...clinical_context, entered_diagnosis: diagnosis },
          patient_id,
          entity_type: "visit",
          entity_id: visit_id,
          user_id: userId
        })
      });
      if (aiResp.ok) {
        const data: any = await aiResp.json();
        aiDiagnosis = data.result;
      }
    } catch {}

    const { rows: protocols } = await pool.query(
      "SELECT * FROM clinical_protocols WHERE is_active = true"
    );
    const matchingProtocols = protocols.filter((p: any) => {
      const keywords = p.trigger_keywords || [];
      return keywords.some((k: string) =>
        diagnosis.toLowerCase().includes(k.toLowerCase())
      );
    });

    let protocolAdherence: any = null;
    if (matchingProtocols.length > 0) {
      try {
        const aiProto = await fetch(`${AI_SERVICE_URL}/ai/query`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            module: "opd",
            task: "protocol_check",
            patient_context: patient_context || {},
            clinical_context: {
              ...clinical_context,
              diagnosis,
              matching_protocols: matchingProtocols.map((p: any) => ({
                name: p.protocol_name,
                steps: p.protocol_steps
              }))
            },
            patient_id,
            entity_type: "visit",
            entity_id: visit_id,
            user_id: userId
          })
        });
        if (aiProto.ok) {
          const data: any = await aiProto.json();
          protocolAdherence = data.result;
        }
      } catch {}
    }

    res.json({
      ai_differentials: aiDiagnosis,
      matching_protocols: matchingProtocols,
      protocol_adherence: protocolAdherence,
      source: "ai_service",
      disclaimer: "AI suggestions - review before acting"
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/cdss/risk-scores/:visitId", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureVisitAllowed(req, res, req.params.visitId))) return;
    const scope = resolveRequestBranchScope(req);
    const branchClause = branchScopeRawClause(scope, "v.branch_id");
    const { rows } = await pool.query(
      `SELECT r.* FROM risk_scores r
       JOIN opd_visits v ON r.visit_id = v.id
       WHERE r.visit_id = $1 AND ${branchClause}
       ORDER BY r.calculated_at DESC`,
      [req.params.visitId]
    );
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/cdss/protocols", requireAuth, requireRbac("opd",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, protocol_code, protocol_name, specialty, trigger_keywords, is_active FROM clinical_protocols WHERE is_active = true ORDER BY protocol_name"
    );
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/cdss/protocol-adherence", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { visit_id, patient_id, protocol_id, steps_total, steps_completed, steps_missing,
            missing_step_ids, override_reasons, ai_diagnosis_suggestions, ai_suggestions_accepted } = req.body;
    if (!(await ensureVisitAllowed(req, res, visit_id))) return;
    const adherence = steps_total > 0 ? Math.round((steps_completed / steps_total) * 100) : 0;
    const { rows } = await pool.query(`
      INSERT INTO protocol_adherence_log (visit_id, patient_id, protocol_id, steps_total, steps_completed, steps_missing,
        missing_step_ids, override_reasons, adherence_percent, ai_diagnosis_suggestions, ai_suggestions_accepted)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *
    `, [visit_id, patient_id, protocol_id, steps_total, steps_completed, steps_missing,
        JSON.stringify(missing_step_ids || []), JSON.stringify(override_reasons || []),
        adherence, JSON.stringify(ai_diagnosis_suggestions), JSON.stringify(ai_suggestions_accepted)]);
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
