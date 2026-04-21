import { Router, type RequestHandler } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { db } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import {
  orgSettingsTable, authBranchesTable, authUsersTable,
  ROLES, ROLE_PERMISSIONS,
  geoContinentsTable, geoCountriesTable, geoStatesTable, geoCitiesTable,
} from "@workspace/db";
import { departmentsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeWhere, isBranchAllowed } from "../lib/branch-scope";
import { validatePassword } from "../lib/security";
import { passwordChangeLimiter } from "../middleware/rate-limit";
import { provisionDefaultBedLayout } from "../services/ipd/provision-default-layout";
import {
  getDigestSettings,
  updateDigestSettings,
  runAdminAlertDigest,
  type DigestFrequency,
} from "../services/admin-alert-digest";
import { getQueueAdapter } from "../lib/queue";
import { runDatabaseBackup, listRecentBackups } from "../services/backup";

const router = Router();
const auth: RequestHandler[] = [requireAuth, requireRbac("admin",null,null,"view")];

const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const orgUpdateSchema = z.object({
  orgName: z.string().min(1).optional(),
  orgType: z.enum(["hospital", "multi_specialty", "clinic", "nursing_home", "diagnostic_center", "research_center"]).optional(),
  gstin: z.string().optional(),
  pan: z.string().optional(),
  cin: z.string().optional(),
  drugLicenseNo: z.string().optional(),
  registrationNo: z.string().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  pincode: z.string().optional(),
  country: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  website: z.string().optional(),
}).strict();

router.get("/admin/org", ...auth, async (_req, res) => {
  try {
    const rows = await db.select().from(orgSettingsTable).limit(1);
    res.json(rows[0] || null);
  } catch (err) { dbError(res, err); }
});

router.patch("/admin/org", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const parsed = orgUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const rows = await db.select().from(orgSettingsTable).limit(1);
    if (rows.length === 0) {
      const [row] = await db.insert(orgSettingsTable).values({ ...parsed.data, updatedAt: new Date() }).returning();
      res.json(row);
    } else {
      const [row] = await db.update(orgSettingsTable).set({ ...parsed.data, updatedAt: new Date() }).where(eq(orgSettingsTable.id, rows[0].id)).returning();
      res.json(row);
    }
  } catch (err) { dbError(res, err); }
});

router.get("/admin/branches", ...auth, async (_req, res) => {
  try {
    const rows = await db.select({
      branch: authBranchesTable,
      userCount: sql<number>`(SELECT count(*)::int FROM auth_users WHERE branch_id = ${authBranchesTable.id})`,
    }).from(authBranchesTable).orderBy(authBranchesTable.id);
    res.json(rows.map(r => ({ ...r.branch, userCount: r.userCount })));
  } catch (err) { dbError(res, err); }
});

const branchCreateSchema = z.object({
  code: z.string().min(1).max(20),
  name: z.string().min(1).max(200),
  branchType: z.enum(["headquarters", "branch", "clinic", "health_center", "diagnostic_center", "warehouse"]).optional(),
  isCentralWarehouse: z.boolean().optional(),
  address: z.string().optional(),
  cityId: z.number().int().positive().optional().nullable(),
  city: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().max(200).optional(),
});

const branchUpdateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  branchType: z.enum(["headquarters", "branch", "clinic", "health_center", "diagnostic_center", "warehouse"]).optional(),
  isCentralWarehouse: z.boolean().optional(),
  address: z.string().optional(),
  cityId: z.number().int().positive().optional().nullable(),
  city: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().max(200).optional(),
  isActive: z.boolean().optional(),
});

router.post("/admin/branches", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = branchCreateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.insert(authBranchesTable).values(parsed.data).returning();
    // Auto-provision a default IPD bed layout (block/floor/ward/beds) for the new branch
    // so administrators have a starting point they can then customize. Failure here must
    // not fail the branch creation itself — the layout can be added manually later.
    let layout: Awaited<ReturnType<typeof provisionDefaultBedLayout>> | null = null;
    try {
      layout = await provisionDefaultBedLayout(row.id);
    } catch (e) {
      console.error("Default bed layout provisioning failed for branch", row.id, e);
    }
    res.status(201).json({ ...row, defaultLayout: layout });
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Branch code already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/branches/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = branchUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(authBranchesTable).set(parsed.data).where(eq(authBranchesTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.get("/admin/users", ...auth, async (_req, res) => {
  try {
    const scope = resolveRequestBranchScope(_req);
    const branchWhere = branchScopeWhere(authUsersTable.branchId, scope);
    const q = db.select({
      id: authUsersTable.id,
      username: authUsersTable.username,
      fullName: authUsersTable.fullName,
      email: authUsersTable.email,
      phone: authUsersTable.phone,
      role: authUsersTable.role,
      branchId: authUsersTable.branchId,
      employeeId: authUsersTable.employeeId,
      isActive: authUsersTable.isActive,
      lastLoginAt: authUsersTable.lastLoginAt,
      createdAt: authUsersTable.createdAt,
      branchName: authBranchesTable.name,
    }).from(authUsersTable)
      .leftJoin(authBranchesTable, eq(authUsersTable.branchId, authBranchesTable.id));
    const rows = await (branchWhere ? q.where(branchWhere) : q).orderBy(authUsersTable.id);
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

const userCreateSchema = z.object({
  username: z.string().min(3).max(100),
  password: z.string().min(1),
  fullName: z.string().min(1).max(200),
  email: z.string().max(200).optional(),
  phone: z.string().max(20).optional(),
  role: z.enum(ROLES),
  branchId: z.number().int().positive().optional().nullable(),
}).strict();

const userUpdateSchema = z.object({
  fullName: z.string().min(1).max(200).optional(),
  email: z.string().max(200).optional(),
  phone: z.string().max(20).optional(),
  role: z.enum(ROLES).optional(),
  branchId: z.number().int().positive().optional().nullable(),
  isActive: z.boolean().optional(),
}).strict();

router.post("/admin/users", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = userCreateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  const pw = validatePassword(parsed.data.password, parsed.data.username);
  if (!pw.ok) { res.status(400).json({ error: "Password does not meet policy", details: pw.errors }); return; }
  const scope = resolveRequestBranchScope(req);
  if (parsed.data.branchId != null && !isBranchAllowed(scope, parsed.data.branchId)) { res.status(403).json({ error: "Branch not allowed" }); return; }
  if (scope !== null && parsed.data.branchId == null) { res.status(403).json({ error: "Branch is required" }); return; }
  try {
    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const { password, ...rest } = parsed.data;
    const [row] = await db.insert(authUsersTable).values({ ...rest, passwordHash, passwordChangedAt: new Date() }).returning();
    res.status(201).json({ id: row.id, username: row.username, fullName: row.fullName, role: row.role });
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Username already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/users/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = userUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  const scope = resolveRequestBranchScope(req);
  if (scope !== null) {
    const [target] = await db.select({ branchId: authUsersTable.branchId }).from(authUsersTable).where(eq(authUsersTable.id, id));
    if (!target) { res.status(404).json({ error: "Not found" }); return; }
    if (!isBranchAllowed(scope, target.branchId)) { res.status(403).json({ error: "User in another branch" }); return; }
    if (parsed.data.branchId != null && !isBranchAllowed(scope, parsed.data.branchId)) { res.status(403).json({ error: "Branch not allowed" }); return; }
    if ("branchId" in parsed.data && parsed.data.branchId === null) { res.status(403).json({ error: "Cannot set user to org-wide (null branch)" }); return; }
  }
  try {
    const [row] = await db.update(authUsersTable).set({ ...parsed.data, updatedAt: new Date() }).where(eq(authUsersTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ id: row.id, username: row.username, fullName: row.fullName, role: row.role, isActive: row.isActive });
  } catch (err) { dbError(res, err); }
});

router.post("/admin/users/:id/reset-password", requireAuth, requireRbac("admin",null,null,"create"), passwordChangeLimiter, async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ newPassword: z.string().min(1) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "New password is required" }); return; }
  const [target] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, id)).limit(1);
  const pw = validatePassword(body.data.newPassword, target?.username);
  if (!pw.ok) { res.status(400).json({ error: "Password does not meet policy", details: pw.errors }); return; }
  try {
    const passwordHash = await bcrypt.hash(body.data.newPassword, 10);
    const [row] = await db.update(authUsersTable).set({
      passwordHash,
      passwordChangedAt: new Date(),
      failedLoginAttempts: 0,
      lockedUntil: null,
      updatedAt: new Date(),
    }).where(eq(authUsersTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ message: "Password reset successfully" });
  } catch (err) { dbError(res, err); }
});

router.get("/admin/roles", ...auth, (_req, res) => {
  res.json(ROLES.map(r => ({ value: r, label: r.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()), permissions: ROLE_PERMISSIONS[r] })));
});

router.get("/admin/departments", ...auth, async (_req, res) => {
  try {
    const rows = await db.select().from(departmentsTable).orderBy(departmentsTable.name);
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

const deptCreateSchema = z.object({ name: z.string().min(1).max(100), description: z.string().optional() }).strict();
const deptUpdateSchema = z.object({ name: z.string().min(1).max(100).optional(), description: z.string().optional(), isActive: z.boolean().optional() }).strict();

router.post("/admin/departments", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = deptCreateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.insert(departmentsTable).values(parsed.data).returning();
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Department already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/departments/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = deptUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(departmentsTable).set(parsed.data).where(eq(departmentsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ── Geography Hierarchy CRUD ──

router.get("/admin/geo/continents", ...auth, async (_req, res) => {
  try {
    const rows = await db.select().from(geoContinentsTable).orderBy(geoContinentsTable.name);
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.post("/admin/geo/continents", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = z.object({ name: z.string().min(1).max(100), code: z.string().min(1).max(10) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.insert(geoContinentsTable).values(parsed.data).returning();
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Continent name or code already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/geo/continents/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = z.object({ name: z.string().min(1).max(100).optional(), code: z.string().min(1).max(10).optional(), isActive: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(geoContinentsTable).set(parsed.data).where(eq(geoContinentsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.get("/admin/geo/countries", ...auth, async (req, res) => {
  try {
    const continentId = req.query.continentId ? parseInt(req.query.continentId as string) : null;
    let q = db.select({
      id: geoCountriesTable.id,
      continentId: geoCountriesTable.continentId,
      name: geoCountriesTable.name,
      code: geoCountriesTable.code,
      dialCode: geoCountriesTable.dialCode,
      currency: geoCountriesTable.currency,
      currencySymbol: geoCountriesTable.currencySymbol,
      timezone: geoCountriesTable.timezone,
      isActive: geoCountriesTable.isActive,
      createdAt: geoCountriesTable.createdAt,
      continentName: geoContinentsTable.name,
    }).from(geoCountriesTable)
      .leftJoin(geoContinentsTable, eq(geoCountriesTable.continentId, geoContinentsTable.id))
      .orderBy(geoCountriesTable.name);
    if (continentId) {
      const rows = await q.where(eq(geoCountriesTable.continentId, continentId));
      res.json(rows);
    } else {
      const rows = await q;
      res.json(rows);
    }
  } catch (err) { dbError(res, err); }
});

router.post("/admin/geo/countries", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = z.object({
    continentId: z.number().int().positive(),
    name: z.string().min(1).max(200),
    code: z.string().min(1).max(10),
    dialCode: z.string().max(10).optional(),
    currency: z.string().max(10).optional(),
    currencySymbol: z.string().max(5).optional(),
    timezone: z.string().max(50).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.insert(geoCountriesTable).values(parsed.data).returning();
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Country code already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/geo/countries/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = z.object({
    name: z.string().min(1).max(200).optional(),
    code: z.string().min(1).max(10).optional(),
    dialCode: z.string().max(10).optional(),
    currency: z.string().max(10).optional(),
    currencySymbol: z.string().max(5).optional(),
    timezone: z.string().max(50).optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(geoCountriesTable).set(parsed.data).where(eq(geoCountriesTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.get("/admin/geo/states", ...auth, async (req, res) => {
  try {
    const countryId = req.query.countryId ? parseInt(req.query.countryId as string) : null;
    let q = db.select({
      id: geoStatesTable.id,
      countryId: geoStatesTable.countryId,
      name: geoStatesTable.name,
      code: geoStatesTable.code,
      isActive: geoStatesTable.isActive,
      createdAt: geoStatesTable.createdAt,
      countryName: geoCountriesTable.name,
    }).from(geoStatesTable)
      .leftJoin(geoCountriesTable, eq(geoStatesTable.countryId, geoCountriesTable.id))
      .orderBy(geoStatesTable.name);
    if (countryId) {
      const rows = await q.where(eq(geoStatesTable.countryId, countryId));
      res.json(rows);
    } else {
      const rows = await q;
      res.json(rows);
    }
  } catch (err) { dbError(res, err); }
});

router.post("/admin/geo/states", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = z.object({
    countryId: z.number().int().positive(),
    name: z.string().min(1).max(200),
    code: z.string().max(10).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.insert(geoStatesTable).values(parsed.data).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/admin/geo/states/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = z.object({
    name: z.string().min(1).max(200).optional(),
    code: z.string().max(10).optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(geoStatesTable).set(parsed.data).where(eq(geoStatesTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.get("/admin/geo/cities", ...auth, async (req, res) => {
  try {
    const stateId = req.query.stateId ? parseInt(req.query.stateId as string) : null;
    let q = db.select({
      id: geoCitiesTable.id,
      stateId: geoCitiesTable.stateId,
      name: geoCitiesTable.name,
      pincode: geoCitiesTable.pincode,
      isActive: geoCitiesTable.isActive,
      createdAt: geoCitiesTable.createdAt,
      stateName: geoStatesTable.name,
    }).from(geoCitiesTable)
      .leftJoin(geoStatesTable, eq(geoCitiesTable.stateId, geoStatesTable.id))
      .orderBy(geoCitiesTable.name);
    if (stateId) {
      const rows = await q.where(eq(geoCitiesTable.stateId, stateId));
      res.json(rows);
    } else {
      const rows = await q;
      res.json(rows);
    }
  } catch (err) { dbError(res, err); }
});

router.post("/admin/geo/cities", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = z.object({
    stateId: z.number().int().positive(),
    name: z.string().min(1).max(200),
    pincode: z.string().max(20).optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.insert(geoCitiesTable).values(parsed.data).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/admin/geo/cities/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = z.object({
    name: z.string().min(1).max(200).optional(),
    pincode: z.string().max(20).optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(geoCitiesTable).set(parsed.data).where(eq(geoCitiesTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.get("/admin/geo/hierarchy", ...auth, async (_req, res) => {
  try {
    const continents = await db.select().from(geoContinentsTable).orderBy(geoContinentsTable.name);
    const countries = await db.select().from(geoCountriesTable).orderBy(geoCountriesTable.name);
    const states = await db.select().from(geoStatesTable).orderBy(geoStatesTable.name);
    const cities = await db.select().from(geoCitiesTable).orderBy(geoCitiesTable.name);
    const branches = await db.select().from(authBranchesTable).orderBy(authBranchesTable.name);
    res.json({ continents, countries, states, cities, branches });
  } catch (err) { dbError(res, err); }
});

// ── Admin Alert Email Digest Settings ──
// Restricted to org/super admins. The admin alert digest is org-wide infra
// configuration so we don't scope it by branch.

const adminOnly: RequestHandler[] = [
  requireAuth,
  requireRole("org_admin", "super_admin"),
];

router.get("/admin/alert-digest-settings", ...adminOnly, async (_req, res) => {
  try {
    const s = await getDigestSettings();
    res.json(s);
  } catch (err) { dbError(res, err); }
});

const digestUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  frequency: z.enum(["off", "hourly", "daily", "weekly"]).optional(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  minuteOfHour: z.number().int().min(0).max(59).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  timezone: z.string().min(1).max(64).optional(),
}).strict();

router.patch("/admin/alert-digest-settings", ...adminOnly, async (req, res) => {
  const parsed = digestUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const updated = await updateDigestSettings(parsed.data as {
      enabled?: boolean;
      frequency?: DigestFrequency;
      hourOfDay?: number;
      minuteOfHour?: number;
      dayOfWeek?: number;
      timezone?: string;
    });
    res.json(updated);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    res.status(400).json({ error: msg });
  }
});

router.post("/admin/alert-digest-settings/send-now", ...adminOnly, async (_req, res) => {
  try {
    const r = await runAdminAlertDigest({ force: true });
    res.json(r);
  } catch (err) { dbError(res, err); }
});

// ── Background Job Queue Stats (Phase 2 batch 2b) ──
// Org/super admin only. Returns per-queue depth (waiting/active/completed/
// failed/delayed) and the most-recent permanently-failed jobs so operators
// can spot worker problems without shelling into Redis.

// ── Database Backups (Phase 2 batch 2c) ──
// Org/super admin only. Trigger an on-demand pg_dump → App Storage backup
// (e.g. before risky migrations) and inspect existing backups.

router.post("/admin/backup/run", ...adminOnly, async (_req, res) => {
  try {
    const r = await runDatabaseBackup();
    if (!r.success) { res.status(500).json(r); return; }
    res.json(r);
  } catch (err) { dbError(res, err); }
});

router.get("/admin/backup/list", ...adminOnly, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 30)));
    const items = await listRecentBackups(limit);
    res.json({ items, count: items.length });
  } catch (err) { dbError(res, err); }
});

router.get("/admin/queue/stats", ...adminOnly, async (_req, res) => {
  try {
    const q = getQueueAdapter();
    const queues = q.listQueues();
    const stats = await Promise.all(
      queues.map(async (name) => ({ name, ...(await q.stats(name)) }))
    );
    res.json({
      backend: q.kind,
      queues: stats,
      recentFailures: q.recentFailures(20),
    });
  } catch (err) { dbError(res, err); }
});

export default router;
