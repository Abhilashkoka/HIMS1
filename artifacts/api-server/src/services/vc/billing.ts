/**
 * VC consultation billing — writes the `patient_bills` row that
 * Finance / receivables reports consume so VC consultations show up
 * alongside OPD/IPD/lab bills with no special-case branching.
 *
 * Two paths:
 *   - Plan-covered: net = ₹0, items carry an explicit "VC Consultation
 *     Fee" + "Plan Discount" pair so the printed invoice still shows
 *     the gross fee being waived (auditors require a paper trail of
 *     the discount, not just a zero net).
 *   - Pay-per-session: simple flat fee mirroring the slot's
 *     `fee_amount`; no GST split (telemed fees are typically inclusive
 *     and the OPD GST lookup wouldn't apply anyway).
 *
 * After an uncovered invoice we run the upsell sweep (Task #961 §8):
 * if this patient has hit the 4-consults-in-30-days threshold AND
 * isn't already on a plan, we ask AI Function 11 for talking points
 * and enqueue a WhatsApp upsell message.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  findUpsellCandidates,
  getPatientSpendLast30d,
  getPatientContact,
  lookupActiveSubscription,
  suggestCheapestPlanFor,
} from "./subscriptions";
import { suggestSubscriptionUpsell } from "./ai-service";
import {
  createPatientBillRow,
  type CreatePatientBillItem,
} from "../billing/create-bill";

export interface CreateVcConsultationInvoiceInput {
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  patientId: number;
  doctorId: number;
  /** Major-units rupee amount the slot was priced at. */
  feeAmount: number;
  subscriptionCovered: boolean;
  subscriptionId: number | null;
  /** Display label used on the invoice line; defaults to `"VC Plan"`. */
  planName?: string | null;
  createdBy: number | null;
}

/**
 * Pull the plan validity + visit usage that we surface on the
 * covered-consult invoice line. Returns null if the subscription was
 * deleted between booking + billing — the caller falls back to a
 * generic "Plan Covered" line.
 */
async function getSubscriptionInvoiceContext(subscriptionId: number): Promise<
  { planName: string; startDate: string; endDate: string; visitsAllowed: number | null; visitsUsed: number } | null
> {
  const r = await db.execute(sql`
    SELECT s.start_date, s.end_date, s.visits_allowed, s.visits_used,
           p.plan_name
      FROM vc_patient_subscriptions s
      JOIN vc_subscription_plans p ON p.id = s.plan_id
     WHERE s.id = ${subscriptionId}
     LIMIT 1
  `);
  const row = (r as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
  if (!row) return null;
  return {
    planName: String(row.plan_name),
    startDate: String(row.start_date),
    endDate: String(row.end_date),
    visitsAllowed: row.visits_allowed == null ? null : Number(row.visits_allowed),
    visitsUsed: Number(row.visits_used ?? 0),
  };
}

export interface CreatedVcInvoice {
  billId: number;
  billNumber: string;
  netAmount: number;
  paymentStatus: string;
  zeroInvoice: boolean;
}

/**
 * Pull the active OPD GST rate from `service_rate_master`. Mirrors the
 * lookup used by `routes/billing-engine.ts` for OPD/appointment
 * billing so VC consultations carry the same effective tax rate as a
 * walk-in OPD consult. Returns 0 when no GST-applicable OPD rate row
 * exists (e.g. test fixtures with no rate-master configured).
 */
async function lookupVcGstRate(orgId: number): Promise<number> {
  void orgId; // placeholder for future per-org tax tenancy
  const r = await db.execute(sql`
    SELECT gst_rate FROM service_rate_master
     WHERE department = 'OPD' AND is_gst_applicable = true AND is_active = true
     ORDER BY id ASC
     LIMIT 1
  `);
  const rows = (r as unknown as { rows: Array<{ gst_rate?: string | number | null }> }).rows;
  if (!rows.length) return 0;
  return Number(rows[0]?.gst_rate ?? 0);
}

/**
 * Insert the bill row. Returns the created row's id so callers can
 * cross-reference (e.g. tests) and so we can chain the upsell trigger.
 *
 * Uses the shared `createPatientBillRow` helper (extracted from
 * `routes/billing-engine.ts`) so VC bills go through the same code
 * path as OPD/IPD bills — one bill_number sequence, one
 * `billing.posted` event emitter, one INSERT shape.
 */
export async function createVcConsultationInvoice(
  input: CreateVcConsultationInvoiceInput,
): Promise<CreatedVcInvoice> {
  // Hard idempotency: if the appointment already carries a bill_id we
  // re-fetch and return that bill rather than writing a duplicate.
  // Both the inline post-booking call and the runMissedBillingSweep
  // cron compete here under retry conditions; the partial unique index
  // on `vc_appointments.bill_id` is the underlying safety net.
  const existing = await db.execute(sql`
    SELECT a.bill_id, b.bill_number, b.net_amount, b.payment_status
      FROM vc_appointments a
      LEFT JOIN patient_bills b ON b.id = a.bill_id
     WHERE a.id = ${input.appointmentId}
       AND a.bill_id IS NOT NULL
     LIMIT 1
  `);
  const existingRow = (existing as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
  if (existingRow && existingRow.bill_id != null) {
    return {
      billId: Number(existingRow.bill_id),
      billNumber: String(existingRow.bill_number ?? ""),
      netAmount: Number(existingRow.net_amount ?? 0),
      paymentStatus: String(existingRow.payment_status ?? "pending"),
      zeroInvoice: input.subscriptionCovered,
    };
  }

  const planName = input.planName ?? "VC Plan";
  const fee = Math.round(Math.max(0, input.feeAmount) * 100) / 100;

  // Tax: covered consults net to ₹0 so GST is moot; uncovered ones
  // follow the same OPD GST rate the billing engine applies to walk-in
  // consults so VC bills don't show up tax-free in finance reports.
  const gstRate = input.subscriptionCovered ? 0 : await lookupVcGstRate(input.orgId);
  const grossWithGst = Math.round(fee * (1 + gstRate / 100) * 100) / 100;

  let coveredPlanLabel = planName;
  let coveredValidityLine: CreatePatientBillItem | null = null;
  if (input.subscriptionCovered && input.subscriptionId != null) {
    const ctx = await getSubscriptionInvoiceContext(input.subscriptionId);
    if (ctx) {
      coveredPlanLabel = ctx.planName;
      const visitsLabel =
        ctx.visitsAllowed == null
          ? `Visits used: ${ctx.visitsUsed + 1} (unlimited)`
          : `Visits used: ${ctx.visitsUsed + 1}/${ctx.visitsAllowed}`;
      coveredValidityLine = {
        serviceName: `Plan: ${ctx.planName} · Valid ${ctx.startDate} → ${ctx.endDate} · ${visitsLabel}`,
        quantity: 1,
        unitRate: 0,
        gstRate: 0,
      };
    }
  }

  const items: CreatePatientBillItem[] = input.subscriptionCovered
    ? [
        { serviceName: "VC Consultation Fee", quantity: 1, unitRate: fee, gstRate: 0 },
        { serviceName: `Plan Discount — ${coveredPlanLabel}`, quantity: 1, unitRate: -fee, gstRate: 0 },
        ...(coveredValidityLine ? [coveredValidityLine] : []),
      ]
    : [{ serviceName: "VC Consultation Fee", quantity: 1, unitRate: fee, gstRate }];

  // Plan-covered totals must explicitly equal subtotal=fee, discount=fee,
  // net=0; the generic line-totals helper would otherwise sum the two
  // ±fee items to a subtotal of zero with no discount, which hides the
  // waiver from finance reports.
  const created = await createPatientBillRow({
    orgId: input.orgId,
    branchId: input.branchId,
    patientId: input.patientId,
    doctorId: input.doctorId,
    billType: "vc_consultation",
    items,
    createdBy: input.createdBy,
    paymentStatus: input.subscriptionCovered ? "PLAN_COVERED" : "pending",
    amountPaid: input.subscriptionCovered ? 0 : 0,
    balanceDue: input.subscriptionCovered ? 0 : grossWithGst,
    totalsOverride: input.subscriptionCovered
      ? { subtotal: fee, discountAmount: fee, taxableAmount: 0, gstAmount: 0, netAmount: 0 }
      : undefined,
  });
  const billId = created.id;
  const billNumber = created.bill_number;
  const netAmount = Number(created.net_amount);
  const paymentStatus = created.payment_status;

  // Stamp the linkage back so a re-run sees `bill_id IS NOT NULL` and
  // short-circuits via the early-out above. The partial unique index
  // also guarantees only one bill per appointment row.
  try {
    await db.execute(sql`
      UPDATE vc_appointments
         SET bill_id = ${billId}
       WHERE id = ${input.appointmentId} AND bill_id IS NULL
    `);
  } catch {
    /* unique-violation racer: another writer beat us, harmless */
  }

  // Fire-and-forget the upsell trigger when the bill is uncovered. We
  // never let an upsell failure surface to the booking flow.
  if (!input.subscriptionCovered) {
    void triggerPostBillingUpsell({
      orgId: input.orgId,
      branchId: input.branchId,
      patientId: input.patientId,
    }).catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[VC Billing] upsell trigger failed:", e);
    });
  }

  return {
    billId,
    billNumber,
    netAmount,
    paymentStatus,
    zeroInvoice: input.subscriptionCovered,
  };
}

/**
 * Post-billing upsell sweep for a single patient. Idempotency lives in
 * the notifications log: the partial unique index on
 * `(appointment_id, notification_type, channel)` is keyed by appointment
 * id which we don't have here, so we instead store a synthetic key in
 * the payload and dedupe on the patient + day in the consumer. For the
 * MVP we simply skip if an upsell was already enqueued in the last 7
 * days.
 */
async function triggerPostBillingUpsell(args: {
  orgId: number;
  branchId: number | null;
  patientId: number;
}): Promise<void> {
  const now = new Date();
  const sub = await lookupActiveSubscription(args.orgId, args.patientId);
  if (sub.subscribed) return;

  const spend = await getPatientSpendLast30d(args.orgId, args.patientId, now);
  if (spend.consultationsLast30Days < 4) return;

  // Has an upsell already been sent in the last 7 days? If yes, skip.
  const recent = await db.execute(sql`
    SELECT id FROM vc_notifications_log
     WHERE org_id = ${args.orgId}
       AND patient_id = ${args.patientId}
       AND notification_type = 'vc_subscription_upsell'
       AND created_at >= NOW() - INTERVAL '7 days'
     LIMIT 1
  `);
  if ((recent as unknown as { rows: unknown[] }).rows.length > 0) return;

  const plan = await suggestCheapestPlanFor(args.orgId, spend.consultationsLast30Days);
  if (!plan) return;

  // Best-effort AI talking points; if AI is disabled / errors, fall back
  // to a generic message.
  let talkingPoints: string | null = null;
  try {
    const ai = await suggestSubscriptionUpsell(
      {
        currentTier: "pay_per_session",
        consultationsLast90Days: spend.consultationsLast30Days,
        averageMonthlySpend: spend.totalSpent,
      },
      { orgId: args.orgId, branchId: args.branchId, patientId: args.patientId },
    );
    if (ai.success) {
      const out = ai.data as Record<string, unknown>;
      talkingPoints = typeof out.talking_points === "string"
        ? out.talking_points
        : Array.isArray(out.talking_points)
          ? out.talking_points.join(" • ")
          : null;
    }
  } catch {
    /* ignore — fall through to default */
  }

  const contact = await getPatientContact(args.patientId);
  if (!contact?.phone) return;

  const message =
    talkingPoints ??
    `You've had ${spend.consultationsLast30Days} consultations in the last 30 days. ` +
      `Switch to ${plan.planName} (${plan.currency} ${plan.priceAmount}) and your visits ` +
      `would be covered for the cycle.`;

  // We don't have an appointmentId here — leave it NULL so the
  // vc_nlog_appt_fk FK isn't tripped. The dispatcher reads
  // `payload.message`.
  await db.execute(sql`
    INSERT INTO vc_notifications_log
      (org_id, branch_id, appointment_id, patient_id,
       notification_type, channel, status, recipient,
       template_key, payload)
    VALUES
      (${args.orgId}, ${args.branchId}, NULL, ${args.patientId},
       'vc_subscription_upsell', 'whatsapp', 'queued', ${contact.phone},
       'vc_subscription_upsell',
       ${JSON.stringify({
         planId: plan.id,
         planName: plan.planName,
         priceAmount: String(plan.priceAmount),
         currency: plan.currency,
         talkingPoints: talkingPoints,
         message,
       })}::jsonb)
  `);
}

/**
 * Bulk version used by the cron: scans the last 30 days for upsell
 * candidates and enqueues messages for everyone over the threshold.
 * Calls the same per-patient logic so de-duplication is identical.
 */
export async function runUpsellSweep(now: Date = new Date()): Promise<{ candidates: number; enqueued: number }> {
  const candidates = await findUpsellCandidates(now);
  let enqueued = 0;
  for (const c of candidates) {
    try {
      const before = await db.execute(sql`
        SELECT COUNT(*)::int AS c FROM vc_notifications_log
         WHERE org_id = ${c.orgId} AND patient_id = ${c.patientId}
           AND notification_type = 'vc_subscription_upsell'
           AND created_at >= NOW() - INTERVAL '7 days'
      `);
      const already = Number((before as unknown as { rows: Array<{ c: number }> }).rows[0]?.c ?? 0);
      if (already > 0) continue;
      await triggerPostBillingUpsell({
        orgId: c.orgId,
        branchId: c.branchId,
        patientId: c.patientId,
      });
      enqueued += 1;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Billing] upsell sweep failed for patient:", c.patientId, e);
    }
  }
  return { candidates: candidates.length, enqueued };
}

/**
 * Subscription purchase / renewal invoice. Called from the payments
 * webhook activator (paid plans) and from the free-plan / renewal
 * immediate-active paths. Idempotent: a `(patient_id, bill_type,
 * source_subscription_id)` SELECT before INSERT prevents double-billing
 * if the webhook fires twice.
 */
export async function generateSubscriptionInvoice(args: {
  subscriptionId: number;
  isRenewal: boolean;
  createdBy?: number | null;
}): Promise<{ billId: number; billNumber: string } | null> {
  const r = await db.execute(sql`
    SELECT s.id, s.org_id, s.branch_id, s.patient_id, s.start_date, s.end_date,
           s.visits_allowed, s.price_paid, s.currency, s.payment_ref, s.invoice_bill_id,
           p.plan_name, p.cycle, p.plan_type
      FROM vc_patient_subscriptions s
      JOIN vc_subscription_plans p ON p.id = s.plan_id
     WHERE s.id = ${args.subscriptionId}
     LIMIT 1
  `);
  const sub = (r as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
  if (!sub) return null;

  if (sub.invoice_bill_id != null) return null;
  const billType = args.isRenewal ? "vc_subscription_renewal" : "vc_subscription";

  const price = Number(sub.price_paid ?? 0);
  const visitsLabel =
    sub.visits_allowed == null ? "unlimited visits" : `${Number(sub.visits_allowed)} visits`;
  const items: CreatePatientBillItem[] = [
    {
      serviceName: `${args.isRenewal ? "Renewal" : "Subscription"}: ${String(sub.plan_name)} (${String(sub.cycle)})`,
      quantity: 1,
      unitRate: price,
      gstRate: 0,
    },
    {
      serviceName: `Validity ${String(sub.start_date)} → ${String(sub.end_date)} · ${visitsLabel}`,
      quantity: 1,
      unitRate: 0,
      gstRate: 0,
    },
  ];

  const created = await createPatientBillRow({
    orgId: Number(sub.org_id),
    branchId: sub.branch_id == null ? null : Number(sub.branch_id),
    patientId: Number(sub.patient_id),
    doctorId: null,
    billType,
    items,
    createdBy: args.createdBy ?? null,
    paymentStatus: price === 0 ? "PLAN_COVERED" : "paid",
    amountPaid: price,
    balanceDue: 0,
  });
  // Stamp the bill_id back so a re-run sees `invoice_bill_id IS NOT NULL`
  // and skips. The unique partial index on this column also prevents
  // racing duplicate writes between webhook + cron retries.
  try {
    await db.execute(sql`
      UPDATE vc_patient_subscriptions
         SET invoice_bill_id = ${created.id}, updated_at = NOW()
       WHERE id = ${args.subscriptionId} AND invoice_bill_id IS NULL
    `);
  } catch {
    /* unique-violation racer: another process beat us, harmless */
  }
  return { billId: created.id, billNumber: created.bill_number };
}

export const __testing = { lookupVcGstRate, triggerPostBillingUpsell };
