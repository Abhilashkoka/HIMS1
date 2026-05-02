/**
 * VC triage router — patient-facing pre-consult triage form submission.
 *
 * Public endpoint authenticated solely by the appointment's
 * `joinToken`. Patients submit through the join link they receive in
 * the booking confirmation email/SMS, before they reach the live room.
 *
 * The route writes the triage form synchronously so the patient sees
 * an instant 201 + their triage form id, then fires
 * `vcAiService.analyseTriageRisk` in the background. The AI write-back
 * updates `vc_triage_forms.ai_summary/ai_urgency` and
 * `vc_appointments.ai_triage_flag` so the doctor's pre-consult view
 * sees the colour-coded urgency without an extra round-trip.
 *
 * Public endpoints intentionally bypass `requireAuth` and the VC
 * feature guard — those gates are owned by the join_token itself.
 * Mount the router on the bare app (not under the VC guard).
 */
import { Router } from "express";
import { z } from "zod";
import { db, vcTriageFormsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import {
  getAppointmentByJoinToken,
  attachTriageFormId,
  setAppointmentAiTriageFlag,
} from "../../services/vc/appointments";
import { vcAiService } from "../../services/vc/ai-service";
import {
  ensureModuleTogglesTable,
  resolveModuleEnabled,
} from "../../services/module-toggles";

const router = Router();

/**
 * VC addon gate for public token endpoints.
 *
 * `vcFeatureGuard` (mounted on `/api/vc/*`) intentionally no-ops when
 * there is no Bearer token, since auth itself is owned by per-route
 * middleware. That's correct for the auth'd surface — but the public
 * triage / consent endpoints have NO bearer token and are gated only
 * by the join_token. Without this helper the addon-disabled state of
 * an org would not be enforced for unauthenticated patient submissions
 * that happen to know a join token.
 *
 * Resolves org/branch from the appointment row referenced by the
 * join_token (the only authenticated identity those endpoints have)
 * and returns true only when the VC module is enabled at both the
 * org level AND the appointment's branch.
 */
async function vcAddonEnabledForAppointment(
  orgId: number,
  branchId: number | null,
): Promise<boolean> {
  await ensureModuleTogglesTable();
  if (!(await resolveModuleEnabled(orgId, null, "vc"))) return false;
  if (branchId != null && !(await resolveModuleEnabled(orgId, branchId, "vc"))) return false;
  return true;
}

const triageBody = z.object({
  symptoms: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        severity: z.enum(["mild", "moderate", "severe"]).optional(),
        durationDays: z.number().int().min(0).max(365).optional(),
      }),
    )
    .max(40)
    .optional(),
  vitals: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  chiefComplaint: z.string().min(1).max(4000),
  durationText: z.string().max(100).optional(),
  allergies: z.array(z.string().max(120)).max(40).optional(),
  currentMedications: z.array(z.string().max(200)).max(60).optional(),
  pastHistory: z.string().max(4000).optional(),
  attachmentUrls: z.array(z.string().url()).max(10).optional(),
});

router.post("/vc/triage/:joinToken", async (req, res) => {
  const token = req.params["joinToken"];
  if (!token || token.length < 16 || token.length > 80) {
    res.status(400).json({ code: "INVALID_TOKEN" });
    return;
  }
  const appt = await getAppointmentByJoinToken(token);
  if (!appt) {
    res.status(404).json({ code: "APPOINTMENT_NOT_FOUND" });
    return;
  }
  if (appt.joinTokenExpiresAt && appt.joinTokenExpiresAt.getTime() < Date.now()) {
    res.status(410).json({ code: "TOKEN_EXPIRED" });
    return;
  }
  if (["cancelled", "completed", "no_show"].includes(appt.status)) {
    res.status(409).json({ code: "APPOINTMENT_NOT_ACCEPTING_TRIAGE" });
    return;
  }
  if (!(await vcAddonEnabledForAppointment(appt.orgId, appt.branchId ?? null))) {
    res.status(403).json({ code: "VC_MODULE_DISABLED" });
    return;
  }
  const parsed = triageBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
    return;
  }

  // If the patient has already submitted a triage form for this
  // appointment, update it in place rather than inserting a new row —
  // the unique-style "one form per appointment" contract is enforced
  // at the application layer for now.
  const existing = await db
    .select({ id: vcTriageFormsTable.id })
    .from(vcTriageFormsTable)
    .where(
      and(
        eq(vcTriageFormsTable.appointmentId, appt.id),
        eq(vcTriageFormsTable.patientId, appt.patientId),
      ),
    )
    .limit(1);

  let formId: number;
  if (existing.length > 0) {
    formId = existing[0]!.id;
    await db
      .update(vcTriageFormsTable)
      .set({
        symptoms: parsed.data.symptoms ?? [],
        vitals: parsed.data.vitals ?? null,
        chiefComplaint: parsed.data.chiefComplaint,
        durationText: parsed.data.durationText ?? null,
        allergies: parsed.data.allergies ?? null,
        currentMedications: parsed.data.currentMedications ?? null,
        pastHistory: parsed.data.pastHistory ?? null,
        attachmentUrls: parsed.data.attachmentUrls ?? [],
        submittedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(vcTriageFormsTable.id, formId));
  } else {
    const [row] = await db
      .insert(vcTriageFormsTable)
      .values({
        orgId: appt.orgId,
        branchId: appt.branchId ?? null,
        appointmentId: appt.id,
        patientId: appt.patientId,
        symptoms: parsed.data.symptoms ?? [],
        vitals: parsed.data.vitals ?? null,
        chiefComplaint: parsed.data.chiefComplaint,
        durationText: parsed.data.durationText ?? null,
        allergies: parsed.data.allergies ?? null,
        currentMedications: parsed.data.currentMedications ?? null,
        pastHistory: parsed.data.pastHistory ?? null,
        attachmentUrls: parsed.data.attachmentUrls ?? [],
      })
      .returning({ id: vcTriageFormsTable.id });
    formId = row!.id;
    await attachTriageFormId(appt.orgId, appt.id, formId);
  }

  // Fire-and-forget AI triage. Toggle-disabled / failure paths are
  // already handled inside vcAiService — we just guard against unhandled
  // promise rejections.
  void runTriageAi(appt.orgId, appt.id, formId, parsed.data).catch((e) => {
    // eslint-disable-next-line no-console
    console.error("[VC Triage] AI triage write-back failed:", e);
  });

  res.status(201).json({ triageFormId: formId, appointmentId: appt.id });
});

async function runTriageAi(
  orgId: number,
  appointmentId: number,
  triageFormId: number,
  triage: z.infer<typeof triageBody>,
): Promise<void> {
  const result = await vcAiService.analyseTriageRisk(
    {
      chiefComplaint: triage.chiefComplaint,
      vitals: triage.vitals,
    },
    {
      orgId,
      appointmentId,
    },
  );
  if (!result.success) return;
  const data = result.data as { risk_level: string; rationale?: string };
  // Persist on the triage form (rich) AND mirror onto the appointment
  // (so the admin list can colour-code without a JOIN).
  await db
    .update(vcTriageFormsTable)
    .set({
      aiSummary: data.rationale ?? null,
      aiUrgency: data.risk_level,
      updatedAt: new Date(),
    })
    .where(eq(vcTriageFormsTable.id, triageFormId));
  await setAppointmentAiTriageFlag(orgId, appointmentId, data.risk_level);
}

export default router;
