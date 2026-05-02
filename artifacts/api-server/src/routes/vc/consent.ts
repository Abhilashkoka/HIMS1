/**
 * VC consent router — patient-facing consent capture.
 *
 * Like the triage router, this is gated by the appointment's
 * `joinToken` (no auth header). One consent row per
 * (appointmentId, consentType) — the unique index on `vc_consents`
 * enforces this so a re-submit is a no-op rather than a duplicate
 * record.
 */
import { Router } from "express";
import { z } from "zod";
import { db, vcConsentsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { getAppointmentByJoinToken, attachConsentId } from "../../services/vc/appointments";
import {
  ensureModuleTogglesTable,
  resolveModuleEnabled,
} from "../../services/module-toggles";

const router = Router();

/**
 * VC addon gate for public token endpoints. See triage.ts for full
 * rationale — `vcFeatureGuard` falls through without a Bearer token,
 * so we need a per-route check that derives org/branch from the
 * appointment that the join_token resolves to.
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

const consentBody = z.object({
  consentType: z
    .enum(["telemedicine", "recording", "data_sharing", "general"])
    .default("telemedicine"),
  templateVersion: z.string().min(1).max(20),
  templateBody: z.string().min(1).max(20000),
  agreed: z.boolean(),
  signatureType: z.enum(["checkbox", "drawn", "typed"]).default("checkbox"),
  signatureImageUrl: z.string().url().optional(),
});

router.post("/vc/consent/:joinToken", async (req, res) => {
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
    res.status(409).json({ code: "APPOINTMENT_NOT_ACCEPTING_CONSENT" });
    return;
  }
  if (!(await vcAddonEnabledForAppointment(appt.orgId, appt.branchId ?? null))) {
    res.status(403).json({ code: "VC_MODULE_DISABLED" });
    return;
  }
  const parsed = consentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
    return;
  }

  const ip = (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim()
    || req.socket.remoteAddress
    || null;
  const ua = req.headers["user-agent"] ?? null;

  // One consent per (appointment, type). If one already exists, update
  // the existing row in place rather than relying on the unique-index
  // constraint to throw — the patient may have toggled the agreed box
  // and re-submitted before the page navigated.
  const existing = await db
    .select({ id: vcConsentsTable.id })
    .from(vcConsentsTable)
    .where(
      and(
        eq(vcConsentsTable.appointmentId, appt.id),
        eq(vcConsentsTable.consentType, parsed.data.consentType),
      ),
    )
    .limit(1);

  let consentId: number;
  if (existing.length > 0) {
    consentId = existing[0]!.id;
    await db
      .update(vcConsentsTable)
      .set({
        templateVersion: parsed.data.templateVersion,
        templateBody: parsed.data.templateBody,
        agreed: parsed.data.agreed,
        signatureType: parsed.data.signatureType,
        signatureImageUrl: parsed.data.signatureImageUrl ?? null,
        signedAt: new Date(),
        ipAddress: ip,
        userAgent: ua,
        updatedAt: new Date(),
      })
      .where(eq(vcConsentsTable.id, consentId));
  } else {
    const [row] = await db
      .insert(vcConsentsTable)
      .values({
        orgId: appt.orgId,
        branchId: appt.branchId ?? null,
        appointmentId: appt.id,
        patientId: appt.patientId,
        consentType: parsed.data.consentType,
        templateVersion: parsed.data.templateVersion,
        templateBody: parsed.data.templateBody,
        agreed: parsed.data.agreed,
        signatureType: parsed.data.signatureType,
        signatureImageUrl: parsed.data.signatureImageUrl ?? null,
        ipAddress: ip,
        userAgent: ua,
      })
      .returning({ id: vcConsentsTable.id });
    consentId = row!.id;
    await attachConsentId(appt.orgId, appt.id, consentId);
  }

  res.status(201).json({ consentId, appointmentId: appt.id, agreed: parsed.data.agreed });
});

export default router;
