import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";

const router = Router();
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

import { branchFilterRaw as branchFilter } from "../lib/branch-scope";
import { assertBranchAllowed } from "../middleware/require-permission";

async function loadGrievanceBranch(id: string): Promise<number | null | undefined> {
  const r = await pool.query("SELECT branch_id FROM grievances WHERE id = $1", [id]);
  if (r.rows.length === 0) return undefined;
  return r.rows[0].branch_id ?? null;
}

import { requireUserBranchId } from "../lib/branch-scope";
import type { Response } from "express";

function getUserBranchId(req: Request, res: Response): number | null {
  return requireUserBranchId(req, res);
}

async function generateGrievanceNumber(branchId: number): Promise<string> {
  const year = new Date().getFullYear();
  const branchRes = await pool.query("SELECT code FROM auth_branches WHERE id = $1", [branchId]);
  const branchCode = branchRes.rows[0]?.code || "GEN";
  const seqRes = await pool.query("SELECT nextval('grievance_number_seq') as seq");
  const seq = seqRes.rows[0].seq.toString().padStart(5, "0");
  return `GR/${year}/${branchCode}/${seq}`;
}

router.post("/opd/grievance/submit", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { patient_id, complaint_text, submission_channel, visit_id, complaint_language } = req.body;
    const branchId = getUserBranchId(req, res); if (branchId === null) return;
    const grievanceNumber = await generateGrievanceNumber(branchId);

    const severityToSla: Record<string, number> = {
      critical: 4, high: 24, medium: 48, low: 168
    };

    let aiResult: any = null;
    let aiLogId: number | null = null;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "opd",
          task: "grievance_classify",
          clinical_context: { complaint_text, submission_channel },
          patient_id,
          entity_type: "grievance",
          user_id: (req as any).user?.id
        })
      });
      if (aiResp.ok) {
        const data = await aiResp.json();
        aiResult = data.result;
        aiLogId = data.interaction_log_id;
      }
    } catch {}

    const slaHours = severityToSla[aiResult?.severity || "medium"] || 48;
    const slaDue = new Date(Date.now() + slaHours * 3600000);

    const { rows } = await pool.query(`
      INSERT INTO grievances (
        branch_id, grievance_number, patient_id, visit_id,
        submission_channel, complaint_text, complaint_language,
        ai_category, ai_severity, ai_urgency, ai_suggested_response, ai_internal_action, ai_sentiment,
        ai_interaction_log_id, sla_due_at, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'open') RETURNING *
    `, [
      branchId, grievanceNumber, patient_id, visit_id || null,
      submission_channel || "reception", complaint_text, complaint_language || "en",
      aiResult?.category || null, aiResult?.severity || null, aiResult?.urgency || null,
      aiResult?.suggested_response || null, aiResult?.internal_action || null, aiResult?.sentiment || null,
      aiLogId, slaDue
    ]);

    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/grievances", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "g", 1);
    const { status } = req.query;
    let where = bf.clause;
    const params = [...bf.params];
    if (status) {
      where += ` AND g.status = $${bf.nextParam}`;
      params.push(status);
    }
    const { rows } = await pool.query(`
      SELECT g.*, p.first_name, p.last_name, p.phone
      FROM grievances g
      LEFT JOIN patients p ON g.patient_id = p.id
      WHERE ${where}
      ORDER BY g.created_at DESC LIMIT 100
    `, params);
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/opd/grievance/:id/resolve", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const gb = await loadGrievanceBranch(String(req.params.id));
    if (gb === undefined) { res.status(404).json({ error: "Grievance not found" }); return; }
    if (gb != null && !assertBranchAllowed(req, res, gb)) return;
    const { resolution_notes, patient_satisfied } = req.body;
    const userId = (req as any).user?.id;
    const { rows } = await pool.query(`
      UPDATE grievances SET resolution_notes = $1, resolved_by = $2, resolved_at = NOW(),
        patient_satisfied = $3, status = 'resolved', resolution_communicated_at = NOW()
      WHERE id = $4 RETURNING *
    `, [resolution_notes, userId, patient_satisfied, req.params.id]);
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/opd/grievance/:id/acknowledge", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const gb = await loadGrievanceBranch(String(req.params.id));
    if (gb === undefined) { res.status(404).json({ error: "Grievance not found" }); return; }
    if (gb != null && !assertBranchAllowed(req, res, gb)) return;
    const { rows } = await pool.query(
      "UPDATE grievances SET acknowledged_at = NOW(), status = 'acknowledged' WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/opd/grievance/:id/escalate", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const gb = await loadGrievanceBranch(String(req.params.id));
    if (gb === undefined) { res.status(404).json({ error: "Grievance not found" }); return; }
    if (gb != null && !assertBranchAllowed(req, res, gb)) return;
    const { assigned_to } = req.body;
    const { rows } = await pool.query(
      "UPDATE grievances SET assigned_to = $1, assigned_at = NOW(), status = 'escalated' WHERE id = $2 RETURNING *",
      [assigned_to, req.params.id]
    );
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/satisfaction/submit", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { visit_id, patient_id, doctor_id, department_id,
            score_waiting_time, score_doctor_communication, score_staff_behaviour,
            score_cleanliness, score_overall, positive_feedback, improvement_feedback } = req.body;
    const branchId = getUserBranchId(req, res); if (branchId === null) return;

    const scores = [score_waiting_time, score_doctor_communication, score_staff_behaviour,
                    score_cleanliness, score_overall].filter(Boolean);
    const avgScore = scores.length > 0 ? scores.reduce((a: number, b: number) => a + b, 0) / scores.length : null;

    let aiTopics: any = null;
    let aiSentiment: string | null = null;
    let aiPriority = false;
    if (improvement_feedback || positive_feedback) {
      try {
        const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            module: "opd",
            task: "grievance_classify",
            clinical_context: {
              feedback_text: `Positive: ${positive_feedback || 'None'}. Improvement: ${improvement_feedback || 'None'}`,
              score_overall, doctor_id
            },
            patient_id
          })
        });
        if (aiResp.ok) {
          const data = await aiResp.json();
          aiSentiment = data.result?.sentiment;
          aiTopics = data.result?.category ? [data.result.category] : null;
          aiPriority = data.result?.severity === "high" || data.result?.severity === "critical";
        }
      } catch {}
    }

    const { rows } = await pool.query(`
      INSERT INTO satisfaction_surveys (
        branch_id, visit_id, patient_id, doctor_id, department_id, responded_at,
        score_waiting_time, score_doctor_communication, score_staff_behaviour,
        score_cleanliness, score_overall, positive_feedback, improvement_feedback,
        ai_topics, ai_sentiment, ai_priority_flag, avg_score
      ) VALUES ($1,$2,$3,$4,$5,NOW(),$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *
    `, [
      branchId, visit_id, patient_id, doctor_id, department_id,
      score_waiting_time, score_doctor_communication, score_staff_behaviour,
      score_cleanliness, score_overall, positive_feedback, improvement_feedback,
      aiTopics ? JSON.stringify(aiTopics) : null, aiSentiment, aiPriority,
      avgScore ? Math.round(avgScore * 10) / 10 : null
    ]);
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/satisfaction/dashboard", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "s", 1);
    const { rows: overview } = await pool.query(`
      SELECT COUNT(*) as total_surveys,
        ROUND(AVG(avg_score),1) as avg_overall,
        ROUND(AVG(score_waiting_time),1) as avg_waiting,
        ROUND(AVG(score_doctor_communication),1) as avg_doctor,
        ROUND(AVG(score_staff_behaviour),1) as avg_staff,
        ROUND(AVG(score_cleanliness),1) as avg_cleanliness,
        COUNT(*) FILTER (WHERE ai_priority_flag) as priority_flags
      FROM satisfaction_surveys s WHERE ${bf.clause}
    `, bf.params);

    const { rows: byDoctor } = await pool.query(`
      SELECT s.doctor_id, u.full_name as doctor_name, COUNT(*) as survey_count,
        ROUND(AVG(s.avg_score),1) as avg_score
      FROM satisfaction_surveys s
      LEFT JOIN auth_users u ON s.doctor_id = u.id
      WHERE ${bf.clause}
      GROUP BY s.doctor_id, u.full_name
      ORDER BY avg_score DESC LIMIT 20
    `, bf.params);

    const { rows: grievanceStats } = await pool.query(`
      SELECT status, COUNT(*) as count FROM grievances g WHERE ${bf.clause} GROUP BY status
    `, bf.params);

    const { rows: slaBreach } = await pool.query(`
      SELECT COUNT(*) as breached FROM grievances g
      WHERE ${bf.clause} AND sla_due_at < NOW() AND status NOT IN ('resolved','closed')
    `, bf.params);

    res.json({
      satisfaction: overview[0],
      by_doctor: byDoctor,
      grievance_stats: grievanceStats,
      sla_breached: slaBreach[0]?.breached || 0
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
