/**
 * Transactional emails for VC corporate plans: HR portal welcome and
 * monthly consolidated invoice notifications.
 *
 * Both helpers degrade gracefully — they log and return false when the
 * recipient is missing or SMTP is unconfigured, and never throw on a
 * transport error. Callers must assume best-effort delivery.
 */
import { logger } from "../../lib/logger";
import { isEmailConfigured, sendMail } from "../email";

function publicBaseUrl(): string {
  const explicit = process.env["PUBLIC_BASE_URL"]?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const dev = process.env["REPLIT_DEV_DOMAIN"]?.trim();
  if (dev) return `https://${dev}`;
  return "";
}

export function buildHrPortalUrl(hrPortalToken: string): string {
  return `${publicBaseUrl()}/vc/hr/${hrPortalToken}`;
}

export function buildInvoiceDownloadUrl(
  hrPortalToken: string,
  invoiceId: number,
): string {
  return `${publicBaseUrl()}/api/public/vc/hr/${hrPortalToken}/invoices/${invoiceId}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface HrPortalWelcomeInput {
  corporateName: string;
  contractCode: string;
  hrPortalAdminEmail: string | null;
  hrPortalToken: string;
  companyCode: string;
  contactName?: string | null;
}

export async function sendHrPortalWelcomeEmail(
  input: HrPortalWelcomeInput,
): Promise<boolean> {
  const to = input.hrPortalAdminEmail?.trim();
  if (!to) {
    logger.info(
      { corporateName: input.corporateName },
      "[VC Corp Email] HR welcome skipped — no hr_portal_admin_email",
    );
    return false;
  }
  if (!isEmailConfigured()) {
    logger.warn({ to }, "[VC Corp Email] HR welcome skipped — SMTP not configured");
    return false;
  }

  const portalUrl = buildHrPortalUrl(input.hrPortalToken);
  const greeting = input.contactName?.trim() || "team";
  const subject = `Your ${input.corporateName} HR portal is ready`;
  const text =
    `Hi ${greeting},\n\n` +
    `Your corporate video-consultation plan (${input.corporateName}, ` +
    `contract ${input.contractCode}) has been activated.\n\n` +
    `HR portal:\n${portalUrl}\n\n` +
    `Employee self-enrolment code:\n${input.companyCode}\n\n` +
    `Share the company code with employees so they can self-enrol. ` +
    `Use the HR portal to manage seats, monitor utilisation and ` +
    `download invoices.\n`;
  const html =
    `<p>Hi ${escapeHtml(greeting)},</p>` +
    `<p>Your corporate video-consultation plan ` +
    `(<strong>${escapeHtml(input.corporateName)}</strong>, contract ` +
    `<code>${escapeHtml(input.contractCode)}</code>) has been activated.</p>` +
    `<p><strong>HR portal:</strong><br/>` +
    `<a href="${escapeHtml(portalUrl)}">${escapeHtml(portalUrl)}</a></p>` +
    `<p><strong>Employee self-enrolment code:</strong><br/>` +
    `<code style="font-size:1.1em">${escapeHtml(input.companyCode)}</code></p>` +
    `<p>Share the company code with employees so they can self-enrol. ` +
    `Use the HR portal to manage seats, monitor utilisation and download ` +
    `invoices.</p>`;

  try {
    return await sendMail({ to, subject, text, html });
  } catch (err) {
    logger.error({ err, to }, "[VC Corp Email] HR welcome sendMail threw");
    return false;
  }
}

export interface ConsolidatedInvoiceEmailInput {
  corporateName: string;
  contractCode: string;
  hrPortalAdminEmail: string | null;
  hrPortalToken: string;
  invoiceId: number;
  invoiceNo: string;
  billingMonth: string;
  totalAmount: number;
  currency: string;
  consultations: number;
  pdfUrl?: string | null;
}

export async function sendConsolidatedInvoiceEmail(
  input: ConsolidatedInvoiceEmailInput,
): Promise<boolean> {
  const to = input.hrPortalAdminEmail?.trim();
  if (!to) {
    logger.info(
      { invoiceNo: input.invoiceNo },
      "[VC Corp Email] invoice skipped — no hr_portal_admin_email",
    );
    return false;
  }
  if (!isEmailConfigured()) {
    logger.warn(
      { invoiceNo: input.invoiceNo, to },
      "[VC Corp Email] invoice skipped — SMTP not configured",
    );
    return false;
  }

  const billingLabel = input.billingMonth.slice(0, 7);
  // Prefer the stored PDF when available; otherwise fall back to the
  // token-scoped invoice download endpoint which redirects to the PDF
  // when one exists and renders a printable HTML invoice otherwise.
  const invoiceUrl =
    input.pdfUrl?.trim() ||
    buildInvoiceDownloadUrl(input.hrPortalToken, input.invoiceId);
  const portalUrl = buildHrPortalUrl(input.hrPortalToken);
  const totalFmt = `${input.currency} ${input.totalAmount.toFixed(2)}`;
  const subject = `Invoice ${input.invoiceNo} — ${input.corporateName} (${billingLabel})`;
  const text =
    `Hello,\n\n` +
    `Your consolidated video-consultation invoice for ` +
    `${input.corporateName} (contract ${input.contractCode}) is ready.\n\n` +
    `Invoice number: ${input.invoiceNo}\n` +
    `Billing month: ${billingLabel}\n` +
    `Consultations: ${input.consultations}\n` +
    `Total (incl. GST): ${totalFmt}\n\n` +
    `Download invoice:\n${invoiceUrl}\n\n` +
    `HR portal:\n${portalUrl}\n`;
  const html =
    `<p>Hello,</p>` +
    `<p>Your consolidated video-consultation invoice for ` +
    `<strong>${escapeHtml(input.corporateName)}</strong> ` +
    `(contract <code>${escapeHtml(input.contractCode)}</code>) is ready.</p>` +
    `<table cellpadding="6" style="border-collapse:collapse">` +
    `<tr><td><strong>Invoice number</strong></td>` +
    `<td><code>${escapeHtml(input.invoiceNo)}</code></td></tr>` +
    `<tr><td><strong>Billing month</strong></td>` +
    `<td>${escapeHtml(billingLabel)}</td></tr>` +
    `<tr><td><strong>Consultations</strong></td>` +
    `<td>${input.consultations}</td></tr>` +
    `<tr><td><strong>Total (incl. GST)</strong></td>` +
    `<td>${escapeHtml(totalFmt)}</td></tr>` +
    `</table>` +
    `<p><a href="${escapeHtml(invoiceUrl)}">Download invoice</a> ` +
    `&nbsp;·&nbsp; <a href="${escapeHtml(portalUrl)}">Open HR portal</a></p>`;

  try {
    return await sendMail({ to, subject, text, html });
  } catch (err) {
    logger.error(
      { err, invoiceNo: input.invoiceNo, to },
      "[VC Corp Email] invoice sendMail threw",
    );
    return false;
  }
}
