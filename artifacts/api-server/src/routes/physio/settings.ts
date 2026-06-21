import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  getPhysioSettings,
  updatePhysioSettings,
} from "../../services/physio/settings";

/**
 * Physiotherapy addon settings router — exposes the org-level master
 * flags (one-click enable/disable, per-branch enablement, IPD/HEP/tele
 * sub-toggles).
 *
 * Read is gated on `physio.settings.view`; write on
 * `physio.settings.manage`. `requireRbac` bypasses for super_admin /
 * org_admin and consults the permission engine for everyone else.
 *
 * Unlike `physioFeatureGuard`, these routes are reachable when the
 * module is DISABLED — that's how an Org Admin turns it back on.
 * They are mounted OUTSIDE the feature guard from `routes/physio/index.ts`.
 */
const router = Router();

router.get(
  "/physio/settings",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "view"),
  async (req, res) => {
    try {
      const s = await getPhysioSettings(req.user?.orgId);
      res.json(s);
    } catch (err) {
      console.error("[physio/settings] GET failed", err);
      res.status(500).json({
        code: "PHYSIO_SETTINGS_LOAD_FAILED",
        message: "Failed to load Physiotherapy module settings",
      });
    }
  },
);

/**
 * Lightweight read-only endpoint exposing only the integration feature
 * flags. Accessible to any authenticated user (no `physio_settings`
 * RBAC required) so clinical surfaces — like the IPD bed record — can
 * decide whether to show the "Refer to Physio" button and Physiotherapy
 * tab without needing settings-management permission.
 */
router.get(
  "/physio/settings/integration-flags",
  requireAuth,
  async (req, res) => {
    try {
      const s = await getPhysioSettings(req.user?.orgId);
      res.json({
        physioModuleEnabled: s.physioModuleEnabled,
        physioIpdIntegration: s.physioIpdIntegration,
        physioHepPortalEnabled: s.physioHepPortalEnabled,
        physioTelePhysioEnabled: s.physioTelePhysioEnabled,
      });
    } catch (err) {
      console.error("[physio/settings/integration-flags] GET failed", err);
      res.status(500).json({
        code: "PHYSIO_FLAGS_LOAD_FAILED",
        message: "Failed to load Physiotherapy integration flags",
      });
    }
  },
);

/**
 * Lightweight read-only endpoint exposing the per-specialty outcome
 * score configuration. Required by clinical surfaces (Initial
 * Assessment, Outcome Tracker) so the instrument dropdowns can be
 * pre-filtered to admin-enabled instruments — these surfaces are used
 * by therapists who do NOT have `physio_settings` permission, so the
 * full `GET /physio/settings` endpoint is unsuitable.
 */
router.get(
  "/physio/settings/outcome-score-config",
  requireAuth,
  async (req, res) => {
    try {
      const s = await getPhysioSettings(req.user?.orgId);
      res.json({ physioOutcomeScoreConfig: s.physioOutcomeScoreConfig });
    } catch (err) {
      console.error("[physio/settings/outcome-score-config] GET failed", err);
      res.status(500).json({
        code: "PHYSIO_OUTCOME_CONFIG_LOAD_FAILED",
        message: "Failed to load Physiotherapy outcome score configuration",
      });
    }
  },
);

const updateBody = z
  .object({
    physioModuleEnabled: z.boolean().optional(),
    physioEnabledBranches: z.array(z.number().int()).optional(),
    physioIpdIntegration: z.boolean().optional(),
    physioHepPortalEnabled: z.boolean().optional(),
    physioTelePhysioEnabled: z.boolean().optional(),
    // Phase 10 — AI feature toggles
    physioAiMasterEnabled: z.boolean().optional(),
    physioAiAssessmentToolsEnabled: z.boolean().optional(),
    physioAiTreatmentPlanEnabled: z.boolean().optional(),
    physioAiSoapEnabled: z.boolean().optional(),
    physioAiTrajectoryEnabled: z.boolean().optional(),
    physioAiIpdProtocolEnabled: z.boolean().optional(),
    physioAiPhaseAdvanceEnabled: z.boolean().optional(),
    physioAiNoShowEnabled: z.boolean().optional(),
    physioAiHepComplianceEnabled: z.boolean().optional(),
    physioAiOutcomeInterpretEnabled: z.boolean().optional(),
    physioAiDischargeEnabled: z.boolean().optional(),
    physioAiRecoveryTimelineEnabled: z.boolean().optional(),
    physioAiHepSuggestEnabled: z.boolean().optional(),
    physioAiMovementVideoEnabled: z.boolean().optional(),
    physioAiTranslateEnabled: z.boolean().optional(),
    physioAiSurgeonAlertEnabled: z.boolean().optional(),
    physioAiAnalyticsEnabled: z.boolean().optional(),
    // Section 11 — billing rates & GST. Accept any subset of the
    // canonical rate keys; the service layer drops unknown ones and
    // merges the patch on top of the persisted JSONB map.
    physioBillingRates: z
      .object({
        initial_assessment: z.number().nonnegative().optional(),
        treatment_session: z.number().nonnegative().optional(),
        progress_review: z.number().nonnegative().optional(),
        discharge_assessment: z.number().nonnegative().optional(),
        tele_physio_session: z.number().nonnegative().optional(),
        ipd_session: z.number().nonnegative().optional(),
      })
      .partial()
      .optional(),
    physioBillingGstRate: z.number().min(0).max(100).optional(),
    // Section 12 — operational defaults
    physioDefaultSessionMinutes: z.number().int().min(5).max(240).optional(),
    physioGracePeriodMinutes: z.number().int().min(0).max(120).optional(),
    // Task #1126 — toggles whether the auto-promote `present → late`
    // also fires a notification to the assigned therapist. Optional
    // so the existing settings PUT shape stays backward-compatible;
    // the column itself defaults to TRUE in the DDL so orgs that
    // never touch this still get the alert.
    physioLateArrivalNotifyEnabled: z.boolean().optional(),
    physioProgressReviewWeeks: z.number().int().min(1).max(52).optional(),
    // IANA timezone used for "today"-relative physio date math (e.g. the
    // next progress-review placeholder). The service validates it is a
    // real IANA zone and rejects unknown values.
    physioReviewTimezone: z.string().trim().min(1).max(64).optional(),
    // Task #1155 — org-admin opt-in to the daily review-digest roll-up
    // summary across all clinicians. Optional so the PUT shape stays
    // backward-compatible; the column defaults to FALSE in the DDL.
    physioReviewDigestAdminRollup: z.boolean().optional(),
    physioSessionRecordingEnabled: z.boolean().optional(),
    physioOutcomeScoreConfig: z
      .record(z.string(), z.array(z.string().min(1).max(60)))
      .optional(),
    physioNotificationTemplates: z
      .record(
        z.enum([
          "appointment_reminder",
          "appointment_no_show",
          "hep_assigned",
          "hep_reminder",
          "progress_review_due",
          "discharge_summary",
        ]),
        z
          .object({
            subject: z.string().max(200).optional(),
            body: z.string().min(1).max(2000).optional(),
            channels: z.array(z.enum(["sms", "email", "whatsapp"])).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

router.put(
  "/physio/settings",
  requireAuth,
  requireRbac("physio", "physio_settings", "physio_module", "configure"),
  async (req, res) => {
    try {
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const next = await updatePhysioSettings(req.user?.orgId, {
        ...parsed.data,
        actingUserId: req.user?.userId ?? null,
      });
      res.json(next);
    } catch (err) {
      console.error("[physio/settings] PUT failed", err);
      res.status(500).json({
        code: "PHYSIO_SETTINGS_UPDATE_FAILED",
        message: "Failed to update Physiotherapy module settings",
      });
    }
  },
);

export default router;
