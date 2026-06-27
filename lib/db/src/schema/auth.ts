import { pgTable, serial, varchar, text, boolean, timestamp, integer, jsonb, date, bigint, numeric, uniqueIndex, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

export const SERVICE_LINES = [
  "hospital",
  "pharmacy",
  "lab",
  "radiology",
  "physiotherapy",
  "ambulance",
  "daycare",
  "home_health",
  "other",
] as const;
export type ServiceLine = (typeof SERVICE_LINES)[number];

export const ENTITY_TYPES = [
  "hospital_trust",
  "pvt_ltd",
  "llp",
  "partnership",
  "proprietorship",
  "society",
  "section_8",
  "other",
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const geoContinentsTable = pgTable("geo_continents", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 100 }).notNull().unique(),
  code: varchar("code", { length: 10 }).notNull().unique(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const geoCountriesTable = pgTable("geo_countries", {
  id: serial("id").primaryKey(),
  continentId: integer("continent_id").notNull().references(() => geoContinentsTable.id),
  name: varchar("name", { length: 200 }).notNull(),
  code: varchar("code", { length: 10 }).notNull().unique(),
  dialCode: varchar("dial_code", { length: 10 }),
  currency: varchar("currency", { length: 10 }),
  currencySymbol: varchar("currency_symbol", { length: 5 }),
  timezone: varchar("timezone", { length: 50 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const geoStatesTable = pgTable("geo_states", {
  id: serial("id").primaryKey(),
  countryId: integer("country_id").notNull().references(() => geoCountriesTable.id),
  name: varchar("name", { length: 200 }).notNull(),
  code: varchar("code", { length: 10 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const geoCitiesTable = pgTable("geo_cities", {
  id: serial("id").primaryKey(),
  stateId: integer("state_id").notNull().references(() => geoStatesTable.id),
  name: varchar("name", { length: 200 }).notNull(),
  pincode: varchar("pincode", { length: 20 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const orgSettingsTable = pgTable("org_settings", {
  id: serial("id").primaryKey(),
  // Per-tenant key. Historically this table was a single-row config
  // and many older code paths still match on `id` (which was the only
  // tenant discriminator). Multi-tenant addons (physio, mch) key on
  // `org_id` and upsert via `INSERT … ON CONFLICT (org_id)`, which
  // requires both the column and a non-partial UNIQUE index — see
  // migration `0005_org_settings_org_id.sql`. Backfill there sets
  // `org_id = id` for pre-existing rows so callers that still match on
  // `id` continue to find the right per-org row.
  orgId: integer("org_id").notNull(),
  orgName: varchar("org_name", { length: 300 }).notNull().default("MedCore Hospital"),
  orgType: varchar("org_type", { length: 50 }).notNull().default("hospital"),
  logoUrl: varchar("logo_url", { length: 500 }),
  gstin: varchar("gstin", { length: 20 }),
  pan: varchar("pan", { length: 15 }),
  cin: varchar("cin", { length: 25 }),
  drugLicenseNo: varchar("drug_license_no", { length: 50 }),
  registrationNo: varchar("registration_no", { length: 50 }),
  address: text("address"),
  city: varchar("city", { length: 100 }),
  state: varchar("state", { length: 100 }),
  pincode: varchar("pincode", { length: 10 }),
  country: varchar("country", { length: 100 }).default("India"),
  phone: varchar("phone", { length: 20 }),
  email: varchar("email", { length: 200 }),
  website: varchar("website", { length: 300 }),
  // ── Virtual Consultation (VC) AI sub-feature toggles ──
  // Master switch + 16 per-function toggles. Defaults are all `true`
  // EXCEPT live captions which require an external Deepgram key and so
  // ships off until the org has supplied one. Wiring of these flags
  // happens in VC Task #2 (AI Service Layer); this task only persists
  // their state and exposes the toggles UI.
  vcAiEnabled: boolean("vc_ai_enabled").notNull().default(true),
  vcAiSmartTriage: boolean("vc_ai_smart_triage").notNull().default(true),
  vcAiSymptomQa: boolean("vc_ai_symptom_qa").notNull().default(true),
  vcAiFaceMatch: boolean("vc_ai_face_match").notNull().default(true),
  vcAiIdCardOcr: boolean("vc_ai_id_card_ocr").notNull().default(true),
  vcAiEligibilityExtract: boolean("vc_ai_eligibility_extract").notNull().default(true),
  vcAiLiveCaptionsDeepgram: boolean("vc_ai_live_captions_deepgram").notNull().default(false),
  vcAiTranslation: boolean("vc_ai_translation").notNull().default(true),
  vcAiSessionTranscription: boolean("vc_ai_session_transcription").notNull().default(true),
  vcAiClinicalSummary: boolean("vc_ai_clinical_summary").notNull().default(true),
  vcAiDiagnosisSuggest: boolean("vc_ai_diagnosis_suggest").notNull().default(true),
  vcAiPrescriptionSuggest: boolean("vc_ai_prescription_suggest").notNull().default(true),
  vcAiDrugInteraction: boolean("vc_ai_drug_interaction").notNull().default(true),
  vcAiRedFlagAlerts: boolean("vc_ai_red_flag_alerts").notNull().default(true),
  vcAiFollowupPlanner: boolean("vc_ai_followup_planner").notNull().default(true),
  vcAiPatientSummaryEmail: boolean("vc_ai_patient_summary_email").notNull().default(true),
  vcAiNoShowPredictor: boolean("vc_ai_no_show_predictor").notNull().default(true),
  /** Deepgram API key for live captions; required when vcAiLiveCaptionsDeepgram=true. */
  vcAiDeepgramApiKey: text("vc_ai_deepgram_api_key"),
  // ── Physiotherapy module flags & operational defaults ──
  // Source of truth for the physio_* columns is migration
  // `0006_physio_bootstrap.sql`. These typed declarations mirror it so
  // the physio settings helper (`services/physio/settings.ts`) can use
  // typed Drizzle column references and the typechecker will catch any
  // future column rename at compile time (Task #1182).
  physioModuleEnabled: boolean("physio_module_enabled").notNull().default(false),
  physioEnabledBranches: jsonb("physio_enabled_branches").notNull().default([]),
  physioEnabledAt: timestamp("physio_enabled_at", { withTimezone: true }),
  physioDisabledAt: timestamp("physio_disabled_at", { withTimezone: true }),
  physioEnabledBy: integer("physio_enabled_by"),
  physioIpdIntegration: boolean("physio_ipd_integration").notNull().default(false),
  physioHepPortalEnabled: boolean("physio_hep_portal_enabled").notNull().default(true),
  physioTelePhysioEnabled: boolean("physio_tele_physio_enabled").notNull().default(false),
  physioAiMasterEnabled: boolean("physio_ai_master_enabled").notNull().default(true),
  physioAiAssessmentToolsEnabled: boolean("physio_ai_assessment_tools_enabled").notNull().default(true),
  physioAiTreatmentPlanEnabled: boolean("physio_ai_treatment_plan_enabled").notNull().default(true),
  physioAiSoapEnabled: boolean("physio_ai_soap_enabled").notNull().default(true),
  physioAiTrajectoryEnabled: boolean("physio_ai_trajectory_enabled").notNull().default(true),
  physioAiIpdProtocolEnabled: boolean("physio_ai_ipd_protocol_enabled").notNull().default(true),
  physioAiPhaseAdvanceEnabled: boolean("physio_ai_phase_advance_enabled").notNull().default(true),
  physioAiNoShowEnabled: boolean("physio_ai_no_show_enabled").notNull().default(true),
  physioAiHepComplianceEnabled: boolean("physio_ai_hep_compliance_enabled").notNull().default(true),
  physioAiOutcomeInterpretEnabled: boolean("physio_ai_outcome_interpret_enabled").notNull().default(true),
  physioAiDischargeEnabled: boolean("physio_ai_discharge_enabled").notNull().default(true),
  physioAiRecoveryTimelineEnabled: boolean("physio_ai_recovery_timeline_enabled").notNull().default(true),
  physioAiHepSuggestEnabled: boolean("physio_ai_hep_suggest_enabled").notNull().default(true),
  physioAiMovementVideoEnabled: boolean("physio_ai_movement_video_enabled").notNull().default(false),
  physioAiTranslateEnabled: boolean("physio_ai_translate_enabled").notNull().default(false),
  physioAiSurgeonAlertEnabled: boolean("physio_ai_surgeon_alert_enabled").notNull().default(true),
  physioAiAnalyticsEnabled: boolean("physio_ai_analytics_enabled").notNull().default(true),
  physioBillingRates: jsonb("physio_billing_rates").notNull().default({}),
  physioBillingGstRate: numeric("physio_billing_gst_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  physioDefaultSessionMinutes: integer("physio_default_session_minutes").notNull().default(30),
  physioGracePeriodMinutes: integer("physio_grace_period_minutes").notNull().default(10),
  physioLateArrivalNotifyEnabled: boolean("physio_late_arrival_notify_enabled").notNull().default(true),
  physioProgressReviewWeeks: integer("physio_progress_review_weeks").notNull().default(4),
  // IANA timezone the physio module uses for "today"-relative clinical
  // date math (e.g. the next progress-review placeholder's
  // scheduled_date). Defaults to UTC so existing orgs keep their
  // behaviour; orgs in non-UTC zones (e.g. Asia/Kolkata) set this so
  // the placeholder lands on the right calendar day regardless of the
  // DB server's session timezone.
  physioReviewTimezone: varchar("physio_review_timezone", { length: 64 }).notNull().default("UTC"),
  // Task #1155 — when ON, the daily review-digest job also emails each
  // org admin a roll-up of every clinician's overdue + due-today
  // pending progress reviews. Opt-in (default OFF) so existing orgs
  // don't suddenly start mailing admins; the per-clinician digest
  // always ships regardless of this flag.
  physioReviewDigestAdminRollup: boolean("physio_review_digest_admin_rollup").notNull().default(false),
  physioSessionRecordingEnabled: boolean("physio_session_recording_enabled").notNull().default(false),
  physioOutcomeScoreConfig: jsonb("physio_outcome_score_config").notNull().default({}),
  physioNotificationTemplates: jsonb("physio_notification_templates").notNull().default({}),
  // ── Mother & Child Care (MCH) module flags ──
  // Source of truth for the mch_* columns is migration
  // `0007_mch_bootstrap.sql`. These typed declarations mirror it so the
  // MCH settings helper (`services/mch/settings.ts`) can use typed
  // Drizzle column references and the typechecker will catch any future
  // column rename at compile time (mirror of physio, Task #1182).
  mchModuleEnabled: boolean("mch_module_enabled").notNull().default(true),
  mchEnabledBranches: jsonb("mch_enabled_branches").notNull().default([]),
  mchEnabledAt: timestamp("mch_enabled_at", { withTimezone: true }),
  mchDisabledAt: timestamp("mch_disabled_at", { withTimezone: true }),
  mchEnabledBy: integer("mch_enabled_by"),
  mchFertilityEnabled: boolean("mch_fertility_enabled").notNull().default(true),
  mchAncEnabled: boolean("mch_anc_enabled").notNull().default(true),
  mchDeliveryEnabled: boolean("mch_delivery_enabled").notNull().default(true),
  mchNicuEnabled: boolean("mch_nicu_enabled").notNull().default(true),
  mchPediatricsEnabled: boolean("mch_pediatrics_enabled").notNull().default(true),
  mchPatientPwaEnabled: boolean("mch_patient_pwa_enabled").notNull().default(true),
  mch3dVisualizationsEnabled: boolean("mch_3d_visualizations_enabled").notNull().default(true),
  mchAutoActivateBySpecialty: boolean("mch_auto_activate_by_specialty").notNull().default(true),
  // ── Webhook delivery-preview redaction key list ──
  // Org-tunable list of JSON field names whose values are replaced with
  // "[redacted]" in the admin webhook delivery preview / attempts views.
  // Seeded with the historical hard-coded default set (see migration
  // `0015_org_settings_webhook_redaction_keys.sql` and
  // `DEFAULT_REDACTED_PAYLOAD_FIELD_NAMES` in
  // services/public-api/webhooks.ts). Matched case-insensitively on the
  // FULL field name. An empty array means "redact nothing" (an explicit
  // admin choice); the code only falls back to the built-in defaults
  // when no org_settings row exists at all.
  webhookRedactionKeys: jsonb("webhook_redaction_keys").notNull().default([
    "password", "passwd", "pwd",
    "secret", "token", "apikey", "api_key", "apitoken", "api_token",
    "accesstoken", "access_token", "refreshtoken", "refresh_token",
    "bearer", "authorization", "auth", "cookie", "set-cookie",
    "otp", "pin", "cvv", "ssn",
  ]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  // Non-partial UNIQUE on org_id is required so the physio/mch settings
  // upserts (`INSERT INTO org_settings (org_id) … ON CONFLICT (org_id)`)
  // resolve to a valid arbiter index. Mirrors the migration in
  // `lib/db/drizzle/0005_org_settings_org_id.sql`.
  orgIdUq: uniqueIndex("org_settings_org_id_uq").on(t.orgId),
}));

export const authOrganizationsTable = pgTable("auth_organizations", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  shortCode: varchar("short_code", { length: 20 }).notNull().unique(),
  address: text("address"),
  city: varchar("city", { length: 100 }),
  state: varchar("state", { length: 100 }),
  country: varchar("country", { length: 100 }).default("India"),
  pincode: varchar("pincode", { length: 10 }),
  phone: varchar("phone", { length: 20 }),
  email: varchar("email", { length: 200 }),
  website: varchar("website", { length: 300 }),
  logoUrl: varchar("logo_url", { length: 500 }),
  primaryColor: varchar("primary_color", { length: 20 }),
  settings: jsonb("settings"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authEntitiesTable = pgTable("auth_entities", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  name: varchar("name", { length: 200 }).notNull(),
  legalName: varchar("legal_name", { length: 300 }),
  shortCode: varchar("short_code", { length: 20 }).notNull(),
  entityType: varchar("entity_type", { length: 30 }).notNull().default("pvt_ltd"),
  primaryServiceLine: varchar("primary_service_line", { length: 30 }).notNull().default("hospital"),
  gstin: varchar("gstin", { length: 15 }),
  pan: varchar("pan", { length: 10 }),
  cin: varchar("cin", { length: 21 }),
  drugLicenseNo: varchar("drug_license_no", { length: 50 }),
  nablAccreditationNo: varchar("nabl_accreditation_no", { length: 50 }),
  registeredAddress: text("registered_address"),
  billingAddress: text("billing_address"),
  invoiceNumberFormat: varchar("invoice_number_format", { length: 100 }),
  invoiceSeqCurrent: bigint("invoice_seq_current", { mode: "number" }).notNull().default(0),
  licenses: jsonb("licenses"),
  settings: jsonb("settings"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgShortCodeUnique: uniqueIndex("auth_entities_org_short_code_uq").on(t.orgId, t.shortCode),
  orgIdx: index("auth_entities_org_idx").on(t.orgId),
}));

export const authBranchesTable = pgTable("auth_branches", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").references(() => authOrganizationsTable.id),
  code: varchar("code", { length: 20 }).notNull().unique(),
  name: varchar("name", { length: 200 }).notNull(),
  branchType: varchar("branch_type", { length: 30 }).default("branch"),
  isCentralWarehouse: boolean("is_central_warehouse").notNull().default(false),
  address: text("address"),
  cityId: integer("city_id").references(() => geoCitiesTable.id),
  city: varchar("city", { length: 100 }),
  state: varchar("state", { length: 100 }),
  phone: varchar("phone", { length: 20 }),
  email: varchar("email", { length: 200 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authBranchEntityLinksTable = pgTable("auth_branch_entity_links", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").notNull().references(() => authOrganizationsTable.id),
  branchId: integer("branch_id").notNull().references(() => authBranchesTable.id),
  entityId: integer("entity_id").notNull().references(() => authEntitiesTable.id),
  serviceLine: varchar("service_line", { length: 30 }).notNull(),
  isPrimary: boolean("is_primary").notNull().default(false),
  effectiveFrom: date("effective_from"),
  effectiveTo: date("effective_to"),
  settings: jsonb("settings"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: uniqueIndex("auth_branch_entity_links_uq").on(t.branchId, t.entityId, t.serviceLine),
  branchIdx: index("auth_branch_entity_links_branch_idx").on(t.branchId),
  entityIdx: index("auth_branch_entity_links_entity_idx").on(t.entityId),
  orgIdx: index("auth_branch_entity_links_org_idx").on(t.orgId),
}));

export const authUsersTable = pgTable("auth_users", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").references(() => authOrganizationsTable.id),
  username: varchar("username", { length: 100 }).notNull().unique(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  fullName: varchar("full_name", { length: 200 }).notNull(),
  email: varchar("email", { length: 200 }),
  phone: varchar("phone", { length: 20 }),
  role: varchar("role", { length: 30 }).notNull().default("receptionist"),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id"),
  tokenVersion: integer("token_version").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
  mfaEnabled: boolean("mfa_enabled").notNull().default(false),
  mfaSecret: text("mfa_secret"),
  mfaPendingSecret: text("mfa_pending_secret"),
  mfaBackupCodes: text("mfa_backup_codes").array(),
  mfaEnrolledAt: timestamp("mfa_enrolled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authRefreshTokensTable = pgTable("auth_refresh_tokens", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => authUsersTable.id),
  token: varchar("token", { length: 500 }).notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  isRevoked: boolean("is_revoked").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authSessionsTable = pgTable("auth_sessions", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => authUsersTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  ipAddress: varchar("ip_address", { length: 50 }),
  userAgent: text("user_agent"),
  lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authUserEntityRolesTable = pgTable("auth_user_entity_roles", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => authUsersTable.id),
  entityId: integer("entity_id").notNull().references(() => authEntitiesTable.id),
  role: varchar("role", { length: 30 }).notNull(),
  branchIds: integer("branch_ids").array(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uniq: uniqueIndex("auth_user_entity_roles_uq").on(t.userId, t.entityId),
  userIdx: index("auth_user_entity_roles_user_idx").on(t.userId),
  entityIdx: index("auth_user_entity_roles_entity_idx").on(t.entityId),
}));

export const ROLES = [
  "org_admin",
  "super_admin",
  "branch_admin",
  "branch_manager",
  "billing_manager",
  "compliance_officer",
  "tpa_coordinator",
  "billing_executive",
  "accounts_executive",
  "medical_director",
  "doctor",
  "nurse",
  "receptionist",
  "front_desk",
  "pharmacist",
  "pharmacy_manager",
  "senior_pharmacist",
  "pharmacy_technician",
  "billing_cashier",
  "auditor",
  "lab_tech",
  "store_keeper",
  "accountant",
  "fleet_manager",
  "fleet_dispatcher",
  "driver",
  "radiology_admin",
  "radiology_technician",
  // Virtual Consultation addon (spec §9). Coordinator manages VC
  // ops (slots, waiting room, prescriptions QA, subscriptions) but
  // cannot finalise clinical notes — that stays with `doctor`.
  "vc_coordinator",
] as const;

export type UserRole = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<UserRole, string[]> = {
  org_admin: ["*"],
  super_admin: ["*"],
  branch_admin: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "doctors", "inventory", "pharmacy", "hr", "settings", "billing", "ot", "tpa_master", "tpa_preauth", "tpa_claims", "tpa_billing", "tpa_reconciliation", "tpa_reports", "tpa_fraud", "tpa_registration", "fleet", "fleet_dispatch", "fleet_admin", "fleet_billing", "fleet_maintenance", "fleet_fuel", "fleet_analytics", "radiology_admin", "duty_roster", "crm"],
  branch_manager: ["dashboard", "patients", "opd", "ipd", "appointments", "inventory", "pharmacy", "hr", "billing", "ot", "fleet", "fleet_analytics", "duty_roster"],
  billing_manager: ["dashboard", "billing", "patients", "ipd", "tpa_billing", "tpa_claims", "tpa_reconciliation", "tpa_reports", "tpa_preauth", "tpa_fraud", "fleet_billing"],
  compliance_officer: ["dashboard", "inventory", "pharmacy", "settings"],
  tpa_coordinator: ["dashboard", "tpa_preauth", "tpa_claims", "tpa_registration"],
  billing_executive: ["dashboard", "billing", "tpa_billing"],
  accounts_executive: ["dashboard", "tpa_reconciliation", "tpa_reports"],
  medical_director: ["dashboard", "patients", "opd", "ipd", "tpa_preauth", "tpa_fraud", "tpa_reports"],
  doctor: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "prescriptions", "pharmacy", "ot", "tpa_preauth", "vc"],
  nurse: ["dashboard", "patients", "ipd", "opd", "vitals", "appointments", "pharmacy", "duty_roster"],
  receptionist: ["dashboard", "patients", "opd", "appointments", "billing", "vc"],
  front_desk: ["dashboard", "patients", "tpa_registration"],
  pharmacist: ["dashboard", "prescriptions", "inventory", "pharmacy"],
  pharmacy_manager: ["dashboard", "prescriptions", "inventory", "pharmacy", "hr", "settings"],
  senior_pharmacist: ["dashboard", "prescriptions", "inventory", "pharmacy"],
  pharmacy_technician: ["dashboard", "inventory", "pharmacy"],
  billing_cashier: ["dashboard", "billing", "pharmacy"],
  auditor: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "doctors", "inventory", "pharmacy", "hr", "settings", "billing", "ot", "tpa_master", "tpa_preauth", "tpa_claims", "tpa_billing", "tpa_reconciliation", "tpa_reports", "tpa_fraud", "tpa_registration", "fleet", "fleet_analytics"],
  lab_tech: ["dashboard", "pathology", "radiology", "lab_reports"],
  store_keeper: ["dashboard", "inventory", "pharmacy"],
  accountant: ["dashboard", "billing", "hr"],
  fleet_manager: ["dashboard", "fleet", "fleet_dispatch", "fleet_admin", "fleet_billing", "fleet_maintenance", "fleet_fuel", "fleet_analytics", "duty_roster"],
  fleet_dispatcher: ["dashboard", "fleet", "fleet_dispatch"],
  driver: ["dashboard", "fleet"],
  radiology_admin: ["dashboard", "radiology", "radiology_admin", "patients"],
  radiology_technician: ["dashboard", "radiology", "patients"],
  vc_coordinator: ["dashboard", "appointments", "patients", "vc"],
};

export const insertAuthBranchSchema = createInsertSchema(authBranchesTable).omit({ id: true, createdAt: true });
export const insertAuthUserSchema = createInsertSchema(authUsersTable).omit({ id: true, createdAt: true, updatedAt: true, lastLoginAt: true });

/**
 * Per-user notification opt-outs (Task #629).
 *
 * One row per user. Columns are explicit booleans for each opt-outable
 * channel/digest so the digest services can join in a single query.
 * Missing rows mean "default everything to on" — see
 * `followupDigestService.loadFollowupDigestOptOuts`, which only returns
 * rows where the flag has been explicitly set to FALSE.
 */
export const userNotificationPrefsTable = pgTable("user_notification_prefs", {
  userId: integer("user_id").primaryKey().references(() => authUsersTable.id, { onDelete: "cascade" }),
  followupDigestEmail: boolean("followup_digest_email").notNull().default(true),
  /**
   * Opt-out for the weekly finance three-way-match override digest
   * (Task #648). Defaults to TRUE — users receive the digest unless
   * they explicitly turn it off in Settings → Notifications. Honoured
   * by `finance-override-digest.ts` for both the weekly send and the
   * immediate high-value override email.
   */
  overrideDigestEmail: boolean("override_digest_email").notNull().default(true),
  /**
   * Opt-out for the admin alert email digest (Task #648). Defaults to
   * TRUE; honoured by `admin-alert-digest.ts` when resolving the
   * per-org / cross-tenant recipient list.
   */
  alertDigestEmail: boolean("alert_digest_email").notNull().default(true),
  /**
   * Per-admin "vs yesterday / vs 7-day avg" comparison-window choice for
   * the Last-24h purger activity card (Task #1315). Stored here so the
   * preference follows the admin across browsers/machines, not just the
   * localStorage same-device fast-path. NULL means "never chosen" and the
   * read endpoint falls back to the default ("prev24h"). Only "prev24h"
   * and "avg7d" are written.
   */
  purgerActivityBaseline: varchar("purger_activity_baseline", { length: 16 }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /**
   * Task #713: id of the actor who last wrote this row. Nullable
   * because legacy rows pre-date the column. Self-edits write the
   * user's own id; admin edits via
   * `PATCH /admin/users/:id/notification-prefs` write the admin's id
   * so the affected user can see who flipped their preference.
   */
  updatedBy: integer("updated_by").references(() => authUsersTable.id, { onDelete: "set null" }),
});
