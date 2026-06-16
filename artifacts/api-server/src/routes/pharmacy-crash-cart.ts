import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { resolveRequestBranchScope, branchScopeRawClause, isBranchAllowed } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/crash-cart", requireAuth, requirePharmacyAccess("crash_cart"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const LOCATION_TYPES = ['ICU','OT','ER','ward','labour_room','HDU','NICU','custom'] as const;
const CHECK_FREQUENCIES = [8, 12, 24] as const;

const cartCreateSchema = z.object({
  cart_name: z.string().min(1),
  location_type: z.enum(LOCATION_TYPES),
  branch_id: z.number().int().positive().optional(),
  department_id: z.number().int().positive().optional(),
  responsible_pharmacist_id: z.number().int().positive().optional(),
  responsible_nurse_id: z.number().int().positive().optional(),
  check_frequency_hours: z.number().refine(v => [8, 12, 24].includes(v)),
});

const drugItemSchema = z.object({
  drug_master_id: z.number().int().positive(),
  required_qty: z.number().int().positive(),
  required_strength: z.string().optional(),
  required_form: z.string().optional(),
  storage_position: z.string().optional(),
  is_mandatory: z.boolean().optional(),
});

const checkSchema = z.object({
  checked_by: z.string().min(1),
  witnessed_by: z.string().optional(),
  seal_number_before: z.string().optional(),
  seal_number_after: z.string().optional(),
  seal_intact: z.boolean(),
  seal_broken_reason: z.string().optional(),
  check_items: z.array(z.object({
    drug_id: z.number().int().positive(),
    required_qty: z.number().int().min(0),
    found_qty: z.number().int().min(0),
    expiry_date: z.string().optional(),
    is_present: z.boolean(),
    is_sealed: z.boolean().optional(),
    remarks: z.string().optional(),
  })),
});

const replenishSchema = z.object({
  triggered_by_check_id: z.number().int().positive().optional(),
  replenished_by: z.string().min(1),
  items: z.array(z.object({
    drug_id: z.number().int().positive(),
    qty_replaced: z.number().int().positive(),
    batch_no: z.string().optional(),
    expiry_date: z.string().optional(),
  })),
});

const sealSchema = z.object({
  seal_number: z.string().min(1),
  issued_by: z.string().min(1),
});

const DEFAULT_DRUG_LISTS: Record<string, { name: string; strength: string; form: string; qty: number; mandatory: boolean }[]> = {
  ER: [
    { name: "Adrenaline", strength: "1mg/mL", form: "injection", qty: 5, mandatory: true },
    { name: "Atropine", strength: "0.6mg/mL", form: "injection", qty: 5, mandatory: true },
    { name: "Lignocaine", strength: "2%", form: "injection", qty: 3, mandatory: true },
    { name: "Sodium Bicarbonate", strength: "7.5%", form: "injection", qty: 3, mandatory: true },
    { name: "Dopamine", strength: "200mg/5mL", form: "injection", qty: 2, mandatory: true },
    { name: "Adenosine", strength: "6mg/2mL", form: "injection", qty: 2, mandatory: true },
    { name: "Amiodarone", strength: "150mg/3mL", form: "injection", qty: 2, mandatory: true },
    { name: "Dextrose 50%", strength: "25mL", form: "injection", qty: 3, mandatory: true },
    { name: "Normal Saline", strength: "500mL", form: "IV fluid", qty: 2, mandatory: true },
  ],
  OT: [
    { name: "Succinylcholine", strength: "100mg", form: "injection", qty: 3, mandatory: true },
    { name: "Neostigmine", strength: "2.5mg/mL", form: "injection", qty: 3, mandatory: true },
    { name: "Atropine", strength: "0.6mg/mL", form: "injection", qty: 5, mandatory: true },
    { name: "Ephedrine", strength: "30mg/mL", form: "injection", qty: 3, mandatory: true },
    { name: "Hydrocortisone", strength: "100mg", form: "injection", qty: 2, mandatory: true },
    { name: "Adrenaline", strength: "1mg/mL", form: "injection", qty: 3, mandatory: true },
    { name: "Ondansetron", strength: "4mg/2mL", form: "injection", qty: 3, mandatory: true },
  ],
  ICU: [
    { name: "Adrenaline", strength: "1mg/mL", form: "injection", qty: 10, mandatory: true },
    { name: "Atropine", strength: "0.6mg/mL", form: "injection", qty: 5, mandatory: true },
    { name: "Amiodarone", strength: "150mg/3mL", form: "injection", qty: 3, mandatory: true },
    { name: "Dopamine", strength: "200mg/5mL", form: "injection", qty: 3, mandatory: true },
    { name: "Dobutamine", strength: "250mg/20mL", form: "injection", qty: 2, mandatory: true },
    { name: "Noradrenaline", strength: "4mg/4mL", form: "injection", qty: 3, mandatory: true },
    { name: "Sodium Bicarbonate", strength: "7.5%", form: "injection", qty: 5, mandatory: true },
    { name: "Calcium Gluconate", strength: "10%", form: "injection", qty: 3, mandatory: true },
    { name: "Magnesium Sulphate", strength: "50%", form: "injection", qty: 2, mandatory: true },
    { name: "Dextrose 50%", strength: "25mL", form: "injection", qty: 5, mandatory: true },
  ],
};

// ───── Cart Master CRUD ─────

router.get("/pharmacy/crash-cart/carts", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const scope = resolveRequestBranchScope(_req);
    const bc = branchScopeRawClause(scope, "cc.branch_id");
    const r = await db.execute(sql`
      SELECT cc.*,
        (SELECT COUNT(*) FROM crash_cart_drug_list WHERE cart_master_id = cc.id)::int AS drug_count,
        (SELECT MAX(submitted_at) FROM crash_cart_checks WHERE cart_master_id = cc.id) AS last_check_at,
        (SELECT status FROM crash_cart_checks WHERE cart_master_id = cc.id ORDER BY submitted_at DESC LIMIT 1) AS last_check_status,
        (SELECT seal_number FROM crash_cart_seals WHERE cart_master_id = cc.id AND status = 'active' ORDER BY created_at DESC LIMIT 1) AS current_seal
      FROM crash_cart_masters cc
      WHERE cc.is_active = true
        AND (cc.branch_id IS NULL OR ${sql.raw(bc)})
      ORDER BY cc.created_at DESC
    `);
    const carts = r.rows.map((c: any) => {
      let check_status = 'unknown';
      if (c.last_check_at) {
        const hrs = (Date.now() - new Date(c.last_check_at).getTime()) / 3600000;
        if (hrs <= c.check_frequency_hours) check_status = 'ok';
        else if (hrs <= c.check_frequency_hours * 1.5) check_status = 'due_soon';
        else check_status = 'overdue';
      } else {
        check_status = 'never_checked';
      }
      if (c.last_check_status === 'discrepancy' || c.last_check_status === 'replenishment_needed') {
        check_status = 'discrepancy';
      }
      return { ...c, check_status };
    });
    res.json(carts);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/crash-cart/carts/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`SELECT * FROM crash_cart_masters WHERE id = ${id}`);
    if (!r.rows.length) return res.status(404).json({ error: "Cart not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/carts", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const p = cartCreateSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;
  const scope = resolveRequestBranchScope(req);
  if (d.branch_id && !isBranchAllowed(scope, Number(d.branch_id))) return res.status(403).json({ error: "Branch not allowed" });
  try {
    const numR = await db.execute(sql`SELECT COALESCE(MAX(id),0)+1 AS next FROM crash_cart_masters`);
    const code = `CC-${d.location_type}-${String(numR.rows[0].next).padStart(3, '0')}`;
    const r = await db.execute(sql`
      INSERT INTO crash_cart_masters (cart_name, cart_code, location_type, branch_id, department_id,
        responsible_pharmacist_id, responsible_nurse_id, check_frequency_hours)
      VALUES (${d.cart_name}, ${code}, ${d.location_type}, ${d.branch_id || null}, ${d.department_id || null},
        ${d.responsible_pharmacist_id || null}, ${d.responsible_nurse_id || null}, ${d.check_frequency_hours})
      RETURNING *
    `);
    return res.status(201).json({ message: "Crash cart created", cart: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/crash-cart/carts/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const allowed = ['cart_name', 'location_type', 'check_frequency_hours', 'responsible_pharmacist_id', 'responsible_nurse_id', 'is_active'];
  const parts: any[] = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) parts.push(sql`${sql.raw(k)} = ${req.body[k]}`);
  }
  if (!parts.length) return res.status(400).json({ error: "No fields to update" });
  parts.push(sql`updated_at = NOW()`);
  try {
    const setCl = sql.join(parts, sql`, `);
    const r = await db.execute(sql`UPDATE crash_cart_masters SET ${setCl} WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

// ───── Drug List Management ─────

router.get("/pharmacy/crash-cart/carts/:id/drugs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT dl.*, dm.brand_name, dm.generic_name
      FROM crash_cart_drug_list dl
      LEFT JOIN drug_master dm ON dm.id = dl.drug_master_id
      WHERE dl.cart_master_id = ${id}
      ORDER BY dl.is_mandatory DESC, dl.storage_position
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/carts/:id/drugs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const cartId = paramId(req.params.id);
  if (!cartId) return res.status(400).json({ error: "Invalid cart ID" });
  const p = drugItemSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;
  try {
    const r = await db.execute(sql`
      INSERT INTO crash_cart_drug_list (cart_master_id, drug_master_id, required_qty, required_strength, required_form, storage_position, is_mandatory)
      VALUES (${cartId}, ${d.drug_master_id}, ${d.required_qty}, ${d.required_strength || null}, ${d.required_form || null}, ${d.storage_position || null}, ${d.is_mandatory !== false})
      RETURNING *
    `);
    return res.status(201).json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.delete("/pharmacy/crash-cart/drugs/:id", requireAuth, requireRbac("pharmacy",null,null,"void"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    await db.execute(sql`DELETE FROM crash_cart_drug_list WHERE id = ${id}`);
    return res.json({ message: "Removed" });
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/carts/:id/load-defaults", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const cartId = paramId(req.params.id);
  if (!cartId) return res.status(400).json({ error: "Invalid cart ID" });
  try {
    const cart = await db.execute(sql`SELECT * FROM crash_cart_masters WHERE id = ${cartId}`);
    if (!cart.rows.length) return res.status(404).json({ error: "Cart not found" });
    const locType = (cart.rows[0] as any).location_type;
    const defaults = DEFAULT_DRUG_LISTS[locType] || DEFAULT_DRUG_LISTS['ER'];
    let added = 0;
    for (const drug of defaults) {
      const existing = await db.execute(sql`
        SELECT id FROM crash_cart_drug_list 
        WHERE cart_master_id = ${cartId} AND required_strength = ${drug.strength} AND required_form = ${drug.form}
      `);
      if (existing.rows.length) continue;
      const dm = await db.execute(sql`SELECT id FROM drug_master WHERE brand_name ILIKE ${`%${drug.name}%`} LIMIT 1`);
      if (!dm.rows.length) continue;
      const drugId = (dm.rows[0] as any).id;
      await db.execute(sql`
        INSERT INTO crash_cart_drug_list (cart_master_id, drug_master_id, required_qty, required_strength, required_form, storage_position, is_mandatory)
        VALUES (${cartId}, ${drugId}, ${drug.qty}, ${drug.strength}, ${drug.form}, ${`Tray - ${drug.name}`}, ${drug.mandatory})
      `);
      added++;
    }
    return res.json({ message: `Loaded ${added} default drugs for ${locType} cart`, count: added });
  } catch (e) { return dbError(res, e); }
});

// ───── Check Workflow ─────

router.get("/pharmacy/crash-cart/carts/:id/checks", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT * FROM crash_cart_checks
      WHERE cart_master_id = ${id}
      ORDER BY submitted_at DESC
      LIMIT 50
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/carts/:id/checks", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const cartId = paramId(req.params.id);
  if (!cartId) return res.status(400).json({ error: "Invalid cart ID" });
  const p = checkSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;

  if (!d.seal_intact && (!d.seal_broken_reason || d.seal_broken_reason.trim().length < 3)) {
    return res.status(400).json({ error: "Seal broken reason is required when seal is not intact (min 3 characters)" });
  }

  const hasShortage = d.check_items.some(i => !i.is_present || i.found_qty < i.required_qty);
  const hasExpired = d.check_items.some(i => i.expiry_date && new Date(i.expiry_date) < new Date());
  const status = (hasShortage || hasExpired) ? 'discrepancy' : (!d.seal_intact ? 'discrepancy' : 'ok');
  const overall = d.check_items.length > 0 ? 'complete' : 'incomplete';

  try {
    const r = await db.execute(sql`
      INSERT INTO crash_cart_checks (cart_master_id, checked_by, witnessed_by,
        seal_number_before, seal_number_after, seal_intact, seal_broken_reason,
        status, check_items, overall_status)
      VALUES (${cartId}, ${d.checked_by}, ${d.witnessed_by || null},
        ${d.seal_number_before || null}, ${d.seal_number_after || null},
        ${d.seal_intact}, ${d.seal_broken_reason || null},
        ${status}, ${JSON.stringify(d.check_items)}::jsonb, ${overall})
      RETURNING *
    `);

    if (!d.seal_intact && d.seal_number_before) {
      await db.execute(sql`
        UPDATE crash_cart_seals SET status = 'broken', broken_at = NOW(),
          broken_by = ${d.checked_by}, break_reason = ${d.seal_broken_reason || 'Broken during check'}
        WHERE cart_master_id = ${cartId} AND seal_number = ${d.seal_number_before} AND status = 'active'
      `);
    }

    if (status === 'discrepancy') {
      const shortItems = d.check_items.filter(i => !i.is_present || i.found_qty < i.required_qty);
      const expiredItems = d.check_items.filter(i => i.is_present && i.expiry_date && new Date(i.expiry_date) < new Date());
      const repItems = [
        ...shortItems.map(i => ({
          drug_id: i.drug_id,
          qty_needed: i.required_qty - i.found_qty,
          reason: 'shortage',
        })),
        ...expiredItems.filter(i => !shortItems.find(s => s.drug_id === i.drug_id)).map(i => ({
          drug_id: i.drug_id,
          qty_needed: i.found_qty,
          reason: 'expired',
        })),
      ];
      if (repItems.length > 0) {
        await db.execute(sql`
          INSERT INTO crash_cart_replenishments (cart_master_id, triggered_by_check_id, replenished_by, items, status)
          VALUES (${cartId}, ${(r.rows[0] as any).id}, ${d.checked_by}, ${JSON.stringify(repItems)}::jsonb, 'pending')
        `);
      }
    }

    return res.status(201).json({
      message: status === 'ok' ? "Check complete - all items OK" : "Discrepancy found - replenishment triggered",
      check: r.rows[0],
      status,
    });
  } catch (e) { return dbError(res, e); }
});

// ───── Seal Management ─────

router.get("/pharmacy/crash-cart/carts/:id/seals", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT * FROM crash_cart_seals WHERE cart_master_id = ${id} ORDER BY created_at DESC LIMIT 50
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/carts/:id/seals", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const cartId = paramId(req.params.id);
  if (!cartId) return res.status(400).json({ error: "Invalid cart ID" });
  const p = sealSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  try {
    await db.execute(sql`
      UPDATE crash_cart_seals SET status = 'replaced' WHERE cart_master_id = ${cartId} AND status = 'active'
    `);
    const r = await db.execute(sql`
      INSERT INTO crash_cart_seals (cart_master_id, seal_number, issued_by) VALUES (${cartId}, ${p.data.seal_number}, ${p.data.issued_by}) RETURNING *
    `);
    return res.status(201).json({ message: "Seal issued", seal: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/seals/:id/break", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const { broken_by, break_reason } = req.body;
  if (!broken_by || !break_reason) return res.status(400).json({ error: "broken_by and break_reason required" });
  try {
    const r = await db.execute(sql`
      UPDATE crash_cart_seals SET status = 'broken', broken_at = NOW(), broken_by = ${broken_by}, break_reason = ${break_reason}
      WHERE id = ${id} AND status = 'active' RETURNING *
    `);
    if (!r.rows.length) return res.status(400).json({ error: "Seal not active" });
    return res.json({ message: "Seal broken - audit recorded", seal: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Replenishment ─────

router.get("/pharmacy/crash-cart/carts/:id/replenishments", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT * FROM crash_cart_replenishments WHERE cart_master_id = ${id} ORDER BY created_at DESC LIMIT 50
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/carts/:id/replenishments", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const cartId = paramId(req.params.id);
  if (!cartId) return res.status(400).json({ error: "Invalid cart ID" });
  const p = replenishSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;
  try {
    const r = await db.execute(sql`
      INSERT INTO crash_cart_replenishments (cart_master_id, triggered_by_check_id, replenished_by, items, status)
      VALUES (${cartId}, ${d.triggered_by_check_id || null}, ${d.replenished_by}, ${JSON.stringify(d.items)}::jsonb, 'pending')
      RETURNING *
    `);
    return res.status(201).json({ message: "Replenishment created", replenishment: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/crash-cart/replenishments/:id/complete", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const { verified_by } = req.body;
  if (!verified_by) return res.status(400).json({ error: "verified_by required" });
  try {
    const r = await db.execute(sql`
      UPDATE crash_cart_replenishments SET status = 'completed', verified_by = ${verified_by}, completed_at = NOW()
      WHERE id = ${id} AND status = 'pending' RETURNING *
    `);
    if (!r.rows.length) return res.status(400).json({ error: "Not pending" });
    return res.json({ message: "Replenishment completed and verified", replenishment: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Reports & Dashboard ─────

router.get("/pharmacy/crash-cart/near-expiry", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT cc.id AS check_id, cc.cart_master_id, ccm.cart_name, ccm.cart_code,
        items.value->>'drug_id' AS drug_id,
        items.value->>'expiry_date' AS expiry_date,
        items.value->>'found_qty' AS found_qty
      FROM crash_cart_checks cc
      JOIN crash_cart_masters ccm ON ccm.id = cc.cart_master_id
      CROSS JOIN LATERAL jsonb_array_elements(cc.check_items) AS items(value)
      WHERE cc.id IN (
        SELECT DISTINCT ON (cart_master_id) id FROM crash_cart_checks ORDER BY cart_master_id, submitted_at DESC
      )
      AND items.value->>'expiry_date' IS NOT NULL
      AND (items.value->>'expiry_date')::date <= CURRENT_DATE + INTERVAL '30 days'
      ORDER BY (items.value->>'expiry_date')::date
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/crash-cart/compliance-report", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const months = parseInt(req.query.months as string) || 1;
  try {
    const r = await db.execute(sql`
      SELECT ccm.id, ccm.cart_name, ccm.cart_code, ccm.check_frequency_hours,
        (SELECT COUNT(*) FROM crash_cart_checks WHERE cart_master_id = ccm.id
          AND submitted_at >= NOW() - ${months + ' months'}::interval)::int AS total_checks,
        ROUND(${months} * 30.0 * 24 / ccm.check_frequency_hours)::int AS expected_checks,
        (SELECT COUNT(*) FROM crash_cart_checks WHERE cart_master_id = ccm.id
          AND status = 'ok' AND submitted_at >= NOW() - ${months + ' months'}::interval)::int AS ok_checks
      FROM crash_cart_masters ccm
      WHERE ccm.is_active = true
      ORDER BY ccm.cart_name
    `);
    const rows = r.rows.map((row: any) => ({
      ...row,
      compliance_rate: row.expected_checks > 0
        ? Math.round((row.total_checks / row.expected_checks) * 100 * 10) / 10
        : 0,
    }));
    res.json(rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/crash-cart/seal-audit", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT cs.*, ccm.cart_name, ccm.cart_code
      FROM crash_cart_seals cs
      JOIN crash_cart_masters ccm ON ccm.id = cs.cart_master_id
      WHERE cs.status = 'broken'
      ORDER BY cs.broken_at DESC
      LIMIT 100
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/crash-cart/replenishment-report", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT items.value->>'drug_id' AS drug_id,
        COUNT(*)::int AS replenish_count
      FROM crash_cart_replenishments cr
      CROSS JOIN LATERAL jsonb_array_elements(cr.items) AS items(value)
      WHERE cr.created_at >= NOW() - INTERVAL '90 days'
      GROUP BY items.value->>'drug_id'
      ORDER BY replenish_count DESC
      LIMIT 20
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

export default router;
