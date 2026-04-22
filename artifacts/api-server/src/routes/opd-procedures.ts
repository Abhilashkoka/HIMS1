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
async function ensureProcedureAllowed(req: Request, res: Response, procId: any): Promise<boolean> {
  const r = await pool.query("SELECT branch_id FROM opd_procedures WHERE id = $1", [procId]);
  if (r.rows.length === 0) { res.status(404).json({ error: "Procedure not found" }); return false; }
  const b = r.rows[0].branch_id;
  if (b == null) return true;
  return assertBranchAllowed(req, res, b);
}
async function ensureRoomAllowed(req: Request, res: Response, roomId: any): Promise<boolean> {
  const r = await pool.query("SELECT branch_id FROM procedure_rooms WHERE id = $1", [roomId]);
  if (r.rows.length === 0) { res.status(404).json({ error: "Room not found" }); return false; }
  const b = r.rows[0].branch_id;
  if (b == null) return true;
  return assertBranchAllowed(req, res, b);
}

import { requireUserBranchId } from "../lib/branch-scope";
import type { Response } from "express";

function getUserBranchId(req: Request, res: Response): number | null {
  return requireUserBranchId(req, res);
}

router.post("/opd/procedures", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { visit_id, patient_id, procedure_name, procedure_code, procedure_category,
            room_id, performed_by, assisted_by, consent_id,
            anaesthetic_used, anaesthetic_dose, drug_injected, drug_dose,
            procedure_site, procedure_approach, estimated_cost } = req.body;
    const branchId = getUserBranchId(req, res); if (branchId === null) return;
    const cost = parseFloat(estimated_cost) || 0;
    const userId = (req as any).user?.id;
    const { rows } = await pool.query(`
      INSERT INTO opd_procedures (
        branch_id, visit_id, patient_id, procedure_name, procedure_code, procedure_category,
        room_id, performed_by, assisted_by, consent_id,
        anaesthetic_used, anaesthetic_dose, drug_injected, drug_dose,
        procedure_site, procedure_approach, start_time, status, estimated_cost, payment_status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW(),'ordered',$17,'unpaid')
      RETURNING *
    `, [branchId, visit_id, patient_id, procedure_name, procedure_code || null,
        procedure_category || 'other', room_id || null, performed_by, assisted_by || null,
        consent_id || null, anaesthetic_used || null, anaesthetic_dose || null,
        drug_injected || null, drug_dose || null, procedure_site || null, procedure_approach || null, cost]);
    if (cost > 0 && visit_id) {
      await pool.query(
        `INSERT INTO opd_billing_items (visit_id, item_type, item_name, quantity, unit_price, net_amount, status, created_by)
         VALUES ($1, 'procedure', $2, 1, $3, $3, 'pending', $4)`,
        [visit_id, procedure_name, cost, userId]
      );
      const billRes = await pool.query(
        `SELECT COALESCE(SUM(net_amount), 0) as total_billed 
         FROM opd_billing_items WHERE visit_id = $1 AND status NOT IN ('cancelled','waived')`,
        [visit_id]
      );
      const paidRes = await pool.query(
        `SELECT COALESCE(SUM(amount), 0) as total_paid FROM opd_visit_payments WHERE visit_id = $1`,
        [visit_id]
      );
      const totalBilled = parseFloat(billRes.rows[0].total_billed);
      const totalPaid = parseFloat(paidRes.rows[0].total_paid);
      const billingStatus = totalPaid >= totalBilled && totalBilled > 0 ? "paid" : totalPaid > 0 ? "partial" : "unpaid";
      await pool.query(
        `UPDATE opd_visits SET total_billed = $1, total_paid = $2, billing_status = $3, updated_at = NOW() WHERE id = $4`,
        [totalBilled, totalPaid, billingStatus, visit_id]
      );
    }
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/procedures/visit/:visitId", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureVisitAllowed(req, res, req.params.visitId))) return;
    const { rows } = await pool.query(`
      SELECT op.*, u1.full_name as performed_by_name, u2.full_name as assisted_by_name,
             pr.room_name
      FROM opd_procedures op
      LEFT JOIN auth_users u1 ON op.performed_by = u1.id
      LEFT JOIN auth_users u2 ON op.assisted_by = u2.id
      LEFT JOIN procedure_rooms pr ON op.room_id = pr.id
      WHERE op.visit_id = $1 ORDER BY op.created_at DESC
    `, [req.params.visitId]);
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/procedures", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "op", 1);
    const { status } = req.query;
    let where = bf.clause;
    const params = [...bf.params];
    if (status) {
      where += ` AND op.status = $${bf.nextParam}`;
      params.push(status);
    }
    const { rows } = await pool.query(`
      SELECT op.*, p.first_name, p.last_name, u1.full_name as performed_by_name
      FROM opd_procedures op
      LEFT JOIN patients p ON op.patient_id = p.id
      LEFT JOIN auth_users u1 ON op.performed_by = u1.id
      WHERE ${where} ORDER BY op.created_at DESC LIMIT 100
    `, params);
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/procedures/safety-check", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { patient_id, procedure_name, anaesthetic_planned, visit_id } = req.body;
    if (!(await ensurePatientAllowed(req, res, patient_id))) return;
    const patient = await pool.query(
      "SELECT id, first_name, last_name, date_of_birth, gender, known_allergies, chronic_conditions FROM patients WHERE id = $1",
      [patient_id]
    );
    if (!patient.rows[0]) return res.status(404).json({ error: "Patient not found" });
    const p = patient.rows[0];
    const age = p.date_of_birth ? Math.floor((Date.now() - new Date(p.date_of_birth).getTime()) / 31557600000) : null;

    let aiResult: any = null;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "opd",
          task: "protocol_check",
          patient_context: {
            age: age || "Unknown",
            gender: p.gender || "",
            chronic_conditions: p.chronic_conditions || [],
            known_allergies: p.known_allergies || []
          },
          clinical_context: {
            procedure: procedure_name,
            anaesthetic: anaesthetic_planned,
            type: "pre_procedure_safety_check"
          },
          patient_id,
          entity_type: "procedure",
          entity_id: visit_id,
          user_id: (req as any).user?.id
        })
      });
      if (aiResp.ok) {
        const data = await aiResp.json();
        aiResult = data.result;
      }
    } catch {}

    const safetyFlags: any[] = [];
    const allergies = p.known_allergies || [];
    if (allergies.length > 0 && anaesthetic_planned) {
      safetyFlags.push({
        flag: `Patient has known allergies: ${allergies.join(', ')}`,
        severity: "warning",
        recommendation: "Verify anaesthetic compatibility with known allergies"
      });
    }

    if (aiResult?.missing_steps) {
      for (const step of aiResult.missing_steps) {
        safetyFlags.push({
          flag: step.step || step,
          severity: step.importance === "mandatory" ? "critical" : "warning",
          recommendation: step.clinical_reason || "Review required"
        });
      }
    }

    const hasCritical = safetyFlags.some(f => f.severity === "critical");
    res.json({
      safety_cleared: !hasCritical,
      safety_flags: safetyFlags,
      ai_assessment: aiResult,
      requires_override: hasCritical
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/opd/procedures/:id/status", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { status, complications, patient_response, post_vitals, end_time,
            ai_safety_cleared, ai_safety_override_reason, ai_safety_flags,
            procedure_note, ai_generated_note } = req.body;
    const bf = branchFilter(req, "op", 2);
    const ownerCheck = await pool.query(`SELECT op.id FROM opd_procedures op WHERE op.id = $1 AND ${bf.clause}`, [req.params.id, ...bf.params]);
    if (!ownerCheck.rows.length) { res.status(404).json({ error: "Procedure not found" }); return; }
    if (status && status !== "cancelled") {
      const proc = await pool.query(`SELECT payment_status, estimated_cost FROM opd_procedures WHERE id = $1`, [req.params.id]);
      if (proc.rows.length && parseFloat(proc.rows[0].estimated_cost) > 0 && proc.rows[0].payment_status !== "paid") {
        res.status(402).json({
          error: "Payment required before proceeding with this procedure. Please direct the patient to the Billing counter.",
          payment_status: proc.rows[0].payment_status,
          estimated_cost: proc.rows[0].estimated_cost,
        });
        return;
      }
    }
    const updates: string[] = ["status = $2"];
    const params: any[] = [req.params.id, status];
    let idx = 3;
    if (complications !== undefined) { updates.push(`complications = $${idx}`); params.push(complications); idx++; }
    if (patient_response) { updates.push(`patient_response = $${idx}`); params.push(patient_response); idx++; }
    if (post_vitals) { updates.push(`post_vitals = $${idx}`); params.push(JSON.stringify(post_vitals)); idx++; }
    if (status === "completed" || end_time) { updates.push(`end_time = COALESCE(end_time, NOW())`); }
    if (status === "in_progress") { updates.push(`start_time = COALESCE(start_time, NOW())`); }
    if (ai_safety_cleared !== undefined) { updates.push(`ai_safety_check_done = true, ai_safety_cleared = $${idx}`); params.push(ai_safety_cleared); idx++; }
    if (ai_safety_override_reason) { updates.push(`ai_safety_override_reason = $${idx}`); params.push(ai_safety_override_reason); idx++; }
    if (ai_safety_flags) { updates.push(`ai_safety_flags = $${idx}`); params.push(JSON.stringify(ai_safety_flags)); idx++; }
    if (procedure_note) { updates.push(`procedure_note = $${idx}`); params.push(procedure_note); idx++; }
    if (ai_generated_note !== undefined) { updates.push(`ai_generated_note = $${idx}`); params.push(ai_generated_note); idx++; }
    if (procedure_note && status === "completed") {
      updates.push(`note_approved_by = $${idx}`);
      params.push((req as any).user?.id);
      idx++;
    }

    const { rows } = await pool.query(
      `UPDATE opd_procedures SET ${updates.join(", ")} WHERE id = $1 RETURNING *`,
      params
    );
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/procedures/generate-note", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { procedure_id } = req.body;
    if (!(await ensureProcedureAllowed(req, res, procedure_id))) return;
    const proc = await pool.query("SELECT * FROM opd_procedures WHERE id = $1", [procedure_id]);
    if (!proc.rows[0]) return res.status(404).json({ error: "Procedure not found" });
    const p = proc.rows[0];

    let aiResult: any = null;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "opd",
          task: "custom",
          clinical_context: {
            procedure_name: p.procedure_name,
            procedure_category: p.procedure_category,
            procedure_site: p.procedure_site,
            procedure_approach: p.procedure_approach,
            anaesthetic_used: p.anaesthetic_used,
            anaesthetic_dose: p.anaesthetic_dose,
            drug_injected: p.drug_injected,
            drug_dose: p.drug_dose,
            complications: p.complications,
            patient_response: p.patient_response,
            pre_vitals: p.pre_vitals,
            post_vitals: p.post_vitals
          },
          custom_prompt: "Generate a professional procedure note in clinical format suitable for medical records. Return as JSON with a 'procedure_note' text field.",
          entity_type: "procedure",
          entity_id: procedure_id,
          user_id: (req as any).user?.id
        })
      });
      if (aiResp.ok) {
        const data = await aiResp.json();
        aiResult = data.result;
      }
    } catch {}

    res.json({
      procedure_note: aiResult?.procedure_note || aiResult?.text || "Unable to generate note",
      ai_generated: true,
      disclaimer: "AI draft - review and confirm before saving"
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/procedure-rooms", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "", 1);
    const { rows } = await pool.query(
      `SELECT * FROM procedure_rooms WHERE ${bf.clause} ORDER BY room_name`,
      bf.params
    );
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/opd/procedure-rooms/:id/status", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!(await ensureRoomAllowed(req, res, req.params.id))) return;
    const { current_status } = req.body;
    const updates: string[] = ["current_status = $2"];
    const params: any[] = [req.params.id, current_status];
    if (current_status === "cleaning") {
      updates.push("last_cleaned_at = NOW()");
    }
    if (current_status === "available") {
      updates.push("next_available_at = NOW()");
    }
    const { rows } = await pool.query(
      `UPDATE procedure_rooms SET ${updates.join(", ")} WHERE id = $1 RETURNING *`,
      params
    );
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
