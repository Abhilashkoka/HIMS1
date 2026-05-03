import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Lazy table creation for the Virtual Consultation (VC) addon.
 *
 * Mirrors the pattern used by `module-toggles`, `inventory-ai`, and
 * `ai-bootstrap` — we DDL with `CREATE TABLE IF NOT EXISTS` from raw
 * SQL on first request rather than relying on a migration runner.
 *
 * The Drizzle declarations in `lib/db/src/schema/vc-*.ts` exist for
 * type-safety; this module is what actually puts the tables in the
 * database. Both must stay in sync — when you change a column here,
 * change it in the schema file too.
 *
 * `bootstrapVcTables()` is invoked once at server startup from
 * `index.ts`. `ensureVcTables()` is the request-time entry-point that
 * the middleware calls; both fold to the same shared promise so the
 * DDL only ever runs once per process.
 */

let ddlPromise: Promise<void> | null = null;

export function ensureVcTables(): Promise<void> {
  if (!ddlPromise) {
    ddlPromise = runVcDdl().catch((e) => {
      // Reset so a transient failure can be retried on the next request,
      // but log loud so operators notice.
      ddlPromise = null;
      console.error("[vc/bootstrap] DDL failed:", e);
      throw e;
    });
  }
  return ddlPromise;
}

export async function bootstrapVcTables(): Promise<void> {
  await ensureVcTables();
}

async function runVcDdl(): Promise<void> {
  // ── org_settings AI toggle columns ──
  // ALTER ... ADD COLUMN IF NOT EXISTS is idempotent.
  await db.execute(sql`
    ALTER TABLE org_settings
      ADD COLUMN IF NOT EXISTS vc_ai_enabled                  BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_smart_triage             BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_symptom_qa               BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_face_match               BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_id_card_ocr              BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_eligibility_extract      BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_live_captions_deepgram   BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS vc_ai_translation              BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_session_transcription    BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_clinical_summary         BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_diagnosis_suggest        BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_prescription_suggest     BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_drug_interaction         BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_red_flag_alerts          BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_followup_planner         BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_patient_summary_email    BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS vc_ai_no_show_predictor        BOOLEAN NOT NULL DEFAULT TRUE,
      -- Ambient-scribe master gate (Task #959 §6). Recording is OFF by
      -- default — orgs must opt in explicitly because the WAV upload
      -- pipeline writes raw audio bytes to disk.
      ADD COLUMN IF NOT EXISTS vc_ai_ambient_scribe            BOOLEAN NOT NULL DEFAULT FALSE,
      -- TODO(security): vc_ai_deepgram_api_key is currently stored plaintext at-rest.
      -- This matches the existing pattern used by other API-key columns in
      -- org_settings (see razorpay/payu keys), but before broader VC GA we
      -- should migrate ALL secret-bearing columns to a single envelope-encrypted
      -- secrets vault (KMS-backed). Tracking: addressed as part of the
      -- secrets-at-rest hardening epic, NOT in this foundation task.
      ADD COLUMN IF NOT EXISTS vc_ai_deepgram_api_key         TEXT
  `);

  // ── Per-org ICE-server config (Task #981) ──
  // Operators behind strict NATs / corporate firewalls can register
  // their own STUN/TURN servers per-org so the VC room hook can hand
  // them to simple-peer instead of relying on the public Google STUN
  // default. `urls` is a JSONB array of strings to mirror the WebRTC
  // RTCIceServer.urls shape exactly. Only rows with `is_active = TRUE`
  // are returned by the join-time fetch; inactive rows are kept around
  // as drafts/history so an admin can flip them back on without
  // re-typing credentials.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_ice_servers (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      label VARCHAR(120),
      urls JSONB NOT NULL,
      username VARCHAR(200),
      credential VARCHAR(400),
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_ice_servers_org_active_idx
      ON vc_ice_servers(org_id, is_active);
  `);

  // ── Core scheduling/session tables ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_slots (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      doctor_id INTEGER NOT NULL,
      slot_date DATE NOT NULL,
      start_at TIMESTAMPTZ NOT NULL,
      end_at TIMESTAMPTZ NOT NULL,
      duration_mins INTEGER NOT NULL DEFAULT 15,
      status VARCHAR(20) NOT NULL DEFAULT 'open',
      fee_amount NUMERIC(10,2),
      currency VARCHAR(5) NOT NULL DEFAULT 'INR',
      recurrence_key VARCHAR(80),
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_slots_org_branch_idx ON vc_slots(org_id, branch_id);
    CREATE INDEX IF NOT EXISTS vc_slots_doctor_date_idx ON vc_slots(doctor_id, slot_date);
    CREATE INDEX IF NOT EXISTS vc_slots_status_start_idx ON vc_slots(status, start_at);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_appointments (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      slot_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      status VARCHAR(25) NOT NULL DEFAULT 'scheduled',
      scheduled_at TIMESTAMPTZ NOT NULL,
      reason_text TEXT,
      triage_form_id INTEGER,
      consent_id INTEGER,
      payment_status VARCHAR(40) NOT NULL DEFAULT 'pending',
      payment_ref VARCHAR(80),
      subscription_usage_id INTEGER,
      corporate_employee_id INTEGER,
      fee_charged_amount NUMERIC(10,2),
      currency VARCHAR(5) NOT NULL DEFAULT 'INR',
      join_token VARCHAR(80) NOT NULL,
      join_token_expires_at TIMESTAMPTZ,
      join_token_used_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      cancel_reason TEXT,
      cancelled_by INTEGER,
      no_show_marked_at TIMESTAMPTZ,
      no_show_probability NUMERIC(4,3),
      metadata JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_appt_org_branch_idx ON vc_appointments(org_id, branch_id);
    CREATE INDEX IF NOT EXISTS vc_appt_patient_idx ON vc_appointments(patient_id);
    CREATE INDEX IF NOT EXISTS vc_appt_doctor_sched_idx ON vc_appointments(doctor_id, scheduled_at);
    CREATE INDEX IF NOT EXISTS vc_appt_status_idx ON vc_appointments(status);
    CREATE UNIQUE INDEX IF NOT EXISTS vc_appt_join_token_uq ON vc_appointments(join_token);
    CREATE INDEX IF NOT EXISTS vc_appt_slot_idx ON vc_appointments(slot_id);
    -- Idempotent column adds for installations whose vc_appointments row
    -- pre-dates the public patient portal (Task #958) and the booking
    -- flow (Task #957). join_token_used_at is set when the patient
    -- enters the waiting room, burning the join token so it can not be
    -- reused for a second session. ai_triage_flag mirrors the AI
    -- urgency from vc_triage_forms so the admin appointment list can
    -- colour-code without a JOIN.
    ALTER TABLE vc_appointments
      ADD COLUMN IF NOT EXISTS join_token_used_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS ai_triage_flag VARCHAR(25);
  `);

  // ── Public patient-portal OTP table (Task #958) ──
  // One row per OTP send attempt. We keep the hash, not the plaintext
  // code, so a DB read can't reveal in-flight codes. `attempts` tracks
  // wrong guesses so we can lock the row after N failures without
  // needing a separate audit table for this transient artefact.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_join_otp (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      channel VARCHAR(15) NOT NULL,
      destination VARCHAR(120) NOT NULL,
      code_hash VARCHAR(120) NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      verified_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_join_otp_appt_idx ON vc_join_otp(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_join_otp_expires_idx ON vc_join_otp(expires_at);
  `);

  // ── Patient-portal login OTP table (Task #985) ──
  // Independent of `vc_join_otp` (which is appointment-scoped). Keyed
  // by (org_id, patient_id) so a verified row mints a portal JWT that
  // lets the patient hit /vc/subscriptions/me and /subscribe directly,
  // without staff impersonation.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_patient_portal_otp (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      channel VARCHAR(15) NOT NULL,
      destination VARCHAR(160) NOT NULL,
      code_hash VARCHAR(120) NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      verified_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_pat_portal_otp_org_pat_idx ON vc_patient_portal_otp(org_id, patient_id);
    CREATE INDEX IF NOT EXISTS vc_pat_portal_otp_expires_idx ON vc_patient_portal_otp(expires_at);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_sessions (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      room_id VARCHAR(80) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'waiting',
      patient_joined_at TIMESTAMPTZ,
      doctor_joined_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      duration_secs INTEGER,
      failure_reason VARCHAR(60),
      quality_stats JSONB,
      recording_url TEXT,
      recording_sha256 VARCHAR(64),
      recording_duration_secs INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_sess_org_branch_idx ON vc_sessions(org_id, branch_id);
    CREATE INDEX IF NOT EXISTS vc_sess_appt_idx ON vc_sessions(appointment_id);
    CREATE UNIQUE INDEX IF NOT EXISTS vc_sess_room_uq ON vc_sessions(room_id);
    CREATE INDEX IF NOT EXISTS vc_sess_status_idx ON vc_sessions(status);
    -- Task #959 (VC live room): extend vc_sessions for recording +
    -- fallback bookkeeping. technical_issues holds a JSONB log of
    -- video→audio→chat fallback events. audio_file_path / sha /
    -- duration record the finalised 16 kHz mono WAV. medasr_*
    -- columns are stubs for the downstream MedASR transcription
    -- worker (Task #6) — populated to 'pending' when a recording
    -- is finalised and the session has the AI ambient scribe + the
    -- patient's recording_consent both true.
    ALTER TABLE vc_sessions
      ADD COLUMN IF NOT EXISTS technical_issues JSONB NOT NULL DEFAULT '[]',
      ADD COLUMN IF NOT EXISTS audio_file_path TEXT,
      ADD COLUMN IF NOT EXISTS audio_file_sha256 VARCHAR(64),
      ADD COLUMN IF NOT EXISTS audio_duration_secs INTEGER,
      ADD COLUMN IF NOT EXISTS medasr_transcript_status VARCHAR(20),
      -- Task #982: MedASR worker outputs (transcript + AI clinical summary)
      -- written when the vc.session.completed listener finishes. The
      -- transcript_text column holds the plain transcript while
      -- clinical_summary holds the SOAP-shaped JSON returned by the
      -- summariser; both are editable on the post-consult screen.
      ADD COLUMN IF NOT EXISTS transcript_text TEXT,
      ADD COLUMN IF NOT EXISTS transcript_language VARCHAR(10),
      ADD COLUMN IF NOT EXISTS clinical_summary JSONB,
      ADD COLUMN IF NOT EXISTS medasr_processed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS medasr_error TEXT,
      ADD COLUMN IF NOT EXISTS active_modality VARCHAR(10) NOT NULL DEFAULT 'video',
      ADD COLUMN IF NOT EXISTS reconnect_until_at TIMESTAMPTZ;
  `);

  // ── Recording chunk staging (Task #959 §6) ──
  // The patient/doctor browser uploads small WAV chunks every ~10 s
  // while the call is live. Once the call ends, `finalize-recording`
  // stitches them into a single 16 kHz mono WAV by ordinal index,
  // computes a SHA-256, and writes the result back to `vc_sessions`.
  // Chunks live in their own table so a partial upload doesn't
  // corrupt the session row, and so we can purge them after the
  // master file is sealed without losing audit information.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_recording_chunks (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL,
      chunk_index INTEGER NOT NULL,
      mime VARCHAR(40) NOT NULL DEFAULT 'audio/wav',
      byte_size INTEGER NOT NULL,
      storage_uri TEXT,
      data BYTEA,
      uploaded_by VARCHAR(20) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE vc_recording_chunks
      ADD COLUMN IF NOT EXISTS storage_uri TEXT;
    ALTER TABLE vc_recording_chunks ALTER COLUMN data DROP NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS vc_rec_chunk_session_index_uq
      ON vc_recording_chunks(session_id, chunk_index);
    CREATE INDEX IF NOT EXISTS vc_rec_chunk_session_idx
      ON vc_recording_chunks(session_id);
  `);

  // ── Recording consent (Task #959 §6) ──
  // The recording feature is double-gated: org-level
  // `vc_ai_ambient_scribe` toggle AND per-patient `recording_consent`
  // boolean. Stored on `vc_consents` so the consent audit trail (who
  // agreed, when, IP) lives in the same row as the telemedicine
  // consent itself. NULL means "not asked yet" — only consent rows
  // that explicitly set TRUE allow recording chunk uploads to proceed.
  await db.execute(sql`
    ALTER TABLE vc_consents
      ADD COLUMN IF NOT EXISTS recording_consent BOOLEAN;
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_waiting_room (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'waiting',
      entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      admitted_at TIMESTAMPTZ,
      left_at TIMESTAMPTZ,
      estimated_wait_mins INTEGER,
      queue_position INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_wait_doctor_status_idx ON vc_waiting_room(doctor_id, status);
    CREATE INDEX IF NOT EXISTS vc_wait_appt_idx ON vc_waiting_room(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_wait_org_branch_idx ON vc_waiting_room(org_id, branch_id);
  `);

  // ── Clinical artefact tables ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_triage_forms (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      symptoms JSONB NOT NULL DEFAULT '[]',
      vitals JSONB,
      chief_complaint TEXT,
      duration_text VARCHAR(100),
      allergies JSONB,
      current_medications JSONB,
      past_history TEXT,
      attachment_urls JSONB DEFAULT '[]',
      ai_summary TEXT,
      ai_urgency VARCHAR(15),
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_triage_appt_idx ON vc_triage_forms(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_triage_patient_idx ON vc_triage_forms(patient_id);
    CREATE INDEX IF NOT EXISTS vc_triage_org_branch_idx ON vc_triage_forms(org_id, branch_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_clinical_notes (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      session_id INTEGER,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      subjective TEXT,
      objective TEXT,
      assessment TEXT,
      plan TEXT,
      diagnosis_codes JSONB DEFAULT '[]',
      ai_suggested_diagnoses JSONB DEFAULT '[]',
      ai_red_flags JSONB DEFAULT '[]',
      status VARCHAR(15) NOT NULL DEFAULT 'draft',
      finalised_at TIMESTAMPTZ,
      source VARCHAR(15) NOT NULL DEFAULT 'manual',
      transcript_text TEXT,
      transcript_language VARCHAR(10),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_notes_appt_idx ON vc_clinical_notes(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_notes_pat_doc_idx ON vc_clinical_notes(patient_id, doctor_id);
    CREATE INDEX IF NOT EXISTS vc_notes_org_branch_idx ON vc_clinical_notes(org_id, branch_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_prescriptions (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      prescription_no VARCHAR(50) NOT NULL,
      status VARCHAR(15) NOT NULL DEFAULT 'draft',
      issued_at TIMESTAMPTZ,
      signature_url TEXT,
      pdf_url TEXT,
      diagnosis_text TEXT,
      notes TEXT,
      interaction_scan JSONB,
      interaction_override BOOLEAN NOT NULL DEFAULT FALSE,
      cancelled_at TIMESTAMPTZ,
      cancel_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_rx_no_uq ON vc_prescriptions(org_id, prescription_no);
    CREATE INDEX IF NOT EXISTS vc_rx_appt_idx ON vc_prescriptions(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_rx_patient_idx ON vc_prescriptions(patient_id);
    CREATE INDEX IF NOT EXISTS vc_rx_doctor_idx ON vc_prescriptions(doctor_id);
    CREATE INDEX IF NOT EXISTS vc_rx_org_branch_idx ON vc_prescriptions(org_id, branch_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_prescription_items (
      id SERIAL PRIMARY KEY,
      prescription_id INTEGER NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      drug_name VARCHAR(200) NOT NULL,
      pharmacy_item_id INTEGER,
      strength VARCHAR(60),
      form VARCHAR(30),
      dosage VARCHAR(120),
      frequency VARCHAR(60),
      route_of_admin VARCHAR(30),
      duration_days INTEGER,
      quantity NUMERIC(10,3),
      instructions TEXT,
      ai_suggested BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_rx_items_rx_idx ON vc_prescription_items(prescription_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_consents (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      consent_type VARCHAR(30) NOT NULL,
      template_version VARCHAR(20) NOT NULL,
      template_body TEXT NOT NULL,
      agreed BOOLEAN NOT NULL,
      signature_type VARCHAR(20) NOT NULL DEFAULT 'checkbox',
      signature_image_url TEXT,
      signed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ip_address VARCHAR(50),
      user_agent TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE vc_consents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    CREATE UNIQUE INDEX IF NOT EXISTS vc_consent_appt_type_uq ON vc_consents(appointment_id, consent_type);
    CREATE INDEX IF NOT EXISTS vc_consent_patient_idx ON vc_consents(patient_id);
    CREATE INDEX IF NOT EXISTS vc_consent_org_branch_idx ON vc_consents(org_id, branch_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_feedback (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      session_id INTEGER,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      doctor_rating INTEGER,
      platform_rating INTEGER,
      nps_score INTEGER,
      comments TEXT,
      issue_tags JSONB DEFAULT '[]',
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE vc_feedback ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    CREATE UNIQUE INDEX IF NOT EXISTS vc_feedback_appt_uq ON vc_feedback(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_feedback_doctor_idx ON vc_feedback(doctor_id);
    CREATE INDEX IF NOT EXISTS vc_feedback_org_branch_idx ON vc_feedback(org_id, branch_id);
  `);

  // ── Patient-portal triage image uploads (Task #958) ──
  // Holds raw image bytes (JPEG/PNG, ≤5MB) the patient uploads from
  // the public `/triage/:token/upload` endpoint. Lives on its own
  // table (NOT the EHR `attachments` table) so storage policy and
  // retention can be tuned independently of clinical records.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_portal_uploads (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      mime VARCHAR(40) NOT NULL,
      byte_size INTEGER NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_portal_uploads_appt_idx ON vc_portal_uploads(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_portal_uploads_org_branch_idx ON vc_portal_uploads(org_id, branch_id);
  `);

  // ── Subscription tables ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_subscription_plans (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      plan_code VARCHAR(50) NOT NULL,
      plan_name VARCHAR(150) NOT NULL,
      description TEXT,
      plan_type VARCHAR(20) NOT NULL DEFAULT 'individual',
      cycle VARCHAR(15) NOT NULL DEFAULT 'monthly',
      visits_per_cycle INTEGER,
      max_members INTEGER NOT NULL DEFAULT 1,
      price_amount NUMERIC(10,2) NOT NULL,
      currency VARCHAR(5) NOT NULL DEFAULT 'INR',
      overage_fee NUMERIC(10,2),
      doctor_whitelist JSONB,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      display_order INTEGER NOT NULL DEFAULT 0,
      meta JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_plan_code_uq ON vc_subscription_plans(org_id, plan_code);
    CREATE INDEX IF NOT EXISTS vc_plan_org_idx ON vc_subscription_plans(org_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_patient_subscriptions (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      patient_id INTEGER NOT NULL,
      plan_id INTEGER NOT NULL,
      plan_code_snapshot VARCHAR(50) NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      visits_allowed INTEGER,
      visits_used INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(15) NOT NULL DEFAULT 'active',
      cancelled_at TIMESTAMPTZ,
      cancel_reason TEXT,
      auto_renew BOOLEAN NOT NULL DEFAULT FALSE,
      price_paid NUMERIC(10,2) NOT NULL,
      currency VARCHAR(5) NOT NULL DEFAULT 'INR',
      payment_ref VARCHAR(80),
      source VARCHAR(30) NOT NULL DEFAULT 'self_purchase',
      corporate_plan_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_psub_patient_status_idx ON vc_patient_subscriptions(patient_id, status);
    CREATE INDEX IF NOT EXISTS vc_psub_plan_idx ON vc_patient_subscriptions(plan_id);
    CREATE INDEX IF NOT EXISTS vc_psub_end_date_idx ON vc_patient_subscriptions(end_date);
    CREATE INDEX IF NOT EXISTS vc_psub_org_branch_idx ON vc_patient_subscriptions(org_id, branch_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_subscription_members (
      id SERIAL PRIMARY KEY,
      subscription_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      relation VARCHAR(20) NOT NULL DEFAULT 'primary',
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      removed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_smem_sub_patient_uq ON vc_subscription_members(subscription_id, patient_id);
    CREATE INDEX IF NOT EXISTS vc_smem_sub_idx ON vc_subscription_members(subscription_id);
    CREATE INDEX IF NOT EXISTS vc_smem_patient_idx ON vc_subscription_members(patient_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_subscription_usage (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      subscription_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      redeemed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      is_overage BOOLEAN NOT NULL DEFAULT FALSE,
      overage_amount NUMERIC(10,2),
      currency VARCHAR(5) NOT NULL DEFAULT 'INR',
      refunded_at TIMESTAMPTZ,
      refund_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE vc_subscription_usage ADD COLUMN IF NOT EXISTS branch_id INTEGER;
    ALTER TABLE vc_subscription_usage ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    CREATE INDEX IF NOT EXISTS vc_susg_sub_idx ON vc_subscription_usage(subscription_id);
    CREATE UNIQUE INDEX IF NOT EXISTS vc_susg_appt_uq ON vc_subscription_usage(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_susg_patient_idx ON vc_subscription_usage(patient_id);
    CREATE INDEX IF NOT EXISTS vc_susg_org_branch_idx ON vc_subscription_usage(org_id, branch_id);
  `);

  // ── Task #961 column extensions ──
  // Idempotent ADD COLUMN IF NOT EXISTS for the new fields the
  // subscription-engine task relies on. Kept as separate ALTERs (not
  // baked into the CREATE TABLE above) because installations from the
  // Task #957 booking-flow rollout already created these tables and
  // we must not destroy/replace them.
  await db.execute(sql`
    ALTER TABLE vc_subscription_plans
      ADD COLUMN IF NOT EXISTS priority_queue       BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS carry_forward        BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS carry_forward_max    INTEGER,
      ADD COLUMN IF NOT EXISTS specialties_allowed  JSONB;
  `);
  await db.execute(sql`
    ALTER TABLE vc_patient_subscriptions
      ADD COLUMN IF NOT EXISTS paused_at             TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS paused_total_ms       BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS carry_forward_visits  INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS invoice_bill_id       INTEGER;
    CREATE INDEX IF NOT EXISTS vc_psub_paused_at_idx ON vc_patient_subscriptions(paused_at);
    CREATE UNIQUE INDEX IF NOT EXISTS vc_psub_invoice_bill_id_uq ON vc_patient_subscriptions(invoice_bill_id) WHERE invoice_bill_id IS NOT NULL;
  `);
  await db.execute(sql`
    ALTER TABLE vc_appointments
      ADD COLUMN IF NOT EXISTS subscription_covered  BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS subscription_id       INTEGER,
      ADD COLUMN IF NOT EXISTS bill_id               INTEGER;
    -- Older installs created vc_appointments.payment_status as VARCHAR(20),
    -- which now over-flows on the new "covered_by_subscription" value
    -- bookSlot writes for plan-covered bookings. Widen idempotently.
    ALTER TABLE vc_appointments
      ALTER COLUMN payment_status TYPE VARCHAR(40);
    CREATE INDEX IF NOT EXISTS vc_appt_subscription_idx ON vc_appointments(subscription_id);
    CREATE UNIQUE INDEX IF NOT EXISTS vc_appt_bill_id_uq ON vc_appointments(bill_id) WHERE bill_id IS NOT NULL;
  `);

  // ── Corporate plan tables ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_corporate_plans (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      contract_code VARCHAR(50) NOT NULL,
      corporate_name VARCHAR(200) NOT NULL,
      contact_name VARCHAR(150),
      contact_email VARCHAR(200),
      contact_phone VARCHAR(30),
      gstin VARCHAR(20),
      billing_address TEXT,
      billing_model VARCHAR(15) NOT NULL DEFAULT 'postpaid',
      visits_per_employee_per_month INTEGER,
      max_employees INTEGER,
      per_visit_rate NUMERIC(10,2),
      monthly_base_fee NUMERIC(10,2),
      currency VARCHAR(5) NOT NULL DEFAULT 'INR',
      start_date DATE NOT NULL,
      end_date DATE,
      status VARCHAR(15) NOT NULL DEFAULT 'active',
      doctor_whitelist JSONB,
      specialty_whitelist JSONB,
      notes TEXT,
      hr_portal_admin_email VARCHAR(200),
      hr_portal_password_hash VARCHAR(255),
      hr_portal_last_login_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_corp_contract_uq ON vc_corporate_plans(org_id, contract_code);
    CREATE INDEX IF NOT EXISTS vc_corp_hr_email_idx ON vc_corporate_plans(hr_portal_admin_email);
    CREATE INDEX IF NOT EXISTS vc_corp_org_idx ON vc_corporate_plans(org_id);
    -- Task #962: HR portal + employee self-enrollment columns. Older
    -- deployments bootstrapped before these existed; ADD COLUMN IF
    -- NOT EXISTS keeps the upgrade path idempotent.
    ALTER TABLE vc_corporate_plans ADD COLUMN IF NOT EXISTS company_code VARCHAR(30);
    ALTER TABLE vc_corporate_plans ADD COLUMN IF NOT EXISTS hr_portal_token VARCHAR(80);
    ALTER TABLE vc_corporate_plans ADD COLUMN IF NOT EXISTS seats_purchased INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE vc_corporate_plans ADD COLUMN IF NOT EXISTS per_seat_price NUMERIC(10,2);
    ALTER TABLE vc_corporate_plans ADD COLUMN IF NOT EXISTS gst_percent NUMERIC(5,2) NOT NULL DEFAULT 18;
    ALTER TABLE vc_corporate_plans ADD COLUMN IF NOT EXISTS crm_account_id INTEGER;
    CREATE UNIQUE INDEX IF NOT EXISTS vc_corp_company_code_uq ON vc_corporate_plans(company_code);
    CREATE UNIQUE INDEX IF NOT EXISTS vc_corp_hr_token_uq ON vc_corporate_plans(hr_portal_token);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_corporate_employees (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      corporate_plan_id INTEGER NOT NULL,
      patient_id INTEGER,
      employee_code VARCHAR(50) NOT NULL,
      full_name VARCHAR(200) NOT NULL,
      email VARCHAR(200),
      phone VARCHAR(30),
      department VARCHAR(100),
      designation VARCHAR(100),
      joining_date DATE,
      status VARCHAR(15) NOT NULL DEFAULT 'active',
      dependents_allowed INTEGER NOT NULL DEFAULT 0,
      enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deactivated_at TIMESTAMPTZ,
      self_portal_password_hash VARCHAR(255),
      self_portal_last_login_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_cemp_plan_emp_uq ON vc_corporate_employees(corporate_plan_id, employee_code);
    CREATE INDEX IF NOT EXISTS vc_cemp_email_idx ON vc_corporate_employees(email);
    CREATE INDEX IF NOT EXISTS vc_cemp_patient_idx ON vc_corporate_employees(patient_id);
    CREATE INDEX IF NOT EXISTS vc_cemp_org_idx ON vc_corporate_employees(org_id);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_corporate_invoices (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      corporate_plan_id INTEGER NOT NULL,
      billing_month DATE NOT NULL,
      invoice_no VARCHAR(50) NOT NULL,
      status VARCHAR(15) NOT NULL DEFAULT 'draft',
      issued_at TIMESTAMPTZ,
      due_date DATE,
      paid_at TIMESTAMPTZ,
      line_items JSONB NOT NULL DEFAULT '[]',
      base_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
      usage_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
      tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      total_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      currency VARCHAR(5) NOT NULL DEFAULT 'INR',
      pdf_url TEXT,
      payment_ref VARCHAR(80),
      notes TEXT,
      voided_at TIMESTAMPTZ,
      void_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_cinv_plan_month_uq ON vc_corporate_invoices(corporate_plan_id, billing_month);
    CREATE UNIQUE INDEX IF NOT EXISTS vc_cinv_invoice_no_uq ON vc_corporate_invoices(org_id, invoice_no);
    CREATE INDEX IF NOT EXISTS vc_cinv_status_idx ON vc_corporate_invoices(status);
    CREATE INDEX IF NOT EXISTS vc_cinv_org_idx ON vc_corporate_invoices(org_id);
  `);

  // ── AI / compliance / notification logs ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_ai_logs (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      function_key VARCHAR(50) NOT NULL,
      model_name VARCHAR(60),
      model_tier VARCHAR(20),
      appointment_id INTEGER,
      session_id INTEGER,
      patient_id INTEGER,
      doctor_id INTEGER,
      invoked_by INTEGER,
      status VARCHAR(20) NOT NULL DEFAULT 'ok',
      success BOOLEAN NOT NULL DEFAULT TRUE,
      endpoint_called VARCHAR(200),
      response_preview TEXT,
      error_message TEXT,
      latency_ms INTEGER,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      cost_usd NUMERIC(10,4),
      input_snapshot JSONB,
      output_snapshot JSONB,
      invoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE vc_ai_logs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    -- Idempotent ADDs for the success/endpoint/preview columns the
    -- vcAiService writes on every path. Older deployments that
    -- bootstrapped before these columns existed pick them up here.
    ALTER TABLE vc_ai_logs ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE vc_ai_logs ADD COLUMN IF NOT EXISTS endpoint_called VARCHAR(200);
    ALTER TABLE vc_ai_logs ADD COLUMN IF NOT EXISTS response_preview TEXT;
    CREATE INDEX IF NOT EXISTS vc_ailog_success_idx ON vc_ai_logs(success, invoked_at);
    CREATE INDEX IF NOT EXISTS vc_ailog_fn_idx ON vc_ai_logs(function_key, invoked_at);
    CREATE INDEX IF NOT EXISTS vc_ailog_appt_idx ON vc_ai_logs(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_ailog_org_branch_idx ON vc_ai_logs(org_id, branch_id);
    CREATE INDEX IF NOT EXISTS vc_ailog_invoked_at_idx ON vc_ai_logs(invoked_at);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_compliance_log (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      event_type VARCHAR(50) NOT NULL,
      severity VARCHAR(15) NOT NULL DEFAULT 'info',
      appointment_id INTEGER,
      session_id INTEGER,
      patient_id INTEGER,
      doctor_id INTEGER,
      actor_user_id INTEGER,
      actor_role VARCHAR(50),
      subject VARCHAR(100),
      description TEXT,
      ip_address VARCHAR(50),
      user_agent TEXT,
      meta JSONB,
      occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE vc_compliance_log ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
    CREATE INDEX IF NOT EXISTS vc_clog_org_event_idx ON vc_compliance_log(org_id, event_type, occurred_at);
    CREATE INDEX IF NOT EXISTS vc_clog_appt_idx ON vc_compliance_log(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_clog_patient_idx ON vc_compliance_log(patient_id);
    CREATE INDEX IF NOT EXISTS vc_clog_occurred_at_idx ON vc_compliance_log(occurred_at);
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_notifications_log (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      appointment_id INTEGER,
      patient_id INTEGER,
      notification_type VARCHAR(50) NOT NULL,
      channel VARCHAR(15) NOT NULL,
      status VARCHAR(15) NOT NULL DEFAULT 'queued',
      recipient VARCHAR(200) NOT NULL,
      template_key VARCHAR(80),
      payload JSONB,
      provider_message_id VARCHAR(150),
      error_message TEXT,
      sent_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ,
      failed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vc_nlog_appt_idx ON vc_notifications_log(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_nlog_patient_idx ON vc_notifications_log(patient_id);
    CREATE INDEX IF NOT EXISTS vc_nlog_status_idx ON vc_notifications_log(status);
    CREATE INDEX IF NOT EXISTS vc_nlog_type_idx ON vc_notifications_log(notification_type);
    CREATE INDEX IF NOT EXISTS vc_nlog_org_branch_idx ON vc_notifications_log(org_id, branch_id);
    -- Task #957: race-safe reminder dedup. enqueueIfNotSent() in
    -- services/vc/notifications.ts uses
    --   INSERT ... ON CONFLICT ON CONSTRAINT vc_notifications_log_appt_type_channel_uq
    --   DO NOTHING
    -- so two concurrent reminder-cron workers never enqueue the same
    -- (appointment_id, notification_type, channel) tuple twice. The
    -- partial index keeps the constraint scoped to rows that actually
    -- have an appointment_id (the column is nullable for non-appointment
    -- transactional notifications, e.g. password resets).
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'vc_notifications_log_appt_type_channel_uq'
      ) THEN
        BEGIN
          ALTER TABLE vc_notifications_log
            ADD CONSTRAINT vc_notifications_log_appt_type_channel_uq
            UNIQUE (appointment_id, notification_type, channel);
        EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
        END;
      END IF;
    END$$;
  `);

  // ── Foreign-key constraints ──
  // Postgres has no `ALTER TABLE … ADD CONSTRAINT IF NOT EXISTS`, so we
  // wrap each ALTER in a DO block that swallows the duplicate_object
  // exception. ON DELETE behaviour is intentional:
  //   - owner rows (appointment, prescription, subscription) cascade
  //     to their child line-items / usage / member rows
  //   - cross-domain refs (patient, doctor, branch) use ON DELETE
  //     RESTRICT to fail loudly if someone tries to delete a patient
  //     that still has VC history.
  // FKs that reference the patients/doctors/branches/users tables are
  // best-effort: if those tables don't exist yet on this install we
  // skip silently (the inner exception block catches that too).
  await db.execute(sql`
    DO $$
    BEGIN
      -- vc_appointments → vc_slots / patients / vc_triage_forms / vc_consents
      BEGIN ALTER TABLE vc_appointments ADD CONSTRAINT vc_appt_slot_fk
        FOREIGN KEY (slot_id) REFERENCES vc_slots(id) ON DELETE RESTRICT;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_appointments ADD CONSTRAINT vc_appt_triage_fk
        FOREIGN KEY (triage_form_id) REFERENCES vc_triage_forms(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_appointments ADD CONSTRAINT vc_appt_consent_fk
        FOREIGN KEY (consent_id) REFERENCES vc_consents(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_appointments ADD CONSTRAINT vc_appt_subusage_fk
        FOREIGN KEY (subscription_usage_id) REFERENCES vc_subscription_usage(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_appointments ADD CONSTRAINT vc_appt_corp_emp_fk
        FOREIGN KEY (corporate_employee_id) REFERENCES vc_corporate_employees(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_sessions → vc_appointments
      BEGIN ALTER TABLE vc_sessions ADD CONSTRAINT vc_sess_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_waiting_room → vc_appointments
      BEGIN ALTER TABLE vc_waiting_room ADD CONSTRAINT vc_wait_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_triage_forms → vc_appointments
      BEGIN ALTER TABLE vc_triage_forms ADD CONSTRAINT vc_triage_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_clinical_notes → vc_appointments / vc_sessions
      BEGIN ALTER TABLE vc_clinical_notes ADD CONSTRAINT vc_notes_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_clinical_notes ADD CONSTRAINT vc_notes_session_fk
        FOREIGN KEY (session_id) REFERENCES vc_sessions(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_prescriptions → vc_appointments
      BEGIN ALTER TABLE vc_prescriptions ADD CONSTRAINT vc_rx_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_prescription_items → vc_prescriptions
      BEGIN ALTER TABLE vc_prescription_items ADD CONSTRAINT vc_rx_items_rx_fk
        FOREIGN KEY (prescription_id) REFERENCES vc_prescriptions(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_consents → vc_appointments
      BEGIN ALTER TABLE vc_consents ADD CONSTRAINT vc_consent_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_feedback → vc_appointments / vc_sessions
      BEGIN ALTER TABLE vc_feedback ADD CONSTRAINT vc_feedback_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_feedback ADD CONSTRAINT vc_feedback_session_fk
        FOREIGN KEY (session_id) REFERENCES vc_sessions(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_patient_subscriptions → vc_subscription_plans / vc_corporate_plans
      BEGIN ALTER TABLE vc_patient_subscriptions ADD CONSTRAINT vc_psub_plan_fk
        FOREIGN KEY (plan_id) REFERENCES vc_subscription_plans(id) ON DELETE RESTRICT;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_patient_subscriptions ADD CONSTRAINT vc_psub_corp_fk
        FOREIGN KEY (corporate_plan_id) REFERENCES vc_corporate_plans(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_subscription_members → vc_patient_subscriptions
      BEGIN ALTER TABLE vc_subscription_members ADD CONSTRAINT vc_smem_sub_fk
        FOREIGN KEY (subscription_id) REFERENCES vc_patient_subscriptions(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_subscription_usage → vc_patient_subscriptions / vc_appointments
      BEGIN ALTER TABLE vc_subscription_usage ADD CONSTRAINT vc_susg_sub_fk
        FOREIGN KEY (subscription_id) REFERENCES vc_patient_subscriptions(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_subscription_usage ADD CONSTRAINT vc_susg_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_corporate_employees → vc_corporate_plans
      BEGIN ALTER TABLE vc_corporate_employees ADD CONSTRAINT vc_cemp_plan_fk
        FOREIGN KEY (corporate_plan_id) REFERENCES vc_corporate_plans(id) ON DELETE CASCADE;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_corporate_invoices → vc_corporate_plans
      BEGIN ALTER TABLE vc_corporate_invoices ADD CONSTRAINT vc_cinv_corp_fk
        FOREIGN KEY (corporate_plan_id) REFERENCES vc_corporate_plans(id) ON DELETE RESTRICT;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_ai_logs → vc_appointments / vc_sessions  (best-effort, set null)
      BEGIN ALTER TABLE vc_ai_logs ADD CONSTRAINT vc_ailog_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_ai_logs ADD CONSTRAINT vc_ailog_session_fk
        FOREIGN KEY (session_id) REFERENCES vc_sessions(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_compliance_log → vc_appointments / vc_sessions  (best-effort, set null)
      BEGIN ALTER TABLE vc_compliance_log ADD CONSTRAINT vc_clog_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
      BEGIN ALTER TABLE vc_compliance_log ADD CONSTRAINT vc_clog_session_fk
        FOREIGN KEY (session_id) REFERENCES vc_sessions(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;

      -- vc_notifications_log → vc_appointments  (best-effort, set null)
      BEGIN ALTER TABLE vc_notifications_log ADD CONSTRAINT vc_nlog_appt_fk
        FOREIGN KEY (appointment_id) REFERENCES vc_appointments(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL; END;
    END $$;
  `);

  // ── Task #960: Post-Session AI Pipeline + In-Session AI ──
  // Status columns drive idempotency: each pipeline step reads the
  // current status row before doing work and only re-runs when it is
  // NULL or 'failed'. Values: 'pending' | 'in_progress' | 'completed' | 'failed'.
  // - vc_sessions.medgemma_soap_status: tracks the SOAP draft step
  //   (transcript→SOAP). Distinct from medasr_transcript_status which
  //   tracks the upstream transcription worker.
  // - vc_appointments.ai_soap_confirmed: doctor has reviewed+signed
  //   the AI SOAP draft. Until true, downstream steps that need a
  //   human-confirmed SOAP (patient summary, follow-up letter) wait.
  // - vc_appointments.ai_summary_pdf_url / ai_summary_status: post-call
  //   patient-facing PDF generation outcome.
  // - vc_appointments.ai_chronic_trajectory: cached JSONB result of
  //   the chronic-trajectory analyser, fired at session-start when
  //   the patient has 3+ prior VC consults for a chronic condition.
  // - vc_triage_forms.ai_image_analysis: cached JSONB result of the
  //   uploaded medical-image describer (per attachment).
  await db.execute(sql`
    ALTER TABLE vc_sessions
      ADD COLUMN IF NOT EXISTS medgemma_soap_status VARCHAR(20);
    ALTER TABLE vc_appointments
      ADD COLUMN IF NOT EXISTS ai_soap_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS ai_summary_pdf_url TEXT,
      ADD COLUMN IF NOT EXISTS ai_summary_status VARCHAR(20),
      ADD COLUMN IF NOT EXISTS ai_followup_letter_status VARCHAR(20),
      ADD COLUMN IF NOT EXISTS ai_chronic_trajectory JSONB;
    ALTER TABLE vc_triage_forms
      ADD COLUMN IF NOT EXISTS ai_image_analysis JSONB;
    ALTER TABLE vc_prescriptions
      ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS signed_by INTEGER;
  `);

  // Additive pharmacy push staging table. The VC module writes a row
  // per finalised prescription; the existing pharmacy module is free
  // to poll this table on its own cadence. We deliberately do NOT
  // touch any pharmacy tables — keeps the integration loose.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_pharmacy_incoming_rx (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      vc_prescription_id INTEGER NOT NULL,
      appointment_id INTEGER NOT NULL,
      patient_id INTEGER NOT NULL,
      doctor_id INTEGER NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'queued',
      payload JSONB NOT NULL,
      consumed_at TIMESTAMPTZ,
      consumed_by INTEGER,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_pharmacy_in_rx_uq
      ON vc_pharmacy_incoming_rx(vc_prescription_id);
    CREATE INDEX IF NOT EXISTS vc_pharmacy_in_rx_status_idx
      ON vc_pharmacy_incoming_rx(status, created_at);
    CREATE INDEX IF NOT EXISTS vc_pharmacy_in_rx_org_branch_idx
      ON vc_pharmacy_incoming_rx(org_id, branch_id);
  `);

  // Task #963: weekly slot-optimiser recommendations + pre-brief cache.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS vc_slot_recommendations (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      doctor_id INTEGER NOT NULL,
      week_starts_on DATE NOT NULL,
      suggestions JSONB NOT NULL DEFAULT '[]'::jsonb,
      expected_load_change_pct INTEGER,
      summary TEXT,
      status VARCHAR(15) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_slot_rec_doctor_week_uq
      ON vc_slot_recommendations(doctor_id, week_starts_on);
    CREATE INDEX IF NOT EXISTS vc_slot_rec_org_branch_idx
      ON vc_slot_recommendations(org_id, branch_id, week_starts_on);

    CREATE TABLE IF NOT EXISTS vc_ai_prebrief_cache (
      id SERIAL PRIMARY KEY,
      appointment_id INTEGER NOT NULL,
      org_id INTEGER NOT NULL DEFAULT 1,
      brief JSONB NOT NULL,
      generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vc_ai_prebrief_appt_uq
      ON vc_ai_prebrief_cache(appointment_id);
    CREATE INDEX IF NOT EXISTS vc_ai_prebrief_expires_idx
      ON vc_ai_prebrief_cache(expires_at);
  `);
}
