/**
 * Physio notifications dispatcher (Task #1080).
 *
 * Drains rows in `physio_notifications_log` whose `status='queued'` for
 * the deliverable channels (sms / whatsapp / email), renders a body
 * per `notification_type`, hands it to the same provider seam VC uses
 * (`getSmsProvider` / `getWhatsAppProvider` / `sendMail`), and flips
 * the row to `sent` (with `sent_at` + `provider_message_id`) or
 * `failed` (with `failed_at` + a clear `error_message` so the admin
 * notifications viewer can show what went wrong).
 *
 * `in_app` rows are written directly as `status='sent'` by
 * `recordPhysioNotification` — the audit row IS the in-app delivery.
 *
 * Concurrency: rows are claimed atomically with
 *   UPDATE ... SET status='sending' WHERE id=? AND status='queued'
 * RETURNING the claimed row, so two concurrent dispatchers never
 * double-send the same row. Stuck `sending` rows older than the
 * reclaim window are flipped back to `queued` at the start of each
 * batch.
 */
import {
  db,
  physioCareEpisodesTable,
  physioReferralsTable,
  patientsTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { sendMail, isEmailConfigured } from "../email";
import { recordPhysioEvent } from "./notificationTypes";
import { getSmsProvider } from "../vc/sms-provider";
import { getWhatsAppProvider } from "../vc/notifications-dispatcher";
import type {
  PhysioNotificationChannel,
  PhysioNotificationType,
} from "./notificationTypes";
import { getPhysioPushProvider } from "./push-provider";
import {
  deleteSubscriptionByEndpointAdmin,
  listSubscriptionsForUser,
  touchSubscription,
} from "./push-subscriptions";

interface QueuedRow {
  id: number;
  org_id: number;
  episode_id: number | null;
  appointment_id: number | null;
  recipient_type: string | null;
  recipient_id: number | null;
  recipient: string | null;
  notification_type: PhysioNotificationType;
  channel: PhysioNotificationChannel;
  message: string | null;
  payload: Record<string, unknown> | null;
}

interface RenderedMessage {
  subject: string;
  text: string;
  html: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function pickString(payload: Record<string, unknown> | null, key: string): string | null {
  if (!payload) return null;
  const v = payload[key];
  if (typeof v === "string" && v.length > 0) return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/**
 * Per-type subject line shown in the email rendering. SMS / WhatsApp
 * bodies use a compact one-liner; email gets the full intro + signoff.
 *
 * Kept colocated with the dispatcher so adding a new physio
 * notification type means touching one file (the registry) and this
 * switch — exactly mirroring the VC pattern.
 */
function copyFor(type: PhysioNotificationType): { subject: string; intro: string } {
  switch (type) {
    case "physio_appointment_booked":
      return {
        subject: "Your physiotherapy appointment is booked",
        intro: "Your physiotherapy appointment has been booked.",
      };
    case "physio_reminder_24h":
      return {
        subject: "Reminder: physio appointment tomorrow",
        intro: "This is a reminder that your physiotherapy appointment is tomorrow.",
      };
    case "physio_reminder_1h":
      return {
        subject: "Your physio appointment is in 1 hour",
        intro: "Your physiotherapy appointment starts in about 1 hour.",
      };
    case "physio_session_cancelled":
      return {
        subject: "Your physio session has been cancelled",
        intro: "Your physiotherapy session has been cancelled.",
      };
    case "physio_hep_sent":
      return {
        subject: "Your home exercise programme is ready",
        intro: "Your physiotherapist has sent you a home exercise programme.",
      };
    case "physio_hep_noncompliance":
      return {
        subject: "We've noticed you've missed a few HEP sessions",
        intro:
          "Your home exercise programme tracker shows a quiet patch — please log your sessions when you can.",
      };
    case "physio_discharge_letter_sent":
      return {
        subject: "Physio discharge letter — patient transition",
        intro: "A physiotherapy discharge letter is attached for your patient.",
      };
    case "physio_ipd_surgeon_alert":
      return {
        subject: "Physio IPD alert raised",
        intro: "A physiotherapy alert has been raised on your IPD patient.",
      };
    case "physio_ipd_to_opd_transition":
      return {
        subject: "Continuing your rehab as an outpatient",
        intro:
          "You're being transitioned from inpatient to outpatient physiotherapy.",
      };
    case "physio_progress_report":
      return {
        subject: "Physio progress report — patient update",
        intro: "Your patient's physiotherapy progress report is attached.",
      };
    case "physio_review_flagged":
      return {
        subject: "Physio review flagged — your patient needs attention",
        intro:
          "A physiotherapy progress review has flagged a concern for a patient you referred.",
      };
    case "physio_plan_consent_required":
      return {
        subject: "Please confirm your physiotherapy plan",
        intro:
          "Your physiotherapist has shared a treatment plan that needs your confirmation before sessions begin.",
      };
    // Types that ride only in-app channels still get a sensible
    // default in case the registry is widened to add an SMS channel.
    case "physio_referral_created":
      return {
        subject: "New physio referral",
        intro: "A new physiotherapy referral is awaiting triage.",
      };
    case "physio_hep_alert":
      return {
        subject: "HEP non-compliance alert",
        intro: "A patient on your caseload is missing HEP sessions.",
      };
    case "physio_review_due":
      return {
        subject: "Physio progress review overdue",
        intro:
          "A scheduled physiotherapy progress review is overdue. Please complete it as soon as possible so the patient's plan stays on track.",
      };
    // Task #1155 — per-clinician daily digest. The summary count rides
    // in `payload.detail`; the per-review lines ride `payload.digestItems`.
    case "physio_review_digest":
      return {
        subject: "Your physiotherapy reviews need attention",
        intro:
          "Here is a summary of the progress reviews assigned to you that are overdue or due today. Please complete them so each patient's plan stays on track.",
      };
    // Task #1155 — opt-in admin roll-up across all clinicians.
    case "physio_review_digest_admin":
      return {
        subject: "Physio review roll-up — clinician overview",
        intro:
          "Here is an organisation-wide summary of physiotherapy progress reviews that are overdue or due today, grouped by clinician.",
      };
    case "physio_ai_soap_ready":
      return {
        subject: "AI SOAP draft ready",
        intro: "A new AI-drafted SOAP note is awaiting your review.",
      };
    case "physio_noshow_risk_high":
      return {
        subject: "High no-show risk patient",
        intro:
          "An upcoming patient has been flagged as a high no-show risk — please nudge them.",
      };
    case "physio_ipd_phase_approval":
      return {
        subject: "IPD physio phase approval needed",
        intro: "An IPD rehab phase change is awaiting your approval.",
      };
    case "physio_late_arrival":
      return {
        subject: "Patient running late",
        intro:
          "A patient on your schedule has just checked in past the grace window.",
      };
    // Task #1199 — closes the loop with a patient whose offline log
    // was dropped because the physio re-published the programme. The
    // detail line (carried in `payload.detail`) names the affected
    // day in the same patient-language phrasing the in-page notice
    // produces, so the patient gets a consistent story across both
    // surfaces.
    case "physio_queued_log_dropped":
      return {
        subject: "Your saved updates couldn't be carried over",
        intro:
          "Your physiotherapist has updated your programme, so a saved update from your offline session couldn't be carried over.",
      };
    case "physio_appointment_reminder":
      return {
        subject: "Reminder: confirm your physio appointment tomorrow",
        intro:
          "Your physiotherapy appointment is coming up in about 24 hours.",
      };
    default:
      return { subject: "Physiotherapy update", intro: "" };
  }
}

/**
 * Pull a `[ {label, url} ]`-shaped list out of the payload safely.
 * Used by the snooze CTA renderer (Task #1157). Anything that doesn't
 * shape-match is dropped silently rather than throwing — the email
 * still ships, just without the CTAs.
 */
function pickLinkList(
  payload: Record<string, unknown> | null,
  key: string,
): Array<{ label: string; url: string }> {
  if (!payload) return [];
  const v = payload[key];
  if (!Array.isArray(v)) return [];
  const out: Array<{ label: string; url: string }> = [];
  for (const it of v) {
    if (it && typeof it === "object") {
      const o = it as Record<string, unknown>;
      const label = typeof o["label"] === "string" ? (o["label"] as string) : null;
      const url = typeof o["url"] === "string" ? (o["url"] as string) : null;
      if (label && url) out.push({ label, url });
    }
  }
  return out;
}

/**
 * Task #1103 — dedicated body for the 24h confirm nudge. The patient
 * gets a one-tap confirm deep-link (`payload.confirmUrl`) as the
 * headline CTA and, when an active HEP portal token exists for them,
 * a secondary "view / manage all appointments" link
 * (`payload.portalUrl`). Kept compact so the SMS stays inside a single
 * segment for the common case. Falls back gracefully when either URL
 * is absent (e.g. PUBLIC_BASE_URL unset) so the row still ships a
 * meaningful nudge.
 */
function renderAppointmentReminder(row: QueuedRow): RenderedMessage {
  const copy = copyFor(row.notification_type);
  const confirmUrl = pickString(row.payload, "confirmUrl");
  const portalUrl = pickString(row.payload, "portalUrl");
  const when = pickString(row.payload, "when");
  const lines = [
    `Hi,`,
    ``,
    when ? `${copy.intro} (${when})` : copy.intro,
    confirmUrl ? `Tap to confirm you'll be there: ${confirmUrl}` : null,
    portalUrl ? `View or manage your appointments: ${portalUrl}` : null,
    ``,
    `— Your physiotherapy team`,
  ].filter((l): l is string => l !== null);
  const text = lines.join("\n");
  const eIntro = escapeHtml(when ? `${copy.intro} (${when})` : copy.intro);
  const eConfirm = confirmUrl ? escapeHtml(confirmUrl) : null;
  const ePortal = portalUrl ? escapeHtml(portalUrl) : null;
  const html = `<p>Hi,</p>
<p>${eIntro}</p>
${eConfirm ? `<p><a href="${eConfirm}">Tap to confirm you'll be there</a></p>` : ""}
${ePortal ? `<p><a href="${ePortal}">View or manage your appointments</a></p>` : ""}
<p>— Your physiotherapy team</p>`;
  return { subject: copy.subject, text, html };
}

export function renderForRow(row: QueuedRow): RenderedMessage {
  if (row.notification_type === "physio_appointment_reminder") {
    return renderAppointmentReminder(row);
  }
  const copy = copyFor(row.notification_type);
  const reason = pickString(row.payload, "reason") ?? row.message ?? null;
  const detail = pickString(row.payload, "detail");
  // Task #1119 — overdue-review (and other) notifications can carry a
  // deep-link in `payload.link` so one click takes the recipient to
  // the relevant page (e.g. the episode's Progress tab). Rendered as
  // a labelled "Open: <url>" line in plaintext and an anchor in HTML.
  const link = pickString(row.payload, "link");
  // Task #1157 — overdue-review nags carry a list of "Snooze N days"
  // CTAs in `payload.snoozeLinks`. We render them as a comma-separated
  // "Snooze: 3 days · 1 week" line in plaintext and as inline buttons
  // in HTML so a single click parks the nag without opening the app.
  const snoozeLinks = pickLinkList(row.payload, "snoozeLinks");
  // Task #1155 — review digests carry a list of per-review lines in
  // `payload.digestItems` ([{label, url}]). Each `label` is the
  // human-readable summary ("Episode #12 — Jane Doe — 3 days overdue")
  // and `url` deep-links to that episode's Progress tab. Rendered as a
  // bulleted list in plaintext and `<ul>` in HTML. Any other type
  // simply has no `digestItems`, so this is a no-op for them.
  const digestItems = pickLinkList(row.payload, "digestItems");
  const digestTextBlock =
    digestItems.length > 0
      ? digestItems.map((it) => `• ${it.label} — ${it.url}`).join("\n")
      : null;
  const lines = [
    `Hi,`,
    ``,
    copy.intro,
    detail ? detail : null,
    digestTextBlock,
    reason ? `Reason: ${reason}` : null,
    link ? `Open: ${link}` : null,
    snoozeLinks.length > 0
      ? `Snooze this reminder: ${snoozeLinks
          .map((s) => `${s.label} → ${s.url}`)
          .join(" · ")}`
      : null,
    ``,
    `— Your physiotherapy team`,
  ].filter((l): l is string => l !== null);
  const text = lines.join("\n");
  const eIntro = escapeHtml(copy.intro);
  const eDetail = detail ? escapeHtml(detail) : null;
  const eReason = reason ? escapeHtml(reason) : null;
  const eLink = link ? escapeHtml(link) : null;
  const snoozeHtml =
    snoozeLinks.length > 0
      ? `<p style="margin-top:12px"><span style="color:#666">Snooze this reminder:</span> ${snoozeLinks
          .map(
            (s) =>
              `<a href="${escapeHtml(s.url)}" style="display:inline-block;margin:0 4px;padding:4px 10px;border:1px solid #ccc;border-radius:4px;text-decoration:none">${escapeHtml(
                s.label,
              )}</a>`,
          )
          .join(" ")}</p>`
      : "";
  const digestHtml =
    digestItems.length > 0
      ? `<ul>${digestItems
          .map(
            (it) =>
              `<li><a href="${escapeHtml(it.url)}">${escapeHtml(it.label)}</a></li>`,
          )
          .join("")}</ul>`
      : "";
  const html = `<p>Hi,</p>
<p>${eIntro}</p>
${eDetail ? `<p>${eDetail}</p>` : ""}
${digestHtml}
${eReason ? `<p>Reason: ${eReason}</p>` : ""}
${eLink ? `<p><a href="${eLink}">Open in HIMS</a></p>` : ""}
${snoozeHtml}
<p>— Your physiotherapy team</p>`;
  return { subject: copy.subject, text, html };
}

/**
 * Task #1209 — deep link the SW navigates to on `notificationclick`.
 *
 * `physio_late_arrival` is the headline use-case: the assigned
 * therapist taps the push and lands on `/physio/schedule` with the
 * appointment id pinned so the slot is highlighted. Any other physio
 * type that gets a push channel later falls back to the episode
 * page, then to the schedule, then to the dashboard.
 */
function pushDeepLinkFor(row: QueuedRow): string {
  if (row.notification_type === "physio_late_arrival") {
    if (row.appointment_id != null) {
      return `/physio/schedule?appointmentId=${row.appointment_id}`;
    }
    return "/physio/schedule";
  }
  if (row.episode_id != null) return `/physio/episodes/${row.episode_id}`;
  if (row.appointment_id != null) {
    return `/physio/schedule?appointmentId=${row.appointment_id}`;
  }
  return "/physio";
}

/**
 * Stable per-row tag so successive late-arrival pushes for the same
 * appointment collapse into a single visible notification on the OS
 * shelf instead of stacking three identical bubbles.
 */
function pushTagFor(row: QueuedRow): string {
  if (row.appointment_id != null) {
    return `${row.notification_type}:${row.appointment_id}`;
  }
  return `${row.notification_type}:${row.id}`;
}

async function claimRow(id: number): Promise<QueuedRow | null> {
  const r = await db.execute(sql`
    UPDATE physio_notifications_log
       SET status = 'sending', updated_at = NOW()
     WHERE id = ${id} AND status = 'queued'
     RETURNING id, org_id, episode_id, appointment_id, recipient_type, recipient_id,
               recipient, notification_type, channel, message, payload
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
  if (rows.length === 0) return null;
  const row = rows[0]!;
  return {
    id: Number(row["id"]),
    org_id: Number(row["org_id"]),
    episode_id: row["episode_id"] == null ? null : Number(row["episode_id"]),
    appointment_id:
      row["appointment_id"] == null ? null : Number(row["appointment_id"]),
    recipient_type: (row["recipient_type"] as string | null) ?? null,
    recipient_id:
      row["recipient_id"] == null ? null : Number(row["recipient_id"]),
    recipient: (row["recipient"] as string | null) ?? null,
    notification_type: row["notification_type"] as PhysioNotificationType,
    channel: row["channel"] as PhysioNotificationChannel,
    message: (row["message"] as string | null) ?? null,
    payload:
      row["payload"] == null
        ? null
        : (row["payload"] as Record<string, unknown>),
  };
}

async function markSent(id: number, providerMessageId: string | null): Promise<void> {
  await db.execute(sql`
    UPDATE physio_notifications_log
       SET status = 'sent',
           sent_at = NOW(),
           delivered = TRUE,
           provider_message_id = ${providerMessageId},
           error_message = NULL,
           updated_at = NOW()
     WHERE id = ${id}
  `);
}

async function markFailed(id: number, error: string): Promise<void> {
  await db.execute(sql`
    UPDATE physio_notifications_log
       SET status = 'failed',
           failed_at = NOW(),
           error_message = ${error.slice(0, 1000)},
           updated_at = NOW()
     WHERE id = ${id}
  `);
}

async function dispatchOne(row: QueuedRow): Promise<{ sent: boolean; error?: string }> {
  const recipient = row.recipient?.trim() ?? "";
  if (!recipient && row.channel !== "in_app" && row.channel !== "push") {
    const err = `no recipient address resolved for ${row.recipient_type ?? "?"}/${row.recipient_id ?? "?"}`;
    await markFailed(row.id, err);
    return { sent: false, error: err };
  }

  const rendered = renderForRow(row);

  if (row.channel === "in_app") {
    // The audit row itself IS the in-app delivery — nothing more to
    // ship. We mark sent so the admin viewer shows it as delivered.
    await markSent(row.id, null);
    return { sent: true };
  }

  if (row.channel === "sms") {
    const r = await getSmsProvider().send({ to: recipient, body: rendered.text });
    if (r.ok) {
      await markSent(row.id, r.providerMessageId ?? null);
      return { sent: true };
    }
    const err = r.error ?? "sms provider rejected message";
    await markFailed(row.id, err);
    return { sent: false, error: err };
  }
  if (row.channel === "whatsapp") {
    const r = await getWhatsAppProvider().send({
      to: recipient,
      body: rendered.text,
    });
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
        to: recipient,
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
  if (row.channel === "push") {
    // Task #1209 — fan a single push row out to every browser /
    // device subscription the assigned therapist has registered.
    // Recipient must be a physio (the only role we currently allow
    // push subscriptions for). When no subscription exists at all
    // we mark the row `skipped` so the admin viewer surfaces the gap
    // without us churning forever; one or more sends succeeding
    // flips the row to `sent`; every endpoint failing is `failed`.
    if (row.recipient_type !== "physio" || row.recipient_id == null) {
      const err = `push channel only supports recipient_type='physio' (got ${row.recipient_type ?? "?"}/${row.recipient_id ?? "?"})`;
      await markFailed(row.id, err);
      return { sent: false, error: err };
    }
    const subs = await listSubscriptionsForUser(row.org_id, row.recipient_id);
    if (subs.length === 0) {
      await db.execute(sql`
        UPDATE physio_notifications_log
           SET status = 'skipped',
               error_message = 'no push subscriptions registered for recipient',
               updated_at = NOW()
         WHERE id = ${row.id}
      `);
      return { sent: false, error: "no push subscriptions" };
    }
    const provider = getPhysioPushProvider();
    const url = pushDeepLinkFor(row);
    const tag = pushTagFor(row);
    const payload = {
      title: copyFor(row.notification_type).subject,
      body: row.message ?? rendered.text.slice(0, 240),
      url,
      tag,
      data: {
        notificationType: row.notification_type,
        appointmentId: row.appointment_id,
        episodeId: row.episode_id,
        url,
      },
    };
    const errors: string[] = [];
    let sent = 0;
    for (const sub of subs) {
      const r = await provider.send(
        {
          endpoint: sub.endpoint,
          kind: sub.kind,
          p256dhKey: sub.p256dhKey,
          authKey: sub.authKey,
        },
        payload,
      );
      if (r.ok) {
        sent += 1;
        try {
          await touchSubscription(sub.id);
        } catch {
          /* best-effort */
        }
        continue;
      }
      if (r.gone) {
        // Push service told us the endpoint is dead — drop it so we
        // don't keep retrying. The user can re-subscribe from the
        // dashboard opt-in card next time they're on a real browser.
        try {
          await deleteSubscriptionByEndpointAdmin(row.org_id, sub.endpoint);
        } catch {
          /* best-effort */
        }
      }
      errors.push(r.error ?? "push send failed");
    }
    if (sent > 0) {
      await markSent(row.id, null);
      return { sent: true };
    }
    const err = errors.join("; ").slice(0, 1000) || "push send failed";
    await markFailed(row.id, err);
    return { sent: false, error: err };
  }

  const err = `unsupported channel: ${row.channel}`;
  await markFailed(row.id, err);
  return { sent: false, error: err };
}

/**
 * Task #1162 — close the referral loop when a progress review flags a
 * concern.
 *
 * Called by `POST /api/physio/reviews` when the saved review carries a
 * `refer_back` clinical decision or a worsening (`deteriorating`) AI
 * trajectory. Resolves the episode's referring doctor — episode →
 * originating referral → `referring_doctor_id` → doctor — and queues a
 * `physio_review_flagged` notification through the same dispatcher seam
 * every other physio comm uses (email, per the registry).
 *
 * Returns `{ notified, doctorId }` so the caller can flip the review's
 * `referring_doctor_notified` flag ONLY when a doctor was actually
 * notified. Best-effort: resolution / record failures are swallowed and
 * logged here so a notification hiccup can never break the clinical
 * write that triggered it.
 */
export async function notifyReferringDoctorOfFlaggedReview(args: {
  orgId: number;
  episodeId: number;
  patientId: number;
  reviewId: number;
  trigger: "refer_back" | "deteriorating";
  trajectoryDetail?: string | null;
}): Promise<{ notified: boolean; doctorId: number | null }> {
  try {
    // episode → referral. No referral on the episode means there is no
    // referring doctor to close the loop with (e.g. a self/walk-in
    // episode), so there is nothing to dispatch.
    const [episode] = await db
      .select({ referralId: physioCareEpisodesTable.referralId })
      .from(physioCareEpisodesTable)
      .where(
        and(
          eq(physioCareEpisodesTable.id, args.episodeId),
          eq(physioCareEpisodesTable.orgId, args.orgId),
        ),
      )
      .limit(1);
    if (!episode?.referralId) return { notified: false, doctorId: null };

    const [ref] = await db
      .select({ referringDoctorId: physioReferralsTable.referringDoctorId })
      .from(physioReferralsTable)
      .where(
        and(
          eq(physioReferralsTable.id, episode.referralId),
          eq(physioReferralsTable.orgId, args.orgId),
        ),
      )
      .limit(1);
    if (!ref?.referringDoctorId) return { notified: false, doctorId: null };

    const doctorId = ref.referringDoctorId;

    // Patient name / MRN for the email body — best-effort context only.
    const [patient] = await db
      .select({
        firstName: patientsTable.firstName,
        lastName: patientsTable.lastName,
        mrn: patientsTable.mrn,
      })
      .from(patientsTable)
      .where(eq(patientsTable.id, args.patientId))
      .limit(1);
    const patientName = patient
      ? `${patient.firstName ?? ""} ${patient.lastName ?? ""}`.trim()
      : "";

    const reason =
      args.trigger === "refer_back"
        ? "The physiotherapist has decided to refer this patient back to you."
        : "The patient's physiotherapy trajectory is worsening.";
    const detail =
      [
        patientName
          ? `Patient: ${patientName}${
              patient?.mrn ? ` (MRN ${patient.mrn})` : ""
            }`
          : null,
        args.trajectoryDetail?.trim() ? args.trajectoryDetail.trim() : null,
      ]
        .filter((s): s is string => !!s)
        .join(" — ") || null;

    await recordPhysioEvent("physio_review_flagged", {
      orgId: args.orgId,
      episodeId: args.episodeId,
      recipientType: "doctor",
      recipientId: doctorId,
      message: reason,
      payload: {
        reason,
        ...(detail ? { detail } : {}),
        link: `/physio/episodes/${args.episodeId}`,
        reviewId: args.reviewId,
        trigger: args.trigger,
      },
    });
    return { notified: true, doctorId };
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(
      "[physio/notifications] referring-doctor flag dispatch failed",
      e,
    );
    return { notified: false, doctorId: null };
  }
}

export interface PhysioDispatchResult {
  scanned: number;
  sent: number;
  failed: number;
}

/**
 * Drain queued physio-notification rows. Caller controls the batch
 * size (default 200) and may restrict the drain to a single
 * organization via `orgId` — the manual "Run dispatch" admin action
 * MUST pass the caller's tenant id so an org-admin cannot trigger
 * sends across organizations. Safe to run concurrently — the atomic
 * `UPDATE ... WHERE status='queued'` claim guarantees each row is
 * processed by exactly one worker.
 */
export async function dispatchPendingPhysioNotifications(
  opts: { limit?: number; staleSendingMinutes?: number; orgId?: number | null } = {},
): Promise<PhysioDispatchResult> {
  const limit = Math.max(1, Math.min(1000, opts.limit ?? 200));
  const staleMinutes = Math.max(1, opts.staleSendingMinutes ?? 10);
  const orgId =
    typeof opts.orgId === "number" && Number.isFinite(opts.orgId) && opts.orgId > 0
      ? opts.orgId
      : null;
  const orgFilter = orgId == null ? sql`TRUE` : sql`org_id = ${orgId}`;

  // Reclaim rows stuck in `sending` from a previous crashed worker.
  // Org-scoped callers only reclaim their own stuck rows.
  await db.execute(sql`
    UPDATE physio_notifications_log
       SET status = 'queued', updated_at = NOW()
     WHERE status = 'sending'
       AND updated_at < NOW() - (${staleMinutes}::int * INTERVAL '1 minute')
       AND ${orgFilter}
  `);

  const r = await db.execute(sql`
    SELECT id FROM physio_notifications_log
     WHERE status = 'queued'
       AND ${orgFilter}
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
 * `physio:notification-dispatch` job handler). Silently no-ops when
 * the row is not found or is no longer in `queued` status.
 */
export async function dispatchPhysioNotificationById(id: number): Promise<
  | { sent: true }
  | { sent: false; reason: "not_queued"; status?: string }
  | { sent: false; reason: "send_failed"; error: string }
> {
  const row = await claimRow(id);
  if (!row) {
    const r = await db.execute(sql`
      SELECT status FROM physio_notifications_log WHERE id = ${id}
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
  claimRow,
  markSent,
  markFailed,
};
