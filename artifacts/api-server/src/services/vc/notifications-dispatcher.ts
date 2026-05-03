/**
 * Subscription notifications dispatcher (Task #984).
 *
 * The subscription cron writes `vc_notifications_log` rows in
 * `status='queued'` for two new types:
 *   - `vc_subscription_expiry_7d`  — 7-day expiry warning (whatsapp + email)
 *   - `vc_subscription_upsell`     — pay-per-session upsell offer (whatsapp)
 *
 * This module picks those queued rows up, renders WhatsApp + email
 * bodies from the row's `payload`, hands them to the provider seam,
 * and flips `status` to `sent` (with `sent_at` + `provider_message_id`)
 * or `failed` (with `failed_at` + `error_message`).
 *
 * Provider seams:
 *   - Email goes through the shared `services/email.ts` (`sendMail`).
 *     If SMTP is not configured the row is marked `failed` with a
 *     clear error so an operator can see + fix it (we deliberately do
 *     NOT pretend a missing transport "succeeded").
 *   - WhatsApp uses a pluggable `WhatsAppProvider`. The default
 *     implementation requires `VC_WHATSAPP_PROVIDER_URL` +
 *     `VC_WHATSAPP_API_TOKEN` env vars; without those it returns an
 *     error so the row flips to `failed` rather than silently being
 *     marked `sent`. Tests inject a mock via `setWhatsAppProvider`.
 *
 * Concurrency: rows are claimed atomically with
 *   UPDATE ... SET status='sending' WHERE id=? AND status='queued'
 * RETURNING the claimed row, so two concurrent dispatchers never
 * double-send the same row.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { sendMail, isEmailConfigured } from "../email";

export type DispatchableNotificationType =
  | "vc_subscription_expiry_7d"
  | "vc_subscription_upsell";

export const DISPATCHABLE_NOTIFICATION_TYPES: ReadonlyArray<DispatchableNotificationType> = [
  "vc_subscription_expiry_7d",
  "vc_subscription_upsell",
];

export interface WhatsAppMessage {
  to: string;
  body: string;
}
export interface WhatsAppSendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}
export interface WhatsAppProvider {
  send(msg: WhatsAppMessage): Promise<WhatsAppSendResult>;
}

/**
 * Default WhatsApp provider. POSTs to the configured WhatsApp Business
 * API URL with a bearer token. When the env vars aren't set the
 * provider reports failure — the dispatcher flips the row to `failed`
 * with a clear error_message so an operator can spot and reconfigure
 * rather than silently dropping messages.
 */
const httpWhatsAppProvider: WhatsAppProvider = {
  async send(msg) {
    const url = process.env["VC_WHATSAPP_PROVIDER_URL"];
    const token = process.env["VC_WHATSAPP_API_TOKEN"];
    if (!url || !token) {
      return {
        ok: false,
        error:
          "whatsapp provider not configured (set VC_WHATSAPP_PROVIDER_URL + VC_WHATSAPP_API_TOKEN)",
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
        return { ok: false, error: `whatsapp provider HTTP ${res.status}: ${text.slice(0, 200)}` };
      }
      const json = (await res.json().catch(() => ({}))) as { id?: string; message_id?: string };
      return { ok: true, providerMessageId: json.id ?? json.message_id };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
};

let whatsappProvider: WhatsAppProvider = httpWhatsAppProvider;

/** Override the WhatsApp seam (used by tests). */
export function setWhatsAppProvider(p: WhatsAppProvider): void {
  whatsappProvider = p;
}
/** Restore the default HTTP-backed provider. */
export function resetWhatsAppProvider(): void {
  whatsappProvider = httpWhatsAppProvider;
}

interface QueuedRow {
  id: number;
  org_id: number;
  branch_id: number | null;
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

function renderForRow(row: QueuedRow): RenderedMessage {
  switch (row.notification_type) {
    case "vc_subscription_expiry_7d":
      return renderExpiry(row);
    case "vc_subscription_upsell":
      return renderUpsell(row);
  }
}

async function claimRow(id: number): Promise<QueuedRow | null> {
  const r = await db.execute(sql`
    UPDATE vc_notifications_log
       SET status = 'sending', updated_at = NOW()
     WHERE id = ${id} AND status = 'queued'
     RETURNING id, org_id, branch_id, patient_id, notification_type,
               channel, recipient, payload
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
  if (rows.length === 0) return null;
  const row = rows[0]!;
  return {
    id: Number(row.id),
    org_id: Number(row.org_id),
    branch_id: row.branch_id == null ? null : Number(row.branch_id),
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

export interface DispatchResult {
  scanned: number;
  sent: number;
  failed: number;
}

/**
 * Drain queued subscription notification rows. Caller controls the
 * batch size (default 200). Safe to run concurrently — the atomic
 * `UPDATE ... WHERE status='queued'` claim guarantees each row is
 * processed by exactly one worker.
 */
export async function dispatchPendingSubscriptionNotifications(
  opts: { limit?: number; staleSendingMinutes?: number } = {},
): Promise<DispatchResult> {
  const limit = Math.max(1, Math.min(1000, opts.limit ?? 200));
  // Reclaim any rows stuck in `sending` (e.g. previous worker crashed
  // between claim and mark). Default reclaim window is 10 minutes.
  const staleMinutes = Math.max(1, opts.staleSendingMinutes ?? 10);
  await db.execute(sql`
    UPDATE vc_notifications_log
       SET status = 'queued', updated_at = NOW()
     WHERE status = 'sending'
       AND notification_type IN ('vc_subscription_expiry_7d', 'vc_subscription_upsell')
       AND updated_at < NOW() - (${staleMinutes}::int * INTERVAL '1 minute')
  `);
  const r = await db.execute(sql`
    SELECT id FROM vc_notifications_log
     WHERE status = 'queued'
       AND notification_type IN ('vc_subscription_expiry_7d', 'vc_subscription_upsell')
     ORDER BY id ASC
     LIMIT ${limit}
  `);
  const ids = (r as unknown as { rows: Array<{ id: number }> }).rows.map((x) => Number(x.id));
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

export const __testing = {
  renderExpiry,
  renderUpsell,
  claimRow,
};
