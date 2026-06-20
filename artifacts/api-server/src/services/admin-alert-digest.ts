import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  listActiveAdminAlerts,
  type AdminAlertRow,
} from "./admin-alerts";
import { isEmailConfigured, sendMail } from "./email";
import {
  computeDigestDueState as _computeDigestDueState,
  computeNextTriggerAt,
  isValidTimezone,
  type DigestFrequency as _DigestFrequency,
} from "./admin-alert-digest-schedule";
import { buildAdminTabUrl } from "./webhook-purger-digest";

export type DigestFrequency = _DigestFrequency;
export const computeDigestDueState = _computeDigestDueState;

/**
 * Admin alert email digest.
 *
 * Cadence, timezone, target hour and on/off are now stored in the
 * `admin_alert_digest_settings` table (single row, id=1) so admins can change
 * them at runtime without an env var or restart. The env var
 * `ADMIN_ALERT_DIGEST_HOUR_UTC` is still honoured as the seed value when the
 * settings row is first created so existing deployments don't lose their
 * configured hour.
 *
 * Recipients: org/super admin emails resolved from `auth_users` (legacy
 * `auth_users.role` and RBAC `user_roles -> roles.role_key`).
 *
 * Idempotency: a `last_period_id` column on the settings row marks the most
 * recent period (e.g. `2026-04-19`, `2026-04-19T13`, `2026-W16`) for which a
 * digest was sent so a restart inside the same period doesn't double-send.
 * The legacy `admin_alert_digest_log` table is still written to as an audit
 * trail.
 */

const ADMIN_ROLE_KEYS = [
  "super_admin",
  "hospital_admin",
  "org_admin",
  "admin",
] as const;

export interface DigestSettings {
  enabled: boolean;
  frequency: DigestFrequency;
  hourOfDay: number; // 0-23
  minuteOfHour: number; // 0-59
  dayOfWeek: number; // 0=Sunday..6=Saturday (used when frequency=weekly)
  timezone: string; // IANA timezone, e.g. "UTC", "Asia/Kolkata"
  lastSentAt: string | null;
  lastPeriodId: string | null;
  updatedAt: string | null;
  /**
   * Operator-configured email addresses that should always receive the
   * admin alert digest *and* the weekly finance override digest in
   * addition to the role-derived recipients (org/super admins, finance
   * leads). These are global / cross-org because the settings row is a
   * singleton — intended for ops mailing lists like `ops@company.com`.
   */
  extraRecipients: string[];
  /**
   * Centralized digest opt-out list. Email addresses placed here are
   * dropped from EVERY digest's recipient list before send (admin alert,
   * finance override, webhook purger, weekly filter dead-end). Used to
   * unsubscribe a specific address that flows in via role-based
   * resolution without disabling the digest globally.
   */
  excludedRecipients: string[];
  /**
   * Amount threshold (in invoice currency units) above which a finance
   * three-way-match override on an AP invoice triggers an immediate
   * email to finance / admin recipients instead of waiting for the
   * weekly override digest. `0` (the default) disables the immediate
   * email — every override still flows through the digest as before.
   * Stored alongside the digest settings so admins manage it from the
   * same panel.
   */
  immediateEmailThreshold: number;
}

let logTableReady: Promise<void> | null = null;
let settingsTableReady: Promise<void> | null = null;
let auditTableReady: Promise<void> | null = null;

export interface AdminAlertDigestLogEntry {
  digestDate: string;
  fingerprint: string;
  recipients: number;
  alertCount: number;
  sentAt: string;
}

export async function listAdminAlertDigestLog(
  limit = 20,
): Promise<AdminAlertDigestLogEntry[]> {
  await ensureLogTable();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 100);
  const r = await db.execute(sql`
    SELECT digest_date, fingerprint, recipients, alert_count, sent_at
      FROM admin_alert_digest_log
     ORDER BY sent_at DESC
     LIMIT ${safeLimit}
  `);
  return r.rows.map(row => {
    const r = row as {
      digest_date: string | Date;
      fingerprint: string;
      recipients: number;
      alert_count: number;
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
      fingerprint: r.fingerprint,
      recipients: Number(r.recipients) || 0,
      alertCount: Number(r.alert_count) || 0,
      sentAt,
    };
  });
}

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

function defaultHourFromEnv(): number {
  const n = Number(process.env["ADMIN_ALERT_DIGEST_HOUR_UTC"]);
  return Number.isFinite(n) && n >= 0 && n <= 23 ? Math.floor(n) : 13;
}

function ensureSettingsTable(): Promise<void> {
  if (!settingsTableReady) {
    settingsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS admin_alert_digest_settings (
          id              INTEGER PRIMARY KEY DEFAULT 1,
          enabled         BOOLEAN NOT NULL DEFAULT TRUE,
          frequency       TEXT NOT NULL DEFAULT 'daily',
          hour_of_day     INTEGER NOT NULL DEFAULT 13,
          minute_of_hour  INTEGER NOT NULL DEFAULT 0,
          day_of_week     INTEGER NOT NULL DEFAULT 1,
          timezone        TEXT NOT NULL DEFAULT 'UTC',
          last_sent_at    TIMESTAMPTZ,
          last_period_id  TEXT,
          updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT admin_alert_digest_settings_singleton CHECK (id = 1)
        )
      `);
      // Idempotently add `extra_recipients` for older deployments that
      // were created before this column existed. Stored as TEXT[] so we
      // can pass an array directly to the email service.
      await db.execute(sql`
        ALTER TABLE admin_alert_digest_settings
          ADD COLUMN IF NOT EXISTS extra_recipients TEXT[] NOT NULL DEFAULT '{}'
      `);
      // Centralized digest opt-out list. Email addresses placed here are
      // dropped from EVERY digest's recipient list before send (admin
      // alert digest, finance override digest, webhook purger digest,
      // weekly filter dead-end digest). This is the cross-digest
      // notification-preference surface admins use to unsubscribe a
      // specific recipient (e.g. an admin who left the team but whose
      // address still flows in via legacy `auth_users.role`, or an
      // address that's a shared inbox the org wants to silence) without
      // having to disable a digest globally.
      await db.execute(sql`
        ALTER TABLE admin_alert_digest_settings
          ADD COLUMN IF NOT EXISTS excluded_recipients TEXT[] NOT NULL DEFAULT '{}'
      `);
      // Amount threshold (per-invoice total) above which a three-way
      // match override fires an immediate email instead of waiting for
      // the weekly override digest. `0` disables the immediate path.
      // Stored as NUMERIC so we can hold INR/USD style currency values
      // without losing precision; PG returns it as a string which we
      // coerce to Number on read.
      await db.execute(sql`
        ALTER TABLE admin_alert_digest_settings
          ADD COLUMN IF NOT EXISTS immediate_email_threshold NUMERIC(18,2) NOT NULL DEFAULT 0
      `);
      const seedHour = defaultHourFromEnv();
      await db.execute(sql`
        INSERT INTO admin_alert_digest_settings
          (id, enabled, frequency, hour_of_day, minute_of_hour, day_of_week, timezone)
        VALUES (1, TRUE, 'daily', ${seedHour}, 0, 1, 'UTC')
        ON CONFLICT (id) DO NOTHING
      `);
      // Per-org override of the high-value immediate-email threshold. The
      // rest of the digest settings (cadence, recipients, opt-out list)
      // remain global on the singleton row above because they describe
      // ops/admin mailing behaviour that isn't tenant-specific, but the
      // threshold is — a 1-lakh override is routine for a tertiary
      // hospital yet exceptional for a small clinic, so each org picks
      // its own. A row here OVERRIDES the singleton's
      // `immediate_email_threshold` for that org; orgs without a row fall
      // back to the singleton value (which therefore acts as the global
      // default for every tenant).
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS admin_alert_digest_org_thresholds (
          org_id                    INTEGER PRIMARY KEY,
          immediate_email_threshold NUMERIC(18,2) NOT NULL DEFAULT 0,
          updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // One-time migration: seed org 1 (the historical default tenant)
      // from the singleton's current threshold so existing deployments
      // keep their configured high-value behaviour after the switch to
      // per-org thresholds. ON CONFLICT DO NOTHING keeps this idempotent.
      await db.execute(sql`
        INSERT INTO admin_alert_digest_org_thresholds (org_id, immediate_email_threshold)
        SELECT 1, immediate_email_threshold
          FROM admin_alert_digest_settings WHERE id = 1
        ON CONFLICT (org_id) DO NOTHING
      `);
    })().catch(err => {
      settingsTableReady = null;
      throw err;
    });
  }
  return settingsTableReady;
}

/**
 * The org used when a caller doesn't supply one (legacy tokens, internal
 * callers, single-tenant installs). Mirrors `ADMIN_ORG_ID_FALLBACK` in the
 * admin routes so reads/writes land on the historical default tenant.
 */
const DEFAULT_ORG_ID = 1;

function normalizeOrgId(orgId: number | null | undefined): number {
  return typeof orgId === "number" && Number.isFinite(orgId) && orgId > 0
    ? Math.floor(orgId)
    : DEFAULT_ORG_ID;
}

/**
 * Read an org's per-org high-value threshold override, or `null` when the
 * org has no row yet (caller should fall back to the global/singleton
 * default). `orgId` is normalised to the default tenant when absent.
 */
async function readOrgThreshold(
  orgId: number | null | undefined,
): Promise<number | null> {
  await ensureSettingsTable();
  const r = await db.execute(sql`
    SELECT immediate_email_threshold
      FROM admin_alert_digest_org_thresholds
     WHERE org_id = ${normalizeOrgId(orgId)}
  `);
  const row = r.rows[0] as
    | { immediate_email_threshold: string | number | null }
    | undefined;
  return row ? normalizeThreshold(row.immediate_email_threshold) : null;
}

/**
 * Per-edit audit trail for the singleton digest settings row. One row is
 * written on every successful `updateDigestSettings` call where at least
 * one field actually changed. `changes` holds a JSON diff keyed by the
 * camelCase field name with `{ from, to }` values so the History panel
 * can render without reconstructing prior state. The editing user's id,
 * email and display name are denormalised onto the row so the trail
 * survives even if the user is later renamed or deactivated.
 */
function ensureAuditTable(): Promise<void> {
  if (!auditTableReady) {
    auditTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS admin_alert_digest_settings_audit (
          id              BIGSERIAL PRIMARY KEY,
          actor_user_id   INTEGER,
          actor_email     TEXT,
          actor_name      TEXT,
          changes         JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // Org context for the edit. Nullable for rows written before per-org
      // thresholds existed. Now that the threshold is per-org, this records
      // which tenant a given change applied to.
      await db.execute(sql`
        ALTER TABLE admin_alert_digest_settings_audit
          ADD COLUMN IF NOT EXISTS org_id INTEGER
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS admin_alert_digest_settings_audit_created_idx
          ON admin_alert_digest_settings_audit (created_at DESC, id DESC)
      `);
    })().catch(err => {
      auditTableReady = null;
      throw err;
    });
  }
  return auditTableReady;
}

interface SettingsRow {
  enabled: boolean;
  frequency: string;
  hour_of_day: number;
  minute_of_hour: number;
  day_of_week: number;
  timezone: string;
  last_sent_at: string | Date | null;
  last_period_id: string | null;
  updated_at: string | Date | null;
  extra_recipients: string[] | null;
  excluded_recipients: string[] | null;
  immediate_email_threshold: string | number | null;
}

function normalizeThreshold(input: unknown): number {
  const n = typeof input === "number" ? input : Number(input ?? 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  // Round to two decimal places to keep parity with the NUMERIC(18,2)
  // column. Negative or NaN inputs are clamped to 0 (= disabled).
  return Math.round(n * 100) / 100;
}

/**
 * Maximum number of operator-configured extra recipients that are kept.
 * Anything beyond this in a single save is dropped and reported with the
 * `cap` reason rather than failing the whole request.
 */
export const MAX_EXTRA_RECIPIENTS = 50;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type RecipientDropReason = "empty" | "malformed" | "duplicate" | "cap";

export interface DroppedRecipient {
  /** The entry as the admin typed it (trimmed), so the UI can echo it back. */
  value: string;
  reason: RecipientDropReason;
}

export interface RecipientValidationReport {
  /** Normalised (lowercased, trimmed, de-duplicated, sorted) kept addresses. */
  accepted: string[];
  /** Entries that were dropped, with a short reason for each. */
  dropped: DroppedRecipient[];
}

/**
 * Validate a list of operator-supplied recipient entries, returning a
 * per-entry outcome so callers can tell admins exactly which addresses
 * were kept and which were dropped (and why) instead of silently
 * discarding malformed input or failing the whole save.
 *
 * Drop reasons:
 *  - `empty`     — blank after trimming
 *  - `malformed` — doesn't look like an email (or is absurdly long)
 *  - `duplicate` — a case-insensitive repeat of an already-accepted entry
 *  - `cap`       — beyond the {@link MAX_EXTRA_RECIPIENTS} ceiling
 *
 * Accepted entries are lowercased, de-duplicated and sorted to match the
 * stored representation.
 */
export function validateRecipients(input: unknown): RecipientValidationReport {
  const accepted: string[] = [];
  const dropped: DroppedRecipient[] = [];
  if (!Array.isArray(input)) return { accepted, dropped };
  const seen = new Set<string>();
  for (const v of input) {
    const raw = typeof v === "string" ? v : v == null ? "" : String(v);
    const trimmed = raw.trim();
    if (!trimmed) {
      dropped.push({ value: raw, reason: "empty" });
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (lower.length > 254 || !EMAIL_RE.test(lower)) {
      dropped.push({ value: trimmed, reason: "malformed" });
      continue;
    }
    if (seen.has(lower)) {
      dropped.push({ value: trimmed, reason: "duplicate" });
      continue;
    }
    if (accepted.length >= MAX_EXTRA_RECIPIENTS) {
      dropped.push({ value: trimmed, reason: "cap" });
      continue;
    }
    seen.add(lower);
    accepted.push(lower);
  }
  accepted.sort();
  return { accepted, dropped };
}

function normalizeRecipients(input: unknown): string[] {
  // Single source of truth for "what counts as a valid recipient" — the
  // PATCH endpoint surfaces the dropped entries via `validateRecipients`;
  // here we only need the kept set (e.g. when reading a stored array).
  return validateRecipients(input).accepted;
}

function rowToSettings(row: SettingsRow): DigestSettings {
  const freq = (["off", "hourly", "daily", "weekly"] as const).includes(
    row.frequency as DigestFrequency,
  )
    ? (row.frequency as DigestFrequency)
    : "daily";
  return {
    enabled: !!row.enabled,
    frequency: freq,
    hourOfDay: Math.max(0, Math.min(23, Number(row.hour_of_day) || 0)),
    minuteOfHour: Math.max(0, Math.min(59, Number(row.minute_of_hour) || 0)),
    dayOfWeek: Math.max(0, Math.min(6, Number(row.day_of_week) || 0)),
    timezone: row.timezone || "UTC",
    lastSentAt: row.last_sent_at
      ? new Date(row.last_sent_at as string).toISOString()
      : null,
    lastPeriodId: row.last_period_id,
    updatedAt: row.updated_at
      ? new Date(row.updated_at as string).toISOString()
      : null,
    extraRecipients: normalizeRecipients(row.extra_recipients),
    excludedRecipients: normalizeRecipients(row.excluded_recipients),
    immediateEmailThreshold: normalizeThreshold(row.immediate_email_threshold),
  };
}

/**
 * Load the digest settings. Cadence, recipients and the opt-out list are
 * global (read off the singleton row). The `immediateEmailThreshold` is
 * resolved per-org: when `orgId` is supplied and that org has its own
 * threshold override it wins, otherwise the singleton value is returned as
 * the global default. Omitting `orgId` (legacy callers) yields the global
 * default threshold, preserving the historical single-tenant behaviour.
 */
export async function getDigestSettings(
  orgId?: number | null,
): Promise<DigestSettings> {
  await ensureSettingsTable();
  const r = await db.execute(sql`
    SELECT enabled, frequency, hour_of_day, minute_of_hour, day_of_week,
           timezone, last_sent_at, last_period_id, updated_at,
           extra_recipients, excluded_recipients, immediate_email_threshold
      FROM admin_alert_digest_settings WHERE id = 1
  `);
  const row = r.rows[0] as unknown as SettingsRow | undefined;
  const base: DigestSettings = row
    ? rowToSettings(row)
    : {
        enabled: true,
        frequency: "daily",
        hourOfDay: defaultHourFromEnv(),
        minuteOfHour: 0,
        dayOfWeek: 1,
        timezone: "UTC",
        lastSentAt: null,
        lastPeriodId: null,
        updatedAt: null,
        extraRecipients: [],
        excludedRecipients: [],
        immediateEmailThreshold: 0,
      };
  if (orgId != null) {
    const perOrg = await readOrgThreshold(orgId);
    if (perOrg != null) base.immediateEmailThreshold = perOrg;
  }
  return base;
}

/**
 * Returns the operator-configured extra recipient list. Exported so that
 * other digests (e.g. the weekly finance override digest) can union the
 * same configurable recipients into their own send lists, satisfying the
 * "reuse the existing alert-digest recipients setting" requirement.
 */
export async function getDigestExtraRecipients(): Promise<string[]> {
  const s = await getDigestSettings();
  return s.extraRecipients;
}

/**
 * Returns the centralized digest opt-out list. Exported so that every
 * digest service (admin alert, finance override, webhook purger, weekly
 * filter dead-end) can drop these addresses from its recipient list
 * before sending. Empty by default; admins manage this list through the
 * admin alert digest settings panel.
 */
export async function getDigestExcludedRecipients(): Promise<string[]> {
  const s = await getDigestSettings();
  return s.excludedRecipients;
}

/**
 * Returns the configured immediate-email threshold for AP three-way
 * match overrides. `0` means the immediate path is disabled and every
 * override flows through the weekly digest as before. Exposed as a
 * narrow helper so the override approval handler can stay decoupled
 * from the rest of the digest settings shape.
 */
export async function getImmediateOverrideEmailThreshold(
  orgId?: number | null,
): Promise<number> {
  const s = await getDigestSettings(orgId);
  return s.immediateEmailThreshold;
}

export interface DigestSettingsUpdate {
  enabled?: boolean;
  frequency?: DigestFrequency;
  hourOfDay?: number;
  minuteOfHour?: number;
  dayOfWeek?: number;
  timezone?: string;
  extraRecipients?: string[];
  excludedRecipients?: string[];
  immediateEmailThreshold?: number;
}

/**
 * Identifies the admin performing the settings change so it can be
 * recorded on the audit trail. All fields are optional — when no actor
 * is supplied (e.g. an internal/test caller) the audit row is still
 * written with null actor columns so the diff isn't lost.
 */
export interface DigestSettingsActor {
  userId?: number | null;
  username?: string | null;
}

type DigestFieldChange = { from: unknown; to: unknown };
export type DigestSettingsDiff = Record<string, DigestFieldChange>;

/**
 * Audited fields and how to read them off a `DigestSettings`. Order is
 * the display order used by the History panel. Recipient lists are
 * compared as sorted, de-duplicated arrays (they're already normalised
 * on both sides) so re-ordering the same addresses isn't logged as a
 * change.
 */
const AUDITED_FIELDS = [
  "enabled",
  "frequency",
  "hourOfDay",
  "minuteOfHour",
  "dayOfWeek",
  "timezone",
  "extraRecipients",
  "excludedRecipients",
  "immediateEmailThreshold",
] as const;

function digestSettingsDiff(
  before: DigestSettings,
  after: DigestSettings,
): DigestSettingsDiff {
  const diff: DigestSettingsDiff = {};
  for (const field of AUDITED_FIELDS) {
    const a = before[field];
    const b = after[field];
    const changed = Array.isArray(a) || Array.isArray(b)
      ? JSON.stringify(a) !== JSON.stringify(b)
      : a !== b;
    if (changed) diff[field] = { from: a, to: b };
  }
  return diff;
}

export async function updateDigestSettings(
  patch: DigestSettingsUpdate,
  actor?: DigestSettingsActor,
  orgId?: number | null,
): Promise<DigestSettings> {
  await ensureSettingsTable();
  // Resolve the org whose threshold this save targets. Global fields
  // (cadence/recipients/opt-out) always land on the singleton; only the
  // threshold is per-org. `current` is read with the same org so the diff
  // compares against that org's effective threshold, not the global one.
  const targetOrgId = normalizeOrgId(orgId);
  const current = await getDigestSettings(targetOrgId);

  const next: DigestSettings = {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.frequency !== undefined ? { frequency: patch.frequency } : {}),
    ...(patch.hourOfDay !== undefined ? { hourOfDay: patch.hourOfDay } : {}),
    ...(patch.minuteOfHour !== undefined
      ? { minuteOfHour: patch.minuteOfHour }
      : {}),
    ...(patch.dayOfWeek !== undefined ? { dayOfWeek: patch.dayOfWeek } : {}),
    ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
    ...(patch.extraRecipients !== undefined
      ? { extraRecipients: normalizeRecipients(patch.extraRecipients) }
      : {}),
    ...(patch.excludedRecipients !== undefined
      ? { excludedRecipients: normalizeRecipients(patch.excludedRecipients) }
      : {}),
    ...(patch.immediateEmailThreshold !== undefined
      ? {
          immediateEmailThreshold: normalizeThreshold(
            patch.immediateEmailThreshold,
          ),
        }
      : {}),
  };

  if (!["off", "hourly", "daily", "weekly"].includes(next.frequency)) {
    throw new Error("Invalid frequency");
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
  if (
    !Number.isInteger(next.dayOfWeek) ||
    next.dayOfWeek < 0 ||
    next.dayOfWeek > 6
  ) {
    throw new Error("dayOfWeek must be an integer between 0 and 6");
  }
  if (!isValidTimezone(next.timezone)) {
    throw new Error(`Unknown timezone: ${next.timezone}`);
  }

  if (
    !Number.isFinite(next.immediateEmailThreshold) ||
    next.immediateEmailThreshold < 0
  ) {
    throw new Error("immediateEmailThreshold must be a non-negative number");
  }

  // Compute the diff and resolve the actor up front (these are reads), so
  // the settings UPDATE and the audit INSERT can run inside a single
  // transaction below. Writing the audit row is part of the update
  // contract: if it fails the whole change is rolled back so we never
  // persist a settings change that has no accountability trail.
  const diff = digestSettingsDiff(current, next);
  const hasChange = Object.keys(diff).length > 0;
  if (hasChange) await ensureAuditTable();
  const resolved = hasChange ? await resolveActor(actor) : null;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Global fields live on the singleton. The threshold is intentionally
    // NOT written here anymore — it's per-org (see the upsert below). The
    // singleton's `immediate_email_threshold` column is left untouched so
    // it keeps serving as the global default for orgs without an override.
    await client.query(
      `UPDATE admin_alert_digest_settings
         SET enabled = $1,
             frequency = $2,
             hour_of_day = $3,
             minute_of_hour = $4,
             day_of_week = $5,
             timezone = $6,
             extra_recipients = $7::text[],
             excluded_recipients = $8::text[],
             updated_at = NOW()
       WHERE id = 1`,
      [
        next.enabled,
        next.frequency,
        next.hourOfDay,
        next.minuteOfHour,
        next.dayOfWeek,
        next.timezone,
        next.extraRecipients,
        next.excludedRecipients,
      ],
    );
    // Persist the per-org threshold override only when the caller actually
    // sent one, so a settings-only save (e.g. toggling enabled) doesn't
    // materialise an override row for the org.
    if (patch.immediateEmailThreshold !== undefined) {
      await client.query(
        `INSERT INTO admin_alert_digest_org_thresholds
           (org_id, immediate_email_threshold, updated_at)
         VALUES ($1, $2::numeric, NOW())
         ON CONFLICT (org_id) DO UPDATE
           SET immediate_email_threshold = EXCLUDED.immediate_email_threshold,
               updated_at = NOW()`,
        [targetOrgId, next.immediateEmailThreshold],
      );
    }
    // Only write an audit row when at least one audited field actually
    // changed so a no-op Save doesn't clutter the history. The org context
    // is recorded so a per-org threshold change is attributable.
    if (hasChange && resolved) {
      await client.query(
        `INSERT INTO admin_alert_digest_settings_audit
           (actor_user_id, actor_email, actor_name, org_id, changes)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [
          resolved.userId,
          resolved.email,
          resolved.name,
          targetOrgId,
          JSON.stringify(diff),
        ],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return await getDigestSettings(targetOrgId);
}

interface ResolvedActor {
  userId: number | null;
  email: string | null;
  name: string | null;
}

async function resolveActor(
  actor?: DigestSettingsActor,
): Promise<ResolvedActor> {
  const userId =
    actor?.userId != null && Number.isInteger(actor.userId)
      ? actor.userId
      : null;
  let email: string | null = null;
  let name: string | null = null;
  if (userId != null) {
    try {
      const r = await db.execute(sql`
        SELECT email, full_name, username FROM auth_users WHERE id = ${userId} LIMIT 1
      `);
      const row = r.rows[0] as
        | { email: string | null; full_name: string | null; username: string | null }
        | undefined;
      if (row) {
        email = row.email ? row.email.trim().toLowerCase() : null;
        name = row.full_name || row.username || null;
      }
    } catch {
      // best-effort; fall through to the username from the token
    }
  }
  if (!name && actor?.username) name = actor.username;
  return { userId, email, name };
}

export interface DigestSettingsAuditEntry {
  id: number;
  actorUserId: number | null;
  actorEmail: string | null;
  actorName: string | null;
  /** Org the change applied to. Null for rows written before per-org thresholds. */
  actorOrgId: number | null;
  changes: DigestSettingsDiff;
  createdAt: string;
}

/**
 * Total number of recorded digest-settings changes. Used alongside
 * `listDigestSettingsAudit` so the History panel can page through the
 * full trail (knows whether older pages exist).
 */
export async function countDigestSettingsAudit(): Promise<number> {
  await ensureAuditTable();
  const r = await db.execute(sql`
    SELECT COUNT(*)::int AS total FROM admin_alert_digest_settings_audit
  `);
  const row = r.rows[0] as { total: number | string } | undefined;
  return row ? Number(row.total) || 0 : 0;
}

/**
 * List digest-settings changes, newest first, with offset paging.
 * `limit` is clamped to 1..100 and `offset` to >= 0. Returns an empty
 * array when no edits have been recorded yet (or the page is past the
 * end).
 */
export async function listDigestSettingsAudit(
  limit = 20,
  offset = 0,
): Promise<DigestSettingsAuditEntry[]> {
  await ensureAuditTable();
  const safeLimit = Math.min(Math.max(1, Math.floor(limit)), 100);
  const safeOffset = Math.max(0, Math.floor(offset));
  const r = await db.execute(sql`
    SELECT id, actor_user_id, actor_email, actor_name, org_id, changes, created_at
      FROM admin_alert_digest_settings_audit
     ORDER BY created_at DESC, id DESC
     LIMIT ${safeLimit} OFFSET ${safeOffset}
  `);
  return r.rows.map(row => {
    const x = row as {
      id: number | string;
      actor_user_id: number | null;
      actor_email: string | null;
      actor_name: string | null;
      org_id: number | null;
      changes: DigestSettingsDiff | string | null;
      created_at: string | Date;
    };
    const changes =
      typeof x.changes === "string"
        ? (JSON.parse(x.changes) as DigestSettingsDiff)
        : (x.changes ?? {});
    const createdAt =
      x.created_at instanceof Date
        ? x.created_at.toISOString()
        : new Date(x.created_at).toISOString();
    return {
      id: Number(x.id),
      actorUserId: x.actor_user_id == null ? null : Number(x.actor_user_id),
      actorEmail: x.actor_email,
      actorName: x.actor_name,
      actorOrgId: x.org_id == null ? null : Number(x.org_id),
      changes,
      createdAt,
    };
  });
}

/**
 * Resolve admin email recipients.
 *
 * `orgId === null` (default) returns all admins — used for genuinely
 * cross-tenant infra alerts (e.g. unassigned OT rooms) and to preserve
 * historical behaviour where the digest had no tenant context.
 *
 * `orgId === <number>` returns ONLY admins assigned to that org via
 * `user_roles.org_id`. The legacy `auth_users.role` path is intentionally
 * NOT used for org-scoped digests because that column has no org binding
 * and would leak one tenant's alert content to every legacy admin.
 */
/**
 * Resolve admin email recipients for an org. Public wrapper around the
 * private `getAdminEmails` so other modules (e.g. per-incident alert
 * emails dispatched outside the digest cadence) can reuse exactly the
 * same role-resolution rules — keeping "who counts as an org admin"
 * defined in one place.
 */
export async function getAdminEmailsForOrg(
  orgId: number | null,
): Promise<string[]> {
  return getAdminEmails(orgId);
}

async function getAdminEmails(orgId: number | null = null): Promise<string[]> {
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

  // Legacy `auth_users.role` admins — included only for the cross-tenant
  // (orgId == null) digest. The column has no org binding so we cannot
  // safely include these recipients in an org-scoped digest.
  if (orgId === null) {
    const roleCol = await db.execute(sql`
      SELECT 1 FROM information_schema.columns
      WHERE table_name='auth_users' AND column_name='role'
    `);
    if (roleCol.rows.length > 0) {
      const r = await db.execute(sql`
        SELECT DISTINCT email FROM auth_users
        WHERE is_active = true
          AND email IS NOT NULL AND email <> ''
          AND role IN ('super_admin','hospital_admin','org_admin','admin')
      `);
      for (const row of r.rows) {
        const e = (row as { email: string }).email;
        if (e) emails.add(e.trim().toLowerCase());
      }
    }
  }

  const rolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='roles'
  `);
  const userRolesTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='user_roles'
  `);
  if (rolesTbl.rows.length > 0 && userRolesTbl.rows.length > 0) {
    const r = orgId === null
      ? await db.execute(sql`
          SELECT DISTINCT u.email
            FROM auth_users u
            JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
            JOIN roles r ON r.id = ur.role_id
           WHERE u.is_active = true
             AND u.email IS NOT NULL AND u.email <> ''
             AND r.role_key IN ('super_admin','hospital_admin','org_admin','admin')
        `)
      : await db.execute(sql`
          SELECT DISTINCT u.email
            FROM auth_users u
            JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
            JOIN roles r ON r.id = ur.role_id
           WHERE u.is_active = true
             AND u.email IS NOT NULL AND u.email <> ''
             AND r.role_key IN ('super_admin','hospital_admin','org_admin','admin')
             AND ur.org_id = ${orgId}
        `);
    for (const row of r.rows) {
      const e = (row as { email: string }).email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  return [...emails].sort();
}

/**
 * Task #648: drop any recipient emails belonging to users who have
 * opted out of the admin alert digest via
 * `user_notification_prefs.alert_digest_email = FALSE`. Operator-
 * configured "extras" (shared mailboxes) are kept because they aren't
 * tied to a specific `auth_users` row; admins still manage them via
 * the cross-digest `excluded_recipients` list.
 *
 * Returns the filtered list in the original input order (case-
 * preserved). Resolution is case-insensitive on email.
 */
export async function filterOutAlertDigestOptOuts(
  emails: string[],
): Promise<string[]> {
  if (emails.length === 0) return emails;
  try {
    const { ensureNotificationPrefsTable } = await import(
      "./crm/followupDigestService"
    );
    await ensureNotificationPrefsTable();
  } catch {
    return emails;
  }
  const lower = emails.map(e => e.trim().toLowerCase());
  let r;
  try {
    r = await pool.query<{ email: string }>(
      `SELECT DISTINCT LOWER(u.email) AS email
         FROM auth_users u
         JOIN user_notification_prefs p ON p.user_id = u.id
        WHERE u.email IS NOT NULL AND u.email <> ''
          AND LOWER(u.email) = ANY($1::text[])
          AND p.alert_digest_email = FALSE`,
      [lower],
    );
  } catch {
    return emails;
  }
  if (r.rows.length === 0) return emails;
  const optedOut = new Set(r.rows.map(row => row.email));
  return emails.filter(e => !optedOut.has(e.trim().toLowerCase()));
}

/**
 * Drop any address present on the centralized cross-digest opt-out list
 * (`admin_alert_digest_settings.excluded_recipients`). Comparison is
 * case-insensitive; the caller's casing is preserved in the output.
 */
function applyExcludedRecipients(
  emails: string[],
  excluded: readonly string[],
): string[] {
  if (excluded.length === 0) return emails;
  const blocked = new Set(excluded.map(e => e.trim().toLowerCase()));
  return emails.filter(e => !blocked.has(e.trim().toLowerCase()));
}

export interface ResolvedBucketRecipients {
  /** Raw role-derived admin emails for the org (pre per-user opt-out). */
  roleEmails: string[];
  /** Role emails after dropping per-user opt-outs. */
  filteredRoleEmails: string[];
  /**
   * Final recipient list the digest would actually be delivered to:
   * (role admins after per-user opt-out) ∪ operator extras, minus the
   * centralized opt-out list. De-duplicated, lower-cased, sorted.
   */
  recipients: string[];
}

/**
 * Resolve the exact recipient list a per-org digest bucket would be sent
 * to, using the same rules as the scheduled send: role-derived org/super
 * admins (per-user opt-outs dropped) unioned with operator-configured
 * extra recipients, minus the centralized cross-digest opt-out list.
 *
 * Shared by `runAdminAlertDigest` (the real send) and `previewDigest`
 * (the read-only admin preview) so the preview can never drift from what
 * the scheduler would actually deliver.
 */
export async function resolveDigestRecipientsForOrg(
  orgId: number | null,
  extraEmails: readonly string[],
  excludedEmails: readonly string[],
): Promise<ResolvedBucketRecipients> {
  const roleEmails = await getAdminEmails(orgId);
  const filteredRoleEmails = await filterOutAlertDigestOptOuts(roleEmails);
  const unioned = [...new Set([...filteredRoleEmails, ...extraEmails])];
  const recipients = applyExcludedRecipients(unioned, excludedEmails).sort();
  return { roleEmails, filteredRoleEmails, recipients };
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
  const link = buildAdminTabUrl("alert-digest");
  const text = [
    `The following admin alerts are currently active in HIMS:`,
    ``,
    ...lines,
    ``,
    `Review and resolve them on the Alert Digest tab: ${link}`,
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
    <p style="color:#6B7280;font-size:12px">Review and resolve them on the <a href="${escapeHtml(link)}" style="color:#2563EB">Alert Digest tab</a>.</p>
  </div>`;
  return { subject, text, html };
}

export interface DigestPreview {
  /** Effective settings used to compute the preview (overrides applied). */
  settings: DigestSettings;
  /** Subject line that would be used if a digest were sent right now. */
  subject: string;
  /** Plain-text body (matches the real digest renderer). */
  text: string;
  /** HTML body that would be sent (matches the real digest renderer). */
  html: string;
  /** Number of currently-active admin alerts driving the preview body. */
  alertCount: number;
  /** False when there are no active alerts — body is a friendly placeholder. */
  hasAlerts: boolean;
  /**
   * Strictly-future ISO timestamp at which the next scheduled digest will go
   * out, computed from `settings`. `null` when the digest is disabled / off
   * (i.e. nothing is scheduled).
   */
  nextTriggerAt: string | null;
  /** Echo of the timezone used so the client can format `nextTriggerAt`. */
  timezone: string;
  /**
   * De-duplicated, sorted union of every address the next digest would be
   * delivered to across all active-alert org buckets — computed from the
   * same resolution path the scheduled send uses (role admins minus
   * per-user opt-outs, plus operator extras, minus the centralized
   * opt-out list). Empty when there are no active alerts (nothing sends)
   * or when no recipients resolve.
   */
  recipients: string[];
  /** Convenience count == `recipients.length`. */
  recipientCount: number;
  /**
   * Per-org breakdown so the UI can explain *why* an address is (or is
   * not) on the list. `orgId === null` is the cross-tenant infra bucket
   * (delivered to all admins). Only buckets with at least one active
   * alert appear, matching the scheduled send.
   */
  recipientBuckets: DigestPreviewRecipientBucket[];
}

export interface DigestPreviewRecipientBucket {
  orgId: number | null;
  recipients: string[];
}

const NO_ALERTS_HTML = `<div style="font-family:system-ui,sans-serif;color:#111">
    <p>No admin alerts are currently active.</p>
    <p style="color:#6B7280;font-size:12px">When the next scheduled digest fires, no email will be sent because there is nothing to report.</p>
  </div>`;

const NO_ALERTS_TEXT =
  "No admin alerts are currently active. When the next scheduled digest fires, no email will be sent because there is nothing to report.";

/**
 * Render a non-binding preview of what the next scheduled digest would look
 * like with the given settings overlay. Used by the admin settings UI so
 * operators can see the email body and the next-send timestamp before they
 * commit changes — no email is sent.
 *
 * `overrides` lets the UI preview unsaved edits live (frequency / hour /
 * minute / weekday / timezone / enabled). Anything not overridden falls back
 * to the persisted settings row.
 *
 * The body is rendered with the same `renderDigest` used by the real
 * scheduled send, against the union of currently-active admin alerts across
 * tenants. When there are no active alerts a friendly placeholder body is
 * returned and `hasAlerts` is false.
 */
export async function previewDigest(
  overrides?: DigestSettingsUpdate,
  now: Date = new Date(),
): Promise<DigestPreview> {
  const current = await getDigestSettings();
  const effective: DigestSettings = {
    ...current,
    ...(overrides?.enabled !== undefined ? { enabled: overrides.enabled } : {}),
    ...(overrides?.frequency !== undefined
      ? { frequency: overrides.frequency }
      : {}),
    ...(overrides?.hourOfDay !== undefined
      ? { hourOfDay: overrides.hourOfDay }
      : {}),
    ...(overrides?.minuteOfHour !== undefined
      ? { minuteOfHour: overrides.minuteOfHour }
      : {}),
    ...(overrides?.dayOfWeek !== undefined
      ? { dayOfWeek: overrides.dayOfWeek }
      : {}),
    ...(overrides?.timezone !== undefined && isValidTimezone(overrides.timezone)
      ? { timezone: overrides.timezone }
      : {}),
    ...(overrides?.extraRecipients !== undefined
      ? { extraRecipients: normalizeRecipients(overrides.extraRecipients) }
      : {}),
    ...(overrides?.excludedRecipients !== undefined
      ? { excludedRecipients: normalizeRecipients(overrides.excludedRecipients) }
      : {}),
  };

  const nextTriggerAt = computeNextTriggerAt(effective, now);
  const alerts = await listActiveAdminAlerts();

  if (alerts.length === 0) {
    // Nothing is active, so the next digest sends to nobody. Report an
    // empty recipient set rather than guessing, keeping the preview
    // faithful to what the scheduler would actually do.
    return {
      settings: effective,
      subject: "[HIMS] No admin alerts to report",
      text: NO_ALERTS_TEXT,
      html: NO_ALERTS_HTML,
      alertCount: 0,
      hasAlerts: false,
      nextTriggerAt: nextTriggerAt ? nextTriggerAt.toISOString() : null,
      timezone: effective.timezone,
      recipients: [],
      recipientCount: 0,
      recipientBuckets: [],
    };
  }

  // Resolve recipients per active-alert org bucket using exactly the same
  // path the scheduled send takes, so the preview can't drift from the
  // real delivery list. Uses the effective (possibly-overridden) extras
  // and exclusions so unsaved edits are reflected live.
  const orgIds = [...new Set(alerts.map(a => a.orgId))];
  const recipientBuckets: DigestPreviewRecipientBucket[] = [];
  const allRecipients = new Set<string>();
  for (const orgId of orgIds) {
    const { recipients } = await resolveDigestRecipientsForOrg(
      orgId,
      effective.extraRecipients,
      effective.excludedRecipients,
    );
    recipientBuckets.push({ orgId, recipients });
    for (const r of recipients) allRecipients.add(r);
  }
  const recipients = [...allRecipients].sort();

  const rendered = renderDigest(alerts);
  return {
    settings: effective,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    alertCount: alerts.length,
    hasAlerts: true,
    nextTriggerAt: nextTriggerAt ? nextTriggerAt.toISOString() : null,
    timezone: effective.timezone,
    recipients,
    recipientCount: recipients.length,
    recipientBuckets,
  };
}

export interface DigestRunResult {
  status:
    | "skipped_disabled"
    | "skipped_no_alerts"
    | "skipped_no_recipients"
    | "skipped_user_opted_out"
    | "skipped_already_sent"
    | "skipped_not_due"
    | "sent";
  alertCount: number;
  recipientCount: number;
}

async function recordSent(periodId: string | null, when: Date): Promise<void> {
  await db.execute(sql`
    UPDATE admin_alert_digest_settings
       SET last_sent_at = ${when.toISOString()}::timestamptz,
           last_period_id = ${periodId}
     WHERE id = 1
  `);
}

/**
 * Run the digest. When `force` is true, idempotency checks (period-id and the
 * legacy daily fingerprint) are bypassed — used by the "send test now" admin
 * action and by the scheduled `cadence` flow which has already verified
 * dueness.
 *
 * Tenant scoping (important for AP override and any other org-tagged alert):
 * active alerts are grouped by `org_id`. Each org gets its own digest email
 * sent only to admins of that org (resolved via `user_roles.org_id`). The
 * `org_id IS NULL` bucket holds genuinely cross-tenant infra alerts and is
 * sent to all admins as before. The `recipientCount` / `alertCount` in the
 * result are summed across buckets; `sent` is reported when at least one
 * bucket actually delivered.
 */
export async function runAdminAlertDigest(opts?: {
  force?: boolean;
  cadence?: { periodId: string | null };
}): Promise<DigestRunResult> {
  if (!isEmailConfigured()) {
    return { status: "skipped_disabled", alertCount: 0, recipientCount: 0 };
  }
  const alerts = await listActiveAdminAlerts();
  if (alerts.length === 0) {
    return { status: "skipped_no_alerts", alertCount: 0, recipientCount: 0 };
  }

  // Group by org_id (NULL bucket = cross-tenant infra alerts).
  const buckets = new Map<number | null, AdminAlertRow[]>();
  for (const a of alerts) {
    const key = a.orgId;
    const bucket = buckets.get(key) ?? [];
    bucket.push(a);
    buckets.set(key, bucket);
  }

  // Operator-configured extras from the shared alert-digest settings row.
  // These are global (singleton row) — fanned into every per-org bucket so
  // the configured ops recipients get the same notifications as role-derived
  // admins. Read once outside the loop.
  const extraEmails = await getDigestExtraRecipients();
  // Centralized cross-digest opt-out list — addresses here are dropped
  // from every digest's recipient list before send (the documented
  // contract on `excluded_recipients`). Read once outside the loop.
  const excludedEmails = await getDigestExcludedRecipients();

  await ensureLogTable();
  const today = new Date().toISOString().slice(0, 10);
  let totalSent = 0;
  let totalRecipients = 0;
  let totalAlertsInSent = 0;
  let anyDeliveryAttempted = false;
  let anyAlreadySent = false;
  let anyHadRecipients = false;
  // Task #648: track whether *every* bucket with would-be human
  // recipients ended up empty purely because those users had opted
  // out. When this is the only reason we have no recipients we want
  // to surface `skipped_user_opted_out` instead of the generic
  // `skipped_no_recipients`. A bucket counts as opt-out-only when it
  // had role emails and no extras to keep it alive.
  let anyBucketAllOptedOut = false;
  let anyBucketGenuinelyEmpty = false;

  for (const [orgId, bucketAlerts] of buckets) {
    // Task #648: drop users who opted out of the admin alert digest
    // before deduping with operator-configured extras (extras are
    // shared inboxes and bypass per-user opt-out by design). The shared
    // resolver also applies the centralized cross-digest opt-out list so
    // the preview and the real send can never diverge.
    const { roleEmails, filteredRoleEmails, recipients } =
      await resolveDigestRecipientsForOrg(orgId, extraEmails, excludedEmails);
    if (recipients.length === 0) {
      if (
        roleEmails.length > 0 &&
        filteredRoleEmails.length === 0 &&
        extraEmails.length === 0
      ) {
        anyBucketAllOptedOut = true;
      } else {
        anyBucketGenuinelyEmpty = true;
      }
      continue;
    }
    anyHadRecipients = true;
    const fingerprint = `${orgId ?? "null"}::${fingerprintAlerts(bucketAlerts)}`;

    if (!opts?.force && !opts?.cadence) {
      const already = await db.execute(sql`
        SELECT 1 FROM admin_alert_digest_log
         WHERE digest_date = ${today}::date AND fingerprint = ${fingerprint}
      `);
      if (already.rows.length > 0) {
        anyAlreadySent = true;
        continue;
      }
    }

    const { subject, text, html } = renderDigest(bucketAlerts);
    anyDeliveryAttempted = true;
    const ok = await sendMail({ to: recipients, subject, text, html });
    if (!ok) continue;

    await db.execute(sql`
      INSERT INTO admin_alert_digest_log (digest_date, fingerprint, recipients, alert_count)
      VALUES (${today}::date, ${fingerprint}, ${recipients.length}, ${bucketAlerts.length})
      ON CONFLICT (digest_date, fingerprint) DO NOTHING
    `);
    totalSent += 1;
    totalRecipients += recipients.length;
    totalAlertsInSent += bucketAlerts.length;
  }

  // Only advance cadence period state when at least one bucket actually
  // delivered. If every bucket failed (e.g. sendMail returned false), leave
  // the period unchanged so the next scheduler tick retries instead of
  // silently swallowing the failure.
  if (opts?.cadence !== undefined && totalSent > 0) {
    await ensureSettingsTable();
    await recordSent(opts.cadence.periodId, new Date());
  }

  if (totalSent > 0) {
    return {
      status: "sent",
      alertCount: totalAlertsInSent,
      recipientCount: totalRecipients,
    };
  }
  if (anyDeliveryAttempted) {
    // Tried to send but every attempt returned false (transport disabled or
    // failed). Surface as skipped_disabled to mirror the legacy single-bucket
    // semantics for operational dashboards.
    return {
      status: "skipped_disabled",
      alertCount: alerts.length,
      recipientCount: 0,
    };
  }
  if (anyHadRecipients && anyAlreadySent) {
    // Every eligible bucket was already delivered for this period — this is
    // the per-org analogue of the legacy aggregate `skipped_already_sent`.
    return {
      status: "skipped_already_sent",
      alertCount: alerts.length,
      recipientCount: 0,
    };
  }
  // Task #648: if at least one bucket dropped to empty purely due to
  // opt-out, and no other bucket was empty for "no one configured"
  // reasons, surface the opt-out status so dashboards and the
  // scheduler can tell the two apart.
  if (anyBucketAllOptedOut && !anyBucketGenuinelyEmpty) {
    return {
      status: "skipped_user_opted_out",
      alertCount: alerts.length,
      recipientCount: 0,
    };
  }
  return {
    status: "skipped_no_recipients",
    alertCount: alerts.length,
    recipientCount: 0,
  };
}

let schedulerStarted = false;
// Tick every minute so we can honour hourly cadences and minute-precision
// scheduling without depending on a cron subsystem. Each tick re-reads the
// settings row so changes take effect within a minute, no restart required.
const TICK_INTERVAL_MS = 60 * 1000;

export async function tickAdminAlertDigest(now: Date = new Date()): Promise<DigestRunResult | null> {
  await ensureSettingsTable();
  const settings = await getDigestSettings();
  const { due, periodId } = computeDigestDueState(settings, now);
  if (!due) {
    return null;
  }
  const r = await runAdminAlertDigest({ cadence: { periodId } });
  // For "soft" skips (no alerts / no recipients) we still record the period
  // so we don't try every minute. We do NOT record when email is unconfigured
  // — that's a transient infra issue.
  if (
    r.status === "skipped_no_alerts" ||
    r.status === "skipped_no_recipients" ||
    r.status === "skipped_user_opted_out"
  ) {
    await recordSent(periodId, now);
  }
  return r;
}

export function startAdminAlertDigestScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const tick = async () => {
    try {
      const r = await tickAdminAlertDigest();
      if (r?.status === "sent") {
        console.log(
          `[Admin Alert Digest] Sent to ${r.recipientCount} recipient(s); ${r.alertCount} alert(s).`,
        );
      } else if (
        r &&
        r.status !== "skipped_no_alerts" &&
        r.status !== "skipped_already_sent"
      ) {
        console.log(
          `[Admin Alert Digest] ${r.status} (alerts=${r.alertCount}, recipients=${r.recipientCount})`,
        );
      }
    } catch (e) {
      console.error("[Admin Alert Digest] Run failed:", e);
    }
  };

  // First probe shortly after boot so a long-running app catches up if it
  // crossed the trigger time while down.
  setTimeout(() => void tick(), 60 * 1000).unref?.();
  const t = setInterval(() => void tick(), TICK_INTERVAL_MS);
  if (typeof t.unref === "function") t.unref();
}
