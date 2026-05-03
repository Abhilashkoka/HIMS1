/**
 * VC post-session AI pipeline (Task #960).
 *
 * Subscribes to `vc.session.completed` (emitted by `endSession()` on
 * the canonical scheduled→…→completed transition) and orchestrates
 * the post-call AI fan-out.
 *
 * Pipeline steps, all idempotent (each gated by a status column on
 * the session/appointment row, only run on NULL/'failed'):
 *
 *   1. SOAP draft  — read transcript_text from vc_clinical_notes,
 *      call vcAiService.generateSoapNotes, write back into the
 *      clinical-notes row, mark vc_sessions.medgemma_soap_status.
 *      MedASR-fail → blank template; SOAP-fail → keep raw transcript.
 *
 *   2. Patient summary PDF — only after the doctor has signed the
 *      SOAP draft (vc_appointments.ai_soap_confirmed = TRUE).
 *      Generates English PDF; if patient.preferred_language is set
 *      and != 'en', also generates a translated copy in the same PDF.
 *      Enqueues an email notification with the PDF link.
 *
 *   3. Follow-up letter — short text body queued as a notification.
 *
 * Steps 2 + 3 are kicked off both at session-completed (for orgs
 * that auto-confirm the SOAP) AND from the explicit
 * `POST /vc/sessions/:id/sign-soap` route (which calls
 * `runSummaryAndFollowup` directly).
 *
 * Errors in any one step are logged + recorded in
 * vc_compliance_log; they do NOT poison sibling steps. The pipeline
 * is best-effort: failures are recoverable by re-emitting the event
 * or by manual retry endpoints.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import emitter from "../../realtime/realtimeEmitter";
import { ensureVcTables } from "./bootstrap";
import { vcAiService } from "./ai-service";
import { logVcCompliance } from "./complianceLog";
import { generatePatientSummaryPdf, generateFollowupLetterPdf } from "./aiPdf";
import { enqueueNotification } from "./notifications";

export interface SessionCompletedPayload {
  sessionId: number;
  orgId: number;
  branchId: number | null;
  appointmentId: number;
}

let listenerRegistered = false;

/**
 * Idempotent CAS on a status column. Returns true if we won the
 * lock (status was NULL/'failed' and is now 'in_progress'), false
 * if another worker already owns it (status='in_progress' or
 * 'completed'). Caller must finish with `setStatus`.
 */
async function tryClaimStatus(
  table: "vc_sessions" | "vc_appointments",
  column: string,
  id: number,
): Promise<boolean> {
  const r = await db.execute<{ updated: number }>(sql`
    UPDATE ${sql.raw(table)}
       SET ${sql.raw(column)} = 'in_progress', updated_at = NOW()
     WHERE id = ${id}
       AND (${sql.raw(column)} IS NULL OR ${sql.raw(column)} = 'failed')
     RETURNING 1 AS updated;
  `);
  return r.rows.length > 0;
}

async function setStatus(
  table: "vc_sessions" | "vc_appointments",
  column: string,
  id: number,
  value: "completed" | "failed" | "pending",
): Promise<void> {
  await db.execute(sql`
    UPDATE ${sql.raw(table)}
       SET ${sql.raw(column)} = ${value}, updated_at = NOW()
     WHERE id = ${id};
  `);
}

interface ApptCtx {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  sessionId: number;
  patientId: number;
  doctorId: number;
  patientName: string;
  doctorName: string;
  preferredLanguage: string | null;
  visitDate: Date;
  modality: string;
}

async function loadApptCtx(p: SessionCompletedPayload): Promise<ApptCtx | null> {
  const r = await db.execute<any>(sql`
    SELECT a.id AS appointment_id, a.org_id, a.branch_id, a.patient_id, a.doctor_id,
           a.scheduled_at,
           s.id AS session_id, s.active_modality,
           p.first_name, p.last_name,
           COALESCE(p.preferred_language, NULL) AS preferred_language,
           d.first_name AS d_first, d.last_name AS d_last
      FROM vc_appointments a
      JOIN vc_sessions s ON s.id = ${p.sessionId}
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN doctors d ON d.id = a.doctor_id
     WHERE a.id = ${p.appointmentId}
     LIMIT 1;
  `);
  const row = r.rows[0];
  if (!row) return null;
  return {
    orgId: Number(row.org_id),
    branchId: row.branch_id == null ? null : Number(row.branch_id),
    appointmentId: Number(row.appointment_id),
    sessionId: Number(row.session_id),
    patientId: Number(row.patient_id),
    doctorId: Number(row.doctor_id),
    patientName: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || "Patient",
    doctorName: `${row.d_first ?? ""} ${row.d_last ?? ""}`.trim() || "Doctor",
    preferredLanguage: row.preferred_language ?? null,
    visitDate: row.scheduled_at ? new Date(row.scheduled_at) : new Date(),
    modality: String(row.active_modality ?? "video"),
  };
}

/**
 * Step 1 — SOAP draft from transcript. Idempotent on
 * vc_sessions.medgemma_soap_status.
 *
 * Failure modes:
 *  - transcript_text is null/empty (MedASR didn't run): write a blank
 *    SOAP template and mark the row source='ai_blank'. This is the
 *    "MedASR-fail" branch the test suite asserts.
 *  - vcAiService.generateSoapNotes returns ok=false: keep the
 *    transcript_text in `subjective`, mark status 'failed'. This is
 *    the "SOAP-fail" branch.
 */
export async function runSoapDraftStep(p: SessionCompletedPayload): Promise<void> {
  const claimed = await tryClaimStatus("vc_sessions", "medgemma_soap_status", p.sessionId);
  if (!claimed) return;
  try {
    const ctx = await loadApptCtx(p);
    if (!ctx) {
      await setStatus("vc_sessions", "medgemma_soap_status", p.sessionId, "failed");
      return;
    }
    // Read existing clinical note (created by MedASR worker) or
    // create a new draft row.
    const noteRow = await db.execute<any>(sql`
      SELECT id, transcript_text FROM vc_clinical_notes
       WHERE appointment_id = ${ctx.appointmentId}
       ORDER BY id DESC LIMIT 1;
    `);
    const transcript = String(noteRow.rows[0]?.transcript_text ?? "").trim();

    if (transcript.length === 0) {
      // MedASR-fail: blank template path.
      await db.execute(sql`
        INSERT INTO vc_clinical_notes
          (org_id, branch_id, appointment_id, session_id, patient_id, doctor_id,
           subjective, objective, assessment, plan, source, status)
        VALUES
          (${ctx.orgId}, ${ctx.branchId}, ${ctx.appointmentId}, ${ctx.sessionId},
           ${ctx.patientId}, ${ctx.doctorId}, '', '', '', '', 'ai_blank', 'draft')
        ON CONFLICT DO NOTHING;
      `);
      await setStatus("vc_sessions", "medgemma_soap_status", p.sessionId, "failed");
      await logVcCompliance({
        orgId: ctx.orgId,
        branchId: ctx.branchId,
        eventType: "vc_soap_draft_blank",
        severity: "warning",
        appointmentId: ctx.appointmentId,
        sessionId: ctx.sessionId,
        patientId: ctx.patientId,
        doctorId: ctx.doctorId,
        description: "MedASR transcript missing; blank SOAP template created",
      });
      return;
    }

    const out = await vcAiService.generateSoapNotes(
      { transcript },
      {
        orgId: ctx.orgId,
        branchId: ctx.branchId,
        appointmentId: ctx.appointmentId,
        sessionId: ctx.sessionId,
        patientId: ctx.patientId,
        doctorId: ctx.doctorId,
      },
    );

    if (!out.success || !out.data) {
      // SOAP-fail: keep raw transcript in subjective, status failed.
      if (noteRow.rows[0]?.id) {
        await db.execute(sql`
          UPDATE vc_clinical_notes
             SET subjective = ${transcript}, source = 'ai_failed', updated_at = NOW()
           WHERE id = ${noteRow.rows[0].id};
        `);
      } else {
        await db.execute(sql`
          INSERT INTO vc_clinical_notes
            (org_id, branch_id, appointment_id, session_id, patient_id, doctor_id,
             subjective, source, status, transcript_text)
          VALUES
            (${ctx.orgId}, ${ctx.branchId}, ${ctx.appointmentId}, ${ctx.sessionId},
             ${ctx.patientId}, ${ctx.doctorId}, ${transcript}, 'ai_failed', 'draft', ${transcript});
        `);
      }
      await setStatus("vc_sessions", "medgemma_soap_status", p.sessionId, "failed");
      return;
    }

    const v = out.data;
    const diagnosisCodes = (v.diagnosis_codes ?? []).map((c) => ({ code: c }));
    if (noteRow.rows[0]?.id) {
      await db.execute(sql`
        UPDATE vc_clinical_notes
           SET subjective = ${v.subjective ?? ""},
               objective  = ${v.objective ?? ""},
               assessment = ${v.assessment ?? ""},
               plan       = ${v.plan ?? ""},
               diagnosis_codes = ${sql`${JSON.stringify(diagnosisCodes)}::jsonb`},
               source = 'ai_drafted',
               updated_at = NOW()
         WHERE id = ${noteRow.rows[0].id};
      `);
    } else {
      await db.execute(sql`
        INSERT INTO vc_clinical_notes
          (org_id, branch_id, appointment_id, session_id, patient_id, doctor_id,
           subjective, objective, assessment, plan, diagnosis_codes,
           source, status, transcript_text)
        VALUES
          (${ctx.orgId}, ${ctx.branchId}, ${ctx.appointmentId}, ${ctx.sessionId},
           ${ctx.patientId}, ${ctx.doctorId},
           ${v.subjective ?? ""}, ${v.objective ?? ""},
           ${v.assessment ?? ""}, ${v.plan ?? ""},
           ${sql`${JSON.stringify(diagnosisCodes)}::jsonb`},
           'ai_drafted', 'draft', ${transcript});
      `);
    }
    await setStatus("vc_sessions", "medgemma_soap_status", p.sessionId, "completed");
  } catch (e) {
    console.error("[vc/postSession] SOAP step failed:", e);
    await setStatus("vc_sessions", "medgemma_soap_status", p.sessionId, "failed");
  }
}

/**
 * Steps 2 + 3 — patient summary PDF + follow-up letter. Only fires
 * when the doctor has signed the SOAP draft. Each step has its own
 * status column so a partial failure doesn't block the sibling.
 */
export async function runSummaryAndFollowup(appointmentId: number): Promise<void> {
  // Confirm SOAP is signed.
  const apptRow = await db.execute<any>(sql`
    SELECT a.id, a.org_id, a.branch_id, a.patient_id, a.doctor_id, a.scheduled_at,
           a.ai_soap_confirmed, a.ai_summary_status, a.ai_followup_letter_status,
           p.first_name, p.last_name, p.email, p.phone, p.preferred_language,
           d.first_name AS d_first, d.last_name AS d_last,
           s.id AS session_id, s.active_modality
      FROM vc_appointments a
      LEFT JOIN patients p ON p.id = a.patient_id
      LEFT JOIN doctors d ON d.id = a.doctor_id
      LEFT JOIN vc_sessions s ON s.appointment_id = a.id
     WHERE a.id = ${appointmentId}
     ORDER BY s.id DESC
     LIMIT 1;
  `);
  const row = apptRow.rows[0];
  if (!row || row.ai_soap_confirmed !== true) return;

  const orgId = Number(row.org_id);
  const branchId = row.branch_id == null ? null : Number(row.branch_id);
  const patientId = Number(row.patient_id);
  const doctorId = Number(row.doctor_id);
  const sessionId = row.session_id == null ? null : Number(row.session_id);
  const patientName = `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim() || "Patient";
  const doctorName = `${row.d_first ?? ""} ${row.d_last ?? ""}`.trim() || "Doctor";
  const visitDate = row.scheduled_at ? new Date(row.scheduled_at) : new Date();
  const preferredLanguage: string | null = row.preferred_language ?? null;

  const noteRow = await db.execute<any>(sql`
    SELECT subjective, objective, assessment, plan
      FROM vc_clinical_notes
     WHERE appointment_id = ${appointmentId}
     ORDER BY id DESC LIMIT 1;
  `);
  const note = noteRow.rows[0] ?? {};
  const consultationSummary = [note.subjective, note.objective, note.assessment, note.plan]
    .filter(Boolean)
    .join("\n\n");

  const rxRow = await db.execute<any>(sql`
    SELECT pi.drug_name, pi.dosage, pi.frequency, pi.duration_days, pi.instructions
      FROM vc_prescriptions p
      JOIN vc_prescription_items pi ON pi.prescription_id = p.id
     WHERE p.appointment_id = ${appointmentId}
       AND p.status IN ('signed', 'issued')
     ORDER BY pi.sort_order;
  `);
  const prescriptions = rxRow.rows.map((r: any) => ({
    name: String(r.drug_name),
    instructions: [r.dosage, r.frequency, r.duration_days ? `${r.duration_days} days` : null, r.instructions]
      .filter(Boolean)
      .join(" • "),
  }));

  // ── Step 2: patient summary PDF ──
  if (await tryClaimStatus("vc_appointments", "ai_summary_status", appointmentId)) {
    try {
      const out = await vcAiService.generatePatientSummary(
        { consultationSummary, prescriptions, followUpPlan: note.plan ?? "", patientName },
        { orgId, branchId, appointmentId, sessionId, patientId, doctorId },
      );
      if (!out.success || !out.data) throw new Error("patient_summary_ai_failed");
      const v = out.data;
      // Schema returns `what_we_discussed` + bullet lists; flatten to a
      // single body string for the PDF (and the translation input).
      const flatBody = [
        v.what_we_discussed,
        v.your_plan_bullets?.length ? "\nYour plan:\n• " + v.your_plan_bullets.join("\n• ") : "",
        v.when_to_seek_help?.length ? "\nWhen to seek help:\n• " + v.when_to_seek_help.join("\n• ") : "",
      ]
        .filter(Boolean)
        .join("\n");

      let translated: { language: string; greeting: string; body: string; closing: string } | null = null;
      if (preferredLanguage && preferredLanguage !== "en") {
        try {
          const tr = await vcAiService.generateMultilingualPatientSummary(
            { englishSummary: { greeting: v.greeting, body: flatBody, closing: v.closing }, targetLanguage: preferredLanguage },
            { orgId, branchId, appointmentId, sessionId, patientId, doctorId },
          );
          if (tr.success && tr.data) {
            translated = {
              language: tr.data.target_language_code,
              greeting: tr.data.translated_greeting,
              body: tr.data.translated_body,
              closing: tr.data.translated_closing,
            };
          }
        } catch (e) {
          console.warn("[vc/postSession] translation failed (non-fatal):", e);
        }
      }

      const pdf = await generatePatientSummaryPdf({
        orgId,
        appointmentId,
        patientName,
        doctorName,
        visitDate,
        greeting: v.greeting,
        body: flatBody,
        closing: v.closing,
        prescriptions,
        followUpPlan: note.plan ?? undefined,
        translated,
      });
      await db.execute(sql`
        UPDATE vc_appointments
           SET ai_summary_pdf_url = ${pdf.relativePath},
               ai_summary_status = 'completed',
               updated_at = NOW()
         WHERE id = ${appointmentId};
      `);
      // Notify patient.
      if (row.email) {
        await enqueueNotification({
          orgId,
          branchId,
          appointmentId,
          patientId,
          notificationType: "vc_patient_summary",
          channel: "email",
          recipient: String(row.email),
          templateKey: "vc_patient_summary",
          payload: { pdfUrl: pdf.relativePath, patientName, doctorName },
        }).catch((e) => console.warn("[vc/postSession] notify failed:", e));
      }
    } catch (e) {
      console.error("[vc/postSession] patient summary failed:", e);
      await setStatus("vc_appointments", "ai_summary_status", appointmentId, "failed");
      await logVcCompliance({
        orgId, branchId, eventType: "vc_summary_pdf_failed", severity: "warning",
        appointmentId, sessionId, patientId, doctorId,
        description: (e as Error).message,
      });
    }
  }

  // ── Step 3: follow-up letter ──
  if (await tryClaimStatus("vc_appointments", "ai_followup_letter_status", appointmentId)) {
    try {
      const out = await vcAiService.generateFollowUpLetter(
        {
          diagnosis: note.assessment ?? "",
          visitSummary: consultationSummary,
          doctorName,
          patientFirstName: row.first_name ?? undefined,
        },
        { orgId, branchId, appointmentId, sessionId, patientId, doctorId },
      );
      if (!out.success || !out.data) throw new Error("followup_letter_ai_failed");
      const v = out.data;
      // Strip light HTML tags so the PDF renders as plain text. This
      // is good-enough for v1 — pdfkit doesn't render HTML natively.
      const plainBody = String(v.body_html ?? "").replace(/<[^>]+>/g, "").trim();
      const pdf = await generateFollowupLetterPdf({
        orgId, appointmentId, patientName, doctorName,
        subject: v.subject, body: plainBody, signOff: "Take care,",
      });
      await setStatus("vc_appointments", "ai_followup_letter_status", appointmentId, "completed");
      if (row.email) {
        await enqueueNotification({
          orgId, branchId, appointmentId, patientId,
          notificationType: "vc_followup_letter",
          channel: "email",
          recipient: String(row.email),
          templateKey: "vc_followup_letter",
          payload: { pdfUrl: pdf.relativePath, subject: v.subject, body: plainBody },
        }).catch((e) => console.warn("[vc/postSession] followup notify failed:", e));
      }
    } catch (e) {
      console.error("[vc/postSession] followup letter failed:", e);
      await setStatus("vc_appointments", "ai_followup_letter_status", appointmentId, "failed");
    }
  }
}

/**
 * Top-level handler invoked from the realtime emitter.
 * Synchronously fires the SOAP step; downstream steps are dispatched
 * after the doctor signs the SOAP via the explicit route handler.
 */
export async function handleSessionCompleted(p: SessionCompletedPayload): Promise<void> {
  await ensureVcTables();
  await runSoapDraftStep(p);
  // Best-effort: orgs that auto-confirm SOAP can still get downstream
  // PDFs. ai_soap_confirmed defaults to FALSE so this is a no-op
  // until the doctor signs.
  await runSummaryAndFollowup(p.appointmentId);
}

/**
 * Wire the realtime listener once per process. Idempotent.
 */
export function registerPostSessionPipeline(): void {
  if (listenerRegistered) return;
  listenerRegistered = true;
  emitter.on("vc.session.completed", (payload: any) => {
    const safe: SessionCompletedPayload = {
      sessionId: Number(payload?.sessionId),
      orgId: Number(payload?.orgId),
      branchId: payload?.branchId == null ? null : Number(payload.branchId),
      appointmentId: Number(payload?.appointmentId),
    };
    if (!Number.isFinite(safe.sessionId) || !Number.isFinite(safe.appointmentId)) {
      console.warn("[vc/postSession] ignoring malformed event:", payload);
      return;
    }
    handleSessionCompleted(safe).catch((e) =>
      console.error("[vc/postSession] handler failed:", e),
    );
  });
  console.log("[vc/postSession] listener registered for vc.session.completed");
}

/**
 * Chronic-trajectory analysis. Called from the start-session route
 * when the patient has 3+ prior completed VC consults. Cached on
 * vc_appointments.ai_chronic_trajectory so the doctor's pre-call
 * panel can render it without re-calling the AI.
 */
export async function maybeRunChronicTrajectory(input: {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  patientId: number;
  doctorId: number;
  conditionName?: string;
}): Promise<void> {
  await ensureVcTables();
  const existing = await db.execute<any>(sql`
    SELECT ai_chronic_trajectory FROM vc_appointments WHERE id = ${input.appointmentId} LIMIT 1;
  `);
  if (existing.rows[0]?.ai_chronic_trajectory) return;

  const prior = await db.execute<any>(sql`
    SELECT a.scheduled_at AS date, n.subjective, n.objective, n.assessment
      FROM vc_appointments a
      LEFT JOIN vc_clinical_notes n ON n.appointment_id = a.id
     WHERE a.patient_id = ${input.patientId}
       AND a.status = 'completed'
       AND a.id <> ${input.appointmentId}
     ORDER BY a.scheduled_at DESC
     LIMIT 10;
  `);
  if (prior.rows.length < 3) return;

  const visitTimeline = prior.rows.map((r: any) => ({
    date: r.date ? new Date(r.date).toISOString().slice(0, 10) : "",
    note: [r.subjective, r.objective, r.assessment].filter(Boolean).join(" / "),
  }));

  try {
    const out = await vcAiService.analyseChronicDiseaseTrajectory(
      { conditionName: input.conditionName ?? "chronic", patientId: input.patientId, visitTimeline },
      {
        orgId: input.orgId, branchId: input.branchId,
        appointmentId: input.appointmentId, patientId: input.patientId, doctorId: input.doctorId,
      },
    );
    if (out.success && out.data) {
      await db.execute(sql`
        UPDATE vc_appointments
           SET ai_chronic_trajectory = ${sql`${JSON.stringify(out.data)}::jsonb`},
               updated_at = NOW()
         WHERE id = ${input.appointmentId};
      `);
    }
  } catch (e) {
    console.warn("[vc/postSession] chronic-trajectory failed (non-fatal):", e);
  }
}
