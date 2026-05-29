import { randomBytes } from "crypto";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import emitter from "../../realtime/realtimeEmitter";
import {
  initPresenceBus,
  publishPresenceOp,
  requestFleetPresenceReleaseStats,
  setPresenceReleaseStatsProvider,
  type FleetPresenceReleaseReplica,
  type PresenceOp,
} from "../../realtime/presenceBus";
import {
  initSharedViewEventsBus,
  publishSharedViewEvent,
  type SharedViewEventPayload,
} from "../../realtime/sharedViewEventsBus";
import { logger } from "../../lib/logger";
import { evaluatePurgerFailureAlert, notifyPurgerTickOutcome } from "./purger-failure-alerts";

// Realtime channel name used to push shared-view edit/delete notifications
// to the WebhookSubscriptions page so the toast appears within seconds of
// the editor clicking Save instead of waiting for the next 60s poll
// (Task #316). The payload carries `orgId` so SSE handlers can filter to
// the caller's org without leaking activity across tenants.
export const SHARED_VIEW_EVENTS_CHANNEL = "shared_view_events";

// Realtime channel for "someone is currently editing this shared view"
// presence pings (Task #324). Sits next to SHARED_VIEW_EVENTS_CHANNEL so
// the same SSE connection serves both: a chip-level badge / Save dialog
// indicator that prevents two admins from silently overwriting each
// other's edits without needing full collaborative editing. Payload
// carries `orgId` + `viewName` + the current `editors` snapshot for
// that view; consumers filter by `orgId` so other tenants' activity
// never leaks across.
export const SHARED_VIEW_PRESENCE_CHANNEL = "shared_view_presence";

const TABLE = "webhook_saved_views";

let bootstrapped = false;

export function __resetSavedViewsBootstrapForTests(): void {
  bootstrapped = false;
}

/**
 * Ensure the canonical per-row `webhook_saved_views` table exists.
 */
export async function bootstrapSavedViews(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      actor_user_id   INTEGER NOT NULL,
      actor_name      TEXT,
      view_name       TEXT NOT NULL,
      action          TEXT NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- Filter snapshot captured at the moment of the event (Task #359).
    -- For "updated" we record the post-edit filter values; for
    -- "deleted" we record the row's filters just before removal. Lets
    -- the audit panel render a compact diff per row AND lets admins
    -- click Apply on an OLD row to restore that exact prior state
    -- (vs. always landing on the live chip's current state, which made
    -- earlier rows feel redundant when the same view was edited
    -- multiple times in a row). NULL on legacy rows that pre-date this
    -- column — the route falls back to the current live chip in that
    -- case so older audit entries still work.
    ALTER TABLE webhook_shared_view_events
      ADD COLUMN IF NOT EXISTS filters_snapshot JSONB;
    -- Optional addressee for an event (Task #404). When NULL the event
    -- is broadcast — the toast/SSE pipeline forwards it to every admin
    -- in the org (modulo the existing exclude-self rule), and it shows
    -- up in the org-wide audit history. When set, the event is a
    -- targeted heads-up for one specific user (currently used to
    -- notify a shared chip's author when a peer hides their chip):
    -- only that user sees it in their toast feed, and it is excluded
    -- from the audit history panel so the org-wide log stays focused
    -- on edits/deletes rather than per-author hide notifications.
    ALTER TABLE webhook_shared_view_events
      ADD COLUMN IF NOT EXISTS target_user_id INTEGER;
    -- Provenance of filters_snapshot (Task #439). Event-time inserts
    -- (recordSharedViewEvent) write FALSE here -- the snapshot is the
    -- post-edit state captured at the moment of the click and is
    -- accurate to that historical edit. The Task #435 backfill UPDATE
    -- writes TRUE -- the snapshot was copied from the matching live
    -- shared view's CURRENT filters as a best-effort approximation
    -- and may have drifted from the actual edit-time filters. The
    -- audit panel surfaces this as a small "approximated" badge on
    -- backfilled rows so admins do not mistakenly believe an old row
    -- faithfully restores the state at the moment of that edit. The
    -- column DEFAULT is FALSE so:
    --   * already-present event-time rows (post-#359 inserts) keep
    --     their accurate provenance, and
    --   * new event-time inserts that omit the column would still
    --     fall on the safe side (we set it explicitly anyway).
    -- Note: rows that were backfilled by an EARLIER deploy (i.e. the
    -- Task #435 UPDATE ran BEFORE this column existed) cannot be
    -- distinguished here and will be labelled FALSE. There is no
    -- write-time signal to recover for them -- the spec is "captured
    -- at write time, not inferred", so we accept that one-time gap
    -- rather than guess. Future backfills will populate the flag
    -- correctly.
    ALTER TABLE webhook_shared_view_events
      ADD COLUMN IF NOT EXISTS snapshot_is_backfilled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE webhook_shared_view_events
      ADD COLUMN IF NOT EXISTS hide_reason TEXT;
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_name = 'webhook_shared_view_events'
           AND column_name = 'notified_at'
      ) THEN
        ALTER TABLE webhook_shared_view_events ADD COLUMN notified_at TIMESTAMPTZ;
        -- Backfill: any pre-existing hidden_by rows are considered
        -- already-handled so the digest does not flood authors with
        -- stale notifications on first run after deploy.
        UPDATE webhook_shared_view_events
           SET notified_at = NOW()
         WHERE action = 'hidden_by' AND notified_at IS NULL;
      END IF;
    END$$;
    CREATE INDEX IF NOT EXISTS webhook_shared_view_events_org_idx
      ON webhook_shared_view_events (org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS webhook_shared_view_events_target_idx
      ON webhook_shared_view_events (org_id, target_user_id, id DESC)
      WHERE target_user_id IS NOT NULL;
    -- Singleton state row for the shared-view events purger (Task #320).
    -- Mirrors webhook_purge_state on the delivery-body side: persists
    -- the most recent prune tick so the admin Webhooks UI can render a
    -- "last ran X ago, removed N rows" indicator and a stall warning
    -- that survives API restarts and is consistent across replicas.
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events_purge_state (
      id                 INTEGER PRIMARY KEY DEFAULT 1,
      last_purge_at      TIMESTAMPTZ,
      last_purge_cleared INTEGER NOT NULL DEFAULT 0,
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_shared_view_events_purge_state_singleton CHECK (id = 1)
    );
    -- Rolling history of recent shared-view-events prune ticks (Task #365).
    -- Mirrors webhook_purge_runs on the delivery-body side: each tick
    -- appends a row carrying the timestamp, rows cleared, and how long
    -- the DELETE took, so the admin Webhooks UI can render a multi-tick
    -- trend chart instead of just the most-recent snapshot. A short
    -- cap (200 rows) keeps the table tiny -- at the default 24h tick
    -- interval that is ~6 months of trend data per replica.
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events_purge_history (
      id           BIGSERIAL PRIMARY KEY,
      ran_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared      INTEGER NOT NULL DEFAULT 0,
      duration_ms  INTEGER NOT NULL DEFAULT 0
    );
    -- Outcome of the tick (Task #428). success=false means the prune
    -- DELETE (or its accompanying state-row write) threw -- recorded
    -- alongside successful ticks so the chart shows a red bar instead
    -- of a silent gap, and so the existing "purger may be stale"
    -- alert can escalate to a hard-error tone when the most recent
    -- tick failed. Mirrors webhook_purge_runs on the delivery-body
    -- side. The error column is the message (truncated server-side);
    -- NULL on successful ticks and on legacy rows recorded before the
    -- columns existed.
    ALTER TABLE webhook_shared_view_events_purge_history
      ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE webhook_shared_view_events_purge_history
      ADD COLUMN IF NOT EXISTS error TEXT;
    CREATE INDEX IF NOT EXISTS webhook_shared_view_events_purge_history_ran_at_idx
      ON webhook_shared_view_events_purge_history (ran_at DESC);
  `));
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      org_id         INTEGER NOT NULL,
      user_id        INTEGER NOT NULL,
      name           TEXT    NOT NULL,
      sub_sort       TEXT,
      min_mb         TEXT NOT NULL DEFAULT '',
      min_rows       TEXT NOT NULL DEFAULT '',
      sub_url_query  TEXT NOT NULL DEFAULT '',
      sort_order     INTEGER NOT NULL DEFAULT 0,
      scope          TEXT    NOT NULL DEFAULT 'user',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
    ALTER TABLE ${TABLE}
      ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE ${TABLE}
      ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'user';
    -- Per-shared-chip "let me know when admins hide this" toggle
    -- (Task #404). Only meaningful for org-shared rows; defaults to
    -- TRUE so existing chips opt in by default — authors can opt out
    -- per chip from the chip controls if they don't care about a
    -- specific view's reception. Stored on the chip row (rather than
    -- per-user-per-chip) because the preference belongs to the
    -- author and the chip is the natural unit of opt-out.
    ALTER TABLE ${TABLE}
      ADD COLUMN IF NOT EXISTS notify_on_hide BOOLEAN NOT NULL DEFAULT true;
    CREATE INDEX IF NOT EXISTS ${TABLE}_owner_idx
      ON ${TABLE} (org_id, user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS ${TABLE}_org_shared_uidx
      ON ${TABLE} (org_id, name) WHERE scope = 'org';
  `));
  // Per-user prefs for shared (org-wide) chips. Lets each admin pin a
  // shared chip to the front of their personal chip row, or hide a
  // shared chip they don't want to see day-to-day. Hiding is a soft
  // suppression scoped to the caller — the underlying shared row in
  // `webhook_saved_views` is untouched, so other admins still see
  // the chip and the original author's order/content is preserved.
  // Pinned chips render in `pin_sort_order` order (Task #319 — admins
  // can drag/arrow them to reshuffle), with `pinned_at` as a tiebreaker
  // so newly pinned chips fall in after existing pins.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_prefs (
      org_id          INTEGER     NOT NULL,
      user_id         INTEGER     NOT NULL,
      name            TEXT        NOT NULL,
      hidden          BOOLEAN     NOT NULL DEFAULT false,
      pinned_at       TIMESTAMPTZ,
      pin_sort_order  INTEGER,
      hidden_at       TIMESTAMPTZ,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
    ALTER TABLE webhook_shared_view_prefs
      ADD COLUMN IF NOT EXISTS pin_sort_order INTEGER;
    -- Task #403: dedicated hide-transition timestamp so the
    -- "Hidden N days ago" drill-down doesn't drift when an admin
    -- subsequently pins/reorders the same chip (which touches
    -- updated_at). Backfill from updated_at for legacy hidden rows
    -- so pre-existing hides keep their apparent age.
    ALTER TABLE webhook_shared_view_prefs
      ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
    UPDATE webhook_shared_view_prefs
      SET hidden_at = updated_at
      WHERE hidden = true AND hidden_at IS NULL;
    -- Task #451: optional one-line "why" the hider supplied when they
    -- soft-suppressed this shared chip. Captured at hide time so the
    -- author can see WHY their teammates disengaged ("query is stale",
    -- "wrong use case", …) -- the count + names alone leave the most
    -- actionable signal on the table. Nullable + no length constraint
    -- here (the route layer truncates to HIDE_REASON_MAX_LEN before the
    -- INSERT lands so user input can't bloat the row); cleared back to
    -- NULL on the hide=false transition in executeSharedPrefUpsert so
    -- a future re-hide starts from a clean slate rather than reviving a
    -- stale rationale the admin no longer endorses.
    ALTER TABLE webhook_shared_view_prefs
      ADD COLUMN IF NOT EXISTS hide_reason TEXT;
    CREATE INDEX IF NOT EXISTS webhook_shared_view_prefs_owner_idx
      ON webhook_shared_view_prefs (org_id, user_id);
  `));
  // Task #614 — staging table for one-shot undo of a saved-view chip
  // delete. Mirrors `webhook_default_view_undo_staging` (Task #495):
  // when an admin clicks the X on a chip we stash the row's filter
  // state + ordering metadata here under a short-lived `token`, so
  // the "Undo (Ns) → Expired" toast on the WebhookSubscriptions page
  // can replay the delete by calling POST /saved-views/undo.
  //
  //   - `token` is the PK so the atomic claim-and-delete on undo is
  //     a single index lookup.
  //   - `payload` is JSONB (not a normalized table) because the
  //     snapshot is opaque to SQL — we never query into it, only
  //     round-trip it back into webhook_saved_views (and, for shared
  //     views, the per-user prefs that were cleaned up alongside the
  //     row) verbatim.
  //   - `expires_at` carries the same SAVED_VIEW_UNDO_WINDOW_MS budget
  //     so an API restart during the window doesn't shorten or extend
  //     it from one process to another, and the existing index keeps
  //     the opportunistic sweep cheap on a busy org.
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS webhook_saved_view_undo_staging (
      token       TEXT PRIMARY KEY,
      org_id      INTEGER NOT NULL,
      user_id     INTEGER NOT NULL,
      payload     JSONB NOT NULL,
      expires_at  TIMESTAMPTZ NOT NULL
    );
    CREATE INDEX IF NOT EXISTS webhook_saved_view_undo_staging_expires_idx
      ON webhook_saved_view_undo_staging (expires_at);
  `));
  // Backfill: any existing pinned row that predates the column gets a
  // sort_order matching its pin time, so the post-migration order is
  // identical to the legacy `pinned_at ASC` order admins were already
  // looking at. ROW_NUMBER() is partitioned per (org_id, user_id) so
  // each admin's pin list is renumbered independently. No-op once
  // backfilled — the WHERE filters out rows that already have a value.
  await db.execute(sql.raw(`
    WITH ordered AS (
      SELECT org_id, user_id, name,
        ROW_NUMBER() OVER (
          PARTITION BY org_id, user_id
          ORDER BY pinned_at ASC, name ASC
        ) - 1 AS rn
      FROM webhook_shared_view_prefs
      WHERE pinned_at IS NOT NULL AND pin_sort_order IS NULL
    )
    UPDATE webhook_shared_view_prefs p
    SET pin_sort_order = ordered.rn
    FROM ordered
    WHERE p.org_id = ordered.org_id
      AND p.user_id = ordered.user_id
      AND p.name = ordered.name
  `));
  // Task #435: one-shot backfill so legacy `webhook_shared_view_events`
  // rows recorded BEFORE Task #359 added the `filters_snapshot` column
  // pick up a best-effort snapshot from the matching live shared view.
  // Without it, the audit panel renders every pre-deploy edit row with
  // no filter summary AND its Apply button silently falls back to the
  // live chip's CURRENT state — exactly the friction Task #359 was
  // supposed to remove. Runs inside bootstrap (gated by the
  // module-level `bootstrapped` flag) so each API process performs the
  // backfill exactly once at startup; the WHERE clause makes it a
  // no-op UPDATE on subsequent calls or replicas. Rows whose shared
  // view has since been deleted simply stay NULL — the route already
  // falls back gracefully in that case. See `replit.md` for the
  // operational note.
  await backfillSharedViewEventSnapshots();
  // Task #615: staging table for the chip-row "Unhide all" undo. Mirrors
  // `webhook_default_view_undo_staging` (Task #495) on the default-view
  // side: a single-use token + JSONB payload of the prior per-user
  // hidden snapshot for the chips the bulk PUT just unhid, with an
  // `expires_at` short enough that a stray click can be reversed within
  // the toast's countdown but not so long that admins see a button that
  // would 410. Persisted in Postgres rather than process memory so an
  // API restart (or a failover to a second replica) inside the recovery
  // window can't invalidate an in-flight token. Keyed per (org, user)
  // because the bulk endpoint itself is per-user — one admin's
  // unhide-all toast must never let another admin reverse THEIR own
  // bulk action.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_unhide_undo_staging (
      token       TEXT PRIMARY KEY,
      org_id      INTEGER NOT NULL,
      user_id     INTEGER NOT NULL,
      payload     JSONB NOT NULL,
      expires_at  TIMESTAMPTZ NOT NULL
    );
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS webhook_shared_view_unhide_undo_staging_expires_idx
      ON webhook_shared_view_unhide_undo_staging (expires_at)
  `);
  // Task #702: singleton state row for the bulk-unhide undo-staging
  // sweeper. Mirrors `webhook_default_view_undo_sweep_state` on the
  // default-view side (Task #593): the shared janitor in
  // `undo-staging-janitor.ts` sweeps this table on every tick, but
  // without a state row there's no breadcrumb for the admin Webhooks
  // UI to render a "last ran X ago" indicator or a stall warning
  // that survives an API restart. Every tick (success OR failure)
  // updates this row from inside `sweepExpiredUnhideUndoEntries`,
  // and the singleton CHECK constraint matches the analogous tables
  // so a stray INSERT with id != 1 fails loudly instead of silently
  // fragmenting the row across replicas.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_unhide_undo_sweep_state (
      id                INTEGER PRIMARY KEY DEFAULT 1,
      last_ran_at       TIMESTAMPTZ,
      last_success      BOOLEAN,
      last_cleared      INTEGER NOT NULL DEFAULT 0,
      last_duration_ms  INTEGER NOT NULL DEFAULT 0,
      last_error        TEXT,
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_shared_view_unhide_undo_sweep_state_singleton CHECK (id = 1)
    );
  `);
  // Task #461 — per-user "notify on hide" defaults. The Bell/BellOff
  // toggle (Task #404) lives on each shared chip's row, but admins
  // who publish lots of chips wanted a single switch that controls
  // what brand-new chips inherit on insert. We store one row per
  // (org, user) keyed by the chip-author identity so the default
  // travels with the author across browsers/sessions, and so the
  // bulk-toggle UI on the WebhookSubscriptions page can read/write
  // it through the existing requireAuth surface. Defaults to TRUE so
  // existing behaviour (opt-in heads-ups) is unchanged for admins
  // who never visit the new pane.
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_user_view_prefs (
      org_id                   INTEGER NOT NULL,
      user_id                  INTEGER NOT NULL,
      notify_on_hide_default   BOOLEAN NOT NULL DEFAULT true,
      updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id)
    )
  `);
  bootstrapped = true;
  console.log(`[PublicAPI] ${TABLE} table ready`);
}

/**
 * Best-effort one-shot backfill (Task #435) that copies the CURRENT
 * filter values from each `webhook_saved_views` row (scope='org')
 * into every matching `webhook_shared_view_events` row whose
 * `filters_snapshot` is still NULL. The match is on `(org_id,
 * view_name)` so any historical edit/delete of a shared view that
 * still exists by the same name picks up a snapshot. Rows whose
 * view has since been renamed or deleted stay NULL (the audit panel
 * already handles that case by falling back to the live chip).
 *
 * Idempotent: re-running is a cheap no-op because the WHERE clause
 * filters out rows that already have a non-NULL snapshot, so an
 * event recorded WITH a snapshot at write time is never overwritten
 * by the live (possibly newer) value.
 *
 * Returns the number of rows updated. Exported so a one-shot admin
 * script or a test harness can invoke it independently of bootstrap
 * — bootstrap calls it on first run for free.
 */
export async function backfillSharedViewEventSnapshots(): Promise<number> {
  // Task #439: stamp `snapshot_is_backfilled = true` in the same UPDATE
  // so the audit panel can render an "approximated" badge on rows
  // whose snapshot was reconstructed from the live chip rather than
  // captured at edit time. The flag is written here (alongside the
  // snapshot itself) — never inferred at read time — so the
  // distinction survives a re-run of the backfill: the WHERE clause
  // only matches rows whose snapshot is still NULL, so an earlier
  // event-time insert (which carries `snapshot_is_backfilled = false`
  // and a real snapshot) is never re-stamped.
  const res = await db.execute(sql`
    UPDATE webhook_shared_view_events e
    SET filters_snapshot = jsonb_build_object(
          'subSort',     v.sub_sort,
          'minMb',       v.min_mb,
          'minRows',     v.min_rows,
          'subUrlQuery', v.sub_url_query
        ),
        snapshot_is_backfilled = true
    FROM ${tableExpr()} v
    WHERE e.filters_snapshot IS NULL
      AND v.org_id = e.org_id
      AND v.name = e.view_name
      AND v.scope = 'org'
  `);
  // node-postgres surfaces affected rows on the underlying result as
  // `rowCount`; drizzle's typed wrapper hides it, so we cast through
  // unknown to read it without forcing the import of pg's QueryResult.
  const updated = Number(
    (res as unknown as { rowCount?: number | null }).rowCount ?? 0,
  );
  if (updated > 0) {
    console.log(
      `[PublicAPI] backfilled filters_snapshot on ${updated} legacy webhook_shared_view_events rows`,
    );
  }
  return updated;
}

export function getSavedViewsTable(): string { return TABLE; }
function tableExpr() { return sql.identifier(TABLE); }

export type SavedViewScope = "user" | "org";

export interface SavedView {
  name: string;
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
  scope: SavedViewScope;
}

export interface SavedViewWithAuthor extends SavedView {
  authorUserId: number;
  authorName: string | null;
  // Per-caller prefs for org-shared chips (Task #312). Always false on
  // personal chips — those are managed via the chip-row delete and the
  // Manage-views dialog instead.
  pinned: boolean;
  hidden: boolean;
  // Last-modified timestamp (ISO 8601) for the underlying row (Task #307).
  // Surfaced on the wire so each browser tab can compare its local copy
  // against the server's authoritative version on hydrate (preserving
  // unflushed in-flight edits) and so single-view upserts can opt into
  // optimistic concurrency control via `expectedUpdatedAt` and surface
  // a 409 instead of silently clobbering a teammate's concurrent save.
  updatedAt: string;
  // Number of OTHER admins in the same org who have hidden this shared
  // chip from their own chip row (Task #352). Aggregated over
  // `webhook_shared_view_prefs.hidden = true` and excludes the caller
  // themselves so an author who has also hidden their own chip doesn't
  // inflate the count. Always 0 for personal chips (no shared-prefs row
  // can exist for them). Returned alongside the rest of the saved-views
  // payload so the chip tooltip can render "N admins have hidden this"
  // without an extra round-trip; the frontend gates visibility to the
  // author or any org admin.
  hiddenByCount: number;
  // Up to the three most-recent hiders of this shared chip (Task #452),
  // pre-joined into the saved-views payload so the chip's hover
  // tooltip can render names inline without a per-chip drill-in
  // round-trip. Same access gate as the `/hiders` route: only the
  // chip's author or an org admin gets a non-empty array; every
  // other caller (including peer branch admins who CAN see the
  // aggregate `hiddenByCount`) gets an empty array. Always empty for
  // personal chips since they can't have prefs rows. Sorted
  // hiddenAt DESC so the freshest disengagement leads, matching the
  // popover's order; the caller's own user is excluded so the inline
  // names mirror the count exactly.
  hiddenBySample: SharedViewHider[];
  // Per-chip "notify me when admins hide this" toggle (Task #404).
  // Only meaningful for org-shared chips authored by the caller — for
  // every other row this is the column default (true) and the UI
  // hides the toggle. When false, the chip's author opts out of the
  // hide heads-up event the next time a peer admin hides this chip
  // from their own chip row. Echoed back on every saved-views read so
  // the chip controls can render the toggle without a separate round-
  // trip.
  notifyOnHide: boolean;
  // Caller's own current hide_reason for this shared chip (Task #972).
  // Only meaningful when `hidden` is true for the caller — for any
  // other row this is null (personal chips can't have a prefs row,
  // and shared chips the caller hasn't hidden themselves don't carry
  // a rationale they own). Surfaced on the wire so the Manage views
  // dialog's per-row "Edit reason" affordance can pre-fill the
  // textarea with the rationale already on file (admins typically
  // tweak rather than rewrite from scratch). Other admins' reasons
  // are NOT exposed here -- they continue to flow through the
  // existing `/hiders` drill-down so the per-author gate stays in
  // one place.
  hideReason: string | null;
}

// Mirrors the `SubSort` allow-list on the WebhookSubscriptions page:
// every column the Active subscriptions table can sort by must round-trip
// through normalize() so saving a chip while sorted by Branch or Events
// (Task #354) restores the same sort on apply. Stripping a value here
// would silently downgrade the chip to the default sort on the next
// save -> reload -> apply, hence the dedicated round-trip coverage in
// `webhook-saved-views-shared.integration.test.ts`.
const VALID_SORTS = new Set([
  "bytes_desc", "bytes_asc",
  "rows_desc", "rows_asc",
  "url_asc", "url_desc",
  "branch_asc", "branch_desc",
  "events_asc", "events_desc",
]);

const VALID_SCOPES = new Set<SavedViewScope>(["user", "org"]);

const sanitizeNumStr = (v: unknown): string => {
  if (typeof v !== "string" || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? v : "";
};

const sanitizeSort = (v: unknown): string | null =>
  typeof v === "string" && VALID_SORTS.has(v) ? v : null;

const sanitizeScope = (v: unknown): SavedViewScope =>
  typeof v === "string" && VALID_SCOPES.has(v as SavedViewScope)
    ? (v as SavedViewScope)
    : "user";

export function normalizeView(input: unknown): SavedView | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name || name.length > 60) return null;
  return {
    name,
    subSort: sanitizeSort(v.subSort),
    minMb: sanitizeNumStr(v.minMb),
    minRows: sanitizeNumStr(v.minRows),
    subUrlQuery: typeof v.subUrlQuery === "string" ? v.subUrlQuery.slice(0, 200) : "",
    scope: sanitizeScope(v.scope),
  };
}

/**
 * Returns the calling admin's personal views plus every org-shared view
 * published by any admin in the same org. Personal views render first
 * in the chip row (caller-owned `sort_order`), then shared views.
 */
export async function listSavedViews(
  orgId: number, userId: number,
  // Caller's session role (Task #452). Used to gate the per-row
  // `hidden_by_sample` join: org admins see the inline names for every
  // shared chip; everyone else only sees them for chips they authored
  // themselves. Optional so the small handful of internal callers
  // that don't have an HTTP-request role to hand (the
  // `StaleSavedViewError` fallback in `upsertSavedView`,
  // `replaceSavedViews`'s personal-chip refresh) can keep their
  // existing call sites — both paths surface samples that are either
  // empty (replace touches only personal chips) or already known to
  // the caller (the row whose stale-edit conflict triggered the
  // fallback is one the caller authored).
  opts?: { callerRole?: string },
): Promise<SavedViewWithAuthor[]> {
  await bootstrapSavedViews();
  const callerIsOrgAdmin =
    opts?.callerRole === "org_admin" || opts?.callerRole === "super_admin";
  // Caller-scoped prefs (Task #312) for org-shared chips: a left join
  // exposes the per-user `hidden` flag and `pinned_at` timestamp. The
  // ORDER BY puts pinned shared chips ahead of everything else (in the
  // order the caller arranged them — Task #319 added per-user
  // `pin_sort_order`), then personal chips, then unpinned shared
  // chips — matching the historical layout for unpinned rows.
  // Hidden chips stay in the response (with `hidden=true`) so the
  // Manage-views dialog can offer an "unhide" affordance; the chip
  // row in the UI filters them out.
  // `hidden_by_count` (Task #352) aggregates how many OTHER admins have
  // soft-suppressed this shared chip via `webhook_shared_view_prefs`.
  // We exclude the calling admin so an author who also hid their own
  // chip doesn't inflate the count they see in the tooltip. Computed
  // inside the SELECT (rather than via a GROUP BY join) so the row's
  // existing per-caller `hidden` column from the LEFT JOIN above is
  // unaffected. Personal chips never have shared-prefs rows, so the
  // CASE short-circuits to 0 to keep the subquery cost off the hot
  // path for orgs with mostly personal chips.
  // `hidden_by_sample` (Task #452) returns up to the 3 most-recent
  // hiders' names + timestamps so the chip tooltip can list them
  // inline, removing the click required by the older drill-in
  // popover for the common 1-3 hider case. Same author/org-admin
  // gate as the `/hiders` route: the JSON aggregation only runs for
  // rows the caller is authorised to see names for, and short-
  // circuits to '[]' otherwise. Limit 3 keeps the per-row subquery
  // bounded; the popover continues to fetch the full list lazily on
  // click for chips with more than 3 hiders.
  const rows = await db.execute(sql`
    SELECT v.name, v.sub_sort, v.min_mb, v.min_rows, v.sub_url_query,
           v.scope, v.user_id AS author_user_id,
           u.full_name AS author_name,
           v.sort_order, v.created_at, v.updated_at,
           v.notify_on_hide,
           p.pinned_at, p.pin_sort_order,
           COALESCE(p.hidden, false) AS hidden,
           -- Task #972: caller's own current hide rationale, surfaced
           -- so the Manage views dialog's Edit reason popover can
           -- pre-fill the textarea with what the admin previously
           -- wrote. Only meaningful when p.hidden is true; for every
           -- other row the LEFT JOIN yields NULL which we surface
           -- verbatim. Other admins rationales stay behind the
           -- /hiders drill-down gate -- this column exposes ONLY
           -- the calling admin's own row.
           p.hide_reason AS caller_hide_reason,
           CASE WHEN v.scope = 'org' THEN COALESCE((
             SELECT COUNT(*)::int
             FROM webhook_shared_view_prefs hp
             WHERE hp.org_id = v.org_id
               AND hp.name = v.name
               AND hp.hidden = true
               AND hp.user_id <> ${userId}
           ), 0) ELSE 0 END AS hidden_by_count,
           CASE
             WHEN v.scope = 'org'
                  AND (${callerIsOrgAdmin} OR v.user_id = ${userId})
             THEN COALESCE((
               SELECT json_agg(
                        json_build_object(
                          'userId', sub.user_id,
                          'name', sub.full_name,
                          'hiddenAt', sub.hidden_at
                        )
                        ORDER BY sub.hidden_at DESC, sub.user_id ASC
                      )
               FROM (
                 SELECT hp.user_id,
                        u2.full_name,
                        COALESCE(hp.hidden_at, hp.updated_at) AS hidden_at
                 FROM webhook_shared_view_prefs hp
                 LEFT JOIN auth_users u2 ON u2.id = hp.user_id
                 WHERE hp.org_id = v.org_id
                   AND hp.name = v.name
                   AND hp.hidden = true
                   AND hp.user_id <> ${userId}
                 ORDER BY COALESCE(hp.hidden_at, hp.updated_at) DESC,
                          hp.user_id ASC
                 LIMIT 3
               ) sub
             ), '[]'::json)
             ELSE '[]'::json
           END AS hidden_by_sample
    FROM ${tableExpr()} v
    LEFT JOIN auth_users u ON u.id = v.user_id
    LEFT JOIN webhook_shared_view_prefs p
      ON p.org_id = v.org_id
     AND p.user_id = ${userId}
     AND p.name = v.name
     AND v.scope = 'org'
    WHERE v.org_id = ${orgId}
      AND (v.user_id = ${userId} OR v.scope = 'org')
    ORDER BY
      CASE
        WHEN v.scope = 'org' AND p.pinned_at IS NOT NULL THEN 0
        WHEN v.scope = 'org' THEN 2
        ELSE 1
      END,
      -- Only let pin_sort_order / pinned_at influence ordering for chips
      -- that are actually pinned right now. Unpinned shared chips may
      -- carry a stale pin_sort_order from a previous pin (we leave it
      -- in place rather than nulling on unpin so re-pinning preserves
      -- intent), and we don't want that to leak into the unpinned
      -- bucket's canonical sort_order/created_at/name ordering.
      CASE WHEN p.pinned_at IS NOT NULL THEN p.pin_sort_order END ASC NULLS LAST,
      CASE WHEN p.pinned_at IS NOT NULL THEN p.pinned_at END ASC NULLS LAST,
      v.sort_order ASC, v.created_at ASC, v.name ASC
  `);
  const list = (rows as unknown as { rows: Array<{
    name: string; sub_sort: string | null; min_mb: string;
    min_rows: string; sub_url_query: string;
    scope: string; author_user_id: number; author_name: string | null;
    pinned_at: string | null; hidden: boolean | null;
    updated_at: string | Date | null;
    hidden_by_count: number | string | null;
    hidden_by_sample: unknown;
    notify_on_hide: boolean | null;
    caller_hide_reason: string | null;
  }> }).rows;
  return list.map((r) => ({
    name: r.name,
    subSort: r.sub_sort,
    minMb: r.min_mb ?? "",
    minRows: r.min_rows ?? "",
    subUrlQuery: r.sub_url_query ?? "",
    scope: (r.scope === "org" ? "org" : "user") as SavedViewScope,
    authorUserId: Number(r.author_user_id),
    authorName: r.author_name,
    pinned: r.scope === "org" && r.pinned_at != null,
    hidden: r.scope === "org" && r.hidden === true,
    updatedAt: toIsoString(r.updated_at),
    // Coerce defensively in case the driver hands back the COUNT as a
    // string for very large orgs (bigint promotion). Always 0 for
    // personal chips since the SELECT's CASE already short-circuits
    // them, but the Number() cast keeps the wire shape uniform.
    hiddenByCount: r.scope === "org" ? Number(r.hidden_by_count ?? 0) : 0,
    hiddenBySample: parseHidersSample(r.hidden_by_sample),
    // Default to true for legacy rows where the column was added by
    // ALTER TABLE (the column default covers fresh inserts; this
    // coalesce handles drivers that surface a missing column as null
    // on cached metadata).
    notifyOnHide: r.notify_on_hide !== false,
    // Task #972: only meaningful when the caller has hidden this
    // shared chip themselves. Empty strings collapse to null so the
    // wire shape mirrors the column's "no rationale" state and the
    // popover's "render only when present" check stays a single
    // truthy guard.
    hideReason:
      r.scope === "org"
        && r.hidden === true
        && typeof r.caller_hide_reason === "string"
        && r.caller_hide_reason.length > 0
        ? r.caller_hide_reason
        : null,
  }));
}

// Coerces whatever shape the driver hands back for the `hidden_by_sample`
// JSON aggregation (Task #452) into a typed `SharedViewHider[]`.
// node-postgres may return either a parsed array (when the JSON type
// parser is registered) or the raw string literal — we accept both
// and validate each entry's three fields rather than trust the shape
// blindly so a corrupt row can't crash a chip render. Anything
// non-conforming collapses to an empty array; the chip falls back to
// the count-only tooltip, matching the gracefulness the popover
// already shows for the same shape on `/hiders` errors.
function parseHidersSample(raw: unknown): SharedViewHider[] {
  if (raw === null || raw === undefined) return [];
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try { arr = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(arr)) return [];
  const out: SharedViewHider[] = [];
  for (const e of arr) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    const userId = Number(o.userId);
    if (!Number.isFinite(userId) || userId <= 0) continue;
    const name = typeof o.name === "string" ? o.name : null;
    const hiddenAt = toIsoString(
      typeof o.hiddenAt === "string" || o.hiddenAt instanceof Date
        ? (o.hiddenAt as string | Date)
        : null,
    );
    // The `hidden_by_sample` JSON aggregation (Task #452) predates the
    // `reason` field added in Task #451 and doesn't carry it, so the
    // popover shows the reason only when the dedicated `/hiders`
    // endpoint is opened. Default to null here to satisfy the typed
    // `SharedViewHider` contract without changing what the chip
    // renders inline.
    const reason = typeof o.reason === "string" && o.reason.length > 0
      ? o.reason
      : null;
    out.push({ userId, name, hiddenAt, reason });
  }
  return out;
}

// Coerce whatever shape the driver hands back for the JSONB
// `filters_snapshot` column (Task #359) into a typed
// SharedViewEventSnapshot, or null if the row predates the column /
// the value is corrupt. node-postgres may return either a pre-parsed
// object (when the JSONB type parser is registered) or the raw string
// literal — we accept both and validate the four expected fields
// rather than trust the shape blindly. Missing/typed-wrong fields
// collapse the whole snapshot to null so the UI can fall back to the
// live chip instead of rendering a half-broken diff.
function parseSnapshot(
  raw: SharedViewEventSnapshot | string | null | undefined,
): SharedViewEventSnapshot | null {
  if (raw === null || raw === undefined) return null;
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try { obj = JSON.parse(raw); } catch { return null; }
  }
  if (!obj || typeof obj !== "object") return null;
  const o = obj as Record<string, unknown>;
  const subSort = o.subSort;
  const minMb = o.minMb;
  const minRows = o.minRows;
  const subUrlQuery = o.subUrlQuery;
  if (subSort !== null && typeof subSort !== "string") return null;
  if (typeof minMb !== "string") return null;
  if (typeof minRows !== "string") return null;
  if (typeof subUrlQuery !== "string") return null;
  return { subSort, minMb, minRows, subUrlQuery };
}

// Coerces whatever shape the driver hands us for a TIMESTAMPTZ column
// into a stable ISO 8601 string. node-postgres can return either a
// `Date` (when types are parsed) or the raw text (when not). The
// updated_at watermark is the OCC token the client compares against on
// PUT, so it has to be byte-for-byte stable across reads or two reads
// of the same unchanged row would look like a conflict.
function toIsoString(v: string | Date | null | undefined): string {
  if (v == null) return new Date(0).toISOString();
  if (v instanceof Date) return v.toISOString();
  // String form from PG ("2026-04-24 12:34:56.789+00") — round-trip
  // through Date so the format matches the Date branch above.
  const d = new Date(v);
  if (Number.isFinite(d.getTime())) return d.toISOString();
  return new Date(0).toISOString();
}

// Drizzle-compatible executor: both `db` and a `tx` callback argument
// satisfy this minimal `.execute(sql)` shape, so the upsert helper
// works for the single-row route AND the bulk transaction path
// without forcing each caller to thread the full DB type through.
type SqlExecutor = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

/**
 * Build + execute the canonical "set my pref for one shared chip"
 * INSERT…ON CONFLICT against `webhook_shared_view_prefs`. Extracted
 * (Task #408) so the per-name route AND the new bulk-unhide route
 * share one source of truth for the column-by-column preserve/clear
 * semantics — particularly the Task #403 `hidden_at` clock that must
 * stamp on the transition into hidden=true, preserve across
 * idempotent re-saves, and clear on unhide. Caller is responsible
 * for first verifying the named view exists as an org-shared row;
 * this helper assumes that check has happened.
 *
 * `nextPinOrder` is only consulted when `pinned === true`; pass null
 * when pin state isn't being set, or when the bulk caller doesn't
 * touch pinning at all.
 */
async function executeSharedPrefUpsert(
  exec: SqlExecutor,
  args: {
    orgId: number; userId: number; name: string;
    pinned: boolean | undefined; hidden: boolean | undefined;
    nextPinOrder: number | null;
    // Task #451: optional one-line "why" the hider supplied. Only
    // meaningful on the hide=true transition; ignored when hidden is
    // undefined (pin/reorder writes leave the existing reason alone)
    // and explicitly cleared to NULL when hidden=false so a future
    // re-hide doesn't revive a stale rationale. `undefined` means
    // "caller didn't supply one" (skipped textarea) — we still write
    // NULL on a fresh hide so the column reflects the new
    // (no-reason) state rather than carrying over a previous run's
    // explanation. The route layer is responsible for trimming and
    // truncating to HIDE_REASON_MAX_LEN before calling in.
    hideReason?: string | null;
  },
): Promise<void> {
  const { orgId, userId, name, pinned, hidden, nextPinOrder, hideReason } = args;
  // Build the UPSERT column list dynamically so unspecified fields
  // keep their previous value on conflict (rather than being reset to
  // the table default).
  const pinnedSql = pinned === undefined
    ? sql`webhook_shared_view_prefs.pinned_at`
    : pinned
      ? sql`COALESCE(webhook_shared_view_prefs.pinned_at, NOW())`
      : sql`NULL`;
  const pinOrderSql = pinned === undefined
    ? sql`webhook_shared_view_prefs.pin_sort_order`
    : pinned
      ? sql`CASE
          WHEN webhook_shared_view_prefs.pinned_at IS NOT NULL
            THEN webhook_shared_view_prefs.pin_sort_order
          ELSE ${nextPinOrder}
        END`
      : sql`webhook_shared_view_prefs.pin_sort_order`;
  const hiddenSql = hidden === undefined
    ? sql`webhook_shared_view_prefs.hidden`
    : sql`${hidden}`;
  // Task #403: stamp `hidden_at` only on the *transition* into hidden
  // — COALESCE preserves the original hide-time on idempotent
  // hide=true writes (so re-saving the same prefs doesn't refresh the
  // "Hidden N days ago" clock), and a hide=false unhide clears it so
  // a future re-hide starts a new clock. Pin/reorder writes (hidden
  // === undefined) leave it untouched, which is the whole point.
  const hiddenAtSql = hidden === undefined
    ? sql`webhook_shared_view_prefs.hidden_at`
    : hidden
      ? sql`COALESCE(webhook_shared_view_prefs.hidden_at, NOW())`
      : sql`NULL`;
  // Task #451: hide_reason follows hidden's lead --
  //   - hidden === undefined  → preserve (pin/reorder writes never
  //     touch the rationale)
  //   - hidden === true       → write the supplied reason (or NULL if
  //     the hider skipped the textarea); a fresh hide always
  //     overwrites the previous run's value so the displayed reason
  //     reflects this hide, not a stale earlier one
  //   - hidden === false      → clear to NULL (unhide drops the
  //     rationale; future re-hide starts fresh)
  // The supplied reason is treated as a literal — the route layer is
  // the single chokepoint that trims + length-caps before this runs.
  const reasonValue: string | null =
    typeof hideReason === "string" && hideReason.length > 0
      ? hideReason
      : null;
  const hideReasonSql = hidden === undefined
    ? sql`webhook_shared_view_prefs.hide_reason`
    : hidden
      ? sql`${reasonValue}`
      : sql`NULL`;
  const insertPinnedAt = pinned === true ? sql`NOW()` : sql`NULL`;
  const insertPinOrder = pinned === true ? sql`${nextPinOrder}` : sql`NULL`;
  const insertHidden = hidden === true ? sql`true` : sql`false`;
  const insertHiddenAt = hidden === true ? sql`NOW()` : sql`NULL`;
  const insertHideReason = hidden === true ? sql`${reasonValue}` : sql`NULL`;
  await exec.execute(sql`
    INSERT INTO webhook_shared_view_prefs
      (org_id, user_id, name, hidden, pinned_at, pin_sort_order, hidden_at, hide_reason)
    VALUES
      (${orgId}, ${userId}, ${name}, ${insertHidden},
       ${insertPinnedAt}, ${insertPinOrder}, ${insertHiddenAt}, ${insertHideReason})
    ON CONFLICT (org_id, user_id, name) DO UPDATE SET
      pinned_at      = ${pinnedSql},
      pin_sort_order = ${pinOrderSql},
      hidden         = ${hiddenSql},
      hidden_at      = ${hiddenAtSql},
      hide_reason    = ${hideReasonSql},
      updated_at     = NOW()
  `);
}

/**
 * Update the calling admin's per-user prefs for an org-shared chip:
 * pinning it to the front of their personal chip row and/or hiding
 * it from view. `pinned`/`hidden` are independent — passing only one
 * leaves the other untouched. Returns false if the named view doesn't
 * exist as an org-shared row in the caller's org.
 */
export async function setSharedViewPref(opts: {
  orgId: number; userId: number; name: string;
  pinned?: boolean; hidden?: boolean;
  // Task #451: optional one-line "why" the hider supplied. Only
  // consulted on the hide=true path; pin-only and hide=false writes
  // ignore it (the upsert helper preserves or clears the column
  // accordingly). Caller passes the raw value; the route layer is the
  // single chokepoint that trims + length-caps.
  hideReason?: string | null;
}): Promise<boolean> {
  await bootstrapSavedViews();
  const { orgId, userId, name, pinned, hidden, hideReason } = opts;
  if (pinned === undefined && hidden === undefined && hideReason === undefined) {
    return true;
  }
  // Task #972: reason-only update path. When neither pin nor hide
  // state is being touched but the caller supplied a `hideReason`,
  // we update ONLY the rationale on the caller's existing prefs row
  // -- explicitly leaving `hidden` and `hidden_at` alone so the
  // drill-down's "Hidden N days ago" clock keeps reflecting the
  // original hide. We require an existing hidden=true row: writing
  // a rationale onto a chip the caller hasn't hidden would create a
  // ghost reason with no `hidden_at` to anchor it, and going through
  // the upsert helper's INSERT branch could spawn a hidden=false
  // prefs row carrying a rationale -- both states the rest of the
  // system doesn't expect. A 404-shaped `false` return matches the
  // existing route contract for "nothing to update on this caller's
  // row".
  if (pinned === undefined && hidden === undefined) {
    // Verify the named view still exists as an org-shared chip so a
    // typo or a teammate-unshare returns the same 404 as the regular
    // pin/hide path rather than a silent no-op.
    const exists = await db.execute(sql`
      SELECT 1 FROM ${tableExpr()}
      WHERE org_id = ${orgId} AND name = ${name} AND scope = 'org'
      LIMIT 1
    `);
    const existsRows = (exists as unknown as { rows: unknown[] }).rows;
    if (existsRows.length === 0) return false;
    const reasonValue: string | null =
      typeof hideReason === "string" && hideReason.length > 0
        ? hideReason
        : null;
    const upd = await db.execute(sql`
      UPDATE webhook_shared_view_prefs
      SET hide_reason = ${reasonValue}, updated_at = NOW()
      WHERE org_id = ${orgId}
        AND user_id = ${userId}
        AND name = ${name}
        AND hidden = true
    `);
    const updated = Number(
      (upd as unknown as { rowCount?: number | null }).rowCount ?? 0,
    );
    return updated > 0;
  }
  // Look up the shared chip and the caller's existing pref row in
  // the same round-trip so we can both:
  //   1. Verify the chip exists (a typo would otherwise create an
  //      orphan prefs row that never matches any chip), and
  //   2. Detect a hidden transition (false→true) for the heads-up
  //      notification (Task #404). We need both the prior `hidden`
  //      state AND the chip's author + opt-out flag to decide whether
  //      to emit; doing it pre-upsert keeps the trigger out of the
  //      ON CONFLICT path, which can't easily distinguish "newly
  //      hidden" from "re-hidden".
  const probe = await db.execute(sql`
    SELECT v.user_id AS author_user_id,
           v.notify_on_hide,
           COALESCE(p.hidden, false) AS prior_hidden
    FROM ${tableExpr()} v
    LEFT JOIN webhook_shared_view_prefs p
      ON p.org_id = v.org_id
     AND p.user_id = ${userId}
     AND p.name = v.name
    WHERE v.org_id = ${orgId} AND v.name = ${name} AND v.scope = 'org'
    LIMIT 1
  `);
  const probeRows = (probe as unknown as { rows: Array<{
    author_user_id: number;
    notify_on_hide: boolean | null;
    prior_hidden: boolean | null;
  }> }).rows;
  if (probeRows.length === 0) return false;
  const probeRow = probeRows[0]!;
  const authorUserId = Number(probeRow.author_user_id);
  const notifyOnHide = probeRow.notify_on_hide !== false;
  const wasHidden = probeRow.prior_hidden === true;
  // A "new hide" — fires the heads-up exactly once per false→true
  // edge and only when:
  //   - the actor is NOT the chip's author (no self-notify), and
  //   - the author has not opted out of this chip's notifications.
  // Re-hiding an already-hidden chip is silent so a refetch-driven
  // re-PUT (or a deliberate re-toggle in the UI) doesn't double-toast
  // the author.
  const shouldNotifyHide =
    hidden === true
    && !wasHidden
    && userId !== authorUserId
    && notifyOnHide;
  // Pinning a previously-unpinned chip (or a brand-new prefs row) gets
  // a fresh `pin_sort_order` at the end of the caller's pinned list,
  // so newly pinned chips slot in after existing pins instead of
  // jumping the queue. Re-pinning an already-pinned chip leaves both
  // pinned_at AND pin_sort_order alone — the COALESCE-style preserves
  // below handle that. Unpinning leaves the old pin_sort_order in
  // place; it's harmless (pinned_at is the bucket flag) and means the
  // chip lands back in the same slot if the admin re-pins later.
  let nextPinOrder: number | null = null;
  if (pinned === true) {
    const r = await db.execute(sql`
      SELECT COALESCE(MAX(pin_sort_order), -1) + 1 AS next
      FROM webhook_shared_view_prefs
      WHERE org_id = ${orgId} AND user_id = ${userId}
        AND pinned_at IS NOT NULL
    `);
    nextPinOrder = Number(
      ((r as unknown as { rows: Array<{ next: number }> }).rows[0]?.next) ?? 0,
    );
  }
  await executeSharedPrefUpsert(db, {
    orgId, userId, name, pinned, hidden, nextPinOrder, hideReason,
  });
  // Hide-heads-up event (Task #404). Recorded AFTER the upsert
  // commits so a failure to record the event can't roll back the
  // user-facing pref change. The event flows through the existing
  // shared-view-events SSE/poll pipeline but carries `targetUserId`
  // so the wire-level filtering directs it only to the chip's
  // author. We do this best-effort — if the event insert fails the
  // hide already applied and the author missing one heads-up is far
  // less bad than the hide silently failing with a 500.
  if (shouldNotifyHide) {
    try {
      await recordSharedViewEvent({
        orgId,
        actorUserId: userId,
        viewName: name,
        action: "hidden_by",
        targetUserId: authorUserId,
        hideReason:
          typeof hideReason === "string" && hideReason.length > 0
            ? hideReason
            : null,
      });
    } catch (e) {
      console.error(
        "[PublicAPI] failed to record hidden_by shared-view event:",
        e,
      );
    }
  }
  return true;
}

/**
 * Update a shared chip's "notify me when admins hide this" preference
 * (Task #404). Authors-only — the route layer enforces that the
 * caller is the chip's original author so a peer admin can't toggle
 * the author's notification settings on their behalf. Returns false
 * if the named view doesn't exist as an org-shared row in the
 * caller's org so the route can map it to a 404; throws no errors
 * otherwise.
 */
export async function setSharedViewNotifyOnHide(opts: {
  orgId: number; userId: number; name: string; notifyOnHide: boolean;
}): Promise<boolean> {
  await bootstrapSavedViews();
  const { orgId, userId, name, notifyOnHide } = opts;
  // Author-scoped UPDATE so a non-author caller silently no-ops at
  // the SQL layer too — defence in depth in case the route check is
  // ever loosened. RETURNING surfaces whether a row was actually
  // updated so the caller can distinguish "wrong author" from
  // "chip doesn't exist".
  const r = await db.execute(sql`
    UPDATE ${tableExpr()}
    SET notify_on_hide = ${notifyOnHide},
        updated_at = NOW()
    WHERE org_id = ${orgId}
      AND user_id = ${userId}
      AND name = ${name}
      AND scope = 'org'
    RETURNING name
  `);
  return ((r as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
}

/**
 * Task #461 — read the caller's user-level "notify on hide" default.
 * This is the value brand-new shared chips published by the caller
 * inherit at insert time. Returns TRUE for any (org, user) without a
 * row yet so existing behaviour (opt-in by default) is preserved for
 * admins who have never touched the new pane.
 */
export async function getNotifyOnHideDefault(
  orgId: number, userId: number,
): Promise<boolean> {
  await bootstrapSavedViews();
  const r = await db.execute(sql`
    SELECT notify_on_hide_default
    FROM webhook_user_view_prefs
    WHERE org_id = ${orgId} AND user_id = ${userId}
    LIMIT 1
  `);
  const row = (r as unknown as {
    rows: Array<{ notify_on_hide_default: boolean | null }>;
  }).rows[0];
  // Coalesce the column-default fallback to TRUE so a brand-new admin
  // who has never visited the bulk pane keeps the chip-level opt-in
  // they had pre-#461.
  return row ? row.notify_on_hide_default !== false : true;
}

/**
 * Task #461 — write the caller's user-level "notify on hide" default.
 * The bulk-toggle pane on the Webhook Subscriptions page POSTs here.
 * Idempotent UPSERT keyed on (org_id, user_id); does NOT touch any
 * existing chip row's per-chip preference — that's a separate bulk
 * action so admins can flip the default for FUTURE chips without
 * silently rewriting decisions they made per-chip on existing ones.
 */
export async function setNotifyOnHideDefault(opts: {
  orgId: number; userId: number; notifyOnHide: boolean;
}): Promise<void> {
  await bootstrapSavedViews();
  const { orgId, userId, notifyOnHide } = opts;
  await db.execute(sql`
    INSERT INTO webhook_user_view_prefs
      (org_id, user_id, notify_on_hide_default, updated_at)
    VALUES
      (${orgId}, ${userId}, ${notifyOnHide}, NOW())
    ON CONFLICT (org_id, user_id) DO UPDATE SET
      notify_on_hide_default = EXCLUDED.notify_on_hide_default,
      updated_at = NOW()
  `);
}

/**
 * Task #461 — bulk variant of `setSharedViewNotifyOnHide`. Flips the
 * per-chip preference for every named org-shared chip authored BY THE
 * CALLER in one transaction, so an author who publishes lots of
 * shared chips can opt many of them in/out without N round-trips.
 *
 * Author-only at the SQL layer too — the UPDATE is gated on
 * `user_id = ${userId}` (the chip's author) so even if the route gate
 * is ever loosened a non-author caller silently no-ops on chips that
 * don't belong to them. Names that don't resolve to an org-shared row
 * the caller authored fall into `skipped` rather than 404'ing the
 * whole batch — the most common cause is client/server skew where a
 * chip was unshared (or its author transferred) between the dialog
 * opening and the click.
 *
 * Empty `names` array is a deliberate no-op so the client doesn't
 * have to special-case "nothing selected" before firing.
 */
export interface SetSharedViewNotifyOnHideBulkResult {
  updated: string[];
  skipped: string[];
}
export async function setSharedViewNotifyOnHideBulk(opts: {
  orgId: number; userId: number; names: string[]; notifyOnHide: boolean;
}): Promise<SetSharedViewNotifyOnHideBulkResult> {
  await bootstrapSavedViews();
  const { orgId, userId, names, notifyOnHide } = opts;
  if (names.length === 0) return { updated: [], skipped: [] };
  // ARRAY[...]::text[] cast follows the same pattern
  // `setSharedViewPrefsBulk` uses above — drizzle's sql template
  // doesn't auto-convert a JS array into a PG array parameter, so we
  // build the literal explicitly with sql.join.
  const namesArray = sql`ARRAY[${sql.join(
    names.map((n) => sql`${n}`), sql`, `,
  )}]::text[]`;
  // Author-scoped UPDATE — RETURNING surfaces which names actually
  // matched a row owned by the caller so the route can split the
  // request into updated/skipped buckets.
  const r = await db.execute(sql`
    UPDATE ${tableExpr()}
    SET notify_on_hide = ${notifyOnHide},
        updated_at = NOW()
    WHERE org_id = ${orgId}
      AND user_id = ${userId}
      AND scope = 'org'
      AND name = ANY(${namesArray})
    RETURNING name
  `);
  const updatedSet = new Set(
    ((r as unknown as { rows: Array<{ name: string }> }).rows)
      .map((row) => row.name),
  );
  const updated: string[] = [];
  const skipped: string[] = [];
  for (const n of names) {
    if (updatedSet.has(n)) updated.push(n);
    else skipped.push(n);
  }
  return { updated, skipped };
}

/**
 * Bulk-set the `hidden` flag on every named org-shared chip the caller
 * cares about, in one transaction (Task #408). Used by the chip-row
 * "Unhide all" affordance so an admin who over-pruned can repopulate
 * their chip row in a single round-trip instead of N parallel PUTs —
 * each of which previously triggered its own DB write, query
 * invalidation, and saved-views re-list.
 *
 * Names that don't resolve to an org-shared row in the caller's org
 * are silently skipped (the most common cause is client/server skew
 * where the chip was unshared in another tab between the dialog
 * opening and the click). The set of skipped names is returned so
 * the caller can decide whether to surface a warning.
 *
 * Pinning is intentionally untouched — a previously-pinned-then-hidden
 * chip stays pinned after unhide, so the admin's prior intent
 * survives the bulk action.
 *
 * Task #615: when the bulk action is an UNHIDE (`hidden === false`),
 * we additionally snapshot the per-user (name, hidden_at) of every
 * chip the caller had actually hidden BEFORE applying the upsert,
 * and stage that snapshot under a one-shot `undoToken` so the chip-
 * row "Unhide all" toast can offer a recovery window. The token is
 * null when there was nothing to actually unhide (every requested
 * name was already visible) — the UI suppresses the Undo button in
 * that case rather than dangling one that would no-op. The HIDE
 * direction (`hidden === true`) is unchanged: it doesn't stage an
 * undo because the chip-row UX has no symmetric "Hide all" toast.
 */
export interface SetSharedViewPrefsBulkResult {
  updated: string[];
  skipped: string[];
  // Task #615: one-shot undo token + the prior hidden-chip snapshot.
  // Both null on the hide path AND on the unhide path when nothing
  // was actually hidden to begin with (so the UI never renders an
  // Undo button that would be a no-op). The snapshot is returned
  // alongside the token mainly for diagnostics / future callers — the
  // undo POST doesn't require it (the staging row carries the same
  // payload server-side).
  undoToken: string | null;
  prior: PriorHiddenSnapshot[];
}
interface PriorHiddenSnapshot {
  name: string;
  // Original `hidden_at` so undo can restore the SAME "Hidden N days
  // ago" clock the chip carried pre-unhide rather than re-stamping
  // NOW(). ISO-8601 string; null on the rare legacy row that never
  // recorded one (predates the column's backfill).
  hiddenAt: string | null;
  // Task #451: original `hide_reason` so undo restores the rationale
  // the hider typed alongside the hide rather than collapsing it to
  // NULL on the round-trip. Null on rows that never had one (the
  // hider skipped the textarea, or the row predates the column).
  hideReason: string | null;
}
export async function setSharedViewPrefsBulk(opts: {
  orgId: number; userId: number; names: string[]; hidden: boolean;
}): Promise<SetSharedViewPrefsBulkResult> {
  await bootstrapSavedViews();
  const { orgId, userId, names, hidden } = opts;
  if (names.length === 0) {
    return { updated: [], skipped: [], undoToken: null, prior: [] };
  }
  // Resolve which of the requested names actually exist as shared
  // chips in this org, in one query. Anything missing falls into the
  // `skipped` bucket so the route can decide whether to surface it;
  // the helper itself never 404s on a partially valid batch — that
  // would defeat the "all-or-nothing UI affordance" intent. The
  // ARRAY[...]::text[] cast follows the pattern used elsewhere in
  // this codebase (e.g. routes/ipd.ts) — drizzle's sql template does
  // not auto-convert a JS array into a PG array parameter, so we
  // build the literal explicitly with sql.join.
  const namesArray = sql`ARRAY[${sql.join(
    names.map((n) => sql`${n}`), sql`, `,
  )}]::text[]`;
  const existsRows = await db.execute(sql`
    SELECT name FROM ${tableExpr()}
    WHERE org_id = ${orgId} AND scope = 'org'
      AND name = ANY(${namesArray})
  `);
  const existing = new Set(
    ((existsRows as unknown as { rows: Array<{ name: string }> }).rows)
      .map((r) => r.name),
  );
  const updated: string[] = [];
  const skipped: string[] = [];
  for (const n of names) {
    if (existing.has(n)) updated.push(n);
    else skipped.push(n);
  }
  if (updated.length === 0) {
    return { updated, skipped, undoToken: null, prior: [] };
  }
  // One transaction covers every per-name upsert so the caller's
  // saved-views list either fully reflects the bulk change or stays
  // entirely on its prior state — no half-applied "some chips
  // unhidden" intermediate that would be confusing to debug. Task
  // #615: the prior-hidden snapshot AND the staging INSERT live in
  // the same transaction as the upserts so the undo affordance is
  // atomic with the unhide — if the staging INSERT fails for any
  // reason (DB hiccup, JSONB cast error) the entire bulk action
  // rolls back and the admin sees the request fail rather than a
  // half-applied state where the chips are unhidden but no undo
  // token was ever returned.
  let undoToken: string | null = null;
  let prior: PriorHiddenSnapshot[] = [];
  await db.transaction(async (tx) => {
    if (hidden === false) {
      // Snapshot the prior per-user hidden state for the chips we're
      // about to unhide. We deliberately filter to `hidden = true`
      // (not "every requested name") so the undo only ever restores
      // chips that were actually hidden before the bulk click — a
      // chip that was already visible should NOT become hidden by an
      // undo, since the bulk action didn't change its state in the
      // first place. Same `ARRAY[...]::text[]` pattern as the
      // existence probe above so drizzle binds the names correctly.
      const updatedArray = sql`ARRAY[${sql.join(
        updated.map((n) => sql`${n}`), sql`, `,
      )}]::text[]`;
      const priorRows = await tx.execute(sql`
        SELECT name, hidden_at, hide_reason
        FROM webhook_shared_view_prefs
        WHERE org_id = ${orgId} AND user_id = ${userId}
          AND name = ANY(${updatedArray})
          AND hidden = true
      `);
      prior = ((priorRows as unknown as {
        rows: Array<{
          name: string;
          hidden_at: unknown;
          // Task #451: snapshot the rationale alongside the timestamp
          // so the undo round-trip can restore the same drill-down
          // copy the author saw before the unhide. Plain string |
          // null — the column is TEXT and never JSON.
          hide_reason: string | null;
        }>;
      }).rows).map((r) => ({
        name: r.name,
        hiddenAt: hiddenAtToIsoOrNull(r.hidden_at),
        hideReason:
          typeof r.hide_reason === "string" && r.hide_reason.length > 0
            ? r.hide_reason
            : null,
      }));
    }
    for (const name of updated) {
      await executeSharedPrefUpsert(tx as unknown as SqlExecutor, {
        orgId, userId, name,
        // Bulk path only ever toggles `hidden`; `pinned` stays
        // untouched (undefined) so a previously-pinned-then-hidden
        // chip keeps its pin position after unhide.
        pinned: undefined, hidden, nextPinOrder: null,
      });
    }
    if (hidden === false && prior.length > 0) {
      // Cheap opportunistic sweep keeps the staging table bounded —
      // entries expire after UNHIDE_UNDO_WINDOW_MS regardless of
      // whether the admin ever POSTs the undo. Mirrors the
      // default-view undo flow's inline sweep (Task #495) so a clear
      // landing on the same connection sees a clean staging table.
      await tx.execute(sql`
        DELETE FROM webhook_shared_view_unhide_undo_staging
        WHERE expires_at <= NOW()
      `);
      undoToken = generateUnhideUndoToken();
      // Persist the staged snapshot so an API restart (or a routing
      // flip to a second instance) inside the undo window doesn't
      // invalidate the in-flight token. expires_at is computed
      // server-side via NOW() + interval so wall-clock skew between
      // API replicas can't shorten or extend the recovery window
      // from one process to another.
      await tx.execute(sql`
        INSERT INTO webhook_shared_view_unhide_undo_staging
          (token, org_id, user_id, payload, expires_at)
        VALUES
          (${undoToken}, ${orgId}, ${userId},
           ${JSON.stringify(prior)}::jsonb,
           NOW() + (${UNHIDE_UNDO_WINDOW_MS} || ' milliseconds')::interval)
      `);
    }
  });
  return { updated, skipped, undoToken, prior };
}

// Task #615: the wall-clock recovery window for the chip-row "Unhide
// all" undo token. Sized to comfortably cover the toast's countdown
// (UNDO_COUNTDOWN_SECONDS = 11s) and its auto-dismiss (12s) plus a
// small buffer for network jitter — admins shouldn't be able to click
// Undo on a button the server would reject with `undo_expired`. Same
// 15s budget the default-view undo flow uses (Task #495) so both
// recovery windows on this page feel identical.
const UNHIDE_UNDO_WINDOW_MS = 15_000;

// 18 random bytes → 24-char base64url token. Same shape as the
// default-view undo token so the wire format is consistent across
// recovery flows on this page; enough entropy to be unguessable for
// the short window the token lives, short enough to fit comfortably
// in a JSON body without ceremony.
function generateUnhideUndoToken(): string {
  return randomBytes(18).toString("base64url");
}

// pg returns timestamps as Date objects via node-postgres; some
// drivers/tests return ISO strings. Distinct from the file-local
// `toIsoString` above (which substitutes the epoch for null so the
// updated_at OCC watermark is byte-stable) — this variant preserves
// null because the snapshot we round-trip through JSONB has to
// faithfully represent legacy rows pre-Task #403 that can carry
// `hidden_at = NULL` even when `hidden = true`. Re-stamping NOW() on
// undo for those rows would silently advance the "Hidden N days ago"
// drill-down, so a null in == null out is intentional.
function hiddenAtToIsoOrNull(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(v as string);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/**
 * Task #615: companion to `setSharedViewPrefsBulk` on the unhide
 * path. Reverses a recent bulk-unhide by re-applying `hidden = true`
 * (and restoring the original `hidden_at` clock) on every chip in the
 * staged snapshot for the matching (orgId, userId, token) triple.
 *
 * Mirrors the default-view undo's three-way failure shape (Task #540)
 * so the toast can render copy that matches what actually happened
 * instead of conflating expiry, consumption, and cross-user replay
 * into one misleading "expired" line:
 *   - "expired"   — the staged row exists for this admin but its
 *                   `expires_at` has passed
 *   - "consumed"  — no row matches the token at all (already used in
 *                   another tab, or the token is bogus / typed by
 *                   hand). The client can't tell those apart and
 *                   shouldn't need to: both mean "the staging row is
 *                   really gone".
 *   - "not_yours" — a row matches the token but its `org_id` /
 *                   `user_id` don't match the caller (cross-user
 *                   replay). We deliberately do NOT consume the row
 *                   in this case so the rightful owner can still
 *                   claim it afterwards.
 *
 * Restoration preserves the original `hidden_at` so the chip's
 * "Hidden N days ago" indicator looks byte-identical to its pre-bulk
 * state — re-stamping NOW() would silently reset that clock, which
 * would surprise an admin who clicked Undo to "put things back" and
 * then watched the per-chip drill-down disagree. A chip the admin has
 * since manually re-hidden in another tab during the recovery window
 * is left untouched (the upsert's COALESCE-style preserve keeps the
 * existing `hidden_at`), so undo never overwrites a fresher state.
 */
export interface UndoSharedViewPrefsBulkSuccess {
  ok: true;
  restored: number;
}
export type UndoSharedViewPrefsBulkFailureReason =
  | "expired"
  | "consumed"
  | "not_yours";
export interface UndoSharedViewPrefsBulkFailure {
  ok: false;
  reason: UndoSharedViewPrefsBulkFailureReason;
}
export type UndoSharedViewPrefsBulkResult =
  | UndoSharedViewPrefsBulkSuccess
  | UndoSharedViewPrefsBulkFailure;

export async function undoSharedViewPrefsBulk(
  orgId: number, userId: number, token: string,
): Promise<UndoSharedViewPrefsBulkResult> {
  await bootstrapSavedViews();
  // Atomic claim-and-restore: the DELETE that consumes the staging
  // row AND the per-chip re-hide loop both run inside one
  // transaction, so a mid-loop failure (DB hiccup, JSONB cast error,
  // chip-existence probe failing) rolls back BOTH the consumption
  // and the partial restore — the admin sees the request fail and
  // the same token remains valid for a retry inside the recovery
  // window. Splitting them into two top-level statements (as the
  // first iteration of this code did) would mean a transient
  // restore error could quietly burn the token.
  const restored: { rows: string[] } = { rows: [] };
  const claim = await db.transaction(async (tx) => {
    // Atomic claim-and-delete in a single statement — gives us free
    // single-use semantics so a second concurrent undo with the
    // same token finds zero rows and falls through to the
    // disambiguation SELECT below. The WHERE clause enforces both
    // the per-user gate (org_id + user_id must match the JWT) and
    // the expiry check (expires_at > NOW()) so cross-user replays
    // AND expired tokens both miss the DELETE, but for different
    // reasons we disambiguate afterwards.
    const r = await tx.execute(sql`
      DELETE FROM webhook_shared_view_unhide_undo_staging
      WHERE token = ${token}
        AND org_id = ${orgId}
        AND user_id = ${userId}
        AND expires_at > NOW()
      RETURNING payload
    `);
    const claimed = (r as unknown as {
      rows: Array<{ payload: unknown }>;
    }).rows[0];
    if (!claimed) return null;
    // payload is a JSONB column — node-postgres parses it back into
    // a plain JS array of snapshot objects. The hiddenAt timestamps
    // round-trip through JSONB as ISO strings, which the per-row
    // INSERT below casts back into TIMESTAMPTZ. Defensive shape
    // check so a corrupted staging row can't crash the restore loop.
    const snapshots = (Array.isArray(claimed.payload)
      ? claimed.payload
      : []) as PriorHiddenSnapshot[];
    // Re-hide every chip in the snapshot. We run the per-row UPSERT
    // directly (rather than going through `executeSharedPrefUpsert`)
    // because the helper's hidden_at semantics stamp NOW() on the
    // false→true transition, but undo needs to restore the ORIGINAL
    // hidden_at so the "Hidden N days ago" drill-down looks
    // byte-identical to its pre-unhide state. Pinning is untouched.
    // A chip whose name no longer resolves to a shared row in this
    // org (deleted in another tab during the recovery window) is
    // silently skipped via the existence check rather than failing
    // the whole restore.
    for (const snap of snapshots) {
      const exists = await tx.execute(sql`
        SELECT 1 FROM ${tableExpr()}
        WHERE org_id = ${orgId} AND name = ${snap.name} AND scope = 'org'
        LIMIT 1
      `);
      const found =
        ((exists as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
      if (!found) continue;
      // hidden_at uses COALESCE on conflict so a chip the admin has
      // manually re-hidden in another tab during the recovery
      // window keeps its fresher hidden_at — undo only restores
      // chips it actually flips back to hidden, never overwrites a
      // hidden_at that's already in place.
      await tx.execute(sql`
        INSERT INTO webhook_shared_view_prefs
          (org_id, user_id, name, hidden, pinned_at, pin_sort_order,
           hidden_at, hide_reason)
        VALUES
          (${orgId}, ${userId}, ${snap.name}, true,
           NULL, NULL,
           ${snap.hiddenAt}::timestamptz,
           ${snap.hideReason})
        ON CONFLICT (org_id, user_id, name) DO UPDATE SET
          hidden     = true,
          hidden_at  = COALESCE(
            webhook_shared_view_prefs.hidden_at,
            EXCLUDED.hidden_at,
            NOW()
          ),
          -- Task #451: same COALESCE-keep-the-fresher-value rule as
          -- hidden_at -- a chip the admin manually re-hid in
          -- another tab (with a new rationale) during the undo
          -- window shouldn't have its fresh hide_reason clobbered
          -- by the snapshot's older one. Only restore the snapshot
          -- reason when the conflict row has nothing in the column.
          hide_reason = COALESCE(
            webhook_shared_view_prefs.hide_reason,
            EXCLUDED.hide_reason
          ),
          updated_at = NOW()
      `);
      restored.rows.push(snap.name);
    }
    return claimed;
  });
  if (!claim) {
    // One extra round-trip on the failure path is acceptable — the
    // success path (the only one an honest admin hits) is still a
    // single transaction. Look up the row by token alone (no
    // org/user filter) so we can tell "row exists but isn't yours"
    // apart from "row exists but past its expires_at" apart from
    // "no row at all".
    const probe = await db.execute(sql`
      SELECT org_id, user_id, expires_at <= NOW() AS is_expired
      FROM webhook_shared_view_unhide_undo_staging
      WHERE token = ${token}
      LIMIT 1
    `);
    const probeRow = (probe as unknown as { rows: Array<{
      org_id: number;
      user_id: number;
      is_expired: boolean;
    }> }).rows[0];
    if (!probeRow) return { ok: false, reason: "consumed" };
    if (probeRow.org_id !== orgId || probeRow.user_id !== userId) {
      // Ownership check runs before the expiry check: leaking
      // "this token belongs to someone else AND has expired" would
      // be marginally noisier than necessary, and the only honest
      // debug signal here is "you can't claim someone else's
      // token". Mirrors the default-view undo's failure ordering.
      return { ok: false, reason: "not_yours" };
    }
    return { ok: false, reason: "expired" };
  }
  return { ok: true, restored: restored.rows.length };
}

// Test-only hook for forcing the undo window closed without sleeping.
// Mirrors `_expireAllUndoEntriesForTest` on the default-view side so
// the integration test for the expired path can run without a real
// 15s wall-clock wait. Not part of the public service surface; the
// test imports it via the same module path.
export async function _expireAllSharedUnhideUndoEntriesForTest(): Promise<void> {
  await bootstrapSavedViews();
  await db.execute(sql`
    UPDATE webhook_shared_view_unhide_undo_staging
    SET expires_at = NOW() - interval '1 second'
  `);
}

/**
 * Bulk-update `pin_sort_order` for the caller's pinned shared chips.
 * `names` is the desired final order (index 0 first). Only rows that
 * exist as a pinned shared chip for the caller are touched — names
 * the caller never pinned (or that aren't shared chips at all) are
 * silently skipped, so the route can pass through whatever the client
 * sent without re-validating against the chip list.
 *
 * Names not present in the list keep their existing `pin_sort_order`,
 * which means they stay in their relative position among the unlisted
 * pins. The Manage views dialog always sends every currently-pinned
 * chip though, so this is mostly a safety net for client/server skew.
 */
export async function reorderPinnedSharedViews(opts: {
  orgId: number; userId: number; names: string[];
}): Promise<void> {
  await bootstrapSavedViews();
  const { orgId, userId, names } = opts;
  if (names.length === 0) return;
  await db.transaction(async (tx) => {
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      await tx.execute(sql`
        UPDATE webhook_shared_view_prefs
        SET pin_sort_order = ${i}, updated_at = NOW()
        WHERE org_id = ${orgId}
          AND user_id = ${userId}
          AND name = ${name}
          AND pinned_at IS NOT NULL
      `);
    }
  });
}

/**
 * Authorisation check for the "who hid this shared chip" drill-down
 * (Task #403). The aggregate `hiddenByCount` returned by
 * `listSavedViews` is shown to authors and org admins, so the
 * per-name list endpoint applies the same gate. `branch_admin` is
 * deliberately NOT in the org-admin set: a branch admin who didn't
 * author the chip can see the count exists in the tooltip (it's
 * folded into the saved-views payload everyone gets) but can't drill
 * into the names — that information is only meaningful to the people
 * who can actually act on it (the author who could rename / retire
 * the chip, and org admins overseeing the org).
 */
function canSeeSharedViewHiders(opts: {
  callerRole: string; callerUserId: number; authorUserId: number;
}): boolean {
  if (opts.callerRole === "org_admin" || opts.callerRole === "super_admin") {
    return true;
  }
  return opts.callerUserId === opts.authorUserId;
}

export type SharedViewHiderAuthFailure = "not_found" | "forbidden";

export interface SharedViewHider {
  userId: number;
  name: string | null;
  hiddenAt: string;
  // Task #451: optional one-line "why" the hider supplied at hide
  // time. Null when the hider skipped the textarea OR when the row
  // predates the column. Surfaced inline under the hider's name in
  // the chip's drill-down popover so the author can see WHY their
  // teammates disengaged, not just who.
  reason: string | null;
}

/**
 * List the OTHER admins in `orgId` who have soft-hidden the named
 * shared chip via `webhook_shared_view_prefs`. Excludes the caller
 * themselves so the list mirrors the `hiddenByCount` aggregate the
 * tooltip on the chip already shows — hovering "3 admins have hidden
 * this" and clicking through must not surface a fourth name (the
 * caller's own).
 *
 * The org filter on `webhook_shared_view_prefs` plus the existence
 * check on the underlying shared chip means names from other
 * tenants can never leak in: a chip named identically in a sibling
 * org doesn't satisfy the (org_id, name, scope='org') key on
 * `webhook_saved_views` for the caller's org, and even if it did,
 * the prefs LEFT JOIN is also keyed off the same org_id.
 *
 * Sorted hiddenAt DESC so the freshest disengagement floats to the
 * top of the popover — the most actionable signal for an author
 * deciding whether to retire or rename a chip.
 *
 * Returns `{ ok: false, reason: "not_found" }` when no shared chip
 * with that name exists in the caller's org (so the route layer can
 * 404 deterministically) and `{ ok: false, reason: "forbidden" }`
 * when the caller isn't authorised to drill in.
 */
export async function listSharedViewHiders(opts: {
  orgId: number;
  viewName: string;
  callerUserId: number;
  callerRole: string;
}): Promise<
  | { ok: true; hiders: SharedViewHider[] }
  | { ok: false; reason: SharedViewHiderAuthFailure }
> {
  await bootstrapSavedViews();
  const { orgId, viewName, callerUserId, callerRole } = opts;
  const authorUserId = await getSharedViewAuthor(orgId, viewName);
  if (authorUserId === null) return { ok: false, reason: "not_found" };
  if (!canSeeSharedViewHiders({ callerRole, callerUserId, authorUserId })) {
    return { ok: false, reason: "forbidden" };
  }
  const rows = await db.execute(sql`
    SELECT hp.user_id,
           COALESCE(hp.hidden_at, hp.updated_at) AS hidden_at,
           hp.hide_reason,
           u.full_name
    FROM webhook_shared_view_prefs hp
    LEFT JOIN auth_users u ON u.id = hp.user_id
    WHERE hp.org_id = ${orgId}
      AND hp.name = ${viewName}
      AND hp.hidden = true
      AND hp.user_id <> ${callerUserId}
    ORDER BY COALESCE(hp.hidden_at, hp.updated_at) DESC, hp.user_id ASC
  `);
  const list = (rows as unknown as { rows: Array<{
    user_id: number; hidden_at: string | Date | null; full_name: string | null;
    hide_reason: string | null;
  }> }).rows;
  const hiders: SharedViewHider[] = list.map((r) => ({
    userId: Number(r.user_id),
    name: r.full_name,
    // `hidden_at` is stamped only on the transition into hidden=true
    // (and preserved across idempotent re-saves), so subsequent
    // pin/reorder writes — which only touch updated_at — can't
    // shift the apparent age. COALESCE protects legacy rows whose
    // backfill somehow missed (defensive; bootstrap backfills them).
    hiddenAt: toIsoString(r.hidden_at),
    // Task #451: per-hider rationale captured at hide time. Empty
    // strings collapse to null so the popover's "render only when
    // present" check is a single truthy guard.
    reason:
      typeof r.hide_reason === "string" && r.hide_reason.length > 0
        ? r.hide_reason
        : null,
  }));
  return { ok: true, hiders };
}

export class DuplicateSharedViewNameError extends Error {
  constructor(public readonly name: string) {
    super(`shared_name_taken:${name}`);
  }
}

/**
 * Optimistic-concurrency conflict (Task #307). Raised by `upsertSavedView`
 * when the caller passes `expectedUpdatedAt` and the row's current
 * `updated_at` doesn't match — i.e. another tab/device already saved a
 * newer version of the same view since the caller hydrated. The route
 * layer maps this to HTTP 409 and returns `current` so the conflicting
 * tab can show "their version" and let the user re-apply if they want.
 */
export class StaleSavedViewError extends Error {
  constructor(
    public readonly name: string,
    public readonly current: SavedViewWithAuthor,
  ) {
    super(`stale_saved_view:${name}`);
  }
}

export async function upsertSavedView(opts: {
  orgId: number; userId: number; view: SavedView; sortOrder?: number;
  // Optional OCC token (Task #307). When provided, the upsert will
  // throw StaleSavedViewError if the existing row's updated_at does
  // not match. Omit (undefined) to keep the legacy last-write-wins
  // behaviour — used by the localStorage→server migration POST and
  // by brand-new view creation, neither of which has a prior
  // server-known updated_at to compare against.
  expectedUpdatedAt?: string;
}): Promise<SavedView> {
  await bootstrapSavedViews();
  const { orgId, userId, view, sortOrder, expectedUpdatedAt } = opts;

  // Optimistic-concurrency path (Task #307). When the caller hands us
  // an `expectedUpdatedAt` watermark we issue a SINGLE conditional
  // UPDATE that matches only when the row's current `updated_at` still
  // equals the token. Postgres serialises concurrent UPDATEs on the
  // same row at READ COMMITTED: the second writer's WHERE clause is
  // re-evaluated against the latest committed version of the row, so
  // two tabs that both read the same watermark and both try to save —
  // only one wins; the other matches 0 rows and we surface a typed
  // conflict instead of silently clobbering the first writer.
  //
  // The OCC path strictly performs an UPDATE (no INSERT). A token
  // implies the caller saw an existing row of the same (name, scope);
  // if the row is gone (deleted under us) or its watermark moved
  // (raced edit) we throw StaleSavedViewError. The legacy paths below
  // run only when no token was supplied — preserving back-compat for
  // the LS migration / Manage-views array shapes that have no token to
  // send, and for the very-first save of a brand-new view.
  if (expectedUpdatedAt !== undefined) {
    const explicitOrder = sortOrder !== undefined;
    // Watermark precision: Postgres timestamptz stores microseconds but
    // JS `Date.toISOString()` only yields millisecond precision, so the
    // server→client→server round-trip would otherwise lose the sub-ms
    // tail and the OCC equality check would falsely 409 on every save.
    // Two complementary tricks fix this:
    //   1. We store the new stamp at MILLISECOND precision via
    //      `date_trunc('milliseconds', …)` so the next round-trip is
    //      lossless (the value the client gets back is exactly the
    //      value the server has stored).
    //   2. We force the new stamp to be STRICTLY greater than the old
    //      stamp's millisecond value via `GREATEST(old + 1ms, NOW())`.
    //      Otherwise two writers committing within the same millisecond
    //      could produce identical truncated stamps and the second
    //      writer's WHERE would still match — silent overwrite.
    // Combined, the OCC token is always exactly comparable AND every
    // successful write strictly invalidates any token issued before it.
    let result: unknown;
    try {
      result = await db.execute(sql`
        UPDATE ${tableExpr()} SET
          sub_sort      = ${view.subSort},
          min_mb        = ${view.minMb},
          min_rows      = ${view.minRows},
          sub_url_query = ${view.subUrlQuery},
          updated_at    = GREATEST(
            date_trunc('milliseconds', updated_at) + interval '1 millisecond',
            date_trunc('milliseconds', clock_timestamp())
          )
          ${explicitOrder ? sql`, sort_order = ${sortOrder}` : sql``}
        WHERE org_id = ${orgId}
          AND name = ${view.name}
          AND scope = ${view.scope}
          ${view.scope === "user" ? sql`AND user_id = ${userId}` : sql``}
          AND date_trunc('milliseconds', updated_at)
              = date_trunc('milliseconds', ${expectedUpdatedAt}::timestamptz)
        RETURNING 1 AS ok
      `);
    } catch (e) {
      // The shared partial unique index can fire if a teammate
      // simultaneously promoted a personal view to shared with the same
      // name. Surface as the same shape the legacy path uses so the
      // route layer can map it to a friendly 409.
      if (/_org_shared_uidx/.test(String((e as Error).message))) {
        throw new DuplicateSharedViewNameError(view.name);
      }
      throw e;
    }
    const updated =
      ((result as { rows: unknown[] }).rows.length ?? 0) > 0;
    if (!updated) {
      // Watermark mismatch OR row deleted out from under us. Look up
      // the current authoritative state to hand back so the conflicting
      // tab can render a "here's what's there now" prompt without an
      // extra round-trip.
      const list = await listSavedViews(orgId, userId);
      const current = list.find(
        (v) => v.name === view.name && v.scope === view.scope,
      );
      throw new StaleSavedViewError(
        view.name,
        current ?? {
          ...view,
          authorUserId: userId,
          authorName: null,
          pinned: false,
          hidden: false,
          // Sentinel watermark — the row is gone, so there's no real
          // updatedAt to report. Distinct from any real timestamp the
          // server would ever produce.
          updatedAt: new Date(0).toISOString(),
          // Synthetic fallback for the "row is gone" branch (Task #352).
          // The aggregate would always be 0 anyway since the underlying
          // shared row is missing — no prefs row can outlive the chip
          // it points at.
          hiddenByCount: 0,
          // Same "row is gone" fallback for the inline hider sample
          // (Task #452). With no underlying chip there are no prefs
          // rows to sample from, and the conflicting tab will refresh
          // the saved-views list on the next render anyway.
          hiddenBySample: [],
          // Synthetic fallback for the deleted-row branch (Task #404).
          // True is the column default and the chip is gone anyway,
          // so this value never round-trips through any real opt-out
          // logic — it just keeps the wire shape uniform.
          notifyOnHide: true,
          // Task #972: synthetic fallback for the "row is gone"
          // branch -- with no underlying chip there's no caller-
          // owned rationale to surface either.
          hideReason: null,
        },
      );
    }
    return view;
  }

  // For org-shared views the row may be owned by a different admin
  // (any org admin can edit a shared view per the task spec). When the
  // caller is "editing" an existing shared view we must update the
  // original author's row in place rather than creating a duplicate
  // under the caller's user_id (which would also violate the partial
  // unique index on (org_id, name) WHERE scope='org').
  if (view.scope === "org") {
    const existing = await db.execute(sql`
      SELECT user_id, sort_order
      FROM ${tableExpr()}
      WHERE org_id = ${orgId} AND name = ${view.name} AND scope = 'org'
      LIMIT 1
    `);
    const existingRow =
      (existing as unknown as { rows: Array<{ user_id: number; sort_order: number }> })
        .rows[0];
    if (existingRow) {
      await db.execute(sql`
        UPDATE ${tableExpr()} SET
          sub_sort      = ${view.subSort},
          min_mb        = ${view.minMb},
          min_rows      = ${view.minRows},
          sub_url_query = ${view.subUrlQuery},
          updated_at    = NOW()
        WHERE org_id = ${orgId}
          AND user_id = ${Number(existingRow.user_id)}
          AND name = ${view.name}
      `);
      return view;
    }
    // Fresh shared view — but the caller may already have a personal
    // view of the same name. Promote that row to scope='org' rather
    // than fail on the (org_id, user_id, name) PK.
    const personal = await db.execute(sql`
      SELECT 1 FROM ${tableExpr()}
      WHERE org_id = ${orgId} AND user_id = ${userId} AND name = ${view.name}
      LIMIT 1
    `);
    const hasPersonal =
      ((personal as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
    if (hasPersonal) {
      // Task #461 — when an admin promotes a personal chip to shared
      // for the first time, seed `notify_on_hide` from their user-
      // level default so the new shared chip inherits the same
      // opt-in/opt-out preference future chips will. Without this,
      // promoting a long-lived personal row would silently keep the
      // ALTER TABLE column default (TRUE) regardless of whether the
      // author has flipped their default to OFF.
      const notifyDefault = await getNotifyOnHideDefault(orgId, userId);
      try {
        await db.execute(sql`
          UPDATE ${tableExpr()} SET
            sub_sort        = ${view.subSort},
            min_mb          = ${view.minMb},
            min_rows        = ${view.minRows},
            sub_url_query   = ${view.subUrlQuery},
            scope           = 'org',
            notify_on_hide  = ${notifyDefault},
            updated_at      = NOW()
          WHERE org_id = ${orgId} AND user_id = ${userId} AND name = ${view.name}
        `);
      } catch (e) {
        // Partial unique index violation = another shared view in the
        // org already owns this name (race with concurrent upsert).
        if (/_org_shared_uidx/.test(String((e as Error).message))) {
          throw new DuplicateSharedViewNameError(view.name);
        }
        throw e;
      }
      return view;
    }
    // Brand new — append to the caller's personal sort_order list.
    let nextOrder = sortOrder;
    if (nextOrder === undefined) {
      const r = await db.execute(sql`
        SELECT COALESCE(MAX(sort_order), -1) + 1 AS next
        FROM ${tableExpr()}
        WHERE org_id = ${orgId} AND user_id = ${userId}
      `);
      nextOrder = Number(((r as unknown as { rows: Array<{ next: number }> }).rows[0]?.next) ?? 0);
    }
    // Task #461 — honour the author's user-level "notify on hide"
    // default at insert time. Without this, every freshly-published
    // shared chip would fall through to the column default (TRUE)
    // regardless of whether the author had flipped their default to
    // OFF in the bulk pane.
    const notifyDefault = await getNotifyOnHideDefault(orgId, userId);
    try {
      await db.execute(sql`
        INSERT INTO ${tableExpr()}
          (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order, scope, notify_on_hide)
        VALUES
          (${orgId}, ${userId}, ${view.name}, ${view.subSort},
           ${view.minMb}, ${view.minRows}, ${view.subUrlQuery}, ${nextOrder}, 'org',
           ${notifyDefault})
      `);
    } catch (e) {
      if (/_org_shared_uidx/.test(String((e as Error).message))) {
        throw new DuplicateSharedViewNameError(view.name);
      }
      throw e;
    }
    return view;
  }

  // Personal view path — unchanged behaviour from Task #294. When
  // sortOrder is not provided, append to the end so newly-saved chips
  // show up after the admin's existing list.
  let nextOrder = sortOrder;
  if (nextOrder === undefined) {
    const r = await db.execute(sql`
      SELECT COALESCE(MAX(sort_order), -1) + 1 AS next
      FROM ${tableExpr()}
      WHERE org_id = ${orgId} AND user_id = ${userId}
    `);
    nextOrder = Number(((r as unknown as { rows: Array<{ next: number }> }).rows[0]?.next) ?? 0);
  }
  // On conflict we deliberately keep the existing sort_order unless the
  // caller passed `sortOrder` explicitly. Re-saving a chip from the
  // "Save view" dialog (single-view upsert) shouldn't yank it to the
  // end of the chip row — admins expect the chip to stay where they
  // last left it. The replace=true flow always passes sortOrder
  // explicitly so its ordering still wins.
  const explicitOrder = sortOrder !== undefined;
  await db.execute(sql`
    INSERT INTO ${tableExpr()}
      (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order, scope)
    VALUES
      (${orgId}, ${userId}, ${view.name}, ${view.subSort},
       ${view.minMb}, ${view.minRows}, ${view.subUrlQuery}, ${nextOrder}, 'user')
    ON CONFLICT (org_id, user_id, name) DO UPDATE SET
      sub_sort      = EXCLUDED.sub_sort,
      min_mb        = EXCLUDED.min_mb,
      min_rows      = EXCLUDED.min_rows,
      sub_url_query = EXCLUDED.sub_url_query,
      sort_order    = ${explicitOrder
        ? sql`EXCLUDED.sort_order`
        : sql`${tableExpr()}.sort_order`},
      scope         = 'user',
      updated_at    = NOW()
  `);
  return view;
}

// Task #614 — recovery window for the saved-view chip "Undo" toast.
// Matches `UNDO_TOAST_DISMISS_MS` in
// `components/ui/undo-countdown-action.tsx` so the visible "Expired"
// state on the toast lines up with the 410 the server starts
// returning. Kept intentionally short to bound the staging table
// size (one entry per (admin, delete) pair).
export const SAVED_VIEW_UNDO_WINDOW_MS = 12_000;

// 18 random bytes → 24-char base64url token. Same shape as the
// Default-view history clear undo token (Task #422) so the two
// recovery flows stay symmetric. Enough entropy to be unguessable
// for the short window it lives, short enough to fit comfortably in
// a JSON body without ceremony.
function generateSavedViewUndoToken(): string {
  return randomBytes(18).toString("base64url");
}

// Convert a Postgres timestamp (returned as a Date by node-postgres,
// or a string under some drivers/tests) into a stable ISO string so
// it round-trips cleanly through the JSONB staging payload and back
// into the re-INSERT on undo. Returns null for missing values; the
// caller passes that through to the timestamp columns which default
// to NOW() in that case.
function toIsoForUndo(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(v as string);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

interface SavedViewUserUndoSnapshot {
  scope: "user";
  userId: number;
  name: string;
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
  sortOrder: number;
  notifyOnHide: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

interface SavedViewSharedPrefSnapshot {
  userId: number;
  hidden: boolean;
  pinnedAt: string | null;
  pinSortOrder: number | null;
  hiddenAt: string | null;
  // Task #451: each per-user pref row may carry a one-line "why I
  // hid this" the cascade-undo needs to round-trip exactly so the
  // restored chip's drill-down looks byte-identical to its pre-
  // delete state. Null when the hider never typed one (or the row
  // wasn't hidden in the first place).
  hideReason: string | null;
  updatedAt: string | null;
}

interface SavedViewSharedUndoSnapshot {
  scope: "org";
  // Original AUTHOR of the shared chip — the one whose user_id is
  // stored on the `webhook_saved_views` row. Distinct from the
  // staging row's `user_id` column, which keys the undo to the
  // CALLER (the admin who clicked the X) so a leaked token can't be
  // replayed under a different session. The author is preserved in
  // the snapshot so the re-INSERT puts the row back under the
  // original author rather than re-attributing it to whoever
  // restored it.
  authorUserId: number;
  name: string;
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
  sortOrder: number;
  notifyOnHide: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  prefs: SavedViewSharedPrefSnapshot[];
}

type SavedViewUndoSnapshot =
  | SavedViewUserUndoSnapshot
  | SavedViewSharedUndoSnapshot;

export interface DeleteSavedViewResult {
  ok: boolean;
  // Task #614: short-lived one-shot token the client posts to
  // /saved-views/undo to restore the row. `null` when the DELETE
  // matched no row (the route returns 404 in that case and the UI
  // suppresses the Undo button).
  undoToken: string | null;
}

/**
 * Delete a personal view owned by the caller. Returns
 * `{ ok: false, undoToken: null }` if no matching row exists.
 *
 * Task #614 — a successful DELETE also stages a snapshot of the row
 * (filter values + sort_order + timestamps) under a one-shot
 * `undoToken` keyed to the caller, so the chip-row "Undo (Ns) →
 * Expired" toast on the WebhookSubscriptions page can replay the
 * delete by POSTing to /saved-views/undo. Mirrors the Default-view
 * history clear contract (Task #422). The staging row is per-user
 * (we re-validate orgId+userId on undo) and single-use (consumed on
 * the first successful undo) so a doubled click can't double-restore.
 */
export async function deleteSavedView(
  orgId: number, userId: number, name: string,
): Promise<DeleteSavedViewResult> {
  await bootstrapSavedViews();
  // Wrap the DELETE and the staging INSERT in a single transaction
  // so the wipe and the undo affordance are atomic. If the staging
  // INSERT fails for any reason (DB hiccup, JSONB cast error) the
  // DELETE rolls back too — the admin's chip stays alive instead
  // of a half-applied state where the row is gone but no undo
  // token was ever returned. Mirrors `clearDefaultViewHistory`.
  return await db.transaction(async (tx) => {
    const r = await tx.execute(sql`
      DELETE FROM ${tableExpr()}
      WHERE org_id = ${orgId} AND user_id = ${userId} AND name = ${name}
        AND scope = 'user'
      RETURNING name, sub_sort, min_mb, min_rows, sub_url_query,
                sort_order, notify_on_hide, created_at, updated_at
    `);
    const rows = (r as unknown as { rows: Array<{
      name: string;
      sub_sort: string | null;
      min_mb: string | null;
      min_rows: string | null;
      sub_url_query: string | null;
      sort_order: number;
      notify_on_hide: boolean;
      created_at: unknown;
      updated_at: unknown;
    }> }).rows;
    if (rows.length === 0) return { ok: false, undoToken: null };
    // Cheap opportunistic sweep keeps the staging table bounded —
    // entries expire after SAVED_VIEW_UNDO_WINDOW_MS regardless of
    // whether the admin ever POSTs the undo.
    await tx.execute(sql`
      DELETE FROM webhook_saved_view_undo_staging WHERE expires_at <= NOW()
    `);
    const undoToken = generateSavedViewUndoToken();
    const row = rows[0]!;
    const payload: SavedViewUserUndoSnapshot = {
      scope: "user",
      userId,
      name: row.name,
      subSort: row.sub_sort,
      minMb: row.min_mb ?? "",
      minRows: row.min_rows ?? "",
      subUrlQuery: row.sub_url_query ?? "",
      sortOrder: row.sort_order,
      notifyOnHide: row.notify_on_hide,
      createdAt: toIsoForUndo(row.created_at),
      updatedAt: toIsoForUndo(row.updated_at),
    };
    await tx.execute(sql`
      INSERT INTO webhook_saved_view_undo_staging
        (token, org_id, user_id, payload, expires_at)
      VALUES
        (${undoToken}, ${orgId}, ${userId},
         ${JSON.stringify(payload)}::jsonb,
         NOW() + (${SAVED_VIEW_UNDO_WINDOW_MS} || ' milliseconds')::interval)
    `);
    return { ok: true, undoToken };
  });
}

/**
 * Delete an org-shared view by name. Caller must already be authorised
 * at the route layer (org_admin/super_admin OR the original author).
 * Returns the original author's user_id and a snapshot of the row's
 * filters at the moment of deletion (Task #359 — so the audit event
 * can record what was there just before the delete), plus a one-shot
 * `undoToken` (Task #614) the caller can POST to /saved-views/undo to
 * restore the row + its per-user prefs within the recovery window.
 *
 * Returns `null` if no shared view with that name exists.
 */
export async function deleteSharedSavedView(
  orgId: number, name: string, callerUserId: number,
): Promise<
  | { userId: number; snapshot: SharedViewEventSnapshot; undoToken: string }
  | null
> {
  await bootstrapSavedViews();
  // Atomic delete + prefs cleanup + undo staging in a single
  // transaction. RETURNING the filter columns alongside the user id
  // gives us a single round-trip that's atomic with the delete
  // itself — no risk of capturing a snapshot a millisecond before
  // another tab edits the row, then deleting the (newer) state.
  return await db.transaction(async (tx) => {
    const r = await tx.execute(sql`
      DELETE FROM ${tableExpr()}
      WHERE org_id = ${orgId} AND name = ${name} AND scope = 'org'
      RETURNING user_id, sub_sort, min_mb, min_rows, sub_url_query,
                sort_order, notify_on_hide, created_at, updated_at
    `);
    const rows = (r as unknown as { rows: Array<{
      user_id: number;
      sub_sort: string | null;
      min_mb: string | null;
      min_rows: string | null;
      sub_url_query: string | null;
      sort_order: number;
      notify_on_hide: boolean;
      created_at: unknown;
      updated_at: unknown;
    }> }).rows;
    if (rows.length === 0) return null;
    // Capture the per-user pin/hide prefs that pointed at this
    // shared chip so an undo can put them back exactly as they were
    // — pinning, hide state, and pinned-order are admin-specific
    // muscle memory that would be painful to re-curate by hand.
    // RETURNING in one shot keeps the cleanup atomic with the
    // shared-row delete.
    const prefsResult = await tx.execute(sql`
      DELETE FROM webhook_shared_view_prefs
      WHERE org_id = ${orgId} AND name = ${name}
      RETURNING user_id, hidden, pinned_at, pin_sort_order,
                hidden_at, hide_reason, updated_at
    `);
    const prefRows = (prefsResult as unknown as { rows: Array<{
      user_id: number;
      hidden: boolean;
      pinned_at: unknown;
      pin_sort_order: number | null;
      hidden_at: unknown;
      // Task #451: cascade-undo round-trips the rationale alongside
      // hidden / hidden_at so a restored chip's drill-down reads
      // identical to its pre-delete state.
      hide_reason: string | null;
      updated_at: unknown;
    }> }).rows;
    // Opportunistic sweep, same reasoning as the personal-delete path.
    await tx.execute(sql`
      DELETE FROM webhook_saved_view_undo_staging WHERE expires_at <= NOW()
    `);
    const undoToken = generateSavedViewUndoToken();
    const row = rows[0]!;
    const payload: SavedViewSharedUndoSnapshot = {
      scope: "org",
      authorUserId: Number(row.user_id),
      name,
      subSort: row.sub_sort,
      minMb: row.min_mb ?? "",
      minRows: row.min_rows ?? "",
      subUrlQuery: row.sub_url_query ?? "",
      sortOrder: row.sort_order,
      notifyOnHide: row.notify_on_hide,
      createdAt: toIsoForUndo(row.created_at),
      updatedAt: toIsoForUndo(row.updated_at),
      prefs: prefRows.map((p) => ({
        userId: Number(p.user_id),
        hidden: p.hidden,
        pinnedAt: toIsoForUndo(p.pinned_at),
        pinSortOrder: p.pin_sort_order,
        hiddenAt: toIsoForUndo(p.hidden_at),
        // Task #451: capture the rationale verbatim — empty string
        // collapses to null so the restore INSERT writes NULL
        // (same shape the chip Hide popover sends when the admin
        // skipped the textarea).
        hideReason:
          typeof p.hide_reason === "string" && p.hide_reason.length > 0
            ? p.hide_reason
            : null,
        updatedAt: toIsoForUndo(p.updated_at),
      })),
    };
    // Stage under the CALLER's user_id (not the original author's)
    // so the undo gate matches the admin who clicked X — that's the
    // session that needs to replay the token. The original author
    // is preserved inside the payload so the re-INSERT puts the row
    // back under their name rather than re-attributing it.
    await tx.execute(sql`
      INSERT INTO webhook_saved_view_undo_staging
        (token, org_id, user_id, payload, expires_at)
      VALUES
        (${undoToken}, ${orgId}, ${callerUserId},
         ${JSON.stringify(payload)}::jsonb,
         NOW() + (${SAVED_VIEW_UNDO_WINDOW_MS} || ' milliseconds')::interval)
    `);
    return {
      userId: Number(row.user_id),
      snapshot: {
        subSort: row.sub_sort,
        minMb: row.min_mb ?? "",
        minRows: row.min_rows ?? "",
        subUrlQuery: row.sub_url_query ?? "",
      },
      undoToken,
    };
  });
}

/**
 * Task #614 — companion to `deleteSavedView` /
 * `deleteSharedSavedView`. Reverses a recent chip delete by re-
 * inserting the staged row (and, for shared chips, the per-user
 * pin/hide prefs that were cleaned up alongside it) for the
 * matching (orgId, callerUserId, token) triple.
 *
 * Re-insertion preserves the original `created_at` and `updated_at`
 * timestamps so the restored row looks byte-identical to what the
 * admin would have seen pre-delete. `sort_order` is restored too so
 * the chip lands back in the same slot in the chip row rather than
 * being appended to the end.
 *
 * Mirrors `undoClearDefaultViewHistory` (Task #422 / #540): the
 * failure path discriminates between three cases so the toast can
 * render copy that matches what actually happened, instead of
 * collapsing everything to "expired":
 *
 *   - "expired"    — a row for this token existed for the same admin
 *                    but its `expires_at` has passed
 *   - "consumed"   — no row matches the token at all (bogus token, or
 *                    already consumed by a previous successful undo)
 *   - "not_yours"  — a row matches the token but its org_id/user_id
 *                    don't match the caller (cross-user replay). We
 *                    deliberately do NOT consume the row in this case
 *                    so the rightful owner can still claim it.
 *   - "name_taken" — the staging row was valid but a chip with the
 *                    same (org_id, user_id, name) — or, for shared
 *                    chips, the same (org_id, name) — has been
 *                    re-created in the meantime. Surfaces the PK
 *                    conflict to the client so the admin gets an
 *                    honest "chip with this name already exists"
 *                    message instead of a 500. The staging row is
 *                    NOT consumed so a follow-up rename + retry
 *                    could in principle still work — though the
 *                    toast almost always expires before the admin
 *                    notices.
 */
export interface UndoDeleteSavedViewSuccess {
  ok: true;
  scope: "user" | "org";
  name: string;
}
export type UndoDeleteSavedViewFailureReason =
  | "expired"
  | "consumed"
  | "not_yours"
  | "name_taken";
export interface UndoDeleteSavedViewFailure {
  ok: false;
  reason: UndoDeleteSavedViewFailureReason;
}
export type UndoDeleteSavedViewResult =
  | UndoDeleteSavedViewSuccess
  | UndoDeleteSavedViewFailure;

export async function undoDeleteSavedView(
  orgId: number, callerUserId: number, token: string,
): Promise<UndoDeleteSavedViewResult> {
  await bootstrapSavedViews();
  // Probe the staging row first so a name-conflict on the re-INSERT
  // path doesn't have to consume-then-restore the staging row to
  // disambiguate. `expired` / `consumed` / `not_yours` are decided
  // up front; only when the row is genuinely claimable do we
  // attempt the transactional restore.
  const probe = await db.execute(sql`
    SELECT org_id, user_id, payload, expires_at <= NOW() AS is_expired
    FROM webhook_saved_view_undo_staging
    WHERE token = ${token}
    LIMIT 1
  `);
  const probeRow = (probe as unknown as { rows: Array<{
    org_id: number;
    user_id: number;
    payload: unknown;
    is_expired: boolean;
  }> }).rows[0];
  if (!probeRow) return { ok: false, reason: "consumed" };
  if (probeRow.org_id !== orgId || probeRow.user_id !== callerUserId) {
    // Ownership check runs before the expiry check, mirroring
    // `undoClearDefaultViewHistory` — leaking "this token belongs
    // to someone else AND has expired" would be marginally noisier
    // than necessary, and the only honest debug signal here is
    // "you can't claim someone else's token".
    return { ok: false, reason: "not_yours" };
  }
  if (probeRow.is_expired) return { ok: false, reason: "expired" };
  const snapshot = probeRow.payload as SavedViewUndoSnapshot;
  // Atomic claim-and-restore: re-INSERT the row(s) and DELETE the
  // staging entry in the same transaction. If the re-INSERT throws
  // a unique-violation (a chip with the same name has been re-
  // created in the meantime) the transaction rolls back, the
  // staging row stays intact, and we return `name_taken` so the
  // toast can render an honest reason.
  try {
    await db.transaction(async (tx) => {
      // Single-use semantics: a second concurrent undo with the
      // same token finds zero rows to delete (the WHERE matches no
      // row anymore) and falls through to the catch path below
      // when the INSERTs are skipped — but we want it to surface
      // as "consumed" instead. Atomic claim handles that: if we
      // can't delete the staging row inside the transaction (e.g.
      // a parallel undo already claimed it), we abort and return
      // `consumed`. The throw / catch flow below carries that out.
      const claim = await tx.execute(sql`
        DELETE FROM webhook_saved_view_undo_staging
        WHERE token = ${token}
          AND org_id = ${orgId}
          AND user_id = ${callerUserId}
          AND expires_at > NOW()
        RETURNING token
      `);
      const claimed = (claim as unknown as { rows: unknown[] }).rows.length > 0;
      if (!claimed) {
        // Another tab or replay raced us — surface as "consumed"
        // via a sentinel error code we catch below. Throwing
        // rolls back any (no-op) writes too.
        const err = new Error("undo_consumed_race") as Error & {
          undoSentinel?: string;
        };
        err.undoSentinel = "consumed";
        throw err;
      }
      if (snapshot.scope === "user") {
        await tx.execute(sql`
          INSERT INTO ${tableExpr()}
            (org_id, user_id, name, sub_sort, min_mb, min_rows,
             sub_url_query, sort_order, scope, notify_on_hide,
             created_at, updated_at)
          VALUES
            (${orgId}, ${snapshot.userId}, ${snapshot.name},
             ${snapshot.subSort}, ${snapshot.minMb}, ${snapshot.minRows},
             ${snapshot.subUrlQuery}, ${snapshot.sortOrder}, 'user',
             ${snapshot.notifyOnHide},
             COALESCE(${snapshot.createdAt}::timestamptz, NOW()),
             COALESCE(${snapshot.updatedAt}::timestamptz, NOW()))
        `);
      } else {
        await tx.execute(sql`
          INSERT INTO ${tableExpr()}
            (org_id, user_id, name, sub_sort, min_mb, min_rows,
             sub_url_query, sort_order, scope, notify_on_hide,
             created_at, updated_at)
          VALUES
            (${orgId}, ${snapshot.authorUserId}, ${snapshot.name},
             ${snapshot.subSort}, ${snapshot.minMb}, ${snapshot.minRows},
             ${snapshot.subUrlQuery}, ${snapshot.sortOrder}, 'org',
             ${snapshot.notifyOnHide},
             COALESCE(${snapshot.createdAt}::timestamptz, NOW()),
             COALESCE(${snapshot.updatedAt}::timestamptz, NOW()))
        `);
        for (const p of snapshot.prefs) {
          // Re-attach each per-user pref row exactly as it was so
          // pin order / hide state survives the round-trip. The
          // shared row's PK is (org_id, user_id, name) which means
          // a user-level pref keyed by the same (org_id, p.userId,
          // name) cannot already exist if the shared chip itself
          // didn't — the only way a stale pref could survive a
          // delete is the brief gap between the staging INSERT
          // landing and an out-of-band reseed, which we treat as a
          // genuine PK conflict and surface upstream.
          await tx.execute(sql`
            INSERT INTO webhook_shared_view_prefs
              (org_id, user_id, name, hidden, pinned_at,
               pin_sort_order, hidden_at, hide_reason, updated_at)
            VALUES
              (${orgId}, ${p.userId}, ${snapshot.name},
               ${p.hidden}, ${p.pinnedAt}::timestamptz,
               ${p.pinSortOrder}, ${p.hiddenAt}::timestamptz,
               ${p.hideReason},
               COALESCE(${p.updatedAt}::timestamptz, NOW()))
          `);
        }
      }
    });
  } catch (e: unknown) {
    const sentinel = (e as { undoSentinel?: string }).undoSentinel;
    if (sentinel === "consumed") {
      // Race with a parallel undo (or with the expiry sweeper). The
      // staging row is gone either way.
      return { ok: false, reason: "consumed" };
    }
    // Postgres unique-violation comes through as code "23505" on
    // the underlying pg error — surface as `name_taken` so the
    // toast can render the right copy. Drizzle wraps the original
    // error and bubbles the pg `code` up either directly on the
    // wrapper OR on `.cause` depending on the driver path, so we
    // probe both (matches the same fallback admin.ts uses
    // elsewhere in the repo for branch-code conflicts). Re-throw
    // anything else.
    const err = e as { code?: string; cause?: { code?: string } };
    const code = err.code ?? err.cause?.code;
    if (code === "23505") return { ok: false, reason: "name_taken" };
    throw e;
  }
  return {
    ok: true,
    scope: snapshot.scope,
    name: snapshot.name,
  };
}

// Test-only hook for forcing the saved-view undo window closed
// without sleeping 12 seconds. Mirrors `_expireAllUndoEntriesForTest`
// on the default-view side.
export async function _expireAllSavedViewUndoEntriesForTest(): Promise<void> {
  await bootstrapSavedViews();
  await db.execute(sql`
    UPDATE webhook_saved_view_undo_staging
    SET expires_at = NOW() - interval '1 second'
  `);
}

/**
 * Lookup the original author of an org-shared view. Used by the route
 * layer to decide whether a non-org-admin caller is allowed to edit
 * or delete it (the author always retains rights over their own
 * published view).
 */
export async function getSharedViewAuthor(
  orgId: number, name: string,
): Promise<number | null> {
  await bootstrapSavedViews();
  const r = await db.execute(sql`
    SELECT user_id FROM ${tableExpr()}
    WHERE org_id = ${orgId} AND name = ${name} AND scope = 'org'
    LIMIT 1
  `);
  const rows = (r as unknown as { rows: Array<{ user_id: number }> }).rows;
  if (rows.length === 0) return null;
  return Number(rows[0]!.user_id);
}

/**
 * Wholesale replacement of a user's PERSONAL saved views list. Used by
 * the "Manage views" dialog where the admin may have renamed and/or
 * reordered any number of chips at once: trying to compute a minimal
 * diff (rename vs delete vs reorder) gets fragile fast (especially with
 * swap-style renames like A→B and B→A), and the chip list is tiny, so
 * a clean delete-then-insert in a single transaction is the simplest
 * way to land a consistent end state.
 *
 * Org-shared views are deliberately untouched: they're managed via the
 * single-view upsert/delete endpoints (with the role checks they
 * require), and per-user reordering of shared chips isn't supported
 * — every admin sees them in the author's saved order.
 */
export class DuplicateSavedViewNameError extends Error {
  constructor(public readonly name: string) {
    super(`duplicate_name:${name}`);
  }
}

/**
 * Append a "shared view changed" event so other admins in the same
 * org are notified the next time their browser polls (or via realtime).
 * Looks up the actor's display name once at write-time so the read
 * path doesn't have to re-join auth_users every poll.
 */
export type SharedViewEventAction = "updated" | "deleted" | "hidden_by";

// Compact post-event snapshot of the four filter fields a shared view
// carries (Task #359). Persisted alongside the event so the audit
// panel can show "what changed in this row" and so an admin clicking
// Apply on an OLDER row restores THAT row's filters rather than the
// live chip's current state. `null` means the event predates the
// snapshot column (legacy rows) — the UI falls back to the live chip
// in that case.
export interface SharedViewEventSnapshot {
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
}

export interface SharedViewEvent {
  id: number;
  actorUserId: number;
  actorName: string | null;
  viewName: string;
  action: SharedViewEventAction;
  createdAt: string;
  // Optional / nullable on the wire — every fresh event written by
  // `recordSharedViewEvent` carries one, but historical rows (and any
  // future event that genuinely has no filter state to record) come
  // back as null so the client can degrade gracefully.
  snapshot: SharedViewEventSnapshot | null;
  // Provenance of `snapshot` (Task #439). True when the snapshot was
  // populated by the Task #435 backfill (i.e. copied from the live
  // shared view's CURRENT filters as a best-effort approximation —
  // the row pre-dates the per-event snapshot column and may have
  // drifted from the actual edit-time filters). False on event-time
  // inserts (the snapshot is the post-edit state captured at the
  // moment of the click — accurate to that historical edit) AND on
  // rows that have no snapshot at all (`snapshot === null`). The
  // audit panel uses this to flag backfilled rows so admins don't
  // mistakenly believe an old row faithfully restores the state at
  // the moment of that edit.
  snapshotIsBackfilled: boolean;
  // Task #941 — provenance refinement on top of #439. True when the
  // snapshot the client receives was NOT taken at event time AND was
  // NOT the live-chip approximation either, but was *inferred* by
  // walking neighbouring audit history (see
  // `inferEditTimeFiltersForBackfilledRows`): the most recent real
  // (event-time) snapshot for the same view that exists at or before
  // this row's id is substituted in, so the audit panel shows the
  // filter values that were actually live around the time of this
  // edit rather than the current live-chip values. When this flag is
  // true, `snapshotIsBackfilled` is ALWAYS surfaced as false — the
  // row has graduated from "approximated from live chip" to "inferred
  // from history" and the UI renders a different (less alarming)
  // badge. False on event-time inserts, on rows whose live-chip
  // backfill could not be improved on, and on snapshot-less rows.
  snapshotInferredFromHistory: boolean;
  // Optional addressee (Task #404). Non-null events are private
  // notifications routed to a single user — currently only the
  // chip-author "your shared chip was hidden by <admin>" heads-up.
  // Broadcast events (the existing edit/delete log entries) leave
  // this null so the audit history panel and the per-user toast
  // pipeline keep behaving exactly as before.
  targetUserId: number | null;
  // Hider's one-line rationale (Task #451) captured at the
  // moment of a `hidden_by` event. NULL on non-`hidden_by` rows and on
  // hidden_by rows where the hider skipped the textarea.
  hideReason: string | null;
  // Pre-rendered body line for the chip-author
  // hide-notification ("<name>: <reason>" or "<name>: no reason given"
  // when the hider skipped the textarea). Populated only for
  // `hidden_by` rows; NULL otherwise so non-notification consumers can
  // ignore the field.
  hideNotificationBody: string | null;
}

// Format a single hider entry for the chip-author hide-notification
// body: "<name>: <reason>" or "<name>: no reason given" when reason
// is null/empty.
export function renderHideNotificationLine(
  hider: { name: string | null; reason: string | null },
): string {
  const name = hider.name && hider.name.length > 0 ? hider.name : "Unknown user";
  const reason =
    typeof hider.reason === "string" && hider.reason.length > 0
      ? hider.reason
      : "no reason given";
  return `${name}: ${reason}`;
}

// Render the hide-notification body for one or more new hiders, one
// "<name>: <reason>" line each (or "<name>: no reason given").
export function renderHideNotificationBody(
  hiders: ReadonlyArray<{ name: string | null; reason: string | null }>,
): string {
  return hiders.map(renderHideNotificationLine).join("\n");
}

// ─── Shared-view event retention ─────────────────────────────────────
//
// `webhook_shared_view_events` is append-only: every shared-view edit
// or delete logs one row, and the events feed only ever reads the
// newest entries. Without a retention window the table grows
// unboundedly in busy orgs and the events query slows down. Mirrors
// the webhook delivery-body purger pattern: a small periodic job
// deletes rows older than the configured window, with a sensible
// default (30 days) and env overrides for both the window
// (`WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS`) and the scheduler
// interval (`WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS`).
export const DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS = 30;
export const DEFAULT_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

function clampRetentionDays(n: unknown): number {
  // Accept finite positive numbers only; everything else (NaN, 0,
  // negative, non-numeric strings) collapses to the default. Floored
  // because the SQL interval expects an integer-like value.
  const num = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS;
  return Math.floor(num);
}

function readSharedViewEventsRetentionDays(): number {
  const raw = process.env["WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS"];
  if (raw === undefined || raw === "") return DEFAULT_SHARED_VIEW_EVENTS_RETENTION_DAYS;
  return clampRetentionDays(raw);
}

/**
 * Delete shared-view events older than `retentionDays` (default 30).
 * Returns the number of rows removed and the resolved retention window
 * so callers and the scheduler log can report what was reclaimed.
 *
 * An explicit `retentionDays` argument is defensively clamped: zero,
 * negative, or non-finite values fall back to the default rather than
 * being interpolated into the SQL interval (which would either no-op
 * or, with `0`, wipe the entire table).
 */
export async function pruneOldSharedViewEvents(
  opts: { retentionDays?: number } = {},
): Promise<{ deleted: number; retentionDays: number }> {
  await bootstrapSavedViews();
  const retentionDays = opts.retentionDays !== undefined
    ? clampRetentionDays(opts.retentionDays)
    : readSharedViewEventsRetentionDays();
  const startedAt = Date.now();
  let deleted = 0;
  let success = true;
  let errorMsg: string | null = null;
  // Wrap the DELETE + state-row update in a single try so a
  // transient DB failure (lock timeout, transient error, …) is
  // surfaced as a failed tick in the rolling history rather than
  // silently swallowed (Task #428). Without this the chart would
  // simply skip a tick and admins wouldn't notice the prune had
  // stopped running until the table grew large enough to bite. The
  // state row is intentionally NOT updated on failure so
  // `last_purge_at` continues to reflect the last *successful*
  // prune (matches the delivery-body purger's behaviour).
  try {
    const r = await db.execute(sql`
      DELETE FROM webhook_shared_view_events
      WHERE created_at < NOW() - (${retentionDays} || ' days')::interval
      RETURNING id
    `);
    deleted = ((r as unknown as { rows: unknown[] }).rows.length ?? 0);
    // Persist the tick so the admin Webhooks UI can show "last ran X ago,
    // removed N rows" and surface a stall warning. Singleton row keyed
    // on id=1; updated only on a successful tick so the freshness
    // indicator survives restarts and reflects real progress.
    await db.execute(sql`
      INSERT INTO webhook_shared_view_events_purge_state
        (id, last_purge_at, last_purge_cleared, updated_at)
      VALUES (1, NOW(), ${deleted}, NOW())
      ON CONFLICT (id) DO UPDATE
        SET last_purge_at      = EXCLUDED.last_purge_at,
            last_purge_cleared = EXCLUDED.last_purge_cleared,
            updated_at         = EXCLUDED.updated_at
    `);
  } catch (e) {
    success = false;
    errorMsg = e instanceof Error ? e.message : String(e);
    // Long Postgres errors (full SQL, hints, etc) blow up the chart
    // tooltip and the history table without adding signal — keep the
    // first 500 chars, which is plenty for the message + line/column.
    if (errorMsg.length > 500) errorMsg = errorMsg.slice(0, 500) + "…";
    console.error("[PublicAPI] shared-view events prune failed:", e);
  }
  const durationMs = Date.now() - startedAt;
  // Append to the rolling tick history (Task #365) — including failed
  // ticks (Task #428) so admins can see a red bar in the chart and
  // the existing stale-purger alert can escalate when the most
  // recent tick errored. Wrapped in its own try/catch so a history
  // insert failure can't shadow the underlying prune outcome.
  // After insert we trim anything past the cap so the history table
  // stays bounded across long-running deployments.
  try {
    await db.execute(sql`
      INSERT INTO webhook_shared_view_events_purge_history
        (ran_at, cleared, duration_ms, success, error)
      VALUES (NOW(), ${deleted}, ${durationMs}, ${success}, ${errorMsg})
    `);
    await db.execute(sql`
      DELETE FROM webhook_shared_view_events_purge_history
      WHERE id IN (
        SELECT id FROM webhook_shared_view_events_purge_history
        ORDER BY id DESC
        OFFSET ${SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP}
      )
    `);
  } catch (e) {
    console.error("[PublicAPI] failed to record shared-view events purge tick history:", e);
  }
  // Task #513: in-app `tick_failed` admin alert that flips active on
  // the first failed tick and resolves on the next successful tick.
  // Best-effort: wrapped in its own try so an alerting failure can't
  // shadow the underlying prune outcome (re-thrown below). Runs
  // alongside `evaluatePurgerFailureAlert` (which is the threshold-
  // gated on-call pager) so admins see the failure immediately AND
  // on-call gets paged only when the streak is long enough to matter.
  // Mirrors the same wiring in `purgeOldDeliveryBodies` so the
  // notifier coverage is symmetric across both webhook purgers.
  try {
    await notifyPurgerTickOutcome({
      purgerKey: "shared_view_events",
      success,
      error: errorMsg,
    });
  } catch (e) {
    console.error("[PublicAPI] purger tick-outcome alert failed:", e);
  }
  // Task #500: out-of-band notification when the purger has been
  // failing repeatedly. Wrapped in its own try/catch so an alerting
  // hiccup (DB blip, slow Slack endpoint) can never propagate back
  // to the purge tick — the tick (success or failure) is the
  // authoritative outcome above. Awaited so test fakes can observe
  // the call without race conditions, but its failure is swallowed.
  try {
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
  } catch (e) {
    console.error("[PublicAPI] purger failure-alert evaluation failed:", e);
  }
  if (!success) {
    // Re-throw so the scheduler's `.catch` logs the failure and any
    // direct caller sees the real error. The history row has already
    // been written, so admins get the red bar even on this tick.
    throw new Error(errorMsg ?? "shared-view events prune failed");
  }
  return { deleted, retentionDays };
}

// How many recent shared-view-events prune ticks to retain. 200 ticks
// at the default 24h interval ≈ 6 months of trend history; matches
// `PURGE_RUNS_HISTORY_CAP` on the delivery-body side so the two
// trend charts in the admin UI keep a comparable window.
const SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP = 200;

/**
 * Streaming variant of `getSharedViewEventsPurgeHistory` for the admin
 * "Export CSV" download (Task #504). Mirrors
 * `streamDeliveryBodyPurgeHistory` on the delivery-body side so the
 * route handlers stay symmetrical and the chunked write pattern works
 * the same for both sub-cards. Pages newest-first by id so concurrent
 * inserts during a long export don't double-count or skip rows; the
 * optional [fromIso, toIso) window lets ops pull a quarterly capacity-
 * planning slice (e.g. last 90 days, or "Mar 1 – Mar 31") instead of
 * being capped by the chart's rolling 60-tick window.
 *
 * `success`/`error` are surfaced verbatim so the CSV mirrors the chart
 * tooltip — admins running an audit can see which ticks failed without
 * having to cross-reference the on-screen chart.
 */
export async function* streamSharedViewEventsPurgeHistory(opts: {
  fromIso?: string;
  toIso?: string;
  batchSize?: number;
}): AsyncGenerator<Array<{
  ranAt: string;
  cleared: number;
  durationMs: number;
  status: "ok" | "error";
  error: string | null;
}>> {
  await bootstrapSavedViews();
  const batchSize = Math.min(Math.max(Number(opts.batchSize) || 500, 1), 1000);
  const fromClause: SQL = opts.fromIso
    ? sql`AND ran_at >= ${opts.fromIso}::timestamptz`
    : sql``;
  const toClause: SQL = opts.toIso
    ? sql`AND ran_at < ${opts.toIso}::timestamptz`
    : sql``;
  let beforeId: string | null = null;
  // Same defensive cap as streamDeliveryBodyPurgeHistory — see the
  // matching comment there. The shared-view-events history table is
  // capped at SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP (200), so this is
  // pure belt-and-braces against a corrupt cursor or a future cap
  // increase.
  const MAX_BATCHES = 1000;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const cursorClause: SQL = beforeId !== null
      ? sql`AND id < ${beforeId}::bigint`
      : sql``;
    const r = await db.execute(sql`
      SELECT id, ran_at, cleared, duration_ms, success, error
      FROM webhook_shared_view_events_purge_history
      WHERE 1=1
        ${fromClause}
        ${toClause}
        ${cursorClause}
      ORDER BY id DESC
      LIMIT ${batchSize}
    `);
    const rows = (r as unknown as {
      rows: Array<{
        id: number | string;
        ran_at: string | Date;
        cleared: number | string;
        duration_ms: number | string;
        success: boolean | null;
        error: string | null;
      }>;
    }).rows;
    if (rows.length === 0) break;
    yield rows.map((row) => ({
      ranAt: row.ran_at instanceof Date
        ? row.ran_at.toISOString()
        : new Date(row.ran_at).toISOString(),
      cleared: Number(row.cleared ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      status: (row.success === false ? "error" : "ok") as "ok" | "error",
      error: row.error ?? null,
    }));
    if (rows.length < batchSize) break;
    beforeId = String(rows[rows.length - 1]!.id);
    if (i === MAX_BATCHES - 1) {
      console.error(
        `[SavedViews] streamSharedViewEventsPurgeHistory hit MAX_BATCHES=${MAX_BATCHES} `
          + `(lastBeforeId=${beforeId}); export was truncated.`,
      );
    }
  }
}

/**
 * Count companion to `streamSharedViewEventsPurgeHistory` for the
 * admin "≈ N ticks" preview next to the CSV export confirm button
 * (Task #510). Mirrors `countDeliveryBodyPurgeHistory` on the
 * delivery-body side so both export popovers consume the same shape.
 * Returns `cap` from the rolling table cap so the UI can render
 * "≈ 200 ticks (table capped)" without hard-coding the value.
 */
export async function countSharedViewEventsPurgeHistory(opts: {
  fromIso?: string;
  toIso?: string;
}): Promise<{ count: number; cap: number }> {
  await bootstrapSavedViews();
  const fromClause: SQL = opts.fromIso
    ? sql`AND ran_at >= ${opts.fromIso}::timestamptz`
    : sql``;
  const toClause: SQL = opts.toIso
    ? sql`AND ran_at < ${opts.toIso}::timestamptz`
    : sql``;
  const r = await db.execute(sql`
    SELECT COUNT(*)::bigint AS n
    FROM webhook_shared_view_events_purge_history
    WHERE 1=1
      ${fromClause}
      ${toClause}
  `);
  const rows = (r as unknown as { rows: Array<{ n: number | string }> }).rows;
  const count = Number(rows[0]?.n ?? 0);
  return { count, cap: SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP };
}

/**
 * Recent shared-view-events prune ticks for the admin Webhooks UI.
 * Ordered newest-first; the React side reverses so the time axis flows
 * left→right. Not org-scoped — the purger is a process-wide background
 * job, so the history reflects platform behaviour. Mirrors
 * `getDeliveryBodyPurgeHistory` so the two trend cards on the page
 * consume the same shape. `cap` is the configured retention ceiling
 * for this history table so the UI can show "showing N of cap" if it
 * ever wants to. There is no batch cap to surface (unlike the
 * delivery-body purger): the shared-view DELETE is unbounded, so any
 * "near cap" highlight on the frontend will simply be Infinity-gated
 * out — kept symmetrical so the chart component doesn't fork.
 */
export async function getSharedViewEventsPurgeHistory(
  opts: { limit?: number } = {},
): Promise<{
  runs: Array<{
    ranAt: string;
    cleared: number;
    durationMs: number;
    // Outcome of the tick (Task #428). "ok" for a successful prune,
    // "error" when the DELETE / state-row write threw. The
    // accompanying `error` carries the truncated message; null on
    // successful ticks and on legacy rows recorded before the
    // success/error columns were added.
    status: "ok" | "error";
    error: string | null;
  }>;
  cap: number;
  batchCap: number;
}> {
  await bootstrapSavedViews();
  const lim = Math.min(
    Math.max(Number(opts.limit) || SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP, 1),
    SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP,
  );
  const r = await db.execute(sql`
    SELECT ran_at, cleared, duration_ms, success, error
    FROM webhook_shared_view_events_purge_history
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
    cap: SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP,
    // No batch cap on the shared-view-events DELETE (it's unbounded
    // — there's no LIMIT on the prune SQL). Reported as 0 so the
    // frontend "near cap" gate (which compares against `batchCap > 0`)
    // simply never fires. Keeping the field present matches the
    // delivery-body history payload shape.
    batchCap: 0,
    runs: rows.map((row) => ({
      ranAt: row.ran_at instanceof Date
        ? row.ran_at.toISOString()
        : new Date(row.ran_at).toISOString(),
      cleared: Number(row.cleared ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      // Treat unknown/null as success so legacy rows recorded before
      // the success column was added don't render as a sea of red.
      status: row.success === false ? "error" : "ok",
      error: row.error ?? null,
    })),
  };
}

/**
 * Resolve the configured purger interval the same way
 * `startSharedViewEventsPurger` does, so the stats endpoint can expose
 * it for the admin UI's "ran X ago" / staleness warning.
 *
 * Task #651 — explicit `0` disarms the purger on this replica
 * (matches the filter-rescue purger's semantics added in Task #632);
 * anything else invalid (negative, fractional <1, NaN, non-numeric)
 * falls back to the default so a typo can't silently disable the
 * purger. Mirrors `readFilterRescuePurgeIntervalMs`.
 */
export function readSharedViewEventsPurgeIntervalMs(): number {
  const raw = process.env["WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS"];
  if (raw === undefined || raw === "") return DEFAULT_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS;
  const envIv = Number(raw);
  if (!Number.isFinite(envIv)) return DEFAULT_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS;
  if (envIv === 0) return 0;
  if (envIv < 1) return DEFAULT_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS;
  return Math.floor(envIv);
}

export function isSharedViewEventsPurgerDisarmed(): boolean {
  return readSharedViewEventsPurgeIntervalMs() === 0;
}

/**
 * Stats surface for the admin Webhooks UI: the configured retention
 * window for `webhook_shared_view_events`, when the purger last ran
 * (and how many rows it cleared that tick), the resolved purger
 * interval, and how many event rows are currently held for the
 * caller's org. Org-scoped on the row count so branch-admin tenants
 * see their own slice; the policy + last-tick fields are server-wide
 * since the purger itself is process-global. Mirrors
 * `getDeliveryBodyRetentionStats` so the two retention cards in the
 * admin UI present consistent numbers.
 */
export async function getSharedViewEventsRetentionStats(orgId: number): Promise<{
  retentionDays: number;
  purgeIntervalMs: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  totalEvents: number;
  oldestEventAt: string | null;
  // How long this API process has been up (Task #366). The admin UI
  // gates the "purger hasn't run since startup" stall warning on this
  // rather than the browser's `performance.now()`, which resets on
  // every tab navigation and so used to silently swallow the warning
  // for any admin who opened the page right after a server restart.
  processUptimeMs: number;
  // Outcome of the most recent prune tick (Task #428). Pulled from
  // the rolling history table, which records BOTH successful and
  // failed ticks (the singleton state row only advances on success
  // so `lastPurgeAt` alone can't distinguish a stalled purger from
  // a freshly errored one). When the latest tick errored, the admin
  // UI escalates the existing "purger may be stale" alert from amber
  // to red and surfaces the captured error message so admins can act
  // without diving into server logs. Null when no ticks have been
  // recorded yet.
  lastTickStatus: "ok" | "error" | null;
  lastTickAt: string | null;
  lastTickError: string | null;
  // Task #651: true when WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS=0
  // disarms the purger on this replica. Mirrors the filter-rescue
  // retention payload (Task #632) so the admin UI can render the
  // same "purger disarmed on this replica" indicator on this sub-card.
  purgerDisarmed: boolean;
}> {
  await bootstrapSavedViews();
  const retentionDays = readSharedViewEventsRetentionDays();
  const purgeIntervalMs = readSharedViewEventsPurgeIntervalMs();
  const purgerDisarmed = isSharedViewEventsPurgerDisarmed();

  // Org-scoped row count + oldest row so admins can spot when the
  // table is unexpectedly large or the oldest row is past the
  // configured retention window — both indicators that the purger
  // has stalled or isn't armed on this replica.
  const orgRes = await db.execute(sql`
    SELECT COUNT(*)::bigint AS total,
           MIN(created_at)  AS oldest
    FROM webhook_shared_view_events
    WHERE org_id = ${orgId}
  `);
  const orgRow = (orgRes as unknown as {
    rows: Array<{ total: string | number | null; oldest: string | Date | null }>;
  }).rows[0];
  const totalEvents = Number(orgRow?.total ?? 0);
  let oldestEventAt: string | null = null;
  if (orgRow?.oldest) {
    oldestEventAt = orgRow.oldest instanceof Date
      ? orgRow.oldest.toISOString()
      : new Date(orgRow.oldest).toISOString();
  }

  // Read the most recent purge tick from the singleton state row so
  // the figure survives restarts and is consistent across replicas.
  const stateRes = await db.execute(sql`
    SELECT last_purge_at, last_purge_cleared
    FROM webhook_shared_view_events_purge_state
    WHERE id = 1
  `);
  const stateRow = (stateRes as unknown as {
    rows: Array<{
      last_purge_at: string | Date | null;
      last_purge_cleared: number | string | null;
    }>;
  }).rows[0];
  let lastPurgeAt: string | null = null;
  if (stateRow?.last_purge_at) {
    lastPurgeAt = stateRow.last_purge_at instanceof Date
      ? stateRow.last_purge_at.toISOString()
      : new Date(stateRow.last_purge_at).toISOString();
  }
  const lastPurgeCleared = Number(stateRow?.last_purge_cleared ?? 0);

  // Task #428: read the most recent tick from the rolling history so
  // the UI can distinguish "purger ran, succeeded" from "purger ran,
  // errored" — the singleton state row only advances on a successful
  // tick, so a freshly-errored prune would otherwise look identical
  // to a stalled one. Treat unknown success as "ok" so legacy rows
  // recorded before the success column was added don't masquerade
  // as errors.
  const lastTickRes = await db.execute(sql`
    SELECT ran_at, success, error
    FROM webhook_shared_view_events_purge_history
    ORDER BY id DESC
    LIMIT 1
  `);
  const lastTickRow = (lastTickRes as unknown as {
    rows: Array<{
      ran_at: string | Date | null;
      success: boolean | null;
      error: string | null;
    }>;
  }).rows[0];
  let lastTickStatus: "ok" | "error" | null = null;
  let lastTickAt: string | null = null;
  let lastTickError: string | null = null;
  if (lastTickRow) {
    lastTickStatus = lastTickRow.success === false ? "error" : "ok";
    if (lastTickRow.ran_at) {
      lastTickAt = lastTickRow.ran_at instanceof Date
        ? lastTickRow.ran_at.toISOString()
        : new Date(lastTickRow.ran_at).toISOString();
    }
    lastTickError = lastTickRow.error ?? null;
  }

  return {
    retentionDays,
    purgeIntervalMs,
    lastPurgeAt,
    lastPurgeCleared,
    totalEvents,
    oldestEventAt,
    // Task #366: expose process uptime so the UI can gate the
    // "no tick recorded" stall banner on the API replica's lifetime
    // rather than the browser tab's. process.uptime() is in seconds.
    processUptimeMs: Math.round(process.uptime() * 1000),
    lastTickStatus,
    lastTickAt,
    lastTickError,
    purgerDisarmed,
  };
}

let sharedViewEventsPurgeTimer: NodeJS.Timeout | null = null;

/**
 * Start a periodic prune of `webhook_shared_view_events`. Runs once a
 * day by default; override via `WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS`.
 * Set that env var to `0` to disarm the purger on this replica
 * (Task #651, mirrors the filter-rescue purger's semantics from
 * Task #632). No-op if already running.
 */
export function startSharedViewEventsPurger(intervalMs?: number): void {
  if (sharedViewEventsPurgeTimer) return;
  const iv = intervalMs ?? readSharedViewEventsPurgeIntervalMs();
  const retentionDays = readSharedViewEventsRetentionDays();
  if (iv <= 0) {
    console.log(
      "[PublicAPI] shared-view events purger disarmed (WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS=0)",
    );
    return;
  }
  sharedViewEventsPurgeTimer = setInterval(() => {
    void pruneOldSharedViewEvents()
      .then((res) => {
        if (res.deleted > 0) {
          console.log(
            `[PublicAPI] shared-view events prune deleted ${res.deleted} rows older than ${res.retentionDays}d`,
          );
        }
      })
      .catch((e) => console.error("[PublicAPI] shared-view events prune error:", e));
  }, iv);
  if (typeof sharedViewEventsPurgeTimer.unref === "function") sharedViewEventsPurgeTimer.unref();
  console.log(
    `[PublicAPI] shared-view events purger armed (every ${iv}ms, retention ${retentionDays}d)`,
  );
}

export function stopSharedViewEventsPurger(): void {
  if (sharedViewEventsPurgeTimer) {
    clearInterval(sharedViewEventsPurgeTimer);
    sharedViewEventsPurgeTimer = null;
  }
}

export async function recordSharedViewEvent(opts: {
  orgId: number;
  actorUserId: number;
  viewName: string;
  action: SharedViewEventAction;
  // Post-event filter snapshot (Task #359). For "updated" pass the
  // post-edit values; for "deleted" pass the values just before
  // removal. Optional so legacy callers (and tests that only care
  // about the actor/view metadata) keep compiling — when omitted, the
  // event row stores NULL and the UI falls back to the live chip.
  snapshot?: SharedViewEventSnapshot | null;
  // Optional addressee (Task #404). When set, the event is a
  // targeted notification routed only to this user — the SSE
  // dispatch and the REST poll both filter on this so other admins
  // never see it. Used today by the "your shared chip was hidden"
  // heads-up so a peer admin's hide quietly notifies the chip's
  // author without spamming the rest of the org.
  targetUserId?: number | null;
  // Hider's rationale; only stored on `hidden_by` rows.
  // Route layer trims+caps before passing it through.
  hideReason?: string | null;
}): Promise<void> {
  await bootstrapSavedViews();
  const { orgId, actorUserId, viewName, action } = opts;
  const snapshot = opts.snapshot ?? null;
  const targetUserId =
    typeof opts.targetUserId === "number" && Number.isFinite(opts.targetUserId)
      ? opts.targetUserId
      : null;
  const hideReason: string | null =
    action === "hidden_by"
    && typeof opts.hideReason === "string"
    && opts.hideReason.length > 0
      ? opts.hideReason
      : null;
  const nameRow = await db.execute(sql`
    SELECT full_name FROM auth_users WHERE id = ${actorUserId} LIMIT 1
  `);
  const actorName =
    (nameRow as unknown as { rows: Array<{ full_name: string | null }> }).rows[0]?.full_name
      ?? null;
  // Stringify ourselves so the JSONB column receives a valid JSON
  // literal whether or not the underlying driver auto-marshals plain
  // objects. `null` is passed through unchanged so the column stores
  // SQL NULL on legacy / metadata-only callers.
  const snapshotJson = snapshot ? JSON.stringify(snapshot) : null;
  // Task #439: stamp `snapshot_is_backfilled = false` explicitly on
  // every event-time insert. The column has a FALSE default so an
  // omitted value would be safe, but writing it explicitly here keeps
  // the contract obvious at the call-site and means a future schema
  // change to the default can't silently flip new event-time inserts
  // to "approximated".
  const inserted = await db.execute(sql`
    INSERT INTO webhook_shared_view_events
      (org_id, actor_user_id, actor_name, view_name, action, filters_snapshot,
       target_user_id, snapshot_is_backfilled, hide_reason)
    VALUES
      (${orgId}, ${actorUserId}, ${actorName}, ${viewName}, ${action},
       ${snapshotJson}::jsonb, ${targetUserId}, false, ${hideReason})
    RETURNING id
  `);
  const eventId = Number(
    (inserted as unknown as { rows: Array<{ id: number }> }).rows[0]?.id ?? 0,
  );
  // Push the change onto the realtime channel so the WebhookSubscriptions
  // page can toast within seconds (Task #316). The SSE handler filters
  // by `orgId` and excludes the actor — same rules as the REST poll —
  // before forwarding to subscribed clients. The snapshot rides along
  // so the audit panel could in principle apply directly off the SSE
  // payload too; the current frontend re-fetches the events feed
  // first so this is purely informational on the wire. `targetUserId`
  // also rides along so the SSE handler can drop the event for every
  // subscriber except the addressee (Task #404).
  const eventPayload: SharedViewEventPayload = {
    orgId,
    actorUserId,
    actorName,
    viewName,
    action,
    eventId,
    snapshot,
    // Task #439: every event-time emit is by definition NOT
    // backfilled. Hard-coded here (rather than read from the row we
    // just inserted) so the SSE payload is consistent with the DB
    // write above without an extra round-trip.
    snapshotIsBackfilled: false,
    // Task #941: a freshly-recorded event is the post-edit state at
    // event time, so it has no need to be "inferred from history" —
    // the snapshot we ship IS the truth. Hard-coded false here
    // alongside `snapshotIsBackfilled` so SSE consumers see the same
    // shape as the REST poll for a brand-new event.
    snapshotInferredFromHistory: false,
    targetUserId,
    hideReason,
  };
  emitter.emitChange(SHARED_VIEW_EVENTS_CHANNEL, eventPayload);
  // Task #459: fan the same payload out across replicas via Redis
  // pub/sub so admins whose SSE stream lives on a different API
  // process also see the toast within ~1s instead of waiting for
  // the next 60s REST poll. No-op when REDIS_URL is unset (single-
  // process dev/tests). Self-publishes are filtered on receive by
  // `instanceId` so the originating replica never double-emits.
  publishSharedViewEvent(eventPayload);
}

/**
 * Apply an inbound shared-view edit/delete event published by ANOTHER
 * replica via the cross-process bus (Task #459). Re-emits the payload
 * onto the local realtime emitter so the SSE forwarder on this
 * replica picks it up exactly as if the event had been recorded
 * locally — same `orgId` / `actorUserId` / `targetUserId` filtering
 * applies, same toast renders. We deliberately do NOT republish here:
 * the bus subscriber is the receiver-side terminus, and the
 * publishing replica's `instanceId` filter already guarantees a
 * single hop.
 *
 * Exposed so the bus subscriber can be wired up at boot AND so a
 * test harness can drive the apply path without spinning up a real
 * Redis connection.
 */
export function applyRemoteSharedViewEvent(
  payload: SharedViewEventPayload,
): void {
  emitter.emitChange(SHARED_VIEW_EVENTS_CHANNEL, payload);
}

/**
 * Task #941 — reconstruct edit-time filters for rows whose snapshot
 * was set by the Task #435 backfill (i.e. copied from the live
 * shared view's CURRENT filters as a best-effort approximation).
 *
 * The Task #439 "Approximated" badge tells admins the snapshot they
 * see may have drifted from what was actually configured at the
 * moment of that edit, but it does not RECOVER the truer historical
 * state. For audit / compliance use, a closer approximation is the
 * most recent REAL (event-time) snapshot for the same view that
 * exists AT OR BEFORE the backfilled row's id — that is the post-
 * edit state captured the last time someone really clicked save,
 * which by definition was the live filter state going into the
 * backfilled edit.
 *
 * This helper:
 *
 *   1. Identifies view names that have at least one backfilled row
 *      in the page being returned.
 *   2. For each such view, looks up the most recent real snapshot in
 *      the org's history with `id < (oldest in-page id for that
 *      view)` — the seed for the chronological walk so an inferred
 *      value can land even when the only real ancestor is on a
 *      deeper page than the caller fetched.
 *   3. Walks the page rows in chronological (id ASC) order: real
 *      rows update the running `lastRealSnapshot` for their view,
 *      backfilled rows whose view has a known `lastRealSnapshot`
 *      have their snapshot replaced (and `snapshotIsBackfilled`
 *      flipped to false, `snapshotInferredFromHistory` flipped to
 *      true).
 *
 * Backfilled rows whose view has NO real snapshot anywhere in the
 * audit log (typically chips that were created before per-event
 * snapshots were a thing AND never edited since) are left untouched
 * — the "Approximated" badge stays on those rows, honestly
 * reflecting that the value cannot be recovered from history.
 *
 * Mutates the events array in place; returns the same reference for
 * call-site convenience. Idempotent and side-effect-free for inputs
 * that contain no backfilled rows: the early-return makes this a
 * cheap no-op for orgs whose audit log is fully real (i.e. that
 * never ran the Task #435 backfill or whose backfill found nothing
 * to update).
 */
async function inferEditTimeFiltersForBackfilledRows(
  orgId: number,
  events: SharedViewEvent[],
): Promise<void> {
  // Per view-name: the lowest in-page id that is backfilled. Used as
  // the upper bound for the seed query so we only fetch real
  // snapshots that genuinely PRECEDE every backfilled row we may need
  // to infer for in this page.
  const oldestBackfilledByView = new Map<string, number>();
  for (const ev of events) {
    if (ev.snapshotIsBackfilled === true && ev.snapshot !== null) {
      const cur = oldestBackfilledByView.get(ev.viewName);
      if (cur === undefined || ev.id < cur) {
        oldestBackfilledByView.set(ev.viewName, ev.id);
      }
    }
  }
  if (oldestBackfilledByView.size === 0) return;

  // Seed map: for each view with backfilled rows, the most recent
  // real snapshot in the org's history with id strictly less than the
  // oldest backfilled in-page id for that view. One round-trip per
  // view keeps the helper proportional to the number of distinct
  // affected views (typically 1–2 in a 50-row page) rather than the
  // number of rows.
  const seeds = new Map<string, SharedViewEventSnapshot>();
  for (const [viewName, oldestId] of oldestBackfilledByView) {
    const seedRow = await db.execute(sql`
      SELECT filters_snapshot
      FROM webhook_shared_view_events
      WHERE org_id = ${orgId}
        AND view_name = ${viewName}
        AND id < ${oldestId}
        AND filters_snapshot IS NOT NULL
        AND snapshot_is_backfilled = false
      ORDER BY id DESC
      LIMIT 1
    `);
    const list = (seedRow as unknown as {
      rows: Array<{ filters_snapshot: SharedViewEventSnapshot | string | null }>;
    }).rows;
    if (list.length === 0) continue;
    const parsed = parseSnapshot(list[0]!.filters_snapshot);
    if (parsed !== null) seeds.set(viewName, parsed);
  }

  // Walk the page in chronological order so a real snapshot inside
  // the page can also serve as the inferred value for a backfilled
  // row that happens to come AFTER it but BEFORE the next real one.
  // We don't reorder the caller's array — `chronological` is a
  // separate index list that points back into `events`.
  const chronological = events
    .map((_, i) => i)
    .sort((a, b) => events[a]!.id - events[b]!.id);
  const lastRealByView = new Map<string, SharedViewEventSnapshot>(seeds);
  for (const i of chronological) {
    const ev = events[i]!;
    if (ev.snapshot !== null && ev.snapshotIsBackfilled === false) {
      // Real (event-time) snapshot — advances the running state for
      // its view. Note: this also covers rows that have already been
      // promoted from "backfilled" to "inferred" inside the same
      // walk (we set `snapshotIsBackfilled = false` below), so a
      // chain of consecutive backfilled rows all inherit the same
      // seed value — which is what we want, because we have no
      // delta between them to advance the state with.
      lastRealByView.set(ev.viewName, ev.snapshot);
      continue;
    }
    if (ev.snapshotIsBackfilled === true && ev.snapshot !== null) {
      const inferred = lastRealByView.get(ev.viewName);
      if (inferred !== undefined) {
        events[i] = {
          ...ev,
          snapshot: inferred,
          snapshotIsBackfilled: false,
          snapshotInferredFromHistory: true,
        };
      }
      // No seed available for this view — the row stays "approximated"
      // (snapshotIsBackfilled remains true, snapshotInferredFromHistory
      // remains false) so the UI keeps the amber badge.
    }
  }
}

/**
 * Return shared-view events for the given org, strictly newer than the
 * given event id, optionally excluding events authored by the calling
 * admin (so the toast pipeline doesn't notify the actor about their own
 * change). Capped to a small limit because the frontend renders one
 * toast per row.
 *
 * We key the cursor off the event id (a SERIAL primary key) rather
 * than `created_at`, because the id watermark we return below is a
 * snapshot-consistent value the client can safely advance to without
 * skipping events. With a created_at cursor a row inserted between the
 * query and the response could fall through the cracks; with an id
 * cursor we just return `max(id)` from the actual rows we hand back so
 * the client never advances past a row it hasn't seen.
 *
 * `nextCursor` is the watermark to send back on the next poll:
 *   - When rows are returned: the highest id in the result.
 *   - When no rows are returned: the cursor the caller sent (so we
 *     don't move forward at all and any in-flight insert with a
 *     smaller id can still be picked up on a later poll).
 *
 * `oldestId` is the lowest id in the returned batch (or null when the
 * batch is empty). The history panel (Task #315) feeds this back as
 * `beforeId` to fetch the next page of older events — the toast poll
 * doesn't use it.
 *
 * `beforeId` is the inverse cursor used by the history panel for
 * paging backwards: when set, only events with `id < beforeId` are
 * returned. Combined with `excludeUserId === undefined` (omit from the
 * query string) the same endpoint serves both the per-actor toast
 * stream and the org-wide audit history without forking routes.
 */
export async function listSharedViewEvents(opts: {
  orgId: number;
  excludeUserId?: number;
  sinceId?: number;
  beforeId?: number;
  limit?: number;
  // Task #358 — optional filters for the audit history panel. The
  // toast/SSE pipeline omits all three so the existing exclude-actor +
  // sinceId-only behaviour is preserved; the panel adds them so admins
  // can scope a noisy list (e.g. "only Alex's deletes of 'Storage
  // rollup'"). All three compose with `beforeId` paging — the route
  // re-passes whichever filters were active so "Load older" walks the
  // same filtered slice rather than re-broadening the result set.
  actorUserId?: number;
  viewName?: string;
  action?: SharedViewEventAction;
  // Task #481 — optional date-range bounds for the audit history
  // panel. Inclusive on both ends: `afterCreatedAt` keeps rows whose
  // `created_at >= bound`, `beforeCreatedAt` keeps rows whose
  // `created_at <= bound`. The route layer constructs these from
  // the panel's `from` / `to` date pickers (start-of-day / end-of-day
  // in UTC) so admins can scope a CSV export to a quarterly review
  // window without post-processing the file in Excel. Either bound
  // can be set independently — `from` only ("everything since X"),
  // `to` only ("everything up to X"), or both ("the Q1 audit
  // window"). Composes with the existing actor / view-name / action
  // filters and with `beforeId` paging so "Load older" continues to
  // walk the same filtered slice.
  afterCreatedAt?: Date;
  beforeCreatedAt?: Date;
  // Task #404 — addressee filter. By default ONLY broadcast events
  // (target_user_id IS NULL) are returned, so the org-wide audit
  // history panel never sees the per-author "hidden_by" heads-ups.
  // The toast pipeline passes the caller's user id here so the
  // caller ALSO receives any heads-ups addressed specifically to
  // them. Other admins continue to be excluded from those rows.
  targetedFor?: number;
}): Promise<{
  events: SharedViewEvent[];
  nextCursor: number;
  oldestId: number | null;
}> {
  await bootstrapSavedViews();
  const { orgId, excludeUserId } = opts;
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const sinceId = Number.isFinite(opts.sinceId) && (opts.sinceId ?? 0) >= 0
    ? Number(opts.sinceId)
    : 0;
  const beforeId = Number.isFinite(opts.beforeId) && (opts.beforeId ?? 0) > 0
    ? Number(opts.beforeId)
    : null;
  // Fetch newest-first so when the table grows past `limit` rows the
  // most relevant (most recent) ones are returned. Sort the response
  // back to ascending so the frontend toasts in chronological order
  // — the history panel re-sorts client-side to render newest-first.
  const excludeSql = excludeUserId !== undefined && Number.isFinite(excludeUserId)
    ? sql`AND actor_user_id <> ${excludeUserId}`
    : sql``;
  const beforeSql = beforeId !== null
    ? sql`AND id < ${beforeId}`
    : sql``;
  // Targeted-event scoping (Task #404). Default: only broadcast rows
  // (target_user_id IS NULL). When `targetedFor` is set we OR-in
  // rows addressed to that exact user — so the toast poll for user U
  // returns broadcasts + U's heads-ups, while the org-wide history
  // panel (no targetedFor) keeps returning broadcasts only.
  const targetSql =
    opts.targetedFor !== undefined && Number.isFinite(opts.targetedFor)
      ? sql`AND (target_user_id IS NULL OR target_user_id = ${opts.targetedFor})`
      : sql`AND target_user_id IS NULL`;
  // Task #358 filter clauses. `actorUserId` is an exact id match (the
  // dropdown is populated from `listSharedViewEventActors` which
  // already returns the canonical id); `viewName` does a
  // case-insensitive substring match — admins type the chip name from
  // memory and shouldn't have to remember capitalisation. `%` and `_`
  // are escaped so a view literally named `100%_storage` doesn't act as
  // a LIKE wildcard. `action` is constrained to the two known values
  // so a spoofed `?action=DROP` query string can't widen the scope.
  const actorFilterSql =
    opts.actorUserId !== undefined && Number.isFinite(opts.actorUserId)
      ? sql`AND actor_user_id = ${opts.actorUserId}`
      : sql``;
  const trimmedViewName = (opts.viewName ?? "").trim();
  const viewFilterSql = trimmedViewName.length > 0
    ? sql`AND view_name ILIKE ${
        "%"
        + trimmedViewName.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")
        + "%"
      } ESCAPE '\\'`
    : sql``;
  const actionFilterSql =
    opts.action === "updated"
    || opts.action === "deleted"
    || opts.action === "hidden_by"
      ? sql`AND action = ${opts.action}`
      : sql``;
  // Task #481 — date-range bounds. We only inject the clause when the
  // caller supplied a real `Date` whose timestamp is finite; the route
  // layer is responsible for rejecting unparseable input upstream so
  // a malformed `?afterCreatedAt=foo` degrades to "no date filter"
  // rather than erroring the whole panel.
  const afterFilterSql =
    opts.afterCreatedAt instanceof Date && Number.isFinite(opts.afterCreatedAt.getTime())
      ? sql`AND created_at >= ${opts.afterCreatedAt.toISOString()}`
      : sql``;
  const beforeFilterSql =
    opts.beforeCreatedAt instanceof Date && Number.isFinite(opts.beforeCreatedAt.getTime())
      ? sql`AND created_at <= ${opts.beforeCreatedAt.toISOString()}`
      : sql``;
  const rows = await db.execute(sql`
    SELECT id, actor_user_id, actor_name, view_name, action, created_at,
           filters_snapshot, target_user_id, snapshot_is_backfilled,
           hide_reason
    FROM webhook_shared_view_events
    WHERE org_id = ${orgId}
      ${excludeSql}
      AND id > ${sinceId}
      ${beforeSql}
      ${targetSql}
      ${actorFilterSql}
      ${viewFilterSql}
      ${actionFilterSql}
      ${afterFilterSql}
      ${beforeFilterSql}
    ORDER BY id DESC
    LIMIT ${limit}
  `);
  const list = (rows as unknown as { rows: Array<{
    id: number; actor_user_id: number; actor_name: string | null;
    view_name: string; action: string; created_at: string | Date;
    filters_snapshot: SharedViewEventSnapshot | string | null;
    target_user_id: number | null;
    snapshot_is_backfilled: boolean | null;
    hide_reason: string | null;
  }> }).rows;
  const events = list
    .map((r) => {
      // Task #439: only the parsed snapshot can be "approximated"; if
      // the snapshot collapsed to null (legacy row with no snapshot,
      // or a corrupt jsonb literal that didn't parse) the flag has
      // nothing to qualify and we surface false uniformly so the UI
      // doesn't render an "approximated" badge on a row that has no
      // summary line in the first place.
      const parsedSnapshot = parseSnapshot(r.filters_snapshot);
      const hideReason =
        typeof r.hide_reason === "string" && r.hide_reason.length > 0
          ? r.hide_reason
          : null;
      const hideNotificationBody =
        r.action === "hidden_by"
          ? renderHideNotificationLine({ name: r.actor_name, reason: hideReason })
          : null;
      return {
        id: Number(r.id),
        actorUserId: Number(r.actor_user_id),
        actorName: r.actor_name,
        viewName: r.view_name,
        action: (
          r.action === "deleted"
            ? "deleted"
            : r.action === "hidden_by"
              ? "hidden_by"
              : "updated"
        ) as SharedViewEventAction,
        createdAt: r.created_at instanceof Date
          ? r.created_at.toISOString()
          : String(r.created_at),
        // The driver may return JSONB pre-parsed (object) or as a raw
        // string depending on configuration; normalise to a plain object
        // so wire shape is stable. Anything that doesn't parse cleanly
        // collapses to null — same fallback contract as legacy rows.
        snapshot: parsedSnapshot,
        snapshotIsBackfilled:
          parsedSnapshot !== null && r.snapshot_is_backfilled === true,
        // Task #941: defaults to false here on the row-shape side; the
        // history-walk pass below promotes individual rows to true
        // when it can substitute in a real (event-time) snapshot.
        snapshotInferredFromHistory: false,
        targetUserId: r.target_user_id != null ? Number(r.target_user_id) : null,
        // hider's rationale (Task #451). Only populated on
        // `hidden_by` rows by construction.
        hideReason,
        hideNotificationBody,
      };
    })
    .sort((a, b) => a.id - b.id);
  // Task #941 — best-effort recovery of edit-time filters for rows
  // whose snapshot was set by the Task #435 backfill. Mutates `events`
  // in place; rows whose view has no real ancestor stay backfilled and
  // the UI keeps the "Approximated" badge on them.
  await inferEditTimeFiltersForBackfilledRows(orgId, events);
  const nextCursor = events.length > 0
    ? events[events.length - 1]!.id
    : sinceId;
  const oldestId = events.length > 0 ? events[0]!.id : null;
  return { events, nextCursor, oldestId };
}

/**
 * Streaming variant of `listSharedViewEvents` for CSV export
 * (Task #416). The JSON list endpoint caps `limit` at 100 because
 * the audit panel only ever renders one screen at a time, but the
 * CSV export needs every event that matches the active filters —
 * not just the visible page — and a busy org could easily have
 * thousands of rows inside the retention window. Yielding in
 * batches (default 500, capped at 1000) keeps the table scan
 * incremental and lets the route flush rows to the response
 * stream as it goes, so memory stays bounded regardless of how
 * many events the filter set matches.
 *
 * Uses the same WHERE-clause shape as `listSharedViewEvents`
 * (excludeUserId, actorUserId, viewName, action, targetedFor) so
 * the CSV reflects the same scope an admin sees in the panel; an
 * empty match yields zero batches and the route writes a
 * header-only CSV.
 *
 * Pagination uses `id < beforeId` rather than OFFSET so each
 * batch is a single index seek and the iterator is unaffected by
 * concurrent inserts (a brand-new event landing mid-export simply
 * stays out of the snapshot — newer than the highest id we've
 * already walked past).
 */
export async function* streamSharedViewEvents(opts: {
  orgId: number;
  excludeUserId?: number;
  actorUserId?: number;
  viewName?: string;
  action?: SharedViewEventAction;
  // Task #481 — same date-range bounds as the JSON list above so the
  // CSV export reflects the same scope an admin sees in the panel.
  // Inclusive on both ends; either bound can be set independently.
  afterCreatedAt?: Date;
  beforeCreatedAt?: Date;
  targetedFor?: number;
  batchSize?: number;
}): AsyncGenerator<SharedViewEvent[]> {
  await bootstrapSavedViews();
  const { orgId } = opts;
  const batchSize = Math.min(Math.max(opts.batchSize ?? 500, 1), 1000);

  const excludeSql =
    opts.excludeUserId !== undefined && Number.isFinite(opts.excludeUserId)
      ? sql`AND actor_user_id <> ${opts.excludeUserId}`
      : sql``;
  const targetSql =
    opts.targetedFor !== undefined && Number.isFinite(opts.targetedFor)
      ? sql`AND (target_user_id IS NULL OR target_user_id = ${opts.targetedFor})`
      : sql`AND target_user_id IS NULL`;
  const actorFilterSql =
    opts.actorUserId !== undefined && Number.isFinite(opts.actorUserId)
      ? sql`AND actor_user_id = ${opts.actorUserId}`
      : sql``;
  const trimmedViewName = (opts.viewName ?? "").trim();
  const viewFilterSql = trimmedViewName.length > 0
    ? sql`AND view_name ILIKE ${
        "%"
        + trimmedViewName.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")
        + "%"
      } ESCAPE '\\'`
    : sql``;
  const actionFilterSql =
    opts.action === "updated"
    || opts.action === "deleted"
    || opts.action === "hidden_by"
      ? sql`AND action = ${opts.action}`
      : sql``;
  // Task #481 — date-range bounds. Same shape and validation contract
  // as the JSON list path above; the route layer rejects unparseable
  // input upstream so we just guard against a stray non-Date here.
  const afterFilterSql =
    opts.afterCreatedAt instanceof Date && Number.isFinite(opts.afterCreatedAt.getTime())
      ? sql`AND created_at >= ${opts.afterCreatedAt.toISOString()}`
      : sql``;
  const beforeFilterSql =
    opts.beforeCreatedAt instanceof Date && Number.isFinite(opts.beforeCreatedAt.getTime())
      ? sql`AND created_at <= ${opts.beforeCreatedAt.toISOString()}`
      : sql``;

  let beforeId: number | null = null;
  // Hard upper bound on the number of batches per export. Even at
  // the 30-day default retention an active org won't come close to
  // this, but it stops a corrupt cursor (or a bug that fails to
  // advance `beforeId`) from looping forever and pinning the API
  // process. 1000 batches × 1000 rows = one million events, which
  // is several orders of magnitude beyond the realistic ceiling.
  const MAX_BATCHES = 1000;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const beforeSql = beforeId !== null ? sql`AND id < ${beforeId}` : sql``;
    const rows = await db.execute(sql`
      SELECT id, actor_user_id, actor_name, view_name, action, created_at,
             filters_snapshot, target_user_id, snapshot_is_backfilled,
             hide_reason
      FROM webhook_shared_view_events
      WHERE org_id = ${orgId}
        ${excludeSql}
        ${beforeSql}
        ${targetSql}
        ${actorFilterSql}
        ${viewFilterSql}
        ${actionFilterSql}
        ${afterFilterSql}
        ${beforeFilterSql}
      ORDER BY id DESC
      LIMIT ${batchSize}
    `);
    const list = (rows as unknown as { rows: Array<{
      id: number; actor_user_id: number; actor_name: string | null;
      view_name: string; action: string; created_at: string | Date;
      filters_snapshot: SharedViewEventSnapshot | string | null;
      target_user_id: number | null;
      snapshot_is_backfilled: boolean | null;
      hide_reason: string | null;
    }> }).rows;
    if (list.length === 0) break;
    const events: SharedViewEvent[] = list.map((r) => {
      // Task #439: see the matching comment in `listSharedViewEvents` —
      // the "approximated" flag only qualifies a real (parsed)
      // snapshot, so a row whose JSONB collapsed to null surfaces as
      // `snapshotIsBackfilled: false` regardless of the column value.
      const parsedSnapshot = parseSnapshot(r.filters_snapshot);
      const hideReason =
        typeof r.hide_reason === "string" && r.hide_reason.length > 0
          ? r.hide_reason
          : null;
      const hideNotificationBody =
        r.action === "hidden_by"
          ? renderHideNotificationLine({ name: r.actor_name, reason: hideReason })
          : null;
      return {
        id: Number(r.id),
        actorUserId: Number(r.actor_user_id),
        actorName: r.actor_name,
        viewName: r.view_name,
        action: (
          r.action === "deleted"
            ? "deleted"
            : r.action === "hidden_by"
              ? "hidden_by"
              : "updated"
        ) as SharedViewEventAction,
        createdAt: r.created_at instanceof Date
          ? r.created_at.toISOString()
          : new Date(String(r.created_at)).toISOString(),
        snapshot: parsedSnapshot,
        snapshotIsBackfilled:
          parsedSnapshot !== null && r.snapshot_is_backfilled === true,
        // Task #941: same default-false-then-promote pattern as the
        // JSON list path; the helper called below substitutes inferred
        // values into backfilled rows where a real ancestor is
        // available.
        snapshotInferredFromHistory: false,
        targetUserId: r.target_user_id != null ? Number(r.target_user_id) : null,
        // see `listSharedViewEvents` for hideReason / hideNotificationBody.
        hideReason,
        hideNotificationBody,
      };
    });
    // Task #941 — same edit-time inference as the JSON list path so
    // CSV exports surface the inferred filter values too. Per-batch
    // (rather than once at the end of the stream) keeps the function
    // streaming-friendly: each yielded batch is independently
    // consumable by the CSV writer.
    await inferEditTimeFiltersForBackfilledRows(orgId, events);
    yield events;
    if (list.length < batchSize) break;
    // Rows came back DESC (newest first); the smallest id in the
    // batch (last entry) is the next paging cursor.
    beforeId = events[events.length - 1]!.id;
    // If this was the final allowed batch and the previous page was
    // still full, the export is being truncated. Surface that loudly
    // so operators can investigate (corrupt cursor, retention misconfig,
    // or a real org that has grown past one million events) instead of
    // a silent partial CSV.
    if (i === MAX_BATCHES - 1 && list.length === batchSize) {
      console.error(
        `[PublicAPI] streamSharedViewEvents hit MAX_BATCHES=${MAX_BATCHES} `
          + `for orgId=${orgId} (lastBeforeId=${beforeId}); export was truncated.`,
      );
    }
  }
}

/**
 * Distinct (actorUserId, actorName) pairs that appear in the org's
 * shared-view event log, used to populate the "editor" filter
 * dropdown in the audit panel (Task #358). Reads from the same
 * append-only table as `listSharedViewEvents` so the dropdown
 * naturally tracks the retention window — actors whose events have
 * been pruned drop off the list automatically. Sorted by name (case
 * insensitive) so the dropdown is scannable; null/blank actor names
 * sink to the bottom and render as "Unknown" client-side.
 */
export async function listSharedViewEventActors(opts: {
  orgId: number;
}): Promise<Array<{ actorUserId: number; actorName: string | null }>> {
  await bootstrapSavedViews();
  const { orgId } = opts;
  // One row per distinct actor_user_id. The dropdown is keyed on the
  // id, so a rename history (the same admin appearing under "Alex" and
  // later "Alexandra") would otherwise produce two SelectItems with
  // the same React key — visually duplicated and unstable across
  // renders. We prefer the most-recently-observed non-null display
  // name (DISTINCT ON + ORDER BY) so the dropdown surfaces what the
  // admin is currently called; falls back to the latest seen value
  // (possibly null) when no named row exists.
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (actor_user_id)
      actor_user_id,
      actor_name
    FROM webhook_shared_view_events
    WHERE org_id = ${orgId}
    ORDER BY
      actor_user_id,
      -- Prefer non-null names so a single anonymised event doesn't
      -- mask the admin's actual display name on the dropdown.
      (actor_name IS NULL) ASC,
      created_at DESC,
      id DESC
  `);
  const list = (rows as unknown as { rows: Array<{
    actor_user_id: number; actor_name: string | null;
  }> }).rows;
  return list
    .map((r) => ({
      actorUserId: Number(r.actor_user_id),
      actorName: r.actor_name,
    }))
    .sort((a, b) => {
      const an = (a.actorName ?? "").trim();
      const bn = (b.actorName ?? "").trim();
      // Blanks last so the dropdown opens with named admins.
      if (!an && bn) return 1;
      if (an && !bn) return -1;
      return an.localeCompare(bn, undefined, { sensitivity: "base" })
        || a.actorUserId - b.actorUserId;
    });
}

export async function replaceSavedViews(opts: {
  orgId: number; userId: number; views: SavedView[];
  // Caller's session role (Task #452). Threaded into the post-
  // replace `listSavedViews` so the response carries `hiddenBySample`
  // names for org-admin callers viewing shared chips they didn't
  // author. Without this the manage-views dialog's "Save All"
  // response would temporarily collapse those tooltips to count-only
  // until the next saved-views poll backfilled the sample.
  callerRole?: string;
}): Promise<SavedViewWithAuthor[]> {
  await bootstrapSavedViews();
  const { orgId, userId, views, callerRole } = opts;
  // Pre-validate duplicates so the route can return a deterministic 400
  // instead of a generic 500 from the (org_id, user_id, name) PK
  // violation that the INSERT loop below would otherwise raise.
  const seen = new Set<string>();
  for (const v of views) {
    if (seen.has(v.name)) throw new DuplicateSavedViewNameError(v.name);
    seen.add(v.name);
  }
  await db.transaction(async (tx) => {
    // Only wipe the caller's PERSONAL rows. Shared views (whether
    // authored by this caller or another org admin) survive the
    // replace; the manage-views dialog is for personal chips only.
    await tx.execute(sql`
      DELETE FROM ${tableExpr()}
      WHERE org_id = ${orgId} AND user_id = ${userId} AND scope = 'user'
    `);
    for (let i = 0; i < views.length; i++) {
      const v = views[i]!;
      await tx.execute(sql`
        INSERT INTO ${tableExpr()}
          (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order, scope)
        VALUES
          (${orgId}, ${userId}, ${v.name}, ${v.subSort},
           ${v.minMb}, ${v.minRows}, ${v.subUrlQuery}, ${i}, 'user')
      `);
    }
  });
  return listSavedViews(orgId, userId, { callerRole });
}

// ── Shared-view "presence" (Task #324) ────────────────────────────────────
//
// Tracks "this admin currently has the Save dialog open for shared view
// X" so other admins in the same org get a subtle "Bailey is editing
// this shared view…" hint and can wait a beat instead of silently
// overwriting the change. Volatile, in-memory, single-process state —
// it's purely advisory; if the API process restarts the worst case is
// that a stale ping is forgotten a few seconds early and admins see the
// indicator clear once more on the next ping. We deliberately don't
// persist this to Postgres because the row would churn on every
// heartbeat and contribute nothing of long-term value.
//
// Multi-replica fanout (Task #405): when REDIS_URL is set, every
// `pingSharedViewPresence` and `clearSharedViewPresence` call also
// publishes the op via the `presenceBus`, and an inbound subscriber
// applies ops from OTHER replicas to this process's `presenceMap` (with
// a fresh `lastSeenAt`). The local emit-on-change path then drives the
// existing SSE forwarder so connected admins on any replica see other
// replicas' editors join/leave within ~1s. The 12s TTL sweeper keeps
// running locally on every replica, so a crashed publisher's editors
// drop out within (TTL + sweep tick) ≈ 17s without any replica-to-
// replica handshake. Without REDIS_URL the bus is a deliberate no-op —
// the in-process fast path the unit tests assert on is preserved verbatim.

type PresenceEntry = {
  userId: number;
  actorName: string | null;
  // Profile photo URL for the editor (Task #399). Resolved on first
  // ping for a (view, user) pair from the linked `hr_employees.photo`
  // column (auth_users.employee_id → hr_employees.id) — auth_users
  // itself doesn't carry an avatar, so we follow the existing
  // employee link rather than introducing a new column. Null when
  // the admin has no linked employee, no photo on the employee row,
  // or the photo column is blank. Carried across heartbeats so the
  // heartbeat path stays a pure in-memory bump, mirroring how
  // `actorName` is cached.
  avatarUrl: string | null;
  // Wall-clock instant the editor first joined the live editor set for
  // this (org, view) pair. Stays put across heartbeats so the chip
  // tooltip / Save dialog banner can render "Bailey has been editing
  // for ~3m" (Task #400). Reset whenever the entry is re-created after
  // the sweeper evicts it (rejoin after an absence is a fresh session,
  // not a 12-minute-old stale session that just looped back round).
  firstSeenAt: number;
  // Most-recent heartbeat. Drives the eviction sweep — the entry is
  // dropped 12s after the last heartbeat so an editor who closes a
  // tab without firing the explicit DELETE doesn't linger in the
  // chip row.
  lastSeenAt: number;
  // Most-recent moment the editor was actually doing something in
  // the Save dialog (typing the view name, toggling the share
  // checkbox, etc.). Decoupled from `lastSeenAt` so an editor who
  // has the dialog open but hasn't touched it in a couple of minutes
  // keeps their presence row alive while still being marked as
  // "stepped away" on the chip — exactly the signal Task #400 needs
  // for the faded-amber idle treatment. The client passes the
  // activity timestamp in via `activityAt`; if it doesn't, we
  // preserve the previous value rather than implicitly bumping it
  // (so a pure heartbeat never fakes activity).
  lastActivityAt: number;
};

// Wire shape for a single editor in a presence snapshot. Sent to the
// browser in:
//   - listSharedViewPresenceForOrg's HTTP response (initial seed),
//   - the SSE `shared_view_presence` payload (live updates).
// Timestamps are ISO 8601 strings (rather than raw epoch ms) to match
// the rest of the saved-views payload (`updatedAt` is also ISO) and so
// the wire shape stays self-describing if a human inspects the SSE
// stream during debugging.
export type SharedViewPresenceEditor = {
  userId: number;
  actorName: string | null;
  // Profile photo URL for the editor (Task #399). Null when the admin
  // has no linked employee row or the employee row's `photo` column is
  // blank — the chip renderer falls back to the existing initials
  // bubble in that case so the wire shape stays forward-compatible
  // with admins who simply don't have a photo on file.
  avatarUrl: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  lastActivityAt: string;
};

// (orgId, viewName) -> userId -> PresenceEntry. We use a string key
// rather than nested Maps so eviction can iterate without juggling
// two levels of key state.
const presenceMap = new Map<string, Map<number, PresenceEntry>>();

// Keep these in sync with the client's heartbeat interval — the client
// pings every PRESENCE_HEARTBEAT_MS, so the TTL must comfortably exceed
// one missed heartbeat (network blip, GC pause) to avoid the indicator
// flicker. Small enough that closing a tab without a clean DELETE still
// clears the indicator within a handful of seconds, per the task spec.
const PRESENCE_TTL_MS = 12_000;
const PRESENCE_SWEEP_INTERVAL_MS = 5_000;

// ── Release-path observability (Task #684) ───────────────────────────
//
// Two release paths can drop a "X is editing this shared view" presence
// row, and the badge clearing felt-instant vs felt-laggy depends on
// which one fires:
//
//   - FAST PATH (~1s): Task #623's SSE-close hook calls
//     clearAllSharedViewPresenceForUser() once the cross-replica lease
//     confirms this was the user's last live stream. This is what makes
//     a closed tab's editor row vanish from peer admins' chip badges
//     within ~1s of the tab dying.
//
//   - SLOW SAFETY NET (~12-17s): the periodic sweeper below evicts any
//     entry whose lastSeenAt is older than PRESENCE_TTL_MS. Always
//     running on every replica so a dropped publisher still gets
//     cleaned up; in steady state it should rarely have anything to
//     remove because the fast path beat it to the row.
//
// We expose lifetime per-replica counters (and pino-structured logs at
// each tick) so admins can spot a regression where the fast path
// silently stops firing — in that case the sweeper share creeps from
// "a small minority" toward 100%, which is the canary that the badge
// will start feeling sluggish for users.
//
// HEALTHY RATIO: in normal operation almost every release should come
// from the fast path. The sweeper handling >5% of releases over a
// rolling window means the fast path has regressed — likely an SSE
// close hook that no longer reaches releaseAndMaybeClear, or a lease
// release that fails such that wasLast never resolves true. The
// sweeper handling 100% means the fast path is broken outright.
//
// Counters are per-replica and reset on process restart. Surfaced via
// getSharedViewPresenceReleaseCounters() and the
// /public-api/system/presence-release-stats endpoint so an admin
// dashboard or external monitor can poll without parsing logs.
let presenceReleasesFastPath = 0;
let presenceReleasesTtlSweep = 0;

export interface SharedViewPresenceReleaseCounters {
  // Lifetime count of presence rows released via the SSE-close fast
  // path (Task #623). Each call to clearAllSharedViewPresenceForUser
  // increments this by the number of rows it actually removed —
  // candidates that were already gone (e.g. the sweeper beat us to
  // it) don't count.
  fastPath: number;
  // Lifetime count of presence rows evicted by the TTL sweeper.
  ttlSweep: number;
  // Sum of the two above. Convenient for the consumer so the ratio
  // calculation isn't subtly off-by-one if a release lands between
  // reading the two fields.
  total: number;
  // Fraction of total releases handled by the sweeper. 0 when there
  // have been no releases yet so a brand-new replica doesn't render
  // as 100% sweeper. Range [0, 1]; >0.05 over a rolling window is
  // the canary that the fast path has regressed.
  sweeperShare: number;
  // Wall-clock instant the counters were last reset (process start
  // or test reset). ISO 8601 so the consumer can reason about how
  // long the sample window is without separately reading uptime.
  since: string;
}

let presenceReleaseCountersSinceMs = Date.now();

/**
 * Snapshot the current per-replica release counters. Cheap — pure
 * in-memory read with no DB or network access. Counters are
 * monotonically increasing within a process; restart resets them.
 */
export function getSharedViewPresenceReleaseCounters(): SharedViewPresenceReleaseCounters {
  const total = presenceReleasesFastPath + presenceReleasesTtlSweep;
  return {
    fastPath: presenceReleasesFastPath,
    ttlSweep: presenceReleasesTtlSweep,
    total,
    sweeperShare: total > 0 ? presenceReleasesTtlSweep / total : 0,
    since: new Date(presenceReleaseCountersSinceMs).toISOString(),
  };
}

// Task #707 — fleet-wide aggregate of the per-replica counters.
// Surfaced via `/public-api/system/presence-release-stats?fleet=1`.
//
// The base endpoint (no `?fleet=1`) stays per-replica so the existing
// wire shape and zero-cost single-replica behaviour are preserved.
// When `?fleet=1` is set, the route hops onto this helper which fans
// a stats-request out over the presence bus, collects responses from
// every other replica for a short window, and rolls the counters up
// into one fleet-wide snapshot — plus a per-replica breakdown so an
// admin can still spot a single regressed replica even when the
// fleet aggregate looks healthy.
//
// On single-replica deployments (REDIS_URL unset, or only one replica
// running) the underlying `requestFleetPresenceReleaseStats` skips
// the Redis round trip entirely and just returns this process's own
// snapshot — same wall-clock cost as the per-replica endpoint.
export interface FleetSharedViewPresenceReleaseStats {
  // Sum of counters across every replica that responded within the
  // collection window. `total`/`sweeperShare` are recomputed at the
  // aggregate level so a partial response (one replica timed out)
  // produces a self-consistent ratio rather than reusing a stale per-
  // replica value.
  aggregate: SharedViewPresenceReleaseCounters;
  // Per-replica breakdown, ordered by `replicaId` for stable UI
  // rendering. Always includes the replica that served the request,
  // so the array is never empty.
  replicas: Array<{
    replicaId: string;
    instanceId: string;
    counters: SharedViewPresenceReleaseCounters;
  }>;
  // True when responses were collected over the cross-replica bus
  // (REDIS_URL configured and the bus is live). False when the bus
  // was disabled and the array contains only this replica's snapshot
  // — useful for the UI to label "fleet-wide" vs "single-replica
  // deployment" without parsing the replicas array length.
  fleetAware: boolean;
}

function isCounterSnapshot(v: unknown): v is SharedViewPresenceReleaseCounters {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.fastPath === "number" &&
    typeof o.ttlSweep === "number" &&
    typeof o.total === "number" &&
    typeof o.sweeperShare === "number" &&
    typeof o.since === "string"
  );
}

export async function getFleetSharedViewPresenceReleaseStats(
  opts: { timeoutMs?: number } = {},
): Promise<FleetSharedViewPresenceReleaseStats> {
  const responses = await requestFleetPresenceReleaseStats<
    SharedViewPresenceReleaseCounters
  >(opts.timeoutMs ?? 250);
  // Defensive: filter out any frames whose snapshot doesn't match the
  // documented counter shape (e.g. a mismatched-version replica). We
  // never want a malformed response to NaN-poison the aggregate.
  const valid: Array<FleetPresenceReleaseReplica<SharedViewPresenceReleaseCounters>> =
    responses.filter((r) => isCounterSnapshot(r.snapshot));
  // Sort by replicaId for stable UI rendering; ties broken by
  // instanceId so two replicas sharing the same API_REPLICA_ID still
  // sort deterministically.
  valid.sort((a, b) =>
    a.replicaId === b.replicaId
      ? a.instanceId.localeCompare(b.instanceId)
      : a.replicaId.localeCompare(b.replicaId),
  );
  let fastPath = 0;
  let ttlSweep = 0;
  // The aggregate's `since` is the OLDEST replica's `since` — i.e.
  // the start of the longest window any replica has been counting
  // over. Using oldest (rather than newest) makes the ratio
  // interpretable: "this is what the fleet has seen since at least
  // this instant". An empty fleet falls back to now so the field
  // stays a parseable ISO string.
  let oldestSinceMs = Number.POSITIVE_INFINITY;
  for (const r of valid) {
    fastPath += r.snapshot.fastPath;
    ttlSweep += r.snapshot.ttlSweep;
    const t = Date.parse(r.snapshot.since);
    if (Number.isFinite(t) && t < oldestSinceMs) oldestSinceMs = t;
  }
  const total = fastPath + ttlSweep;
  const sinceMs = Number.isFinite(oldestSinceMs) ? oldestSinceMs : Date.now();
  return {
    aggregate: {
      fastPath,
      ttlSweep,
      total,
      sweeperShare: total > 0 ? ttlSweep / total : 0,
      since: new Date(sinceMs).toISOString(),
    },
    replicas: valid.map((r) => ({
      replicaId: r.replicaId,
      instanceId: r.instanceId,
      counters: r.snapshot,
    })),
    // The bus's `requestFleetPresenceReleaseStats` synchronously
    // appends our own snapshot before any Redis publish, so a
    // response array of length > 1 unambiguously means we heard back
    // from at least one peer — i.e. the bus is wired and live.
    fleetAware: valid.length > 1,
  };
}

function presenceKey(orgId: number, viewName: string): string {
  return `${orgId}::${viewName}`;
}

// Single mapping from in-memory PresenceEntry to wire-shape editor.
// Lives in one place so the snapshot path (SSE emits) and the org
// listing path (HTTP seed) can never drift on which fields they
// expose or how timestamps are serialized.
function presenceEntryToWire(e: PresenceEntry): SharedViewPresenceEditor {
  return {
    userId: e.userId,
    actorName: e.actorName,
    avatarUrl: e.avatarUrl,
    firstSeenAt: new Date(e.firstSeenAt).toISOString(),
    lastSeenAt: new Date(e.lastSeenAt).toISOString(),
    lastActivityAt: new Date(e.lastActivityAt).toISOString(),
  };
}

function snapshotEditors(
  orgId: number,
  viewName: string,
): SharedViewPresenceEditor[] {
  const m = presenceMap.get(presenceKey(orgId, viewName));
  if (!m) return [];
  return Array.from(m.values()).map(presenceEntryToWire);
}

function emitPresenceChange(orgId: number, viewName: string): void {
  emitter.emitChange(SHARED_VIEW_PRESENCE_CHANNEL, {
    orgId,
    viewName,
    editors: snapshotEditors(orgId, viewName),
  });
}

/**
 * List every shared view in `orgId` that currently has at least one
 * editor present. Used by the WebhookSubscriptions page on first load
 * (and on SSE reconnect) to seed the chip-row indicator before any
 * push events arrive.
 */
export function listSharedViewPresenceForOrg(
  orgId: number,
): Array<{ viewName: string; editors: SharedViewPresenceEditor[] }> {
  const out: Array<{
    viewName: string;
    editors: SharedViewPresenceEditor[];
  }> = [];
  const prefix = `${orgId}::`;
  for (const [k, m] of presenceMap.entries()) {
    if (!k.startsWith(prefix)) continue;
    if (m.size === 0) continue;
    out.push({
      viewName: k.slice(prefix.length),
      editors: Array.from(m.values()).map(presenceEntryToWire),
    });
  }
  return out;
}

/**
 * Apply a presence ping to THIS replica's local map only. Shared
 * between the route entry-point (which also publishes the op to the
 * cross-replica bus) and the bus subscriber (which must NOT republish
 * — that would loop forever). Returns whether the editor set changed
 * on this replica, so the caller can decide whether to emit the
 * SSE-facing presence-change event.
 *
 * `actorName` is taken from the argument when provided so a bus
 * receiver can apply an op without re-resolving the name from
 * `auth_users` on every replica. On a same-process re-ping we keep
 * the previously-resolved name so heartbeats stay pure in-memory
 * bumps, matching the original single-process semantics.
 */
function applyLocalPresencePing(opts: {
  orgId: number;
  userId: number;
  viewName: string;
  actorName: string | null;
  // Optional caller-supplied profile photo URL (Task #399). Threaded
  // by the route entry-point on first-ping (resolved from the linked
  // hr_employees row) and by the cross-replica bus subscriber so a
  // receiving replica doesn't have to re-resolve from the DB. Falls
  // back to whatever the local entry already had so a heartbeat or
  // bus op without a value never blanks out a known photo.
  avatarUrl?: string | null;
  // Optional caller-supplied "started editing at" instant (Task #400).
  // The route entry-point computes this from the existing local entry
  // (or seeds it to `now` for a brand-new editor) and threads the same
  // value through `publishPresenceOp` so every replica agrees on a
  // single duration reference. Bus receivers also pass it through so
  // a replica that missed the original join still sees the same
  // "started editing for ~3m" value as the publisher.
  firstSeenAt?: number;
  // Optional caller-supplied "last did something in the dialog"
  // instant (Task #400). Decoupled from the heartbeat so an editor
  // who has the dialog open but hasn't typed in a couple of minutes
  // shows up faded-amber while their presence row stays alive. The
  // route entry-point computes this once on the publishing replica
  // (clamped + monotonic — see pingSharedViewPresence) and threads
  // the same value through `publishPresenceOp` so every replica
  // agrees on the idle treatment. Bus receivers preserve their own
  // local `existing.lastActivityAt` if it's already further in the
  // future than the inbound op (handles out-of-order delivery).
  lastActivityAt?: number;
}): boolean {
  const {
    orgId,
    userId,
    viewName,
    actorName,
    avatarUrl,
    firstSeenAt,
    lastActivityAt,
  } = opts;
  const key = presenceKey(orgId, viewName);
  let m = presenceMap.get(key);
  if (!m) {
    m = new Map();
    presenceMap.set(key, m);
  }
  const existing = m.get(userId);
  const now = Date.now();
  // Preserve `firstSeenAt` across heartbeats so the chip tooltip can
  // render a steady "Bailey has been editing for ~3m" instead of
  // resetting to 0 every time the heartbeat fires (Task #400). When
  // `existing` is undefined the editor is either brand-new to this
  // view or returning after the sweeper evicted them — both count as
  // a fresh session. Order of preference for the resolved value:
  //   1) the existing local entry (heartbeat on the same replica),
  //   2) a caller-supplied value (route entry-point or cross-replica
  //      op carrying the publisher's reference),
  //   3) `now` for a fresh local join with no caller hint.
  // Clamped to `<= now` so a tampered/clock-skewed publisher cannot
  // claim an editor joined in the future and game the duration copy.
  const resolvedFirstSeenAt =
    existing?.firstSeenAt ??
    (typeof firstSeenAt === "number" && Number.isFinite(firstSeenAt)
      ? Math.min(now, firstSeenAt)
      : now);
  // Activity precedence: caller-supplied `lastActivityAt` wins
  // (clamped to `[firstSeenAt, now]` so a stale or tampered value can
  // never push the editor out of the idle band by accident); we also
  // enforce monotonicity against any existing local value so a
  // slow-arriving heartbeat or out-of-order bus event can never drag
  // the editor backwards into the idle band. Without a caller value
  // we keep the previous `existing.lastActivityAt` (a pure heartbeat
  // never fakes activity) and seed brand-new entries to `now` —
  // opening the dialog counts as activity.
  let resolvedLastActivityAt: number;
  if (typeof lastActivityAt === "number" && Number.isFinite(lastActivityAt)) {
    const clamped = Math.min(
      now,
      Math.max(resolvedFirstSeenAt, lastActivityAt),
    );
    resolvedLastActivityAt = existing
      ? Math.max(existing.lastActivityAt, clamped)
      : clamped;
  } else if (existing) {
    resolvedLastActivityAt = existing.lastActivityAt;
  } else {
    resolvedLastActivityAt = now;
  }
  // Prefer a freshly-resolved name (first ping / cross-replica op
  // carrying a name); fall back to whatever this replica already had
  // for the same user across heartbeats (so we don't blank out a name
  // when a future op arrives without one).
  // Avatar precedence mirrors `actorName`: a freshly-resolved value
  // (first ping / cross-replica op carrying the URL) wins, then the
  // previously-cached one for this user on this replica, then null.
  // This means a stale bus op or heartbeat without an avatarUrl can
  // never blank out a photo we've already resolved locally.
  const resolvedAvatarUrl: string | null =
    avatarUrl !== undefined && avatarUrl !== null
      ? avatarUrl
      : (existing?.avatarUrl ?? null);
  m.set(userId, {
    userId,
    actorName: actorName ?? existing?.actorName ?? null,
    avatarUrl: resolvedAvatarUrl,
    firstSeenAt: resolvedFirstSeenAt,
    lastSeenAt: now,
    lastActivityAt: resolvedLastActivityAt,
  });
  return !existing;
}

/**
 * Apply a presence clear to THIS replica's local map only. Returns
 * whether the entry actually existed (and therefore whether the SSE
 * forwarder should fire a change event). Shared with the bus
 * subscriber so a cross-replica clear is a silent no-op when the entry
 * was already swept.
 */
function applyLocalPresenceClear(opts: {
  orgId: number;
  userId: number;
  viewName: string;
}): boolean {
  const { orgId, userId, viewName } = opts;
  const key = presenceKey(orgId, viewName);
  const m = presenceMap.get(key);
  if (!m) return false;
  if (!m.delete(userId)) return false;
  if (m.size === 0) presenceMap.delete(key);
  return true;
}

/**
 * Record a "this user is currently editing" ping. Called on Save dialog
 * open and then once per heartbeat interval while it stays open.
 *
 * The actor's display name is resolved on first ping for a given user
 * (cheap auth_users lookup) and then carried across heartbeats so the
 * heartbeat path stays a pure in-memory bump. Subsequent heartbeats
 * after expiry will re-resolve the name in case the admin updated their
 * profile while we weren't watching.
 *
 * We only emit on the realtime channel when the editor SET actually
 * changed (first-time join, or first heartbeat after a sweep expired
 * the entry). Pure heartbeats are silent — otherwise every connected
 * tab would receive a presence event every few seconds for nothing.
 *
 * Multi-replica (Task #405): after applying locally we publish the op
 * to the presence bus so every other replica's `presenceMap` sees the
 * same editor and can drive its own SSE forwarder. The publish is
 * fire-and-forget and a no-op when REDIS_URL is unset, so the
 * single-process unit tests' fast path is unchanged.
 */
export async function pingSharedViewPresence(opts: {
  orgId: number;
  userId: number;
  viewName: string;
  // Optional caller-supplied "last did something in the dialog"
  // wall-clock timestamp in ms (Task #400). When provided we bump
  // `lastActivityAt`; when omitted we preserve the previous value so
  // a pure heartbeat doesn't fake activity. Bounded to <= now so a
  // tampered or clock-skewed client can't claim activity in the
  // future and game the idle treatment.
  activityAt?: number;
}): Promise<void> {
  const { orgId, userId, viewName, activityAt } = opts;
  // Snapshot whether we already had this user before any apply, so we
  // can decide whether to do the (DB-touching) name resolution and
  // whether to emit. The actual mutation happens inside
  // applyLocalPresencePing so the bus-subscribe path can reuse it.
  const existing = presenceMap.get(presenceKey(orgId, viewName))?.get(userId);
  let actorName: string | null = existing?.actorName ?? null;
  // Resolved on first ping (or first re-ping after the sweeper evicted
  // the entry). auth_users itself doesn't carry a profile photo column,
  // so we LEFT JOIN onto hr_employees via auth_users.employee_id and
  // pick up `hr_employees.photo` — the same column the HR pages use to
  // render employee avatars elsewhere in the app (Task #399). The
  // joined row is null for admins without a linked employee, and the
  // photo column is null/blank for admins who have never uploaded one;
  // both cases collapse to null here so the chip renderer falls back
  // to the existing initials bubble.
  let avatarUrl: string | null = existing?.avatarUrl ?? null;
  if (!existing) {
    const userRow = await db.execute(sql`
      SELECT u.full_name, e.photo
        FROM auth_users u
        LEFT JOIN hr_employees e ON e.id = u.employee_id
       WHERE u.id = ${userId}
       LIMIT 1
    `);
    const row =
      (userRow as unknown as {
        rows: Array<{ full_name: string | null; photo: string | null }>;
      }).rows[0];
    actorName = row?.full_name ?? null;
    const rawPhoto = row?.photo;
    avatarUrl =
      typeof rawPhoto === "string" && rawPhoto.trim().length > 0
        ? rawPhoto
        : null;
  }
  // Compute the firstSeenAt + lastActivityAt references once on the
  // entry-point replica and thread the same values through both the
  // local apply AND the bus publish, so every replica's chip-tooltip
  // duration copy and faded-amber idle treatment agree across the
  // fleet (Task #400). For a heartbeat we re-use the `existing`
  // entry's firstSeenAt; for a fresh join (or rejoin after a sweep)
  // we seed it to `now`. Receivers thread these through
  // applyLocalPresencePing which clamps + enforces monotonicity
  // (see that function for the precedence rules).
  const now = Date.now();
  const firstSeenAt = existing?.firstSeenAt ?? now;
  // Default brand-new entries to `now` (opening the dialog counts as
  // activity); otherwise omit so applyLocalPresencePing preserves the
  // previous value. When the caller supplied `activityAt` we forward
  // it as-is — applyLocalPresencePing handles the clamping +
  // monotonic max (Task #400 / commit 8a76346 logic, now centralized
  // in the helper so the bus-receive path on every replica gets the
  // same treatment as the entry-point replica) so a slow-arriving
  // heartbeat can never drag the editor backwards into the idle band.
  const lastActivityAt =
    typeof activityAt === "number" && Number.isFinite(activityAt)
      ? activityAt
      : existing
        ? undefined
        : now;
  const changed = applyLocalPresencePing({
    orgId,
    userId,
    viewName,
    actorName,
    avatarUrl,
    firstSeenAt,
    lastActivityAt,
  });
  if (changed) emitPresenceChange(orgId, viewName);
  // Publish unconditionally (including silent heartbeats): every
  // replica needs the lastSeenAt bump so its own TTL sweeper doesn't
  // evict an editor that's still actively pinging on the publishing
  // replica. Receivers themselves only emit when their local editor
  // set actually changed — silent heartbeats stay silent end-to-end.
  publishPresenceOp({
    kind: "ping",
    orgId,
    userId,
    viewName,
    actorName,
    avatarUrl,
    firstSeenAt,
    lastActivityAt,
  });
}

/**
 * Clear this user's presence for a shared view (Save dialog closed).
 * Best-effort — if the entry is already gone (e.g. the sweep beat the
 * client to it), this is a silent no-op locally. We still publish the
 * clear op to the bus when it removed something locally so other
 * replicas drop the editor without waiting for their own TTL sweep.
 */
export function clearSharedViewPresence(opts: {
  orgId: number;
  userId: number;
  viewName: string;
}): void {
  const { orgId, userId, viewName } = opts;
  const removed = applyLocalPresenceClear({ orgId, userId, viewName });
  if (!removed) return;
  emitPresenceChange(orgId, viewName);
  publishPresenceOp({ kind: "clear", orgId, userId, viewName });
}

/**
 * Clear every shared-view presence row owned by `userId` in `orgId`,
 * regardless of which view names they're attached to. Used by the SSE
 * stream handler's `req.on("close")` hook (Task #623) so a closed
 * editor tab releases its presence rows within ~1s instead of waiting
 * up to ~17s for the TTL sweeper. The sweeper remains as a safety net.
 *
 * The route only invokes this once it has verified via the
 * presence bus's per-user stream lease (`releaseStreamLease`) that
 * no other live SSE streams from the same user remain anywhere in
 * the fleet — so each per-view `clear` op published here is
 * unambiguously correct on every replica that receives it.
 * Iteration is snapshot-then-apply so we don't mutate `presenceMap`
 * mid-iteration.
 */
export function clearAllSharedViewPresenceForUser(opts: {
  orgId: number;
  userId: number;
}): void {
  const { orgId, userId } = opts;
  const prefix = `${orgId}::`;
  const viewNames: string[] = [];
  for (const [k, m] of presenceMap.entries()) {
    if (!k.startsWith(prefix)) continue;
    if (m.has(userId)) viewNames.push(k.slice(prefix.length));
  }
  let removedCount = 0;
  for (const viewName of viewNames) {
    const removed = applyLocalPresenceClear({ orgId, userId, viewName });
    if (!removed) continue;
    removedCount++;
    emitPresenceChange(orgId, viewName);
    publishPresenceOp({ kind: "clear", orgId, userId, viewName });
  }
  // Task #684: count + log the fast-path releases so admins can spot
  // a regression where this hook stops firing and the badge falls
  // back to the slow safety-net sweeper. We only emit a log when at
  // least one row was actually removed — bookkeeping calls (e.g.
  // releaseAndMaybeClear firing for a user who never had a presence
  // ping) are silent so the log isn't drowned out by noise on tabs
  // that opened the SSE without ever opening a Save dialog.
  if (removedCount > 0) {
    presenceReleasesFastPath += removedCount;
    logger.info(
      {
        path: "fast",
        orgId,
        userId,
        removed: removedCount,
        counters: {
          fastPath: presenceReleasesFastPath,
          ttlSweep: presenceReleasesTtlSweep,
        },
      },
      "[PublicAPI] shared-view presence released via SSE-close fast path",
    );
  }
}

/**
 * Apply an inbound presence op published by ANOTHER replica via the
 * cross-process bus (Task #405). Mirrors the local apply paths above
 * but never republishes (would loop) and emits only when the editor
 * set actually changed on this replica, so silent heartbeats stay
 * silent. Exposed so the bus subscriber can be wired up at boot and
 * so a test harness can drive the apply path without spinning up a
 * Redis connection.
 */
export function applyRemotePresenceOp(op: PresenceOp): void {
  if (op.kind === "ping") {
    const changed = applyLocalPresencePing({
      orgId: op.orgId,
      userId: op.userId,
      viewName: op.viewName,
      actorName: op.actorName,
      // Thread the publisher's resolved profile photo URL through
      // (Task #399) so a receiving replica doesn't have to re-resolve
      // from auth_users / hr_employees on every cross-replica join.
      // Optional on the wire — a stale event from before the upgrade
      // collapses to `null` here and applyLocalPresencePing preserves
      // any existing local value for the same user.
      avatarUrl: op.avatarUrl,
      // Thread the publisher's firstSeenAt + lastActivityAt through
      // so this replica's chip-tooltip duration copy and faded-amber
      // idle treatment agree with every other replica (Task #400).
      // Both optional on the wire — if a stale event from before the
      // upgrade arrives, applyLocalPresencePing falls back to `now`
      // for a fresh local entry (firstSeenAt) and preserves the
      // existing local lastActivityAt if any, otherwise seeds `now`.
      firstSeenAt: op.firstSeenAt,
      lastActivityAt: op.lastActivityAt,
    });
    if (changed) emitPresenceChange(op.orgId, op.viewName);
    return;
  }
  if (op.kind === "clear") {
    const removed = applyLocalPresenceClear({
      orgId: op.orgId,
      userId: op.userId,
      viewName: op.viewName,
    });
    if (removed) emitPresenceChange(op.orgId, op.viewName);
    return;
  }
}

let presenceSweepTimer: NodeJS.Timeout | null = null;

/**
 * Start a periodic sweep that evicts presence entries whose last
 * heartbeat is older than PRESENCE_TTL_MS. Idempotent — calling twice
 * is a no-op. The timer is `unref`'d so it doesn't block process exit.
 *
 * Also wires up the cross-replica presence bus (Task #405) on first
 * call so inbound ops from other API processes apply to this replica's
 * `presenceMap` exactly as if a local route had received them. The bus
 * itself is a no-op without REDIS_URL, so single-process deployments
 * see zero behaviour change.
 */
export function startSharedViewPresenceSweeper(): void {
  initPresenceBus(applyRemotePresenceOp);
  // Task #707 — register the local counter snapshot provider so other
  // replicas' fleet-aggregate requests over the bus can include this
  // replica's fast-path/ttl-sweep numbers. Idempotent; safe to call
  // alongside the sweeper bootstrap. No-op cost when the bus is
  // disabled (REDIS_URL unset) since the request handler short-
  // circuits before invoking the provider.
  setPresenceReleaseStatsProvider(getSharedViewPresenceReleaseCounters);
  // Task #459: wire the cross-replica edit/delete event bus on the
  // same boot path so a multi-replica deploy gets toast fan-out for
  // free alongside presence fan-out. No-op without REDIS_URL.
  initSharedViewEventsBus(applyRemoteSharedViewEvent);
  if (presenceSweepTimer) return;
  presenceSweepTimer = setInterval(() => {
    const now = Date.now();
    // Track per-tick eviction count so the structured log records the
    // batch size for this sweep — easier to spot a regression where
    // the sweeper suddenly handles dozens of releases per tick than
    // to reconstruct that from per-row deltas of the lifetime counter.
    let evictedThisTick = 0;
    for (const [key, m] of presenceMap.entries()) {
      let changed = false;
      for (const [uid, entry] of m.entries()) {
        if (now - entry.lastSeenAt > PRESENCE_TTL_MS) {
          m.delete(uid);
          changed = true;
          evictedThisTick++;
        }
      }
      if (m.size === 0) presenceMap.delete(key);
      if (changed) {
        const sep = key.indexOf("::");
        if (sep === -1) continue;
        const orgId = Number(key.slice(0, sep));
        const viewName = key.slice(sep + 2);
        if (Number.isFinite(orgId)) emitPresenceChange(orgId, viewName);
      }
    }
    // Task #684: bump + log the safety-net counter only when we
    // actually evicted something. The sweeper ticks every 5s; logging
    // an empty tick would drown the log out and make the >5%-share
    // canary harder to eyeball. A non-zero tick is itself a signal —
    // in steady state the SSE-close fast path (Task #623) should
    // beat us to almost every row, so consistent non-zero ticks mean
    // the fast path has likely regressed.
    if (evictedThisTick > 0) {
      presenceReleasesTtlSweep += evictedThisTick;
      logger.info(
        {
          path: "ttl",
          evicted: evictedThisTick,
          counters: {
            fastPath: presenceReleasesFastPath,
            ttlSweep: presenceReleasesTtlSweep,
          },
        },
        "[PublicAPI] shared-view presence evicted by TTL safety-net sweeper",
      );
    }
  }, PRESENCE_SWEEP_INTERVAL_MS);
  if (typeof presenceSweepTimer.unref === "function") presenceSweepTimer.unref();
}

export function stopSharedViewPresenceSweeper(): void {
  if (presenceSweepTimer) {
    clearInterval(presenceSweepTimer);
    presenceSweepTimer = null;
  }
}

/** Test-only: wipe all presence state. */
export function __resetSharedViewPresenceForTests(): void {
  presenceMap.clear();
  // Reset the release counters too so tests that assert on the
  // fast/ttl split start from a known zero baseline; the `since`
  // marker shifts to "now" so the wire payload's age field is
  // meaningful rather than reaching back to module-load time.
  presenceReleasesFastPath = 0;
  presenceReleasesTtlSweep = 0;
  presenceReleaseCountersSinceMs = Date.now();
}

/**
 * Task #675: delete every `webhook_shared_view_unhide_undo_staging`
 * row whose `expires_at` is in the past. Mirrors the default-view
 * sweeper (`sweepExpiredUndoEntries` in default-view.ts, Task #539):
 * the opportunistic in-line sweep inside `setSharedViewPrefsBulk`
 * runs on its transaction handle so it stays atomic with the bulk
 * write, while this background helper (driven by the shared janitor
 * in `undo-staging-janitor.ts`) closes the gap for orgs that never
 * trigger another bulk-unhide. Returns the number of rows actually
 * deleted so the janitor can record per-table counts on its tick log;
 * on an idle deployment this is almost always 0.
 *
 * Bounded by the existing `webhook_shared_view_unhide_undo_staging_expires_idx`,
 * so the cost stays flat even when a burst of bulk-unhides briefly
 * inflates the table.
 */
export async function sweepExpiredUnhideUndoEntries(): Promise<number> {
  await bootstrapSavedViews();
  // Task #702: capture every tick (success OR failure) into the
  // singleton `webhook_shared_view_unhide_undo_sweep_state` row so
  // the admin Webhooks UI can render a "last ran X ago" indicator
  // and a stall warning that survive API restarts. Mirrors the
  // default-view sweeper's state-write pattern (Task #593). The
  // state write is wrapped in its own try/catch so a state-row
  // write failure can never mask the underlying DELETE outcome
  // (success or error). The DELETE error is re-thrown so the shared
  // janitor records it via `Promise.allSettled` and surfaces it in
  // its structured per-tick log, preserving the prior behaviour.
  const startedAt = Date.now();
  let deleted = 0;
  let success = true;
  let errorMsg: string | null = null;
  try {
    const r = await db.execute(sql`
      DELETE FROM webhook_shared_view_unhide_undo_staging
      WHERE expires_at <= NOW()
      RETURNING token
    `);
    deleted = (r as unknown as { rows: unknown[] }).rows.length ?? 0;
  } catch (e) {
    success = false;
    errorMsg = e instanceof Error ? e.message : String(e);
    // Same 500-char cap as the default-view sweeper so a runaway
    // Postgres error doesn't blow up the UI tooltip or log line
    // without adding signal.
    if (errorMsg.length > 500) errorMsg = errorMsg.slice(0, 500) + "…";
    console.error(
      "[PublicAPI] bulk-unhide undo staging sweep failed:",
      e,
    );
  }
  const durationMs = Date.now() - startedAt;
  try {
    if (success) {
      await db.execute(sql`
        INSERT INTO webhook_shared_view_unhide_undo_sweep_state
          (id, last_ran_at, last_success, last_cleared, last_duration_ms,
           last_error, updated_at)
        VALUES
          (1, NOW(), true, ${deleted}, ${durationMs}, NULL, NOW())
        ON CONFLICT (id) DO UPDATE
          SET last_ran_at      = EXCLUDED.last_ran_at,
              last_success     = EXCLUDED.last_success,
              last_cleared     = EXCLUDED.last_cleared,
              last_duration_ms = EXCLUDED.last_duration_ms,
              last_error       = EXCLUDED.last_error,
              updated_at       = EXCLUDED.updated_at
      `);
    } else {
      await db.execute(sql`
        INSERT INTO webhook_shared_view_unhide_undo_sweep_state
          (id, last_ran_at, last_success, last_cleared, last_duration_ms,
           last_error, updated_at)
        VALUES
          (1, NOW(), false, ${deleted}, ${durationMs}, ${errorMsg}, NOW())
        ON CONFLICT (id) DO UPDATE
          SET last_ran_at      = EXCLUDED.last_ran_at,
              last_success     = EXCLUDED.last_success,
              last_cleared     = EXCLUDED.last_cleared,
              last_duration_ms = EXCLUDED.last_duration_ms,
              last_error       = EXCLUDED.last_error,
              updated_at       = EXCLUDED.updated_at
      `);
    }
  } catch (e) {
    console.error(
      "[PublicAPI] failed to record bulk-unhide undo sweep state:",
      e,
    );
  }
  if (!success) {
    throw new Error(errorMsg ?? "bulk-unhide undo staging sweep failed");
  }
  return deleted;
}

/**
 * Task #702: stats surface for the admin Webhooks UI's bulk-unhide
 * undo-staging sub-card. Returns the configured shared-janitor
 * cadence + undo window, the most recent tick's outcome (timestamp,
 * rows cleared, duration, success/error), the caller's currently-
 * staged row count, and the API process uptime.
 *
 * Org-scoped on the staging-row count so a branch-admin tenant sees
 * its own slice; cadence + last-tick fields are server-wide because
 * the sweeper itself is process-global. Mirrors
 * `getDefaultViewUndoSweepStats` so the two undo-staging cards on
 * the admin Webhooks page present consistent shapes.
 *
 * `processUptimeMs` is exposed so the UI's no-tick stall banner can
 * gate on the API replica's lifetime rather than `performance.now()`
 * on the browser (which resets on every tab navigation and would
 * otherwise silently swallow the warning right after a server
 * restart).
 */
export async function getUnhideUndoSweepStats(orgId: number): Promise<{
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
  await bootstrapSavedViews();
  const sweepIntervalMs = readUnhideUndoSweepIntervalMs();

  const orgRes = await db.execute(sql`
    SELECT COUNT(*)::bigint AS total,
           MIN(expires_at)  AS oldest
    FROM webhook_shared_view_unhide_undo_staging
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

  const stateRes = await db.execute(sql`
    SELECT last_ran_at, last_success, last_cleared, last_duration_ms, last_error
    FROM webhook_shared_view_unhide_undo_sweep_state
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

  return {
    sweepIntervalMs,
    undoWindowMs: UNHIDE_UNDO_WINDOW_MS,
    lastRanAt,
    lastSuccess: stateRow?.last_success ?? null,
    lastCleared: Number(stateRow?.last_cleared ?? 0),
    lastDurationMs: Number(stateRow?.last_duration_ms ?? 0),
    lastError: stateRow?.last_error ?? null,
    totalStagingRows,
    oldestExpiresAt,
    processUptimeMs: Math.round(process.uptime() * 1000),
  };
}

/**
 * Task #702: the bulk-unhide sweep runs from the shared janitor in
 * `undo-staging-janitor.ts`, so its cadence is governed by
 * `WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS` (the same env var the
 * default-view stats helper reads). Mirrors
 * `readUndoStagingSweepIntervalMs` in default-view.ts so the two
 * stats endpoints report the same interval the janitor is actually
 * ticking at.
 */
function readUnhideUndoSweepIntervalMs(): number {
  const janitorEnv = Number(
    process.env["WEBHOOK_UNDO_STAGING_JANITOR_INTERVAL_MS"],
  );
  if (Number.isFinite(janitorEnv) && janitorEnv > 0) {
    return Math.floor(janitorEnv);
  }
  return DEFAULT_UNHIDE_UNDO_SWEEP_INTERVAL_MS;
}

const DEFAULT_UNHIDE_UNDO_SWEEP_INTERVAL_MS = 60_000;

/**
 * Task #683: delete every `webhook_saved_view_undo_staging` row whose
 * `expires_at` is in the past. Mirrors `sweepExpiredUnhideUndoEntries`
 * above and the default-view sweeper (`sweepExpiredUndoEntries` in
 * default-view.ts, Task #539): the opportunistic in-line sweeps inside
 * the per-user and shared chip-delete paths keep the table bounded on
 * a busy org, while this background helper (driven by the shared
 * janitor in `undo-staging-janitor.ts`) closes the gap for dormant orgs
 * whose admins delete a chip once a quarter and never trigger another
 * delete to evict the prior row. Returns the number of rows actually
 * deleted so the janitor can record per-table counts on its tick log;
 * on an idle deployment this is almost always 0.
 *
 * Bounded by the existing `webhook_saved_view_undo_staging_expires_idx`,
 * so the cost stays flat even when a burst of deletes briefly inflates
 * the table.
 */
export async function sweepExpiredSavedViewUndoEntries(): Promise<number> {
  await bootstrapSavedViews();
  const r = await db.execute(sql`
    DELETE FROM webhook_saved_view_undo_staging
    WHERE expires_at <= NOW()
    RETURNING token
  `);
  return (r as unknown as { rows: unknown[] }).rows.length ?? 0;
}
