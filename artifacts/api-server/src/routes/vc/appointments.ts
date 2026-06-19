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
import { db, vcNotificationsLogTable, patientsTable, paymentIntentsTable } from "@workspace/db";
import { eq, and, desc, inArray, sql } from "drizzle-orm";
import { enqueueVcReminder15Min } from "../../services/jobs";
import { createIntent, PaymentsNotConfiguredError } from "../../services/payments/service";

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
  paymentStatus: z
    .enum(["pending", "paid", "covered_by_subscription", "payment_failed"])
    .optional(),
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
      paymentStatus: parsed.data.paymentStatus,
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

/**
 * Task #975 — patient pays for a video consultation online.
 *
 * Creates a `payment_intents` row linked to this appointment and
 * registers the order with the configured gateway. The browser uses
 * the returned `publicKeyId` / `checkoutUrl` to finish payment; the
 * gateway webhook flips `vc_appointments.payment_status` to `paid`
 * (success) or releases the slot (failure) — see
 * `services/payments/service.ts::applyWebhookToIntent`.
 *
 * Refuses to create an intent when the appointment is already paid
 * or covered by a subscription so we don't double-charge.
 */
const intentBody = z.object({
  successUrl: z.string().url().optional(),
  failureUrl: z.string().url().optional(),
}).optional();

router.post(
  "/vc/appointments/:id/payment-intent",
  requireAuth,
  requireRbac("vc", "vc_appointments", null, "create"),
  async (req, res) => {
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const parsed = intentBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const scope = resolveRequestBranchScope(req);
    const appt = await getAppointmentById(orgId, id, scope);
    if (!appt) {
      res.status(404).json({ code: "APPOINTMENT_NOT_FOUND" });
      return;
    }
    if (["cancelled", "completed", "no_show"].includes(appt.status)) {
      res.status(409).json({ code: "APPOINTMENT_NOT_PAYABLE" });
      return;
    }
    if (appt.paymentStatus !== "pending") {
      // Already paid / covered_by_subscription / payment_failed — no
      // new charge to take. Surface the current state so the client
      // can route the user appropriately (no spinner stuck forever).
      res.status(409).json({ code: "ALREADY_SETTLED", paymentStatus: appt.paymentStatus });
      return;
    }
    const fee = appt.feeChargedAmount;
    if (!fee || Number(fee) <= 0) {
      res.status(409).json({ code: "NO_FEE_CONFIGURED" });
      return;
    }
    // payments service uses integer minor units. NUMERIC(10,2) fee →
    // round to nearest paise/cent. We use Math.round (not floor) so a
    // ₹500.00 fee never under-charges by 1 paise on float drift.
    const minorUnits = Math.round(Number(fee) * 100);
    // Idempotency: if an in-flight intent already exists for this
    // appointment (status `created` or `requires_action`), return it
    // instead of opening a second gateway order. This prevents
    // double-charging when the patient retries the checkout button or
    // the booking client double-fires the request. Terminal statuses
    // (succeeded / failed / cancelled) fall through to a fresh order
    // because the appointment is still in `pending` (a succeeded
    // intent would have flipped it to `paid` via the webhook).
    const [existing] = await db
      .select()
      .from(paymentIntentsTable)
      .where(
        and(
          eq(paymentIntentsTable.orgId, orgId),
          eq(paymentIntentsTable.linkedEntityType, "vc_appointment"),
          eq(paymentIntentsTable.linkedEntityId, appt.id),
          inArray(paymentIntentsTable.status, ["created", "requires_action", "processing"]),
          // Skip intents whose gateway order has lapsed, even before the
          // background sweep flips them to `expired`. NULL expiresAt rows
          // (legacy / processing) remain eligible for reuse.
          sql`(${paymentIntentsTable.expiresAt} IS NULL OR ${paymentIntentsTable.expiresAt} > now())`,
        ),
      )
      .orderBy(desc(paymentIntentsTable.id))
      .limit(1);
    if (existing) {
      // Pull the gateway-side launch data we stashed under
      // metadata._checkout on first creation. createIntent saves
      // publicKeyId / checkoutUrl / extra there precisely so a reused
      // intent can still hand the client everything it needs to open
      // the gateway SDK or redirect to the hosted checkout page.
      const meta = (existing.metadata ?? {}) as Record<string, unknown>;
      const checkout = (meta["_checkout"] ?? {}) as {
        publicKeyId?: string | null;
        checkoutUrl?: string | null;
        extra?: unknown;
      };
      res.status(200).json({
        intentId: existing.id,
        gateway: existing.gateway,
        gatewayOrderId: existing.gatewayOrderId,
        amount: existing.amount,
        currency: existing.currency,
        publicKeyId: checkout.publicKeyId ?? null,
        checkoutUrl: checkout.checkoutUrl ?? null,
        extra: checkout.extra ?? null,
        reused: true,
      });
      return;
    }
    const [patient] = await db
      .select({
        firstName: patientsTable.firstName,
        lastName: patientsTable.lastName,
        email: patientsTable.email,
        phone: patientsTable.phone,
      })
      .from(patientsTable)
      .where(eq(patientsTable.id, appt.patientId))
      .limit(1);
    try {
      const result = await createIntent({
        orgId,
        branchId: appt.branchId ?? null,
        currency: appt.currency ?? "INR",
        amount: minorUnits,
        linkedEntity: { type: "vc_appointment", id: appt.id },
        patientId: appt.patientId,
        description: `Video consultation #${appt.id}`,
        metadata: {
          ...(parsed.data?.successUrl ? { successUrl: parsed.data.successUrl } : {}),
          ...(parsed.data?.failureUrl ? { failureUrl: parsed.data.failureUrl } : {}),
        },
        createdBy: req.user?.userId ?? undefined,
        patient: patient
          ? {
              id: appt.patientId,
              name: [patient.firstName, patient.lastName].filter(Boolean).join(" ") || undefined,
              email: patient.email ?? undefined,
              phone: patient.phone ?? undefined,
            }
          : { id: appt.patientId },
      });
      res.status(201).json({
        intentId: result.intent.id,
        gateway: result.intent.gateway,
        gatewayOrderId: result.intent.gatewayOrderId,
        amount: result.intent.amount,
        currency: result.intent.currency,
        publicKeyId: result.publicKeyId,
        checkoutUrl: result.checkoutUrl,
        extra: result.extra,
      });
    } catch (e) {
      if (e instanceof PaymentsNotConfiguredError) {
        res.status(409).json({ code: e.code, message: e.message });
        return;
      }
      // eslint-disable-next-line no-console
      console.error("[VC] createIntent for appointment failed:", e);
      res.status(500).json({ code: "PAYMENT_INTENT_FAILED" });
    }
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
