import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, branchScopeSql } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/inventory", requireAuth, requirePharmacyAccess("stock"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

// ===================== PHARMACY STOCK LEDGER =====================

router.get("/pharmacy/inventory/stock", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const search = (req.query.q as string || '').trim();
  const expiryFilter = req.query.expiry as string || null;
  const coldChain = req.query.cold_chain as string || null;
  const limit = Math.min(parseInt(req.query.limit as string) || 100, 500);
  try {
    const scope = resolveRequestBranchScope(req);
    let cond = branchScopeSql(scope, "ps.branch_id") ?? sql`TRUE`;
    if (search) cond = sql`${cond} AND (dm.brand_name ILIKE ${'%' + search + '%'} OR dm.generic_name ILIKE ${'%' + search + '%'})`;
    if (coldChain === 'true') cond = sql`${cond} AND ps.is_cold_chain = true`;
    if (expiryFilter === 'critical') cond = sql`${cond} AND ps.expiry_date <= CURRENT_DATE + interval '30 days'`;
    else if (expiryFilter === 'warning') cond = sql`${cond} AND ps.expiry_date > CURRENT_DATE + interval '30 days' AND ps.expiry_date <= CURRENT_DATE + interval '60 days'`;
    else if (expiryFilter === 'watch') cond = sql`${cond} AND ps.expiry_date > CURRENT_DATE + interval '60 days' AND ps.expiry_date <= CURRENT_DATE + interval '90 days'`;

    const rows = await db.execute(sql`
      SELECT ps.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        dm.schedule_type, dm.hsn_code, dm.gst_rate, dm.unit_of_measure,
        dc.name as category_name,
        rl.rack_code, rl.shelf, rl.bin, rl.zone_type,
        CASE
          WHEN ps.expiry_date <= CURRENT_DATE THEN 'expired'
          WHEN ps.expiry_date <= CURRENT_DATE + interval '30 days' THEN 'critical'
          WHEN ps.expiry_date <= CURRENT_DATE + interval '60 days' THEN 'warning'
          WHEN ps.expiry_date <= CURRENT_DATE + interval '90 days' THEN 'watch'
          ELSE 'ok'
        END as expiry_status,
        (ps.expiry_date - CURRENT_DATE) as days_to_expiry
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      LEFT JOIN drug_categories dc ON dm.drug_category_id = dc.id
      LEFT JOIN rack_locations rl ON ps.rack_location_id = rl.id
      WHERE ${cond} AND ps.qty_available > 0
      ORDER BY ps.expiry_date ASC, dm.brand_name
      LIMIT ${limit}
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/inventory/stock/summary", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT dm.id as drug_id, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        dm.schedule_type, dm.mrp, dm.unit_of_measure,
        dc.name as category_name,
        SUM(ps.qty_available) as total_available,
        SUM(ps.qty_reserved) as total_reserved,
        SUM(ps.qty_quarantined) as total_quarantined,
        COUNT(DISTINCT ps.batch_no) as batch_count,
        MIN(ps.expiry_date) as nearest_expiry,
        ROUND(AVG(ps.unit_cost)::numeric, 2) as avg_unit_cost,
        SUM(ps.qty_available * ps.unit_cost) as stock_value,
        CASE
          WHEN MIN(ps.expiry_date) <= CURRENT_DATE THEN 'expired'
          WHEN MIN(ps.expiry_date) <= CURRENT_DATE + interval '30 days' THEN 'critical'
          WHEN MIN(ps.expiry_date) <= CURRENT_DATE + interval '60 days' THEN 'warning'
          WHEN MIN(ps.expiry_date) <= CURRENT_DATE + interval '90 days' THEN 'watch'
          ELSE 'ok'
        END as expiry_status
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      LEFT JOIN drug_categories dc ON dm.drug_category_id = dc.id
      WHERE ps.qty_available > 0 AND ${branchScopeSql(resolveRequestBranchScope(req), "ps.branch_id") ?? sql`TRUE`}
      GROUP BY dm.id, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        dm.schedule_type, dm.mrp, dm.unit_of_measure, dc.name
      ORDER BY dm.brand_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// ===================== NEAR-EXPIRY DASHBOARD =====================

router.get("/pharmacy/inventory/near-expiry", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT ps.id, ps.batch_no, ps.expiry_date, ps.qty_available, ps.mrp, ps.unit_cost,
        ps.is_cold_chain, ps.rack_location_id,
        dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        rl.rack_code, rl.shelf, rl.bin,
        (ps.expiry_date - CURRENT_DATE) as days_to_expiry,
        (ps.qty_available * ps.unit_cost) as stock_value,
        CASE
          WHEN ps.expiry_date <= CURRENT_DATE THEN 'expired'
          WHEN ps.expiry_date <= CURRENT_DATE + interval '30 days' THEN 'critical'
          WHEN ps.expiry_date <= CURRENT_DATE + interval '60 days' THEN 'warning'
          ELSE 'watch'
        END as urgency
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      LEFT JOIN rack_locations rl ON ps.rack_location_id = rl.id
      WHERE ps.qty_available > 0 AND ps.expiry_date <= CURRENT_DATE + interval '90 days' AND ${branchScopeSql(resolveRequestBranchScope(req), "ps.branch_id") ?? sql`TRUE`}
      ORDER BY ps.expiry_date ASC
    `);

    const summary = {
      expired: rows.rows.filter((r: any) => r.urgency === 'expired').length,
      critical: rows.rows.filter((r: any) => r.urgency === 'critical').length,
      warning: rows.rows.filter((r: any) => r.urgency === 'warning').length,
      watch: rows.rows.filter((r: any) => r.urgency === 'watch').length,
      total_value: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.stock_value || 0), 0),
    };

    res.json({ items: rows.rows, summary });
  } catch (err) { dbError(res, err); }
});

// ===================== PHARMACY INDENTS =====================

router.get("/pharmacy/inventory/indents", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = req.query.status as string || null;
  try {
    const scope = resolveRequestBranchScope(req);
    let cond = branchScopeSql(scope, "pi.branch_id") ?? sql`TRUE`;
    if (status) cond = sql`${cond} AND pi.status = ${status}`;
    const rows = await db.execute(sql`
      SELECT pi.* FROM pharmacy_indent pi WHERE ${cond} ORDER BY pi.created_at DESC LIMIT 50
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/inventory/indents", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    requested_by: z.string().min(1),
    items: z.array(z.object({
      drug_id: z.number(),
      drug_name: z.string(),
      generic_name: z.string().optional(),
      current_stock: z.number(),
      reorder_level: z.number().default(0),
      requested_qty: z.number().min(1),
    })).min(1),
    status: z.enum(["draft", "submitted"]).default("draft"),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const seqResult = await db.execute(sql`SELECT nextval('pharmacy_indent_number_seq') as num`);
    const indentNum = `PI-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;
    const scope = resolveRequestBranchScope(req);
    const branchId = scope === null ? null : (scope[0] ?? null);
    const result = await db.execute(sql`
      INSERT INTO pharmacy_indent (indent_number, branch_id, requested_by, items, status, notes)
      VALUES (${indentNum}, ${branchId}, ${d.requested_by}, ${JSON.stringify(d.items)}::jsonb, ${d.status}, ${d.notes || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/inventory/indents/:id/status", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) { res.status(400).json({ error: "Invalid id" }); return; }
  const body = z.object({
    status: z.enum(["draft", "submitted", "approved", "converted_to_po", "rejected"]),
    approved_by: z.string().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      UPDATE pharmacy_indent SET status=${d.status},
        approved_by=COALESCE(${d.approved_by || null}, approved_by),
        notes=COALESCE(${d.notes || null}, notes), updated_at=now()
      WHERE id=${id} AND ${branchScopeSql(resolveRequestBranchScope(req), "pharmacy_indent.branch_id") ?? sql`TRUE`} RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

// Auto-indent trigger: drugs below reorder level
router.get("/pharmacy/inventory/auto-indent-candidates", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT dm.id as drug_id, dm.brand_name, dm.generic_name, dm.strength,
        COALESCE(SUM(ps.qty_available), 0) as current_stock,
        COALESCE(dca.avg_daily_consumption, 0) as avg_daily,
        CASE WHEN COALESCE(dca.avg_daily_consumption, 0) > 0
          THEN ROUND(COALESCE(SUM(ps.qty_available),0) / dca.avg_daily_consumption, 1)
          ELSE 999
        END as dsoh,
        GREATEST(ROUND(COALESCE(dca.avg_daily_consumption,1) * 30, 0) - COALESCE(SUM(ps.qty_available),0), 0) as suggested_qty
      FROM drug_master dm
      LEFT JOIN pharmacy_stock ps ON ps.drug_master_id = dm.id AND ps.qty_available > 0
      LEFT JOIN LATERAL (
        SELECT avg_daily_consumption FROM drug_consumption_analytics
        WHERE drug_master_id = dm.id ORDER BY period_year DESC, period_month DESC LIMIT 1
      ) dca ON true
      WHERE dm.is_active = true
      GROUP BY dm.id, dm.brand_name, dm.generic_name, dm.strength, dca.avg_daily_consumption
      HAVING COALESCE(SUM(ps.qty_available), 0) < GREATEST(ROUND(COALESCE(dca.avg_daily_consumption,1) * 14, 0), 20)
      ORDER BY CASE WHEN COALESCE(dca.avg_daily_consumption, 0) > 0
        THEN COALESCE(SUM(ps.qty_available),0) / dca.avg_daily_consumption ELSE 999 END ASC
      LIMIT 50
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// ===================== CONSUMPTION ANALYTICS =====================

router.get("/pharmacy/inventory/consumption", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const drugId = req.query.drug_id ? validId(req.query.drug_id as string) : null;
  const months = parseInt(req.query.months as string) || 12;
  try {
    let cond = sql`1=1`;
    if (drugId) cond = sql`${cond} AND dca.drug_master_id = ${drugId}`;
    const rows = await db.execute(sql`
      SELECT dca.*, dm.brand_name, dm.generic_name, dm.strength
      FROM drug_consumption_analytics dca
      JOIN drug_master dm ON dca.drug_master_id = dm.id
      WHERE ${cond}
      ORDER BY dca.period_year DESC, dca.period_month DESC
      LIMIT ${months * 30}
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// DSoH risk matrix
router.get("/pharmacy/inventory/dsoh-risk", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT dm.id as drug_id, dm.brand_name, dm.generic_name, dm.strength,
        COALESCE(SUM(ps.qty_available), 0) as current_stock,
        COALESCE(SUM(ps.qty_available * ps.unit_cost), 0) as stock_value,
        COALESCE(latest.avg_daily_consumption, 0) as avg_daily,
        CASE WHEN COALESCE(latest.avg_daily_consumption, 0) > 0
          THEN ROUND(COALESCE(SUM(ps.qty_available),0)::numeric / latest.avg_daily_consumption, 1)
          ELSE 999
        END as dsoh,
        CASE
          WHEN COALESCE(latest.avg_daily_consumption, 0) = 0 THEN 'no_data'
          WHEN COALESCE(SUM(ps.qty_available),0)::numeric / GREATEST(latest.avg_daily_consumption, 0.01) < 7 THEN 'critical'
          WHEN COALESCE(SUM(ps.qty_available),0)::numeric / GREATEST(latest.avg_daily_consumption, 0.01) < 14 THEN 'low'
          WHEN COALESCE(SUM(ps.qty_available),0)::numeric / GREATEST(latest.avg_daily_consumption, 0.01) > 180 THEN 'overstocked'
          ELSE 'ok'
        END as risk_level
      FROM drug_master dm
      LEFT JOIN pharmacy_stock ps ON ps.drug_master_id = dm.id AND ps.qty_available > 0
      LEFT JOIN LATERAL (
        SELECT avg_daily_consumption FROM drug_consumption_analytics
        WHERE drug_master_id = dm.id ORDER BY period_year DESC, period_month DESC LIMIT 1
      ) latest ON true
      WHERE dm.is_active = true
      GROUP BY dm.id, dm.brand_name, dm.generic_name, dm.strength, latest.avg_daily_consumption
      ORDER BY CASE
        WHEN COALESCE(latest.avg_daily_consumption, 0) = 0 THEN 4
        WHEN COALESCE(SUM(ps.qty_available),0)::numeric / GREATEST(latest.avg_daily_consumption, 0.01) < 7 THEN 1
        WHEN COALESCE(SUM(ps.qty_available),0)::numeric / GREATEST(latest.avg_daily_consumption, 0.01) < 14 THEN 2
        ELSE 3
      END, dm.brand_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// Cold chain dashboard
router.get("/pharmacy/inventory/cold-chain", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT ps.*, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        rl.rack_code, rl.shelf, rl.bin, rl.zone_type,
        (ps.expiry_date - CURRENT_DATE) as days_to_expiry
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      LEFT JOIN rack_locations rl ON ps.rack_location_id = rl.id
      WHERE ps.is_cold_chain = true AND ps.qty_available > 0
      ORDER BY ps.expiry_date ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// ===================== INVENTORY STATS =====================

router.get("/pharmacy/inventory/stats", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT count(DISTINCT drug_master_id) FROM pharmacy_stock WHERE qty_available > 0) as unique_drugs,
        (SELECT COALESCE(SUM(qty_available),0) FROM pharmacy_stock) as total_units,
        (SELECT ROUND(COALESCE(SUM(qty_available * unit_cost),0)::numeric, 2) FROM pharmacy_stock WHERE qty_available > 0) as total_stock_value,
        (SELECT count(*) FROM pharmacy_stock WHERE qty_available > 0 AND expiry_date <= CURRENT_DATE + interval '30 days') as near_expiry_critical,
        (SELECT count(*) FROM pharmacy_stock WHERE qty_available > 0 AND expiry_date <= CURRENT_DATE) as expired_batches,
        (SELECT count(*) FROM pharmacy_stock WHERE is_cold_chain = true AND qty_available > 0) as cold_chain_items,
        (SELECT count(*) FROM pharmacy_stock WHERE qty_quarantined > 0) as quarantined_items,
        (SELECT count(*) FROM pharmacy_indent WHERE status IN ('draft','submitted')) as pending_indents
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

export default router;
