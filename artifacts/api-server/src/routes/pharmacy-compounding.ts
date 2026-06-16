import { paramId } from "../lib/query";
// SCOPE: org-wide — compounding worksheets/recipes are pharmacy-master data
// without a branch_id column. Access is gated by pharmacy RBAC.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const router = Router();
router.use("/pharmacy/compounding", requireAuth, requirePharmacyAccess("compounding"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const ORDER_TYPES = ['IV_admixture','TPN','chemotherapy','topical','oral_liquid','custom'] as const;
const PRIORITIES = ['routine','urgent','stat'] as const;
const STORAGE_CONDITIONS = ['room_temp','refrigerated','protect_from_light'] as const;
const CHECK_TYPES = ['visual','pH','osmolality','sterility','particulate'] as const;

const orderCreateSchema = z.object({
  order_type: z.enum(ORDER_TYPES),
  patient_id: z.number().int().positive().optional(),
  admission_id: z.number().int().positive().optional(),
  prescribed_by: z.number().int().positive().optional(),
  required_by_datetime: z.string().optional(),
  formulation_name: z.string().min(1),
  base_solution: z.string().optional(),
  volume_ml: z.number().positive().optional(),
  rate_ml_per_hr: z.number().positive().optional(),
  storage_condition: z.enum(STORAGE_CONDITIONS).optional(),
  special_instructions: z.string().optional(),
  priority: z.enum(PRIORITIES).optional(),
  nutritionist_flag: z.boolean().optional(),
  ingredients: z.array(z.object({
    ingredient_name: z.string().min(1),
    ingredient_id: z.number().int().positive().optional(),
    quantity: z.number().positive(),
    unit: z.string().min(1),
    sequence_order: z.number().int().positive().optional(),
    mixing_instructions: z.string().optional(),
  })).optional(),
  template_id: z.number().int().positive().optional(),
});

const BUD_HOURS: Record<string, Record<string, number>> = {
  ISO_5: { room_temp: 48, refrigerated: 336, protect_from_light: 24 },
  ISO_6: { room_temp: 30, refrigerated: 200, protect_from_light: 24 },
  ISO_7: { room_temp: 24, refrigerated: 72, protect_from_light: 24 },
  ISO_8: { room_temp: 12, refrigerated: 24, protect_from_light: 12 },
};

function calcBeyondUseDate(isoClass: string, storage: string, fromDate: Date = new Date()): { date: string; time: string } {
  const hours = BUD_HOURS[isoClass]?.[storage] || 48;
  const bud = new Date(fromDate.getTime() + hours * 3600000);
  return {
    date: bud.toISOString().split('T')[0],
    time: bud.toTimeString().split(' ')[0].substring(0, 5),
  };
}

// ───── Templates ─────

router.get("/pharmacy/compounding/templates", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const typeFilter = req.query.type as string;
    let q = sql`SELECT * FROM compounding_templates WHERE is_active = true`;
    if (typeFilter && ORDER_TYPES.includes(typeFilter as any)) {
      q = sql`SELECT * FROM compounding_templates WHERE is_active = true AND order_type = ${typeFilter}`;
    }
    const r = await db.execute(sql`${q} ORDER BY template_name`);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/compounding/templates/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`SELECT * FROM compounding_templates WHERE id = ${id}`);
    if (!r.rows.length) return res.status(404).json({ error: "Template not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

// ───── Clean Rooms ─────

router.get("/pharmacy/compounding/clean-rooms", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`SELECT * FROM clean_rooms ORDER BY room_name`);
    const rooms = r.rows.map((rm: any) => {
      let cert_status = 'valid';
      if (rm.certification_valid_upto) {
        const diff = (new Date(rm.certification_valid_upto).getTime() - Date.now()) / 86400000;
        if (diff < 0) cert_status = 'expired';
        else if (diff < 30) cert_status = 'expiring_soon';
      }
      return { ...rm, cert_status };
    });
    res.json(rooms);
  } catch (e) { dbError(res, e); }
});

router.patch("/pharmacy/compounding/clean-rooms/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const allowed = ['temperature_celsius', 'humidity_percent', 'last_cleaned_at', 'status'];
  const parts: any[] = [];
  for (const k of allowed) {
    if (req.body[k] !== undefined) parts.push(sql`${sql.raw(k)} = ${req.body[k]}`);
  }
  if (!parts.length) return res.status(400).json({ error: "No fields" });
  parts.push(sql`updated_at = NOW()`);
  try {
    const setCl = sql.join(parts, sql`, `);
    const r = await db.execute(sql`UPDATE clean_rooms SET ${setCl} WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

// ───── Compounding Orders ─────

router.get("/pharmacy/compounding/orders", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const statusFilter = req.query.status as string;
    const typeFilter = req.query.type as string;
    const priorityFilter = req.query.priority as string;
    const conditions: any[] = [];
    if (statusFilter) conditions.push(sql`co.status = ${statusFilter}`);
    if (typeFilter) conditions.push(sql`co.order_type = ${typeFilter}`);
    if (priorityFilter) conditions.push(sql`co.priority = ${priorityFilter}`);

    let whereClause = sql`TRUE`;
    if (conditions.length) whereClause = sql.join(conditions, sql` AND `);

    const r = await db.execute(sql`
      SELECT co.*,
        (SELECT COUNT(*) FROM compounding_formulations WHERE compounding_order_id = co.id)::int AS ingredient_count,
        (SELECT COUNT(*) FROM compounding_records WHERE compounding_order_id = co.id)::int AS record_count
      FROM compounding_orders co
      WHERE ${whereClause}
      ORDER BY
        CASE co.priority WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END,
        co.created_at DESC
      LIMIT 100
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/compounding/orders/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`SELECT * FROM compounding_orders WHERE id = ${id}`);
    if (!r.rows.length) return res.status(404).json({ error: "Order not found" });
    return res.json(r.rows[0]);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/orders", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const p = orderCreateSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: p.error.errors[0].message });
  const d = p.data;

  if (d.order_type === 'chemotherapy' && !d.special_instructions) {
    return res.status(400).json({ error: "Chemotherapy orders require special instructions" });
  }

  try {
    const numR = await db.execute(sql`SELECT COALESCE(MAX(id),0)+1 AS next FROM compounding_orders`);
    const prefix = d.order_type === 'TPN' ? 'TPN' : d.order_type === 'chemotherapy' ? 'CHEMO' : d.order_type === 'IV_admixture' ? 'IVA' : 'COMP';
    const orderNum = `${prefix}-${new Date().getFullYear()}-${String(numR.rows[0].next).padStart(5,'0')}`;

    let budDate = null, budTime = null;
    if (d.template_id) {
      const tmpl = await db.execute(sql`SELECT * FROM compounding_templates WHERE id = ${d.template_id}`);
      if (tmpl.rows.length) {
        const t = tmpl.rows[0] as any;
        const bud = new Date(Date.now() + (t.beyond_use_hours || 48) * 3600000);
        budDate = bud.toISOString().split('T')[0];
        budTime = bud.toTimeString().split(' ')[0].substring(0, 5);
      }
    }

    const r = await db.execute(sql`
      INSERT INTO compounding_orders (order_number, order_type, patient_id, admission_id,
        prescribed_by, required_by_datetime, formulation_name, base_solution,
        volume_ml, rate_ml_per_hr, beyond_use_date, beyond_use_time,
        storage_condition, special_instructions, priority, nutritionist_flag)
      VALUES (${orderNum}, ${d.order_type}, ${d.patient_id || null}, ${d.admission_id || null},
        ${d.prescribed_by || null}, ${d.required_by_datetime || null},
        ${d.formulation_name}, ${d.base_solution || null},
        ${d.volume_ml || null}, ${d.rate_ml_per_hr || null},
        ${budDate}, ${budTime},
        ${d.storage_condition || 'room_temp'}, ${d.special_instructions || null},
        ${d.priority || 'routine'}, ${d.nutritionist_flag || false})
      RETURNING *
    `);

    const orderId = (r.rows[0] as any).id;

    let ingredients = d.ingredients || [];
    if (!ingredients.length && d.template_id) {
      const tmpl = await db.execute(sql`SELECT ingredients FROM compounding_templates WHERE id = ${d.template_id}`);
      if (tmpl.rows.length) {
        const tmplIngr = (tmpl.rows[0] as any).ingredients;
        const parsed = typeof tmplIngr === 'string' ? JSON.parse(tmplIngr) : tmplIngr;
        ingredients = parsed.map((ing: any, i: number) => ({
          ingredient_name: ing.name,
          quantity: ing.qty,
          unit: ing.unit,
          sequence_order: i + 1,
        }));
      }
    }

    for (let i = 0; i < ingredients.length; i++) {
      const ing = ingredients[i];
      await db.execute(sql`
        INSERT INTO compounding_formulations (compounding_order_id, ingredient_id, ingredient_name, quantity, unit, sequence_order, mixing_instructions)
        VALUES (${orderId}, ${ing.ingredient_id || null}, ${ing.ingredient_name}, ${ing.quantity}, ${ing.unit}, ${ing.sequence_order || i + 1}, ${ing.mixing_instructions || null})
      `);
    }

    return res.status(201).json({ message: "Compounding order created", order: r.rows[0], order_number: orderNum });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/compounding/orders/:id/status", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const { status } = req.body;
  const validStatuses = ['ordered','in_preparation','quality_check','ready','dispensed','discarded'];
  if (!validStatuses.includes(status)) return res.status(400).json({ error: "Invalid status" });

  if (status === 'dispensed') {
    const checks = await db.execute(sql`
      SELECT cqc.result FROM compounding_quality_checks cqc
      JOIN compounding_records cr ON cr.id = cqc.compounding_record_id
      WHERE cr.compounding_order_id = ${id}
    `);
    const hasFail = checks.rows.some((c: any) => c.result === 'fail');
    if (hasFail) return res.status(400).json({ error: "Cannot dispense - quality check failed" });
  }

  try {
    const r = await db.execute(sql`UPDATE compounding_orders SET status = ${status}, updated_at = NOW() WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json({ message: `Status updated to ${status}`, order: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Formulations (ingredients) ─────

router.get("/pharmacy/compounding/orders/:id/formulations", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT * FROM compounding_formulations WHERE compounding_order_id = ${id} ORDER BY sequence_order
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/orders/:id/formulations/verify", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const orderId = paramId(req.params.id);
  if (!orderId) return res.status(400).json({ error: "Invalid ID" });
  const { ingredient_ids, verified_by } = req.body;
  if (!verified_by) return res.status(400).json({ error: "verified_by required" });
  try {
    if (ingredient_ids && Array.isArray(ingredient_ids)) {
      for (const ingId of ingredient_ids) {
        await db.execute(sql`
          UPDATE compounding_formulations SET verified = true, verified_at = NOW()
          WHERE id = ${ingId} AND compounding_order_id = ${orderId}
        `);
      }
    } else {
      await db.execute(sql`
        UPDATE compounding_formulations SET verified = true, verified_at = NOW()
        WHERE compounding_order_id = ${orderId}
      `);
    }
    return res.json({ message: "Ingredients verified" });
  } catch (e) { return dbError(res, e); }
});

// ───── Preparation Records ─────

router.get("/pharmacy/compounding/orders/:id/records", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT cr.*, clr.room_name, clr.iso_classification
      FROM compounding_records cr
      LEFT JOIN clean_rooms clr ON clr.id = cr.clean_room_id
      WHERE cr.compounding_order_id = ${id}
      ORDER BY cr.created_at DESC
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/orders/:id/records", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const orderId = paramId(req.params.id);
  if (!orderId) return res.status(400).json({ error: "Invalid ID" });
  const { prepared_by, clean_room_id, temperature_at_prep, humidity_at_prep } = req.body;
  if (!prepared_by) return res.status(400).json({ error: "prepared_by required" });

  try {
    const order = await db.execute(sql`SELECT * FROM compounding_orders WHERE id = ${orderId}`);
    if (!order.rows.length) return res.status(404).json({ error: "Order not found" });
    const ord = order.rows[0] as any;

    if (ord.order_type === 'chemotherapy') {
      if (!ord.oncologist_signoff) {
        return res.status(400).json({ error: "Chemotherapy orders require oncologist sign-off before preparation" });
      }
    }

    if (clean_room_id) {
      const room = await db.execute(sql`SELECT * FROM clean_rooms WHERE id = ${clean_room_id}`);
      if (room.rows.length) {
        const rm = room.rows[0] as any;
        if (rm.status !== 'operational') {
          return res.status(400).json({ error: `Clean room "${rm.room_name}" is ${rm.status}` });
        }
        if (rm.certification_valid_upto && new Date(rm.certification_valid_upto) < new Date()) {
          return res.status(400).json({ error: `Clean room "${rm.room_name}" certification has expired` });
        }
      }
    }

    const numR = await db.execute(sql`SELECT COALESCE(MAX(id),0)+1 AS next FROM compounding_records`);
    const batchNum = `BATCH-${new Date().getFullYear()}${String(new Date().getMonth()+1).padStart(2,'0')}-${String(numR.rows[0].next).padStart(5,'0')}`;

    let budDate = null, budTime = null;
    if (clean_room_id) {
      const room = await db.execute(sql`SELECT iso_classification FROM clean_rooms WHERE id = ${clean_room_id}`);
      if (room.rows.length) {
        const bud = calcBeyondUseDate((room.rows[0] as any).iso_classification, ord.storage_condition || 'room_temp');
        budDate = bud.date;
        budTime = bud.time;
      }
    }

    if (budDate) {
      await db.execute(sql`UPDATE compounding_orders SET beyond_use_date = ${budDate}, beyond_use_time = ${budTime}, status = 'in_preparation', updated_at = NOW() WHERE id = ${orderId}`);
    } else {
      await db.execute(sql`UPDATE compounding_orders SET status = 'in_preparation', updated_at = NOW() WHERE id = ${orderId}`);
    }

    const r = await db.execute(sql`
      INSERT INTO compounding_records (compounding_order_id, prepared_by, preparation_start, clean_room_id, temperature_at_prep, humidity_at_prep, batch_number)
      VALUES (${orderId}, ${prepared_by}, NOW(), ${clean_room_id || null}, ${temperature_at_prep || null}, ${humidity_at_prep || null}, ${batchNum})
      RETURNING *
    `);

    return res.status(201).json({ message: "Preparation started", record: r.rows[0], batch_number: batchNum });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/compounding/records/:id/complete", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const { final_check_by, ingredients_verified_by, waste_qty } = req.body;
  if (!final_check_by) return res.status(400).json({ error: "final_check_by required" });
  try {
    const r = await db.execute(sql`
      UPDATE compounding_records SET preparation_end = NOW(),
        final_check_by = ${final_check_by}, final_check_at = NOW(),
        ingredients_verified_by = ${ingredients_verified_by || null},
        waste_qty = ${waste_qty ? JSON.stringify(waste_qty) : null}::jsonb
      WHERE id = ${id} RETURNING *
    `);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });

    const rec = r.rows[0] as any;
    await db.execute(sql`UPDATE compounding_orders SET status = 'quality_check', updated_at = NOW() WHERE id = ${rec.compounding_order_id}`);

    return res.json({ message: "Preparation completed, moved to quality check", record: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/compounding/records/:id/label", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const rec = await db.execute(sql`
      SELECT cr.*, co.formulation_name, co.order_number, co.order_type, co.volume_ml, co.rate_ml_per_hr,
        co.beyond_use_date, co.beyond_use_time, co.storage_condition, co.patient_id,
        co.special_instructions, co.base_solution
      FROM compounding_records cr
      JOIN compounding_orders co ON co.id = cr.compounding_order_id
      WHERE cr.id = ${id}
    `);
    if (!rec.rows.length) return res.status(404).json({ error: "Not found" });
    const r = rec.rows[0] as any;

    let patientInfo: any = null;
    if (r.patient_id) {
      try {
        const pt = await db.execute(sql`SELECT id, first_name, last_name, mrn FROM patients WHERE id = ${r.patient_id}`);
        if (pt.rows.length) {
          patientInfo = pt.rows[0];
          try {
            const adm = await db.execute(sql`
              SELECT ward, bed_number FROM ipd_admissions WHERE patient_id = ${r.patient_id} AND status = 'admitted' ORDER BY admitted_at DESC LIMIT 1
            `);
            if (adm.rows.length) {
              patientInfo.ward = (adm.rows[0] as any).ward;
              patientInfo.bed_number = (adm.rows[0] as any).bed_number;
            }
          } catch { /* admissions table may not exist yet */ }
        }
      } catch { /* patients table may not exist */ }
    }

    const ingredients = await db.execute(sql`
      SELECT ingredient_name, quantity, unit FROM compounding_formulations
      WHERE compounding_order_id = ${r.compounding_order_id} ORDER BY sequence_order
    `);

    const storageLabels: Record<string, string> = {
      room_temp: "Store at Room Temperature (20-25C)",
      refrigerated: "Refrigerate (2-8C)",
      protect_from_light: "Protect from Light",
    };

    let infusion_duration_hr = null;
    if (r.volume_ml && r.rate_ml_per_hr && r.rate_ml_per_hr > 0) {
      infusion_duration_hr = Math.round((r.volume_ml / r.rate_ml_per_hr) * 10) / 10;
    }

    const warnings: string[] = [];
    if (['IV_admixture', 'TPN'].includes(r.order_type)) warnings.push("FOR IV USE ONLY");
    if (r.order_type === 'chemotherapy') {
      warnings.push("CYTOTOXIC - HANDLE WITH CARE");
      warnings.push("USE APPROPRIATE PPE");
      warnings.push("DISPOSE AS CYTOTOXIC WASTE");
    }
    if (r.storage_condition === 'protect_from_light') warnings.push("PROTECT FROM LIGHT");

    const labelData = {
      order_number: r.order_number,
      order_type: r.order_type,
      formulation_name: r.formulation_name,
      base_solution: r.base_solution,
      batch_number: r.batch_number,
      volume_ml: r.volume_ml,
      rate_ml_per_hr: r.rate_ml_per_hr,
      infusion_duration_hr,
      beyond_use_date: r.beyond_use_date,
      beyond_use_time: r.beyond_use_time,
      storage_condition: r.storage_condition,
      storage_label: storageLabels[r.storage_condition] || r.storage_condition,
      prepared_by: r.prepared_by,
      prepared_at: r.preparation_start,
      checked_by: r.final_check_by,
      patient: patientInfo ? {
        name: `${patientInfo.first_name || ''} ${patientInfo.last_name || ''}`.trim(),
        mrn: patientInfo.mrn,
        ward: patientInfo.ward || null,
        bed: patientInfo.bed_number || null,
      } : null,
      ingredients: ingredients.rows.map((i: any) => ({
        name: i.ingredient_name,
        qty: i.quantity,
        unit: i.unit,
      })),
      warnings,
      special_instructions: r.special_instructions,
    };

    await db.execute(sql`
      UPDATE compounding_records SET label_printed = true, label_data = ${JSON.stringify(labelData)}::jsonb WHERE id = ${id}
    `);
    return res.json({ message: "Label generated", label: labelData });
  } catch (e) { return dbError(res, e); }
});

// ───── Quality Checks ─────

router.get("/pharmacy/compounding/records/:id/quality-checks", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT * FROM compounding_quality_checks WHERE compounding_record_id = ${id} ORDER BY created_at
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/records/:id/quality-checks", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const recordId = paramId(req.params.id);
  if (!recordId) return res.status(400).json({ error: "Invalid ID" });
  const { check_type, result, checked_by, remarks } = req.body;
  if (!CHECK_TYPES.includes(check_type)) return res.status(400).json({ error: "Invalid check_type" });
  if (!['pass','fail','pending'].includes(result)) return res.status(400).json({ error: "Invalid result" });
  if (!checked_by) return res.status(400).json({ error: "checked_by required" });

  try {
    const rec = await db.execute(sql`
      SELECT cr.*, co.order_type FROM compounding_records cr
      JOIN compounding_orders co ON co.id = cr.compounding_order_id
      WHERE cr.id = ${recordId}
    `);
    if (!rec.rows.length) return res.status(404).json({ error: "Record not found" });
    const record = rec.rows[0] as any;

    if (record.order_type === 'chemotherapy' && checked_by === record.prepared_by) {
      return res.status(400).json({ error: "Chemotherapy: independent double-check requires different person from preparer" });
    }

    const r = await db.execute(sql`
      INSERT INTO compounding_quality_checks (compounding_record_id, check_type, result, checked_by, checked_at, remarks)
      VALUES (${recordId}, ${check_type}, ${result}, ${checked_by}, NOW(), ${remarks || null})
      RETURNING *
    `);

    if (result === 'fail') {
      await db.execute(sql`UPDATE compounding_orders SET status = 'in_preparation', updated_at = NOW() WHERE id = ${record.compounding_order_id}`);
    }

    return res.status(201).json({ message: `Quality check recorded: ${result}`, check: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Chemotherapy dual sign-off ─────

router.post("/pharmacy/compounding/orders/:id/signoff", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const { role, signer } = req.body;
  if (!signer) return res.status(400).json({ error: "signer required" });
  if (!['oncologist','pharmacist'].includes(role)) return res.status(400).json({ error: "role must be oncologist or pharmacist" });
  try {
    const col = role === 'oncologist' ? sql.raw('oncologist_signoff') : sql.raw('pharmacist_signoff');
    const r = await db.execute(sql`UPDATE compounding_orders SET ${col} = ${signer}, updated_at = NOW() WHERE id = ${id} RETURNING *`);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json({ message: `${role} sign-off recorded`, order: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Dashboard stats ─────

router.get("/pharmacy/compounding/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const stats = await db.execute(sql`
      SELECT
        COUNT(*)::int AS total_orders,
        COUNT(*) FILTER (WHERE status = 'ordered')::int AS ordered,
        COUNT(*) FILTER (WHERE status = 'in_preparation')::int AS in_preparation,
        COUNT(*) FILTER (WHERE status = 'quality_check')::int AS quality_check,
        COUNT(*) FILTER (WHERE status = 'ready')::int AS ready,
        COUNT(*) FILTER (WHERE status = 'dispensed')::int AS dispensed,
        COUNT(*) FILTER (WHERE priority = 'stat' AND status NOT IN ('dispensed','discarded'))::int AS stat_pending,
        COUNT(*) FILTER (WHERE priority = 'urgent' AND status NOT IN ('dispensed','discarded'))::int AS urgent_pending,
        COUNT(*) FILTER (WHERE order_type = 'chemotherapy')::int AS chemo_total,
        COUNT(*) FILTER (WHERE order_type = 'TPN')::int AS tpn_total
      FROM compounding_orders
    `);
    const rooms = await db.execute(sql`
      SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'operational')::int AS operational,
        COUNT(*) FILTER (WHERE status = 'under_maintenance')::int AS maintenance,
        COUNT(*) FILTER (WHERE certification_valid_upto < CURRENT_DATE)::int AS cert_expired
      FROM clean_rooms
    `);
    res.json({
      orders: stats.rows[0],
      clean_rooms: rooms.rows[0],
    });
  } catch (e) { dbError(res, e); }
});

router.get("/pharmacy/compounding/activity-log", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT co.order_number, co.formulation_name, co.order_type, co.priority, co.status,
        cr.batch_number, cr.prepared_by, cr.preparation_start, cr.preparation_end,
        cr.final_check_by, clr.room_name
      FROM compounding_records cr
      JOIN compounding_orders co ON co.id = cr.compounding_order_id
      LEFT JOIN clean_rooms clr ON clr.id = cr.clean_room_id
      ORDER BY cr.created_at DESC
      LIMIT 50
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

// ───── Clean Room Environment Logs ─────

router.get("/pharmacy/compounding/clean-rooms/:id/env-logs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT * FROM clean_room_env_logs WHERE clean_room_id = ${id} ORDER BY logged_at DESC LIMIT 100
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/clean-rooms/:id/env-logs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const roomId = paramId(req.params.id);
  if (!roomId) return res.status(400).json({ error: "Invalid ID" });
  const { logged_by, temperature_celsius, humidity_percent, pressure_differential, particle_count, remarks } = req.body;
  if (!logged_by || temperature_celsius === undefined || humidity_percent === undefined) {
    return res.status(400).json({ error: "logged_by, temperature_celsius, humidity_percent required" });
  }

  const tempOk = temperature_celsius >= 18 && temperature_celsius <= 25;
  const humidOk = humidity_percent >= 30 && humidity_percent <= 60;
  const within_spec = tempOk && humidOk;

  try {
    await db.execute(sql`
      UPDATE clean_rooms SET temperature_celsius = ${temperature_celsius}, humidity_percent = ${humidity_percent}, updated_at = NOW()
      WHERE id = ${roomId}
    `);

    const r = await db.execute(sql`
      INSERT INTO clean_room_env_logs (clean_room_id, logged_by, temperature_celsius, humidity_percent, pressure_differential, particle_count, within_spec, remarks)
      VALUES (${roomId}, ${logged_by}, ${temperature_celsius}, ${humidity_percent}, ${pressure_differential || null}, ${particle_count || null}, ${within_spec}, ${remarks || null})
      RETURNING *
    `);
    return res.status(201).json({
      message: within_spec ? "Environment log recorded - within spec" : "WARNING: Environment out of specification",
      log: r.rows[0],
      within_spec,
    });
  } catch (e) { return dbError(res, e); }
});

// ───── Clean Room Cleaning Logs ─────

router.get("/pharmacy/compounding/clean-rooms/:id/cleaning-logs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`
      SELECT * FROM clean_room_cleaning_logs WHERE clean_room_id = ${id} ORDER BY cleaned_at DESC LIMIT 50
    `);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/clean-rooms/:id/cleaning-logs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const roomId = paramId(req.params.id);
  if (!roomId) return res.status(400).json({ error: "Invalid ID" });
  const { cleaned_by, cleaning_method, cleaning_agents, areas_cleaned, verified_by } = req.body;
  if (!cleaned_by || !cleaning_method) return res.status(400).json({ error: "cleaned_by and cleaning_method required" });
  try {
    await db.execute(sql`UPDATE clean_rooms SET last_cleaned_at = NOW(), updated_at = NOW() WHERE id = ${roomId}`);
    const r = await db.execute(sql`
      INSERT INTO clean_room_cleaning_logs (clean_room_id, cleaned_by, cleaning_method, cleaning_agents, areas_cleaned, verified_by, verified_at)
      VALUES (${roomId}, ${cleaned_by}, ${cleaning_method}, ${cleaning_agents || null}, ${areas_cleaned || null}, ${verified_by || null}, ${verified_by ? sql`NOW()` : null})
      RETURNING *
    `);
    return res.status(201).json({ message: "Cleaning log recorded", log: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Clean Room Certification Renewal ─────

router.patch("/pharmacy/compounding/clean-rooms/:id/certify", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const { certification_date, valid_upto } = req.body;
  if (!certification_date || !valid_upto) return res.status(400).json({ error: "certification_date and valid_upto required" });
  try {
    const r = await db.execute(sql`
      UPDATE clean_rooms SET last_certification_date = ${certification_date}, certification_valid_upto = ${valid_upto},
        status = 'operational', updated_at = NOW()
      WHERE id = ${id} RETURNING *
    `);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json({ message: "Certification renewed", room: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Chemotherapy PPE Checklist ─────

router.get("/pharmacy/compounding/records/:id/ppe-checklist", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`SELECT * FROM chemo_ppe_checklists WHERE compounding_record_id = ${id} ORDER BY completed_at DESC`);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/records/:id/ppe-checklist", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const recordId = paramId(req.params.id);
  if (!recordId) return res.status(400).json({ error: "Invalid ID" });
  const {
    completed_by, double_gloves, chemo_gown, face_shield, n95_respirator,
    shoe_covers, hair_cover, eye_protection, closed_system_transfer, spill_kit_available, verified_by
  } = req.body;
  if (!completed_by) return res.status(400).json({ error: "completed_by required" });

  const all_items_verified = !!(double_gloves && chemo_gown && face_shield && n95_respirator
    && shoe_covers && hair_cover && eye_protection && closed_system_transfer && spill_kit_available);

  try {
    const r = await db.execute(sql`
      INSERT INTO chemo_ppe_checklists (compounding_record_id, completed_by, double_gloves, chemo_gown, face_shield,
        n95_respirator, shoe_covers, hair_cover, eye_protection, closed_system_transfer, spill_kit_available,
        all_items_verified, verified_by)
      VALUES (${recordId}, ${completed_by}, ${!!double_gloves}, ${!!chemo_gown}, ${!!face_shield},
        ${!!n95_respirator}, ${!!shoe_covers}, ${!!hair_cover}, ${!!eye_protection},
        ${!!closed_system_transfer}, ${!!spill_kit_available}, ${all_items_verified}, ${verified_by || null})
      RETURNING *
    `);
    return res.status(201).json({
      message: all_items_verified ? "PPE checklist complete - all items verified" : "WARNING: PPE checklist incomplete",
      checklist: r.rows[0],
      all_items_verified,
    });
  } catch (e) { return dbError(res, e); }
});

// ───── Chemotherapy Waste Records ─────

router.get("/pharmacy/compounding/records/:id/waste", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  try {
    const r = await db.execute(sql`SELECT * FROM chemo_waste_records WHERE compounding_record_id = ${id} ORDER BY disposed_at DESC`);
    return res.json(r.rows);
  } catch (e) { return dbError(res, e); }
});

router.post("/pharmacy/compounding/records/:id/waste", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const recordId = paramId(req.params.id);
  if (!recordId) return res.status(400).json({ error: "Invalid ID" });
  const { waste_type, container_id, quantity, disposed_by, witnessed_by, disposal_method, remarks } = req.body;
  const validTypes = ['sharps','vials','tubing','gloves','gowns','spill_cleanup','unused_drug','other'];
  if (!validTypes.includes(waste_type)) return res.status(400).json({ error: "Invalid waste_type" });
  if (!disposed_by) return res.status(400).json({ error: "disposed_by required" });
  try {
    const r = await db.execute(sql`
      INSERT INTO chemo_waste_records (compounding_record_id, waste_type, container_id, quantity, disposed_by, witnessed_by, disposal_method, remarks)
      VALUES (${recordId}, ${waste_type}, ${container_id || null}, ${quantity || null}, ${disposed_by}, ${witnessed_by || null}, ${disposal_method || 'cytotoxic_waste_bin'}, ${remarks || null})
      RETURNING *
    `);
    return res.status(201).json({ message: "Waste disposal recorded", record: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

// ───── Chemotherapy Spill Logs ─────

router.get("/pharmacy/compounding/spill-logs", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const r = await db.execute(sql`
      SELECT sl.*, cr.room_name
      FROM chemo_spill_logs sl
      LEFT JOIN clean_rooms cr ON cr.id = sl.clean_room_id
      ORDER BY sl.occurred_at DESC LIMIT 50
    `);
    res.json(r.rows);
  } catch (e) { dbError(res, e); }
});

router.post("/pharmacy/compounding/spill-logs", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  const {
    clean_room_id, compounding_record_id, drug_name, spill_volume_ml,
    spill_location, spill_surface, severity, reported_by, cleanup_by,
    cleanup_method, decontamination_verified, personnel_exposed,
    exposure_details, medical_evaluation_needed
  } = req.body;
  if (!drug_name || !spill_location || !spill_surface || !severity || !reported_by) {
    return res.status(400).json({ error: "drug_name, spill_location, spill_surface, severity, reported_by required" });
  }
  const validSurfaces = ['floor','counter','bsc_interior','skin','clothing','other'];
  const validSeverities = ['minor','moderate','major'];
  if (!validSurfaces.includes(spill_surface)) return res.status(400).json({ error: "Invalid spill_surface" });
  if (!validSeverities.includes(severity)) return res.status(400).json({ error: "Invalid severity" });
  try {
    const r = await db.execute(sql`
      INSERT INTO chemo_spill_logs (clean_room_id, compounding_record_id, drug_name, spill_volume_ml,
        spill_location, spill_surface, severity, reported_by, cleanup_by, cleanup_method,
        decontamination_verified, personnel_exposed, exposure_details, medical_evaluation_needed)
      VALUES (${clean_room_id || null}, ${compounding_record_id || null}, ${drug_name},
        ${spill_volume_ml || null}, ${spill_location}, ${spill_surface}, ${severity}, ${reported_by},
        ${cleanup_by || null}, ${cleanup_method || null}, ${!!decontamination_verified},
        ${!!personnel_exposed}, ${exposure_details || null}, ${!!medical_evaluation_needed})
      RETURNING *
    `);
    return res.status(201).json({ message: "Spill incident logged", spill: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

router.patch("/pharmacy/compounding/spill-logs/:id/resolve", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  const id = paramId(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid ID" });
  const { cleanup_by, cleanup_method, decontamination_verified, incident_report_filed } = req.body;
  if (!cleanup_by || !cleanup_method) return res.status(400).json({ error: "cleanup_by and cleanup_method required" });
  try {
    const r = await db.execute(sql`
      UPDATE chemo_spill_logs SET cleanup_by = ${cleanup_by}, cleanup_method = ${cleanup_method},
        decontamination_verified = ${!!decontamination_verified}, incident_report_filed = ${!!incident_report_filed},
        resolved_at = NOW()
      WHERE id = ${id} RETURNING *
    `);
    if (!r.rows.length) return res.status(404).json({ error: "Not found" });
    return res.json({ message: "Spill resolved", spill: r.rows[0] });
  } catch (e) { return dbError(res, e); }
});

export default router;
