import { db, orgSettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { isValidTimezone } from "../admin-alert-digest-schedule";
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
  /**
   * IANA timezone used for "today"-relative clinical date math (e.g.
   * the next progress-review placeholder's `scheduled_date`). Defaults
   * to "UTC". Stored validated — a bad/unknown value falls back to the
   * default so date math can never crash on a malformed zone.
   */
  physioReviewTimezone: string;
  /**
   * Task #1155 — opt-in: when ON, the daily review-digest job also
   * emails each org admin a roll-up of every clinician's overdue +
   * due-today pending progress reviews. Default OFF.
   */
  physioReviewDigestAdminRollup: boolean;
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
  physioReviewTimezone: "UTC",
  physioReviewDigestAdminRollup: false,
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

/**
 * Shape of the row returned by the typed SELECT below. Sourced from
 * `orgSettingsTable` so the typechecker catches any future column
 * rename — no hand-typed `physio_*` strings live in this module
 * outside the schema declaration in `lib/db/src/schema/auth.ts`.
 */
type RawRow = {
  physioModuleEnabled: boolean | null;
  physioEnabledBranches: unknown;
  physioEnabledAt: Date | string | null;
  physioDisabledAt: Date | string | null;
  physioEnabledBy: number | null;
  physioIpdIntegration: boolean | null;
  physioHepPortalEnabled: boolean | null;
  physioTelePhysioEnabled: boolean | null;
  physioAiMasterEnabled: boolean | null;
  physioAiAssessmentToolsEnabled: boolean | null;
  physioAiTreatmentPlanEnabled: boolean | null;
  physioAiSoapEnabled: boolean | null;
  physioAiTrajectoryEnabled: boolean | null;
  physioAiIpdProtocolEnabled: boolean | null;
  physioAiPhaseAdvanceEnabled: boolean | null;
  physioAiNoShowEnabled: boolean | null;
  physioAiHepComplianceEnabled: boolean | null;
  physioAiOutcomeInterpretEnabled: boolean | null;
  physioAiDischargeEnabled: boolean | null;
  physioAiRecoveryTimelineEnabled: boolean | null;
  physioAiHepSuggestEnabled: boolean | null;
  physioAiMovementVideoEnabled: boolean | null;
  physioAiTranslateEnabled: boolean | null;
  physioAiSurgeonAlertEnabled: boolean | null;
  physioAiAnalyticsEnabled: boolean | null;
  physioBillingRates: unknown;
  physioBillingGstRate: string | number | null;
  physioDefaultSessionMinutes: number | null;
  physioGracePeriodMinutes: number | null;
  physioLateArrivalNotifyEnabled: boolean | null;
  physioProgressReviewWeeks: number | null;
  physioReviewTimezone: string | null;
  physioReviewDigestAdminRollup: boolean | null;
  physioSessionRecordingEnabled: boolean | null;
  physioOutcomeScoreConfig: unknown;
  physioNotificationTemplates: unknown;
};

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
  const branches = Array.isArray(row.physioEnabledBranches)
    ? (row.physioEnabledBranches.filter((v) => typeof v === "number") as number[])
    : [];
  const toIso = (v: Date | string | null): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString() : String(v);
  const b = (v: boolean | null, def: boolean) => (v == null ? def : v);
  return {
    physioModuleEnabled: b(row.physioModuleEnabled, DEFAULTS.physioModuleEnabled),
    physioEnabledBranches: branches,
    physioEnabledAt: toIso(row.physioEnabledAt),
    physioDisabledAt: toIso(row.physioDisabledAt),
    physioEnabledBy: row.physioEnabledBy,
    physioIpdIntegration: b(row.physioIpdIntegration, DEFAULTS.physioIpdIntegration),
    physioHepPortalEnabled: b(row.physioHepPortalEnabled, DEFAULTS.physioHepPortalEnabled),
    physioTelePhysioEnabled: b(row.physioTelePhysioEnabled, DEFAULTS.physioTelePhysioEnabled),
    physioAiMasterEnabled: b(row.physioAiMasterEnabled, DEFAULTS.physioAiMasterEnabled),
    physioAiAssessmentToolsEnabled: b(row.physioAiAssessmentToolsEnabled, DEFAULTS.physioAiAssessmentToolsEnabled),
    physioAiTreatmentPlanEnabled: b(row.physioAiTreatmentPlanEnabled, DEFAULTS.physioAiTreatmentPlanEnabled),
    physioAiSoapEnabled: b(row.physioAiSoapEnabled, DEFAULTS.physioAiSoapEnabled),
    physioAiTrajectoryEnabled: b(row.physioAiTrajectoryEnabled, DEFAULTS.physioAiTrajectoryEnabled),
    physioAiIpdProtocolEnabled: b(row.physioAiIpdProtocolEnabled, DEFAULTS.physioAiIpdProtocolEnabled),
    physioAiPhaseAdvanceEnabled: b(row.physioAiPhaseAdvanceEnabled, DEFAULTS.physioAiPhaseAdvanceEnabled),
    physioAiNoShowEnabled: b(row.physioAiNoShowEnabled, DEFAULTS.physioAiNoShowEnabled),
    physioAiHepComplianceEnabled: b(row.physioAiHepComplianceEnabled, DEFAULTS.physioAiHepComplianceEnabled),
    physioAiOutcomeInterpretEnabled: b(row.physioAiOutcomeInterpretEnabled, DEFAULTS.physioAiOutcomeInterpretEnabled),
    physioAiDischargeEnabled: b(row.physioAiDischargeEnabled, DEFAULTS.physioAiDischargeEnabled),
    physioAiRecoveryTimelineEnabled: b(row.physioAiRecoveryTimelineEnabled, DEFAULTS.physioAiRecoveryTimelineEnabled),
    physioAiHepSuggestEnabled: b(row.physioAiHepSuggestEnabled, DEFAULTS.physioAiHepSuggestEnabled),
    physioAiMovementVideoEnabled: b(row.physioAiMovementVideoEnabled, DEFAULTS.physioAiMovementVideoEnabled),
    physioAiTranslateEnabled: b(row.physioAiTranslateEnabled, DEFAULTS.physioAiTranslateEnabled),
    physioAiSurgeonAlertEnabled: b(row.physioAiSurgeonAlertEnabled, DEFAULTS.physioAiSurgeonAlertEnabled),
    physioAiAnalyticsEnabled: b(row.physioAiAnalyticsEnabled, DEFAULTS.physioAiAnalyticsEnabled),
    physioBillingRates: rowToBillingRates(row.physioBillingRates),
    physioBillingGstRate: (() => {
      const raw = row.physioBillingGstRate;
      const n = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : NaN;
      return Number.isFinite(n) && n >= 0 ? n : DEFAULTS.physioBillingGstRate;
    })(),
    physioDefaultSessionMinutes: (() => {
      const v = row.physioDefaultSessionMinutes;
      return typeof v === "number" && Number.isFinite(v) && v > 0
        ? v
        : DEFAULTS.physioDefaultSessionMinutes;
    })(),
    physioGracePeriodMinutes: (() => {
      const v = row.physioGracePeriodMinutes;
      return typeof v === "number" && Number.isFinite(v) && v >= 0
        ? v
        : DEFAULTS.physioGracePeriodMinutes;
    })(),
    physioLateArrivalNotifyEnabled: b(
      row.physioLateArrivalNotifyEnabled,
      DEFAULTS.physioLateArrivalNotifyEnabled,
    ),
    physioProgressReviewWeeks: (() => {
      const v = row.physioProgressReviewWeeks;
      return typeof v === "number" && Number.isFinite(v) && v > 0
        ? v
        : DEFAULTS.physioProgressReviewWeeks;
    })(),
    physioReviewTimezone: (() => {
      const v = row.physioReviewTimezone;
      return typeof v === "string" && v.length > 0 && isValidTimezone(v)
        ? v
        : DEFAULTS.physioReviewTimezone;
    })(),
    physioReviewDigestAdminRollup: b(
      row.physioReviewDigestAdminRollup,
      DEFAULTS.physioReviewDigestAdminRollup,
    ),
    physioSessionRecordingEnabled: b(
      row.physioSessionRecordingEnabled,
      DEFAULTS.physioSessionRecordingEnabled,
    ),
    physioOutcomeScoreConfig: rowToOutcomeScoreConfig(row.physioOutcomeScoreConfig),
    physioNotificationTemplates: rowToNotificationTemplates(row.physioNotificationTemplates),
  };
}

/**
 * Identity map of AI flag keys. Each key matches both the
 * `PhysioSettingsUpdate` patch property and the matching field on
 * `orgSettingsTable`, so the `satisfies` clause below makes a future
 * column rename in `lib/db/src/schema/auth.ts` fail compilation here
 * rather than silently no-op the UPDATE (the bug Task #1182 prevents).
 */
const AI_FLAG_TO_COLUMN_KEY = {
  physioAiMasterEnabled: "physioAiMasterEnabled",
  physioAiAssessmentToolsEnabled: "physioAiAssessmentToolsEnabled",
  physioAiTreatmentPlanEnabled: "physioAiTreatmentPlanEnabled",
  physioAiSoapEnabled: "physioAiSoapEnabled",
  physioAiTrajectoryEnabled: "physioAiTrajectoryEnabled",
  physioAiIpdProtocolEnabled: "physioAiIpdProtocolEnabled",
  physioAiPhaseAdvanceEnabled: "physioAiPhaseAdvanceEnabled",
  physioAiNoShowEnabled: "physioAiNoShowEnabled",
  physioAiHepComplianceEnabled: "physioAiHepComplianceEnabled",
  physioAiOutcomeInterpretEnabled: "physioAiOutcomeInterpretEnabled",
  physioAiDischargeEnabled: "physioAiDischargeEnabled",
  physioAiRecoveryTimelineEnabled: "physioAiRecoveryTimelineEnabled",
  physioAiHepSuggestEnabled: "physioAiHepSuggestEnabled",
  physioAiMovementVideoEnabled: "physioAiMovementVideoEnabled",
  physioAiTranslateEnabled: "physioAiTranslateEnabled",
  physioAiSurgeonAlertEnabled: "physioAiSurgeonAlertEnabled",
  physioAiAnalyticsEnabled: "physioAiAnalyticsEnabled",
} as const satisfies Record<
  PhysioAiFlagKey,
  keyof typeof orgSettingsTable.$inferInsert
>;

export async function getPhysioSettings(orgId?: number | null): Promise<PhysioSettings> {
  await ensurePhysioTables();
  const id = typeof orgId === "number" ? orgId : ORG_ID_FALLBACK;
  // Typed SELECT against orgSettingsTable: the column references are
  // checked at compile time, so renaming any physio_* column in the
  // schema would surface as a TS error here rather than a silent
  // 500 at runtime.
  const rows = await db
    .select({
      physioModuleEnabled: orgSettingsTable.physioModuleEnabled,
      physioEnabledBranches: orgSettingsTable.physioEnabledBranches,
      physioEnabledAt: orgSettingsTable.physioEnabledAt,
      physioDisabledAt: orgSettingsTable.physioDisabledAt,
      physioEnabledBy: orgSettingsTable.physioEnabledBy,
      physioIpdIntegration: orgSettingsTable.physioIpdIntegration,
      physioHepPortalEnabled: orgSettingsTable.physioHepPortalEnabled,
      physioTelePhysioEnabled: orgSettingsTable.physioTelePhysioEnabled,
      physioAiMasterEnabled: orgSettingsTable.physioAiMasterEnabled,
      physioAiAssessmentToolsEnabled: orgSettingsTable.physioAiAssessmentToolsEnabled,
      physioAiTreatmentPlanEnabled: orgSettingsTable.physioAiTreatmentPlanEnabled,
      physioAiSoapEnabled: orgSettingsTable.physioAiSoapEnabled,
      physioAiTrajectoryEnabled: orgSettingsTable.physioAiTrajectoryEnabled,
      physioAiIpdProtocolEnabled: orgSettingsTable.physioAiIpdProtocolEnabled,
      physioAiPhaseAdvanceEnabled: orgSettingsTable.physioAiPhaseAdvanceEnabled,
      physioAiNoShowEnabled: orgSettingsTable.physioAiNoShowEnabled,
      physioAiHepComplianceEnabled: orgSettingsTable.physioAiHepComplianceEnabled,
      physioAiOutcomeInterpretEnabled: orgSettingsTable.physioAiOutcomeInterpretEnabled,
      physioAiDischargeEnabled: orgSettingsTable.physioAiDischargeEnabled,
      physioAiRecoveryTimelineEnabled: orgSettingsTable.physioAiRecoveryTimelineEnabled,
      physioAiHepSuggestEnabled: orgSettingsTable.physioAiHepSuggestEnabled,
      physioAiMovementVideoEnabled: orgSettingsTable.physioAiMovementVideoEnabled,
      physioAiTranslateEnabled: orgSettingsTable.physioAiTranslateEnabled,
      physioAiSurgeonAlertEnabled: orgSettingsTable.physioAiSurgeonAlertEnabled,
      physioAiAnalyticsEnabled: orgSettingsTable.physioAiAnalyticsEnabled,
      physioBillingRates: orgSettingsTable.physioBillingRates,
      physioBillingGstRate: orgSettingsTable.physioBillingGstRate,
      physioDefaultSessionMinutes: orgSettingsTable.physioDefaultSessionMinutes,
      physioGracePeriodMinutes: orgSettingsTable.physioGracePeriodMinutes,
      physioLateArrivalNotifyEnabled: orgSettingsTable.physioLateArrivalNotifyEnabled,
      physioProgressReviewWeeks: orgSettingsTable.physioProgressReviewWeeks,
      physioReviewTimezone: orgSettingsTable.physioReviewTimezone,
      physioReviewDigestAdminRollup: orgSettingsTable.physioReviewDigestAdminRollup,
      physioSessionRecordingEnabled: orgSettingsTable.physioSessionRecordingEnabled,
      physioOutcomeScoreConfig: orgSettingsTable.physioOutcomeScoreConfig,
      physioNotificationTemplates: orgSettingsTable.physioNotificationTemplates,
    })
    .from(orgSettingsTable)
    .where(eq(orgSettingsTable.orgId, id))
    .limit(1);
  return rowToSettings(rows[0] as RawRow | undefined);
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
  /**
   * IANA timezone for physio "today"-relative date math. Rejected with
   * a thrown error if not a valid IANA zone (so a typo can't silently
   * fall back and surprise the admin).
   */
  physioReviewTimezone?: string;
  /** Task #1155 — toggle the admin roll-up arm of the review digest. */
  physioReviewDigestAdminRollup?: boolean;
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

  // Each entry below assigns to a typed `orgSettingsTable.<field>`
  // property, so the typechecker would reject any future column rename
  // that wasn't propagated through the schema. Values default to
  // primitives (or `sql\`NOW()\`` for server-side timestamps) which
  // Drizzle binds as parameters — no hand-typed `physio_*` strings.
  type OrgSettingsUpdate = Parameters<
    ReturnType<typeof db.update<typeof orgSettingsTable>>["set"]
  >[0];
  const setValues: OrgSettingsUpdate = {};

  if (patch.physioModuleEnabled !== undefined) {
    setValues.physioModuleEnabled = patch.physioModuleEnabled;
    if (patch.physioModuleEnabled) {
      setValues.physioEnabledAt = sql`NOW()`;
      setValues.physioDisabledAt = null;
      if (patch.actingUserId != null) {
        setValues.physioEnabledBy = patch.actingUserId;
      }
    } else {
      setValues.physioDisabledAt = sql`NOW()`;
    }
  }
  if (patch.physioEnabledBranches !== undefined) {
    const cleaned = patch.physioEnabledBranches.filter((b) => Number.isInteger(b));
    setValues.physioEnabledBranches = cleaned;
  }
  if (patch.physioIpdIntegration !== undefined) {
    setValues.physioIpdIntegration = patch.physioIpdIntegration;
  }
  if (patch.physioHepPortalEnabled !== undefined) {
    setValues.physioHepPortalEnabled = patch.physioHepPortalEnabled;
  }
  if (patch.physioTelePhysioEnabled !== undefined) {
    setValues.physioTelePhysioEnabled = patch.physioTelePhysioEnabled;
  }
  // AI flags — generic loop, all share the same on-off pattern. The
  // AI_COLUMN_BY_KEY map now resolves to typed Drizzle columns, so a
  // rename in the schema would surface here as a TS error rather than
  // a silent UPDATE that no-ops.
  for (const k of AI_FLAG_KEYS) {
    const v = patch[k];
    if (v === undefined) continue;
    setValues[AI_FLAG_TO_COLUMN_KEY[k]] = v;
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
    setValues.physioBillingRates = merged;
  }
  if (patch.physioBillingGstRate !== undefined) {
    const gst = Number(patch.physioBillingGstRate);
    if (Number.isFinite(gst) && gst >= 0 && gst <= 100) {
      // numeric() column expects a string in Drizzle's pg client.
      setValues.physioBillingGstRate = String(gst);
    }
  }
  // Section 12 — operational defaults. Each numeric field has a sane
  // upper bound so a fat-finger keeps the row valid even if the route
  // schema is bypassed.
  if (patch.physioDefaultSessionMinutes !== undefined) {
    const v = Number(patch.physioDefaultSessionMinutes);
    if (Number.isFinite(v) && v >= 5 && v <= 240) {
      setValues.physioDefaultSessionMinutes = Math.round(v);
    }
  }
  if (patch.physioGracePeriodMinutes !== undefined) {
    const v = Number(patch.physioGracePeriodMinutes);
    if (Number.isFinite(v) && v >= 0 && v <= 120) {
      setValues.physioGracePeriodMinutes = Math.round(v);
    }
  }
  if (patch.physioLateArrivalNotifyEnabled !== undefined) {
    setValues.physioLateArrivalNotifyEnabled = patch.physioLateArrivalNotifyEnabled;
  }
  if (patch.physioProgressReviewWeeks !== undefined) {
    const v = Number(patch.physioProgressReviewWeeks);
    if (Number.isFinite(v) && v >= 1 && v <= 52) {
      setValues.physioProgressReviewWeeks = Math.round(v);
    }
  }
  if (patch.physioReviewTimezone !== undefined) {
    const tz = String(patch.physioReviewTimezone).trim();
    if (!tz || !isValidTimezone(tz)) {
      throw new Error(`Invalid IANA timezone: ${patch.physioReviewTimezone}`);
    }
    setValues.physioReviewTimezone = tz;
  }
  if (patch.physioReviewDigestAdminRollup !== undefined) {
    setValues.physioReviewDigestAdminRollup = patch.physioReviewDigestAdminRollup;
  }
  if (patch.physioSessionRecordingEnabled !== undefined) {
    setValues.physioSessionRecordingEnabled = patch.physioSessionRecordingEnabled;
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
    setValues.physioOutcomeScoreConfig = cleaned;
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
    setValues.physioNotificationTemplates = merged;
  }

  if (Object.keys(setValues).length > 0) {
    await db
      .update(orgSettingsTable)
      .set(setValues as Partial<typeof orgSettingsTable.$inferInsert>)
      .where(eq(orgSettingsTable.orgId, id));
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
