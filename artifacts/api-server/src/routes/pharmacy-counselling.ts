import { paramId } from "../lib/query";
// SCOPE: org-wide — counselling templates and session logs have no branch_id
// column. Patient-keyed sessions inherit scope through their patient_id FK.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const router = Router();
router.use("/pharmacy/counselling", requireAuth, requirePharmacyAccess("counselling"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

// ===================== COUNSELLING SESSIONS =====================

router.get("/pharmacy/counselling/sessions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const patientId = req.query.patient_id ? validId(req.query.patient_id as string) : null;
  const understanding = req.query.understanding as string || null;
  const followUp = req.query.follow_up as string || null;
  const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
  try {
    let cond = sql`1=1`;
    if (patientId) cond = sql`${cond} AND cs.patient_id = ${patientId}`;
    if (understanding) cond = sql`${cond} AND cs.patient_understanding_level = ${understanding}`;
    if (followUp === 'true') cond = sql`${cond} AND cs.follow_up_required = true AND (cs.follow_up_date IS NULL OR cs.follow_up_date >= CURRENT_DATE)`;
    const rows = await db.execute(sql`
      SELECT cs.*,
        pp.name as patient_name,
        pp.phone as patient_phone
      FROM counselling_sessions cs
      LEFT JOIN pharm_patients pp ON cs.patient_id = pp.id
      WHERE ${cond}
      ORDER BY cs.counselling_date DESC
      LIMIT ${limit}
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/counselling/sessions/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  try {
    const result = await db.execute(sql`
      SELECT cs.*,
        pp.name as patient_name,
        pp.phone as patient_phone
      FROM counselling_sessions cs
      LEFT JOIN pharm_patients pp ON cs.patient_id = pp.id
      WHERE cs.id = ${id}
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/counselling/sessions", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number().optional(),
    dispense_order_id: z.number().optional(),
    pharmacist_id: z.number().optional(),
    drugs_counselled: z.array(z.object({
      drug_id: z.number().optional(),
      drug_name: z.string(),
      points_covered: z.array(z.string()),
    })).min(1),
    patient_understanding_level: z.enum(["good", "partial", "poor"]).default("good"),
    language_used: z.string().default("English"),
    follow_up_required: z.boolean().default(false),
    follow_up_date: z.string().optional(),
    notes: z.string().optional(),
    duration_minutes: z.number().default(0),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO counselling_sessions (patient_id, dispense_order_id, pharmacist_id,
        drugs_counselled, patient_understanding_level, language_used,
        follow_up_required, follow_up_date, notes, duration_minutes)
      VALUES (${d.patient_id || null}, ${d.dispense_order_id || null}, ${d.pharmacist_id || null},
        ${JSON.stringify(d.drugs_counselled)}::jsonb, ${d.patient_understanding_level},
        ${d.language_used}, ${d.follow_up_required}, ${d.follow_up_date || null},
        ${d.notes || null}, ${d.duration_minutes})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== COUNSELLING CHECKLISTS =====================

const DEFAULT_CHECKLISTS: Record<string, string[]> = {
  antibiotics: ["Complete the full course even if feeling better", "Take at regular intervals", "Do not share medication with others", "Report any allergic reactions immediately", "Store as directed"],
  inhalers: ["Shake well before use", "Use spacer device for better delivery", "Rinse mouth after use to prevent oral thrush", "Prime inhaler if new or unused for 2+ weeks", "Clean mouthpiece weekly"],
  insulin: ["Proper injection technique and site rotation", "Store unopened vials in refrigerator (2-8C)", "Opened vials at room temperature for 28 days", "Recognize and manage hypoglycemia symptoms", "Always carry glucose tablets", "Monitor blood sugar as directed"],
  anticoagulants: ["Monitor INR regularly as scheduled", "Maintain consistent vitamin K intake", "Report unusual bleeding or bruising", "Avoid aspirin and NSAIDs unless prescribed", "Inform dentist/surgeon about medication", "Wear medical alert identification"],
  steroids: ["Do not stop abruptly - follow tapering schedule", "Take with food to reduce GI irritation", "Monitor blood sugar levels", "Report mood changes or sleep disturbances", "Increased infection risk - avoid sick contacts", "Carry steroid card"],
  analgesics: ["Do not exceed recommended dose", "Avoid alcohol while taking", "Take with food if causing stomach upset", "Report any GI bleeding symptoms"],
  antihypertensives: ["Take at the same time daily", "Do not stop without medical advice", "Monitor blood pressure regularly", "Rise slowly from sitting/lying position", "Limit salt intake"],
  antidiabetics: ["Take as directed with meals", "Monitor blood sugar regularly", "Recognize hypoglycemia symptoms", "Carry glucose tablets", "Regular eye and foot examinations", "Do not skip meals"],
  cardiac: ["Take at the same time each day", "Do not stop without medical advice", "Monitor pulse rate", "Report dizziness or fainting", "Limit alcohol and caffeine"],
  general: ["Take as directed by physician", "Complete the full course", "Store properly", "Report any side effects", "Do not share medication"],
};

router.get("/pharmacy/counselling/checklists", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  res.json(DEFAULT_CHECKLISTS);
});

router.get("/pharmacy/counselling/checklist/:category", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const category = String(req.params.category).toLowerCase();
  const checklist = DEFAULT_CHECKLISTS[category] || DEFAULT_CHECKLISTS.general;
  res.json({ category, points: checklist });
});

// ===================== MEDICATION REMINDERS =====================

router.get("/pharmacy/counselling/reminders", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const patientId = req.query.patient_id ? validId(req.query.patient_id as string) : null;
  const active = req.query.active as string || null;
  try {
    let cond = sql`1=1`;
    if (patientId) cond = sql`${cond} AND mr.patient_id = ${patientId}`;
    if (active === 'true') cond = sql`${cond} AND mr.is_active = true`;
    if (active === 'false') cond = sql`${cond} AND mr.is_active = false`;
    const rows = await db.execute(sql`
      SELECT mr.*,
        dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        pp.name as patient_name,
        pp.phone as patient_phone,
        CASE WHEN mr.end_date IS NOT NULL
          THEN GREATEST(0, mr.end_date - CURRENT_DATE - 3)
          ELSE null
        END as days_until_refill_reminder
      FROM medication_reminders mr
      LEFT JOIN drug_master dm ON mr.drug_master_id = dm.id
      LEFT JOIN pharm_patients pp ON mr.patient_id = pp.id
      WHERE ${cond}
      ORDER BY mr.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/counselling/reminders", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number(),
    drug_master_id: z.number().optional(),
    dispense_order_id: z.number().optional(),
    reminder_times: z.array(z.string()).min(1),
    start_date: z.string().default(new Date().toISOString().split('T')[0]),
    end_date: z.string().optional(),
    channel: z.enum(["sms", "whatsapp", "app_push"]).default("sms"),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO medication_reminders (patient_id, drug_master_id, dispense_order_id,
        reminder_times, start_date, end_date, channel, is_active)
      VALUES (${d.patient_id}, ${d.drug_master_id || null}, ${d.dispense_order_id || null},
        ${JSON.stringify(d.reminder_times)}::jsonb, ${d.start_date},
        ${d.end_date || null}, ${d.channel}, true)
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/counselling/reminders/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    is_active: z.boolean().optional(),
    reminder_times: z.array(z.string()).optional(),
    end_date: z.string().optional(),
    channel: z.enum(["sms", "whatsapp", "app_push"]).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const sets: any[] = [sql`updated_at=now()`];
    if (d.is_active !== undefined) sets.push(sql`is_active=${d.is_active}`);
    if (d.reminder_times) sets.push(sql`reminder_times=${JSON.stringify(d.reminder_times)}::jsonb`);
    if (d.end_date) sets.push(sql`end_date=${d.end_date}`);
    if (d.channel) sets.push(sql`channel=${d.channel}`);
    const result = await db.execute(sql`
      UPDATE medication_reminders SET ${sql.join(sets, sql`, `)} WHERE id=${id} RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== PATIENT FEEDBACK =====================

router.get("/pharmacy/counselling/feedback", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const patientId = req.query.patient_id ? validId(req.query.patient_id as string) : null;
  const minRating = req.query.min_rating ? parseInt(req.query.min_rating as string) : null;
  const maxRating = req.query.max_rating ? parseInt(req.query.max_rating as string) : null;
  try {
    let cond = sql`1=1`;
    if (patientId) cond = sql`${cond} AND pf.patient_id = ${patientId}`;
    if (minRating) cond = sql`${cond} AND pf.rating >= ${minRating}`;
    if (maxRating) cond = sql`${cond} AND pf.rating <= ${maxRating}`;
    const rows = await db.execute(sql`
      SELECT pf.*,
        pp.name as patient_name
      FROM patient_feedback pf
      LEFT JOIN pharm_patients pp ON pf.patient_id = pp.id
      WHERE ${cond}
      ORDER BY pf.submitted_at DESC
      LIMIT 100
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/counselling/feedback", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number().optional(),
    dispense_order_id: z.number().optional(),
    rating: z.number().min(1).max(5),
    feedback_text: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO patient_feedback (patient_id, dispense_order_id, rating, feedback_text)
      VALUES (${d.patient_id || null}, ${d.dispense_order_id || null}, ${d.rating}, ${d.feedback_text || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== ADHERENCE TRACKING =====================

router.get("/pharmacy/counselling/adherence", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const patientId = req.query.patient_id ? validId(req.query.patient_id as string) : null;
  try {
    let cond = sql`1=1`;
    if (patientId) cond = sql`${cond} AND mr.patient_id = ${patientId}`;
    const rows = await db.execute(sql`
      SELECT mr.patient_id,
        pp.name as patient_name,
        pp.phone,
        COUNT(DISTINCT mr.drug_master_id) as total_drugs,
        COUNT(DISTINCT CASE WHEN mr.is_active THEN mr.drug_master_id END) as active_reminders,
        MIN(mr.start_date) as earliest_start,
        MAX(mr.end_date) as latest_end,
        ROUND(AVG(CASE WHEN mr.end_date IS NOT NULL
          THEN LEAST(100, GREATEST(0, (CURRENT_DATE - mr.start_date)::numeric / GREATEST(1, (mr.end_date - mr.start_date)::numeric) * 100))
          ELSE 50 END)::numeric, 0) as estimated_mpr
      FROM medication_reminders mr
      LEFT JOIN pharm_patients pp ON mr.patient_id = pp.id
      WHERE ${cond}
      GROUP BY mr.patient_id, pp.name, pp.phone
      ORDER BY estimated_mpr ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// ===================== STATS =====================

router.get("/pharmacy/counselling/stats", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM counselling_sessions) as total_sessions,
        (SELECT count(*) FROM counselling_sessions WHERE counselling_date >= CURRENT_DATE - interval '30 days') as sessions_30d,
        (SELECT count(*) FROM counselling_sessions WHERE follow_up_required = true AND (follow_up_date IS NULL OR follow_up_date >= CURRENT_DATE)) as pending_followups,
        (SELECT count(*) FROM counselling_sessions WHERE patient_understanding_level = 'poor') as poor_understanding,
        (SELECT count(*) FROM medication_reminders WHERE is_active = true) as active_reminders,
        (SELECT count(DISTINCT patient_id) FROM medication_reminders WHERE is_active = true) as patients_with_reminders,
        (SELECT count(*) FROM patient_feedback) as total_feedback,
        (SELECT ROUND(AVG(rating)::numeric, 1) FROM patient_feedback) as avg_rating,
        (SELECT count(*) FROM patient_feedback WHERE rating <= 2) as negative_feedback,
        (SELECT count(*) FROM patient_feedback WHERE submitted_at >= CURRENT_DATE - interval '7 days') as feedback_7d
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

// ===================== WHATSAPP NOTIFICATION HOOK =====================

router.post("/notifications/whatsapp", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    patient_id: z.number(),
    type: z.enum(["prescription_ready", "medication_reminder", "refill_alert", "follow_up"]),
    message: z.string().optional(),
    phone: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    let phone = d.phone;
    if (!phone) {
      const patient = await db.execute(sql`SELECT phone FROM pharm_patients WHERE id = ${d.patient_id}`);
      phone = patient.rows[0] ? (patient.rows[0] as any).phone : null;
    }
    console.log(`[WhatsApp Hook] Type: ${d.type}, Patient: ${d.patient_id}, Phone: ${phone}, Message: ${d.message || 'auto-generated'}`);
    res.json({ success: true, message: `WhatsApp ${d.type} notification queued`, phone, type: d.type });
  } catch (err) { dbError(res, err); }
});

export default router;
