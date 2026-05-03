/**
 * VC appointments router — booking + admin list + cancel.
 *
 * Booking is the centrepiece: row-locking happens inside the service
 * layer (`bookSlot`) so the route is a thin translator between the
 * HTTP body and the discriminated `BookingResult`. Receptionists and
 * patients (via the receptionist role today; patient-portal lands
 * later) hit the same endpoint — RBAC gates which roles can call it.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import {
  bookSlot,
  cancelAppointment,
  completeAppointment,
  getAppointmentById,
  listAppointments,
  sendBookingConfirmedNotifications,
  sendCancelledNotifications,
} from "../../services/vc/appointments";
import { resolveRequestBranchScope } from "../../lib/branch-scope";
import { db, vcNotificationsLogTable } from "@workspace/db";
import { eq, and, desc } from "drizzle-orm";
import { enqueueVcReminder15Min } from "../../services/jobs";

const router = Router();

const bookBody = z.object({
  slotId: z.coerce.number().int().positive(),
  patientId: z.coerce.number().int().positive(),
  reasonText: z.string().max(2000).optional(),
});

router.post(
  "/vc/appointments",
  requireAuth,
  requireRbac("vc", "vc_appointments", null, "create"),
  async (req, res) => {
    const parsed = bookBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const branchId = req.user?.branchId ?? null;
    const scope = resolveRequestBranchScope(req);
    const result = await bookSlot({
      orgId,
      branchId,
      slotId: parsed.data.slotId,
      patientId: parsed.data.patientId,
      reasonText: parsed.data.reasonText ?? null,
      bookedByUserId: req.user?.userId ?? null,
      branchScope: scope,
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
    // Fire-and-forget the booking confirmation. Failures are logged but
    // never bubble — the booking row is the source of truth.
    void sendBookingConfirmedNotifications(
      orgId,
      result.appointmentId,
      parsed.data.patientId,
      branchId,
      result.scheduledAt,
    ).catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[VC] sendBookingConfirmedNotifications failed:", e);
    });
    // Task #979 — schedule the 15-minute "ready" reminder as a delayed
    // background job at booking time so SMS/email reminders fire even
    // if the polling reminder cron is disabled. Idempotent at fire
    // time: the handler uses `enqueueIfNotSent` so re-running (e.g.
    // because the cron also enqueues the row) is a no-op.
    {
      const leadMs = result.scheduledAt.getTime() - Date.now() - 15 * 60 * 1000;
      // Skip when the appointment is already <15min away (cron will
      // catch it) or in the past.
      if (leadMs > 0) {
        void enqueueVcReminder15Min(
          { appointmentId: result.appointmentId },
          { delayMs: leadMs, attempts: 5, backoffMs: 60_000 },
        ).catch((e) => {
          // eslint-disable-next-line no-console
          console.error("[VC] enqueueVcReminder15Min failed:", e);
        });
      }
    }
    // NOTE: vc_consultation invoice is intentionally NOT generated
    // here. Per task #961, billing happens at consultation completion
    // — see `POST /vc/appointments/:id/complete` which calls
    // `completeAppointment` → `postConsultationBilling`. No-shows /
    // cancellations therefore never produce a vc_consultation bill.
    res.status(201).json({
      appointmentId: result.appointmentId,
      joinToken: result.joinToken,
      joinTokenExpiresAt: result.joinTokenExpiresAt.toISOString(),
      paymentStatus: result.paymentStatus,
      feeChargedAmount: result.feeChargedAmount,
      subscriptionCovered: result.subscriptionCovered,
      subscriptionId: result.subscriptionId,
    });
  },
);

const listQuery = z.object({
  doctorId: z.coerce.number().int().positive().optional(),
  patientId: z.coerce.number().int().positive().optional(),
  status: z.enum(["scheduled", "checked_in", "in_consultation", "completed", "cancelled", "no_show"]).optional(),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get(
  "/vc/appointments",
  requireAuth,
  requireRbac("vc", "vc_appointments", null, "view"),
  async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_QUERY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const rows = await listAppointments({
      orgId,
      branchScope: scope,
      doctorId: parsed.data.doctorId,
      patientId: parsed.data.patientId,
      status: parsed.data.status,
      fromDate: parsed.data.fromDate ? new Date(parsed.data.fromDate) : undefined,
      toDate: parsed.data.toDate ? new Date(parsed.data.toDate) : undefined,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
    res.json({ rows, limit: parsed.data.limit, offset: parsed.data.offset });
  },
);

router.get(
  "/vc/appointments/:id",
  requireAuth,
  requireRbac("vc", "vc_appointments", null, "view"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const appt = await getAppointmentById(orgId, id, scope);
    if (!appt) {
      res.status(404).json({ code: "APPOINTMENT_NOT_FOUND" });
      return;
    }
    res.json(appt);
  },
);

/**
 * Mark an appointment as completed and write its vc_consultation
 * invoice (₹0 plan-covered or fee-charged). Idempotent — a second
 * call returns 200 with `{ completed: true }` and `createVcConsultationInvoice`
 * dedupes via `vc_appointments.bill_id`.
 */
router.post(
  "/vc/appointments/:id/complete",
  requireAuth,
  requireRbac("vc", "vc_appointments", null, "update"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const r = await completeAppointment({
      orgId,
      appointmentId: id,
      completedByUserId: req.user?.userId ?? null,
      branchScope: scope,
    });
    if (!r.completed) {
      res.status(409).json({ code: "NOT_COMPLETABLE" });
      return;
    }
    res.json({ completed: true });
  },
);

const cancelBody = z.object({
  reason: z.string().min(1).max(500),
});

router.post(
  "/vc/appointments/:id/cancel",
  requireAuth,
  requireRbac("vc", "vc_appointments", "vc_cancellations", "void"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const parsed = cancelBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const r = await cancelAppointment({
      orgId,
      appointmentId: id,
      cancelledByUserId: req.user?.userId ?? null,
      reason: parsed.data.reason,
      branchScope: scope,
    });
    if (!r.cancelled) {
      res.status(409).json({ code: "APPOINTMENT_NOT_CANCELLABLE" });
      return;
    }
    // Fetch the appointment again only to know which patient/branch to
    // notify; the cancel above already enforced org+branch scope, so a
    // plain org-scoped lookup is safe here.
    void (async () => {
      const appt = await getAppointmentById(orgId, id);
      if (appt) {
        await sendCancelledNotifications(
          orgId,
          id,
          appt.patientId,
          appt.branchId ?? null,
          parsed.data.reason,
        );
      }
    })().catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[VC] sendCancelledNotifications failed:", e);
    });
    res.json({ cancelled: true });
  },
);

/**
 * Admin: list every notification dispatch attempt for an appointment
 * (24h/1h/15-minute reminders + booking confirmation + cancellation).
 * Returns one row per (notification_type, channel) tuple with the
 * current delivery status (`queued | sending | sent | failed`),
 * timestamps, and provider message id / error message. Use to triage
 * "did the reminder actually go out?" support questions.
 */
router.get(
  "/vc/appointments/:id/notifications",
  requireAuth,
  requireRbac("vc", "vc_appointments", null, "view"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    // Org+branch scope check via the appointment record so we don't
    // leak notification rows across tenants.
    const appt = await getAppointmentById(orgId, id, scope);
    if (!appt) {
      res.status(404).json({ code: "APPOINTMENT_NOT_FOUND" });
      return;
    }
    const rows = await db
      .select({
        id: vcNotificationsLogTable.id,
        notificationType: vcNotificationsLogTable.notificationType,
        channel: vcNotificationsLogTable.channel,
        status: vcNotificationsLogTable.status,
        recipient: vcNotificationsLogTable.recipient,
        providerMessageId: vcNotificationsLogTable.providerMessageId,
        errorMessage: vcNotificationsLogTable.errorMessage,
        sentAt: vcNotificationsLogTable.sentAt,
        deliveredAt: vcNotificationsLogTable.deliveredAt,
        failedAt: vcNotificationsLogTable.failedAt,
        createdAt: vcNotificationsLogTable.createdAt,
        updatedAt: vcNotificationsLogTable.updatedAt,
      })
      .from(vcNotificationsLogTable)
      .where(
        and(
          eq(vcNotificationsLogTable.orgId, orgId),
          eq(vcNotificationsLogTable.appointmentId, id),
        ),
      )
      .orderBy(desc(vcNotificationsLogTable.createdAt));
    res.json({ appointmentId: id, rows });
  },
);

export default router;
