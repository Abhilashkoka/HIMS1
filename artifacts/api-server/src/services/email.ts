import nodemailer, { type Transporter } from "nodemailer";

/**
 * Thin wrapper around nodemailer that reads SMTP credentials from env vars.
 *
 * Required env vars (all must be set for email to be enabled):
 *   - SMTP_HOST
 *   - SMTP_PORT
 *   - SMTP_FROM
 * Optional env vars:
 *   - SMTP_USER, SMTP_PASS  (auth — both required if either is set)
 *   - SMTP_SECURE           ("true" forces TLS; default true for port 465)
 *
 * If the required vars are missing, callers receive `null` from
 * `getMailTransport()` and should skip sending (logging a warning) rather
 * than crash. This keeps deployments without SMTP configured working.
 */

let cached: Transporter | null | undefined;

export interface MailAttachment {
  filename: string;
  content: string | Buffer;
  contentType?: string;
}

export interface MailMessage {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: MailAttachment[];
}

export function isEmailConfigured(): boolean {
  return Boolean(
    process.env["SMTP_HOST"] &&
      process.env["SMTP_PORT"] &&
      process.env["SMTP_FROM"],
  );
}

export function getMailTransport(): Transporter | null {
  if (cached !== undefined) return cached;
  if (!isEmailConfigured()) {
    cached = null;
    return null;
  }
  const host = process.env["SMTP_HOST"]!;
  const port = Number(process.env["SMTP_PORT"]);
  if (!Number.isFinite(port) || port <= 0) {
    console.warn(`[Email] Invalid SMTP_PORT: ${process.env["SMTP_PORT"]}`);
    cached = null;
    return null;
  }
  const user = process.env["SMTP_USER"];
  const pass = process.env["SMTP_PASS"];
  const secureEnv = process.env["SMTP_SECURE"];
  const secure =
    secureEnv === undefined ? port === 465 : secureEnv.toLowerCase() === "true";
  cached = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: user && pass ? { user, pass } : undefined,
  });
  return cached;
}

export async function sendMail(msg: MailMessage): Promise<boolean> {
  const transport = getMailTransport();
  if (!transport) return false;
  const from = process.env["SMTP_FROM"]!;
  await transport.sendMail({
    from,
    to: Array.isArray(msg.to) ? msg.to.join(", ") : msg.to,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    attachments: msg.attachments?.map(a => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
    })),
  });
  return true;
}
