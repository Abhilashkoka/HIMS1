import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  listActiveAdminAlerts,
  type AdminAlertRow,
} from "./admin-alerts";
import { isEmailConfigured, sendMail } from "./email";

/**
 * Daily digest emailer for active rows in `admin_alerts`.
 *
 * - Recipients: org/super admin emails resolved from `auth_users`. We accept
 *   both the legacy `auth_users.role` text column (e.g. 'super_admin',
 *   'org_admin', 'hospital_admin', 'admin') and the RBAC `user_roles` table
 *   joined to `roles.role_key` so newer deployments still work.
 * - Idempotency: a small `admin_alert_digest_log` table records each
 *   (date, fingerprint) pair we send so a restart inside the same UTC day
 *   doesn't double-send. Fingerprint is a hash of the active alert codes so
 *   if alerts change mid-day we send a fresh digest.
 * - When there are no active alerts, no email is sent (per task brief).
 */

const ADMIN_ROLE_KEYS = [
  "super_admin",
  "hospital_admin",
  "org_admin",
  "admin",
] as const;

let logTableReady: Promise<void> | null = null;

function ensureLogTable(): Promise<void> {
  if (!logTableReady) {
    logTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS admin_alert_digest_log (
          digest_date  DATE NOT NULL,
          fingerprint  TEXT NOT NULL,
          recipients   INTEGER NOT NULL,
          alert_count  INTEGER NOT NULL,
          sent_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (digest_date, fingerprint)
        )
      `);
    })().catch(err => {
      logTableReady = null;
      throw err;
    });
  }
  return logTableReady;
}

async function getAdminEmails(): Promise<string[]> {
  const usersTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_users'
  `);
  if (usersTbl.rows.length === 0) return [];
  const emailCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='auth_users' AND column_name='email'
  `);
  if (emailCol.rows.length === 0) return [];

  const emails = new Set<string>();

  // Legacy: auth_users.role text column.
  const roleCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='auth_users' AND column_name='role'
  `);
  if (roleCol.rows.length > 0) {
    const r = await db.execute(sql`
      SELECT DISTINCT email FROM auth_users
      WHERE is_active = true
        AND email IS NOT NULL AND email <> ''
        AND role = ANY(${[...ADMIN_ROLE_KEYS] as string[]})
    `);
    for (const row of r.rows) {
      const e = (row as { email: string }).email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  // RBAC: user_roles -> roles.role_key.
  const rolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='roles'
  `);
  const userRolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='user_roles'
  `);
  if (rolesTbl.rows.length > 0 && userRolesTbl.rows.length > 0) {
    const r = await db.execute(sql`
      SELECT DISTINCT u.email
        FROM auth_users u
        JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
        JOIN roles r ON r.id = ur.role_id
       WHERE u.is_active = true
         AND u.email IS NOT NULL AND u.email <> ''
         AND r.role_key = ANY(${[...ADMIN_ROLE_KEYS] as string[]})
    `);
    for (const row of r.rows) {
      const e = (row as { email: string }).email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  return [...emails].sort();
}

function fingerprintAlerts(alerts: AdminAlertRow[]): string {
  return alerts
    .map(a => a.code)
    .sort()
    .join("|");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderDigest(alerts: AdminAlertRow[]): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = `[HIMS] ${alerts.length} admin alert${alerts.length === 1 ? "" : "s"} need attention`;
  const lines = alerts.map(a => {
    const sev = a.severity.toUpperCase();
    const since = new Date(a.firstRaisedAt).toISOString().slice(0, 19).replace("T", " ");
    return `- [${sev}] ${a.title} (since ${since} UTC)`;
  });
  const text = [
    `The following admin alerts are currently active in HIMS:`,
    ``,
    ...lines,
    ``,
    `Sign in to the admin notification center to review and resolve them.`,
  ].join("\n");
  const items = alerts
    .map(a => {
      const sev = escapeHtml(a.severity.toUpperCase());
      const title = escapeHtml(a.title);
      const since = new Date(a.firstRaisedAt).toISOString().slice(0, 19).replace("T", " ");
      const color =
        a.severity === "critical" ? "#DC2626" : a.severity === "info" ? "#2563EB" : "#D97706";
      return `<li style="margin-bottom:8px"><span style="display:inline-block;min-width:64px;padding:2px 6px;border-radius:4px;background:${color};color:#fff;font-size:11px;font-weight:600">${sev}</span> <strong>${title}</strong><br/><span style="color:#6B7280;font-size:12px">active since ${since} UTC</span></li>`;
    })
    .join("");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111">
    <p>The following admin alerts are currently active in HIMS:</p>
    <ul style="padding-left:18px">${items}</ul>
    <p style="color:#6B7280;font-size:12px">Sign in to the admin notification center to review and resolve them.</p>
  </div>`;
  return { subject, text, html };
}

export interface DigestRunResult {
  status:
    | "skipped_disabled"
    | "skipped_no_alerts"
    | "skipped_no_recipients"
    | "skipped_already_sent"
    | "sent";
  alertCount: number;
  recipientCount: number;
}

export async function runAdminAlertDigest(opts?: {
  force?: boolean;
}): Promise<DigestRunResult> {
  if (!isEmailConfigured()) {
    return { status: "skipped_disabled", alertCount: 0, recipientCount: 0 };
  }
  const alerts = await listActiveAdminAlerts();
  if (alerts.length === 0) {
    return { status: "skipped_no_alerts", alertCount: 0, recipientCount: 0 };
  }
  const recipients = await getAdminEmails();
  if (recipients.length === 0) {
    return {
      status: "skipped_no_recipients",
      alertCount: alerts.length,
      recipientCount: 0,
    };
  }

  await ensureLogTable();
  const fingerprint = fingerprintAlerts(alerts);
  const today = new Date().toISOString().slice(0, 10);

  if (!opts?.force) {
    const already = await db.execute(sql`
      SELECT 1 FROM admin_alert_digest_log
       WHERE digest_date = ${today}::date AND fingerprint = ${fingerprint}
    `);
    if (already.rows.length > 0) {
      return {
        status: "skipped_already_sent",
        alertCount: alerts.length,
        recipientCount: recipients.length,
      };
    }
  }

  const { subject, text, html } = renderDigest(alerts);
  const ok = await sendMail({ to: recipients, subject, text, html });
  if (!ok) {
    return {
      status: "skipped_disabled",
      alertCount: alerts.length,
      recipientCount: recipients.length,
    };
  }

  await db.execute(sql`
    INSERT INTO admin_alert_digest_log (digest_date, fingerprint, recipients, alert_count)
    VALUES (${today}::date, ${fingerprint}, ${recipients.length}, ${alerts.length})
    ON CONFLICT (digest_date, fingerprint) DO NOTHING
  `);

  return {
    status: "sent",
    alertCount: alerts.length,
    recipientCount: recipients.length,
  };
}

let schedulerStarted = false;
const TICK_INTERVAL_MS = 60 * 60 * 1000; // hourly probe; sender enforces once-per-day

/**
 * Probe hourly so we always send the digest within ~1h of the configured
 * hour, even after restarts or clock drift, without depending on a cron
 * subsystem. The send itself is idempotent per (UTC date, alert set).
 */
export function startAdminAlertDigestScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const targetHourEnv = process.env["ADMIN_ALERT_DIGEST_HOUR_UTC"];
  const targetHour = (() => {
    const n = Number(targetHourEnv);
    return Number.isFinite(n) && n >= 0 && n <= 23 ? Math.floor(n) : 13; // 13:00 UTC default
  })();

  const tick = async () => {
    const hour = new Date().getUTCHours();
    if (hour < targetHour) return;
    try {
      const r = await runAdminAlertDigest();
      if (r.status === "sent") {
        console.log(
          `[Admin Alert Digest] Sent to ${r.recipientCount} recipient(s); ${r.alertCount} alert(s).`,
        );
      } else if (r.status !== "skipped_already_sent" && r.status !== "skipped_no_alerts") {
        console.log(`[Admin Alert Digest] ${r.status} (alerts=${r.alertCount}, recipients=${r.recipientCount})`);
      }
    } catch (e) {
      console.error("[Admin Alert Digest] Run failed:", e);
    }
  };

  // Run shortly after boot so a long-running app catches up if it crossed
  // the trigger hour while down.
  setTimeout(() => void tick(), 60 * 1000).unref?.();
  const t = setInterval(() => void tick(), TICK_INTERVAL_MS);
  if (typeof t.unref === "function") t.unref();
}
