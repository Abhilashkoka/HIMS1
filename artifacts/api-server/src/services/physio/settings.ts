import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "./bootstrap";

/**
 * Read/write helpers for the physio addon master flags persisted on
 * `org_settings`. Other modules MUST call these helpers rather than
 * touching the columns directly so the column list and the
 * "missing row → defaults" behaviour stay in one place.
 *
 * Flags (Section 1 of the spec):
 *   - physio_module_enabled        master org gate
 *   - physio_enabled_branches      JSONB array of branch_id ints
 *   - physio_ipd_integration       opt-in IPD post-surgical integration
 *   - physio_hep_portal_enabled    home exercise programme portal
 *   - physio_tele_physio_enabled   teleconsultation for physio
 *
 * AI flags (Phase 10):
 *   - physio_ai_master_enabled              org-wide AI kill switch
 *   - physio_ai_<function>_enabled          one per AI function
 */

const ORG_ID_FALLBACK = 1;

const AI_FLAG_KEYS = [
  "physioAiMasterEnabled",
  "physioAiAssessmentToolsEnabled",
  "physioAiTreatmentPlanEnabled",
  "physioAiSoapEnabled",
  "physioAiTrajectoryEnabled",
  "physioAiIpdProtocolEnabled",
  "physioAiPhaseAdvanceEnabled",
  "physioAiNoShowEnabled",
  "physioAiHepComplianceEnabled",
  "physioAiOutcomeInterpretEnabled",
  "physioAiDischargeEnabled",
  "physioAiRecoveryTimelineEnabled",
  "physioAiHepSuggestEnabled",
  "physioAiMovementVideoEnabled",
  "physioAiTranslateEnabled",
  "physioAiSurgeonAlertEnabled",
  "physioAiAnalyticsEnabled",
] as const;
export type PhysioAiFlagKey = (typeof AI_FLAG_KEYS)[number];

/**
 * Section 11 — billing rate map. Keys are the canonical session
 * types from the spec; values are major-units currency amounts. The
 * `treatment_session` rate is interpreted as per-30-minutes of
 * `duration_minutes` (rounded UP, so 35 min bills two units); every
 * other rate is flat per-session. `ipd_session` covers IPD bedside
 * physio when the org has `physio_ipd_integration` on.
 */
export interface PhysioBillingRates {
  initial_assessment: number;
  treatment_session: number;
  progress_review: number;
  discharge_assessment: number;
  tele_physio_session: number;
  ipd_session: number;
}

export const PHYSIO_BILLING_RATE_KEYS: (keyof PhysioBillingRates)[] = [
  "initial_assessment",
  "treatment_session",
  "progress_review",
  "discharge_assessment",
  "tele_physio_session",
  "ipd_session",
];

export const DEFAULT_PHYSIO_BILLING_RATES: PhysioBillingRates = {
  initial_assessment: 1500,
  treatment_session: 800,
  progress_review: 600,
  discharge_assessment: 700,
  tele_physio_session: 700,
  ipd_session: 900,
};

/**
 * Section 12 — outcome-score instrument enablement per specialty.
 * The map is open-shape: keys are specialty slugs, values are arrays
 * of canonical score-name strings. The defaults below mirror the
 * recommended instruments per specialty in the spec.
 */
export type PhysioOutcomeScoreConfig = Record<string, string[]>;

export const DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG: PhysioOutcomeScoreConfig = {
  musculoskeletal: ["NPRS", "ODI", "NDI", "DASH"],
  orthopaedic: ["NPRS", "KOOS", "HOOS", "OKS", "WOMAC"],
  neurological: ["BBS", "Barthel", "MAS", "NPRS"],
  cardiopulmonary: ["NPRS", "PSFS"],
  paediatric: ["NPRS", "PSFS"],
  geriatric: ["BBS", "TUG", "Barthel", "NPRS"],
  sports: ["NPRS", "LEFS", "DASH", "KOOS"],
  general: ["NPRS", "PSFS"],
};

export const PHYSIO_NOTIFICATION_TEMPLATE_KEYS = [
  "appointment_reminder",
  "appointment_no_show",
  "hep_assigned",
  "hep_reminder",
  "progress_review_due",
  "discharge_summary",
] as const;
export type PhysioNotificationTemplateKey =
  (typeof PHYSIO_NOTIFICATION_TEMPLATE_KEYS)[number];

export type PhysioNotificationChannel = "sms" | "email" | "whatsapp";

export interface PhysioNotificationTemplate {
  subject?: string;
  body: string;
  channels: PhysioNotificationChannel[];
}

export type PhysioNotificationTemplateMap = Partial<
  Record<PhysioNotificationTemplateKey, PhysioNotificationTemplate>
>;

/**
 * Sensible default copy for each notification template. Org admins
 * can override any subset; the merge logic in `updatePhysioSettings`
 * keeps unspecified templates on the defaults.
 */
export const DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES: Required<
  Record<PhysioNotificationTemplateKey, PhysioNotificationTemplate>
> = {
  appointment_reminder: {
    subject: "Your physio appointment reminder",
    body: "Reminder: your physio session is scheduled for {{appointment_time}}. Please arrive 5 minutes early.",
    channels: ["sms", "whatsapp"],
  },
  appointment_no_show: {
    subject: "We missed you at your physio session",
    body: "We noticed you missed your physio session on {{appointment_date}}. Reply RESCHEDULE to book a new time.",
    channels: ["sms"],
  },
  hep_assigned: {
    subject: "Your home exercise programme is ready",
    body: "Your physio has shared a home exercise programme with you. Tap the secure link to view it.",
    channels: ["sms", "email", "whatsapp"],
  },
  hep_reminder: {
    body: "Daily reminder: please log today's home exercise session in your patient portal.",
    channels: ["whatsapp"],
  },
  progress_review_due: {
    subject: "Progress review due",
    body: "{{patient_name}}'s progress review is due. Please book a slot in the next 7 days.",
    channels: ["email"],
  },
  discharge_summary: {
    subject: "Your physio discharge summary",
    body: "Attached is your physiotherapy discharge summary. Continue the maintenance programme as advised.",
    channels: ["email"],
  },
};

export interface PhysioSettings {
  physioModuleEnabled: boolean;
  physioEnabledBranches: number[];
  physioEnabledAt: string | null;
  physioDisabledAt: string | null;
  physioEnabledBy: number | null;
  physioIpdIntegration: boolean;
  physioHepPortalEnabled: boolean;
  physioTelePhysioEnabled: boolean;
  /** Section 11: per-session-type rate map (major units). */
  physioBillingRates: PhysioBillingRates;
  /** Section 11: GST percentage applied to physio bills. */
  physioBillingGstRate: number;
  /** Section 12: org-level operational defaults. */
  physioDefaultSessionMinutes: number;
  physioGracePeriodMinutes: number;
  /**
   * Task #1126 — when ON, the session-note auto-promote `present → late`
   * also fires a `physio_late_arrival` notification to the assigned
   * therapist (in-app + WhatsApp). Defaults ON so existing orgs get the
   * nudge as soon as the column is added; admins can flip it off from
   * Physio Settings if they don't want the alerts.
   */
  physioLateArrivalNotifyEnabled: boolean;
  physioProgressReviewWeeks: number;
  physioSessionRecordingEnabled: boolean;
  physioOutcomeScoreConfig: PhysioOutcomeScoreConfig;
  physioNotificationTemplates: Required<
    Record<PhysioNotificationTemplateKey, PhysioNotificationTemplate>
  >;
  // ── AI flags (Phase 10) ──
  physioAiMasterEnabled: boolean;
  physioAiAssessmentToolsEnabled: boolean;
  physioAiTreatmentPlanEnabled: boolean;
  physioAiSoapEnabled: boolean;
  physioAiTrajectoryEnabled: boolean;
  physioAiIpdProtocolEnabled: boolean;
  physioAiPhaseAdvanceEnabled: boolean;
  physioAiNoShowEnabled: boolean;
  physioAiHepComplianceEnabled: boolean;
  physioAiOutcomeInterpretEnabled: boolean;
  physioAiDischargeEnabled: boolean;
  physioAiRecoveryTimelineEnabled: boolean;
  physioAiHepSuggestEnabled: boolean;
  physioAiMovementVideoEnabled: boolean;
  physioAiTranslateEnabled: boolean;
  physioAiSurgeonAlertEnabled: boolean;
  physioAiAnalyticsEnabled: boolean;
}

const DEFAULTS: PhysioSettings = {
  physioModuleEnabled: false,
  physioEnabledBranches: [],
  physioEnabledAt: null,
  physioDisabledAt: null,
  physioEnabledBy: null,
  physioIpdIntegration: false,
  physioHepPortalEnabled: true,
  physioTelePhysioEnabled: false,
  physioBillingRates: { ...DEFAULT_PHYSIO_BILLING_RATES },
  physioBillingGstRate: 0,
  physioDefaultSessionMinutes: 30,
  physioGracePeriodMinutes: 10,
  physioLateArrivalNotifyEnabled: true,
  physioProgressReviewWeeks: 4,
  physioSessionRecordingEnabled: false,
  physioOutcomeScoreConfig: { ...DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG },
  physioNotificationTemplates: {
    appointment_reminder: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.appointment_reminder },
    appointment_no_show: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.appointment_no_show },
    hep_assigned: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.hep_assigned },
    hep_reminder: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.hep_reminder },
    progress_review_due: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.progress_review_due },
    discharge_summary: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.discharge_summary },
  },
  physioAiMasterEnabled: true,
  physioAiAssessmentToolsEnabled: true,
  physioAiTreatmentPlanEnabled: true,
  physioAiSoapEnabled: true,
  physioAiTrajectoryEnabled: true,
  physioAiIpdProtocolEnabled: true,
  physioAiPhaseAdvanceEnabled: true,
  physioAiNoShowEnabled: true,
  physioAiHepComplianceEnabled: true,
  physioAiOutcomeInterpretEnabled: true,
  physioAiDischargeEnabled: true,
  physioAiRecoveryTimelineEnabled: true,
  physioAiHepSuggestEnabled: true,
  physioAiMovementVideoEnabled: false,
  physioAiTranslateEnabled: false,
  physioAiSurgeonAlertEnabled: true,
  physioAiAnalyticsEnabled: true,
};

interface RawRow {
  physio_module_enabled: boolean | null;
  physio_enabled_branches: unknown;
  physio_enabled_at: Date | string | null;
  physio_disabled_at: Date | string | null;
  physio_enabled_by: number | null;
  physio_ipd_integration: boolean | null;
  physio_hep_portal_enabled: boolean | null;
  physio_tele_physio_enabled: boolean | null;
  physio_ai_master_enabled: boolean | null;
  physio_ai_assessment_tools_enabled: boolean | null;
  physio_ai_treatment_plan_enabled: boolean | null;
  physio_ai_soap_enabled: boolean | null;
  physio_ai_trajectory_enabled: boolean | null;
  physio_ai_ipd_protocol_enabled: boolean | null;
  physio_ai_phase_advance_enabled: boolean | null;
  physio_ai_no_show_enabled: boolean | null;
  physio_ai_hep_compliance_enabled: boolean | null;
  physio_ai_outcome_interpret_enabled: boolean | null;
  physio_ai_discharge_enabled: boolean | null;
  physio_ai_recovery_timeline_enabled: boolean | null;
  physio_ai_hep_suggest_enabled: boolean | null;
  physio_ai_movement_video_enabled: boolean | null;
  physio_ai_translate_enabled: boolean | null;
  physio_ai_surgeon_alert_enabled: boolean | null;
  physio_ai_analytics_enabled: boolean | null;
  physio_billing_rates: unknown;
  physio_billing_gst_rate: string | number | null;
  physio_default_session_minutes: number | null;
  physio_grace_period_minutes: number | null;
  physio_late_arrival_notify_enabled: boolean | null;
  physio_progress_review_weeks: number | null;
  physio_session_recording_enabled: boolean | null;
  physio_outcome_score_config: unknown;
  physio_notification_templates: unknown;
}

const NOTIFICATION_CHANNELS: PhysioNotificationChannel[] = ["sms", "email", "whatsapp"];

function rowToOutcomeScoreConfig(raw: unknown): PhysioOutcomeScoreConfig {
  const out: PhysioOutcomeScoreConfig = { ...DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!Array.isArray(v)) continue;
      const cleaned = v
        .filter((x) => typeof x === "string")
        .map((x) => (x as string).trim())
        .filter((x) => x.length > 0 && x.length <= 60);
      if (cleaned.length > 0 || Object.prototype.hasOwnProperty.call(out, k)) {
        out[k] = cleaned;
      }
    }
  }
  return out;
}

function rowToNotificationTemplates(
  raw: unknown,
): Required<Record<PhysioNotificationTemplateKey, PhysioNotificationTemplate>> {
  const out = {
    appointment_reminder: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.appointment_reminder },
    appointment_no_show: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.appointment_no_show },
    hep_assigned: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.hep_assigned },
    hep_reminder: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.hep_reminder },
    progress_review_due: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.progress_review_due },
    discharge_summary: { ...DEFAULT_PHYSIO_NOTIFICATION_TEMPLATES.discharge_summary },
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of PHYSIO_NOTIFICATION_TEMPLATE_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (!v || typeof v !== "object" || Array.isArray(v)) continue;
    const obj = v as Record<string, unknown>;
    const body = typeof obj.body === "string" ? obj.body : out[key].body;
    const subject =
      typeof obj.subject === "string" && obj.subject.length > 0 ? obj.subject : out[key].subject;
    const channels = Array.isArray(obj.channels)
      ? (obj.channels.filter((c): c is PhysioNotificationChannel =>
          NOTIFICATION_CHANNELS.includes(c as PhysioNotificationChannel),
        ) as PhysioNotificationChannel[])
      : out[key].channels;
    out[key] = { body, ...(subject ? { subject } : {}), channels };
  }
  return out;
}

/**
 * Coerce whatever the JSONB column hands back into a fully-populated
 * PhysioBillingRates. Unknown keys are dropped, missing keys fall
 * back to the spec defaults, and non-finite numbers are treated as
 * "not set" so a bad write can't poison the rest of the map.
 */
function rowToBillingRates(raw: unknown): PhysioBillingRates {
  const out: PhysioBillingRates = { ...DEFAULT_PHYSIO_BILLING_RATES };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const key of PHYSIO_BILLING_RATE_KEYS) {
      const v = (raw as Record<string, unknown>)[key];
      const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
      if (Number.isFinite(n) && n >= 0) {
        out[key] = n;
      }
    }
  }
  return out;
}

function rowToSettings(row: RawRow | undefined): PhysioSettings {
  if (!row) return { ...DEFAULTS };
  const branches = Array.isArray(row.physio_enabled_branches)
    ? (row.physio_enabled_branches.filter((v) => typeof v === "number") as number[])
    : [];
  const toIso = (v: Date | string | null): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString() : String(v);
  const b = (v: boolean | null, def: boolean) => (v == null ? def : v);
  return {
    physioModuleEnabled: b(row.physio_module_enabled, DEFAULTS.physioModuleEnabled),
    physioEnabledBranches: branches,
    physioEnabledAt: toIso(row.physio_enabled_at),
    physioDisabledAt: toIso(row.physio_disabled_at),
    physioEnabledBy: row.physio_enabled_by,
    physioIpdIntegration: b(row.physio_ipd_integration, DEFAULTS.physioIpdIntegration),
    physioHepPortalEnabled: b(row.physio_hep_portal_enabled, DEFAULTS.physioHepPortalEnabled),
    physioTelePhysioEnabled: b(row.physio_tele_physio_enabled, DEFAULTS.physioTelePhysioEnabled),
    physioAiMasterEnabled: b(row.physio_ai_master_enabled, DEFAULTS.physioAiMasterEnabled),
    physioAiAssessmentToolsEnabled: b(row.physio_ai_assessment_tools_enabled, DEFAULTS.physioAiAssessmentToolsEnabled),
    physioAiTreatmentPlanEnabled: b(row.physio_ai_treatment_plan_enabled, DEFAULTS.physioAiTreatmentPlanEnabled),
    physioAiSoapEnabled: b(row.physio_ai_soap_enabled, DEFAULTS.physioAiSoapEnabled),
    physioAiTrajectoryEnabled: b(row.physio_ai_trajectory_enabled, DEFAULTS.physioAiTrajectoryEnabled),
    physioAiIpdProtocolEnabled: b(row.physio_ai_ipd_protocol_enabled, DEFAULTS.physioAiIpdProtocolEnabled),
    physioAiPhaseAdvanceEnabled: b(row.physio_ai_phase_advance_enabled, DEFAULTS.physioAiPhaseAdvanceEnabled),
    physioAiNoShowEnabled: b(row.physio_ai_no_show_enabled, DEFAULTS.physioAiNoShowEnabled),
    physioAiHepComplianceEnabled: b(row.physio_ai_hep_compliance_enabled, DEFAULTS.physioAiHepComplianceEnabled),
    physioAiOutcomeInterpretEnabled: b(row.physio_ai_outcome_interpret_enabled, DEFAULTS.physioAiOutcomeInterpretEnabled),
    physioAiDischargeEnabled: b(row.physio_ai_discharge_enabled, DEFAULTS.physioAiDischargeEnabled),
    physioAiRecoveryTimelineEnabled: b(row.physio_ai_recovery_timeline_enabled, DEFAULTS.physioAiRecoveryTimelineEnabled),
    physioAiHepSuggestEnabled: b(row.physio_ai_hep_suggest_enabled, DEFAULTS.physioAiHepSuggestEnabled),
    physioAiMovementVideoEnabled: b(row.physio_ai_movement_video_enabled, DEFAULTS.physioAiMovementVideoEnabled),
    physioAiTranslateEnabled: b(row.physio_ai_translate_enabled, DEFAULTS.physioAiTranslateEnabled),
    physioAiSurgeonAlertEnabled: b(row.physio_ai_surgeon_alert_enabled, DEFAULTS.physioAiSurgeonAlertEnabled),
    physioAiAnalyticsEnabled: b(row.physio_ai_analytics_enabled, DEFAULTS.physioAiAnalyticsEnabled),
    physioBillingRates: rowToBillingRates(row.physio_billing_rates),
    physioBillingGstRate: (() => {
      const raw = row.physio_billing_gst_rate;
      const n = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
      return Number.isFinite(n) && n >= 0 ? n : DEFAULTS.physioBillingGstRate;
    })(),
    physioDefaultSessionMinutes: (() => {
      const v = row.physio_default_session_minutes;
      return typeof v === "number" && Number.isFinite(v) && v > 0
        ? v
        : DEFAULTS.physioDefaultSessionMinutes;
    })(),
    physioGracePeriodMinutes: (() => {
      const v = row.physio_grace_period_minutes;
      return typeof v === "number" && Number.isFinite(v) && v >= 0
        ? v
        : DEFAULTS.physioGracePeriodMinutes;
    })(),
    physioLateArrivalNotifyEnabled: b(
      row.physio_late_arrival_notify_enabled,
      DEFAULTS.physioLateArrivalNotifyEnabled,
    ),
    physioProgressReviewWeeks: (() => {
      const v = row.physio_progress_review_weeks;
      return typeof v === "number" && Number.isFinite(v) && v > 0
        ? v
        : DEFAULTS.physioProgressReviewWeeks;
    })(),
    physioSessionRecordingEnabled: b(
      row.physio_session_recording_enabled,
      DEFAULTS.physioSessionRecordingEnabled,
    ),
    physioOutcomeScoreConfig: rowToOutcomeScoreConfig(row.physio_outcome_score_config),
    physioNotificationTemplates: rowToNotificationTemplates(row.physio_notification_templates),
  };
}

const AI_COLUMN_BY_KEY: Record<PhysioAiFlagKey, string> = {
  physioAiMasterEnabled: "physio_ai_master_enabled",
  physioAiAssessmentToolsEnabled: "physio_ai_assessment_tools_enabled",
  physioAiTreatmentPlanEnabled: "physio_ai_treatment_plan_enabled",
  physioAiSoapEnabled: "physio_ai_soap_enabled",
  physioAiTrajectoryEnabled: "physio_ai_trajectory_enabled",
  physioAiIpdProtocolEnabled: "physio_ai_ipd_protocol_enabled",
  physioAiPhaseAdvanceEnabled: "physio_ai_phase_advance_enabled",
  physioAiNoShowEnabled: "physio_ai_no_show_enabled",
  physioAiHepComplianceEnabled: "physio_ai_hep_compliance_enabled",
  physioAiOutcomeInterpretEnabled: "physio_ai_outcome_interpret_enabled",
  physioAiDischargeEnabled: "physio_ai_discharge_enabled",
  physioAiRecoveryTimelineEnabled: "physio_ai_recovery_timeline_enabled",
  physioAiHepSuggestEnabled: "physio_ai_hep_suggest_enabled",
  physioAiMovementVideoEnabled: "physio_ai_movement_video_enabled",
  physioAiTranslateEnabled: "physio_ai_translate_enabled",
  physioAiSurgeonAlertEnabled: "physio_ai_surgeon_alert_enabled",
  physioAiAnalyticsEnabled: "physio_ai_analytics_enabled",
};

export async function getPhysioSettings(orgId?: number | null): Promise<PhysioSettings> {
  await ensurePhysioTables();
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;
  const result = await db.execute(sql`
    SELECT physio_module_enabled, physio_enabled_branches, physio_enabled_at,
           physio_disabled_at, physio_enabled_by, physio_ipd_integration,
           physio_hep_portal_enabled, physio_tele_physio_enabled,
           physio_ai_master_enabled, physio_ai_assessment_tools_enabled,
           physio_ai_treatment_plan_enabled, physio_ai_soap_enabled,
           physio_ai_trajectory_enabled, physio_ai_ipd_protocol_enabled,
           physio_ai_phase_advance_enabled, physio_ai_no_show_enabled,
           physio_ai_hep_compliance_enabled, physio_ai_outcome_interpret_enabled,
           physio_ai_discharge_enabled, physio_ai_recovery_timeline_enabled,
           physio_ai_hep_suggest_enabled, physio_ai_movement_video_enabled,
           physio_ai_translate_enabled, physio_ai_surgeon_alert_enabled,
           physio_ai_analytics_enabled,
           physio_billing_rates, physio_billing_gst_rate,
           physio_default_session_minutes, physio_grace_period_minutes,
           physio_late_arrival_notify_enabled,
           physio_progress_review_weeks, physio_session_recording_enabled,
           physio_outcome_score_config, physio_notification_templates
    FROM org_settings WHERE org_id = ${id} LIMIT 1
  `);
  const row = (result as unknown as { rows: RawRow[] }).rows?.[0];
  return rowToSettings(row);
}

export interface PhysioSettingsUpdate {
  physioModuleEnabled?: boolean;
  physioEnabledBranches?: number[];
  physioIpdIntegration?: boolean;
  physioHepPortalEnabled?: boolean;
  physioTelePhysioEnabled?: boolean;
  physioAiMasterEnabled?: boolean;
  physioAiAssessmentToolsEnabled?: boolean;
  physioAiTreatmentPlanEnabled?: boolean;
  physioAiSoapEnabled?: boolean;
  physioAiTrajectoryEnabled?: boolean;
  physioAiIpdProtocolEnabled?: boolean;
  physioAiPhaseAdvanceEnabled?: boolean;
  physioAiNoShowEnabled?: boolean;
  physioAiHepComplianceEnabled?: boolean;
  physioAiOutcomeInterpretEnabled?: boolean;
  physioAiDischargeEnabled?: boolean;
  physioAiRecoveryTimelineEnabled?: boolean;
  physioAiHepSuggestEnabled?: boolean;
  physioAiMovementVideoEnabled?: boolean;
  physioAiTranslateEnabled?: boolean;
  physioAiSurgeonAlertEnabled?: boolean;
  physioAiAnalyticsEnabled?: boolean;
  /**
   * Section 11 — partial rate map. Only provided keys are merged on
   * top of the persisted map; unknown keys are dropped silently to
   * keep the JSONB schema closed.
   */
  physioBillingRates?: Partial<PhysioBillingRates>;
  physioBillingGstRate?: number;
  /** Section 12 — operational defaults. */
  physioDefaultSessionMinutes?: number;
  physioGracePeriodMinutes?: number;
  /** Task #1126 — toggle the late-arrival therapist nudge. */
  physioLateArrivalNotifyEnabled?: boolean;
  physioProgressReviewWeeks?: number;
  physioSessionRecordingEnabled?: boolean;
  /** Full replacement of the outcome-score config map. */
  physioOutcomeScoreConfig?: PhysioOutcomeScoreConfig;
  /** Partial template patch — keys not provided are kept as-is. */
  physioNotificationTemplates?: Partial<
    Record<PhysioNotificationTemplateKey, Partial<PhysioNotificationTemplate>>
  >;
  /** User id performing the toggle; recorded on enable/disable. */
  actingUserId?: number | null;
}

export async function updatePhysioSettings(
  orgId: number | null | undefined,
  patch: PhysioSettingsUpdate,
): Promise<PhysioSettings> {
  await ensurePhysioTables();
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;

  await db.execute(sql`
    INSERT INTO org_settings (org_id) VALUES (${id})
    ON CONFLICT (org_id) DO NOTHING
  `);

  const setFragments: ReturnType<typeof sql>[] = [];
  if (patch.physioModuleEnabled !== undefined) {
    setFragments.push(sql`physio_module_enabled = ${patch.physioModuleEnabled}`);
    if (patch.physioModuleEnabled) {
      setFragments.push(sql`physio_enabled_at = NOW()`);
      setFragments.push(sql`physio_disabled_at = NULL`);
      if (patch.actingUserId != null) {
        setFragments.push(sql`physio_enabled_by = ${patch.actingUserId}`);
      }
    } else {
      setFragments.push(sql`physio_disabled_at = NOW()`);
    }
  }
  if (patch.physioEnabledBranches !== undefined) {
    const cleaned = patch.physioEnabledBranches.filter((b) => Number.isInteger(b));
    setFragments.push(sql`physio_enabled_branches = ${JSON.stringify(cleaned)}::jsonb`);
  }
  if (patch.physioIpdIntegration !== undefined) {
    setFragments.push(sql`physio_ipd_integration = ${patch.physioIpdIntegration}`);
  }
  if (patch.physioHepPortalEnabled !== undefined) {
    setFragments.push(sql`physio_hep_portal_enabled = ${patch.physioHepPortalEnabled}`);
  }
  if (patch.physioTelePhysioEnabled !== undefined) {
    setFragments.push(sql`physio_tele_physio_enabled = ${patch.physioTelePhysioEnabled}`);
  }
  // AI flags — generic loop, all share the same on-off pattern.
  for (const k of AI_FLAG_KEYS) {
    const v = patch[k];
    if (v === undefined) continue;
    const col = AI_COLUMN_BY_KEY[k];
    setFragments.push(sql.raw(`${col} = ${v ? "TRUE" : "FALSE"}`));
  }
  if (patch.physioBillingRates !== undefined) {
    // Merge partial patch on top of the existing persisted map so a
    // PUT setting only `treatment_session` doesn't wipe the others.
    // Reading the row inside the same statement keeps this atomic
    // enough for our single-writer settings UI; concurrent writers
    // would need SELECT … FOR UPDATE which is overkill here.
    const existing = await getPhysioSettings(id);
    const merged: PhysioBillingRates = { ...existing.physioBillingRates };
    for (const key of PHYSIO_BILLING_RATE_KEYS) {
      const v = patch.physioBillingRates[key];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
        merged[key] = v;
      }
    }
    setFragments.push(sql`physio_billing_rates = ${JSON.stringify(merged)}::jsonb`);
  }
  if (patch.physioBillingGstRate !== undefined) {
    const gst = Number(patch.physioBillingGstRate);
    if (Number.isFinite(gst) && gst >= 0 && gst <= 100) {
      setFragments.push(sql`physio_billing_gst_rate = ${gst}`);
    }
  }
  // Section 12 — operational defaults. Each numeric field has a sane
  // upper bound so a fat-finger keeps the row valid even if the route
  // schema is bypassed.
  if (patch.physioDefaultSessionMinutes !== undefined) {
    const v = Number(patch.physioDefaultSessionMinutes);
    if (Number.isFinite(v) && v >= 5 && v <= 240) {
      setFragments.push(sql`physio_default_session_minutes = ${Math.round(v)}`);
    }
  }
  if (patch.physioGracePeriodMinutes !== undefined) {
    const v = Number(patch.physioGracePeriodMinutes);
    if (Number.isFinite(v) && v >= 0 && v <= 120) {
      setFragments.push(sql`physio_grace_period_minutes = ${Math.round(v)}`);
    }
  }
  if (patch.physioLateArrivalNotifyEnabled !== undefined) {
    setFragments.push(
      sql`physio_late_arrival_notify_enabled = ${patch.physioLateArrivalNotifyEnabled}`,
    );
  }
  if (patch.physioProgressReviewWeeks !== undefined) {
    const v = Number(patch.physioProgressReviewWeeks);
    if (Number.isFinite(v) && v >= 1 && v <= 52) {
      setFragments.push(sql`physio_progress_review_weeks = ${Math.round(v)}`);
    }
  }
  if (patch.physioSessionRecordingEnabled !== undefined) {
    setFragments.push(
      sql`physio_session_recording_enabled = ${patch.physioSessionRecordingEnabled}`,
    );
  }
  if (patch.physioOutcomeScoreConfig !== undefined) {
    // Outcome-score config is a full replacement: the UI sends the
    // complete map per save. We still sanitise to drop non-string
    // entries so the JSONB never contains junk.
    const cleaned: PhysioOutcomeScoreConfig = {};
    for (const [k, v] of Object.entries(patch.physioOutcomeScoreConfig)) {
      if (!Array.isArray(v)) continue;
      cleaned[k] = v
        .filter((x) => typeof x === "string")
        .map((x) => (x as string).trim())
        .filter((x) => x.length > 0 && x.length <= 60);
    }
    setFragments.push(
      sql`physio_outcome_score_config = ${JSON.stringify(cleaned)}::jsonb`,
    );
  }
  if (patch.physioNotificationTemplates !== undefined) {
    // Templates are merged onto the persisted map so a partial save
    // (e.g. only updating the appointment_reminder body) does not
    // wipe the other templates.
    const existing = await getPhysioSettings(id);
    const merged = { ...existing.physioNotificationTemplates };
    for (const key of PHYSIO_NOTIFICATION_TEMPLATE_KEYS) {
      const v = patch.physioNotificationTemplates[key];
      if (!v) continue;
      const prev = merged[key];
      const body = typeof v.body === "string" ? v.body : prev.body;
      const subject =
        typeof v.subject === "string"
          ? v.subject
          : prev.subject;
      const channels = Array.isArray(v.channels)
        ? (v.channels.filter((c): c is PhysioNotificationChannel =>
            NOTIFICATION_CHANNELS.includes(c as PhysioNotificationChannel),
          ) as PhysioNotificationChannel[])
        : prev.channels;
      merged[key] = { body, ...(subject ? { subject } : {}), channels };
    }
    setFragments.push(
      sql`physio_notification_templates = ${JSON.stringify(merged)}::jsonb`,
    );
  }

  if (setFragments.length > 0) {
    await db.execute(
      sql`UPDATE org_settings SET ${sql.join(setFragments, sql`, `)} WHERE org_id = ${id}`,
    );
  }

  return getPhysioSettings(id);
}

export async function resolvePhysioGate(
  orgId: number | null | undefined,
  branchId: number | null | undefined,
): Promise<{ orgEnabled: boolean; branchEnabled: boolean }> {
  const s = await getPhysioSettings(orgId);
  const orgEnabled = s.physioModuleEnabled;
  const branchEnabled =
    !orgEnabled
      ? false
      : branchId == null
        ? true
        : s.physioEnabledBranches.length === 0
          ? true
          : s.physioEnabledBranches.includes(branchId);
  return { orgEnabled, branchEnabled };
}
