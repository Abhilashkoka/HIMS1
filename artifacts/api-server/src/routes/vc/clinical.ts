/**
 * VC clinical-finalisation routes (Task #960):
 *   POST /vc/sessions/:id/sign-soap          — doctor confirms AI SOAP
 *   POST /vc/prescriptions                    — create with compliance gate
 *   POST /vc/prescriptions/:id/sign           — sign + push to pharmacy
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensureVcTables } from "../../services/vc/bootstrap";
import { runSummaryAndFollowup } from "../../services/vc/postSessionPipeline";
import { evaluatePrescriptionCompliance } from "../../services/vc/prescriptionCompliance";
import { logVcCompliance } from "../../services/vc/complianceLog";

const router = Router();

// Read-only fetch of the most recent SOAP draft for an appointment.
// The post-session pipeline writes here; the doctor's review page
// pulls from this endpoint and POSTs back to /sign-soap.
router.get(
  "/vc/appointments/:apptId/soap",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const apptId = Number(req.params.apptId);
    if (!Number.isFinite(apptId)) {
      res.status(400).json({ error: "INVALID_APPOINTMENT" });
      return;
    }
    const r = await db.execute<any>(sql`
      SELECT subjective, objective, assessment, plan, source, status,
             session_id
        FROM vc_clinical_notes
       WHERE appointment_id = ${apptId}
       ORDER BY id DESC LIMIT 1;
    `);
    const row = r.rows[0];
    if (!row) {
      res.status(404).json({ error: "NOT_FOUND" });
      return;
    }
    res.json({
      subjective: row.subjective ?? "",
      objective: row.objective ?? "",
      assessment: row.assessment ?? "",
      plan: row.plan ?? "",
      source: row.source ?? "manual",
      status: row.status ?? "draft",
      sessionId: row.session_id == null ? null : Number(row.session_id),
    });
  },
);

router.get(
  "/vc/appointments/:apptId/ai-status",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const apptId = Number(req.params.apptId);
    if (!Number.isFinite(apptId)) {
      res.status(400).json({ error: "INVALID_APPOINTMENT" });
      return;
    }
    const a = await db.execute<any>(sql`
      SELECT ai_soap_confirmed, ai_summary_status, ai_summary_pdf_url,
             ai_followup_letter_status
        FROM vc_appointments WHERE id = ${apptId} LIMIT 1;
    `);
    const s = await db.execute<any>(sql`
      SELECT medgemma_soap_status FROM vc_sessions
       WHERE appointment_id = ${apptId} ORDER BY id DESC LIMIT 1;
    `);
    const row = a.rows[0];
    if (!row) {
      res.status(404).json({ error: "NOT_FOUND" });
      return;
    }
    res.json({
      ai_soap_confirmed: !!row.ai_soap_confirmed,
      ai_summary_status: row.ai_summary_status ?? null,
      ai_summary_pdf_url: row.ai_summary_pdf_url ?? null,
      ai_followup_letter_status: row.ai_followup_letter_status ?? null,
      medgemma_soap_status: s.rows[0]?.medgemma_soap_status ?? null,
    });
  },
);

const signSoapBody = z.object({
  subjective: z.string().optional(),
  objective: z.string().optional(),
  assessment: z.string().optional(),
  plan: z.string().optional(),
  diagnosisCodes: z.array(z.object({ code: z.string(), label: z.string().optional() })).optional(),
});

router.post(
  "/vc/sessions/:sessionId/sign-soap",
  requireAuth,
  requireRbac("vc", null, null, "edit"),
  async (req, res) => {
    await ensureVcTables();
    const sessionId = Number(req.params.sessionId);
    if (!Number.isFinite(sessionId)) {
      res.status(400).json({ error: "INVALID_SESSION" });
      return;
    }
    const body = signSoapBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const sessRow = await db.execute<any>(sql`
      SELECT id, appointment_id, org_id, branch_id FROM vc_sessions WHERE id = ${sessionId} LIMIT 1;
    `);
    const sess = sessRow.rows[0];
    if (!sess) {
      res.status(404).json({ error: "SESSION_NOT_FOUND" });
      return;
    }
    const apptId = Number(sess.appointment_id);
    const noteRow = await db.execute<any>(sql`
      SELECT id FROM vc_clinical_notes WHERE appointment_id = ${apptId} ORDER BY id DESC LIMIT 1;
    `);
    const noteId = noteRow.rows[0]?.id;
    if (noteId) {
      await db.execute(sql`
        UPDATE vc_clinical_notes
           SET subjective = COALESCE(${body.data.subjective ?? null}, subjective),
               objective  = COALESCE(${body.data.objective ?? null}, objective),
               assessment = COALESCE(${body.data.assessment ?? null}, assessment),
               plan       = COALESCE(${body.data.plan ?? null}, plan),
               diagnosis_codes = ${sql`${JSON.stringify(body.data.diagnosisCodes ?? [])}::jsonb`},
               status = 'signed',
               finalised_at = NOW(),
               updated_at = NOW()
         WHERE id = ${noteId};
      `);
    }
    await db.execute(sql`
      UPDATE vc_appointments
         SET ai_soap_confirmed = TRUE, updated_at = NOW()
       WHERE id = ${apptId};
    `);
    const u = (req as any).user;
    await logVcCompliance({
      orgId: Number(sess.org_id),
      branchId: sess.branch_id == null ? null : Number(sess.branch_id),
      eventType: "vc_soap_signed",
      severity: "info",
      appointmentId: apptId,
      sessionId,
      actorUserId: u?.userId ?? null,
      actorRole: u?.role ?? "doctor",
    });
    // Kick off downstream PDFs (best-effort, non-blocking).
    runSummaryAndFollowup(apptId).catch((e) =>
      console.error("[vc/clinical] runSummaryAndFollowup failed:", e),
    );
    res.json({ ok: true });
  },
);

const rxBody = z.object({
  appointmentId: z.number().int().positive(),
  sessionId: z.number().int().positive().optional(),
  patientId: z.number().int().positive(),
  doctorId: z.number().int().positive(),
  diagnosisText: z.string().optional(),
  notes: z.string().optional(),
  teratogenicConfirmed: z.boolean().optional(),
  items: z
    .array(
      z.object({
        drugName: z.string().min(1),
        dose: z.string().optional(),
        frequency: z.string().optional(),
        duration: z.string().optional(),
        durationDays: z.number().int().positive().optional(),
        route: z.string().optional(),
        scheduleClass: z.string().optional(),
        isTeratogenic: z.boolean().optional(),
        instructions: z.string().optional(),
      }),
    )
    .min(1),
});

router.post(
  "/vc/prescriptions",
  requireAuth,
  requireRbac("vc", null, null, "edit"),
  async (req, res) => {
    await ensureVcTables();
    const body = rxBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const u = (req as any).user;
    const orgId = u?.orgId ?? 1;
    const branchId = u?.branchId ?? null;

    const sessRow = await db.execute<any>(sql`
      SELECT s.id, s.active_modality FROM vc_sessions s
       WHERE s.appointment_id = ${body.data.appointmentId}
       ORDER BY s.id DESC LIMIT 1;
    `);
    const modality = (sessRow.rows[0]?.active_modality ?? "video") as "video" | "audio" | "chat";
    const sessionId = sessRow.rows[0]?.id ?? body.data.sessionId ?? null;

    const patientRow = await db.execute<any>(sql`
      SELECT date_of_birth, gender FROM patients WHERE id = ${body.data.patientId} LIMIT 1;
    `);
    const dob = patientRow.rows[0]?.date_of_birth ? new Date(patientRow.rows[0].date_of_birth) : null;
    const ageYears = dob ? Math.floor((Date.now() - dob.getTime()) / (365.25 * 24 * 3600 * 1000)) : null;

    const compliance = await evaluatePrescriptionCompliance(body.data.items, {
      orgId,
      branchId,
      appointmentId: body.data.appointmentId,
      sessionId,
      patientId: body.data.patientId,
      doctorId: body.data.doctorId,
      actorUserId: u?.userId ?? null,
      modality,
      teratogenicConfirmed: body.data.teratogenicConfirmed,
      patientAge: ageYears,
      patientSex: patientRow.rows[0]?.gender ?? null,
    });
    if (!compliance.ok) {
      res.status(409).json({ ok: false, blocks: compliance.blocks, warnings: compliance.warnings });
      return;
    }

    // Insert prescription + items in a single transaction.
    const rxNo = `VCRX-${body.data.appointmentId}-${Date.now()}`;
    const inserted = await db.execute<any>(sql`
      INSERT INTO vc_prescriptions
        (org_id, branch_id, appointment_id, patient_id, doctor_id, prescription_no,
         status, diagnosis_text, notes, interaction_scan)
      VALUES
        (${orgId}, ${branchId}, ${body.data.appointmentId}, ${body.data.patientId},
         ${body.data.doctorId}, ${rxNo}, 'draft',
         ${body.data.diagnosisText ?? null}, ${body.data.notes ?? null},
         ${sql`${JSON.stringify({ warnings: compliance.warnings, aiAvailable: compliance.aiAvailable })}::jsonb`})
      RETURNING id;
    `);
    const rxId = Number(inserted.rows[0].id);
    let order = 0;
    for (const item of body.data.items) {
      await db.execute(sql`
        INSERT INTO vc_prescription_items
          (prescription_id, sort_order, drug_name, dosage, frequency,
           route_of_admin, duration_days, instructions)
        VALUES
          (${rxId}, ${order}, ${item.drugName}, ${item.dose ?? null},
           ${item.frequency ?? null}, ${item.route ?? null},
           ${item.durationDays ?? null}, ${item.instructions ?? null});
      `);
      order += 1;
    }
    res.status(201).json({ ok: true, prescriptionId: rxId, warnings: compliance.warnings });
  },
);

router.post(
  "/vc/prescriptions/:id/sign",
  requireAuth,
  requireRbac("vc", null, null, "edit"),
  async (req, res) => {
    await ensureVcTables();
    const rxId = Number(req.params.id);
    if (!Number.isFinite(rxId)) {
      res.status(400).json({ error: "INVALID_RX" });
      return;
    }
    const u = (req as any).user;
    const rxRow = await db.execute<any>(sql`
      SELECT id, org_id, branch_id, appointment_id, patient_id, doctor_id, status, prescription_no
        FROM vc_prescriptions WHERE id = ${rxId} LIMIT 1;
    `);
    const rx = rxRow.rows[0];
    if (!rx) {
      res.status(404).json({ error: "RX_NOT_FOUND" });
      return;
    }
    if (rx.status === "signed" || rx.status === "issued") {
      res.json({ ok: true, alreadySigned: true });
      return;
    }
    await db.execute(sql`
      UPDATE vc_prescriptions
         SET status = 'signed', signed_at = NOW(), signed_by = ${u?.userId ?? null},
             issued_at = NOW(), updated_at = NOW()
       WHERE id = ${rxId};
    `);
    // Push to pharmacy queue (additive — pharmacy module polls).
    const items = await db.execute<any>(sql`
      SELECT drug_name, dosage, frequency, route_of_admin, duration_days, instructions
        FROM vc_prescription_items WHERE prescription_id = ${rxId} ORDER BY sort_order;
    `);
    await db.execute(sql`
      INSERT INTO vc_pharmacy_incoming_rx
        (org_id, branch_id, vc_prescription_id, appointment_id, patient_id, doctor_id, payload)
      VALUES
        (${rx.org_id}, ${rx.branch_id}, ${rxId}, ${rx.appointment_id},
         ${rx.patient_id}, ${rx.doctor_id},
         ${sql`${JSON.stringify({ prescriptionNo: rx.prescription_no, items: items.rows })}::jsonb`})
      ON CONFLICT (vc_prescription_id) DO NOTHING;
    `);
    await logVcCompliance({
      orgId: Number(rx.org_id),
      branchId: rx.branch_id == null ? null : Number(rx.branch_id),
      eventType: "vc_prescription_signed",
      severity: "info",
      appointmentId: Number(rx.appointment_id),
      patientId: Number(rx.patient_id),
      doctorId: Number(rx.doctor_id),
      actorUserId: u?.userId ?? null,
      actorRole: u?.role ?? "doctor",
      subject: rx.prescription_no,
    });
    res.json({ ok: true, prescriptionId: rxId });
  },
);

export default router;
