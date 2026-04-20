import { pgTable, serial, varchar, text, boolean, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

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
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authBranchesTable = pgTable("auth_branches", {
  id: serial("id").primaryKey(),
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

export const authUsersTable = pgTable("auth_users", {
  id: serial("id").primaryKey(),
  username: varchar("username", { length: 100 }).notNull().unique(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  fullName: varchar("full_name", { length: 200 }).notNull(),
  email: varchar("email", { length: 200 }),
  phone: varchar("phone", { length: 20 }),
  role: varchar("role", { length: 30 }).notNull().default("receptionist"),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id"),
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
] as const;

export type UserRole = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<UserRole, string[]> = {
  org_admin: ["*"],
  super_admin: ["*"],
  branch_admin: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "doctors", "inventory", "pharmacy", "hr", "settings", "billing", "ot", "tpa_master", "tpa_preauth", "tpa_claims", "tpa_billing", "tpa_reconciliation", "tpa_reports", "tpa_fraud", "tpa_registration", "fleet", "fleet_dispatch", "fleet_admin", "fleet_billing", "fleet_maintenance", "fleet_fuel", "fleet_analytics", "radiology_admin", "duty_roster"],
  branch_manager: ["dashboard", "patients", "opd", "ipd", "appointments", "inventory", "pharmacy", "hr", "billing", "ot", "fleet", "fleet_analytics", "duty_roster"],
  billing_manager: ["dashboard", "billing", "patients", "ipd", "tpa_billing", "tpa_claims", "tpa_reconciliation", "tpa_reports", "tpa_preauth", "tpa_fraud", "fleet_billing"],
  compliance_officer: ["dashboard", "inventory", "pharmacy", "settings"],
  tpa_coordinator: ["dashboard", "tpa_preauth", "tpa_claims", "tpa_registration"],
  billing_executive: ["dashboard", "billing", "tpa_billing"],
  accounts_executive: ["dashboard", "tpa_reconciliation", "tpa_reports"],
  medical_director: ["dashboard", "patients", "opd", "ipd", "tpa_preauth", "tpa_fraud", "tpa_reports"],
  doctor: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "prescriptions", "pharmacy", "ot", "tpa_preauth"],
  nurse: ["dashboard", "patients", "ipd", "opd", "vitals", "appointments", "pharmacy", "duty_roster"],
  receptionist: ["dashboard", "patients", "opd", "appointments", "billing"],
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
};

export const insertAuthBranchSchema = createInsertSchema(authBranchesTable).omit({ id: true, createdAt: true });
export const insertAuthUserSchema = createInsertSchema(authUsersTable).omit({ id: true, createdAt: true, updatedAt: true, lastLoginAt: true });
