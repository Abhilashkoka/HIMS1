import { pgTable, serial, varchar, text, boolean, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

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
  "branch_admin",
  "branch_manager",
  "billing_manager",
  "compliance_officer",
  "doctor",
  "nurse",
  "receptionist",
  "pharmacist",
  "pharmacy_manager",
  "senior_pharmacist",
  "pharmacy_technician",
  "billing_cashier",
  "auditor",
  "lab_tech",
  "store_keeper",
  "accountant",
] as const;

export type UserRole = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<UserRole, string[]> = {
  org_admin: ["*"],
  branch_admin: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "doctors", "inventory", "pharmacy", "hr", "settings", "billing", "ot"],
  branch_manager: ["dashboard", "patients", "opd", "ipd", "appointments", "inventory", "pharmacy", "hr", "billing", "ot"],
  billing_manager: ["dashboard", "billing", "patients", "ipd"],
  compliance_officer: ["dashboard", "inventory", "pharmacy", "settings"],
  doctor: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "prescriptions", "pharmacy", "ot"],
  nurse: ["dashboard", "patients", "ipd", "opd", "vitals", "appointments", "pharmacy"],
  receptionist: ["dashboard", "patients", "opd", "appointments", "billing"],
  pharmacist: ["dashboard", "prescriptions", "inventory", "pharmacy"],
  pharmacy_manager: ["dashboard", "prescriptions", "inventory", "pharmacy", "hr", "settings"],
  senior_pharmacist: ["dashboard", "prescriptions", "inventory", "pharmacy"],
  pharmacy_technician: ["dashboard", "inventory", "pharmacy"],
  billing_cashier: ["dashboard", "billing", "pharmacy"],
  auditor: ["dashboard", "patients", "opd", "ipd", "appointments", "pathology", "radiology", "lab_reports", "doctors", "inventory", "pharmacy", "hr", "settings", "billing", "ot"],
  lab_tech: ["dashboard", "pathology", "radiology", "lab_reports"],
  store_keeper: ["dashboard", "inventory", "pharmacy"],
  accountant: ["dashboard", "billing", "hr"],
};

export const insertAuthBranchSchema = createInsertSchema(authBranchesTable).omit({ id: true, createdAt: true });
export const insertAuthUserSchema = createInsertSchema(authUsersTable).omit({ id: true, createdAt: true, updatedAt: true, lastLoginAt: true });
