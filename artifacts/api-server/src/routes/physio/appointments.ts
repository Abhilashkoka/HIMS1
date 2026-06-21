/**
 * Physiotherapy & Rehab addon — Appointments router.
 *
 * Endpoints:
 *   GET    /api/physio/appointments                  — list w/ filters
 *   POST   /api/physio/appointments                  — book
 *   GET    /api/physio/appointments/:id              — fetch one
 *   PUT    /api/physio/appointments/:id              — reschedule / edit
 *   POST   /api/physio/appointments/:id/cancel       — cancel
 *
 * Booking writes a `physio_appointment_booked` row to
 * `physio_notifications_log` (SMS + WhatsApp channels) so the audit
 * trail is honest about what the system tried to send. Cancellation
 * writes `physio_session_cancelled` rows for the patient.
 *
 * RBAC piggybacks on `physio_dashboard` because the spec lists the
 * appointment schedule under the dashboard tab — that grant is held
 * by physiotherapists, branch admins, and receptionists.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  authUsersTable,
  patientsTable,
  physioAppointmentsTable,
  physioCareEpisodesTable,
} from "@workspace/db";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";
import { recordPhysioEvent } from "../../services/physio/notificationTypes";
import { getPhysioSettings } from "../../services/physio/settings";

const router = Router();

const APPOINTMENT_TYPES = [
  "initial_assessment",
  "session",
  "progress_review",
  "discharge",
] as const;
const APPOINTMENT_STATUSES = [
  "scheduled",
  "completed",
  "cancelled",
  "no_show",
] as const;

type AppointmentType = (typeof APPOINTMENT_TYPES)[number];
type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) {
    throw Object.assign(new Error("missing orgId"), { status: 401 });
  }
  return id;
}
function getBranchId(req: any): number | null {
  const b = req.user?.branchId;
  return typeof b === "number" && Number.isFinite(b) ? b : null;
}

/**
 * Resolve the episode (and its branch) that an appointment belongs
 * to. Used both at create-time (validate the caller can see the
 * episode) and at cancel-time (so we can keep tenant scope honest).
 */
async function loadVisibleEpisode(req: any, episodeId: number) {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const conds: any[] = [
    eq(physioCareEpisodesTable.id, episodeId),
    eq(physioCareEpisodesTable.orgId, orgId),
  ];
  const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select({
      id: physioCareEpisodesTable.id,
      orgId: physioCareEpisodesTable.orgId,
      branchId: physioCareEpisodesTable.branchId,
      patientId: physioCareEpisodesTable.patientId,
      primaryPhysioId: physioCareEpisodesTable.primaryPhysioId,
    })
    .from(physioCareEpisodesTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

// ── GET /appointments ───────────────────────────────────────────────
const listQuery = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  appointmentType: z.enum(APPOINTMENT_TYPES).optional(),
  physioId: z.coerce.number().int().positive().optional(),
  patientId: z.coerce.number().int().positive().optional(),
  episodeId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get(
  "/physio/appointments",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const q = listQuery.safeParse(req.query);
      if (!q.success) {
        res.status(400).json({ code: "INVALID_QUERY", details: q.error.format() });
        return;
      }
      const conds: any[] = [eq(physioAppointmentsTable.orgId, orgId)];
      const branchClause = branchScopeWhere(physioAppointmentsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      if (q.data.from) conds.push(gte(physioAppointmentsTable.appointmentDate, q.data.from));
      if (q.data.to) conds.push(lte(physioAppointmentsTable.appointmentDate, q.data.to));
      if (q.data.status)
        conds.push(eq(physioAppointmentsTable.appointmentStatus, q.data.status));
      if (q.data.appointmentType)
        conds.push(eq(physioAppointmentsTable.appointmentType, q.data.appointmentType));
      if (q.data.physioId)
        conds.push(eq(physioAppointmentsTable.physioId, q.data.physioId));
      if (q.data.patientId)
        conds.push(eq(physioAppointmentsTable.patientId, q.data.patientId));
      if (q.data.episodeId)
        conds.push(eq(physioAppointmentsTable.episodeId, q.data.episodeId));

      // Task #1140 — left-join the patient + therapist (auth_users) rows
      // so list consumers (e.g. physio dashboard "late check-ins"
      // drill-down) can render names without an N+1 client fetch. Both
      // joins are LEFT so a missing/cancelled patient or unassigned
      // therapist still returns the appointment row, just with NULL
      // names. Selecting columns explicitly here also keeps the
      // existing PhysioAppointment row shape stable.
      const rows = await db
        .select({
          id: physioAppointmentsTable.id,
          orgId: physioAppointmentsTable.orgId,
          branchId: physioAppointmentsTable.branchId,
          episodeId: physioAppointmentsTable.episodeId,
          patientId: physioAppointmentsTable.patientId,
          physioId: physioAppointmentsTable.physioId,
          appointmentType: physioAppointmentsTable.appointmentType,
          appointmentDate: physioAppointmentsTable.appointmentDate,
          startTime: physioAppointmentsTable.startTime,
          endTime: physioAppointmentsTable.endTime,
          durationMinutes: physioAppointmentsTable.durationMinutes,
          appointmentStatus: physioAppointmentsTable.appointmentStatus,
          sessionNoteId: physioAppointmentsTable.sessionNoteId,
          billingInvoiceId: physioAppointmentsTable.billingInvoiceId,
          cancellationReason: physioAppointmentsTable.cancellationReason,
          noShowRiskScore: physioAppointmentsTable.noShowRiskScore,
          lateByMinutes: physioAppointmentsTable.lateByMinutes,
          createdBy: physioAppointmentsTable.createdBy,
          createdAt: physioAppointmentsTable.createdAt,
          updatedAt: physioAppointmentsTable.updatedAt,
          patientName: sql<
            string | null
          >`nullif(trim(concat(coalesce(${patientsTable.firstName}, ''), ' ', coalesce(${patientsTable.lastName}, ''))), '')`,
          physioName: sql<
            string | null
          >`nullif(trim(coalesce(${authUsersTable.fullName}, ${authUsersTable.username}, '')), '')`,
        })
        .from(physioAppointmentsTable)
        .leftJoin(
          patientsTable,
          eq(physioAppointmentsTable.patientId, patientsTable.id),
        )
        .leftJoin(
          authUsersTable,
          eq(physioAppointmentsTable.physioId, authUsersTable.id),
        )
        .where(and(...conds))
        .orderBy(
          desc(physioAppointmentsTable.appointmentDate),
          desc(physioAppointmentsTable.startTime),
        )
        .limit(q.data.limit)
        .offset(q.data.offset);
      res.json({ appointments: rows, limit: q.data.limit, offset: q.data.offset });
    } catch (err) {
      req.log?.error?.({ err }, "physio appointments list failed");
      res.status(500).json({ code: "PHYSIO_APPOINTMENTS_LIST_FAILED" });
    }
  },
);

// ── GET /appointments/reschedule-queue ──────────────────────────────
// Task #1104 — coordinator-facing "patients waiting to reschedule"
// inbox. Reschedule requests from the public patient portal stamp
// `reschedule_requested_at` on the scheduled appointment (and emit an
// in-app `physio_reschedule_requested` notification). This endpoint
// surfaces the open requests as a dedicated queue so a coordinator can
// triage them from the dashboard instead of scrolling the generic
// notifications drawer.
//
// "Open" == still `scheduled` AND `reschedule_requested_at IS NOT NULL`.
// Cancelling/completing/rebooking the appointment elsewhere takes the
// row out of the queue naturally. The "Mark handled" action
// (POST /:id/clear-reschedule) nulls the request fields once a
// coordinator has actioned it.
//
// MUST be declared before `GET /appointments/:id` so the literal path
// segment isn't swallowed by the `:id` param matcher.
router.get(
  "/physio/appointments/reschedule-queue",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioAppointmentsTable.orgId, orgId),
        eq(physioAppointmentsTable.appointmentStatus, "scheduled"),
        sql`${physioAppointmentsTable.rescheduleRequestedAt} IS NOT NULL`,
      ];
      const branchClause = branchScopeWhere(physioAppointmentsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const rows = await db
        .select({
          id: physioAppointmentsTable.id,
          orgId: physioAppointmentsTable.orgId,
          branchId: physioAppointmentsTable.branchId,
          episodeId: physioAppointmentsTable.episodeId,
          patientId: physioAppointmentsTable.patientId,
          physioId: physioAppointmentsTable.physioId,
          appointmentType: physioAppointmentsTable.appointmentType,
          appointmentDate: physioAppointmentsTable.appointmentDate,
          startTime: physioAppointmentsTable.startTime,
          endTime: physioAppointmentsTable.endTime,
          durationMinutes: physioAppointmentsTable.durationMinutes,
          appointmentStatus: physioAppointmentsTable.appointmentStatus,
          rescheduleRequestedAt: physioAppointmentsTable.rescheduleRequestedAt,
          rescheduleRequestReason: physioAppointmentsTable.rescheduleRequestReason,
          createdAt: physioAppointmentsTable.createdAt,
          updatedAt: physioAppointmentsTable.updatedAt,
          patientName: sql<
            string | null
          >`nullif(trim(concat(coalesce(${patientsTable.firstName}, ''), ' ', coalesce(${patientsTable.lastName}, ''))), '')`,
          physioName: sql<
            string | null
          >`nullif(trim(coalesce(${authUsersTable.fullName}, ${authUsersTable.username}, '')), '')`,
        })
        .from(physioAppointmentsTable)
        .leftJoin(
          patientsTable,
          eq(physioAppointmentsTable.patientId, patientsTable.id),
        )
        .leftJoin(
          authUsersTable,
          eq(physioAppointmentsTable.physioId, authUsersTable.id),
        )
        .where(and(...conds))
        // Oldest request first so the longest-waiting patient is at the
        // top of the coordinator's queue.
        .orderBy(physioAppointmentsTable.rescheduleRequestedAt);
      res.json({ appointments: rows, count: rows.length });
    } catch (err) {
      req.log?.error?.({ err }, "physio reschedule queue list failed");
      res.status(500).json({ code: "PHYSIO_RESCHEDULE_QUEUE_FAILED" });
    }
  },
);

// ── POST /appointments ──────────────────────────────────────────────
const createBody = z
  .object({
    episodeId: z.number().int().positive().optional(),
    patientId: z.number().int().positive(),
    physioId: z.number().int().positive().optional(),
    appointmentType: z.enum(APPOINTMENT_TYPES).default("session"),
    appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD"),
    startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/, "HH:MM[:SS]"),
    endTime: z
      .string()
      .regex(/^\d{2}:\d{2}(:\d{2})?$/, "HH:MM[:SS]")
      .optional(),
    durationMinutes: z.number().int().min(5).max(600).optional(),
  })
  .strict();

router.post(
  "/physio/appointments",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const callerBranch = getBranchId(req);
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      let branchId: number | null = callerBranch;
      let physioId: number | null = parsed.data.physioId ?? null;
      if (parsed.data.episodeId !== undefined) {
        const ep = await loadVisibleEpisode(req, parsed.data.episodeId);
        if (!ep) {
          res.status(404).json({ code: "EPISODE_NOT_FOUND" });
          return;
        }
        if (ep.patientId !== parsed.data.patientId) {
          res.status(400).json({ code: "PATIENT_EPISODE_MISMATCH" });
          return;
        }
        branchId = ep.branchId ?? branchId;
        physioId = physioId ?? ep.primaryPhysioId ?? null;
      }
      // Section 12 default: when the caller doesn't specify a duration,
      // fall back to the org-configured default session length so admins
      // can set a house standard once and have every booking respect it.
      let durationMinutes: number | null = parsed.data.durationMinutes ?? null;
      if (durationMinutes == null) {
        try {
          const settings = await getPhysioSettings(orgId);
          if (
            typeof settings.physioDefaultSessionMinutes === "number" &&
            settings.physioDefaultSessionMinutes > 0
          ) {
            durationMinutes = settings.physioDefaultSessionMinutes;
          }
        } catch {
          // Settings load failure is non-fatal — fall through with NULL.
        }
      }
      const insertValues: typeof physioAppointmentsTable.$inferInsert = {
        orgId,
        branchId,
        episodeId: parsed.data.episodeId ?? null,
        patientId: parsed.data.patientId,
        physioId,
        appointmentType: parsed.data.appointmentType,
        appointmentDate: parsed.data.appointmentDate,
        startTime: parsed.data.startTime,
        endTime: parsed.data.endTime ?? null,
        durationMinutes,
        appointmentStatus: "scheduled",
        createdBy:
          typeof req.user?.userId === "number" ? req.user.userId : null,
      };
      const [row] = await db
        .insert(physioAppointmentsTable)
        .values(insertValues)
        .returning();
      // Fan booking confirmation out to the patient's registered
      // channels. Audit-only: the dispatcher seam is the same one VC
      // uses; we don't await provider response here so the booking
      // request returns fast.
      void recordPhysioEvent("physio_appointment_booked", {
        orgId,
        episodeId: row!.episodeId ?? null,
        appointmentId: row!.id,
        recipientId: row!.patientId,
      });
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio appointment create failed");
      res.status(500).json({ code: "PHYSIO_APPOINTMENT_CREATE_FAILED" });
    }
  },
);

// ── GET /appointments/:id ───────────────────────────────────────────
router.get(
  "/physio/appointments/:id",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioAppointmentsTable.id, id),
        eq(physioAppointmentsTable.orgId, orgId),
      ];
      const branchClause = branchScopeWhere(physioAppointmentsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const [row] = await db
        .select()
        .from(physioAppointmentsTable)
        .where(and(...conds))
        .limit(1);
      if (!row) {
        res.status(404).json({ code: "NOT_FOUND" });
        return;
      }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio appointment get failed");
      res.status(500).json({ code: "PHYSIO_APPOINTMENT_GET_FAILED" });
    }
  },
);

// ── PUT /appointments/:id ───────────────────────────────────────────
const updateBody = z
  .object({
    physioId: z.number().int().positive().nullable().optional(),
    appointmentType: z.enum(APPOINTMENT_TYPES).optional(),
    appointmentDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD")
      .optional(),
    startTime: z
      .string()
      .regex(/^\d{2}:\d{2}(:\d{2})?$/, "HH:MM[:SS]")
      .optional(),
    endTime: z
      .string()
      .regex(/^\d{2}:\d{2}(:\d{2})?$/, "HH:MM[:SS]")
      .optional(),
    durationMinutes: z.number().int().min(5).max(600).optional(),
    appointmentStatus: z.enum(APPOINTMENT_STATUSES).optional(),
  })
  .strict();

router.put(
  "/physio/appointments/:id",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const patch: Partial<typeof physioAppointmentsTable.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (parsed.data.physioId !== undefined) patch.physioId = parsed.data.physioId;
      if (parsed.data.appointmentType !== undefined)
        patch.appointmentType = parsed.data.appointmentType;
      if (parsed.data.appointmentDate !== undefined)
        patch.appointmentDate = parsed.data.appointmentDate;
      if (parsed.data.startTime !== undefined) patch.startTime = parsed.data.startTime;
      if (parsed.data.endTime !== undefined) patch.endTime = parsed.data.endTime;
      if (parsed.data.durationMinutes !== undefined)
        patch.durationMinutes = parsed.data.durationMinutes;
      if (parsed.data.appointmentStatus !== undefined)
        patch.appointmentStatus = parsed.data.appointmentStatus;
      // Branch isolation: load the row first within the caller's branch
      // scope, then mutate. Without this an org-scoped user with limited
      // branch access could PATCH appointments belonging to another
      // branch by guessing the id.
      const scope = resolveRequestBranchScope(req);
      const findConds: any[] = [
        eq(physioAppointmentsTable.id, id),
        eq(physioAppointmentsTable.orgId, orgId),
      ];
      const branchFind = branchScopeWhere(physioAppointmentsTable.branchId, scope);
      if (branchFind) findConds.push(branchFind);
      const [target] = await db
        .select({ id: physioAppointmentsTable.id })
        .from(physioAppointmentsTable)
        .where(and(...findConds))
        .limit(1);
      if (!target) {
        res.status(404).json({ code: "NOT_FOUND" });
        return;
      }
      const [row] = await db
        .update(physioAppointmentsTable)
        .set(patch)
        .where(
          and(
            eq(physioAppointmentsTable.id, target.id),
            eq(physioAppointmentsTable.orgId, orgId),
          ),
        )
        .returning();
      if (!row) {
        res.status(404).json({ code: "NOT_FOUND" });
        return;
      }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio appointment update failed");
      res.status(500).json({ code: "PHYSIO_APPOINTMENT_UPDATE_FAILED" });
    }
  },
);

// ── POST /appointments/:id/cancel ───────────────────────────────────
const cancelBody = z
  .object({
    cancellationReason: z.string().max(500).optional(),
  })
  .strict();

router.post(
  "/physio/appointments/:id/cancel",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const parsed = cancelBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      // Branch isolation: same as PUT — load within branch scope first
      // so an org-scoped user with limited branch access can't cancel
      // appointments belonging to a sibling branch.
      const scope = resolveRequestBranchScope(req);
      const findConds: any[] = [
        eq(physioAppointmentsTable.id, id),
        eq(physioAppointmentsTable.orgId, orgId),
      ];
      const branchFind = branchScopeWhere(physioAppointmentsTable.branchId, scope);
      if (branchFind) findConds.push(branchFind);
      const [target] = await db
        .select({ id: physioAppointmentsTable.id })
        .from(physioAppointmentsTable)
        .where(and(...findConds))
        .limit(1);
      if (!target) {
        res.status(404).json({ code: "NOT_FOUND" });
        return;
      }
      const cancelPatch: Partial<typeof physioAppointmentsTable.$inferInsert> = {
        appointmentStatus: "cancelled",
        cancellationReason: parsed.data.cancellationReason ?? null,
        updatedAt: new Date(),
      };
      const [row] = await db
        .update(physioAppointmentsTable)
        .set(cancelPatch)
        .where(
          and(
            eq(physioAppointmentsTable.id, target.id),
            eq(physioAppointmentsTable.orgId, orgId),
          ),
        )
        .returning();
      if (!row) {
        res.status(404).json({ code: "NOT_FOUND" });
        return;
      }
      void recordPhysioEvent("physio_session_cancelled", {
        orgId,
        episodeId: row.episodeId ?? null,
        appointmentId: row.id,
        recipientId: row.patientId,
        message: parsed.data.cancellationReason ?? null,
      });
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio appointment cancel failed");
      res.status(500).json({ code: "PHYSIO_APPOINTMENT_CANCEL_FAILED" });
    }
  },
);

// ── POST /appointments/:id/clear-reschedule ─────────────────────────
// Task #1104 — "Mark handled" action for the coordinator reschedule
// queue. Clears `reschedule_requested_at` + `reschedule_request_reason`
// so the request drops out of the queue once a coordinator has actioned
// it (by rebooking, calling the patient, etc.). Branch-scope guarded
// like PUT/cancel so a limited-branch user can't clear a sibling
// branch's request by guessing the id.
router.post(
  "/physio/appointments/:id/clear-reschedule",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const scope = resolveRequestBranchScope(req);
      const findConds: any[] = [
        eq(physioAppointmentsTable.id, id),
        eq(physioAppointmentsTable.orgId, orgId),
      ];
      const branchFind = branchScopeWhere(physioAppointmentsTable.branchId, scope);
      if (branchFind) findConds.push(branchFind);
      const [target] = await db
        .select({ id: physioAppointmentsTable.id })
        .from(physioAppointmentsTable)
        .where(and(...findConds))
        .limit(1);
      if (!target) {
        res.status(404).json({ code: "NOT_FOUND" });
        return;
      }
      const [row] = await db
        .update(physioAppointmentsTable)
        .set({
          rescheduleRequestedAt: null,
          rescheduleRequestReason: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(physioAppointmentsTable.id, target.id),
            eq(physioAppointmentsTable.orgId, orgId),
          ),
        )
        .returning();
      if (!row) {
        res.status(404).json({ code: "NOT_FOUND" });
        return;
      }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio appointment clear-reschedule failed");
      res.status(500).json({ code: "PHYSIO_APPOINTMENT_CLEAR_RESCHEDULE_FAILED" });
    }
  },
);

export default router;
export type { AppointmentType, AppointmentStatus };
export { APPOINTMENT_TYPES, APPOINTMENT_STATUSES };
