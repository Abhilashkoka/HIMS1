import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import {
  computeDigestDueState,
  isValidTimezone,
  type DigestSettingsLike,
} from "./admin-alert-digest-schedule";
import {
  buildWebhooksPageUrl,
} from "./webhook-purger-digest";
import { getDigestExcludedRecipients } from "./admin-alert-digest";
import {
  getTopFilterRescueCombos,
  type FilterRescueCombo,
} from "./public-api/webhooks";

/**
 * Weekly email digest of the most common "filter dead-ends" admins ran into
 * on the Webhooks admin page (Active subscriptions / Recent deliveries
 * rescue banners). The same data the live "Filter dead-ends (last 30 days)"
 * panel renders, but emailed once a week so org admins who rarely visit the
 * page still see the foot-gun signal.
 *
 * Scope: one email per org (per week), addressed to that org's admin
 * accounts. The data is org-scoped — we never aggregate cross-tenant
 * rescue events into a single email.
 *
 * Privacy: the upstream `getTopFilterRescueCombos` helper only returns
 * categorical filter flags (e.g. `{url: true, status: "all"}`) — never the
 * literal URL substring, branch name, or event name. The email surfaces
 * exactly the same shape, so the no-PII guarantee from the panel carries
 * through unchanged. We assert that in tests and add an explicit comment
 * at the render call site.
 *
 * Schedule (env-tunable, all optional):
 *   WEBHOOK_FILTER_RESCUE_DIGEST_ENABLED  ("true"/"false", default "true")
 *   WEBHOOK_FILTER_RESCUE_DIGEST_DAY      (0=Sun..6=Sat, default 1=Mon)
 *   WEBHOOK_FILTER_RESCUE_DIGEST_HOUR_UTC (0-23, default 8)
 *   WEBHOOK_FILTER_RESCUE_DIGEST_MINUTE   (0-59, default 0)
 *   WEBHOOK_FILTER_RESCUE_DIGEST_TZ       (IANA tz, default "UTC")
 *
 * Opt-out:
 *  - Per-recipient: any email address listed in
 *    `admin_alert_digest_settings.excluded_recipients` (the centralized
 *    cross-digest opt-out list managed by admins on the digest settings
 *    panel) is dropped from this digest's recipient list before send.
 *    Same mechanism as for the admin alert and finance override digests.
 *  - Global: operators can disable this digest entirely via the
 *    `WEBHOOK_FILTER_RESCUE_DIGEST_ENABLED=false` env var, mirroring the
 *    existing weekly finance-override-digest opt-out path.
 *
 * Idempotency: a row in `webhook_filter_rescue_digest_log` keyed by
 * (org_id, period_id) is written every time a digest is delivered or
 * intentionally skipped. The scheduler will not re-send for the same
 * (org, weekly period) within the same period.
 */

const ADMIN_ROLE_KEYS = [
  "super_admin",
  "hospital_admin",
  "org_admin",
  "admin",
] as const;

const WINDOW_DAYS = 7;
// Match the live "Filter dead-ends (last 30 days)" panel on the
// Webhooks admin page, which renders the top 3 combos. Keeping the
// digest in lockstep with the panel avoids "the email shows 5 but the
// page shows 3" confusion.
const TOP_LIMIT = 3;

let logTableReady: Promise<void> | null = null;
let settingsTableReady: Promise<void> | null = null;

export interface FilterRescueDigestSettings extends DigestSettingsLike {
  enabled: boolean;
  frequency: "weekly";
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
  /** Operator-configured email addresses that always receive the digest
   *  in addition to the per-org admin role recipients. Useful for an
   *  `ops@company.com` mailing list that wants visibility across every
   *  tenant's weekly summary. */
  extraRecipients: string[];
  lastSentAt: string | null;
  lastPeriodId: string | null;
  updatedAt: string | null;
}

/**
 * Pure helper: drop any role-derived recipient that has been opted out
 * via the centralized cross-digest opt-out list
 * (`admin_alert_digest_settings.excluded_recipients`).
 *
 * Both inputs may have inconsistent casing — both `getOrgAdminEmails`
 * and the settings normalizer lower-case on write, but recipients
 * resolved from legacy `auth_users.role` could in theory leak
 * mixed-case addresses. We compare case-insensitively and preserve the
 * caller's casing in the output so the email service sees the address
 * exactly as the user owns it.
 */
export function applyDigestOptOuts(
  roleRecipients: readonly string[],
  excluded: readonly string[],
): string[] {
  const blocked = new Set(excluded.map(e => e.trim().toLowerCase()));
  return roleRecipients.filter(e => !blocked.has(e.trim().toLowerCase()));
}

function intEnv(name: string, def: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  const i = Math.floor(n);
  if (i < min || i > max) return def;
  return i;
}

/**
 * Seed values for a fresh install. The env vars
 * (`WEBHOOK_FILTER_RESCUE_DIGEST_*`) are read once when the singleton
 * settings row is first created in `ensureSettingsTable`; after that,
 * admins manage cadence/enabled/extras from the Webhooks page. This
 * preserves the existing operator-set defaults from before Task #599
 * while letting org admins self-serve afterwards.
 */
function envSeedSettings(): {
  enabled: boolean;
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
} {
  const tz = process.env["WEBHOOK_FILTER_RESCUE_DIGEST_TZ"] || "UTC";
  return {
    enabled: process.env["WEBHOOK_FILTER_RESCUE_DIGEST_ENABLED"] !== "false",
    hourOfDay: intEnv("WEBHOOK_FILTER_RESCUE_DIGEST_HOUR_UTC", 8, 0, 23),
    minuteOfHour: intEnv("WEBHOOK_FILTER_RESCUE_DIGEST_MINUTE", 0, 0, 59),
    dayOfWeek: intEnv("WEBHOOK_FILTER_RESCUE_DIGEST_DAY", 1, 0, 6),
    timezone: isValidTimezone(tz) ? tz : "UTC",
  };
}

function ensureSettingsTable(): Promise<void> {
  if (!settingsTableReady) {
    settingsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_filter_rescue_digest_settings (
          id               INTEGER PRIMARY KEY DEFAULT 1,
          enabled          BOOLEAN NOT NULL DEFAULT TRUE,
          day_of_week      INTEGER NOT NULL DEFAULT 1,
          hour_of_day      INTEGER NOT NULL DEFAULT 8,
          minute_of_hour   INTEGER NOT NULL DEFAULT 0,
          timezone         TEXT NOT NULL DEFAULT 'UTC',
          extra_recipients TEXT[] NOT NULL DEFAULT '{}',
          last_sent_at     TIMESTAMPTZ,
          last_period_id   TEXT,
          updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT webhook_filter_rescue_digest_settings_singleton CHECK (id = 1)
        )
      `);
      const seed = envSeedSettings();
      await db.execute(sql`
        INSERT INTO webhook_filter_rescue_digest_settings
          (id, enabled, day_of_week, hour_of_day, minute_of_hour, timezone)
        VALUES (1, ${seed.enabled}, ${seed.dayOfWeek}, ${seed.hourOfDay},
                ${seed.minuteOfHour}, ${seed.timezone})
        ON CONFLICT (id) DO NOTHING
      `);
    })().catch(err => {
      settingsTableReady = null;
      throw err;
    });
  }
  return settingsTableReady;
}

interface SettingsRow {
  enabled: boolean;
  day_of_week: number;
  hour_of_day: number;
  minute_of_hour: number;
  timezone: string;
  extra_recipients: string[] | null;
  last_sent_at: string | Date | null;
  last_period_id: string | null;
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

function rowToSettings(row: SettingsRow): FilterRescueDigestSettings {
  return {
    enabled: !!row.enabled,
    frequency: "weekly",
    hourOfDay: Math.max(0, Math.min(23, Number(row.hour_of_day) || 0)),
    minuteOfHour: Math.max(0, Math.min(59, Number(row.minute_of_hour) || 0)),
    dayOfWeek: Math.max(0, Math.min(6, Number(row.day_of_week) || 0)),
    timezone: row.timezone || "UTC",
    extraRecipients: normalizeRecipients(row.extra_recipients),
    lastSentAt: row.last_sent_at
      ? new Date(row.last_sent_at as string).toISOString()
      : null,
    lastPeriodId: row.last_period_id,
    updatedAt: row.updated_at
      ? new Date(row.updated_at as string).toISOString()
      : null,
  };
}

export async function getFilterRescueDigestSettings(): Promise<FilterRescueDigestSettings> {
  await ensureSettingsTable();
  const r = await db.execute(sql`
    SELECT enabled, day_of_week, hour_of_day, minute_of_hour, timezone,
           extra_recipients, last_sent_at, last_period_id, updated_at
      FROM webhook_filter_rescue_digest_settings WHERE id = 1
  `);
  const row = r.rows[0] as unknown as SettingsRow | undefined;
  if (!row) {
    const seed = envSeedSettings();
    return {
      ...seed,
      frequency: "weekly",
      extraRecipients: [],
      lastSentAt: null,
      lastPeriodId: null,
      updatedAt: null,
    };
  }
  return rowToSettings(row);
}

export interface FilterRescueDigestSettingsUpdate {
  enabled?: boolean;
  dayOfWeek?: number;
  hourOfDay?: number;
  minuteOfHour?: number;
  timezone?: string;
  extraRecipients?: string[];
}

export async function updateFilterRescueDigestSettings(
  patch: FilterRescueDigestSettingsUpdate,
): Promise<FilterRescueDigestSettings> {
  await ensureSettingsTable();
  const current = await getFilterRescueDigestSettings();
  const next: FilterRescueDigestSettings = {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.dayOfWeek !== undefined ? { dayOfWeek: patch.dayOfWeek } : {}),
    ...(patch.hourOfDay !== undefined ? { hourOfDay: patch.hourOfDay } : {}),
    ...(patch.minuteOfHour !== undefined
      ? { minuteOfHour: patch.minuteOfHour }
      : {}),
    ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    ...(patch.extraRecipients !== undefined
      ? { extraRecipients: normalizeRecipients(patch.extraRecipients) }
      : {}),
  };

  if (
    !Number.isInteger(next.dayOfWeek) ||
    next.dayOfWeek < 0 ||
    next.dayOfWeek > 6
  ) {
    throw new Error("dayOfWeek must be an integer between 0 (Sun) and 6 (Sat)");
  }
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

  await pool.query(
    `UPDATE webhook_filter_rescue_digest_settings
        SET enabled = $1,
            day_of_week = $2,
            hour_of_day = $3,
            minute_of_hour = $4,
            timezone = $5,
            extra_recipients = $6::text[],
            updated_at = NOW()
      WHERE id = 1`,
    [
      next.enabled,
      next.dayOfWeek,
      next.hourOfDay,
      next.minuteOfHour,
      next.timezone,
      next.extraRecipients,
    ],
  );
  return await getFilterRescueDigestSettings();
}

/**
 * Back-compat shim: the rest of this module previously called
 * `loadDigestSettings()` synchronously to pull env-var defaults. It is
 * kept exported for any test/script imports that haven't been migrated
 * yet — new code should call the async `getFilterRescueDigestSettings()`.
 */
export function loadDigestSettings(): FilterRescueDigestSettings {
  const seed = envSeedSettings();
  return {
    ...seed,
    frequency: "weekly",
    extraRecipients: [],
    lastSentAt: null,
    lastPeriodId: null,
    updatedAt: null,
  };
}

function ensureLogTable(): Promise<void> {
  if (!logTableReady) {
    logTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_filter_rescue_digest_log (
          org_id           INTEGER NOT NULL,
          period_id        TEXT NOT NULL,
          combo_count      INTEGER NOT NULL DEFAULT 0,
          deliveries_total INTEGER NOT NULL DEFAULT 0,
          subscriptions_total INTEGER NOT NULL DEFAULT 0,
          recipient_count  INTEGER NOT NULL DEFAULT 0,
          status           TEXT NOT NULL DEFAULT 'sent',
          sent_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (org_id, period_id)
        )
      `);
    })().catch(err => {
      logTableReady = null;
      throw err;
    });
  }
  return logTableReady;
}

interface OrgRow {
  id: number;
  name: string;
}

/**
 * Orgs that recorded at least one filter-rescue event in the window.
 * Joined to `auth_organizations` so we can render the org name in the
 * email subject. We deliberately limit candidate orgs to those with
 * actual events — there is no value in emailing "you had zero
 * dead-ends this week" to every org.
 */
async function listOrgsWithRescueEvents(windowFrom: Date): Promise<OrgRow[]> {
  const eventsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables
     WHERE table_name='webhook_filter_rescue_events'
  `);
  if (eventsTbl.rows.length === 0) return [];
  const orgsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_organizations'
  `);
  if (orgsTbl.rows.length === 0) return [];

  const r = await pool.query(
    `SELECT DISTINCT o.id, o.name
       FROM auth_organizations o
       JOIN webhook_filter_rescue_events e ON e.org_id = o.id
      WHERE o.is_active = true
        AND e.created_at >= $1
      ORDER BY o.id`,
    [windowFrom.toISOString()],
  );
  return (r.rows as Array<{ id: number; name: string }>).map(row => ({
    id: Number(row.id),
    name: String(row.name ?? `Org #${row.id}`),
  }));
}

/**
 * Resolve admin emails for a single org. Mirrors the resolution used in
 * `finance-override-digest::getFinanceLeadEmails` but narrowed to the
 * admin role keys (we do not include finance leads here — the dead-end
 * panel is admin-tooling, not finance-relevant).
 *
 * Combines:
 *  - Legacy `auth_users.role` admins in the org
 *  - RBAC-assigned admin roles (`user_roles -> roles.role_key`) where the
 *    role is org-scoped to this org (or unscoped)
 */
export async function getOrgAdminEmails(orgId: number): Promise<string[]> {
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

  const roleCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
     WHERE table_name='auth_users' AND column_name='role'
  `);
  if (roleCol.rows.length > 0) {
    const r = await pool.query(
      `SELECT DISTINCT u.email
         FROM auth_users u
        WHERE u.is_active = true
          AND u.org_id = $2
          AND u.email IS NOT NULL AND u.email <> ''
          AND u.role = ANY($1::text[])`,
      [[...ADMIN_ROLE_KEYS], orgId],
    );
    for (const row of r.rows as Array<{ email: string }>) {
      const e = row.email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  const rolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='roles'
  `);
  const userRolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='user_roles'
  `);
  if (rolesTbl.rows.length > 0 && userRolesTbl.rows.length > 0) {
    const r = await pool.query(
      `SELECT DISTINCT u.email
         FROM auth_users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
         JOIN roles r ON r.id = ur.role_id
        WHERE u.is_active = true
          AND u.org_id = $2
          AND u.email IS NOT NULL AND u.email <> ''
          AND r.role_key = ANY($1::text[])
          AND (ur.org_id IS NULL OR ur.org_id = $2)
          AND (r.org_id IS NULL OR r.org_id = $2)`,
      [[...ADMIN_ROLE_KEYS], orgId],
    );
    for (const row of r.rows as Array<{ email: string }>) {
      const e = row.email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  return [...emails].sort();
}

export interface OrgFilterRescueData {
  windowDays: number;
  totals: { deliveries: number; subscriptions: number };
  combos: FilterRescueCombo[];
}

export async function collectOrgFilterRescueData(
  orgId: number,
): Promise<OrgFilterRescueData> {
  return await getTopFilterRescueCombos(orgId, {
    days: WINDOW_DAYS,
    limit: TOP_LIMIT,
  });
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

/**
 * Pretty-print a filter-shape object as `key=value` pairs sorted by key.
 * The shape is guaranteed by the caller to be categorical flags only —
 * see `recordFilterRescueEvent` and the `filterShape` validation in
 * `routes/public-api.ts`. We never include the literal URL substring,
 * branch name, or event name; only the categorical flags ("url present",
 * "status bucket", etc.).
 */
function describeShape(shape: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const k of Object.keys(shape).sort()) {
    const v = shape[k];
    if (v === null || v === undefined) continue;
    parts.push(`${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(", ") || "(no filter set)";
}

export interface FilterRescueDigestRender {
  subject: string;
  text: string;
  html: string;
}

export function renderFilterRescueDigest(
  org: { id: number; name: string },
  data: OrgFilterRescueData,
  windowFrom: Date,
  windowTo: Date,
): FilterRescueDigestRender {
  const fromIso = fmtDate(windowFrom);
  const toExclusive = new Date(windowTo.getTime() - 1);
  const toIso = fmtDate(toExclusive);
  const totalEvents = data.totals.deliveries + data.totals.subscriptions;
  const link = buildWebhooksPageUrl();

  const subject =
    `[HIMS] ${org.name}: ${totalEvents} webhook filter dead-end` +
    `${totalEvents === 1 ? "" : "s"} this week`;

  const textComboLines = data.combos.length === 0
    ? [`  (no top combos — events recorded but grouping returned empty)`]
    : data.combos.map((c, i) => {
        const surfaceLabel =
          c.surface === "deliveries" ? "Deliveries" : "Subscriptions";
        return [
          `  ${i + 1}. ${surfaceLabel} — ${describeShape(c.filterShape)}`,
          `     ${c.totalCount} event${c.totalCount === 1 ? "" : "s"}` +
            ` (${c.shownCount} banner shown · ${c.resetCount} Show-all clicked)`,
          `     Last hit: ${c.lastSeenAt}`,
        ].join("\n");
      });

  const text = [
    `Top webhook filter dead-ends for ${org.name}`,
    `Window: ${fromIso} to ${toIso} (last ${data.windowDays} days)`,
    ``,
    `These are the saved-filter combos that hid every row from your`,
    `admins on the Webhooks page. Only categorical filter flags are`,
    `recorded — no URL substrings, branch names, or event names.`,
    ``,
    `Banner events this window:`,
    `  Recent deliveries:    ${data.totals.deliveries}`,
    `  Active subscriptions: ${data.totals.subscriptions}`,
    ``,
    `Top combos:`,
    ...textComboLines,
    ``,
    `Open the Filter dead-ends panel for the live view: ${link}`,
  ].join("\n");

  const comboRowsHtml = data.combos.length === 0
    ? `<tr><td colspan="3" style="padding:8px;color:#6B7280">(no top combos — events recorded but grouping returned empty)</td></tr>`
    : data.combos.map((c, i) => {
        const surfaceLabel =
          c.surface === "deliveries" ? "Deliveries" : "Subscriptions";
        const splitLabel =
          `${c.shownCount} shown · ${c.resetCount} reset`;
        return `<tr>
          <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;vertical-align:top">
            <div style="font-weight:600">${i + 1}. ${escapeHtml(surfaceLabel)}</div>
            <code style="font-size:12px;color:#6B7280">${escapeHtml(describeShape(c.filterShape))}</code>
          </td>
          <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;vertical-align:top">
            <div style="font-weight:600">${c.totalCount}</div>
            <div style="font-size:11px;color:#6B7280">${escapeHtml(splitLabel)}</div>
          </td>
          <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;vertical-align:top;font-size:11px;color:#6B7280">
            ${escapeHtml(c.lastSeenAt)}
          </td>
        </tr>`;
      }).join("");

  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px">${escapeHtml(org.name)}: weekly webhook filter dead-end digest</h2>
    <p style="color:#6B7280;margin:0 0 16px 0;font-size:13px">
      Window ${escapeHtml(fromIso)} &mdash; ${escapeHtml(toIso)} (last ${data.windowDays} days)
    </p>
    <p style="color:#6B7280;font-size:13px;margin:0 0 16px 0">
      These are the saved-filter combos that hid every row from your admins
      on the Webhooks page. Only categorical filter flags are recorded
      &mdash; no URL substrings, branch names, or event names.
    </p>
    <table style="border-collapse:collapse;margin-bottom:16px">
      <tr><td style="padding:4px 8px;color:#6B7280">Recent deliveries banner events</td><td style="padding:4px 8px;font-weight:600;text-align:right">${data.totals.deliveries}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Active subscriptions banner events</td><td style="padding:4px 8px;font-weight:600;text-align:right">${data.totals.subscriptions}</td></tr>
    </table>
    <h3 style="margin:16px 0 8px 0;font-size:14px">Top combos</h3>
    <table style="border-collapse:collapse;width:100%">
      <thead><tr>
        <th style="text-align:left;padding:6px 8px;border-bottom:2px solid #111;font-size:12px">Surface · filter shape</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:2px solid #111;font-size:12px">Events</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:2px solid #111;font-size:12px">Last hit</th>
      </tr></thead>
      <tbody>${comboRowsHtml}</tbody>
    </table>
    <p style="margin-top:16px">
      <a href="${escapeHtml(link)}" style="color:#2563EB">Open the Filter dead-ends panel for the live view &rarr;</a>
    </p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you are an org admin for ${escapeHtml(org.name)}.
      To stop these emails for your address, ask an admin to add it to the
      digest opt-out list on the admin alert digest settings panel.
    </p>
  </div>`;

  return { subject, text, html };
}

export type OrgDigestStatus =
  | "sent"
  | "skipped_no_events"
  | "skipped_no_recipients"
  | "skipped_already_sent"
  | "skipped_email_disabled"
  | "send_failed";

export interface OrgDigestResult {
  orgId: number;
  orgName: string;
  status: OrgDigestStatus;
  comboCount: number;
  deliveriesTotal: number;
  subscriptionsTotal: number;
  recipientCount: number;
}

interface RunOrgOpts {
  periodId: string | null;
  windowFrom: Date;
  windowTo: Date;
  force?: boolean;
}

async function recordLog(
  orgId: number,
  periodId: string,
  status: OrgDigestStatus,
  data: OrgFilterRescueData,
  recipientCount: number,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO webhook_filter_rescue_digest_log
      (org_id, period_id, combo_count, deliveries_total, subscriptions_total,
       recipient_count, status)
    VALUES
      (${orgId}, ${periodId}, ${data.combos.length},
       ${data.totals.deliveries}, ${data.totals.subscriptions},
       ${recipientCount}, ${status})
    ON CONFLICT (org_id, period_id) DO NOTHING
  `);
}

async function runForOrg(
  org: OrgRow,
  opts: RunOrgOpts,
): Promise<OrgDigestResult> {
  await ensureLogTable();
  const { periodId, windowFrom, windowTo, force } = opts;

  if (periodId && !force) {
    const already = await db.execute(sql`
      SELECT 1 FROM webhook_filter_rescue_digest_log
       WHERE org_id = ${org.id} AND period_id = ${periodId}
    `);
    if (already.rows.length > 0) {
      return {
        orgId: org.id,
        orgName: org.name,
        status: "skipped_already_sent",
        comboCount: 0,
        deliveriesTotal: 0,
        subscriptionsTotal: 0,
        recipientCount: 0,
      };
    }
  }

  const data = await collectOrgFilterRescueData(org.id);
  const totalEvents = data.totals.deliveries + data.totals.subscriptions;

  if (totalEvents === 0) {
    if (periodId) {
      await recordLog(org.id, periodId, "skipped_no_events", data, 0);
    }
    return {
      orgId: org.id,
      orgName: org.name,
      status: "skipped_no_events",
      comboCount: 0,
      deliveriesTotal: 0,
      subscriptionsTotal: 0,
      recipientCount: 0,
    };
  }

  const roleRecipients = await getOrgAdminEmails(org.id);
  // Drop any address that's been opted out via the centralized
  // cross-digest exclusion list (`admin_alert_digest_settings.
  // excluded_recipients`). This is the same notification-preference
  // surface the admin alert and finance override digests will read
  // from — admins manage one list and it silences every digest for
  // that recipient.
  const excluded = await getDigestExcludedRecipients();
  const filteredRoleRecipients = applyDigestOptOuts(roleRecipients, excluded);
  // Union the operator-configured extras (set once globally on the
  // singleton settings row, e.g. `ops@company.com`) into every org's
  // recipient list. Extras are NOT subject to the cross-digest opt-out
  // list — they are explicit opt-ins set by an admin and intended to
  // ride along regardless of personal preferences (same posture as the
  // purger digest's extras).
  const settings = await getFilterRescueDigestSettings().catch(() => null);
  const extras = settings?.extraRecipients ?? [];
  const dedup = new Set<string>(
    filteredRoleRecipients.map(e => e.trim().toLowerCase()),
  );
  for (const e of extras) {
    const lc = e.trim().toLowerCase();
    if (lc) dedup.add(lc);
  }
  const recipients = [...dedup].sort();
  if (recipients.length === 0) {
    if (periodId) {
      await recordLog(org.id, periodId, "skipped_no_recipients", data, 0);
    }
    return {
      orgId: org.id,
      orgName: org.name,
      status: "skipped_no_recipients",
      comboCount: data.combos.length,
      deliveriesTotal: data.totals.deliveries,
      subscriptionsTotal: data.totals.subscriptions,
      recipientCount: 0,
    };
  }

  if (!isEmailConfigured()) {
    // Intentionally do NOT write a `webhook_filter_rescue_digest_log`
    // row here: an SMTP outage is transient and we want the next tick
    // to retry as soon as email comes back online (the "due" check
    // already prevents minute-by-minute spam — see `tickFilterRescueDigest`,
    // which only enters this path when at least one org hasn't yet been
    // logged for the current period). Same posture as the other digest
    // services (admin alert, finance override, webhook purger).
    return {
      orgId: org.id,
      orgName: org.name,
      status: "skipped_email_disabled",
      comboCount: data.combos.length,
      deliveriesTotal: data.totals.deliveries,
      subscriptionsTotal: data.totals.subscriptions,
      recipientCount: recipients.length,
    };
  }

  const { subject, text, html } = renderFilterRescueDigest(
    org,
    data,
    opts.windowFrom,
    opts.windowTo,
  );

  // Send one email per recipient so an admin's address never appears
  // in another admin's `To` header. Even within a single org, admins
  // belonging to different branches or external auditor accounts may
  // not want their address visible to peers — this is the same
  // posture the purger digest enforces.
  let sent = 0;
  for (const r of recipients) {
    const ok = await sendMail({ to: r, subject, text, html });
    if (ok) sent++;
  }
  if (sent === 0) {
    // Persist the failure so admins can see it in the digest history
    // table (and click Resend once the SMTP outage clears). We write
    // under a synthesised period_id — `${periodId}-failed-<iso>` —
    // rather than the canonical periodId, so the failed row does NOT
    // collide with the scheduler's "skip if a row exists for this
    // period" dedup check in `tickFilterRescueDigest`. That preserves
    // the existing retry posture: the next tick still treats this org
    // as pending for the current period and tries again, while the
    // failed attempt remains visible as an audit row that the per-row
    // Resend action can pick up.
    if (periodId) {
      const failedPeriodId = `${periodId}-failed-${new Date().toISOString()}`;
      await recordLog(
        org.id,
        failedPeriodId,
        "send_failed",
        data,
        recipients.length,
      );
    }
    return {
      orgId: org.id,
      orgName: org.name,
      status: "send_failed",
      comboCount: data.combos.length,
      deliveriesTotal: data.totals.deliveries,
      subscriptionsTotal: data.totals.subscriptions,
      recipientCount: recipients.length,
    };
  }

  if (periodId) {
    await recordLog(org.id, periodId, "sent", data, sent);
  }

  return {
    orgId: org.id,
    orgName: org.name,
    status: "sent",
    comboCount: data.combos.length,
    deliveriesTotal: data.totals.deliveries,
    subscriptionsTotal: data.totals.subscriptions,
    recipientCount: sent,
  };
}

/**
 * Single-org redelivery wrapper for the admin "Resend" action.
 *
 * Validates that there is a recoverable history row matching
 * (orgId, periodId) — only `send_failed` and `skipped_no_recipients`
 * are eligible; everything else is rejected so a caller can't use
 * this entry point to force-send a digest for an arbitrary org.
 *
 * On success, runs the same per-org pipeline as the scheduler with
 * `force: true` and a synthesised `manual-resend-<iso>` periodId.
 * The manual periodId is required because `recordLog` writes
 * ON CONFLICT (org_id, period_id) DO NOTHING — reusing the original
 * periodId would silently preserve the failed/skipped row and the
 * new outcome would never appear in the history table.
 *
 * To make the resend outcome visible in the table even when the
 * underlying `runForOrg` does not persist the result under the
 * manual periodId (it logs `send_failed` under a synthesised
 * `${periodId}-failed-<iso>` row, and skips logging entirely for
 * `skipped_email_disabled`), this wrapper writes a fallback row
 * keyed by the manual periodId for those statuses so the admin
 * always sees a new row land at the top of the history with the
 * exact periodId they just clicked Resend on.
 */
export type ResendIneligibleReason =
  | "org_not_found"
  | "row_not_found"
  | "row_not_recoverable";

export type RunForOrgResult =
  | OrgDigestResult
  | { status: ResendIneligibleReason; orgId: number };

const RECOVERABLE_STATUSES: ReadonlySet<OrgDigestStatus> = new Set([
  "send_failed",
  "skipped_no_recipients",
]);

export async function runFilterRescueDigestForOrg(
  orgId: number,
  periodId: string,
  opts?: { now?: Date },
): Promise<RunForOrgResult> {
  await ensureLogTable();

  const orgsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_organizations'
  `);
  if (orgsTbl.rows.length === 0) {
    return { status: "org_not_found", orgId };
  }
  const orgRow = await pool.query(
    `SELECT id, name FROM auth_organizations
      WHERE id = $1 AND is_active = true
      LIMIT 1`,
    [orgId],
  );
  if (orgRow.rows.length === 0) {
    return { status: "org_not_found", orgId };
  }

  const logRow = await db.execute(sql`
    SELECT status FROM webhook_filter_rescue_digest_log
     WHERE org_id = ${orgId} AND period_id = ${periodId}
     LIMIT 1
  `);
  if (logRow.rows.length === 0) {
    return { status: "row_not_found", orgId };
  }
  const existingStatus = String(
    (logRow.rows[0] as { status: string }).status,
  ) as OrgDigestStatus;
  if (!RECOVERABLE_STATUSES.has(existingStatus)) {
    return { status: "row_not_recoverable", orgId };
  }

  const row = orgRow.rows[0] as { id: number; name: string };
  const org: OrgRow = {
    id: Number(row.id),
    name: String(row.name ?? `Org #${row.id}`),
  };

  const now = opts?.now ?? new Date();
  const windowTo = now;
  const windowFrom = new Date(
    windowTo.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );
  const manualPeriodId = `manual-resend-${now.toISOString()}`;

  const result = await runForOrg(org, {
    periodId: manualPeriodId,
    windowFrom,
    windowTo,
    force: true,
  });

  // `runForOrg` only persists "sent", "skipped_no_events", and
  // "skipped_no_recipients". Persist a fallback row for the two
  // non-logged outcomes so the history table always reflects the
  // attempted manual resend (the whole point of the audit row).
  if (
    result.status === "send_failed" ||
    result.status === "skipped_email_disabled"
  ) {
    await db.execute(sql`
      INSERT INTO webhook_filter_rescue_digest_log
        (org_id, period_id, combo_count, deliveries_total,
         subscriptions_total, recipient_count, status)
      VALUES
        (${org.id}, ${manualPeriodId}, ${result.comboCount},
         ${result.deliveriesTotal}, ${result.subscriptionsTotal},
         ${result.recipientCount}, ${result.status})
      ON CONFLICT (org_id, period_id) DO NOTHING
    `);
  }

  return result;
}

/**
 * Run the digest for every org with rescue events in the previous 7 days.
 *
 * Manual invocation: this entry point intentionally does NOT consult
 * `computeDigestDueState({due})` — operators can run it on demand
 * (e.g. from a one-off script or test harness) and it will use the
 * current period's `periodId` for the per-org idempotency log.
 * `force: true` additionally bypasses that idempotency, so the same
 * org can be re-sent within the same period (used by manual triggers
 * that want to redeliver).
 *
 * The scheduler entry point (`tickFilterRescueDigest`) is the one that
 * gates on `due` so the weekly cadence is enforced from the cron tick.
 */
export async function runFilterRescueDigest(opts?: {
  now?: Date;
  force?: boolean;
}): Promise<OrgDigestResult[]> {
  const now = opts?.now ?? new Date();
  const settings = await getFilterRescueDigestSettings();
  const { periodId } = computeDigestDueState(settings, now);
  const windowTo = now;
  const windowFrom = new Date(windowTo.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const orgs = await listOrgsWithRescueEvents(windowFrom);
  const results: OrgDigestResult[] = [];
  for (const o of orgs) {
    try {
      const r = await runForOrg(o, {
        periodId: opts?.force ? null : periodId,
        windowFrom,
        windowTo,
        force: !!opts?.force,
      });
      results.push(r);
    } catch (e) {
      console.error(
        `[Webhook Filter Rescue Digest] Org ${o.id} (${o.name}) failed:`,
        e,
      );
      results.push({
        orgId: o.id,
        orgName: o.name,
        status: "send_failed",
        comboCount: 0,
        deliveriesTotal: 0,
        subscriptionsTotal: 0,
        recipientCount: 0,
      });
    }
  }
  return results;
}

export interface FilterRescueDigestLogEntry {
  orgId: number;
  // `null` when the org row is missing or deactivated; callers render
  // that as a "deleted" fallback alongside the numeric id.
  orgName: string | null;
  periodId: string;
  comboCount: number;
  deliveriesTotal: number;
  subscriptionsTotal: number;
  recipientCount: number;
  status: string;
  sentAt: string;
}

export async function listFilterRescueDigestLog(
  limit = 50,
): Promise<FilterRescueDigestLogEntry[]> {
  await ensureLogTable();
  const safe = Math.min(Math.max(1, Math.floor(limit)), 200);
  // LEFT JOIN so rows for orgs that were later deleted or deactivated
  // still appear in the history (with a null name). Auth-table
  // existence is guarded the same way as the rest of this service so
  // a partially-bootstrapped dev DB still returns sensible data.
  const orgsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_organizations'
  `);
  const hasOrgs = orgsTbl.rows.length > 0;
  const r = hasOrgs
    ? await db.execute(sql`
        SELECT l.org_id,
               o.name       AS org_name,
               o.is_active  AS org_active,
               l.period_id,
               l.combo_count,
               l.deliveries_total,
               l.subscriptions_total,
               l.recipient_count,
               l.status,
               l.sent_at
          FROM webhook_filter_rescue_digest_log l
          LEFT JOIN auth_organizations o ON o.id = l.org_id
         ORDER BY l.sent_at DESC
         LIMIT ${safe}
      `)
    : await db.execute(sql`
        SELECT org_id, period_id, combo_count, deliveries_total,
               subscriptions_total, recipient_count, status, sent_at,
               NULL::text    AS org_name,
               NULL::boolean AS org_active
          FROM webhook_filter_rescue_digest_log
         ORDER BY sent_at DESC
         LIMIT ${safe}
      `);
  return r.rows.map(row => {
    const x = row as {
      org_id: number;
      org_name: string | null;
      org_active: boolean | null;
      period_id: string;
      combo_count: number;
      deliveries_total: number;
      subscriptions_total: number;
      recipient_count: number;
      status: string;
      sent_at: string | Date;
    };
    // Hard-deleted (no row) and soft-deleted (is_active=false) orgs
    // both surface as null so the wire shape is unambiguous.
    const orgName =
      x.org_name == null || x.org_active === false
        ? null
        : String(x.org_name);
    return {
      orgId: Number(x.org_id),
      orgName,
      periodId: String(x.period_id),
      comboCount: Number(x.combo_count) || 0,
      deliveriesTotal: Number(x.deliveries_total) || 0,
      subscriptionsTotal: Number(x.subscriptions_total) || 0,
      recipientCount: Number(x.recipient_count) || 0,
      status: String(x.status),
      sentAt:
        x.sent_at instanceof Date ? x.sent_at.toISOString() : String(x.sent_at),
    };
  });
}

let schedulerStarted = false;
const TICK_INTERVAL_MS = 60 * 1000;

export async function tickFilterRescueDigest(
  now: Date = new Date(),
): Promise<OrgDigestResult[] | null> {
  const settings = await getFilterRescueDigestSettings();
  if (!settings.enabled) return null;
  const { due, periodId } = computeDigestDueState(settings, now);
  if (!due || !periodId) return null;

  const windowTo = now;
  const windowFrom = new Date(windowTo.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const orgs = await listOrgsWithRescueEvents(windowFrom);
  if (orgs.length === 0) return [];

  // Only fire when at least one org has not yet been processed for this
  // period — avoids one DB round-trip per org on every tick of every minute.
  await ensureLogTable();
  const orgIds = orgs.map(o => o.id);
  const sent = await db.execute(sql`
    SELECT org_id FROM webhook_filter_rescue_digest_log
     WHERE period_id = ${periodId}
       AND org_id = ANY(${orgIds}::int[])
  `);
  const sentSet = new Set(sent.rows.map(r => Number((r as { org_id: number }).org_id)));
  const pending = orgs.filter(o => !sentSet.has(o.id));
  if (pending.length === 0) return [];

  const results: OrgDigestResult[] = [];
  for (const o of pending) {
    try {
      results.push(
        await runForOrg(o, { periodId, windowFrom, windowTo }),
      );
    } catch (e) {
      console.error(
        `[Webhook Filter Rescue Digest] Org ${o.id} (${o.name}) failed:`,
        e,
      );
    }
  }

  // Stamp the singleton settings row whenever the scheduler actually
  // delivered a digest for this period — gives the admin UI a
  // "last sent" timestamp that mirrors the purger digest panel and
  // lets future consumers (alerting, support tooling) trust those
  // columns instead of having to JOIN the log table. Skips on
  // schedule with no real sends (all skipped_no_*), so the field
  // tracks successful runs rather than every tick.
  if (results.some(r => r.status === "sent")) {
    try {
      await pool.query(
        `UPDATE webhook_filter_rescue_digest_settings
            SET last_sent_at = NOW(),
                last_period_id = $1
          WHERE id = 1`,
        [periodId],
      );
    } catch (e) {
      console.warn(
        "[Webhook Filter Rescue Digest] Failed to persist last_sent_at:",
        e,
      );
    }
  }
  return results;
}

export function startFilterRescueDigestScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const tick = async () => {
    try {
      const r = await tickFilterRescueDigest();
      if (!r || r.length === 0) return;
      const sent = r.filter(x => x.status === "sent").length;
      if (sent > 0) {
        const total = r.reduce((a, x) => a + x.comboCount, 0);
        console.log(
          `[Webhook Filter Rescue Digest] Sent ${sent} org digest(s); ${total} top combo(s) reported.`,
        );
      }
      const failed = r.filter(x => x.status === "send_failed");
      if (failed.length > 0) {
        console.warn(
          `[Webhook Filter Rescue Digest] ${failed.length} org(s) failed to send.`,
        );
      }
    } catch (e) {
      console.error("[Webhook Filter Rescue Digest] Tick failed:", e);
    }
  };

  // First probe shortly after boot so a long-running app catches up if
  // it crossed the trigger time while down.
  setTimeout(() => void tick(), 60 * 1000).unref?.();
  const t = setInterval(() => void tick(), TICK_INTERVAL_MS);
  if (typeof t.unref === "function") t.unref();
}
