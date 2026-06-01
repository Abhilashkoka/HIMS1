import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail, type MailAttachment } from "./email";
import { uploadOverridePack } from "./finance-override-pack-storage";
import {
  getDigestExcludedRecipients,
  getDigestExtraRecipients,
  getImmediateOverrideEmailThreshold,
  validateRecipients,
  type RecipientValidationReport,
} from "./admin-alert-digest";
import {
  computeDigestDueState,
  isValidTimezone,
  type DigestSettingsLike,
} from "./admin-alert-digest-schedule";

/**
 * Weekly email digest of three-way-match overrides on AP purchase invoices.
 *
 * Scope: one email per active branch, per week, addressed to that branch's
 * "finance leads" (finance roles plus org/super admins).
 *
 * Schedule: persisted in the singleton `finance_override_digest_settings`
 * table (one row, id=1). Finance leads can change the day-of-week, hour,
 * minute, timezone, and on/off flag at runtime via the admin/finance UI
 * without redeploying. The legacy environment variables are honoured only
 * as seed values when the row is first created so existing deployments
 * keep their previously configured cadence:
 *   FINANCE_OVERRIDE_DIGEST_ENABLED  ("true"/"false", default "true")
 *   FINANCE_OVERRIDE_DIGEST_DAY      (0=Sun..6=Sat, default 1=Mon)
 *   FINANCE_OVERRIDE_DIGEST_HOUR_UTC (0-23, default 9)
 *   FINANCE_OVERRIDE_DIGEST_MINUTE   (0-59, default 0)
 *   FINANCE_OVERRIDE_DIGEST_TZ       (IANA tz, default "UTC")
 *   FINANCE_APPROVALS_URL            (absolute or relative URL used to build
 *                                     the deep link into the override view —
 *                                     defaults to "/finance/payables/approvals")
 *
 * Idempotency: a per-branch row in `finance_override_digest_log` keyed by
 * (branch_id, period_id) is written every time a digest is delivered (or
 * skipped because there were no overrides). The scheduler will not re-send
 * for a branch within the same weekly period.
 *
 * Recipients reuse the same admin-email resolution approach as the existing
 * admin alert digest (see `admin-alert-digest.ts::getAdminEmails`) and
 * additionally pull users with finance-lead roles, narrowed to the branch in
 * scope when the role assignment is branch-scoped.
 */

export const FINANCE_LEAD_ROLE_KEYS = [
  "finance_manager",
  "cfo",
  "accounts_executive",
] as const;

const ORG_ADMIN_ROLE_KEYS = [
  "super_admin",
  "hospital_admin",
  "org_admin",
  "admin",
] as const;

let logTableReady: Promise<void> | null = null;
let settingsTableReady: Promise<void> | null = null;
let immediateSentTableReady: Promise<void> | null = null;

export interface FinanceOverrideDigestSettings extends DigestSettingsLike {
  enabled: boolean;
  frequency: "weekly";
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
  /**
   * When `true`, branches with zero overrides in the week still receive an
   * empty "no overrides" digest (header-only CSV attached). When `false`
   * (default), `runForBranch` short-circuits before `sendMail` and records a
   * `skipped_no_overrides` row in `finance_override_digest_log` for audit —
   * the "no news is good news" mode finance teams asked for.
   */
  emailEmptyWeeks: boolean;
  /**
   * Always `null` — the weekly override digest deduplicates per-branch via
   * the `finance_override_digest_log` table rather than by stamping a
   * `last_period_id` on the singleton settings row. Kept on the type so it
   * still satisfies `DigestSettingsLike` for `computeDigestDueState`.
   */
  lastPeriodId: null;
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

interface EnvSeed {
  enabled: boolean;
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
}

function envSeed(): EnvSeed {
  const tz = process.env["FINANCE_OVERRIDE_DIGEST_TZ"] || "UTC";
  return {
    enabled: process.env["FINANCE_OVERRIDE_DIGEST_ENABLED"] !== "false",
    hourOfDay: intEnv("FINANCE_OVERRIDE_DIGEST_HOUR_UTC", 9, 0, 23),
    minuteOfHour: intEnv("FINANCE_OVERRIDE_DIGEST_MINUTE", 0, 0, 59),
    dayOfWeek: intEnv("FINANCE_OVERRIDE_DIGEST_DAY", 1, 0, 6),
    timezone: isValidTimezone(tz) ? tz : "UTC",
  };
}

function ensureSettingsTable(): Promise<void> {
  if (!settingsTableReady) {
    settingsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS finance_override_digest_settings (
          id              INTEGER PRIMARY KEY DEFAULT 1,
          enabled         BOOLEAN NOT NULL DEFAULT TRUE,
          hour_of_day     INTEGER NOT NULL DEFAULT 9,
          minute_of_hour  INTEGER NOT NULL DEFAULT 0,
          day_of_week     INTEGER NOT NULL DEFAULT 1,
          timezone        TEXT NOT NULL DEFAULT 'UTC',
          email_empty_weeks BOOLEAN NOT NULL DEFAULT FALSE,
          updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT finance_override_digest_settings_singleton CHECK (id = 1)
        )
      `);
      // Idempotently add `email_empty_weeks` for deployments created before
      // this column existed. Defaults to FALSE so weeks with zero overrides
      // are skipped (logged-only) unless finance leads opt in to receiving
      // the empty "no overrides" pack.
      await db.execute(sql`
        ALTER TABLE finance_override_digest_settings
          ADD COLUMN IF NOT EXISTS email_empty_weeks BOOLEAN NOT NULL DEFAULT FALSE
      `);
      // Seed the singleton row from env vars on first install so existing
      // deployments preserve their previously configured cadence. After the
      // row exists, env-var changes are ignored — admins must use the API.
      const seed = envSeed();
      await db.execute(sql`
        INSERT INTO finance_override_digest_settings
          (id, enabled, hour_of_day, minute_of_hour, day_of_week, timezone)
        VALUES (1, ${seed.enabled}, ${seed.hourOfDay}, ${seed.minuteOfHour},
                ${seed.dayOfWeek}, ${seed.timezone})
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
  hour_of_day: number;
  minute_of_hour: number;
  day_of_week: number;
  timezone: string;
  email_empty_weeks: boolean;
  updated_at: string | Date | null;
}

function rowToSettings(row: SettingsRow): FinanceOverrideDigestSettings {
  return {
    enabled: !!row.enabled,
    frequency: "weekly",
    hourOfDay: Math.max(0, Math.min(23, Number(row.hour_of_day) || 0)),
    minuteOfHour: Math.max(0, Math.min(59, Number(row.minute_of_hour) || 0)),
    dayOfWeek: Math.max(0, Math.min(6, Number(row.day_of_week) || 0)),
    timezone:
      row.timezone && isValidTimezone(row.timezone) ? row.timezone : "UTC",
    emailEmptyWeeks: !!row.email_empty_weeks,
    lastPeriodId: null,
    updatedAt: row.updated_at
      ? new Date(row.updated_at as string).toISOString()
      : null,
  };
}

/**
 * Load the persisted weekly override digest settings. Mirrors
 * `admin-alert-digest::getDigestSettings` — creates the table & seeds the
 * singleton row from env vars on first call so existing deployments don't
 * lose their configured cadence.
 */
export async function getFinanceOverrideDigestSettings(): Promise<FinanceOverrideDigestSettings> {
  await ensureSettingsTable();
  const r = await db.execute(sql`
    SELECT enabled, hour_of_day, minute_of_hour, day_of_week, timezone,
           email_empty_weeks, updated_at
      FROM finance_override_digest_settings WHERE id = 1
  `);
  const row = r.rows[0] as unknown as SettingsRow | undefined;
  if (!row) {
    // Defensive — the seed INSERT in ensureSettingsTable should always
    // produce a row. Falls back to the in-memory env defaults so the
    // scheduler can still tick.
    const seed = envSeed();
    return {
      enabled: seed.enabled,
      frequency: "weekly",
      hourOfDay: seed.hourOfDay,
      minuteOfHour: seed.minuteOfHour,
      dayOfWeek: seed.dayOfWeek,
      timezone: seed.timezone,
      emailEmptyWeeks: false,
      lastPeriodId: null,
      updatedAt: null,
    };
  }
  return rowToSettings(row);
}

export interface FinanceOverrideDigestSettingsUpdate {
  enabled?: boolean;
  hourOfDay?: number;
  minuteOfHour?: number;
  dayOfWeek?: number;
  timezone?: string;
  emailEmptyWeeks?: boolean;
}

export async function updateFinanceOverrideDigestSettings(
  patch: FinanceOverrideDigestSettingsUpdate,
): Promise<FinanceOverrideDigestSettings> {
  await ensureSettingsTable();
  const current = await getFinanceOverrideDigestSettings();
  const next = {
    enabled: patch.enabled ?? current.enabled,
    hourOfDay: patch.hourOfDay ?? current.hourOfDay,
    minuteOfHour: patch.minuteOfHour ?? current.minuteOfHour,
    dayOfWeek: patch.dayOfWeek ?? current.dayOfWeek,
    timezone: patch.timezone ?? current.timezone,
    emailEmptyWeeks: patch.emailEmptyWeeks ?? current.emailEmptyWeeks,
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
  await db.execute(sql`
    UPDATE finance_override_digest_settings
       SET enabled = ${next.enabled},
           hour_of_day = ${next.hourOfDay},
           minute_of_hour = ${next.minuteOfHour},
           day_of_week = ${next.dayOfWeek},
           timezone = ${next.timezone},
           email_empty_weeks = ${next.emailEmptyWeeks},
           updated_at = NOW()
     WHERE id = 1
  `);
  return await getFinanceOverrideDigestSettings();
}

/**
 * @deprecated Use `getFinanceOverrideDigestSettings()` instead. Kept as a
 * thin async wrapper so any in-flight callers continue to work.
 */
export async function loadDigestSettings(): Promise<FinanceOverrideDigestSettings> {
  return getFinanceOverrideDigestSettings();
}

// ──────────────────────────────────────────────────────────────────────────
// Admin-managed recipient lists
//
// Finance admins maintain two override-digest recipient surfaces that are
// independent of the role-derived finance leads and the cross-digest
// `extra_recipients` on the alert-digest settings row:
//   - a GLOBAL "always include" list (stored with branch_id NULL) that is
//     unioned into every branch's digest, and
//   - a PER-BRANCH list that is unioned only into that branch's digest.
// Both are stored in `finance_override_digest_recipients`. Addresses are
// validated and normalised (lowercased, de-duplicated, capped) by the same
// `validateRecipients` plumbing the alert digest uses, so admins manage one
// consistent notion of "what counts as a valid recipient". These addresses
// behave like operator-configured shared mailboxes: they bypass per-user
// opt-out (they aren't tied to an `auth_users` row) but are still dropped by
// the cross-digest excluded list in the immediate-email path.
// ──────────────────────────────────────────────────────────────────────────

let recipientsTableReady: Promise<void> | null = null;

function ensureRecipientsTable(): Promise<void> {
  if (!recipientsTableReady) {
    recipientsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS finance_override_digest_recipients (
          id          BIGSERIAL PRIMARY KEY,
          branch_id   INTEGER,
          email       TEXT NOT NULL,
          created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // One row per (scope, email). `branch_id IS NULL` is the global list;
      // COALESCE folds NULL to -1 so the unique index also dedupes globals.
      await db.execute(sql`
        CREATE UNIQUE INDEX IF NOT EXISTS finance_override_digest_recipients_scope_email_uq
          ON finance_override_digest_recipients (COALESCE(branch_id, -1), email)
      `);
    })().catch(err => {
      recipientsTableReady = null;
      throw err;
    });
  }
  return recipientsTableReady;
}

export interface OverrideDigestRecipientsConfig {
  /** Global "always include" addresses (stored with branch_id NULL). */
  global: string[];
  /** Per-branch additional addresses, keyed by branch id. */
  byBranch: Record<number, string[]>;
}

/**
 * Load every admin-managed override-digest recipient (global + per-branch).
 * Addresses are returned sorted so callers and the UI render deterministically.
 */
export async function getOverrideDigestRecipients(): Promise<OverrideDigestRecipientsConfig> {
  await ensureRecipientsTable();
  const r = await db.execute(sql`
    SELECT branch_id, email
      FROM finance_override_digest_recipients
     ORDER BY email ASC
  `);
  const global: string[] = [];
  const byBranch: Record<number, string[]> = {};
  for (const row of r.rows) {
    const rec = row as { branch_id: number | null; email: string };
    const email = String(rec.email);
    if (rec.branch_id == null) {
      global.push(email);
    } else {
      const bid = Number(rec.branch_id);
      (byBranch[bid] ??= []).push(email);
    }
  }
  return { global, byBranch };
}

/**
 * Resolve the admin-managed recipients applicable to a single branch's
 * digest: the global "always include" list unioned with that branch's own
 * per-branch list. De-duplicated; case already normalised on store.
 */
export async function getConfiguredOverrideRecipientsForBranch(
  branchId: number,
): Promise<string[]> {
  const cfg = await getOverrideDigestRecipients();
  return [...new Set([...cfg.global, ...(cfg.byBranch[branchId] ?? [])])];
}

/**
 * Replace the GLOBAL "always include" list with the validated `input`.
 * Returns the per-entry validation report (accepted + dropped with reasons)
 * so the admin UI can show exactly which addresses were kept and why others
 * were skipped. The replace runs in a transaction so a partial write can't
 * leave the list half-updated.
 */
export async function setOverrideDigestGlobalRecipients(
  input: unknown,
): Promise<RecipientValidationReport> {
  await ensureRecipientsTable();
  const report = validateRecipients(input);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `DELETE FROM finance_override_digest_recipients WHERE branch_id IS NULL`,
    );
    if (report.accepted.length > 0) {
      await client.query(
        `INSERT INTO finance_override_digest_recipients (branch_id, email)
         SELECT NULL, e FROM UNNEST($1::text[]) AS e
         ON CONFLICT DO NOTHING`,
        [report.accepted],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return report;
}

/**
 * Replace a single branch's per-branch recipient list with the validated
 * `input`. Same transactional replace + validation report as the global
 * setter above.
 */
export async function setOverrideDigestBranchRecipients(
  branchId: number,
  input: unknown,
): Promise<RecipientValidationReport> {
  if (!Number.isInteger(branchId)) {
    throw new Error("branchId must be an integer");
  }
  await ensureRecipientsTable();
  const report = validateRecipients(input);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `DELETE FROM finance_override_digest_recipients WHERE branch_id = $1`,
      [branchId],
    );
    if (report.accepted.length > 0) {
      await client.query(
        `INSERT INTO finance_override_digest_recipients (branch_id, email)
         SELECT $1, e FROM UNNEST($2::text[]) AS e
         ON CONFLICT DO NOTHING`,
        [branchId, report.accepted],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return report;
}

export interface OverrideDigestBranchOption {
  branchId: number;
  branchName: string;
  branchCode: string | null;
}

/**
 * List active branches the caller may manage recipients for, narrowed to the
 * caller's org and branch scope. Mirrors the tenant-isolation rules used by
 * `listRecentFinanceOverrideDigestSendsPerBranch` so the recipients editor
 * never exposes branches from another org.
 */
export async function listOverrideDigestBranches(opts: {
  orgId: number | null;
  branchScope: number[] | null;
}): Promise<OverrideDigestBranchOption[]> {
  const branches = await listActiveBranches();
  const scopeSet =
    opts.branchScope == null ? null : new Set(opts.branchScope.map(Number));
  return branches
    .filter(b => {
      if (opts.orgId != null && b.org_id != null && b.org_id !== opts.orgId) {
        return false;
      }
      if (scopeSet != null && !scopeSet.has(b.id)) return false;
      return true;
    })
    .map(b => ({ branchId: b.id, branchName: b.name, branchCode: b.code }));
}

function ensureLogTable(): Promise<void> {
  if (!logTableReady) {
    logTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS finance_override_digest_log (
          branch_id        INTEGER NOT NULL,
          period_id        TEXT NOT NULL,
          override_count   INTEGER NOT NULL DEFAULT 0,
          total_amount     NUMERIC(18,2) NOT NULL DEFAULT 0,
          recipient_count  INTEGER NOT NULL DEFAULT 0,
          status           TEXT NOT NULL DEFAULT 'sent',
          delivery_mode    TEXT NOT NULL DEFAULT 'inline',
          sent_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (branch_id, period_id)
        )
      `);
      // Backfill the column on deployments whose log table predates the
      // inline-vs-link delivery tracking (Task #742).
      await db.execute(sql`
        ALTER TABLE finance_override_digest_log
          ADD COLUMN IF NOT EXISTS delivery_mode TEXT NOT NULL DEFAULT 'inline'
      `);
    })().catch(err => {
      logTableReady = null;
      throw err;
    });
  }
  return logTableReady;
}

let immediateLogTableReady: Promise<void> | null = null;

/**
 * Per-invoice log of the immediate (high-value) override email outcome.
 *
 * One row per AP invoice (PK = invoice_id), upserted every time the
 * immediate-email path evaluates a freshly-approved override. The override
 * audit/history view LEFT JOINs this so finance leads can confirm, per row,
 * whether an immediate alert went out, who received it, and when — closing
 * the loop that previously only existed as an SMTP log line on the server.
 *
 * Re-approving the same invoice overwrites the row with the latest outcome
 * (we only ever care about the most recent send for a given invoice).
 */
function ensureImmediateLogTable(): Promise<void> {
  if (!immediateLogTableReady) {
    immediateLogTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS finance_override_immediate_email_log (
          invoice_id      INTEGER PRIMARY KEY,
          org_id          INTEGER,
          branch_id       INTEGER,
          status          TEXT NOT NULL,
          threshold       NUMERIC(18,2) NOT NULL DEFAULT 0,
          recipient_count INTEGER NOT NULL DEFAULT 0,
          recipients      JSONB NOT NULL DEFAULT '[]'::jsonb,
          total_amount    NUMERIC(18,2) NOT NULL DEFAULT 0,
          sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    })().catch(err => {
      immediateLogTableReady = null;
      throw err;
    });
  }
  return immediateLogTableReady;
}

/**
 * Idempotently create the immediate-email log table. Exported so read paths
 * (e.g. the override-history report) can guarantee the table exists before
 * LEFT JOINing it, even on deployments where no immediate email has fired yet.
 */
export async function ensureImmediateOverrideEmailLogTable(): Promise<void> {
  return ensureImmediateLogTable();
}

export interface ImmediateOverrideEmailLogInput {
  invoiceId: number;
  orgId: number | null;
  branchId: number | null;
  status: ImmediateOverrideResult["status"];
  threshold: number;
  recipientCount: number;
  recipients: string[];
  totalAmount: number;
}

/**
 * Persist (upsert) the outcome of an immediate override-email attempt for a
 * single invoice. Best-effort — callers fire-and-forget and any failure here
 * must never break the approval flow, so errors are swallowed by the caller.
 */
export async function recordImmediateOverrideEmailLog(
  input: ImmediateOverrideEmailLogInput,
): Promise<void> {
  await ensureImmediateLogTable();
  const recipientsJson = JSON.stringify(
    Array.from(new Set(input.recipients.map(e => String(e)))),
  );
  await db.execute(sql`
    INSERT INTO finance_override_immediate_email_log
      (invoice_id, org_id, branch_id, status, threshold, recipient_count,
       recipients, total_amount, sent_at)
    VALUES (${input.invoiceId}, ${input.orgId}, ${input.branchId},
            ${input.status}, ${input.threshold}, ${input.recipientCount},
            ${recipientsJson}::jsonb, ${input.totalAmount}, NOW())
    ON CONFLICT (invoice_id) DO UPDATE SET
      org_id          = EXCLUDED.org_id,
      branch_id       = EXCLUDED.branch_id,
      status          = EXCLUDED.status,
      threshold       = EXCLUDED.threshold,
      recipient_count = EXCLUDED.recipient_count,
      recipients      = EXCLUDED.recipients,
      total_amount    = EXCLUDED.total_amount,
      sent_at         = NOW()
  `);
}

/**
 * Per-invoice marker recording that an immediate high-value override email
 * has already been dispatched. Keyed by `invoice_id` (globally unique BIGINT)
 * so re-approving the same override — e.g. after an edit + re-submit, or any
 * future code path that re-enters the approval block — does not fire a second
 * immediate email. Mirrors how the weekly digest de-duplicates per invoice.
 */
function ensureImmediateSentTable(): Promise<void> {
  if (!immediateSentTableReady) {
    immediateSentTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS finance_override_immediate_sent (
          invoice_id  BIGINT PRIMARY KEY,
          org_id      INTEGER,
          sent_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
    })().catch(err => {
      immediateSentTableReady = null;
      throw err;
    });
  }
  return immediateSentTableReady;
}

/**
 * Atomically claim the "immediate email sent" marker for an invoice. Returns
 * `true` only for the caller that won the race to insert the marker; any
 * concurrent or later approval gets `false` and must skip sending. The
 * INSERT … ON CONFLICT DO NOTHING is the single source of truth so two
 * simultaneous approvals can never both fire the email.
 */
async function claimImmediateOverrideSent(
  invoiceId: number,
  orgId: number | null,
): Promise<boolean> {
  await ensureImmediateSentTable();
  const r = await pool.query(
    `INSERT INTO finance_override_immediate_sent (invoice_id, org_id)
     VALUES ($1, $2)
     ON CONFLICT (invoice_id) DO NOTHING
     RETURNING invoice_id`,
    [invoiceId, orgId],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * Release a previously claimed marker so a future approval can retry. Used
 * only when the actual send fails *after* we claimed — otherwise a transient
 * SMTP failure would permanently suppress the immediate email for that
 * invoice. Best-effort: a failure here is logged and swallowed.
 */
async function releaseImmediateOverrideSent(invoiceId: number): Promise<void> {
  try {
    await pool.query(
      `DELETE FROM finance_override_immediate_sent WHERE invoice_id = $1`,
      [invoiceId],
    );
  } catch (e) {
    console.error(
      "[Finance Override Immediate] Failed to release dedup marker:",
      e,
    );
  }
}

interface BranchRow {
  id: number;
  name: string;
  code: string | null;
  org_id: number | null;
}

/**
 * Task #648: drop any recipient emails belonging to users who have
 * opted out of the finance override digest via
 * `user_notification_prefs.override_digest_email = FALSE`. Operator-
 * configured "extras" (shared mailboxes) are kept because they aren't
 * tied to a specific `auth_users` row.
 *
 * Returns the filtered list in the original input order (case-
 * preserved). Resolution is case-insensitive on email. Best-effort:
 * any unexpected failure falls back to the unfiltered list so a
 * malformed prefs table can't silently silence the digest.
 */
export async function filterOutOverrideDigestOptOuts(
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
          AND p.override_digest_email = FALSE`,
      [lower],
    );
  } catch {
    return emails;
  }
  if (r.rows.length === 0) return emails;
  const optedOut = new Set(r.rows.map(row => row.email));
  return emails.filter(e => !optedOut.has(e.trim().toLowerCase()));
}

async function listActiveBranches(): Promise<BranchRow[]> {
  const tbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='auth_branches'
  `);
  if (tbl.rows.length === 0) return [];
  const orgCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
     WHERE table_name='auth_branches' AND column_name='org_id'
  `);
  const hasOrg = orgCol.rows.length > 0;
  const r = hasOrg
    ? await db.execute(sql`
        SELECT id, name, code, org_id
          FROM auth_branches
         WHERE is_active = true
         ORDER BY id
      `)
    : await db.execute(sql`
        SELECT id, name, code, NULL::int AS org_id
          FROM auth_branches
         WHERE is_active = true
         ORDER BY id
      `);
  return r.rows.map(row => {
    const r = row as {
      id: number;
      name: string;
      code: string | null;
      org_id: number | null;
    };
    return {
      id: Number(r.id),
      name: r.name,
      code: r.code,
      org_id: r.org_id == null ? null : Number(r.org_id),
    };
  });
}

interface OverrideUserRow {
  user_id: number | null;
  user_name: string;
  override_count: number;
  total_amount: number;
}

export interface OverrideInvoiceRow {
  id: number;
  system_reference: string | null;
  invoice_number: string | null;
  invoice_date: Date | null;
  supplier_code: string | null;
  supplier_name: string | null;
  branch_id: number | null;
  branch_name: string | null;
  total_amount: number;
  breach_value: number;
  match_status: string | null;
  override_at: Date | null;
  override_by_name: string | null;
  override_reason: string | null;
}

function deriveBreachValue(matchResult: any): number {
  const headerBreach = Math.abs(Number(matchResult?.header?.breach || 0));
  let lineBreachTotal = 0;
  if (Array.isArray(matchResult?.lines)) {
    for (const ln of matchResult.lines) {
      if (Array.isArray(ln?.checks)) {
        for (const c of ln.checks) {
          if (c && !c.passed && c.breach != null) {
            lineBreachTotal += Math.abs(Number(c.breach) || 0);
          }
        }
      }
    }
  }
  return headerBreach > 0 ? headerBreach : lineBreachTotal;
}

interface BranchOverrideStats {
  totalOverrides: number;
  totalAmount: number;
  byUser: OverrideUserRow[];
  invoices: OverrideInvoiceRow[];
  windowFrom: Date;
  windowTo: Date;
}

export async function collectBranchOverrides(
  branchId: number,
  orgId: number | null,
  windowFrom: Date,
  windowTo: Date,
): Promise<BranchOverrideStats> {
  // Tenant isolation: when the branch belongs to a known org we constrain
  // both the invoices and the joined user records to that org. For legacy
  // single-tenant installs where `auth_branches.org_id` is NULL we fall
  // back to "no org filter" so the digest still produces output, mirroring
  // how the rest of the app treats NULL org_id.
  const orgClauseInv = orgId == null ? "" : "AND pi.org_id = $4";
  const orgClauseUsr = orgId == null ? "" : "AND (u.org_id IS NULL OR u.org_id = $4)";
  const params: any[] = [branchId, windowFrom.toISOString(), windowTo.toISOString()];
  if (orgId != null) params.push(orgId);
  const r = await pool.query(
    `SELECT pi.override_by AS user_id,
            COALESCE(u.full_name, u.username, 'User #' || pi.override_by::text) AS user_name,
            COUNT(*)::int AS override_count,
            COALESCE(SUM(pi.total_amount), 0)::float8 AS total_amount
       FROM fin_purchase_invoices pi
       LEFT JOIN auth_users u ON u.id = pi.override_by ${orgClauseUsr}
      WHERE pi.deleted_at IS NULL
        AND pi.match_overridden = true
        AND pi.override_by IS NOT NULL
        AND pi.branch_id = $1
        AND pi.override_at >= $2
        AND pi.override_at <  $3
        ${orgClauseInv}
      GROUP BY pi.override_by, u.full_name, u.username
      ORDER BY override_count DESC, total_amount DESC`,
    params,
  );
  const byUser: OverrideUserRow[] = r.rows.map((row: any) => ({
    user_id: row.user_id == null ? null : Number(row.user_id),
    user_name: String(row.user_name),
    override_count: Number(row.override_count) || 0,
    total_amount: Number(row.total_amount) || 0,
  }));
  // Pull per-invoice rows for the CSV attachment / detail listing. Same
  // tenant-isolation rules as the aggregate query above. We pull every
  // overridden invoice (including ones with `override_by IS NULL`, which the
  // by-approver aggregate intentionally excludes) so the email summary,
  // attachment, and the on-demand override-history export agree on what
  // counts as "an override this week".
  const invR = await pool.query(
    `SELECT pi.id,
            pi.system_reference,
            pi.invoice_number,
            pi.invoice_date,
            pi.total_amount,
            pi.match_status,
            pi.match_result,
            pi.override_at,
            pi.override_reason,
            pi.branch_id,
            s.supplier_name,
            s.supplier_code,
            b.name AS branch_name,
            COALESCE(u.full_name, u.username) AS override_by_name
       FROM fin_purchase_invoices pi
       JOIN fin_suppliers s ON s.id = pi.supplier_id
       LEFT JOIN auth_branches b ON b.id = pi.branch_id
       LEFT JOIN auth_users u ON u.id = pi.override_by ${orgClauseUsr}
      WHERE pi.deleted_at IS NULL
        AND pi.match_overridden = true
        AND pi.branch_id = $1
        AND pi.override_at >= $2
        AND pi.override_at <  $3
        ${orgClauseInv}
      ORDER BY pi.override_at ASC`,
    params,
  );
  const invoices: OverrideInvoiceRow[] = invR.rows.map((row: any) => ({
    id: Number(row.id),
    system_reference: row.system_reference ?? null,
    invoice_number: row.invoice_number ?? null,
    invoice_date: row.invoice_date ? new Date(row.invoice_date) : null,
    supplier_code: row.supplier_code ?? null,
    supplier_name: row.supplier_name ?? null,
    branch_id: row.branch_id == null ? null : Number(row.branch_id),
    branch_name: row.branch_name ?? null,
    total_amount: Number(row.total_amount) || 0,
    breach_value: deriveBreachValue(row.match_result),
    match_status: row.match_status ?? null,
    override_at: row.override_at ? new Date(row.override_at) : null,
    override_by_name: row.override_by_name ?? null,
    override_reason: row.override_reason ?? null,
  }));
  // Derive totals from the invoice list so the email summary, the digest_log
  // bookkeeping, and the attached CSV always count the same set of rows.
  const totalOverrides = invoices.length;
  const totalAmount = invoices.reduce((a, inv) => a + (inv.total_amount || 0), 0);
  return { totalOverrides, totalAmount, byUser, invoices, windowFrom, windowTo };
}

/**
 * Default cap (2 MB) on the inline CSV attachment. A pack larger than this is
 * uploaded to object storage and the email links to a signed download URL
 * instead, so we never push a multi-MB attachment that could trip SMTP size
 * limits and get silently dropped by the recipient's mail server.
 */
export const DEFAULT_ATTACH_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Resolve the inline-attachment size cap (bytes) from
 * `FINANCE_OVERRIDE_DIGEST_ATTACH_MAX_BYTES`. Falls back to the 2 MB default
 * for unset / non-numeric / non-positive values.
 */
export function getOverridePackAttachMaxBytes(): number {
  const raw = process.env["FINANCE_OVERRIDE_DIGEST_ATTACH_MAX_BYTES"];
  if (raw == null || raw === "") return DEFAULT_ATTACH_MAX_BYTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_ATTACH_MAX_BYTES;
  return Math.floor(n);
}

/** Byte length of the CSV as it will actually be sent (UTF-8). */
export function overridePackByteLength(csv: string): number {
  return Buffer.byteLength(csv, "utf8");
}

export type OverridePackDeliveryMode = "inline" | "link";

/**
 * How the weekly override CSV pack reached the recipient: attached inline, or
 * replaced by a signed download link because it exceeded the size cap.
 */
export interface OverridePackDelivery {
  mode: OverridePackDeliveryMode;
  /** Signed download URL — set only when `mode === "link"`. */
  downloadUrl?: string;
  /** ISO expiry of `downloadUrl` — set only when `mode === "link"`. */
  expiresAt?: string;
  /** Size of the CSV in bytes (best-effort, used for the human-readable note). */
  sizeBytes?: number;
}

/** Human-readable byte size for the email body, e.g. "3.4 MB". */
function fmtBytes(n?: number): string {
  if (!n || !Number.isFinite(n)) return "";
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} bytes`;
}

/** Format a signed-URL expiry (ISO) as "YYYY-MM-DD HH:MM UTC" for the body. */
function fmtExpiry(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Build a CSV (with UTF-8 BOM) of the prior week's overridden invoices for a
 * branch. Mirrors the column order used by the manual override-history CSV
 * export so finance can use the same review workflow regardless of source.
 *
 * The first column is prefixed with `'` if it begins with a CSV-formula
 * trigger (`= + - @` or whitespace tabs/CR) to neutralise spreadsheet
 * formula injection — same posture as the on-demand export endpoint.
 */
export function buildOverrideCsv(invoices: OverrideInvoiceRow[]): string {
  const headers = [
    "Invoice Reference",
    "Invoice Number",
    "Supplier Code",
    "Supplier",
    "Branch",
    "Invoice Date",
    "Invoice Total",
    "Breach Value",
    "Match Status",
    "Approver",
    "Overridden At",
    "Override Reason",
  ];
  const escape = (v: unknown): string => {
    if (v == null) return "";
    let s = String(v);
    if (s.length > 0 && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [headers.join(",")];
  for (const inv of invoices) {
    lines.push([
      inv.system_reference,
      inv.invoice_number,
      inv.supplier_code,
      inv.supplier_name,
      inv.branch_name || (inv.branch_id ? `#${inv.branch_id}` : ""),
      inv.invoice_date ? inv.invoice_date.toISOString().slice(0, 10) : "",
      inv.total_amount != null ? Number(inv.total_amount).toFixed(2) : "",
      inv.breach_value != null ? Number(inv.breach_value).toFixed(2) : "",
      inv.match_status,
      inv.override_by_name,
      inv.override_at ? inv.override_at.toISOString() : "",
      inv.override_reason,
    ].map(escape).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

export function buildCsvFilename(branch: { code: string | null; id: number }, fromIso: string, toIso: string): string {
  const tag = (branch.code || `branch-${branch.id}`).replace(/[^A-Za-z0-9_.-]+/g, "-");
  return `override-audit-${tag}-${fromIso}-to-${toIso}.csv`;
}

/**
 * Resolve email recipients for a branch's weekly override digest.
 *
 * Tenant isolation rules:
 *  - Caller passes the branch's `orgId`. When non-null, every join is
 *    constrained so users and role assignments outside that org are never
 *    selected.
 *  - When `orgId` is NULL (legacy single-tenant install) we accept users
 *    with NULL `org_id` only — never users belonging to a known different
 *    org. This means a multi-tenant deployment with a legacy unscoped
 *    branch will simply not pick up any cross-org users.
 *
 * Recipient categories (all unioned, deduped, lowercased):
 *  - Legacy `auth_users.role` admins or finance leads in the same org
 *  - RBAC org admins (`super_admin`, `hospital_admin`, `org_admin`,
 *    `admin`) in the same org via `user_roles -> roles`
 *  - RBAC finance leads (`finance_manager`, `cfo`, `accounts_executive`)
 *    in the same org whose role assignment is org-wide
 *    (`user_roles.branch_id IS NULL`) or specifically scoped to this
 *    branch
 */
export async function getFinanceLeadEmails(
  branchId: number,
  orgId: number | null,
): Promise<string[]> {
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
  // Use `pool.query` with text-array casts so PG sees a real array on the
  // right side of `ANY(...)` (drizzle's `sql` template would inline JS arrays
  // as a row constructor instead).
  const orgClauseU = orgId == null ? "u.org_id IS NULL" : "u.org_id = $2";
  const orgClauseR = orgId == null ? "r.org_id IS NULL" : "r.org_id = $2";
  const orgClauseUr = orgId == null ? "ur.org_id IS NULL" : "ur.org_id = $2";

  // Legacy auth_users.role column: org admins + finance leads in the
  // caller's org receive.
  const roleCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
     WHERE table_name='auth_users' AND column_name='role'
  `);
  if (roleCol.rows.length > 0) {
    const adminKeys = [
      ...ORG_ADMIN_ROLE_KEYS,
      ...FINANCE_LEAD_ROLE_KEYS,
    ];
    const params: any[] = [adminKeys];
    if (orgId != null) params.push(orgId);
    const r = await pool.query(
      `SELECT DISTINCT u.email
         FROM auth_users u
        WHERE u.is_active = true
          AND u.email IS NOT NULL AND u.email <> ''
          AND u.role = ANY($1::text[])
          AND ${orgClauseU}`,
      params,
    );
    for (const row of r.rows) {
      const e = (row as { email: string }).email;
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
    // Org admins via RBAC (no branch restriction, but org-scoped)
    const orgKeys = [...ORG_ADMIN_ROLE_KEYS];
    const params1: any[] = [orgKeys];
    if (orgId != null) params1.push(orgId);
    const r1 = await pool.query(
      `SELECT DISTINCT u.email
         FROM auth_users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
         JOIN roles r ON r.id = ur.role_id
        WHERE u.is_active = true
          AND u.email IS NOT NULL AND u.email <> ''
          AND r.role_key = ANY($1::text[])
          AND ${orgClauseU}
          AND ${orgClauseUr}
          AND ${orgClauseR}`,
      params1,
    );
    for (const row of r1.rows) {
      const e = (row as { email: string }).email;
      if (e) emails.add(e.trim().toLowerCase());
    }
    // Finance leads via RBAC: org-scoped, and either org-wide
    // (branch_id IS NULL) or assigned to this specific branch.
    const finKeys = [...FINANCE_LEAD_ROLE_KEYS];
    const params2: any[] = [finKeys];
    let nextParam = 2;
    let orgClauseU2 = "u.org_id IS NULL";
    let orgClauseR2 = "r.org_id IS NULL";
    let orgClauseUr2 = "ur.org_id IS NULL";
    if (orgId != null) {
      params2.push(orgId);
      orgClauseU2 = `u.org_id = $${nextParam}`;
      orgClauseR2 = `r.org_id = $${nextParam}`;
      orgClauseUr2 = `ur.org_id = $${nextParam}`;
      nextParam += 1;
    }
    params2.push(branchId);
    const branchParam = `$${nextParam}`;
    const r2 = await pool.query(
      `SELECT DISTINCT u.email
         FROM auth_users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = true
         JOIN roles r ON r.id = ur.role_id
        WHERE u.is_active = true
          AND u.email IS NOT NULL AND u.email <> ''
          AND r.role_key = ANY($1::text[])
          AND ${orgClauseU2}
          AND ${orgClauseUr2}
          AND ${orgClauseR2}
          AND (ur.branch_id IS NULL OR ur.branch_id = ${branchParam})`,
      params2,
    );
    for (const row of r2.rows) {
      const e = (row as { email: string }).email;
      if (e) emails.add(e.trim().toLowerCase());
    }
  }

  return [...emails].sort();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtAmount(n: number): string {
  return n.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function buildApprovalsUrl(branch: BranchRow, fromIso: string, toIso: string): string {
  const base = process.env["FINANCE_APPROVALS_URL"] || "/finance/payables/approvals";
  const sep = base.includes("?") ? "&" : "?";
  const params = new URLSearchParams({
    match_overridden: "true",
    branch_id: String(branch.id),
    from_date: fromIso,
    to_date: toIso,
  });
  return `${base}${sep}${params.toString()}`;
}

export interface BranchDigestRender {
  subject: string;
  text: string;
  html: string;
}

export function renderBranchDigest(
  branch: BranchRow,
  stats: BranchOverrideStats,
  delivery: OverridePackDelivery = { mode: "inline" },
): BranchDigestRender {
  const fromIso = fmtDate(stats.windowFrom);
  const toExclusive = new Date(stats.windowTo.getTime() - 1);
  const toIso = fmtDate(toExclusive);
  const link = buildApprovalsUrl(branch, fromIso, toIso);
  const subject =
    `[HIMS] ${branch.name}: ${stats.totalOverrides} three-way-match override` +
    `${stats.totalOverrides === 1 ? "" : "s"} this week`;

  const top = stats.byUser.slice(0, 5);
  const textLines = [
    `Three-way match overrides for ${branch.name} (${fromIso} to ${toIso}):`,
    ``,
    `  Total overrides:        ${stats.totalOverrides}`,
    `  Total invoice value:    ${fmtAmount(stats.totalAmount)}`,
    ``,
    `Top approvers:`,
    ...(top.length === 0
      ? [`  (none)`]
      : top.map(
          u =>
            `  - ${u.user_name}: ${u.override_count} override${u.override_count === 1 ? "" : "s"}` +
            ` (${fmtAmount(u.total_amount)})`,
        )),
    ``,
    `Open the filtered approvals view: ${link}`,
    ``,
    ...(delivery.mode === "link"
      ? [
          `This week's override pack${
            delivery.sizeBytes ? ` (${fmtBytes(delivery.sizeBytes)})` : ""
          } was too large to attach, so it has been`,
          `uploaded for secure download instead:`,
          `  ${delivery.downloadUrl ?? ""}`,
          ...(delivery.expiresAt
            ? [`This download link expires ${fmtExpiry(delivery.expiresAt)}.`]
            : []),
        ]
      : [
          `A CSV listing every overridden invoice from the past week is attached to`,
          `this email for finance/audit review.`,
        ]),
  ];

  const topRows = top
    .map(
      u =>
        `<tr><td style="padding:4px 8px;border-bottom:1px solid #E5E7EB">${escapeHtml(u.user_name)}</td>` +
        `<td style="padding:4px 8px;border-bottom:1px solid #E5E7EB;text-align:right">${u.override_count}</td>` +
        `<td style="padding:4px 8px;border-bottom:1px solid #E5E7EB;text-align:right">${escapeHtml(fmtAmount(u.total_amount))}</td></tr>`,
    )
    .join("");

  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px">${escapeHtml(branch.name)}: weekly three-way-match override digest</h2>
    <p style="color:#6B7280;margin:0 0 16px 0;font-size:13px">Week ${escapeHtml(fromIso)} &mdash; ${escapeHtml(toIso)}</p>
    <table style="border-collapse:collapse;margin-bottom:16px">
      <tr><td style="padding:4px 8px;color:#6B7280">Total overrides</td><td style="padding:4px 8px;font-weight:600">${stats.totalOverrides}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Total invoice value</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(fmtAmount(stats.totalAmount))}</td></tr>
    </table>
    <h3 style="margin:16px 0 8px 0;font-size:14px">Top approvers</h3>
    ${
      top.length === 0
        ? `<p style="color:#6B7280;margin:0">(no overrides this week)</p>`
        : `<table style="border-collapse:collapse;width:100%">
             <thead><tr>
               <th style="text-align:left;padding:4px 8px;border-bottom:2px solid #111;font-size:12px">User</th>
               <th style="text-align:right;padding:4px 8px;border-bottom:2px solid #111;font-size:12px">Overrides</th>
               <th style="text-align:right;padding:4px 8px;border-bottom:2px solid #111;font-size:12px">Invoice value</th>
             </tr></thead>
             <tbody>${topRows}</tbody>
           </table>`
    }
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the filtered approvals view &rarr;</a></p>
    ${
      delivery.mode === "link"
        ? `<p style="color:#374151;margin:8px 0 0 0;font-size:12px">This week's override pack${
            delivery.sizeBytes ? ` (${escapeHtml(fmtBytes(delivery.sizeBytes))})` : ""
          } was too large to attach, so it has been uploaded for secure download instead.</p>
    <p style="margin:8px 0 0 0;font-size:12px"><a href="${escapeHtml(delivery.downloadUrl ?? "")}" style="color:#2563EB">Download the override audit pack (CSV) &darr;</a></p>${
      delivery.expiresAt
        ? `\n    <p style="color:#9CA3AF;margin:4px 0 0 0;font-size:11px">This download link expires ${escapeHtml(fmtExpiry(delivery.expiresAt))}.</p>`
        : ""
    }`
        : `<p style="color:#374151;margin:8px 0 0 0;font-size:12px">A CSV listing every overridden invoice from the past week is attached for finance and audit review.</p>`
    }
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">You are receiving this because you are a finance lead or organisation admin for ${escapeHtml(branch.name)}.</p>
  </div>`;

  return { subject, text: textLines.join("\n"), html };
}

export type BranchDigestStatus =
  | "sent"
  | "skipped_no_overrides"
  | "skipped_no_recipients"
  | "skipped_user_opted_out"
  | "skipped_already_sent"
  | "skipped_email_disabled"
  | "send_failed";

export interface BranchDigestResult {
  branchId: number;
  branchName: string;
  status: BranchDigestStatus;
  overrideCount: number;
  totalAmount: number;
  recipientCount: number;
  /** How the audit pack was delivered. Only meaningful when `status === "sent"`. */
  deliveryMode?: OverridePackDeliveryMode;
}


  /**
   * Wire shape returned by `listFinanceOverrideDigestLog` and the matching
   * admin/finance API endpoint. One row per past digest send (or skip)
   * recorded in `finance_override_digest_log`.
   */
  export interface FinanceOverrideDigestLogEntry {
    branchId: number;
    branchName: string | null;
    branchCode: string | null;
    periodId: string;
    status: string;
    overrideCount: number;
    totalAmount: number;
    recipientCount: number;
    /** "inline" or "link" — how the audit pack was delivered for this send. */
    deliveryMode: string;
    sentAt: string;
  }

  export interface ListFinanceOverrideDigestLogOpts {
    /** Caller's org_id; rows from other orgs are excluded via branch join. */
    orgId: number | null;
    /** Branch ids the caller is allowed to see. `null` means no branch filter. */
    branchScope: number[] | null;
    /** Optional explicit branch filter; must already be inside `branchScope`. */
    branchId?: number | null;
    /** ISO date strings (inclusive of both ends) on the `sent_at` column. */
    fromDate?: string | null;
    toDate?: string | null;
    /** 1..200, default 50. */
    limit?: number;
  }

  /**
   * Read-only list of past per-branch override digest sends, newest first.
   *
   * Tenant isolation:
   *  - `orgId` (when non-null) constrains the joined `auth_branches` row to
   *    the caller's org. Hard-deleted branches (LEFT JOIN miss) are still
   *    surfaced so historical entries do not vanish.
   *  - `branchScope` (when non-null) further narrows to the caller's allowed
   *    branches. Empty array → no rows. NULL → unrestricted.
   *  - `branchId` is an explicit user-chosen filter and must already be
   *    inside the caller's branch scope (the route validates this before
   *    calling here).
   */
  export async function listFinanceOverrideDigestLog(
    opts: ListFinanceOverrideDigestLogOpts,
  ): Promise<FinanceOverrideDigestLogEntry[]> {
    await ensureLogTable();
    const safeLimit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 200);

    // Detect whether `auth_branches.org_id` exists so we keep behaving
    // sensibly on legacy single-tenant installs (mirrors `listActiveBranches`).
    const tbl = await db.execute(sql`
      SELECT 1 FROM information_schema.tables WHERE table_name='auth_branches'
    `);
    const hasBranches = tbl.rows.length > 0;
    const orgCol = hasBranches
      ? await db.execute(sql`
          SELECT 1 FROM information_schema.columns
           WHERE table_name='auth_branches' AND column_name='org_id'
        `)
      : { rows: [] as unknown[] };
    const hasOrg = orgCol.rows.length > 0;

    const params: any[] = [];
    let p = 1;
    let q = `SELECT l.branch_id, l.period_id, l.override_count, l.total_amount,
                    l.recipient_count, l.status, l.delivery_mode, l.sent_at,
                    ${hasBranches ? "b.name AS branch_name, b.code AS branch_code" : "NULL::text AS branch_name, NULL::text AS branch_code"}
               FROM finance_override_digest_log l`;
    if (hasBranches) {
      q += ` LEFT JOIN auth_branches b ON b.id = l.branch_id`;
    }
    q += ` WHERE 1=1`;
    if (hasBranches && hasOrg && opts.orgId != null) {
      // Allow rows whose branch is in the caller's org, plus rows where the
      // branch row has been hard-deleted (b.id IS NULL) so historical entries
      // do not vanish silently after a branch is removed.
      params.push(opts.orgId);
      q += ` AND (b.org_id = $${p++} OR b.id IS NULL)`;
    }
    if (opts.branchScope !== null) {
      if (opts.branchScope.length === 0) {
        // Caller has explicit empty scope → no rows.
        q += ` AND FALSE`;
      } else {
        const placeholders = opts.branchScope.map(() => `$${p++}`);
        params.push(...opts.branchScope);
        q += ` AND l.branch_id = ANY(ARRAY[${placeholders.join(",")}]::int[])`;
      }
    }
    if (opts.branchId != null) {
      params.push(opts.branchId);
      q += ` AND l.branch_id = $${p++}`;
    }
    if (opts.fromDate) {
      params.push(opts.fromDate);
      q += ` AND l.sent_at >= $${p++}::date`;
    }
    if (opts.toDate) {
      params.push(opts.toDate);
      q += ` AND l.sent_at < ($${p++}::date + INTERVAL '1 day')`;
    }
    q += ` ORDER BY l.sent_at DESC LIMIT ${safeLimit}`;

    const r = await pool.query(q, params);
    return r.rows.map((row: any) => ({
      branchId: Number(row.branch_id),
      branchName: row.branch_name ?? null,
      branchCode: row.branch_code ?? null,
      periodId: String(row.period_id),
      status: String(row.status),
      overrideCount: Number(row.override_count) || 0,
      totalAmount: Number(row.total_amount) || 0,
      recipientCount: Number(row.recipient_count) || 0,
      deliveryMode: row.delivery_mode ? String(row.delivery_mode) : "inline",
      sentAt:
        row.sent_at instanceof Date
          ? row.sent_at.toISOString()
          : String(row.sent_at),
    }));
  }

  /**
   * Wire shape for the "most recent send per branch" summary surfaced on the
   * Override Digest settings tab. One row per branch, carrying the latest
   * actual email delivery (status = 'sent') for that branch.
   */
  export interface RecentBranchDigestSend {
    branchId: number;
    branchName: string | null;
    branchCode: string | null;
    sentAt: string;
    recipientCount: number;
    overrideCount: number;
  }

  export interface ListRecentFinanceOverrideDigestSendsOpts {
    /** Caller's org_id; rows from other orgs are excluded via branch join. */
    orgId: number | null;
    /** Branch ids the caller may see. `null` means no branch filter. */
    branchScope: number[] | null;
    /** 1..200, default 50. */
    limit?: number;
  }

  /**
   * Return the most recent *actual send* (status = 'sent') per branch, newest
   * first. Skipped runs ("no overrides", "already sent", etc.) are excluded so
   * the "Last sent" section reflects emails that genuinely went out.
   *
   * Tenant isolation mirrors `listFinanceOverrideDigestLog`: org-scoped via the
   * `auth_branches` join (hard-deleted branches still surfaced) and further
   * narrowed to the caller's `branchScope`.
   */
  export async function listRecentFinanceOverrideDigestSendsPerBranch(
    opts: ListRecentFinanceOverrideDigestSendsOpts,
  ): Promise<RecentBranchDigestSend[]> {
    await ensureLogTable();
    const safeLimit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 200);

    const tbl = await db.execute(sql`
      SELECT 1 FROM information_schema.tables WHERE table_name='auth_branches'
    `);
    const hasBranches = tbl.rows.length > 0;
    const orgCol = hasBranches
      ? await db.execute(sql`
          SELECT 1 FROM information_schema.columns
           WHERE table_name='auth_branches' AND column_name='org_id'
        `)
      : { rows: [] as unknown[] };
    const hasOrg = orgCol.rows.length > 0;

    const params: any[] = [];
    let p = 1;
    let q = `SELECT DISTINCT ON (l.branch_id)
                    l.branch_id, l.sent_at, l.recipient_count, l.override_count,
                    ${hasBranches ? "b.name AS branch_name, b.code AS branch_code" : "NULL::text AS branch_name, NULL::text AS branch_code"}
               FROM finance_override_digest_log l`;
    if (hasBranches) {
      q += ` LEFT JOIN auth_branches b ON b.id = l.branch_id`;
    }
    q += ` WHERE l.status = 'sent'`;
    if (hasBranches && hasOrg && opts.orgId != null) {
      params.push(opts.orgId);
      q += ` AND (b.org_id = $${p++} OR b.id IS NULL)`;
    }
    if (opts.branchScope !== null) {
      if (opts.branchScope.length === 0) {
        q += ` AND FALSE`;
      } else {
        const placeholders = opts.branchScope.map(() => `$${p++}`);
        params.push(...opts.branchScope);
        q += ` AND l.branch_id = ANY(ARRAY[${placeholders.join(",")}]::int[])`;
      }
    }
    // DISTINCT ON requires the branch_id to lead the ORDER BY; the outer query
    // then re-sorts the de-duplicated rows by recency for display.
    q += ` ORDER BY l.branch_id, l.sent_at DESC`;
    q = `SELECT * FROM (${q}) latest ORDER BY latest.sent_at DESC LIMIT ${safeLimit}`;

    const r = await pool.query(q, params);
    return r.rows.map((row: any) => ({
      branchId: Number(row.branch_id),
      branchName: row.branch_name ?? null,
      branchCode: row.branch_code ?? null,
      sentAt:
        row.sent_at instanceof Date
          ? row.sent_at.toISOString()
          : String(row.sent_at),
      recipientCount: Number(row.recipient_count) || 0,
      overrideCount: Number(row.override_count) || 0,
    }));
  }

  interface RunBranchOpts {
  periodId: string | null;
  windowFrom: Date;
  windowTo: Date;
  force?: boolean;
  /**
   * When `false` (default), a branch with zero overrides for the window is
   * logged as `skipped_no_overrides` and no email is sent. When `true`,
   * finance leads have opted in to receiving the empty "no overrides" pack,
   * so the digest proceeds through recipient resolution and `sendMail`.
   */
  emailEmptyWeeks?: boolean;
}

async function runForBranch(
  branch: BranchRow,
  opts: RunBranchOpts,
): Promise<BranchDigestResult> {
  await ensureLogTable();
  const { periodId, windowFrom, windowTo, force, emailEmptyWeeks } = opts;

  if (periodId && !force) {
    const already = await db.execute(sql`
      SELECT 1 FROM finance_override_digest_log
       WHERE branch_id = ${branch.id} AND period_id = ${periodId}
    `);
    if (already.rows.length > 0) {
      return {
        branchId: branch.id,
        branchName: branch.name,
        status: "skipped_already_sent",
        overrideCount: 0,
        totalAmount: 0,
        recipientCount: 0,
      };
    }
  }

  const stats = await collectBranchOverrides(branch.id, branch.org_id, windowFrom, windowTo);

  if (stats.totalOverrides === 0 && !emailEmptyWeeks) {
    // "No news is good news": finance leads have not opted in to empty-week
    // packs, so short-circuit before recipient resolution / sendMail and
    // record the run for audit instead of mailing a header-only CSV.
    if (periodId) {
      await db.execute(sql`
        INSERT INTO finance_override_digest_log
          (branch_id, period_id, override_count, total_amount, recipient_count, status)
        VALUES (${branch.id}, ${periodId}, 0, 0, 0, 'skipped_no_overrides')
        ON CONFLICT (branch_id, period_id) DO UPDATE SET
          override_count  = EXCLUDED.override_count,
          total_amount    = EXCLUDED.total_amount,
          recipient_count = EXCLUDED.recipient_count,
          status          = EXCLUDED.status,
          sent_at         = NOW()
      `);
    }
    return {
      branchId: branch.id,
      branchName: branch.name,
      status: "skipped_no_overrides",
      overrideCount: 0,
      totalAmount: 0,
      recipientCount: 0,
    };
  }

  // Recipients = role-derived (org-scoped, tenant-safe) UNIONed with the
  // operator-configured extras from the shared alert-digest settings row
  // (`admin_alert_digest_settings.extra_recipients`). Extras are global
  // because the settings row is a singleton — by design, intended for ops
  // mailing lists like ops@company.com, not per-tenant overrides.
  const roleEmails = await getFinanceLeadEmails(branch.id, branch.org_id);
  // Task #648: drop role-derived recipients that have opted out of the
  // weekly finance override digest before merging with the operator-
  // configured extras (extras are shared inboxes and bypass per-user
  // opt-out by design — admins manage them via `excluded_recipients`).
  const filteredRoleEmails = await filterOutOverrideDigestOptOuts(roleEmails);
  const extraEmails = await getDigestExtraRecipients();
  // Admin-managed override-digest recipients for this branch (global
  // "always include" list + this branch's per-branch list). Like the
  // operator-configured extras, these are shared mailboxes and bypass the
  // per-user opt-out by design.
  const configuredEmails = await getConfiguredOverrideRecipientsForBranch(
    branch.id,
  );
  const recipients = [
    ...new Set([...filteredRoleEmails, ...extraEmails, ...configuredEmails]),
  ].sort();
  if (recipients.length === 0) {
    // Task #648: distinguish "everybody who would have received this
    // opted out" from the legacy "nobody is configured" case so the
    // log surfaces why a digest didn't go out. Opt-out-only happens
    // when there *were* role recipients but all were filtered, and no
    // extras are configured to take their place.
    const optOutOnly =
      roleEmails.length > 0 &&
      filteredRoleEmails.length === 0 &&
      extraEmails.length === 0;
    const skipStatus: BranchDigestStatus = optOutOnly
      ? "skipped_user_opted_out"
      : "skipped_no_recipients";
    if (periodId) {
      await db.execute(sql`
        INSERT INTO finance_override_digest_log
          (branch_id, period_id, override_count, total_amount, recipient_count, status)
        VALUES (${branch.id}, ${periodId}, ${stats.totalOverrides}, ${stats.totalAmount}, 0, ${skipStatus})
        ON CONFLICT (branch_id, period_id) DO UPDATE SET
          override_count  = EXCLUDED.override_count,
          total_amount    = EXCLUDED.total_amount,
          recipient_count = EXCLUDED.recipient_count,
          status          = EXCLUDED.status,
          sent_at         = NOW()
      `);
    }
    return {
      branchId: branch.id,
      branchName: branch.name,
      status: skipStatus,
      overrideCount: stats.totalOverrides,
      totalAmount: stats.totalAmount,
      recipientCount: 0,
    };
  }

  if (!isEmailConfigured()) {
    return {
      branchId: branch.id,
      branchName: branch.name,
      status: "skipped_email_disabled",
      overrideCount: stats.totalOverrides,
      totalAmount: stats.totalAmount,
      recipientCount: recipients.length,
    };
  }

  const fromIso = fmtDate(stats.windowFrom);
  const toIso = fmtDate(new Date(stats.windowTo.getTime() - 1));
  const csv = buildOverrideCsv(stats.invoices);
  const csvFilename = buildCsvFilename(branch, fromIso, toIso);
  const sizeBytes = overridePackByteLength(csv);
  const capBytes = getOverridePackAttachMaxBytes();

  // Decide whether to attach the CSV inline or replace it with a signed
  // download link. Over the cap we upload to object storage and link; if
  // storage is unavailable or the upload fails we fall back to an inline
  // attachment (best effort) so the digest still goes out — at worst the
  // recipient's mail server rejects it, which is the pre-existing behaviour.
  let delivery: OverridePackDelivery = { mode: "inline", sizeBytes };
  let attachments: MailAttachment[] | undefined = [
    { filename: csvFilename, content: csv, contentType: "text/csv; charset=utf-8" },
  ];
  if (sizeBytes > capBytes) {
    try {
      const uploaded = await uploadOverridePack(csvFilename, csv);
      if (uploaded) {
        delivery = {
          mode: "link",
          downloadUrl: uploaded.url,
          expiresAt: uploaded.expiresAt,
          sizeBytes,
        };
        attachments = undefined;
      } else {
        console.warn(
          `[Finance Override Digest] Branch ${branch.id} (${branch.name}): override pack ` +
            `${(sizeBytes / 1024 / 1024).toFixed(2)}MB exceeds the ${(capBytes / 1024 / 1024).toFixed(2)}MB ` +
            `cap but object storage is not provisioned — falling back to an inline attachment.`,
        );
      }
    } catch (e) {
      console.error(
        `[Finance Override Digest] Branch ${branch.id} (${branch.name}): failed to upload override ` +
          `pack to object storage; falling back to an inline attachment:`,
        e,
      );
    }
  }

  const { subject, text, html } = renderBranchDigest(branch, stats, delivery);
  const ok = await sendMail({
    to: recipients,
    subject,
    text,
    html,
    attachments,
  });
  if (!ok) {
    return {
      branchId: branch.id,
      branchName: branch.name,
      status: "send_failed",
      overrideCount: stats.totalOverrides,
      totalAmount: stats.totalAmount,
      recipientCount: recipients.length,
    };
  }

  if (periodId) {
    await db.execute(sql`
      INSERT INTO finance_override_digest_log
        (branch_id, period_id, override_count, total_amount, recipient_count, status, delivery_mode)
      VALUES (${branch.id}, ${periodId}, ${stats.totalOverrides}, ${stats.totalAmount}, ${recipients.length}, 'sent', ${delivery.mode})
      ON CONFLICT (branch_id, period_id) DO UPDATE SET
        override_count  = EXCLUDED.override_count,
        total_amount    = EXCLUDED.total_amount,
        recipient_count = EXCLUDED.recipient_count,
        status          = EXCLUDED.status,
        delivery_mode   = EXCLUDED.delivery_mode,
        sent_at         = NOW()
    `);
  }
  return {
    branchId: branch.id,
    branchName: branch.name,
    status: "sent",
    overrideCount: stats.totalOverrides,
    totalAmount: stats.totalAmount,
    recipientCount: recipients.length,
    deliveryMode: delivery.mode,
  };
}

/**
 * Run the digest for every active branch. The lookback window is the previous
 * 7 days ending at `now`. Pass `force: true` to bypass per-branch idempotency
 * (used by manual "send now" triggers).
 *
 * Pass `branchId` to run the digest for a single active branch only — used by
 * the per-row "Resend" action in the Digest History view so finance leads can
 * re-send to one branch after a config fix without re-running the full sweep.
 * When the given `branchId` is not an active branch, an empty result array is
 * returned.
 */
export async function runFinanceOverrideDigest(opts?: {
  now?: Date;
  force?: boolean;
  branchId?: number;
}): Promise<BranchDigestResult[]> {
  const now = opts?.now ?? new Date();
  const settings = await getFinanceOverrideDigestSettings();
  const { periodId } = computeDigestDueState(settings, now);
  const windowTo = now;
  const windowFrom = new Date(windowTo.getTime() - 7 * 24 * 60 * 60 * 1000);
  const allBranches = await listActiveBranches();
  const branches =
    opts?.branchId != null
      ? allBranches.filter(b => b.id === opts.branchId)
      : allBranches;
  const results: BranchDigestResult[] = [];
  for (const b of branches) {
    try {
      const r = await runForBranch(b, {
        // Always carry the real period so the run is recorded in
        // `finance_override_digest_log`. For forced ("send now" / per-branch
        // "Resend") runs the `force` flag bypasses the per-branch idempotency
        // check, and the log INSERTs upsert-update the existing row so the
        // history view refreshes the status / sent timestamp in place.
        periodId,
        windowFrom,
        windowTo,
        force: !!opts?.force,
        emailEmptyWeeks: settings.emailEmptyWeeks,
      });
      results.push(r);
    } catch (e) {
      console.error(
        `[Finance Override Digest] Branch ${b.id} (${b.name}) failed:`,
        e,
      );
      results.push({
        branchId: b.id,
        branchName: b.name,
        status: "send_failed",
        overrideCount: 0,
        totalAmount: 0,
        recipientCount: 0,
      });
    }
  }
  return results;
}

let schedulerStarted = false;
const TICK_INTERVAL_MS = 60 * 1000;

export async function tickFinanceOverrideDigest(
  now: Date = new Date(),
): Promise<BranchDigestResult[] | null> {
  const settings = await getFinanceOverrideDigestSettings();
  if (!settings.enabled) return null;
  const { due, periodId } = computeDigestDueState(settings, now);
  if (!due || !periodId) return null;

  const branches = await listActiveBranches();
  if (branches.length === 0) return [];

  // Only fire when at least one branch has not yet been processed for this
  // period. This avoids one DB hit per branch on every tick of every minute.
  await ensureLogTable();
  const branchIds = branches
    .map(b => Number(b.id))
    .filter(n => Number.isInteger(n));
  const sent = await pool.query(
    `SELECT branch_id FROM finance_override_digest_log
      WHERE period_id = $1
        AND branch_id = ANY($2::int[])`,
    [periodId, branchIds],
  );
  const sentSet = new Set(sent.rows.map(r => Number((r as any).branch_id)));
  const pending = branches.filter(b => !sentSet.has(b.id));
  if (pending.length === 0) return [];

  const windowTo = now;
  const windowFrom = new Date(windowTo.getTime() - 7 * 24 * 60 * 60 * 1000);
  const results: BranchDigestResult[] = [];
  for (const b of pending) {
    try {
      results.push(
        await runForBranch(b, {
          periodId,
          windowFrom,
          windowTo,
          emailEmptyWeeks: settings.emailEmptyWeeks,
        }),
      );
    } catch (e) {
      console.error(
        `[Finance Override Digest] Branch ${b.id} (${b.name}) failed:`,
        e,
      );
    }
  }
  return results;
}

// ─── Immediate (high-value) override email ────────────────────────────────
//
// When a finance override is approved on an AP invoice whose total exceeds
// the configured `immediateEmailThreshold` (Administration → Alert Digest),
// an email is fired *immediately* to the same finance / admin recipients
// that would have received the weekly digest, instead of waiting for the
// scheduled send. The wire-format intentionally mirrors the digest entry
// (invoice ref, supplier, breach summary, reason, approver, total) so
// recipients see consistent context across both channels.

export interface ImmediateOverrideContext {
  orgId: number | null;
  branchId: number | null;
  branchName?: string | null;
  invoiceId: number;
  invoiceRef: string;
  supplierName: string;
  approverName: string;
  overrideReason: string;
  totalAmount: number;
  breachSummary: string[];
  approvedAt?: string | Date | null;
}

export interface ImmediateOverrideResult {
  status:
    | "sent"
    | "skipped_below_threshold"
    | "skipped_threshold_disabled"
    | "skipped_email_disabled"
    | "skipped_no_recipients"
    | "skipped_user_opted_out"
    | "skipped_no_branch"
    | "skipped_already_sent"
    | "send_failed";
  threshold: number;
  recipientCount: number;
}

export function renderImmediateOverrideEmail(
  ctx: ImmediateOverrideContext,
): BranchDigestRender {
  const branchLabel = ctx.branchName ? ` (${ctx.branchName})` : "";
  const subject =
    `[HIMS] High-value AP override: ${ctx.invoiceRef} — ${ctx.supplierName} ` +
    `(${fmtAmount(ctx.totalAmount)})`;
  const breaches = ctx.breachSummary.length === 0
    ? ["(no breach detail captured)"]
    : ctx.breachSummary.slice(0, 10);
  const approvedIso = ctx.approvedAt
    ? new Date(ctx.approvedAt).toISOString().slice(0, 19).replace("T", " ")
    : null;
  const textLines = [
    `A high-value three-way-match override was approved on an AP invoice${branchLabel}.`,
    ``,
    `  Invoice:       ${ctx.invoiceRef}`,
    `  Supplier:      ${ctx.supplierName}`,
    `  Total:         ${fmtAmount(ctx.totalAmount)}`,
    `  Approved by:   ${ctx.approverName}`,
    ...(approvedIso ? [`  Approved at:   ${approvedIso} UTC`] : []),
    `  Reason:        ${ctx.overrideReason || "(not provided)"}`,
    ``,
    `Breach summary:`,
    ...breaches.map(b => `  - ${b}`),
    ``,
    `This email was sent immediately because the invoice total exceeds the configured high-value threshold for finance override notifications. Lower-value overrides continue to roll up in the weekly digest.`,
  ];
  const breachItems = breaches
    .map(
      b =>
        `<li style="margin-bottom:4px">${escapeHtml(b)}</li>`,
    )
    .join("");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <div style="display:inline-block;padding:2px 8px;border-radius:4px;background:#DC2626;color:#fff;font-size:11px;font-weight:600;margin-bottom:8px">HIGH-VALUE OVERRIDE</div>
    <h2 style="margin:0 0 8px 0;font-size:18px">${escapeHtml(`AP invoice ${ctx.invoiceRef} approved with three-way match override`)}</h2>
    <p style="color:#6B7280;margin:0 0 16px 0;font-size:13px">${escapeHtml(ctx.supplierName)}${branchLabel ? ` &middot; ${escapeHtml(ctx.branchName ?? "")}` : ""}</p>
    <table style="border-collapse:collapse;margin-bottom:16px;font-size:13px">
      <tr><td style="padding:4px 8px;color:#6B7280">Total</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(fmtAmount(ctx.totalAmount))}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Approved by</td><td style="padding:4px 8px">${escapeHtml(ctx.approverName)}</td></tr>
      ${approvedIso ? `<tr><td style="padding:4px 8px;color:#6B7280">Approved at</td><td style="padding:4px 8px">${escapeHtml(approvedIso)} UTC</td></tr>` : ""}
      <tr><td style="padding:4px 8px;color:#6B7280;vertical-align:top">Reason</td><td style="padding:4px 8px">${escapeHtml(ctx.overrideReason || "(not provided)")}</td></tr>
    </table>
    <h3 style="margin:16px 0 8px 0;font-size:14px">Breach summary</h3>
    <ul style="padding-left:18px;margin:0 0 16px 0;font-size:13px">${breachItems}</ul>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">This email was sent immediately because the invoice total exceeds the configured high-value threshold for finance override notifications. Lower-value overrides continue to roll up in the weekly digest.</p>
  </div>`;
  return { subject, text: textLines.join("\n"), html };
}

/**
 * Send an immediate email for a single high-value AP override approval.
 *
 * Gated by `admin_alert_digest_settings.immediate_email_threshold`:
 *  - threshold == 0 → immediate path is disabled, returns
 *    `skipped_threshold_disabled`
 *  - total <= threshold → returns `skipped_below_threshold` (the override
 *    will still surface in the weekly digest as before)
 *  - total > threshold → resolves recipients (finance leads + org admins
 *    for the invoice's branch, plus operator-configured extras, minus the
 *    cross-digest excluded list) and sends a single email
 *
 * Recipient resolution and excluded-list filtering reuse the same plumbing
 * as the weekly digest so admins manage one notification surface.
 *
 * Errors and "skipped" outcomes are returned via the result type — never
 * thrown — so callers can fire-and-forget without wrapping in try/catch.
 */
export async function sendImmediateOverrideEmail(
  ctx: ImmediateOverrideContext,
): Promise<ImmediateOverrideResult> {
  // Persist the per-invoice outcome before returning so the override
  // audit/history view can surface whether an immediate email went out, to
  // whom, and when. We skip persisting the two "feature isn't usable at all"
  // states (threshold disabled, SMTP unconfigured) — those are global config
  // conditions, not a per-invoice decision, so the audit row simply shows no
  // immediate-email status for them.
  const done = async (
    result: ImmediateOverrideResult,
    recipients: string[] = [],
  ): Promise<ImmediateOverrideResult> => {
    if (
      result.status !== "skipped_threshold_disabled" &&
      result.status !== "skipped_email_disabled"
    ) {
      try {
        await recordImmediateOverrideEmailLog({
          invoiceId: ctx.invoiceId,
          orgId: ctx.orgId,
          branchId: ctx.branchId,
          status: result.status,
          threshold: result.threshold,
          recipientCount: result.recipientCount,
          recipients,
          totalAmount: Number(ctx.totalAmount) || 0,
        });
      } catch (e) {
        console.error(
          "[Finance Override Immediate] Failed to persist status:",
          e,
        );
      }
    }
    return result;
  };

  let threshold = 0;
  try {
    // Per-org high-value threshold: a 1-lakh override is routine for a
    // tertiary hospital but exceptional for a small clinic, so each org
    // sets its own. Falls back to the global default when the invoice's
    // org has no override configured.
    threshold = await getImmediateOverrideEmailThreshold(ctx.orgId);
  } catch (e) {
    console.error("[Finance Override Immediate] Failed to read threshold:", e);
    return done({ status: "skipped_threshold_disabled", threshold: 0, recipientCount: 0 });
  }
  if (!Number.isFinite(threshold) || threshold <= 0) {
    return done({ status: "skipped_threshold_disabled", threshold: 0, recipientCount: 0 });
  }
  const total = Number(ctx.totalAmount);
  if (!Number.isFinite(total) || total <= threshold) {
    return done({ status: "skipped_below_threshold", threshold, recipientCount: 0 });
  }
  if (!isEmailConfigured()) {
    return done({ status: "skipped_email_disabled", threshold, recipientCount: 0 });
  }
  if (ctx.branchId == null) {
    // Without a branch we have no way to resolve branch-scoped finance
    // leads; org admins still want to know but the digest path is
    // strictly per-branch so we treat this as a skip rather than fan
    // out to every admin.
    return done({ status: "skipped_no_branch", threshold, recipientCount: 0 });
  }

  let roleEmails: string[] = [];
  try {
    roleEmails = await getFinanceLeadEmails(ctx.branchId, ctx.orgId);
  } catch (e) {
    console.error("[Finance Override Immediate] Failed to resolve recipients:", e);
    return done({ status: "send_failed", threshold, recipientCount: 0 });
  }
  // Task #648: per-user opt-out applies to the immediate high-value
  // email too — users who muted the override digest shouldn't receive
  // either flavour of override notification. Remember the pre-filter
  // role count so we can surface `skipped_user_opted_out` distinctly
  // from "no one is configured" below.
  const originalRoleEmailCount = roleEmails.length;
  try {
    roleEmails = await filterOutOverrideDigestOptOuts(roleEmails);
  } catch {
    /* fall through with unfiltered list */
  }
  const allRoleEmailsOptedOut =
    originalRoleEmailCount > 0 && roleEmails.length === 0;
  let extraEmails: string[] = [];
  try {
    extraEmails = await getDigestExtraRecipients();
  } catch {
    extraEmails = [];
  }
  // Admin-managed override-digest recipients for this branch (global
  // "always include" + this branch's per-branch list). Same treatment as
  // the operator-configured extras: shared mailboxes that bypass per-user
  // opt-out but are still subject to the cross-digest excluded list below.
  let configuredEmails: string[] = [];
  try {
    configuredEmails = await getConfiguredOverrideRecipientsForBranch(
      ctx.branchId,
    );
  } catch {
    configuredEmails = [];
  }
  let excluded: Set<string> = new Set();
  try {
    excluded = new Set((await getDigestExcludedRecipients()).map(e => e.toLowerCase()));
  } catch {
    excluded = new Set();
  }
  const recipients = [
    ...new Set(
      [...roleEmails, ...extraEmails, ...configuredEmails]
        .map(e => e.toLowerCase())
        .filter(e => !excluded.has(e)),
    ),
  ].sort();
  if (recipients.length === 0) {
    // Task #648: differentiate the opt-out-only case so dashboards can
    // tell "all eligible humans muted this" from "nobody was configured".
    if (
      allRoleEmailsOptedOut &&
      extraEmails.length === 0 &&
      configuredEmails.length === 0
    ) {
      return done({ status: "skipped_user_opted_out", threshold, recipientCount: 0 });
    }
    return done({ status: "skipped_no_recipients", threshold, recipientCount: 0 });
  }
  // De-dup: only the first approval that overrides this invoice fires the
  // immediate email. Re-approving the same override (edit + re-submit, or any
  // future code path that re-enters the approval block) finds the marker
  // already present and skips. The atomic INSERT … ON CONFLICT means two
  // concurrent approvals can never both claim it, so only one sends.
  let claimed = false;
  try {
    claimed = await claimImmediateOverrideSent(ctx.invoiceId, ctx.orgId);
  } catch (e) {
    console.error("[Finance Override Immediate] Failed to claim dedup marker:", e);
    return { status: "send_failed", threshold, recipientCount: recipients.length };
  }
  if (!claimed) {
    return { status: "skipped_already_sent", threshold, recipientCount: recipients.length };
  }
  const { subject, text, html } = renderImmediateOverrideEmail(ctx);
  let ok = false;
  try {
    ok = await sendMail({ to: recipients, subject, text, html });
  } catch (e) {
    console.error("[Finance Override Immediate] sendMail threw:", e);
    // Send genuinely failed — release the marker so a later approval can
    // retry rather than the invoice being permanently muted.
    await releaseImmediateOverrideSent(ctx.invoiceId);
    return done({ status: "send_failed", threshold, recipientCount: recipients.length }, recipients);
  }
  if (!ok) {
    await releaseImmediateOverrideSent(ctx.invoiceId);
    return done({ status: "send_failed", threshold, recipientCount: recipients.length }, recipients);
  }
  return done({ status: "sent", threshold, recipientCount: recipients.length }, recipients);
}

export function startFinanceOverrideDigestScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const tick = async () => {
    try {
      const r = await tickFinanceOverrideDigest();
      if (!r || r.length === 0) return;
      const sent = r.filter(x => x.status === "sent").length;
      if (sent > 0) {
        const total = r.reduce((a, x) => a + x.overrideCount, 0);
        console.log(
          `[Finance Override Digest] Sent ${sent} branch digest(s); ${total} override(s) reported.`,
        );
      }
      const failed = r.filter(x => x.status === "send_failed");
      if (failed.length > 0) {
        console.warn(
          `[Finance Override Digest] ${failed.length} branch(es) failed to send.`,
        );
      }
    } catch (e) {
      console.error("[Finance Override Digest] Tick failed:", e);
    }
  };

  // First probe shortly after boot so a long-running app catches up if it
  // crossed the trigger time while down.
  setTimeout(() => void tick(), 60 * 1000).unref?.();
  const t = setInterval(() => void tick(), TICK_INTERVAL_MS);
  if (typeof t.unref === "function") t.unref();
}
