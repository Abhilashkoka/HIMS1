import { Router, type Request } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { createDraftInvoiceFromGrns } from "./finance";
import { eq, desc, and, sql, gte, lte, ilike, asc, aliasedTable } from "drizzle-orm";
import { requireAuth, requireRole } from "../middleware/auth";
import { requireUserOrgId } from "../lib/tenant-scope";
import { requireRbac, attachBranchScope, assertBranchAllowed } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeRawClause, branchScopeWhere, isBranchAllowed, requireUserBranchId, parseBranchIdQuery } from "../lib/branch-scope";
import { qInt } from "../lib/query";
import { seedCanteenInventory } from "../seed/canteen-seed";
import { v4 as uuidv4 } from "uuid";
import {
  invCategoriesTable, invItemsTable, invVendorsTable,
  invVendorItemsTable, invRateContractsTable, invVendorPerformanceTable,
  invIndentsTable, invIndentItemsTable,
  invPurchaseOrdersTable, invPoItemsTable, invPoApprovalAuditTable,
  invGrnTable, invGrnItemsTable,
  invStockLedgerTable, invStockBalanceTable, invStockAdjustmentsTable,
  invStockTransfersTable, invIssueNotesTable, invDisposalNotesTable, invDepartmentReturnsTable,
  invHsnCodesTable, invNotificationsTable,
  invQuotationsTable, invQuotationResponsesTable, invComparativeStatementsTable,
  budgetAllocationsTable, budgetUtilizationTable,
  invQrTemplatesTable, invVendorPortalUsersTable, invQrScanLogsTable,
  departmentsTable,
  authBranchesTable, authUsersTable,
  patientsTable,
  invVendorQrBatchesTable,
  invVendorDispatchNotesTable,
} from "@workspace/db";
import { paramId } from "../lib/query";

const router = Router();

// Task #56 — Lock down all inventory write routes. Any non-GET method against
// this router must carry a valid auth token. requireAuth additionally enforces
// `TOKEN_MISSING_ORG` on writes (see middleware/auth.ts). Per-route
// requireAuth/requireRbac on individual handlers still applies for finer
// permission checks; this gate is purely a fail-closed safety net for the
// many handlers historically registered without any auth middleware.
router.use((req, res, next) => {
  const m = req.method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return next();
  return requireAuth(req, res, (err?: any) => {
    if (err) return next(err);
    if (res.headersSent) return;
    // Populate req.allowedBranchIds for every authenticated write so downstream
    // helpers (requireUserBranchId / assertBranchAllowed) can validate body
    // branchId against the caller's full RBAC scope, not just the JWT branchId.
    return attachBranchScope()(req, res, next);
  });
});

const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

// ─── Lookup data (for forms) ───
router.get("/inventory/departments", async (_req, res) => {
  try {
    const rows = await db.select().from(departmentsTable).where(eq(departmentsTable.isActive, true)).orderBy(asc(departmentsTable.name));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/branches", async (_req, res) => {
  try {
    const rows = await db.select().from(authBranchesTable).where(eq(authBranchesTable.isActive, true)).orderBy(asc(authBranchesTable.name));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

// ─── Dashboard Stats ───
router.get("/inventory/dashboard", async (_req, res) => {
  try {
    const totalItems = await db.select({ count: sql<number>`count(*)::int` }).from(invItemsTable).where(eq(invItemsTable.isActive, true));
    const totalVendors = await db.select({ count: sql<number>`count(*)::int` }).from(invVendorsTable).where(eq(invVendorsTable.isActive, true));
    const totalCategories = await db.select({ count: sql<number>`count(*)::int` }).from(invCategoriesTable).where(eq(invCategoriesTable.isActive, true));

    const stockValue = await db.select({
      totalValue: sql<string>`coalesce(sum(current_qty * unit_cost), 0)::text`,
      totalItems: sql<number>`count(*)::int`,
    }).from(invStockBalanceTable);

    const lowStock = await db.select({ count: sql<number>`count(*)::int` })
      .from(invStockBalanceTable)
      .innerJoin(invItemsTable, eq(invStockBalanceTable.itemId, invItemsTable.id))
      .where(sql`${invStockBalanceTable.currentQty} <= ${invItemsTable.reorderLevel}`);

    const expiringItems = await db.select({ count: sql<number>`count(*)::int` })
      .from(invStockBalanceTable)
      .where(and(
        sql`${invStockBalanceTable.expiryDate} IS NOT NULL`,
        gte(invStockBalanceTable.expiryDate, sql`CURRENT_DATE`),
        lte(invStockBalanceTable.expiryDate, sql`(CURRENT_DATE + interval '90 days')::date`),
        gte(invStockBalanceTable.currentQty, sql`1`),
      ));

    const expiryBuckets = await db.execute(sql`
      SELECT 
        count(*) FILTER (WHERE expiry_date < CURRENT_DATE)::int as expired,
        count(*) FILTER (WHERE expiry_date >= CURRENT_DATE AND expiry_date <= CURRENT_DATE + interval '30 days')::int as expiring_30,
        count(*) FILTER (WHERE expiry_date > CURRENT_DATE + interval '30 days' AND expiry_date <= CURRENT_DATE + interval '60 days')::int as expiring_60,
        count(*) FILTER (WHERE expiry_date > CURRENT_DATE + interval '60 days' AND expiry_date <= CURRENT_DATE + interval '90 days')::int as expiring_90,
        coalesce(sum(CASE WHEN expiry_date <= CURRENT_DATE + interval '90 days' THEN current_qty * COALESCE(unit_cost::numeric, 0) ELSE 0 END), 0)::numeric(14,2) as at_risk_value
      FROM inv_stock_balance
      WHERE expiry_date IS NOT NULL AND current_qty > 0
    `);
    const buckets = (expiryBuckets as any).rows?.[0] || {};

    const pendingPOs = await db.select({ count: sql<number>`count(*)::int` })
      .from(invPurchaseOrdersTable)
      .where(sql`${invPurchaseOrdersTable.status} IN ('draft','approved')`);

    const pendingIndents = await db.select({ count: sql<number>`count(*)::int` })
      .from(invIndentsTable)
      .where(sql`${invIndentsTable.status} IN ('draft','submitted')`);

    const pendingGRN = await db.select({ count: sql<number>`count(*)::int` })
      .from(invGrnTable)
      .where(sql`${invGrnTable.status} IN ('pending','partial')`);

    const categoryBreakdown = await db.select({
      categoryName: invCategoriesTable.name,
      itemCount: sql<number>`count(${invItemsTable.id})::int`,
    }).from(invItemsTable)
      .innerJoin(invCategoriesTable, eq(invItemsTable.categoryId, invCategoriesTable.id))
      .groupBy(invCategoriesTable.name)
      .orderBy(desc(sql`count(${invItemsTable.id})`));

    const recentTransactions = await db.select()
      .from(invStockLedgerTable)
      .orderBy(desc(invStockLedgerTable.createdAt))
      .limit(10);

    const stockByType = await db.select({
      itemType: invItemsTable.itemType,
      totalValue: sql<string>`coalesce(sum(${invStockBalanceTable.currentQty} * ${invStockBalanceTable.unitCost}), 0)::text`,
      totalQty: sql<number>`coalesce(sum(${invStockBalanceTable.currentQty}), 0)::int`,
    }).from(invStockBalanceTable)
      .innerJoin(invItemsTable, eq(invStockBalanceTable.itemId, invItemsTable.id))
      .groupBy(invItemsTable.itemType);

    res.json({
      totalItems: totalItems[0]?.count ?? 0,
      totalVendors: totalVendors[0]?.count ?? 0,
      totalCategories: totalCategories[0]?.count ?? 0,
      totalStockValue: stockValue[0]?.totalValue ?? "0",
      lowStockItems: lowStock[0]?.count ?? 0,
      expiringItems: expiringItems[0]?.count ?? 0,
      expiryBuckets: {
        expired: buckets.expired ?? 0,
        expiring30: buckets.expiring_30 ?? 0,
        expiring60: buckets.expiring_60 ?? 0,
        expiring90: buckets.expiring_90 ?? 0,
        atRiskValue: buckets.at_risk_value ?? "0",
      },
      pendingPOs: pendingPOs[0]?.count ?? 0,
      pendingIndents: pendingIndents[0]?.count ?? 0,
      pendingGRN: pendingGRN[0]?.count ?? 0,
      categoryBreakdown,
      recentTransactions,
      stockByType,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/dashboard/role", requireAuth, attachBranchScope(), async (req, res) => {
  const validRoles = ["org_admin", "branch_admin", "branch_manager", "store_keeper", "auditor"];
  const roleParam = (req.query.role as string) || "store_keeper";
  const role = validRoles.includes(roleParam) ? roleParam : "store_keeper";
  let branchId = req.query.branchId ? parseInt(req.query.branchId as string) : null;
  if (req.query.branchId && (isNaN(branchId!) || branchId! <= 0)) {
    res.status(400).json({ error: "Invalid branchId" }); return;
  }
  // Enforce branch scope: if user has branch-scoped roles, restrict to their allowed branches.
  const scope = req.allowedBranchIds;
  if (scope !== undefined && scope !== null) {
    if (branchId == null) {
      // No filter requested but user is restricted — just show their first allowed branch.
      branchId = scope.length > 0 ? scope[0] : -1;
    } else if (!scope.includes(branchId)) {
      res.status(403).json({ error: "Branch not in your allowed scope", allowedBranchIds: scope }); return;
    }
  }
  try {
    const result: any = { role };

    const branchCond = branchId ? sql`branch_id = ${branchId}` : sql`1=1`;
    const branchBalCond = branchId ? sql`sb.branch_id = ${branchId}` : sql`1=1`;

    const stockSummary = await db.execute(sql`
      SELECT 
        count(DISTINCT sb.item_id)::int as total_items,
        coalesce(sum(sb.current_qty), 0)::int as total_qty,
        coalesce(sum(sb.current_qty * sb.unit_cost), 0)::numeric(14,2) as total_value
      FROM inv_stock_balance sb WHERE ${branchBalCond} AND sb.current_qty > 0
    `);
    result.stockSummary = (stockSummary as any).rows?.[0] || {};

    const lowStockItems = await db.execute(sql`
      SELECT sb.item_id, i.name as item_name, i.item_code, sb.current_qty, i.reorder_level, sb.branch_id,
        COALESCE(b.name, 'Main Store') as branch_name
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      LEFT JOIN auth_branches b ON sb.branch_id = b.id
      WHERE sb.current_qty <= i.reorder_level AND sb.current_qty > 0 AND ${branchBalCond}
      ORDER BY (sb.current_qty::float / GREATEST(i.reorder_level, 1)) ASC
      LIMIT 20
    `);
    result.lowStockItems = (lowStockItems as any).rows || [];

    const expiryAlerts = await db.execute(sql`
      SELECT sb.item_id, i.name as item_name, i.item_code, sb.batch_no, sb.expiry_date, sb.current_qty,
        (sb.current_qty * sb.unit_cost)::numeric(14,2) as value,
        COALESCE(b.name, 'Main Store') as branch_name,
        CASE 
          WHEN sb.expiry_date < CURRENT_DATE THEN 'expired'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '30 days' THEN 'critical'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '60 days' THEN 'warning'
          ELSE 'caution'
        END as severity
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      LEFT JOIN auth_branches b ON sb.branch_id = b.id
      WHERE sb.expiry_date IS NOT NULL AND sb.current_qty > 0
        AND sb.expiry_date <= CURRENT_DATE + interval '90 days' AND ${branchBalCond}
      ORDER BY sb.expiry_date ASC
      LIMIT 25
    `);
    result.expiryAlerts = (expiryAlerts as any).rows || [];

    const pendingPOs = await db.execute(sql`
      SELECT id, po_number, order_date, status, total_amount 
      FROM inv_purchase_orders WHERE status IN ('draft','approved') 
      ORDER BY created_at DESC LIMIT 10
    `);
    result.pendingPOs = (pendingPOs as any).rows || [];

    const pendingIndents = await db.execute(sql`
      SELECT ind.id, ind.indent_number, ind.request_date, ind.status, ind.priority,
        COALESCE(d.name, '') as department_name
      FROM inv_indents ind
      LEFT JOIN departments d ON ind.department_id = d.id
      WHERE ind.status IN ('draft','submitted') ${branchId ? sql`AND ind.branch_id = ${branchId}` : sql``}
      ORDER BY ind.created_at DESC LIMIT 10
    `);
    result.pendingIndents = (pendingIndents as any).rows || [];

    const pendingGRNs = await db.execute(sql`
      SELECT g.id, g.grn_number, g.receive_date, g.status, g.invoice_amount,
        COALESCE(v.name, '') as vendor_name
      FROM inv_grn g
      LEFT JOIN inv_vendors v ON g.vendor_id = v.id
      WHERE g.status IN ('pending','partial') ${branchId ? sql`AND g.branch_id = ${branchId}` : sql``}
      ORDER BY g.created_at DESC LIMIT 10
    `);
    result.pendingGRNs = (pendingGRNs as any).rows || [];

    if (role === "org_admin" || role === "branch_admin") {
      const branchStock = await db.execute(sql`
        SELECT COALESCE(b.name, 'Main Store') as branch_name, sb.branch_id,
          count(DISTINCT sb.item_id)::int as item_count,
          coalesce(sum(sb.current_qty), 0)::int as total_qty,
          coalesce(sum(sb.current_qty * sb.unit_cost), 0)::numeric(14,2) as total_value
        FROM inv_stock_balance sb
        LEFT JOIN auth_branches b ON sb.branch_id = b.id
        WHERE sb.current_qty > 0
        GROUP BY b.name, sb.branch_id
        ORDER BY total_value DESC
      `);
      result.branchStock = (branchStock as any).rows || [];

      const slowMoving = await db.execute(sql`
        SELECT i.id, i.name as item_name, i.item_code, sb.current_qty,
          (sb.current_qty * sb.unit_cost)::numeric(14,2) as value,
          COALESCE(b.name, 'Main Store') as branch_name,
          MAX(sl.transaction_date) as last_movement
        FROM inv_stock_balance sb
        JOIN inv_items i ON sb.item_id = i.id
        LEFT JOIN auth_branches b ON sb.branch_id = b.id
        LEFT JOIN inv_stock_ledger sl ON sl.item_id = sb.item_id AND sl.branch_id IS NOT DISTINCT FROM sb.branch_id
        WHERE sb.current_qty > 0
        GROUP BY i.id, i.name, i.item_code, sb.current_qty, sb.unit_cost, b.name
        HAVING MAX(sl.transaction_date) IS NULL OR MAX(sl.transaction_date) < (CURRENT_DATE - interval '60 days')
        ORDER BY value DESC
        LIMIT 15
      `);
      result.slowMoving = (slowMoving as any).rows || [];

      const vendorPerformance = await db.execute(sql`
        SELECT v.id, v.name as company_name,
          count(DISTINCT po.id)::int as total_pos,
          count(DISTINCT g.id)::int as total_grns,
          coalesce(sum(po.total_amount), 0)::numeric(14,2) as total_po_value,
          COALESCE(
            AVG(CASE WHEN g.receive_date IS NOT NULL AND po.order_date IS NOT NULL 
              THEN g.receive_date::date - po.order_date::date ELSE NULL END
            ), 0
          )::int as avg_delivery_days
        FROM inv_vendors v
        LEFT JOIN inv_purchase_orders po ON po.vendor_id = v.id
        LEFT JOIN inv_grn g ON g.vendor_id = v.id AND g.status = 'approved'
        WHERE v.is_active = true
        GROUP BY v.id, v.name
        HAVING count(DISTINCT po.id) > 0
        ORDER BY total_po_value DESC
        LIMIT 10
      `);
      result.vendorPerformance = (vendorPerformance as any).rows || [];

      const disposalSummary = await db.execute(sql`
        SELECT 
          count(*) FILTER (WHERE status = 'pending')::int as pending,
          count(*) FILTER (WHERE status = 'approved')::int as approved,
          coalesce(sum(CASE WHEN status = 'approved' THEN write_off_value::numeric ELSE 0 END), 0)::numeric(14,2) as total_writeoff
        FROM inv_disposal_notes
      `);
      result.disposalSummary = (disposalSummary as any).rows?.[0] || {};
    }

    if (role === "branch_manager" || role === "branch_admin") {
      const todayGRNs = await db.execute(sql`
        SELECT count(*)::int as count, coalesce(sum(invoice_amount), 0)::numeric(14,2) as value
        FROM inv_grn WHERE receive_date = CURRENT_DATE ${branchId ? sql`AND branch_id = ${branchId}` : sql``}
      `);
      result.todayGRNs = (todayGRNs as any).rows?.[0] || {};

      const pendingApprovals = await db.execute(sql`
        SELECT 'indent' as type, count(*)::int as count FROM inv_indents WHERE status = 'submitted' ${branchId ? sql`AND branch_id = ${branchId}` : sql``}
        UNION ALL
        SELECT 'disposal' as type, count(*)::int as count FROM inv_disposal_notes WHERE status = 'pending' ${branchId ? sql`AND branch_id = ${branchId}` : sql``}
        UNION ALL
        SELECT 'adjustment' as type, count(*)::int as count FROM inv_stock_adjustments WHERE status = 'pending' ${branchId ? sql`AND branch_id = ${branchId}` : sql``}
        UNION ALL
        SELECT 'return' as type, count(*)::int as count FROM inv_department_returns WHERE status = 'pending' ${branchId ? sql`AND branch_id = ${branchId}` : sql``}
      `);
      result.pendingApprovals = (pendingApprovals as any).rows || [];
    }

    if (role === "store_keeper") {
      const todayReceipts = await db.execute(sql`
        SELECT count(*)::int as count, coalesce(sum(invoice_amount), 0)::numeric(14,2) as value
        FROM inv_grn WHERE receive_date = CURRENT_DATE AND status = 'approved' ${branchId ? sql`AND branch_id = ${branchId}` : sql``}
      `);
      result.todayReceipts = (todayReceipts as any).rows?.[0] || {};

      const todayIssues = await db.execute(sql`
        SELECT count(*)::int as count
        FROM inv_issue_notes WHERE issue_date = CURRENT_DATE ${branchId ? sql`AND branch_id = ${branchId}` : sql``}
      `);
      result.todayIssues = (todayIssues as any).rows?.[0] || {};

      const todayTransfers = await db.execute(sql`
        SELECT 
          count(*) FILTER (WHERE transfer_type = 'push')::int as outgoing,
          count(*) FILTER (WHERE transfer_type = 'request')::int as incoming
        FROM inv_stock_transfers WHERE transfer_date = CURRENT_DATE
      `);
      result.todayTransfers = (todayTransfers as any).rows?.[0] || {};
    }

    if (role === "auditor") {
      const txSummary = await db.execute(sql`
        SELECT transaction_type, count(*)::int as count,
          coalesce(sum(total_value::numeric), 0)::numeric(14,2) as total_value
        FROM inv_stock_ledger
        GROUP BY transaction_type ORDER BY count DESC
      `);
      result.transactionSummary = (txSummary as any).rows || [];

      const recentActivity = await db.execute(sql`
        SELECT sl.transaction_type, sl.transaction_date, sl.quantity_in, sl.quantity_out,
          sl.balance_qty, sl.total_value, sl.remarks, i.name as item_name, i.item_code
        FROM inv_stock_ledger sl
        JOIN inv_items i ON sl.item_id = i.id
        ORDER BY sl.created_at DESC LIMIT 30
      `);
      result.recentActivity = (recentActivity as any).rows || [];

      const adjustmentLog = await db.execute(sql`
        SELECT sa.id, sa.adjustment_number, sa.adjustment_date, sa.adjustment_type,
          sa.status, sa.reason_detail as reason, sa.approved_by
        FROM inv_stock_adjustments sa
        ORDER BY sa.created_at DESC LIMIT 15
      `);
      result.adjustmentLog = (adjustmentLog as any).rows || [];

      const disposalLog = await db.execute(sql`
        SELECT dn.disposal_number, dn.disposal_date, dn.disposal_type, dn.status,
          dn.write_off_value, dn.certificate_number, dn.approved_by, dn.bmw_category
        FROM inv_disposal_notes dn
        ORDER BY dn.created_at DESC LIMIT 15
      `);
      result.disposalLog = (disposalLog as any).rows || [];
    }

    res.json(result);
  } catch (err) { dbError(res, err); }
});

// ─── Categories ───
router.get("/inventory/categories", async (_req, res) => {
  try { res.json(await db.select().from(invCategoriesTable).orderBy(invCategoriesTable.name)); } catch (err) { dbError(res, err); }
});

router.post("/inventory/categories", async (req, res) => {
  const body = z.object({ name: z.string(), parentId: z.number().optional(), orgType: z.string().optional() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [row] = await db.insert(invCategoriesTable).values(body.data).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

// ─── HSN/SAC Lookup ───
router.get("/inventory/hsn-codes", async (req, res) => {
  const search = req.query.search as string | undefined;
  const codeType = req.query.codeType as string | undefined;
  try {
    const conds = [eq(invHsnCodesTable.isActive, true)];
    if (search) conds.push(sql`(${invHsnCodesTable.code} ILIKE ${'%' + search + '%'} OR ${invHsnCodesTable.description} ILIKE ${'%' + search + '%'})`);
    if (codeType) conds.push(eq(invHsnCodesTable.codeType, codeType));
    const rows = await db.select().from(invHsnCodesTable).where(and(...conds)).orderBy(invHsnCodesTable.code);
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

// ─── Items ───
router.get("/inventory/items", async (req, res) => {
  const search = req.query.search as string | undefined;
  const categoryId = req.query.categoryId ? parseInt(req.query.categoryId as string) : undefined;
  const subCategoryId = req.query.subCategoryId ? parseInt(req.query.subCategoryId as string) : undefined;
  const itemType = req.query.itemType as string | undefined;
  const expiryTracked = req.query.expiryTracked as string | undefined;
  const batchTracked = req.query.batchTracked as string | undefined;
  try {
    const subCatTable = aliasedTable(invCategoriesTable, "sub_cat");
    let q = db.select({
      item: invItemsTable,
      categoryName: invCategoriesTable.name,
      subCategoryName: subCatTable.name,
      stockQty: sql<number>`coalesce((SELECT sum(current_qty) FROM inv_stock_balance WHERE item_id = ${invItemsTable.id}), 0)::int`,
    }).from(invItemsTable)
      .leftJoin(invCategoriesTable, eq(invItemsTable.categoryId, invCategoriesTable.id))
      .leftJoin(subCatTable, eq(invItemsTable.subCategoryId, subCatTable.id))
      .orderBy(invItemsTable.name)
      .$dynamic();
    const conds = [];
    if (search) conds.push(sql`(${invItemsTable.name} ILIKE ${'%' + search + '%'} OR ${invItemsTable.itemCode} ILIKE ${'%' + search + '%'} OR ${invItemsTable.genericName} ILIKE ${'%' + search + '%'} OR ${invItemsTable.barcode} ILIKE ${'%' + search + '%'})`);
    if (categoryId) conds.push(eq(invItemsTable.categoryId, categoryId));
    if (subCategoryId) conds.push(eq(invItemsTable.subCategoryId, subCategoryId));
    if (itemType) conds.push(eq(invItemsTable.itemType, itemType));
    if (expiryTracked === "true") conds.push(eq(invItemsTable.isExpiryTracked, true));
    if (expiryTracked === "false") conds.push(eq(invItemsTable.isExpiryTracked, false));
    if (batchTracked === "true") conds.push(eq(invItemsTable.isBatchTracked, true));
    if (batchTracked === "false") conds.push(eq(invItemsTable.isBatchTracked, false));
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map(r => ({ ...r.item, categoryName: r.categoryName, subCategoryName: r.subCategoryName, stockQty: r.stockQty })));
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/items", async (req, res) => {
  const body = z.object({
    itemCode: z.string(), name: z.string(), genericName: z.string().optional(),
    categoryId: z.number().optional(), subCategoryId: z.number().optional(),
    unitOfMeasure: z.string().optional(),
    hsnCode: z.string().optional(), gstRate: z.string().optional(),
    reorderLevel: z.number().optional(), maxLevel: z.number().optional(), minLevel: z.number().optional(),
    isExpiryTracked: z.boolean().optional(), isBatchTracked: z.boolean().optional(),
    storageCondition: z.string().optional(), itemType: z.string().optional(),
    manufacturer: z.string().optional(), unitCost: z.string().optional(), mrp: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [row] = await db.insert(invItemsTable).values(body.data).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/items/bulk-import", async (req, res) => {
  const body = z.object({
    items: z.array(z.object({
      itemCode: z.string(), name: z.string(), genericName: z.string().optional(),
      categoryId: z.number().optional(), subCategoryId: z.number().optional(),
      unitOfMeasure: z.string().optional(),
      hsnCode: z.string().optional(), gstRate: z.string().optional(),
      reorderLevel: z.number().optional(), maxLevel: z.number().optional(), minLevel: z.number().optional(),
      isExpiryTracked: z.boolean().optional(), isBatchTracked: z.boolean().optional(),
      storageCondition: z.string().optional(), itemType: z.string().optional(),
      manufacturer: z.string().optional(), unitCost: z.string().optional(), mrp: z.string().optional(),
    })),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const results = { imported: 0, skipped: 0, errors: [] as string[] };
    for (const item of body.data.items) {
      try {
        await db.insert(invItemsTable).values(item);
        results.imported++;
      } catch (err: any) {
        if (err?.message?.includes("duplicate") || err?.code === "23505") {
          results.skipped++;
          results.errors.push(`${item.itemCode}: duplicate item code`);
        } else if (err?.code === "23503") {
          results.errors.push(`${item.itemCode}: invalid category or reference`);
        } else {
          console.error(`Bulk import error for ${item.itemCode}:`, err);
          results.errors.push(`${item.itemCode}: import failed`);
        }
      }
    }
    res.json(results);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/items/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.update(invItemsTable).set(req.body).where(eq(invItemsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Vendors ───
router.get("/inventory/vendors", async (_req, res) => {
  try { res.json(await db.select().from(invVendorsTable).orderBy(invVendorsTable.name)); } catch (err) { dbError(res, err); }
});

router.post("/inventory/vendors", async (req, res) => {
  const body = z.object({
    name: z.string(), contactPerson: z.string().optional(), phone: z.string().optional(),
    email: z.string().optional(), gstin: z.string().optional(), pan: z.string().optional(),
    address: z.string().optional(), city: z.string().optional(), state: z.string().optional(),
    paymentTerms: z.string().optional(), leadTimeDays: z.number().optional(),
    vendorType: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [row] = await db.insert(invVendorsTable).values(body.data).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/vendors/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.update(invVendorsTable).set(req.body).where(eq(invVendorsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Vendor Detail (with stats) ───
router.get("/inventory/vendors/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [vendor] = await db.select().from(invVendorsTable).where(eq(invVendorsTable.id, id));
    if (!vendor) { res.status(404).json({ error: "Not found" }); return; }
    const itemCount = await db.select({ count: sql<number>`count(*)::int` }).from(invVendorItemsTable).where(and(eq(invVendorItemsTable.vendorId, id), eq(invVendorItemsTable.isActive, true)));
    const activeContracts = await db.select({ count: sql<number>`count(*)::int` }).from(invRateContractsTable).where(and(eq(invRateContractsTable.vendorId, id), eq(invRateContractsTable.status, "active")));
    const poCount = await db.select({ count: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(grand_total),0)::numeric` }).from(invPurchaseOrdersTable).where(eq(invPurchaseOrdersTable.vendorId, id));
    res.json({ ...vendor, itemCount: itemCount[0]?.count || 0, activeContracts: activeContracts[0]?.count || 0, totalPOs: poCount[0]?.count || 0, totalPOValue: poCount[0]?.total || "0" });
  } catch (err) { dbError(res, err); }
});

// ─── Vendor-Item Mappings ───
router.get("/inventory/vendors/:id/items", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      mapping: invVendorItemsTable,
      itemCode: invItemsTable.itemCode,
      itemName: invItemsTable.name,
      unitOfMeasure: invItemsTable.unitOfMeasure,
      categoryName: invCategoriesTable.name,
    }).from(invVendorItemsTable)
      .innerJoin(invItemsTable, eq(invVendorItemsTable.itemId, invItemsTable.id))
      .leftJoin(invCategoriesTable, eq(invItemsTable.categoryId, invCategoriesTable.id))
      .where(eq(invVendorItemsTable.vendorId, id))
      .orderBy(invItemsTable.name);
    res.json(rows.map(r => ({ ...r.mapping, itemCode: r.itemCode, itemName: r.itemName, unitOfMeasure: r.unitOfMeasure, categoryName: r.categoryName })));
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/vendors/:id/items", async (req, res) => {
  const vendorId = validId(req.params.id);
  if (!vendorId) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    itemId: z.number(), vendorItemCode: z.string().optional(),
    isPreferred: z.boolean().optional(), remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [row] = await db.insert(invVendorItemsTable).values({ ...body.data, vendorId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.delete("/inventory/vendor-items/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.update(invVendorItemsTable).set({ isActive: false }).where(eq(invVendorItemsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Rate Contracts (old single-item routes removed; grouped versions below) ───

// ─── Vendor Performance ───
router.get("/inventory/vendors/:id/performance", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select().from(invVendorPerformanceTable)
      .where(eq(invVendorPerformanceTable.vendorId, id))
      .orderBy(desc(invVendorPerformanceTable.periodYear), desc(invVendorPerformanceTable.periodMonth));
    const summary = rows.length > 0 ? {
      avgDeliveryScore: (rows.reduce((s, r) => s + parseFloat(r.deliveryScore || "0"), 0) / rows.length).toFixed(2),
      avgQualityScore: (rows.reduce((s, r) => s + parseFloat(r.qualityScore || "0"), 0) / rows.length).toFixed(2),
      avgOverallScore: (rows.reduce((s, r) => s + parseFloat(r.overallScore || "0"), 0) / rows.length).toFixed(2),
      totalOrders: rows.reduce((s, r) => s + r.totalOrders, 0),
      totalOnTime: rows.reduce((s, r) => s + r.onTimeDeliveries, 0),
      totalLate: rows.reduce((s, r) => s + r.lateDeliveries, 0),
      totalReceived: rows.reduce((s, r) => s + r.totalItemsReceived, 0),
      totalRejected: rows.reduce((s, r) => s + r.itemsRejected, 0),
      totalValue: rows.reduce((s, r) => s + parseFloat(r.totalOrderValue || "0"), 0).toFixed(2),
      onTimePercent: ((rows.reduce((s, r) => s + r.onTimeDeliveries, 0) / Math.max(rows.reduce((s, r) => s + r.totalOrders, 0), 1)) * 100).toFixed(1),
      rejectionPercent: ((rows.reduce((s, r) => s + r.itemsRejected, 0) / Math.max(rows.reduce((s, r) => s + r.totalItemsReceived, 0), 1)) * 100).toFixed(2),
    } : null;
    res.json({ records: rows, summary });
  } catch (err) { dbError(res, err); }
});

// ─── Items for vendor (which vendors supply a given item) ───
router.get("/inventory/items/:id/vendors", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      mapping: invVendorItemsTable,
      vendorName: invVendorsTable.name,
      vendorPhone: invVendorsTable.phone,
      paymentTerms: invVendorsTable.paymentTerms,
      rating: invVendorsTable.rating,
    }).from(invVendorItemsTable)
      .innerJoin(invVendorsTable, eq(invVendorItemsTable.vendorId, invVendorsTable.id))
      .where(and(eq(invVendorItemsTable.itemId, id), eq(invVendorItemsTable.isActive, true)))
      .orderBy(desc(invVendorItemsTable.isPreferred));
    res.json(rows.map(r => ({ ...r.mapping, vendorName: r.vendorName, vendorPhone: r.vendorPhone, paymentTerms: r.paymentTerms, rating: r.rating })));
  } catch (err) { dbError(res, err); }
});

// ─── Indents / Purchase Requisitions ───

router.get("/inventory/indents", requireAuth, attachBranchScope(), async (req, res) => {
  try {
    const { branchId, status } = req.query;
    const conds: any[] = [];
    if (branchId) conds.push(eq(invIndentsTable.branchId, parseInt(branchId as string)));
    if (status && status !== "all") conds.push(eq(invIndentsTable.status, status as string));
    // Tenant guard: branch-scoped users only see indents in their allowed branches.
    const scope = resolveRequestBranchScope(req);
    const scopeCond = branchScopeWhere(invIndentsTable.branchId, scope);
    if (scopeCond) conds.push(scopeCond);

    const rows = await db.select({
      indent: invIndentsTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
    }).from(invIndentsTable)
      .leftJoin(departmentsTable, eq(invIndentsTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invIndentsTable.branchId, authBranchesTable.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invIndentsTable.createdAt));
    res.json(rows.map(r => ({ ...r.indent, departmentName: r.departmentName, branchName: r.branchName })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/indents/:id/items", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      indentItem: invIndentItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
    }).from(invIndentItemsTable)
      .leftJoin(invItemsTable, eq(invIndentItemsTable.itemId, invItemsTable.id))
      .where(eq(invIndentItemsTable.indentId, id));
    res.json(rows.map(r => ({ ...r.indentItem, itemName: r.itemName, itemCode: r.itemCode, unitOfMeasure: r.unitOfMeasure })));
  } catch (err) { dbError(res, err); }
});

// Live budget utilisation snapshot for a department/branch (used by indent approval UI).
router.get("/inventory/budget-utilization", requireAuth, attachBranchScope(), async (req, res) => {
  const departmentId = req.query.departmentId ? parseInt(req.query.departmentId as string) : NaN;
  if (!departmentId || isNaN(departmentId)) { res.status(400).json({ error: "departmentId is required" }); return; }
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : null;
  if (req.query.branchId && (branchId == null || isNaN(branchId))) { res.status(400).json({ error: "Invalid branchId" }); return; }
  if (branchId != null && !assertBranchAllowed(req, res, branchId)) return;

  let fy = (req.query.fy as string | undefined)?.trim();
  if (!fy) {
    const now = new Date();
    const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    fy = `${fyYear}-${(fyYear + 1).toString().slice(2)}`;
  }

  try {
    const result = await db.execute(sql`
      SELECT
        ba.id as allocation_id,
        ba.budget_head,
        COALESCE(ba.revised_amount, ba.allocated_amount)::numeric(14,2) as allocated_amount,
        COALESCE(SUM(bu.amount), 0)::numeric(14,2) as utilized_amount,
        (COALESCE(ba.revised_amount, ba.allocated_amount)::numeric - COALESCE(SUM(bu.amount), 0)::numeric)::numeric(14,2) as remaining_amount,
        CASE
          WHEN COALESCE(ba.revised_amount, ba.allocated_amount)::numeric > 0
          THEN ROUND(COALESCE(SUM(bu.amount), 0)::numeric / COALESCE(ba.revised_amount, ba.allocated_amount)::numeric * 100, 2)
          ELSE 0
        END as utilization_pct
      FROM budget_allocations ba
      LEFT JOIN budget_utilization bu ON bu.allocation_id = ba.id
      WHERE ba.department_id = ${departmentId}
        AND ba.financial_year = ${fy}
        AND ba.is_active = true
        ${branchId ? sql`AND ba.branch_id = ${branchId}` : sql``}
      GROUP BY ba.id, ba.budget_head, ba.allocated_amount, ba.revised_amount
      ORDER BY ba.budget_head
    `);
    const allocations = ((result as any).rows || []).map((r: any) => ({
      allocationId: r.allocation_id,
      budgetHead: r.budget_head,
      allocatedAmount: r.allocated_amount,
      utilizedAmount: r.utilized_amount,
      remainingAmount: r.remaining_amount,
      utilizationPct: parseFloat(r.utilization_pct),
    }));
    res.json({ financialYear: fy, departmentId, branchId, allocations });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/shortage-items", async (_req, res) => {
  try {
    const conds = [sql`${invStockBalanceTable.currentQty} <= ${invItemsTable.reorderLevel}`, eq(invItemsTable.isActive, true)];

    const rows = await db.select({
      itemId: invItemsTable.id,
      itemCode: invItemsTable.itemCode,
      itemName: invItemsTable.name,
      unitOfMeasure: invItemsTable.unitOfMeasure,
      currentStock: invStockBalanceTable.currentQty,
      reorderLevel: invItemsTable.reorderLevel,
      maxLevel: invItemsTable.maxLevel,
      minLevel: invItemsTable.minLevel,
    }).from(invStockBalanceTable)
      .innerJoin(invItemsTable, eq(invStockBalanceTable.itemId, invItemsTable.id))
      .where(and(...conds))
      .orderBy(sql`(${invStockBalanceTable.currentQty}::float / NULLIF(${invItemsTable.reorderLevel}, 0))`);

    const itemsWithSuggestion = rows.map(r => ({
      ...r,
      suggestedQty: Math.max((r.maxLevel ?? 100) - (r.currentStock ?? 0), 0),
      shortageQty: Math.max((r.reorderLevel ?? 0) - (r.currentStock ?? 0), 0),
    }));
    res.json(itemsWithSuggestion);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/indents", async (req, res) => {
  const body = z.object({
    indentNumber: z.string().optional(),
    branchId: z.number().optional(),
    departmentId: z.number().optional(),
    requestedBy: z.string(),
    requestDate: z.string(),
    priority: z.enum(["normal", "urgent", "critical"]).optional(),
    remarks: z.string().optional(),
    autoGenerated: z.boolean().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      requestedQty: z.number().min(1),
      currentStock: z.number().optional(),
      reorderLevel: z.number().optional(),
      remarks: z.string().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { items, ...indentData } = body.data;
    // Branch-scoped users always pinned to their JWT branch; admins may pass body.branchId.
    const branchId = requireUserBranchId(req, res, indentData.branchId);
    if (branchId === null) return;
    indentData.branchId = branchId;
    if (!indentData.indentNumber) {
      const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invIndentsTable);
      indentData.indentNumber = `IND-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;
    }
    const [indent] = await db.insert(invIndentsTable).values(indentData as any).returning();
    await db.insert(invIndentItemsTable).values(items.map(it => ({ ...it, indentId: indent.id })));
    res.status(201).json(indent);
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "Indent number already exists" }); return; }
    dbError(res, err);
  }
});

router.get("/inventory/shortage-analysis", requireAuth, attachBranchScope(), async (req, res) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const branchIdParam = parsed.branchId;
    const conds: any[] = [sql`${invStockBalanceTable.currentQty} <= ${invItemsTable.reorderLevel}`, eq(invItemsTable.isActive, true)];
    if (branchIdParam) conds.push(eq(invStockBalanceTable.branchId, branchIdParam));
    const shortageScopeCond = branchScopeWhere(invStockBalanceTable.branchId, scope);
    if (shortageScopeCond) conds.push(shortageScopeCond);

    const rows = await db.select({
      branchId: invStockBalanceTable.branchId,
      branchName: authBranchesTable.name,
      branchCode: authBranchesTable.code,
      itemId: invItemsTable.id,
      itemCode: invItemsTable.itemCode,
      itemName: invItemsTable.name,
      unitOfMeasure: invItemsTable.unitOfMeasure,
      categoryId: invItemsTable.categoryId,
      currentStock: invStockBalanceTable.currentQty,
      reorderLevel: invItemsTable.reorderLevel,
      maxLevel: invItemsTable.maxLevel,
      minLevel: invItemsTable.minLevel,
      unitCost: invItemsTable.unitCost,
    }).from(invStockBalanceTable)
      .innerJoin(invItemsTable, eq(invStockBalanceTable.itemId, invItemsTable.id))
      .leftJoin(authBranchesTable, eq(invStockBalanceTable.branchId, authBranchesTable.id))
      .where(and(...conds))
      .orderBy(authBranchesTable.name, sql`(${invStockBalanceTable.currentQty}::float / NULLIF(${invItemsTable.reorderLevel}, 0))`);

    const branchMap: Record<number, any> = {};
    for (const r of rows) {
      const bid = r.branchId ?? 0;
      if (!branchMap[bid]) {
        branchMap[bid] = {
          branchId: bid,
          branchName: r.branchName || "Unassigned",
          branchCode: r.branchCode || "-",
          totalShortageItems: 0,
          criticalCount: 0,
          warningCount: 0,
          estimatedCost: 0,
          items: [],
        };
      }
      const shortageQty = Math.max((r.reorderLevel ?? 0) - (r.currentStock ?? 0), 0);
      const suggestedQty = Math.max((r.maxLevel ?? 100) - (r.currentStock ?? 0), 0);
      const severity = (r.currentStock ?? 0) <= (r.minLevel ?? 0) ? "critical"
        : (r.currentStock ?? 0) <= (r.reorderLevel ?? 0) * 0.5 ? "high"
        : "medium";
      const itemCost = parseFloat(String(r.unitCost || "0")) * suggestedQty;
      branchMap[bid].totalShortageItems++;
      if (severity === "critical") branchMap[bid].criticalCount++;
      else branchMap[bid].warningCount++;
      branchMap[bid].estimatedCost += itemCost;
      branchMap[bid].items.push({
        itemId: r.itemId,
        itemCode: r.itemCode,
        itemName: r.itemName,
        unitOfMeasure: r.unitOfMeasure,
        currentStock: r.currentStock ?? 0,
        reorderLevel: r.reorderLevel ?? 0,
        maxLevel: r.maxLevel ?? 100,
        minLevel: r.minLevel ?? 0,
        shortageQty,
        suggestedQty,
        severity,
        unitCost: parseFloat(String(r.unitCost || "0")),
        estimatedCost: itemCost,
      });
    }
    const branches = Object.values(branchMap).sort((a, b) => b.criticalCount - a.criticalCount);
    res.json({ branches, totalBranches: branches.length, totalItems: rows.length, generatedAt: new Date().toISOString() });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/indents/auto-generate-bulk", requireAuth, async (req, res) => {
  const body = z.object({
    requestedBy: z.string(),
    priority: z.enum(["normal", "urgent", "critical"]).optional(),
    branches: z.array(z.object({
      branchId: z.number().nullable(),
      items: z.array(z.object({
        itemId: z.number(),
        requestedQty: z.number().min(1),
        currentStock: z.number().optional(),
        reorderLevel: z.number().optional(),
      })),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const allItemIds = [...new Set(body.data.branches.flatMap(b => b.items.map(it => it.itemId)))];
    const validItems = await db.select({ id: invItemsTable.id }).from(invItemsTable)
      .where(and(eq(invItemsTable.isActive, true), sql`${invItemsTable.id} = ANY(${sql`ARRAY[${sql.join(allItemIds.map(id => sql`${id}::int`), sql`, `)}]::int[]`})`));
    const validItemIds = new Set(validItems.map(i => i.id));
    const filteredBranches = body.data.branches.map(b => ({
      ...b,
      items: b.items.filter(it => validItemIds.has(it.itemId)),
    })).filter(b => b.items.length > 0);

    if (filteredBranches.length === 0) {
      res.status(400).json({ error: "No valid active items found for indent creation" }); return;
    }
    if (filteredBranches.some(b => b.branchId == null)) {
      res.status(400).json({ error: "Every branch entry must include a branchId" }); return;
    }

    // Branch-scope check: branch-scoped users may only create indents for
    // branches they own. Org/super_admin (scope === null) may target any.
    {
      const scope = resolveRequestBranchScope(req);
      if (scope !== null) {
        const offending = filteredBranches.find(b => !isBranchAllowed(scope, b.branchId));
        if (offending) {
          res.status(403).json({
            error: "Access to one or more branches is not permitted",
            branchId: offending.branchId,
            allowedBranchIds: scope,
          });
          return;
        }
      }
    }

    const createdIndents: any[] = [];
    await db.transaction(async (tx) => {
      const [countRow] = await tx.select({ count: sql<number>`count(*)::int` }).from(invIndentsTable);
      let counter = (countRow?.count ?? 0) + 1;

      for (const branch of filteredBranches) {
        const indentNumber = `IND-${new Date().getFullYear()}-${String(counter).padStart(4, "0")}`;
        counter++;
        const [indent] = await tx.insert(invIndentsTable).values({
          indentNumber,
          branchId: branch.branchId,
          requestedBy: body.data.requestedBy,
          requestDate: new Date().toISOString().split("T")[0],
          priority: body.data.priority || "normal",
          status: "draft",
          autoGenerated: true,
          remarks: `Auto-generated from shortage analysis: ${branch.items.length} items below reorder level`,
        }).returning();

        await tx.insert(invIndentItemsTable).values(branch.items.map(it => ({
          indentId: indent.id,
          itemId: it.itemId,
          requestedQty: it.requestedQty,
          currentStock: it.currentStock ?? 0,
          reorderLevel: it.reorderLevel ?? 0,
        })));
        createdIndents.push({ ...indent, itemCount: branch.items.length });
      }
    });
    res.status(201).json({ indentsCreated: createdIndents.length, indents: createdIndents });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/indents/auto-generate", async (req, res) => {
  const body = z.object({
    branchId: z.number().optional(),
    requestedBy: z.string(),
    priority: z.enum(["normal", "urgent", "critical"]).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  // Branch-scoped users are pinned to their JWT branch; admins may pass body.branchId.
  const branchId = requireUserBranchId(req, res, body.data.branchId);
  if (branchId === null) return;
  try {
    const conds = [sql`${invStockBalanceTable.currentQty} <= ${invItemsTable.reorderLevel}`, eq(invItemsTable.isActive, true)];

    const shortageItems = await db.select({
      itemId: invItemsTable.id,
      currentStock: invStockBalanceTable.currentQty,
      reorderLevel: invItemsTable.reorderLevel,
      maxLevel: invItemsTable.maxLevel,
    }).from(invStockBalanceTable)
      .innerJoin(invItemsTable, eq(invStockBalanceTable.itemId, invItemsTable.id))
      .where(and(...conds));

    if (shortageItems.length === 0) {
      res.json({ message: "No items below reorder level", indentCreated: false });
      return;
    }

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invIndentsTable);
    const indentNumber = `IND-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;

    const [indent] = await db.insert(invIndentsTable).values({
      indentNumber,
      branchId,
      requestedBy: body.data.requestedBy,
      requestDate: new Date().toISOString().split("T")[0],
      priority: body.data.priority || "normal",
      status: "draft",
      autoGenerated: true,
      remarks: `Auto-generated indent for ${shortageItems.length} items below reorder level`,
    }).returning();

    await db.insert(invIndentItemsTable).values(shortageItems.map(it => ({
      indentId: indent.id,
      itemId: it.itemId,
      requestedQty: Math.max((it.maxLevel ?? 100) - (it.currentStock ?? 0), 1),
      currentStock: it.currentStock ?? 0,
      reorderLevel: it.reorderLevel ?? 0,
    })));

    res.status(201).json({ ...indent, itemCount: shortageItems.length, indentCreated: true });
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/indents/:id", requireAuth, attachBranchScope(), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    status: z.enum(["draft", "submitted", "approved", "rejected", "converted_to_po"]).optional(),
    approvedBy: z.string().optional(),
    approvalComments: z.string().optional(),
    rejectedReason: z.string().optional(),
    remarks: z.string().optional(),
    priority: z.enum(["normal", "urgent", "critical"]).optional(),
    budgetOverride: z.boolean().optional(),
    budgetOverrideBy: z.string().optional(),
    budgetOverrideRole: z.string().optional(),
    budgetWarningAck: z.boolean().optional(),
    items: z.array(z.object({
      id: z.number(), approvedQty: z.number().min(0),
    })).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { items, ...updateData } = body.data;
    const updates: any = { ...updateData };
    if (updateData.status === "approved") updates.approvedAt = new Date();
    if (updateData.status === "rejected" && !updateData.rejectedReason) {
      res.status(400).json({ error: "Rejection reason is required" });
      return;
    }

    // Branch-scope check: load the existing indent first and verify caller may
    // operate on it. Note: assertBranchAllowed is called WITHOUT `allowNull` so
    // legacy null-branch indents are mutable only by org/super_admin (the early
    // role check inside assertBranchAllowed). Branch-scoped users on a null
    // branchId record are denied with 403 — fail-closed for legacy data.
    const [existingIndent] = await db.select({ branchId: invIndentsTable.branchId })
      .from(invIndentsTable).where(eq(invIndentsTable.id, id));
    if (!existingIndent) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, existingIndent.branchId)) return;

    if (updateData.status === "approved") {
      const [indent] = await db.select().from(invIndentsTable).where(eq(invIndentsTable.id, id));
      if (indent && indent.departmentId) {
        const now = new Date();
        const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
        const fy = `${fyYear}-${(fyYear + 1).toString().slice(2)}`;

        const budgetCheck = await db.execute(sql`
          SELECT 
            ba.id as allocation_id,
            ba.budget_head,
            COALESCE(ba.revised_amount, ba.allocated_amount)::numeric as effective_amount,
            COALESCE(SUM(bu.amount), 0)::numeric as utilized_amount,
            CASE 
              WHEN COALESCE(ba.revised_amount, ba.allocated_amount)::numeric > 0 
              THEN ROUND(COALESCE(SUM(bu.amount), 0)::numeric / COALESCE(ba.revised_amount, ba.allocated_amount)::numeric * 100, 2)
              ELSE 0 
            END as utilization_pct
          FROM budget_allocations ba
          LEFT JOIN budget_utilization bu ON bu.allocation_id = ba.id
          WHERE ba.department_id = ${indent.departmentId}
            AND ba.financial_year = ${fy}
            AND ba.is_active = true
            ${indent.branchId ? sql`AND ba.branch_id = ${indent.branchId}` : sql``}
          GROUP BY ba.id, ba.budget_head, ba.allocated_amount, ba.revised_amount
        `);

        const budgetWarnings: any[] = [];
        const budgetBlocks: any[] = [];
        for (const row of budgetCheck.rows as any[]) {
          const pct = parseFloat(row.utilization_pct);
          if (pct > 100) budgetBlocks.push({ budgetHead: row.budget_head, utilization: pct });
          else if (pct > 90) budgetWarnings.push({ budgetHead: row.budget_head, utilization: pct });
        }

        if (budgetBlocks.length > 0 && !(updateData as any).budgetOverride) {
          res.status(200).json({
            budgetGate: "blocked",
            message: "Budget exceeded (>100%). Requires org_admin override.",
            blocks: budgetBlocks,
            warnings: budgetWarnings,
          });
          return;
        }

        if (budgetBlocks.length > 0 && (updateData as any).budgetOverride) {
          const overrideRole = (updateData as any).budgetOverrideRole;
          if (overrideRole !== "org_admin") {
            res.status(403).json({ error: "Only org_admin can override budget blocks" });
            return;
          }
          updates.approvalComments = (updates.approvalComments || "") +
            ` [Budget Override by ${(updateData as any).budgetOverrideBy || "admin"}: ${budgetBlocks.map(b => `${b.budgetHead} at ${b.utilization}%`).join(", ")}]`;
        }

        if (budgetWarnings.length > 0 && budgetBlocks.length === 0 && !(updateData as any).budgetWarningAck) {
          res.status(200).json({
            budgetGate: "warning",
            message: "Department budget utilisation is between 90% and 100%. Confirm to approve anyway.",
            warnings: budgetWarnings,
            requiresAck: true,
          });
          return;
        }

        if (budgetWarnings.length > 0) {
          updates.approvalComments = (updates.approvalComments || "") +
            ` [Budget Warning: ${budgetWarnings.map(w => `${w.budgetHead} at ${w.utilization}%`).join(", ")}]`;
        }
      }
    }

    const [row] = await db.update(invIndentsTable).set(updates).where(eq(invIndentsTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }

    if (items && items.length > 0) {
      for (const it of items) {
        await db.update(invIndentItemsTable).set({ approvedQty: it.approvedQty }).where(eq(invIndentItemsTable.id, it.id));
      }
    }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/indents/consolidate", async (req, res) => {
  const body = z.object({
    indentIds: z.array(z.number()).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const indents = await db.select().from(invIndentsTable)
      .where(sql`${invIndentsTable.id} IN ${body.data.indentIds} AND ${invIndentsTable.status} = 'approved'`);
    if (indents.length === 0) {
      res.status(400).json({ error: "No approved indents found for the given IDs" });
      return;
    }

    const allItems = await db.select({
      indentItem: invIndentItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
      unitCost: invItemsTable.unitCost,
    }).from(invIndentItemsTable)
      .leftJoin(invItemsTable, eq(invIndentItemsTable.itemId, invItemsTable.id))
      .where(sql`${invIndentItemsTable.indentId} IN ${body.data.indentIds}`);

    const consolidated: Record<number, { itemId: number; itemName: string; itemCode: string; unitOfMeasure: string; totalQty: number; unitCost: string; }> = {};
    for (const row of allItems) {
      const itemId = row.indentItem.itemId;
      const qty = row.indentItem.approvedQty ?? row.indentItem.requestedQty;
      if (!consolidated[itemId]) {
        consolidated[itemId] = { itemId, itemName: row.itemName || "", itemCode: row.itemCode || "", unitOfMeasure: row.unitOfMeasure || "Nos", totalQty: 0, unitCost: row.unitCost || "0" };
      }
      consolidated[itemId].totalQty += qty;
    }

    res.json({
      indentCount: indents.length,
      items: Object.values(consolidated),
      indentNumbers: indents.map(i => i.indentNumber),
    });
  } catch (err) { dbError(res, err); }
});

// ─── Purchase Orders ───

const PO_APPROVAL_THRESHOLD = 100000;

router.get("/inventory/purchase-orders", requireAuth, attachBranchScope(), async (req, res) => {
  try {
    const { status, vendorId } = req.query;
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [];
    if (status && status !== "all") conds.push(eq(invPurchaseOrdersTable.status, status as string));
    if (vendorId) conds.push(eq(invPurchaseOrdersTable.vendorId, parseInt(vendorId as string)));
    if (parsed.branchId) conds.push(eq(invPurchaseOrdersTable.branchId, parsed.branchId));
    const poScopeCond = branchScopeWhere(invPurchaseOrdersTable.branchId, scope);
    if (poScopeCond) conds.push(poScopeCond);

    const rows = await db.select({
      po: invPurchaseOrdersTable,
      vendorName: invVendorsTable.name,
      vendorEmail: invVendorsTable.email,
      branchName: authBranchesTable.name,
      indentNumber: invIndentsTable.indentNumber,
      departmentId: invIndentsTable.departmentId,
      departmentName: departmentsTable.name,
    }).from(invPurchaseOrdersTable)
      .leftJoin(invVendorsTable, eq(invPurchaseOrdersTable.vendorId, invVendorsTable.id))
      .leftJoin(authBranchesTable, eq(invPurchaseOrdersTable.branchId, authBranchesTable.id))
      .leftJoin(invIndentsTable, eq(invPurchaseOrdersTable.indentId, invIndentsTable.id))
      .leftJoin(departmentsTable, eq(invIndentsTable.departmentId, departmentsTable.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invPurchaseOrdersTable.createdAt));

    res.json(rows.map(r => ({
      ...r.po, vendorName: r.vendorName, vendorEmail: r.vendorEmail,
      branchName: r.branchName, indentNumber: r.indentNumber,
      departmentId: r.departmentId, departmentName: r.departmentName,
      requiresHigherApproval: parseFloat(r.po.grandTotal || "0") > PO_APPROVAL_THRESHOLD,
    })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/purchase-orders/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      po: invPurchaseOrdersTable,
      vendorName: invVendorsTable.name,
      vendorEmail: invVendorsTable.email,
      vendorPhone: invVendorsTable.phone,
      vendorGstin: invVendorsTable.gstin,
      vendorAddress: invVendorsTable.address,
      branchName: authBranchesTable.name,
      indentNumber: invIndentsTable.indentNumber,
      departmentId: invIndentsTable.departmentId,
      departmentName: departmentsTable.name,
    }).from(invPurchaseOrdersTable)
      .leftJoin(invVendorsTable, eq(invPurchaseOrdersTable.vendorId, invVendorsTable.id))
      .leftJoin(authBranchesTable, eq(invPurchaseOrdersTable.branchId, authBranchesTable.id))
      .leftJoin(invIndentsTable, eq(invPurchaseOrdersTable.indentId, invIndentsTable.id))
      .leftJoin(departmentsTable, eq(invIndentsTable.departmentId, departmentsTable.id))
      .where(eq(invPurchaseOrdersTable.id, id));
    if (rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    const r = rows[0];
    res.json({ ...r.po, vendorName: r.vendorName, vendorEmail: r.vendorEmail, vendorPhone: r.vendorPhone, vendorGstin: r.vendorGstin, vendorAddress: r.vendorAddress, branchName: r.branchName, indentNumber: r.indentNumber, departmentId: r.departmentId, departmentName: r.departmentName });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/purchase-orders/:id/items", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      poItem: invPoItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
    }).from(invPoItemsTable)
      .leftJoin(invItemsTable, eq(invPoItemsTable.itemId, invItemsTable.id))
      .where(eq(invPoItemsTable.poId, id));
    res.json(rows.map(r => ({ ...r.poItem, itemName: r.itemName, itemCode: r.itemCode, unitOfMeasure: r.unitOfMeasure })));
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/purchase-orders", async (req, res) => {
  const body = z.object({
    poNumber: z.string().optional(),
    branchId: z.number().optional(),
    vendorId: z.number(),
    indentId: z.number().optional(),
    orderDate: z.string(),
    expectedDeliveryDate: z.string().optional(),
    remarks: z.string().optional(),
    createdBy: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      quantity: z.number().min(1),
      unitRate: z.string(),
      gstRate: z.string().optional(),
      itemRemarks: z.string().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { items, ...poData } = body.data;
    // Branch-scoped users always pinned to their JWT branch; admins may pass body.branchId.
    const branchId = requireUserBranchId(req, res, poData.branchId);
    if (branchId === null) return;
    poData.branchId = branchId;

    if (!poData.poNumber) {
      const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invPurchaseOrdersTable);
      poData.poNumber = `PO-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;
    }

    let totalAmount = 0, gstAmount = 0;
    const processedItems = items.map(it => {
      const rate = parseFloat(it.unitRate);
      const gstR = parseFloat(it.gstRate || "18");
      const lineTotal = it.quantity * rate;
      const lineGst = lineTotal * gstR / 100;
      totalAmount += lineTotal;
      gstAmount += lineGst;
      return {
        itemId: it.itemId, quantity: it.quantity, unitRate: it.unitRate,
        gstRate: it.gstRate || "18", gstAmount: lineGst.toFixed(2),
        totalAmount: (lineTotal + lineGst).toFixed(2),
        pendingQty: it.quantity, itemRemarks: it.itemRemarks,
      };
    });

    const [po] = await db.insert(invPurchaseOrdersTable).values({
      ...poData,
      totalAmount: totalAmount.toFixed(2),
      gstAmount: gstAmount.toFixed(2),
      grandTotal: (totalAmount + gstAmount).toFixed(2),
      deliveryStatus: "pending",
    } as any).returning();

    await db.insert(invPoItemsTable).values(processedItems.map(it => ({ ...it, poId: po.id })));

    if (poData.indentId) {
      await db.update(invIndentsTable).set({ status: "converted_to_po" }).where(eq(invIndentsTable.id, poData.indentId));
    }

    res.status(201).json({ ...po, requiresHigherApproval: (totalAmount + gstAmount) > PO_APPROVAL_THRESHOLD });
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "PO number already exists" }); return; }
    dbError(res, err);
  }
});

router.post("/inventory/purchase-orders/from-indent/:indentId", async (req, res) => {
  const indentId = validId(req.params.indentId);
  if (!indentId) { res.status(400).json({ error: "Invalid indent ID" }); return; }
  const body = z.object({
    vendorId: z.number(),
    expectedDeliveryDate: z.string().optional(),
    createdBy: z.string().optional(),
    remarks: z.string().optional(),
    gstRate: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [indent] = await db.select().from(invIndentsTable).where(eq(invIndentsTable.id, indentId));
    if (!indent) { res.status(404).json({ error: "Indent not found" }); return; }
    if (indent.status !== "approved") { res.status(400).json({ error: "Indent must be approved before converting to PO" }); return; }
    // Branch-scope check: the PO inherits indent.branchId. Only callers whose
    // scope includes that branch may convert it (org/super_admin bypass).
    if (!assertBranchAllowed(req, res, indent.branchId)) return;

    const indentItems = await db.select({
      indentItem: invIndentItemsTable,
      unitCost: invItemsTable.unitCost,
    }).from(invIndentItemsTable)
      .leftJoin(invItemsTable, eq(invIndentItemsTable.itemId, invItemsTable.id))
      .where(eq(invIndentItemsTable.indentId, indentId));

    if (indentItems.length === 0) { res.status(400).json({ error: "No items in indent" }); return; }

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invPurchaseOrdersTable);
    const poNumber = `PO-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;
    const defaultGst = body.data.gstRate || "18";

    let totalAmount = 0, gstAmount = 0;
    const poItems = indentItems.map(row => {
      const qty = row.indentItem.approvedQty ?? row.indentItem.requestedQty;
      const rate = parseFloat(row.unitCost || "0");
      const gstR = parseFloat(defaultGst);
      const lineTotal = qty * rate;
      const lineGst = lineTotal * gstR / 100;
      totalAmount += lineTotal;
      gstAmount += lineGst;
      return {
        itemId: row.indentItem.itemId, quantity: qty, unitRate: rate.toFixed(2),
        gstRate: defaultGst, gstAmount: lineGst.toFixed(2),
        totalAmount: (lineTotal + lineGst).toFixed(2), pendingQty: qty,
      };
    });

    const [po] = await db.insert(invPurchaseOrdersTable).values({
      poNumber, vendorId: body.data.vendorId, indentId,
      branchId: indent.branchId, orderDate: new Date().toISOString().split("T")[0],
      expectedDeliveryDate: body.data.expectedDeliveryDate,
      totalAmount: totalAmount.toFixed(2), gstAmount: gstAmount.toFixed(2),
      grandTotal: (totalAmount + gstAmount).toFixed(2),
      remarks: body.data.remarks, createdBy: body.data.createdBy,
      deliveryStatus: "pending",
    }).returning();

    await db.insert(invPoItemsTable).values(poItems.map(it => ({ ...it, poId: po.id })));
    await db.update(invIndentsTable).set({ status: "converted_to_po" }).where(eq(invIndentsTable.id, indentId));

    res.status(201).json(po);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/purchase-orders/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    status: z.enum(["draft", "submitted", "approved", "rejected", "cancelled"]).optional(),
    approvedBy: z.string().optional(),
    approvalComments: z.string().optional(),
    rejectedReason: z.string().optional(),
    remarks: z.string().optional(),
    expectedDeliveryDate: z.string().optional(),
    deliveryStatus: z.enum(["pending", "partial", "complete"]).optional(),
    budgetOverride: z.boolean().optional(),
    budgetOverrideBy: z.string().optional(),
    budgetOverrideRole: z.string().optional(),
    budgetWarningAck: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    // Branch-scope check: load PO branchId and verify caller may operate on it.
    const [poForScope] = await db.select({ branchId: invPurchaseOrdersTable.branchId })
      .from(invPurchaseOrdersTable).where(eq(invPurchaseOrdersTable.id, id));
    if (!poForScope) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, poForScope.branchId, { allowNull: true })) return;

    const updates: any = { ...body.data };

    if (body.data.status === "approved") {
      const [po] = await db.select().from(invPurchaseOrdersTable).where(eq(invPurchaseOrdersTable.id, id));
      if (po && parseFloat(po.grandTotal || "0") > PO_APPROVAL_THRESHOLD) {
        updates.approvalComments = (updates.approvalComments || "") + ` [High-value PO: Rs ${parseFloat(po.grandTotal || "0").toLocaleString()} -- requires org_admin approval]`;
      }
      updates.approvedAt = new Date();

      // Audit trail: every PATCH that targets status="approved" is recorded here,
      // including duplicate / no-op re-approvals, so finance leads can always
      // answer "who tried to (re-)approve PO-123 and when?". A no-op is any
      // attempt where the PO was already in the "approved" state.
      const isNoop = !!(po && po.status === "approved");
      if (po) {
        await db.insert(invPoApprovalAuditTable).values({
          poId: po.id,
          poNumber: po.poNumber,
          branchId: po.branchId ?? null,
          priorStatus: po.status,
          targetStatus: "approved",
          isNoop,
          approverUserId: req.user?.userId ?? null,
          approverName: req.user?.username ?? body.data.approvedBy ?? null,
          approvalComments: updates.approvalComments ?? null,
        });
      }

      // Idempotency guard: only charge the budget the first time a PO transitions to "approved".
      // Re-approving an already-approved PO (duplicate click, retry, admin re-approval) must NOT
      // insert another budget_utilization row for the same (referenceType="PO", referenceId=poId).
      if (isNoop) {
        const [row] = await db.update(invPurchaseOrdersTable).set(updates).where(eq(invPurchaseOrdersTable.id, id)).returning();
        if (!row) { res.status(404).json({ error: "Not found" }); return; }
        res.json(row);
        return;
      }

      if (po && po.indentId) {
        const [indent] = await db.select().from(invIndentsTable).where(eq(invIndentsTable.id, po.indentId));
        if (indent && indent.departmentId) {
          const now = new Date();
          const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
          const fy = `${fyYear}-${(fyYear + 1).toString().slice(2)}`;
          const poAmount = parseFloat(po.grandTotal || "0");

          // Budget gate (mirrors PATCH /inventory/indents/:id): warn at 90-100%,
          // block above 100% unless an org_admin override flag is supplied.
          const budgetCheck = await db.execute(sql`
            SELECT 
              ba.id as allocation_id,
              ba.budget_head,
              COALESCE(ba.revised_amount, ba.allocated_amount)::numeric as effective_amount,
              COALESCE(SUM(bu.amount), 0)::numeric as utilized_amount,
              CASE 
                WHEN COALESCE(ba.revised_amount, ba.allocated_amount)::numeric > 0 
                THEN ROUND(COALESCE(SUM(bu.amount), 0)::numeric / COALESCE(ba.revised_amount, ba.allocated_amount)::numeric * 100, 2)
                ELSE 0 
              END as utilization_pct
            FROM budget_allocations ba
            LEFT JOIN budget_utilization bu ON bu.allocation_id = ba.id
            WHERE ba.department_id = ${indent.departmentId}
              AND ba.financial_year = ${fy}
              AND ba.is_active = true
              ${indent.branchId ? sql`AND ba.branch_id = ${indent.branchId}` : sql``}
            GROUP BY ba.id, ba.budget_head, ba.allocated_amount, ba.revised_amount
          `);

          const budgetWarnings: any[] = [];
          const budgetBlocks: any[] = [];
          for (const row of budgetCheck.rows as any[]) {
            const pct = parseFloat(row.utilization_pct);
            if (pct > 100) budgetBlocks.push({ budgetHead: row.budget_head, utilization: pct });
            else if (pct > 90) budgetWarnings.push({ budgetHead: row.budget_head, utilization: pct });
          }

          if (budgetBlocks.length > 0 && !body.data.budgetOverride) {
            res.status(200).json({
              budgetGate: "blocked",
              message: "Budget exceeded (>100%). Requires org_admin override.",
              blocks: budgetBlocks,
              warnings: budgetWarnings,
            });
            return;
          }

          if (budgetBlocks.length > 0 && body.data.budgetOverride) {
            if (body.data.budgetOverrideRole !== "org_admin") {
              res.status(403).json({ error: "Only org_admin can override budget blocks" });
              return;
            }
            updates.approvalComments = (updates.approvalComments || "") +
              ` [Budget Override by ${body.data.budgetOverrideBy || "admin"}: ${budgetBlocks.map(b => `${b.budgetHead} at ${b.utilization}%`).join(", ")}]`;
          }

          if (budgetWarnings.length > 0 && budgetBlocks.length === 0 && !body.data.budgetWarningAck) {
            res.status(200).json({
              budgetGate: "warning",
              message: "Department budget utilisation is between 90% and 100%. Confirm to approve anyway.",
              warnings: budgetWarnings,
              requiresAck: true,
            });
            return;
          }

          if (budgetWarnings.length > 0) {
            updates.approvalComments = (updates.approvalComments || "") +
              ` [Budget Warning: ${budgetWarnings.map(w => `${w.budgetHead} at ${w.utilization}%`).join(", ")}]`;
          }

          if (poAmount > 0) {
            const allocations = await db.select().from(budgetAllocationsTable).where(and(
              eq(budgetAllocationsTable.departmentId, indent.departmentId),
              eq(budgetAllocationsTable.financialYear, fy),
              eq(budgetAllocationsTable.isActive, true),
              indent.branchId ? eq(budgetAllocationsTable.branchId, indent.branchId) : sql`${budgetAllocationsTable.branchId} IS NULL`,
            ));

            if (allocations.length > 0) {
              const alloc = allocations[0];
              await db.insert(budgetUtilizationTable).values({
                allocationId: alloc.id,
                referenceType: "PO",
                referenceId: po.id,
                amount: poAmount.toFixed(2),
                description: `PO ${po.poNumber} approved - Rs ${poAmount.toLocaleString()}`,
              });
            }
          }
        }
      }
    }

    if (body.data.status === "rejected" && !body.data.rejectedReason) {
      res.status(400).json({ error: "Rejection reason is required" });
      return;
    }

    const [row] = await db.update(invPurchaseOrdersTable).set(updates).where(eq(invPurchaseOrdersTable.id, id)).returning();
    if (!row) { res.status(404).json({ error: "Not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// Approval audit trail for a single PO — every approval attempt, including
// duplicate / no-op re-approvals, ordered newest first. Lets finance leads /
// admins answer "who (re-)approved PO-123 and when?".
router.get("/inventory/purchase-orders/:id/approval-audit", requireAuth, attachBranchScope(), async (req, res) => {
  const id = validId(String(req.params.id));
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    // Branch-scope check: only callers who own the PO's branch may read its
    // audit trail. Org/super_admin bypass.
    const [poForScope] = await db.select({ branchId: invPurchaseOrdersTable.branchId })
      .from(invPurchaseOrdersTable).where(eq(invPurchaseOrdersTable.id, id));
    if (!poForScope) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, poForScope.branchId, { allowNull: true })) return;

    const rows = await db.select().from(invPoApprovalAuditTable)
      .where(eq(invPoApprovalAuditTable.poId, id))
      .orderBy(desc(invPoApprovalAuditTable.createdAt));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/purchase-orders/:id/delivery", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    items: z.array(z.object({
      id: z.number(),
      receivedQty: z.number().min(0),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    // Branch-scope check: only callers who own the PO's branch may record
    // deliveries against it. Org/super_admin bypass.
    const [poForScope] = await db.select({ branchId: invPurchaseOrdersTable.branchId })
      .from(invPurchaseOrdersTable).where(eq(invPurchaseOrdersTable.id, id));
    if (!poForScope) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, poForScope.branchId, { allowNull: true })) return;

    for (const it of body.data.items) {
      const [existing] = await db.select().from(invPoItemsTable).where(eq(invPoItemsTable.id, it.id));
      if (existing) {
        const newReceived = it.receivedQty;
        const pending = existing.quantity - newReceived;
        await db.update(invPoItemsTable).set({ receivedQty: newReceived, pendingQty: Math.max(0, pending) }).where(eq(invPoItemsTable.id, it.id));
      }
    }

    const allItems = await db.select().from(invPoItemsTable).where(eq(invPoItemsTable.poId, id));
    const allComplete = allItems.every(it => (it.receivedQty ?? 0) >= it.quantity);
    const anyReceived = allItems.some(it => (it.receivedQty ?? 0) > 0);
    const deliveryStatus = allComplete ? "complete" : anyReceived ? "partial" : "pending";

    const [row] = await db.update(invPurchaseOrdersTable).set({ deliveryStatus }).where(eq(invPurchaseOrdersTable.id, id)).returning();
    res.json({ ...row, deliveryStatus });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/purchase-orders/:id/pdf", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const poRows = await db.select({
      po: invPurchaseOrdersTable,
      vendorName: invVendorsTable.name,
      vendorEmail: invVendorsTable.email,
      vendorPhone: invVendorsTable.phone,
      vendorGstin: invVendorsTable.gstin,
      vendorAddress: invVendorsTable.address,
      branchName: authBranchesTable.name,
    }).from(invPurchaseOrdersTable)
      .leftJoin(invVendorsTable, eq(invPurchaseOrdersTable.vendorId, invVendorsTable.id))
      .leftJoin(authBranchesTable, eq(invPurchaseOrdersTable.branchId, authBranchesTable.id))
      .where(eq(invPurchaseOrdersTable.id, id));
    if (poRows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    const poData = poRows[0];

    const poItems = await db.select({
      poItem: invPoItemsTable, itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode, unitOfMeasure: invItemsTable.unitOfMeasure,
    }).from(invPoItemsTable)
      .leftJoin(invItemsTable, eq(invPoItemsTable.itemId, invItemsTable.id))
      .where(eq(invPoItemsTable.poId, id));

    // Per-tenant lookup keys on `org_settings.org_id` (Task #1148).
    // The PDF endpoint is a GET and may be hit by an unauthenticated
    // browser print, so fall back to the historical default-tenant
    // org_id (1) when no caller orgId is available.
    const printerOrgId = ((req as any).user?.orgId as number | undefined) ?? 1;
    const orgRows = await db.execute(
      sql`SELECT * FROM org_settings WHERE org_id = ${printerOrgId} LIMIT 1`,
    );
    const org = (orgRows as any).rows?.[0] || {};

    res.setHeader("Content-Type", "text/html");
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>PO ${poData.po.poNumber}</title>
    <style>body{font-family:Arial,sans-serif;margin:20px;color:#1e293b}h1{font-size:18px;margin:0}
    .header{display:flex;justify-content:space-between;border-bottom:2px solid #0f172a;padding-bottom:12px;margin-bottom:16px}
    .org{font-size:11px;color:#64748b} table{width:100%;border-collapse:collapse;margin:12px 0}
    th,td{border:1px solid #e2e8f0;padding:6px 8px;text-size:12px;text-align:left}
    th{background:#f1f5f9;font-size:11px;text-transform:uppercase}
    .right{text-align:right} .total-row{font-weight:bold;background:#f8fafc}
    .section{margin:14px 0} .label{font-size:11px;color:#64748b;margin-bottom:2px}
    .value{font-size:13px} .footer{margin-top:40px;border-top:1px solid #e2e8f0;padding-top:12px;font-size:11px;color:#64748b}
    @media print{body{margin:0} .no-print{display:none}}</style></head><body>
    <div class="header"><div><h1>PURCHASE ORDER</h1><div class="org">${org.organization_name || "Hospital"}<br/>${org.gstin ? "GSTIN: " + org.gstin : ""}</div></div>
    <div style="text-align:right"><div style="font-size:14px;font-weight:bold">${poData.po.poNumber}</div>
    <div style="font-size:12px">Date: ${poData.po.orderDate}</div>
    <div style="font-size:12px">Status: ${poData.po.status}</div></div></div>
    <div style="display:flex;gap:40px" class="section">
    <div style="flex:1"><div class="label">Vendor</div><div class="value"><strong>${poData.vendorName}</strong><br/>
    ${poData.vendorAddress || ""}<br/>${poData.vendorPhone ? "Ph: " + poData.vendorPhone : ""}
    ${poData.vendorGstin ? "<br/>GSTIN: " + poData.vendorGstin : ""}
    ${poData.vendorEmail ? "<br/>Email: " + poData.vendorEmail : ""}</div></div>
    <div style="flex:1"><div class="label">Ship To</div><div class="value">${poData.branchName || "Main Branch"}<br/>
    Expected Delivery: ${poData.po.expectedDeliveryDate || "TBD"}</div></div></div>
    <table><thead><tr><th>#</th><th>Code</th><th>Item</th><th>UoM</th><th class="right">Qty</th>
    <th class="right">Rate</th><th class="right">GST %</th><th class="right">GST Amt</th><th class="right">Total</th></tr></thead><tbody>
    ${poItems.map((it, i) => `<tr><td>${i + 1}</td><td>${it.itemCode}</td><td>${it.itemName}</td>
    <td>${it.unitOfMeasure}</td><td class="right">${it.poItem.quantity}</td>
    <td class="right">Rs ${parseFloat(it.poItem.unitRate).toFixed(2)}</td>
    <td class="right">${it.poItem.gstRate}%</td>
    <td class="right">Rs ${parseFloat(it.poItem.gstAmount || "0").toFixed(2)}</td>
    <td class="right">Rs ${parseFloat(it.poItem.totalAmount).toFixed(2)}</td></tr>`).join("")}
    <tr class="total-row"><td colspan="7"></td><td class="right">Sub Total</td><td class="right">Rs ${parseFloat(poData.po.totalAmount || "0").toLocaleString()}</td></tr>
    <tr class="total-row"><td colspan="7"></td><td class="right">GST</td><td class="right">Rs ${parseFloat(poData.po.gstAmount || "0").toLocaleString()}</td></tr>
    <tr class="total-row"><td colspan="7"></td><td class="right">Grand Total</td><td class="right">Rs ${parseFloat(poData.po.grandTotal || "0").toLocaleString()}</td></tr>
    </tbody></table>
    ${poData.po.remarks ? `<div class="section"><div class="label">Remarks</div><div class="value">${poData.po.remarks}</div></div>` : ""}
    <div class="footer"><div style="display:flex;justify-content:space-between"><div>Prepared by: ${poData.po.createdBy || "N/A"}</div>
    <div>Approved by: ${poData.po.approvedBy || "Pending"}</div></div>
    <div style="margin-top:30px;text-align:center">This is a computer-generated document.</div></div>
    <div class="no-print" style="text-align:center;margin-top:20px"><button onclick="window.print()" style="padding:8px 24px;background:#0f172a;color:white;border:none;border-radius:4px;cursor:pointer">Print / Save as PDF</button></div>
    </body></html>`;
    res.send(html);
  } catch (err) { dbError(res, err); }
});

// ─── GRN ───

router.get("/inventory/grn", requireAuth, attachBranchScope(), async (req, res) => {
  try {
    const { status } = req.query;
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [];
    if (status && status !== "all") conds.push(eq(invGrnTable.status, status as string));
    if (parsed.branchId) conds.push(eq(invGrnTable.branchId, parsed.branchId));
    const grnScopeCond = branchScopeWhere(invGrnTable.branchId, scope);
    if (grnScopeCond) conds.push(grnScopeCond);

    const rows = await db.select({
      grn: invGrnTable,
      vendorName: invVendorsTable.name,
      poNumber: invPurchaseOrdersTable.poNumber,
      branchName: authBranchesTable.name,
    }).from(invGrnTable)
      .leftJoin(invVendorsTable, eq(invGrnTable.vendorId, invVendorsTable.id))
      .leftJoin(invPurchaseOrdersTable, eq(invGrnTable.poId, invPurchaseOrdersTable.id))
      .leftJoin(authBranchesTable, eq(invGrnTable.branchId, authBranchesTable.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invGrnTable.createdAt));
    res.json(rows.map(r => ({ ...r.grn, vendorName: r.vendorName, poNumber: r.poNumber, branchName: r.branchName })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/grn/:id/items", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      grnItem: invGrnItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
      itemIsExpiryTracked: invItemsTable.isExpiryTracked,
    }).from(invGrnItemsTable)
      .leftJoin(invItemsTable, eq(invGrnItemsTable.itemId, invItemsTable.id))
      .where(eq(invGrnItemsTable.grnId, id));
    res.json(rows.map(r => ({ ...r.grnItem, itemName: r.itemName, itemCode: r.itemCode, unitOfMeasure: r.unitOfMeasure, itemIsExpiryTracked: r.itemIsExpiryTracked })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/grn/from-po/:poId", async (req, res) => {
  const poId = validId(req.params.poId);
  if (!poId) { res.status(400).json({ error: "Invalid PO ID" }); return; }
  try {
    const [po] = await db.select({
      po: invPurchaseOrdersTable,
      vendorName: invVendorsTable.name,
    }).from(invPurchaseOrdersTable)
      .leftJoin(invVendorsTable, eq(invPurchaseOrdersTable.vendorId, invVendorsTable.id))
      .where(eq(invPurchaseOrdersTable.id, poId));
    if (!po) { res.status(404).json({ error: "PO not found" }); return; }

    const poItems = await db.select({
      poItem: invPoItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
      isExpiryTracked: invItemsTable.isExpiryTracked,
    }).from(invPoItemsTable)
      .leftJoin(invItemsTable, eq(invPoItemsTable.itemId, invItemsTable.id))
      .where(eq(invPoItemsTable.poId, poId));

    res.json({
      po: { ...po.po, vendorName: po.vendorName },
      items: poItems.map(r => ({
        itemId: r.poItem.itemId,
        itemCode: r.itemCode,
        itemName: r.itemName,
        unitOfMeasure: r.unitOfMeasure,
        orderedQty: r.poItem.quantity,
        receivedQty: r.poItem.receivedQty ?? 0,
        pendingQty: r.poItem.pendingQty ?? (r.poItem.quantity - (r.poItem.receivedQty ?? 0)),
        unitRate: r.poItem.unitRate,
        isExpiryTracked: r.isExpiryTracked ?? false,
      })),
    });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/grn/quick-scan", async (req, res) => {
  try {
    const body = z.object({
      itemId: z.number(),
      batchNo: z.string().min(1),
      expiryDate: z.string().nullable().optional(),
      qtyReceived: z.number().positive(),
      unitCost: z.number().min(0).optional(),
      branchId: z.number().optional(),
    }).parse(req.body);

    const branchId = requireUserBranchId(req, res, body.branchId);
    if (branchId === null) return;

    const existing = await db.execute(sql`
      SELECT id, current_qty FROM inv_stock_balance
      WHERE item_id = ${body.itemId} AND batch_no = ${body.batchNo} AND branch_id = ${branchId}
      LIMIT 1
    `);
    if (existing.rows.length > 0) {
      const updateParts = [
        sql`current_qty = current_qty + ${body.qtyReceived}`,
        sql`unit_cost = ${String(body.unitCost || 0)}`,
        sql`last_updated = now()`,
      ];
      if (body.expiryDate) updateParts.push(sql`expiry_date = ${body.expiryDate}`);
      await db.execute(sql`UPDATE inv_stock_balance SET ${sql.join(updateParts, sql`, `)} WHERE id = ${existing.rows[0].id}`);
    } else {
      await db.execute(sql`
        INSERT INTO inv_stock_balance (item_id, branch_id, batch_no, expiry_date, current_qty, unit_cost, last_updated)
        VALUES (${body.itemId}, ${branchId}, ${body.batchNo}, ${body.expiryDate || null}, ${body.qtyReceived}, ${String(body.unitCost || 0)}, now())
      `);
    }
    res.json({ success: true, message: "Quick GRN recorded" });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/grn", async (req, res) => {
  const body = z.object({
    grnNumber: z.string().optional(),
    poId: z.number().optional(),
    branchId: z.number().optional(),
    vendorId: z.number(),
    receivedBy: z.string(),
    receiveDate: z.string(),
    invoiceNumber: z.string().optional(),
    invoiceDate: z.string().optional(),
    invoiceAmount: z.string().optional(),
    grnType: z.enum(["manual", "from_po"]).optional(),
    remarks: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      batchNo: z.string().optional(),
      expiryDate: z.string().optional(),
      quantityReceived: z.number().min(0),
      quantityRejected: z.number().min(0).optional(),
      unitRate: z.string(),
      mrp: z.string().optional(),
      qcConditionOk: z.boolean().optional(),
      qcQtyMatches: z.boolean().optional(),
      qcExpiryValid: z.boolean().optional(),
      rejectionReason: z.string().optional(),
      isExpiryTracked: z.boolean().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { items, ...grnData } = body.data;
    // Branch-scoped users always pinned to their JWT branch; admins may pass body.branchId.
    const branchId = requireUserBranchId(req, res, grnData.branchId);
    if (branchId === null) return;
    grnData.branchId = branchId;

    if (!grnData.grnNumber) {
      const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invGrnTable);
      grnData.grnNumber = `GRN-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;
    }

    let totalRejected = 0;
    let anyQcFail = false;
    const processedItems = items.map(it => {
      const rejected = it.quantityRejected || 0;
      const accepted = it.quantityReceived - rejected;
      totalRejected += rejected;
      const qcOk = (it.qcConditionOk !== false) && (it.qcQtyMatches !== false) && (it.qcExpiryValid !== false);
      if (!qcOk) anyQcFail = true;
      return { ...it, quantityAccepted: accepted, qcConditionOk: it.qcConditionOk ?? true, qcQtyMatches: it.qcQtyMatches ?? true, qcExpiryValid: it.qcExpiryValid ?? true };
    });

    const qcStatus = anyQcFail ? "failed" : "passed";
    const grnStatus = totalRejected > 0 ? "partial" : "pending";

    const [grn] = await db.insert(invGrnTable).values({
      ...grnData,
      status: grnStatus,
      qcStatus,
    } as any).returning();

    for (const it of processedItems) {
      await db.insert(invGrnItemsTable).values({
        grnId: grn.id, itemId: it.itemId,
        batchNo: it.batchNo || null, expiryDate: it.expiryDate || null,
        quantityReceived: it.quantityReceived, quantityRejected: it.quantityRejected || 0,
        quantityAccepted: it.quantityAccepted,
        unitRate: it.unitRate, mrp: it.mrp || null,
        qcConditionOk: it.qcConditionOk, qcQtyMatches: it.qcQtyMatches,
        qcExpiryValid: it.qcExpiryValid, rejectionReason: it.rejectionReason || null,
        isExpiryTracked: it.isExpiryTracked ?? false,
      });
    }

    if (grnData.poId) {
      for (const it of processedItems) {
        const [poItem] = await db.select().from(invPoItemsTable)
          .where(and(eq(invPoItemsTable.poId, grnData.poId!), eq(invPoItemsTable.itemId, it.itemId)));
        if (poItem) {
          const newReceived = (poItem.receivedQty ?? 0) + it.quantityAccepted;
          const pending = poItem.quantity - newReceived;
          await db.update(invPoItemsTable).set({ receivedQty: newReceived, pendingQty: Math.max(0, pending) })
            .where(eq(invPoItemsTable.id, poItem.id));
        }
      }
      const allPoItems = await db.select().from(invPoItemsTable).where(eq(invPoItemsTable.poId, grnData.poId));
      const allComplete = allPoItems.every(it => (it.receivedQty ?? 0) >= it.quantity);
      const anyRecvd = allPoItems.some(it => (it.receivedQty ?? 0) > 0);
      await db.update(invPurchaseOrdersTable).set({
        deliveryStatus: allComplete ? "complete" : anyRecvd ? "partial" : "pending",
      }).where(eq(invPurchaseOrdersTable.id, grnData.poId));
    }

    let returnNoteNumber: string | null = null;
    if (totalRejected > 0) {
      const [rnCount] = await db.select({ count: sql<number>`count(*)::int` }).from(invGrnTable).where(sql`return_note_number IS NOT NULL`);
      returnNoteNumber = `RN-${new Date().getFullYear()}-${String((rnCount?.count ?? 0) + 1).padStart(4, "0")}`;
      await db.update(invGrnTable).set({ returnNoteNumber }).where(eq(invGrnTable.id, grn.id));
    }

    res.status(201).json({ ...grn, returnNoteNumber, qcStatus, totalRejected });
  } catch (err: any) {
    if (err?.code === "23505") { res.status(409).json({ error: "GRN number already exists" }); return; }
    dbError(res, err);
  }
});

router.patch("/inventory/grn/:id/approve", requireAuth, async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    approvedBy: z.string(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;
  try {
    const [grn] = await db.select().from(invGrnTable).where(eq(invGrnTable.id, id));
    if (!grn) { res.status(404).json({ error: "GRN not found" }); return; }
    if (grn.status === "complete") { res.status(400).json({ error: "GRN already completed" }); return; }
    if (grn.branchId == null) { res.status(409).json({ error: "GRN has no branch assigned; cannot approve" }); return; }
    if (!assertBranchAllowed(req, res, grn.branchId)) return;

    const grnItems = await db.select().from(invGrnItemsTable).where(eq(invGrnItemsTable.grnId, id));

    for (const it of grnItems) {
      if (it.quantityAccepted <= 0) continue;

      const batchConds = [eq(invStockBalanceTable.itemId, it.itemId)];
      if (it.batchNo) {
        batchConds.push(eq(invStockBalanceTable.batchNo, it.batchNo));
      } else {
        batchConds.push(sql`${invStockBalanceTable.batchNo} IS NULL`);
      }

      if (grn.branchId) batchConds.push(eq(invStockBalanceTable.branchId, grn.branchId));

      const existing = await db.select().from(invStockBalanceTable).where(and(...batchConds));
      const openingQty = existing.length > 0 ? existing[0].currentQty : 0;

      if (existing.length > 0) {
        const oldQty = existing[0].currentQty;
        const oldCost = parseFloat(existing[0].unitCost || "0");
        const newCost = parseFloat(it.unitRate);
        const wac = oldQty + it.quantityAccepted > 0
          ? ((oldQty * oldCost) + (it.quantityAccepted * newCost)) / (oldQty + it.quantityAccepted) : newCost;

        await db.update(invStockBalanceTable).set({
          currentQty: sql`${invStockBalanceTable.currentQty} + ${it.quantityAccepted}`,
          unitCost: wac.toFixed(2),
          wacValue: ((oldQty + it.quantityAccepted) * wac).toFixed(2),
          expiryDate: it.expiryDate || existing[0].expiryDate,
          lastUpdated: new Date(),
        }).where(eq(invStockBalanceTable.id, existing[0].id));
      } else {
        await db.insert(invStockBalanceTable).values({
          itemId: it.itemId, branchId: grn.branchId,
          batchNo: it.batchNo || null,
          expiryDate: it.expiryDate || null, currentQty: it.quantityAccepted,
          unitCost: it.unitRate,
          wacValue: (it.quantityAccepted * parseFloat(it.unitRate)).toFixed(2),
        });
      }

      const prevBalance = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` })
        .from(invStockBalanceTable).where(eq(invStockBalanceTable.itemId, it.itemId));
      const closingQty = openingQty + it.quantityAccepted;

      await db.insert(invStockLedgerTable).values({
        itemId: it.itemId, branchId: grn.branchId,
        batchNo: it.batchNo || null,
        expiryDate: it.expiryDate || null, transactionType: "GRN",
        transactionRefId: grn.id, transactionDate: grn.receiveDate,
        openingQty, quantityIn: it.quantityAccepted, quantityOut: 0,
        closingQty, balanceQty: prevBalance[0]?.total ?? it.quantityAccepted,
        unitCost: it.unitRate,
        totalValue: (it.quantityAccepted * parseFloat(it.unitRate)).toFixed(2),
        remarks: `GRN ${grn.grnNumber} approved`, createdBy: body.data.approvedBy,
      });
    }

    // Idempotency guard (same class as task #96 for PO approval): the budget is
    // charged exactly once per GRN. The status guard above blocks re-approving a
    // "complete" GRN, but the budget insert and the status="complete" update are
    // not in one transaction, so a partial failure could leave a charged GRN in a
    // non-complete state and let a retry double-charge. Skip the budget write if a
    // utilization row already exists for (referenceType="GRN", referenceId=grn.id).
    const existingGrnUtil = await db.select().from(budgetUtilizationTable).where(and(
      eq(budgetUtilizationTable.referenceType, "GRN"),
      eq(budgetUtilizationTable.referenceId, grn.id),
    ));
    const grnAlreadyCharged = existingGrnUtil.length > 0;

    if (grn.poId) {
      const [po] = await db.select().from(invPurchaseOrdersTable).where(eq(invPurchaseOrdersTable.id, grn.poId));
      if (po && po.indentId) {
        const [indent] = await db.select().from(invIndentsTable).where(eq(invIndentsTable.id, po.indentId));
        if (indent && indent.departmentId) {
          const now = new Date();
          const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
          const fy = `${fyYear}-${(fyYear + 1).toString().slice(2)}`;
          const grnAmount = parseFloat(grn.invoiceAmount || "0");
          const poAmount = parseFloat(po.grandTotal || "0");

          const existingPoUtil = await db.select().from(budgetUtilizationTable).where(and(
            eq(budgetUtilizationTable.referenceType, "PO"),
            eq(budgetUtilizationTable.referenceId, po.id),
          ));

          const delta = grnAmount - (existingPoUtil.length > 0 ? poAmount : 0);

          if (!grnAlreadyCharged && delta !== 0) {
            const allocations = await db.select().from(budgetAllocationsTable).where(and(
              eq(budgetAllocationsTable.departmentId, indent.departmentId),
              eq(budgetAllocationsTable.financialYear, fy),
              eq(budgetAllocationsTable.isActive, true),
              indent.branchId ? eq(budgetAllocationsTable.branchId, indent.branchId) : sql`${budgetAllocationsTable.branchId} IS NULL`,
            ));

            if (allocations.length > 0) {
              const alloc = allocations[0];
              await db.insert(budgetUtilizationTable).values({
                allocationId: alloc.id,
                referenceType: "GRN",
                referenceId: grn.id,
                amount: delta.toFixed(2),
                description: delta > 0
                  ? `GRN ${grn.grnNumber} - additional cost over PO: Rs ${delta.toLocaleString()}`
                  : `GRN ${grn.grnNumber} - cost adjustment from PO: Rs ${delta.toLocaleString()}`,
              });
            }
          }
        }
      }
    } else if (!grnAlreadyCharged && !grn.poId && grn.branchId) {
      const grnAmount = parseFloat(grn.invoiceAmount || "0");
      if (grnAmount > 0) {
        const now = new Date();
        const fyYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
        const fy = `${fyYear}-${(fyYear + 1).toString().slice(2)}`;

        const allocations = await db.select().from(budgetAllocationsTable).where(and(
          eq(budgetAllocationsTable.financialYear, fy),
          eq(budgetAllocationsTable.isActive, true),
          eq(budgetAllocationsTable.branchId, grn.branchId),
        ));

        if (allocations.length > 0) {
          const alloc = allocations[0];
          await db.insert(budgetUtilizationTable).values({
            allocationId: alloc.id,
            referenceType: "GRN",
            referenceId: grn.id,
            amount: grnAmount.toFixed(2),
            description: `Direct GRN ${grn.grnNumber} approved - Rs ${grnAmount.toLocaleString()}`,
          });
        }
      }
    }

    const [updated] = await db.update(invGrnTable).set({
      status: "complete", approvedBy: body.data.approvedBy, approvedAt: new Date(),
    }).where(eq(invGrnTable.id, id)).returning();

    // Task #103: auto-draft a vendor bill from this GRN. Idempotent (UNIQUE(grn_id))
    // and best-effort: a failure here must NOT roll back the approved GRN since
    // stock & budget side-effects above are already persisted (matching existing
    // best-effort budget pattern). Errors are logged for ops follow-up.
    let autoDraftedBillId: number | null = null;
    try {
      const r = await createDraftInvoiceFromGrns([id], { orgId, sourceType: 'auto_grn' });
      autoDraftedBillId = r?.invoice?.id ?? null;
    } catch (e: any) {
      console.error(`[GRN ${id}] auto-draft bill failed:`, e?.message);
    }

    res.json({ ...updated, autoDraftedBillId });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/grn/:id/return-note", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const grnRows = await db.select({
      grn: invGrnTable,
      vendorName: invVendorsTable.name,
      vendorAddress: invVendorsTable.address,
      vendorPhone: invVendorsTable.phone,
      vendorGstin: invVendorsTable.gstin,
      branchName: authBranchesTable.name,
    }).from(invGrnTable)
      .leftJoin(invVendorsTable, eq(invGrnTable.vendorId, invVendorsTable.id))
      .leftJoin(authBranchesTable, eq(invGrnTable.branchId, authBranchesTable.id))
      .where(eq(invGrnTable.id, id));
    if (grnRows.length === 0) { res.status(404).json({ error: "GRN not found" }); return; }
    const g = grnRows[0];

    const rejectedItems = await db.select({
      grnItem: invGrnItemsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      unitOfMeasure: invItemsTable.unitOfMeasure,
    }).from(invGrnItemsTable)
      .leftJoin(invItemsTable, eq(invGrnItemsTable.itemId, invItemsTable.id))
      .where(and(eq(invGrnItemsTable.grnId, id), sql`${invGrnItemsTable.quantityRejected} > 0`));

    if (rejectedItems.length === 0) { res.status(400).json({ error: "No rejected items in this GRN" }); return; }

    // Per-tenant lookup keys on `org_settings.org_id` (Task #1148).
    // The return-note endpoint is a GET that may be hit by an
    // unauthenticated browser print, so fall back to the historical
    // default-tenant org_id (1) when no caller orgId is available.
    const printerOrgId = ((req as any).user?.orgId as number | undefined) ?? 1;
    const orgRows = await db.execute(
      sql`SELECT * FROM org_settings WHERE org_id = ${printerOrgId} LIMIT 1`,
    );
    const org = (orgRows as any).rows?.[0] || {};

    res.setHeader("Content-Type", "text/html");
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Return Note ${g.grn.returnNoteNumber || ""}</title>
    <style>body{font-family:Arial,sans-serif;margin:20px;color:#1e293b}h1{font-size:18px;margin:0}
    .header{display:flex;justify-content:space-between;border-bottom:2px solid #dc2626;padding-bottom:12px;margin-bottom:16px}
    table{width:100%;border-collapse:collapse;margin:12px 0}
    th,td{border:1px solid #e2e8f0;padding:6px 8px;font-size:12px;text-align:left}
    th{background:#fef2f2;font-size:11px;text-transform:uppercase}
    .right{text-align:right} .section{margin:14px 0} .label{font-size:11px;color:#64748b;margin-bottom:2px}
    .value{font-size:13px} .footer{margin-top:40px;border-top:1px solid #e2e8f0;padding-top:12px;font-size:11px;color:#64748b}
    @media print{body{margin:0} .no-print{display:none}}</style></head><body>
    <div class="header"><div><h1 style="color:#dc2626">REJECTED ITEM RETURN NOTE</h1>
    <div style="font-size:11px;color:#64748b">${org.organization_name || "Hospital"}</div></div>
    <div style="text-align:right"><div style="font-size:14px;font-weight:bold;color:#dc2626">${g.grn.returnNoteNumber || "RN-PENDING"}</div>
    <div style="font-size:12px">GRN: ${g.grn.grnNumber}</div>
    <div style="font-size:12px">Date: ${g.grn.receiveDate}</div></div></div>
    <div style="display:flex;gap:40px" class="section">
    <div style="flex:1"><div class="label">Vendor</div><div class="value"><strong>${g.vendorName}</strong><br/>
    ${g.vendorAddress || ""}${g.vendorPhone ? "<br/>Ph: " + g.vendorPhone : ""}
    ${g.vendorGstin ? "<br/>GSTIN: " + g.vendorGstin : ""}</div></div>
    <div style="flex:1"><div class="label">Return From</div><div class="value">${g.branchName || "Main Branch"}<br/>
    Received By: ${g.grn.receivedBy}</div></div></div>
    <table><thead><tr><th>#</th><th>Code</th><th>Item</th><th>UoM</th><th class="right">Qty Rejected</th>
    <th>QC: Condition</th><th>QC: Qty Match</th><th>QC: Expiry</th><th>Reason</th></tr></thead><tbody>
    ${rejectedItems.map((r, i) => `<tr><td>${i + 1}</td><td>${r.itemCode}</td><td>${r.itemName}</td>
    <td>${r.unitOfMeasure}</td><td class="right" style="color:#dc2626;font-weight:bold">${r.grnItem.quantityRejected}</td>
    <td>${r.grnItem.qcConditionOk ? "OK" : "FAIL"}</td>
    <td>${r.grnItem.qcQtyMatches ? "OK" : "FAIL"}</td>
    <td>${r.grnItem.qcExpiryValid ? "OK" : "FAIL"}</td>
    <td>${r.grnItem.rejectionReason || "-"}</td></tr>`).join("")}
    </tbody></table>
    <div class="footer"><div style="display:flex;justify-content:space-between">
    <div>Prepared by: ${g.grn.receivedBy}</div><div>Vendor Acknowledgement: _______________</div></div>
    <div style="margin-top:30px;text-align:center">This is a computer-generated document.</div></div>
    <div class="no-print" style="text-align:center;margin-top:20px"><button onclick="window.print()" style="padding:8px 24px;background:#dc2626;color:white;border:none;border-radius:4px;cursor:pointer">Print / Save as PDF</button></div>
    </body></html>`;
    res.send(html);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/approved-pos-for-grn", requireAuth, attachBranchScope(), async (req, res) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [eq(invPurchaseOrdersTable.status, "approved"), sql`${invPurchaseOrdersTable.deliveryStatus} != 'complete'`];
    if (parsed.branchId) conds.push(eq(invPurchaseOrdersTable.branchId, parsed.branchId));
    const scopeCond = branchScopeWhere(invPurchaseOrdersTable.branchId, scope);
    if (scopeCond) conds.push(scopeCond);
    const rows = await db.select({
      po: invPurchaseOrdersTable,
      vendorName: invVendorsTable.name,
    }).from(invPurchaseOrdersTable)
      .leftJoin(invVendorsTable, eq(invPurchaseOrdersTable.vendorId, invVendorsTable.id))
      .where(and(...conds))
      .orderBy(desc(invPurchaseOrdersTable.createdAt));
    res.json(rows.map(r => ({ ...r.po, vendorName: r.vendorName })));
  } catch (err) { dbError(res, err); }
});

// ─── Stock Balance ───
router.get("/inventory/stock", requireAuth, attachBranchScope(), async (req, res) => {
  const search = req.query.search as string | undefined;
  const lowOnly = req.query.lowStock === "true";
  const expiringOnly = req.query.expiring === "true";
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  const itemId = qInt(req.query.itemId, "itemId");
  const scope = resolveRequestBranchScope(req);
  if (branchId !== undefined && !isBranchAllowed(scope, branchId)) {
    res.status(403).json({ error: "Branch not in your allowed scope" }); return;
  }
  try {
    let q = db.select({
      balance: invStockBalanceTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      categoryName: invCategoriesTable.name,
      unitOfMeasure: invItemsTable.unitOfMeasure,
      reorderLevel: invItemsTable.reorderLevel,
      minLevel: invItemsTable.minLevel,
      maxLevel: invItemsTable.maxLevel,
      itemType: invItemsTable.itemType,
      mrp: invItemsTable.mrp,
      isExpiryTracked: invItemsTable.isExpiryTracked,
      branchName: authBranchesTable.name,
    }).from(invStockBalanceTable)
      .innerJoin(invItemsTable, eq(invStockBalanceTable.itemId, invItemsTable.id))
      .leftJoin(invCategoriesTable, eq(invItemsTable.categoryId, invCategoriesTable.id))
      .leftJoin(authBranchesTable, eq(invStockBalanceTable.branchId, authBranchesTable.id))
      .orderBy(invItemsTable.name)
      .$dynamic();
    const conds = [];
    if (search) conds.push(ilike(invItemsTable.name, `%${search}%`));
    if (lowOnly) conds.push(sql`${invStockBalanceTable.currentQty} <= ${invItemsTable.reorderLevel}`);
    if (expiringOnly) conds.push(and(
      sql`${invStockBalanceTable.expiryDate} IS NOT NULL`,
      lte(invStockBalanceTable.expiryDate, sql`(CURRENT_DATE + interval '90 days')::date`),
    ));
    if (branchId) conds.push(eq(invStockBalanceTable.branchId, branchId));
    if (itemId) conds.push(eq(invStockBalanceTable.itemId, itemId));
    const scopeCond = branchScopeWhere(invStockBalanceTable.branchId, scope);
    if (scopeCond) conds.push(scopeCond);
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map(r => ({
      ...r.balance, itemName: r.itemName, itemCode: r.itemCode, categoryName: r.categoryName,
      unitOfMeasure: r.unitOfMeasure, reorderLevel: r.reorderLevel, minLevel: r.minLevel,
      maxLevel: r.maxLevel, itemType: r.itemType, mrp: r.mrp, isExpiryTracked: r.isExpiryTracked,
      branchName: r.branchName,
    })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/stock/summary", requireAuth, attachBranchScope(), async (req, res) => {
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  const scope = resolveRequestBranchScope(req);
  if (branchId !== undefined && !isBranchAllowed(scope, branchId)) {
    res.status(403).json({ error: "Branch not in your allowed scope" }); return;
  }
  try {
    const branchCond = branchId
      ? sql`AND sb.branch_id = ${branchId}`
      : (scope === null ? sql`` : sql`AND ${sql.raw(branchScopeRawClause(scope, "sb.branch_id"))}`);
    const result = await db.execute(sql`
      SELECT 
        count(DISTINCT sb.item_id)::int as total_items,
        coalesce(sum(sb.current_qty),0)::int as total_qty,
        coalesce(sum(sb.current_qty * COALESCE(sb.unit_cost::numeric, 0)),0)::numeric(14,2) as total_value,
        count(DISTINCT CASE WHEN sb.current_qty <= COALESCE(i.reorder_level, 0) THEN sb.item_id END)::int as low_stock_items,
        count(DISTINCT CASE WHEN sb.expiry_date IS NOT NULL AND sb.expiry_date <= CURRENT_DATE + interval '90 days' THEN sb.id END)::int as expiring_batches,
        count(DISTINCT CASE WHEN sb.expiry_date IS NOT NULL AND sb.expiry_date < CURRENT_DATE THEN sb.id END)::int as expired_batches,
        count(DISTINCT sb.batch_no)::int as total_batches
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      WHERE sb.current_qty > 0 ${branchCond}
    `);
    const row = (result as any).rows?.[0] || {};
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/stock/item/:itemId", requireAuth, attachBranchScope(), async (req, res) => {
  const itemId = paramId(req.params.itemId);
  if (!itemId) { res.status(400).json({ error: "Invalid item ID" }); return; }
  const scope = resolveRequestBranchScope(req);
  try {
    const scopeCond = branchScopeWhere(invStockBalanceTable.branchId, scope);
    const conds = [eq(invStockBalanceTable.itemId, itemId)];
    if (scopeCond) conds.push(scopeCond);
    const balances = await db.select({
      balance: invStockBalanceTable,
      branchName: authBranchesTable.name,
    }).from(invStockBalanceTable)
      .leftJoin(authBranchesTable, eq(invStockBalanceTable.branchId, authBranchesTable.id))
      .where(and(...conds))
      .orderBy(invStockBalanceTable.expiryDate);

    const [item] = await db.select().from(invItemsTable).where(eq(invItemsTable.id, itemId));

    const totalQty = balances.reduce((s, b) => s + b.balance.currentQty, 0);
    const totalCostWeighted = balances.reduce((s, b) => s + b.balance.currentQty * parseFloat(b.balance.unitCost || "0"), 0);
    const wac = totalQty > 0 ? (totalCostWeighted / totalQty) : 0;

    res.json({
      item,
      wac: wac.toFixed(2),
      totalQty,
      totalValue: totalCostWeighted.toFixed(2),
      batches: balances.map(b => ({ ...b.balance, branchName: b.branchName })),
    });
  } catch (err) { dbError(res, err); }
});

// ─── Stock Ledger ───
router.get("/inventory/stock-ledger", requireAuth, attachBranchScope(), async (req, res) => {
  const itemId = req.query.itemId ? parseInt(req.query.itemId as string) : undefined;
  const fromDate = req.query.from as string | undefined;
  const toDate = req.query.to as string | undefined;
  const txnType = req.query.type as string | undefined;
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  const limit = req.query.limit ? parseInt(req.query.limit as string) : 200;
  const scope = resolveRequestBranchScope(req);
  if (branchId !== undefined && !isBranchAllowed(scope, branchId)) {
    res.status(403).json({ error: "Branch not in your allowed scope" }); return;
  }
  try {
    let q = db.select({
      ledger: invStockLedgerTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      branchName: authBranchesTable.name,
    }).from(invStockLedgerTable)
      .leftJoin(invItemsTable, eq(invStockLedgerTable.itemId, invItemsTable.id))
      .leftJoin(authBranchesTable, eq(invStockLedgerTable.branchId, authBranchesTable.id))
      .orderBy(desc(invStockLedgerTable.createdAt))
      .limit(limit)
      .$dynamic();
    const conds = [];
    if (itemId) conds.push(eq(invStockLedgerTable.itemId, itemId));
    if (fromDate) conds.push(gte(invStockLedgerTable.transactionDate, fromDate));
    if (toDate) conds.push(lte(invStockLedgerTable.transactionDate, toDate));
    if (txnType && txnType !== "all") conds.push(eq(invStockLedgerTable.transactionType, txnType));
    if (branchId) conds.push(eq(invStockLedgerTable.branchId, branchId));
    const ledgerScopeCond = branchScopeWhere(invStockLedgerTable.branchId, scope);
    if (ledgerScopeCond) conds.push(ledgerScopeCond);
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows.map(r => ({ ...r.ledger, itemName: r.itemName, itemCode: r.itemCode, branchName: r.branchName })));
  } catch (err) { dbError(res, err); }
});

// ─── Stock Issue (FEFO/FIFO with manual override, patient/counter support) ───
router.post("/inventory/issue", async (req, res) => {
  const body = z.object({
    departmentId: z.number().optional(),
    branchId: z.number().optional(),
    patientId: z.number().optional(),
    saleId: z.union([z.string(), z.number()]).optional(),
    issueType: z.enum(["department", "patient", "counter_sale"]).default("department"),
    issuedBy: z.string(),
    issueDate: z.string(),
    remarks: z.string().optional(),
    manualOverride: z.boolean().optional(),
    overrideReason: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      itemName: z.string().optional(),
      qty: z.number().min(1),
      batchNo: z.string().optional(),
    })),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { items, branchId: bodyBranchId, manualOverride, overrideReason, ...issueData } = body.data;
    const issueBranchId = requireUserBranchId(req, res, bodyBranchId);
    if (issueBranchId === null) return;

    if (body.data.issueType === "patient" && !body.data.patientId) {
      res.status(400).json({ error: "Patient ID is required for patient issuance" }); return;
    }
    if (manualOverride && !overrideReason) {
      res.status(400).json({ error: "Override reason is required for manual batch selection" }); return;
    }

    const itemIds = items.map(it => it.itemId);
    const itemRows = await db.select({ id: invItemsTable.id, name: invItemsTable.name }).from(invItemsTable).where(sql`${invItemsTable.id} IN ${itemIds}`);
    const itemNameMap = Object.fromEntries(itemRows.map(r => [r.id, r.name]));
    const resolvedItems = items.map(it => ({ ...it, itemName: it.itemName || itemNameMap[it.itemId] || `Item #${it.itemId}` }));

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invIssueNotesTable);
    const issueNumber = `ISS-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;

    const issuedItems: { itemId: number; itemName: string; qty: number; batchNo?: string; expiryDate?: string; unitCost?: string }[] = [];
    const ledgerEntries: any[] = [];

    for (const it of resolvedItems) {
      let remaining = it.qty;

      if (manualOverride && it.batchNo) {
        const manualResult = await db.execute(sql`
          SELECT * FROM inv_stock_balance
          WHERE item_id = ${it.itemId} AND current_qty > 0
            AND batch_no = ${it.batchNo}
            ${issueBranchId ? sql`AND (branch_id = ${issueBranchId} OR branch_id IS NULL)` : sql``}
          LIMIT 1
        `);
        const manualBatches = (manualResult as any).rows || [];
        if (manualBatches.length === 0 || manualBatches[0].current_qty < it.qty) {
          res.status(400).json({ error: `Batch ${it.batchNo} for ${it.itemName}: insufficient stock (available: ${manualBatches[0]?.current_qty ?? 0}, requested: ${it.qty})` }); return;
        }
        const batch = manualBatches[0];
        await db.update(invStockBalanceTable).set({ currentQty: sql`current_qty - ${it.qty}`, lastUpdated: new Date() }).where(eq(invStockBalanceTable.id, batch.id));

        issuedItems.push({ itemId: it.itemId, itemName: it.itemName, qty: it.qty, batchNo: batch.batch_no || undefined, expiryDate: batch.expiry_date || undefined, unitCost: batch.unit_cost || undefined });

        const afterBal = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` }).from(invStockBalanceTable).where(eq(invStockBalanceTable.itemId, it.itemId));
        ledgerEntries.push({
          itemId: it.itemId, branchId: issueBranchId,
          batchNo: batch.batch_no || null, expiryDate: batch.expiry_date || null,
          transactionType: "issue", transactionDate: body.data.issueDate,
          openingQty: batch.current_qty, quantityIn: 0, quantityOut: it.qty,
          closingQty: batch.current_qty - it.qty,
          balanceQty: afterBal[0]?.total ?? 0,
          unitCost: batch.unit_cost || "0",
          totalValue: (it.qty * parseFloat(batch.unit_cost || "0")).toFixed(2),
          remarks: `Issue ${issueNumber} - Batch ${batch.batch_no} (MANUAL OVERRIDE: ${overrideReason})`,
          createdBy: body.data.issuedBy,
        });
        continue;
      }

      const branchCond = issueBranchId ? sql`AND (branch_id = ${issueBranchId} OR branch_id IS NULL)` : sql``;
      const batchesResult = await db.execute(sql`
        SELECT * FROM inv_stock_balance
        WHERE item_id = ${it.itemId} AND current_qty > 0 ${branchCond}
        ORDER BY
          CASE WHEN expiry_date IS NOT NULL THEN 0 ELSE 1 END,
          COALESCE(expiry_date, '9999-12-31') ASC,
          last_updated ASC
      `);
      const batches = (batchesResult as any).rows || [];

      const totalAvail = batches.reduce((s: number, b: any) => s + b.current_qty, 0);
      if (totalAvail < it.qty) {
        res.status(400).json({ error: `Insufficient stock for ${it.itemName} (available: ${totalAvail}, requested: ${it.qty})` }); return;
      }

      for (const batch of batches) {
        if (remaining <= 0) break;
        const deduct = Math.min(remaining, batch.current_qty);
        remaining -= deduct;

        await db.update(invStockBalanceTable).set({ currentQty: sql`current_qty - ${deduct}`, lastUpdated: new Date() }).where(eq(invStockBalanceTable.id, batch.id));

        issuedItems.push({ itemId: it.itemId, itemName: it.itemName, qty: deduct, batchNo: batch.batch_no || undefined, expiryDate: batch.expiry_date || undefined, unitCost: batch.unit_cost || undefined });

        const afterBal = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` }).from(invStockBalanceTable).where(eq(invStockBalanceTable.itemId, it.itemId));
        const openingQty = (afterBal[0]?.total ?? 0) + deduct;

        ledgerEntries.push({
          itemId: it.itemId, branchId: issueBranchId,
          batchNo: batch.batch_no || null, expiryDate: batch.expiry_date || null,
          transactionType: "issue", transactionDate: body.data.issueDate,
          openingQty, quantityIn: 0, quantityOut: deduct,
          closingQty: afterBal[0]?.total ?? 0,
          balanceQty: afterBal[0]?.total ?? 0,
          unitCost: batch.unit_cost || "0",
          totalValue: (deduct * parseFloat(batch.unit_cost || "0")).toFixed(2),
          remarks: `Issue ${issueNumber} - ${batch.batch_no ? `Batch ${batch.batch_no}` : "no batch"} (${batch.expiry_date ? `exp: ${batch.expiry_date}` : "non-expiry"}, FEFO)`,
          createdBy: body.data.issuedBy,
        });
      }
    }

    const [issue] = await db.insert(invIssueNotesTable).values({
      issueNumber,
      branchId: issueBranchId,
      patientId: body.data.patientId || null,
      saleId: body.data.saleId ? (typeof body.data.saleId === "string" ? (parseInt(body.data.saleId) || null) : body.data.saleId) : null,
      manualOverride: manualOverride || false,
      overrideReason: overrideReason || null,
      ...issueData,
      items: issuedItems,
    } as any).returning();

    for (const entry of ledgerEntries) {
      entry.transactionRefId = issue.id;
      await db.insert(invStockLedgerTable).values(entry);
    }

    res.status(201).json({ ...issue, fefoApplied: !manualOverride, batchesUsed: issuedItems.length });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/issues", requireAuth, attachBranchScope(), async (req, res) => {
  const { issueType, status } = req.query;
  try {
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [];
    if (issueType && issueType !== "all") conds.push(eq(invIssueNotesTable.issueType, issueType as string));
    if (status && status !== "all") conds.push(eq(invIssueNotesTable.status, status as string));
    if (parsed.branchId) conds.push(eq(invIssueNotesTable.branchId, parsed.branchId));
    const issuesScopeCond = branchScopeWhere(invIssueNotesTable.branchId, scope);
    if (issuesScopeCond) conds.push(issuesScopeCond);

    const rows = await db.select({
      issue: invIssueNotesTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
      patientFirstName: patientsTable.firstName,
      patientLastName: patientsTable.lastName,
      patientMrn: patientsTable.mrn,
    }).from(invIssueNotesTable)
      .leftJoin(departmentsTable, eq(invIssueNotesTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invIssueNotesTable.branchId, authBranchesTable.id))
      .leftJoin(patientsTable, eq(invIssueNotesTable.patientId, patientsTable.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invIssueNotesTable.createdAt));
    res.json(rows.map(r => ({ ...r.issue, departmentName: r.departmentName, branchName: r.branchName, patientName: r.patientFirstName ? `${r.patientFirstName} ${r.patientLastName}` : null, patientMrn: r.patientMrn })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/issues/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      issue: invIssueNotesTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
      patientFirstName: patientsTable.firstName,
      patientLastName: patientsTable.lastName,
      patientMrn: patientsTable.mrn,
    }).from(invIssueNotesTable)
      .leftJoin(departmentsTable, eq(invIssueNotesTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invIssueNotesTable.branchId, authBranchesTable.id))
      .leftJoin(patientsTable, eq(invIssueNotesTable.patientId, patientsTable.id))
      .where(eq(invIssueNotesTable.id, id));
    if (rows.length === 0) { res.status(404).json({ error: "Issue not found" }); return; }
    const r = rows[0];
    res.json({ ...r.issue, departmentName: r.departmentName, branchName: r.branchName, patientName: r.patientFirstName ? `${r.patientFirstName} ${r.patientLastName}` : null, patientMrn: r.patientMrn });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/issues/:id/print", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      issue: invIssueNotesTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
      patientFirstName: patientsTable.firstName,
      patientLastName: patientsTable.lastName,
    }).from(invIssueNotesTable)
      .leftJoin(departmentsTable, eq(invIssueNotesTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invIssueNotesTable.branchId, authBranchesTable.id))
      .leftJoin(patientsTable, eq(invIssueNotesTable.patientId, patientsTable.id))
      .where(eq(invIssueNotesTable.id, id));
    if (rows.length === 0) { res.status(404).json({ error: "Issue not found" }); return; }
    const r = rows[0];
    const issue = { ...r.issue, departmentName: r.departmentName, branchName: r.branchName, patientName: r.patientFirstName ? `${r.patientFirstName} ${r.patientLastName}` : null };
    const items = (issue.items || []) as any[];
    const isPatient = issue.issueType === "patient";
    const totalItems = items.reduce((s: number, it: any) => s + (it.qty || 0), 0);

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${isPatient ? "Dispensing Label" : "Issue Slip"} - ${issue.issueNumber}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; padding: 20px; max-width: 800px; margin: auto; font-size: 12px; color: #333; }
  .header { text-align: center; border-bottom: 2px solid #333; padding-bottom: 12px; margin-bottom: 16px; }
  .header h1 { font-size: 16px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; }
  .header h2 { font-size: 13px; font-weight: 600; margin-top: 4px; color: #555; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px; margin-bottom: 16px; padding: 10px; background: #f9f9f9; border: 1px solid #ddd; border-radius: 4px; }
  .meta div { display: flex; gap: 6px; }
  .meta .label { font-weight: 600; color: #555; min-width: 100px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; }
  th { background: #f0f0f0; font-weight: 600; text-transform: uppercase; font-size: 10px; letter-spacing: 0.5px; }
  th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; }
  td.qty { text-align: right; font-weight: 600; }
  .footer { display: flex; justify-content: space-between; margin-top: 40px; padding-top: 12px; }
  .sig { text-align: center; min-width: 150px; }
  .sig-line { border-top: 1px solid #333; margin-top: 40px; padding-top: 4px; font-size: 11px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 3px; font-size: 10px; font-weight: 600; }
  .badge-dept { background: #e0e7ff; color: #3730a3; }
  .badge-patient { background: #dcfce7; color: #166534; }
  .badge-counter { background: #fef3c7; color: #92400e; }
  .override-note { background: #fef2f2; border: 1px solid #fecaca; padding: 8px; border-radius: 4px; margin-bottom: 12px; font-size: 11px; color: #991b1b; }
  @media print { body { padding: 10px; } .no-print { display: none; } }
</style></head><body>
<div class="header">
  <h1>${isPatient ? "Dispensing Label / Issue Slip" : "Stock Issue Slip"}</h1>
  <h2>${issue.branchName || "Hospital Pharmacy"}</h2>
</div>
<div class="meta">
  <div><span class="label">Issue No:</span><strong>${issue.issueNumber}</strong></div>
  <div><span class="label">Date:</span>${issue.issueDate}</div>
  <div><span class="label">Type:</span><span class="badge ${issue.issueType === "patient" ? "badge-patient" : issue.issueType === "counter_sale" ? "badge-counter" : "badge-dept"}">${issue.issueType === "patient" ? "Patient Dispensing" : issue.issueType === "counter_sale" ? "Counter Sale" : "Department Issue"}</span></div>
  ${issue.departmentName ? `<div><span class="label">Department:</span>${issue.departmentName}</div>` : ""}
  ${issue.patientName ? `<div><span class="label">Patient:</span><strong>${issue.patientName}</strong></div>` : ""}
  ${issue.saleId ? `<div><span class="label">Sale Ref:</span>#${issue.saleId}</div>` : ""}
  <div><span class="label">Issued By:</span>${issue.issuedBy}</div>
  <div><span class="label">Total Items:</span>${items.length} line items (${totalItems} units)</div>
</div>
${issue.manualOverride ? `<div class="override-note"><strong>Manual Override:</strong> ${issue.overrideReason}</div>` : ""}
<table>
  <thead><tr><th>#</th><th>Item</th><th>Batch</th>${isPatient ? "<th>Expiry</th>" : ""}<th style="text-align:right">Qty</th></tr></thead>
  <tbody>
    ${items.map((it: any, i: number) => `<tr><td>${i + 1}</td><td>${it.itemName}</td><td>${it.batchNo || "-"}</td>${isPatient ? `<td>${it.expiryDate || "-"}</td>` : ""}<td class="qty">${it.qty}</td></tr>`).join("")}
  </tbody>
</table>
${issue.remarks ? `<div style="margin-bottom:12px"><strong>Remarks:</strong> ${issue.remarks}</div>` : ""}
<div class="footer">
  <div class="sig"><div class="sig-line">Issued By</div></div>
  <div class="sig"><div class="sig-line">${isPatient ? "Patient / Attendant" : "Received By"}</div></div>
  <div class="sig"><div class="sig-line">Store In-charge</div></div>
</div>
<div class="no-print" style="text-align:center;margin-top:30px"><button onclick="window.print()" style="padding:8px 24px;font-size:13px;cursor:pointer">Print</button></div>
</body></html>`;
    res.setHeader("Content-Type", "text/html");
    res.send(html);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/patients/search", async (req, res) => {
  const { q } = req.query;
  if (!q || typeof q !== "string" || q.length < 2) { res.json([]); return; }
  try {
    const rows = await db.select({
      id: patientsTable.id,
      firstName: patientsTable.firstName,
      lastName: patientsTable.lastName,
      mrn: patientsTable.mrn,
      phone: patientsTable.phone,
    }).from(patientsTable)
      .where(sql`(${patientsTable.firstName} || ' ' || ${patientsTable.lastName}) ILIKE ${"%" + q + "%"} OR ${patientsTable.mrn} ILIKE ${"%" + q + "%"}`)
      .limit(10);
    res.json(rows.map(r => ({ ...r, fullName: `${r.firstName} ${r.lastName}` })));
  } catch (err) { dbError(res, err); }
});

// ─── Stock Adjustments (with reason codes + authorization + approval) ───
const POSITIVE_REASON_CODES = ["stock_found", "customer_return", "patient_return", "count_correction_up", "transfer_in_manual", "opening_balance", "other_positive"];
const NEGATIVE_REASON_CODES = ["breakage", "damage", "expiry_writeoff", "theft_loss", "count_correction_down", "spillage", "quality_reject", "other_negative"];

router.get("/inventory/adjustments", requireAuth, attachBranchScope(), async (req, res) => {
  const { status, type } = req.query;
  try {
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [];
    if (status && status !== "all") conds.push(eq(invStockAdjustmentsTable.status, status as string));
    if (type && type !== "all") conds.push(eq(invStockAdjustmentsTable.adjustmentType, type as string));
    if (parsed.branchId) conds.push(eq(invStockAdjustmentsTable.branchId, parsed.branchId));
    const adjScopeCond = branchScopeWhere(invStockAdjustmentsTable.branchId, scope);
    if (adjScopeCond) conds.push(adjScopeCond);

    const rows = await db.select({
      adjustment: invStockAdjustmentsTable,
      itemName: invItemsTable.name,
      itemCode: invItemsTable.itemCode,
      branchName: authBranchesTable.name,
    }).from(invStockAdjustmentsTable)
      .innerJoin(invItemsTable, eq(invStockAdjustmentsTable.itemId, invItemsTable.id))
      .leftJoin(authBranchesTable, eq(invStockAdjustmentsTable.branchId, authBranchesTable.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invStockAdjustmentsTable.createdAt));

    res.json(rows.map(r => ({ ...r.adjustment, itemName: r.itemName, itemCode: r.itemCode, branchName: r.branchName })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/adjustments/reason-codes", async (_req, res) => {
  res.json({ positive: POSITIVE_REASON_CODES, negative: NEGATIVE_REASON_CODES });
});

router.post("/inventory/stock/adjust", async (req, res) => {
  const body = z.object({
    itemId: z.number(),
    branchId: z.number().optional(),
    batchNo: z.string().optional(),
    adjustmentType: z.enum(["positive", "negative"]),
    adjustmentQty: z.number().min(1),
    reasonCode: z.string(),
    reasonDetail: z.string().optional(),
    adjustedBy: z.string(),
    authorizedBy: z.string(),
    adjustmentDate: z.string(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const validCodes = d.adjustmentType === "positive" ? POSITIVE_REASON_CODES : NEGATIVE_REASON_CODES;
    if (!validCodes.includes(d.reasonCode)) { res.status(400).json({ error: `Invalid reason code '${d.reasonCode}' for ${d.adjustmentType} adjustment` }); return; }
    const adjBranchId = requireUserBranchId(req, res, d.branchId);
    if (adjBranchId === null) return;

    const batchConds: any[] = [eq(invStockBalanceTable.itemId, d.itemId)];
    if (d.batchNo) batchConds.push(eq(invStockBalanceTable.batchNo, d.batchNo));
    else batchConds.push(sql`${invStockBalanceTable.batchNo} IS NULL`);
    batchConds.push(eq(invStockBalanceTable.branchId, adjBranchId));

    const [existing] = await db.select().from(invStockBalanceTable).where(and(...batchConds)).limit(1);
    const openingQty = existing?.currentQty ?? 0;
    const effectiveQty = d.adjustmentType === "positive" ? d.adjustmentQty : -d.adjustmentQty;
    const closingQty = openingQty + effectiveQty;

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invStockAdjustmentsTable);
    const adjustmentNumber = `ADJ-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;

    const [row] = await db.insert(invStockAdjustmentsTable).values({
      adjustmentNumber,
      itemId: d.itemId,
      branchId: adjBranchId,
      batchNo: d.batchNo || null,
      adjustmentType: d.adjustmentType,
      adjustmentQty: d.adjustmentQty,
      openingQty,
      closingQty,
      reasonCode: d.reasonCode,
      reasonDetail: d.reasonDetail || null,
      adjustedBy: d.adjustedBy,
      authorizedBy: d.authorizedBy,
      adjustmentDate: d.adjustmentDate,
      status: "pending",
    }).returning();

    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/adjustments/:id/approve", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ approvedBy: z.string() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [adj] = await db.select().from(invStockAdjustmentsTable).where(eq(invStockAdjustmentsTable.id, id));
    if (!adj) { res.status(404).json({ error: "Adjustment not found" }); return; }
    if (adj.status !== "pending") { res.status(400).json({ error: `Cannot approve adjustment in '${adj.status}' status` }); return; }
    if (adj.branchId == null) { res.status(409).json({ error: "Adjustment has no branch assigned; cannot approve" }); return; }
    if (!assertBranchAllowed(req, res, adj.branchId)) return;

    const batchConds: any[] = [eq(invStockBalanceTable.itemId, adj.itemId)];
    if (adj.batchNo) batchConds.push(eq(invStockBalanceTable.batchNo, adj.batchNo));
    else batchConds.push(sql`${invStockBalanceTable.batchNo} IS NULL`);
    if (adj.branchId) batchConds.push(eq(invStockBalanceTable.branchId, adj.branchId));
    else batchConds.push(sql`${invStockBalanceTable.branchId} IS NULL`);

    const [existing] = await db.select().from(invStockBalanceTable).where(and(...batchConds)).limit(1);
    const openingQty = existing?.currentQty ?? 0;
    const effectiveQty = adj.adjustmentType === "positive" ? adj.adjustmentQty : -adj.adjustmentQty;
    const newQty = openingQty + effectiveQty;
    if (newQty < 0) { res.status(400).json({ error: `Current stock (${openingQty}) insufficient for reduction of ${adj.adjustmentQty}` }); return; }

    if (existing) {
      await db.update(invStockBalanceTable).set({ currentQty: newQty, lastUpdated: new Date() })
        .where(eq(invStockBalanceTable.id, existing.id));
    } else if (effectiveQty > 0) {
      await db.insert(invStockBalanceTable).values({
        itemId: adj.itemId, branchId: adj.branchId,
        batchNo: adj.batchNo || null, currentQty: effectiveQty,
      });
    }

    const afterBalance = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` })
      .from(invStockBalanceTable).where(eq(invStockBalanceTable.itemId, adj.itemId));

    const reasonLabel = adj.reasonCode.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    await db.insert(invStockLedgerTable).values({
      itemId: adj.itemId, branchId: adj.branchId,
      batchNo: adj.batchNo || null,
      transactionType: "adjustment", transactionRefId: adj.id,
      transactionDate: adj.adjustmentDate,
      openingQty, quantityIn: effectiveQty > 0 ? effectiveQty : 0,
      quantityOut: effectiveQty < 0 ? Math.abs(effectiveQty) : 0,
      closingQty: newQty,
      balanceQty: afterBalance[0]?.total ?? newQty,
      remarks: `${adj.adjustmentType === "positive" ? "+" : "-"}${adj.adjustmentQty} | ${reasonLabel}${adj.reasonDetail ? ": " + adj.reasonDetail : ""} | Auth: ${adj.authorizedBy}`,
      createdBy: body.data.approvedBy,
    });

    const [updated] = await db.update(invStockAdjustmentsTable).set({
      status: "approved", approvedBy: body.data.approvedBy, approvedAt: new Date(),
      openingQty, closingQty: newQty,
    }).where(eq(invStockAdjustmentsTable.id, id)).returning();

    res.json(updated);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/adjustments/:id/reject", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ rejectedBy: z.string(), reason: z.string() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [adj] = await db.select().from(invStockAdjustmentsTable).where(eq(invStockAdjustmentsTable.id, id));
    if (!adj) { res.status(404).json({ error: "Adjustment not found" }); return; }
    if (adj.status !== "pending") { res.status(400).json({ error: `Cannot reject adjustment in '${adj.status}' status` }); return; }
    if (!assertBranchAllowed(req, res, adj.branchId, { allowNull: true })) return;

    const [updated] = await db.update(invStockAdjustmentsTable).set({
      status: "rejected", approvedBy: body.data.rejectedBy, approvedAt: new Date(), rejectionReason: body.data.reason,
    }).where(eq(invStockAdjustmentsTable.id, id)).returning();
    res.json(updated);
  } catch (err) { dbError(res, err); }
});

// ─── Stock Transfers (Inter-Branch) ───
router.get("/inventory/transfers", requireAuth, attachBranchScope(), async (req, res) => {
  const { status } = req.query;
  try {
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [];
    if (status && status !== "all") conds.push(eq(invStockTransfersTable.status, status as string));
    if (parsed.branchId) {
      // For bi-branch transfers, branchId filter matches either side.
      conds.push(sql`(${invStockTransfersTable.fromBranchId} = ${parsed.branchId} OR ${invStockTransfersTable.toBranchId} = ${parsed.branchId})`);
    }
    // Transfers are bi-branch (from/to). A branch-scoped user can see a transfer
    // if EITHER side is in their scope. Org/super_admin (scope === null) skip.
    if (scope !== null) {
      const fromCond = branchScopeWhere(invStockTransfersTable.fromBranchId, scope);
      const toCond = branchScopeWhere(invStockTransfersTable.toBranchId, scope);
      if (fromCond && toCond) {
        conds.push(sql`(${fromCond} OR ${toCond})`);
      } else if (fromCond) {
        conds.push(fromCond);
      } else if (toCond) {
        conds.push(toCond);
      }
    }

    const fromBranch = aliasedTable(authBranchesTable, "from_branch");
    const toBranch = aliasedTable(authBranchesTable, "to_branch");

    const rows = await db.select({
      transfer: invStockTransfersTable,
      fromBranchName: fromBranch.name,
      toBranchName: toBranch.name,
    }).from(invStockTransfersTable)
      .leftJoin(fromBranch, eq(invStockTransfersTable.fromBranchId, fromBranch.id))
      .leftJoin(toBranch, eq(invStockTransfersTable.toBranchId, toBranch.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invStockTransfersTable.createdAt));

    res.json(rows.map(r => ({
      ...r.transfer,
      fromBranchName: r.fromBranchName || r.transfer.fromDepartment,
      toBranchName: r.toBranchName || r.transfer.toDepartment,
    })));
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/transfers", async (req, res) => {
  const body = z.object({
    fromBranchId: z.number(),
    toBranchId: z.number(),
    transferType: z.enum(["push", "request"]),
    transferDate: z.string(),
    requestedBy: z.string(),
    remarks: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      itemName: z.string(),
      qty: z.number().min(1),
      batchNo: z.string().optional(),
      expiryDate: z.string().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    if (d.fromBranchId === d.toBranchId) { res.status(400).json({ error: "Source and destination branch cannot be the same" }); return; }

    // Branch-scope check: caller must own the source branch (transferring stock
    // OUT of branch B from branch A would be a cross-branch write). The
    // destination branch is also validated so a branch user can't redirect
    // stock into another branch they don't own. Org/super_admin bypass both.
    if (!assertBranchAllowed(req, res, d.fromBranchId)) return;
    if (!assertBranchAllowed(req, res, d.toBranchId)) return;

    const [fromBranch] = await db.select().from(authBranchesTable).where(eq(authBranchesTable.id, d.fromBranchId));
    const [toBranch] = await db.select().from(authBranchesTable).where(eq(authBranchesTable.id, d.toBranchId));
    if (!fromBranch || !toBranch) { res.status(400).json({ error: "Invalid branch" }); return; }

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invStockTransfersTable);
    const transferNumber = `TRF-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;

    const [row] = await db.insert(invStockTransfersTable).values({
      transferNumber,
      fromBranchId: d.fromBranchId,
      toBranchId: d.toBranchId,
      fromDepartment: fromBranch.name,
      toDepartment: toBranch.name,
      transferDate: d.transferDate,
      transferType: d.transferType,
      status: d.transferType === "push" ? "approved" : "requested",
      items: d.items,
      requestedBy: d.requestedBy,
      remarks: d.remarks || null,
    }).returning();

    res.status(201).json({ ...row, fromBranchName: fromBranch.name, toBranchName: toBranch.name });
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/transfers/:id/approve", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ approvedBy: z.string() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [transfer] = await db.select().from(invStockTransfersTable).where(eq(invStockTransfersTable.id, id));
    if (!transfer) { res.status(404).json({ error: "Transfer not found" }); return; }
    if (transfer.status !== "requested") { res.status(400).json({ error: `Cannot approve transfer in '${transfer.status}' status` }); return; }
    // Approver must own at least one of the two branches involved in the transfer.
    {
      const scope = resolveRequestBranchScope(req);
      const isAdmin = req.user?.role === "super_admin" || req.user?.role === "org_admin" || scope === null;
      if (!isAdmin && !isBranchAllowed(scope, transfer.fromBranchId) && !isBranchAllowed(scope, transfer.toBranchId)) {
        res.status(403).json({ error: "Access to this transfer is not permitted" }); return;
      }
    }

    const [updated] = await db.update(invStockTransfersTable).set({
      status: "approved", approvedBy: body.data.approvedBy, approvedAt: new Date(),
    }).where(eq(invStockTransfersTable.id, id)).returning();
    res.json(updated);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/transfers/:id/reject", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ rejectedBy: z.string(), reason: z.string() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [transfer] = await db.select().from(invStockTransfersTable).where(eq(invStockTransfersTable.id, id));
    if (!transfer) { res.status(404).json({ error: "Transfer not found" }); return; }
    if (transfer.status !== "requested") { res.status(400).json({ error: `Cannot reject transfer in '${transfer.status}' status` }); return; }
    {
      const scope = resolveRequestBranchScope(req);
      const isAdmin = req.user?.role === "super_admin" || req.user?.role === "org_admin" || scope === null;
      if (!isAdmin && !isBranchAllowed(scope, transfer.fromBranchId) && !isBranchAllowed(scope, transfer.toBranchId)) {
        res.status(403).json({ error: "Access to this transfer is not permitted" }); return;
      }
    }

    const [updated] = await db.update(invStockTransfersTable).set({
      status: "rejected", approvedBy: body.data.rejectedBy, approvedAt: new Date(), rejectionReason: body.data.reason,
    }).where(eq(invStockTransfersTable.id, id)).returning();
    res.json(updated);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/transfers/:id/dispatch", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ dispatchedBy: z.string() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [transfer] = await db.select().from(invStockTransfersTable).where(eq(invStockTransfersTable.id, id));
    if (!transfer) { res.status(404).json({ error: "Transfer not found" }); return; }
    if (transfer.status !== "approved") { res.status(400).json({ error: `Cannot dispatch transfer in '${transfer.status}' status` }); return; }
    if (transfer.fromBranchId == null) { res.status(409).json({ error: "Transfer has no source branch; cannot dispatch" }); return; }
    if (!assertBranchAllowed(req, res, transfer.fromBranchId)) return;

    const items = (transfer.items as any[]) || [];
    for (const it of items) {
      const balResult = await db.execute(sql`
        SELECT * FROM inv_stock_balance
        WHERE item_id = ${it.itemId}
          AND (branch_id = ${transfer.fromBranchId} OR branch_id IS NULL)
          AND current_qty > 0
        ORDER BY
          CASE WHEN expiry_date IS NOT NULL THEN 0 ELSE 1 END,
          COALESCE(expiry_date, '9999-12-31') ASC,
          last_updated ASC
      `);
      const batches = (balResult as any).rows || [];
      const totalAvail = batches.reduce((s: number, b: any) => s + b.current_qty, 0);
      if (totalAvail < it.qty) {
        res.status(400).json({ error: `Insufficient stock for ${it.itemName} at source branch (available: ${totalAvail}, needed: ${it.qty})` });
        return;
      }

      let remaining = it.qty;
      for (const batch of batches) {
        if (remaining <= 0) break;
        const deduct = Math.min(remaining, batch.current_qty);
        remaining -= deduct;

        await db.update(invStockBalanceTable).set({
          currentQty: sql`current_qty - ${deduct}`,
          lastUpdated: new Date(),
        }).where(eq(invStockBalanceTable.id, batch.id));

        const afterBal = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` })
          .from(invStockBalanceTable).where(and(eq(invStockBalanceTable.itemId, it.itemId),
            transfer.fromBranchId ? eq(invStockBalanceTable.branchId, transfer.fromBranchId) : sql`${invStockBalanceTable.branchId} IS NULL`));

        await db.insert(invStockLedgerTable).values({
          itemId: it.itemId, branchId: transfer.fromBranchId,
          batchNo: batch.batch_no || null, expiryDate: batch.expiry_date || null,
          transactionType: "transfer", transactionRefId: transfer.id,
          transactionDate: transfer.transferDate,
          openingQty: batch.current_qty, quantityIn: 0, quantityOut: deduct,
          closingQty: batch.current_qty - deduct,
          balanceQty: afterBal[0]?.total ?? 0,
          unitCost: batch.unit_cost || "0",
          totalValue: (deduct * parseFloat(batch.unit_cost || "0")).toFixed(2),
          remarks: `Transfer OUT ${transfer.transferNumber} to ${transfer.toDepartment}`,
          createdBy: body.data.dispatchedBy,
        });
      }
    }

    const [updated] = await db.update(invStockTransfersTable).set({
      status: "dispatched", dispatchedBy: body.data.dispatchedBy, dispatchedAt: new Date(),
    }).where(eq(invStockTransfersTable.id, id)).returning();
    res.json(updated);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/transfers/:id/receive", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ receivedBy: z.string() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [transfer] = await db.select().from(invStockTransfersTable).where(eq(invStockTransfersTable.id, id));
    if (!transfer) { res.status(404).json({ error: "Transfer not found" }); return; }
    if (transfer.status !== "dispatched") { res.status(400).json({ error: `Cannot receive transfer in '${transfer.status}' status` }); return; }
    if (transfer.toBranchId == null) { res.status(409).json({ error: "Transfer has no destination branch; cannot receive" }); return; }
    if (!assertBranchAllowed(req, res, transfer.toBranchId)) return;

    const items = (transfer.items as any[]) || [];
    for (const it of items) {
      const batchConds: any[] = [eq(invStockBalanceTable.itemId, it.itemId)];
      if (it.batchNo) batchConds.push(eq(invStockBalanceTable.batchNo, it.batchNo));
      else batchConds.push(sql`${invStockBalanceTable.batchNo} IS NULL`);
      if (transfer.toBranchId) batchConds.push(eq(invStockBalanceTable.branchId, transfer.toBranchId));
      else batchConds.push(sql`${invStockBalanceTable.branchId} IS NULL`);

      const existing = await db.select().from(invStockBalanceTable).where(and(...batchConds));
      const openingQty = existing.length > 0 ? existing[0].currentQty : 0;

      if (existing.length > 0) {
        await db.update(invStockBalanceTable).set({
          currentQty: sql`${invStockBalanceTable.currentQty} + ${it.qty}`,
          lastUpdated: new Date(),
        }).where(eq(invStockBalanceTable.id, existing[0].id));
      } else {
        await db.insert(invStockBalanceTable).values({
          itemId: it.itemId, branchId: transfer.toBranchId,
          batchNo: it.batchNo || null, expiryDate: it.expiryDate || null,
          currentQty: it.qty, unitCost: "0",
        });
      }

      const afterBal = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` })
        .from(invStockBalanceTable).where(and(eq(invStockBalanceTable.itemId, it.itemId),
          transfer.toBranchId ? eq(invStockBalanceTable.branchId, transfer.toBranchId) : sql`${invStockBalanceTable.branchId} IS NULL`));

      await db.insert(invStockLedgerTable).values({
        itemId: it.itemId, branchId: transfer.toBranchId,
        batchNo: it.batchNo || null, expiryDate: it.expiryDate || null,
        transactionType: "transfer", transactionRefId: transfer.id,
        transactionDate: transfer.transferDate,
        openingQty, quantityIn: it.qty, quantityOut: 0,
        closingQty: openingQty + it.qty,
        balanceQty: afterBal[0]?.total ?? it.qty,
        remarks: `Transfer IN ${transfer.transferNumber} from ${transfer.fromDepartment}`,
        createdBy: body.data.receivedBy,
      });
    }

    const [updated] = await db.update(invStockTransfersTable).set({
      status: "received", receivedBy: body.data.receivedBy, receivedAt: new Date(),
    }).where(eq(invStockTransfersTable.id, id)).returning();
    res.json(updated);
  } catch (err) { dbError(res, err); }
});

// ─── Disposal ───
router.get("/inventory/disposals", requireAuth, attachBranchScope(), async (req, res) => {
  const { status, disposalType } = req.query;
  try {
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [];
    if (parsed.branchId) conds.push(eq(invDisposalNotesTable.branchId, parsed.branchId));
    if (status && status !== "all") conds.push(eq(invDisposalNotesTable.status, status as string));
    if (disposalType && disposalType !== "all") conds.push(eq(invDisposalNotesTable.disposalType, disposalType as string));
    const dispScopeCond = branchScopeWhere(invDisposalNotesTable.branchId, scope);
    if (dispScopeCond) conds.push(dispScopeCond);
    const rows = await db.select({
      disposal: invDisposalNotesTable,
      branchName: authBranchesTable.name,
    }).from(invDisposalNotesTable)
      .leftJoin(authBranchesTable, eq(invDisposalNotesTable.branchId, authBranchesTable.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invDisposalNotesTable.createdAt));
    res.json(rows.map(r => ({ ...r.disposal, branchName: r.branchName })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/disposals/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      disposal: invDisposalNotesTable,
      branchName: authBranchesTable.name,
    }).from(invDisposalNotesTable)
      .leftJoin(authBranchesTable, eq(invDisposalNotesTable.branchId, authBranchesTable.id))
      .where(eq(invDisposalNotesTable.id, id));
    if (!rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ ...rows[0].disposal, branchName: rows[0].branchName });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/disposals", async (req, res) => {
  const body = z.object({
    disposalDate: z.string(),
    disposalType: z.enum(["expired", "damaged", "recalled", "condemned"]),
    branchId: z.number().optional(),
    bmwCategory: z.string().optional(),
    disposedBy: z.string().min(1),
    remarks: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(), itemName: z.string(), qty: z.number().min(1),
      batchNo: z.string().optional(), expiryDate: z.string().optional(),
      unitCost: z.string().optional(), reason: z.string(), bmwCategory: z.string().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  // Branch-scoped users always pinned to their JWT branch; admins may pass body.branchId.
  const branchId = requireUserBranchId(req, res, body.data.branchId);
  if (branchId === null) return;
  body.data.branchId = branchId;
  try {
    const year = new Date().getFullYear();
    const countResult = await db.execute(sql`
      SELECT count(*)::int as c FROM inv_disposal_notes WHERE disposal_number LIKE ${"DSP-" + year + "-%"}
    `);
    const seq = ((countResult as any).rows?.[0]?.c || 0) + 1;
    const disposalNumber = `DSP-${year}-${String(seq).padStart(4, "0")}`;

    const writeOffValue = body.data.items.reduce((s, it) => s + it.qty * parseFloat(it.unitCost || "0"), 0);

    const [row] = await db.insert(invDisposalNotesTable).values({
      ...body.data,
      disposalNumber,
      writeOffValue: writeOffValue.toFixed(2),
    }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/disposals/:id/approve", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ approvedBy: z.string().min(1) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [existing] = await db.select().from(invDisposalNotesTable).where(eq(invDisposalNotesTable.id, id));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status !== "pending") { res.status(400).json({ error: "Only pending disposals can be approved" }); return; }
    if (!assertBranchAllowed(req, res, existing.branchId, { allowNull: true })) return;

    const certYear = new Date().getFullYear();
    const certCount = await db.execute(sql`
      SELECT count(*)::int as c FROM inv_disposal_notes WHERE certificate_number IS NOT NULL AND certificate_number LIKE ${"CERT-" + certYear + "-%"}
    `);
    const certSeq = ((certCount as any).rows?.[0]?.c || 0) + 1;
    const certificateNumber = `CERT-${certYear}-${String(certSeq).padStart(4, "0")}`;

    const items = (existing.items || []) as any[];
    const txDate = existing.disposalDate;

    const balanceRows: { bal: any; item: any }[] = [];
    for (const item of items) {
      const balanceConds: any[] = [eq(invStockBalanceTable.itemId, item.itemId)];
      if (existing.branchId) {
        balanceConds.push(eq(invStockBalanceTable.branchId, existing.branchId));
      } else {
        balanceConds.push(sql`${invStockBalanceTable.branchId} IS NULL`);
      }
      if (item.batchNo) {
        balanceConds.push(eq(invStockBalanceTable.batchNo, item.batchNo));
      } else {
        balanceConds.push(sql`${invStockBalanceTable.batchNo} IS NULL`);
      }
      const [bal] = await db.select().from(invStockBalanceTable).where(and(...balanceConds)).limit(1);
      if (!bal || bal.currentQty < item.qty) {
        res.status(400).json({ error: `Insufficient stock for ${item.itemName}${item.batchNo ? ` (Batch: ${item.batchNo})` : ""}: available ${bal?.currentQty ?? 0}, requested ${item.qty}` });
        return;
      }
      balanceRows.push({ bal, item });
    }

    await db.transaction(async (tx) => {
      await tx.update(invDisposalNotesTable).set({
        status: "approved",
        approvedBy: body.data.approvedBy,
        approvedAt: new Date(),
        certificateNumber,
      }).where(eq(invDisposalNotesTable.id, id));

      for (const { bal, item } of balanceRows) {
        const newQty = bal.currentQty - item.qty;
        await tx.update(invStockBalanceTable).set({ currentQty: newQty }).where(eq(invStockBalanceTable.id, bal.id));

        await tx.insert(invStockLedgerTable).values({
          itemId: item.itemId,
          branchId: existing.branchId,
          batchNo: item.batchNo || null,
          transactionType: "disposal",
          transactionRefId: id,
          transactionDate: txDate,
          openingQty: bal.currentQty,
          quantityIn: 0,
          quantityOut: item.qty,
          closingQty: newQty,
          balanceQty: newQty,
          unitCost: item.unitCost || bal.unitCost || "0",
          totalValue: (item.qty * parseFloat(item.unitCost || bal.unitCost || "0")).toFixed(2),
          remarks: `Disposal: ${existing.disposalType} - ${item.reason}`,
        });
      }
    });

    const rows = await db.select({
      disposal: invDisposalNotesTable,
      branchName: authBranchesTable.name,
    }).from(invDisposalNotesTable)
      .leftJoin(authBranchesTable, eq(invDisposalNotesTable.branchId, authBranchesTable.id))
      .where(eq(invDisposalNotesTable.id, id));
    res.json({ ...rows[0].disposal, branchName: rows[0].branchName });
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/disposals/:id/reject", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ rejectedBy: z.string().min(1), rejectionReason: z.string().optional() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [existing] = await db.select().from(invDisposalNotesTable).where(eq(invDisposalNotesTable.id, id));
    if (!existing) { res.status(404).json({ error: "Not found" }); return; }
    if (existing.status !== "pending") { res.status(400).json({ error: "Only pending disposals can be rejected" }); return; }
    if (!assertBranchAllowed(req, res, existing.branchId, { allowNull: true })) return;
    const [row] = await db.update(invDisposalNotesTable).set({
      status: "rejected",
      rejectedBy: body.data.rejectedBy,
      rejectionReason: body.data.rejectionReason || null,
    }).where(eq(invDisposalNotesTable.id, id)).returning();
    res.json(row);
  } catch (err) { dbError(res, err); }
});

const escHtml = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

router.get("/inventory/disposals/:id/certificate", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      disposal: invDisposalNotesTable,
      branchName: authBranchesTable.name,
    }).from(invDisposalNotesTable)
      .leftJoin(authBranchesTable, eq(invDisposalNotesTable.branchId, authBranchesTable.id))
      .where(eq(invDisposalNotesTable.id, id));
    if (!rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    const d = { ...rows[0].disposal, branchName: rows[0].branchName };
    if (d.status !== "approved") { res.status(400).json({ error: "Certificate only available for approved disposals" }); return; }

    const items = (d.items || []) as any[];
    const BMW_LABELS: Record<string, string> = {
      yellow: "Category: Yellow (Incineration)",
      red: "Category: Red (Autoclaving/Microwaving)",
      white: "Category: White (Translucent, Sharps)",
      blue: "Category: Blue (Cardboard, Recyclable)",
      cytotoxic: "Cytotoxic Waste (Schedule I)",
      chemical: "Chemical Waste",
      general: "General / Non-hazardous",
    };

    const itemRows = items.map((it: any, idx: number) => `
      <tr>
        <td style="border:1px solid #ccc;padding:6px;text-align:center">${idx + 1}</td>
        <td style="border:1px solid #ccc;padding:6px">${escHtml(it.itemName)}</td>
        <td style="border:1px solid #ccc;padding:6px;text-align:center">${escHtml(it.batchNo || "-")}</td>
        <td style="border:1px solid #ccc;padding:6px;text-align:center">${escHtml(it.expiryDate || "-")}</td>
        <td style="border:1px solid #ccc;padding:6px;text-align:center">${it.qty}</td>
        <td style="border:1px solid #ccc;padding:6px;text-align:right">Rs ${(it.qty * parseFloat(it.unitCost || "0")).toFixed(2)}</td>
        <td style="border:1px solid #ccc;padding:6px">${escHtml(it.reason)}</td>
        <td style="border:1px solid #ccc;padding:6px;font-size:10px">${escHtml(BMW_LABELS[it.bmwCategory || ""] || it.bmwCategory || "-")}</td>
      </tr>`).join("");

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Disposal Certificate ${d.certificateNumber}</title>
<style>
  @media print { body { margin: 0; } .no-print { display: none; } }
  body { font-family: 'Segoe UI', Arial, sans-serif; max-width: 800px; margin: 20px auto; padding: 20px; color: #1a1a1a; }
  h1 { text-align: center; font-size: 18px; margin-bottom: 4px; }
  .sub { text-align: center; font-size: 12px; color: #666; margin-bottom: 20px; }
  .header-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 20px; font-size: 12px; }
  .header-grid div { padding: 4px 0; }
  .label { color: #666; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 16px; }
  th { background: #f5f5f5; border: 1px solid #ccc; padding: 6px; text-align: left; font-size: 10px; text-transform: uppercase; }
  .footer { margin-top: 40px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 20px; font-size: 11px; text-align: center; }
  .sig-line { border-top: 1px solid #999; margin-top: 40px; padding-top: 4px; }
  .legal { font-size: 9px; color: #888; margin-top: 30px; border-top: 1px solid #eee; padding-top: 8px; }
  .stamp { border: 2px solid #c00; color: #c00; display: inline-block; padding: 4px 12px; font-weight: bold; font-size: 14px; transform: rotate(-5deg); margin-top: 10px; }
</style></head><body>
  <button class="no-print" onclick="window.print()" style="padding:8px 16px;cursor:pointer;margin-bottom:16px">Print Certificate</button>
  <h1>DISPOSAL CERTIFICATE</h1>
  <p class="sub">Biomedical Waste Management Rules, 2016 Compliance Document</p>
  <div style="text-align:center;margin-bottom:16px"><span class="stamp">APPROVED</span></div>
  <div class="header-grid">
    <div><span class="label">Certificate No:</span> <strong>${d.certificateNumber}</strong></div>
    <div><span class="label">Disposal No:</span> <strong>${d.disposalNumber}</strong></div>
    <div><span class="label">Date:</span> ${d.disposalDate}</div>
    <div><span class="label">Branch:</span> ${escHtml(d.branchName || "Main")}</div>
    <div><span class="label">Disposal Type:</span> <strong style="text-transform:uppercase">${escHtml(d.disposalType)}</strong></div>
    <div><span class="label">BMW Category:</span> ${escHtml(BMW_LABELS[d.bmwCategory || ""] || d.bmwCategory || "N/A")}</div>
    <div><span class="label">Disposed By:</span> ${escHtml(d.disposedBy || "")}</div>
    <div><span class="label">Approved By:</span> ${escHtml(d.approvedBy || "")}</div>
    <div><span class="label">Approval Date:</span> ${d.approvedAt ? new Date(d.approvedAt).toLocaleDateString() : "-"}</div>
    <div><span class="label">Total Write-off:</span> <strong>Rs ${parseFloat(d.writeOffValue || "0").toLocaleString("en-IN", { minimumFractionDigits: 2 })}</strong></div>
  </div>
  ${d.remarks ? `<div style="font-size:11px;margin-bottom:12px;padding:8px;background:#fafafa;border-radius:4px"><span class="label">Remarks:</span> ${escHtml(d.remarks)}</div>` : ""}
  <table>
    <thead><tr><th>#</th><th>Item</th><th>Batch</th><th>Expiry</th><th>Qty</th><th>Value</th><th>Reason</th><th>BMW Cat.</th></tr></thead>
    <tbody>${itemRows}</tbody>
    <tfoot><tr><td colspan="5" style="border:1px solid #ccc;padding:6px;text-align:right;font-weight:bold">Total Write-off Value</td>
      <td style="border:1px solid #ccc;padding:6px;text-align:right;font-weight:bold">Rs ${parseFloat(d.writeOffValue || "0").toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
      <td colspan="2" style="border:1px solid #ccc;padding:6px"></td></tr></tfoot>
  </table>
  <div class="footer">
    <div><div class="sig-line">Disposed By</div><div>${escHtml(d.disposedBy || "")}</div></div>
    <div><div class="sig-line">Approved By (Branch Manager)</div><div>${escHtml(d.approvedBy || "")}</div></div>
    <div><div class="sig-line">Authorized Signatory</div><div>&nbsp;</div></div>
  </div>
  <div class="legal">
    This certificate is issued in compliance with the Bio-Medical Waste Management Rules, 2016 (as amended) notified by the Ministry of Environment, Forest and Climate Change, Government of India. 
    All disposed items have been handled as per the prescribed categories and treatment methods. This document serves as a financial write-off record for audit purposes.
    Generated on: ${new Date().toLocaleString("en-IN")}
  </div>
</body></html>`;

    res.setHeader("Content-Type", "text/html");
    res.send(html);
  } catch (err) { dbError(res, err); }
});

// ─── Department Returns (return unused items from ward/dept back to store) ───
router.get("/inventory/returns", requireAuth, attachBranchScope(), async (req, res) => {
  try {
    const { departmentId, status } = req.query;
    const scope = resolveRequestBranchScope(req);
    const parsed = parseBranchIdQuery(req, res, scope);
    if (!parsed.ok) return;
    const conds: any[] = [];
    if (parsed.branchId) conds.push(eq(invDepartmentReturnsTable.branchId, parsed.branchId));
    if (departmentId) conds.push(eq(invDepartmentReturnsTable.departmentId, parseInt(departmentId as string)));
    if (status && status !== "all") conds.push(eq(invDepartmentReturnsTable.status, status as string));
    const retScopeCond = branchScopeWhere(invDepartmentReturnsTable.branchId, scope);
    if (retScopeCond) conds.push(retScopeCond);
    const rows = await db.select({
      ret: invDepartmentReturnsTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
      issueNumber: invIssueNotesTable.issueNumber,
    }).from(invDepartmentReturnsTable)
      .leftJoin(departmentsTable, eq(invDepartmentReturnsTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invDepartmentReturnsTable.branchId, authBranchesTable.id))
      .leftJoin(invIssueNotesTable, eq(invDepartmentReturnsTable.issueNoteId, invIssueNotesTable.id))
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(invDepartmentReturnsTable.createdAt));
    res.json(rows.map(r => ({ ...r.ret, departmentName: r.departmentName, branchName: r.branchName, issueNumber: r.issueNumber })));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/returns/:id", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.select({
      ret: invDepartmentReturnsTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
      issueNumber: invIssueNotesTable.issueNumber,
    }).from(invDepartmentReturnsTable)
      .leftJoin(departmentsTable, eq(invDepartmentReturnsTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invDepartmentReturnsTable.branchId, authBranchesTable.id))
      .leftJoin(invIssueNotesTable, eq(invDepartmentReturnsTable.issueNoteId, invIssueNotesTable.id))
      .where(eq(invDepartmentReturnsTable.id, id));
    if (rows.length === 0) { res.status(404).json({ error: "Return not found" }); return; }
    const r = rows[0];
    res.json({ ...r.ret, departmentName: r.departmentName, branchName: r.branchName, issueNumber: r.issueNumber });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/issues/:id/returnable", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [issue] = await db.select().from(invIssueNotesTable).where(eq(invIssueNotesTable.id, id));
    if (!issue) { res.status(404).json({ error: "Issue not found" }); return; }
    const issuedItems = (issue.items || []) as any[];

    const existingReturns = await db.select().from(invDepartmentReturnsTable)
      .where(and(eq(invDepartmentReturnsTable.issueNoteId, id), sql`${invDepartmentReturnsTable.status} != 'rejected'`));

    const returnedMap: Record<string, number> = {};
    for (const ret of existingReturns) {
      for (const it of (ret.items || []) as any[]) {
        const key = `${it.itemId}-${it.batchNo || ""}`;
        returnedMap[key] = (returnedMap[key] || 0) + (it.returnQty || 0);
      }
    }

    const returnable = issuedItems.map((it: any) => {
      const key = `${it.itemId}-${it.batchNo || ""}`;
      const alreadyReturned = returnedMap[key] || 0;
      const maxReturn = Math.max(0, (it.qty || 0) - alreadyReturned);
      return { ...it, issuedQty: it.qty, alreadyReturned, maxReturn };
    }).filter((it: any) => it.maxReturn > 0);

    res.json({ issue, returnable });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/returns", async (req, res) => {
  const body = z.object({
    branchId: z.number().optional(),
    departmentId: z.number(),
    issueNoteId: z.number().optional(),
    returnDate: z.string(),
    returnedBy: z.string(),
    receivedBy: z.string().optional(),
    remarks: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      itemName: z.string().optional(),
      issuedQty: z.number().default(0),
      returnQty: z.number().min(1),
      batchNo: z.string().optional(),
      expiryDate: z.string().optional(),
      unitCost: z.string().optional(),
      condition: z.enum(["good", "damaged", "expired"]).default("good"),
    })),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { items, ...returnData } = body.data;
    const returnBranchId = requireUserBranchId(req, res, returnData.branchId);
    if (returnBranchId === null) return;
    returnData.branchId = returnBranchId;

    const itemIds = items.map(it => it.itemId);
    const itemRows = await db.select({ id: invItemsTable.id, name: invItemsTable.name }).from(invItemsTable).where(sql`${invItemsTable.id} IN ${itemIds}`);
    const itemNameMap = Object.fromEntries(itemRows.map(r => [r.id, r.name]));
    const resolvedItems = items.map(it => ({ ...it, itemName: it.itemName || itemNameMap[it.itemId] || `Item #${it.itemId}` }));

    if (body.data.issueNoteId) {
      const [issue] = await db.select().from(invIssueNotesTable).where(eq(invIssueNotesTable.id, body.data.issueNoteId));
      if (!issue) { res.status(400).json({ error: "Referenced issue note not found" }); return; }
      const issuedItems = (issue.items || []) as any[];
      const existingReturns = await db.select().from(invDepartmentReturnsTable)
        .where(and(eq(invDepartmentReturnsTable.issueNoteId, body.data.issueNoteId), sql`${invDepartmentReturnsTable.status} != 'rejected'`));
      const returnedMap: Record<string, number> = {};
      for (const ret of existingReturns) {
        for (const it of (ret.items || []) as any[]) {
          const key = `${it.itemId}-${it.batchNo || ""}`;
          returnedMap[key] = (returnedMap[key] || 0) + (it.returnQty || 0);
        }
      }
      for (const it of resolvedItems) {
        const key = `${it.itemId}-${it.batchNo || ""}`;
        const issuedItem = issuedItems.find((ii: any) => ii.itemId === it.itemId && (ii.batchNo || "") === (it.batchNo || ""));
        const maxQty = issuedItem ? (issuedItem.qty - (returnedMap[key] || 0)) : 0;
        if (it.returnQty > maxQty) {
          res.status(400).json({ error: `Cannot return ${it.returnQty} of ${it.itemName} (max returnable: ${maxQty})` }); return;
        }
      }
    }

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invDepartmentReturnsTable);
    const returnNumber = `RET-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;

    const [ret] = await db.insert(invDepartmentReturnsTable).values({
      returnNumber,
      branchId: returnData.branchId,
      departmentId: returnData.departmentId,
      issueNoteId: body.data.issueNoteId || null,
      returnDate: returnData.returnDate,
      returnedBy: returnData.returnedBy,
      receivedBy: returnData.receivedBy || null,
      status: "pending",
      items: resolvedItems,
      remarks: returnData.remarks || null,
    }).returning();

    res.json(ret);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/returns/:id/approve", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ approvedBy: z.string(), receivedBy: z.string().optional() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [ret] = await db.select().from(invDepartmentReturnsTable).where(eq(invDepartmentReturnsTable.id, id));
    if (!ret) { res.status(404).json({ error: "Return not found" }); return; }
    if (ret.status !== "pending") { res.status(400).json({ error: `Cannot approve return in '${ret.status}' status` }); return; }
    if (ret.branchId == null) { res.status(409).json({ error: "Return has no branch assigned; cannot approve" }); return; }
    if (!assertBranchAllowed(req, res, ret.branchId)) return;

    const items = (ret.items || []) as any[];
    const branchId = ret.branchId;

    await db.transaction(async (tx) => {
      for (const it of items) {
        if (it.condition === "good") {
          const balanceConds = [
            eq(invStockBalanceTable.itemId, it.itemId),
            it.batchNo ? sql`${invStockBalanceTable.batchNo} = ${it.batchNo}` : sql`${invStockBalanceTable.batchNo} IS NULL`,
            branchId ? eq(invStockBalanceTable.branchId, branchId) : sql`${invStockBalanceTable.branchId} IS NULL`,
          ];
          const existing = await tx.select().from(invStockBalanceTable).where(and(...balanceConds));

          if (existing.length > 0) {
            await tx.update(invStockBalanceTable).set({
              currentQty: sql`current_qty + ${it.returnQty}`,
              lastUpdated: new Date(),
            }).where(eq(invStockBalanceTable.id, existing[0].id));
          } else {
            await tx.insert(invStockBalanceTable).values({
              itemId: it.itemId,
              branchId: branchId,
              batchNo: it.batchNo || null,
              expiryDate: it.expiryDate || null,
              currentQty: it.returnQty,
              unitCost: it.unitCost || "0",
            });
          }

          const ledgerConds = [
            eq(invStockLedgerTable.itemId, it.itemId),
            branchId ? eq(invStockLedgerTable.branchId, branchId) : sql`${invStockLedgerTable.branchId} IS NULL`,
          ];
          const lastLedger = await tx.select().from(invStockLedgerTable)
            .where(and(...ledgerConds))
            .orderBy(desc(invStockLedgerTable.id)).limit(1);
          const prevBal = lastLedger[0]?.balanceQty ?? 0;

          await tx.insert(invStockLedgerTable).values({
            itemId: it.itemId,
            branchId: branchId,
            batchNo: it.batchNo || null,
            expiryDate: it.expiryDate || null,
            transactionType: "return",
            transactionRefId: id,
            transactionDate: ret.returnDate,
            openingQty: prevBal,
            quantityIn: it.returnQty,
            quantityOut: 0,
            closingQty: prevBal + it.returnQty,
            balanceQty: prevBal + it.returnQty,
            unitCost: it.unitCost || "0",
            totalValue: String(it.returnQty * parseFloat(it.unitCost || "0")),
            remarks: `Dept return ${ret.returnNumber} (${it.condition})`,
            createdBy: body.data.approvedBy,
          });
        }
      }

      const updateData: any = { status: "approved", approvedBy: body.data.approvedBy, approvedAt: new Date() };
      if (body.data.receivedBy) updateData.receivedBy = body.data.receivedBy;
      await tx.update(invDepartmentReturnsTable).set(updateData).where(eq(invDepartmentReturnsTable.id, id));
    });

    const rows = await db.select({
      ret: invDepartmentReturnsTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
      issueNumber: invIssueNotesTable.issueNumber,
    }).from(invDepartmentReturnsTable)
      .leftJoin(departmentsTable, eq(invDepartmentReturnsTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invDepartmentReturnsTable.branchId, authBranchesTable.id))
      .leftJoin(invIssueNotesTable, eq(invDepartmentReturnsTable.issueNoteId, invIssueNotesTable.id))
      .where(eq(invDepartmentReturnsTable.id, id));
    const r = rows[0];
    res.json({ ...r.ret, departmentName: r.departmentName, branchName: r.branchName, issueNumber: r.issueNumber });
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/returns/:id/reject", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({ approvedBy: z.string(), remarks: z.string().optional() }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [ret] = await db.select().from(invDepartmentReturnsTable).where(eq(invDepartmentReturnsTable.id, id));
    if (!ret) { res.status(404).json({ error: "Return not found" }); return; }
    if (ret.status !== "pending") { res.status(400).json({ error: `Cannot reject return in '${ret.status}' status` }); return; }
    if (!assertBranchAllowed(req, res, ret.branchId, { allowNull: true })) return;
    await db.update(invDepartmentReturnsTable).set({
      status: "rejected", approvedBy: body.data.approvedBy, approvedAt: new Date(),
      remarks: body.data.remarks ? `${ret.remarks ? ret.remarks + " | " : ""}Rejected: ${body.data.remarks}` : ret.remarks,
    }).where(eq(invDepartmentReturnsTable.id, id));
    const rows = await db.select({
      ret: invDepartmentReturnsTable,
      departmentName: departmentsTable.name,
      branchName: authBranchesTable.name,
      issueNumber: invIssueNotesTable.issueNumber,
    }).from(invDepartmentReturnsTable)
      .leftJoin(departmentsTable, eq(invDepartmentReturnsTable.departmentId, departmentsTable.id))
      .leftJoin(authBranchesTable, eq(invDepartmentReturnsTable.branchId, authBranchesTable.id))
      .leftJoin(invIssueNotesTable, eq(invDepartmentReturnsTable.issueNoteId, invIssueNotesTable.id))
      .where(eq(invDepartmentReturnsTable.id, id));
    const r = rows[0];
    res.json({ ...r.ret, departmentName: r.departmentName, branchName: r.branchName, issueNumber: r.issueNumber });
  } catch (err) { dbError(res, err); }
});

// ─── Expiry Tracking ───
router.get("/inventory/expiry-tracking", async (req, res) => {
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  try {
    const branchCond = branchId ? sql`AND sb.branch_id = ${branchId}` : sql``;
    const result = await db.execute(sql`
      SELECT 
        sb.id, sb.item_id, sb.batch_no, sb.expiry_date, sb.current_qty, sb.unit_cost, sb.branch_id,
        i.name as item_name, i.item_code, i.unit_of_measure,
        b.name as branch_name,
        c.name as category_name,
        CASE
          WHEN sb.expiry_date < CURRENT_DATE THEN 'expired'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '30 days' THEN '30days'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '60 days' THEN '60days'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '90 days' THEN '90days'
          ELSE 'ok'
        END as expiry_bucket
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      LEFT JOIN auth_branches b ON sb.branch_id = b.id
      LEFT JOIN inv_categories c ON i.category_id = c.id
      WHERE sb.expiry_date IS NOT NULL 
        AND sb.current_qty > 0
        AND sb.expiry_date <= CURRENT_DATE + interval '90 days'
        ${branchCond}
      ORDER BY sb.expiry_date ASC
    `);
    const rows = (result as any).rows || [];

    const expired = rows.filter((r: any) => r.expiry_bucket === "expired");
    const in30 = rows.filter((r: any) => r.expiry_bucket === "30days");
    const in60 = rows.filter((r: any) => r.expiry_bucket === "60days");
    const in90 = rows.filter((r: any) => r.expiry_bucket === "90days");

    const totalAtRiskValue = rows.reduce((s: number, r: any) => s + (r.current_qty * parseFloat(r.unit_cost || "0")), 0);

    res.json({
      summary: {
        expired: expired.length,
        expiring30: in30.length,
        expiring60: in60.length,
        expiring90: in90.length,
        total: rows.length,
        totalAtRiskValue: totalAtRiskValue.toFixed(2),
      },
      items: rows,
    });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/expiry-tracking/generate-alerts", async (_req, res) => {
  try {
    const result = await db.execute(sql`
      SELECT 
        sb.id, sb.item_id, sb.batch_no, sb.expiry_date, sb.current_qty, sb.branch_id,
        i.name as item_name, i.item_code,
        b.name as branch_name
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      LEFT JOIN auth_branches b ON sb.branch_id = b.id
      WHERE sb.expiry_date IS NOT NULL 
        AND sb.current_qty > 0
        AND sb.expiry_date <= CURRENT_DATE + interval '90 days'
        AND sb.expiry_date >= CURRENT_DATE
    `);
    const expiringRows = (result as any).rows || [];
    if (expiringRows.length === 0) { res.json({ generated: 0 }); return; }

    const today = new Date().toISOString().split("T")[0];
    const existingAlerts = await db.select({ referenceId: invNotificationsTable.referenceId })
      .from(invNotificationsTable)
      .where(and(
        eq(invNotificationsTable.type, "expiry_alert"),
        gte(invNotificationsTable.createdAt, sql`CURRENT_DATE`),
      ));
    const alreadyAlerted = new Set(existingAlerts.map(a => a.referenceId));

    const newAlerts: { role: string; branchId: number | null; title: string; message: string; type: string; severity: string; referenceType: string; referenceId: number }[] = [];

    for (const item of expiringRows) {
      if (alreadyAlerted.has(item.id)) continue;
      const daysLeft = Math.ceil((new Date(item.expiry_date).getTime() - Date.now()) / 86400000);
      const severity = daysLeft <= 30 ? "critical" : daysLeft <= 60 ? "warning" : "info";
      const title = `Expiry Alert: ${item.item_name}`;
      const message = `${item.item_name} (${item.item_code}) batch ${item.batch_no || "N/A"} at ${item.branch_name || "Main"} expires on ${item.expiry_date} (${daysLeft} days). Qty: ${item.current_qty}`;

      for (const role of ["store_keeper", "branch_manager"]) {
        newAlerts.push({
          role,
          branchId: item.branch_id,
          title,
          message,
          type: "expiry_alert",
          severity,
          referenceType: "stock_balance",
          referenceId: item.id,
        });
      }
    }

    if (newAlerts.length > 0) {
      await db.insert(invNotificationsTable).values(newAlerts);
    }

    res.json({ generated: newAlerts.length, expiringItems: expiringRows.length });
  } catch (err) { dbError(res, err); }
});

// ─── Notifications ───
router.get("/inventory/notifications", async (req, res) => {
  const role = req.query.role as string | undefined;
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  const unreadOnly = req.query.unread === "true";
  const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
  try {
    const conds = [];
    if (role) conds.push(eq(invNotificationsTable.role, role));
    if (branchId) conds.push(eq(invNotificationsTable.branchId, branchId));
    if (unreadOnly) conds.push(eq(invNotificationsTable.isRead, false));

    let q = db.select().from(invNotificationsTable)
      .orderBy(desc(invNotificationsTable.createdAt))
      .limit(limit)
      .$dynamic();
    if (conds.length) q = q.where(and(...conds));
    const rows = await q;
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/notifications/count", async (req, res) => {
  const role = req.query.role as string | undefined;
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  try {
    const conds = [eq(invNotificationsTable.isRead, false)];
    if (role) conds.push(eq(invNotificationsTable.role, role));
    if (branchId) conds.push(eq(invNotificationsTable.branchId, branchId));

    const [result] = await db.select({ count: sql<number>`count(*)::int` })
      .from(invNotificationsTable)
      .where(and(...conds));
    res.json({ unread: result?.count ?? 0 });
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/notifications/:id/read", async (req, res) => {
  const id = validId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    await db.update(invNotificationsTable).set({ isRead: true }).where(eq(invNotificationsTable.id, id));
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/notifications/mark-all-read", async (req, res) => {
  const role = req.query.role as string | undefined;
  const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : undefined;
  try {
    const conds = [eq(invNotificationsTable.isRead, false)];
    if (role) conds.push(eq(invNotificationsTable.role, role));
    if (branchId) conds.push(eq(invNotificationsTable.branchId, branchId));
    await db.update(invNotificationsTable).set({ isRead: true }).where(and(...conds));
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

// ═══════════════════════════════════════════════════════════════════
// ─── STANDARD REPORTS ─────────────────────────────────────────────
// ═══════════════════════════════════════════════════════════════════

// 1. Stock Ledger Report
router.get("/inventory/reports/stock-ledger", async (req, res) => {
  const { fromDate, toDate, itemId, branchId } = req.query;
  try {
    const conds = [];
    if (fromDate) conds.push(sql`sl.transaction_date >= ${fromDate}`);
    if (toDate) conds.push(sql`sl.transaction_date <= ${toDate}`);
    if (itemId) conds.push(sql`sl.item_id = ${parseInt(itemId as string)}`);
    if (branchId) conds.push(sql`sl.branch_id = ${parseInt(branchId as string)}`);
    const whereSql = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT sl.id, sl.item_id, i.name as item_name, i.item_code, sl.batch_no, sl.expiry_date,
        sl.transaction_type, sl.transaction_ref_id, sl.transaction_date,
        sl.opening_qty, sl.quantity_in, sl.quantity_out, sl.closing_qty, sl.balance_qty,
        sl.unit_cost, sl.total_value, sl.remarks, sl.created_by,
        COALESCE(b.name, 'Main Store') as branch_name
      FROM inv_stock_ledger sl
      JOIN inv_items i ON sl.item_id = i.id
      LEFT JOIN auth_branches b ON sl.branch_id = b.id
      ${whereSql}
      ORDER BY sl.transaction_date DESC, sl.id DESC
      LIMIT 500
    `);
    res.json((rows as any).rows || []);
  } catch (err) { dbError(res, err); }
});

// 2. Item-wise Stock Statement
router.get("/inventory/reports/stock-statement", async (req, res) => {
  const { branchId, categoryId, itemType } = req.query;
  try {
    const conds = [sql`sb.current_qty > 0`];
    if (branchId) conds.push(sql`sb.branch_id = ${parseInt(branchId as string)}`);
    if (categoryId) conds.push(sql`i.category_id = ${parseInt(categoryId as string)}`);
    if (itemType) conds.push(sql`i.item_type = ${itemType}`);
    const rows = await db.execute(sql`
      SELECT i.id as item_id, i.item_code, i.name as item_name, i.item_type, i.unit_of_measure as unit,
        COALESCE(c.name, '') as category_name,
        sb.batch_no, sb.expiry_date, sb.current_qty, sb.unit_cost,
        (sb.current_qty * sb.unit_cost)::numeric(14,2) as stock_value,
        sb.wac_value, sb.last_updated,
        COALESCE(b.name, 'Main Store') as branch_name, sb.branch_id
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      LEFT JOIN inv_categories c ON i.category_id = c.id
      LEFT JOIN auth_branches b ON sb.branch_id = b.id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY i.item_code, sb.batch_no
    `);
    const data = (rows as any).rows || [];
    const summary = {
      totalItems: new Set(data.map((r: any) => r.item_id)).size,
      totalQty: data.reduce((s: number, r: any) => s + (r.current_qty || 0), 0),
      totalValue: data.reduce((s: number, r: any) => s + parseFloat(r.stock_value || "0"), 0).toFixed(2),
    };
    res.json({ rows: data, summary });
  } catch (err) { dbError(res, err); }
});

// 3. Expiry Report
router.get("/inventory/reports/expiry", async (req, res) => {
  const { fromDate, toDate, branchId, status } = req.query;
  try {
    const conds = [sql`sb.current_qty > 0`, sql`sb.expiry_date IS NOT NULL`];
    if (fromDate) conds.push(sql`sb.expiry_date >= ${fromDate}`);
    if (toDate) conds.push(sql`sb.expiry_date <= ${toDate}`);
    if (branchId) conds.push(sql`sb.branch_id = ${parseInt(branchId as string)}`);
    if (status === "expired") conds.push(sql`sb.expiry_date < CURRENT_DATE`);
    else if (status === "30days") conds.push(sql`sb.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + interval '30 days'`);
    else if (status === "60days") conds.push(sql`sb.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + interval '60 days'`);
    else if (status === "90days") conds.push(sql`sb.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + interval '90 days'`);
    else if (!fromDate && !toDate) conds.push(sql`sb.expiry_date <= CURRENT_DATE + interval '180 days'`);
    const rows = await db.execute(sql`
      SELECT i.item_code, i.name as item_name, i.item_type,
        sb.batch_no, sb.expiry_date, sb.current_qty, sb.unit_cost,
        (sb.current_qty * sb.unit_cost)::numeric(14,2) as at_risk_value,
        COALESCE(b.name, 'Main Store') as branch_name,
        CASE
          WHEN sb.expiry_date < CURRENT_DATE THEN 'Expired'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '30 days' THEN 'Critical'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '60 days' THEN 'Warning'
          WHEN sb.expiry_date <= CURRENT_DATE + interval '90 days' THEN 'Caution'
          ELSE 'Monitor'
        END as risk_status,
        sb.expiry_date::date - CURRENT_DATE as days_remaining
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      LEFT JOIN auth_branches b ON sb.branch_id = b.id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY sb.expiry_date ASC
    `);
    const data = (rows as any).rows || [];
    const summary = {
      expired: data.filter((r: any) => r.risk_status === "Expired").length,
      critical: data.filter((r: any) => r.risk_status === "Critical").length,
      warning: data.filter((r: any) => r.risk_status === "Warning").length,
      totalAtRisk: data.reduce((s: number, r: any) => s + parseFloat(r.at_risk_value || "0"), 0).toFixed(2),
    };
    res.json({ rows: data, summary });
  } catch (err) { dbError(res, err); }
});

// 4. Indent Status Report
router.get("/inventory/reports/indent-status", async (req, res) => {
  const { fromDate, toDate, status, branchId, priority } = req.query;
  try {
    const conds = [];
    if (fromDate) conds.push(sql`ind.request_date >= ${fromDate}`);
    if (toDate) conds.push(sql`ind.request_date <= ${toDate}`);
    if (status) conds.push(sql`ind.status = ${status}`);
    if (branchId) conds.push(sql`ind.branch_id = ${parseInt(branchId as string)}`);
    if (priority) conds.push(sql`ind.priority = ${priority}`);
    const whereSql = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT ind.id, ind.indent_number, ind.request_date, ind.status, ind.priority,
        ind.requested_by, ind.approved_by, ind.remarks,
        COALESCE(d.name, '') as department_name,
        COALESCE(b.name, 'Main Store') as branch_name,
        (SELECT count(*)::int FROM inv_indent_items ii WHERE ii.indent_id = ind.id) as item_count,
        ind.created_at
      FROM inv_indents ind
      LEFT JOIN departments d ON ind.department_id = d.id
      LEFT JOIN auth_branches b ON ind.branch_id = b.id
      ${whereSql}
      ORDER BY ind.request_date DESC, ind.id DESC
      LIMIT 500
    `);
    const data = (rows as any).rows || [];
    const statusCounts: Record<string, number> = {};
    data.forEach((r: any) => { statusCounts[r.status] = (statusCounts[r.status] || 0) + 1; });
    res.json({ rows: data, summary: { total: data.length, byStatus: statusCounts } });
  } catch (err) { dbError(res, err); }
});

// 5. PO Status Report
router.get("/inventory/reports/po-status", async (req, res) => {
  const { fromDate, toDate, status, vendorId, branchId } = req.query;
  try {
    const conds = [];
    if (fromDate) conds.push(sql`po.order_date >= ${fromDate}`);
    if (toDate) conds.push(sql`po.order_date <= ${toDate}`);
    if (status) conds.push(sql`po.status = ${status}`);
    if (vendorId) conds.push(sql`po.vendor_id = ${parseInt(vendorId as string)}`);
    if (branchId) conds.push(sql`po.branch_id = ${parseInt(branchId as string)}`);
    const whereSql = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT po.id, po.po_number, po.order_date, po.expected_delivery_date, po.status,
        po.total_amount, po.gst_amount, po.grand_total,
        po.approved_by, po.remarks,
        v.name as vendor_name,
        COALESCE(b.name, 'Main Store') as branch_name,
        (SELECT count(*)::int FROM inv_po_items pi WHERE pi.po_id = po.id) as item_count,
        (SELECT count(*)::int FROM inv_grn g WHERE g.po_id = po.id) as grn_count
      FROM inv_purchase_orders po
      JOIN inv_vendors v ON po.vendor_id = v.id
      LEFT JOIN auth_branches b ON po.branch_id = b.id
      ${whereSql}
      ORDER BY po.order_date DESC, po.id DESC
      LIMIT 500
    `);
    const data = (rows as any).rows || [];
    const totalValue = data.reduce((s: number, r: any) => s + parseFloat(r.grand_total || r.total_amount || "0"), 0);
    const statusCounts: Record<string, number> = {};
    data.forEach((r: any) => { statusCounts[r.status] = (statusCounts[r.status] || 0) + 1; });
    res.json({ rows: data, summary: { total: data.length, totalValue: totalValue.toFixed(2), byStatus: statusCounts } });
  } catch (err) { dbError(res, err); }
});

// 6. GRN Report
router.get("/inventory/reports/grn", async (req, res) => {
  const { fromDate, toDate, vendorId, branchId, status } = req.query;
  try {
    const conds = [];
    if (fromDate) conds.push(sql`g.receive_date >= ${fromDate}`);
    if (toDate) conds.push(sql`g.receive_date <= ${toDate}`);
    if (vendorId) conds.push(sql`g.vendor_id = ${parseInt(vendorId as string)}`);
    if (branchId) conds.push(sql`g.branch_id = ${parseInt(branchId as string)}`);
    if (status) conds.push(sql`g.status = ${status}`);
    const whereSql = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT g.id, g.grn_number, g.receive_date, g.invoice_number, g.invoice_date,
        g.invoice_amount, g.status, g.qc_status, g.remarks, g.received_by,
        v.name as vendor_name,
        COALESCE(b.name, 'Main Store') as branch_name,
        po.po_number,
        (SELECT count(*)::int FROM inv_grn_items gi WHERE gi.grn_id = g.id) as item_count
      FROM inv_grn g
      LEFT JOIN inv_vendors v ON g.vendor_id = v.id
      LEFT JOIN auth_branches b ON g.branch_id = b.id
      LEFT JOIN inv_purchase_orders po ON g.po_id = po.id
      ${whereSql}
      ORDER BY g.receive_date DESC, g.id DESC
      LIMIT 500
    `);
    const data = (rows as any).rows || [];
    const totalValue = data.reduce((s: number, r: any) => s + parseFloat(r.invoice_amount || "0"), 0);
    res.json({ rows: data, summary: { total: data.length, totalValue: totalValue.toFixed(2) } });
  } catch (err) { dbError(res, err); }
});

// 7. Issue Report
router.get("/inventory/reports/issue", async (req, res) => {
  const { fromDate, toDate, departmentId, branchId, issueType } = req.query;
  try {
    const conds = [];
    if (fromDate) conds.push(sql`isn.issue_date >= ${fromDate}`);
    if (toDate) conds.push(sql`isn.issue_date <= ${toDate}`);
    if (departmentId) conds.push(sql`isn.department_id = ${parseInt(departmentId as string)}`);
    if (branchId) conds.push(sql`isn.branch_id = ${parseInt(branchId as string)}`);
    if (issueType) conds.push(sql`isn.issue_type = ${issueType}`);
    const whereSql = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT isn.id, isn.issue_number, isn.issue_date, isn.issue_type, isn.status,
        isn.issued_by, isn.items, isn.remarks,
        COALESCE(d.name, '') as department_name,
        COALESCE(b.name, 'Main Store') as branch_name,
        COALESCE(p.first_name || ' ' || p.last_name, '') as patient_name
      FROM inv_issue_notes isn
      LEFT JOIN departments d ON isn.department_id = d.id
      LEFT JOIN auth_branches b ON isn.branch_id = b.id
      LEFT JOIN patients p ON isn.patient_id = p.id
      ${whereSql}
      ORDER BY isn.issue_date DESC, isn.id DESC
      LIMIT 500
    `);
    const data = (rows as any).rows || [];
    let totalQty = 0;
    data.forEach((r: any) => {
      const items = Array.isArray(r.items) ? r.items : [];
      totalQty += items.reduce((s: number, it: any) => s + (it.quantity || it.qty || 0), 0);
    });
    res.json({ rows: data, summary: { total: data.length, totalQtyIssued: totalQty } });
  } catch (err) { dbError(res, err); }
});

// 8. Slow-moving & Non-moving Stock Report
router.get("/inventory/reports/slow-moving", async (req, res) => {
  const { days = "90", branchId } = req.query;
  const dayCount = parseInt(days as string) || 90;
  try {
    const branchCond = branchId ? sql`AND sb.branch_id = ${parseInt(branchId as string)}` : sql``;
    const rows = await db.execute(sql`
      SELECT i.id as item_id, i.item_code, i.name as item_name, i.item_type, i.unit_of_measure as unit,
        COALESCE(c.name, '') as category_name,
        sb.current_qty, sb.unit_cost,
        (sb.current_qty * sb.unit_cost)::numeric(14,2) as stock_value,
        COALESCE(b.name, 'Main Store') as branch_name,
        (SELECT MAX(sl.transaction_date) FROM inv_stock_ledger sl
          WHERE sl.item_id = sb.item_id AND (sl.quantity_out > 0)
          AND (sl.branch_id = sb.branch_id OR (sl.branch_id IS NULL AND sb.branch_id IS NULL))
        ) as last_movement_date,
        CASE
          WHEN NOT EXISTS (
            SELECT 1 FROM inv_stock_ledger sl2
            WHERE sl2.item_id = sb.item_id AND sl2.quantity_out > 0
            AND sl2.transaction_date >= CURRENT_DATE - (${dayCount} * interval '1 day')
            AND (sl2.branch_id = sb.branch_id OR (sl2.branch_id IS NULL AND sb.branch_id IS NULL))
          ) THEN
            CASE
              WHEN NOT EXISTS (
                SELECT 1 FROM inv_stock_ledger sl3
                WHERE sl3.item_id = sb.item_id AND sl3.quantity_out > 0
                AND (sl3.branch_id = sb.branch_id OR (sl3.branch_id IS NULL AND sb.branch_id IS NULL))
              ) THEN 'Non-moving'
              ELSE 'Slow-moving'
            END
          ELSE 'Active'
        END as movement_status
      FROM inv_stock_balance sb
      JOIN inv_items i ON sb.item_id = i.id
      LEFT JOIN inv_categories c ON i.category_id = c.id
      LEFT JOIN auth_branches b ON sb.branch_id = b.id
      WHERE sb.current_qty > 0 ${branchCond}
        AND NOT EXISTS (
          SELECT 1 FROM inv_stock_ledger sl4
          WHERE sl4.item_id = sb.item_id AND sl4.quantity_out > 0
          AND sl4.transaction_date >= CURRENT_DATE - (${dayCount} * interval '1 day')
          AND (sl4.branch_id = sb.branch_id OR (sl4.branch_id IS NULL AND sb.branch_id IS NULL))
        )
      ORDER BY stock_value DESC
    `);
    const data = (rows as any).rows || [];
    const totalValue = data.reduce((s: number, r: any) => s + parseFloat(r.stock_value || "0"), 0);
    const nonMoving = data.filter((r: any) => r.movement_status === "Non-moving").length;
    res.json({ rows: data, summary: { total: data.length, nonMoving, slowMoving: data.length - nonMoving, totalValue: totalValue.toFixed(2) } });
  } catch (err) { dbError(res, err); }
});

// 9. Inter-branch Transfer Report
router.get("/inventory/reports/transfer", async (req, res) => {
  const { fromDate, toDate, fromBranchId, toBranchId, status } = req.query;
  try {
    const conds = [];
    if (fromDate) conds.push(sql`t.transfer_date >= ${fromDate}`);
    if (toDate) conds.push(sql`t.transfer_date <= ${toDate}`);
    if (fromBranchId) conds.push(sql`t.from_branch_id = ${parseInt(fromBranchId as string)}`);
    if (toBranchId) conds.push(sql`t.to_branch_id = ${parseInt(toBranchId as string)}`);
    if (status) conds.push(sql`t.status = ${status}`);
    const whereSql = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT t.id, t.transfer_number, t.transfer_date, t.status, t.transfer_type,
        t.from_department, t.to_department, t.items,
        t.requested_by, t.approved_by, t.dispatched_by, t.received_by,
        t.remarks,
        COALESCE(fb.name, 'Main Store') as from_branch_name,
        COALESCE(tb.name, 'Main Store') as to_branch_name
      FROM inv_stock_transfers t
      LEFT JOIN auth_branches fb ON t.from_branch_id = fb.id
      LEFT JOIN auth_branches tb ON t.to_branch_id = tb.id
      ${whereSql}
      ORDER BY t.transfer_date DESC, t.id DESC
      LIMIT 500
    `);
    const data = (rows as any).rows || [];
    let totalQty = 0;
    data.forEach((r: any) => {
      const items = Array.isArray(r.items) ? r.items : [];
      totalQty += items.reduce((s: number, it: any) => s + (it.quantity || it.transferQty || 0), 0);
    });
    const statusCounts: Record<string, number> = {};
    data.forEach((r: any) => { statusCounts[r.status] = (statusCounts[r.status] || 0) + 1; });
    res.json({ rows: data, summary: { total: data.length, totalQty, byStatus: statusCounts } });
  } catch (err) { dbError(res, err); }
});

// 10. Disposal / Write-off Report
router.get("/inventory/reports/disposal", async (req, res) => {
  const { fromDate, toDate, disposalType, branchId, status } = req.query;
  try {
    const conds = [];
    if (fromDate) conds.push(sql`dn.disposal_date >= ${fromDate}`);
    if (toDate) conds.push(sql`dn.disposal_date <= ${toDate}`);
    if (disposalType) conds.push(sql`dn.disposal_type = ${disposalType}`);
    if (branchId) conds.push(sql`dn.branch_id = ${parseInt(branchId as string)}`);
    if (status) conds.push(sql`dn.status = ${status}`);
    const whereSql = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
    const rows = await db.execute(sql`
      SELECT dn.id, dn.disposal_number, dn.disposal_date, dn.disposal_type, dn.status,
        dn.bmw_category, dn.write_off_value, dn.certificate_number,
        dn.disposed_by, dn.approved_by, dn.rejected_by, dn.rejection_reason,
        dn.items, dn.remarks,
        COALESCE(b.name, 'Main Store') as branch_name
      FROM inv_disposal_notes dn
      LEFT JOIN auth_branches b ON dn.branch_id = b.id
      ${whereSql}
      ORDER BY dn.disposal_date DESC, dn.id DESC
      LIMIT 500
    `);
    const data = (rows as any).rows || [];
    const totalWriteOff = data.reduce((s: number, r: any) => s + parseFloat(r.write_off_value || "0"), 0);
    const byType: Record<string, number> = {};
    data.forEach((r: any) => { byType[r.disposal_type] = (byType[r.disposal_type] || 0) + 1; });
    res.json({ rows: data, summary: { total: data.length, totalWriteOff: totalWriteOff.toFixed(2), byType } });
  } catch (err) { dbError(res, err); }
});

// 11. ABC Analysis Report
router.get("/inventory/reports/abc-analysis", async (req, res) => {
  const { branchId, period = "12" } = req.query;
  const months = parseInt(period as string) || 12;
  try {
    const branchCond = branchId ? sql`AND sl.branch_id = ${parseInt(branchId as string)}` : sql``;
    const rows = await db.execute(sql`
      SELECT i.id as item_id, i.item_code, i.name as item_name, i.item_type, i.unit_of_measure as unit,
        COALESCE(c.name, '') as category_name,
        COALESCE(SUM(sl.quantity_out), 0)::int as consumption_qty,
        COALESCE(SUM(CASE WHEN sl.quantity_out > 0 THEN sl.quantity_out * sl.unit_cost ELSE 0 END), 0)::numeric(14,2) as consumption_value,
        COALESCE(sb_agg.current_qty, 0)::int as current_stock,
        COALESCE(sb_agg.stock_value, 0)::numeric(14,2) as stock_value
      FROM inv_items i
      LEFT JOIN inv_categories c ON i.category_id = c.id
      LEFT JOIN inv_stock_ledger sl ON sl.item_id = i.id
        AND sl.transaction_date >= CURRENT_DATE - (${months} * interval '1 month')
        ${branchCond}
      LEFT JOIN (
        SELECT item_id, SUM(current_qty) as current_qty,
          SUM(current_qty * unit_cost)::numeric(14,2) as stock_value
        FROM inv_stock_balance
        ${branchId ? sql`WHERE branch_id = ${parseInt(branchId as string)}` : sql``}
        GROUP BY item_id
      ) sb_agg ON sb_agg.item_id = i.id
      WHERE i.is_active = true
      GROUP BY i.id, i.item_code, i.name, i.item_type, i.unit_of_measure, c.name, sb_agg.current_qty, sb_agg.stock_value
      HAVING COALESCE(SUM(CASE WHEN sl.quantity_out > 0 THEN sl.quantity_out * sl.unit_cost ELSE 0 END), 0) > 0
        OR COALESCE(sb_agg.current_qty, 0) > 0
      ORDER BY consumption_value DESC
    `);
    const data = (rows as any).rows || [];
    const totalConsumption = data.reduce((s: number, r: any) => s + parseFloat(r.consumption_value || "0"), 0);
    let cumulative = 0;
    const classified = data.map((r: any) => {
      cumulative += parseFloat(r.consumption_value || "0");
      const pct = totalConsumption > 0 ? (cumulative / totalConsumption) * 100 : 0;
      return { ...r, cumulative_pct: pct.toFixed(1), abc_class: pct <= 80 ? "A" : pct <= 95 ? "B" : "C" };
    });
    const classA = classified.filter((r: any) => r.abc_class === "A");
    const classB = classified.filter((r: any) => r.abc_class === "B");
    const classC = classified.filter((r: any) => r.abc_class === "C");
    res.json({
      rows: classified,
      summary: {
        totalConsumption: totalConsumption.toFixed(2),
        classA: { count: classA.length, value: classA.reduce((s: number, r: any) => s + parseFloat(r.consumption_value || "0"), 0).toFixed(2) },
        classB: { count: classB.length, value: classB.reduce((s: number, r: any) => s + parseFloat(r.consumption_value || "0"), 0).toFixed(2) },
        classC: { count: classC.length, value: classC.reduce((s: number, r: any) => s + parseFloat(r.consumption_value || "0"), 0).toFixed(2) },
      },
    });
  } catch (err) { dbError(res, err); }
});

// 12. Vendor Performance Report
router.get("/inventory/reports/vendor-performance", async (req, res) => {
  const { vendorId, fromDate, toDate } = req.query;
  try {
    const conds = [sql`v.is_active = true`];
    if (vendorId) conds.push(sql`v.id = ${parseInt(vendorId as string)}`);
    const poDateCond = fromDate && toDate
      ? sql`AND po.order_date BETWEEN ${fromDate} AND ${toDate}`
      : fromDate ? sql`AND po.order_date >= ${fromDate}`
      : toDate ? sql`AND po.order_date <= ${toDate}` : sql``;
    const rows = await db.execute(sql`
      WITH po_agg AS (
        SELECT po.vendor_id,
          count(*)::int as total_pos,
          COALESCE(SUM(po.grand_total), 0)::numeric(14,2) as total_po_value
        FROM inv_purchase_orders po
        WHERE 1=1 ${poDateCond}
        GROUP BY po.vendor_id
      ),
      grn_agg AS (
        SELECT g.vendor_id,
          count(*)::int as total_grns,
          COALESCE(SUM(g.invoice_amount), 0)::numeric(14,2) as total_grn_value,
          count(CASE WHEN g.qc_status = 'failed' THEN 1 END)::int as qc_failures,
          count(CASE WHEN g.qc_status = 'passed' THEN 1 END)::int as qc_passes,
          CASE WHEN count(*) > 0
            THEN ROUND(count(CASE WHEN g.qc_status = 'passed' THEN 1 END)::numeric / count(*) * 100, 1)
            ELSE 0 END as quality_score
        FROM inv_grn g
        WHERE g.status = 'approved'
        GROUP BY g.vendor_id
      ),
      delivery_agg AS (
        SELECT g.vendor_id,
          COALESCE(AVG(g.receive_date::date - po.order_date::date), 0)::int as avg_delivery_days
        FROM inv_grn g
        JOIN inv_purchase_orders po ON po.id = g.po_id
        WHERE g.receive_date IS NOT NULL AND po.order_date IS NOT NULL
        GROUP BY g.vendor_id
      )
      SELECT v.id as vendor_id, v.name as vendor_name, v.contact_person, v.phone, v.email, v.gstin,
        COALESCE(pa.total_pos, 0) as total_pos,
        COALESCE(ga.total_grns, 0) as total_grns,
        COALESCE(pa.total_po_value, 0) as total_po_value,
        COALESCE(ga.total_grn_value, 0) as total_grn_value,
        COALESCE(da.avg_delivery_days, 0) as avg_delivery_days,
        COALESCE(ga.qc_failures, 0) as qc_failures,
        COALESCE(ga.qc_passes, 0) as qc_passes,
        COALESCE(ga.quality_score, 0) as quality_score,
        (SELECT vp.overall_score FROM inv_vendor_performance vp WHERE vp.vendor_id = v.id ORDER BY vp.period_year DESC, vp.period_month DESC LIMIT 1) as performance_score
      FROM inv_vendors v
      LEFT JOIN po_agg pa ON pa.vendor_id = v.id
      LEFT JOIN grn_agg ga ON ga.vendor_id = v.id
      LEFT JOIN delivery_agg da ON da.vendor_id = v.id
      WHERE ${sql.join(conds, sql` AND `)}
        AND COALESCE(pa.total_pos, 0) > 0
      ORDER BY total_po_value DESC
    `);
    res.json({ rows: (rows as any).rows || [] });
  } catch (err) { dbError(res, err); }
});

// Report helper: branches list for filters
router.get("/inventory/reports/filter-options", async (_req, res) => {
  try {
    const branches = await db.execute(sql`SELECT id, name FROM auth_branches WHERE is_active = true ORDER BY name`);
    const vendors = await db.execute(sql`SELECT id, name FROM inv_vendors WHERE is_active = true ORDER BY name`);
    const departments = await db.execute(sql`SELECT id, name FROM departments ORDER BY name`);
    const categories = await db.execute(sql`SELECT id, name FROM inv_categories ORDER BY name`);
    res.json({
      branches: (branches as any).rows || [],
      vendors: (vendors as any).rows || [],
      departments: (departments as any).rows || [],
      categories: (categories as any).rows || [],
    });
  } catch (err) { dbError(res, err); }
});

// ─────────── GST COMPLIANCE ───────────

// 13. Purchase Register (GSTR-2A reconciliation ready)
router.get("/inventory/reports/purchase-register", async (req, res) => {
  const { fromDate, toDate, vendorId, branchId, supplyType } = req.query;
  try {
    const conds = [sql`g.status = 'approved'`];
    if (fromDate) conds.push(sql`g.invoice_date >= ${fromDate}`);
    if (toDate) conds.push(sql`g.invoice_date <= ${toDate}`);
    if (vendorId) conds.push(sql`g.vendor_id = ${parseInt(vendorId as string)}`);
    if (branchId) conds.push(sql`g.branch_id = ${parseInt(branchId as string)}`);
    if (supplyType && supplyType !== "all") conds.push(sql`COALESCE(g.supply_type, 'intra_state') = ${supplyType}`);

    const rows = await db.execute(sql`
      SELECT g.id, g.grn_number, g.invoice_number, g.invoice_date, g.receive_date,
        v.name as vendor_name, COALESCE(g.vendor_gstin, v.gstin) as vendor_gstin,
        v.state as vendor_state,
        COALESCE(g.place_of_supply, v.state) as place_of_supply,
        COALESCE(g.supply_type, 'intra_state') as supply_type,
        COALESCE(g.taxable_amount, g.invoice_amount, 0)::numeric(14,2) as taxable_amount,
        COALESCE(g.cgst_amount, 0)::numeric(14,2) as cgst_amount,
        COALESCE(g.sgst_amount, 0)::numeric(14,2) as sgst_amount,
        COALESCE(g.igst_amount, 0)::numeric(14,2) as igst_amount,
        COALESCE(g.total_gst_amount, 0)::numeric(14,2) as total_gst,
        COALESCE(g.tcs_amount, 0)::numeric(14,2) as tcs_amount,
        COALESCE(g.round_off, 0)::numeric(8,2) as round_off,
        COALESCE(g.invoice_amount, 0)::numeric(14,2) as invoice_amount,
        g.e_invoice_number, g.irn_number,
        b.name as branch_name,
        po.po_number,
        (SELECT string_agg(DISTINCT gi.hsn_code, ', ') FROM inv_grn_items gi WHERE gi.grn_id = g.id AND gi.hsn_code IS NOT NULL) as hsn_codes,
        itc.itc_status, itc.gstr2a_matched, itc.itc_eligible,
        COALESCE(itc.itc_claimed_amount, 0)::numeric(14,2) as itc_claimed
      FROM inv_grn g
      JOIN inv_vendors v ON v.id = g.vendor_id
      LEFT JOIN auth_branches b ON b.id = g.branch_id
      LEFT JOIN inv_purchase_orders po ON po.id = g.po_id
      LEFT JOIN inv_itc_tracking itc ON itc.grn_id = g.id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY g.invoice_date DESC, g.id DESC
    `);

    const allRows = (rows as any).rows || [];
    const summary = {
      totalInvoices: allRows.length,
      totalTaxable: allRows.reduce((s: number, r: any) => s + parseFloat(r.taxable_amount || 0), 0).toFixed(2),
      totalCgst: allRows.reduce((s: number, r: any) => s + parseFloat(r.cgst_amount || 0), 0).toFixed(2),
      totalSgst: allRows.reduce((s: number, r: any) => s + parseFloat(r.sgst_amount || 0), 0).toFixed(2),
      totalIgst: allRows.reduce((s: number, r: any) => s + parseFloat(r.igst_amount || 0), 0).toFixed(2),
      totalGst: allRows.reduce((s: number, r: any) => s + parseFloat(r.total_gst || 0), 0).toFixed(2),
      totalInvoiceValue: allRows.reduce((s: number, r: any) => s + parseFloat(r.invoice_amount || 0), 0).toFixed(2),
      gstr2aMatched: allRows.filter((r: any) => r.gstr2a_matched).length,
      gstr2aUnmatched: allRows.filter((r: any) => !r.gstr2a_matched).length,
    };

    res.json({ rows: allRows, summary });
  } catch (err) { dbError(res, err); }
});

// Purchase Register HSN-wise summary (for GSTR-2 filing)
router.get("/inventory/reports/purchase-register-hsn", async (req, res) => {
  const { fromDate, toDate, branchId } = req.query;
  try {
    const conds = [sql`g.status = 'approved'`];
    if (fromDate) conds.push(sql`g.invoice_date >= ${fromDate}`);
    if (toDate) conds.push(sql`g.invoice_date <= ${toDate}`);
    if (branchId) conds.push(sql`g.branch_id = ${parseInt(branchId as string)}`);

    const rows = await db.execute(sql`
      SELECT COALESCE(gi.hsn_code, i.hsn_code, 'N/A') as hsn_code,
        i.name as item_description,
        COALESCE(gi.gst_rate, i.gst_rate, 0)::numeric(5,2) as gst_rate,
        i.unit_of_measure as uqc,
        SUM(gi.quantity_accepted)::int as total_qty,
        SUM(gi.taxable_amount)::numeric(14,2) as taxable_value,
        SUM(gi.cgst_amount)::numeric(14,2) as cgst_amount,
        SUM(gi.sgst_amount)::numeric(14,2) as sgst_amount,
        SUM(gi.igst_amount)::numeric(14,2) as igst_amount,
        (SUM(gi.cgst_amount) + SUM(gi.sgst_amount) + SUM(gi.igst_amount))::numeric(14,2) as total_gst,
        SUM(gi.taxable_amount + gi.cgst_amount + gi.sgst_amount + gi.igst_amount)::numeric(14,2) as total_value
      FROM inv_grn_items gi
      JOIN inv_grn g ON g.id = gi.grn_id
      JOIN inv_items i ON i.id = gi.item_id
      WHERE ${sql.join(conds, sql` AND `)}
      GROUP BY COALESCE(gi.hsn_code, i.hsn_code, 'N/A'), i.name, COALESCE(gi.gst_rate, i.gst_rate, 0), i.unit_of_measure
      ORDER BY hsn_code, item_description
    `);
    res.json({ rows: (rows as any).rows || [] });
  } catch (err) { dbError(res, err); }
});

// ITC Tracking - List
router.get("/inventory/gst/itc", async (req, res) => {
  const { fromDate, toDate, status, financialYear, vendorId, branchId } = req.query;
  try {
    const conds: any[] = [sql`1=1`];
    if (fromDate) conds.push(sql`itc.invoice_date >= ${fromDate}`);
    if (toDate) conds.push(sql`itc.invoice_date <= ${toDate}`);
    if (status && status !== "all") conds.push(sql`itc.itc_status = ${status}`);
    if (financialYear && financialYear !== "all") conds.push(sql`itc.financial_year = ${financialYear}`);
    if (vendorId) conds.push(sql`itc.vendor_id = ${parseInt(vendorId as string)}`);
    if (branchId) conds.push(sql`itc.branch_id = ${parseInt(branchId as string)}`);

    const rows = await db.execute(sql`
      SELECT itc.*, v.name as vendor_name, g.grn_number, g.invoice_number as grn_invoice,
        b.name as branch_name
      FROM inv_itc_tracking itc
      JOIN inv_vendors v ON v.id = itc.vendor_id
      JOIN inv_grn g ON g.id = itc.grn_id
      LEFT JOIN auth_branches b ON b.id = itc.branch_id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY itc.invoice_date DESC
    `);

    const allRows = (rows as any).rows || [];
    const summary = {
      totalRecords: allRows.length,
      totalTaxable: allRows.reduce((s: number, r: any) => s + parseFloat(r.taxable_amount || 0), 0).toFixed(2),
      totalGst: allRows.reduce((s: number, r: any) => s + parseFloat(r.total_gst || 0), 0).toFixed(2),
      totalClaimed: allRows.reduce((s: number, r: any) => s + parseFloat(r.itc_claimed_amount || 0), 0).toFixed(2),
      totalReversal: allRows.reduce((s: number, r: any) => s + parseFloat(r.itc_reversal_amount || 0), 0).toFixed(2),
      eligible: allRows.filter((r: any) => r.itc_eligible).length,
      ineligible: allRows.filter((r: any) => !r.itc_eligible).length,
      byStatus: {
        pending: allRows.filter((r: any) => r.itc_status === "pending").length,
        claimed: allRows.filter((r: any) => r.itc_status === "claimed").length,
        reversed: allRows.filter((r: any) => r.itc_status === "reversed").length,
        rejected: allRows.filter((r: any) => r.itc_status === "rejected").length,
      },
      gstr2aMatched: allRows.filter((r: any) => r.gstr2a_matched).length,
      gstr2aUnmatched: allRows.filter((r: any) => !r.gstr2a_matched).length,
    };
    res.json({ rows: allRows, summary });
  } catch (err) { dbError(res, err); }
});

// ITC - Update status (claim/reverse/reject)
router.put("/inventory/gst/itc/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  const { itcStatus, itcClaimedAmount, itcReversalAmount, gstr2aMatched, gstr2aMatchDate, gstr2aDiscrepancy, remarks } = req.body;
  try {
    const setClauses: ReturnType<typeof sql>[] = [];
    if (itcStatus) setClauses.push(sql`itc_status = ${itcStatus}`);
    if (itcClaimedAmount !== undefined) setClauses.push(sql`itc_claimed_amount = ${itcClaimedAmount}`);
    if (itcReversalAmount !== undefined) setClauses.push(sql`itc_reversal_amount = ${itcReversalAmount}`);
    if (gstr2aMatched !== undefined) setClauses.push(sql`gstr2a_matched = ${gstr2aMatched}`);
    if (gstr2aMatchDate) setClauses.push(sql`gstr2a_match_date = ${gstr2aMatchDate}`);
    if (gstr2aDiscrepancy !== undefined) setClauses.push(sql`gstr2a_discrepancy = ${gstr2aDiscrepancy}`);
    if (remarks !== undefined) setClauses.push(sql`remarks = ${remarks}`);

    if (setClauses.length === 0) return res.status(400).json({ error: "No fields to update" });
    setClauses.push(sql`updated_at = now()`);

    await db.execute(sql`UPDATE inv_itc_tracking SET ${sql.join(setClauses, sql`, `)} WHERE id = ${id}`);
    return res.json({ success: true });
  } catch (err) { return dbError(res, err); }
});

// ITC - Auto-create ITC records from approved GRNs that don't have one yet
router.post("/inventory/gst/itc/generate", async (_req, res) => {
  try {
    const result = await db.execute(sql`
      INSERT INTO inv_itc_tracking (grn_id, vendor_id, branch_id, invoice_number, invoice_date, vendor_gstin,
        taxable_amount, cgst_amount, sgst_amount, igst_amount, total_gst, financial_year, return_period)
      SELECT g.id, g.vendor_id, g.branch_id, g.invoice_number, g.invoice_date,
        COALESCE(g.vendor_gstin, v.gstin),
        COALESCE(g.taxable_amount, g.invoice_amount, 0),
        COALESCE(g.cgst_amount, 0), COALESCE(g.sgst_amount, 0), COALESCE(g.igst_amount, 0),
        COALESCE(g.total_gst_amount, COALESCE(g.cgst_amount,0)+COALESCE(g.sgst_amount,0)+COALESCE(g.igst_amount,0), 0),
        CASE WHEN EXTRACT(MONTH FROM COALESCE(g.invoice_date, g.receive_date)) >= 4
          THEN EXTRACT(YEAR FROM COALESCE(g.invoice_date, g.receive_date))::text || '-' || (EXTRACT(YEAR FROM COALESCE(g.invoice_date, g.receive_date))+1)::text
          ELSE (EXTRACT(YEAR FROM COALESCE(g.invoice_date, g.receive_date))-1)::text || '-' || EXTRACT(YEAR FROM COALESCE(g.invoice_date, g.receive_date))::text
        END,
        TO_CHAR(COALESCE(g.invoice_date, g.receive_date), 'MMYYYY')
      FROM inv_grn g
      JOIN inv_vendors v ON v.id = g.vendor_id
      WHERE g.status = 'approved'
        AND NOT EXISTS (SELECT 1 FROM inv_itc_tracking itc WHERE itc.grn_id = g.id)
      RETURNING id
    `);
    const generated = (result as any).rows?.length || 0;
    res.json({ success: true, generated, message: `${generated} ITC record(s) created` });
  } catch (err) { dbError(res, err); }
});

// ITC Summary by financial year
router.get("/inventory/gst/itc-summary", async (req, res) => {
  const { financialYear } = req.query;
  try {
    const conds = [sql`1=1`];
    if (financialYear && financialYear !== "all") conds.push(sql`financial_year = ${financialYear}`);

    const rows = await db.execute(sql`
      SELECT financial_year,
        return_period,
        COUNT(*)::int as total_invoices,
        SUM(taxable_amount)::numeric(14,2) as taxable_amount,
        SUM(cgst_amount)::numeric(14,2) as cgst_amount,
        SUM(sgst_amount)::numeric(14,2) as sgst_amount,
        SUM(igst_amount)::numeric(14,2) as igst_amount,
        SUM(total_gst)::numeric(14,2) as total_gst,
        SUM(itc_claimed_amount)::numeric(14,2) as itc_claimed,
        SUM(itc_reversal_amount)::numeric(14,2) as itc_reversal,
        (SUM(total_gst) - SUM(itc_claimed_amount) - SUM(itc_reversal_amount))::numeric(14,2) as itc_pending,
        COUNT(CASE WHEN gstr2a_matched THEN 1 END)::int as matched_count,
        COUNT(CASE WHEN NOT gstr2a_matched THEN 1 END)::int as unmatched_count
      FROM inv_itc_tracking
      WHERE ${sql.join(conds, sql` AND `)}
      GROUP BY financial_year, return_period
      ORDER BY financial_year DESC, return_period DESC
    `);
    res.json({ rows: (rows as any).rows || [] });
  } catch (err) { dbError(res, err); }
});

// GST Rate-wise summary for a period
router.get("/inventory/gst/rate-summary", async (req, res) => {
  const { fromDate, toDate } = req.query;
  try {
    const conds = [sql`g.status = 'approved'`];
    if (fromDate) conds.push(sql`g.invoice_date >= ${fromDate}`);
    if (toDate) conds.push(sql`g.invoice_date <= ${toDate}`);

    const rows = await db.execute(sql`
      SELECT COALESCE(gi.gst_rate, i.gst_rate, 0)::numeric(5,2) as gst_rate,
        COUNT(DISTINCT g.id)::int as invoice_count,
        SUM(gi.quantity_accepted)::int as total_qty,
        SUM(gi.taxable_amount)::numeric(14,2) as taxable_value,
        SUM(gi.cgst_amount)::numeric(14,2) as cgst,
        SUM(gi.sgst_amount)::numeric(14,2) as sgst,
        SUM(gi.igst_amount)::numeric(14,2) as igst,
        (SUM(gi.cgst_amount)+SUM(gi.sgst_amount)+SUM(gi.igst_amount))::numeric(14,2) as total_tax
      FROM inv_grn_items gi
      JOIN inv_grn g ON g.id = gi.grn_id
      JOIN inv_items i ON i.id = gi.item_id
      WHERE ${sql.join(conds, sql` AND `)}
      GROUP BY COALESCE(gi.gst_rate, i.gst_rate, 0)
      ORDER BY gst_rate
    `);
    res.json({ rows: (rows as any).rows || [] });
  } catch (err) { dbError(res, err); }
});

// ─────────── INTEGRATION HOOKS ───────────

// HOOK 1: Patient Module — Issue items against patient_id (called from OPD/IPD/Pharmacy)
router.post("/inventory/integration/issue-to-patient", async (req, res) => {
  const body = z.object({
    patientId: z.number(),
    branchId: z.number().optional(),
    issuedBy: z.string().default("system"),
    remarks: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      qty: z.number().min(1),
      batchNo: z.string().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const { patientId, branchId: bodyBranchId, issuedBy, remarks, items } = body.data;
    const branchId = requireUserBranchId(req, res, bodyBranchId);
    if (branchId === null) return;

    const patientResult = await db.execute(sql`SELECT id, first_name, last_name, mrn FROM patients WHERE id = ${patientId}`);
    const patient = (patientResult as any).rows?.[0];
    if (!patient) { res.status(404).json({ error: "Patient not found" }); return; }

    const itemIds = items.map(it => it.itemId);
    const idConds = itemIds.map(id => sql`id = ${id}`);
    const itemRows = await db.execute(sql`SELECT id, name, item_code, hsn_code, gst_rate FROM inv_items WHERE ${sql.join(idConds, sql` OR `)}`);
    const itemMap = Object.fromEntries(((itemRows as any).rows || []).map((r: any) => [r.id, r]));

    const [countRow] = await db.select({ count: sql<number>`count(*)::int` }).from(invIssueNotesTable);
    const issueNumber = `ISS-${new Date().getFullYear()}-${String((countRow?.count ?? 0) + 1).padStart(4, "0")}`;
    const issueDate = new Date().toISOString().split("T")[0];

    const issuedItems: any[] = [];
    const ledgerEntries: any[] = [];
    const billingItems: any[] = [];

    for (const it of items) {
      const itemInfo = itemMap[it.itemId];
      if (!itemInfo) { res.status(400).json({ error: `Item ID ${it.itemId} not found` }); return; }

      let remaining = it.qty;
      const branchCond = branchId ? sql`AND (branch_id = ${branchId} OR branch_id IS NULL)` : sql``;
      const batchesResult = await db.execute(sql`
        SELECT * FROM inv_stock_balance
        WHERE item_id = ${it.itemId} AND current_qty > 0 ${branchCond}
        ORDER BY CASE WHEN expiry_date IS NOT NULL THEN 0 ELSE 1 END, COALESCE(expiry_date, '9999-12-31') ASC, last_updated ASC
      `);
      const batches = (batchesResult as any).rows || [];
      const totalAvail = batches.reduce((s: number, b: any) => s + b.current_qty, 0);
      if (totalAvail < it.qty) { res.status(400).json({ error: `Insufficient stock for ${itemInfo.name} (available: ${totalAvail}, requested: ${it.qty})` }); return; }

      for (const batch of batches) {
        if (remaining <= 0) break;
        const deduct = Math.min(remaining, batch.current_qty);
        remaining -= deduct;

        await db.update(invStockBalanceTable).set({ currentQty: sql`current_qty - ${deduct}`, lastUpdated: new Date() }).where(eq(invStockBalanceTable.id, batch.id));
        issuedItems.push({ itemId: it.itemId, itemName: itemInfo.name, qty: deduct, batchNo: batch.batch_no || undefined, expiryDate: batch.expiry_date || undefined, unitCost: batch.unit_cost || undefined });

        const afterBal = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` }).from(invStockBalanceTable).where(eq(invStockBalanceTable.itemId, it.itemId));
        ledgerEntries.push({
          itemId: it.itemId, branchId: branchId,
          batchNo: batch.batch_no || null, expiryDate: batch.expiry_date || null,
          transactionType: "issue", transactionDate: issueDate,
          openingQty: (afterBal[0]?.total ?? 0) + deduct, quantityIn: 0, quantityOut: deduct,
          closingQty: afterBal[0]?.total ?? 0, balanceQty: afterBal[0]?.total ?? 0,
          unitCost: batch.unit_cost || "0",
          totalValue: (deduct * parseFloat(batch.unit_cost || "0")).toFixed(2),
          remarks: `Patient Issue ${issueNumber} - ${patient.first_name} ${patient.last_name} (MRN: ${patient.mrn})`,
          createdBy: issuedBy,
        });

        billingItems.push({
          patientId, itemId: it.itemId, itemName: itemInfo.name,
          quantity: deduct, unitCost: parseFloat(batch.unit_cost || "0"),
          totalAmount: deduct * parseFloat(batch.unit_cost || "0"),
          hsnCode: itemInfo.hsn_code, gstRate: parseFloat(itemInfo.gst_rate || "0"),
          gstAmount: (deduct * parseFloat(batch.unit_cost || "0") * parseFloat(itemInfo.gst_rate || "0") / 100),
        });
      }
    }

    const [issue] = await db.insert(invIssueNotesTable).values({
      issueNumber, branchId: branchId, patientId,
      issueType: "patient", issuedBy, issueDate, remarks: remarks || null,
      manualOverride: false, items: issuedItems,
    }).returning();

    for (const entry of ledgerEntries) {
      entry.transactionRefId = issue.id;
      await db.insert(invStockLedgerTable).values(entry);
    }

    for (const bItem of billingItems) {
      await db.execute(sql`
        INSERT INTO inv_billing_queue (issue_note_id, patient_id, item_id, item_name, quantity, unit_cost, total_amount, hsn_code, gst_rate, gst_amount)
        VALUES (${issue.id}, ${bItem.patientId}, ${bItem.itemId}, ${bItem.itemName}, ${bItem.quantity},
          ${bItem.unitCost}, ${bItem.totalAmount}, ${bItem.hsnCode}, ${bItem.gstRate}, ${bItem.gstAmount})
      `);
    }

    res.status(201).json({
      success: true, issueNumber, issueId: issue.id,
      patient: { id: patient.id, name: `${patient.first_name} ${patient.last_name}`, mrn: patient.mrn },
      itemsIssued: issuedItems.length,
      billingItemsQueued: billingItems.length,
      totalValue: billingItems.reduce((s, b) => s + b.totalAmount, 0).toFixed(2),
    });
  } catch (err) { dbError(res, err); }
});

// HOOK 2: Billing Module — Get pending billing queue items for a patient
router.get("/inventory/integration/billing-queue", async (req, res) => {
  const { patientId, status } = req.query;
  try {
    const conds = [sql`1=1`];
    if (patientId) conds.push(sql`bq.patient_id = ${parseInt(patientId as string)}`);
    if (status && status !== "all") conds.push(sql`bq.billing_status = ${status}`);
    else conds.push(sql`bq.billing_status = 'pending'`);

    const rows = await db.execute(sql`
      SELECT bq.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        isn.issue_number
      FROM inv_billing_queue bq
      JOIN patients p ON p.id = bq.patient_id
      JOIN inv_issue_notes isn ON isn.id = bq.issue_note_id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY bq.posted_at DESC
    `);
    const allRows = (rows as any).rows || [];
    const totalAmount = allRows.reduce((s: number, r: any) => s + parseFloat(r.total_amount || 0), 0);
    res.json({ rows: allRows, summary: { totalItems: allRows.length, totalAmount: totalAmount.toFixed(2) } });
  } catch (err) { dbError(res, err); }
});

// HOOK 2b: Billing Module — Mark billing queue items as billed
router.put("/inventory/integration/billing-queue/mark-billed", async (req, res) => {
  const body = z.object({
    itemIds: z.array(z.number()).min(1),
    billId: z.number().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const { itemIds, billId } = body.data;
    const idConds = itemIds.map(id => sql`id = ${id}`);
    await db.execute(sql`
      UPDATE inv_billing_queue SET billing_status = 'billed', bill_id = ${billId || null}, billed_at = now()
      WHERE (${sql.join(idConds, sql` OR `)}) AND billing_status = 'pending'
    `);
    res.json({ success: true, updated: itemIds.length });
  } catch (err) { dbError(res, err); }
});

// HOOK 3: Finance/Accounts — Post GRN to accounts payable
router.post("/inventory/integration/post-to-accounts", async (req, res) => {
  const body = z.object({
    grnId: z.number(),
    dueDate: z.string().optional(),
    tdsAmount: z.number().optional(),
    remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const { grnId, dueDate, tdsAmount, remarks } = body.data;

    const existing = await db.execute(sql`SELECT id FROM inv_accounts_payable WHERE grn_id = ${grnId}`);
    if (((existing as any).rows || []).length > 0) {
      res.status(409).json({ error: "GRN already posted to accounts payable" }); return;
    }

    const grnResult = await db.execute(sql`
      SELECT g.*, v.name as vendor_name, v.gstin as vendor_gstin, b.name as branch_name
      FROM inv_grn g
      JOIN inv_vendors v ON v.id = g.vendor_id
      LEFT JOIN auth_branches b ON b.id = g.branch_id
      WHERE g.id = ${grnId} AND g.status = 'approved'
    `);
    const grn = (grnResult as any).rows?.[0];
    if (!grn) { res.status(404).json({ error: "Approved GRN not found" }); return; }

    const invoiceAmount = parseFloat(grn.invoice_amount || "0");
    const taxable = parseFloat(grn.taxable_amount || grn.invoice_amount || "0");
    const gstAmount = parseFloat(grn.total_gst_amount || "0");
    const tds = tdsAmount || 0;
    const netPayable = invoiceAmount - tds;

    const result = await db.execute(sql`
      INSERT INTO inv_accounts_payable (grn_id, vendor_id, branch_id, invoice_number, invoice_date,
        invoice_amount, taxable_amount, gst_amount, tds_amount, net_payable, balance_amount, due_date, remarks)
      VALUES (${grnId}, ${grn.vendor_id}, ${grn.branch_id}, ${grn.invoice_number}, ${grn.invoice_date},
        ${invoiceAmount}, ${taxable}, ${gstAmount}, ${tds}, ${netPayable}, ${netPayable},
        ${dueDate || null}, ${remarks || null})
      RETURNING *
    `);
    const posted = (result as any).rows?.[0];
    res.status(201).json({
      success: true, apId: posted.id,
      vendor: grn.vendor_name, invoiceNumber: grn.invoice_number,
      invoiceAmount: invoiceAmount.toFixed(2), netPayable: netPayable.toFixed(2),
    });
  } catch (err) { dbError(res, err); }
});

// HOOK 3b: Finance — List accounts payable
router.get("/inventory/integration/accounts-payable", async (req, res) => {
  const { status, vendorId } = req.query;
  try {
    const conds = [sql`1=1`];
    if (status && status !== "all") conds.push(sql`ap.payment_status = ${status}`);
    if (vendorId) conds.push(sql`ap.vendor_id = ${parseInt(vendorId as string)}`);

    const rows = await db.execute(sql`
      SELECT ap.*, v.name as vendor_name, g.grn_number
      FROM inv_accounts_payable ap
      JOIN inv_vendors v ON v.id = ap.vendor_id
      JOIN inv_grn g ON g.id = ap.grn_id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY ap.posted_at DESC
    `);
    const allRows = (rows as any).rows || [];
    const totalPayable = allRows.reduce((s: number, r: any) => s + parseFloat(r.net_payable || 0), 0);
    const totalPaid = allRows.reduce((s: number, r: any) => s + parseFloat(r.paid_amount || 0), 0);
    const totalBalance = allRows.reduce((s: number, r: any) => s + parseFloat(r.balance_amount || 0), 0);
    res.json({
      rows: allRows,
      summary: { totalRecords: allRows.length, totalPayable: totalPayable.toFixed(2), totalPaid: totalPaid.toFixed(2), totalBalance: totalBalance.toFixed(2) },
    });
  } catch (err) { dbError(res, err); }
});

// HOOK 3c: Finance — Record payment against accounts payable
router.put("/inventory/integration/accounts-payable/:id/pay", async (req, res) => {
  const id = parseInt(req.params.id);
  const body = z.object({
    amount: z.number().positive(),
    paymentReference: z.string().optional(),
    paymentDate: z.string().optional(),
    remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const apResult = await db.execute(sql`SELECT * FROM inv_accounts_payable WHERE id = ${id}`);
    const ap = (apResult as any).rows?.[0];
    if (!ap) { res.status(404).json({ error: "AP record not found" }); return; }

    const newPaid = parseFloat(ap.paid_amount || "0") + body.data.amount;
    const newBalance = parseFloat(ap.net_payable || "0") - newPaid;
    const newStatus = newBalance <= 0 ? "paid" : "partial";

    await db.execute(sql`
      UPDATE inv_accounts_payable
      SET paid_amount = ${newPaid}, balance_amount = ${Math.max(newBalance, 0)},
        payment_status = ${newStatus}, payment_reference = ${body.data.paymentReference || ap.payment_reference},
        payment_date = ${body.data.paymentDate || new Date().toISOString().split("T")[0]},
        remarks = ${body.data.remarks || ap.remarks}, updated_at = now()
      WHERE id = ${id}
    `);
    res.json({ success: true, paymentStatus: newStatus, paidAmount: newPaid.toFixed(2), balance: Math.max(newBalance, 0).toFixed(2) });
  } catch (err) { dbError(res, err); }
});

// HOOK 3d: Finance — Auto-post all un-posted approved GRNs to accounts payable
router.post("/inventory/integration/post-all-grns", async (req, res) => {
  try {
    // Branch-scope fan-out: restrict AP creation to GRNs whose branch is in
    // the caller's scope. Org/super_admin (scope === null) covers all branches.
    const scope = resolveRequestBranchScope(req);
    const branchClause = scope === null
      ? sql``
      : (scope.length === 0
          ? sql`AND FALSE`
          : sql`AND g.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`);
    const result = await db.execute(sql`
      INSERT INTO inv_accounts_payable (grn_id, vendor_id, branch_id, invoice_number, invoice_date,
        invoice_amount, taxable_amount, gst_amount, net_payable, balance_amount)
      SELECT g.id, g.vendor_id, g.branch_id, g.invoice_number, g.invoice_date,
        COALESCE(g.invoice_amount, 0), COALESCE(g.taxable_amount, g.invoice_amount, 0),
        COALESCE(g.total_gst_amount, 0), COALESCE(g.invoice_amount, 0), COALESCE(g.invoice_amount, 0)
      FROM inv_grn g
      WHERE g.status = 'approved'
        AND NOT EXISTS (SELECT 1 FROM inv_accounts_payable ap WHERE ap.grn_id = g.id)
        ${branchClause}
      RETURNING id
    `);
    const posted = (result as any).rows?.length || 0;
    res.json({ success: true, posted, message: `${posted} GRN(s) posted to accounts payable` });
  } catch (err) { dbError(res, err); }
});

// HOOK 4: POS (Retail) — Deduct stock for retail sale
router.post("/inventory/integration/pos-deduct", async (req, res) => {
  const body = z.object({
    transactionNumber: z.string().optional(),
    branchId: z.number().optional(),
    cashierId: z.number().optional(),
    paymentMode: z.enum(["cash", "card", "upi", "mixed"]).default("cash"),
    items: z.array(z.object({
      itemId: z.number().optional(),
      barcode: z.string().optional(),
      qty: z.number().min(1),
      unitPrice: z.number().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const { transactionNumber, branchId: bodyBranchId, cashierId, paymentMode, items } = body.data;
    const branchId = requireUserBranchId(req, res, bodyBranchId);
    if (branchId === null) return;
    const txnNum = transactionNumber || `POS-${Date.now()}`;

    const posItems: any[] = [];
    const ledgerEntries: any[] = [];

    for (const it of items) {
      let itemInfo: any;
      if (it.barcode) {
        const r = await db.execute(sql`SELECT id, name, item_code, barcode, hsn_code, gst_rate FROM inv_items WHERE barcode = ${it.barcode} AND is_active = true LIMIT 1`);
        itemInfo = (r as any).rows?.[0];
        if (!itemInfo) { res.status(404).json({ error: `Item with barcode ${it.barcode} not found` }); return; }
      } else if (it.itemId) {
        const r = await db.execute(sql`SELECT id, name, item_code, barcode, hsn_code, gst_rate FROM inv_items WHERE id = ${it.itemId} AND is_active = true LIMIT 1`);
        itemInfo = (r as any).rows?.[0];
        if (!itemInfo) { res.status(404).json({ error: `Item ID ${it.itemId} not found` }); return; }
      } else {
        res.status(400).json({ error: "Each item must have either itemId or barcode" }); return;
      }

      const branchCond = branchId ? sql`AND (branch_id = ${branchId} OR branch_id IS NULL)` : sql``;
      const batchesResult = await db.execute(sql`
        SELECT * FROM inv_stock_balance
        WHERE item_id = ${itemInfo.id} AND current_qty > 0 ${branchCond}
        ORDER BY CASE WHEN expiry_date IS NOT NULL THEN 0 ELSE 1 END, COALESCE(expiry_date, '9999-12-31') ASC
      `);
      const batches = (batchesResult as any).rows || [];
      const totalAvail = batches.reduce((s: number, b: any) => s + b.current_qty, 0);
      if (totalAvail < it.qty) { res.status(400).json({ error: `Insufficient stock for ${itemInfo.name} (available: ${totalAvail}, requested: ${it.qty})` }); return; }

      let remaining = it.qty;
      for (const batch of batches) {
        if (remaining <= 0) break;
        const deduct = Math.min(remaining, batch.current_qty);
        remaining -= deduct;

        await db.update(invStockBalanceTable).set({ currentQty: sql`current_qty - ${deduct}`, lastUpdated: new Date() }).where(eq(invStockBalanceTable.id, batch.id));

        const afterBal = await db.select({ total: sql<number>`coalesce(sum(current_qty),0)::int` }).from(invStockBalanceTable).where(eq(invStockBalanceTable.itemId, itemInfo.id));

        ledgerEntries.push({
          itemId: itemInfo.id, branchId: branchId,
          batchNo: batch.batch_no || null, expiryDate: batch.expiry_date || null,
          transactionType: "sale", transactionDate: new Date().toISOString().split("T")[0],
          openingQty: (afterBal[0]?.total ?? 0) + deduct, quantityIn: 0, quantityOut: deduct,
          closingQty: afterBal[0]?.total ?? 0, balanceQty: afterBal[0]?.total ?? 0,
          unitCost: batch.unit_cost || "0",
          totalValue: (deduct * parseFloat(batch.unit_cost || "0")).toFixed(2),
          remarks: `POS Sale ${txnNum} - ${itemInfo.name} (Batch: ${batch.batch_no || "N/A"})`,
          createdBy: cashierId ? String(cashierId) : "pos-system",
        });

        const unitPrice = it.unitPrice ?? parseFloat(batch.unit_cost || "0");
        const gstRate = parseFloat(itemInfo.gst_rate || "0");
        const totalAmt = deduct * unitPrice;
        posItems.push({
          itemId: itemInfo.id, itemName: itemInfo.name, barcode: itemInfo.barcode,
          batchNo: batch.batch_no, quantity: deduct, unitPrice, totalAmount: totalAmt,
          gstRate, gstAmount: totalAmt * gstRate / 100,
        });
      }
    }

    for (const entry of ledgerEntries) {
      await db.insert(invStockLedgerTable).values(entry);
    }

    for (const pos of posItems) {
      await db.execute(sql`
        INSERT INTO inv_pos_transactions (transaction_number, item_id, item_name, barcode, batch_no, quantity,
          unit_price, total_amount, gst_rate, gst_amount, branch_id, cashier_id, payment_mode, stock_deducted)
        VALUES (${txnNum}, ${pos.itemId}, ${pos.itemName}, ${pos.barcode}, ${pos.batchNo}, ${pos.quantity},
          ${pos.unitPrice}, ${pos.totalAmount}, ${pos.gstRate}, ${pos.gstAmount},
          ${branchId || null}, ${cashierId || null}, ${paymentMode}, true)
      `);
    }

    const totalAmount = posItems.reduce((s, p) => s + p.totalAmount, 0);
    const totalGst = posItems.reduce((s, p) => s + p.gstAmount, 0);
    res.status(201).json({
      success: true, transactionNumber: txnNum,
      items: posItems, totalItems: posItems.length,
      totalAmount: totalAmount.toFixed(2), totalGst: totalGst.toFixed(2),
      grandTotal: (totalAmount + totalGst).toFixed(2),
    });
  } catch (err) { dbError(res, err); }
});

// HOOK 5: Barcode/RFID Scanner — Item lookup by barcode
router.get("/inventory/integration/barcode-lookup", async (req, res) => {
  const { code } = req.query;
  if (!code) { res.status(400).json({ error: "Barcode/code is required" }); return; }
  try {
    const result = await db.execute(sql`
      SELECT i.id, i.item_code, i.name, i.barcode, i.hsn_code, i.gst_rate, i.unit_of_measure,
        i.item_type, i.reorder_level, i.min_level, i.max_level,
        c.name as category_name,
        COALESCE((SELECT SUM(sb.current_qty) FROM inv_stock_balance sb WHERE sb.item_id = i.id), 0)::int as total_stock,
        (SELECT json_agg(batch_row ORDER BY batch_row->>'expiryDate' ASC NULLS LAST)
         FROM (
           SELECT json_build_object(
             'batchNo', sb.batch_no, 'expiryDate', sb.expiry_date, 'qty', sb.current_qty,
             'unitCost', sb.unit_cost, 'branchId', sb.branch_id
           ) as batch_row
           FROM inv_stock_balance sb WHERE sb.item_id = i.id AND sb.current_qty > 0
         ) sub
        ) as batches
      FROM inv_items i
      LEFT JOIN inv_categories c ON c.id = i.category_id
      WHERE (i.barcode = ${code} OR i.item_code = ${code}) AND i.is_active = true
      LIMIT 1
    `);
    const item = (result as any).rows?.[0];
    if (!item) { res.status(404).json({ error: "Item not found for barcode/code: " + code }); return; }
    res.json(item);
  } catch (err) { dbError(res, err); }
});

// HOOK 5b: Barcode — Bulk lookup (for scanner batch mode)
router.post("/inventory/integration/barcode-lookup-bulk", async (req, res) => {
  const body = z.object({ codes: z.array(z.string()).min(1).max(100) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const codes = body.data.codes;
    const codeConditions = codes.map(c => sql`i.barcode = ${c} OR i.item_code = ${c}`);
    const result = await db.execute(sql`
      SELECT i.id, i.item_code, i.name, i.barcode, i.hsn_code, i.gst_rate, i.unit_of_measure,
        c.name as category_name,
        COALESCE((SELECT SUM(sb.current_qty) FROM inv_stock_balance sb WHERE sb.item_id = i.id), 0)::int as total_stock
      FROM inv_items i
      LEFT JOIN inv_categories c ON c.id = i.category_id
      WHERE (${sql.join(codeConditions, sql` OR `)}) AND i.is_active = true
    `);
    const found = (result as any).rows || [];
    const notFound = codes.filter(c => !found.some((r: any) => r.barcode === c || r.item_code === c));
    res.json({ found, notFound });
  } catch (err) { dbError(res, err); }
});

// HOOK 5c: Barcode — Update/assign barcode to item
router.put("/inventory/integration/barcode-assign/:itemId", async (req, res) => {
  const itemId = parseInt(req.params.itemId);
  const body = z.object({ barcode: z.string().min(1).max(50) }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const dupCheck = await db.execute(sql`SELECT id FROM inv_items WHERE barcode = ${body.data.barcode} AND id != ${itemId}`);
    if (((dupCheck as any).rows || []).length > 0) { res.status(409).json({ error: "Barcode already assigned to another item" }); return; }

    await db.execute(sql`UPDATE inv_items SET barcode = ${body.data.barcode} WHERE id = ${itemId}`);
    res.json({ success: true, itemId, barcode: body.data.barcode });
  } catch (err) { dbError(res, err); }
});

// HSN-wise item master summary (for reference)
router.get("/inventory/gst/hsn-items", async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT i.id, i.item_code, i.name, i.hsn_code, i.gst_rate,
        i.item_type, i.unit_of_measure, c.name as category_name,
        CASE WHEN i.hsn_code IS NULL OR i.hsn_code = '' THEN false ELSE true END as hsn_mapped
      FROM inv_items i
      LEFT JOIN inv_categories c ON c.id = i.category_id
      WHERE i.is_active = true
      ORDER BY i.hsn_code NULLS LAST, i.name
    `);
    const allRows = (rows as any).rows || [];
    const mapped = allRows.filter((r: any) => r.hsn_mapped).length;
    const unmapped = allRows.filter((r: any) => !r.hsn_mapped).length;
    res.json({ rows: allRows, summary: { total: allRows.length, mapped, unmapped } });
  } catch (err) { dbError(res, err); }
});

// ══════════════════════════════════════════════════════════════════════
// RATE CONTRACTS & TENDER MANAGEMENT
// ══════════════════════════════════════════════════════════════════════

router.get("/inventory/rate-contracts", async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT rc.*, v.name as vendor_name, i.name as item_name, i.item_code,
        i.unit_of_measure, i.hsn_code as item_hsn
      FROM inv_rate_contracts rc
      JOIN inv_vendors v ON v.id = rc.vendor_id
      JOIN inv_items i ON i.id = rc.item_id
      ORDER BY rc.contract_number, i.name
    `);
    const grouped: Record<string, any> = {};
    for (const r of rows.rows as any[]) {
      const key = r.contract_number;
      if (!grouped[key]) {
        grouped[key] = {
          contractNumber: r.contract_number, vendorId: r.vendor_id, vendorName: r.vendor_name,
          title: r.title, validFrom: r.valid_from, validTo: r.valid_to,
          status: r.status, createdBy: r.created_by, approvedBy: r.approved_by,
          approvedAt: r.approved_at, createdAt: r.created_at, items: [],
        };
      }
      grouped[key].items.push({
        id: r.id, itemId: r.item_id, itemName: r.item_name, itemCode: r.item_code,
        contractRate: r.contract_rate, gstRate: r.gst_rate, unitOfMeasure: r.unit_of_measure,
        minOrderQty: r.min_order_qty, maxOrderQty: r.max_order_qty,
      });
    }
    res.json(Object.values(grouped));
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/rate-contracts", async (req, res) => {
  const body = z.object({
    vendorId: z.number(),
    title: z.string().optional(),
    validFrom: z.string(),
    validTo: z.string(),
    termsConditions: z.string().optional(),
    createdBy: z.string().optional(),
    items: z.array(z.object({
      itemId: z.number(),
      contractRate: z.string(),
      gstRate: z.string().optional(),
      minOrderQty: z.number().optional(),
      maxOrderQty: z.number().optional(),
    })).min(1),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { vendorId, title, validFrom, validTo, termsConditions, createdBy, items } = body.data;
    const cnRes = await db.execute(sql`SELECT coalesce(max(id),0)+1 as next FROM inv_rate_contracts`);
    const seq = (cnRes.rows[0] as any).next;
    const contractNumber = `ARC-${new Date().getFullYear()}-${String(seq).padStart(4, "0")}`;
    for (const it of items) {
      await db.execute(sql`
        INSERT INTO inv_rate_contracts (contract_number, vendor_id, item_id, contract_rate, gst_rate,
          min_order_qty, max_order_qty, valid_from, valid_to, status, title, terms_conditions, created_by)
        VALUES (${contractNumber}, ${vendorId}, ${it.itemId}, ${it.contractRate}, ${it.gstRate || "18"},
          ${it.minOrderQty || 1}, ${it.maxOrderQty || null}, ${validFrom}, ${validTo}, 'draft', ${title || null},
          ${termsConditions || null}, ${createdBy || null})
      `);
    }
    res.json({ success: true, contractNumber, itemCount: items.length });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/rate-contracts/:contractNumber/activate", async (req, res) => {
  try {
    const { contractNumber } = req.params;
    const { approvedBy } = req.body || {};
    await db.execute(sql`
      UPDATE inv_rate_contracts SET status = 'active', approved_by = ${approvedBy || null}, approved_at = now()
      WHERE contract_number = ${contractNumber} AND status = 'draft'
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/rate-contracts/:contractNumber/terminate", async (req, res) => {
  try {
    const { contractNumber } = req.params;
    await db.execute(sql`
      UPDATE inv_rate_contracts SET status = 'terminated' WHERE contract_number = ${contractNumber}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/rate-contracts/lookup/:itemId", async (req, res) => {
  try {
    const itemId = parseInt(req.params.itemId);
    const vendorId = req.query.vendorId ? parseInt(req.query.vendorId as string) : undefined;
    const conds = [sql`rc.item_id = ${itemId}`, sql`rc.status = 'active'`, sql`rc.valid_from <= CURRENT_DATE`, sql`rc.valid_to >= CURRENT_DATE`];
    if (vendorId) conds.push(sql`rc.vendor_id = ${vendorId}`);
    const rows = await db.execute(sql`
      SELECT rc.contract_number, rc.contract_rate, rc.gst_rate, rc.valid_to, rc.max_order_qty,
        v.name as vendor_name, v.id as vendor_id
      FROM inv_rate_contracts rc
      JOIN inv_vendors v ON v.id = rc.vendor_id
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY rc.contract_rate ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/rate-contracts/expiry-alerts", async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT DISTINCT rc.contract_number, rc.valid_to, rc.vendor_id, v.name as vendor_name,
        rc.title, rc.status,
        (rc.valid_to::date - CURRENT_DATE) as days_to_expiry,
        count(*) OVER (PARTITION BY rc.contract_number) as item_count
      FROM inv_rate_contracts rc
      JOIN inv_vendors v ON v.id = rc.vendor_id
      WHERE rc.status = 'active' AND rc.valid_to <= (CURRENT_DATE + 30)
      ORDER BY rc.valid_to ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/rate-contracts/report", async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT rc.contract_number, rc.valid_from, rc.valid_to, rc.status, rc.title,
        v.name as vendor_name, i.name as item_name, i.item_code,
        rc.contract_rate, rc.gst_rate, i.unit_of_measure,
        rc.min_order_qty, rc.max_order_qty,
        (rc.valid_to::date - CURRENT_DATE) as days_remaining
      FROM inv_rate_contracts rc
      JOIN inv_vendors v ON v.id = rc.vendor_id
      JOIN inv_items i ON i.id = rc.item_id
      WHERE rc.status IN ('active', 'draft')
      ORDER BY i.name, rc.contract_rate ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/quotations", async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT q.*,
        (SELECT count(*) FROM inv_quotation_responses qr WHERE qr.quotation_id = q.id) as response_count,
        (SELECT count(*) FROM inv_quotation_responses qr WHERE qr.quotation_id = q.id AND qr.status = 'submitted') as submitted_count
      FROM inv_quotations q ORDER BY q.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/quotations/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const qRes = await db.execute(sql`SELECT * FROM inv_quotations WHERE id = ${id}`);
    if (!qRes.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    const rfq = qRes.rows[0] as any;
    const responses = await db.execute(sql`
      SELECT qr.*, v.name as vendor_name FROM inv_quotation_responses qr
      JOIN inv_vendors v ON v.id = qr.vendor_id WHERE qr.quotation_id = ${id}
      ORDER BY qr.total_amount ASC
    `);
    const cs = await db.execute(sql`
      SELECT cs.*, v.name as l1_vendor_name FROM inv_comparative_statements cs
      LEFT JOIN inv_vendors v ON v.id = cs.l1_vendor_id WHERE cs.quotation_id = ${id}
      ORDER BY cs.created_at DESC LIMIT 1
    `);
    res.json({ ...rfq, responses: responses.rows, comparativeStatement: cs.rows[0] || null });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/quotations", async (req, res) => {
  const body = z.object({
    title: z.string().min(1),
    items: z.array(z.object({ itemId: z.number(), itemName: z.string(), quantity: z.number(), unitOfMeasure: z.string().optional() })).min(1),
    invitedVendors: z.array(z.number()).min(1),
    submissionDeadline: z.string().optional(),
    remarks: z.string().optional(),
    createdBy: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { title, items, invitedVendors, submissionDeadline, remarks, createdBy } = body.data;
    const seqRes = await db.execute(sql`SELECT coalesce(max(id),0)+1 as next FROM inv_quotations`);
    const seq = (seqRes.rows[0] as any).next;
    const rfqNumber = `RFQ-${new Date().getFullYear()}-${String(seq).padStart(4, "0")}`;
    const [rfq] = await db.insert(invQuotationsTable).values({
      rfqNumber, title, items: JSON.stringify(items), invitedVendors: JSON.stringify(invitedVendors),
      submissionDeadline: submissionDeadline || null, remarks: remarks || null, createdBy: createdBy || null,
    }).returning();
    for (const vendorId of invitedVendors) {
      await db.insert(invQuotationResponsesTable).values({
        quotationId: rfq.id, vendorId, items: JSON.stringify([]), status: "pending",
      });
    }
    res.json({ success: true, id: rfq.id, rfqNumber });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/quotations/:id/send", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    await db.update(invQuotationsTable).set({ status: "sent" }).where(eq(invQuotationsTable.id, id));
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/quotations/:id/close", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    await db.update(invQuotationsTable).set({ status: "closed" }).where(eq(invQuotationsTable.id, id));
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/quotation-responses/:id", async (req, res) => {
  const body = z.object({
    items: z.array(z.object({ itemId: z.number(), quotedRate: z.string(), remarks: z.string().optional() })),
    remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { items, remarks } = body.data;
    const respRow = await db.execute(sql`SELECT quotation_id FROM inv_quotation_responses WHERE id = ${id}`);
    if (!respRow.rows[0]) { res.status(404).json({ error: "Response not found" }); return; }
    const qRow = await db.execute(sql`SELECT items FROM inv_quotations WHERE id = ${(respRow.rows[0] as any).quotation_id}`);
    const rfqItems = qRow.rows[0] ? (typeof (qRow.rows[0] as any).items === "string" ? JSON.parse((qRow.rows[0] as any).items) : (qRow.rows[0] as any).items) : [];
    const totalAmount = items.reduce((s, i) => {
      const rfqItem = rfqItems.find((ri: any) => ri.itemId === i.itemId);
      const qty = rfqItem?.quantity || 1;
      return s + qty * parseFloat(i.quotedRate || "0");
    }, 0);
    await db.update(invQuotationResponsesTable).set({
      items: JSON.stringify(items), totalAmount: String(totalAmount),
      submittedAt: new Date(), status: "submitted", remarks: remarks || null,
    }).where(eq(invQuotationResponsesTable.id, id));
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/quotations/:id/generate-cs", async (req, res) => {
  try {
    const quotationId = parseInt(req.params.id);
    const { generatedBy } = req.body || {};
    const qRes = await db.execute(sql`SELECT * FROM inv_quotations WHERE id = ${quotationId}`);
    if (!qRes.rows[0]) { res.status(404).json({ error: "RFQ not found" }); return; }
    const rfq = qRes.rows[0] as any;
    const rfqItems = typeof rfq.items === "string" ? JSON.parse(rfq.items) : rfq.items;
    const responses = await db.execute(sql`
      SELECT qr.*, v.name as vendor_name FROM inv_quotation_responses qr
      JOIN inv_vendors v ON v.id = qr.vendor_id
      WHERE qr.quotation_id = ${quotationId} AND qr.status = 'submitted'
    `);
    if (responses.rows.length === 0) { res.status(400).json({ error: "No submitted responses" }); return; }
    const itemComparisons: any[] = [];
    for (const rfqItem of rfqItems) {
      const vendorQuotes: any[] = [];
      for (const resp of responses.rows as any[]) {
        const respItems = typeof resp.items === "string" ? JSON.parse(resp.items) : resp.items;
        const quote = respItems.find((ri: any) => ri.itemId === rfqItem.itemId);
        if (quote) {
          vendorQuotes.push({
            vendorId: resp.vendor_id, vendorName: resp.vendor_name,
            quotedRate: parseFloat(quote.quotedRate), remarks: quote.remarks || "",
          });
        }
      }
      vendorQuotes.sort((a, b) => a.quotedRate - b.quotedRate);
      vendorQuotes.forEach((vq, idx) => { vq.rank = idx + 1; vq.rankLabel = idx === 0 ? "L1" : idx === 1 ? "L2" : `L${idx + 1}`; });
      itemComparisons.push({
        itemId: rfqItem.itemId, itemName: rfqItem.itemName, quantity: rfqItem.quantity,
        vendorQuotes, l1VendorId: vendorQuotes[0]?.vendorId, l1Rate: vendorQuotes[0]?.quotedRate,
      });
    }
    const l1Counts: Record<number, number> = {};
    itemComparisons.forEach(ic => { if (ic.l1VendorId) l1Counts[ic.l1VendorId] = (l1Counts[ic.l1VendorId] || 0) + 1; });
    const overallL1 = Object.entries(l1Counts).sort((a, b) => b[1] - a[1])[0];
    const l1VendorId = overallL1 ? parseInt(overallL1[0]) : null;
    const [cs] = await db.insert(invComparativeStatementsTable).values({
      quotationId, generatedBy: generatedBy || null, l1VendorId,
      csData: JSON.stringify({ items: itemComparisons, generatedAt: new Date().toISOString() }),
    }).returning();
    res.json({ success: true, csId: cs.id, l1VendorId, itemComparisons });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/quotations/:id/award", async (req, res) => {
  const body = z.object({
    vendorId: z.number(),
    approvedBy: z.string().optional(),
    convertTo: z.enum(["rate_contract", "po"]).default("rate_contract"),
    validFrom: z.string().optional(),
    validTo: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const quotationId = parseInt(req.params.id);
    if (isNaN(quotationId)) { res.status(400).json({ error: "Invalid quotation ID" }); return; }
    const { vendorId, approvedBy, convertTo, validFrom, validTo } = body.data;
    const qRes = await db.execute(sql`SELECT * FROM inv_quotations WHERE id = ${quotationId}`);
    const rfq = qRes.rows[0] as any;
    if (!rfq) { res.status(404).json({ error: "Quotation not found" }); return; }
    if (rfq.status === "awarded") { res.status(400).json({ error: "Already awarded" }); return; }
    const rfqItems = typeof rfq.items === "string" ? JSON.parse(rfq.items) : rfq.items;
    const respRes = await db.execute(sql`
      SELECT * FROM inv_quotation_responses WHERE quotation_id = ${quotationId} AND vendor_id = ${vendorId} AND status = 'submitted'
    `);
    const resp = respRes.rows[0] as any;
    if (!resp) { res.status(400).json({ error: "No submitted response from this vendor" }); return; }
    await db.update(invQuotationsTable).set({ status: "awarded" }).where(eq(invQuotationsTable.id, quotationId));
    const respItems = typeof resp.items === "string" ? JSON.parse(resp.items) : resp.items;
    await db.execute(sql`
      UPDATE inv_quotation_responses SET status = 'shortlisted' WHERE id = ${resp.id}
    `);
    const otherConds = [sql`quotation_id = ${quotationId}`, sql`vendor_id != ${vendorId}`, sql`status = 'submitted'`];
    await db.execute(sql`
      UPDATE inv_quotation_responses SET status = 'rejected' WHERE ${sql.join(otherConds, sql` AND `)}
    `);
    if (convertTo === "rate_contract") {
      const seqRes = await db.execute(sql`SELECT coalesce(max(id),0)+1 as next FROM inv_rate_contracts`);
      const seq = (seqRes.rows[0] as any).next;
      const cn = `ARC-${new Date().getFullYear()}-${String(seq).padStart(4, "0")}`;
      const vf = validFrom || new Date().toISOString().split("T")[0];
      const vt = validTo || new Date(Date.now() + 365 * 86400000).toISOString().split("T")[0];
      for (const ri of respItems) {
        const rfqItem = rfqItems.find((i: any) => i.itemId === ri.itemId);
        await db.execute(sql`
          INSERT INTO inv_rate_contracts (contract_number, vendor_id, item_id, contract_rate, gst_rate,
            valid_from, valid_to, status, title, created_by, approved_by, approved_at)
          VALUES (${cn}, ${vendorId}, ${ri.itemId}, ${ri.quotedRate}, '18',
            ${vf}, ${vt}, 'active', ${`From RFQ: ${rfq.rfq_number}`},
            ${rfq.created_by || null}, ${approvedBy || null}, now())
        `);
      }
      res.json({ success: true, convertedTo: "rate_contract", contractNumber: cn });
    } else {
      const seqRes = await db.execute(sql`SELECT coalesce(max(id),0)+1 as next FROM inv_purchase_orders`);
      const seq = (seqRes.rows[0] as any).next;
      const poNum = `PO-${new Date().getFullYear()}-${String(seq).padStart(5, "0")}`;
      let totalAmt = 0, gstAmt = 0;
      for (const ri of respItems) {
        const rfqItem = rfqItems.find((i: any) => i.itemId === ri.itemId);
        const qty = rfqItem?.quantity || 1;
        const rate = parseFloat(ri.quotedRate);
        const lineTotal = qty * rate;
        const gst = lineTotal * 0.18;
        totalAmt += lineTotal;
        gstAmt += gst;
      }
      const [po] = await db.insert(invPurchaseOrdersTable).values({
        poNumber: poNum, vendorId, orderDate: new Date().toISOString().split("T")[0],
        status: "draft", totalAmount: String(totalAmt), gstAmount: String(gstAmt),
        grandTotal: String(totalAmt + gstAmt), remarks: `From RFQ: ${rfq.rfq_number}`,
        createdBy: approvedBy || null,
      }).returning();
      for (const ri of respItems) {
        const rfqItem = rfqItems.find((i: any) => i.itemId === ri.itemId);
        const qty = rfqItem?.quantity || 1;
        const rate = parseFloat(ri.quotedRate);
        const lineGst = qty * rate * 0.18;
        await db.insert(invPoItemsTable).values({
          poId: po.id, itemId: ri.itemId, quantity: qty, unitRate: ri.quotedRate,
          gstRate: "18", gstAmount: String(lineGst), totalAmount: String(qty * rate + lineGst),
          receivedQty: 0, pendingQty: qty,
        });
      }
      res.json({ success: true, convertedTo: "po", poNumber: poNum, poId: po.id });
    }
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/comparative-statements/:id/approve", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { approvedBy } = req.body || {};
    await db.execute(sql`
      UPDATE inv_comparative_statements SET approved_by = ${approvedBy || null}, approved_at = now()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

// ─── Physical Stock Count / Stocktaking ───

router.get("/inventory/stock-counts", async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT sc.*,
        b.name as branch_name,
        (SELECT count(*) FROM stock_count_sheets WHERE schedule_id = sc.id) as total_items,
        (SELECT count(*) FROM stock_count_sheets WHERE schedule_id = sc.id AND counted_qty IS NOT NULL) as counted_items,
        (SELECT count(*) FROM stock_count_sheets WHERE schedule_id = sc.id AND variance_qty != 0 AND counted_qty IS NOT NULL) as variance_items,
        a.status as approval_status
      FROM stock_count_schedules sc
      LEFT JOIN auth_branches b ON b.id = sc.branch_id
      LEFT JOIN stock_count_approvals a ON a.schedule_id = sc.id
      ORDER BY sc.scheduled_date DESC, sc.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/stock-counts/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const schedRes = await db.execute(sql`
      SELECT sc.*, b.name as branch_name
      FROM stock_count_schedules sc
      LEFT JOIN auth_branches b ON b.id = sc.branch_id
      WHERE sc.id = ${id}
    `);
    if (!schedRes.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    const sheetsRes = await db.execute(sql`
      SELECT cs.*, i.name as item_name, i.item_code, i.unit_of_measure, i.item_type, i.barcode
      FROM stock_count_sheets cs
      JOIN inv_items i ON i.id = cs.item_id
      WHERE cs.schedule_id = ${id}
      ORDER BY i.name, cs.batch_no
    `);
    const approvalRes = await db.execute(sql`
      SELECT * FROM stock_count_approvals WHERE schedule_id = ${id}
    `);
    res.json({
      schedule: schedRes.rows[0],
      sheets: sheetsRes.rows,
      approval: approvalRes.rows[0] || null,
    });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/stock-counts", async (req, res) => {
  const body = z.object({
    branchId: z.number().optional(),
    countType: z.enum(["full", "cycle", "spot"]),
    abcClass: z.enum(["A", "B", "C", "all"]).default("all"),
    scheduledDate: z.string(),
    title: z.string().optional(),
    remarks: z.string().optional(),
    createdBy: z.string().optional(),
    spotItemIds: z.array(z.number()).optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    // Branch-scoped users are pinned to their JWT branch; admins may pass body.branchId.
    const branchId = requireUserBranchId(req, res, body.data.branchId);
    if (branchId === null) return;
    const { countType, abcClass, scheduledDate, title, remarks, createdBy, spotItemIds } = body.data;
    const schedRes = await db.execute(sql`
      INSERT INTO stock_count_schedules (branch_id, count_type, abc_class, scheduled_date, title, remarks, created_by)
      VALUES (${branchId}, ${countType}, ${abcClass}, ${scheduledDate}, ${title || null}, ${remarks || null}, ${createdBy || null})
      RETURNING *
    `);
    const schedId = (schedRes.rows[0] as any).id;

    let itemFilter = sql`1=1`;
    if (countType === "spot" && spotItemIds && spotItemIds.length > 0) {
      const idConds = spotItemIds.map(id => sql`sb.item_id = ${id}`);
      itemFilter = sql`(${sql.join(idConds, sql` OR `)})`;
    } else if (countType === "cycle" && abcClass !== "all") {
      const classMap: Record<string, string[]> = {
        A: ["medicine", "surgical"],
        B: ["consumable", "implant"],
        C: ["equipment", "linen", "general"],
      };
      const types = classMap[abcClass] || [];
      if (types.length > 0) {
        const typeConds = types.map(t => sql`i.item_type = ${t}`);
        itemFilter = sql`(${sql.join(typeConds, sql` OR `)})`;
      }
    }

    const branchFilter = branchId ? sql`sb.branch_id = ${branchId}` : sql`1=1`;

    await db.execute(sql`
      INSERT INTO stock_count_sheets (schedule_id, item_id, batch_no, expiry_date, system_qty, unit_cost)
      SELECT ${schedId}, sb.item_id, sb.batch_no, sb.expiry_date, sb.current_qty, coalesce(sb.unit_cost, 0)
      FROM inv_stock_balance sb
      JOIN inv_items i ON i.id = sb.item_id
      WHERE sb.current_qty > 0 AND ${branchFilter} AND ${itemFilter}
      ORDER BY i.name, sb.batch_no
    `);

    res.status(201).json({ success: true, id: schedId });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/stock-counts/:id/start", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const check = await db.execute(sql`SELECT status, branch_id FROM stock_count_schedules WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    if ((check.rows[0] as any).status !== "scheduled") { res.status(400).json({ error: "Can only start a scheduled count" }); return; }
    await db.execute(sql`
      UPDATE stock_count_schedules SET status = 'in_progress', started_at = now() WHERE id = ${id}
    `);
    await db.execute(sql`UPDATE stock_count_sheets SET locked = true WHERE schedule_id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/stock-counts/:id/cancel", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const cur = await db.execute(sql`SELECT branch_id FROM stock_count_schedules WHERE id = ${id}`);
    if (!cur.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (cur.rows[0] as any).branch_id, { allowNull: true })) return;
    await db.execute(sql`
      UPDATE stock_count_schedules SET status = 'cancelled' WHERE id = ${id} AND status IN ('scheduled','in_progress')
    `);
    await db.execute(sql`UPDATE stock_count_sheets SET locked = false WHERE schedule_id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/stock-count-sheets/:id", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    countedQty: z.number(),
    countedBy: z.string().optional(),
    remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const { countedQty, countedBy, remarks } = body.data;
    const sheetRes = await db.execute(sql`
      SELECT s.*, sc.status as schedule_status, sc.branch_id as schedule_branch_id FROM stock_count_sheets s
      JOIN stock_count_schedules sc ON sc.id = s.schedule_id WHERE s.id = ${id}
    `);
    if (!sheetRes.rows[0]) { res.status(404).json({ error: "Sheet not found" }); return; }
    const sheet = sheetRes.rows[0] as any;
    if (!assertBranchAllowed(req, res, sheet.schedule_branch_id, { allowNull: true })) return;
    if (sheet.schedule_status !== "in_progress") { res.status(400).json({ error: "Count is not in progress" }); return; }
    const systemQty = parseFloat(sheet.system_qty);
    const varianceQty = systemQty - countedQty;
    const variancePct = systemQty > 0 ? (Math.abs(varianceQty) / systemQty) * 100 : (countedQty > 0 ? 100 : 0);
    const varianceValue = varianceQty * parseFloat(sheet.unit_cost || "0");
    await db.execute(sql`
      UPDATE stock_count_sheets SET
        counted_qty = ${countedQty}, variance_qty = ${varianceQty},
        variance_pct = ${variancePct.toFixed(2)}, variance_value = ${varianceValue.toFixed(2)},
        counted_by = ${countedBy || null}, counted_at = now(),
        remarks = ${remarks || null}
      WHERE id = ${id}
    `);
    res.json({ success: true, varianceQty, variancePct: variancePct.toFixed(2), varianceValue: varianceValue.toFixed(2) });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/stock-count-sheets/batch", async (req, res) => {
  const body = z.object({
    entries: z.array(z.object({
      sheetId: z.number(),
      countedQty: z.number(),
      countedBy: z.string().optional(),
      remarks: z.string().optional(),
    })),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const isAdmin = (req as any).user?.role === "org_admin" || (req as any).user?.role === "super_admin";
    const scope = (req as any).allowedBranchIds as number[] | null | undefined;
    for (const entry of body.data.entries) {
      const sheetRes = await db.execute(sql`
        SELECT s.*, sc.status as schedule_status, sc.branch_id as schedule_branch_id FROM stock_count_sheets s
        JOIN stock_count_schedules sc ON sc.id = s.schedule_id WHERE s.id = ${entry.sheetId}
      `);
      if (!sheetRes.rows[0]) continue;
      const sheet = sheetRes.rows[0] as any;
      // Skip out-of-scope sheets silently — batch updates must not leak data
      // about other branches by mutating them.
      if (!isAdmin) {
        const sb = sheet.schedule_branch_id;
        if (sb != null) {
          if (scope === undefined) continue;
          if (scope === null) {
            // all-branches override (rare for non-admin); allow
          } else if (!scope.includes(Number(sb))) {
            continue;
          }
        }
      }
      if (sheet.schedule_status !== "in_progress") continue;
      const systemQty = parseFloat(sheet.system_qty);
      const varianceQty = systemQty - entry.countedQty;
      const variancePct = systemQty > 0 ? (Math.abs(varianceQty) / systemQty) * 100 : (entry.countedQty > 0 ? 100 : 0);
      const varianceValue = varianceQty * parseFloat(sheet.unit_cost || "0");
      await db.execute(sql`
        UPDATE stock_count_sheets SET
          counted_qty = ${entry.countedQty}, variance_qty = ${varianceQty},
          variance_pct = ${variancePct.toFixed(2)}, variance_value = ${varianceValue.toFixed(2)},
          counted_by = ${entry.countedBy || null}, counted_at = now(),
          remarks = ${entry.remarks || null}
        WHERE id = ${entry.sheetId}
      `);
    }
    res.json({ success: true, count: body.data.entries.length });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/stock-counts/entry", async (req, res) => {
  const body = z.object({
    scheduleId: z.number(),
    itemId: z.number(),
    physicalQty: z.number(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const check = await db.execute(sql`SELECT status, branch_id FROM stock_count_schedules WHERE id = ${body.data.scheduleId}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Count not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    if (!["in_progress", "open"].includes((check.rows[0] as any).status)) {
      res.status(400).json({ error: "Count must be in progress" }); return;
    }
    const sheet = await db.execute(sql`
      SELECT s.id, s.system_qty, s.unit_cost FROM stock_count_sheets s
      WHERE s.schedule_id = ${body.data.scheduleId} AND s.item_id = ${body.data.itemId}
      LIMIT 1
    `);
    if (!sheet.rows[0]) {
      res.status(404).json({ error: "Item not found in count sheet" }); return;
    }
    const s = sheet.rows[0] as any;
    const systemQty = parseFloat(s.system_qty);
    const varianceQty = systemQty - body.data.physicalQty;
    const variancePct = systemQty > 0 ? (Math.abs(varianceQty) / systemQty) * 100 : (body.data.physicalQty > 0 ? 100 : 0);
    const varianceValue = varianceQty * parseFloat(s.unit_cost || "0");
    await db.execute(sql`
      UPDATE stock_count_sheets SET
        counted_qty = ${body.data.physicalQty}, variance_qty = ${varianceQty},
        variance_pct = ${variancePct.toFixed(2)}, variance_value = ${varianceValue.toFixed(2)},
        counted_at = now()
      WHERE id = ${s.id}
    `);
    res.json({ success: true, sheetId: s.id, varianceQty });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/stock-counts/:id/submit", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const check = await db.execute(sql`SELECT status, branch_id FROM stock_count_schedules WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    if ((check.rows[0] as any).status !== "in_progress") {
      res.status(400).json({ error: "Count must be in progress to submit" }); return;
    }
    const uncounted = await db.execute(sql`
      SELECT count(*) as cnt FROM stock_count_sheets WHERE schedule_id = ${id} AND counted_qty IS NULL
    `);
    if (parseInt((uncounted.rows[0] as any).cnt) > 0) {
      res.status(400).json({ error: `${(uncounted.rows[0] as any).cnt} items not yet counted` }); return;
    }
    await db.execute(sql`
      INSERT INTO stock_count_approvals (schedule_id, reviewed_by, status)
      VALUES (${id}, ${req.body.submittedBy || null}, 'pending')
      ON CONFLICT (schedule_id) DO UPDATE SET status = 'pending', reviewed_by = ${req.body.submittedBy || null}, approved_at = NULL, remarks = NULL
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/stock-counts/:id/approve", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  const { approvedBy, remarks, action } = req.body || {};
  try {
    const schedCheck0 = await db.execute(sql`SELECT branch_id FROM stock_count_schedules WHERE id = ${id}`);
    if (!schedCheck0.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (schedCheck0.rows[0] as any).branch_id, { allowNull: true })) return;

    if (action === "reject") {
      await db.execute(sql`
        UPDATE stock_count_approvals SET status = 'rejected', remarks = ${remarks || null}, approved_at = now()
        WHERE schedule_id = ${id}
      `);
      await db.execute(sql`UPDATE stock_count_schedules SET status = 'scheduled' WHERE id = ${id}`);
      await db.execute(sql`
        UPDATE stock_count_sheets SET counted_qty = NULL, variance_qty = NULL, variance_pct = NULL,
          variance_value = NULL, counted_by = NULL, counted_at = NULL, locked = false
        WHERE schedule_id = ${id}
      `);
      res.json({ success: true, action: "rejected" });
      return;
    }

    const approvalCheck = await db.execute(sql`SELECT status FROM stock_count_approvals WHERE schedule_id = ${id}`);
    if (!approvalCheck.rows[0] || (approvalCheck.rows[0] as any).status !== "pending") {
      res.status(400).json({ error: "No pending approval to process" }); return;
    }

    const schedCheck = await db.execute(sql`SELECT branch_id FROM stock_count_schedules WHERE id = ${id}`);
    const countBranchId = (schedCheck.rows[0] as any)?.branch_id;

    const sheets = await db.execute(sql`
      SELECT * FROM stock_count_sheets WHERE schedule_id = ${id} AND variance_qty != 0 AND counted_qty IS NOT NULL
    `);
    const adjustmentIds: number[] = [];
    for (const sheet of sheets.rows as any[]) {
      const adjType = parseFloat(sheet.variance_qty) > 0 ? "shortage" : "excess";
      const adjQty = Math.abs(parseFloat(sheet.variance_qty));
      const openingQty = parseFloat(sheet.system_qty);
      const closingQty = parseFloat(sheet.counted_qty);
      const seqRes = await db.execute(sql`SELECT coalesce(max(id),0)+1 as next FROM inv_stock_adjustments`);
      const seq = (seqRes.rows[0] as any).next;
      const adjNum = `ADJ-SC-${new Date().getFullYear()}-${String(seq).padStart(5, "0")}`;
      const adjRes = await db.execute(sql`
        INSERT INTO inv_stock_adjustments (adjustment_number, item_id, branch_id, batch_no, adjustment_type, adjustment_qty,
          opening_qty, closing_qty, reason_code, reason_detail, adjusted_by, authorized_by, adjustment_date, status, approved_by, approved_at, created_at)
        VALUES (${adjNum}, ${sheet.item_id}, ${countBranchId || null}, ${sheet.batch_no || null},
          ${adjType}, ${adjQty}, ${openingQty}, ${closingQty},
          'stock_count', ${"Stock count variance - Schedule #" + id},
          ${approvedBy || null}, ${approvedBy || null}, now(), 'approved', ${approvedBy || null}, now(), now())
        RETURNING id
      `);
      if (adjRes.rows[0]) adjustmentIds.push((adjRes.rows[0] as any).id);

      const branchCond = countBranchId ? sql`AND branch_id = ${countBranchId}` : sql``;
      if (parseFloat(sheet.variance_qty) > 0) {
        await db.execute(sql`
          UPDATE inv_stock_balance SET current_qty = current_qty - ${adjQty}, last_updated = now()
          WHERE item_id = ${sheet.item_id} AND batch_no IS NOT DISTINCT FROM ${sheet.batch_no || null} ${branchCond}
        `);
      } else {
        await db.execute(sql`
          UPDATE inv_stock_balance SET current_qty = current_qty + ${adjQty}, last_updated = now()
          WHERE item_id = ${sheet.item_id} AND batch_no IS NOT DISTINCT FROM ${sheet.batch_no || null} ${branchCond}
        `);
      }

      const qtyIn = parseFloat(sheet.variance_qty) < 0 ? adjQty : 0;
      const qtyOut = parseFloat(sheet.variance_qty) > 0 ? adjQty : 0;
      const balRes = await db.execute(sql`
        SELECT current_qty FROM inv_stock_balance WHERE item_id = ${sheet.item_id} AND batch_no IS NOT DISTINCT FROM ${sheet.batch_no || null} ${branchCond} LIMIT 1
      `);
      const balQty = balRes.rows[0] ? parseFloat((balRes.rows[0] as any).current_qty) : closingQty;
      await db.execute(sql`
        INSERT INTO inv_stock_ledger (item_id, branch_id, batch_no, expiry_date, transaction_type, transaction_ref_id,
          transaction_date, quantity_in, quantity_out, balance_qty, unit_cost, total_value, remarks, created_by, opening_qty, closing_qty)
        VALUES (${sheet.item_id}, ${countBranchId || null}, ${sheet.batch_no || null}, ${sheet.expiry_date || null},
          'stock_count', ${String(id)}, now(), ${qtyIn}, ${qtyOut}, ${balQty},
          ${parseFloat(sheet.unit_cost || "0")}, ${adjQty * parseFloat(sheet.unit_cost || "0")},
          ${"Stock count adjustment"}, ${approvedBy || null}, ${openingQty}, ${closingQty})
      `);
    }

    await db.execute(sql`
      UPDATE stock_count_approvals SET status = 'approved', approved_by = ${approvedBy || null},
        remarks = ${remarks || null}, approved_at = now(), adjustment_posted = true,
        adjustment_ids = ${JSON.stringify(adjustmentIds)}::jsonb
      WHERE schedule_id = ${id}
    `);
    await db.execute(sql`
      UPDATE stock_count_schedules SET status = 'completed', completed_at = now() WHERE id = ${id}
    `);
    await db.execute(sql`UPDATE stock_count_sheets SET locked = false WHERE schedule_id = ${id}`);

    res.json({ success: true, adjustmentsPosted: adjustmentIds.length, adjustmentIds });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/stock-counts/:id/variance-summary", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const summary = await db.execute(sql`
      SELECT
        count(*) as total_items,
        count(*) FILTER (WHERE counted_qty IS NOT NULL) as counted_items,
        count(*) FILTER (WHERE variance_qty != 0 AND counted_qty IS NOT NULL) as variance_items,
        count(*) FILTER (WHERE variance_pct > 2 AND counted_qty IS NOT NULL) as high_variance_items,
        coalesce(sum(ABS(variance_value)) FILTER (WHERE variance_qty > 0 AND counted_qty IS NOT NULL), 0) as total_shortage_value,
        coalesce(sum(ABS(variance_value)) FILTER (WHERE variance_qty < 0 AND counted_qty IS NOT NULL), 0) as total_excess_value,
        coalesce(sum(ABS(variance_value)) FILTER (WHERE counted_qty IS NOT NULL), 0) as total_variance_value
      FROM stock_count_sheets
      WHERE schedule_id = ${id}
    `);
    res.json(summary.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/stock-counts/item-history/:itemId", async (req, res) => {
  const itemId = parseInt(req.params.itemId);
  if (isNaN(itemId)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.execute(sql`
      SELECT cs.*, sc.scheduled_date, sc.count_type, sc.title as schedule_title,
        sc.status as schedule_status
      FROM stock_count_sheets cs
      JOIN stock_count_schedules sc ON sc.id = cs.schedule_id
      WHERE cs.item_id = ${itemId}
      ORDER BY sc.scheduled_date DESC
      LIMIT 20
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/stock-counts/barcode-lookup/:code", async (req, res) => {
  const code = req.params.code;
  const scheduleId = req.query.scheduleId ? parseInt(req.query.scheduleId as string) : undefined;
  try {
    if (!scheduleId) { res.status(400).json({ error: "scheduleId required" }); return; }
    const rows = await db.execute(sql`
      SELECT cs.*, i.name as item_name, i.item_code, i.barcode
      FROM stock_count_sheets cs
      JOIN inv_items i ON i.id = cs.item_id
      WHERE cs.schedule_id = ${scheduleId}
        AND (i.barcode = ${code} OR i.item_code = ${code})
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// ===== DEMAND FORECASTING & AUTO-INDENT =====

router.post("/inventory/consumption-history/compute", async (req, res) => {
  try {
    const u = (req as any).user;
    const isAdmin = u?.role === "org_admin" || u?.role === "super_admin";
    let branchId: number | null;
    if (isAdmin) {
      const raw = req.body?.branchId;
      branchId = (raw != null && Number.isFinite(Number(raw))) ? Number(raw) : null;
    } else {
      const b = requireUserBranchId(req, res, req.body?.branchId);
      if (b === null) return;
      branchId = b;
    }
    const { month, year } = req.body || {};
    const m = month || new Date().getMonth(); // previous month (0-indexed gives last month)
    const y = year || (m === 0 ? new Date().getFullYear() - 1 : new Date().getFullYear());
    const pm = m === 0 ? 12 : m;
    const py = m === 0 ? y : y;
    const daysInMonth = new Date(py, pm, 0).getDate();

    const branchCond = branchId ? sql`AND sl.branch_id = ${branchId}` : sql``;
    const issued = await db.execute(sql`
      INSERT INTO consumption_history (branch_id, item_id, period_month, period_year, total_issued_qty, total_issued_value, avg_daily_consumption, computed_at)
      SELECT sl.branch_id, sl.item_id, ${pm}, ${py},
        COALESCE(SUM(sl.quantity_out), 0),
        COALESCE(SUM(sl.quantity_out * sl.unit_cost), 0),
        COALESCE(SUM(sl.quantity_out), 0) / ${daysInMonth},
        now()
      FROM inv_stock_ledger sl
      WHERE sl.transaction_type IN ('issue', 'issuance')
        AND EXTRACT(MONTH FROM sl.transaction_date) = ${pm}
        AND EXTRACT(YEAR FROM sl.transaction_date) = ${py}
        ${branchCond}
      GROUP BY sl.branch_id, sl.item_id
      ON CONFLICT (branch_id, item_id, period_month, period_year)
      DO UPDATE SET total_issued_qty = EXCLUDED.total_issued_qty,
        total_issued_value = EXCLUDED.total_issued_value,
        avg_daily_consumption = EXCLUDED.avg_daily_consumption,
        computed_at = now()
      RETURNING id
    `);
    res.json({ success: true, recordsComputed: issued.rows.length, period: `${py}-${String(pm).padStart(2,"0")}` });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/consumption-history", async (req, res) => {
  try {
    const { branchId, itemId, months } = req.query;
    const limit = parseInt(months as string) || 12;
    let conds = [sql`1=1`];
    if (branchId) conds.push(sql`ch.branch_id = ${branchId}`);
    if (itemId) conds.push(sql`ch.item_id = ${itemId}`);
    const where = sql.join(conds, sql` AND `);
    const rows = await db.execute(sql`
      SELECT ch.*, i.item_code, i.name as item_name, i.unit_of_measure
      FROM consumption_history ch
      JOIN inv_items i ON i.id = ch.item_id
      WHERE ${where}
      ORDER BY ch.period_year DESC, ch.period_month DESC
      LIMIT ${limit}
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/consumption-history/mac/:itemId", async (req, res) => {
  try {
    const itemId = parseInt(req.params.itemId);
    const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : null;
    const now = new Date();
    const periods: { m: number; y: number }[] = [];
    for (let i = 1; i <= 3; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      periods.push({ m: d.getMonth() + 1, y: d.getFullYear() });
    }
    const periodConds = periods.map(p => sql`(ch.period_month = ${p.m} AND ch.period_year = ${p.y})`);
    const branchCond = branchId ? sql`AND ch.branch_id = ${branchId}` : sql``;
    const rows = await db.execute(sql`
      SELECT ch.period_month, ch.period_year, ch.total_issued_qty, ch.avg_daily_consumption
      FROM consumption_history ch
      WHERE ch.item_id = ${itemId} ${branchCond}
        AND (${sql.join(periodConds, sql` OR `)})
      ORDER BY ch.period_year DESC, ch.period_month DESC
    `);
    const data = rows.rows as any[];
    const totalQty = data.reduce((s, r) => s + parseFloat(r.total_issued_qty || "0"), 0);
    const totalAdc = data.reduce((s, r) => s + parseFloat(r.avg_daily_consumption || "0"), 0);
    const mac = data.length > 0 ? totalQty / data.length : 0;
    const avgAdc = data.length > 0 ? totalAdc / data.length : 0;
    res.json({ itemId, mac, avgDailyConsumption: avgAdc, monthsUsed: data.length, periods: data });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/par-levels", async (req, res) => {
  try {
    const { branchId, search } = req.query;
    let conds = [sql`1=1`];
    if (branchId) conds.push(sql`p.branch_id = ${branchId}`);
    const where = sql.join(conds, sql` AND `);
    const searchCond = search ? sql`AND (i.name ILIKE ${"%" + search + "%"} OR i.item_code ILIKE ${"%" + search + "%"})` : sql``;
    const rows = await db.execute(sql`
      SELECT p.*, i.item_code, i.name as item_name, i.unit_of_measure, i.item_type,
        COALESCE(agg_sb.total_qty, 0) as current_stock,
        COALESCE(agg_sb.avg_cost, 0) as unit_cost
      FROM par_levels p
      JOIN inv_items i ON i.id = p.item_id
      LEFT JOIN (
        SELECT item_id, branch_id, SUM(current_qty) as total_qty, AVG(NULLIF(wac_value,0)) as avg_cost
        FROM inv_stock_balance GROUP BY item_id, branch_id
      ) agg_sb ON agg_sb.item_id = p.item_id AND (p.branch_id IS NULL OR agg_sb.branch_id = p.branch_id)
      WHERE ${where} ${searchCond}
      ORDER BY i.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/par-levels/:itemId", async (req, res) => {
  try {
    const itemId = parseInt(req.params.itemId);
    const body = z.object({
      branchId: z.number().nullable().optional(),
      minLevel: z.number().optional(),
      maxLevel: z.number().optional(),
      reorderLevel: z.number().optional(),
      reorderQty: z.number().optional(),
      leadTimeDays: z.number().optional(),
      seasonalMultipliers: z.record(z.number()).optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const u = (req as any).user;
    const isAdmin = u?.role === "org_admin" || u?.role === "super_admin";
    let branchId: number | null;
    if (isAdmin) {
      branchId = d.branchId ?? null;
    } else {
      const b = requireUserBranchId(req, res, d.branchId);
      if (b === null) return;
      branchId = b;
    }
    await db.execute(sql`
      INSERT INTO par_levels (branch_id, item_id, min_level, max_level, reorder_level, reorder_qty, lead_time_days, seasonal_multipliers, revision_basis, last_revised_at)
      VALUES (${branchId}, ${itemId}, ${d.minLevel || 0}, ${d.maxLevel || 0}, ${d.reorderLevel || 0}, ${d.reorderQty || 0}, ${d.leadTimeDays || 7}, ${JSON.stringify(d.seasonalMultipliers || {})}::jsonb, 'manual', now())
      ON CONFLICT (branch_id, item_id) DO UPDATE SET
        min_level = COALESCE(${d.minLevel}, par_levels.min_level),
        max_level = COALESCE(${d.maxLevel}, par_levels.max_level),
        reorder_level = COALESCE(${d.reorderLevel}, par_levels.reorder_level),
        reorder_qty = COALESCE(${d.reorderQty}, par_levels.reorder_qty),
        lead_time_days = COALESCE(${d.leadTimeDays}, par_levels.lead_time_days),
        seasonal_multipliers = COALESCE(${d.seasonalMultipliers ? JSON.stringify(d.seasonalMultipliers) : null}::jsonb, par_levels.seasonal_multipliers),
        revision_basis = 'manual',
        last_revised_at = now()
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/par-levels/auto-revise", async (req, res) => {
  try {
    const u = (req as any).user;
    const isAdmin = u?.role === "org_admin" || u?.role === "super_admin";
    let branchId: number | null;
    if (isAdmin) {
      const raw = req.body?.branchId;
      branchId = (raw != null && Number.isFinite(Number(raw))) ? Number(raw) : null;
    } else {
      const b = requireUserBranchId(req, res, req.body?.branchId);
      if (b === null) return;
      branchId = b;
    }
    const now = new Date();
    const currentMonth = now.getMonth() + 1;
    const periods: { m: number; y: number }[] = [];
    for (let i = 1; i <= 3; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      periods.push({ m: d.getMonth() + 1, y: d.getFullYear() });
    }
    const periodConds = periods.map(p => sql`(ch.period_month = ${p.m} AND ch.period_year = ${p.y})`);
    const branchCond = branchId ? sql`AND ch.branch_id = ${branchId}` : sql``;

    const macData = await db.execute(sql`
      SELECT ch.branch_id, ch.item_id,
        AVG(ch.avg_daily_consumption) as avg_adc,
        AVG(ch.total_issued_qty) as avg_monthly_qty
      FROM consumption_history ch
      WHERE (${sql.join(periodConds, sql` OR `)}) ${branchCond}
      GROUP BY ch.branch_id, ch.item_id
    `);

    let revised = 0;
    for (const row of macData.rows as any[]) {
      const adc = parseFloat(row.avg_adc || "0");
      if (adc === 0) continue;

      const existing = await db.execute(sql`
        SELECT lead_time_days, seasonal_multipliers FROM par_levels
        WHERE branch_id IS NOT DISTINCT FROM ${row.branch_id} AND item_id = ${row.item_id}
      `);
      const leadTime = existing.rows[0] ? parseInt((existing.rows[0] as any).lead_time_days) || 7 : 7;
      const seasonals = existing.rows[0] ? ((existing.rows[0] as any).seasonal_multipliers || {}) : {};
      const seasonalFactor = seasonals[String(currentMonth)] || 1;

      const adjustedAdc = adc * seasonalFactor;
      const reorderLevel = Math.ceil(adjustedAdc * leadTime * 1.25);
      const maxLevel = Math.ceil(adjustedAdc * leadTime * 2);
      const minLevel = Math.ceil(adjustedAdc * leadTime * 0.5);
      const reorderQty = maxLevel - Math.ceil(adjustedAdc * leadTime * 0.75);

      await db.execute(sql`
        INSERT INTO par_levels (branch_id, item_id, min_level, max_level, reorder_level, reorder_qty, lead_time_days, revision_basis, last_revised_at)
        VALUES (${row.branch_id}, ${row.item_id}, ${minLevel}, ${maxLevel}, ${reorderLevel}, ${reorderQty}, ${leadTime}, 'system', now())
        ON CONFLICT (branch_id, item_id) DO UPDATE SET
          min_level = ${minLevel}, max_level = ${maxLevel},
          reorder_level = ${reorderLevel}, reorder_qty = ${reorderQty},
          revision_basis = 'system', last_revised_at = now()
      `);
      revised++;
    }
    res.json({ success: true, itemsRevised: revised });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/par-levels/recommendations", async (req, res) => {
  try {
    const { branchId } = req.query;
    const now = new Date();
    const currentMonth = now.getMonth() + 1;
    const periods: { m: number; y: number }[] = [];
    for (let i = 1; i <= 3; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      periods.push({ m: d.getMonth() + 1, y: d.getFullYear() });
    }
    const periodConds = periods.map(p => sql`(ch.period_month = ${p.m} AND ch.period_year = ${p.y})`);
    const branchCond = branchId ? sql`AND ch.branch_id = ${branchId}` : sql``;

    const rows = await db.execute(sql`
      SELECT p.*, i.item_code, i.name as item_name, i.unit_of_measure,
        COALESCE(sb.current_qty, 0) as current_stock,
        mac.avg_adc, mac.avg_monthly_qty
      FROM par_levels p
      JOIN inv_items i ON i.id = p.item_id
      LEFT JOIN inv_stock_balance sb ON sb.item_id = p.item_id AND (p.branch_id IS NULL OR sb.branch_id = p.branch_id)
      LEFT JOIN (
        SELECT ch.branch_id, ch.item_id,
          AVG(ch.avg_daily_consumption) as avg_adc,
          AVG(ch.total_issued_qty) as avg_monthly_qty
        FROM consumption_history ch
        WHERE (${sql.join(periodConds, sql` OR `)}) ${branchCond}
        GROUP BY ch.branch_id, ch.item_id
      ) mac ON mac.item_id = p.item_id AND mac.branch_id IS NOT DISTINCT FROM p.branch_id
      WHERE p.revision_basis = 'manual' ${branchId ? sql`AND p.branch_id = ${branchId}` : sql``}
      ORDER BY i.name
    `);

    const recommendations = (rows.rows as any[]).map(r => {
      const adc = parseFloat(r.avg_adc || "0");
      const seasonals = r.seasonal_multipliers || {};
      const factor = seasonals[String(currentMonth)] || 1;
      const adjustedAdc = adc * factor;
      const lt = parseInt(r.lead_time_days) || 7;
      const recReorder = Math.ceil(adjustedAdc * lt * 1.25);
      const recMax = Math.ceil(adjustedAdc * lt * 2);
      const currentReorder = parseFloat(r.reorder_level);
      const diff = currentReorder > 0 ? Math.abs(recReorder - currentReorder) / currentReorder * 100 : (recReorder > 0 ? 100 : 0);
      return { ...r, recommended_reorder: recReorder, recommended_max: recMax, avg_daily_consumption: adjustedAdc, diff_pct: diff.toFixed(1) };
    }).filter(r => parseFloat(r.diff_pct) > 20);

    res.json(recommendations);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/auto-indents/generate", async (req, res) => {
  try {
    const u = (req as any).user;
    const isAdmin = u?.role === "org_admin" || u?.role === "super_admin";
    let branchId: number | null;
    if (isAdmin) {
      const raw = req.body?.branchId;
      branchId = (raw != null && Number.isFinite(Number(raw))) ? Number(raw) : null;
    } else {
      const b = requireUserBranchId(req, res, req.body?.branchId);
      if (b === null) return;
      branchId = b;
    }
    const branchCond = branchId ? sql`AND p.branch_id = ${branchId}` : sql``;
    const rows = await db.execute(sql`
      SELECT p.item_id, p.branch_id, p.reorder_level, p.max_level, p.reorder_qty,
        i.item_code, i.name as item_name, i.unit_of_measure,
        COALESCE(agg_sb.total_qty, 0) as current_stock,
        COALESCE(agg_sb.avg_cost, 0) as unit_cost
      FROM par_levels p
      JOIN inv_items i ON i.id = p.item_id
      LEFT JOIN (
        SELECT item_id, branch_id, SUM(current_qty) as total_qty, AVG(NULLIF(wac_value,0)) as avg_cost
        FROM inv_stock_balance GROUP BY item_id, branch_id
      ) agg_sb ON agg_sb.item_id = p.item_id AND (p.branch_id IS NULL OR agg_sb.branch_id = p.branch_id)
      WHERE COALESCE(agg_sb.total_qty, 0) < p.reorder_level
        AND p.reorder_level > 0
        ${branchCond}
      ORDER BY i.name
    `);

    if (rows.rows.length === 0) {
      res.json({ success: true, message: "No items below reorder level", itemCount: 0 }); return;
    }

    const groupedByBranch: Record<string, any[]> = {};
    for (const row of rows.rows as any[]) {
      const bId = row.branch_id || "null";
      if (!groupedByBranch[bId]) groupedByBranch[bId] = [];
      const currentStock = parseFloat(row.current_stock);
      const maxLevel = parseFloat(row.max_level);
      const orderQty = Math.max(maxLevel - currentStock, parseFloat(row.reorder_qty));
      groupedByBranch[bId].push({
        itemId: row.item_id, itemCode: row.item_code, itemName: row.item_name,
        unitOfMeasure: row.unit_of_measure, currentStock, reorderLevel: parseFloat(row.reorder_level),
        maxLevel, orderQty, unitCost: parseFloat(row.unit_cost),
        estimatedValue: orderQty * parseFloat(row.unit_cost),
      });
    }

    const indentIds: number[] = [];
    for (const [bId, items] of Object.entries(groupedByBranch)) {
      const brId = bId === "null" ? null : parseInt(bId);
      const result = await db.execute(sql`
        INSERT INTO auto_indents (branch_id, items, status, generated_by)
        VALUES (${brId}, ${JSON.stringify(items)}::jsonb, 'draft', 'system')
        RETURNING id
      `);
      if (result.rows[0]) indentIds.push((result.rows[0] as any).id);
    }

    res.json({ success: true, indentsCreated: indentIds.length, indentIds, totalItems: rows.rows.length });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/auto-indents", async (req, res) => {
  try {
    const { status, branchId } = req.query;
    let conds = [sql`1=1`];
    if (status && status !== "all") conds.push(sql`ai.status = ${status}`);
    if (branchId) conds.push(sql`ai.branch_id = ${branchId}`);
    const where = sql.join(conds, sql` AND `);
    const rows = await db.execute(sql`
      SELECT ai.*, b.name as branch_name,
        jsonb_array_length(ai.items) as item_count
      FROM auto_indents ai
      LEFT JOIN auth_branches b ON b.id = ai.branch_id
      WHERE ${where}
      ORDER BY ai.generated_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/auto-indents/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const rows = await db.execute(sql`
      SELECT ai.*, b.name as branch_name FROM auto_indents ai
      LEFT JOIN auth_branches b ON b.id = ai.branch_id
      WHERE ai.id = ${id}
    `);
    if (!rows.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    res.json(rows.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/auto-indents/:id/submit", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const check = await db.execute(sql`SELECT status, branch_id FROM auto_indents WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    if ((check.rows[0] as any).status !== "draft") {
      res.status(400).json({ error: "Only draft indents can be submitted" }); return;
    }
    await db.execute(sql`
      UPDATE auto_indents SET status = 'submitted', submitted_by = ${req.body.submittedBy || null}, submitted_at = now() WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/auto-indents/:id/approve", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const check = await db.execute(sql`SELECT status, branch_id FROM auto_indents WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    if ((check.rows[0] as any).status !== "submitted") {
      res.status(400).json({ error: "Only submitted indents can be approved" }); return;
    }
    await db.execute(sql`
      UPDATE auto_indents SET status = 'approved', approved_by = ${req.body.approvedBy || null}, approved_at = now() WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.delete("/inventory/auto-indents/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const check = await db.execute(sql`SELECT status, branch_id FROM auto_indents WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    if ((check.rows[0] as any).status !== "draft") {
      res.status(400).json({ error: "Only draft indents can be deleted" }); return;
    }
    await db.execute(sql`DELETE FROM auto_indents WHERE id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/dead-stock/detect", async (req, res) => {
  try {
    const threshold = parseInt(req.body.threshold as string) || 90;
    const u = (req as any).user;
    const isAdmin = u?.role === "org_admin" || u?.role === "super_admin";
    let branchId: number | null;
    if (isAdmin) {
      const raw = req.body?.branchId;
      branchId = (raw != null && Number.isFinite(Number(raw))) ? Number(raw) : null;
    } else {
      const b = requireUserBranchId(req, res, req.body?.branchId);
      if (b === null) return;
      branchId = b;
    }
    const branchCond = branchId ? sql`AND sb.branch_id = ${branchId}` : sql``;

    const rows = await db.execute(sql`
      INSERT INTO dead_stock_flags (branch_id, item_id, last_movement_date, days_no_movement, current_qty, current_value, flagged_at, status)
      SELECT sb.branch_id, sb.item_id,
        (SELECT MAX(sl.transaction_date) FROM inv_stock_ledger sl WHERE sl.item_id = sb.item_id AND (sb.branch_id IS NULL OR sl.branch_id = sb.branch_id)),
        EXTRACT(DAY FROM now() - COALESCE(
          (SELECT MAX(sl.transaction_date) FROM inv_stock_ledger sl WHERE sl.item_id = sb.item_id AND (sb.branch_id IS NULL OR sl.branch_id = sb.branch_id)),
          sb.last_updated
        ))::int,
        sb.current_qty,
        sb.current_qty * COALESCE(sb.wac_value, 0),
        now(),
        'active'
      FROM inv_stock_balance sb
      WHERE sb.current_qty > 0
        AND EXTRACT(DAY FROM now() - COALESCE(
          (SELECT MAX(sl.transaction_date) FROM inv_stock_ledger sl WHERE sl.item_id = sb.item_id AND (sb.branch_id IS NULL OR sl.branch_id = sb.branch_id)),
          sb.last_updated
        )) >= ${threshold}
        ${branchCond}
      ON CONFLICT (branch_id, item_id) DO UPDATE SET
        last_movement_date = EXCLUDED.last_movement_date,
        days_no_movement = EXCLUDED.days_no_movement,
        current_qty = EXCLUDED.current_qty,
        current_value = EXCLUDED.current_value,
        flagged_at = now(),
        status = 'active'
      RETURNING id
    `);
    res.json({ success: true, itemsFlagged: rows.rows.length, threshold });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/dead-stock", async (req, res) => {
  try {
    const { branchId, status, minDays } = req.query;
    let conds = [sql`1=1`];
    if (branchId) conds.push(sql`ds.branch_id = ${branchId}`);
    if (status && status !== "all") conds.push(sql`ds.status = ${status}`);
    if (minDays) conds.push(sql`ds.days_no_movement >= ${parseInt(minDays as string)}`);
    const where = sql.join(conds, sql` AND `);
    const rows = await db.execute(sql`
      SELECT ds.*, i.item_code, i.name as item_name, i.unit_of_measure, i.item_type,
        b.name as branch_name
      FROM dead_stock_flags ds
      JOIN inv_items i ON i.id = ds.item_id
      LEFT JOIN auth_branches b ON b.id = ds.branch_id
      WHERE ${where}
      ORDER BY ds.current_value DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/dead-stock/:id/resolve", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const cur = await db.execute(sql`SELECT branch_id FROM dead_stock_flags WHERE id = ${id}`);
    if (!cur.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (cur.rows[0] as any).branch_id, { allowNull: true })) return;
    await db.execute(sql`
      UPDATE dead_stock_flags SET status = 'resolved', resolved_at = now(), resolved_by = ${req.body.resolvedBy || null}
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/forecasting/projections", async (req, res) => {
  try {
    const { branchId, days } = req.query;
    const projDays = parseInt(days as string) || 30;
    const branchCond = branchId ? sql`AND ch.branch_id = ${branchId}` : sql``;

    const now = new Date();
    const currentMonth = now.getMonth() + 1;
    const periods: { m: number; y: number }[] = [];
    for (let i = 1; i <= 3; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      periods.push({ m: d.getMonth() + 1, y: d.getFullYear() });
    }
    const periodConds = periods.map(p => sql`(ch.period_month = ${p.m} AND ch.period_year = ${p.y})`);

    const rows = await db.execute(sql`
      SELECT i.id as item_id, i.item_code, i.name as item_name, i.unit_of_measure, i.item_type,
        COALESCE(agg_sb.total_qty, 0) as current_stock,
        COALESCE(agg_sb.avg_cost, 0) as unit_cost,
        COALESCE(mac.avg_adc, 0) as avg_daily_consumption,
        COALESCE(mac.avg_monthly_qty, 0) as avg_monthly_consumption,
        p.reorder_level, p.max_level, p.lead_time_days, p.seasonal_multipliers
      FROM inv_items i
      LEFT JOIN (
        SELECT item_id, ${branchId ? sql`branch_id,` : sql``} SUM(current_qty) as total_qty, AVG(NULLIF(wac_value,0)) as avg_cost
        FROM inv_stock_balance ${branchId ? sql`WHERE branch_id = ${branchId}` : sql``}
        GROUP BY item_id ${branchId ? sql`, branch_id` : sql``}
      ) agg_sb ON agg_sb.item_id = i.id
      LEFT JOIN (
        SELECT ch.item_id,
          AVG(ch.avg_daily_consumption) as avg_adc,
          AVG(ch.total_issued_qty) as avg_monthly_qty
        FROM consumption_history ch
        WHERE (${sql.join(periodConds, sql` OR `)}) ${branchCond}
        GROUP BY ch.item_id
      ) mac ON mac.item_id = i.id
      LEFT JOIN par_levels p ON p.item_id = i.id ${branchId ? sql`AND p.branch_id = ${branchId}` : sql``}
      WHERE i.is_active = true AND COALESCE(mac.avg_adc, 0) > 0
      ORDER BY mac.avg_adc DESC
    `);

    const projections = (rows.rows as any[]).map(r => {
      const adc = parseFloat(r.avg_daily_consumption);
      const seasonals = r.seasonal_multipliers || {};
      const factor = seasonals[String(currentMonth)] || 1;
      const adjustedAdc = adc * factor;
      const projectedConsumption = adjustedAdc * projDays;
      const currentStock = parseFloat(r.current_stock);
      const daysOfStock = adjustedAdc > 0 ? Math.floor(currentStock / adjustedAdc) : 999;
      const reorderLevel = parseFloat(r.reorder_level || "0");
      const maxLevel = parseFloat(r.max_level || "0");
      const recommendedPurchase = Math.max(0, maxLevel - currentStock + projectedConsumption);
      return {
        ...r,
        adjusted_daily_consumption: adjustedAdc.toFixed(4),
        projected_consumption: projectedConsumption.toFixed(2),
        days_of_stock: daysOfStock,
        recommended_purchase_qty: recommendedPurchase.toFixed(2),
        estimated_purchase_value: (recommendedPurchase * parseFloat(r.unit_cost)).toFixed(2),
        stock_status: daysOfStock < 7 ? "critical" : daysOfStock < 14 ? "low" : daysOfStock < 30 ? "adequate" : "surplus",
        seasonal_factor: factor,
      };
    });

    res.json(projections);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/forecasting/trends/:itemId", async (req, res) => {
  try {
    const itemId = parseInt(req.params.itemId);
    const branchId = req.query.branchId ? parseInt(req.query.branchId as string) : null;
    const branchCond = branchId ? sql`AND ch.branch_id = ${branchId}` : sql``;
    const rows = await db.execute(sql`
      SELECT ch.period_month, ch.period_year, ch.total_issued_qty, ch.total_issued_value, ch.avg_daily_consumption
      FROM consumption_history ch
      WHERE ch.item_id = ${itemId} ${branchCond}
      ORDER BY ch.period_year ASC, ch.period_month ASC
      LIMIT 12
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/forecasting/dashboard-stats", async (req, res) => {
  try {
    const { branchId } = req.query;
    const branchCond = branchId ? sql`AND branch_id = ${branchId}` : sql``;

    const deadCount = await db.execute(sql`SELECT count(*)::int as cnt, COALESCE(SUM(current_value),0) as total_value FROM dead_stock_flags WHERE status = 'active' ${branchCond}`);
    const draftIndents = await db.execute(sql`SELECT count(*)::int as cnt FROM auto_indents WHERE status = 'draft' ${branchCond}`);
    const belowReorder = await db.execute(sql`
      SELECT count(*)::int as cnt FROM par_levels p
      LEFT JOIN inv_stock_balance sb ON sb.item_id = p.item_id AND (p.branch_id IS NULL OR sb.branch_id = p.branch_id)
      WHERE COALESCE(sb.current_qty, 0) < p.reorder_level AND p.reorder_level > 0 ${branchCond}
    `);
    const parReviewNeeded = await db.execute(sql`
      SELECT count(*)::int as cnt FROM par_levels WHERE revision_basis = 'manual' ${branchCond}
    `);

    const ds = deadCount.rows[0] as any;
    const di = draftIndents.rows[0] as any;
    const br = belowReorder.rows[0] as any;
    const pr = parReviewNeeded.rows[0] as any;
    res.json({
      deadStockCount: ds.cnt, deadStockValue: parseFloat(ds.total_value),
      draftIndentCount: di.cnt,
      belowReorderCount: br.cnt,
      parReviewCount: pr.cnt,
    });
  } catch (err) { dbError(res, err); }
});

// ===== ASSET & EQUIPMENT INVENTORY =====

router.get("/inventory/assets", async (req, res) => {
  try {
    const { branchId, status, category, search } = req.query;
    let conds = [sql`1=1`];
    if (branchId) conds.push(sql`a.branch_id = ${branchId}`);
    if (status && status !== "all") conds.push(sql`a.status = ${status}`);
    if (category && category !== "all") conds.push(sql`a.category = ${category}`);
    if (search) conds.push(sql`(a.name ILIKE ${"%" + search + "%"} OR a.asset_tag ILIKE ${"%" + search + "%"} OR a.serial_number ILIKE ${"%" + search + "%"} OR a.make ILIKE ${"%" + search + "%"} OR a.model ILIKE ${"%" + search + "%"})`);
    const where = sql.join(conds, sql` AND `);
    const rows = await db.execute(sql`
      SELECT a.*, b.name as branch_name,
        (SELECT COUNT(*)::int FROM asset_amc am WHERE am.asset_id = a.id AND am.status = 'active') as active_amc_count,
        (SELECT COUNT(*)::int FROM asset_maintenance m WHERE m.asset_id = a.id AND m.status != 'resolved') as open_tickets
      FROM assets a
      LEFT JOIN auth_branches b ON b.id = a.branch_id
      WHERE ${where}
      ORDER BY a.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/assets/stats", async (req, res) => {
  try {
    const { branchId } = req.query;
    const bc = branchId ? sql`AND a.branch_id = ${branchId}` : sql``;
    const total = await db.execute(sql`SELECT count(*)::int as cnt FROM assets a WHERE 1=1 ${bc}`);
    const active = await db.execute(sql`SELECT count(*)::int as cnt FROM assets a WHERE status = 'active' ${bc}`);
    const underRepair = await db.execute(sql`SELECT count(*)::int as cnt FROM assets a WHERE status = 'under_repair' ${bc}`);
    const condemned = await db.execute(sql`SELECT count(*)::int as cnt FROM assets a WHERE status = 'condemned' ${bc}`);
    const totalValue = await db.execute(sql`SELECT COALESCE(SUM(current_book_value),0) as val FROM assets a WHERE status != 'disposed' ${bc}`);
    const amcDue = await db.execute(sql`SELECT count(*)::int as cnt FROM asset_amc WHERE status = 'active' AND end_date <= now() + interval '60 days'`);
    const openTickets = await db.execute(sql`SELECT count(*)::int as cnt FROM asset_maintenance WHERE status != 'resolved'`);
    const calibrationDue = await db.execute(sql`
      SELECT count(DISTINCT a.id)::int as cnt FROM assets a
      JOIN asset_maintenance m ON m.asset_id = a.id AND m.maintenance_type = 'calibration'
      WHERE a.status = 'active' ${bc}
      AND NOT EXISTS (SELECT 1 FROM asset_maintenance m2 WHERE m2.asset_id = a.id AND m2.maintenance_type = 'calibration' AND m2.status != 'resolved')
    `);
    res.json({
      total: (total.rows[0] as any).cnt,
      active: (active.rows[0] as any).cnt,
      underRepair: (underRepair.rows[0] as any).cnt,
      condemned: (condemned.rows[0] as any).cnt,
      totalBookValue: parseFloat((totalValue.rows[0] as any).val),
      amcRenewalDue: (amcDue.rows[0] as any).cnt,
      openTickets: (openTickets.rows[0] as any).cnt,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/assets/categories", async (req, res) => {
  try {
    const rows = await db.execute(sql`SELECT DISTINCT category FROM assets WHERE category IS NOT NULL ORDER BY category`);
    res.json(rows.rows.map((r: any) => r.category));
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/assets/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const row = await db.execute(sql`
      SELECT a.*, b.name as branch_name FROM assets a
      LEFT JOIN auth_branches b ON b.id = a.branch_id WHERE a.id = ${id}
    `);
    if (!row.rows[0]) { res.status(404).json({ error: "Asset not found" }); return; }
    const amcs = await db.execute(sql`SELECT am.*, v.name as vendor_name FROM asset_amc am LEFT JOIN inv_vendors v ON v.id = am.vendor_id WHERE am.asset_id = ${id} ORDER BY am.end_date DESC`);
    const maintenance = await db.execute(sql`SELECT m.*, v.name as vendor_name FROM asset_maintenance m LEFT JOIN inv_vendors v ON v.id = m.assigned_to_vendor_id WHERE m.asset_id = ${id} ORDER BY m.reported_at DESC`);
    const depreciation = await db.execute(sql`SELECT * FROM asset_depreciation_schedule WHERE asset_id = ${id} ORDER BY financial_year`);
    const asset = row.rows[0] as any;
    res.json({ ...asset, amcs: amcs.rows, maintenance: maintenance.rows, depreciation: depreciation.rows });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/assets", async (req, res) => {
  try {
    const body = z.object({
      name: z.string().min(1),
      branchId: z.number().nullable().optional(),
      departmentId: z.number().nullable().optional(),
      category: z.string().optional(),
      make: z.string().optional(),
      model: z.string().optional(),
      serialNumber: z.string().optional(),
      purchaseDate: z.string().optional(),
      purchaseValue: z.number().optional(),
      vendorId: z.number().nullable().optional(),
      warrantyExpiry: z.string().optional(),
      usefulLifeYears: z.number().optional(),
      depreciationMethod: z.enum(["SLM", "WDV"]).optional(),
      depreciationRate: z.number().optional(),
      locationDescription: z.string().optional(),
      createdBy: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    // Branch-scoped users are pinned to their JWT branch; admins may pass body.branchId.
    const assetBranchId = requireUserBranchId(req, res, d.branchId);
    if (assetBranchId === null) return;

    const catPrefix = (d.category || "GEN").substring(0, 3).toUpperCase();
    const yr = new Date().getFullYear();
    let assetTag = "";
    let tagAttempts = 0;
    while (tagAttempts < 5) {
      const seqRes = await db.execute(sql`SELECT COALESCE(MAX(id),0)+1 as next FROM assets`);
      const seq = (seqRes.rows[0] as any).next + tagAttempts;
      assetTag = `AST-${catPrefix}-${yr}-${String(seq).padStart(5, "0")}`;
      const exists = await db.execute(sql`SELECT 1 FROM assets WHERE asset_tag = ${assetTag}`);
      if (exists.rows.length === 0) break;
      tagAttempts++;
    }

    const purchaseValue = d.purchaseValue || 0;
    const depRate = d.depreciationRate || (d.usefulLifeYears ? (100 / d.usefulLifeYears) : 10);

    const result = await db.execute(sql`
      INSERT INTO assets (branch_id, department_id, asset_tag, name, category, make, model, serial_number,
        purchase_date, purchase_value, vendor_id, warranty_expiry, useful_life_years, depreciation_method,
        depreciation_rate, current_book_value, status, location_description, qr_code_data, created_by)
      VALUES (${assetBranchId}, ${d.departmentId || null}, ${assetTag}, ${d.name}, ${d.category || null},
        ${d.make || null}, ${d.model || null}, ${d.serialNumber || null},
        ${d.purchaseDate || null}, ${purchaseValue}, ${d.vendorId || null}, ${d.warrantyExpiry || null},
        ${d.usefulLifeYears || 5}, ${d.depreciationMethod || "SLM"}, ${depRate},
        ${purchaseValue}, 'active', ${d.locationDescription || null},
        ${JSON.stringify({ tag: assetTag, name: d.name, serial: d.serialNumber || "" })},
        ${d.createdBy || null})
      RETURNING *
    `);
    res.json({ success: true, asset: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/assets/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const body = z.object({
      name: z.string().optional(),
      category: z.string().optional(),
      make: z.string().optional(),
      model: z.string().optional(),
      serialNumber: z.string().optional(),
      purchaseDate: z.string().optional(),
      purchaseValue: z.number().optional(),
      warrantyExpiry: z.string().optional(),
      usefulLifeYears: z.number().optional(),
      depreciationMethod: z.enum(["SLM", "WDV"]).optional(),
      depreciationRate: z.number().optional(),
      locationDescription: z.string().optional(),
      status: z.enum(["active", "under_repair", "condemned", "disposed"]).optional(),
      branchId: z.number().nullable().optional(),
      departmentId: z.number().nullable().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    // Validate caller can mutate this asset (existing branch in scope)
    const cur = await db.execute(sql`SELECT branch_id FROM assets WHERE id = ${id}`);
    if (!cur.rows[0]) { res.status(404).json({ error: "Asset not found" }); return; }
    if (!assertBranchAllowed(req, res, (cur.rows[0] as any).branch_id, { allowNull: true })) return;
    // If retagging branch, validate target branch too
    if (d.branchId != null && !assertBranchAllowed(req, res, d.branchId)) return;
    await db.execute(sql`
      UPDATE assets SET
        name = COALESCE(${d.name}, name),
        category = COALESCE(${d.category}, category),
        make = COALESCE(${d.make}, make),
        model = COALESCE(${d.model}, model),
        serial_number = COALESCE(${d.serialNumber}, serial_number),
        purchase_date = COALESCE(${d.purchaseDate}, purchase_date),
        purchase_value = COALESCE(${d.purchaseValue}, purchase_value),
        warranty_expiry = COALESCE(${d.warrantyExpiry}, warranty_expiry),
        useful_life_years = COALESCE(${d.usefulLifeYears}, useful_life_years),
        depreciation_method = COALESCE(${d.depreciationMethod}, depreciation_method),
        depreciation_rate = COALESCE(${d.depreciationRate}, depreciation_rate),
        location_description = COALESCE(${d.locationDescription}, location_description),
        status = COALESCE(${d.status}, status),
        branch_id = COALESCE(${d.branchId}, branch_id),
        department_id = COALESCE(${d.departmentId}, department_id),
        updated_at = now()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/assets/:id/transfer", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { toBranchId, toDepartmentId, newLocation, transferredBy } = req.body;
    const check = await db.execute(sql`SELECT status, branch_id FROM assets WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Asset not found" }); return; }
    const checkRow = check.rows[0] as any;
    if (checkRow.status !== "active") {
      res.status(400).json({ error: "Only active assets can be transferred" }); return;
    }
    // Caller must own the source asset's branch and the destination branch.
    if (!assertBranchAllowed(req, res, checkRow.branch_id, { allowNull: true })) return;
    if (toBranchId != null && !assertBranchAllowed(req, res, Number(toBranchId))) return;
    await db.execute(sql`
      UPDATE assets SET branch_id = ${toBranchId || null}, department_id = ${toDepartmentId || null},
        location_description = ${newLocation || null}, updated_at = now() WHERE id = ${id}
    `);
    await db.execute(sql`
      INSERT INTO asset_maintenance (asset_id, maintenance_type, reported_by, description, status, resolved_at)
      VALUES (${id}, 'preventive', ${transferredBy || 'system'}, ${'Asset transferred to branch ' + (toBranchId || 'N/A')}, 'resolved', now())
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/assets/:id/condemn", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { reason, condemnedBy } = req.body;
    const check = await db.execute(sql`SELECT status, branch_id FROM assets WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Asset not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    const st = (check.rows[0] as any).status;
    if (st !== "active" && st !== "under_repair") { res.status(400).json({ error: `Cannot condemn asset with status '${st}'` }); return; }
    await db.execute(sql`UPDATE assets SET status = 'condemned', updated_at = now() WHERE id = ${id}`);
    await db.execute(sql`
      INSERT INTO asset_maintenance (asset_id, maintenance_type, reported_by, description, status, resolved_at)
      VALUES (${id}, 'breakdown', ${condemnedBy || 'system'}, ${'Condemned: ' + (reason || 'N/A')}, 'resolved', now())
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/assets/:id/dispose", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const check = await db.execute(sql`SELECT status, current_book_value, branch_id FROM assets WHERE id = ${id}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Asset not found" }); return; }
    if (!assertBranchAllowed(req, res, (check.rows[0] as any).branch_id, { allowNull: true })) return;
    if ((check.rows[0] as any).status !== "condemned") {
      res.status(400).json({ error: "Only condemned assets can be disposed" }); return;
    }
    await db.execute(sql`UPDATE assets SET status = 'disposed', current_book_value = 0, updated_at = now() WHERE id = ${id}`);
    res.json({ success: true, writeOffValue: parseFloat((check.rows[0] as any).current_book_value) });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/asset-amc", async (req, res) => {
  try {
    const body = z.object({
      assetId: z.number(),
      vendorId: z.number().nullable().optional(),
      amcNumber: z.string().optional(),
      startDate: z.string(),
      endDate: z.string(),
      amcValue: z.number().optional(),
      coverage: z.enum(["comprehensive", "non_comprehensive"]).optional(),
      remarks: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO asset_amc (asset_id, vendor_id, amc_number, start_date, end_date, amc_value, coverage, status, remarks)
      VALUES (${d.assetId}, ${d.vendorId || null}, ${d.amcNumber || null}, ${d.startDate}, ${d.endDate},
        ${d.amcValue || 0}, ${d.coverage || "comprehensive"}, 'active', ${d.remarks || null})
      RETURNING *
    `);
    res.json({ success: true, amc: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/asset-amc/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { status, endDate, amcValue, remarks } = req.body;
    await db.execute(sql`
      UPDATE asset_amc SET
        status = COALESCE(${status || null}, status),
        end_date = COALESCE(${endDate || null}, end_date),
        amc_value = COALESCE(${amcValue != null ? amcValue : null}, amc_value),
        remarks = COALESCE(${remarks || null}, remarks)
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/asset-amc/renewal-due", async (req, res) => {
  try {
    const days = parseInt(req.query.days as string) || 60;
    const rows = await db.execute(sql`
      SELECT am.*, a.asset_tag, a.name as asset_name, a.category, v.name as vendor_name,
        (am.end_date - CURRENT_DATE) as days_until_expiry
      FROM asset_amc am
      JOIN assets a ON a.id = am.asset_id
      LEFT JOIN inv_vendors v ON v.id = am.vendor_id
      WHERE am.status = 'active' AND am.end_date <= CURRENT_DATE + ${days}::int * interval '1 day'
      ORDER BY am.end_date ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/asset-maintenance", async (req, res) => {
  try {
    const body = z.object({
      assetId: z.number().nullable().optional(),
      maintenanceType: z.enum(["preventive", "breakdown", "calibration"]),
      reportedBy: z.string().optional(),
      description: z.string().optional(),
      assignedToVendorId: z.number().nullable().optional(),
      assignedToName: z.string().optional(),
      location: z.string().optional(),
      reporterContact: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    if (d.assetId) {
      const assetCheck = await db.execute(sql`SELECT status FROM assets WHERE id = ${d.assetId}`);
      if (!assetCheck.rows[0]) { res.status(404).json({ error: "Asset not found" }); return; }
      const assetStatus = (assetCheck.rows[0] as any).status;
      if (assetStatus === "condemned" || assetStatus === "disposed") {
        res.status(400).json({ error: `Cannot create ticket for ${assetStatus} asset` }); return;
      }
      if (d.maintenanceType === "breakdown") {
        await db.execute(sql`UPDATE assets SET status = 'under_repair', updated_at = now() WHERE id = ${d.assetId}`);
      }
    } else {
      if (!d.description && !d.location) {
        res.status(400).json({ error: "For general (non-asset) requests, please provide a location and description" }); return;
      }
    }
    const result = await db.execute(sql`
      INSERT INTO asset_maintenance (asset_id, maintenance_type, reported_by, description, assigned_to_vendor_id, assigned_to_name, status, location, reporter_contact)
      VALUES (${d.assetId ?? null}, ${d.maintenanceType}, ${d.reportedBy || null}, ${d.description || null},
        ${d.assignedToVendorId ?? null}, ${d.assignedToName || null}, 'open',
        ${d.location || null}, ${d.reporterContact || null})
      RETURNING *
    `);
    res.json({ success: true, ticket: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/asset-maintenance/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const body = z.object({
      status: z.enum(["open", "in_progress", "resolved"]).optional(),
      resolutionNotes: z.string().optional(),
      cost: z.number().optional(),
      downtime_hours: z.number().optional(),
      assignedToName: z.string().optional(),
      assignedToVendorId: z.number().nullable().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const resolvedAt = d.status === "resolved" ? sql`now()` : sql`resolved_at`;
    await db.execute(sql`
      UPDATE asset_maintenance SET
        status = COALESCE(${d.status || null}, status),
        resolution_notes = COALESCE(${d.resolutionNotes || null}, resolution_notes),
        cost = COALESCE(${d.cost != null ? d.cost : null}, cost),
        downtime_hours = COALESCE(${d.downtime_hours != null ? d.downtime_hours : null}, downtime_hours),
        assigned_to_name = COALESCE(${d.assignedToName || null}, assigned_to_name),
        assigned_to_vendor_id = COALESCE(${d.assignedToVendorId ?? null}, assigned_to_vendor_id),
        resolved_at = ${resolvedAt}
      WHERE id = ${id}
    `);
    if (d.status === "resolved") {
      const ticketRow = await db.execute(sql`SELECT asset_id, maintenance_type FROM asset_maintenance WHERE id = ${id}`);
      if (ticketRow.rows[0]) {
        const ticket = ticketRow.rows[0] as any;
        if (ticket.maintenance_type === "breakdown") {
          const otherOpen = await db.execute(sql`
            SELECT COUNT(*) as cnt FROM asset_maintenance
            WHERE asset_id = ${ticket.asset_id} AND maintenance_type = 'breakdown'
              AND status IN ('open', 'in_progress') AND id != ${id}
          `);
          if (parseInt((otherOpen.rows[0] as any).cnt) === 0) {
            await db.execute(sql`UPDATE assets SET status = 'active', updated_at = now() WHERE id = ${ticket.asset_id} AND status = 'under_repair'`);
          }
        }
      }
    }
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/asset-maintenance/board", async (req, res) => {
  try {
    const { branchId } = req.query;
    const bc = branchId ? sql`AND a.branch_id = ${branchId}` : sql``;
    const rows = await db.execute(sql`
      SELECT m.*, a.asset_tag, a.name as asset_name, a.category, v.name as vendor_name
      FROM asset_maintenance m
      JOIN assets a ON a.id = m.asset_id
      LEFT JOIN inv_vendors v ON v.id = m.assigned_to_vendor_id
      WHERE m.status != 'resolved' ${bc}
      ORDER BY m.reported_at DESC
    `);
    const resolved = await db.execute(sql`
      SELECT m.*, a.asset_tag, a.name as asset_name, a.category, v.name as vendor_name
      FROM asset_maintenance m
      JOIN assets a ON a.id = m.asset_id
      LEFT JOIN inv_vendors v ON v.id = m.assigned_to_vendor_id
      WHERE m.status = 'resolved' ${bc}
      ORDER BY m.resolved_at DESC LIMIT 20
    `);
    const open = (rows.rows as any[]).filter(r => r.status === "open");
    const inProgress = (rows.rows as any[]).filter(r => r.status === "in_progress");
    res.json({ open, inProgress, resolved: resolved.rows });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/assets/:id/depreciation/generate", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const assetRow = await db.execute(sql`SELECT * FROM assets WHERE id = ${id}`);
    if (!assetRow.rows[0]) { res.status(404).json({ error: "Asset not found" }); return; }
    const asset = assetRow.rows[0] as any;
    const purchaseValue = parseFloat(asset.purchase_value);
    const rate = parseFloat(asset.depreciation_rate) / 100;
    const method = asset.depreciation_method;
    const years = parseInt(asset.useful_life_years) || 5;
    const purchaseYear = asset.purchase_date ? new Date(asset.purchase_date).getFullYear() : new Date().getFullYear();

    let openingValue = purchaseValue;
    const schedules: { fy: string; opening: number; dep: number; closing: number }[] = [];

    for (let i = 0; i < years; i++) {
      const fyStart = purchaseYear + i;
      const fy = `${fyStart}-${(fyStart + 1).toString().slice(-2)}`;
      let depAmount: number;
      if (method === "SLM") {
        depAmount = purchaseValue * rate;
      } else {
        depAmount = openingValue * rate;
      }
      depAmount = Math.min(depAmount, openingValue);
      const closingValue = Math.max(0, openingValue - depAmount);
      schedules.push({ fy, opening: openingValue, dep: depAmount, closing: closingValue });
      openingValue = closingValue;
      if (openingValue <= 0) break;
    }

    for (const s of schedules) {
      await db.execute(sql`
        INSERT INTO asset_depreciation_schedule (asset_id, financial_year, opening_value, depreciation_amount, closing_value)
        VALUES (${id}, ${s.fy}, ${s.opening.toFixed(2)}, ${s.dep.toFixed(2)}, ${s.closing.toFixed(2)})
        ON CONFLICT (asset_id, financial_year) DO UPDATE SET
          opening_value = ${s.opening.toFixed(2)}, depreciation_amount = ${s.dep.toFixed(2)}, closing_value = ${s.closing.toFixed(2)}
      `);
    }

    const currentFy = new Date().getMonth() >= 3
      ? `${new Date().getFullYear()}-${(new Date().getFullYear() + 1).toString().slice(-2)}`
      : `${new Date().getFullYear() - 1}-${new Date().getFullYear().toString().slice(-2)}`;
    const currentSchedule = schedules.find(s => s.fy === currentFy);
    if (currentSchedule) {
      await db.execute(sql`UPDATE assets SET current_book_value = ${currentSchedule.closing.toFixed(2)}, updated_at = now() WHERE id = ${id}`);
    }

    res.json({ success: true, schedules, yearsGenerated: schedules.length });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/assets/report/register", async (req, res) => {
  try {
    const { branchId, category } = req.query;
    let conds = [sql`a.status != 'disposed'`];
    if (branchId) conds.push(sql`a.branch_id = ${branchId}`);
    if (category && category !== "all") conds.push(sql`a.category = ${category}`);
    const where = sql.join(conds, sql` AND `);
    const rows = await db.execute(sql`
      SELECT a.*, b.name as branch_name,
        (SELECT string_agg(am.amc_number || ' (' || am.status || ')', ', ') FROM asset_amc am WHERE am.asset_id = a.id) as amc_info
      FROM assets a
      LEFT JOIN auth_branches b ON b.id = a.branch_id
      WHERE ${where}
      ORDER BY a.category, a.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/assets/report/maintenance-cost", async (req, res) => {
  try {
    const { branchId } = req.query;
    const bc = branchId ? sql`AND a.branch_id = ${branchId}` : sql``;
    const rows = await db.execute(sql`
      SELECT a.id, a.asset_tag, a.name, a.category, a.purchase_value,
        COUNT(m.id)::int as total_tickets,
        SUM(CASE WHEN m.status = 'resolved' THEN 1 ELSE 0 END)::int as resolved_tickets,
        COALESCE(SUM(m.cost), 0) as total_cost,
        COALESCE(SUM(m.downtime_hours), 0) as total_downtime_hours
      FROM assets a
      LEFT JOIN asset_maintenance m ON m.asset_id = a.id
      WHERE 1=1 ${bc}
      GROUP BY a.id, a.asset_tag, a.name, a.category, a.purchase_value
      HAVING COUNT(m.id) > 0
      ORDER BY COALESCE(SUM(m.cost), 0) DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/assets/report/depreciation", async (req, res) => {
  try {
    const { financialYear } = req.query;
    let fyCond = sql`1=1`;
    if (financialYear) fyCond = sql`ds.financial_year = ${financialYear}`;
    const rows = await db.execute(sql`
      SELECT a.asset_tag, a.name, a.category, a.purchase_value, a.depreciation_method, a.depreciation_rate,
        ds.financial_year, ds.opening_value, ds.depreciation_amount, ds.closing_value
      FROM asset_depreciation_schedule ds
      JOIN assets a ON a.id = ds.asset_id
      WHERE ${fyCond}
      ORDER BY ds.financial_year, a.category, a.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// ─── Consignment Stock Management ───

router.get("/inventory/consignment/agreements", async (req, res) => {
  try {
    const { status, vendorId } = req.query;
    const sc = status && status !== "all" ? sql`AND ca.status = ${status}` : sql``;
    const vc = vendorId ? sql`AND ca.vendor_id = ${vendorId}` : sql``;
    const rows = await db.execute(sql`
      SELECT ca.*, v.name as vendor_name, v.contact_person as vendor_contact,
        (SELECT COUNT(*) FROM consignment_items ci WHERE ci.agreement_id = ca.id) as item_count,
        (SELECT COALESCE(SUM(ci.current_consignment_qty * ci.agreed_rate),0)
         FROM consignment_items ci WHERE ci.agreement_id = ca.id) as active_stock_value,
        (SELECT COUNT(*) FROM consignment_receipts cr WHERE cr.agreement_id = ca.id) as receipt_count,
        (SELECT COALESCE(SUM(
          (SELECT COALESCE(SUM((elem->>'qty')::int),0) FROM jsonb_array_elements(cr.items) elem)
        ),0) FROM consignment_receipts cr WHERE cr.agreement_id = ca.id) as total_received_qty
      FROM consignment_agreements ca
      LEFT JOIN inv_vendors v ON v.id = ca.vendor_id
      WHERE 1=1 ${sc} ${vc}
      ORDER BY ca.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/consignment/agreements/stats", async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM consignment_agreements WHERE status = 'active') as active_agreements,
        (SELECT COUNT(*) FROM consignment_agreements WHERE status = 'closed') as closed_agreements,
        (SELECT COALESCE(SUM(ci.current_consignment_qty * ci.agreed_rate),0)
         FROM consignment_items ci
         JOIN consignment_agreements ca ON ca.id = ci.agreement_id WHERE ca.status = 'active') as total_consignment_value,
        (SELECT COUNT(DISTINCT ca.vendor_id) FROM consignment_agreements ca WHERE ca.status = 'active') as active_vendors,
        (SELECT COUNT(*) FROM consignment_invoices WHERE status = 'draft') as pending_invoices,
        (SELECT COALESCE(SUM(grand_total),0) FROM consignment_invoices WHERE status = 'draft') as pending_invoice_value
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/consignment/agreements/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const agr = await db.execute(sql`
      SELECT ca.*, v.name as vendor_name, v.contact_person as vendor_contact, v.phone as vendor_phone, v.email as vendor_email
      FROM consignment_agreements ca
      LEFT JOIN inv_vendors v ON v.id = ca.vendor_id
      WHERE ca.id = ${id}
    `);
    if (!agr.rows[0]) { res.status(404).json({ error: "Agreement not found" }); return; }
    const items = await db.execute(sql`
      SELECT ci.*, i.name as item_name, i.item_code, i.unit_of_measure as unit
      FROM consignment_items ci
      JOIN inv_items i ON i.id = ci.item_id
      WHERE ci.agreement_id = ${id}
      ORDER BY i.name
    `);
    const receipts = await db.execute(sql`
      SELECT * FROM consignment_receipts WHERE agreement_id = ${id} ORDER BY received_date DESC
    `);
    const consumption = await db.execute(sql`
      SELECT * FROM consignment_consumption WHERE agreement_id = ${id} ORDER BY consumed_date DESC
    `);
    const invoices = await db.execute(sql`
      SELECT * FROM consignment_invoices WHERE agreement_id = ${id} ORDER BY invoice_period_to DESC
    `);
    res.json({
      ...agr.rows[0],
      items: items.rows,
      receipts: receipts.rows,
      consumption: consumption.rows,
      invoices: invoices.rows,
    });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/consignment/agreements", async (req, res) => {
  try {
    const body = z.object({
      vendorId: z.number(),
      startDate: z.string(),
      endDate: z.string(),
      billingCycle: z.enum(["on_consumption", "weekly", "monthly"]).optional(),
      termsAndConditions: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const yr = new Date().getFullYear();
    const seqRes = await db.execute(sql`SELECT COUNT(*)+1 as next FROM consignment_agreements WHERE EXTRACT(YEAR FROM created_at) = ${yr}`);
    const seq = (seqRes.rows[0] as any).next;
    const agreementNumber = `CSA-${yr}-${String(seq).padStart(4, "0")}`;

    const result = await db.execute(sql`
      INSERT INTO consignment_agreements (vendor_id, agreement_number, start_date, end_date, billing_cycle, terms_and_conditions, status)
      VALUES (${d.vendorId}, ${agreementNumber}, ${d.startDate}, ${d.endDate},
        ${d.billingCycle || "on_consumption"}, ${d.termsAndConditions || null}, 'active')
      RETURNING *
    `);
    res.json({ success: true, agreement: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/consignment/agreements/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { status, endDate, billingCycle, termsAndConditions } = req.body;
    await db.execute(sql`
      UPDATE consignment_agreements SET
        status = COALESCE(${status || null}, status),
        end_date = COALESCE(${endDate || null}, end_date),
        billing_cycle = COALESCE(${billingCycle || null}, billing_cycle),
        terms_and_conditions = COALESCE(${termsAndConditions || null}, terms_and_conditions),
        updated_at = now()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/consignment/items", async (req, res) => {
  try {
    const body = z.object({
      agreementId: z.number(),
      items: z.array(z.object({
        itemId: z.number(),
        agreedRate: z.number(),
        gstRate: z.number().optional(),
        maxConsignmentQty: z.number().optional(),
      })),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const check = await db.execute(sql`SELECT status FROM consignment_agreements WHERE id = ${d.agreementId}`);
    if (!check.rows[0]) { res.status(404).json({ error: "Agreement not found" }); return; }
    if ((check.rows[0] as any).status !== "active") { res.status(400).json({ error: "Agreement is not active" }); return; }
    const inserted = [];
    for (const item of d.items) {
      const exists = await db.execute(sql`SELECT id FROM consignment_items WHERE agreement_id = ${d.agreementId} AND item_id = ${item.itemId}`);
      if (exists.rows.length > 0) {
        await db.execute(sql`
          UPDATE consignment_items SET agreed_rate = ${item.agreedRate}, gst_rate = ${item.gstRate || 0},
            max_consignment_qty = ${item.maxConsignmentQty || 0} WHERE id = ${(exists.rows[0] as any).id}
        `);
        inserted.push({ updated: true, itemId: item.itemId });
      } else {
        const r = await db.execute(sql`
          INSERT INTO consignment_items (agreement_id, item_id, agreed_rate, gst_rate, max_consignment_qty, current_consignment_qty)
          VALUES (${d.agreementId}, ${item.itemId}, ${item.agreedRate}, ${item.gstRate || 0}, ${item.maxConsignmentQty || 0}, 0)
          RETURNING *
        `);
        inserted.push(r.rows[0]);
      }
    }
    res.json({ success: true, items: inserted });
  } catch (err) { dbError(res, err); }
});

router.delete("/inventory/consignment/items/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const check = await db.execute(sql`SELECT current_consignment_qty FROM consignment_items WHERE id = ${id}`);
    if (check.rows[0] && parseInt((check.rows[0] as any).current_consignment_qty) > 0) {
      res.status(400).json({ error: "Cannot remove item with consignment stock. Return stock first." }); return;
    }
    await db.execute(sql`DELETE FROM consignment_items WHERE id = ${id}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/consignment/receipts", async (req, res) => {
  try {
    const body = z.object({
      agreementId: z.number(),
      branchId: z.number().nullable().optional(),
      receivedDate: z.string().optional(),
      receivedBy: z.string().optional(),
      grnReference: z.string().optional(),
      items: z.array(z.object({
        itemId: z.number(),
        batchNo: z.string().optional(),
        expiryDate: z.string().optional(),
        qty: z.number().int().positive(),
      })),
      remarks: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const cBranchId = requireUserBranchId(req, res, d.branchId);
    if (cBranchId === null) return;
    const agrCheck = await db.execute(sql`SELECT status FROM consignment_agreements WHERE id = ${d.agreementId}`);
    if (!agrCheck.rows[0] || (agrCheck.rows[0] as any).status !== "active") {
      res.status(400).json({ error: "Agreement not found or not active" }); return;
    }
    for (const item of d.items) {
      const ciCheck = await db.execute(sql`SELECT id FROM consignment_items WHERE agreement_id = ${d.agreementId} AND item_id = ${item.itemId}`);
      if (ciCheck.rows.length === 0) {
        res.status(400).json({ error: `Item ${item.itemId} is not part of this agreement` }); return;
      }
    }
    const result = await db.execute(sql`
      INSERT INTO consignment_receipts (agreement_id, branch_id, received_date, received_by, grn_reference, items, remarks)
      VALUES (${d.agreementId}, ${cBranchId}, ${d.receivedDate || new Date().toISOString().split("T")[0]},
        ${d.receivedBy || null}, ${d.grnReference || null}, ${JSON.stringify(d.items)}, ${d.remarks || null})
      RETURNING *
    `);
    for (const item of d.items) {
      await db.execute(sql`
        UPDATE consignment_items SET current_consignment_qty = current_consignment_qty + ${item.qty}
        WHERE agreement_id = ${d.agreementId} AND item_id = ${item.itemId}
      `);
    }
    res.json({ success: true, receipt: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/consignment/consumption", async (req, res) => {
  try {
    const body = z.object({
      agreementId: z.number(),
      branchId: z.number().nullable().optional(),
      consumedDate: z.string().optional(),
      items: z.array(z.object({
        itemId: z.number(),
        qty: z.number().int().positive(),
      })),
      patientId: z.string().optional(),
      patientName: z.string().optional(),
      linkedIssueNoteId: z.number().nullable().optional(),
      consumedBy: z.string().optional(),
      remarks: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const cBranchId = requireUserBranchId(req, res, d.branchId);
    if (cBranchId === null) return;
    const agrCheck = await db.execute(sql`SELECT status, billing_cycle FROM consignment_agreements WHERE id = ${d.agreementId}`);
    if (!agrCheck.rows[0] || (agrCheck.rows[0] as any).status !== "active") {
      res.status(400).json({ error: "Agreement not found or not active" }); return;
    }
    for (const item of d.items) {
      const ciCheck = await db.execute(sql`
        SELECT current_consignment_qty FROM consignment_items
        WHERE agreement_id = ${d.agreementId} AND item_id = ${item.itemId}
      `);
      if (!ciCheck.rows[0] || parseInt((ciCheck.rows[0] as any).current_consignment_qty) < item.qty) {
        res.status(400).json({ error: `Insufficient consignment stock for item ${item.itemId}. Available: ${ciCheck.rows[0] ? (ciCheck.rows[0] as any).current_consignment_qty : 0}` });
        return;
      }
    }
    const result = await db.execute(sql`
      INSERT INTO consignment_consumption (agreement_id, branch_id, consumed_date, items, patient_id, patient_name, linked_issue_note_id, consumed_by, remarks)
      VALUES (${d.agreementId}, ${cBranchId}, ${d.consumedDate || new Date().toISOString().split("T")[0]},
        ${JSON.stringify(d.items)}, ${d.patientId || null}, ${d.patientName || null},
        ${d.linkedIssueNoteId || null}, ${d.consumedBy || null}, ${d.remarks || null})
      RETURNING *
    `);
    for (const item of d.items) {
      await db.execute(sql`
        UPDATE consignment_items SET current_consignment_qty = current_consignment_qty - ${item.qty}
        WHERE agreement_id = ${d.agreementId} AND item_id = ${item.itemId}
      `);
    }
    res.json({ success: true, consumption: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/consignment/invoices/generate", async (req, res) => {
  try {
    const body = z.object({
      agreementId: z.number(),
      branchId: z.number().nullable().optional(),
      periodFrom: z.string(),
      periodTo: z.string(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const cBranchId = requireUserBranchId(req, res, d.branchId);
    if (cBranchId === null) return;
    const agrRow = await db.execute(sql`
      SELECT ca.*, v.name as vendor_name
      FROM consignment_agreements ca LEFT JOIN inv_vendors v ON v.id = ca.vendor_id
      WHERE ca.id = ${d.agreementId}
    `);
    if (!agrRow.rows[0]) { res.status(404).json({ error: "Agreement not found" }); return; }
    const bic = sql`AND branch_id = ${cBranchId}`;
    const overlap = await db.execute(sql`
      SELECT id, invoice_number FROM consignment_invoices
      WHERE agreement_id = ${d.agreementId}
        AND invoice_period_from <= ${d.periodTo}::date AND invoice_period_to >= ${d.periodFrom}::date
        ${bic}
    `);
    if (overlap.rows.length > 0) {
      res.status(400).json({ error: `Overlapping invoice exists: ${(overlap.rows[0] as any).invoice_number}. Adjust the period.` }); return;
    }
    const bc = sql`AND cc.branch_id = ${cBranchId}`;
    const consumptionRows = await db.execute(sql`
      SELECT cc.items FROM consignment_consumption cc
      WHERE cc.agreement_id = ${d.agreementId}
        AND cc.consumed_date >= ${d.periodFrom}::date AND cc.consumed_date <= ${d.periodTo}::date
        ${bc}
    `);
    const itemTotals: Record<number, number> = {};
    for (const row of consumptionRows.rows as any[]) {
      const items = typeof row.items === "string" ? JSON.parse(row.items) : row.items;
      for (const it of items) {
        itemTotals[it.itemId] = (itemTotals[it.itemId] || 0) + it.qty;
      }
    }
    if (Object.keys(itemTotals).length === 0) {
      res.status(400).json({ error: "No consumption found in the specified period" }); return;
    }
    const invoiceItems = [];
    let totalAmount = 0;
    let gstAmount = 0;
    for (const [itemId, qty] of Object.entries(itemTotals)) {
      const ciRow = await db.execute(sql`
        SELECT ci.*, i.name as item_name, i.item_code
        FROM consignment_items ci JOIN inv_items i ON i.id = ci.item_id
        WHERE ci.agreement_id = ${d.agreementId} AND ci.item_id = ${parseInt(itemId)}
      `);
      if (ciRow.rows[0]) {
        const ci = ciRow.rows[0] as any;
        const amount = qty * parseFloat(ci.agreed_rate);
        const gst = amount * (parseFloat(ci.gst_rate) / 100);
        totalAmount += amount;
        gstAmount += gst;
        invoiceItems.push({
          itemId: parseInt(itemId), itemName: ci.item_name, itemCode: ci.item_code,
          consumedQty: qty, rate: parseFloat(ci.agreed_rate),
          amount, gstRate: parseFloat(ci.gst_rate), gstAmount: gst,
        });
      }
    }
    const invNum = `CINV-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}`;
    const result = await db.execute(sql`
      INSERT INTO consignment_invoices (agreement_id, branch_id, invoice_number, invoice_period_from, invoice_period_to,
        items, total_amount, gst_amount, grand_total, status)
      VALUES (${d.agreementId}, ${cBranchId}, ${invNum}, ${d.periodFrom}, ${d.periodTo},
        ${JSON.stringify(invoiceItems)}, ${totalAmount}, ${gstAmount}, ${totalAmount + gstAmount}, 'draft')
      RETURNING *
    `);
    res.json({ success: true, invoice: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/consignment/invoices/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { status } = req.body;
    if (!["draft", "sent", "paid"].includes(status)) { res.status(400).json({ error: "Invalid status" }); return; }
    const result = await db.execute(sql`UPDATE consignment_invoices SET status = ${status} WHERE id = ${id} RETURNING *`);
    if (!result.rows[0]) { res.status(404).json({ error: "Invoice not found" }); return; }
    res.json({ success: true, invoice: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/consignment/stock-balance", async (req, res) => {
  try {
    const { agreementId, vendorId } = req.query;
    const ac = agreementId ? sql`AND ci.agreement_id = ${agreementId}` : sql``;
    const vc = vendorId ? sql`AND ca.vendor_id = ${vendorId}` : sql``;
    const rows = await db.execute(sql`
      SELECT ci.*, i.name as item_name, i.item_code, i.unit_of_measure as unit, ca.agreement_number, v.name as vendor_name,
        ci.current_consignment_qty * ci.agreed_rate as stock_value
      FROM consignment_items ci
      JOIN inv_items i ON i.id = ci.item_id
      JOIN consignment_agreements ca ON ca.id = ci.agreement_id
      LEFT JOIN inv_vendors v ON v.id = ca.vendor_id
      WHERE ca.status = 'active' AND ci.current_consignment_qty > 0
        ${ac} ${vc}
      ORDER BY v.name, i.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// ─── Drug License & Narcotic Register ───

router.get("/inventory/drug-licenses", async (req, res) => {
  try {
    const { status, type } = req.query;
    const sc = status && status !== "all" ? sql`AND dl.status = ${status}` : sql``;
    const tc = type && type !== "all" ? sql`AND dl.license_type = ${type}` : sql``;
    const rows = await db.execute(sql`
      SELECT dl.*, (dl.valid_upto - CURRENT_DATE) as days_until_expiry
      FROM drug_licenses dl
      WHERE 1=1 ${sc} ${tc}
      ORDER BY dl.valid_upto ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/drug-licenses/stats", async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM drug_licenses WHERE status = 'active') as active_licenses,
        (SELECT COUNT(*) FROM drug_licenses WHERE status = 'expired') as expired_licenses,
        (SELECT COUNT(*) FROM drug_licenses WHERE status = 'active' AND valid_upto <= CURRENT_DATE + INTERVAL '90 days') as expiring_soon,
        (SELECT COUNT(*) FROM schedule_classifications WHERE schedule_type IN ('narcotic','psychotropic','X')) as controlled_items,
        (SELECT COUNT(*) FROM controlled_substance_register WHERE transaction_date >= CURRENT_DATE - INTERVAL '30 days') as recent_transactions,
        (SELECT COUNT(*) FROM controlled_substance_register WHERE balance_after < 0) as negative_balance_alerts
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/drug-licenses", async (req, res) => {
  try {
    const body = z.object({
      licenseType: z.enum(["retail_drug", "wholesale_drug", "manufacturing", "pharmacy"]),
      licenseNumber: z.string().min(1),
      issuedBy: z.string().optional(),
      issuedDate: z.string().optional(),
      validUpto: z.string(),
      documentUrl: z.string().optional(),
      remarks: z.string().optional(),
      branchId: z.number().nullable().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO drug_licenses (branch_id, license_type, license_number, issued_by, issued_date, valid_upto, status, document_url, remarks)
      VALUES (${d.branchId || null}, ${d.licenseType}, ${d.licenseNumber}, ${d.issuedBy || null},
        ${d.issuedDate || null}, ${d.validUpto}, 'active', ${d.documentUrl || null}, ${d.remarks || null})
      RETURNING *
    `);
    res.json({ success: true, license: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/drug-licenses/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { status, validUpto, documentUrl, remarks } = req.body;
    await db.execute(sql`
      UPDATE drug_licenses SET
        status = COALESCE(${status || null}, status),
        valid_upto = COALESCE(${validUpto || null}, valid_upto),
        document_url = COALESCE(${documentUrl || null}, document_url),
        remarks = COALESCE(${remarks || null}, remarks),
        updated_at = now()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/schedule-classifications", async (req, res) => {
  try {
    const { scheduleType } = req.query;
    const sc = scheduleType && scheduleType !== "all" ? sql`AND sc.schedule_type = ${scheduleType}` : sql``;
    const rows = await db.execute(sql`
      SELECT sc.*, i.name as item_name, i.item_code, i.unit_of_measure
      FROM schedule_classifications sc
      JOIN inv_items i ON i.id = sc.item_id
      WHERE 1=1 ${sc}
      ORDER BY sc.schedule_type, i.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/schedule-classifications", async (req, res) => {
  try {
    const body = z.object({
      itemId: z.number(),
      scheduleType: z.enum(["H", "H1", "X", "G", "narcotic", "psychotropic", "OTC"]),
      requiresPrescription: z.boolean().optional(),
      requiresRegisterEntry: z.boolean().optional(),
      remarks: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const reqPrsc = d.requiresPrescription ?? ["H", "H1", "X", "narcotic", "psychotropic"].includes(d.scheduleType);
    const reqReg = d.requiresRegisterEntry ?? ["X", "narcotic", "psychotropic"].includes(d.scheduleType);
    const exists = await db.execute(sql`SELECT id FROM schedule_classifications WHERE item_id = ${d.itemId}`);
    if (exists.rows.length > 0) {
      await db.execute(sql`
        UPDATE schedule_classifications SET schedule_type = ${d.scheduleType},
          requires_prescription = ${reqPrsc}, requires_register_entry = ${reqReg},
          remarks = ${d.remarks || null} WHERE item_id = ${d.itemId}
      `);
    } else {
      await db.execute(sql`
        INSERT INTO schedule_classifications (item_id, schedule_type, requires_prescription, requires_register_entry, remarks)
        VALUES (${d.itemId}, ${d.scheduleType}, ${reqPrsc}, ${reqReg}, ${d.remarks || null})
      `);
    }
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.delete("/inventory/schedule-classifications/:itemId", async (req, res) => {
  try {
    const itemId = parseInt(req.params.itemId);
    if (isNaN(itemId)) { res.status(400).json({ error: "Invalid ID" }); return; }
    await db.execute(sql`DELETE FROM schedule_classifications WHERE item_id = ${itemId}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/controlled-register", async (req, res) => {
  try {
    const { itemId, batchNo, dateFrom, dateTo, branchId } = req.query;
    const ic = itemId ? sql`AND csr.item_id = ${itemId}` : sql``;
    const bc = batchNo ? sql`AND csr.batch_no = ${batchNo}` : sql``;
    const df = dateFrom ? sql`AND csr.transaction_date >= ${dateFrom}::date` : sql``;
    const dt = dateTo ? sql`AND csr.transaction_date <= ${dateTo}::date` : sql``;
    const brc = branchId ? sql`AND csr.branch_id = ${branchId}` : sql``;
    const rows = await db.execute(sql`
      SELECT csr.*, i.name as item_name, i.item_code,
        sc.schedule_type
      FROM controlled_substance_register csr
      JOIN inv_items i ON i.id = csr.item_id
      LEFT JOIN schedule_classifications sc ON sc.item_id = csr.item_id
      WHERE 1=1 ${ic} ${bc} ${df} ${dt} ${brc}
      ORDER BY csr.transaction_date ASC, csr.id ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/controlled-register/items", async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT DISTINCT i.id, i.name, i.item_code, sc.schedule_type
      FROM controlled_substance_register csr
      JOIN inv_items i ON i.id = csr.item_id
      LEFT JOIN schedule_classifications sc ON sc.item_id = i.id
      ORDER BY i.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/controlled-register", async (req, res) => {
  try {
    const body = z.object({
      itemId: z.number(),
      branchId: z.number().nullable().optional(),
      batchNo: z.string().optional(),
      transactionType: z.enum(["receipt", "issue", "return", "destruction"]),
      transactionDate: z.string().optional(),
      quantity: z.number().positive(),
      patientId: z.string().optional(),
      patientName: z.string().optional(),
      prescriptionNumber: z.string().optional(),
      doctorName: z.string().optional(),
      doctorRegNumber: z.string().optional(),
      witnessName: z.string().optional(),
      enteredBy: z.string().optional(),
      remarks: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;

    if (["issue", "destruction"].includes(d.transactionType)) {
      if (!d.witnessName) { res.status(400).json({ error: "Witness name is required for issue/destruction" }); return; }
      if (d.transactionType === "issue") {
        if (!d.prescriptionNumber) { res.status(400).json({ error: "Prescription number is required for controlled substance issue" }); return; }
        if (!d.doctorName) { res.status(400).json({ error: "Doctor name is required" }); return; }
        if (!d.patientName) { res.status(400).json({ error: "Patient name is required" }); return; }
      }
    }

    const batchCond = d.batchNo ? sql`AND batch_no = ${d.batchNo}` : sql`AND (batch_no IS NULL OR batch_no = '')`;
    const branchCond = d.branchId ? sql`AND branch_id = ${d.branchId}` : sql`AND branch_id IS NULL`;
    const lastBalance = await db.execute(sql`
      SELECT balance_after FROM controlled_substance_register
      WHERE item_id = ${d.itemId} ${batchCond} ${branchCond}
      ORDER BY transaction_date DESC, id DESC LIMIT 1
    `);
    const currentBalance = lastBalance.rows.length > 0 ? parseFloat((lastBalance.rows[0] as any).balance_after) : 0;

    let newBalance: number;
    if (d.transactionType === "receipt" || d.transactionType === "return") {
      newBalance = currentBalance + d.quantity;
    } else {
      newBalance = currentBalance - d.quantity;
    }

    if (newBalance < 0) {
      res.status(400).json({
        error: `Insufficient balance. Current: ${currentBalance}, Requested: ${d.quantity}. This would result in negative balance.`,
        currentBalance,
        requestedQty: d.quantity,
      });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO controlled_substance_register
        (item_id, branch_id, batch_no, transaction_type, transaction_date, quantity, balance_after,
         patient_id, patient_name, prescription_number, doctor_name, doctor_reg_number,
         witness_name, entered_by, remarks)
      VALUES (${d.itemId}, ${d.branchId || null}, ${d.batchNo || null}, ${d.transactionType},
        ${d.transactionDate || new Date().toISOString().split("T")[0]}, ${d.quantity}, ${newBalance},
        ${d.patientId || null}, ${d.patientName || null}, ${d.prescriptionNumber || null},
        ${d.doctorName || null}, ${d.doctorRegNumber || null},
        ${d.witnessName || null}, ${d.enteredBy || null}, ${d.remarks || null})
      RETURNING *
    `);

    if (d.transactionType === "issue" && d.prescriptionNumber) {
      await db.execute(sql`
        INSERT INTO prescription_links (controlled_register_id, prescription_number, doctor_name, doctor_reg_number, patient_name, patient_id, verified_by)
        VALUES (${(result.rows[0] as any).id}, ${d.prescriptionNumber}, ${d.doctorName || null},
          ${d.doctorRegNumber || null}, ${d.patientName || null}, ${d.patientId || null}, ${d.enteredBy || null})
      `);
    }

    res.json({ success: true, entry: result.rows[0], newBalance });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/controlled-register/:id/correction", async (req, res) => {
  try {
    const refId = parseInt(req.params.id);
    if (isNaN(refId)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const body = z.object({
      correctionReason: z.string().min(1),
      countersignedBy: z.string().min(1),
      correctedQuantity: z.number().positive(),
      transactionType: z.enum(["receipt", "issue", "return", "destruction"]),
      enteredBy: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;

    const origRow = await db.execute(sql`SELECT * FROM controlled_substance_register WHERE id = ${refId}`);
    if (!origRow.rows[0]) { res.status(404).json({ error: "Original entry not found" }); return; }
    const orig = origRow.rows[0] as any;

    const batchCond = orig.batch_no ? sql`AND batch_no = ${orig.batch_no}` : sql`AND (batch_no IS NULL OR batch_no = '')`;
    const branchCond = orig.branch_id ? sql`AND branch_id = ${orig.branch_id}` : sql`AND branch_id IS NULL`;
    const lastBalance = await db.execute(sql`
      SELECT balance_after FROM controlled_substance_register
      WHERE item_id = ${orig.item_id} ${batchCond} ${branchCond}
      ORDER BY transaction_date DESC, id DESC LIMIT 1
    `);
    const currentBalance = lastBalance.rows.length > 0 ? parseFloat((lastBalance.rows[0] as any).balance_after) : 0;

    let newBalance: number;
    if (d.transactionType === "receipt" || d.transactionType === "return") {
      newBalance = currentBalance + d.correctedQuantity;
    } else {
      newBalance = currentBalance - d.correctedQuantity;
    }

    if (newBalance < 0) {
      res.status(400).json({
        error: `Correction would result in negative balance. Current: ${currentBalance}, Correction qty: ${d.correctedQuantity}`,
        currentBalance,
      });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO controlled_substance_register
        (item_id, branch_id, batch_no, transaction_type, transaction_date, quantity, balance_after,
         entered_by, is_correction, correction_ref_id, correction_reason, countersigned_by, remarks)
      VALUES (${orig.item_id}, ${orig.branch_id}, ${orig.batch_no}, ${d.transactionType},
        CURRENT_DATE, ${d.correctedQuantity}, ${newBalance},
        ${d.enteredBy || null}, true, ${refId}, ${d.correctionReason}, ${d.countersignedBy},
        ${'Correction to entry #' + refId})
      RETURNING *
    `);
    res.json({ success: true, entry: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/controlled-register/reconciliation", async (req, res) => {
  try {
    const { month, year } = req.query;
    const m = parseInt(month as string) || new Date().getMonth() + 1;
    const y = parseInt(year as string) || new Date().getFullYear();
    const startDate = `${y}-${String(m).padStart(2, "0")}-01`;
    const endDate = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;

    const rows = await db.execute(sql`
      SELECT csr.item_id, i.name as item_name, i.item_code, csr.batch_no,
        sc.schedule_type,
        (SELECT COALESCE(balance_after, 0) FROM controlled_substance_register
         WHERE item_id = csr.item_id AND (batch_no IS NOT DISTINCT FROM csr.batch_no)
           AND transaction_date < ${startDate}::date
         ORDER BY transaction_date DESC, id DESC LIMIT 1) as opening_balance,
        COALESCE(SUM(CASE WHEN csr.transaction_type IN ('receipt','return') THEN csr.quantity ELSE 0 END), 0) as total_received,
        COALESCE(SUM(CASE WHEN csr.transaction_type IN ('issue','destruction') THEN csr.quantity ELSE 0 END), 0) as total_issued,
        (SELECT COALESCE(balance_after, 0) FROM controlled_substance_register
         WHERE item_id = csr.item_id AND (batch_no IS NOT DISTINCT FROM csr.batch_no)
           AND transaction_date < ${endDate}::date
         ORDER BY transaction_date DESC, id DESC LIMIT 1) as closing_balance
      FROM controlled_substance_register csr
      JOIN inv_items i ON i.id = csr.item_id
      LEFT JOIN schedule_classifications sc ON sc.item_id = csr.item_id
      WHERE csr.transaction_date >= ${startDate}::date AND csr.transaction_date < ${endDate}::date
      GROUP BY csr.item_id, i.name, i.item_code, csr.batch_no, sc.schedule_type
      ORDER BY i.name, csr.batch_no
    `);
    res.json({ month: m, year: y, items: rows.rows });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/controlled-register/cdsco-report", async (req, res) => {
  try {
    const { itemId, dateFrom, dateTo } = req.query;
    if (!itemId) { res.status(400).json({ error: "itemId required" }); return; }
    const df = dateFrom ? sql`AND csr.transaction_date >= ${dateFrom}::date` : sql``;
    const dt = dateTo ? sql`AND csr.transaction_date <= ${dateTo}::date` : sql``;
    const itemRow = await db.execute(sql`
      SELECT i.*, sc.schedule_type FROM inv_items i
      LEFT JOIN schedule_classifications sc ON sc.item_id = i.id
      WHERE i.id = ${itemId}
    `);
    if (!itemRow.rows[0]) { res.status(404).json({ error: "Item not found" }); return; }
    const rows = await db.execute(sql`
      SELECT csr.*, pl.doctor_reg_number as pl_doctor_reg
      FROM controlled_substance_register csr
      LEFT JOIN prescription_links pl ON pl.controlled_register_id = csr.id
      WHERE csr.item_id = ${itemId} ${df} ${dt}
      ORDER BY csr.transaction_date ASC, csr.id ASC
    `);
    res.json({ item: itemRow.rows[0], transactions: rows.rows });
  } catch (err) { dbError(res, err); }
});

// ─── Cold Chain & Storage Condition Tracking ───

router.get("/inventory/cold-chain/zones", async (req, res) => {
  try {
    const { branchId } = req.query;
    const bc = branchId ? sql`AND sz.branch_id = ${branchId}` : sql``;
    const rows = await db.execute(sql`
      SELECT sz.*,
        (SELECT json_build_object(
          'temperature_celsius', tl.temperature_celsius,
          'humidity_percent', tl.humidity_percent,
          'logged_at', tl.logged_at,
          'is_breach', tl.is_breach
        ) FROM temperature_logs tl WHERE tl.zone_id = sz.id ORDER BY tl.logged_at DESC LIMIT 1) as latest_reading,
        (SELECT COUNT(*) FROM cold_chain_alerts ca WHERE ca.zone_id = sz.id AND ca.resolved_at IS NULL) as open_alerts,
        (SELECT COUNT(*) FROM item_storage_zone_mapping ism WHERE ism.required_zone_type = sz.zone_type) as mapped_items_count
      FROM storage_zones sz
      WHERE sz.is_active = true ${bc}
      ORDER BY sz.zone_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/cold-chain/zones/stats", async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM storage_zones WHERE is_active = true) as total_zones,
        (SELECT COUNT(*) FROM cold_chain_alerts WHERE resolved_at IS NULL) as open_alerts,
        (SELECT COUNT(*) FROM temperature_logs WHERE is_breach = true AND logged_at >= CURRENT_DATE - INTERVAL '24 hours') as breaches_24h,
        (SELECT COUNT(*) FROM temperature_logs WHERE logged_at >= CURRENT_DATE) as readings_today,
        (SELECT COUNT(*) FROM item_storage_zone_mapping) as mapped_items,
        (SELECT COUNT(DISTINCT zone_type) FROM storage_zones WHERE is_active = true) as zone_types
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/cold-chain/zones", async (req, res) => {
  try {
    const body = z.object({
      branchId: z.number().nullable().optional(),
      zoneName: z.string().min(1),
      zoneType: z.enum(["ambient", "refrigerated", "frozen", "controlled_room_temp"]),
      minTempCelsius: z.number().nullable().optional(),
      maxTempCelsius: z.number().nullable().optional(),
      minHumidityPercent: z.number().nullable().optional(),
      maxHumidityPercent: z.number().nullable().optional(),
      locationDescription: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const zoneBranchId = requireUserBranchId(req, res, d.branchId);
    if (zoneBranchId === null) return;
    if (d.minTempCelsius != null && d.maxTempCelsius != null && d.minTempCelsius >= d.maxTempCelsius) {
      res.status(400).json({ error: "Min temperature must be less than max temperature" }); return;
    }
    const result = await db.execute(sql`
      INSERT INTO storage_zones (branch_id, zone_name, zone_type, min_temp_celsius, max_temp_celsius, min_humidity_percent, max_humidity_percent, location_description)
      VALUES (${zoneBranchId}, ${d.zoneName}, ${d.zoneType}, ${d.minTempCelsius ?? null}, ${d.maxTempCelsius ?? null},
        ${d.minHumidityPercent ?? null}, ${d.maxHumidityPercent ?? null}, ${d.locationDescription || null})
      RETURNING *
    `);
    res.json({ success: true, zone: result.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/cold-chain/zones/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const cur = await db.execute(sql`SELECT branch_id FROM storage_zones WHERE id = ${id}`);
    if (!cur.rows[0]) { res.status(404).json({ error: "Zone not found" }); return; }
    if (!assertBranchAllowed(req, res, (cur.rows[0] as any).branch_id, { allowNull: true })) return;
    const { zoneName, minTempCelsius, maxTempCelsius, minHumidityPercent, maxHumidityPercent, locationDescription, isActive } = req.body;
    await db.execute(sql`
      UPDATE storage_zones SET
        zone_name = COALESCE(${zoneName || null}, zone_name),
        min_temp_celsius = COALESCE(${minTempCelsius ?? null}, min_temp_celsius),
        max_temp_celsius = COALESCE(${maxTempCelsius ?? null}, max_temp_celsius),
        min_humidity_percent = COALESCE(${minHumidityPercent ?? null}, min_humidity_percent),
        max_humidity_percent = COALESCE(${maxHumidityPercent ?? null}, max_humidity_percent),
        location_description = COALESCE(${locationDescription || null}, location_description),
        is_active = COALESCE(${isActive ?? null}, is_active),
        updated_at = now()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/cold-chain/item-mappings", async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT ism.*, i.name as item_name, i.item_code, i.unit_of_measure
      FROM item_storage_zone_mapping ism
      JOIN inv_items i ON i.id = ism.item_id
      ORDER BY ism.required_zone_type, i.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/cold-chain/item-mappings", async (req, res) => {
  try {
    const body = z.object({
      itemId: z.number(),
      requiredZoneType: z.enum(["ambient", "refrigerated", "frozen", "controlled_room_temp"]),
      specialInstructions: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;
    const exists = await db.execute(sql`SELECT id FROM item_storage_zone_mapping WHERE item_id = ${d.itemId}`);
    if (exists.rows.length > 0) {
      await db.execute(sql`UPDATE item_storage_zone_mapping SET required_zone_type = ${d.requiredZoneType}, special_instructions = ${d.specialInstructions || null} WHERE item_id = ${d.itemId}`);
    } else {
      await db.execute(sql`INSERT INTO item_storage_zone_mapping (item_id, required_zone_type, special_instructions) VALUES (${d.itemId}, ${d.requiredZoneType}, ${d.specialInstructions || null})`);
    }
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.delete("/inventory/cold-chain/item-mappings/:itemId", async (req, res) => {
  try {
    const itemId = parseInt(req.params.itemId);
    if (isNaN(itemId)) { res.status(400).json({ error: "Invalid ID" }); return; }
    await db.execute(sql`DELETE FROM item_storage_zone_mapping WHERE item_id = ${itemId}`);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/cold-chain/temperature-logs", async (req, res) => {
  try {
    const { zoneId, dateFrom, dateTo, breachOnly } = req.query;
    const zc = zoneId ? sql`AND tl.zone_id = ${zoneId}` : sql``;
    const df = dateFrom ? sql`AND tl.logged_at >= ${dateFrom}::date` : sql``;
    const dt = dateTo ? sql`AND tl.logged_at <= (${dateTo}::date + INTERVAL '1 day')` : sql``;
    const bc = breachOnly === "true" ? sql`AND tl.is_breach = true` : sql``;
    const rows = await db.execute(sql`
      SELECT tl.*, sz.zone_name, sz.zone_type, sz.min_temp_celsius, sz.max_temp_celsius
      FROM temperature_logs tl
      JOIN storage_zones sz ON sz.id = tl.zone_id
      WHERE 1=1 ${zc} ${df} ${dt} ${bc}
      ORDER BY tl.logged_at DESC
      LIMIT 500
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/cold-chain/temperature-logs", async (req, res) => {
  try {
    const body = z.object({
      zoneId: z.number(),
      temperatureCelsius: z.number(),
      humidityPercent: z.number().nullable().optional(),
      loggedBy: z.enum(["manual", "sensor"]).optional(),
      deviceId: z.string().optional(),
      loggedAt: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;

    const zone = await db.execute(sql`SELECT * FROM storage_zones WHERE id = ${d.zoneId}`);
    if (!zone.rows[0]) { res.status(404).json({ error: "Zone not found" }); return; }
    const z2 = zone.rows[0] as any;
    if (!assertBranchAllowed(req, res, z2.branch_id, { allowNull: true })) return;

    let isBreach = false;
    const alerts: string[] = [];
    if (z2.min_temp_celsius != null && d.temperatureCelsius < parseFloat(z2.min_temp_celsius)) {
      isBreach = true; alerts.push("temp_low");
    }
    if (z2.max_temp_celsius != null && d.temperatureCelsius > parseFloat(z2.max_temp_celsius)) {
      isBreach = true; alerts.push("temp_high");
    }
    if (d.humidityPercent != null) {
      if (z2.min_humidity_percent != null && d.humidityPercent < parseFloat(z2.min_humidity_percent)) {
        isBreach = true; alerts.push("humidity_low");
      }
      if (z2.max_humidity_percent != null && d.humidityPercent > parseFloat(z2.max_humidity_percent)) {
        isBreach = true; alerts.push("humidity_high");
      }
    }

    const loggedAt = d.loggedAt || new Date().toISOString();
    const result = await db.execute(sql`
      INSERT INTO temperature_logs (zone_id, branch_id, logged_at, temperature_celsius, humidity_percent, logged_by, device_id, is_breach)
      VALUES (${d.zoneId}, ${z2.branch_id}, ${loggedAt}::timestamptz, ${d.temperatureCelsius}, ${d.humidityPercent ?? null},
        ${d.loggedBy || "manual"}, ${d.deviceId || null}, ${isBreach})
      RETURNING *
    `);

    if (isBreach) {
      const affectedItems = await db.execute(sql`
        SELECT i.id, i.name, i.item_code FROM inv_items i
        JOIN item_storage_zone_mapping ism ON ism.item_id = i.id
        WHERE ism.required_zone_type = ${z2.zone_type}
      `);
      for (const alertType of alerts) {
        await db.execute(sql`
          INSERT INTO cold_chain_alerts (zone_id, branch_id, alert_type, triggered_at, affected_items, temperature_logged, humidity_logged)
          VALUES (${d.zoneId}, ${z2.branch_id}, ${alertType}, ${loggedAt}::timestamptz,
            ${JSON.stringify(affectedItems.rows)}::jsonb,
            ${d.temperatureCelsius}, ${d.humidityPercent ?? null})
        `);
      }
      try {
        await db.execute(sql`
          INSERT INTO inv_notifications (branch_id, type, title, message, severity, module, reference_type, reference_id)
          VALUES (${z2.branch_id}, 'cold_chain_breach',
            ${'Cold Chain Breach: ' + z2.zone_name},
            ${'Temperature ' + d.temperatureCelsius + '°C recorded in ' + z2.zone_name + ' (Acceptable: ' + z2.min_temp_celsius + '–' + z2.max_temp_celsius + '°C). ' + affectedItems.rows.length + ' item(s) may be affected.'},
            'critical', 'inventory', 'cold_chain', ${String(d.zoneId)})
        `);
      } catch (_) {}
    }

    res.json({ success: true, log: result.rows[0], isBreach, alerts });
  } catch (err) { dbError(res, err); }
});

router.post("/temperature/log", async (req, res) => {
  try {
    const body = z.object({
      deviceId: z.string(),
      zoneId: z.number(),
      temperature: z.number(),
      humidity: z.number().nullable().optional(),
      timestamp: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;

    const zone = await db.execute(sql`SELECT * FROM storage_zones WHERE id = ${d.zoneId}`);
    if (!zone.rows[0]) { res.status(404).json({ error: "Zone not found" }); return; }
    const z2 = zone.rows[0] as any;
    if (!assertBranchAllowed(req, res, z2.branch_id, { allowNull: true })) return;

    let isBreach = false;
    const alerts: string[] = [];
    if (z2.min_temp_celsius != null && d.temperature < parseFloat(z2.min_temp_celsius)) { isBreach = true; alerts.push("temp_low"); }
    if (z2.max_temp_celsius != null && d.temperature > parseFloat(z2.max_temp_celsius)) { isBreach = true; alerts.push("temp_high"); }
    if (d.humidity != null) {
      if (z2.min_humidity_percent != null && d.humidity < parseFloat(z2.min_humidity_percent)) { isBreach = true; alerts.push("humidity_low"); }
      if (z2.max_humidity_percent != null && d.humidity > parseFloat(z2.max_humidity_percent)) { isBreach = true; alerts.push("humidity_high"); }
    }

    const loggedAt = d.timestamp || new Date().toISOString();
    const result = await db.execute(sql`
      INSERT INTO temperature_logs (zone_id, branch_id, logged_at, temperature_celsius, humidity_percent, logged_by, device_id, is_breach)
      VALUES (${d.zoneId}, ${z2.branch_id}, ${loggedAt}::timestamptz, ${d.temperature}, ${d.humidity ?? null}, 'sensor', ${d.deviceId}, ${isBreach})
      RETURNING *
    `);

    if (isBreach) {
      const affectedItems = await db.execute(sql`
        SELECT i.id, i.name, i.item_code FROM inv_items i
        JOIN item_storage_zone_mapping ism ON ism.item_id = i.id WHERE ism.required_zone_type = ${z2.zone_type}
      `);
      for (const alertType of alerts) {
        await db.execute(sql`
          INSERT INTO cold_chain_alerts (zone_id, branch_id, alert_type, triggered_at, affected_items, temperature_logged, humidity_logged)
          VALUES (${d.zoneId}, ${z2.branch_id}, ${alertType}, ${loggedAt}::timestamptz, ${JSON.stringify(affectedItems.rows)}::jsonb, ${d.temperature}, ${d.humidity ?? null})
        `);
      }
    }

    res.json({ success: true, log: result.rows[0], isBreach, alerts });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/cold-chain/alerts", async (req, res) => {
  try {
    const { zoneId, openOnly } = req.query;
    const zc = zoneId ? sql`AND ca.zone_id = ${zoneId}` : sql``;
    const oc = openOnly === "true" ? sql`AND ca.resolved_at IS NULL` : sql``;
    const rows = await db.execute(sql`
      SELECT ca.*, sz.zone_name, sz.zone_type, sz.min_temp_celsius, sz.max_temp_celsius
      FROM cold_chain_alerts ca
      JOIN storage_zones sz ON sz.id = ca.zone_id
      WHERE 1=1 ${zc} ${oc}
      ORDER BY ca.triggered_at DESC
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/cold-chain/alerts/:id/resolve", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { actionTaken } = req.body;
    if (!actionTaken) { res.status(400).json({ error: "Action taken is required" }); return; }
    const cur = await db.execute(sql`SELECT branch_id FROM cold_chain_alerts WHERE id = ${id}`);
    if (!cur.rows[0]) { res.status(404).json({ error: "Alert not found" }); return; }
    if (!assertBranchAllowed(req, res, (cur.rows[0] as any).branch_id, { allowNull: true })) return;
    await db.execute(sql`
      UPDATE cold_chain_alerts SET resolved_at = now(), action_taken = ${actionTaken} WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/cold-chain/temperature-logs/:id/acknowledge", async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { acknowledgedBy } = req.body;
    if (!acknowledgedBy) { res.status(400).json({ error: "Acknowledged by is required" }); return; }
    const cur = await db.execute(sql`SELECT branch_id FROM temperature_logs WHERE id = ${id}`);
    if (!cur.rows[0]) { res.status(404).json({ error: "Log not found" }); return; }
    if (!assertBranchAllowed(req, res, (cur.rows[0] as any).branch_id, { allowNull: true })) return;
    await db.execute(sql`
      UPDATE temperature_logs SET breach_acknowledged_by = ${acknowledgedBy}, breach_acknowledged_at = now() WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/cold-chain/breach-impact/:zoneId", async (req, res) => {
  try {
    const zoneId = parseInt(req.params.zoneId);
    if (isNaN(zoneId)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const zone = await db.execute(sql`SELECT * FROM storage_zones WHERE id = ${zoneId}`);
    if (!zone.rows[0]) { res.status(404).json({ error: "Zone not found" }); return; }
    const z2 = zone.rows[0] as any;

    const affectedBatches = await db.execute(sql`
      SELECT i.id as item_id, i.name as item_name, i.item_code,
        sb.batch_no, sb.expiry_date, sb.current_qty,
        ism.special_instructions,
        CASE
          WHEN ${z2.zone_type} IN ('refrigerated','frozen') THEN 'quarantine'
          ELSE 'continue_with_documentation'
        END as recommended_action
      FROM item_storage_zone_mapping ism
      JOIN inv_items i ON i.id = ism.item_id
      LEFT JOIN inv_stock_balance sb ON sb.item_id = i.id AND sb.current_qty > 0
      WHERE ism.required_zone_type = ${z2.zone_type}
      ORDER BY i.name
    `);

    const recentBreaches = await db.execute(sql`
      SELECT * FROM temperature_logs
      WHERE zone_id = ${zoneId} AND is_breach = true
      ORDER BY logged_at DESC LIMIT 10
    `);

    res.json({ zone: z2, affectedBatches: affectedBatches.rows, recentBreaches: recentBreaches.rows });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/cold-chain/trend/:zoneId", async (req, res) => {
  try {
    const zoneId = parseInt(req.params.zoneId);
    if (isNaN(zoneId)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { days } = req.query;
    const d = parseInt(days as string) || 7;
    const rows = await db.execute(sql`
      SELECT tl.logged_at, tl.temperature_celsius, tl.humidity_percent, tl.is_breach,
        sz.min_temp_celsius, sz.max_temp_celsius
      FROM temperature_logs tl
      JOIN storage_zones sz ON sz.id = tl.zone_id
      WHERE tl.zone_id = ${zoneId} AND tl.logged_at >= CURRENT_DATE - (${d} || ' days')::interval
      ORDER BY tl.logged_at ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/cold-chain/compliance-log", async (req, res) => {
  try {
    const { zoneId, date } = req.query;
    if (!zoneId) { res.status(400).json({ error: "zoneId required" }); return; }
    const targetDate = date || new Date().toISOString().split("T")[0];
    const zone = await db.execute(sql`SELECT * FROM storage_zones WHERE id = ${zoneId}`);
    if (!zone.rows[0]) { res.status(404).json({ error: "Zone not found" }); return; }
    const logs = await db.execute(sql`
      SELECT tl.* FROM temperature_logs tl
      WHERE tl.zone_id = ${zoneId} AND tl.logged_at::date = ${targetDate}::date
      ORDER BY tl.logged_at ASC
    `);
    res.json({ zone: zone.rows[0], date: targetDate, logs: logs.rows });
  } catch (err) { dbError(res, err); }
});

// ─── Narcotic & Controlled Substance Register (NDPS Act) ───

interface NarcoticBalanceRow { balance_after: string }
interface NarcoticRegisterRow { id: number; item_id: number; branch_id: number | null; batch_no: string | null; transaction_type: string; transaction_date: string; quantity: string; balance_after: string; patient_name: string | null; patient_age: number | null; patient_id: string | null; prescription_number: string | null; doctor_name: string | null; doctor_reg_number: string | null; witness_name: string | null; is_correction: boolean; correction_ref_id: number | null }
interface NarcoticItemRow { id: number; name: string; item_code: string; schedule_type: string }
interface NarcoticReconRow { id: number; physical_count: string }
interface NarcoticForm1Row { item_id: number; item_name: string; item_code: string; schedule_type: string; total_received: string; total_issued: string; total_destroyed: string; total_transferred: string; opening_balance: string | null; closing_balance: string | null }

(async () => {
  try {
    // The narcotic_register table is provisioned lazily (Drizzle schema only).
    // Guard FK + trigger setup so a fresh DB without the table does not
    // produce a noisy boot error. Once the table is created, this block
    // becomes effective on the next restart.
    const narcExists = await db.execute(sql`SELECT to_regclass('public.narcotic_register') AS r`);
    if (!(narcExists.rows[0] as { r: string | null })?.r) {
      return;
    }
    await db.execute(sql`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'narcotic_register_correction_ref_fk') THEN
          ALTER TABLE narcotic_register ADD CONSTRAINT narcotic_register_correction_ref_fk
            FOREIGN KEY (correction_ref_id) REFERENCES narcotic_register(id);
        END IF;
      END $$
    `);
    await db.execute(sql`
      CREATE OR REPLACE FUNCTION narcotic_register_immutable()
      RETURNS TRIGGER AS $fn$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          IF OLD.is_locked THEN
            RAISE EXCEPTION 'Cannot delete locked narcotic register entry (id=%)', OLD.id;
          END IF;
          RETURN OLD;
        END IF;
        IF TG_OP = 'UPDATE' THEN
          IF OLD.is_locked THEN
            RAISE EXCEPTION 'Cannot modify locked narcotic register entry (id=%)', OLD.id;
          END IF;
        END IF;
        RETURN NEW;
      END;
      $fn$ LANGUAGE plpgsql
    `);
    await db.execute(sql`DROP TRIGGER IF EXISTS trg_narcotic_register_immutable ON narcotic_register`);
    await db.execute(sql`
      CREATE TRIGGER trg_narcotic_register_immutable
        BEFORE UPDATE OR DELETE ON narcotic_register
        FOR EACH ROW
        EXECUTE FUNCTION narcotic_register_immutable()
    `);
  } catch (err) {
    console.error("Failed to initialize narcotic DB constraints:", err);
  }
})();

function narcBranchScope(req: Request, tableAlias = "nr") {
  if (req.user!.role === "org_admin") return sql``;
  const bid = req.user!.branchId;
  if (!bid) return sql`AND FALSE`;
  return sql`AND ${sql.raw(tableAlias)}.branch_id = ${Number(bid)}`;
}

router.get("/inventory/narcotic-register", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const { itemId, batchNo, dateFrom, dateTo } = req.query;
    const ic = itemId ? sql`AND nr.item_id = ${itemId}` : sql``;
    const bc = batchNo ? sql`AND nr.batch_no = ${batchNo}` : sql``;
    const df = dateFrom ? sql`AND nr.transaction_date >= ${dateFrom}::date` : sql``;
    const dt = dateTo ? sql`AND nr.transaction_date <= ${dateTo}::date` : sql``;
    const brc = narcBranchScope(req, "nr");
    const rows = await db.execute(sql`
      SELECT nr.*, i.name as item_name, i.item_code,
        sc.schedule_type
      FROM narcotic_register nr
      JOIN inv_items i ON i.id = nr.item_id
      LEFT JOIN schedule_classifications sc ON sc.item_id = nr.item_id
      WHERE 1=1 ${ic} ${bc} ${df} ${dt} ${brc}
      ORDER BY nr.transaction_date ASC, nr.id ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/narcotic-register/items", requireAuth, requireRbac("inventory",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT DISTINCT i.id, i.name, i.item_code, sc.schedule_type
      FROM schedule_classifications sc
      JOIN inv_items i ON i.id = sc.item_id
      WHERE sc.schedule_type IN ('narcotic', 'psychotropic', 'X')
      ORDER BY i.name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/narcotic-register/stats", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const bs = narcBranchScope(req, "nr");
    const bsR = narcBranchScope(req, "nsr");
    const bsA = narcBranchScope(req, "nva");
    const stats = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM narcotic_register nr WHERE 1=1 ${bs}) as total_entries,
        (SELECT COUNT(*) FROM narcotic_register nr WHERE transaction_date >= CURRENT_DATE - INTERVAL '30 days' ${bs}) as recent_entries,
        (SELECT COUNT(*) FROM narcotic_register nr WHERE transaction_type = 'destruction' ${bs}) as destruction_records,
        (SELECT COUNT(*) FROM narcotic_register nr WHERE is_correction = true ${bs}) as correction_entries,
        (SELECT COUNT(*) FROM narcotic_stock_reconciliation nsr WHERE 1=1 ${bsR}) as total_reconciliations,
        (SELECT COUNT(*) FROM narcotic_variance_alerts nva WHERE status = 'open' ${bsA}) as open_alerts,
        (SELECT COUNT(*) FROM narcotic_stock_reconciliation nsr WHERE reconciliation_date >= CURRENT_DATE - INTERVAL '7 days' ${bsR}) as recent_reconciliations
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/narcotic-register", requireAuth, requireRbac("inventory",null,null,"create"), async (req, res) => {
  try {
    const body = z.object({
      itemId: z.number(),
      branchId: z.number().nullable().optional(),
      batchNo: z.string().optional(),
      transactionType: z.enum(["receipt", "issue", "return", "destruction", "transfer"]),
      transactionDate: z.string().optional(),
      quantity: z.number().positive(),
      patientName: z.string().optional(),
      patientAge: z.number().optional(),
      patientId: z.string().optional(),
      patientRefId: z.number().nullable().optional(),
      prescriptionNumber: z.string().optional(),
      doctorName: z.string().optional(),
      doctorRegNumber: z.string().optional(),
      witnessName: z.string().optional(),
      witnessDesignation: z.string().optional(),
      destructionWitness1: z.string().optional(),
      destructionWitness2: z.string().optional(),
      destructionMethod: z.string().optional(),
      remarks: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;

    if (req.user!.role !== "org_admin") {
      d.branchId = req.user!.branchId ?? undefined;
    }

    const today = new Date().toISOString().split("T")[0];
    const txDate = d.transactionDate || today;
    if (txDate > today) {
      res.status(400).json({ error: "Future-dated entries are not allowed" });
      return;
    }
    if (txDate < today) {
      res.status(400).json({ error: "Backdated entries are not allowed. Use corrections to amend prior records." });
      return;
    }

    if (d.transactionType === "issue") {
      if (!d.prescriptionNumber) { res.status(400).json({ error: "Prescription number is required for narcotic issue" }); return; }
      if (!d.doctorRegNumber) { res.status(400).json({ error: "Doctor registration number is required for narcotic issue" }); return; }
      if (!d.doctorName) { res.status(400).json({ error: "Doctor name is required for narcotic issue" }); return; }
      if (!d.patientName) { res.status(400).json({ error: "Patient name is required for narcotic issue" }); return; }
      if (!d.patientAge) { res.status(400).json({ error: "Patient age is required for narcotic issue" }); return; }
      if (!d.patientId) { res.status(400).json({ error: "Patient ID is required for narcotic issue" }); return; }
      if (!d.witnessName) { res.status(400).json({ error: "Witness name is required for narcotic issue" }); return; }
    }

    if (d.transactionType === "destruction") {
      if (!d.destructionWitness1) { res.status(400).json({ error: "First destruction witness is required" }); return; }
      if (!d.destructionWitness2) { res.status(400).json({ error: "Second destruction witness is required" }); return; }
      if (!d.destructionMethod) { res.status(400).json({ error: "Destruction method is required" }); return; }
      if (!d.witnessName) { res.status(400).json({ error: "Witness name is required for destruction" }); return; }
      if (!d.remarks) { res.status(400).json({ error: "Remarks are required for destruction records" }); return; }
    }

    const batchCond = d.batchNo ? sql`AND batch_no = ${d.batchNo}` : sql`AND (batch_no IS NULL OR batch_no = '')`;
    const branchCond = d.branchId ? sql`AND branch_id = ${d.branchId}` : sql`AND branch_id IS NULL`;

    await db.execute(sql`BEGIN`);
    try {
      await db.execute(sql`LOCK TABLE narcotic_register IN SHARE ROW EXCLUSIVE MODE`);
      const lastBalance = await db.execute(sql`
        SELECT balance_after FROM narcotic_register
        WHERE item_id = ${d.itemId} ${batchCond} ${branchCond}
        ORDER BY transaction_date DESC, id DESC LIMIT 1
      `);
      const priorRow = lastBalance.rows[0] as unknown as NarcoticBalanceRow | undefined;
      const currentBalance = priorRow ? parseFloat(priorRow.balance_after) : 0;

      let newBalance: number;
      if (d.transactionType === "receipt" || d.transactionType === "return") {
        newBalance = currentBalance + d.quantity;
      } else {
        newBalance = currentBalance - d.quantity;
      }

      if (newBalance < 0) {
        await db.execute(sql`ROLLBACK`);
        res.status(400).json({
          error: `Insufficient balance. Current: ${currentBalance}, Requested: ${d.quantity}`,
          currentBalance,
          requestedQty: d.quantity,
        });
        return;
      }

      const result = await db.execute(sql`
        INSERT INTO narcotic_register
          (item_id, branch_id, batch_no, transaction_type, transaction_date, quantity, balance_after,
           patient_name, patient_age, patient_id, patient_ref_id, prescription_number, doctor_name, doctor_reg_number,
           witness_name, witness_designation, entered_by, is_locked,
           destruction_witness1, destruction_witness2, destruction_method, remarks)
        VALUES (${d.itemId}, ${d.branchId || null}, ${d.batchNo || null}, ${d.transactionType},
          ${txDate}, ${d.quantity}, ${newBalance},
          ${d.patientName || null}, ${d.patientAge || null}, ${d.patientId || null}, ${d.patientRefId || null},
          ${d.prescriptionNumber || null}, ${d.doctorName || null}, ${d.doctorRegNumber || null},
          ${d.witnessName || null}, ${d.witnessDesignation || null}, ${req.user!.username}, true,
          ${d.destructionWitness1 || null}, ${d.destructionWitness2 || null},
          ${d.destructionMethod || null}, ${d.remarks || null})
        RETURNING *
      `);

      await db.execute(sql`COMMIT`);
      res.json({ success: true, entry: result.rows[0], newBalance });
    } catch (txErr) {
      await db.execute(sql`ROLLBACK`);
      throw txErr;
    }
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/narcotic-register/:id/correction", requireAuth, requireRbac("inventory",null,null,"create"), async (req, res) => {
  try {
    const refId = (paramId(req.params.id) ?? NaN);
    if (isNaN(refId)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const body = z.object({
      correctionReason: z.string().min(1),
      countersignedBy: z.string().min(1),
      correctedQuantity: z.number().positive(),
      transactionType: z.enum(["receipt", "issue", "return", "destruction", "transfer"]),
      witnessName: z.string().min(1),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;

    const origRow = await db.execute(sql`SELECT * FROM narcotic_register WHERE id = ${refId}`);
    if (!origRow.rows[0]) { res.status(404).json({ error: "Original entry not found" }); return; }
    const orig = origRow.rows[0] as unknown as NarcoticRegisterRow;

    if (req.user!.role !== "org_admin" && orig.branch_id !== null && orig.branch_id !== req.user!.branchId) {
      res.status(403).json({ error: "Cannot correct entries from another branch" });
      return;
    }

    const batchCond = orig.batch_no ? sql`AND batch_no = ${orig.batch_no}` : sql`AND (batch_no IS NULL OR batch_no = '')`;
    const branchCond = orig.branch_id ? sql`AND branch_id = ${orig.branch_id}` : sql`AND branch_id IS NULL`;

    await db.execute(sql`BEGIN`);
    try {
      await db.execute(sql`LOCK TABLE narcotic_register IN SHARE ROW EXCLUSIVE MODE`);
      const lastBalance = await db.execute(sql`
        SELECT balance_after FROM narcotic_register
        WHERE item_id = ${orig.item_id} ${batchCond} ${branchCond}
        ORDER BY transaction_date DESC, id DESC LIMIT 1
      `);
      const priorRow = lastBalance.rows[0] as unknown as NarcoticBalanceRow | undefined;
      const currentBalance = priorRow ? parseFloat(priorRow.balance_after) : 0;

      let newBalance: number;
      if (d.transactionType === "receipt" || d.transactionType === "return") {
        newBalance = currentBalance + d.correctedQuantity;
      } else {
        newBalance = currentBalance - d.correctedQuantity;
      }

      if (newBalance < 0) {
        await db.execute(sql`ROLLBACK`);
        res.status(400).json({
          error: `Correction would result in negative balance. Current: ${currentBalance}, Correction qty: ${d.correctedQuantity}`,
          currentBalance,
        });
        return;
      }

      const result = await db.execute(sql`
        INSERT INTO narcotic_register
          (item_id, branch_id, batch_no, transaction_type, transaction_date, quantity, balance_after,
           entered_by, is_locked, is_correction, correction_ref_id, correction_reason,
           countersigned_by, witness_name, remarks)
        VALUES (${orig.item_id}, ${orig.branch_id}, ${orig.batch_no}, ${d.transactionType},
          CURRENT_DATE, ${d.correctedQuantity}, ${newBalance},
          ${req.user!.username}, true, true, ${refId}, ${d.correctionReason},
          ${d.countersignedBy}, ${d.witnessName},
          ${'Correction to entry #' + refId})
        RETURNING *
      `);

      await db.execute(sql`COMMIT`);
      res.json({ success: true, entry: result.rows[0] });
    } catch (txErr) {
      await db.execute(sql`ROLLBACK`);
      throw txErr;
    }
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/narcotic-reconciliation", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const { itemId, dateFrom, dateTo } = req.query;
    const ic = itemId ? sql`AND nsr.item_id = ${itemId}` : sql``;
    const df = dateFrom ? sql`AND nsr.reconciliation_date >= ${dateFrom}::date` : sql``;
    const dt = dateTo ? sql`AND nsr.reconciliation_date <= ${dateTo}::date` : sql``;
    const rows = await db.execute(sql`
      SELECT nsr.*, i.name as item_name, i.item_code, sc.schedule_type
      FROM narcotic_stock_reconciliation nsr
      JOIN inv_items i ON i.id = nsr.item_id
      LEFT JOIN schedule_classifications sc ON sc.item_id = nsr.item_id
      WHERE 1=1 ${ic} ${df} ${dt} ${narcBranchScope(req, "nsr")}
      ORDER BY nsr.reconciliation_date DESC, nsr.id DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/narcotic-reconciliation", requireAuth, requireRbac("inventory",null,null,"create"), async (req, res) => {
  try {
    const body = z.object({
      itemId: z.number(),
      branchId: z.number().nullable().optional(),
      batchNo: z.string().optional(),
      reconciliationDate: z.string(),
      reconciliationType: z.enum(["daily", "monthly"]).optional(),
      physicalCount: z.number().min(0),
      witnessName: z.string().min(1),
      witnessDesignation: z.string().optional(),
      remarks: z.string().optional(),
    }).safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
    const d = body.data;

    if (req.user!.role !== "org_admin") {
      d.branchId = req.user!.branchId ?? undefined;
    }

    const batchCond = d.batchNo ? sql`AND batch_no = ${d.batchNo}` : sql`AND (batch_no IS NULL OR batch_no = '')`;
    const branchCond = d.branchId ? sql`AND branch_id = ${d.branchId}` : sql`AND branch_id IS NULL`;
    const lastBalance = await db.execute(sql`
      SELECT balance_after FROM narcotic_register
      WHERE item_id = ${d.itemId} ${batchCond} ${branchCond}
      ORDER BY transaction_date DESC, id DESC LIMIT 1
    `);
    const priorBalRow = lastBalance.rows[0] as unknown as NarcoticBalanceRow | undefined;
    const systemBalance = priorBalRow ? parseFloat(priorBalRow.balance_after) : 0;
    const variance = d.physicalCount - systemBalance;

    const result = await db.execute(sql`
      INSERT INTO narcotic_stock_reconciliation
        (item_id, branch_id, batch_no, reconciliation_date, reconciliation_type,
         system_balance, physical_count, variance, witness_name, witness_designation,
         performed_by, remarks)
      VALUES (${d.itemId}, ${d.branchId || null}, ${d.batchNo || null}, ${d.reconciliationDate},
        ${d.reconciliationType || "daily"}, ${systemBalance}, ${d.physicalCount}, ${variance},
        ${d.witnessName}, ${d.witnessDesignation || null}, ${req.user!.username}, ${d.remarks || null})
      RETURNING *
    `);

    const reconId = (result.rows[0] as unknown as NarcoticReconRow).id;

    if (Math.abs(variance) > 0.001) {
      const sev = Math.abs(variance) >= 5 ? "critical" : Math.abs(variance) >= 1 ? "warning" : "info";
      await db.execute(sql`
        INSERT INTO narcotic_variance_alerts
          (reconciliation_id, item_id, branch_id, variance, system_balance, physical_count, severity)
        VALUES (${reconId}, ${d.itemId}, ${d.branchId || null}, ${variance}, ${systemBalance}, ${d.physicalCount}, ${sev})
      `);

      try {
        const itemRow = await db.execute(sql`SELECT name FROM inv_items WHERE id = ${d.itemId}`);
        const itemName = itemRow.rows[0] ? (itemRow.rows[0] as unknown as NarcoticItemRow).name : "Unknown";
        const alertMsg = `Physical count (${d.physicalCount}) differs from system balance (${systemBalance}). Variance: ${variance}. Immediate investigation required.`;
        const alertTitle = `Narcotic Variance Alert: ${itemName}`;
        const alertSeverity = sev === "critical" ? "critical" : "warning";
        const notifyRoles = ["branch_manager", "compliance_officer", "branch_admin", "org_admin", "pharmacist"] as const;
        for (const role of notifyRoles) {
          await db.execute(sql`
            INSERT INTO inv_notifications (branch_id, type, title, message, severity, role)
            VALUES (${d.branchId || null}, 'narcotic_variance', ${alertTitle}, ${alertMsg}, ${alertSeverity}, ${role})
          `);
        }
      } catch (notifErr) {
        console.error("Failed to create narcotic variance notification:", notifErr);
      }
    }

    res.json({ success: true, reconciliation: result.rows[0], systemBalance, variance, hasVariance: Math.abs(variance) > 0.001 });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/narcotic-variance-alerts", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const { status } = req.query;
    const sc = status && status !== "all" ? sql`AND nva.status = ${status}` : sql``;
    const rows = await db.execute(sql`
      SELECT nva.*, i.name as item_name, i.item_code, sc.schedule_type,
        nsr.reconciliation_date, nsr.performed_by, nsr.witness_name as recon_witness
      FROM narcotic_variance_alerts nva
      JOIN inv_items i ON i.id = nva.item_id
      LEFT JOIN schedule_classifications sc ON sc.item_id = nva.item_id
      LEFT JOIN narcotic_stock_reconciliation nsr ON nsr.id = nva.reconciliation_id
      WHERE 1=1 ${sc} ${narcBranchScope(req, "nva")}
      ORDER BY nva.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/narcotic-variance-alerts/:id/acknowledge", requireAuth, requireRbac("inventory",null,null,"edit"), async (req, res) => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
    const { resolution } = req.body;
    const acknowledgedBy = req.user!.username;

    if (req.user!.role !== "org_admin") {
      const alertRow = await db.execute(sql`SELECT branch_id FROM narcotic_variance_alerts WHERE id = ${id}`);
      if (!alertRow.rows[0]) { res.status(404).json({ error: "Alert not found" }); return; }
      const alertBranch = (alertRow.rows[0] as { branch_id: number | null }).branch_id;
      if (alertBranch !== null && alertBranch !== req.user!.branchId) {
        res.status(403).json({ error: "Cannot acknowledge alerts from another branch" });
        return;
      }
    }

    await db.execute(sql`
      UPDATE narcotic_variance_alerts SET
        status = 'acknowledged', acknowledged_by = ${acknowledgedBy},
        acknowledged_at = now(), resolution = ${resolution || null}
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/narcotic-register/form6", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const { itemId, dateFrom, dateTo, format } = req.query;
    if (!itemId) { res.status(400).json({ error: "itemId required" }); return; }
    const df = dateFrom ? sql`AND nr.transaction_date >= ${dateFrom}::date` : sql``;
    const dt = dateTo ? sql`AND nr.transaction_date <= ${dateTo}::date` : sql``;
    const brc = narcBranchScope(req, "nr");
    const itemRow = await db.execute(sql`
      SELECT i.*, sc.schedule_type FROM inv_items i
      LEFT JOIN schedule_classifications sc ON sc.item_id = i.id
      WHERE i.id = ${itemId}
    `);
    if (!itemRow.rows[0]) { res.status(404).json({ error: "Item not found" }); return; }
    const rows = await db.execute(sql`
      SELECT nr.* FROM narcotic_register nr
      WHERE nr.item_id = ${itemId} ${df} ${dt} ${brc}
      ORDER BY nr.transaction_date ASC, nr.id ASC
    `);
    const item = itemRow.rows[0] as unknown as NarcoticItemRow & { item_code: string; schedule_type: string };
    const entries = rows.rows as unknown as NarcoticRegisterRow[];

    if (format === "pdf") {
      const PDFDocument = (await import("pdfkit")).default;
      const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 40, bufferPages: true });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="NDPS_Form6_${item.name || item.id}.pdf"`);
      doc.pipe(res);

      doc.fontSize(14).font("Helvetica-Bold").text("FORM 6", { align: "center" });
      doc.fontSize(10).font("Helvetica").text("(See Rule 55)", { align: "center" });
      doc.moveDown(0.5);
      doc.fontSize(11).font("Helvetica-Bold").text("Register of Narcotic Drugs / Psychotropic Substances", { align: "center" });
      doc.moveDown(0.3);
      doc.fontSize(9).font("Helvetica").text(`[Maintained under the Narcotic Drugs and Psychotropic Substances Rules]`, { align: "center" });
      doc.moveDown(0.5);
      doc.fontSize(9).text(`Drug: ${item.name || "N/A"}    |    Code: ${item.item_code || "N/A"}    |    Schedule: ${item.schedule_type || "N/A"}`);
      if (dateFrom || dateTo) doc.text(`Period: ${dateFrom || "start"} to ${dateTo || "present"}`);
      doc.moveDown(0.5);

      const headers = ["#", "Date", "Batch", "Qty Received", "Qty Issued", "Balance", "Patient", "Rx No", "Doctor (Reg)", "Witness"];
      const colWidths = [22, 55, 45, 48, 48, 45, 90, 55, 100, 90];
      const startX = 40;
      let y = doc.y;

      const drawRow = (cols: string[], bold = false) => {
        const font = bold ? "Helvetica-Bold" : "Helvetica";
        doc.font(font).fontSize(7);
        let x = startX;
        const rowHeight = 14;
        cols.forEach((col, i) => {
          doc.text(col, x + 2, y + 2, { width: colWidths[i] - 4, height: rowHeight, ellipsis: true });
          x += colWidths[i];
        });
        doc.rect(startX, y, colWidths.reduce((a, b) => a + b, 0), rowHeight).stroke();
        let cx = startX;
        colWidths.forEach(w => { doc.moveTo(cx, y).lineTo(cx, y + rowHeight).stroke(); cx += w; });
        doc.moveTo(cx, y).lineTo(cx, y + rowHeight).stroke();
        y += rowHeight;
      };

      drawRow(headers, true);
      entries.forEach((e, idx) => {
        if (y > 520) {
          doc.addPage({ size: "A4", layout: "landscape", margin: 40 });
          y = 40;
          drawRow(headers, true);
        }
        const qtyReceived = ["receipt", "return"].includes(e.transaction_type) ? String(e.quantity || 0) : "";
        const qtyIssued = ["issue", "destruction", "transfer"].includes(e.transaction_type) ? String(e.quantity || 0) : "";
        drawRow([
          String(idx + 1),
          e.transaction_date || "",
          e.batch_no || "",
          qtyReceived,
          qtyIssued,
          String(e.balance_after || 0),
          `${e.patient_name || ""}${e.patient_age ? " (" + e.patient_age + ")" : ""}`,
          e.prescription_number || "",
          `${e.doctor_name || ""}${e.doctor_reg_number ? " (" + e.doctor_reg_number + ")" : ""}`,
          e.witness_name || "",
        ]);
      });

      doc.moveDown(2);
      doc.font("Helvetica").fontSize(8).text("Signature of Licensee: ________________________     Date: ____________", startX, y + 20);

      const pageRange = doc.bufferedPageRange();
      for (let i = pageRange.start; i < pageRange.start + pageRange.count; i++) {
        doc.switchToPage(i);
        doc.font("Helvetica").fontSize(7).text(`Page ${i + 1} of ${pageRange.count}`, 700, 560, { align: "right" });
      }

      doc.end();
      return;
    }

    res.json({ item, entries, format: "NDPS_FORM_6" });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/narcotic-register/form1", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const { year, format: fmt } = req.query;
    const y = parseInt(year as string) || new Date().getFullYear();
    const startDate = `${y}-04-01`;
    const endDate = `${y + 1}-03-31`;
    const brc = narcBranchScope(req, "nr");
    const brc2 = narcBranchScope(req, "nr2");

    const rows = await db.execute(sql`
      SELECT nr.item_id, i.name as item_name, i.item_code, sc.schedule_type,
        COALESCE(SUM(CASE WHEN nr.transaction_type IN ('receipt','return') THEN nr.quantity::numeric ELSE 0 END), 0) as total_received,
        COALESCE(SUM(CASE WHEN nr.transaction_type = 'issue' THEN nr.quantity::numeric ELSE 0 END), 0) as total_issued,
        COALESCE(SUM(CASE WHEN nr.transaction_type = 'destruction' THEN nr.quantity::numeric ELSE 0 END), 0) as total_destroyed,
        COALESCE(SUM(CASE WHEN nr.transaction_type = 'transfer' THEN nr.quantity::numeric ELSE 0 END), 0) as total_transferred,
        (SELECT nr2.balance_after FROM narcotic_register nr2
         WHERE nr2.item_id = nr.item_id AND nr2.transaction_date < ${startDate}::date ${brc2}
         ORDER BY nr2.transaction_date DESC, nr2.id DESC LIMIT 1) as opening_balance,
        (SELECT nr2.balance_after FROM narcotic_register nr2
         WHERE nr2.item_id = nr.item_id AND nr2.transaction_date <= ${endDate}::date ${brc2}
         ORDER BY nr2.transaction_date DESC, nr2.id DESC LIMIT 1) as closing_balance
      FROM narcotic_register nr
      JOIN inv_items i ON i.id = nr.item_id
      LEFT JOIN schedule_classifications sc ON sc.item_id = nr.item_id
      WHERE nr.transaction_date >= ${startDate}::date AND nr.transaction_date <= ${endDate}::date ${brc}
      GROUP BY nr.item_id, i.name, i.item_code, sc.schedule_type
      ORDER BY i.name
    `);
    const items = rows.rows as unknown as NarcoticForm1Row[];

    if (fmt === "pdf") {
      const PDFDocument = (await import("pdfkit")).default;
      const doc = new PDFDocument({ size: "A4", layout: "portrait", margin: 40, bufferPages: true });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="NDPS_Form1_${y}-${y + 1}.pdf"`);
      doc.pipe(res);

      doc.fontSize(14).font("Helvetica-Bold").text("FORM 1", { align: "center" });
      doc.fontSize(10).font("Helvetica").text("(See Section 18(2) of NDPS Act, 1985)", { align: "center" });
      doc.moveDown(0.5);
      doc.fontSize(11).font("Helvetica-Bold").text("Annual Return of Narcotic Drugs / Psychotropic Substances", { align: "center" });
      doc.moveDown(0.3);
      doc.fontSize(9).font("Helvetica").text(`Financial Year: ${y}-${y + 1}    |    Period: ${startDate} to ${endDate}`);
      doc.moveDown(0.5);

      const headers = ["#", "Drug Name", "Code", "Schedule", "Opening", "Received", "Issued", "Destroyed", "Transferred", "Closing"];
      const colWidths = [22, 90, 50, 50, 50, 52, 50, 52, 55, 50];
      const startX = 40;
      let curY = doc.y;

      const drawRow = (cols: string[], bold = false) => {
        const font = bold ? "Helvetica-Bold" : "Helvetica";
        doc.font(font).fontSize(7);
        let x = startX;
        const rowHeight = 14;
        cols.forEach((col, i) => {
          doc.text(col, x + 2, curY + 2, { width: colWidths[i] - 4, height: rowHeight, ellipsis: true });
          x += colWidths[i];
        });
        doc.rect(startX, curY, colWidths.reduce((a, b) => a + b, 0), rowHeight).stroke();
        let cx = startX;
        colWidths.forEach(w => { doc.moveTo(cx, curY).lineTo(cx, curY + rowHeight).stroke(); cx += w; });
        doc.moveTo(cx, curY).lineTo(cx, curY + rowHeight).stroke();
        curY += rowHeight;
      };

      drawRow(headers, true);
      items.forEach((item, idx) => {
        if (curY > 750) {
          doc.addPage({ size: "A4", layout: "portrait", margin: 40 });
          curY = 40;
          drawRow(headers, true);
        }
        drawRow([
          String(idx + 1),
          item.item_name || "",
          item.item_code || "",
          item.schedule_type || "",
          String(item.opening_balance || 0),
          String(item.total_received || 0),
          String(item.total_issued || 0),
          String(item.total_destroyed || 0),
          String(item.total_transferred || 0),
          String(item.closing_balance || 0),
        ]);
      });

      doc.moveDown(2);
      doc.font("Helvetica").fontSize(8).text("I hereby certify that the above return is correct to the best of my knowledge and belief.", startX, curY + 20);
      doc.moveDown(1.5);
      doc.text("Signature: ________________________     Name: ________________________     Designation: ________________________");
      doc.moveDown(0.5);
      doc.text("Date: ____________     Place: ________________________     License No: ________________________");

      const pageRange = doc.bufferedPageRange();
      for (let i = pageRange.start; i < pageRange.start + pageRange.count; i++) {
        doc.switchToPage(i);
        doc.font("Helvetica").fontSize(7).text(`Page ${i + 1} of ${pageRange.count}`, 480, 780, { align: "right" });
      }

      doc.end();
      return;
    }

    res.json({ financialYear: `${y}-${y + 1}`, startDate, endDate, items, format: "NDPS_FORM_1" });
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/seed-canteen", requireAuth, requireRbac("inventory",null,null,"create"), async (_req, res) => {
  try {
    await seedCanteenInventory();
    res.json({ message: "Canteen inventory seed data loaded successfully" });
  } catch (err) { dbError(res, err); }
});

// ─── QR Template CRUD (Hospital Side) ───
router.get("/inventory/qr-templates", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const rows = await db.select().from(invQrTemplatesTable)
      .where(eq(invQrTemplatesTable.orgId, orgId))
      .orderBy(desc(invQrTemplatesTable.createdAt));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/qr-templates/:id", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const [row] = await db.select().from(invQrTemplatesTable).where(and(eq(invQrTemplatesTable.id, id), eq(invQrTemplatesTable.orgId, orgId))).limit(1);
    if (!row) { res.status(404).json({ error: "Template not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/qr-templates", requireAuth, requireRbac("inventory",null,null,"create"), async (req, res) => {
  const body = z.object({
    templateName: z.string().min(1),
    productCategory: z.string().default("medicine"),
    qrDataFields: z.array(z.object({
      field_key: z.string(),
      label: z.string(),
      required: z.boolean().default(false),
      source: z.string().default("auto"),
      data_type: z.string().default("string"),
    })).optional().default([]),
    labelWidthMm: z.string().or(z.number()).transform(String).optional(),
    labelHeightMm: z.string().or(z.number()).transform(String).optional(),
    labelLayout: z.any().optional().default({}),
    stickerCountRule: z.string().optional().default("per_batch"),
    customStickerFormula: z.string().optional(),
    printFormat: z.string().optional().default("A4_sheet"),
    labelsPerRow: z.number().optional().default(3),
    labelsPerPage: z.number().optional().default(12),
    gs1Compliant: z.boolean().optional().default(false),
    gs1CompanyPrefix: z.string().optional(),
    isDefaultForCategory: z.boolean().optional().default(false),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    if (body.data.isDefaultForCategory) {
      await db.update(invQrTemplatesTable)
        .set({ isDefaultForCategory: false })
        .where(and(eq(invQrTemplatesTable.productCategory, body.data.productCategory), eq(invQrTemplatesTable.orgId, orgId)));
    }

    const [row] = await db.insert(invQrTemplatesTable).values({ ...body.data, orgId }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/qr-templates/:id", requireAuth, requireRbac("inventory",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;

  const body = z.object({
    templateName: z.string().optional(),
    productCategory: z.string().optional(),
    qrDataFields: z.array(z.any()).optional(),
    labelWidthMm: z.string().or(z.number()).transform(String).optional(),
    labelHeightMm: z.string().or(z.number()).transform(String).optional(),
    labelLayout: z.any().optional(),
    stickerCountRule: z.string().optional(),
    customStickerFormula: z.string().optional(),
    printFormat: z.string().optional(),
    labelsPerRow: z.number().optional(),
    labelsPerPage: z.number().optional(),
    gs1Compliant: z.boolean().optional(),
    gs1CompanyPrefix: z.string().optional(),
    isActive: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [row] = await db.update(invQrTemplatesTable)
      .set({ ...body.data, updatedAt: new Date() })
      .where(and(eq(invQrTemplatesTable.id, id), eq(invQrTemplatesTable.orgId, orgId)))
      .returning();
    if (!row) { res.status(404).json({ error: "Template not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.put("/inventory/qr-templates/:id/set-default", requireAuth, requireRbac("inventory",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  const orgId = requireUserOrgId(req, res);
  if (orgId === null) return;

  try {
    const [tmpl] = await db.select().from(invQrTemplatesTable).where(and(eq(invQrTemplatesTable.id, id), eq(invQrTemplatesTable.orgId, orgId))).limit(1);
    if (!tmpl) { res.status(404).json({ error: "Template not found" }); return; }

    await db.update(invQrTemplatesTable)
      .set({ isDefaultForCategory: false })
      .where(and(eq(invQrTemplatesTable.productCategory, tmpl.productCategory), eq(invQrTemplatesTable.orgId, orgId)));

    const [row] = await db.update(invQrTemplatesTable)
      .set({ isDefaultForCategory: true, updatedAt: new Date() })
      .where(and(eq(invQrTemplatesTable.id, id), eq(invQrTemplatesTable.orgId, orgId)))
      .returning();
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── Vendor Portal User Management (Hospital Side) ───
router.post("/inventory/vendor-portal-users/invite", requireAuth, requireRbac("inventory",null,null,"create"), async (req, res) => {
  const body = z.object({
    vendorId: z.number(),
    email: z.string().email(),
    name: z.string().optional(),
    phone: z.string().optional(),
    role: z.enum(["admin", "dispatcher", "viewer"]).default("dispatcher"),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  try {
    const [existing] = await db.select().from(invVendorPortalUsersTable)
      .where(eq(invVendorPortalUsersTable.email, body.data.email)).limit(1);
    if (existing) { res.status(409).json({ error: "Email already registered" }); return; }

    const inviteToken = uuidv4();
    const inviteExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const invitingOrgId = requireUserOrgId(req, res);
    if (invitingOrgId === null) return;
    const [user] = await db.insert(invVendorPortalUsersTable).values({
      vendorId: body.data.vendorId,
      orgId: invitingOrgId,
      email: body.data.email,
      name: body.data.name,
      phone: body.data.phone,
      role: body.data.role,
      inviteToken,
      inviteExpiresAt,
      isActive: false,
    }).returning();

    res.status(201).json({ user, inviteToken, inviteExpiresAt });
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/vendor-portal-users", requireAuth, requireRbac("inventory",null,null,"view"), async (req, res) => {
  try {
    const orgId = requireUserOrgId(req, res);
    if (orgId === null) return;
    const vendorId = req.query.vendorId ? parseInt(req.query.vendorId as string) : undefined;
    const conds = [eq(invVendorPortalUsersTable.orgId, orgId)];
    if (vendorId) conds.push(eq(invVendorPortalUsersTable.vendorId, vendorId));

    const rows = await db.select({
      id: invVendorPortalUsersTable.id,
      vendorId: invVendorPortalUsersTable.vendorId,
      name: invVendorPortalUsersTable.name,
      email: invVendorPortalUsersTable.email,
      phone: invVendorPortalUsersTable.phone,
      role: invVendorPortalUsersTable.role,
      isActive: invVendorPortalUsersTable.isActive,
      lastLoginAt: invVendorPortalUsersTable.lastLoginAt,
      createdAt: invVendorPortalUsersTable.createdAt,
      vendorName: invVendorsTable.name,
    }).from(invVendorPortalUsersTable)
      .leftJoin(invVendorsTable, eq(invVendorPortalUsersTable.vendorId, invVendorsTable.id))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(invVendorPortalUsersTable.createdAt));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.get("/inventory/vendors/:vendorId/portal-users", requireAuth, async (req, res) => {
  const vendorId = paramId(req.params.vendorId);
  if (!vendorId) { res.status(400).json({ error: "Invalid vendor ID" }); return; }
  try {
    const rows = await db.select().from(invVendorPortalUsersTable).where(eq(invVendorPortalUsersTable.vendorId, vendorId)).orderBy(desc(invVendorPortalUsersTable.createdAt));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/vendor-portal-users/:id/deactivate", requireAuth, requireRbac("inventory",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.update(invVendorPortalUsersTable)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(invVendorPortalUsersTable.id, id))
      .returning();
    if (!row) { res.status(404).json({ error: "User not found" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/vendors/:vendorId/portal-users/:userId/deactivate", requireAuth, async (req, res) => {
  const vendorId = paramId(req.params.vendorId);
  const userId = paramId(req.params.userId);
  if (!vendorId || !userId) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.update(invVendorPortalUsersTable).set({ isActive: false })
      .where(and(eq(invVendorPortalUsersTable.id, userId), eq(invVendorPortalUsersTable.vendorId, vendorId))).returning();
    if (!row) { res.status(404).json({ error: "User not found for this vendor" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.patch("/inventory/vendors/:vendorId/portal-users/:userId/reactivate", requireAuth, async (req, res) => {
  const vendorId = paramId(req.params.vendorId);
  const userId = paramId(req.params.userId);
  if (!vendorId || !userId) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const [row] = await db.update(invVendorPortalUsersTable).set({ isActive: true })
      .where(and(eq(invVendorPortalUsersTable.id, userId), eq(invVendorPortalUsersTable.vendorId, vendorId))).returning();
    if (!row) { res.status(404).json({ error: "User not found for this vendor" }); return; }
    res.json(row);
  } catch (err) { dbError(res, err); }
});

// ─── GRN QR Scan Endpoint ───
router.post("/inventory/grn/qr-scan", requireAuth, requireRbac("inventory",null,null,"create"), async (req, res) => {
  const body = z.object({
    qrData: z.string(),
    grnId: z.number().optional(),
    scanContext: z.enum(["grn_receiving", "quality_check", "stock_issue", "audit", "return"]).default("grn_receiving"),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }

  const scannedByUserId = req.user?.userId ?? null;

  try {
    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(body.data.qrData);
    } catch {
      res.status(400).json({ error: "Invalid QR data format" });
      return;
    }

    const qrUid = parsed.qr_uid;
    if (!qrUid) {
      res.status(400).json({ error: "QR data missing qr_uid" });
      return;
    }

    const existingScans = await db.select().from(invQrScanLogsTable)
      .where(and(
        eq(invQrScanLogsTable.qrUid, qrUid),
        eq(invQrScanLogsTable.scanResult, "valid"),
      ));

    if (existingScans.length > 0) {
      const [log] = await db.insert(invQrScanLogsTable).values({
        qrUid,
        scannedByUserId,
        scanContext: body.data.scanContext,
        grnId: body.data.grnId,
        scannedData: parsed,
        scanResult: "duplicate",
        scanNotes: `Already scanned at ${existingScans[0].scannedAt}`,
      }).returning();
      res.status(409).json({ scanResult: "duplicate", log, message: "This QR code has already been scanned" });
      return;
    }

    const poNumber = parsed.po_number;
    let purchaseOrderId: number | undefined;
    let poLineItemId: number | undefined;
    let vendorQrBatchId: number | undefined;

    if (poNumber) {
      const [po] = await db.select().from(invPurchaseOrdersTable)
        .where(eq(invPurchaseOrdersTable.poNumber, poNumber)).limit(1);

      if (!po) {
        const [log] = await db.insert(invQrScanLogsTable).values({
          qrUid,
          scannedByUserId,
          scanContext: body.data.scanContext,
          grnId: body.data.grnId,
          scannedData: parsed,
          scanResult: "po_mismatch",
          scanNotes: `PO ${poNumber} not found`,
        }).returning();
        res.status(404).json({ scanResult: "po_mismatch", log, message: `PO ${poNumber} not found` });
        return;
      }

      purchaseOrderId = po.id;

      const batches = await db.select().from(invVendorQrBatchesTable)
        .where(eq(invVendorQrBatchesTable.purchaseOrderId, po.id));

      for (const batch of batches) {
        const codes = (batch.qrCodes || []) as any[];
        const match = codes.find((c: any) => c.qr_uid === qrUid);
        if (match) {
          vendorQrBatchId = batch.id;
          poLineItemId = batch.poLineItemId;

          if (batch.vendorId && batch.vendorId !== po.vendorId) {
            const [log] = await db.insert(invQrScanLogsTable).values({
              qrUid,
              vendorQrBatchId,
              purchaseOrderId,
              poLineItemId,
              scannedByUserId,
              scanContext: body.data.scanContext,
              grnId: body.data.grnId,
              scannedData: parsed,
              scanResult: "wrong_vendor",
              scanNotes: `QR batch vendor (${batch.vendorId}) does not match PO vendor (${po.vendorId})`,
            }).returning();
            res.status(422).json({ scanResult: "wrong_vendor", log, message: "QR batch vendor does not match PO vendor" });
            return;
          }

          if (poLineItemId) {
            const prevValidScans = await db.select({ count: sql<number>`count(*)::int` })
              .from(invQrScanLogsTable)
              .where(and(
                eq(invQrScanLogsTable.poLineItemId, poLineItemId),
                eq(invQrScanLogsTable.scanResult, "valid"),
                eq(invQrScanLogsTable.scanContext, "grn_receiving"),
              ));
            const scannedCount = prevValidScans[0]?.count ?? 0;

            const [lineItem] = await db.select().from(invPoItemsTable)
              .where(eq(invPoItemsTable.id, poLineItemId)).limit(1);
            if (lineItem) {
              const orderedQty = Number(lineItem.quantity);
              if (scannedCount >= orderedQty) {
                const [log] = await db.insert(invQrScanLogsTable).values({
                  qrUid,
                  vendorQrBatchId,
                  purchaseOrderId,
                  poLineItemId,
                  scannedByUserId,
                  scanContext: body.data.scanContext,
                  grnId: body.data.grnId,
                  scannedData: parsed,
                  scanResult: "quantity_exceeded",
                  scanNotes: `Already scanned ${scannedCount} of ${orderedQty} ordered for this line item`,
                }).returning();
                res.status(422).json({
                  scanResult: "quantity_exceeded",
                  log,
                  message: `Quantity exceeded: ${scannedCount} already scanned of ${orderedQty} ordered`,
                  scannedCount,
                  orderedQty,
                });
                return;
              }
            }
          }
          break;
        }
      }

      if (!vendorQrBatchId) {
        const [log] = await db.insert(invQrScanLogsTable).values({
          qrUid,
          purchaseOrderId,
          scannedByUserId,
          scanContext: body.data.scanContext,
          grnId: body.data.grnId,
          scannedData: parsed,
          scanResult: "unrecognized_qr",
          scanNotes: `QR UID ${qrUid} not found in any vendor QR batch for PO ${poNumber}`,
        }).returning();
        res.status(422).json({ scanResult: "unrecognized_qr", log, message: `QR code not linked to any registered vendor batch for this PO` });
        return;
      }

      if (parsed.expiry_date) {
        const expDate = new Date(parsed.expiry_date);
        if (expDate < new Date()) {
          const [log] = await db.insert(invQrScanLogsTable).values({
            qrUid,
            vendorQrBatchId,
            purchaseOrderId,
            poLineItemId,
            scannedByUserId,
            scanContext: body.data.scanContext,
            grnId: body.data.grnId,
            scannedData: parsed,
            scanResult: "expired",
            scanNotes: `Item expired on ${parsed.expiry_date}`,
          }).returning();
          res.status(422).json({ scanResult: "expired", log, message: `Item expired on ${parsed.expiry_date}`, parsedData: parsed });
          return;
        }
      }
    }

    const [log] = await db.insert(invQrScanLogsTable).values({
      qrUid,
      vendorQrBatchId,
      purchaseOrderId,
      poLineItemId,
      scannedByUserId,
      scanContext: body.data.scanContext,
      grnId: body.data.grnId,
      scannedData: parsed,
      scanResult: "valid",
    }).returning();

    if (vendorQrBatchId) {
      await db.execute(sql`
        UPDATE inv_vendor_qr_batches
        SET qr_codes = (
          SELECT jsonb_agg(
            CASE WHEN elem->>'qr_uid' = ${qrUid}
              THEN elem || jsonb_build_object('scanned_in_grn', true, 'grn_id', ${body.data.grnId || null}, 'grn_scanned_at', ${new Date().toISOString()})
              ELSE elem
            END
          )
          FROM jsonb_array_elements(qr_codes) elem
        ),
        updated_at = NOW()
        WHERE id = ${vendorQrBatchId}
      `);
    }

    res.json({
      scanResult: "valid",
      log,
      parsedData: parsed,
      grnAutoPopulate: {
        poNumber: parsed.po_number,
        itemCode: parsed.item_code,
        itemName: parsed.item_name,
        batchNumber: parsed.batch_number,
        expiryDate: parsed.expiry_date,
        quantity: parsed.dispatch_qty,
        vendorName: parsed.vendor_name,
        uom: parsed.uom,
      },
    });
  } catch (err) { dbError(res, err); }
});

// ─── QR Scan Logs (simple CRUD) ───
router.get("/inventory/grn/:grnId/scan-logs", requireAuth, async (req, res) => {
  const grnId = paramId(req.params.grnId);
  if (!grnId) { res.status(400).json({ error: "Invalid GRN ID" }); return; }
  try {
    const rows = await db.select().from(invQrScanLogsTable).where(eq(invQrScanLogsTable.grnId, grnId)).orderBy(desc(invQrScanLogsTable.scannedAt));
    res.json(rows);
  } catch (err) { dbError(res, err); }
});

router.post("/inventory/grn/:grnId/scan-logs", requireAuth, async (req, res) => {
  const grnId = paramId(req.params.grnId);
  if (!grnId) { res.status(400).json({ error: "Invalid GRN ID" }); return; }
  const body = z.object({
    qrUid: z.string(),
    scannedData: z.any(),
    scanResult: z.string(),
    scanNotes: z.string().optional(),
    scanContext: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const [row] = await db.insert(invQrScanLogsTable).values({
      qrUid: body.data.qrUid,
      grnId,
      scannedData: body.data.scannedData,
      scanResult: body.data.scanResult,
      scanNotes: body.data.scanNotes,
      scanContext: body.data.scanContext || "grn_receiving",
    }).returning();
    res.status(201).json(row);
  } catch (err) { dbError(res, err); }
});

export default router;
