import { paramId } from "../lib/query";
import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed } from "../lib/branch-scope";

const router = Router();
router.use("/pharmacy/branches", requireAuth, requirePharmacyAccess("branches"));
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const nextTransferNumber = async () => {
  const r = await db.execute(sql`SELECT nextval('pharmacy_transfer_number_seq') as n`);
  return `PT-${String((r.rows[0] as any).n).padStart(6, '0')}`;
};

router.get("/pharmacy/branches", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const scopeClause = branchScopeRawClause(scope, "pb.branch_id");
    const rows = await db.execute(sql`
      SELECT pb.*,
        ab.name as branch_name, ab.code as branch_code,
        u.full_name as pharmacist_name,
        parent.pharmacy_name as parent_pharmacy_name,
        (SELECT count(*) FROM pharmacy_stock ps WHERE ps.pharmacy_branch_id = pb.id AND ps.qty_available > 0) as stock_items,
        (SELECT COALESCE(SUM(ps.qty_available * ps.mrp), 0) FROM pharmacy_stock ps WHERE ps.pharmacy_branch_id = pb.id AND ps.qty_available > 0) as stock_value
      FROM pharmacy_branches pb
      LEFT JOIN auth_branches ab ON pb.branch_id = ab.id
      LEFT JOIN auth_users u ON pb.responsible_pharmacist_id = u.id
      LEFT JOIN pharmacy_branches parent ON pb.parent_pharmacy_id = parent.id
      WHERE ${sql.raw(scopeClause)}
      ORDER BY pb.pharmacy_type, pb.pharmacy_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/branches/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  try {
    const rows = await db.execute(sql`
      SELECT pb.*,
        ab.name as branch_name, ab.code as branch_code,
        u.full_name as pharmacist_name, u.phone as pharmacist_phone,
        parent.pharmacy_name as parent_pharmacy_name
      FROM pharmacy_branches pb
      LEFT JOIN auth_branches ab ON pb.branch_id = ab.id
      LEFT JOIN auth_users u ON pb.responsible_pharmacist_id = u.id
      LEFT JOIN pharmacy_branches parent ON pb.parent_pharmacy_id = parent.id
      WHERE pb.id = ${id}
    `);
    if (rows.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    const row = rows.rows[0] as any;
    if (!assertBranchAllowed(req, res, row.branch_id, { allowNull: true })) return;
    res.json(row);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/branches", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    branch_id: z.number().optional(),
    pharmacy_name: z.string().min(1),
    pharmacy_type: z.enum(["main", "satellite", "emergency", "OTC_kiosk"]),
    drug_license_number: z.string().optional(),
    license_valid_upto: z.string().optional(),
    responsible_pharmacist_id: z.number().optional(),
    operating_hours: z.any().optional(),
    is_24x7: z.boolean().default(false),
    prescription_routing: z.array(z.string()).default([]),
    parent_pharmacy_id: z.number().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const scope = resolveRequestBranchScope(req);
    let branchId = d.branch_id;
    if (branchId == null && Array.isArray(scope) && scope.length > 0) branchId = scope[0];
    if (branchId == null) branchId = 1;
    if (!assertBranchAllowed(req, res, branchId, { allowNull: false })) return;
    const result = await db.execute(sql`
      INSERT INTO pharmacy_branches (branch_id, pharmacy_name, pharmacy_type, drug_license_number, license_valid_upto,
        responsible_pharmacist_id, operating_hours, is_24x7, prescription_routing, parent_pharmacy_id)
      VALUES (${branchId}, ${d.pharmacy_name}, ${d.pharmacy_type},
        ${d.drug_license_number || null}, ${d.license_valid_upto || null}::date,
        ${d.responsible_pharmacist_id || null}, ${JSON.stringify(d.operating_hours || {})}::jsonb,
        ${d.is_24x7}, ${'{' + d.prescription_routing.join(',') + '}'}::varchar[],
        ${d.parent_pharmacy_id || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.put("/pharmacy/branches/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  const body = z.object({
    pharmacy_name: z.string().min(1).optional(),
    pharmacy_type: z.enum(["main", "satellite", "emergency", "OTC_kiosk"]).optional(),
    drug_license_number: z.string().optional().nullable(),
    license_valid_upto: z.string().optional().nullable(),
    responsible_pharmacist_id: z.number().optional().nullable(),
    operating_hours: z.any().optional(),
    is_24x7: z.boolean().optional(),
    prescription_routing: z.array(z.string()).optional(),
    parent_pharmacy_id: z.number().optional().nullable(),
    is_active: z.boolean().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const existing = await db.execute(sql`SELECT branch_id FROM pharmacy_branches WHERE id = ${id}`);
    if (existing.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id, { allowNull: true })) return;
    const d = body.data;
    const parts: ReturnType<typeof sql>[] = [];
    if (d.pharmacy_name !== undefined) parts.push(sql`pharmacy_name = ${d.pharmacy_name}`);
    if (d.pharmacy_type !== undefined) parts.push(sql`pharmacy_type = ${d.pharmacy_type}`);
    if (d.drug_license_number !== undefined) parts.push(sql`drug_license_number = ${d.drug_license_number}`);
    if (d.license_valid_upto !== undefined) parts.push(sql`license_valid_upto = ${d.license_valid_upto}::date`);
    if (d.responsible_pharmacist_id !== undefined) parts.push(sql`responsible_pharmacist_id = ${d.responsible_pharmacist_id}`);
    if (d.operating_hours !== undefined) parts.push(sql`operating_hours = ${JSON.stringify(d.operating_hours)}::jsonb`);
    if (d.is_24x7 !== undefined) parts.push(sql`is_24x7 = ${d.is_24x7}`);
    if (d.prescription_routing !== undefined) parts.push(sql`prescription_routing = ${'{' + d.prescription_routing.join(',') + '}'}::varchar[]`);
    if (d.parent_pharmacy_id !== undefined) parts.push(sql`parent_pharmacy_id = ${d.parent_pharmacy_id}`);
    if (d.is_active !== undefined) parts.push(sql`is_active = ${d.is_active}`);
    if (parts.length === 0) { res.json({ message: "No changes" }); return; }

    parts.push(sql`updated_at = now()`);
    const result = await db.execute(sql`
      UPDATE pharmacy_branches SET ${sql.join(parts, sql`, `)}
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/branches/network/overview", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const scopeClause = branchScopeRawClause(scope, "pb.branch_id");
    const branches = await db.execute(sql`
      SELECT pb.id, pb.pharmacy_name, pb.pharmacy_type, pb.is_24x7, pb.is_active,
        pb.drug_license_number, pb.license_valid_upto, pb.operating_hours,
        pb.prescription_routing, pb.parent_pharmacy_id,
        u.full_name as pharmacist_name,
        ab.name as branch_name,
        (SELECT count(*) FROM pharmacy_stock ps WHERE ps.pharmacy_branch_id = pb.id AND ps.qty_available > 0) as stock_items,
        (SELECT COALESCE(SUM(ps.qty_available), 0) FROM pharmacy_stock ps WHERE ps.pharmacy_branch_id = pb.id AND ps.qty_available > 0) as total_qty,
        (SELECT COALESCE(SUM(ps.qty_available * ps.mrp), 0) FROM pharmacy_stock ps WHERE ps.pharmacy_branch_id = pb.id AND ps.qty_available > 0) as stock_value,
        (SELECT count(*) FROM pharmacy_stock ps WHERE ps.pharmacy_branch_id = pb.id AND ps.qty_available > 0 AND ps.expiry_date <= CURRENT_DATE + interval '30 days') as near_expiry,
        (SELECT count(*) FROM inter_pharmacy_transfers ipt WHERE (ipt.from_pharmacy_id = pb.id OR ipt.to_pharmacy_id = pb.id) AND ipt.status IN ('requested','approved','dispatched')) as pending_transfers
      FROM pharmacy_branches pb
      LEFT JOIN auth_users u ON pb.responsible_pharmacist_id = u.id
      LEFT JOIN auth_branches ab ON pb.branch_id = ab.id
      WHERE pb.is_active = true AND ${sql.raw(scopeClause)}
      ORDER BY pb.pharmacy_type, pb.pharmacy_name
    `);

    const totals = await db.execute(sql`
      SELECT
        count(DISTINCT pb.id) as total_pharmacies,
        count(DISTINCT pb.id) FILTER (WHERE pb.is_active) as active_pharmacies,
        COALESCE(SUM(stock.val), 0) as total_stock_value,
        COALESCE(SUM(stock.qty), 0) as total_stock_qty
      FROM pharmacy_branches pb
      LEFT JOIN LATERAL (
        SELECT SUM(ps.qty_available * ps.mrp) as val, SUM(ps.qty_available) as qty
        FROM pharmacy_stock ps WHERE ps.pharmacy_branch_id = pb.id AND ps.qty_available > 0
      ) stock ON true
      WHERE ${sql.raw(scopeClause)}
    `);

    res.json({ branches: branches.rows, totals: totals.rows[0] });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/branches/stock/cross-lookup", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const search = (req.query.q as string || '').trim();
  if (!search || search.length < 2) { res.json([]); return; }
  try {
    const scope = resolveRequestBranchScope(req);
    const scopeClause = branchScopeRawClause(scope, "pb.branch_id");
    const rows = await db.execute(sql`
      SELECT dm.id as drug_id, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        pb.id as pharmacy_branch_id, pb.pharmacy_name, pb.pharmacy_type,
        ps.batch_no, ps.expiry_date, ps.qty_available, ps.mrp, ps.unit_cost,
        rl.rack_code
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      JOIN pharmacy_branches pb ON ps.pharmacy_branch_id = pb.id
      LEFT JOIN rack_locations rl ON ps.rack_location_id = rl.id
      WHERE ps.qty_available > 0
        AND pb.is_active = true
        AND ${sql.raw(scopeClause)}
        AND (dm.brand_name ILIKE ${'%' + search + '%'} OR dm.generic_name ILIKE ${'%' + search + '%'})
      ORDER BY dm.brand_name, pb.pharmacy_name, ps.expiry_date
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/branches/stock/consolidated", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const scopeClause = branchScopeRawClause(scope, "pb.branch_id");
    const rows = await db.execute(sql`
      SELECT dm.id as drug_id, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form,
        COALESCE(SUM(ps.qty_available), 0) as total_qty,
        ROUND(AVG(ps.mrp)::numeric, 2) as avg_mrp,
        ROUND(SUM(ps.qty_available * ps.mrp)::numeric, 2) as total_value,
        json_agg(json_build_object(
          'pharmacy_id', pb.id, 'pharmacy_name', pb.pharmacy_name,
          'qty', ps.qty_available, 'batch', ps.batch_no, 'expiry', ps.expiry_date
        ) ORDER BY pb.pharmacy_name) as pharmacy_breakdown
      FROM pharmacy_stock ps
      JOIN drug_master dm ON ps.drug_master_id = dm.id
      JOIN pharmacy_branches pb ON ps.pharmacy_branch_id = pb.id
      WHERE ps.qty_available > 0 AND pb.is_active = true AND ${sql.raw(scopeClause)}
      GROUP BY dm.id, dm.brand_name, dm.generic_name, dm.strength, dm.dosage_form
      ORDER BY dm.brand_name
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/transfers", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = req.query.status as string;
  const pharmacyId = req.query.pharmacy_id as string;
  try {
    const scope = resolveRequestBranchScope(req);
    let cond = sql`1=1`;
    if (status) cond = sql`${cond} AND ipt.status = ${status}`;
    if (pharmacyId) {
      const pid = parseInt(pharmacyId);
      cond = sql`${cond} AND (ipt.from_pharmacy_id = ${pid} OR ipt.to_pharmacy_id = ${pid})`;
    }
    const fromScope = branchScopeRawClause(scope, "fp.branch_id");
    const toScope = branchScopeRawClause(scope, "tp.branch_id");
    const rows = await db.execute(sql`
      SELECT ipt.*,
        fp.pharmacy_name as from_pharmacy_name, fp.pharmacy_type as from_pharmacy_type,
        tp.pharmacy_name as to_pharmacy_name, tp.pharmacy_type as to_pharmacy_type
      FROM inter_pharmacy_transfers ipt
      JOIN pharmacy_branches fp ON ipt.from_pharmacy_id = fp.id
      JOIN pharmacy_branches tp ON ipt.to_pharmacy_id = tp.id
      WHERE ${cond} AND (${sql.raw(fromScope)} OR ${sql.raw(toScope)})
      ORDER BY ipt.created_at DESC
      LIMIT 100
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/transfers", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    from_pharmacy_id: z.number(),
    to_pharmacy_id: z.number(),
    items: z.array(z.object({
      drug_master_id: z.number(),
      brand_name: z.string(),
      batch_no: z.string(),
      expiry_date: z.string(),
      qty: z.number().min(1),
      mrp: z.number().optional(),
    })),
    reason: z.string().optional(),
    priority: z.enum(["normal", "urgent", "stat"]).default("normal"),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    if (d.from_pharmacy_id === d.to_pharmacy_id) {
      res.status(400).json({ error: "Source and destination must be different" }); return;
    }
    const scope = resolveRequestBranchScope(req);
    if (scope !== null) {
      const phRows = await db.execute(sql`SELECT id, branch_id FROM pharmacy_branches WHERE id IN (${d.from_pharmacy_id}, ${d.to_pharmacy_id})`);
      const fromRow = phRows.rows.find((r: any) => r.id === d.from_pharmacy_id) as any;
      if (!fromRow || !isBranchAllowed(scope, fromRow.branch_id)) {
        res.status(403).json({ error: "Source pharmacy not in your branch scope" }); return;
      }
    }
    const transferNum = await nextTransferNumber();
    const user = (req as any).user?.username || 'system';
    const result = await db.execute(sql`
      INSERT INTO inter_pharmacy_transfers (transfer_number, from_pharmacy_id, to_pharmacy_id, items, reason, priority, requested_by, status)
      VALUES (${transferNum}, ${d.from_pharmacy_id}, ${d.to_pharmacy_id}, ${JSON.stringify(d.items)}::jsonb, ${d.reason || null}, ${d.priority}, ${user}, 'requested')
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

async function assertTransferInScope(req: any, res: any, transferId: number): Promise<boolean> {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return true;
  const r = await db.execute(sql`
    SELECT fp.branch_id AS from_b, tp.branch_id AS to_b
    FROM inter_pharmacy_transfers ipt
    JOIN pharmacy_branches fp ON ipt.from_pharmacy_id = fp.id
    JOIN pharmacy_branches tp ON ipt.to_pharmacy_id = tp.id
    WHERE ipt.id = ${transferId}
  `);
  if (r.rows.length === 0) { res.status(404).json({ error: "Transfer not found" }); return false; }
  const row = r.rows[0] as any;
  if (!isBranchAllowed(scope, row.from_b) && !isBranchAllowed(scope, row.to_b)) {
    res.status(403).json({ error: "Transfer not in your branch scope" }); return false;
  }
  return true;
}

router.put("/pharmacy/transfers/:id/approve", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  if (!(await assertTransferInScope(req, res, id))) return;
  const user = (req as any).user?.username || 'system';
  try {
    const result = await db.execute(sql`
      UPDATE inter_pharmacy_transfers SET status = 'approved', approved_by = ${user}, approved_at = now(), updated_at = now()
      WHERE id = ${id} AND status = 'requested' RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Transfer not found or not in requested status" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.put("/pharmacy/transfers/:id/reject", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  if (!(await assertTransferInScope(req, res, id))) return;
  const user = (req as any).user?.username || 'system';
  const { reason } = req.body || {};
  try {
    const result = await db.execute(sql`
      UPDATE inter_pharmacy_transfers SET status = 'rejected', approved_by = ${user}, approved_at = now(),
        notes = ${reason || null}, updated_at = now()
      WHERE id = ${id} AND status = 'requested' RETURNING *
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Transfer not found or not in requested status" }); return; }
    res.json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.put("/pharmacy/transfers/:id/dispatch", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  if (!(await assertTransferInScope(req, res, id))) return;
  const user = (req as any).user?.username || 'system';
  try {
    await db.execute(sql`BEGIN`);

    const transfer = await db.execute(sql`SELECT * FROM inter_pharmacy_transfers WHERE id = ${id} AND status = 'approved' FOR UPDATE`);
    if (transfer.rows.length === 0) {
      await db.execute(sql`ROLLBACK`);
      res.status(404).json({ error: "Transfer not found or not in approved status" }); return;
    }

    const t = transfer.rows[0] as any;
    const items = typeof t.items === 'string' ? JSON.parse(t.items) : t.items;

    for (const item of items) {
      const upd = await db.execute(sql`
        UPDATE pharmacy_stock SET qty_available = qty_available - ${item.qty}, qty_reserved = qty_reserved + ${item.qty}, updated_at = now()
        WHERE pharmacy_branch_id = ${t.from_pharmacy_id} AND drug_master_id = ${item.drug_master_id} AND batch_no = ${item.batch_no}
          AND qty_available >= ${item.qty}
      `);
      if (upd.rowCount === 0) {
        await db.execute(sql`ROLLBACK`);
        res.status(400).json({ error: `Insufficient stock for ${item.brand_name} batch ${item.batch_no}` }); return;
      }
    }

    const result = await db.execute(sql`
      UPDATE inter_pharmacy_transfers SET status = 'dispatched', dispatched_by = ${user}, dispatched_at = now(), updated_at = now()
      WHERE id = ${id} AND status = 'approved' RETURNING *
    `);
    await db.execute(sql`COMMIT`);
    res.json(result.rows[0]);
  } catch (err) {
    await db.execute(sql`ROLLBACK`).catch(() => {});
    dbError(res, err);
  }
});

router.put("/pharmacy/transfers/:id/receive", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid ID" }); return; }
  if (!(await assertTransferInScope(req, res, id))) return;
  const user = (req as any).user?.username || 'system';
  try {
    await db.execute(sql`BEGIN`);

    const transfer = await db.execute(sql`SELECT * FROM inter_pharmacy_transfers WHERE id = ${id} AND status = 'dispatched' FOR UPDATE`);
    if (transfer.rows.length === 0) {
      await db.execute(sql`ROLLBACK`);
      res.status(404).json({ error: "Transfer not found or not in dispatched status" }); return;
    }

    const t = transfer.rows[0] as any;
    const items = typeof t.items === 'string' ? JSON.parse(t.items) : t.items;

    for (const item of items) {
      await db.execute(sql`
        UPDATE pharmacy_stock SET qty_reserved = GREATEST(qty_reserved - ${item.qty}, 0), updated_at = now()
        WHERE pharmacy_branch_id = ${t.from_pharmacy_id} AND drug_master_id = ${item.drug_master_id} AND batch_no = ${item.batch_no}
      `);

      const existing = await db.execute(sql`
        SELECT id FROM pharmacy_stock WHERE pharmacy_branch_id = ${t.to_pharmacy_id} AND drug_master_id = ${item.drug_master_id} AND batch_no = ${item.batch_no}
      `);

      if (existing.rows.length > 0) {
        await db.execute(sql`
          UPDATE pharmacy_stock SET qty_available = qty_available + ${item.qty}, last_movement_date = now(), updated_at = now()
          WHERE pharmacy_branch_id = ${t.to_pharmacy_id} AND drug_master_id = ${item.drug_master_id} AND batch_no = ${item.batch_no}
        `);
      } else {
        const srcStock = await db.execute(sql`
          SELECT branch_id, expiry_date, unit_cost, mrp FROM pharmacy_stock
          WHERE pharmacy_branch_id = ${t.from_pharmacy_id} AND drug_master_id = ${item.drug_master_id} AND batch_no = ${item.batch_no}
          LIMIT 1
        `);
        if (srcStock.rows.length > 0) {
          const src = srcStock.rows[0] as any;
          await db.execute(sql`
            INSERT INTO pharmacy_stock (branch_id, pharmacy_branch_id, drug_master_id, batch_no, expiry_date, qty_available, unit_cost, mrp, last_movement_date)
            VALUES (${src.branch_id}, ${t.to_pharmacy_id}, ${item.drug_master_id}, ${item.batch_no}, ${src.expiry_date}, ${item.qty}, ${src.unit_cost}, ${src.mrp}, now())
          `);
        }
      }
    }

    const result = await db.execute(sql`
      UPDATE inter_pharmacy_transfers SET status = 'received', received_by = ${user}, received_at = now(), updated_at = now()
      WHERE id = ${id} AND status = 'dispatched' RETURNING *
    `);
    await db.execute(sql`COMMIT`);
    res.json(result.rows[0]);
  } catch (err) {
    await db.execute(sql`ROLLBACK`).catch(() => {});
    dbError(res, err);
  }
});

// SCOPE: org-wide (auth_users has no branch_id; pharmacist roster filtered elsewhere)
router.get("/pharmacy/pharmacists", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT id, full_name, username, phone, role FROM auth_users
      WHERE role IN ('pharmacist', 'org_admin', 'branch_admin') AND is_active = true
      ORDER BY full_name
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

// SCOPE: org-wide (narcotic_mobile_log table has no branch_id)
router.post("/pharmacy/narcotic-log", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drug_name: z.string(),
    batch_no: z.string().optional(),
    transaction_type: z.enum(["receipt", "issue", "return", "destruction"]),
    quantity: z.number(),
    patient_name: z.string().optional(),
    patient_id: z.string().optional(),
    prescriber: z.string().optional(),
    witness: z.string().optional(),
    remarks: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) { res.status(400).json({ error: body.error.message }); return; }
  try {
    const d = body.data;
    const user = (req as any).user?.username || 'system';
    const result = await db.execute(sql`
      INSERT INTO narcotic_mobile_log (drug_name, batch_no, transaction_type, quantity, patient_name, patient_id, prescriber, witness, remarks, recorded_by, created_at)
      VALUES (${d.drug_name}, ${d.batch_no || null}, ${d.transaction_type}, ${d.quantity}, ${d.patient_name || null}, ${d.patient_id || null}, ${d.prescriber || null}, ${d.witness || null}, ${d.remarks || null}, ${user}, now())
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err) { dbError(res, err); }
});

export default router;
