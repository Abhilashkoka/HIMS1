/**
 * VC notifications dispatcher.
 *
 * Picks rows out of `vc_notifications_log` that are still in
 * `status='queued'`, renders them per-type, hands them to the
 * appropriate provider seam (SMS / email / WhatsApp), and flips the
 * row to `sent` (with `sent_at` + `provider_message_id`) or `failed`
 * (with `failed_at` + `error_message`).
 *
 * Two dispatcher entry points share this machinery:
 *   - `dispatchPendingSubscriptionNotifications` (Task #984) — drains
 *     `vc_subscription_expiry_7d` + `vc_subscription_upsell` rows.
 *   - `dispatchPendingReminderNotifications`     (Task #976) — drains
 *     the appointment-lifecycle types that the reminder cron and
 *     booking flow enqueue: `vc_reminder_24h`, `vc_reminder_1h`,
 *     `vc_ready_15min`, `vc_booking_confirmed`, `vc_cancelled`.
 *
 * Provider seams (all override-able for tests):
 *   - SMS      → `setSmsProvider`     / default HTTP provider needs
 *                `VC_SMS_PROVIDER_URL` + `VC_SMS_API_TOKEN`.
 *   - WhatsApp → `setWhatsAppProvider`/ default HTTP provider needs
 *                `VC_WHATSAPP_PROVIDER_URL` + `VC_WHATSAPP_API_TOKEN`.
 *   - Email    → shared `services/email.ts` (`sendMail`). Requires
 *                SMTP_HOST + SMTP_PORT + SMTP_FROM. Without them rows
 *                flip to `failed` with a clear error_message — we
 *                deliberately do NOT pretend a missing transport
 *                "succeeded".
 *
 * Concurrency: rows are claimed atomically with
 *   UPDATE ... SET status='sending' WHERE id=? AND status='queued'
 * RETURNING the claimed row, so two concurrent dispatchers never
 * double-send the same row.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { sendMail, isEmailConfigured } from "../email";

// ── Type taxonomy ─────────────────────────────────────────────────────

export type SubscriptionNotificationType =
  | "vc_subscription_expiry_7d"
  | "vc_subscription_upsell";

export type ReminderNotificationType =
  | "vc_reminder_24h"
  | "vc_reminder_1h"
  | "vc_ready_15min"
  | "vc_booking_confirmed"
  | "vc_cancelled";

export type DispatchableNotificationType =
  | SubscriptionNotificationType
  | ReminderNotificationType;

export const DISPATCHABLE_NOTIFICATION_TYPES: ReadonlyArray<DispatchableNotificationType> = [
  "vc_subscription_expiry_7d",
  "vc_subscription_upsell",
  "vc_reminder_24h",
  "vc_reminder_1h",
  "vc_ready_15min",
  "vc_booking_confirmed",
  "vc_cancelled",
];

const SUBSCRIPTION_TYPES: ReadonlyArray<SubscriptionNotificationType> = [
  "vc_subscription_expiry_7d",
  "vc_subscription_upsell",
];

const REMINDER_TYPES: ReadonlyArray<ReminderNotificationType> = [
  "vc_reminder_24h",
  "vc_reminder_1h",
  "vc_ready_15min",
  "vc_booking_confirmed",
  "vc_cancelled",
];

// ── Provider seams ────────────────────────────────────────────────────

export interface OutboundMessage {
  to: string;
  body: string;
}
export interface ProviderSendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}
export interface MessageProvider {
  send(msg: OutboundMessage): Promise<ProviderSendResult>;
}

export type WhatsAppMessage = OutboundMessage;
export type WhatsAppSendResult = ProviderSendResult;
export type WhatsAppProvider = MessageProvider;
export type SmsMessage = OutboundMessage;
export type SmsSendResult = ProviderSendResult;
export type SmsProvider = MessageProvider;

/**
 * Build a default HTTP-backed provider. POSTs `{ to, body }` to a
 * provider URL with a bearer token. When the env vars aren't set the
 * provider reports failure — the dispatcher flips the row to `failed`
 * with a clear error_message so an operator can spot and reconfigure
 * rather than silently dropping messages.
 */
function buildHttpProvider(label: string, urlEnv: string, tokenEnv: string): MessageProvider {
  return {
    async send(msg) {
      const url = process.env[urlEnv];
      const token = process.env[tokenEnv];
      if (!url || !token) {
        return {
          ok: false,
          error: `${label} provider not configured (set ${urlEnv} + ${tokenEnv})`,
        };
      }
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ to: msg.to, body: msg.body }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          return {
            ok: false,
            error: `${label} provider HTTP ${res.status}: ${text.slice(0, 200)}`,
          };
        }
        const json = (await res.json().catch(() => ({}))) as {
          id?: string;
          message_id?: string;
        };
        return { ok: true, providerMessageId: json.id ?? json.message_id };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}

const httpWhatsAppProvider = buildHttpProvider(
  "whatsapp",
  "VC_WHATSAPP_PROVIDER_URL",
  "VC_WHATSAPP_API_TOKEN",
);
const httpSmsProvider = buildHttpProvider("sms", "VC_SMS_PROVIDER_URL", "VC_SMS_API_TOKEN");

let whatsappProvider: MessageProvider = httpWhatsAppProvider;
let smsProvider: MessageProvider = httpSmsProvider;

export function setWhatsAppProvider(p: MessageProvider): void {
  whatsappProvider = p;
}
export function resetWhatsAppProvider(): void {
  whatsappProvider = httpWhatsAppProvider;
}
export function setSmsProvider(p: MessageProvider): void {
  smsProvider = p;
}
export function resetSmsProvider(): void {
  smsProvider = httpSmsProvider;
}

// ── Row + render plumbing ─────────────────────────────────────────────

/**
 * Read-only accessor for the active WhatsApp provider. Used by the
 * booking-notifications dispatcher (Task #979) so it shares the same
 * (mockable) seam without needing its own provider variable.
 */
export function getWhatsAppProvider(): WhatsAppProvider {
  return whatsappProvider;
}

interface QueuedRow {
  id: number;
  org_id: number;
  branch_id: number | null;
  appointment_id: number | null;
  patient_id: number | null;
  notification_type: DispatchableNotificationType;
  channel: "email" | "whatsapp" | "sms" | "push";
  recipient: string;
  payload: Record<string, unknown> | null;
}

interface RenderedMessage {
  subject: string;
  text: string;
  html: string;
}

function pickString(payload: Record<string, unknown> | null, key: string): string | null {
  if (!payload) return null;
  const v = payload[key];
  if (typeof v === "string" && v.length > 0) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * Escape user/payload-supplied strings before interpolating them into
 * an HTML email body. Plan names and AI talking points originate from
 * operator/AI input and could in theory contain `<`, `>`, `&`, quotes,
 * so we defensively HTML-escape every interpolated field.
 */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatPrice(payload: Record<string, unknown> | null): string | null {
  const price = pickString(payload, "priceAmount");
  if (!price) return null;
  const currency = pickString(payload, "currency") ?? "INR";
  return `${currency} ${price}`;
}

/** Render the expiry-warning template. Includes plan name, end date, plan price. */
function renderExpiry(row: QueuedRow): RenderedMessage {
  const p = row.payload ?? {};
  const planName = pickString(p, "planName") ?? "your VC plan";
  const endDate = pickString(p, "endDate") ?? "soon";
  const autoRenew = Boolean(p["autoRenew"]);
  const price = formatPrice(p);
  const subject = `Your ${planName} subscription expires on ${endDate}`;
  const action = autoRenew
    ? `It will auto-renew on ${endDate}${price ? ` (${price})` : ""} unless you cancel.`
    : `Renew now${price ? ` for ${price}` : ""} to keep your benefits — your plan ends on ${endDate}.`;
  const text = [
    `Hi,`,
    ``,
    `This is a reminder that your subscription "${planName}" expires on ${endDate}.`,
    price ? `Plan price: ${price}.` : null,
    action,
    ``,
    `— Your care team`,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
  const ePlanName = escapeHtml(planName);
  const eEndDate = escapeHtml(endDate);
  const ePrice = price ? escapeHtml(price) : null;
  const eAction = escapeHtml(action);
  const html = `<p>Hi,</p>
<p>This is a reminder that your subscription <strong>${ePlanName}</strong> expires on <strong>${eEndDate}</strong>.</p>
${ePrice ? `<p>Plan price: <strong>${ePrice}</strong>.</p>` : ""}
<p>${eAction}</p>
<p>— Your care team</p>`;
  return { subject, text, html };
}

/** Render the upsell template. Includes plan name, price, and AI talking points (when present). */
function renderUpsell(row: QueuedRow): RenderedMessage {
  const p = row.payload ?? {};
  const planName = pickString(p, "planName") ?? "our subscription plan";
  const price = formatPrice(p);
  const talkingPoints = pickString(p, "talkingPoints");
  const baseMessage =
    pickString(p, "message") ??
    `Switch to ${planName}${price ? ` (${price})` : ""} and your consultations would be covered for the cycle.`;
  const subject = `Save on your consultations with ${planName}${price ? ` (${price})` : ""}`;
  const lines = [
    `Hi,`,
    ``,
    baseMessage,
    price && !baseMessage.includes(price) ? `Plan: ${planName} — ${price}.` : null,
    talkingPoints && talkingPoints !== baseMessage ? talkingPoints : null,
    ``,
    `— Your care team`,
  ].filter((l): l is string => l !== null);
  const text = lines.join("\n");
  const ePlanName = escapeHtml(planName);
  const ePrice = price ? escapeHtml(price) : null;
  const eBase = escapeHtml(baseMessage);
  const eTalking = talkingPoints ? escapeHtml(talkingPoints) : null;
  const html = `<p>Hi,</p>
<p>${eBase}</p>
${ePrice && !baseMessage.includes(price!) ? `<p>Plan: <strong>${ePlanName}</strong> — <strong>${ePrice}</strong>.</p>` : ""}
${eTalking && talkingPoints !== baseMessage ? `<p>${eTalking}</p>` : ""}
<p>— Your care team</p>`;
  return { subject, text, html };
}

/**
 * Format an ISO timestamp as a friendly local-style string for use in
 * SMS / WhatsApp / email bodies. We deliberately keep this simple
 * (no per-locale formatting) and let the patient's clock represent
 * the time — the ISO string is also included so they can disambiguate.
 */
function formatScheduledAt(iso: string | null): string {
  if (!iso) return "your scheduled time";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  // e.g. "Mon, 4 May 2026, 14:30 UTC"
  const opts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  };
  try {
    return new Intl.DateTimeFormat("en-GB", opts).format(d);
  } catch {
    return d.toISOString();
  }
}

interface ReminderCopy {
  subject: string;
  shortLine: string;
  longLine: string;
}

/** Per-type copy for the appointment-lifecycle notifications. */
function reminderCopyFor(
  type: ReminderNotificationType,
  scheduledAt: string,
): ReminderCopy {
  switch (type) {
    case "vc_reminder_24h":
      return {
        subject: "Reminder: your video consultation is tomorrow",
        shortLine: `Reminder: your video consultation is tomorrow at ${scheduledAt}.`,
        longLine: `This is a friendly 24-hour reminder for your upcoming video consultation on ${scheduledAt}. Please test your camera and microphone in advance.`,
      };
    case "vc_reminder_1h":
      return {
        subject: "Your video consultation is in 1 hour",
        shortLine: `Your video consultation is in 1 hour (${scheduledAt}).`,
        longLine: `Your video consultation starts in about 1 hour at ${scheduledAt}. Please find a quiet spot with a stable connection.`,
      };
    case "vc_ready_15min":
      return {
        subject: "Your video consultation room is ready",
        shortLine: `Your consultation starts in 15 minutes (${scheduledAt}). Open the join link to enter the waiting room.`,
        longLine: `Your video consultation starts in about 15 minutes (${scheduledAt}). Open the join link in your booking confirmation to enter the waiting room.`,
      };
    case "vc_booking_confirmed":
      return {
        subject: "Your video consultation is booked",
        shortLine: `Booked: video consultation on ${scheduledAt}. We'll send reminders 24h, 1h, and 15m before.`,
        longLine: `Your video consultation is confirmed for ${scheduledAt}. We'll send reminders 24 hours, 1 hour, and 15 minutes before the start time.`,
      };
    case "vc_cancelled":
      return {
        subject: "Your video consultation has been cancelled",
        shortLine: `Your video consultation on ${scheduledAt} has been cancelled.`,
        longLine: `Your video consultation scheduled for ${scheduledAt} has been cancelled. If this was unexpected please contact us to reschedule.`,
      };
  }
}

function renderReminder(row: QueuedRow): RenderedMessage {
  const p = row.payload ?? {};
  const iso = pickString(p, "scheduledAt");
  const friendly = formatScheduledAt(iso);
  const type = row.notification_type as ReminderNotificationType;
  const copy = reminderCopyFor(type, friendly);
  const reason = pickString(p, "reason");
  const reasonLine =
    type === "vc_cancelled" && reason ? `Reason: ${reason}` : null;

  const textLines = [
    `Hi,`,
    ``,
    copy.longLine,
    reasonLine,
    ``,
    `— Your care team`,
  ].filter((l): l is string => l !== null);
  const text = textLines.join("\n");

  const eLong = escapeHtml(copy.longLine);
  const eReason = reasonLine ? escapeHtml(reasonLine) : null;
  const html = `<p>Hi,</p>
<p>${eLong}</p>
${eReason ? `<p>${eReason}</p>` : ""}
<p>— Your care team</p>`;
  return { subject: copy.subject, text, html };
}

function renderForRow(row: QueuedRow): RenderedMessage {
  switch (row.notification_type) {
    case "vc_subscription_expiry_7d":
      return renderExpiry(row);
    case "vc_subscription_upsell":
      return renderUpsell(row);
    case "vc_reminder_24h":
    case "vc_reminder_1h":
    case "vc_ready_15min":
    case "vc_booking_confirmed":
    case "vc_cancelled":
      return renderReminder(row);
  }
}

// ── Claim + status transitions ────────────────────────────────────────

async function claimRow(id: number): Promise<QueuedRow | null> {
  const r = await db.execute(sql`
    UPDATE vc_notifications_log
       SET status = 'sending', updated_at = NOW()
     WHERE id = ${id} AND status = 'queued'
     RETURNING id, org_id, branch_id, appointment_id, patient_id,
               notification_type, channel, recipient, payload
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
  if (rows.length === 0) return null;
  const row = rows[0]!;
  return {
    id: Number(row.id),
    org_id: Number(row.org_id),
    branch_id: row.branch_id == null ? null : Number(row.branch_id),
    appointment_id: row.appointment_id == null ? null : Number(row.appointment_id),
    patient_id: row.patient_id == null ? null : Number(row.patient_id),
    notification_type: row.notification_type as DispatchableNotificationType,
    channel: row.channel as QueuedRow["channel"],
    recipient: String(row.recipient),
    payload:
      row.payload == null
        ? null
        : (row.payload as Record<string, unknown>),
  };
}

async function markSent(id: number, providerMessageId: string | null): Promise<void> {
  await db.execute(sql`
    UPDATE vc_notifications_log
       SET status = 'sent',
           sent_at = NOW(),
           provider_message_id = ${providerMessageId},
           error_message = NULL,
           updated_at = NOW()
     WHERE id = ${id}
  `);
}

async function markFailed(id: number, error: string): Promise<void> {
  await db.execute(sql`
    UPDATE vc_notifications_log
       SET status = 'failed',
           failed_at = NOW(),
           error_message = ${error.slice(0, 1000)},
           updated_at = NOW()
     WHERE id = ${id}
  `);
}

async function dispatchOne(row: QueuedRow): Promise<{ sent: boolean; error?: string }> {
  const rendered = renderForRow(row);
  if (row.channel === "whatsapp") {
    const r = await whatsappProvider.send({ to: row.recipient, body: rendered.text });
    if (r.ok) {
      await markSent(row.id, r.providerMessageId ?? null);
      return { sent: true };
    }
    const err = r.error ?? "whatsapp provider rejected message";
    await markFailed(row.id, err);
    return { sent: false, error: err };
  }
  if (row.channel === "sms") {
    const r = await smsProvider.send({ to: row.recipient, body: rendered.text });
    if (r.ok) {
      await markSent(row.id, r.providerMessageId ?? null);
      return { sent: true };
    }
    const err = r.error ?? "sms provider rejected message";
    await markFailed(row.id, err);
    return { sent: false, error: err };
  }
  if (row.channel === "email") {
    if (!isEmailConfigured()) {
      const err =
        "email transport not configured (set SMTP_HOST + SMTP_PORT + SMTP_FROM)";
      await markFailed(row.id, err);
      return { sent: false, error: err };
    }
    try {
      const ok = await sendMail({
        to: row.recipient,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      });
      if (ok) {
        await markSent(row.id, null);
        return { sent: true };
      }
      const err = "sendMail returned false";
      await markFailed(row.id, err);
      return { sent: false, error: err };
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      await markFailed(row.id, err);
      return { sent: false, error: err };
    }
  }
  // Unsupported channel for these types — record + skip.
  const err = `unsupported channel: ${row.channel}`;
  await markFailed(row.id, err);
  return { sent: false, error: err };
}

// ── Dispatcher core ───────────────────────────────────────────────────

export interface DispatchResult {
  scanned: number;
  sent: number;
  failed: number;
}

interface DispatchOpts {
  limit?: number;
  staleSendingMinutes?: number;
}

async function dispatchTypes(
  types: ReadonlyArray<DispatchableNotificationType>,
  opts: DispatchOpts,
): Promise<DispatchResult> {
  const limit = Math.max(1, Math.min(1000, opts.limit ?? 200));
  // Reclaim any rows stuck in `sending` (e.g. previous worker crashed
  // between claim and mark). Default reclaim window is 10 minutes.
  const staleMinutes = Math.max(1, opts.staleSendingMinutes ?? 10);
  const typeArray = sql.raw(
    types.map((t) => `'${t.replace(/'/g, "''")}'`).join(", "),
  );
  await db.execute(sql`
    UPDATE vc_notifications_log
       SET status = 'queued', updated_at = NOW()
     WHERE status = 'sending'
       AND notification_type IN (${typeArray})
       AND updated_at < NOW() - (${staleMinutes}::int * INTERVAL '1 minute')
  `);
  const r = await db.execute(sql`
    SELECT id FROM vc_notifications_log
     WHERE status = 'queued'
       AND notification_type IN (${typeArray})
     ORDER BY id ASC
     LIMIT ${limit}
  `);
  const ids = (r as unknown as { rows: Array<{ id: number }> }).rows.map((x) =>
    Number(x.id),
  );
  let sent = 0;
  let failed = 0;
  for (const id of ids) {
    const row = await claimRow(id);
    if (!row) continue; // raced with another worker
    try {
      const res = await dispatchOne(row);
      if (res.sent) sent += 1;
      else failed += 1;
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      try {
        await markFailed(row.id, err);
      } catch {
        /* swallow — best-effort */
      }
      failed += 1;
    }
  }
  return { scanned: ids.length, sent, failed };
}

/**
 * Drain queued subscription notification rows. Caller controls the
 * batch size (default 200). Safe to run concurrently — the atomic
 * `UPDATE ... WHERE status='queued'` claim guarantees each row is
 * processed by exactly one worker.
 */
export async function dispatchPendingSubscriptionNotifications(
  opts: DispatchOpts = {},
): Promise<DispatchResult> {
  return dispatchTypes(SUBSCRIPTION_TYPES, opts);
}

/**
 * Drain queued appointment-lifecycle notification rows: the three
 * pre-consult reminders (`vc_reminder_24h`, `vc_reminder_1h`,
 * `vc_ready_15min`) plus the booking-confirmation and cancellation
 * notifications written by the booking flow.
 *
 * Called from the reminder scheduler after each tick so newly-enqueued
 * reminders get sent in the same minute they were scheduled.
 */
export async function dispatchPendingReminderNotifications(
  opts: DispatchOpts = {},
): Promise<DispatchResult> {
  return dispatchTypes(REMINDER_TYPES, opts);
}

export const __testing = {
  renderExpiry,
  renderUpsell,
  renderReminder,
  claimRow,
  formatScheduledAt,
};
