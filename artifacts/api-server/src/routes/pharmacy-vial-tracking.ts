// SCOPE: org-wide — opened multi-dose vial / package tracking has no branch_id
// or patient FK (linked_patient_name is free-text). Access is gated by
// pharmacy RBAC.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/vial-tracking", requireAuth, requirePharmacyAccess("vial_tracking"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const DEFAULT_BUD_RULES: Record<string, number> = {
  injection: 28,
  drops: 28,
  solution: 28,
  cream: 28,
  syrup: 14,
  powder: 14,
};

function calculateBUD(openedAt: Date, budDays: number, manufacturerExpiry: string | null): { beyondUseDate: Date; budRuleDays: number } {
  const budDate = new Date(openedAt);
  budDate.setDate(budDate.getDate() + budDays);
  if (manufacturerExpiry) {
    const mfgExpiry = new Date(manufacturerExpiry);
    if (mfgExpiry < budDate) {
      return { beyondUseDate: mfgExpiry, budRuleDays: budDays };
    }
  }
  return { beyondUseDate: budDate, budRuleDays: budDays };
}

router.post("/pharmacy/vial-tracking/calculate-bud", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugId: z.number().int().positive(),
    openedAt: z.string().optional(),
    manufacturerExpiry: z.string().nullable().optional(),
    storageCondition: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const drug = await db.execute(sql`SELECT dosage_form, beyond_use_days, storage_condition FROM drug_master WHERE id = ${d.drugId}`);
    if (!drug.rows.length) return res.status(404).json({ error: "Drug not found" });
    const drugRow = drug.rows[0] as any;
    let budDays = drugRow.beyond_use_days || DEFAULT_BUD_RULES[drugRow.dosage_form] || 28;
    if (d.storageCondition === "refrigerated" && drugRow.dosage_form === "injection") {
      budDays = Math.min(budDays * 3, 90);
    }
    const openedAt = d.openedAt ? new Date(d.openedAt) : new Date();
    const result = calculateBUD(openedAt, budDays, d.manufacturerExpiry || null);
    return res.json({ budDays, beyondUseDate: result.beyondUseDate.toISOString(), budRuleSource: drugRow.beyond_use_days ? "custom" : "default" });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/vials", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = req.query.status as string || "active";
  const location = req.query.location as string || null;
  const search = req.query.search as string || null;
  try {
    let cond = sql`1=1`;
    if (status && status !== "all") cond = sql`${cond} AND v.status = ${status}`;
    if (location) cond = sql`${cond} AND v.storage_location = ${location}`;
    if (search) cond = sql`${cond} AND (v.drug_name ILIKE ${'%' + search + '%'} OR v.vial_number ILIKE ${'%' + search + '%'})`;
    const rows = await db.execute(sql`
      SELECT v.*,
        EXTRACT(EPOCH FROM (v.beyond_use_date - NOW())) / 86400 AS days_until_bud,
        (SELECT COUNT(*) FROM vial_usage_log ul WHERE ul.vial_id = v.id)::int AS withdrawal_count,
        (SELECT COALESCE(SUM(ul.withdrawn_qty_ml::numeric), 0) FROM vial_usage_log ul WHERE ul.vial_id = v.id) AS total_withdrawn
      FROM opened_multidose_vials v
      WHERE ${cond}
      ORDER BY v.beyond_use_date ASC
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/vials/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const vial = await db.execute(sql`
      SELECT v.*,
        EXTRACT(EPOCH FROM (v.beyond_use_date - NOW())) / 86400 AS days_until_bud
      FROM opened_multidose_vials v WHERE v.id = ${id}
    `);
    if (!vial.rows.length) return res.status(404).json({ error: "Vial not found" });
    const usageLog = await db.execute(sql`
      SELECT * FROM vial_usage_log WHERE vial_id = ${id} ORDER BY withdrawn_at DESC
    `);
    return res.json({ vial: vial.rows[0], usageLog: usageLog.rows });
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/vial-tracking/vials", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    drugId: z.number().int().positive(),
    drugName: z.string().min(1),
    genericName: z.string().optional(),
    strength: z.string().optional(),
    dosageForm: z.string().optional(),
    batchNumber: z.string().optional(),
    manufacturerExpiry: z.string().nullable().optional(),
    vialSizeMl: z.number().positive(),
    openedByName: z.string().min(1),
    storageLocation: z.string().optional(),
    storageCondition: z.string().optional(),
    linkedPatientName: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const drug = await db.execute(sql`SELECT beyond_use_days, dosage_form FROM drug_master WHERE id = ${d.drugId}`);
    const drugRow = drug.rows[0] as any;
    let budDays = drugRow?.beyond_use_days || DEFAULT_BUD_RULES[d.dosageForm || drugRow?.dosage_form || "injection"] || 28;
    if (d.storageCondition === "refrigerated" && (d.dosageForm || drugRow?.dosage_form) === "injection") {
      budDays = Math.min(budDays * 3, 90);
    }
    const openedAt = new Date();
    const { beyondUseDate } = calculateBUD(openedAt, budDays, d.manufacturerExpiry || null);
    const budSource = drugRow?.beyond_use_days ? "custom" : "default";

    const result = await db.execute(sql`
      INSERT INTO opened_multidose_vials (
        vial_number, drug_id, drug_name, generic_name, strength, dosage_form,
        batch_number, manufacturer_expiry, vial_size_ml, remaining_volume_ml,
        opened_at, opened_by_name, beyond_use_date, bud_rule_days, bud_rule_source,
        storage_location, storage_condition, linked_patient_name, status
      ) VALUES (
        'MDV-' || LPAD(nextval('mdv_seq')::text, 6, '0'),
        ${d.drugId}, ${d.drugName}, ${d.genericName || null}, ${d.strength || null}, ${d.dosageForm || null},
        ${d.batchNumber || null}, ${d.manufacturerExpiry || null}, ${String(d.vialSizeMl)}, ${String(d.vialSizeMl)},
        ${openedAt.toISOString()}, ${d.openedByName}, ${beyondUseDate.toISOString()}, ${budDays}, ${budSource},
        ${d.storageLocation || null}, ${d.storageCondition || 'room_temp'}, ${d.linkedPatientName || null}, 'active'
      ) RETURNING *
    `);
    return res.status(201).json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/vial-tracking/vials/:id/withdraw", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const vialId = paramId(req.params.id);
  if (!vialId) return res.status(400).json({ error: "Invalid ID" });
  const body = z.object({
    withdrawnQtyMl: z.number().positive(),
    purpose: z.string().optional(),
    patientName: z.string().optional(),
    withdrawnByName: z.string().min(1),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const result = await db.transaction(async (tx) => {
      const vial = await tx.execute(sql`SELECT * FROM opened_multidose_vials WHERE id = ${vialId} AND status = 'active' FOR UPDATE`);
      if (!vial.rows.length) throw new Error("Vial not found or not active");
      const v = vial.rows[0] as any;

      if (new Date(v.beyond_use_date) < new Date()) {
        throw new Error("Cannot withdraw from vial past its beyond-use date. Please discard this vial.");
      }

      const remaining = parseFloat(v.remaining_volume_ml) - d.withdrawnQtyMl;
      if (remaining < 0) throw new Error("Insufficient volume remaining");

      const logResult = await tx.execute(sql`
        INSERT INTO vial_usage_log (vial_id, withdrawn_qty_ml, purpose, patient_name, withdrawn_by_name, remaining_after_ml, notes)
        VALUES (${vialId}, ${String(d.withdrawnQtyMl)}, ${d.purpose || null}, ${d.patientName || null}, ${d.withdrawnByName}, ${String(remaining)}, ${d.notes || null})
        RETURNING *
      `);

      await tx.execute(sql`UPDATE opened_multidose_vials SET remaining_volume_ml = ${String(remaining)}, updated_at = NOW() WHERE id = ${vialId}`);

      return { usageLog: logResult.rows[0], remainingVolume: remaining };
    });
    return res.json(result);
  } catch (err: any) {
    if (err.message && !err.message.includes("Database")) {
      return res.status(400).json({ error: err.message });
    } else {
      return dbError(res, err);
    }
  }
});

router.post("/pharmacy/vial-tracking/vials/:id/discard", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const vialId = paramId(req.params.id);
  if (!vialId) return res.status(400).json({ error: "Invalid ID" });
  const body = z.object({
    discardedByName: z.string().min(1),
    discardReason: z.enum(["beyond_use_reached", "contamination_suspected", "patient_discharged", "vial_exhausted", "other"]),
    discardNotes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const result = await db.execute(sql`
      UPDATE opened_multidose_vials SET
        status = 'discarded', discarded_at = NOW(), discarded_by_name = ${d.discardedByName},
        discard_reason = ${d.discardReason}, discard_notes = ${d.discardNotes || null}, updated_at = NOW()
      WHERE id = ${vialId} AND status = 'active' RETURNING *
    `);
    if (!result.rows.length) return res.status(400).json({ error: "Vial not found or already discarded" });
    return res.json({ message: "Vial discarded", vial: result.rows[0] });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/usage-log", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const vialId = req.query.vialId ? validId(req.query.vialId as string) : null;
  try {
    let cond = sql`1=1`;
    if (vialId) cond = sql`${cond} AND ul.vial_id = ${vialId}`;
    const rows = await db.execute(sql`
      SELECT ul.*, v.vial_number, v.drug_name
      FROM vial_usage_log ul
      JOIN opened_multidose_vials v ON v.id = ul.vial_id
      WHERE ${cond}
      ORDER BY ul.withdrawn_at DESC
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/packages", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const status = req.query.status as string || "active";
  try {
    let cond = sql`1=1`;
    if (status && status !== "all") cond = sql`${cond} AND p.status = ${status}`;
    const rows = await db.execute(sql`
      SELECT p.*,
        CASE WHEN p.beyond_use_date IS NOT NULL
          THEN EXTRACT(EPOCH FROM (p.beyond_use_date - NOW())) / 86400
          ELSE NULL END AS days_until_bud
      FROM opened_package_log p
      WHERE ${cond}
      ORDER BY p.beyond_use_date ASC NULLS LAST
      LIMIT 200
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/vial-tracking/packages", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const body = z.object({
    itemName: z.string().min(1),
    itemType: z.enum(["iv_tubing", "blood_set", "saline_bag", "sterile_drape", "catheter", "other"]),
    batchNumber: z.string().optional(),
    manufacturerExpiry: z.string().nullable().optional(),
    openedByName: z.string().min(1),
    budHours: z.number().int().positive().optional(),
    storageLocation: z.string().optional(),
    linkedPatientName: z.string().optional(),
    notes: z.string().optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const budHours = d.budHours || 24;
    const openedAt = new Date();
    const budDate = new Date(openedAt.getTime() + budHours * 3600000);
    if (d.manufacturerExpiry) {
      const mfgExp = new Date(d.manufacturerExpiry);
      if (mfgExp < budDate) budDate.setTime(mfgExp.getTime());
    }

    const result = await db.execute(sql`
      INSERT INTO opened_package_log (
        package_number, item_name, item_type, batch_number, manufacturer_expiry,
        opened_at, opened_by_name, beyond_use_date, bud_hours,
        storage_location, linked_patient_name, status, notes
      ) VALUES (
        'PKG-' || LPAD(nextval('pkg_seq')::text, 6, '0'),
        ${d.itemName}, ${d.itemType}, ${d.batchNumber || null}, ${d.manufacturerExpiry || null},
        ${openedAt.toISOString()}, ${d.openedByName}, ${budDate.toISOString()}, ${budHours},
        ${d.storageLocation || null}, ${d.linkedPatientName || null}, 'active', ${d.notes || null}
      ) RETURNING *
    `);
    return res.status(201).json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/vial-tracking/packages/:id/discard", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const body = z.object({
    discardedByName: z.string().min(1),
    discardReason: z.enum(["beyond_use_reached", "contamination_suspected", "patient_discharged", "used_up", "other"]),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.message });
  try {
    const d = body.data;
    const result = await db.execute(sql`
      UPDATE opened_package_log SET
        status = 'discarded', discarded_at = NOW(), discarded_by_name = ${d.discardedByName},
        discard_reason = ${d.discardReason}, updated_at = NOW()
      WHERE id = ${id} AND status = 'active' RETURNING *
    `);
    if (!result.rows.length) return res.status(400).json({ error: "Package not found or already discarded" });
    return res.json({ message: "Package discarded", package: result.rows[0] });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM opened_multidose_vials WHERE status = 'active')::int AS active_vials,
        (SELECT COUNT(*) FROM opened_multidose_vials WHERE status = 'active' AND beyond_use_date <= NOW() + interval '24 hours')::int AS expiring_24h,
        (SELECT COUNT(*) FROM opened_multidose_vials WHERE status = 'active' AND beyond_use_date <= NOW())::int AS overdue_bud,
        (SELECT COUNT(*) FROM opened_multidose_vials WHERE status = 'discarded')::int AS total_discarded,
        (SELECT COUNT(*) FROM opened_package_log WHERE status = 'active')::int AS active_packages,
        (SELECT COUNT(*) FROM opened_package_log WHERE status = 'active' AND beyond_use_date <= NOW() + interval '24 hours')::int AS packages_expiring_24h
    `);
    res.json(stats.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/reports/wastage", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT v.id, v.vial_number, v.drug_name, v.strength, v.vial_size_ml, v.remaining_volume_ml,
        v.discard_reason, v.discarded_at, v.opened_at,
        ROUND((v.remaining_volume_ml::numeric / NULLIF(v.vial_size_ml::numeric, 0)) * 100, 1) AS waste_pct,
        (SELECT COUNT(*) FROM vial_usage_log ul WHERE ul.vial_id = v.id)::int AS withdrawal_count
      FROM opened_multidose_vials v
      WHERE v.status = 'discarded' AND v.remaining_volume_ml::numeric > 0
      ORDER BY v.discarded_at DESC
      LIMIT 100
    `);
    const summary = {
      totalWasted: rows.rows.length,
      avgWastePct: rows.rows.length > 0 ? Math.round(rows.rows.reduce((s: number, r: any) => s + parseFloat(r.waste_pct || 0), 0) / rows.rows.length * 10) / 10 : 0,
    };
    res.json({ items: rows.rows, summary });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/reports/compliance", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT
        COUNT(*)::int AS total_discarded,
        COUNT(*) FILTER (WHERE discarded_at <= beyond_use_date)::int AS discarded_before_bud,
        COUNT(*) FILTER (WHERE discarded_at > beyond_use_date)::int AS discarded_after_bud,
        ROUND(
          COUNT(*) FILTER (WHERE discarded_at <= beyond_use_date)::numeric / NULLIF(COUNT(*)::numeric, 0) * 100, 1
        ) AS compliance_pct
      FROM opened_multidose_vials
      WHERE status = 'discarded' AND discarded_at IS NOT NULL AND beyond_use_date IS NOT NULL
    `);
    res.json(rows.rows[0]);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/vial-tracking/reports/utilization", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const rows = await db.execute(sql`
      SELECT v.drug_name, v.strength,
        COUNT(DISTINCT v.id)::int AS total_vials,
        ROUND(AVG((SELECT COUNT(*) FROM vial_usage_log ul WHERE ul.vial_id = v.id))::numeric, 1) AS avg_withdrawals,
        ROUND(AVG(
          CASE WHEN v.vial_size_ml::numeric > 0
          THEN ((v.vial_size_ml::numeric - v.remaining_volume_ml::numeric) / v.vial_size_ml::numeric) * 100
          ELSE 0 END
        )::numeric, 1) AS avg_utilization_pct
      FROM opened_multidose_vials v
      WHERE v.status = 'discarded'
      GROUP BY v.drug_name, v.strength
      ORDER BY total_vials DESC
      LIMIT 50
    `);
    res.json(rows.rows);
  } catch (err) { dbError(res, err); }
});

export default router;
