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

export default router;
