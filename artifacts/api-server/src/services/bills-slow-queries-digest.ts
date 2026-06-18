import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import {
  computeDigestDueState,
  isValidTimezone,
  type DigestSettingsLike,
} from "./admin-alert-digest-schedule";
import { buildWebhooksPageUrl } from "./webhook-purger-digest";
import { getDigestExcludedRecipients } from "./admin-alert-digest";
import {
  applyDigestOptOuts,
  getOrgAdminEmails,
} from "./webhook-filter-rescue-digest";
import {
  getTopSlowBillsCombos,
  type SlowBillsCombo,
  type TopSlowBillsResult,
} from "./public-api/bills-slow-queries";

/**
 * Weekly email digest of the slowest partner `/v1/bills` API calls per
 * org. The same data the live "Slow `/v1/bills` calls" audit log renders
 * on the Webhooks admin page, but emailed once a week so org admins who
 * rarely open that page still notice partner-API performance drift.
 *
 * This mirrors the webhook filter-rescue digest one-for-one (settings,
 * scheduler, log table, per-recipient opt-out, operator extras, manual
 * send/resend) — see `webhook-filter-rescue-digest.ts` for the canonical
 * pattern. The only difference is the data source: instead of the
 * filter-dead-end combos we aggregate the top slow-bills filter combos by
 * total DB-time footprint, call count, and p95.
 *
 * Scope: one email per org (per week), addressed to that org's admin
 * accounts. The data is org-scoped — we never aggregate cross-tenant slow
 * calls into a single email.
 *
 * Privacy: the upstream `getTopSlowBillsCombos` helper only returns the
 * categorical filter shape (e.g. `{dateField, cancelled, category:"set"}`)
 * — never the literal date bounds, category value, or pagination cursor.
 * The email surfaces exactly the same shape, so no tenant-specific value
 * leaks into the body.
 *
 * Schedule (env-tunable, all optional; seed each org's defaults + act as
 * a global scheduler kill-switch via BILLS_SLOW_QUERY_DIGEST_ENABLED):
 *   BILLS_SLOW_QUERY_DIGEST_ENABLED  ("true"/"false", default "true")
 *   BILLS_SLOW_QUERY_DIGEST_DAY      (0=Sun..6=Sat, default 1=Mon)
 *   BILLS_SLOW_QUERY_DIGEST_HOUR_UTC (0-23, default 8)
 *   BILLS_SLOW_QUERY_DIGEST_MINUTE   (0-59, default 0)
 *   BILLS_SLOW_QUERY_DIGEST_TZ       (IANA tz, default "UTC")
 *
 * Opt-out:
 *  - Per-recipient: any email address listed in
 *    `admin_alert_digest_settings.excluded_recipients` (the centralized
 *    cross-digest opt-out list) is dropped before send — same mechanism
 *    as every other digest.
 *  - Global: operators can disable this digest via the
 *    `BILLS_SLOW_QUERY_DIGEST_ENABLED=false` env var seed, or admins can
 *    toggle `enabled` on the settings panel at any time.
 *
 * Idempotency: a row in `bills_slow_query_digest_log` keyed by
 * (org_id, period_id) is written for every delivery or intentional skip.
 * The scheduler will not re-send for the same (org, weekly period).
 */

const WINDOW_DAYS = 7;
// Match the live "Slow `/v1/bills` calls" panel default page size feel —
// the email surfaces the top 5 combos by total DB-time footprint.
const TOP_LIMIT = 5;

let logTableReady: Promise<void> | null = null;
let settingsTableReady: Promise<void> | null = null;

export interface BillsSlowQueryDigestSettings extends DigestSettingsLike {
  enabled: boolean;
  frequency: "weekly";
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
  /** Operator-configured addresses that always receive the digest in
   *  addition to the per-org admin role recipients (e.g. an
   *  `ops@company.com` list watching every tenant). */
  extraRecipients: string[];
  lastSentAt: string | null;
  lastPeriodId: string | null;
  updatedAt: string | null;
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

function envSeedSettings(): {
  enabled: boolean;
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
} {
  const tz = process.env["BILLS_SLOW_QUERY_DIGEST_TZ"] || "UTC";
  return {
    enabled: process.env["BILLS_SLOW_QUERY_DIGEST_ENABLED"] !== "false",
    hourOfDay: intEnv("BILLS_SLOW_QUERY_DIGEST_HOUR_UTC", 8, 0, 23),
    minuteOfHour: intEnv("BILLS_SLOW_QUERY_DIGEST_MINUTE", 0, 0, 59),
    dayOfWeek: intEnv("BILLS_SLOW_QUERY_DIGEST_DAY", 1, 0, 6),
    timezone: isValidTimezone(tz) ? tz : "UTC",
  };
}

// Per-org digest settings. Keyed by `org_id` so every tenant owns its
// own enable/disable, schedule, timezone, and operator-extras — one
// org's admin can never read or mutate another org's digest config.
// The env vars (`BILLS_SLOW_QUERY_DIGEST_*`) only supply the *defaults*
// used when an org has no row yet (and act as a global scheduler
// kill-switch via `loadDigestSettings().enabled`). A deliberately new
// table name (`*_org_settings`) sidesteps any legacy singleton table an
// earlier build may have bootstrapped — this feature ships per-org from
// the start, so there is no singleton data worth migrating.
function ensureSettingsTable(): Promise<void> {
  if (!settingsTableReady) {
    settingsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS bills_slow_query_digest_org_settings (
          org_id           INTEGER PRIMARY KEY,
          enabled          BOOLEAN NOT NULL DEFAULT TRUE,
          day_of_week      INTEGER NOT NULL DEFAULT 1,
          hour_of_day      INTEGER NOT NULL DEFAULT 8,
          minute_of_hour   INTEGER NOT NULL DEFAULT 0,
          timezone         TEXT NOT NULL DEFAULT 'UTC',
          extra_recipients TEXT[] NOT NULL DEFAULT '{}',
          last_sent_at     TIMESTAMPTZ,
          last_period_id   TEXT,
          updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    })().catch((err) => {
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

function rowToSettings(row: SettingsRow): BillsSlowQueryDigestSettings {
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

export async function getBillsSlowQueryDigestSettings(
  orgId: number,
): Promise<BillsSlowQueryDigestSettings> {
  await ensureSettingsTable();
  const r = await db.execute(sql`
    SELECT enabled, day_of_week, hour_of_day, minute_of_hour, timezone,
           extra_recipients, last_sent_at, last_period_id, updated_at
      FROM bills_slow_query_digest_org_settings WHERE org_id = ${orgId}
  `);
  const row = r.rows[0] as unknown as SettingsRow | undefined;
  if (!row) {
    // No per-org row yet — surface the env-seeded defaults so the admin
    // panel renders sensible values before the first save.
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

export interface BillsSlowQueryDigestSettingsUpdate {
  enabled?: boolean;
  dayOfWeek?: number;
  hourOfDay?: number;
  minuteOfHour?: number;
  timezone?: string;
  extraRecipients?: string[];
}

export async function updateBillsSlowQueryDigestSettings(
  orgId: number,
  patch: BillsSlowQueryDigestSettingsUpdate,
): Promise<BillsSlowQueryDigestSettings> {
  await ensureSettingsTable();
  const current = await getBillsSlowQueryDigestSettings(orgId);
  const next: BillsSlowQueryDigestSettings = {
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
    `INSERT INTO bills_slow_query_digest_org_settings
        (org_id, enabled, day_of_week, hour_of_day, minute_of_hour,
         timezone, extra_recipients, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7::text[], NOW())
      ON CONFLICT (org_id) DO UPDATE
        SET enabled = EXCLUDED.enabled,
            day_of_week = EXCLUDED.day_of_week,
            hour_of_day = EXCLUDED.hour_of_day,
            minute_of_hour = EXCLUDED.minute_of_hour,
            timezone = EXCLUDED.timezone,
            extra_recipients = EXCLUDED.extra_recipients,
            updated_at = NOW()`,
    [
      orgId,
      next.enabled,
      next.dayOfWeek,
      next.hourOfDay,
      next.minuteOfHour,
      next.timezone,
      next.extraRecipients,
    ],
  );
  return await getBillsSlowQueryDigestSettings(orgId);
}

/**
 * Back-compat / test shim returning the env-seeded defaults without
 * touching the DB. New code should call the async
 * `getBillsSlowQueryDigestSettings()`.
 */
export function loadDigestSettings(): BillsSlowQueryDigestSettings {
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
        CREATE TABLE IF NOT EXISTS bills_slow_query_digest_log (
          org_id          INTEGER NOT NULL,
          period_id       TEXT NOT NULL,
          combo_count     INTEGER NOT NULL DEFAULT 0,
          call_count      INTEGER NOT NULL DEFAULT 0,
          total_db_time_ms BIGINT NOT NULL DEFAULT 0,
          max_p95_ms      INTEGER NOT NULL DEFAULT 0,
          recipient_count INTEGER NOT NULL DEFAULT 0,
          status          TEXT NOT NULL DEFAULT 'sent',
          sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (org_id, period_id)
        )
      `);
    })().catch((err) => {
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
 * Orgs that recorded at least one slow `/v1/bills` call in the window.
 * Joined to `auth_organizations` for the email subject name. We only
 * email orgs with actual slow calls — there's no value in a
 * "you had zero slow calls" email.
 */
async function listOrgsWithSlowQueries(windowFrom: Date): Promise<OrgRow[]> {
  const eventsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables
     WHERE table_name='public_api_bills_slow_queries'
  `);
  if (eventsTbl.rows.length === 0) return [];
  const orgsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_organizations'
  `);
  if (orgsTbl.rows.length === 0) return [];

  const r = await pool.query(
    `SELECT DISTINCT o.id, o.name
       FROM auth_organizations o
       JOIN public_api_bills_slow_queries q ON q.org_id = o.id
      WHERE o.is_active = true
        AND q.created_at >= $1
      ORDER BY o.id`,
    [windowFrom.toISOString()],
  );
  return (r.rows as Array<{ id: number; name: string }>).map((row) => ({
    id: Number(row.id),
    name: String(row.name ?? `Org #${row.id}`),
  }));
}

export interface OrgSlowQueryData extends TopSlowBillsResult {}

export async function collectOrgSlowQueryData(
  orgId: number,
): Promise<OrgSlowQueryData> {
  return await getTopSlowBillsCombos(orgId, {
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
 * Pretty-print the categorical filter shape as sorted `key=value`
 * pairs. The shape is guaranteed by `getTopSlowBillsCombos` to contain
 * only categorical flags (dateField vocabulary, cancelled bool, and
 * set/none presence markers) — never literal date bounds, the category
 * value, or the pagination cursor.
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

export interface BillsSlowQueryDigestRender {
  subject: string;
  text: string;
  html: string;
}

export function renderBillsSlowQueryDigest(
  org: { id: number; name: string },
  data: OrgSlowQueryData,
  windowFrom: Date,
  windowTo: Date,
): BillsSlowQueryDigestRender {
  const fromIso = fmtDate(windowFrom);
  const toExclusive = new Date(windowTo.getTime() - 1);
  const toIso = fmtDate(toExclusive);
  const totalCalls = data.totals.calls;
  const link = buildWebhooksPageUrl();

  const subject =
    `[HIMS] ${org.name}: ${totalCalls} slow /v1/bills call` +
    `${totalCalls === 1 ? "" : "s"} this week`;

  const textComboLines =
    data.combos.length === 0
      ? [`  (no top combos — slow calls recorded but grouping returned empty)`]
      : data.combos.map((c, i) => {
          return [
            `  ${i + 1}. ${describeShape(c.filterShape)}`,
            `     ${c.callCount} call${c.callCount === 1 ? "" : "s"}` +
              ` · total ${c.totalMs}ms · p95 ${c.p95Ms}ms · max ${c.maxMs}ms` +
              `${c.seqScanCount > 0 ? ` · ${c.seqScanCount} seq scan${c.seqScanCount === 1 ? "" : "s"}` : ""}`,
            ...(c.worstPlanSummary
              ? [`     Worst plan: ${c.worstPlanSummary}`]
              : []),
            `     Last hit: ${c.lastSeenAt}`,
          ].join("\n");
        });

  const text = [
    `Top slow /v1/bills calls for ${org.name}`,
    `Window: ${fromIso} to ${toIso} (last ${data.windowDays} days)`,
    ``,
    `These are the partner-API filter combos whose /v1/bills queries`,
    `crossed your slow-query threshold this week, ranked by total DB`,
    `time. Only categorical filter flags are shown — no literal date`,
    `bounds, category values, or pagination cursors.`,
    ``,
    `Totals this window:`,
    `  Slow calls:     ${data.totals.calls}`,
    `  Total DB time:  ${data.totals.dbTimeMs}ms`,
    `  Seq-scan calls: ${data.totals.seqScanCalls}`,
    ``,
    `Top combos:`,
    ...textComboLines,
    ``,
    `Open the Slow /v1/bills calls panel for the live view: ${link}`,
  ].join("\n");

  const comboRowsHtml =
    data.combos.length === 0
      ? `<tr><td colspan="3" style="padding:8px;color:#6B7280">(no top combos — slow calls recorded but grouping returned empty)</td></tr>`
      : data.combos
          .map((c, i) => {
            const metaLabel =
              `p95 ${c.p95Ms}ms · max ${c.maxMs}ms` +
              `${c.seqScanCount > 0 ? ` · ${c.seqScanCount} seq` : ""}`;
            return `<tr>
          <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;vertical-align:top">
            <div style="font-weight:600">${i + 1}.</div>
            <code style="font-size:12px;color:#6B7280">${escapeHtml(describeShape(c.filterShape))}</code>
            ${c.worstPlanSummary ? `<div style="font-size:11px;color:#9CA3AF;margin-top:2px">${escapeHtml(c.worstPlanSummary)}</div>` : ""}
          </td>
          <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;vertical-align:top">
            <div style="font-weight:600">${c.totalMs}ms</div>
            <div style="font-size:11px;color:#6B7280">${c.callCount} call${c.callCount === 1 ? "" : "s"} · ${escapeHtml(metaLabel)}</div>
          </td>
          <td style="padding:6px 8px;border-bottom:1px solid #E5E7EB;text-align:right;vertical-align:top;font-size:11px;color:#6B7280">
            ${escapeHtml(c.lastSeenAt)}
          </td>
        </tr>`;
          })
          .join("");

  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px">${escapeHtml(org.name)}: weekly slow /v1/bills digest</h2>
    <p style="color:#6B7280;margin:0 0 16px 0;font-size:13px">
      Window ${escapeHtml(fromIso)} &mdash; ${escapeHtml(toIso)} (last ${data.windowDays} days)
    </p>
    <p style="color:#6B7280;font-size:13px;margin:0 0 16px 0">
      These are the partner-API filter combos whose <code>/v1/bills</code>
      queries crossed your slow-query threshold this week, ranked by total
      DB time. Only categorical filter flags are shown &mdash; no literal
      date bounds, category values, or pagination cursors.
    </p>
    <table style="border-collapse:collapse;margin-bottom:16px">
      <tr><td style="padding:4px 8px;color:#6B7280">Slow calls</td><td style="padding:4px 8px;font-weight:600;text-align:right">${data.totals.calls}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Total DB time</td><td style="padding:4px 8px;font-weight:600;text-align:right">${data.totals.dbTimeMs}ms</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Seq-scan calls</td><td style="padding:4px 8px;font-weight:600;text-align:right">${data.totals.seqScanCalls}</td></tr>
    </table>
    <h3 style="margin:16px 0 8px 0;font-size:14px">Top combos</h3>
    <table style="border-collapse:collapse;width:100%">
      <thead><tr>
        <th style="text-align:left;padding:6px 8px;border-bottom:2px solid #111;font-size:12px">Filter shape</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:2px solid #111;font-size:12px">Total DB time</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:2px solid #111;font-size:12px">Last hit</th>
      </tr></thead>
      <tbody>${comboRowsHtml}</tbody>
    </table>
    <p style="margin-top:16px">
      <a href="${escapeHtml(link)}" style="color:#2563EB">Open the Slow /v1/bills calls panel for the live view &rarr;</a>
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
  | "skipped_disabled"
  | "send_failed";

export interface OrgDigestResult {
  orgId: number;
  orgName: string;
  status: OrgDigestStatus;
  comboCount: number;
  callCount: number;
  totalDbTimeMs: number;
  maxP95Ms: number;
  recipientCount: number;
}

interface RunOrgOpts {
  periodId: string | null;
  windowFrom: Date;
  windowTo: Date;
  force?: boolean;
}

function maxP95(data: OrgSlowQueryData): number {
  return data.combos.reduce((m, c) => Math.max(m, c.p95Ms), 0);
}

async function recordLog(
  orgId: number,
  periodId: string,
  status: OrgDigestStatus,
  data: OrgSlowQueryData,
  recipientCount: number,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO bills_slow_query_digest_log
      (org_id, period_id, combo_count, call_count, total_db_time_ms,
       max_p95_ms, recipient_count, status)
    VALUES
      (${orgId}, ${periodId}, ${data.combos.length}, ${data.totals.calls},
       ${data.totals.dbTimeMs}, ${maxP95(data)}, ${recipientCount}, ${status})
    ON CONFLICT (org_id, period_id) DO NOTHING
  `);
}

async function runForOrg(
  org: OrgRow,
  opts: RunOrgOpts,
): Promise<OrgDigestResult> {
  await ensureLogTable();
  const { periodId, force } = opts;

  if (periodId && !force) {
    const already = await db.execute(sql`
      SELECT 1 FROM bills_slow_query_digest_log
       WHERE org_id = ${org.id} AND period_id = ${periodId}
    `);
    if (already.rows.length > 0) {
      return {
        orgId: org.id,
        orgName: org.name,
        status: "skipped_already_sent",
        comboCount: 0,
        callCount: 0,
        totalDbTimeMs: 0,
        maxP95Ms: 0,
        recipientCount: 0,
      };
    }
  }

  const data = await collectOrgSlowQueryData(org.id);

  if (data.totals.calls === 0) {
    if (periodId) {
      await recordLog(org.id, periodId, "skipped_no_events", data, 0);
    }
    return {
      orgId: org.id,
      orgName: org.name,
      status: "skipped_no_events",
      comboCount: 0,
      callCount: 0,
      totalDbTimeMs: 0,
      maxP95Ms: 0,
      recipientCount: 0,
    };
  }

  const roleRecipients = await getOrgAdminEmails(org.id);
  // Drop any address opted out via the centralized cross-digest
  // exclusion list (`admin_alert_digest_settings.excluded_recipients`).
  const excluded = await getDigestExcludedRecipients();
  const filteredRoleRecipients = applyDigestOptOuts(roleRecipients, excluded);
  // Union the operator-configured extras from THIS org's own settings
  // row. Extras are NOT subject to the cross-digest opt-out list — they
  // are explicit admin opt-ins, scoped per-tenant.
  const settings = await getBillsSlowQueryDigestSettings(org.id).catch(
    () => null,
  );
  const extras = settings?.extraRecipients ?? [];
  const dedup = new Set<string>(
    filteredRoleRecipients.map((e) => e.trim().toLowerCase()),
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
      callCount: data.totals.calls,
      totalDbTimeMs: data.totals.dbTimeMs,
      maxP95Ms: maxP95(data),
      recipientCount: 0,
    };
  }

  if (!isEmailConfigured()) {
    // Intentionally do NOT write a log row for a transient SMTP outage
    // so the next tick retries once email is back. Same posture as the
    // other digest services.
    return {
      orgId: org.id,
      orgName: org.name,
      status: "skipped_email_disabled",
      comboCount: data.combos.length,
      callCount: data.totals.calls,
      totalDbTimeMs: data.totals.dbTimeMs,
      maxP95Ms: maxP95(data),
      recipientCount: recipients.length,
    };
  }

  const { subject, text, html } = renderBillsSlowQueryDigest(
    org,
    data,
    opts.windowFrom,
    opts.windowTo,
  );

  // Send one email per recipient so an admin's address never appears in
  // another admin's `To` header.
  let sent = 0;
  for (const r of recipients) {
    const ok = await sendMail({ to: r, subject, text, html });
    if (ok) sent++;
  }
  if (sent === 0) {
    // Persist the failure under a synthesised period_id so the failed
    // row doesn't collide with the scheduler's per-period dedup check —
    // the next tick still treats this org as pending and retries, while
    // the failed attempt stays visible for the Resend action.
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
      callCount: data.totals.calls,
      totalDbTimeMs: data.totals.dbTimeMs,
      maxP95Ms: maxP95(data),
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
    callCount: data.totals.calls,
    totalDbTimeMs: data.totals.dbTimeMs,
    maxP95Ms: maxP95(data),
    recipientCount: sent,
  };
}

/**
 * Single-org redelivery wrapper for the admin "Resend" action. Only
 * `send_failed` and `skipped_no_recipients` rows are recoverable so a
 * caller can't use this to force-send a digest for an arbitrary org.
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

export async function runBillsSlowQueryDigestForOrg(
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
    SELECT status FROM bills_slow_query_digest_log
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

  // `runForOrg` doesn't persist "send_failed" (under the manual id) or
  // "skipped_email_disabled" — write a fallback row so the history table
  // always reflects the attempted manual resend.
  if (
    result.status === "send_failed" ||
    result.status === "skipped_email_disabled"
  ) {
    await db.execute(sql`
      INSERT INTO bills_slow_query_digest_log
        (org_id, period_id, combo_count, call_count, total_db_time_ms,
         max_p95_ms, recipient_count, status)
      VALUES
        (${org.id}, ${manualPeriodId}, ${result.comboCount},
         ${result.callCount}, ${result.totalDbTimeMs}, ${result.maxP95Ms},
         ${result.recipientCount}, ${result.status})
      ON CONFLICT (org_id, period_id) DO NOTHING
    `);
  }

  return result;
}

/**
 * Send-now for a SINGLE org (used by the org-admin "Send now" button).
 * Always scoped to the caller's own org id — never touches other tenants.
 * Honors the org's `enabled` opt-out unless `force` is set. Uses the
 * current weekly period id so a real scheduled send for the same period
 * is then deduped (no double email), while `force` re-sends regardless.
 */
export async function runBillsSlowQueryDigestForOrgNow(
  orgId: number,
  opts?: { now?: Date; force?: boolean },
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
  const row = orgRow.rows[0] as { id: number; name: string };
  const org: OrgRow = {
    id: Number(row.id),
    name: String(row.name ?? `Org #${row.id}`),
  };

  const settings = await getBillsSlowQueryDigestSettings(org.id);
  if (!settings.enabled && !opts?.force) {
    return {
      orgId: org.id,
      orgName: org.name,
      status: "skipped_disabled",
      comboCount: 0,
      callCount: 0,
      totalDbTimeMs: 0,
      maxP95Ms: 0,
      recipientCount: 0,
    };
  }

  const now = opts?.now ?? new Date();
  const windowTo = now;
  const windowFrom = new Date(
    windowTo.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );
  const { periodId } = computeDigestDueState(settings, now);
  const effectivePeriodId = opts?.force ? null : periodId;

  return await runForOrg(org, {
    periodId: effectivePeriodId,
    windowFrom,
    windowTo,
    force: !!opts?.force,
  });
}

/**
 * Run the digest for every org with slow calls in the previous 7 days.
 * Manual invocation does NOT consult `due` — operators can run it on
 * demand and it uses the current period's id for the per-org idempotency
 * log. `force: true` bypasses that idempotency so an org can be re-sent.
 */
export async function runBillsSlowQueryDigest(opts?: {
  now?: Date;
  force?: boolean;
}): Promise<OrgDigestResult[]> {
  const now = opts?.now ?? new Date();
  const windowTo = now;
  const windowFrom = new Date(
    windowTo.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );
  const orgs = await listOrgsWithSlowQueries(windowFrom);
  const results: OrgDigestResult[] = [];
  for (const o of orgs) {
    try {
      // Each org's own settings govern whether the digest is enabled and
      // which weekly period id to dedup on — one tenant opting out (or
      // running on a different day) never affects another.
      const settings = await getBillsSlowQueryDigestSettings(o.id);
      if (!settings.enabled) {
        results.push({
          orgId: o.id,
          orgName: o.name,
          status: "skipped_disabled",
          comboCount: 0,
          callCount: 0,
          totalDbTimeMs: 0,
          maxP95Ms: 0,
          recipientCount: 0,
        });
        continue;
      }
      const { periodId } = computeDigestDueState(settings, now);
      const r = await runForOrg(o, {
        periodId: opts?.force ? null : periodId,
        windowFrom,
        windowTo,
        force: !!opts?.force,
      });
      results.push(r);
    } catch (e) {
      console.error(
        `[Bills Slow Query Digest] Org ${o.id} (${o.name}) failed:`,
        e,
      );
      results.push({
        orgId: o.id,
        orgName: o.name,
        status: "send_failed",
        comboCount: 0,
        callCount: 0,
        totalDbTimeMs: 0,
        maxP95Ms: 0,
        recipientCount: 0,
      });
    }
  }
  return results;
}

export interface BillsSlowQueryDigestLogEntry {
  orgId: number;
  // `null` when the org row is missing or deactivated.
  orgName: string | null;
  periodId: string;
  comboCount: number;
  callCount: number;
  totalDbTimeMs: number;
  maxP95Ms: number;
  recipientCount: number;
  status: string;
  sentAt: string;
}

export async function listBillsSlowQueryDigestLog(
  opts: { limit?: number; orgId?: number | null } = {},
): Promise<BillsSlowQueryDigestLogEntry[]> {
  await ensureLogTable();
  const safe = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 200);
  // When `orgId` is provided, the history is scoped to that single tenant
  // — org admins must never see other orgs' rows. A null/undefined orgId
  // is the super-admin all-org view.
  const orgId =
    opts.orgId == null ? null : Math.floor(Number(opts.orgId)) || null;
  const orgsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_organizations'
  `);
  const hasOrgs = orgsTbl.rows.length > 0;
  const r = hasOrgs
    ? await db.execute(sql`
        SELECT l.org_id,
               o.name      AS org_name,
               o.is_active AS org_active,
               l.period_id,
               l.combo_count,
               l.call_count,
               l.total_db_time_ms,
               l.max_p95_ms,
               l.recipient_count,
               l.status,
               l.sent_at
          FROM bills_slow_query_digest_log l
          LEFT JOIN auth_organizations o ON o.id = l.org_id
         WHERE ${orgId === null ? sql`TRUE` : sql`l.org_id = ${orgId}`}
         ORDER BY l.sent_at DESC
         LIMIT ${safe}
      `)
    : await db.execute(sql`
        SELECT org_id, period_id, combo_count, call_count, total_db_time_ms,
               max_p95_ms, recipient_count, status, sent_at,
               NULL::text    AS org_name,
               NULL::boolean AS org_active
          FROM bills_slow_query_digest_log
         WHERE ${orgId === null ? sql`TRUE` : sql`org_id = ${orgId}`}
         ORDER BY sent_at DESC
         LIMIT ${safe}
      `);
  return r.rows.map((row) => {
    const x = row as {
      org_id: number;
      org_name: string | null;
      org_active: boolean | null;
      period_id: string;
      combo_count: number;
      call_count: number;
      total_db_time_ms: string | number;
      max_p95_ms: number;
      recipient_count: number;
      status: string;
      sent_at: string | Date;
    };
    const orgName =
      x.org_name == null || x.org_active === false ? null : String(x.org_name);
    return {
      orgId: Number(x.org_id),
      orgName,
      periodId: String(x.period_id),
      comboCount: Number(x.combo_count) || 0,
      callCount: Number(x.call_count) || 0,
      totalDbTimeMs: Number(x.total_db_time_ms) || 0,
      maxP95Ms: Number(x.max_p95_ms) || 0,
      recipientCount: Number(x.recipient_count) || 0,
      status: String(x.status),
      sentAt:
        x.sent_at instanceof Date ? x.sent_at.toISOString() : String(x.sent_at),
    };
  });
}

let schedulerStarted = false;
const TICK_INTERVAL_MS = 60 * 1000;

export async function tickBillsSlowQueryDigest(
  now: Date = new Date(),
): Promise<OrgDigestResult[] | null> {
  // Operator global kill-switch: when `BILLS_SLOW_QUERY_DIGEST_ENABLED`
  // is "false" in the environment, the whole scheduler is off regardless
  // of any per-org opt-ins.
  if (!loadDigestSettings().enabled) return null;

  const windowTo = now;
  const windowFrom = new Date(
    windowTo.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );
  const orgs = await listOrgsWithSlowQueries(windowFrom);
  if (orgs.length === 0) return [];

  await ensureLogTable();

  // Each org runs on its OWN schedule, timezone, and enabled flag. We
  // resolve dueness per-org so one tenant's Monday-08:00 cadence never
  // forces another tenant's send, and an opted-out org is simply skipped.
  const results: OrgDigestResult[] = [];
  for (const o of orgs) {
    try {
      const settings = await getBillsSlowQueryDigestSettings(o.id);
      if (!settings.enabled) continue;
      const { due, periodId } = computeDigestDueState(settings, now);
      if (!due || !periodId) continue;

      // Per-org idempotency: skip if this org already has a row for the
      // period (sent or intentional skip).
      const already = await db.execute(sql`
        SELECT 1 FROM bills_slow_query_digest_log
         WHERE org_id = ${o.id} AND period_id = ${periodId}
         LIMIT 1
      `);
      if (already.rows.length > 0) continue;

      const r = await runForOrg(o, { periodId, windowFrom, windowTo });
      results.push(r);

      // Stamp this org's own settings row when we actually delivered, so
      // its admin panel's "last sent" reflects the latest weekly send.
      // UPSERT (not a bare UPDATE): an org that never opened the settings
      // panel has no row yet, so a WHERE-only update would silently no-op
      // and lose the metadata. On first insert we carry the org's
      // currently-resolved (env-seeded) schedule so the auto-created row
      // matches what the admin panel was already showing.
      if (r.status === "sent") {
        try {
          await pool.query(
            `INSERT INTO bills_slow_query_digest_org_settings
                (org_id, enabled, day_of_week, hour_of_day, minute_of_hour,
                 timezone, extra_recipients, last_sent_at, last_period_id,
                 updated_at)
              VALUES ($1, $2, $3, $4, $5, $6, $7::text[], NOW(), $8, NOW())
              ON CONFLICT (org_id) DO UPDATE
                SET last_sent_at = NOW(),
                    last_period_id = EXCLUDED.last_period_id`,
            [
              o.id,
              settings.enabled,
              settings.dayOfWeek,
              settings.hourOfDay,
              settings.minuteOfHour,
              settings.timezone,
              settings.extraRecipients,
              periodId,
            ],
          );
        } catch (e) {
          console.warn(
            `[Bills Slow Query Digest] Failed to persist last_sent_at for org ${o.id}:`,
            e,
          );
        }
      }
    } catch (e) {
      console.error(
        `[Bills Slow Query Digest] Org ${o.id} (${o.name}) failed:`,
        e,
      );
    }
  }

  return results;
}

export function startBillsSlowQueryDigestScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const tick = async () => {
    try {
      const r = await tickBillsSlowQueryDigest();
      if (!r || r.length === 0) return;
      const sent = r.filter((x) => x.status === "sent").length;
      if (sent > 0) {
        const total = r.reduce((a, x) => a + x.comboCount, 0);
        console.log(
          `[Bills Slow Query Digest] Sent ${sent} org digest(s); ${total} top combo(s) reported.`,
        );
      }
      const failed = r.filter((x) => x.status === "send_failed");
      if (failed.length > 0) {
        console.warn(
          `[Bills Slow Query Digest] ${failed.length} org(s) failed to send.`,
        );
      }
    } catch (e) {
      console.error("[Bills Slow Query Digest] Tick failed:", e);
    }
  };

  // First probe shortly after boot so a long-running app catches up if
  // it crossed the trigger time while down.
  setTimeout(() => void tick(), 60 * 1000).unref?.();
  const t = setInterval(() => void tick(), TICK_INTERVAL_MS);
  if (typeof t.unref === "function") t.unref();
}
