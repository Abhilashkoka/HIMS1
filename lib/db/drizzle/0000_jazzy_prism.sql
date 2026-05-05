DO $$ BEGIN
  CREATE TYPE "public"."rbac_action_category" AS ENUM('read', 'write', 'delete', 'approve', 'export', 'admin', 'financial');
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  CREATE TYPE "public"."rbac_audit_result" AS ENUM('allowed', 'denied');
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "patients" (
	"id" serial PRIMARY KEY NOT NULL,
	"mrn" varchar(20) NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100) NOT NULL,
	"date_of_birth" timestamp with time zone NOT NULL,
	"gender" varchar(10) NOT NULL,
	"phone" varchar(20) NOT NULL,
	"email" varchar(255),
	"address" text,
	"blood_group" varchar(5),
	"emergency_contact" varchar(100),
	"emergency_phone" varchar(20),
	"allergies" text,
	"medical_history" text,
	"aadhaar_number" varchar(12),
	"abha_id" varchar(30),
	"insurance_provider" varchar(100),
	"insurance_id" varchar(50),
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"registration_branch_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "patients_mrn_unique" UNIQUE("mrn")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "departments" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"org_id" integer,
	"entity_id" integer,
	"branch_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "departments_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "doctors" (
	"id" serial PRIMARY KEY NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100) NOT NULL,
	"specialization" varchar(100) NOT NULL,
	"department_id" integer NOT NULL,
	"phone" varchar(20) NOT NULL,
	"email" varchar(255),
	"license_number" varchar(50) NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"org_id" integer,
	"entity_id" integer,
	"branch_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "doctors_license_number_unique" UNIQUE("license_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cases" (
	"id" serial PRIMARY KEY NOT NULL,
	"case_number" varchar(20) NOT NULL,
	"patient_id" integer NOT NULL,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"type" varchar(20) DEFAULT 'opd' NOT NULL,
	"diagnosis" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cases_case_number_unique" UNIQUE("case_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opd_queue" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"case_id" integer,
	"token_number" integer NOT NULL,
	"status" varchar(20) DEFAULT 'waiting' NOT NULL,
	"priority" varchar(20) DEFAULT 'normal' NOT NULL,
	"chief_complaint" text,
	"symptoms_type" varchar(30),
	"symptoms_title" varchar(200),
	"symptoms_description" text,
	"consultation_notes" text,
	"known_allergies" text,
	"check_in_time" timestamp with time zone DEFAULT now() NOT NULL,
	"consultation_start_time" timestamp with time zone,
	"consultation_end_time" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opd_visits" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"case_id" integer,
	"visit_date" timestamp with time zone DEFAULT now() NOT NULL,
	"chief_complaint" text,
	"diagnosis" text,
	"notes" text,
	"follow_up_date" timestamp with time zone,
	"status" varchar(20) DEFAULT 'in_progress' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "prescriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"visit_id" integer,
	"case_id" integer,
	"prescription_type" varchar(20) DEFAULT 'digital' NOT NULL,
	"medications" jsonb NOT NULL,
	"header_note" text,
	"footer_note" text,
	"instructions" text,
	"diagnosis" text,
	"surgery_recommendation" text,
	"pathology_tests" jsonb,
	"radiology_tests" jsonb,
	"notify_to" jsonb,
	"org_id" integer,
	"entity_id" integer,
	"branch_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"test_name" varchar(200) NOT NULL,
	"test_category" varchar(100) NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"results" text,
	"normal_range" text,
	"remarks" text,
	"ordered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"org_id" integer,
	"entity_id" integer,
	"branch_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bills" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"bill_number" varchar(30) NOT NULL,
	"bill_type" varchar(30) DEFAULT 'opd' NOT NULL,
	"items" jsonb NOT NULL,
	"subtotal" real NOT NULL,
	"discount" real DEFAULT 0,
	"tax" real DEFAULT 0,
	"total_amount" real NOT NULL,
	"paid_amount" real DEFAULT 0,
	"payment_mode" varchar(20),
	"payment_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "beds" (
	"id" serial PRIMARY KEY NOT NULL,
	"bed_number" varchar(20) NOT NULL,
	"ward_id" integer NOT NULL,
	"status" varchar(20) DEFAULT 'available' NOT NULL,
	"patient_id" integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipd_admissions" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"case_id" integer,
	"bed_id" integer,
	"admission_date" timestamp with time zone DEFAULT now() NOT NULL,
	"discharge_date" timestamp with time zone,
	"diagnosis" text,
	"status" varchar(20) DEFAULT 'admitted' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wards" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"block" varchar(50),
	"floor" integer,
	"department_id" integer,
	"branch_id" integer NOT NULL,
	"total_beds" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "appointments" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"appointment_date" timestamp with time zone NOT NULL,
	"duration" integer DEFAULT 30 NOT NULL,
	"type" varchar(30) DEFAULT 'consultation' NOT NULL,
	"status" varchar(20) DEFAULT 'scheduled' NOT NULL,
	"priority" varchar(20) DEFAULT 'normal' NOT NULL,
	"notes" text,
	"payment_status" varchar(30) DEFAULT 'not_applicable',
	"bill_id" integer,
	"payment_deadline" timestamp with time zone,
	"org_id" integer,
	"entity_id" integer,
	"branch_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vitals" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"blood_pressure_systolic" integer,
	"blood_pressure_diastolic" integer,
	"heart_rate" integer,
	"temperature" real,
	"respiratory_rate" integer,
	"oxygen_saturation" real,
	"weight" real,
	"height" real,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"recorded_by" varchar(100),
	"org_id" integer,
	"entity_id" integer,
	"branch_id" integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"hospital_name" varchar(200) DEFAULT 'City Hospital' NOT NULL,
	"hospital_logo" text,
	"address" text,
	"phone" varchar(20),
	"email" varchar(255),
	"website" varchar(255),
	"currency" varchar(10) DEFAULT 'USD' NOT NULL,
	"timezone" varchar(50) DEFAULT 'UTC' NOT NULL,
	"date_format" varchar(20) DEFAULT 'MM/DD/YYYY' NOT NULL,
	"time_format" varchar(10) DEFAULT '12h' NOT NULL,
	"appointment_duration" integer DEFAULT 30 NOT NULL,
	"working_hours_start" varchar(10) DEFAULT '08:00' NOT NULL,
	"working_hours_end" varchar(10) DEFAULT '18:00' NOT NULL,
	"working_days" text[] DEFAULT '{"Mon","Tue","Wed","Thu","Fri","Sat"}' NOT NULL,
	"opd_token_prefix" varchar(10) DEFAULT 'OPD' NOT NULL,
	"enable_sms_notifications" boolean DEFAULT false NOT NULL,
	"enable_email_notifications" boolean DEFAULT true NOT NULL,
	"primary_color" varchar(20) DEFAULT '#7CB9E8' NOT NULL,
	"accent_color" varchar(20) DEFAULT '#F9A8D4' NOT NULL,
	"opd_max_tokens_per_day" integer DEFAULT 100 NOT NULL,
	"opd_default_consultation_fee" numeric(10, 2) DEFAULT '500.00' NOT NULL,
	"opd_auto_assign_doctor" boolean DEFAULT false NOT NULL,
	"opd_follow_up_days" integer DEFAULT 7 NOT NULL,
	"ipd_bed_number_prefix" varchar(10) DEFAULT 'BED' NOT NULL,
	"ipd_discharge_summary_required" boolean DEFAULT true NOT NULL,
	"ipd_max_stay_alert_days" integer DEFAULT 30 NOT NULL,
	"ipd_default_daily_rate" numeric(10, 2) DEFAULT '2000.00' NOT NULL,
	"ot_default_surgery_duration" integer DEFAULT 60 NOT NULL,
	"ot_pre_op_checklist_required" boolean DEFAULT true NOT NULL,
	"ot_post_op_review_hours" integer DEFAULT 24 NOT NULL,
	"ot_consent_form_required" boolean DEFAULT true NOT NULL,
	"path_report_prefix" varchar(10) DEFAULT 'PATH' NOT NULL,
	"path_default_tat_hours" integer DEFAULT 24 NOT NULL,
	"path_sample_instructions" text,
	"path_auto_notify_results" boolean DEFAULT true NOT NULL,
	"rad_report_prefix" varchar(10) DEFAULT 'RAD' NOT NULL,
	"rad_default_tat_hours" integer DEFAULT 48 NOT NULL,
	"rad_auto_notify_results" boolean DEFAULT true NOT NULL,
	"appt_max_per_doctor_per_day" integer DEFAULT 20 NOT NULL,
	"appt_allow_walk_ins" boolean DEFAULT true NOT NULL,
	"appt_reminder_hours" integer DEFAULT 24 NOT NULL,
	"appt_slot_duration" integer DEFAULT 15 NOT NULL,
	"billing_invoice_prefix" varchar(10) DEFAULT 'BILL' NOT NULL,
	"billing_tax_rate" numeric(5, 2) DEFAULT '18.00' NOT NULL,
	"billing_enable_cash" boolean DEFAULT true NOT NULL,
	"billing_enable_card" boolean DEFAULT true NOT NULL,
	"billing_enable_upi" boolean DEFAULT true NOT NULL,
	"billing_enable_insurance" boolean DEFAULT true NOT NULL,
	"patient_mrn_prefix" varchar(10) DEFAULT 'MRN' NOT NULL,
	"patient_auto_generate_mrn" boolean DEFAULT true NOT NULL,
	"patient_require_gov_id" boolean DEFAULT false NOT NULL,
	"patient_default_blood_group" varchar(10),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "activity_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" varchar(50) NOT NULL,
	"description" text NOT NULL,
	"patient_name" varchar(200),
	"doctor_name" varchar(200),
	"branch_id" integer,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ot_bookings" (
	"id" serial PRIMARY KEY NOT NULL,
	"ot_room_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"case_id" integer,
	"operation_category" varchar(100) NOT NULL,
	"operation_name" varchar(200),
	"operation_type" varchar(100),
	"description" text NOT NULL,
	"operation_date" timestamp with time zone NOT NULL,
	"start_time" varchar(10),
	"end_time" varchar(10),
	"status" varchar(20) DEFAULT 'scheduled' NOT NULL,
	"assistant_consultant_1" varchar(200),
	"assistant_consultant_2" varchar(200),
	"anesthetist" varchar(200),
	"anesthesia_type" varchar(100),
	"ot_technician" varchar(200),
	"ot_assistant" varchar(200),
	"remark" text,
	"result" text,
	"serial_no" varchar(100),
	"manufacturer" varchar(200),
	"iol_name" varchar(200),
	"iol_model" varchar(200),
	"batch_no" varchar(100),
	"iol_type" varchar(100),
	"axial_length" varchar(50),
	"a_constant" varchar(50),
	"iol_power" varchar(50),
	"optin_dioptor" varchar(50),
	"ac_pc" varchar(50),
	"mfg_date" varchar(50),
	"expiry_date" varchar(50),
	"supplier" varchar(200),
	"purchase_price" varchar(50),
	"mrp" varchar(50),
	"invoice_no" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ot_rooms" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"room_number" varchar(20) NOT NULL,
	"status" varchar(20) DEFAULT 'available' NOT NULL,
	"equipment" text,
	"notes" text,
	"branch_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_billing" (
	"id" serial PRIMARY KEY NOT NULL,
	"bill_number" varchar(20) NOT NULL,
	"order_id" integer NOT NULL,
	"total" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"discount" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"paid" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"payment_mode" varchar(30),
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "path_billing_bill_number_unique" UNIQUE("bill_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_critical_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"result_id" integer NOT NULL,
	"order_id" integer,
	"patient_id" integer,
	"patient_name" varchar(200),
	"test_name" varchar(200),
	"parameter" varchar(200),
	"critical_value" varchar(100),
	"unit" varchar(50),
	"flag" varchar(20),
	"normal_range" varchar(100),
	"doctor_name" varchar(200),
	"sent_to" varchar(200),
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sms_status" varchar(30) DEFAULT 'not_configured',
	"sms_patient_phone" varchar(20),
	"sms_doctor_phone" varchar(20),
	"acknowledged_by" varchar(100),
	"acknowledged_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_order_tests" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" integer NOT NULL,
	"test_id" integer NOT NULL,
	"status" varchar(30) DEFAULT 'ordered' NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_number" varchar(20) NOT NULL,
	"patient_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"visit_type" varchar(20) DEFAULT 'opd' NOT NULL,
	"case_id" integer,
	"priority" varchar(20) DEFAULT 'routine' NOT NULL,
	"status" varchar(30) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "path_orders_order_number_unique" UNIQUE("order_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_qc_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"test_id" integer NOT NULL,
	"batch_id" varchar(50),
	"control_level" varchar(20),
	"control_lot" varchar(100),
	"parameter" varchar(200),
	"expected_mean" numeric(12, 4),
	"expected_sd" numeric(12, 4),
	"expected_range" varchar(100),
	"actual_value" varchar(100),
	"pass_fail" varchar(10),
	"logged_by" varchar(100),
	"logged_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_reference_ranges" (
	"id" serial PRIMARY KEY NOT NULL,
	"test_id" integer NOT NULL,
	"parameter" varchar(200) NOT NULL,
	"gender" varchar(10) DEFAULT 'all' NOT NULL,
	"age_min" integer DEFAULT 0 NOT NULL,
	"age_max" integer DEFAULT 150 NOT NULL,
	"low_critical" numeric(12, 4),
	"low" numeric(12, 4),
	"high" numeric(12, 4),
	"high_critical" numeric(12, 4),
	"unit" varchar(50),
	"delta_threshold_pct" numeric(5, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" integer NOT NULL,
	"pdf_url" text,
	"dispatched_via" varchar(50),
	"dispatched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_results" (
	"id" serial PRIMARY KEY NOT NULL,
	"sample_id" integer NOT NULL,
	"test_id" integer NOT NULL,
	"parameter" varchar(200) NOT NULL,
	"value" varchar(100),
	"unit" varchar(50),
	"normal_range" varchar(100),
	"flag" varchar(20),
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"entered_by" varchar(100),
	"submitted_by" varchar(100),
	"approved_by" varchar(100),
	"rejected_reason" text,
	"rerun_of" integer,
	"entered_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"approved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_sample_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"sample_id" integer NOT NULL,
	"event_name" varchar(100) NOT NULL,
	"actor_id" varchar(100),
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_samples" (
	"id" serial PRIMARY KEY NOT NULL,
	"sample_number" varchar(30) NOT NULL,
	"order_id" integer NOT NULL,
	"barcode" varchar(50),
	"sample_type" varchar(50),
	"tube_colour" varchar(50),
	"collected_by" varchar(100),
	"collector_id" varchar(50),
	"collected_at" timestamp with time zone,
	"accepted" boolean,
	"rejection_reason" text,
	"rejection_checklist" jsonb,
	"is_home_collection" boolean DEFAULT false NOT NULL,
	"phlebotomist_name" varchar(100),
	"home_address" text,
	"scheduled_time" timestamp with time zone,
	"home_collection_status" varchar(30),
	"assigned_technician" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "path_samples_sample_number_unique" UNIQUE("sample_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_tat_config" (
	"id" serial PRIMARY KEY NOT NULL,
	"test_id" integer NOT NULL,
	"routine_tat" integer DEFAULT 1440 NOT NULL,
	"urgent_tat" integer DEFAULT 240 NOT NULL,
	"stat_tat" integer DEFAULT 60 NOT NULL,
	CONSTRAINT "path_tat_config_test_id_unique" UNIQUE("test_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "path_test_master" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(200) NOT NULL,
	"department" varchar(100) DEFAULT 'General' NOT NULL,
	"tube_colour" varchar(50),
	"tat_minutes" integer DEFAULT 1440 NOT NULL,
	"price" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"parameters" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_applicants" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"recruitment_id" integer NOT NULL,
	"name" varchar(200) NOT NULL,
	"email" varchar(200),
	"phone" varchar(20),
	"resume_url" text,
	"experience" varchar(50),
	"qualification" varchar(200),
	"stage" varchar(30) DEFAULT 'applied' NOT NULL,
	"notes" text,
	"interview_date" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_appraisal_cycles" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"title" varchar(200) NOT NULL,
	"type" varchar(30) DEFAULT 'annual' NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_appraisals" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"cycle_id" integer NOT NULL,
	"status" varchar(30) DEFAULT 'pending' NOT NULL,
	"self_rating" numeric(4, 2),
	"self_comments" text,
	"self_submitted_at" timestamp with time zone,
	"peer_reviewer_id" integer,
	"peer_rating" numeric(4, 2),
	"peer_comments" text,
	"peer_submitted_at" timestamp with time zone,
	"hod_rating" numeric(4, 2),
	"hod_comments" text,
	"hod_signed_off_at" timestamp with time zone,
	"final_rating" numeric(4, 2),
	"recommendation" varchar(50),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_attendance" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"date" date NOT NULL,
	"shift_id" integer,
	"check_in" timestamp with time zone,
	"check_out" timestamp with time zone,
	"status" varchar(20) DEFAULT 'present' NOT NULL,
	"overtime_hours" numeric(4, 2) DEFAULT '0',
	"source" varchar(20) DEFAULT 'manual' NOT NULL,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_biometric_devices" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"device_code" varchar(50) NOT NULL,
	"name" varchar(150) NOT NULL,
	"type" varchar(30) DEFAULT 'fingerprint' NOT NULL,
	"location" varchar(200),
	"department_id" integer,
	"ip_address" varchar(45),
	"serial_number" varchar(100),
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"last_sync" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_biometric_devices_device_code_unique" UNIQUE("device_code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_biometric_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"device_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"punch_type" varchar(10) NOT NULL,
	"punch_time" timestamp with time zone NOT NULL,
	"verification_mode" varchar(20) DEFAULT 'fingerprint' NOT NULL,
	"temperature" numeric(4, 1),
	"photo_url" varchar(500),
	"is_processed" boolean DEFAULT false NOT NULL,
	"attendance_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_certifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"name" varchar(200) NOT NULL,
	"issuing_authority" varchar(200),
	"certificate_number" varchar(100),
	"issue_date" date,
	"expiry_date" date,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"document_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_clearance_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"separation_id" integer NOT NULL,
	"department" varchar(100) NOT NULL,
	"item" varchar(255) NOT NULL,
	"status" varchar(30) DEFAULT 'pending' NOT NULL,
	"cleared_by" varchar(100),
	"cleared_at" timestamp with time zone,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_compliance_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"type" varchar(50) NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text,
	"due_date" date,
	"completed_date" date,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"assigned_to" varchar(100),
	"document_url" text,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_designations" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"title" varchar(150) NOT NULL,
	"category" varchar(50) DEFAULT 'general' NOT NULL,
	"level" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_designations_title_unique" UNIQUE("title")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_duty_roster" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"shift_id" integer NOT NULL,
	"date" date NOT NULL,
	"department_id" integer,
	"status" varchar(20) DEFAULT 'scheduled' NOT NULL,
	"created_by" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_employees" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_code" varchar(20) NOT NULL,
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100) NOT NULL,
	"email" varchar(200),
	"phone" varchar(20),
	"gender" varchar(10),
	"date_of_birth" date,
	"date_of_joining" date NOT NULL,
	"date_of_leaving" date,
	"department_id" integer,
	"designation_id" integer,
	"specialization" varchar(200),
	"employment_type" varchar(30) DEFAULT 'full-time' NOT NULL,
	"reporting_to" integer,
	"doctor_id" integer,
	"aadhaar_number" varchar(12),
	"pan_number" varchar(10),
	"bank_account_number" varchar(30),
	"bank_name" varchar(100),
	"ifsc_code" varchar(11),
	"pf_number" varchar(30),
	"esi_number" varchar(30),
	"uan_number" varchar(20),
	"base_salary" numeric(12, 2) DEFAULT '0' NOT NULL,
	"address" text,
	"emergency_contact" varchar(100),
	"emergency_phone" varchar(20),
	"blood_group" varchar(5),
	"photo" text,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_employees_employee_code_unique" UNIQUE("employee_code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_fnf_settlements" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"separation_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"last_salary" numeric(12, 2) DEFAULT '0' NOT NULL,
	"leave_encashment" numeric(12, 2) DEFAULT '0' NOT NULL,
	"bonus" numeric(12, 2) DEFAULT '0' NOT NULL,
	"gratuity" numeric(12, 2) DEFAULT '0' NOT NULL,
	"other_earnings" numeric(12, 2) DEFAULT '0' NOT NULL,
	"pf_deduction" numeric(12, 2) DEFAULT '0' NOT NULL,
	"tax_deduction" numeric(12, 2) DEFAULT '0' NOT NULL,
	"notice_period_recovery" numeric(12, 2) DEFAULT '0' NOT NULL,
	"other_deductions" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_earnings" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_deductions" numeric(12, 2) DEFAULT '0' NOT NULL,
	"net_payable" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(30) DEFAULT 'draft' NOT NULL,
	"remarks" text,
	"processed_by" varchar(100),
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_fnf_settlements_separation_id_unique" UNIQUE("separation_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_kras" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"cycle_id" integer NOT NULL,
	"title" varchar(300) NOT NULL,
	"description" text,
	"weightage" numeric(5, 2) DEFAULT '0' NOT NULL,
	"target" text,
	"achievement" text,
	"self_score" numeric(4, 2),
	"reviewer_score" numeric(4, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_leave_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"name" varchar(100) NOT NULL,
	"code" varchar(10) NOT NULL,
	"annual_quota" integer DEFAULT 12 NOT NULL,
	"carry_forward" boolean DEFAULT false NOT NULL,
	"is_paid" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_leave_types_name_unique" UNIQUE("name"),
	CONSTRAINT "hr_leave_types_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_leaves" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"leave_type_id" integer NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"days" numeric(4, 1) NOT NULL,
	"reason" text,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" integer,
	"approved_at" timestamp with time zone,
	"rejection_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_payroll" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"month" integer NOT NULL,
	"year" integer NOT NULL,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"total_employees" integer DEFAULT 0 NOT NULL,
	"total_gross" numeric(14, 2) DEFAULT '0',
	"total_deductions" numeric(14, 2) DEFAULT '0',
	"total_net" numeric(14, 2) DEFAULT '0',
	"processed_by" varchar(100),
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_payslips" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"payroll_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"month" integer NOT NULL,
	"year" integer NOT NULL,
	"basic_pay" numeric(12, 2) DEFAULT '0' NOT NULL,
	"hra" numeric(12, 2) DEFAULT '0',
	"conveyance" numeric(12, 2) DEFAULT '0',
	"medical_allowance" numeric(12, 2) DEFAULT '0',
	"other_allowances" numeric(12, 2) DEFAULT '0',
	"gross_pay" numeric(12, 2) DEFAULT '0' NOT NULL,
	"pf_deduction" numeric(12, 2) DEFAULT '0',
	"esi_deduction" numeric(12, 2) DEFAULT '0',
	"tds" numeric(12, 2) DEFAULT '0',
	"professional_tax" numeric(12, 2) DEFAULT '0',
	"other_deductions" numeric(12, 2) DEFAULT '0',
	"total_deductions" numeric(12, 2) DEFAULT '0' NOT NULL,
	"net_pay" numeric(12, 2) DEFAULT '0' NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_recruitment" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"title" varchar(200) NOT NULL,
	"department_id" integer,
	"designation_id" integer,
	"positions" integer DEFAULT 1 NOT NULL,
	"employment_type" varchar(30) DEFAULT 'full-time' NOT NULL,
	"description" text,
	"requirements" text,
	"salary_range" varchar(100),
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"posted_by" varchar(100),
	"closing_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"role" varchar(50) NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_separations" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"employee_id" integer NOT NULL,
	"type" varchar(30) DEFAULT 'resignation' NOT NULL,
	"reason" text,
	"resignation_date" date,
	"last_working_date" date,
	"notice_period_days" integer DEFAULT 30 NOT NULL,
	"notice_period_waived" boolean DEFAULT false NOT NULL,
	"exit_interview_done" boolean DEFAULT false NOT NULL,
	"exit_interview_notes" text,
	"status" varchar(30) DEFAULT 'initiated' NOT NULL,
	"initiated_by" varchar(100),
	"approved_by" varchar(100),
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_shifts" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"name" varchar(100) NOT NULL,
	"start_time" varchar(5) NOT NULL,
	"end_time" varchar(5) NOT NULL,
	"break_minutes" integer DEFAULT 30 NOT NULL,
	"is_night_shift" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_training_assignments" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"program_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"status" varchar(20) DEFAULT 'assigned' NOT NULL,
	"completed_at" timestamp with time zone,
	"score" integer,
	"feedback" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hr_training_programs" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"title" varchar(200) NOT NULL,
	"description" text,
	"trainer" varchar(200),
	"department_id" integer,
	"start_date" date,
	"end_date" date,
	"max_participants" integer,
	"status" varchar(20) DEFAULT 'upcoming' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "budget_allocations" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"department_id" integer NOT NULL,
	"financial_year" varchar(10) NOT NULL,
	"budget_head" varchar(50) NOT NULL,
	"allocated_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"revised_amount" numeric(14, 2),
	"approved_by" varchar(150),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "budget_revision_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"allocation_id" integer NOT NULL,
	"requested_by" varchar(150) NOT NULL,
	"current_amount" numeric(14, 2) NOT NULL,
	"requested_amount" numeric(14, 2) NOT NULL,
	"justification" text NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "budget_utilization" (
	"id" serial PRIMARY KEY NOT NULL,
	"allocation_id" integer NOT NULL,
	"reference_type" varchar(30) NOT NULL,
	"reference_id" integer NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(150) NOT NULL,
	"parent_id" integer,
	"org_type" varchar(20) DEFAULT 'hospital' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_comparative_statements" (
	"id" serial PRIMARY KEY NOT NULL,
	"quotation_id" integer NOT NULL,
	"generated_by" varchar(150),
	"l1_vendor_id" integer,
	"cs_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"remarks" text,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_department_returns" (
	"id" serial PRIMARY KEY NOT NULL,
	"return_number" varchar(30) NOT NULL,
	"branch_id" integer,
	"department_id" integer,
	"issue_note_id" integer,
	"return_date" date NOT NULL,
	"returned_by" varchar(150) NOT NULL,
	"received_by" varchar(150),
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_department_returns_return_number_unique" UNIQUE("return_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_disposal_notes" (
	"id" serial PRIMARY KEY NOT NULL,
	"disposal_number" varchar(30) NOT NULL,
	"branch_id" integer,
	"disposal_date" date NOT NULL,
	"disposal_type" varchar(20) DEFAULT 'expired' NOT NULL,
	"bmw_category" varchar(50),
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb,
	"disposed_by" varchar(150) DEFAULT '' NOT NULL,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"rejected_by" varchar(150),
	"rejection_reason" text,
	"write_off_value" numeric(14, 2),
	"certificate_number" varchar(50),
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_disposal_notes_disposal_number_unique" UNIQUE("disposal_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_grn_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"grn_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"batch_no" varchar(50),
	"expiry_date" date,
	"quantity_received" integer NOT NULL,
	"quantity_rejected" integer DEFAULT 0,
	"quantity_accepted" integer NOT NULL,
	"unit_rate" numeric(12, 2) NOT NULL,
	"mrp" numeric(12, 2),
	"hsn_code" varchar(20),
	"gst_rate" numeric(5, 2) DEFAULT '0',
	"taxable_amount" numeric(12, 2) DEFAULT '0',
	"cgst_amount" numeric(12, 2) DEFAULT '0',
	"sgst_amount" numeric(12, 2) DEFAULT '0',
	"igst_amount" numeric(12, 2) DEFAULT '0',
	"condition_ok" boolean DEFAULT true NOT NULL,
	"qc_condition_ok" boolean DEFAULT true,
	"qc_qty_matches" boolean DEFAULT true,
	"qc_expiry_valid" boolean DEFAULT true,
	"rejection_reason" text,
	"is_expiry_tracked" boolean DEFAULT false
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_grn" (
	"id" serial PRIMARY KEY NOT NULL,
	"grn_number" varchar(30) NOT NULL,
	"po_id" integer,
	"branch_id" integer,
	"vendor_id" integer NOT NULL,
	"received_by" varchar(150) NOT NULL,
	"receive_date" date NOT NULL,
	"invoice_number" varchar(50),
	"invoice_date" date,
	"invoice_amount" numeric(14, 2),
	"taxable_amount" numeric(14, 2) DEFAULT '0',
	"cgst_amount" numeric(14, 2) DEFAULT '0',
	"sgst_amount" numeric(14, 2) DEFAULT '0',
	"igst_amount" numeric(14, 2) DEFAULT '0',
	"total_gst_amount" numeric(14, 2) DEFAULT '0',
	"tcs_amount" numeric(14, 2) DEFAULT '0',
	"round_off" numeric(8, 2) DEFAULT '0',
	"vendor_gstin" varchar(20),
	"place_of_supply" varchar(50),
	"supply_type" varchar(15) DEFAULT 'intra_state',
	"e_invoice_number" varchar(100),
	"e_invoice_date" date,
	"irn_number" varchar(100),
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"qc_status" varchar(20) DEFAULT 'pending',
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"return_note_number" varchar(30),
	"grn_type" varchar(20) DEFAULT 'manual',
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_grn_grn_number_unique" UNIQUE("grn_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_hsn_codes" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" varchar(20) NOT NULL,
	"description" varchar(500) NOT NULL,
	"gst_rate" numeric(5, 2) DEFAULT '18' NOT NULL,
	"code_type" varchar(10) DEFAULT 'hsn' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "inv_hsn_codes_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_indent_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"indent_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"requested_qty" integer NOT NULL,
	"approved_qty" integer,
	"current_stock" integer DEFAULT 0,
	"reorder_level" integer DEFAULT 0,
	"remarks" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_indents" (
	"id" serial PRIMARY KEY NOT NULL,
	"indent_number" varchar(30) NOT NULL,
	"branch_id" integer,
	"department_id" integer,
	"requested_by" varchar(150) NOT NULL,
	"request_date" date NOT NULL,
	"priority" varchar(20) DEFAULT 'normal' NOT NULL,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"remarks" text,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"approval_comments" text,
	"rejected_reason" text,
	"auto_generated" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_indents_indent_number_unique" UNIQUE("indent_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_issue_notes" (
	"id" serial PRIMARY KEY NOT NULL,
	"issue_number" varchar(30) NOT NULL,
	"branch_id" integer,
	"department_id" integer,
	"patient_id" integer,
	"sale_id" integer,
	"issue_type" varchar(20) DEFAULT 'department' NOT NULL,
	"issued_by" varchar(150) NOT NULL,
	"issue_date" date NOT NULL,
	"status" varchar(20) DEFAULT 'issued' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb,
	"manual_override" boolean DEFAULT false,
	"override_reason" text,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_issue_notes_issue_number_unique" UNIQUE("issue_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_itc_tracking" (
	"id" serial PRIMARY KEY NOT NULL,
	"grn_id" integer NOT NULL,
	"vendor_id" integer NOT NULL,
	"branch_id" integer,
	"invoice_number" varchar(50),
	"invoice_date" date,
	"vendor_gstin" varchar(20),
	"taxable_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"cgst_amount" numeric(14, 2) DEFAULT '0',
	"sgst_amount" numeric(14, 2) DEFAULT '0',
	"igst_amount" numeric(14, 2) DEFAULT '0',
	"total_gst" numeric(14, 2) DEFAULT '0',
	"itc_eligible" boolean DEFAULT true NOT NULL,
	"itc_claimed_amount" numeric(14, 2) DEFAULT '0',
	"itc_reversal_amount" numeric(14, 2) DEFAULT '0',
	"itc_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"gstr2a_matched" boolean DEFAULT false,
	"gstr2a_match_date" date,
	"gstr2a_discrepancy" text,
	"financial_year" varchar(10),
	"return_period" varchar(10),
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_code" varchar(30) NOT NULL,
	"name" varchar(250) NOT NULL,
	"generic_name" varchar(250),
	"category_id" integer,
	"sub_category_id" integer,
	"unit_of_measure" varchar(30) DEFAULT 'Nos' NOT NULL,
	"hsn_code" varchar(20),
	"gst_rate" numeric(5, 2) DEFAULT '18',
	"reorder_level" integer DEFAULT 10 NOT NULL,
	"max_level" integer DEFAULT 500 NOT NULL,
	"min_level" integer DEFAULT 5 NOT NULL,
	"is_expiry_tracked" boolean DEFAULT false NOT NULL,
	"is_batch_tracked" boolean DEFAULT false NOT NULL,
	"storage_condition" varchar(100),
	"item_type" varchar(30) DEFAULT 'general' NOT NULL,
	"manufacturer" varchar(200),
	"unit_cost" numeric(12, 2) DEFAULT '0',
	"mrp" numeric(12, 2),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_items_item_code_unique" UNIQUE("item_code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer,
	"role" varchar(30),
	"branch_id" integer,
	"title" varchar(200) NOT NULL,
	"message" text NOT NULL,
	"type" varchar(30) DEFAULT 'expiry_alert' NOT NULL,
	"severity" varchar(20) DEFAULT 'warning' NOT NULL,
	"reference_type" varchar(30),
	"reference_id" integer,
	"is_read" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_po_items_hsn" (
	"id" serial PRIMARY KEY NOT NULL,
	"po_item_id" integer NOT NULL,
	"hsn_code" varchar(20),
	"cgst_rate" numeric(5, 2) DEFAULT '0',
	"sgst_rate" numeric(5, 2) DEFAULT '0',
	"igst_rate" numeric(5, 2) DEFAULT '0',
	"cgst_amount" numeric(12, 2) DEFAULT '0',
	"sgst_amount" numeric(12, 2) DEFAULT '0',
	"igst_amount" numeric(12, 2) DEFAULT '0',
	"cess_rate" numeric(5, 2) DEFAULT '0',
	"cess_amount" numeric(12, 2) DEFAULT '0'
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_po_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"po_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"quantity" integer NOT NULL,
	"unit_rate" numeric(12, 2) NOT NULL,
	"gst_rate" numeric(5, 2) DEFAULT '18',
	"gst_amount" numeric(12, 2) DEFAULT '0',
	"total_amount" numeric(12, 2) NOT NULL,
	"received_qty" integer DEFAULT 0,
	"pending_qty" integer DEFAULT 0,
	"item_remarks" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_purchase_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"po_number" varchar(30) NOT NULL,
	"branch_id" integer,
	"vendor_id" integer NOT NULL,
	"indent_id" integer,
	"order_date" date NOT NULL,
	"expected_delivery_date" date,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"total_amount" numeric(14, 2) DEFAULT '0',
	"gst_amount" numeric(14, 2) DEFAULT '0',
	"grand_total" numeric(14, 2) DEFAULT '0',
	"remarks" text,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"approval_comments" text,
	"rejected_reason" text,
	"delivery_status" varchar(20) DEFAULT 'pending',
	"created_by" varchar(150),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_purchase_orders_po_number_unique" UNIQUE("po_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_qr_scan_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"qr_uid" varchar(60) NOT NULL,
	"vendor_qr_batch_id" integer,
	"purchase_order_id" integer,
	"po_line_item_id" integer,
	"scanned_by_user_id" integer,
	"scan_context" varchar(20) DEFAULT 'grn_receiving' NOT NULL,
	"grn_id" integer,
	"org_id" integer DEFAULT 1,
	"scanned_data" jsonb DEFAULT '{}'::jsonb,
	"scan_result" varchar(20) NOT NULL,
	"scan_notes" text,
	"scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_qr_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1,
	"template_name" varchar(100) NOT NULL,
	"product_category" varchar(30) DEFAULT 'medicine' NOT NULL,
	"qr_data_fields" jsonb DEFAULT '[]'::jsonb,
	"label_width_mm" numeric(6, 2) DEFAULT '70',
	"label_height_mm" numeric(6, 2) DEFAULT '40',
	"label_layout" jsonb DEFAULT '{}'::jsonb,
	"sticker_count_rule" varchar(20) DEFAULT 'per_batch' NOT NULL,
	"custom_sticker_formula" varchar(200),
	"print_format" varchar(20) DEFAULT 'A4_sheet' NOT NULL,
	"labels_per_row" integer DEFAULT 3,
	"labels_per_page" integer DEFAULT 12,
	"gs1_compliant" boolean DEFAULT false NOT NULL,
	"gs1_company_prefix" varchar(20),
	"is_default_for_category" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_quotation_responses" (
	"id" serial PRIMARY KEY NOT NULL,
	"quotation_id" integer NOT NULL,
	"vendor_id" integer NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"total_amount" numeric(14, 2) DEFAULT '0',
	"submitted_at" timestamp with time zone,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"remarks" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_quotations" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1,
	"rfq_number" varchar(30) NOT NULL,
	"title" varchar(500) NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"invited_vendors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"submission_deadline" date,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"remarks" text,
	"created_by" varchar(150),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_quotations_rfq_number_unique" UNIQUE("rfq_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_rate_contracts" (
	"id" serial PRIMARY KEY NOT NULL,
	"contract_number" varchar(30) NOT NULL,
	"vendor_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"contract_rate" numeric(12, 2) NOT NULL,
	"gst_rate" numeric(5, 2) DEFAULT '18',
	"min_order_qty" integer DEFAULT 1,
	"max_order_qty" integer,
	"valid_from" date NOT NULL,
	"valid_to" date NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"title" varchar(300),
	"terms_conditions" text,
	"created_by" varchar(150),
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_stock_adjustments" (
	"id" serial PRIMARY KEY NOT NULL,
	"adjustment_number" varchar(30) NOT NULL,
	"item_id" integer NOT NULL,
	"branch_id" integer,
	"batch_no" varchar(100),
	"adjustment_type" varchar(20) DEFAULT 'positive' NOT NULL,
	"adjustment_qty" integer NOT NULL,
	"opening_qty" integer DEFAULT 0 NOT NULL,
	"closing_qty" integer DEFAULT 0 NOT NULL,
	"reason_code" varchar(50) NOT NULL,
	"reason_detail" text,
	"adjusted_by" varchar(150) NOT NULL,
	"authorized_by" varchar(150) NOT NULL,
	"adjustment_date" date NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"rejection_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_stock_adjustments_adjustment_number_unique" UNIQUE("adjustment_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_stock_balance" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" integer NOT NULL,
	"branch_id" integer,
	"batch_no" varchar(50),
	"expiry_date" date,
	"current_qty" integer DEFAULT 0 NOT NULL,
	"unit_cost" numeric(12, 2) DEFAULT '0',
	"wac_value" numeric(14, 2) DEFAULT '0',
	"last_updated" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_stock_ledger" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" integer NOT NULL,
	"branch_id" integer,
	"batch_no" varchar(50),
	"expiry_date" date,
	"transaction_type" varchar(20) NOT NULL,
	"transaction_ref_id" integer,
	"transaction_date" date NOT NULL,
	"opening_qty" integer DEFAULT 0,
	"quantity_in" integer DEFAULT 0,
	"quantity_out" integer DEFAULT 0,
	"closing_qty" integer DEFAULT 0,
	"balance_qty" integer NOT NULL,
	"unit_cost" numeric(12, 2) DEFAULT '0',
	"total_value" numeric(14, 2) DEFAULT '0',
	"remarks" text,
	"created_by" varchar(150),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_stock_transfers" (
	"id" serial PRIMARY KEY NOT NULL,
	"transfer_number" varchar(30) NOT NULL,
	"from_branch_id" integer,
	"to_branch_id" integer,
	"from_department" varchar(150) NOT NULL,
	"to_department" varchar(150) NOT NULL,
	"transfer_date" date NOT NULL,
	"transfer_type" varchar(20) DEFAULT 'push',
	"status" varchar(20) DEFAULT 'requested' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb,
	"requested_by" varchar(150),
	"approved_by" varchar(150),
	"approved_at" timestamp with time zone,
	"dispatched_by" varchar(150),
	"dispatched_at" timestamp with time zone,
	"received_by" varchar(150),
	"received_at" timestamp with time zone,
	"rejection_reason" text,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_stock_transfers_transfer_number_unique" UNIQUE("transfer_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_vendor_dispatch_notes" (
	"id" serial PRIMARY KEY NOT NULL,
	"dispatch_uid" varchar(30) NOT NULL,
	"vendor_id" integer,
	"org_id" integer DEFAULT 1,
	"purchase_order_id" integer,
	"qr_batch_ids" jsonb DEFAULT '[]'::jsonb,
	"dispatch_date" date,
	"vehicle_number" varchar(20),
	"driver_name" varchar(100),
	"estimated_arrival" date,
	"invoice_number" varchar(50),
	"invoice_date" date,
	"invoice_amount" numeric(14, 2),
	"invoice_file_url" text,
	"e_waybill_number" varchar(30),
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"hospital_acknowledged_at" timestamp with time zone,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_vendor_dispatch_notes_dispatch_uid_unique" UNIQUE("dispatch_uid")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_vendor_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"vendor_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"vendor_item_code" varchar(50),
	"is_preferred" boolean DEFAULT false NOT NULL,
	"last_supply_date" date,
	"remarks" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_vendor_performance" (
	"id" serial PRIMARY KEY NOT NULL,
	"vendor_id" integer NOT NULL,
	"period_month" integer NOT NULL,
	"period_year" integer NOT NULL,
	"total_orders" integer DEFAULT 0 NOT NULL,
	"on_time_deliveries" integer DEFAULT 0 NOT NULL,
	"late_deliveries" integer DEFAULT 0 NOT NULL,
	"total_items_received" integer DEFAULT 0 NOT NULL,
	"items_rejected" integer DEFAULT 0 NOT NULL,
	"total_order_value" numeric(14, 2) DEFAULT '0',
	"quality_score" numeric(5, 2),
	"delivery_score" numeric(5, 2),
	"overall_score" numeric(5, 2),
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_vendor_portal_users" (
	"id" serial PRIMARY KEY NOT NULL,
	"vendor_id" integer NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"name" varchar(100),
	"email" varchar(150) NOT NULL,
	"phone" varchar(20),
	"password_hash" text,
	"invite_token" varchar(100),
	"invite_expires_at" timestamp with time zone,
	"is_active" boolean DEFAULT false NOT NULL,
	"last_login_at" timestamp with time zone,
	"failed_login_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"password_changed_at" timestamp with time zone,
	"role" varchar(20) DEFAULT 'dispatcher' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_vendor_portal_users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_vendor_qr_batches" (
	"id" serial PRIMARY KEY NOT NULL,
	"batch_uid" uuid DEFAULT gen_random_uuid() NOT NULL,
	"purchase_order_id" integer NOT NULL,
	"po_line_item_id" integer NOT NULL,
	"vendor_id" integer,
	"vendor_portal_user_id" integer,
	"org_id" integer DEFAULT 1,
	"qr_template_id" integer NOT NULL,
	"dispatch_qty" numeric(12, 3),
	"batch_number" varchar(100),
	"lot_number" varchar(100),
	"manufactured_date" date,
	"expiry_date" date,
	"serial_numbers" jsonb DEFAULT '[]'::jsonb,
	"carton_count" integer,
	"carton_qty" numeric(10, 3),
	"dispatch_note_number" varchar(50),
	"invoice_number" varchar(50),
	"invoice_date" date,
	"invoice_file_url" text,
	"qr_codes" jsonb DEFAULT '[]'::jsonb,
	"label_pdf_url" text,
	"printed_at" timestamp with time zone,
	"print_count" integer DEFAULT 0 NOT NULL,
	"status" varchar(25) DEFAULT 'draft' NOT NULL,
	"dispatched_at" timestamp with time zone,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inv_vendor_qr_batches_batch_uid_unique" UNIQUE("batch_uid")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inv_vendors" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(250) NOT NULL,
	"contact_person" varchar(150),
	"phone" varchar(20),
	"email" varchar(200),
	"gstin" varchar(20),
	"pan" varchar(15),
	"address" text,
	"city" varchar(100),
	"state" varchar(100),
	"payment_terms" varchar(50) DEFAULT 'Net 30',
	"lead_time_days" integer DEFAULT 7,
	"vendor_type" varchar(30) DEFAULT 'supplier',
	"rating" numeric(3, 1) DEFAULT '0',
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "narcotic_register" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" integer NOT NULL,
	"branch_id" integer,
	"batch_no" varchar(50),
	"transaction_type" varchar(20) NOT NULL,
	"transaction_date" date NOT NULL,
	"quantity" numeric(12, 2) NOT NULL,
	"balance_after" numeric(12, 2) NOT NULL,
	"patient_name" varchar(200),
	"patient_age" integer,
	"patient_id" varchar(50),
	"patient_ref_id" integer,
	"prescription_number" varchar(100),
	"doctor_name" varchar(200),
	"doctor_reg_number" varchar(100),
	"witness_name" varchar(200),
	"witness_designation" varchar(100),
	"entered_by" varchar(150),
	"is_locked" boolean DEFAULT true NOT NULL,
	"is_correction" boolean DEFAULT false NOT NULL,
	"correction_ref_id" integer,
	"correction_reason" text,
	"countersigned_by" varchar(150),
	"destruction_witness1" varchar(200),
	"destruction_witness2" varchar(200),
	"destruction_method" varchar(100),
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "narcotic_stock_reconciliation" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" integer NOT NULL,
	"branch_id" integer,
	"batch_no" varchar(50),
	"reconciliation_date" date NOT NULL,
	"reconciliation_type" varchar(20) DEFAULT 'daily' NOT NULL,
	"system_balance" numeric(12, 2) NOT NULL,
	"physical_count" numeric(12, 2) NOT NULL,
	"variance" numeric(12, 2) NOT NULL,
	"witness_name" varchar(200) NOT NULL,
	"witness_designation" varchar(100),
	"performed_by" varchar(150) NOT NULL,
	"remarks" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "narcotic_variance_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"reconciliation_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"branch_id" integer,
	"variance" numeric(12, 2) NOT NULL,
	"system_balance" numeric(12, 2) NOT NULL,
	"physical_count" numeric(12, 2) NOT NULL,
	"severity" varchar(20) DEFAULT 'warning' NOT NULL,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"acknowledged_by" varchar(150),
	"acknowledged_at" timestamp with time zone,
	"resolution" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_branch_entity_links" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer NOT NULL,
	"entity_id" integer NOT NULL,
	"service_line" varchar(30) NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"effective_from" date,
	"effective_to" date,
	"settings" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_branches" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer,
	"code" varchar(20) NOT NULL,
	"name" varchar(200) NOT NULL,
	"branch_type" varchar(30) DEFAULT 'branch',
	"is_central_warehouse" boolean DEFAULT false NOT NULL,
	"address" text,
	"city_id" integer,
	"city" varchar(100),
	"state" varchar(100),
	"phone" varchar(20),
	"email" varchar(200),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_branches_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_entities" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"name" varchar(200) NOT NULL,
	"legal_name" varchar(300),
	"short_code" varchar(20) NOT NULL,
	"entity_type" varchar(30) DEFAULT 'pvt_ltd' NOT NULL,
	"primary_service_line" varchar(30) DEFAULT 'hospital' NOT NULL,
	"gstin" varchar(15),
	"pan" varchar(10),
	"cin" varchar(21),
	"drug_license_no" varchar(50),
	"nabl_accreditation_no" varchar(50),
	"registered_address" text,
	"billing_address" text,
	"invoice_number_format" varchar(100),
	"invoice_seq_current" bigint DEFAULT 0 NOT NULL,
	"licenses" jsonb,
	"settings" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_organizations" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(200) NOT NULL,
	"short_code" varchar(20) NOT NULL,
	"address" text,
	"city" varchar(100),
	"state" varchar(100),
	"country" varchar(100) DEFAULT 'India',
	"pincode" varchar(10),
	"phone" varchar(20),
	"email" varchar(200),
	"website" varchar(300),
	"logo_url" varchar(500),
	"primary_color" varchar(20),
	"settings" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_organizations_short_code_unique" UNIQUE("short_code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_refresh_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"token" varchar(500) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"is_revoked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_refresh_tokens_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"branch_id" integer,
	"ip_address" varchar(50),
	"user_agent" text,
	"last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_user_entity_roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"entity_id" integer NOT NULL,
	"role" varchar(30) NOT NULL,
	"branch_ids" integer[],
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_users" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer,
	"username" varchar(100) NOT NULL,
	"password_hash" varchar(255) NOT NULL,
	"full_name" varchar(200) NOT NULL,
	"email" varchar(200),
	"phone" varchar(20),
	"role" varchar(30) DEFAULT 'receptionist' NOT NULL,
	"branch_id" integer,
	"employee_id" integer,
	"token_version" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_login_at" timestamp with time zone,
	"failed_login_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"password_changed_at" timestamp with time zone,
	"mfa_enabled" boolean DEFAULT false NOT NULL,
	"mfa_secret" text,
	"mfa_pending_secret" text,
	"mfa_backup_codes" text[],
	"mfa_enrolled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "geo_cities" (
	"id" serial PRIMARY KEY NOT NULL,
	"state_id" integer NOT NULL,
	"name" varchar(200) NOT NULL,
	"pincode" varchar(20),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "geo_continents" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"code" varchar(10) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "geo_continents_name_unique" UNIQUE("name"),
	CONSTRAINT "geo_continents_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "geo_countries" (
	"id" serial PRIMARY KEY NOT NULL,
	"continent_id" integer NOT NULL,
	"name" varchar(200) NOT NULL,
	"code" varchar(10) NOT NULL,
	"dial_code" varchar(10),
	"currency" varchar(10),
	"currency_symbol" varchar(5),
	"timezone" varchar(50),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "geo_countries_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "geo_states" (
	"id" serial PRIMARY KEY NOT NULL,
	"country_id" integer NOT NULL,
	"name" varchar(200) NOT NULL,
	"code" varchar(10),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "org_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_name" varchar(300) DEFAULT 'MedCore Hospital' NOT NULL,
	"org_type" varchar(50) DEFAULT 'hospital' NOT NULL,
	"logo_url" varchar(500),
	"gstin" varchar(20),
	"pan" varchar(15),
	"cin" varchar(25),
	"drug_license_no" varchar(50),
	"registration_no" varchar(50),
	"address" text,
	"city" varchar(100),
	"state" varchar(100),
	"pincode" varchar(10),
	"country" varchar(100) DEFAULT 'India',
	"phone" varchar(20),
	"email" varchar(200),
	"website" varchar(300),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "drug_master" (
	"id" serial PRIMARY KEY NOT NULL,
	"brand_name" varchar(255)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "medication_administration_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"schedule_id" integer,
	"order_id" integer NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"drug_name" varchar(255) NOT NULL,
	"dose" varchar(100) NOT NULL,
	"route" varchar(50) NOT NULL,
	"scheduled_date" date NOT NULL,
	"scheduled_time" time NOT NULL,
	"administered_at" timestamp with time zone,
	"status" varchar(20) DEFAULT 'scheduled' NOT NULL,
	"site" varchar(100),
	"missed_reason" text,
	"held_reason" text,
	"refused_reason" text,
	"notes" text,
	"administered_by_id" integer,
	"administered_by_name" varchar(200),
	"witnessed_by_id" integer,
	"witnessed_by_name" varchar(200),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opened_multidose_vials" (
	"id" serial PRIMARY KEY NOT NULL,
	"vial_number" varchar(30) NOT NULL,
	"drug_id" integer NOT NULL,
	"drug_name" varchar(255) NOT NULL,
	"generic_name" varchar(255),
	"strength" varchar(100),
	"dosage_form" varchar(50),
	"batch_number" varchar(100),
	"manufacturer_expiry" date,
	"vial_size_ml" numeric(10, 2),
	"remaining_volume_ml" numeric(10, 2),
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_by_id" integer,
	"opened_by_name" varchar(200),
	"beyond_use_date" timestamp with time zone NOT NULL,
	"bud_rule_days" integer NOT NULL,
	"bud_rule_source" varchar(50) DEFAULT 'default' NOT NULL,
	"storage_location" varchar(100),
	"storage_condition" varchar(50) DEFAULT 'room_temp',
	"linked_patient_id" integer,
	"linked_patient_name" varchar(255),
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"discarded_at" timestamp with time zone,
	"discarded_by_id" integer,
	"discarded_by_name" varchar(200),
	"discard_reason" varchar(50),
	"discard_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opened_package_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"package_number" varchar(30) NOT NULL,
	"item_name" varchar(255) NOT NULL,
	"item_type" varchar(50) DEFAULT 'iv_tubing' NOT NULL,
	"batch_number" varchar(100),
	"manufacturer_expiry" date,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_by_name" varchar(200),
	"beyond_use_date" timestamp with time zone,
	"bud_hours" integer,
	"storage_location" varchar(100),
	"linked_patient_name" varchar(255),
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"discarded_at" timestamp with time zone,
	"discarded_by_name" varchar(200),
	"discard_reason" varchar(50),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "udd_administration_schedule" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" integer NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"scheduled_date" date NOT NULL,
	"scheduled_time" time NOT NULL,
	"dose" varchar(100) NOT NULL,
	"status" varchar(20) DEFAULT 'scheduled' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "udd_cart_fill_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"cart_fill_id" integer NOT NULL,
	"schedule_id" integer NOT NULL,
	"order_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"admission_id" integer NOT NULL,
	"drug_name" varchar(255) NOT NULL,
	"dose" varchar(100) NOT NULL,
	"scheduled_time" time NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"packed_by_id" integer,
	"packed_by_name" varchar(200),
	"packed_at" timestamp with time zone,
	"batch_number" varchar(100),
	"expiry_date" date,
	"label_printed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "udd_cart_fills" (
	"id" serial PRIMARY KEY NOT NULL,
	"ward_id" integer NOT NULL,
	"fill_date" date NOT NULL,
	"shift_period" varchar(20) DEFAULT '24h' NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"generated_by_id" integer,
	"generated_by_name" varchar(200),
	"verified_by_id" integer,
	"verified_by_name" varchar(200),
	"verified_at" timestamp with time zone,
	"second_verified_by_id" integer,
	"second_verified_by_name" varchar(200),
	"second_verified_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "udd_frequency_config" (
	"frequency_code" varchar(20) PRIMARY KEY NOT NULL,
	"scheduled_times" text[] NOT NULL,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "udd_medication_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"drug_name" varchar(255) NOT NULL,
	"drug_id" integer,
	"generic_name" varchar(255),
	"strength" varchar(100),
	"dosage_form" varchar(50),
	"dose" varchar(100) NOT NULL,
	"route" varchar(50) DEFAULT 'oral' NOT NULL,
	"frequency" varchar(30) NOT NULL,
	"order_type" varchar(20) DEFAULT 'regular' NOT NULL,
	"start_date" timestamp with time zone DEFAULT now() NOT NULL,
	"end_date" timestamp with time zone,
	"duration_days" integer,
	"instructions" text,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"hold_reason" text,
	"discontinue_reason" text,
	"prn_min_interval_minutes" integer,
	"prn_indication" text,
	"ordered_by_id" integer,
	"ordered_by_name" varchar(200),
	"activated_by_id" integer,
	"activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "udd_prn_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" integer NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"drug_name" varchar(255) NOT NULL,
	"dose" varchar(100) NOT NULL,
	"reason" text NOT NULL,
	"status" varchar(20) DEFAULT 'requested' NOT NULL,
	"requested_by_id" integer,
	"requested_by_name" varchar(200),
	"reviewed_by_id" integer,
	"reviewed_by_name" varchar(200),
	"reviewed_at" timestamp with time zone,
	"review_notes" text,
	"dispensed_at" timestamp with time zone,
	"dispensed_by_id" integer,
	"dispensed_by_name" varchar(200),
	"last_administered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "vial_usage_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"vial_id" integer NOT NULL,
	"withdrawn_qty_ml" numeric(10, 2) NOT NULL,
	"purpose" varchar(255),
	"patient_id" integer,
	"patient_name" varchar(255),
	"withdrawn_by_id" integer,
	"withdrawn_by_name" varchar(200),
	"withdrawn_at" timestamp with time zone DEFAULT now() NOT NULL,
	"remaining_after_ml" numeric(10, 2),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "home_medications" (
	"id" serial PRIMARY KEY NOT NULL,
	"reconciliation_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"drug_name" varchar(255) NOT NULL,
	"generic_name" varchar(255),
	"strength" varchar(100),
	"dosage_form" varchar(50),
	"dose" varchar(100) NOT NULL,
	"route" varchar(50) DEFAULT 'oral' NOT NULL,
	"frequency" varchar(50) NOT NULL,
	"indication" text,
	"prescribed_by" varchar(200),
	"duration_of_use" varchar(100),
	"last_taken" varchar(100),
	"adherence" varchar(20),
	"source" varchar(50) DEFAULT 'patient_interview' NOT NULL,
	"source_reliability" varchar(20) DEFAULT 'moderate' NOT NULL,
	"is_otc" boolean DEFAULT false NOT NULL,
	"is_herbal_supplement" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "medication_reconciliations" (
	"id" serial PRIMARY KEY NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"org_id" integer,
	"branch_id" integer,
	"reconciliation_type" varchar(20) DEFAULT 'admission' NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"pharmacist_id" integer,
	"pharmacist_name" varchar(200),
	"pharmacist_reviewed_at" timestamp with time zone,
	"doctor_id" integer,
	"doctor_name" varchar(200),
	"doctor_approved_at" timestamp with time zone,
	"doctor_sign_off_at" timestamp with time zone,
	"from_ward_id" integer,
	"to_ward_id" integer,
	"discharge_med_list" jsonb,
	"discharge_counselling_done" boolean DEFAULT false NOT NULL,
	"discharge_counselling_notes" text,
	"language" varchar(10) DEFAULT 'en' NOT NULL,
	"notes" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "reconciliation_discrepancies" (
	"id" serial PRIMARY KEY NOT NULL,
	"reconciliation_id" integer NOT NULL,
	"home_medication_id" integer,
	"hospital_order_id" integer,
	"discrepancy_type" varchar(30) NOT NULL,
	"severity" varchar(10) DEFAULT 'yellow' NOT NULL,
	"description" text NOT NULL,
	"drug_name" varchar(255),
	"home_dose" varchar(100),
	"hospital_dose" varchar(100),
	"home_frequency" varchar(50),
	"hospital_frequency" varchar(50),
	"status" varchar(20) DEFAULT 'flagged' NOT NULL,
	"reviewed_by_pharmacist" varchar(200),
	"pharmacist_review_at" timestamp with time zone,
	"pharmacist_notes" text,
	"resolved_by_doctor" varchar(200),
	"doctor_resolution_at" timestamp with time zone,
	"resolution_action" varchar(30),
	"resolution_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bill_non_payables" (
	"id" serial PRIMARY KEY NOT NULL,
	"bill_id" integer NOT NULL,
	"bill_item_id" integer,
	"admission_id" integer NOT NULL,
	"branch_id" integer NOT NULL,
	"item_name" varchar(255) NOT NULL,
	"amount" real DEFAULT 0 NOT NULL,
	"reason" varchar(255) NOT NULL,
	"reason_category" varchar(30) DEFAULT 'exclusion' NOT NULL,
	"tpa_rule_id" integer,
	"is_disputed" boolean DEFAULT false NOT NULL,
	"dispute_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "insurance_bill_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"bill_id" integer NOT NULL,
	"admission_id" integer NOT NULL,
	"charge_date" timestamp with time zone DEFAULT now() NOT NULL,
	"charge_source" varchar(30) DEFAULT 'billing' NOT NULL,
	"source_reference_id" integer,
	"item_category" varchar(30) DEFAULT 'general' NOT NULL,
	"item_code" varchar(30),
	"item_name" varchar(255) NOT NULL,
	"quantity" real DEFAULT 1 NOT NULL,
	"unit_rate" real DEFAULT 0 NOT NULL,
	"gross_amount" real DEFAULT 0 NOT NULL,
	"tpa_rate" real,
	"tpa_payable" real DEFAULT 0 NOT NULL,
	"patient_payable" real DEFAULT 0 NOT NULL,
	"copay_amount" real DEFAULT 0 NOT NULL,
	"is_excluded" boolean DEFAULT false NOT NULL,
	"exclusion_reason" varchar(255),
	"is_package_item" boolean DEFAULT false NOT NULL,
	"package_group_id" integer,
	"is_room_charge" boolean DEFAULT false NOT NULL,
	"room_upgrade_excess" real DEFAULT 0 NOT NULL,
	"is_implant" boolean DEFAULT false NOT NULL,
	"payable_classification" varchar(20) DEFAULT 'tpa_payable' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "insurance_bills" (
	"id" serial PRIMARY KEY NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"branch_id" integer NOT NULL,
	"bill_number" varchar(30) NOT NULL,
	"bill_type" varchar(20) DEFAULT 'interim' NOT NULL,
	"billing_mode" varchar(20) DEFAULT 'cashless' NOT NULL,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"parent_bill_id" integer,
	"preauth_id" integer,
	"insurance_profile_id" integer,
	"tpa_id" integer,
	"policy_number" varchar(50),
	"approved_amount" real DEFAULT 0,
	"total_billed_amount" real DEFAULT 0 NOT NULL,
	"tpa_payable_amount" real DEFAULT 0 NOT NULL,
	"patient_payable_amount" real DEFAULT 0 NOT NULL,
	"copay_amount" real DEFAULT 0 NOT NULL,
	"excluded_amount" real DEFAULT 0 NOT NULL,
	"room_upgrade_amount" real DEFAULT 0 NOT NULL,
	"package_savings_amount" real DEFAULT 0 NOT NULL,
	"shortfall_amount" real DEFAULT 0 NOT NULL,
	"settlement_amount" real DEFAULT 0,
	"change_log" jsonb,
	"notes" text,
	"generated_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"created_by" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "insurance_bills_bill_number_unique" UNIQUE("bill_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "package_billing_groups" (
	"id" serial PRIMARY KEY NOT NULL,
	"bill_id" integer NOT NULL,
	"admission_id" integer NOT NULL,
	"package_code" varchar(50),
	"package_name" varchar(255) NOT NULL,
	"procedure_rate_id" integer,
	"package_rate" real DEFAULT 0 NOT NULL,
	"actual_charges_total" real DEFAULT 0 NOT NULL,
	"package_savings" real DEFAULT 0 NOT NULL,
	"excess_over_package" real DEFAULT 0 NOT NULL,
	"includes_room" boolean DEFAULT false NOT NULL,
	"includes_pharmacy" boolean DEFAULT false NOT NULL,
	"includes_consumables" boolean DEFAULT false NOT NULL,
	"includes_doctor_fee" boolean DEFAULT false NOT NULL,
	"max_stay_days" integer,
	"implants_billed_separately" boolean DEFAULT true NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "preauth_approvals" (
	"id" serial PRIMARY KEY NOT NULL,
	"preauth_id" integer NOT NULL,
	"approval_type" varchar(20) DEFAULT 'full' NOT NULL,
	"approved_amount" real DEFAULT 0 NOT NULL,
	"approved_items" jsonb,
	"approval_number" varchar(50),
	"approval_letter_url" varchar(500),
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"remarks" text,
	"recorded_by" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "preauth_documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"preauth_id" integer NOT NULL,
	"document_name" varchar(200) NOT NULL,
	"document_type" varchar(50) DEFAULT 'other' NOT NULL,
	"file_url" varchar(500),
	"version" integer DEFAULT 1 NOT NULL,
	"is_submitted_to_tpa" boolean DEFAULT false NOT NULL,
	"submitted_at" timestamp with time zone,
	"replaced_by_doc_id" integer,
	"uploaded_by" varchar(100),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "preauth_queries" (
	"id" serial PRIMARY KEY NOT NULL,
	"preauth_id" integer NOT NULL,
	"query_text" text NOT NULL,
	"query_from" varchar(20) DEFAULT 'tpa' NOT NULL,
	"query_date" timestamp with time zone DEFAULT now() NOT NULL,
	"response_deadline" timestamp with time zone,
	"response_text" text,
	"response_date" timestamp with time zone,
	"responded_by" varchar(100),
	"attachments" jsonb,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "preauth_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"preauth_number" varchar(30) NOT NULL,
	"admission_id" integer,
	"patient_id" integer NOT NULL,
	"doctor_id" integer,
	"branch_id" integer NOT NULL,
	"tpa_id" integer,
	"policy_number" varchar(50),
	"insurance_card_number" varchar(50),
	"request_type" varchar(20) DEFAULT 'initial' NOT NULL,
	"admission_type" varchar(20) DEFAULT 'planned' NOT NULL,
	"status" varchar(30) DEFAULT 'draft' NOT NULL,
	"diagnosis_codes" jsonb,
	"procedures" jsonb,
	"estimated_cost" real DEFAULT 0,
	"room_type" varchar(30),
	"room_charges_per_day" real DEFAULT 0,
	"expected_los" integer DEFAULT 1,
	"documents_checklist" jsonb,
	"submission_mode" varchar(20),
	"submitted_at" timestamp with time zone,
	"submitted_by" varchar(100),
	"tat_deadline" timestamp with time zone,
	"parent_preauth_id" integer,
	"denial_reason" text,
	"denial_category" varchar(50),
	"appeal_notes" text,
	"notes" text,
	"status_log" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "preauth_requests_preauth_number_unique" UNIQUE("preauth_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cghs_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"patient_id" integer NOT NULL,
	"admission_id" integer,
	"scheme_id" integer,
	"cghs_card_number" varchar(30) NOT NULL,
	"beneficiary_name" varchar(200),
	"beneficiary_type" varchar(30),
	"pay_level" integer,
	"ward_entitlement" varchar(30),
	"verification_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"verified_at" timestamp with time zone,
	"treatment_type" varchar(50),
	"cghs_rate_applied" real DEFAULT 0,
	"total_billed_amount" real DEFAULT 0,
	"cghs_payable_amount" real DEFAULT 0,
	"patient_payable_amount" real DEFAULT 0,
	"claim_form_number" varchar(50),
	"claim_status" varchar(30) DEFAULT 'not_submitted' NOT NULL,
	"claim_submitted_at" timestamp with time zone,
	"claim_approved_at" timestamp with time zone,
	"claim_paid_at" timestamp with time zone,
	"claim_paid_amount" real DEFAULT 0,
	"referral_required" boolean DEFAULT false NOT NULL,
	"referral_number" varchar(50),
	"documents" jsonb,
	"status_log" jsonb,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "echs_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"patient_id" integer NOT NULL,
	"admission_id" integer,
	"scheme_id" integer,
	"echs_card_number" varchar(30) NOT NULL,
	"beneficiary_name" varchar(200),
	"dependent_relation" varchar(30),
	"verification_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"verified_at" timestamp with time zone,
	"procedure_name" varchar(300),
	"estimated_cost" real DEFAULT 0,
	"requires_zo_approval" boolean DEFAULT false NOT NULL,
	"zo_approval_status" varchar(30),
	"zo_approval_date" timestamp with time zone,
	"zo_approval_number" varchar(50),
	"zo_remarks" text,
	"claim_id" varchar(50),
	"claim_status" varchar(30) DEFAULT 'not_submitted' NOT NULL,
	"claim_amount" real DEFAULT 0,
	"claim_submitted_at" timestamp with time zone,
	"claim_approved_at" timestamp with time zone,
	"claim_paid_at" timestamp with time zone,
	"claim_paid_amount" real DEFAULT 0,
	"documents" jsonb,
	"status_log" jsonb,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "government_schemes" (
	"id" serial PRIMARY KEY NOT NULL,
	"scheme_code" varchar(30),
	"scheme_name" varchar(200) NOT NULL,
	"scheme_type" varchar(30) DEFAULT 'PMJAY' NOT NULL,
	"state" varchar(50),
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"empanelment_id" varchar(50),
	"empanelment_valid_upto" timestamp with time zone,
	"api_endpoint" varchar(500),
	"api_status" varchar(20) DEFAULT 'disconnected',
	"portal_url" varchar(500),
	"helpdesk_phone" varchar(20),
	"helpdesk_email" varchar(255),
	"nodal_officer" varchar(200),
	"package_list_url" varchar(500),
	"claim_portal_url" varchar(500),
	"config" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pmjay_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"patient_id" integer NOT NULL,
	"admission_id" integer,
	"scheme_id" integer,
	"pmjay_id" varchar(30) NOT NULL,
	"beneficiary_name" varchar(200),
	"family_id" varchar(30),
	"verification_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"verified_at" timestamp with time zone,
	"biometric_verified" boolean DEFAULT false NOT NULL,
	"hbp_package_code" varchar(30),
	"hbp_package_name" varchar(300),
	"hbp_specialty" varchar(100),
	"package_amount" real DEFAULT 0,
	"pre_auth_id" varchar(50),
	"pre_auth_status" varchar(30) DEFAULT 'not_submitted' NOT NULL,
	"pre_auth_submitted_at" timestamp with time zone,
	"pre_auth_approved_at" timestamp with time zone,
	"pre_auth_amount" real DEFAULT 0,
	"claim_id" varchar(50),
	"claim_status" varchar(30) DEFAULT 'not_submitted' NOT NULL,
	"claim_amount" real DEFAULT 0,
	"claim_submitted_at" timestamp with time zone,
	"claim_approved_at" timestamp with time zone,
	"claim_paid_at" timestamp with time zone,
	"claim_paid_amount" real DEFAULT 0,
	"diagnosis_codes" jsonb,
	"procedure_codes" jsonb,
	"documents" jsonb,
	"status_log" jsonb,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "state_scheme_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"admission_id" integer,
	"scheme_id" integer NOT NULL,
	"scheme_name" varchar(200) NOT NULL,
	"beneficiary_id" varchar(50) NOT NULL,
	"beneficiary_name" varchar(200),
	"verification_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"verified_at" timestamp with time zone,
	"package_code" varchar(30),
	"package_name" varchar(300),
	"package_amount" real DEFAULT 0,
	"pre_auth_id" varchar(50),
	"pre_auth_status" varchar(30) DEFAULT 'not_submitted' NOT NULL,
	"pre_auth_submitted_at" timestamp with time zone,
	"pre_auth_approved_at" timestamp with time zone,
	"pre_auth_amount" real DEFAULT 0,
	"claim_id" varchar(50),
	"claim_status" varchar(30) DEFAULT 'not_submitted' NOT NULL,
	"claim_amount" real DEFAULT 0,
	"claim_submitted_at" timestamp with time zone,
	"claim_approved_at" timestamp with time zone,
	"claim_paid_at" timestamp with time zone,
	"claim_paid_amount" real DEFAULT 0,
	"documents" jsonb,
	"status_log" jsonb,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_trail_tpa" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"entity_type" varchar(30) NOT NULL,
	"entity_id" integer NOT NULL,
	"action" varchar(20) NOT NULL,
	"field_name" varchar(100),
	"old_value" text,
	"new_value" text,
	"change_reason" text,
	"bill_id" integer,
	"preauth_id" integer,
	"admission_id" integer,
	"patient_id" integer,
	"user_id" integer,
	"user_name" varchar(200),
	"ip_address" varchar(50),
	"session_id" integer,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bill_amendments" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"bill_id" integer NOT NULL,
	"amendment_number" varchar(30) NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"reason" text NOT NULL,
	"field_changes" jsonb,
	"requested_by" integer,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" integer,
	"approved_at" timestamp with time zone,
	"rejected_by" integer,
	"rejected_at" timestamp with time zone,
	"rejection_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_amendments_amendment_number_unique" UNIQUE("amendment_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fraud_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"branch_id" integer,
	"alert_number" varchar(30) NOT NULL,
	"alert_type" varchar(40) NOT NULL,
	"severity" varchar(20) DEFAULT 'medium' NOT NULL,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"source" varchar(20) DEFAULT 'automated' NOT NULL,
	"bill_id" integer,
	"preauth_id" integer,
	"admission_id" integer,
	"patient_id" integer,
	"description" text NOT NULL,
	"detected_values" jsonb,
	"rule_details" text,
	"assigned_to" integer,
	"assigned_at" timestamp with time zone,
	"investigation_notes" text,
	"resolution" varchar(30),
	"resolution_notes" text,
	"resolved_by" integer,
	"resolved_at" timestamp with time zone,
	"is_anonymous" boolean DEFAULT false NOT NULL,
	"reported_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fraud_alerts_alert_number_unique" UNIQUE("alert_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "advance_deposit_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"admission_type" varchar(30) NOT NULL,
	"deposit_type" varchar(30) NOT NULL,
	"fixed_amount" numeric(12, 2),
	"percentage" numeric(5, 2),
	"minimum_deposit" numeric(12, 2) DEFAULT '0' NOT NULL,
	"top_up_trigger_percent" numeric(5, 2) DEFAULT '80',
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "doctor_consultation_rates" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"doctor_id" integer NOT NULL,
	"visit_type" varchar(30) NOT NULL,
	"patient_category" varchar(30) DEFAULT 'general' NOT NULL,
	"rate" numeric(12, 2) DEFAULT '0' NOT NULL,
	"valid_from" date DEFAULT now() NOT NULL,
	"valid_to" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "health_checkup_packages" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"package_name" varchar(300) NOT NULL,
	"package_code" varchar(30) NOT NULL,
	"description" text,
	"included_services" jsonb,
	"package_rate" numeric(12, 2) DEFAULT '0' NOT NULL,
	"valid_for_days" integer DEFAULT 365,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "patient_category_rates" (
	"id" serial PRIMARY KEY NOT NULL,
	"service_rate_id" integer NOT NULL,
	"patient_category" varchar(30) NOT NULL,
	"rate" numeric(12, 2) DEFAULT '0' NOT NULL,
	"discount_percent" numeric(5, 2) DEFAULT '0',
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_gate_overrides" (
	"id" serial PRIMARY KEY NOT NULL,
	"service_type" varchar(50) NOT NULL,
	"service_id" integer NOT NULL,
	"overridden_by" integer NOT NULL,
	"override_reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "service_categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"name" varchar(200) NOT NULL,
	"department" varchar(50) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "service_rate_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"service_rate_id" integer NOT NULL,
	"old_rate" numeric(12, 2) NOT NULL,
	"new_rate" numeric(12, 2) NOT NULL,
	"changed_by" integer,
	"change_reason" text,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "service_rate_master" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"service_code" varchar(30) NOT NULL,
	"service_name" varchar(300) NOT NULL,
	"service_category_id" integer,
	"department" varchar(50) NOT NULL,
	"service_type" varchar(50) NOT NULL,
	"base_rate" numeric(12, 2) DEFAULT '0' NOT NULL,
	"is_gst_applicable" boolean DEFAULT false NOT NULL,
	"gst_rate" numeric(5, 2) DEFAULT '0',
	"gst_hsn_code" varchar(20),
	"is_active" boolean DEFAULT true NOT NULL,
	"effective_from" date DEFAULT now() NOT NULL,
	"effective_to" date,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "surgery_advance_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"procedure_name" varchar(300) NOT NULL,
	"icd10_code" varchar(20),
	"cpt_code" varchar(20),
	"advance_percent" numeric(5, 2) DEFAULT '50' NOT NULL,
	"minimum_advance" numeric(12, 2) DEFAULT '0' NOT NULL,
	"cancellation_policy" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tax_configuration" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"service_category" varchar(100) NOT NULL,
	"is_exempt" boolean DEFAULT true NOT NULL,
	"gst_rate" numeric(5, 2) DEFAULT '0',
	"hsn_sac_code" varchar(20),
	"effective_from" date DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "appointment_bills" (
	"id" serial PRIMARY KEY NOT NULL,
	"bill_id" integer NOT NULL,
	"appointment_id" integer NOT NULL,
	"doctor_id" integer NOT NULL,
	"visit_type" varchar(30) DEFAULT 'new' NOT NULL,
	"consultation_rate" numeric(12, 2) DEFAULT '0' NOT NULL,
	"is_review_waived" boolean DEFAULT false NOT NULL,
	"review_waive_reason" text,
	"payment_deadline" timestamp with time zone,
	"review_window_days" integer DEFAULT 7,
	"cancellation_refund_percent" integer,
	"refund_receipt_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "billing_counters" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"counter_name" varchar(100) NOT NULL,
	"counter_type" varchar(30) NOT NULL,
	"location" varchar(200),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cash_denominations" (
	"id" serial PRIMARY KEY NOT NULL,
	"receipt_id" integer NOT NULL,
	"denomination" integer NOT NULL,
	"count" integer NOT NULL,
	"amount" numeric(12, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "cash_shifts" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"counter_id" integer NOT NULL,
	"cashier_id" integer NOT NULL,
	"shift_date" date NOT NULL,
	"status" varchar(30) DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"reconciled_at" timestamp with time zone,
	"opening_cash" numeric(12, 2) DEFAULT '0' NOT NULL,
	"opening_denominations" jsonb,
	"total_cash" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_upi" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_card" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_other" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_refunds" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total_collection" numeric(12, 2) DEFAULT '0' NOT NULL,
	"receipt_count" integer DEFAULT 0 NOT NULL,
	"expected_cash" numeric(12, 2) DEFAULT '0',
	"actual_cash" numeric(12, 2) DEFAULT '0',
	"closing_denominations" jsonb,
	"variance" numeric(12, 2) DEFAULT '0',
	"variance_threshold" numeric(12, 2) DEFAULT '50' NOT NULL,
	"requires_supervisor_approval" boolean DEFAULT false NOT NULL,
	"supervisor_id" integer,
	"supervisor_notes" text,
	"closing_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "concession_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"entity_id" integer,
	"bill_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"concession_type" varchar(30) DEFAULT 'bill_level' NOT NULL,
	"line_item_index" integer,
	"requested_amount" numeric(12, 2) NOT NULL,
	"requested_percent" numeric(5, 2),
	"justification" text NOT NULL,
	"status" varchar(30) DEFAULT 'pending' NOT NULL,
	"requested_by" integer,
	"requested_by_role" varchar(50),
	"approved_by" integer,
	"approved_at" timestamp with time zone,
	"rejected_by" integer,
	"rejected_at" timestamp with time zone,
	"rejection_reason" text,
	"approval_comment" text,
	"auto_approved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "health_checkup_bills" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"bill_id" integer NOT NULL,
	"package_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"services_unlocked" jsonb NOT NULL,
	"report_status" varchar(30) DEFAULT 'pending' NOT NULL,
	"report_generated_at" timestamp with time zone,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"completion_percentage" integer DEFAULT 0 NOT NULL,
	"total_services" integer DEFAULT 0 NOT NULL,
	"completed_services" integer DEFAULT 0 NOT NULL,
	"package_name" varchar(300) NOT NULL,
	"package_rate" numeric(12, 2) DEFAULT '0' NOT NULL,
	"individual_total" numeric(12, 2) DEFAULT '0' NOT NULL,
	"savings" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "opd_payment_waivers" (
	"id" serial PRIMARY KEY NOT NULL,
	"appointment_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"waiver_type" varchar(40) NOT NULL,
	"waived_by" integer,
	"waiver_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "patient_bills" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"entity_id" integer,
	"bill_number" varchar(40) NOT NULL,
	"patient_id" integer NOT NULL,
	"visit_id" integer,
	"admission_id" integer,
	"bill_type" varchar(30) NOT NULL,
	"bill_date" timestamp with time zone DEFAULT now() NOT NULL,
	"patient_category" varchar(30) DEFAULT 'general' NOT NULL,
	"items" jsonb NOT NULL,
	"subtotal" numeric(12, 2) DEFAULT '0' NOT NULL,
	"discount_amount" numeric(12, 2) DEFAULT '0',
	"concession_amount" numeric(12, 2) DEFAULT '0',
	"taxable_amount" numeric(12, 2) DEFAULT '0',
	"gst_amount" numeric(12, 2) DEFAULT '0',
	"net_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"amount_paid" numeric(12, 2) DEFAULT '0',
	"balance_due" numeric(12, 2) DEFAULT '0',
	"payment_status" varchar(30) DEFAULT 'pending' NOT NULL,
	"insurance_profile_id" integer,
	"tpa_id" integer,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_updated_by" integer,
	"last_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_cancelled" boolean DEFAULT false NOT NULL,
	"cancellation_reason" text,
	"cancellation_category" varchar(30),
	"cancelled_by" integer,
	"cancelled_at" timestamp with time zone,
	"is_draft" boolean DEFAULT false NOT NULL,
	"concession_reason" varchar(100),
	"concession_approved_by" integer,
	"concession_status" varchar(20),
	"doctor_id" integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_exceptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"patient_id" integer NOT NULL,
	"bill_id" integer,
	"exception_type" varchar(50) NOT NULL,
	"reason" text NOT NULL,
	"amount" numeric(12, 2),
	"deadline" timestamp with time zone NOT NULL,
	"status" varchar(30) DEFAULT 'active' NOT NULL,
	"granted_by" integer,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"payment_received_at" timestamp with time zone,
	"payment_receipt_id" integer,
	"extended_deadline" timestamp with time zone,
	"extended_by" integer,
	"extended_reason" text,
	"written_off_by" integer,
	"written_off_at" timestamp with time zone,
	"written_off_reason" text,
	"escalated_at" timestamp with time zone,
	"follow_up_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_gate_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"service_type" varchar(50) NOT NULL,
	"service_id" varchar(50) NOT NULL,
	"patient_id" integer,
	"bill_id" integer,
	"check_timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"access_granted" boolean NOT NULL,
	"payment_status" varchar(30),
	"checked_by" integer,
	"override_granted" boolean DEFAULT false NOT NULL,
	"override_by" integer,
	"override_reason" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_receipts" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"entity_id" integer,
	"receipt_number" varchar(40) NOT NULL,
	"bill_id" integer,
	"patient_id" integer NOT NULL,
	"receipt_date" timestamp with time zone DEFAULT now() NOT NULL,
	"payment_mode" varchar(30) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"payment_reference" varchar(100),
	"bank_name" varchar(100),
	"upi_id" varchar(100),
	"card_last_4" varchar(4),
	"pos_terminal_id" varchar(30),
	"cashier_id" integer,
	"counter_id" integer,
	"shift_id" integer,
	"is_advance_payment" boolean DEFAULT false NOT NULL,
	"advance_deposit_id" integer,
	"notes" text,
	"is_cancelled" boolean DEFAULT false NOT NULL,
	"cancellation_reason" text,
	"cancelled_by" integer,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "radiology_order_bills" (
	"id" serial PRIMARY KEY NOT NULL,
	"bill_id" integer NOT NULL,
	"radiology_order_id" integer,
	"patient_id" integer NOT NULL,
	"prescribed_by" integer,
	"investigations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"slot_blocked" boolean DEFAULT false NOT NULL,
	"slot_datetime" timestamp with time zone,
	"payment_deadline" timestamp with time zone,
	"is_emergency" boolean DEFAULT false NOT NULL,
	"is_ipd" boolean DEFAULT false NOT NULL,
	"admission_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "refund_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"entity_id" integer,
	"refund_number" varchar(40) NOT NULL,
	"bill_id" integer,
	"patient_id" integer NOT NULL,
	"refund_reason" varchar(50) NOT NULL,
	"refund_amount" numeric(12, 2) NOT NULL,
	"description" text,
	"status" varchar(30) DEFAULT 'pending' NOT NULL,
	"requested_by" integer,
	"approved_by" integer,
	"approved_at" timestamp with time zone,
	"rejected_by" integer,
	"rejected_at" timestamp with time zone,
	"rejection_reason" text,
	"refund_mode" varchar(30),
	"bank_account_name" varchar(200),
	"bank_account_number" varchar(50),
	"bank_ifsc" varchar(20),
	"utr_number" varchar(100),
	"cheque_number" varchar(30),
	"processed_by" integer,
	"processed_at" timestamp with time zone,
	"collected_at" timestamp with time zone,
	"patient_acknowledgement" boolean DEFAULT false,
	"unclaimed_since" timestamp with time zone,
	"reminder_sent_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"written_off_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bed_blocking_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"patient_id" integer NOT NULL,
	"bed_id" integer NOT NULL,
	"admission_type" varchar(30) DEFAULT 'general' NOT NULL,
	"expected_admission_date" timestamp with time zone,
	"cost_estimate" numeric(12, 2) DEFAULT '0' NOT NULL,
	"advance_required" numeric(12, 2) DEFAULT '0' NOT NULL,
	"advance_collected" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" varchar(30) DEFAULT 'PENDING_PAYMENT' NOT NULL,
	"expires_at" timestamp with time zone,
	"notes" text,
	"created_by" integer,
	"cancelled_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipd_advance_deposits" (
	"id" serial PRIMARY KEY NOT NULL,
	"deposit_number" varchar(40) NOT NULL,
	"patient_id" integer NOT NULL,
	"admission_id" integer,
	"bed_blocking_id" integer,
	"deposit_type" varchar(30) DEFAULT 'admission' NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"payment_mode" varchar(30) DEFAULT 'cash' NOT NULL,
	"payment_reference" varchar(100),
	"receipt_id" integer,
	"notes" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipd_deposit_ledger" (
	"id" serial PRIMARY KEY NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"deposit_id" integer,
	"entry_type" varchar(30) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"running_balance" numeric(12, 2) NOT NULL,
	"description" text,
	"reference_type" varchar(30),
	"reference_id" integer,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipd_refunds" (
	"id" serial PRIMARY KEY NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"refund_amount" numeric(12, 2) NOT NULL,
	"refund_mode" varchar(30),
	"refund_reference" varchar(100),
	"status" varchar(30) DEFAULT 'requested' NOT NULL,
	"reason" text,
	"requested_by" integer,
	"approved_by" integer,
	"processed_by" integer,
	"approved_at" timestamp with time zone,
	"processed_at" timestamp with time zone,
	"collected_at" timestamp with time zone,
	"unclaimed_after" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipd_running_bills" (
	"id" serial PRIMARY KEY NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"charge_category" varchar(50) NOT NULL,
	"description" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"unit_rate" numeric(12, 2) NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"charge_date" timestamp with time zone DEFAULT now() NOT NULL,
	"department_name" varchar(100),
	"ordered_by" integer,
	"is_final_billed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ipd_utilization_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"admission_id" integer NOT NULL,
	"patient_id" integer NOT NULL,
	"alert_type" varchar(30) NOT NULL,
	"utilization_percent" integer NOT NULL,
	"deposit_balance" numeric(12, 2) NOT NULL,
	"running_bill_total" numeric(12, 2) NOT NULL,
	"message" text,
	"acknowledged" boolean DEFAULT false NOT NULL,
	"acknowledged_by" integer,
	"acknowledged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "report_schedules" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"report_type" varchar(60) NOT NULL,
	"report_name" varchar(120) NOT NULL,
	"frequency" varchar(20) DEFAULT 'daily' NOT NULL,
	"recipient_emails" jsonb NOT NULL,
	"filters" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_sent_at" timestamp with time zone,
	"next_due_at" timestamp with time zone,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rbac_actions" (
	"id" serial PRIMARY KEY NOT NULL,
	"action_key" varchar(50) NOT NULL,
	"action_name" varchar(100) NOT NULL,
	"action_category" "rbac_action_category" DEFAULT 'read' NOT NULL,
	"display_order" integer DEFAULT 99 NOT NULL,
	CONSTRAINT "rbac_actions_action_key_unique" UNIQUE("action_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rbac_audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" integer,
	"user_id" integer,
	"user_name" varchar(100),
	"role_ids" integer[],
	"module_key" varchar(50),
	"screen_key" varchar(80),
	"tab_key" varchar(80),
	"action_key" varchar(50),
	"result" "rbac_audit_result" NOT NULL,
	"deny_reason" varchar(200),
	"ip_address" varchar(45),
	"user_agent" varchar(300),
	"api_endpoint" varchar(200),
	"http_method" varchar(10),
	"branch_id" integer,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rbac_modules" (
	"id" serial PRIMARY KEY NOT NULL,
	"module_key" varchar(50) NOT NULL,
	"module_name" varchar(100) NOT NULL,
	"icon" varchar(10),
	"description" text,
	"display_order" integer DEFAULT 99 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rbac_modules_module_key_unique" UNIQUE("module_key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "permissions" (
	"id" serial PRIMARY KEY NOT NULL,
	"role_id" integer NOT NULL,
	"module_id" integer NOT NULL,
	"screen_id" integer,
	"tab_id" integer,
	"action_id" integer NOT NULL,
	"is_allowed" boolean DEFAULT true NOT NULL,
	"conditions" jsonb,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"role_key" varchar(80) NOT NULL,
	"role_name" varchar(100) NOT NULL,
	"description" text,
	"parent_role_id" integer,
	"is_system_role" boolean DEFAULT false NOT NULL,
	"color" varchar(20) DEFAULT '#6B7280' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rbac_screens" (
	"id" serial PRIMARY KEY NOT NULL,
	"module_id" integer NOT NULL,
	"screen_key" varchar(80) NOT NULL,
	"screen_name" varchar(100) NOT NULL,
	"route_path" varchar(200),
	"description" text,
	"display_order" integer DEFAULT 99 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rbac_tabs" (
	"id" serial PRIMARY KEY NOT NULL,
	"screen_id" integer NOT NULL,
	"tab_key" varchar(80) NOT NULL,
	"tab_name" varchar(100) NOT NULL,
	"description" text,
	"display_order" integer DEFAULT 99 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"role_id" integer NOT NULL,
	"org_id" integer DEFAULT 1 NOT NULL,
	"branch_id" integer,
	"branch_ids" integer[],
	"is_primary" boolean DEFAULT false NOT NULL,
	"assigned_by" integer,
	"valid_from" date DEFAULT now() NOT NULL,
	"valid_until" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "branding_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"scope" varchar(20) NOT NULL,
	"scope_id" integer,
	"spec" jsonb NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"updated_by" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "webhook_default_views" (
	"org_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"sub_sort" text,
	"min_mb" text DEFAULT '' NOT NULL,
	"min_rows" text DEFAULT '' NOT NULL,
	"sub_url_query" text DEFAULT '' NOT NULL,
	"page_size" integer DEFAULT 25 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_default_views_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"visibility" varchar(20) DEFAULT 'branch',
	"account_name" varchar(200) NOT NULL,
	"account_code" varchar(50),
	"account_type" varchar(50),
	"account_category" varchar(50),
	"industry" varchar(100),
	"sub_industry" varchar(100),
	"no_of_beds" integer,
	"no_of_employees" integer,
	"annual_revenue" numeric(15, 2),
	"organisation_size" varchar(20),
	"address_line1" varchar(300),
	"address_line2" varchar(300),
	"city" varchar(100),
	"state" varchar(100),
	"pincode" varchar(10),
	"country" varchar(100) DEFAULT 'India',
	"latitude" numeric(10, 8),
	"longitude" numeric(11, 8),
	"primary_phone" varchar(20),
	"secondary_phone" varchar(20),
	"primary_email" varchar(200),
	"website" varchar(300),
	"whatsapp_number" varchar(20),
	"gstin" varchar(20),
	"pan_number" varchar(20),
	"cin_number" varchar(30),
	"registration_number" varchar(50),
	"account_status" varchar(30) DEFAULT 'active',
	"account_rating" varchar(20),
	"assigned_to" integer,
	"assigned_team" integer,
	"hmis_org_id" integer,
	"lead_source" varchar(50),
	"source_detail" varchar(200),
	"linkedin_url" varchar(300),
	"facebook_url" varchar(300),
	"is_key_account" boolean DEFAULT false,
	"do_not_contact" boolean DEFAULT false,
	"do_not_email" boolean DEFAULT false,
	"duplicate_of" integer,
	"ai_health_score" integer,
	"ai_churn_risk" varchar(20),
	"ai_upsell_flag" boolean DEFAULT false,
	"ai_last_computed" timestamp with time zone,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	"deleted_at" timestamp with time zone,
	CONSTRAINT "crm_accounts_account_code_unique" UNIQUE("account_code")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_contacts" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"visibility" varchar(20) DEFAULT 'branch',
	"account_id" integer,
	"salutation" varchar(10),
	"first_name" varchar(100) NOT NULL,
	"last_name" varchar(100),
	"full_name" varchar(200),
	"profile_photo_url" varchar(500),
	"designation" varchar(200),
	"department" varchar(100),
	"role_in_deal" varchar(50),
	"seniority_level" varchar(50),
	"primary_phone" varchar(20),
	"secondary_phone" varchar(20),
	"primary_email" varchar(200),
	"work_email" varchar(200),
	"whatsapp_number" varchar(20),
	"linkedin_url" varchar(300),
	"preferred_contact" varchar(20),
	"best_time_to_call" varchar(50),
	"do_not_contact" boolean DEFAULT false,
	"do_not_email" boolean DEFAULT false,
	"email_opt_in" boolean DEFAULT true,
	"sms_opt_in" boolean DEFAULT true,
	"whatsapp_opt_in" boolean DEFAULT true,
	"contact_status" varchar(30) DEFAULT 'active',
	"assigned_to" integer,
	"is_primary_contact" boolean DEFAULT false,
	"birthday" date,
	"anniversary" date,
	"personal_interests" text,
	"lead_source" varchar(50),
	"source_detail" varchar(200),
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_leads" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"visibility" varchar(20) DEFAULT 'branch',
	"lead_number" varchar(50),
	"lead_name" varchar(200) NOT NULL,
	"company_name" varchar(200),
	"designation" varchar(200),
	"lead_type" varchar(30),
	"phone" varchar(20),
	"email" varchar(200),
	"whatsapp" varchar(20),
	"city" varchar(100),
	"state" varchar(100),
	"lead_source" varchar(50),
	"source_detail" varchar(200),
	"lead_status" varchar(30) DEFAULT 'new',
	"lead_rating" varchar(20),
	"product_interest" varchar(100),
	"estimated_value" numeric(15, 2),
	"assigned_to" integer,
	"assigned_at" timestamp with time zone,
	"is_qualified" boolean DEFAULT false,
	"qualified_by" integer,
	"qualified_at" timestamp with time zone,
	"disqualify_reason" varchar(200),
	"converted_at" timestamp with time zone,
	"converted_account_id" integer,
	"converted_deal_id" integer,
	"converted_by" integer,
	"ai_score" integer,
	"ai_score_reason" text,
	"ai_next_action" varchar(200),
	"campaign_id" integer,
	"description" text,
	"internal_notes" text,
	"next_followup_at" timestamp with time zone,
	"last_contacted_at" timestamp with time zone,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	"deleted_at" timestamp with time zone,
	CONSTRAINT "crm_leads_lead_number_unique" UNIQUE("lead_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_deal_stage_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"deal_id" integer NOT NULL,
	"org_id" integer NOT NULL,
	"from_stage_id" integer,
	"to_stage_id" integer NOT NULL,
	"changed_by" integer,
	"changed_at" timestamp with time zone DEFAULT now(),
	"days_in_prev_stage" integer,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_deals" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"visibility" varchar(20) DEFAULT 'branch',
	"deal_number" varchar(50),
	"account_id" integer NOT NULL,
	"pipeline_id" integer NOT NULL,
	"stage_id" integer NOT NULL,
	"primary_contact_id" integer,
	"converted_from_lead" integer,
	"deal_name" varchar(300) NOT NULL,
	"deal_type" varchar(50),
	"product_interest" varchar(100),
	"modules_interested" jsonb,
	"deal_value" numeric(15, 2),
	"recurring_value" numeric(15, 2),
	"one_time_value" numeric(15, 2),
	"currency" varchar(10) DEFAULT 'INR',
	"billing_frequency" varchar(20),
	"contract_duration_months" integer,
	"probability_pct" integer,
	"forecast_category" varchar(30),
	"weighted_value" numeric(15, 2),
	"expected_close_date" date,
	"actual_close_date" date,
	"next_step_date" date,
	"last_activity_date" timestamp with time zone,
	"deal_status" varchar(30) DEFAULT 'open',
	"won_reason" text,
	"lost_reason" varchar(100),
	"lost_to_competitor" varchar(100),
	"assigned_to" integer NOT NULL,
	"team_id" integer,
	"onboarding_triggered" boolean DEFAULT false,
	"onboarding_id" integer,
	"ai_win_probability" integer,
	"ai_risk_flags" jsonb,
	"ai_next_action" varchar(300),
	"ai_insights" text,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	"deleted_at" timestamp with time zone,
	CONSTRAINT "crm_deals_deal_number_unique" UNIQUE("deal_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_pipeline_stages" (
	"id" serial PRIMARY KEY NOT NULL,
	"pipeline_id" integer NOT NULL,
	"org_id" integer NOT NULL,
	"stage_name" varchar(100) NOT NULL,
	"stage_key" varchar(50) NOT NULL,
	"stage_type" varchar(30),
	"probability_pct" integer DEFAULT 0,
	"display_order" integer NOT NULL,
	"color" varchar(20) DEFAULT '#6B7280',
	"expected_duration_days" integer,
	"is_active" boolean DEFAULT true,
	"auto_create_task" boolean DEFAULT false,
	"auto_task_title" varchar(200),
	"auto_task_due_days" integer,
	"auto_send_email" boolean DEFAULT false,
	"auto_email_template_id" integer,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_pipelines" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"pipeline_name" varchar(100) NOT NULL,
	"pipeline_type" varchar(50),
	"description" text,
	"currency" varchar(10) DEFAULT 'INR',
	"is_default" boolean DEFAULT false,
	"display_order" integer DEFAULT 1,
	"is_active" boolean DEFAULT true,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_activities" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"lead_id" integer,
	"account_id" integer,
	"contact_id" integer,
	"deal_id" integer,
	"activity_type" varchar(50) NOT NULL,
	"activity_status" varchar(30) DEFAULT 'completed',
	"subject" varchar(300),
	"description" text,
	"outcome" varchar(100),
	"next_step" text,
	"due_date" timestamp with time zone,
	"reminder_at" timestamp with time zone,
	"is_task" boolean DEFAULT false,
	"task_priority" varchar(20),
	"completed_at" timestamp with time zone,
	"call_duration_mins" integer,
	"call_direction" varchar(20),
	"call_recording_url" varchar(500),
	"meeting_location" varchar(300),
	"meeting_link" varchar(500),
	"attendees" jsonb,
	"meeting_notes" text,
	"ai_meeting_summary" text,
	"email_subject" varchar(300),
	"email_template_id" integer,
	"email_opened" boolean DEFAULT false,
	"email_opened_at" timestamp with time zone,
	"email_clicked" boolean DEFAULT false,
	"assigned_to" integer NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"activity_id" integer,
	"lead_id" integer,
	"account_id" integer,
	"deal_id" integer,
	"contact_id" integer,
	"task_title" varchar(300) NOT NULL,
	"task_description" text,
	"task_type" varchar(50),
	"priority" varchar(20) DEFAULT 'medium',
	"status" varchar(30) DEFAULT 'pending',
	"due_date" timestamp with time zone,
	"reminder_minutes" integer DEFAULT 30,
	"completed_at" timestamp with time zone,
	"completed_notes" text,
	"assigned_to" integer NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_campaign_recipients" (
	"id" serial PRIMARY KEY NOT NULL,
	"campaign_id" integer NOT NULL,
	"org_id" integer NOT NULL,
	"lead_id" integer,
	"contact_id" integer,
	"account_id" integer,
	"email" varchar(200),
	"phone" varchar(20),
	"status" varchar(30) DEFAULT 'pending',
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"clicked_at" timestamp with time zone,
	"reply_content" text,
	"bounce_reason" varchar(200),
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_campaigns" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"campaign_name" varchar(200) NOT NULL,
	"campaign_type" varchar(50),
	"status" varchar(30) DEFAULT 'draft',
	"target_audience" varchar(100),
	"target_segment_id" integer,
	"start_date" timestamp with time zone,
	"end_date" timestamp with time zone,
	"scheduled_at" timestamp with time zone,
	"budget" numeric(12, 2),
	"actual_spend" numeric(12, 2),
	"email_template_id" integer,
	"whatsapp_template" text,
	"sms_template" text,
	"subject_line" varchar(300),
	"total_sent" integer DEFAULT 0,
	"total_delivered" integer DEFAULT 0,
	"total_opened" integer DEFAULT 0,
	"total_clicked" integer DEFAULT 0,
	"total_replied" integer DEFAULT 0,
	"total_unsubscribed" integer DEFAULT 0,
	"total_bounced" integer DEFAULT 0,
	"leads_generated" integer DEFAULT 0,
	"deals_generated" integer DEFAULT 0,
	"revenue_attributed" numeric(15, 2) DEFAULT '0',
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_email_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"template_name" varchar(200) NOT NULL,
	"template_category" varchar(50),
	"subject" varchar(300),
	"body_html" text,
	"body_text" text,
	"variables" jsonb,
	"is_shared" boolean DEFAULT false,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_proposal_line_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"proposal_id" integer NOT NULL,
	"org_id" integer NOT NULL,
	"line_type" varchar(30),
	"item_name" varchar(200) NOT NULL,
	"description" text,
	"quantity" numeric(10, 2) DEFAULT '1',
	"unit" varchar(50),
	"unit_price" numeric(15, 2),
	"discount_pct" numeric(5, 2) DEFAULT '0',
	"total_price" numeric(15, 2),
	"is_recurring" boolean DEFAULT false,
	"billing_frequency" varchar(20),
	"display_order" integer
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_proposals" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"proposal_number" varchar(50),
	"deal_id" integer,
	"account_id" integer NOT NULL,
	"contact_id" integer,
	"proposal_title" varchar(300),
	"proposal_status" varchar(30) DEFAULT 'draft',
	"version_number" integer DEFAULT 1,
	"parent_proposal_id" integer,
	"executive_summary" text,
	"scope_of_work" text,
	"modules_included" jsonb,
	"implementation_plan" text,
	"terms_conditions" text,
	"validity_days" integer DEFAULT 30,
	"subtotal" numeric(15, 2),
	"discount_pct" numeric(5, 2),
	"discount_amount" numeric(15, 2),
	"tax_amount" numeric(15, 2),
	"total_amount" numeric(15, 2),
	"monthly_recurring" numeric(15, 2),
	"annual_recurring" numeric(15, 2),
	"setup_fee" numeric(15, 2),
	"valid_until" date,
	"sent_at" timestamp with time zone,
	"viewed_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"rejected_at" timestamp with time zone,
	"view_count" integer DEFAULT 0,
	"pdf_url" varchar(500),
	"public_link" varchar(500),
	"public_link_token" varchar(100),
	"signature_required" boolean DEFAULT false,
	"signed_by_name" varchar(200),
	"signed_at" timestamp with time zone,
	"signature_ip" varchar(45),
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "crm_proposals_proposal_number_unique" UNIQUE("proposal_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_onboarding_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"onboarding_id" integer NOT NULL,
	"org_id" integer NOT NULL,
	"phase" varchar(50),
	"task_title" varchar(300) NOT NULL,
	"task_description" text,
	"is_mandatory" boolean DEFAULT true,
	"display_order" integer,
	"status" varchar(30) DEFAULT 'pending',
	"assigned_to" integer,
	"due_date" date,
	"completed_at" timestamp with time zone,
	"completed_by" integer,
	"client_action_required" boolean DEFAULT false,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_onboardings" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"onboarding_number" varchar(50),
	"deal_id" integer,
	"account_id" integer NOT NULL,
	"primary_contact_id" integer,
	"hmis_org_id" integer,
	"hmis_org_created" boolean DEFAULT false,
	"hmis_org_created_at" timestamp with time zone,
	"onboarding_status" varchar(30) DEFAULT 'not_started',
	"current_phase" varchar(50),
	"overall_progress_pct" integer DEFAULT 0,
	"kickoff_date" date,
	"target_golive_date" date,
	"actual_golive_date" date,
	"handover_date" date,
	"assigned_to" integer,
	"client_poc_id" integer,
	"sla_days" integer DEFAULT 30,
	"is_delayed" boolean DEFAULT false,
	"delay_reason" text,
	"notes" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "crm_onboardings_onboarding_number_unique" UNIQUE("onboarding_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_account_health_scores" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"account_id" integer NOT NULL,
	"hmis_org_id" integer,
	"usage_score" integer,
	"payment_score" integer,
	"support_score" integer,
	"engagement_score" integer,
	"nps_score" integer,
	"composite_score" integer,
	"score_grade" varchar(5),
	"churn_risk" varchar(20),
	"upsell_opportunity" boolean DEFAULT false,
	"upsell_modules" jsonb,
	"ai_summary" text,
	"trend" varchar(20),
	"computed_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_contracts" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"contract_number" varchar(50),
	"account_id" integer NOT NULL,
	"deal_id" integer,
	"proposal_id" integer,
	"contract_name" varchar(300),
	"contract_type" varchar(50),
	"contract_status" varchar(30) DEFAULT 'active',
	"contract_value" numeric(15, 2),
	"monthly_value" numeric(15, 2),
	"payment_terms" varchar(100),
	"start_date" date,
	"end_date" date,
	"renewal_reminder_days" integer DEFAULT 60,
	"renewal_status" varchar(30),
	"auto_renew" boolean DEFAULT false,
	"contract_pdf_url" varchar(500),
	"signed_copy_url" varchar(500),
	"modules_covered" jsonb,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "crm_contracts_contract_number_unique" UNIQUE("contract_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_partner_referrals" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"partner_id" integer NOT NULL,
	"lead_id" integer,
	"deal_id" integer,
	"account_id" integer,
	"referral_date" date,
	"referral_status" varchar(30) DEFAULT 'pending',
	"deal_value" numeric(15, 2),
	"commission_amount" numeric(15, 2),
	"commission_status" varchar(30) DEFAULT 'pending',
	"commission_paid_at" timestamp with time zone,
	"payment_reference" varchar(100),
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_partners" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"visibility" varchar(20) DEFAULT 'shared',
	"partner_number" varchar(50),
	"partner_name" varchar(200) NOT NULL,
	"partner_type" varchar(50),
	"partner_status" varchar(30) DEFAULT 'active',
	"contact_name" varchar(200),
	"phone" varchar(20),
	"email" varchar(200),
	"whatsapp" varchar(20),
	"city" varchar(100),
	"state" varchar(100),
	"commission_type" varchar(30),
	"commission_pct" numeric(5, 2),
	"commission_fixed" numeric(12, 2),
	"commission_on" varchar(30),
	"bank_name" varchar(100),
	"account_number" varchar(50),
	"ifsc_code" varchar(20),
	"pan_number" varchar(20),
	"total_referrals" integer DEFAULT 0,
	"total_conversions" integer DEFAULT 0,
	"total_commission_earned" numeric(15, 2) DEFAULT '0',
	"total_commission_paid" numeric(15, 2) DEFAULT '0',
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "crm_partners_partner_number_unique" UNIQUE("partner_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"entity_type" varchar(30),
	"entity_id" integer,
	"document_name" varchar(300),
	"document_type" varchar(50),
	"file_url" varchar(500),
	"file_size_kb" integer,
	"mime_type" varchar(100),
	"uploaded_by" integer,
	"uploaded_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_notes" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"entity_type" varchar(30),
	"entity_id" integer NOT NULL,
	"note_text" text NOT NULL,
	"note_type" varchar(30) DEFAULT 'general',
	"is_pinned" boolean DEFAULT false,
	"created_by" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"updated_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_segments" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"segment_name" varchar(200) NOT NULL,
	"segment_type" varchar(30),
	"entity_type" varchar(30),
	"filter_rules" jsonb NOT NULL,
	"member_count" integer DEFAULT 0,
	"last_computed" timestamp with time zone,
	"is_active" boolean DEFAULT true,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_team_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"team_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"org_id" integer NOT NULL,
	"role" varchar(50),
	"joined_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crm_teams" (
	"id" serial PRIMARY KEY NOT NULL,
	"org_id" integer NOT NULL,
	"branch_id" integer,
	"team_name" varchar(100) NOT NULL,
	"team_type" varchar(50),
	"team_lead_id" integer,
	"description" text,
	"is_active" boolean DEFAULT true,
	"created_at" timestamp with time zone DEFAULT now()
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "doctors" ADD CONSTRAINT "doctors_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cases" ADD CONSTRAINT "cases_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_queue" ADD CONSTRAINT "opd_queue_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_queue" ADD CONSTRAINT "opd_queue_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_queue" ADD CONSTRAINT "opd_queue_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_visits" ADD CONSTRAINT "opd_visits_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_visits" ADD CONSTRAINT "opd_visits_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_visits" ADD CONSTRAINT "opd_visits_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_visit_id_opd_visits_id_fk" FOREIGN KEY ("visit_id") REFERENCES "public"."opd_visits"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "prescriptions" ADD CONSTRAINT "prescriptions_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "lab_reports" ADD CONSTRAINT "lab_reports_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "lab_reports" ADD CONSTRAINT "lab_reports_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bills" ADD CONSTRAINT "bills_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "beds" ADD CONSTRAINT "beds_ward_id_wards_id_fk" FOREIGN KEY ("ward_id") REFERENCES "public"."wards"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "beds" ADD CONSTRAINT "beds_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_admissions" ADD CONSTRAINT "ipd_admissions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_admissions" ADD CONSTRAINT "ipd_admissions_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_admissions" ADD CONSTRAINT "ipd_admissions_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_admissions" ADD CONSTRAINT "ipd_admissions_bed_id_beds_id_fk" FOREIGN KEY ("bed_id") REFERENCES "public"."beds"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "wards" ADD CONSTRAINT "wards_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "wards" ADD CONSTRAINT "wards_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "appointments" ADD CONSTRAINT "appointments_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "vitals" ADD CONSTRAINT "vitals_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ot_bookings" ADD CONSTRAINT "ot_bookings_ot_room_id_ot_rooms_id_fk" FOREIGN KEY ("ot_room_id") REFERENCES "public"."ot_rooms"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ot_bookings" ADD CONSTRAINT "ot_bookings_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ot_bookings" ADD CONSTRAINT "ot_bookings_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ot_bookings" ADD CONSTRAINT "ot_bookings_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ot_rooms" ADD CONSTRAINT "ot_rooms_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_billing" ADD CONSTRAINT "path_billing_order_id_path_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."path_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_critical_alerts" ADD CONSTRAINT "path_critical_alerts_result_id_path_results_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."path_results"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_critical_alerts" ADD CONSTRAINT "path_critical_alerts_order_id_path_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."path_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_critical_alerts" ADD CONSTRAINT "path_critical_alerts_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_order_tests" ADD CONSTRAINT "path_order_tests_order_id_path_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."path_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_order_tests" ADD CONSTRAINT "path_order_tests_test_id_path_test_master_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."path_test_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_orders" ADD CONSTRAINT "path_orders_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_orders" ADD CONSTRAINT "path_orders_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_orders" ADD CONSTRAINT "path_orders_case_id_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."cases"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_qc_log" ADD CONSTRAINT "path_qc_log_test_id_path_test_master_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."path_test_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_reference_ranges" ADD CONSTRAINT "path_reference_ranges_test_id_path_test_master_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."path_test_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_reports" ADD CONSTRAINT "path_reports_order_id_path_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."path_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_results" ADD CONSTRAINT "path_results_sample_id_path_samples_id_fk" FOREIGN KEY ("sample_id") REFERENCES "public"."path_samples"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_results" ADD CONSTRAINT "path_results_test_id_path_test_master_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."path_test_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_sample_events" ADD CONSTRAINT "path_sample_events_sample_id_path_samples_id_fk" FOREIGN KEY ("sample_id") REFERENCES "public"."path_samples"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_samples" ADD CONSTRAINT "path_samples_order_id_path_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."path_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "path_tat_config" ADD CONSTRAINT "path_tat_config_test_id_path_test_master_id_fk" FOREIGN KEY ("test_id") REFERENCES "public"."path_test_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_applicants" ADD CONSTRAINT "hr_applicants_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_applicants" ADD CONSTRAINT "hr_applicants_recruitment_id_hr_recruitment_id_fk" FOREIGN KEY ("recruitment_id") REFERENCES "public"."hr_recruitment"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_appraisal_cycles" ADD CONSTRAINT "hr_appraisal_cycles_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_appraisals" ADD CONSTRAINT "hr_appraisals_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_appraisals" ADD CONSTRAINT "hr_appraisals_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_appraisals" ADD CONSTRAINT "hr_appraisals_cycle_id_hr_appraisal_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."hr_appraisal_cycles"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_appraisals" ADD CONSTRAINT "hr_appraisals_peer_reviewer_id_hr_employees_id_fk" FOREIGN KEY ("peer_reviewer_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_attendance" ADD CONSTRAINT "hr_attendance_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_attendance" ADD CONSTRAINT "hr_attendance_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_attendance" ADD CONSTRAINT "hr_attendance_shift_id_hr_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."hr_shifts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_biometric_devices" ADD CONSTRAINT "hr_biometric_devices_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_biometric_devices" ADD CONSTRAINT "hr_biometric_devices_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_biometric_logs" ADD CONSTRAINT "hr_biometric_logs_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_biometric_logs" ADD CONSTRAINT "hr_biometric_logs_device_id_hr_biometric_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."hr_biometric_devices"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_biometric_logs" ADD CONSTRAINT "hr_biometric_logs_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_biometric_logs" ADD CONSTRAINT "hr_biometric_logs_attendance_id_hr_attendance_id_fk" FOREIGN KEY ("attendance_id") REFERENCES "public"."hr_attendance"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_certifications" ADD CONSTRAINT "hr_certifications_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_certifications" ADD CONSTRAINT "hr_certifications_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_clearance_items" ADD CONSTRAINT "hr_clearance_items_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_clearance_items" ADD CONSTRAINT "hr_clearance_items_separation_id_hr_separations_id_fk" FOREIGN KEY ("separation_id") REFERENCES "public"."hr_separations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_compliance_records" ADD CONSTRAINT "hr_compliance_records_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_designations" ADD CONSTRAINT "hr_designations_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_duty_roster" ADD CONSTRAINT "hr_duty_roster_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_duty_roster" ADD CONSTRAINT "hr_duty_roster_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_duty_roster" ADD CONSTRAINT "hr_duty_roster_shift_id_hr_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."hr_shifts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_duty_roster" ADD CONSTRAINT "hr_duty_roster_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_employees" ADD CONSTRAINT "hr_employees_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_employees" ADD CONSTRAINT "hr_employees_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_employees" ADD CONSTRAINT "hr_employees_designation_id_hr_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."hr_designations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_employees" ADD CONSTRAINT "hr_employees_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_fnf_settlements" ADD CONSTRAINT "hr_fnf_settlements_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_fnf_settlements" ADD CONSTRAINT "hr_fnf_settlements_separation_id_hr_separations_id_fk" FOREIGN KEY ("separation_id") REFERENCES "public"."hr_separations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_fnf_settlements" ADD CONSTRAINT "hr_fnf_settlements_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_kras" ADD CONSTRAINT "hr_kras_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_kras" ADD CONSTRAINT "hr_kras_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_kras" ADD CONSTRAINT "hr_kras_cycle_id_hr_appraisal_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."hr_appraisal_cycles"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_leave_types" ADD CONSTRAINT "hr_leave_types_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_leaves" ADD CONSTRAINT "hr_leaves_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_leaves" ADD CONSTRAINT "hr_leaves_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_leaves" ADD CONSTRAINT "hr_leaves_leave_type_id_hr_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."hr_leave_types"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_payroll" ADD CONSTRAINT "hr_payroll_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_payslips" ADD CONSTRAINT "hr_payslips_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_payslips" ADD CONSTRAINT "hr_payslips_payroll_id_hr_payroll_id_fk" FOREIGN KEY ("payroll_id") REFERENCES "public"."hr_payroll"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_payslips" ADD CONSTRAINT "hr_payslips_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_recruitment" ADD CONSTRAINT "hr_recruitment_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_recruitment" ADD CONSTRAINT "hr_recruitment_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_recruitment" ADD CONSTRAINT "hr_recruitment_designation_id_hr_designations_id_fk" FOREIGN KEY ("designation_id") REFERENCES "public"."hr_designations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_roles" ADD CONSTRAINT "hr_roles_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_roles" ADD CONSTRAINT "hr_roles_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_separations" ADD CONSTRAINT "hr_separations_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_separations" ADD CONSTRAINT "hr_separations_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_shifts" ADD CONSTRAINT "hr_shifts_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_training_assignments" ADD CONSTRAINT "hr_training_assignments_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_training_assignments" ADD CONSTRAINT "hr_training_assignments_program_id_hr_training_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."hr_training_programs"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_training_assignments" ADD CONSTRAINT "hr_training_assignments_employee_id_hr_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."hr_employees"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_training_programs" ADD CONSTRAINT "hr_training_programs_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hr_training_programs" ADD CONSTRAINT "hr_training_programs_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "budget_allocations" ADD CONSTRAINT "budget_allocations_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "budget_allocations" ADD CONSTRAINT "budget_allocations_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "budget_revision_requests" ADD CONSTRAINT "budget_revision_requests_allocation_id_budget_allocations_id_fk" FOREIGN KEY ("allocation_id") REFERENCES "public"."budget_allocations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "budget_utilization" ADD CONSTRAINT "budget_utilization_allocation_id_budget_allocations_id_fk" FOREIGN KEY ("allocation_id") REFERENCES "public"."budget_allocations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_comparative_statements" ADD CONSTRAINT "inv_comparative_statements_quotation_id_inv_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."inv_quotations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_comparative_statements" ADD CONSTRAINT "inv_comparative_statements_l1_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("l1_vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_department_returns" ADD CONSTRAINT "inv_department_returns_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_department_returns" ADD CONSTRAINT "inv_department_returns_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_department_returns" ADD CONSTRAINT "inv_department_returns_issue_note_id_inv_issue_notes_id_fk" FOREIGN KEY ("issue_note_id") REFERENCES "public"."inv_issue_notes"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_disposal_notes" ADD CONSTRAINT "inv_disposal_notes_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_grn_items" ADD CONSTRAINT "inv_grn_items_grn_id_inv_grn_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."inv_grn"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_grn_items" ADD CONSTRAINT "inv_grn_items_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_grn" ADD CONSTRAINT "inv_grn_po_id_inv_purchase_orders_id_fk" FOREIGN KEY ("po_id") REFERENCES "public"."inv_purchase_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_grn" ADD CONSTRAINT "inv_grn_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_grn" ADD CONSTRAINT "inv_grn_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_indent_items" ADD CONSTRAINT "inv_indent_items_indent_id_inv_indents_id_fk" FOREIGN KEY ("indent_id") REFERENCES "public"."inv_indents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_indent_items" ADD CONSTRAINT "inv_indent_items_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_indents" ADD CONSTRAINT "inv_indents_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_indents" ADD CONSTRAINT "inv_indents_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_issue_notes" ADD CONSTRAINT "inv_issue_notes_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_issue_notes" ADD CONSTRAINT "inv_issue_notes_department_id_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."departments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_issue_notes" ADD CONSTRAINT "inv_issue_notes_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_itc_tracking" ADD CONSTRAINT "inv_itc_tracking_grn_id_inv_grn_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."inv_grn"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_itc_tracking" ADD CONSTRAINT "inv_itc_tracking_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_itc_tracking" ADD CONSTRAINT "inv_itc_tracking_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_items" ADD CONSTRAINT "inv_items_category_id_inv_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."inv_categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_items" ADD CONSTRAINT "inv_items_sub_category_id_inv_categories_id_fk" FOREIGN KEY ("sub_category_id") REFERENCES "public"."inv_categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_notifications" ADD CONSTRAINT "inv_notifications_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_po_items_hsn" ADD CONSTRAINT "inv_po_items_hsn_po_item_id_inv_po_items_id_fk" FOREIGN KEY ("po_item_id") REFERENCES "public"."inv_po_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_po_items" ADD CONSTRAINT "inv_po_items_po_id_inv_purchase_orders_id_fk" FOREIGN KEY ("po_id") REFERENCES "public"."inv_purchase_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_po_items" ADD CONSTRAINT "inv_po_items_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_purchase_orders" ADD CONSTRAINT "inv_purchase_orders_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_purchase_orders" ADD CONSTRAINT "inv_purchase_orders_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_purchase_orders" ADD CONSTRAINT "inv_purchase_orders_indent_id_inv_indents_id_fk" FOREIGN KEY ("indent_id") REFERENCES "public"."inv_indents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_qr_scan_logs" ADD CONSTRAINT "inv_qr_scan_logs_vendor_qr_batch_id_inv_vendor_qr_batches_id_fk" FOREIGN KEY ("vendor_qr_batch_id") REFERENCES "public"."inv_vendor_qr_batches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_qr_scan_logs" ADD CONSTRAINT "inv_qr_scan_logs_purchase_order_id_inv_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."inv_purchase_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_qr_scan_logs" ADD CONSTRAINT "inv_qr_scan_logs_po_line_item_id_inv_po_items_id_fk" FOREIGN KEY ("po_line_item_id") REFERENCES "public"."inv_po_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_qr_scan_logs" ADD CONSTRAINT "inv_qr_scan_logs_grn_id_inv_grn_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."inv_grn"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_quotation_responses" ADD CONSTRAINT "inv_quotation_responses_quotation_id_inv_quotations_id_fk" FOREIGN KEY ("quotation_id") REFERENCES "public"."inv_quotations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_quotation_responses" ADD CONSTRAINT "inv_quotation_responses_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_rate_contracts" ADD CONSTRAINT "inv_rate_contracts_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_rate_contracts" ADD CONSTRAINT "inv_rate_contracts_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_adjustments" ADD CONSTRAINT "inv_stock_adjustments_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_adjustments" ADD CONSTRAINT "inv_stock_adjustments_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_balance" ADD CONSTRAINT "inv_stock_balance_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_balance" ADD CONSTRAINT "inv_stock_balance_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_ledger" ADD CONSTRAINT "inv_stock_ledger_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_ledger" ADD CONSTRAINT "inv_stock_ledger_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_transfers" ADD CONSTRAINT "inv_stock_transfers_from_branch_id_auth_branches_id_fk" FOREIGN KEY ("from_branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_stock_transfers" ADD CONSTRAINT "inv_stock_transfers_to_branch_id_auth_branches_id_fk" FOREIGN KEY ("to_branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_dispatch_notes" ADD CONSTRAINT "inv_vendor_dispatch_notes_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_dispatch_notes" ADD CONSTRAINT "inv_vendor_dispatch_notes_purchase_order_id_inv_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."inv_purchase_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_items" ADD CONSTRAINT "inv_vendor_items_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_items" ADD CONSTRAINT "inv_vendor_items_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_performance" ADD CONSTRAINT "inv_vendor_performance_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_portal_users" ADD CONSTRAINT "inv_vendor_portal_users_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_qr_batches" ADD CONSTRAINT "inv_vendor_qr_batches_purchase_order_id_inv_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."inv_purchase_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_qr_batches" ADD CONSTRAINT "inv_vendor_qr_batches_po_line_item_id_inv_po_items_id_fk" FOREIGN KEY ("po_line_item_id") REFERENCES "public"."inv_po_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_qr_batches" ADD CONSTRAINT "inv_vendor_qr_batches_vendor_id_inv_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."inv_vendors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_qr_batches" ADD CONSTRAINT "inv_vendor_qr_batches_vendor_portal_user_id_inv_vendor_portal_users_id_fk" FOREIGN KEY ("vendor_portal_user_id") REFERENCES "public"."inv_vendor_portal_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "inv_vendor_qr_batches" ADD CONSTRAINT "inv_vendor_qr_batches_qr_template_id_inv_qr_templates_id_fk" FOREIGN KEY ("qr_template_id") REFERENCES "public"."inv_qr_templates"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_register" ADD CONSTRAINT "narcotic_register_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_register" ADD CONSTRAINT "narcotic_register_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_register" ADD CONSTRAINT "narcotic_register_patient_ref_id_patients_id_fk" FOREIGN KEY ("patient_ref_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_stock_reconciliation" ADD CONSTRAINT "narcotic_stock_reconciliation_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_stock_reconciliation" ADD CONSTRAINT "narcotic_stock_reconciliation_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_variance_alerts" ADD CONSTRAINT "narcotic_variance_alerts_reconciliation_id_narcotic_stock_reconciliation_id_fk" FOREIGN KEY ("reconciliation_id") REFERENCES "public"."narcotic_stock_reconciliation"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_variance_alerts" ADD CONSTRAINT "narcotic_variance_alerts_item_id_inv_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inv_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "narcotic_variance_alerts" ADD CONSTRAINT "narcotic_variance_alerts_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_branch_entity_links" ADD CONSTRAINT "auth_branch_entity_links_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_branch_entity_links" ADD CONSTRAINT "auth_branch_entity_links_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_branch_entity_links" ADD CONSTRAINT "auth_branch_entity_links_entity_id_auth_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."auth_entities"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_branches" ADD CONSTRAINT "auth_branches_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_branches" ADD CONSTRAINT "auth_branches_city_id_geo_cities_id_fk" FOREIGN KEY ("city_id") REFERENCES "public"."geo_cities"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_entities" ADD CONSTRAINT "auth_entities_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_refresh_tokens" ADD CONSTRAINT "auth_refresh_tokens_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_user_entity_roles" ADD CONSTRAINT "auth_user_entity_roles_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_user_entity_roles" ADD CONSTRAINT "auth_user_entity_roles_entity_id_auth_entities_id_fk" FOREIGN KEY ("entity_id") REFERENCES "public"."auth_entities"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_users" ADD CONSTRAINT "auth_users_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "auth_users" ADD CONSTRAINT "auth_users_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "geo_cities" ADD CONSTRAINT "geo_cities_state_id_geo_states_id_fk" FOREIGN KEY ("state_id") REFERENCES "public"."geo_states"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "geo_countries" ADD CONSTRAINT "geo_countries_continent_id_geo_continents_id_fk" FOREIGN KEY ("continent_id") REFERENCES "public"."geo_continents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "geo_states" ADD CONSTRAINT "geo_states_country_id_geo_countries_id_fk" FOREIGN KEY ("country_id") REFERENCES "public"."geo_countries"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_administration_records" ADD CONSTRAINT "medication_administration_records_schedule_id_udd_administration_schedule_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."udd_administration_schedule"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_administration_records" ADD CONSTRAINT "medication_administration_records_order_id_udd_medication_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."udd_medication_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_administration_records" ADD CONSTRAINT "medication_administration_records_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_administration_records" ADD CONSTRAINT "medication_administration_records_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_administration_records" ADD CONSTRAINT "medication_administration_records_administered_by_id_auth_users_id_fk" FOREIGN KEY ("administered_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_administration_records" ADD CONSTRAINT "medication_administration_records_witnessed_by_id_auth_users_id_fk" FOREIGN KEY ("witnessed_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opened_multidose_vials" ADD CONSTRAINT "opened_multidose_vials_drug_id_drug_master_id_fk" FOREIGN KEY ("drug_id") REFERENCES "public"."drug_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opened_multidose_vials" ADD CONSTRAINT "opened_multidose_vials_opened_by_id_auth_users_id_fk" FOREIGN KEY ("opened_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opened_multidose_vials" ADD CONSTRAINT "opened_multidose_vials_linked_patient_id_patients_id_fk" FOREIGN KEY ("linked_patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opened_multidose_vials" ADD CONSTRAINT "opened_multidose_vials_discarded_by_id_auth_users_id_fk" FOREIGN KEY ("discarded_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_administration_schedule" ADD CONSTRAINT "udd_administration_schedule_order_id_udd_medication_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."udd_medication_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_administration_schedule" ADD CONSTRAINT "udd_administration_schedule_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_administration_schedule" ADD CONSTRAINT "udd_administration_schedule_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fill_items" ADD CONSTRAINT "udd_cart_fill_items_cart_fill_id_udd_cart_fills_id_fk" FOREIGN KEY ("cart_fill_id") REFERENCES "public"."udd_cart_fills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fill_items" ADD CONSTRAINT "udd_cart_fill_items_schedule_id_udd_administration_schedule_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."udd_administration_schedule"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fill_items" ADD CONSTRAINT "udd_cart_fill_items_order_id_udd_medication_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."udd_medication_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fill_items" ADD CONSTRAINT "udd_cart_fill_items_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fill_items" ADD CONSTRAINT "udd_cart_fill_items_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fill_items" ADD CONSTRAINT "udd_cart_fill_items_packed_by_id_auth_users_id_fk" FOREIGN KEY ("packed_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fills" ADD CONSTRAINT "udd_cart_fills_ward_id_wards_id_fk" FOREIGN KEY ("ward_id") REFERENCES "public"."wards"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fills" ADD CONSTRAINT "udd_cart_fills_generated_by_id_auth_users_id_fk" FOREIGN KEY ("generated_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fills" ADD CONSTRAINT "udd_cart_fills_verified_by_id_auth_users_id_fk" FOREIGN KEY ("verified_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_cart_fills" ADD CONSTRAINT "udd_cart_fills_second_verified_by_id_auth_users_id_fk" FOREIGN KEY ("second_verified_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_medication_orders" ADD CONSTRAINT "udd_medication_orders_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_medication_orders" ADD CONSTRAINT "udd_medication_orders_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_medication_orders" ADD CONSTRAINT "udd_medication_orders_drug_id_drug_master_id_fk" FOREIGN KEY ("drug_id") REFERENCES "public"."drug_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_medication_orders" ADD CONSTRAINT "udd_medication_orders_ordered_by_id_auth_users_id_fk" FOREIGN KEY ("ordered_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_medication_orders" ADD CONSTRAINT "udd_medication_orders_activated_by_id_auth_users_id_fk" FOREIGN KEY ("activated_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_prn_requests" ADD CONSTRAINT "udd_prn_requests_order_id_udd_medication_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."udd_medication_orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_prn_requests" ADD CONSTRAINT "udd_prn_requests_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_prn_requests" ADD CONSTRAINT "udd_prn_requests_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_prn_requests" ADD CONSTRAINT "udd_prn_requests_requested_by_id_auth_users_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_prn_requests" ADD CONSTRAINT "udd_prn_requests_reviewed_by_id_auth_users_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "udd_prn_requests" ADD CONSTRAINT "udd_prn_requests_dispensed_by_id_auth_users_id_fk" FOREIGN KEY ("dispensed_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "vial_usage_log" ADD CONSTRAINT "vial_usage_log_vial_id_opened_multidose_vials_id_fk" FOREIGN KEY ("vial_id") REFERENCES "public"."opened_multidose_vials"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "vial_usage_log" ADD CONSTRAINT "vial_usage_log_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "vial_usage_log" ADD CONSTRAINT "vial_usage_log_withdrawn_by_id_auth_users_id_fk" FOREIGN KEY ("withdrawn_by_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "home_medications" ADD CONSTRAINT "home_medications_reconciliation_id_medication_reconciliations_id_fk" FOREIGN KEY ("reconciliation_id") REFERENCES "public"."medication_reconciliations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "home_medications" ADD CONSTRAINT "home_medications_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_reconciliations" ADD CONSTRAINT "medication_reconciliations_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_reconciliations" ADD CONSTRAINT "medication_reconciliations_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_reconciliations" ADD CONSTRAINT "medication_reconciliations_pharmacist_id_auth_users_id_fk" FOREIGN KEY ("pharmacist_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "medication_reconciliations" ADD CONSTRAINT "medication_reconciliations_doctor_id_auth_users_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "reconciliation_discrepancies" ADD CONSTRAINT "reconciliation_discrepancies_reconciliation_id_medication_reconciliations_id_fk" FOREIGN KEY ("reconciliation_id") REFERENCES "public"."medication_reconciliations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "reconciliation_discrepancies" ADD CONSTRAINT "reconciliation_discrepancies_home_medication_id_home_medications_id_fk" FOREIGN KEY ("home_medication_id") REFERENCES "public"."home_medications"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_non_payables" ADD CONSTRAINT "bill_non_payables_bill_id_insurance_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."insurance_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_non_payables" ADD CONSTRAINT "bill_non_payables_bill_item_id_insurance_bill_items_id_fk" FOREIGN KEY ("bill_item_id") REFERENCES "public"."insurance_bill_items"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_non_payables" ADD CONSTRAINT "bill_non_payables_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "insurance_bill_items" ADD CONSTRAINT "insurance_bill_items_bill_id_insurance_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."insurance_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "insurance_bills" ADD CONSTRAINT "insurance_bills_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "insurance_bills" ADD CONSTRAINT "insurance_bills_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "insurance_bills" ADD CONSTRAINT "insurance_bills_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "package_billing_groups" ADD CONSTRAINT "package_billing_groups_bill_id_insurance_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."insurance_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "preauth_approvals" ADD CONSTRAINT "preauth_approvals_preauth_id_preauth_requests_id_fk" FOREIGN KEY ("preauth_id") REFERENCES "public"."preauth_requests"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "preauth_documents" ADD CONSTRAINT "preauth_documents_preauth_id_preauth_requests_id_fk" FOREIGN KEY ("preauth_id") REFERENCES "public"."preauth_requests"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "preauth_queries" ADD CONSTRAINT "preauth_queries_preauth_id_preauth_requests_id_fk" FOREIGN KEY ("preauth_id") REFERENCES "public"."preauth_requests"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "preauth_requests" ADD CONSTRAINT "preauth_requests_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "preauth_requests" ADD CONSTRAINT "preauth_requests_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "preauth_requests" ADD CONSTRAINT "preauth_requests_doctor_id_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."doctors"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "preauth_requests" ADD CONSTRAINT "preauth_requests_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cghs_transactions" ADD CONSTRAINT "cghs_transactions_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cghs_transactions" ADD CONSTRAINT "cghs_transactions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cghs_transactions" ADD CONSTRAINT "cghs_transactions_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cghs_transactions" ADD CONSTRAINT "cghs_transactions_scheme_id_government_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."government_schemes"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "echs_transactions" ADD CONSTRAINT "echs_transactions_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "echs_transactions" ADD CONSTRAINT "echs_transactions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "echs_transactions" ADD CONSTRAINT "echs_transactions_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "echs_transactions" ADD CONSTRAINT "echs_transactions_scheme_id_government_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."government_schemes"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "pmjay_transactions" ADD CONSTRAINT "pmjay_transactions_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "pmjay_transactions" ADD CONSTRAINT "pmjay_transactions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "pmjay_transactions" ADD CONSTRAINT "pmjay_transactions_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "pmjay_transactions" ADD CONSTRAINT "pmjay_transactions_scheme_id_government_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."government_schemes"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "state_scheme_transactions" ADD CONSTRAINT "state_scheme_transactions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "state_scheme_transactions" ADD CONSTRAINT "state_scheme_transactions_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "state_scheme_transactions" ADD CONSTRAINT "state_scheme_transactions_scheme_id_government_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."government_schemes"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "audit_trail_tpa" ADD CONSTRAINT "audit_trail_tpa_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "audit_trail_tpa" ADD CONSTRAINT "audit_trail_tpa_bill_id_insurance_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."insurance_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "audit_trail_tpa" ADD CONSTRAINT "audit_trail_tpa_preauth_id_preauth_requests_id_fk" FOREIGN KEY ("preauth_id") REFERENCES "public"."preauth_requests"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "audit_trail_tpa" ADD CONSTRAINT "audit_trail_tpa_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "audit_trail_tpa" ADD CONSTRAINT "audit_trail_tpa_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "audit_trail_tpa" ADD CONSTRAINT "audit_trail_tpa_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_amendments" ADD CONSTRAINT "bill_amendments_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_amendments" ADD CONSTRAINT "bill_amendments_bill_id_insurance_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."insurance_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_amendments" ADD CONSTRAINT "bill_amendments_requested_by_auth_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_amendments" ADD CONSTRAINT "bill_amendments_approved_by_auth_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bill_amendments" ADD CONSTRAINT "bill_amendments_rejected_by_auth_users_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_bill_id_insurance_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."insurance_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_preauth_id_preauth_requests_id_fk" FOREIGN KEY ("preauth_id") REFERENCES "public"."preauth_requests"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_resolved_by_auth_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "fraud_alerts" ADD CONSTRAINT "fraud_alerts_reported_by_auth_users_id_fk" FOREIGN KEY ("reported_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "patient_category_rates" ADD CONSTRAINT "patient_category_rates_service_rate_id_service_rate_master_id_fk" FOREIGN KEY ("service_rate_id") REFERENCES "public"."service_rate_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "service_rate_history" ADD CONSTRAINT "service_rate_history_service_rate_id_service_rate_master_id_fk" FOREIGN KEY ("service_rate_id") REFERENCES "public"."service_rate_master"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "service_rate_master" ADD CONSTRAINT "service_rate_master_service_category_id_service_categories_id_fk" FOREIGN KEY ("service_category_id") REFERENCES "public"."service_categories"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "appointment_bills" ADD CONSTRAINT "appointment_bills_bill_id_patient_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."patient_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "appointment_bills" ADD CONSTRAINT "appointment_bills_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cash_denominations" ADD CONSTRAINT "cash_denominations_receipt_id_payment_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."payment_receipts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "cash_shifts" ADD CONSTRAINT "cash_shifts_counter_id_billing_counters_id_fk" FOREIGN KEY ("counter_id") REFERENCES "public"."billing_counters"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "concession_requests" ADD CONSTRAINT "concession_requests_bill_id_patient_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."patient_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "concession_requests" ADD CONSTRAINT "concession_requests_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "health_checkup_bills" ADD CONSTRAINT "health_checkup_bills_bill_id_patient_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."patient_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "health_checkup_bills" ADD CONSTRAINT "health_checkup_bills_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_payment_waivers" ADD CONSTRAINT "opd_payment_waivers_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "opd_payment_waivers" ADD CONSTRAINT "opd_payment_waivers_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "patient_bills" ADD CONSTRAINT "patient_bills_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "payment_exceptions" ADD CONSTRAINT "payment_exceptions_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "payment_exceptions" ADD CONSTRAINT "payment_exceptions_bill_id_patient_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."patient_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_bill_id_patient_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."patient_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "radiology_order_bills" ADD CONSTRAINT "radiology_order_bills_bill_id_patient_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."patient_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "radiology_order_bills" ADD CONSTRAINT "radiology_order_bills_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_bill_id_patient_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."patient_bills"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bed_blocking_requests" ADD CONSTRAINT "bed_blocking_requests_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "bed_blocking_requests" ADD CONSTRAINT "bed_blocking_requests_bed_id_beds_id_fk" FOREIGN KEY ("bed_id") REFERENCES "public"."beds"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_advance_deposits" ADD CONSTRAINT "ipd_advance_deposits_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_advance_deposits" ADD CONSTRAINT "ipd_advance_deposits_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_advance_deposits" ADD CONSTRAINT "ipd_advance_deposits_bed_blocking_id_bed_blocking_requests_id_fk" FOREIGN KEY ("bed_blocking_id") REFERENCES "public"."bed_blocking_requests"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_advance_deposits" ADD CONSTRAINT "ipd_advance_deposits_receipt_id_payment_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."payment_receipts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_deposit_ledger" ADD CONSTRAINT "ipd_deposit_ledger_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_deposit_ledger" ADD CONSTRAINT "ipd_deposit_ledger_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_deposit_ledger" ADD CONSTRAINT "ipd_deposit_ledger_deposit_id_ipd_advance_deposits_id_fk" FOREIGN KEY ("deposit_id") REFERENCES "public"."ipd_advance_deposits"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_refunds" ADD CONSTRAINT "ipd_refunds_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_refunds" ADD CONSTRAINT "ipd_refunds_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_running_bills" ADD CONSTRAINT "ipd_running_bills_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_running_bills" ADD CONSTRAINT "ipd_running_bills_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_utilization_alerts" ADD CONSTRAINT "ipd_utilization_alerts_admission_id_ipd_admissions_id_fk" FOREIGN KEY ("admission_id") REFERENCES "public"."ipd_admissions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "ipd_utilization_alerts" ADD CONSTRAINT "ipd_utilization_alerts_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "permissions" ADD CONSTRAINT "permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "permissions" ADD CONSTRAINT "permissions_module_id_rbac_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."rbac_modules"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "permissions" ADD CONSTRAINT "permissions_screen_id_rbac_screens_id_fk" FOREIGN KEY ("screen_id") REFERENCES "public"."rbac_screens"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "permissions" ADD CONSTRAINT "permissions_tab_id_rbac_tabs_id_fk" FOREIGN KEY ("tab_id") REFERENCES "public"."rbac_tabs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "permissions" ADD CONSTRAINT "permissions_action_id_rbac_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."rbac_actions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "rbac_screens" ADD CONSTRAINT "rbac_screens_module_id_rbac_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."rbac_modules"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "rbac_tabs" ADD CONSTRAINT "rbac_tabs_screen_id_rbac_screens_id_fk" FOREIGN KEY ("screen_id") REFERENCES "public"."rbac_screens"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_accounts" ADD CONSTRAINT "crm_accounts_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_accounts" ADD CONSTRAINT "crm_accounts_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_accounts" ADD CONSTRAINT "crm_accounts_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_accounts" ADD CONSTRAINT "crm_accounts_hmis_org_id_auth_organizations_id_fk" FOREIGN KEY ("hmis_org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_accounts" ADD CONSTRAINT "crm_accounts_duplicate_of_crm_accounts_id_fk" FOREIGN KEY ("duplicate_of") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_accounts" ADD CONSTRAINT "crm_accounts_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_accounts" ADD CONSTRAINT "crm_accounts_updated_by_auth_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_updated_by_auth_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_qualified_by_auth_users_id_fk" FOREIGN KEY ("qualified_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_converted_by_auth_users_id_fk" FOREIGN KEY ("converted_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_updated_by_auth_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deal_stage_history" ADD CONSTRAINT "crm_deal_stage_history_deal_id_crm_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."crm_deals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deal_stage_history" ADD CONSTRAINT "crm_deal_stage_history_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deal_stage_history" ADD CONSTRAINT "crm_deal_stage_history_from_stage_id_crm_pipeline_stages_id_fk" FOREIGN KEY ("from_stage_id") REFERENCES "public"."crm_pipeline_stages"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deal_stage_history" ADD CONSTRAINT "crm_deal_stage_history_to_stage_id_crm_pipeline_stages_id_fk" FOREIGN KEY ("to_stage_id") REFERENCES "public"."crm_pipeline_stages"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deal_stage_history" ADD CONSTRAINT "crm_deal_stage_history_changed_by_auth_users_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_pipeline_id_crm_pipelines_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."crm_pipelines"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_stage_id_crm_pipeline_stages_id_fk" FOREIGN KEY ("stage_id") REFERENCES "public"."crm_pipeline_stages"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_primary_contact_id_crm_contacts_id_fk" FOREIGN KEY ("primary_contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_converted_from_lead_crm_leads_id_fk" FOREIGN KEY ("converted_from_lead") REFERENCES "public"."crm_leads"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_deals" ADD CONSTRAINT "crm_deals_updated_by_auth_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_pipeline_stages" ADD CONSTRAINT "crm_pipeline_stages_pipeline_id_crm_pipelines_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."crm_pipelines"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_pipeline_stages" ADD CONSTRAINT "crm_pipeline_stages_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_pipelines" ADD CONSTRAINT "crm_pipelines_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_pipelines" ADD CONSTRAINT "crm_pipelines_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_pipelines" ADD CONSTRAINT "crm_pipelines_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_deal_id_crm_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."crm_deals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_activity_id_crm_activities_id_fk" FOREIGN KEY ("activity_id") REFERENCES "public"."crm_activities"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_deal_id_crm_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."crm_deals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaign_recipients" ADD CONSTRAINT "crm_campaign_recipients_campaign_id_crm_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."crm_campaigns"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaign_recipients" ADD CONSTRAINT "crm_campaign_recipients_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaign_recipients" ADD CONSTRAINT "crm_campaign_recipients_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaign_recipients" ADD CONSTRAINT "crm_campaign_recipients_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaign_recipients" ADD CONSTRAINT "crm_campaign_recipients_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaigns" ADD CONSTRAINT "crm_campaigns_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaigns" ADD CONSTRAINT "crm_campaigns_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaigns" ADD CONSTRAINT "crm_campaigns_email_template_id_crm_email_templates_id_fk" FOREIGN KEY ("email_template_id") REFERENCES "public"."crm_email_templates"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_campaigns" ADD CONSTRAINT "crm_campaigns_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_email_templates" ADD CONSTRAINT "crm_email_templates_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_email_templates" ADD CONSTRAINT "crm_email_templates_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_email_templates" ADD CONSTRAINT "crm_email_templates_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposal_line_items" ADD CONSTRAINT "crm_proposal_line_items_proposal_id_crm_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."crm_proposals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposal_line_items" ADD CONSTRAINT "crm_proposal_line_items_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_deal_id_crm_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."crm_deals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_contact_id_crm_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_parent_proposal_id_crm_proposals_id_fk" FOREIGN KEY ("parent_proposal_id") REFERENCES "public"."crm_proposals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_proposals" ADD CONSTRAINT "crm_proposals_updated_by_auth_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboarding_tasks" ADD CONSTRAINT "crm_onboarding_tasks_onboarding_id_crm_onboardings_id_fk" FOREIGN KEY ("onboarding_id") REFERENCES "public"."crm_onboardings"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboarding_tasks" ADD CONSTRAINT "crm_onboarding_tasks_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboarding_tasks" ADD CONSTRAINT "crm_onboarding_tasks_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboarding_tasks" ADD CONSTRAINT "crm_onboarding_tasks_completed_by_auth_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_deal_id_crm_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."crm_deals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_primary_contact_id_crm_contacts_id_fk" FOREIGN KEY ("primary_contact_id") REFERENCES "public"."crm_contacts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_hmis_org_id_auth_organizations_id_fk" FOREIGN KEY ("hmis_org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_assigned_to_auth_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_client_poc_id_crm_contacts_id_fk" FOREIGN KEY ("client_poc_id") REFERENCES "public"."crm_contacts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_onboardings" ADD CONSTRAINT "crm_onboardings_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_account_health_scores" ADD CONSTRAINT "crm_account_health_scores_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_account_health_scores" ADD CONSTRAINT "crm_account_health_scores_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_account_health_scores" ADD CONSTRAINT "crm_account_health_scores_hmis_org_id_auth_organizations_id_fk" FOREIGN KEY ("hmis_org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contracts" ADD CONSTRAINT "crm_contracts_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contracts" ADD CONSTRAINT "crm_contracts_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contracts" ADD CONSTRAINT "crm_contracts_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contracts" ADD CONSTRAINT "crm_contracts_deal_id_crm_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."crm_deals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contracts" ADD CONSTRAINT "crm_contracts_proposal_id_crm_proposals_id_fk" FOREIGN KEY ("proposal_id") REFERENCES "public"."crm_proposals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_contracts" ADD CONSTRAINT "crm_contracts_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partner_referrals" ADD CONSTRAINT "crm_partner_referrals_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partner_referrals" ADD CONSTRAINT "crm_partner_referrals_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partner_referrals" ADD CONSTRAINT "crm_partner_referrals_partner_id_crm_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."crm_partners"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partner_referrals" ADD CONSTRAINT "crm_partner_referrals_lead_id_crm_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partner_referrals" ADD CONSTRAINT "crm_partner_referrals_deal_id_crm_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."crm_deals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partner_referrals" ADD CONSTRAINT "crm_partner_referrals_account_id_crm_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."crm_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partners" ADD CONSTRAINT "crm_partners_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partners" ADD CONSTRAINT "crm_partners_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_partners" ADD CONSTRAINT "crm_partners_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_documents" ADD CONSTRAINT "crm_documents_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_documents" ADD CONSTRAINT "crm_documents_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_documents" ADD CONSTRAINT "crm_documents_uploaded_by_auth_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_notes" ADD CONSTRAINT "crm_notes_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_notes" ADD CONSTRAINT "crm_notes_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_notes" ADD CONSTRAINT "crm_notes_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_segments" ADD CONSTRAINT "crm_segments_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_segments" ADD CONSTRAINT "crm_segments_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_segments" ADD CONSTRAINT "crm_segments_created_by_auth_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_team_members" ADD CONSTRAINT "crm_team_members_team_id_crm_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."crm_teams"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_team_members" ADD CONSTRAINT "crm_team_members_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_team_members" ADD CONSTRAINT "crm_team_members_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_teams" ADD CONSTRAINT "crm_teams_org_id_auth_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."auth_organizations"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_teams" ADD CONSTRAINT "crm_teams_branch_id_auth_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."auth_branches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "crm_teams" ADD CONSTRAINT "crm_teams_team_lead_id_auth_users_id_fk" FOREIGN KEY ("team_lead_id") REFERENCES "public"."auth_users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_qr_scan_logs_qr_uid" ON "inv_qr_scan_logs" USING btree ("qr_uid");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_qr_scan_logs_batch" ON "inv_qr_scan_logs" USING btree ("vendor_qr_batch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_qr_scan_logs_grn" ON "inv_qr_scan_logs" USING btree ("grn_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_qr_templates_org_category" ON "inv_qr_templates" USING btree ("org_id","product_category");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vendor_dispatch_notes_vendor" ON "inv_vendor_dispatch_notes" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vendor_dispatch_notes_po" ON "inv_vendor_dispatch_notes" USING btree ("purchase_order_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vendor_portal_users_vendor" ON "inv_vendor_portal_users" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vendor_portal_users_email" ON "inv_vendor_portal_users" USING btree ("email");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vendor_qr_batches_po" ON "inv_vendor_qr_batches" USING btree ("purchase_order_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vendor_qr_batches_vendor" ON "inv_vendor_qr_batches" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_vendor_qr_batches_uid" ON "inv_vendor_qr_batches" USING btree ("batch_uid");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_register_item_id" ON "narcotic_register" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_register_branch_id" ON "narcotic_register" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_register_batch_no" ON "narcotic_register" USING btree ("batch_no");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_register_transaction_date" ON "narcotic_register" USING btree ("transaction_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_register_transaction_type" ON "narcotic_register" USING btree ("transaction_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_register_item_branch_batch" ON "narcotic_register" USING btree ("item_id","branch_id","batch_no","transaction_date","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_register_date" ON "narcotic_register" USING btree ("transaction_date","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_recon_item_id" ON "narcotic_stock_reconciliation" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_recon_branch_id" ON "narcotic_stock_reconciliation" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_recon_date" ON "narcotic_stock_reconciliation" USING btree ("reconciliation_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_alerts_status" ON "narcotic_variance_alerts" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_alerts_severity" ON "narcotic_variance_alerts" USING btree ("severity");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_narcotic_alerts_recon_id" ON "narcotic_variance_alerts" USING btree ("reconciliation_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "auth_branch_entity_links_uq" ON "auth_branch_entity_links" USING btree ("branch_id","entity_id","service_line");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_branch_entity_links_branch_idx" ON "auth_branch_entity_links" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_branch_entity_links_entity_idx" ON "auth_branch_entity_links" USING btree ("entity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_branch_entity_links_org_idx" ON "auth_branch_entity_links" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "auth_entities_org_short_code_uq" ON "auth_entities" USING btree ("org_id","short_code");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_entities_org_idx" ON "auth_entities" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "auth_user_entity_roles_uq" ON "auth_user_entity_roles" USING btree ("user_id","entity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_user_entity_roles_user_idx" ON "auth_user_entity_roles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_user_entity_roles_entity_idx" ON "auth_user_entity_roles" USING btree ("entity_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_home_meds_recon" ON "home_medications" USING btree ("reconciliation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_home_meds_patient" ON "home_medications" USING btree ("patient_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_med_recon_admission" ON "medication_reconciliations" USING btree ("admission_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_med_recon_patient" ON "medication_reconciliations" USING btree ("patient_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_med_recon_status" ON "medication_reconciliations" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_med_recon_type" ON "medication_reconciliations" USING btree ("reconciliation_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_med_recon_org_branch" ON "medication_reconciliations" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recon_disc_recon" ON "reconciliation_discrepancies" USING btree ("reconciliation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recon_disc_status" ON "reconciliation_discrepancies" USING btree ("status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_recon_disc_type" ON "reconciliation_discrepancies" USING btree ("discrepancy_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rbac_audit_user_idx" ON "rbac_audit_logs" USING btree ("user_id","checked_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rbac_audit_org_idx" ON "rbac_audit_logs" USING btree ("org_id","result");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rbac_audit_module_idx" ON "rbac_audit_logs" USING btree ("module_key","action_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "permissions_role_idx" ON "permissions" USING btree ("role_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "permissions_module_idx" ON "permissions" USING btree ("module_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "roles_org_key_uq" ON "roles" USING btree ("org_id","role_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rbac_screens_module_key_uq" ON "rbac_screens" USING btree ("module_id","screen_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rbac_tabs_screen_key_uq" ON "rbac_tabs" USING btree ("screen_id","tab_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_roles_user_role_org_uq" ON "user_roles" USING btree ("user_id","role_id","org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_roles_user_idx" ON "user_roles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_accounts_org_branch" ON "crm_accounts" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_accounts_status" ON "crm_accounts" USING btree ("org_id","account_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_accounts_assigned" ON "crm_accounts" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_accounts_hmis" ON "crm_accounts" USING btree ("hmis_org_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_contacts_org_branch" ON "crm_contacts" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_contacts_account" ON "crm_contacts" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_contacts_assigned" ON "crm_contacts" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_leads_org_branch" ON "crm_leads" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_leads_status" ON "crm_leads" USING btree ("org_id","lead_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_leads_assigned" ON "crm_leads" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_deals_org_branch" ON "crm_deals" USING btree ("org_id","branch_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_deals_stage" ON "crm_deals" USING btree ("stage_id","deal_status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_deals_account" ON "crm_deals" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_deals_assigned" ON "crm_deals" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_deals_close_date" ON "crm_deals" USING btree ("expected_close_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_activities_deal" ON "crm_activities" USING btree ("deal_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_activities_account" ON "crm_activities" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_activities_assigned" ON "crm_activities" USING btree ("assigned_to");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_activities_due" ON "crm_activities" USING btree ("due_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_contracts_account" ON "crm_contracts" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_crm_contracts_end_date" ON "crm_contracts" USING btree ("end_date");