/**
 * Per-user filter set for the "Recent shared-view changes" audit
 * panel (Task #417).
 *
 * Task #358 first persisted the panel's editor / view-name / action
 * filters to localStorage so the admin's selection survived a
 * refresh. That covers "I'm reviewing this on my laptop", but the
 * preference ("I always want to see only deletes") is per-admin, not
 * per-device — opening the page on a tablet or a colleague's machine
 * still started from a blank filter set. This module is the per-user
 * server store for that filter bundle, mirroring the per-user keying
 * the Default-view chip got in Task #306 (see ./default-view.ts).
 *
 * Single bundle per (org_id, user_id) — there's only ever one
 * "current filter state" per admin, so no list/ordering, no history,
 * and no optimistic-concurrency token. The audit panel is a
 * read-mostly affordance and a last-write-wins overwrite is fine
 * (the worst case is "I tweaked the same dropdown in two tabs" and
 * the second pick wins, which is the same outcome an admin gets
 * today from a single tab).
 *
 * The localStorage path on the client is kept as a same-device
 * fallback so the panel still hydrates instantly on first paint and
 * stays usable when the API is unreachable; the server payload, once
 * it arrives, replaces the local snapshot and every subsequent
 * change is pushed back here.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import emitter from "../../realtime/realtimeEmitter";

/**
 * Realtime channel for cross-device sync of an admin's audit-history
 * filter bundle (Task #486). Task #417 made the bundle per-user and
 * server-stored so an admin sees the same filter set on their tablet
 * as on their laptop, but the cross-device handoff only ran at page
 * load — once the page was open, a filter change made in another tab
 * or on another device of the same admin wouldn't appear until they
 * refreshed.
 *
 * The PUT and DELETE service calls below now emit on this channel so
 * the SSE endpoint in routes/public-api.ts can push the change to
 * every other open tab for the same (orgId, userId) within seconds.
 *
 * Payload carries `orgId` + `userId` so the SSE handler can scope
 * narrowly: this admin's other tabs only — never another admin in the
 * same org (their filter bundle is unrelated) and never another
 * tenant. `clientId`, an opaque string the writing client can supply
 * with its PUT/DELETE, also rides along so the writer's own
 * EventSource can ignore the echo of its own change (otherwise the
 * push would race the writer's own state and could stomp local edits
 * already on screen).
 */
export const AUDIT_HISTORY_FILTERS_CHANNEL = "audit_history_filters";

export type AuditHistoryFiltersChangeAction = "updated" | "deleted";

function emitAuditHistoryFiltersChange(opts: {
  orgId: number;
  userId: number;
  action: AuditHistoryFiltersChangeAction;
  filters: AuditHistoryFilters;
  clientId: string | null;
  deviceLabel: string | null;
}): void {
  // Best-effort: the realtime push must never block the verb that
  // already succeeded against the DB. emitter.emitChange is
  // synchronous and the underlying EventEmitter.emit is documented to
  // not throw, but we wrap defensively anyway so a misbehaving
  // listener can't poison the request path.
  try {
    emitter.emitChange(AUDIT_HISTORY_FILTERS_CHANNEL, {
      orgId: opts.orgId,
      userId: opts.userId,
      action: opts.action,
      filters: opts.filters,
      clientId: opts.clientId,
      // Task #532: receiving tabs use this to toast "Filters synced
      // from your <device>" — same parseDeviceLabel pattern the
      // Default-view chip uses. Null when the writer's UA was missing
      // or unparseable (the toast then falls back to "another device").
      deviceLabel: opts.deviceLabel,
    });
  } catch {
    /* swallow — caller already returned the authoritative payload */
  }
}

let bootstrapped = false;

export async function bootstrapAuditHistoryFilters(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_audit_history_filters (
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      actor_user_id  INTEGER,
      view_name      TEXT NOT NULL DEFAULT '',
      action         TEXT NOT NULL DEFAULT 'all',
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    );
  `);
  // Date-bound columns are TEXT YYYY-MM-DD (matching <input type="date">);
  // empty string means "no bound on that side". IF NOT EXISTS keeps existing
  // rows intact when the columns are added on top of an older schema.
  await db.execute(sql`
    ALTER TABLE webhook_audit_history_filters
      ADD COLUMN IF NOT EXISTS from_date TEXT NOT NULL DEFAULT ''
  `);
  await db.execute(sql`
    ALTER TABLE webhook_audit_history_filters
      ADD COLUMN IF NOT EXISTS to_date TEXT NOT NULL DEFAULT ''
  `);
  // Task #532: forward-additive column for the device that last wrote
  // this admin's filter bundle. Mirrors the equivalent column on
  // webhook_default_views (Task #310). Old rows get NULL until the
  // next PUT — receiving tabs render a generic "another device" toast
  // for those instead of a specific browser/OS label.
  await db.execute(sql`
    ALTER TABLE webhook_audit_history_filters
      ADD COLUMN IF NOT EXISTS device_label TEXT
  `);
  bootstrapped = true;
  console.log("[PublicAPI] webhook_audit_history_filters table ready");
}

export type AuditHistoryAction = "all" | "updated" | "deleted";

export interface AuditHistoryFilters {
  actorUserId: number | null;
  viewName: string;
  action: AuditHistoryAction;
  // YYYY-MM-DD or "" (= no bound).
  fromDate: string;
  toDate: string;
}

const DATE_INPUT_RE = /^\d{4}-\d{2}-\d{2}$/;
function normalizeDateInput(v: unknown): string {
  if (typeof v !== "string") return "";
  return DATE_INPUT_RE.test(v) ? v : "";
}

/**
 * Mirror of the client's HistoryFilters shape (see
 * WebhookSubscriptions.tsx). `actorUserId` may be null (= "all
 * editors"); `viewName` is a substring filter capped at the same 200
 * chars the client also clamps to so a runaway paste can't bloat the
 * row; `action` is the same three-value enum the panel exposes.
 */
const VALID_ACTIONS = new Set<AuditHistoryAction>([
  "all", "updated", "deleted",
]);

export function normalizeAuditHistoryFilters(
  input: unknown,
): AuditHistoryFilters | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  let actorUserId: number | null = null;
  if (v.actorUserId !== null && v.actorUserId !== undefined) {
    const n = Number(v.actorUserId);
    if (Number.isFinite(n) && n > 0) actorUserId = Math.floor(n);
  }
  const viewName = typeof v.viewName === "string"
    ? v.viewName.slice(0, 200)
    : "";
  const action: AuditHistoryAction =
    typeof v.action === "string" && VALID_ACTIONS.has(v.action as AuditHistoryAction)
      ? (v.action as AuditHistoryAction)
      : "all";
  let fromDate = normalizeDateInput(v.fromDate);
  let toDate = normalizeDateInput(v.toDate);
  // Task #666: a backwards bundle (fromDate > toDate, both non-empty)
  // would persist as-is and the audit panel's next query would
  // silently return zero rows — the admin sees an empty log and
  // assumes the system is broken. Swap the bounds here so the saved
  // bundle is always a valid forward range. The client also surfaces
  // an inline warning while the admin is mid-edit; this branch is the
  // server-side safety net for direct API callers and for the SSE
  // echo to peer tabs (which would otherwise propagate the broken
  // range cross-device).
  if (fromDate !== "" && toDate !== "" && fromDate > toDate) {
    const tmp = fromDate;
    fromDate = toDate;
    toDate = tmp;
  }
  return { actorUserId, viewName, action, fromDate, toDate };
}

/**
 * "All blank" baseline — the value an admin who has never touched
 * the filter set should see, and the value the route returns when no
 * row exists. Returned as a plain object (not null) so the client
 * has a single shape to read; the absence of a server-side
 * preference is encoded by every field being at its default.
 */
export const BLANK_FILTERS: AuditHistoryFilters = {
  actorUserId: null,
  viewName: "",
  action: "all",
  fromDate: "",
  toDate: "",
};

export async function getAuditHistoryFilters(
  orgId: number, userId: number,
): Promise<AuditHistoryFilters> {
  await bootstrapAuditHistoryFilters();
  const r = await db.execute(sql`
    SELECT actor_user_id, view_name, action, from_date, to_date
    FROM webhook_audit_history_filters
    WHERE org_id = ${orgId} AND user_id = ${userId}
    LIMIT 1
  `);
  const row = (r as unknown as { rows: Array<{
    actor_user_id: number | null;
    view_name: string;
    action: string;
    from_date: string | null;
    to_date: string | null;
  }> }).rows[0];
  if (!row) return { ...BLANK_FILTERS };
  return {
    actorUserId: row.actor_user_id ?? null,
    viewName: row.view_name ?? "",
    action: VALID_ACTIONS.has(row.action as AuditHistoryAction)
      ? (row.action as AuditHistoryAction)
      : "all",
    // Re-validate on read so rows from older clients (or pre-column
    // defaults) come back as "" rather than a malformed string.
    fromDate: normalizeDateInput(row.from_date ?? ""),
    toDate: normalizeDateInput(row.to_date ?? ""),
  };
}

export async function setAuditHistoryFilters(
  orgId: number, userId: number, filters: AuditHistoryFilters,
  opts?: { clientId?: string | null; deviceLabel?: string | null },
): Promise<AuditHistoryFilters> {
  await bootstrapAuditHistoryFilters();
  const deviceLabel = opts?.deviceLabel ?? null;
  await db.execute(sql`
    INSERT INTO webhook_audit_history_filters
      (org_id, user_id, actor_user_id, view_name, action,
       from_date, to_date, device_label)
    VALUES
      (${orgId}, ${userId}, ${filters.actorUserId},
       ${filters.viewName}, ${filters.action},
       ${filters.fromDate}, ${filters.toDate},
       ${deviceLabel})
    ON CONFLICT (org_id, user_id) DO UPDATE SET
      actor_user_id = EXCLUDED.actor_user_id,
      view_name     = EXCLUDED.view_name,
      action        = EXCLUDED.action,
      from_date     = EXCLUDED.from_date,
      to_date       = EXCLUDED.to_date,
      device_label  = EXCLUDED.device_label,
      updated_at    = NOW()
  `);
  // Task #486: push the post-write state to every other open tab for
  // this admin so a filter change made on their tablet appears in the
  // open laptop tab within seconds. Echo carries the writer's
  // `clientId` so the writer's own EventSource can drop it.
  //
  // Task #532: also carries `deviceLabel` so the receiving tab can
  // toast "Filters synced from your <device>" — matches the
  // parseDeviceLabel pattern used by the Default-view chip.
  emitAuditHistoryFiltersChange({
    orgId, userId, action: "updated", filters,
    clientId: opts?.clientId ?? null,
    deviceLabel,
  });
  return filters;
}

export async function clearAuditHistoryFilters(
  orgId: number, userId: number,
  opts?: { clientId?: string | null; deviceLabel?: string | null },
): Promise<boolean> {
  await bootstrapAuditHistoryFilters();
  const r = await db.execute(sql`
    DELETE FROM webhook_audit_history_filters
    WHERE org_id = ${orgId} AND user_id = ${userId}
    RETURNING user_id
  `);
  // Task #486: announce the wipe to peer tabs so they reset to the
  // blank baseline without needing a refresh. We emit even when the
  // DELETE affected zero rows (already absent) — a peer tab that has
  // a stale local snapshot still benefits from snapping back to
  // BLANK_FILTERS, and the payload is tiny.
  //
  // Task #532: forward the writer's device label too so the receiving
  // tab's toast can name the originating device ("Filters cleared
  // from your <device>"). Cleared bundles don't persist the label
  // anywhere (the row is gone), so the value rides solely on the
  // realtime echo.
  emitAuditHistoryFiltersChange({
    orgId, userId, action: "deleted", filters: { ...BLANK_FILTERS },
    clientId: opts?.clientId ?? null,
    deviceLabel: opts?.deviceLabel ?? null,
  });
  return ((r as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
}
