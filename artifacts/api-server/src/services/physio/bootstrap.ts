import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Lazy table creation for the Physiotherapy & Rehabilitation addon.
 *
 * Mirrors the pattern used by `vc/bootstrap.ts`, `module-toggles`, and
 * `ai-bootstrap` — `CREATE TABLE IF NOT EXISTS` from raw SQL on first
 * request rather than relying on a migration runner.
 *
 * The Drizzle declarations in `lib/db/src/schema/physio.ts` exist for
 * type-safety; this module is what actually puts the tables in the DB.
 * Both must stay in sync — when you change a column here, change it in
 * the schema file too.
 *
 * `bootstrapPhysioTables()` is invoked once at server startup from
 * `index.ts`. `ensurePhysioTables()` is the request-time entry-point
 * that the middleware calls; both fold to the same shared promise so
 * the DDL only runs once per process.
 */

let ddlPromise: Promise<void> | null = null;

export function ensurePhysioTables(): Promise<void> {
  if (!ddlPromise) {
    ddlPromise = runPhysioDdl().catch((e) => {
      ddlPromise = null;
      console.error("[physio/bootstrap] DDL failed:", e);
      throw e;
    });
  }
  return ddlPromise;
}

export async function bootstrapPhysioTables(): Promise<void> {
  await ensurePhysioTables();
}

async function runPhysioDdl(): Promise<void> {
  // ── org_settings: addon master flags (Section 1) ──
  // ALTER ... ADD COLUMN IF NOT EXISTS is idempotent.
  await db.execute(sql`
    ALTER TABLE org_settings
      ADD COLUMN IF NOT EXISTS physio_module_enabled       BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS physio_enabled_branches     JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS physio_enabled_at           TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS physio_disabled_at          TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS physio_enabled_by           INTEGER,
      ADD COLUMN IF NOT EXISTS physio_ipd_integration      BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS physio_hep_portal_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_tele_physio_enabled  BOOLEAN NOT NULL DEFAULT FALSE,
      -- Phase 10: per-org AI feature toggles. Master flag gates the
      -- whole physio AI surface; per-function flags allow Org Admins
      -- to selectively turn off generative features (e.g. SOAP draft)
      -- while keeping deterministic ones (MCID interpretation) on.
      ADD COLUMN IF NOT EXISTS physio_ai_master_enabled        BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_assessment_tools_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_treatment_plan_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_soap_enabled             BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_trajectory_enabled       BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_ipd_protocol_enabled     BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_phase_advance_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_no_show_enabled          BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_hep_compliance_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_outcome_interpret_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_discharge_enabled        BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_recovery_timeline_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_hep_suggest_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_movement_video_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS physio_ai_translate_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS physio_ai_surgeon_alert_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_ai_analytics_enabled        BOOLEAN NOT NULL DEFAULT TRUE,
      -- Section 11: configurable per-session-type rates and GST.
      -- Stored as JSONB so adding a session type later is a settings
      -- write rather than a DDL change. Keys mirror the spec session
      -- types: initial_assessment, treatment_session, progress_review,
      -- discharge_assessment, tele_physio_session, ipd_session.
      -- treatment_session is interpreted as a per-30-minutes rate and
      -- is multiplied by ceil(durationMinutes / 30) at billing time.
      ADD COLUMN IF NOT EXISTS physio_billing_rates       JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS physio_billing_gst_rate    NUMERIC(5,2) NOT NULL DEFAULT 0,
      -- Section 12: org-level operational defaults consumed by the
      -- appointments scheduler, the progress-review reminder cron, and
      -- the session-note recording UI. Stored as plain integers/booleans
      -- so the settings PUT can round-trip without JSONB merging.
      ADD COLUMN IF NOT EXISTS physio_default_session_minutes  INTEGER NOT NULL DEFAULT 30,
      ADD COLUMN IF NOT EXISTS physio_grace_period_minutes     INTEGER NOT NULL DEFAULT 10,
      -- Task #1126: per-org toggle for the late-arrival therapist
      -- nudge fired by sessions.ts when the auto-promote
      -- present → late triggers. Default ON so existing orgs get the
      -- nudge as soon as the column lands; admins can flip it off
      -- from Physio Settings if they don't want the alerts.
      ADD COLUMN IF NOT EXISTS physio_late_arrival_notify_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS physio_progress_review_weeks    INTEGER NOT NULL DEFAULT 4,
      ADD COLUMN IF NOT EXISTS physio_session_recording_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      -- Section 12: outcome-score instrument enablement per specialty.
      -- Shape: { specialty: ["NPRS", "Oswestry", ...] }. Keys mirror
      -- the physio_assessments.specialty enum; values are score names
      -- consumed by the assessment + outcome tracker dropdowns.
      ADD COLUMN IF NOT EXISTS physio_outcome_score_config JSONB NOT NULL DEFAULT '{}'::jsonb,
      -- Section 12: notification template customisation. Shape:
      -- { templateKey: { subject?, body, channels: ["sms","email","whatsapp"] } }.
      -- Keys are appointment_reminder, hep_reminder, discharge_summary, etc.
      ADD COLUMN IF NOT EXISTS physio_notification_templates JSONB NOT NULL DEFAULT '{}'::jsonb
  `);

  // ── physio_referrals ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_referrals (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      patient_id INTEGER NOT NULL,
      uhid VARCHAR(64),
      referral_number VARCHAR(40),
      referral_source VARCHAR(20) NOT NULL,
      referring_doctor_id INTEGER,
      referring_dept VARCHAR(120),
      ipd_admission_id INTEGER,
      surgery_id INTEGER,
      diagnosis TEXT,
      icd10_code VARCHAR(20),
      referral_reason TEXT,
      urgency VARCHAR(15) NOT NULL DEFAULT 'routine',
      precautions TEXT,
      contraindications TEXT,
      weight_bearing_status VARCHAR(8),
      rom_restrictions JSONB,
      specific_instructions TEXT,
      referral_status VARCHAR(20) NOT NULL DEFAULT 'pending',
      assigned_physio_id INTEGER,
      priority_set_at TIMESTAMPTZ,
      accepted_at TIMESTAMPTZ,
      first_session_at TIMESTAMPTZ,
      discharged_at TIMESTAMPTZ,
      ai_protocol_suggested JSONB,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_referrals_org_branch_idx ON physio_referrals(org_id, branch_id);
    CREATE INDEX IF NOT EXISTS physio_referrals_patient_idx ON physio_referrals(patient_id);
    CREATE INDEX IF NOT EXISTS physio_referrals_status_idx ON physio_referrals(referral_status);
    -- Per-org uniqueness on the auto-generated business identifier so
    -- a concurrent-create race fails fast at the DB layer instead of
    -- silently issuing duplicate PHR numbers (review #2 fix).
    CREATE UNIQUE INDEX IF NOT EXISTS physio_referrals_org_number_uq
      ON physio_referrals(org_id, referral_number)
      WHERE referral_number IS NOT NULL;
  `);

  // ── physio_care_episodes ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_care_episodes (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      patient_id INTEGER NOT NULL,
      referral_id INTEGER,
      episode_number VARCHAR(40),
      episode_type VARCHAR(15) NOT NULL DEFAULT 'outpatient',
      ipd_admission_id INTEGER,
      primary_physio_id INTEGER,
      episode_status VARCHAR(15) NOT NULL DEFAULT 'active',
      start_date DATE,
      discharge_date DATE,
      diagnosis TEXT,
      icd10_primary VARCHAR(20),
      icd10_secondary JSONB,
      body_region VARCHAR(60),
      total_sessions_planned INTEGER,
      sessions_completed INTEGER NOT NULL DEFAULT 0,
      sessions_cancelled INTEGER NOT NULL DEFAULT 0,
      sessions_no_show INTEGER NOT NULL DEFAULT 0,
      ai_outcome_prediction JSONB,
      ai_recovery_timeline_days INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_episodes_org_branch_idx ON physio_care_episodes(org_id, branch_id);
    CREATE INDEX IF NOT EXISTS physio_episodes_patient_idx ON physio_care_episodes(patient_id);
    CREATE INDEX IF NOT EXISTS physio_episodes_status_idx ON physio_care_episodes(episode_status);
    CREATE UNIQUE INDEX IF NOT EXISTS physio_episodes_org_number_uq
      ON physio_care_episodes(org_id, episode_number)
      WHERE episode_number IS NOT NULL;
  `);

  // ── physio_initial_assessments ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_initial_assessments (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      assessment_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      assessment_type VARCHAR(15) NOT NULL DEFAULT 'initial',
      chief_complaint TEXT,
      onset_date DATE,
      onset_type VARCHAR(20),
      duration_weeks INTEGER,
      pain_score_nrs INTEGER,
      body_chart_data JSONB,
      aggravating_factors TEXT,
      easing_factors TEXT,
      previous_episodes BOOLEAN,
      previous_physio BOOLEAN,
      previous_physio_outcome TEXT,
      red_flags JSONB,
      yellow_flags JSONB,
      postural_findings TEXT,
      gait_findings TEXT,
      rom_measurements JSONB,
      strength_testing JSONB,
      special_tests JSONB,
      neurological_findings JSONB,
      functional_scores JSONB,
      clinical_impression TEXT,
      physio_diagnosis TEXT,
      icd10_suggestion VARCHAR(20),
      icd10_ai_suggested JSONB,
      precautions TEXT,
      contraindications TEXT,
      ai_assessment_summary TEXT,
      ai_special_tests_suggested JSONB,
      ai_diagnosis_suggestions JSONB,
      signed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_ia_episode_idx ON physio_initial_assessments(episode_id);
    CREATE INDEX IF NOT EXISTS physio_ia_patient_idx ON physio_initial_assessments(patient_id);
  `);
  // Phase 2: ensure signed_at column exists on legacy DBs that ran the
  // older DDL before the schema declaration grew the column.
  await db.execute(sql`
    ALTER TABLE physio_initial_assessments
      ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ
  `);

  // ── physio_treatment_plans ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_treatment_plans (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      plan_version INTEGER NOT NULL DEFAULT 1,
      plan_status VARCHAR(15) NOT NULL DEFAULT 'active',
      problems_list JSONB,
      short_term_goals JSONB,
      long_term_goals JSONB,
      planned_interventions JSONB,
      session_frequency INTEGER,
      programme_duration_weeks INTEGER,
      total_sessions_planned INTEGER,
      review_interval_sessions INTEGER NOT NULL DEFAULT 6,
      hep_included BOOLEAN NOT NULL DEFAULT FALSE,
      precautions TEXT,
      patient_consent BOOLEAN NOT NULL DEFAULT FALSE,
      patient_consent_at TIMESTAMPTZ,
      ai_plan_generated BOOLEAN NOT NULL DEFAULT FALSE,
      ai_plan_draft JSONB,
      therapist_modified BOOLEAN NOT NULL DEFAULT FALSE,
      ipd_protocol_id INTEGER,
      ipd_current_phase INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_plans_episode_idx ON physio_treatment_plans(episode_id);
  `);
  // Phase 3: invariants — at most one active plan per episode, and
  // plan_version is unique within an episode. Both indexes are created
  // idempotently so the bootstrap stays safe across re-runs.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS physio_plans_one_active_uq
      ON physio_treatment_plans(org_id, episode_id)
      WHERE plan_status = 'active'
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS physio_plans_version_uq
      ON physio_treatment_plans(org_id, episode_id, plan_version)
  `);

  // ── physio_session_notes ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_session_notes (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      episode_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      plan_id INTEGER,
      session_number INTEGER,
      session_date DATE,
      session_time TIME,
      duration_minutes INTEGER,
      attendance_status VARCHAR(20) NOT NULL DEFAULT 'present',
      cancellation_reason TEXT,
      pain_score INTEGER,
      hep_compliance VARCHAR(15),
      subjective_notes TEXT,
      objective_measurements JSONB,
      treatments_administered JSONB,
      response_to_treatment TEXT,
      adverse_reaction BOOLEAN NOT NULL DEFAULT FALSE,
      adverse_reaction_detail TEXT,
      assessment_notes TEXT,
      progress_status VARCHAR(20),
      plan_next_session TEXT,
      soap_subjective TEXT,
      soap_objective TEXT,
      soap_assessment TEXT,
      soap_plan TEXT,
      ai_soap_draft JSONB,
      ai_soap_generated BOOLEAN NOT NULL DEFAULT FALSE,
      ai_soap_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
      audio_file_path TEXT,
      medasr_transcript TEXT,
      medasr_transcript_status VARCHAR(20),
      ipd_session BOOLEAN NOT NULL DEFAULT FALSE,
      ipd_ward VARCHAR(80),
      ipd_bed_number VARCHAR(40),
      ipd_post_op_day INTEGER,
      billing_item_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_sessions_episode_date_idx ON physio_session_notes(episode_id, session_date);
    CREATE INDEX IF NOT EXISTS physio_sessions_physio_date_idx ON physio_session_notes(physio_id, session_date);
    CREATE INDEX IF NOT EXISTS physio_sessions_patient_idx ON physio_session_notes(patient_id);
  `);
  // Phase 4: signed_at column for session-note sign-off (idempotent).
  await db.execute(sql`
    ALTER TABLE physio_session_notes
      ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ
  `);
  // Section 11: session-type drives the billing rate that the
  // sign-off auto-bill helper looks up; billing_package_id links the
  // session to a pre-paid package so a per-session bill isn't created
  // a second time. Both are nullable for back-compat with legacy rows.
  await db.execute(sql`
    ALTER TABLE physio_session_notes
      ADD COLUMN IF NOT EXISTS session_type VARCHAR(30),
      ADD COLUMN IF NOT EXISTS billing_package_id INTEGER
  `);

  // ── physio_billing_packages ──
  // Pre-paid bundle of N sessions a patient buys up-front. The bill
  // for the package itself is created when the row is inserted (via
  // POST /physio/packages) and stored in `package_bill_id` so finance
  // sees the income at purchase time. `sessions_used` is incremented
  // atomically when a signed session links to the package; once it
  // reaches `total_sessions`, status flips to 'consumed'.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_billing_packages (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      patient_id INTEGER NOT NULL,
      episode_id INTEGER,
      package_name VARCHAR(120) NOT NULL,
      session_type VARCHAR(30) NOT NULL DEFAULT 'treatment_session',
      total_sessions INTEGER NOT NULL,
      sessions_used INTEGER NOT NULL DEFAULT 0,
      price_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
      currency VARCHAR(8) NOT NULL DEFAULT 'INR',
      status VARCHAR(15) NOT NULL DEFAULT 'active',
      valid_until DATE,
      package_bill_id INTEGER,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT physio_billing_packages_total_positive CHECK (total_sessions > 0),
      CONSTRAINT physio_billing_packages_used_nonneg CHECK (sessions_used >= 0),
      CONSTRAINT physio_billing_packages_used_lte_total CHECK (sessions_used <= total_sessions)
    );
    CREATE INDEX IF NOT EXISTS physio_packages_org_patient_idx ON physio_billing_packages(org_id, patient_id);
    CREATE INDEX IF NOT EXISTS physio_packages_episode_idx ON physio_billing_packages(episode_id);
    CREATE INDEX IF NOT EXISTS physio_packages_status_idx ON physio_billing_packages(status);
  `);

  // ── physio_progress_reviews ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_progress_reviews (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      review_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sessions_since_last INTEGER,
      pain_score INTEGER,
      rom_measurements JSONB,
      strength_testing JSONB,
      functional_scores JSONB,
      goals_review JSONB,
      ai_trajectory VARCHAR(20),
      ai_trajectory_detail TEXT,
      clinical_decision VARCHAR(20),
      plan_modification_notes TEXT,
      referring_doctor_notified BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_reviews_episode_idx ON physio_progress_reviews(episode_id);
  `);
  // Section 12 follow-ups: J4 scheduler nags on pending reviews whose
  // `scheduled_date` is in the past. The columns are added defensively
  // for installs that pre-date the org-level "progress review interval"
  // setting. The default is intentionally `completed` so legacy rows
  // already in the table — which were full clinical reviews recorded
  // before this column existed — get the right status on first ALTER
  // and stay visible in episode history. New `pending` placeholder
  // rows are inserted explicitly by the POST handler.
  await db.execute(sql`
    ALTER TABLE physio_progress_reviews
      ADD COLUMN IF NOT EXISTS scheduled_date DATE,
      ADD COLUMN IF NOT EXISTS review_status  VARCHAR(15) NOT NULL DEFAULT 'completed'
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS physio_reviews_pending_idx
      ON physio_progress_reviews(org_id, review_status, scheduled_date)
  `);

  // ── physio_discharge_assessments ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_discharge_assessments (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      discharge_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      discharge_reason VARCHAR(30),
      total_sessions_attended INTEGER,
      final_pain_score INTEGER,
      final_rom_measurements JSONB,
      final_functional_scores JSONB,
      outcome_summary TEXT,
      percentage_improvement JSONB,
      goals_achieved JSONB,
      goals_partial JSONB,
      goals_not_achieved JSONB,
      residual_limitations TEXT,
      discharge_hep_prescribed BOOLEAN NOT NULL DEFAULT FALSE,
      recommendations TEXT,
      return_if_needed BOOLEAN NOT NULL DEFAULT FALSE,
      referral_on_discharge TEXT,
      ai_discharge_summary TEXT,
      discharge_letter_sent BOOLEAN NOT NULL DEFAULT FALSE,
      discharge_letter_sent_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_discharge_episode_idx ON physio_discharge_assessments(episode_id);
  `);

  // ── physio_hep_programs ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_hep_programs (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      hep_name VARCHAR(200),
      hep_version INTEGER NOT NULL DEFAULT 1,
      hep_status VARCHAR(15) NOT NULL DEFAULT 'active',
      issued_date DATE,
      valid_until DATE,
      overall_frequency VARCHAR(80),
      special_instructions TEXT,
      pdf_url TEXT,
      sent_to_patient BOOLEAN NOT NULL DEFAULT FALSE,
      sent_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_hep_episode_idx ON physio_hep_programs(episode_id);
  `);

  // ── physio_hep_exercises ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_hep_exercises (
      id SERIAL PRIMARY KEY,
      hep_id INTEGER NOT NULL REFERENCES physio_hep_programs(id) ON DELETE CASCADE,
      exercise_library_id INTEGER,
      exercise_name VARCHAR(200) NOT NULL,
      description TEXT,
      sets INTEGER,
      reps INTEGER,
      hold_seconds INTEGER,
      frequency_per_day INTEGER,
      rest_between_sets INTEGER,
      body_position VARCHAR(120),
      equipment_needed TEXT,
      image_url TEXT,
      video_url TEXT,
      therapist_notes TEXT,
      pain_limit INTEGER,
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_hep_ex_hep_idx ON physio_hep_exercises(hep_id);
  `);

  // ── physio_hep_compliance_logs ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_hep_compliance_logs (
      id SERIAL PRIMARY KEY,
      hep_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      log_date DATE NOT NULL,
      exercises_completed JSONB,
      overall_compliance VARCHAR(10),
      patient_notes TEXT,
      logged_via VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_hep_log_hep_date_idx ON physio_hep_compliance_logs(hep_id, log_date);
    CREATE INDEX IF NOT EXISTS physio_hep_log_patient_idx ON physio_hep_compliance_logs(patient_id);
  `);

  // ── physio_ipd_rehab_orders ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_ipd_rehab_orders (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      ipd_admission_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      ordering_doctor_id INTEGER,
      physio_referral_id INTEGER,
      surgery_type VARCHAR(120),
      surgery_date DATE,
      post_op_day INTEGER,
      protocol_id INTEGER,
      weight_bearing_status VARCHAR(8),
      rom_restrictions JSONB,
      dressing_precautions TEXT,
      dvt_prophylaxis_status TEXT,
      pain_management_notes TEXT,
      surgeon_precautions TEXT,
      phase_advancement_auth VARCHAR(20),
      order_status VARCHAR(15) NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_ipd_orders_admission_idx ON physio_ipd_rehab_orders(ipd_admission_id);
  `);
  // Phase tracking columns added in Phase 11 (IPD bed-record integration).
  // current_phase_number is the active rehab protocol phase. When a phase
  // advancement is requested but waiting on surgeon sign-off, the proposed
  // phase is held in pending_phase_number until cleared.
  await db.execute(sql`
    ALTER TABLE physio_ipd_rehab_orders
      ADD COLUMN IF NOT EXISTS current_phase_number      INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS pending_phase_number      INTEGER,
      ADD COLUMN IF NOT EXISTS pending_phase_requested_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS pending_phase_requested_by INTEGER,
      ADD COLUMN IF NOT EXISTS last_phase_advanced_at    TIMESTAMPTZ
  `);

  // ── physio_ipd_surgeon_alerts ──
  // Surgeon alerts raised from IPD rehab orders. Persisted alongside
  // physio_notifications_log (which is per-episode) so the IPD page can
  // render an order-scoped alert history without a join through the
  // episode table. Kept lightweight on purpose — full delivery audit lives
  // in the central notifications system.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_ipd_surgeon_alerts (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      ipd_order_id INTEGER NOT NULL,
      ipd_admission_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      surgeon_id INTEGER,
      raised_by INTEGER,
      urgency VARCHAR(15) NOT NULL DEFAULT 'high',
      concern TEXT,
      message TEXT,
      ai_generated BOOLEAN NOT NULL DEFAULT FALSE,
      ai_model_used VARCHAR(40),
      acknowledged_at TIMESTAMPTZ,
      acknowledged_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_ipd_alerts_order_idx ON physio_ipd_surgeon_alerts(ipd_order_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS physio_ipd_alerts_admission_idx ON physio_ipd_surgeon_alerts(ipd_admission_id);
  `);

  // ── physio_rehab_protocols ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_rehab_protocols (
      id SERIAL PRIMARY KEY,
      org_id INTEGER,
      protocol_name VARCHAR(200) NOT NULL,
      surgery_type VARCHAR(120),
      body_region VARCHAR(60),
      protocol_version INTEGER NOT NULL DEFAULT 1,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_protocols_org_idx ON physio_rehab_protocols(org_id);
  `);

  // ── physio_protocol_phases ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_protocol_phases (
      id SERIAL PRIMARY KEY,
      protocol_id INTEGER NOT NULL REFERENCES physio_rehab_protocols(id) ON DELETE CASCADE,
      phase_number INTEGER NOT NULL,
      phase_name VARCHAR(120),
      phase_start_day INTEGER,
      phase_end_day INTEGER,
      goals JSONB,
      progression_criteria JSONB,
      precautions TEXT,
      default_exercises JSONB,
      allowed_interventions JSONB,
      display_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS physio_phases_protocol_idx ON physio_protocol_phases(protocol_id);
  `);

  // ── physio_exercise_library ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_exercise_library (
      id SERIAL PRIMARY KEY,
      org_id INTEGER,
      exercise_name VARCHAR(200) NOT NULL,
      alternate_names JSONB,
      body_region VARCHAR(60),
      exercise_type VARCHAR(30),
      difficulty_level VARCHAR(15),
      equipment TEXT,
      starting_position TEXT,
      instructions TEXT,
      common_errors TEXT,
      precautions TEXT,
      image_url TEXT,
      video_url TEXT,
      tags JSONB,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_exlib_org_idx ON physio_exercise_library(org_id);
    CREATE INDEX IF NOT EXISTS physio_exlib_region_idx ON physio_exercise_library(body_region);
  `);

  // ── physio_outcome_scores ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_outcome_scores (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      score_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      measurement_point VARCHAR(20),
      score_name VARCHAR(20) NOT NULL,
      raw_score NUMERIC(10,2),
      max_score NUMERIC(10,2),
      percentage_score NUMERIC(6,2),
      interpretation TEXT,
      change_from_baseline NUMERIC(10,2),
      mcid_achieved BOOLEAN,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_outcome_episode_idx ON physio_outcome_scores(episode_id);
  `);

  // ── physio_appointments ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_appointments (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      episode_id INTEGER,
      patient_id INTEGER NOT NULL,
      physio_id INTEGER,
      appointment_type VARCHAR(30) NOT NULL DEFAULT 'session',
      appointment_date DATE NOT NULL,
      start_time TIME NOT NULL,
      end_time TIME,
      duration_minutes INTEGER,
      appointment_status VARCHAR(15) NOT NULL DEFAULT 'scheduled',
      session_note_id INTEGER,
      billing_invoice_id INTEGER,
      cancellation_reason TEXT,
      no_show_risk_score INTEGER,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_appts_physio_date_idx ON physio_appointments(physio_id, appointment_date);
    CREATE INDEX IF NOT EXISTS physio_appts_patient_idx ON physio_appointments(patient_id);
    CREATE INDEX IF NOT EXISTS physio_appts_status_idx ON physio_appointments(appointment_status);
  `);
  // Task #1092: derived "late check-in" flag, written when a session
  // note logged against a matching appointment exceeds the org's
  // configured grace window (org_settings.physio_grace_period_minutes).
  // NULL means "on-time or never checked in"; a positive integer is
  // the lateness in whole minutes from start_time. The schedule UI
  // surfaces this as a Late badge so receptionists can see the tag
  // without joining session notes themselves.
  await db.execute(sql`
    ALTER TABLE physio_appointments
      ADD COLUMN IF NOT EXISTS late_by_minutes INTEGER
  `);

  // Patient self-service columns (Task #1081). Idempotent — older
  // installs without these columns will get them backfilled on boot.
  await db.execute(sql`
    ALTER TABLE physio_appointments
      ADD COLUMN IF NOT EXISTS patient_confirmed_at      TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS reschedule_requested_at   TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS reschedule_request_reason TEXT
  `);

  // ── physio_notifications_log ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_notifications_log (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER,
      appointment_id INTEGER,
      recipient_type VARCHAR(20),
      recipient_id INTEGER,
      notification_type VARCHAR(40),
      channel VARCHAR(20),
      message TEXT,
      sent_at TIMESTAMPTZ,
      delivered BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_notif_episode_idx ON physio_notifications_log(episode_id);
  `);
  // Task #1080 — wire dispatch status onto the audit log. Adding the
  // status/recipient/payload columns idempotently lets older deployments
  // pick up the dispatcher without a manual migration. Existing rows
  // default to status='sent' so the dispatcher doesn't try to (re)send
  // historical audit-only writes.
  await db.execute(sql`
    ALTER TABLE physio_notifications_log
      ADD COLUMN IF NOT EXISTS recipient            VARCHAR(255),
      ADD COLUMN IF NOT EXISTS payload              JSONB,
      ADD COLUMN IF NOT EXISTS status               VARCHAR(15) NOT NULL DEFAULT 'sent',
      ADD COLUMN IF NOT EXISTS provider_message_id  TEXT,
      ADD COLUMN IF NOT EXISTS error_message        TEXT,
      ADD COLUMN IF NOT EXISTS failed_at            TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW();
    CREATE INDEX IF NOT EXISTS physio_notif_status_idx
      ON physio_notifications_log(status, notification_type);
    CREATE INDEX IF NOT EXISTS physio_notif_org_created_idx
      ON physio_notifications_log(org_id, created_at);
  `);

  // ── Task #1157 — per-(physio, episode) snooze + per-physio mute ──
  // `physio_review_snoozes` parks the J4 `physio_review_due` nag for a
  // single (physio, episode) pair until `snoozed_until` passes. The
  // scheduler consults this table during dedup so a snoozed review is
  // skipped without writing a notification row at all (so the mailbox
  // stays quiet AND the audit summary reports it as "silenced").
  // `physio_notification_mutes` is the broader per-physio "stop nagging
  // me about this notification type at all" toggle. Currently only
  // `physio_review_due` consumes it, but the table is keyed by
  // `notification_type` so future types can opt in cheaply.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_review_snoozes (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL,
      physio_id INTEGER NOT NULL,
      episode_id INTEGER NOT NULL,
      snoozed_until TIMESTAMPTZ NOT NULL,
      reason VARCHAR(40),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_by INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS physio_review_snoozes_unique
      ON physio_review_snoozes (org_id, physio_id, episode_id);
    CREATE INDEX IF NOT EXISTS physio_review_snoozes_lookup_idx
      ON physio_review_snoozes (org_id, episode_id, snoozed_until);
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_notification_mutes (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL,
      physio_id INTEGER NOT NULL,
      notification_type VARCHAR(40) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS physio_notification_mutes_unique
      ON physio_notification_mutes (org_id, physio_id, notification_type);
    CREATE INDEX IF NOT EXISTS physio_notification_mutes_physio_idx
      ON physio_notification_mutes (org_id, physio_id);
  `);

  // ── physio_ai_logs ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS physio_ai_logs (
      id BIGSERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      episode_id INTEGER,
      session_id INTEGER,
      ai_function VARCHAR(60) NOT NULL,
      model_used VARCHAR(40),
      endpoint_called TEXT,
      latency_ms INTEGER,
      success BOOLEAN NOT NULL DEFAULT FALSE,
      error_message TEXT,
      response_preview TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS physio_ai_logs_function_idx ON physio_ai_logs(ai_function, created_at);
    CREATE INDEX IF NOT EXISTS physio_ai_logs_org_idx ON physio_ai_logs(org_id, created_at);
  `);
  // org_id is NULLABLE post-Phase-12: cross-tenant scheduler ticks
  // log under NULL so they don't get misattributed to the default org.
  // Idempotent — safe on fresh installs and on existing tables alike.
  await db.execute(sql`ALTER TABLE physio_ai_logs ALTER COLUMN org_id DROP NOT NULL`);

  // ── Phase 6 invariants: at most one active HEP version per
  // (org, episode); unique (org, episode, version) for audit.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS physio_hep_one_active_per_episode
      ON physio_hep_programs (org_id, episode_id)
      WHERE hep_status = 'active'
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS physio_hep_unique_version_per_episode
      ON physio_hep_programs (org_id, episode_id, hep_version)
  `);

  // ── Phase 7 invariant: at most one discharge assessment per
  // (org, episode). Re-discharges go through clinical_decision flow.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS physio_discharge_one_per_episode
      ON physio_discharge_assessments (org_id, episode_id)
  `);

  // ── Phase 9 invariant: protocol versions are unique per
  // (org_id, surgery_type, protocol_version). org_id IS NULL is
  // allowed (system-wide) and gets its own implicit grouping.
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS physio_protocol_unique_version
      ON physio_rehab_protocols (COALESCE(org_id, 0), COALESCE(surgery_type, ''), protocol_version)
  `);
}
