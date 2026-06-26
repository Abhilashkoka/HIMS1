/**
 * Physiotherapy & Rehab addon — notification event-type registry
 * (spec §10).
 *
 * REGISTRATION PATTERN (matches the existing VC addon)
 * ----------------------------------------------------
 * This monorepo intentionally has **no shared HMIS notification
 * registry table**. Each addon owns the canonical list of its event
 * types as a local constant array, and the in-app bell + dispatcher
 * surfaces consume those arrays directly. This file is the physio
 * equivalent of `vc/notifications.ts`:
 *
 *   - VC owns `VC_NOTIFICATION_TYPES`        (8 events)
 *   - Physio owns `PHYSIO_NOTIFICATION_TYPES` (17 events — this file)
 *
 * Both share the same dispatcher provider seams (SMS / WhatsApp /
 * email / in_app / push), and both use a per-addon
 * `*_notifications_log` table for the audit trail.
 *
 * REGISTRATION CONTRACT (what "registering a type" means here)
 * ------------------------------------------------------------
 *   1. Add the string key to `PHYSIO_NOTIFICATION_TYPES` (single
 *      source of truth — referenced by `PhysioNotificationType` type
 *      union).
 *   2. Add a row to `PHYSIO_NOTIFICATION_REGISTRY` mapping the type
 *      to its delivery channels and recipient role; this is what
 *      `recordPhysioEvent()` consults to fan out one audit row per
 *      channel into `physio_notifications_log`.
 *   3. Callers (routes, scheduler) only ever pass a type *symbol*,
 *      so adding/removing a type is a compile-time-checked change.
 *
 * `recordPhysioNotification()` writes one audit row per dispatch
 * attempt. Schedulers use it so the cron's "we tried to ping these
 * 14 patients about their HEP" intent is durable even when the SMS
 * provider is offline.
 *
 * INTROSPECTION
 * -------------
 * `getPhysioNotificationRegistry()` exposes the full list (with
 * channels + recipient role + label) so admin UI / preference
 * screens can render the same set the dispatcher actually honours.
 */
import { db, doctorsTable, patientsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

export const PHYSIO_NOTIFICATION_TYPES = [
  "physio_referral_created",
  "physio_appointment_booked",
  "physio_reminder_24h",
  "physio_reminder_1h",
  "physio_session_cancelled",
  "physio_hep_sent",
  "physio_hep_noncompliance",
  "physio_hep_alert",
  "physio_review_due",
  // Task #1155: once-daily per-clinician digest of every overdue +
  // due-today pending progress review assigned to that clinician
  // (scoped exactly like /api/physio/reviews/upcoming — by
  // physio_progress_reviews.physio_id). Rides in_app + email.
  "physio_review_digest",
  // Task #1155: opt-in roll-up of the same data across ALL clinicians,
  // emailed to each org admin. Gated by the
  // physio_review_digest_admin_rollup org setting.
  "physio_review_digest_admin",
  "physio_discharge_letter_sent",
  "physio_ai_soap_ready",
  "physio_noshow_risk_high",
  "physio_ipd_surgeon_alert",
  // Task #1074: fired back to the physio who raised an IPD surgeon
  // alert once the surgeon acknowledges it from the bed record, so the
  // physio's open-alert queue clears without a manual refresh.
  "physio_ipd_alert_acknowledged",
  "physio_ipd_phase_approval",
  "physio_ipd_to_opd_transition",
  "physio_progress_report",
  "physio_plan_consent_required",
  "physio_reschedule_requested",
  // Task #1102: patient picked a new slot themselves from the portal.
  // Informational for the coordinator (the rebook already happened —
  // old appointment cancelled, new one created + patient-confirmed),
  // so it rides the in-app bell as an FYI rather than landing in the
  // action-required reschedule queue.
  "physio_self_rebooked",
  "physio_appointment_confirmed",
  // Task #1126: real-time nudge to the assigned therapist when a
  // patient's check-in crosses the configured grace window so they
  // can re-plan the slot instead of finding out at the waiting room.
  "physio_late_arrival",
  // Task #1162: closes the referral loop when a progress review flags a
  // concern — dispatched to the originating referring doctor when the
  // clinical decision is `refer_back` or the AI trajectory is worsening
  // (`deteriorating`), so the doctor hears about the flagged case
  // without a manual hand-off.
  "physio_review_flagged",
  // Task #1199: a queued offline log POST arrived with a HEP version
  // older than the live programme. The server drops the row (replaying
  // it would post yesterday's exercise IDs against today's programme)
  // and dispatches a one-shot patient email so a patient who never
  // reopens the portal still finds out their saved updates were lost.
  "physio_queued_log_dropped",
  // Task #1103 — proactive 24-hour-before nudge with a one-tap confirm
  // deep-link. Queued hourly by the scheduler's J7 sweep for every
  // scheduled appointment ~24h out that the patient hasn't confirmed
  // yet. SMS carries the signed confirm deep-link + portal URL; in-app
  // is the always-on record. The SMS channel is only enqueued when the
  // patient holds sms_consent — the scheduler decides per-patient which
  // channels to fan out, so a consent-less patient gets the in-app row
  // only (see scheduler.ts runAppointmentConfirmReminders).
  "physio_appointment_reminder",
] as const;

export type PhysioNotificationType = (typeof PHYSIO_NOTIFICATION_TYPES)[number];

export const PHYSIO_NOTIFICATION_CHANNELS = [
  "in_app",
  "sms",
  "whatsapp",
  "email",
  "push",
] as const;
export type PhysioNotificationChannel = (typeof PHYSIO_NOTIFICATION_CHANNELS)[number];

export const PHYSIO_RECIPIENT_TYPES = [
  "patient",
  "physio",
  "coordinator",
  "surgeon",
  "doctor",
  "department",
] as const;
export type PhysioRecipientType = (typeof PHYSIO_RECIPIENT_TYPES)[number];

export interface PhysioNotificationRegistration {
  type: PhysioNotificationType;
  channels: ReadonlyArray<PhysioNotificationChannel>;
  recipient: PhysioRecipientType;
  /** Short human label for prefs UIs and digests. */
  label: string;
}

/**
 * The registry — exactly the 17 events listed in Section 10. The
 * dispatcher reads this to know which provider seams to call when a
 * row in `physio_notifications_log` becomes ready to ship.
 */
export const PHYSIO_NOTIFICATION_REGISTRY: ReadonlyArray<PhysioNotificationRegistration> = [
  { type: "physio_referral_created",      channels: ["in_app"],            recipient: "department", label: "New physio referral" },
  { type: "physio_appointment_booked",    channels: ["sms", "whatsapp"],   recipient: "patient",    label: "Appointment booked" },
  { type: "physio_reminder_24h",          channels: ["whatsapp"],          recipient: "patient",    label: "Appointment reminder (24h)" },
  { type: "physio_reminder_1h",           channels: ["whatsapp"],          recipient: "patient",    label: "Appointment reminder (1h)" },
  { type: "physio_session_cancelled",     channels: ["sms"],               recipient: "patient",    label: "Session cancelled" },
  { type: "physio_hep_sent",              channels: ["whatsapp"],          recipient: "patient",    label: "Home exercise programme sent" },
  { type: "physio_hep_noncompliance",     channels: ["whatsapp"],          recipient: "patient",    label: "HEP non-compliance reminder" },
  { type: "physio_hep_alert",             channels: ["in_app"],            recipient: "physio",     label: "HEP non-compliance alert" },
  // Task #1119 — overdue progress reviews ride both the in-app bell
  // (so the assigned physio sees them on next sign-in) and email
  // (so a physio who hasn't opened the app today still hears about
  // the slipped review). The dispatcher renders the email body with
  // a deep-link to the episode's Progress tab so one click takes the
  // clinician straight to the review they need to complete.
  { type: "physio_review_due",            channels: ["in_app", "email"],   recipient: "physio",     label: "Progress review due" },
  // Task #1155 — the daily digest mirrors the per-review nag's
  // channels (in-app bell + email) but bundles every overdue/due-today
  // review the clinician owns into a single message instead of one
  // notification per episode.
  { type: "physio_review_digest",         channels: ["in_app", "email"],   recipient: "physio",     label: "Daily review digest" },
  // Task #1155 — admin roll-up is email-only: it targets org admins
  // (auth_users, not doctors) whose addresses the digest job resolves
  // and passes through explicitly, so it never rides the in-app bell
  // (which only renders physio-addressed rows).
  { type: "physio_review_digest_admin",   channels: ["email"],             recipient: "department", label: "Daily review digest (admin roll-up)" },
  { type: "physio_discharge_letter_sent", channels: ["email"],             recipient: "doctor",     label: "Discharge letter sent" },
  // Task #1240 — AI SOAP drafts ride both the in-app bell (so the
  // assigned physio sees them on next sign-in) and email (so a
  // therapist who hasn't opened HIMS today still hears a draft is
  // waiting). Mirrors the physio_review_due pattern from Task #1119:
  // the dispatcher renders the email body with the `payload.link`
  // deep-link to the episode's Sessions tab. The email channel is
  // de-duped per (org, physio, day) at the emit site (routes/physio/
  // ai.ts emitPhysioAiSoapReady) so re-generating a draft — or new
  // drafts across several sessions in one day — never spams the
  // therapist's inbox with more than one email per day, while the
  // in-app bell still records one row per session.
  { type: "physio_ai_soap_ready",         channels: ["in_app", "email"],   recipient: "physio",     label: "AI SOAP draft ready" },
  { type: "physio_noshow_risk_high",      channels: ["in_app"],            recipient: "coordinator",label: "High no-show risk patient" },
  { type: "physio_ipd_surgeon_alert",     channels: ["in_app", "sms"],     recipient: "surgeon",    label: "IPD physio alert" },
  { type: "physio_ipd_alert_acknowledged",channels: ["in_app"],            recipient: "physio",     label: "IPD alert acknowledged" },
  { type: "physio_ipd_phase_approval",    channels: ["in_app"],            recipient: "surgeon",    label: "IPD phase approval needed" },
  { type: "physio_ipd_to_opd_transition", channels: ["whatsapp", "email"], recipient: "patient",    label: "IPD → OPD physio transition" },
  { type: "physio_progress_report",       channels: ["email"],             recipient: "doctor",     label: "Progress report" },
  { type: "physio_plan_consent_required", channels: ["whatsapp"],          recipient: "patient",    label: "Plan consent required" },
  { type: "physio_reschedule_requested",  channels: ["in_app"],            recipient: "coordinator",label: "Patient asked to reschedule" },
  { type: "physio_self_rebooked",         channels: ["in_app"],            recipient: "coordinator",label: "Patient self-rebooked a slot" },
  { type: "physio_appointment_confirmed", channels: ["in_app"],            recipient: "coordinator",label: "Patient confirmed attendance" },
  // Task #1126: in-app for the assigned therapist plus an optional
  // WhatsApp ping using the same provider seam other physio comms
  // already use. The org toggle on settings gates whether this row
  // is even enqueued — when off, callers don't call recordPhysioEvent
  // so no audit row is written.
  // Task #1209: also fan out to the `push` channel so a therapist
  // who is off-app (browser closed, HIMS tab in another window)
  // still gets a tappable nudge on their OS notification shelf.
  // The dispatcher routes the push channel to every Web Push
  // subscription the assigned therapist has registered via the
  // dashboard opt-in card; if they haven't opted in, the dispatcher
  // marks the push row `skipped` ("no push subscriptions") so the
  // in-app + whatsapp channels still ship cleanly.
  { type: "physio_late_arrival",          channels: ["in_app", "whatsapp", "push"], recipient: "physio",     label: "Patient running late" },
  // Task #1162 — referral-loop closure. Emailed to the originating
  // referring doctor when a progress review is saved with a
  // `refer_back` clinical decision or a worsening AI trajectory.
  // Email only (mirrors the other doctor-facing physio comms —
  // discharge letter + progress report — which the referring doctor
  // receives the same way); the in-app physio bell only consumes
  // rows addressed to physio users, so a doctor would never see one.
  { type: "physio_review_flagged",        channels: ["email"],             recipient: "doctor",     label: "Progress review flagged" },
  // Task #1199 — patient-facing email when the server drops a queued
  // offline log because the HEP was re-published. Email only because
  // the title of the loop-closing notification is exactly that, and
  // the body is too long for an SMS one-liner.
  { type: "physio_queued_log_dropped",    channels: ["email"],             recipient: "patient",    label: "Saved updates dropped after programme change" },
  // Task #1103 — 24h-before confirm nudge. Registered with both
  // channels so the introspection UI and dispatcher know the type
  // *can* ship over SMS, but the scheduler only enqueues the SMS row
  // when the patient holds sms_consent; otherwise it records the
  // in-app row alone. The SMS body (rendered in notifications-
  // dispatcher.ts) carries a one-tap signed confirm deep-link plus the
  // patient's portal appointments URL.
  { type: "physio_appointment_reminder",  channels: ["sms", "in_app"],     recipient: "patient",    label: "Appointment confirm reminder (24h)" },
];

/**
 * Task #1210 — notification types whose dispatch path currently
 * consults `isNotificationMuted()` before writing the audit row, so
 * the per-physio mute toggle on the personal Notification preferences
 * section actually has an effect for these types. The settings UI
 * keys off this list to enable / disable the per-row "coming soon"
 * tooltip: a row whose type is *not* in this set still saves the
 * mute (the table is type-keyed and the storage tolerates it), but
 * the dispatch site has not yet been wired to honour it, so the UI
 * surfaces that gap honestly instead of pretending it works.
 *
 * Add to this list whenever a new dispatch site adds an
 * `isNotificationMuted` guard for the physio recipient — that's the
 * single signal both the prefs UI and any future audit tooling key
 * off.
 */
export const PHYSIO_DISPATCH_GATED_TYPES: ReadonlyArray<PhysioNotificationType> = [
  "physio_review_due",
  "physio_late_arrival",
  "physio_hep_alert",
  "physio_ai_soap_ready",
  // Task #1280 — completed the remaining physio-recipient types so the
  // personal mute toggle is honoured at every dispatch site. With these
  // two added, every `recipient: "physio"` entry in the registry now has
  // an `isNotificationMuted` guard, so the prefs UI's "coming soon"
  // tooltip branch is currently unreachable (kept in place for the next
  // physio-recipient type that gets added before its guard is wired).
  "physio_review_digest",
  "physio_ipd_alert_acknowledged",
];

export function isPhysioNotificationType(t: string): t is PhysioNotificationType {
  return (PHYSIO_NOTIFICATION_TYPES as readonly string[]).includes(t);
}

export function getPhysioNotificationRegistration(
  t: PhysioNotificationType,
): PhysioNotificationRegistration {
  const reg = PHYSIO_NOTIFICATION_REGISTRY.find((r) => r.type === t);
  if (!reg) {
    // Defensive — the registry is exhaustive and the union is exact,
    // but throw clearly if a future edit drops an entry.
    throw new Error(`Unregistered physio notification type: ${t}`);
  }
  return reg;
}

/**
 * Public introspection helper. Returns a readonly copy of the full
 * registry so admin UIs / preference screens can render the same set
 * the dispatcher actually honours, without importing the constant
 * directly (and without callers being able to mutate it).
 */
export function getPhysioNotificationRegistry(): ReadonlyArray<PhysioNotificationRegistration> {
  return PHYSIO_NOTIFICATION_REGISTRY;
}

export interface PhysioNotificationRecord {
  orgId: number | null;
  episodeId?: number | null;
  appointmentId?: number | null;
  recipientType?: PhysioRecipientType | null;
  recipientId?: number | null;
  notificationType: PhysioNotificationType;
  channel: PhysioNotificationChannel;
  message?: string | null;
  /** Optional pre-resolved recipient address (phone / email). When
   * omitted the helper resolves it from the recipient_type +
   * recipient_id pair. */
  recipient?: string | null;
  /** Free-form template variables forwarded to the dispatcher's
   * renderer (e.g. `{ scheduledAt: "..." }`). Stored as JSONB so the
   * admin viewer can show what the row was shipped with. */
  payload?: Record<string, unknown> | null;
  /** When the provider seam acknowledged delivery; leave null when
   * the row is still queued. */
  sentAt?: Date | null;
  delivered?: boolean;
  /** Task #1229 — delay the dispatcher pickup by this many ms. Used
   * by the dropped-update batcher to give follow-up rejections in the
   * same offline-flush window time to merge into this row instead of
   * the dispatcher claiming and shipping it immediately. The row is
   * still inserted right away with `status='queued'`; only the queue
   * job that triggers `dispatchPhysioNotificationById` is delayed. */
  enqueueDelayMs?: number;
}

/**
 * Resolve the contact address (phone for sms/whatsapp, email for
 * email) for the given recipient. Returns `null` when the recipient
 * has no usable address — the dispatcher will mark the row as
 * `failed` with a clear error message in that case so the admin
 * notifications viewer surfaces the gap.
 */
async function resolveRecipientAddress(
  recipientType: PhysioRecipientType | null | undefined,
  recipientId: number | null | undefined,
  channel: PhysioNotificationChannel,
): Promise<string | null> {
  if (channel === "in_app" || channel === "push") return null;
  if (!recipientType || recipientId == null) return null;

  if (recipientType === "patient") {
    const [row] = await db
      .select({ phone: patientsTable.phone, email: patientsTable.email })
      .from(patientsTable)
      .where(eq(patientsTable.id, recipientId))
      .limit(1);
    if (!row) return null;
    if (channel === "email") return row.email?.trim() ? row.email.trim() : null;
    return row.phone?.trim() ? row.phone.trim() : null;
  }

  if (
    recipientType === "physio" ||
    recipientType === "surgeon" ||
    recipientType === "doctor"
  ) {
    const [row] = await db
      .select({ phone: doctorsTable.phone, email: doctorsTable.email })
      .from(doctorsTable)
      .where(eq(doctorsTable.id, recipientId))
      .limit(1);
    if (!row) return null;
    if (channel === "email") return row.email?.trim() ? row.email.trim() : null;
    return row.phone?.trim() ? row.phone.trim() : null;
  }

  // coordinator / department — these are organisational inboxes, not
  // contact targets. They only ever ride the in_app channel; we
  // return null so the dispatcher records a "no recipient" failure if
  // the registry ever widens to include sms/email for them.
  return null;
}

/**
 * Append one audit-log row per attempted notification AND queue the
 * deliverable channels (sms / whatsapp / email) for the dispatcher
 * (Task #1080). The audit-row insert is the source of truth — its
 * failure aborts the dispatch but does not raise to the caller, since
 * losing an audit row must never break a clinical write.
 */
export async function recordPhysioNotification(
  rec: PhysioNotificationRecord,
): Promise<void> {
  try {
    const recipientType = rec.recipientType ?? null;
    const recipientId = rec.recipientId ?? null;
    const channel = rec.channel;

    // Resolve the contact address up-front so the queued row already
    // carries everything the dispatcher needs.
    const recipient =
      rec.recipient !== undefined && rec.recipient !== null
        ? rec.recipient
        : await resolveRecipientAddress(recipientType, recipientId, channel);

    // Decide the initial status. in_app rows are delivered the moment
    // they are written (the audit row IS the in-app delivery), so we
    // skip the dispatcher round-trip.
    //
    // Task #1209 — `push` rows used to be marked `skipped` here
    // because no provider existed; they now flow through the regular
    // dispatcher queue (see notifications-dispatcher.ts) which fans
    // them out to every Web Push subscription the recipient has
    // registered. The dispatcher itself decides whether the row ends
    // up `sent`, `failed`, or `skipped` ("no push subscriptions").
    let status: "queued" | "sent" | "skipped" | "failed" = "queued";
    let sentAt: Date | null = rec.sentAt ?? null;
    let delivered = rec.delivered ?? false;
    let errorMessage: string | null = null;
    if (channel === "in_app") {
      status = "sent";
      sentAt = sentAt ?? new Date();
      delivered = true;
    } else if (channel === "push") {
      // Push rows have no `recipient` address — the dispatcher
      // resolves the subscriptions itself from (org_id, recipient_id).
      // Leave the row in `queued` so the dispatcher picks it up.
    } else if (!recipient) {
      // No contact address — short-circuit straight to failed so the
      // viewer surfaces the gap and the dispatcher doesn't churn.
      status = "failed";
      errorMessage = `no recipient address resolved for ${
        recipientType ?? "?"
      }/${recipientId ?? "?"}`;
    }

    const payloadJson = rec.payload == null ? null : JSON.stringify(rec.payload);
    const failedAt = status === "failed" ? new Date() : null;

    const inserted = await db.execute(sql`
      INSERT INTO physio_notifications_log
        (org_id, episode_id, appointment_id, recipient_type, recipient_id,
         recipient, notification_type, channel, message, payload,
         status, sent_at, failed_at, error_message, delivered)
      VALUES
        (${rec.orgId}, ${rec.episodeId ?? null}, ${rec.appointmentId ?? null},
         ${recipientType}, ${recipientId},
         ${recipient}, ${rec.notificationType}, ${channel}, ${rec.message ?? null},
         ${payloadJson}::jsonb,
         ${status}, ${sentAt}, ${failedAt}, ${errorMessage}, ${delivered})
      RETURNING id, created_at
    `);
    const rows = (
      inserted as unknown as { rows: Array<{ id: number; created_at: Date | string | null }> }
    ).rows;
    const logId = rows[0]?.id ?? null;
    const createdAt = rows[0]?.created_at ?? null;

    // Task #1221 — push the new in-app row out over SSE so the bell
    // lights up within ~1 s instead of waiting for the client-side
    // 30 s poll. Only fires for in-app rows addressed to a specific
    // physio user — that's the only thing the bell stream consumes.
    if (
      channel === "in_app" &&
      recipientType === "physio" &&
      recipientId != null &&
      logId != null
    ) {
      try {
        const { default: emitter } = await import(
          "../../realtime/realtimeEmitter"
        );
        emitter.emitChange(
          `physio_inbox:${rec.orgId}:${recipientId}`,
          {
            row: {
              id: Number(logId),
              episodeId: rec.episodeId ?? null,
              appointmentId: rec.appointmentId ?? null,
              notificationType: rec.notificationType,
              message: rec.message ?? null,
              payload: rec.payload ?? null,
              sentAt:
                sentAt instanceof Date
                  ? sentAt.toISOString()
                  : (sentAt as string | null) ?? null,
              createdAt:
                createdAt instanceof Date
                  ? createdAt.toISOString()
                  : (createdAt as string | null) ?? null,
              readAt: null,
            },
          },
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn("[physio/notifications] inbox SSE emit failed", e);
      }
    }

    if (status === "queued" && logId != null) {
      // Fire-and-forget enqueue. The queue adapter's `enqueue` is
      // documented to never throw, but we guard anyway so a queue
      // outage cannot break a clinical write. The dispatcher will
      // also pick this row up on its next periodic drain via
      // `dispatchPendingPhysioNotifications` if the in-process queue
      // dropped the job.
      try {
        const { enqueuePhysioNotificationDispatch } = await import(
          "../jobs"
        );
        const delayMs =
          typeof rec.enqueueDelayMs === "number" && rec.enqueueDelayMs > 0
            ? rec.enqueueDelayMs
            : undefined;
        await enqueuePhysioNotificationDispatch(
          { logId },
          delayMs != null ? { delayMs } : undefined,
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn("[physio/notifications] enqueue dispatch failed", e);
      }
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[physio/notifications] record write failed", e);
  }
}

/**
 * Convenience helper that fans an event out to all of its registered
 * channels and records one audit row per channel. Used by the cron
 * jobs and inline routes that don't need fine-grained channel
 * control.
 */
export async function recordPhysioEvent(
  type: PhysioNotificationType,
  base: Omit<PhysioNotificationRecord, "notificationType" | "channel">,
): Promise<void> {
  const reg = getPhysioNotificationRegistration(type);
  await Promise.all(
    reg.channels.map((channel) =>
      recordPhysioNotification({
        ...base,
        recipientType: base.recipientType ?? reg.recipient,
        notificationType: type,
        channel,
      }),
    ),
  );
}
