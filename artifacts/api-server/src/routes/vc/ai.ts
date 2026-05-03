/**
 * In-call AI route surface (Task #960):
 *   POST /vc/ai/drug-interaction      — live drug-drug check
 *   GET  /vc/ai/icd10-suggest?q=...   — ICD-10 dropdown autosuggest
 *   POST /vc/ai/differentials/:appointmentId — on-demand differentials
 *   POST /vc/ai/analyse-image         — describe uploaded triage image
 *
 * All routes go through `vcAiService` (not raw axios). All routes
 * require auth + RBAC for the `vc` module. Override-with-reason on
 * the drug-interaction endpoint persists to vc_compliance_log so the
 * audit trail captures the dismissal.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { vcAiService } from "../../services/vc/ai-service";
import { logVcCompliance } from "../../services/vc/complianceLog";
import { ensureVcTables } from "../../services/vc/bootstrap";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, isBranchAllowed } from "../../lib/branch-scope";

const router = Router();

const drugInteractionBody = z.object({
  appointmentId: z.number().int().positive(),
  sessionId: z.number().int().positive().optional(),
  currentMedications: z.array(z.object({ name: z.string().min(1), dose: z.string().optional() })),
  proposedPrescriptions: z.array(z.object({ name: z.string().min(1), dose: z.string().optional() })),
  patientAllergies: z.array(z.string()).optional(),
});

router.post(
  "/vc/ai/drug-interaction",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const body = drugInteractionBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const orgId = (req as any).user?.orgId ?? 1;
    const out = await vcAiService.checkDrugInteractions(
      {
        currentMedications: body.data.currentMedications,
        proposedPrescriptions: body.data.proposedPrescriptions,
        patientAllergies: body.data.patientAllergies,
      },
      {
        orgId,
        branchId: (req as any).user?.branchId ?? null,
        appointmentId: body.data.appointmentId,
        sessionId: body.data.sessionId ?? null,
        invokedBy: (req as any).user?.userId,
      },
    );
    if (!out.success) {
      res.status(503).json({ ok: false, error: out.message ?? "ai_unavailable" });
      return;
    }
    res.json({ ok: true, result: out.data });
  },
);

const dismissBody = z.object({
  appointmentId: z.number().int().positive(),
  sessionId: z.number().int().positive().optional(),
  drugName: z.string().min(1),
  warning: z.string().min(1),
  reason: z.string().min(3),
});
router.post(
  "/vc/ai/drug-interaction/dismiss",
  requireAuth,
  requireRbac("vc", null, null, "edit"),
  async (req, res) => {
    await ensureVcTables();
    const body = dismissBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const u = (req as any).user;
    await logVcCompliance({
      orgId: u?.orgId ?? 1,
      branchId: u?.branchId ?? null,
      eventType: "vc_drug_interaction_dismissed",
      severity: "warning",
      appointmentId: body.data.appointmentId,
      sessionId: body.data.sessionId ?? null,
      actorUserId: u?.userId ?? null,
      actorRole: u?.role ?? "doctor",
      subject: body.data.drugName,
      description: body.data.reason,
      meta: { warning: body.data.warning },
    });
    res.json({ ok: true });
  },
);

router.get(
  "/vc/ai/icd10-suggest",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const q = String(req.query.q ?? "").trim();
    if (q.length < 2) {
      res.json({ ok: true, suggestions: [] });
      return;
    }
    const out = await vcAiService.suggestIcd10Code(
      { soapSummary: q },
      {
        orgId: (req as any).user?.orgId ?? 1,
        branchId: (req as any).user?.branchId ?? null,
        invokedBy: (req as any).user?.userId,
      },
    );
    if (!out.success) {
      // Soft fallback so the dropdown shows something even when AI
      // is down — caller can still type free-text.
      res.json({ ok: false, suggestions: [], error: out.message });
      return;
    }
    // Flatten primary + secondary into a single suggestions list for
    // the dropdown UI; the doctor picks one and the form stores
    // {code, description}.
    const data = out.data;
    const suggestions = data
      ? [data.primary, ...(data.secondary ?? [])].filter(Boolean).map((s) => ({
          code: s.code,
          description: s.description,
          confidence: s.confidence,
        }))
      : [];
    res.json({ ok: true, suggestions, needsDoctorReview: data?.needs_doctor_review ?? false });
  },
);

router.post(
  "/vc/ai/differentials/:appointmentId",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const apptId = Number(req.params.appointmentId);
    if (!Number.isFinite(apptId) || apptId <= 0) {
      res.status(400).json({ error: "INVALID_APPOINTMENT" });
      return;
    }
    const body = z
      .object({
        soapSummary: z.string().min(1),
        vitals: z.record(z.unknown()).optional(),
        doctorImpression: z.string().optional(),
      })
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const out = await vcAiService.generateDifferentialDiagnosis(body.data, {
      orgId: (req as any).user?.orgId ?? 1,
      branchId: (req as any).user?.branchId ?? null,
      appointmentId: apptId,
      invokedBy: (req as any).user?.userId,
    });
    if (!out.success) {
      res.status(503).json({ ok: false, error: out.message });
      return;
    }
    res.json({ ok: true, result: out.data });
  },
);

const analyseImageBody = z.object({
  appointmentId: z.number().int().positive(),
  imageBase64: z.string().min(8),
  imageMime: z.string().optional(),
  imageFilename: z.string().optional(),
  bodyRegion: z.string().optional(),
  triageFormId: z.number().int().positive().optional(),
});
router.post(
  "/vc/ai/analyse-image",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const body = analyseImageBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.message });
      return;
    }
    const out = await vcAiService.analyseUploadedMedicalImage(
      {
        imageBase64: body.data.imageBase64,
        imageMime: body.data.imageMime,
        imageFilename: body.data.imageFilename,
        bodyRegion: body.data.bodyRegion,
      },
      {
        orgId: (req as any).user?.orgId ?? 1,
        branchId: (req as any).user?.branchId ?? null,
        appointmentId: body.data.appointmentId,
        invokedBy: (req as any).user?.userId,
      },
    );
    if (!out.success) {
      res.status(503).json({ ok: false, error: out.message });
      return;
    }
    if (body.data.triageFormId && out.data) {
      // Cache so the doctor's pre-call panel doesn't re-call AI.
      const { db } = await import("@workspace/db");
      const { sql } = await import("drizzle-orm");
      await db.execute(sql`
        UPDATE vc_triage_forms
           SET ai_image_analysis = ${sql`${JSON.stringify(out.data)}::jsonb`},
               updated_at = NOW()
         WHERE id = ${body.data.triageFormId};
      `);
    }
    res.json({ ok: true, result: out.data });
  },
);

/**
 * Patient pre-brief on demand.
 *
 * POST /vc/ai/patient-brief/:appointmentId
 *
 * Returns a 4–6 line context brief for the doctor when they open an
 * appointment card. Cached in `vc_ai_prebrief_cache` for 1 hour to
 * keep the doctor UI snappy and the AI cost bounded. Context bundles
 * the last 5 OPD visits, current medications + allergies + chronic
 * conditions, and recent abnormal lab flags.
 */
router.post(
  "/vc/ai/patient-brief/:appointmentId",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const appointmentId = Number(req.params.appointmentId);
    if (!Number.isFinite(appointmentId) || appointmentId <= 0) {
      res.status(400).json({ ok: false, error: "bad_appointment_id" });
      return;
    }
    const u = (req as any).user;
    const orgId = Number(u?.orgId ?? 1);
    try {
      // Cache hit?
      const hit = await db.execute(sql`
        SELECT brief, generated_at FROM vc_ai_prebrief_cache
         WHERE appointment_id = ${appointmentId}
           AND expires_at > NOW()
         LIMIT 1
      `);
      const cachedRow = (hit as any).rows[0];
      if (cachedRow) {
        res.json({ ok: true, cached: true, generatedAt: cachedRow.generated_at, brief: cachedRow.brief });
        return;
      }

      // Resolve appointment + branch authorization.
      const apptRes = await db.execute(sql`
        SELECT a.id, a.org_id, a.branch_id, a.patient_id, a.doctor_id,
               a.reason_text,
               t.chief_complaint, t.symptoms, t.allergies, t.current_medications,
               t.past_history, t.ai_summary
          FROM vc_appointments a
          LEFT JOIN vc_triage_forms t ON t.id = a.triage_form_id
         WHERE a.id = ${appointmentId} AND a.org_id = ${orgId}
         LIMIT 1
      `);
      const appt = (apptRes as any).rows[0];
      if (!appt) {
        res.status(404).json({ ok: false, error: "appointment_not_found" });
        return;
      }
      // Branch scope: validate the appointment's branch against the
      // caller's `req.allowedBranchIds` via the shared helper. Fails
      // closed for empty scopes (no-branch non-admin users).
      const apptBranch = appt.branch_id != null ? Number(appt.branch_id) : null;
      if (!isBranchAllowed(resolveRequestBranchScope(req), apptBranch)) {
        res.status(403).json({ ok: false, error: "branch_access_denied" });
        return;
      }

      // Last 5 OPD visits.
      const opdRes = await db.execute(sql`
        SELECT id, visit_date, chief_complaint, diagnosis, notes
          FROM opd_visits
         WHERE patient_id = ${appt.patient_id}
         ORDER BY visit_date DESC
         LIMIT 5
      `);
      // Last VC clinical note (if any).
      const noteRes = await db.execute(sql`
        SELECT cn.summary FROM vc_clinical_notes cn
          JOIN vc_appointments a2 ON a2.id = cn.appointment_id
         WHERE a2.patient_id = ${appt.patient_id}
           AND cn.appointment_id <> ${appt.id}
         ORDER BY cn.created_at DESC LIMIT 1
      `);
      // Recent abnormal lab flags (last 90 days).
      const labRes = await db.execute(sql`
        SELECT id, test_name, abnormal_flag, reported_at
          FROM lab_reports
         WHERE patient_id = ${appt.patient_id}
           AND reported_at >= NOW() - INTERVAL '90 days'
           AND COALESCE(abnormal_flag, '') <> ''
         ORDER BY reported_at DESC LIMIT 10
      `);

      const meds: string[] = Array.isArray(appt.current_medications)
        ? appt.current_medications.map((m: any) => (typeof m === "string" ? m : m?.name)).filter(Boolean)
        : [];
      const allergies: string[] = Array.isArray(appt.allergies)
        ? appt.allergies.map((a: any) => (typeof a === "string" ? a : a?.name)).filter(Boolean)
        : [];
      const past = appt.past_history;
      const chronic: string[] = Array.isArray(past)
        ? past.map((c: any) => (typeof c === "string" ? c : c?.condition ?? c?.name)).filter(Boolean)
        : (typeof past === "string" ? [past] : []);
      const opdSummary = (opdRes as any).rows
        .map((v: any) => {
          const d = v.visit_date ? new Date(v.visit_date).toISOString().slice(0, 10) : "";
          return `${d}: ${v.diagnosis ?? v.chief_complaint ?? "visit"}`;
        })
        .join("; ")
        .slice(0, 2000);
      const recentHistory = [
        appt.ai_summary,
        opdSummary,
        appt.chief_complaint,
        appt.reason_text,
      ].filter(Boolean).join(" | ").slice(0, 4000) || "No prior history available.";
      const labFlags: string[] = (labRes as any).rows.map((l: any) =>
        `${l.test_name} [${l.abnormal_flag}]`
      );
      const lastVisitNotes = (noteRes as any).rows[0]?.summary
        ?? (opdRes as any).rows[0]?.notes
        ?? null;

      // The pre-brief input is a plain prompt-context bag — fold the
      // expanded clinical context (chronic conditions + recent
      // abnormal lab flags) into the recent-history summary so we
      // don't depend on an out-of-band schema extension.
      const contextSections = [
        recentHistory,
        chronic.length ? `Chronic conditions: ${chronic.join(", ")}` : null,
        labFlags.length ? `Recent abnormal labs (90d): ${labFlags.join(", ")}` : null,
      ].filter(Boolean).join(" | ").slice(0, 4000);
      const out = await vcAiService.generatePatientContextBrief(
        {
          recentHistorySummary: contextSections,
          activeMedications: meds.slice(0, 25),
          allergies: allergies.slice(0, 25),
          lastVisitNotes: lastVisitNotes ? String(lastVisitNotes).slice(0, 2000) : undefined,
        },
        {
          orgId,
          branchId: appt.branch_id ?? null,
          appointmentId,
          patientId: appt.patient_id,
          doctorId: appt.doctor_id,
          invokedBy: u?.userId,
        },
      );
      if (!out.success) {
        res.status(503).json({ ok: false, error: out.message ?? "ai_unavailable" });
        return;
      }

      // Persist into cache (1h TTL, upsert).
      await db.execute(sql`
        INSERT INTO vc_ai_prebrief_cache
          (appointment_id, org_id, brief, generated_at, expires_at)
        VALUES
          (${appointmentId}, ${orgId},
           ${JSON.stringify(out.data)}::jsonb,
           NOW(), NOW() + INTERVAL '1 hour')
        ON CONFLICT (appointment_id) DO UPDATE
          SET brief = EXCLUDED.brief,
              generated_at = EXCLUDED.generated_at,
              expires_at = EXCLUDED.expires_at
      `);

      res.json({ ok: true, cached: false, generatedAt: new Date().toISOString(), brief: out.data });
    } catch (e) {
      req.log?.error?.({ err: e }, "vc patient-brief failed");
      res.status(500).json({ ok: false, error: "patient_brief_failed" });
    }
  },
);

export default router;
