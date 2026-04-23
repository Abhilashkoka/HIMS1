import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "./email";
import { getDigestExtraRecipients } from "./admin-alert-digest";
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
 * Schedule (env-tunable, all optional):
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

export interface FinanceOverrideDigestSettings extends DigestSettingsLike {
  enabled: boolean;
  frequency: "weekly";
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
  lastPeriodId: null;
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

export function loadDigestSettings(): FinanceOverrideDigestSettings {
  const tz = process.env["FINANCE_OVERRIDE_DIGEST_TZ"] || "UTC";
  return {
    enabled: process.env["FINANCE_OVERRIDE_DIGEST_ENABLED"] !== "false",
    frequency: "weekly",
    hourOfDay: intEnv("FINANCE_OVERRIDE_DIGEST_HOUR_UTC", 9, 0, 23),
    minuteOfHour: intEnv("FINANCE_OVERRIDE_DIGEST_MINUTE", 0, 0, 59),
    dayOfWeek: intEnv("FINANCE_OVERRIDE_DIGEST_DAY", 1, 0, 6),
    timezone: isValidTimezone(tz) ? tz : "UTC",
    lastPeriodId: null,
  };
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
          sent_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (branch_id, period_id)
        )
      `);
    })().catch(err => {
      logTableReady = null;
      throw err;
    });
  }
  return logTableReady;
}

interface BranchRow {
  id: number;
  name: string;
  code: string | null;
  org_id: number | null;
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

interface BranchOverrideStats {
  totalOverrides: number;
  totalAmount: number;
  byUser: OverrideUserRow[];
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
  const totalOverrides = byUser.reduce((a, u) => a + u.override_count, 0);
  const totalAmount = byUser.reduce((a, u) => a + u.total_amount, 0);
  return { totalOverrides, totalAmount, byUser, windowFrom, windowTo };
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
    <p style="color:#9CA3AF;font-size:11px;margin-top:24px">You are receiving this because you are a finance lead or organisation admin for ${escapeHtml(branch.name)}.</p>
  </div>`;

  return { subject, text: textLines.join("\n"), html };
}

export type BranchDigestStatus =
  | "sent"
  | "skipped_no_overrides"
  | "skipped_no_recipients"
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
}

interface RunBranchOpts {
  periodId: string | null;
  windowFrom: Date;
  windowTo: Date;
  force?: boolean;
}

async function runForBranch(
  branch: BranchRow,
  opts: RunBranchOpts,
): Promise<BranchDigestResult> {
  await ensureLogTable();
  const { periodId, windowFrom, windowTo, force } = opts;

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

  if (stats.totalOverrides === 0) {
    if (periodId) {
      await db.execute(sql`
        INSERT INTO finance_override_digest_log
          (branch_id, period_id, override_count, total_amount, recipient_count, status)
        VALUES (${branch.id}, ${periodId}, 0, 0, 0, 'skipped_no_overrides')
        ON CONFLICT (branch_id, period_id) DO NOTHING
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
  const extraEmails = await getDigestExtraRecipients();
  const recipients = [...new Set([...roleEmails, ...extraEmails])].sort();
  if (recipients.length === 0) {
    if (periodId) {
      await db.execute(sql`
        INSERT INTO finance_override_digest_log
          (branch_id, period_id, override_count, total_amount, recipient_count, status)
        VALUES (${branch.id}, ${periodId}, ${stats.totalOverrides}, ${stats.totalAmount}, 0, 'skipped_no_recipients')
        ON CONFLICT (branch_id, period_id) DO NOTHING
      `);
    }
    return {
      branchId: branch.id,
      branchName: branch.name,
      status: "skipped_no_recipients",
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

  const { subject, text, html } = renderBranchDigest(branch, stats);
  const ok = await sendMail({ to: recipients, subject, text, html });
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
        (branch_id, period_id, override_count, total_amount, recipient_count, status)
      VALUES (${branch.id}, ${periodId}, ${stats.totalOverrides}, ${stats.totalAmount}, ${recipients.length}, 'sent')
      ON CONFLICT (branch_id, period_id) DO NOTHING
    `);
  }
  return {
    branchId: branch.id,
    branchName: branch.name,
    status: "sent",
    overrideCount: stats.totalOverrides,
    totalAmount: stats.totalAmount,
    recipientCount: recipients.length,
  };
}

/**
 * Run the digest for every active branch. The lookback window is the previous
 * 7 days ending at `now`. Pass `force: true` to bypass per-branch idempotency
 * (used by manual "send now" triggers).
 */
export async function runFinanceOverrideDigest(opts?: {
  now?: Date;
  force?: boolean;
}): Promise<BranchDigestResult[]> {
  const now = opts?.now ?? new Date();
  const settings = loadDigestSettings();
  const { periodId } = computeDigestDueState(settings, now);
  const windowTo = now;
  const windowFrom = new Date(windowTo.getTime() - 7 * 24 * 60 * 60 * 1000);
  const branches = await listActiveBranches();
  const results: BranchDigestResult[] = [];
  for (const b of branches) {
    try {
      const r = await runForBranch(b, {
        periodId: opts?.force ? null : periodId,
        windowFrom,
        windowTo,
        force: !!opts?.force,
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
  const settings = loadDigestSettings();
  if (!settings.enabled) return null;
  const { due, periodId } = computeDigestDueState(settings, now);
  if (!due || !periodId) return null;

  const branches = await listActiveBranches();
  if (branches.length === 0) return [];

  // Only fire when at least one branch has not yet been processed for this
  // period. This avoids one DB hit per branch on every tick of every minute.
  await ensureLogTable();
  const branchIds = branches.map(b => b.id);
  const sent = await db.execute(sql`
    SELECT branch_id FROM finance_override_digest_log
     WHERE period_id = ${periodId}
       AND branch_id = ANY(${branchIds}::int[])
  `);
  const sentSet = new Set(sent.rows.map(r => Number((r as any).branch_id)));
  const pending = branches.filter(b => !sentSet.has(b.id));
  if (pending.length === 0) return [];

  const windowTo = now;
  const windowFrom = new Date(windowTo.getTime() - 7 * 24 * 60 * 60 * 1000);
  const results: BranchDigestResult[] = [];
  for (const b of pending) {
    try {
      results.push(
        await runForBranch(b, { periodId, windowFrom, windowTo }),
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
