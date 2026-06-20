import { eq } from "drizzle-orm";
import { db, patientsTable, paymentNotificationsLogTable } from "@workspace/db";
import { sendMail, isEmailConfigured } from "../email";
import { getSmsProvider } from "../vc/sms-provider";
import { getWhatsAppProvider } from "../vc/notifications-dispatcher";
import { logger } from "../../lib/logger";
import type { PaymentIntent } from "@workspace/db";

/**
 * Append one row to `payment_notifications_log` per channel attempt so admins
 * can audit, from the UI, what was sent / to whom / when / whether it
 * succeeded — without reading server logs. Best-effort: a logging failure must
 * never break (or roll back) the notification flow it records.
 */
async function logNotificationAttempt(args: {
  intent: PaymentIntent;
  patientId: number;
  channel: "sms" | "whatsapp" | "email";
  outcome: "succeeded" | "failed";
  status: "sent" | "failed";
  recipient: string | null;
  errorMessage?: string | null;
}): Promise<void> {
  try {
    await db.insert(paymentNotificationsLogTable).values({
      orgId: args.intent.orgId ?? 1,
      branchId: args.intent.branchId ?? null,
      intentId: args.intent.id,
      patientId: args.patientId,
      channel: args.channel,
      outcome: args.outcome,
      status: args.status,
      recipient: args.recipient ? args.recipient.slice(0, 200) : null,
      errorMessage: args.errorMessage ? args.errorMessage.slice(0, 2000) : null,
    });
  } catch (err) {
    logger.warn(
      { err, intentId: args.intent.id, channel: args.channel },
      "[PaymentNotification] failed to persist notification log row",
    );
  }
}

function resolvePublicOrigin(): string {
  const explicit = process.env.PUBLIC_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const replitDomains = process.env.REPLIT_DOMAINS?.split(",")[0]?.trim();
  if (replitDomains) return `https://${replitDomains}`;
  return "";
}

function buildDeepLink(intent: PaymentIntent): string {
  const origin = resolvePublicOrigin();
  if (!origin) return "";
  switch (intent.linkedEntityType) {
    case "vc_appointment":
      return `${origin}/vc/appointments/${intent.linkedEntityId}`;
    case "vc_subscription":
      return `${origin}/vc/subscriptions`;
    case "bill":
      return `${origin}/billing/bills/${intent.linkedEntityId}`;
    case "ipd_advance":
      return `${origin}/ipd/advance-deposits?intent=${intent.id}`;
    case "pharmacy_bill":
      return `${origin}/pharmacy/bills/${intent.linkedEntityId}`;
    case "lab_bill":
      return `${origin}/lab/bills/${intent.linkedEntityId}`;
    default:
      return `${origin}/billing?intent=${intent.id}`;
  }
}

function formatAmountForDisplay(amount: number, currency: string): string {
  const major = amount / 100;
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
    }).format(major);
  } catch {
    return `${currency} ${major.toFixed(2)}`;
  }
}

interface NotificationContent {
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

function buildNotificationContent(
  intent: PaymentIntent,
  outcome: "succeeded" | "failed",
  patientName: string,
): NotificationContent {
  const displayAmount = formatAmountForDisplay(intent.amount, intent.currency);
  const name = patientName || "there";
  const ref = `#${intent.id}`;
  const deepLink = buildDeepLink(intent);
  const linkLine = deepLink ? `View details: ${deepLink}` : "";
  const linkHtml = deepLink
    ? `<p><a href="${escapeHtml(deepLink)}">View payment details</a></p>`
    : "";

  if (outcome === "succeeded") {
    const subject = `Payment confirmed — ${displayAmount}`;
    const text = [
      `Hi ${name},`,
      ``,
      `Good news — your payment of ${displayAmount} has been confirmed by the bank.`,
      intent.description ? `Details: ${intent.description}` : null,
      `Reference: ${ref}`,
      linkLine || null,
      ``,
      `No further action is needed.`,
      ``,
      `— Your care team`,
    ]
      .filter((l): l is string => l !== null)
      .join("\n");
    const html = [
      `<p>Hi ${escapeHtml(name)},</p>`,
      `<p>Good news — your payment of <strong>${escapeHtml(displayAmount)}</strong> has been confirmed by the bank.</p>`,
      intent.description
        ? `<p>Details: ${escapeHtml(intent.description)}</p>`
        : "",
      `<p>Reference: ${escapeHtml(ref)}</p>`,
      linkHtml,
      `<p>No further action is needed.</p>`,
      `<p>— Your care team</p>`,
    ].join("\n");
    return { subject, text, html };
  }

  const subject = `Payment update — ${displayAmount}`;
  const failureReason = intent.failureReason
    ? ` Reason: ${intent.failureReason}`
    : "";
  const text = [
    `Hi ${name},`,
    ``,
    `We checked with the bank and your payment of ${displayAmount} did not go through.${failureReason}`,
    intent.description ? `Details: ${intent.description}` : null,
    `Reference: ${ref}`,
    linkLine || null,
    ``,
    `No charge has been finalised. If money was deducted, it will be auto-reversed within a few business days.`,
    `You can retry the payment from your billing screen.`,
    ``,
    `— Your care team`,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
  const html = [
    `<p>Hi ${escapeHtml(name)},</p>`,
    `<p>We checked with the bank and your payment of <strong>${escapeHtml(displayAmount)}</strong> did not go through.${failureReason ? " " + escapeHtml(failureReason.trim()) : ""}</p>`,
    intent.description
      ? `<p>Details: ${escapeHtml(intent.description)}</p>`
      : "",
    `<p>Reference: ${escapeHtml(ref)}</p>`,
    linkHtml,
    `<p>No charge has been finalised. If money was deducted, it will be auto-reversed within a few business days.</p>`,
    `<p>You can retry the payment from your billing screen.</p>`,
    `<p>— Your care team</p>`,
  ].join("\n");
  return { subject, text, html };
}

export async function notifyPatientOfReconciledPayment(
  intent: PaymentIntent,
  outcome: "succeeded" | "failed",
): Promise<void> {
  if (intent.patientId == null) {
    logger.debug(
      { intentId: intent.id },
      "[PaymentNotification] No patientId on intent — skipping notification",
    );
    return;
  }

  const [patient] = await db
    .select({
      id: patientsTable.id,
      firstName: patientsTable.firstName,
      phone: patientsTable.phone,
      email: patientsTable.email,
      smsConsent: patientsTable.smsConsent,
      whatsappConsent: patientsTable.whatsappConsent,
      emailConsent: patientsTable.emailConsent,
    })
    .from(patientsTable)
    .where(eq(patientsTable.id, intent.patientId));

  if (!patient) {
    logger.debug(
      { intentId: intent.id, patientId: intent.patientId },
      "[PaymentNotification] Patient row not found — skipping notification",
    );
    return;
  }

  const content = buildNotificationContent(intent, outcome, patient.firstName);
  let sent = false;

  if (patient.smsConsent && patient.phone) {
    try {
      const r = await getSmsProvider().send({
        to: patient.phone,
        body: content.text,
      });
      if (r.ok) {
        sent = true;
        logger.info(
          { intentId: intent.id, patientId: patient.id, channel: "sms" },
          "[PaymentNotification] SMS sent",
        );
        await logNotificationAttempt({
          intent, patientId: patient.id, channel: "sms", outcome,
          status: "sent", recipient: patient.phone,
        });
      } else {
        logger.warn(
          { intentId: intent.id, patientId: patient.id, error: r.error },
          "[PaymentNotification] SMS provider rejected",
        );
        await logNotificationAttempt({
          intent, patientId: patient.id, channel: "sms", outcome,
          status: "failed", recipient: patient.phone,
          errorMessage: r.error ?? "SMS provider rejected",
        });
      }
    } catch (err) {
      logger.warn(
        { err, intentId: intent.id, patientId: patient.id },
        "[PaymentNotification] SMS send threw",
      );
      await logNotificationAttempt({
        intent, patientId: patient.id, channel: "sms", outcome,
        status: "failed", recipient: patient.phone,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (patient.whatsappConsent && patient.phone) {
    try {
      const r = await getWhatsAppProvider().send({
        to: patient.phone,
        body: content.text,
      });
      if (r.ok) {
        sent = true;
        logger.info(
          { intentId: intent.id, patientId: patient.id, channel: "whatsapp" },
          "[PaymentNotification] WhatsApp sent",
        );
        await logNotificationAttempt({
          intent, patientId: patient.id, channel: "whatsapp", outcome,
          status: "sent", recipient: patient.phone,
        });
      } else {
        logger.warn(
          { intentId: intent.id, patientId: patient.id, error: r.error },
          "[PaymentNotification] WhatsApp provider rejected",
        );
        await logNotificationAttempt({
          intent, patientId: patient.id, channel: "whatsapp", outcome,
          status: "failed", recipient: patient.phone,
          errorMessage: r.error ?? "WhatsApp provider rejected",
        });
      }
    } catch (err) {
      logger.warn(
        { err, intentId: intent.id, patientId: patient.id },
        "[PaymentNotification] WhatsApp send threw",
      );
      await logNotificationAttempt({
        intent, patientId: patient.id, channel: "whatsapp", outcome,
        status: "failed", recipient: patient.phone,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (patient.emailConsent && patient.email && isEmailConfigured()) {
    try {
      const ok = await sendMail({
        to: patient.email,
        subject: content.subject,
        text: content.text,
        html: content.html,
      });
      if (ok) {
        sent = true;
        logger.info(
          { intentId: intent.id, patientId: patient.id, channel: "email" },
          "[PaymentNotification] Email sent",
        );
        await logNotificationAttempt({
          intent, patientId: patient.id, channel: "email", outcome,
          status: "sent", recipient: patient.email,
        });
      } else {
        logger.warn(
          { intentId: intent.id, patientId: patient.id },
          "[PaymentNotification] sendMail returned false",
        );
        await logNotificationAttempt({
          intent, patientId: patient.id, channel: "email", outcome,
          status: "failed", recipient: patient.email,
          errorMessage: "sendMail returned false",
        });
      }
    } catch (err) {
      logger.warn(
        { err, intentId: intent.id, patientId: patient.id },
        "[PaymentNotification] Email send threw",
      );
      await logNotificationAttempt({
        intent, patientId: patient.id, channel: "email", outcome,
        status: "failed", recipient: patient.email,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (!sent) {
    logger.info(
      {
        intentId: intent.id,
        patientId: patient.id,
        hasPhone: !!patient.phone,
        hasEmail: !!patient.email,
        smsConsent: patient.smsConsent,
        whatsappConsent: patient.whatsappConsent,
        emailConsent: patient.emailConsent,
      },
      "[PaymentNotification] No notification channel available or all channels failed",
    );
  }
}
