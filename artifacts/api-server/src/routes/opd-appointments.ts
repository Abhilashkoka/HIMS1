import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";
import { branchFilterRaw as branchFilter, requireUserBranchId, resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";

const router = Router();

function sanitizeError(err: any): string {
  if (err.code === "23505") return "A record with this identifier already exists";
  if (err.code === "23503") {
    const detail = typeof err.detail === "string" ? err.detail : "";
    const m = detail.match(/Key \(([^)]+)\)=/);
    const col = m?.[1];
    if (col === "branch_id") return "Branch not found";
    if (col === "department_id") return "Department not found";
    if (col === "doctor_id") return "Doctor not found";
    if (col === "patient_id") return "Patient not found";
    if (col === "referral_partner_id") return "Referral partner not found";
    if (col === "booked_by") return "Booking user not found";
    return "Referenced record not found";
  }
  if (err.code === "23502") {
    const col = err.column ? ` (${err.column})` : "";
    return `Required field missing${col}`;
  }
  if (err.code === "22007" || err.code === "22008") return "Invalid date or time format";
  if (err.code === "22P02") return "Invalid input value (bad type)";
  return "Internal server error";
}

// Legacy local wrapper retained so the many call sites do not need to be
// edited individually. Returns null AFTER writing a 4xx response — every
// caller below checks `if (bId === null) return;`.
function getUserBranchId(req: Request, res: Response, bodyBranchId?: any): number | null {
  return requireUserBranchId(req, res, bodyBranchId);
}

function isAdmin(req: Request): boolean {
  const u = (req as any).user;
  return u && (u.role === "org_admin" || u.role === "super_admin");
}

// Idempotent bootstrap for the per-branch counter table and the token
// uniqueness backstop. Exported so tests can re-run it after they truncate
// the counter table.
export async function bootstrapAppointmentSafety(): Promise<void> {
  try {
    await pool.query(`ALTER TABLE opd_appointments ADD COLUMN IF NOT EXISTS referral_partner_id INT`);
    // Null out orphan rows so ADD CONSTRAINT below can succeed, then install
    // an FK so a direct INSERT cannot bypass the route-handler check.
    await pool.query(`
      UPDATE opd_appointments
         SET referral_partner_id = NULL
       WHERE referral_partner_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM referral_partners rp WHERE rp.id = opd_appointments.referral_partner_id
         )
    `);
    await pool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'opd_appointments_referral_partner_fk'
        ) THEN
          ALTER TABLE opd_appointments
            ADD CONSTRAINT opd_appointments_referral_partner_fk
            FOREIGN KEY (referral_partner_id) REFERENCES referral_partners(id)
            ON DELETE SET NULL;
        END IF;
      END $$
    `);
  } catch (err: any) {
    console.error("[opd-appointments] referral_partner_id FK setup failed:", {
      code: err?.code, message: err?.message, detail: err?.detail
    });
  }

  // Per-branch, per-year counter used to allocate predictable, dense
  // appointment numbers without sharing a global sequence across branches.
  // Incrementing the counter inside the booking transaction keeps allocation
  // race-safe (the row lock taken by INSERT ... ON CONFLICT ... DO UPDATE
  // serializes concurrent bookings for the same branch+year).
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS opd_appointment_branch_counters (
        branch_id INT NOT NULL,
        year INT NOT NULL,
        last_seq BIGINT NOT NULL DEFAULT 0,
        PRIMARY KEY (branch_id, year)
      )
    `);
  } catch (err: any) {
    console.error("[opd-appointments] failed to create opd_appointment_branch_counters:", err?.message);
    return; // backfill below depends on the table existing
  }

  // Backfill the counter from existing opd_appointments so a deployment
  // against a database that already used the legacy global appointment_seq
  // does not regenerate numbers that already exist (the appointment_number
  // column has a UNIQUE constraint, so a collision would manifest as a 23505
  // and the failed transaction would rollback the counter increment, looping
  // forever on the same value). Idempotent: ON CONFLICT keeps the GREATER of
  // the existing counter and the observed max so re-running is a no-op.
  //
  // The appointment_number format is APT/<year>/<branch_code>/<7-digit-seq>.
  // We parse the year from the number itself (not created_at) so a number
  // assigned just before a year boundary still maps to its embedded year.
  try {
    await pool.query(`
      INSERT INTO opd_appointment_branch_counters (branch_id, year, last_seq)
      SELECT
        branch_id,
        CAST(SUBSTRING(appointment_number FROM '^APT/(\\d{4})/') AS INT) AS yr,
        MAX(CAST(SUBSTRING(appointment_number FROM '/([0-9]+)$') AS BIGINT)) AS max_seq
      FROM opd_appointments
      WHERE appointment_number ~ '^APT/[0-9]{4}/.+/[0-9]+$'
      GROUP BY branch_id, CAST(SUBSTRING(appointment_number FROM '^APT/(\\d{4})/') AS INT)
      ON CONFLICT (branch_id, year)
      DO UPDATE SET last_seq = GREATEST(
        opd_appointment_branch_counters.last_seq,
        EXCLUDED.last_seq
      )
    `);
  } catch (err: any) {
    console.error("[opd-appointments] counter backfill failed:", err?.message);
  }

  // Hard guarantee that two active appointments for the same doctor on the
  // same date cannot share a token number. The advisory lock in the book/
  // reschedule handlers already prevents this in practice; this partial
  // unique index is a defensive backstop that surfaces 23505 if the lock
  // ever fails to engage (e.g. a future code path forgets it).
  //
  // We log creation failure loudly (instead of swallowing) so an existing
  // duplicate active token in the DB — which would block index creation —
  // is visible in the operator's logs and can be cleaned up.
  try {
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uniq_opd_apt_doctor_date_token
      ON opd_appointments (doctor_id, appointment_date, token_number)
      WHERE status NOT IN ('cancelled', 'rescheduled')
    `);
  } catch (err: any) {
    console.error(
      "[opd-appointments] failed to create uniq_opd_apt_doctor_date_token; " +
      "an existing duplicate active token likely needs to be reconciled:",
      { code: err?.code, message: err?.message, detail: err?.detail }
    );
  }
}

// Bootstrap runs at module load. The booking handlers AWAIT this promise
// before touching opd_appointment_branch_counters so a booking request that
// arrives during cold start cannot hit "relation does not exist". Callers
// should `await ensureAppointmentSafetyReady()` once at the top of the
// transaction.
let bootstrapPromise: Promise<void> | null = null;
export function ensureAppointmentSafetyReady(): Promise<void> {
  if (!bootstrapPromise) bootstrapPromise = bootstrapAppointmentSafety();
  return bootstrapPromise;
}
ensureAppointmentSafetyReady();

async function generateAppointmentNumber(client: any, branchId: number): Promise<string> {
  const year = new Date().getFullYear();
  const branchRes = await client.query("SELECT code FROM auth_branches WHERE id = $1", [branchId]);
  const branchCode = branchRes.rows[0]?.code || "GEN";
  const seqRes = await client.query(
    `INSERT INTO opd_appointment_branch_counters (branch_id, year, last_seq)
     VALUES ($1, $2, 1)
     ON CONFLICT (branch_id, year)
     DO UPDATE SET last_seq = opd_appointment_branch_counters.last_seq + 1
     RETURNING last_seq`,
    [branchId, year]
  );
  const seq = seqRes.rows[0].last_seq.toString().padStart(7, "0");
  return `APT/${year}/${branchCode}/${seq}`;
}

async function getNextTokenNumber(doctorId: number, appointmentDate: string): Promise<number> {
  const r = await pool.query(
    `SELECT COALESCE(MAX(token_number), 0) + 1 as next_token 
     FROM opd_appointments 
     WHERE doctor_id = $1 AND appointment_date = $2 AND status NOT IN ('cancelled','rescheduled')`,
    [doctorId, appointmentDate]
  );
  return r.rows[0].next_token;
}

router.get("/opd/doctors/list", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { department_id, branch_id } = req.query;
    let conditions = ["d.is_available = true"];
    let params: any[] = [];
    let pIdx = 1;

    if (department_id) {
      conditions.push(`d.department_id = $${pIdx}`);
      params.push(department_id);
      pIdx++;
    }

    const r = await pool.query(
      `SELECT d.id, d.first_name, d.last_name, d.specialization, d.department_id,
              d.phone, d.email, d.license_number,
              dep.name as department_name
       FROM doctors d
       LEFT JOIN departments dep ON d.department_id = dep.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY d.first_name, d.last_name`,
      params
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/doctors/schedules", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { doctor_id, branch_id: qBranch, day_of_week } = req.query;
    const bf = branchFilter(req, "s", 1);
    let conditions = [bf.clause, "s.is_active = true"];
    let params = [...bf.params];
    let pIdx = bf.nextParam;

    if (doctor_id) {
      conditions.push(`s.doctor_id = $${pIdx}`);
      params.push(doctor_id);
      pIdx++;
    }
    if (day_of_week !== undefined) {
      conditions.push(`s.day_of_week = $${pIdx}`);
      params.push(day_of_week);
      pIdx++;
    }

    const r = await pool.query(
      `SELECT s.*, 
              d.first_name as doctor_first_name, d.last_name as doctor_last_name, 
              d.specialization, dep.name as department_name
       FROM doctor_opd_schedules s
       JOIN doctors d ON s.doctor_id = d.id
       LEFT JOIN departments dep ON s.department_id = dep.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY s.doctor_id, s.day_of_week, s.slot_start`,
      params
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/doctors/schedules", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end,
            slot_duration_min, max_patients_per_slot, consultation_room, consultation_fees,
            effective_from, effective_to } = req.body;

    if (!doctor_id || day_of_week === undefined || !slot_start || !slot_end) {
      res.status(400).json({ error: "Missing required: doctor_id, day_of_week, slot_start, slot_end" });
      return;
    }

    if (day_of_week < 0 || day_of_week > 6) {
      res.status(400).json({ error: "day_of_week must be 0 (Sunday) to 6 (Saturday)" });
      return;
    }

    const bId = getUserBranchId(req, res, branch_id); if (bId === null) return;

    const r = await pool.query(
      `INSERT INTO doctor_opd_schedules 
       (doctor_id, branch_id, department_id, day_of_week, slot_start, slot_end,
        slot_duration_min, max_patients_per_slot, consultation_room, consultation_fees,
        effective_from, effective_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (doctor_id, branch_id, day_of_week, slot_start) 
       DO UPDATE SET slot_end = $6, slot_duration_min = $7, max_patients_per_slot = $8,
                     consultation_room = $9, consultation_fees = $10, 
                     effective_from = $11, effective_to = $12,
                     is_active = true, updated_at = NOW()
       RETURNING *`,
      [
        doctor_id, bId, department_id || null, day_of_week, slot_start, slot_end,
        slot_duration_min || 15, max_patients_per_slot || 1, consultation_room || null,
        consultation_fees || 0, effective_from || null, effective_to || null
      ]
    );
    res.status(201).json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/doctors/schedules/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const bId = getUserBranchId(req, res); if (bId === null) return;

    if (!isAdmin(req)) {
      const check = await pool.query("SELECT branch_id FROM doctor_opd_schedules WHERE id = $1", [id]);
      if (!check.rows[0]) { res.status(404).json({ error: "Schedule not found" }); return; }
      if (check.rows[0].branch_id !== bId) { res.status(403).json({ error: "Access denied" }); return; }
    }

    const allowed = ["slot_start", "slot_end", "slot_duration_min", "max_patients_per_slot",
                     "consultation_room", "consultation_fees", "is_active", "effective_from", "effective_to"];
    const sets: string[] = [];
    const params: any[] = [];
    let idx = 1;

    for (const key of allowed) {
      if (req.body[key] !== undefined) {
        sets.push(`${key} = $${idx}`);
        params.push(req.body[key]);
        idx++;
      }
    }
    if (sets.length === 0) { res.status(400).json({ error: "No valid fields" }); return; }
    sets.push("updated_at = NOW()");
    params.push(id);

    const r = await pool.query(
      `UPDATE doctor_opd_schedules SET ${sets.join(", ")} WHERE id = $${idx} RETURNING *`,
      params
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Schedule not found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.delete("/opd/doctors/schedules/:id", requireAuth, requireRbac("opd",null,null,"void"), async (req: Request, res: Response) => {
  try {
    const bId = getUserBranchId(req, res); if (bId === null) return;
    if (!isAdmin(req)) {
      const check = await pool.query("SELECT branch_id FROM doctor_opd_schedules WHERE id = $1", [req.params.id]);
      if (!check.rows[0]) { res.status(404).json({ error: "Schedule not found" }); return; }
      if (check.rows[0].branch_id !== bId) { res.status(403).json({ error: "Access denied" }); return; }
    }

    const r = await pool.query(
      "UPDATE doctor_opd_schedules SET is_active = false, updated_at = NOW() WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Schedule not found" }); return; }
    res.json({ message: "Schedule deactivated" });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/doctors/:doctorId/availability", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { doctorId } = req.params;
    const { date } = req.query as { date: string };
    if (!date) { res.status(400).json({ error: "date query param required (YYYY-MM-DD)" }); return; }

    const targetDate = new Date(date);
    if (isNaN(targetDate.getTime())) { res.status(400).json({ error: "Invalid date format" }); return; }
    const dayOfWeek = targetDate.getDay();

    const u = (req as any).user;
    const bf = branchFilter(req, "s", 3);

    const schedules = await pool.query(
      `SELECT s.*, d.first_name as doctor_first_name, d.last_name as doctor_last_name, d.specialization
       FROM doctor_opd_schedules s
       JOIN doctors d ON s.doctor_id = d.id
       WHERE s.doctor_id = $1 AND s.day_of_week = $2 AND s.is_active = true AND ${bf.clause}
         AND (s.effective_from IS NULL OR s.effective_from <= $${bf.nextParam})
         AND (s.effective_to IS NULL OR s.effective_to >= $${bf.nextParam})
       ORDER BY s.slot_start`,
      [doctorId, dayOfWeek, ...bf.params, date]
    );

    if (schedules.rows.length === 0) {
      res.json({ doctor_id: parseInt(String(doctorId)), date, slots: [], message: "No schedule for this day" });
      return;
    }

    const leaves = await pool.query(
      `SELECT * FROM doctor_leaves_blocks 
       WHERE doctor_id = $1 AND block_date = $2 AND status = 'approved'`,
      [doctorId, date]
    );

    const isFullDayLeave = leaves.rows.some(l => l.is_full_day);
    if (isFullDayLeave) {
      const leaveInfo = leaves.rows.find(l => l.is_full_day);
      res.json({
        doctor_id: parseInt(String(doctorId)), date, slots: [],
        message: `Doctor on ${leaveInfo?.block_type || 'leave'}: ${leaveInfo?.reason || 'Unavailable'}`
      });
      return;
    }

    const booked = await pool.query(
      `SELECT slot_start, slot_end, COUNT(*) as cnt 
       FROM opd_appointments 
       WHERE doctor_id = $1 AND appointment_date = $2 AND status NOT IN ('cancelled','rescheduled','no_show')
       GROUP BY slot_start, slot_end`,
      [doctorId, date]
    );
    const bookedMap = new Map<string, number>();
    for (const b of booked.rows) {
      bookedMap.set(b.slot_start, parseInt(b.cnt));
    }

    const blockedRanges = leaves.rows
      .filter(l => !l.is_full_day && l.block_start && l.block_end)
      .map(l => ({ start: l.block_start, end: l.block_end }));

    const allSlots: any[] = [];
    for (const sched of schedules.rows) {
      const slotDuration = sched.slot_duration_min;
      const maxPerSlot = sched.max_patients_per_slot;
      const startParts = sched.slot_start.split(":").map(Number);
      const endParts = sched.slot_end.split(":").map(Number);
      let currentMin = startParts[0] * 60 + startParts[1];
      const endMin = endParts[0] * 60 + endParts[1];

      while (currentMin + slotDuration <= endMin) {
        const slotStartStr = `${Math.floor(currentMin / 60).toString().padStart(2, "0")}:${(currentMin % 60).toString().padStart(2, "0")}:00`;
        const slotEndMin = currentMin + slotDuration;
        const slotEndStr = `${Math.floor(slotEndMin / 60).toString().padStart(2, "0")}:${(slotEndMin % 60).toString().padStart(2, "0")}:00`;

        const isBlocked = blockedRanges.some(br => {
          const brStart = br.start.split(":").map(Number);
          const brEnd = br.end.split(":").map(Number);
          const brStartMin = brStart[0] * 60 + brStart[1];
          const brEndMin = brEnd[0] * 60 + brEnd[1];
          return currentMin < brEndMin && slotEndMin > brStartMin;
        });

        const bookedCount = bookedMap.get(slotStartStr) || 0;
        const available = !isBlocked && bookedCount < maxPerSlot;

        allSlots.push({
          slot_start: slotStartStr,
          slot_end: slotEndStr,
          booked_count: bookedCount,
          max_patients: maxPerSlot,
          available,
          blocked: isBlocked,
          consultation_room: sched.consultation_room,
          consultation_fees: sched.consultation_fees,
          schedule_id: sched.id
        });

        currentMin += slotDuration;
      }
    }

    res.json({
      doctor_id: parseInt(String(doctorId)),
      date,
      doctor_name: schedules.rows[0] ? `${schedules.rows[0].doctor_first_name} ${schedules.rows[0].doctor_last_name}` : "",
      specialization: schedules.rows[0]?.specialization || "",
      total_slots: allSlots.length,
      available_slots: allSlots.filter(s => s.available).length,
      slots: allSlots
    });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/doctors/leaves", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { doctor_id, from_date, to_date, status: qs } = req.query as Record<string, string>;
    const bf = branchFilter(req, "l", 1);
    let conditions = [bf.clause];
    let params = [...bf.params];
    let pIdx = bf.nextParam;

    if (doctor_id) {
      conditions.push(`l.doctor_id = $${pIdx}`); params.push(doctor_id); pIdx++;
    }
    if (from_date) {
      conditions.push(`l.block_date >= $${pIdx}`); params.push(from_date); pIdx++;
    }
    if (to_date) {
      conditions.push(`l.block_date <= $${pIdx}`); params.push(to_date); pIdx++;
    }
    if (qs) {
      conditions.push(`l.status = $${pIdx}`); params.push(qs); pIdx++;
    }

    const r = await pool.query(
      `SELECT l.*, d.first_name as doctor_first_name, d.last_name as doctor_last_name, d.specialization
       FROM doctor_leaves_blocks l
       JOIN doctors d ON l.doctor_id = d.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY l.block_date DESC`,
      params
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/doctors/leaves", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { doctor_id, branch_id, block_date, block_start, block_end,
            block_type, reason, is_full_day } = req.body;

    if (!doctor_id || !block_date) {
      res.status(400).json({ error: "Missing required: doctor_id, block_date" });
      return;
    }

    const u = (req as any).user;
    const bId = getUserBranchId(req, res, branch_id); if (bId === null) return;
    const fullDay = is_full_day !== false;

    const r = await pool.query(
      `INSERT INTO doctor_leaves_blocks 
       (doctor_id, branch_id, block_date, block_start, block_end, block_type, reason, is_full_day, approved_by, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'approved')
       RETURNING *`,
      [
        doctor_id, bId, block_date,
        fullDay ? null : (block_start || null),
        fullDay ? null : (block_end || null),
        block_type || "leave", reason || null, fullDay, u?.userId || null
      ]
    );
    res.status(201).json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.delete("/opd/doctors/leaves/:id", requireAuth, requireRbac("opd",null,null,"void"), async (req: Request, res: Response) => {
  try {
    const bId = getUserBranchId(req, res); if (bId === null) return;
    if (!isAdmin(req)) {
      const check = await pool.query("SELECT branch_id FROM doctor_leaves_blocks WHERE id = $1", [req.params.id]);
      if (!check.rows[0]) { res.status(404).json({ error: "Leave not found" }); return; }
      if (check.rows[0].branch_id !== bId) { res.status(403).json({ error: "Access denied" }); return; }
    }

    const r = await pool.query(
      "UPDATE doctor_leaves_blocks SET status = 'cancelled' WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Leave not found" }); return; }
    res.json({ message: "Leave cancelled" });
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/appointments/book", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { patient_id, doctor_id, branch_id, department_id,
            appointment_date, slot_start, slot_end,
            appointment_type, booking_source, priority, notes,
            consultation_fees, referral_partner_id } = req.body;

    if (!patient_id || !doctor_id || !appointment_date || !slot_start || !slot_end) {
      res.status(400).json({ error: "Missing required: patient_id, doctor_id, appointment_date, slot_start, slot_end" });
      return;
    }

    const patientCheck = await pool.query("SELECT id, uhid, first_name, last_name FROM patients WHERE id = $1 AND is_active = true", [patient_id]);
    if (!patientCheck.rows[0]) { res.status(404).json({ error: "Patient not found" }); return; }

    const doctorCheck = await pool.query("SELECT id, first_name, last_name FROM doctors WHERE id = $1 AND is_available = true", [doctor_id]);
    if (!doctorCheck.rows[0]) { res.status(404).json({ error: "Doctor not found or unavailable" }); return; }

    const u = (req as any).user;
    const bId = getUserBranchId(req, res, branch_id); if (bId === null) return;

    // Validate referral partner up-front so the booking is rejected (not silently
    // skipped) when the referenced partner does not exist or is inactive.
    if (referral_partner_id != null) {
      const refCheck = await pool.query(
        "SELECT id, is_active FROM referral_partners WHERE id = $1",
        [referral_partner_id]
      );
      if (!refCheck.rows[0]) {
        res.status(404).json({ error: "Referral partner not found", field: "referral_partner_id" });
        return;
      }
      if (refCheck.rows[0].is_active === false) {
        res.status(400).json({ error: "Referral partner is inactive", field: "referral_partner_id" });
        return;
      }
    }

    // Wait for the per-branch counter table + token unique index to be in
    // place before we touch them. ensureAppointmentSafetyReady() resolves
    // immediately on subsequent calls.
    await ensureAppointmentSafetyReady();

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Serialize concurrent bookings against the same doctor+date so that
      // BOTH the slot capacity check AND the token-number allocation are
      // race-free, even when no rows yet exist for the slot (a plain
      // `SELECT ... FOR UPDATE` would lock nothing in that case). The lock
      // key intentionally excludes slot_start: token numbers are scoped per
      // doctor+date (across all slots), so two concurrent bookings for the
      // same doctor/date in *different* slots must also be serialized to
      // prevent them from both computing the same MAX(token)+1. Advisory
      // locks are released automatically at COMMIT/ROLLBACK.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1::text || '|' || $2::text))",
        [String(doctor_id), String(appointment_date)]
      );

      const leaveCheck = await client.query(
        `SELECT id FROM doctor_leaves_blocks 
         WHERE doctor_id = $1 AND block_date = $2 AND status = 'approved'
         AND (is_full_day = true OR ($3::time >= block_start AND $3::time < block_end))`,
        [doctor_id, appointment_date, slot_start]
      );
      if (leaveCheck.rows.length > 0) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Doctor is on leave/blocked for this time slot" });
        return;
      }

      const schedCheck = await client.query(
        `SELECT max_patients_per_slot FROM doctor_opd_schedules 
         WHERE doctor_id = $1 AND day_of_week = EXTRACT(DOW FROM $2::date) 
         AND slot_start <= $3::time AND slot_end >= $4::time AND is_active = true
         LIMIT 1`,
        [doctor_id, appointment_date, slot_start, slot_end]
      );
      const maxPerSlot = schedCheck.rows[0]?.max_patients_per_slot || 1;

      await client.query(
        `SELECT id FROM opd_appointments 
         WHERE doctor_id = $1 AND appointment_date = $2 AND slot_start = $3 
         AND status NOT IN ('cancelled','rescheduled','no_show')
         FOR UPDATE`,
        [doctor_id, appointment_date, slot_start]
      );
      const bookedCount = await client.query(
        `SELECT COUNT(*) as cnt FROM opd_appointments 
         WHERE doctor_id = $1 AND appointment_date = $2 AND slot_start = $3 
         AND status NOT IN ('cancelled','rescheduled','no_show')`,
        [doctor_id, appointment_date, slot_start]
      );
      if (parseInt(bookedCount.rows[0].cnt) >= maxPerSlot) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Slot is fully booked" });
        return;
      }

      const existingApt = await client.query(
        `SELECT id, appointment_number FROM opd_appointments 
         WHERE patient_id = $1 AND doctor_id = $2 AND appointment_date = $3 
         AND status NOT IN ('cancelled','rescheduled','no_show','completed')`,
        [patient_id, doctor_id, appointment_date]
      );
      if (existingApt.rows.length > 0) {
        await client.query("ROLLBACK");
        res.status(409).json({
          error: "Patient already has an active appointment with this doctor on this date",
          existing: existingApt.rows[0]
        });
        return;
      }

      const aptNumber = await generateAppointmentNumber(client, bId);
      const tokenRes = await client.query(
        `SELECT COALESCE(MAX(token_number), 0) + 1 as next_token 
         FROM opd_appointments 
         WHERE doctor_id = $1 AND appointment_date = $2 AND status NOT IN ('cancelled','rescheduled')`,
        [doctor_id, appointment_date]
      );
      const tokenNumber = tokenRes.rows[0].next_token;

      const r = await client.query(
        `INSERT INTO opd_appointments
         (appointment_number, patient_id, doctor_id, branch_id, department_id,
          appointment_date, slot_start, slot_end, appointment_type, booking_source,
          status, priority, notes, booked_by, consultation_fees, token_number, referral_partner_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'booked',$11,$12,$13,$14,$15,$16)
         RETURNING *`,
        [
          aptNumber, patient_id, doctor_id, bId, department_id || null,
          appointment_date, slot_start, slot_end,
          appointment_type || "new", booking_source || "walk_in",
          priority || "normal", notes || null, u?.userId || null,
          consultation_fees || 0, tokenNumber, referral_partner_id || null
        ]
      );

      await client.query("COMMIT");

      const apt = r.rows[0];
      const patient = patientCheck.rows[0];
      const doctor = doctorCheck.rows[0];

      // Best-effort: record an incoming referral transaction. Done AFTER the
      // appointment commit and on a separate connection so any failure here
      // (e.g. schema drift in referral_transactions) cannot abort the
      // appointment transaction or cause silent data loss.
      if (referral_partner_id) {
        try {
          const orgRes = await pool.query("SELECT org_id FROM auth_branches WHERE id = $1", [bId]);
          const orgId = orgRes.rows[0]?.org_id;
          if (orgId == null) {
            // Best-effort path: appointment is already committed. Log and skip
            // referral creation rather than returning a 4xx after commit.
            console.warn("[Appointment->Referral] skipped: branch has no org_id", { branch_id: bId, appointment_id: apt.id });
            throw new Error("missing_org_id");
          }
          const refNumRes = await pool.query(
            `SELECT COALESCE(MAX(CAST(SUBSTRING(referral_number FROM '[0-9]+$') AS INT)), 0) + 1 as next_num
             FROM referral_transactions WHERE referral_number ~ '[0-9]+$'`
          );
          const refNum = `REF/${new Date().getFullYear()}/${String(refNumRes.rows[0].next_num).padStart(6, '0')}`;
          await pool.query(
            `INSERT INTO referral_transactions
             (referral_number, org_id, branch_id, referral_direction, referred_by_partner_id,
              patient_id, appointment_id, referral_date, incentive_status, created_by)
             VALUES ($1, $2, $3, 'incoming', $4, $5, $6, $7, 'pending', $8)`,
            [refNum, orgId, bId, referral_partner_id, patient_id, apt.id,
             appointment_date, u?.userId || null]
          );
        } catch (refErr: any) {
          console.error("[Appointment->Referral] Failed to create referral transaction:", {
            appointment_id: apt.id, referral_partner_id, code: refErr?.code,
            message: refErr?.message, detail: refErr?.detail, stack: refErr?.stack
          });
        }
      }

      res.status(201).json({
        ...apt,
        patient_name: `${patient.first_name} ${patient.last_name}`,
        patient_uhid: patient.uhid,
        doctor_name: `${doctor.first_name} ${doctor.last_name}`
      });
    } catch (txErr: any) {
      try { await client.query("ROLLBACK"); } catch {}
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err: any) {
    console.error("[OPD Book] Error creating appointment:", {
      code: err?.code, message: err?.message, detail: err?.detail,
      constraint: err?.constraint, column: err?.column, table: err?.table,
      stack: err?.stack
    });
    const status = (err?.code === "23503" || err?.code === "23505" || err?.code === "23502"
      || err?.code === "22007" || err?.code === "22008" || err?.code === "22P02") ? 400 : 500;
    res.status(status).json({ error: sanitizeError(err) });
  }
});

router.get("/opd/appointments", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { date, doctor_id, status: qs, patient_id, from_date, to_date, branch_id } = req.query as Record<string, string>;

    // Honor an explicit branch_id query filter (the top branch switcher) for
    // org_admin / super_admin users — without this their scope is `null` and
    // bf.clause becomes "1=1", leaking every branch's appointments.
    const scope = resolveRequestBranchScope(req);
    let explicitBranchId: number | null = null;
    if (branch_id !== undefined && branch_id !== "") {
      const n = Number(branch_id);
      if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
        res.status(400).json({ error: "Invalid branch_id" }); return;
      }
      if (!isBranchAllowed(scope, n)) {
        res.status(403).json({ error: "Access to this branch is not permitted" }); return;
      }
      explicitBranchId = n;
    }

    const bf = branchFilter(req, "a", 1);
    let conditions = [bf.clause];
    let params = [...bf.params];
    let pIdx = bf.nextParam;

    if (explicitBranchId !== null) {
      conditions.push(`a.branch_id = $${pIdx}`); params.push(explicitBranchId); pIdx++;
    }

    if (date) {
      conditions.push(`a.appointment_date = $${pIdx}`); params.push(date); pIdx++;
    } else if (from_date && to_date) {
      conditions.push(`a.appointment_date BETWEEN $${pIdx} AND $${pIdx + 1}`);
      params.push(from_date, to_date); pIdx += 2;
    } else {
      conditions.push(`a.appointment_date = CURRENT_DATE`);
    }

    if (doctor_id) { conditions.push(`a.doctor_id = $${pIdx}`); params.push(doctor_id); pIdx++; }
    if (qs) { conditions.push(`a.status = $${pIdx}`); params.push(qs); pIdx++; }
    if (patient_id) { conditions.push(`a.patient_id = $${pIdx}`); params.push(patient_id); pIdx++; }

    const r = await pool.query(
      `SELECT a.*,
              p.first_name as patient_first_name, p.last_name as patient_last_name, p.uhid, p.phone as patient_phone,
              p.gender as patient_gender, p.date_of_birth as patient_dob,
              d.first_name as doctor_first_name, d.last_name as doctor_last_name, d.specialization,
              dep.name as department_name,
              rp.partner_name as referral_partner_name, rp.partner_type as referral_partner_type
       FROM opd_appointments a
       JOIN patients p ON a.patient_id = p.id
       JOIN doctors d ON a.doctor_id = d.id
       LEFT JOIN departments dep ON a.department_id = dep.id
       LEFT JOIN referral_partners rp ON a.referral_partner_id = rp.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY a.appointment_date, a.slot_start, a.token_number`,
      params
    );
    res.json(r.rows);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/appointments/stats", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { date, branch_id } = req.query as { date?: string; branch_id?: string };

    const scope = resolveRequestBranchScope(req);
    let explicitBranchId: number | null = null;
    if (branch_id !== undefined && branch_id !== "") {
      const n = Number(branch_id);
      if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
        res.status(400).json({ error: "Invalid branch_id" }); return;
      }
      if (!isBranchAllowed(scope, n)) {
        res.status(403).json({ error: "Access to this branch is not permitted" }); return;
      }
      explicitBranchId = n;
    }

    const params: any[] = [];
    let pIdx = 1;
    const dateClause = date ? `a.appointment_date = $${pIdx++}` : `a.appointment_date = CURRENT_DATE`;
    if (date) params.push(date);

    const bf = branchFilter(req, "a", pIdx);
    params.push(...bf.params);
    pIdx = bf.nextParam;

    let extra = "";
    if (explicitBranchId !== null) {
      extra = ` AND a.branch_id = $${pIdx}`;
      params.push(explicitBranchId);
      pIdx++;
    }

    const r = await pool.query(
      `SELECT 
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE a.status = 'booked') as booked,
        COUNT(*) FILTER (WHERE a.status = 'confirmed') as confirmed,
        COUNT(*) FILTER (WHERE a.status = 'checked_in') as checked_in,
        COUNT(*) FILTER (WHERE a.status = 'in_progress') as in_progress,
        COUNT(*) FILTER (WHERE a.status = 'completed') as completed,
        COUNT(*) FILTER (WHERE a.status = 'cancelled') as cancelled,
        COUNT(*) FILTER (WHERE a.status = 'no_show') as no_show
       FROM opd_appointments a
       WHERE ${dateClause} AND ${bf.clause}${extra}`,
      params
    );
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.get("/opd/appointments/:id", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const bf = branchFilter(req, "a", 2);
    const r = await pool.query(
      `SELECT a.*,
              p.first_name as patient_first_name, p.last_name as patient_last_name, p.uhid, p.phone as patient_phone,
              p.gender as patient_gender, p.date_of_birth as patient_dob, p.blood_group,
              p.known_allergies, p.chronic_conditions, p.email as patient_email,
              d.first_name as doctor_first_name, d.last_name as doctor_last_name, d.specialization,
              dep.name as department_name
       FROM opd_appointments a
       JOIN patients p ON a.patient_id = p.id
       JOIN doctors d ON a.doctor_id = d.id
       LEFT JOIN departments dep ON a.department_id = dep.id
       WHERE a.id = $1 AND ${bf.clause}`,
      [id, ...bf.params]
    );
    if (!r.rows[0]) { res.status(404).json({ error: "Appointment not found" }); return; }
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.patch("/opd/appointments/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, cancel_reason, notes, priority } = req.body;
    const u = (req as any).user;

    const existing = await pool.query("SELECT * FROM opd_appointments WHERE id = $1", [id]);
    if (!existing.rows[0]) { res.status(404).json({ error: "Appointment not found" }); return; }

    const apt = existing.rows[0];

    if (u && u.role !== "org_admin" && u.role !== "super_admin" && u.branchId && apt.branch_id !== u.branchId) {
      res.status(403).json({ error: "Access denied: appointment belongs to a different branch" });
      return;
    }

    const validTransitions: Record<string, string[]> = {
      booked: ["confirmed", "checked_in", "cancelled", "no_show", "rescheduled"],
      confirmed: ["checked_in", "cancelled", "no_show", "rescheduled"],
      checked_in: ["in_progress", "cancelled"],
      in_progress: ["completed"],
      completed: [],
      cancelled: [],
      no_show: [],
      rescheduled: []
    };

    const sets: string[] = [];
    const params: any[] = [];
    let idx = 1;

    if (status) {
      const allowed = validTransitions[apt.status] || [];
      if (!allowed.includes(status)) {
        res.status(400).json({ error: `Cannot transition from '${apt.status}' to '${status}'` });
        return;
      }
      sets.push(`status = $${idx}`); params.push(status); idx++;

      if (status === "checked_in") {
        sets.push(`check_in_time = NOW()`);
      }
      if (status === "cancelled") {
        sets.push(`cancelled_by = $${idx}`); params.push(u?.userId); idx++;
        if (cancel_reason) {
          sets.push(`cancel_reason = $${idx}`); params.push(cancel_reason); idx++;
        }
      }
    }

    if (notes !== undefined) { sets.push(`notes = $${idx}`); params.push(notes); idx++; }
    if (priority) { sets.push(`priority = $${idx}`); params.push(priority); idx++; }

    if (sets.length === 0) { res.status(400).json({ error: "No valid fields" }); return; }
    sets.push("updated_at = NOW()");
    params.push(id);

    const r = await pool.query(
      `UPDATE opd_appointments SET ${sets.join(", ")} WHERE id = $${idx} RETURNING *`,
      params
    );
    res.json(r.rows[0]);
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

router.post("/opd/appointments/:id/reschedule", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { appointment_date, slot_start, slot_end, doctor_id: newDoctorId } = req.body;

    if (!appointment_date || !slot_start || !slot_end) {
      res.status(400).json({ error: "Missing required: appointment_date, slot_start, slot_end" });
      return;
    }

    const existing = await pool.query("SELECT * FROM opd_appointments WHERE id = $1", [id]);
    if (!existing.rows[0]) { res.status(404).json({ error: "Appointment not found" }); return; }
    const old = existing.rows[0];

    if (!isAdmin(req)) {
      const bId = getUserBranchId(req, res); if (bId === null) return;
      if (old.branch_id !== bId) { res.status(403).json({ error: "Access denied" }); return; }
    }

    if (!["booked", "confirmed"].includes(old.status)) {
      res.status(400).json({ error: `Cannot reschedule appointment with status '${old.status}'` });
      return;
    }

    const u = (req as any).user;
    const doctorId = newDoctorId || old.doctor_id;

    // See POST /book — wait for the per-branch counter table + token unique
    // index to be in place before touching them.
    await ensureAppointmentSafetyReady();

    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Same race-free guard as POST /book — serialize concurrent reschedules
      // for the same doctor+date so capacity check and token allocation cannot
      // race. See the comment in /book for why slot_start is intentionally
      // excluded from the lock key.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1::text || '|' || $2::text))",
        [String(doctorId), String(appointment_date)]
      );

      // Re-lock the SOURCE appointment and re-check its status under the row
      // lock. The status read at the top of the handler happened outside the
      // transaction, so two concurrent reschedules of the same source could
      // both pass it and each create a new appointment (double-booking the
      // patient). Locking the source row here serializes them: the first to
      // commit flips status to 'rescheduled', the second sees the new status
      // and bails out with a clean 409.
      const lockedSource = await client.query(
        "SELECT status FROM opd_appointments WHERE id = $1 FOR UPDATE",
        [id]
      );
      if (!lockedSource.rows[0]) {
        await client.query("ROLLBACK");
        res.status(404).json({ error: "Appointment not found" });
        return;
      }
      if (!["booked", "confirmed"].includes(lockedSource.rows[0].status)) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Appointment is no longer in a reschedulable state" });
        return;
      }

      await client.query(
        `SELECT id FROM opd_appointments 
         WHERE doctor_id = $1 AND appointment_date = $2 AND slot_start = $3 
         AND status NOT IN ('cancelled','rescheduled','no_show')
         FOR UPDATE`,
        [doctorId, appointment_date, slot_start]
      );
      const bookedCount = await client.query(
        `SELECT COUNT(*) as cnt FROM opd_appointments 
         WHERE doctor_id = $1 AND appointment_date = $2 AND slot_start = $3 
         AND status NOT IN ('cancelled','rescheduled','no_show')`,
        [doctorId, appointment_date, slot_start]
      );
      const schedCheck = await client.query(
        `SELECT max_patients_per_slot FROM doctor_opd_schedules 
         WHERE doctor_id = $1 AND day_of_week = EXTRACT(DOW FROM $2::date) 
         AND slot_start <= $3::time AND slot_end >= $4::time AND is_active = true
         LIMIT 1`,
        [doctorId, appointment_date, slot_start, slot_end]
      );
      const maxPerSlot = schedCheck.rows[0]?.max_patients_per_slot || 1;
      if (parseInt(bookedCount.rows[0].cnt) >= maxPerSlot) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Target slot is fully booked" });
        return;
      }

      const aptNumber = await generateAppointmentNumber(client, old.branch_id);
      const tokenRes = await client.query(
        `SELECT COALESCE(MAX(token_number), 0) + 1 as next_token 
         FROM opd_appointments 
         WHERE doctor_id = $1 AND appointment_date = $2 AND status NOT IN ('cancelled','rescheduled')`,
        [doctorId, appointment_date]
      );
      const tokenNumber = tokenRes.rows[0].next_token;

      const newApt = await client.query(
        `INSERT INTO opd_appointments
         (appointment_number, patient_id, doctor_id, branch_id, department_id,
          appointment_date, slot_start, slot_end, appointment_type, booking_source,
          status, priority, notes, booked_by, consultation_fees, token_number, rescheduled_from)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'booked',$11,$12,$13,$14,$15,$16)
         RETURNING *`,
        [
          aptNumber, old.patient_id, doctorId, old.branch_id, old.department_id,
          appointment_date, slot_start, slot_end, old.appointment_type, old.booking_source,
          old.priority, old.notes, u?.userId || null, old.consultation_fees, tokenNumber, old.id
        ]
      );

      await client.query(
        "UPDATE opd_appointments SET status = 'rescheduled', updated_at = NOW() WHERE id = $1",
        [id]
      );

      await client.query("COMMIT");
      res.status(201).json(newApt.rows[0]);
    } catch (txErr: any) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }
  } catch (err: any) { res.status(500).json({ error: sanitizeError(err) }); }
});

export default router;
