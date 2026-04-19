import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope } from "../lib/branch-scope";

const router = Router();
router.use("/pharmacy/reports", requireAuth, requirePharmacyAccess("reports"));
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

function bs(req: any, alias = "", column = "branch_id") {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return sql`TRUE`;
  if (scope.length === 0) return sql`FALSE`;
  const col = alias ? sql.raw(`${alias}.${column}`) : sql.raw(column);
  return sql`${col} = ANY(${scope}::int[])`;
}

router.get("/pharmacy/reports/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const scope = bs(req);
    const kpis = await db.execute(sql`
      SELECT
        COALESCE((SELECT SUM(net_amount) FROM pharmacy_bills WHERE created_at >= CURRENT_DATE AND ${scope}), 0) +
        COALESCE((SELECT SUM(net_amount) FROM pos_transactions WHERE transaction_type='sale' AND status='completed' AND created_at >= CURRENT_DATE AND ${scope}), 0) as today_revenue,
        (SELECT count(*) FROM dispense_orders WHERE created_at >= CURRENT_DATE AND ${scope}) as prescriptions_today,
        (SELECT count(*) FROM pharmacy_stock WHERE qty_available > 0 AND expiry_date <= CURRENT_DATE + interval '30 days' AND ${scope}) as near_expiry_items,
        (SELECT count(DISTINCT drug_master_id) FROM pharmacy_stock ps
          WHERE ps.qty_available < 10 AND ps.qty_available > 0 AND ${bs(req,"ps")}) as stockout_risk,
        (SELECT count(*) FROM insurance_claims WHERE status IN ('submitted','under_review')) as pending_claims,
        (SELECT ROUND(AVG(rating)::numeric, 1) FROM patient_feedback WHERE submitted_at >= CURRENT_DATE - interval '30 days') as satisfaction_score,
        (SELECT count(*) FROM dispense_orders WHERE status = 'queued' AND created_at < NOW() - interval '2 hours' AND ${scope}) as overdue_prescriptions
    `);

    const revenueTrend = await db.execute(sql`
      SELECT d.dt::date as date,
        COALESCE(bills.amt, 0) + COALESCE(pos.amt, 0) as revenue,
        COALESCE(rets.amt, 0) as returns
      FROM generate_series(CURRENT_DATE - interval '29 days', CURRENT_DATE, '1 day') d(dt)
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(net_amount), 0) as amt FROM pharmacy_bills WHERE created_at::date = d.dt::date AND ${scope}
      ) bills ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(net_amount), 0) as amt FROM pos_transactions WHERE transaction_type='sale' AND status='completed' AND created_at::date = d.dt::date AND ${scope}
      ) pos ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(total_refund_amount), 0) as amt FROM pharmacy_returns WHERE created_at::date = d.dt::date AND ${scope}
      ) rets ON true
      ORDER BY d.dt
    `);

    const topDrugs = await db.execute(sql`
      SELECT dm.brand_name, dm.generic_name,
        COALESCE(SUM(di.qty_dispensed * di.mrp), 0) as sales_value,
        COALESCE(SUM(di.qty_dispensed), 0) as qty_sold
      FROM dispense_items di
      JOIN drug_master dm ON di.drug_master_id = dm.id
      JOIN dispense_orders d ON di.dispense_order_id = d.id
      WHERE d.created_at >= CURRENT_DATE - interval '30 days'
      GROUP BY dm.id, dm.brand_name, dm.generic_name
      ORDER BY sales_value DESC
      LIMIT 20
    `);

    const dispensingTat = await db.execute(sql`
      SELECT d.dt::date as date,
        COALESCE(AVG(EXTRACT(EPOCH FROM (dord.updated_at - dord.created_at)) / 60), 0) as avg_tat_minutes
      FROM generate_series(CURRENT_DATE - interval '13 days', CURRENT_DATE, '1 day') d(dt)
      LEFT JOIN dispense_orders dord ON dord.created_at::date = d.dt::date AND dord.status = 'dispensed'
      GROUP BY d.dt
      ORDER BY d.dt
    `);

    const satisfactionTrend = await db.execute(sql`
      SELECT d.dt::date as date,
        COALESCE(AVG(pf.rating), 0) as avg_rating,
        COUNT(pf.id) as count
      FROM generate_series(CURRENT_DATE - interval '29 days', CURRENT_DATE, '1 day') d(dt)
      LEFT JOIN patient_feedback pf ON pf.submitted_at::date = d.dt::date
      GROUP BY d.dt
      ORDER BY d.dt
    `);

    res.json({
      kpis: kpis.rows[0],
      revenue_trend: revenueTrend.rows,
      top_drugs: topDrugs.rows,
      dispensing_tat: dispensingTat.rows,
      satisfaction_trend: satisfactionTrend.rows,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/daily-dispensing", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const dateFrom = req.query.from as string || new Date().toISOString().split('T')[0];
  const dateTo = req.query.to as string || dateFrom;
  try {
    const rows = await db.execute(sql`
      SELECT dord.created_at::date as date, dord.dispense_number,
        dm.brand_name, dm.generic_name, dm.strength,
        di.qty_dispensed as quantity, di.mrp as unit_price, (di.qty_dispensed * di.mrp) as line_total,
        pp.name as patient_name, dord.status
      FROM dispense_orders dord
      JOIN dispense_items di ON di.dispense_order_id = dord.id
      JOIN drug_master dm ON di.drug_master_id = dm.id
      LEFT JOIN pharm_patients pp ON dord.patient_id = pp.id
      WHERE dord.created_at::date >= ${dateFrom}::date AND dord.created_at::date <= ${dateTo}::date AND ${bs(req,"dord")}
      ORDER BY dord.created_at DESC
    `);
    const summary = {
      total_prescriptions: new Set(rows.rows.map((r: any) => r.dispense_number)).size,
      total_items: rows.rows.length,
      total_qty: rows.rows.reduce((s: number, r: any) => s + parseInt(r.quantity || 0), 0),
      total_value: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.line_total || 0), 0),
    };
    res.json({ rows: rows.rows, summary });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/counter-sales", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const dateFrom = req.query.from as string || new Date().toISOString().split('T')[0];
  const dateTo = req.query.to as string || dateFrom;
  try {
    const rows = await db.execute(sql`
      SELECT ps.id as session_id, c.counter_name, ps.cashier_name,
        ps.session_open_at as opened_at, ps.session_close_at as closed_at,
        COUNT(pt.id) as txn_count,
        COALESCE(SUM(CASE WHEN pt.transaction_type='sale' THEN pt.net_amount ELSE 0 END), 0) as total_sales,
        COALESCE(SUM(CASE WHEN pt.transaction_type='return' THEN pt.net_amount ELSE 0 END), 0) as total_returns,
        COALESCE(SUM(CASE WHEN pt.transaction_type='sale' AND pt.payment_mode='cash' THEN pt.net_amount ELSE 0 END), 0) as cash_sales,
        COALESCE(SUM(CASE WHEN pt.transaction_type='sale' AND pt.payment_mode='upi' THEN pt.net_amount ELSE 0 END), 0) as upi_sales,
        COALESCE(SUM(CASE WHEN pt.transaction_type='sale' AND pt.payment_mode='card' THEN pt.net_amount ELSE 0 END), 0) as card_sales
      FROM pos_sessions ps
      LEFT JOIN counters c ON ps.counter_id = c.id
      LEFT JOIN pos_transactions pt ON pt.session_id = ps.id
      WHERE ps.session_open_at::date >= ${dateFrom}::date AND ps.session_open_at::date <= ${dateTo}::date AND ${bs(req,"ps")}
      GROUP BY ps.id, c.counter_name, ps.cashier_name, ps.session_open_at, ps.session_close_at
      ORDER BY ps.session_open_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/pending-prescriptions", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT dord.id, dord.dispense_number, dord.status, dord.created_at,
        pp.name as patient_name,
        EXTRACT(EPOCH FROM (NOW() - dord.created_at)) / 3600 as hours_pending,
        (SELECT count(*) FROM dispense_items di WHERE di.dispense_order_id = dord.id) as item_count
      FROM dispense_orders dord
      LEFT JOIN pharm_patients pp ON dord.patient_id = pp.id
      WHERE dord.status IN ('queued', 'in_progress') AND ${bs(req,"dord")}
      ORDER BY dord.created_at ASC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/stock-statement", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const search = (req.query.q as string || '').trim();
  try {
    let cond = sql`ps.qty_available > 0 AND ${bs(req,"ps")}`;
    if (search) cond = sql`${cond} AND (dm.brand_name ILIKE ${'%' + search + '%'} OR dm.generic_name ILIKE ${'%' + search + '%'})`;
    const rows = await db.execute(sql`
      SELECT dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        dm.hsn_code, dm.gst_rate,
        ps.batch_no, ps.expiry_date, ps.qty_available, ps.qty_reserved,
        ps.qty_quarantined, ps.unit_cost, ps.mrp,
        rl.rack_code, rl.shelf, rl.bin,
        (ps.qty_available * ps.unit_cost) as cost_value,
        (ps.qty_available * ps.mrp) as mrp_value,
        (ps.expiry_date - CURRENT_DATE) as days_to_expiry
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      LEFT JOIN rack_locations rl ON ps.rack_location_id = rl.id
      WHERE ${cond}
      ORDER BY dm.brand_name, ps.expiry_date
    `);
    const totals = {
      total_items: rows.rows.length,
      total_qty: rows.rows.reduce((s: number, r: any) => s + parseInt(r.qty_available || 0), 0),
      cost_value: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.cost_value || 0), 0),
      mrp_value: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.mrp_value || 0), 0),
    };
    res.json({ rows: rows.rows, totals });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/dead-stock", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const days = parseInt(req.query.days as string) || 90;
  try {
    const rows = await db.execute(sql`
      SELECT dm.brand_name, dm.generic_name, dm.strength,
        ps.batch_no, ps.expiry_date, ps.qty_available, ps.unit_cost, ps.mrp,
        ps.last_movement_date,
        (CURRENT_DATE - ps.last_movement_date::date) as days_no_movement,
        (ps.qty_available * ps.unit_cost) as stuck_value
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      WHERE ps.qty_available > 0
        AND ps.last_movement_date < CURRENT_DATE - (${days} || ' days')::interval
        AND ${bs(req,"ps")}
      ORDER BY days_no_movement DESC
    `);
    res.json({ rows: rows.rows, days_threshold: days, total_stuck_value: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.stuck_value || 0), 0) });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/abc-analysis", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      WITH drug_values AS (
        SELECT dm.id, dm.brand_name, dm.generic_name, dm.strength,
          COALESCE(SUM(dca.net_consumption * ps_avg.avg_cost), 0) as consumption_value,
          COALESCE(SUM(dca.net_consumption), 0) as total_consumption
        FROM drug_master dm
        LEFT JOIN drug_consumption_analytics dca ON dca.drug_master_id = dm.id
        LEFT JOIN LATERAL (
          SELECT AVG(unit_cost) as avg_cost FROM pharmacy_stock WHERE drug_master_id = dm.id
        ) ps_avg ON true
        WHERE dm.is_active = true
        GROUP BY dm.id, dm.brand_name, dm.generic_name, dm.strength
        HAVING COALESCE(SUM(dca.net_consumption), 0) > 0
      ),
      ranked AS (
        SELECT *, SUM(consumption_value) OVER (ORDER BY consumption_value DESC) as cumulative_value,
          SUM(consumption_value) OVER () as grand_total
        FROM drug_values
      )
      SELECT *, ROUND((cumulative_value / NULLIF(grand_total, 0) * 100)::numeric, 1) as cumulative_pct,
        CASE
          WHEN cumulative_value / NULLIF(grand_total, 0) <= 0.70 THEN 'A'
          WHEN cumulative_value / NULLIF(grand_total, 0) <= 0.90 THEN 'B'
          ELSE 'C'
        END as abc_class
      FROM ranked
      ORDER BY consumption_value DESC
    `);
    const classes = { A: 0, B: 0, C: 0 };
    rows.rows.forEach((r: any) => { classes[r.abc_class as keyof typeof classes]++; });
    res.json({ rows: rows.rows, class_counts: classes });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/stock-valuation", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT dc.name as category,
        COUNT(DISTINCT ps.drug_master_id) as drug_count,
        SUM(ps.qty_available) as total_qty,
        ROUND(SUM(ps.qty_available * ps.unit_cost)::numeric, 2) as cost_value,
        ROUND(SUM(ps.qty_available * ps.mrp)::numeric, 2) as mrp_value,
        ROUND((SUM(ps.qty_available * ps.mrp) - SUM(ps.qty_available * ps.unit_cost))::numeric, 2) as margin
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      LEFT JOIN drug_categories dc ON dm.drug_category_id = dc.id
      WHERE ps.qty_available > 0
      GROUP BY dc.name
      ORDER BY cost_value DESC
    `);
    const totals = {
      cost_value: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.cost_value || 0), 0),
      mrp_value: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.mrp_value || 0), 0),
      margin: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.margin || 0), 0),
    };
    res.json({ rows: rows.rows, totals });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/daily-sales-register", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const dateFrom = req.query.from as string || new Date().toISOString().split('T')[0];
  const dateTo = req.query.to as string || dateFrom;
  try {
    const bills = await db.execute(sql`
      SELECT pb.bill_number, pb.created_at as bill_date, pb.bill_type,
        COALESCE(pp.name, pb.customer_name) as patient_name,
        pb.subtotal, pb.discount_amount, pb.gst_amount as tax_amount,
        pb.net_amount as total_amount, pb.payment_mode
      FROM pharmacy_bills pb
      LEFT JOIN pharm_patients pp ON pb.patient_id = pp.id
      WHERE pb.created_at::date >= ${dateFrom}::date AND pb.created_at::date <= ${dateTo}::date AND ${bs(req,"pb")}
      ORDER BY pb.created_at DESC
    `);
    const pos = await db.execute(sql`
      SELECT pt.transaction_number as bill_number, pt.created_at as bill_date,
        'retail' as bill_type, pt.customer_name as patient_name,
        pt.subtotal, pt.discount_amount, pt.gst_total as tax_amount,
        pt.net_amount as total_amount, pt.payment_mode
      FROM pos_transactions pt
      WHERE pt.transaction_type = 'sale' AND pt.status = 'completed' AND pt.created_at::date >= ${dateFrom}::date AND pt.created_at::date <= ${dateTo}::date AND ${bs(req,"pt")}
      ORDER BY pt.created_at DESC
    `);
    const allSales = [...bills.rows, ...pos.rows].sort((a: any, b: any) =>
      new Date(b.bill_date).getTime() - new Date(a.bill_date).getTime()
    );
    const totals = {
      count: allSales.length,
      gross: allSales.reduce((s: number, r: any) => s + parseFloat(r.total_amount || 0), 0),
      tax: allSales.reduce((s: number, r: any) => s + parseFloat(r.tax_amount || 0), 0),
      discount: allSales.reduce((s: number, r: any) => s + parseFloat(r.discount_amount || 0), 0),
    };
    res.json({ rows: allSales, totals });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/gst-register", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const month = parseInt(req.query.month as string) || new Date().getMonth() + 1;
  const year = parseInt(req.query.year as string) || new Date().getFullYear();
  try {
    const rows = await db.execute(sql`
      SELECT dm.hsn_code, dm.gst_rate,
        SUM(di.qty_dispensed) as total_qty,
        ROUND(SUM(di.qty_dispensed * di.mrp)::numeric, 2) as taxable_value,
        ROUND(SUM(di.qty_dispensed * di.mrp * dm.gst_rate / 200)::numeric, 2) as cgst,
        ROUND(SUM(di.qty_dispensed * di.mrp * dm.gst_rate / 200)::numeric, 2) as sgst,
        ROUND(SUM(di.qty_dispensed * di.mrp * (1 + dm.gst_rate / 100))::numeric, 2) as total_value
      FROM dispense_items di
      JOIN drug_master dm ON di.drug_master_id = dm.id
      JOIN dispense_orders dord ON di.dispense_order_id = dord.id
      WHERE EXTRACT(MONTH FROM dord.created_at) = ${month}
        AND EXTRACT(YEAR FROM dord.created_at) = ${year}
        AND ${bs(req,"dord")}
      GROUP BY dm.hsn_code, dm.gst_rate
      ORDER BY dm.hsn_code
    `);
    res.json({ rows: rows.rows, month, year });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/revenue", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const dateFrom = req.query.from as string || new Date(Date.now() - 30 * 86400000).toISOString().split('T')[0];
  const dateTo = req.query.to as string || new Date().toISOString().split('T')[0];
  try {
    const scope = bs(req);
    const result = await db.execute(sql`
      SELECT
        COALESCE((SELECT SUM(net_amount) FROM pharmacy_bills WHERE created_at::date >= ${dateFrom}::date AND created_at::date <= ${dateTo}::date AND ${scope}), 0) as bill_revenue,
        COALESCE((SELECT SUM(net_amount) FROM pos_transactions WHERE transaction_type='sale' AND status='completed' AND created_at::date >= ${dateFrom}::date AND created_at::date <= ${dateTo}::date AND ${scope}), 0) as pos_revenue,
        COALESCE((SELECT SUM(total_refund_amount) FROM pharmacy_returns WHERE created_at::date >= ${dateFrom}::date AND created_at::date <= ${dateTo}::date AND ${scope}), 0) as total_returns,
        COALESCE((SELECT SUM(discount_amount) FROM pharmacy_bills WHERE created_at::date >= ${dateFrom}::date AND created_at::date <= ${dateTo}::date AND ${scope}), 0) as total_discount,
        COALESCE((SELECT SUM(gst_amount) FROM pharmacy_bills WHERE created_at::date >= ${dateFrom}::date AND created_at::date <= ${dateTo}::date AND ${scope}), 0) +
        COALESCE((SELECT SUM(gst_total) FROM pos_transactions WHERE transaction_type='sale' AND status='completed' AND created_at::date >= ${dateFrom}::date AND created_at::date <= ${dateTo}::date AND ${scope}), 0) as total_tax
    `);
    const r = result.rows[0] as any;
    const gross = parseFloat(r.bill_revenue) + parseFloat(r.pos_revenue);
    res.json({
      gross_sales: gross,
      returns: parseFloat(r.total_returns),
      net_revenue: gross - parseFloat(r.total_returns),
      discount: parseFloat(r.total_discount),
      tax: parseFloat(r.total_tax),
      net_collections: gross - parseFloat(r.total_returns) - parseFloat(r.total_discount),
      period: { from: dateFrom, to: dateTo },
    });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/insurance-claims", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT ic.claim_number, ic.status, ic.claim_amount, ic.approved_amount,
        ic.created_at, ic.updated_at,
        tim.tpa_name,
        pb.bill_number,
        COALESCE(pp.name, pb.customer_name) as patient_name,
        (CURRENT_DATE - ic.created_at::date) as aging_days
      FROM insurance_claims ic
      LEFT JOIN tpa_insurance_master tim ON ic.tpa_id = tim.id
      LEFT JOIN pharmacy_bills pb ON ic.pharmacy_bill_id = pb.id
      LEFT JOIN pharm_patients pp ON pb.patient_id = pp.id
      ORDER BY ic.created_at DESC
    `);
    const summary = {
      total: rows.rows.length,
      submitted: rows.rows.filter((r: any) => r.status === 'submitted').length,
      approved: rows.rows.filter((r: any) => r.status === 'approved').length,
      rejected: rows.rows.filter((r: any) => r.status === 'rejected').length,
      total_claimed: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.claim_amount || 0), 0),
      total_approved: rows.rows.reduce((s: number, r: any) => s + parseFloat(r.approved_amount || 0), 0),
    };
    res.json({ rows: rows.rows, summary });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/schedule-h-log", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const dateFrom = req.query.from as string || new Date(Date.now() - 30 * 86400000).toISOString().split('T')[0];
  const dateTo = req.query.to as string || new Date().toISOString().split('T')[0];
  try {
    const rows = await db.execute(sql`
      SELECT dord.dispense_number, dord.created_at,
        dm.brand_name, dm.generic_name, dm.strength, dm.schedule_type,
        di.qty_dispensed as quantity, di.batch_no as batch_number,
        pp.name as patient_name,
        ppi.prescription_id
      FROM dispense_items di
      JOIN drug_master dm ON di.drug_master_id = dm.id
      JOIN dispense_orders dord ON di.dispense_order_id = dord.id
      LEFT JOIN pharm_patients pp ON dord.patient_id = pp.id
      LEFT JOIN pharm_prescription_items ppi ON ppi.id = di.prescription_item_id
      WHERE dm.schedule_type IN ('H', 'H1')
        AND dord.created_at::date >= ${dateFrom}::date AND dord.created_at::date <= ${dateTo}::date
      ORDER BY dord.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/narcotic-register", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const dateFrom = req.query.from as string || new Date(Date.now() - 90 * 86400000).toISOString().split('T')[0];
  const dateTo = req.query.to as string || new Date().toISOString().split('T')[0];
  try {
    const rows = await db.execute(sql`
      SELECT dord.dispense_number, dord.created_at as dispense_date,
        dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        di.qty_dispensed as quantity, di.batch_no as batch_number,
        pp.name as patient_name,
        ppi.prescription_id
      FROM dispense_items di
      JOIN drug_master dm ON di.drug_master_id = dm.id
      JOIN dispense_orders dord ON di.dispense_order_id = dord.id
      LEFT JOIN pharm_patients pp ON dord.patient_id = pp.id
      LEFT JOIN pharm_prescription_items ppi ON ppi.id = di.prescription_item_id
      WHERE (dm.schedule_type IN ('X', 'narcotic', 'psychotropic') OR dm.is_habit_forming = true)
        AND dord.created_at::date >= ${dateFrom}::date AND dord.created_at::date <= ${dateTo}::date
      ORDER BY dord.created_at DESC
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/nabh-audit", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const metrics = await db.execute(sql`
      SELECT
        (SELECT count(*) FROM dispense_orders WHERE created_at >= CURRENT_DATE - interval '30 days') as total_dispensed_30d,
        (SELECT count(*) FROM dispense_orders WHERE status = 'dispensed' AND created_at >= CURRENT_DATE - interval '30 days') as completed_30d,
        (SELECT count(*) FROM counselling_sessions WHERE counselling_date >= CURRENT_DATE - interval '30 days') as counselling_sessions_30d,
        (SELECT count(*) FROM counselling_sessions WHERE patient_understanding_level = 'poor' AND counselling_date >= CURRENT_DATE - interval '30 days') as poor_understanding_30d,
        (SELECT ROUND(AVG(rating)::numeric, 2) FROM patient_feedback WHERE submitted_at >= CURRENT_DATE - interval '30 days') as avg_satisfaction_30d,
        (SELECT count(*) FROM patient_feedback WHERE rating <= 2 AND submitted_at >= CURRENT_DATE - interval '30 days') as negative_feedback_30d,
        (SELECT count(*) FROM pharmacy_stock WHERE qty_available > 0 AND expiry_date <= CURRENT_DATE) as expired_stock_count,
        (SELECT count(*) FROM pharmacy_returns WHERE created_at >= CURRENT_DATE - interval '30 days') as returns_30d
    `);
    const m = metrics.rows[0] as any;
    const dispensingAccuracy = parseInt(m.total_dispensed_30d) > 0
      ? ((parseInt(m.completed_30d) / parseInt(m.total_dispensed_30d)) * 100).toFixed(1)
      : '0';
    const counsellingRate = parseInt(m.total_dispensed_30d) > 0
      ? ((parseInt(m.counselling_sessions_30d) / parseInt(m.total_dispensed_30d)) * 100).toFixed(1)
      : '0';

    res.json({
      ...m,
      dispensing_accuracy: dispensingAccuracy,
      counselling_compliance_rate: counsellingRate,
    });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/reports/config", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`SELECT * FROM pharmacy_reports_config ORDER BY report_type, report_name`);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/reports/config", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    report_name: z.string().min(1),
    report_type: z.string().min(1),
    schedule: z.enum(["manual", "daily", "weekly", "monthly"]).default("manual"),
    recipients: z.array(z.string()).default([]),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const result = await db.execute(sql`
      INSERT INTO pharmacy_reports_config (report_name, report_type, schedule, recipients)
      VALUES (${d.report_name}, ${d.report_type}, ${d.schedule}, ${JSON.stringify(d.recipients)}::jsonb)
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

export default router;
