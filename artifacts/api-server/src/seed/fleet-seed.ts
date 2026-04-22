import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

interface DbRow {
  id: number;
  cnt?: string;
  [key: string]: unknown;
}

function getRowId(row: DbRow): number {
  return Number(row.id);
}

function getRowCount(row: DbRow): number {
  return Number(row.cnt);
}

export async function ensureFleetTables() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_config (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      fleet_manager_id INTEGER,
      control_room_phone VARCHAR(20),
      emergency_dispatch_target_mins INTEGER DEFAULT 3,
      gps_offline_alert_mins INTEGER DEFAULT 10,
      fuel_low_threshold_percent INTEGER DEFAULT 25,
      maintenance_due_km_alert INTEGER DEFAULT 500,
      maintenance_due_days_alert INTEGER DEFAULT 30,
      inter_branch_sharing_enabled BOOLEAN DEFAULT false,
      admin_booking_requires_approval BOOLEAN DEFAULT true,
      staff_transport_enabled BOOLEAN DEFAULT false,
      driver_app_gps_interval_seconds INTEGER DEFAULT 30,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_vehicles (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      vehicle_number VARCHAR(30),
      registration_number VARCHAR(30),
      vehicle_name VARCHAR(100),
      fleet_type VARCHAR(20) DEFAULT 'medical',
      vehicle_type VARCHAR(50),
      make VARCHAR(50),
      model VARCHAR(50),
      year INTEGER,
      color VARCHAR(20),
      chassis_number VARCHAR(50),
      engine_number VARCHAR(50),
      fuel_type VARCHAR(20) DEFAULT 'diesel',
      seating_capacity INTEGER DEFAULT 2,
      stretcher_capacity INTEGER,
      owning_branch_id INTEGER DEFAULT 1,
      shared_across_branches BOOLEAN DEFAULT false,
      shared_with_branch_ids JSONB,
      equipment_list JSONB,
      insurance_policy_number VARCHAR(50),
      insurance_provider VARCHAR(100),
      insurance_valid_upto DATE,
      fitness_certificate_number VARCHAR(50),
      fitness_valid_upto DATE,
      puc_number VARCHAR(50),
      puc_valid_upto DATE,
      permit_type VARCHAR(30),
      permit_number VARCHAR(50),
      permit_valid_upto DATE,
      drug_license_number VARCHAR(50),
      drug_license_valid_upto DATE,
      ais125_compliant BOOLEAN DEFAULT false,
      state_ems_empanelment BOOLEAN DEFAULT false,
      empanelment_108_102 BOOLEAN DEFAULT false,
      current_odometer_km REAL DEFAULT 0,
      service_interval_km INTEGER DEFAULT 5000,
      service_interval_days INTEGER DEFAULT 90,
      last_service_date DATE,
      next_service_due_date DATE,
      next_service_due_km REAL,
      current_driver_id INTEGER,
      current_location_lat REAL,
      current_location_lng REAL,
      last_gps_update TIMESTAMPTZ,
      status VARCHAR(20) DEFAULT 'available',
      grounded_reason TEXT,
      is_active BOOLEAN DEFAULT true,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_drivers (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      driver_number VARCHAR(30),
      employee_id INTEGER,
      first_name VARCHAR(50) NOT NULL,
      last_name VARCHAR(50) NOT NULL,
      date_of_birth DATE,
      gender VARCHAR(10),
      phone VARCHAR(20),
      alternate_phone VARCHAR(20),
      email VARCHAR(100),
      address TEXT,
      city VARCHAR(50),
      state VARCHAR(50),
      pincode VARCHAR(10),
      license_number VARCHAR(30) NOT NULL,
      license_type VARCHAR(20) DEFAULT 'HMV',
      license_valid_upto DATE,
      blood_group VARCHAR(5),
      emt_certified BOOLEAN DEFAULT false,
      defensive_driving_trained BOOLEAN DEFAULT false,
      emergency_driving_trained BOOLEAN DEFAULT false,
      medical_fitness_valid_upto DATE,
      assigned_branch_id INTEGER DEFAULT 1,
      can_drive_vehicle_types JSONB DEFAULT '[]',
      can_cross_branch BOOLEAN DEFAULT false,
      current_vehicle_id INTEGER,
      status VARCHAR(20) DEFAULT 'available',
      inactive_reason TEXT,
      total_trips INTEGER DEFAULT 0,
      total_km_driven REAL DEFAULT 0,
      total_emergency_trips INTEGER DEFAULT 0,
      is_active BOOLEAN DEFAULT true,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_crew_members (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      user_id INTEGER,
      first_name VARCHAR(50) NOT NULL,
      last_name VARCHAR(50) NOT NULL,
      crew_type VARCHAR(30),
      qualification VARCHAR(100),
      emt_level VARCHAR(20),
      certification_number VARCHAR(50),
      certification_valid_upto DATE,
      assigned_branch_id INTEGER DEFAULT 1,
      can_cross_branch BOOLEAN DEFAULT false,
      phone VARCHAR(20),
      status VARCHAR(20) DEFAULT 'available',
      is_active BOOLEAN DEFAULT true,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_vehicle_equipment_checks (
      id SERIAL PRIMARY KEY,
      vehicle_id INTEGER NOT NULL,
      check_type VARCHAR(20) DEFAULT 'daily',
      check_date DATE DEFAULT CURRENT_DATE,
      check_time TIME DEFAULT CURRENT_TIME,
      items JSONB DEFAULT '[]',
      overall_status VARCHAR(20) DEFAULT 'ready',
      defects_noted TEXT,
      action_taken TEXT,
      checked_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_drug_kit_inventory (
      id SERIAL PRIMARY KEY,
      vehicle_id INTEGER NOT NULL,
      drug_name VARCHAR(100) NOT NULL,
      generic_name VARCHAR(100),
      schedule VARCHAR(10) DEFAULT 'OTC',
      quantity_current INTEGER DEFAULT 0,
      quantity_minimum INTEGER DEFAULT 1,
      unit VARCHAR(20) DEFAULT 'units',
      expiry_date DATE,
      batch_number VARCHAR(30),
      restocked_by INTEGER,
      last_restocked_date DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_emergency_calls (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      call_number VARCHAR(30),
      call_received_at TIMESTAMPTZ DEFAULT NOW(),
      call_received_by INTEGER,
      caller_name VARCHAR(100),
      caller_phone VARCHAR(20),
      call_source VARCHAR(30) DEFAULT 'inbound_phone',
      patient_name VARCHAR(100),
      patient_age INTEGER,
      patient_gender VARCHAR(10),
      patient_count INTEGER DEFAULT 1,
      pickup_address TEXT,
      pickup_landmark VARCHAR(200),
      pickup_city VARCHAR(50),
      pickup_lat REAL,
      pickup_lng REAL,
      emergency_type VARCHAR(50) DEFAULT 'other',
      emergency_description TEXT,
      patient_condition VARCHAR(30) DEFAULT 'unknown',
      breathing VARCHAR(10) DEFAULT 'unknown',
      bleeding VARCHAR(10) DEFAULT 'none',
      severity VARCHAR(20) DEFAULT 'P2_urgent',
      dispatched_vehicle_id INTEGER,
      dispatched_driver_id INTEGER,
      dispatched_crew JSONB,
      dispatched_at TIMESTAMPTZ,
      dispatch_delay_mins REAL,
      dispatch_target_met BOOLEAN,
      destination_hospital_id INTEGER,
      destination_hospital_name VARCHAR(200),
      destination_address TEXT,
      destination_lat REAL,
      destination_lng REAL,
      vehicle_en_route_at TIMESTAMPTZ,
      vehicle_arrived_scene_at TIMESTAMPTZ,
      patient_loaded_at TIMESTAMPTZ,
      vehicle_en_route_hospital_at TIMESTAMPTZ,
      vehicle_arrived_hospital_at TIMESTAMPTZ,
      patient_handover_at TIMESTAMPTZ,
      vehicle_available_at TIMESTAMPTZ,
      patient_id INTEGER,
      admission_id INTEGER,
      handover_notes TEXT,
      outcome VARCHAR(50),
      pre_alert_sent BOOLEAN DEFAULT false,
      pre_alert_sent_at TIMESTAMPTZ,
      pre_alert_acknowledged BOOLEAN DEFAULT false,
      pre_alert_acknowledged_by INTEGER,
      status VARCHAR(30) DEFAULT 'call_received',
      cancellation_reason TEXT,
      cancelled_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_call_status_timeline (
      id SERIAL PRIMARY KEY,
      call_id INTEGER NOT NULL,
      status VARCHAR(30) NOT NULL,
      status_time TIMESTAMPTZ DEFAULT NOW(),
      location_lat REAL,
      location_lng REAL,
      updated_by INTEGER,
      source VARCHAR(30),
      notes TEXT
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_pre_hospital_vitals (
      id SERIAL PRIMARY KEY,
      call_id INTEGER NOT NULL,
      patient_id INTEGER,
      recorded_at TIMESTAMPTZ DEFAULT NOW(),
      recorded_by INTEGER,
      sequence_number INTEGER DEFAULT 1,
      bp_systolic INTEGER,
      bp_diastolic INTEGER,
      pulse_rate INTEGER,
      pulse_rhythm VARCHAR(20),
      spo2 INTEGER,
      respiratory_rate INTEGER,
      gcs_eye INTEGER,
      gcs_verbal INTEGER,
      gcs_motor INTEGER,
      gcs_total INTEGER,
      blood_glucose NUMERIC,
      temperature NUMERIC,
      pain_score INTEGER,
      pupil_right VARCHAR(20),
      pupil_left VARCHAR(20),
      skin VARCHAR(20),
      notes TEXT
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_pre_hospital_interventions (
      id SERIAL PRIMARY KEY,
      call_id INTEGER NOT NULL,
      intervention_type VARCHAR(50),
      details TEXT,
      performed_at TIMESTAMPTZ DEFAULT NOW(),
      performed_by INTEGER,
      response VARCHAR(50),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_transfer_requests (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      transfer_number VARCHAR(30),
      transfer_direction VARCHAR(20),
      patient_id INTEGER,
      patient_name VARCHAR(100),
      patient_age INTEGER,
      patient_gender VARCHAR(10),
      admission_id INTEGER,
      referring_hospital_name VARCHAR(200),
      referring_doctor_name VARCHAR(100),
      referring_doctor_phone VARCHAR(20),
      referring_branch_id INTEGER,
      receiving_hospital_name VARCHAR(200),
      receiving_hospital_address TEXT,
      receiving_doctor_name VARCHAR(100),
      receiving_doctor_phone VARCHAR(20),
      receiving_branch_id INTEGER,
      bed_confirmed BOOLEAN DEFAULT false,
      bed_number VARCHAR(20),
      diagnosis TEXT,
      clinical_summary TEXT,
      reason_for_transfer VARCHAR(50),
      current_condition TEXT,
      ventilator_dependent BOOLEAN DEFAULT false,
      iv_lines BOOLEAN DEFAULT false,
      foley_catheter BOOLEAN DEFAULT false,
      blood_required BOOLEAN DEFAULT false,
      blood_units INTEGER,
      special_equipment TEXT,
      crew_requirement TEXT,
      consent_signed BOOLEAN DEFAULT false,
      consent_document_url TEXT,
      transfer_summary_prepared BOOLEAN DEFAULT false,
      transfer_summary_url TEXT,
      reports_included BOOLEAN DEFAULT false,
      reports_list JSONB,
      medications_packed BOOLEAN DEFAULT false,
      transfer_checklist_completed BOOLEAN DEFAULT false,
      checklist_completed_by INTEGER,
      checklist_completed_at TIMESTAMPTZ,
      call_id INTEGER,
      vehicle_id INTEGER,
      driver_id INTEGER,
      crew_ids JSONB,
      departure_time TIMESTAMPTZ,
      estimated_arrival_time TIMESTAMPTZ,
      actual_arrival_time TIMESTAMPTZ,
      transfer_completed BOOLEAN DEFAULT false,
      completion_notes TEXT,
      handover_document_url TEXT,
      status VARCHAR(30) DEFAULT 'requested',
      requested_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_transfer_checklist_items (
      id SERIAL PRIMARY KEY,
      transfer_id INTEGER NOT NULL,
      item_category VARCHAR(50),
      item_name TEXT NOT NULL,
      is_mandatory BOOLEAN DEFAULT true,
      status VARCHAR(20) DEFAULT 'pending',
      done_by INTEGER,
      done_at TIMESTAMPTZ,
      notes TEXT
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_transport_bookings (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      booking_number VARCHAR(30),
      booking_type VARCHAR(20) DEFAULT 'single',
      patient_id INTEGER,
      pickup_address TEXT,
      pickup_lat REAL,
      pickup_lng REAL,
      destination_address TEXT,
      destination_lat REAL,
      destination_lng REAL,
      trip_type VARCHAR(20) DEFAULT 'one_way',
      trip_date DATE,
      pickup_time TIME,
      return_time TIME,
      patient_condition VARCHAR(30) DEFAULT 'ambulatory',
      oxygen_required BOOLEAN DEFAULT false,
      attendant_required BOOLEAN DEFAULT false,
      special_equipment TEXT,
      notes TEXT,
      is_recurring BOOLEAN DEFAULT false,
      recurrence_pattern VARCHAR(20),
      recurrence_days JSONB,
      recurrence_end_date DATE,
      billing_type VARCHAR(20) DEFAULT 'walkin',
      rate_per_km REAL,
      flat_rate REAL,
      estimated_distance_km REAL,
      estimated_amount REAL,
      actual_distance_km REAL,
      actual_amount REAL,
      vehicle_id INTEGER,
      driver_id INTEGER,
      requested_by INTEGER,
      cancellation_reason TEXT,
      status VARCHAR(30) DEFAULT 'booked',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_recurring_booking_series (
      id SERIAL PRIMARY KEY,
      parent_booking_id INTEGER NOT NULL,
      series_start_date DATE,
      series_end_date DATE,
      total_trips_planned INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_admin_bookings (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      booking_number VARCHAR(30),
      requested_by INTEGER,
      requester_department VARCHAR(100),
      requester_designation VARCHAR(100),
      purpose_type VARCHAR(50),
      purpose_description TEXT,
      trip_date DATE,
      departure_time TIME,
      estimated_return_time TIME,
      stops JSONB DEFAULT '[]',
      passenger_count INTEGER DEFAULT 1,
      passenger_list JSONB,
      preferred_vehicle_type VARCHAR(50),
      is_cross_branch BOOLEAN DEFAULT false,
      destination_branch_id INTEGER,
      requires_approval BOOLEAN DEFAULT true,
      approved_by INTEGER,
      approved_at TIMESTAMPTZ,
      approval_notes TEXT,
      rejected_by INTEGER,
      rejection_reason TEXT,
      cost_center_department VARCHAR(100),
      cost_center_code VARCHAR(30),
      vehicle_id INTEGER,
      driver_id INTEGER,
      assigned_by INTEGER,
      assigned_at TIMESTAMPTZ,
      trip_start_odometer REAL,
      trip_end_odometer REAL,
      actual_km REAL,
      actual_departure_time TIME,
      actual_return_time TIME,
      fuel_filled BOOLEAN DEFAULT false,
      fuel_litres REAL,
      fuel_amount REAL,
      toll_charges REAL,
      parking_charges REAL,
      other_expenses REAL,
      total_expenses REAL,
      status VARCHAR(30) DEFAULT 'pending_approval',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_staff_transport_routes (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      route_name VARCHAR(100) NOT NULL,
      route_code VARCHAR(30),
      shift_type VARCHAR(20) DEFAULT 'morning',
      departure_time TIME,
      stops JSONB DEFAULT '[]',
      total_distance_km REAL,
      estimated_duration_mins INTEGER,
      vehicle_id INTEGER,
      driver_id INTEGER,
      is_active BOOLEAN DEFAULT true,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_staff_transport_trips (
      id SERIAL PRIMARY KEY,
      route_id INTEGER NOT NULL,
      trip_date DATE,
      shift_type VARCHAR(20) DEFAULT 'morning',
      vehicle_id INTEGER,
      driver_id INTEGER,
      total_staff_expected INTEGER DEFAULT 0,
      total_staff_boarded INTEGER DEFAULT 0,
      status VARCHAR(20) DEFAULT 'scheduled',
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_fuel_logs (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      vehicle_id INTEGER NOT NULL,
      driver_id INTEGER,
      fill_type VARCHAR(20) DEFAULT 'full_tank',
      fuel_type VARCHAR(20) DEFAULT 'diesel',
      quantity_litres REAL,
      kwh_charged REAL,
      rate_per_litre REAL,
      amount REAL NOT NULL,
      odometer_at_fill REAL NOT NULL,
      km_since_last_fill REAL,
      mileage_kmpl REAL,
      expected_mileage_kmpl REAL,
      mileage_variance_percent REAL,
      fill_station_name VARCHAR(100),
      fill_station_city VARCHAR(50),
      payment_mode VARCHAR(20) DEFAULT 'cash',
      bill_number VARCHAR(30),
      fuel_card_number VARCHAR(30),
      is_anomalous BOOLEAN DEFAULT false,
      anomaly_type VARCHAR(50),
      anomaly_reviewed BOOLEAN DEFAULT false,
      anomaly_notes TEXT,
      reviewed_by INTEGER,
      log_date DATE DEFAULT CURRENT_DATE,
      log_time TIME DEFAULT CURRENT_TIME,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_maintenance_records (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      vehicle_id INTEGER NOT NULL,
      record_type VARCHAR(20) DEFAULT 'preventive',
      scheduled_date DATE,
      scheduled_km REAL,
      actual_date DATE,
      vendor_garage_name VARCHAR(100),
      vendor_address TEXT,
      work_description TEXT,
      parts_replaced JSONB,
      labour_cost REAL DEFAULT 0,
      total_cost REAL DEFAULT 0,
      invoice_number VARCHAR(30),
      odometer_at_service REAL,
      next_service_km REAL,
      next_service_date DATE,
      vehicle_down_from DATE,
      vehicle_available_from DATE,
      downtime_days INTEGER,
      recorded_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_breakdown_reports (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      vehicle_id INTEGER NOT NULL,
      call_id INTEGER,
      trip_id INTEGER,
      breakdown_date DATE DEFAULT CURRENT_DATE,
      breakdown_time TIME DEFAULT CURRENT_TIME,
      breakdown_location TEXT,
      breakdown_lat REAL,
      breakdown_lng REAL,
      reported_by INTEGER,
      breakdown_type VARCHAR(20),
      description TEXT,
      roadside_assistance_called BOOLEAN DEFAULT false,
      relief_vehicle_dispatched BOOLEAN DEFAULT false,
      relief_vehicle_id INTEGER,
      resolution VARCHAR(30),
      resolved_at TIMESTAMPTZ,
      maintenance_record_id INTEGER,
      status VARCHAR(20) DEFAULT 'reported',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_rate_master (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      service_type VARCHAR(50) NOT NULL,
      vehicle_type VARCHAR(50),
      patient_category VARCHAR(30) DEFAULT 'general',
      billing_model VARCHAR(30) DEFAULT 'flat_rate',
      base_charge REAL DEFAULT 0,
      per_km_rate REAL,
      minimum_km REAL,
      free_km REAL,
      after_hours_surcharge_percent REAL DEFAULT 0,
      after_hours_from TIME DEFAULT '22:00',
      after_hours_to TIME DEFAULT '06:00',
      is_gst_applicable BOOLEAN DEFAULT true,
      gst_rate REAL DEFAULT 18,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_invoices (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      invoice_number VARCHAR(30),
      invoice_type VARCHAR(30) DEFAULT 'patient',
      patient_id INTEGER,
      corporate_account_id INTEGER,
      tpa_id INTEGER,
      call_id INTEGER,
      booking_id INTEGER,
      transfer_id INTEGER,
      service_description TEXT,
      distance_km REAL,
      base_charge REAL DEFAULT 0,
      km_charges REAL DEFAULT 0,
      surcharges REAL DEFAULT 0,
      gst_amount REAL DEFAULT 0,
      total_amount REAL NOT NULL,
      billing_posted_to VARCHAR(30) DEFAULT 'direct_payment',
      payment_status VARCHAR(20) DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_mortuary_transport (
      id SERIAL PRIMARY KEY,
      org_id INTEGER NOT NULL DEFAULT 1,
      branch_id INTEGER NOT NULL DEFAULT 1,
      request_number VARCHAR(30),
      request_type VARCHAR(50) DEFAULT 'hospital_to_destination',
      patient_id INTEGER,
      deceased_name VARCHAR(100),
      deceased_age INTEGER,
      deceased_gender VARCHAR(10),
      death_time TIME,
      death_date DATE,
      death_certificate_number VARCHAR(50),
      death_certificate_url VARCHAR(500),
      is_mlc BOOLEAN DEFAULT false,
      mlc_number VARCHAR(30),
      hospital_clearance_obtained BOOLEAN DEFAULT false,
      hospital_clearance_by INTEGER,
      no_dues_cleared BOOLEAN DEFAULT false,
      police_noc_obtained BOOLEAN DEFAULT false,
      inter_state_permit_obtained BOOLEAN DEFAULT false,
      embalming_required BOOLEAN DEFAULT false,
      embalming_done BOOLEAN DEFAULT false,
      embalming_done_at TIMESTAMPTZ,
      all_clearances_obtained BOOLEAN DEFAULT false,
      clearance_approved_by INTEGER,
      clearance_approved_at TIMESTAMPTZ,
      next_of_kin_name VARCHAR(100),
      next_of_kin_relation VARCHAR(30),
      next_of_kin_phone VARCHAR(20),
      next_of_kin_id_proof_type VARCHAR(30),
      next_of_kin_id_number VARCHAR(50),
      destination_type VARCHAR(30) DEFAULT 'home',
      destination_address TEXT,
      destination_city VARCHAR(50),
      destination_state VARCHAR(50),
      estimated_distance_km REAL,
      is_inter_state BOOLEAN DEFAULT false,
      vehicle_id INTEGER,
      driver_id INTEGER,
      attendant_ids JSONB,
      dispatch_time TIMESTAMPTZ,
      actual_arrival TIMESTAMPTZ,
      transport_charges REAL,
      embalming_charges REAL,
      coffin_charges REAL,
      total_charges REAL,
      requested_by INTEGER,
      status VARCHAR(30) DEFAULT 'requested',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS fleet_vehicle_location_log (
      id SERIAL PRIMARY KEY,
      vehicle_id INTEGER NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      speed REAL,
      heading REAL,
      trip_id INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // Phase 2c: drop legacy DEFAULT 1 on org_id/branch_id from existing installs.
  // CREATE TABLE statements above keep DEFAULT 1 for back-compat with rows
  // already in deployed databases. ALTER ... DROP DEFAULT is idempotent and
  // closes the silent-tenant-1 routing for any future inserts.
  await db.execute(sql`
    ALTER TABLE fleet_config                    ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_config                    ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_vehicles                  ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_vehicles                  ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_vehicles                  ALTER COLUMN owning_branch_id  DROP DEFAULT;
    ALTER TABLE fleet_drivers                   ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_drivers                   ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_drivers                   ALTER COLUMN assigned_branch_id DROP DEFAULT;
    ALTER TABLE fleet_crew_members              ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_crew_members              ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_crew_members              ALTER COLUMN assigned_branch_id DROP DEFAULT;
    ALTER TABLE fleet_emergency_calls           ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_emergency_calls           ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_transfer_requests         ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_transfer_requests         ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_transport_bookings        ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_transport_bookings        ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_admin_bookings            ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_admin_bookings            ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_staff_transport_routes    ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_staff_transport_routes    ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_fuel_logs                 ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_fuel_logs                 ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_maintenance_records       ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_maintenance_records       ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_breakdown_reports         ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_rate_master               ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_rate_master               ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_invoices                  ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_invoices                  ALTER COLUMN branch_id         DROP DEFAULT;
    ALTER TABLE fleet_mortuary_transport        ALTER COLUMN org_id            DROP DEFAULT;
    ALTER TABLE fleet_mortuary_transport        ALTER COLUMN branch_id         DROP DEFAULT;
  `);

  console.log("[Fleet] All fleet tables ensured.");
}

export async function seedFleetModule() {
  const marker = await db.execute(sql`SELECT count(*) as cnt FROM fleet_config WHERE branch_id = 1`);
  if (getRowCount(marker.rows[0] as DbRow) > 0) {
    console.log("[Fleet Seed] Data already exists, skipping seed.");
    return;
  }

  console.log("[Fleet Seed] Seeding fleet config...");
  await db.execute(sql`
    INSERT INTO fleet_config (org_id, branch_id, control_room_phone, emergency_dispatch_target_mins, gps_offline_alert_mins, fuel_low_threshold_percent, maintenance_due_km_alert, maintenance_due_days_alert, inter_branch_sharing_enabled, admin_booking_requires_approval, staff_transport_enabled, driver_app_gps_interval_seconds)
    VALUES (1, 1, '+91 40 2345 6789', 3, 10, 25, 500, 30, true, true, true, 30)
  `);

  console.log("[Fleet Seed] Seeding vehicles...");
  const vehicles = [
    { reg: "TS09UA1234", name: "Ambulance Alpha", fleet: "medical", type: "ALS_ambulance", make: "Force", model: "Traveller Ambulance", year: 2023, fuel: "diesel", seats: 4, stretcher: 1, odo: 34520, equip: ["Cardiac Monitor", "Defibrillator", "Ventilator", "Suction Unit", "Spine Board", "Oxygen Cylinders x2", "IV Infusion Pump", "Pulse Oximeter"], ais: true, ems: true, ins_pol: "INS/HYD/AMB/2024/001", ins_prov: "New India Assurance", ins_exp: "2027-03-31", fit_num: "FIT/TS/2024/AMB001", fit_exp: "2026-12-31", puc: "PUC/TS/2024/001", puc_exp: "2026-06-30", permit: "ALL_INDIA", permit_num: "PMT/TS/AI/2024/001", permit_exp: "2028-12-31", drug_lic: "DL/TS/AMB/2024/001", drug_exp: "2026-12-31" },
    { reg: "TS09UA1235", name: "Ambulance Bravo", fleet: "medical", type: "ALS_ambulance", make: "Force", model: "Traveller Ambulance", year: 2022, fuel: "diesel", seats: 4, stretcher: 1, odo: 52180, equip: ["Cardiac Monitor", "Defibrillator", "Suction Unit", "Spine Board", "Oxygen Cylinders x2", "Pulse Oximeter"], ais: true, ems: true, ins_pol: "INS/HYD/AMB/2024/002", ins_prov: "New India Assurance", ins_exp: "2027-01-15", fit_num: "FIT/TS/2024/AMB002", fit_exp: "2026-11-30", puc: "PUC/TS/2024/002", puc_exp: "2026-05-31", permit: "ALL_INDIA", permit_num: "PMT/TS/AI/2024/002", permit_exp: "2028-06-30", drug_lic: "DL/TS/AMB/2024/002", drug_exp: "2026-11-30" },
    { reg: "TS09UB2001", name: "Ambulance Charlie", fleet: "medical", type: "BLS_ambulance", make: "Tata", model: "Winger Ambulance", year: 2023, fuel: "diesel", seats: 6, stretcher: 1, odo: 28760, equip: ["First Aid Kit", "Oxygen Cylinder", "Stretcher", "Suction Unit", "Spine Board", "BP Monitor"], ais: false, ems: true, ins_pol: "INS/HYD/AMB/2024/003", ins_prov: "ICICI Lombard", ins_exp: "2027-02-28", fit_num: "FIT/TS/2024/BLS001", fit_exp: "2026-10-31", puc: "PUC/TS/2024/003", puc_exp: "2026-04-30", permit: "STATE", permit_num: "PMT/TS/ST/2024/001", permit_exp: "2027-12-31", drug_lic: null, drug_exp: null },
    { reg: "TS09UB2002", name: "Ambulance Delta", fleet: "medical", type: "BLS_ambulance", make: "Tata", model: "Winger Ambulance", year: 2021, fuel: "diesel", seats: 6, stretcher: 1, odo: 67430, equip: ["First Aid Kit", "Oxygen Cylinder", "Stretcher", "BP Monitor", "Glucometer"], ais: false, ems: false, ins_pol: "INS/HYD/AMB/2024/004", ins_prov: "Bajaj Allianz", ins_exp: "2026-08-15", fit_num: "FIT/TS/2024/BLS002", fit_exp: "2026-09-30", puc: "PUC/TS/2024/004", puc_exp: "2026-03-31", permit: "STATE", permit_num: "PMT/TS/ST/2024/002", permit_exp: "2027-06-30", drug_lic: null, drug_exp: null },
    { reg: "TS09UC3001", name: "Patient Van 1", fleet: "medical", type: "patient_transport_ambulance", make: "Maruti", model: "Eeco Ambulance", year: 2022, fuel: "petrol", seats: 7, stretcher: 0, odo: 41250, equip: ["First Aid Kit", "Wheelchair", "Oxygen Portable"], ais: false, ems: false, ins_pol: "INS/HYD/PTV/2024/001", ins_prov: "HDFC ERGO", ins_exp: "2027-04-30", fit_num: "FIT/TS/2024/PTV001", fit_exp: "2026-12-31", puc: "PUC/TS/2024/005", puc_exp: "2026-06-30", permit: "STATE", permit_num: "PMT/TS/ST/2024/003", permit_exp: "2027-12-31", drug_lic: null, drug_exp: null },
    { reg: "TS09UC3002", name: "Patient Van 2", fleet: "medical", type: "patient_transport_ambulance", make: "Maruti", model: "Eeco Ambulance", year: 2023, fuel: "CNG", seats: 7, stretcher: 0, odo: 18930, equip: ["First Aid Kit", "Wheelchair", "Oxygen Portable", "BP Monitor"], ais: false, ems: false, ins_pol: "INS/HYD/PTV/2024/002", ins_prov: "Star Health", ins_exp: "2027-05-31", fit_num: "FIT/TS/2024/PTV002", fit_exp: "2027-01-31", puc: "PUC/TS/2024/006", puc_exp: "2026-07-31", permit: "STATE", permit_num: "PMT/TS/ST/2024/004", permit_exp: "2028-01-31", drug_lic: null, drug_exp: null },
    { reg: "TS09UD4001", name: "Mortuary Van", fleet: "medical", type: "dead_body_van", make: "Tata", model: "407 Refrigerated", year: 2020, fuel: "diesel", seats: 3, stretcher: 0, odo: 22180, equip: ["Refrigeration Unit", "Body Bag", "Stretcher", "PPE Kit"], ais: false, ems: false, ins_pol: "INS/HYD/DBV/2024/001", ins_prov: "Oriental Insurance", ins_exp: "2026-12-31", fit_num: "FIT/TS/2024/DBV001", fit_exp: "2026-08-31", puc: "PUC/TS/2024/007", puc_exp: "2026-05-31", permit: "ALL_INDIA", permit_num: "PMT/TS/AI/2024/003", permit_exp: "2027-12-31", drug_lic: null, drug_exp: null },
    { reg: "TS09UE5001", name: "Director Car", fleet: "administrative", type: "executive_car", make: "Toyota", model: "Innova Crysta", year: 2023, fuel: "diesel", seats: 7, stretcher: 0, odo: 15420, equip: [], ais: false, ems: false, ins_pol: "INS/HYD/CAR/2024/001", ins_prov: "HDFC ERGO", ins_exp: "2027-06-30", fit_num: "FIT/TS/2024/CAR001", fit_exp: "2027-03-31", puc: "PUC/TS/2024/008", puc_exp: "2026-09-30", permit: null, permit_num: null, permit_exp: null, drug_lic: null, drug_exp: null },
    { reg: "TS09UE5002", name: "Admin Car", fleet: "administrative", type: "executive_car", make: "Maruti", model: "Ertiga", year: 2022, fuel: "petrol", seats: 7, stretcher: 0, odo: 32100, equip: [], ais: false, ems: false, ins_pol: "INS/HYD/CAR/2024/002", ins_prov: "Bajaj Allianz", ins_exp: "2027-02-28", fit_num: "FIT/TS/2024/CAR002", fit_exp: "2026-12-31", puc: "PUC/TS/2024/009", puc_exp: "2026-08-31", permit: null, permit_num: null, permit_exp: null, drug_lic: null, drug_exp: null },
    { reg: "TS09UF6001", name: "Staff Bus Morning", fleet: "administrative", type: "staff_bus", make: "Ashok Leyland", model: "Oyster", year: 2021, fuel: "diesel", seats: 32, stretcher: 0, odo: 78500, equip: [], ais: false, ems: false, ins_pol: "INS/HYD/BUS/2024/001", ins_prov: "New India Assurance", ins_exp: "2027-01-31", fit_num: "FIT/TS/2024/BUS001", fit_exp: "2026-07-31", puc: "PUC/TS/2024/010", puc_exp: "2026-04-30", permit: "STATE", permit_num: "PMT/TS/ST/2024/005", permit_exp: "2027-12-31", drug_lic: null, drug_exp: null },
    { reg: "TS09UG7001", name: "Supply Van 1", fleet: "administrative", type: "supply_van", make: "Mahindra", model: "Bolero Pickup", year: 2022, fuel: "diesel", seats: 3, stretcher: 0, odo: 45670, equip: [], ais: false, ems: false, ins_pol: "INS/HYD/VAN/2024/001", ins_prov: "ICICI Lombard", ins_exp: "2027-03-31", fit_num: "FIT/TS/2024/VAN001", fit_exp: "2026-11-30", puc: "PUC/TS/2024/011", puc_exp: "2026-06-30", permit: null, permit_num: null, permit_exp: null, drug_lic: null, drug_exp: null },
    { reg: "TS09UG7002", name: "Pharmacy Delivery Van", fleet: "administrative", type: "pharmacy_delivery", make: "Maruti", model: "Super Carry", year: 2023, fuel: "CNG", seats: 2, stretcher: 0, odo: 12340, equip: ["Temperature Controlled Box"], ais: false, ems: false, ins_pol: "INS/HYD/VAN/2024/002", ins_prov: "Star Health", ins_exp: "2027-07-31", fit_num: "FIT/TS/2024/VAN002", fit_exp: "2027-02-28", puc: "PUC/TS/2024/012", puc_exp: "2026-10-31", permit: null, permit_num: null, permit_exp: null, drug_lic: null, drug_exp: null },
  ];

  const vehicleIds: number[] = [];
  let vehIdx = 1;
  for (const v of vehicles) {
    const vehicleNumber = `VEH/1/${String(vehIdx++).padStart(4, "0")}`;
    const r = await db.execute(sql`
      INSERT INTO fleet_vehicles (org_id, branch_id, vehicle_number, registration_number, vehicle_name, fleet_type, vehicle_type, make, model, year, fuel_type, seating_capacity, stretcher_capacity, equipment_list, ais125_compliant, state_ems_empanelment, current_odometer_km, insurance_policy_number, insurance_provider, insurance_valid_upto, fitness_certificate_number, fitness_valid_upto, puc_number, puc_valid_upto, permit_type, permit_number, permit_valid_upto, drug_license_number, drug_license_valid_upto, status)
      VALUES (1, 1, ${vehicleNumber}, ${v.reg}, ${v.name}, ${v.fleet}, ${v.type}, ${v.make}, ${v.model}, ${v.year}, ${v.fuel}, ${v.seats}, ${v.stretcher || null}, ${JSON.stringify(v.equip)}, ${v.ais}, ${v.ems}, ${v.odo}, ${v.ins_pol}, ${v.ins_prov}, ${v.ins_exp}, ${v.fit_num}, ${v.fit_exp}, ${v.puc}, ${v.puc_exp}, ${v.permit || null}, ${v.permit_num || null}, ${v.permit_exp || null}, ${v.drug_lic || null}, ${v.drug_exp || null}, 'available')
      RETURNING id
    `);
    vehicleIds.push(getRowId(r.rows[0] as DbRow));
  }

  console.log("[Fleet Seed] Seeding drivers...");
  const drivers = [
    { first: "Rajesh", last: "Yadav", phone: "9876543001", lic: "TS/DL/HMV/2020/1234", licType: "HMV", licExp: "2028-05-15", blood: "O+", emt: true, defensive: true, emergency: true, medExp: "2027-06-30", city: "Hyderabad", state: "Telangana", pin: "500034", canTypes: ["ALS_ambulance", "BLS_ambulance"], totalTrips: 1245, totalKm: 67890, totalEmg: 890 },
    { first: "Suresh", last: "Kumar", phone: "9876543002", lic: "TS/DL/HMV/2019/5678", licType: "HMV", licExp: "2027-11-20", blood: "A+", emt: true, defensive: true, emergency: true, medExp: "2027-03-31", city: "Hyderabad", state: "Telangana", pin: "500028", canTypes: ["ALS_ambulance", "BLS_ambulance", "patient_transport_ambulance"], totalTrips: 980, totalKm: 54320, totalEmg: 650 },
    { first: "Venkatesh", last: "Reddy", phone: "9876543003", lic: "TS/DL/HMV/2021/9012", licType: "HMV", licExp: "2029-02-10", blood: "B+", emt: true, defensive: false, emergency: true, medExp: "2027-09-30", city: "Secunderabad", state: "Telangana", pin: "500003", canTypes: ["BLS_ambulance", "patient_transport_ambulance"], totalTrips: 756, totalKm: 41230, totalEmg: 420 },
    { first: "Mohammed", last: "Iqbal", phone: "9876543004", lic: "TS/DL/HMV/2020/3456", licType: "HMV", licExp: "2028-08-25", blood: "AB+", emt: false, defensive: true, emergency: true, medExp: "2027-04-15", city: "Hyderabad", state: "Telangana", pin: "500044", canTypes: ["BLS_ambulance", "dead_body_van"], totalTrips: 620, totalKm: 38900, totalEmg: 310 },
    { first: "Anil", last: "Sharma", phone: "9876543005", lic: "TS/DL/LMV/2022/7890", licType: "LMV", licExp: "2030-01-30", blood: "O-", emt: false, defensive: true, emergency: false, medExp: "2027-12-31", city: "Hyderabad", state: "Telangana", pin: "500081", canTypes: ["executive_car", "patient_transport_ambulance"], totalTrips: 890, totalKm: 48700, totalEmg: 0 },
    { first: "Prakash", last: "Goud", phone: "9876543006", lic: "TS/DL/HMV/2018/2345", licType: "HMV", licExp: "2026-07-10", blood: "A-", emt: true, defensive: true, emergency: true, medExp: "2027-01-31", city: "Hyderabad", state: "Telangana", pin: "500019", canTypes: ["ALS_ambulance", "BLS_ambulance", "patient_transport_ambulance", "dead_body_van"], totalTrips: 1560, totalKm: 89200, totalEmg: 1120 },
    { first: "Srinivas", last: "Rao", phone: "9876543007", lic: "TS/DL/HPMV/2019/6789", licType: "HPMV", licExp: "2027-09-05", blood: "B-", emt: false, defensive: false, emergency: false, medExp: "2027-05-31", city: "Secunderabad", state: "Telangana", pin: "500009", canTypes: ["staff_bus", "supply_van"], totalTrips: 1340, totalKm: 112500, totalEmg: 0 },
    { first: "Nagaraju", last: "Patel", phone: "9876543008", lic: "TS/DL/LMV/2021/0123", licType: "LMV", licExp: "2029-04-18", blood: "O+", emt: false, defensive: true, emergency: false, medExp: "2027-08-31", city: "Hyderabad", state: "Telangana", pin: "500072", canTypes: ["executive_car", "supply_van", "pharmacy_delivery"], totalTrips: 445, totalKm: 23100, totalEmg: 0 },
    { first: "Ravi", last: "Teja", phone: "9876543009", lic: "TS/DL/HMV/2022/4567", licType: "HMV", licExp: "2030-06-22", blood: "A+", emt: true, defensive: true, emergency: true, medExp: "2028-01-31", city: "Hyderabad", state: "Telangana", pin: "500055", canTypes: ["ALS_ambulance", "BLS_ambulance"], totalTrips: 320, totalKm: 18900, totalEmg: 210 },
    { first: "Kiran", last: "Deshmukh", phone: "9876543010", lic: "TS/DL/LMV/2020/8901", licType: "LMV", licExp: "2028-12-10", blood: "AB-", emt: false, defensive: false, emergency: false, medExp: "2027-06-30", city: "Hyderabad", state: "Telangana", pin: "500036", canTypes: ["executive_car", "pharmacy_delivery", "supply_van"], totalTrips: 567, totalKm: 29800, totalEmg: 0 },
  ];

  const driverIds: number[] = [];
  let drvIdx = 1;
  for (const d of drivers) {
    const driverNumber = `DRV/1/${String(drvIdx++).padStart(4, "0")}`;
    const r = await db.execute(sql`
      INSERT INTO fleet_drivers (org_id, branch_id, driver_number, first_name, last_name, phone, license_number, license_type, license_valid_upto, blood_group, emt_certified, defensive_driving_trained, emergency_driving_trained, medical_fitness_valid_upto, city, state, pincode, can_drive_vehicle_types, total_trips, total_km_driven, total_emergency_trips, status)
      VALUES (1, 1, ${driverNumber}, ${d.first}, ${d.last}, ${d.phone}, ${d.lic}, ${d.licType}, ${d.licExp}, ${d.blood}, ${d.emt}, ${d.defensive}, ${d.emergency}, ${d.medExp}, ${d.city}, ${d.state}, ${d.pin}, ${JSON.stringify(d.canTypes)}, ${d.totalTrips}, ${d.totalKm}, ${d.totalEmg}, 'available')
      RETURNING id
    `);
    driverIds.push(getRowId(r.rows[0] as DbRow));
  }

  console.log("[Fleet Seed] Seeding crew members...");
  const crew = [
    { first: "Dr. Priya", last: "Sharma", type: "doctor", qual: "MBBS, MD Emergency Medicine", emtLevel: "advanced", certNum: "EMR/TS/2024/D001", certExp: "2027-12-31", phone: "9876543101" },
    { first: "Anand", last: "Murthy", type: "paramedic", qual: "B.Sc Paramedical Sciences", emtLevel: "paramedic", certNum: "EMR/TS/2024/P001", certExp: "2027-06-30", phone: "9876543102" },
    { first: "Lakshmi", last: "Devi", type: "paramedic", qual: "Diploma in Emergency Medical Technology", emtLevel: "intermediate", certNum: "EMR/TS/2024/P002", certExp: "2027-09-30", phone: "9876543103" },
    { first: "Sanjay", last: "Verma", type: "EMT", qual: "Certificate in Emergency Medical Technology", emtLevel: "basic", certNum: "EMR/TS/2024/E001", certExp: "2026-12-31", phone: "9876543104" },
    { first: "Kavitha", last: "Nair", type: "nurse", qual: "B.Sc Nursing, ACLS Certified", emtLevel: "intermediate", certNum: "EMR/TS/2024/N001", certExp: "2027-03-31", phone: "9876543105" },
    { first: "Ramesh", last: "Babu", type: "EMT", qual: "Diploma in Pre-Hospital Emergency Care", emtLevel: "basic", certNum: "EMR/TS/2024/E002", certExp: "2027-01-31", phone: "9876543106" },
    { first: "Deepa", last: "Krishnan", type: "nurse", qual: "GNM Nursing, BLS Certified", emtLevel: "basic", certNum: "EMR/TS/2024/N002", certExp: "2026-11-30", phone: "9876543107" },
    { first: "Manoj", last: "Tiwari", type: "driver_cum_emt", qual: "EMT-Basic + HMV License", emtLevel: "basic", certNum: "EMR/TS/2024/DE001", certExp: "2027-08-31", phone: "9876543108" },
  ];

  const crewIds: number[] = [];
  for (const c of crew) {
    const r = await db.execute(sql`
      INSERT INTO fleet_crew_members (org_id, branch_id, first_name, last_name, crew_type, qualification, emt_level, certification_number, certification_valid_upto, phone, status)
      VALUES (1, 1, ${c.first}, ${c.last}, ${c.type}, ${c.qual}, ${c.emtLevel}, ${c.certNum}, ${c.certExp}, ${c.phone}, 'available')
      RETURNING id
    `);
    crewIds.push(getRowId(r.rows[0] as DbRow));
  }

  console.log("[Fleet Seed] Seeding drug kit inventory for medical vehicles...");
  const drugKitItems = [
    { name: "Adrenaline (Epinephrine) 1mg/ml", generic: "Epinephrine", schedule: "H", qty: 10, min: 5, unit: "ampoules", batch: "ADR2024A01" },
    { name: "Atropine Sulphate 0.6mg/ml", generic: "Atropine", schedule: "H", qty: 10, min: 5, unit: "ampoules", batch: "ATR2024A01" },
    { name: "Amiodarone 150mg/3ml", generic: "Amiodarone", schedule: "H", qty: 5, min: 3, unit: "ampoules", batch: "AMI2024A01" },
    { name: "Normal Saline 500ml", generic: "Sodium Chloride 0.9%", schedule: "OTC", qty: 10, min: 5, unit: "bottles", batch: "NS2024B01" },
    { name: "Ringer Lactate 500ml", generic: "Compound Sodium Lactate", schedule: "OTC", qty: 6, min: 3, unit: "bottles", batch: "RL2024B01" },
    { name: "Dextrose 25% 100ml", generic: "Dextrose", schedule: "OTC", qty: 5, min: 3, unit: "bottles", batch: "DX2024B01" },
    { name: "Diazepam 5mg/ml", generic: "Diazepam", schedule: "H", qty: 5, min: 3, unit: "ampoules", batch: "DZP2024A01" },
    { name: "Midazolam 5mg/ml", generic: "Midazolam", schedule: "H", qty: 5, min: 3, unit: "ampoules", batch: "MDZ2024A01" },
    { name: "Ondansetron 4mg/2ml", generic: "Ondansetron", schedule: "H", qty: 10, min: 5, unit: "ampoules", batch: "OND2024A01" },
    { name: "Salbutamol Nebulization 2.5mg", generic: "Salbutamol", schedule: "H", qty: 10, min: 5, unit: "respules", batch: "SAL2024R01" },
    { name: "Activated Charcoal 50g", generic: "Activated Charcoal", schedule: "OTC", qty: 3, min: 2, unit: "sachets", batch: "AC2024S01" },
    { name: "Oxygen Cylinder (Type D)", generic: "Medical Oxygen", schedule: "OTC", qty: 2, min: 1, unit: "cylinders", batch: "O2-2024-D01" },
  ];

  const medicalVehicleIds = vehicleIds.slice(0, 6);
  for (const vId of medicalVehicleIds) {
    for (const drug of drugKitItems) {
      await db.execute(sql`
        INSERT INTO fleet_drug_kit_inventory (vehicle_id, drug_name, generic_name, schedule, quantity_current, quantity_minimum, unit, batch_number, expiry_date, last_restocked_date)
        VALUES (${vId}, ${drug.name}, ${drug.generic}, ${drug.schedule}, ${drug.qty}, ${drug.min}, ${drug.unit}, ${drug.batch}, '2026-12-31', CURRENT_DATE)
      `);
    }
  }

  console.log("[Fleet Seed] Seeding emergency calls...");
  const emergencyCalls = [
    { caller: "Ramanna", phone: "9988776601", src: "inbound_phone", patName: "Lakshmi Devi", patAge: 62, patGender: "female", addr: "Plot 42, Kukatpally Housing Board Colony, Hyderabad", landmark: "Near KPHB Metro Station", city: "Hyderabad", type: "cardiac", desc: "Chest pain with breathlessness for 30 minutes. Known diabetic and hypertensive.", condition: "conscious", breathing: "labored", bleeding: "none", severity: "P1_critical", destHosp: "Care Hospital, Banjara Hills", vehIdx: 0, drvIdx: 0, status: "completed", dispDelay: 2.1, targetMet: true },
    { caller: "Suresh Reddy", phone: "9988776602", src: "inbound_phone", patName: "Venkat Rao", patAge: 45, patGender: "male", addr: "Road No. 12, Banjara Hills, Hyderabad", landmark: "Near GVK One Mall", city: "Hyderabad", type: "RTA", desc: "Road traffic accident. Two-wheeler vs car collision. Patient thrown off bike.", condition: "semi_conscious", breathing: "yes", bleeding: "severe", severity: "P1_critical", destHosp: "NIMS Hospital, Punjagutta", vehIdx: 1, drvIdx: 1, status: "completed", dispDelay: 1.8, targetMet: true },
    { caller: "Fatima Begum", phone: "9988776603", src: "inbound_phone", patName: "Abdul Karim", patAge: 71, patGender: "male", addr: "Old City, Charminar Area, Hyderabad", landmark: "Near Mecca Masjid", city: "Hyderabad", type: "stroke", desc: "Sudden weakness on right side, slurred speech. Onset 45 minutes ago.", condition: "conscious", breathing: "yes", bleeding: "none", severity: "P1_critical", destHosp: "Apollo Hospital, Jubilee Hills", vehIdx: 0, drvIdx: 0, status: "completed", dispDelay: 2.5, targetMet: true },
    { caller: "Pradeep Kumar", phone: "9988776604", src: "108_transfer", patName: "Shyam Sundar", patAge: 38, patGender: "male", addr: "Uppal Industrial Area, Hyderabad", landmark: "Near Uppal Bus Depot", city: "Hyderabad", type: "burns", desc: "Chemical burn on both arms in factory. Alert and oriented.", condition: "conscious", breathing: "yes", bleeding: "none", severity: "P2_urgent", destHosp: "Osmania General Hospital", vehIdx: 2, drvIdx: 2, status: "completed", dispDelay: 3.5, targetMet: false },
    { caller: "Sarita Devi", phone: "9988776605", src: "inbound_phone", patName: "Sarita Devi", patAge: 28, patGender: "female", addr: "Flat 302, Sai Residency, Miyapur, Hyderabad", landmark: "Near Miyapur Metro", city: "Hyderabad", type: "obstetric", desc: "9 months pregnant, labour pains started. Contractions every 3 minutes.", condition: "conscious", breathing: "yes", bleeding: "mild", severity: "P2_urgent", destHosp: "Fernandez Hospital, Bogulkunta", vehIdx: 1, drvIdx: 1, status: "completed", dispDelay: 2.8, targetMet: true },
    { caller: "Control Room", phone: "9988776606", src: "control_room", patName: "Arjun Reddy", patAge: 22, patGender: "male", addr: "JNTU Campus Hostel, Kukatpally", landmark: "JNTU Main Gate", city: "Hyderabad", type: "poisoning", desc: "Suspected drug overdose. Roommate found unconscious. Multiple empty blister packs.", condition: "unconscious", breathing: "shallow", bleeding: "none", severity: "P1_critical", destHosp: "Gandhi Hospital", vehIdx: 0, drvIdx: 5, status: "completed", dispDelay: 1.5, targetMet: true },
    { caller: "Raju", phone: "9988776607", src: "inbound_phone", patName: "Elderly Male", patAge: 78, patGender: "male", addr: "AS Rao Nagar, Secunderabad", landmark: "Near Malkajgiri Bridge", city: "Secunderabad", type: "fall", desc: "Fall from stairs at home. Hip pain, unable to move right leg.", condition: "conscious", breathing: "yes", bleeding: "none", severity: "P2_urgent", destHosp: "Continental Hospital, Gachibowli", vehIdx: 3, drvIdx: 3, status: "completed", dispDelay: 4.2, targetMet: false },
    { caller: "Ambulance Crew", phone: "9988776608", src: "inter_facility", patName: "Baby Lakshmi", patAge: 0, patGender: "female", addr: "Niloufer Hospital, Red Hills", landmark: "Niloufer Hospital Main Entrance", city: "Hyderabad", type: "paediatric", desc: "Premature neonate requiring NICU transfer. 32 weeks, respiratory distress.", condition: "critical", breathing: "ventilator", bleeding: "none", severity: "P1_critical", destHosp: "Rainbow Children Hospital, Banjara Hills", vehIdx: 0, drvIdx: 0, status: "en_route_hospital", dispDelay: 1.2, targetMet: true },
    { caller: "Sita Ram", phone: "9988776609", src: "inbound_phone", patName: "Gopi Krishna", patAge: 55, patGender: "male", addr: "Begumpet Railway Station Area", landmark: "Platform 2", city: "Hyderabad", type: "diabetic", desc: "Collapsed on railway platform. Known diabetic. Blood sugar 45 mg/dl.", condition: "semi_conscious", breathing: "yes", bleeding: "none", severity: "P2_urgent", destHosp: "Yashoda Hospital, Somajiguda", vehIdx: 2, drvIdx: 2, status: "dispatched", dispDelay: 2.0, targetMet: true },
  ];

  const callIds: number[] = [];
  for (let i = 0; i < emergencyCalls.length; i++) {
    const c = emergencyCalls[i];
    const callNumber = `CALL/2026/1/${String(i + 1).padStart(6, "0")}`;
    const hoursAgo = (emergencyCalls.length - i) * 4 + Math.floor(Math.random() * 3);
    const callTime = new Date(Date.now() - hoursAgo * 3600 * 1000);

    const r = await db.execute(sql`
      INSERT INTO fleet_emergency_calls (org_id, branch_id, call_number, caller_name, caller_phone, call_source, call_received_at, patient_name, patient_age, patient_gender, pickup_address, pickup_landmark, pickup_city, emergency_type, emergency_description, patient_condition, breathing, bleeding, severity, destination_hospital_name, dispatched_vehicle_id, dispatched_driver_id, dispatched_at, dispatch_delay_mins, dispatch_target_met, status)
      VALUES (1, 1, ${callNumber}, ${c.caller}, ${c.phone}, ${c.src}, ${callTime.toISOString()}, ${c.patName}, ${c.patAge}, ${c.patGender}, ${c.addr}, ${c.landmark}, ${c.city}, ${c.type}, ${c.desc}, ${c.condition}, ${c.breathing}, ${c.bleeding}, ${c.severity}, ${c.destHosp}, ${vehicleIds[c.vehIdx]}, ${driverIds[c.drvIdx]}, ${new Date(callTime.getTime() + c.dispDelay * 60000).toISOString()}, ${c.dispDelay}, ${c.targetMet}, ${c.status})
      RETURNING id
    `);
    callIds.push(getRowId(r.rows[0] as DbRow));
  }

  console.log("[Fleet Seed] Seeding call status timelines...");
  const timelineStatuses = ["call_received", "dispatched", "en_route_scene", "at_scene", "en_route_hospital", "at_hospital", "completed"];
  for (let i = 0; i < callIds.length; i++) {
    const c = emergencyCalls[i];
    const maxStatus = c.status === "completed" ? timelineStatuses.length : c.status === "en_route_hospital" ? 5 : c.status === "dispatched" ? 2 : 1;
    for (let s = 0; s < maxStatus; s++) {
      await db.execute(sql`
        INSERT INTO fleet_call_status_timeline (call_id, status, source, notes)
        VALUES (${callIds[i]}, ${timelineStatuses[s]}, 'control_room', ${`Status: ${timelineStatuses[s].replace(/_/g, " ")}`})
      `);
    }
  }

  console.log("[Fleet Seed] Seeding pre-hospital vitals...");
  const criticalCallIndices = [0, 1, 2, 5, 7];
  for (const idx of criticalCallIndices) {
    if (idx >= callIds.length) continue;
    await db.execute(sql`
      INSERT INTO fleet_pre_hospital_vitals (call_id, sequence_number, pulse_rate, bp_systolic, bp_diastolic, spo2, respiratory_rate, temperature, gcs_eye, gcs_verbal, gcs_motor, gcs_total, blood_glucose, pain_score, notes)
      VALUES (${callIds[idx]}, 1, ${72 + Math.floor(Math.random() * 40)}, ${90 + Math.floor(Math.random() * 60)}, ${60 + Math.floor(Math.random() * 30)}, ${88 + Math.floor(Math.random() * 10)}, ${14 + Math.floor(Math.random() * 10)}, ${36.5 + Math.random()}, ${idx === 5 ? 1 : 4}, ${idx === 5 ? 1 : 5}, ${idx === 5 ? 2 : 6}, ${idx === 5 ? 4 : 15}, ${idx === 8 ? 45 : 80 + Math.floor(Math.random() * 60)}, ${idx < 2 ? 8 : 5}, 'Initial assessment on arrival')
    `);
    if (emergencyCalls[idx].status === "completed") {
      await db.execute(sql`
        INSERT INTO fleet_pre_hospital_vitals (call_id, sequence_number, pulse_rate, bp_systolic, bp_diastolic, spo2, respiratory_rate, temperature, gcs_eye, gcs_verbal, gcs_motor, gcs_total, blood_glucose, pain_score, notes)
        VALUES (${callIds[idx]}, 2, ${68 + Math.floor(Math.random() * 20)}, ${110 + Math.floor(Math.random() * 20)}, ${70 + Math.floor(Math.random() * 15)}, ${94 + Math.floor(Math.random() * 5)}, ${14 + Math.floor(Math.random() * 6)}, ${36.8 + Math.random() * 0.5}, 4, 5, 6, 15, ${90 + Math.floor(Math.random() * 40)}, ${3 + Math.floor(Math.random() * 3)}, 'Post-intervention reassessment')
      `);
    }
  }

  console.log("[Fleet Seed] Seeding pre-hospital interventions...");
  const interventions = [
    { callIdx: 0, type: "CPR", desc: "Chest compressions initiated. 2 cycles before ROSC.", outcome: "successful" },
    { callIdx: 0, type: "IV_access", desc: "18G IV cannula established in left antecubital fossa. NS 500ml started.", outcome: "successful" },
    { callIdx: 0, type: "medication", desc: "Aspirin 325mg crushed and given sublingually. NTG 0.4mg SL x1.", outcome: "successful" },
    { callIdx: 1, type: "cervical_collar", desc: "Cervical collar applied. Full spinal immobilization on scoop stretcher.", outcome: "successful" },
    { callIdx: 1, type: "IV_access", desc: "16G IV access established. RL 1000ml wide open.", outcome: "successful" },
    { callIdx: 1, type: "wound_management", desc: "Pressure dressing applied to left thigh laceration. Tourniquet standby.", outcome: "successful" },
    { callIdx: 2, type: "oxygen", desc: "High-flow O2 at 10L/min via non-rebreather mask.", outcome: "successful" },
    { callIdx: 5, type: "airway_management", desc: "OPA inserted. Bag-valve-mask ventilation started.", outcome: "successful" },
    { callIdx: 5, type: "IV_access", desc: "Two 18G IV lines established. NS running both lines.", outcome: "successful" },
    { callIdx: 7, type: "oxygen", desc: "Neonatal CPAP initiated at 5cm H2O, FiO2 40%.", outcome: "ongoing" },
  ];

  for (const inv of interventions) {
    if (inv.callIdx >= callIds.length) continue;
    await db.execute(sql`
      INSERT INTO fleet_pre_hospital_interventions (call_id, intervention_type, details, response)
      VALUES (${callIds[inv.callIdx]}, ${inv.type}, ${inv.desc}, ${inv.outcome})
    `);
  }

  console.log("[Fleet Seed] Seeding transfer requests...");
  const transfers = [
    { patName: "Ravi Shankar", patAge: 58, patGender: "male", diagnosis: "Acute MI - requires emergency CABG", reason: "higher_level_care", from: "Care Hospital, Banjara Hills", fromDept: "Cardiology ICU", to: "NIMS Hospital, Punjagutta", toDept: "CTVS", refDoc: "Dr. Anand Reddy", recDoc: "Dr. Suresh Babu", vehType: "ALS_ambulance", status: "completed" },
    { patName: "Padma Lakshmi", patAge: 34, patGender: "female", diagnosis: "High-risk pregnancy - placenta previa with bleeding", reason: "specialist_care", from: "Government Maternity Hospital", fromDept: "Obstetrics", to: "Fernandez Hospital, Bogulkunta", toDept: "High Risk Obstetrics", refDoc: "Dr. Meena Kumari", recDoc: "Dr. Shalini Gupta", vehType: "ALS_ambulance", status: "completed" },
    { patName: "Gopal Krishna", patAge: 6, patGender: "male", diagnosis: "Severe dengue with thrombocytopenia (platelets 15,000)", reason: "higher_level_care", from: "Local Clinic, Mehdipatnam", fromDept: "Paediatrics", to: "Rainbow Children Hospital", toDept: "PICU", refDoc: "Dr. Arun Kumar", recDoc: "Dr. Preethi Nair", vehType: "BLS_ambulance", status: "in_transit" },
    { patName: "Nagamma", patAge: 72, patGender: "female", diagnosis: "Fracture neck of femur - requires surgery", reason: "surgical_facility", from: "Area Hospital, Nalgonda", fromDept: "Orthopaedics", to: "Continental Hospital, Gachibowli", toDept: "Orthopaedics", refDoc: "Dr. Ramesh", recDoc: "Dr. Vikram Singh", vehType: "BLS_ambulance", status: "crew_assigned" },
  ];

  const transferIds: number[] = [];
  for (let i = 0; i < transfers.length; i++) {
    const t = transfers[i];
    const transferNumber = `TRF/2026/1/${String(i + 1).padStart(4, "0")}`;
    const r = await db.execute(sql`
      INSERT INTO fleet_transfer_requests (org_id, branch_id, transfer_number, patient_name, patient_age, patient_gender, diagnosis, reason_for_transfer, referring_hospital_name, receiving_hospital_name, referring_doctor_name, receiving_doctor_name, vehicle_id, driver_id, transfer_checklist_completed, transfer_completed, status)
      VALUES (1, 1, ${transferNumber}, ${t.patName}, ${t.patAge}, ${t.patGender}, ${t.diagnosis}, ${t.reason}, ${t.from}, ${t.to}, ${t.refDoc}, ${t.recDoc}, ${vehicleIds[i % 4]}, ${driverIds[i % driverIds.length]}, ${t.status === "completed" || t.status === "in_transit"}, ${t.status === "completed"}, ${t.status})
      RETURNING id
    `);
    transferIds.push(getRowId(r.rows[0] as DbRow));
  }

  console.log("[Fleet Seed] Seeding transfer checklist items...");
  const checklistCategories = [
    { cat: "documentation", items: ["Patient consent form signed", "Referral letter from referring doctor", "Medical summary/discharge summary", "Investigation reports and imaging"] },
    { cat: "clinical", items: ["Vital signs stable for transfer", "IV access secured", "Medications administered as needed", "Oxygen supply adequate"] },
    { cat: "equipment", items: ["Monitor attached and functioning", "Suction unit available", "Emergency drugs kit available", "Communication device charged"] },
  ];

  for (const tId of transferIds) {
    for (const cat of checklistCategories) {
      for (const item of cat.items) {
        const completed = transfers[transferIds.indexOf(tId)]?.status === "completed" || transfers[transferIds.indexOf(tId)]?.status === "in_transit";
        await db.execute(sql`
          INSERT INTO fleet_transfer_checklist_items (transfer_id, item_category, item_name, is_mandatory, status, done_at)
          VALUES (${tId}, ${cat.cat}, ${item}, true, ${completed ? "done" : "pending"}, ${completed ? new Date().toISOString() : null})
        `);
      }
    }
  }

  console.log("[Fleet Seed] Seeding transport bookings...");
  const transportBookings = [
    { pickup: "Flat 201, Green Valley Apartments, Madhapur, Hyderabad", dest: "Care Hospital Dialysis Unit, Banjara Hills", tripDate: "2026-04-10", time: "06:00", condition: "wheelchair", tripType: "round_trip", billing: "IPD", recurring: true, recurrence: "specific_days", recurEnd: "2026-06-30", notes: "Regular dialysis patient. Thrice weekly.", distKm: 12, status: "completed" },
    { pickup: "H.No 8-2-120, Ameerpet, Hyderabad", dest: "MNJ Cancer Hospital, Red Hills", tripDate: "2026-04-11", time: "09:00", condition: "ambulatory", tripType: "round_trip", billing: "OPD", recurring: true, recurrence: "weekly", recurEnd: "2026-07-31", notes: "Chemotherapy cycle 4/6.", distKm: 8, status: "booked" },
    { pickup: "NIMS Hospital, Punjagutta", dest: "Patient residence, Dilsukhnagar", tripDate: "2026-04-09", time: "14:00", condition: "stretcher", tripType: "one_way", billing: "IPD", recurring: false, recurrence: null, recurEnd: null, notes: "Post-surgery discharge. Spine surgery - must remain supine.", distKm: 15, status: "completed" },
    { pickup: "Plot 55, Jubilee Hills, Hyderabad", dest: "Apollo Hospital, Jubilee Hills", tripDate: "2026-04-11", time: "10:30", condition: "ambulatory", tripType: "one_way", billing: "walkin", recurring: false, recurrence: null, recurEnd: null, notes: "Follow-up appointment. Elderly patient with mobility issues.", distKm: 3, status: "confirmed" },
    { pickup: "Flat 102, Lake View Towers, Hitec City", dest: "Yashoda Hospital, Somajiguda", tripDate: "2026-04-12", time: "07:30", condition: "ambulatory", tripType: "round_trip", billing: "corporate", recurring: false, recurrence: null, recurEnd: null, notes: "Corporate health checkup.", distKm: 10, status: "booked" },
    { pickup: "H.No 3-4-567, Kachiguda, Hyderabad", dest: "Gandhi Hospital Nephrology", tripDate: "2026-04-12", time: "05:30", condition: "wheelchair", tripType: "round_trip", billing: "TPA", recurring: true, recurrence: "specific_days", recurEnd: "2026-09-30", notes: "Dialysis patient under Star Health Insurance.", distKm: 7, status: "booked" },
  ];

  for (let i = 0; i < transportBookings.length; i++) {
    const b = transportBookings[i];
    const bookingNumber = `PTA/2026/1/${String(i + 1).padStart(4, "0")}`;
    await db.execute(sql`
      INSERT INTO fleet_transport_bookings (org_id, branch_id, booking_number, booking_type, pickup_address, destination_address, trip_date, pickup_time, trip_type, patient_condition, billing_type, is_recurring, recurrence_pattern, recurrence_end_date, notes, estimated_distance_km, vehicle_id, driver_id, status)
      VALUES (1, 1, ${bookingNumber}, ${b.recurring ? "recurring" : "single"}, ${b.pickup}, ${b.dest}, ${b.tripDate}, ${b.time}, ${b.tripType}, ${b.condition}, ${b.billing}, ${b.recurring}, ${b.recurrence}, ${b.recurEnd}, ${b.notes}, ${b.distKm}, ${b.status === "completed" ? vehicleIds[4] : null}, ${b.status === "completed" ? driverIds[4] : null}, ${b.status})
    `);
  }

  console.log("[Fleet Seed] Seeding admin bookings...");
  const adminBookings = [
    { dept: "Administration", purpose: "administrative_errand", desc: "Hospital director meeting at Directorate of Medical Education", tripDate: "2026-04-10", depTime: "09:00", retTime: "13:00", passengers: 2, status: "completed", vehIdx: 7, drvIdx: 4 },
    { dept: "Procurement", purpose: "supply_pickup", desc: "Urgent medical supply pickup from pharma distributor in Balanagar", tripDate: "2026-04-11", depTime: "10:00", retTime: "14:00", passengers: 1, status: "approved", vehIdx: null, drvIdx: null },
    { dept: "Human Resources", purpose: "inter_branch_shuttle", desc: "Staff transfer documents delivery to branch office in Secunderabad", tripDate: "2026-04-12", depTime: "11:00", retTime: "15:00", passengers: 3, status: "pending_approval", vehIdx: null, drvIdx: null },
    { dept: "Biomedical Engineering", purpose: "equipment_transport", desc: "Portable X-ray machine servicing at vendor facility in Nacharam", tripDate: "2026-04-11", depTime: "08:00", retTime: "17:00", passengers: 2, status: "driver_assigned", vehIdx: 10, drvIdx: 9 },
  ];

  for (let i = 0; i < adminBookings.length; i++) {
    const a = adminBookings[i];
    const bookingNumber = `AVB/2026/1/${String(i + 1).padStart(4, "0")}`;
    await db.execute(sql`
      INSERT INTO fleet_admin_bookings (org_id, branch_id, booking_number, requester_department, purpose_type, purpose_description, trip_date, departure_time, estimated_return_time, passenger_count, requires_approval, vehicle_id, driver_id, status)
      VALUES (1, 1, ${bookingNumber}, ${a.dept}, ${a.purpose}, ${a.desc}, ${a.tripDate}, ${a.depTime}, ${a.retTime}, ${a.passengers}, true, ${a.vehIdx !== null ? vehicleIds[a.vehIdx] : null}, ${a.drvIdx !== null ? driverIds[a.drvIdx] : null}, ${a.status})
    `);
  }

  console.log("[Fleet Seed] Seeding staff transport routes...");
  const staffRoutes = [
    { name: "Morning Pickup - Secunderabad Route", code: "RT-MOR-001", shift: "morning", depTime: "06:30", stops: [{ name: "Secunderabad Railway Station", time: "06:30", staff: 8 }, { name: "Malkajgiri X Roads", time: "06:45", staff: 5 }, { name: "ECIL X Roads", time: "07:00", staff: 6 }, { name: "Tarnaka", time: "07:15", staff: 4 }, { name: "Hospital Main Gate", time: "07:30", staff: 0 }], distKm: 22, durMins: 60, vehIdx: 9, drvIdx: 6 },
    { name: "Morning Pickup - Dilsukhnagar Route", code: "RT-MOR-002", shift: "morning", depTime: "06:15", stops: [{ name: "Dilsukhnagar Bus Stand", time: "06:15", staff: 10 }, { name: "Malakpet", time: "06:30", staff: 4 }, { name: "Chaderghat", time: "06:45", staff: 3 }, { name: "Hospital Main Gate", time: "07:00", staff: 0 }], distKm: 16, durMins: 45, vehIdx: 9, drvIdx: 6 },
    { name: "Evening Drop - Combined Route", code: "RT-EVE-001", shift: "evening", depTime: "19:00", stops: [{ name: "Hospital Main Gate", time: "19:00", staff: 0 }, { name: "Tarnaka", time: "19:15", staff: 5 }, { name: "ECIL X Roads", time: "19:30", staff: 6 }, { name: "Dilsukhnagar", time: "19:50", staff: 8 }, { name: "Secunderabad Station", time: "20:15", staff: 4 }], distKm: 28, durMins: 75, vehIdx: 9, drvIdx: 6 },
  ];

  for (const route of staffRoutes) {
    await db.execute(sql`
      INSERT INTO fleet_staff_transport_routes (org_id, branch_id, route_name, route_code, shift_type, departure_time, stops, total_distance_km, estimated_duration_mins, vehicle_id, driver_id)
      VALUES (1, 1, ${route.name}, ${route.code}, ${route.shift}, ${route.depTime}, ${JSON.stringify(route.stops)}, ${route.distKm}, ${route.durMins}, ${vehicleIds[route.vehIdx]}, ${driverIds[route.drvIdx]})
    `);
  }

  console.log("[Fleet Seed] Seeding fuel logs...");
  const fuelLogs = [
    { vehIdx: 0, drvIdx: 0, fuel: "diesel", litres: 45, rate: 89.50, odo: 34520, station: "HP Petrol Pump, Banjara Hills", city: "Hyderabad", payment: "fuel_card", bill: "HP/2026/04/001", kmSince: 380, mileage: 8.44, expMileage: 8.5, anomalous: false, anomalyType: null },
    { vehIdx: 1, drvIdx: 1, fuel: "diesel", litres: 50, rate: 89.50, odo: 52180, station: "Indian Oil, Jubilee Hills", city: "Hyderabad", payment: "fuel_card", bill: "IO/2026/04/002", kmSince: 410, mileage: 8.20, expMileage: 8.5, anomalous: false, anomalyType: null },
    { vehIdx: 2, drvIdx: 2, fuel: "diesel", litres: 40, rate: 89.75, odo: 28760, station: "Bharat Petroleum, Kukatpally", city: "Hyderabad", payment: "cash", bill: "BP/2026/04/003", kmSince: 320, mileage: 8.00, expMileage: 9.0, anomalous: false, anomalyType: null },
    { vehIdx: 3, drvIdx: 3, fuel: "diesel", litres: 42, rate: 89.50, odo: 67430, station: "HP Petrol Pump, Secunderabad", city: "Secunderabad", payment: "fuel_card", bill: "HP/2026/04/004", kmSince: 290, mileage: 6.90, expMileage: 9.0, anomalous: true, anomalyType: "unusually_high_consumption" },
    { vehIdx: 4, drvIdx: 4, fuel: "petrol", litres: 30, rate: 103.25, odo: 41250, station: "Indian Oil, Madhapur", city: "Hyderabad", payment: "cash", bill: "IO/2026/04/005", kmSince: 360, mileage: 12.00, expMileage: 12.5, anomalous: false, anomalyType: null },
    { vehIdx: 7, drvIdx: 4, fuel: "diesel", litres: 55, rate: 89.50, odo: 15420, station: "HP Petrol Pump, Banjara Hills", city: "Hyderabad", payment: "fuel_card", bill: "HP/2026/04/006", kmSince: 520, mileage: 9.45, expMileage: 10.0, anomalous: false, anomalyType: null },
    { vehIdx: 8, drvIdx: 7, fuel: "petrol", litres: 35, rate: 103.25, odo: 32100, station: "Bharat Petroleum, Ameerpet", city: "Hyderabad", payment: "cash", bill: "BP/2026/04/007", kmSince: 400, mileage: 11.43, expMileage: 13.0, anomalous: false, anomalyType: null },
    { vehIdx: 9, drvIdx: 6, fuel: "diesel", litres: 80, rate: 89.50, odo: 78500, station: "Indian Oil, Secunderabad", city: "Secunderabad", payment: "fuel_card", bill: "IO/2026/04/008", kmSince: 480, mileage: 6.00, expMileage: 5.5, anomalous: false, anomalyType: null },
    { vehIdx: 10, drvIdx: 9, fuel: "diesel", litres: 38, rate: 89.75, odo: 45670, station: "HP Petrol Pump, LB Nagar", city: "Hyderabad", payment: "cash", bill: "HP/2026/04/009", kmSince: 340, mileage: 8.95, expMileage: 9.5, anomalous: false, anomalyType: null },
    { vehIdx: 0, drvIdx: 0, fuel: "diesel", litres: 48, rate: 89.50, odo: 34140, station: "Bharat Petroleum, Kukatpally", city: "Hyderabad", payment: "fuel_card", bill: "BP/2026/03/010", kmSince: 400, mileage: 8.33, expMileage: 8.5, anomalous: false, anomalyType: null },
    { vehIdx: 1, drvIdx: 5, fuel: "diesel", litres: 52, rate: 89.50, odo: 51770, station: "Indian Oil, Gachibowli", city: "Hyderabad", payment: "fuel_card", bill: "IO/2026/03/011", kmSince: 430, mileage: 8.27, expMileage: 8.5, anomalous: false, anomalyType: null },
    { vehIdx: 6, drvIdx: 3, fuel: "diesel", litres: 35, rate: 89.75, odo: 22180, station: "HP Petrol Pump, Old City", city: "Hyderabad", payment: "cash", bill: "HP/2026/04/012", kmSince: 300, mileage: 8.57, expMileage: 8.0, anomalous: false, anomalyType: null },
    { vehIdx: 2, drvIdx: 2, fuel: "diesel", litres: 40, rate: 89.50, odo: 28440, station: "Indian Oil, Kukatpally", city: "Hyderabad", payment: "fuel_card", bill: "IO/2026/03/013", kmSince: 350, mileage: 8.75, expMileage: 9.0, anomalous: false, anomalyType: null },
    { vehIdx: 11, drvIdx: 7, fuel: "CNG", litres: 8, rate: 75.00, odo: 12340, station: "Adani CNG Station, Hitec City", city: "Hyderabad", payment: "cash", bill: "CNG/2026/04/001", kmSince: 180, mileage: 22.50, expMileage: 25.0, anomalous: false, anomalyType: null },
    { vehIdx: 3, drvIdx: 3, fuel: "diesel", litres: 10, rate: 89.50, odo: 67430, station: "HP Petrol Pump, Secunderabad", city: "Secunderabad", payment: "cash", bill: "HP/2026/04/015", kmSince: 0, mileage: 0, expMileage: 9.0, anomalous: true, anomalyType: "fill_without_trip" },
  ];

  for (const f of fuelLogs) {
    const dayOffset = Math.floor(Math.random() * 15);
    const logDate = new Date(Date.now() - dayOffset * 86400000).toISOString().split("T")[0];
    await db.execute(sql`
      INSERT INTO fleet_fuel_logs (org_id, branch_id, vehicle_id, driver_id, fuel_type, quantity_litres, rate_per_litre, amount, odometer_at_fill, km_since_last_fill, mileage_kmpl, expected_mileage_kmpl, mileage_variance_percent, fill_station_name, fill_station_city, payment_mode, bill_number, is_anomalous, anomaly_type, log_date)
      VALUES (1, 1, ${vehicleIds[f.vehIdx]}, ${driverIds[f.drvIdx]}, ${f.fuel}, ${f.litres}, ${f.rate}, ${Math.round(f.litres * f.rate * 100) / 100}, ${f.odo}, ${f.kmSince}, ${f.mileage || null}, ${f.expMileage}, ${f.expMileage > 0 ? Math.round(((f.mileage - f.expMileage) / f.expMileage) * 10000) / 100 : null}, ${f.station}, ${f.city}, ${f.payment}, ${f.bill}, ${f.anomalous}, ${f.anomalyType}, ${logDate})
    `);
  }

  console.log("[Fleet Seed] Seeding maintenance records...");
  const maintenanceRecords = [
    { vehIdx: 0, type: "preventive", schedDate: "2026-03-15", actualDate: "2026-03-15", vendor: "Authorized Force Service Center", vendAddr: "Industrial Area, Jeedimetla, Hyderabad", desc: "Regular 10,000 km service. Oil change, filter replacement, brake inspection, tyre rotation.", parts: [{ name: "Engine Oil 5W30", qty: 8, cost: 4800 }, { name: "Oil Filter", qty: 1, cost: 450 }, { name: "Air Filter", qty: 1, cost: 680 }, { name: "Fuel Filter", qty: 1, cost: 520 }], labour: 3500, total: 9950, invoice: "FSC/2026/03/001", odoAtService: 30000, nextKm: 35000, nextDate: "2026-06-15" },
    { vehIdx: 3, type: "corrective", schedDate: null, actualDate: "2026-04-02", vendor: "Sharma Auto Works", vendAddr: "Musheerabad, Hyderabad", desc: "AC compressor failure. Replaced compressor and recharged gas. Alternator belt replaced.", parts: [{ name: "AC Compressor", qty: 1, cost: 12000 }, { name: "Refrigerant R134a", qty: 2, cost: 1200 }, { name: "Alternator Belt", qty: 1, cost: 850 }], labour: 5000, total: 19050, invoice: "SAW/2026/04/001", odoAtService: 65000, nextKm: 70000, nextDate: "2026-07-02" },
    { vehIdx: 9, type: "preventive", schedDate: "2026-03-20", actualDate: "2026-03-22", vendor: "Ashok Leyland Authorized Workshop", vendAddr: "Balanagar, Hyderabad", desc: "50,000 km major service. Engine tune-up, brake overhaul, suspension check, all fluids changed.", parts: [{ name: "Engine Oil 15W40", qty: 12, cost: 6000 }, { name: "Brake Pads Set", qty: 4, cost: 8000 }, { name: "Clutch Plate", qty: 1, cost: 4500 }, { name: "All Filters Set", qty: 1, cost: 2200 }], labour: 8000, total: 28700, invoice: "ALW/2026/03/001", odoAtService: 75000, nextKm: 80000, nextDate: "2026-06-22" },
    { vehIdx: 7, type: "preventive", schedDate: "2026-04-01", actualDate: "2026-04-01", vendor: "Toyota Authorized Service", vendAddr: "Jubilee Hills, Hyderabad", desc: "Regular 15,000 km service with tyre alignment and balancing.", parts: [{ name: "Engine Oil Synthetic", qty: 6, cost: 5400 }, { name: "Oil Filter", qty: 1, cost: 650 }, { name: "Cabin Air Filter", qty: 1, cost: 480 }], labour: 4000, total: 10530, invoice: "TAS/2026/04/001", odoAtService: 15000, nextKm: 20000, nextDate: "2026-07-01" },
    { vehIdx: 1, type: "corrective", schedDate: null, actualDate: "2026-04-05", vendor: "City Auto Electricals", vendAddr: "Abids, Hyderabad", desc: "Siren and emergency lights malfunction. Replaced siren unit and LED bar.", parts: [{ name: "Electronic Siren Unit", qty: 1, cost: 8500 }, { name: "LED Light Bar", qty: 1, cost: 12000 }, { name: "Wiring Harness", qty: 1, cost: 1500 }], labour: 3000, total: 25000, invoice: "CAE/2026/04/001", odoAtService: 51000, nextKm: 55000, nextDate: "2026-07-05" },
  ];

  for (const m of maintenanceRecords) {
    const downFrom = m.actualDate;
    const daysDown = m.type === "corrective" ? 3 : 1;
    const availFrom = new Date(new Date(m.actualDate).getTime() + daysDown * 86400000).toISOString().split("T")[0];
    await db.execute(sql`
      INSERT INTO fleet_maintenance_records (org_id, branch_id, vehicle_id, record_type, scheduled_date, actual_date, vendor_garage_name, vendor_address, work_description, parts_replaced, labour_cost, total_cost, invoice_number, odometer_at_service, next_service_km, next_service_date, vehicle_down_from, vehicle_available_from, downtime_days)
      VALUES (1, 1, ${vehicleIds[m.vehIdx]}, ${m.type}, ${m.schedDate}, ${m.actualDate}, ${m.vendor}, ${m.vendAddr}, ${m.desc}, ${JSON.stringify(m.parts)}, ${m.labour}, ${m.total}, ${m.invoice}, ${m.odoAtService}, ${m.nextKm}, ${m.nextDate}, ${downFrom}, ${availFrom}, ${daysDown})
    `);
  }

  console.log("[Fleet Seed] Seeding breakdown reports...");
  const breakdowns = [
    { vehIdx: 3, loc: "Uppal X Roads, Hyderabad", type: "engine", desc: "Engine overheating on way to emergency call. Radiator coolant leak detected. Had to request relief vehicle.", status: "resolved", resolution: "Radiator hose replaced", relief: true, reliefVehIdx: 2 },
    { vehIdx: 10, loc: "ORR near Shamshabad", type: "tyre", desc: "Rear left tyre burst while carrying supplies. Vehicle pulled to service road safely.", status: "reported", resolution: null, relief: false, reliefVehIdx: null },
  ];

  for (const b of breakdowns) {
    await db.execute(sql`
      INSERT INTO fleet_breakdown_reports (org_id, vehicle_id, breakdown_date, breakdown_time, breakdown_location, breakdown_type, description, status, resolution, resolved_at, relief_vehicle_dispatched, relief_vehicle_id)
      VALUES (1, ${vehicleIds[b.vehIdx]}, ${new Date().toISOString().split("T")[0]}, '14:30', ${b.loc}, ${b.type}, ${b.desc}, ${b.status}, ${b.resolution}, ${b.status === "resolved" ? new Date().toISOString() : null}, ${b.relief}, ${b.reliefVehIdx !== null ? vehicleIds[b.reliefVehIdx] : null})
    `);
  }

  console.log("[Fleet Seed] Seeding rate master...");
  const rates = [
    { service: "emergency_als", vehType: "ALS_ambulance", category: "general", model: "base_plus_per_km", base: 2500, perKm: 25, minKm: 5, freeKm: 0, afterHrs: 25, gst: true, gstRate: 18 },
    { service: "emergency_bls", vehType: "BLS_ambulance", category: "general", model: "base_plus_per_km", base: 1500, perKm: 20, minKm: 5, freeKm: 0, afterHrs: 25, gst: true, gstRate: 18 },
    { service: "patient_transport_oneway", vehType: null, category: "general", model: "base_plus_per_km", base: 500, perKm: 15, minKm: 3, freeKm: 2, afterHrs: 0, gst: true, gstRate: 18 },
    { service: "patient_transport_roundtrip", vehType: null, category: "general", model: "base_plus_per_km", base: 800, perKm: 12, minKm: 5, freeKm: 2, afterHrs: 0, gst: true, gstRate: 18 },
    { service: "mortuary_local", vehType: "dead_body_van", category: "general", model: "flat_rate", base: 3000, perKm: null, minKm: null, freeKm: 20, afterHrs: 0, gst: false, gstRate: 0 },
    { service: "mortuary_outstation", vehType: "dead_body_van", category: "general", model: "base_plus_per_km", base: 5000, perKm: 18, minKm: 20, freeKm: 0, afterHrs: 0, gst: false, gstRate: 0 },
    { service: "inter_hospital_transfer", vehType: null, category: "general", model: "base_plus_per_km", base: 2000, perKm: 22, minKm: 5, freeKm: 0, afterHrs: 20, gst: true, gstRate: 18 },
    { service: "patient_transport_oneway", vehType: null, category: "bpl", model: "flat_rate", base: 0, perKm: null, minKm: null, freeKm: null, afterHrs: 0, gst: false, gstRate: 0 },
    { service: "emergency_bls", vehType: "BLS_ambulance", category: "bpl", model: "flat_rate", base: 0, perKm: null, minKm: null, freeKm: null, afterHrs: 0, gst: false, gstRate: 0 },
  ];

  for (const r of rates) {
    await db.execute(sql`
      INSERT INTO fleet_rate_master (org_id, branch_id, service_type, vehicle_type, patient_category, billing_model, base_charge, per_km_rate, minimum_km, free_km, after_hours_surcharge_percent, is_gst_applicable, gst_rate)
      VALUES (1, 1, ${r.service}, ${r.vehType}, ${r.category}, ${r.model}, ${r.base}, ${r.perKm}, ${r.minKm}, ${r.freeKm}, ${r.afterHrs}, ${r.gst}, ${r.gstRate})
    `);
  }

  console.log("[Fleet Seed] Seeding invoices...");
  const invoices = [
    { type: "patient", desc: "ALS Ambulance - Emergency cardiac transport to Care Hospital", distKm: 14, base: 2500, kmCharge: 350, surcharge: 0, gst: 513, total: 3363, status: "paid", callIdx: 0 },
    { type: "patient", desc: "ALS Ambulance - RTA emergency transport to NIMS Hospital", distKm: 8, base: 2500, kmCharge: 200, surcharge: 0, gst: 486, total: 3186, status: "paid", callIdx: 1 },
    { type: "patient", desc: "BLS Ambulance - Burns patient transport to Osmania Hospital", distKm: 12, base: 1500, kmCharge: 240, surcharge: 0, gst: 313, total: 2053, status: "pending", callIdx: 3 },
    { type: "patient", desc: "Patient transport - Dialysis round trip, Green Valley to Care Hospital", distKm: 24, base: 800, kmCharge: 264, surcharge: 0, gst: 192, total: 1256, status: "paid", callIdx: null },
    { type: "corporate", desc: "Director vehicle - Meeting at DME office", distKm: 18, base: 1000, kmCharge: 180, surcharge: 0, gst: 212, total: 1392, status: "posted", callIdx: null },
  ];

  for (let i = 0; i < invoices.length; i++) {
    const inv = invoices[i];
    const invoiceNumber = `FINV/2026/1/${String(i + 1).padStart(6, "0")}`;
    await db.execute(sql`
      INSERT INTO fleet_invoices (org_id, branch_id, invoice_number, invoice_type, call_id, service_description, distance_km, base_charge, km_charges, surcharges, gst_amount, total_amount, payment_status)
      VALUES (1, 1, ${invoiceNumber}, ${inv.type}, ${inv.callIdx !== null ? callIds[inv.callIdx] : null}, ${inv.desc}, ${inv.distKm}, ${inv.base}, ${inv.kmCharge}, ${inv.surcharge}, ${inv.gst}, ${inv.total}, ${inv.status})
    `);
  }

  const vehCount = await db.execute(sql`SELECT count(*) as c FROM fleet_vehicles`);
  const drvCount = await db.execute(sql`SELECT count(*) as c FROM fleet_drivers`);
  const callCount = await db.execute(sql`SELECT count(*) as c FROM fleet_emergency_calls`);
  const fuelCount = await db.execute(sql`SELECT count(*) as c FROM fleet_fuel_logs`);
  const invCount = await db.execute(sql`SELECT count(*) as c FROM fleet_invoices`);
  console.log(`[Fleet Seed] Seed complete! vehicles: ${(vehCount.rows[0] as DbRow).c}, drivers: ${(drvCount.rows[0] as DbRow).c}, calls: ${(callCount.rows[0] as DbRow).c}, fuel_logs: ${(fuelCount.rows[0] as DbRow).c}, invoices: ${(invCount.rows[0] as DbRow).c}`);
}
