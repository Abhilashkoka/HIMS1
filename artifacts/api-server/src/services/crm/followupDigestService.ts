/**
 * Daily Follow-up Email Digest (Task #589)
 *
 * After the daily follow-ups scheduler flips overdue tasks via
 * `sendDailyReminders` in `taskService.ts`, this service sends each
 * assignee with overdue items a single email summarising their
 * overdue + upcoming follow-ups, mirroring what the
 * "My Follow-ups" widget on `/crm/customer-health` shows.
 *
 * Design choices:
 *
 *   - We use the same scoping rule as the in-app
 *     `GET /api/crm/tasks/my-followups` endpoint: tasks are surfaced
 *     to a user only when `assignedTo == user.id`. This is the same
 *     defence-in-depth used in the widget, and it implicitly inherits
 *     branch scoping (a branch user only ever has their own
 *     assignments — even an HQ admin sees only their own follow-ups
 *     in the widget). We therefore key the digest by `assignedTo`
 *     and only send to the assignee themselves.
 *
 *   - "Upcoming" mirrors the widget default of `lookaheadDays=7`:
 *     pending/in_progress tasks with a due date in the next 7 days.
 *
 *   - User notification preferences: we honour the hospital-wide
 *     `settings.enable_email_notifications` flag. If it is disabled
 *     (or the row is missing), we skip sending for everyone in the
 *     org. We *also* honour the per-user opt-out stored in
 *     `user_notification_prefs.followup_digest_email` (Task #629/#636);
 *     missing rows are treated as opted-in so existing deployments
 *     keep getting digests without a backfill. The hospital-wide flag
 *     is checked first, so when both apply the result reads
 *     `skipped_email_disabled_org` rather than `skipped_user_opted_out`
 *     — i.e. the org-wide kill-switch wins. Users without an `email`
 *     value on `auth_users` are also skipped.
 *
 *   - Tenant isolation: payloads are grouped by `(assigned_to, org_id)`
 *     so a user who has assignments across two orgs gets two separate
 *     emails — one per org — and never a single mixed digest. The
 *     overdue-membership sub-select is correlated on the same
 *     `(assigned_to, org_id)` pair, and the `crm_followup_digest_log`
 *     primary key is `(digest_date, org_id, user_id)` so per-org sends
 *     don't suppress each other on the same UTC day.
 *
 *   - Idempotency: a per-(user, org)/per-day row in
 *     `crm_followup_digest_log`
 *     (PRIMARY KEY (digest_date, org_id, user_id)) prevents the digest
 *     from being re-sent for the same (user, org) pair on the same day
 *     if the scheduler restarts inside the same window.
 *
 *   - Deep links: each row links to `/crm/customer-health` (the page
 *     that hosts the widget). The base path can be overridden with
 *     the `CRM_FOLLOWUPS_URL` env var (parallel to
 *     `FINANCE_APPROVALS_URL` in the override digest).
 */
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "../email";

export interface FollowupTaskRow {
  id: number;
  taskTitle: string;
  taskType: string | null;
  priority: string | null;
  status: string;
  dueDate: Date | null;
  branchId: number | null;
  leadId: number | null;
  accountId: number | null;
  dealId: number | null;
  accountName: string | null;
  leadName: string | null;
  dealName: string | null;
}

export interface UserDigestPayload {
  userId: number;
  email: string;
  fullName: string;
  orgId: number;
  overdue: FollowupTaskRow[];
  upcoming: FollowupTaskRow[];
}

export interface FollowupDigestResult {
  status:
    | "sent"
    | "skipped_no_email"
    | "skipped_no_overdue"
    | "skipped_already_sent"
    | "skipped_email_disabled_org"
    | "skipped_user_opted_out"
    | "send_failed";
  userId: number;
  orgId: number;
  overdueCount: number;
  upcomingCount: number;
}

export interface FollowupDigestRunSummary {
  attempted: number;
  sent: number;
  skipped: number;
  failed: number;
  results: FollowupDigestResult[];
}

const DEFAULT_LOOKAHEAD_DAYS = 7;

let logTableReady: Promise<void> | null = null;

function ensureLogTable(): Promise<void> {
  if (!logTableReady) {
    logTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS crm_followup_digest_log (
          digest_date     DATE NOT NULL,
          org_id          INTEGER NOT NULL,
          user_id         INTEGER NOT NULL,
          overdue_count   INTEGER NOT NULL DEFAULT 0,
          upcoming_count  INTEGER NOT NULL DEFAULT 0,
          status          TEXT NOT NULL DEFAULT 'sent',
          sent_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (digest_date, org_id, user_id)
        )
      `);
    })().catch(err => {
      logTableReady = null;
      throw err;
    });
  }
  return logTableReady;
}

let prefsTableReady: Promise<void> | null = null;

/**
 * Idempotently ensures `user_notification_prefs` exists. Mirrors
 * `ensureLogTable` so deployments that haven't run drizzle migrations
 * still get the per-user opt-out behaviour for free.
 */
export function ensureNotificationPrefsTable(): Promise<void> {
  if (!prefsTableReady) {
    prefsTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS user_notification_prefs (
          user_id                INTEGER PRIMARY KEY
                                  REFERENCES auth_users(id) ON DELETE CASCADE,
          followup_digest_email  BOOLEAN NOT NULL DEFAULT TRUE,
          updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      // Task #648: extend with override + alert digest opt-out flags so
      // existing deployments (which created the table with only the
      // follow-up column) gain the new opt-out surfaces without a
      // separate migration step.
      await db.execute(sql`
        ALTER TABLE user_notification_prefs
          ADD COLUMN IF NOT EXISTS override_digest_email BOOLEAN NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS alert_digest_email    BOOLEAN NOT NULL DEFAULT TRUE
      `);
      // Task #713: track who last changed each row so a user can see
      // when an admin flipped a preference on their behalf. Nullable
      // because legacy rows have no actor on record; self-edits write
      // the user's own id so the GET response can render
      // "Changed by you" vs "Changed by <admin>".
      await db.execute(sql`
        ALTER TABLE user_notification_prefs
          ADD COLUMN IF NOT EXISTS updated_by INTEGER
            REFERENCES auth_users(id) ON DELETE SET NULL
      `);
      // Task #1315: per-admin comparison-window choice for the Webhooks
      // "Last 24h purger activity" card ("prev24h" / "avg7d"). Mirrors
      // migration 0035 so deployments whose table was bootstrapped at
      // runtime (rather than provisioned by `migrate`) also gain the
      // column without a separate step. NULL = never chosen → the read
      // endpoint falls back to the default ("prev24h").
      await db.execute(sql`
        ALTER TABLE user_notification_prefs
          ADD COLUMN IF NOT EXISTS purger_activity_baseline VARCHAR(16)
      `);
    })().catch(err => {
      prefsTableReady = null;
      throw err;
    });
  }
  return prefsTableReady;
}

/**
 * Returns the set of user ids (from the supplied list) that have
 * **opted out** of the daily follow-up email digest. Users without a
 * row in `user_notification_prefs` are treated as opted-in (the
 * column default is TRUE), so existing deployments keep their current
 * behaviour without a backfill.
 */
export async function loadFollowupDigestOptOuts(
  userIds: number[],
): Promise<Set<number>> {
  if (userIds.length === 0) return new Set();
  // Coerce to numbers up-front and bind the array as a single parameter
  // (`$1::int[]`) — avoids string interpolation into SQL and lets pg
  // serialise the array natively.
  const ids = userIds.map(n => Number(n));
  const r = await pool.query<{ user_id: number }>(
    `SELECT user_id FROM user_notification_prefs
      WHERE followup_digest_email = FALSE
        AND user_id = ANY($1::int[])`,
    [ids],
  );
  const out = new Set<number>();
  for (const row of r.rows) {
    out.add(Number(row.user_id));
  }
  return out;
}

/**
 * Returns true when the hospital-wide email-notifications flag is enabled.
 * Treated as enabled when the `settings` row is missing so deployments that
 * have never opened the settings page still get digests by default
 * (matching the schema default of TRUE).
 */
export async function isEmailNotificationsEnabled(): Promise<boolean> {
  // Use information_schema first so the function does not throw on
  // installs that haven't migrated the `settings` table yet — those
  // deployments should still get digests (default behaviour).
  const tbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='settings'
  `);
  if (tbl.rows.length === 0) return true;
  const col = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
     WHERE table_name='settings' AND column_name='enable_email_notifications'
  `);
  if (col.rows.length === 0) return true;
  const r = await db.execute(sql`
    SELECT enable_email_notifications AS v FROM settings ORDER BY id LIMIT 1
  `);
  if (r.rows.length === 0) return true;
  const row = r.rows[0] as { v: boolean | null };
  return row.v !== false;
}

/**
 * Find every (assignee, org) pair with at least one overdue follow-up
 * task, plus (in the same query batch) their upcoming pending/in_progress
 * tasks due within `lookaheadDays`. Mirrors the predicate used by
 * `GET /api/crm/tasks/my-followups`, which scopes by the caller's
 * authenticated `actor.orgId` — so a user assigned to tasks in two orgs
 * (e.g. a super-admin) gets two separate payloads, one per org, never a
 * single mixed digest. The overdue-membership sub-select is correlated
 * on the same `(assigned_to, org_id)` pair so the upcoming items pulled
 * for a payload always belong to the same org as the overdue items
 * driving it.
 */
export async function loadDigestPayloads(
  now: Date = new Date(),
  lookaheadDays: number = DEFAULT_LOOKAHEAD_DAYS,
  scope?: { orgId?: number; userId?: number },
): Promise<UserDigestPayload[]> {
  const lookaheadCutoff = new Date(
    now.getTime() + lookaheadDays * 24 * 60 * 60 * 1000,
  );
  // Optional scoping (used by the admin "resend digest" endpoint) is
  // applied identically to both the outer pull and the overdue
  // membership sub-select. Applying it to the sub-select preserves the
  // "must have at least one overdue task" gate when narrowing to a
  // single org/user — otherwise a per-user resend would happily email
  // someone whose overdue work belongs to a *different* user but who
  // happens to share an org.
  const params: unknown[] = [lookaheadCutoff.toISOString()];
  const outerExtra: string[] = [];
  const subExtra: string[] = [];
  if (scope?.orgId != null) {
    params.push(Number(scope.orgId));
    const p = `$${params.length}`;
    outerExtra.push(`AND t.org_id = ${p}`);
    subExtra.push(`AND org_id = ${p}`);
  }
  if (scope?.userId != null) {
    params.push(Number(scope.userId));
    const p = `$${params.length}`;
    outerExtra.push(`AND t.assigned_to = ${p}`);
    subExtra.push(`AND assigned_to = ${p}`);
  }
  const r = await pool.query(
    `SELECT t.id, t.task_title, t.task_type, t.priority, t.status,
            t.due_date, t.branch_id, t.lead_id, t.account_id, t.deal_id,
            t.assigned_to, t.org_id,
            u.email, u.full_name,
            a.account_name, l.lead_name, d.deal_name
       FROM crm_tasks t
       JOIN auth_users u ON u.id = t.assigned_to
       LEFT JOIN crm_accounts a ON a.id = t.account_id AND a.org_id = t.org_id
       LEFT JOIN crm_leads    l ON l.id = t.lead_id    AND l.org_id = t.org_id
       LEFT JOIN crm_deals    d ON d.id = t.deal_id    AND d.org_id = t.org_id
      WHERE u.is_active = true
        ${outerExtra.join("\n        ")}
        AND (t.assigned_to, t.org_id) IN (
          SELECT DISTINCT assigned_to, org_id
            FROM crm_tasks
           WHERE status = 'overdue'
             AND assigned_to IS NOT NULL
             ${subExtra.join("\n             ")}
        )
        AND (
          t.status = 'overdue'
          OR (
            t.status IN ('pending','in_progress')
            AND t.due_date IS NOT NULL
            AND t.due_date <= $1
          )
        )
      ORDER BY t.org_id,
               t.assigned_to,
               CASE WHEN t.status = 'overdue' THEN 0 ELSE 1 END,
               t.due_date ASC NULLS LAST`,
    params,
  );

  type SqlRow = {
    id: number;
    task_title: string;
    task_type: string | null;
    priority: string | null;
    status: string;
    due_date: string | Date | null;
    branch_id: number | null;
    lead_id: number | null;
    account_id: number | null;
    deal_id: number | null;
    assigned_to: number;
    org_id: number;
    email: string | null;
    full_name: string | null;
    account_name: string | null;
    lead_name: string | null;
    deal_name: string | null;
  };

  // Key by `${userId}:${orgId}` so a user who has assignments across
  // multiple orgs gets one payload per org rather than a single mixed
  // digest.
  const byUserOrg = new Map<string, UserDigestPayload>();
  for (const raw of r.rows as SqlRow[]) {
    const userId = Number(raw.assigned_to);
    const orgId = Number(raw.org_id);
    const key = `${userId}:${orgId}`;
    let bucket = byUserOrg.get(key);
    if (!bucket) {
      bucket = {
        userId,
        email: (raw.email ?? "").trim(),
        fullName: raw.full_name ?? "",
        orgId,
        overdue: [],
        upcoming: [],
      };
      byUserOrg.set(key, bucket);
    }
    const due =
      raw.due_date instanceof Date
        ? raw.due_date
        : raw.due_date != null
          ? new Date(String(raw.due_date))
          : null;
    const row: FollowupTaskRow = {
      id: Number(raw.id),
      taskTitle: raw.task_title,
      taskType: raw.task_type,
      priority: raw.priority,
      status: raw.status,
      dueDate: due,
      branchId: raw.branch_id == null ? null : Number(raw.branch_id),
      leadId: raw.lead_id == null ? null : Number(raw.lead_id),
      accountId: raw.account_id == null ? null : Number(raw.account_id),
      dealId: raw.deal_id == null ? null : Number(raw.deal_id),
      accountName: raw.account_name,
      leadName: raw.lead_name,
      dealName: raw.deal_name,
    };
    if (raw.status === "overdue") {
      bucket.overdue.push(row);
    } else {
      bucket.upcoming.push(row);
    }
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

function fmtDue(d: Date | null): string {
  if (!d) return "no due date";
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function rowSubject(t: FollowupTaskRow): string {
  const target =
    t.accountName ||
    t.leadName ||
    t.dealName ||
    (t.accountId
      ? `Account #${t.accountId}`
      : t.leadId
        ? `Lead #${t.leadId}`
        : t.dealId
          ? `Deal #${t.dealId}`
          : "");
  return target ? `${t.taskTitle} — ${target}` : t.taskTitle;
}

function buildFollowupsLink(taskId: number | null): string {
  const base = process.env["CRM_FOLLOWUPS_URL"] || "/crm/customer-health";
  if (taskId == null) return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}taskId=${taskId}`;
}

export interface FollowupDigestRender {
  subject: string;
  text: string;
  html: string;
}

/**
 * Pure rendering — exposed for unit tests so we don't need a live SMTP
 * server to verify subject/body shape.
 */
export function renderFollowupDigest(
  payload: UserDigestPayload,
): FollowupDigestRender {
  const overdueCount = payload.overdue.length;
  const upcomingCount = payload.upcoming.length;
  const subject =
    `[HIMS] ${overdueCount} overdue follow-up${overdueCount === 1 ? "" : "s"} — ` +
    `please review`;

  const indexLink = buildFollowupsLink(null);

  const overdueLines = payload.overdue.map(t => {
    const sub = rowSubject(t);
    const link = buildFollowupsLink(t.id);
    return `  - ${sub} (due ${fmtDue(t.dueDate)}) -> ${link}`;
  });
  const upcomingLines = payload.upcoming.map(t => {
    const sub = rowSubject(t);
    const link = buildFollowupsLink(t.id);
    return `  - ${sub} (due ${fmtDue(t.dueDate)}) -> ${link}`;
  });

  const greeting = payload.fullName
    ? `Hi ${payload.fullName.split(" ")[0]},`
    : `Hi,`;

  const textParts = [
    greeting,
    ``,
    `You have ${overdueCount} overdue follow-up${overdueCount === 1 ? "" : "s"} in HIMS:`,
    ``,
    ...(overdueLines.length === 0 ? [`  (none)`] : overdueLines),
  ];
  if (upcomingCount > 0) {
    textParts.push(
      ``,
      `Coming up in the next 7 days (${upcomingCount}):`,
      ``,
      ...upcomingLines,
    );
  }
  textParts.push(
    ``,
    `Open the My Follow-ups dashboard: ${indexLink}`,
    ``,
    `You are receiving this because at least one follow-up task assigned to you is overdue.`,
  );
  const text = textParts.join("\n");

  const renderRow = (t: FollowupTaskRow): string => {
    const link = escapeHtml(buildFollowupsLink(t.id));
    const sub = escapeHtml(rowSubject(t));
    const due = escapeHtml(fmtDue(t.dueDate));
    const sevColor =
      t.priority === "urgent"
        ? "#DC2626"
        : t.priority === "high"
          ? "#D97706"
          : "#6B7280";
    const sev = escapeHtml((t.priority ?? "normal").toUpperCase());
    return (
      `<li style="margin-bottom:8px">` +
      `<span style="display:inline-block;min-width:54px;padding:2px 6px;border-radius:4px;background:${sevColor};color:#fff;font-size:11px;font-weight:600">${sev}</span> ` +
      `<a href="${link}" style="color:#111;text-decoration:none;font-weight:600">${sub}</a><br/>` +
      `<span style="color:#6B7280;font-size:12px">due ${due}</span>` +
      `</li>`
    );
  };

  const overdueHtml =
    payload.overdue.length === 0
      ? `<p style="color:#6B7280">(none)</p>`
      : `<ul style="padding-left:18px">${payload.overdue.map(renderRow).join("")}</ul>`;
  const upcomingHtml =
    payload.upcoming.length === 0
      ? ``
      : `<h3 style="margin:20px 0 8px 0;font-size:14px">Coming up in the next 7 days (${payload.upcoming.length})</h3>` +
        `<ul style="padding-left:18px">${payload.upcoming.map(renderRow).join("")}</ul>`;

  const html = `<div style="font-family:system-ui,sans-serif;color:#111;max-width:640px">
    <p>${escapeHtml(greeting)}</p>
    <p>You have <strong>${overdueCount}</strong> overdue follow-up${overdueCount === 1 ? "" : "s"} in HIMS:</p>
    ${overdueHtml}
    ${upcomingHtml}
    <p style="margin-top:20px">
      <a href="${escapeHtml(indexLink)}" style="color:#2563EB">Open the My Follow-ups dashboard &rarr;</a>
    </p>
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">
      You are receiving this because at least one follow-up task assigned to you is overdue.
    </p>
  </div>`;

  return { subject, text, html };
}

interface RecordSendOpts {
  digestDate: string;
  userId: number;
  orgId: number;
  overdueCount: number;
  upcomingCount: number;
  status: string;
}

async function recordSend(opts: RecordSendOpts): Promise<void> {
  // Idempotency key includes org_id so a user with assignments in two
  // orgs doesn't get one org's send suppressed because the other was
  // recorded first the same UTC day.
  //
  // ON CONFLICT DO UPDATE so the latest attempt's outcome wins. This
  // matters for the admin readout (Task #630): if today's first run
  // recorded `send_failed` and a later run succeeded, the user-visible
  // log should report `sent`, not the stale failure. Idempotency for
  // *delivery* is still enforced separately by `alreadySentToday`,
  // which only short-circuits when the existing row is `status='sent'`
  // — so a previously-failed row will be retried, then upserted to
  // `sent` here.
  await db.execute(sql`
    INSERT INTO crm_followup_digest_log
      (digest_date, org_id, user_id, overdue_count, upcoming_count, status, sent_at)
    VALUES (${opts.digestDate}::date, ${opts.orgId}, ${opts.userId},
            ${opts.overdueCount}, ${opts.upcomingCount}, ${opts.status}, NOW())
    ON CONFLICT (digest_date, org_id, user_id)
    DO UPDATE SET
      status = EXCLUDED.status,
      overdue_count = EXCLUDED.overdue_count,
      upcoming_count = EXCLUDED.upcoming_count,
      sent_at = EXCLUDED.sent_at
  `);
}

async function alreadySentToday(
  digestDate: string,
  orgId: number,
  userId: number,
): Promise<boolean> {
  const r = await db.execute(sql`
    SELECT 1 FROM crm_followup_digest_log
     WHERE digest_date = ${digestDate}::date
       AND org_id = ${orgId}
       AND user_id = ${userId}
       AND status = 'sent'
  `);
  return r.rows.length > 0;
}

/**
 * Send the daily follow-up digest. Returns a per-user breakdown so the
 * scheduler log can surface counts.
 *
 * Pass `force: true` to bypass per-day idempotency (useful for manual
 * "send now" admin actions in the future).
 */
export async function runFollowupDigest(opts?: {
  now?: Date;
  force?: boolean;
  orgId?: number;
  userId?: number;
}): Promise<FollowupDigestRunSummary> {
  const now = opts?.now ?? new Date();
  const digestDate = now.toISOString().slice(0, 10);

  // Cheap guard: if email is not configured at all, bail out before
  // touching the DB.
  if (!isEmailConfigured()) {
    return { attempted: 0, sent: 0, skipped: 0, failed: 0, results: [] };
  }

  await ensureLogTable();
  await ensureNotificationPrefsTable();
  const emailEnabled = await isEmailNotificationsEnabled();

  const payloads = await loadDigestPayloads(
    now,
    DEFAULT_LOOKAHEAD_DAYS,
    opts?.orgId != null || opts?.userId != null
      ? { orgId: opts?.orgId, userId: opts?.userId }
      : undefined,
  );

  // Pre-load per-user opt-outs in a single query so we don't issue N
  // round-trips inside the send loop. Users with no row are treated as
  // opted-in (default behaviour preserved).
  const optedOut = await loadFollowupDigestOptOuts(
    [...new Set(payloads.map(p => p.userId))],
  );

  const results: FollowupDigestResult[] = [];

  for (const p of payloads) {
    if (p.overdue.length === 0) {
      // The SQL filters by membership in (status='overdue'), so this
      // branch only fires if a row was deleted between the membership
      // sub-select and the main pull. Skip silently — the race is
      // benign and persisting a "no overdue" row would be misleading
      // in the admin readout (the user *did* have overdue work when
      // we computed who to email).
      results.push({
        status: "skipped_no_overdue",
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: 0,
        upcomingCount: p.upcoming.length,
      });
      continue;
    }

    if (!emailEnabled) {
      // Persist so the admin readout can explain "the digest was off
      // for the whole org today" without a separate audit surface.
      await recordSend({
        digestDate,
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
        status: "skipped_email_disabled_org",
      });
      results.push({
        status: "skipped_email_disabled_org",
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
      });
      continue;
    }

    // Per-user opt-out (Task #629). Honoured even when the org-wide
    // email flag is on. Checked after the org-wide gate so the run
    // summary surfaces the more general reason first when both apply.
    if (optedOut.has(p.userId)) {
      results.push({
        status: "skipped_user_opted_out",
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
      });
      continue;
    }

    if (!p.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) {
      // Persist so the admin readout can answer "why didn't user X
      // get the email?" by surfacing the missing-email reason.
      await recordSend({
        digestDate,
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
        status: "skipped_no_email",
      });
      results.push({
        status: "skipped_no_email",
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
      });
      continue;
    }

    if (!opts?.force && (await alreadySentToday(digestDate, p.orgId, p.userId))) {
      // Don't persist — this is the idempotency short-circuit; the
      // existing 'sent' row is already in the log and re-recording
      // would either be a no-op or overwrite the canonical status.
      results.push({
        status: "skipped_already_sent",
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
      });
      continue;
    }

    const { subject, text, html } = renderFollowupDigest(p);
    let ok = false;
    try {
      ok = await sendMail({ to: p.email, subject, text, html });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(
        `[CRM Follow-up Digest] sendMail to user ${p.userId} (${p.email}) threw:`,
        e instanceof Error ? e.message : String(e),
      );
      ok = false;
    }
    if (!ok) {
      // Persist the failure so admins can see in the readout that the
      // digest was attempted but bounced. A subsequent successful
      // attempt the same day will UPSERT this row to 'sent' (see
      // `recordSend`), so the readout always reflects the latest
      // outcome.
      await recordSend({
        digestDate,
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
        status: "send_failed",
      });
      results.push({
        status: "send_failed",
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
      });
      continue;
    }

    await recordSend({
      digestDate,
      userId: p.userId,
      orgId: p.orgId,
      overdueCount: p.overdue.length,
      upcomingCount: p.upcoming.length,
      status: "sent",
    });
    results.push({
      status: "sent",
      userId: p.userId,
      orgId: p.orgId,
      overdueCount: p.overdue.length,
      upcomingCount: p.upcoming.length,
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
export function __resetLogTableReadyForTests(): void {
  logTableReady = null;
  prefsTableReady = null;
}

// ---------------------------------------------------------------------------
// Admin-facing log readout (Task #630)
// ---------------------------------------------------------------------------
//
// Each `crm_followup_digest_log` row is `(digest_date, org_id, user_id,
// status, ...)` — i.e. one row per recipient per day per org. Admins
// debugging "did the digest go out today?" want a per-day rollup, not a
// dump of every recipient row, so the readout aggregates by `digest_date`
// (scoped to the caller's org) and breaks the row count down by status.

export interface FollowupDigestLogDay {
  /** ISO `YYYY-MM-DD` (UTC) the digest was scheduled for. */
  digestDate: string;
  /** Total number of (user, day) rows recorded for that date. */
  totalRecipients: number;
  /** Number of rows whose `status = 'sent'` (digests actually delivered). */
  sentCount: number;
  /** Number of rows whose `status = 'send_failed'`. */
  failedCount: number;
  /**
   * Number of rows whose `status` starts with `skipped_*` (no email,
   * already sent, email-disabled, no overdue, etc.). Aggregated so the
   * UI can show a single "skipped" column without listing every reason.
   */
  skippedCount: number;
  /**
   * Detailed per-status breakdown (e.g. `sent: 10`, `send_failed: 1`,
   * `skipped_no_email: 2`). Useful for a tooltip / drill-down.
   */
  statusBreakdown: Record<string, number>;
  /** Sum of `overdue_count` across all rows for that date. */
  overdueTotal: number;
  /** Sum of `upcoming_count` across all rows for that date. */
  upcomingTotal: number;
  /** Most recent `sent_at` across all rows for that date (ISO string). */
  lastSentAt: string;
}

/**
 * Admin readout of the daily follow-up digest log.
 *
 * Returns one entry per `digest_date` (most recent first), aggregating
 * the per-recipient rows in `crm_followup_digest_log` so admins can see
 * at a glance whether digests went out, how many recipients each run
 * targeted, and what the most common skip / failure reasons were.
 *
 * Tenant-scoped: only rows whose `org_id` matches the caller's org are
 * included. Callers should already have been gated to org/super admin
 * by the route layer.
 */
export async function listFollowupDigestLog(
  orgId: number,
  days = 14,
): Promise<FollowupDigestLogDay[]> {
  await ensureLogTable();
  const safeDays = Math.min(Math.max(1, Math.floor(days)), 90);
  // Compute the inclusive lower-bound date in JS so the SQL stays simple
  // and we don't depend on the DB's CURRENT_DATE timezone (the digest
  // itself keys off the JS-computed UTC date string in `runFollowupDigest`,
  // so we match that here).
  const cutoff = new Date(Date.now() - (safeDays - 1) * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const r = await db.execute(sql`
    SELECT digest_date, status,
           COUNT(*)::int                AS row_count,
           SUM(overdue_count)::int      AS overdue_total,
           SUM(upcoming_count)::int     AS upcoming_total,
           MAX(sent_at)                 AS last_sent_at
      FROM crm_followup_digest_log
     WHERE org_id = ${orgId}
       AND digest_date >= ${cutoff}::date
     GROUP BY digest_date, status
     ORDER BY digest_date DESC, status ASC
  `);

  type SqlRow = {
    digest_date: string | Date;
    status: string;
    row_count: number;
    overdue_total: number | null;
    upcoming_total: number | null;
    last_sent_at: string | Date;
  };

  const byDate = new Map<string, FollowupDigestLogDay>();
  for (const raw of r.rows as SqlRow[]) {
    const dateStr =
      raw.digest_date instanceof Date
        ? raw.digest_date.toISOString().slice(0, 10)
        : String(raw.digest_date).slice(0, 10);
    const status = String(raw.status);
    const rowCount = Number(raw.row_count) || 0;
    const overdueTotal = Number(raw.overdue_total) || 0;
    const upcomingTotal = Number(raw.upcoming_total) || 0;
    const sentAtIso =
      raw.last_sent_at instanceof Date
        ? raw.last_sent_at.toISOString()
        : new Date(String(raw.last_sent_at)).toISOString();

    let bucket = byDate.get(dateStr);
    if (!bucket) {
      bucket = {
        digestDate: dateStr,
        totalRecipients: 0,
        sentCount: 0,
        failedCount: 0,
        skippedCount: 0,
        statusBreakdown: {},
        overdueTotal: 0,
        upcomingTotal: 0,
        lastSentAt: sentAtIso,
      };
      byDate.set(dateStr, bucket);
    }
    bucket.totalRecipients += rowCount;
    bucket.overdueTotal += overdueTotal;
    bucket.upcomingTotal += upcomingTotal;
    bucket.statusBreakdown[status] =
      (bucket.statusBreakdown[status] ?? 0) + rowCount;
    if (status === "sent") {
      bucket.sentCount += rowCount;
    } else if (status === "send_failed") {
      bucket.failedCount += rowCount;
    } else {
      // Everything else (`skipped_*`) rolls into the skipped bucket so
      // the UI can show one column with a tooltip drill-down.
      bucket.skippedCount += rowCount;
    }
    if (sentAtIso > bucket.lastSentAt) bucket.lastSentAt = sentAtIso;
  }

  return [...byDate.values()].sort((a, b) =>
    a.digestDate < b.digestDate ? 1 : a.digestDate > b.digestDate ? -1 : 0,
  );
}

// ---------------------------------------------------------------------------
// Per-user drill-down (Task #643)
// ---------------------------------------------------------------------------
//
// The daily rollup in `listFollowupDigestLog` collapses every recipient row
// into a single per-day bucket. That's the right shape for the admin
// overview, but it hides *which* user fell into the `skipped_*` /
// `send_failed` buckets — exactly the information an admin needs when a
// user says "I didn't get my digest today". This function returns the
// underlying per-(user, day) rows joined to `auth_users` so the UI can
// show name + email + the recorded status pill without forcing admins to
// query the database directly.
//
// Tenant-scoped on `org_id`; the route layer already gates on
// org_admin / super_admin.

export interface FollowupDigestLogUserRow {
  /** ISO `YYYY-MM-DD` (UTC) the digest was scheduled for. */
  digestDate: string;
  userId: number;
  fullName: string | null;
  email: string | null;
  status: string;
  overdueCount: number;
  upcomingCount: number;
  /** ISO timestamp of the recorded attempt (`sent_at` in the log row). */
  sentAt: string;
}

/**
 * Per-recipient drill-down for the follow-up digest log.
 *
 * Returns one row per `(user_id, digest_date)` joined to `auth_users`
 * for display name + email. When `digestDate` is supplied, results are
 * limited to that single UTC day (the common case — admins click into
 * one row of the daily rollup). When omitted, the last `days` of rows
 * are returned, ordered most-recent-first then by user name. This keeps
 * the endpoint useful for both "show me everyone skipped yesterday" and
 * "show me everyone skipped in the last week" views without needing two
 * separate endpoints.
 *
 * Tenant-scoped to `orgId`. Callers should already be gated to
 * org_admin / super_admin by the route layer.
 */
export async function listFollowupDigestLogByUser(
  orgId: number,
  opts: { digestDate?: string; days?: number } = {},
): Promise<FollowupDigestLogUserRow[]> {
  await ensureLogTable();

  let lowerBound: string | null = null;
  if (opts.digestDate) {
    // Validate the supplied date string strictly so a malformed query
    // param can't be smuggled into the SQL via the date cast.
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(opts.digestDate);
    if (!ok) {
      throw new Error("digestDate must be ISO YYYY-MM-DD");
    }
  } else {
    const safeDays = Math.min(Math.max(1, Math.floor(opts.days ?? 14)), 90);
    lowerBound = new Date(Date.now() - (safeDays - 1) * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
  }

  // Two flavours of the same query — single-day filter vs window. We
  // build them separately rather than threading a conditional through
  // the tagged template so the resulting SQL is easy to read.
  const r = opts.digestDate
    ? await db.execute(sql`
        SELECT l.digest_date, l.user_id, l.status,
               l.overdue_count, l.upcoming_count, l.sent_at,
               u.full_name, u.email
          FROM crm_followup_digest_log l
          LEFT JOIN auth_users u ON u.id = l.user_id
         WHERE l.org_id = ${orgId}
           AND l.digest_date = ${opts.digestDate}::date
         ORDER BY l.digest_date DESC,
                  COALESCE(u.full_name, '') ASC,
                  l.user_id ASC
      `)
    : await db.execute(sql`
        SELECT l.digest_date, l.user_id, l.status,
               l.overdue_count, l.upcoming_count, l.sent_at,
               u.full_name, u.email
          FROM crm_followup_digest_log l
          LEFT JOIN auth_users u ON u.id = l.user_id
         WHERE l.org_id = ${orgId}
           AND l.digest_date >= ${lowerBound}::date
         ORDER BY l.digest_date DESC,
                  COALESCE(u.full_name, '') ASC,
                  l.user_id ASC
      `);

  type SqlRow = {
    digest_date: string | Date;
    user_id: number;
    status: string;
    overdue_count: number | null;
    upcoming_count: number | null;
    sent_at: string | Date;
    full_name: string | null;
    email: string | null;
  };

  return (r.rows as SqlRow[]).map(raw => ({
    digestDate:
      raw.digest_date instanceof Date
        ? raw.digest_date.toISOString().slice(0, 10)
        : String(raw.digest_date).slice(0, 10),
    userId: Number(raw.user_id),
    fullName: raw.full_name,
    email: raw.email,
    status: String(raw.status),
    overdueCount: Number(raw.overdue_count) || 0,
    upcomingCount: Number(raw.upcoming_count) || 0,
    sentAt:
      raw.sent_at instanceof Date
        ? raw.sent_at.toISOString()
        : new Date(String(raw.sent_at)).toISOString(),
  }));
}

// ---------------------------------------------------------------------------
// Per-user opt-out roster (Task #712)
// ---------------------------------------------------------------------------
//
// `crm_followup_digest_log` only records *attempted* recipients. A user who
// has flipped `user_notification_prefs.followup_digest_email = FALSE` is
// intentionally skipped upstream of the send loop and therefore never lands
// in the log. That makes the admin readout silent about "yes, we saw them,
// but they opted out" — admins can't distinguish that from "we never tried
// at all" (e.g. they had no overdue work, or the scheduler hadn't run yet).
//
// This helper lists every user in `orgId` currently opted out, joined to
// `auth_users` for name + email, with the prefs row's `updated_at` so admins
// can see *when* the user flipped the toggle. Returned ordered by
// most-recently-changed first then by full name for a stable display.
//
// Tenant-scoped on `org_id`. Callers should already be gated to
// org_admin / super_admin by the route layer.

export interface FollowupDigestOptOutUser {
  userId: number;
  fullName: string | null;
  email: string | null;
  /** ISO timestamp of the last `user_notification_prefs` row write. */
  updatedAt: string;
}

export async function listFollowupDigestOptOutsForOrg(
  orgId: number,
): Promise<FollowupDigestOptOutUser[]> {
  // Ensure the prefs table exists so a brand-new deployment that has never
  // had a user open Settings still returns an empty list (vs. throwing on
  // a missing relation).
  await ensureNotificationPrefsTable();

  const r = await db.execute(sql`
    SELECT p.user_id, p.updated_at, u.full_name, u.email
      FROM user_notification_prefs p
      JOIN auth_users u ON u.id = p.user_id
     WHERE p.followup_digest_email = FALSE
       AND u.org_id = ${orgId}
     ORDER BY p.updated_at DESC,
              COALESCE(u.full_name, '') ASC,
              p.user_id ASC
  `);

  type SqlRow = {
    user_id: number;
    updated_at: string | Date;
    full_name: string | null;
    email: string | null;
  };

  return (r.rows as SqlRow[]).map(raw => ({
    userId: Number(raw.user_id),
    fullName: raw.full_name,
    email: raw.email,
    updatedAt:
      raw.updated_at instanceof Date
        ? raw.updated_at.toISOString()
        : new Date(String(raw.updated_at)).toISOString(),
  }));
}
