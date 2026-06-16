import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";

const router = Router();
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

import { requireUserBranchId } from "../lib/branch-scope";

function getUserBranchId(req: Request, res: Response): number | null {
  return requireUserBranchId(req, res);
}

import { branchFilterRaw as branchFilter } from "../lib/branch-scope";
import { assertBranchAllowed } from "../middleware/require-permission";

async function ensureVisitAllowed(req: Request, res: Response, visitId: any): Promise<boolean> {
  const r = await pool.query("SELECT branch_id FROM opd_visits WHERE id = $1", [visitId]);
  if (r.rows.length === 0) { res.status(404).json({ error: "Visit not found" }); return false; }
  const b = r.rows[0].branch_id;
  if (b == null) return true;
  return assertBranchAllowed(req, res, b);
}
async function ensureMlcAllowed(req: Request, res: Response, mlcId: any): Promise<boolean> {
  const r = await pool.query("SELECT branch_id FROM mlc_records WHERE id = $1", [mlcId]);
  if (r.rows.length === 0) { res.status(404).json({ error: "MLC record not found" }); return false; }
  const b = r.rows[0].branch_id;
  if (b == null) return true;
  return assertBranchAllowed(req, res, b);
}

router.post("/opd/soap-notes/generate/:visitId", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { visitId } = req.params;
    if (!(await ensureVisitAllowed(req, res, visitId))) return;
    const userId = (req as any).user?.id;

    const visit = await pool.query(`
      SELECT v.*, p.first_name, p.last_name, p.date_of_birth, p.gender,
             p.known_allergies, p.chronic_conditions,
             d.full_name as doctor_name
      FROM opd_visits v
      JOIN patients p ON v.patient_id = p.id
      LEFT JOIN auth_users d ON v.doctor_id = d.id
      WHERE v.id = $1
    `, [visitId]);
    if (!visit.rows[0]) return res.status(404).json({ error: "Visit not found" });
    const v = visit.rows[0];
    const age = v.date_of_birth ? Math.floor((Date.now() - new Date(v.date_of_birth).getTime()) / 31557600000) : null;

    const consultation = await pool.query(
      "SELECT * FROM opd_consultations WHERE visit_id = $1 ORDER BY created_at DESC LIMIT 1",
      [visitId]
    ).catch(() => ({ rows: [] }));

    const vitals = await pool.query(
      "SELECT * FROM opd_vitals WHERE visit_id = $1 ORDER BY created_at DESC LIMIT 1",
      [visitId]
    ).catch(() => ({ rows: [] }));

    const investigations = await pool.query(
      "SELECT * FROM opd_investigation_orders WHERE visit_id = $1",
      [visitId]
    ).catch(() => ({ rows: [] }));

    const c = consultation.rows[0] || {};
    const vit = vitals.rows[0] || {};

    let aiResult: any = null;
    let aiLogId: number | null = null;
    let latencyMs = 0;
    const startTime = Date.now();
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "opd",
          task: "soap_note",
          patient_context: {
            age: age || "Unknown",
            gender: v.gender || "",
            chronic_conditions: v.chronic_conditions || [],
            known_allergies: v.known_allergies || []
          },
          clinical_context: {
            chief_complaint: c.chief_complaint || v.chief_complaint,
            hpi: c.history_of_present_illness || c.hpi,
            examination: c.examination_findings,
            vitals: vit,
            diagnosis: c.provisional_diagnosis || c.diagnosis,
            icd10_code: c.icd10_code,
            prescriptions: c.prescriptions,
            investigations: investigations.rows.map((i: any) => ({
              test: i.test_name, type: i.test_type, status: i.status, result: i.result_text
            }))
          },
          patient_id: v.patient_id,
          entity_type: "visit",
          entity_id: parseInt(String(visitId)),
          user_id: userId
        })
      });
      latencyMs = Date.now() - startTime;
      if (aiResp.ok) {
        const data: any = await aiResp.json();
        aiResult = data.result;
        aiLogId = data.interaction_log_id;
      }
    } catch {
      latencyMs = Date.now() - startTime;
    }

    const existing = await pool.query("SELECT id FROM opd_soap_notes WHERE visit_id = $1", [visitId]);
    if (existing.rows[0]) {
      await pool.query(`
        UPDATE opd_soap_notes SET
          ai_generated = true,
          ai_draft_subjective = $1, ai_draft_objective = $2,
          ai_draft_assessment = $3, ai_draft_plan = $4,
          ai_interaction_log_id = $5, ai_generation_latency_ms = $6,
          updated_at = NOW()
        WHERE visit_id = $7
      `, [
        aiResult?.subjective || null, aiResult?.objective || null,
        aiResult?.assessment || null, aiResult?.plan || null,
        aiLogId, latencyMs, visitId
      ]);
    } else {
      await pool.query(`
        INSERT INTO opd_soap_notes (visit_id, patient_id, ai_generated,
          ai_draft_subjective, ai_draft_objective, ai_draft_assessment, ai_draft_plan,
          ai_interaction_log_id, ai_generation_latency_ms)
        VALUES ($1, $2, true, $3, $4, $5, $6, $7, $8)
      `, [visitId, v.patient_id,
          aiResult?.subjective || null, aiResult?.objective || null,
          aiResult?.assessment || null, aiResult?.plan || null,
          aiLogId, latencyMs]);
    }

    return res.json({
      ai_draft: aiResult,
      ai_log_id: aiLogId,
      latency_ms: latencyMs,
      disclaimer: "AI draft - review and confirm before saving"
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.post("/opd/soap-notes/approve/:visitId", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureVisitAllowed(req, res, req.params.visitId))) return;
    const { final_subjective, final_objective, final_assessment, final_plan } = req.body;
    const userId = (req as any).user?.id;
    const { rows } = await pool.query(`
      UPDATE opd_soap_notes SET
        final_subjective = $1, final_objective = $2, final_assessment = $3, final_plan = $4,
        approved_by = $5, approved_at = NOW(), updated_at = NOW()
      WHERE visit_id = $6 RETURNING *
    `, [final_subjective, final_objective, final_assessment, final_plan, userId, req.params.visitId]);
    if (!rows[0]) return res.status(404).json({ error: "SOAP note not found" });
    return res.json(rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/opd/soap-notes/:visitId", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureVisitAllowed(req, res, req.params.visitId))) return;
    const { rows } = await pool.query(
      "SELECT * FROM opd_soap_notes WHERE visit_id = $1",
      [req.params.visitId]
    );
    res.json(rows[0] || null);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

async function generateMlcNumber(branchId: number): Promise<string> {
  const year = new Date().getFullYear();
  const branchRes = await pool.query("SELECT code FROM auth_branches WHERE id = $1", [branchId]);
  const branchCode = branchRes.rows[0]?.code || "GEN";
  const seqRes = await pool.query("SELECT nextval('mlc_number_seq') as seq");
  const seq = seqRes.rows[0].seq.toString().padStart(5, "0");
  return `MLC/${year}/${branchCode}/${seq}`;
}

router.post("/opd/mlc/create/:visitId", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { visitId } = req.params;
    if (!(await ensureVisitAllowed(req, res, visitId))) return;
    const branchId = getUserBranchId(req, res); if (branchId === null) return;
    const userId = (req as any).user?.id;
    const {
      mlc_type, incident_date, incident_location, incident_description, brought_by,
      consciousness_on_arrival, police_informed, police_station, fir_number,
      injury_description, vital_signs_on_arrival
    } = req.body;

    const visit = await pool.query("SELECT patient_id FROM opd_visits WHERE id = $1", [visitId]);
    if (!visit.rows[0]) return res.status(404).json({ error: "Visit not found" });
    const patientId = visit.rows[0].patient_id;
    const mlcNumber = await generateMlcNumber(branchId);

    let aiReport: string | null = null;
    let aiLogId: number | null = null;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "opd",
          task: "custom",
          clinical_context: {
            mlc_type, incident_description, consciousness_on_arrival,
            injury_description, vital_signs: vital_signs_on_arrival,
            incident_date, incident_location
          },
          custom_prompt: "Generate a medicolegal report in the format required by Indian courts and police. Include all mandatory fields. Flag any missing information. Return JSON with fields: report_text, missing_fields (array), special_protocols (array).",
          patient_id: patientId,
          entity_type: "mlc",
          user_id: userId
        })
      });
      if (aiResp.ok) {
        const data: any = await aiResp.json();
        aiReport = data.result?.report_text || JSON.stringify(data.result);
        aiLogId = data.interaction_log_id;
      }
    } catch {}

    const { rows } = await pool.query(`
      INSERT INTO mlc_records (
        branch_id, visit_id, patient_id, mlc_number, mlc_type,
        incident_date, incident_location, incident_description, brought_by,
        consciousness_on_arrival, police_informed, police_informed_at,
        police_station, fir_number, injury_description,
        vital_signs_on_arrival, ai_generated_report, ai_interaction_log_id,
        examining_doctor_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
        CASE WHEN $11 THEN NOW() END,$12,$13,$14,$15,$16,$17,$18)
      RETURNING *
    `, [
      branchId, visitId, patientId, mlcNumber, mlc_type,
      incident_date || null, incident_location || null, incident_description,
      brought_by || null, consciousness_on_arrival || 'conscious',
      police_informed || false, police_station || null, fir_number || null,
      injury_description || null,
      JSON.stringify(vital_signs_on_arrival || {}),
      aiReport, aiLogId, userId
    ]);

    return res.json(rows[0]);
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/opd/mlc/:visitId", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureVisitAllowed(req, res, req.params.visitId))) return;
    const { rows } = await pool.query(
      `SELECT m.*, u.full_name as examining_doctor_name
       FROM mlc_records m LEFT JOIN auth_users u ON m.examining_doctor_id = u.id
       WHERE m.visit_id = $1`,
      [req.params.visitId]
    );
    res.json(rows[0] || null);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/mlc", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "m", 1);
    const { rows } = await pool.query(`
      SELECT m.*, p.first_name, p.last_name, u.full_name as doctor_name
      FROM mlc_records m
      LEFT JOIN patients p ON m.patient_id = p.id
      LEFT JOIN auth_users u ON m.examining_doctor_id = u.id
      WHERE ${bf.clause}
      ORDER BY m.created_at DESC LIMIT 100
    `, bf.params);
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/opd/mlc/:id/sign", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureMlcAllowed(req, res, req.params.id))) return;
    const { rows } = await pool.query(
      "UPDATE mlc_records SET examining_doctor_signed_at = NOW() WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
