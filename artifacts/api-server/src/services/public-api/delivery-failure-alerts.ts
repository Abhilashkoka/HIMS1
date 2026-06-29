import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { logger } from "../../lib/logger";
import {
  dispatchAlertToOrg,
  snapshotOrgChannelConfig,
  type DispatchResult,
} from "./purger-failure-alerts";

// Task #507 — out-of-band escalation when an individual webhook
// subscription's deliveries start failing repeatedly. Mirrors the
// purger-failure-alerts pipeline (Task #500) but per-subscription:
//
//   - the delivery loop in `webhooks.ts` calls `evaluateDeliveryFailureAlert`
//     after every failed/retrying/permanently-failed attempt
//   - we count the trailing failure streak from `webhook_deliveries`
//     for the subscription (newest-first) and the elapsed wall-clock
//     since the streak started
//   - if either threshold is crossed (consecutive failures or hours of
//     failure), we dispatch on every channel the owning org has wired
//     (email / slack / generic webhook), with an env fallback
//   - per-subscription state row enforces a cooldown so a flood of
//     failed deliveries doesn't flood the on-call inbox; the same row
//     records an admin-set snooze so a known-failing partner can be
//     muted while engineers investigate
//
// All dispatch is best-effort — never let an alerting hiccup break the
// outbound delivery loop, since the loop is the source of truth for
// retries.

const DEFAULT_CONSEC_FAILURES = 5;
const DEFAULT_FAILURE_HOURS = 1;
const DEFAULT_COOLDOWN_HOURS = 1;

// Bounds applied to admin-supplied threshold overrides. Same caps used
// for the org-level settings card AND the per-subscription override
// editor on the WebhookSubscriptions page; the upserts below reject
// anything outside the range so a typo can't permanently mute on-call
// or page on every single failure.
export const THRESHOLD_LIMITS = {
  consecFailures: { min: 1, max: 1000 },
  failureHours: { min: 1, max: 24 * 30 },
  cooldownHours: { min: 1, max: 24 * 30 },
} as const;

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function envConsecFailures(): number {
  return readPositiveInt(
    "WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES",
    DEFAULT_CONSEC_FAILURES,
  );
}
function envFailureHours(): number {
  return readPositiveInt(
    "WEBHOOK_DELIVERY_ALERT_FAILURE_HOURS",
    DEFAULT_FAILURE_HOURS,
  );
}
function envCooldownHours(): number {
  return readPositiveInt(
    "WEBHOOK_DELIVERY_ALERT_COOLDOWN_HOURS",
    DEFAULT_COOLDOWN_HOURS,
  );
}

// Task #1289 — admins can tune the consecutive-failure / failure-window
// / cooldown thresholds at the org level (settings card on the
// Webhooks page), and also override them per subscription (editor on
// each row). Resolution order is *most specific wins*:
//
//   subscription override > org override > env default
//
// All three values are nullable — a NULL means "fall through to the
// next level". The env defaults are read fresh on every evaluation so
// an env change still takes effect for orgs without overrides without
// a process restart.
export interface ResolvedThresholds {
  consecFailures: number;
  failureHours: number;
  cooldownHours: number;
}

export interface OverrideSlots {
  consecFailures: number | null;
  failureHours: number | null;
  cooldownHours: number | null;
}

export function resolveThresholds(
  org: OverrideSlots,
  sub: OverrideSlots,
): ResolvedThresholds {
  return {
    consecFailures:
      sub.consecFailures ?? org.consecFailures ?? envConsecFailures(),
    failureHours:
      sub.failureHours ?? org.failureHours ?? envFailureHours(),
    cooldownHours:
      sub.cooldownHours ?? org.cooldownHours ?? envCooldownHours(),
  };
}

function clampOverride(
  raw: unknown,
  bounds: { min: number; max: number },
  label: string,
): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`${label} must be a positive integer`);
  }
  const i = Math.floor(n);
  if (i < bounds.min || i > bounds.max) {
    throw new Error(
      `${label} must be between ${bounds.min} and ${bounds.max}`,
    );
  }
  return i;
}

function parseOverrideSlots(input: unknown): OverrideSlots {
  const obj = (input ?? {}) as Record<string, unknown>;
  return {
    consecFailures: clampOverride(
      obj["consecFailures"],
      THRESHOLD_LIMITS.consecFailures,
      "Consecutive failures threshold",
    ),
    failureHours: clampOverride(
      obj["failureHours"],
      THRESHOLD_LIMITS.failureHours,
      "Failure window (hours)",
    ),
    cooldownHours: clampOverride(
      obj["cooldownHours"],
      THRESHOLD_LIMITS.cooldownHours,
      "Cooldown (hours)",
    ),
  };
}

let stateTableReady: Promise<void> | null = null;

function ensureStateTable(): Promise<void> {
  if (!stateTableReady) {
    stateTableReady = (async () => {
      // One row per webhook subscription. Cleaned up automatically
      // when the parent row is hard-deleted via ON DELETE CASCADE so
      // a removed subscription can't leave a dangling snooze.
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_subscription_alert_state (
          subscription_id     BIGINT PRIMARY KEY
            REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
          last_alert_at       TIMESTAMPTZ,
          last_alert_streak   INTEGER NOT NULL DEFAULT 0,
          snoozed_until       TIMESTAMPTZ,
          snoozed_by_user_id  INTEGER,
          snoozed_at          TIMESTAMPTZ,
          updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // Task #1289 — per-subscription threshold overrides. Nullable so
      // a subscription that hasn't customised anything still falls
      // through to the org-level (and then env) defaults. ADD COLUMN
      // IF NOT EXISTS keeps the migration idempotent on re-deploys.
      await db.execute(sql`
        ALTER TABLE webhook_subscription_alert_state
          ADD COLUMN IF NOT EXISTS consec_failures_override INTEGER,
          ADD COLUMN IF NOT EXISTS failure_hours_override   INTEGER,
          ADD COLUMN IF NOT EXISTS cooldown_hours_override  INTEGER
      `);
    })().catch(err => {
      stateTableReady = null;
      throw err;
    });
  }
  return stateTableReady;
}

let orgThresholdsTableReady: Promise<void> | null = null;

function ensureOrgThresholdsTable(): Promise<void> {
  if (!orgThresholdsTableReady) {
    orgThresholdsTableReady = (async () => {
      // Task #1289 — per-org override row for the three delivery-alert
      // thresholds. NULL columns mean "fall through to the env
      // default"; a row exists per org as soon as an admin saves
      // anything via the settings card.
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_delivery_alert_thresholds (
          org_id              INTEGER PRIMARY KEY,
          consec_failures     INTEGER,
          failure_hours       INTEGER,
          cooldown_hours      INTEGER,
          updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by_user_id  INTEGER
        )
      `);
    })().catch(err => {
      orgThresholdsTableReady = null;
      throw err;
    });
  }
  return orgThresholdsTableReady;
}

let auditTableReady: Promise<void> | null = null;

// Task #1324 — append-only audit trail for every change to the
// delivery-alert thresholds, both the org-level row and the
// per-subscription overrides. One row per save records who did it,
// when, and the prior values so on-call can answer "why did the
// consec-failure threshold jump from 5 to 50?" without guessing.
// Org-scoped read paths use `org_id`; per-subscription views use
// `subscription_id` (NULL for org-level rows).
function ensureAuditTable(): Promise<void> {
  if (!auditTableReady) {
    auditTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS webhook_delivery_alert_threshold_audits (
          id                       BIGSERIAL PRIMARY KEY,
          org_id                   INTEGER NOT NULL,
          subscription_id          BIGINT,
          scope                    TEXT NOT NULL,
          changed_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          changed_by_user_id       INTEGER,
          prev_consec_failures     INTEGER,
          prev_failure_hours       INTEGER,
          prev_cooldown_hours      INTEGER,
          next_consec_failures     INTEGER,
          next_failure_hours       INTEGER,
          next_cooldown_hours      INTEGER
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS webhook_delivery_alert_threshold_audits_org_idx
          ON webhook_delivery_alert_threshold_audits (org_id, changed_at DESC)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS webhook_delivery_alert_threshold_audits_sub_idx
          ON webhook_delivery_alert_threshold_audits (subscription_id, changed_at DESC)
          WHERE subscription_id IS NOT NULL
      `);
    })().catch(err => {
      auditTableReady = null;
      throw err;
    });
  }
  return auditTableReady;
}

export interface ThresholdAuditEntry {
  id: number;
  orgId: number;
  subscriptionId: number | null;
  scope: "org" | "subscription";
  changedAt: string;
  changedByUserId: number | null;
  // Task #1414 — resolved display name (full_name → username, falling
  // back to email) for the admin who made the change, joined through
  // auth_users so on-call sees "Dr Rao" instead of "user #42". NULL
  // when the actor was a system change or the user row was deleted —
  // the UI falls back to the raw id in that case.
  changedByName: string | null;
  changedByEmail: string | null;
  prev: OverrideSlots;
  next: OverrideSlots;
}

interface AuditRow {
  id: number | string;
  org_id: number | string;
  subscription_id: number | string | null;
  scope: string;
  changed_at: string | Date;
  changed_by_user_id: number | string | null;
  changed_by_name: string | null;
  changed_by_email: string | null;
  prev_consec_failures: number | string | null;
  prev_failure_hours: number | string | null;
  prev_cooldown_hours: number | string | null;
  next_consec_failures: number | string | null;
  next_failure_hours: number | string | null;
  next_cooldown_hours: number | string | null;
}

function rowToAudit(row: AuditRow): ThresholdAuditEntry {
  return {
    id: Number(row.id),
    orgId: Number(row.org_id),
    subscriptionId: row.subscription_id == null ? null : Number(row.subscription_id),
    scope: row.scope === "subscription" ? "subscription" : "org",
    changedAt: toIso(row.changed_at) ?? new Date().toISOString(),
    changedByUserId: row.changed_by_user_id == null ? null : Number(row.changed_by_user_id),
    changedByName: row.changed_by_name ?? null,
    changedByEmail: row.changed_by_email ?? null,
    prev: {
      consecFailures: intOrNull(row.prev_consec_failures),
      failureHours: intOrNull(row.prev_failure_hours),
      cooldownHours: intOrNull(row.prev_cooldown_hours),
    },
    next: {
      consecFailures: intOrNull(row.next_consec_failures),
      failureHours: intOrNull(row.next_failure_hours),
      cooldownHours: intOrNull(row.next_cooldown_hours),
    },
  };
}

function slotsEqual(a: OverrideSlots, b: OverrideSlots): boolean {
  return a.consecFailures === b.consecFailures
    && a.failureHours === b.failureHours
    && a.cooldownHours === b.cooldownHours;
}

async function recordThresholdAudit(opts: {
  orgId: number;
  subscriptionId: number | null;
  scope: "org" | "subscription";
  userId: number | null;
  prev: OverrideSlots;
  next: OverrideSlots;
}): Promise<void> {
  // Skip the insert when nothing actually changed so admins clicking
  // Save twice without editing don't pollute the history.
  if (slotsEqual(opts.prev, opts.next)) return;
  await ensureAuditTable();
  try {
    await db.execute(sql`
      INSERT INTO webhook_delivery_alert_threshold_audits
        (org_id, subscription_id, scope, changed_by_user_id,
         prev_consec_failures, prev_failure_hours, prev_cooldown_hours,
         next_consec_failures, next_failure_hours, next_cooldown_hours)
      VALUES (${opts.orgId}, ${opts.subscriptionId}, ${opts.scope},
              ${opts.userId},
              ${opts.prev.consecFailures}, ${opts.prev.failureHours},
              ${opts.prev.cooldownHours},
              ${opts.next.consecFailures}, ${opts.next.failureHours},
              ${opts.next.cooldownHours})
    `);
  } catch (err) {
    // Audit is best-effort with respect to the surrounding save —
    // never let an audit-write hiccup break the underlying threshold
    // change the admin actually asked for — but we MUST surface the
    // failure so on-call notices an audit gap instead of silently
    // losing history. Log structured context for triage.
    logger.error(
      {
        err,
        orgId: opts.orgId,
        subscriptionId: opts.subscriptionId,
        scope: opts.scope,
        userId: opts.userId,
      },
      "delivery-alert threshold audit insert failed",
    );
  }
}

const AUDIT_PAGE_SIZE = 25;
const AUDIT_PAGE_MAX = 100;

function clampLimit(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return AUDIT_PAGE_SIZE;
  return Math.min(Math.max(Math.floor(n), 1), AUDIT_PAGE_MAX);
}

export async function listOrgThresholdAudits(
  orgId: number,
  opts: { limit?: unknown; beforeId?: unknown } = {},
): Promise<{ entries: ThresholdAuditEntry[]; nextBeforeId: number | null }> {
  await ensureAuditTable();
  const limit = clampLimit(opts.limit);
  const beforeId = Number(opts.beforeId);
  const useBefore = Number.isFinite(beforeId) && beforeId > 0;
  const r = await db.execute(sql`
    SELECT a.id, a.org_id, a.subscription_id, a.scope, a.changed_at,
           a.changed_by_user_id,
           COALESCE(u.full_name, u.username, u.email) AS changed_by_name,
           u.email AS changed_by_email,
           a.prev_consec_failures, a.prev_failure_hours, a.prev_cooldown_hours,
           a.next_consec_failures, a.next_failure_hours, a.next_cooldown_hours
      FROM webhook_delivery_alert_threshold_audits a
      LEFT JOIN auth_users u ON u.id = a.changed_by_user_id
     WHERE a.org_id = ${orgId}
       AND a.scope = 'org'
       ${useBefore ? sql`AND a.id < ${beforeId}` : sql``}
     ORDER BY a.id DESC
     LIMIT ${limit + 1}
  `);
  const rows = (r as unknown as { rows: AuditRow[] }).rows;
  const entries = rows.slice(0, limit).map(rowToAudit);
  const nextBeforeId = rows.length > limit && entries.length > 0
    ? entries[entries.length - 1]!.id
    : null;
  return { entries, nextBeforeId };
}

export async function listSubscriptionThresholdAudits(
  orgId: number,
  subscriptionId: number,
  opts: { limit?: unknown; beforeId?: unknown } = {},
): Promise<{ entries: ThresholdAuditEntry[]; nextBeforeId: number | null }> {
  await ensureAuditTable();
  const limit = clampLimit(opts.limit);
  const beforeId = Number(opts.beforeId);
  const useBefore = Number.isFinite(beforeId) && beforeId > 0;
  const r = await db.execute(sql`
    SELECT a.id, a.org_id, a.subscription_id, a.scope, a.changed_at,
           a.changed_by_user_id,
           COALESCE(u.full_name, u.username, u.email) AS changed_by_name,
           u.email AS changed_by_email,
           a.prev_consec_failures, a.prev_failure_hours, a.prev_cooldown_hours,
           a.next_consec_failures, a.next_failure_hours, a.next_cooldown_hours
      FROM webhook_delivery_alert_threshold_audits a
      LEFT JOIN auth_users u ON u.id = a.changed_by_user_id
     WHERE a.org_id = ${orgId}
       AND a.subscription_id = ${subscriptionId}
       AND a.scope = 'subscription'
       ${useBefore ? sql`AND a.id < ${beforeId}` : sql``}
     ORDER BY a.id DESC
     LIMIT ${limit + 1}
  `);
  const rows = (r as unknown as { rows: AuditRow[] }).rows;
  const entries = rows.slice(0, limit).map(rowToAudit);
  const nextBeforeId = rows.length > limit && entries.length > 0
    ? entries[entries.length - 1]!.id
    : null;
  return { entries, nextBeforeId };
}

export interface DeliveryFailureAlertState {
  subscriptionId: number;
  lastAlertAt: string | null;
  lastAlertStreak: number;
  snoozedUntil: string | null;
  snoozedByUserId: number | null;
  snoozedAt: string | null;
  // Effective (resolved) thresholds the evaluator currently uses for
  // this subscription, after merging env defaults < org overrides <
  // per-subscription overrides. The UI renders these in the snooze
  // popover so admins see exactly what's in effect.
  consecFailuresThreshold: number;
  failureHoursThreshold: number;
  cooldownHours: number;
  // Per-subscription override slots (null when the row falls through
  // to the org/env default). Surfaced so the row-level editor can
  // pre-populate its inputs without an extra round-trip.
  consecFailuresOverride: number | null;
  failureHoursOverride: number | null;
  cooldownHoursOverride: number | null;
  // Per-org override slots (same row's org). The bulk listing returns
  // these so the UI can show "org default · 8 / 2h / 4h" hint text on
  // every row without hitting the org-thresholds endpoint per row.
  orgConsecFailures: number | null;
  orgFailureHours: number | null;
  orgCooldownHours: number | null;
  // Platform (env) defaults the row would inherit if every override were
  // cleared. Returned per-row (Task #1306) so the inline "effective
  // threshold" chip can render its tooltip — listing all three values
  // (sub override / org override / platform default) — without an extra
  // round-trip to the org-thresholds endpoint.
  envConsecFailures: number;
  envFailureHours: number;
  envCooldownHours: number;
  emailConfigured: boolean;
  slackConfigured: boolean;
  webhookConfigured: boolean;
}

interface StateRow {
  subscription_id: number | string;
  last_alert_at: string | Date | null;
  last_alert_streak: number | string | null;
  snoozed_until: string | Date | null;
  snoozed_by_user_id: number | string | null;
  snoozed_at: string | Date | null;
  consec_failures_override?: number | string | null;
  failure_hours_override?: number | string | null;
  cooldown_hours_override?: number | string | null;
}

function toIso(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function intOrNull(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function rowToOverrides(row: StateRow | undefined): OverrideSlots {
  return {
    consecFailures: intOrNull(row?.consec_failures_override ?? null),
    failureHours: intOrNull(row?.failure_hours_override ?? null),
    cooldownHours: intOrNull(row?.cooldown_hours_override ?? null),
  };
}

function rowToState(
  row: StateRow | undefined,
  subscriptionId: number,
  channels: { emailConfigured: boolean; slackConfigured: boolean; webhookConfigured: boolean },
  org: OverrideSlots,
  env: ResolvedThresholds,
): DeliveryFailureAlertState {
  const sub = rowToOverrides(row);
  const resolved = resolveThresholds(org, sub);
  return {
    subscriptionId,
    lastAlertAt: toIso(row?.last_alert_at),
    lastAlertStreak: Number(row?.last_alert_streak ?? 0),
    snoozedUntil: toIso(row?.snoozed_until),
    snoozedByUserId:
      row?.snoozed_by_user_id == null ? null : Number(row.snoozed_by_user_id),
    snoozedAt: toIso(row?.snoozed_at),
    consecFailuresThreshold: resolved.consecFailures,
    failureHoursThreshold: resolved.failureHours,
    cooldownHours: resolved.cooldownHours,
    consecFailuresOverride: sub.consecFailures,
    failureHoursOverride: sub.failureHours,
    cooldownHoursOverride: sub.cooldownHours,
    orgConsecFailures: org.consecFailures,
    orgFailureHours: org.failureHours,
    orgCooldownHours: org.cooldownHours,
    envConsecFailures: env.consecFailures,
    envFailureHours: env.failureHours,
    envCooldownHours: env.cooldownHours,
    ...channels,
  };
}

export async function getDeliveryFailureAlertState(
  subscriptionId: number,
  orgId: number,
): Promise<DeliveryFailureAlertState> {
  await ensureStateTable();
  const [r, channels, org] = await Promise.all([
    db.execute(sql`
      SELECT subscription_id, last_alert_at, last_alert_streak,
             snoozed_until, snoozed_by_user_id, snoozed_at,
             consec_failures_override, failure_hours_override,
             cooldown_hours_override
        FROM webhook_subscription_alert_state
       WHERE subscription_id = ${subscriptionId}
    `),
    snapshotOrgChannelConfig(orgId),
    getOrgDeliveryAlertThresholds(orgId),
  ]);
  const row = (r as unknown as { rows: StateRow[] }).rows[0];
  return rowToState(row, subscriptionId, channels, org.overrides, org.envDefaults);
}

// Bulk variant for the WebhookSubscriptions page so it can hydrate
// every visible row without N+1 fetches. Includes one entry per
// subscription id supplied; subscriptions that have never alerted get
// a synthetic row with NULL fields and the current thresholds.
export async function listDeliveryFailureAlertStatesForOrg(
  orgId: number,
  subscriptionIds: number[],
): Promise<DeliveryFailureAlertState[]> {
  if (subscriptionIds.length === 0) return [];
  await ensureStateTable();
  const ids = subscriptionIds.filter(n => Number.isFinite(n) && n > 0);
  if (ids.length === 0) return [];
  const [r, channels, org] = await Promise.all([
    db.execute(sql`
      SELECT s.subscription_id, s.last_alert_at, s.last_alert_streak,
             s.snoozed_until, s.snoozed_by_user_id, s.snoozed_at,
             s.consec_failures_override, s.failure_hours_override,
             s.cooldown_hours_override
        FROM webhook_subscription_alert_state s
        JOIN webhook_subscriptions sub ON sub.id = s.subscription_id
       WHERE sub.org_id = ${orgId}
         AND s.subscription_id = ANY(${ids}::bigint[])
    `),
    snapshotOrgChannelConfig(orgId),
    getOrgDeliveryAlertThresholds(orgId),
  ]);
  const rows = (r as unknown as { rows: StateRow[] }).rows;
  const byId = new Map<number, StateRow>();
  for (const row of rows) byId.set(Number(row.subscription_id), row);
  return ids.map(id => rowToState(byId.get(id), id, channels, org.overrides, org.envDefaults));
}

// ------------------------------------------------------------------
// Org-level threshold overrides (Task #1289).
// ------------------------------------------------------------------

export interface OrgDeliveryAlertThresholds {
  orgId: number;
  overrides: OverrideSlots;
  effective: ResolvedThresholds;
  envDefaults: ResolvedThresholds;
  updatedAt: string | null;
  updatedByUserId: number | null;
}

interface OrgThresholdRow {
  org_id: number | string;
  consec_failures: number | string | null;
  failure_hours: number | string | null;
  cooldown_hours: number | string | null;
  updated_at: string | Date | null;
  updated_by_user_id: number | string | null;
}

function envSlots(): ResolvedThresholds {
  return {
    consecFailures: envConsecFailures(),
    failureHours: envFailureHours(),
    cooldownHours: envCooldownHours(),
  };
}

export async function getOrgDeliveryAlertThresholds(
  orgId: number,
): Promise<OrgDeliveryAlertThresholds> {
  await ensureOrgThresholdsTable();
  const r = await db.execute(sql`
    SELECT org_id, consec_failures, failure_hours, cooldown_hours,
           updated_at, updated_by_user_id
      FROM webhook_delivery_alert_thresholds
     WHERE org_id = ${orgId}
  `);
  const row = (r as unknown as { rows: OrgThresholdRow[] }).rows[0];
  const overrides: OverrideSlots = {
    consecFailures: intOrNull(row?.consec_failures ?? null),
    failureHours: intOrNull(row?.failure_hours ?? null),
    cooldownHours: intOrNull(row?.cooldown_hours ?? null),
  };
  const env = envSlots();
  return {
    orgId,
    overrides,
    effective: resolveThresholds(overrides, {
      consecFailures: null,
      failureHours: null,
      cooldownHours: null,
    }),
    envDefaults: env,
    updatedAt: toIso(row?.updated_at ?? null),
    updatedByUserId:
      row?.updated_by_user_id == null ? null : Number(row.updated_by_user_id),
  };
}

export async function setOrgDeliveryAlertThresholds(opts: {
  orgId: number;
  overrides: unknown;
  userId: number | null;
}): Promise<OrgDeliveryAlertThresholds> {
  await ensureOrgThresholdsTable();
  const slots = parseOverrideSlots(opts.overrides);
  // Capture the prior slot values before we overwrite them so the
  // audit row can show on-call exactly what changed (old → new).
  const prior = await getOrgDeliveryAlertThresholds(opts.orgId);
  await db.execute(sql`
    INSERT INTO webhook_delivery_alert_thresholds
      (org_id, consec_failures, failure_hours, cooldown_hours,
       updated_at, updated_by_user_id)
    VALUES (${opts.orgId}, ${slots.consecFailures}, ${slots.failureHours},
            ${slots.cooldownHours}, NOW(), ${opts.userId})
    ON CONFLICT (org_id) DO UPDATE SET
      consec_failures    = EXCLUDED.consec_failures,
      failure_hours      = EXCLUDED.failure_hours,
      cooldown_hours     = EXCLUDED.cooldown_hours,
      updated_at         = NOW(),
      updated_by_user_id = EXCLUDED.updated_by_user_id
  `);
  await recordThresholdAudit({
    orgId: opts.orgId,
    subscriptionId: null,
    scope: "org",
    userId: opts.userId,
    prev: prior.overrides,
    next: slots,
  });
  return getOrgDeliveryAlertThresholds(opts.orgId);
}

// ------------------------------------------------------------------
// Per-subscription threshold overrides (Task #1289).
// ------------------------------------------------------------------

export async function setSubscriptionDeliveryAlertOverrides(opts: {
  subscriptionId: number;
  overrides: unknown;
  // Task #1324 — caller threads in the org id (already resolved via
  // `getSubscription`) and the actor user id so the audit row can be
  // scoped to the right org for the history endpoint and identify
  // who flipped the override.
  orgId: number;
  userId: number | null;
}): Promise<void> {
  await ensureStateTable();
  const slots = parseOverrideSlots(opts.overrides);
  // Capture the prior override slots before we overwrite them so the
  // audit row reflects the actual old → new diff.
  const priorRes = await db.execute(sql`
    SELECT consec_failures_override, failure_hours_override,
           cooldown_hours_override
      FROM webhook_subscription_alert_state
     WHERE subscription_id = ${opts.subscriptionId}
  `);
  const priorRow = (priorRes as unknown as { rows: StateRow[] }).rows[0];
  const prev = rowToOverrides(priorRow);
  await db.execute(sql`
    INSERT INTO webhook_subscription_alert_state
      (subscription_id, consec_failures_override, failure_hours_override,
       cooldown_hours_override, updated_at)
    VALUES (${opts.subscriptionId}, ${slots.consecFailures},
            ${slots.failureHours}, ${slots.cooldownHours}, NOW())
    ON CONFLICT (subscription_id) DO UPDATE SET
      consec_failures_override = EXCLUDED.consec_failures_override,
      failure_hours_override   = EXCLUDED.failure_hours_override,
      cooldown_hours_override  = EXCLUDED.cooldown_hours_override,
      updated_at               = NOW()
  `);
  await recordThresholdAudit({
    orgId: opts.orgId,
    subscriptionId: opts.subscriptionId,
    scope: "subscription",
    userId: opts.userId,
    prev,
    next: slots,
  });
}

const MAX_SNOOZE_HOURS = 24 * 30;

export async function snoozeDeliveryFailureAlert(opts: {
  subscriptionId: number;
  hours: number;
  userId: number;
}): Promise<void> {
  await ensureStateTable();
  const hours = Number(opts.hours);
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error("hours must be a positive number");
  }
  const clamped = Math.min(hours, MAX_SNOOZE_HOURS);
  const until = new Date(Date.now() + clamped * 60 * 60 * 1000);
  await db.execute(sql`
    INSERT INTO webhook_subscription_alert_state
      (subscription_id, snoozed_until, snoozed_by_user_id, snoozed_at, updated_at)
    VALUES (${opts.subscriptionId}, ${until.toISOString()}::timestamptz,
            ${opts.userId}, NOW(), NOW())
    ON CONFLICT (subscription_id) DO UPDATE SET
      snoozed_until      = EXCLUDED.snoozed_until,
      snoozed_by_user_id = EXCLUDED.snoozed_by_user_id,
      snoozed_at         = EXCLUDED.snoozed_at,
      updated_at         = NOW()
  `);
}

export async function unsnoozeDeliveryFailureAlert(opts: {
  subscriptionId: number;
}): Promise<void> {
  await ensureStateTable();
  await db.execute(sql`
    INSERT INTO webhook_subscription_alert_state
      (subscription_id, snoozed_until, snoozed_by_user_id, snoozed_at, updated_at)
    VALUES (${opts.subscriptionId}, NULL, NULL, NULL, NOW())
    ON CONFLICT (subscription_id) DO UPDATE SET
      snoozed_until      = NULL,
      snoozed_by_user_id = NULL,
      snoozed_at         = NULL,
      updated_at         = NOW()
  `);
}

export interface DeliveryFailureStreak {
  count: number;
  startedAt: Date | null;
  latestError: string | null;
  latestStatusCode: number | null;
}

// Walk the recent deliveries newest-first and count the trailing run
// of non-success rows. We stop on the first "delivered" or "cancelled"
// row, because either signals the partner is healthy enough to accept
// at least some traffic. Status='retry' counts toward the streak too —
// if every recent attempt is in retry, the partner is still failing
// from the admin's point of view even though we haven't given up yet.
async function loadStreakForSubscription(
  subscriptionId: number,
  consecThreshold: number,
): Promise<DeliveryFailureStreak> {
  const limit = Math.min(Math.max(consecThreshold + 5, 20), 200);
  const r = await db.execute(sql`
    SELECT id, status, last_error, response_code,
           COALESCE(delivered_at, created_at) AS observed_at
      FROM webhook_deliveries
     WHERE subscription_id = ${subscriptionId}
       AND status IN ('delivered','failed','retry','cancelled')
     ORDER BY id DESC
     LIMIT ${limit}
  `);
  const rows = (r as unknown as {
    rows: Array<{
      id: number | string;
      status: string;
      last_error: string | null;
      response_code: number | null;
      observed_at: string | Date | null;
    }>;
  }).rows;
  let count = 0;
  let startedAt: Date | null = null;
  let latestError: string | null = null;
  let latestStatusCode: number | null = null;
  for (const row of rows) {
    if (row.status === "delivered" || row.status === "cancelled") break;
    count += 1;
    if (latestError === null) latestError = row.last_error ?? null;
    if (latestStatusCode === null) latestStatusCode = row.response_code ?? null;
    if (row.observed_at) {
      startedAt = row.observed_at instanceof Date
        ? row.observed_at
        : new Date(row.observed_at);
    }
  }
  return { count, startedAt, latestError, latestStatusCode };
}

function renderAlertContent(opts: {
  subscriptionUrl: string;
  streak: DeliveryFailureStreak;
  consecThreshold: number;
  failureHoursThreshold: number;
  failureHoursElapsed: number;
}): { subject: string; text: string; slackText: string; title: string } {
  const reason = opts.streak.count >= opts.consecThreshold
    ? `${opts.streak.count} consecutive failed deliveries (threshold ${opts.consecThreshold})`
    : `failing for ${opts.failureHoursElapsed.toFixed(1)}h (threshold ${opts.failureHoursThreshold}h)`;
  const errSuffix = opts.streak.latestError
    ? ` Latest error: ${opts.streak.latestError}`
    : "";
  const codeSuffix = opts.streak.latestStatusCode
    ? ` (HTTP ${opts.streak.latestStatusCode})`
    : "";
  const title = `Webhook deliveries failing for ${opts.subscriptionUrl}`;
  const subject = `[HIMS] ${title} — ${reason}`;
  const since = opts.streak.startedAt
    ? opts.streak.startedAt.toISOString().slice(0, 19).replace("T", " ")
    : null;
  const sinceLine = since ? ` Streak started at ${since} UTC.` : "";
  const text = [
    `Webhook deliveries to ${opts.subscriptionUrl} have been failing repeatedly: ${reason}.${sinceLine}${errSuffix}${codeSuffix}`,
    ``,
    `Open the admin Webhooks page to inspect the recent delivery log and resolve the underlying issue (or snooze the alert while you investigate).`,
  ].join("\n");
  const slackText = `:rotating_light: *${title}* — ${reason}.${errSuffix}${codeSuffix}`;
  return { subject, text, slackText, title };
}

export interface DeliveryEvaluationResult {
  decision:
    | "no_failure"
    | "below_threshold"
    | "snoozed"
    | "cooldown"
    | "alerted";
  streak: DeliveryFailureStreak;
  thresholds: {
    consecFailures: number;
    failureHours: number;
    cooldownMs: number;
  };
  dispatch: DispatchResult | null;
}

/**
 * Evaluate the recent deliveries for `subscriptionId` and, if the
 * configured failure thresholds are crossed, dispatch an out-of-band
 * alert on every configured channel for the owning org. Honours an
 * admin-set snooze on the subscription and a per-subscription cooldown
 * so a flood of failures doesn't flood on-call.
 *
 * Always returns a structured result so the caller (and the tests) can
 * inspect the decision without scraping logs. Best-effort end-to-end —
 * a thrown error is caught by the delivery-loop wrapper that calls us,
 * because alerting must never abort an in-flight delivery flush.
 */
export async function evaluateDeliveryFailureAlert(opts: {
  subscriptionId: number;
  orgId: number;
  subscriptionUrl: string;
  now?: Date;
}): Promise<DeliveryEvaluationResult> {
  const now = opts.now ?? new Date();
  await ensureStateTable();
  // Task #1289 — resolve thresholds with the *most specific wins*
  // chain: per-subscription override > per-org override > env default.
  // We pull the row up-front so the per-sub override is honoured on
  // the very same evaluation it's set, with no caching delay.
  const [orgThresholds, stateRowsRes] = await Promise.all([
    getOrgDeliveryAlertThresholds(opts.orgId),
    db.execute(sql`
      SELECT consec_failures_override, failure_hours_override,
             cooldown_hours_override
        FROM webhook_subscription_alert_state
       WHERE subscription_id = ${opts.subscriptionId}
    `),
  ]);
  const subRow = (stateRowsRes as unknown as { rows: StateRow[] }).rows[0];
  const subOverrides = rowToOverrides(subRow);
  const resolved = resolveThresholds(orgThresholds.overrides, subOverrides);
  const consecThreshold = resolved.consecFailures;
  const failureHours = resolved.failureHours;
  const cooldownMs = resolved.cooldownHours * 60 * 60 * 1000;
  const thresholds = {
    consecFailures: consecThreshold,
    failureHours,
    cooldownMs,
  };

  const streak = await loadStreakForSubscription(
    opts.subscriptionId,
    consecThreshold,
  );

  if (streak.count === 0) {
    return { decision: "no_failure", streak, thresholds, dispatch: null };
  }

  const elapsedMs = streak.startedAt
    ? now.getTime() - streak.startedAt.getTime()
    : 0;
  const failureHoursElapsed = elapsedMs / (60 * 60 * 1000);
  const crossedConsec = streak.count >= consecThreshold;
  const crossedHours = failureHoursElapsed >= failureHours;

  if (!crossedConsec && !crossedHours) {
    return { decision: "below_threshold", streak, thresholds, dispatch: null };
  }

  // Read state for snooze/cooldown checks.
  const stateRes = await db.execute(sql`
    SELECT subscription_id, last_alert_at, last_alert_streak,
           snoozed_until, snoozed_by_user_id, snoozed_at
      FROM webhook_subscription_alert_state
     WHERE subscription_id = ${opts.subscriptionId}
  `);
  const stateRow = (stateRes as unknown as { rows: StateRow[] }).rows[0];

  const snoozedUntilIso = toIso(stateRow?.snoozed_until);
  if (snoozedUntilIso && new Date(snoozedUntilIso).getTime() > now.getTime()) {
    return { decision: "snoozed", streak, thresholds, dispatch: null };
  }

  const lastAlertIso = toIso(stateRow?.last_alert_at);
  if (lastAlertIso) {
    const sinceLast = now.getTime() - new Date(lastAlertIso).getTime();
    if (sinceLast < cooldownMs) {
      return { decision: "cooldown", streak, thresholds, dispatch: null };
    }
  }

  const content = renderAlertContent({
    subscriptionUrl: opts.subscriptionUrl,
    streak,
    consecThreshold,
    failureHoursThreshold: failureHours,
    failureHoursElapsed,
  });
  const payload: Record<string, unknown> = {
    kind: "webhook_delivery_failure",
    subscriptionId: opts.subscriptionId,
    subscriptionUrl: opts.subscriptionUrl,
    streakCount: streak.count,
    streakStartedAt: streak.startedAt?.toISOString() ?? null,
    failureHoursElapsed: Number(failureHoursElapsed.toFixed(2)),
    consecThreshold,
    failureHoursThreshold: failureHours,
    latestError: streak.latestError,
    latestStatusCode: streak.latestStatusCode,
  };

  const dispatch = await dispatchAlertToOrg({
    orgId: opts.orgId,
    subject: content.subject,
    text: content.text,
    slackText: content.slackText,
    payload,
  });

  // Record the page even if every channel was unconfigured / failed:
  // gating cooldown on attempt (not delivery) means a permanently
  // misconfigured destination can't replay the same payload on every
  // tick.
  try {
    await db.execute(sql`
      INSERT INTO webhook_subscription_alert_state
        (subscription_id, last_alert_at, last_alert_streak, updated_at)
      VALUES (${opts.subscriptionId}, ${now.toISOString()}::timestamptz,
              ${streak.count}, NOW())
      ON CONFLICT (subscription_id) DO UPDATE SET
        last_alert_at      = EXCLUDED.last_alert_at,
        last_alert_streak  = EXCLUDED.last_alert_streak,
        updated_at         = NOW()
    `);
  } catch (e) {
    console.error("[DeliveryAlerts] failed to record last_alert_at:", e);
  }

  return { decision: "alerted", streak, thresholds, dispatch };
}
