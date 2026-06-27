import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import {
  getDeliveryBodyPurgeHistory,
} from "./public-api/webhooks";
import {
  getSharedViewEventsPurgeHistory,
} from "./public-api/saved-views";
import {
  computeDigestDueState,
  isValidTimezone,
  type DigestSettingsLike,
} from "./admin-alert-digest-schedule";

/**
 * Daily email digest summarising the previous 24 hours of webhook purger
 * activity (delivery-body purge ticks AND shared-view-events prune ticks).
 *
 * Why this exists: admins now have live charts and a CSV export on the
 * Webhooks page, but ops/finance leads still have to remember to log in
 * to spot a slowly-growing backlog. A short daily email solves that — if
 * the totals trend up or near-cap stalls appear, it's right there in
 * their inbox with a deep link back to the Webhooks page.
 *
 * Cadence is fixed to "daily". Hour, minute and timezone are configurable
 * from the admin settings panel and persisted in
 * `webhook_purger_digest_settings` (singleton row, id=1). Recipients are
 * resolved from RBAC (org/super admins + finance leads in any org) plus
 * an explicit operator-configured email list stored on the same settings
 * row, so an ops mailing list can subscribe without an admin account.
 *
 * Idempotency: a `last_period_id` column on the settings row marks the
 * most recent period (`D-YYYY-MM-DD` in the configured timezone) for
 * which a digest was sent so a restart inside the same period does not
 * double-send. A row is also written to `webhook_purger_digest_log` for
 * each delivered (or intentionally skipped) digest as an audit trail
 * the admin UI can render.
 */

const ADMIN_ROLE_KEYS = [
  "super_admin",
  "hospital_admin",
  "org_admin",
  "admin",
] as const;

const FINANCE_LEAD_ROLE_KEYS = [
  "finance_manager",
  "cfo",
  "accounts_executive",
] as const;

let settingsTableReady: Promise<void> | null = null;
let logTableReady: Promise<void> | null = null;

export interface PurgerDigestSettings extends DigestSettingsLike {
  enabled: boolean;
  frequency: "daily";
  hourOfDay: number;
  minuteOfHour: number;
  /** Always 0 — the digest is daily; carried so the shared scheduling
   *  helper has a complete `DigestSettingsLike` shape. */
  dayOfWeek: number;
  timezone: string;
  lastSentAt: string | null;
  lastPeriodId: string | null;
  updatedAt: string | null;
  /** Operator-configured email addresses that always receive the digest
   *  in addition to role-derived recipients. */
  extraRecipients: string[];
  /** Task #1408 — grace window (hours) the digest-overdue email alerter
   *  waits past the 24h cadence before flagging the digest as overdue.
   *  Resolved value: persisted setting first, env override second,
   *  hardcoded default (2) last. Always a concrete number here. */
  overdueGraceHours: number;
  /** Task #1408 — minimum hours between repeat overdue reminder emails
   *  while the digest stays overdue. Resolved: setting → env → default (24). */
  overdueRepeatHours: number;
}

function defaultHourFromEnv(): number {
  const n = Number(process.env["WEBHOOK_PURGER_DIGEST_HOUR_UTC"]);
  return Number.isFinite(n) && n >= 0 && n <= 23 ? Math.floor(n) : 7;
}

/** Task #1408 — bounds shared by the API validation and the resolver below. */
export const OVERDUE_GRACE_HOURS_MIN = 0;
export const OVERDUE_GRACE_HOURS_MAX = 168;
export const OVERDUE_REPEAT_HOURS_MIN = 1;
export const OVERDUE_REPEAT_HOURS_MAX = 168;
const DEFAULT_OVERDUE_GRACE_HOURS = 2;
const DEFAULT_OVERDUE_REPEAT_HOURS = 24;

/** Env-derived fallback for the overdue grace window (used when the settings
 *  column is NULL). Mirrors the bounds the UI/API enforce. */
export function envOverdueGraceHours(): number {
  const n = Number(process.env["WEBHOOK_PURGER_DIGEST_OVERDUE_GRACE_HOURS"]);
  return Number.isFinite(n) &&
    n >= OVERDUE_GRACE_HOURS_MIN &&
    n <= OVERDUE_GRACE_HOURS_MAX
    ? Math.floor(n)
    : DEFAULT_OVERDUE_GRACE_HOURS;
}

/** Env-derived fallback for the overdue reminder cadence (settings NULL). */
export function envOverdueRepeatHours(): number {
  const n = Number(process.env["WEBHOOK_PURGER_DIGEST_OVERDUE_REPEAT_HOURS"]);
  return Number.isFinite(n) &&
    n >= OVERDUE_REPEAT_HOURS_MIN &&
    n <= OVERDUE_REPEAT_HOURS_MAX
    ? Math.floor(n)
    : DEFAULT_OVERDUE_REPEAT_HOURS;
}

function resolveOverdueGraceHours(raw: number | string | null): number {
  if (raw === null || raw === undefined) return envOverdueGraceHours();
  const n = Number(raw);
  if (!Number.isFinite(n)) return envOverdueGraceHours();
  return Math.max(
    OVERDUE_GRACE_HOURS_MIN,
    Math.min(OVERDUE_GRACE_HOURS_MAX, Math.floor(n)),
  );
}

function resolveOverdueRepeatHours(raw: number | string | null): number {
  if (raw === null || raw === undefined) return envOverdueRepeatHours();
  const n = Number(raw);
  if (!Number.isFinite(n)) return envOverdueRepeatHours();
  return Math.max(
    OVERDUE_REPEAT_HOURS_MIN,
    Math.min(OVERDUE_REPEAT_HOURS_MAX, Math.floor(n)),
  );
}

function ensureSettingsTable(): Promise<void> {
  if (!settingsTableReady) {
    settingsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_digest_settings (
          id              INTEGER PRIMARY KEY DEFAULT 1,
          enabled         BOOLEAN NOT NULL DEFAULT TRUE,
          hour_of_day     INTEGER NOT NULL DEFAULT 7,
          minute_of_hour  INTEGER NOT NULL DEFAULT 0,
          timezone        TEXT NOT NULL DEFAULT 'UTC',
          last_sent_at    TIMESTAMPTZ,
          last_period_id  TEXT,
          extra_recipients TEXT[] NOT NULL DEFAULT '{}',
          overdue_grace_hours  INTEGER,
          overdue_repeat_hours INTEGER,
          updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT webhook_purger_digest_settings_singleton CHECK (id = 1)
        )
      `);
      // Task #1408 — overdue-alert grace + reminder cadence tunables. Added
      // as a runtime ALTER too (not just CREATE) so DBs whose settings table
      // was bootstrapped before these columns existed pick them up. NULL means
      // "fall back to env override, then hardcoded default".
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS overdue_grace_hours INTEGER
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS overdue_repeat_hours INTEGER
      `);
      const seedHour = defaultHourFromEnv();
      await db.execute(sql`
        INSERT INTO webhook_purger_digest_settings
          (id, enabled, hour_of_day, minute_of_hour, timezone)
        VALUES (1, TRUE, ${seedHour}, 0, 'UTC')
        ON CONFLICT (id) DO NOTHING
      `);
    })().catch(err => {
      settingsTableReady = null;
      throw err;
    });
  }
  return settingsTableReady;
}

function ensureLogTable(): Promise<void> {
  if (!logTableReady) {
    logTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_digest_log (
          digest_date         DATE        NOT NULL,
          period_id           TEXT        NOT NULL,
          status              TEXT        NOT NULL DEFAULT 'sent',
          recipients          INTEGER     NOT NULL DEFAULT 0,
          delivery_runs       INTEGER     NOT NULL DEFAULT 0,
          delivery_cleared    INTEGER     NOT NULL DEFAULT 0,
          delivery_failures   INTEGER     NOT NULL DEFAULT 0,
          delivery_near_cap   INTEGER     NOT NULL DEFAULT 0,
          shared_runs         INTEGER     NOT NULL DEFAULT 0,
          shared_cleared      INTEGER     NOT NULL DEFAULT 0,
          shared_failures     INTEGER     NOT NULL DEFAULT 0,
          sent_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (digest_date, period_id)
        )
      `);
    })().catch(err => {
      logTableReady = null;
      throw err;
    });
  }
  return logTableReady;
}

interface SettingsRow {
  enabled: boolean;
  hour_of_day: number;
  minute_of_hour: number;
  timezone: string;
  last_sent_at: string | Date | null;
  last_period_id: string | null;
  extra_recipients: string[] | null;
  overdue_grace_hours: number | string | null;
  overdue_repeat_hours: number | string | null;
  updated_at: string | Date | null;
}

function normalizeRecipients(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const v of input) {
    if (typeof v !== "string") continue;
    const trimmed = v.trim().toLowerCase();
    if (trimmed && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      out.add(trimmed);
    }
  }
  return [...out].sort();
}

function rowToSettings(row: SettingsRow): PurgerDigestSettings {
  return {
    enabled: !!row.enabled,
    frequency: "daily",
    hourOfDay: Math.max(0, Math.min(23, Number(row.hour_of_day) || 0)),
    minuteOfHour: Math.max(0, Math.min(59, Number(row.minute_of_hour) || 0)),
    dayOfWeek: 0,
    timezone: row.timezone || "UTC",
    lastSentAt: row.last_sent_at
      ? new Date(row.last_sent_at as string).toISOString()
      : null,
    lastPeriodId: row.last_period_id,
    extraRecipients: normalizeRecipients(row.extra_recipients),
    overdueGraceHours: resolveOverdueGraceHours(row.overdue_grace_hours),
    overdueRepeatHours: resolveOverdueRepeatHours(row.overdue_repeat_hours),
    updatedAt: row.updated_at
      ? new Date(row.updated_at as string).toISOString()
      : null,
  };
}

export async function getPurgerDigestSettings(): Promise<PurgerDigestSettings> {
  await ensureSettingsTable();
  const r = await db.execute(sql`
    SELECT enabled, hour_of_day, minute_of_hour, timezone,
           last_sent_at, last_period_id, extra_recipients,
           overdue_grace_hours, overdue_repeat_hours, updated_at
      FROM webhook_purger_digest_settings WHERE id = 1
  `);
  const row = r.rows[0] as unknown as SettingsRow | undefined;
  if (!row) {
    return {
      enabled: true,
      frequency: "daily",
      hourOfDay: defaultHourFromEnv(),
      minuteOfHour: 0,
      dayOfWeek: 0,
      timezone: "UTC",
      lastSentAt: null,
      lastPeriodId: null,
      extraRecipients: [],
      overdueGraceHours: envOverdueGraceHours(),
      overdueRepeatHours: envOverdueRepeatHours(),
      updatedAt: null,
    };
  }
  return rowToSettings(row);
}

export interface PurgerDigestSettingsUpdate {
  enabled?: boolean;
  hourOfDay?: number;
  minuteOfHour?: number;
  timezone?: string;
  extraRecipients?: string[];
  overdueGraceHours?: number;
  overdueRepeatHours?: number;
}

export async function updatePurgerDigestSettings(
  patch: PurgerDigestSettingsUpdate,
): Promise<PurgerDigestSettings> {
  await ensureSettingsTable();
  const current = await getPurgerDigestSettings();
  const next: PurgerDigestSettings = {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.hourOfDay !== undefined ? { hourOfDay: patch.hourOfDay } : {}),
    ...(patch.minuteOfHour !== undefined
      ? { minuteOfHour: patch.minuteOfHour }
      : {}),
    ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    ...(patch.extraRecipients !== undefined
      ? { extraRecipients: normalizeRecipients(patch.extraRecipients) }
      : {}),
    ...(patch.overdueGraceHours !== undefined
      ? { overdueGraceHours: patch.overdueGraceHours }
      : {}),
    ...(patch.overdueRepeatHours !== undefined
      ? { overdueRepeatHours: patch.overdueRepeatHours }
      : {}),
  };

  if (
    !Number.isInteger(next.hourOfDay) ||
    next.hourOfDay < 0 ||
    next.hourOfDay > 23
  ) {
    throw new Error("hourOfDay must be an integer between 0 and 23");
  }
  if (
    !Number.isInteger(next.minuteOfHour) ||
    next.minuteOfHour < 0 ||
    next.minuteOfHour > 59
  ) {
    throw new Error("minuteOfHour must be an integer between 0 and 59");
  }
  if (!isValidTimezone(next.timezone)) {
    throw new Error(`Unknown timezone: ${next.timezone}`);
  }
  if (
    !Number.isInteger(next.overdueGraceHours) ||
    next.overdueGraceHours < OVERDUE_GRACE_HOURS_MIN ||
    next.overdueGraceHours > OVERDUE_GRACE_HOURS_MAX
  ) {
    throw new Error(
      `overdueGraceHours must be an integer between ${OVERDUE_GRACE_HOURS_MIN} and ${OVERDUE_GRACE_HOURS_MAX}`,
    );
  }
  if (
    !Number.isInteger(next.overdueRepeatHours) ||
    next.overdueRepeatHours < OVERDUE_REPEAT_HOURS_MIN ||
    next.overdueRepeatHours > OVERDUE_REPEAT_HOURS_MAX
  ) {
    throw new Error(
      `overdueRepeatHours must be an integer between ${OVERDUE_REPEAT_HOURS_MIN} and ${OVERDUE_REPEAT_HOURS_MAX}`,
    );
  }

  await pool.query(
    `UPDATE webhook_purger_digest_settings
        SET enabled = $1,
            hour_of_day = $2,
            minute_of_hour = $3,
            timezone = $4,
            extra_recipients = $5::text[],
            overdue_grace_hours = $6,
            overdue_repeat_hours = $7,
            updated_at = NOW()
      WHERE id = 1`,
    [
      next.enabled,
      next.hourOfDay,
      next.minuteOfHour,
      next.timezone,
      next.extraRecipients,
      next.overdueGraceHours,
      next.overdueRepeatHours,
    ],
  );
  return await getPurgerDigestSettings();
}

/**
 * Resolve recipients for the daily purger digest.
 *
 * The webhook purgers are process-global background jobs (not org-scoped),
 * so the digest content is identical for every org. To avoid sending
 * duplicate identical emails, we collect every active org/super admin
 * and finance lead across every org into a single deduped recipient list,
 * then union the operator-configured extras. This delivers exactly one
 * daily email to each unique address.
 *
 * Includes both the legacy `auth_users.role` admin column and the RBAC
 * `user_roles -> roles.role_key` mapping, mirroring how the existing
 * admin-alert and finance-override digests resolve recipients.
 */
export async function getPurgerDigestRecipients(
  extras: string[] = [],
): Promise<string[]> {
  const usersTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_users'
  `);
  if (usersTbl.rows.length === 0) {
    return [...new Set(extras.map(e => e.trim().toLowerCase()))]
      .filter(Boolean)
      .sort();
  }
  const emailCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
     WHERE table_name='auth_users' AND column_name='email'
  `);
  if (emailCol.rows.length === 0) {
    return [...new Set(extras.map(e => e.trim().toLowerCase()))]
      .filter(Boolean)
      .sort();
  }

  const emails = new Set<string>();

  // Legacy `auth_users.role` admins + finance leads across all orgs.
  const roleCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
     WHERE table_name='auth_users' AND column_name='role'
  `);
  if (roleCol.rows.length > 0) {
    const keys = [...ADMIN_ROLE_KEYS, ...FINANCE_LEAD_ROLE_KEYS];
    const r = await pool.query(
      `SELECT DISTINCT email FROM auth_users
        WHERE is_active = true
          AND email IS NOT NULL AND email <> ''
          AND role = ANY($1::text[])`,
      [keys],
    );
    for (const row of r.rows as Array<{ email: string }>) {
      const e = row.email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  // RBAC role-based admins + finance leads (any org).
  const rolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='roles'
  `);
  const userRolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='user_roles'
  `);
  if (rolesTbl.rows.length > 0 && userRolesTbl.rows.length > 0) {
    const keys = [...ADMIN_ROLE_KEYS, ...FINANCE_LEAD_ROLE_KEYS];
    const r = await pool.query(
      `SELECT DISTINCT u.email
         FROM auth_users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
         JOIN roles r ON r.id = ur.role_id
        WHERE u.is_active = true
          AND u.email IS NOT NULL AND u.email <> ''
          AND r.role_key = ANY($1::text[])`,
      [keys],
    );
    for (const row of r.rows as Array<{ email: string }>) {
      const e = row.email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  for (const e of extras) {
    if (typeof e !== "string") continue;
    const trimmed = e.trim().toLowerCase();
    if (trimmed) emails.add(trimmed);
  }

  return [...emails].sort();
}

export interface PurgerTypeActivity {
  /** Number of ticks recorded in the last 24h. */
  ticks: number;
  /** Sum of `cleared` over the window (rows reclaimed). */
  cleared: number;
  /** Average `duration_ms` over successful ticks (0 if none). */
  avgDurationMs: number;
  /** Number of failed ticks (success === false). */
  failures: number;
  /** Number of ticks where `cleared >= batchCap` — i.e. the tick was
   *  rate-limited by the batch cap and the next tick still has work to
   *  do. Always 0 for purger types with no batch cap (shared-view-events). */
  nearCap: number;
  /** ISO timestamp of the most recent tick in the window, null if none. */
  lastRanAt: string | null;
  /** The batch cap reported by the source. 0 means no cap. */
  batchCap: number;
}

export interface PurgerActivity {
  windowFrom: string;
  windowTo: string;
  deliveryBody: PurgerTypeActivity;
  sharedViewEvents: PurgerTypeActivity;
}

interface PurgeRunLike {
  ranAt: string;
  cleared: number;
  durationMs: number;
  success?: boolean;
  status?: "ok" | "error";
}

function summarisePurgerRuns(
  runs: PurgeRunLike[],
  batchCap: number,
  windowFrom: Date,
  windowTo: Date,
): PurgerTypeActivity {
  let ticks = 0;
  let cleared = 0;
  let failures = 0;
  let nearCap = 0;
  let durationSum = 0;
  let durationCount = 0;
  let lastRanAt: string | null = null;
  for (const r of runs) {
    const ts = new Date(r.ranAt).getTime();
    if (Number.isNaN(ts)) continue;
    if (ts < windowFrom.getTime() || ts >= windowTo.getTime()) continue;
    ticks += 1;
    const isFailure =
      r.success === false || r.status === "error";
    if (isFailure) {
      failures += 1;
    } else {
      durationSum += Number(r.durationMs) || 0;
      durationCount += 1;
    }
    cleared += Number(r.cleared) || 0;
    if (batchCap > 0 && Number(r.cleared) >= batchCap) {
      nearCap += 1;
    }
    if (lastRanAt === null || new Date(lastRanAt).getTime() < ts) {
      lastRanAt = new Date(ts).toISOString();
    }
  }
  return {
    ticks,
    cleared,
    failures,
    nearCap,
    avgDurationMs:
      durationCount === 0 ? 0 : Math.round(durationSum / durationCount),
    lastRanAt,
    batchCap,
  };
}

/**
 * Pull the last 24h of purger activity from the existing public-API
 * helpers (so the email summarises the same numbers admins see in the
 * Webhooks page charts). The two history tables are capped at 200 rows
 * each which more than covers a day at default tick intervals.
 */
export async function collectPurgerActivity(
  windowFrom: Date,
  windowTo: Date,
): Promise<PurgerActivity> {
  const delivery = await getDeliveryBodyPurgeHistory({ limit: 200 });
  const shared = await getSharedViewEventsPurgeHistory({ limit: 200 });
  return {
    windowFrom: windowFrom.toISOString(),
    windowTo: windowTo.toISOString(),
    deliveryBody: summarisePurgerRuns(
      delivery.runs,
      delivery.batchCap,
      windowFrom,
      windowTo,
    ),
    sharedViewEvents: summarisePurgerRuns(
      shared.runs,
      shared.batchCap,
      windowFrom,
      windowTo,
    ),
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function fmtMs(ms: number): string {
  if (ms <= 0) return "0 ms";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/**
 * Build the deep-link target the digest email points at.
 *
 * Priority:
 *   1. `WEBHOOKS_PAGE_URL` — explicit operator override (recommended).
 *   2. `PUBLIC_BASE_URL` + path — production deployments.
 *   3. `REPLIT_DEV_DOMAIN` + path — Replit workspace dev URL.
 *   4. Bare `/admin/webhooks` path — last-resort fallback (most mail
 *      clients will not render this as a clickable link, which is why
 *      the operator should set one of the above in production).
 */
export function buildWebhooksPageUrl(): string {
  const explicit = process.env["WEBHOOKS_PAGE_URL"];
  if (explicit) return explicit;
  const base =
    process.env["PUBLIC_BASE_URL"] ||
    (process.env["REPLIT_DEV_DOMAIN"]
      ? `https://${process.env["REPLIT_DEV_DOMAIN"]}`
      : null);
  if (base) {
    const trimmed = base.replace(/\/+$/, "");
    return `${trimmed}/admin/webhooks`;
  }
  return "/admin/webhooks";
}

/**
 * Build a deep link to a specific tab on the Administration page
 * (`/admin?tab=<tab>`). Used by the alert/digest emails so an admin can
 * click straight through to the relevant admin tab (e.g. `alert-digest`,
 * `purger-digest`) instead of landing on a generic page and hunting for
 * it. The `tab` values must match the `TAB_VALUES` registered in the
 * frontend `Administration` page; `getTabFromUrl` falls back to the
 * Organisation tab for any unknown value, so a typo degrades gracefully.
 *
 * Base-URL resolution mirrors `buildWebhooksPageUrl`: `PUBLIC_BASE_URL`
 * for production, then the Replit workspace dev domain, then a bare path
 * fallback (which most mail clients will not render as a clickable link,
 * hence the operator should set one of the env vars in production).
 */
export function buildAdminTabUrl(tab: string): string {
  const base =
    process.env["PUBLIC_BASE_URL"] ||
    (process.env["REPLIT_DEV_DOMAIN"]
      ? `https://${process.env["REPLIT_DEV_DOMAIN"]}`
      : null);
  const path = `/admin?tab=${tab}`;
  if (base) {
    const trimmed = base.replace(/\/+$/, "");
    return `${trimmed}${path}`;
  }
  return path;
}

export function buildAdminPurgerDigestUrl(): string {
  return buildAdminTabUrl("purger-digest");
}

export interface PurgerDigestRender {
  subject: string;
  text: string;
  html: string;
}

export function renderPurgerDigest(
  activity: PurgerActivity,
): PurgerDigestRender {
  const fromDate = fmtDate(new Date(activity.windowFrom));
  const totalCleared =
    activity.deliveryBody.cleared + activity.sharedViewEvents.cleared;
  const totalFailures =
    activity.deliveryBody.failures + activity.sharedViewEvents.failures;
  const totalNearCap =
    activity.deliveryBody.nearCap + activity.sharedViewEvents.nearCap;

  const summaryFlag =
    totalFailures > 0
      ? " — failures detected"
      : totalNearCap > 0
        ? " — near-cap stalls detected"
        : "";

  const subject =
    `[HIMS] Webhook purger daily summary ${fromDate}: ` +
    `${totalCleared} row${totalCleared === 1 ? "" : "s"} cleared` +
    summaryFlag;

  const textForSection = (label: string, a: PurgerTypeActivity) => [
    `${label}:`,
    `  Ticks:                ${a.ticks}`,
    `  Rows cleared:         ${a.cleared}`,
    `  Failed ticks:         ${a.failures}`,
    `  Near-cap stalls:      ${a.nearCap}${a.batchCap > 0 ? ` (cap ${a.batchCap})` : ""}`,
    `  Avg duration:         ${fmtMs(a.avgDurationMs)}`,
    `  Last tick:            ${a.lastRanAt ? a.lastRanAt : "(no ticks in window)"}`,
  ];

  const link = buildWebhooksPageUrl();
  const text = [
    `Webhook purger summary for the previous 24 hours`,
    `Window: ${activity.windowFrom} to ${activity.windowTo}`,
    ``,
    ...textForSection("Delivery-body purger", activity.deliveryBody),
    ``,
    ...textForSection("Shared-view-events purger", activity.sharedViewEvents),
    ``,
    `Open the Webhooks page for the full chart and CSV export: ${link}`,
  ].join("\n");

  const sectionHtml = (label: string, a: PurgerTypeActivity) => `
    <h3 style="margin:16px 0 8px 0;font-size:14px">${escapeHtml(label)}</h3>
    <table style="border-collapse:collapse;width:100%;max-width:520px">
      <tr><td style="padding:4px 8px;color:#6B7280">Ticks</td><td style="padding:4px 8px;font-weight:600;text-align:right">${a.ticks}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Rows cleared</td><td style="padding:4px 8px;font-weight:600;text-align:right">${a.cleared}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Failed ticks</td><td style="padding:4px 8px;font-weight:600;text-align:right;${a.failures > 0 ? "color:#DC2626" : ""}">${a.failures}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Near-cap stalls${a.batchCap > 0 ? ` <span style="color:#9CA3AF;font-weight:400">(cap ${a.batchCap})</span>` : ""}</td><td style="padding:4px 8px;font-weight:600;text-align:right;${a.nearCap > 0 ? "color:#D97706" : ""}">${a.nearCap}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Average duration</td><td style="padding:4px 8px;font-weight:600;text-align:right">${escapeHtml(fmtMs(a.avgDurationMs))}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Last tick</td><td style="padding:4px 8px;text-align:right">${escapeHtml(a.lastRanAt ?? "(no ticks in window)")}</td></tr>
    </table>`;

  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px">Webhook purger daily summary</h2>
    <p style="color:#6B7280;margin:0 0 16px 0;font-size:13px">
      Previous 24 hours &mdash; ${escapeHtml(activity.windowFrom)} to ${escapeHtml(activity.windowTo)}
    </p>
    ${sectionHtml("Delivery-body purger", activity.deliveryBody)}
    ${sectionHtml("Shared-view-events purger", activity.sharedViewEvents)}
    <p style="margin-top:16px">
      <a href="${escapeHtml(link)}" style="color:#2563EB">Open the Webhooks page for the full chart and CSV export &rarr;</a>
    </p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you are listed as an org admin, finance lead, or configured recipient for HIMS webhook purger summaries.
    </p>
  </div>`;

  return { subject, text, html };
}

export type PurgerDigestStatus =
  | "sent"
  | "sent_partial"
  | "skipped_email_disabled"
  | "skipped_no_recipients"
  | "skipped_already_sent"
  | "send_failed";

export interface PurgerDigestRunResult {
  status: PurgerDigestStatus;
  recipientCount: number;
  activity: PurgerActivity;
}

async function recordSentSettings(
  periodId: string | null,
  when: Date,
): Promise<void> {
  await db.execute(sql`
    UPDATE webhook_purger_digest_settings
       SET last_sent_at = ${when.toISOString()}::timestamptz,
           last_period_id = ${periodId}
     WHERE id = 1
  `);
}

async function recordLog(
  digestDate: string,
  periodId: string,
  status: PurgerDigestRunResult["status"],
  recipients: number,
  activity: PurgerActivity,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO webhook_purger_digest_log
      (digest_date, period_id, status, recipients,
       delivery_runs, delivery_cleared, delivery_failures, delivery_near_cap,
       shared_runs, shared_cleared, shared_failures)
    VALUES
      (${digestDate}::date, ${periodId}, ${status}, ${recipients},
       ${activity.deliveryBody.ticks}, ${activity.deliveryBody.cleared},
       ${activity.deliveryBody.failures}, ${activity.deliveryBody.nearCap},
       ${activity.sharedViewEvents.ticks}, ${activity.sharedViewEvents.cleared},
       ${activity.sharedViewEvents.failures})
    ON CONFLICT (digest_date, period_id) DO NOTHING
  `);
}

/**
 * Run the digest. When `force` is true, idempotency checks are bypassed —
 * used by the "send test now" admin action. When `cadence` is provided
 * the scheduler has already verified dueness; on a successful send the
 * settings row's `last_period_id` advances so the next minute does not
 * resend.
 */
export async function runPurgerDigest(opts?: {
  force?: boolean;
  cadence?: { periodId: string | null };
  now?: Date;
}): Promise<PurgerDigestRunResult> {
  await ensureSettingsTable();
  await ensureLogTable();
  const now = opts?.now ?? new Date();
  const windowTo = now;
  const windowFrom = new Date(windowTo.getTime() - 24 * 60 * 60 * 1000);
  const activity = await collectPurgerActivity(windowFrom, windowTo);
  const digestDate = fmtDate(now);
  const periodId =
    opts?.cadence?.periodId ?? `D-${digestDate}-manual-${Date.now()}`;
  const useIdempotency = !opts?.force;

  if (useIdempotency && opts?.cadence?.periodId) {
    const already = await db.execute(sql`
      SELECT 1 FROM webhook_purger_digest_log
       WHERE digest_date = ${digestDate}::date
         AND period_id = ${opts.cadence.periodId}
    `);
    if (already.rows.length > 0) {
      return {
        status: "skipped_already_sent",
        recipientCount: 0,
        activity,
      };
    }
  }

  const settings = await getPurgerDigestSettings();
  const recipients = await getPurgerDigestRecipients(settings.extraRecipients);

  if (recipients.length === 0) {
    if (opts?.cadence?.periodId) {
      await recordLog(
        digestDate,
        opts.cadence.periodId,
        "skipped_no_recipients",
        0,
        activity,
      );
    }
    return {
      status: "skipped_no_recipients",
      recipientCount: 0,
      activity,
    };
  }

  if (!isEmailConfigured()) {
    return {
      status: "skipped_email_disabled",
      recipientCount: recipients.length,
      activity,
    };
  }

  const { subject, text, html } = renderPurgerDigest(activity);

  // Send one email per recipient so addresses can never appear in another
  // recipient's `To` header. The purger digest is org-wide infra data that
  // gets aggregated across all tenants, and admins from different orgs
  // must never see each other's email addresses just because they both
  // subscribe to this digest. Per-recipient send is the simplest way to
  // enforce that regardless of how the SMTP transport renders headers.
  let sent = 0;
  let failed = 0;
  for (const r of recipients) {
    const ok = await sendMail({ to: r, subject, text, html });
    if (ok) sent++; else failed++;
  }

  if (sent === 0) {
    return {
      status: "send_failed",
      recipientCount: recipients.length,
      activity,
    };
  }

  // If any individual sends failed but at least one succeeded, log as
  // sent (the digest *was* delivered) but the recipient count reflects
  // only the successful sends so the admin log is honest.
  const status: PurgerDigestStatus = failed === 0 ? "sent" : "sent_partial";
  if (opts?.cadence?.periodId) {
    await recordLog(
      digestDate,
      opts.cadence.periodId,
      status,
      sent,
      activity,
    );
    await recordSentSettings(opts.cadence.periodId, now);
  } else {
    await recordLog(digestDate, periodId, status, sent, activity);
  }

  return {
    status,
    recipientCount: sent,
    activity,
  };
}

export interface PurgerDigestLogEntry {
  digestDate: string;
  periodId: string;
  status: string;
  recipients: number;
  deliveryRuns: number;
  deliveryCleared: number;
  deliveryFailures: number;
  deliveryNearCap: number;
  sharedRuns: number;
  sharedCleared: number;
  sharedFailures: number;
  sentAt: string;
}

/**
 * Why no `org_id` / `org_name` here (cf. `listFilterRescueDigestLog`):
 *
 * The webhook purgers are process-global background jobs (see
 * `getPurgerDigestRecipients` for the long-form rationale). One digest
 * is computed per period covering activity across every tenant, then
 * fanned out to the union of admin/finance recipients across all orgs.
 * The `webhook_purger_digest_log` row records that single global send,
 * so there is no meaningful `org_id` to attach to it — and joining to
 * `auth_organizations` would not produce the per-org breakdown a UI
 * could render.
 *
 * The sister `webhook_filter_rescue_digest_log` *does* carry an
 * `org_id` because that digest is genuinely per-org (one row per
 * org/period). The visual asymmetry on the admin page is intentional;
 * the purger digest history card surfaces the global nature in its
 * description copy instead of attempting an org column.
 */
export async function listPurgerDigestLog(
  limit = 20,
): Promise<PurgerDigestLogEntry[]> {
  await ensureLogTable();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 100);
  const r = await db.execute(sql`
    SELECT digest_date, period_id, status, recipients,
           delivery_runs, delivery_cleared, delivery_failures, delivery_near_cap,
           shared_runs, shared_cleared, shared_failures, sent_at
      FROM webhook_purger_digest_log
     ORDER BY sent_at DESC
     LIMIT ${safeLimit}
  `);
  return r.rows.map(row => {
    const r = row as {
      digest_date: string | Date;
      period_id: string;
      status: string;
      recipients: number;
      delivery_runs: number;
      delivery_cleared: number;
      delivery_failures: number;
      delivery_near_cap: number;
      shared_runs: number;
      shared_cleared: number;
      shared_failures: number;
      sent_at: string | Date;
    };
    const dateStr =
      r.digest_date instanceof Date
        ? r.digest_date.toISOString().slice(0, 10)
        : String(r.digest_date).slice(0, 10);
    const sentAt =
      r.sent_at instanceof Date ? r.sent_at.toISOString() : String(r.sent_at);
    return {
      digestDate: dateStr,
      periodId: String(r.period_id),
      status: String(r.status),
      recipients: Number(r.recipients) || 0,
      deliveryRuns: Number(r.delivery_runs) || 0,
      deliveryCleared: Number(r.delivery_cleared) || 0,
      deliveryFailures: Number(r.delivery_failures) || 0,
      deliveryNearCap: Number(r.delivery_near_cap) || 0,
      sharedRuns: Number(r.shared_runs) || 0,
      sharedCleared: Number(r.shared_cleared) || 0,
      sharedFailures: Number(r.shared_failures) || 0,
      sentAt,
    };
  });
}

let schedulerStarted = false;
const TICK_INTERVAL_MS = 60 * 1000;

export async function tickPurgerDigest(
  now: Date = new Date(),
): Promise<PurgerDigestRunResult | null> {
  await ensureSettingsTable();
  const settings = await getPurgerDigestSettings();
  if (!settings.enabled) return null;
  const { due, periodId } = computeDigestDueState(
    { ...settings, frequency: "daily" } as DigestSettingsLike,
    now,
  );
  if (!due || !periodId) return null;
  const r = await runPurgerDigest({ cadence: { periodId }, now });
  // For "soft" skips that aren't transient infra issues, advance the
  // period so we don't re-attempt every minute. Email-disabled is
  // intentionally NOT advanced — that's the same retry posture as the
  // admin alert digest.
  if (
    r.status === "skipped_no_recipients" ||
    r.status === "skipped_already_sent"
  ) {
    await recordSentSettings(periodId, now);
  }
  return r;
}

/**
 * Single scheduler tick: runs the daily digest evaluator AND the
 * real-time alert evaluator, independently. Exported so the wiring
 * can be unit-tested without spinning up timers.
 */
export async function runPurgerSchedulerTick(): Promise<void> {
  try {
    const r = await tickPurgerDigest();
    if (r) {
      if (r.status === "sent") {
        console.log(
          `[Webhook Purger Digest] Sent to ${r.recipientCount} recipient(s); ` +
            `delivery_cleared=${r.activity.deliveryBody.cleared}, ` +
            `shared_cleared=${r.activity.sharedViewEvents.cleared}.`,
        );
      } else if (
        r.status !== "skipped_already_sent" &&
        r.status !== "skipped_no_recipients"
      ) {
        console.log(`[Webhook Purger Digest] ${r.status}`);
      }
    }
  } catch (e) {
    console.error("[Webhook Purger Digest] Run failed:", e);
  }

  // Real-time stall / consecutive-failure alerting runs every minute,
  // independent of whether the daily digest had any work to do this
  // tick. Lazy-imported so an import-time failure inside the alert
  // module can never prevent the daily digest from running.
  try {
    const {
      tickPurgerAlerts,
      pruneOldAlertHistory,
      pruneOldWebhookDeliveries,
    } = await import("./webhook-purger-alert");
    const a = await tickPurgerAlerts();
    // Task #1311 — house-keep the append-only alert history table so it
    // doesn't grow without bound over years of operation. Best-effort,
    // never throws, and only the scheduler runs it (UI reads are
    // unaffected by the trim).
    const pruned = await pruneOldAlertHistory();
    if (pruned.expiredRemoved > 0 || pruned.overflowRemoved > 0) {
      console.log(
        `[Webhook Purger Alert] Pruned alert history ` +
          `(expired=${pruned.expiredRemoved}, overflow=${pruned.overflowRemoved}).`,
      );
    }
    // Task #1332 + #1303 — keep the per-delivery audit log bounded.
    // Two knobs apply: a retention window (configurable via the
    // Administration UI or env override) and a hard max-rows cap. The
    // latest success + latest error per URL are always preserved so
    // the panel still shows useful history after long quiet periods.
    // Best-effort: never throws.
    const prunedDel = await pruneOldWebhookDeliveries();
    if (prunedDel.expiredRemoved > 0 || prunedDel.overflowRemoved > 0) {
      console.log(
        `[Webhook Purger Alert] Pruned delivery log ` +
          `(expired=${prunedDel.expiredRemoved}, overflow=${prunedDel.overflowRemoved}).`,
      );
    }
    if (
      a.status === "alerts_sent" ||
      a.status === "recoveries_sent" ||
      a.status === "alerts_and_recoveries"
    ) {
      console.log(
        `[Webhook Purger Alert] ${a.status} ` +
          `(alerts=${a.alertsSent}, recoveries=${a.recoveriesSent}, transitions=${a.transitions}).`,
      );
    } else if (a.status !== "no_changes" && a.status !== "disabled") {
      console.log(`[Webhook Purger Alert] ${a.status}`);
    }
  } catch (e) {
    console.error("[Webhook Purger Alert] Tick failed:", e);
  }

  // Task #263 — rolling 24h stall-count alert for the delivery-body
  // purger. Independent of the binary "stalled right now" alerter
  // above: this fires when the count of stalls (errored ticks + gap
  // stalls) over a configurable window crosses a configurable
  // threshold, then dedupes via a singleton state row + admin_alerts
  // upsert. Lazy-imported for the same isolation reason.
  try {
    const { tickStallCountAlert } = await import(
      "./webhook-purger-stall-count-alert"
    );
    const s = await tickStallCountAlert();
    if (s.status === "alert_sent" || s.status === "recovery_sent") {
      const ev = s.evaluation;
      console.log(
        `[Webhook Purger Stall Count Alert] ${s.status}` +
          (ev
            ? ` (count=${ev.stallCount}, threshold=${ev.threshold}, window=${ev.windowHours}h).`
            : "."),
      );
    } else if (s.status !== "no_change" && s.status !== "disabled") {
      console.log(`[Webhook Purger Stall Count Alert] ${s.status}`);
    }
  } catch (e) {
    console.error("[Webhook Purger Stall Count Alert] Tick failed:", e);
  }

  // Task #1327 — passive email alert when the daily digest itself
  // hasn't been sent within its cadence + grace. Independent of all
  // other alerters above so a failure in one cannot mask the others.
  // Lazy-imported for the same isolation reason.
  try {
    const { tickDigestOverdueAlert } = await import(
      "./webhook-purger-digest-overdue-alert"
    );
    const o = await tickDigestOverdueAlert();
    if (
      o.status === "alert_sent" ||
      o.status === "alert_repeated" ||
      o.status === "recovery_sent"
    ) {
      const ev = o.evaluation;
      console.log(
        `[Webhook Purger Digest Overdue] ${o.status}` +
          (ev
            ? ` (age=${ev.ageHours}h, cadence=${ev.cadenceHours}h, grace=${ev.graceHours}h).`
            : "."),
      );
    } else if (o.status !== "no_change" && o.status !== "unknown") {
      console.log(`[Webhook Purger Digest Overdue] ${o.status}`);
    }
  } catch (e) {
    console.error("[Webhook Purger Digest Overdue] Tick failed:", e);
  }
}

export function startPurgerDigestScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  setTimeout(() => void runPurgerSchedulerTick(), 60 * 1000).unref?.();
  const t = setInterval(() => void runPurgerSchedulerTick(), TICK_INTERVAL_MS);
  if (typeof t.unref === "function") t.unref();
}
