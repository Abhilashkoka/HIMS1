/**
 * Weekly health-drop email digest. Per-CSM, per-org, idempotent on
 * ISO week. Mirrors the daily follow-up digest pattern in
 * `followupDigestService.ts`. Per-user opt-out and threshold override
 * live on `user_notification_prefs`.
 */
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "../email";
import { isEmailNotificationsEnabled } from "./followupDigestService";
import { logger } from "../../lib/logger";

/**
 * System-wide default drop threshold (pts) used when a CSM has no
 * per-user override. Configurable via `CRM_HEALTH_DROP_DEFAULT_THRESHOLD`
 * for ops to dial sensitivity per environment without a code change.
 * Coerced to an integer in [1, 100]; falls back to 5 on any invalid
 * value so a typo can't accidentally silence the digest entirely.
 */
function readDefaultDropThreshold(): number {
  const raw = Number(process.env["CRM_HEALTH_DROP_DEFAULT_THRESHOLD"]);
  if (!Number.isFinite(raw)) return 5;
  const n = Math.floor(raw);
  if (n < 1 || n > 100) return 5;
  return n;
}
export const DEFAULT_DROP_THRESHOLD = readDefaultDropThreshold();

type SubScoreKey = "usage" | "payment" | "support" | "engagement" | "nps";
const SUB_SCORE_LABELS: Record<SubScoreKey, string> = {
  usage: "Usage",
  payment: "Payments",
  support: "Support",
  engagement: "Engagement",
  nps: "NPS",
};

export interface HealthDropAccountRow {
  accountId: number;
  accountName: string;
  accountCode: string | null;
  branchId: number | null;
  compositeScore: number | null;
  topMoverKey: SubScoreKey;
  topMoverLabel: string;
  topMoverDelta: number;
  computedAt: string;
}

export interface HealthDropUserDigestPayload {
  userId: number;
  email: string;
  fullName: string;
  orgId: number;
  /** The threshold that was actually applied to this payload. */
  thresholdPts: number;
  accounts: HealthDropAccountRow[];
}

export interface HealthDropDigestResult {
  status:
    | "sent"
    | "skipped_no_email"
    | "skipped_no_drops"
    | "skipped_already_sent"
    | "skipped_email_disabled_org"
    | "skipped_user_opted_out"
    | "send_failed";
  userId: number;
  orgId: number;
  accountCount: number;
  thresholdPts: number;
}

export interface HealthDropDigestRunSummary {
  attempted: number;
  sent: number;
  skipped: number;
  failed: number;
  results: HealthDropDigestResult[];
}

let logTableReady: Promise<void> | null = null;
let prefsColumnsReady: Promise<void> | null = null;

function ensureLogTable(): Promise<void> {
  if (!logTableReady) {
    logTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS crm_health_drop_digest_log (
          digest_week     TEXT NOT NULL,
          org_id          INTEGER NOT NULL,
          user_id         INTEGER NOT NULL,
          account_count   INTEGER NOT NULL DEFAULT 0,
          threshold_pts   INTEGER NOT NULL DEFAULT 0,
          status          TEXT NOT NULL DEFAULT 'sent',
          sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (digest_week, org_id, user_id)
        )
      `);
    })().catch((err) => {
      logTableReady = null;
      throw err;
    });
  }
  return logTableReady;
}

/** Adds the per-CSM opt-out flag and threshold override columns. */
export function ensureHealthDropPrefsColumns(): Promise<void> {
  if (!prefsColumnsReady) {
    prefsColumnsReady = (async () => {
      const { ensureNotificationPrefsTable } = await import(
        "./followupDigestService"
      );
      await ensureNotificationPrefsTable();
      await db.execute(sql`
        ALTER TABLE user_notification_prefs
          ADD COLUMN IF NOT EXISTS health_drop_digest_email BOOLEAN NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS health_drop_threshold INTEGER
      `);
    })().catch((err) => {
      prefsColumnsReady = null;
      throw err;
    });
  }
  return prefsColumnsReady;
}

/** User ids (from the supplied list) that opted out. Missing rows = opted in. */
export async function loadHealthDropOptOuts(
  userIds: number[],
): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  const ids = userIds.map((n) => Number(n));
  const r = await pool.query<{ user_id: number }>(
    `SELECT user_id FROM user_notification_prefs
      WHERE health_drop_digest_email = FALSE
        AND user_id = ANY($1::int[])`,
    [ids],
  );
  const out = new Set<number>();
  for (const row of r.rows) out.add(Number(row.user_id));
  return out;
}

/** Map of `userId -> per-user threshold override`. Absent → use default. */
export async function loadHealthDropThresholds(
  userIds: number[],
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (userIds.length === 0) return out;
  const ids = userIds.map((n) => Number(n));
  const r = await pool.query<{ user_id: number; health_drop_threshold: number | null }>(
    `SELECT user_id, health_drop_threshold
       FROM user_notification_prefs
      WHERE user_id = ANY($1::int[])
        AND health_drop_threshold IS NOT NULL`,
    [ids],
  );
  for (const row of r.rows) {
    const v = Number(row.health_drop_threshold);
    if (Number.isFinite(v) && v > 0) out.set(Number(row.user_id), v);
  }
  return out;
}

/**
 * Window (days) within which the *latest* snapshot must have been
 * computed for an account to be eligible. Prevents re-emailing the
 * same stale drop in subsequent weeks if the recompute job stops
 * producing new snapshots. Eight days is a one-week window with a
 * day of slack for late nightly runs.
 */
export const LATEST_SNAPSHOT_WINDOW_DAYS = 8;

/**
 * Builds per-(owner, org) payloads of accounts whose biggest
 * sub-score drop crossed the owner's threshold and exceeds the
 * biggest sub-score rise. Mirrors the `biggestDropPts`/`minDrop`
 * filter built by `GET /api/crm/customer-health` in `routes/crm.ts`.
 * Filters once at SQL with the minimum threshold across all CSMs,
 * then re-filters in JS per owner to avoid fanning out one query
 * per user. Also requires a fresh latest snapshot so stale drops
 * don't get re-emailed week after week.
 */
export async function loadHealthDropPayloads(
  userThresholds: Map<number, number>,
  defaultThreshold: number,
  opts?: { now?: Date },
): Promise<HealthDropUserDigestPayload[]> {
  let minThreshold = defaultThreshold;
  for (const v of userThresholds.values()) {
    if (v < minThreshold) minThreshold = v;
  }
  if (minThreshold < 1) minThreshold = 1;

  const now = opts?.now ?? new Date();
  const cutoff = new Date(
    now.getTime() - LATEST_SNAPSHOT_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  );

  const r = await pool.query(
    `WITH latest AS (
       SELECT h.*
         FROM crm_account_health_scores h
        WHERE h.computed_at = (
          SELECT MAX(h2.computed_at)
            FROM crm_account_health_scores h2
           WHERE h2.account_id = h.account_id
             AND h2.org_id     = h.org_id
        )
          AND h.computed_at >= $1
     ),
     prev AS (
       SELECT h.*
         FROM crm_account_health_scores h
         JOIN latest l
           ON l.account_id = h.account_id
          AND l.org_id     = h.org_id
        WHERE h.computed_at = (
          SELECT MAX(p2.computed_at)
            FROM crm_account_health_scores p2
           WHERE p2.account_id = l.account_id
             AND p2.org_id     = l.org_id
             AND p2.computed_at < l.computed_at
        )
     )
     SELECT a.id              AS account_id,
            a.account_name,
            a.account_code,
            a.branch_id,
            a.org_id,
            a.assigned_to,
            u.email,
            u.full_name,
            l.composite_score,
            l.computed_at,
            COALESCE(p.usage_score      - l.usage_score,      0) AS usage_drop,
            COALESCE(p.payment_score    - l.payment_score,    0) AS payment_drop,
            COALESCE(p.support_score    - l.support_score,    0) AS support_drop,
            COALESCE(p.engagement_score - l.engagement_score, 0) AS engagement_drop,
            COALESCE(p.nps_score        - l.nps_score,        0) AS nps_drop,
            COALESCE(l.usage_score      - p.usage_score,      0) AS usage_rise,
            COALESCE(l.payment_score    - p.payment_score,    0) AS payment_rise,
            COALESCE(l.support_score    - p.support_score,    0) AS support_rise,
            COALESCE(l.engagement_score - p.engagement_score, 0) AS engagement_rise,
            COALESCE(l.nps_score        - p.nps_score,        0) AS nps_rise,
            GREATEST(
              0,
              COALESCE(p.usage_score      - l.usage_score,      0),
              COALESCE(p.payment_score    - l.payment_score,    0),
              COALESCE(p.support_score    - l.support_score,    0),
              COALESCE(p.engagement_score - l.engagement_score, 0),
              COALESCE(p.nps_score        - l.nps_score,        0)
            ) AS biggest_drop,
            GREATEST(
              0,
              COALESCE(l.usage_score      - p.usage_score,      0),
              COALESCE(l.payment_score    - p.payment_score,    0),
              COALESCE(l.support_score    - p.support_score,    0),
              COALESCE(l.engagement_score - p.engagement_score, 0),
              COALESCE(l.nps_score        - p.nps_score,        0)
            ) AS biggest_rise
       FROM crm_accounts a
       JOIN latest l ON l.account_id = a.id AND l.org_id = a.org_id
       LEFT JOIN prev p ON p.account_id = a.id AND p.org_id = a.org_id
       JOIN auth_users u ON u.id = a.assigned_to AND u.is_active = TRUE
      WHERE a.deleted_at IS NULL
        AND a.assigned_to IS NOT NULL
      ORDER BY a.org_id, a.assigned_to, biggest_drop DESC, a.account_name ASC`,
    [cutoff.toISOString()],
  );

  type SqlRow = {
    account_id: number;
    account_name: string;
    account_code: string | null;
    branch_id: number | null;
    org_id: number;
    assigned_to: number;
    email: string | null;
    full_name: string | null;
    composite_score: number | null;
    computed_at: Date | string;
    usage_drop: number;
    payment_drop: number;
    support_drop: number;
    engagement_drop: number;
    nps_drop: number;
    usage_rise: number;
    payment_rise: number;
    support_rise: number;
    engagement_rise: number;
    nps_rise: number;
    biggest_drop: number;
    biggest_rise: number;
  };

  const byUserOrg = new Map<string, HealthDropUserDigestPayload>();
  for (const raw of r.rows as SqlRow[]) {
    const userId = Number(raw.assigned_to);
    const orgId = Number(raw.org_id);
    const userThreshold = userThresholds.get(userId) ?? defaultThreshold;
    const drop = Number(raw.biggest_drop) || 0;
    const rise = Number(raw.biggest_rise) || 0;
    // Re-filter against this owner's specific threshold.
    if (drop < userThreshold) continue;
    if (drop < rise) continue; // dominant move is a rise — skip

    // Top-mover dimension; ties follow the dashboard's display order.
    const candidates: Array<{ key: SubScoreKey; drop: number }> = [
      { key: "usage", drop: Number(raw.usage_drop) || 0 },
      { key: "payment", drop: Number(raw.payment_drop) || 0 },
      { key: "support", drop: Number(raw.support_drop) || 0 },
      { key: "engagement", drop: Number(raw.engagement_drop) || 0 },
      { key: "nps", drop: Number(raw.nps_drop) || 0 },
    ];
    let top = candidates[0]!;
    for (const c of candidates) {
      if (c.drop > top.drop) top = c;
    }
    if (top.drop <= 0) continue; // belt-and-braces: shouldn't happen

    const key = `${userId}:${orgId}`;
    let bucket = byUserOrg.get(key);
    if (!bucket) {
      bucket = {
        userId,
        email: (raw.email ?? "").trim(),
        fullName: raw.full_name ?? "",
        orgId,
        thresholdPts: userThreshold,
        accounts: [],
      };
      byUserOrg.set(key, bucket);
    }

    const computedAtIso =
      raw.computed_at instanceof Date
        ? raw.computed_at.toISOString()
        : new Date(String(raw.computed_at)).toISOString();

    bucket.accounts.push({
      accountId: Number(raw.account_id),
      accountName: raw.account_name,
      accountCode: raw.account_code,
      branchId: raw.branch_id == null ? null : Number(raw.branch_id),
      compositeScore: raw.composite_score == null ? null : Number(raw.composite_score),
      topMoverKey: top.key,
      topMoverLabel: SUB_SCORE_LABELS[top.key],
      topMoverDelta: -top.drop, // signed: drops are negative
      computedAt: computedAtIso,
    });
  }
  return [...byUserOrg.values()];
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Resolves the absolute base URL for health-drop digest links.
 * Email clients can't follow relative URLs, so we resolve in this
 * order:
 *   1. Explicit `CRM_HEALTH_DROP_DIGEST_URL` (full URL incl. path).
 *   2. First entry in `REPLIT_DOMAINS` joined with `/crm/customer-health`.
 *   3. Fallback to a relative path (development only) and log a
 *      warning so the misconfiguration is visible.
 */
export function resolveHealthDigestBaseUrl(): string {
  const explicit = process.env["CRM_HEALTH_DROP_DIGEST_URL"];
  if (explicit && /^https?:\/\//i.test(explicit)) return explicit;
  if (explicit) {
    logger.warn(
      { value: explicit },
      "CRM_HEALTH_DROP_DIGEST_URL is not absolute; email links may not resolve",
    );
  }
  const domains = process.env["REPLIT_DOMAINS"];
  if (domains) {
    const first = domains.split(",")[0]?.trim();
    if (first) return `https://${first}/crm/customer-health`;
  }
  logger.warn(
    "No CRM_HEALTH_DROP_DIGEST_URL or REPLIT_DOMAINS set; digest links will be relative",
  );
  return "/crm/customer-health";
}

function buildHealthLink(accountId: number | null): string {
  const base = resolveHealthDigestBaseUrl();
  if (accountId == null) return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}accountId=${accountId}`;
}

export interface HealthDropDigestRender {
  subject: string;
  text: string;
  html: string;
}

/** Pure renderer — exported for unit tests. */
export function renderHealthDropDigest(
  payload: HealthDropUserDigestPayload,
): HealthDropDigestRender {
  const n = payload.accounts.length;
  const subject =
    `[HIMS] ${n} account${n === 1 ? "" : "s"} with health drops ≥ ` +
    `${payload.thresholdPts} pts this week`;

  const indexLink = buildHealthLink(null);
  const greeting = payload.fullName
    ? `Hi ${payload.fullName.split(" ")[0]},`
    : `Hi,`;

  const fmtRowText = (row: HealthDropAccountRow): string => {
    const link = buildHealthLink(row.accountId);
    const code = row.accountCode ? ` (${row.accountCode})` : "";
    const sign = row.topMoverDelta > 0 ? "+" : "";
    const composite =
      row.compositeScore != null
        ? `, composite ${row.compositeScore}`
        : "";
    return (
      `  - ${row.accountName}${code}: ${row.topMoverLabel} ${sign}${row.topMoverDelta}` +
      ` pts${composite} -> ${link}`
    );
  };

  const textParts = [
    greeting,
    ``,
    `${n} of your account${n === 1 ? "" : "s"} had a sub-score drop of ` +
      `${payload.thresholdPts}+ pts since the previous snapshot:`,
    ``,
    ...payload.accounts.map(fmtRowText),
    ``,
    `Open Customer Health: ${indexLink}`,
    ``,
    `You are receiving this because you own at least one account whose ` +
      `health dropped by ${payload.thresholdPts}+ pts this week. ` +
      `Adjust the threshold or unsubscribe in your notification ` +
      `preferences.`,
  ];
  const text = textParts.join("\n");

  const fmtRowHtml = (row: HealthDropAccountRow): string => {
    const link = escapeHtml(buildHealthLink(row.accountId));
    const name = escapeHtml(row.accountName);
    const code = row.accountCode
      ? ` <span style="color:#9CA3AF">(${escapeHtml(row.accountCode)})</span>`
      : "";
    const composite =
      row.compositeScore != null
        ? `<span style="color:#6B7280;font-size:12px">composite ${escapeHtml(
            String(row.compositeScore),
          )}</span>`
        : "";
    const deltaText = `${row.topMoverLabel} ${row.topMoverDelta > 0 ? "+" : ""}${row.topMoverDelta}`;
    return (
      `<li style="margin-bottom:10px">` +
      `<a href="${link}" style="color:#111;text-decoration:none;font-weight:600">${name}</a>${code}<br/>` +
      `<span style="display:inline-block;padding:2px 6px;border-radius:4px;background:#FEE2E2;color:#991B1B;font-size:11px;font-weight:600;margin-right:6px">` +
      `${escapeHtml(deltaText)} pts</span>` +
      composite +
      `</li>`
    );
  };

  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <p>${escapeHtml(greeting)}</p>
    <p><strong>${n}</strong> of your account${n === 1 ? "" : "s"} had a sub-score drop of <strong>${payload.thresholdPts}+ pts</strong> since the previous snapshot:</p>
    <ul style="padding-left:18px">${payload.accounts.map(fmtRowHtml).join("")}</ul>
    <p style="margin-top:20px">
      <a href="${escapeHtml(indexLink)}" style="color:#2563EB">Open Customer Health &rarr;</a>
    </p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because you own at least one account whose health
      dropped by ${payload.thresholdPts}+ pts this week. Adjust the threshold
      or unsubscribe in your notification preferences.
    </p>
  </div>`;

  return { subject, text, html };
}

interface RecordSendOpts {
  digestWeek: string;
  userId: number;
  orgId: number;
  accountCount: number;
  thresholdPts: number;
  status: string;
}

async function recordSend(opts: RecordSendOpts): Promise<void> {
  // ON CONFLICT — latest attempt's outcome wins.
  await db.execute(sql`
    INSERT INTO crm_health_drop_digest_log
      (digest_week, org_id, user_id, account_count, threshold_pts, status, sent_at)
    VALUES (${opts.digestWeek}, ${opts.orgId}, ${opts.userId},
            ${opts.accountCount}, ${opts.thresholdPts}, ${opts.status}, NOW())
    ON CONFLICT (digest_week, org_id, user_id)
    DO UPDATE SET
      status = EXCLUDED.status,
      account_count = EXCLUDED.account_count,
      threshold_pts = EXCLUDED.threshold_pts,
      sent_at = EXCLUDED.sent_at
  `);
}

async function alreadySentThisWeek(
  digestWeek: string,
  orgId: number,
  userId: number,
): Promise<boolean> {
  const r = await db.execute(sql`
    SELECT 1 FROM crm_health_drop_digest_log
     WHERE digest_week = ${digestWeek}
       AND org_id = ${orgId}
       AND user_id = ${userId}
       AND status = 'sent'
  `);
  return r.rows.length > 0;
}

/** ISO week id (`yyyy-Www`). Matches the scheduler's `weekId` helper. */
export function isoWeekId(d: Date): string {
  const target = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  const dayNum = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const week =
    1 +
    Math.round(
      ((target.getTime() - firstThursday.getTime()) / 86_400_000 -
        3 +
        ((firstThursday.getUTCDay() + 6) % 7)) /
        7,
    );
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Sends the weekly digest. Pass `force: true` to bypass per-week idempotency. */
export async function runHealthDropDigest(opts?: {
  now?: Date;
  force?: boolean;
}): Promise<HealthDropDigestRunSummary> {
  const now = opts?.now ?? new Date();
  const digestWeek = isoWeekId(now);

  if (!isEmailConfigured()) {
    return { attempted: 0, sent: 0, skipped: 0, failed: 0, results: [] };
  }

  await ensureLogTable();
  await ensureHealthDropPrefsColumns();
  const emailEnabled = await isEmailNotificationsEnabled();

  // Pre-load thresholds only for users we might notify (account owners).
  const ownerRows = await db.execute(sql`
    SELECT DISTINCT assigned_to AS owner_id
      FROM crm_accounts
     WHERE deleted_at IS NULL
       AND assigned_to IS NOT NULL
  `);
  const ownerIds = (ownerRows.rows as Array<{ owner_id: number }>).map(
    (r) => Number(r.owner_id),
  );
  const thresholds = await loadHealthDropThresholds(ownerIds);
  const optedOut = await loadHealthDropOptOuts(ownerIds);

  const payloads = await loadHealthDropPayloads(
    thresholds,
    DEFAULT_DROP_THRESHOLD,
    { now },
  );

  const results: HealthDropDigestResult[] = [];

  for (const p of payloads) {
    if (p.accounts.length === 0) {
      results.push({
        status: "skipped_no_drops",
        userId: p.userId,
        orgId: p.orgId,
        accountCount: 0,
        thresholdPts: p.thresholdPts,
      });
      continue;
    }

    if (!emailEnabled) {
      await recordSend({
        digestWeek,
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
        status: "skipped_email_disabled_org",
      });
      results.push({
        status: "skipped_email_disabled_org",
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
      });
      continue;
    }

    if (optedOut.has(p.userId)) {
      results.push({
        status: "skipped_user_opted_out",
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
      });
      continue;
    }

    if (!p.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) {
      await recordSend({
        digestWeek,
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
        status: "skipped_no_email",
      });
      results.push({
        status: "skipped_no_email",
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
      });
      continue;
    }

    if (
      !opts?.force &&
      (await alreadySentThisWeek(digestWeek, p.orgId, p.userId))
    ) {
      results.push({
        status: "skipped_already_sent",
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
      });
      continue;
    }

    const { subject, text, html } = renderHealthDropDigest(p);
    let ok = false;
    try {
      ok = await sendMail({ to: p.email, subject, text, html });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(
        `[CRM Health-Drop Digest] sendMail to user ${p.userId} (${p.email}) threw:`,
        e instanceof Error ? e.message : String(e),
      );
      ok = false;
    }
    if (!ok) {
      await recordSend({
        digestWeek,
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
        status: "send_failed",
      });
      results.push({
        status: "send_failed",
        userId: p.userId,
        orgId: p.orgId,
        accountCount: p.accounts.length,
        thresholdPts: p.thresholdPts,
      });
      continue;
    }

    await recordSend({
      digestWeek,
      userId: p.userId,
      orgId: p.orgId,
      accountCount: p.accounts.length,
      thresholdPts: p.thresholdPts,
      status: "sent",
    });
    results.push({
      status: "sent",
      userId: p.userId,
      orgId: p.orgId,
      accountCount: p.accounts.length,
      thresholdPts: p.thresholdPts,
    });
  }

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const r of results) {
    if (r.status === "sent") sent++;
    else if (r.status === "send_failed") failed++;
    else skipped++;
  }
  return { attempted: results.length, sent, skipped, failed, results };
}

/** Test hook — exposed so the digest log table can be reset between specs. */
export function __resetHealthDropDigestForTests(): void {
  logTableReady = null;
  prefsColumnsReady = null;
}
