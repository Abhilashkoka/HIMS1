/**
 * Booking notifications dispatcher (Task #979).
 *
 * The booking flow + reminder cron write rows into `vc_notifications_log`
 * with `status='queued'` for these types:
 *   - vc_booking_confirmed   — fires once when bookSlot succeeds
 *   - vc_cancelled           — fires once when an appointment is cancelled
 *   - vc_reminder_24h        — 24h before scheduled_at  (sms + whatsapp)
 *   - vc_reminder_1h         — 1h before scheduled_at   (whatsapp)
 *   - vc_ready_15min         — 15m before scheduled_at  (whatsapp)
 *
 * This dispatcher drains those rows: it claims a row atomically, fetches
 * the appointment's `join_token` and `scheduled_at` (we deliberately do
 * NOT carry the join_token in the notification payload — a leak of the
 * notifications log alone must not grant portal access), renders an
 * SMS / email / WhatsApp body that includes the patient join URL, and
 * flips the row to `sent` (with `sent_at` + `provider_message_id`) or
 * `failed` (with `failed_at` + a clear `error_message` for the VC
 * coordinator to inspect).
 *
 * Provider seams:
 *   - SMS goes through `sms-provider.ts`. Tests inject a mock via
 *     `setSmsProvider`. The default HTTP provider requires
 *     `VC_SMS_PROVIDER_URL` + `VC_SMS_API_TOKEN` — without those the
 *     row is marked `failed` (we never silently mark queued SMS as sent).
 *   - WhatsApp shares the seam from `notifications-dispatcher.ts`.
 *   - Email shares `services/email.ts` (`sendMail`). When SMTP is not
 *     configured the row is marked `failed`.
 *
 * Concurrency: rows are claimed atomically with
 *   UPDATE ... SET status='sending' WHERE id=? AND status='queued'
 * RETURNING the claimed row, so two concurrent dispatchers never
 * double-send the same row.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { sendMail, isEmailConfigured } from "../email";
import { getSmsProvider } from "./sms-provider";
import { getWhatsAppProvider } from "./notifications-dispatcher";

export type BookingNotificationType =
  | "vc_booking_confirmed"
  | "vc_cancelled"
  | "vc_reminder_24h"
  | "vc_reminder_1h"
  | "vc_ready_15min";

export const BOOKING_NOTIFICATION_TYPES: ReadonlyArray<BookingNotificationType> = [
  "vc_booking_confirmed",
  "vc_cancelled",
  "vc_reminder_24h",
  "vc_reminder_1h",
  "vc_ready_15min",
];

interface QueuedRow {
  id: number;
  org_id: number;
  branch_id: number | null;
  appointment_id: number | null;
  patient_id: number | null;
  notification_type: BookingNotificationType;
  channel: "email" | "sms" | "whatsapp" | "push";
  recipient: string;
  payload: Record<string, unknown> | null;
}

interface JoinContext {
  joinToken: string;
  scheduledAt: Date;
  joinUrl: string;
}

interface RenderedMessage {
  subject: string;
  text: string;
  html: string;
}

/**
 * Resolve the public base URL the patient join link should use. Mirrors
 * the helper in `corporate-emails.ts` so booking SMS/email links land
 * on the same host as the rest of the patient portal.
 */
export function publicBaseUrl(): string {
  const explicit = process.env["PUBLIC_BASE_URL"]?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const dev = process.env["REPLIT_DEV_DOMAIN"]?.trim();
  if (dev) return `https://${dev}`;
  return "";
}

export function buildJoinUrl(joinToken: string): string {
  return `${publicBaseUrl()}/vc/join/${joinToken}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatScheduled(d: Date): string {
  // Compact, locale-agnostic ISO-ish format that's safe for SMS.
  // Example: "2026-05-10 14:30 UTC"
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function renderForRow(row: QueuedRow, ctx: JoinContext | null): RenderedMessage {
  const when = ctx ? formatScheduled(ctx.scheduledAt) : "your scheduled time";
  const url = ctx?.joinUrl ?? "";
  const reason =
    typeof row.payload?.["reason"] === "string"
      ? (row.payload["reason"] as string)
      : "";

  switch (row.notification_type) {
    case "vc_booking_confirmed": {
      const subject = `Your video consultation is booked for ${when}`;
      const text = [
        `Your video consultation is booked for ${when}.`,
        url ? `Join here when it's time: ${url}` : null,
        `We'll remind you 24h, 1h, and 15 minutes before.`,
        ``,
        `— Your care team`,
      ]
        .filter((l): l is string => l !== null)
        .join("\n");
      const html = `<p>Your video consultation is booked for <strong>${escapeHtml(when)}</strong>.</p>
${url ? `<p>Join here when it's time: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>` : ""}
<p>We'll remind you 24h, 1h, and 15 minutes before.</p>
<p>— Your care team</p>`;
      return { subject, text, html };
    }
    case "vc_reminder_24h": {
      const subject = `Reminder: video consultation tomorrow at ${when}`;
      const text = [
        `Reminder: your video consultation is tomorrow at ${when}.`,
        url ? `Join link: ${url}` : null,
        `— Your care team`,
      ]
        .filter((l): l is string => l !== null)
        .join("\n");
      const html = `<p>Reminder: your video consultation is tomorrow at <strong>${escapeHtml(when)}</strong>.</p>
${url ? `<p>Join link: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>` : ""}
<p>— Your care team</p>`;
      return { subject, text, html };
    }
    case "vc_reminder_1h": {
      const subject = `Your video consultation starts in 1 hour`;
      const text = [
        `Your video consultation starts in about 1 hour (${when}).`,
        url ? `Join link: ${url}` : null,
        `— Your care team`,
      ]
        .filter((l): l is string => l !== null)
        .join("\n");
      const html = `<p>Your video consultation starts in about 1 hour (<strong>${escapeHtml(when)}</strong>).</p>
${url ? `<p>Join link: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>` : ""}
<p>— Your care team</p>`;
      return { subject, text, html };
    }
    case "vc_ready_15min": {
      const subject = `Your doctor will see you in 15 minutes`;
      const text = [
        `Your video consultation starts in about 15 minutes.`,
        url ? `Tap to join: ${url}` : null,
        `— Your care team`,
      ]
        .filter((l): l is string => l !== null)
        .join("\n");
      const html = `<p>Your video consultation starts in about 15 minutes.</p>
${url ? `<p>Tap to join: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>` : ""}
<p>— Your care team</p>`;
      return { subject, text, html };
    }
    case "vc_cancelled": {
      const subject = `Your video consultation has been cancelled`;
      const text = [
        `Your video consultation scheduled for ${when} has been cancelled.`,
        reason ? `Reason: ${reason}` : null,
        `Please book a new slot when you're ready.`,
        `— Your care team`,
      ]
        .filter((l): l is string => l !== null)
        .join("\n");
      const html = `<p>Your video consultation${ctx ? ` scheduled for <strong>${escapeHtml(when)}</strong>` : ""} has been cancelled.</p>
${reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : ""}
<p>Please book a new slot when you're ready.</p>
<p>— Your care team</p>`;
      return { subject, text, html };
    }
  }
}

async function fetchJoinContext(appointmentId: number | null): Promise<JoinContext | null> {
  if (appointmentId == null) return null;
  const r = await db.execute(sql`
    SELECT join_token, scheduled_at FROM vc_appointments WHERE id = ${appointmentId}
  `);
  const rows = (r as unknown as { rows: Array<{ join_token: string; scheduled_at: string | Date }> }).rows;
  if (rows.length === 0) return null;
  const row = rows[0]!;
  const scheduledAt = row.scheduled_at instanceof Date ? row.scheduled_at : new Date(String(row.scheduled_at));
  return {
    joinToken: row.join_token,
    scheduledAt,
    joinUrl: buildJoinUrl(row.join_token),
  };
}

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
    notification_type: row.notification_type as BookingNotificationType,
    channel: row.channel as QueuedRow["channel"],
    recipient: String(row.recipient),
    payload:
      row.payload == null ? null : (row.payload as Record<string, unknown>),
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
  // Cancellations don't need the join URL; everything else does. We
  // still fetch the context for cancellation rows so the body can
  // include the originally-scheduled time.
  const ctx = await fetchJoinContext(row.appointment_id);
  if (
    row.notification_type !== "vc_cancelled" &&
    (!ctx || !ctx.joinUrl || ctx.joinUrl.endsWith("/vc/join/"))
  ) {
    // No public base URL configured → the link would be unusable.
    // Better to fail loudly so the operator notices and configures
    // PUBLIC_BASE_URL than to send a broken link.
    if (!ctx) {
      const err = `appointment ${row.appointment_id} not found`;
      await markFailed(row.id, err);
      return { sent: false, error: err };
    }
    if (publicBaseUrl() === "") {
      const err = "join URL base not configured (set PUBLIC_BASE_URL)";
      await markFailed(row.id, err);
      return { sent: false, error: err };
    }
  }

  const rendered = renderForRow(row, ctx);

  if (row.channel === "sms") {
    const r = await getSmsProvider().send({ to: row.recipient, body: rendered.text });
    if (r.ok) {
      await markSent(row.id, r.providerMessageId ?? null);
      return { sent: true };
    }
    const err = r.error ?? "sms provider rejected message";
    await markFailed(row.id, err);
    return { sent: false, error: err };
  }
  if (row.channel === "whatsapp") {
    const r = await getWhatsAppProvider().send({ to: row.recipient, body: rendered.text });
    if (r.ok) {
      await markSent(row.id, r.providerMessageId ?? null);
      return { sent: true };
    }
    const err = r.error ?? "whatsapp provider rejected message";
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

  const err = `unsupported channel: ${row.channel}`;
  await markFailed(row.id, err);
  return { sent: false, error: err };
}

export interface BookingDispatchResult {
  scanned: number;
  sent: number;
  failed: number;
}

/**
 * Drain queued booking-notification rows. Caller controls the batch
 * size (default 200). Safe to run concurrently — the atomic
 * `UPDATE ... WHERE status='queued'` claim guarantees each row is
 * processed by exactly one worker.
 */
export async function dispatchPendingBookingNotifications(
  opts: { limit?: number; staleSendingMinutes?: number } = {},
): Promise<BookingDispatchResult> {
  const limit = Math.max(1, Math.min(1000, opts.limit ?? 200));
  const staleMinutes = Math.max(1, opts.staleSendingMinutes ?? 10);

  // Reclaim rows stuck in `sending` from a previous crashed worker.
  await db.execute(sql`
    UPDATE vc_notifications_log
       SET status = 'queued', updated_at = NOW()
     WHERE status = 'sending'
       AND notification_type IN (
         'vc_booking_confirmed','vc_cancelled',
         'vc_reminder_24h','vc_reminder_1h','vc_ready_15min'
       )
       AND updated_at < NOW() - (${staleMinutes}::int * INTERVAL '1 minute')
  `);

  const r = await db.execute(sql`
    SELECT id FROM vc_notifications_log
     WHERE status = 'queued'
       AND notification_type IN (
         'vc_booking_confirmed','vc_cancelled',
         'vc_reminder_24h','vc_reminder_1h','vc_ready_15min'
       )
     ORDER BY id ASC
     LIMIT ${limit}
  `);
  const ids = (r as unknown as { rows: Array<{ id: number }> }).rows.map((x) => Number(x.id));

  let sent = 0;
  let failed = 0;
  for (const id of ids) {
    const row = await claimRow(id);
    if (!row) continue;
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
 * Dispatch a single notification row by id (used by the
 * `vc:notification-dispatch` job handler). Returns a result describing
 * whether the row was sent — silently no-ops when the row is not found
 * (e.g. another worker already drained it via the polling fallback) or
 * is no longer in `queued` status.
 */
export async function dispatchNotificationById(id: number): Promise<
  | { sent: true; providerMessageId?: string | null }
  | { sent: false; reason: "not_queued"; status?: string }
  | { sent: false; reason: "send_failed"; error: string }
> {
  const row = await claimRow(id);
  if (!row) {
    const r = await db.execute(sql`
      SELECT status FROM vc_notifications_log WHERE id = ${id}
    `);
    const rows = (r as unknown as { rows: Array<{ status: string }> }).rows;
    return { sent: false, reason: "not_queued", status: rows[0]?.status };
  }
  const res = await dispatchOne(row);
  if (res.sent) return { sent: true };
  return { sent: false, reason: "send_failed", error: res.error ?? "unknown" };
}

export const __testing = {
  renderForRow,
  fetchJoinContext,
  claimRow,
};
