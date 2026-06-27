/**
 * Patient-facing portal routes.
 *
 * All routes use `requireStaffOrPatientPortal` so both staff (acting on
 * behalf) and patients (self-service via the mobile app) can call them.
 * Patient callers are IDOR-guarded: every query is pinned to their own
 * patient_id regardless of any query/body parameter.
 */
import { Router, type IRouter } from "express";
import { z } from "zod";
import { eq, and, gte, sql, asc } from "drizzle-orm";
import {
  db,
  departmentsTable,
  doctorsTable,
  patientsTable,
  vcAppointmentsTable,
  paymentIntentsTable,
  pool,
} from "@workspace/db";
import { requireStaffOrPatientPortal } from "../middleware/patient-portal-auth";
import { createIntent, PaymentsNotConfiguredError } from "../services/payments/service";
import { listSlots } from "../services/vc/slots";
import { bookSlot, sendBookingConfirmedNotifications } from "../services/vc/appointments";

const router: IRouter = Router();

/** Extract the caller's patient_id from a portal or staff session. */
function getCallerPatientId(req: any): number | null {
  const u = req.user ?? {};
  const pid = Number(u.patientId ?? 0);
  return pid > 0 ? pid : null;
}

function getOrgId(req: any): number {
  return Number(req.user?.orgId ?? req.user?.org_id ?? 1);
}

function getBranchId(req: any): number | null {
  return req.user?.branchId ?? req.user?.branch_id ?? null;
}

// ───────────────────────────────────────────────────────────────────────────
// 1. Upcoming appointments (OPD + VC) for the patient
// ───────────────────────────────────────────────────────────────────────────

router.get(
  "/patient/appointments/upcoming",
  requireStaffOrPatientPortal,
  async (req, res): Promise<void> => {
    const patientId = getCallerPatientId(req);
    if (!patientId) {
      res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
      return;
    }
    const orgId = getOrgId(req);
    const today = new Date().toISOString().split("T")[0];

    // OPD appointments from today onward (raw SQL — opd_appointments is not Drizzle-mapped)
    const opdResult = await pool.query(
      `SELECT id, appointment_date as "appointmentDate", slot_start as "slotStart",
              slot_end as "slotEnd", status, token_number as "tokenNumber",
              appointment_number as "appointmentNumber", department_id as "departmentId",
              doctor_id as "doctorId", branch_id as "branchId", notes, priority, created_at as "createdAt"
       FROM opd_appointments
       WHERE patient_id = $1 AND org_id = $2
         AND appointment_date >= $3
         AND status NOT IN ('cancelled','rescheduled','no_show','completed')
       ORDER BY appointment_date, slot_start`,
      [patientId, orgId, today],
    );
    const opdRows = opdResult.rows.map((r) => ({ ...r, type: "opd" as const }));

    // VC appointments from today onward
    const vcRows = await db
      .select({
        id: vcAppointmentsTable.id,
        type: sql<string>`'vc'`,
        appointmentDate: sql<string>`DATE(${vcAppointmentsTable.scheduledAt})`,
        slotStart: sql<string>`TO_CHAR(${vcAppointmentsTable.scheduledAt}, 'HH24:MI')`,
        slotEnd: sql<string>`TO_CHAR(${vcAppointmentsTable.scheduledAt} + INTERVAL '30 minutes', 'HH24:MI')`,
        status: vcAppointmentsTable.status,
        tokenNumber: sql<null>`NULL`,
        appointmentNumber: sql<null>`NULL`,
        departmentId: sql<null>`NULL`,
        doctorId: vcAppointmentsTable.doctorId,
        branchId: vcAppointmentsTable.branchId,
        notes: vcAppointmentsTable.reasonText,
        priority: sql<null>`NULL`,
        createdAt: vcAppointmentsTable.createdAt,
      })
      .from(vcAppointmentsTable)
      .where(
        and(
          eq(vcAppointmentsTable.patientId, patientId),
          eq(vcAppointmentsTable.orgId, orgId),
          gte(sql`DATE(${vcAppointmentsTable.scheduledAt})`, today),
          sql`${vcAppointmentsTable.status} NOT IN ('cancelled','rescheduled','no_show','completed')`,
        ),
      )
      .orderBy(asc(vcAppointmentsTable.scheduledAt));

    // Hydrate doctor names
    const allDoctorIds = [...new Set([...opdRows.map((r) => r.doctorId), ...vcRows.map((r) => r.doctorId)].filter(Boolean))];
    let doctorMap = new Map<number, { firstName: string | null; lastName: string | null; specialization: string | null }>();
    if (allDoctorIds.length > 0) {
      const docs = await db
        .select({
          id: doctorsTable.id,
          firstName: doctorsTable.firstName,
          lastName: doctorsTable.lastName,
          specialization: doctorsTable.specialization,
        })
        .from(doctorsTable)
        .where(sql`${doctorsTable.id} IN (${sql.join(allDoctorIds.map((id) => sql`${id}`))})`);
      for (const d of docs) doctorMap.set(d.id, d);
    }

    const hydrate = (r: any) => ({
      ...r,
      doctorName: r.doctorId && doctorMap.has(r.doctorId)
        ? `${doctorMap.get(r.doctorId)?.firstName ?? ""} ${doctorMap.get(r.doctorId)?.lastName ?? ""}`.trim()
        : null,
      doctorSpecialization: r.doctorId && doctorMap.has(r.doctorId)
        ? doctorMap.get(r.doctorId)?.specialization ?? null
        : null,
    });

    res.json({
      opd: opdRows.map(hydrate),
      vc: vcRows.map(hydrate),
    });
  },
);

// ───────────────────────────────────────────────────────────────────────────
// 2. Patient self-book OPD
// ───────────────────────────────────────────────────────────────────────────

const bookOpdBody = z.object({
  doctorId: z.number().int().positive(),
  departmentId: z.number().int().positive().optional(),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), // YYYY-MM-DD
  slotStart: z.string().regex(/^\d{2}:\d{2}$/), // HH:MM
  slotEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  notes: z.string().max(500).optional(),
  priority: z.enum(["normal", "urgent", "emergency"]).default("normal"),
});

router.post(
  "/patient/appointments/opd",
  requireStaffOrPatientPortal,
  async (req, res): Promise<void> => {
    const parsed = bookOpdBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const patientId = getCallerPatientId(req);
    if (!patientId) {
      res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
      return;
    }
    const orgId = getOrgId(req);
    const branchId = getBranchId(req);
    const { doctorId, departmentId, appointmentDate, slotStart, notes, priority } = parsed.data;

    // Lookup patient (org-scoped)
    const [patient] = await db
      .select({ id: patientsTable.id, firstName: patientsTable.firstName, lastName: patientsTable.lastName })
      .from(patientsTable)
      .where(and(eq(patientsTable.id, patientId), eq(patientsTable.status, "active"), eq(patientsTable.orgId, orgId)))
      .limit(1);
    if (!patient) {
      res.status(404).json({ error: "Patient not found" });
      return;
    }

    // Lookup doctor (org-scoped)
    const [doctor] = await db
      .select({ id: doctorsTable.id, firstName: doctorsTable.firstName, lastName: doctorsTable.lastName })
      .from(doctorsTable)
      .where(and(eq(doctorsTable.id, doctorId), eq(doctorsTable.isAvailable, true), eq(doctorsTable.orgId, orgId)))
      .limit(1);
    if (!doctor) {
      res.status(404).json({ error: "Doctor not found or unavailable" });
      return;
    }

    // Compute slot_end if not provided (default 30min)
    let slotEnd = parsed.data.slotEnd;
    if (!slotEnd) {
      const [h, m] = slotStart.split(":").map(Number);
      const endMin = h * 60 + m + 30;
      const endH = Math.floor(endMin / 60);
      const endM = endMin % 60;
      slotEnd = `${String(endH).padStart(2, "0")}:${String(endM).padStart(2, "0")}`;
    }

    // Check doctor schedule (org/branch scoped)
    const dayOfWeek = new Date(appointmentDate).getDay();
    const schedCheck = await pool.query(
      `SELECT max_patients_per_slot FROM doctor_opd_schedules 
       WHERE doctor_id = $1 AND day_of_week = $2 
       AND slot_start <= $3::time AND slot_end >= $4::time AND is_active = true
       AND org_id = $5 AND (branch_id IS NULL OR branch_id = $6)
       LIMIT 1`,
      [doctorId, dayOfWeek, slotStart, slotEnd, orgId, branchId],
    );
    const maxPerSlot = schedCheck.rows[0]?.max_patients_per_slot || 1;

    // Check leave (org-scoped)
    const leaveCheck = await pool.query(
      `SELECT id FROM doctor_leaves_blocks 
       WHERE doctor_id = $1 AND block_date = $2 AND status = 'approved'
       AND (is_full_day = true OR ($3::time >= block_start AND $3::time < block_end))
       AND org_id = $4`,
      [doctorId, appointmentDate, slotStart, orgId],
    );
    if (leaveCheck.rows.length > 0) {
      res.status(409).json({ error: "Doctor is on leave/blocked for this time slot" });
      return;
    }

    // Check existing active appointment with same doctor on same date (org-scoped)
    const existingApt = await pool.query(
      `SELECT id FROM opd_appointments 
       WHERE patient_id = $1 AND doctor_id = $2 AND appointment_date = $3 
       AND org_id = $4
       AND status NOT IN ('cancelled','rescheduled','no_show','completed')`,
      [patientId, doctorId, appointmentDate, orgId],
    );
    if (existingApt.rows.length > 0) {
      res.status(409).json({ error: "Patient already has an active appointment with this doctor on this date" });
      return;
    }

    // Check slot capacity (org-scoped)
    const bookedCount = await pool.query(
      `SELECT COUNT(*) as cnt FROM opd_appointments 
       WHERE doctor_id = $1 AND appointment_date = $2 AND slot_start = $3 
       AND org_id = $4
       AND status NOT IN ('cancelled','rescheduled','no_show')`,
      [doctorId, appointmentDate, slotStart, orgId],
    );
    if (parseInt(bookedCount.rows[0].cnt) >= maxPerSlot) {
      res.status(409).json({ error: "Slot is fully booked" });
      return;
    }

    // Generate token + appointment number (org-scoped)
    const tokenRes = await pool.query(
      `SELECT COALESCE(MAX(token_number), 0) + 1 as next_token 
       FROM opd_appointments 
       WHERE doctor_id = $1 AND appointment_date = $2 AND org_id = $3`,
      [doctorId, appointmentDate, orgId],
    );
    const tokenNumber = tokenRes.rows[0].next_token;

    const aptNumberRes = await pool.query(
      `SELECT COALESCE(MAX(appointment_number), 0) + 1 as next_num 
       FROM opd_appointments 
       WHERE appointment_date = $1 AND org_id = $2`,
      [appointmentDate, orgId],
    );
    const aptNumber = aptNumberRes.rows[0].next_num;

    const insertRes = await pool.query(
      `INSERT INTO opd_appointments (
        patient_id, doctor_id, department_id, branch_id, org_id,
        appointment_date, slot_start, slot_end,
        status, token_number, appointment_number,
        priority, notes, booking_source, created_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      RETURNING *`,
      [
        patientId, doctorId, departmentId ?? null, branchId, orgId,
        appointmentDate, slotStart, slotEnd,
        "scheduled", tokenNumber, aptNumber,
        priority, notes ?? null, "patient_app", null,
      ],
    );

    res.status(201).json({ ok: true, appointment: insertRes.rows[0] });
  },
);

// ───────────────────────────────────────────────────────────────────────────
// 3. Public data: departments & doctors (no auth required for browsing)
// ───────────────────────────────────────────────────────────────────────────

router.get("/patient/departments", async (req, res): Promise<void> => {
  const orgId = Number(req.query.orgId) || 1;
  const rows = await db
    .select({ id: departmentsTable.id, name: departmentsTable.name, description: departmentsTable.description })
    .from(departmentsTable)
    .where(and(eq(departmentsTable.isActive, true), eq(departmentsTable.orgId, orgId)))
    .orderBy(asc(departmentsTable.name));
  res.json({ rows });
});

router.get("/patient/doctors", async (req, res): Promise<void> => {
  const orgId = Number(req.query.orgId) || 1;
  const departmentId = req.query.departmentId ? Number(req.query.departmentId) : undefined;
  const conditions: any[] = [eq(doctorsTable.isAvailable, true), eq(doctorsTable.orgId, orgId)];
  if (departmentId) conditions.push(eq(doctorsTable.departmentId, departmentId));

  const rows = await db
    .select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      specialization: doctorsTable.specialization,
      departmentId: doctorsTable.departmentId,
      departmentName: departmentsTable.name,
      phone: doctorsTable.phone,
      email: doctorsTable.email,
      isAvailable: doctorsTable.isAvailable,
    })
    .from(doctorsTable)
    .leftJoin(departmentsTable, eq(doctorsTable.departmentId, departmentsTable.id))
    .where(and(...conditions))
    .orderBy(asc(doctorsTable.firstName));
  res.json({ rows });
});

// ───────────────────────────────────────────────────────────────────────────
// 4. Available slots for a doctor on a date
// ───────────────────────────────────────────────────────────────────────────

router.get("/patient/slots", async (req, res): Promise<void> => {
  const orgId = Number(req.query.orgId) || 1;
  const doctorId = Number(req.query.doctorId);
  const date = String(req.query.date || "");
  if (!doctorId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "doctorId and date (YYYY-MM-DD) required" });
    return;
  }

  const dayOfWeek = new Date(date).getDay();

  // Get doctor's schedule for that day (org-scoped)
  const sched = await pool.query(
    `SELECT slot_start, slot_end, max_patients_per_slot 
     FROM doctor_opd_schedules 
     WHERE doctor_id = $1 AND day_of_week = $2 AND is_active = true
     AND org_id = $3
     ORDER BY slot_start`,
    [doctorId, dayOfWeek, orgId],
  );

  // Get leave blocks (org-scoped)
  const leaves = await pool.query(
    `SELECT block_start, block_end, is_full_day 
     FROM doctor_leaves_blocks 
     WHERE doctor_id = $1 AND block_date = $2 AND status = 'approved'
     AND org_id = $3`,
    [doctorId, date, orgId],
  );

  // Get booked counts per slot (org-scoped)
  const booked = await pool.query(
    `SELECT slot_start, COUNT(*) as cnt 
     FROM opd_appointments 
     WHERE doctor_id = $1 AND appointment_date = $2 AND org_id = $3
     AND status NOT IN ('cancelled','rescheduled','no_show')
     GROUP BY slot_start`,
    [doctorId, date, orgId],
  );
  const bookedMap = new Map(booked.rows.map((r) => [r.slot_start, parseInt(r.cnt)]));

  const leaveSet = new Set<string>();
  for (const l of leaves.rows) {
    if (l.is_full_day) {
      res.json({ slots: [] });
      return;
    }
    leaveSet.add(`${l.block_start}-${l.block_end}`);
  }

  const slots = sched.rows.map((s) => {
    const start = s.slot_start;
    const isBlocked = leaves.rows.some((l: any) => !l.is_full_day && start >= l.block_start && start < l.block_end);
    const bookedCount = bookedMap.get(start) || 0;
    const available = Math.max(0, s.max_patients_per_slot - bookedCount);
    return {
      start,
      end: s.slot_end,
      maxPatients: s.max_patients_per_slot,
      booked: bookedCount,
      available,
      isBlocked,
    };
  }).filter((s) => s.available > 0 && !s.isBlocked);

  res.json({ slots });
});

// ───────────────────────────────────────────────────────────────────────────
// 5. Create payment intent (for VC booking)
// ───────────────────────────────────────────────────────────────────────────

const paymentIntentBody = z.object({
  amount: z.number().int().positive(),
  currency: z.string().min(1).max(3).default("INR"),
  description: z.string().max(255).optional(),
  preferredGateway: z.string().optional(),
});

router.post(
  "/patient/payment-intents",
  requireStaffOrPatientPortal,
  async (req, res): Promise<void> => {
    const parsed = paymentIntentBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const patientId = getCallerPatientId(req);
    if (!patientId) {
      res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
      return;
    }
    const orgId = getOrgId(req);
    const branchId = getBranchId(req);

    try {
      const result = await createIntent({
        orgId,
        branchId,
        currency: parsed.data.currency.toUpperCase(),
        amount: parsed.data.amount,
        description: parsed.data.description,
        preferredGateway: parsed.data.preferredGateway as any,
        patientId,
        createdBy: req.user?.userId ?? undefined,
      });
      res.status(201).json({
        intentId: result.intent.id,
        gateway: result.intent.gateway,
        gatewayOrderId: result.intent.gatewayOrderId,
        publicKeyId: result.publicKeyId,
        checkoutUrl: result.checkoutUrl,
        amount: result.intent.amount,
        currency: result.intent.currency,
        status: result.intent.status,
      });
    } catch (e: unknown) {
      if (e instanceof PaymentsNotConfiguredError) {
        res.status(503).json({ error: e.message, code: e.code });
        return;
      }
      const msg = e instanceof Error ? e.message : String(e);
      req.log?.error?.({ err: e }, "patient createIntent failed");
      res.status(502).json({ error: `Gateway error: ${msg}` });
    }
  },
);

// ───────────────────────────────────────────────────────────────────────────
// 5b. Check payment intent status (patient-facing)
// ───────────────────────────────────────────────────────────────────────────

router.get(
  "/patient/payment-intents/:id",
  requireStaffOrPatientPortal,
  async (req, res): Promise<void> => {
    const patientId = getCallerPatientId(req);
    if (!patientId) {
      res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
      return;
    }
    const orgId = getOrgId(req);
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: "Invalid intent id" });
      return;
    }
    const [row] = await db
      .select({
        id: paymentIntentsTable.id,
        status: paymentIntentsTable.status,
        gateway: paymentIntentsTable.gateway,
        amount: paymentIntentsTable.amount,
        currency: paymentIntentsTable.currency,
        capturedAt: paymentIntentsTable.capturedAt,
      })
      .from(paymentIntentsTable)
      .where(
        and(
          eq(paymentIntentsTable.id, id),
          eq(paymentIntentsTable.orgId, orgId),
          eq(paymentIntentsTable.patientId, patientId),
        ),
      )
      .limit(1);
    if (!row) {
      res.status(404).json({ error: "Intent not found" });
      return;
    }
    res.json(row);
  },
);

// ───────────────────────────────────────────────────────────────────────────
// 6. VC appointment slots (patient-facing)
// ───────────────────────────────────────────────────────────────────────────

const listVcSlotsQuery = z.object({
  doctorId: z.coerce.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

router.get(
  "/patient/vc/slots",
  requireStaffOrPatientPortal,
  async (req, res): Promise<void> => {
    const parsed = listVcSlotsQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_QUERY", details: parsed.error.format() });
      return;
    }
    const patientId = getCallerPatientId(req);
    if (!patientId) {
      res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
      return;
    }
    const orgId = getOrgId(req);
    const rows = await listSlots({
      orgId,
      branchScope: null,
      doctorId: parsed.data.doctorId,
      fromDate: parsed.data.date,
      toDate: parsed.data.date,
      status: "open",
    });
    const slots = rows.map((s) => ({
      id: s.id,
      slotDate: s.slotDate,
      startAt: s.startAt.toISOString(),
      endAt: s.endAt.toISOString(),
      durationMins: s.durationMins,
      feeAmount: s.feeAmount,
      currency: s.currency,
      doctorId: s.doctorId,
    }));
    res.json({ slots });
  },
);

// ───────────────────────────────────────────────────────────────────────────
// 7. Book VC appointment (patient-facing)
// ───────────────────────────────────────────────────────────────────────────

const bookVcBody = z.object({
  slotId: z.coerce.number().int().positive(),
  reasonText: z.string().max(2000).optional(),
});

router.post(
  "/patient/vc/appointments",
  requireStaffOrPatientPortal,
  async (req, res): Promise<void> => {
    const parsed = bookVcBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const patientId = getCallerPatientId(req);
    if (!patientId) {
      res.status(403).json({ code: "PATIENT_ID_NOT_BOUND" });
      return;
    }
    const orgId = getOrgId(req);
    const branchId = getBranchId(req);
    const result = await bookSlot({
      orgId,
      branchId,
      slotId: parsed.data.slotId,
      patientId,
      reasonText: parsed.data.reasonText ?? null,
      bookedByUserId: req.user?.userId ?? null,
      branchScope: null,
    });
    if (!result.success) {
      const map: Record<typeof result.reason, number> = {
        SLOT_NOT_FOUND: 404,
        PATIENT_NOT_FOUND: 404,
        SLOT_TAKEN: 409,
      };
      res.status(map[result.reason]).json({ code: result.reason });
      return;
    }
    // Fire-and-forget notifications
    void sendBookingConfirmedNotifications(
      orgId,
      result.appointmentId,
      patientId,
      branchId,
      result.scheduledAt,
    ).catch(() => {
      // silently fail — the booking row is the source of truth
    });
    res.status(201).json({
      appointmentId: result.appointmentId,
      joinToken: result.joinToken,
      joinTokenExpiresAt: result.joinTokenExpiresAt.toISOString(),
      scheduledAt: result.scheduledAt.toISOString(),
      paymentStatus: result.paymentStatus,
      feeChargedAmount: result.feeChargedAmount,
      subscriptionCovered: result.subscriptionCovered,
    });
  },
);

export default router;
