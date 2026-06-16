// SCOPE: parent — UDD orders/schedules/MAR have no branch_id but always carry an
// admission_id (and patient_id). We scope writes via admissionInScope, which
// resolves the admission's branch through ipd_admissions / patients.
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { requirePharmacyAccess } from "../middleware/pharmacy-rbac";
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { admissionInScope } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router = Router();
router.use("/pharmacy/udd", requireAuth, requirePharmacyAccess("udd"));
const validId = (v: string) => { const n = parseInt(v); return isNaN(n) ? null : n; };
const validIntParam = (v: any) => { if (!v) return null; const n = parseInt(v as string); return isNaN(n) ? null : n; };
const dbError = (res: any, err: any) => { console.error(err); res.status(500).json({ error: "Database error" }); };

const SHIFT_TIME_RANGES: Record<string, { start: string; end: string }> = {
  day: { start: "06:00", end: "17:59" },
  night: { start: "18:00", end: "05:59" },
  morning: { start: "06:00", end: "13:59" },
  afternoon: { start: "14:00", end: "21:59" },
  "24h": { start: "00:00", end: "23:59" },
};

let FREQUENCY_TIMES: Record<string, string[]> = {
  OD: ["08:00"],
  BD: ["08:00", "20:00"],
  TDS: ["08:00", "14:00", "20:00"],
  QDS: ["06:00", "12:00", "18:00", "22:00"],
  QID: ["06:00", "12:00", "18:00", "22:00"],
  Q4H: ["06:00", "10:00", "14:00", "18:00", "22:00", "02:00"],
  Q6H: ["06:00", "12:00", "18:00", "00:00"],
  Q8H: ["06:00", "14:00", "22:00"],
  Q12H: ["08:00", "20:00"],
  HS: ["22:00"],
  STAT: [],
  SOS: [],
  PRN: [],
  weekly: ["08:00"],
};

(async () => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS udd_frequency_config (
        frequency_code VARCHAR(20) PRIMARY KEY,
        scheduled_times TEXT[] NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    const result = await db.execute(sql`
      SELECT * FROM udd_frequency_config ORDER BY frequency_code
    `);
    for (const row of result.rows as any[]) {
      FREQUENCY_TIMES[row.frequency_code] = row.scheduled_times;
    }
    if (result.rows.length > 0) console.log(`[UDD] Loaded ${result.rows.length} frequency configs from DB`);
  } catch {
  }
})();

function generateScheduleDates(startDate: Date, durationDays: number | null, maxDays: number = 30): string[] {
  const days = Math.min(durationDays || 7, maxDays);
  const dates: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(startDate);
    d.setDate(d.getDate() + i);
    dates.push(d.toISOString().split("T")[0]);
  }
  return dates;
}

router.post("/pharmacy/udd/orders", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  try {
    const { admissionId, patientId, drugName, drugId, genericName, strength, dosageForm,
      dose, route, frequency, orderType, startDate, endDate, durationDays,
      instructions, prnMinIntervalMinutes, prnIndication, orderedByName } = req.body;

    if (!admissionId || !patientId || !drugName || !dose || !frequency) {
      return res.status(400).json({ error: "admissionId, patientId, drugName, dose, and frequency are required" });
    }

    if (!(await admissionInScope(req, res, admissionId))) return;

    const effectiveFrequency = (orderType === 'PRN' || orderType === 'SOS') ? 'PRN' : frequency;

    const result = await db.execute(sql`
      INSERT INTO udd_medication_orders (admission_id, patient_id, drug_name, drug_id, generic_name, strength, dosage_form,
        dose, route, frequency, order_type, start_date, end_date, duration_days, instructions,
        prn_min_interval_minutes, prn_indication, ordered_by_name, status)
      VALUES (${admissionId}, ${patientId}, ${drugName}, ${drugId || null}, ${genericName || null},
        ${strength || null}, ${dosageForm || null}, ${dose}, ${route || 'oral'}, ${effectiveFrequency},
        ${orderType || 'regular'}, ${startDate ? new Date(startDate) : new Date()}, ${endDate ? new Date(endDate) : null},
        ${durationDays || null}, ${instructions || null}, ${prnMinIntervalMinutes || null},
        ${prnIndication || null}, ${orderedByName || null}, 'active')
      RETURNING *
    `);

    const order = result.rows[0] as any;

    if (orderType === 'STAT' || orderType === 'one-time') {
      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const dateStr = now.toISOString().split("T")[0];
      await db.execute(sql`
        INSERT INTO udd_administration_schedule (order_id, admission_id, patient_id, scheduled_date, scheduled_time, dose, status)
        VALUES (${order.id}, ${admissionId}, ${patientId}, ${dateStr}, ${timeStr}, ${dose}, 'scheduled')
      `);
    } else if (effectiveFrequency !== 'PRN' && effectiveFrequency !== 'SOS') {
      const times = FREQUENCY_TIMES[effectiveFrequency] || FREQUENCY_TIMES["OD"];
      const sd = startDate ? new Date(startDate) : new Date();
      const dates = generateScheduleDates(sd, durationDays, 7);
      for (const dateStr of dates) {
        for (const timeStr of times) {
          await db.execute(sql`
            INSERT INTO udd_administration_schedule (order_id, admission_id, patient_id, scheduled_date, scheduled_time, dose, status)
            VALUES (${order.id}, ${admissionId}, ${patientId}, ${dateStr}, ${timeStr}, ${dose}, 'scheduled')
          `);
        }
      }
    }

    return res.status(201).json(order);
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/orders", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { admissionId, patientId, status } = req.query;
    const aId = validIntParam(admissionId);
    const pId = validIntParam(patientId);
    const st = status ? (status as string) : null;
    const result = await db.execute(sql`
      SELECT o.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
        a.bed_id, b.bed_number, w.name AS ward_name
      FROM udd_medication_orders o
      JOIN patients p ON p.id = o.patient_id
      JOIN ipd_admissions a ON a.id = o.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      LEFT JOIN wards w ON w.id = b.ward_id
      WHERE (${aId}::int IS NULL OR o.admission_id = ${aId})
        AND (${pId}::int IS NULL OR o.patient_id = ${pId})
        AND (${st}::text IS NULL OR o.status = ${st})
      ORDER BY o.created_at DESC
    `);
    res.json(result.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/udd/orders/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const result = await db.execute(sql`
      SELECT o.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn
      FROM udd_medication_orders o
      JOIN patients p ON p.id = o.patient_id
      WHERE o.id = ${id}
    `);
    if (result.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/udd/orders/:id/status", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const { status, holdReason, discontinueReason, activatedByName } = req.body;
    if (!status) return res.status(400).json({ error: "status is required" });

    const validStatuses = ["active", "on_hold", "discontinued", "completed"];
    if (!validStatuses.includes(status)) return res.status(400).json({ error: "Invalid status" });

    if (status === "on_hold" && !holdReason) return res.status(400).json({ error: "holdReason is required for on_hold" });
    if (status === "discontinued" && !discontinueReason) return res.status(400).json({ error: "discontinueReason is required for discontinued" });

    let result;
    if (status === "on_hold") {
      result = await db.execute(sql`
        UPDATE udd_medication_orders SET status = ${status}, hold_reason = ${holdReason}, updated_at = NOW() WHERE id = ${id} RETURNING *
      `);
    } else if (status === "discontinued") {
      result = await db.execute(sql`
        UPDATE udd_medication_orders SET status = ${status}, discontinue_reason = ${discontinueReason}, end_date = NOW(), updated_at = NOW() WHERE id = ${id} RETURNING *
      `);
      await db.execute(sql`
        UPDATE udd_administration_schedule SET status = 'cancelled' WHERE order_id = ${id} AND status = 'scheduled'
      `);
    } else if (status === "active") {
      result = await db.execute(sql`
        UPDATE udd_medication_orders SET status = ${status}, hold_reason = NULL, activated_at = NOW(),
          activated_by_id = NULL, updated_at = NOW() WHERE id = ${id} RETURNING *
      `);
    } else {
      result = await db.execute(sql`
        UPDATE udd_medication_orders SET status = ${status}, updated_at = NOW() WHERE id = ${id} RETURNING *
      `);
    }

    if (result.rows.length === 0) return res.status(404).json({ error: "Order not found" });
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/udd/orders/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const { dose, route, frequency, instructions, endDate, durationDays, modifiedByName } = req.body;

    if (!dose && !route && !frequency && instructions === undefined && endDate === undefined && durationDays === undefined) {
      return res.status(400).json({ error: "At least one field to modify is required" });
    }

    const existing = await db.execute(sql`SELECT * FROM udd_medication_orders WHERE id = ${id}`);
    if (existing.rows.length === 0) return res.status(404).json({ error: "Order not found" });

    const result = await db.execute(sql`
      UPDATE udd_medication_orders SET
        dose = COALESCE(${dose || null}, dose),
        route = COALESCE(${route || null}, route),
        frequency = COALESCE(${frequency || null}, frequency),
        instructions = CASE WHEN ${instructions !== undefined ? 'yes' : null}::text IS NOT NULL THEN ${instructions || null} ELSE instructions END,
        end_date = CASE WHEN ${endDate !== undefined ? 'yes' : null}::text IS NOT NULL THEN ${endDate ? new Date(endDate) : null}::timestamptz ELSE end_date END,
        duration_days = CASE WHEN ${durationDays !== undefined ? 'yes' : null}::text IS NOT NULL THEN ${durationDays || null}::int ELSE duration_days END,
        updated_at = NOW()
      WHERE id = ${id} RETURNING *
    `);

    const order = result.rows[0] as any;
    const oldOrder = existing.rows[0] as any;

    if (frequency && frequency !== oldOrder.frequency) {
      await db.execute(sql`DELETE FROM udd_administration_schedule WHERE order_id = ${id} AND status = 'scheduled'`);
      const times = FREQUENCY_TIMES[frequency] || FREQUENCY_TIMES["OD"];
      const sd = new Date();
      const dates = generateScheduleDates(sd, order.duration_days, 7);
      for (const dateStr of dates) {
        for (const timeStr of times) {
          await db.execute(sql`
            INSERT INTO udd_administration_schedule (order_id, admission_id, patient_id, scheduled_date, scheduled_time, dose, status)
            VALUES (${id}, ${order.admission_id}, ${order.patient_id}, ${dateStr}, ${timeStr}, ${order.dose}, 'scheduled')
          `);
        }
      }
    }

    return res.json(order);
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/schedules", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { admissionId, patientId, date, orderId } = req.query;
    const aId = validIntParam(admissionId);
    const pId = validIntParam(patientId);
    const dt = date ? (date as string) : null;
    const oId = validIntParam(orderId);
    const result = await db.execute(sql`
      SELECT s.*, o.drug_name, o.generic_name, o.strength, o.route, o.frequency, o.order_type, o.instructions,
        p.first_name || ' ' || p.last_name AS patient_name, p.mrn
      FROM udd_administration_schedule s
      JOIN udd_medication_orders o ON o.id = s.order_id
      JOIN patients p ON p.id = s.patient_id
      WHERE (${aId}::int IS NULL OR s.admission_id = ${aId})
        AND (${pId}::int IS NULL OR s.patient_id = ${pId})
        AND (${dt}::text IS NULL OR s.scheduled_date = ${dt}::date)
        AND (${oId}::int IS NULL OR s.order_id = ${oId})
      ORDER BY s.scheduled_date, s.scheduled_time
    `);
    res.json(result.rows);
  } catch (err) { dbError(res, err); }
});

router.post("/pharmacy/udd/schedules/generate", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  try {
    const { orderId, days } = req.body;
    if (!orderId) return res.status(400).json({ error: "orderId is required" });

    const orderResult = await db.execute(sql`SELECT * FROM udd_medication_orders WHERE id = ${orderId} AND status = 'active'`);
    if (orderResult.rows.length === 0) return res.status(404).json({ error: "Active order not found" });

    const order = orderResult.rows[0] as any;
    const times = FREQUENCY_TIMES[order.frequency] || FREQUENCY_TIMES["OD"];
    const sd = new Date();
    const dates = generateScheduleDates(sd, days || order.duration_days, days || 7);

    let count = 0;
    for (const dateStr of dates) {
      for (const timeStr of times) {
        const existing = await db.execute(sql`
          SELECT id FROM udd_administration_schedule WHERE order_id = ${orderId} AND scheduled_date = ${dateStr} AND scheduled_time = ${timeStr}
        `);
        if (existing.rows.length === 0) {
          await db.execute(sql`
            INSERT INTO udd_administration_schedule (order_id, admission_id, patient_id, scheduled_date, scheduled_time, dose, status)
            VALUES (${orderId}, ${order.admission_id}, ${order.patient_id}, ${dateStr}, ${timeStr}, ${order.dose}, 'scheduled')
          `);
          count++;
        }
      }
    }
    return res.json({ generated: count });
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/udd/cart-fills/generate", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  try {
    const { wardId, fillDate, shiftPeriod, generatedByName } = req.body;
    if (!wardId || !fillDate) return res.status(400).json({ error: "wardId and fillDate are required" });

    const existing = await db.execute(sql`
      SELECT id FROM udd_cart_fills WHERE ward_id = ${wardId} AND fill_date = ${fillDate} AND shift_period = ${shiftPeriod || '24h'}
    `);
    if (existing.rows.length > 0) return res.status(400).json({ error: "Cart fill already exists for this ward/date/shift" });

    const cartResult = await db.execute(sql`
      INSERT INTO udd_cart_fills (ward_id, fill_date, shift_period, status, generated_by_name)
      VALUES (${wardId}, ${fillDate}, ${shiftPeriod || '24h'}, 'pending', ${generatedByName || null})
      RETURNING *
    `);
    const cart = cartResult.rows[0] as any;

    const shift = SHIFT_TIME_RANGES[shiftPeriod || '24h'] || SHIFT_TIME_RANGES['24h'];
    const isNightShift = shift.start > shift.end;
    const nextDate = new Date(new Date(fillDate).getTime() + 86400000).toISOString().split('T')[0];

    const schedules = await db.execute(sql`
      SELECT s.*, o.drug_name, o.dose AS order_dose
      FROM udd_administration_schedule s
      JOIN udd_medication_orders o ON o.id = s.order_id
      JOIN ipd_admissions a ON a.id = s.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      WHERE s.status = 'scheduled'
        AND o.status = 'active'
        AND b.ward_id = ${wardId}
        AND (
          CASE WHEN ${isNightShift}::boolean THEN
            (
              (s.scheduled_date = ${fillDate} AND s.scheduled_time >= ${shift.start}::time)
              OR
              (s.scheduled_date = ${nextDate} AND s.scheduled_time <= ${shift.end}::time)
            )
          ELSE
            (s.scheduled_date = ${fillDate} AND s.scheduled_time >= ${shift.start}::time AND s.scheduled_time <= ${shift.end}::time)
          END
        )
      ORDER BY s.patient_id, s.scheduled_time
    `);

    let itemCount = 0;
    for (const sch of schedules.rows as any[]) {
      await db.execute(sql`
        INSERT INTO udd_cart_fill_items (cart_fill_id, schedule_id, order_id, patient_id, admission_id, drug_name, dose, scheduled_time, status)
        VALUES (${cart.id}, ${sch.id}, ${sch.order_id}, ${sch.patient_id}, ${sch.admission_id}, ${sch.drug_name}, ${sch.order_dose}, ${sch.scheduled_time}, 'pending')
      `);
      itemCount++;
    }

    return res.status(201).json({ ...cart, item_count: itemCount });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/cart-fills", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { wardId, fillDate, status } = req.query;
    const wId = validIntParam(wardId);
    const fd = fillDate ? (fillDate as string) : null;
    const st = status ? (status as string) : null;
    const result = await db.execute(sql`
      SELECT cf.*, w.name AS ward_name,
        (SELECT COUNT(*) FROM udd_cart_fill_items WHERE cart_fill_id = cf.id) AS total_items,
        (SELECT COUNT(*) FROM udd_cart_fill_items WHERE cart_fill_id = cf.id AND status = 'packed') AS packed_items
      FROM udd_cart_fills cf
      JOIN wards w ON w.id = cf.ward_id
      WHERE (${wId}::int IS NULL OR cf.ward_id = ${wId})
        AND (${fd}::text IS NULL OR cf.fill_date = ${fd}::date)
        AND (${st}::text IS NULL OR cf.status = ${st})
      ORDER BY cf.fill_date DESC, cf.created_at DESC
    `);
    res.json(result.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/udd/cart-fills/:id", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });

    const cartResult = await db.execute(sql`
      SELECT cf.*, w.name AS ward_name FROM udd_cart_fills cf JOIN wards w ON w.id = cf.ward_id WHERE cf.id = ${id}
    `);
    if (cartResult.rows.length === 0) return res.status(404).json({ error: "Cart fill not found" });

    const items = await db.execute(sql`
      SELECT cfi.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
        b.bed_number, o.route, o.frequency, o.instructions
      FROM udd_cart_fill_items cfi
      JOIN patients p ON p.id = cfi.patient_id
      JOIN ipd_admissions a ON a.id = cfi.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      JOIN udd_medication_orders o ON o.id = cfi.order_id
      WHERE cfi.cart_fill_id = ${id}
      ORDER BY p.last_name, p.first_name, cfi.scheduled_time
    `);

    return res.json({ ...(cartResult.rows[0] as any), items: items.rows });
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/udd/cart-fill-items/:id", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const { status, packedByName, batchNumber, expiryDate, labelPrinted } = req.body;

    if (!status && !packedByName && batchNumber === undefined && expiryDate === undefined && labelPrinted === undefined) {
      return res.status(400).json({ error: "No fields to update" });
    }

    const result = await db.execute(sql`
      UPDATE udd_cart_fill_items SET
        status = COALESCE(${status || null}, status),
        packed_by_name = COALESCE(${packedByName || null}, packed_by_name),
        packed_at = CASE WHEN ${packedByName || null}::text IS NOT NULL THEN NOW() ELSE packed_at END,
        batch_number = CASE WHEN ${batchNumber !== undefined ? batchNumber : null}::text IS NOT NULL THEN ${batchNumber !== undefined ? batchNumber : null} ELSE batch_number END,
        expiry_date = CASE WHEN ${expiryDate !== undefined ? expiryDate : null}::text IS NOT NULL THEN ${expiryDate !== undefined ? expiryDate : null}::date ELSE expiry_date END,
        label_printed = CASE WHEN ${labelPrinted !== undefined ? labelPrinted : null}::boolean IS NOT NULL THEN ${labelPrinted !== undefined ? labelPrinted : null} ELSE label_printed END
      WHERE id = ${id} RETURNING *
    `);
    if (result.rows.length === 0) return res.status(404).json({ error: "Item not found" });
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/udd/cart-fills/:id/verify", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const { verifiedByName, isSecondVerification } = req.body;
    if (!verifiedByName) return res.status(400).json({ error: "verifiedByName is required" });

    const cart = await db.execute(sql`SELECT * FROM udd_cart_fills WHERE id = ${id}`);
    if (cart.rows.length === 0) return res.status(404).json({ error: "Cart fill not found" });

    const c = cart.rows[0] as any;

    const itemCheck = await db.execute(sql`
      SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'packed')::int AS packed
      FROM udd_cart_fill_items WHERE cart_fill_id = ${id}
    `);
    const ic = itemCheck.rows[0] as any;
    if (ic.total === 0) return res.status(400).json({ error: "No items in cart fill" });
    if (ic.packed < ic.total) return res.status(400).json({ error: `All items must be packed before verification (${ic.packed}/${ic.total} packed)` });

    if (isSecondVerification) {
      if (!c.verified_by_name) return res.status(400).json({ error: "First verification required before second" });
      if (c.verified_by_name === verifiedByName) return res.status(400).json({ error: "Second verifier must be different from first" });
      const result = await db.execute(sql`
        UPDATE udd_cart_fills SET second_verified_by_name = ${verifiedByName}, second_verified_at = NOW(),
          status = 'verified', updated_at = NOW() WHERE id = ${id} RETURNING *
      `);
      return res.json(result.rows[0]);
    } else {
      const result = await db.execute(sql`
        UPDATE udd_cart_fills SET verified_by_name = ${verifiedByName}, verified_at = NOW(),
          status = 'first_verified', updated_at = NOW() WHERE id = ${id} RETURNING *
      `);
      return res.json(result.rows[0]);
    }
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/udd/cart-fills/:id/dispatch", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });

    const cart = await db.execute(sql`SELECT * FROM udd_cart_fills WHERE id = ${id}`);
    if (cart.rows.length === 0) return res.status(404).json({ error: "Cart fill not found" });

    const c = cart.rows[0] as any;
    if (c.status !== "verified") return res.status(400).json({ error: "Cart must be verified before dispatch" });

    const result = await db.execute(sql`
      UPDATE udd_cart_fills SET status = 'dispatched', dispatched_at = NOW(), updated_at = NOW() WHERE id = ${id} RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/udd/mar", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  try {
    const { scheduleId, orderId, admissionId, patientId, drugName, dose, route,
      scheduledDate, scheduledTime, status, site, missedReason, heldReason,
      refusedReason, notes, administeredByName } = req.body;

    if (!orderId || !admissionId || !patientId || !drugName || !dose || !route || !scheduledDate || !scheduledTime || !status) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    if (!(await admissionInScope(req, res, admissionId))) return;

    if (["missed", "held", "refused"].includes(status)) {
      if (status === "missed" && !missedReason) return res.status(400).json({ error: "missedReason required for missed doses" });
      if (status === "held" && !heldReason) return res.status(400).json({ error: "heldReason required for held doses" });
      if (status === "refused" && !refusedReason) return res.status(400).json({ error: "refusedReason required for refused doses" });
    }

    const result = await db.execute(sql`
      INSERT INTO medication_administration_records (schedule_id, order_id, admission_id, patient_id, drug_name, dose, route,
        scheduled_date, scheduled_time, administered_at, status, site, missed_reason, held_reason, refused_reason, notes, administered_by_name)
      VALUES (${scheduleId || null}, ${orderId}, ${admissionId}, ${patientId}, ${drugName}, ${dose}, ${route},
        ${scheduledDate}, ${scheduledTime}, ${status === 'given' ? new Date() : null}, ${status},
        ${site || null}, ${missedReason || null}, ${heldReason || null}, ${refusedReason || null},
        ${notes || null}, ${administeredByName || null})
      RETURNING *
    `);

    if (scheduleId) {
      await db.execute(sql`
        UPDATE udd_administration_schedule SET status = ${status === 'given' ? 'administered' : status} WHERE id = ${scheduleId}
      `);
    }

    return res.status(201).json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/mar", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { admissionId, patientId, date, startDate, endDate } = req.query;
    const aId = validIntParam(admissionId);
    const pId = validIntParam(patientId);
    const dt = date ? (date as string) : null;
    const sd = startDate ? (startDate as string) : null;
    const ed = endDate ? (endDate as string) : null;
    const result = await db.execute(sql`
      SELECT m.*, o.frequency, o.order_type, o.generic_name, o.strength, o.instructions
      FROM medication_administration_records m
      JOIN udd_medication_orders o ON o.id = m.order_id
      WHERE (${aId}::int IS NULL OR m.admission_id = ${aId})
        AND (${pId}::int IS NULL OR m.patient_id = ${pId})
        AND (${dt}::text IS NULL OR m.scheduled_date = ${dt}::date)
        AND (${sd}::text IS NULL OR m.scheduled_date >= ${sd}::date)
        AND (${ed}::text IS NULL OR m.scheduled_date <= ${ed}::date)
      ORDER BY m.scheduled_date, m.scheduled_time
    `);
    res.json(result.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/udd/mar/grid", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { admissionId, date } = req.query;
    if (!admissionId) return res.status(400).json({ error: "admissionId is required" });
    const targetDate = date || new Date().toISOString().split("T")[0];

    const admId = validIntParam(admissionId);
    if (!admId) return res.status(400).json({ error: "Invalid admissionId" });
    const schedules = await db.execute(sql`
      SELECT s.id AS schedule_id, s.scheduled_time, s.status AS schedule_status,
        o.id AS order_id, o.drug_name, o.generic_name, o.strength, o.dose, o.route, o.frequency, o.order_type, o.instructions,
        m.id AS mar_id, m.status AS mar_status, m.administered_at, m.administered_by_name, m.site,
        m.missed_reason, m.held_reason, m.refused_reason, m.notes
      FROM udd_administration_schedule s
      JOIN udd_medication_orders o ON o.id = s.order_id
      LEFT JOIN medication_administration_records m ON m.schedule_id = s.id
      WHERE s.admission_id = ${admId} AND s.scheduled_date = ${targetDate}
      ORDER BY o.drug_name, s.scheduled_time
    `);

    const drugs: Record<string, any> = {};
    for (const row of schedules.rows as any[]) {
      const key = `${row.order_id}`;
      if (!drugs[key]) {
        drugs[key] = {
          orderId: row.order_id, drugName: row.drug_name, genericName: row.generic_name,
          strength: row.strength, dose: row.dose, route: row.route, frequency: row.frequency,
          orderType: row.order_type, instructions: row.instructions, times: []
        };
      }
      drugs[key].times.push({
        scheduleId: row.schedule_id, scheduledTime: row.scheduled_time,
        scheduleStatus: row.schedule_status, marId: row.mar_id,
        marStatus: row.mar_status || (row.schedule_status === 'scheduled' ? 'upcoming' : row.schedule_status),
        administeredAt: row.administered_at, administeredByName: row.administered_by_name,
        site: row.site, missedReason: row.missed_reason, heldReason: row.held_reason,
        refusedReason: row.refused_reason, notes: row.notes
      });
    }

    return res.json({ date: targetDate, medications: Object.values(drugs) });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/reconciliation", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { wardId, date, shift } = req.query;
    if (!wardId || !date) return res.status(400).json({ error: "wardId and date are required" });

    const wId = validIntParam(wardId);
    const dt = date as string;
    if (!wId) return res.status(400).json({ error: "Invalid wardId" });

    const shiftRange = SHIFT_TIME_RANGES[(shift as string) || '24h'] || SHIFT_TIME_RANGES['24h'];
    const isNightShift = shiftRange.start > shiftRange.end;
    const shiftStart = shiftRange.start;
    const shiftEnd = shiftRange.end;
    const nextDt = new Date(new Date(dt as string).getTime() + 86400000).toISOString().split('T')[0];

    const scheduled = await db.execute(sql`
      SELECT s.id, s.order_id, s.patient_id, s.scheduled_time, s.status AS schedule_status,
        o.drug_name, o.dose, p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
        b.bed_number
      FROM udd_administration_schedule s
      JOIN udd_medication_orders o ON o.id = s.order_id
      JOIN patients p ON p.id = s.patient_id
      JOIN ipd_admissions a ON a.id = s.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      WHERE b.ward_id = ${wId} AND o.status = 'active'
        AND (
          CASE WHEN ${isNightShift}::boolean THEN
            (
              (s.scheduled_date = ${dt} AND s.scheduled_time >= ${shiftStart}::time)
              OR
              (s.scheduled_date = ${nextDt} AND s.scheduled_time <= ${shiftEnd}::time)
            )
          ELSE
            (s.scheduled_date = ${dt} AND s.scheduled_time >= ${shiftStart}::time AND s.scheduled_time <= ${shiftEnd}::time)
          END
        )
      ORDER BY s.patient_id, s.scheduled_time
    `);

    const administered = await db.execute(sql`
      SELECT m.schedule_id, m.status, m.administered_at
      FROM medication_administration_records m
      JOIN ipd_admissions a ON a.id = m.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      WHERE b.ward_id = ${wId}
        AND (
          CASE WHEN ${isNightShift}::boolean THEN
            (
              (m.scheduled_date = ${dt} AND m.scheduled_time >= ${shiftStart}::time)
              OR
              (m.scheduled_date = ${nextDt} AND m.scheduled_time <= ${shiftEnd}::time)
            )
          ELSE
            (m.scheduled_date = ${dt} AND m.scheduled_time >= ${shiftStart}::time AND m.scheduled_time <= ${shiftEnd}::time)
          END
        )
    `);

    const dispensed = await db.execute(sql`
      SELECT cfi.schedule_id, cfi.status AS fill_status
      FROM udd_cart_fill_items cfi
      JOIN udd_cart_fills cf ON cf.id = cfi.cart_fill_id
      WHERE cf.ward_id = ${wId}
        AND (
          CASE WHEN ${isNightShift}::boolean THEN
            (
              (cf.fill_date = ${dt} AND cfi.scheduled_time >= ${shiftStart}::time)
              OR
              (cf.fill_date = ${nextDt} AND cfi.scheduled_time <= ${shiftEnd}::time)
            )
          ELSE
            (cf.fill_date = ${dt} AND cfi.scheduled_time >= ${shiftStart}::time AND cfi.scheduled_time <= ${shiftEnd}::time)
          END
        )
    `);

    const marMap: Record<number, any> = {};
    for (const m of administered.rows as any[]) {
      if (m.schedule_id) marMap[m.schedule_id] = m;
    }
    const fillMap: Record<number, any> = {};
    for (const d of dispensed.rows as any[]) {
      if (d.schedule_id) fillMap[d.schedule_id] = d;
    }

    const reconciliation = (scheduled.rows as any[]).map(s => ({
      ...s,
      administered: marMap[s.id]?.status || null,
      administeredAt: marMap[s.id]?.administered_at || null,
      dispensed: fillMap[s.id]?.fill_status || null,
      discrepancy: !!marMap[s.id] !== !!fillMap[s.id] ||
        (marMap[s.id]?.status === 'given' && !fillMap[s.id]) ||
        (fillMap[s.id]?.fill_status === 'packed' && !marMap[s.id])
    }));

    const summary = {
      totalScheduled: reconciliation.length,
      administered: reconciliation.filter(r => r.administered === 'given').length,
      missed: reconciliation.filter(r => r.administered === 'missed').length,
      held: reconciliation.filter(r => r.administered === 'held').length,
      dispensed: reconciliation.filter(r => r.dispensed === 'packed').length,
      discrepancies: reconciliation.filter(r => r.discrepancy).length,
    };

    return res.json({ summary, details: reconciliation });
  } catch (err) { return dbError(res, err); }
});

router.post("/pharmacy/udd/prn-requests", requireAuth, requireRbac("pharmacy",null,null,"create"), async (req, res) => {
  try {
    const { orderId, admissionId, patientId, drugName, dose, reason, requestedByName } = req.body;
    if (!orderId || !admissionId || !patientId || !drugName || !dose || !reason) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    const order = await db.execute(sql`
      SELECT * FROM udd_medication_orders WHERE id = ${orderId} AND order_type = 'PRN' AND status = 'active'
    `);
    if (order.rows.length === 0) return res.status(400).json({ error: "Active PRN order not found" });

    const o = order.rows[0] as any;
    if (o.prn_min_interval_minutes) {
      const lastAdmin = await db.execute(sql`
        SELECT MAX(administered_at) AS last_time FROM medication_administration_records
        WHERE order_id = ${orderId} AND status = 'given'
      `);
      if (lastAdmin.rows.length > 0 && (lastAdmin.rows[0] as any).last_time) {
        const lastTime = new Date((lastAdmin.rows[0] as any).last_time);
        const minMs = o.prn_min_interval_minutes * 60 * 1000;
        if (Date.now() - lastTime.getTime() < minMs) {
          const nextAvailable = new Date(lastTime.getTime() + minMs);
          return res.status(400).json({
            error: `Minimum interval not met. Next available: ${nextAvailable.toLocaleTimeString()}`,
            nextAvailable: nextAvailable.toISOString()
          });
        }
      }

      const lastPrn = await db.execute(sql`
        SELECT MAX(created_at) AS last_time FROM udd_prn_requests
        WHERE order_id = ${orderId} AND status IN ('requested', 'approved', 'dispensed')
      `);
      if (lastPrn.rows.length > 0 && (lastPrn.rows[0] as any).last_time) {
        const lastTime = new Date((lastPrn.rows[0] as any).last_time);
        const minMs = o.prn_min_interval_minutes * 60 * 1000;
        if (Date.now() - lastTime.getTime() < minMs) {
          const nextAvailable = new Date(lastTime.getTime() + minMs);
          return res.status(400).json({
            error: `A PRN request was recently made. Next available: ${nextAvailable.toLocaleTimeString()}`,
            nextAvailable: nextAvailable.toISOString()
          });
        }
      }
    }

    const result = await db.execute(sql`
      INSERT INTO udd_prn_requests (order_id, admission_id, patient_id, drug_name, dose, reason, requested_by_name, status)
      VALUES (${orderId}, ${admissionId}, ${patientId}, ${drugName}, ${dose}, ${reason}, ${requestedByName || null}, 'requested')
      RETURNING *
    `);

    return res.status(201).json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/prn-requests", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { admissionId, status, wardId } = req.query;
    const aId = validIntParam(admissionId);
    const st = status ? (status as string) : null;
    const wId = validIntParam(wardId);
    const result = await db.execute(sql`
      SELECT pr.*, p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
        o.generic_name, o.strength, o.route, o.frequency, o.prn_min_interval_minutes,
        b.bed_number, w.name AS ward_name
      FROM udd_prn_requests pr
      JOIN patients p ON p.id = pr.patient_id
      JOIN udd_medication_orders o ON o.id = pr.order_id
      JOIN ipd_admissions a ON a.id = pr.admission_id
      LEFT JOIN beds b ON b.id = a.bed_id
      LEFT JOIN wards w ON w.id = b.ward_id
      WHERE (${aId}::int IS NULL OR pr.admission_id = ${aId})
        AND (${st}::text IS NULL OR pr.status = ${st})
        AND (${wId}::int IS NULL OR b.ward_id = ${wId})
      ORDER BY pr.created_at DESC
    `);
    res.json(result.rows);
  } catch (err) { dbError(res, err); }
});

router.patch("/pharmacy/udd/prn-requests/:id/review", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const { status, reviewedByName, reviewNotes } = req.body;
    if (!status || !["approved", "rejected"].includes(status)) return res.status(400).json({ error: "status must be 'approved' or 'rejected'" });

    const result = await db.execute(sql`
      UPDATE udd_prn_requests SET status = ${status}, reviewed_by_name = ${reviewedByName || null},
        reviewed_at = NOW(), review_notes = ${reviewNotes || null}, updated_at = NOW()
      WHERE id = ${id} AND status = 'requested' RETURNING *
    `);
    if (result.rows.length === 0) return res.status(404).json({ error: "PRN request not found or already reviewed" });
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.patch("/pharmacy/udd/prn-requests/:id/dispense", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const id = paramId(req.params.id);
    if (!id) return res.status(400).json({ error: "Invalid ID" });
    const { dispensedByName } = req.body;

    const result = await db.execute(sql`
      UPDATE udd_prn_requests SET status = 'dispensed', dispensed_by_name = ${dispensedByName || null},
        dispensed_at = NOW(), updated_at = NOW()
      WHERE id = ${id} AND status = 'approved' RETURNING *
    `);
    if (result.rows.length === 0) return res.status(404).json({ error: "PRN request not found or not approved" });
    return res.json(result.rows[0]);
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/prn-requests/:orderId/usage", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const orderId = paramId(req.params.orderId);
    if (!orderId) return res.status(400).json({ error: "Invalid order ID" });

    const usage = await db.execute(sql`
      SELECT pr.created_at AS requested_at, pr.dispensed_at, pr.reason, pr.status,
        m.administered_at, m.administered_by_name
      FROM udd_prn_requests pr
      LEFT JOIN medication_administration_records m ON m.order_id = pr.order_id AND m.scheduled_date = pr.created_at::date
      WHERE pr.order_id = ${orderId}
      ORDER BY pr.created_at DESC
      LIMIT 50
    `);

    const order = await db.execute(sql`SELECT prn_min_interval_minutes, drug_name FROM udd_medication_orders WHERE id = ${orderId}`);

    return res.json({
      order: order.rows[0] || null,
      usage: usage.rows,
      totalRequests: usage.rows.length
    });
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/dashboard", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { wardId } = req.query;
    const today = new Date().toISOString().split("T")[0];
    const wId = validIntParam(wardId);

    let pendingCartFillsResult;
    if (wId) {
      pendingCartFillsResult = await db.execute(sql`
        SELECT cf.id, cf.ward_id, w.name AS ward_name, cf.fill_date, cf.status,
          (SELECT COUNT(*) FROM udd_cart_fill_items WHERE cart_fill_id = cf.id) AS total_items,
          (SELECT COUNT(*) FROM udd_cart_fill_items WHERE cart_fill_id = cf.id AND status = 'packed') AS packed_items
        FROM udd_cart_fills cf
        JOIN wards w ON w.id = cf.ward_id
        WHERE cf.status IN ('pending', 'first_verified') AND cf.ward_id = ${wId}
        ORDER BY cf.fill_date, cf.created_at
      `);
    } else {
      pendingCartFillsResult = await db.execute(sql`
        SELECT cf.id, cf.ward_id, w.name AS ward_name, cf.fill_date, cf.status,
          (SELECT COUNT(*) FROM udd_cart_fill_items WHERE cart_fill_id = cf.id) AS total_items,
          (SELECT COUNT(*) FROM udd_cart_fill_items WHERE cart_fill_id = cf.id AND status = 'packed') AS packed_items
        FROM udd_cart_fills cf
        JOIN wards w ON w.id = cf.ward_id
        WHERE cf.status IN ('pending', 'first_verified')
        ORDER BY cf.fill_date, cf.created_at
      `);
    }

    let missedDosesResult;
    if (wId) {
      missedDosesResult = await db.execute(sql`
        SELECT COUNT(*) AS count FROM medication_administration_records m
        JOIN ipd_admissions a ON a.id = m.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        WHERE m.status = 'missed' AND m.scheduled_date = ${today} AND b.ward_id = ${wId}
      `);
    } else {
      missedDosesResult = await db.execute(sql`
        SELECT COUNT(*) AS count FROM medication_administration_records m
        JOIN ipd_admissions a ON a.id = m.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        WHERE m.status = 'missed' AND m.scheduled_date = ${today}
      `);
    }

    let prnPendingResult;
    if (wId) {
      prnPendingResult = await db.execute(sql`
        SELECT pr.*, p.first_name || ' ' || p.last_name AS patient_name, b.bed_number, w.name AS ward_name
        FROM udd_prn_requests pr
        JOIN patients p ON p.id = pr.patient_id
        JOIN ipd_admissions a ON a.id = pr.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        LEFT JOIN wards w ON w.id = b.ward_id
        WHERE pr.status = 'requested' AND b.ward_id = ${wId}
        ORDER BY pr.created_at
      `);
    } else {
      prnPendingResult = await db.execute(sql`
        SELECT pr.*, p.first_name || ' ' || p.last_name AS patient_name, b.bed_number, w.name AS ward_name
        FROM udd_prn_requests pr
        JOIN patients p ON p.id = pr.patient_id
        JOIN ipd_admissions a ON a.id = pr.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        LEFT JOIN wards w ON w.id = b.ward_id
        WHERE pr.status = 'requested'
        ORDER BY pr.created_at
      `);
    }

    let activeOrdersResult;
    if (wId) {
      activeOrdersResult = await db.execute(sql`
        SELECT COUNT(*) AS count FROM udd_medication_orders o
        JOIN ipd_admissions a ON a.id = o.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        WHERE o.status = 'active' AND b.ward_id = ${wId}
      `);
    } else {
      activeOrdersResult = await db.execute(sql`
        SELECT COUNT(*) AS count FROM udd_medication_orders o
        JOIN ipd_admissions a ON a.id = o.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        WHERE o.status = 'active'
      `);
    }

    let todayScheduledResult;
    if (wId) {
      todayScheduledResult = await db.execute(sql`
        SELECT COUNT(*) AS total,
          COUNT(*) FILTER (WHERE s.status = 'administered') AS administered,
          COUNT(*) FILTER (WHERE s.status = 'scheduled') AS pending
        FROM udd_administration_schedule s
        JOIN ipd_admissions a ON a.id = s.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        WHERE s.scheduled_date = ${today} AND b.ward_id = ${wId}
      `);
    } else {
      todayScheduledResult = await db.execute(sql`
        SELECT COUNT(*) AS total,
          COUNT(*) FILTER (WHERE s.status = 'administered') AS administered,
          COUNT(*) FILTER (WHERE s.status = 'scheduled') AS pending
        FROM udd_administration_schedule s
        JOIN ipd_admissions a ON a.id = s.admission_id
        LEFT JOIN beds b ON b.id = a.bed_id
        WHERE s.scheduled_date = ${today}
      `);
    }

    res.json({
      pendingCartFills: pendingCartFillsResult.rows,
      missedDoseCount: parseInt((missedDosesResult.rows[0] as any)?.count || '0'),
      prnRequestsPending: prnPendingResult.rows,
      activeOrders: parseInt((activeOrdersResult.rows[0] as any)?.count || '0'),
      todaySchedule: todayScheduledResult.rows[0] || { total: 0, administered: 0, pending: 0 },
    });
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/udd/wards", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const result = await db.execute(sql`SELECT id, name, block, floor FROM wards ORDER BY name`);
    res.json(result.rows);
  } catch (err) { dbError(res, err); }
});

router.get("/pharmacy/udd/ward-patients", requireAuth, requireRbac("pharmacy",null,null,"view"), async (req, res) => {
  try {
    const { wardId } = req.query;
    if (!wardId) return res.status(400).json({ error: "wardId is required" });

    const wId = validIntParam(wardId);
    if (!wId) return res.status(400).json({ error: "Invalid wardId" });
    const result = await db.execute(sql`
      SELECT a.id AS admission_id, a.patient_id, p.first_name || ' ' || p.last_name AS patient_name, p.mrn,
        b.bed_number, a.diagnosis, a.status AS admission_status,
        d.first_name || ' ' || d.last_name AS doctor_name
      FROM ipd_admissions a
      JOIN patients p ON p.id = a.patient_id
      LEFT JOIN beds b ON b.id = a.bed_id
      LEFT JOIN doctors d ON d.id = a.doctor_id
      WHERE a.status = 'admitted' AND b.ward_id = ${wId}
      ORDER BY b.bed_number
    `);

    return res.json(result.rows);
  } catch (err) { return dbError(res, err); }
});

router.get("/pharmacy/udd/frequency-config", requireAuth, requireRbac("pharmacy",null,null,"view"), async (_req, res) => {
  try {
    const configResult = await db.execute(sql`
      SELECT * FROM udd_frequency_config ORDER BY frequency_code
    `);
    if (configResult.rows.length > 0) {
      const config: Record<string, string[]> = {};
      for (const row of configResult.rows as any[]) {
        config[row.frequency_code] = row.scheduled_times;
      }
      return res.json(config);
    }
    return res.json(FREQUENCY_TIMES);
  } catch {
    return res.json(FREQUENCY_TIMES);
  }
});

router.put("/pharmacy/udd/frequency-config", requireAuth, requireRbac("pharmacy",null,null,"edit"), async (req, res) => {
  try {
    const config = req.body as Record<string, string[]>;
    if (!config || typeof config !== 'object') return res.status(400).json({ error: "Config must be an object of frequency_code -> times[]" });
    for (const [code, times] of Object.entries(config)) {
      if (!Array.isArray(times)) return res.status(400).json({ error: `Times for ${code} must be an array` });
      for (const t of times) {
        if (!/^\d{2}:\d{2}$/.test(t)) return res.status(400).json({ error: `Invalid time format ${t} for ${code}, use HH:MM` });
      }
    }
    for (const [code, times] of Object.entries(config)) {
      const timesArr = `{${times.join(',')}}`;
      await db.execute(sql`
        INSERT INTO udd_frequency_config (frequency_code, scheduled_times, updated_at)
        VALUES (${code}, ${timesArr}::text[], NOW())
        ON CONFLICT (frequency_code) DO UPDATE SET scheduled_times = ${timesArr}::text[], updated_at = NOW()
      `);
    }
    Object.assign(FREQUENCY_TIMES, config);
    return res.json({ success: true, config: FREQUENCY_TIMES });
  } catch (err) { return dbError(res, err); }
});

export default router;
