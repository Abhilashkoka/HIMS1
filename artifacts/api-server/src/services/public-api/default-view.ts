/**
 * Per-user "Default view" baseline for the Active subscriptions toolbar
 * (Task #306). Mirrors the per-user keying that the named saved views
 * got in Task #297 so an admin who sets a default on their laptop also
 * sees it on their tablet.
 *
 * Stored as a single row per (org_id, user_id) — a default is a single
 * baseline, not a list, so no ordering or composite key on `name` here.
 * pageSize is included because admins frequently treat "show me 50 rows
 * at a time" as part of their default layout (matches the client's
 * DefaultView interface in WebhookSubscriptions.tsx).
 *
 * Task #310 added `device_label` and surfaces `updated_at` to the API:
 * admins occasionally find their toolbar in an unexpected baseline
 * because they (or, in the future, an assistant) updated the default
 * from another device. Returning a friendly device label and the
 * server's updated_at lets the chip's tooltip explain "Set 3 hours ago
 * from Chrome on Mac" so the admin can immediately reconcile what
 * happened.
 *
 * Task #328 added a sibling `webhook_default_view_history` table: every
 * time setDefaultView overwrites or clearDefaultView deletes the
 * current row, the previous baseline is archived so admins can see
 * (and restore) the last few defaults they had. The original PUT
 * silently overwrote the row, leaving no breadcrumb for "wait, what
 * was my default before I touched it?". Pruning keeps at most 10 rows
 * per (org_id, user_id), or anything newer than 30 days, whichever is
 * larger — short enough to stay tiny, long enough to cover the "I made
 * a mistake last week and want my old default back" case.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "crypto";
// Task #635: wire the undo-staging sweeper into the same on-call alert
// pipeline used by the shared-view-events and delivery-body purgers.
// `notifyPurgerTickOutcome` raises/clears the in-app `tick_failed`
// admin alert on every state transition; `evaluatePurgerFailureAlert`
// runs the threshold-gated pager that honours the snooze/mute control
// in the admin Webhooks UI.
import {
  evaluatePurgerFailureAlert,
  notifyPurgerTickOutcome,
} from "./purger-failure-alerts.js";

let bootstrapped = false;

// Task #328: keep policy is "top N most recent OR newer than 30 days,
// whichever is larger". 10 is enough room for an admin who tweaks
// their default a couple of times a week, and the 30-day floor stops
// us from pruning the only entry the admin would actually want to
// restore on a quiet user.
const HISTORY_KEEP_LATEST = 10;
const HISTORY_KEEP_DAYS = 30;
// Cap on what listHistory returns to the UI — the dialog renders a
// short "Recent Default view changes" list, not a full audit log.
const HISTORY_LIST_MAX = 50;

export async function bootstrapDefaultView(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_default_views (
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      sub_sort       TEXT,
      min_mb         TEXT NOT NULL DEFAULT '',
      min_rows       TEXT NOT NULL DEFAULT '',
      sub_url_query  TEXT NOT NULL DEFAULT '',
      page_size      INTEGER NOT NULL DEFAULT 25,
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    );
  `);
  // Task #310: forward-additive column for the device that last
  // overwrote this user's default. Old rows get NULL until the next
  // PUT, which is fine — the chip just doesn't show the device suffix
  // for those.
  await db.execute(sql`
    ALTER TABLE webhook_default_views
    ADD COLUMN IF NOT EXISTS device_label TEXT
  `);
  // Task #328: history table. `set_at` is the original updated_at of
  // the row being archived (when the admin set THAT default), not when
  // the archive happened — the latter is captured by `archived_at` for
  // debugging only. We index by (org_id, user_id, set_at DESC, id DESC)
  // because every read is "the N most recent for this user" and the
  // pruning DELETE walks the same axis.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_default_view_history (
      id             BIGSERIAL PRIMARY KEY,
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      sub_sort       TEXT,
      min_mb         TEXT NOT NULL DEFAULT '',
      min_rows       TEXT NOT NULL DEFAULT '',
      sub_url_query  TEXT NOT NULL DEFAULT '',
      page_size      INTEGER NOT NULL DEFAULT 25,
      device_label   TEXT,
      set_at         TIMESTAMPTZ NOT NULL,
      archived_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS webhook_default_view_history_owner_idx
      ON webhook_default_view_history (org_id, user_id, set_at DESC, id DESC)
  `);
  // Task #495: shared undo-staging table. Previously the staged
  // archive rows for the "Clear → Undo" toast lived in a per-process
  // Map, which meant an API restart (or a routing flip to a second
  // instance) during the ~10s window invalidated the in-flight token
  // even though the wall-clock window hadn't actually elapsed. The
  // client would still show the Undo button but the POST returned
  // 410 ("undo window expired") — misleading in the single-instance
  // case and a real source of phantom 410s once there's more than
  // one replica behind the load balancer.
  //
  // Schema notes:
  //   - `token` is the PK so the atomic claim-and-delete on undo is
  //     a single index lookup.
  //   - `payload` is JSONB (not a normalized row-per-archive) because
  //     each token's snapshot is opaque to SQL — we never query into
  //     it, only round-trip it back into webhook_default_view_history
  //     verbatim.
  //   - `expires_at` mirrors UNDO_WINDOW_MS; the index lets the
  //     opportunistic sweep on each clear stay cheap.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_default_view_undo_staging (
      token       TEXT PRIMARY KEY,
      org_id      INTEGER NOT NULL,
      user_id     INTEGER NOT NULL,
      payload     JSONB NOT NULL,
      expires_at  TIMESTAMPTZ NOT NULL
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS webhook_default_view_undo_staging_expires_idx
      ON webhook_default_view_undo_staging (expires_at)
  `);
  // Task #593: singleton state row for the undo-staging sweeper.
  // Mirrors `webhook_shared_view_events_purge_state` on the saved-views
  // side and `webhook_filter_rescue_purge_state` on the webhooks side.
  // Without this, the 1-minute background sweep added in Task #539
  // leaves no breadcrumb anywhere — if it silently dies on a deployment
  // (DB outage at boot, unhandled rejection before `startUndoStagingSweeper`
  // runs, mis-armed timer on a second replica) the admin Webhooks UI
  // has no way to notice. The state row is the smallest thing that
  // lets the UI render a "last ran X ago" indicator and a stall warning
  // that survives API restarts and is consistent across replicas.
  //
  // Every tick (success OR failure) updates this row. `last_success`
  // distinguishes a freshly-errored sweep from a stalled one, and
  // `last_error` carries the captured message so admins can act
  // without diving into server logs. The singleton CHECK constraint
  // matches the analogous purger state tables so a stray INSERT with
  // id != 1 fails loudly rather than silently fragmenting the row.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_default_view_undo_sweep_state (
      id                INTEGER PRIMARY KEY DEFAULT 1,
      last_ran_at       TIMESTAMPTZ,
      last_success      BOOLEAN,
      last_cleared      INTEGER NOT NULL DEFAULT 0,
      last_duration_ms  INTEGER NOT NULL DEFAULT 0,
      last_error        TEXT,
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_default_view_undo_sweep_state_singleton CHECK (id = 1)
    );
  `);
  // Task #635: track the trailing failure streak on the same singleton
  // state row so the shared on-call alerter (`purger-failure-alerts.ts`)
  // can synthesize a `FailureStreak` for the undo-staging sweeper
  // without needing a per-tick history table. Mirrors the columns the
  // filter-rescue purger added in Task #604. Added with
  // `ADD COLUMN IF NOT EXISTS` so existing installs migrate in place
  // on the next boot without a separate migration step.
  await db.execute(sql`
    ALTER TABLE webhook_default_view_undo_sweep_state
      ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0
  `);
  await db.execute(sql`
    ALTER TABLE webhook_default_view_undo_sweep_state
      ADD COLUMN IF NOT EXISTS streak_started_at TIMESTAMPTZ
  `);
  // Task #634: rolling per-tick history for the undo-staging sweeper.
  // Mirrors `webhook_shared_view_events_purge_history` on the saved-
  // views side (Task #365) so the admin Webhooks UI can render the
  // same multi-tick trend chart on the undo-staging sub-card instead
  // of relying on the singleton state row's most-recent snapshot. Each
  // tick appends a row (success OR failure) so failed ticks render as
  // red bars instead of silent gaps. Capped at UNDO_SWEEP_HISTORY_CAP
  // (1440 rows = ~24h at the default 60s cadence) so the table stays
  // tiny while still covering a useful trend window. `error` is the
  // truncated message, NULL on successful ticks.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_default_view_undo_sweep_history (
      id           BIGSERIAL PRIMARY KEY,
      ran_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared      INTEGER NOT NULL DEFAULT 0,
      duration_ms  INTEGER NOT NULL DEFAULT 0,
      success      BOOLEAN NOT NULL DEFAULT true,
      error        TEXT
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS webhook_default_view_undo_sweep_history_ran_at_idx
      ON webhook_default_view_undo_sweep_history (ran_at DESC)
  `);
  bootstrapped = true;
  console.log("[PublicAPI] webhook_default_views table ready");
}

export interface DefaultView {
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
  pageSize: number;
}

/**
 * GET / PUT response payload (Task #310). `view` is null when the
 * admin has no saved default; in that case `updatedAt` and
 * `deviceLabel` are also null. `updatedAt` is an ISO-8601 string so
 * the client can do its own relative-time formatting.
 */
export interface DefaultViewWithMeta {
  view: DefaultView | null;
  updatedAt: string | null;
  deviceLabel: string | null;
}

// Task #463: keep this allow-list in lockstep with the Active subscriptions
// table's sort options on the client (`WebhookSubscriptions.tsx`). Task #354
// added Branch and Event-count column sorts; the shared-views normalize was
// updated for both in Task #410, but this personal-default normalize was
// only updated for `branch_*`. The result was that an admin who set their
// per-account default while sorted by Event count would land on the table's
// fallback sort the next time they opened the page on a fresh device,
// because the server silently dropped `events_*` to null on PUT. Adding the
// values here closes that gap; the round-trip integration test guards
// against a future trim re-introducing the regression.
const VALID_SORTS = new Set([
  "bytes_desc", "bytes_asc",
  "rows_desc", "rows_asc",
  "url_asc", "url_desc",
  "branch_asc", "branch_desc",
  "events_asc", "events_desc",
]);

const VALID_PAGE_SIZES = new Set([10, 25, 50, 100]);
const DEFAULT_PAGE_SIZE = 25;

const sanitizeNumStr = (v: unknown): string => {
  if (typeof v !== "string" || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? v : "";
};

const sanitizeSort = (v: unknown): string | null =>
  typeof v === "string" && VALID_SORTS.has(v) ? v : null;

const sanitizePageSize = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && VALID_PAGE_SIZES.has(n) ? n : DEFAULT_PAGE_SIZE;
};

export function normalizeDefaultView(input: unknown): DefaultView | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  return {
    subSort: sanitizeSort(v.subSort),
    minMb: sanitizeNumStr(v.minMb),
    minRows: sanitizeNumStr(v.minRows),
    subUrlQuery:
      typeof v.subUrlQuery === "string" ? v.subUrlQuery.slice(0, 200) : "",
    pageSize: sanitizePageSize(v.pageSize),
  };
}

/**
 * Best-effort User-Agent → "<browser> on <os>" label so the chip
 * tooltip reads naturally ("Set 3 hours ago from Chrome on Mac")
 * rather than dumping the raw UA string. Deliberately tiny — full UA
 * parsing isn't worth a dependency for a tooltip hint, and unknown
 * combinations gracefully fall through to "browser" / "device".
 *
 * Returns null when there's nothing usable so the caller can store
 * NULL rather than a misleading "browser on device" placeholder.
 */
export function parseDeviceLabel(
  userAgent: string | undefined | null,
): string | null {
  if (!userAgent || typeof userAgent !== "string") return null;
  const ua = userAgent.slice(0, 300);
  if (!ua.trim()) return null;

  // Order matters: Edge/Opera identify as Chrome too, so check those
  // first. Safari has Chrome's WebKit string in some embeds, so it
  // goes last.
  let browser: string | null = null;
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua)) browser = "Safari";

  let os: string | null = null;
  if (/iPad/.test(ua)) os = "iPad";
  else if (/iPhone/.test(ua)) os = "iPhone";
  else if (/Android/.test(ua)) os = "Android";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "Mac";
  else if (/Linux/.test(ua)) os = "Linux";

  if (!browser && !os) return null;
  return `${browser ?? "browser"} on ${os ?? "device"}`;
}

function toIso(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  // pg returns timestamps as Date objects via node-postgres; some
  // drivers/tests return strings. Fall through to Date() for safety.
  const d = new Date(v as string);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export async function getDefaultView(
  orgId: number, userId: number,
): Promise<DefaultViewWithMeta> {
  await bootstrapDefaultView();
  const r = await db.execute(sql`
    SELECT sub_sort, min_mb, min_rows, sub_url_query, page_size,
           updated_at, device_label
    FROM webhook_default_views
    WHERE org_id = ${orgId} AND user_id = ${userId}
    LIMIT 1
  `);
  const row = (r as unknown as { rows: Array<{
    sub_sort: string | null;
    min_mb: string;
    min_rows: string;
    sub_url_query: string;
    page_size: number;
    updated_at: unknown;
    device_label: string | null;
  }> }).rows[0];
  if (!row) return { view: null, updatedAt: null, deviceLabel: null };
  return {
    view: {
      subSort: row.sub_sort,
      minMb: row.min_mb ?? "",
      minRows: row.min_rows ?? "",
      subUrlQuery: row.sub_url_query ?? "",
      pageSize: sanitizePageSize(row.page_size),
    },
    updatedAt: toIso(row.updated_at),
    deviceLabel: row.device_label ?? null,
  };
}

/**
 * Task #328: archive the user's current default into the history
 * table (if any) and prune to the keep-window. Called from
 * setDefaultView (before overwrite) and clearDefaultView (before
 * delete) so every change leaves a breadcrumb.
 *
 * The archive row's `set_at` is copied from the live row's
 * `updated_at` — i.e. when that default was originally set, NOT when
 * it was archived. That's what the admin actually wants to see in the
 * "Recent Default view changes" list ("you set this on Tuesday from
 * iPad"), and it's also what makes ordering across the live row + the
 * history list monotonic.
 *
 * Pruning keeps the union of (top N most recent) AND (newer than
 * 30 days). We delete only rows that fall outside BOTH of those
 * windows, so a low-traffic admin who hasn't touched their default in
 * months still sees the breadcrumb, and a busy admin who tweaks it
 * daily doesn't accumulate forever.
 */
type DefaultViewTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function archiveCurrentDefault(
  tx: DefaultViewTx, orgId: number, userId: number,
): Promise<void> {
  // Single INSERT...SELECT keeps the archive a no-op when the user
  // has no current default (i.e. clearing/setting from a fresh state),
  // which is the right behaviour: there's nothing to remember.
  await tx.execute(sql`
    INSERT INTO webhook_default_view_history
      (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
       page_size, device_label, set_at)
    SELECT org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
           page_size, device_label, updated_at
    FROM webhook_default_views
    WHERE org_id = ${orgId} AND user_id = ${userId}
  `);
  // Pruning runs unconditionally — even if the INSERT above was a no-
  // op, an earlier write may have left rows that are now both outside
  // the top-N AND past the 30-day floor. Cheap and bounded by the
  // owner index.
  await tx.execute(sql`
    DELETE FROM webhook_default_view_history h
    WHERE h.org_id = ${orgId}
      AND h.user_id = ${userId}
      AND h.set_at < NOW() - (${HISTORY_KEEP_DAYS} || ' days')::interval
      AND h.id NOT IN (
        SELECT id FROM webhook_default_view_history
        WHERE org_id = ${orgId} AND user_id = ${userId}
        ORDER BY set_at DESC, id DESC
        LIMIT ${HISTORY_KEEP_LATEST}
      )
  `);
}

/**
 * Optimistic-concurrency conflict (Task #346). Mirrors
 * `StaleSavedViewError` for the saved-view chip path: raised by
 * `setDefaultView` when the caller hands us an `expectedUpdatedAt`
 * watermark that no longer matches the current row (a teammate / a
 * second tab for the same admin saved a newer default since this
 * caller hydrated). The route layer maps this to HTTP 409 and returns
 * `current` so the conflicting tab can render the same compare-and-
 * pick modal the saved-view chip uses, without a second round-trip.
 */
export class StaleDefaultViewError extends Error {
  constructor(public readonly current: DefaultViewWithMeta) {
    super("stale_default_view");
  }
}

export async function setDefaultView(opts: {
  orgId: number; userId: number; view: DefaultView;
  deviceLabel?: string | null;
  // Optional OCC token (Task #346). When provided, the upsert performs
  // a strict UPDATE conditional on the row's current `updated_at` still
  // matching — if it doesn't (raced edit, or row deleted out from under
  // us) we throw StaleDefaultViewError so the route can surface a 409
  // with the server's current row. Omit (undefined) to keep the legacy
  // last-write-wins behaviour — used by the very-first save (no row
  // yet) and by the localStorage→server migration PUT, neither of
  // which has a prior server-known watermark.
  expectedUpdatedAt?: string;
}): Promise<DefaultViewWithMeta> {
  await bootstrapDefaultView();
  const { orgId, userId, view, deviceLabel = null, expectedUpdatedAt } = opts;

  // Task #346: Optimistic-concurrency path.
  //
  // Archive + conditional UPDATE run inside a single transaction so a
  // stale watermark unwinds BOTH operations. If we archived first and
  // then committed an UPDATE that matched zero rows, we'd leave a
  // breadcrumb for an overwrite that never happened — the admin would
  // see "you changed your default" in the history list when they
  // actually got rejected. Throwing StaleDefaultViewError from inside
  // the transaction body makes drizzle roll the archive INSERT back
  // along with the no-op UPDATE.
  //
  // Same precision tricks as the saved-views OCC path:
  //   1. Store the new stamp at MILLISECOND precision via
  //      `date_trunc('milliseconds', …)` so the round-trip token
  //      (server → client → server) is byte-stable.
  //   2. Force the new stamp STRICTLY greater than the old one via
  //      `GREATEST(old + 1ms, NOW())` so two writers committing within
  //      the same millisecond can't both produce identical truncated
  //      stamps.
  if (expectedUpdatedAt !== undefined) {
    return await db.transaction(async (tx) => {
      await archiveCurrentDefault(tx, orgId, userId);
      const r = await tx.execute(sql`
        UPDATE webhook_default_views SET
          sub_sort      = ${view.subSort},
          min_mb        = ${view.minMb},
          min_rows      = ${view.minRows},
          sub_url_query = ${view.subUrlQuery},
          page_size     = ${view.pageSize},
          device_label  = ${deviceLabel},
          updated_at    = GREATEST(
            date_trunc('milliseconds', updated_at) + interval '1 millisecond',
            date_trunc('milliseconds', clock_timestamp())
          )
        WHERE org_id = ${orgId} AND user_id = ${userId}
          AND date_trunc('milliseconds', updated_at)
              = date_trunc('milliseconds', ${expectedUpdatedAt}::timestamptz)
        RETURNING updated_at, device_label
      `);
      const row = (r as unknown as { rows: Array<{
        updated_at: unknown;
        device_label: string | null;
      }> }).rows[0];
      if (!row) {
        // Watermark mismatch OR row deleted out from under us. Read
        // the current authoritative state from a fresh connection so
        // we can hand it back in the 409 response. Throwing here also
        // unwinds the archiveINSERT...SELECT we just did above.
        const current = await getDefaultView(orgId, userId);
        throw new StaleDefaultViewError(current);
      }
      return {
        view,
        updatedAt: toIso(row.updated_at),
        deviceLabel: row.device_label ?? deviceLabel,
      };
    });
  }

  // Legacy/First-write path (Task #328 + Task #306)
  const r = await db.transaction(async (tx) => {
    await archiveCurrentDefault(tx, orgId, userId);
    return tx.execute(sql`
      INSERT INTO webhook_default_views
        (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
         page_size, device_label)
      VALUES
        (${orgId}, ${userId}, ${view.subSort}, ${view.minMb},
         ${view.minRows}, ${view.subUrlQuery}, ${view.pageSize},
         ${deviceLabel})
      ON CONFLICT (org_id, user_id) DO UPDATE SET
        sub_sort      = EXCLUDED.sub_sort,
        min_mb        = EXCLUDED.min_mb,
        min_rows      = EXCLUDED.min_rows,
        sub_url_query = EXCLUDED.sub_url_query,
        page_size     = EXCLUDED.page_size,
        device_label  = EXCLUDED.device_label,
        updated_at    = NOW()
      RETURNING updated_at, device_label
    `);
  });
  const row = (r as unknown as { rows: Array<{
    updated_at: unknown;
    device_label: string | null;
  }> }).rows[0];
  return {
    view,
    updatedAt: row ? toIso(row.updated_at) : null,
    deviceLabel: row?.device_label ?? deviceLabel,
  };
}

export async function clearDefaultView(
  orgId: number, userId: number,
): Promise<boolean> {
  await bootstrapDefaultView();
  // Same transaction discipline as setDefaultView: the cleared row
  // must be archived in the same atomic step, otherwise a crashed
  // DELETE could leave a stale archive entry pointing at a default
  // the admin never actually had.
  const r = await db.transaction(async (tx) => {
    await archiveCurrentDefault(tx, orgId, userId);
    return tx.execute(sql`
      DELETE FROM webhook_default_views
      WHERE org_id = ${orgId} AND user_id = ${userId}
      RETURNING user_id
    `);
  });
  return ((r as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
}

/**
 * Task #328: a single archived default the admin can preview and
 * one-click restore. `setAt` is the ISO-8601 of when the admin
 * originally set this default (the live row's old `updated_at`),
 * NOT when it was archived — that's what the "Set N hours ago"
 * formatter on the client renders against.
 */
export interface DefaultViewHistoryEntry {
  id: number;
  view: DefaultView;
  deviceLabel: string | null;
  setAt: string | null;
}

/**
 * Task #421: the GET route caps `rows` at the dialog-friendly window
 * (default 5, max 50), but the underlying table can hold up to 10
 * rows or anything newer than 30 days — so a busy admin may have
 * archived defaults the cap hides. `total` is the unfiltered count
 * of archived rows for `(orgId, userId)` so the UI can render a
 * "+N more" hint and the "Clear history" confirm can spell out the
 * real blast radius ("Remove all N changes") instead of the capped
 * subset the admin can see.
 */
export interface DefaultViewHistoryList {
  rows: DefaultViewHistoryEntry[];
  total: number;
}

/**
 * Task #369: per-user "Clear history" affordance from the Manage views
 * dialog. Wipes every archived row for `(orgId, userId)` so admins who
 * cycled through several drafts can dismiss the breadcrumb trail
 * rather than wait for the 30-day prune to catch up.
 *
 * Strictly per-user — we never touch other admins' rows in the same
 * org (that's why both `org_id` AND `user_id` are in the WHERE), and
 * we never touch the live `webhook_default_views` row (the admin's
 * current default isn't part of the history they're clearing).
 *
 * Idempotent: clearing an already-empty history returns 0 and is a
 * no-op, so a misclick → confirm → confirm-again can't error.
 *
 * Task #422: a successful wipe (cleared > 0) ALSO stages the deleted
 * archive rows in an in-memory map keyed by a one-shot undo token
 * with a short TTL so the UI can show a "Clear → Undo" toast and
 * rescue admins who confirmed reflexively. The token is per-user
 * (we re-validate orgId+userId on undo) and single-use (consumed on
 * the first successful undo, regardless of how many archive rows
 * were actually re-inserted), so a doubled click can't double-restore.
 *
 * Returns the deleted-row count plus the undo token. An empty wipe
 * (cleared=0) returns a null token because there's nothing to bring
 * back — the UI suppresses the Undo button in that case.
 */
// Task #422: how long the undo window stays open server-side. The
// toast UI surfaces a ~10s undo button; we add a small buffer to
// cover the round-trip latency on the undo POST itself so a click
// at 9.9s doesn't race the sweeper. Kept intentionally short to
// bound the staging table size (one entry per (admin, clear) pair).
const UNDO_WINDOW_MS = 15_000;

// Task #539: scheduled sweep cadence for `webhook_default_view_undo_staging`.
// The opportunistic sweep below (inside clearDefaultViewHistory) keeps
// the table tiny when clears happen regularly, but a quiet org or an
// outage that suppresses the route would let dead rows linger
// indefinitely until the next clear lands. A periodic background
// sweep closes that gap. ~1 minute is short enough that expired rows
// (UNDO_WINDOW_MS = 15s) never linger meaningfully but doesn't hammer
// Postgres on an idle deployment — the DELETE is bounded by the
// existing `expires_at` index and is a no-op when no rows match.
export const DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS = 60_000;

// Task #634: cap on `webhook_default_view_undo_sweep_history`. 1440
// rows at the default 60s sweep cadence ≈ 24h of trend data per
// replica — enough to spot a slow-burn pattern (creeping clear counts,
// recurring duration spikes, an early-morning failure cluster) without
// letting the table grow unbounded. Bounded by the ran_at index so
// the per-tick trim is a cheap OFFSET DELETE.
export const UNDO_SWEEP_HISTORY_CAP = 1440;

interface ArchiveRowSnapshot {
  sub_sort: string | null;
  min_mb: string;
  min_rows: string;
  sub_url_query: string;
  page_size: number;
  device_label: string | null;
  set_at: unknown;
  archived_at: unknown;
}

// 18 random bytes → 24-char base64url token. Enough entropy to be
// unguessable for the short window it lives, short enough to fit
// comfortably in a JSON body without ceremony.
function generateUndoToken(): string {
  return randomBytes(18).toString("base64url");
}

export interface ClearDefaultViewHistoryResult {
  cleared: number;
  undoToken: string | null;
}

export async function clearDefaultViewHistory(
  orgId: number, userId: number,
): Promise<ClearDefaultViewHistoryResult> {
  await bootstrapDefaultView();
  // Task #495: wrap the history DELETE and the staging INSERT in a
  // single transaction so the wipe and the undo affordance are
  // atomic. If the staging INSERT fails for any reason (DB hiccup,
  // serialization conflict, JSONB cast error on a corrupted row)
  // the DELETE rolls back too — the admin sees the request fail and
  // their breadcrumb trail stays intact, instead of a half-applied
  // state where the rows are gone but no undo token was ever
  // returned. The opportunistic sweep of expired staging rows runs
  // inside the same transaction so it shares the same connection
  // and is also rolled back on failure (cheap and bounded by the
  // expires_at index either way).
  return await db.transaction(async (tx) => {
    // RETURNING the deleted rows lets us stage them for undo in the
    // same atomic step as the wipe itself — no SELECT-then-DELETE
    // window where a concurrent prune could disagree with what the
    // undo would restore.
    const r = await tx.execute(sql`
      DELETE FROM webhook_default_view_history
      WHERE org_id = ${orgId} AND user_id = ${userId}
      RETURNING sub_sort, min_mb, min_rows, sub_url_query, page_size,
                device_label, set_at, archived_at
    `);
    const rows = (r as unknown as { rows: ArchiveRowSnapshot[] }).rows ?? [];
    if (rows.length === 0) {
      return { cleared: 0, undoToken: null };
    }
    // Cheap opportunistic sweep keeps the staging table bounded —
    // entries expire after UNDO_WINDOW_MS regardless of whether the
    // admin ever POSTs the undo. Task #539 added a scheduled
    // background sweeper that handles the quiet-org case (no clears
    // for a while), so this inline sweep is technically redundant on
    // an active deployment — kept here so that a clear request
    // landing in the same connection sees a clean staging table even
    // if the periodic sweeper is between ticks.
    await tx.execute(sql`
      DELETE FROM webhook_default_view_undo_staging WHERE expires_at <= NOW()
    `);
    const undoToken = generateUndoToken();
    // Persist the staged snapshot so an API restart (or a routing
    // flip to a second instance) during the undo window doesn't
    // invalidate the in-flight token. The expires_at column carries
    // the same UNDO_WINDOW_MS budget the in-memory map used to
    // enforce, computed server-side via NOW() + interval so wall-
    // clock skew between API replicas can't shorten or extend the
    // window from one process to another.
    await tx.execute(sql`
      INSERT INTO webhook_default_view_undo_staging
        (token, org_id, user_id, payload, expires_at)
      VALUES
        (${undoToken}, ${orgId}, ${userId},
         ${JSON.stringify(rows)}::jsonb,
         NOW() + (${UNDO_WINDOW_MS} || ' milliseconds')::interval)
    `);
    return { cleared: rows.length, undoToken };
  });
}

/**
 * Task #422: companion to `clearDefaultViewHistory`. Reverses a
 * recent wipe by re-inserting the staged archive rows for the
 * matching (orgId, userId, token) triple.
 *
 * Re-insertion preserves the original `set_at` (when the admin
 * actually set that default) and `archived_at` (when the overwrite/
 * clear archived it) so the restored rows look byte-identical to
 * what the admin would have seen pre-clear in the history list. The
 * row IDs do change (BIGSERIAL allocates new ones on INSERT), but
 * the client refetches the list from scratch after undo so old IDs
 * are irrelevant.
 *
 * Task #540: previously the failure path collapsed all three "this
 * won't work" cases to a single null return that the route mapped to
 * `undo_expired`. With staging now persisted (Task #495), expiry is
 * the only realistic failure an honest admin will hit — but on the
 * rare debug path (an admin who left two tabs open and replayed an
 * already-consumed token, a cross-user replay, a bogus token typed
 * by hand) "expired" is misleading. We now return a discriminated
 * failure so the route can surface a distinct error code per case
 * and the toast can render copy that matches what actually happened.
 *
 * Failure reasons:
 *   - "expired"   — a row for this token existed for the same admin
 *                   but its `expires_at` has passed
 *   - "consumed"  — no row matches the token at all (bogus token, or
 *                   already consumed by a previous successful undo —
 *                   the client can't tell these apart, and neither
 *                   should it: both mean "the staging row is gone")
 *   - "not_yours" — a row matches the token but its `org_id`/`user_id`
 *                   don't match the caller (cross-user replay). We
 *                   deliberately do NOT consume the row in this case
 *                   so the rightful owner can still claim it
 *                   afterwards (preserves the behaviour the existing
 *                   integration test for cross-user replay asserts).
 */
export interface UndoClearDefaultViewHistorySuccess {
  ok: true;
  restored: number;
}
export type UndoClearDefaultViewHistoryFailureReason =
  | "expired"
  | "consumed"
  | "not_yours";
export interface UndoClearDefaultViewHistoryFailure {
  ok: false;
  reason: UndoClearDefaultViewHistoryFailureReason;
}
export type UndoClearDefaultViewHistoryResult =
  | UndoClearDefaultViewHistorySuccess
  | UndoClearDefaultViewHistoryFailure;

export async function undoClearDefaultViewHistory(
  orgId: number, userId: number, token: string,
): Promise<UndoClearDefaultViewHistoryResult> {
  await bootstrapDefaultView();
  // Task #495: claim-and-delete the staging row in a single atomic
  // statement. This collapses the lookup → expiry-check → delete
  // sequence into one round-trip and gives us free single-use
  // semantics: a second concurrent undo with the same token finds
  // zero rows to delete and falls through to the disambiguation
  // SELECT below.
  //
  // The WHERE clause enforces the per-user gate (org_id + user_id
  // must match the JWT) and the expiry check (expires_at > NOW())
  // so cross-user replays and expired tokens both miss the DELETE.
  // Cross-user replay deliberately does NOT consume the row: a
  // user-B replay against user-A's token leaves the org_id/user_id
  // mismatch in place, so user A can still consume their own
  // token afterwards.
  const r = await db.execute(sql`
    DELETE FROM webhook_default_view_undo_staging
    WHERE token = ${token}
      AND org_id = ${orgId}
      AND user_id = ${userId}
      AND expires_at > NOW()
    RETURNING payload
  `);
  const claimed = (r as unknown as { rows: Array<{ payload: unknown }> }).rows[0];
  if (!claimed) {
    // Task #540: disambiguate why the atomic claim missed so the
    // route can return a distinguishable error code. One extra
    // round-trip on the failure path is acceptable — the success
    // path (the only one an honest admin hits) is still a single
    // statement. Look up the row by token alone (no org/user
    // filter) so we can tell "row exists but isn't yours" apart
    // from "row exists but past its expires_at" apart from "no
    // row at all".
    const probe = await db.execute(sql`
      SELECT org_id, user_id, expires_at <= NOW() AS is_expired
      FROM webhook_default_view_undo_staging
      WHERE token = ${token}
      LIMIT 1
    `);
    const probeRow = (probe as unknown as { rows: Array<{
      org_id: number;
      user_id: number;
      is_expired: boolean;
    }> }).rows[0];
    if (!probeRow) {
      // Token is not in the staging table at all — either never
      // existed, or was already consumed by a previous successful
      // undo. The client can't tell those apart and shouldn't
      // need to: both mean "the staging row is really gone".
      return { ok: false, reason: "consumed" };
    }
    if (probeRow.org_id !== orgId || probeRow.user_id !== userId) {
      // Ownership check runs before the expiry check: leaking
      // "this token belongs to someone else AND has expired"
      // would be marginally noisier than necessary, and the only
      // honest debug signal here is "you can't claim someone
      // else's token".
      return { ok: false, reason: "not_yours" };
    }
    // Same admin, same org, just past the wall-clock window.
    return { ok: false, reason: "expired" };
  }
  // payload is a JSONB column — node-postgres parses it back into a
  // plain JS array of snapshot objects. Timestamps round-tripped
  // through JSONB come back as ISO strings, which `toIso` already
  // tolerates alongside the original Date instances from the
  // RETURNING clause in clearDefaultViewHistory.
  const snapshots = (Array.isArray(claimed.payload)
    ? claimed.payload
    : []) as ArchiveRowSnapshot[];
  if (snapshots.length === 0) return { ok: true, restored: 0 };
  await db.transaction(async (tx) => {
    for (const row of snapshots) {
      await tx.execute(sql`
        INSERT INTO webhook_default_view_history
          (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
           page_size, device_label, set_at, archived_at)
        VALUES
          (${orgId}, ${userId}, ${row.sub_sort}, ${row.min_mb},
           ${row.min_rows}, ${row.sub_url_query}, ${row.page_size},
           ${row.device_label}, ${toIso(row.set_at)}::timestamptz,
           ${toIso(row.archived_at)}::timestamptz)
      `);
    }
  });
  return { ok: true, restored: snapshots.length };
}

// Test-only hook for forcing the undo window closed without sleeping
// 15 seconds. Not part of the public service surface; the integration
// tests import it via the same module path. Async (Task #495) since
// the staging is now persisted in Postgres rather than in process
// memory — callers must await.
export async function _expireAllUndoEntriesForTest(): Promise<void> {
  await bootstrapDefaultView();
  await db.execute(sql`
    UPDATE webhook_default_view_undo_staging
    SET expires_at = NOW() - interval '1 second'
  `);
}

/**
 * Task #539: delete every staging row whose `expires_at` is in the
 * past. Used by the scheduled background sweeper below; the
 * opportunistic in-line sweep inside `clearDefaultViewHistory`
 * issues the same DELETE on its transaction handle directly so it
 * stays atomic with the wipe. Returns the number of rows actually
 * deleted so the scheduler can log non-empty ticks; on an idle
 * deployment this is almost always 0.
 *
 * Bounded by the existing `webhook_default_view_undo_staging_expires_idx`,
 * so the cost stays flat even if a burst of clears briefly inflates
 * the table.
 *
 * Task #593: every tick (success or failure) is now recorded to the
 * singleton `webhook_default_view_undo_sweep_state` row so the admin
 * Webhooks UI can render a "last ran X ago" indicator and a stall
 * warning that survive API restarts. The DELETE is wrapped in a
 * try/catch so a transient DB failure (lock timeout, transient error)
 * is captured on the state row as `last_success=false` with the
 * error message, then re-thrown so the scheduler's `.catch` logs
 * it the same way it always has. Without recording failed ticks the
 * UI can't distinguish a stalled sweeper from a freshly-errored one
 * — the singleton would simply hold the last *successful* tick if
 * we only updated on success. Mirrors the shared-view-events purger
 * pattern (Task #428).
 */
export async function sweepExpiredUndoEntries(): Promise<number> {
  await bootstrapDefaultView();
  const startedAt = Date.now();
  let deleted = 0;
  let success = true;
  let errorMsg: string | null = null;
  try {
    const r = await db.execute(sql`
      DELETE FROM webhook_default_view_undo_staging
      WHERE expires_at <= NOW()
      RETURNING token
    `);
    deleted = (r as unknown as { rows: unknown[] }).rows.length ?? 0;
  } catch (e) {
    success = false;
    errorMsg = e instanceof Error ? e.message : String(e);
    // Long Postgres errors blow up the UI tooltip + log lines without
    // adding signal — keep the first 500 chars, plenty for a message
    // plus line/column hint. Same cap as the saved-views purger.
    if (errorMsg.length > 500) errorMsg = errorMsg.slice(0, 500) + "…";
    console.error(
      "[PublicAPI] default-view undo staging sweep failed:",
      e,
    );
  }
  const durationMs = Date.now() - startedAt;
  // Record EVERY tick, success or failure — the UI uses `last_success`
  // to distinguish a fresh failure from a stalled sweeper, since both
  // would otherwise present as "no recent successful tick". Wrapped
  // in its own try/catch so a state-row write failure can never
  // mask the underlying DELETE outcome (success or error). Awaited
  // so test fakes can observe the call without race conditions.
  try {
    // Task #635: also maintain the trailing failure streak
    // (`consecutive_failures` + `streak_started_at`) on the same
    // singleton row. On SUCCESS reset the streak; on FAILURE bump the
    // counter and pin `streak_started_at` to the first failure. The
    // shared on-call alerter (`evaluatePurgerFailureAlert` for
    // `purger_key="undo_staging"`) synthesizes a `FailureStreak` from
    // these columns so it can reuse the same threshold + snooze logic
    // it applies to the other purgers. Mirrors the filter-rescue
    // purger's state-write pattern in webhooks.ts (Task #604).
    if (success) {
      await db.execute(sql`
        INSERT INTO webhook_default_view_undo_sweep_state
          (id, last_ran_at, last_success, last_cleared, last_duration_ms,
           last_error, consecutive_failures, streak_started_at, updated_at)
        VALUES
          (1, NOW(), true, ${deleted}, ${durationMs}, NULL, 0, NULL, NOW())
        ON CONFLICT (id) DO UPDATE
          SET last_ran_at          = EXCLUDED.last_ran_at,
              last_success         = EXCLUDED.last_success,
              last_cleared         = EXCLUDED.last_cleared,
              last_duration_ms     = EXCLUDED.last_duration_ms,
              last_error           = EXCLUDED.last_error,
              consecutive_failures = 0,
              streak_started_at    = NULL,
              updated_at           = EXCLUDED.updated_at
      `);
    } else {
      await db.execute(sql`
        INSERT INTO webhook_default_view_undo_sweep_state
          (id, last_ran_at, last_success, last_cleared, last_duration_ms,
           last_error, consecutive_failures, streak_started_at, updated_at)
        VALUES
          (1, NOW(), false, ${deleted}, ${durationMs}, ${errorMsg},
           1, NOW(), NOW())
        ON CONFLICT (id) DO UPDATE
          SET last_ran_at          = EXCLUDED.last_ran_at,
              last_success         = EXCLUDED.last_success,
              last_cleared         = EXCLUDED.last_cleared,
              last_duration_ms     = EXCLUDED.last_duration_ms,
              last_error           = EXCLUDED.last_error,
              consecutive_failures = webhook_default_view_undo_sweep_state.consecutive_failures + 1,
              streak_started_at    = COALESCE(webhook_default_view_undo_sweep_state.streak_started_at,
                                              EXCLUDED.streak_started_at),
              updated_at           = EXCLUDED.updated_at
      `);
    }
  } catch (e) {
    console.error(
      "[PublicAPI] failed to record default-view undo sweep state:",
      e,
    );
  }
  // Task #634: append this tick to the rolling history table so the
  // admin Webhooks UI can render a multi-tick trend chart (matching
  // the shared-view-events sub-card). Recorded for both successful
  // and failed ticks — the chart colours failed bars red so admins
  // can spot a recurring stall instead of seeing a silent gap.
  // Wrapped in its own try/catch so a history insert failure can't
  // shadow the underlying DELETE outcome (re-thrown below). After
  // insert we trim anything past UNDO_SWEEP_HISTORY_CAP so the table
  // stays bounded across long-running deployments.
  try {
    await db.execute(sql`
      INSERT INTO webhook_default_view_undo_sweep_history
        (ran_at, cleared, duration_ms, success, error)
      VALUES (NOW(), ${deleted}, ${durationMs}, ${success}, ${errorMsg})
    `);
    await db.execute(sql`
      DELETE FROM webhook_default_view_undo_sweep_history
      WHERE id IN (
        SELECT id FROM webhook_default_view_undo_sweep_history
        ORDER BY id DESC
        OFFSET ${UNDO_SWEEP_HISTORY_CAP}
      )
    `);
  } catch (e) {
    console.error(
      "[PublicAPI] failed to record default-view undo sweep tick history:",
      e,
    );
  }
  // Task #635: wire the undo-staging sweeper into the same on-call
  // alert pipeline used by shared-view-events and delivery-body. The
  // first call raises/clears the in-app `tick_failed` admin alert
  // (bell + email digest) immediately on every state transition; the
  // second runs the threshold-gated on-call pager (consecutive
  // failures crosses the configured threshold ⇒ paged on every
  // configured channel, honouring the same snooze/mute control as
  // the other purgers). Both are wrapped in their own try/catch so an
  // alerting hiccup (DB blip, slow Slack endpoint) can never propagate
  // back to the sweep outcome — the state row above is authoritative.
  // Awaited so test fakes can observe the call without race conditions.
  try {
    await notifyPurgerTickOutcome({
      purgerKey: "undo_staging",
      success,
      error: errorMsg,
    });
  } catch (e) {
    console.error("[PublicAPI] undo-staging tick-outcome alert failed:", e);
  }
  try {
    await evaluatePurgerFailureAlert({ purgerKey: "undo_staging" });
  } catch (e) {
    console.error(
      "[PublicAPI] undo-staging purger failure-alert evaluation failed:",
      e,
    );
  }
  if (!success) {
    // Re-throw so the scheduler's existing `.catch` logs the failure
    // and any direct caller sees the real error. The state row above
    // has already been written, so admins get the red banner even
    // on this tick.
    throw new Error(errorMsg ?? "default-view undo staging sweep failed");
  }
  return deleted;
}

/**
 * Task #593: stats surface for the admin Webhooks UI. Returns the
 * configured sweep cadence + undo window, the most recent tick's
 * outcome (timestamp, rows cleared, duration, success/error), the
 * caller's currently-staged row count, and the API process uptime.
 *
 * Org-scoped on the staging-row count so a branch-admin tenant sees
 * its own slice; the cadence + last-tick fields are server-wide
 * since the sweeper itself is process-global. Mirrors
 * `getSharedViewEventsRetentionStats` and `getFilterRescueRetentionStats`
 * so the three retention/sweep cards on the admin Webhooks page
 * present consistent shapes.
 *
 * `processUptimeMs` is exposed for the same reason as on the
 * shared-view-events stats payload (Task #366): the no-tick stall
 * banner should be gated on the API replica's lifetime rather than
 * `performance.now()` on the browser, which resets on every tab
 * navigation and silently swallows the warning right after a
 * server restart.
 */
export async function getDefaultViewUndoSweepStats(orgId: number): Promise<{
  sweepIntervalMs: number;
  undoWindowMs: number;
  lastRanAt: string | null;
  lastSuccess: boolean | null;
  lastCleared: number;
  lastDurationMs: number;
  lastError: string | null;
  totalStagingRows: number;
  oldestExpiresAt: string | null;
  processUptimeMs: number;
}> {
  await bootstrapDefaultView();
  const sweepIntervalMs = readUndoStagingSweepIntervalMs();

  // Org-scoped staging-row count + the soonest expires_at so admins
  // can spot when the staging table is unexpectedly large or has
  // long-expired rows still sitting in it (a strong signal the
  // sweep isn't running on this replica).
  const orgRes = await db.execute(sql`
    SELECT COUNT(*)::bigint AS total,
           MIN(expires_at)  AS oldest
    FROM webhook_default_view_undo_staging
    WHERE org_id = ${orgId}
  `);
  const orgRow = (orgRes as unknown as {
    rows: Array<{
      total: string | number | null;
      oldest: string | Date | null;
    }>;
  }).rows[0];
  const totalStagingRows = Number(orgRow?.total ?? 0);
  let oldestExpiresAt: string | null = null;
  if (orgRow?.oldest) {
    oldestExpiresAt = orgRow.oldest instanceof Date
      ? orgRow.oldest.toISOString()
      : new Date(orgRow.oldest).toISOString();
  }

  // Read the most recent tick from the singleton state row so the
  // figure survives restarts and is consistent across replicas.
  const stateRes = await db.execute(sql`
    SELECT last_ran_at, last_success, last_cleared, last_duration_ms, last_error
    FROM webhook_default_view_undo_sweep_state
    WHERE id = 1
  `);
  const stateRow = (stateRes as unknown as {
    rows: Array<{
      last_ran_at: string | Date | null;
      last_success: boolean | null;
      last_cleared: number | string | null;
      last_duration_ms: number | string | null;
      last_error: string | null;
    }>;
  }).rows[0];
  let lastRanAt: string | null = null;
  if (stateRow?.last_ran_at) {
    lastRanAt = stateRow.last_ran_at instanceof Date
      ? stateRow.last_ran_at.toISOString()
      : new Date(stateRow.last_ran_at).toISOString();
  }
  const lastSuccess = stateRow?.last_success ?? null;
  const lastCleared = Number(stateRow?.last_cleared ?? 0);
  const lastDurationMs = Number(stateRow?.last_duration_ms ?? 0);
  const lastError = stateRow?.last_error ?? null;

  return {
    sweepIntervalMs,
    undoWindowMs: UNDO_WINDOW_MS,
    lastRanAt,
    lastSuccess,
    lastCleared,
    lastDurationMs,
    lastError,
    totalStagingRows,
    oldestExpiresAt,
    processUptimeMs: Math.round(process.uptime() * 1000),
  };
}

/**
 * Task #634: recent undo-staging sweeper ticks for the admin
 * Webhooks UI. Ordered newest-first; the React side reverses so the
 * time axis flows left→right. Not org-scoped — the sweeper is a
 * process-wide background job, so the history reflects platform
 * behaviour. Mirrors `getSharedViewEventsPurgeHistory` on the saved-
 * views side so the trend chart on the undo-staging sub-card consumes
 * the same shape. `cap` is the configured retention ceiling for this
 * history table so the UI can show "showing N of cap" if it ever
 * wants to. There is no batch cap to surface (the undo-staging
 * DELETE is unbounded), so `batchCap` is always 0 — kept for shape
 * symmetry with the other purge-history endpoints so the chart
 * component doesn't fork.
 */
export async function getDefaultViewUndoSweepHistory(
  opts: { limit?: number } = {},
): Promise<{
  runs: Array<{
    ranAt: string;
    cleared: number;
    durationMs: number;
    status: "ok" | "error";
    error: string | null;
  }>;
  cap: number;
  batchCap: number;
}> {
  await bootstrapDefaultView();
  const lim = Math.min(
    Math.max(Number(opts.limit) || UNDO_SWEEP_HISTORY_CAP, 1),
    UNDO_SWEEP_HISTORY_CAP,
  );
  const r = await db.execute(sql`
    SELECT ran_at, cleared, duration_ms, success, error
    FROM webhook_default_view_undo_sweep_history
    ORDER BY id DESC
    LIMIT ${lim}
  `);
  const rows = (r as unknown as {
    rows: Array<{
      ran_at: string | Date;
      cleared: number | string;
      duration_ms: number | string;
      success: boolean | null;
      error: string | null;
    }>;
  }).rows;
  return {
    runs: rows.map((row) => ({
      ranAt: row.ran_at instanceof Date
        ? row.ran_at.toISOString()
        : new Date(row.ran_at).toISOString(),
      cleared: Number(row.cleared ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      status: (row.success === false ? "error" : "ok") as "ok" | "error",
      error: row.error ?? null,
    })),
    cap: UNDO_SWEEP_HISTORY_CAP,
    batchCap: 0,
  };
}

/**
 * Resolve the configured sweep interval used by the boot-wired
 * janitor so the stats endpoint can expose an accurate cadence for
 * the admin UI's "ran X ago" / staleness warning.
 *
 * Task #675 moved the periodic sweep into a single shared janitor
 * (`undo-staging-janitor.ts`) governed by
 * `WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS`. We honour that env var
 * first so the admin UI tracks the janitor that's actually running,
 * then fall back to the legacy `WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS`
 * for any deployment still pinning the old name (matching defaults at
 * 60s mean the typical operator sees no change), and finally to the
 * built-in default. The standalone `startUndoStagingSweeper` below is
 * still exported for tests but no longer wired into boot, so the
 * janitor's env var is the source of truth in production.
 */
function readUndoStagingSweepIntervalMs(): number {
  const janitorEnv = Number(
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"],
  );
  if (Number.isFinite(janitorEnv) && janitorEnv > 0) {
    return Math.floor(janitorEnv);
  }
  const legacyEnv = Number(
    process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"],
  );
  if (Number.isFinite(legacyEnv) && legacyEnv > 0) {
    return Math.floor(legacyEnv);
  }
  return DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS;
}

let undoStagingSweepTimer: NodeJS.Timeout | null = null;

/**
 * Task #539: arm a periodic background sweep that deletes expired
 * `webhook_default_view_undo_staging` rows independently of any
 * clear request landing. Default cadence is 1 minute; override via
 * `WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS` for tests or local
 * tweaking. No-op if already armed (matches the saved-views
 * purger's `if (timer) return` guard so a double-call from boot
 * doesn't double-schedule).
 *
 * The timer is `unref`ed so it never holds the process open during
 * shutdown — graceful exit doesn't need to wait for the next tick,
 * the table will just be re-swept on the next replica's first
 * minute of uptime.
 */
export function startUndoStagingSweeper(intervalMs?: number): void {
  if (undoStagingSweepTimer) return;
  const envIv = Number(process.env["WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS"]);
  const iv = intervalMs ?? (Number.isFinite(envIv) && envIv > 0
    ? Math.floor(envIv)
    : DEFAULT_UNDO_STAGING_SWEEP_INTERVAL_MS);
  undoStagingSweepTimer = setInterval(() => {
    void sweepExpiredUndoEntries()
      .then((deleted) => {
        if (deleted > 0) {
          console.log(
            `[PublicAPI] default-view undo staging sweep deleted ${deleted} expired row(s)`,
          );
        }
      })
      .catch((e) =>
        console.error("[PublicAPI] default-view undo staging sweep error:", e),
      );
  }, iv);
  if (typeof undoStagingSweepTimer.unref === "function") undoStagingSweepTimer.unref();
  console.log(
    `[PublicAPI] default-view undo staging sweeper armed (every ${iv}ms)`,
  );
}

export function stopUndoStagingSweeper(): void {
  if (undoStagingSweepTimer) {
    clearInterval(undoStagingSweepTimer);
    undoStagingSweepTimer = null;
  }
}

export async function listDefaultViewHistory(
  orgId: number, userId: number, limit = 5,
): Promise<DefaultViewHistoryList> {
  await bootstrapDefaultView();
  // Clamp aggressively: callers pass user-supplied limits via the
  // route, and a runaway value would scan the index needlessly. The
  // dialog only ever shows ~5 rows, so even the cap is generous.
  const safeLimit = Math.max(
    1,
    Math.min(Math.floor(Number(limit) || 5), HISTORY_LIST_MAX),
  );
  // Task #421: piggy-back the unfiltered row count via a window
  // function so we can report "total" alongside the capped page
  // without a second round-trip. `COUNT(*) OVER ()` is computed
  // before LIMIT, so it returns the real per-(orgId,userId) total
  // even when we hand the caller back only the top N. When zero
  // rows match we get back zero rows too — fall back to total=0
  // in that case rather than reading off `rows[0]`.
  const r = await db.execute(sql`
    SELECT id, sub_sort, min_mb, min_rows, sub_url_query, page_size,
           device_label, set_at,
           COUNT(*) OVER ()::bigint AS total_count
    FROM webhook_default_view_history
    WHERE org_id = ${orgId} AND user_id = ${userId}
    ORDER BY set_at DESC, id DESC
    LIMIT ${safeLimit}
  `);
  const rawRows = (r as unknown as { rows: Array<{
    id: number | string;
    sub_sort: string | null;
    min_mb: string;
    min_rows: string;
    sub_url_query: string;
    page_size: number;
    device_label: string | null;
    set_at: unknown;
    total_count: number | string | bigint;
  }> }).rows;
  const total = rawRows.length > 0 ? Number(rawRows[0].total_count) : 0;
  const rows = rawRows.map((row) => ({
    id: Number(row.id),
    view: {
      subSort: row.sub_sort,
      minMb: row.min_mb ?? "",
      minRows: row.min_rows ?? "",
      subUrlQuery: row.sub_url_query ?? "",
      pageSize: sanitizePageSize(row.page_size),
    },
    deviceLabel: row.device_label ?? null,
    setAt: toIso(row.set_at),
  }));
  return { rows, total };
}
