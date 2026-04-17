import { Router, type Request, type Response } from "express";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";

const router = Router();

function branchWhere(req: any, alias?: string): { clause: string; params: any[] } {
  if (!req.user) return { clause: "", params: [] };
  if (req.user.role === "org_admin" || req.user.role === "super_admin") return { clause: "", params: [] };
  if (!req.user.branchId) return { clause: "", params: [] };
  const col = alias ? `${alias}.branch_id` : "branch_id";
  return { clause: ` AND ${col} = `, params: [req.user.branchId] };
}

router.get("/roster/handovers", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const { date, department_id, status, ward_id } = req.query;
    let query = `SELECT sh.*, ou.full_name AS outgoing_nurse_name, iu.full_name AS incoming_nurse_name,
      osm.shift_name AS outgoing_shift_name, ism.shift_name AS incoming_shift_name
      FROM shift_handovers sh
      LEFT JOIN auth_users ou ON sh.outgoing_nurse_id = ou.id
      LEFT JOIN auth_users iu ON sh.incoming_nurse_id = iu.id
      LEFT JOIN shift_master osm ON sh.outgoing_shift_id = osm.id
      LEFT JOIN shift_master ism ON sh.incoming_shift_id = ism.id WHERE 1=1`;
    const params: any[] = [];
    let idx = 1;
    const bw = branchWhere(req, "sh");
    if (bw.clause) { query += bw.clause + `$${idx}`; params.push(...bw.params); idx++; }
    if (date) { query += ` AND sh.handover_date = $${idx}`; params.push(date); idx++; }
    if (department_id) { query += ` AND sh.department_id = $${idx}`; params.push(department_id); idx++; }
    if (ward_id) { query += ` AND sh.ward_id = $${idx}`; params.push(ward_id); idx++; }
    if (status) { query += ` AND sh.status = $${idx}`; params.push(status); idx++; }
    query += ` ORDER BY sh.created_at DESC`;
    const result = await pool.query(query, params);
    res.json({ handovers: result.rows, total: result.rows.length });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/handovers/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT sh.*, ou.full_name AS outgoing_nurse_name, iu.full_name AS incoming_nurse_name FROM shift_handovers sh LEFT JOIN auth_users ou ON sh.outgoing_nurse_id = ou.id LEFT JOIN auth_users iu ON sh.incoming_nurse_id = iu.id WHERE sh.id = $1`,
      [req.params.id]
    );
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/handovers", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const nurseId = req.user?.userId;
    const branchId = req.user?.branchId || 1;

    const result = await pool.query(
      `INSERT INTO shift_handovers (org_id, branch_id, department_id, ward_id, handover_date, outgoing_shift_id, incoming_shift_id, outgoing_nurse_id, incoming_nurse_id, handover_started_at, total_patients, patient_handover_entries, equipment_status, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), $10, $11, $12, 'in_progress') RETURNING *`,
      [1, branchId, b.department_id ?? null, b.ward_id ?? null, b.handover_date, b.outgoing_shift_id ?? null, b.incoming_shift_id ?? null, nurseId, b.incoming_nurse_id ?? null, b.total_patients || 0, JSON.stringify(b.patient_handover_entries || []), JSON.stringify(b.equipment_status || {})]
    );
    res.status(201).json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/handovers/:id", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const existing = await pool.query(`SELECT * FROM shift_handovers WHERE id = $1`, [req.params.id]);
    if (!existing.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const h = existing.rows[0] as any;
    if (h.outgoing_nurse_id !== req.user?.userId) { res.status(403).json({ error: "Only the outgoing nurse can edit this handover" }); return; }
    if (h.status === 'completed') { res.status(400).json({ error: "Cannot edit a completed handover" }); return; }
    const result = await pool.query(
      `UPDATE shift_handovers SET patient_handover_entries = $1, equipment_status = $2, medication_cart_checked = $3, crash_cart_checked = $4, total_patients = $5, updated_at = NOW() WHERE id = $6 RETURNING *`,
      [JSON.stringify(b.patient_handover_entries || []), JSON.stringify(b.equipment_status || {}), b.medication_cart_checked ?? false, b.crash_cart_checked ?? false, b.total_patients || 0, req.params.id]
    );
    res.json(result.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/handovers/:id/submit", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { signature } = req.body;
    const nurseId = req.user?.userId;
    const handover = await pool.query(`SELECT * FROM shift_handovers WHERE id = $1`, [req.params.id]);
    if (!handover.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const h = handover.rows[0] as any;
    if (h.outgoing_nurse_id !== nurseId) { res.status(403).json({ error: "Only outgoing nurse can submit" }); return; }

    await pool.query(
      `UPDATE shift_handovers SET outgoing_signature = $1, status = 'in_progress', updated_at = NOW() WHERE id = $2`,
      [signature || 'digital_' + nurseId, req.params.id]
    );
    const updated = await pool.query(`SELECT * FROM shift_handovers WHERE id = $1`, [req.params.id]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/handovers/:id/acknowledge", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { signature, patient_notes } = req.body;
    const nurseId = req.user?.userId;
    const handover = await pool.query(`SELECT * FROM shift_handovers WHERE id = $1`, [req.params.id]);
    if (!handover.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const h = handover.rows[0] as any;
    if (h.incoming_nurse_id && h.incoming_nurse_id !== nurseId) { res.status(403).json({ error: "Only assigned incoming nurse can acknowledge" }); return; }

    let entries = [];
    try { entries = typeof h.patient_handover_entries === 'string' ? JSON.parse(h.patient_handover_entries) : (h.patient_handover_entries || []); } catch { entries = []; }
    if (patient_notes && Array.isArray(patient_notes)) {
      for (const note of patient_notes) {
        const idx = entries.findIndex((e: any) => e.patient_id === note.patient_id);
        if (idx >= 0) {
          entries[idx].incoming_nurse_acknowledged = true;
          entries[idx].acknowledged_at = new Date().toISOString();
          if (note.concerns) entries[idx].incoming_concerns = note.concerns;
        }
      }
    } else {
      entries = entries.map((e: any) => ({ ...e, incoming_nurse_acknowledged: true, acknowledged_at: new Date().toISOString() }));
    }

    await pool.query(
      `UPDATE shift_handovers SET incoming_nurse_id = COALESCE(incoming_nurse_id, $1), incoming_signature = $2, patient_handover_entries = $3, handover_completed_at = NOW(), status = 'completed', updated_at = NOW() WHERE id = $4`,
      [nurseId, signature || 'digital_' + nurseId, JSON.stringify(entries), req.params.id]
    );
    const updated = await pool.query(`SELECT * FROM shift_handovers WHERE id = $1`, [req.params.id]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.put("/roster/handovers/:id/override", requireAuth, requireRbac("hr","hr_duty_roster",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { override_reason } = req.body;
    if (!override_reason) { res.status(400).json({ error: "Override reason required" }); return; }
    await pool.query(
      `UPDATE shift_handovers SET override_reason = $1, status = 'completed', handover_completed_at = NOW(), updated_at = NOW() WHERE id = $2`,
      [override_reason, req.params.id]
    );
    const updated = await pool.query(`SELECT * FROM shift_handovers WHERE id = $1`, [req.params.id]);
    res.json(updated.rows[0]);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.get("/roster/handovers/dashboard/summary", requireAuth, requireRbac("hr","hr_duty_roster",null,"view"), async (req: Request, res: Response) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const total = await pool.query(`SELECT COUNT(*) AS cnt FROM shift_handovers WHERE handover_date = $1`, [today]);
    const completed = await pool.query(`SELECT COUNT(*) AS cnt FROM shift_handovers WHERE handover_date = $1 AND status = 'completed'`, [today]);
    const inProgress = await pool.query(`SELECT COUNT(*) AS cnt FROM shift_handovers WHERE handover_date = $1 AND status = 'in_progress'`, [today]);
    const overdue = await pool.query(`SELECT COUNT(*) AS cnt FROM shift_handovers WHERE handover_date = $1 AND status = 'overdue'`, [today]);
    const pending = await pool.query(
      `SELECT sh.*, ou.full_name AS outgoing_nurse_name FROM shift_handovers sh LEFT JOIN auth_users ou ON sh.outgoing_nurse_id = ou.id WHERE sh.handover_date = $1 AND sh.status IN ('initiated','in_progress') ORDER BY sh.created_at`, [today]
    );
    res.json({
      date: today,
      summary: {
        total: parseInt(total.rows[0]?.cnt || '0'),
        completed: parseInt(completed.rows[0]?.cnt || '0'),
        inProgress: parseInt(inProgress.rows[0]?.cnt || '0'),
        overdue: parseInt(overdue.rows[0]?.cnt || '0'),
      },
      pendingHandovers: pending.rows,
    });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/roster/handovers/ews-calculate", requireAuth, requireRbac("hr","hr_duty_roster",null,"create"), async (_req: Request, res: Response) => {
  try {
    const { bp_systolic, pulse, rr, spo2, temperature, consciousness } = _req.body;
    let score = 0;
    if (bp_systolic) {
      if (bp_systolic <= 90) score += 3;
      else if (bp_systolic <= 100) score += 2;
      else if (bp_systolic <= 110) score += 1;
      else if (bp_systolic >= 220) score += 3;
    }
    if (pulse) {
      if (pulse <= 40) score += 3;
      else if (pulse <= 50) score += 1;
      else if (pulse >= 131) score += 3;
      else if (pulse >= 111) score += 2;
      else if (pulse >= 91) score += 1;
    }
    if (rr) {
      if (rr <= 8) score += 3;
      else if (rr <= 11) score += 1;
      else if (rr >= 25) score += 3;
      else if (rr >= 21) score += 2;
    }
    if (spo2) {
      if (spo2 <= 91) score += 3;
      else if (spo2 <= 93) score += 2;
      else if (spo2 <= 95) score += 1;
    }
    if (temperature) {
      if (temperature <= 35) score += 3;
      else if (temperature <= 36) score += 1;
      else if (temperature >= 39.1) score += 2;
      else if (temperature >= 38.1) score += 1;
    }
    if (consciousness && consciousness !== 'alert') score += 3;

    let alert = 'none';
    if (score >= 7) alert = 'red';
    else if (score >= 5) alert = 'amber';

    res.json({ newsScore: score, alert, escalation: alert === 'red' ? 'Escalate to doctor immediately' : alert === 'amber' ? 'Escalate to nurse in charge' : 'Routine monitoring' });
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

export default router;
