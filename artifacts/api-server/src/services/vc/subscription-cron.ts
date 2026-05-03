/**
 * VC subscription cron jobs (Task #961 §6).
 *
 * Four idempotent ticks; all run on the existing single-process
 * `setInterval` cadence used by `reminders.ts`. The handlers themselves
 * are de-duped via either:
 *   - The notifications-log partial unique index (expiry warnings).
 *   - SQL UPDATE filters on `status = 'active' AND end_date < now`
 *     (renewal — repeat ticks see the row in `expired` and skip).
 *   - A 7-day lookback in `vc_notifications_log` (upsell).
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  findExpiringSubscriptions,
  findRenewableSubscriptions,
  renewSubscription,
  getPatientContact,
  type Cycle,
} from "./subscriptions";
import { runUpsellSweep } from "./billing";
import { dispatchPendingSubscriptionNotifications } from "./notifications-dispatcher";

const TICK_MINUTES = Number(process.env["VC_SUB_CRON_MINUTES"] ?? "60");
const TICK_MS = Math.max(1, TICK_MINUTES) * 60 * 1000;

let timer: NodeJS.Timeout | null = null;
let isRunning = false;

/**
 * Send the 7-day expiry warning on BOTH WhatsApp + Email per spec
 * (Task #961 §6). Each (channel, subscription) pair is dedup'd
 * separately so the cron is safe to re-run.
 */
export async function runExpiryWarning(now: Date = new Date()): Promise<{ scanned: number; enqueued: number }> {
  const rows = await findExpiringSubscriptions(now, 7);
  let enqueued = 0;
  for (const r of rows) {
    const orgId = Number(r.org_id);
    const branchId = r.branch_id == null ? null : Number(r.branch_id);
    const patientId = Number(r.patient_id);
    const subId = Number(r.id);
    const contact = await getPatientContact(patientId);
    const channels: Array<{ channel: "whatsapp" | "email"; recipient: string }> = [];
    if (contact?.phone) channels.push({ channel: "whatsapp", recipient: contact.phone });
    if (contact?.email) channels.push({ channel: "email", recipient: contact.email });
    if (channels.length === 0) continue;
    // Pull plan price + currency so the dispatcher can render them in
    // the WhatsApp + email body. The expiry SELECT above doesn't carry
    // them so we look them up once per subscription here.
    let priceAmount: string | null = null;
    let currency: string | null = null;
    try {
      const pr = await db.execute(sql`
        SELECT p.price_amount, p.currency
          FROM vc_subscription_plans p
          JOIN vc_patient_subscriptions s ON s.plan_id = p.id
         WHERE s.id = ${subId}
         LIMIT 1
      `);
      const prRow = (pr as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
      if (prRow) {
        priceAmount = prRow.price_amount == null ? null : String(prRow.price_amount);
        currency = prRow.currency == null ? null : String(prRow.currency);
      }
    } catch {
      /* best-effort; the dispatcher tolerates missing price */
    }
    for (const c of channels) {
      try {
        const existing = await db.execute(sql`
          SELECT id FROM vc_notifications_log
           WHERE org_id = ${orgId}
             AND patient_id = ${patientId}
             AND notification_type = 'vc_subscription_expiry_7d'
             AND channel = ${c.channel}
             AND (payload->>'subscriptionId')::int = ${subId}
           LIMIT 1
        `);
        if ((existing as unknown as { rows: unknown[] }).rows.length > 0) continue;
        const ins = await db.execute(sql`
          INSERT INTO vc_notifications_log
            (org_id, branch_id, appointment_id, patient_id,
             notification_type, channel, status, recipient,
             template_key, payload)
          VALUES
            (${orgId}, ${branchId}, NULL, ${patientId},
             'vc_subscription_expiry_7d', ${c.channel}, 'queued', ${c.recipient},
             'vc_subscription_expiry_7d',
             ${JSON.stringify({
               subscriptionId: subId,
               planName: r.plan_name,
               endDate: r.end_date,
               autoRenew: r.auto_renew,
               priceAmount,
               currency,
             })}::jsonb)
          RETURNING id
        `);
        if ((ins as unknown as { rows: unknown[] }).rows.length > 0) enqueued += 1;
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[VC Sub Cron] expiry warning failed for sub:", subId, c.channel, e);
      }
    }
  }
  return { scanned: rows.length, enqueued };
}

/**
 * Reconcile any *completed* vc_appointments rows from the last 24h
 * that are missing a `vc_consultation` patient_bills row. This is
 * the durable retry path that backstops the inline call from
 * `completeAppointment`/`postConsultationBilling` — if that call
 * silently swallowed an error (DB blip, missing seq, etc.) the next
 * cron tick re-runs it.
 *
 * Scope is intentionally `status = 'completed'` (not also
 * 'in_consultation' / 'scheduled') so booking-time and in-progress
 * rows never produce a vc_consultation invoice. Idempotency is the
 * partial-unique `vc_appt_bill_id_uq` index on
 * `vc_appointments.bill_id`.
 */
export async function runMissedBillingSweep(now: Date = new Date()): Promise<{ scanned: number; recovered: number }> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const r = await db.execute(sql`
    SELECT a.id AS appointment_id, a.org_id, a.branch_id, a.patient_id, a.doctor_id,
           a.subscription_covered, a.subscription_id, s.fee_amount AS slot_fee
      FROM vc_appointments a
      LEFT JOIN vc_slots s ON s.id = a.slot_id
     WHERE a.updated_at >= ${since}::timestamptz
       AND a.status = 'completed'
       AND a.bill_id IS NULL
     LIMIT 200
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
  let recovered = 0;
  if (rows.length === 0) return { scanned: 0, recovered: 0 };
  const { postConsultationBilling } = await import("./appointments");
  for (const row of rows) {
    try {
      await postConsultationBilling({
        orgId: Number(row.org_id),
        branchId: row.branch_id == null ? null : Number(row.branch_id),
        appointmentId: Number(row.appointment_id),
        patientId: Number(row.patient_id),
        doctorId: Number(row.doctor_id),
        slotFeeAmount: row.slot_fee == null ? null : String(row.slot_fee),
        subscriptionCovered: Boolean(row.subscription_covered),
        subscriptionId: row.subscription_id == null ? null : Number(row.subscription_id),
        createdBy: null,
      });
      recovered += 1;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Sub Cron] missed-billing recovery failed for appt:", row.appointment_id, e);
    }
  }
  return { scanned: rows.length, recovered };
}

/**
 * Roll past-end-date subs forward (auto-renew) or expire them. Carry-
 * forward is applied as part of `renewSubscription` per plan settings.
 */
export async function runAutoRenewal(now: Date = new Date()): Promise<{ scanned: number; renewed: number; expired: number }> {
  const rows = await findRenewableSubscriptions(now);
  let renewed = 0;
  let expired = 0;
  for (const raw of rows) {
    const oldRow = {
      id: Number(raw.id),
      org_id: Number(raw.org_id),
      branch_id: raw.branch_id == null ? null : Number(raw.branch_id),
      patient_id: Number(raw.patient_id),
      plan_id: Number(raw.plan_id),
      plan_code_snapshot: String(raw.plan_code_snapshot),
      end_date: String(raw.end_date),
      auto_renew: Boolean(raw.auto_renew),
      visits_allowed: raw.visits_allowed == null ? null : Number(raw.visits_allowed),
      visits_used: Number(raw.visits_used ?? 0),
      carry_forward_visits: Number(raw.carry_forward_visits ?? 0),
      cycle: String(raw.cycle) as Cycle,
      price_amount: String(raw.price_amount),
      currency: String(raw.currency),
      carry_forward: Boolean(raw.carry_forward),
      carry_forward_max: raw.carry_forward_max == null ? null : Number(raw.carry_forward_max),
    };
    try {
      const r = await renewSubscription({ oldRow });
      if (r.newSubscriptionId == null) expired += 1;
      else renewed += 1;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Sub Cron] renewal failed for sub:", oldRow.id, e);
    }
  }
  return { scanned: rows.length, renewed, expired };
}

/**
 * Top-level tick that fans out into the four sub-jobs. Errors in any
 * one job are caught + logged so the others still run.
 */
export async function runVcSubscriptionTick(now: Date = new Date()) {
  const results: Record<string, unknown> = {};
  try {
    results.expiry = await runExpiryWarning(now);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Sub Cron] expiry tick failed:", e);
  }
  try {
    results.renewal = await runAutoRenewal(now);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Sub Cron] renewal tick failed:", e);
  }
  try {
    results.upsell = await runUpsellSweep(now);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Sub Cron] upsell tick failed:", e);
  }
  try {
    results.missedBilling = await runMissedBillingSweep(now);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Sub Cron] missed-billing tick failed:", e);
  }
  // Drain any rows the expiry/upsell sweeps just enqueued so the
  // patient actually receives the message in the same tick. Failures
  // are caught so a flaky provider doesn't break the cron loop.
  try {
    results.dispatch = await dispatchPendingSubscriptionNotifications();
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[VC Sub Cron] notification dispatch failed:", e);
  }
  return results;
}

export function startVcSubscriptionScheduler(): void {
  if (timer != null || isRunning) return;
  if (process.env["VC_SUB_CRON_DISABLED"] === "1") return;
  isRunning = true;
  timer = setInterval(() => {
    runVcSubscriptionTick().catch((e) => {
      // eslint-disable-next-line no-console
      console.error("[VC Sub Cron] tick failed:", e);
    });
  }, TICK_MS);
  // eslint-disable-next-line no-console
  console.log(`[VC Sub Cron] Subscription cron started (every ${TICK_MINUTES}m).`);
}

export function stopVcSubscriptionScheduler(): void {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
  isRunning = false;
}
