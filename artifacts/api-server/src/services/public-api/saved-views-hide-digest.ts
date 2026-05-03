import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { isEmailConfigured, sendMail } from "../email";
import { logger } from "../../lib/logger";
import { bootstrapSavedViews, renderHideNotificationBody } from "./saved-views";

export const DEFAULT_HIDE_DIGEST_INTERVAL_MS = 5 * 60 * 1000;

export interface HideDigestRow {
  authorEmail: string;
  authorUserId: number;
  viewName: string;
  hiders: Array<{ name: string | null; reason: string | null }>;
  eventIds: number[];
}

export interface HideDigestRunResult {
  groups: number;
  sent: number;
  skipped: number;
  rows: HideDigestRow[];
}

export function renderHideDigestSubject(viewName: string): string {
  return `Your shared chip "${viewName}" was hidden by other admins`;
}

export function renderHideDigestBody(row: HideDigestRow): string {
  const intro =
    row.hiders.length === 1
      ? `An admin hid your shared chip "${row.viewName}":`
      : `${row.hiders.length} admins hid your shared chip "${row.viewName}":`;
  return `${intro}\n\n${renderHideNotificationBody(row.hiders)}\n`;
}

interface RawRow {
  id: number;
  view_name: string;
  actor_name: string | null;
  hide_reason: string | null;
  target_user_id: number | null;
  email: string | null;
}

export async function runSharedViewHideDigest(opts: {
  orgId?: number;
  now?: Date;
} = {}): Promise<HideDigestRunResult> {
  await bootstrapSavedViews();
  if (!isEmailConfigured()) {
    return { groups: 0, sent: 0, skipped: 0, rows: [] };
  }
  const now = opts.now ?? new Date();
  const orgFilter =
    typeof opts.orgId === "number" && Number.isFinite(opts.orgId)
      ? sql`AND e.org_id = ${opts.orgId}`
      : sql``;

  // Atomically claim pending rows so multi-replica schedulers don't
  // race and double-send. Rows without a recipient email are stamped
  // here too so the scheduler stops re-scanning unsendable events.
  const claimed = await db.execute(sql`
    WITH candidates AS (
      SELECT e.id
        FROM webhook_shared_view_events e
       WHERE e.action = 'hidden_by'
         AND e.notified_at IS NULL
         AND e.target_user_id IS NOT NULL
         ${orgFilter}
       ORDER BY e.id
       FOR UPDATE SKIP LOCKED
    )
    UPDATE webhook_shared_view_events e
       SET notified_at = ${now.toISOString()}::timestamptz
      FROM candidates c
      LEFT JOIN auth_users u ON u.id = (
        SELECT target_user_id FROM webhook_shared_view_events WHERE id = c.id
      )
     WHERE e.id = c.id
    RETURNING e.id, e.view_name, e.actor_name, e.hide_reason, e.target_user_id,
              (SELECT email FROM auth_users WHERE id = e.target_user_id) AS email
  `);
  const rows = (claimed as unknown as { rows: RawRow[] }).rows;

  const groups = new Map<string, HideDigestRow>();
  for (const r of rows) {
    if (!r.email || r.email.length === 0) continue;
    const key = `${r.target_user_id}:${r.view_name}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        authorEmail: r.email,
        authorUserId: Number(r.target_user_id),
        viewName: r.view_name,
        hiders: [],
        eventIds: [],
      };
      groups.set(key, g);
    }
    g.hiders.push({ name: r.actor_name, reason: r.hide_reason });
    g.eventIds.push(Number(r.id));
  }

  const out: HideDigestRow[] = [];
  let sent = 0;
  let skipped = 0;
  for (const g of groups.values()) {
    const ok = await sendMail({
      to: g.authorEmail,
      subject: renderHideDigestSubject(g.viewName),
      text: renderHideDigestBody(g),
    });
    if (ok) {
      sent += 1;
    } else {
      // Rows are already stamped by the atomic claim above; revert
      // them so the next run retries instead of dropping the email.
      skipped += 1;
      const idList = sql.join(g.eventIds.map((id) => sql`${id}`), sql`, `);
      await db.execute(sql`
        UPDATE webhook_shared_view_events
           SET notified_at = NULL
         WHERE id IN (${idList})
      `);
    }
    out.push(g);
  }
  return { groups: groups.size, sent, skipped, rows: out };
}

let digestTimer: NodeJS.Timeout | null = null;

export function startSharedViewHideDigestScheduler(opts: {
  intervalMs?: number;
} = {}): void {
  if (digestTimer) return;
  const env = Number(process.env["SHARED_VIEW_HIDE_DIGEST_INTERVAL_MS"]);
  const iv =
    opts.intervalMs ??
    (Number.isFinite(env) && env > 0 ? env : DEFAULT_HIDE_DIGEST_INTERVAL_MS);
  digestTimer = setInterval(() => {
    runSharedViewHideDigest().catch((err) => {
      logger.error({ err }, "[PublicAPI] shared-view hide digest run failed");
    });
  }, iv);
  if (digestTimer.unref) digestTimer.unref();
  logger.info(`[PublicAPI] shared-view hide digest armed (every ${iv}ms)`);
}

export function stopSharedViewHideDigestScheduler(): void {
  if (digestTimer) {
    clearInterval(digestTimer);
    digestTimer = null;
  }
}
