import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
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

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

function readConsecFailures(): number {
  return readPositiveInt(
    "WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES",
    DEFAULT_CONSEC_FAILURES,
  );
}
function readFailureHours(): number {
  return readPositiveInt(
    "WEBHOOK_DELIVERY_ALERT_FAILURE_HOURS",
    DEFAULT_FAILURE_HOURS,
  );
}
function readCooldownMs(): number {
  const hours = readPositiveInt(
    "WEBHOOK_DELIVERY_ALERT_COOLDOWN_HOURS",
    DEFAULT_COOLDOWN_HOURS,
  );
  return hours * 60 * 60 * 1000;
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
    })().catch(err => {
      stateTableReady = null;
      throw err;
    });
  }
  return stateTableReady;
}

export interface DeliveryFailureAlertState {
  subscriptionId: number;
  lastAlertAt: string | null;
  lastAlertStreak: number;
  snoozedUntil: string | null;
  snoozedByUserId: number | null;
  snoozedAt: string | null;
  consecFailuresThreshold: number;
  failureHoursThreshold: number;
  cooldownHours: number;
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
}

function toIso(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function rowToState(
  row: StateRow | undefined,
  subscriptionId: number,
  channels: { emailConfigured: boolean; slackConfigured: boolean; webhookConfigured: boolean },
): DeliveryFailureAlertState {
  return {
    subscriptionId,
    lastAlertAt: toIso(row?.last_alert_at),
    lastAlertStreak: Number(row?.last_alert_streak ?? 0),
    snoozedUntil: toIso(row?.snoozed_until),
    snoozedByUserId:
      row?.snoozed_by_user_id == null ? null : Number(row.snoozed_by_user_id),
    snoozedAt: toIso(row?.snoozed_at),
    consecFailuresThreshold: readConsecFailures(),
    failureHoursThreshold: readFailureHours(),
    cooldownHours: Math.round(readCooldownMs() / (60 * 60 * 1000)),
    ...channels,
  };
}

export async function getDeliveryFailureAlertState(
  subscriptionId: number,
  orgId: number,
): Promise<DeliveryFailureAlertState> {
  await ensureStateTable();
  const [r, channels] = await Promise.all([
    db.execute(sql`
      SELECT subscription_id, last_alert_at, last_alert_streak,
             snoozed_until, snoozed_by_user_id, snoozed_at
        FROM webhook_subscription_alert_state
       WHERE subscription_id = ${subscriptionId}
    `),
    snapshotOrgChannelConfig(orgId),
  ]);
  const row = (r as unknown as { rows: StateRow[] }).rows[0];
  return rowToState(row, subscriptionId, channels);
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
  const [r, channels] = await Promise.all([
    db.execute(sql`
      SELECT s.subscription_id, s.last_alert_at, s.last_alert_streak,
             s.snoozed_until, s.snoozed_by_user_id, s.snoozed_at
        FROM webhook_subscription_alert_state s
        JOIN webhook_subscriptions sub ON sub.id = s.subscription_id
       WHERE sub.org_id = ${orgId}
         AND s.subscription_id = ANY(${ids}::bigint[])
    `),
    snapshotOrgChannelConfig(orgId),
  ]);
  const rows = (r as unknown as { rows: StateRow[] }).rows;
  const byId = new Map<number, StateRow>();
  for (const row of rows) byId.set(Number(row.subscription_id), row);
  return ids.map(id => rowToState(byId.get(id), id, channels));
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
  const consecThreshold = readConsecFailures();
  const failureHours = readFailureHours();
  const cooldownMs = readCooldownMs();
  const thresholds = {
    consecFailures: consecThreshold,
    failureHours,
    cooldownMs,
  };

  await ensureStateTable();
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
