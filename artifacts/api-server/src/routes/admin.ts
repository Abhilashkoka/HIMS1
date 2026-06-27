import { Router, type RequestHandler } from "express";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { db } from "@workspace/db";
import { eq, sql, and } from "drizzle-orm";
import {
  orgSettingsTable, authBranchesTable, authUsersTable,
  authOrganizationsTable, authEntitiesTable, authBranchEntityLinksTable,
  ROLES, ROLE_PERMISSIONS,
  geoContinentsTable, geoCountriesTable, geoStatesTable, geoCitiesTable,
} from "@workspace/db";
import { paramId } from "../lib/query";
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
  validateRecipients,
  runAdminAlertDigest,
  previewDigest,
  listDigestSettingsAudit,
  countDigestSettingsAudit,
  type DigestFrequency,
  type RecipientValidationReport,
} from "../services/admin-alert-digest";
import {
  getPurgerDigestSettings,
  updatePurgerDigestSettings,
  runPurgerDigest,
  listPurgerDigestLog,
  collectPurgerActivity,
  getPurgerDigestRecipients,
} from "../services/webhook-purger-digest";
import {
  getDigestOverdueAlertState,
} from "../services/webhook-purger-digest-overdue-alert";
import {
  getPurgerAlertSettings,
  updatePurgerAlertSettings,
  rotatePurgerAlertSigningSecret,
  listPurgerAlertState,
  runPurgerAlertTest,
  runPurgerAlertTestForUrl,
  listWebhookDeliverySummaries,
  listWebhookAlertDeliveries,
  countWebhookAlertDeliveries,
  listPurgerAlertHistory,
  getAlertHistoryPruneStatus,
  resendWebhookDelivery,
} from "../services/webhook-purger-alert";
import { isFilterRescuePurgerDisarmed } from "../services/public-api/webhooks";
import {
  getOrgRedactionKeyList,
  setOrgRedactionKeys,
  DEFAULT_REDACTED_PAYLOAD_FIELD_NAMES,
  MAX_REDACTION_KEYS,
  MAX_REDACTION_KEY_LENGTH,
} from "../services/public-api/webhooks";
import {
  getStallCountAlertSettings,
  getStallCountAlertState,
  updateStallCountAlertSettings,
} from "../services/webhook-purger-stall-count-alert";
import {
  getFilterRescueDigestSettings,
  updateFilterRescueDigestSettings,
  listFilterRescueDigestLog,
  runFilterRescueDigest,
  runFilterRescueDigestForOrg,
} from "../services/webhook-filter-rescue-digest";
import {
  getBillsSlowQueryDigestSettings,
  updateBillsSlowQueryDigestSettings,
  listBillsSlowQueryDigestLog,
  runBillsSlowQueryDigest,
  runBillsSlowQueryDigestForOrg,
  runBillsSlowQueryDigestForOrgNow,
} from "../services/bills-slow-queries-digest";
import {
  getFinanceOverrideDigestSettings,
  updateFinanceOverrideDigestSettings,
  listRecentFinanceOverrideDigestSendsPerBranch,
  getOverrideDigestRecipients,
  setOverrideDigestGlobalRecipients,
  setOverrideDigestBranchRecipients,
  listOverrideDigestBranches,
} from "../services/finance-override-digest";
import { computeNextTriggerAt } from "../services/admin-alert-digest-schedule";
import { isEmailConfigured } from "../services/email";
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

// `org_settings` is per-tenant: every row carries the `org_id` of the
// tenant it belongs to. The legacy admin route used to match on
// `org_settings.id` (a surrogate PK) which only worked because the
// historical seed pinned `id = org_id = 1`. As soon as a real
// multi-tenant deploy provisions an org whose surrogate PK doesn't
// match its `org_id`, that pattern silently reads/writes the wrong
// row. Per Task #1148 we always key on `org_id`, sourced from
// `req.user.orgId` (with a `1` fallback to keep the historical
// default-tenant behaviour intact for legacy tokens).
const ADMIN_ORG_ID_FALLBACK = 1;
function adminOrgId(req: { user?: { orgId?: number | null } }): number {
  const v = req.user?.orgId;
  return typeof v === "number" && v > 0 ? v : ADMIN_ORG_ID_FALLBACK;
}

router.get("/admin/org", ...auth, async (req, res) => {
  try {
    const orgId = adminOrgId(req);
    const rows = await db
      .select()
      .from(orgSettingsTable)
      .where(eq(orgSettingsTable.orgId, orgId))
      .limit(1);
    res.json(rows[0] || null);
  } catch (err) { dbError(res, err); }
});

router.patch("/admin/org", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const parsed = orgUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const orgId = adminOrgId(req);
    const rows = await db
      .select()
      .from(orgSettingsTable)
      .where(eq(orgSettingsTable.orgId, orgId))
      .limit(1);
    if (rows.length === 0) {
      // First-run create for this tenant's org_settings row. We only
      // populate `org_id` — `id` auto-fills from the serial sequence
      // and is intentionally NOT used as a tenant discriminator.
      const [row] = await db.insert(orgSettingsTable)
        .values({ ...parsed.data, orgId, updatedAt: new Date() })
        .returning();
      res.json(row);
    } else {
      const [row] = await db
        .update(orgSettingsTable)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(orgSettingsTable.orgId, orgId))
        .returning();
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
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = branchUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(authBranchesTable).set(parsed.data).where(eq(authBranchesTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// Dependency inspector — discovers every table that FKs to auth_branches and
// counts the rows referencing the given branch, so admins know exactly what to
// clean up before a hard delete.
function categoriseBranchTable(table: string): string {
  if (table.startsWith("auth_")) return "Auth & access";
  if (table.startsWith("hr_")) return "Human resources";
  if (table.startsWith("inv_") || table.startsWith("pos_") || table === "auto_indents" || table === "consumption_history" || table === "dead_stock_flags" || table === "par_levels" || table === "stock_count_schedules" || table === "assets") return "Inventory & assets";
  if (table.startsWith("pharmacy_") || table.startsWith("narcotic_") || table === "dispense_orders") return "Pharmacy";
  if (table === "wards" || table === "ot_rooms" || table.startsWith("ipd_")) return "IPD & wards";
  if (table.startsWith("opd_")) return "OPD";
  if (table.startsWith("bill_") || table.startsWith("insurance_") || table === "preauth_requests" || table === "cghs_transactions" || table === "echs_transactions" || table === "pmjay_transactions" || table === "tpa_master" || table === "audit_trail_tpa" || table === "corporate_accounts" || table === "credit_accounts" || table === "fraud_alerts") return "Billing & insurance";
  if (table === "budget_allocations" || table === "counters" || table === "risk_scores" || table === "protocol_adherence_log" || table === "recall_branch_actions") return "Other";
  return "Other";
}

router.get("/admin/branches/:id/dependencies", requireAuth, requireRbac("admin",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    // Discover all FK relationships pointing at auth_branches at runtime so the
    // list stays in sync with schema changes — no hand-maintained whitelist.
    const fkRows = await db.execute(sql`
      SELECT tc.table_name AS table_name, kcu.column_name AS column_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name
       AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name
       AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND ccu.table_name = 'auth_branches'
        AND ccu.table_schema = 'public'
      ORDER BY tc.table_name, kcu.column_name
    `);

    const fks: { table_name: string; column_name: string }[] = (fkRows as any).rows ?? (fkRows as any);
    type Dep = { table: string; column: string; count: number; category: string };
    const deps: Dep[] = [];

    const { pool } = await import("@workspace/db");
    await Promise.all(fks.map(async (row) => {
      const table = String(row.table_name);
      const column = String(row.column_name);
      try {
        // Identifiers come from information_schema (Postgres-validated names),
        // so quoting them is safe; the branch id is still a bound parameter.
        const r = await pool.query(`SELECT COUNT(*)::int AS c FROM "${table}" WHERE "${column}" = $1`, [id]);
        const count = Number(r.rows?.[0]?.c ?? 0);
        if (count > 0) {
          deps.push({ table, column, count, category: categoriseBranchTable(table) });
        }
      } catch (e) {
        console.error(`[branch-deps] count failed for ${table}.${column}:`, e);
      }
    }));

    // Group by category for the UI
    const byCategory: Record<string, { table: string; column: string; count: number }[]> = {};
    for (const d of deps) {
      (byCategory[d.category] ||= []).push({ table: d.table, column: d.column, count: d.count });
    }
    for (const k of Object.keys(byCategory)) byCategory[k].sort((a, b) => b.count - a.count);

    const totalRows = deps.reduce((acc, d) => acc + d.count, 0);
    const totalTables = deps.length;
    res.json({ branchId: id, totalTables, totalRows, byCategory });
  } catch (err) { dbError(res, err); }
});

router.delete("/admin/branches/:id", requireAuth, requireRbac("admin",null,null,"delete"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.delete(authBranchesTable).where(eq(authBranchesTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ success: true, id });
  } catch (err: any) {
    const pgCode = err?.code ?? err?.cause?.code;
    const pgTable = err?.table ?? err?.cause?.table;
    if (pgCode === "23503") {
      const ref = pgTable ? ` (referenced by ${pgTable})` : "";
      res.status(409).json({ error: `Cannot delete: branch is still in use${ref}. Reassign or remove the linked records (users, doctors, patients, visits, beds, etc.) first, or mark the branch inactive instead.` });
      return;
    }
    dbError(res, err);
  }
});

// ==================== ENTITIES (Phase 2 multi-tenancy) ====================

const entityCreateSchema = z.object({
  orgId: z.number().int().positive().optional(),
  name: z.string().min(1).max(200),
  legalName: z.string().max(300).optional().nullable(),
  shortCode: z.string().min(1).max(20),
  entityType: z.enum(["pvt_ltd", "public_ltd", "llp", "partnership", "proprietorship", "trust", "society", "section_8"]).optional(),
  primaryServiceLine: z.enum(["hospital", "clinic", "diagnostic", "pharmacy", "research"]).optional(),
  gstin: z.string().max(15).optional().nullable(),
  pan: z.string().max(10).optional().nullable(),
  cin: z.string().max(21).optional().nullable(),
  drugLicenseNo: z.string().max(50).optional().nullable(),
  nablAccreditationNo: z.string().max(50).optional().nullable(),
  registeredAddress: z.string().optional().nullable(),
  billingAddress: z.string().optional().nullable(),
  invoiceNumberFormat: z.string().max(100).optional().nullable(),
  isActive: z.boolean().optional(),
});

const entityUpdateSchema = entityCreateSchema.partial().extend({
  isActive: z.boolean().optional(),
});

router.get("/admin/entities", ...auth, async (req, res) => {
  try {
    const orgId = (req as any).user?.orgId ?? null;
    const baseQuery = db.select({
      entity: authEntitiesTable,
      branchCount: sql<number>`(SELECT count(DISTINCT branch_id)::int FROM auth_branch_entity_links WHERE entity_id = auth_entities.id)`,
    }).from(authEntitiesTable);
    const rows = orgId
      ? await baseQuery.where(eq(authEntitiesTable.orgId, orgId)).orderBy(authEntitiesTable.id)
      : await baseQuery.orderBy(authEntitiesTable.id);
    res.json(rows.map(r => ({ ...r.entity, branchCount: r.branchCount })));
  } catch (err) { dbError(res, err); }
});

// Helper: load entity, enforce org scope (super_admin can access any org).
async function loadScopedEntity(req: any, id: number) {
  const [entity] = await db.select().from(authEntitiesTable).where(eq(authEntitiesTable.id, id)).limit(1);
  if (!entity) return { ok: false as const, status: 404, error: "Not found" };
  const userOrgId = req.user?.orgId ?? null;
  const isSuper = req.user?.role === "super_admin";
  if (!isSuper && userOrgId && entity.orgId !== userOrgId) {
    return { ok: false as const, status: 404, error: "Not found" };
  }
  return { ok: true as const, entity };
}

router.get("/admin/entities/:id", ...auth, async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const r = await loadScopedEntity(req, id);
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
    const links = await db.select({
      id: authBranchEntityLinksTable.id,
      branchId: authBranchEntityLinksTable.branchId,
      branchName: authBranchesTable.name,
      branchCode: authBranchesTable.code,
      serviceLine: authBranchEntityLinksTable.serviceLine,
      isPrimary: authBranchEntityLinksTable.isPrimary,
      isActive: authBranchEntityLinksTable.isActive,
    })
      .from(authBranchEntityLinksTable)
      .leftJoin(authBranchesTable, eq(authBranchesTable.id, authBranchEntityLinksTable.branchId))
      .where(eq(authBranchEntityLinksTable.entityId, id));
    res.json({ ...r.entity, branches: links });
  } catch (err) { dbError(res, err); }
});

router.post("/admin/entities", requireAuth, requireRbac("admin",null,null,"create"), async (req, res) => {
  const parsed = entityCreateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const userOrgId = (req as any).user?.orgId ?? null;
    const isSuper = (req as any).user?.role === "super_admin";
    let targetOrgId: number | undefined = parsed.data.orgId;
    // Non-super_admins can never specify a different orgId; always pinned to their own org.
    if (!isSuper) targetOrgId = userOrgId ?? undefined;
    if (!targetOrgId) {
      const [firstOrg] = await db.select().from(authOrganizationsTable).limit(1);
      if (!firstOrg) { res.status(400).json({ error: "No organization exists" }); return; }
      targetOrgId = firstOrg.id;
    }
    (parsed.data as any).orgId = targetOrgId;
    const [row] = await db.insert(authEntitiesTable).values(parsed.data as any).returning();
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Short code already exists for this org" }); return; }
    dbError(res, err);
  }
});

router.patch("/admin/entities/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = entityUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const r = await loadScopedEntity(req, id);
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
    const isSuper = (req as any).user?.role === "super_admin";
    const updates: any = { ...parsed.data, updatedAt: new Date() };
    // Prevent non-super_admins from moving entities across orgs.
    if (!isSuper) delete updates.orgId;
    const [row] = await db.update(authEntitiesTable)
      .set(updates)
      .where(eq(authEntitiesTable.id, id))
      .returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Short code already exists for this org" }); return; }
    dbError(res, err);
  }
});

const linkBranchSchema = z.object({
  branchId: z.number().int().positive(),
  serviceLine: z.enum(["hospital", "clinic", "diagnostic", "pharmacy", "research", "opd", "ipd", "lab"]).default("hospital"),
  isPrimary: z.boolean().optional(),
});

router.post("/admin/entities/:id/branches", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = linkBranchSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const r = await loadScopedEntity(req, id);
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
    // Verify branch belongs to same org as the entity.
    const [branch] = await db.select().from(authBranchesTable).where(eq(authBranchesTable.id, parsed.data.branchId)).limit(1);
    if (!branch) { res.status(404).json({ error: "Branch not found" }); return; }
    if (branch.orgId && branch.orgId !== r.entity.orgId) {
      res.status(403).json({ error: "Branch belongs to a different organization" });
      return;
    }
    const [row] = await db.insert(authBranchEntityLinksTable).values({
      orgId: r.entity.orgId,
      entityId: id,
      branchId: parsed.data.branchId,
      serviceLine: parsed.data.serviceLine,
      isPrimary: parsed.data.isPrimary ?? false,
    }).returning();
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Branch is already linked with this service line" }); return; }
    dbError(res, err);
  }
});

router.delete("/admin/entities/:id/branches/:linkId", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  const linkId = paramId(req.params.linkId);
  if (!id || !linkId) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const r = await loadScopedEntity(req, id);
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return; }
    // Ensure the link belongs to the scoped entity (prevents IDOR via linkId).
    const result = await db.delete(authBranchEntityLinksTable).where(
      and(eq(authBranchEntityLinksTable.id, linkId), eq(authBranchEntityLinksTable.entityId, id))
    ).returning();
    if (!result.length) { res.status(404).json({ error: "Link not found" }); return; }
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

// ==================== END ENTITIES ====================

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
  const id = paramId(req.params.id);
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
  const id = paramId(req.params.id);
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

/* ------------------------------------------------------------------ */
/* Admin-side notification preferences (Task #713)                     */
/* ------------------------------------------------------------------ */

/**
 * Admin parallel to `GET /auth/me/notification-prefs`. Lets an org
 * admin read another user's per-channel digest opt-outs from the
 * "Edit user" surface. Branch-scoped admins can only read users that
 * fall inside their branch scope. Audit-trailed so the affected user
 * can see, via `GET /auth/me/notification-prefs`, who last flipped
 * their flags.
 */
router.get("/admin/users/:id/notification-prefs", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const scope = resolveRequestBranchScope(req);
  const [target] = await db.select({ branchId: authUsersTable.branchId, username: authUsersTable.username })
    .from(authUsersTable).where(eq(authUsersTable.id, id)).limit(1);
  if (!target) { res.status(404).json({ error: "Not found" }); return; }
  if (scope !== null && !isBranchAllowed(scope, target.branchId)) {
    res.status(403).json({ error: "User in another branch" });
    return;
  }
  try {
    const { ensureNotificationPrefsTable } = await import("../services/crm/followupDigestService");
    const { ensureHealthDropPrefsColumns, DEFAULT_DROP_THRESHOLD } = await import(
      "../services/crm/healthDropDigestService"
    );
    await ensureNotificationPrefsTable();
    await ensureHealthDropPrefsColumns();
    const r = await db.execute(sql`
      SELECT p.followup_digest_email,
             p.health_drop_digest_email,
             p.health_drop_threshold,
             p.override_digest_email,
             p.alert_digest_email,
             p.updated_at,
             p.updated_by,
             u.username  AS updated_by_username,
             u.full_name AS updated_by_full_name
        FROM user_notification_prefs p
        LEFT JOIN auth_users u ON u.id = p.updated_by
       WHERE p.user_id = ${id}
       LIMIT 1
    `);
    const row = r.rows[0] as {
      followup_digest_email?: boolean;
      health_drop_digest_email?: boolean;
      health_drop_threshold?: number | null;
      override_digest_email?: boolean;
      alert_digest_email?: boolean;
      updated_at?: string | Date | null;
      updated_by?: number | null;
      updated_by_username?: string | null;
      updated_by_full_name?: string | null;
    } | undefined;
    const rawThreshold = row?.health_drop_threshold;
    const rawUpdatedAt = row?.updated_at;
    const updatedById = row?.updated_by == null ? null : Number(row.updated_by);
    res.json({
      userId: id,
      username: target.username,
      followupDigestEmail: row ? row.followup_digest_email !== false : true,
      healthDropDigestEmail: row ? row.health_drop_digest_email !== false : true,
      healthDropThreshold: rawThreshold == null ? null : Number(rawThreshold),
      healthDropThresholdDefault: DEFAULT_DROP_THRESHOLD,
      overrideDigestEmail: row ? row.override_digest_email !== false : true,
      alertDigestEmail: row ? row.alert_digest_email !== false : true,
      updatedAt:
        rawUpdatedAt == null
          ? null
          : rawUpdatedAt instanceof Date
            ? rawUpdatedAt.toISOString()
            : new Date(rawUpdatedAt).toISOString(),
      updatedBy:
        updatedById == null
          ? null
          : {
              userId: updatedById,
              username: row?.updated_by_username ?? null,
              fullName: row?.updated_by_full_name ?? null,
            },
    });
  } catch (err) { dbError(res, err); }
});

router.patch("/admin/users/:id/notification-prefs", requireAuth, requireRbac("admin",null,null,"edit"), async (req, res) => {
  if (!req.user) { res.status(401).json({ error: "Not authenticated" }); return; }
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    followupDigestEmail: z.boolean().optional(),
    healthDropDigestEmail: z.boolean().optional(),
    healthDropThreshold: z
      .union([z.number().int().min(1).max(100), z.null()])
      .optional(),
    overrideDigestEmail: z.boolean().optional(),
    alertDigestEmail: z.boolean().optional(),
  }).safeParse(req.body);
  if (
    !body.success ||
    (body.data.followupDigestEmail === undefined &&
      body.data.healthDropDigestEmail === undefined &&
      body.data.healthDropThreshold === undefined &&
      body.data.overrideDigestEmail === undefined &&
      body.data.alertDigestEmail === undefined)
  ) {
    res.status(400).json({ error: "No supported preference fields supplied" });
    return;
  }
  const scope = resolveRequestBranchScope(req);
  const [target] = await db.select({ branchId: authUsersTable.branchId, username: authUsersTable.username })
    .from(authUsersTable).where(eq(authUsersTable.id, id)).limit(1);
  if (!target) { res.status(404).json({ error: "Not found" }); return; }
  if (scope !== null && !isBranchAllowed(scope, target.branchId)) {
    res.status(403).json({ error: "User in another branch" });
    return;
  }
  try {
    const { ensureNotificationPrefsTable } = await import("../services/crm/followupDigestService");
    const { ensureHealthDropPrefsColumns, DEFAULT_DROP_THRESHOLD } = await import(
      "../services/crm/healthDropDigestService"
    );
    await ensureNotificationPrefsTable();
    await ensureHealthDropPrefsColumns();

    const existing = await db.execute(sql`
      SELECT followup_digest_email,
             health_drop_digest_email,
             health_drop_threshold,
             override_digest_email,
             alert_digest_email
        FROM user_notification_prefs
       WHERE user_id = ${id}
       LIMIT 1
    `);
    const cur = existing.rows[0] as {
      followup_digest_email?: boolean;
      health_drop_digest_email?: boolean;
      health_drop_threshold?: number | null;
      override_digest_email?: boolean;
      alert_digest_email?: boolean;
    } | undefined;

    const followupEnabled =
      body.data.followupDigestEmail !== undefined
        ? body.data.followupDigestEmail
        : cur ? cur.followup_digest_email !== false : true;
    const healthDropEnabled =
      body.data.healthDropDigestEmail !== undefined
        ? body.data.healthDropDigestEmail
        : cur ? cur.health_drop_digest_email !== false : true;
    const healthDropThreshold: number | null =
      body.data.healthDropThreshold !== undefined
        ? body.data.healthDropThreshold
        : cur && cur.health_drop_threshold != null
          ? Number(cur.health_drop_threshold)
          : null;
    const overrideDigestEnabled =
      body.data.overrideDigestEmail !== undefined
        ? body.data.overrideDigestEmail
        : cur ? cur.override_digest_email !== false : true;
    const alertDigestEnabled =
      body.data.alertDigestEmail !== undefined
        ? body.data.alertDigestEmail
        : cur ? cur.alert_digest_email !== false : true;

    const upserted = await db.execute(sql`
      INSERT INTO user_notification_prefs
        (user_id, followup_digest_email, health_drop_digest_email,
         health_drop_threshold, override_digest_email, alert_digest_email,
         updated_at, updated_by)
      VALUES (${id}, ${followupEnabled}, ${healthDropEnabled},
              ${healthDropThreshold}, ${overrideDigestEnabled},
              ${alertDigestEnabled}, NOW(), ${req.user.userId})
      ON CONFLICT (user_id) DO UPDATE
         SET followup_digest_email = EXCLUDED.followup_digest_email,
             health_drop_digest_email = EXCLUDED.health_drop_digest_email,
             health_drop_threshold = EXCLUDED.health_drop_threshold,
             override_digest_email = EXCLUDED.override_digest_email,
             alert_digest_email = EXCLUDED.alert_digest_email,
             updated_at = NOW(),
             updated_by = EXCLUDED.updated_by
      RETURNING updated_at
    `);
    const rawUpdatedAt = (upserted.rows[0] as { updated_at?: string | Date | null } | undefined)?.updated_at;

    // Audit trail — surfaces in the RBAC audit log so the affected
    // user (and other admins) can see who flipped the flag.
    try {
      const { logAdminMutation } = await import("../services/rbac/engine");
      const changed: string[] = [];
      if (body.data.followupDigestEmail !== undefined) changed.push(`followup=${followupEnabled}`);
      if (body.data.healthDropDigestEmail !== undefined) changed.push(`healthDrop=${healthDropEnabled}`);
      if (body.data.healthDropThreshold !== undefined) changed.push(`threshold=${healthDropThreshold ?? "default"}`);
      if (body.data.overrideDigestEmail !== undefined) changed.push(`override=${overrideDigestEnabled}`);
      if (body.data.alertDigestEmail !== undefined) changed.push(`alert=${alertDigestEnabled}`);
      await logAdminMutation({
        orgId: (req as any).user?.orgId ?? 1,
        userId: req.user.userId,
        userName: req.user.username,
        actionKey: "notification_prefs_update",
        moduleKey: "admin_users",
        resourceId: id,
        reason: `target=${target.username}; ${changed.join(", ")}`,
        ipAddress: req.ip,
        userAgent: req.get("user-agent") || undefined,
        apiEndpoint: req.originalUrl,
        httpMethod: req.method,
      });
    } catch { /* audit best-effort */ }

    res.json({
      userId: id,
      username: target.username,
      followupDigestEmail: followupEnabled,
      healthDropDigestEmail: healthDropEnabled,
      healthDropThreshold,
      healthDropThresholdDefault: DEFAULT_DROP_THRESHOLD,
      overrideDigestEmail: overrideDigestEnabled,
      alertDigestEmail: alertDigestEnabled,
      updatedAt:
        rawUpdatedAt == null
          ? null
          : rawUpdatedAt instanceof Date
            ? rawUpdatedAt.toISOString()
            : new Date(rawUpdatedAt).toISOString(),
    });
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
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const parsed = deptUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const [row] = await db.update(departmentsTable).set(parsed.data).where(eq(departmentsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.delete("/admin/departments/:id", requireAuth, requireRbac("admin",null,null,"delete"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.delete(departmentsTable).where(eq(departmentsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ success: true, id });
  } catch (err: any) {
    const pgCode = err?.code ?? err?.cause?.code;
    const pgTable = err?.table ?? err?.cause?.table;
    if (pgCode === "23503") {
      const ref = pgTable ? ` (referenced by ${pgTable})` : "";
      res.status(409).json({ error: `Cannot delete: department is still in use${ref}. Reassign or remove the linked doctors / employees / records first, or mark the department inactive instead.` });
      return;
    }
    dbError(res, err);
  }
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
  const id = paramId(req.params.id);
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
  const id = paramId(req.params.id);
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
  const id = paramId(req.params.id);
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
  const id = paramId(req.params.id);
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

router.get("/admin/alert-digest-settings", ...adminOnly, async (req, res) => {
  try {
    // The high-value override threshold is per-org; cadence/recipients are
    // global. Scope the read to the admin's current org so they see (and
    // later edit) their own tenant's threshold.
    const s = await getDigestSettings(adminOrgId(req));
    res.json(s);
  } catch (err) { dbError(res, err); }
});

export const digestUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  frequency: z.enum(["off", "hourly", "daily", "weekly"]).optional(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  minuteOfHour: z.number().int().min(0).max(59).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  timezone: z.string().min(1).max(64).optional(),
  // Operator-configured global recipient list shared with the weekly
  // finance override digest. Kept small to discourage misuse as a
  // distribution list. Unlike `excludedRecipients`, individual entries
  // are accepted as raw strings here — per-entry validation happens in
  // the service so a single malformed address no longer fails the whole
  // save; the dropped entries are reported back in the response. The
  // raw array is bounded generously so the 50-email cap (and the
  // accompanying "skipped" feedback) is applied by `validateRecipients`.
  extraRecipients: z.array(z.string().max(254)).max(200).optional(),
  // Centralized cross-digest opt-out list. Email addresses placed
  // here are dropped from EVERY digest's recipient list before send
  // (admin alert, finance override, webhook purger, weekly filter
  // dead-end). Same envelope shape as `extraRecipients` for consistency.
  excludedRecipients: z.array(z.string().email().max(254)).max(200).optional(),
  // Amount threshold above which a finance three-way-match override
  // fires an immediate email instead of waiting for the weekly digest.
  // `0` (the default) keeps the legacy "wait for digest" behaviour.
  // Capped at 1e12 so a typo can't wedge the column.
  immediateEmailThreshold: z.number().min(0).max(1e12).optional(),
}).strict();

router.patch("/admin/alert-digest-settings", ...adminOnly, async (req, res) => {
  const parsed = digestUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const updated = await updateDigestSettings(
      parsed.data as {
        enabled?: boolean;
        frequency?: DigestFrequency;
        hourOfDay?: number;
        minuteOfHour?: number;
        dayOfWeek?: number;
        timezone?: string;
        extraRecipients?: string[];
        excludedRecipients?: string[];
        immediateEmailThreshold?: number;
      },
      { userId: req.user?.userId ?? null, username: req.user?.username ?? null },
      // The threshold edit lands on the admin's current org; global fields
      // (cadence/recipients) still write to the shared singleton row.
      adminOrgId(req),
    );
    // When the admin edited the "Additional recipients" list, attach a
    // per-entry validation report so the UI can show "N saved, M skipped"
    // and name the dropped entries. Only included when the field was part
    // of the request — a settings-only save (e.g. just toggling enabled)
    // shouldn't claim it touched recipients.
    const body: typeof updated & {
      extraRecipientsReport?: RecipientValidationReport;
    } = { ...updated };
    if (parsed.data.extraRecipients !== undefined) {
      body.extraRecipientsReport = validateRecipients(
        parsed.data.extraRecipients,
      );
    }
    res.json(body);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    res.status(400).json({ error: msg });
  }
});

// Paged read of the digest-settings change history. Restricted to the
// same org/super admins that can edit the settings. `limit` caps the
// page size (1..100, default 20) and `offset` (>= 0, default 0) walks
// back through older entries. The response includes `total` so the UI
// can show "X–Y of N" and enable/disable the older/newer page buttons.
const digestAuditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
}).strict();

router.get("/admin/alert-digest-settings/audit", ...adminOnly, async (req, res) => {
  const parsed = digestAuditQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const limit = parsed.data.limit ?? 20;
  const offset = parsed.data.offset ?? 0;
  try {
    const [entries, total] = await Promise.all([
      listDigestSettingsAudit(limit, offset),
      countDigestSettingsAudit(),
    ]);
    res.json({ entries, total, limit, offset });
  } catch (err) { dbError(res, err); }
});

router.post("/admin/alert-digest-settings/send-now", ...adminOnly, async (_req, res) => {
  try {
    const r = await runAdminAlertDigest({ force: true });
    res.json(r);
  } catch (err) { dbError(res, err); }
});

// Preview the next scheduled digest with optional unsaved overrides applied.
// Read-only — never sends an email — so the admin settings UI can show a
// live preview as the form is being edited. All settings fields are accepted
// as query params so the call can be a plain GET that benefits from React
// Query caching keyed by URL.
const digestPreviewQuerySchema = z.object({
  enabled: z.enum(["true", "false"]).optional(),
  frequency: z.enum(["off", "hourly", "daily", "weekly"]).optional(),
  hourOfDay: z.coerce.number().int().min(0).max(23).optional(),
  minuteOfHour: z.coerce.number().int().min(0).max(59).optional(),
  dayOfWeek: z.coerce.number().int().min(0).max(6).optional(),
  timezone: z.string().min(1).max(64).optional(),
  // Recipient-related settings are accepted as comma/semicolon/newline
  // separated strings (a single GET-friendly param each) so the preview
  // can reflect unsaved edits to the extras and opt-out lists live. The
  // service re-validates/normalises each address.
  extraRecipients: z.string().max(8192).optional(),
  excludedRecipients: z.string().max(8192).optional(),
}).strict();

function splitRecipientParam(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

router.get("/admin/alert-digest-settings/preview", ...adminOnly, async (req, res) => {
  const parsed = digestPreviewQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const q = parsed.data;
  const overrides: {
    enabled?: boolean;
    frequency?: DigestFrequency;
    hourOfDay?: number;
    minuteOfHour?: number;
    dayOfWeek?: number;
    timezone?: string;
    extraRecipients?: string[];
    excludedRecipients?: string[];
  } = {};
  if (q.enabled !== undefined) overrides.enabled = q.enabled === "true";
  if (q.frequency !== undefined) overrides.frequency = q.frequency;
  if (q.hourOfDay !== undefined) overrides.hourOfDay = q.hourOfDay;
  if (q.minuteOfHour !== undefined) overrides.minuteOfHour = q.minuteOfHour;
  if (q.dayOfWeek !== undefined) overrides.dayOfWeek = q.dayOfWeek;
  if (q.timezone !== undefined) overrides.timezone = q.timezone;
  if (q.extraRecipients !== undefined)
    overrides.extraRecipients = splitRecipientParam(q.extraRecipients);
  if (q.excludedRecipients !== undefined)
    overrides.excludedRecipients = splitRecipientParam(q.excludedRecipients);
  try {
    const preview = await previewDigest(overrides);
    res.json(preview);
  } catch (err) { dbError(res, err); }
});

// ── Finance Override Weekly Digest Settings ──
// Lets finance leads (and org/super admins) pick the day-of-week, hour,
// minute, and timezone for the weekly three-way-match override email
// without a redeploy. The settings row is a singleton that mirrors
// `admin_alert_digest_settings`; the env vars are still honoured as seed
// values when the row is first created. `enabled=false` makes the
// scheduler a no-op without removing the row.

// Authorization uses the `finance` RBAC module so any role mapped to
// finance — including `finance_manager`, `cfo`, and `accounts_executive` —
// can read/update the schedule. Org/super admins are bypassed automatically
// by `requireRbac`. We deliberately do NOT expose a "send now" endpoint:
// the digest is process-global and crosses every active branch in the org,
// so a force-send button would be a broken-access-control risk in
// multi-tenant deployments. Finance leads can still bring the next send
// forward by lowering the configured day/time and toggling enabled on.

router.get(
  "/admin/finance-override-digest-settings",
  requireAuth,
  requireRbac("finance", null, null, "view"),
  async (req, res) => {
    try {
      const s = await getFinanceOverrideDigestSettings();
      // Strictly-future next fire time computed from the saved cadence. Null
      // when the digest is disabled (the UI renders this as "paused").
      const nextSend = computeNextTriggerAt(s, new Date());
      const scope = resolveRequestBranchScope(req);
      const recentSends = await listRecentFinanceOverrideDigestSendsPerBranch({
        orgId: req.user?.orgId ?? null,
        branchScope: scope,
        limit: 50,
      });
      res.json({
        ...s,
        smtpConfigured: isEmailConfigured(),
        nextSendAt: nextSend ? nextSend.toISOString() : null,
        recentSends,
      });
    } catch (err) { dbError(res, err); }
  },
);

const financeOverrideDigestUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  minuteOfHour: z.number().int().min(0).max(59).optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  timezone: z.string().min(1).max(64).optional(),
  emailEmptyWeeks: z.boolean().optional(),
}).strict();

router.put(
  "/admin/finance-override-digest-settings",
  requireAuth,
  requireRbac("finance", null, null, "edit"),
  async (req, res) => {
    const parsed = financeOverrideDigestUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      const updated = await updateFinanceOverrideDigestSettings(parsed.data);
      res.json({ ...updated, smtpConfigured: isEmailConfigured() });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Update failed";
      res.status(400).json({ error: msg });
    }
  },
);

// ── Weekly Override Digest Recipients ──
// Admin-managed recipient lists for the weekly override digest: a global
// "always include" list and a per-branch list. Both are unioned into the
// role-derived finance leads when a branch digest (and the immediate
// high-value override email) is sent, so finance teams can add/remove
// recipients without a redeploy. Org/super admins are bypassed by
// `requireRbac`; branch-scoped finance leads only see and edit branches in
// their scope.

async function buildOverrideDigestRecipientsResponse(req: any) {
  const cfg = await getOverrideDigestRecipients();
  const scope = resolveRequestBranchScope(req);
  const branches = await listOverrideDigestBranches({
    orgId: req.user?.orgId ?? null,
    branchScope: scope,
  });
  return {
    global: cfg.global,
    branches: branches.map(b => ({
      branchId: b.branchId,
      branchName: b.branchName,
      branchCode: b.branchCode,
      emails: cfg.byBranch[b.branchId] ?? [],
    })),
  };
}

router.get(
  "/admin/finance-override-digest-recipients",
  requireAuth,
  requireRbac("finance", null, null, "view"),
  async (req, res) => {
    try {
      res.json(await buildOverrideDigestRecipientsResponse(req));
    } catch (err) {
      dbError(res, err);
    }
  },
);

const financeOverrideDigestRecipientsSchema = z
  .object({
    scope: z.enum(["global", "branch"]),
    branchId: z.number().int().optional(),
    emails: z.array(z.string()).max(500),
  })
  .strict()
  .refine(d => d.scope !== "branch" || d.branchId != null, {
    message: "branchId is required when scope is 'branch'",
  });

router.patch(
  "/admin/finance-override-digest-recipients",
  requireAuth,
  requireRbac("finance", null, null, "edit"),
  async (req, res) => {
    const parsed = financeOverrideDigestRecipientsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      let report;
      if (parsed.data.scope === "global") {
        report = await setOverrideDigestGlobalRecipients(parsed.data.emails);
      } else {
        const branchId = parsed.data.branchId as number;
        if (!isBranchAllowed(resolveRequestBranchScope(req), branchId)) {
          res.status(403).json({ error: "Branch not allowed" });
          return;
        }
        report = await setOverrideDigestBranchRecipients(
          branchId,
          parsed.data.emails,
        );
      }
      const refreshed = await buildOverrideDigestRecipientsResponse(req);
      res.json({ report, ...refreshed });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Update failed";
      res.status(400).json({ error: msg });
    }
  },
);

// ── Webhook Purger Daily Digest Settings ──
// Restricted to org/super admins. The purgers are process-global background
// jobs so the digest is org-wide infra configuration, mirroring the alert
// digest above.

router.get("/admin/webhook-purger-digest-settings", ...adminOnly, async (_req, res) => {
  try {
    const s = await getPurgerDigestSettings();
    res.json({ ...s, smtpConfigured: isEmailConfigured() });
  } catch (err) { dbError(res, err); }
});

const purgerDigestUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  minuteOfHour: z.number().int().min(0).max(59).optional(),
  timezone: z.string().min(1).max(64).optional(),
  // Operator-configured global recipient list. Capped to discourage misuse
  // as a distribution list — for large groups, route through a mailing list
  // alias.
  extraRecipients: z.array(z.string().email().max(254)).max(50).optional(),
  // Task #1408 — overdue-alert grace window + reminder cadence tunables.
  // Bounds mirror OVERDUE_*_HOURS_{MIN,MAX} in webhook-purger-digest.ts.
  overdueGraceHours: z.number().int().min(0).max(168).optional(),
  overdueRepeatHours: z.number().int().min(1).max(168).optional(),
}).strict();

router.patch("/admin/webhook-purger-digest-settings", ...adminOnly, async (req, res) => {
  const parsed = purgerDigestUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const updated = await updatePurgerDigestSettings(parsed.data);
    res.json(updated);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    res.status(400).json({ error: msg });
  }
});

router.post("/admin/webhook-purger-digest-settings/send-now", ...adminOnly, async (_req, res) => {
  try {
    const r = await runPurgerDigest({ force: true });
    res.json(r);
  } catch (err) { dbError(res, err); }
});

// Task #506: surface the same 24h activity totals the daily purger digest
// email summarises so admins clicking the email's "open the Webhooks page"
// link land on a card whose numbers agree with what they just read. We
// reuse `collectPurgerActivity` (the same helper the digest uses) over a
// `now - 24h` window so the two views can never drift. No idempotency
// state is touched here — the route is read-only.
//
// Task #517: also compute a previous-24h window (now-48h … now-24h) and
// return it under `previous` so the card can render a small "vs previous
// 24h" delta beside each metric. The current-window numbers continue to
// live at the top level (deliveryBody / sharedViewEvents) so the daily
// digest email and any other existing consumer keep working unchanged.
//
// Task #1297: accept an optional `baseline=prev24h|avg7d` query param so
// admins can switch the comparison window from the noisy previous-24h
// block to a steadier 7-day rolling average (computed over the 7 days
// immediately preceding the current 24h window, with tick-counted
// metrics scaled down to a per-day equivalent so the existing delta
// math on the frontend keeps working). Defaults to `prev24h` for
// backwards compatibility — older clients (and the digest email link)
// keep seeing the same payload.
router.get("/admin/webhook-purger-digest-activity", ...adminOnly, async (req, res) => {
  try {
    const baselineRaw = typeof req.query.baseline === "string" ? req.query.baseline : "prev24h";
    const baseline: "prev24h" | "avg7d" =
      baselineRaw === "avg7d" ? "avg7d" : "prev24h";
    const windowTo = new Date();
    const windowFrom = new Date(windowTo.getTime() - 24 * 60 * 60 * 1000);
    if (baseline === "avg7d") {
      const previousTo = windowFrom;
      const previousFrom = new Date(previousTo.getTime() - 7 * 24 * 60 * 60 * 1000);
      const [activity, previousRaw] = await Promise.all([
        collectPurgerActivity(windowFrom, windowTo),
        collectPurgerActivity(previousFrom, previousTo),
      ]);
      const scale = (block: typeof previousRaw.deliveryBody) => ({
        ...block,
        ticks: Math.round(block.ticks / 7),
        cleared: Math.round(block.cleared / 7),
        failures: Math.round(block.failures / 7),
        nearCap: Math.round(block.nearCap / 7),
      });
      res.json({
        ...activity,
        baseline,
        previous: {
          windowFrom: previousRaw.windowFrom,
          windowTo: previousRaw.windowTo,
          deliveryBody: scale(previousRaw.deliveryBody),
          sharedViewEvents: scale(previousRaw.sharedViewEvents),
        },
      });
      return;
    }
    const previousTo = windowFrom;
    const previousFrom = new Date(previousTo.getTime() - 24 * 60 * 60 * 1000);
    const [activity, previous] = await Promise.all([
      collectPurgerActivity(windowFrom, windowTo),
      collectPurgerActivity(previousFrom, previousTo),
    ]);
    res.json({ ...activity, baseline, previous });
  } catch (err) { dbError(res, err); }
});

router.get("/admin/webhook-purger-digest-log", ...adminOnly, async (req, res) => {
  try {
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 20;
    const entries = await listPurgerDigestLog(limit);
    res.json({ smtpConfigured: isEmailConfigured(), entries });
  } catch (err) { dbError(res, err); }
});

// Task #1409 — read-only snapshot of the passive "digest overdue"
// email alerter's singleton state row so the Webhooks page can show
// admins whether (and when) the overdue alert email last went out,
// without making them dig through their inbox. The recipient count
// reflects the current digest recipient list (the same audience the
// alert email targets) and the repeat window mirrors the throttle the
// alerter applies between reminder emails.
router.get(
  "/admin/webhook-purger-digest-overdue-alert-state",
  ...adminOnly,
  async (_req, res) => {
    try {
      const state = await getDigestOverdueAlertState();
      const settings = await getPurgerDigestSettings();
      const recipients = await getPurgerDigestRecipients(
        settings.extraRecipients,
      );
      res.json({
        ...state,
        repeatHours: settings.overdueRepeatHours,
        recipientCount: recipients.length,
      });
    } catch (err) { dbError(res, err); }
  },
);

// ── Webhook Filter Dead-End Digest Settings (Task #599) ──
// Replaces the env-var-only configuration of the weekly filter dead-end
// digest with a singleton table-backed settings panel: enabled,
// dayOfWeek, hourOfDay, minuteOfHour, timezone, extra_recipients. The
// env vars (`WEBHOOK_FILTER_RESCUE_DIGEST_*`) are still honoured as the
// seed values when the row is first created so existing deploys keep
// the same defaults. Mirrors the webhook-purger-digest endpoints.

router.get(
  "/admin/webhook-filter-rescue-digest-settings",
  ...adminOnly,
  async (_req, res) => {
    try {
      const s = await getFilterRescueDigestSettings();
      res.json({ ...s, smtpConfigured: isEmailConfigured() });
    } catch (err) { dbError(res, err); }
  },
);

const filterRescueDigestUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  minuteOfHour: z.number().int().min(0).max(59).optional(),
  timezone: z.string().min(1).max(64).optional(),
  // Capped to discourage misuse as a distribution list — for large
  // groups, route through a mailing list alias.
  extraRecipients: z.array(z.string().email().max(254)).max(50).optional(),
}).strict();

router.patch(
  "/admin/webhook-filter-rescue-digest-settings",
  ...adminOnly,
  async (req, res) => {
    const parsed = filterRescueDigestUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      const updated = await updateFilterRescueDigestSettings(parsed.data);
      res.json({ ...updated, smtpConfigured: isEmailConfigured() });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Update failed";
      res.status(400).json({ error: msg });
    }
  },
);

router.post(
  "/admin/webhook-filter-rescue-digest-settings/send-now",
  ...adminOnly,
  async (_req, res) => {
    try {
      const results = await runFilterRescueDigest({ force: true });
      res.json({ results });
    } catch (err) { dbError(res, err); }
  },
);

// Task #600: surface the per-send rows from
// `webhook_filter_rescue_digest_log` so admins can confirm "yes, the
// Tuesday digest went out" without grepping server logs. The underlying
// helper (`listFilterRescueDigestLog`) writes one row per (org_id,
// period_id) for every send AND every intentional skip
// ("skipped_no_events", "skipped_no_recipients", …), so this endpoint
// returns the most recent N rows in send order. Read-only — no
// idempotency state is touched here. Same shape/limit handling as the
// purger digest log endpoint above so the admin UI can reuse the same
// rendering pattern.
router.get("/admin/webhook-filter-rescue-digest-log", ...adminOnly, async (req, res) => {
  try {
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 20;
    const entries = await listFilterRescueDigestLog(limit);
    res.json({ entries });
  } catch (err) { dbError(res, err); }
});

// Resend an entry from the Filter dead-end digest history. The
// caller must identify the exact row to recover from (orgId +
// periodId); the service-side wrapper validates that the row exists
// and has a recoverable status (`send_failed` /
// `skipped_no_recipients`) before sending. org_admin callers may
// only resend rows scoped to their own org; super_admin can resend
// any.
export const filterRescueDigestResendBodySchema = z.object({
  orgId: z.number().int().positive(),
  periodId: z.string().min(1).max(128),
}).strict();

router.post(
  "/admin/webhook-filter-rescue-digest-log/resend",
  ...adminOnly,
  async (req, res) => {
    const parsed = filterRescueDigestResendBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { orgId, periodId } = parsed.data;
    const callerOrgId = req.user?.orgId ?? null;
    const isSuper = req.user?.role === "super_admin";
    if (!isSuper && callerOrgId !== orgId) {
      res.status(403).json({ error: "Forbidden: cross-org resend" });
      return;
    }
    try {
      const result = await runFilterRescueDigestForOrg(orgId, periodId);
      if (result.status === "org_not_found") {
        res.status(404).json({ error: "Org not found" });
        return;
      }
      if (result.status === "row_not_found") {
        res.status(404).json({ error: "History row not found" });
        return;
      }
      if (result.status === "row_not_recoverable") {
        res.status(409).json({
          error: "History row is not recoverable (only send_failed and skipped_no_recipients can be resent)",
        });
        return;
      }
      res.json({ result });
    } catch (err) { dbError(res, err); }
  },
);

// ── Weekly Slow /v1/bills Digest ──
// Mirrors the webhook filter-rescue digest endpoints, but PER-ORG: each
// tenant has its own settings row (enabled, dayOfWeek, hourOfDay,
// minuteOfHour, timezone, extra_recipients), keyed by org_id. Settings
// GET/PATCH and send-now are scoped to the caller's org via
// adminOrgId(req); super_admin may fan out / view all orgs. The env vars
// (`BILLS_SLOW_QUERY_DIGEST_*`) only seed per-org defaults and act as a
// global scheduler kill-switch.

router.get(
  "/admin/bills-slow-query-digest-settings",
  ...adminOnly,
  async (req, res) => {
    try {
      const s = await getBillsSlowQueryDigestSettings(adminOrgId(req));
      res.json({ ...s, smtpConfigured: isEmailConfigured() });
    } catch (err) { dbError(res, err); }
  },
);

const billsSlowQueryDigestUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  hourOfDay: z.number().int().min(0).max(23).optional(),
  minuteOfHour: z.number().int().min(0).max(59).optional(),
  timezone: z.string().min(1).max(64).optional(),
  // Capped to discourage misuse as a distribution list — for large
  // groups, route through a mailing list alias.
  extraRecipients: z.array(z.string().email().max(254)).max(50).optional(),
}).strict();

router.patch(
  "/admin/bills-slow-query-digest-settings",
  ...adminOnly,
  async (req, res) => {
    const parsed = billsSlowQueryDigestUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      const updated = await updateBillsSlowQueryDigestSettings(
        adminOrgId(req),
        parsed.data,
      );
      res.json({ ...updated, smtpConfigured: isEmailConfigured() });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Update failed";
      res.status(400).json({ error: msg });
    }
  },
);

router.post(
  "/admin/bills-slow-query-digest-settings/send-now",
  ...adminOnly,
  async (req, res) => {
    try {
      // super_admin may fan out to every org; an org_admin can only
      // force a send for their OWN org (never other tenants).
      if (req.user?.role === "super_admin") {
        const results = await runBillsSlowQueryDigest({ force: true });
        res.json({ results });
        return;
      }
      const result = await runBillsSlowQueryDigestForOrgNow(adminOrgId(req), {
        force: true,
      });
      if (result.status === "org_not_found") {
        res.status(404).json({ error: "Org not found" });
        return;
      }
      res.json({ results: [result] });
    } catch (err) { dbError(res, err); }
  },
);

// Read-only history of every send AND every intentional skip
// ("skipped_no_events", "skipped_no_recipients", …), most-recent first.
router.get(
  "/admin/bills-slow-query-digest-log",
  ...adminOnly,
  async (req, res) => {
    try {
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 20;
      // super_admin sees every org's history; an org_admin is scoped to
      // their own org's rows only.
      const orgId =
        req.user?.role === "super_admin" ? null : adminOrgId(req);
      const entries = await listBillsSlowQueryDigestLog({ limit, orgId });
      res.json({ entries });
    } catch (err) { dbError(res, err); }
  },
);

// Resend an entry from the slow-bills digest history. Only
// `send_failed` / `skipped_no_recipients` rows are recoverable.
// org_admin callers may only resend rows scoped to their own org;
// super_admin can resend any.
export const billsSlowQueryDigestResendBodySchema = z.object({
  orgId: z.number().int().positive(),
  periodId: z.string().min(1).max(128),
}).strict();

router.post(
  "/admin/bills-slow-query-digest-log/resend",
  ...adminOnly,
  async (req, res) => {
    const parsed = billsSlowQueryDigestResendBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const { orgId, periodId } = parsed.data;
    const callerOrgId = req.user?.orgId ?? null;
    const isSuper = req.user?.role === "super_admin";
    if (!isSuper && callerOrgId !== orgId) {
      res.status(403).json({ error: "Forbidden: cross-org resend" });
      return;
    }
    try {
      const result = await runBillsSlowQueryDigestForOrg(orgId, periodId);
      if (result.status === "org_not_found") {
        res.status(404).json({ error: "Org not found" });
        return;
      }
      if (result.status === "row_not_found") {
        res.status(404).json({ error: "History row not found" });
        return;
      }
      if (result.status === "row_not_recoverable") {
        res.status(409).json({
          error: "History row is not recoverable (only send_failed and skipped_no_recipients can be resent)",
        });
        return;
      }
      res.json({ result });
    } catch (err) { dbError(res, err); }
  },
);

// ── Webhook Purger Real-Time Alerting ──
// Configurable thresholds + recipients for the near-real-time alert
// that fires when a purger stops succeeding for too long or has N
// consecutive failed ticks. State is read-only on this endpoint —
// transitions are persisted by the scheduler tick.

router.get("/admin/webhook-purger-alert-settings", ...adminOnly, async (_req, res) => {
  try {
    const [settings, state, stallCountSettings, stallCountState] = await Promise.all([
      getPurgerAlertSettings(),
      listPurgerAlertState(),
      // Task #263 — surface the rolling stall-count alert config
      // alongside the existing real-time alert config so admins
      // configure both signals from the same panel.
      getStallCountAlertSettings(),
      getStallCountAlertState(),
    ]);
    // Task #1286 — per-URL last-success / last-error so admins can
    // self-diagnose a rotated Slack URL or deleted PagerDuty key
    // without crawling server logs.
    const webhookDeliveries = await listWebhookDeliverySummaries(
      settings.webhookUrls,
    );
    res.json({
      ...settings,
      smtpConfigured: isEmailConfigured(),
      state,
      webhookDeliveries,
      // Task #692 — surface whether the filter-rescue events purger is
      // disarmed on this replica (WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0)
      // so the UI can explain why the filter-rescue stall card isn't
      // being watched here instead of silently showing "Healthy".
      filterRescueDisarmed: isFilterRescuePurgerDisarmed(),
      stallCountAlert: {
        ...stallCountSettings,
        state: stallCountState,
      },
    });
    // settings already includes `signingSecret` (Task #1288). It is
    // intentionally surfaced in plaintext here — admins need to paste
    // it into the receiving service's verification config to validate
    // the `X-HIMS-Signature` header. The endpoint is already gated by
    // adminOnly so only org/super admins can read it.
  } catch (err) { dbError(res, err); }
});

const purgerAlertUpdateSchema = z.object({
  alertEnabled: z.boolean().optional(),
  // Stall window in minutes. Capped at 7 days so a typo doesn't
  // accidentally disable alerting indefinitely.
  stallMinutes: z.number().int().min(1).max(7 * 24 * 60).optional(),
  consecutiveFailures: z.number().int().min(1).max(100).optional(),
  // Reuses the per-recipient send + digest recipient resolver, but
  // keeps the alert recipients in their own column so admins can
  // route alerts to a pager mailbox without subscribing them to the
  // full daily digest. The role-derived recipients (org/super admins
  // + finance leads) are always included in addition to these.
  extraRecipients: z.array(z.string().email().max(254)).max(50).optional(),
  // Task #512 — outbound webhook URLs (Slack incoming webhooks,
  // PagerDuty/Opsgenie generic events, MS Teams connectors, generic
  // JSON sinks). Validated as http/https URLs and capped to keep the
  // alert tick fan-out bounded.
  webhookUrls: z
    .array(z.string().url().max(2048).regex(/^https?:\/\//i))
    .max(50)
    .optional(),
  // Task #1303 — retention window (days) for the per-URL webhook
  // delivery log. Bounded so a typo can't either disable retention
  // (0) or keep rows forever.
  deliveryRetentionDays: z.number().int().min(1).max(365).optional(),
  // Task #1317 — admin-configurable retention window (days) and absolute
  // row cap for the append-only `webhook_purger_alert_history` table.
  // Bounds mirror the service-layer clamps; retention tops out at 10
  // years for compliance-heavy installs.
  historyRetentionDays: z.number().int().min(1).max(3650).optional(),
  historyMaxRows: z.number().int().min(100).max(1_000_000).optional(),
}).strict();

router.patch("/admin/webhook-purger-alert-settings", ...adminOnly, async (req, res) => {
  const parsed = purgerAlertUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const updated = await updatePurgerAlertSettings(parsed.data);
    res.json(updated);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Update failed";
    res.status(400).json({ error: msg });
  }
});

const purgerAlertTestSchema = z.object({
  purgerType: z
    .enum(["delivery_body", "shared_view_events", "filter_rescue"])
    .optional(),
}).strict();

// Task #1288 — rotate the HMAC signing secret used to sign outbound
// alert webhook POSTs. Returns the full settings (including the new
// `signingSecret`) so the Administration UI can re-render without an
// extra fetch. Rotation is one-shot — the previous secret is overwritten
// and any in-flight verifications on the receiver side will need to be
// updated to the new value.
router.post(
  "/admin/webhook-purger-alert-settings/rotate-secret",
  ...adminOnly,
  async (_req, res) => {
    try {
      const updated = await rotatePurgerAlertSigningSecret();
      res.json(updated);
    } catch (err) { dbError(res, err); }
  },
);

router.post("/admin/webhook-purger-alert-settings/send-test", ...adminOnly, async (req, res) => {
  const parsed = purgerAlertTestSchema.safeParse(req.body ?? {});
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const r = await runPurgerAlertTest(parsed.data.purgerType);
    res.json(r);
  } catch (err) { dbError(res, err); }
});

// Task #794 — per-org redaction key list for the webhook delivery
// preview. The delivery-detail / attempts routes scrub the values of
// any JSON field whose name is in this list before rendering them to an
// admin. Historically the list was a hard-coded constant; lifting it to
// an org setting (seeded with that same default) lets ops teams add
// deployment-specific identifiers (mrn, aadhaar, pan, custom HL7 fields)
// without a code deploy. Returns the org's current list plus the
// built-in defaults so the UI can offer a "Reset to defaults" action.
router.get("/admin/webhook-redaction-keys", ...adminOnly, async (req, res) => {
  try {
    const keys = await getOrgRedactionKeyList(adminOrgId(req));
    res.json({
      keys,
      defaults: [...DEFAULT_REDACTED_PAYLOAD_FIELD_NAMES],
      maxKeys: MAX_REDACTION_KEYS,
      maxKeyLength: MAX_REDACTION_KEY_LENGTH,
    });
  } catch (err) { dbError(res, err); }
});

const redactionKeysUpdateSchema = z.object({
  // Field names are short; values are trimmed/lowercased/deduplicated
  // server-side (see normalizeRedactionKeys). An empty array is allowed
  // and means "redact nothing" — an explicit admin choice, not a reset.
  keys: z
    .array(z.string().max(MAX_REDACTION_KEY_LENGTH))
    .max(MAX_REDACTION_KEYS),
}).strict();

router.patch("/admin/webhook-redaction-keys", ...adminOnly, async (req, res) => {
  const parsed = redactionKeysUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  try {
    const keys = await setOrgRedactionKeys(adminOrgId(req), parsed.data.keys);
    res.json({
      keys,
      defaults: [...DEFAULT_REDACTED_PAYLOAD_FIELD_NAMES],
      maxKeys: MAX_REDACTION_KEYS,
      maxKeyLength: MAX_REDACTION_KEY_LENGTH,
    });
  } catch (err) { dbError(res, err); }
});

// Task #1365 — fire the same synthetic test payload at a SINGLE
// configured webhook URL so admins iterating on one broken destination
// (rotated Slack secret, missing PagerDuty routing key, wrong allow-
// list) can retry just that URL without paging every other on-call
// channel. The result is persisted in the per-URL delivery audit log,
// so the row's last-success / last-error columns refresh automatically.
const purgerAlertTestUrlSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  purgerType: z
    .enum(["delivery_body", "shared_view_events", "filter_rescue"])
    .optional(),
}).strict();

router.post(
  "/admin/webhook-purger-alert-settings/send-test-url",
  ...adminOnly,
  async (req, res) => {
    const parsed = purgerAlertTestUrlSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      const r = await runPurgerAlertTestForUrl(
        parsed.data.url,
        parsed.data.purgerType,
      );
      if (r.status === "url_not_configured") {
        res.status(404).json({
          error:
            "URL is not in the configured webhook list — remove and re-add the row before retrying.",
          ...r,
        });
        return;
      }
      res.json(r);
    } catch (err) { dbError(res, err); }
  },
);

// Task #511 — read-only history of delivered alert/recovery
// notifications so admins can see past purger incidents. Backed by
// `webhook_purger_alert_history`, which is appended to from the
// scheduler tick whenever an alert or recovery is actually delivered.
router.get(
  "/admin/webhook-purger-alert-history",
  ...adminOnly,
  async (req, res) => {
    try {
      const limit = Math.min(
        200,
        Math.max(1, Number(req.query.limit ?? 50) || 50),
      );
      const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
      // Task #1310 — admins narrow the audit list by purger and time
      // window. Unknown values fall through to "no filter" so the table
      // keeps rendering even when the client sends junk.
      const rawPurger = String(req.query.purgerType ?? "").trim();
      const purgerType =
        rawPurger === "delivery_body" ||
        rawPurger === "shared_view_events" ||
        rawPurger === "filter_rescue"
          ? rawPurger
          : undefined;
      const fromRaw = req.query.from;
      const toRaw = req.query.to;
      const from =
        typeof fromRaw === "string" && fromRaw.trim() ? fromRaw.trim() : undefined;
      const to =
        typeof toRaw === "string" && toRaw.trim() ? toRaw.trim() : undefined;
      const [page, pruneStatus] = await Promise.all([
        listPurgerAlertHistory({
          limit,
          offset,
          purgerType,
          from,
          to,
        }),
        // Task #1318 — surface when the append-only history was last
        // trimmed (and the active retention window) so admins can tell
        // intentional house-keeping from a bug when the list stops short.
        getAlertHistoryPruneStatus(),
      ]);
      res.json({ ...page, pruneStatus });
    } catch (err) { dbError(res, err); }
  },
);

// Task #1320 — CSV companion to the purger alert history list above so
// admins can attach the filtered SLA view to an incident report or paste
// it into a spreadsheet instead of screenshotting the table. Mirrors the
// per-delivery `webhook-purger-alert-deliveries.csv` pattern: same admin
// role gate, same query params as the JSON list (purgerType + from/to),
// UTF-8 BOM so Excel on Windows opens it cleanly, and an empty result
// still writes the header row so the download is always a well-formed
// file. The export caps at DEFAULT_ALERT_HISTORY_MAX_ROWS (5k) — the
// history table is pruned to that size anyway, so a full export is always
// the whole retained window.
router.get(
  "/admin/webhook-purger-alert-history.csv",
  ...adminOnly,
  async (req, res) => {
    try {
      const rawPurger = String(req.query.purgerType ?? "").trim();
      const purgerType =
        rawPurger === "delivery_body" ||
        rawPurger === "shared_view_events" ||
        rawPurger === "filter_rescue"
          ? rawPurger
          : undefined;
      const fromRaw = req.query.from;
      const toRaw = req.query.to;
      const from =
        typeof fromRaw === "string" && fromRaw.trim() ? fromRaw.trim() : undefined;
      const to =
        typeof toRaw === "string" && toRaw.trim() ? toRaw.trim() : undefined;
      const page = await listPurgerAlertHistory({
        limit: 5_000,
        maxLimit: 5_000,
        ...(purgerType ? { purgerType } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      const csvEscape = (val: unknown): string => {
        const s = val == null ? "" : String(val);
        if (
          s.includes(",") ||
          s.includes('"') ||
          s.includes("\n") ||
          s.includes("\r")
        ) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      };
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="webhook-purger-alert-history-${stamp}.csv"`,
      );
      const headers = ["sent_at", "purger", "kind", "message", "recipients"];
      res.write("\uFEFF" + headers.join(",") + "\n");
      for (const row of page.rows) {
        res.write(
          [
            row.sentAt,
            row.purgerType,
            row.kind,
            csvEscape(row.message),
            String(row.recipientsCount),
          ].join(",") + "\n",
        );
      }
      res.end();
    } catch (err) { dbError(res, err); }
  },
);

// Task #1332 — paginated per-delivery audit log so admins can prove
// "we sent this exact signature for this delivery on this date" when
// a downstream team disputes an alert. Backed by
// `webhook_purger_alert_delivery`, which is appended to from the
// scheduler tick whenever an alert/recovery (or test) POSTs to a
// configured webhook URL. Pruned by `pruneOldWebhookDeliveries`.
//
// Supersedes Task #1302's `?url=`-only history drawer endpoint —
// the same payload is now reachable via the `url` filter on this
// paginated route, so the UI drawer can keep working without a
// separate server route.
router.get(
  "/admin/webhook-purger-alert-deliveries",
  ...adminOnly,
  async (req, res) => {
    try {
      const limit = Math.min(
        200,
        Math.max(1, Number(req.query.limit ?? 50) || 50),
      );
      const offset = Math.max(0, Number(req.query.offset ?? 0) || 0);
      const rawPurger = String(req.query.purger ?? "").trim();
      const purger =
        rawPurger === "delivery_body" ||
        rawPurger === "shared_view_events" ||
        rawPurger === "filter_rescue"
          ? rawPurger
          : undefined;
      const rawUrl = req.query.url;
      const url =
        typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : undefined;
      // Task #1340 — accept `success=true` / `success=false` so the
      // "Failures only" toggle in the history dialog narrows the SQL
      // filter rather than dropping rows client-side. Already supported
      // by the paginated audit log added in Task #1332.
      const rawSuccess = String(req.query.success ?? "").trim();
      const success =
        rawSuccess === "true" ? true : rawSuccess === "false" ? false : undefined;
      const fromRaw = req.query.from;
      const toRaw = req.query.to;
      const from =
        typeof fromRaw === "string" && fromRaw.trim() ? fromRaw.trim() : undefined;
      const to =
        typeof toRaw === "string" && toRaw.trim() ? toRaw.trim() : undefined;
      const page = await listWebhookAlertDeliveries({
        limit,
        offset,
        purger,
        url,
        success,
        from,
        to,
      });
      res.json(page);
    } catch (err) { dbError(res, err); }
  },
);

// Task #1369 — lightweight count endpoint so the "Download CSV" button
// can show "(N rows)" next to it before the admin clicks. Mirrors the
// same filter params as the JSON list / CSV export so the badge matches
// what the export will actually include. Returns the uncapped filtered
// total so the UI can show a "> 10k, will be clipped" hint when the
// export cap would kick in.
router.get(
  "/admin/webhook-purger-alert-deliveries/count",
  ...adminOnly,
  async (req, res) => {
    try {
      const rawPurger = String(req.query.purger ?? "").trim();
      const purger =
        rawPurger === "delivery_body" ||
        rawPurger === "shared_view_events" ||
        rawPurger === "filter_rescue"
          ? rawPurger
          : undefined;
      const rawUrl = req.query.url;
      const url =
        typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : undefined;
      const rawSuccess = String(req.query.success ?? "").trim();
      const success =
        rawSuccess === "true" ? true : rawSuccess === "false" ? false : undefined;
      const fromRaw = req.query.from;
      const toRaw = req.query.to;
      const from =
        typeof fromRaw === "string" && fromRaw.trim() ? fromRaw.trim() : undefined;
      const to =
        typeof toRaw === "string" && toRaw.trim() ? toRaw.trim() : undefined;
      const count = await countWebhookAlertDeliveries({
        ...(purger ? { purger } : {}),
        ...(url ? { url } : {}),
        ...(typeof success === "boolean" ? { success } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      res.json({ count, exportCap: 10_000 });
    } catch (err) { dbError(res, err); }
  },
);

// Task #1350 — CSV companion to the per-delivery audit log above so
// on-call leads can attach proof-of-delivery (full signature + full
// response snippet, not the UI's truncated preview) to incident
// tickets without scraping the panel. Mirrors the public-api
// purger-alert-history.csv pattern: same role gate, same query
// params as the JSON list (purger + success filters), UTF-8 BOM so
// Excel on Windows opens it cleanly, and an empty result still
// writes the header row so the download is always a well-formed
// file. The export caps at DEFAULT_DELIVERY_MAX_ROWS (10k) — the
// audit table is pruned to that size anyway, so a full export is
// always the whole retained window.
router.get(
  "/admin/webhook-purger-alert-deliveries.csv",
  ...adminOnly,
  async (req, res) => {
    try {
      const rawPurger = String(req.query.purger ?? "").trim();
      const purger =
        rawPurger === "delivery_body" ||
        rawPurger === "shared_view_events" ||
        rawPurger === "filter_rescue"
          ? rawPurger
          : undefined;
      const rawUrl = req.query.url;
      const url =
        typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : undefined;
      const rawSuccess = String(req.query.success ?? "").trim();
      const success =
        rawSuccess === "true" ? true : rawSuccess === "false" ? false : undefined;
      const fromRaw = req.query.from;
      const toRaw = req.query.to;
      const from =
        typeof fromRaw === "string" && fromRaw.trim() ? fromRaw.trim() : undefined;
      const to =
        typeof toRaw === "string" && toRaw.trim() ? toRaw.trim() : undefined;
      const page = await listWebhookAlertDeliveries({
        limit: 10_000,
        maxLimit: 10_000,
        ...(purger ? { purger } : {}),
        ...(url ? { url } : {}),
        ...(typeof success === "boolean" ? { success } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      const csvEscape = (val: unknown): string => {
        const s = val == null ? "" : String(val);
        if (
          s.includes(",") ||
          s.includes('"') ||
          s.includes("\n") ||
          s.includes("\r")
        ) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      };
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="webhook-purger-alert-deliveries-${stamp}.csv"`,
      );
      const headers = [
        "sent_at",
        "purger",
        "kind",
        "url",
        "success",
        "status_code",
        "signature",
        "response_snippet",
        "error",
      ];
      res.write("\uFEFF" + headers.join(",") + "\n");
      for (const row of page.rows) {
        res.write(
          [
            row.sentAt,
            row.purger,
            row.kind,
            csvEscape(row.url),
            row.success ? "true" : "false",
            row.statusCode == null ? "" : String(row.statusCode),
            csvEscape(row.signature),
            csvEscape(row.responseSnippet),
            csvEscape(row.error),
          ].join(",") + "\n",
        );
      }
      res.end();
    } catch (err) { dbError(res, err); }
  },
);

// Task #1349 — resend a single failed webhook delivery from the audit
// log. Admins click "Resend" on a failed row in the Administration →
// Webhook Purger Alerts panel to recover from a downstream outage
// without waiting for the next scheduler tick. The original row is
// untouched; a fresh audit row is appended for the resend attempt and
// returned in the response so the UI can render it immediately.
router.post(
  "/admin/webhook-purger-alert-deliveries/:id/resend",
  ...adminOnly,
  async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: "Invalid delivery id" });
      return;
    }
    try {
      const result = await resendWebhookDelivery(id);
      if (result.ok) {
        res.json({ ok: true, delivery: result.delivery });
        return;
      }
      const messages: Record<string, { status: number; message: string }> = {
        not_found: { status: 404, message: "Delivery not found." },
        not_failed: {
          status: 409,
          message: "Only failed deliveries can be resent.",
        },
        no_payload: {
          status: 409,
          message:
            "This delivery has no stored payload (recorded before resend was supported).",
        },
        no_signing_secret: {
          status: 409,
          message:
            "No signing secret is configured — rotate or set one before resending.",
        },
      };
      const m = messages[result.reason] ?? {
        status: 500,
        message: "Resend failed.",
      };
      res.status(m.status).json({ error: m.message, reason: result.reason });
    } catch (err) {
      dbError(res, err);
    }
  },
);

// Task #263 — configurable thresholds for the rolling stall-count
// alert (delivery-body purger only). The state is read-only and is
// surfaced via the parent `/admin/webhook-purger-alert-settings` GET.
const purgerStallCountUpdateSchema = z.object({
  alertEnabled: z.boolean().optional(),
  threshold: z.number().int().min(1).max(1000).optional(),
  windowHours: z.number().int().min(1).max(7 * 24).optional(),
}).strict();

router.patch(
  "/admin/webhook-purger-alert-settings/stall-count",
  ...adminOnly,
  async (req, res) => {
    const parsed = purgerStallCountUpdateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
    try {
      const updated = await updateStallCountAlertSettings(parsed.data);
      res.json(updated);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Update failed";
      res.status(400).json({ error: msg });
    }
  },
);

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

// Note: the legacy `/admin/webhook-saved-views` JSONB-blob endpoints
// were retired in Task #313. The Webhook Subscriptions page now uses
// the per-row schema served by `routes/public-api.ts`
// (`/public-api/webhooks/saved-views`).

export default router;
