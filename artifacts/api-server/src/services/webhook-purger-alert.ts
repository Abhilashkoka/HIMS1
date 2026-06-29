import { randomBytes } from "crypto";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import {
  bootstrapWebhooks,
  getDeliveryBodyPurgeHistory,
  isFilterRescuePurgerDisarmed,
  readFilterRescuePurgeIntervalMs,
  signPayload,
} from "./public-api/webhooks";
import { getSharedViewEventsPurgeHistory } from "./public-api/saved-views";
import {
  buildAdminPurgerDigestUrl,
  getPurgerDigestRecipients,
} from "./webhook-purger-digest";
import {
  getPurgerSnoozeMap,
  type PurgerKey,
} from "./public-api/purger-failure-alerts";

/**
 * Real-time alerting for the webhook purgers.
 *
 * The daily purger digest catches slow-burn problems, but a stuck or
 * crashing purger could go unnoticed for nearly 24 hours before that
 * digest fires. This module evaluates the latest purger tick history
 * every minute (driven from the same scheduler tick as the digest) and
 * fires an email alert when either:
 *
 *   - No successful tick has been recorded for one of the purgers within
 *     the configured "stall" threshold (in minutes), OR
 *   - The N most recent ticks for one of the purgers were all failures.
 *
 * State is persisted in `webhook_purger_alert_state` (one row per purger
 * type). Once a purger is "alerting" we do not re-send the same alert
 * every minute — operators get exactly one alert email per stall
 * incident per purger, and exactly one "recovered" email when the
 * purger ticks successfully again. The same incident can flip back to
 * alerting after recovery, which fires a fresh alert.
 *
 * Settings (threshold, consecutive-failure count, extra recipients,
 * enable flag) live as additional columns on the existing
 * `webhook_purger_digest_settings` singleton row so admins manage all
 * purger observability config from one tab.
 */

export type PurgerType =
  | "delivery_body"
  | "shared_view_events"
  | "filter_rescue";

const PURGER_TYPES: PurgerType[] = [
  "delivery_body",
  "shared_view_events",
  // Task #625 — the filter-rescue events purger (Task #538) joins the
  // stall-watcher pipeline. Unlike the other two purgers it doesn't
  // carry a per-tick history table; we synthesize a tiny tick history
  // from the singleton `webhook_filter_rescue_purge_state` row in
  // `loadFilterRescueRuns` below.
  "filter_rescue",
];

const PURGER_LABELS: Record<PurgerType, string> = {
  delivery_body: "Delivery-body purger",
  shared_view_events: "Shared-view-events purger",
  filter_rescue: "Filter-rescue events purger",
};

const DEFAULT_STALL_MINUTES = 180;
const DEFAULT_CONSECUTIVE_FAILURES = 3;
/**
 * Task #1303 — default retention window for the per-URL webhook
 * delivery log (`webhook_purger_alert_delivery`). The UI only needs
 * the most recent success and most recent error per URL, but with a
 * tick-per-minute scheduler the table accumulates thousands of rows
 * per month per URL. 30 days is enough headroom to debug recent
 * incidents without letting the table grow unbounded.
 */
export const DEFAULT_ALERT_DELIVERY_RETENTION_DAYS = 30;
const MIN_ALERT_DELIVERY_RETENTION_DAYS = 1;
const MAX_ALERT_DELIVERY_RETENTION_DAYS = 365;

let alertColumnsReady: Promise<void> | null = null;
let alertStateTableReady: Promise<void> | null = null;
let alertDeliveryTableReady: Promise<void> | null = null;
let alertHistoryTableReady: Promise<void> | null = null;

/**
 * Per-incident alert/recovery history (Task #511). Each row records a
 * single delivered notification (alert OR recovery) so admins can look
 * back over the past week/month and answer questions like "how often
 * did the delivery-body purger stall?" or "when did the last recovery
 * land?". The current `webhook_purger_alert_state` row only tracks the
 * latest transition, which is enough to drive the UI badge but tells
 * us nothing historical.
 *
 * The history is intentionally append-only and small per-row so we
 * can keep months of incidents without bloating storage.
 */
function ensureAlertHistoryTable(): Promise<void> {
  if (!alertHistoryTableReady) {
    alertHistoryTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_alert_history (
          id                BIGSERIAL PRIMARY KEY,
          purger_type       TEXT NOT NULL,
          kind              TEXT NOT NULL,
          message           TEXT,
          recipients_count  INTEGER NOT NULL DEFAULT 0,
          sent_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS idx_webhook_purger_alert_history_sent_at
          ON webhook_purger_alert_history (sent_at DESC)
      `);
    })().catch((err) => {
      alertHistoryTableReady = null;
      throw err;
    });
  }
  return alertHistoryTableReady;
}

async function recordAlertHistory(
  purgerType: PurgerType,
  kind: "stall" | "consecutive_failures" | "recovery",
  message: string | null,
  recipientsCount: number,
  sentAt: Date,
): Promise<void> {
  try {
    await ensureAlertHistoryTable();
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_history
        (purger_type, kind, message, recipients_count, sent_at)
      VALUES
        (${purgerType}, ${kind}, ${message}, ${recipientsCount},
         ${sentAt.toISOString()}::timestamptz)
    `);
  } catch {
    // Best-effort logging — never let history insert failure mask the
    // actual alert send result.
  }
}

/**
 * Task #1311 — `webhook_purger_alert_history` is append-only (one row
 * per delivered alert/recovery email or webhook). Without retention it
 * grows without bound over years of operation, even though the UI only
 * ever surfaces the most recent ~50 rows. We periodically prune rows
 * older than the configured retention window AND cap the absolute row
 * count so an extremely chatty install (lots of incidents per day)
 * still stays bounded.
 *
 * Both knobs are configurable via env so high-compliance installs can
 * keep more, and noisy installs can keep less:
 *   - WEBHOOK_PURGER_ALERT_HISTORY_RETENTION_DAYS (default 365)
 *   - WEBHOOK_PURGER_ALERT_HISTORY_MAX_ROWS       (default 5000)
 */
export const DEFAULT_ALERT_HISTORY_RETENTION_DAYS = 365;
export const DEFAULT_ALERT_HISTORY_MAX_ROWS = 5000;

/**
 * Task #1317 — in-app bounds for the admin-configurable alert-history
 * retention knobs. The settings row stores NULL when an install has
 * never picked a value (so `pruneOldAlertHistory` falls back to the env
 * defaults); once an admin saves a value it is clamped into these
 * ranges. Retention tops out at 10 years so compliance-heavy installs
 * can keep a long trail; the row cap allows a wide range so chatty and
 * quiet installs alike stay bounded.
 */
const MIN_ALERT_HISTORY_RETENTION_DAYS = 1;
const MAX_ALERT_HISTORY_RETENTION_DAYS = 3650;
const MIN_ALERT_HISTORY_MAX_ROWS = 100;
const MAX_ALERT_HISTORY_MAX_ROWS = 1_000_000;

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function readAlertHistoryRetentionDays(): number {
  return readPositiveInt(
    "WEBHOOK_PURGER_ALERT_HISTORY_RETENTION_DAYS",
    DEFAULT_ALERT_HISTORY_RETENTION_DAYS,
  );
}

function readAlertHistoryMaxRows(): number {
  return readPositiveInt(
    "WEBHOOK_PURGER_ALERT_HISTORY_MAX_ROWS",
    DEFAULT_ALERT_HISTORY_MAX_ROWS,
  );
}

export interface PrunedAlertHistoryStats {
  /** Rows removed because they were older than the retention window. */
  expiredRemoved: number;
  /** Rows removed beyond the absolute row cap (newest kept). */
  overflowRemoved: number;
}

/**
 * Delete alert-history rows older than the configured retention window
 * AND trim the table down to the configured maximum row count. Safe to
 * call from the scheduler tick — best-effort, never throws (a delete
 * failure here must not mask the real alert/recovery dispatch result).
 */
export async function pruneOldAlertHistory(
  now: Date = new Date(),
): Promise<PrunedAlertHistoryStats> {
  const stats: PrunedAlertHistoryStats = {
    expiredRemoved: 0,
    overflowRemoved: 0,
  };
  try {
    await ensureAlertHistoryTable();
    // Task #1317 — prefer the admin-configured knobs on the settings
    // row; `getPurgerAlertSettings` resolves NULL columns to the env
    // defaults so unconfigured installs keep the historical behaviour.
    const settings = await getPurgerAlertSettings();
    const days = settings.historyRetentionDays;
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const expired = await db.execute(sql`
      DELETE FROM webhook_purger_alert_history
       WHERE sent_at < ${cutoff.toISOString()}::timestamptz
    `);
    stats.expiredRemoved = Number(
      (expired as unknown as { rowCount?: number | null }).rowCount ?? 0,
    );

    const maxRows = settings.historyMaxRows;
    const overflow = await db.execute(sql`
      DELETE FROM webhook_purger_alert_history
       WHERE id IN (
         SELECT id FROM webhook_purger_alert_history
          ORDER BY sent_at DESC, id DESC
          OFFSET ${maxRows}
       )
    `);
    stats.overflowRemoved = Number(
      (overflow as unknown as { rowCount?: number | null }).rowCount ?? 0,
    );

    // Task #1318 — persist the outcome so the admin panel can show
    // "Last pruned: X rows on Y". Only record a run that actually
    // removed rows; recording every no-op minute would make the
    // timestamp meaningless ("Last pruned: 0 rows just now").
    if (stats.expiredRemoved > 0 || stats.overflowRemoved > 0) {
      try {
        await ensureAlertColumns();
        await db.execute(sql`
          UPDATE webhook_purger_digest_settings
             SET alert_history_last_pruned_at = ${now.toISOString()}::timestamptz,
                 alert_history_last_expired_removed = ${stats.expiredRemoved},
                 alert_history_last_overflow_removed = ${stats.overflowRemoved}
           WHERE id = 1
        `);
      } catch {
        // Recording the prune outcome is best-effort UI metadata — never
        // let it mask the fact that the actual trim succeeded.
      }
    }
  } catch (e) {
    // Best-effort housekeeping — the next scheduler tick will retry.
    console.error("[Webhook Purger Alert] failed to prune alert history:", e);
  }
  return stats;
}

export interface AlertHistoryPruneStatus {
  /** ISO timestamp of the last prune that removed rows, or null if none. */
  lastPrunedAt: string | null;
  /** Rows removed by the retention-window rule in that last prune. */
  lastExpiredRemoved: number;
  /** Rows removed by the absolute row-cap rule in that last prune. */
  lastOverflowRemoved: number;
  /** Active retention window (days) currently enforced by the purger. */
  retentionDays: number;
  /** Active absolute row cap currently enforced by the purger. */
  maxRows: number;
}

interface PruneStatusRow {
  alert_history_last_pruned_at: string | Date | null;
  alert_history_last_expired_removed: number | string | null;
  alert_history_last_overflow_removed: number | string | null;
}

/**
 * Task #1318 — read the persisted "last prune" metadata plus the active
 * retention knobs so the Purger Alerts panel can show admins when the
 * append-only alert history was last trimmed and why it stops short.
 */
export async function getAlertHistoryPruneStatus(): Promise<AlertHistoryPruneStatus> {
  const retentionDays = readAlertHistoryRetentionDays();
  const maxRows = readAlertHistoryMaxRows();
  try {
    await ensureAlertColumns();
    const r = await db.execute(sql`
      SELECT alert_history_last_pruned_at,
             alert_history_last_expired_removed,
             alert_history_last_overflow_removed
        FROM webhook_purger_digest_settings
       WHERE id = 1
    `);
    const row = (r.rows as unknown as PruneStatusRow[])?.[0];
    if (!row || row.alert_history_last_pruned_at == null) {
      return {
        lastPrunedAt: null,
        lastExpiredRemoved: 0,
        lastOverflowRemoved: 0,
        retentionDays,
        maxRows,
      };
    }
    const at = row.alert_history_last_pruned_at;
    const lastPrunedAt =
      at instanceof Date ? at.toISOString() : new Date(at).toISOString();
    return {
      lastPrunedAt,
      lastExpiredRemoved: Math.max(
        0,
        Number(row.alert_history_last_expired_removed) || 0,
      ),
      lastOverflowRemoved: Math.max(
        0,
        Number(row.alert_history_last_overflow_removed) || 0,
      ),
      retentionDays,
      maxRows,
    };
  } catch {
    // Fall back to the env-derived window even if the persisted columns
    // can't be read — the tooltip still works, just without a timestamp.
    return {
      lastPrunedAt: null,
      lastExpiredRemoved: 0,
      lastOverflowRemoved: 0,
      retentionDays,
      maxRows,
    };
  }
}

export interface PurgerAlertHistoryRow {
  id: number;
  purgerType: PurgerType;
  kind: "stall" | "consecutive_failures" | "recovery";
  message: string | null;
  recipientsCount: number;
  sentAt: string;
}

export interface PurgerAlertHistoryPage {
  rows: PurgerAlertHistoryRow[];
  /** True if more rows exist beyond the returned page. */
  hasMore: boolean;
  limit: number;
  offset: number;
}

interface HistoryRowDb {
  id: number | string;
  purger_type: string;
  kind: string;
  message: string | null;
  recipients_count: number | string;
  sent_at: string | Date;
}

export async function listPurgerAlertHistory(
  opts: {
    limit?: number;
    offset?: number;
    /** Task #1310 — restrict to a single purger (All purgers when omitted). */
    purgerType?: PurgerType;
    /** Task #1310 — inclusive lower bound on sent_at (ISO 8601). */
    from?: string | Date;
    /** Task #1310 — inclusive upper bound on sent_at (ISO 8601). */
    to?: string | Date;
    // Task #1320 — CSV export route opts into a higher per-call cap so a
    // filtered SLA report can include the full retained window (bounded by
    // DEFAULT_ALERT_HISTORY_MAX_ROWS so the response can't OOM). The
    // interactive panel keeps the 200-row cap.
    maxLimit?: number;
  } = {},
): Promise<PurgerAlertHistoryPage> {
  await ensureAlertHistoryTable();
  const cap = Math.max(
    1,
    Math.min(DEFAULT_ALERT_HISTORY_MAX_ROWS, Number(opts.maxLimit) || 200),
  );
  const limit = Math.min(cap, Math.max(1, Number(opts.limit) || 50));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const conds: ReturnType<typeof sql>[] = [];
  if (
    opts.purgerType === "delivery_body" ||
    opts.purgerType === "shared_view_events" ||
    opts.purgerType === "filter_rescue"
  ) {
    conds.push(sql`purger_type = ${opts.purgerType}`);
  }
  const toDate = (v: string | Date | undefined): Date | null => {
    if (v === undefined) return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const fromD = toDate(opts.from);
  const toD = toDate(opts.to);
  if (fromD) conds.push(sql`sent_at >= ${fromD.toISOString()}::timestamptz`);
  if (toD) conds.push(sql`sent_at <= ${toD.toISOString()}::timestamptz`);
  const where =
    conds.length === 0
      ? sql``
      : sql`WHERE ${sql.join(conds, sql` AND `)}`;
  // +1 row to detect hasMore without a separate COUNT(*).
  const r = await db.execute(sql`
    SELECT id, purger_type, kind, message, recipients_count, sent_at
      FROM webhook_purger_alert_history
     ${where}
     ORDER BY sent_at DESC, id DESC
     LIMIT ${limit + 1}
     OFFSET ${offset}
  `);
  const raw = (r.rows as unknown as HistoryRowDb[]) ?? [];
  const hasMore = raw.length > limit;
  const slice = hasMore ? raw.slice(0, limit) : raw;
  const toIso = (v: string | Date): string =>
    v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  const rows: PurgerAlertHistoryRow[] = slice.map((row) => {
    const kind: PurgerAlertHistoryRow["kind"] =
      row.kind === "recovery" || row.kind === "consecutive_failures"
        ? row.kind
        : "stall";
    const purgerType: PurgerType =
      row.purger_type === "shared_view_events" ||
      row.purger_type === "filter_rescue"
        ? row.purger_type
        : "delivery_body";
    return {
      id: Number(row.id),
      purgerType,
      kind,
      message: row.message,
      recipientsCount: Math.max(0, Number(row.recipients_count) || 0),
      sentAt: toIso(row.sent_at),
    };
  });
  return { rows, hasMore, limit, offset };
}

/**
 * Per-URL webhook POST attempt log (Task #1286). The Purger Alerts panel
 * fans out alert/recovery/test transitions to one or more configured
 * webhook URLs. Until now we only counted aggregate sent/failed totals,
 * so a Slack workspace URL that was rotated or a PagerDuty integration
 * key that was deleted would silently drop alerts on the floor for that
 * URL while the other channels kept working. We persist every attempt
 * here so admins can see, per-URL: last successful POST, last error
 * message, last HTTP status code.
 *
 * The table is intentionally append-only and capped at a small history
 * per URL via a periodic prune (see `pruneOldWebhookDeliveries`). The
 * UI only needs the latest success and the latest error per URL, but
 * keeping a few extra rows lets us answer "did this URL ever work?"
 * without losing the last-success row the moment a new error lands.
 */
function ensureAlertDeliveryTable(): Promise<void> {
  if (!alertDeliveryTableReady) {
    alertDeliveryTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_alert_delivery (
          id           BIGSERIAL PRIMARY KEY,
          url          TEXT NOT NULL,
          purger       TEXT NOT NULL,
          kind         TEXT NOT NULL,
          success      BOOLEAN NOT NULL,
          status_code  INTEGER,
          error        TEXT,
          sent_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS idx_webhook_purger_alert_delivery_url_time
          ON webhook_purger_alert_delivery (url, sent_at DESC)
      `);
      // Task #1332 — surface every signed delivery in the audit log so
      // admins can prove "we sent it, signed correctly, on this date"
      // when downstream teams dispute a webhook. We persist the exact
      // `X-HIMS-Signature` header value (`t=<unix>,v1=<hex-hmac>`) we
      // POSTed plus a short snippet of the response body. Both columns
      // are added with `ADD COLUMN IF NOT EXISTS` so existing installs
      // get them without a migration step.
      await db.execute(sql`
        ALTER TABLE webhook_purger_alert_delivery
          ADD COLUMN IF NOT EXISTS signature TEXT
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_alert_delivery
          ADD COLUMN IF NOT EXISTS response_snippet TEXT
      `);
      // Task #1349 — persist the JSON payload we POSTed so admins can
      // "Resend" a failed delivery from the audit log. The original
      // payload (purger label, kind, message, since, dashboardUrl, …)
      // is required to re-POST the same body to the same URL with a
      // fresh signature/timestamp. Stored as TEXT (the exact bytes we
      // serialized) so we can re-send them verbatim without re-running
      // the provider-specific formatter. Added IF NOT EXISTS so older
      // rows simply have NULL and the resend endpoint rejects them
      // with a clear "legacy row, no payload" message.
      await db.execute(sql`
        ALTER TABLE webhook_purger_alert_delivery
          ADD COLUMN IF NOT EXISTS request_body TEXT
      `);
      // Index by sent_at so the audit log can paginate efficiently
      // across all URLs (the per-URL index above only helps the
      // last-success/last-error summary query).
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS idx_webhook_purger_alert_delivery_sent_at
          ON webhook_purger_alert_delivery (sent_at DESC)
      `);
    })().catch((err) => {
      alertDeliveryTableReady = null;
      throw err;
    });
  }
  return alertDeliveryTableReady;
}

/** Settings table is created by `webhook-purger-digest`; we only add
 *  the alert-specific columns here so both modules can co-evolve safely
 *  even if their bootstrap order swaps. */
function ensureAlertColumns(): Promise<void> {
  if (!alertColumnsReady) {
    alertColumnsReady = (async () => {
      // The base table exists thanks to webhook-purger-digest's bootstrap,
      // but in tests / migrations our module may run first — create it
      // lazily here too with the same shape as the digest module to keep
      // the two safe to import in any order.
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
          updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT webhook_purger_digest_settings_singleton CHECK (id = 1)
        )
      `);
      await db.execute(sql`
        INSERT INTO webhook_purger_digest_settings (id) VALUES (1)
        ON CONFLICT (id) DO NOTHING
      `);
      // Additive alert columns — IF NOT EXISTS lets us re-run safely.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_enabled BOOLEAN NOT NULL DEFAULT TRUE
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_stall_minutes INTEGER NOT NULL DEFAULT ${sql.raw(
            String(DEFAULT_STALL_MINUTES),
          )}
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_consecutive_failures INTEGER NOT NULL DEFAULT ${sql.raw(
            String(DEFAULT_CONSECUTIVE_FAILURES),
          )}
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_extra_recipients TEXT[] NOT NULL DEFAULT '{}'
      `);
      // Task #1303 — retention window (days) for the per-URL webhook
      // delivery log. Configurable so noisy installs can tighten and
      // compliance-heavy installs can extend, without redeploying.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_delivery_retention_days INTEGER NOT NULL
            DEFAULT ${sql.raw(String(DEFAULT_ALERT_DELIVERY_RETENTION_DAYS))}
      `);
      // Task #1317 — admin-configurable retention window (days) and
      // absolute row cap for the append-only `webhook_purger_alert_history`
      // table. Both are NULLABLE: NULL means "no in-app override, use the
      // env defaults" so `pruneOldAlertHistory` preserves the historical
      // behaviour for installs that have never touched these knobs. Once an
      // admin saves a value it is clamped into the in-app bounds.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_history_retention_days INTEGER
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_history_max_rows INTEGER
      `);
      // Task #512 — outbound webhook destinations (Slack incoming webhooks,
      // PagerDuty/Opsgenie generic events, MS Teams connectors, etc.) so
      // alert/recovery transitions page on-call instantly. Stored alongside
      // the existing email recipient list; both fan-outs run on every
      // healthy<->alerting transition.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_webhook_urls TEXT[] NOT NULL DEFAULT '{}'
      `);
      // Task #1288 — HMAC signing secret for outbound alert webhooks so
      // receivers can verify the POST really came from this HIMS install.
      // Mirrors the `whsec_` prefix used by the public webhook subscriber
      // pipeline (`signPayload` from public-api/webhooks.ts) and is signed
      // identically: `t=<unix-seconds>,v1=<sha256-hmac(t.body)>` is sent
      // in `X-HIMS-Signature`, with the bare timestamp also exposed in
      // `X-HIMS-Timestamp` for receivers that prefer to read the two
      // pieces separately.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_signing_secret TEXT NOT NULL
            DEFAULT ''
      `);
      // Backfill a real secret onto the singleton row if it is still
      // empty. Doing this once at bootstrap means existing installs get
      // a usable secret without admins having to remember to click
      // "rotate" before turning on a webhook URL.
      await db.execute(sql`
        UPDATE webhook_purger_digest_settings
           SET alert_signing_secret = ${`whsec_${randomBytes(24).toString("base64url")}`}
         WHERE id = 1 AND (alert_signing_secret IS NULL OR alert_signing_secret = '')
      `);
      // Task #1318 — persist the outcome of the last alert-history prune
      // (timestamp + how many rows were removed by each rule) so the
      // Purger Alerts panel can show "Last pruned: X rows on Y". Without
      // this an admin who notices the history capped at ~5,000 rows or
      // ~1 year has no way to tell intentional house-keeping from a bug.
      // Only updated when a prune actually removes rows (see
      // `pruneOldAlertHistory`), so the timestamp reflects the last real
      // trim rather than the every-minute no-op tick.
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_history_last_pruned_at TIMESTAMPTZ
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_history_last_expired_removed INTEGER
            NOT NULL DEFAULT 0
      `);
      await db.execute(sql`
        ALTER TABLE webhook_purger_digest_settings
          ADD COLUMN IF NOT EXISTS alert_history_last_overflow_removed INTEGER
            NOT NULL DEFAULT 0
      `);
    })().catch((err) => {
      alertColumnsReady = null;
      throw err;
    });
  }
  return alertColumnsReady;
}

function ensureAlertStateTable(): Promise<void> {
  if (!alertStateTableReady) {
    alertStateTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_purger_alert_state (
          purger_type            TEXT PRIMARY KEY,
          state                  TEXT NOT NULL DEFAULT 'healthy',
          state_since            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_kind              TEXT,
          last_message           TEXT,
          last_alert_sent_at     TIMESTAMPTZ,
          last_recovery_sent_at  TIMESTAMPTZ,
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // Seed a healthy row per purger type so the UI always has
      // something to render even before the first tick.
      for (const t of PURGER_TYPES) {
        await db.execute(sql`
          INSERT INTO webhook_purger_alert_state (purger_type)
          VALUES (${t})
          ON CONFLICT (purger_type) DO NOTHING
        `);
      }
    })().catch((err) => {
      alertStateTableReady = null;
      throw err;
    });
  }
  return alertStateTableReady;
}

export interface PurgerAlertSettings {
  alertEnabled: boolean;
  stallMinutes: number;
  consecutiveFailures: number;
  extraRecipients: string[];
  webhookUrls: string[];
  /**
   * Task #1288 — HMAC signing secret used to sign every outbound alert
   * webhook POST. Surfaced to admins so they can paste it into the
   * receiving service's verification config (Slack/PagerDuty/Opsgenie/MS
   * Teams generally accept a "shared secret" knob, and generic JSON
   * sinks need it to validate the `X-HIMS-Signature` header). Rotated
   * via `rotatePurgerAlertSigningSecret`.
   */
  signingSecret: string;
  /**
   * Task #1303 — retention window (days) for the per-URL webhook
   * delivery log. Rows older than this are pruned by the scheduler
   * tick, except the latest success and latest error per URL which
   * are always preserved so the panel still works after long quiet
   * periods.
   */
  deliveryRetentionDays: number;
  /**
   * Task #1317 — effective retention window (days) for the append-only
   * `webhook_purger_alert_history` table. Resolves the settings-row
   * override, falling back to the env default
   * (`WEBHOOK_PURGER_ALERT_HISTORY_RETENTION_DAYS`) when no in-app value
   * has been saved.
   */
  historyRetentionDays: number;
  /**
   * Task #1317 — effective absolute row cap for the alert-history table.
   * Resolves the settings-row override, falling back to the env default
   * (`WEBHOOK_PURGER_ALERT_HISTORY_MAX_ROWS`).
   */
  historyMaxRows: number;
}

interface AlertSettingsRow {
  alert_enabled: boolean;
  alert_stall_minutes: number;
  alert_consecutive_failures: number;
  alert_extra_recipients: string[] | null;
  alert_webhook_urls: string[] | null;
  alert_signing_secret: string | null;
  alert_delivery_retention_days: number | string | null;
  alert_history_retention_days: number | string | null;
  alert_history_max_rows: number | string | null;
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

/**
 * Validate, dedupe, and normalize a list of webhook URLs. Only http/https
 * URLs are accepted — Slack incoming webhooks, PagerDuty/Opsgenie REST
 * endpoints, MS Teams connectors, and generic JSON sinks all fit. We
 * preserve the URL casing because path segments are often case-sensitive
 * (Slack tokens, PagerDuty integration keys), unlike email addresses.
 */
export function normalizeWebhookUrls(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of input) {
    if (typeof v !== "string") continue;
    const trimmed = v.trim();
    if (!trimmed) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid webhook URL: ${trimmed}`);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(
        `Invalid webhook URL (only http/https supported): ${trimmed}`,
      );
    }
    const canonical = parsed.toString();
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  return out;
}

function generateSigningSecret(): string {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

export async function getPurgerAlertSettings(): Promise<PurgerAlertSettings> {
  await ensureAlertColumns();
  const r = await db.execute(sql`
    SELECT alert_enabled, alert_stall_minutes, alert_consecutive_failures,
           alert_extra_recipients, alert_webhook_urls, alert_signing_secret,
           alert_delivery_retention_days, alert_history_retention_days,
           alert_history_max_rows
      FROM webhook_purger_digest_settings WHERE id = 1
  `);
  const row = r.rows[0] as unknown as AlertSettingsRow | undefined;
  if (!row) {
    return {
      alertEnabled: true,
      stallMinutes: DEFAULT_STALL_MINUTES,
      consecutiveFailures: DEFAULT_CONSECUTIVE_FAILURES,
      extraRecipients: [],
      webhookUrls: [],
      signingSecret: "",
      deliveryRetentionDays: DEFAULT_ALERT_DELIVERY_RETENTION_DAYS,
      historyRetentionDays: readAlertHistoryRetentionDays(),
      historyMaxRows: readAlertHistoryMaxRows(),
    };
  }
  // The webhook URL list was already validated on write, so we don't
  // re-throw on bad rows; an admin can re-save the list to clean it up.
  let webhookUrls: string[] = [];
  try {
    webhookUrls = normalizeWebhookUrls(row.alert_webhook_urls);
  } catch {
    webhookUrls = Array.isArray(row.alert_webhook_urls)
      ? row.alert_webhook_urls.filter((v): v is string => typeof v === "string")
      : [];
  }
  // Should never be empty thanks to the bootstrap backfill, but if a row
  // somehow predates that backfill we materialise a secret on the fly so
  // the very first outbound POST after upgrade is signed.
  let signingSecret = (row.alert_signing_secret ?? "").trim();
  if (!signingSecret) {
    signingSecret = generateSigningSecret();
    try {
      await db.execute(sql`
        UPDATE webhook_purger_digest_settings
           SET alert_signing_secret = ${signingSecret}, updated_at = NOW()
         WHERE id = 1
      `);
    } catch {
      // Best-effort — even if the persist fails, the in-memory secret
      // we return is fine for the duration of this read; the next read
      // will retry the backfill.
    }
  }
  return {
    alertEnabled: !!row.alert_enabled,
    stallMinutes: Math.max(1, Number(row.alert_stall_minutes) || DEFAULT_STALL_MINUTES),
    consecutiveFailures: Math.max(
      1,
      Number(row.alert_consecutive_failures) || DEFAULT_CONSECUTIVE_FAILURES,
    ),
    extraRecipients: normalizeRecipients(row.alert_extra_recipients),
    webhookUrls,
    signingSecret,
    deliveryRetentionDays: clampDeliveryRetentionDays(
      Number(row.alert_delivery_retention_days),
    ),
    // Task #1317 — NULL means "no in-app override"; resolve to the env
    // default in that case, otherwise clamp the saved value.
    historyRetentionDays: resolveHistoryRetentionDays(
      row.alert_history_retention_days,
    ),
    historyMaxRows: resolveHistoryMaxRows(row.alert_history_max_rows),
  };
}

function clampDeliveryRetentionDays(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_ALERT_DELIVERY_RETENTION_DAYS;
  }
  const n = Math.floor(raw);
  if (n < MIN_ALERT_DELIVERY_RETENTION_DAYS) return MIN_ALERT_DELIVERY_RETENTION_DAYS;
  if (n > MAX_ALERT_DELIVERY_RETENTION_DAYS) return MAX_ALERT_DELIVERY_RETENTION_DAYS;
  return n;
}

function clampHistoryRetentionDays(raw: number): number {
  const n = Math.floor(raw);
  if (n < MIN_ALERT_HISTORY_RETENTION_DAYS) return MIN_ALERT_HISTORY_RETENTION_DAYS;
  if (n > MAX_ALERT_HISTORY_RETENTION_DAYS) return MAX_ALERT_HISTORY_RETENTION_DAYS;
  return n;
}

function clampHistoryMaxRows(raw: number): number {
  const n = Math.floor(raw);
  if (n < MIN_ALERT_HISTORY_MAX_ROWS) return MIN_ALERT_HISTORY_MAX_ROWS;
  if (n > MAX_ALERT_HISTORY_MAX_ROWS) return MAX_ALERT_HISTORY_MAX_ROWS;
  return n;
}

/**
 * Resolve the effective alert-history retention (days). A NULL/blank/
 * non-positive settings column means "no in-app override" → use the env
 * default; a stored value is clamped into the in-app bounds.
 */
function resolveHistoryRetentionDays(raw: number | string | null): number {
  if (raw === null || raw === undefined || raw === "") {
    return readAlertHistoryRetentionDays();
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return readAlertHistoryRetentionDays();
  return clampHistoryRetentionDays(n);
}

/** Resolve the effective alert-history row cap (see above). */
function resolveHistoryMaxRows(raw: number | string | null): number {
  if (raw === null || raw === undefined || raw === "") {
    return readAlertHistoryMaxRows();
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return readAlertHistoryMaxRows();
  return clampHistoryMaxRows(n);
}

/**
 * Task #1288 — generate a fresh signing secret and persist it. Returns
 * the new settings so callers can hand the new secret to the admin UI
 * in the same response (admins paste it into the receiving service to
 * complete the rotation without a separate fetch).
 */
export async function rotatePurgerAlertSigningSecret(): Promise<PurgerAlertSettings> {
  await ensureAlertColumns();
  const next = generateSigningSecret();
  await db.execute(sql`
    UPDATE webhook_purger_digest_settings
       SET alert_signing_secret = ${next}, updated_at = NOW()
     WHERE id = 1
  `);
  return getPurgerAlertSettings();
}

export interface PurgerAlertSettingsUpdate {
  alertEnabled?: boolean;
  stallMinutes?: number;
  consecutiveFailures?: number;
  extraRecipients?: string[];
  webhookUrls?: string[];
  /** Task #1303 — retention window (days) for the per-URL delivery log. */
  deliveryRetentionDays?: number;
  /** Task #1317 — retention window (days) for the alert-history table. */
  historyRetentionDays?: number;
  /** Task #1317 — absolute row cap for the alert-history table. */
  historyMaxRows?: number;
}

export async function updatePurgerAlertSettings(
  patch: PurgerAlertSettingsUpdate,
): Promise<PurgerAlertSettings> {
  await ensureAlertColumns();
  const cur = await getPurgerAlertSettings();
  const next: PurgerAlertSettings = {
    alertEnabled:
      patch.alertEnabled !== undefined ? !!patch.alertEnabled : cur.alertEnabled,
    stallMinutes:
      patch.stallMinutes !== undefined ? Number(patch.stallMinutes) : cur.stallMinutes,
    consecutiveFailures:
      patch.consecutiveFailures !== undefined
        ? Number(patch.consecutiveFailures)
        : cur.consecutiveFailures,
    extraRecipients:
      patch.extraRecipients !== undefined
        ? normalizeRecipients(patch.extraRecipients)
        : cur.extraRecipients,
    webhookUrls:
      patch.webhookUrls !== undefined
        ? normalizeWebhookUrls(patch.webhookUrls)
        : cur.webhookUrls,
    signingSecret: cur.signingSecret,
    deliveryRetentionDays:
      patch.deliveryRetentionDays !== undefined
        ? Number(patch.deliveryRetentionDays)
        : cur.deliveryRetentionDays,
    // Task #1317 — carried for type completeness; the history knobs are
    // persisted via dedicated conditional UPDATEs below (NULLABLE columns)
    // rather than the main UPDATE so unconfigured installs keep falling
    // back to the env defaults.
    historyRetentionDays:
      patch.historyRetentionDays !== undefined
        ? clampHistoryRetentionDays(Number(patch.historyRetentionDays))
        : cur.historyRetentionDays,
    historyMaxRows:
      patch.historyMaxRows !== undefined
        ? clampHistoryMaxRows(Number(patch.historyMaxRows))
        : cur.historyMaxRows,
  };

  if (next.webhookUrls.length > 50) {
    throw new Error("webhookUrls cannot exceed 50 entries");
  }
  if (
    !Number.isInteger(next.deliveryRetentionDays) ||
    next.deliveryRetentionDays < MIN_ALERT_DELIVERY_RETENTION_DAYS ||
    next.deliveryRetentionDays > MAX_ALERT_DELIVERY_RETENTION_DAYS
  ) {
    throw new Error(
      `deliveryRetentionDays must be an integer between ${MIN_ALERT_DELIVERY_RETENTION_DAYS} and ${MAX_ALERT_DELIVERY_RETENTION_DAYS}`,
    );
  }

  if (
    !Number.isInteger(next.stallMinutes) ||
    next.stallMinutes < 1 ||
    next.stallMinutes > 7 * 24 * 60
  ) {
    throw new Error("stallMinutes must be an integer between 1 and 10080 (7 days)");
  }
  if (
    !Number.isInteger(next.consecutiveFailures) ||
    next.consecutiveFailures < 1 ||
    next.consecutiveFailures > 100
  ) {
    throw new Error("consecutiveFailures must be an integer between 1 and 100");
  }

  // Task #1317 — validate the alert-history knobs up front (only when the
  // caller actually supplied them) so a bad value rejects the whole save
  // before we touch the row.
  if (patch.historyRetentionDays !== undefined) {
    const n = Number(patch.historyRetentionDays);
    if (
      !Number.isInteger(n) ||
      n < MIN_ALERT_HISTORY_RETENTION_DAYS ||
      n > MAX_ALERT_HISTORY_RETENTION_DAYS
    ) {
      throw new Error(
        `historyRetentionDays must be an integer between ${MIN_ALERT_HISTORY_RETENTION_DAYS} and ${MAX_ALERT_HISTORY_RETENTION_DAYS}`,
      );
    }
  }
  if (patch.historyMaxRows !== undefined) {
    const n = Number(patch.historyMaxRows);
    if (
      !Number.isInteger(n) ||
      n < MIN_ALERT_HISTORY_MAX_ROWS ||
      n > MAX_ALERT_HISTORY_MAX_ROWS
    ) {
      throw new Error(
        `historyMaxRows must be an integer between ${MIN_ALERT_HISTORY_MAX_ROWS} and ${MAX_ALERT_HISTORY_MAX_ROWS}`,
      );
    }
  }

  await pool.query(
    `UPDATE webhook_purger_digest_settings
        SET alert_enabled = $1,
            alert_stall_minutes = $2,
            alert_consecutive_failures = $3,
            alert_extra_recipients = $4::text[],
            alert_webhook_urls = $5::text[],
            alert_delivery_retention_days = $6,
            updated_at = NOW()
      WHERE id = 1`,
    [
      next.alertEnabled,
      next.stallMinutes,
      next.consecutiveFailures,
      next.extraRecipients,
      next.webhookUrls,
      next.deliveryRetentionDays,
    ],
  );

  // Task #1317 — the history knobs live in NULLABLE columns where NULL
  // means "fall back to the env defaults", so we only overwrite them when
  // the caller explicitly provided a value. This keeps unconfigured
  // installs on the env-driven behaviour even when other settings change.
  if (patch.historyRetentionDays !== undefined) {
    await pool.query(
      `UPDATE webhook_purger_digest_settings
          SET alert_history_retention_days = $1, updated_at = NOW()
        WHERE id = 1`,
      [clampHistoryRetentionDays(Number(patch.historyRetentionDays))],
    );
  }
  if (patch.historyMaxRows !== undefined) {
    await pool.query(
      `UPDATE webhook_purger_digest_settings
          SET alert_history_max_rows = $1, updated_at = NOW()
        WHERE id = 1`,
      [clampHistoryMaxRows(Number(patch.historyMaxRows))],
    );
  }
  return await getPurgerAlertSettings();
}

export interface PurgerAlertStateRow {
  purgerType: PurgerType;
  state: "healthy" | "alerting";
  stateSince: string;
  lastKind: "stall" | "consecutive_failures" | null;
  lastMessage: string | null;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
  updatedAt: string;
}

interface DbStateRow {
  purger_type: string;
  state: string;
  state_since: string | Date;
  last_kind: string | null;
  last_message: string | null;
  last_alert_sent_at: string | Date | null;
  last_recovery_sent_at: string | Date | null;
  updated_at: string | Date;
}

function rowToState(r: DbStateRow): PurgerAlertStateRow {
  const iso = (v: string | Date | null): string | null =>
    v === null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  return {
    purgerType: r.purger_type as PurgerType,
    state: r.state === "alerting" ? "alerting" : "healthy",
    stateSince: iso(r.state_since) ?? new Date(0).toISOString(),
    lastKind:
      r.last_kind === "stall" || r.last_kind === "consecutive_failures"
        ? r.last_kind
        : null,
    lastMessage: r.last_message,
    lastAlertSentAt: iso(r.last_alert_sent_at),
    lastRecoverySentAt: iso(r.last_recovery_sent_at),
    updatedAt: iso(r.updated_at) ?? new Date(0).toISOString(),
  };
}

export async function listPurgerAlertState(): Promise<PurgerAlertStateRow[]> {
  await ensureAlertStateTable();
  const r = await db.execute(sql`
    SELECT purger_type, state, state_since, last_kind, last_message,
           last_alert_sent_at, last_recovery_sent_at, updated_at
      FROM webhook_purger_alert_state
     ORDER BY purger_type
  `);
  return r.rows.map((row) => rowToState(row as unknown as DbStateRow));
}

/** Tick history shape we evaluate against — minimal so callers can map
 *  rows from either purger's history table without the full payload. */
export interface PurgerTickRecord {
  ranAt: string;
  success: boolean;
}

export interface PurgerEvaluationInput {
  purgerType: PurgerType;
  runs: PurgerTickRecord[];
  stallMinutes: number;
  consecutiveFailures: number;
  now: Date;
}

export interface PurgerEvaluationResult {
  purgerType: PurgerType;
  status: "healthy" | "alerting";
  kind: "stall" | "consecutive_failures" | null;
  message: string;
  /** Most recent successful tick we found in history, or null. */
  lastSuccessAt: string | null;
  /** Most recent tick of any kind, or null if history is empty. */
  lastTickAt: string | null;
  consecutiveFailureCount: number;
}

/**
 * Pure decision function — given a purger's recent tick history, the
 * thresholds, and the current time, decides whether the purger is
 * currently alerting and (if so) why. Sorted internally; callers do not
 * need to pre-sort the input.
 */
export function evaluatePurgerAlerts(
  input: PurgerEvaluationInput,
): PurgerEvaluationResult {
  const sortedDesc = [...input.runs]
    .filter((r) => !!r.ranAt && !Number.isNaN(new Date(r.ranAt).getTime()))
    .sort(
      (a, b) => new Date(b.ranAt).getTime() - new Date(a.ranAt).getTime(),
    );

  const newest = sortedDesc[0];
  const lastSuccess = sortedDesc.find((r) => r.success);
  const stallMs = Math.max(1, input.stallMinutes) * 60_000;
  const nowMs = input.now.getTime();

  let consecutiveFailureCount = 0;
  for (const r of sortedDesc) {
    if (!r.success) consecutiveFailureCount += 1;
    else break;
  }

  // No history at all → treat as healthy (no signal). The scheduler will
  // re-evaluate every minute and fire as soon as the first tick lands.
  if (!newest) {
    return {
      purgerType: input.purgerType,
      status: "healthy",
      kind: null,
      message: "No purger ticks recorded yet.",
      lastSuccessAt: null,
      lastTickAt: null,
      consecutiveFailureCount: 0,
    };
  }

  const newestMs = new Date(newest.ranAt).getTime();
  const lastSuccessAt = lastSuccess ? lastSuccess.ranAt : null;
  const lastSuccessMs = lastSuccess ? new Date(lastSuccess.ranAt).getTime() : null;
  const minutesSinceNewest = Math.floor((nowMs - newestMs) / 60_000);
  const minutesSinceSuccess =
    lastSuccessMs === null
      ? Infinity
      : Math.floor((nowMs - lastSuccessMs) / 60_000);

  // "Stall" = no successful tick within the threshold. We also treat a
  // process whose newest tick (success or failure) is older than the
  // threshold as stalled — that catches a fully crashed scheduler that
  // is no longer ticking at all. If we have ticks but none have ever
  // succeeded, we let the consecutive-failures rule decide rather than
  // firing stall on the very first failed tick after history reset.
  const stalled =
    nowMs - newestMs > stallMs ||
    (lastSuccessMs !== null && nowMs - lastSuccessMs > stallMs);

  const failureBurst =
    consecutiveFailureCount >= Math.max(1, input.consecutiveFailures);

  if (!stalled && !failureBurst) {
    return {
      purgerType: input.purgerType,
      status: "healthy",
      kind: null,
      message: "Purger is ticking successfully.",
      lastSuccessAt,
      lastTickAt: newest.ranAt,
      consecutiveFailureCount,
    };
  }

  // Prefer the more severe / informative signal. "Stall" wins when both
  // are true since it captures "we are not making progress" regardless
  // of why; "consecutive_failures" is reported on its own otherwise.
  const kind: "stall" | "consecutive_failures" = stalled
    ? "stall"
    : "consecutive_failures";

  let message: string;
  if (kind === "stall") {
    if (lastSuccessMs === null) {
      message = `${PURGER_LABELS[input.purgerType]} has not recorded a successful tick in the last ${input.stallMinutes} min (newest tick ${minutesSinceNewest} min ago).`;
    } else {
      message = `${PURGER_LABELS[input.purgerType]} last succeeded ${minutesSinceSuccess} min ago — exceeds the ${input.stallMinutes}-min stall threshold.`;
    }
  } else {
    message = `${PURGER_LABELS[input.purgerType]} has failed ${consecutiveFailureCount} consecutive ticks (threshold ${input.consecutiveFailures}).`;
  }

  return {
    purgerType: input.purgerType,
    status: "alerting",
    kind,
    message,
    lastSuccessAt,
    lastTickAt: newest.ranAt,
    consecutiveFailureCount,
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

export interface PurgerAlertRender {
  subject: string;
  text: string;
  html: string;
}

export function renderPurgerAlertEmail(
  result: PurgerEvaluationResult,
  link: string,
): PurgerAlertRender {
  const label = PURGER_LABELS[result.purgerType];
  const subject = `[HIMS] Purger alert: ${label} ${
    result.kind === "stall" ? "has stalled" : "is failing repeatedly"
  }`;
  const text = [
    `${label} alert`,
    ``,
    result.message,
    ``,
    `Last successful tick: ${result.lastSuccessAt ?? "(none in history)"}`,
    `Most recent tick:     ${result.lastTickAt ?? "(none in history)"}`,
    `Consecutive failures: ${result.consecutiveFailureCount}`,
    ``,
    `Open the Webhooks page for live charts and the failure error column: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#B91C1C">Webhook purger alert</h2>
    <p style="margin:0 0 12px 0">${escapeHtml(result.message)}</p>
    <table style="border-collapse:collapse;width:100%;max-width:520px">
      <tr><td style="padding:4px 8px;color:#6B7280">Purger</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(label)}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Alert reason</td><td style="padding:4px 8px;font-weight:600">${escapeHtml(result.kind === "stall" ? "Stall (no recent successful tick)" : "Consecutive failed ticks")}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Last successful tick</td><td style="padding:4px 8px">${escapeHtml(result.lastSuccessAt ?? "(none in history)")}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Most recent tick</td><td style="padding:4px 8px">${escapeHtml(result.lastTickAt ?? "(none in history)")}</td></tr>
      <tr><td style="padding:4px 8px;color:#6B7280">Consecutive failures</td><td style="padding:4px 8px;font-weight:600">${result.consecutiveFailureCount}</td></tr>
    </table>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Webhooks page &rarr;</a></p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you are listed as an org admin, finance lead, or alert recipient for HIMS webhook purger alerts. Configure thresholds in Administration &rsaquo; Purger Digest.
    </p>
  </div>`;
  return { subject, text, html };
}

export function renderPurgerRecoveryEmail(
  purgerType: PurgerType,
  link: string,
  recoveredAt: Date,
): PurgerAlertRender {
  const label = PURGER_LABELS[purgerType];
  const subject = `[HIMS] Purger recovered: ${label} is healthy again`;
  const ts = recoveredAt.toISOString();
  const text = [
    `${label} has recovered.`,
    ``,
    `It just recorded a successful tick at ${ts} after previously breaching the alert threshold.`,
    ``,
    `Open the Webhooks page: ${link}`,
  ].join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <h2 style="margin:0 0 8px 0;font-size:18px;color:#047857">Webhook purger recovered</h2>
    <p style="margin:0 0 12px 0">${escapeHtml(label)} just recorded a successful tick at ${escapeHtml(ts)} after previously breaching the alert threshold.</p>
    <p style="margin-top:16px"><a href="${escapeHtml(link)}" style="color:#2563EB">Open the Webhooks page &rarr;</a></p>
  </div>`;
  return { subject, text, html };
}

export type PurgerAlertTickStatus =
  | "disabled"
  | "no_changes"
  | "alerts_sent"
  | "recoveries_sent"
  | "alerts_and_recoveries"
  | "skipped_no_recipients"
  | "skipped_email_disabled"
  | "send_failed";

export interface PurgerAlertTickResult {
  status: PurgerAlertTickStatus;
  /** Per-purger evaluation snapshot for diagnostics / tests. */
  evaluations: PurgerEvaluationResult[];
  /** Total alert emails delivered (per-recipient, per-purger). */
  alertsSent: number;
  /** Total recovery emails delivered. */
  recoveriesSent: number;
  /** Number of purgers whose state transitioned this tick. */
  transitions: number;
  /** Total alert webhook POSTs that succeeded (per-URL, per-purger). */
  alertWebhooksSent?: number;
  /** Total recovery webhook POSTs that succeeded. */
  recoveryWebhooksSent?: number;
}

/** JSON payload posted to each configured webhook URL on transition. */
export interface PurgerAlertWebhookPayload {
  purger: PurgerType;
  purgerLabel: string;
  /** "stall" / "consecutive_failures" for alerts; "recovery" for recovery transitions. */
  kind: "stall" | "consecutive_failures" | "recovery";
  /** "alerting" or "healthy" — the new state being transitioned into. */
  status: "alerting" | "healthy";
  message: string;
  /** ISO timestamp the new state began (i.e. the transition time). */
  since: string;
  dashboardUrl: string;
  /** Identifier so admins can distinguish synthetic test posts from real alerts. */
  test?: boolean;
}

const WEBHOOK_TIMEOUT_MS = 5_000;

/**
 * Task #1287 — pre-format alert payloads for well-known incoming-webhook
 * destinations so admins do not need a middleman (Zapier / Make / Lambda)
 * to render a readable message in their channel.
 *
 * Detection is hostname-based:
 *   - `hooks.slack.com` (path `/services/...`) → Slack `text` + `blocks`
 *     payload with severity-coloured attachment and a "View dashboard"
 *     button.
 *   - any `*.webhook.office.com` host → Microsoft Teams MessageCard
 *     (`@type` / `@context` / `themeColor` / `sections` / `potentialAction`).
 *   - everything else → the existing generic `PurgerAlertWebhookPayload`
 *     JSON shape, byte-for-byte unchanged.
 *
 * Both formatted shapes are POSTed as `application/json`, which is what
 * Slack and Teams incoming webhooks expect.
 */
export type FormattedWebhookProvider =
  | "slack"
  | "teams"
  | "pagerduty"
  | "opsgenie"
  | "google_chat"
  | "discord"
  | "generic";

export interface FormattedWebhookBody {
  provider: FormattedWebhookProvider;
  body: unknown;
}

const SEVERITY_COLOR_HEX = {
  alerting: "#D7263D", // red
  healthy: "#2FA84F", // green
} as const;

/**
 * Discord embeds carry their severity side-bar colour as a decimal
 * integer (0xRRGGBB), not a `#RRGGBB` string. Derive it from the shared
 * hex constants so the Discord side bar can never drift from the colours
 * the other providers use.
 */
const SEVERITY_COLOR_INT = {
  alerting: parseInt(SEVERITY_COLOR_HEX.alerting.slice(1), 16),
  healthy: parseInt(SEVERITY_COLOR_HEX.healthy.slice(1), 16),
} as const;

export function detectWebhookProvider(url: string): FormattedWebhookProvider {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "generic";
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "hooks.slack.com" && parsed.pathname.startsWith("/services/")) {
    return "slack";
  }
  if (host === "webhook.office.com" || host.endsWith(".webhook.office.com")) {
    return "teams";
  }
  // PagerDuty Events API v2 — both the global and EU endpoints. The
  // routing key is carried in the request body, but admins typically
  // paste the integration's enqueue URL with the routing key appended
  // either as a query string (`?routing_key=...`) or as the last path
  // segment (`/v2/enqueue/<routing_key>`). Both shapes are accepted by
  // `extractPagerDutyRoutingKey` below.
  if (host === "events.pagerduty.com" || host === "events.eu.pagerduty.com") {
    const path = parsed.pathname.replace(/\/+$/, "");
    // Match exactly `/v2/enqueue` or `/v2/enqueue/<routing_key>` — but
    // not unrelated paths like `/v2/enqueue-foo` that just happen to
    // share a prefix.
    if (path === "/v2/enqueue" || path.startsWith("/v2/enqueue/")) {
      return "pagerduty";
    }
  }
  // Opsgenie Alert API — both the global and EU endpoints. Admins paste
  // their integration's `/v2/alerts` URL (the create-alert endpoint),
  // along with the API key carried separately as an Authorization
  // header by the receiving Opsgenie integration. We only emit the
  // shaped body — auth headers stay the responsibility of the receiver
  // (Opsgenie supports per-integration tokens, so the URL alone is
  // enough to identify the destination).
  if (host === "api.opsgenie.com" || host === "api.eu.opsgenie.com") {
    const path = parsed.pathname.replace(/\/+$/, "");
    if (path === "/v2/alerts" || path.startsWith("/v2/alerts/")) {
      return "opsgenie";
    }
  }
  // Google Chat incoming webhooks — admins paste the URL produced by
  // a space's "Manage webhooks" dialog, which is always rooted at
  // `chat.googleapis.com/v1/spaces/<id>/messages`. The endpoint
  // accepts a specific `cardsV2`-shaped JSON; sending the generic
  // payload silently renders as the stringified JSON in the chat.
  if (host === "chat.googleapis.com") {
    const path = parsed.pathname.replace(/\/+$/, "");
    if (path.startsWith("/v1/spaces/") && path.endsWith("/messages")) {
      return "google_chat";
    }
  }
  // Discord incoming webhooks — admins paste the URL produced by a
  // channel's "Integrations → Webhooks" dialog, always rooted at
  // `discord.com/api/webhooks/<id>/<token>` (the legacy
  // `discordapp.com` host still resolves the same API). Discord accepts
  // a `content` + `embeds` JSON; sending the generic payload renders as
  // a raw JSON code block in the channel. The version-prefixed form
  // (`/api/v10/webhooks/<id>/<token>`) is also a valid endpoint.
  if (host === "discord.com" || host === "discordapp.com") {
    const path = parsed.pathname.replace(/\/+$/, "");
    if (/^\/api(?:\/v\d+)?\/webhooks\/[^/]+\/[^/]+$/.test(path)) {
      return "discord";
    }
  }
  return "generic";
}

/**
 * Task #1330 — human-readable description of what a configured alert
 * webhook URL will actually receive. The Purger Alerts settings UI
 * renders this as a small badge next to each URL so admins can sanity-
 * check (before saving) whether a pasted URL will land as a pretty
 * Slack card, a Teams MessageCard, a PagerDuty/Opsgenie incident, or
 * generic JSON.
 *
 * Returns a stable label + short tooltip per provider. Unparseable URLs
 * and any URL that doesn't match a known provider host+path shape
 * collapse to the generic shape — matching what the dispatcher would
 * actually do at send time.
 */
export interface WebhookUrlDescription {
  provider: FormattedWebhookProvider;
  label: string;
  description: string;
}

const WEBHOOK_URL_DESCRIPTIONS: Record<
  FormattedWebhookProvider,
  Omit<WebhookUrlDescription, "provider">
> = {
  slack: {
    label: "Slack",
    description:
      "Posts a Slack-native message with a severity-coloured attachment and a 'View dashboard' button.",
  },
  teams: {
    label: "Microsoft Teams",
    description:
      "Posts a Teams MessageCard with themeColor, sections, and a 'View dashboard' action.",
  },
  pagerduty: {
    label: "PagerDuty",
    description:
      "Posts a PagerDuty Events API v2 incident (trigger on alert, resolve on recovery).",
  },
  opsgenie: {
    label: "Opsgenie",
    description:
      "Posts an Opsgenie Alert API request (create on alert, close on recovery).",
  },
  google_chat: {
    label: "Google Chat",
    description:
      "Posts a Google Chat cardsV2 message with a severity icon, status/kind/since widgets, and a 'View dashboard' button.",
  },
  discord: {
    label: "Discord",
    description:
      "Posts a Discord embed with a severity-coloured side bar, status/kind/since fields, and a link to the dashboard.",
  },
  generic: {
    label: "Generic JSON",
    description:
      "Posts the generic HIMS JSON payload (purger, kind, message, since, dashboardUrl).",
  },
};

export function describeWebhookUrl(url: string): WebhookUrlDescription {
  const provider = detectWebhookProvider(url);
  return { provider, ...WEBHOOK_URL_DESCRIPTIONS[provider] };
}

/**
 * Task #1412 — flag webhook URLs that *look like* they were meant for a
 * known provider (Slack/Teams/PagerDuty/Opsgenie) but don't match that
 * provider's expected host+path shape, so they'd silently fall through
 * to the generic JSON payload and only fail at send time.
 *
 * The live preview list in Administration renders this as a small amber
 * warning chip with a tooltip explaining the likely fix, BEFORE the
 * first incident fires. Saving is never blocked — admins can knowingly
 * keep an unusual URL.
 *
 * Returns `null` for a URL that is either a clean match for a provider
 * (or a deliberately-generic sink) — we never second-guess URLs that
 * don't resemble a known provider. Detection is intentionally
 * conservative: a warning only fires when the hostname (or a
 * provider-specific path prefix) strongly signals an intended provider.
 *
 * Exported (and mirrored verbatim in `Administration.tsx`) so the UI,
 * the backend, and the unit tests stay in lock-step.
 */
export type WebhookUrlWarningCode =
  | "slack_browser_url"
  | "slack_path_malformed"
  | "teams_host_unexpected"
  | "pagerduty_path_unexpected"
  | "pagerduty_routing_key_missing"
  | "opsgenie_path_unexpected";

export interface WebhookUrlWarning {
  code: WebhookUrlWarningCode;
  /** Short label for the warning chip. */
  label: string;
  /** Tooltip text explaining the likely fix. */
  hint: string;
}

export function detectWebhookUrlWarning(url: string): WebhookUrlWarning | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Unparseable strings aren't "intended for a provider" — the
    // generic badge already communicates they won't be formatted.
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "");

  // Slack — a workspace/page URL pasted instead of an incoming-webhook
  // URL. `hooks.slack.com` is the ONLY valid webhook host; any other
  // *.slack.com (slack.com, app.slack.com, api.slack.com, a workspace
  // subdomain, …) is a browser URL like slack.com/archives/<id>.
  if (
    host === "slack.com" ||
    (host.endsWith(".slack.com") && host !== "hooks.slack.com")
  ) {
    return {
      code: "slack_browser_url",
      label: "Check Slack URL",
      hint: "This looks like a Slack page URL, not an incoming-webhook URL. Paste the https://hooks.slack.com/services/… URL from your Slack app's Incoming Webhooks settings.",
    };
  }

  // Slack — right host (hooks.slack.com) but the path isn't the full
  // /services/<team>/<channel>/<token> shape Slack requires.
  if (detectSlackPathMalformed(url)) {
    return {
      code: "slack_path_malformed",
      label: "Check Slack URL",
      hint: "This Slack webhook URL is missing part of its path. It should look like https://hooks.slack.com/services/T…/B…/… (team, channel and token segments).",
    };
  }

  // Teams — a Teams-shaped path (/webhookb2/…) on a host that isn't
  // *.webhook.office.com (e.g. copied from an outlook.office.com doc).
  if (detectTeamsHostUnexpected(url)) {
    return {
      code: "teams_host_unexpected",
      label: "Check Teams URL",
      hint: "This looks like a Microsoft Teams webhook path but the host isn't *.webhook.office.com. Re-copy the URL from the Teams channel connector or Workflow.",
    };
  }

  // PagerDuty — the Events API v2 host but a path that isn't the
  // enqueue endpoint (so it falls through to generic JSON).
  if (host === "events.pagerduty.com" || host === "events.eu.pagerduty.com") {
    if (path !== "/v2/enqueue" && !path.startsWith("/v2/enqueue/")) {
      return {
        code: "pagerduty_path_unexpected",
        label: "Check PagerDuty URL",
        hint: "This looks like a PagerDuty URL but isn't the Events API v2 enqueue endpoint. Use https://events.pagerduty.com/v2/enqueue with your routing key.",
      };
    }
    // Correct host+path but no routing (integration) key — PagerDuty
    // rejects every POST without it.
    if (extractPagerDutyRoutingKey(url) === "") {
      return {
        code: "pagerduty_routing_key_missing",
        label: "Add routing key",
        hint: "This PagerDuty Events URL is missing its routing (integration) key. Append it as ?routing_key=… or as the last path segment (/v2/enqueue/<key>).",
      };
    }
  }

  // Opsgenie — the Alert API host but a path that isn't /v2/alerts.
  if (host === "api.opsgenie.com" || host === "api.eu.opsgenie.com") {
    if (path !== "/v2/alerts" && !path.startsWith("/v2/alerts/")) {
      return {
        code: "opsgenie_path_unexpected",
        label: "Check Opsgenie URL",
        hint: "This looks like an Opsgenie URL but isn't the Alert API endpoint. Use https://api.opsgenie.com/v2/alerts (or the EU host api.eu.opsgenie.com).",
      };
    }
  }

  return null;
}

/** Map our internal alert kind to an Opsgenie priority. Stall is the
 *  loudest (P1) so on-call gets paged immediately; consecutive-failure
 *  spirals are P2; recoveries close at P5 (informational). */
function opsgeniePriority(
  payload: PurgerAlertWebhookPayload,
): "P1" | "P2" | "P3" | "P5" {
  if (payload.status === "healthy") return "P5";
  if (payload.kind === "stall") return "P1";
  if (payload.kind === "consecutive_failures") return "P2";
  return "P3";
}

function opsgenieAlias(payload: PurgerAlertWebhookPayload): string {
  // Test posts get their own alias so a synthetic incident never
  // clobbers (or auto-closes) a real ongoing alert.
  return payload.test
    ? `hims-purger-${payload.purger}-test`
    : `hims-purger-${payload.purger}`;
}

function buildOpsgenieBody(payload: PurgerAlertWebhookPayload): unknown {
  let source = "hims";
  try {
    source = new URL(payload.dashboardUrl).hostname || "hims";
  } catch {
    // dashboardUrl can be relative in degraded environments.
  }
  const alias = opsgenieAlias(payload);
  if (payload.status === "healthy") {
    // Recovery transition — POST a `close` action keyed by the same
    // alias as the original alert so Opsgenie closes the existing
    // incident instead of opening a new one. Mirrors the PagerDuty
    // `event_action: resolve` pattern above.
    return {
      action: "close",
      alias,
      source,
      note: payload.message,
      user: "HIMS Purger Alerts",
    };
  }
  const summary = payload.test
    ? `[TEST] ${payload.purgerLabel} — ${payload.message}`
    : `${payload.purgerLabel} — ${payload.message}`;
  // Opsgenie caps `message` at 130 chars — anything longer goes in
  // `description` instead.
  const message = summary.length > 130 ? `${summary.slice(0, 127)}...` : summary;
  return {
    message,
    alias,
    description: payload.message,
    priority: opsgeniePriority(payload),
    source,
    tags: [
      "hims",
      "webhook-purger",
      payload.purger,
      payload.kind,
      ...(payload.test ? ["test"] : []),
    ],
    details: {
      purger: payload.purger,
      purgerLabel: payload.purgerLabel,
      kind: payload.kind,
      status: payload.status,
      since: payload.since,
      dashboardUrl: payload.dashboardUrl,
      test: !!payload.test,
    },
    entity: payload.purger,
  };
}

/**
 * PagerDuty Events API v2 needs a `routing_key` (the integration key)
 * in the request body. We accept it either as a `?routing_key=...`
 * query parameter on the configured URL, or as a path suffix
 * (`/v2/enqueue/<routing_key>`). Returns an empty string when neither
 * is present — PagerDuty will reject the POST in that case, which is
 * the right failure mode (the per-URL delivery row will surface the
 * error to the admin so they can fix the URL).
 */
export function extractPagerDutyRoutingKey(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  const q = parsed.searchParams.get("routing_key");
  if (q && q.trim()) return q.trim();
  const path = parsed.pathname.replace(/\/+$/, "");
  const prefix = "/v2/enqueue";
  if (path.length > prefix.length && path.startsWith(`${prefix}/`)) {
    return path.slice(prefix.length + 1);
  }
  return "";
}

/**
 * Task #1360 — true when a URL's hostname is `hooks.slack.com` (i.e.
 * the user clearly intended a Slack incoming webhook) but the path is
 * not the full `/services/<team>/<channel>/<token>` shape Slack
 * requires. Common paste mistakes: only `/services/`, only the team
 * id, or the token suffix accidentally trimmed off. Slack rejects
 * every such POST with a 4xx, so the panel surfaces an inline amber
 * warning before the next incident fires (same pattern as the
 * PagerDuty `routing_key` warning above).
 *
 * Exported so the Administration UI and tests stay in sync with the
 * server's detection rule. A non-Slack hostname returns false (we do
 * not second-guess generic URLs).
 */
export function detectSlackPathMalformed(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname.toLowerCase() !== "hooks.slack.com") return false;
  const segments = parsed.pathname.split("/").filter(Boolean);
  // Expected exactly: ["services", "<team>", "<channel>", "<token>"].
  if (segments.length !== 4) return true;
  if (segments[0] !== "services") return true;
  // Slack tokens are long opaque strings; treat anything obviously
  // truncated (< 8 chars) as malformed. Real tokens are ~24 chars.
  if (segments[3].length < 8) return true;
  return false;
}

/**
 * Task #1360 — true when a URL clearly looks like an MS Teams
 * incoming webhook (path starts with `/webhookb2/`, the prefix Teams
 * connectors and Workflow webhooks use) but the hostname is not on
 * the expected `*.webhook.office.com` pattern. Common paste mistake:
 * copying the URL from a Teams help doc that references
 * `outlook.office.com` or grabbing the wrong tenant subdomain. Teams
 * will return a 404/4xx for every POST, so the panel surfaces an
 * inline amber warning before the next incident fires.
 *
 * Returns false when the host already matches the expected pattern
 * (those URLs are correctly classified as `teams` by
 * `detectWebhookProvider`) and false when the URL has no Teams-
 * shaped path (we do not second-guess generic URLs).
 */
export function detectTeamsHostUnexpected(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  const isExpectedHost =
    host === "webhook.office.com" || host.endsWith(".webhook.office.com");
  if (isExpectedHost) return false;
  // Only flag URLs that *look* like Teams webhooks via the path
  // prefix Teams uses (`/webhookb2/...`). This avoids false-flagging
  // unrelated office.com URLs admins might paste deliberately.
  return path.startsWith("/webhookb2/");
}

/**
 * Task #1423 — true when a URL's hostname is a Discord webhook host
 * (`discord.com` or the legacy `discordapp.com`, including the
 * `*.discord.com`/`*.discordapp.com` subdomains like `ptb.`/`canary.`)
 * but the path is not the full `/api/webhooks/<id>/<token>` shape
 * Discord requires. Common paste mistakes: copying a channel/browser
 * URL, stopping at `/api/webhooks/`, only the id, or accidentally
 * trimming the token suffix. Discord returns a 4xx for every such POST,
 * so the panel surfaces an inline amber warning before the next
 * incident fires (same pattern as the Slack/Teams warnings above).
 *
 * Exported so the Administration UI and tests stay in sync with the
 * server's detection rule. A non-Discord hostname returns false (we do
 * not second-guess generic URLs).
 */
export function detectDiscordPathMalformed(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const isDiscordHost =
    host === "discord.com" ||
    host.endsWith(".discord.com") ||
    host === "discordapp.com" ||
    host.endsWith(".discordapp.com");
  if (!isDiscordHost) return false;
  const segments = parsed.pathname.split("/").filter(Boolean);
  // Expected exactly: ["api", "webhooks", "<id>", "<token>"]. Discord
  // also accepts a versioned prefix (/api/v10/webhooks/<id>/<token>),
  // so allow an optional version segment between "api" and "webhooks".
  let idx = 0;
  if (segments[idx] !== "api") return true;
  idx += 1;
  // Optional API version segment, e.g. "v10".
  if (segments[idx] && /^v\d+$/.test(segments[idx])) idx += 1;
  if (segments[idx] !== "webhooks") return true;
  idx += 1;
  const id = segments[idx];
  const token = segments[idx + 1];
  // Must have both an id and a token, and no trailing segments.
  if (segments.length !== idx + 2) return true;
  // Discord webhook ids are numeric snowflakes; tokens are long opaque
  // strings. Treat an obviously truncated token (< 8 chars) as malformed.
  if (!id || !/^\d+$/.test(id)) return true;
  if (!token || token.length < 8) return true;
  return false;
}

/**
 * Task #1417 — true when a URL is on the correct Teams host
 * (`webhook.office.com` or `*.webhook.office.com`) but the path is not
 * the full incoming-webhook shape Teams requires:
 * `/webhookb2/<guid>@<tenant>/IncomingWebhook/<connector-id>/<conn>`.
 * Common paste mistakes: trimming off the trailing connector segment,
 * dropping the `@<tenant>` half of the first GUID, or copying only the
 * `/webhookb2/<guid>` prefix. Teams returns a 4xx for every such POST,
 * so the panel surfaces an inline amber warning before the next
 * incident fires (same pattern as the Slack `/services/...` and
 * PagerDuty `routing_key` warnings).
 *
 * Returns false for non-Teams hosts (the wrong-host case is covered by
 * `detectTeamsHostUnexpected`) and false for invalid URLs (never
 * throws). Exported so the Administration UI and tests stay in sync
 * with the server's detection rule.
 */
export function detectTeamsPathMalformed(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const isTeamsHost =
    host === "webhook.office.com" || host.endsWith(".webhook.office.com");
  // Only second-guess URLs that clearly target a Teams host. The
  // wrong-host shape (Teams-looking path on a non-Teams host) is
  // handled separately by `detectTeamsHostUnexpected`.
  if (!isTeamsHost) return false;
  const segments = parsed.pathname.split("/").filter(Boolean);
  // Expected exactly:
  //   ["webhookb2", "<guid>@<tenant>", "IncomingWebhook", "<id>", "<conn>"].
  if (segments.length !== 5) return true;
  if (segments[0].toLowerCase() !== "webhookb2") return true;
  // The first GUID segment carries the tenant after an `@`. A missing
  // `@` means the tenant half was trimmed off on paste.
  if (!segments[1].includes("@")) return true;
  if (segments[2].toLowerCase() !== "incomingwebhook") return true;
  // The connector id + token are long opaque strings; treat anything
  // obviously truncated (< 8 chars) as malformed (mirrors the Slack
  // token heuristic).
  if (segments[3].length < 8) return true;
  if (segments[4].length < 8) return true;
  return false;
}

/** Map our internal alert kind to a PagerDuty Events v2 severity. */
function pagerDutySeverity(
  payload: PurgerAlertWebhookPayload,
): "critical" | "error" | "info" {
  if (payload.status === "healthy") return "info";
  if (payload.kind === "stall") return "critical";
  return "error";
}

function buildPagerDutyBody(
  url: string,
  payload: PurgerAlertWebhookPayload,
): unknown {
  const isAlert = payload.status === "alerting";
  const eventAction = isAlert ? "trigger" : "resolve";
  // Stable per-purger dedup key so the recovery `resolve` lines up with
  // the original `trigger` and PagerDuty closes the same incident
  // instead of opening a new one. Test posts get a separate suffix so
  // synthetic incidents never clobber a real ongoing alert.
  const dedupKey = payload.test
    ? `hims-purger-${payload.purger}-test`
    : `hims-purger-${payload.purger}`;
  const summary = payload.test
    ? `[TEST] ${payload.purgerLabel} — ${payload.message}`
    : `${payload.purgerLabel} — ${payload.message}`;
  let source = "hims";
  try {
    source = new URL(payload.dashboardUrl).hostname || "hims";
  } catch {
    // dashboardUrl can be a relative path in degraded environments;
    // fall back to a sensible static value.
  }
  return {
    routing_key: extractPagerDutyRoutingKey(url),
    event_action: eventAction,
    dedup_key: dedupKey,
    payload: {
      summary,
      severity: pagerDutySeverity(payload),
      source,
      component: payload.purger,
      group: "webhook-purgers",
      class: payload.kind,
      custom_details: {
        purger: payload.purger,
        purgerLabel: payload.purgerLabel,
        kind: payload.kind,
        status: payload.status,
        message: payload.message,
        since: payload.since,
        test: !!payload.test,
      },
    },
    client: "HIMS Purger Alerts",
    client_url: payload.dashboardUrl,
  };
}

function buildSlackBody(payload: PurgerAlertWebhookPayload): unknown {
  const isAlert = payload.status === "alerting";
  const color = isAlert ? SEVERITY_COLOR_HEX.alerting : SEVERITY_COLOR_HEX.healthy;
  const headline = isAlert
    ? `:rotating_light: ${payload.purgerLabel} alert`
    : `:white_check_mark: ${payload.purgerLabel} recovered`;
  const fallbackText = payload.test
    ? `[TEST] ${headline} — ${payload.message}`
    : `${headline} — ${payload.message}`;
  const fields: Array<{ type: "mrkdwn"; text: string }> = [
    { type: "mrkdwn", text: `*Purger*\n${payload.purgerLabel}` },
    { type: "mrkdwn", text: `*Kind*\n${payload.kind}` },
    { type: "mrkdwn", text: `*Status*\n${payload.status}` },
    { type: "mrkdwn", text: `*Since*\n${payload.since}` },
  ];
  return {
    text: fallbackText,
    attachments: [
      {
        color,
        blocks: [
          {
            type: "header",
            text: { type: "plain_text", text: headline, emoji: true },
          },
          {
            type: "section",
            text: { type: "mrkdwn", text: payload.message },
          },
          { type: "section", fields },
          {
            type: "actions",
            elements: [
              {
                type: "button",
                text: { type: "plain_text", text: "View dashboard", emoji: true },
                url: payload.dashboardUrl,
                style: isAlert ? "danger" : "primary",
              },
            ],
          },
          ...(payload.test
            ? [
                {
                  type: "context",
                  elements: [
                    { type: "mrkdwn", text: ":test_tube: Synthetic test alert" },
                  ],
                },
              ]
            : []),
        ],
      },
    ],
  };
}

function buildTeamsBody(payload: PurgerAlertWebhookPayload): unknown {
  const isAlert = payload.status === "alerting";
  const themeColor = (isAlert
    ? SEVERITY_COLOR_HEX.alerting
    : SEVERITY_COLOR_HEX.healthy
  ).replace(/^#/, "");
  const summary = isAlert
    ? `${payload.purgerLabel} alert`
    : `${payload.purgerLabel} recovered`;
  const title = payload.test ? `[TEST] ${summary}` : summary;
  return {
    "@type": "MessageCard",
    "@context": "https://schema.org/extensions",
    summary,
    themeColor,
    title,
    text: payload.message,
    sections: [
      {
        activityTitle: payload.purgerLabel,
        activitySubtitle: payload.kind,
        facts: [
          { name: "Purger", value: payload.purgerLabel },
          { name: "Kind", value: payload.kind },
          { name: "Status", value: payload.status },
          { name: "Since", value: payload.since },
          ...(payload.test ? [{ name: "Test", value: "true" }] : []),
        ],
        markdown: true,
      },
    ],
    potentialAction: [
      {
        "@type": "OpenUri",
        name: "View dashboard",
        targets: [{ os: "default", uri: payload.dashboardUrl }],
      },
    ],
  };
}

/**
 * Google Chat incoming webhook body. Chat doesn't accept Slack/Teams
 * shapes — it wants a `cardsV2` array whose card has a header (title,
 * subtitle, optional avatar) and one or more sections of widgets.
 *
 * We encode severity two ways so it reads well even in Chat clients
 * that strip colour:
 *   - The header title is prefixed with a severity emoji (red siren
 *     for alerts, green check for recoveries) — guaranteed to render.
 *   - The Status decoratedText widget carries a `materialIcon` with a
 *     severity-appropriate name so modern Chat clients show a
 *     coloured glyph next to the status row.
 */
function buildGoogleChatBody(payload: PurgerAlertWebhookPayload): unknown {
  const isAlert = payload.status === "alerting";
  const severityIcon = isAlert ? "🚨" : "✅";
  const verb = isAlert ? "alert" : "recovered";
  const baseTitle = `${severityIcon} ${payload.purgerLabel} ${verb}`;
  const title = payload.test ? `[TEST] ${baseTitle}` : baseTitle;
  const cardId = payload.test
    ? `hims-purger-${payload.purger}-test`
    : `hims-purger-${payload.purger}`;
  return {
    cardsV2: [
      {
        cardId,
        card: {
          header: {
            title,
            subtitle: payload.message,
            imageType: "CIRCLE",
          },
          sections: [
            {
              widgets: [
                {
                  decoratedText: {
                    topLabel: "Status",
                    text: payload.status,
                    startIcon: {
                      materialIcon: {
                        name: isAlert ? "warning" : "check_circle",
                      },
                    },
                  },
                },
                {
                  decoratedText: {
                    topLabel: "Kind",
                    text: payload.kind,
                  },
                },
                {
                  decoratedText: {
                    topLabel: "Since",
                    text: payload.since,
                  },
                },
                {
                  buttonList: {
                    buttons: [
                      {
                        text: "View dashboard",
                        onClick: {
                          openLink: { url: payload.dashboardUrl },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    ],
  };
}

/**
 * Discord incoming webhook body. Discord doesn't accept the
 * Slack/Teams/Chat shapes — it wants a top-level `content` string
 * and/or an `embeds` array. We emit a single embed:
 *   - `color` is the severity side-bar colour as a decimal integer
 *     (red for alerts, green for recoveries).
 *   - `title` is the purger label plus "alert"/"recovered" and links to
 *     the dashboard via the embed `url` (clickable title).
 *   - `description` carries the human-readable message.
 *   - `fields` show Status / Kind / Since inline.
 * The top-level `content` repeats the headline so the message still
 * reads well in notification previews that strip the embed.
 */
function buildDiscordBody(payload: PurgerAlertWebhookPayload): unknown {
  const isAlert = payload.status === "alerting";
  const color = isAlert
    ? SEVERITY_COLOR_INT.alerting
    : SEVERITY_COLOR_INT.healthy;
  const verb = isAlert ? "alert" : "recovered";
  const baseTitle = `${payload.purgerLabel} ${verb}`;
  const title = payload.test ? `[TEST] ${baseTitle}` : baseTitle;
  const content = payload.test ? `[TEST] ${baseTitle}` : baseTitle;
  return {
    content,
    embeds: [
      {
        title,
        url: payload.dashboardUrl,
        description: payload.message,
        color,
        fields: [
          { name: "Status", value: payload.status, inline: true },
          { name: "Kind", value: payload.kind, inline: true },
          { name: "Since", value: payload.since, inline: true },
        ],
      },
    ],
  };
}

export function formatPurgerAlertWebhookBody(
  url: string,
  payload: PurgerAlertWebhookPayload,
): FormattedWebhookBody {
  const provider = detectWebhookProvider(url);
  if (provider === "slack") {
    return { provider, body: buildSlackBody(payload) };
  }
  if (provider === "teams") {
    return { provider, body: buildTeamsBody(payload) };
  }
  if (provider === "pagerduty") {
    return { provider, body: buildPagerDutyBody(url, payload) };
  }
  if (provider === "opsgenie") {
    return { provider, body: buildOpsgenieBody(payload) };
  }
  if (provider === "google_chat") {
    return { provider, body: buildGoogleChatBody(payload) };
  }
  if (provider === "discord") {
    return { provider, body: buildDiscordBody(payload) };
  }
  return { provider, body: payload };
}

/** Outcome of a single webhook POST attempt — returned so the caller can
 *  both aggregate counts AND persist a per-URL delivery row (Task #1286). */
export interface PurgerWebhookPostResult {
  ok: boolean;
  /** HTTP status code returned, or null if the request never reached an
   *  HTTP response (network error / abort / timeout). */
  statusCode: number | null;
  /** Short human-readable error string when `ok` is false. */
  error: string | null;
  /** Task #1332 — the exact `X-HIMS-Signature` header value POSTed
   *  (`t=<unix-seconds>,v1=<hex-hmac>`) when a signing secret was
   *  configured. `null` when the legacy/test caller did not pass a
   *  secret. Persisted into the audit log so admins can prove the
   *  signature we actually sent for any historical delivery. */
  signature: string | null;
  /** Task #1332 — short snippet of the response body returned by the
   *  receiver (capped at 500 bytes). Useful for "we sent it, they
   *  acked it with this body" disputes. `null` when the response had
   *  no readable body. */
  responseSnippet: string | null;
}

/**
 * POST a small JSON payload to a single webhook URL. Errors and
 * non-2xx responses count as failures; we log and keep going so one
 * broken integration cannot block alerts to the rest. Times out
 * aggressively because purger ticks run every minute and we don't
 * want a hung Slack incident to cascade into a stuck scheduler.
 */
export async function postPurgerAlertWebhook(
  url: string,
  payload: PurgerAlertWebhookPayload,
  /**
   * Task #1288 — HMAC signing secret. When provided we sign the request
   * body the same way the public webhook subscriber pipeline does
   * (`signPayload`) and emit the resulting `t=...,v1=...` value in
   * `X-HIMS-Signature`, plus the bare unix-seconds timestamp in
   * `X-HIMS-Timestamp` for receivers that prefer the two pieces split.
   * The secret is OPTIONAL only because some legacy/test callers don't
   * have one yet — production callers always pass it.
   */
  signingSecret?: string,
): Promise<PurgerWebhookPostResult> {
  const ctrl = new AbortController();
  // Task #1364 — track whether the abort was triggered by our own
  // deadline timer (a timeout) vs an unrelated network failure so the
  // catch block can surface "Timed out after Ns" instead of the
  // generic, opaque "The operation was aborted" string that
  // AbortController hands back. Admins can then tell at a glance
  // whether a Slack/PagerDuty URL is too slow vs DNS/TCP-broken.
  let timedOutByDeadline = false;
  const timer = setTimeout(() => {
    timedOutByDeadline = true;
    ctrl.abort();
  }, WEBHOOK_TIMEOUT_MS);
  try {
    // Task #1287 — pre-format the payload for well-known providers
    // (Slack/Teams) before signing/sending so receivers get a native
    // card, while generic URLs still receive the original JSON shape.
    const { body: formattedBody } = formatPurgerAlertWebhookBody(url, payload);
    const body = JSON.stringify(formattedBody);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "HIMS-PurgerAlerts/1.0",
    };
    // Task #1288 — sign the actual bytes we POST (the formatted body)
    // so receivers verifying X-HIMS-Signature against the raw request
    // body succeed for Slack/Teams shapes too.
    let signature: string | null = null;
    if (signingSecret) {
      const ts = Math.floor(Date.now() / 1000).toString();
      headers["X-HIMS-Timestamp"] = ts;
      signature = signPayload(signingSecret, body, ts);
      headers["X-HIMS-Signature"] = signature;
    }
    const res = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal: ctrl.signal,
    });
    // Always read a short snippet of the response body — even on 2xx
    // some receivers (Slack acks "ok", PagerDuty echoes a dedup_key)
    // include useful confirmation we want to preserve in the audit log.
    let bodySnippet = "";
    try {
      bodySnippet = (await res.text()).slice(0, 500);
    } catch {
      bodySnippet = "";
    }
    if (res.ok) {
      return {
        ok: true,
        statusCode: res.status,
        error: null,
        signature,
        responseSnippet: bodySnippet || null,
      };
    }
    // The body snippet read above is reused here for the error path —
    // Slack returns "no_active_hook", PagerDuty returns a JSON error
    // object, etc., and surfacing it lets admins self-diagnose.
    const errorMsg = bodySnippet
      ? `HTTP ${res.status}: ${bodySnippet}`
      : `HTTP ${res.status}`;
    return {
      ok: false,
      statusCode: res.status,
      error: errorMsg,
      signature,
      responseSnippet: bodySnippet || null,
    };
  } catch (e) {
    // Task #1364 — when the failure was triggered by our own deadline
    // timer we synthesize a human-readable "Timed out after Ns"
    // string so the per-URL grid, "Last test results" list, and the
    // persisted audit row all distinguish a slow endpoint from a real
    // network / DNS / TCP failure. Otherwise fall through to whatever
    // the underlying fetch error reported.
    const reason = timedOutByDeadline
      ? `Timed out after ${Math.round(WEBHOOK_TIMEOUT_MS / 1000)}s`
      : e instanceof Error
        ? e.message
        : typeof e === "string"
          ? e
          : "Network error";
    return {
      ok: false,
      statusCode: null,
      error: reason,
      // Even though no HTTP response came back, the signature WAS
      // computed and sent in the request headers — preserve it so the
      // audit log still proves what we tried to send.
      signature: null,
      responseSnippet: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function recordWebhookDelivery(
  url: string,
  purger: PurgerType,
  kind: PurgerAlertWebhookPayload["kind"] | "test",
  result: PurgerWebhookPostResult,
  sentAt: Date,
  /** Task #1349 — JSON payload we attempted to POST (already-serialized
   *  string). Persisted so a failed row can be "resent" later with a
   *  fresh signature/timestamp. */
  requestBody?: PurgerAlertWebhookPayload | null,
): Promise<void> {
  try {
    await ensureAlertDeliveryTable();
    const requestBodyJson =
      requestBody === undefined || requestBody === null
        ? null
        : JSON.stringify(requestBody);
    await db.execute(sql`
      INSERT INTO webhook_purger_alert_delivery
        (url, purger, kind, success, status_code, error,
         signature, response_snippet, request_body, sent_at)
      VALUES
        (${url}, ${purger}, ${kind}, ${result.ok},
         ${result.statusCode}, ${result.error},
         ${result.signature}, ${result.responseSnippet},
         ${requestBodyJson},
         ${sentAt.toISOString()}::timestamptz)
    `);
  } catch {
    // Best-effort logging; do not let a delivery-log write failure
    // mask the actual alert send result.
  }
}

interface SendToWebhooksRecordCtx {
  /** Persist each per-URL attempt under this kind for the delivery log. */
  recordKind: PurgerAlertWebhookPayload["kind"] | "test";
  sentAt: Date;
}

/**
 * Task #693 — env-var fallback webhook channels. Mirrors the pattern in
 * `services/public-api/purger-failure-alerts.ts` so the stall-watcher
 * pages on-call through the same Slack incoming-webhook + generic JSON
 * webhook URLs the out-of-band failure alerter already supports, even
 * when SMTP is down and no admin has wired a URL into the singleton
 * `alert_webhook_urls` settings list.
 *
 * The URLs are added to the dispatch fan-out alongside the admin-saved
 * `settings.webhookUrls`. Each URL is POSTed best-effort independently
 * (one broken channel cannot block the others), and the auto-format
 * detection in `formatPurgerAlertWebhookBody` shapes the body for
 * Slack vs. generic JSON automatically. The deduplication below means
 * an admin who explicitly pastes the env URL into the settings list
 * still only receives one POST per transition.
 */
function readEnvAlertWebhookUrls(): string[] {
  const out: string[] = [];
  const slack = process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"];
  if (typeof slack === "string" && slack.trim()) out.push(slack.trim());
  const generic = process.env["PURGER_ALERT_WEBHOOK_URL"];
  if (typeof generic === "string" && generic.trim()) out.push(generic.trim());
  return out;
}

function mergeDispatchWebhookUrls(configured: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const u of [...configured, ...readEnvAlertWebhookUrls()]) {
    if (!seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
  }
  return out;
}

async function sendToWebhooks(
  urls: string[],
  payload: PurgerAlertWebhookPayload,
  recordCtx?: SendToWebhooksRecordCtx,
  /** Task #1288 — HMAC secret used to sign every per-URL POST. */
  signingSecret?: string,
): Promise<{
  sent: number;
  failed: number;
  results: Array<{ url: string } & PurgerWebhookPostResult>;
}> {
  if (urls.length === 0) return { sent: 0, failed: 0, results: [] };
  const results = await Promise.all(
    urls.map(async (u) => ({
      url: u,
      ...(await postPurgerAlertWebhook(u, payload, signingSecret)),
    })),
  );
  let sent = 0;
  let failed = 0;
  for (const r of results) {
    if (r.ok) sent += 1;
    else failed += 1;
  }
  if (recordCtx) {
    // Persist per-URL outcomes so the Administration panel can render
    // last-success / last-error per destination. Sequenced inside one
    // Promise.all so we don't slow the alert path linearly with the
    // URL count.
    await Promise.all(
      results.map((r) =>
        recordWebhookDelivery(
          r.url,
          payload.purger,
          recordCtx.recordKind,
          {
          ok: r.ok,
          statusCode: r.statusCode,
          error: r.error,
          signature: r.signature,
          responseSnippet: r.responseSnippet,
        },
          recordCtx.sentAt,
          // Task #1349 — persist the JSON payload so a failed row can
          // be re-POSTed verbatim from the audit log later.
          payload,
        ),
      ),
    );
  }
  return { sent, failed, results };
}

/** Per-URL summary surfaced in the Purger Alerts panel (Task #1286). */
export interface PurgerWebhookDeliverySummary {
  url: string;
  /** Most recent successful POST timestamp (any kind), or null. */
  lastSuccessAt: string | null;
  /** Status code of the most recent successful POST, or null. */
  lastSuccessStatusCode: number | null;
  /** Most recent failed POST timestamp, or null. */
  lastErrorAt: string | null;
  /** Status code of the most recent failed POST (null on network error). */
  lastErrorStatusCode: number | null;
  /** Short error string from the most recent failed POST, or null. */
  lastErrorMessage: string | null;
  /** Most recent attempt of any outcome — useful so admins can spot
   *  URLs that haven't been exercised since they were added. */
  lastAttemptAt: string | null;
  /** Task #1355 — which formatted payload shape this URL will receive,
   *  derived from the same hostname detection used at POST time so the
   *  Purger Alerts settings UI can render a "Slack" / "Teams" /
   *  "PagerDuty" / "Generic" badge per row. */
  provider: FormattedWebhookProvider;
  /** Task #1355 — true only when `provider === "pagerduty"` AND the
   *  URL is missing a `routing_key` (no query param, no path suffix).
   *  PagerDuty will reject every POST in that state, so the UI surfaces
   *  an inline warning before the next incident fires. */
  pagerDutyRoutingKeyMissing: boolean;
  /** Task #1360 — true when the URL is on `hooks.slack.com` but the
   *  path is not the full `/services/<team>/<channel>/<token>` shape
   *  Slack requires. Slack will reject every POST otherwise. */
  slackPathMalformed: boolean;
  /** Task #1360 — true when the URL has a Teams-shaped path
   *  (`/webhookb2/...`) but the hostname is not on the expected
   *  `*.webhook.office.com` pattern. Teams will reject every POST
   *  otherwise. */
  teamsHostUnexpected: boolean;
  /** Task #1423 — true when the URL is on a Discord webhook host
   *  (`discord.com`/`discordapp.com`) but the path is not the full
   *  `/api/webhooks/<id>/<token>` shape Discord requires. Discord will
   *  reject every POST otherwise. */
  discordPathMalformed: boolean;
  /** Task #1417 — true when the URL is on the correct Teams host
   *  (`*.webhook.office.com`) but the path is not the full
   *  `/webhookb2/<guid>@<tenant>/IncomingWebhook/<id>/<conn>` shape
   *  Teams requires. Teams will reject every POST otherwise. */
  teamsPathMalformed: boolean;
  /**
   * Task #1374 — true when the trailing
   * `SIGNATURE_REJECTED_WINDOW_SIZE` attempts for this URL are *all*
   * 401/403 failures AND at least one of those rows carries a
   * non-empty response snippet from the receiver. That combination is
   * a strong signal the receiver's signature-verification step is
   * rejecting our HMAC (rotated secret, wrong env, etc.) — every alert
   * we POST is being silently dropped on the floor for this URL even
   * though the network round-trip succeeds. The Purger Alerts panel
   * lights up a dedicated banner so admins know to re-paste the
   * signing secret on the receiver side instead of digging through
   * the audit log.
   */
  signatureRejected: boolean;
  /** Task #1374 — size of the trailing window evaluated when computing
   *  `signatureRejected`. Surfaced so the UI can show "all 3 of the
   *  last 3 attempts" instead of hard-coding the number client-side. */
  signatureRejectionWindowSize: number;
  /** Task #1374 — distinct HTTP status codes seen in the trailing
   *  window when `signatureRejected` is true (e.g. `[401]` or
   *  `[401, 403]`), so the banner can tell admins exactly which
   *  rejection code the receiver returned. Empty array when not
   *  rejected. */
  signatureRejectionStatusCodes: number[];
}

/**
 * Task #1374 — number of trailing attempts evaluated when flagging a
 * URL as "signature rejected". Three is enough to rule out a single
 * stale POST while still alerting admins quickly after a secret
 * rotation goes wrong. Exported for tests + UI hint text.
 */
export const SIGNATURE_REJECTED_WINDOW_SIZE = 3;

/** HTTP status codes considered signature-rejection responses. */
const SIGNATURE_REJECTED_STATUS_CODES = new Set<number>([401, 403]);

interface DeliveryRowDb {
  url: string;
  success: boolean;
  status_code: number | null;
  error: string | null;
  sent_at: string | Date;
  // Task #1374 — response_snippet is needed to detect that the
  // receiver actually wrote a reason for the rejection (i.e. it's not
  // a bare reverse-proxy 401 from an upstream we never reached).
  response_snippet: string | null;
}

/**
 * Aggregate per-URL last-success / last-error from the delivery log.
 * Always returns a row for every URL in `urls` (in input order), even
 * if the URL has never been exercised — admins should see "never
 * delivered" rather than a missing entry.
 */
export async function listWebhookDeliverySummaries(
  urls: string[],
): Promise<PurgerWebhookDeliverySummary[]> {
  await ensureAlertDeliveryTable();
  if (urls.length === 0) return [];
  // Drizzle's tagged-template interpolates a JS array as a comma-
  // separated parameter list, which Postgres reads as a `record` and
  // refuses to cast to `text[]` ("cannot cast type record to text[]").
  // Build an explicit IN-list of one parameter per URL so each value
  // is bound as a TEXT scalar — same effect as ANY(::text[]) without
  // the cast trap, and Task #1286 explicitly needs to query several
  // URLs at once when admins configure more than one webhook.
  const inList = sql.join(
    urls.map((u) => sql`${u}`),
    sql`, `,
  );
  const r = await db.execute(sql`
    SELECT url, success, status_code, error, sent_at, response_snippet
      FROM webhook_purger_alert_delivery
     WHERE url IN (${inList})
     ORDER BY sent_at DESC
     LIMIT 5000
  `);
  const rows = (r.rows as unknown as DeliveryRowDb[]) ?? [];
  const toIso = (v: string | Date): string =>
    v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  const byUrl = new Map<
    string,
    {
      lastSuccess: DeliveryRowDb | null;
      lastError: DeliveryRowDb | null;
      lastAttempt: DeliveryRowDb | null;
      // Task #1374 — trailing window of the most recent attempts (any
      // outcome) used to detect a sustained signature-rejection
      // pattern. Capped at SIGNATURE_REJECTED_WINDOW_SIZE.
      trailing: DeliveryRowDb[];
    }
  >();
  for (const u of urls) {
    byUrl.set(u, {
      lastSuccess: null,
      lastError: null,
      lastAttempt: null,
      trailing: [],
    });
  }
  // rows are pre-sorted DESC, so the first match per URL/outcome wins.
  for (const row of rows) {
    const slot = byUrl.get(row.url);
    if (!slot) continue;
    if (!slot.lastAttempt) slot.lastAttempt = row;
    if (row.success && !slot.lastSuccess) slot.lastSuccess = row;
    if (!row.success && !slot.lastError) slot.lastError = row;
    if (slot.trailing.length < SIGNATURE_REJECTED_WINDOW_SIZE) {
      slot.trailing.push(row);
    }
  }
  return urls.map((u) => {
    const slot = byUrl.get(u)!;
    const provider = detectWebhookProvider(u);
    const pagerDutyRoutingKeyMissing =
      provider === "pagerduty" && extractPagerDutyRoutingKey(u) === "";
    // Task #1360 — extend the same inline-warning pattern to Slack
    // (host=hooks.slack.com but path is not /services/<team>/<channel>/<token>)
    // and Teams (Teams-shaped path but host not on *.webhook.office.com).
    const slackPathMalformed = detectSlackPathMalformed(u);
    const teamsHostUnexpected = detectTeamsHostUnexpected(u);
    // Task #1423 — extend the same inline-warning pattern to Discord
    // (host=discord.com/discordapp.com but path is not the full
    // /api/webhooks/<id>/<token> shape).
    const discordPathMalformed = detectDiscordPathMalformed(u);
    // Task #1417 — Teams URL on the correct host but whose path isn't
    // the full /webhookb2/<guid>@<tenant>/IncomingWebhook/<id>/<conn>
    // shape Teams requires.
    const teamsPathMalformed = detectTeamsPathMalformed(u);
    // Task #1374 — only flag signature rejection when the trailing
    // window is fully populated AND every row in it is a 401/403
    // failure AND at least one of those rows carries a non-empty
    // response snippet (so we're confident the receiver itself wrote
    // the rejection, not a generic upstream proxy). This avoids false
    // positives on the very first POST after a URL is added.
    let signatureRejected = false;
    const statusCodesSeen = new Set<number>();
    if (slot.trailing.length === SIGNATURE_REJECTED_WINDOW_SIZE) {
      let anyNonEmptySnippet = false;
      let allRejections = true;
      for (const row of slot.trailing) {
        const code = row.status_code ?? -1;
        if (row.success || !SIGNATURE_REJECTED_STATUS_CODES.has(code)) {
          allRejections = false;
          break;
        }
        statusCodesSeen.add(code);
        if (typeof row.response_snippet === "string"
          && row.response_snippet.trim() !== "") {
          anyNonEmptySnippet = true;
        }
      }
      signatureRejected = allRejections && anyNonEmptySnippet;
    }
    return {
      url: u,
      lastSuccessAt: slot.lastSuccess ? toIso(slot.lastSuccess.sent_at) : null,
      lastSuccessStatusCode: slot.lastSuccess?.status_code ?? null,
      lastErrorAt: slot.lastError ? toIso(slot.lastError.sent_at) : null,
      lastErrorStatusCode: slot.lastError?.status_code ?? null,
      lastErrorMessage: slot.lastError?.error ?? null,
      lastAttemptAt: slot.lastAttempt ? toIso(slot.lastAttempt.sent_at) : null,
      provider,
      pagerDutyRoutingKeyMissing,
      slackPathMalformed,
      teamsHostUnexpected,
      discordPathMalformed,
      teamsPathMalformed,
      signatureRejected,
      signatureRejectionWindowSize: SIGNATURE_REJECTED_WINDOW_SIZE,
      signatureRejectionStatusCodes: signatureRejected
        ? [...statusCodesSeen].sort((a, b) => a - b)
        : [],
    };
  });
}

/**
 * Task #1332 — full per-delivery audit log row. Surfaced in the
 * Administration → Webhook Purger Alerts panel so admins can prove
 * "we sent this signature for this delivery on this date" when a
 * downstream team disputes an alert. Also covers Task #1302's
 * "history drawer" use case via the `url` filter on the paginated
 * `listWebhookAlertDeliveries` call.
 */
export interface PurgerWebhookDeliveryAuditRow {
  id: number;
  url: string;
  purger: PurgerType;
  kind: "stall" | "consecutive_failures" | "recovery" | "test";
  success: boolean;
  statusCode: number | null;
  /** The exact `X-HIMS-Signature` header value POSTed
   *  (`t=<unix>,v1=<hex-hmac>`), or null for legacy / network-error rows. */
  signature: string | null;
  /** Short snippet of the response body returned by the receiver. */
  responseSnippet: string | null;
  /** Short error string (HTTP status + body, or network error). */
  error: string | null;
  sentAt: string;
}

export interface PurgerWebhookDeliveryAuditPage {
  rows: PurgerWebhookDeliveryAuditRow[];
  hasMore: boolean;
  limit: number;
  offset: number;
  /**
   * Task #1352 — totals for the trailing window of `limit` most-recent
   * attempts that match the same url/purger/date filters, **ignoring**
   * the `success` toggle so the dialog header can show "X failures /
   * Y attempts" even when the visible page is narrowed to failures only.
   * Only populated when `offset === 0`; null otherwise to avoid
   * misleading counts on deep-paginated views.
   */
  windowAttempts: number | null;
  windowFailures: number | null;
}

/**
 * Task #1369 — count helper so the "Download CSV" button can show
 * "(N rows)" next to it before the admin clicks. Mirrors the filter
 * parsing of `listWebhookAlertDeliveries` (url/purger/success/from/to)
 * so the badge matches what the export will actually include. Returns
 * the true filtered total uncapped by the export limit, so the UI can
 * separately render a "> 10k, will be clipped" warning when needed.
 */
export async function countWebhookAlertDeliveries(
  opts: {
    url?: string;
    purger?: PurgerType;
    success?: boolean;
    from?: string | Date;
    to?: string | Date;
  } = {},
): Promise<number> {
  await ensureAlertDeliveryTable();
  const conds: ReturnType<typeof sql>[] = [];
  if (typeof opts.url === "string" && opts.url.trim()) {
    conds.push(sql`url = ${opts.url.trim()}`);
  }
  if (
    opts.purger === "delivery_body" ||
    opts.purger === "shared_view_events" ||
    opts.purger === "filter_rescue"
  ) {
    conds.push(sql`purger = ${opts.purger}`);
  }
  if (typeof opts.success === "boolean") {
    conds.push(sql`success = ${opts.success}`);
  }
  const toDate = (v: string | Date | undefined): Date | null => {
    if (v === undefined) return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const fromD = toDate(opts.from);
  const toD = toDate(opts.to);
  if (fromD) conds.push(sql`sent_at >= ${fromD.toISOString()}::timestamptz`);
  if (toD) conds.push(sql`sent_at <= ${toD.toISOString()}::timestamptz`);
  const where =
    conds.length === 0 ? sql`` : sql`WHERE ${sql.join(conds, sql` AND `)}`;
  const r = await db.execute(sql`
    SELECT COUNT(*)::bigint AS n
      FROM webhook_purger_alert_delivery
     ${where}
  `);
  const row = (r.rows as unknown as Array<{ n: number | string | null }>)[0];
  return Number(row?.n ?? 0);
}

interface DeliveryAuditRowDb {
  id: number | string;
  url: string;
  purger: string;
  kind: string;
  success: boolean;
  status_code: number | null;
  signature: string | null;
  response_snippet: string | null;
  error: string | null;
  sent_at: string | Date;
}

/**
 * Page through the per-delivery audit log, newest first. Optional
 * filters narrow by URL, purger, success outcome, or sent-at window so
 * admins can drill into a specific Slack channel or a single incident.
 */
export async function listWebhookAlertDeliveries(
  opts: {
    limit?: number;
    offset?: number;
    url?: string;
    purger?: PurgerType;
    success?: boolean;
    from?: string | Date;
    to?: string | Date;
    // Task #1350 — CSV export route opts into a higher per-call cap so
    // an incident-ticket export can include the full retention window
    // (bounded by DEFAULT_DELIVERY_MAX_ROWS so the audit table can't
    // OOM the response). The interactive panel keeps the 200-row cap.
    maxLimit?: number;
  } = {},
): Promise<PurgerWebhookDeliveryAuditPage> {
  await ensureAlertDeliveryTable();
  const cap = Math.max(
    1,
    Math.min(DEFAULT_DELIVERY_MAX_ROWS, Number(opts.maxLimit) || 200),
  );
  const limit = Math.min(cap, Math.max(1, Number(opts.limit) || 50));
  const offset = Math.max(0, Number(opts.offset) || 0);
  const conds: ReturnType<typeof sql>[] = [];
  if (typeof opts.url === "string" && opts.url.trim()) {
    conds.push(sql`url = ${opts.url.trim()}`);
  }
  if (
    opts.purger === "delivery_body" ||
    opts.purger === "shared_view_events" ||
    opts.purger === "filter_rescue"
  ) {
    conds.push(sql`purger = ${opts.purger}`);
  }
  // Task #1340 — `success=true` / `success=false` narrows the SQL filter
  // so admins can scope the audit log to "failures only" without padding
  // the page with green rows.
  if (typeof opts.success === "boolean") {
    conds.push(sql`success = ${opts.success}`);
  }
  const toDate = (v: string | Date | undefined): Date | null => {
    if (v === undefined) return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const fromD = toDate(opts.from);
  const toD = toDate(opts.to);
  if (fromD) conds.push(sql`sent_at >= ${fromD.toISOString()}::timestamptz`);
  if (toD) conds.push(sql`sent_at <= ${toD.toISOString()}::timestamptz`);
  const where =
    conds.length === 0 ? sql`` : sql`WHERE ${sql.join(conds, sql` AND `)}`;
  const r = await db.execute(sql`
    SELECT id, url, purger, kind, success, status_code, signature,
           response_snippet, error, sent_at
      FROM webhook_purger_alert_delivery
     ${where}
     ORDER BY sent_at DESC, id DESC
     LIMIT ${limit + 1}
     OFFSET ${offset}
  `);
  const raw = (r.rows as unknown as DeliveryAuditRowDb[]) ?? [];
  const hasMore = raw.length > limit;
  const slice = hasMore ? raw.slice(0, limit) : raw;
  // Task #1352 — compute "X failures / Y attempts" totals for the trailing
  // `limit` window using the same filters EXCEPT `success`, so the dialog
  // header shows the at-a-glance health of the recent window regardless
  // of whether the "Failures only" toggle is on.
  let windowAttempts: number | null = null;
  let windowFailures: number | null = null;
  if (offset === 0) {
    const totalsConds: ReturnType<typeof sql>[] = [];
    if (typeof opts.url === "string" && opts.url.trim()) {
      totalsConds.push(sql`url = ${opts.url.trim()}`);
    }
    if (
      opts.purger === "delivery_body" ||
      opts.purger === "shared_view_events" ||
      opts.purger === "filter_rescue"
    ) {
      totalsConds.push(sql`purger = ${opts.purger}`);
    }
    if (fromD) totalsConds.push(sql`sent_at >= ${fromD.toISOString()}::timestamptz`);
    if (toD) totalsConds.push(sql`sent_at <= ${toD.toISOString()}::timestamptz`);
    const totalsWhere =
      totalsConds.length === 0
        ? sql``
        : sql`WHERE ${sql.join(totalsConds, sql` AND `)}`;
    const totalsRes = await db.execute(sql`
      SELECT
        COUNT(*)::int AS attempts,
        COUNT(*) FILTER (WHERE success = false)::int AS failures
      FROM (
        SELECT success
          FROM webhook_purger_alert_delivery
         ${totalsWhere}
         ORDER BY sent_at DESC, id DESC
         LIMIT ${limit}
      ) AS recent
    `);
    const totalsRow =
      (totalsRes.rows as unknown as Array<{
        attempts: number | string | null;
        failures: number | string | null;
      }>)[0] ?? null;
    if (totalsRow) {
      windowAttempts = Number(totalsRow.attempts ?? 0);
      windowFailures = Number(totalsRow.failures ?? 0);
    } else {
      windowAttempts = 0;
      windowFailures = 0;
    }
  }
  const toIso = (v: string | Date): string =>
    v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  const rows: PurgerWebhookDeliveryAuditRow[] = slice.map((row) => {
    const purger: PurgerType =
      row.purger === "shared_view_events" || row.purger === "filter_rescue"
        ? row.purger
        : "delivery_body";
    const kind: PurgerWebhookDeliveryAuditRow["kind"] =
      row.kind === "recovery" ||
      row.kind === "consecutive_failures" ||
      row.kind === "test"
        ? row.kind
        : "stall";
    return {
      id: Number(row.id),
      url: row.url,
      purger,
      kind,
      success: !!row.success,
      statusCode: row.status_code === null ? null : Number(row.status_code),
      signature: row.signature ?? null,
      responseSnippet: row.response_snippet ?? null,
      error: row.error ?? null,
      sentAt: toIso(row.sent_at),
    };
  });
  return {
    rows,
    hasMore,
    limit,
    offset,
    windowAttempts,
    windowFailures,
  };
}

/**
 * Task #1349 — resend a single failed webhook delivery from the audit
 * log. Admins click "Resend" on a failed row in the Administration →
 * Webhook Purger Alerts panel to recover from a downstream outage
 * without waiting for the next scheduler tick.
 *
 * Behaviour:
 *   - The original row must exist, must be a failure (success=false),
 *     and must have a persisted request body (rows from before this
 *     task shipped will be NULL and produce a clear error).
 *   - The original JSON payload is re-POSTed to the original URL with
 *     a fresh signature/timestamp (the current signing secret is used,
 *     so a rotated secret applies to the resend automatically).
 *   - A NEW audit row is appended for the resend attempt — the
 *     original row is left untouched so the history of "we tried, it
 *     failed, then we resent" is preserved.
 *   - The resend row's `kind` matches the original row's `kind` so
 *     filters and metrics keep their existing meaning.
 */
export type ResendDeliveryFailure =
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "not_failed" }
  | { ok: false; reason: "no_payload" }
  | { ok: false; reason: "no_signing_secret" };

export interface ResendDeliverySuccess {
  ok: true;
  /** Newly-appended audit row for the resend attempt. */
  delivery: PurgerWebhookDeliveryAuditRow;
}

export type ResendDeliveryResult =
  | ResendDeliverySuccess
  | ResendDeliveryFailure;

export async function resendWebhookDelivery(
  id: number,
): Promise<ResendDeliveryResult> {
  await ensureAlertDeliveryTable();
  const r = await db.execute(sql`
    SELECT id, url, purger, kind, success, request_body
      FROM webhook_purger_alert_delivery
     WHERE id = ${id}
     LIMIT 1
  `);
  const row = r.rows[0] as
    | {
        id: number | string;
        url: string;
        purger: string;
        kind: string;
        success: boolean;
        request_body: string | null;
      }
    | undefined;
  if (!row) return { ok: false, reason: "not_found" };
  if (row.success) return { ok: false, reason: "not_failed" };
  if (!row.request_body) return { ok: false, reason: "no_payload" };

  let payload: PurgerAlertWebhookPayload;
  try {
    payload = JSON.parse(row.request_body) as PurgerAlertWebhookPayload;
  } catch {
    return { ok: false, reason: "no_payload" };
  }

  const settings = await getPurgerAlertSettings();
  const signingSecret = settings.signingSecret;
  if (!signingSecret) return { ok: false, reason: "no_signing_secret" };

  const purger: PurgerType =
    row.purger === "shared_view_events" || row.purger === "filter_rescue"
      ? row.purger
      : "delivery_body";
  const kind: PurgerAlertWebhookPayload["kind"] | "test" =
    row.kind === "recovery" ||
    row.kind === "consecutive_failures" ||
    row.kind === "test"
      ? (row.kind as PurgerAlertWebhookPayload["kind"] | "test")
      : "stall";

  const sentAt = new Date();
  const result = await postPurgerAlertWebhook(
    row.url,
    payload,
    signingSecret,
  );
  await recordWebhookDelivery(
    row.url,
    purger,
    kind,
    result,
    sentAt,
    payload,
  );

  // Return the freshly-appended row so the UI can render the new entry
  // immediately without a second round-trip. We fetch by (url, sent_at)
  // to pick up the autogenerated id/serial.
  const inserted = await db.execute(sql`
    SELECT id, url, purger, kind, success, status_code, signature,
           response_snippet, error, sent_at
      FROM webhook_purger_alert_delivery
     WHERE url = ${row.url}
       AND sent_at = ${sentAt.toISOString()}::timestamptz
     ORDER BY id DESC
     LIMIT 1
  `);
  const ins = inserted.rows[0] as unknown as DeliveryAuditRowDb | undefined;
  const toIso = (v: string | Date): string =>
    v instanceof Date ? v.toISOString() : new Date(v).toISOString();
  const delivery: PurgerWebhookDeliveryAuditRow = ins
    ? {
        id: Number(ins.id),
        url: ins.url,
        purger,
        kind:
          ins.kind === "recovery" ||
          ins.kind === "consecutive_failures" ||
          ins.kind === "test"
            ? (ins.kind as PurgerWebhookDeliveryAuditRow["kind"])
            : "stall",
        success: !!ins.success,
        statusCode: ins.status_code === null ? null : Number(ins.status_code),
        signature: ins.signature ?? null,
        responseSnippet: ins.response_snippet ?? null,
        error: ins.error ?? null,
        sentAt: toIso(ins.sent_at),
      }
    : {
        id: 0,
        url: row.url,
        purger,
        kind:
          kind === "test" || kind === "recovery" || kind === "consecutive_failures"
            ? kind
            : "stall",
        success: result.ok,
        statusCode: result.statusCode,
        signature: result.signature,
        responseSnippet: result.responseSnippet,
        error: result.error,
        sentAt: sentAt.toISOString(),
      };
  return { ok: true, delivery };
}

/**
 * Task #1332 + Task #1303 — periodic prune of the per-delivery audit
 * log so the append-only table stays bounded over years of operation.
 *
 * Two retention sources are merged:
 *   - The DB setting `webhook_purger_digest_settings.delivery_retention_days`
 *     (default 30, configurable in the Administration panel — Task #1303).
 *   - The env override WEBHOOK_PURGER_ALERT_DELIVERY_RETENTION_DAYS
 *     (default 90 when no env is set) — Task #1332.
 *
 * When the env override is explicitly set it wins, otherwise the DB
 * setting wins. A hard max-rows cap
 * (WEBHOOK_PURGER_ALERT_DELIVERY_MAX_ROWS, default 10000) then bounds
 * the table independent of age.
 *
 * Rows older than the cutoff are deleted, EXCEPT the latest success
 * and latest error per URL — those are always preserved so the
 * Administration panel can render last-success / last-error per URL
 * even after long quiet periods.
 *
 * Best-effort — failures are logged and the next scheduler tick retries.
 */
export const DEFAULT_DELIVERY_RETENTION_DAYS = 90;
export const DEFAULT_DELIVERY_MAX_ROWS = 10_000;

function readDeliveryRetentionDays(): number {
  return readPositiveInt(
    "WEBHOOK_PURGER_ALERT_DELIVERY_RETENTION_DAYS",
    DEFAULT_DELIVERY_RETENTION_DAYS,
  );
}

function readDeliveryMaxRows(): number {
  return readPositiveInt(
    "WEBHOOK_PURGER_ALERT_DELIVERY_MAX_ROWS",
    DEFAULT_DELIVERY_MAX_ROWS,
  );
}

export interface PrunedDeliveriesStats {
  expiredRemoved: number;
  overflowRemoved: number;
}

export async function pruneOldWebhookDeliveries(
  now: Date = new Date(),
): Promise<PrunedDeliveriesStats> {
  const stats: PrunedDeliveriesStats = {
    expiredRemoved: 0,
    overflowRemoved: 0,
  };
  try {
    await ensureAlertDeliveryTable();
    // Env override wins when explicitly set (preserves the Task #1332
    // ops contract). Otherwise the Administration-panel setting from
    // `webhook_purger_digest_settings` drives retention (Task #1303).
    const envRaw =
      process.env["WEBHOOK_PURGER_ALERT_DELIVERY_RETENTION_DAYS"];
    let days: number;
    if (envRaw != null && envRaw !== "") {
      days = readDeliveryRetentionDays();
    } else {
      try {
        const settings = await getPurgerAlertSettings();
        days = clampDeliveryRetentionDays(settings.deliveryRetentionDays);
      } catch {
        days = readDeliveryRetentionDays();
      }
    }
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    // Latest success + latest error per URL are preserved even if they
    // fall outside the retention window, so the panel can still render
    // last-success / last-error per URL after long quiet periods.
    const expired = await db.execute(sql`
      DELETE FROM webhook_purger_alert_delivery
       WHERE sent_at < ${cutoff.toISOString()}::timestamptz
         AND id NOT IN (
           SELECT DISTINCT ON (url, success) id
             FROM webhook_purger_alert_delivery
            ORDER BY url, success, sent_at DESC, id DESC
         )
    `);
    stats.expiredRemoved = Number(
      (expired as unknown as { rowCount?: number | null }).rowCount ?? 0,
    );

    const maxRows = readDeliveryMaxRows();
    const overflow = await db.execute(sql`
      DELETE FROM webhook_purger_alert_delivery
       WHERE id IN (
         SELECT id FROM webhook_purger_alert_delivery
          ORDER BY sent_at DESC, id DESC
          OFFSET ${maxRows}
       )
    `);
    stats.overflowRemoved = Number(
      (overflow as unknown as { rowCount?: number | null }).rowCount ?? 0,
    );
  } catch (e) {
    console.error(
      "[Webhook Purger Alert] failed to prune delivery log:",
      e,
    );
  }
  return stats;
}

function buildAlertPayload(
  ev: PurgerEvaluationResult,
  link: string,
  since: Date,
): PurgerAlertWebhookPayload {
  return {
    purger: ev.purgerType,
    purgerLabel: PURGER_LABELS[ev.purgerType],
    kind: ev.kind ?? "stall",
    status: "alerting",
    message: ev.message,
    since: since.toISOString(),
    dashboardUrl: link,
  };
}

function buildRecoveryPayload(
  purgerType: PurgerType,
  link: string,
  recoveredAt: Date,
): PurgerAlertWebhookPayload {
  return {
    purger: purgerType,
    purgerLabel: PURGER_LABELS[purgerType],
    kind: "recovery",
    status: "healthy",
    message: `${PURGER_LABELS[purgerType]} has recovered — recorded a successful tick at ${recoveredAt.toISOString()}.`,
    since: recoveredAt.toISOString(),
    dashboardUrl: link,
  };
}

async function loadHistoryFor(
  purgerType: PurgerType,
  consecutiveFailures: number,
): Promise<PurgerTickRecord[]> {
  // We must be able to see at least `consecutiveFailures` rows to evaluate
  // the "N consecutive failures" rule (ceiling 100 per the settings schema),
  // plus a small buffer so we can also locate the most recent successful tick
  // for the stall calculation.
  const limit = Math.max(50, Math.min(200, consecutiveFailures + 20));
  if (purgerType === "delivery_body") {
    const h = await getDeliveryBodyPurgeHistory({ limit });
    return h.runs.map((r) => ({ ranAt: r.ranAt, success: r.status !== "error" }));
  }
  if (purgerType === "shared_view_events") {
    const h = await getSharedViewEventsPurgeHistory({ limit });
    return h.runs.map((r) => ({ ranAt: r.ranAt, success: r.status !== "error" }));
  }
  return loadFilterRescueRuns();
}

/**
 * Synthesize a `PurgerTickRecord[]` for the filter-rescue purger from
 * its singleton state row. Unlike the other two purgers, the
 * filter-rescue purger (Task #538) deliberately doesn't carry a
 * per-tick history table — only the last-tick signal is kept on
 * `webhook_filter_rescue_purge_state`. We have enough data on that
 * row to feed the same `evaluatePurgerAlerts` logic the other purgers
 * use:
 *
 *   - `last_attempt_at`        — newest tick timestamp (any outcome)
 *   - `last_attempt_success`   — outcome of that newest tick
 *   - `last_purge_at`          — newest *successful* tick (so the
 *                                stall window can compare against the
 *                                last success even after a streak of
 *                                failures)
 *   - `consecutive_failures`   — count of failures since the last
 *                                success; mapped to as many synthetic
 *                                failure rows so the consecutive-
 *                                failures rule fires identically
 *
 * If the row hasn't been written yet (fresh install / first replica
 * boot), we return an empty list so the evaluator falls into the
 * "no history" branch and reports healthy — the stall threshold
 * starts ticking once the first attempt has actually been recorded.
 */
async function loadFilterRescueRuns(): Promise<PurgerTickRecord[]> {
  // The state-table bootstrap inside webhooks.ts is idempotent and
  // very cheap on the second call; calling it here lets the alerter
  // run safely even on a replica that has never invoked the purger
  // itself (e.g. a fresh test process).
  await bootstrapWebhooks();
  const r = await db.execute(sql`
    SELECT last_attempt_at, last_attempt_success, last_purge_at,
           consecutive_failures
      FROM webhook_filter_rescue_purge_state
     WHERE id = 1
  `);
  const row = (r as unknown as {
    rows: Array<{
      last_attempt_at: string | Date | null;
      last_attempt_success: boolean | null;
      last_purge_at: string | Date | null;
      consecutive_failures: number | string | null;
    }>;
  }).rows[0];
  if (!row || !row.last_attempt_at) return [];

  const toIso = (v: string | Date): string =>
    v instanceof Date ? v.toISOString() : new Date(v).toISOString();

  const lastAttemptIso = toIso(row.last_attempt_at);
  // Treat unknown success as "ok" — matches the legacy-row coercion
  // applied throughout the purger stack so a row written before the
  // success column was added doesn't masquerade as a failure.
  const success = row.last_attempt_success !== false;
  const lastPurgeIso = row.last_purge_at ? toIso(row.last_purge_at) : null;

  const runs: PurgerTickRecord[] = [];
  if (success) {
    runs.push({ ranAt: lastAttemptIso, success: true });
    return runs;
  }

  // Latest tick was a failure. Synthesize as many failed entries as
  // the streak length so the consecutive-failures rule can fire on a
  // long-running streak even though we only carry one timestamp on
  // the singleton row. Stagger them by 1ms so the descending sort
  // inside the evaluator stays stable. Cap the synthesized array so
  // a runaway streak (or a corrupted state row) doesn't allocate an
  // unbounded list every alert tick — the consecutive-failures rule
  // only needs `threshold` rows to fire and the per-purger threshold
  // is bounded well below this cap.
  const FILTER_RESCUE_FAILURE_SYNTH_CAP = 100;
  const lastMs = new Date(lastAttemptIso).getTime();
  const rawFailures = Math.max(1, Number(row.consecutive_failures ?? 0) || 1);
  const failureCount = Math.min(rawFailures, FILTER_RESCUE_FAILURE_SYNTH_CAP);
  for (let i = 0; i < failureCount; i++) {
    runs.push({
      ranAt: new Date(lastMs - i).toISOString(),
      success: false,
    });
  }
  if (lastPurgeIso) {
    runs.push({ ranAt: lastPurgeIso, success: true });
  }
  return runs;
}

/**
 * The configured `stallMinutes` was sized for the delivery-body /
 * shared-view-events purgers, which tick roughly every minute. The
 * filter-rescue purger ticks every 24h by default and is configurable
 * via `WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS`, so a single missed
 * tick is already over a day. Reusing the 180-min default would page
 * on-call within minutes of the very first scheduled run — a guaranteed
 * false positive.
 *
 * We therefore floor the effective threshold at 2× the resolved
 * interval so admins always get a buffer of one full missed tick before
 * the stall fires, and we honour env overrides automatically: setting
 * `WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=3600000` (1h) shrinks the
 * threshold proportionally. The configured `stallMinutes` is kept as
 * the lower bound so an admin who explicitly raises the threshold
 * still wins.
 */
function effectiveStallMinutes(
  purgerType: PurgerType,
  configuredStallMinutes: number,
): number {
  if (purgerType !== "filter_rescue") return configuredStallMinutes;
  const intervalMs = readFilterRescuePurgeIntervalMs();
  if (intervalMs <= 0) return configuredStallMinutes;
  // Round up so a sub-minute interval still produces a usable
  // (>= 1 min) floor. ×2 = "we'll only alert after missing two
  // back-to-back scheduled ticks".
  const intervalFloorMinutes = Math.max(
    1,
    Math.ceil((intervalMs / 60_000) * 2),
  );
  return Math.max(configuredStallMinutes, intervalFloorMinutes);
}

async function recordTransition(
  purgerType: PurgerType,
  state: "healthy" | "alerting",
  kind: "stall" | "consecutive_failures" | null,
  message: string | null,
  whenAlerted: Date | null,
  whenRecovered: Date | null,
  stateSince: Date,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO webhook_purger_alert_state
      (purger_type, state, state_since, last_kind, last_message,
       last_alert_sent_at, last_recovery_sent_at, updated_at)
    VALUES
      (${purgerType}, ${state}, ${stateSince.toISOString()}::timestamptz,
       ${kind}, ${message},
       ${whenAlerted ? whenAlerted.toISOString() : null}::timestamptz,
       ${whenRecovered ? whenRecovered.toISOString() : null}::timestamptz,
       NOW())
    ON CONFLICT (purger_type) DO UPDATE
      SET state = EXCLUDED.state,
          state_since = EXCLUDED.state_since,
          last_kind = EXCLUDED.last_kind,
          last_message = EXCLUDED.last_message,
          last_alert_sent_at = COALESCE(EXCLUDED.last_alert_sent_at, webhook_purger_alert_state.last_alert_sent_at),
          last_recovery_sent_at = COALESCE(EXCLUDED.last_recovery_sent_at, webhook_purger_alert_state.last_recovery_sent_at),
          updated_at = NOW()
  `);
}

async function loadStateMap(): Promise<Map<PurgerType, PurgerAlertStateRow>> {
  const rows = await listPurgerAlertState();
  const m = new Map<PurgerType, PurgerAlertStateRow>();
  for (const r of rows) m.set(r.purgerType, r);
  return m;
}

async function sendToRecipients(
  recipients: string[],
  msg: PurgerAlertRender,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  // Per-recipient send so an alert addressed to ops never leaks every
  // other admin's email in the To header — the purger is org-wide infra
  // and the recipient list crosses tenants.
  for (const r of recipients) {
    const ok = await sendMail({
      to: r,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    });
    if (ok) sent += 1;
    else failed += 1;
  }
  return { sent, failed };
}

export async function tickPurgerAlerts(
  now: Date = new Date(),
): Promise<PurgerAlertTickResult> {
  await ensureAlertColumns();
  await ensureAlertStateTable();

  const settings = await getPurgerAlertSettings();
  if (!settings.alertEnabled) {
    return {
      status: "disabled",
      evaluations: [],
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
    };
  }

  const evaluations: PurgerEvaluationResult[] = [];
  for (const t of PURGER_TYPES) {
    // Task #625 — when the filter-rescue purger is disarmed on this
    // replica (`WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0`, Task #632)
    // we deliberately don't expect any ticks, so evaluating staleness
    // would always fire a false-positive stall alert. Skip it
    // entirely; the next tick re-evaluates if an admin re-arms the
    // purger.
    if (t === "filter_rescue" && isFilterRescuePurgerDisarmed()) continue;
    const runs = await loadHistoryFor(t, settings.consecutiveFailures);
    evaluations.push(
      evaluatePurgerAlerts({
        purgerType: t,
        runs,
        stallMinutes: effectiveStallMinutes(t, settings.stallMinutes),
        consecutiveFailures: settings.consecutiveFailures,
        now,
      }),
    );
  }

  const stateMap = await loadStateMap();
  // Task #694 — honour the same per-purger mute the failure-alert
  // pipeline already exposes (`purger_failure_alert_state.snoozed_until`)
  // so on-call has ONE control surface for "shut up during the planned
  // 4am replica swap". A muted purger:
  //   - never dispatches an alert OR recovery email/webhook
  //   - never commits the state-machine transition either, so when the
  //     snooze expires (or an admin un-snoozes) the very next tick
  //     re-detects the still-active stall and pages on-call
  //   - DOES still refresh `last_kind`/`last_message`/`updated_at` on
  //     the alert-state row so the Webhooks UI can render "muted until
  //     <X> — would be alerting: <reason>" without staleness.
  const snoozeMap = await getPurgerSnoozeMap(now);
  const isSnoozed = (t: PurgerType): boolean => {
    const until = snoozeMap.get(t as unknown as PurgerKey);
    return !!until && until.getTime() > now.getTime();
  };

  const transitionsToAlert: PurgerEvaluationResult[] = [];
  const transitionsToRecovered: PurgerEvaluationResult[] = [];
  for (const ev of evaluations) {
    const cur = stateMap.get(ev.purgerType);
    const wasAlerting = cur?.state === "alerting";
    const wouldAlert = ev.status === "alerting" && !wasAlerting;
    const wouldRecover = ev.status === "healthy" && wasAlerting;
    if (!wouldAlert && !wouldRecover) continue;
    // Snoozed purgers: skip dispatch AND skip the state-machine commit,
    // so the very next post-snooze tick re-detects the suppressed
    // transition. `refreshNonDispatchedState` below still refreshes
    // last_kind/last_message so the UI's "would be alerting" banner
    // stays current during the maintenance window.
    if (isSnoozed(ev.purgerType)) continue;
    if (wouldAlert) transitionsToAlert.push(ev);
    else transitionsToRecovered.push(ev);
  }

  // Helper that refreshes every alert-state row WITHOUT flipping the
  // persisted `state` for muted purgers. Non-dispatching evaluations
  // (no transition OR transition suppressed by snooze) flow through
  // here so the UI always reflects the freshest `last_message`, while
  // muted purgers preserve their pre-snooze `state` so un-snoozing
  // re-detects the suppressed transition on the very next tick.
  const refreshNonDispatchedState = async (skip: Set<PurgerType>) => {
    for (const ev of evaluations) {
      if (skip.has(ev.purgerType)) continue;
      const cur = stateMap.get(ev.purgerType);
      const muted = isSnoozed(ev.purgerType);
      const targetState: "healthy" | "alerting" = muted
        ? (cur?.state === "alerting" ? "alerting" : "healthy")
        : ev.status;
      const stateSince =
        cur?.state === targetState ? new Date(cur.stateSince) : now;
      await recordTransition(
        ev.purgerType,
        targetState,
        ev.kind,
        ev.message,
        null,
        null,
        stateSince,
      );
    }
  };

  if (
    transitionsToAlert.length === 0 &&
    transitionsToRecovered.length === 0
  ) {
    // Even on no transition (including muted suppressions), refresh
    // state-since / last_message so the UI shows the latest evaluation
    // — and so the muted-but-stalled badge reflects "would be alerting".
    await refreshNonDispatchedState(new Set());
    return {
      status: "no_changes",
      evaluations,
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
    };
  }

  const recipients = await getPurgerDigestRecipients(settings.extraRecipients);
  // Task #693 — fold the env-var Slack + generic JSON webhook URLs into
  // the same fan-out so on-call gets paged through whichever channel
  // they actually monitor even when no admin has saved a URL into the
  // singleton `alert_webhook_urls` list (parity with `purger-failure-
  // alerts.ts`). Deduped so a URL that appears in both places only
  // gets one POST per transition.
  const webhookUrls = mergeDispatchWebhookUrls(settings.webhookUrls);
  // Task #512 — webhook URLs are an alternative delivery channel, so
  // we only short-circuit when *neither* channel is reachable.
  if (recipients.length === 0 && webhookUrls.length === 0) {
    // Do NOT commit the transition — once the admin adds recipients or
    // a webhook URL the next minute's tick will re-detect the transition
    // and finally deliver the alert/recovery.
    return {
      status: "skipped_no_recipients",
      evaluations,
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
      alertWebhooksSent: 0,
      recoveryWebhooksSent: 0,
    };
  }

  const emailReady = recipients.length > 0 && isEmailConfigured();
  // If the only delivery channel is email and SMTP is not configured,
  // skip with the same retry-on-config-fix semantics. Webhook-only
  // setups continue without email.
  if (!emailReady && webhookUrls.length === 0) {
    return {
      status: "skipped_email_disabled",
      evaluations,
      alertsSent: 0,
      recoveriesSent: 0,
      transitions: 0,
      alertWebhooksSent: 0,
      recoveryWebhooksSent: 0,
    };
  }

  const link = buildAdminPurgerDigestUrl();
  let alertsSent = 0;
  let recoveriesSent = 0;
  let alertWebhooksSent = 0;
  let recoveryWebhooksSent = 0;
  let anyFailed = false;
  let anySucceeded = false;
  let committedTransitions = 0;

  for (const ev of transitionsToAlert) {
    let emailOk = 0;
    let emailFailed = 0;
    if (emailReady) {
      const msg = renderPurgerAlertEmail(ev, link);
      const r = await sendToRecipients(recipients, msg);
      emailOk = r.sent;
      emailFailed = r.failed;
      alertsSent += r.sent;
    }
    const wh = await sendToWebhooks(
      webhookUrls,
      buildAlertPayload(ev, link, now),
      { recordKind: ev.kind ?? "stall", sentAt: now },
      settings.signingSecret,
    );
    alertWebhooksSent += wh.sent;
    if (emailFailed > 0 || wh.failed > 0) anyFailed = true;
    const delivered = emailOk + wh.sent;
    if (delivered > 0) anySucceeded = true;
    if (delivered > 0) {
      // Only commit the state transition once *some* channel actually
      // delivered the alert. If every send failed (e.g. SMTP outage AND
      // every webhook timed out), we deliberately leave the persisted
      // state alone so the next tick re-detects the transition and
      // retries delivery — a transient outage can't permanently swallow
      // an incident notification.
      await recordTransition(
        ev.purgerType,
        "alerting",
        ev.kind,
        ev.message,
        now,
        null,
        now,
      );
      // Task #511 — append to incident history so admins can browse
      // past stalls/recoveries from the Purger Digest tab.
      await recordAlertHistory(
        ev.purgerType,
        ev.kind ?? "stall",
        ev.message,
        emailOk + wh.sent,
        now,
      );
      committedTransitions += 1;
    }
  }

  for (const ev of transitionsToRecovered) {
    let emailOk = 0;
    let emailFailed = 0;
    if (emailReady) {
      const msg = renderPurgerRecoveryEmail(ev.purgerType, link, now);
      const r = await sendToRecipients(recipients, msg);
      emailOk = r.sent;
      emailFailed = r.failed;
      recoveriesSent += r.sent;
    }
    const wh = await sendToWebhooks(
      webhookUrls,
      buildRecoveryPayload(ev.purgerType, link, now),
      { recordKind: "recovery", sentAt: now },
      settings.signingSecret,
    );
    recoveryWebhooksSent += wh.sent;
    if (emailFailed > 0 || wh.failed > 0) anyFailed = true;
    const delivered = emailOk + wh.sent;
    if (delivered > 0) anySucceeded = true;
    if (delivered > 0) {
      await recordTransition(
        ev.purgerType,
        "healthy",
        null,
        ev.message,
        null,
        now,
        now,
      );
      // Task #511 — record the recovery alongside alerts so admins
      // can see both sides of every incident in the history list.
      await recordAlertHistory(
        ev.purgerType,
        "recovery",
        ev.message,
        emailOk + wh.sent,
        now,
      );
      committedTransitions += 1;
    }
  }

  // Task #694 — flush the last_message/last_kind refresh for every
  // evaluation we didn't dispatch on this tick. Critically this
  // includes muted purgers (whose transitions we deliberately
  // suppressed above) so the UI's "muted until X — would be alerting"
  // banner stays current without us flipping the persisted state.
  const dispatched = new Set<PurgerType>([
    ...transitionsToAlert.map((e) => e.purgerType),
    ...transitionsToRecovered.map((e) => e.purgerType),
  ]);
  await refreshNonDispatchedState(dispatched);

  const totalAlerts = alertsSent + alertWebhooksSent;
  const totalRecoveries = recoveriesSent + recoveryWebhooksSent;
  let status: PurgerAlertTickStatus;
  if (!anySucceeded && anyFailed) status = "send_failed";
  else if (totalAlerts > 0 && totalRecoveries > 0) status = "alerts_and_recoveries";
  else if (totalAlerts > 0) status = "alerts_sent";
  else status = "recoveries_sent";

  return {
    status,
    evaluations,
    alertsSent,
    recoveriesSent,
    transitions: committedTransitions,
    alertWebhooksSent,
    recoveryWebhooksSent,
  };
}

/** Per-URL outcome for a synthetic test (Task #1286). */
export interface PurgerWebhookTestResult {
  url: string;
  ok: boolean;
  statusCode: number | null;
  error: string | null;
}

export interface PurgerAlertTestResult {
  status: "sent" | "skipped_no_recipients" | "skipped_email_disabled" | "send_failed";
  recipientCount: number;
  /** How many of the configured webhook URLs received the test payload OK. */
  webhookCount?: number;
  /** Total configured webhook URLs the test fanned out to. */
  webhookConfigured?: number;
  /** Per-URL pass/fail so the toast / inline list in Administration can
   *  show admins exactly which destinations succeeded or failed (Task #1286). */
  webhookResults?: PurgerWebhookTestResult[];
}

/**
 * Send a synthetic test alert for the given purger type so admins can
 * verify the wiring without waiting for a real stall. Does NOT change
 * the persisted alert state — purely a delivery test. Task #512: the
 * test fans out to email recipients AND configured webhook URLs so a
 * single button exercises both delivery paths.
 */
export async function runPurgerAlertTest(
  purgerType: PurgerType = "delivery_body",
  now: Date = new Date(),
): Promise<PurgerAlertTestResult> {
  await ensureAlertColumns();
  const settings = await getPurgerAlertSettings();
  const recipients = await getPurgerDigestRecipients(settings.extraRecipients);
  // Task #693 — include the env-var Slack + generic JSON webhook URLs
  // so the synthetic test exercises the same fan-out the real
  // stall-alert dispatch uses.
  const webhookUrls = mergeDispatchWebhookUrls(settings.webhookUrls);
  if (recipients.length === 0 && webhookUrls.length === 0) {
    return {
      status: "skipped_no_recipients",
      recipientCount: 0,
      webhookCount: 0,
      webhookConfigured: 0,
    };
  }
  const emailReady = recipients.length > 0 && isEmailConfigured();
  if (!emailReady && webhookUrls.length === 0) {
    return {
      status: "skipped_email_disabled",
      recipientCount: recipients.length,
      webhookCount: 0,
      webhookConfigured: 0,
    };
  }
  const fakeEval: PurgerEvaluationResult = {
    purgerType,
    status: "alerting",
    kind: "stall",
    message: `[TEST] ${PURGER_LABELS[purgerType]} alert — this is a synthetic test triggered from Administration > Purger Digest.`,
    lastSuccessAt: new Date(now.getTime() - settings.stallMinutes * 60_000 - 60_000).toISOString(),
    lastTickAt: now.toISOString(),
    consecutiveFailureCount: settings.consecutiveFailures,
  };
  const link = buildAdminPurgerDigestUrl();

  let emailSent = 0;
  if (emailReady) {
    const msg = renderPurgerAlertEmail(fakeEval, link);
    const r = await sendToRecipients(recipients, msg);
    emailSent = r.sent;
  }

  const payload: PurgerAlertWebhookPayload = {
    ...buildAlertPayload(fakeEval, link, now),
    test: true,
  };
  const wh = await sendToWebhooks(
    webhookUrls,
    payload,
    { recordKind: "test", sentAt: now },
    settings.signingSecret,
  );

  const webhookResults: PurgerWebhookTestResult[] = wh.results.map((r) => ({
    url: r.url,
    ok: r.ok,
    statusCode: r.statusCode,
    error: r.error,
  }));

  const totalDelivered = emailSent + wh.sent;
  const totalAttempted =
    (emailReady ? recipients.length : 0) + webhookUrls.length;
  if (totalDelivered === 0 && totalAttempted > 0) {
    return {
      status: "send_failed",
      recipientCount: recipients.length,
      webhookCount: 0,
      webhookConfigured: webhookUrls.length,
      webhookResults,
    };
  }
  return {
    status: "sent",
    recipientCount: emailSent,
    webhookCount: wh.sent,
    webhookConfigured: webhookUrls.length,
    webhookResults,
  };
}

/**
 * Task #1365 — fire the synthetic test payload at a SINGLE configured
 * webhook URL so admins iterating on one broken destination (rotated
 * Slack secret, missing PagerDuty routing key, etc.) can retry just
 * that URL without paging every other on-call channel. The request
 * shape mirrors `runPurgerAlertTest` (synthetic stall payload, no
 * persisted state transition) and goes through the same
 * `sendToWebhooks` plumbing so the per-URL delivery audit log and the
 * Per-URL delivery status grid pick the attempt up automatically.
 *
 * Returns the per-URL outcome plus a status enum that mirrors the
 * fan-out variant for UI re-use:
 *   - "sent"            — POST succeeded (2xx)
 *   - "send_failed"     — POST attempted but failed (HTTP error or network)
 *   - "url_not_configured" — `url` is not currently in `webhookUrls`
 *     (defensive — admins shouldn't be able to retry deleted rows)
 */
export interface PurgerAlertTestUrlResult {
  status: "sent" | "send_failed" | "url_not_configured";
  url: string;
  webhookResult: PurgerWebhookTestResult | null;
}

export async function runPurgerAlertTestForUrl(
  url: string,
  purgerType: PurgerType = "delivery_body",
  now: Date = new Date(),
): Promise<PurgerAlertTestUrlResult> {
  await ensureAlertColumns();
  const settings = await getPurgerAlertSettings();
  const trimmed = typeof url === "string" ? url.trim() : "";
  if (!trimmed || !settings.webhookUrls.includes(trimmed)) {
    return { status: "url_not_configured", url: trimmed, webhookResult: null };
  }
  const fakeEval: PurgerEvaluationResult = {
    purgerType,
    status: "alerting",
    kind: "stall",
    message: `[TEST] ${PURGER_LABELS[purgerType]} alert — single-URL retry from Administration > Purger Alerts.`,
    lastSuccessAt: new Date(
      now.getTime() - settings.stallMinutes * 60_000 - 60_000,
    ).toISOString(),
    lastTickAt: now.toISOString(),
    consecutiveFailureCount: settings.consecutiveFailures,
  };
  const link = buildAdminPurgerDigestUrl();
  const payload: PurgerAlertWebhookPayload = {
    ...buildAlertPayload(fakeEval, link, now),
    test: true,
  };
  const wh = await sendToWebhooks(
    [trimmed],
    payload,
    { recordKind: "test", sentAt: now },
    settings.signingSecret,
  );
  const r = wh.results[0] ?? null;
  const webhookResult: PurgerWebhookTestResult | null = r
    ? {
        url: r.url,
        ok: r.ok,
        statusCode: r.statusCode,
        error: r.error,
      }
    : null;
  return {
    status: wh.sent > 0 ? "sent" : "send_failed",
    url: trimmed,
    webhookResult,
  };
}
