import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed } from "../lib/branch-scope";

const router = Router();
router.use("/pharmacy/buffer", requireAuth, requirePharmacyAccess("buffer"));

// ── Critical Drug List ──

router.get("/pharmacy/buffer/critical-drugs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const activeOnly = _req.query.active !== "false";
    const parts = [sql`SELECT * FROM critical_drug_list`];
    if (activeOnly) parts.push(sql`WHERE is_active = true`);
    parts.push(sql`ORDER BY criticality_reason, id`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/buffer/critical-drugs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { drug_master_id, drug_name, criticality_reason, minimum_buffer_days, approved_by, valid_from, valid_to, is_nlem, notes } = req.body;
    if (!criticality_reason) return res.status(400).json({ error: "criticality_reason required" });
    const result = await db.execute(sql`
      INSERT INTO critical_drug_list (drug_master_id, criticality_reason, minimum_buffer_days, approved_by, valid_from, valid_to, is_nlem, notes)
      VALUES (${drug_master_id || null}, ${criticality_reason}, ${minimum_buffer_days || 90}, ${approved_by || null}, ${valid_from || new Date().toISOString().slice(0, 10)}, ${valid_to || null}, ${is_nlem || false}, ${notes || null})
      RETURNING *
    `);
    return res.json({ message: "Critical drug added", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/buffer/critical-drugs/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const fields = req.body;
    const setParts: any[] = [];
    if (fields.criticality_reason !== undefined) setParts.push(sql`criticality_reason = ${fields.criticality_reason}`);
    if (fields.minimum_buffer_days !== undefined) setParts.push(sql`minimum_buffer_days = ${fields.minimum_buffer_days}`);
    if (fields.approved_by !== undefined) setParts.push(sql`approved_by = ${fields.approved_by}`);
    if (fields.valid_from !== undefined) setParts.push(sql`valid_from = ${fields.valid_from}`);
    if (fields.valid_to !== undefined) setParts.push(sql`valid_to = ${fields.valid_to}`);
    if (fields.is_active !== undefined) setParts.push(sql`is_active = ${fields.is_active}`);
    if (fields.is_nlem !== undefined) setParts.push(sql`is_nlem = ${fields.is_nlem}`);
    if (fields.notes !== undefined) setParts.push(sql`notes = ${fields.notes}`);
    setParts.push(sql`updated_at = NOW()`);
    if (setParts.length === 1) return res.status(400).json({ error: "No fields to update" });
    const result = await db.execute(
      sql`UPDATE critical_drug_list SET ${sql.join(setParts, sql`, `)} WHERE id = ${Number(id)} RETURNING *`
    );
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.delete("/pharmacy/buffer/critical-drugs/:id", requireAuth, requireRbac("pharmacy",null,null,"void"), async (req: Request, res: Response) => {
  try {
    await db.execute(sql`UPDATE critical_drug_list SET is_active = false, updated_at = NOW() WHERE id = ${Number(req.params.id)}`);
    res.json({ message: "Deactivated" });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Real-Time Buffer Compliance Dashboard ──

router.get("/pharmacy/buffer/compliance", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const branchId = _req.query.branch_id ? Number(_req.query.branch_id) : null;
    const result = await db.execute(sql`
      SELECT cd.id, cd.drug_master_id, cd.criticality_reason, cd.minimum_buffer_days, cd.is_nlem,
             cd.approved_by, cd.valid_from,
             COALESCE(dm.name, 'Drug #' || cd.drug_master_id) as drug_name,
             COALESCE(sb.total_qty, 0) as current_stock,
             COALESCE(dc.avg_daily, 0) as avg_daily_consumption,
             CASE WHEN COALESCE(dc.avg_daily, 0) > 0 
                  THEN ROUND(COALESCE(sb.total_qty, 0) / dc.avg_daily, 1) 
                  ELSE 9999 END as days_on_hand,
             CASE 
               WHEN COALESCE(sb.total_qty, 0) = 0 THEN 'stockout'
               WHEN COALESCE(dc.avg_daily, 0) = 0 THEN 'compliant'
               WHEN COALESCE(sb.total_qty, 0) / dc.avg_daily >= cd.minimum_buffer_days THEN 'compliant'
               WHEN COALESCE(sb.total_qty, 0) / dc.avg_daily >= 60 THEN 'warning_60'
               WHEN COALESCE(sb.total_qty, 0) / dc.avg_daily >= 30 THEN 'warning_30'
               ELSE 'critical'
             END as buffer_status
      FROM critical_drug_list cd
      LEFT JOIN drug_master dm ON dm.id = cd.drug_master_id
      LEFT JOIN (
        SELECT drug_id, SUM(quantity) as total_qty FROM stock_balance GROUP BY drug_id
      ) sb ON sb.drug_id = cd.drug_master_id
      LEFT JOIN (
        SELECT drug_id, 
               GREATEST(COALESCE(SUM(quantity)::numeric / GREATEST(EXTRACT(DAY FROM (NOW() - MIN(created_at))), 1), 0.1), 0.1) as avg_daily
        FROM dispensing_log
        WHERE created_at >= NOW() - INTERVAL '90 days'
        GROUP BY drug_id
      ) dc ON dc.drug_id = cd.drug_master_id
      WHERE cd.is_active = true
      ORDER BY 
        CASE 
          WHEN COALESCE(sb.total_qty, 0) = 0 THEN 0
          WHEN COALESCE(dc.avg_daily, 0) = 0 THEN 4
          ELSE COALESCE(sb.total_qty, 0) / GREATEST(dc.avg_daily, 0.01)
        END ASC
    `);
    res.json(result.rows);
  } catch (e: any) {
    const result = await db.execute(sql`
      SELECT cd.*, 
             0 as current_stock, 0 as avg_daily_consumption,
             0 as days_on_hand, 'stockout' as buffer_status,
             'Drug #' || cd.drug_master_id as drug_name
      FROM critical_drug_list cd WHERE cd.is_active = true
      ORDER BY cd.criticality_reason
    `);
    res.json(result.rows);
  }
});

// ── Alerts ──

router.get("/pharmacy/buffer/alerts", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const status = _req.query.status as string || "all";
    const scope = resolveRequestBranchScope(_req);
    const branchClause = branchScopeRawClause(scope, "branch_id");
    const parts = [sql`SELECT * FROM critical_drug_alerts WHERE (branch_id IS NULL OR ${sql.raw(branchClause)})`];
    if (status !== "all") parts.push(sql`AND status = ${status}`);
    parts.push(sql`ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 WHEN 'escalated' THEN 2 ELSE 3 END, triggered_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/buffer/alerts", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { drug_master_id, drug_name, alert_type, current_doh, branch_id, notes } = req.body;
    const scope = resolveRequestBranchScope(req);
    if (branch_id && !isBranchAllowed(scope, Number(branch_id))) return res.status(403).json({ error: "Branch not allowed" });
    const result = await db.execute(sql`
      INSERT INTO critical_drug_alerts (drug_master_id, drug_name, alert_type, current_doh, branch_id, notes)
      VALUES (${drug_master_id || null}, ${drug_name || null}, ${alert_type}, ${current_doh || 0}, ${branch_id || null}, ${notes || null})
      RETURNING *
    `);
    return res.json({ message: "Alert created", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/buffer/alerts/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const fields = req.body;
    const setParts: any[] = [];
    if (fields.status !== undefined) setParts.push(sql`status = ${fields.status}`);
    if (fields.acknowledged_by !== undefined) {
      setParts.push(sql`acknowledged_by = ${fields.acknowledged_by}`);
      setParts.push(sql`acknowledged_at = NOW()`);
    }
    if (fields.escalated_to !== undefined) {
      setParts.push(sql`escalated_to = ${fields.escalated_to}`);
      setParts.push(sql`escalated_at = NOW()`);
    }
    if (fields.status === 'resolved') setParts.push(sql`resolved_at = NOW()`);
    if (fields.notes !== undefined) setParts.push(sql`notes = ${fields.notes}`);
    if (setParts.length === 0) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(
      sql`UPDATE critical_drug_alerts SET ${sql.join(setParts, sql`, `)} WHERE id = ${Number(id)} RETURNING *`
    );
    return res.json({ message: "Alert updated", data: result.rows[0] });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ── Buffer Stock Assessments ──

router.get("/pharmacy/buffer/assessments", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(_req);
    const branchClause = branchScopeRawClause(scope, "a.branch_id");
    const result = await db.execute(sql`
      SELECT a.*, 
             (SELECT COUNT(*) FROM buffer_stock_items WHERE assessment_id = a.id) as item_count,
             (SELECT COUNT(*) FROM buffer_stock_items WHERE assessment_id = a.id AND compliance_status = 'compliant') as compliant_count,
             (SELECT COUNT(*) FROM buffer_stock_items WHERE assessment_id = a.id AND compliance_status = 'non_compliant') as non_compliant_count
      FROM buffer_stock_assessments a
      WHERE (a.branch_id IS NULL OR ${sql.raw(branchClause)})
      ORDER BY a.assessment_date DESC, a.id DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/pharmacy/buffer/assessments", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { branch_id, assessed_by, notes } = req.body;
    const scope = resolveRequestBranchScope(req);
    if (branch_id && !isBranchAllowed(scope, Number(branch_id))) return res.status(403).json({ error: "Branch not allowed" });
    const result = await db.execute(sql`
      INSERT INTO buffer_stock_assessments (branch_id, assessed_by, notes)
      VALUES (${branch_id || null}, ${assessed_by || null}, ${notes || null})
      RETURNING *
    `);
    const assessment = result.rows[0] as any;

    let criticalDrugs: any[] = [];
    try {
      const cdResult = await db.execute(sql`
        SELECT cd.*, COALESCE(dm.name, 'Drug #' || cd.drug_master_id) as drug_name,
               COALESCE(sb.total_qty, 0) as current_stock,
               COALESCE(dc.avg_daily, 0) as avg_daily
        FROM critical_drug_list cd
        LEFT JOIN drug_master dm ON dm.id = cd.drug_master_id
        LEFT JOIN (SELECT drug_id, SUM(quantity) as total_qty FROM stock_balance GROUP BY drug_id) sb ON sb.drug_id = cd.drug_master_id
        LEFT JOIN (
          SELECT drug_id, GREATEST(COALESCE(SUM(quantity)::numeric / GREATEST(EXTRACT(DAY FROM (NOW() - MIN(created_at))), 1), 0.1), 0.1) as avg_daily
          FROM dispensing_log WHERE created_at >= NOW() - INTERVAL '90 days' GROUP BY drug_id
        ) dc ON dc.drug_id = cd.drug_master_id
        WHERE cd.is_active = true
      `);
      criticalDrugs = cdResult.rows;
    } catch {
      const cdResult = await db.execute(sql`SELECT *, 'Drug #' || drug_master_id as drug_name FROM critical_drug_list WHERE is_active = true`);
      criticalDrugs = cdResult.rows.map((r: any) => ({ ...r, current_stock: 0, avg_daily: 0 }));
    }

    for (const drug of criticalDrugs) {
      const currentStock = Number(drug.current_stock) || 0;
      const avgDaily = Number(drug.avg_daily) || 0;
      const doh = avgDaily > 0 ? currentStock / avgDaily : (currentStock > 0 ? 9999 : 0);
      const bufferTarget = Number(drug.minimum_buffer_days) || 90;
      const bufferQtyReq = avgDaily * bufferTarget;
      const shortfall = Math.max(bufferQtyReq - currentStock, 0);
      const compliance = currentStock === 0 ? 'non_compliant' : (doh >= bufferTarget ? 'compliant' : doh >= 30 ? 'warning' : 'non_compliant');

      await db.execute(sql`
        INSERT INTO buffer_stock_items (assessment_id, drug_master_id, drug_name, current_stock_qty, avg_daily_consumption,
          days_stock_on_hand, buffer_target_days, buffer_qty_required, buffer_qty_shortfall, compliance_status,
          action_required)
        VALUES (${assessment.id}, ${drug.drug_master_id}, ${drug.drug_name}, ${currentStock}, ${avgDaily},
          ${Math.round(doh * 10) / 10}, ${bufferTarget}, ${Math.round(bufferQtyReq)}, ${Math.round(shortfall)},
          ${compliance}, ${shortfall > 0 ? `Procure ${Math.round(shortfall)} units to meet ${bufferTarget}-day buffer` : null})
      `);
    }

    return res.json({ message: "Assessment generated", data: assessment });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/buffer/assessments/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const aResult = await db.execute(sql`SELECT * FROM buffer_stock_assessments WHERE id = ${Number(id)}`);
    if (aResult.rows.length === 0) return res.status(404).json({ error: "Not found" });
    const items = await db.execute(sql`
      SELECT * FROM buffer_stock_items WHERE assessment_id = ${Number(id)}
      ORDER BY compliance_status DESC, days_stock_on_hand ASC
    `);
    return res.json({ ...aResult.rows[0], items: items.rows });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/pharmacy/buffer/assessments/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, approved_by, notes } = req.body;
    const setParts: any[] = [];
    if (status) setParts.push(sql`status = ${status}`);
    if (approved_by) { setParts.push(sql`approved_by = ${approved_by}`); setParts.push(sql`approved_at = NOW()`); }
    if (notes !== undefined) setParts.push(sql`notes = ${notes}`);
    setParts.push(sql`updated_at = NOW()`);
    const result = await db.execute(
      sql`UPDATE buffer_stock_assessments SET ${sql.join(setParts, sql`, `)} WHERE id = ${Number(id)} RETURNING *`
    );
    res.json({ message: "Assessment updated", data: result.rows[0] });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Dashboard Summary ──

router.get("/pharmacy/buffer/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const totalCritical = await db.execute(sql`SELECT COUNT(*) as count FROM critical_drug_list WHERE is_active = true`);
    const nlemCount = await db.execute(sql`SELECT COUNT(*) as count FROM critical_drug_list WHERE is_active = true AND is_nlem = true`);

    const alertCounts = await db.execute(sql`
      SELECT status, COUNT(*) as count FROM critical_drug_alerts GROUP BY status
    `);
    const openAlerts = await db.execute(sql`
      SELECT * FROM critical_drug_alerts WHERE status IN ('open', 'escalated') ORDER BY triggered_at DESC LIMIT 10
    `);

    const recentAssessment = await db.execute(sql`
      SELECT a.*, 
        (SELECT COUNT(*) FROM buffer_stock_items WHERE assessment_id = a.id) as total_items,
        (SELECT COUNT(*) FROM buffer_stock_items WHERE assessment_id = a.id AND compliance_status = 'compliant') as compliant_items
      FROM buffer_stock_assessments a ORDER BY a.assessment_date DESC LIMIT 1
    `);

    const byReason = await db.execute(sql`
      SELECT criticality_reason, COUNT(*) as count FROM critical_drug_list WHERE is_active = true GROUP BY criticality_reason
    `);

    res.json({
      total_critical_drugs: Number((totalCritical.rows[0] as any)?.count || 0),
      nlem_count: Number((nlemCount.rows[0] as any)?.count || 0),
      alert_counts: alertCounts.rows,
      open_alerts: openAlerts.rows,
      recent_assessment: recentAssessment.rows[0] || null,
      by_reason: byReason.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ── Reports ──

router.get("/pharmacy/buffer/reports/compliance-summary", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT a.id, a.assessment_date, a.assessed_by, a.status, a.approved_by,
        COUNT(i.id) as total_drugs,
        COUNT(CASE WHEN i.compliance_status = 'compliant' THEN 1 END) as compliant,
        COUNT(CASE WHEN i.compliance_status = 'warning' THEN 1 END) as warning,
        COUNT(CASE WHEN i.compliance_status = 'non_compliant' THEN 1 END) as non_compliant,
        ROUND(COUNT(CASE WHEN i.compliance_status = 'compliant' THEN 1 END) * 100.0 / GREATEST(COUNT(i.id), 1), 1) as compliance_pct
      FROM buffer_stock_assessments a
      LEFT JOIN buffer_stock_items i ON i.assessment_id = a.id
      GROUP BY a.id
      ORDER BY a.assessment_date DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/buffer/reports/nlem-availability", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT cd.id, cd.drug_master_id, cd.minimum_buffer_days, cd.is_nlem,
        COALESCE(dm.name, 'Drug #' || cd.drug_master_id) as drug_name,
        COALESCE(sb.total_qty, 0) as current_stock,
        CASE WHEN COALESCE(sb.total_qty, 0) > 0 THEN 'available' ELSE 'out_of_stock' END as availability
      FROM critical_drug_list cd
      LEFT JOIN drug_master dm ON dm.id = cd.drug_master_id
      LEFT JOIN (SELECT drug_id, SUM(quantity) as total_qty FROM stock_balance GROUP BY drug_id) sb ON sb.drug_id = cd.drug_master_id
      WHERE cd.is_active = true AND cd.is_nlem = true
      ORDER BY COALESCE(sb.total_qty, 0) ASC
    `);
    const total = result.rows.length;
    const available = result.rows.filter((r: any) => Number(r.current_stock) > 0).length;
    res.json({ total, available, out_of_stock: total - available, pct: total > 0 ? Math.round(available * 100 / total) : 100, drugs: result.rows });
  } catch (e: any) {
    const result = await db.execute(sql`
      SELECT *, 'Drug #' || drug_master_id as drug_name, 0 as current_stock, 'out_of_stock' as availability
      FROM critical_drug_list WHERE is_active = true AND is_nlem = true
    `);
    const total = result.rows.length;
    res.json({ total, available: 0, out_of_stock: total, pct: 0, drugs: result.rows });
  }
});

router.get("/pharmacy/buffer/reports/stockout-history", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT drug_name, alert_type, current_doh, triggered_at, resolved_at, status,
        CASE WHEN resolved_at IS NOT NULL THEN
          EXTRACT(EPOCH FROM (resolved_at - triggered_at)) / 86400
        ELSE
          EXTRACT(EPOCH FROM (NOW() - triggered_at)) / 86400
        END as duration_days
      FROM critical_drug_alerts
      WHERE alert_type = 'stockout'
      ORDER BY triggered_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/pharmacy/buffer/reports/emergency-procurement", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT a.*, 
        CASE WHEN a.resolved_at IS NOT NULL THEN
          ROUND(EXTRACT(EPOCH FROM (a.resolved_at - a.triggered_at)) / 3600, 1)
        ELSE NULL END as resolution_hours
      FROM critical_drug_alerts a
      WHERE a.alert_type IN ('stockout', 'below_30_days')
      ORDER BY a.triggered_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
