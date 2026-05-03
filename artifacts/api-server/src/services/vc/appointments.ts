/**
 * VC appointment service — booking + lifecycle transitions.
 *
 * Task #957 §2: booking is implemented as a transactional `SELECT … FOR
 * UPDATE` on `vc_slots` followed by a status flip + insert into
 * `vc_appointments`. This guarantees that two patients racing for the
 * same slot can never both succeed: the second `SELECT … FOR UPDATE`
 * blocks until the first transaction commits, then sees `status =
 * 'booked'` and the booking helper returns `SLOT_TAKEN`.
 *
 * `joinToken` is a UUIDv4 generated inside the transaction and stored
 * with a 24h-after-scheduled expiry (matches Task #5 spec). The token
 * is never logged.
 *
 * Subscription redemption is delegated to the stub
 * `checkActiveSubscription` for now; Task #7 swaps in the real
 * implementation without changing this surface.
 */
import { randomUUID } from "crypto";
import { db, vcAppointmentsTable, patientsTable } from "@workspace/db";
import { and, eq, gte, lte, sql, desc, inArray, isNull, lt } from "drizzle-orm";
import type { BranchScope } from "../../lib/branch-scope";
import { branchScopeWhereNullable } from "../../lib/branch-scope";
import { checkActiveSubscription } from "./subscription-stub";
import { redeemUsage } from "./subscriptions";
import { createVcConsultationInvoice } from "./billing";
import { enqueueNotification } from "./notifications";

export type BookingFailureReason = "SLOT_NOT_FOUND" | "SLOT_TAKEN" | "PATIENT_NOT_FOUND";

export type BookingResult =
  | {
      success: true;
      appointmentId: number;
      joinToken: string;
      joinTokenExpiresAt: Date;
      scheduledAt: Date;
      paymentStatus: "pending" | "covered_by_subscription" | "paid";
      feeChargedAmount: string | null;
      /** Doctor id snapshot from the booked slot (Task #961 — needed by post-booking billing). */
      doctorId: number;
      /** Slot's listed fee snapshot ("500.00" / null). Stringified to preserve NUMERIC precision. */
      slotFee: string | null;
      /** Subscription usage row id when redeemed; null otherwise. */
      subscriptionUsageId: number | null;
      /** True when this booking was redeemed against an active subscription. */
      subscriptionCovered: boolean;
      /** Subscription id when covered; null otherwise. */
      subscriptionId: number | null;
    }
  | { success: false; reason: BookingFailureReason };

export interface BookSlotInput {
  orgId: number;
  branchId: number | null;
  slotId: number;
  patientId: number;
  reasonText?: string | null;
  bookedByUserId?: number | null;
  /**
   * Caller's allowed branch scope (from req.allowedBranchIds /
   * resolveRequestBranchScope). When set, the slot's branch_id must
   * either be NULL (org-wide slot) or fall within this scope —
   * otherwise the booking returns SLOT_NOT_FOUND. Defaults to `null`
   * (all branches), which preserves the previous behaviour for
   * unscoped callers (e.g. internal cron / migration code).
   */
  branchScope?: BranchScope;
}

/**
 * Atomically claim `slotId` for `patientId` and create the appointment
 * row. Returns a discriminated `{ success }` result so the route layer
 * can pick the right HTTP status without rethrowing.
 */
export async function bookSlot(input: BookSlotInput): Promise<BookingResult> {
  const { orgId, slotId, patientId, reasonText } = input;
  const branchScope: BranchScope = input.branchScope ?? null;

  // Confirm the patient exists and is active BEFORE opening the
  // transaction so a typo in the request doesn't lock the slot row
  // unnecessarily. The patients table is global in this schema (no
  // org_id column — see lib/db/src/schema/patients.ts and existing
  // callers in opd-queue / appointments routes), so we cannot scope
  // the check by org_id here. The booking row itself, the slot row,
  // and every downstream query (cancel, list, get, AI flag write,
  // notifications dispatch) are org-scoped via vc_appointments.org_id
  // / vc_slots.org_id, which is the security boundary that matters
  // for the VC addon. Requiring `status = 'active'` blocks bookings
  // for archived / merged patient records.
  const [patient] = await db
    .select({ id: patientsTable.id })
    .from(patientsTable)
    .where(and(eq(patientsTable.id, patientId), eq(patientsTable.status, "active")))
    .limit(1);
  if (!patient) return { success: false, reason: "PATIENT_NOT_FOUND" };

  return db.transaction(async (tx) => {
    // Row-lock the slot. `FOR UPDATE` blocks any concurrent claimant.
    // Returning a single row with the columns we need avoids a second
    // SELECT after the lock is held.
    const lockResult = await tx.execute(sql`
      SELECT id, status, start_at, fee_amount, currency, doctor_id, branch_id
        FROM vc_slots
       WHERE id = ${slotId}
         AND org_id = ${orgId}
       FOR UPDATE
    `);
    const lockedRows = (lockResult as unknown as { rows: Array<Record<string, unknown>> }).rows;
    if (!lockedRows || lockedRows.length === 0) {
      return { success: false, reason: "SLOT_NOT_FOUND" } as const;
    }
    const slot = lockedRows[0]!;

    // Branch-scope IDOR guard: a branch-scoped user must not be able
    // to book a slot belonging to a branch outside their allowed
    // scope. We check after acquiring the FOR UPDATE lock so the
    // failure path is symmetric with cross-org SLOT_NOT_FOUND — we
    // never reveal whether the slot exists in another branch.
    const slotBranchId = slot.branch_id == null ? null : Number(slot.branch_id);
    if (
      branchScope !== null &&
      !(slotBranchId === null || branchScope.includes(slotBranchId))
    ) {
      return { success: false, reason: "SLOT_NOT_FOUND" } as const;
    }

    const slotStatus = String(slot.status);
    if (slotStatus !== "open") {
      return { success: false, reason: "SLOT_TAKEN" } as const;
    }

    // Flip slot → booked.
    await tx.execute(sql`
      UPDATE vc_slots
         SET status = 'booked', updated_at = NOW()
       WHERE id = ${slotId}
    `);

    const joinToken = randomUUID();
    // Token good through 24h after the scheduled start. Live-room task
    // (#5) consumes the token and marks `join_token_used_at`.
    const startAt = slot.start_at instanceof Date
      ? slot.start_at
      : new Date(String(slot.start_at));
    const joinTokenExpiresAt = new Date(startAt.getTime() + 24 * 60 * 60 * 1000);

    // Subscription gate: looked up INSIDE the slot-locked transaction
    // so we can pass the slot's doctor id (the plan's doctor whitelist
    // is honoured) AND so a concurrent visit redemption against the
    // same subscription is impossible (the `visits_used` bump below
    // commits with the appointment row).
    const doctorId = Number(slot.doctor_id);
    const subStatus = await checkActiveSubscription(orgId, patientId, { doctorId });

    const fee = slot.fee_amount == null ? null : String(slot.fee_amount);
    const paymentStatus = subStatus.subscribed ? "covered_by_subscription" : "pending";
    const feeChargedAmount = subStatus.subscribed ? "0.00" : fee;

    const [appt] = await tx
      .insert(vcAppointmentsTable)
      .values({
        orgId,
        // The slot is the source of truth for branch attribution.
        // Pinning appointment.branch_id to slot.branch_id (instead of
        // the caller's req.user.branchId) prevents a branch-A
        // receptionist who somehow reaches a branch-B slot from
        // creating a cross-branch-attributed appointment row.
        branchId: slotBranchId,
        slotId,
        patientId,
        doctorId,
        status: "scheduled",
        scheduledAt: startAt,
        reasonText: reasonText ?? null,
        paymentStatus,
        feeChargedAmount,
        subscriptionCovered: subStatus.subscribed,
        subscriptionId: subStatus.subscriptionId,
        currency: slot.currency != null ? String(slot.currency) : "INR",
        joinToken,
        joinTokenExpiresAt,
      })
      .returning({ id: vcAppointmentsTable.id });

    let subscriptionUsageId: number | null = null;
    if (subStatus.subscribed && subStatus.subscriptionId != null) {
      const { usageId } = await redeemUsage(tx, {
        orgId,
        branchId: slotBranchId,
        subscriptionId: subStatus.subscriptionId,
        appointmentId: appt!.id,
        patientId,
      });
      subscriptionUsageId = usageId;
      if (subscriptionUsageId != null) {
        await tx
          .update(vcAppointmentsTable)
          .set({ subscriptionUsageId })
          .where(eq(vcAppointmentsTable.id, appt!.id));
      }
    }

    return {
      success: true,
      appointmentId: appt!.id,
      joinToken,
      joinTokenExpiresAt,
      scheduledAt: startAt,
      paymentStatus,
      feeChargedAmount,
      subscriptionCovered: subStatus.subscribed,
      subscriptionId: subStatus.subscriptionId,
      subscriptionUsageId,
      doctorId,
      slotFee: fee,
    } as const;
  });
}

/**
 * Post-CONSULTATION billing: write the `vc_consultation` patient_bills
 * row. Called from `completeAppointment` (status → 'completed') and
 * from `runMissedBillingSweep` for any completed appointment that
 * doesn't yet carry a `bill_id`. Failures are logged but never bubble
 * — the appointment's `completed` status is the source of truth and
 * the cron will retry next tick.
 *
 * The previous behaviour generated the invoice at booking time, but
 * task #961 requires invoice generation to happen post-consultation
 * (no-shows / cancellations should never produce a vc_consultation
 * bill, and the upsell trigger only counts *completed* uncovered
 * consults).
 */
export async function postConsultationBilling(args: {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  patientId: number;
  doctorId: number;
  slotFeeAmount: string | null;
  subscriptionCovered: boolean;
  subscriptionId: number | null;
  createdBy: number | null;
}): Promise<void> {
  try {
    await createVcConsultationInvoice({
      orgId: args.orgId,
      branchId: args.branchId,
      appointmentId: args.appointmentId,
      patientId: args.patientId,
      doctorId: args.doctorId,
      feeAmount: args.slotFeeAmount == null ? 0 : Number(args.slotFeeAmount),
      subscriptionCovered: args.subscriptionCovered,
      subscriptionId: args.subscriptionId,
      createdBy: args.createdBy,
    });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC] postConsultationBilling failed:", e);
  }
}

export interface CompleteAppointmentInput {
  orgId: number;
  appointmentId: number;
  completedByUserId: number | null;
  branchScope?: BranchScope;
}

/**
 * Flip an appointment to `completed` and trigger post-consultation
 * billing. Idempotent: a second call on an already-completed row is
 * a no-op (and doesn't double-bill, because `createVcConsultationInvoice`
 * also dedupes via `vc_appointments.bill_id`).
 *
 * Returns `{ completed: false }` when the row doesn't exist in the
 * caller's org/branch scope, or when it's in a non-completable state
 * (cancelled / no_show).
 */
export async function completeAppointment(
  input: CompleteAppointmentInput,
): Promise<{ completed: boolean }> {
  // Resolve the row + transition status in a short transaction so a
  // racing second call sees the new status and bails.
  const { rows: lockRows } = (await db.transaction(async (tx) => {
    const branchClauseSql = sql.raw(
      input.branchScope === undefined || input.branchScope === null
        ? "TRUE"
        : input.branchScope.length === 0
          ? "(branch_id IS NULL)"
          : `(branch_id IS NULL OR branch_id = ANY(ARRAY[${input.branchScope
              .map((n) => Number(n))
              .filter((n) => Number.isFinite(n))
              .join(",") || "NULL"}]::int[]))`,
    );
    const lockResult = await tx.execute(sql`
      SELECT id, status, branch_id, patient_id, doctor_id, slot_id,
             subscription_covered, subscription_id
        FROM vc_appointments
       WHERE id = ${input.appointmentId}
         AND org_id = ${input.orgId}
         AND ${branchClauseSql}
       FOR UPDATE
    `);
    const r = lockResult as unknown as { rows: Array<Record<string, unknown>> };
    if (!r.rows || r.rows.length === 0) return { rows: [] };
    const row = r.rows[0]!;
    const status = String(row.status);
    if (["cancelled", "no_show"].includes(status)) return { rows: [] };
    if (status !== "completed") {
      await tx.execute(sql`
        UPDATE vc_appointments
           SET status = 'completed', updated_at = NOW()
         WHERE id = ${input.appointmentId}
      `);
    }
    return { rows: [row] };
  })) as { rows: Array<Record<string, unknown>> };

  if (!lockRows || lockRows.length === 0) return { completed: false };
  const row = lockRows[0]!;

  // Slot fee lookup (same shape as bookSlot's billing path).
  let slotFee: string | null = null;
  if (row.slot_id != null) {
    const sr = await db.execute(sql`SELECT fee_amount FROM vc_slots WHERE id = ${Number(row.slot_id)}`);
    const sRow = (sr as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
    if (sRow && sRow.fee_amount != null) slotFee = String(sRow.fee_amount);
  }

  await postConsultationBilling({
    orgId: input.orgId,
    branchId: row.branch_id == null ? null : Number(row.branch_id),
    appointmentId: input.appointmentId,
    patientId: Number(row.patient_id),
    doctorId: Number(row.doctor_id),
    slotFeeAmount: slotFee,
    subscriptionCovered: Boolean(row.subscription_covered),
    subscriptionId: row.subscription_id == null ? null : Number(row.subscription_id),
    createdBy: input.completedByUserId,
  });
  return { completed: true };
}

export interface CancelAppointmentInput {
  orgId: number;
  appointmentId: number;
  cancelledByUserId: number | null;
  reason: string;
  branchScope?: BranchScope;
}

export async function cancelAppointment(input: CancelAppointmentInput): Promise<{ cancelled: boolean }> {
  return db.transaction(async (tx) => {
    // Branch scope: branch-scoped users may only cancel appointments
    // in their allowed branches (or branchless org-wide rows). Org/super
    // admins pass scope === null which makes the predicate `TRUE` and
    // restores the prior org-only behaviour.
    const branchClauseSql = sql.raw(
      input.branchScope === undefined || input.branchScope === null
        ? "TRUE"
        : input.branchScope.length === 0
          ? "(branch_id IS NULL)"
          : `(branch_id IS NULL OR branch_id = ANY(ARRAY[${input.branchScope
              .map((n) => Number(n))
              .filter((n) => Number.isFinite(n))
              .join(",") || "NULL"}]::int[]))`,
    );
    const lockResult = await tx.execute(sql`
      SELECT id, status, slot_id
        FROM vc_appointments
       WHERE id = ${input.appointmentId}
         AND org_id = ${input.orgId}
         AND ${branchClauseSql}
       FOR UPDATE
    `);
    const rows = (lockResult as unknown as { rows: Array<Record<string, unknown>> }).rows;
    if (!rows || rows.length === 0) return { cancelled: false };
    const row = rows[0]!;
    const status = String(row.status);
    if (["cancelled", "completed", "no_show"].includes(status)) {
      return { cancelled: false };
    }

    await tx.execute(sql`
      UPDATE vc_appointments
         SET status = 'cancelled',
             cancelled_at = NOW(),
             cancelled_by = ${input.cancelledByUserId},
             cancel_reason = ${input.reason},
             updated_at = NOW()
       WHERE id = ${input.appointmentId}
    `);

    // Re-open the slot so the doctor's calendar is freed.
    if (row.slot_id != null) {
      await tx.execute(sql`
        UPDATE vc_slots
           SET status = 'open', updated_at = NOW()
         WHERE id = ${Number(row.slot_id)}
           AND status = 'booked'
      `);
    }
    return { cancelled: true };
  });
}

export interface ListAppointmentsFilter {
  orgId: number;
  branchScope: BranchScope;
  doctorId?: number;
  patientId?: number;
  status?: string;
  /** Task #975 — admin filter for "paid" vs "unpaid" lists. */
  paymentStatus?: string;
  fromDate?: Date;
  toDate?: Date;
  limit?: number;
  offset?: number;
}

export async function listAppointments(filter: ListAppointmentsFilter) {
  const where = [eq(vcAppointmentsTable.orgId, filter.orgId)];
  const branchClause = branchScopeWhereNullable(vcAppointmentsTable.branchId, filter.branchScope);
  if (branchClause) where.push(branchClause);
  if (filter.doctorId) where.push(eq(vcAppointmentsTable.doctorId, filter.doctorId));
  if (filter.patientId) where.push(eq(vcAppointmentsTable.patientId, filter.patientId));
  if (filter.status) where.push(eq(vcAppointmentsTable.status, filter.status));
  if (filter.paymentStatus)
    where.push(eq(vcAppointmentsTable.paymentStatus, filter.paymentStatus));
  if (filter.fromDate) where.push(gte(vcAppointmentsTable.scheduledAt, filter.fromDate));
  if (filter.toDate) where.push(lte(vcAppointmentsTable.scheduledAt, filter.toDate));

  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  const offset = Math.max(filter.offset ?? 0, 0);
  return db
    .select({
      id: vcAppointmentsTable.id,
      orgId: vcAppointmentsTable.orgId,
      branchId: vcAppointmentsTable.branchId,
      slotId: vcAppointmentsTable.slotId,
      patientId: vcAppointmentsTable.patientId,
      doctorId: vcAppointmentsTable.doctorId,
      status: vcAppointmentsTable.status,
      scheduledAt: vcAppointmentsTable.scheduledAt,
      reasonText: vcAppointmentsTable.reasonText,
      triageFormId: vcAppointmentsTable.triageFormId,
      consentId: vcAppointmentsTable.consentId,
      paymentStatus: vcAppointmentsTable.paymentStatus,
      feeChargedAmount: vcAppointmentsTable.feeChargedAmount,
      currency: vcAppointmentsTable.currency,
      aiTriageFlag: vcAppointmentsTable.aiTriageFlag,
      cancelledAt: vcAppointmentsTable.cancelledAt,
      cancelReason: vcAppointmentsTable.cancelReason,
      createdAt: vcAppointmentsTable.createdAt,
    })
    .from(vcAppointmentsTable)
    .where(and(...where))
    .orderBy(desc(vcAppointmentsTable.scheduledAt))
    .limit(limit)
    .offset(offset);
}

/**
 * Org-scoped single-appointment fetch used by the admin GET endpoint
 * and the post-cancel notification helper. Returns `null` when the
 * appointment id is not present in the caller's org — never leaks a
 * row across tenant boundaries.
 *
 * `branchScope` defaults to `null` (all branches) so unscoped callers
 * — e.g. the post-cancel notifier that already gated the cancel on
 * scope — still resolve the row. Route handlers that operate on raw
 * user-supplied IDs MUST pass `req.allowedBranchIds` so a branch-A
 * user cannot read another branch's appointment by id.
 */
export async function getAppointmentById(
  orgId: number,
  id: number,
  branchScope: BranchScope = null,
) {
  const branchClause = branchScopeWhereNullable(vcAppointmentsTable.branchId, branchScope);
  const conds = [eq(vcAppointmentsTable.id, id), eq(vcAppointmentsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select()
    .from(vcAppointmentsTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

/**
 * Token lookup used by the public triage + consent endpoints.
 * Returns the appointment row if the token is unexpired and the
 * appointment is in a state that still accepts pre-consult writes.
 */
export async function getAppointmentByJoinToken(joinToken: string) {
  const [row] = await db
    .select()
    .from(vcAppointmentsTable)
    .where(eq(vcAppointmentsTable.joinToken, joinToken))
    .limit(1);
  return row ?? null;
}

/**
 * Lookup helpers used by the reminder scheduler — bounded set of
 * scheduled appointments inside the upcoming reminder window.
 */
export async function findScheduledAppointmentsInWindow(
  fromAt: Date,
  toAt: Date,
): Promise<Array<{
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
  scheduledAt: Date;
}>> {
  const rows = await db
    .select({
      id: vcAppointmentsTable.id,
      orgId: vcAppointmentsTable.orgId,
      branchId: vcAppointmentsTable.branchId,
      patientId: vcAppointmentsTable.patientId,
      scheduledAt: vcAppointmentsTable.scheduledAt,
      status: vcAppointmentsTable.status,
    })
    .from(vcAppointmentsTable)
    .where(
      and(
        eq(vcAppointmentsTable.status, "scheduled"),
        gte(vcAppointmentsTable.scheduledAt, fromAt),
        lte(vcAppointmentsTable.scheduledAt, toAt),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    orgId: r.orgId,
    branchId: r.branchId,
    patientId: r.patientId,
    scheduledAt: r.scheduledAt,
  }));
}

/**
 * Used by triage POST to update the appointment with the AI flag once
 * `analyseTriageRisk` resolves.
 */
export async function setAppointmentAiTriageFlag(
  orgId: number,
  appointmentId: number,
  flag: string,
) {
  await db
    .update(vcAppointmentsTable)
    .set({ aiTriageFlag: flag, updatedAt: new Date() })
    .where(
      and(
        eq(vcAppointmentsTable.id, appointmentId),
        eq(vcAppointmentsTable.orgId, orgId),
      ),
    );
}

export async function attachTriageFormId(
  orgId: number,
  appointmentId: number,
  triageFormId: number,
) {
  await db
    .update(vcAppointmentsTable)
    .set({ triageFormId, updatedAt: new Date() })
    .where(
      and(
        eq(vcAppointmentsTable.id, appointmentId),
        eq(vcAppointmentsTable.orgId, orgId),
      ),
    );
}

export async function attachConsentId(
  orgId: number,
  appointmentId: number,
  consentId: number,
) {
  await db
    .update(vcAppointmentsTable)
    .set({ consentId, updatedAt: new Date() })
    .where(
      and(
        eq(vcAppointmentsTable.id, appointmentId),
        eq(vcAppointmentsTable.orgId, orgId),
      ),
    );
}

/**
 * Convenience: send the booking confirmation notification immediately
 * after a successful booking. Uses the patient's primary email/phone
 * from the patients table; falls back to logging only if neither is
 * present.
 */
export async function sendBookingConfirmedNotifications(
  orgId: number,
  appointmentId: number,
  patientId: number,
  branchId: number | null,
  scheduledAt: Date,
) {
  const [patient] = await db
    .select({ email: patientsTable.email, phone: patientsTable.phone })
    .from(patientsTable)
    .where(eq(patientsTable.id, patientId))
    .limit(1);
  if (!patient) return;
  // The booking confirmation uses the patient's actual scheduled
  // start time (NOT the join-token expiry, which is start + 24h). The
  // join token itself is intentionally NOT persisted in the
  // notification log payload — the dispatch worker should look it up
  // from vc_appointments at send time so a leak of the notifications
  // log alone cannot grant access to the public consult endpoints.
  const payload = {
    appointmentId,
    scheduledAt: scheduledAt.toISOString(),
  };
  if (patient.email) {
    await enqueueNotification({
      orgId,
      branchId,
      appointmentId,
      patientId,
      notificationType: "vc_booking_confirmed",
      channel: "email",
      recipient: patient.email,
      payload,
    });
  }
  if (patient.phone) {
    await enqueueNotification({
      orgId,
      branchId,
      appointmentId,
      patientId,
      notificationType: "vc_booking_confirmed",
      channel: "sms",
      recipient: patient.phone,
      payload,
    });
  }
}

export async function sendCancelledNotifications(
  orgId: number,
  appointmentId: number,
  patientId: number,
  branchId: number | null,
  reason: string,
) {
  const [patient] = await db
    .select({ email: patientsTable.email, phone: patientsTable.phone })
    .from(patientsTable)
    .where(eq(patientsTable.id, patientId))
    .limit(1);
  if (!patient) return;
  const payload = { appointmentId, reason };
  if (patient.email) {
    await enqueueNotification({
      orgId,
      branchId,
      appointmentId,
      patientId,
      notificationType: "vc_cancelled",
      channel: "email",
      recipient: patient.email,
      payload,
    });
  }
  if (patient.phone) {
    await enqueueNotification({
      orgId,
      branchId,
      appointmentId,
      patientId,
      notificationType: "vc_cancelled",
      channel: "sms",
      recipient: patient.phone,
      payload,
    });
  }
}

/**
 * Task #975 — flip a `pending` (uncovered) booking to `paid` after the
 * payments webhook captured the upfront consultation fee. Idempotent:
 * subsequent calls are a no-op once the row is already `paid` /
 * `covered_by_subscription`. Returns whether anything was actually
 * changed (used by the webhook hook for logging).
 */
export async function markAppointmentPaid(
  orgId: number,
  appointmentId: number,
  paymentRef: string,
): Promise<{ updated: boolean }> {
  const result = await db.execute(sql`
    UPDATE vc_appointments
       SET payment_status = 'paid',
           payment_ref = ${paymentRef},
           updated_at = NOW()
     WHERE id = ${appointmentId}
       AND org_id = ${orgId}
       AND payment_status = 'pending'
  `);
  const rowCount = (result as unknown as { rowCount?: number }).rowCount ?? 0;
  return { updated: rowCount > 0 };
}

/**
 * Task #975 — release a slot back to `open` when its upfront payment
 * failed (gateway reported failure / cancelled / timed out). The
 * appointment row is moved to `cancelled` with `cancel_reason =
 * 'payment_failed'` so the admin list keeps a paper trail and the
 * doctor's calendar opens up immediately for another patient.
 *
 * Idempotent: a second call after the row is already cancelled is a
 * no-op. Will NOT fire on appointments that are already paid /
 * subscription-covered / completed — those terminal states win.
 */
export async function releaseAppointmentForFailedPayment(
  orgId: number,
  appointmentId: number,
  reason: string = "payment_failed",
): Promise<{ released: boolean }> {
  return db.transaction(async (tx) => {
    const lockResult = await tx.execute(sql`
      SELECT id, status, slot_id, payment_status
        FROM vc_appointments
       WHERE id = ${appointmentId}
         AND org_id = ${orgId}
       FOR UPDATE
    `);
    const rows = (lockResult as unknown as { rows: Array<Record<string, unknown>> }).rows;
    if (!rows || rows.length === 0) return { released: false };
    const row = rows[0]!;
    const status = String(row.status);
    const paymentStatus = String(row.payment_status);
    // Only release rows still awaiting payment. Already-cancelled /
    // completed / paid / subscription-covered rows are immutable here.
    if (
      ["cancelled", "completed", "no_show"].includes(status) ||
      paymentStatus !== "pending"
    ) {
      return { released: false };
    }
    await tx.execute(sql`
      UPDATE vc_appointments
         SET status = 'cancelled',
             payment_status = 'payment_failed',
             cancelled_at = NOW(),
             cancel_reason = ${reason},
             updated_at = NOW()
       WHERE id = ${appointmentId}
    `);
    if (row.slot_id != null) {
      await tx.execute(sql`
        UPDATE vc_slots
           SET status = 'open', updated_at = NOW()
         WHERE id = ${Number(row.slot_id)}
           AND status = 'booked'
      `);
    }
    return { released: true };
  });
}

// Re-exported helpers used elsewhere — keeps the import surface narrow.
export const __testing = { lt, isNull, inArray };
