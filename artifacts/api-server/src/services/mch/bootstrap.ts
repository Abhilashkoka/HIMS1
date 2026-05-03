import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Lazy table creation for the Mother & Child Care (MCH) module.
 *
 * Mirrors the pattern used by `physio/bootstrap.ts` and `vc/bootstrap.ts`:
 * `CREATE TABLE IF NOT EXISTS` from raw SQL on first request rather than
 * relying on a migration runner. Idempotent and safe to call repeatedly.
 *
 * The MCH module spans the full Mother→Child journey:
 *   Fertility (IUI/IVF) → Pregnancy → ANC → Labor & Delivery → NICU → Pediatrics
 *
 * Role-based scope is enforced at the RBAC layer:
 *   - fertility_specialist: couples, fertility_cycles, embryology, cryopreservation
 *   - gynecologist_obstetrician: pregnancies, anc_visits, investigations, labor, partograph
 *   - pediatrician / neonatologist: newborns, nicu, pediatric_visits, vaccinations
 */

let ddlPromise: Promise<void> | null = null;

export function ensureMchTables(): Promise<void> {
  if (!ddlPromise) {
    ddlPromise = runMchDdl().catch((e) => {
      ddlPromise = null;
      console.error("[mch/bootstrap] DDL failed:", e);
      throw e;
    });
  }
  return ddlPromise;
}

export async function bootstrapMchTables(): Promise<void> {
  await ensureMchTables();
}

async function runMchDdl(): Promise<void> {
  // ── org_settings: MCH master flags ──
  await db.execute(sql`
    ALTER TABLE org_settings
      ADD COLUMN IF NOT EXISTS mch_module_enabled              BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_enabled_branches            JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS mch_enabled_at                  TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS mch_disabled_at                 TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS mch_enabled_by                  INTEGER,
      ADD COLUMN IF NOT EXISTS mch_fertility_enabled           BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_anc_enabled                 BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_delivery_enabled            BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_nicu_enabled                BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_pediatrics_enabled          BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_patient_pwa_enabled         BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_3d_visualizations_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS mch_auto_activate_by_specialty  BOOLEAN NOT NULL DEFAULT TRUE
  `);

  // ── couples (fertility intake) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_couples (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      couple_number VARCHAR(40),
      female_patient_id INTEGER,
      male_patient_id INTEGER,
      female_name VARCHAR(160) NOT NULL,
      female_age INTEGER,
      female_dob DATE,
      female_amh NUMERIC(6,2),
      female_afc INTEGER,
      female_bmi NUMERIC(5,2),
      male_name VARCHAR(160),
      male_age INTEGER,
      male_dob DATE,
      male_semen_count NUMERIC(10,2),
      male_semen_motility NUMERIC(5,2),
      male_semen_morphology NUMERIC(5,2),
      married_years INTEGER,
      infertility_years INTEGER,
      infertility_type VARCHAR(20),
      primary_diagnosis TEXT,
      treatment_plan VARCHAR(40),
      status VARCHAR(20) NOT NULL DEFAULT 'intake',
      assigned_doctor_id INTEGER,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_couples_org_branch_idx ON mch_couples(org_id, branch_id);
    CREATE UNIQUE INDEX IF NOT EXISTS mch_couples_number_uq ON mch_couples(org_id, couple_number)
      WHERE couple_number IS NOT NULL;
  `);

  // ── fertility_cycles (IUI / IVF / ICSI) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_fertility_cycles (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      couple_id INTEGER NOT NULL,
      cycle_number VARCHAR(40),
      cycle_type VARCHAR(20) NOT NULL,
      protocol VARCHAR(40),
      cycle_attempt INTEGER NOT NULL DEFAULT 1,
      start_date DATE,
      trigger_date DATE,
      retrieval_date DATE,
      transfer_date DATE,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      outcome VARCHAR(20),
      beta_hcg_value NUMERIC(10,2),
      beta_hcg_date DATE,
      pregnancy_id INTEGER,
      doctor_id INTEGER,
      embryologist_id INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_fc_couple_idx ON mch_fertility_cycles(couple_id);
    CREATE INDEX IF NOT EXISTS mch_fc_status_idx ON mch_fertility_cycles(status);
  `);

  // ── stimulation monitoring (follicle scans, hormone tracking) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_stimulation_monitoring (
      id SERIAL PRIMARY KEY,
      cycle_id INTEGER NOT NULL,
      day_of_cycle INTEGER,
      scan_date DATE NOT NULL,
      left_follicles JSONB,
      right_follicles JSONB,
      endometrial_thickness NUMERIC(5,2),
      e2_pg_ml NUMERIC(10,2),
      lh_miu_ml NUMERIC(10,2),
      progesterone NUMERIC(10,2),
      medication_changes TEXT,
      doctor_id INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_stim_cycle_idx ON mch_stimulation_monitoring(cycle_id, scan_date);
  `);

  // ── embryology (oocyte retrieval, fertilization, embryo grading) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_embryology (
      id SERIAL PRIMARY KEY,
      cycle_id INTEGER NOT NULL,
      retrieval_date DATE,
      total_oocytes_retrieved INTEGER,
      mii_oocytes INTEGER,
      mi_oocytes INTEGER,
      gv_oocytes INTEGER,
      fertilization_method VARCHAR(20),
      oocytes_inseminated INTEGER,
      day1_2pn INTEGER,
      day3_embryos INTEGER,
      day5_blastocysts INTEGER,
      transferred_embryos INTEGER,
      transferred_grade JSONB,
      frozen_embryos INTEGER,
      embryologist_id INTEGER,
      lab_notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS mch_embryology_cycle_uq ON mch_embryology(cycle_id);
  `);

  // ── cryopreservation (frozen embryos / sperm / oocytes) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_cryopreservation (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      couple_id INTEGER,
      cycle_id INTEGER,
      sample_type VARCHAR(20) NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 1,
      grade VARCHAR(20),
      tank_id VARCHAR(40),
      cane_position VARCHAR(40),
      storage_date DATE NOT NULL,
      consent_until DATE,
      status VARCHAR(20) NOT NULL DEFAULT 'stored',
      thawed_at DATE,
      thaw_outcome VARCHAR(40),
      embryologist_id INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_cryo_couple_idx ON mch_cryopreservation(couple_id);
  `);

  // ── pregnancies ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_pregnancies (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      pregnancy_number VARCHAR(40),
      patient_id INTEGER,
      mother_name VARCHAR(160) NOT NULL,
      couple_id INTEGER,
      cycle_id INTEGER,
      conception_method VARCHAR(20) NOT NULL DEFAULT 'spontaneous',
      lmp DATE,
      edd DATE,
      gestational_age_weeks INTEGER,
      gravida INTEGER,
      para INTEGER,
      living_children INTEGER,
      abortions INTEGER,
      blood_group VARCHAR(8),
      rh_factor VARCHAR(8),
      multiple_gestation BOOLEAN NOT NULL DEFAULT FALSE,
      fetus_count INTEGER NOT NULL DEFAULT 1,
      risk_category VARCHAR(20) NOT NULL DEFAULT 'low',
      risk_factors JSONB,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      outcome VARCHAR(20),
      delivery_date DATE,
      assigned_obstetrician_id INTEGER,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_preg_org_branch_idx ON mch_pregnancies(org_id, branch_id);
    CREATE INDEX IF NOT EXISTS mch_preg_status_idx ON mch_pregnancies(status);
    CREATE UNIQUE INDEX IF NOT EXISTS mch_preg_number_uq ON mch_pregnancies(org_id, pregnancy_number)
      WHERE pregnancy_number IS NOT NULL;
  `);

  // ── ANC visits ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_anc_visits (
      id SERIAL PRIMARY KEY,
      pregnancy_id INTEGER NOT NULL,
      visit_number INTEGER NOT NULL,
      visit_date DATE NOT NULL,
      gestational_age_weeks INTEGER,
      gestational_age_days INTEGER,
      weight_kg NUMERIC(5,2),
      bp_systolic INTEGER,
      bp_diastolic INTEGER,
      pulse INTEGER,
      fundal_height_cm NUMERIC(5,2),
      fetal_heart_rate INTEGER,
      fetal_movement VARCHAR(15),
      presentation VARCHAR(20),
      lie VARCHAR(20),
      edema VARCHAR(15),
      pallor VARCHAR(15),
      complaints TEXT,
      examination_findings TEXT,
      investigations_ordered JSONB,
      medications_prescribed JSONB,
      next_visit_date DATE,
      doctor_id INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_anc_preg_idx ON mch_anc_visits(pregnancy_id, visit_number);
  `);

  // ── investigation templates (per-trimester ANC labs) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_investigation_templates (
      id SERIAL PRIMARY KEY,
      org_id INTEGER,
      template_name VARCHAR(120) NOT NULL,
      trimester INTEGER,
      category VARCHAR(40),
      tests JSONB NOT NULL,
      is_default BOOLEAN NOT NULL DEFAULT TRUE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // ── investigations (ANC lab results) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_investigations (
      id SERIAL PRIMARY KEY,
      pregnancy_id INTEGER NOT NULL,
      anc_visit_id INTEGER,
      test_name VARCHAR(120) NOT NULL,
      test_category VARCHAR(40),
      ordered_date DATE,
      result_date DATE,
      result_value VARCHAR(120),
      result_unit VARCHAR(40),
      reference_range VARCHAR(80),
      abnormal_flag VARCHAR(15),
      status VARCHAR(20) NOT NULL DEFAULT 'ordered',
      doctor_id INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_inv_preg_idx ON mch_investigations(pregnancy_id);
  `);

  // ── kick counts (patient PWA submission) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_kick_counts (
      id SERIAL PRIMARY KEY,
      pregnancy_id INTEGER NOT NULL,
      log_date DATE NOT NULL,
      log_time TIME,
      kicks_count INTEGER NOT NULL,
      duration_minutes INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_kicks_preg_date_idx ON mch_kick_counts(pregnancy_id, log_date);
  `);

  // ── contractions log (patient PWA, late pregnancy) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_contractions (
      id SERIAL PRIMARY KEY,
      pregnancy_id INTEGER NOT NULL,
      logged_at TIMESTAMPTZ NOT NULL,
      duration_seconds INTEGER,
      intensity VARCHAR(15),
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_contr_preg_idx ON mch_contractions(pregnancy_id, logged_at);
  `);

  // ── birth plan ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_birth_plans (
      id SERIAL PRIMARY KEY,
      pregnancy_id INTEGER NOT NULL,
      delivery_mode_preference VARCHAR(40),
      pain_management_preference VARCHAR(60),
      birth_companion VARCHAR(120),
      music_lighting_prefs TEXT,
      cord_clamping_preference VARCHAR(40),
      placenta_disposal VARCHAR(40),
      breastfeeding_preference VARCHAR(40),
      special_requests TEXT,
      religious_cultural_notes TEXT,
      consent_signed BOOLEAN NOT NULL DEFAULT FALSE,
      consent_signed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS mch_bp_preg_uq ON mch_birth_plans(pregnancy_id);
  `);

  // ── hospital bag checklist ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_bag_checklist (
      id SERIAL PRIMARY KEY,
      pregnancy_id INTEGER NOT NULL,
      item_name VARCHAR(160) NOT NULL,
      category VARCHAR(40),
      packed BOOLEAN NOT NULL DEFAULT FALSE,
      packed_at TIMESTAMPTZ,
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_bag_preg_idx ON mch_bag_checklist(pregnancy_id);
  `);

  // ── labor records ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_labor_records (
      id SERIAL PRIMARY KEY,
      pregnancy_id INTEGER NOT NULL,
      admission_date TIMESTAMPTZ NOT NULL,
      labor_onset VARCHAR(20),
      stage VARCHAR(20) NOT NULL DEFAULT 'first',
      cervix_dilation_cm NUMERIC(4,1),
      effacement_pct INTEGER,
      station VARCHAR(10),
      membrane_status VARCHAR(20),
      liquor VARCHAR(40),
      delivery_mode VARCHAR(40),
      delivery_time TIMESTAMPTZ,
      perineal_status VARCHAR(40),
      blood_loss_ml INTEGER,
      complications TEXT,
      obstetrician_id INTEGER,
      anesthetist_id INTEGER,
      pediatrician_id INTEGER,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_labor_preg_idx ON mch_labor_records(pregnancy_id);
  `);

  // ── partograph entries ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_partograph_entries (
      id SERIAL PRIMARY KEY,
      labor_id INTEGER NOT NULL,
      recorded_at TIMESTAMPTZ NOT NULL,
      cervix_dilation_cm NUMERIC(4,1),
      descent_station VARCHAR(10),
      contractions_per_10min INTEGER,
      contraction_duration_seconds INTEGER,
      fetal_heart_rate INTEGER,
      maternal_pulse INTEGER,
      maternal_bp_systolic INTEGER,
      maternal_bp_diastolic INTEGER,
      temperature NUMERIC(4,1),
      urine_protein VARCHAR(10),
      drugs_given TEXT,
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_part_labor_idx ON mch_partograph_entries(labor_id, recorded_at);
  `);

  // ── newborns ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_newborns (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      pregnancy_id INTEGER,
      labor_id INTEGER,
      newborn_number VARCHAR(40),
      mother_name VARCHAR(160),
      patient_id INTEGER,
      birth_datetime TIMESTAMPTZ NOT NULL,
      sex VARCHAR(8),
      birth_weight_g INTEGER,
      length_cm NUMERIC(5,2),
      head_circumference_cm NUMERIC(5,2),
      apgar_1min INTEGER,
      apgar_5min INTEGER,
      apgar_10min INTEGER,
      gestational_age_weeks INTEGER,
      delivery_mode VARCHAR(40),
      resuscitation_required BOOLEAN NOT NULL DEFAULT FALSE,
      resuscitation_details TEXT,
      breastfeeding_initiated BOOLEAN NOT NULL DEFAULT FALSE,
      vitamin_k_given BOOLEAN NOT NULL DEFAULT FALSE,
      bcg_given BOOLEAN NOT NULL DEFAULT FALSE,
      hep_b_given BOOLEAN NOT NULL DEFAULT FALSE,
      opv_given BOOLEAN NOT NULL DEFAULT FALSE,
      nicu_admitted BOOLEAN NOT NULL DEFAULT FALSE,
      pediatrician_id INTEGER,
      status VARCHAR(20) NOT NULL DEFAULT 'well',
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_nb_preg_idx ON mch_newborns(pregnancy_id);
    CREATE INDEX IF NOT EXISTS mch_nb_org_branch_idx ON mch_newborns(org_id, branch_id);
    CREATE UNIQUE INDEX IF NOT EXISTS mch_nb_number_uq ON mch_newborns(org_id, newborn_number)
      WHERE newborn_number IS NOT NULL;
  `);

  // ── NICU admissions ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_nicu_admissions (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER,
      newborn_id INTEGER NOT NULL,
      admission_number VARCHAR(40),
      admission_date TIMESTAMPTZ NOT NULL,
      level VARCHAR(20),
      admission_diagnosis TEXT,
      admission_weight_g INTEGER,
      gestational_age_weeks INTEGER,
      ventilator_required BOOLEAN NOT NULL DEFAULT FALSE,
      ventilator_mode VARCHAR(40),
      surfactant_given BOOLEAN NOT NULL DEFAULT FALSE,
      iv_fluids_started BOOLEAN NOT NULL DEFAULT FALSE,
      antibiotics_started BOOLEAN NOT NULL DEFAULT FALSE,
      bed_number VARCHAR(20),
      neonatologist_id INTEGER,
      status VARCHAR(20) NOT NULL DEFAULT 'admitted',
      discharge_date TIMESTAMPTZ,
      discharge_summary TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_nicu_nb_idx ON mch_nicu_admissions(newborn_id);
    CREATE INDEX IF NOT EXISTS mch_nicu_status_idx ON mch_nicu_admissions(status);
  `);

  // ── NICU vitals ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_nicu_vitals (
      id SERIAL PRIMARY KEY,
      nicu_admission_id INTEGER NOT NULL,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      heart_rate INTEGER,
      respiratory_rate INTEGER,
      temperature NUMERIC(4,1),
      spo2 INTEGER,
      blood_pressure_systolic INTEGER,
      blood_pressure_diastolic INTEGER,
      blood_glucose NUMERIC(5,1),
      bilirubin NUMERIC(5,2),
      feed_type VARCHAR(20),
      feed_volume_ml NUMERIC(6,2),
      output_urine_ml NUMERIC(6,2),
      output_stool VARCHAR(20),
      notes TEXT,
      recorded_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_nv_admission_idx ON mch_nicu_vitals(nicu_admission_id, recorded_at);
  `);

  // ── vaccination schedule templates (national IAP/WHO) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_vaccination_templates (
      id SERIAL PRIMARY KEY,
      org_id INTEGER,
      schedule_name VARCHAR(80) NOT NULL,
      vaccine_code VARCHAR(40) NOT NULL,
      vaccine_name VARCHAR(120) NOT NULL,
      dose_number INTEGER NOT NULL,
      due_age_days INTEGER NOT NULL,
      route VARCHAR(20),
      site VARCHAR(40),
      is_default BOOLEAN NOT NULL DEFAULT TRUE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_vt_schedule_idx ON mch_vaccination_templates(schedule_name, due_age_days);
  `);

  // ── per-child vaccination schedule ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_vaccinations (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      newborn_id INTEGER NOT NULL,
      vaccine_code VARCHAR(40) NOT NULL,
      vaccine_name VARCHAR(120) NOT NULL,
      dose_number INTEGER NOT NULL,
      due_date DATE NOT NULL,
      given_date DATE,
      batch_number VARCHAR(40),
      manufacturer VARCHAR(80),
      site VARCHAR(40),
      route VARCHAR(20),
      given_by INTEGER,
      adverse_event TEXT,
      status VARCHAR(20) NOT NULL DEFAULT 'scheduled',
      notes TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_vac_nb_idx ON mch_vaccinations(newborn_id, due_date);
    CREATE INDEX IF NOT EXISTS mch_vac_status_idx ON mch_vaccinations(status);
  `);

  // ── pediatric visits (well-child / sick visits) ──
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS mch_pediatric_visits (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      newborn_id INTEGER NOT NULL,
      visit_date DATE NOT NULL,
      visit_type VARCHAR(20) NOT NULL DEFAULT 'well_child',
      age_months INTEGER,
      weight_kg NUMERIC(5,2),
      length_cm NUMERIC(5,2),
      head_circumference_cm NUMERIC(5,2),
      bmi NUMERIC(5,2),
      weight_percentile INTEGER,
      length_percentile INTEGER,
      head_circumference_percentile INTEGER,
      milestones_assessment JSONB,
      complaints TEXT,
      examination_findings TEXT,
      diagnosis TEXT,
      treatment TEXT,
      next_visit_date DATE,
      pediatrician_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS mch_pv_nb_idx ON mch_pediatric_visits(newborn_id, visit_date);
  `);
}
