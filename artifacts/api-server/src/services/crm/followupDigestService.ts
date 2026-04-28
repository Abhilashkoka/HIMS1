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
 *     `settings.enable_email_notifications` flag (the only existing
 *     notification preference surface in this codebase). If it is
 *     disabled (or the row is missing), we skip sending. Users
 *     without an `email` value on `auth_users` are also skipped.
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
): Promise<UserDigestPayload[]> {
  const lookaheadCutoff = new Date(
    now.getTime() + lookaheadDays * 24 * 60 * 60 * 1000,
  );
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
        AND (t.assigned_to, t.org_id) IN (
          SELECT DISTINCT assigned_to, org_id
            FROM crm_tasks
           WHERE status = 'overdue'
             AND assigned_to IS NOT NULL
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
    [lookaheadCutoff.toISOString()],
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
  await db.execute(sql`
    INSERT INTO crm_followup_digest_log
      (digest_date, org_id, user_id, overdue_count, upcoming_count, status)
    VALUES (${opts.digestDate}::date, ${opts.orgId}, ${opts.userId},
            ${opts.overdueCount}, ${opts.upcomingCount}, ${opts.status})
    ON CONFLICT (digest_date, org_id, user_id) DO NOTHING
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
}): Promise<FollowupDigestRunSummary> {
  const now = opts?.now ?? new Date();
  const digestDate = now.toISOString().slice(0, 10);

  // Cheap guard: if email is not configured at all, bail out before
  // touching the DB.
  if (!isEmailConfigured()) {
    return { attempted: 0, sent: 0, skipped: 0, failed: 0, results: [] };
  }

  await ensureLogTable();
  const emailEnabled = await isEmailNotificationsEnabled();

  const payloads = await loadDigestPayloads(now);
  const results: FollowupDigestResult[] = [];

  for (const p of payloads) {
    if (p.overdue.length === 0) {
      // The SQL filters by membership in (status='overdue'), so this
      // branch only fires if a row was deleted between the membership
      // sub-select and the main pull. Skip silently.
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
      results.push({
        status: "skipped_email_disabled_org",
        userId: p.userId,
        orgId: p.orgId,
        overdueCount: p.overdue.length,
        upcomingCount: p.upcoming.length,
      });
      continue;
    }

    if (!p.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) {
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
}
