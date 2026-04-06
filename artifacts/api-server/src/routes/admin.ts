import { Router, type RequestHandler } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { db } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import {
  orgSettingsTable, authBranchesTable, authUsersTable,
  ROLES, ROLE_PERMISSIONS,
} from "@workspace/db";
import { departmentsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../middleware/auth";

const router = Router();
const auth: RequestHandler[] = [requireAuth, requireRole("org_admin", "branch_admin")];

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

router.patch("/admin/org", ...auth, async (req, res) => {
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
  city: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().max(200).optional(),
}).strict();

const branchUpdateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  branchType: z.enum(["headquarters", "branch", "clinic", "health_center", "diagnostic_center", "warehouse"]).optional(),
  isCentralWarehouse: z.boolean().optional(),
  address: z.string().optional(),
  city: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  phone: z.string().max(20).optional(),
  email: z.string().max(200).optional(),
  isActive: z.boolean().optional(),
}).strict();

router.post("/admin/branches", ...auth, async (req, res) => {
  const parsed = branchCreateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.insert(authBranchesTable).values(parsed.data).returning();
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Branch code already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/branches/:id", ...auth, async (req, res) => {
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
    const rows = await db.select({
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
      .leftJoin(authBranchesTable, eq(authUsersTable.branchId, authBranchesTable.id))
      .orderBy(authUsersTable.id);
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

const userCreateSchema = z.object({
  username: z.string().min(3).max(100),
  password: z.string().min(6),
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

router.post("/admin/users", ...auth, async (req, res) => {
  const parsed = userCreateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const { password, ...rest } = parsed.data;
    const [row] = await db.insert(authUsersTable).values({ ...rest, passwordHash }).returning();
    res.status(201).json({ id: row.id, username: row.username, fullName: row.fullName, role: row.role });
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Username already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/users/:id", ...auth, async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = userUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(authUsersTable).set({ ...parsed.data, updatedAt: new Date() }).where(eq(authUsersTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ id: row.id, username: row.username, fullName: row.fullName, role: row.role, isActive: row.isActive });
  } catch (err) { dbError(res, err); }
});

router.post("/admin/users/:id/reset-password", ...auth, async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ newPassword: z.string().min(6) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: "Password must be at least 6 characters" }); return; }
  try {
    const passwordHash = await bcrypt.hash(body.data.newPassword, 10);
    const [row] = await db.update(authUsersTable).set({ passwordHash, updatedAt: new Date() }).where(eq(authUsersTable.id, id)).returning();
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

router.post("/admin/departments", ...auth, async (req, res) => {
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

router.patch("/admin/departments/:id", ...auth, async (req, res) => {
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

export default router;
