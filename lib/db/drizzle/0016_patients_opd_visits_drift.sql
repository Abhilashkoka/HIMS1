-- Task #888: bring the `patients` and `opd_visits` schemas in line with what
-- long-running databases actually have. These columns were added to live DBs
-- over time and are reached via raw `db.execute(sql\`...\`)` queries in the OPD
-- routes, but they were never captured in a migration — so fresh installs
-- (clean checkout + `pnpm --filter @workspace/db run migrate`) were missing
-- them and the typed Drizzle builder could not reference them. Every statement
-- is `ADD COLUMN IF NOT EXISTS`, so this is safe to re-run against fresh,
-- db:push'd, or partially-migrated databases without disturbing existing data.

ALTER TABLE "patients"
  ADD COLUMN IF NOT EXISTS "org_id" integer,
  ADD COLUMN IF NOT EXISTS "uhid" varchar(64),
  ADD COLUMN IF NOT EXISTS "age_years" integer,
  ADD COLUMN IF NOT EXISTS "age_months" integer,
  ADD COLUMN IF NOT EXISTS "alternate_phone" varchar(20),
  ADD COLUMN IF NOT EXISTS "address_line1" text,
  ADD COLUMN IF NOT EXISTS "address_line2" text,
  ADD COLUMN IF NOT EXISTS "city" varchar(100),
  ADD COLUMN IF NOT EXISTS "district" varchar(100),
  ADD COLUMN IF NOT EXISTS "state" varchar(100),
  ADD COLUMN IF NOT EXISTS "pincode" varchar(10),
  ADD COLUMN IF NOT EXISTS "abha_address" varchar(100),
  ADD COLUMN IF NOT EXISTS "marital_status" varchar(20),
  ADD COLUMN IF NOT EXISTS "occupation" varchar(100),
  ADD COLUMN IF NOT EXISTS "religion" varchar(50),
  ADD COLUMN IF NOT EXISTS "nationality" varchar(50),
  ADD COLUMN IF NOT EXISTS "emergency_contact_relation" varchar(50),
  ADD COLUMN IF NOT EXISTS "has_insurance" boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS "tpa_id" integer,
  ADD COLUMN IF NOT EXISTS "policy_number" varchar(100),
  ADD COLUMN IF NOT EXISTS "policy_valid_from" date,
  ADD COLUMN IF NOT EXISTS "policy_valid_to" date,
  ADD COLUMN IF NOT EXISTS "corporate_id" integer,
  ADD COLUMN IF NOT EXISTS "employee_id" varchar(50),
  ADD COLUMN IF NOT EXISTS "known_allergies" jsonb,
  ADD COLUMN IF NOT EXISTS "chronic_conditions" jsonb,
  ADD COLUMN IF NOT EXISTS "current_medications" jsonb,
  ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true,
  ADD COLUMN IF NOT EXISTS "registered_by" integer,
  ADD COLUMN IF NOT EXISTS "registration_source" varchar(30);
--> statement-breakpoint
ALTER TABLE "opd_visits"
  ADD COLUMN IF NOT EXISTS "visit_number" varchar(64),
  ADD COLUMN IF NOT EXISTS "branch_id" integer,
  ADD COLUMN IF NOT EXISTS "appointment_id" integer,
  ADD COLUMN IF NOT EXISTS "department_id" integer,
  ADD COLUMN IF NOT EXISTS "visit_type" varchar(20),
  ADD COLUMN IF NOT EXISTS "visit_status" varchar(30),
  ADD COLUMN IF NOT EXISTS "billing_status" varchar(20),
  ADD COLUMN IF NOT EXISTS "consultation_fees" numeric(10, 2),
  ADD COLUMN IF NOT EXISTS "total_billed" numeric(10, 2),
  ADD COLUMN IF NOT EXISTS "total_paid" numeric(10, 2),
  ADD COLUMN IF NOT EXISTS "registered_by" integer,
  ADD COLUMN IF NOT EXISTS "consultation_started_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "consultation_ended_at" timestamp with time zone;
