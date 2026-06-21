/**
 * Physiotherapy & Rehab — module settings page (Section 12 of the spec).
 *
 * Surfaces every configurable knob the org admin needs to run the
 * Physiotherapy module:
 *   - master enable/disable
 *   - per-branch enablement
 *   - IPD integration (with phase-advancement default)
 *   - HEP portal + tele-physio sub-toggles
 *   - billing rates per session type + GST %
 *   - all 17 AI feature toggles (master + 16 functions)
 *   - links out to the protocol & exercise library editors
 *
 * Every field on this page is round-tripped through
 * `PUT /api/physio/settings`. The General settings block (default
 * session minutes, late grace period, progress review interval) feeds
 * the appointment + review schedulers as their org-level defaults, so
 * a change here is immediately reflected the next time a booking or
 * review is created without a per-row override.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  ArrowLeft,
  Settings as SettingsIcon,
  Save,
  Sparkles,
  Building2,
  Receipt,
  Bell,
  Activity,
  AlertTriangle,
  ExternalLink,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import {
  physioApi,
  physioNotificationsApi,
  PHYSIO_AI_FLAG_KEYS,
  PHYSIO_BILLING_RATE_KEYS,
  PHYSIO_NOTIFICATION_TEMPLATE_KEYS,
  OUTCOME_INSTRUMENT_OPTIONS,
  customInstrumentLabel,
  formatCustomInstrument,
  isCustomInstrument,
  type PhysioAiFlagKey,
  type PhysioBillingRates,
  type PhysioModuleSettings,
  type PhysioNotificationChannel,
  type PhysioNotificationPreferenceType,
  type PhysioNotificationTemplate,
  type PhysioNotificationTemplateKey,
  type PhysioOutcomeScoreConfig,
  type PhysioSettingsUpdate,
} from "@/lib/physio-api";
import { PhysioSubNav } from "./components/PhysioSubNav";

interface BranchLite {
  id: number;
  code: string;
  name: string;
  isActive?: boolean;
}

const AI_FLAG_LABELS: Record<PhysioAiFlagKey, { label: string; hint: string }> = {
  physioAiMasterEnabled: {
    label: "AI master switch",
    hint: "Org-wide kill switch. When off, every AI function below is disabled regardless of its individual toggle.",
  },
  physioAiAssessmentToolsEnabled: {
    label: "Assessment tool suggestions",
    hint: "Suggests outcome score instruments and red-flag screens during initial assessment.",
  },
  physioAiTreatmentPlanEnabled: {
    label: "Treatment plan drafting",
    hint: "Drafts a starting treatment plan based on diagnosis and assessment findings.",
  },
  physioAiSoapEnabled: {
    label: "SOAP note assistance",
    hint: "Auto-drafts the SOAP note from session inputs; clinician must review and sign.",
  },
  physioAiTrajectoryEnabled: {
    label: "Trajectory analysis",
    hint: "Highlights improving / static / deteriorating trends across sessions.",
  },
  physioAiIpdProtocolEnabled: {
    label: "IPD protocol suggestion",
    hint: "Recommends a post-surgical protocol & current phase from surgery type and post-op day.",
  },
  physioAiPhaseAdvanceEnabled: {
    label: "Phase advancement readiness check",
    hint: "Reviews progression criteria and AI-flags whether a patient is ready to advance phases.",
  },
  physioAiNoShowEnabled: {
    label: "No-show risk prediction",
    hint: "Scores upcoming appointments for no-show risk so the front desk can intervene.",
  },
  physioAiHepComplianceEnabled: {
    label: "HEP compliance nudges",
    hint: "Sends adherence nudges and flags drifting patients to the lead physio.",
  },
  physioAiOutcomeInterpretEnabled: {
    label: "Outcome score interpretation",
    hint: "Plain-English interpretation of outcome score deltas and MCID achievement.",
  },
  physioAiDischargeEnabled: {
    label: "Discharge summary drafting",
    hint: "Drafts the discharge summary from the episode timeline; clinician must sign.",
  },
  physioAiRecoveryTimelineEnabled: {
    label: "Recovery timeline forecasting",
    hint: "Estimates expected weeks-to-discharge for the patient-facing portal.",
  },
  physioAiHepSuggestEnabled: {
    label: "HEP exercise suggestion",
    hint: "Suggests exercises for HEPs based on the diagnosis and current phase.",
  },
  physioAiMovementVideoEnabled: {
    label: "Movement video analysis",
    hint: "Experimental: analyses uploaded movement videos for compensation patterns.",
  },
  physioAiTranslateEnabled: {
    label: "Patient-instruction translation",
    hint: "Translates HEP instructions into the patient's preferred language.",
  },
  physioAiSurgeonAlertEnabled: {
    label: "Surgeon alert drafting",
    hint: "Drafts surgeon alerts when an IPD rehab order needs urgent surgeon attention.",
  },
  physioAiAnalyticsEnabled: {
    label: "Population analytics narrative",
    hint: "Generates the weekly recap narrative on the Reports page.",
  },
};

const BILLING_LABELS: Record<keyof PhysioBillingRates, string> = {
  initial_assessment: "Initial assessment",
  treatment_session: "Treatment session (per 30 min)",
  progress_review: "Progress review",
  discharge_assessment: "Discharge assessment",
  tele_physio_session: "Tele-physio session",
  ipd_session: "IPD bedside session",
};

const NOTIFICATION_TEMPLATE_LABELS: Record<
  PhysioNotificationTemplateKey,
  { label: string; hint: string }
> = {
  appointment_reminder: {
    label: "Appointment reminder",
    hint: "Sent ahead of each scheduled physio session.",
  },
  appointment_no_show: {
    label: "Appointment no-show follow-up",
    hint: "Sent when a patient misses a session and re-engagement is needed.",
  },
  hep_assigned: {
    label: "HEP assigned",
    hint: "Sent when a new home exercise programme is shared with the patient.",
  },
  hep_reminder: {
    label: "HEP daily reminder",
    hint: "Recurring nudge to log home exercise sessions.",
  },
  progress_review_due: {
    label: "Progress review due",
    hint: "Internal email to the lead physio when a review is due.",
  },
  discharge_summary: {
    label: "Discharge summary",
    hint: "Sent with the discharge summary at the end of the episode.",
  },
};

const NOTIFICATION_CHANNELS: PhysioNotificationChannel[] = ["sms", "email", "whatsapp"];

/**
 * Specialty labels for outcome-score config. The shape is open-ended
 * server-side so admins can add new specialties; these are the seeded
 * specialties that ship by default.
 */
const OUTCOME_SPECIALTY_LABELS: Record<string, string> = {
  musculoskeletal: "Musculoskeletal",
  orthopaedic: "Orthopaedic",
  neurological: "Neurological",
  cardiopulmonary: "Cardiopulmonary",
  paediatric: "Paediatric",
  geriatric: "Geriatric",
  sports: "Sports",
  general: "General",
};

export default function PhysioSettings() {
  const { toast } = useToast();
  const [settings, setSettings] = useState<PhysioModuleSettings | null>(null);
  const [branches, setBranches] = useState<BranchLite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  // Local rate edits keyed by rate name. We let the user type freely
  // (including empty intermediate states) and only commit numeric
  // values on blur/save so backspacing through "1500" → "" doesn't
  // immediately PUT a NaN.
  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({});
  const [gstDraft, setGstDraft] = useState<string>("");
  // Section 12 — operational defaults. Same draft pattern as billing
  // rates: free typing, commit numeric values on Save.
  const [generalDrafts, setGeneralDrafts] = useState<{
    sessionMinutes: string;
    graceMinutes: string;
    reviewWeeks: string;
  }>({ sessionMinutes: "", graceMinutes: "", reviewWeeks: "" });
  // Outcome-score config — local working copy of the {specialty: scores}
  // map. Specialty-level "add new instrument" inputs live here too so a
  // half-typed score doesn't leak across specialties.
  const [outcomeDraft, setOutcomeDraft] = useState<PhysioOutcomeScoreConfig>({});
  // Per-specialty "add custom instrument" display-name input. Admins
  // pick canonical instruments from the multi-select; the only free
  // text left is a named custom ("other") label, stored as
  // `other:<label>` so it round-trips a human name while still
  // collapsing to the canonical `other` code in the dropdowns.
  const [outcomeCustomLabel, setOutcomeCustomLabel] = useState<Record<string, string>>({});
  const [newSpecialty, setNewSpecialty] = useState<string>("");
  // Notification templates — keyed by template, full editable shape.
  const [templateDrafts, setTemplateDrafts] = useState<
    Record<PhysioNotificationTemplateKey, PhysioNotificationTemplate>
  >({} as Record<PhysioNotificationTemplateKey, PhysioNotificationTemplate>);
  // Task #1157 — current physio's per-type notification mutes. We
  // hold the full muted-types list so PUT semantics ("replace the
  // set") are obvious. Loaded in the same useEffect as settings; if
  // the GET fails (e.g. non-physio user) we silently leave the
  // section disabled rather than showing an error toast.
  const [mutedTypes, setMutedTypes] = useState<string[]>([]);
  const [mutedLoaded, setMutedLoaded] = useState(false);
  const [mutingType, setMutingType] = useState<string | null>(null);
  // Task #1210 — catalogue of physio-recipient notification types
  // returned alongside `mutedTypes` from the same GET. We default to
  // an empty array so an older backend (no `availableTypes` in the
  // response) renders no rows rather than crashing — that matches
  // the prior behaviour of "non-physio user → blank section".
  const [availableTypes, setAvailableTypes] = useState<
    PhysioNotificationPreferenceType[]
  >([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [s, bRes] = await Promise.allSettled([
          physioApi.getSettings(),
          authFetch(`/api/auth/branches`).then((r) => (r.ok ? r.json() : [])),
        ]);
        if (cancelled) return;
        if (s.status === "fulfilled") {
          setSettings(s.value);
          // Seed the draft maps from the persisted values so the inputs
          // start as the canonical state and only diverge on user edit.
          const drafts: Record<string, string> = {};
          for (const k of PHYSIO_BILLING_RATE_KEYS) {
            drafts[k] = String(s.value.physioBillingRates[k] ?? 0);
          }
          setRateDrafts(drafts);
          setGstDraft(String(s.value.physioBillingGstRate ?? 0));
          setGeneralDrafts({
            sessionMinutes: String(s.value.physioDefaultSessionMinutes ?? 30),
            graceMinutes: String(s.value.physioGracePeriodMinutes ?? 10),
            reviewWeeks: String(s.value.physioProgressReviewWeeks ?? 4),
          });
          setOutcomeDraft({ ...s.value.physioOutcomeScoreConfig });
          setTemplateDrafts({
            ...(s.value.physioNotificationTemplates as Record<
              PhysioNotificationTemplateKey,
              PhysioNotificationTemplate
            >),
          });
        } else {
          setError((s.reason as Error).message);
        }
        if (bRes.status === "fulfilled" && Array.isArray(bRes.value)) {
          setBranches(bRes.value as BranchLite[]);
        }
        // Task #1157 — best-effort load of the caller's notification
        // mutes. A failure here (e.g. RBAC says no, or the prefs
        // table hasn't been touched yet) leaves `mutedTypes` empty
        // and `mutedLoaded=true`, which renders the toggle as "off".
        try {
          const prefs = await physioNotificationsApi.getPreferences();
          if (!cancelled) {
            setMutedTypes(prefs.mutedTypes);
            // Task #1210 — render one row per registry-projected
            // type. Older backends omit `availableTypes`; in that
            // case we fall back to the two original hard-coded types
            // so the section still works while a deploy is rolling.
            setAvailableTypes(
              prefs.availableTypes && prefs.availableTypes.length > 0
                ? prefs.availableTypes
                : [
                    { type: "physio_review_due", label: "Progress review due", gated: true },
                    { type: "physio_late_arrival", label: "Patient running late", gated: true },
                  ],
            );
          }
        } catch {
          if (!cancelled) {
            setMutedTypes([]);
            setAvailableTypes([]);
          }
        } finally {
          if (!cancelled) setMutedLoaded(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Fan-out save: updates `settings` optimistically, calls PUT, rolls
  // back on failure so the toggle returns to its prior position. The
  // `key` doubles as both the saving spinner anchor and the optimistic
  // patch payload.
  const save = async (patch: PhysioSettingsUpdate, key: string, optimistic?: Partial<PhysioModuleSettings>) => {
    if (!settings) return;
    const prev = settings;
    if (optimistic) setSettings({ ...settings, ...optimistic });
    setSavingKey(key);
    try {
      const next = await physioApi.updateSettings(patch);
      setSettings(next);
      toast({ title: "Settings saved" });
    } catch (err) {
      setSettings(prev);
      toast({
        title: "Failed to save",
        description: (err as Error).message,
        variant: "destructive",
      });
    } finally {
      setSavingKey(null);
    }
  };

  const aiMasterOff = settings ? !settings.physioAiMasterEnabled : false;

  const enabledBranchSet = useMemo(
    () => new Set(settings?.physioEnabledBranches ?? []),
    [settings?.physioEnabledBranches],
  );

  return (
    <div className="p-6 max-w-5xl mx-auto" data-testid="page-physio-settings">
      <PhysioSubNav />
      <div className="flex items-center gap-3 mb-1">
        <Link
          href="/physio"
          className="text-sm text-muted-foreground hover:underline flex items-center gap-1"
          data-testid="link-physio-settings-back"
        >
          <ArrowLeft className="h-4 w-4" /> Physio
        </Link>
      </div>
      <div className="flex items-center gap-3 mb-6">
        <SettingsIcon className="h-6 w-6 text-emerald-600" />
        <h1 className="text-2xl font-semibold" data-testid="text-physio-settings-title">
          Physiotherapy module settings
        </h1>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground" data-testid="text-physio-settings-loading">
          Loading settings…
        </div>
      ) : error || !settings ? (
        <div
          className="rounded-md border border-red-300 bg-red-50 dark:bg-red-950 p-3 text-sm text-red-700 dark:text-red-200"
          data-testid="text-physio-settings-error"
        >
          {error ?? "Settings unavailable."}
        </div>
      ) : (
        <div className="space-y-6">
          {/* ── Module enable / branches ──────────────────────────── */}
          <Section
            title="Module enablement"
            icon={<Building2 className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-module"
          >
            <Row
              label="Enable Physiotherapy module"
              hint="Master switch for the entire physio addon. When off, clinical pages are hidden and APIs return 403."
              testid="row-physio-module-enabled"
            >
              <Switch
                checked={settings.physioModuleEnabled}
                disabled={savingKey === "physioModuleEnabled"}
                onCheckedChange={(v) =>
                  save(
                    { physioModuleEnabled: v },
                    "physioModuleEnabled",
                    { physioModuleEnabled: v },
                  )
                }
                data-testid="switch-physio-module-enabled"
              />
            </Row>
            {settings.physioEnabledAt ? (
              <div className="text-xs text-muted-foreground px-1" data-testid="text-physio-module-enabled-at">
                Last enabled {new Date(settings.physioEnabledAt).toLocaleString()}
                {settings.physioEnabledBy ? ` by user #${settings.physioEnabledBy}` : ""}.
              </div>
            ) : null}
            <Row
              label="Branch enablement"
              hint="Empty list = enabled in every branch. Selecting branches restricts the module to those locations."
              testid="row-physio-branches"
            >
              {branches.length === 0 ? (
                <span className="text-xs text-muted-foreground">
                  No branches available — module will run org-wide.
                </span>
              ) : (
                <div className="flex flex-wrap gap-2 max-w-lg justify-end">
                  {branches.map((b) => {
                    const on = enabledBranchSet.has(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => {
                          const next = on
                            ? settings.physioEnabledBranches.filter((id) => id !== b.id)
                            : [...settings.physioEnabledBranches, b.id];
                          save(
                            { physioEnabledBranches: next },
                            `branch-${b.id}`,
                            { physioEnabledBranches: next },
                          );
                        }}
                        disabled={savingKey === `branch-${b.id}` || !settings.physioModuleEnabled}
                        className={
                          "rounded-full border px-3 py-1 text-xs transition-colors " +
                          (on
                            ? "bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700"
                            : "bg-card text-muted-foreground hover:bg-accent")
                        }
                        data-testid={`chip-physio-branch-${b.id}`}
                      >
                        {b.code ?? b.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </Row>
          </Section>

          {/* ── IPD integration ──────────────────────────────────── */}
          <Section
            title="IPD integration"
            icon={<Activity className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-ipd"
          >
            <Row
              label="Enable IPD post-surgical integration"
              hint="Turns on bedside physio orders, protocol-driven phases, and the surgeon-alert workflow for inpatients."
              testid="row-physio-ipd-integration"
            >
              <Switch
                checked={settings.physioIpdIntegration}
                disabled={savingKey === "physioIpdIntegration" || !settings.physioModuleEnabled}
                onCheckedChange={(v) =>
                  save(
                    { physioIpdIntegration: v },
                    "physioIpdIntegration",
                    { physioIpdIntegration: v },
                  )
                }
                data-testid="switch-physio-ipd-integration"
              />
            </Row>
            <Row
              label="Default phase-advancement authorisation"
              hint="Per-protocol override is also available on each rehab protocol. Defaults to physio-only when no override is set."
              testid="row-physio-phase-advance-default"
            >
              <span
                className="text-xs text-muted-foreground"
                data-testid="text-physio-phase-advance-default"
              >
                Configured per protocol — see Rehabilitation protocols.
              </span>
            </Row>
            <Row
              label="HEP portal"
              hint="Patient-facing home exercise programme portal. Disable to hide HEP send buttons."
              testid="row-physio-hep-portal"
            >
              <Switch
                checked={settings.physioHepPortalEnabled}
                disabled={savingKey === "physioHepPortalEnabled" || !settings.physioModuleEnabled}
                onCheckedChange={(v) =>
                  save(
                    { physioHepPortalEnabled: v },
                    "physioHepPortalEnabled",
                    { physioHepPortalEnabled: v },
                  )
                }
                data-testid="switch-physio-hep-portal"
              />
            </Row>
            <Row
              label="Tele-physio sessions"
              hint="Allow physios to conduct sessions remotely with video consult support."
              testid="row-physio-tele"
            >
              <Switch
                checked={settings.physioTelePhysioEnabled}
                disabled={savingKey === "physioTelePhysioEnabled" || !settings.physioModuleEnabled}
                onCheckedChange={(v) =>
                  save(
                    { physioTelePhysioEnabled: v },
                    "physioTelePhysioEnabled",
                    { physioTelePhysioEnabled: v },
                  )
                }
                data-testid="switch-physio-tele"
              />
            </Row>
          </Section>

          {/* ── General settings ────────────────────────────────── */}
          <Section
            title="General settings"
            icon={<SettingsIcon className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-general"
          >
            <div className="grid sm:grid-cols-3 gap-3 mb-3">
              <label
                className="flex flex-col gap-1 text-sm"
                data-testid="field-physio-session-minutes"
              >
                <span className="text-muted-foreground">Default session duration (min)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={5}
                  max={240}
                  step={5}
                  value={generalDrafts.sessionMinutes}
                  onChange={(e) =>
                    setGeneralDrafts((d) => ({ ...d, sessionMinutes: e.target.value }))
                  }
                  className="rounded border bg-background px-2 py-1.5"
                  data-testid="input-physio-session-minutes"
                />
              </label>
              <label
                className="flex flex-col gap-1 text-sm"
                data-testid="field-physio-grace-minutes"
              >
                <span className="text-muted-foreground">Late grace period (min)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={120}
                  step={1}
                  value={generalDrafts.graceMinutes}
                  onChange={(e) =>
                    setGeneralDrafts((d) => ({ ...d, graceMinutes: e.target.value }))
                  }
                  className="rounded border bg-background px-2 py-1.5"
                  data-testid="input-physio-grace-minutes"
                />
              </label>
              <label
                className="flex flex-col gap-1 text-sm"
                data-testid="field-physio-review-weeks"
              >
                <span className="text-muted-foreground">Progress review interval (weeks)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={52}
                  step={1}
                  value={generalDrafts.reviewWeeks}
                  onChange={(e) =>
                    setGeneralDrafts((d) => ({ ...d, reviewWeeks: e.target.value }))
                  }
                  className="rounded border bg-background px-2 py-1.5"
                  data-testid="input-physio-review-weeks"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={savingKey === "general" || !settings.physioModuleEnabled}
              onClick={() => {
                const sm = Number(generalDrafts.sessionMinutes);
                const gm = Number(generalDrafts.graceMinutes);
                const rw = Number(generalDrafts.reviewWeeks);
                const patch: PhysioSettingsUpdate = {};
                if (Number.isFinite(sm) && sm >= 5 && sm <= 240) {
                  patch.physioDefaultSessionMinutes = Math.round(sm);
                }
                if (Number.isFinite(gm) && gm >= 0 && gm <= 120) {
                  patch.physioGracePeriodMinutes = Math.round(gm);
                }
                if (Number.isFinite(rw) && rw >= 1 && rw <= 52) {
                  patch.physioProgressReviewWeeks = Math.round(rw);
                }
                save(patch, "general", patch as Partial<PhysioModuleSettings>);
              }}
              className="mb-4 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700 disabled:opacity-60"
              data-testid="button-physio-general-save"
            >
              <Save className="h-4 w-4" /> Save defaults
            </button>
            <Row
              label="Notify therapist when a patient is running late"
              hint="When the auto-promote flips a session to ‘late’ (past the grace period above), the assigned therapist gets an in-app + WhatsApp nudge. Turn off to silence the alert."
              testid="row-physio-late-arrival-notify"
            >
              <Switch
                checked={settings.physioLateArrivalNotifyEnabled}
                disabled={
                  savingKey === "physioLateArrivalNotifyEnabled" || !settings.physioModuleEnabled
                }
                onCheckedChange={(v) =>
                  save(
                    { physioLateArrivalNotifyEnabled: v },
                    "physioLateArrivalNotifyEnabled",
                    { physioLateArrivalNotifyEnabled: v },
                  )
                }
                data-testid="switch-physio-late-arrival-notify"
              />
            </Row>
            <Row
              label="Session recording"
              hint="When on, session notes can attach video / audio recordings (subject to patient consent captured at intake)."
              testid="row-physio-session-recording"
            >
              <Switch
                checked={settings.physioSessionRecordingEnabled}
                disabled={
                  savingKey === "physioSessionRecordingEnabled" || !settings.physioModuleEnabled
                }
                onCheckedChange={(v) =>
                  save(
                    { physioSessionRecordingEnabled: v },
                    "physioSessionRecordingEnabled",
                    { physioSessionRecordingEnabled: v },
                  )
                }
                data-testid="switch-physio-session-recording"
              />
            </Row>
          </Section>

          {/* ── Billing rates ────────────────────────────────────── */}
          <Section
            title="Billing rates"
            icon={<Receipt className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-billing"
          >
            <div className="grid sm:grid-cols-2 gap-3 mb-3">
              {PHYSIO_BILLING_RATE_KEYS.map((k) => (
                <label
                  key={k}
                  className="flex flex-col gap-1 text-sm"
                  data-testid={`field-physio-rate-${k}`}
                >
                  <span className="text-muted-foreground">{BILLING_LABELS[k]}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.01"
                    value={rateDrafts[k] ?? ""}
                    onChange={(e) => setRateDrafts((d) => ({ ...d, [k]: e.target.value }))}
                    className="rounded border bg-background px-2 py-1.5"
                    data-testid={`input-physio-rate-${k}`}
                  />
                </label>
              ))}
              <label className="flex flex-col gap-1 text-sm" data-testid="field-physio-gst">
                <span className="text-muted-foreground">GST rate (%)</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={100}
                  step="0.01"
                  value={gstDraft}
                  onChange={(e) => setGstDraft(e.target.value)}
                  className="rounded border bg-background px-2 py-1.5"
                  data-testid="input-physio-gst"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={savingKey === "billing"}
              onClick={() => {
                const rates: Partial<PhysioBillingRates> = {};
                for (const k of PHYSIO_BILLING_RATE_KEYS) {
                  const n = Number(rateDrafts[k]);
                  if (Number.isFinite(n) && n >= 0) rates[k] = n;
                }
                const gst = Number(gstDraft);
                const patch: PhysioSettingsUpdate = {
                  physioBillingRates: rates,
                  ...(Number.isFinite(gst) && gst >= 0 && gst <= 100 ? { physioBillingGstRate: gst } : {}),
                };
                save(patch, "billing");
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700 disabled:opacity-60"
              data-testid="button-physio-billing-save"
            >
              <Save className="h-4 w-4" /> Save billing rates
            </button>
          </Section>

          {/* ── Outcome scores & libraries (links / informational) ── */}
          <Section
            title="Clinical content"
            icon={<Activity className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-content"
          >
            <div data-testid="row-physio-outcome-config" className="space-y-3">
              <div>
                <div className="text-sm font-medium">Outcome score configuration</div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  Outcome instruments enabled per physio specialty. Patients seen in a
                  specialty only see these instruments in the outcome tracker dropdown.
                </div>
              </div>
              <div className="space-y-2">
                {Object.keys(outcomeDraft).length === 0 ? (
                  <div className="text-xs text-muted-foreground">
                    No specialties configured. Add one below to start enabling instruments.
                  </div>
                ) : null}
                {Object.entries(outcomeDraft).map(([spec, scores]) => (
                  <div
                    key={spec}
                    className="rounded border bg-background/50 px-3 py-2"
                    data-testid={`row-physio-outcome-spec-${spec}`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="text-sm font-medium">
                        {OUTCOME_SPECIALTY_LABELS[spec] ?? spec}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setOutcomeDraft((d) => {
                            const next = { ...d };
                            delete next[spec];
                            return next;
                          });
                        }}
                        className="text-xs text-red-600 hover:underline"
                        data-testid={`button-physio-outcome-spec-remove-${spec}`}
                      >
                        Remove specialty
                      </button>
                    </div>
                    {/*
                      Multi-select of the curated canonical instruments
                      (Task #1097). Replaces the old free-text input so
                      admins can only enable instruments the assessment
                      + tracker dropdowns understand — no more silent
                      misconfiguration from typos / unknown aliases.
                    */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1 mb-2">
                      {OUTCOME_INSTRUMENT_OPTIONS.map((opt) => {
                        const checked = scores.includes(opt.code);
                        return (
                          <label
                            key={opt.code}
                            className="flex items-center gap-2 text-xs cursor-pointer select-none"
                            data-testid={`option-physio-outcome-${spec}-${opt.code}`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const on = e.target.checked;
                                setOutcomeDraft((d) => {
                                  const cur = d[spec] ?? [];
                                  const next = on
                                    ? Array.from(new Set([...cur, opt.code]))
                                    : cur.filter((x) => x !== opt.code);
                                  return { ...d, [spec]: next };
                                });
                              }}
                              className="h-3.5 w-3.5 rounded border"
                              data-testid={`checkbox-physio-outcome-${spec}-${opt.code}`}
                            />
                            <span>{opt.label}</span>
                          </label>
                        );
                      })}
                    </div>
                    {/* Custom ("other") instruments with a display name. */}
                    <div className="mt-1 border-t pt-2">
                      <div className="text-[11px] uppercase tracking-wide text-muted-foreground mb-1">
                        Custom instruments
                      </div>
                      {scores.filter(isCustomInstrument).length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 mb-1.5">
                          {scores.filter(isCustomInstrument).map((s) => (
                            <span
                              key={s}
                              className="inline-flex items-center gap-1 rounded-full bg-sky-100 dark:bg-sky-900/30 text-sky-800 dark:text-sky-200 px-2 py-0.5 text-xs"
                              data-testid={`chip-physio-outcome-${spec}-custom`}
                            >
                              {customInstrumentLabel(s)}
                              <button
                                type="button"
                                onClick={() => {
                                  setOutcomeDraft((d) => ({
                                    ...d,
                                    [spec]: (d[spec] ?? []).filter((x) => x !== s),
                                  }));
                                }}
                                className="opacity-60 hover:opacity-100"
                                aria-label={`Remove ${customInstrumentLabel(s)}`}
                                data-testid={`button-physio-outcome-remove-custom-${spec}`}
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      ) : null}
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          placeholder="Custom instrument name"
                          value={outcomeCustomLabel[spec] ?? ""}
                          onChange={(e) =>
                            setOutcomeCustomLabel((m) => ({ ...m, [spec]: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              const v = (outcomeCustomLabel[spec] ?? "").trim();
                              if (!v) return;
                              setOutcomeDraft((d) => ({
                                ...d,
                                [spec]: Array.from(
                                  new Set([...(d[spec] ?? []), formatCustomInstrument(v)]),
                                ),
                              }));
                              setOutcomeCustomLabel((m) => ({ ...m, [spec]: "" }));
                            }
                          }}
                          maxLength={53}
                          className="flex-1 rounded border bg-background px-2 py-1 text-xs"
                          data-testid={`input-physio-outcome-add-${spec}`}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const v = (outcomeCustomLabel[spec] ?? "").trim();
                            if (!v) return;
                            setOutcomeDraft((d) => ({
                              ...d,
                              [spec]: Array.from(
                                new Set([...(d[spec] ?? []), formatCustomInstrument(v)]),
                              ),
                            }));
                            setOutcomeCustomLabel((m) => ({ ...m, [spec]: "" }));
                          }}
                          className="rounded border px-2 py-1 text-xs hover:bg-accent"
                          data-testid={`button-physio-outcome-add-${spec}`}
                        >
                          Add custom
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
                <div className="flex items-center gap-2 pt-1">
                  <input
                    type="text"
                    placeholder="Add specialty key (e.g. womens_health)"
                    value={newSpecialty}
                    onChange={(e) => setNewSpecialty(e.target.value)}
                    className="flex-1 rounded border bg-background px-2 py-1 text-xs"
                    data-testid="input-physio-outcome-new-specialty"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const key = newSpecialty.trim().toLowerCase().replace(/\s+/g, "_");
                      if (!key) return;
                      setOutcomeDraft((d) => ({ ...d, [key]: d[key] ?? [] }));
                      setNewSpecialty("");
                    }}
                    className="rounded border px-2 py-1 text-xs hover:bg-accent"
                    data-testid="button-physio-outcome-add-specialty"
                  >
                    Add specialty
                  </button>
                </div>
                <button
                  type="button"
                  disabled={savingKey === "outcomeConfig" || !settings.physioModuleEnabled}
                  onClick={() =>
                    save(
                      { physioOutcomeScoreConfig: outcomeDraft },
                      "outcomeConfig",
                      { physioOutcomeScoreConfig: outcomeDraft },
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700 disabled:opacity-60"
                  data-testid="button-physio-outcome-save"
                >
                  <Save className="h-4 w-4" /> Save outcome config
                </button>
              </div>
            </div>
            <LinkRow
              label="Rehabilitation protocols"
              hint="Phase definitions, progression criteria, and per-protocol authorisation overrides."
              href="/physio/ipd-orders"
              cta="Manage protocols"
              testid="row-physio-protocols"
            />
            <LinkRow
              label="Exercise library"
              hint="Add, edit, and tag exercises used in HEPs and treatment plans."
              href="/physio/library"
              cta="Open library"
              testid="row-physio-library"
            />
          </Section>

          {/* ── AI feature toggles ───────────────────────────────── */}
          <Section
            title="AI features"
            icon={<Sparkles className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-ai"
          >
            {aiMasterOff ? (
              <div
                className="mb-3 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950 p-2 text-xs"
                data-testid="alert-physio-ai-master-off"
              >
                <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5" />
                <div>
                  Master switch is off — every AI function below is disabled regardless of its
                  individual toggle.
                </div>
              </div>
            ) : null}
            <div className="space-y-1">
              {PHYSIO_AI_FLAG_KEYS.map((k) => {
                const meta = AI_FLAG_LABELS[k];
                const isMaster = k === "physioAiMasterEnabled";
                const value = settings[k];
                const disabled =
                  savingKey === k ||
                  !settings.physioModuleEnabled ||
                  (!isMaster && aiMasterOff);
                return (
                  <Row
                    key={k}
                    label={meta.label}
                    hint={meta.hint}
                    testid={`row-physio-ai-${k}`}
                    emphasised={isMaster}
                  >
                    <Switch
                      checked={value}
                      disabled={disabled}
                      onCheckedChange={(v) => save({ [k]: v } as PhysioSettingsUpdate, k, { [k]: v } as Partial<PhysioModuleSettings>)}
                      data-testid={`switch-physio-ai-${k}`}
                    />
                  </Row>
                );
              })}
            </div>
          </Section>

          {/* ── Personal notification preferences (Task #1157) ──── */}
          <Section
            title="Notification preferences"
            icon={<Bell className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-notification-prefs"
          >
            <div className="text-xs text-muted-foreground mb-3">
              Personal preferences for the signed-in physio. Muting a
              type pauses every channel (in-app + email) for those
              reminders until you turn it back on. Per-episode snoozes
              are managed from the episode's Progress tab.
            </div>
            {/*
              Task #1210 — render one row per physio-recipient
              notification type from the registry instead of
              hand-rolling each row. The two original types
              (`physio_review_due` from Task #1157 and
              `physio_late_arrival` from Task #1202) now flow through
              the same loop, alongside `physio_hep_alert` and
              `physio_ai_soap_ready` whose dispatch sites learned to
              honour the per-physio mute in the same task. A type
              whose dispatch site is not yet wired (`gated=false`)
              still saves the toggle (the storage is type-keyed) but
              renders a "coming soon" tooltip so the gap is visible.
            */}
            {availableTypes.map((entry) => {
              const isMuted = mutedTypes.includes(entry.type);
              const isSaving = mutingType === entry.type;
              const switchEl = (
                <Switch
                  checked={isMuted}
                  disabled={
                    !mutedLoaded ||
                    isSaving ||
                    !settings.physioModuleEnabled
                  }
                  onCheckedChange={async (v) => {
                    const prev = mutedTypes;
                    const next = v
                      ? Array.from(new Set([...prev, entry.type]))
                      : prev.filter((t) => t !== entry.type);
                    setMutedTypes(next);
                    setMutingType(entry.type);
                    try {
                      const r = await physioNotificationsApi.setPreferences(next);
                      setMutedTypes(r.mutedTypes);
                      toast({
                        title: v
                          ? `Muted: ${entry.label}`
                          : `Un-muted: ${entry.label}`,
                      });
                    } catch (err) {
                      setMutedTypes(prev);
                      toast({
                        title: "Could not save preference",
                        description: (err as Error).message,
                        variant: "destructive",
                      });
                    } finally {
                      setMutingType(null);
                    }
                  }}
                  data-testid={`switch-physio-mute-${entry.type}`}
                />
              );
              return (
                <Row
                  key={entry.type}
                  label={
                    entry.gated
                      ? `Mute: ${entry.label}`
                      : `Mute: ${entry.label} (coming soon)`
                  }
                  hint={
                    entry.gated
                      ? "When on, this notification is suppressed for you across every channel it would normally use. Org-wide admin toggles still apply."
                      : "Your preference is saved, but the dispatcher does not yet honour this mute. It will start working once the dispatch site for this notification type is wired up."
                  }
                  testid={`row-physio-mute-${entry.type}`}
                >
                  {entry.gated ? (
                    switchEl
                  ) : (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span data-testid={`tooltip-physio-mute-${entry.type}-trigger`}>
                            {switchEl}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="left" className="max-w-xs text-xs">
                          Coming soon — the dispatch path for this
                          notification has not been wired to honour
                          the mute yet. Your preference is saved and
                          will take effect as soon as it is.
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </Row>
              );
            })}
          </Section>

          {/* ── Notification templates ───────────────────────────── */}
          <Section
            title="Notification templates"
            icon={<Bell className="h-4 w-4 text-emerald-600" />}
            testid="section-physio-notifications"
          >
            <div className="text-xs text-muted-foreground mb-3">
              Edit subject, body and channels per template. Use{" "}
              <code className="px-1 rounded bg-muted">{"{{patient_name}}"}</code>,{" "}
              <code className="px-1 rounded bg-muted">{"{{appointment_time}}"}</code> and{" "}
              <code className="px-1 rounded bg-muted">{"{{appointment_date}}"}</code> as
              placeholders. Save commits all template changes at once.
            </div>
            <div className="space-y-3">
              {PHYSIO_NOTIFICATION_TEMPLATE_KEYS.map((tk) => {
                const meta = NOTIFICATION_TEMPLATE_LABELS[tk];
                const tpl = templateDrafts[tk];
                if (!tpl) return null;
                return (
                  <div
                    key={tk}
                    className="rounded border bg-background/50 px-3 py-2 space-y-1.5"
                    data-testid={`row-physio-template-${tk}`}
                  >
                    <div className="text-sm font-medium">{meta.label}</div>
                    <div className="text-xs text-muted-foreground">{meta.hint}</div>
                    <input
                      type="text"
                      placeholder="Subject (optional)"
                      value={tpl.subject ?? ""}
                      onChange={(e) =>
                        setTemplateDrafts((t) => ({
                          ...t,
                          [tk]: { ...t[tk], subject: e.target.value },
                        }))
                      }
                      className="w-full rounded border bg-background px-2 py-1 text-sm"
                      data-testid={`input-physio-template-subject-${tk}`}
                    />
                    <textarea
                      rows={2}
                      placeholder="Message body"
                      value={tpl.body}
                      onChange={(e) =>
                        setTemplateDrafts((t) => ({
                          ...t,
                          [tk]: { ...t[tk], body: e.target.value },
                        }))
                      }
                      className="w-full rounded border bg-background px-2 py-1 text-sm font-mono"
                      data-testid={`input-physio-template-body-${tk}`}
                    />
                    <div className="flex items-center gap-3 text-xs">
                      <span className="text-muted-foreground">Channels:</span>
                      {NOTIFICATION_CHANNELS.map((ch) => {
                        const on = tpl.channels.includes(ch);
                        return (
                          <label
                            key={ch}
                            className="inline-flex items-center gap-1 cursor-pointer select-none"
                            data-testid={`label-physio-template-channel-${tk}-${ch}`}
                          >
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => {
                                setTemplateDrafts((t) => {
                                  const cur = t[tk];
                                  const channels = on
                                    ? cur.channels.filter((c) => c !== ch)
                                    : [...cur.channels, ch];
                                  return { ...t, [tk]: { ...cur, channels } };
                                });
                              }}
                              data-testid={`checkbox-physio-template-channel-${tk}-${ch}`}
                            />
                            <span className="capitalize">{ch}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              disabled={savingKey === "templates" || !settings.physioModuleEnabled}
              onClick={() => {
                // Filter out templates with empty bodies — the server schema
                // requires `body.min(1)`. We send the full set of valid
                // templates so admins can revert by saving over.
                const patch: PhysioSettingsUpdate["physioNotificationTemplates"] = {};
                for (const tk of PHYSIO_NOTIFICATION_TEMPLATE_KEYS) {
                  const tpl = templateDrafts[tk];
                  if (!tpl || !tpl.body || !tpl.body.trim()) continue;
                  patch[tk] = {
                    body: tpl.body,
                    ...(tpl.subject ? { subject: tpl.subject } : {}),
                    channels: tpl.channels,
                  };
                }
                save(
                  { physioNotificationTemplates: patch },
                  "templates",
                );
              }}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-700 disabled:opacity-60"
              data-testid="button-physio-templates-save"
            >
              <Save className="h-4 w-4" /> Save templates
            </button>
          </Section>
        </div>
      )}
    </div>
  );
}

function Section({
  title,
  icon,
  children,
  testid,
}: {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  testid: string;
}) {
  return (
    <section className="rounded-md border bg-card" data-testid={testid}>
      <header className="flex items-center gap-2 px-4 py-3 border-b">
        {icon}
        <h2 className="text-sm font-medium">{title}</h2>
      </header>
      <div className="p-4 space-y-3">{children}</div>
    </section>
  );
}

function Row({
  label,
  hint,
  children,
  testid,
  emphasised,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  testid: string;
  emphasised?: boolean;
}) {
  return (
    <div
      className={
        "flex items-start gap-3 py-1.5 " + (emphasised ? "border-b pb-3 mb-1" : "")
      }
      data-testid={testid}
    >
      <div className="flex-1 min-w-0">
        <div className={"text-sm " + (emphasised ? "font-semibold" : "font-medium")}>{label}</div>
        {hint ? <div className="text-xs text-muted-foreground mt-0.5">{hint}</div> : null}
      </div>
      <div className="shrink-0 pl-2">{children}</div>
    </div>
  );
}

function LinkRow({
  label,
  hint,
  href,
  cta,
  testid,
}: {
  label: string;
  hint: string;
  href: string;
  cta: string;
  testid: string;
}) {
  return (
    <div className="flex items-center gap-3 py-1.5" data-testid={testid}>
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-xs text-muted-foreground mt-0.5">{hint}</div>
      </div>
      <Link
        href={href}
        className="inline-flex items-center gap-1 rounded-md border bg-card px-3 py-1.5 text-xs hover:bg-accent"
        data-testid={`${testid}-link`}
      >
        {cta} <ExternalLink className="h-3 w-3" />
      </Link>
    </div>
  );
}
