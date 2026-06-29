import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import { render, screen, cleanup, fireEvent, within, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const NOW = new Date("2026-04-23T12:00:00Z").getTime();

interface RetentionStats {
  retentionDays: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  purgeIntervalMs: number;
  lastPurgeBytesCleared: number;
  cumulativeBytesReclaimed: number;
  purgedCount: number;
  totalDeliveries: number;
  stalls24h: number;
  recentTicks: Array<{
    ranAt: string;
    cleared: number;
    durationMs: number;
    success: boolean;
  }>;
  bytesHeld: number;
  bytesHeldWarnThreshold: number;
  // Task #366: API process uptime in ms. The component's no-tick stall
  // banner is gated on this value (instead of `performance.now()`) so
  // the warning surfaces consistently regardless of when the page was
  // opened. Default fixtures keep this at 0 so the existing tests —
  // which neither set `lastPurgeAt` nor want the banner — still pass.
  processUptimeMs: number;
  // Task #1432: the outcome of the purger's most recent tick. When
  // `"error"`, `purgeStaleness` short-circuits to the red error banner
  // and surfaces `lastTickError` to admins. Default fixtures keep these
  // null so the existing stall/no-tick tests aren't affected.
  lastTickStatus: "ok" | "error" | null;
  lastTickError: string | null;
}

const baseRetentionStats: Omit<
  RetentionStats,
  "lastPurgeAt" | "lastPurgeCleared" | "purgeIntervalMs" | "purgedCount" | "totalDeliveries" | "retentionDays"
> = {
  lastPurgeBytesCleared: 0,
  cumulativeBytesReclaimed: 0,
  stalls24h: 0,
  recentTicks: [],
  bytesHeld: 0,
  bytesHeldWarnThreshold: 1_000_000_000,
  processUptimeMs: 0,
  lastTickStatus: null,
  lastTickError: null,
};

let retentionStats: RetentionStats;

// Counts saved-views mutations (POST/PUT/DELETE) seen by the
// suite-wide authFetch mock — used by the chip-row keyboard cancel
// tests to assert that no commit fires along the cancel branches.
// Excludes the `/events` and `/default-view` sub-resources, which
// are unrelated server stats / preference endpoints, but includes
// both the personal `replace=true` POST and the pinned
// `/shared-prefs-order` PUT so a regression that cross-wires either
// cancel into the wrong commit path is caught.
const countSavedViewsWriteCalls = (
  mock: ReturnType<typeof vi.fn>,
): number =>
  mock.mock.calls.filter(([url, init]) => {
    if (typeof url !== "string") return false;
    if (!url.includes("/public-api/webhooks/saved-views")) return false;
    if (url.includes("/events")) return false;
    if (url.includes("/default-view")) return false;
    const method = (init as RequestInit | undefined)?.method?.toUpperCase();
    return method === "POST" || method === "PUT" || method === "DELETE";
  }).length;

// Task #484 — captured POST bodies sent to the filter-rescue
// instrumentation endpoint, plus the canned response served for the
// top-3 GET. Tests reset both in afterEach via the global cleanup.
type RescueEventCapture = {
  surface: "deliveries" | "subscriptions";
  action: "shown" | "reset";
  filterShape: Record<string, unknown>;
  filterSignature: string;
};
const filterRescueEvents: RescueEventCapture[] = [];
let filterRescueTopResponse: {
  windowDays: number;
  totals: { deliveries: number; subscriptions: number };
  combos: Array<{
    surface: "deliveries" | "subscriptions";
    filterShape: Record<string, unknown>;
    filterSignature: string;
    shownCount: number;
    resetCount: number;
    totalCount: number;
    lastSeenAt: string;
  }>;
} = { windowDays: 30, totals: { deliveries: 0, subscriptions: 0 }, combos: [] };

// Task #652 — per-test fixture for the filter-rescue retention-stats
// endpoint so the new disarm-indicator tests (and any future ones)
// can drive `purgerDisarmed`, `lastTickStatus`, etc. without
// re-implementing the mock router. Defaults match the original
// hardcoded payload (purger armed, no tick on record) so unrelated
// tests render exactly as before. Reset in afterEach.
type FilterRescueRetentionStatsFixture = {
  retentionDays: number;
  purgeIntervalMs: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  totalEvents: number;
  oldestEventAt: string | null;
  processUptimeMs: number;
  lastTickStatus: "ok" | "error" | null;
  lastTickAt: string | null;
  lastTickError: string | null;
  consecutiveFailures: number;
  purgerDisarmed: boolean;
};
const defaultFilterRescueRetentionStats = (): FilterRescueRetentionStatsFixture => ({
  retentionDays: 90,
  purgeIntervalMs: 24 * 60 * 60_000,
  lastPurgeAt: null,
  lastPurgeCleared: 0,
  totalEvents: 0,
  oldestEventAt: null,
  processUptimeMs: 0,
  lastTickStatus: null,
  lastTickAt: null,
  lastTickError: null,
  consecutiveFailures: 0,
  purgerDisarmed: false,
});
let filterRescueRetentionStatsResponse: FilterRescueRetentionStatsFixture =
  defaultFilterRescueRetentionStats();

// Task #708: per-test fixture for the filter-rescue digest log table.
let filterRescueDigestLogEntries: Array<{
  orgId: number;
  orgName: string | null;
  periodId: string;
  comboCount: number;
  deliveriesTotal: number;
  subscriptionsTotal: number;
  recipientCount: number;
  status: string;
  sentAt: string;
}> = [];

// Default fixture for the shared-view events retention sub-card (Task
// #320). The card renders unconditionally inside the Delivery body
// retention card so every existing test now sees a request to the
// new endpoint. Defaults: 30-day window, 24h interval, no rows in
// the org and no prune tick on record — i.e. a freshly-deployed
// system that hasn't run the purger yet. Tests that want to
// exercise the staleness warning or non-empty stats can overwrite
// this in their `beforeEach` before calling renderPage().
let sharedViewEventsStats: {
  retentionDays: number;
  purgeIntervalMs: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  totalEvents: number;
  oldestEventAt: string | null;
  // Task #366: API process uptime in ms. The component's no-tick stall
  // banner is gated on this value rather than `performance.now()`.
  // Default to 0 so existing tests that omit `lastPurgeAt` don't trip
  // the banner; tests that want it can override the fixture.
  processUptimeMs: number;
} = {
  retentionDays: 30,
  purgeIntervalMs: 24 * 60 * 60_000,
  lastPurgeAt: null,
  lastPurgeCleared: 0,
  totalEvents: 0,
  oldestEventAt: null,
  processUptimeMs: 0,
};

// Task #881: per-test fixture for the GET
// /public-api/webhooks/top-bytes-held endpoint that powers the
// noisiest-subscriptions panel on the retention card. Defaults to an
// empty rows array so unrelated tests render the panel as the
// "no un-purged bytes" empty state when their fixture happens to
// trip the bytesHeld threshold. The new link-target test sets a
// non-empty rows array so it can assert each row links to
// `/admin/webhooks/<id>`. Reset to the empty default in afterEach.
let topBytesHeldResponse: {
  limit: number;
  rows: Array<{
    id: number;
    url: string;
    branchId: number | null;
    bytesHeld: number;
    deliveryRows: number;
    lastDeliveryAt: string | null;
  }>;
} = { limit: 5, rows: [] };

// Task #310: tests can populate this to make the mocked GET
// /public-api/webhooks/default-view return a saved view plus the
// "when + from where" metadata that the chip's tooltip surfaces.
// Defaults to null so the existing tests (which expect no chip) keep
// behaving as before.
let defaultViewResponse: {
  view: {
    subSort: string | null;
    minMb: string;
    minRows: string;
    subUrlQuery: string;
    pageSize: number;
  } | null;
  updatedAt: string | null;
  deviceLabel: string | null;
} = { view: null, updatedAt: null, deviceLabel: null };

// Task #440: per-test override for the PUT /public-api/webhooks/default-view
// response so tests can drive the OCC stale_default_view collision
// branch (HTTP 409 with a `current` payload). Defaults to null so
// existing tests keep getting the catch-all 200 reply that mirrors
// the GET shape.
let defaultViewPutHandler:
  | ((body: Record<string, unknown>) => Promise<Response>)
  | null = null;

// Task #438: per-test fixture for the GET /public-api/webhooks/default-view/history
// endpoint that the Manage views dialog hits. Defaults to an empty
// archive so the pre-#438 tests (which never opened the dialog with
// a non-empty default-view history in mind) keep seeing the same
// "no recent changes" rendering. The diff-fragment tests overwrite
// this with a populated `rows` array to drive the per-row diff
// branches added in Task #370 (cleared / none / changes).
let defaultViewHistoryResponse: {
  rows: Array<{
    id: number;
    view: {
      subSort: string | null;
      minMb: string;
      minRows: string;
      subUrlQuery: string;
      pageSize: number;
    };
    deviceLabel: string | null;
    setAt: string | null;
  }>;
  total?: number;
} = { rows: [], total: 0 };

// Task #327: counter that lets a test fail the next N saved-views POST
// requests so we can pin the inline-indicator + optimistic-chip
// behaviour added in Task #301. Reset to 0 in afterEach so unrelated
// tests aren't affected.
let savedViewsPostFailures = 0;
// Task #325: optional delay (ms) before the saved-views POST mock
// resolves. Lets the "Retry now" test observe the in-flight window
// — without it, the synchronous mock means the mutation settles
// before a follow-up user.click can happen, so the disabled state
// would never be reachable from the test. Reset to 0 in afterEach.
let savedViewsPostDelayMs = 0;

// Task #315: per-test fixture for the shared-view audit history panel.
// `head` is what the panel's primary query receives on first load (the
// includeSelf=1 page). `older` keys are the cursor (`beforeId`) value
// the panel sends and the events to return for that page — letting us
// drive the "Load older" pagination flow deterministically.
interface SharedViewEventDTO {
  id: number;
  actorUserId: number;
  actorName: string | null;
  viewName: string;
  action: "updated" | "deleted";
  createdAt: string;
  // Task #359 / #433: optional per-event filter snapshot. Tests that
  // exercise the audit panel's per-row filter summary populate this;
  // legacy tests omit it so the row falls back to the snapshot-less
  // render path.
  snapshot?: {
    subSort: string | null;
    minMb: string;
    minRows: string;
    subUrlQuery: string;
  } | null;
  // Task #439: marks rows whose snapshot was back-filled rather than
  // captured at edit time, so the audit panel renders the
  // "Approximated" badge.
  snapshotIsBackfilled?: boolean;
}
let sharedViewEventsHead: { events: SharedViewEventDTO[]; nextCursor: number; oldestId: number | null } = {
  events: [],
  nextCursor: 0,
  oldestId: null,
};
let sharedViewEventsOlder: Record<string, { events: SharedViewEventDTO[]; nextCursor: number; oldestId: number | null }> = {};
// Task #722: response the realtime toast pipeline's poll query
// (`/saved-views/events?sinceId=...`, no includeSelf) receives. The
// audit panel uses includeSelf=1 (→ `sharedViewEventsHead`); the
// toast pipeline uses this separate channel. Defaults to null so all
// other tests keep getting the empty-page reply (no spurious toasts).
let sharedViewEventsToastPoll:
  | { events: SharedViewEventDTO[]; nextCursor: number; oldestId: number | null }
  | null = null;
// Task #721: per-test fixture for the realtime shared-view *toast*
// pipeline — the non-includeSelf `/saved-views/events` poll that
// `useSavedViewEvents` drives. Distinct from `sharedViewEventsHead`
// (the includeSelf=1 audit-panel feed). Defaults to an empty batch so
// existing tests don't fire the realtime toast; the toast tests
// override it and force a refetch to deliver the batch deterministically.
// When `sharedViewEventsToastPoll` is left null, the non-includeSelf
// poll falls through to this fixture (see the `/saved-views/events`
// mock branch), so Task #721 and Task #722 tests coexist.
let sharedViewEventsPoll: { events: SharedViewEventDTO[]; nextCursor: number } = {
  events: [],
  nextCursor: 0,
};
let sharedViewsRows: Array<Record<string, unknown>> = [];
// Toggle to make the audit history endpoint return a 500 once, so the
// component's error branch surfaces. Reset to false in afterEach.
let sharedViewEventsHeadShouldFail = false;

// Task #331: tests can override this handler to control the response
// of the pinned-shared reorder PUT (success vs failure). Defaults to
// `null` so unrelated tests fall through to the catch-all `{}` reply
// and keep their pre-Task #331 behaviour.
let pinnedReorderHandler:
  | ((names: string[]) => Promise<Response>)
  | null = null;

// Per-test handlers for the chip-row "Unhide all" bulk PUT and its
// matching `/shared-prefs-bulk/undo` POST. Default `null`; the
// centralized authFetch mock falls back to a benign `{ rows: [] }`.
let sharedPrefsBulkHandler:
  | ((body: { names: string[]; hidden: boolean }) => Promise<Response>)
  | null = null;
let sharedPrefsBulkUndoHandler:
  | ((body: { token: string }) => Promise<Response>)
  | null = null;

// Task #391 / Task #945: per-test handler for the per-chip pinned-pref
// PUT (`/saved-views/shared-prefs/<name>`) used by the chip's Pin
// button and by the keyboard pin-and-place affordance for unpinned
// shared chips. The catch-all reply (`{}`) crashes
// `sharedPrefMut.onSuccess`'s `mergeSavedViews(prev, data.rows)` when
// `data.rows` is undefined, so tests that exercise the per-chip pin
// path must opt into a properly-shaped reply (and capture the PUT
// body) by setting this slot. Defaults to `null` so unrelated tests
// fall through to the catch-all unchanged. Reset in afterEach.
let sharedPrefHandler:
  | ((args: {
      name: string;
      pinned?: boolean;
      hidden?: boolean;
    }) => Promise<Response>)
  | null = null;

// Task #453: per-test fixtures for the GET /hiders endpoint that
// powers the HiddenBySharedChipPopover (Task #403). The popover is
// only covered by backend integration tests today, so the
// frontend-side contracts — lazy fetch on first open, query key
// includes the count so a teammate's hide/unhide refreshes the
// list, gating on (count > 0) AND (author || org admin) — get pinned
// here. `hidersFetchCount` lets tests assert how many round-trips
// the popover actually triggered (so a regression that turned the
// `enabled` gate inside out, or dropped the count from the query
// key, fails loudly). `hidersResponse` is the payload served by
// default; `hidersHandler` is an opt-in override that lets a single
// test return a 500 for the error-branch assertion or vary the
// payload across reopens. `hidersResponseDelayMs` keeps the loading
// branch observable from a synchronous assertion (without it the
// query resolves on the same microtask as the click and the
// loading text never lands in the DOM long enough to assert on).
// All four are reset in afterEach so the next test starts clean.
let hidersFetchCount = 0;
let hidersResponse: {
  hiders: Array<{
    userId: number;
    name: string | null;
    hiddenAt: string;
    reason?: string | null;
  }>;
} = { hiders: [] };
let hidersHandler:
  | ((url: string) => Promise<Response>)
  | null = null;
let hidersResponseDelayMs = 0;

// Task #480: mock-owned store of shared (org-scope) saved views,
// mirroring the real server's separate shared-rows table. The
// page's localStorage write-through cache only owns personal rows
// in production — shared rows live in a table the client cannot
// mutate — so the GET and POST(replace) handlers below now read
// shared rows from this dedicated store instead of pulling them
// out of LS on every request. That removes the race that Task #415
// papered over (the LS-driven branch echoed the page's optimistic
// reshuffle back over a failure-path rollback whenever POST
// resolved AFTER a failing pinned PUT) without needing a per-test
// opt-in snapshot.
//
// Seeding model: lazily initialised from any org-scope rows already
// present in `hims.webhookSubs.savedViews` on the first
// /saved-views access of the test. That keeps existing tests that
// pre-seed shared chips via `window.localStorage.setItem(...)`
// working with no extra setup — they continue to write the full
// row set into LS, and the mock copies the org-scope subset into
// this store the first time the page asks for /saved-views. After
// that the store is the source of truth for shared rows and the
// page's LS writes can no longer perturb them, exactly as in
// production. Reset to `null` in afterEach so the next test starts
// from a clean slate.
let mockSharedRows: Array<Record<string, unknown>> | null = null;

function ensureMockSharedRows(): Array<Record<string, unknown>> {
  if (mockSharedRows != null) return mockSharedRows;
  const ls = window.localStorage.getItem("hims.webhookSubs.savedViews");
  let rows: Array<Record<string, unknown>> = [];
  if (ls) {
    try {
      const parsed = JSON.parse(ls);
      if (Array.isArray(parsed)) {
        rows = parsed.filter(
          (r): r is Record<string, unknown> =>
            !!r &&
            typeof r === "object" &&
            (r as { scope?: string }).scope === "org",
        );
      }
    } catch {
      rows = [];
    }
  }
  mockSharedRows = rows;
  return mockSharedRows;
}

// Task #356: per-test fixture for the GET /public-api/webhooks
// listSubscriptions response. Defaults to `{ rows: [] }` so the
// pre-#356 tests keep seeing the same "empty list, no banner"
// shape (subsTotal === 0). The filter-hidden banner test sets
// `total > 0` with an empty `rows` slice to simulate the real
// rehydration foot-gun where the saved filter eliminates every
// row from the page.
let subsListResponse: Record<string, unknown> = { rows: [] };

// Task #414: per-test fixture for the GET
// /public-api/webhooks/deliveries response. Defaults to the same
// "empty list, no banner" shape (unfilteredTotal === 0) the mock
// has always returned so existing tests don't see a new banner.
// The filter-hidden banner test sets `unfilteredTotal > 0` with an
// empty `rows` slice to simulate a localStorage-rehydrated filter
// eliminating every delivery from the page.
let deliveriesListResponse: Record<string, unknown> = {
  rows: [],
  total: 0,
  unfilteredTotal: 0,
  limit: 50,
  offset: 0,
};

// Task #524: per-test fixture for the GET
// /public-api/webhooks/audit-history/filters response. Task #417
// promoted the audit-panel filter set from device-local localStorage
// to per-user server storage; the page's hydration effect reads
// `data.filters.actorUserId` and would crash on an undefined `filters`
// slot if the catch-all `{}` reply ever reached it. Default to the
// blank, fully-populated bundle so the entire suite renders cleanly
// without opting in. Tests that want to assert "server already has
// filters set" can override this in their own setup the same way
// `subsListResponse`, `sharedViewEventsHead`, etc. are overridden;
// the reset in afterEach below scrubs the override between tests.
let auditHistoryFiltersResponse: { filters: Record<string, unknown> } = {
  filters: {
    actorUserId: null,
    viewName: "",
    action: "all",
    fromDate: "",
    toDate: "",
  },
};

// Task #250: per-test fixtures for the new "Slow `/v1/bills` calls"
// audit-log card rendered next to Recent deliveries. Defaults match
// the server bootstrap (empty log + 250ms threshold + sample-rate
// 1.0) so every existing test renders cleanly without opting in.
// `slowQueriesConfigPuts` captures every PUT body so the Save-flow
// test can assert what the page sent. Resets are wired in beside the
// other deliveries-tab fixtures in the existing afterEach.
interface SlowBillsRow {
  id: number;
  branch_id: number | null;
  api_key_id: number | null;
  api_key_name: string | null;
  filters: Record<string, unknown>;
  db_time_ms: number;
  row_count: number;
  top_node_type: string | null;
  plan_summary: string;
  indexes_used: string[];
  seq_scan: boolean;
  created_at: string;
}
let slowQueriesListResponse: {
  rows: SlowBillsRow[];
  total: number;
  limit: number;
  offset: number;
} = { rows: [], total: 0, limit: 25, offset: 0 };
let slowQueriesConfig: { thresholdMs: number; sampleRate: number; retentionDays: number } = {
  thresholdMs: 250,
  sampleRate: 1,
  retentionDays: 30,
};
let slowQueriesConfigPuts: Array<{ thresholdMs: number; sampleRate: number; retentionDays?: number }> = [];
// Task #842 — slow-query log retention stats (mirrors the deliveries
// retention card). Distinct from the webhook `retentionStats` fixture
// above because the slow-query stats expose `totalRows`/`cumulativeCleared`
// rather than the deliveries-specific byte fields.
let slowQueriesRetentionStats: {
  retentionDays: number;
  purgeIntervalMs: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  cumulativeCleared: number;
  totalRows: number;
  bytesHeld: number;
} = {
  retentionDays: 30,
  purgeIntervalMs: 3_600_000,
  lastPurgeAt: null,
  lastPurgeCleared: 0,
  cumulativeCleared: 0,
  totalRows: 0,
  bytesHeld: 0,
};

// Task #843: per-id slow-query detail (full EXPLAIN plan + rendered SQL).
// `slowQueryDetailById` maps a row id to the detail payload the drawer
// fetches when "Details" is clicked. Reset in the existing afterEach.
interface SlowBillsDetail extends SlowBillsRow {
  plan_json: unknown | null;
  sql_text: string | null;
  sql_params: unknown[] | null;
}
let slowQueryDetailById: Record<number, SlowBillsDetail> = {};

// Task #364: when set, GET /public-api/webhooks/saved-views returns
// this payload instead of falling through to the localStorage-backed
// default. Lets the pending-delete-tombstone tests replay a "stale"
// payload that still carries the just-deleted row independently of
// what the page's own LS write-through has done in the meantime.
// Reset to null in afterEach.
let savedViewsGetOverride: { rows: Array<Record<string, unknown>> } | null = null;
// Task #364: counter that lets a test fail the next N saved-views
// DELETE requests so we can pin the tombstone-release-on-failure
// branch (the chip must stay on screen and a subsequent refetch
// keeps it there). Reset to 0 in afterEach.
let savedViewsDeleteFailures = 0;
// Task #432: optional delay (ms) before any saved-views DELETE
// resolves. Lets a test stretch the in-flight window so it can
// click Cancel + drive a refetch BEFORE the in-flight DELETE
// settles into onError (where the failure-path tombstone release
// would otherwise mask the cancel-branch release this test pins).
// Reset to 0 in afterEach.
let savedViewsDeleteDelayMs = 0;

// Task #264: per-test override for /public-api/webhooks/purge-history
// so the diagnostics-dialog test can drive a non-empty + mixed
// success/failure history without affecting unrelated tests. Defaults
// to null so the catch-all branch keeps returning the existing empty
// `{ runs: [], cap: 0, batchCap: 0 }` shape.
let purgeHistoryRunsOverride:
  | {
      runs: Array<{
        ranAt: string;
        cleared: number;
        durationMs: number;
        status: "ok" | "error";
        error: string | null;
      }>;
      cap: number;
      batchCap: number;
    }
  | null = null;

// Task #874: same per-test override but for the shared-view-events
// purger's history endpoint. Lets the new shared-view-events
// diagnostics-dialog test drive its own non-empty + mixed payload
// independently from the delivery-body fixture above so the two
// dialogs' tests don't accidentally share state.
let sharedViewEventsPurgeHistoryRunsOverride:
  | {
      runs: Array<{
        ranAt: string;
        cleared: number;
        durationMs: number;
        status: "ok" | "error";
        error: string | null;
      }>;
      cap: number;
      batchCap: number;
    }
  | null = null;

// Task #912: same per-test override but for the filter-rescue purger's
// history endpoint (`/public-api/webhooks/filter-rescue/purge-history`).
// The filter-rescue purger has no per-tick history table on the
// server (the singleton state row is the only source), so the runs
// array typically holds at most a single synthesized entry — but the
// fixture is shaped like the other two purgers so the
// `PurgeTickDiagnosticsDialog` reuse path is exercised verbatim.
let filterRescuePurgeHistoryRunsOverride:
  | {
      runs: Array<{
        ranAt: string;
        cleared: number;
        durationMs: number;
        status: "ok" | "error";
        error: string | null;
      }>;
      cap: number;
      batchCap: number;
    }
  | null = null;

// Task #1296: per-test override for the org-admin only purger-digest
// activity card (`/admin/webhook-purger-digest-activity`). Lets the
// new vs-previous-24h delta-arrow tests drive a `previous` block with
// counts that differ from the current window so the regression vs
// improvement colour/arrow branches can be asserted, without bleeding
// into the dozens of other tests that rely on the catch-all empty
// fixture below. Defaults to null so the existing no-delta branch is
// the default for every other test.
type PurgerActivityBlock = {
  ticks: number;
  cleared: number;
  avgDurationMs: number;
  failures: number;
  nearCap: number;
  lastRanAt: string | null;
  batchCap: number;
};
let purgerDigestActivityOverride:
  | {
      windowFrom: string;
      windowTo: string;
      deliveryBody: PurgerActivityBlock;
      sharedViewEvents: PurgerActivityBlock;
      previous?: {
        deliveryBody: PurgerActivityBlock;
        sharedViewEvents: PurgerActivityBlock;
      };
    }
  | null = null;

// Task #1328: per-test override for the org-admin "Last digest sent"
// line + its Task #1285 amber "Digest overdue" chip. The default
// catch-all returns `{}` which leaves `lastPurgerDigestEntry` null
// (so the chip never renders) — these overrides let the new tests
// drive a stale-vs-recent `sentAt` and a schedule that the tooltip
// can quote back.
let purgerDigestLogOverride:
  | {
      entries: Array<{
        digestDate: string;
        periodId: string;
        status: string;
        recipients: number;
        sentAt: string;
      }>;
    }
  | null = null;
let purgerDigestSettingsOverride:
  | {
      enabled: boolean;
      frequency: "daily";
      hourOfDay: number;
      minuteOfHour: number;
      timezone: string;
    }
  | null = null;

// Task #1313: per-test fixture for the org-admin only delivery alert
// thresholds card (`GET /public-api/webhooks/delivery-alert-thresholds`,
// added in Task #1289). The page reads
// `data.thresholds.envDefaults.consecFailures` etc. when rendering, so
// the catch-all `{}` reply crashes any test that flips `mockedRoles`
// to `["org_admin"]`. The default below mirrors the
// `DeliveryAlertThresholdsDTO` shape in WebhookSubscriptions.tsx with
// every override left null (so the page reads the env-default branch
// uniformly) and limits matching the backend bootstrap. Reset in the
// existing afterEach blocks alongside the other catch-all fixtures.
type DeliveryAlertThresholdsFixture = {
  thresholds: {
    orgId: number;
    overrides: {
      consecFailures: number | null;
      failureHours: number | null;
      cooldownHours: number | null;
    };
    effective: {
      consecFailures: number;
      failureHours: number;
      cooldownHours: number;
    };
    envDefaults: {
      consecFailures: number;
      failureHours: number;
      cooldownHours: number;
    };
    updatedAt: string | null;
    updatedByUserId: number | null;
  };
  limits: {
    consecFailures: { min: number; max: number };
    failureHours: { min: number; max: number };
    cooldownHours: { min: number; max: number };
  };
};
const defaultDeliveryAlertThresholdsResponse =
  (): DeliveryAlertThresholdsFixture => ({
    thresholds: {
      orgId: 1,
      overrides: {
        consecFailures: null,
        failureHours: null,
        cooldownHours: null,
      },
      effective: {
        consecFailures: 3,
        failureHours: 24,
        cooldownHours: 6,
      },
      envDefaults: {
        consecFailures: 3,
        failureHours: 24,
        cooldownHours: 6,
      },
      updatedAt: null,
      updatedByUserId: null,
    },
    limits: {
      consecFailures: { min: 1, max: 100 },
      failureHours: { min: 1, max: 720 },
      cooldownHours: { min: 1, max: 168 },
    },
  });
let deliveryAlertThresholdsResponse: DeliveryAlertThresholdsFixture =
  defaultDeliveryAlertThresholdsResponse();

// Task #782: canonical event catalogue served at
// GET /public-api/webhooks/event-catalog. Mirrors the server's
// ALL_WEBHOOK_EVENT_NAMES (live names only) + the retired→canonical
// map. Deliberately excludes billing.posted / billing.paid from
// `events` so the picker can never offer them.
interface EventCatalogFixture {
  events: { name: string; scope: "branch" | "org" | "either" }[];
  retired: Record<string, string>;
}
const defaultEventCatalogResponse = (): EventCatalogFixture => ({
  events: [
    { name: "patient.created", scope: "branch" },
    { name: "visit.updated", scope: "branch" },
    { name: "bill.created", scope: "branch" },
    { name: "bill.paid", scope: "branch" },
    { name: "ping.test", scope: "either" },
  ],
  retired: { "billing.posted": "bill.created", "billing.paid": "bill.paid" },
});
let eventCatalogResponse: EventCatalogFixture = defaultEventCatalogResponse();

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(async (url: string, init?: RequestInit) => {
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const method = (init?.method ?? "GET").toUpperCase();
    // Task #364: saved-views DELETE failure quota. The page calls
    // `/saved-views/<name>` (with an optional ?scope=org); fail the
    // next N matching DELETEs so we can pin the
    // release-tombstone-on-error branch deterministically. Matched
    // before the generic POST/GET blocks below since the URL also
    // contains "/saved-views".
    if (
      method === "DELETE" &&
      /\/public-api\/webhooks\/saved-views\/[^/?]+/.test(url) &&
      savedViewsDeleteFailures > 0
    ) {
      // Task #432: stretch the in-flight window when a test arms
      // the delay so it can click Cancel + drive a refetch BEFORE
      // the eventual onError releases the tombstone.
      if (savedViewsDeleteDelayMs > 0) {
        await new Promise((r) => setTimeout(r, savedViewsDeleteDelayMs));
      }
      savedViewsDeleteFailures -= 1;
      return json({ error: "internal" }, 500);
    }
    // Saved-views upserts (Task #301 / #327). Fail the next N POSTs
    // when a test has armed the counter, otherwise echo the request
    // body back as a successful response so the optimistic chip is
    // replaced by an authoritative server row.
    if (
      url.includes("/public-api/webhooks/saved-views") &&
      !url.includes("/events") &&
      !url.includes("/shared-prefs") &&
      !url.includes("/default-view") &&
      method === "POST"
    ) {
      if (savedViewsPostDelayMs > 0) {
        await new Promise((r) => setTimeout(r, savedViewsPostDelayMs));
      }
      if (savedViewsPostFailures > 0) {
        savedViewsPostFailures -= 1;
        return json({ error: "internal" }, 500);
      }
      try {
        const body = JSON.parse((init?.body as string) ?? "{}") as {
          replace?: boolean;
          views?: unknown[];
          [k: string]: unknown;
        };
        if (body.replace) {
          // Task #480: the real /saved-views replace endpoint only
          // owns personal (user-scope) rows but joins shared/org rows
          // back into its response from a separate table the page
          // can't mutate. Mirror that here by appending the shared
          // rows from the mock-owned store (see `mockSharedRows`
          // above) — the store's order is the authoritative
          // pin_sort_order, so a POST that resolves AFTER an
          // optimistic reshuffle won't clobber a failure-path
          // rollback the way the old LS-driven branch did.
          const sharedRows = ensureMockSharedRows();
          return json({ rows: [...(body.views ?? []), ...sharedRows] });
        }
        return json({
          rows: [{ ...body, updatedAt: new Date().toISOString() }],
        });
      } catch {
        return json({ rows: [] });
      }
    }
    // Shared-view events retention card (Task #320) hits its own
    // endpoint; serve a stable default fixture so the existing tests
    // don't have to set it up explicitly. Tests that want to assert
    // the new card's behaviour can override `sharedViewEventsStats`.
    if (url.includes("/shared-view-events/retention-stats")) {
      return json(sharedViewEventsStats);
    }
    // Task #484 — instrumentation endpoint for the rescue banners.
    // POST captures the event so tests can assert the shape we sent;
    // GET returns the canned top-3 fixture for the org-admin panel.
    // Match this BEFORE the catch-all so the org-admin panel test can
    // see canned combos and the per-banner tests can assert on the
    // POST capture without the URL falling through to `{}`.
    if (url.includes("/public-api/webhooks/filter-rescue-events/top")) {
      return json(filterRescueTopResponse);
    }
    if (
      url.includes(
        "/public-api/webhooks/filter-rescue-events/retention-stats",
      )
    ) {
      return json(filterRescueRetentionStatsResponse);
    }
    if (url.includes("/admin/webhook-filter-rescue-digest-log")) {
      return json({ entries: filterRescueDigestLogEntries });
    }
    if (url.includes("/public-api/webhooks/filter-rescue-events")) {
      if (method === "POST") {
        try {
          const body = JSON.parse((init?.body as string) ?? "{}") as RescueEventCapture;
          filterRescueEvents.push(body);
        } catch {
          /* malformed body — production server returns 204 too */
        }
        return new Response(null, { status: 204 });
      }
    }
    // Task #524: the audit-history/filters endpoint is hit on every
    // mount via the auditHistoryFiltersQuery (Task #417). Without an
    // explicit route the catch-all `{}` reply surfaces as
    // `data.filters === undefined` and crashes the hydration effect
    // when it calls `isBlankHistoryFilters(server)`, taking the entire
    // suite down. Read the fixture so individual tests can override
    // the server-side filter bundle (reset in afterEach below). The
    // PUT/DELETE branches just need to succeed so the page's
    // change-pusher and Clear-filters paths don't explode either.
    if (url.includes("/public-api/webhooks/audit-history/filters")) {
      if (method === "PUT" || method === "DELETE") return json({ ok: true });
      return json(auditHistoryFiltersResponse);
    }
    // Task #842 — slow-query log retention stats. Must be matched BEFORE
    // the generic `/retention-stats` catch-all below (which returns the
    // deliveries `retentionStats` shape that lacks `totalRows`/
    // `cumulativeCleared` and would crash the slow-query stats block).
    if (url.includes("/public-api/bills/slow-queries/retention-stats")) {
      return json(slowQueriesRetentionStats);
    }
    if (url.includes("/retention-stats")) return json(retentionStats);
    // Task #881 — noisiest-subscriptions panel feed. Match BEFORE the
    // generic /public-api/webhooks branch so the new link-target test
    // can drive a non-empty `rows` payload through the panel without
    // the URL falling through to the catch-all `{}` reply (which
    // would hydrate as an empty list and skip the link assertions).
    if (url.includes("/public-api/webhooks/top-bytes-held")) {
      return json(topBytesHeldResponse);
    }
    // Task #782: canonical event catalogue feeding the create/edit
    // event pickers.
    if (url.includes("/public-api/webhooks/event-catalog")) {
      return json(eventCatalogResponse);
    }
    // Task #250: slow `/v1/bills` audit log + per-org config. The card
    // sits next to Recent deliveries, so every renderPage() now hits
    // these two URLs on mount. Defaults match the server: empty log +
    // 250ms threshold + sample-rate 1.0. Tests that want to exercise
    // the rendered table or the Save flow can override the fixtures
    // in their beforeEach (resets are wired into the existing afterEach
    // below alongside the other deliveries-tab fixtures).
    if (url.includes("/public-api/bills/slow-queries/config")) {
      if (method === "PUT") {
        try {
          const body = JSON.parse(((init?.body as string) ?? "{}")) as {
            thresholdMs: number;
            sampleRate: number;
            retentionDays?: number;
          };
          slowQueriesConfig = {
            thresholdMs: body.thresholdMs,
            sampleRate: body.sampleRate,
            retentionDays:
              typeof body.retentionDays === "number"
                ? body.retentionDays
                : slowQueriesConfig.retentionDays,
          };
          slowQueriesConfigPuts.push(body);
        } catch {
          /* malformed body — fall through to existing config */
        }
        return json(slowQueriesConfig);
      }
      return json(slowQueriesConfig);
    }
    // Task #843: drill-in detail. Match the `/slow-queries/<id>` shape
    // BEFORE the generic list branch below (the list URL has no trailing
    // id segment). 404 when the id isn't in the fixture map.
    {
      const detailMatch = url.match(/\/public-api\/bills\/slow-queries\/(\d+)(?:\?|$)/);
      if (detailMatch) {
        const id = Number(detailMatch[1]);
        const detail = slowQueryDetailById[id];
        if (detail) return json(detail);
        return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
      }
    }
    if (url.includes("/public-api/bills/slow-queries")) {
      return json(slowQueriesListResponse);
    }
    // The "Replay backfill" card reads `data.lastRunRows.toLocaleString()`
    // (and cumulativeRows/runCount/lastRunDurationMs) without optional
    // chaining, so without this branch the request fell through to the
    // catch-all `{}` (truthy but missing the numeric fields) and crashed
    // the whole page on render — same failure mode documented for the
    // sweep-stats cards above. Serve a well-typed "never run" payload.
    if (url.includes("/webhooks/admin/signed-at-backfill-status")) {
      return json({
        lastRunAt: null,
        lastRunRows: 0,
        lastRunDurationMs: 0,
        cumulativeRows: 0,
        runCount: 0,
      });
    }
    // The redaction-keys card reads `data.keys.join("\n")` (and
    // defaults/maxKeys/maxKeyLength) without optional chaining. Without
    // this branch the GET fell through to the catch-all `{}` (truthy but
    // missing `keys`) and crashed the card on render — an uncaught async
    // error that bled into whichever test was running when the query
    // resolved. Serve a well-typed payload; echo back PATCHed keys.
    if (url.includes("/admin/webhook-redaction-keys")) {
      const method = (init?.method ?? "GET").toUpperCase();
      const defaults = ["authorization", "cookie", "set-cookie", "x-api-key"];
      if (method === "PATCH") {
        let keys: string[] = defaults;
        try {
          const body = JSON.parse(((init?.body as string) ?? "{}")) as { keys?: string[] };
          if (Array.isArray(body.keys)) keys = body.keys;
        } catch {
          /* malformed body — keep defaults */
        }
        return json({ keys, defaults, maxKeys: 50, maxKeyLength: 100 });
      }
      return json({ keys: defaults, defaults, maxKeys: 50, maxKeyLength: 100 });
    }
    if (url.includes("/deliveries")) return json(deliveriesListResponse);
    // Match the more-specific sweep-stats URL BEFORE the catch-all
    // `/default-view` branch so the undo-staging sub-card receives
    // a well-typed payload (it reads `data.totalStagingRows`).
    if (url.includes("/default-view-undo/sweep-stats")) {
      return json({
        sweepIntervalMs: 60_000,
        undoWindowMs: 5 * 60_000,
        lastRanAt: null,
        lastSuccess: null,
        lastCleared: 0,
        lastDurationMs: 0,
        lastError: null,
        totalStagingRows: 0,
        oldestExpiresAt: null,
        processUptimeMs: 0,
      });
    }
    // Sibling of the default-view-undo sweep-stats card; the bulk-unhide
    // undo-staging sub-card fetches its own `/unhide-undo/sweep-stats`
    // endpoint (distinct from the default-view sweep above). Its
    // "Staged rows" tile reads `data.totalStagingRows` without an
    // optional chain, so without this branch the request fell through to
    // the catch-all `{}` (truthy but lacking `totalStagingRows`) and
    // crashed on `data.totalStagingRows.toLocaleString()` once any test
    // let the query resolve. Serve a well-typed payload matching the
    // default-view sweep shape.
    if (url.includes("/unhide-undo/sweep-stats")) {
      return json({
        sweepIntervalMs: 60_000,
        undoWindowMs: 5 * 60_000,
        lastRanAt: null,
        lastSuccess: null,
        lastCleared: 0,
        lastDurationMs: 0,
        lastError: null,
        totalStagingRows: 0,
        oldestExpiresAt: null,
        processUptimeMs: 0,
      });
    }
    // Task #438: serve the dialog's archive list from a dedicated
    // fixture so the diff-fragment tests can pin per-row comparisons.
    // Matched BEFORE the generic `/default-view` branch below since
    // its URL also contains "/default-view"; restricted to GET so the
    // POST `/default-view/history/undo` path still falls through to
    // the catch-all (which echoes a benign 200).
    if (
      url.includes("/default-view/history") &&
      (init?.method ?? "GET").toUpperCase() === "GET"
    ) {
      return json(defaultViewHistoryResponse);
    }
    if (url.includes("/default-view")) {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PUT" && defaultViewPutHandler) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return defaultViewPutHandler(body);
      }
      return json(defaultViewResponse);
    }
    // Task #331: shared-pin reorder PUT — must be matched BEFORE the
    // generic /saved-views CRUD block below since its URL also
    // contains "/saved-views". Tests that exercise the reorder set
    // `pinnedReorderHandler` to control success/failure; otherwise we
    // fall through and the route ends up at the catch-all `{}` reply.
    if (url.includes("/saved-views/shared-prefs-order") && pinnedReorderHandler) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const names: string[] = Array.isArray(body.names) ? body.names : [];
      return pinnedReorderHandler(names);
    }
    // /undo first — the suffix also satisfies `/shared-prefs-bulk`.
    // Default empty replies keep stray hits from crashing the page.
    if (url.includes("/saved-views/shared-prefs-bulk/undo")) {
      if (sharedPrefsBulkUndoHandler) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return sharedPrefsBulkUndoHandler(body);
      }
      return json({ ok: true, restored: 0, rows: [] });
    }
    if (url.includes("/saved-views/shared-prefs-bulk")) {
      if (sharedPrefsBulkHandler) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const names: string[] = Array.isArray(body.names) ? body.names : [];
        const hidden: boolean = body.hidden === true;
        return sharedPrefsBulkHandler({ names, hidden });
      }
      return json({ rows: [] });
    }
    // Task #391 / Task #945: per-chip pinned-pref PUT —
    // `/saved-views/shared-prefs/<name>` (matched AFTER `-order`
    // and `-bulk` above so those longer suffixes don't fall through
    // here). Tests that exercise the per-chip pin path set
    // `sharedPrefHandler` to capture the body + return a
    // properly-shaped `{ rows: [...] }` reply; otherwise we fall
    // through to the catch-all `{}` (which crashes
    // `mergeSavedViews` if the test actually fires the mutation —
    // see the slot's declaration comment above).
    if (
      url.includes("/saved-views/shared-prefs/") &&
      (init?.method ?? "GET").toUpperCase() === "PUT" &&
      sharedPrefHandler
    ) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      // Recover the chip name from the URL so the handler doesn't
      // also have to parse the path. `decodeURIComponent` mirrors
      // the `encodeURIComponent` the page uses to build the URL.
      const tail = url.split("/saved-views/shared-prefs/")[1] ?? "";
      const name = decodeURIComponent(tail.split("?")[0] ?? "");
      return sharedPrefHandler({
        name,
        pinned: typeof body.pinned === "boolean" ? body.pinned : undefined,
        hidden: typeof body.hidden === "boolean" ? body.hidden : undefined,
      });
    }
    // Task #453: HiddenBySharedChipPopover drill-down endpoint —
    // GET /public-api/webhooks/saved-views/<name>/hiders. Match
    // BEFORE the generic /saved-views handler below since the URL
    // also contains "/saved-views"; the count is bumped on every
    // call so tests can assert the popover only fetches lazily on
    // first open and re-fetches when the chip's hiddenByCount
    // changes (because the count is part of the React Query key).
    if (
      method === "GET" &&
      /\/public-api\/webhooks\/saved-views\/[^/?]+\/hiders(\?|$)/.test(url)
    ) {
      hidersFetchCount += 1;
      if (hidersResponseDelayMs > 0) {
        await new Promise((r) => setTimeout(r, hidersResponseDelayMs));
      }
      if (hidersHandler) return hidersHandler(url);
      return json(hidersResponse);
    }
    // Task #315: shared-view audit history endpoint. Match before the
    // generic /saved-views handler below so the events sub-path doesn't
    // get swallowed by the localStorage-driven CRUD branch.
    if (url.includes("/saved-views/events")) {
      // Toast pipeline (no includeSelf) — not exercised here, but the
      // component does kick off that query too on mount, so respond
      // with an empty page rather than letting it fall through to the
      // 200 `{}` default (which would 500-shape the toast query).
      const parsed = new URL(url, "http://x");
      const includeSelf = parsed.searchParams.get("includeSelf");
      if (includeSelf !== "1" && includeSelf !== "true") {
        // Realtime toast pipeline poll. Task #722 tests override
        // `sharedViewEventsToastPoll`; when that is left null, Task #721
        // tests' `sharedViewEventsPoll` (empty by default) is served
        // instead. Either way the toast tests deliver an events batch
        // through the same cursor/dedupe path the SSE-triggered refetch
        // uses in production.
        return json(sharedViewEventsToastPoll ?? sharedViewEventsPoll);
      }
      const beforeId = parsed.searchParams.get("beforeId");
      if (beforeId) {
        const page = sharedViewEventsOlder[beforeId];
        return json(page ?? { events: [], nextCursor: 0, oldestId: null });
      }
      if (sharedViewEventsHeadShouldFail) {
        return json({ error: "boom" }, 500);
      }
      return json(sharedViewEventsHead);
    }
    // Saved-views CRUD: the page treats this endpoint as the source of
    // truth for the chip row, so returning `{}` (the previous catch-all
    // default) crashed `setSavedViews(data.rows)` and prevented the
    // localStorage write-through that the Manage views Save flow relies
    // on. Echo the request payload as `{ rows: [...] }` so the full
    // round-trip — including persistence — can be exercised.
    if (/\/public-api\/webhooks\/saved-views(\?|$)/.test(url)) {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST") {
        const bodyRaw = typeof init?.body === "string" ? init.body : "";
        let parsed: unknown = {};
        try {
          parsed = bodyRaw ? JSON.parse(bodyRaw) : {};
        } catch {
          parsed = {};
        }
        const payload = parsed as {
          replace?: boolean;
          views?: unknown;
          name?: unknown;
          expectedUpdatedAt?: unknown;
        };
        if (payload.replace === true && Array.isArray(payload.views)) {
          return json({ rows: payload.views });
        }
        // Single-view upsert: strip the OCC token and echo the view
        // back wrapped in `{ rows: [...] }` to match the server shape.
        const { expectedUpdatedAt: _occ, ...view } = payload;
        return json({
          rows: view && typeof view.name === "string" ? [view] : [],
        });
      }
      // GET reflects whatever the localStorage write-through cache
      // currently holds — except when a Task #315 test populated the
      // sharedViewsRows fixture, in which case those rows are returned
      // directly so the matching-chip lookup for the audit-panel
      // Apply button has authoritative data without round-tripping
      // through localStorage.
      // Task #364: tests pinning the pending-delete tombstone need to
      // replay a "stale" payload that still contains a row the page
      // has already removed from its LS write-through cache. The
      // override is checked before LS so the test owns the response
      // shape regardless of what setSavedViews most recently mirrored
      // out.
      if (savedViewsGetOverride) return json(savedViewsGetOverride);
      if (sharedViewsRows.length > 0) return json({ rows: sharedViewsRows });
      // Task #480: personal (user-scope) rows come from the page's
      // LS write-through cache (so optimistic personal
      // renames/reorders survive a refetch), while shared (org-scope)
      // rows come from the mock-owned store (`mockSharedRows`) so
      // the page's LS writes can't perturb them — exactly like the
      // real server, where shared rows live in a separate table the
      // client cannot mutate. Org-scope entries that happen to sit
      // in LS (because tests still pre-seed shared chips that way)
      // are filtered out of the personal set so they don't
      // double-up with the store-backed copy.
      const ls = window.localStorage.getItem("hims.webhookSubs.savedViews");
      let lsRows: unknown[] = [];
      if (ls) {
        try {
          const parsed = JSON.parse(ls);
          if (Array.isArray(parsed)) lsRows = parsed;
        } catch {
          lsRows = [];
        }
      }
      const personal = lsRows.filter(
        (r) =>
          !(r && typeof r === "object" &&
            (r as { scope?: string }).scope === "org"),
      );
      const shared = ensureMockSharedRows();
      return json({ rows: [...personal, ...shared] });
    }
    // Task #1313: org-admin only delivery alert thresholds card
    // (Task #1289). Matched BEFORE the generic webhooks listing
    // regex so the URL doesn't fall through to subsListResponse.
    // The PUT branch echoes the current fixture back so the
    // mutation's onSuccess (which invalidates the GET) doesn't
    // crash on a `{}` reply, and tests that want to assert what
    // the page sent can spy on authFetch as usual.
    if (url.includes("/public-api/webhooks/delivery-alert-thresholds")) {
      if (method === "PUT") return json(deliveryAlertThresholdsResponse);
      return json(deliveryAlertThresholdsResponse);
    }
    if (/\/public-api\/webhooks(\?|$)/.test(url)) return json(subsListResponse);
    if (url.includes("/admin/branches")) return json([]);
    // Replay-backfill status card: the deliveries tab renders this card
    // unconditionally and reads `data.lastRunRows` with no field guard,
    // so the catch-all `{}` reply crashes the render. Answer with a
    // well-typed zero payload (same defensive pattern as the purge-
    // history / digest-activity branches above) so any test that mounts
    // the deliveries tab keeps rendering.
    if (url.includes("/public-api/webhooks/admin/signed-at-backfill-status")) {
      return json({
        lastRunAt: null,
        lastRunRows: 0,
        lastRunDurationMs: 0,
        cumulativeRows: 0,
        runCount: 0,
      });
    }
    // Redaction-keys editor card (org-admin gated). Reads `data.keys`
    // with no field guard, so the catch-all `{}` reply crashes the
    // render once a test flips `mockedRoles` to org_admin. Same
    // defensive pattern as the other deliveries-tab cards above.
    if (url.includes("/admin/webhook-redaction-keys")) {
      return json({
        keys: [],
        defaults: [],
        maxKeys: 100,
        maxKeyLength: 100,
      });
    }
    // Task #524: audit-history/filters is handled earlier (above) via
    // the `auditHistoryFiltersResponse` fixture. Keep this block free
    // of a second handler so per-test overrides flow through one path.
    // Task #500 purger snooze states — must answer with a `{ states }`
    // envelope so the org-admin gated query doesn't crash on
    // `data.states.find` when the URL falls through to the catch-all.
    // Task #491 added the PUT/DELETE branch so tests that exercise the
    // snooze/unsnooze mutations don't crash either.
    if (url.includes("/public-api/webhooks/purger-alerts")) {
      if (method === "PUT" || method === "DELETE") return json({ ok: true });
      return json({ states: [] });
    }
    // Task #491: org-admin only purge-history queries (delivery-body
    // and shared-view-events) — returning `{}` made `runs.reverse()`
    // crash when the chip-row pinned-shared keyboard-drag test
    // (which flips `mockedRoles` to `["org_admin"]`) brought the
    // queries online. A blank, well-typed payload keeps the page
    // rendering for any test that opts into org-admin without
    // otherwise overriding the purge-history fixtures.
    if (
      url.includes("/public-api/webhooks/shared-view-events/purge-history") ||
      url.includes("/public-api/webhooks/filter-rescue/purge-history") ||
      url.includes("/public-api/webhooks/purge-history")
    ) {
      // Task #264: tests that exercise the diagnostics dialog can
      // override the delivery-body purge-history payload (the
      // shared-view-events + filter-rescue sub-cards stay on the
      // empty default).
      if (
        purgeHistoryRunsOverride &&
        url.includes("/public-api/webhooks/purge-history") &&
        !url.includes("/shared-view-events/") &&
        !url.includes("/filter-rescue/")
      ) {
        return json(purgeHistoryRunsOverride);
      }
      // Task #874: same hook for the shared-view-events purger so the
      // mirror diagnostics-dialog test can drive its own fixture.
      if (
        sharedViewEventsPurgeHistoryRunsOverride &&
        url.includes("/public-api/webhooks/shared-view-events/purge-history")
      ) {
        return json(sharedViewEventsPurgeHistoryRunsOverride);
      }
      // Task #912: same hook for the filter-rescue purger's history
      // endpoint so the mirror diagnostics-dialog test can drive its
      // own fixture without leaking into the other two dialogs.
      if (
        filterRescuePurgeHistoryRunsOverride &&
        url.includes("/public-api/webhooks/filter-rescue/purge-history")
      ) {
        return json(filterRescuePurgeHistoryRunsOverride);
      }
      return json({ runs: [], cap: 0, batchCap: 0 });
    }
    // Org-admin only purger-digest activity card. Returns the same
    // shape the page expects so the .map() over both purgers doesn't
    // crash when the URL falls through to the catch-all.
    if (url.includes("/admin/webhook-purger-digest-activity")) {
      // Task #1296: per-test override wins so the new delta-arrow
      // tests can drive a `previous` block; otherwise fall through
      // to the legacy empty fixture used by every other test.
      if (purgerDigestActivityOverride) return json(purgerDigestActivityOverride);
      const empty = {
        ticks: 0,
        cleared: 0,
        avgDurationMs: 0,
        failures: 0,
        nearCap: 0,
        lastRanAt: null,
        batchCap: 0,
      };
      return json({
        windowFrom: new Date(NOW - 24 * 3600_000).toISOString(),
        windowTo: new Date(NOW).toISOString(),
        deliveryBody: empty,
        sharedViewEvents: empty,
      });
    }
    // Task #1328: org-admin "Last digest sent" line — log + settings.
    // Defaults to an empty entries list (so the line falls back to
    // "no digest has been sent yet" and the overdue chip cannot
    // render) and a benign 07:00 UTC schedule. Per-test overrides
    // drive the stale-vs-recent `sentAt` the chip's regression suite
    // pivots on.
    if (url.includes("/admin/webhook-purger-digest-log")) {
      return json(purgerDigestLogOverride ?? { entries: [] });
    }
    if (url.includes("/admin/webhook-purger-digest-settings")) {
      return json(
        purgerDigestSettingsOverride ?? {
          enabled: true,
          frequency: "daily",
          hourOfDay: 7,
          minuteOfHour: 0,
          timezone: "UTC",
        },
      );
    }
    // Task #1289 / #1309: org-admin only delivery-alert thresholds card
    // reads `data.thresholds.envDefaults` + `data.thresholds.effective`
    // unconditionally (the card is only gated on `data` being truthy).
    // The catch-all returning `{}` would crash any test that flips
    // `mockedRoles` to `org_admin`, so return a minimal-but-valid
    // shape that satisfies the placeholder reads without exercising
    // the threshold-editor code paths.
    if (url.includes("/public-api/webhooks/delivery-alert-thresholds")) {
      const t = { consecFailures: 5, failureHours: 24, cooldownHours: 6 };
      return json({
        thresholds: {
          overrides: { consecFailures: null, failureHours: null, cooldownHours: null },
          effective: t,
          envDefaults: t,
        },
        limits: {
          consecFailures: { min: 1, max: 100 },
          failureHours: { min: 1, max: 168 },
          cooldownHours: { min: 1, max: 168 },
        },
      });
    }
    // The signed-at backfill trend card (signedAtBackfillQuery) reads
    // `data.lastRunRows`/`cumulativeRows`/etc. unconditionally and calls
    // `.toLocaleString()` on them. The card is only gated on `data` being
    // truthy, so the catch-all `{}` makes those numeric reads crash on
    // every render. Return a minimal-but-valid status shape.
    if (url.includes("/public-api/webhooks/admin/signed-at-backfill-status")) {
      return json({
        lastRunAt: null,
        lastRunRows: 0,
        lastRunDurationMs: 0,
        cumulativeRows: 0,
        runCount: 0,
      });
    }
    // The WebhookRedactionKeysCard reads `data.keys.join(...)` and
    // `data.defaults` once `data` is truthy. The catch-all `{}` leaves
    // `keys`/`defaults` undefined, crashing the `.join` on every render.
    // Return a minimal-but-valid shape.
    if (url.includes("/admin/webhook-redaction-keys")) {
      return json({
        keys: [],
        defaults: [],
        maxKeys: 50,
        maxKeyLength: 100,
      });
    }
    return json({});
  }),
}));

// Task #497 / #498: tests that exercise the SSE useEffect need a
// truthy accessToken to get past the early-return guard. Hoist a
// mutable auth state so individual tests can opt in (default `null`
// mirrors the previous mock, where `accessToken` was undefined and
// the SSE loop never ran). Task #497 surfaces a "Reconnecting…"
// badge tied to `sharedSseConnected` and Task #498 adds the
// opportunistic-reconnect path; both tests share this hoisted slot.
//
// Task #491: pinned-shared keyboard drag is gated on `isOrgAdmin`
// too — its test reuses the existing `mockedRoles` slot below
// (Task #484) instead of adding a parallel role override here.
const { authState } = vi.hoisted(() => ({
  // Task #1316 — `userId` is mutable so the per-admin persistence tests
  // can simulate a different admin signing in on the same browser
  // (the purger comparison-window choice is scoped per user.id). It
  // defaults to 1 to match the long-standing branch-admin fixture, and
  // is reset to 1 in that suite's afterEach so it never leaks across
  // tests.
  authState: { accessToken: null as string | null, userId: 1 as number },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: {
      id: authState.userId,
      username: "branchadmin",
      fullName: "Branch Admin",
      email: null,
      role: "branch_admin",
      branchId: 1,
      branchName: "Main Branch",
      permissions: [],
    },
    accessToken: authState.accessToken,
    // Task #484: per-test override for role gating (org_admin top-3
    // panel; reused by Task #491's chip-row pinned-shared keyboard
    // drag test). Defaults to the empty list so `hasRole(...)`
    // returns false, matching the pre-existing branch-admin fixture.
    hasRole: (...roles: string[]) =>
      roles.some((r) => mockedRoles.includes(r)),
    hasPermission: () => true,
    isAuthenticated: true,
    isLoading: false,
  }),
}));

// Task #484 — per-test override for the auth role check. Defaults to
// the empty list so `hasRole(...)` returns false (matching the
// pre-existing branch-admin fixture); a test that needs the org-admin
// only top-3 panel can push "org_admin" into this list before
// rendering. Reset in afterEach. Hoisted so the auth `vi.mock`
// factory above (which is itself hoisted by Vitest) can close over it.
const { mockedRoles } = vi.hoisted(() => ({ mockedRoles: [] as string[] }));

// Stable toast spy so tests can assert which toast titles fire (or
// that a destructive one specifically does NOT — Task #327 replaced
// the old destructive-toast-plus-rollback pattern with an inline
// indicator). `vi.hoisted` ensures the spy exists before the
// `vi.mock` factory below runs (Task #331). Reset in afterEach so
// per-test call history starts clean.
const { toastSpy } = vi.hoisted(() => ({ toastSpy: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy, dismiss: vi.fn(), toasts: [] }),
}));

import WebhookSubscriptions, { formatSseOfflineFor } from "../WebhookSubscriptions";

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const utils = render(
    <QueryClientProvider client={qc}>
      <WebhookSubscriptions />
    </QueryClientProvider>,
  );
  // Task #364: expose the QueryClient so tests that need to drive the
  // saved-views refetch from outside the component (to simulate a
  // stale background refetch landing at a precise moment) can do so
  // without reaching into the React Query cache singleton.
  return Object.assign(utils, { qc });
}

describe("WebhookSubscriptions retention staleness", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    // Reset the per-test default-view fixture so cases that don't set
    // it explicitly start from "no chip" again.
    defaultViewResponse = { view: null, updatedAt: null, deviceLabel: null };
    // Task #440: clear the per-test PUT override so the next test
    // starts from the default 200-reply behaviour.
    defaultViewPutHandler = null;
    // Task #438: reset the default-view history fixture so the next
    // test starts with an empty archive (matching the pre-#438
    // behaviour where the dialog never surfaced the history block).
    defaultViewHistoryResponse = { rows: [], total: 0 };
    // Task #327: clear any saved-views POST-failure quota and the
    // toast call history so the next test starts from a clean slate.
    savedViewsPostFailures = 0;
    // Task #325: clear any per-test POST delay so the next test
    // doesn't inherit a slow mock.
    savedViewsPostDelayMs = 0;
    toastSpy.mockClear();
    // Task #315: reset the audit-history fixtures too.
    sharedViewEventsHead = { events: [], nextCursor: 0, oldestId: null };
    sharedViewEventsOlder = {};
    // Reset both realtime toast poll fixtures so a toast test (Task #722
    // via `sharedViewEventsToastPoll`, Task #721 via `sharedViewEventsPoll`)
    // doesn't leak its events batch into the next test's mount.
    sharedViewEventsToastPoll = null;
    sharedViewEventsPoll = { events: [], nextCursor: 0 };
    sharedViewsRows = [];
    sharedViewEventsHeadShouldFail = false;
    // Task #524: reset the audit-history/filters fixture so a test
    // that pinned a non-blank server bundle doesn't leak that into
    // the next test's hydration path.
    auditHistoryFiltersResponse = {
      filters: {
        actorUserId: null,
        viewName: "",
        action: "all",
        fromDate: "",
        toDate: "",
      },
    };
    // Task #356: reset the listSubscriptions fixture so an earlier
    // test that simulated "rows hidden by filter" doesn't leak its
    // override into unrelated cases.
    subsListResponse = { rows: [] };
    // Task #1313: reset the delivery alert thresholds fixture so an
    // earlier test that pinned an overrides shape doesn't leak into
    // the next org-admin render.
    deliveryAlertThresholdsResponse = defaultDeliveryAlertThresholdsResponse();
    // Task #782: reset the event-catalogue fixture between tests.
    eventCatalogResponse = defaultEventCatalogResponse();
    // Task #414: reset the deliveries-list fixture so the deliveries
    // banner test (or any other test that overrides it) doesn't leak
    // its `unfilteredTotal > 0` shape into unrelated cases.
    deliveriesListResponse = {
      rows: [],
      total: 0,
      unfilteredTotal: 0,
      limit: 50,
      offset: 0,
    };
    // Task #250: reset the slow `/v1/bills` audit-log fixtures so a
    // test that overrode them doesn't leak rows or a non-default
    // threshold into the next renderPage().
    slowQueriesListResponse = { rows: [], total: 0, limit: 25, offset: 0 };
    slowQueriesConfig = { thresholdMs: 250, sampleRate: 1, retentionDays: 30 };
    slowQueriesRetentionStats = {
      retentionDays: 30,
      purgeIntervalMs: 3_600_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      cumulativeCleared: 0,
      totalRows: 0,
      bytesHeld: 0,
    };
    slowQueriesConfigPuts = [];
    // Task #331: reset the pinned-reorder PUT handler so unrelated
    // tests fall back through to the catch-all `{}` response again.
    pinnedReorderHandler = null;
    sharedPrefsBulkHandler = null;
    sharedPrefsBulkUndoHandler = null;
    // Task #391 / Task #945: per-chip pinned-pref handler reset.
    sharedPrefHandler = null;
    // Task #484: reset rescue-banner instrumentation captures + the
    // top-3 panel fixture so unrelated tests don't see leftover
    // events or combos in their assertions. Also reset the role
    // override so org-admin-only assertions don't leak into the
    // branch-admin baseline the rest of the file expects.
    filterRescueEvents.length = 0;
    filterRescueTopResponse = {
      windowDays: 30,
      totals: { deliveries: 0, subscriptions: 0 },
      combos: [],
    };
    filterRescueDigestLogEntries = [];
    // Task #652: reset the filter-rescue retention-stats fixture so
    // a test that pinned `purgerDisarmed: true` (or a non-default
    // last-tick shape) doesn't leak into the next render.
    filterRescueRetentionStatsResponse = defaultFilterRescueRetentionStats();
    mockedRoles.length = 0;
    // Task #364: clear the saved-views GET override and DELETE failure
    // quota so the tombstone tests don't bleed into anything else.
    savedViewsGetOverride = null;
    savedViewsDeleteFailures = 0;
    // Task #432: clear the per-test DELETE delay so unrelated tests
    // don't inherit a slow mock.
    savedViewsDeleteDelayMs = 0;
    // Task #480: clear the mock-owned shared-rows store so the next
    // test starts with a fresh, unseeded store and the lazy
    // initializer re-reads org-scope rows from that test's own LS
    // setup on the first /saved-views access.
    mockSharedRows = null;
    // Task #264: clear the purge-history override so the diagnostics
    // dialog test's fixture doesn't leak into unrelated tests.
    purgeHistoryRunsOverride = null;
    // Task #874: same reset for the shared-view-events purge-history
    // override so the new mirror diagnostics-dialog test's fixture
    // doesn't leak either.
    sharedViewEventsPurgeHistoryRunsOverride = null;
    // Task #912: same reset for the filter-rescue purge-history
    // override so the new mirror diagnostics-dialog test's fixture
    // doesn't leak into unrelated tests.
    filterRescuePurgeHistoryRunsOverride = null;
    // Task #1296: clear the purger-digest activity override so the
    // delta-arrow tests' `previous` block doesn't bleed into the
    // dozens of other tests that rely on the empty catch-all fixture.
    purgerDigestActivityOverride = null;
    // Task #1328: matching reset for the digest log + settings
    // overrides so the overdue-chip suite's stale `sentAt` cannot
    // bleed into the dozens of other tests that rely on the
    // "no digest sent yet" default branch.
    purgerDigestLogOverride = null;
    purgerDigestSettingsOverride = null;
    // Task #881: reset the noisiest-subscriptions fixture so the new
    // link-target test's non-empty rows payload doesn't leak into
    // any unrelated tests that happen to trip the bytesHeld
    // threshold (the panel only fires when the warning is active,
    // but resetting here keeps the contract symmetric with the
    // other per-test fixtures).
    topBytesHeldResponse = { limit: 5, rows: [] };
    // Task #453: reset the HiddenBySharedChipPopover fixtures so a
    // test that opted into a non-empty response, an error handler,
    // or a delay doesn't leak its setup into unrelated cases that
    // happen to render a shared chip with hiddenByCount > 0.
    hidersFetchCount = 0;
    hidersResponse = { hiders: [] };
    hidersHandler = null;
    hidersResponseDelayMs = 0;
  });

  it("shows a relative time alongside the absolute timestamp when the purger is healthy", async () => {
    const lastPurge = new Date(NOW - 5 * 60_000); // 5 minutes ago
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: lastPurge.toISOString(),
      lastPurgeCleared: 12,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
    };

    renderPage();

    const relative = await screen.findByTestId("text-retention-last-purge-relative");
    expect(relative).toHaveTextContent("5 minutes ago");

    const absolute = screen.getByTestId("text-retention-last-purge");
    expect(absolute).toHaveTextContent(lastPurge.toLocaleString());

    expect(screen.queryByTestId("text-retention-stale-warning")).not.toBeInTheDocument();
  });

  // Task #606: the API-replica uptime badge (Task #425, later moved to
  // the shared <ApiReplicaUptime /> in Task #543) is no longer rendered
  // by this page — the admin chrome (Layout.tsx) mounts it globally so
  // every admin screen surfaces it once. The dedicated badge tests now
  // live in `components/__tests__/ApiReplicaUptime.test.tsx`; nothing
  // about the badge belongs in the WebhookSubscriptions test surface
  // anymore.

  it("renders the amber staleness warning when the last tick is older than 2× the interval", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      // 90 minutes ago, with a 30 minute interval (threshold = 60 minutes).
      lastPurgeAt: new Date(NOW - 90 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
    };

    renderPage();

    const warning = await screen.findByTestId("text-retention-stale-warning");
    expect(warning).toHaveTextContent("more than 2\u00d7 the configured interval");
    expect(warning).toHaveTextContent("(30 minutes)");
    // 90 minutes rolls up to "1 hour ago" via the relative-time formatter.
    expect(warning).toHaveTextContent("1 hour ago");
    expect(warning).toHaveAttribute("role", "status");
  });

  it("Task #881: each row in the noisiest-subscriptions panel links to /admin/webhooks/<id> using the id from the top-bytes-held payload", async () => {
    // Trip the bytesHeld warning so the panel actually renders, then
    // hand the panel two rows with distinct ids + URLs so we can pin
    // each row's link target. Pre-#881 the URL was a static <div>;
    // the regression we're guarding against is anyone reverting the
    // anchor wrapper or building the href off the URL string instead
    // of the subscription id.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
      // Push bytesHeld above the warn threshold so
      // `bytesHeldOverThreshold` flips true and the noisiest panel
      // (and its top-bytes-held query) actually mount.
      bytesHeld: 2_000_000_000,
      bytesHeldWarnThreshold: 1_000_000_000,
    };
    topBytesHeldResponse = {
      limit: 5,
      rows: [
        {
          id: 4242,
          url: "https://hooks.example.com/loud-integration",
          branchId: null,
          bytesHeld: 1_500_000_000,
          deliveryRows: 1234,
          lastDeliveryAt: new Date(NOW - 90_000).toISOString(),
        },
        {
          id: 99,
          url: "https://hooks.example.com/quiet-but-bulky",
          branchId: null,
          bytesHeld: 500_000_000,
          deliveryRows: 7,
          lastDeliveryAt: null,
        },
      ],
    };

    renderPage();

    // Wait for the panel + its first row to hydrate, then assert
    // both anchor wrappers carry the subscription-id-keyed href and
    // the inner URL text is unchanged. The inner span keeps the
    // legacy `text-retention-top-bytes-url-<id>` testid so any other
    // assertion that relied on the URL text still matches.
    const firstLink = await screen.findByTestId("link-retention-top-bytes-row-4242");
    expect(firstLink).toHaveAttribute("href", "/admin/webhooks/4242");
    expect(
      within(firstLink).getByTestId("text-retention-top-bytes-url-4242"),
    ).toHaveTextContent("https://hooks.example.com/loud-integration");

    const secondLink = screen.getByTestId("link-retention-top-bytes-row-99");
    expect(secondLink).toHaveAttribute("href", "/admin/webhooks/99");
    expect(
      within(secondLink).getByTestId("text-retention-top-bytes-url-99"),
    ).toHaveTextContent("https://hooks.example.com/quiet-but-bulky");

    const firstNewTab = screen.getByTestId(
      "link-retention-top-bytes-url-newtab-4242",
    );
    expect(firstNewTab.tagName).toBe("A");
    expect(firstNewTab).toHaveAttribute("href", "/admin/webhooks/4242");
    expect(firstNewTab).toHaveAttribute("target", "_blank");
    const firstRel = firstNewTab.getAttribute("rel") ?? "";
    expect(firstRel).toMatch(/noopener/);
    expect(firstRel).toMatch(/noreferrer/);

    const secondNewTab = screen.getByTestId(
      "link-retention-top-bytes-url-newtab-99",
    );
    expect(secondNewTab).toHaveAttribute("href", "/admin/webhooks/99");
    expect(secondNewTab).toHaveAttribute("target", "_blank");
    const secondRel = secondNewTab.getAttribute("rel") ?? "";
    expect(secondRel).toMatch(/noopener/);
    expect(secondRel).toMatch(/noreferrer/);
  });

  it("Task #426: suppresses the delivery-body no-tick stall warning when the purge interval is shorter than the 5-minute startup floor, even if uptime exceeds 2× the interval", async () => {
    // Mirror of the shared-view-events Task #426 regression test for
    // the delivery-body purger card. `purgeStaleness` floors the
    // no-tick threshold at NO_TICK_MIN_THRESHOLD_MS (5 min) so a very
    // short configured interval can't make the banner false-fire on
    // the first tick after a replica restart. Without the floor a
    // 30s interval would yield a 60s threshold, and a 90s-old replica
    // would already trip the banner — exactly the noise this guards
    // against. Encodes that contract here so a future refactor of
    // `purgeStaleness` can't silently regress it without a CI signal.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      // 30 second interval → naive 60 second threshold. With the
      // Task #426 floor in place the effective threshold becomes
      // max(60s, 5min) = 5min, so a 90-second-old replica is *not*
      // far enough along to expect a tick yet.
      purgeIntervalMs: 30_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      purgedCount: 0,
      totalDeliveries: 0,
      // 90s of uptime — past 2× the configured interval but well
      // short of any realistic restart + first-tick warmup window.
      // Without the floor the banner would false-fire here.
      processUptimeMs: 90_000,
    };

    renderPage();

    // Wait for the card to render so we know the query has resolved
    // and the useMemo has run, then assert the banner is suppressed.
    expect(await screen.findByTestId("text-retention-last-purge"))
      .toHaveTextContent("Not yet run since startup");
    expect(screen.queryByTestId("text-retention-stale-warning"))
      .not.toBeInTheDocument();
  });

  it("Task #259: shows the no-tick stall warning once the API replica has been up longer than 2× the delivery-body purge interval", async () => {
    // Pins the third branch of `purgeStaleness` (the
    // `lastPurgeAt == null && uptime > 2× interval` path) for the
    // delivery-body purger card. The other two branches — recent
    // healthy tick and stale tick older than 2× the interval — are
    // already covered above; without this case a regression that
    // accidentally suppressed the no-tick banner on the delivery-body
    // card (e.g. by reverting the Task #366 switch from
    // `performance.now()` to the server-reported `processUptimeMs`)
    // would slip through CI.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      // 30 minute interval → 60 minute threshold. Comfortably above
      // the Task #426 5-minute floor so the floor doesn't affect the
      // outcome here — the natural 2× threshold is what we're
      // exercising.
      purgeIntervalMs: 30 * 60_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      purgedCount: 0,
      totalDeliveries: 0,
      // 2 hours of uptime is well past the 60-minute threshold, so
      // the banner should fire. Mirrors the shared-view-events
      // Task #366 regression test against the delivery-body purger.
      processUptimeMs: 2 * 60 * 60_000,
    };

    renderPage();

    const warning = await screen.findByTestId(
      "text-retention-stale-warning",
    );
    expect(warning).toHaveTextContent(
      /purger hasn't run since startup/i,
    );
    expect(warning).toHaveAttribute("role", "status");
    expect(warning).toHaveAttribute("data-severity", "warning");
  });

  it("Task #527: delivery-body purger warns admins after a long uptime with no tick (mirror of Task #366)", async () => {
    // Direct delivery-body mirror of the shared-view-events Task #366
    // regression test. Task #489 already pinned the suppress-side of
    // `purgeStaleness` (Task #426 floor); this case pins the
    // fire-side path — `lastPurgeAt == null`, `processUptimeMs` past
    // 2× the configured interval, and that 2× threshold comfortably
    // above the 5-minute floor — so a future refactor that
    // accidentally drops the no-tick warning on the delivery-body
    // card (e.g. flipping back to a browser-side `performance.now()`
    // gate that resets on tab navigation, or dropping the
    // `uptimeMs > noTickThreshold` branch entirely) trips CI on the
    // same contract the sibling shared-view-events card already
    // protects.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      // 30 minute interval → 60 minute threshold, well above the
      // Task #426 5-minute floor, so the floor isn't what we're
      // exercising here — it's the natural 2× gate.
      purgeIntervalMs: 30 * 60_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      purgedCount: 0,
      totalDeliveries: 0,
      // 2 hours of uptime — well past the 60-minute threshold. An
      // admin opening the page in this state must see the stall
      // warning. Matches the shared-view-events Task #366 test
      // (artifacts/hims/src/pages/admin/__tests__/WebhookSubscriptions.test.tsx
      // line ~10220) one-for-one.
      processUptimeMs: 2 * 60 * 60_000,
    };

    renderPage();

    const warning = await screen.findByTestId(
      "text-retention-stale-warning",
    );
    expect(warning).toHaveTextContent(
      /purger hasn't run since startup/i,
    );
    expect(warning).toHaveAttribute("role", "status");
    expect(warning).toHaveAttribute("data-severity", "warning");
  });

  it("Task #259: hides the no-tick stall warning while delivery-body purger uptime is still under 2× the interval", async () => {
    // Complement to the test above: with the same configured
    // interval, an admin opening the page shortly after a replica
    // restart must NOT see the "hasn't run since startup" warning,
    // because the purger hasn't yet missed a tick. Locks in that
    // the gate on `processUptimeMs` is a strict greater-than
    // comparison against the threshold rather than firing on every
    // null `lastPurgeAt` regardless of uptime.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      // 30 minute interval → 60 minute threshold.
      purgeIntervalMs: 30 * 60_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      purgedCount: 0,
      totalDeliveries: 0,
      // 30 minutes of uptime — still inside the 60-minute window we
      // wait for the first tick to land. Banner stays suppressed.
      processUptimeMs: 30 * 60_000,
    };

    renderPage();

    // Wait for the card to render so we know the query has resolved
    // and the useMemo has run, then assert the banner is suppressed.
    expect(await screen.findByTestId("text-retention-last-purge"))
      .toHaveTextContent("Not yet run since startup");
    expect(screen.queryByTestId("text-retention-stale-warning"))
      .not.toBeInTheDocument();
  });

  it("Task #1432: surfaces the red errored-tick banner with the captured error message when the delivery-body purger's most recent tick failed", async () => {
    // Pins the first branch of `purgeStaleness`: when the server
    // reports `lastTickStatus: "error"`, the card must escalate to the
    // red error banner (severity "error", role "alert") AND surface the
    // captured `lastTickError` copy so admins get the most actionable
    // signal during an active incident without digging through server
    // logs. Branches 2 and 3 (the amber no-tick / stale stall banners)
    // already have regression tests (Task #527 / #259 / #426 above);
    // this guards the error path so a refactor can't silently swallow
    // the error copy.
    //
    // `lastPurgeAt` is intentionally fresh (well within 2× the
    // interval) so the stall heuristic can't fire — this isolates the
    // errored-tick branch, which takes precedence over staleness.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      purgeIntervalMs: 24 * 60 * 60_000,
      lastPurgeAt: new Date(NOW - 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgedCount: 0,
      totalDeliveries: 0,
      lastTickStatus: "error",
      lastTickError: "ECONNREFUSED talking to object storage",
    };

    renderPage();

    const warning = await screen.findByTestId(
      "text-retention-stale-warning",
    );
    expect(warning).toHaveAttribute("data-severity", "error");
    expect(warning).toHaveAttribute("role", "alert");
    expect(warning).toHaveTextContent(/errored on its most recent tick/i);
    expect(warning).toHaveTextContent(
      "ECONNREFUSED talking to object storage",
    );
  });

  it("initialises the storage sort + minMb filter from the URL and ignores localStorage", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Pre-populate localStorage with conflicting values that should be ignored
    // because the URL takes precedence whenever any of our params are present.
    window.localStorage.setItem("hims.webhookSubs.sort", "bytes_desc");
    window.localStorage.setItem("hims.webhookSubs.minMb", "1");

    window.history.replaceState(null, "", "/?subSort=rows_desc&minMb=50");

    try {
      renderPage();

      // Wait for the page to settle so the table header has rendered.
      await screen.findByTestId("text-retention-last-purge-relative");

      const minMbInput = screen.getByTestId("input-filter-min-mb") as HTMLInputElement;
      expect(minMbInput.value).toBe("50");

      const minRowsInput = screen.getByTestId("input-filter-min-rows") as HTMLInputElement;
      // localStorage had no minRows entry and the URL didn't set one either,
      // so the input should be empty rather than picking up the bytes/minMb localStorage values.
      expect(minRowsInput.value).toBe("");

      // The page mirrors active state back into the URL, so the persisted
      // `bytes_desc` would have leaked into the URL had localStorage won.
      // Confirm the URL still reflects the rows_desc sort it was initialised with.
      expect(window.location.search).toContain("subSort=rows_desc");
      expect(window.location.search).not.toContain("bytes_desc");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #356: surfaces a 'filter is hiding rows' banner with a one-click Show all when a localStorage-rehydrated filter empties the table", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Simulate the foot-gun the task is fixing: the admin previously
    // saved a heavy URL-substring filter on this device and bookmarked
    // the bare /admin/webhooks URL. The URL has no params, so the
    // localStorage value silently rehydrates the input and the server
    // returns 0 of 4 matching rows.
    window.localStorage.setItem("hims.webhookSubs.url", "stripe");
    subsListResponse = {
      rows: [],
      total: 4,
      filteredTotal: 0,
      limit: 25,
      offset: 0,
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      // Banner appears with the active filter named explicitly so the
      // admin can see why the table looks empty, alongside the count
      // of subscriptions that actually exist.
      const banner = await screen.findByTestId(
        "block-subs-filter-hidden-banner",
      );
      expect(
        within(banner).getByTestId("text-subs-filter-hidden-summary")
          .textContent,
      ).toMatch(/4 subscriptions hidden by your saved filter:.*URL contains "stripe"/);

      // The empty-state copy still renders below the banner so the
      // table cell isn't blank — but the banner is the actionable bit.
      expect(
        within(banner).getByTestId("text-subs-empty-state").textContent,
      ).toMatch(/No subscriptions match the current filters/);

      // Pre-flight: the URL filter input is what localStorage seeded.
      const urlInput = screen.getByTestId(
        "input-filter-sub-url",
      ) as HTMLInputElement;
      expect(urlInput.value).toBe("stripe");

      // Now flip the server fixture so the post-reset refetch can
      // actually surface the rows that were being hidden, and click
      // Show all. It must call the SAME setter as the toolbar's Reset
      // filters button — i.e. blank every filter input in one shot.
      subsListResponse = {
        rows: [
          {
            id: 1,
            url: "https://hooks.example.com/a",
            branch_id: null,
            event_types: ["x"],
            is_active: true,
            created_at: new Date(NOW).toISOString(),
            bytes_held: 0,
            delivery_rows: 0,
          },
        ],
        total: 4,
        filteredTotal: 4,
        limit: 25,
        offset: 0,
      };

      await user.click(
        within(banner).getByTestId("button-subs-filter-show-all"),
      );

      // After Show all the banner unmounts (no active filters remain
      // to hide rows) and the URL-substring filter input is blank.
      await waitFor(() => {
        expect(
          screen.queryByTestId("block-subs-filter-hidden-banner"),
        ).toBeNull();
      });
      expect(
        (
          screen.getByTestId("input-filter-sub-url") as HTMLInputElement
        ).value,
      ).toBe("");

      // Sanity: the URL doesn't carry the stale `url=stripe` param
      // anymore — the existing URL-sync effect drops it on reset.
      expect(window.location.search).not.toContain("url=stripe");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #356: keeps the empty-state copy plain (no banner) when there are genuinely no subscriptions yet", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Even with a stale filter sitting in localStorage, when the org
    // has zero subscriptions overall (subsTotal === 0) the banner
    // must stay suppressed — otherwise we'd lie to a brand-new admin
    // about hidden rows that don't exist.
    window.localStorage.setItem("hims.webhookSubs.url", "stripe");
    subsListResponse = {
      rows: [],
      total: 0,
      filteredTotal: 0,
      limit: 25,
      offset: 0,
    };

    try {
      renderPage();

      const empty = await screen.findByTestId("text-subs-empty-state");
      expect(empty.textContent).toMatch(/No subscriptions yet/);
      expect(
        screen.queryByTestId("block-subs-filter-hidden-banner"),
      ).toBeNull();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #412: marks soft-deleted subscriptions with a 'Disabled' badge + muted row, and disables Send test / Delete on those rows", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // listSubscriptions returns both active and inactive rows so an
    // admin can see what was recently disabled (and so the realtime
    // "deleted" tint has somewhere to land — see the e2e in
    // webhook-subs-realtime-two-admins.spec.ts). Without a clear
    // visual signal a disabled row looks identical to an active one.
    // The new behaviour: muted row + "Disabled" badge near the URL,
    // and the per-row Send test / Delete buttons are disabled so a
    // click can't no-op against an already-disabled row.
    subsListResponse = {
      rows: [
        {
          id: 101,
          url: "https://hooks.example.com/active",
          branch_id: null,
          event_types: ["billing.created"],
          active: true,
          created_at: new Date(NOW).toISOString(),
          bytes_held: 0,
          delivery_rows: 0,
        },
        {
          id: 202,
          url: "https://hooks.example.com/disabled",
          branch_id: null,
          event_types: ["billing.created"],
          active: false,
          created_at: new Date(NOW).toISOString(),
          bytes_held: 0,
          delivery_rows: 0,
        },
      ],
      total: 2,
      filteredTotal: 2,
      limit: 25,
      offset: 0,
    };

    renderPage();

    const activeRow = await screen.findByTestId("row-webhook-101");
    const disabledRow = await screen.findByTestId("row-webhook-202");

    // Active row: no badge, data-active="true", action buttons enabled.
    expect(activeRow).toHaveAttribute("data-active", "true");
    expect(screen.queryByTestId("badge-webhook-disabled-101")).toBeNull();
    expect(screen.getByTestId("button-test-webhook-101")).not.toBeDisabled();
    expect(screen.getByTestId("button-delete-webhook-101")).not.toBeDisabled();

    // Disabled row: visible "Disabled" badge, data-active="false",
    // muted styling on the row, and the action buttons are disabled
    // so an admin can't accidentally fire a test or "delete" again.
    expect(disabledRow).toHaveAttribute("data-active", "false");
    expect(disabledRow.className).toMatch(/opacity-60/);
    expect(disabledRow.className).toMatch(/text-muted-foreground/);
    expect(screen.getByTestId("badge-webhook-disabled-202")).toBeVisible();
    expect(screen.getByTestId("button-test-webhook-202")).toBeDisabled();
    // Task #476: the destructive Trash button is replaced by a
    // Re-enable button on disabled rows so the row swap signals
    // "this is the recovery affordance, not another no-op delete".
    expect(screen.queryByTestId("button-delete-webhook-202")).toBeNull();
    expect(screen.getByTestId("button-reactivate-webhook-202")).toBeInTheDocument();
  });

  it("Task #476: shows a Re-enable affordance only on disabled rows, and clicking it PATCHes active=true", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    subsListResponse = {
      rows: [
        {
          id: 101,
          url: "https://hooks.example.com/active",
          branch_id: null,
          event_types: ["billing.created"],
          active: true,
          created_at: new Date(NOW).toISOString(),
          bytes_held: 0,
          delivery_rows: 0,
        },
        {
          id: 202,
          url: "https://hooks.example.com/disabled",
          branch_id: null,
          event_types: ["billing.created"],
          active: false,
          created_at: new Date(NOW).toISOString(),
          bytes_held: 0,
          delivery_rows: 0,
        },
      ],
      total: 2,
      filteredTotal: 2,
      limit: 25,
      offset: 0,
    };

    renderPage();

    await screen.findByTestId("row-webhook-101");
    await screen.findByTestId("row-webhook-202");

    // Active row keeps the destructive Trash and never offers
    // Re-enable; the disabled row swaps the Trash for Re-enable.
    expect(screen.getByTestId("button-delete-webhook-101")).toBeInTheDocument();
    expect(screen.queryByTestId("button-reactivate-webhook-101")).toBeNull();
    expect(screen.queryByTestId("button-delete-webhook-202")).toBeNull();
    const reactivateBtn = screen.getByTestId("button-reactivate-webhook-202");
    expect(reactivateBtn).toBeInTheDocument();

    const authFetchMock = vi.mocked(
      (await import("@/lib/authFetch")).authFetch,
    );
    const callsBefore = authFetchMock.mock.calls.length;

    fireEvent.click(reactivateBtn);

    await waitFor(() => {
      const matched = authFetchMock.mock.calls
        .slice(callsBefore)
        .find(([u, init]) => {
          const url = typeof u === "string" ? u : (u as URL).toString();
          return url.endsWith("/public-api/webhooks/202")
            && (init?.method ?? "GET").toUpperCase() === "PATCH";
        });
      expect(matched).toBeTruthy();
      const body = JSON.parse((matched![1]?.body as string) ?? "{}");
      expect(body).toEqual({ active: true });
    });
  });

  it("Task #1049: the icon-only Re-enable button is keyboard-accessible and screen-reader friendly (explicit aria-label, decorative icon, Tab focus, Enter activates)", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    subsListResponse = {
      rows: [
        {
          id: 202,
          url: "https://hooks.example.com/disabled",
          branch_id: null,
          event_types: ["billing.created"],
          active: false,
          created_at: new Date(NOW).toISOString(),
          bytes_held: 0,
          delivery_rows: 0,
        },
      ],
      total: 1,
      filteredTotal: 1,
      limit: 25,
      offset: 0,
    };

    vi.useRealTimers(); // userEvent needs real timers
    const user = userEvent.setup();

    renderPage();

    await screen.findByTestId("row-webhook-202");

    const reactivateBtn = screen.getByTestId("button-reactivate-webhook-202");

    // Screen-reader friendliness: the icon-only button carries an explicit,
    // descriptive accessible name (not just a hover-only `title`), and the
    // decorative RotateCcw icon is hidden from the a11y tree so it doesn't
    // produce a second, confusing announcement.
    expect(reactivateBtn).toHaveAccessibleName(
      "Re-enable subscription https://hooks.example.com/disabled",
    );
    const icon = reactivateBtn.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute("aria-hidden", "true");

    // It is a real, focusable <button> (not disabled), so it participates in
    // the natural Tab order.
    expect(reactivateBtn.tagName).toBe("BUTTON");
    expect(reactivateBtn).not.toBeDisabled();

    // Tab order: focusing the Re-enable button and pressing Tab advances focus
    // to the next control in the row (Remove permanently), proving the button
    // sits in the natural keyboard tab ring rather than being skipped.
    reactivateBtn.focus();
    expect(reactivateBtn).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId("button-purge-webhook-202")).toHaveFocus();

    // Return focus to the Re-enable button for the Enter-activation check.
    reactivateBtn.focus();
    expect(reactivateBtn).toHaveFocus();

    const authFetchMock = vi.mocked(
      (await import("@/lib/authFetch")).authFetch,
    );
    const callsBefore = authFetchMock.mock.calls.length;

    // Enter activates the focused button (keyboard-only operability).
    // Task #1048 note: re-enable now defers its PATCH behind an undo
    // countdown in production, but the default no-op toast spy returns
    // undefined here, which trips handleReactivateWithUndo's
    // immediate-fire fallback — so the keyboard activation still
    // surfaces the PATCH synchronously for this accessibility check.
    await user.keyboard("{Enter}");

    await waitFor(() => {
      const matched = authFetchMock.mock.calls
        .slice(callsBefore)
        .find(([u, init]) => {
          const url = typeof u === "string" ? u : (u as URL).toString();
          return url.endsWith("/public-api/webhooks/202")
            && (init?.method ?? "GET").toUpperCase() === "PATCH";
        });
      expect(matched).toBeTruthy();
      const body = JSON.parse((matched![1]?.body as string) ?? "{}");
      expect(body).toEqual({ active: true });
    });
  });

  // Task #1048 — Re-enable defers its PATCH behind the shared
  // UndoCountdownAction recovery window. These two tests drive the
  // action element's onDismiss / onUndo closures directly (rather than
  // burning the real ~12s countdown) to prove the deferred commit and
  // the cancel-before-server paths.
  const patchReactivateCalls = (
    mock: ReturnType<typeof vi.fn>,
    fromIndex: number,
  ) =>
    mock.mock.calls.slice(fromIndex).filter(([u, init]) => {
      const url = typeof u === "string" ? u : (u as URL).toString();
      return (
        url.endsWith("/public-api/webhooks/202") &&
        (init?.method ?? "GET").toUpperCase() === "PATCH"
      );
    });

  const renderDisabledRowAndGetUndoAction = async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    subsListResponse = {
      rows: [
        {
          id: 202,
          url: "https://hooks.example.com/disabled",
          branch_id: null,
          event_types: ["billing.created"],
          active: false,
          created_at: new Date(NOW).toISOString(),
          bytes_held: 0,
          delivery_rows: 0,
        },
      ],
      total: 1,
      filteredTotal: 1,
      limit: 25,
      offset: 0,
    };

    // The deferral relies on `const t = toast({...})` returning a real
    // handle so `t.dismiss()` exists; the default no-op spy returns
    // undefined, which would trip the immediate-fire fallback.
    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    renderPage();
    const reactivateBtn = await screen.findByTestId(
      "button-reactivate-webhook-202",
    );

    const authFetchMock = vi.mocked(
      (await import("@/lib/authFetch")).authFetch,
    );
    const callsBefore = authFetchMock.mock.calls.length;

    fireEvent.click(reactivateBtn);

    // The click must NOT have fired the PATCH yet — it's deferred.
    expect(patchReactivateCalls(authFetchMock, callsBefore)).toHaveLength(0);

    const toastCall = toastSpy.mock.calls.find(
      ([arg]: [{ title?: string } | undefined]) =>
        arg?.title === "Re-enabling subscription",
    );
    expect(toastCall).toBeDefined();
    const action = (toastCall![0] as { action?: ReactElement })
      .action as ReactElement<{ onUndo: () => void; onDismiss: () => void }>;
    expect(action).toBeTruthy();
    return { action, authFetchMock, callsBefore };
  };

  it("Task #1048: defers the re-enable PATCH until the countdown expires (onDismiss)", async () => {
    const { action, authFetchMock, callsBefore } =
      await renderDisabledRowAndGetUndoAction();
    try {
      // Simulate the countdown auto-dismiss firing.
      await act(async () => {
        action.props.onDismiss();
      });

      await waitFor(() => {
        const calls = patchReactivateCalls(authFetchMock, callsBefore);
        expect(calls).toHaveLength(1);
        const body = JSON.parse((calls[0]![1]?.body as string) ?? "{}");
        expect(body).toEqual({ active: true });
      });
    } finally {
      toastSpy.mockReset();
    }
  });

  it("Task #1048: clicking Undo cancels the re-enable before it hits the server", async () => {
    const { action, authFetchMock, callsBefore } =
      await renderDisabledRowAndGetUndoAction();
    try {
      // Admin clicks Undo within the window.
      await act(async () => {
        action.props.onUndo();
      });
      // Even if the dismiss timer subsequently fires, the `undone`
      // guard must keep the PATCH from ever leaving the browser.
      await act(async () => {
        action.props.onDismiss();
      });

      // Give any (unwanted) async mutation a chance to fire.
      await new Promise((r) => setTimeout(r, 50));
      expect(patchReactivateCalls(authFetchMock, callsBefore)).toHaveLength(0);
    } finally {
      toastSpy.mockReset();
    }
  });

  it("Task #414: surfaces a 'filter is hiding rows' banner with a one-click Show all on the Recent deliveries log when a localStorage-rehydrated filter empties the table", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Mirror the #356 foot-gun on the Recent deliveries log: the
    // admin previously saved a heavy URL-substring filter on this
    // device and bookmarked the bare /admin/webhooks URL. The URL
    // has no `delUrl` param, so the localStorage value silently
    // rehydrates the input and the server returns 0 of 7 deliveries.
    window.localStorage.setItem("hims.webhookDeliveries.url", "stripe");
    deliveriesListResponse = {
      rows: [],
      total: 0,
      unfilteredTotal: 7,
      limit: 50,
      offset: 0,
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      // Banner appears with the active filter named explicitly so the
      // admin can see why the deliveries table looks empty, alongside
      // the count of deliveries that actually exist.
      const banner = await screen.findByTestId(
        "block-deliveries-filter-hidden-banner",
      );
      expect(
        within(banner).getByTestId("text-deliveries-filter-hidden-summary")
          .textContent,
      ).toMatch(/7 deliveries hidden by your saved filter:.*URL contains "stripe"/);

      // The empty-state copy still renders below the banner so the
      // table cell isn't blank — but the banner is the actionable bit.
      expect(
        within(banner).getByTestId("text-no-deliveries").textContent,
      ).toMatch(/No deliveries match the current filters/);

      // Pre-flight: the URL-filter input is what localStorage seeded.
      const urlInput = screen.getByTestId(
        "input-delivery-url",
      ) as HTMLInputElement;
      expect(urlInput.value).toBe("stripe");

      // Now flip the server fixture so the post-reset refetch can
      // actually surface the rows that were being hidden, and click
      // Show all. It must call the SAME setter as the toolbar's
      // Reset filters button — i.e. blank every filter input in one
      // shot (Status / Event / URL / Branch / Page-size).
      deliveriesListResponse = {
        rows: [
          {
            id: 1,
            subscription_id: 1,
            event_id: 1,
            event_type: "patient.created",
            status: "delivered",
            attempts: 1,
            response_code: 200,
            last_error: null,
            next_attempt_at: null,
            delivered_at: new Date(NOW).toISOString(),
            created_at: new Date(NOW).toISOString(),
            url: "https://hooks.example.com/a",
            branch_id: null,
          },
        ],
        total: 7,
        unfilteredTotal: 7,
        limit: 50,
        offset: 0,
      };

      await user.click(
        within(banner).getByTestId("button-deliveries-filter-show-all"),
      );

      // After Show all the banner unmounts (no active filters remain
      // to hide rows) and the URL-substring filter input is blank.
      await waitFor(() => {
        expect(
          screen.queryByTestId("block-deliveries-filter-hidden-banner"),
        ).toBeNull();
      });
      expect(
        (
          screen.getByTestId("input-delivery-url") as HTMLInputElement
        ).value,
      ).toBe("");

      // Sanity: the URL doesn't carry the stale `delUrl=stripe` param
      // anymore — the existing URL-sync effect drops it on reset.
      expect(window.location.search).not.toContain("delUrl=stripe");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #414: keeps the deliveries empty-state copy plain (no banner) when there are genuinely no deliveries yet", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Even with a stale filter sitting in localStorage, when the org
    // has zero deliveries overall (unfilteredTotal === 0) the banner
    // must stay suppressed — otherwise we'd lie to a brand-new admin
    // about hidden rows that don't exist.
    window.localStorage.setItem("hims.webhookDeliveries.url", "stripe");
    deliveriesListResponse = {
      rows: [],
      total: 0,
      unfilteredTotal: 0,
      limit: 50,
      offset: 0,
    };

    try {
      renderPage();

      const empty = await screen.findByTestId("text-no-deliveries");
      // With a filter active but no deliveries on record, fall back
      // to "No deliveries match the current filters." instead of
      // promising hidden rows we don't have.
      expect(empty.textContent).toMatch(/No deliveries/);
      expect(
        screen.queryByTestId("block-deliveries-filter-hidden-banner"),
      ).toBeNull();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #485: initialises every deliveries-log filter from the URL and ignores localStorage when both are present", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Pre-populate localStorage with values for all five deliveries-log
    // knobs (DEL_STATUS_KEY / DEL_EVENT_KEY / DEL_URL_KEY /
    // DEL_BRANCH_KEY / DEL_PAGE_SIZE_KEY). They MUST be ignored
    // whenever the URL carries any deliveries param — otherwise the
    // Task #414 rescue banner is fighting a fire that LS-wins-over-URL
    // would silently re-light. The values picked here are deliberately
    // distinct from the URL ones below so a regression that flips the
    // precedence shows up clearly in the assertions.
    window.localStorage.setItem("hims.webhookDeliveries.status", "failed");
    window.localStorage.setItem("hims.webhookDeliveries.event", "patient");
    window.localStorage.setItem("hims.webhookDeliveries.url", "hooks");
    window.localStorage.setItem("hims.webhookDeliveries.branch", "42");
    window.localStorage.setItem("hims.webhookDeliveries.pageSize", "250");

    // URL carries a different value for each of the same five keys.
    // Note: branch_admin (the test's mocked role) doesn't see the
    // branch dropdown, but the underlying state still initialises from
    // the URL — and the URL-mirror effect echoes it back, which is
    // what the assertions below pin.
    window.history.replaceState(
      null,
      "",
      "/?delStatus=delivered&delEvent=invoice&delUrl=stripe&delBranch=__all__&delPageSize=150",
    );

    try {
      renderPage();

      // Wait for the page to settle so the toolbar/inputs are mounted
      // and the URL-mirror effect has had a chance to run.
      await screen.findByTestId("input-delivery-event");

      // Visible inputs reflect the URL values, not the LS values.
      const eventInput = screen.getByTestId(
        "input-delivery-event",
      ) as HTMLInputElement;
      expect(eventInput.value).toBe("invoice");
      expect(eventInput.value).not.toBe("patient");

      const urlInput = screen.getByTestId(
        "input-delivery-url",
      ) as HTMLInputElement;
      expect(urlInput.value).toBe("stripe");
      expect(urlInput.value).not.toBe("hooks");

      // The status SelectTrigger renders the chosen option's label
      // ("Delivered" for `delivered`); confirm it picked up the URL
      // value rather than the LS-saved "Failed".
      const statusTrigger = screen.getByTestId("select-delivery-status");
      expect(statusTrigger.textContent).toMatch(/Delivered/);
      expect(statusTrigger.textContent).not.toMatch(/Failed/);

      // The branch dropdown is hidden for non-org admins, but the
      // page also mirrors active filter state back into the URL —
      // so a regression that lets LS win would have replaced the
      // URL's `delBranch=__all__` and `delPageSize=150` with the
      // LS-derived `delBranch=42` and `delPageSize=250`. Pin both.
      await waitFor(() => {
        const search = window.location.search;
        expect(search).toContain("delStatus=delivered");
        expect(search).toContain("delEvent=invoice");
        expect(search).toContain("delUrl=stripe");
        expect(search).toContain("delBranch=__all__");
        expect(search).toContain("delPageSize=150");
        // And none of the LS-derived values leaked into the URL.
        expect(search).not.toContain("delStatus=failed");
        expect(search).not.toContain("delEvent=patient");
        expect(search).not.toContain("delUrl=hooks");
        expect(search).not.toContain("delBranch=42");
        expect(search).not.toContain("delPageSize=250");
      });
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #824: initialises the dropped-headers-only toggle from the URL and sends droppedOnly=1 with the deliveries fetch", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?delDropped=1");

    try {
      renderPage();
      await screen.findByTestId("switch-delivery-dropped-only");

      // The toggle reflects the URL value (checked).
      const toggle = screen.getByTestId("switch-delivery-dropped-only");
      expect(toggle.getAttribute("aria-checked")).toBe("true");

      const authFetchMock = vi.mocked(
        (await import("@/lib/authFetch")).authFetch,
      );

      // The deliveries fetch must carry droppedOnly=1.
      await waitFor(() => {
        const hit = authFetchMock.mock.calls.find(([u]) => {
          const url = typeof u === "string" ? u : (u as URL).toString();
          return url.includes("/public-api/webhooks/deliveries")
            && url.includes("droppedOnly=1");
        });
        expect(hit).toBeTruthy();
      });

      // And the URL-mirror effect keeps delDropped=1 in the address bar.
      await waitFor(() => {
        expect(window.location.search).toContain("delDropped=1");
      });
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #824: toggling dropped-headers-only refetches with droppedOnly, persists to localStorage, and clears on Reset filters", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/");

    try {
      renderPage();
      const toggle = await screen.findByTestId("switch-delivery-dropped-only");
      expect(toggle.getAttribute("aria-checked")).toBe("false");

      const authFetchMock = vi.mocked(
        (await import("@/lib/authFetch")).authFetch,
      );

      fireEvent.click(toggle);

      // Refetch with droppedOnly=1 + LS + URL persistence.
      await waitFor(() => {
        const hit = authFetchMock.mock.calls.find(([u]) => {
          const url = typeof u === "string" ? u : (u as URL).toString();
          return url.includes("/public-api/webhooks/deliveries")
            && url.includes("droppedOnly=1");
        });
        expect(hit).toBeTruthy();
      });
      await waitFor(() => {
        expect(
          window.localStorage.getItem("hims.webhookDeliveries.dropped"),
        ).toBe("1");
        expect(window.location.search).toContain("delDropped=1");
      });

      // Reset filters clears the toggle, the LS key and the URL param.
      const resetBtn = await screen.findByTestId("button-reset-delivery-filters");
      fireEvent.click(resetBtn);

      await waitFor(() => {
        expect(
          screen.getByTestId("switch-delivery-dropped-only").getAttribute("aria-checked"),
        ).toBe("false");
        expect(
          window.localStorage.getItem("hims.webhookDeliveries.dropped"),
        ).toBeNull();
        expect(window.location.search).not.toContain("delDropped");
      });
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #528: browser Back/Forward (popstate) re-syncs every deliveries-log filter from the URL, and a bare URL leaves in-memory state alone", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Start with a fully-populated URL so the initial paint pins all
    // five filter knobs to deliberately non-default values.
    window.history.replaceState(
      null,
      "",
      "/?delStatus=delivered&delEvent=invoice&delUrl=stripe&delBranch=__all__&delPageSize=150",
    );

    try {
      renderPage();

      // Wait for the toolbar to mount + URL-mirror effect to settle.
      await screen.findByTestId("input-delivery-event");
      await waitFor(() => {
        const eventInput = screen.getByTestId(
          "input-delivery-event",
        ) as HTMLInputElement;
        expect(eventInput.value).toBe("invoice");
      });
      expect(
        (screen.getByTestId("input-delivery-url") as HTMLInputElement).value,
      ).toBe("stripe");
      expect(
        screen.getByTestId("select-delivery-status").textContent,
      ).toMatch(/Delivered/);

      // Simulate Back/Forward by pushing a completely different set of
      // del* params. Wouter patches history.pushState to fan out to
      // its location subscribers, so `useSearch()` flips and the
      // `useEffect(..., [search])` resync block must propagate every
      // knob into the visible inputs.
      await act(async () => {
        window.history.pushState(
          null,
          "",
          "/?delStatus=failed&delEvent=patient&delUrl=hooks&delBranch=__all__&delPageSize=200",
        );
      });

      await waitFor(() => {
        expect(
          (screen.getByTestId("input-delivery-event") as HTMLInputElement).value,
        ).toBe("patient");
      });
      expect(
        (screen.getByTestId("input-delivery-url") as HTMLInputElement).value,
      ).toBe("hooks");
      expect(
        screen.getByTestId("select-delivery-status").textContent,
      ).toMatch(/Failed/);
      expect(
        screen.getByTestId("select-delivery-status").textContent,
      ).not.toMatch(/Delivered/);

      // The URL-mirror effect should echo the new state back to the URL
      // (and not leave any of the prior values lingering).
      await waitFor(() => {
        const search = window.location.search;
        expect(search).toContain("delStatus=failed");
        expect(search).toContain("delEvent=patient");
        expect(search).toContain("delUrl=hooks");
        expect(search).toContain("delBranch=__all__");
        expect(search).toContain("delPageSize=200");
        expect(search).not.toContain("delStatus=delivered");
        expect(search).not.toContain("delEvent=invoice");
        expect(search).not.toContain("delUrl=stripe");
        expect(search).not.toContain("delPageSize=150");
      });

      // Now push a BARE URL (no del* params at all). Per the comment
      // above the `useEffect(..., [search])` block in
      // WebhookSubscriptions.tsx, this must leave the in-memory
      // filter state alone — otherwise the localStorage-derived
      // defaults from first paint would be wiped whenever the admin
      // navigates to a sibling URL that happens to drop these knobs.
      await act(async () => {
        window.history.pushState(null, "", "/admin/webhooks");
      });

      // Inputs keep the previous (post-Back/Forward) values.
      await waitFor(() => {
        expect(
          (screen.getByTestId("input-delivery-event") as HTMLInputElement).value,
        ).toBe("patient");
      });
      expect(
        (screen.getByTestId("input-delivery-url") as HTMLInputElement).value,
      ).toBe("hooks");
      expect(
        screen.getByTestId("select-delivery-status").textContent,
      ).toMatch(/Failed/);

      // The mirror effect only runs when *state* changes, so a bare
      // URL push that triggers the resync's no-op branch should not
      // re-stamp anything onto the URL. Pin that the URL really is
      // bare — combined with the input assertions above, this proves
      // a regression that reset state to defaults on the bare URL
      // (which would also clear the URL via the mirror) didn't fire.
      expect(window.location.search).toBe("");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #485: rescue banner depends only on row count, not on whether the filter came from the URL or localStorage", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Sub-case A: URL carries the URL-substring filter (no LS at all).
    // The org has 7 deliveries on record but the filter eliminates
    // every one of them, so the banner MUST surface — the empty
    // state is filter-driven, not genuine — even though the filter
    // came from a deep link rather than an LS rehydration. This is
    // the half of the assertion that pins "banner suppressed iff
    // genuine empty" on the URL-source path; the LS-source positive
    // case is already covered by the Task #414 banner test above.
    window.history.replaceState(null, "", "/?delUrl=stripe");
    deliveriesListResponse = {
      rows: [],
      total: 0,
      unfilteredTotal: 7,
      limit: 50,
      offset: 0,
    };

    const first = renderPage();

    const banner = await screen.findByTestId(
      "block-deliveries-filter-hidden-banner",
    );
    expect(
      within(banner).getByTestId("text-deliveries-filter-hidden-summary")
        .textContent,
    ).toMatch(/7 deliveries hidden by your saved filter:.*URL contains "stripe"/);

    // Pre-flight: the URL-substring input mirrors the URL value, so we
    // know the filter source for this sub-case really is the URL.
    expect(
      (screen.getByTestId("input-delivery-url") as HTMLInputElement).value,
    ).toBe("stripe");

    first.unmount();
    cleanup();

    // Sub-case B: URL still carries the same delUrl=stripe filter but
    // the server reports `unfilteredTotal === 0` — the org genuinely
    // has zero deliveries on record. The banner MUST stay suppressed
    // and the plain empty-state copy renders instead, otherwise we'd
    // lie to a brand-new admin about hidden rows that don't exist.
    // Note `delUrl=stripe` is still in the URL when this sub-case
    // mounts, so any regression that surfaced the banner solely on
    // "filter is active" would trip here.
    deliveriesListResponse = {
      rows: [],
      total: 0,
      unfilteredTotal: 0,
      limit: 50,
      offset: 0,
    };

    try {
      renderPage();

      const empty = await screen.findByTestId("text-no-deliveries");
      expect(empty.textContent).toMatch(/No deliveries/);
      expect(
        screen.queryByTestId("block-deliveries-filter-hidden-banner"),
      ).toBeNull();
      // Sanity: the filter really is still active for this sub-case
      // — without that, the suppression assertion above would be
      // testing the no-filter branch, not the "filter active +
      // genuine empty" branch the task spec calls out.
      expect(
        (screen.getByTestId("input-delivery-url") as HTMLInputElement).value,
      ).toBe("stripe");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #484: instruments the deliveries rescue banner with one shown event per filter shape and a reset event when Show all is clicked", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Same foot-gun as the existing deliveries banner test: a saved
    // URL filter hides every row but unfiltered rows do exist.
    window.localStorage.setItem("hims.webhookDeliveries.url", "stripe");
    deliveriesListResponse = {
      rows: [],
      total: 0,
      unfilteredTotal: 7,
      limit: 50,
      offset: 0,
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      const banner = await screen.findByTestId(
        "block-deliveries-filter-hidden-banner",
      );

      // Exactly one "shown" event must fire — the useEffect watermark
      // dedupes re-renders so we don't spam the table on every refetch
      // tick. Shape carries categorical flags only (status bucket,
      // url-set boolean, branch bucket) — no PII like the literal
      // "stripe" substring.
      await waitFor(() => {
        expect(
          filterRescueEvents.filter(
            e => e.surface === "deliveries" && e.action === "shown",
          ),
        ).toHaveLength(1);
      });
      const shown = filterRescueEvents.find(
        e => e.surface === "deliveries" && e.action === "shown",
      )!;
      expect(shown.filterShape).toEqual({
        status: "all",
        event: false,
        url: true,
        branch: "any",
        dropped: false,
      });
      expect(shown.filterSignature).toContain("deliveries:");
      // PII guard: the literal substring the admin typed must never
      // appear in either the shape or the signature we logged.
      expect(JSON.stringify(shown)).not.toContain("stripe");

      // Flip the fixture so the post-reset refetch can surface rows.
      deliveriesListResponse = {
        rows: [
          {
            id: 1,
            subscription_id: 1,
            event_type: "x",
            status: "ok",
            created_at: new Date(NOW).toISOString(),
            url: "https://hooks.example.com/a",
            branch_id: null,
          },
        ],
        total: 1,
        unfilteredTotal: 7,
        limit: 50,
        offset: 0,
      };

      await user.click(
        within(banner).getByTestId("button-deliveries-filter-show-all"),
      );

      // The banner click must fire a "reset" event with the SAME
      // signature as the "shown" event so support can pair them up.
      await waitFor(() => {
        expect(
          filterRescueEvents.find(
            e => e.surface === "deliveries" && e.action === "reset",
          ),
        ).toBeTruthy();
      });
      const reset = filterRescueEvents.find(
        e => e.surface === "deliveries" && e.action === "reset",
      )!;
      expect(reset.filterSignature).toBe(shown.filterSignature);
      expect(reset.filterShape).toEqual(shown.filterShape);
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #484: instruments the subscriptions rescue banner the same way and renders the org-admin top-3 dead-end panel", async () => {
    // Org-admin role: the top-3 dead-end panel is gated on
    // hasRole("org_admin", "super_admin") to match the route role
    // gate; branch admins see the rescue banners but not the summary.
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Pre-populate the top-3 fixture so the org-admin panel has rows
    // to render. Sorted high → low to exercise the rendering order.
    filterRescueTopResponse = {
      windowDays: 30,
      totals: { deliveries: 12, subscriptions: 5 },
      combos: [
        {
          surface: "deliveries",
          filterShape: { status: "failed", event: false, url: false, branch: "any" },
          filterSignature: "deliveries:{branch:any,event:false,status:failed,url:false}",
          shownCount: 8,
          resetCount: 4,
          totalCount: 12,
          lastSeenAt: new Date(NOW - 60_000).toISOString(),
        },
        {
          surface: "subscriptions",
          filterShape: { url: true, minMb: false, minRows: false },
          filterSignature: "subscriptions:{minMb:false,minRows:false,url:true}",
          shownCount: 3,
          resetCount: 2,
          totalCount: 5,
          lastSeenAt: new Date(NOW - 5 * 60_000).toISOString(),
        },
      ],
    };

    window.localStorage.setItem("hims.webhookSubs.url", "stripe");
    subsListResponse = {
      rows: [],
      total: 4,
      filteredTotal: 0,
      limit: 25,
      offset: 0,
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      // Banner appears → exactly one "shown" event for subscriptions.
      const banner = await screen.findByTestId(
        "block-subs-filter-hidden-banner",
      );
      await waitFor(() => {
        expect(
          filterRescueEvents.filter(
            e => e.surface === "subscriptions" && e.action === "shown",
          ),
        ).toHaveLength(1);
      });
      const shown = filterRescueEvents.find(
        e => e.surface === "subscriptions" && e.action === "shown",
      )!;
      expect(shown.filterShape).toEqual({ url: true, minMb: false, minRows: false });
      // Numeric thresholds and the literal URL substring must never
      // appear in the logged shape — categorical flags only.
      expect(JSON.stringify(shown)).not.toContain("stripe");

      subsListResponse = {
        rows: [
          {
            id: 1,
            url: "https://hooks.example.com/a",
            branch_id: null,
            event_types: ["x"],
            is_active: true,
            created_at: new Date(NOW).toISOString(),
            bytes_held: 0,
            delivery_rows: 0,
          },
        ],
        total: 4,
        filteredTotal: 4,
        limit: 25,
        offset: 0,
      };

      await user.click(
        within(banner).getByTestId("button-subs-filter-show-all"),
      );

      await waitFor(() => {
        expect(
          filterRescueEvents.find(
            e => e.surface === "subscriptions" && e.action === "reset",
          ),
        ).toBeTruthy();
      });
      const reset = filterRescueEvents.find(
        e => e.surface === "subscriptions" && e.action === "reset",
      )!;
      expect(reset.filterSignature).toBe(shown.filterSignature);

      // Top-3 panel must render with the canned combos in order, each
      // row showing surface badge + categorical shape (no PII).
      const panel = await screen.findByTestId("card-webhook-filter-rescue-top");
      const totals = within(panel).getByTestId("text-filter-rescue-top-totals");
      expect(totals.textContent).toMatch(/Window: last 30 days/);
      expect(totals.textContent).toMatch(/Deliveries banner events: 12/);
      expect(totals.textContent).toMatch(/Subscriptions banner events: 5/);
      const list = within(panel).getByTestId("list-filter-rescue-top");
      const rows = within(list).getAllByTestId(/row-filter-rescue-top-/);
      expect(rows).toHaveLength(2);
      expect(within(rows[0]!).getByTestId("badge-filter-rescue-surface-0").textContent).toBe(
        "Deliveries",
      );
      expect(within(rows[0]!).getByTestId("text-filter-rescue-total-0").textContent).toBe("12");
      expect(within(rows[1]!).getByTestId("badge-filter-rescue-surface-1").textContent).toBe(
        "Subscriptions",
      );
      expect(within(rows[1]!).getByTestId("text-filter-rescue-total-1").textContent).toBe("5");

      // Task #537 — the categorical filter pieces are rendered as
      // labelled chips, not raw JSON, so an admin can pattern-match
      // the foot-gun at a glance. Row 0 (deliveries shape:
      // {status:"failed", event:false, url:false, branch:"any"})
      // surfaces only the active lever — Status — because the other
      // pieces are at their defaults. Row 1 (subscriptions shape:
      // {url:true, minMb:false, minRows:false}) surfaces only the
      // URL chip for the same reason.
      const deliveriesChips = within(rows[0]!).getByTestId(
        "chips-filter-rescue-shape-0",
      );
      const deliveriesChipLabels = within(deliveriesChips)
        .getAllByTestId(/^chip-filter-rescue-shape-0-/)
        .map(el => el.textContent);
      expect(deliveriesChipLabels).toEqual(["Status: failed"]);
      const subsChips = within(rows[1]!).getByTestId(
        "chips-filter-rescue-shape-1",
      );
      const subsChipLabels = within(subsChips)
        .getAllByTestId(/^chip-filter-rescue-shape-1-/)
        .map(el => el.textContent);
      expect(subsChipLabels).toEqual(["URL filter set"]);
      // The raw JSON shape must no longer be rendered — the panel
      // shows chips instead, so neither the literal `false` flags
      // nor JSON braces leak into the visible text.
      expect(panel.textContent).not.toMatch(/\{.*"status".*\}/);
      expect(panel.textContent).not.toMatch(/\{.*"url":\s*true.*\}/);
      // PII guard at the panel level too.
      expect(panel.textContent).not.toContain("stripe");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #537: renders branch=org-wide and branch=specific deliveries shapes as their own chips without leaking branch names", async () => {
    // Lock in the branch chip vocabulary independently — the
    // primary Task #484 panel test exercises status + url chips,
    // so a focused test on branch is the cheapest way to keep
    // future label drift from sneaking past CI. Both branch
    // buckets must render a categorical label only — never the
    // numeric branch id and never the branch's display name —
    // because the panel summarises events across the whole org.
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    filterRescueTopResponse = {
      windowDays: 30,
      totals: { deliveries: 9, subscriptions: 0 },
      combos: [
        {
          surface: "deliveries",
          filterShape: { status: "all", event: false, url: false, branch: "org-wide" },
          filterSignature: "deliveries:{branch:org-wide,event:false,status:all,url:false}",
          shownCount: 4,
          resetCount: 2,
          totalCount: 6,
          lastSeenAt: new Date(NOW - 60_000).toISOString(),
        },
        {
          surface: "deliveries",
          filterShape: { status: "all", event: false, url: false, branch: "specific" },
          filterSignature: "deliveries:{branch:specific,event:false,status:all,url:false}",
          shownCount: 2,
          resetCount: 1,
          totalCount: 3,
          lastSeenAt: new Date(NOW - 2 * 60_000).toISOString(),
        },
      ],
    };
    try {
      renderPage();
      const panel = await screen.findByTestId("card-webhook-filter-rescue-top");
      const list = within(panel).getByTestId("list-filter-rescue-top");
      const rows = within(list).getAllByTestId(/row-filter-rescue-top-/);
      expect(rows).toHaveLength(2);
      const orgWideChips = within(rows[0]!)
        .getAllByTestId(/^chip-filter-rescue-shape-0-/)
        .map(el => el.textContent);
      expect(orgWideChips).toEqual(["Branch: org-wide"]);
      const specificChips = within(rows[1]!)
        .getAllByTestId(/^chip-filter-rescue-shape-1-/)
        .map(el => el.textContent);
      expect(specificChips).toEqual(["Branch: specific"]);
      // Defence in depth: the "specific" bucket must never be
      // expanded into a real branch name or numeric id at the
      // panel level.
      expect(panel.textContent).not.toMatch(/Branch:\s*\d/);
      expect(panel.textContent).not.toMatch(/Branch #\d/);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("reorders saved views by drag-and-drop in the Manage views dialog", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Seed three saved views in localStorage so the chip row + Manage views
    // button show up immediately.
    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers(); // userEvent needs real timers
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const manageBtn = await screen.findByTestId("button-manage-saved-views");
      await user.click(manageBtn);

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      // Initial order Alpha, Bravo, Charlie.
      const initialRows = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(initialRows).toEqual([
        "row-manage-view-Alpha",
        "row-manage-view-Bravo",
        "row-manage-view-Charlie",
      ]);

      // Drag Alpha (idx 0) onto Charlie (idx 2). DataTransfer is needed
      // for the dragstart handler to call setData.
      const alphaHandle = within(dialog).getByTestId("drag-handle-view-Alpha");
      const charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      const dataTransfer = {
        data: {} as Record<string, string>,
        dropEffect: "none" as string,
        effectAllowed: "none" as string,
        setData(type: string, val: string) { this.data[type] = val; },
        getData(type: string) { return this.data[type] ?? ""; },
        types: [] as string[],
      };
      fireEvent.dragStart(alphaHandle, { dataTransfer });
      fireEvent.dragOver(charlieRow, { dataTransfer });
      fireEvent.drop(charlieRow, { dataTransfer });
      fireEvent.dragEnd(alphaHandle, { dataTransfer });

      const reorderedRows = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(reorderedRows).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Charlie",
        "row-manage-view-Alpha",
      ]);

      // Save changes — order should persist back into localStorage.
      await user.click(within(dialog).getByTestId("button-manage-views-save"));

      const persisted = JSON.parse(
        window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
      ) as Array<{ name: string }>;
      expect(persisted.map((v) => v.name)).toEqual(["Bravo", "Charlie", "Alpha"]);
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #337: when the Manage views Save POST fails, the inline sync-failed indicator surfaces and the optimistic reorder is preserved (no silent rollback)", async () => {
    // Companion to the happy-path drag-and-drop reorder test above.
    // Pins the failure branch of replaceViewsMut: the wholesale-replace
    // POST returns 500, replaceViewsMut.onError fires noteSyncFailure
    // (which renders `status-saved-views-sync-failed`), and the
    // optimistic local order set by commitManageViews is left in place
    // so the admin's reorder isn't silently lost. Without coverage here
    // a regression that rolled the chip row back on error — or that
    // dropped the inline indicator — would only surface during a real
    // outage.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers(); // userEvent needs real timers
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const manageBtn = await screen.findByTestId("button-manage-saved-views");
      await user.click(manageBtn);

      const dialog = await screen.findByTestId("dialog-manage-saved-views");

      // Drag Alpha (idx 0) onto Charlie (idx 2) — same gesture as the
      // happy-path reorder test so the only thing being varied is the
      // server response.
      const alphaHandle = within(dialog).getByTestId("drag-handle-view-Alpha");
      const charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      const dataTransfer = {
        data: {} as Record<string, string>,
        dropEffect: "none" as string,
        effectAllowed: "none" as string,
        setData(type: string, val: string) { this.data[type] = val; },
        getData(type: string) { return this.data[type] ?? ""; },
        types: [] as string[],
      };
      fireEvent.dragStart(alphaHandle, { dataTransfer });
      fireEvent.dragOver(charlieRow, { dataTransfer });
      fireEvent.drop(charlieRow, { dataTransfer });
      fireEvent.dragEnd(alphaHandle, { dataTransfer });

      const reorderedRows = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(reorderedRows).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Charlie",
        "row-manage-view-Alpha",
      ]);

      // Arm the next saved-views POST (the wholesale replace) to fail
      // with a 500 — this is the transient, retryable failure mode the
      // inline indicator + backoff retry are meant to absorb.
      savedViewsPostFailures = 1;

      // Save changes. The dialog optimistically applies the reorder
      // and dispatches replaceViewsMut, which will hit our armed 500.
      await user.click(within(dialog).getByTestId("button-manage-views-save"));

      // (1) Inline indicator appears next to the Saved-views label.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveTextContent(/pending sync, retrying/i);
      expect(indicator).toHaveAttribute("role", "status");

      // (2) The locally-reordered chip row is still on screen — no
      // silent rollback to the pre-save Alpha/Bravo/Charlie order.
      await waitFor(() => {
        const chipNames = within(screen.getByTestId("block-saved-views"))
          .getAllByTestId(/^chip-saved-view-/)
          .map((el) => el.getAttribute("data-testid"));
        expect(chipNames).toEqual([
          "chip-saved-view-Bravo",
          "chip-saved-view-Charlie",
          "chip-saved-view-Alpha",
        ]);
      });

      // (3) The localStorage write-through cache also reflects the
      // optimistic order, so a reload would keep the admin's reorder
      // visible while the queued retry catches the server back up.
      const persisted = JSON.parse(
        window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
      ) as Array<{ name: string }>;
      expect(persisted.map((v) => v.name)).toEqual([
        "Bravo",
        "Charlie",
        "Alpha",
      ]);
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #303: reorders personal saved view chips by dragging them directly in the chip row (no dialog)", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");
      const initialNames = within(block)
        .getAllByTestId(/^chip-saved-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(initialNames).toEqual([
        "chip-saved-view-Alpha",
        "chip-saved-view-Bravo",
        "chip-saved-view-Charlie",
      ]);

      const alphaChip = within(block).getByTestId("chip-saved-view-Alpha");
      const charlieChip = within(block).getByTestId("chip-saved-view-Charlie");
      // Personal chips are draggable in-row (data-chip-drag-kind="personal")
      // so admins can rearrange the row without opening the dialog.
      expect(alphaChip).toHaveAttribute("data-draggable", "1");
      expect(alphaChip).toHaveAttribute("data-chip-drag-kind", "personal");

      const dataTransfer = {
        data: {} as Record<string, string>,
        dropEffect: "none" as string,
        effectAllowed: "none" as string,
        setData(type: string, val: string) { this.data[type] = val; },
        getData(type: string) { return this.data[type] ?? ""; },
        types: [] as string[],
      };
      fireEvent.dragStart(alphaChip, { dataTransfer });
      fireEvent.dragOver(charlieChip, { dataTransfer });
      fireEvent.drop(charlieChip, { dataTransfer });
      fireEvent.dragEnd(alphaChip, { dataTransfer });

      await waitFor(() => {
        const reordered = within(
          screen.getByTestId("block-saved-views"),
        )
          .getAllByTestId(/^chip-saved-view-/)
          .map((el) => el.getAttribute("data-testid"));
        expect(reordered).toEqual([
          "chip-saved-view-Bravo",
          "chip-saved-view-Charlie",
          "chip-saved-view-Alpha",
        ]);
      });

      // Reorder must persist to the same localStorage entry that
      // hydrates the chip row on the next mount, so a reload keeps the
      // admin's chosen sequence.
      await waitFor(() => {
        const persisted = JSON.parse(
          window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
        ) as Array<{ name: string }>;
        expect(persisted.map((v) => v.name)).toEqual([
          "Bravo",
          "Charlie",
          "Alpha",
        ]);
      });
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #310: Default view chip tooltip shows when + from where it was last set", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Server says: a default exists, last set 3 hours ago from
    // "Safari on iPad". The chip's title should fold both into one
    // sentence so an admin who finds the toolbar in an unexpected
    // baseline can immediately reconcile it.
    defaultViewResponse = {
      view: {
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      },
      updatedAt: new Date(NOW - 3 * 60 * 60_000).toISOString(),
      deviceLabel: "Safari on iPad",
    };

    renderPage();

    const chipBtn = await screen.findByTestId("button-apply-default-view");
    expect(chipBtn).toHaveAttribute(
      "title",
      "Snap the toolbar to your personal default (sort, filters, page size). Set 3 hours ago from Safari on iPad.",
    );
  });

  it("Task #310: Default view chip tooltip omits the device suffix when the server has no label", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Pre-rollout rows have updated_at populated but no device_label;
    // we should still render the time hint and just skip the suffix.
    defaultViewResponse = {
      view: {
        subSort: "rows_desc",
        minMb: "",
        minRows: "5",
        subUrlQuery: "",
        pageSize: 50,
      },
      updatedAt: new Date(NOW - 30 * 60_000).toISOString(),
      deviceLabel: null,
    };

    renderPage();

    const chipBtn = await screen.findByTestId("button-apply-default-view");
    expect(chipBtn).toHaveAttribute(
      "title",
      "Snap the toolbar to your personal default (sort, filters, page size). Set 30 minutes ago.",
    );
  });

  it("Task #310: Default view chip tooltip falls back to the plain hint when no metadata is known", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // No server payload yet — but the local-storage write-through
    // cache from a previous session is still here, so the chip
    // renders. The tooltip should drop the "Set N ago" sentence
    // entirely rather than showing a misleading half-string.
    window.localStorage.setItem(
      "hims.webhookSubs.defaultView",
      JSON.stringify({
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      }),
    );
    defaultViewResponse = { view: null, updatedAt: null, deviceLabel: null };

    try {
      renderPage();
      const chipBtn = await screen.findByTestId("button-apply-default-view");
      expect(chipBtn).toHaveAttribute(
        "title",
        "Snap the toolbar to your personal default (sort, filters, page size).",
      );
    } finally {
      window.localStorage.clear();
    }
  });

  it("Task #440: Default-view sync toast carries a compact filter snapshot and a (changed: ...) diff line when the OCC stale_default_view server reply lands while a previous Default is hydrated", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Prior hydrated default (sort=rows_desc, ≥5 rows). The "Update
    // default" button needs an actively-divergent toolbar to be
    // enabled, so the URL below pushes a different sort+minMb pair
    // that becomes vars.view, while `defaultView` state stays at
    // this hydrated baseline — making it the `previousView` the
    // mutation captures before its optimistic write.
    defaultViewResponse = {
      view: {
        subSort: "rows_desc",
        minMb: "",
        minRows: "5",
        subUrlQuery: "",
        pageSize: 25,
      },
      updatedAt: new Date(NOW - 60 * 60_000).toISOString(),
      deviceLabel: "Chrome on macOS",
    };
    // Server reports a NEWER concurrent write from another tab/device
    // with a different sort + minMb, so the toast diff should call out
    // both fields ("(changed: sort, minMb)") and the snapshot summary
    // should read in lockstep with the audit-panel descriptors.
    defaultViewPutHandler = async () =>
      new Response(
        JSON.stringify({
          error: "stale_default_view",
          current: {
            view: {
              subSort: "bytes_desc",
              minMb: "10",
              minRows: "5",
              subUrlQuery: "",
              pageSize: 25,
            },
            updatedAt: new Date(NOW - 30_000).toISOString(),
            deviceLabel: "Safari on iPad",
          },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );

    // Push a divergent toolbar state via the URL so the "Update
    // default" button is enabled. The page reads subSort+minMb from
    // the URL on mount.
    window.history.replaceState(
      null,
      "",
      "/?subSort=bytes_asc&minMb=20",
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      const setBtn = await screen.findByTestId("button-set-default-view");
      await waitFor(() => expect(setBtn).not.toBeDisabled());
      await user.click(setBtn);

      // Wait for the destructive collision toast to fire.
      await waitFor(() => {
        const collisionCall = toastSpy.mock.calls.find(
          ([arg]) =>
            (arg as { title?: string })?.title ===
            "Default view was updated elsewhere",
        );
        expect(collisionCall).toBeDefined();
      });
      const collisionCall = toastSpy.mock.calls.find(
        ([arg]) =>
          (arg as { title?: string })?.title ===
          "Default view was updated elsewhere",
      )!;
      const arg = collisionCall[0] as {
        title: string;
        description: ReactNode;
        variant?: string;
      };
      expect(arg.variant).toBe("destructive");

      // Render the JSX description into a detached container so we
      // can assert on the snapshot summary + diff line testids.
      const { getByTestId, queryByTestId } = render(
        arg.description as ReactElement,
      );
      const summary = getByTestId("text-default-view-toast-summary");
      // Mirrors SNAPSHOT_FIELD_DESCRIPTORS' format() output for the
      // server's `current` snapshot above.
      expect(summary).toHaveTextContent(
        "New filters: sort: bytes_desc · ≥10 MB · ≥5 rows · any url",
      );
      const diff = queryByTestId("text-default-view-toast-diff");
      expect(diff).not.toBeNull();
      // sort + minMb differ between the prior hydrated default and
      // the server's current snapshot; minRows + urlQuery match, so
      // they MUST NOT appear in the diff.
      expect(diff).toHaveTextContent("(changed: sort, minMb)");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #440: Default-view sync toast omits the (changed: ...) diff line when the prior hydrated Default's four shared-view fields exactly match the server's current snapshot (pageSize differences are deliberately not surfaced)", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    defaultViewResponse = {
      view: {
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      },
      updatedAt: new Date(NOW - 60 * 60_000).toISOString(),
      deviceLabel: "Chrome on macOS",
    };
    defaultViewPutHandler = async () =>
      new Response(
        JSON.stringify({
          error: "stale_default_view",
          current: {
            view: {
              subSort: "bytes_desc",
              minMb: "10",
              minRows: "",
              subUrlQuery: "",
              // Only pageSize differs — must not appear in the diff.
              pageSize: 50,
            },
            updatedAt: new Date(NOW - 30_000).toISOString(),
            deviceLabel: "Safari on iPad",
          },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );

    window.history.replaceState(
      null,
      "",
      "/?subSort=bytes_asc&minMb=20",
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      const setBtn = await screen.findByTestId("button-set-default-view");
      await waitFor(() => expect(setBtn).not.toBeDisabled());
      await user.click(setBtn);

      await waitFor(() => {
        const c = toastSpy.mock.calls.find(
          ([arg]) =>
            (arg as { title?: string })?.title ===
            "Default view was updated elsewhere",
        );
        expect(c).toBeDefined();
      });
      const call = toastSpy.mock.calls.find(
        ([arg]) =>
          (arg as { title?: string })?.title ===
          "Default view was updated elsewhere",
      )!;
      const arg = call[0] as { description: ReactNode };
      const { getByTestId, queryByTestId } = render(
        arg.description as ReactElement,
      );
      expect(getByTestId("text-default-view-toast-summary")).toHaveTextContent(
        "New filters: sort: bytes_desc · ≥10 MB · any rows · any url",
      );
      expect(queryByTestId("text-default-view-toast-diff")).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #440: Default-view sync toast falls back to the plain single-line description (no JSX, no snapshot testids) when the 409 stale_default_view reply carries no `current` payload at all", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    defaultViewResponse = {
      view: {
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      },
      updatedAt: new Date(NOW - 60 * 60_000).toISOString(),
      deviceLabel: "Chrome on macOS",
    };
    // Server returns 409 with NO `current` payload (older API shape
    // or the row was deleted out from under us mid-flight). The
    // error handler's defensive fallback should fire — the toast
    // description must remain the plain string the page used before
    // Task #440 was added, with no embedded JSX.
    defaultViewPutHandler = async () =>
      new Response(
        JSON.stringify({ error: "stale_default_view" }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      );

    window.history.replaceState(
      null,
      "",
      "/?subSort=bytes_asc&minMb=20",
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      const setBtn = await screen.findByTestId("button-set-default-view");
      await waitFor(() => expect(setBtn).not.toBeDisabled());
      await user.click(setBtn);

      await waitFor(() => {
        const c = toastSpy.mock.calls.find(
          ([arg]) =>
            (arg as { title?: string })?.title ===
            "Default view was updated elsewhere",
        );
        expect(c).toBeDefined();
      });
      const call = toastSpy.mock.calls.find(
        ([arg]) =>
          (arg as { title?: string })?.title ===
          "Default view was updated elsewhere",
      )!;
      const arg = call[0] as { description: ReactNode };
      // The defensive fallback branch issues a string description,
      // not a JSX node — and crucially does NOT include the snapshot
      // summary or the (changed: ...) diff line.
      expect(typeof arg.description).toBe("string");
      expect(arg.description as string).not.toContain("New filters:");
      expect(arg.description as string).not.toContain("changed:");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #721: realtime shared-view toast renders the snapshot summary AND a (changed: ...) diff line when another admin's pushed update diverges from the locally-hydrated org chip", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Locally-hydrated org chip (the diff baseline). The toast's
    // changed-fields line is computed against the matching org-scope
    // chip already on screen, so this must be loaded before the
    // realtime batch lands — which is why we wait for it below.
    sharedViewsRows = [
      {
        name: "Big writes",
        scope: "org",
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "",
        authorUserId: 9,
        authorName: "Alex Author",
        pinned: false,
        hidden: false,
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ];

    vi.useRealTimers();
    const { qc } = renderPage();

    // Wait for the org chip to hydrate so the toast's local snapshot
    // lookup has authoritative data when the batch is processed.
    await screen.findByTestId("chip-saved-view-Big writes");

    // Now stage the realtime push: another admin bumped the size
    // threshold from ≥10 MB to ≥25 MB. Force a refetch so the events
    // flow through the same cursor/dedupe/toast pipeline the SSE
    // trigger uses in production.
    sharedViewEventsPoll = {
      events: [
        {
          id: 31,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Big writes",
          action: "updated",
          createdAt: new Date(NOW - 30_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "25",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 31,
    };
    await act(async () => {
      await qc.invalidateQueries({
        queryKey: ["public-api-webhooks-shared-view-events", 1],
      });
    });

    // The "Shared view updated" toast should have fired with a JSX
    // description carrying both the summary and the diff line.
    await waitFor(() => {
      const call = toastSpy.mock.calls.find(
        ([arg]) => (arg as { title?: string })?.title === "Shared view updated",
      );
      expect(call).toBeDefined();
    });
    const updatedCall = toastSpy.mock.calls.find(
      ([arg]) => (arg as { title?: string })?.title === "Shared view updated",
    )!;
    const arg = updatedCall[0] as { title: string; description: ReactNode };

    const { getByTestId, queryByTestId } = render(arg.description as ReactElement);
    const summary = getByTestId("text-shared-view-toast-summary-31");
    // Mirrors SNAPSHOT_FIELD_DESCRIPTORS' format() output for the
    // pushed snapshot above.
    expect(summary).toHaveTextContent(
      "New filters: sort: bytes_desc · ≥25 MB · any rows · any url",
    );
    const diff = queryByTestId("text-shared-view-toast-diff-31");
    expect(diff).not.toBeNull();
    // Only minMb diverges from the hydrated chip; the diff renders the
    // value transition (prior → current) for that single field. The
    // other three fields match, so they MUST NOT appear in the diff.
    expect(
      queryByTestId("text-shared-view-toast-field-minMb-31"),
    ).not.toBeNull();
    expect(
      getByTestId("text-shared-view-toast-field-minMb-31-prior"),
    ).toHaveTextContent("≥10 MB");
    expect(
      getByTestId("text-shared-view-toast-field-minMb-31-current"),
    ).toHaveTextContent("≥25 MB");
    expect(queryByTestId("text-shared-view-toast-field-sort-31")).toBeNull();
    expect(queryByTestId("text-shared-view-toast-field-minRows-31")).toBeNull();
    expect(queryByTestId("text-shared-view-toast-field-urlQuery-31")).toBeNull();
  });

  it("Task #721: realtime shared-view toast renders the snapshot summary but OMITS the diff line when the pushed update matches the locally-hydrated org chip", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Locally-hydrated org chip whose four shared-view fields exactly
    // match the snapshot the realtime push will carry.
    sharedViewsRows = [
      {
        name: "Big writes",
        scope: "org",
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "",
        authorUserId: 9,
        authorName: "Alex Author",
        pinned: false,
        hidden: false,
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ];

    vi.useRealTimers();
    const { qc } = renderPage();

    await screen.findByTestId("chip-saved-view-Big writes");

    sharedViewEventsPoll = {
      events: [
        {
          id: 42,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Big writes",
          action: "updated",
          createdAt: new Date(NOW - 30_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "10",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 42,
    };
    await act(async () => {
      await qc.invalidateQueries({
        queryKey: ["public-api-webhooks-shared-view-events", 1],
      });
    });

    await waitFor(() => {
      const call = toastSpy.mock.calls.find(
        ([arg]) => (arg as { title?: string })?.title === "Shared view updated",
      );
      expect(call).toBeDefined();
    });
    const updatedCall = toastSpy.mock.calls.find(
      ([arg]) => (arg as { title?: string })?.title === "Shared view updated",
    )!;
    const arg = updatedCall[0] as { title: string; description: ReactNode };

    const { getByTestId, queryByTestId } = render(arg.description as ReactElement);
    const summary = getByTestId("text-shared-view-toast-summary-42");
    expect(summary).toHaveTextContent(
      "New filters: sort: bytes_desc · ≥10 MB · any rows · any url",
    );
    // No field diverges from the hydrated chip, so the diff line must
    // be absent entirely.
    expect(queryByTestId("text-shared-view-toast-diff-42")).toBeNull();
  });

  it("reorders saved views via keyboard drag (Space pickup, ArrowDown, Space drop) and announces position changes", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      const announcement = within(dialog).getByTestId(
        "sr-manage-views-announcement",
      );
      // Empty before any interaction.
      expect(announcement).toHaveTextContent("");

      // Focus + Space picks up Alpha (the row at index 0).
      const alphaHandle = within(dialog).getByTestId(
        "drag-handle-view-Alpha",
      ) as HTMLButtonElement;
      alphaHandle.focus();
      expect(document.activeElement).toBe(alphaHandle);

      await user.keyboard(" ");
      expect(announcement).toHaveTextContent(
        /Picked up Alpha\. Current position 1 of 3/,
      );
      // The row reflects the grabbed state for assistive tech.
      expect(
        within(dialog).getByTestId("row-manage-view-Alpha"),
      ).toHaveAttribute("data-keyboard-grabbed", "1");
      expect(alphaHandle).toHaveAttribute("aria-pressed", "true");

      // ArrowDown moves Alpha to position 2 (between Bravo and Charlie).
      await user.keyboard("{ArrowDown}");
      let order = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Alpha",
        "row-manage-view-Charlie",
      ]);
      expect(announcement).toHaveTextContent(/Alpha, position 2 of 3/);

      // Another ArrowDown moves Alpha to the bottom.
      await user.keyboard("{ArrowDown}");
      order = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Charlie",
        "row-manage-view-Alpha",
      ]);
      expect(announcement).toHaveTextContent(/Alpha, position 3 of 3/);

      // ArrowDown at the bottom is a no-op (no announcement update).
      await user.keyboard("{ArrowDown}");
      order = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Charlie",
        "row-manage-view-Alpha",
      ]);

      // Space drops; grabbed state clears.
      await user.keyboard(" ");
      expect(announcement).toHaveTextContent(/Dropped Alpha at position 3 of 3/);
      expect(
        within(dialog).getByTestId("row-manage-view-Alpha"),
      ).toHaveAttribute("data-keyboard-grabbed", "0");

      // The drag-handle button's accessible label updates so a screen
      // reader user re-reading the focused control after a drop hears
      // the latest position.
      expect(alphaHandle).toHaveAttribute(
        "aria-label",
        expect.stringContaining("Reorder view Alpha"),
      );
      expect(alphaHandle).toHaveAttribute("aria-pressed", "false");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Escape during a keyboard drag restores the original position without closing the dialog", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      const bravoHandle = within(dialog).getByTestId(
        "drag-handle-view-Bravo",
      ) as HTMLButtonElement;
      bravoHandle.focus();

      // Pick up Bravo (idx 1), move it up to idx 0, then cancel.
      await user.keyboard(" ");
      await user.keyboard("{ArrowUp}");
      let order = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Alpha",
        "row-manage-view-Charlie",
      ]);

      await user.keyboard("{Escape}");

      // Order is restored to the original Alpha/Bravo/Charlie sequence.
      order = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-manage-view-Alpha",
        "row-manage-view-Bravo",
        "row-manage-view-Charlie",
      ]);
      // Dialog is still open — Escape should have been swallowed by the
      // keyboard-drag handler so it doesn't bubble up to Radix.
      expect(
        screen.queryByTestId("dialog-manage-saved-views"),
      ).toBeInTheDocument();

      const announcement = within(dialog).getByTestId(
        "sr-manage-views-announcement",
      );
      expect(announcement).toHaveTextContent(
        /Cancelled\. Bravo returned to position 2 of 3/,
      );
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #436: keyboard-grabbed chip row shows the same insertion-line cue as the mouse drag, flipping side as the chip moves and clearing on Space/Escape", async () => {
    // Mirror of the Task #344 mouse-drag spec further up the file
    // but driven entirely from the keyboard. We seed three personal
    // chips, focus the leftmost, pick it up with Space, and then
    // assert that each Arrow press lights up `chip-drop-line-<name>`
    // on the neighbour the chip just slid past — same testid the
    // mouse-drag covers — with `data-side` matching the gap's side
    // relative to that neighbour. Drop (Space) and Cancel (Escape)
    // both clear the indicator so the row returns to its idle
    // state. This locks the parity in so a future tweak to the
    // chip render can't silently regress the keyboard-only cue.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");
      // Personal chips render as the chip span itself (not a child
      // button) — they're focusable via tabIndex={0} for keyboard
      // drag. Focus Alpha and pick it up with Space.
      const alphaChip = within(block).getByTestId("chip-saved-view-Alpha") as HTMLElement;
      alphaChip.focus();
      expect(document.activeElement).toBe(alphaChip);

      await user.keyboard(" ");
      expect(alphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "1");
      // Pickup itself doesn't move the chip — the cue should NOT
      // appear yet. Mirrors the mouse-drag behaviour of holding
      // mousedown but not yet hovering a sibling.
      expect(
        within(block).queryByTestId("chip-drop-line-Alpha"),
      ).not.toBeInTheDocument();
      expect(
        within(block).queryByTestId("chip-drop-line-Bravo"),
      ).not.toBeInTheDocument();
      expect(
        within(block).queryByTestId("chip-drop-line-Charlie"),
      ).not.toBeInTheDocument();
      expect(
        within(block).getByTestId("chip-saved-view-Bravo"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");

      // ── ArrowRight #1: Alpha moves from idx 0 to idx 1. The chip
      // that was at idx 1 (Bravo) is now at idx 0, so it sits to
      // the LEFT of grabbed Alpha — the gap (where grabbed sits)
      // is on Bravo's RIGHT edge. Same rule the mouse-drag uses
      // when draggedChipIdx < idx → dropRight.
      await user.keyboard("{ArrowRight}");
      let order = within(block)
        .getAllByTestId(/^chip-saved-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "chip-saved-view-Bravo",
        "chip-saved-view-Alpha",
        "chip-saved-view-Charlie",
      ]);
      const bravoChip = within(block).getByTestId(
        "chip-saved-view-Bravo",
      ) as HTMLElement;
      const lineBravo = within(block).getByTestId("chip-drop-line-Bravo");
      expect(lineBravo).toHaveAttribute("data-side", "right");
      expect(bravoChip).toHaveAttribute("data-chip-keyboard-drop-side", "right");
      // The grabbed chip itself never carries the cue — only the
      // neighbour it slid past does. Asserting the negative
      // catches a regression where the cue accidentally fires on
      // the source chip.
      expect(
        within(block).queryByTestId("chip-drop-line-Alpha"),
      ).not.toBeInTheDocument();
      expect(alphaChip).toHaveAttribute("data-chip-keyboard-drop-side", "");
      // Charlie wasn't passed, so it stays line-free.
      expect(
        within(block).queryByTestId("chip-drop-line-Charlie"),
      ).not.toBeInTheDocument();

      // ── ArrowRight #2: Alpha moves from idx 1 to idx 2. Now
      // Charlie is the just-passed neighbour and the cue flips
      // to its RIGHT edge.
      await user.keyboard("{ArrowRight}");
      order = within(block)
        .getAllByTestId(/^chip-saved-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "chip-saved-view-Bravo",
        "chip-saved-view-Charlie",
        "chip-saved-view-Alpha",
      ]);
      const charlieChip = within(block).getByTestId(
        "chip-saved-view-Charlie",
      ) as HTMLElement;
      expect(within(block).getByTestId("chip-drop-line-Charlie")).toHaveAttribute(
        "data-side",
        "right",
      );
      expect(charlieChip).toHaveAttribute(
        "data-chip-keyboard-drop-side",
        "right",
      );
      // Bravo's cue from the previous press must clear — only ONE
      // neighbour can be the active "would-land" hint at a time,
      // matching how the mouse-drag indicator never lights up two
      // chips simultaneously.
      expect(
        within(block).queryByTestId("chip-drop-line-Bravo"),
      ).not.toBeInTheDocument();
      expect(bravoChip).toHaveAttribute("data-chip-keyboard-drop-side", "");

      // ── ArrowLeft: Alpha moves back to idx 1. The chip
      // previously at idx 1 (Charlie) is now at idx 2 — so
      // Charlie sits to the RIGHT of grabbed Alpha and the gap
      // is on Charlie's LEFT edge. Side flips from "right" to
      // "left" on the same neighbour.
      await user.keyboard("{ArrowLeft}");
      order = within(block)
        .getAllByTestId(/^chip-saved-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "chip-saved-view-Bravo",
        "chip-saved-view-Alpha",
        "chip-saved-view-Charlie",
      ]);
      expect(within(block).getByTestId("chip-drop-line-Charlie")).toHaveAttribute(
        "data-side",
        "left",
      );
      expect(
        within(block).getByTestId("chip-saved-view-Charlie"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "left");

      // ── Escape clears both the grab AND the insertion-line cue.
      // The Task #368 dialog spec already locks this in for the
      // Manage views dialog; we lock the chip-row variant in here
      // so the cue can't outlive a cancelled grab.
      await user.keyboard("{Escape}");
      const alphaAfterEscape = within(block).getByTestId(
        "chip-saved-view-Alpha",
      ) as HTMLElement;
      expect(alphaAfterEscape).toHaveAttribute(
        "data-chip-keyboard-grabbed",
        "0",
      );
      expect(
        within(block).queryByTestId("chip-drop-line-Charlie"),
      ).not.toBeInTheDocument();
      expect(
        within(block).queryByTestId("chip-drop-line-Bravo"),
      ).not.toBeInTheDocument();
      expect(
        within(block).getByTestId("chip-saved-view-Charlie"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(
        within(block).getByTestId("chip-saved-view-Bravo"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #491: pinned-shared chip row supports Space/Arrow/Space keyboard reorder with its OWN polite SR live region (separate from the personal one) and commits via the pinned-reorder PUT", async () => {
    // Locks in the chip-row keyboard-drag UX for org-admins:
    //   1. Pinned-shared chips in the chip row above the table are
    //      keyboard-draggable the same way personal chips are
    //      (Space pickup, Arrow move with `chip-drop-line-<name>`
    //      insertion-line cue, Space drop).
    //   2. The pickup / move / drop narration lands in
    //      `sr-chip-row-pinned-shared-announcement` — the personal
    //      bucket's polite live region
    //      (`sr-chip-row-personal-announcement`) MUST stay empty so
    //      the two buckets never compete for the same SR buffer.
    //   3. Drop fires the existing pinned-shared reorder PUT
    //      (`/saved-views/shared-prefs-order`) with the post-move
    //      pinned-name list — same optimistic+rollback shape the
    //      mouse-drag chip-row flow uses.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Three pinned-shared chips so we have room to move and at
    // least one personal chip so the chip row mixes both buckets
    // — the test asserts the personal-bucket live region stays
    // silent throughout, which is only meaningful if a personal
    // chip is actually rendered next to the shared ones.
    const seeded: Array<Record<string, unknown>> = [
      { name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgBravo", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgCharlie", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    // Pinned-shared keyboard drag is gated on `isOrgAdmin`
    // (= hasRole("org_admin", "super_admin")), which the suite-wide
    // auth mock leaves false by default. Opt this single test in
    // via the hoisted `mockedRoles` slot established by Task #484,
    // then clear it in finally so the next test starts from the
    // default branch-admin shape again. (afterEach also clears
    // mockedRoles, but the explicit reset keeps the symmetry with
    // the rest of the chip-row tests obvious.)
    mockedRoles.push("org_admin");

    // Capture the PUT body so we can assert the drop committed
    // with the post-move pinned order.
    const reorderCalls: string[][] = [];
    pinnedReorderHandler = async (names) => {
      reorderCalls.push(names);
      return new Response(
        JSON.stringify({
          rows: seeded.map((r) => {
            if ((r.scope as string | undefined) !== "org") return r;
            const idx = names.indexOf(r.name as string);
            return { ...r, pinned: idx >= 0 };
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      // Both polite live regions are rendered (this is the
      // headline contract — the suite must be able to read each
      // bucket's announcement without the other in the way).
      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const sharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      expect(personalSr).toHaveAttribute("aria-live", "polite");
      expect(sharedSr).toHaveAttribute("aria-live", "polite");
      expect(personalSr).toHaveTextContent("");
      expect(sharedSr).toHaveTextContent("");

      // Confirm the initial pinned-shared order in the chip row.
      const initialOrgOrder = within(block)
        .queryAllByTestId(/^chip-saved-view-/)
        .filter((el) => el.getAttribute("data-scope") === "org")
        .map(
          (el) =>
            el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
        );
      expect(initialOrgOrder).toEqual(["OrgAlpha", "OrgBravo", "OrgCharlie"]);

      // Focus OrgAlpha and pick it up with Space.
      const orgAlphaChip = within(block).getByTestId(
        "chip-saved-view-OrgAlpha",
      ) as HTMLElement;
      orgAlphaChip.focus();
      expect(document.activeElement).toBe(orgAlphaChip);

      await user.keyboard(" ");
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "1");
      // Pickup narration lands in the SHARED region only — the
      // personal region must stay empty even though the chip row
      // also contains personal chips.
      expect(sharedSr).toHaveTextContent(
        /Picked up pinned shared view OrgAlpha\. Position 1 of 3\./,
      );
      expect(personalSr).toHaveTextContent("");

      // ── ArrowRight: OrgAlpha moves from idx 0 to idx 1. The
      // chip that was at idx 1 (OrgBravo) is now at idx 0, so it
      // sits to the LEFT of grabbed OrgAlpha → the gap is on
      // OrgBravo's RIGHT edge (same rule the personal-chip
      // Task #436 spec locks in). The PUT must NOT have fired
      // yet — local-only swaps until drop.
      await user.keyboard("{ArrowRight}");
      const afterArrow = within(block)
        .queryAllByTestId(/^chip-saved-view-/)
        .filter((el) => el.getAttribute("data-scope") === "org")
        .map(
          (el) =>
            el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
        );
      expect(afterArrow).toEqual(["OrgBravo", "OrgAlpha", "OrgCharlie"]);
      const lineBravo = within(block).getByTestId("chip-drop-line-OrgBravo");
      expect(lineBravo).toHaveAttribute("data-side", "right");
      expect(sharedSr).toHaveTextContent(/OrgAlpha, position 2 of 3\./);
      expect(personalSr).toHaveTextContent("");
      expect(reorderCalls).toEqual([]);

      // ── Drop with Space. Drop narration fires in the shared
      // region only and the pinned-reorder PUT lands with the
      // post-move pinned name list.
      await user.keyboard(" ");
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "0");
      expect(sharedSr).toHaveTextContent(
        /Dropped pinned shared view OrgAlpha at position 2 of 3\./,
      );
      expect(personalSr).toHaveTextContent("");
      // Insertion-line cue must clear after drop.
      expect(
        within(block).queryByTestId("chip-drop-line-OrgBravo"),
      ).not.toBeInTheDocument();

      await vi.waitFor(() => {
        expect(reorderCalls.length).toBe(1);
      });
      expect(reorderCalls[0]).toEqual(["OrgBravo", "OrgAlpha", "OrgCharlie"]);
    } finally {
      mockedRoles.length = 0;
      pinnedReorderHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #391: focused unpinned shared chip exposes a discoverable keyboard affordance — Space pins via the per-chip PUT, M opens Manage views, narration scoped to the unpinned-shared SR region only, and the affordance is gated to org admins", async () => {
    // Locks in the chip-row keyboard a11y for the THIRD bucket
    // (unpinned shared chips), keeping the row's keyboard story
    // consistent with the personal (Task #377) and pinned-shared
    // (Task #491) buckets above:
    //   1. A focused unpinned shared chip is keyboard-focusable
    //      for org admins: `tabIndex=0`, `role="button"`, the
    //      narrower `aria-keyshortcuts="Space Enter M"` (no
    //      Arrow/Escape — the chip isn't part of any local-only
    //      reorder state machine), and an `aria-label` that spells
    //      out both affordances so screen-reader users discover
    //      them without hovering the title attribute.
    //   2. Pressing Space fires the same per-chip pinned-pref PUT
    //      (`/saved-views/shared-prefs/<name>` with `{ pinned: true }`)
    //      the mouse-driven Pin button uses, so the optimistic
    //      merge / retry semantics from `sharedPrefMut` are reused
    //      verbatim (no parallel pin code path).
    //   3. Pressing "m" opens the Manage views dialog
    //      (`dialog-manage-saved-views`) — the same path the
    //      toolbar's Manage button takes — so admins who'd rather
    //      reorder from the dialog can bypass the in-row
    //      pin-and-place flow.
    //   4. Both actions narrate ONLY into the bucket-scoped
    //      `sr-chip-row-unpinned-shared-announcement` polite live
    //      region — the personal and pinned-shared SR regions
    //      stay empty so the three buckets never compete for the
    //      same SR buffer (regression guard for the bucket-scoped
    //      routing, mirroring the Task #491 split).
    //   5. A non-org-admin (the suite-wide branch-admin default)
    //      does NOT get the focusable affordance — the chip stays
    //      `tabIndex=undefined` so we don't add a dead-end tab
    //      stop for users who can't act on it. The downstream
    //      pinned-reorder PUT is org-admin-gated server-side, so
    //      pinning would just hit the same wall a branch admin
    //      hits today.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Seed all three chip kinds so the row genuinely mixes
    // personal + pinned-shared + unpinned-shared. The
    // bucket-scoped SR-region silence assertions below are only
    // meaningful when the other two buckets actually render in
    // the same row.
    const seeded: Array<Record<string, unknown>> = [
      { name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgPinned", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgUnpinned", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: false, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    // Branch-admin baseline first — the affordance must be hidden
    // for non-org-admins. We render once, assert the absence of
    // the focusable surface, unmount, then opt the second render
    // into `org_admin` and exercise the happy path.
    try {
      vi.useRealTimers();

      // ── Branch-admin baseline (no `org_admin` role pushed).
      const baseline = renderPage();
      await screen.findByTestId("text-retention-last-purge-relative");
      const baselineBlock = await screen.findByTestId("block-saved-views");
      const baselineUnpinned = within(baselineBlock).getByTestId(
        "chip-saved-view-OrgUnpinned",
      ) as HTMLElement;
      // No tabIndex on the chip itself — the chip is not a
      // keyboard tab stop for non-org-admins. (Inner controls
      // like Apply / Pin remain reachable via Tab as before.)
      expect(baselineUnpinned).not.toHaveAttribute("tabindex");
      expect(baselineUnpinned).not.toHaveAttribute("aria-keyshortcuts");
      expect(baselineUnpinned).not.toHaveAttribute("role");
      // Personal + pinned-shared chips are also non-draggable
      // for branch admins (pinned reorder is org-admin-only),
      // so the personal chip does keep its tabIndex but the
      // pinned-shared chip stays unfocusable here too — the
      // assertion that matters for THIS test is that adding the
      // unpinned-shared affordance didn't accidentally open
      // either one up to the wrong audience.
      const baselinePinned = within(baselineBlock).getByTestId(
        "chip-saved-view-OrgPinned",
      ) as HTMLElement;
      expect(baselinePinned).not.toHaveAttribute("aria-keyshortcuts");
      baseline.unmount();
      cleanup();

      // ── Org-admin happy path. Push the role through the
      // hoisted `mockedRoles` slot the auth mock reads from.
      mockedRoles.push("org_admin");

      // Capture every per-chip pinned-pref PUT so the assertion
      // below can verify the body shape (`{ pinned: true }`) and
      // the URL-encoded chip name. Echo the row back with
      // `pinned: true` flipped on so `mergeSavedViews` doesn't
      // crash on a missing `rows` field (the catch-all default).
      const pinPuts: Array<{
        name: string;
        pinned?: boolean;
        hidden?: boolean;
      }> = [];
      sharedPrefHandler = async ({ name, pinned, hidden }) => {
        pinPuts.push({ name, pinned, hidden });
        return new Response(
          JSON.stringify({
            rows: seeded.map((r) =>
              r.name === name ? { ...r, pinned: pinned === true } : r,
            ),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };

      const user = userEvent.setup();
      renderPage();
      await screen.findByTestId("text-retention-last-purge-relative");
      const block = await screen.findByTestId("block-saved-views");

      // All three polite live regions render side-by-side — the
      // headline contract for bucket-scoped SR routing.
      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const pinnedSharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      const unpinnedSharedSr = within(block).getByTestId(
        "sr-chip-row-unpinned-shared-announcement",
      );
      expect(personalSr).toHaveAttribute("aria-live", "polite");
      expect(pinnedSharedSr).toHaveAttribute("aria-live", "polite");
      expect(unpinnedSharedSr).toHaveAttribute("aria-live", "polite");
      expect(personalSr).toHaveTextContent("");
      expect(pinnedSharedSr).toHaveTextContent("");
      expect(unpinnedSharedSr).toHaveTextContent("");

      // ── Discoverable keyboard surface on the unpinned shared
      // chip. The focusable trio (`tabIndex` / `role` / SR copy)
      // must surface BEFORE any user interaction so a keyboard
      // user can simply Tab onto the chip and hear the affordance.
      const unpinnedChip = within(block).getByTestId(
        "chip-saved-view-OrgUnpinned",
      ) as HTMLElement;
      expect(unpinnedChip).toHaveAttribute("data-scope", "org");
      expect(unpinnedChip).toHaveAttribute("data-pinned", "0");
      expect(unpinnedChip).toHaveAttribute("tabindex", "0");
      expect(unpinnedChip).toHaveAttribute("role", "button");
      // Narrower shortcut list — no Arrow/Escape since there's
      // nothing to move locally before the chip flips to pinned.
      expect(unpinnedChip).toHaveAttribute(
        "aria-keyshortcuts",
        "Space Enter M",
      );
      expect(unpinnedChip).toHaveAttribute(
        "aria-roledescription",
        "shared saved view, press Space to pin",
      );
      expect(unpinnedChip).toHaveAttribute(
        "aria-label",
        expect.stringMatching(
          /^Shared saved view OrgUnpinned\. Press Space to pin to the front of your row and start reordering, or press M to open Manage views\.$/,
        ),
      );

      // ── Pressing Space fires the per-chip PUT with the right
      // body and narrates ONLY into the unpinned-shared SR region.
      unpinnedChip.focus();
      expect(document.activeElement).toBe(unpinnedChip);
      await user.keyboard(" ");

      await vi.waitFor(() => {
        expect(pinPuts.length).toBe(1);
      });
      expect(pinPuts[0]).toEqual({
        name: "OrgUnpinned",
        pinned: true,
        hidden: undefined,
      });
      expect(unpinnedSharedSr).toHaveTextContent(
        /Pinned shared view OrgUnpinned to the front of your chip row\. Press Space again to pick up and reorder, or press M to open Manage views\./,
      );
      // Bucket-scoped routing: the other two SR regions stay
      // empty even though the row mixes all three chip kinds.
      expect(personalSr).toHaveTextContent("");
      expect(pinnedSharedSr).toHaveTextContent("");

      // ── "M" opens the Manage views dialog AND narrates into
      // the unpinned-shared SR region (only). Refocus first so
      // the keypress lands on the chip — focus is naturally lost
      // when the optimistic re-render flips this chip into the
      // pinned-shared bucket, but the chip's `data-testid` /
      // `name` are stable, so we re-query the (now-pinned)
      // OrgUnpinned chip and use OrgPinned (which is still
      // unpinned-shared-equivalent for the keyboard branch?
      // no — OrgPinned was pinned from the start so the
      // unpinned-shared keydown branch wouldn't fire). We
      // exercise the M shortcut on a fresh render below so the
      // chip is unambiguously in the unpinned-shared bucket
      // when the keydown handler runs.
    } finally {
      mockedRoles.length = 0;
      sharedPrefHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #391: pressing M on a focused unpinned shared chip opens the Manage views dialog and narrates into the unpinned-shared SR region only (no per-chip PUT)", async () => {
    // Companion to the Task #391 Space happy-path test above —
    // the M key is the dedicated "send to dialog" affordance, so
    // pressing it must:
    //   1. Open the same Manage views dialog the toolbar's
    //      Manage button opens (`dialog-manage-saved-views`).
    //   2. Land narration in `sr-chip-row-unpinned-shared-announcement`
    //      only — personal and pinned-shared SR regions stay empty.
    //   3. NOT fire the per-chip pinned-pref PUT — M is a
    //      navigation affordance, not a pin action.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded: Array<Record<string, unknown>> = [
      { name: "OrgUnpinnedForDialog", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: false, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );
    mockedRoles.push("org_admin");

    // Capture pin PUTs so we can assert NONE fired along the M
    // branch — the dialog hop is a pure navigation, not a pin.
    const pinPuts: Array<{ name: string }> = [];
    sharedPrefHandler = async ({ name }) => {
      pinPuts.push({ name });
      return new Response(JSON.stringify({ rows: seeded }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();
      await screen.findByTestId("text-retention-last-purge-relative");
      const block = await screen.findByTestId("block-saved-views");

      // Manage views dialog is closed at the start.
      expect(
        screen.queryByTestId("dialog-manage-saved-views"),
      ).not.toBeInTheDocument();

      const unpinnedChip = within(block).getByTestId(
        "chip-saved-view-OrgUnpinnedForDialog",
      ) as HTMLElement;
      unpinnedChip.focus();
      expect(document.activeElement).toBe(unpinnedChip);

      await user.keyboard("m");

      // Dialog opens.
      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      expect(dialog).toBeInTheDocument();

      // Narration scoped to the unpinned-shared SR region only.
      // Re-resolve from `screen` (the dialog now lives in a
      // portal on the document body, so a `within(block)` query
      // would still work for the chip-row regions — but using
      // `screen` is symmetric and clearer).
      expect(
        screen.getByTestId("sr-chip-row-unpinned-shared-announcement"),
      ).toHaveTextContent(
        /Opened Manage views to reorder shared view OrgUnpinnedForDialog\./,
      );
      expect(
        screen.getByTestId("sr-chip-row-personal-announcement"),
      ).toHaveTextContent("");
      expect(
        screen.getByTestId("sr-chip-row-pinned-shared-announcement"),
      ).toHaveTextContent("");

      // No per-chip pin PUT fired — M is navigation only.
      expect(pinPuts).toEqual([]);
    } finally {
      mockedRoles.length = 0;
      sharedPrefHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #544: Escape during a pinned-shared chip-row keyboard drag restores the original index, fires no PUT, and narrates the cancel into the shared-bucket SR region only", async () => {
    // Mirror of the Task #491 happy-path test but exercises the
    // CANCEL branch (Escape mid-grab):
    //   1. After ArrowRight the chip is locally reshuffled, but
    //      Escape must restore it to the pickup index from the
    //      snapshot the pickup stored.
    //   2. The pinned-reorder PUT (`/saved-views/shared-prefs-order`)
    //      MUST NOT fire — every move during the grab was local-only,
    //      so cancel just rewinds the local state without touching
    //      the server.
    //   3. The cancel narration ("Cancelled. <name> returned to
    //      position N of M.") lands in the SHARED bucket's polite
    //      live region (`sr-chip-row-pinned-shared-announcement`)
    //      ONLY — the personal bucket's region must stay silent so
    //      the two buckets never compete for the same SR buffer
    //      (regression guard for the bucket-scoped routing the
    //      keydown handler does in WebhookSubscriptions.tsx
    //      Escape branch ~line 9799).
    //   4. The keyboard-grabbed flag clears and the insertion-line
    //      cue (`chip-drop-line-<neighbour>`) is gone — same
    //      cleanup the drop branch performs.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Same seed as the Task #491 happy-path test: three pinned-shared
    // chips so we have room to reshuffle, plus a personal chip so the
    // chip row genuinely mixes both buckets — the personal-region
    // silence assertion is only meaningful when a personal chip is
    // actually rendered.
    const seeded: Array<Record<string, unknown>> = [
      { name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgBravo", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgCharlie", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    // Pinned-shared keyboard drag is gated on `isOrgAdmin`, which the
    // suite-wide auth mock leaves false by default. Opt this single
    // test in via the hoisted `mockedRoles` slot (Task #484), then
    // clear it in finally so the next test starts from the
    // branch-admin shape again.
    mockedRoles.push("org_admin");

    // Capture the PUT body so we can assert that NO commit fires
    // along the cancel path. If the handler is ever called we want
    // a loud failure rather than a silent fall-through to the
    // catch-all `{}` reply.
    const reorderCalls: string[][] = [];
    pinnedReorderHandler = async (names) => {
      reorderCalls.push(names);
      return new Response(
        JSON.stringify({
          rows: seeded.map((r) => {
            if ((r.scope as string | undefined) !== "org") return r;
            const idx = names.indexOf(r.name as string);
            return { ...r, pinned: idx >= 0 };
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const sharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      expect(personalSr).toHaveTextContent("");
      expect(sharedSr).toHaveTextContent("");

      // Confirm the initial pinned-shared order in the chip row.
      const readSharedOrder = () =>
        within(block)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "org")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      expect(readSharedOrder()).toEqual([
        "OrgAlpha",
        "OrgBravo",
        "OrgCharlie",
      ]);

      // Focus OrgAlpha and pick it up with Space.
      const orgAlphaChip = within(block).getByTestId(
        "chip-saved-view-OrgAlpha",
      ) as HTMLElement;
      orgAlphaChip.focus();
      expect(document.activeElement).toBe(orgAlphaChip);

      await user.keyboard(" ");
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "1");
      expect(sharedSr).toHaveTextContent(
        /Picked up pinned shared view OrgAlpha\. Position 1 of 3\./,
      );
      expect(personalSr).toHaveTextContent("");

      // ArrowRight: OrgAlpha moves from idx 0 to idx 1 — same shape
      // as the Task #491 happy-path, just so the eventual cancel has
      // something non-trivial to undo. The PUT still must NOT fire
      // (local-only swap until drop or cancel).
      await user.keyboard("{ArrowRight}");
      expect(readSharedOrder()).toEqual([
        "OrgBravo",
        "OrgAlpha",
        "OrgCharlie",
      ]);
      expect(within(block).getByTestId("chip-drop-line-OrgBravo")).toHaveAttribute(
        "data-side",
        "right",
      );
      expect(sharedSr).toHaveTextContent(/OrgAlpha, position 2 of 3\./);
      expect(personalSr).toHaveTextContent("");
      expect(reorderCalls).toEqual([]);

      // Escape: pure local restore from the snapshot the pickup took.
      // No server PUT, grabbed flag clears, insertion-line cue clears,
      // narration lands in the SHARED region only.
      await user.keyboard("{Escape}");

      expect(readSharedOrder()).toEqual([
        "OrgAlpha",
        "OrgBravo",
        "OrgCharlie",
      ]);
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "0");
      expect(
        within(block).queryByTestId("chip-drop-line-OrgBravo"),
      ).not.toBeInTheDocument();
      expect(sharedSr).toHaveTextContent(
        /Cancelled\. OrgAlpha returned to position 1 of 3\./,
      );
      expect(personalSr).toHaveTextContent("");

      // Give any in-flight microtask a chance to land before we
      // assert "no PUT fired" — if the cancel branch ever started
      // committing through the pinned-reorder PUT this would be
      // where the regression surfaced.
      await Promise.resolve();
      await Promise.resolve();
      expect(reorderCalls).toEqual([]);
    } finally {
      mockedRoles.length = 0;
      pinnedReorderHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #544: blur-cancel during a pinned-shared chip-row keyboard drag restores the original index, fires no PUT, and narrates the cancel into the shared-bucket SR region only", async () => {
    // Companion to the Escape-cancel test above — covers the
    // `onBlur` branch on the chip span (focus moves OUTSIDE the
    // chip mid-grab → the handler restores the snapshot, clears
    // the insertion-line cue, and emits the cancel narration into
    // the shared-bucket polite live region). The branch lives in
    // WebhookSubscriptions.tsx near the chip's onBlur handler
    // (~line 9833) and the Task #491 routing change made the SR
    // narration bucket-scoped, so a regression in either the
    // snapshot/restore plumbing or the live-region routing would
    // slip through the existing happy-path test alone.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded: Array<Record<string, unknown>> = [
      { name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgBravo", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgCharlie", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    mockedRoles.push("org_admin");

    const reorderCalls: string[][] = [];
    pinnedReorderHandler = async (names) => {
      reorderCalls.push(names);
      return new Response(
        JSON.stringify({
          rows: seeded.map((r) => {
            if ((r.scope as string | undefined) !== "org") return r;
            const idx = names.indexOf(r.name as string);
            return { ...r, pinned: idx >= 0 };
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const sharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      expect(personalSr).toHaveTextContent("");
      expect(sharedSr).toHaveTextContent("");

      const readSharedOrder = () =>
        within(block)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "org")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      expect(readSharedOrder()).toEqual([
        "OrgAlpha",
        "OrgBravo",
        "OrgCharlie",
      ]);

      const orgAlphaChip = within(block).getByTestId(
        "chip-saved-view-OrgAlpha",
      ) as HTMLElement;
      orgAlphaChip.focus();
      expect(document.activeElement).toBe(orgAlphaChip);

      await user.keyboard(" ");
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "1");
      expect(sharedSr).toHaveTextContent(
        /Picked up pinned shared view OrgAlpha\. Position 1 of 3\./,
      );

      await user.keyboard("{ArrowRight}");
      expect(readSharedOrder()).toEqual([
        "OrgBravo",
        "OrgAlpha",
        "OrgCharlie",
      ]);
      expect(within(block).getByTestId("chip-drop-line-OrgBravo")).toHaveAttribute(
        "data-side",
        "right",
      );
      expect(reorderCalls).toEqual([]);

      // Move focus OUTSIDE the chip. The onBlur handler bails when
      // `e.currentTarget.contains(e.relatedTarget)` is true (so
      // intra-chip focus moves to the inner Apply/Pin/Hide/Delete
      // buttons stay grabbed for SR exploration), but ANY relatedTarget
      // that isn't a descendant of the chip cancels. We pick a sibling
      // chip (`Mine`) as a deterministic "outside the OrgAlpha chip"
      // target — it's focusable (also `tabIndex=0` because it's a
      // keyboard-draggable personal chip) and lives elsewhere in the
      // chip row, so the handler sees a non-null relatedTarget that
      // isn't contained by OrgAlpha.
      const mineChip = within(block).getByTestId(
        "chip-saved-view-Mine",
      ) as HTMLElement;
      fireEvent.blur(orgAlphaChip, { relatedTarget: mineChip });

      // Order restored.
      expect(readSharedOrder()).toEqual([
        "OrgAlpha",
        "OrgBravo",
        "OrgCharlie",
      ]);
      // Grabbed flag + insertion-line cue cleared (same shape as
      // Escape's cleanup so the next pickup starts from a clean
      // slate).
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "0");
      expect(
        within(block).queryByTestId("chip-drop-line-OrgBravo"),
      ).not.toBeInTheDocument();
      // Cancel narration lands in the SHARED region only — note the
      // blur-cancel branch uses the shorter "returned to its original
      // position." copy (it doesn't recompute N of M because the
      // grabbed name's index in the bucket is no longer meaningful
      // after the snapshot restore).
      expect(sharedSr).toHaveTextContent(
        /Cancelled\. OrgAlpha returned to its original position\./,
      );
      expect(personalSr).toHaveTextContent("");

      await Promise.resolve();
      await Promise.resolve();
      expect(reorderCalls).toEqual([]);
    } finally {
      mockedRoles.length = 0;
      pinnedReorderHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #602: Escape during a personal chip-row keyboard drag restores the original index, fires no saved-views write, and narrates the cancel into the personal-bucket SR region only", async () => {
    // Personal-bucket mirror of the Task #544 pinned-shared Escape
    // test — exercises the personal fork of the chip's keydown
    // Escape handler, which restores from
    // `chipRowKeyboardDragPersonalSnapshot` and routes narration to
    // `sr-chip-row-personal-announcement`. Personal-chip drag is
    // not gated on `isOrgAdmin`, so the branch-admin baseline is
    // fine; the OrgAlpha pinned-shared chip is seeded only so the
    // shared-region silence assertion is meaningful.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded: Array<Record<string, unknown>> = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const sharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      expect(personalSr).toHaveTextContent("");
      expect(sharedSr).toHaveTextContent("");

      const readPersonalOrder = () =>
        within(block)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "user")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      expect(readPersonalOrder()).toEqual(["Alpha", "Bravo", "Charlie"]);

      const countSavedViewsWrites = () => countSavedViewsWriteCalls(authFetchMock);
      const writesBefore = countSavedViewsWrites();

      const alphaChip = within(block).getByTestId(
        "chip-saved-view-Alpha",
      ) as HTMLElement;
      alphaChip.focus();
      expect(document.activeElement).toBe(alphaChip);

      await user.keyboard(" ");
      expect(alphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "1");
      expect(personalSr).toHaveTextContent(
        /Picked up personal view Alpha\. Position 1 of 3\./,
      );
      expect(sharedSr).toHaveTextContent("");

      await user.keyboard("{ArrowRight}");
      expect(readPersonalOrder()).toEqual(["Bravo", "Alpha", "Charlie"]);
      expect(within(block).getByTestId("chip-drop-line-Bravo")).toHaveAttribute(
        "data-side",
        "right",
      );
      expect(personalSr).toHaveTextContent(/Alpha, position 2 of 3\./);
      expect(sharedSr).toHaveTextContent("");
      // Local-only swap until drop or cancel.
      expect(countSavedViewsWrites()).toBe(writesBefore);

      await user.keyboard("{Escape}");

      expect(readPersonalOrder()).toEqual(["Alpha", "Bravo", "Charlie"]);
      expect(alphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "0");
      expect(
        within(block).queryByTestId("chip-drop-line-Bravo"),
      ).not.toBeInTheDocument();
      expect(personalSr).toHaveTextContent(
        /Cancelled\. Alpha returned to position 1 of 3\./,
      );
      expect(sharedSr).toHaveTextContent("");

      // Drain microtasks so any accidental commit would surface.
      await Promise.resolve();
      await Promise.resolve();
      expect(countSavedViewsWrites()).toBe(writesBefore);
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #602: blur-cancel during a personal chip-row keyboard drag restores the original index, fires no saved-views write, and narrates the cancel into the personal-bucket SR region only", async () => {
    // Companion to the Escape-cancel test above — covers the
    // personal fork of the chip's `onBlur` branch (focus moves
    // outside the chip mid-grab). Same SR-region split assertion;
    // the blur branch uses the shorter "returned to its original
    // position." copy.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded: Array<Record<string, unknown>> = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const sharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      expect(personalSr).toHaveTextContent("");
      expect(sharedSr).toHaveTextContent("");

      const readPersonalOrder = () =>
        within(block)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "user")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      expect(readPersonalOrder()).toEqual(["Alpha", "Bravo", "Charlie"]);

      const countSavedViewsWrites = () => countSavedViewsWriteCalls(authFetchMock);
      const writesBefore = countSavedViewsWrites();

      const alphaChip = within(block).getByTestId(
        "chip-saved-view-Alpha",
      ) as HTMLElement;
      alphaChip.focus();
      expect(document.activeElement).toBe(alphaChip);

      await user.keyboard(" ");
      expect(alphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "1");
      expect(personalSr).toHaveTextContent(
        /Picked up personal view Alpha\. Position 1 of 3\./,
      );
      expect(sharedSr).toHaveTextContent("");

      await user.keyboard("{ArrowRight}");
      expect(readPersonalOrder()).toEqual(["Bravo", "Alpha", "Charlie"]);
      expect(within(block).getByTestId("chip-drop-line-Bravo")).toHaveAttribute(
        "data-side",
        "right",
      );
      expect(countSavedViewsWrites()).toBe(writesBefore);

      // The sibling shared chip is a deterministic "outside the
      // Alpha chip" focus target — it's focusable and not contained
      // by Alpha, so the onBlur handler treats it as a cancel.
      const orgAlphaChip = within(block).getByTestId(
        "chip-saved-view-OrgAlpha",
      ) as HTMLElement;
      fireEvent.blur(alphaChip, { relatedTarget: orgAlphaChip });

      expect(readPersonalOrder()).toEqual(["Alpha", "Bravo", "Charlie"]);
      expect(alphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "0");
      expect(
        within(block).queryByTestId("chip-drop-line-Bravo"),
      ).not.toBeInTheDocument();
      expect(personalSr).toHaveTextContent(
        /Cancelled\. Alpha returned to its original position\./,
      );
      expect(sharedSr).toHaveTextContent("");

      await Promise.resolve();
      await Promise.resolve();
      expect(countSavedViewsWrites()).toBe(writesBefore);
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #545: ArrowLeft during a pinned-shared chip-row keyboard drag shifts the order leftward, lights the insertion-line cue on the just-passed neighbour with data-side='left', and narrates the position change into the shared-bucket SR region only", async () => {
    // Companion to the Task #491 happy-path test (which only exercises
    // ArrowRight on the LEFTmost pinned-shared chip) and a pinned-shared
    // mirror of the Task #436 personal-chip ArrowLeft assertion. The
    // ArrowLeft branch in the chip's keydown handler in
    // WebhookSubscriptions.tsx (~line 9754) computes the just-passed
    // neighbour as `currentOrder[currentIdx - 1]` and lights the
    // `chip-drop-line-<name>` indicator on that neighbour with
    // `data-side="left"` — same rule the mouse-drag uses when
    // `draggedChipIdx > idx → dropLeft`. Without this test the
    // pinned-shared bucket only has direct keyboard coverage for the
    // ArrowRight branch, so a regression that broke the ArrowLeft
    // side / position math (or accidentally narrated into the personal
    // bucket's polite live region) would slip through.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Same seed shape as the Task #491 / Task #544 pinned-shared
    // chip-row tests: three pinned-shared chips so we have room to
    // move leftward, plus a personal chip so the chip row genuinely
    // mixes both buckets — the personal-region silence assertion is
    // only meaningful when a personal chip is actually rendered.
    const seeded: Array<Record<string, unknown>> = [
      { name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgBravo", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgCharlie", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    // Pinned-shared keyboard drag is gated on `isOrgAdmin`, which the
    // suite-wide auth mock leaves false by default. Opt this single
    // test in via the hoisted `mockedRoles` slot (Task #484), then
    // clear it in finally so the next test starts from the
    // branch-admin shape again.
    mockedRoles.push("org_admin");

    // Capture the PUT body so we can assert that NO commit fires
    // along the ArrowLeft local-swap path. If the handler is ever
    // called we want a loud failure rather than a silent fall-through
    // to the catch-all `{}` reply — local-only swaps until drop is the
    // headline contract the Task #491 happy-path test also locks in.
    const reorderCalls: string[][] = [];
    pinnedReorderHandler = async (names) => {
      reorderCalls.push(names);
      return new Response(
        JSON.stringify({
          rows: seeded.map((r) => {
            if ((r.scope as string | undefined) !== "org") return r;
            const idx = names.indexOf(r.name as string);
            return { ...r, pinned: idx >= 0 };
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const sharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      expect(personalSr).toHaveTextContent("");
      expect(sharedSr).toHaveTextContent("");

      // Confirm the initial pinned-shared order in the chip row.
      const readSharedOrder = () =>
        within(block)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "org")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      expect(readSharedOrder()).toEqual([
        "OrgAlpha",
        "OrgBravo",
        "OrgCharlie",
      ]);

      // Focus the RIGHTMOST pinned-shared chip (OrgCharlie at idx 2)
      // and pick it up with Space — the inverse of the Task #491
      // happy-path test which picks up the leftmost. Picking up the
      // rightmost is what gives ArrowLeft genuine room to move.
      const orgCharlieChip = within(block).getByTestId(
        "chip-saved-view-OrgCharlie",
      ) as HTMLElement;
      orgCharlieChip.focus();
      expect(document.activeElement).toBe(orgCharlieChip);

      await user.keyboard(" ");
      expect(orgCharlieChip).toHaveAttribute(
        "data-chip-keyboard-grabbed",
        "1",
      );
      // Pickup narration lands in the SHARED region only — the
      // personal region must stay silent even though the chip row
      // also contains a personal chip.
      expect(sharedSr).toHaveTextContent(
        /Picked up pinned shared view OrgCharlie\. Position 3 of 3\./,
      );
      expect(personalSr).toHaveTextContent("");

      // ── ArrowLeft: OrgCharlie moves from idx 2 to idx 1. The chip
      // that was at idx 1 (OrgBravo) is now at idx 2, so OrgBravo
      // sits to the RIGHT of grabbed OrgCharlie — the gap (where
      // grabbed would land on Space) is on OrgBravo's LEFT edge.
      // Same rule the mouse-drag uses when `draggedChipIdx > idx →
      // dropLeft`, and the same shape the Task #436 personal-chip
      // ArrowLeft assertion locks in for the personal bucket.
      // The pinned-reorder PUT must NOT have fired yet — local-only
      // swaps until drop.
      await user.keyboard("{ArrowLeft}");

      expect(readSharedOrder()).toEqual([
        "OrgAlpha",
        "OrgCharlie",
        "OrgBravo",
      ]);
      const orgBravoChip = within(block).getByTestId(
        "chip-saved-view-OrgBravo",
      ) as HTMLElement;
      const lineBravo = within(block).getByTestId("chip-drop-line-OrgBravo");
      expect(lineBravo).toHaveAttribute("data-side", "left");
      expect(orgBravoChip).toHaveAttribute(
        "data-chip-keyboard-drop-side",
        "left",
      );
      // The grabbed chip itself never carries the cue — only the
      // neighbour it slid past does. Asserting the negative catches
      // a regression where the cue accidentally fires on the source
      // chip. OrgAlpha wasn't passed, so it stays line-free too.
      expect(
        within(block).queryByTestId("chip-drop-line-OrgCharlie"),
      ).not.toBeInTheDocument();
      expect(orgCharlieChip).toHaveAttribute(
        "data-chip-keyboard-drop-side",
        "",
      );
      expect(
        within(block).queryByTestId("chip-drop-line-OrgAlpha"),
      ).not.toBeInTheDocument();

      // Position-change narration lands in the SHARED region only;
      // the personal region must stay silent so the two buckets
      // never compete for the same SR buffer (mirrors the Task #491
      // bucket-scoped routing).
      expect(sharedSr).toHaveTextContent(/OrgCharlie, position 2 of 3\./);
      expect(personalSr).toHaveTextContent("");

      // Local-only swap until drop — the pinned-reorder PUT must NOT
      // have fired on the ArrowLeft press. If it ever starts to,
      // rapid arrow presses could stack out-of-order in-flight
      // reorders on the server.
      await Promise.resolve();
      await Promise.resolve();
      expect(reorderCalls).toEqual([]);
    } finally {
      mockedRoles.length = 0;
      pinnedReorderHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #610: a chain of ArrowRight, ArrowRight, ArrowLeft on a grabbed pinned-shared chip flips the insertion-line cue between neighbours and sides on the SAME neighbour, clears the previous neighbour's data-chip-keyboard-drop-side after each press, narrates every position change into the shared SR region only, and never fires the pinned-reorder PUT before drop", async () => {
    // Pinned-shared mirror of the Task #436 personal-chip
    // multi-press test. The pinned-shared bucket only has
    // single-press keyboard coverage today (Task #491 does
    // ArrowRight once on the leftmost; Task #545 does ArrowLeft
    // once on the rightmost). Chained presses are where the
    // subtle regressions hide:
    //   - the side flips correctly on the first press but the
    //     PREVIOUS neighbour's `data-chip-keyboard-drop-side`
    //     fails to clear, so two chips end up looking like
    //     valid landing targets at the same time, or
    //   - the cue fails to flip sides on the SAME neighbour
    //     when an Arrow press reverses direction (e.g. after
    //     ArrowRight twice, an ArrowLeft must flip the cue on
    //     the just-passed neighbour from `right` to `left`,
    //     not light up a different chip).
    // We assert (a) the bucket order, (b) which neighbour holds
    // `chip-drop-line-<name>` with which `data-side`, (c) that
    // every other pinned-shared chip's `data-chip-keyboard-drop-side`
    // attribute is empty (`""`), and (d) that the pinned-reorder
    // PUT (`/saved-views/shared-prefs-order`) NEVER fires while
    // the grab is in flight — local-only swaps until drop is
    // the headline contract the Task #491 / Task #545 tests
    // also lock in. Throughout, the shared SR region narrates
    // each position change and the personal SR region stays
    // empty (bucket-scoped routing established by Task #491).
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Same seed shape as the Task #491 / Task #544 / Task #545
    // pinned-shared chip-row tests: three pinned-shared chips so
    // a chain of two ArrowRight presses can actually traverse the
    // bucket end-to-end, plus a personal chip so the chip row
    // genuinely mixes both buckets — the personal-region silence
    // assertion is only meaningful when a personal chip is
    // actually rendered.
    const seeded: Array<Record<string, unknown>> = [
      { name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgBravo", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
      { name: "OrgCharlie", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: true, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    // Pinned-shared keyboard drag is gated on `isOrgAdmin`, which
    // the suite-wide auth mock leaves false by default. Opt this
    // single test in via the hoisted `mockedRoles` slot
    // (Task #484), then clear it in finally so the next test
    // starts from the branch-admin shape again.
    mockedRoles.push("org_admin");

    // Capture the PUT body so we can assert NO commit fires across
    // the whole chained-press sequence. If the handler is ever
    // called we want a loud failure rather than a silent
    // fall-through to the catch-all `{}` reply — the regression
    // this guards is rapid Arrow presses stacking out-of-order
    // in-flight reorders on the server.
    const reorderCalls: string[][] = [];
    pinnedReorderHandler = async (names) => {
      reorderCalls.push(names);
      return new Response(
        JSON.stringify({
          rows: seeded.map((r) => {
            if ((r.scope as string | undefined) !== "org") return r;
            const idx = names.indexOf(r.name as string);
            return { ...r, pinned: idx >= 0 };
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      const personalSr = within(block).getByTestId(
        "sr-chip-row-personal-announcement",
      );
      const sharedSr = within(block).getByTestId(
        "sr-chip-row-pinned-shared-announcement",
      );
      expect(personalSr).toHaveTextContent("");
      expect(sharedSr).toHaveTextContent("");

      const readSharedOrder = () =>
        within(block)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "org")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      expect(readSharedOrder()).toEqual([
        "OrgAlpha",
        "OrgBravo",
        "OrgCharlie",
      ]);

      // Focus the LEFTMOST pinned-shared chip (OrgAlpha at idx 0)
      // and pick it up with Space — same start state as the
      // Task #491 happy-path test, but here we'll walk it all
      // the way to the rightmost slot and back so the cue has
      // to flip both between neighbours AND sides on the same
      // neighbour.
      const orgAlphaChip = within(block).getByTestId(
        "chip-saved-view-OrgAlpha",
      ) as HTMLElement;
      orgAlphaChip.focus();
      expect(document.activeElement).toBe(orgAlphaChip);

      await user.keyboard(" ");
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-grabbed", "1");
      // Pickup itself doesn't move the chip — no neighbour cue
      // yet, mirrors the mouse-drag behaviour of holding
      // mousedown but not yet hovering a sibling.
      expect(sharedSr).toHaveTextContent(
        /Picked up pinned shared view OrgAlpha\. Position 1 of 3\./,
      );
      expect(personalSr).toHaveTextContent("");
      expect(
        within(block).queryByTestId("chip-drop-line-OrgAlpha"),
      ).not.toBeInTheDocument();
      expect(
        within(block).queryByTestId("chip-drop-line-OrgBravo"),
      ).not.toBeInTheDocument();
      expect(
        within(block).queryByTestId("chip-drop-line-OrgCharlie"),
      ).not.toBeInTheDocument();
      expect(
        within(block).getByTestId("chip-saved-view-OrgBravo"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(
        within(block).getByTestId("chip-saved-view-OrgCharlie"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(reorderCalls).toEqual([]);

      // ── ArrowRight #1: OrgAlpha moves from idx 0 to idx 1.
      // The chip that was at idx 1 (OrgBravo) is now at idx 0,
      // so OrgBravo sits to the LEFT of grabbed OrgAlpha — the
      // gap (where grabbed would land on Space) is on
      // OrgBravo's RIGHT edge. Same rule the mouse-drag uses
      // when `draggedChipIdx < idx → dropRight`, and the same
      // shape the Task #491 single-press happy-path locks in.
      await user.keyboard("{ArrowRight}");
      expect(readSharedOrder()).toEqual([
        "OrgBravo",
        "OrgAlpha",
        "OrgCharlie",
      ]);
      const lineBravoR = within(block).getByTestId("chip-drop-line-OrgBravo");
      expect(lineBravoR).toHaveAttribute("data-side", "right");
      expect(
        within(block).getByTestId("chip-saved-view-OrgBravo"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "right");
      // The grabbed chip itself never carries the cue; OrgCharlie
      // wasn't passed yet so it stays line-free. Asserting both
      // negatives catches a regression where the cue accidentally
      // fires on the source chip OR on a chip the grab hasn't
      // crossed.
      expect(
        within(block).queryByTestId("chip-drop-line-OrgAlpha"),
      ).not.toBeInTheDocument();
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(
        within(block).queryByTestId("chip-drop-line-OrgCharlie"),
      ).not.toBeInTheDocument();
      expect(
        within(block).getByTestId("chip-saved-view-OrgCharlie"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(sharedSr).toHaveTextContent(/OrgAlpha, position 2 of 3\./);
      expect(personalSr).toHaveTextContent("");
      expect(reorderCalls).toEqual([]);

      // ── ArrowRight #2: OrgAlpha moves from idx 1 to idx 2.
      // Now OrgCharlie is the just-passed neighbour and the cue
      // flips to its RIGHT edge. The KEY assertion here is that
      // OrgBravo's cue from the previous press CLEARS — only
      // ONE neighbour can be the active "would-land" hint at a
      // time, matching how the mouse-drag indicator never
      // lights up two chips simultaneously. A regression where
      // OrgBravo's `data-chip-keyboard-drop-side` keeps its
      // stale "right" value would slip past the single-press
      // tests but would surface as two simultaneous cues here.
      await user.keyboard("{ArrowRight}");
      expect(readSharedOrder()).toEqual([
        "OrgBravo",
        "OrgCharlie",
        "OrgAlpha",
      ]);
      const orgCharlieChipR = within(block).getByTestId(
        "chip-saved-view-OrgCharlie",
      ) as HTMLElement;
      const lineCharlieR = within(block).getByTestId(
        "chip-drop-line-OrgCharlie",
      );
      expect(lineCharlieR).toHaveAttribute("data-side", "right");
      expect(orgCharlieChipR).toHaveAttribute(
        "data-chip-keyboard-drop-side",
        "right",
      );
      expect(
        within(block).queryByTestId("chip-drop-line-OrgBravo"),
      ).not.toBeInTheDocument();
      expect(
        within(block).getByTestId("chip-saved-view-OrgBravo"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(
        within(block).queryByTestId("chip-drop-line-OrgAlpha"),
      ).not.toBeInTheDocument();
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(sharedSr).toHaveTextContent(/OrgAlpha, position 3 of 3\./);
      expect(personalSr).toHaveTextContent("");
      expect(reorderCalls).toEqual([]);

      // ── ArrowLeft: OrgAlpha moves back from idx 2 to idx 1.
      // The chip previously at idx 1 (OrgCharlie) is now at
      // idx 2, so OrgCharlie sits to the RIGHT of grabbed
      // OrgAlpha and the gap is on OrgCharlie's LEFT edge.
      // Side flips from "right" to "left" on the SAME
      // neighbour — the second key assertion this test exists
      // to guard. A regression where the side fails to flip
      // (or where the cue moves to a different chip instead of
      // flipping sides on OrgCharlie) would slip past every
      // existing single-press test.
      await user.keyboard("{ArrowLeft}");
      expect(readSharedOrder()).toEqual([
        "OrgBravo",
        "OrgAlpha",
        "OrgCharlie",
      ]);
      const orgCharlieChipL = within(block).getByTestId(
        "chip-saved-view-OrgCharlie",
      ) as HTMLElement;
      const lineCharlieL = within(block).getByTestId(
        "chip-drop-line-OrgCharlie",
      );
      expect(lineCharlieL).toHaveAttribute("data-side", "left");
      expect(orgCharlieChipL).toHaveAttribute(
        "data-chip-keyboard-drop-side",
        "left",
      );
      // OrgBravo wasn't re-passed and the grabbed chip never
      // carries the cue, so both stay clear.
      expect(
        within(block).queryByTestId("chip-drop-line-OrgBravo"),
      ).not.toBeInTheDocument();
      expect(
        within(block).getByTestId("chip-saved-view-OrgBravo"),
      ).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(
        within(block).queryByTestId("chip-drop-line-OrgAlpha"),
      ).not.toBeInTheDocument();
      expect(orgAlphaChip).toHaveAttribute("data-chip-keyboard-drop-side", "");
      expect(sharedSr).toHaveTextContent(/OrgAlpha, position 2 of 3\./);
      expect(personalSr).toHaveTextContent("");

      // Final guard: across all three Arrow presses the
      // pinned-reorder PUT must never have fired. Local-only
      // swaps until drop is the headline contract — a
      // regression here would let rapid arrow presses stack
      // out-of-order in-flight reorders on the server.
      await Promise.resolve();
      await Promise.resolve();
      expect(reorderCalls).toEqual([]);
    } finally {
      mockedRoles.length = 0;
      pinnedReorderHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #368: keyboard-grabbed row shows an insertion line in place of the perimeter ring, flipping above/below as the row moves past its pickup index", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");

      const bravoHandle = within(dialog).getByTestId(
        "drag-handle-view-Bravo",
      ) as HTMLButtonElement;
      bravoHandle.focus();
      await user.keyboard(" ");

      let bravoRow = within(dialog).getByTestId("row-manage-view-Bravo");
      expect(bravoRow).toHaveAttribute("data-keyboard-grabbed", "1");
      expect(bravoRow).toHaveAttribute("data-keyboard-drop-side", "above");
      expect(bravoRow.className).toContain("border-t-2");
      expect(bravoRow.className).not.toContain("border-b-2");
      expect(bravoRow.className).not.toContain("ring-2");
      expect(bravoRow.className).not.toContain("ring-primary");

      await user.keyboard("{ArrowDown}");
      bravoRow = within(dialog).getByTestId("row-manage-view-Bravo");
      expect(bravoRow).toHaveAttribute("data-keyboard-drop-side", "below");
      expect(bravoRow.className).toContain("border-b-2");
      expect(bravoRow.className).not.toContain("border-t-2");

      await user.keyboard("{ArrowUp}");
      bravoRow = within(dialog).getByTestId("row-manage-view-Bravo");
      expect(bravoRow).toHaveAttribute("data-keyboard-drop-side", "above");
      expect(bravoRow.className).toContain("border-t-2");
      expect(bravoRow.className).not.toContain("border-b-2");

      await user.keyboard("{ArrowUp}");
      bravoRow = within(dialog).getByTestId("row-manage-view-Bravo");
      expect(bravoRow).toHaveAttribute("data-keyboard-drop-side", "above");
      expect(bravoRow.className).toContain("border-t-2");

      const alphaRow = within(dialog).getByTestId("row-manage-view-Alpha");
      const charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-side", "");
      expect(charlieRow).toHaveAttribute("data-keyboard-drop-side", "");
      expect(alphaRow.className).not.toContain("border-t-2");
      expect(alphaRow.className).not.toContain("border-b-2");

      const announcement = within(dialog).getByTestId(
        "sr-manage-views-announcement",
      );
      expect(announcement).toHaveTextContent(/Bravo, position 1 of 3/);

      await user.keyboard(" ");
      bravoRow = within(dialog).getByTestId("row-manage-view-Bravo");
      expect(bravoRow).toHaveAttribute("data-keyboard-grabbed", "0");
      expect(bravoRow).toHaveAttribute("data-keyboard-drop-side", "");
      expect(bravoRow.className).not.toContain("border-t-2");
      expect(bravoRow.className).not.toContain("border-b-2");
      expect(bravoRow.className).not.toContain("ring-2");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #448: keyboard reorder in the Manage views dialog renders an insertion line on the just-passed neighbour row so the landing spot is visible from outside the moved row, clearing on Space/Escape", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");

      // Pick up Bravo (the middle row).
      const bravoHandle = within(dialog).getByTestId(
        "drag-handle-view-Bravo",
      ) as HTMLButtonElement;
      bravoHandle.focus();
      await user.keyboard(" ");

      // Pickup itself does not move the row, so no neighbour cue
      // appears yet. Other rows' neighbour-side stays empty and
      // their drop-line element is not in the DOM.
      let alphaRow = within(dialog).getByTestId("row-manage-view-Alpha");
      let charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      expect(charlieRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      expect(
        within(dialog).queryByTestId("row-drop-line-Alpha"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByTestId("row-drop-line-Charlie"),
      ).not.toBeInTheDocument();

      // ArrowDown: Bravo slides past Charlie. Charlie now sits ABOVE
      // Bravo, so the gap (where Space would drop Bravo) is on
      // Charlie's BOTTOM edge. The line renders on Charlie with
      // side="below"; Alpha stays clear.
      await user.keyboard("{ArrowDown}");
      let order = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-manage-view-Alpha",
        "row-manage-view-Charlie",
        "row-manage-view-Bravo",
      ]);
      charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      alphaRow = within(dialog).getByTestId("row-manage-view-Alpha");
      expect(charlieRow).toHaveAttribute(
        "data-keyboard-drop-neighbor-side",
        "below",
      );
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      const charlieLine = within(dialog).getByTestId("row-drop-line-Charlie");
      expect(charlieLine).toHaveAttribute("data-side", "below");
      expect(charlieLine.className).toContain("-bottom-1");
      expect(charlieLine.className).toContain("bg-primary");
      expect(charlieLine.getAttribute("aria-hidden")).toBe("true");
      expect(
        within(dialog).queryByTestId("row-drop-line-Alpha"),
      ).not.toBeInTheDocument();
      // The grabbed row itself does NOT render its own drop-line —
      // the cue lives on the neighbour, in the gap, not on Bravo.
      expect(
        within(dialog).queryByTestId("row-drop-line-Bravo"),
      ).not.toBeInTheDocument();

      // ArrowUp twice: Bravo slides past Charlie back to its origin
      // (line moves to Charlie's TOP edge — "above" — since Charlie
      // is now BELOW Bravo), then past Alpha (line jumps to Alpha
      // with side="above").
      await user.keyboard("{ArrowUp}");
      charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      expect(charlieRow).toHaveAttribute(
        "data-keyboard-drop-neighbor-side",
        "above",
      );
      const charlieLineAbove = within(dialog).getByTestId(
        "row-drop-line-Charlie",
      );
      expect(charlieLineAbove).toHaveAttribute("data-side", "above");
      expect(charlieLineAbove.className).toContain("-top-1");

      await user.keyboard("{ArrowUp}");
      order = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Alpha",
        "row-manage-view-Charlie",
      ]);
      alphaRow = within(dialog).getByTestId("row-manage-view-Alpha");
      charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      expect(alphaRow).toHaveAttribute(
        "data-keyboard-drop-neighbor-side",
        "above",
      );
      // Previous neighbour (Charlie) clears its data-side when the
      // cue jumps to Alpha — only one neighbour can be lit at a time.
      expect(charlieRow).toHaveAttribute(
        "data-keyboard-drop-neighbor-side",
        "",
      );
      expect(
        within(dialog).queryByTestId("row-drop-line-Charlie"),
      ).not.toBeInTheDocument();
      const alphaLine = within(dialog).getByTestId("row-drop-line-Alpha");
      expect(alphaLine).toHaveAttribute("data-side", "above");

      // Space drops: neighbour cue clears across all rows.
      await user.keyboard(" ");
      alphaRow = within(dialog).getByTestId("row-manage-view-Alpha");
      charlieRow = within(dialog).getByTestId("row-manage-view-Charlie");
      const bravoRow = within(dialog).getByTestId("row-manage-view-Bravo");
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      expect(charlieRow).toHaveAttribute(
        "data-keyboard-drop-neighbor-side",
        "",
      );
      expect(bravoRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      expect(
        within(dialog).queryByTestId("row-drop-line-Alpha"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByTestId("row-drop-line-Charlie"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByTestId("row-drop-line-Bravo"),
      ).not.toBeInTheDocument();

      // Re-grab Bravo, move it once, then Escape — the cue must
      // clear on cancel too, mirroring the chip-row behaviour.
      const bravoHandleAgain = within(dialog).getByTestId(
        "drag-handle-view-Bravo",
      ) as HTMLButtonElement;
      bravoHandleAgain.focus();
      await user.keyboard(" ");
      await user.keyboard("{ArrowDown}");
      expect(within(dialog).getByTestId("row-drop-line-Alpha")).toHaveAttribute(
        "data-side",
        "below",
      );
      await user.keyboard("{Escape}");
      expect(
        within(dialog).queryByTestId("row-drop-line-Alpha"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByTestId("row-drop-line-Charlie"),
      ).not.toBeInTheDocument();
      // Dialog stayed open (Escape was swallowed by the drag-cancel
      // path), and the order was restored.
      expect(
        screen.queryByTestId("dialog-manage-saved-views"),
      ).toBeInTheDocument();
      const restored = within(dialog)
        .getAllByTestId(/^row-manage-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(restored).toEqual([
        "row-manage-view-Bravo",
        "row-manage-view-Alpha",
        "row-manage-view-Charlie",
      ]);
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #448: keyboard reorder in the pinned-shared block of the Manage views dialog renders an insertion line on the just-passed pinned neighbour row, clearing on Space/Escape", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgBeta", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgGamma", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      await within(dialog).findByTestId("block-pinned-shared-views");

      // Pick up OrgBeta (middle pinned row). Pickup alone produces
      // no neighbour cue.
      const betaHandle = within(dialog).getByTestId(
        "drag-handle-pinned-shared-view-OrgBeta",
      ) as HTMLButtonElement;
      betaHandle.focus();
      await user.keyboard(" ");

      let alphaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgAlpha",
      );
      let gammaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgGamma",
      );
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      expect(gammaRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      expect(
        within(dialog).queryByTestId("row-drop-line-pinned-shared-OrgAlpha"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByTestId("row-drop-line-pinned-shared-OrgGamma"),
      ).not.toBeInTheDocument();

      // ArrowUp: OrgBeta slides past OrgAlpha. OrgAlpha now sits
      // BELOW OrgBeta, so the gap is on OrgAlpha's TOP edge —
      // "above".
      await user.keyboard("{ArrowUp}");
      alphaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgAlpha",
      );
      expect(alphaRow).toHaveAttribute(
        "data-keyboard-drop-neighbor-side",
        "above",
      );
      const alphaLine = within(dialog).getByTestId(
        "row-drop-line-pinned-shared-OrgAlpha",
      );
      expect(alphaLine).toHaveAttribute("data-side", "above");
      expect(alphaLine.className).toContain("-top-1");
      expect(alphaLine.className).toContain("bg-primary");
      expect(alphaLine.getAttribute("aria-hidden")).toBe("true");
      // Other pinned rows stay clear.
      gammaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgGamma",
      );
      expect(gammaRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
      // The grabbed row itself does NOT carry its own drop-line.
      expect(
        within(dialog).queryByTestId("row-drop-line-pinned-shared-OrgBeta"),
      ).not.toBeInTheDocument();

      // Escape: cue clears on cancel.
      await user.keyboard("{Escape}");
      expect(
        within(dialog).queryByTestId("row-drop-line-pinned-shared-OrgAlpha"),
      ).not.toBeInTheDocument();
      alphaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgAlpha",
      );
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-neighbor-side", "");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #423: pinned-shared block supports Space-to-pick-up / Arrow / Space-to-drop with insertion-line cue and a separate live region", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Two pinned shared chips so the keyboard drag has somewhere to
    // move; a personal chip alongside so the live regions for the
    // two blocks are demonstrably independent.
    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "user",
      },
      {
        name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgBeta", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      await within(dialog).findByTestId("block-pinned-shared-views");

      // Sanity-check the two regions exist and start empty.
      const pinnedAnnouncement = within(dialog).getByTestId(
        "sr-pinned-shared-announcement",
      );
      const personalAnnouncement = within(dialog).getByTestId(
        "sr-manage-views-announcement",
      );
      expect(pinnedAnnouncement).toHaveTextContent("");
      expect(personalAnnouncement).toHaveTextContent("");
      // Pinned-shared region is polite per the task brief; the
      // personal-block region remains assertive (Task #304) so
      // rapid-arrow-press updates there don't queue stale text.
      expect(pinnedAnnouncement).toHaveAttribute("aria-live", "polite");
      expect(personalAnnouncement).toHaveAttribute("aria-live", "assertive");

      // Focus + Space picks up OrgAlpha (idx 0). The personal block's
      // live region must stay empty so the two lists' announcements
      // don't collide in a single aria-live container.
      const alphaHandle = within(dialog).getByTestId(
        "drag-handle-pinned-shared-view-OrgAlpha",
      ) as HTMLButtonElement;
      alphaHandle.focus();
      expect(document.activeElement).toBe(alphaHandle);

      await user.keyboard(" ");
      expect(pinnedAnnouncement).toHaveTextContent(
        /Picked up OrgAlpha\. Current position 1 of 2/,
      );
      expect(personalAnnouncement).toHaveTextContent("");

      let alphaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgAlpha",
      );
      expect(alphaRow).toHaveAttribute("data-keyboard-grabbed", "1");
      expect(alphaHandle).toHaveAttribute("aria-pressed", "true");
      // At pickup the row sits at its origin index, so the line is
      // above (mirroring the personal-block treatment in Task #368).
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-side", "above");
      expect(alphaRow.className).toContain("border-t-2");
      expect(alphaRow.className).not.toContain("border-b-2");

      // ArrowDown moves OrgAlpha past its origin → line flips below.
      await user.keyboard("{ArrowDown}");
      const order = within(dialog)
        .getAllByTestId(/^row-pinned-shared-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-pinned-shared-view-OrgBeta",
        "row-pinned-shared-view-OrgAlpha",
      ]);
      expect(pinnedAnnouncement).toHaveTextContent(
        /OrgAlpha, position 2 of 2/,
      );
      alphaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgAlpha",
      );
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-side", "below");
      expect(alphaRow.className).toContain("border-b-2");
      expect(alphaRow.className).not.toContain("border-t-2");

      // ArrowDown at the bottom is a no-op (no announcement update).
      await user.keyboard("{ArrowDown}");
      expect(pinnedAnnouncement).toHaveTextContent(
        /OrgAlpha, position 2 of 2/,
      );

      // Space drops; grabbed state + insertion line clear.
      await user.keyboard(" ");
      expect(pinnedAnnouncement).toHaveTextContent(
        /Dropped OrgAlpha at position 2 of 2/,
      );
      alphaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgAlpha",
      );
      expect(alphaRow).toHaveAttribute("data-keyboard-grabbed", "0");
      expect(alphaRow).toHaveAttribute("data-keyboard-drop-side", "");
      expect(alphaRow.className).not.toContain("border-t-2");
      expect(alphaRow.className).not.toContain("border-b-2");
      expect(alphaHandle).toHaveAttribute("aria-pressed", "false");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #423: Escape during a pinned-shared keyboard drag restores the original position without closing the dialog", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgBeta", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      await within(dialog).findByTestId("block-pinned-shared-views");

      const betaHandle = within(dialog).getByTestId(
        "drag-handle-pinned-shared-view-OrgBeta",
      ) as HTMLButtonElement;
      betaHandle.focus();

      // Pick up OrgBeta (idx 1), move it up to idx 0, then cancel.
      await user.keyboard(" ");
      await user.keyboard("{ArrowUp}");
      let order = within(dialog)
        .getAllByTestId(/^row-pinned-shared-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-pinned-shared-view-OrgBeta",
        "row-pinned-shared-view-OrgAlpha",
      ]);

      await user.keyboard("{Escape}");

      // Order restored.
      order = within(dialog)
        .getAllByTestId(/^row-pinned-shared-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(order).toEqual([
        "row-pinned-shared-view-OrgAlpha",
        "row-pinned-shared-view-OrgBeta",
      ]);
      // Dialog still open — Escape was swallowed by the keyboard-drag
      // handler so it didn't bubble up to Radix.
      expect(
        screen.queryByTestId("dialog-manage-saved-views"),
      ).toBeInTheDocument();
      expect(
        within(dialog).getByTestId("sr-pinned-shared-announcement"),
      ).toHaveTextContent(
        /Cancelled\. OrgBeta returned to position 2 of 2/,
      );
      // Grabbed state + insertion line cleared.
      const betaRow = within(dialog).getByTestId(
        "row-pinned-shared-view-OrgBeta",
      );
      expect(betaRow).toHaveAttribute("data-keyboard-grabbed", "0");
      expect(betaRow).toHaveAttribute("data-keyboard-drop-side", "");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #423: only one keyboard drag is active at a time across the personal and pinned-shared lists", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "user",
      },
      {
        name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgBeta", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      await user.click(await screen.findByTestId("button-manage-saved-views"));

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      await within(dialog).findByTestId("block-pinned-shared-views");

      // Grab the personal row first.
      const mineHandle = within(dialog).getByTestId(
        "drag-handle-view-Mine",
      ) as HTMLButtonElement;
      mineHandle.focus();
      await user.keyboard(" ");
      expect(
        within(dialog).getByTestId("row-manage-view-Mine"),
      ).toHaveAttribute("data-keyboard-grabbed", "1");

      // Now try to also grab a pinned-shared row. The cross-list
      // guard should refuse the pickup so the dialog never holds two
      // simultaneous drags (only one Escape would be able to cancel
      // either, which is a confusing dead-end for AT users).
      const alphaHandle = within(dialog).getByTestId(
        "drag-handle-pinned-shared-view-OrgAlpha",
      ) as HTMLButtonElement;
      alphaHandle.focus();
      await user.keyboard(" ");
      expect(
        within(dialog).getByTestId("row-pinned-shared-view-OrgAlpha"),
      ).toHaveAttribute("data-keyboard-grabbed", "0");
      expect(alphaHandle).toHaveAttribute("aria-pressed", "false");
      // Personal grab is still active and unaffected.
      expect(
        within(dialog).getByTestId("row-manage-view-Mine"),
      ).toHaveAttribute("data-keyboard-grabbed", "1");

      // Drop the personal row, then the pinned-shared pickup works.
      mineHandle.focus();
      await user.keyboard(" ");
      expect(
        within(dialog).getByTestId("row-manage-view-Mine"),
      ).toHaveAttribute("data-keyboard-grabbed", "0");

      alphaHandle.focus();
      await user.keyboard(" ");
      expect(
        within(dialog).getByTestId("row-pinned-shared-view-OrgAlpha"),
      ).toHaveAttribute("data-keyboard-grabbed", "1");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #327: surfaces the inline indicator on a saved-views save failure, keeps the optimistic chip in place, and clears the indicator on the next successful sync", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // The "Save view" button is only enabled when at least one of
    // sort / minMb / minRows is set, and commitSavedView refuses to
    // save an empty filter combo. Initialise via the URL so the
    // button is enabled and the dialog accepts the save without
    // having to drive the toolbar separately.
    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Arm the next saved-views POST to fail with a 500 — this is
    // the transient, retryable failure mode that Task #301 redesigned
    // around (was: destructive toast + rollback).
    savedViewsPostFailures = 1;

    try {
      vi.useRealTimers(); // userEvent needs real timers
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Open the Save-view dialog and commit a new view named
      // "FailingView". The mutation will hit our armed 500 response.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "FailingView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // (1) Inline indicator appears next to the Saved-views label.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      // Task #326 reworded the indicator from "Last sync failed,
      // retrying" to "{N} change(s) pending sync, retrying…" once the
      // single-slot syncFailure was replaced with a per-op
      // pendingSyncOps queue.
      expect(indicator).toHaveTextContent(/pending sync, retrying/i);
      expect(indicator).toHaveAttribute("role", "status");

      // (3) Optimistic chip is still on screen — no rollback to a
      // pre-failure state. (Task #301: was previously removed by an
      // invalidate-driven refetch on error.)
      expect(
        screen.getByTestId("chip-saved-view-FailingView"),
      ).toBeInTheDocument();

      // No destructive toast was fired for this transient failure.
      // The "View saved" success toast that commitSavedView itself
      // emits is fine — it's the OLD destructive-error toast that
      // Task #301 removed.
      const destructiveCalls = toastSpy.mock.calls.filter(
        ([arg]: [{ variant?: string } | undefined]) =>
          arg?.variant === "destructive",
      );
      expect(destructiveCalls).toEqual([]);

      // (2) The next successful sync clears the indicator. We trigger
      // it by re-saving the same view — savedViewsPostFailures is
      // back to 0 so the POST is acked, onSuccess fires, and the
      // failure state is wiped.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput2 = await screen.findByTestId("input-saved-view-name");
      await user.clear(nameInput2);
      await user.type(nameInput2, "FailingView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      // Chip is still present after the successful round-trip.
      expect(
        screen.getByTestId("chip-saved-view-FailingView"),
      ).toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #309: Default view chip exposes a Copy shareable link button that emits a URL with the default's params + adoptDefault flag", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    defaultViewResponse = {
      view: {
        subSort: "rows_desc",
        minMb: "10",
        minRows: "5",
        subUrlQuery: "acme",
        pageSize: 50,
      },
      updatedAt: new Date(NOW - 30 * 60_000).toISOString(),
      deviceLabel: "Chrome on Mac",
    };

    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    try {
      vi.useRealTimers();
      renderPage();

      // Wait for the chip itself to mount so we know `defaultView` is
      // populated before we click the share affordance — otherwise the
      // copy handler short-circuits on the null guard and never writes
      // to the clipboard.
      await screen.findByTestId("chip-default-view");
      const shareBtn = await screen.findByTestId("button-share-default-view");
      fireEvent.click(shareBtn);
      // The click handler is async — give it a microtask to settle so
      // the writeText promise actually flushes before we assert on it.
      await new Promise((r) => setTimeout(r, 0));

      expect(writeText).toHaveBeenCalledTimes(1);
      const copied = writeText.mock.calls[0]?.[0] ?? "";
      // URL must reproduce the Default view's params verbatim and tag
      // itself as a share link so the recipient sees the adopt banner.
      expect(copied).toContain("subSort=rows_desc");
      expect(copied).toContain("minMb=10");
      expect(copied).toContain("minRows=5");
      expect(copied).toContain("url=acme");
      expect(copied).toContain("pageSize=50");
      expect(copied).toContain("adoptDefault=1");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #309: a non-default page size in the Default view appears in the share link", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Page size 25 is the factory default — it should be omitted from
    // the share URL to keep it short for the common case.
    defaultViewResponse = {
      view: {
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      },
      updatedAt: new Date(NOW - 60_000).toISOString(),
      deviceLabel: null,
    };

    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
      writable: true,
    });

    try {
      vi.useRealTimers();
      renderPage();

      await screen.findByTestId("chip-default-view");
      const shareBtn = await screen.findByTestId("button-share-default-view");
      fireEvent.click(shareBtn);
      await new Promise((r) => setTimeout(r, 0));

      expect(writeText).toHaveBeenCalledTimes(1);
      const copied = writeText.mock.calls[0]?.[0] ?? "";
      expect(copied).toContain("subSort=bytes_desc");
      expect(copied).toContain("adoptDefault=1");
      expect(copied).not.toContain("pageSize=");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #309: opening a URL with adoptDefault=1 surfaces an adopt banner; clicking it PUTs the current toolbar state as the personal default", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Recipient currently has no personal default — so the banner CTA
    // should read "Set as my Default", not "Replace my Default".
    defaultViewResponse = { view: null, updatedAt: null, deviceLabel: null };

    // Simulate the shared link landing the recipient on a URL with
    // the donor's filter combo + the adopt flag.
    window.history.replaceState(
      null,
      "",
      "/?subSort=bytes_desc&minMb=10&adoptDefault=1",
    );

    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      const banner = await screen.findByTestId("banner-adopt-default-view");
      const adoptBtn = within(banner).getByTestId("button-adopt-default-view");
      expect(adoptBtn).toHaveTextContent("Set as my Default");

      await user.click(adoptBtn);

      // PUT to the default-view endpoint with the current toolbar
      // state, which the URL-sync effect has already hydrated from
      // the link.
      const putCall = authFetchMock.mock.calls.find(
        ([url, init]) =>
          typeof url === "string" &&
          url.includes("/public-api/webhooks/default-view") &&
          init?.method === "PUT",
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(putCall![1].body as string);
      expect(body.subSort).toBe("bytes_desc");
      expect(body.minMb).toBe("10");

      // Banner is removed and the adoptDefault param is stripped from
      // the URL so a refresh doesn't keep nagging the recipient.
      expect(
        screen.queryByTestId("banner-adopt-default-view"),
      ).not.toBeInTheDocument();
      expect(window.location.search).not.toContain("adoptDefault");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #309: dismissing the adopt banner just removes the flag without saving anything", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    defaultViewResponse = { view: null, updatedAt: null, deviceLabel: null };

    window.history.replaceState(
      null,
      "",
      "/?subSort=rows_desc&adoptDefault=1",
    );

    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      const banner = await screen.findByTestId("banner-adopt-default-view");
      await user.click(
        within(banner).getByTestId("button-dismiss-adopt-default-view"),
      );

      // No PUT to default-view — dismiss is a no-op aside from
      // hiding the banner and stripping the URL flag.
      const putCall = authFetchMock.mock.calls.find(
        ([url, init]) =>
          typeof url === "string" &&
          url.includes("/public-api/webhooks/default-view") &&
          init?.method === "PUT",
      );
      expect(putCall).toBeUndefined();

      expect(
        screen.queryByTestId("banner-adopt-default-view"),
      ).not.toBeInTheDocument();
      expect(window.location.search).not.toContain("adoptDefault");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #309: when the recipient already has a personal default, the adopt banner CTA reads Replace my Default", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    defaultViewResponse = {
      view: {
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      },
      updatedAt: new Date(NOW - 60_000).toISOString(),
      deviceLabel: null,
    };

    window.history.replaceState(
      null,
      "",
      "/?subSort=rows_desc&adoptDefault=1",
    );

    try {
      vi.useRealTimers();
      renderPage();

      // Wait for the server-side default-view query to resolve so the
      // banner reflects the existence of an existing personal default.
      // Without this the banner can render before `defaultView` is
      // populated and read "Set as my Default" momentarily.
      await screen.findByTestId("chip-default-view");
      const banner = await screen.findByTestId("banner-adopt-default-view");
      const adoptBtn = within(banner).getByTestId("button-adopt-default-view");
      expect(adoptBtn).toHaveTextContent("Replace my Default");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #325: 'Retry now' link in the sync indicator fires the queued sync immediately and clears the indicator on success", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Same setup as the Task #327 test: arm a single 500 so the
    // optimistic save fails and the inline indicator + retry queue
    // arm. Then verify the "Retry now" affordance lets us flush the
    // queued op immediately rather than waiting out the backoff.
    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    savedViewsPostFailures = 1;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Save a view so the POST fails and queues a pending sync op.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "RetryNowView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "1");

      // The "Retry now" button is rendered inside the indicator and
      // is enabled (no mutation in flight at rest, only between
      // backoff ticks).
      const retryNowBtn = await screen.findByTestId(
        "button-retry-saved-views-sync-now",
      );
      expect(retryNowBtn).toBeEnabled();
      expect(retryNowBtn).toHaveAttribute("data-disabled", "0");

      // Click — the queue should drain to 0 well under the 4s the
      // first backoff tick would otherwise take. Without the manual
      // retry path, this assertion would time out waiting on the
      // backoff timer instead of completing on the next macrotask.
      await user.click(retryNowBtn);

      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });

      // The optimistic chip survives the round-trip — the sync just
      // caught up to it on the server.
      expect(
        screen.getByTestId("chip-saved-view-RetryNowView"),
      ).toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #325: 'Retry now' is disabled while a saved-views retry is mid-flight, so a rapid double-click doesn't queue duplicate requests", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Arm enough failures so every retry — including the one fired
    // by clicking the link — will fail. This pins the in-flight
    // window during which the button must be disabled.
    savedViewsPostFailures = 5;
    // Stretch each POST so the in-flight window is wide enough that
    // a follow-up user.click within it observes the disabled state.
    // Without this, the synchronous mock resolves before the second
    // click event fires and the test can't tell the
    // disabled-during-flight branch from the always-enabled one.
    // The window must comfortably span the gap between the two
    // awaited user.click calls even under heavy parallel CI load —
    // a short delay (e.g. 120ms) lets POST #1 settle and the ref
    // guard clear between the clicks, so the second click fires a
    // legitimate second POST and the test flakes ("expected 2 to be 1").
    savedViewsPostDelayMs = 600;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      const { authFetch } = await import("@/lib/authFetch");
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "DisabledRetryView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await screen.findByTestId("status-saved-views-sync-failed");
      const retryNowBtn = await screen.findByTestId(
        "button-retry-saved-views-sync-now",
      );

      // Snapshot how many saved-views POSTs landed before the manual
      // retry, so we can prove a rapid double-click only adds one
      // more request (not two) while the first is still in flight.
      const postCallsBefore = (
        authFetch as unknown as { mock: { calls: Array<[string, RequestInit?]> } }
      ).mock.calls.filter(([url, init]) => {
        const method = (init?.method ?? "GET").toUpperCase();
        return (
          method === "POST" &&
          url.includes("/public-api/webhooks/saved-views") &&
          !url.includes("/events") &&
          !url.includes("/shared-prefs") &&
          !url.includes("/default-view")
        );
      }).length;

      // Fire two clicks back-to-back. The second one should be a
      // no-op because the first click set the mutation isPending and
      // the disabled prop blocks the click handler. (userEvent's
      // click respects the disabled attribute.)
      await user.click(retryNowBtn);
      await user.click(retryNowBtn);

      // Wait for the indicator to settle back to a queued state — the
      // retry will fail again because failures are armed, which
      // re-arms the queue with bumped attempts. The re-enable lands
      // at ~savedViewsPostDelayMs (600ms), so give waitFor headroom
      // beyond its 1s default for heavy parallel CI load.
      await waitFor(
        () => {
          expect(retryNowBtn).toBeEnabled();
        },
        { timeout: 3000 },
      );

      const postCallsAfter = (
        authFetch as unknown as { mock: { calls: Array<[string, RequestInit?]> } }
      ).mock.calls.filter(([url, init]) => {
        const method = (init?.method ?? "GET").toUpperCase();
        return (
          method === "POST" &&
          url.includes("/public-api/webhooks/saved-views") &&
          !url.includes("/events") &&
          !url.includes("/shared-prefs") &&
          !url.includes("/default-view")
        );
      }).length;

      // Exactly one new POST landed despite two clicks.
      expect(postCallsAfter - postCallsBefore).toBe(1);

      // Indicator is still on screen — the retry failed, so the
      // queue is still armed and ready for the next attempt.
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #372: the sync indicator's Details popover lists each pending op (view name + op type + failed-attempt count) and auto-hides when the queue drains", async () => {
    // Acceptance criteria for Task #372:
    //   - Clicking the indicator opens a list of queued ops
    //   - Each row names the affected view, op type, and attempts count
    //   - Empty / drained state hides the popover automatically
    //
    // We cover all three by arming two POST failures (so the first
    // failure queues the op at attempts=0 and a manual "Retry now"
    // bumps it to attempts=1, which is when the per-row attempts
    // copy actually surfaces in the listing), drilling into the
    // popover, asserting view name + op type + "1 failed attempt"
    // are all readable from a single row, then succeeding the next
    // retry to drain the queue and asserting the entire indicator
    // (popover included) unmounts as the queue empties.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two failures: the initial Save POST fails (queues attempts=0)
    // and the first manual Retry-now POST fails (bumps to
    // attempts=1, surfacing the per-row failed-attempt copy).
    savedViewsPostFailures = 2;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Save a view so the POST fails and queues a pending upsert.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "AttemptsView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Indicator surfaces with the queue at one entry. Popover is
      // closed by default — admins should land on a quiet badge,
      // not a popped-open list — so the list element must not yet
      // be in the DOM.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "1");
      expect(
        screen.queryByTestId("list-pending-saved-views-sync-ops"),
      ).not.toBeInTheDocument();

      // Bump the failed-attempt counter by manually retrying once;
      // the second armed failure trips and the queue entry's
      // attempts goes 0 → 1 (which is when the per-row attempts
      // copy actually renders).
      const retryNowBtn = await screen.findByTestId(
        "button-retry-saved-views-sync-now",
      );
      await user.click(retryNowBtn);

      // Wait for the in-flight retry to settle so a follow-up
      // popover-open click isn't racing the mutation.
      await waitFor(() => {
        expect(retryNowBtn).toBeEnabled();
      });

      // Open the Details popover and inspect the single queued row.
      const detailsBtn = await screen.findByTestId(
        "button-show-pending-saved-views-sync-ops",
      );
      await user.click(detailsBtn);

      const list = await screen.findByTestId(
        "list-pending-saved-views-sync-ops",
      );
      const rows = within(list).getAllByRole("listitem");
      expect(rows).toHaveLength(1);
      const row = rows[0];

      // Op type — exposed both as a data attribute (so other tests
      // can disambiguate without scraping copy) and as a human-
      // readable verb in the row body.
      expect(row).toHaveAttribute("data-op-type", "upsert");
      expect(row).toHaveTextContent(/Save/i);

      // View name — the affected target so admins can tell at a
      // glance which chip they'd be discarding.
      expect(row).toHaveTextContent("AttemptsView");

      // Failed-attempt count — only renders once attempts > 0, and
      // gets its own data-testid so the assertion isn't fragile to
      // sibling copy.
      const attemptsText = await within(row).findByTestId(
        /^text-pending-sync-op-attempts-/,
      );
      expect(attemptsText).toHaveTextContent("1 failed attempt");
      // Also surfaced as a row data attribute so consumers can
      // assert the raw count without re-parsing the copy.
      expect(row).toHaveAttribute("data-op-attempts", "1");

      // Drain the queue: the next retry succeeds (only two
      // failures were armed), so the queue empties and the entire
      // indicator — popover included — unmounts. The popover
      // closing on outside-click when Retry-now is pressed is
      // incidental; the load-bearing assertion is that the list
      // node is no longer in the DOM after the queue drains, even
      // if the popover state was open.
      await user.click(retryNowBtn);
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      expect(
        screen.queryByTestId("list-pending-saved-views-sync-ops"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId("popover-pending-saved-views-sync-ops"),
      ).not.toBeInTheDocument();

      // The optimistic chip survives the round-trip — the sync
      // caught up to it server-side, no rollback needed.
      expect(
        screen.getByTestId("chip-saved-view-AttemptsView"),
      ).toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #373: the sync indicator's Details popover lists each pending op with a Cancel control that drops the op + rolls back the optimistic chip after a confirm prompt", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Same arming pattern as the Retry-now test: fail the next save
    // POST so the optimistic save lands in the pendingSyncOps queue
    // and the sync indicator surfaces.
    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    savedViewsPostFailures = 1;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Save a view so the POST fails and queues a pending upsert op.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "PoisonPillView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "1");

      // The optimistic chip is on screen until cancellation rolls it
      // back via the per-row merge with the server's authoritative
      // (empty) saved-views list.
      expect(
        screen.getByTestId("chip-saved-view-PoisonPillView"),
      ).toBeInTheDocument();

      // Open the Details popover next to "Retry now" and verify the
      // queued upsert is listed with its own Cancel control.
      const detailsBtn = await screen.findByTestId(
        "button-show-pending-saved-views-sync-ops",
      );
      await user.click(detailsBtn);

      const list = await screen.findByTestId(
        "list-pending-saved-views-sync-ops",
      );
      const rows = within(list).getAllByRole("listitem");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toHaveAttribute("data-op-type", "upsert");
      // Description shows the action verb + the affected view name.
      expect(rows[0]).toHaveTextContent(/Save/i);
      expect(rows[0]).toHaveTextContent("PoisonPillView");

      const cancelBtn = within(rows[0]).getByTestId(
        "button-cancel-pending-sync-op-upsert:PoisonPillView|user",
      );

      // Clicking Cancel must trigger a confirmation prompt — the
      // task spec is explicit: "Confirmation prompt before cancel
      // since this loses the admin's edit".
      await user.click(cancelBtn);
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      const promptText = String(confirmSpy.mock.calls[0]?.[0] ?? "");
      expect(promptText).toMatch(/Save/i);
      expect(promptText).toContain("PoisonPillView");

      // Indicator clears (queue is now empty) and the optimistic chip
      // is rolled back — the per-row merge prefers the server's
      // (empty) authoritative list once the __optimistic flag is off.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      await waitFor(() => {
        expect(
          screen.queryByTestId("chip-saved-view-PoisonPillView"),
        ).not.toBeInTheDocument();
      });

      // A confirmation toast surfaces so the admin gets visual
      // feedback that the queue actually drained instead of just
      // wondering if the click registered.
      const cancelToast = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToast).toBeDefined();
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #373: dismissing the confirmation prompt leaves the queued op + the optimistic chip in place", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    savedViewsPostFailures = 1;

    // Confirm returns false → the cancel handler is a no-op aside
    // from the prompt itself.
    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => false);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "KeepMeView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await screen.findByTestId("status-saved-views-sync-failed");

      const detailsBtn = await screen.findByTestId(
        "button-show-pending-saved-views-sync-ops",
      );
      await user.click(detailsBtn);

      const cancelBtn = await screen.findByTestId(
        "button-cancel-pending-sync-op-upsert:KeepMeView|user",
      );
      await user.click(cancelBtn);

      // Prompt fired but admin said no.
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      // Queue indicator + optimistic chip are still on screen — the
      // edit was preserved.
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toHaveAttribute("data-pending-count", "1");
      expect(
        screen.getByTestId("chip-saved-view-KeepMeView"),
      ).toBeInTheDocument();

      // No discard toast was fired since nothing was actually
      // cancelled.
      const cancelToast = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToast).toBeUndefined();
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #373: cancelling one queued op leaves the rest of the queue retrying", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two armed failures so back-to-back saves both queue.
    savedViewsPostFailures = 2;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Queue first op.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const name1 = await screen.findByTestId("input-saved-view-name");
      await user.type(name1, "First");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Queue second op.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const name2 = await screen.findByTestId("input-saved-view-name");
      await user.clear(name2);
      await user.type(name2, "Second");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Both ops in the queue.
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "2");
      });

      const detailsBtn = await screen.findByTestId(
        "button-show-pending-saved-views-sync-ops",
      );
      await user.click(detailsBtn);

      // Cancel the FIRST op only.
      const cancelFirstBtn = await screen.findByTestId(
        "button-cancel-pending-sync-op-upsert:First|user",
      );
      await user.click(cancelFirstBtn);

      // Indicator is still on screen with one remaining op.
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "1");
      });

      // The Second op's row is still listed; the First's is gone.
      expect(
        screen.queryByTestId(
          "button-cancel-pending-sync-op-upsert:First|user",
        ),
      ).not.toBeInTheDocument();
      expect(
        screen.getByTestId(
          "button-cancel-pending-sync-op-upsert:Second|user",
        ),
      ).toBeInTheDocument();

      // First chip is rolled back, Second chip is still optimistically
      // visible (its op is still queued).
      await waitFor(() => {
        expect(
          screen.queryByTestId("chip-saved-view-First"),
        ).not.toBeInTheDocument();
      });
      expect(
        screen.getByTestId("chip-saved-view-Second"),
      ).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #342: Cancel all drains the entire queue and rolls back every optimistic chip in one shot", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Three armed failures so the queue piles up to three ops, the
    // realistic "stuck against a permanently down endpoint" case the
    // bulk Cancel-all is meant for.
    savedViewsPostFailures = 3;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Queue three independent saves so the queue indicator shows
      // pending-count="3".
      for (const name of ["Alpha", "Bravo", "Charlie"]) {
        await user.click(await screen.findByTestId("button-save-subs-view"));
        const input = await screen.findByTestId("input-saved-view-name");
        await user.clear(input);
        await user.type(input, name);
        await user.click(
          await screen.findByTestId("button-saved-view-confirm"),
        );
      }

      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "3");
      });

      // All three optimistic chips are visible while the queue retries.
      expect(screen.getByTestId("chip-saved-view-Alpha")).toBeInTheDocument();
      expect(screen.getByTestId("chip-saved-view-Bravo")).toBeInTheDocument();
      expect(screen.getByTestId("chip-saved-view-Charlie")).toBeInTheDocument();

      // Open the popover, find Cancel all, click it.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      const cancelAllBtn = await screen.findByTestId(
        "button-cancel-all-pending-saved-views-sync-ops",
      );
      // The bulk button surfaces the count so the admin sees what
      // they're about to discard.
      expect(cancelAllBtn).toHaveAttribute("data-pending-count", "3");

      await user.click(cancelAllBtn);

      // A SINGLE confirmation prompt fires (one bulk gate, not three
      // per-row prompts) and explicitly mentions the count + the
      // destructive consequences.
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      const promptText = String(confirmSpy.mock.calls[0]?.[0] ?? "");
      expect(promptText).toContain("3");
      // Task #883: the prompt now ends with the undo affordance hint
      // ("You'll have a few seconds to undo") instead of the older
      // "cannot be recovered" wording — the discard is recoverable
      // for the brief UndoCountdownAction window.
      expect(promptText).toMatch(/undo/i);

      // Indicator clears (queue is empty) and every optimistic chip
      // is rolled back — same per-type contract as the per-row
      // Cancel, applied in bulk.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      for (const name of ["Alpha", "Bravo", "Charlie"]) {
        await waitFor(() => {
          expect(
            screen.queryByTestId(`chip-saved-view-${name}`),
          ).not.toBeInTheDocument();
        });
      }

      // A confirmation toast surfaces with the bulk wording so the
      // admin gets visual feedback that the queue actually drained
      // (matching the per-row Cancel's "Pending change discarded"
      // pattern but with the count baked into the title).
      const cancelAllToast = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "3 pending changes discarded",
      );
      expect(cancelAllToast).toBeDefined();
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #342: Cancel all is hidden when only one op is queued (per-row Cancel is enough)", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    savedViewsPostFailures = 1;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "Solo");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await screen.findByTestId("status-saved-views-sync-failed");

      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );

      // The per-row Cancel is present, but the bulk Cancel-all is
      // suppressed when there's only one op — clicking the per-row
      // button is already a single click, so the bulk affordance
      // would be redundant noise.
      expect(
        screen.getByTestId("button-cancel-pending-sync-op-upsert:Solo|user"),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId(
          "button-cancel-all-pending-saved-views-sync-ops",
        ),
      ).not.toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #342: dismissing the Cancel all confirmation leaves every queued op + chip in place", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    savedViewsPostFailures = 2;

    // The admin clicks Cancel all but then changes their mind —
    // confirm returns false. Nothing should be discarded.
    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => false);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      for (const name of ["KeepOne", "KeepTwo"]) {
        await user.click(await screen.findByTestId("button-save-subs-view"));
        const input = await screen.findByTestId("input-saved-view-name");
        await user.clear(input);
        await user.type(input, name);
        await user.click(
          await screen.findByTestId("button-saved-view-confirm"),
        );
      }

      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "2");
      });

      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      const cancelAllBtn = await screen.findByTestId(
        "button-cancel-all-pending-saved-views-sync-ops",
      );
      await user.click(cancelAllBtn);

      // Prompt fired but admin said no.
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      // Queue indicator + both optimistic chips are still on screen —
      // the edits were preserved.
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toHaveAttribute("data-pending-count", "2");
      expect(screen.getByTestId("chip-saved-view-KeepOne")).toBeInTheDocument();
      expect(screen.getByTestId("chip-saved-view-KeepTwo")).toBeInTheDocument();

      // No bulk-discard toast was fired.
      const cancelAllToast = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          typeof arg?.title === "string"
          && arg.title.includes("pending changes discarded"),
      );
      expect(cancelAllToast).toBeUndefined();
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #883: cancelling a queued op surfaces an Undo toast that re-queues the op + restores the optimistic chip when clicked", async () => {
    // Companion coverage to the per-op Cancel test above (Task #373).
    // The reflexive-confirm UX gap is closed by attaching an
    // UndoCountdownAction to the discard toast — clicking Undo must:
    //   1. Re-add the cancelled op to pendingSyncOps so the backoff
    //      retry resumes (queue indicator + count come back).
    //   2. Restore the optimistic chip the cancel rolled off-screen.
    // Without this affordance, an admin who confirmed the prompt by
    // mistake silently loses their edit.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Permanently failing POST so the op stays queued indefinitely.
    // Single failure quota is enough — once we click Undo, the
    // resumed retry will hit the same fixture and re-queue, but the
    // assertions only care that the queue count + chip return.
    savedViewsPostFailures = 1;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    // Toast spy must return a useToast-shaped result here because the
    // page's `const t = toast({...})` calls `t.dismiss()` from inside
    // the UndoCountdownAction's onUndo. The default no-op spy
    // returns undefined and would NPE.
    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    // jsdom doesn't implement the Pointer Events APIs Radix's
    // ToastAction relies on. Same polyfill the realtime-offline
    // describe block installs in its beforeEach — without it the
    // test still passes but Radix logs an unhandled exception that
    // pollutes the suite report.
    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Queue a failing save so the op lands in pendingSyncOps.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "OopsView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await screen.findByTestId("status-saved-views-sync-failed");
      expect(
        screen.getByTestId("chip-saved-view-OopsView"),
      ).toBeInTheDocument();

      // Cancel the queued op via the popover.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-upsert:OopsView|user",
        ),
      );

      // Sanity: the cancel committed — chip + indicator are gone.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      await waitFor(() => {
        expect(
          screen.queryByTestId("chip-saved-view-OopsView"),
        ).not.toBeInTheDocument();
      });

      // Pull the discard toast out of the spy and verify the action
      // is the shared UndoCountdownAction. The toast's `action`
      // closure carries the snapshot we need to replay.
      const cancelToastCall = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToastCall).toBeDefined();
      const cancelToastOpts = cancelToastCall![0] as {
        action?: ReactNode;
      };
      expect(cancelToastOpts.action).toBeTruthy();

      // Mount the toast action under a Radix Toast harness so the
      // ToastAction inside UndoCountdownAction renders, then click
      // the Undo button.
      const ToastPrimitives = await import("@radix-ui/react-toast");
      const action = render(
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            {cancelToastOpts.action as ReactElement}
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>,
      );
      const undoBtn = action.getByTestId(
        "button-undo-cancel-pending-sync-op-upsert:OopsView|user",
      );
      expect(undoBtn.textContent ?? "").toMatch(/Undo/);
      await user.click(undoBtn);
      action.unmount();

      // The op is re-queued (indicator returns with count 1) and the
      // optimistic chip pops back into the chip row.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "1");
      expect(
        await screen.findByTestId("chip-saved-view-OopsView"),
      ).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #883: Cancel all surfaces an Undo toast that re-queues every op + restores every optimistic chip when clicked", async () => {
    // Bulk companion to the per-op Undo test above. The reflexive-
    // confirm UX gap on the bulk path is identical: a misclick on
    // the Cancel-all confirmation drops every queued change and
    // every optimistic chip in one shot. The undo affordance must
    // re-arm the whole batch from the same single click.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Three failures up front so the queue piles up to three ops,
    // mirroring the Cancel-all happy-path test's setup.
    savedViewsPostFailures = 3;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    // jsdom Pointer Events polyfill — see the per-op Undo test above
    // for rationale.
    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      for (const name of ["Alpha", "Bravo", "Charlie"]) {
        await user.click(await screen.findByTestId("button-save-subs-view"));
        const input = await screen.findByTestId("input-saved-view-name");
        await user.clear(input);
        await user.type(input, name);
        await user.click(
          await screen.findByTestId("button-saved-view-confirm"),
        );
      }

      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "3");
      });

      // Cancel-all via the popover.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-all-pending-saved-views-sync-ops",
        ),
      );

      // Sanity: the bulk cancel committed.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      for (const name of ["Alpha", "Bravo", "Charlie"]) {
        await waitFor(() => {
          expect(
            screen.queryByTestId(`chip-saved-view-${name}`),
          ).not.toBeInTheDocument();
        });
      }

      const cancelAllToastCall = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "3 pending changes discarded",
      );
      expect(cancelAllToastCall).toBeDefined();
      const cancelAllToastOpts = cancelAllToastCall![0] as {
        action?: ReactNode;
      };
      expect(cancelAllToastOpts.action).toBeTruthy();

      const ToastPrimitives = await import("@radix-ui/react-toast");
      const action = render(
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            {cancelAllToastOpts.action as ReactElement}
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>,
      );
      const undoBtn = action.getByTestId(
        "button-undo-cancel-all-pending-saved-views-sync-ops",
      );
      expect(undoBtn.textContent ?? "").toMatch(/Undo/);
      await user.click(undoBtn);
      action.unmount();

      // Every op comes back, every optimistic chip is restored.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "3");
      for (const name of ["Alpha", "Bravo", "Charlie"]) {
        expect(
          await screen.findByTestId(`chip-saved-view-${name}`),
        ).toBeInTheDocument();
      }
    } finally {
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #883: undoing a per-op Cancel does NOT clobber a fresh re-save the admin queued during the undo window", async () => {
    // Edge case: admin cancels op A on view "Race", then re-saves the
    // same view as op B before clicking Undo. Op B is the most
    // recent intent and must win — re-arming A's older queued input
    // would silently overwrite B's payload (and effectively undo B).
    // Hardening lives in restoreCancelledSyncOps's byId.has() check.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two armed failures: first Save (A) fails, then Save B (re-save
    // of the same name) also fails so the fresh op is queued.
    savedViewsPostFailures = 2;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    // jsdom Pointer Events polyfill — see the per-op Undo test above
    // for rationale.
    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Save A.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameA = await screen.findByTestId("input-saved-view-name");
      await user.type(nameA, "Race");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));
      await screen.findByTestId("status-saved-views-sync-failed");

      // Cancel A.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-upsert:Race|user",
        ),
      );

      // Wait for the cancel to commit.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });

      // Capture the cancel toast's action BEFORE we re-save — once
      // the fresh op is queued, the Undo click must NOT clobber it.
      const cancelToastCall = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToastCall).toBeDefined();
      const cancelToastOpts = cancelToastCall![0] as { action?: ReactNode };

      // Save B — same view name, different filter intent. With the
      // fixture URL set to `?subSort=bytes_desc`, both saves capture
      // the same shape, but we differentiate them by the local edit
      // state: the OOPS-undo path would replace B's queue entry with
      // A's, leaving B's optimistic chip mismatched.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameB = await screen.findByTestId("input-saved-view-name");
      await user.clear(nameB);
      await user.type(nameB, "Race");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Wait for B to land in the queue.
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "1");
      });

      // Now click Undo on the (stale) Cancel toast.
      const ToastPrimitives = await import("@radix-ui/react-toast");
      const action = render(
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            {cancelToastOpts.action as ReactElement}
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>,
      );
      await user.click(
        action.getByTestId(
          "button-undo-cancel-pending-sync-op-upsert:Race|user",
        ),
      );
      action.unmount();

      // The queue still has exactly one op (B), not two — the stale
      // restore correctly skipped the existing entry. The chip is
      // still on screen.
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toHaveAttribute("data-pending-count", "1");
      expect(screen.getByTestId("chip-saved-view-Race")).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #883: undoing a per-op Cancel preserves unrelated saved-view edits queued during the undo window", async () => {
    // Code-review hardening for Task #883: previously the restore
    // path did `setSavedViews(snap.savedViews)` wholesale, which
    // would silently roll back any unrelated saved-view edits the
    // admin made between Cancel and Undo. Now restoreCancelledSyncOps
    // re-merges only the affected view(s), leaving every other
    // entry in `current` (including a brand-new optimistic chip
    // queued during the undo window) intact.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two independent failing saves — Alpha (cancelled) and Beta
    // (unrelated edit during the undo window). Both must remain
    // queued + visible on screen after Undo.
    savedViewsPostFailures = 2;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Save Alpha — fails, op A queued.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameA = await screen.findByTestId("input-saved-view-name");
      await user.type(nameA, "Alpha");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));
      await screen.findByTestId("status-saved-views-sync-failed");

      // Cancel op A — chip + queue clear.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-upsert:Alpha|user",
        ),
      );
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      expect(
        screen.queryByTestId("chip-saved-view-Alpha"),
      ).not.toBeInTheDocument();

      // Capture A's Undo toast action — we'll fire it AFTER queuing
      // the unrelated Beta edit to verify the restore is targeted.
      const cancelToastCall = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToastCall).toBeDefined();
      const cancelToastOpts = cancelToastCall![0] as { action?: ReactNode };

      // Save Beta — unrelated view, also fails, op B queued. This
      // is the "edit made during the undo window" the wholesale
      // restore would have clobbered.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameB = await screen.findByTestId("input-saved-view-name");
      await user.clear(nameB);
      await user.type(nameB, "Beta");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "1");
      });
      expect(
        screen.getByTestId("chip-saved-view-Beta"),
      ).toBeInTheDocument();

      // Click Undo on A's toast.
      const ToastPrimitives = await import("@radix-ui/react-toast");
      const action = render(
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            {cancelToastOpts.action as ReactElement}
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>,
      );
      await user.click(
        action.getByTestId(
          "button-undo-cancel-pending-sync-op-upsert:Alpha|user",
        ),
      );
      action.unmount();

      // BOTH ops are queued and BOTH chips are on screen — the
      // wholesale-restore regression would have wiped Beta.
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "2");
      });
      expect(
        await screen.findByTestId("chip-saved-view-Alpha"),
      ).toBeInTheDocument();
      expect(
        screen.getByTestId("chip-saved-view-Beta"),
      ).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #938: an unrelated saved-views edit during the undo window auto-dismisses the cancel-undo toast so the snapshot can't silently roll the new edit back", async () => {
    // Without this guard, an admin who cancels op A on view "Alpha"
    // and then immediately queues an unrelated save of view "Beta"
    // could click Undo on A's toast and silently lose Beta — the
    // cancel snapshot only captures pre-cancel savedViews, so
    // restoreCancelledSyncOps replaying it would clobber any newer
    // optimistic chip. We mitigate by dismissing the cancel-undo
    // toast the moment any savedViews mutation lands during the
    // undo window, which makes the cancellation permanent and hides
    // the (now-misleading) Undo button before the admin can press it.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two failing saves: Alpha (cancelled) and Beta (the unrelated
    // edit fired during the undo window).
    savedViewsPostFailures = 2;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    // Per-call toast handles so we can pin "did THIS specific toast
    // get dismissed?" assertions on the cancel toast in particular.
    // The default suite mock collapses every call onto a single
    // shared dismiss vi.fn, which would conflate the cancel toast
    // with later unrelated toasts.
    const toastResults: Array<{
      title?: string;
      dismiss: ReturnType<typeof vi.fn>;
    }> = [];
    toastSpy.mockImplementation((arg: { title?: string } | undefined) => {
      const dismiss = vi.fn();
      toastResults.push({ title: arg?.title, dismiss });
      return { id: "toast-id", dismiss, update: vi.fn() };
    });

    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Queue a failing save of Alpha so an op lands in
      // pendingSyncOps + the optimistic chip mounts.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameA = await screen.findByTestId("input-saved-view-name");
      await user.type(nameA, "Alpha");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));
      await screen.findByTestId("status-saved-views-sync-failed");

      // Cancel Alpha via the popover — surfaces the cancel-undo
      // toast we expect to be auto-dismissed by Beta's save below.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-upsert:Alpha|user",
        ),
      );
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });

      const cancelToast = toastResults.find(
        (r) => r.title === "Pending change discarded",
      );
      expect(cancelToast).toBeDefined();
      // Sanity: cancelSyncOp's own setState round-trip must NOT
      // self-dismiss the toast. The watcher seeds its baseline
      // from the post-cancel state, so dismiss should still be
      // untouched at this point.
      expect(cancelToast!.dismiss).not.toHaveBeenCalled();

      // Now make an unrelated saved-views edit during the undo
      // window — Beta's optimistic chip is exactly the kind of
      // edit Undo would silently revert if the toast stayed up.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameB = await screen.findByTestId("input-saved-view-name");
      await user.clear(nameB);
      await user.type(nameB, "Beta");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));
      // Beta's optimistic chip lands → savedViews ref changes →
      // the cancel-undo watcher dismisses the cancel toast.
      await waitFor(() => {
        expect(cancelToast!.dismiss).toHaveBeenCalled();
      });
      // Beta itself is a fresh queued op + chip on screen — the
      // dismiss must not have impacted the unrelated edit.
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toHaveAttribute("data-pending-count", "1");
      expect(
        await screen.findByTestId("chip-saved-view-Beta"),
      ).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #938: TWO coexisting cancel-undo toasts are BOTH auto-dismissed by a later unrelated saved-views edit", async () => {
    // Reviewer hardening for Task #938: a single-slot ref would
    // silently drop the older cancel toast when a second cancel
    // arrives, leaving its stale Undo unguarded against later
    // edits. Two delete-op cancels are the simplest way to keep
    // both toasts coexisting in the registry — cancelSyncOp's
    // delete branch only releases a tombstone, it doesn't mutate
    // savedViews, so cancelling B does NOT itself dismiss A's
    // cancel toast. Then a fresh upsert lands a savedViews change
    // that the watcher must apply to BOTH entries at once.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Two pre-seeded saved views — both will be deleted, both
    // DELETEs will 500, both ops will land in pendingSyncOps.
    const seededA = {
      name: "DelAlpha",
      subSort: "rows_desc",
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "user" as const,
    };
    const seededB = {
      name: "DelBeta",
      subSort: "rows_desc",
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "user" as const,
    };
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([seededA, seededB]),
    );
    // Active subSort so "Save view" surfaces a fresh filter shape
    // distinct from the seeded views — otherwise the Save dialog
    // never opens (matches the Task #883 + #938 single-toast tests).
    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two armed DELETE failures — one per click — then a single
    // POST failure for the trailing unrelated upsert that should
    // dismiss BOTH cancel toasts.
    savedViewsDeleteFailures = 2;
    savedViewsPostFailures = 1;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    const toastResults: Array<{
      title?: string;
      description?: string;
      dismiss: ReturnType<typeof vi.fn>;
    }> = [];
    toastSpy.mockImplementation(
      (arg: { title?: string; description?: string } | undefined) => {
        const dismiss = vi.fn();
        toastResults.push({
          title: arg?.title,
          description: arg?.description,
          dismiss,
        });
        return { id: "toast-id", dismiss, update: vi.fn() };
      },
    );

    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Trigger DELETE A → fails → op queued.
      await user.click(
        await screen.findByTestId("button-delete-saved-view-DelAlpha"),
      );
      await screen.findByTestId("status-saved-views-sync-failed");

      // Trigger DELETE B → fails → second op queued (count 2).
      await user.click(
        await screen.findByTestId("button-delete-saved-view-DelBeta"),
      );
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "2");
      });

      // Cancel A.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-delete:DelAlpha|user",
        ),
      );
      // Sanity: A's queue entry is gone but B's is still there.
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "1");
      });

      // Cancel B.
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-delete:DelBeta|user",
        ),
      );
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });

      // Both cancel-undo toasts were spawned.
      const cancelToasts = toastResults.filter(
        (r) => r.title === "Pending change discarded",
      );
      expect(cancelToasts.length).toBeGreaterThanOrEqual(2);
      const cancelA = cancelToasts.find((r) =>
        (r.description ?? "").includes("DelAlpha"),
      );
      const cancelB = cancelToasts.find((r) =>
        (r.description ?? "").includes("DelBeta"),
      );
      expect(cancelA).toBeDefined();
      expect(cancelB).toBeDefined();
      // Neither toast was self-dismissed by the OTHER cancel —
      // delete cancels don't mutate savedViews, so both entries
      // happily coexist in the registry until the trailing edit
      // below.
      expect(cancelA!.dismiss).not.toHaveBeenCalled();
      expect(cancelB!.dismiss).not.toHaveBeenCalled();

      // Now make an unrelated saved-views edit during the (now
      // doubly-stacked) undo window — Gamma's optimistic chip
      // mutates savedViews, which must auto-dismiss BOTH cancel
      // toasts so neither stale Undo can roll Gamma back.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameG = await screen.findByTestId("input-saved-view-name");
      await user.clear(nameG);
      await user.type(nameG, "Gamma");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await waitFor(() => {
        expect(cancelA!.dismiss).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(cancelB!.dismiss).toHaveBeenCalled();
      });
      // Gamma's queued op is on screen and the (now-permanent)
      // cancellations did not interfere with it.
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toHaveAttribute("data-pending-count", "1");
      expect(
        await screen.findByTestId("chip-saved-view-Gamma"),
      ).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });
  it("Task #937: undoing a per-op Cancel of a queued DELETE re-queues the op AND restores the pending-delete tombstone", async () => {
    // Pins the delete branch of restoreCancelledSyncOps. The
    // tombstone restore is the regression-relevant bit: with it,
    // a refetch landing while the resumed retry is still failing
    // can't briefly resurrect the chip. We exercise the in-flight
    // cancel path (mirrors Task #432) so the snapshot has a real
    // tombstone to restore, then drive a server payload through
    // setQueryData and assert the merge filters the chip out —
    // proving the tombstone came back.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const doomed = {
      name: "DeletedUndoView",
      subSort: "rows_desc",
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "user" as const,
    };
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([doomed]),
    );
    savedViewsGetOverride = {
      rows: [{ ...doomed, updatedAt: new Date(NOW).toISOString() }],
    };
    // Two armed failures so both the initial DELETE and the
    // Retry-now retry 500. The 2 s delay holds the second DELETE
    // open across the cancel + undo, so onError can't race us
    // and release the tombstone behind our back.
    savedViewsDeleteFailures = 2;
    savedViewsDeleteDelayMs = 2_000;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);
    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    const protoAny = Element.prototype as unknown as Record<string, unknown>;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      const { authFetch } = await import("@/lib/authFetch");
      const { qc } = renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");
      expect(
        await screen.findByTestId("chip-saved-view-DeletedUndoView"),
      ).toBeInTheDocument();

      // Initial DELETE → 500 → op queued, tombstone released by
      // onError. Chip stays (delete is non-optimistic on failure).
      await user.click(
        await screen.findByTestId(
          "button-delete-saved-view-DeletedUndoView",
        ),
      );
      await screen.findByTestId(
        "status-saved-views-sync-failed",
        {},
        { timeout: 5_000 },
      );

      const countDeletes = () =>
        (
          authFetch as unknown as {
            mock: { calls: Array<[string, RequestInit?]> };
          }
        ).mock.calls.filter(([url, init]) => {
          const method = (init?.method ?? "GET").toUpperCase();
          return (
            method === "DELETE"
            && /\/public-api\/webhooks\/saved-views\/[^/?]+/.test(url)
          );
        }).length;
      const deletesBeforeRetry = countDeletes();

      // Retry-now → second DELETE goes in-flight. onMutate
      // synchronously re-adds the tombstone; the 2 s mock delay
      // keeps onError out of the picture for the next ~2 s.
      await user.click(
        await screen.findByTestId("button-retry-saved-views-sync-now"),
      );
      await waitFor(() => {
        expect(countDeletes()).toBe(deletesBeforeRetry + 1);
      });

      // Cancel mid-flight — the snapshot captured here has the
      // tombstone in tombstoneKeys, and cancelSyncOp's delete
      // branch releases it.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-delete:DeletedUndoView|user",
        ),
      );
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });

      const cancelToastCall = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToastCall).toBeDefined();
      const cancelToastOpts = cancelToastCall![0] as { action?: ReactNode };

      const ToastPrimitives = await import("@radix-ui/react-toast");
      const action = render(
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            {cancelToastOpts.action as ReactElement}
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>,
      );
      const undoBtn = action.getByTestId(
        "button-undo-cancel-pending-sync-op-delete:DeletedUndoView|user",
      );
      expect(undoBtn.textContent ?? "").toMatch(/Undo/);
      await user.click(undoBtn);
      action.unmount();

      // Re-queued: indicator returns with count 1.
      const restoredIndicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(restoredIndicator).toHaveAttribute("data-pending-count", "1");

      // Now the regression-target assertion: drive a fresh server
      // payload that still carries the row, BEFORE the in-flight
      // DELETE's onError can fire (which would also release the
      // tombstone and mask a missing restore). With the tombstone
      // restored by the Undo path, mergeSavedViews drops the row
      // and the chip vanishes. Without it, the chip would persist.
      const failuresBeforeRefetch = savedViewsDeleteFailures;
      const liveQueries = qc.getQueryCache().findAll({
        queryKey: ["public-api-webhooks-saved-views"],
      });
      expect(liveQueries.length).toBeGreaterThan(0);
      await act(async () => {
        for (const q of liveQueries) {
          qc.setQueryData(q.queryKey, {
            rows: [
              { ...doomed, updatedAt: new Date(NOW + 1_000).toISOString() },
              {
                name: "Task937StructuralDiffSibling",
                subSort: "rows_desc",
                minMb: "",
                minRows: "",
                subUrlQuery: "",
                scope: "user" as const,
                updatedAt: new Date(NOW + 1_000).toISOString(),
              },
            ],
          });
        }
        await new Promise((r) => setTimeout(r, 50));
      });
      // Sanity: the in-flight DELETE hasn't settled yet, so the
      // tombstone we observe below was put back by Undo.
      expect(savedViewsDeleteFailures).toBe(failuresBeforeRefetch);
      expect(
        screen.queryByTestId("chip-saved-view-DeletedUndoView"),
      ).not.toBeInTheDocument();
    } finally {
      savedViewsDeleteDelayMs = 0;
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #937: undoing a per-op Cancel of a queued REPLACE restores the bulk-renamed chip row with its full definition + re-queues the retry", async () => {
    // Pins the replace branch of restoreCancelledSyncOps. Replace
    // is wholesale — the cancelled change WAS the full savedViews
    // list — so the restore path falls back to a full
    // setSavedViews(snapshot). A future tweak swapping that for a
    // per-key merge would silently lose the renamed entry's
    // definition on Undo. The regression assertion verifies the
    // restored row's full definition (subSort/minMb/etc), not just
    // the chip name.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );
    // Plenty of failures so both the dialog Save (which fires the
    // wholesale POST replace) and any post-undo backoff retry
    // continue to 500. The replace op stays queued.
    savedViewsPostFailures = 5;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Open Manage views and rename Alpha → AlphaRenamed. Saving
      // the dialog fires the wholesale POST replace, which the
      // armed failure quota turns into a queued replace op.
      await user.click(await screen.findByTestId("button-manage-saved-views"));
      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      const renameInput = within(dialog).getByTestId(
        "input-rename-view-Alpha",
      ) as HTMLInputElement;
      await user.clear(renameInput);
      await user.type(renameInput, "AlphaRenamed");
      await user.click(within(dialog).getByTestId("button-manage-views-save"));

      // The optimistic rename is on screen and the queued replace
      // op surfaces in the indicator.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "1");
      expect(
        screen.getByTestId("chip-saved-view-AlphaRenamed"),
      ).toBeInTheDocument();

      // Cancel the queued replace op via the popover.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-replace",
        ),
      );

      // Sanity: queue clears.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });

      const cancelToastCall = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToastCall).toBeDefined();
      const cancelToastOpts = cancelToastCall![0] as { action?: ReactNode };
      expect(cancelToastOpts.action).toBeTruthy();

      const ToastPrimitives = await import("@radix-ui/react-toast");
      const action = render(
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            {cancelToastOpts.action as ReactElement}
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>,
      );
      const undoBtn = action.getByTestId(
        "button-undo-cancel-pending-sync-op-replace",
      );
      expect(undoBtn.textContent ?? "").toMatch(/Undo/);
      await user.click(undoBtn);
      action.unmount();

      // The renamed chip pops back into the row (wholesale snapshot
      // restore) and the replace op is re-queued. Crucially, the
      // restored row's full definition (subSort/minMb/etc) is
      // recovered from the snapshot — not just the display name.
      expect(
        await screen.findByTestId("chip-saved-view-AlphaRenamed"),
      ).toBeInTheDocument();
      const restoredIndicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(restoredIndicator).toHaveAttribute("data-pending-count", "1");

      // Hard regression assertion: read back the persisted
      // savedViews list and confirm AlphaRenamed carries Alpha's
      // original subSort/minMb/minRows/subUrlQuery — proving the
      // wholesale snapshot replay restored the full row, not just
      // re-injected a name into a stripped server payload.
      await waitFor(() => {
        const raw = window.localStorage.getItem(
          "hims.webhookSubs.savedViews",
        );
        expect(raw).toBeTruthy();
        const persisted = JSON.parse(raw!) as Array<Record<string, unknown>>;
        const restored = persisted.find((r) => r.name === "AlphaRenamed");
        expect(restored).toBeDefined();
        expect(restored).toMatchObject({
          name: "AlphaRenamed",
          subSort: "bytes_desc",
          minMb: "",
          minRows: "",
          subUrlQuery: "",
        });
        // Bravo's untouched definition is preserved alongside.
        const bravo = persisted.find((r) => r.name === "Bravo");
        expect(bravo).toMatchObject({
          name: "Bravo",
          subSort: "rows_desc",
        });
      });
    } finally {
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #937: undoing a per-op Cancel of a queued sharedPref pin op re-queues the retry AND keeps the chip's local pinned state at its pre-cancel value", async () => {
    // Pins the sharedPref branch of restoreCancelledSyncOps.
    // Pin/hide are non-optimistic locally (the chip's pinned/hidden
    // flag only flips on server success) so the regression target
    // here is twofold: Undo must re-queue the op AND leave the
    // chip's local pinned state untouched (i.e. still showing the
    // Pin button, not Unpin) — a future tweak that accidentally
    // mutated savedViews from the snapshot would silently flip the
    // chip on Undo even though no server confirmation ever arrived.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Seed a personal chip (so the dialog's Save button isn't
    // disabled by an empty personal list along peripheral code
    // paths) plus an unpinned shared chip we'll click Pin on.
    const seeded: Array<Record<string, unknown>> = [
      { name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "user" },
      { name: "Pinnable", subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org", pinned: false, authorUserId: 2, authorName: "Other" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );
    // Org-admin role unlocks the per-chip Pin button on shared chips.
    mockedRoles.push("org_admin");

    // Permanently failing per-chip pinned-pref PUT — the failure
    // surfaces via noteSyncFailure and queues a sharedPref op that
    // the backoff retry keeps replaying against the same 500.
    sharedPrefHandler = async () =>
      new Response(JSON.stringify({ error: "boom" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));

    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Click the chip's Pin button — the failing PUT queues a
      // `sharedPref:Pinnable:p` op via sharedPrefMut.onError.
      await user.click(
        await screen.findByTestId("button-pin-saved-view-Pinnable"),
      );
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "1");

      // Cancel the queued sharedPref op via the popover.
      await user.click(
        await screen.findByTestId("button-show-pending-saved-views-sync-ops"),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-sharedPref:Pinnable:p",
        ),
      );

      // Sanity: queue clears, chip's pin state didn't flip
      // (sharedPref is non-optimistic on cancel as well).
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      expect(
        screen.getByTestId("button-pin-saved-view-Pinnable"),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("button-unpin-saved-view-Pinnable"),
      ).not.toBeInTheDocument();
      const chipBeforeUndo = screen.getByTestId("chip-saved-view-Pinnable");
      expect(chipBeforeUndo).toHaveAttribute("data-pinned", "0");

      const cancelToastCall = toastSpy.mock.calls.find(
        ([arg]: [{ title?: string } | undefined]) =>
          arg?.title === "Pending change discarded",
      );
      expect(cancelToastCall).toBeDefined();
      const cancelToastOpts = cancelToastCall![0] as { action?: ReactNode };

      const ToastPrimitives = await import("@radix-ui/react-toast");
      const action = render(
        <ToastPrimitives.Provider>
          <ToastPrimitives.Root open>
            {cancelToastOpts.action as ReactElement}
          </ToastPrimitives.Root>
          <ToastPrimitives.Viewport />
        </ToastPrimitives.Provider>,
      );
      const undoBtn = action.getByTestId(
        "button-undo-cancel-pending-sync-op-sharedPref:Pinnable:p",
      );
      expect(undoBtn.textContent ?? "").toMatch(/Undo/);
      await user.click(undoBtn);
      action.unmount();

      // Re-queued: the indicator returns with count 1.
      const restoredIndicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(restoredIndicator).toHaveAttribute("data-pending-count", "1");

      // Hard regression assertion: the chip's local pinned state
      // is still at its pre-cancel value — the Pin button is
      // present (not Unpin) and data-pinned is still "0". A
      // future tweak that wrongly flipped local state from the
      // sharedPref snapshot on Undo would fail here even though
      // the queue indicator looked fine.
      expect(
        screen.getByTestId("button-pin-saved-view-Pinnable"),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("button-unpin-saved-view-Pinnable"),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId("chip-saved-view-Pinnable")).toHaveAttribute(
        "data-pinned",
        "0",
      );
    } finally {
      mockedRoles.length = 0;
      sharedPrefHandler = null;
      confirmSpy.mockRestore();
      toastSpy.mockReset();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });


  it("Task #373: cancelling a queued op + immediately re-saving the same view does not silently swallow the fresh failure", async () => {
    // Race the reviewer flagged: admin cancels op A (which adds a
    // suppression marker for the op id), then re-saves the same view
    // as op B. If B's POST fails before A's eventual onError lands,
    // the marker would be consumed by B's onError and the queued
    // retry of B would be lost. Hardening: each fresh dispatch of a
    // mutation clears any stale marker for its id.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // First save will fail; we'll cancel that op. Second save
    // (re-save of the same view name) will also fail and *must* end
    // up queued — that's the suppression-marker-cleared invariant.
    savedViewsPostFailures = 2;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Save A.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameA = await screen.findByTestId("input-saved-view-name");
      await user.type(nameA, "RaceView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await screen.findByTestId("status-saved-views-sync-failed");

      // Cancel A — adds the suppression marker for upsert:RaceView|user.
      await user.click(
        await screen.findByTestId(
          "button-show-pending-saved-views-sync-ops",
        ),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-upsert:RaceView|user",
        ),
      );

      // Wait for the queue + chip to clear so we know cancellation
      // committed before we re-save.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      await waitFor(() => {
        expect(
          screen.queryByTestId("chip-saved-view-RaceView"),
        ).not.toBeInTheDocument();
      });

      // Save B — same view name, fresh intent. Mutation dispatch
      // should clear the cancellation marker for this id, so when
      // the POST fails, noteSyncFailure must observe it normally.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameB = await screen.findByTestId("input-saved-view-name");
      await user.clear(nameB);
      await user.type(nameB, "RaceView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Indicator and optimistic chip both come back — B's failure
      // was NOT swallowed.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveAttribute("data-pending-count", "1");
      expect(
        screen.getByTestId("chip-saved-view-RaceView"),
      ).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #373: cancelling while a sync POST is mid-flight discards the change without letting the eventual onError silently re-queue it", async () => {
    // The race `cancelledOpKeysRef` was specifically introduced for:
    // an admin opens the Details popover and clicks Cancel while the
    // queued op's HTTP request is STILL in flight. The request can't
    // be aborted, so its eventual onError will fire AFTER cancelSyncOp
    // — and without the suppression marker, noteSyncFailure would
    // silently re-queue the op the admin just discarded (and re-arm
    // the indicator + chip). Sister tests above cover the simpler
    // case where the request has already failed and is sitting in the
    // queue waiting for the next backoff; this one pins the marker's
    // role in the actual mid-flight race.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two armed failures: the initial save fails to seed the queue +
    // surface the indicator, then the in-flight retry the test
    // cancels mid-flight ALSO fails so noteSyncFailure actually gets
    // the chance to fire after Cancel. Without the second failure
    // the in-flight POST would succeed and the suppression-marker
    // branch this test exists to pin would never run.
    savedViewsPostFailures = 2;
    // Stretch every saved-views POST so Cancel can land squarely
    // inside the in-flight window for the second (retry) POST.
    // Without the delay the POST resolves before the click events
    // fire and the race we're trying to pin doesn't actually happen.
    savedViewsPostDelayMs = 400;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      const { authFetch } = await import("@/lib/authFetch");
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Save a view; first POST sleeps for the configured delay then
      // 500s, so by the time the indicator surfaces the queue is
      // armed with a single upsert op for InFlightCancelView.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "InFlightCancelView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await screen.findByTestId("status-saved-views-sync-failed");
      expect(
        screen.getByTestId("chip-saved-view-InFlightCancelView"),
      ).toBeInTheDocument();

      // Snapshot how many saved-views POSTs landed before we kick off
      // the retry — Retry now will dispatch one more, and we need to
      // know it actually went out (and is still in flight) before
      // clicking Cancel.
      const countSavedViewPosts = () =>
        (
          authFetch as unknown as {
            mock: { calls: Array<[string, RequestInit?]> };
          }
        ).mock.calls.filter(([url, init]) => {
          const method = (init?.method ?? "GET").toUpperCase();
          return (
            method === "POST" &&
            url.includes("/public-api/webhooks/saved-views") &&
            !url.includes("/events") &&
            !url.includes("/shared-prefs") &&
            !url.includes("/default-view")
          );
        }).length;
      const postsBeforeRetry = countSavedViewPosts();

      // Fire a manual Retry now so the second POST goes in flight
      // immediately (the auto-backoff timer for attempts=0 would
      // otherwise wait 4 s, far longer than the in-flight window we
      // care about here).
      await user.click(
        await screen.findByTestId("button-retry-saved-views-sync-now"),
      );

      // Wait for the second POST to be observed in flight, but not
      // yet settled — this is the precise window the cancellation
      // marker exists for.
      await waitFor(() => {
        expect(countSavedViewPosts()).toBe(postsBeforeRetry + 1);
      });

      // Sanity check: the indicator is still rendering the queued op
      // (the in-flight retry POST hasn't drained the queue yet
      // because the mutation hasn't settled either way).
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toHaveAttribute("data-pending-count", "1");

      // Cancel during the in-flight window. cancelSyncOp adds the
      // suppression marker for upsert:InFlightCancelView|user,
      // removes the op from pendingSyncOps, and rolls back the
      // optimistic chip — all while the retry's POST is still mid-
      // flight, racing toward its onError handler.
      await user.click(
        await screen.findByTestId(
          "button-show-pending-saved-views-sync-ops",
        ),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-upsert:InFlightCancelView|user",
        ),
      );
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      // Indicator clears immediately on Cancel.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      // Optimistic chip is rolled back — the per-row merge prefers
      // the server's authoritative (empty) saved-views list once the
      // __optimistic flag is gone.
      await waitFor(() => {
        expect(
          screen.queryByTestId("chip-saved-view-InFlightCancelView"),
        ).not.toBeInTheDocument();
      });

      // Let the in-flight POST settle as a 500. With the suppression
      // marker in place, noteSyncFailure must observe the
      // cancellation and bail out instead of re-arming the queue.
      // The mock decrements `savedViewsPostFailures` only after the
      // in-flight delay elapses and the 500 response is built, so
      // polling it down to 0 is a deterministic signal that the
      // retry POST has fully landed in the mutation's onError —
      // sturdier than a fixed setTimeout and immune to slower CI
      // hosts stretching the 400 ms in-flight window.
      await waitFor(() => {
        expect(savedViewsPostFailures).toBe(0);
      });

      // The indicator and chip remain absent — `noteSyncFailure` did
      // NOT silently re-queue the cancelled op, which is the whole
      // reason `cancelledOpKeysRef` exists. Use waitFor on both so
      // any tail microtask churn from the just-settled mutation has
      // a chance to flush before we re-assert.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });
      await waitFor(() => {
        expect(
          screen.queryByTestId("chip-saved-view-InFlightCancelView"),
        ).not.toBeInTheDocument();
      });
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #401 / #458: arming two failures + clicking Retry now flags the in-flight retry on the popover row(s) for the duration of the round-trip(s) — see the Task #458 test below for the parallel-same-type assertion", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two armed failures so back-to-back saves both queue. Two more
    // so the retries fired by clicking "Retry now" also fail and the
    // queue stays armed long enough to assert on the in-flight UI
    // before the indicator clears.
    savedViewsPostFailures = 4;
    // Stretch each POST so the in-flight window is wide enough to
    // open the Details popover and observe the badge before the
    // round-trips settle. Without this, the mock would resolve
    // before React renders the in-flight state and we'd never see
    // the badge.
    savedViewsPostDelayMs = 400;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Queue first op.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const name1 = await screen.findByTestId("input-saved-view-name");
      await user.type(name1, "AlphaView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Queue second op.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const name2 = await screen.findByTestId("input-saved-view-name");
      await user.clear(name2);
      await user.type(name2, "BetaView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Both ops in the queue, indicator surfaced.
      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "2");
      });

      const detailsBtn = await screen.findByTestId(
        "button-show-pending-saved-views-sync-ops",
      );

      // Sanity: at rest (between backoff ticks, no retry firing yet),
      // neither row carries the in-flight badge.
      await user.click(detailsBtn);
      const restingList = await screen.findByTestId(
        "list-pending-saved-views-sync-ops",
      );
      const restingRows = within(restingList).getAllByRole("listitem");
      expect(restingRows).toHaveLength(2);
      for (const row of restingRows) {
        expect(row).toHaveAttribute("data-in-flight", "0");
      }
      // Task #457: a resting row's Cancel button shows the plain
      // "Cancel" label (no "after current attempt" suffix), since
      // there's no in-flight HTTP request to disambiguate against.
      for (const row of restingRows) {
        const cancelBtn = within(row).getByTestId(
          /^button-cancel-pending-sync-op-/,
        );
        expect(cancelBtn).toHaveTextContent(/^Cancel$/);
      }
      // No in-flight badges at rest either.
      expect(
        screen.queryByTestId(
          "badge-pending-sync-op-in-flight-upsert:AlphaView|user",
        ),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByTestId(
          "badge-pending-sync-op-in-flight-upsert:BetaView|user",
        ),
      ).not.toBeInTheDocument();

      // Fire both queued upserts in parallel via Retry now. Clicking
      // the trigger (which lives outside the popover) also closes the
      // popover, so we re-open it below before asserting the in-
      // flight UI. Task #458 made the queue runner track in-flight
      // op ids itself, so back-to-back same-type dispatches both
      // light up; the dedicated #458 test below pins that contract.
      // This test just sanity-checks that the in-flight badge surfaces
      // at all on the freshly-dispatched row before the round-trip
      // settles.
      const retryNowBtn = await screen.findByTestId(
        "button-retry-saved-views-sync-now",
      );
      await user.click(retryNowBtn);
      // Re-open the Details popover so the per-op rows render again.
      await user.click(detailsBtn);

      // The in-flight badge appears on the row whose op is currently
      // being processed by the mutation. The 400ms POST delay above
      // keeps this state on screen long enough for findByTestId to
      // catch it before the round-trip settles.
      const inFlightBadge = await screen.findByTestId(
        "badge-pending-sync-op-in-flight-upsert:BetaView|user",
      );
      expect(inFlightBadge).toHaveTextContent(/Retrying now/i);

      // Task #457 + #458: with the queue runner now tracking
      // in-flight op ids itself (Task #458), BOTH parallel same-type
      // dispatches light up — so the Task #457 "Cancel after current
      // attempt" relabel is expected on each in-flight row's Cancel
      // button. There is no longer a resting row in this scenario;
      // the dedicated assertion that an out-of-flight row keeps the
      // plain "Cancel" label is exercised by other Task #457 tests
      // that arm a single-row queue. Behaviour and testids are
      // unchanged.
      const inFlightList = screen.getByTestId(
        "list-pending-saved-views-sync-ops",
      );
      const inFlightRowsAll = within(inFlightList)
        .getAllByRole("listitem")
        .filter((r) => r.getAttribute("data-in-flight") === "1");
      expect(inFlightRowsAll).toHaveLength(2);
      const inFlightCancelBtnBeta = within(
        inFlightRowsAll.find(
          (r) =>
            r.getAttribute("data-testid") ===
            "row-pending-sync-op-upsert:BetaView|user",
        )!,
      ).getByTestId("button-cancel-pending-sync-op-upsert:BetaView|user");
      expect(inFlightCancelBtnBeta).toHaveTextContent(
        /^Cancel after current attempt$/,
      );
      const inFlightCancelBtnAlpha = within(
        inFlightRowsAll.find(
          (r) =>
            r.getAttribute("data-testid") ===
            "row-pending-sync-op-upsert:AlphaView|user",
        )!,
      ).getByTestId("button-cancel-pending-sync-op-upsert:AlphaView|user");
      expect(inFlightCancelBtnAlpha).toHaveTextContent(
        /^Cancel after current attempt$/,
      );


      // Wait for the retries to settle (both fail again) so the
      // afterEach teardown runs against a quiescent component.
      await waitFor(
        () => {
          expect(retryNowBtn).toBeEnabled();
        },
        { timeout: 2000 },
      );
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #458: when Retry now fires two same-type ops in parallel, BOTH rows carry the in-flight badge for the duration of the parallel POSTs (not just the latest dispatch)", async () => {
    // Companion to the Task #401 test above. That test proved the
    // popover surfaces the in-flight row at all; this one pins the
    // fix from #458 — when two ops of the SAME type fire in parallel
    // (e.g. two stuck upserts dispatched back-to-back by the Retry-
    // now click), the per-hook `.variables` only tracks the latest
    // call, so the previous behaviour lit up only the latest row's
    // badge and misled admins about which round-trip was actually
    // live. The fix tracks in-flight op ids in the queue runner
    // itself, so BOTH rows light up while their respective POSTs
    // are inflight.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    window.history.replaceState(null, "", "/?subSort=bytes_desc");
    // Two armed failures so the initial saves both queue, plus two
    // more for the Retry-now retries. The retries will also fail so
    // the queue stays armed long enough to assert on the in-flight
    // UI before the indicator clears.
    savedViewsPostFailures = 4;
    // Stretch each POST so both retry round-trips are simultaneously
    // in flight long enough for findByTestId to observe both badges
    // before either settles.
    savedViewsPostDelayMs = 400;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Queue first op.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const name1 = await screen.findByTestId("input-saved-view-name");
      await user.type(name1, "AlphaView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      // Queue second op (same type — upsert — different chip).
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const name2 = await screen.findByTestId("input-saved-view-name");
      await user.clear(name2);
      await user.type(name2, "BetaView");
      await user.click(await screen.findByTestId("button-saved-view-confirm"));

      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-sync-failed"),
        ).toHaveAttribute("data-pending-count", "2");
      });

      const detailsBtn = await screen.findByTestId(
        "button-show-pending-saved-views-sync-ops",
      );

      // Fire both queued upserts in parallel via Retry now, then
      // re-open the popover (the trigger click closes it).
      const retryNowBtn = await screen.findByTestId(
        "button-retry-saved-views-sync-now",
      );
      await user.click(retryNowBtn);
      await user.click(detailsBtn);

      // The fix: BOTH rows carry the in-flight badge during the
      // parallel POSTs. Pre-#458 only the latest dispatch (Beta)
      // would show the badge.
      await screen.findByTestId(
        "badge-pending-sync-op-in-flight-upsert:AlphaView|user",
      );
      await screen.findByTestId(
        "badge-pending-sync-op-in-flight-upsert:BetaView|user",
      );

      // Mirror the assertion via the row-level data attribute so a
      // future refactor of the badge testid still trips the test if
      // the in-flight set silently drops one of the parallel rows.
      const inFlightList = screen.getByTestId(
        "list-pending-saved-views-sync-ops",
      );
      const inFlightRows = within(inFlightList)
        .getAllByRole("listitem")
        .filter((r) => r.getAttribute("data-in-flight") === "1");
      expect(inFlightRows).toHaveLength(2);
      const inFlightIds = inFlightRows
        .map((r) => r.getAttribute("data-testid"))
        .sort();
      expect(inFlightIds).toEqual([
        "row-pending-sync-op-upsert:AlphaView|user",
        "row-pending-sync-op-upsert:BetaView|user",
      ]);

      // Wait for the retries to settle (both fail again) so the
      // afterEach teardown runs against a quiescent component, and
      // confirm the in-flight badges clear once the round-trips
      // finish — i.e. the per-call onSettled cleanup actually fires
      // and we don't leak stuck markers on the queued ops.
      await waitFor(
        () => {
          expect(retryNowBtn).toBeEnabled();
        },
        { timeout: 2000 },
      );
      await waitFor(() => {
        const settledList = screen.getByTestId(
          "list-pending-saved-views-sync-ops",
        );
        const stillInFlight = within(settledList)
          .getAllByRole("listitem")
          .filter((r) => r.getAttribute("data-in-flight") === "1");
        expect(stillInFlight).toHaveLength(0);
      });
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("hides the staleness warning when the tick is well within the interval", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 10 * 60_000).toISOString(), // 10 min ago, well under 60 min threshold
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
    };

    renderPage();

    // Wait for the card to render the relative-time line, then assert no warning row.
    await screen.findByTestId("text-retention-last-purge-relative");
    expect(screen.queryByTestId("text-retention-stale-warning")).not.toBeInTheDocument();
  });

  // ── Task #315: Recent shared-view changes audit panel ─────────────
  // The panel pulls the includeSelf=1 history feed, renders one row
  // per event (newest first), shows an "Apply" button on `updated`
  // events whose shared chip is still hydrated, exposes a "Load
  // older" cursor button, and surfaces error/empty states. These
  // tests use the shared mock fixtures defined at the top of the
  // file to drive the page through the relevant states without
  // touching the real backend.
  const baseRetention = (): RetentionStats => ({
    ...baseRetentionStats,
    retentionDays: 30,
    lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
    lastPurgeCleared: 0,
    purgeIntervalMs: 30 * 60_000,
    purgedCount: 0,
    totalDeliveries: 0,
  });

  it("Task #315: empty state — explains the panel will populate when teammates make changes", async () => {
    retentionStats = baseRetention();
    renderPage();
    expect(
      await screen.findByTestId("text-shared-view-history-empty"),
    ).toHaveTextContent(/teammates edit or delete a shared view/i);
    // No rows, no "Load older" button.
    expect(screen.queryByTestId("list-shared-view-history")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("button-shared-view-history-load-older"),
    ).not.toBeInTheDocument();
  });

  it("Task #315: renders rows newest-first with action badge, view name, actor, and relative time", async () => {
    retentionStats = baseRetention();
    sharedViewEventsHead = {
      events: [
        {
          id: 12, actorUserId: 9, actorName: "Alex Author",
          viewName: "Storage rollup", action: "updated",
          createdAt: new Date(NOW - 3 * 60_000).toISOString(), // 3 min ago
        },
        {
          // actorName is null AND the actor is the current admin
          // (id 1 in the AuthContext mock) → the row should fall
          // back to "You" rather than printing the literal name.
          id: 11, actorUserId: 1, actorName: null,
          viewName: "Failed only", action: "deleted",
          createdAt: new Date(NOW - 2 * 60 * 60_000).toISOString(), // 2 hours
        },
        {
          id: 10, actorUserId: 9, actorName: null,
          viewName: "Old view", action: "updated",
          createdAt: new Date(NOW - 36 * 60 * 60_000).toISOString(), // 1 day
        },
      ],
      nextCursor: 12,
      oldestId: 10,
    };
    renderPage();

    const list = await screen.findByTestId("list-shared-view-history");
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "row-shared-view-history-12",
      "row-shared-view-history-11",
      "row-shared-view-history-10",
    ]);

    expect(screen.getByTestId("badge-shared-view-history-action-12")).toHaveTextContent("Updated");
    expect(screen.getByTestId("badge-shared-view-history-action-11")).toHaveTextContent("Deleted");

    expect(screen.getByTestId("text-shared-view-history-name-12")).toHaveTextContent("Storage rollup");
    expect(screen.getByTestId("text-shared-view-history-when-12")).toHaveTextContent("3 minutes ago");
    expect(screen.getByTestId("text-shared-view-history-when-11")).toHaveTextContent("2 hours ago");
    expect(screen.getByTestId("text-shared-view-history-when-10")).toHaveTextContent("1 day ago");

    // Actor display: known name, fallback to "You" for self, fallback
    // to "Another admin" when name+self both unknown.
    expect(rows[0]).toHaveTextContent(/by Alex Author/);
    expect(rows[1]).toHaveTextContent(/by You/);
    expect(rows[2]).toHaveTextContent(/by Another admin/);
  });

  it("Task #315: 'updated' rows expose an Apply button only when the matching shared chip is hydrated", async () => {
    retentionStats = baseRetention();
    // The page's saved-views query returns the shared chip for view
    // "Big writes" but NOT for "Ghost view". So the first event's
    // Apply button should be active and the second's should render
    // disabled with an explanatory tooltip.
    sharedViewsRows = [
      {
        name: "Big writes",
        scope: "org",
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "",
        authorUserId: 9,
        authorName: "Alex Author",
        pinned: false,
        hidden: false,
        updatedAt: new Date(NOW - 60_000).toISOString(),
      },
    ];
    sharedViewEventsHead = {
      events: [
        {
          id: 31, actorUserId: 9, actorName: "Alex Author",
          viewName: "Big writes", action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
        },
        {
          id: 30, actorUserId: 9, actorName: "Alex Author",
          viewName: "Ghost view", action: "updated",
          createdAt: new Date(NOW - 90_000).toISOString(),
        },
        {
          // Deleted rows never get an Apply button regardless of
          // chip hydration — apply-by-name on a deleted chip would
          // be a no-op, and showing the button would be misleading.
          id: 29, actorUserId: 9, actorName: "Alex Author",
          viewName: "Big writes", action: "deleted",
          createdAt: new Date(NOW - 120_000).toISOString(),
        },
      ],
      nextCursor: 31,
      oldestId: 29,
    };

    renderPage();

    // Apply available for hydrated chip.
    expect(
      await screen.findByTestId("button-shared-view-history-apply-31"),
    ).toBeEnabled();
    // Apply rendered but disabled with the "no longer available"
    // tooltip when the chip is gone.
    const ghostBtn = screen.getByTestId("button-shared-view-history-apply-30-disabled");
    expect(ghostBtn).toBeDisabled();
    expect(ghostBtn).toHaveAttribute("title", "This shared view is no longer available.");
    // Deleted row has no Apply button at all.
    expect(
      screen.queryByTestId("button-shared-view-history-apply-29"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("button-shared-view-history-apply-29-disabled"),
    ).not.toBeInTheDocument();
  });

  it("Task #315: 'Load older' fetches the next page via beforeId cursor and merges newest-first", async () => {
    retentionStats = baseRetention();
    // Head page is exactly HISTORY_PAGE_SIZE rows so historyHasMoreOlder
    // stays true. Use trivial sequential ids so we can predict the
    // cursor the panel will send.
    const headEvents: SharedViewEventDTO[] = [];
    for (let i = 0; i < 50; i++) {
      const id = 200 - i; // 200, 199, …, 151
      headEvents.push({
        id, actorUserId: 9, actorName: "Alex Author",
        viewName: `View ${id}`, action: "updated",
        createdAt: new Date(NOW - i * 60_000).toISOString(),
      });
    }
    sharedViewEventsHead = { events: headEvents, nextCursor: 200, oldestId: 151 };
    // The panel paginates by passing the lowest id it currently
    // shows (151) as `beforeId`. Stage a short older page so the
    // "Load older" button vanishes after the second page.
    sharedViewEventsOlder["151"] = {
      events: [
        {
          id: 150, actorUserId: 9, actorName: "Alex Author",
          viewName: "Older view A", action: "updated",
          createdAt: new Date(NOW - 51 * 60_000).toISOString(),
        },
        {
          id: 149, actorUserId: 9, actorName: "Alex Author",
          viewName: "Older view B", action: "deleted",
          createdAt: new Date(NOW - 52 * 60_000).toISOString(),
        },
      ],
      nextCursor: 151,
      oldestId: 149,
    };

    // Keep fake timers (with shouldAdvanceTime: true so the
    // react-query microtasks still run) — switching to real timers
    // here breaks react-query's internal scheduling and leaves the
    // history query pinned in isLoading. fireEvent works fine with
    // fake timers, which is all this test needs.
    renderPage();

    // First wait for the panel to hydrate the head page so the
    // newest row is in the DOM — only then is the load-older button
    // eligible to render.
    await screen.findByTestId("row-shared-view-history-200");
    const loadOlder = await screen.findByTestId("button-shared-view-history-load-older");
    fireEvent.click(loadOlder);

    // Both older rows now appended at the bottom of the list.
    await screen.findByTestId("row-shared-view-history-150");
    expect(screen.getByTestId("row-shared-view-history-149")).toBeInTheDocument();
    // Newest still at the top.
    const list = screen.getByTestId("list-shared-view-history");
    const ids = within(list)
      .getAllByRole("listitem")
      .map((el) => Number(el.getAttribute("data-testid")?.replace("row-shared-view-history-", "")));
    expect(ids[0]).toBe(200);
    expect(ids[ids.length - 1]).toBe(149);
    // Older page was short of the cap so the button has retired.
    expect(
      screen.queryByTestId("button-shared-view-history-load-older"),
    ).not.toBeInTheDocument();
  });

  it("Task #315: surfaces an error when the history endpoint 500s", async () => {
    retentionStats = baseRetention();
    sharedViewEventsHeadShouldFail = true;
    renderPage();
    const err = await screen.findByTestId("text-shared-view-history-error");
    expect(err).toHaveTextContent(/Couldn't load recent changes/);
    // Error rendered in the empty list — no rows attempted.
    expect(screen.queryByTestId("list-shared-view-history")).not.toBeInTheDocument();
  });

  // ── Task #433: prior-snapshot before/after on each audit row ──────
  // Task #359 added a per-row filter summary that only printed POST
  // values; Task #433 layers in the previous snapshot (when one is in
  // scope for the same view) so the changed fields render
  // "old → new" inline. Unchanged fields stay as a single token so the
  // line stays readable when only one knob moved. Rows that have no
  // prior snapshot in scope (the oldest event for that view, or the
  // only one) keep the pre-#433 single-value render.
  it("Task #433: changed fields render before/after, unchanged fields stay compact", async () => {
    retentionStats = baseRetention();
    // Two events for the SAME view, newest-first. The newer row
    // changed minMb (10 → 25) and sort (default → bytes_desc) but
    // left minRows and subUrlQuery alone, so the summary should
    // strike-through the prior values for sort + minMb only and
    // print the other two as plain tokens.
    sharedViewEventsHead = {
      events: [
        {
          id: 42,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "25",
            minRows: "",
            subUrlQuery: "",
          },
        },
        {
          id: 41,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 5 * 60_000).toISOString(),
          snapshot: {
            subSort: null,
            minMb: "10",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 42,
      oldestId: 41,
    };
    renderPage();

    // Newer row carries the diff: sort + minMb changed.
    const newerSummary = await screen.findByTestId(
      "text-shared-view-history-summary-42",
    );
    const sortField = within(newerSummary).getByTestId(
      "text-shared-view-history-field-sort-42",
    );
    expect(sortField).toHaveAttribute("data-changed", "true");
    expect(
      within(sortField).getByTestId(
        "text-shared-view-history-field-sort-42-prior",
      ),
    ).toHaveTextContent("sort: default");
    expect(
      within(sortField).getByTestId(
        "text-shared-view-history-field-sort-42-current",
      ),
    ).toHaveTextContent("sort: bytes_desc");

    const minMbField = within(newerSummary).getByTestId(
      "text-shared-view-history-field-minMb-42",
    );
    expect(minMbField).toHaveAttribute("data-changed", "true");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-history-field-minMb-42-prior",
      ),
    ).toHaveTextContent("≥10 MB");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-history-field-minMb-42-current",
      ),
    ).toHaveTextContent("≥25 MB");

    // Unchanged fields render as a single token (no -prior / -current
    // children) so the row stays readable.
    const minRowsField = within(newerSummary).getByTestId(
      "text-shared-view-history-field-minRows-42",
    );
    expect(minRowsField).not.toHaveAttribute("data-changed");
    expect(minRowsField).toHaveTextContent("any rows");
    expect(
      within(newerSummary).queryByTestId(
        "text-shared-view-history-field-minRows-42-prior",
      ),
    ).not.toBeInTheDocument();
    const urlField = within(newerSummary).getByTestId(
      "text-shared-view-history-field-urlQuery-42",
    );
    expect(urlField).not.toHaveAttribute("data-changed");
    expect(urlField).toHaveTextContent("any url");
  });

  it("Task #433: oldest row for its view has no prior snapshot, so every field renders as a single value", async () => {
    retentionStats = baseRetention();
    // Only one event for "Solo view" — there's no older event for the
    // same view in scope so the panel must NOT invent a "→" diff.
    // Every field renders as a plain token. (A second, unrelated
    // event for a different view is included to prove the priors are
    // matched per view name, not just by adjacency.)
    sharedViewEventsHead = {
      events: [
        {
          id: 91,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Solo view",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "5",
            minRows: "",
            subUrlQuery: "errors",
          },
        },
        {
          id: 90,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Other view",
          action: "updated",
          createdAt: new Date(NOW - 2 * 60_000).toISOString(),
          snapshot: {
            subSort: null,
            minMb: "",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 91,
      oldestId: 90,
    };
    renderPage();

    const summary = await screen.findByTestId(
      "text-shared-view-history-summary-91",
    );
    // None of the fields carry the changed marker.
    for (const key of ["sort", "minMb", "minRows", "urlQuery"]) {
      const span = within(summary).getByTestId(
        `text-shared-view-history-field-${key}-91`,
      );
      expect(span).not.toHaveAttribute("data-changed");
      expect(
        within(summary).queryByTestId(
          `text-shared-view-history-field-${key}-91-prior`,
        ),
      ).not.toBeInTheDocument();
    }
    // The full set of POST values renders verbatim.
    expect(summary).toHaveTextContent("sort: bytes_desc");
    expect(summary).toHaveTextContent("≥5 MB");
    expect(summary).toHaveTextContent("any rows");
    expect(summary).toHaveTextContent('url~"errors"');
  });

  // Blank ↔ non-blank flips on threshold filters render with a
  // distinct "Added" / "Cleared" pill instead of the neutral arrow.
  // Sort changes still use the arrow (sort has no "no filter"
  // sentinel — "default" is a real sort).
  it("Task #444: a cleared threshold renders with a Cleared pill and a dimmed sentinel", async () => {
    retentionStats = baseRetention();
    sharedViewEventsHead = {
      events: [
        {
          id: 52,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: "rows_desc",
            minMb: "",
            minRows: "",
            subUrlQuery: "",
          },
        },
        {
          id: 51,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 5 * 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "10",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 52,
      oldestId: 51,
    };
    renderPage();

    const summary = await screen.findByTestId(
      "text-shared-view-history-summary-52",
    );
    // minMb: ≥10 MB → any size → Cleared pill, dimmed sentinel.
    const minMbField = within(summary).getByTestId(
      "text-shared-view-history-field-minMb-52",
    );
    expect(minMbField).toHaveAttribute("data-changed", "true");
    expect(minMbField).toHaveAttribute("data-transition", "cleared");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-history-field-minMb-52-prior",
      ),
    ).toHaveTextContent("≥10 MB");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-history-field-minMb-52-current",
      ),
    ).toHaveTextContent("any size");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-history-field-minMb-52-transition",
      ),
    ).toHaveTextContent("Cleared");

    // Sort value-to-value change keeps the arrow rendering, no pill.
    const sortField = within(summary).getByTestId(
      "text-shared-view-history-field-sort-52",
    );
    expect(sortField).toHaveAttribute("data-transition", "changed");
    expect(
      within(sortField).queryByTestId(
        "text-shared-view-history-field-sort-52-transition",
      ),
    ).not.toBeInTheDocument();
  });

  it("Task #444: a newly added filter renders with an Added pill and a dimmed prior sentinel", async () => {
    retentionStats = baseRetention();
    sharedViewEventsHead = {
      events: [
        {
          id: 62,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: null,
            minMb: "",
            minRows: "",
            subUrlQuery: "errors",
          },
        },
        {
          id: 61,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 5 * 60_000).toISOString(),
          snapshot: {
            subSort: null,
            minMb: "",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 62,
      oldestId: 61,
    };
    renderPage();

    const summary = await screen.findByTestId(
      "text-shared-view-history-summary-62",
    );
    const urlField = within(summary).getByTestId(
      "text-shared-view-history-field-urlQuery-62",
    );
    expect(urlField).toHaveAttribute("data-changed", "true");
    expect(urlField).toHaveAttribute("data-transition", "added");
    expect(
      within(urlField).getByTestId(
        "text-shared-view-history-field-urlQuery-62-prior",
      ),
    ).toHaveTextContent("any url");
    expect(
      within(urlField).getByTestId(
        "text-shared-view-history-field-urlQuery-62-current",
      ),
    ).toHaveTextContent('url~"errors"');
    expect(
      within(urlField).getByTestId(
        "text-shared-view-history-field-urlQuery-62-transition",
      ),
    ).toHaveTextContent("Added");
  });

  // ── Task #722: the live realtime toast mirrors the audit-row's
  // added/cleared transition cue. The toast fires off the events
  // poll batch when another admin saves an org-scoped shared view we
  // still have hydrated locally; the local chip is the "prior" and
  // the incoming snapshot is the "current". A blank ↔ non-blank flip
  // must render an "Added"/"Cleared" pill + dimmed sentinel instead
  // of rendering "any size" identically to "≥10 MB".
  it("Task #722: realtime shared-view toast renders a Cleared pill + dimmed sentinel when a teammate clears a threshold", async () => {
    retentionStats = baseRetention();
    // Local hydrated org chip = the toast's "prior". minMb is set.
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([
        {
          name: "Storage rollup",
          subSort: "rows_desc",
          minMb: "10",
          minRows: "",
          subUrlQuery: "",
          scope: "org",
          authorUserId: 2,
          authorName: "Other",
        },
      ]),
    );
    // Incoming event = the "current": same sort, minMb cleared.
    sharedViewEventsToastPoll = {
      events: [
        {
          id: 72,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: "rows_desc",
            minMb: "",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 72,
      oldestId: 72,
    };
    renderPage();

    await waitFor(() => {
      const call = toastSpy.mock.calls.find(
        ([arg]) => (arg as { title?: string })?.title === "Shared view updated",
      );
      expect(call).toBeDefined();
    });
    const arg = toastSpy.mock.calls.find(
      ([a]) => (a as { title?: string })?.title === "Shared view updated",
    )![0] as { description: ReactNode };
    const { getByTestId } = render(arg.description as ReactElement);
    const diff = getByTestId("text-shared-view-toast-diff-72");
    const minMbField = within(diff).getByTestId(
      "text-shared-view-toast-field-minMb-72",
    );
    expect(minMbField).toHaveAttribute("data-changed", "true");
    expect(minMbField).toHaveAttribute("data-transition", "cleared");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-toast-field-minMb-72-prior",
      ),
    ).toHaveTextContent("≥10 MB");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-toast-field-minMb-72-transition",
      ),
    ).toHaveTextContent("Cleared");
    expect(
      within(minMbField).getByTestId(
        "text-shared-view-toast-field-minMb-72-current",
      ),
    ).toHaveTextContent("any size");
  });

  it("Task #722: realtime shared-view toast renders an Added pill + dimmed prior sentinel when a teammate adds a filter", async () => {
    retentionStats = baseRetention();
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([
        {
          name: "Storage rollup",
          subSort: "rows_desc",
          minMb: "",
          minRows: "",
          subUrlQuery: "",
          scope: "org",
          authorUserId: 2,
          authorName: "Other",
        },
      ]),
    );
    sharedViewEventsToastPoll = {
      events: [
        {
          id: 82,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: "rows_desc",
            minMb: "",
            minRows: "",
            subUrlQuery: "errors",
          },
        },
      ],
      nextCursor: 82,
      oldestId: 82,
    };
    renderPage();

    await waitFor(() => {
      const call = toastSpy.mock.calls.find(
        ([arg]) => (arg as { title?: string })?.title === "Shared view updated",
      );
      expect(call).toBeDefined();
    });
    const arg = toastSpy.mock.calls.find(
      ([a]) => (a as { title?: string })?.title === "Shared view updated",
    )![0] as { description: ReactNode };
    const { getByTestId } = render(arg.description as ReactElement);
    const diff = getByTestId("text-shared-view-toast-diff-82");
    const urlField = within(diff).getByTestId(
      "text-shared-view-toast-field-urlQuery-82",
    );
    expect(urlField).toHaveAttribute("data-changed", "true");
    expect(urlField).toHaveAttribute("data-transition", "added");
    expect(
      within(urlField).getByTestId(
        "text-shared-view-toast-field-urlQuery-82-prior",
      ),
    ).toHaveTextContent("any url");
    expect(
      within(urlField).getByTestId(
        "text-shared-view-toast-field-urlQuery-82-transition",
      ),
    ).toHaveTextContent("Added");
    expect(
      within(urlField).getByTestId(
        "text-shared-view-toast-field-urlQuery-82-current",
      ),
    ).toHaveTextContent('url~"errors"');
  });

  // ── Task #445: page-boundary hint on the audit summary line ────────
  // `auditPriorSnapshots` only walks the rows currently in
  // `combinedAuditEvents`, so when the oldest visible event for a
  // given view sits at the bottom of the page its prior snapshot is
  // null even though one almost certainly exists on a deeper page.
  // The "From earlier" pill now flags those boundary rows so admins
  // know to click "Load older" before assuming they're staring at
  // the very first edit. Once the deeper page arrives, the pill goes
  // away and the diff materialises in place.
  it("Task #445: surfaces a 'From earlier' hint when the prior snapshot is missing only because it sits on a deeper page, then clears it after Load older", async () => {
    retentionStats = baseRetention();
    // Build a full HISTORY_PAGE_SIZE (= 50) head page so the
    // historyHasMoreOlder gate stays true on first paint. The first
    // 49 rows all share a single view name ("Routine refresh") so
    // they chain together — every row except the OLDEST "Routine
    // refresh" finds its prior in window, which proves the hint is
    // gated on per-view boundary detection, not blanket "every row
    // when more pages exist". The 50th row (id 151) is the only
    // "Storage rollup" event in the head — its prior lives on the
    // older page that "Load older" will fetch.
    const headEvents: SharedViewEventDTO[] = [];
    for (let i = 0; i < 49; i++) {
      const id = 200 - i; // 200..152
      headEvents.push({
        id,
        actorUserId: 9,
        actorName: "Alex Author",
        viewName: "Routine refresh",
        action: "updated",
        createdAt: new Date(NOW - i * 60_000).toISOString(),
        snapshot: {
          subSort: "bytes_desc",
          minMb: "5",
          minRows: "",
          subUrlQuery: "",
        },
      });
    }
    headEvents.push({
      id: 151,
      actorUserId: 9,
      actorName: "Alex Author",
      viewName: "Storage rollup",
      action: "updated",
      createdAt: new Date(NOW - 49 * 60_000).toISOString(),
      snapshot: {
        subSort: "bytes_desc",
        minMb: "25",
        minRows: "",
        subUrlQuery: "",
      },
    });
    sharedViewEventsHead = { events: headEvents, nextCursor: 200, oldestId: 151 };
    // Deeper page carries the "Storage rollup" prior the boundary
    // row needs to render its diff. Short of HISTORY_PAGE_SIZE so
    // Load older retires after one click.
    sharedViewEventsOlder["151"] = {
      events: [
        {
          id: 100,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 90 * 60_000).toISOString(),
          snapshot: {
            subSort: null,
            minMb: "10",
            minRows: "",
            subUrlQuery: "",
          },
        },
      ],
      nextCursor: 100,
      oldestId: 100,
    };

    renderPage();

    // Boundary row for "Storage rollup" carries the hint; the
    // unchanged-fields render path means minMb has no -prior /
    // -current children before the deeper page lands.
    const hint = await screen.findByTestId(
      "badge-shared-view-history-prior-from-earlier-151",
    );
    expect(hint).toHaveTextContent(/from earlier/i);
    expect(hint.getAttribute("title") ?? "").toMatch(/load older/i);

    const summaryBefore = screen.getByTestId(
      "text-shared-view-history-summary-151",
    );
    const minMbBefore = within(summaryBefore).getByTestId(
      "text-shared-view-history-field-minMb-151",
    );
    expect(minMbBefore).not.toHaveAttribute("data-changed");
    expect(
      within(summaryBefore).queryByTestId(
        "text-shared-view-history-field-minMb-151-prior",
      ),
    ).not.toBeInTheDocument();

    // The newest "Routine refresh" row (id 200) chains to id 199 in
    // window, so its prior is known and the boundary hint must NOT
    // fire — proves the gate is per-view boundary detection rather
    // than "blanket-flag every row whenever more pages exist".
    expect(
      screen.queryByTestId("badge-shared-view-history-prior-from-earlier-200"),
    ).not.toBeInTheDocument();
    const summary200 = screen.getByTestId(
      "text-shared-view-history-summary-200",
    );
    // And because the prior IS known, the unchanged minMb field is
    // collapsed to a plain token (no -prior child) — i.e. the panel
    // diffed against row 199 and found nothing to surface.
    expect(
      within(summary200).queryByTestId(
        "text-shared-view-history-field-minMb-200-prior",
      ),
    ).not.toBeInTheDocument();

    // Click Load older — the deeper "Storage rollup" prior arrives
    // and the boundary hint should retire while the diff lights up.
    fireEvent.click(
      screen.getByTestId("button-shared-view-history-load-older"),
    );
    await screen.findByTestId("row-shared-view-history-100");

    expect(
      screen.queryByTestId("badge-shared-view-history-prior-from-earlier-151"),
    ).not.toBeInTheDocument();
    const minMbAfter = within(
      screen.getByTestId("text-shared-view-history-summary-151"),
    ).getByTestId("text-shared-view-history-field-minMb-151");
    expect(minMbAfter).toHaveAttribute("data-changed", "true");
    expect(
      within(minMbAfter).getByTestId(
        "text-shared-view-history-field-minMb-151-prior",
      ),
    ).toHaveTextContent("≥10 MB");
    expect(
      within(minMbAfter).getByTestId(
        "text-shared-view-history-field-minMb-151-current",
      ),
    ).toHaveTextContent("≥25 MB");
  });

  it("Task #445: does NOT surface the boundary hint when no older history can possibly exist", async () => {
    retentionStats = baseRetention();
    // Single-row head, fewer than HISTORY_PAGE_SIZE — the load-older
    // effect retires the cursor button so historyHasMoreOlder flips
    // to false. The row truly is the first edit for "Solo view" and
    // we must not pretend otherwise.
    sharedViewEventsHead = {
      events: [
        {
          id: 91,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Solo view",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "5",
            minRows: "",
            subUrlQuery: "errors",
          },
        },
      ],
      nextCursor: 91,
      oldestId: 91,
    };

    renderPage();

    await screen.findByTestId("text-shared-view-history-summary-91");
    expect(
      screen.queryByTestId("badge-shared-view-history-prior-from-earlier-91"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("button-shared-view-history-load-older"),
    ).not.toBeInTheDocument();
  });

  // ── Task #950: legacy snapshot-less prior surfaces a distinct hint ─
  // Sister case to the Task #445 boundary hint. When the immediately
  // preceding event for the same view IS in the loaded window but
  // predates per-event snapshots (a pre-#359 legacy row that
  // backfill couldn't recover), `auditPriorSnapshots` returns
  // `prior=null` even though `hasOlderInWindow` is true. Loading
  // older history won't help — the prior is right there but
  // un-diffable. The "Pre-snapshot prior" pill spells that out
  // honestly so admins don't waste a Load older click.
  it("Task #950: surfaces a 'Pre-snapshot prior' hint when the in-window prior predates snapshots and no further pages remain", async () => {
    retentionStats = baseRetention();
    // Two events for the SAME view, head page short of
    // HISTORY_PAGE_SIZE so historyHasMoreOlder flips to false on
    // first paint — we're certain Load older has nothing to give.
    // Newer row carries a snapshot; older row is a legacy event with
    // `snapshot: null`, simulating a pre-#359 write whose live view
    // had already been deleted by the time Task #435 backfill ran.
    sharedViewEventsHead = {
      events: [
        {
          id: 72,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "25",
            minRows: "",
            subUrlQuery: "",
          },
        },
        {
          id: 71,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 5 * 60_000).toISOString(),
          // snapshot deliberately omitted — this is the legacy row.
        },
      ],
      nextCursor: 72,
      oldestId: 71,
    };

    renderPage();

    // The legacy-prior hint fires on the snapshotted row.
    const hint = await screen.findByTestId(
      "badge-shared-view-history-prior-pre-snapshot-72",
    );
    expect(hint).toHaveTextContent(/pre-snapshot prior/i);
    expect(hint.getAttribute("title") ?? "").toMatch(/before per-event snapshots/i);

    // The boundary "From earlier" hint must NOT also fire — the two
    // gates are disjoint and Load older is provably empty here.
    expect(
      screen.queryByTestId(
        "badge-shared-view-history-prior-from-earlier-72",
      ),
    ).not.toBeInTheDocument();

    // Diff fields render their POST values without -prior children
    // (no usable diff possible against a legacy prior).
    const summary = screen.getByTestId("text-shared-view-history-summary-72");
    const minMbField = within(summary).getByTestId(
      "text-shared-view-history-field-minMb-72",
    );
    expect(minMbField).not.toHaveAttribute("data-changed");
    expect(
      within(summary).queryByTestId(
        "text-shared-view-history-field-minMb-72-prior",
      ),
    ).not.toBeInTheDocument();

    // The legacy row itself (id 71) has no snapshot so it doesn't
    // render the summary block at all — neither hint should appear
    // for it.
    expect(
      screen.queryByTestId("text-shared-view-history-summary-71"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId(
        "badge-shared-view-history-prior-pre-snapshot-71",
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId(
        "badge-shared-view-history-prior-from-earlier-71",
      ),
    ).not.toBeInTheDocument();
  });

  it("Task #950: prefers the boundary hint while older pages might still surface a usable prior", async () => {
    retentionStats = baseRetention();
    // Same legacy-prior shape as above, but this time the head page
    // is full (HISTORY_PAGE_SIZE) so historyHasMoreOlder stays true.
    // The legacy hint must STAY OFF (Load older might recover a
    // snapshotted ancestor) and the boundary hint must fire instead.
    // Pad with unrelated rows that chain together so they don't
    // each pick up their own boundary pill — this isolates the
    // assertion to the "Storage rollup" row under test.
    const headEvents: SharedViewEventDTO[] = [];
    for (let i = 0; i < 48; i++) {
      const id = 200 - i; // 200..153
      headEvents.push({
        id,
        actorUserId: 9,
        actorName: "Alex Author",
        viewName: "Routine refresh",
        action: "updated",
        createdAt: new Date(NOW - i * 60_000).toISOString(),
        snapshot: {
          subSort: "bytes_desc",
          minMb: "5",
          minRows: "",
          subUrlQuery: "",
        },
      });
    }
    headEvents.push({
      id: 152,
      actorUserId: 9,
      actorName: "Alex Author",
      viewName: "Storage rollup",
      action: "updated",
      createdAt: new Date(NOW - 48 * 60_000).toISOString(),
      snapshot: {
        subSort: "bytes_desc",
        minMb: "25",
        minRows: "",
        subUrlQuery: "",
      },
    });
    headEvents.push({
      id: 151,
      actorUserId: 9,
      actorName: "Alex Author",
      viewName: "Storage rollup",
      action: "updated",
      createdAt: new Date(NOW - 49 * 60_000).toISOString(),
      // legacy: snapshot omitted on purpose
    });
    sharedViewEventsHead = { events: headEvents, nextCursor: 200, oldestId: 151 };

    renderPage();

    // Boundary hint fires (more pages might exist), legacy hint
    // does not — even though the in-window prior right now is the
    // legacy row 151.
    await screen.findByTestId(
      "badge-shared-view-history-prior-from-earlier-152",
    );
    expect(
      screen.queryByTestId(
        "badge-shared-view-history-prior-pre-snapshot-152",
      ),
    ).not.toBeInTheDocument();
  });

  // Task #439: pin the rendered "Approximated" badge so a layout or
  // CSS regression can't silently drop the amber caveat.
  it("Task #439: back-filled rows render the amber 'Approximated' badge with its tooltip", async () => {
    retentionStats = baseRetention();
    sharedViewEventsHead = {
      events: [
        {
          id: 77,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 5 * 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "10",
            minRows: "",
            subUrlQuery: "",
          },
          snapshotIsBackfilled: true,
        },
      ],
      nextCursor: 77,
      oldestId: 77,
    };

    renderPage();

    await screen.findByTestId("row-shared-view-history-77");
    const badge = screen.getByTestId("badge-shared-view-history-backfilled-77");
    expect(badge).toBeVisible();
    expect(badge).toHaveTextContent("Approximated");
    const title = badge.getAttribute("title") ?? "";
    expect(title).toMatch(/approximated/i);
    expect(title).toMatch(/pre-dates the per-event snapshot/i);
    expect(badge.className).toMatch(/border-amber-300/);
    expect(badge.className).toMatch(/bg-amber-50/);
    expect(badge.className).toMatch(/text-amber-800/);
  });

  it("Task #439: non-backfilled rows do NOT render the 'Approximated' badge", async () => {
    retentionStats = baseRetention();
    sharedViewEventsHead = {
      events: [
        {
          id: 88,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 5 * 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "10",
            minRows: "",
            subUrlQuery: "",
          },
        },
        {
          id: 87,
          actorUserId: 9,
          actorName: "Alex Author",
          viewName: "Storage rollup",
          action: "updated",
          createdAt: new Date(NOW - 6 * 60_000).toISOString(),
          snapshot: {
            subSort: "bytes_desc",
            minMb: "10",
            minRows: "",
            subUrlQuery: "",
          },
          snapshotIsBackfilled: false,
        },
      ],
      nextCursor: 88,
      oldestId: 87,
    };

    renderPage();

    await screen.findByTestId("row-shared-view-history-88");
    await screen.findByTestId("row-shared-view-history-87");
    expect(
      screen.queryByTestId("badge-shared-view-history-backfilled-88"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("badge-shared-view-history-backfilled-87"),
    ).not.toBeInTheDocument();
  });

  it("Task #331: confirms a successful pinned-shared reorder with a toast", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Two pinned shared chips and one personal chip — only the
    // pinned shared block exposes the move-up/down controls we need
    // to flip an order without drag-and-drop in jsdom. Seeded via
    // localStorage so the GET handler (which reads from there) and
    // the local hydration converge on the same list.
    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "user",
      },
      {
        name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgBeta", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );
    pinnedReorderHandler = async (names) =>
      new Response(
        JSON.stringify({
          rows: seededRows.map((r) => {
            if ((r.scope as string | undefined) !== "org") return r;
            const idx = names.indexOf(r.name as string);
            return { ...r, pinned: idx >= 0 };
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const manageBtn = await screen.findByTestId("button-manage-saved-views");
      await user.click(manageBtn);

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      // Pinned shared chips list should be present with OrgAlpha first.
      await within(dialog).findByTestId("block-pinned-shared-views");
      const initialPinnedRows = within(dialog)
        .getAllByTestId(/^row-pinned-shared-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(initialPinnedRows).toEqual([
        "row-pinned-shared-view-OrgAlpha",
        "row-pinned-shared-view-OrgBeta",
      ]);

      // Move OrgBeta up so the order actually changes — otherwise
      // commitManageViews short-circuits the pinned mutation.
      await user.click(
        within(dialog).getByTestId("button-move-up-pinned-shared-OrgBeta"),
      );
      const reorderedPinned = within(dialog)
        .getAllByTestId(/^row-pinned-shared-view-/)
        .map((el) => el.getAttribute("data-testid"));
      expect(reorderedPinned).toEqual([
        "row-pinned-shared-view-OrgBeta",
        "row-pinned-shared-view-OrgAlpha",
      ]);

      toastSpy.mockClear();
      await user.click(within(dialog).getByTestId("button-manage-views-save"));

      // The pinned-reorder PUT lands asynchronously after Save, so wait
      // for the success toast to fire before asserting on the call set.
      await vi.waitFor(() => {
        const titles = toastSpy.mock.calls.map((c) => (c[0] as { title?: string })?.title);
        expect(titles).toContain("Pinned order updated");
      });

      const titles = toastSpy.mock.calls.map((c) => (c[0] as { title?: string })?.title);
      // The personal "Views updated" toast still fires (the dialog
      // owns both flows), but the pinned mention is no longer baked
      // into its description — pinned gets its own confirmation.
      expect(titles).toContain("Views updated");
      const viewsUpdatedCall = toastSpy.mock.calls.find(
        (c) => (c[0] as { title?: string })?.title === "Views updated",
      );
      expect(
        (viewsUpdatedCall?.[0] as { description?: string })?.description,
      ).not.toMatch(/pinned/i);
      expect(titles).not.toContain("Couldn't reorder pinned views");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #331: rolls back the pinned order and toasts an error when the API fails", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // The Save button is disabled when there are no personal chips,
    // so seed at least one even though the failure scenario only
    // exercises the pinned-shared path. Seeded via localStorage so
    // the GET handler (which reads from there) and the local
    // hydration converge on the same list.
    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "user",
      },
      {
        name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgBeta", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );
    // Task #480: shared rows now live in the mock-owned
    // `mockSharedRows` store and are lazily seeded from LS on the
    // first /saved-views access, so the POST replace handler always
    // echoes them back in their authoritative pre-failure pin order
    // — the page's optimistic LS write-through can no longer
    // clobber the rollback even if POST resolves after the failing
    // PUT. No per-test snapshot setup is needed any more.
    pinnedReorderHandler = async () =>
      new Response(JSON.stringify({ error: "boom" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const manageBtn = await screen.findByTestId("button-manage-saved-views");
      await user.click(manageBtn);

      const dialog = await screen.findByTestId("dialog-manage-saved-views");
      await within(dialog).findByTestId("block-pinned-shared-views");

      // Snapshot the localStorage shared-pin order pre-save so we can
      // confirm the rollback restored it after the failed PUT.
      const preSave = JSON.parse(
        window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
      ) as Array<{ name: string; scope?: string }>;
      const preSavePinnedOrder = preSave
        .filter((v) => v.scope === "org")
        .map((v) => v.name);
      expect(preSavePinnedOrder).toEqual(["OrgAlpha", "OrgBeta"]);

      // Task #479: also snapshot the *visible* shared-pin chip order in
      // the on-page chip row so the post-failure assertion has a baseline
      // for the rendered list, not just the LS write-through cache. The
      // chip row lives inside `block-saved-views`; each chip carries its
      // scope on `data-scope` so we can isolate the org-scope (shared)
      // pinned chips and read off the rendered order.
      const readVisibleSharedChipOrder = (): string[] => {
        const block = screen.getByTestId("block-saved-views");
        return within(block)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "org")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      };
      expect(readVisibleSharedChipOrder()).toEqual(["OrgAlpha", "OrgBeta"]);

      await user.click(
        within(dialog).getByTestId("button-move-up-pinned-shared-OrgBeta"),
      );

      toastSpy.mockClear();
      await user.click(within(dialog).getByTestId("button-manage-views-save"));

      await vi.waitFor(() => {
        const titles = toastSpy.mock.calls.map((c) => (c[0] as { title?: string })?.title);
        expect(titles).toContain("Couldn't reorder pinned views");
      });

      // Optimistic shared-pin reorder must have been undone — the
      // persisted snapshot should match the pre-save order again.
      await vi.waitFor(() => {
        const after = JSON.parse(
          window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
        ) as Array<{ name: string; scope?: string }>;
        const afterPinnedOrder = after
          .filter((v) => v.scope === "org")
          .map((v) => v.name);
        expect(afterPinnedOrder).toEqual(["OrgAlpha", "OrgBeta"]);
      });

      // Task #479: the rendered chip row must agree with the LS rollback.
      // Without this assertion a future regression that lets the
      // `savedViews` React state diverge from the LS write-through cache
      // (e.g. a rollback path that mutates the LS mirror but forgets to
      // re-derive `savedViews`) would slip through silently — the
      // user-visible chips would still read the optimistic order
      // ["OrgBeta", "OrgAlpha"] even though the on-disk cache is back to
      // ["OrgAlpha", "OrgBeta"]. Asserting on the chip row's rendered
      // order closes that gap and protects the user-visible behaviour
      // the rollback was added to guarantee.
      await vi.waitFor(() => {
        expect(readVisibleSharedChipOrder()).toEqual(["OrgAlpha", "OrgBeta"]);
      });

      const titles = toastSpy.mock.calls.map((c) => (c[0] as { title?: string })?.title);
      expect(titles).not.toContain("Pinned order updated");
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  // Task #523: sibling of the dialog-driven Task #479 rollback test
  // above — the same `reorderPinnedSharedMut` is also fired from the
  // in-row chip drag-and-drop path (`commitChipRowReorder` in
  // WebhookSubscriptions.tsx ~line 4982 → 10067). That code path
  // optimistically reorders the visible chip row before the PUT
  // resolves, so if the PUT 500s we need the same belt-and-braces
  // guarantee: both the LS write-through cache AND the rendered chip
  // row must roll back to the pre-drag order. Without this test the
  // regression class "LS rolls back but on-screen rerender drifts" is
  // still uncovered for the drag-driven flow even though Task #479
  // closed it for the dialog Save path.
  it("Task #523: rolls back the chip row visibly when an in-row drag's pinned PUT fails", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Seed one personal chip + two pinned shared chips — same shape
    // as the Task #479 dialog-driven case so the rollback contract is
    // exercised end-to-end on identical data, just through the drag
    // path instead of the Manage views dialog.
    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "Mine", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "user",
      },
      {
        name: "OrgAlpha", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
      {
        name: "OrgBeta", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", pinned: true, authorUserId: 2, authorName: "Other",
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );
    pinnedReorderHandler = async () =>
      new Response(JSON.stringify({ error: "boom" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    // The chip's `data-chip-drag-kind="pinned-shared"` gate (and so
    // the whole in-row drag path → commitChipRowReorder → the failing
    // PUT we want to assert on) requires the caller to be an org
    // admin. Same setup the existing Task #331 dialog rollback test
    // (and its #479 visible-chip-row extension) uses to reach the
    // pinned mutation.
    mockedRoles.push("org_admin");

    try {
      vi.useRealTimers();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      // Helper: read just the org-scope (shared) pinned chips from
      // the chip row, in their rendered order. Same shape as the
      // Task #479 helper so the assertions stay byte-comparable
      // across the two rollback tests.
      const readVisibleSharedChipOrder = (): string[] => {
        const root = screen.getByTestId("block-saved-views");
        return within(root)
          .queryAllByTestId(/^chip-saved-view-/)
          .filter((el) => el.getAttribute("data-scope") === "org")
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ?? "",
          );
      };

      // Wait for both shared chips to render so the drag source/target
      // exist before we fire the synthetic drag events.
      await waitFor(() => {
        expect(readVisibleSharedChipOrder()).toEqual(["OrgAlpha", "OrgBeta"]);
      });

      const preDrag = JSON.parse(
        window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
      ) as Array<{ name: string; scope?: string }>;
      const preDragPinnedOrder = preDrag
        .filter((v) => v.scope === "org")
        .map((v) => v.name);
      expect(preDragPinnedOrder).toEqual(["OrgAlpha", "OrgBeta"]);

      const alphaChip = within(block).getByTestId("chip-saved-view-OrgAlpha");
      const betaChip = within(block).getByTestId("chip-saved-view-OrgBeta");
      // Sanity: the pinned-shared chips really are draggable in the
      // pinned-shared bucket — the in-row drag flow we're testing
      // gates on these data attributes (commitChipRowReorder is only
      // reachable via onDrop when `data-chip-drag-kind === "pinned-shared"`).
      expect(betaChip).toHaveAttribute("data-draggable", "1");
      expect(betaChip).toHaveAttribute("data-chip-drag-kind", "pinned-shared");

      const dataTransfer = {
        data: {} as Record<string, string>,
        dropEffect: "none" as string,
        effectAllowed: "none" as string,
        setData(type: string, val: string) { this.data[type] = val; },
        getData(type: string) { return this.data[type] ?? ""; },
        types: [] as string[],
      };
      // Drag OrgBeta in front of OrgAlpha so the optimistic order
      // becomes ["OrgBeta", "OrgAlpha"] before the failing PUT
      // resolves and the rollback fires.
      fireEvent.dragStart(betaChip, { dataTransfer });
      fireEvent.dragOver(alphaChip, { dataTransfer });
      fireEvent.drop(alphaChip, { dataTransfer });
      fireEvent.dragEnd(betaChip, { dataTransfer });

      toastSpy.mockClear();

      // The optimistic reorder should briefly flip the rendered order
      // — observing it confirms the failing PUT really was firing
      // against a mutated chip row and so the rollback assertion
      // below isn't trivially passing on a no-op.
      await waitFor(() => {
        expect(readVisibleSharedChipOrder()).toEqual(["OrgBeta", "OrgAlpha"]);
      });

      await vi.waitFor(() => {
        const titles = toastSpy.mock.calls.map((c) => (c[0] as { title?: string })?.title);
        expect(titles).toContain("Couldn't reorder pinned views");
      });

      // LS write-through cache must roll back to the pre-drag order.
      await vi.waitFor(() => {
        const after = JSON.parse(
          window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
        ) as Array<{ name: string; scope?: string }>;
        const afterPinnedOrder = after
          .filter((v) => v.scope === "org")
          .map((v) => v.name);
        expect(afterPinnedOrder).toEqual(["OrgAlpha", "OrgBeta"]);
      });

      // And the rendered chip row must agree with the LS rollback —
      // this is the user-visible guarantee Task #523 is locking down.
      // Without this assertion a future regression that lets the
      // `savedViews` React state diverge from the LS write-through
      // cache on the drag path (mirror of the dialog-path gap the
      // Task #479 test guards) would slip through silently.
      await vi.waitFor(() => {
        expect(readVisibleSharedChipOrder()).toEqual(["OrgAlpha", "OrgBeta"]);
      });

      const titles = toastSpy.mock.calls.map((c) => (c[0] as { title?: string })?.title);
      expect(titles).not.toContain("Pinned order updated");
    } finally {
      pinnedReorderHandler = null;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  // Task #1424: sibling of the Task #523 pinned-shared in-row drag
  // rollback test above, but for the PERSONAL chip row's in-row drag
  // path (`commitPersonalChipRowReorder` in WebhookSubscriptions.tsx).
  //
  // IMPORTANT divergence from the task's stated premise: the personal
  // path does NOT roll back on a failed in-row drag the way the
  // pinned-shared path does. The two siblings are intentionally
  // different:
  //   - pinned-shared fires `reorderPinnedSharedMut`, whose onError
  //     explicitly restores the pre-drag shared order (Task #331/#523).
  //   - personal fires the wholesale-replace `replaceViewsMut`, whose
  //     onError calls `noteSyncFailure` — it KEEPS the optimistic
  //     reorder visible and queues a backoff retry (Task #301). This
  //     is the same "preserve, no silent rollback" contract that the
  //     dialog-driven Task #337 test already pins for the Manage views
  //     Save flow; this test extends that contract to the in-row drag
  //     entry point, which had no coverage.
  //
  // So the user-visible guarantee being locked down here is the mirror
  // image of Task #523's: when the personal in-row drag's replace POST
  // 500s, the rendered chip row AND the LS write-through cache stay on
  // the optimistic (post-drag) order, and the inline sync-failed
  // indicator surfaces so the admin knows a retry is in flight. A
  // regression that silently rolled the personal row back (losing the
  // admin's reorder) — or dropped the indicator — would fail here.
  //
  // No org-admin role is needed: personal chips have no role gate
  // (the gate lives only in the pinned-shared drag branch).
  it("Task #1424: a failed personal in-row drag preserves the optimistic chip order (no silent rollback) and surfaces the sync-failed indicator", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Three personal (user-scope) chips — same seed shape as the
    // Task #303 personal-drag happy path so the only thing varied is
    // the server response to the replace POST.
    const seeded = [
      { name: "Alpha", subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Bravo", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Charlie", subSort: null, minMb: "1", minRows: "", subUrlQuery: "" },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );

    try {
      vi.useRealTimers();
      renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const block = await screen.findByTestId("block-saved-views");

      // Read the personal chip row order as rendered.
      const readVisibleChipOrder = (): string[] =>
        within(screen.getByTestId("block-saved-views"))
          .queryAllByTestId(/^chip-saved-view-/)
          .map(
            (el) =>
              el.getAttribute("data-testid")?.replace("chip-saved-view-", "") ??
              "",
          );

      await waitFor(() => {
        expect(readVisibleChipOrder()).toEqual(["Alpha", "Bravo", "Charlie"]);
      });

      const preDrag = JSON.parse(
        window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
      ) as Array<{ name: string }>;
      expect(preDrag.map((v) => v.name)).toEqual(["Alpha", "Bravo", "Charlie"]);

      const alphaChip = within(block).getByTestId("chip-saved-view-Alpha");
      const charlieChip = within(block).getByTestId("chip-saved-view-Charlie");
      // Sanity: these really are the personal in-row drag chips — the
      // path under test (commitPersonalChipRowReorder) is only reached
      // when the dragged chip carries data-chip-drag-kind="personal".
      expect(alphaChip).toHaveAttribute("data-draggable", "1");
      expect(alphaChip).toHaveAttribute("data-chip-drag-kind", "personal");

      // Arm the next replace POST (the wholesale personal reorder) to
      // 500 BEFORE the drop fires the mutation. This is the transient,
      // retryable failure mode the inline indicator + backoff retry
      // are meant to absorb.
      savedViewsPostFailures = 1;

      const dataTransfer = {
        data: {} as Record<string, string>,
        dropEffect: "none" as string,
        effectAllowed: "none" as string,
        setData(type: string, val: string) { this.data[type] = val; },
        getData(type: string) { return this.data[type] ?? ""; },
        types: [] as string[],
      };
      // Drag Alpha (idx 0) onto Charlie (idx 2) so the optimistic order
      // becomes ["Bravo", "Charlie", "Alpha"] before the failing POST
      // resolves.
      fireEvent.dragStart(alphaChip, { dataTransfer });
      fireEvent.dragOver(charlieChip, { dataTransfer });
      fireEvent.drop(charlieChip, { dataTransfer });
      fireEvent.dragEnd(alphaChip, { dataTransfer });

      // (1) The inline sync-failed indicator surfaces next to the
      // Saved-views label once the replace POST 500s.
      const indicator = await screen.findByTestId(
        "status-saved-views-sync-failed",
      );
      expect(indicator).toHaveTextContent(/pending sync, retrying/i);
      expect(indicator).toHaveAttribute("role", "status");

      // (2) The rendered personal chip row stays on the optimistic
      // (post-drag) order — NO silent rollback to the pre-drag order.
      await waitFor(() => {
        expect(readVisibleChipOrder()).toEqual(["Bravo", "Charlie", "Alpha"]);
      });

      // (3) The LS write-through cache also keeps the optimistic order,
      // so a reload would preserve the admin's reorder while the queued
      // retry catches the server back up.
      const persisted = JSON.parse(
        window.localStorage.getItem("hims.webhookSubs.savedViews") ?? "[]",
      ) as Array<{ name: string }>;
      expect(persisted.map((v) => v.name)).toEqual([
        "Bravo",
        "Charlie",
        "Alpha",
      ]);
    } finally {
      savedViewsPostFailures = 0;
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  // Task #320 — shared-view events retention sub-card. The endpoint is
  // already wired into the authFetch mock above and serves the
  // module-level `sharedViewEventsStats` fixture, so each case just
  // overwrites that fixture before calling renderPage().
  it("Task #320: renders the shared-view events retention stats with relative + absolute timestamps", async () => {
    const lastPurge = new Date(NOW - 5 * 60_000); // 5 minutes ago
    sharedViewEventsStats = {
      retentionDays: 30,
      purgeIntervalMs: 24 * 60 * 60_000,
      lastPurgeAt: lastPurge.toISOString(),
      lastPurgeCleared: 7,
      totalEvents: 42,
      oldestEventAt: new Date(NOW - 3 * 24 * 60 * 60_000).toISOString(),
      processUptimeMs: 5 * 60_000,
    };

    renderPage();

    expect(await screen.findByTestId("text-shared-view-events-retention-days"))
      .toHaveTextContent("30d");
    expect(screen.getByTestId("text-shared-view-events-total"))
      .toHaveTextContent("42");
    expect(screen.getByTestId("text-shared-view-events-last-purge-relative"))
      .toHaveTextContent("5 minutes ago");
    expect(screen.getByTestId("text-shared-view-events-last-purge"))
      .toHaveTextContent(lastPurge.toLocaleString());
    expect(screen.getByTestId("text-shared-view-events-last-cleared"))
      .toHaveTextContent("7");
    // No stall warning when the tick is fresh.
    expect(screen.queryByTestId("text-shared-view-events-stale-warning"))
      .not.toBeInTheDocument();
  });

  it("Task #320: shows 'Not yet run since startup' when no tick has been recorded", async () => {
    sharedViewEventsStats = {
      retentionDays: 30,
      purgeIntervalMs: 24 * 60 * 60_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      totalEvents: 0,
      oldestEventAt: null,
      // Process just started — uptime well under 2× interval, so the
      // no-tick warning should still be suppressed (we expect a tick
      // to land soon enough that complaining now would be noise).
      processUptimeMs: 5_000,
    };

    renderPage();

    // The card prints a placeholder in the Last-prune column…
    expect(await screen.findByTestId("text-shared-view-events-last-purge"))
      .toHaveTextContent("Not yet run since startup");
    // …and the stall banner is correctly suppressed because the
    // server reports the process has only just started.
    expect(screen.queryByTestId("text-shared-view-events-stale-warning"))
      .not.toBeInTheDocument();
  });

  it("Task #426: suppresses the no-tick stall warning when the purge interval is shorter than the 5-minute startup floor, even if uptime exceeds 2× the interval", async () => {
    sharedViewEventsStats = {
      retentionDays: 30,
      // 30 second interval → naive 60 second threshold. With the
      // Task #426 floor in place the effective threshold becomes
      // max(60s, 5min) = 5min, so a 90-second-old replica is *not*
      // far enough along to expect a tick yet.
      purgeIntervalMs: 30_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      totalEvents: 0,
      oldestEventAt: null,
      // 90s of uptime — past 2× the configured interval but well
      // short of any realistic restart + first-tick warmup window.
      // Without the floor the banner would false-fire here, which is
      // the noise this task is fixing.
      processUptimeMs: 90_000,
    };

    renderPage();

    // Wait for the card to render so we know the query has resolved
    // and the useMemo has run, then assert the banner is suppressed.
    expect(await screen.findByTestId("text-shared-view-events-last-purge"))
      .toHaveTextContent("Not yet run since startup");
    expect(screen.queryByTestId("text-shared-view-events-stale-warning"))
      .not.toBeInTheDocument();
  });

  it("Task #366: shows the no-tick stall warning once the API replica has been up longer than 2× the purge interval", async () => {
    sharedViewEventsStats = {
      retentionDays: 30,
      // 30 minute interval → 60 minute threshold.
      purgeIntervalMs: 30 * 60_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      totalEvents: 0,
      oldestEventAt: null,
      // 2 hours of uptime is well past the threshold — the banner
      // should fire even though `performance.now()` (the previous
      // gate) is effectively zero in JSDOM. This is the regression
      // the task is fixing: an admin opening the page right after a
      // server restart used to never see this warning because the
      // browser timer reset on every navigation.
      processUptimeMs: 2 * 60 * 60_000,
    };

    renderPage();

    const warning = await screen.findByTestId(
      "text-shared-view-events-stale-warning",
    );
    expect(warning).toHaveTextContent(
      /shared-view events purger hasn't run since startup/i,
    );
    expect(warning).toHaveAttribute("role", "status");
  });

  it("Task #490: shared-view events card shows the projected fire-at hint while the no-tick banner is suppressed", async () => {
    // Pin the wall clock so the projected fire-at timestamp is
    // deterministic. The hint reads:
    //   `Date.now() - processUptimeMs + max(2 * interval, 5 min)`
    // …so freezing both ends of that subtraction lets us match the
    // exact toLocaleString() value the component renders.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));

    const uptimeMs = 90_000; // 90s — under the 5-min Task #426 floor
    const intervalMs = 30_000; // naive threshold = 60s, floored to 5min
    sharedViewEventsStats = {
      retentionDays: 30,
      purgeIntervalMs: intervalMs,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      totalEvents: 0,
      oldestEventAt: null,
      processUptimeMs: uptimeMs,
    };

    try {
      renderPage();

      // Banner is suppressed (Task #426 floor) so the placeholder
      // remains visible.
      expect(await screen.findByTestId("text-shared-view-events-last-purge"))
        .toHaveTextContent("Not yet run since startup");
      expect(screen.queryByTestId("text-shared-view-events-stale-warning"))
        .not.toBeInTheDocument();

      // The hint should surface the wall-clock time at which the
      // banner would start firing — i.e. process_start + 5 minutes.
      const expectedFireAt = new Date(
        NOW - uptimeMs + 5 * 60_000,
      ).toLocaleString();
      const hint = screen.getByTestId(
        "text-shared-view-events-no-tick-fire-hint",
      );
      expect(hint).toHaveTextContent(
        `We'll flag this as stalled if no tick lands by ${expectedFireAt}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("Task #490: shared-view events fire-at hint disappears once a tick lands", async () => {
    // A landed tick removes both the placeholder and the hint —
    // the freshness indicator takes over. Asserting both lets a
    // future regression that forgets to gate the hint on
    // `lastPurgeAt` show up immediately.
    sharedViewEventsStats = {
      retentionDays: 30,
      purgeIntervalMs: 30_000,
      lastPurgeAt: new Date(NOW - 10_000).toISOString(),
      lastPurgeCleared: 1,
      totalEvents: 1,
      oldestEventAt: new Date(NOW - 60_000).toISOString(),
      processUptimeMs: 90_000,
    };

    renderPage();

    await screen.findByTestId("text-shared-view-events-last-purge-relative");
    expect(screen.queryByTestId("text-shared-view-events-no-tick-fire-hint"))
      .not.toBeInTheDocument();
  });

  it("Task #490: shared-view events fire-at hint disappears once the no-tick banner actually fires", async () => {
    // Once uptime crosses the threshold the banner takes over;
    // the hint must step out of the way so the two surfaces don't
    // compete for the admin's attention.
    sharedViewEventsStats = {
      retentionDays: 30,
      purgeIntervalMs: 30 * 60_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      totalEvents: 0,
      oldestEventAt: null,
      // 2h uptime — well past the 60min threshold, so the banner
      // is firing.
      processUptimeMs: 2 * 60 * 60_000,
    };

    renderPage();

    await screen.findByTestId("text-shared-view-events-stale-warning");
    expect(screen.queryByTestId("text-shared-view-events-no-tick-fire-hint"))
      .not.toBeInTheDocument();
  });

  it("Task #490: delivery-body card shows the projected fire-at hint while the no-tick banner is suppressed", async () => {
    // Mirror of the shared-view-events test for the sibling
    // delivery-body retention card. Same arithmetic, different
    // testid, so a regression in either card is caught
    // independently.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));

    const uptimeMs = 90_000;
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      // 30s interval → naive 60s threshold, floored to 5min by
      // Task #426. Banner stays suppressed at 90s of uptime.
      purgeIntervalMs: 30_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      purgedCount: 0,
      totalDeliveries: 0,
      processUptimeMs: uptimeMs,
    };

    try {
      renderPage();

      expect(await screen.findByTestId("text-retention-last-purge"))
        .toHaveTextContent("Not yet run since startup");
      expect(screen.queryByTestId("text-retention-stale-warning"))
        .not.toBeInTheDocument();

      const expectedFireAt = new Date(
        NOW - uptimeMs + 5 * 60_000,
      ).toLocaleString();
      const hint = screen.getByTestId("text-retention-no-tick-fire-hint");
      expect(hint).toHaveTextContent(
        `We'll flag this as stalled if no tick lands by ${expectedFireAt}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("Task #490: delivery-body fire-at hint uses the 2× interval threshold (not the floor) for the default 1h interval", async () => {
    // Sanity check that the projected timestamp uses the larger of
    // (2 × interval, 5 min). For a 1h interval the projection is
    // 2h after process start, NOT 5min — i.e. the default-interval
    // case from the task spec, where the hint reads "a far-future
    // timestamp".
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));

    const intervalMs = 60 * 60_000; // 1 hour → 2h threshold
    const uptimeMs = 30 * 60_000;   // 30 min — under threshold
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      purgeIntervalMs: intervalMs,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      purgedCount: 0,
      totalDeliveries: 0,
      processUptimeMs: uptimeMs,
    };

    try {
      renderPage();

      const expectedFireAt = new Date(
        NOW - uptimeMs + 2 * intervalMs,
      ).toLocaleString();
      const hint = await screen.findByTestId("text-retention-no-tick-fire-hint");
      expect(hint).toHaveTextContent(
        `We'll flag this as stalled if no tick lands by ${expectedFireAt}`,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("Task #320: renders the stall warning when the last tick is older than 2× the purge interval", async () => {
    sharedViewEventsStats = {
      retentionDays: 30,
      // 90 minutes ago, with a 30 minute interval (threshold = 60 minutes).
      purgeIntervalMs: 30 * 60_000,
      lastPurgeAt: new Date(NOW - 90 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      totalEvents: 5,
      oldestEventAt: new Date(NOW - 7 * 24 * 60 * 60_000).toISOString(),
      processUptimeMs: 24 * 60 * 60_000,
    };

    renderPage();

    const warning = await screen.findByTestId("text-shared-view-events-stale-warning");
    expect(warning).toHaveTextContent(/more than 2\u00d7 the configured interval/i);
    expect(warning).toHaveTextContent("(30 minutes)");
    expect(warning).toHaveAttribute("role", "status");
  });

  it("Task #352: shows the hidden-by-N hint to the chip's author, hides it for peer admins, and quietly omits it when the count is 0", async () => {
    retentionStats = baseRetention();
    // Three shared chips render in one go so we can read all three
    // gating outcomes from a single render:
    //   - "Authored": caller (id=1) is the author, count=3 → hint visible.
    //   - "Quiet"   : caller is the author but count=0       → hint hidden.
    //   - "Peer"    : caller is neither author nor org admin → hint hidden
    //                 even though count=2.
    // The mocked auth context puts the user at id=1 with role
    // branch_admin and hasRole() returning false, so isOrgAdmin is
    // always false here — that's exactly the "peer admin" surface
    // we need to lock down.
    const seededRows: Array<Record<string, unknown>> = [
      {
        name: "Authored", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", authorUserId: 1, authorName: "Branch Admin",
        pinned: false, hidden: false,
        updatedAt: new Date(NOW - 60_000).toISOString(),
        hiddenByCount: 3,
      },
      {
        name: "Quiet", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", authorUserId: 1, authorName: "Branch Admin",
        pinned: false, hidden: false,
        updatedAt: new Date(NOW - 60_000).toISOString(),
        hiddenByCount: 0,
      },
      {
        name: "Peer", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org", authorUserId: 99, authorName: "Other Admin",
        pinned: false, hidden: false,
        updatedAt: new Date(NOW - 60_000).toISOString(),
        hiddenByCount: 2,
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seededRows),
    );
    sharedViewsRows = seededRows;

    renderPage();

    const authoredChip = await screen.findByTestId("chip-saved-view-Authored");
    const quietChip = screen.getByTestId("chip-saved-view-Quiet");
    const peerChip = screen.getByTestId("chip-saved-view-Peer");

    // Author of a chip with peers hiding it gets the hint, both on
    // the chip's data attribute and appended to the Apply button's
    // hover tooltip with correctly pluralised copy.
    expect(authoredChip).toHaveAttribute("data-hidden-by-count", "3");
    expect(authoredChip).toHaveAttribute("data-hidden-by-visible", "1");
    expect(
      within(authoredChip).getByTestId("button-apply-saved-view-Authored"),
    ).toHaveAttribute(
      "title",
      expect.stringContaining("3 admins have hidden this"),
    );

    // Author of a chip nobody has hidden sees no hint at all — the
    // tooltip falls back to the plain shared-chip blurb.
    expect(quietChip).toHaveAttribute("data-hidden-by-count", "0");
    expect(quietChip).toHaveAttribute("data-hidden-by-visible", "0");
    expect(
      within(quietChip).getByTestId("button-apply-saved-view-Quiet"),
    ).toHaveAttribute("title", expect.not.stringContaining("hidden this"));

    // Peer admin viewing someone else's chip never sees the hint
    // even though the server told them the count, so a busy chip
    // row stays uncluttered for non-stakeholders.
    expect(peerChip).toHaveAttribute("data-hidden-by-count", "2");
    expect(peerChip).toHaveAttribute("data-hidden-by-visible", "0");
    expect(
      within(peerChip).getByTestId("button-apply-saved-view-Peer"),
    ).toHaveAttribute("title", expect.not.stringContaining("hidden this"));
  });

  // Task #364: pin the pending-delete tombstone behavior end-to-end so
  // the timing-sensitive fix from Tasks #335 and #339 doesn't regress
  // silently. The two cases below cover both branches of the
  // tombstone lifecycle:
  //
  //   * happy path — the DELETE confirms, but a stale background
  //     refetch (started before the click) lands afterwards and still
  //     carries the deleted row. The chip must NOT briefly resurrect
  //     between the DELETE confirming and the post-invalidate refetch
  //     landing without the row.
  //   * failure path — the DELETE errors out, so the row is still
  //     alive on the server. The tombstone must be released
  //     immediately and a subsequent refetch (with the row present)
  //     must keep the chip on screen, otherwise an admin clicking
  //     Delete on a transiently-failing API would see the chip vanish
  //     even though the server still has it.
  it("Task #364: a stale saved-views payload arriving after a successful DELETE never resurrects the chip", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    // Seed the saved view in localStorage so the LS hydration shows
    // the chip during first paint, and pin the GET response to the
    // same row so the initial query resolves with the chip still
    // present (otherwise the merge would drop it on first refetch
    // before the test even starts).
    const ghost = {
      name: "GhostView",
      subSort: "bytes_desc",
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "user" as const,
    };
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([ghost]),
    );
    savedViewsGetOverride = { rows: [ghost] };

    try {
      vi.useRealTimers(); // userEvent needs real timers
      const user = userEvent.setup();
      const { qc } = renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Sanity: the chip is rendered before we try to delete it.
      const chipBefore = await screen.findByTestId(
        "chip-saved-view-GhostView",
      );
      expect(chipBefore).toBeInTheDocument();

      // Click the chip's delete affordance. The DELETE handler in the
      // mock returns 200 by default, so the mutation will go straight
      // through onMutate (which sets the tombstone) → onSuccess
      // (which optimistically trims the row + invalidates).
      // We deliberately leave `savedViewsGetOverride` pointing at the
      // STALE payload so the post-invalidate refetch — and any other
      // refetch we issue manually below — still carries the row that
      // the admin just told the server to remove.
      await user.click(
        await screen.findByTestId("button-delete-saved-view-GhostView"),
      );

      // The optimistic trim is what makes the chip vanish from the
      // DOM the moment the DELETE confirms. Wait for that, otherwise
      // the assertions below would be racing against the click
      // handler instead of the post-invalidate refetch.
      await waitFor(() => {
        expect(
          screen.queryByTestId("chip-saved-view-GhostView"),
        ).not.toBeInTheDocument();
      });

      // The post-invalidate refetch (kicked off by deleteViewMut's
      // onSuccess) lands with the stale payload still containing the
      // row. mergeSavedViews must drop it because the tombstone is
      // still set, so the chip stays gone. Drive an extra refetch on
      // top to mimic a SECOND background refetch arriving in the
      // same gap (e.g. a focus refetch issued just before the click)
      // — same payload, same expected outcome.
      await qc.refetchQueries({
        queryKey: ["public-api-webhooks-saved-views"],
      });
      await qc.refetchQueries({
        queryKey: ["public-api-webhooks-saved-views"],
      });

      // Hard assertion: between the DELETE confirming and the
      // tombstone being released, the chip never reappears even
      // though every refetch in this window has the row in its
      // payload. This is the regression Task #335/#339 plug.
      expect(
        screen.queryByTestId("chip-saved-view-GhostView"),
      ).not.toBeInTheDocument();

      // Now the server has caught up: the next refetch's payload
      // omits the row, so the dataUpdatedAt-watching effect can
      // release the tombstone. The chip stays gone (server agrees).
      savedViewsGetOverride = { rows: [] };
      await qc.refetchQueries({
        queryKey: ["public-api-webhooks-saved-views"],
      });
      expect(
        screen.queryByTestId("chip-saved-view-GhostView"),
      ).not.toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #364: a failed DELETE releases the tombstone immediately so a subsequent refetch keeps the chip on screen", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const haunt = {
      name: "HauntedView",
      subSort: "rows_desc",
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "user" as const,
    };
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([haunt]),
    );
    savedViewsGetOverride = { rows: [haunt] };
    // Arm enough DELETE failures to cover both the click and the
    // pendingSyncOps backoff retry that would otherwise quietly
    // succeed mid-test (the retry timer is 4s; userEvent on real
    // timers means we can't bound the test below that). Each failure
    // re-fires noteSyncFailure, but since the chip is non-optimistic
    // on delete it stays put — exactly the UX we're pinning.
    savedViewsDeleteFailures = 5;

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      const { qc } = renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      const chip = await screen.findByTestId(
        "chip-saved-view-HauntedView",
      );
      expect(chip).toBeInTheDocument();

      await user.click(
        await screen.findByTestId(
          "button-delete-saved-view-HauntedView",
        ),
      );

      // The failure surfaces via the inline sync indicator (Task
      // #327 reuse) — wait for that so we know the mutation has
      // actually settled into onError and released the tombstone.
      await screen.findByTestId("status-saved-views-sync-failed");

      // The chip never went anywhere because delete is non-
      // optimistic on failure. The whole point of the
      // release-on-error branch is that the NEXT refetch — which
      // still legitimately carries the row, since the server never
      // removed it — must NOT be filtered by a leftover tombstone.
      expect(
        screen.getByTestId("chip-saved-view-HauntedView"),
      ).toBeInTheDocument();

      await qc.refetchQueries({
        queryKey: ["public-api-webhooks-saved-views"],
      });

      // Hard assertion: after the failed DELETE + a fresh refetch
      // with the row still present, the chip is still on screen.
      // If the tombstone had stayed set this assertion would fail
      // (mergeSavedViews would drop the row in the payload and the
      // chip would vanish even though the server still has it).
      expect(
        screen.getByTestId("chip-saved-view-HauntedView"),
      ).toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #432: cancelling a stuck DELETE retry releases the tombstone via the cancel branch so a refetch landing while the in-flight retry is still pending keeps the chip on screen", async () => {
    // Task #364 pins the failure-path tombstone release: when a
    // DELETE 500s, deleteViewMut.onError calls
    // releasePendingDeleteTombstone before the op gets queued, so
    // by the time the indicator shows up the tombstone is already
    // gone. That means a naive "click delete, wait for indicator,
    // click Cancel, refetch with row, assert chip" test would
    // silently pass even if the cancel-branch release in
    // cancelSyncOp (line ~2260, "case 'delete'") were removed —
    // the failure path already cleared the tombstone for us.
    //
    // To actually pin the cancel-branch release we have to set up
    // a state where (a) the tombstone IS set at cancel-time and
    // (b) the in-flight retry hasn't yet had a chance to release
    // it via onError. The recipe:
    //   1. Initial DELETE fails -> op queued, indicator surfaces,
    //      tombstone released (failure path).
    //   2. Click "Retry now" -> a SECOND DELETE goes in flight.
    //      onMutate runs synchronously and re-adds the tombstone.
    //      The mock holds the response open via
    //      savedViewsDeleteDelayMs so onError can't fire yet.
    //   3. Click Cancel ON THE QUEUED OP while the retry is still
    //      mid-flight. cancelSyncOp's "case 'delete'" is the only
    //      thing that can release the tombstone in this window,
    //      because the in-flight retry's onError hasn't run yet.
    //   4. Drive a refetch whose payload still contains the row.
    //      With the cancel-branch release in place: tombstone is
    //      gone, mergeSavedViews keeps the row, chip stays on
    //      screen. Without it: tombstone is still set,
    //      mergeSavedViews filters the row out, chip vanishes —
    //      the assertion below catches the regression.
    //
    // I empirically verified the regression-catching power by
    // commenting out the releasePendingDeleteTombstone(...) line
    // in cancelSyncOp's "case 'delete'" branch and confirming
    // this test fails ("Unable to find element ...
    // chip-saved-view-StuckDeleteView") at the post-refetch
    // assertion below.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    const stuck = {
      name: "StuckDeleteView",
      subSort: "rows_desc",
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "user" as const,
    };
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([stuck]),
    );
    // GET override stays pointed at the row throughout — the
    // server never removed it, so every refetch (including the
    // critical one we drive by hand below) legitimately carries it.
    // Use a fresh object identity for the row + a bumping
    // `updatedAt` so React Query's structural-sharing optimisation
    // doesn't keep `savedViewsQuery.data` referentially stable
    // across refetches and quietly suppress the useEffect that
    // pipes the new payload through mergeSavedViews. (Without
    // this, the post-cancel refetch would never re-run the merge
    // and the regression assertion below would silently pass.)
    savedViewsGetOverride = {
      rows: [{ ...stuck, updatedAt: new Date(NOW).toISOString() }],
    };
    // Two armed failures: the initial DELETE (step 1) plus the
    // Retry-now retry (step 2) both 500. Without the second
    // failure the in-flight retry would succeed and the cancel-
    // branch release would never be the only path that could
    // clear the tombstone.
    savedViewsDeleteFailures = 2;
    // Stretch every armed DELETE so step 3 (Cancel) and step 4
    // (refetch) both land squarely inside the in-flight window
    // for the second DELETE. 2 s comfortably outlasts the
    // userEvent click + popover open + qc.refetchQueries on real
    // timers; if a future change makes that flow much slower the
    // delay can be bumped without rethinking the test.
    savedViewsDeleteDelayMs = 2_000;

    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => true);

    try {
      vi.useRealTimers();
      const user = userEvent.setup();
      const { authFetch } = await import("@/lib/authFetch");
      const { qc } = renderPage();

      await screen.findByTestId("text-retention-last-purge-relative");

      // Sanity: chip is on screen before we click delete.
      expect(
        await screen.findByTestId("chip-saved-view-StuckDeleteView"),
      ).toBeInTheDocument();

      // Step 1: kick off the initial DELETE. It will fail (500)
      // after the configured delay, releasing the tombstone via
      // onError and queueing the op. We wait for the indicator
      // BEFORE proceeding to Retry now so we know the failure
      // path has fully settled.
      await user.click(
        await screen.findByTestId("button-delete-saved-view-StuckDeleteView"),
      );

      await screen.findByTestId(
        "status-saved-views-sync-failed",
        {},
        { timeout: 5_000 },
      );

      // Snapshot how many DELETE calls have landed before Retry
      // now so we can wait for the second one to be observed in
      // flight (mirrors the Task #373 mid-flight test pattern).
      const countSavedViewDeletes = () =>
        (
          authFetch as unknown as {
            mock: { calls: Array<[string, RequestInit?]> };
          }
        ).mock.calls.filter(([url, init]) => {
          const method = (init?.method ?? "GET").toUpperCase();
          return (
            method === "DELETE" &&
            /\/public-api\/webhooks\/saved-views\/[^/?]+/.test(url)
          );
        }).length;
      const deletesBeforeRetry = countSavedViewDeletes();

      // Step 2: Retry now. This dispatches the second DELETE,
      // whose onMutate synchronously re-adds the tombstone. The
      // mock then holds the response open for 2 s so onError
      // cannot fire in the window where steps 3-4 happen.
      await user.click(
        await screen.findByTestId("button-retry-saved-views-sync-now"),
      );

      await waitFor(() => {
        expect(countSavedViewDeletes()).toBe(deletesBeforeRetry + 1);
      });

      // Sanity: queue still shows the delete op (the in-flight
      // retry hasn't settled either way).
      expect(
        screen.getByTestId("status-saved-views-sync-failed"),
      ).toHaveAttribute("data-pending-count", "1");

      // Step 3: open the Details popover and click Cancel on the
      // queued delete op while the retry is mid-flight. This is
      // the precise moment where the cancel-branch release is the
      // only thing that can clear the tombstone (the in-flight
      // retry's onError won't fire for another ~2 s).
      await user.click(
        await screen.findByTestId(
          "button-show-pending-saved-views-sync-ops",
        ),
      );
      await user.click(
        await screen.findByTestId(
          "button-cancel-pending-sync-op-delete:StuckDeleteView|user",
        ),
      );
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      // Queue indicator clears immediately on Cancel.
      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-sync-failed"),
        ).not.toBeInTheDocument();
      });

      // Step 4: drive a refetch with the row still in the payload.
      // Critical: this must land BEFORE the in-flight retry's
      // onError fires (which would also release the tombstone and
      // mask a missing cancel-branch release). The 2 s mock delay
      // makes that race deterministic on real timers — we still
      // have ~1.5+ s of headroom here. Snapshot the failure quota
      // before the refetch so we can prove afterwards that the
      // in-flight retry hadn't settled yet.
      const failuresBeforeRefetch = savedViewsDeleteFailures;
      // Forcibly inject a structurally-distinct payload directly
      // into the React Query cache so the savedViewsQuery's data
      // ref changes and its useEffect re-runs mergeSavedViews —
      // the exact code path that consults pendingDeleteKeysRef.
      //
      // The payload deliberately carries TWO rows: the stuck row
      // (whose tombstone is the regression target) and a
      // throwaway sibling. The sibling exists purely to defeat
      // React Query's default `structuralSharing: true`. With a
      // single-row payload that only changes `updatedAt`,
      // replaceEqualDeep was empirically observed to keep the
      // previous data ref, the savedViewsQuery.data ref never
      // changed, and the merge useEffect never re-fired (so the
      // merge would never see the lingering tombstone, and the
      // chip assertion below would silently pass even with the
      // regression in place). Adding the sibling guarantees the
      // array shape — and therefore the data ref — changes.
      // Going via setQueryData rather than refetchQueries also
      // bypasses the GET mock entirely, which keeps this step
      // independent of the in-flight DELETE the test is racing.
      const liveQueries = qc
        .getQueryCache()
        .findAll({
          queryKey: ["public-api-webhooks-saved-views"],
        });
      expect(liveQueries.length).toBeGreaterThan(0);
      await act(async () => {
        for (const q of liveQueries) {
          qc.setQueryData(q.queryKey, {
            rows: [
              { ...stuck, updatedAt: new Date(NOW + 1_000).toISOString() },
              {
                name: "Task432StructuralDiffSibling",
                subSort: "rows_desc",
                minMb: "",
                minRows: "",
                subUrlQuery: "",
                scope: "user" as const,
                updatedAt: new Date(NOW + 1_000).toISOString(),
              },
            ],
          });
        }
        // Yield so the React Query cache subscriber + the merge
        // useEffect both commit before the chip assertion runs.
        await new Promise((r) => setTimeout(r, 50));
      });
      // The mock decrements savedViewsDeleteFailures only after
      // the delay elapses and the 500 is built. If this is still
      // the same as before the refetch, the in-flight DELETE has
      // not yet settled — so the only release of the tombstone
      // could have come from the cancel branch in step 3.
      expect(savedViewsDeleteFailures).toBe(failuresBeforeRefetch);

      // The hard assertion. mergeSavedViews(prev, server) drops
      // any server row whose key is in pendingDeleteKeysRef. With
      // the cancel-branch release intact, the tombstone is gone
      // and the chip stays on screen. Without it, the tombstone
      // (re-added by step 2's onMutate) is still set and the
      // chip would vanish here.
      expect(
        screen.getByTestId("chip-saved-view-StuckDeleteView"),
      ).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  // ── Task #453: HiddenBySharedChipPopover frontend coverage ────────
  // The hider drill-down popover (added in Task #403) is only covered
  // by backend integration tests today, so a future UI refactor could
  // silently break the lazy-fetch + refresh-on-count-change contracts
  // it relies on. The five tests below pin those contracts:
  //
  //   1. Trigger gating — the button only renders for chips the
  //      caller is allowed to drill into (count > 0 AND author/org
  //      admin), and no /hiders fetch fires for any other chip.
  //   2. First-open lazy fetch + cached re-open — opening fires
  //      exactly one round-trip through the loading → populated
  //      transition; closing and re-opening with the same count is
  //      served from React Query's cache.
  //   3. Server error surfaces the explicit error branch instead of
  //      a blank panel.
  //   4. Stale-count empty array surfaces the explicit empty branch
  //      ("Nobody else currently has this chip hidden") instead of
  //      a blank panel.
  //   5. Refresh-on-count-change — bumping the chip's hiddenByCount
  //      (which a teammate's hide/unhide does in production via the
  //      saved-views payload) bumps the React Query key, so the
  //      open popover refetches and renders the new list.
  //
  // The helpers below seed a default chip-row fixture so each test
  // only spells out the override that actually matters.
  function seedHiderChips(rows: Array<{
    name: string;
    authorUserId: number;
    authorName: string;
    hiddenByCount: number;
  }>): void {
    const seeded: Array<Record<string, unknown>> = rows.map((r) => ({
      name: r.name,
      subSort: null,
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "org",
      authorUserId: r.authorUserId,
      authorName: r.authorName,
      pinned: false,
      hidden: false,
      updatedAt: new Date(NOW - 60_000).toISOString(),
      hiddenByCount: r.hiddenByCount,
    }));
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );
    sharedViewsRows = seeded;
  }

  it("Task #453: popover trigger only renders for chips the caller can drill into, and never fires the /hiders fetch in any other case", async () => {
    retentionStats = baseRetention();
    // Same three-chip arrangement as the Task #352 tooltip-gating
    // test, but here we read the trigger-button presence (and the
    // fetch counter) instead of the chip's tooltip copy. Branch
    // admin role + isOrgAdmin = false (the default `mockedRoles`
    // is empty, see Task #484) is exactly the "peer admin" surface
    // we need to lock the trigger out of.
    seedHiderChips([
      { name: "Authored", authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 3 },
      { name: "Quiet",    authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 0 },
      { name: "Peer",     authorUserId: 99, authorName: "Other Admin", hiddenByCount: 2 },
    ]);

    renderPage();

    // Wait for the chip-row to settle so the saved-views query has
    // had a chance to land — otherwise the absent-trigger assertions
    // could pass against the pre-hydration empty row.
    await screen.findByTestId("chip-saved-view-Authored");

    // Author of a chip with peers hiding it sees the trigger.
    expect(
      screen.getByTestId("button-hidden-by-saved-view-Authored"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("button-hidden-by-saved-view-Authored"),
    ).toHaveAttribute("data-count", "3");

    // Author of a chip nobody has hidden gets no trigger at all —
    // the rendering is gated on showHiddenByHint (count > 0 AND
    // author/org admin), so a count===0 chip stays uncluttered and
    // we never even render the lazy-fetch button.
    expect(
      screen.queryByTestId("button-hidden-by-saved-view-Quiet"),
    ).not.toBeInTheDocument();

    // Peer admin viewing someone else's chip never sees the trigger
    // even though the server told them count=2; the server-side
    // route gates the names too, but the frontend gate keeps the
    // button out of the DOM in the first place so a peer admin
    // can't even attempt the fetch.
    expect(
      screen.queryByTestId("button-hidden-by-saved-view-Peer"),
    ).not.toBeInTheDocument();

    // Lazy-fetch invariant: with no popover ever opened and two of
    // the three triggers gated out entirely, the /hiders endpoint
    // must not have been hit a single time on initial render.
    expect(hidersFetchCount).toBe(0);
  });

  it("Task #453: opening the popover lazily fetches the hiders list once (loading → populated), and re-opening with the same count is served from cache", async () => {
    retentionStats = baseRetention();
    seedHiderChips([
      { name: "Authored", authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 2 },
    ]);
    // Two named hiders + a tiny artificial delay so the loading
    // branch lands in the DOM long enough to assert on (without
    // the delay, the mock resolves on the same microtask as the
    // popover open and React renders the populated branch first).
    hidersResponse = {
      hiders: [
        {
          userId: 17,
          name: "Riya Shah",
          hiddenAt: new Date(NOW - 3 * 24 * 60 * 60_000).toISOString(),
        },
        {
          userId: 23,
          name: "Vikram Iyer",
          hiddenAt: new Date(NOW - 10 * 24 * 60 * 60_000).toISOString(),
        },
      ],
    };
    // Bigger than the default findByTestId poll interval (50ms) so
    // the loading branch is reliably caught by the first poll
    // before the fetch resolves and the list takes over.
    hidersResponseDelayMs = 250;

    vi.useRealTimers();
    const user = userEvent.setup();
    renderPage();

    await screen.findByTestId("chip-saved-view-Authored");

    // Pre-open: the lazy-fetch contract means the /hiders endpoint
    // hasn't been hit yet even though the trigger is rendered.
    expect(hidersFetchCount).toBe(0);

    const trigger = screen.getByTestId("button-hidden-by-saved-view-Authored");
    await user.click(trigger);

    // Loading branch lands first while the (delayed) mock is in
    // flight — without it the popover would show a blank panel
    // for ~250ms before the list arrives.
    expect(
      await screen.findByTestId("text-hidden-by-loading-Authored"),
    ).toBeInTheDocument();

    // List populates once the fetch resolves. Each row carries the
    // user id as a data attribute so we can assert on the rendered
    // names without depending on row order. We deliberately don't
    // pin the "Hidden N <unit> ago" copy here because that
    // formatter reads `Date.now()` (real time) while our fixture
    // timestamps anchor to `NOW`; vi.useRealTimers() above means the
    // two clocks no longer match, so the bucketed copy would be
    // brittle. The fact that a `text-hidden-at-...` testid renders
    // at all is what locks down "the timestamp slot is wired up".
    const list = await screen.findByTestId(
      "list-hidden-by-saved-view-Authored",
    );
    const riyaRow = await within(list).findByTestId(
      "row-hidden-by-Authored-17",
    );
    expect(riyaRow).toHaveTextContent("Riya Shah");
    expect(
      within(riyaRow).getByTestId("text-hidden-at-Authored-17"),
    ).toBeInTheDocument();
    const vikramRow = within(list).getByTestId("row-hidden-by-Authored-23");
    expect(vikramRow).toHaveTextContent("Vikram Iyer");
    expect(
      within(vikramRow).getByTestId("text-hidden-at-Authored-23"),
    ).toBeInTheDocument();

    // Loading branch unmounts once the data lands.
    expect(
      screen.queryByTestId("text-hidden-by-loading-Authored"),
    ).not.toBeInTheDocument();

    // Exactly one round-trip for the first open — the popover is
    // not allowed to refetch on every render or every focus change.
    expect(hidersFetchCount).toBe(1);

    // Close the popover (Escape is the documented way; clicking the
    // trigger again would also work but this avoids the tiny risk
    // of it being interpreted as a re-open in the same tick).
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByTestId("list-hidden-by-saved-view-Authored"),
      ).not.toBeInTheDocument();
    });

    // Re-open — the React Query cache is fresh (staleTime = 30s
    // and we haven't moved the clock), so the same key must be
    // served from cache without a second round-trip.
    await user.click(trigger);
    await screen.findByTestId("list-hidden-by-saved-view-Authored");
    expect(hidersFetchCount).toBe(1);
  });

  it("Task #453: a 500 from the /hiders endpoint surfaces the popover's error branch instead of a blank panel", async () => {
    retentionStats = baseRetention();
    seedHiderChips([
      { name: "Authored", authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 4 },
    ]);
    // jsonFetch surfaces `body.error` as the thrown Error message,
    // which the popover then renders verbatim — pin both halves of
    // that contract by checking the rendered copy below.
    hidersHandler = async () =>
      new Response(
        JSON.stringify({ error: "Couldn't reach hiders service" }),
        { status: 500, headers: { "Content-Type": "application/json" } },
      );

    vi.useRealTimers();
    const user = userEvent.setup();
    renderPage();

    await screen.findByTestId("chip-saved-view-Authored");
    await user.click(
      screen.getByTestId("button-hidden-by-saved-view-Authored"),
    );

    const errorText = await screen.findByTestId(
      "text-hidden-by-error-Authored",
    );
    expect(errorText).toHaveTextContent("Couldn't reach hiders service");

    // The error branch is mutually exclusive with the populated /
    // empty branches — none of those should also be in the DOM
    // (otherwise the panel would render a confusing mix).
    expect(
      screen.queryByTestId("list-hidden-by-saved-view-Authored"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("text-hidden-by-empty-Authored"),
    ).not.toBeInTheDocument();
    expect(hidersFetchCount).toBe(1);
  });

  it("Task #453: when the count was stale and the server returns no hiders, the popover surfaces the explicit empty branch (not a blank panel)", async () => {
    retentionStats = baseRetention();
    // Trigger renders because hiddenByCount=2 from the saved-views
    // payload, but by the time the popover fetches the names every
    // hider has unhidden — `hidersResponse` defaults to an empty
    // `{ hiders: [] }`, so this is exactly the stale-count race the
    // popover's empty branch was added to handle.
    seedHiderChips([
      { name: "Authored", authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 2 },
    ]);

    vi.useRealTimers();
    const user = userEvent.setup();
    renderPage();

    await screen.findByTestId("chip-saved-view-Authored");
    await user.click(
      screen.getByTestId("button-hidden-by-saved-view-Authored"),
    );

    const empty = await screen.findByTestId("text-hidden-by-empty-Authored");
    expect(empty).toHaveTextContent(/Nobody else currently has this chip hidden/i);
    // No list, no error — the empty branch is mutually exclusive
    // with the other two so a regression that double-rendered them
    // would fail this test.
    expect(
      screen.queryByTestId("list-hidden-by-saved-view-Authored"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("text-hidden-by-error-Authored"),
    ).not.toBeInTheDocument();
  });

  it("Task #453: when a teammate's hide bumps the chip's hiddenByCount, the query key changes and the open popover refetches with the new list", async () => {
    retentionStats = baseRetention();
    seedHiderChips([
      { name: "Authored", authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 2 },
    ]);
    hidersResponse = {
      hiders: [
        {
          userId: 17,
          name: "Riya Shah",
          hiddenAt: new Date(NOW - 3 * 24 * 60 * 60_000).toISOString(),
        },
        {
          userId: 23,
          name: "Vikram Iyer",
          hiddenAt: new Date(NOW - 10 * 24 * 60 * 60_000).toISOString(),
        },
      ],
    };

    vi.useRealTimers();
    const user = userEvent.setup();
    const { qc } = renderPage();

    const chip = await screen.findByTestId("chip-saved-view-Authored");
    expect(chip).toHaveAttribute("data-hidden-by-count", "2");

    // Open the popover and wait for the initial two-name list.
    const trigger = screen.getByTestId("button-hidden-by-saved-view-Authored");
    await user.click(trigger);

    const list = await screen.findByTestId("list-hidden-by-saved-view-Authored");
    await within(list).findByTestId("row-hidden-by-Authored-17");
    within(list).getByTestId("row-hidden-by-Authored-23");
    expect(hidersFetchCount).toBe(1);

    // Simulate the production flow: a teammate hides the chip on
    // another tab → next saved-views payload bumps hiddenByCount,
    // and the corresponding /hiders payload now carries the third
    // name. We mutate the same fixture array (so the closure in the
    // authFetch mock sees the new value) and force a refetch of
    // the saved-views query so the page re-derives the chip's
    // count prop.
    sharedViewsRows[0].hiddenByCount = 3;
    hidersResponse = {
      hiders: [
        ...hidersResponse.hiders,
        {
          userId: 31,
          name: "Anita Menon",
          hiddenAt: new Date(NOW - 1 * 24 * 60 * 60_000).toISOString(),
        },
      ],
    };
    await act(async () => {
      await qc.refetchQueries({
        queryKey: ["public-api-webhooks-saved-views"],
      });
    });

    // The chip's data-hidden-by-count attribute reflects the new
    // server value, which means the popover's `count` prop has
    // changed too — and because the query key includes `count`, a
    // fresh fetch must fire even though the popover is still open.
    await waitFor(() => {
      expect(chip).toHaveAttribute("data-hidden-by-count", "3");
    });
    await waitFor(() => {
      expect(hidersFetchCount).toBe(2);
    });

    // The new third name lands in the still-open popover without
    // an extra trigger click — that's the whole point of keying
    // the query off the count.
    const refreshedList = await screen.findByTestId(
      "list-hidden-by-saved-view-Authored",
    );
    await within(refreshedList).findByTestId("row-hidden-by-Authored-31");
    expect(
      within(refreshedList).getByTestId("row-hidden-by-Authored-31"),
    ).toHaveTextContent("Anita Menon");
  });

  // ── Task #971: per-row Edit / Delete chip affordance in the
  // HiddenBySharedChipPopover (closes the loop on hider feedback
  // by letting the chip's author act without leaving the popover).
  it("Task #971: the chip's author sees per-row Edit / Delete chip links inside the popover; clicking Delete fires the existing DELETE flow", async () => {
    retentionStats = baseRetention();
    seedHiderChips([
      { name: "Authored", authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 2 },
    ]);
    hidersResponse = {
      hiders: [
        {
          userId: 17,
          name: "Riya Shah",
          hiddenAt: new Date(NOW - 3 * 24 * 60 * 60_000).toISOString(),
          reason: "query is stale",
        },
        {
          userId: 23,
          name: "Vikram Iyer",
          hiddenAt: new Date(NOW - 10 * 24 * 60 * 60_000).toISOString(),
          reason: null,
        },
      ],
    };

    vi.useRealTimers();
    const user = userEvent.setup();
    renderPage();

    await screen.findByTestId("chip-saved-view-Authored");
    await user.click(
      screen.getByTestId("button-hidden-by-saved-view-Authored"),
    );

    // Both rows expose the Edit / Delete affordance regardless of
    // whether the hider supplied a reason.
    await screen.findByTestId("button-delete-chip-from-reason-Authored-17");
    expect(
      screen.getByTestId("button-edit-chip-from-reason-Authored-17"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("button-edit-chip-from-reason-Authored-23"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("button-delete-chip-from-reason-Authored-23"),
    ).toBeInTheDocument();

    // Delete chip → closes the popover and (because this is an
    // org-wide chip) routes through the Task #682 confirm dialog
    // before firing the same DELETE flow the chip toolbar uses.
    await user.click(
      screen.getByTestId("button-delete-chip-from-reason-Authored-17"),
    );

    await waitFor(() => {
      expect(
        screen.queryByTestId("list-hidden-by-saved-view-Authored"),
      ).not.toBeInTheDocument();
    });

    // Confirm the org-wide delete in the Task #682 dialog.
    await user.click(
      await screen.findByTestId("button-confirm-delete-shared-view"),
    );

    await waitFor(() => {
      expect(
        screen.queryByTestId("chip-saved-view-Authored"),
      ).not.toBeInTheDocument();
    });
  });

  it("Task #971: org-admin author Edit chip pre-fills the Save dialog with the chip's name + shared toggle on", async () => {
    mockedRoles.push("org_admin");
    retentionStats = baseRetention();
    seedHiderChips([
      { name: "Authored", authorUserId: 1, authorName: "Branch Admin", hiddenByCount: 1 },
    ]);
    hidersResponse = {
      hiders: [
        {
          userId: 17,
          name: "Riya Shah",
          hiddenAt: new Date(NOW - 60_000).toISOString(),
          reason: "wrong use case",
        },
      ],
    };

    vi.useRealTimers();
    const user = userEvent.setup();
    renderPage();

    await screen.findByTestId("chip-saved-view-Authored");
    await user.click(
      screen.getByTestId("button-hidden-by-saved-view-Authored"),
    );

    await user.click(
      await screen.findByTestId("button-edit-chip-from-reason-Authored-17"),
    );

    await waitFor(() => {
      expect(
        screen.queryByTestId("list-hidden-by-saved-view-Authored"),
      ).not.toBeInTheDocument();
    });

    const nameInput = await screen.findByTestId("input-saved-view-name");
    expect(nameInput).toHaveValue("Authored");
    const sharedToggle = screen.getByTestId("checkbox-saved-view-share");
    expect(sharedToggle).toBeChecked();
  });

  it("Task #971: a non-org-admin author re-saving via Edit chip keeps the chip org-scoped (no silent demotion)", async () => {
    // Author = current user (id 1) but NOT org_admin. The share
    // toggle is hidden in this state, but commitSavedView must
    // still treat the upsert as shared because the chip already
    // exists at org scope and the server permits the author to
    // update it. Without the saveViewForceScope override, the
    // `shared && isOrgAdmin` gate would silently demote the row
    // to a personal chip.
    retentionStats = baseRetention();
    const seeded = [
      {
        name: "Authored",
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        scope: "org" as const,
        authorUserId: 1,
        authorName: "Branch Admin",
        pinned: false,
        hidden: false,
        updatedAt: new Date(NOW - 60_000).toISOString(),
        hiddenByCount: 1,
      },
    ];
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );
    sharedViewsRows = seeded;
    hidersResponse = {
      hiders: [
        {
          userId: 17,
          name: "Riya Shah",
          hiddenAt: new Date(NOW - 60_000).toISOString(),
          reason: "wrong filter",
        },
      ],
    };

    vi.useRealTimers();
    const user = userEvent.setup();
    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;
    renderPage();

    await screen.findByTestId("chip-saved-view-Authored");
    await user.click(
      screen.getByTestId("button-hidden-by-saved-view-Authored"),
    );

    await user.click(
      await screen.findByTestId("button-edit-chip-from-reason-Authored-17"),
    );

    // Toggle is hidden for non-org-admins; force-scope alone keeps
    // the chip shared.
    expect(
      screen.queryByTestId("checkbox-saved-view-share"),
    ).not.toBeInTheDocument();

    const before = authFetchMock.mock.calls.length;
    await user.click(await screen.findByTestId("button-saved-view-confirm"));

    await waitFor(() => {
      const post = authFetchMock.mock.calls
        .slice(before)
        .find(([url, init]) => {
          const u = typeof url === "string" ? url : "";
          return (
            u.includes("/public-api/webhooks/saved-views") &&
            !u.includes("/events") &&
            !u.includes("/shared-prefs") &&
            !u.includes("/default-view") &&
            !u.includes("/hiders") &&
            (init?.method ?? "GET") === "POST"
          );
        });
      expect(post).toBeDefined();
      const body = JSON.parse(((post![1] as RequestInit).body as string) ?? "{}");
      expect(body.scope).toBe("org");
      expect(body.name).toBe("Authored");
    });
  });

  it("Task #971: a peer org admin who can drill into the popover never sees the per-row Edit / Delete chip links", async () => {
    // Org-admin role so the popover trigger renders for a chip
    // authored by someone else (showHiddenByHint allows org
    // admins to drill in even when they're not the author). The
    // mutate-chip affordance is still author-only, so the rows
    // should NOT carry the Edit / Delete links here.
    mockedRoles.push("org_admin");
    retentionStats = baseRetention();
    seedHiderChips([
      { name: "Peer", authorUserId: 99, authorName: "Other Admin", hiddenByCount: 2 },
    ]);
    hidersResponse = {
      hiders: [
        {
          userId: 17,
          name: "Riya Shah",
          hiddenAt: new Date(NOW - 60_000).toISOString(),
          reason: "stale filter",
        },
      ],
    };

    vi.useRealTimers();
    const user = userEvent.setup();
    renderPage();

    await screen.findByTestId("chip-saved-view-Peer");
    await user.click(screen.getByTestId("button-hidden-by-saved-view-Peer"));

    // The reason still renders — the org admin retains the
    // existing drill-in surface — but the per-row mutate-chip
    // affordance is gone.
    await screen.findByTestId("text-hide-reason-Peer-17");
    expect(
      screen.queryByTestId("button-edit-chip-from-reason-Peer-17"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("button-delete-chip-from-reason-Peer-17"),
    ).not.toBeInTheDocument();
  });

  it("Task #449: shared Save dialog renders a self-nudge after 1m, upgrades to the idle warning past the 2m threshold, and dismisses cleanly on close", async () => {
    // Org-admin role so isOrgAdmin flips true and the share-with-org
    // toggle is rendered (the nudge is gated on the same shared scope
    // as the rest of the presence machinery).
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // The Save button is gated on having at least one filter set,
    // so seed the URL with a sort to enable it.
    window.history.replaceState(null, "", "/?subSort=bytes_desc");

    try {
      // Wire userEvent into the suite-wide fake timers so per-key
      // delays don't hang the test, then control time deterministically
      // for the 1m floor and 2m idle threshold below.
      const user = userEvent.setup({
        advanceTimers: (ms) => {
          vi.advanceTimersByTime(ms);
        },
      });
      renderPage();
      await screen.findByTestId("text-retention-last-purge-relative");

      // Open the Save dialog, name a shared view, flip the share
      // toggle. After this the heartbeat target is set and the
      // self-nudge eligibility conditions are all true except for
      // the 1-minute "first minute silent" floor.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "OperationsView");
      await user.click(await screen.findByTestId("checkbox-saved-view-share"));

      // Sub-1m: nothing rendered yet (a fresh "~5s" footnote is more
      // noise than nudge — the chip tooltip uses the same coarseness).
      expect(
        screen.queryByTestId("text-saved-view-self-nudge"),
      ).not.toBeInTheDocument();

      // Cross the 1-minute floor → active form of the nudge appears.
      // 70s > 60s, and 70s < 120s so still NOT idle.
      await act(async () => {
        vi.advanceTimersByTime(70_000);
      });
      const active = await screen.findByTestId(
        "text-saved-view-self-nudge",
      );
      expect(active).toHaveAttribute("data-self-idle", "0");
      expect(active).toHaveAttribute("role", "status");
      expect(active.textContent ?? "").toMatch(
        /You've been editing this view/,
      );
      expect(active.textContent ?? "").toMatch(/others can see you here/);
      expect(active.textContent ?? "").not.toMatch(/idle/);

      // Cross the 2-minute idle threshold WITHOUT touching the dialog
      // (no keystrokes, no share-toggle clicks) so lastActivityRef
      // stays put. Total elapsed = 130s, lastActivity = 0s ago at
      // dialog-open and never bumped since → idle = (130s - 0s) > 120s.
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      await waitFor(() => {
        expect(
          screen.getByTestId("text-saved-view-self-nudge"),
        ).toHaveAttribute("data-self-idle", "1");
      });
      const idle = screen.getByTestId("text-saved-view-self-nudge");
      expect(idle.textContent ?? "").toMatch(/Others now see you as idle/);
      expect(idle.textContent ?? "").toMatch(/close or save soon/);

      // Closing the dialog clears the nudge cleanly — the
      // dialogOpenedAtRef resets and the conditional unmounts.
      await user.click(
        await screen.findByTestId("button-saved-view-cancel"),
      );
      await waitFor(() => {
        expect(
          screen.queryByTestId("text-saved-view-self-nudge"),
        ).not.toBeInTheDocument();
      });
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #449: personal-scope Save dialog never shows the self-nudge even after a long idle interval", async () => {
    // The footnote is intentionally scoped to shared-org saves —
    // there's no peer to nudge when the view is private and the
    // chip-avatar idle treatment doesn't exist outside the shared
    // world, so an "others see you as idle" string would lie.
    // This test pins that scope by holding the share toggle OFF
    // (the default) and verifying the nudge never surfaces even
    // after the same 130s window the shared-flow test exercises.
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    window.history.replaceState(null, "", "/?subSort=bytes_desc");

    try {
      const user = userEvent.setup({
        advanceTimers: (ms) => {
          vi.advanceTimersByTime(ms);
        },
      });
      renderPage();
      await screen.findByTestId("text-retention-last-purge-relative");

      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "PersonalView");
      // Deliberately do NOT toggle the share checkbox — leaves the
      // save scoped to "user".

      await act(async () => {
        vi.advanceTimersByTime(130_000);
      });

      // No nudge at any point during the personal-scope dialog.
      expect(
        screen.queryByTestId("text-saved-view-self-nudge"),
      ).not.toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("Task #449: shared Save dialog stays in the active self-nudge form past 2m elapsed when the editor keeps typing / toggling the share checkbox between idle chunks", async () => {
    // Inverse of the upgrade-path test above: the chip-avatar idle
    // treatment (Task #324/#400) only flips to "stepped away" when
    // the editor is actually idle, and the in-dialog self-nudge has
    // to mirror that — an admin who keeps typing or re-toggling the
    // share checkbox is plainly NOT idle, even if 2m+ of wall-clock
    // time has rolled by since the dialog opened. That parity is
    // currently load-bearing on the dialog's onChange handlers
    // bumping `lastActivityRef`; without a test pinning it, a
    // future refactor that decouples the ref from those handlers
    // could regress an actively-typing user into the idle form
    // without any test failing. We advance fake timers in 90s
    // chunks (well under the 120s idle threshold) and interleave
    // real keystrokes + share-toggle clicks between chunks so
    // `lastActivityRef` is bumped each time, then assert the nudge
    // is still in its active `data-self-idle="0"` form past the 2m
    // elapsed mark.
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    window.history.replaceState(null, "", "/?subSort=bytes_desc");

    try {
      const user = userEvent.setup({
        advanceTimers: (ms) => {
          vi.advanceTimersByTime(ms);
        },
      });
      renderPage();
      await screen.findByTestId("text-retention-last-purge-relative");

      await user.click(await screen.findByTestId("button-save-subs-view"));
      const nameInput = await screen.findByTestId("input-saved-view-name");
      await user.type(nameInput, "OperationsView");
      const shareToggle = await screen.findByTestId(
        "checkbox-saved-view-share",
      );
      await user.click(shareToggle);

      // Cross the 1-minute floor so the active form mounts. This is
      // the same baseline the upgrade-path test establishes — from
      // here on the assertion is that ongoing activity holds it in
      // the active form indefinitely.
      await act(async () => {
        vi.advanceTimersByTime(70_000);
      });
      const initial = await screen.findByTestId(
        "text-saved-view-self-nudge",
      );
      expect(initial).toHaveAttribute("data-self-idle", "0");

      // Helper: the IIFE that powers the nudge reads
      // `lastActivityRef.current` but the ref itself doesn't drive
      // re-renders — re-renders come from the suite-wide 30s
      // `presenceClockTick`. So after each bump we advance another
      // 30s inside `act` to fire a tick and let the nudge attribute
      // re-evaluate before we assert.
      const settleNudge = async () => {
        await act(async () => {
          vi.advanceTimersByTime(30_000);
        });
      };

      // Bump activity immediately at the 70s baseline (before any
      // chunk advances) so each 90s chunk below starts from a fresh
      // `lastActivityRef`. This pins the contract a touch tighter:
      // not only is the nudge active at every assertion point, the
      // dialog also never crosses the 120s elapsed-since-last-
      // activity boundary at any moment between chunks.
      await user.type(nameInput, "A");
      await settleNudge();
      expect(
        screen.getByTestId("text-saved-view-self-nudge"),
      ).toHaveAttribute("data-self-idle", "0");

      // Chunk 1 (90s) → keystroke. Last activity was 90s ago, so
      // the dialog stayed under the 120s idle threshold throughout
      // the chunk; the bump-then-settle combo confirms the active
      // form re-renders against the fresh ref.
      await act(async () => {
        vi.advanceTimersByTime(90_000);
      });
      await user.type(nameInput, "X");
      await settleNudge();
      expect(
        screen.getByTestId("text-saved-view-self-nudge"),
      ).toHaveAttribute("data-self-idle", "0");

      // Chunk 2 (90s) → share-toggle pair (off → on) so the scope
      // ends shared again (the nudge is gated on shared scope).
      // Each toggle bumps `lastActivityRef` via the saveViewShared
      // dep on the activity useEffect.
      await act(async () => {
        vi.advanceTimersByTime(90_000);
      });
      await user.click(shareToggle);
      await user.click(shareToggle);
      await settleNudge();
      expect(
        screen.getByTestId("text-saved-view-self-nudge"),
      ).toHaveAttribute("data-self-idle", "0");

      // Chunk 3 (90s) → another keystroke. Total elapsed since
      // dialog-open is now well past the 2m threshold, but the
      // nudge must still be the active form because the editor
      // has been bumping `lastActivityRef` between every chunk.
      await act(async () => {
        vi.advanceTimersByTime(90_000);
      });
      await user.type(nameInput, "Y");
      await settleNudge();
      const finalNudge = screen.getByTestId("text-saved-view-self-nudge");
      expect(finalNudge).toHaveAttribute("data-self-idle", "0");
      expect(finalNudge.textContent ?? "").toMatch(
        /You've been editing this view/,
      );
      expect(finalNudge.textContent ?? "").not.toMatch(
        /Others now see you as idle/,
      );
    } finally {
      window.localStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });
});

// ── Task #498 ────────────────────────────────────────────────────────
// Cap the SSE reconnect backoff so a long outage doesn't leave admins
// waiting up to a full minute when the network recovers. The page's
// shared-views SSE useEffect uses exponential backoff (5s → 10s → 20s
// → 40s, capped at 60s). Without an opportunistic reconnect signal,
// every admin's tab can be sitting on the 60s ceiling after a proxy
// outage — so the next peer edit lands a minute late.
//
// The fix listens for `window` 'online' and `document` 'visibilitychange'
// events and, when either fires while the stream is disconnected,
// cancels the pending backoff timer and tries a fresh connect
// immediately (resetting the retry counter).
//
// We pin the new behaviour with a focused test that:
//   1. Installs a global EventSource mock so the SSE useEffect runs.
//   2. Sets a truthy accessToken so the useEffect doesn't bail.
//   3. Drives the EventSource into the disconnected/backoff state.
//   4. Dispatches `online` + `visibilitychange` and asserts the next
//      EventSource is constructed synchronously — i.e. without
//      waiting on the (still-pending) backoff timer.
describe("Task #498: SSE opportunistic reconnect on online / visibilitychange", () => {
  // Capture every EventSource the page constructs so we can assert
  // on the connect cadence directly. Reset before each test.
  class MockEventSource {
    static instances: MockEventSource[] = [];
    url: string;
    onerror: ((evt: Event) => void) | null = null;
    onopen: ((evt: Event) => void) | null = null;
    onmessage: ((evt: MessageEvent) => void) | null = null;
    closed = false;
    listeners: Map<string, Array<(evt: Event | MessageEvent) => void>> =
      new Map();
    constructor(url: string) {
      this.url = url;
      MockEventSource.instances.push(this);
    }
    addEventListener(
      type: string,
      fn: (evt: Event | MessageEvent) => void,
    ): void {
      const arr = this.listeners.get(type) ?? [];
      arr.push(fn);
      this.listeners.set(type, arr);
    }
    removeEventListener(
      type: string,
      fn: (evt: Event | MessageEvent) => void,
    ): void {
      const arr = this.listeners.get(type);
      if (!arr) return;
      this.listeners.set(
        type,
        arr.filter((f) => f !== fn),
      );
    }
    dispatchEvent(_evt: Event): boolean {
      return true;
    }
    close(): void {
      this.closed = true;
    }
    // Test helpers ----------------------------------------------------
    fireError(): void {
      this.onerror?.(new Event("error"));
    }
    fireReady(): void {
      const fns = this.listeners.get("ready") ?? [];
      for (const fn of fns) fn(new Event("ready"));
    }
  }

  let realEventSource: typeof EventSource | undefined;
  let realVisibilityDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    // Real timers — the test asserts that the new EventSource is
    // constructed *immediately* on the dispatched event, ahead of any
    // pending backoff timer firing. Real timers keep the assertion
    // honest: a regression that waits on the backoff timer would
    // never reach `instances.length === 2` within the test budget.
    vi.useRealTimers();
    MockEventSource.instances.length = 0;
    realEventSource = (
      globalThis as unknown as { EventSource?: typeof EventSource }
    ).EventSource;
    (globalThis as unknown as { EventSource: unknown }).EventSource =
      MockEventSource;
    // jsdom's `document.visibilityState` is a read-only getter; stash
    // the original descriptor so we can override + restore it.
    realVisibilityDescriptor = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "visibilityState",
    );
    authState.accessToken = "tok-task498";
  });

  afterEach(() => {
    cleanup();
    authState.accessToken = null;
    if (realEventSource) {
      (globalThis as unknown as { EventSource: unknown }).EventSource =
        realEventSource;
    } else {
      delete (globalThis as unknown as { EventSource?: unknown }).EventSource;
    }
    if (realVisibilityDescriptor) {
      Object.defineProperty(
        Document.prototype,
        "visibilityState",
        realVisibilityDescriptor,
      );
    }
    MockEventSource.instances.length = 0;
    vi.clearAllMocks();
  });

  // The page mounts TWO SSE useEffects (shared-views events stream
  // and subscriptions changes stream) on mount, so the instance log
  // captures both. Filter by the saved-views URL so we're only
  // asserting on the stream the Task #498 fix touches.
  const SHARED_VIEWS_URL_RE = /\/saved-views\/events\/stream/;
  const sharedViewsInstances = (): MockEventSource[] =>
    MockEventSource.instances.filter((es) => SHARED_VIEWS_URL_RE.test(es.url));

  it("opens an immediate fresh EventSource when 'online' fires while disconnected, instead of waiting on the exponential-backoff timer", async () => {
    renderPage();

    // Wait for the shared-views SSE useEffect to construct its
    // stream. There's a sibling subscriptions-stream EventSource on
    // the same mount; we filter on URL so the assertion only
    // counts the stream the Task #498 fix touches.
    await waitFor(() => {
      expect(sharedViewsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = sharedViewsInstances()[0];
    expect(first.url).toMatch(/token=tok-task498/);

    // Drop the connection. onerror runs setState, so wrap in act().
    await act(async () => {
      first.fireError();
    });
    expect(first.closed).toBe(true);
    // The retry timer is now pending (5s base delay). No new
    // shared-views EventSource has been constructed — proves we're
    // in the backoff state the opportunistic-reconnect path is
    // meant to short-circuit.
    expect(sharedViewsInstances().length).toBe(1);

    // Dispatch the browser's 'online' signal. The handler should
    // cancel the pending backoff timer and call connect() inline,
    // so a brand-new EventSource shows up synchronously — not 5s
    // later when the timer would have fired.
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(sharedViewsInstances().length).toBe(2);
    const second = sharedViewsInstances()[1];
    expect(second.url).toMatch(/token=tok-task498/);
    expect(second.closed).toBe(false);

    // Sanity: the original backoff timer was cancelled, not just
    // beaten to the punch — wait past a couple of event-loop ticks
    // and confirm no extra shared-views EventSource has been
    // constructed by a stale timer.
    await new Promise((r) => setTimeout(r, 50));
    expect(sharedViewsInstances().length).toBe(2);
  });

  it("opens an immediate fresh EventSource when the tab becomes visible while disconnected", async () => {
    // Start the page with the tab hidden so the visibilitychange
    // dispatched below corresponds to a tab that just regained focus.
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });

    renderPage();
    await waitFor(() => {
      expect(sharedViewsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = sharedViewsInstances()[0];

    await act(async () => {
      first.fireError();
    });
    expect(first.closed).toBe(true);
    expect(sharedViewsInstances().length).toBe(1);

    // Now the tab "regains focus" — flip visibilityState to visible
    // and fire the event. The handler should cancel the pending
    // backoff timer and reconnect immediately.
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(sharedViewsInstances().length).toBe(2);
    expect(sharedViewsInstances()[1].closed).toBe(false);
  });

  it("ignores 'online' / 'visibilitychange' while the SSE is currently live (no reconnect storm)", async () => {
    renderPage();
    await waitFor(() => {
      expect(sharedViewsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = sharedViewsInstances()[0];

    // Server confirms the stream is live. The opportunistic-
    // reconnect path must skip in this state — otherwise a normal
    // tab-focus or a passing 'online' blip would tear down a
    // perfectly healthy connection.
    await act(async () => {
      first.fireReady();
    });

    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // Same single shared-views stream we started with — no extra
    // EventSource was constructed and the original wasn't closed.
    expect(sharedViewsInstances().length).toBe(1);
    expect(first.closed).toBe(false);
  });

  it("removes the 'online' / 'visibilitychange' listeners on unmount so they can't reconnect against a torn-down effect", async () => {
    const { unmount } = renderPage();
    await waitFor(() => {
      expect(sharedViewsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = sharedViewsInstances()[0];
    await act(async () => {
      first.fireError();
    });
    expect(sharedViewsInstances().length).toBe(1);

    // Tear the component down.
    unmount();
    expect(first.closed).toBe(true);

    // Dispatch the events that previously would have re-attached.
    // No new shared-views EventSource should be constructed because
    // the cleanup removed the listeners.
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(sharedViewsInstances().length).toBe(1);
  });
});

// ── Task #518 ────────────────────────────────────────────────────────
// Same opportunistic-reconnect guarantee as Task #498, but for the
// sibling `webhook_subscription_changed` SSE useEffect (the stream
// that pushes peer admins' subscription create/update/delete events
// into the Active table). Without these listeners an admin returning
// to a backgrounded tab after a network outage would sit on the same
// up-to-60s exponential-backoff ceiling before realtime subscription
// alerts resumed — exactly the gap Task #498 fixed on the saved-views
// stream. We mirror the Task #498 assertions but filter the captured
// EventSources by the subscriptions-stream URL so we're only pinning
// the stream this task touches.
describe("Task #518: subscriptions-stream SSE opportunistic reconnect on online / visibilitychange", () => {
  class MockEventSource {
    static instances: MockEventSource[] = [];
    url: string;
    onerror: ((evt: Event) => void) | null = null;
    onopen: ((evt: Event) => void) | null = null;
    onmessage: ((evt: MessageEvent) => void) | null = null;
    closed = false;
    listeners: Map<string, Array<(evt: Event | MessageEvent) => void>> =
      new Map();
    constructor(url: string) {
      this.url = url;
      MockEventSource.instances.push(this);
    }
    addEventListener(
      type: string,
      fn: (evt: Event | MessageEvent) => void,
    ): void {
      const arr = this.listeners.get(type) ?? [];
      arr.push(fn);
      this.listeners.set(type, arr);
    }
    removeEventListener(
      type: string,
      fn: (evt: Event | MessageEvent) => void,
    ): void {
      const arr = this.listeners.get(type);
      if (!arr) return;
      this.listeners.set(
        type,
        arr.filter((f) => f !== fn),
      );
    }
    dispatchEvent(_evt: Event): boolean {
      return true;
    }
    close(): void {
      this.closed = true;
    }
    fireError(): void {
      this.onerror?.(new Event("error"));
    }
    fireReady(): void {
      const fns = this.listeners.get("ready") ?? [];
      for (const fn of fns) fn(new Event("ready"));
    }
  }

  let realEventSource: typeof EventSource | undefined;
  let realVisibilityDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.useRealTimers();
    MockEventSource.instances.length = 0;
    realEventSource = (
      globalThis as unknown as { EventSource?: typeof EventSource }
    ).EventSource;
    (globalThis as unknown as { EventSource: unknown }).EventSource =
      MockEventSource;
    realVisibilityDescriptor = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "visibilityState",
    );
    authState.accessToken = "tok-task518";
  });

  afterEach(() => {
    cleanup();
    authState.accessToken = null;
    if (realEventSource) {
      (globalThis as unknown as { EventSource: unknown }).EventSource =
        realEventSource;
    } else {
      delete (globalThis as unknown as { EventSource?: unknown }).EventSource;
    }
    if (realVisibilityDescriptor) {
      Object.defineProperty(
        Document.prototype,
        "visibilityState",
        realVisibilityDescriptor,
      );
    }
    MockEventSource.instances.length = 0;
    vi.clearAllMocks();
  });

  // The page mounts multiple SSE useEffects on mount; filter by the
  // subscriptions-stream URL so we're only asserting on the stream
  // the Task #518 fix touches.
  const SUBS_URL_RE = /\/public-api\/webhooks\/subscriptions\/stream/;
  const subsInstances = (): MockEventSource[] =>
    MockEventSource.instances.filter((es) => SUBS_URL_RE.test(es.url));

  it("opens an immediate fresh EventSource when 'online' fires while disconnected, instead of waiting on the exponential-backoff timer", async () => {
    renderPage();

    await waitFor(() => {
      expect(subsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = subsInstances()[0];
    expect(first.url).toMatch(/token=tok-task518/);

    await act(async () => {
      first.fireError();
    });
    expect(first.closed).toBe(true);
    expect(subsInstances().length).toBe(1);

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(subsInstances().length).toBe(2);
    const second = subsInstances()[1];
    expect(second.url).toMatch(/token=tok-task518/);
    expect(second.closed).toBe(false);

    await new Promise((r) => setTimeout(r, 50));
    expect(subsInstances().length).toBe(2);
  });

  it("opens an immediate fresh EventSource when the tab becomes visible while disconnected", async () => {
    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });

    renderPage();
    await waitFor(() => {
      expect(subsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = subsInstances()[0];

    await act(async () => {
      first.fireError();
    });
    expect(first.closed).toBe(true);
    expect(subsInstances().length).toBe(1);

    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(subsInstances().length).toBe(2);
    expect(subsInstances()[1].closed).toBe(false);
  });

  it("ignores 'online' / 'visibilitychange' while the SSE is currently live (no reconnect storm)", async () => {
    renderPage();
    await waitFor(() => {
      expect(subsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = subsInstances()[0];

    await act(async () => {
      first.fireReady();
    });

    Object.defineProperty(Document.prototype, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(subsInstances().length).toBe(1);
    expect(first.closed).toBe(false);
  });

  it("removes the 'online' / 'visibilitychange' listeners on unmount so they can't reconnect against a torn-down effect", async () => {
    const { unmount } = renderPage();
    await waitFor(() => {
      expect(subsInstances().length).toBeGreaterThanOrEqual(1);
    });
    const first = subsInstances()[0];
    await act(async () => {
      first.fireError();
    });
    expect(subsInstances().length).toBe(1);

    unmount();
    expect(first.closed).toBe(true);

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(subsInstances().length).toBe(1);
  });
});

// Task #497 — the audit history card surfaces a small "Reconnecting…"
// badge whenever the realtime SSE channel for shared-view events is
// down. The data still catches up via the 60s REST poll, but for up
// to a minute the panel LOOKS live while it isn't, so an admin can
// reasonably double-edit a shared view someone else just touched.
// These tests pin the badge to `sharedSseConnected`: visible when
// the SSE has not (yet) ack'd a `ready` frame, and gone the moment
// it does.
describe("WebhookSubscriptions realtime offline indicator", () => {
  beforeEach(() => {
    // Run with real timers so the SSE retry path's `setTimeout`
    // doesn't fire mid-test and reset things; this suite only
    // cares about the synchronous `setSharedSseConnected(...)`
    // edges, not the reconnect schedule.
    vi.useRealTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    authState.accessToken = null;
    sharedViewEventsHead = { events: [], nextCursor: 0, oldestId: null };
    sharedViewEventsOlder = {};
    sharedViewEventsToastPoll = null;
    sharedViewsRows = [];
    sharedViewEventsHeadShouldFail = false;
    // Task #524: reset the audit-history/filters fixture so a pinned
    // server bundle from one test doesn't bleed into the next.
    auditHistoryFiltersResponse = {
      filters: {
        actorUserId: null,
        viewName: "",
        action: "all",
        fromDate: "",
        toDate: "",
      },
    };
    subsListResponse = { rows: [] };
    // Task #1313: same reset as the other afterEach so the org-admin
    // delivery alert thresholds fixture doesn't leak between tests.
    deliveryAlertThresholdsResponse = defaultDeliveryAlertThresholdsResponse();
    deliveriesListResponse = {
      rows: [],
      total: 0,
      unfilteredTotal: 0,
      limit: 50,
      offset: 0,
    };
    toastSpy.mockClear();
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("shows the Reconnecting badge while the SSE channel hasn't connected", async () => {
    // No accessToken → the SSE useEffect bails out at the early
    // guard, so `sharedSseConnected` stays at its initial `false`.
    // The badge MUST surface in that state — that's the whole
    // point of Task #497, so an admin doesn't mistake "no fresh
    // row" for "no peer activity".
    renderPage();
    await screen.findByTestId("card-shared-view-history");
    expect(
      screen.getByTestId("badge-shared-view-history-realtime-offline"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("badge-shared-view-history-realtime-offline"),
    ).toHaveTextContent(/Reconnecting/i);
  });

  it("hides the badge once SSE 'ready' fires and brings it back on error", async () => {
    // Provide a token so the SSE useEffect actually creates the
    // EventSource (otherwise it bails before reaching `connect()`),
    // and stub a controllable EventSource so the test can flip the
    // `ready` / `onerror` lifecycle deterministically.
    authState.accessToken = "test-access-token";

    type Listener = (e: unknown) => void;
    // Track every fake EventSource the page constructs so the test
    // can reach into the latest one (the SSE useEffect tears down +
    // rebuilds on retry) and dispatch its captured listeners.
    const instances: FakeEventSource[] = [];
    class FakeEventSource {
      url: string;
      listeners: Record<string, Listener[]> = {};
      // The page assigns `es.onerror = () => { ... }` directly rather
      // than via addEventListener, so a plain mutable field is enough
      // to capture it for later replay from the test.
      onerror: ((e: unknown) => void) | null = null;
      close = vi.fn();
      constructor(url: string) {
        this.url = url;
        instances.push(this);
      }
      addEventListener(name: string, cb: Listener) {
        (this.listeners[name] ??= []).push(cb);
      }
      removeEventListener(name: string, cb: Listener) {
        const arr = this.listeners[name];
        if (!arr) return;
        const idx = arr.indexOf(cb);
        if (idx >= 0) arr.splice(idx, 1);
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);

    renderPage();
    await screen.findByTestId("card-shared-view-history");

    // Initial render: SSE hasn't dispatched `ready` yet, so the
    // badge should be visible — same state as test #1.
    expect(
      screen.getByTestId("badge-shared-view-history-realtime-offline"),
    ).toBeInTheDocument();
    // The page builds two EventSource connections — one for shared
    // saved-view events (the channel this badge tracks) and one for
    // public-API webhook deliveries. We only need to flip the first
    // one's lifecycle since `sharedSseConnected` is owned by that
    // useEffect alone.
    expect(instances.length).toBeGreaterThan(0);
    const sharedEsIdx = instances.findIndex((i) =>
      i.url.includes("/saved-views/events/stream"),
    );
    expect(sharedEsIdx).toBeGreaterThanOrEqual(0);

    // Dispatch the server's `ready` frame on the EventSource the
    // page constructed. The handler the page registered flips
    // `sharedSseConnected` to true, which should hide the badge.
    await act(async () => {
      const live = instances[sharedEsIdx];
      const cbs = live.listeners["ready"] ?? [];
      cbs.forEach((cb) => cb({}));
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("badge-shared-view-history-realtime-offline"),
      ).not.toBeInTheDocument();
    });

    // Simulate the socket dropping. The page's `onerror` handler
    // closes the source, flips `sharedSseConnected` back to false
    // and schedules a retry; the badge should reappear immediately.
    await act(async () => {
      const live = instances[sharedEsIdx];
      live.onerror?.({});
      // Yield once so React commits the false-state re-render
      // inside this act() block before waitFor starts polling.
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("badge-shared-view-history-realtime-offline"),
      ).toBeInTheDocument();
    });
  });

  // Task #521 — the bare "Reconnecting…" badge from Task #497 gives
    // admins no sense of HOW LONG the realtime channel has been quiet,
    // so triaging a quiet panel means opening dev tools to tell a 30s
    // proxy blip from a 10m token-expiry silence. The badge now carries
    // an elapsed-time hint of the form "offline 2m 14s" that ticks
    // every second and resets the moment SSE re-attaches. These tests
    // pin both the initial copy (driven by the offline-since timestamp
    // stamped on the falling edge) and the reset on reconnect.
    it("shows the elapsed offline time on the badge and ticks it forward", async () => {
      // Render under real timers (the page's React Query setup and the
      // findByTestId poll both depend on real timers to advance), then
      // pin `Date.now()` directly via a spy so we can simulate the
      // wall clock walking forward without having to wait whole real
      // seconds for the per-second interval to fire.
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(NOW);

      renderPage();
      await screen.findByTestId("card-shared-view-history");

      // First render after the falling-edge effect: the offline-since
      // stamp captured the same NOW the format call sees, so the badge
      // should read "offline 0s".
      await waitFor(() => {
        expect(
          screen.getByTestId("text-shared-view-history-realtime-offline-elapsed"),
        ).toHaveTextContent("offline 0s");
      });

      // Walk the clock forward by 134_000 ms (2m 14s). The format
      // helper reads Date.now() on every render, so once the per-second
      // tick interval fires the badge re-renders with the updated
      // elapsed copy from the task's worked example. The interval runs
      // on real time, so wait ~1.1s for it to fire at least once.
      nowSpy.mockReturnValue(NOW + 134_000);
      await waitFor(
        () => {
          expect(
            screen.getByTestId(
              "text-shared-view-history-realtime-offline-elapsed",
            ),
          ).toHaveTextContent("offline 2m 14s");
        },
        { timeout: 3000 },
      );

      // And one more bucket up — 3_700_000 ms lands in the ≥1h branch
      // and should format as "offline 1h 1m", proving the helper's
      // three bucket boundaries are wired up end-to-end through the
      // badge.
      nowSpy.mockReturnValue(NOW + 3_700_000);
      await waitFor(
        () => {
          expect(
            screen.getByTestId(
              "text-shared-view-history-realtime-offline-elapsed",
            ),
          ).toHaveTextContent("offline 1h 1m");
        },
        { timeout: 3000 },
      );

      nowSpy.mockRestore();
    });

    it("resets the offline-since timer when SSE reconnects, then restamps on the next drop", async () => {
      // This test exercises the round-trip: offline → connected (badge
      // gone, timer cleared) → offline again (badge back, elapsed copy
      // restarts at 0s rather than continuing from the previous gap).
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(NOW);

      authState.accessToken = "test-access-token";

      type Listener = (e: unknown) => void;
      const instances: FakeEventSource[] = [];
      class FakeEventSource {
        url: string;
        listeners: Record<string, Listener[]> = {};
        onerror: ((e: unknown) => void) | null = null;
        close = vi.fn();
        constructor(url: string) {
          this.url = url;
          instances.push(this);
        }
        addEventListener(name: string, cb: Listener) {
          (this.listeners[name] ??= []).push(cb);
        }
        removeEventListener(name: string, cb: Listener) {
          const arr = this.listeners[name];
          if (!arr) return;
          const idx = arr.indexOf(cb);
          if (idx >= 0) arr.splice(idx, 1);
        }
      }
      vi.stubGlobal("EventSource", FakeEventSource);

      renderPage();
      await screen.findByTestId("card-shared-view-history");

      // We're already offline on mount; the offline-since stamp
      // captured NOW and the format call sees NOW, so the badge
      // should read "offline 0s".
      await waitFor(() => {
        expect(
          screen.getByTestId("text-shared-view-history-realtime-offline-elapsed"),
        ).toHaveTextContent("offline 0s");
      });

      // SSE comes up: the `ready` listener flips sharedSseConnected
      // to true, the badge disappears and the offline-since stamp is
      // cleared so the NEXT drop starts the timer from zero rather
      // than the cumulative previous gap.
      const sharedEsIdx = instances.findIndex((i) =>
        i.url.includes("/saved-views/events/stream"),
      );
      expect(sharedEsIdx).toBeGreaterThanOrEqual(0);
      await act(async () => {
        const live = instances[sharedEsIdx];
        (live.listeners["ready"] ?? []).forEach((cb) => cb({}));
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          screen.queryByTestId("badge-shared-view-history-realtime-offline"),
        ).not.toBeInTheDocument();
      });

      // Jump the simulated wall clock forward by a full minute while
      // we're connected. The offline-since stamp must NOT survive
      // across a reconnect — so when we drop again the new elapsed
      // copy should restart at 0s, not jump to "1m 0s" from
      // cumulative wall-clock drift.
      nowSpy.mockReturnValue(NOW + 65_000);

      await act(async () => {
        const live = instances[sharedEsIdx];
        live.onerror?.({});
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          screen.getByTestId("text-shared-view-history-realtime-offline-elapsed"),
        ).toHaveTextContent("offline 0s");
      });

      nowSpy.mockRestore();
    });

    // Task #522 — the same SSE channel that powers the audit card's
    // Reconnecting badge also drives the saved-views chip row's
    // "Editing now" presence chips and the live shared_view_event
    // toasts. When that socket drops the chip row goes silently stale,
    // so we surface a matching "Realtime offline" indicator next to the
    // "Saved views" label. These tests pin that indicator to the same
    // `sharedSseConnected` state as the audit-card badge.
    it("Task #522: shows the chip-row Realtime offline indicator while the SSE channel hasn't connected", async () => {
      renderPage();
      await screen.findByTestId("card-shared-view-history");
      const chipRowIndicator = screen.getByTestId(
        "status-saved-views-chip-row-realtime-offline",
      );
      expect(chipRowIndicator).toBeInTheDocument();
      expect(chipRowIndicator).toHaveTextContent(/Realtime offline/i);
      // Pinned to the same state as the audit card — both should be
      // visible together when SSE is offline.
      expect(
        screen.getByTestId("badge-shared-view-history-realtime-offline"),
      ).toBeInTheDocument();
    });

    it("Task #522: hides the chip-row Realtime offline indicator once SSE 'ready' fires and brings it back on error", async () => {
      authState.accessToken = "test-access-token";

      type Listener = (e: unknown) => void;
      const instances: FakeEventSource[] = [];
      class FakeEventSource {
        url: string;
        listeners: Record<string, Listener[]> = {};
        onerror: ((e: unknown) => void) | null = null;
        close = vi.fn();
        constructor(url: string) {
          this.url = url;
          instances.push(this);
        }
        addEventListener(name: string, cb: Listener) {
          (this.listeners[name] ??= []).push(cb);
        }
        removeEventListener(name: string, cb: Listener) {
          const arr = this.listeners[name];
          if (!arr) return;
          const idx = arr.indexOf(cb);
          if (idx >= 0) arr.splice(idx, 1);
        }
      }
      vi.stubGlobal("EventSource", FakeEventSource);

      renderPage();
      await screen.findByTestId("card-shared-view-history");

      expect(
        screen.getByTestId("status-saved-views-chip-row-realtime-offline"),
      ).toBeInTheDocument();

      const sharedEsIdx = instances.findIndex((i) =>
        i.url.includes("/saved-views/events/stream"),
      );
      expect(sharedEsIdx).toBeGreaterThanOrEqual(0);

      await act(async () => {
        const live = instances[sharedEsIdx];
        const cbs = live.listeners["ready"] ?? [];
        cbs.forEach((cb) => cb({}));
      });

      await waitFor(() => {
        expect(
          screen.queryByTestId("status-saved-views-chip-row-realtime-offline"),
        ).not.toBeInTheDocument();
      });

      await act(async () => {
        const live = instances[sharedEsIdx];
        live.onerror?.({});
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          screen.getByTestId("status-saved-views-chip-row-realtime-offline"),
        ).toBeInTheDocument();
      });
    });

    it("Task #522: surfaces the Realtime offline indicator in the Save view dialog header and clears it once SSE reconnects", async () => {
      authState.accessToken = "test-access-token";

      type Listener = (e: unknown) => void;
      const instances: FakeEventSource[] = [];
      class FakeEventSource {
        url: string;
        listeners: Record<string, Listener[]> = {};
        onerror: ((e: unknown) => void) | null = null;
        close = vi.fn();
        constructor(url: string) {
          this.url = url;
          instances.push(this);
        }
        addEventListener(name: string, cb: Listener) {
          (this.listeners[name] ??= []).push(cb);
        }
        removeEventListener(name: string, cb: Listener) {
          const arr = this.listeners[name];
          if (!arr) return;
          const idx = arr.indexOf(cb);
          if (idx >= 0) arr.splice(idx, 1);
        }
      }
      vi.stubGlobal("EventSource", FakeEventSource);

      // The "Save view" button is only enabled when at least one of
      // sort / minMb / minRows is set; mirror the pattern used by the
      // Task #327 test above so the dialog opens cleanly.
      window.history.replaceState(null, "", "/?subSort=bytes_desc");

      const user = userEvent.setup();
      renderPage();
      await screen.findByTestId("card-shared-view-history");

      // Open the Save view dialog. SSE hasn't dispatched `ready` yet,
      // so the dialog's header indicator should be visible.
      await user.click(await screen.findByTestId("button-save-subs-view"));
      const dialog = await screen.findByTestId("dialog-save-subs-view");
      expect(
        within(dialog).getByTestId("status-save-view-dialog-realtime-offline"),
      ).toBeInTheDocument();
      expect(
        within(dialog).getByTestId("status-save-view-dialog-realtime-offline"),
      ).toHaveTextContent(/Realtime offline/i);

      // Flip the shared SSE to ready; the in-dialog indicator should
      // disappear without the dialog closing.
      const sharedEsIdx = instances.findIndex((i) =>
        i.url.includes("/saved-views/events/stream"),
      );
      expect(sharedEsIdx).toBeGreaterThanOrEqual(0);
      await act(async () => {
        const live = instances[sharedEsIdx];
        const cbs = live.listeners["ready"] ?? [];
        cbs.forEach((cb) => cb({}));
      });

      await waitFor(() => {
        expect(
          within(dialog).queryByTestId(
            "status-save-view-dialog-realtime-offline",
          ),
        ).not.toBeInTheDocument();
      });

      // Drop the socket again — the dialog's indicator should come
      // back as the shared SSE flag flips to false.
      await act(async () => {
        const live = instances[sharedEsIdx];
        live.onerror?.({});
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          within(dialog).getByTestId("status-save-view-dialog-realtime-offline"),
        ).toBeInTheDocument();
      });
    });

    // Task #524 — the chip-row "Realtime offline" indicator (Task #522)
    // started out as a bare label that, like the audit card before
    // Task #521, gave admins no sense of HOW LONG the presence channel
    // had been silent. The indicator now carries the same elapsed-time
    // hint as the audit card, driven by the same `sharedSseOfflineSince`
    // stamp and `formatSseOfflineFor` formatter, ticking every second
    // and clearing the moment SSE reattaches. This test pins the copy
    // on the chip-row presence surface.
    it("Task #524: shows the elapsed offline time on the chip-row presence indicator and ticks it forward", async () => {
      // Real timers (page React Query + findByTestId poll depend on
      // them); pin Date.now() via a spy to walk the wall clock without
      // waiting whole real seconds for the per-second tick interval.
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(NOW);

      renderPage();
      await screen.findByTestId("card-shared-view-history");

      // First render after the falling-edge effect: the offline-since
      // stamp captured the same NOW the format call sees, so the
      // chip-row elapsed copy should read "offline 0s".
      await waitFor(() => {
        expect(
          screen.getByTestId(
            "text-saved-views-chip-row-realtime-offline-elapsed",
          ),
        ).toHaveTextContent("offline 0s");
      });

      // Walk the clock forward 2m 14s — the per-second tick re-renders
      // the chip row with the updated elapsed copy.
      nowSpy.mockReturnValue(NOW + 134_000);
      await waitFor(
        () => {
          expect(
            screen.getByTestId(
              "text-saved-views-chip-row-realtime-offline-elapsed",
            ),
          ).toHaveTextContent("offline 2m 14s");
        },
        { timeout: 3000 },
      );

      // The wrapping label still reads "Realtime offline" so the
      // Task #522 contract holds alongside the new elapsed hint.
      expect(
        screen.getByTestId("status-saved-views-chip-row-realtime-offline"),
      ).toHaveTextContent(/Realtime offline/i);

      nowSpy.mockRestore();
    });

    // Task #1429 — the live shared_view_event toasts go completely
    // silent when the shared SSE channel drops, so an admin can't tell
    // "nothing happened" from "I'm disconnected". A companion persistent
    // "Realtime offline" toast is raised while `sharedSseConnected` is
    // false and torn down the instant the socket reattaches. This pins
    // that toast-side hint to the same shared SSE state as the audit-card
    // badge and chip-row indicator above.
    it("Task #1429: raises a persistent 'Realtime offline' toast while the shared SSE is down and dismisses it once it reconnects", async () => {
      authState.accessToken = "test-access-token";

      // The companion toast keeps a handle so it can dismiss itself on
      // reconnect, so the spy must return a useToast-shaped object
      // (default impl returns undefined).
      const offlineToastDismiss = vi.fn();
      const offlineToastUpdate = vi.fn();
      toastSpy.mockImplementation(() => ({
        id: "realtime-offline-toast",
        dismiss: offlineToastDismiss,
        update: offlineToastUpdate,
      }));

      type Listener = (e: unknown) => void;
      const instances: FakeEventSource[] = [];
      class FakeEventSource {
        url: string;
        listeners: Record<string, Listener[]> = {};
        onerror: ((e: unknown) => void) | null = null;
        close = vi.fn();
        constructor(url: string) {
          this.url = url;
          instances.push(this);
        }
        addEventListener(name: string, cb: Listener) {
          (this.listeners[name] ??= []).push(cb);
        }
        removeEventListener(name: string, cb: Listener) {
          const arr = this.listeners[name];
          if (!arr) return;
          const idx = arr.indexOf(cb);
          if (idx >= 0) arr.splice(idx, 1);
        }
      }
      vi.stubGlobal("EventSource", FakeEventSource);

      renderPage();
      await screen.findByTestId("card-shared-view-history");

      // SSE hasn't dispatched `ready`, so the companion toast must be
      // raised with the "Realtime offline" hint.
      await waitFor(() => {
        expect(toastSpy).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Realtime offline" }),
        );
      });

      const sharedEsIdx = instances.findIndex((i) =>
        i.url.includes("/saved-views/events/stream"),
      );
      expect(sharedEsIdx).toBeGreaterThanOrEqual(0);

      // Reconnect: the companion toast must dismiss itself the moment
      // the shared SSE flips to connected.
      await act(async () => {
        const live = instances[sharedEsIdx];
        const cbs = live.listeners["ready"] ?? [];
        cbs.forEach((cb) => cb({}));
      });

      await waitFor(() => {
        expect(offlineToastDismiss).toHaveBeenCalled();
      });

      // Drop the socket again — a fresh offline toast should be raised.
      toastSpy.mockClear();
      await act(async () => {
        const live = instances[sharedEsIdx];
        live.onerror?.({});
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(toastSpy).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Realtime offline" }),
        );
      });
    });
  });

  // Task #521 — pin the elapsed-time helper itself, independent of the
  // React badge wiring above. The bucket boundaries (<60s / <60m / ≥60m)
  // are the load-bearing contract for the admin-facing copy, so a unit
  // test here catches refactors that change the format string without
  // having to spin up the full page render.
  describe("formatSseOfflineFor", () => {
    it("formats sub-minute gaps as bare seconds", () => {
      expect(formatSseOfflineFor(0)).toBe("offline 0s");
      expect(formatSseOfflineFor(14_000)).toBe("offline 14s");
      expect(formatSseOfflineFor(59_999)).toBe("offline 59s");
    });

    it("formats sub-hour gaps as Nm Ss including the worked-example case from the task", () => {
      // The task description literally calls out "Reconnecting (offline
      // 2m 14s)" as the desired admin-facing copy.
      expect(formatSseOfflineFor(60_000)).toBe("offline 1m 0s");
      expect(formatSseOfflineFor(134_000)).toBe("offline 2m 14s");
      expect(formatSseOfflineFor(3_599_000)).toBe("offline 59m 59s");
    });

    it("formats hour-plus gaps as Nh Mm and clamps weird inputs to 0s", () => {
      expect(formatSseOfflineFor(3_600_000)).toBe("offline 1h 0m");
      expect(formatSseOfflineFor(3_900_000)).toBe("offline 1h 5m");
      // Negative / NaN guards: a system-clock skew between the
      // offline-since stamp and Date.now() must not render "offline
      // -3s" to admins.
      expect(formatSseOfflineFor(-3_000)).toBe("offline 0s");
      expect(formatSseOfflineFor(Number.NaN)).toBe("offline 0s");
  });
});

// RTL coverage for the chip-row "Unhide all" undo toast wired up in
// WebhookSubscriptions.tsx. The server contract is already pinned by
// the integration tests in
// artifacts/api-server/src/__tests__/webhook-saved-views-prefs.integration.test.ts;
// this suite locks down the matching client wiring.
describe("Task #676: chip-row Unhide-all undo toast wiring", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.setSystemTime(NOW);
    window.localStorage.clear();
    mockSharedRows = null;
    // The success path does `const t = toast({...}); ... t.dismiss()`
    // when the user clicks Undo, so the spy must return a richer
    // useToast-shaped object instead of the default `undefined`.
    toastSpy.mockImplementation(() => ({
      id: "toast-id",
      dismiss: vi.fn(),
      update: vi.fn(),
    }));
    // jsdom doesn't implement scrollIntoView or the pointer-capture
    // APIs Radix's dialog/toast pull from the Pointer Events spec.
    const protoAny = Element.prototype as unknown as Record<
      string,
      unknown
    >;
    if (typeof protoAny.scrollIntoView !== "function") {
      protoAny.scrollIntoView = () => {};
    }
    if (typeof protoAny.hasPointerCapture !== "function") {
      protoAny.hasPointerCapture = () => false;
    }
    if (typeof protoAny.releasePointerCapture !== "function") {
      protoAny.releasePointerCapture = () => {};
    }
  });

  afterEach(() => {
    cleanup();
    sharedPrefsBulkHandler = null;
    sharedPrefsBulkUndoHandler = null;
    mockSharedRows = null;
    window.localStorage.clear();
    toastSpy.mockReset();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  // Two hidden shared rows: above the `hiddenShared.length > 1` gate
  // that surfaces "Unhide all", below UNHIDE_ALL_CONFIRM_THRESHOLD (5)
  // so the click goes straight through the bulk mutation.
  function seedHiddenSharedRows(names: string[]): void {
    const seeded = names.map((name) => ({
      name,
      subSort: null,
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      scope: "org",
      pinned: false,
      hidden: true,
      authorUserId: 2,
      authorName: "Other",
    }));
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify(seeded),
    );
  }

  // The toast `action` element produced by the page is a bare
  // <UndoCountdownAction />, which renders a Radix ToastAction. Radix
  // requires a Toast.Root inside a ToastProvider for Action to mount,
  // so we wrap the captured element here. Mirrors the harness used by
  // the unit-level test in components/ui/__tests__/undo-countdown-action.test.tsx.
  async function mountToastAction(action: ReactNode) {
    const ToastPrimitives = await import("@radix-ui/react-toast");
    return render(
      <ToastPrimitives.Provider>
        <ToastPrimitives.Root open>{action as ReactElement}</ToastPrimitives.Root>
        <ToastPrimitives.Viewport />
      </ToastPrimitives.Provider>,
    );
  }

  // Stage a successful bulk-PUT response. `undoToken` is parameterised
  // so the noop-unhide test can null it out and assert suppression.
  function stageBulkPut(opts: { undoToken: string | null }): void {
    sharedPrefsBulkHandler = async ({ names }) => {
      const refreshed = names.map((name) => ({
        name,
        subSort: null,
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        scope: "org",
        pinned: false,
        hidden: false,
        authorUserId: 2,
        authorName: "Other",
      }));
      return new Response(
        JSON.stringify({ rows: refreshed, undoToken: opts.undoToken }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
  }

  // The "Unhide all" button lives inside the Manage views dialog,
  // reached from the chip-row "N hidden" entry point.
  async function openHiddenSharedSection(
    user: ReturnType<typeof userEvent.setup>,
  ): Promise<void> {
    const entryBtn = await screen.findByTestId(
      "button-show-hidden-shared-views",
    );
    await user.click(entryBtn);
    await screen.findByTestId("block-hidden-shared-views");
  }

  // All-success case is silent: no toast fires when every chip
  // comes back.
  it("suppresses the success toast on a fully-successful bulk unhide (all-success is silent)", async () => {
    seedHiddenSharedRows(["OrgAlpha", "OrgBravo"]);
    stageBulkPut({ undoToken: "tok-undo-success" });

    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

    const user = userEvent.setup();
    renderPage();

    await openHiddenSharedSection(user);
    const unhideAll = await screen.findByTestId(
      "button-unhide-all-shared-views",
    );
    await user.click(unhideAll);

    // Wait for the bulk PUT to land + onSuccess to flush.
    await waitFor(() => {
      const putCall = authFetchMock.mock.calls.find(
        ([url, init]) =>
          typeof url === "string" &&
          url.includes("/saved-views/shared-prefs-bulk") &&
          !url.includes("/undo") &&
          (init as RequestInit | undefined)?.method?.toUpperCase() === "PUT",
      );
      expect(putCall).toBeTruthy();
    });
    await Promise.resolve();
    await Promise.resolve();

    const anyToast = toastSpy.mock.calls.find(([opts]) => {
      const title = (opts as { title?: string } | undefined)?.title ?? "";
      return (
        title === "Hidden shared views restored" ||
        /^Restored \d+ of \d+ hidden shared views$/.test(title)
      );
    });
    expect(anyToast).toBeUndefined();
  });

  it("suppresses the success toast when the bulk PUT returns no undoToken (noop unhide)", async () => {
    seedHiddenSharedRows(["OrgAlpha", "OrgBravo"]);
    stageBulkPut({ undoToken: null });

    // Wait on the bulk PUT directly — the no-op refetch leaves no UI
    // side-effect we could otherwise key on.
    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

    const user = userEvent.setup();
    renderPage();

    await openHiddenSharedSection(user);
    const unhideAll = await screen.findByTestId(
      "button-unhide-all-shared-views",
    );
    await user.click(unhideAll);

    await waitFor(() => {
      const putCall = authFetchMock.mock.calls.find(
        ([url, init]) =>
          typeof url === "string" &&
          url.includes("/saved-views/shared-prefs-bulk") &&
          !url.includes("/undo") &&
          (init as RequestInit | undefined)?.method?.toUpperCase() === "PUT",
      );
      expect(putCall).toBeTruthy();
    });

    // Flush React Query's onSuccess so a regression that wired Undo
    // without the undoToken gate would have fired by now.
    await Promise.resolve();
    await Promise.resolve();

    const restored = toastSpy.mock.calls.find(
      ([opts]) =>
        (opts as { title?: string } | undefined)?.title ===
        "Hidden shared views restored",
    );
    expect(restored).toBeUndefined();
  });

  // Partial-success: server reports skipped chips → "Restored X of
  // Y" toast, skipped names enqueued for retry, Undo still mounts.
  it("surfaces a partial-success toast and queues skipped chips for retry", async () => {
    seedHiddenSharedRows(["OrgAlpha", "OrgBravo", "OrgCharlie"]);
    sharedPrefsBulkHandler = async ({ names }) => {
      const skipped = names.slice(0, 1);
      const updated = names.slice(1);
      const refreshed = updated.map((name) => ({
        name,
        subSort: null,
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        scope: "org",
        pinned: false,
        hidden: false,
        authorUserId: 2,
        authorName: "Other",
      }));
      return new Response(
        JSON.stringify({
          rows: refreshed,
          undoToken: "tok-undo-partial",
          updated,
          skipped,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const user = userEvent.setup();
    renderPage();

    await openHiddenSharedSection(user);
    const unhideAll = await screen.findByTestId(
      "button-unhide-all-shared-views",
    );
    await user.click(unhideAll);

    await waitFor(() => {
      const partial = toastSpy.mock.calls.find(
        ([opts]) =>
          (opts as { title?: string } | undefined)?.title ===
          "Restored 2 of 3 hidden shared views",
      );
      expect(partial).toBeTruthy();
    });

    const partialOpts = toastSpy.mock.calls.find(
      ([opts]) =>
        (opts as { title?: string } | undefined)?.title ===
        "Restored 2 of 3 hidden shared views",
    )![0] as {
      title?: string;
      description?: string;
      action?: ReactNode;
      variant?: string;
    };
    expect(partialOpts.description).toBe(
      "1 chip will retry automatically.",
    );
    expect(partialOpts.variant).not.toBe("destructive");
    expect(partialOpts.action).toBeTruthy();

    // The all-success copy must NOT also fire.
    const allSuccess = toastSpy.mock.calls.find(
      ([opts]) =>
        (opts as { title?: string } | undefined)?.title ===
        "Hidden shared views restored",
    );
    expect(allSuccess).toBeUndefined();

    // The skipped chip must land in the persisted pendingSyncOps
    // queue (the same one per-chip Unhide failures use) so the
    // backoff useEffect actually retries it. Asserting on the LS
    // mirror gives a stable, post-render signal that doesn't race
    // the retry timers.
    await waitFor(() => {
      const raw = window.localStorage.getItem(
        "hims.webhookSubs.pendingSyncOps",
      );
      expect(raw).toBeTruthy();
      const queue = JSON.parse(raw!) as Array<{
        id: string;
        op: { type: string; name?: string; hidden?: boolean };
      }>;
      const queued = queue.find(
        (q) =>
          q.op.type === "sharedPref" &&
          q.op.name === "OrgAlpha" &&
          q.op.hidden === false,
      );
      expect(queued).toBeTruthy();
    });

    // No double-dispatch: the skipped chip must NOT also have been
    // fired through the per-chip `sharedPrefMut` PUT directly. It's
    // only queued; the backoff useEffect owns the retry.
    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;
    const perChipUnhide = authFetchMock.mock.calls.find(
      ([url, init]) =>
        typeof url === "string" &&
        url.includes("/saved-views/shared-prefs/OrgAlpha") &&
        !url.includes("-bulk") &&
        (init as RequestInit | undefined)?.method?.toUpperCase() === "PUT",
    );
    expect(perChipUnhide).toBeUndefined();
  });

  // All-skipped edge case: no undoToken, partial toast still
  // fires without an Undo button, every chip enqueued for retry.
  it("surfaces the partial toast even when every chip was skipped (no undoToken)", async () => {
    seedHiddenSharedRows(["OrgAlpha", "OrgBravo"]);
    sharedPrefsBulkHandler = async ({ names }) => {
      return new Response(
        JSON.stringify({
          rows: [],
          undoToken: null,
          updated: [],
          skipped: names,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const user = userEvent.setup();
    renderPage();

    await openHiddenSharedSection(user);
    const unhideAll = await screen.findByTestId(
      "button-unhide-all-shared-views",
    );
    await user.click(unhideAll);

    await waitFor(() => {
      const partial = toastSpy.mock.calls.find(
        ([opts]) =>
          (opts as { title?: string } | undefined)?.title ===
          "Restored 0 of 2 hidden shared views",
      );
      expect(partial).toBeTruthy();
    });

    const partialOpts = toastSpy.mock.calls.find(
      ([opts]) =>
        (opts as { title?: string } | undefined)?.title ===
        "Restored 0 of 2 hidden shared views",
    )![0] as {
      description?: string;
      action?: ReactNode;
      variant?: string;
    };
    expect(partialOpts.description).toBe(
      "2 chips will retry automatically.",
    );
    expect(partialOpts.variant).not.toBe("destructive");
    // No undoToken → no Undo button (nothing to undo).
    expect(partialOpts.action == null || partialOpts.action === false).toBe(
      true,
    );

    await waitFor(() => {
      const raw = window.localStorage.getItem(
        "hims.webhookSubs.pendingSyncOps",
      );
      expect(raw).toBeTruthy();
      const queue = JSON.parse(raw!) as Array<{
        id: string;
        op: { type: string; name?: string; hidden?: boolean };
      }>;
      const names = queue
        .filter((q) => q.op.type === "sharedPref" && q.op.hidden === false)
        .map((q) => q.op.name)
        .sort();
      expect(names).toEqual(["OrgAlpha", "OrgBravo"]);
    });
  });

  // One case per server error code so a partial regression surfaces
  // as a single failing case rather than collapsing all three.
  it.each([
    [
      "undo_expired",
      "The undo window has expired — those chips are visible for good now.",
    ],
    [
      "undo_consumed",
      "That undo has already been used (or the link is no longer valid). The chip row is up to date.",
    ],
    [
      "undo_not_yours",
      "That undo link belongs to a different admin and can't be used from this account.",
    ],
  ])(
    "maps the `%s` 410 from the undo POST to its tailored destructive-toast description",
    async (code, expectedDescription) => {
      // Stage one skipped chip so the partial toast (and Undo
      // button) mounts; then drive the 410 through it.
      seedHiddenSharedRows(["OrgAlpha", "OrgBravo", "OrgCharlie"]);
      sharedPrefsBulkHandler = async ({ names }) => {
        const skipped = names.slice(0, 1);
        const updated = names.slice(1);
        const refreshed = updated.map((name) => ({
          name,
          subSort: null,
          minMb: "",
          minRows: "",
          subUrlQuery: "",
          scope: "org",
          pinned: false,
          hidden: false,
          authorUserId: 2,
          authorName: "Other",
        }));
        return new Response(
          JSON.stringify({
            rows: refreshed,
            undoToken: `tok-undo-${code}`,
            updated,
            skipped,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      };
      sharedPrefsBulkUndoHandler = async () =>
        new Response(JSON.stringify({ error: code }), {
          status: 410,
          headers: { "Content-Type": "application/json" },
        });

      const user = userEvent.setup();
      renderPage();

      await openHiddenSharedSection(user);
      const unhideAll = await screen.findByTestId(
        "button-unhide-all-shared-views",
      );
      await user.click(unhideAll);

      await waitFor(() => {
        const restored = toastSpy.mock.calls.find(
          ([opts]) =>
            (opts as { title?: string } | undefined)?.title ===
            "Restored 2 of 3 hidden shared views",
        );
        expect(restored).toBeTruthy();
      });

      const restoredOpts = toastSpy.mock.calls.find(
        ([opts]) =>
          (opts as { title?: string } | undefined)?.title ===
          "Restored 2 of 3 hidden shared views",
      )![0] as { action?: ReactNode };

      const action = await mountToastAction(restoredOpts.action);
      const undoBtn = action.getByTestId("button-undo-unhide-all-shared-views");
      await user.click(undoBtn);

      await waitFor(() => {
        const failureCall = toastSpy.mock.calls.find(
          ([opts]) =>
            (opts as { title?: string; variant?: string } | undefined)
              ?.title === "Couldn't undo the bulk unhide" &&
            (opts as { variant?: string } | undefined)?.variant ===
              "destructive",
        );
        expect(failureCall).toBeTruthy();
        expect(
          (failureCall![0] as { description?: string }).description,
        ).toBe(expectedDescription);
      });

      action.unmount();
    },
  );
});

describe("Task #708: org-name link in filter-rescue digest history", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.setSystemTime(NOW);
    window.localStorage.clear();
    window.history.replaceState(null, "", "/admin/webhooks");
    mockedRoles.push("org_admin");
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockedRoles.length = 0;
    filterRescueDigestLogEntries = [];
    window.history.replaceState(null, "", "/admin/webhooks");
  });

  it("renders the org name as an accessible anchor to /admin/webhooks?orgId=N for active orgs", async () => {
    filterRescueDigestLogEntries = [
      {
        orgId: 42,
        orgName: "Acme Hospital",
        periodId: "2026-W17",
        comboCount: 3,
        deliveriesTotal: 9,
        subscriptionsTotal: 4,
        recipientCount: 2,
        status: "send_failed",
        sentAt: new Date(NOW - 60_000).toISOString(),
      },
    ];

    renderPage();

    const link = await screen.findByTestId(
      "link-filter-rescue-digest-log-org-0",
    );
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/admin/webhooks?orgId=42");
    expect(
      within(link).getByTestId("text-filter-rescue-digest-log-org-name-0"),
    ).toHaveTextContent("Acme Hospital");
    expect(link).toHaveAttribute(
      "aria-label",
      "Open Webhooks admin page for Acme Hospital",
    );
  });

  it("activating the link navigates to /admin/webhooks with the org scoped via ?orgId", async () => {
    filterRescueDigestLogEntries = [
      {
        orgId: 42,
        orgName: "Acme Hospital",
        periodId: "2026-W17",
        comboCount: 3,
        deliveriesTotal: 9,
        subscriptionsTotal: 4,
        recipientCount: 2,
        status: "send_failed",
        sentAt: new Date(NOW - 60_000).toISOString(),
      },
    ];

    const pushSpy = vi.spyOn(window.history, "pushState");
    renderPage();

    const link = await screen.findByTestId(
      "link-filter-rescue-digest-log-org-0",
    );
    fireEvent.click(link);

    // wouter delegates to history.pushState; the recorded URL must
    // reach /admin/webhooks scoped to the row's org.
    expect(pushSpy).toHaveBeenCalled();
    const lastCall = pushSpy.mock.calls.at(-1)!;
    const target = String(lastCall[2] ?? "");
    expect(target).toContain("/admin/webhooks");
    expect(target).toContain("orgId=42");
    pushSpy.mockRestore();
  });

  it("suppresses the link for deleted/inactive orgs (orgName === null)", async () => {
    filterRescueDigestLogEntries = [
      {
        orgId: 99,
        orgName: null,
        periodId: "2026-W17",
        comboCount: 1,
        deliveriesTotal: 2,
        subscriptionsTotal: 1,
        recipientCount: 0,
        status: "send_failed",
        sentAt: new Date(NOW - 120_000).toISOString(),
      },
    ];

    renderPage();

    const fallback = await screen.findByTestId(
      "text-filter-rescue-digest-log-org-deleted-0",
    );
    expect(fallback).toHaveTextContent("#99 (deleted)");
    expect(
      screen.queryByTestId("link-filter-rescue-digest-log-org-0"),
    ).toBeNull();
  });
});

describe("Task #708: super-admin act-as banner on Webhooks admin page", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.setSystemTime(NOW);
    window.localStorage.clear();
    window.history.replaceState(null, "", "/admin/webhooks?orgId=42");
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockedRoles.length = 0;
    window.history.replaceState(null, "", "/admin/webhooks");
  });

  it("renders the banner and a Clear link when ?orgId=N is set for a super_admin", async () => {
    mockedRoles.push("super_admin");

    renderPage();

    const banner = await screen.findByTestId("banner-webhooks-act-as-org");
    expect(banner).toHaveAttribute("role", "status");
    expect(banner).toHaveAttribute("aria-live", "polite");
    expect(
      within(banner).getByTestId("text-webhooks-act-as-org-id"),
    ).toHaveTextContent("#42");

    const clear = within(banner).getByTestId(
      "link-clear-webhooks-act-as-org",
    );
    expect(clear.tagName).toBe("A");
    expect(clear.getAttribute("href")).toBe("/admin/webhooks");
  });

  it("does not render the banner for non-super_admin roles even when ?orgId=N is set", async () => {
    mockedRoles.push("org_admin");

    renderPage();

    await screen.findByText(/Webhook Subscriptions/i);
    expect(
      screen.queryByTestId("banner-webhooks-act-as-org"),
    ).toBeNull();
  });

  it("does not render the banner when the URL has no ?orgId, even for super_admin", async () => {
    mockedRoles.push("super_admin");
    window.history.replaceState(null, "", "/admin/webhooks");

    renderPage();

    await screen.findByText(/Webhook Subscriptions/i);
    expect(
      screen.queryByTestId("banner-webhooks-act-as-org"),
    ).toBeNull();
  });

  it("invalidates cached queries when the act-as org changes via in-page navigation", async () => {
    mockedRoles.push("super_admin");
    window.history.replaceState(null, "", "/admin/webhooks");

    const { qc } = renderPage();
    await screen.findByText(/Webhook Subscriptions/i);

    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Wouter patches history.pushState/replaceState to fan out to its
    // location subscribers, so updating the URL is enough to flip
    // `useSearch()` and trigger the page's invalidation effect.
    await act(async () => {
      window.history.pushState(null, "", "/admin/webhooks?orgId=42");
    });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalled();
    });
    // The banner should now reflect the new act-as scope.
    expect(
      await screen.findByTestId("banner-webhooks-act-as-org"),
    ).toBeInTheDocument();
  });
});

// ── Task #250 ─────────────────────────────────────────────────────────
// "Slow `/v1/bills` calls" audit-log card sits next to Recent
// deliveries. The card is gated by role only on the *write* path
// (Save button), so the read assertions run against the suite-wide
// branch-admin fixture. The Save-flow test pushes "org_admin" into
// `mockedRoles` for the duration of that case (the harness's
// afterEach already clears `mockedRoles` between tests).
describe("Task #250: slow /v1/bills audit-log card", () => {
  beforeEach(() => {
    // Defend against the previous suite leaving fake timers active
    // (a few of the act-as banner cases ahead of us mount fake
    // timers but don't always tear them down before vitest hands
    // control to the next describe block). Without this guard
    // `setSystemTime was called already` blows up on the very first
    // test in this block.
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    toastSpy.mockClear();
    mockedRoles.length = 0;
    slowQueriesListResponse = { rows: [], total: 0, limit: 25, offset: 0 };
    slowQueriesConfig = { thresholdMs: 250, sampleRate: 1, retentionDays: 30 };
    slowQueriesRetentionStats = {
      retentionDays: 30,
      purgeIntervalMs: 3_600_000,
      lastPurgeAt: null,
      lastPurgeCleared: 0,
      cumulativeCleared: 0,
      totalRows: 0,
      bytesHeld: 0,
    };
    slowQueriesConfigPuts = [];
    slowQueryDetailById = {};
  });

  it("seeds the threshold + sample-rate inputs from the per-org server config", async () => {
    slowQueriesConfig = { thresholdMs: 500, sampleRate: 0.25, retentionDays: 30 };
    renderPage();

    const threshold = (await screen.findByTestId(
      "input-slow-threshold-ms",
    )) as HTMLInputElement;
    const rate = (await screen.findByTestId(
      "input-slow-sample-rate",
    )) as HTMLInputElement;
    await waitFor(() => {
      expect(threshold.value).toBe("500");
      expect(rate.value).toBe("0.25");
    });
  });

  it("renders the empty-state copy when no slow calls have been recorded", async () => {
    renderPage();
    const card = await screen.findByTestId("card-slow-bills-queries");
    expect(within(card).getByTestId("text-slow-empty")).toBeInTheDocument();
    expect(within(card).queryByTestId("table-slow-queries")).toBeNull();
  });

  it("renders rows from the audit log with plan summary, db-time, branch and a Seq-Scan badge", async () => {
    slowQueriesListResponse = {
      rows: [
        {
          id: 7,
          branch_id: 1,
          api_key_id: 42,
          api_key_name: "partner-key",
          filters: { dateField: "created_at", from: "2026-01-01" },
          db_time_ms: 1234,
          row_count: 99,
          top_node_type: "Seq Scan",
          plan_summary: "Limit -> Sort -> Seq Scan on patient_bills",
          indexes_used: [],
          seq_scan: true,
          created_at: "2026-04-30T10:15:00.000Z",
        },
        {
          id: 6,
          branch_id: null,
          api_key_id: null,
          api_key_name: null,
          filters: {},
          db_time_ms: 312,
          row_count: 5,
          top_node_type: "Index Scan",
          plan_summary: "Limit -> Index Scan using idx_pb_branch_created on patient_bills",
          indexes_used: ["idx_pb_branch_created"],
          seq_scan: false,
          created_at: "2026-04-30T10:00:00.000Z",
        },
      ],
      total: 2,
      limit: 25,
      offset: 0,
    };
    renderPage();

    const table = await screen.findByTestId("table-slow-queries");
    const row7 = within(table).getByTestId("row-slow-query-7");
    const row6 = within(table).getByTestId("row-slow-query-6");

    expect(row7.textContent).toContain("1234 ms");
    expect(row7.textContent).toContain("partner-key");
    expect(row7.textContent).toContain("#1");
    expect(row7.textContent).toContain("Limit -> Sort -> Seq Scan on patient_bills");
    expect(row7.textContent).toContain("Seq Scan");
    expect(row7.textContent).toContain("dateField");

    expect(row6.textContent).toContain("312 ms");
    expect(row6.textContent).toContain("org-wide");
    expect(row6.textContent).toContain("Index Scan");
  });

  it("opens a drill-in drawer with the full EXPLAIN plan + rendered SQL when Details is clicked (Task #843)", async () => {
    slowQueriesListResponse = {
      rows: [
        {
          id: 7,
          branch_id: 1,
          api_key_id: 42,
          api_key_name: "partner-key",
          filters: { dateField: "created_at", from: "2026-01-01", limit: 50 },
          db_time_ms: 1234,
          row_count: 99,
          top_node_type: "Seq Scan",
          plan_summary: "Limit -> Sort -> Seq Scan on patient_bills",
          indexes_used: [],
          seq_scan: true,
          created_at: "2026-04-30T10:15:00.000Z",
        },
      ],
      total: 1,
      limit: 25,
      offset: 0,
    };
    slowQueryDetailById = {
      7: {
        id: 7,
        branch_id: 1,
        api_key_id: 42,
        api_key_name: "partner-key",
        filters: { dateField: "created_at", from: "2026-01-01", limit: 50 },
        db_time_ms: 1234,
        row_count: 99,
        top_node_type: "Seq Scan",
        plan_summary: "Limit -> Sort -> Seq Scan on patient_bills",
        indexes_used: [],
        seq_scan: true,
        created_at: "2026-04-30T10:15:00.000Z",
        plan_json: [
          { Plan: { "Node Type": "Limit", Plans: [{ "Node Type": "Seq Scan", "Relation Name": "patient_bills" }] } },
        ],
        sql_text: "SELECT b.id FROM patient_bills b WHERE b.id > $1 ORDER BY b.id ASC LIMIT $2",
        sql_params: [0, 50],
      },
    };
    renderPage();

    const table = await screen.findByTestId("table-slow-queries");
    const detailsBtn = within(table).getByTestId("button-slow-query-details-7");
    fireEvent.click(detailsBtn);

    const dialog = await screen.findByTestId("dialog-slow-query-detail");
    // Rendered SQL is shown verbatim.
    expect(within(dialog).getByTestId("text-slow-detail-sql").textContent).toContain(
      "FROM patient_bills",
    );
    // Bound params are surfaced.
    expect(within(dialog).getByTestId("text-slow-detail-sql-params").textContent).toContain("$2 = 50");
    // The full EXPLAIN tree is rendered.
    const planJson = within(dialog).getByTestId("text-slow-detail-plan-json");
    expect(planJson.textContent).toContain("Seq Scan");
    expect(planJson.textContent).toContain("patient_bills");
    // Filter snapshot is shown.
    expect(within(dialog).getByTestId("text-slow-detail-filters").textContent).toContain("dateField");
  });

  it("shows an explanatory note in the drawer when an older row has no captured plan/SQL (Task #843)", async () => {
    slowQueriesListResponse = {
      rows: [
        {
          id: 9,
          branch_id: null,
          api_key_id: null,
          api_key_name: null,
          filters: {},
          db_time_ms: 800,
          row_count: 3,
          top_node_type: "Index Scan",
          plan_summary: "Limit -> Index Scan on patient_bills",
          indexes_used: ["idx_pb"],
          seq_scan: false,
          created_at: "2026-04-30T09:00:00.000Z",
        },
      ],
      total: 1,
      limit: 25,
      offset: 0,
    };
    slowQueryDetailById = {
      9: {
        id: 9,
        branch_id: null,
        api_key_id: null,
        api_key_name: null,
        filters: {},
        db_time_ms: 800,
        row_count: 3,
        top_node_type: "Index Scan",
        plan_summary: "Limit -> Index Scan on patient_bills",
        indexes_used: ["idx_pb"],
        seq_scan: false,
        created_at: "2026-04-30T09:00:00.000Z",
        plan_json: null,
        sql_text: null,
        sql_params: null,
      },
    };
    renderPage();

    const table = await screen.findByTestId("table-slow-queries");
    fireEvent.click(within(table).getByTestId("button-slow-query-details-9"));

    const dialog = await screen.findByTestId("dialog-slow-query-detail");
    expect(within(dialog).getByTestId("text-slow-detail-sql-empty")).toBeInTheDocument();
    expect(within(dialog).getByTestId("text-slow-detail-plan-empty")).toBeInTheDocument();
    expect(within(dialog).queryByTestId("button-copy-slow-sql")).toBeNull();
    expect(within(dialog).queryByTestId("button-copy-slow-plan")).toBeNull();
  });

  it("hides the Save button + shows the read-only hint for branch admins", async () => {
    renderPage();
    await screen.findByTestId("input-slow-threshold-ms");
    expect(screen.queryByTestId("button-save-slow-config")).toBeNull();
    expect(screen.getByText(/Only org admins can change these/i)).toBeInTheDocument();
  });

  it("submits a config PUT with the edited values when an org admin clicks Save", async () => {
    mockedRoles.push("org_admin");
    renderPage();

    const threshold = (await screen.findByTestId(
      "input-slow-threshold-ms",
    )) as HTMLInputElement;
    const rate = (await screen.findByTestId(
      "input-slow-sample-rate",
    )) as HTMLInputElement;
    await waitFor(() => expect(threshold.value).toBe("250"));

    fireEvent.change(threshold, { target: { value: "750" } });
    fireEvent.change(rate, { target: { value: "0.5" } });

    const save = (await screen.findByTestId(
      "button-save-slow-config",
    )) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);

    await waitFor(() => {
      expect(slowQueriesConfigPuts).toEqual([
        { thresholdMs: 750, sampleRate: 0.5, retentionDays: 30 },
      ]);
    });
    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Slow-query config saved" }),
      );
    });
  });

  it("rejects an out-of-range threshold with a destructive toast and skips the PUT", async () => {
    mockedRoles.push("org_admin");
    renderPage();

    const threshold = (await screen.findByTestId(
      "input-slow-threshold-ms",
    )) as HTMLInputElement;
    await waitFor(() => expect(threshold.value).toBe("250"));
    fireEvent.change(threshold, { target: { value: "99999" } });

    const save = (await screen.findByTestId(
      "button-save-slow-config",
    )) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Invalid threshold",
          variant: "destructive",
        }),
      );
    });
    expect(slowQueriesConfigPuts).toEqual([]);
  });
});

// Task #264: dedicated diagnostics dialog opened from the retention
// card's purge-tick sparkline. Pins the three behaviours the card
// itself can't deliver: a row per recorded tick (with timestamp,
// cleared count, duration, status, and error message for failed
// ticks), a "failed only" filter, and pagination through the rolling
// 200-row cap.
describe("Task #264: purge tick diagnostics dialog", () => {
  // Recharts' ResponsiveContainer pulls in `ResizeObserver`, which jsdom
  // doesn't ship. The other suites in this file dodge it because their
  // default purge-history fixture returns `runs: []` so the chart never
  // mounts; this suite seeds a non-empty fixture, so we install the
  // same trivial stub the dashboard-designer test uses.
  let prevResizeObserver: unknown;
  beforeEach(() => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    prevResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    (globalThis as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    toastSpy.mockClear();
    mockedRoles.length = 0;
    purgeHistoryRunsOverride = null;
    sharedViewEventsPurgeHistoryRunsOverride = null;
    filterRescuePurgeHistoryRunsOverride = null;
    if (prevResizeObserver === undefined) {
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    } else {
      (globalThis as { ResizeObserver: unknown }).ResizeObserver =
        prevResizeObserver;
    }
  });

  it("opens a paginated table of every recorded tick and filters down to failed-only", async () => {
    mockedRoles.push("org_admin");

    // Non-empty `recentTicks` so the PurgeTickHistory block (and the
    // "View full history" button inside it) renders. The dialog itself
    // pulls a fuller list from /public-api/webhooks/purge-history?limit=200,
    // which we override below with 60 ticks (mixed status) so we can
    // assert the failed-only filter, multi-page pagination, and the
    // per-row error column all at once.
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 7,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
      recentTicks: [
        {
          ranAt: new Date(NOW - 60_000).toISOString(),
          cleared: 7,
          durationMs: 42,
          success: true,
        },
      ],
    };

    // 60 ticks total → 3 pages at PURGE_DIAGNOSTICS_PAGE_SIZE = 25.
    // Fail every 10th tick so the "Show failed ticks only" filter has
    // 6 rows to render (well under one page) and we can pin both the
    // pagination footer and the filtered counts in the same test.
    const runs = Array.from({ length: 60 }, (_, i) => ({
      ranAt: new Date(NOW - (i + 1) * 60_000).toISOString(),
      cleared: i % 10 === 0 ? 0 : 12,
      durationMs: 50 + i,
      status: (i % 10 === 0 ? "error" : "ok") as "ok" | "error",
      error: i % 10 === 0 ? `tick #${i} failed` : null,
    }));
    purgeHistoryRunsOverride = { runs, cap: 200, batchCap: 1000 };

    renderPage();

    // The trigger lives inside the retention card's tick-history block,
    // so wait for the block to render before we click.
    const openButton = await screen.findByTestId(
      "button-open-purge-tick-diagnostics",
    );
    fireEvent.click(openButton);

    // Dialog mounts → the underlying useQuery fires the
    // limit=200 fetch we overrode above.
    const dialog = await screen.findByTestId("dialog-purge-tick-diagnostics");
    expect(dialog).toBeInTheDocument();

    // 60 rows ÷ 25 per page = 3 pages on first open. The page-info
    // footer and the table both reflect the unfiltered set.
    await waitFor(() => {
      expect(
        within(dialog).getByTestId("text-purge-diagnostics-page"),
      ).toHaveTextContent("Page 1 of 3");
    });
    expect(
      within(dialog).getByTestId("text-purge-diagnostics-page-info"),
    ).toHaveTextContent("Showing 1–25 of 60");
    expect(
      within(dialog).getByTestId("text-purge-diagnostics-totals"),
    ).toHaveTextContent("6 failed of 60 loaded");
    // First row is the most recent tick (i=0 → an "error" tick with
    // its captured message visible in the dedicated error column).
    expect(
      within(dialog).getByTestId("text-purge-diagnostics-error-0"),
    ).toHaveTextContent("tick #0 failed");
    expect(
      within(dialog).getByTestId("row-purge-diagnostics-0"),
    ).toHaveAttribute("data-status", "error");

    // Page through to the second page — the row-id testids carry the
    // global index so the first row of page 2 must be `...-25`.
    fireEvent.click(within(dialog).getByTestId("button-purge-diagnostics-next"));
    await waitFor(() => {
      expect(
        within(dialog).getByTestId("text-purge-diagnostics-page"),
      ).toHaveTextContent("Page 2 of 3");
    });
    expect(
      within(dialog).queryByTestId("row-purge-diagnostics-0"),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByTestId("row-purge-diagnostics-25"),
    ).toBeInTheDocument();

    // Flip the failed-only filter — the page resets to 1 and only the
    // 6 failed ticks remain (under one page so the Next button
    // disables).
    fireEvent.click(
      within(dialog).getByTestId("checkbox-purge-diagnostics-failed-only"),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByTestId("text-purge-diagnostics-page"),
      ).toHaveTextContent("Page 1 of 1");
    });
    expect(
      within(dialog).getByTestId("text-purge-diagnostics-page-info"),
    ).toHaveTextContent("Showing 1–6 of 6");
    expect(
      within(dialog).getByTestId("button-purge-diagnostics-next"),
    ).toBeDisabled();
    expect(
      within(dialog).getByTestId("button-purge-diagnostics-prev"),
    ).toBeDisabled();
    // Every visible row carries the failed status now.
    const failedRows = within(dialog).getAllByTestId(
      /^row-purge-diagnostics-/,
    );
    expect(failedRows).toHaveLength(6);
    for (const row of failedRows) {
      expect(row).toHaveAttribute("data-status", "error");
    }
  });

  // ── Task #874 ────────────────────────────────────────────────────
  // Mirror coverage for the new shared-view-events purger
  // diagnostics dialog. Same structure as the delivery-body test
  // above (open trigger → paginated table → failed-only filter)
  // but driven through the new
  //   /public-api/webhooks/shared-view-events/purge-history?limit=200
  // fixture and the new
  //   button-open-shared-view-events-purge-tick-diagnostics /
  //   dialog-shared-view-events-purge-tick-diagnostics
  // testid scope so we also pin that the two dialogs' testids
  // don't collide.
  it("opens a paginated diagnostics table for the shared-view-events purger and filters down to failed-only", async () => {
    mockedRoles.push("org_admin");

    // 60 ticks total → 3 pages at PURGE_DIAGNOSTICS_PAGE_SIZE = 25.
    // Fail every 10th tick so the "Show failed ticks only" filter
    // narrows to 6 rows, exactly as the delivery-body coverage does.
    const runs = Array.from({ length: 60 }, (_, i) => ({
      ranAt: new Date(NOW - (i + 1) * 60_000).toISOString(),
      cleared: i % 10 === 0 ? 0 : 12,
      durationMs: 50 + i,
      status: (i % 10 === 0 ? "error" : "ok") as "ok" | "error",
      error: i % 10 === 0 ? `shared-view tick #${i} failed` : null,
    }));
    sharedViewEventsPurgeHistoryRunsOverride = {
      runs,
      cap: 200,
      // shared-view DELETE has no per-tick batch cap — keep the
      // chart fixture consistent with the production payload.
      batchCap: 0,
    };

    renderPage();

    const openButton = await screen.findByTestId(
      "button-open-shared-view-events-purge-tick-diagnostics",
    );
    fireEvent.click(openButton);

    const dialog = await screen.findByTestId(
      "dialog-shared-view-events-purge-tick-diagnostics",
    );
    expect(dialog).toBeInTheDocument();

    await waitFor(() => {
      expect(
        within(dialog).getByTestId("text-shared-view-events-purge-diagnostics-page"),
      ).toHaveTextContent("Page 1 of 3");
    });
    expect(
      within(dialog).getByTestId(
        "text-shared-view-events-purge-diagnostics-page-info",
      ),
    ).toHaveTextContent("Showing 1–25 of 60");
    expect(
      within(dialog).getByTestId(
        "text-shared-view-events-purge-diagnostics-totals",
      ),
    ).toHaveTextContent("6 failed of 60 loaded");
    expect(
      within(dialog).getByTestId(
        "text-shared-view-events-purge-diagnostics-error-0",
      ),
    ).toHaveTextContent("shared-view tick #0 failed");
    expect(
      within(dialog).getByTestId(
        "row-shared-view-events-purge-diagnostics-0",
      ),
    ).toHaveAttribute("data-status", "error");

    // Page through to verify the global-index testids tick over.
    fireEvent.click(
      within(dialog).getByTestId(
        "button-shared-view-events-purge-diagnostics-next",
      ),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByTestId(
          "text-shared-view-events-purge-diagnostics-page",
        ),
      ).toHaveTextContent("Page 2 of 3");
    });
    expect(
      within(dialog).queryByTestId(
        "row-shared-view-events-purge-diagnostics-0",
      ),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByTestId(
        "row-shared-view-events-purge-diagnostics-25",
      ),
    ).toBeInTheDocument();

    // Failed-only filter narrows to the 6 failed ticks and disables
    // both pagination buttons (under one page).
    fireEvent.click(
      within(dialog).getByTestId(
        "checkbox-shared-view-events-purge-diagnostics-failed-only",
      ),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByTestId(
          "text-shared-view-events-purge-diagnostics-page",
        ),
      ).toHaveTextContent("Page 1 of 1");
    });
    expect(
      within(dialog).getByTestId(
        "text-shared-view-events-purge-diagnostics-page-info",
      ),
    ).toHaveTextContent("Showing 1–6 of 6");
    expect(
      within(dialog).getByTestId(
        "button-shared-view-events-purge-diagnostics-next",
      ),
    ).toBeDisabled();
    expect(
      within(dialog).getByTestId(
        "button-shared-view-events-purge-diagnostics-prev",
      ),
    ).toBeDisabled();
    const failedRows = within(dialog).getAllByTestId(
      /^row-shared-view-events-purge-diagnostics-/,
    );
    expect(failedRows).toHaveLength(6);
    for (const row of failedRows) {
      expect(row).toHaveAttribute("data-status", "error");
    }
  });

  // Task #874 — pins that the two dialogs' testids stay disjoint so a
  // future refactor that accidentally drops the per-purger scope from
  // either dialog's testids fails loudly here instead of silently
  // double-matching across both. Both fixtures are seeded with a
  // distinct first-row error message so the per-dialog assertion can
  // distinguish them.
  it("renders the delivery-body and shared-view-events diagnostics dialogs side-by-side without testid collisions", async () => {
    mockedRoles.push("org_admin");

    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 7,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
      recentTicks: [
        {
          ranAt: new Date(NOW - 60_000).toISOString(),
          cleared: 7,
          durationMs: 42,
          success: true,
        },
      ],
    };

    purgeHistoryRunsOverride = {
      runs: [
        {
          ranAt: new Date(NOW - 60_000).toISOString(),
          cleared: 0,
          durationMs: 11,
          status: "error",
          error: "delivery-body marker",
        },
      ],
      cap: 200,
      batchCap: 1000,
    };
    sharedViewEventsPurgeHistoryRunsOverride = {
      runs: [
        {
          ranAt: new Date(NOW - 30_000).toISOString(),
          cleared: 0,
          durationMs: 22,
          status: "error",
          error: "shared-view marker",
        },
      ],
      cap: 200,
      batchCap: 0,
    };

    renderPage();

    fireEvent.click(
      await screen.findByTestId("button-open-purge-tick-diagnostics"),
    );
    fireEvent.click(
      await screen.findByTestId(
        "button-open-shared-view-events-purge-tick-diagnostics",
      ),
    );

    const deliveryDialog = await screen.findByTestId(
      "dialog-purge-tick-diagnostics",
    );
    const sharedDialog = await screen.findByTestId(
      "dialog-shared-view-events-purge-tick-diagnostics",
    );
    expect(deliveryDialog).toBeInTheDocument();
    expect(sharedDialog).toBeInTheDocument();
    expect(deliveryDialog).not.toBe(sharedDialog);

    await waitFor(() => {
      expect(
        within(deliveryDialog).getByTestId("text-purge-diagnostics-error-0"),
      ).toHaveTextContent("delivery-body marker");
    });
    await waitFor(() => {
      expect(
        within(sharedDialog).getByTestId(
          "text-shared-view-events-purge-diagnostics-error-0",
        ),
      ).toHaveTextContent("shared-view marker");
    });

    // Each dialog's error column is scoped to its own testid only —
    // a regression that re-collapsed the scope would surface as a
    // duplicate `text-purge-diagnostics-error-0` across both dialogs
    // and either of these queries would fail.
    expect(
      within(sharedDialog).queryByTestId("text-purge-diagnostics-error-0"),
    ).not.toBeInTheDocument();
    expect(
      within(deliveryDialog).queryByTestId(
        "text-shared-view-events-purge-diagnostics-error-0",
      ),
    ).not.toBeInTheDocument();
  });

  // ── Task #912 ────────────────────────────────────────────────────
  // Mirror coverage for the new filter-rescue purger diagnostics
  // dialog. Same structure as the shared-view-events test above (open
  // trigger → paginated table → failed-only filter) but driven
  // through the new
  //   /public-api/webhooks/filter-rescue/purge-history?limit=200
  // fixture and the new
  //   button-open-filter-rescue-purge-tick-diagnostics /
  //   dialog-filter-rescue-purge-tick-diagnostics
  // testid scope so we also pin that the third dialog's testids
  // don't collide with the existing two.
  //
  // The production endpoint can only ever return at most one
  // synthesized run from the singleton state row, but the mock
  // fixture is intentionally seeded with 60 mixed ticks so the
  // dialog's pagination + failed-only filter are exercised the same
  // way the other two purgers are. The dialog itself doesn't know
  // which purger backs it — it just renders whatever `runs` the
  // endpoint returns — so the coverage stays meaningful even with a
  // narrower production ceiling.
  it("opens a paginated diagnostics table for the filter-rescue purger and filters down to failed-only", async () => {
    mockedRoles.push("org_admin");

    const runs = Array.from({ length: 60 }, (_, i) => ({
      ranAt: new Date(NOW - (i + 1) * 60_000).toISOString(),
      cleared: i % 10 === 0 ? 0 : 12,
      durationMs: 50 + i,
      status: (i % 10 === 0 ? "error" : "ok") as "ok" | "error",
      error: i % 10 === 0 ? `filter-rescue tick #${i} failed` : null,
    }));
    filterRescuePurgeHistoryRunsOverride = {
      runs,
      // The production endpoint reports cap=0 (no rolling history
      // table backs it) — keep the fixture aligned so the dialog's
      // description-suffix branch matches what admins see in prod.
      cap: 0,
      batchCap: 0,
    };

    renderPage();

    const openButton = await screen.findByTestId(
      "button-open-filter-rescue-purge-tick-diagnostics",
    );
    fireEvent.click(openButton);

    const dialog = await screen.findByTestId(
      "dialog-filter-rescue-purge-tick-diagnostics",
    );
    expect(dialog).toBeInTheDocument();

    await waitFor(() => {
      expect(
        within(dialog).getByTestId("text-filter-rescue-purge-diagnostics-page"),
      ).toHaveTextContent("Page 1 of 3");
    });
    expect(
      within(dialog).getByTestId(
        "text-filter-rescue-purge-diagnostics-page-info",
      ),
    ).toHaveTextContent("Showing 1–25 of 60");
    expect(
      within(dialog).getByTestId(
        "text-filter-rescue-purge-diagnostics-totals",
      ),
    ).toHaveTextContent("6 failed of 60 loaded");
    expect(
      within(dialog).getByTestId(
        "text-filter-rescue-purge-diagnostics-error-0",
      ),
    ).toHaveTextContent("filter-rescue tick #0 failed");
    expect(
      within(dialog).getByTestId(
        "row-filter-rescue-purge-diagnostics-0",
      ),
    ).toHaveAttribute("data-status", "error");

    // Page through to verify the global-index testids tick over.
    fireEvent.click(
      within(dialog).getByTestId(
        "button-filter-rescue-purge-diagnostics-next",
      ),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByTestId(
          "text-filter-rescue-purge-diagnostics-page",
        ),
      ).toHaveTextContent("Page 2 of 3");
    });
    expect(
      within(dialog).queryByTestId(
        "row-filter-rescue-purge-diagnostics-0",
      ),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByTestId(
        "row-filter-rescue-purge-diagnostics-25",
      ),
    ).toBeInTheDocument();

    // Failed-only filter narrows to the 6 failed ticks and disables
    // both pagination buttons (under one page).
    fireEvent.click(
      within(dialog).getByTestId(
        "checkbox-filter-rescue-purge-diagnostics-failed-only",
      ),
    );
    await waitFor(() => {
      expect(
        within(dialog).getByTestId(
          "text-filter-rescue-purge-diagnostics-page",
        ),
      ).toHaveTextContent("Page 1 of 1");
    });
    expect(
      within(dialog).getByTestId(
        "text-filter-rescue-purge-diagnostics-page-info",
      ),
    ).toHaveTextContent("Showing 1–6 of 6");
    expect(
      within(dialog).getByTestId(
        "button-filter-rescue-purge-diagnostics-next",
      ),
    ).toBeDisabled();
    expect(
      within(dialog).getByTestId(
        "button-filter-rescue-purge-diagnostics-prev",
      ),
    ).toBeDisabled();
    const failedRows = within(dialog).getAllByTestId(
      /^row-filter-rescue-purge-diagnostics-/,
    );
    expect(failedRows).toHaveLength(6);
    for (const row of failedRows) {
      expect(row).toHaveAttribute("data-status", "error");
    }
  });

  // Task #912 — pins that all three dialogs' testids stay disjoint so
  // a future refactor that accidentally drops the per-purger scope
  // from any one dialog's testids fails loudly here instead of
  // silently double-matching across the others. Each fixture is
  // seeded with a distinct first-row error message so the per-dialog
  // assertion can distinguish them.
  it("renders the delivery-body, shared-view-events, and filter-rescue diagnostics dialogs side-by-side without testid collisions", async () => {
    mockedRoles.push("org_admin");

    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 7,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 100,
      totalDeliveries: 500,
      recentTicks: [
        {
          ranAt: new Date(NOW - 60_000).toISOString(),
          cleared: 7,
          durationMs: 42,
          success: true,
        },
      ],
    };

    purgeHistoryRunsOverride = {
      runs: [
        {
          ranAt: new Date(NOW - 60_000).toISOString(),
          cleared: 0,
          durationMs: 11,
          status: "error",
          error: "delivery-body marker",
        },
      ],
      cap: 200,
      batchCap: 1000,
    };
    sharedViewEventsPurgeHistoryRunsOverride = {
      runs: [
        {
          ranAt: new Date(NOW - 30_000).toISOString(),
          cleared: 0,
          durationMs: 22,
          status: "error",
          error: "shared-view marker",
        },
      ],
      cap: 200,
      batchCap: 0,
    };
    filterRescuePurgeHistoryRunsOverride = {
      runs: [
        {
          ranAt: new Date(NOW - 15_000).toISOString(),
          cleared: 0,
          durationMs: 0,
          status: "error",
          error: "filter-rescue marker",
        },
      ],
      cap: 0,
      batchCap: 0,
    };

    renderPage();

    fireEvent.click(
      await screen.findByTestId("button-open-purge-tick-diagnostics"),
    );
    fireEvent.click(
      await screen.findByTestId(
        "button-open-shared-view-events-purge-tick-diagnostics",
      ),
    );
    fireEvent.click(
      await screen.findByTestId(
        "button-open-filter-rescue-purge-tick-diagnostics",
      ),
    );

    const deliveryDialog = await screen.findByTestId(
      "dialog-purge-tick-diagnostics",
    );
    const sharedDialog = await screen.findByTestId(
      "dialog-shared-view-events-purge-tick-diagnostics",
    );
    const filterRescueDialog = await screen.findByTestId(
      "dialog-filter-rescue-purge-tick-diagnostics",
    );
    expect(deliveryDialog).toBeInTheDocument();
    expect(sharedDialog).toBeInTheDocument();
    expect(filterRescueDialog).toBeInTheDocument();
    expect(deliveryDialog).not.toBe(sharedDialog);
    expect(deliveryDialog).not.toBe(filterRescueDialog);
    expect(sharedDialog).not.toBe(filterRescueDialog);

    await waitFor(() => {
      expect(
        within(deliveryDialog).getByTestId("text-purge-diagnostics-error-0"),
      ).toHaveTextContent("delivery-body marker");
    });
    await waitFor(() => {
      expect(
        within(sharedDialog).getByTestId(
          "text-shared-view-events-purge-diagnostics-error-0",
        ),
      ).toHaveTextContent("shared-view marker");
    });
    await waitFor(() => {
      expect(
        within(filterRescueDialog).getByTestId(
          "text-filter-rescue-purge-diagnostics-error-0",
        ),
      ).toHaveTextContent("filter-rescue marker");
    });

    // Each dialog's error column is scoped to its own testid only —
    // a regression that re-collapsed the scope would surface as a
    // duplicate `text-..-purge-diagnostics-error-0` across multiple
    // dialogs and any of these queries would fail.
    expect(
      within(filterRescueDialog).queryByTestId("text-purge-diagnostics-error-0"),
    ).not.toBeInTheDocument();
    expect(
      within(filterRescueDialog).queryByTestId(
        "text-shared-view-events-purge-diagnostics-error-0",
      ),
    ).not.toBeInTheDocument();
    expect(
      within(deliveryDialog).queryByTestId(
        "text-filter-rescue-purge-diagnostics-error-0",
      ),
    ).not.toBeInTheDocument();
    expect(
      within(sharedDialog).queryByTestId(
        "text-filter-rescue-purge-diagnostics-error-0",
      ),
    ).not.toBeInTheDocument();
  });
});

// ── Task #438 ────────────────────────────────────────────────────────
// Task #370 added a per-row diff fragment under "Recent Default view
// changes" in the Manage views dialog so admins can see at a glance
// which field actually changed between an archived baseline and the
// snapshot that came after it. The comparison target is:
//   - the LIVE default for the topmost (newest) archive row, and
//   - the next-newer archive row (rows[i-1]) for every other row.
// When the live default has been cleared, the topmost row collapses
// to a single "Default later cleared" hint instead of emitting a
// per-field "→ cleared" diff. When two consecutive archive snapshots
// are byte-identical (a no-op overwrite that re-saved the same
// view), the row renders "No changes" so it isn't mysteriously
// empty. None of these branches had test coverage; a regression in
// the rows.map idx arithmetic or the equality check would silently
// ship the wrong comparison without anything failing.
describe("Task #438: Default-view history diff fragment in the Manage views dialog", () => {
  beforeEach(() => {
    // userEvent needs real timers for typeahead-free clicks.
    vi.useRealTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    defaultViewResponse = { view: null, updatedAt: null, deviceLabel: null };
    defaultViewHistoryResponse = { rows: [], total: 0 };
    toastSpy.mockClear();
    mockedRoles.length = 0;
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  // Common seed: a single saved view in LS so the chip row renders
  // the "Manage views" button (it's gated on savedViews.length > 0).
  // The view itself is irrelevant to the diff fragment under test
  // — we just need the dialog trigger to exist.
  function seedSavedViewSoManageButtonRenders() {
    window.localStorage.setItem(
      "hims.webhookSubs.savedViews",
      JSON.stringify([
        { name: "Triage", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "" },
      ]),
    );
  }

  it("compares each archive row against the next-newer entry (or the live default for the topmost row), and renders 'No changes' when two consecutive snapshots are byte-identical", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    seedSavedViewSoManageButtonRenders();

    // Live default the topmost archive row will diff against. The
    // topmost row below differs ONLY in `minMb` (50 vs 100), so the
    // expected diff fragment for the newest archive is the canonical
    // "min_mb 50 → 100" example called out in the task brief.
    defaultViewResponse = {
      view: {
        subSort: "rows_desc",
        minMb: "100",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      },
      updatedAt: new Date(NOW - 60 * 60_000).toISOString(),
      deviceLabel: "Chrome on macOS",
    };

    // Four archived snapshots, newest-first. Each row should diff
    // against the entry IMMEDIATELY ABOVE it (rows[i-1]) — which for
    // row 0 is the live default. The middle no-op duplicate (row 2 ==
    // row 1) pins the "No changes" branch.
    //
    //   live    : sort=rows_desc, minMb=100, url=""        ← target for r0
    //   r0 (10) : sort=rows_desc, minMb=50,  url=""        → vs live  → "min_mb 50 → 100"
    //   r1 (9)  : sort=rows_desc, minMb=50,  url="stripe"  → vs r0    → "url stripe → —"
    //   r2 (8)  : sort=rows_desc, minMb=50,  url="stripe"  → vs r1    → "No changes"
    //   r3 (7)  : sort=bytes_desc,minMb=50,  url="stripe"  → vs r2    → "sort bytes desc → rows desc"
    defaultViewHistoryResponse = {
      rows: [
        {
          id: 10,
          view: {
            subSort: "rows_desc",
            minMb: "50",
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          },
          deviceLabel: "Chrome on macOS",
          setAt: new Date(NOW - 2 * 60 * 60_000).toISOString(),
        },
        {
          id: 9,
          view: {
            subSort: "rows_desc",
            minMb: "50",
            minRows: "",
            subUrlQuery: "stripe",
            pageSize: 25,
          },
          deviceLabel: "Chrome on macOS",
          setAt: new Date(NOW - 3 * 60 * 60_000).toISOString(),
        },
        {
          id: 8,
          view: {
            subSort: "rows_desc",
            minMb: "50",
            minRows: "",
            subUrlQuery: "stripe",
            pageSize: 25,
          },
          deviceLabel: "Chrome on macOS",
          setAt: new Date(NOW - 4 * 60 * 60_000).toISOString(),
        },
        {
          id: 7,
          view: {
            subSort: "bytes_desc",
            minMb: "50",
            minRows: "",
            subUrlQuery: "stripe",
            pageSize: 25,
          },
          deviceLabel: "Chrome on macOS",
          setAt: new Date(NOW - 5 * 60 * 60_000).toISOString(),
        },
      ],
      total: 4,
    };

    const user = userEvent.setup();
    renderPage();

    const manageBtn = await screen.findByTestId("button-manage-saved-views");
    await user.click(manageBtn);

    const dialog = await screen.findByTestId("dialog-manage-saved-views");

    // The history block only renders once the GET resolves with a
    // non-empty `rows` payload, so wait for the first diff testid to
    // mount before asserting on each row.
    const r0Diff = await within(dialog).findByTestId(
      "text-default-view-history-diff-10",
    );
    expect(r0Diff).toHaveAttribute("data-diff-kind", "changes");
    expect(r0Diff).toHaveTextContent("min_mb 50 → 100");

    const r1Diff = within(dialog).getByTestId(
      "text-default-view-history-diff-9",
    );
    expect(r1Diff).toHaveAttribute("data-diff-kind", "changes");
    expect(r1Diff).toHaveTextContent("url stripe → —");

    // Byte-identical to row 1 → "No changes" branch.
    const r2Diff = within(dialog).getByTestId(
      "text-default-view-history-diff-8",
    );
    expect(r2Diff).toHaveAttribute("data-diff-kind", "none");
    expect(r2Diff).toHaveTextContent("No changes");

    const r3Diff = within(dialog).getByTestId(
      "text-default-view-history-diff-7",
    );
    expect(r3Diff).toHaveAttribute("data-diff-kind", "changes");
    expect(r3Diff).toHaveTextContent("sort bytes desc → rows desc");

    // None of the rows should claim "cleared" — the live default is
    // populated, so that branch belongs to the cleared-default test
    // below, not this one. Pinning it here catches a regression that
    // accidentally re-routes the topmost row to the cleared branch
    // when `defaultView` is non-null.
    for (const id of [10, 9, 8, 7]) {
      expect(
        within(dialog).getByTestId(`text-default-view-history-diff-${id}`),
      ).not.toHaveAttribute("data-diff-kind", "cleared");
    }
  });

  it("renders 'Default later cleared' on the topmost archive row when the live default is null", async () => {
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };

    seedSavedViewSoManageButtonRenders();

    // No live default — the admin cleared it after the most recent
    // archive was captured. Per the comment block in WebhookSubscriptions
    // around line 16770, the topmost row should collapse to a single
    // "Default later cleared" hint instead of emitting a per-field
    // "→ cleared" diff for every column.
    defaultViewResponse = { view: null, updatedAt: null, deviceLabel: null };

    // Two archived snapshots so we can also check that ONLY the
    // topmost row is special-cased on the cleared branch — the
    // second row still diffs normally against the first.
    defaultViewHistoryResponse = {
      rows: [
        {
          id: 22,
          view: {
            subSort: "rows_desc",
            minMb: "75",
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          },
          deviceLabel: "Chrome on macOS",
          setAt: new Date(NOW - 2 * 60 * 60_000).toISOString(),
        },
        {
          id: 21,
          view: {
            subSort: "rows_desc",
            minMb: "50",
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          },
          deviceLabel: "Chrome on macOS",
          setAt: new Date(NOW - 3 * 60 * 60_000).toISOString(),
        },
      ],
      total: 2,
    };

    const user = userEvent.setup();
    renderPage();

    const manageBtn = await screen.findByTestId("button-manage-saved-views");
    await user.click(manageBtn);

    const dialog = await screen.findByTestId("dialog-manage-saved-views");

    const topmostDiff = await within(dialog).findByTestId(
      "text-default-view-history-diff-22",
    );
    expect(topmostDiff).toHaveAttribute("data-diff-kind", "cleared");
    expect(topmostDiff).toHaveTextContent("Default later cleared");

    // The next-newer (older) row still gets its normal field-by-field
    // diff against the row above it — the cleared-default branch
    // applies ONLY to the topmost row, not the whole list.
    const olderDiff = within(dialog).getByTestId(
      "text-default-view-history-diff-21",
    );
    expect(olderDiff).toHaveAttribute("data-diff-kind", "changes");
    expect(olderDiff).toHaveTextContent("min_mb 50 → 75");
  });
});

describe("Task #1296: vs-previous-24h delta arrows on the purger activity card", () => {
  // The file-wide afterEach is scoped inside the first describe block
  // (`WebhookSubscriptions retention staleness`), so we need our own
  // cleanup hooks to keep the DOM, role override, and per-test fixture
  // from bleeding across the three cases below.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    mockedRoles.length = 0;
    purgerDigestActivityOverride = null;
  });

  // Task #1296 — Task #517 added a small "vs previous 24h" delta beside
  // each metric on the org-admin "Last 24h purger activity" card. The
  // existing default mock omits `previous`, so the no-delta branch is
  // already covered. These tests pin the regression-vs-improvement
  // semantics for the worse-up direction (failures and near-cap stalls):
  // an UP arrow with the red colour class when the count grew, a DOWN
  // arrow with the emerald colour class when the count shrank. A
  // forward-compat case re-asserts that omitting `previous` renders no
  // delta at all so an older deploy keeps degrading gracefully.
  const blankActivity = {
    ticks: 1,
    cleared: 0,
    avgDurationMs: 0,
    failures: 0,
    nearCap: 0,
    lastRanAt: null,
    batchCap: 1000,
  };

  it("renders an up arrow with the regression (red) colour when failures grew vs the previous 24h", async () => {
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    purgerDigestActivityOverride = {
      windowFrom: new Date(NOW - 24 * 3600_000).toISOString(),
      windowTo: new Date(NOW).toISOString(),
      // Current window is worse than the previous: failures up
      // (2 → 5) and near-cap stalls up (1 → 4) for the delivery-body
      // purger. Shared-view-events stays empty so this case stays
      // focused on the regression branch only.
      deliveryBody: { ...blankActivity, failures: 5, nearCap: 4 },
      sharedViewEvents: { ...blankActivity },
      previous: {
        deliveryBody: { ...blankActivity, failures: 2, nearCap: 1 },
        sharedViewEvents: { ...blankActivity },
      },
    };

    renderPage();

    const failuresDelta = await screen.findByTestId(
      "text-purger-digest-failures-delta-delivery-body",
    );
    // Worse-up + grew → red regression colour, "up" aria direction,
    // textual sign "+" with the absolute diff (5 − 2 = 3).
    expect(failuresDelta.className).toMatch(/text-red-600/);
    expect(failuresDelta.className).not.toMatch(/text-emerald-600/);
    expect(failuresDelta).toHaveAttribute(
      "aria-label",
      "up 3 vs previous 24 hours",
    );
    expect(failuresDelta.textContent).toContain("+");
    expect(failuresDelta.textContent).toContain("3");

    // Near-cap stalls share the same worse-up semantics, so a grew
    // count must paint the same regression branch (4 − 1 = 3).
    const nearCapDelta = screen.getByTestId(
      "text-purger-digest-near-cap-delta-delivery-body",
    );
    expect(nearCapDelta.className).toMatch(/text-red-600/);
    expect(nearCapDelta).toHaveAttribute(
      "aria-label",
      "up 3 vs previous 24 hours",
    );
  });

  it("renders a down arrow with the improvement (emerald) colour when failures shrank vs the previous 24h", async () => {
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    purgerDigestActivityOverride = {
      windowFrom: new Date(NOW - 24 * 3600_000).toISOString(),
      windowTo: new Date(NOW).toISOString(),
      // Mirror of the regression case: failures down (5 → 1) and
      // near-cap stalls down (3 → 0) for the delivery-body purger.
      deliveryBody: { ...blankActivity, failures: 1, nearCap: 0 },
      sharedViewEvents: { ...blankActivity },
      previous: {
        deliveryBody: { ...blankActivity, failures: 5, nearCap: 3 },
        sharedViewEvents: { ...blankActivity },
      },
    };

    renderPage();

    const failuresDelta = await screen.findByTestId(
      "text-purger-digest-failures-delta-delivery-body",
    );
    // Worse-up + shrank → emerald improvement colour, "down" aria
    // direction, textual sign "−" with the absolute diff (5 − 1 = 4).
    expect(failuresDelta.className).toMatch(/text-emerald-600/);
    expect(failuresDelta.className).not.toMatch(/text-red-600/);
    expect(failuresDelta).toHaveAttribute(
      "aria-label",
      "down 4 vs previous 24 hours",
    );
    expect(failuresDelta.textContent).toContain("−");
    expect(failuresDelta.textContent).toContain("4");

    const nearCapDelta = screen.getByTestId(
      "text-purger-digest-near-cap-delta-delivery-body",
    );
    expect(nearCapDelta.className).toMatch(/text-emerald-600/);
    expect(nearCapDelta).toHaveAttribute(
      "aria-label",
      "down 3 vs previous 24 hours",
    );
  });

  it("renders no delta element when the response omits `previous` (older-deploy / forward-compat path)", async () => {
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Same shape as the default catch-all but with non-zero counts so
    // we know the card actually rendered (and we're not just asserting
    // a blank card has no deltas). Crucially: NO `previous` key — this
    // is what an older API deploy looks like to a freshly-shipped
    // client, and the page must degrade silently.
    purgerDigestActivityOverride = {
      windowFrom: new Date(NOW - 24 * 3600_000).toISOString(),
      windowTo: new Date(NOW).toISOString(),
      deliveryBody: { ...blankActivity, failures: 5, nearCap: 4 },
      sharedViewEvents: { ...blankActivity, failures: 2, nearCap: 1 },
    };

    renderPage();

    // Anchor on the headline failure count so we know the card mounted
    // before asserting the absence of the delta sibling.
    const failures = await screen.findByTestId(
      "text-purger-digest-failures-delivery-body",
    );
    expect(failures.textContent).toContain("5");
    // Every delta variant must be absent across both purgers.
    expect(
      screen.queryByTestId("text-purger-digest-failures-delta-delivery-body"),
    ).toBeNull();
    expect(
      screen.queryByTestId("text-purger-digest-near-cap-delta-delivery-body"),
    ).toBeNull();
    expect(
      screen.queryByTestId("text-purger-digest-cleared-delta-delivery-body"),
    ).toBeNull();
    expect(
      screen.queryByTestId("text-purger-digest-avg-duration-delta-delivery-body"),
    ).toBeNull();
    expect(
      screen.queryByTestId(
        "text-purger-digest-failures-delta-shared-view-events",
      ),
    ).toBeNull();
  });
});

describe("Task #1309: baseline selector on the purger activity card", () => {
  // Matches the parent describe block above — the file-wide afterEach
  // is scoped inside the very first describe, so the baseline-selector
  // suite needs its own cleanup hooks to keep the DOM, role override
  // and per-test fixture from bleeding across cases.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    mockedRoles.length = 0;
    purgerDigestActivityOverride = null;
  });

  // Radix Select uses pointer-capture APIs that JSDOM doesn't ship.
  // Polyfill them so userEvent.click on the trigger doesn't throw an
  // unhandled `target.hasPointerCapture is not a function` error.
  // Inlined (vs `beforeAll`) because the suite-wide imports at the
  // top of this file don't pull in `beforeAll`.
  {
    const proto = Element.prototype as unknown as Record<string, unknown>;
    if (typeof proto.scrollIntoView !== "function") {
      proto.scrollIntoView = () => undefined;
    }
    if (typeof proto.hasPointerCapture !== "function") {
      proto.hasPointerCapture = () => false;
    }
    if (typeof proto.releasePointerCapture !== "function") {
      proto.releasePointerCapture = () => undefined;
    }
    if (typeof proto.setPointerCapture !== "function") {
      proto.setPointerCapture = () => undefined;
    }
  }

  const blankActivity = {
    ticks: 1,
    cleared: 0,
    avgDurationMs: 0,
    failures: 0,
    nearCap: 0,
    lastRanAt: null,
    batchCap: 1000,
  };

  // Task #1309 — the "vs yesterday / vs 7-day avg" selector added in
  // Task #1297 was previously only verified by hand. Pin both sides of
  // the contract: switching to "vs 7-day avg" must (1) re-issue the
  // GET with `baseline=avg7d` so the server returns the per-day-scaled
  // previous block and (2) reword the delta tooltip / aria-label to
  // "7-day average" so screen-reader users hear the active baseline
  // instead of the hard-coded "previous 24 hours" copy.
  it("re-fetches with baseline=avg7d and switches the delta tooltip/aria-label to '7-day average' when the admin picks 'vs 7-day avg'", async () => {
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // Override carries a `previous` block so the delta span renders
    // (without it the tooltip / aria-label would never be in the DOM
    // to assert against).
    purgerDigestActivityOverride = {
      windowFrom: new Date(NOW - 24 * 3600_000).toISOString(),
      windowTo: new Date(NOW).toISOString(),
      deliveryBody: { ...blankActivity, failures: 5 },
      sharedViewEvents: { ...blankActivity },
      previous: {
        deliveryBody: { ...blankActivity, failures: 2 },
        sharedViewEvents: { ...blankActivity },
      },
    };

    vi.useRealTimers(); // userEvent + radix Select need real timers
    const user = userEvent.setup();
    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;

    renderPage();

    // Wait for the card to render. The first fetch defaults to
    // baseline=prev24h so the delta aria-label reads "previous 24
    // hours" — pin both halves of the default branch before flipping.
    const failuresDelta = await screen.findByTestId(
      "text-purger-digest-failures-delta-delivery-body",
    );
    expect(failuresDelta.getAttribute("aria-label")).toContain(
      "previous 24 hours",
    );
    expect(failuresDelta.getAttribute("title")).toContain("previous 24h");

    const prev24hCalls = authFetchMock.mock.calls.filter(([url]) => {
      return (
        typeof url === "string" &&
        url.includes("/admin/webhook-purger-digest-activity") &&
        url.includes("baseline=prev24h")
      );
    });
    expect(prev24hCalls.length).toBeGreaterThanOrEqual(1);

    const callsBefore = authFetchMock.mock.calls.length;

    // Flip the selector to "vs 7-day avg". Radix Select renders the
    // options in a portal once the trigger is opened.
    const trigger = screen.getByTestId("select-purger-digest-baseline");
    await user.click(trigger);
    const avg7dOption = await screen.findByTestId(
      "option-purger-baseline-avg7d",
    );
    await user.click(avg7dOption);

    // The next GET to the activity endpoint must carry the new
    // baseline so the server returns the per-day-scaled previous
    // block instead of the noisy previous-24h block.
    await waitFor(() => {
      const avg7dCall = authFetchMock.mock.calls
        .slice(callsBefore)
        .find(([url]) => {
          return (
            typeof url === "string" &&
            url.includes("/admin/webhook-purger-digest-activity") &&
            url.includes("baseline=avg7d")
          );
        });
      expect(avg7dCall).toBeDefined();
    });

    // …and the rendered delta tooltip / aria-label must follow the
    // selection so screen-reader users hear "7-day average" rather
    // than the stale "previous 24 hours" copy.
    await waitFor(() => {
      const deltaAfter = screen.getByTestId(
        "text-purger-digest-failures-delta-delivery-body",
      );
      expect(deltaAfter.getAttribute("aria-label")).toContain(
        "7-day average",
      );
      expect(deltaAfter.getAttribute("aria-label")).not.toContain(
        "previous 24 hours",
      );
      expect(deltaAfter.getAttribute("title")).toContain("7-day avg");
    });
  });
});

// Task #1328 — pin the regression-vs-healthy semantics of the amber
// "Digest overdue" chip Task #1285 added to the "Last digest sent"
// line on the org-admin purger activity card. The chip is the only
// signal an admin gets that the daily digest hasn't gone out, so a
// silent refactor of the line could quietly remove the warning; the
// three cases below cover: stale `sentAt` → chip with a tooltip
// quoting the next-expected send time, recent `sentAt` → no chip,
// and the missing-settings fallback tooltip.
describe("Task #1328: purger activity card 'Digest overdue' chip", () => {
  // File-wide afterEach is scoped inside the very first describe, so
  // mirror the surrounding suites and stand up our own cleanup hooks
  // so the DOM, role override, and per-test digest fixtures don't
  // bleed across cases.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    mockedRoles.length = 0;
    purgerDigestLogOverride = null;
    purgerDigestSettingsOverride = null;
  });

  const makeLogEntry = (sentAt: string) => ({
    digestDate: sentAt.slice(0, 10),
    periodId: sentAt.slice(0, 10),
    status: "sent",
    recipients: 3,
    sentAt,
  });

  it("renders the amber 'Digest overdue' chip when the most recent send is older than 26h", async () => {
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // 27h ago — past the 24h cadence + 2h grace.
    const staleSentAt = new Date(NOW - 27 * 3600_000).toISOString();
    purgerDigestLogOverride = { entries: [makeLogEntry(staleSentAt)] };
    purgerDigestSettingsOverride = {
      enabled: true,
      frequency: "daily",
      hourOfDay: 7,
      minuteOfHour: 0,
      timezone: "UTC",
    };

    renderPage();

    const chip = await screen.findByTestId("chip-purger-digest-overdue");
    expect(chip).toBeInTheDocument();
    expect(chip.textContent).toContain("Digest overdue");
    expect(chip).toHaveAttribute("role", "status");
    // Tooltip + aria-label must quote the next-expected send time
    // (computed from the configured hour/minute/timezone) so admins
    // can tell at a glance both that something is late and when it
    // should have run. The aria-label and title carry the same copy.
    const tooltip = chip.getAttribute("aria-label") ?? "";
    expect(tooltip).toContain("Last send was");
    expect(tooltip).toContain("h ago");
    expect(tooltip).toContain("Next send was expected");
    expect(tooltip).toContain("Daily at 07:00 UTC");
    expect(chip.getAttribute("title")).toBe(tooltip);
  });

  it("does NOT render the 'Digest overdue' chip when the most recent send is recent", async () => {
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    // 1h ago — well within the 24h cadence + 2h grace, so the chip
    // must stay hidden.
    const recentSentAt = new Date(NOW - 1 * 3600_000).toISOString();
    purgerDigestLogOverride = { entries: [makeLogEntry(recentSentAt)] };

    renderPage();

    // Anchor on the "Last digest sent" line so we know the card
    // actually mounted before asserting the chip is absent — a bare
    // queryByTestId on a card that failed to render would also be
    // null and silently pass.
    const lastSent = await screen.findByTestId("text-purger-digest-last-sent");
    expect(lastSent).toBeInTheDocument();
    expect(
      screen.queryByTestId("chip-purger-digest-overdue"),
    ).not.toBeInTheDocument();
  });

  it("falls back to the schedule-less tooltip when digest settings are missing but the send is overdue", async () => {
    mockedRoles.push("org_admin");
    retentionStats = {
      ...baseRetentionStats,
      retentionDays: 30,
      lastPurgeAt: new Date(NOW - 5 * 60_000).toISOString(),
      lastPurgeCleared: 0,
      purgeIntervalMs: 30 * 60_000,
      purgedCount: 0,
      totalDeliveries: 0,
    };
    const staleSentAt = new Date(NOW - 30 * 3600_000).toISOString();
    purgerDigestLogOverride = { entries: [makeLogEntry(staleSentAt)] };
    // Settings endpoint replies 500 so the schedule query resolves
    // to no data — the chip must still render, but the tooltip
    // must take the schedule-less branch.
    const { authFetch } = await import("@/lib/authFetch");
    const authFetchMock = authFetch as unknown as ReturnType<typeof vi.fn>;
    const originalImpl = authFetchMock.getMockImplementation();
    authFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        typeof url === "string" &&
        url.includes("/admin/webhook-purger-digest-settings")
      ) {
        return new Response(JSON.stringify({ error: "boom" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalImpl!(url, init);
    });

    renderPage();

    const chip = await screen.findByTestId("chip-purger-digest-overdue");
    const tooltip = chip.getAttribute("aria-label") ?? "";
    expect(tooltip).toContain("Last send was");
    expect(tooltip).toContain("more than the daily cadence + 2h grace");
    expect(tooltip).not.toContain("Next send was expected");
  });
});

// Task #652 — pin the dedicated "purger disarmed" indicator added in
// Task #632 to the filter-rescue retention sub-card on the admin
// Webhooks page. The indicator renders only when the server reports
// `purgerDisarmed: true` (set by WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0
// on the replica) and the staleness memo was tightened in the same
// task to suppress the amber stall + red error banners alongside it
// so on-call doesn't see two competing signals for the same root
// cause. The backend payload contract is already covered by
// `webhook-filter-rescue-events-prune.test.ts`; this test locks the
// frontend contract so a future refactor of either the indicator JSX
// or the staleness memo's disarm short-circuit fails loudly here.
describe("WebhookSubscriptions — filter-rescue purger disarmed indicator (Task #652)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("renders the disarmed indicator and suppresses the stall/error banner when purgerDisarmed is true", async () => {
    filterRescueRetentionStatsResponse = {
      ...defaultFilterRescueRetentionStats(),
      purgerDisarmed: true,
      // A `lastPurgeAt` that's well past 2× the interval would normally
      // fire the amber stall banner — and a non-null `lastTickStatus:
      // "error"` would normally escalate to the red error banner.
      // Both should be suppressed by the disarm short-circuit so the
      // disarm signal stands alone.
      purgeIntervalMs: 60 * 60_000,
      lastPurgeAt: new Date(NOW - 24 * 3600_000).toISOString(),
      processUptimeMs: 48 * 3600_000,
      lastTickStatus: "error",
      lastTickAt: new Date(NOW - 24 * 3600_000).toISOString(),
      lastTickError: "connection refused",
      consecutiveFailures: 5,
    };

    renderPage();

    const indicator = await screen.findByTestId("text-filter-rescue-disarmed");
    expect(indicator).toBeInTheDocument();
    expect(indicator.textContent).toMatch(/disarmed/i);
    expect(indicator).toHaveAttribute("role", "status");
    // The staleness memo must short-circuit on disarm so neither the
    // amber stall banner nor the red errored-tick banner renders —
    // both share the same testid and would otherwise overlap with
    // the disarm signal that already explains the silence.
    expect(
      screen.queryByTestId("text-filter-rescue-stale-warning"),
    ).not.toBeInTheDocument();
  });

  it("hides the disarmed indicator for an armed purger and lets the existing stall banner render normally", async () => {
    // Default fixture is `purgerDisarmed: false`. Drive a stalled
    // last tick so the existing amber banner DOES fire — that
    // proves the staleness memo still works on the no-disarm path
    // and that the indicator's absence isn't a side-effect of the
    // whole sub-card failing to mount.
    filterRescueRetentionStatsResponse = {
      ...defaultFilterRescueRetentionStats(),
      purgerDisarmed: false,
      purgeIntervalMs: 60 * 60_000,
      lastPurgeAt: new Date(NOW - 24 * 3600_000).toISOString(),
      processUptimeMs: 48 * 3600_000,
    };

    renderPage();

    // Wait for the staleness banner to confirm the sub-card mounted
    // and resolved against the mocked payload before asserting that
    // the disarm indicator is absent.
    const stall = await screen.findByTestId("text-filter-rescue-stale-warning");
    expect(stall).toBeInTheDocument();
    expect(stall.getAttribute("data-severity")).toBe("warning");
    expect(
      screen.queryByTestId("text-filter-rescue-disarmed"),
    ).not.toBeInTheDocument();
  });
});


describe("WebhookSubscriptions event picker (Task #782)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    eventCatalogResponse = defaultEventCatalogResponse();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    eventCatalogResponse = defaultEventCatalogResponse();
    subsListResponse = { rows: [] };
  });

  it("offers canonical events as picker chips but never the retired billing.* names", async () => {
    renderPage();

    // The picker hydrates from the catalogue endpoint.
    await screen.findByTestId("create-webhook-event-option-patient.created");

    const picker = screen.getByTestId("create-webhook-event-picker");
    const optionNames = within(picker)
      .getAllByRole("button")
      .map((b) => b.getAttribute("data-testid"));

    // Retired names must not appear as selectable options.
    expect(
      screen.queryByTestId("create-webhook-event-option-billing.posted"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("create-webhook-event-option-billing.paid"),
    ).not.toBeInTheDocument();
    expect(optionNames).not.toContain(
      "create-webhook-event-option-billing.posted",
    );
    expect(optionNames).not.toContain(
      "create-webhook-event-option-billing.paid",
    );

    // And the canonical replacements are present.
    expect(
      screen.getByTestId("create-webhook-event-option-bill.created"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("create-webhook-event-option-bill.paid"),
    ).toBeInTheDocument();
  });

  it("clicking a picker chip toggles it into the comma-separated field", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();

    await screen.findByTestId("create-webhook-event-option-patient.created");
    const input = screen.getByTestId("input-webhook-events") as HTMLInputElement;
    expect(input.value).toBe("");

    await user.click(
      screen.getByTestId("create-webhook-event-option-patient.created"),
    );
    expect(input.value).toBe("patient.created");

    await user.click(
      screen.getByTestId("create-webhook-event-option-bill.paid"),
    );
    expect(input.value).toBe("patient.created, bill.paid");

    // Clicking again removes it.
    await user.click(
      screen.getByTestId("create-webhook-event-option-patient.created"),
    );
    expect(input.value).toBe("bill.paid");
  });

  it("surfaces a one-click swap when an edited subscription still references a retired name", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    subsListResponse = {
      rows: [
        {
          id: 7,
          url: "https://hooks.example.com/legacy",
          branch_id: 1,
          event_types: ["billing.posted", "patient.created"],
          is_active: true,
          created_at: new Date(NOW).toISOString(),
          bytes_held: 0,
          delivery_rows: 0,
        },
      ],
      total: 1,
      filteredTotal: 1,
      limit: 25,
      offset: 0,
    };

    renderPage();

    await user.click(await screen.findByTestId("button-edit-webhook-7"));

    const notice = await screen.findByTestId(
      "edit-webhook-retired-notice-billing.posted",
    );
    expect(notice).toHaveTextContent("bill.created");

    await user.click(
      screen.getByTestId("button-edit-webhook-swap-billing.posted"),
    );

    const input = screen.getByTestId(
      "input-edit-webhook-events",
    ) as HTMLInputElement;
    expect(input.value).toBe("bill.created, patient.created");
    expect(
      screen.queryByTestId("edit-webhook-retired-notice-billing.posted"),
    ).not.toBeInTheDocument();
  });
});

// Task #1054 — unit coverage for the disable-confirmation gate that the
// Edit dialog applies when an admin flips a subscription from active to
// inactive (Task #907), plus the session-level "don't ask again" bypass
// (skipDisableConfirmRef). The e2e spec drives the browser flow; these
// vitest cases pin the gate logic itself: the confirm only fires on a
// real active->inactive transition, Cancel keeps the edit dialog open
// without committing, and once the skip ref is armed a subsequent save
// commits straight through with no second prompt.
describe("WebhookSubscriptions disable-confirmation gate (Task #1054)", () => {
  const activeSub = (id: number, url: string) => ({
    id,
    url,
    branch_id: 1,
    event_types: ["patient.created"],
    is_active: true,
    created_at: new Date(NOW).toISOString(),
    bytes_held: 0,
    delivery_rows: 0,
  });

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    eventCatalogResponse = defaultEventCatalogResponse();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    eventCatalogResponse = defaultEventCatalogResponse();
    subsListResponse = { rows: [] };
  });

  // Returns every PATCH the page sent to the subscription's own URL
  // (the edit-dialog commit path), so a test can assert whether the
  // mutation actually fired or was correctly held behind the prompt.
  async function patchCallsFor(id: number) {
    const authFetchMock = vi.mocked((await import("@/lib/authFetch")).authFetch);
    return authFetchMock.mock.calls.filter(([u, init]) => {
      const url = typeof u === "string" ? u : (u as URL).toString();
      return (
        url.endsWith(`/public-api/webhooks/${id}`) &&
        (init?.method ?? "GET").toUpperCase() === "PATCH"
      );
    });
  }

  it("shows the disable confirmation only on a real active->inactive transition", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    subsListResponse = {
      rows: [activeSub(301, "https://hooks.example.com/a")],
      total: 1,
      filteredTotal: 1,
      limit: 25,
      offset: 0,
    };

    renderPage();

    await user.click(await screen.findByTestId("button-edit-webhook-301"));
    // The dialog opens reflecting the active state.
    const activeCheckbox = await screen.findByTestId(
      "checkbox-edit-webhook-active",
    );
    expect(activeCheckbox).toBeChecked();

    // Uncheck "Active" to request a disable, then save.
    await user.click(activeCheckbox);
    await user.click(screen.getByTestId("button-save-edit-webhook"));

    // The gate intercepts the save: the confirmation surfaces and no
    // PATCH has been sent yet.
    expect(
      await screen.findByTestId("dialog-confirm-disable-subscription"),
    ).toBeInTheDocument();
    expect(await patchCallsFor(301)).toHaveLength(0);
  });

  it("does not show the disable confirmation when the subscription was already inactive", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    subsListResponse = {
      rows: [
        {
          ...activeSub(302, "https://hooks.example.com/b"),
          is_active: false,
        },
      ],
      total: 1,
      filteredTotal: 1,
      limit: 25,
      offset: 0,
    };

    renderPage();

    await user.click(await screen.findByTestId("button-edit-webhook-302"));
    const activeCheckbox = await screen.findByTestId(
      "checkbox-edit-webhook-active",
    );
    // The row was inactive, so the dialog opens with "Active" unchecked.
    expect(activeCheckbox).not.toBeChecked();

    // Saving an unchanged (still-inactive) subscription must commit
    // straight through — there is no active->inactive transition to gate.
    await user.click(screen.getByTestId("button-save-edit-webhook"));

    await waitFor(async () => {
      expect(await patchCallsFor(302)).toHaveLength(1);
    });
    expect(
      screen.queryByTestId("dialog-confirm-disable-subscription"),
    ).not.toBeInTheDocument();
    const [, init] = (await patchCallsFor(302))[0];
    expect(JSON.parse((init?.body as string) ?? "{}")).toMatchObject({
      active: false,
    });
  });

  it("Cancel closes the confirmation but keeps the edit dialog open without committing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    subsListResponse = {
      rows: [activeSub(303, "https://hooks.example.com/c")],
      total: 1,
      filteredTotal: 1,
      limit: 25,
      offset: 0,
    };

    renderPage();

    await user.click(await screen.findByTestId("button-edit-webhook-303"));
    await user.click(await screen.findByTestId("checkbox-edit-webhook-active"));
    await user.click(screen.getByTestId("button-save-edit-webhook"));

    await screen.findByTestId("dialog-confirm-disable-subscription");

    // Backing out of the confirmation must dismiss it while leaving the
    // edit dialog (and its in-progress edits) intact, and must not PATCH.
    await user.click(screen.getByTestId("button-cancel-disable-subscription"));

    await waitFor(() => {
      expect(
        screen.queryByTestId("dialog-confirm-disable-subscription"),
      ).not.toBeInTheDocument();
    });
    // Edit dialog is still mounted — its fields remain available.
    expect(screen.getByTestId("input-edit-webhook-url")).toBeInTheDocument();
    expect(screen.getByTestId("button-save-edit-webhook")).toBeInTheDocument();
    expect(await patchCallsFor(303)).toHaveLength(0);
  });

  it("'Don't ask again' suppresses the confirmation on subsequent saves in the same render", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    subsListResponse = {
      rows: [activeSub(304, "https://hooks.example.com/d")],
      total: 1,
      filteredTotal: 1,
      limit: 25,
      offset: 0,
    };

    renderPage();

    await user.click(await screen.findByTestId("button-edit-webhook-304"));
    await user.click(await screen.findByTestId("checkbox-edit-webhook-active"));
    await user.click(screen.getByTestId("button-save-edit-webhook"));

    await screen.findByTestId("dialog-confirm-disable-subscription");

    // Opt out of future prompts this session, then back out of the
    // current confirmation without committing.
    await user.click(screen.getByTestId("checkbox-skip-disable-confirm"));
    await user.click(screen.getByTestId("button-cancel-disable-subscription"));

    await waitFor(() => {
      expect(
        screen.queryByTestId("dialog-confirm-disable-subscription"),
      ).not.toBeInTheDocument();
    });
    expect(await patchCallsFor(304)).toHaveLength(0);

    // Saving again (still active->inactive) now commits straight through
    // because the skip ref is armed — no second confirmation appears.
    await user.click(screen.getByTestId("button-save-edit-webhook"));

    await waitFor(async () => {
      expect(await patchCallsFor(304)).toHaveLength(1);
    });
    expect(
      screen.queryByTestId("dialog-confirm-disable-subscription"),
    ).not.toBeInTheDocument();
    const [, init] = (await patchCallsFor(304))[0];
    expect(JSON.parse((init?.body as string) ?? "{}")).toMatchObject({
      active: false,
    });
  });
});

// Task #1316 — Task #1308 added per-admin persistence for the "vs
// yesterday / vs 7-day avg" comparison-window selector on the org-admin
// "Last 24h purger activity" card, so an admin who prefers the steadier
// 7-day baseline no longer has to re-pick it on every reload. There was
// no automated test pinning that behaviour, so a future refactor of
// this page could silently bring back the reset-on-reload bug. These
// two cases lock both halves of the contract:
//   1) the choice survives a remount for the same admin, and
//   2) the choice is scoped per user.id — a different admin signing in
//      on the same browser gets the default, not the first admin's pick.
describe("Task #1316: remembered purger comparison window persists per admin", () => {
  // The file-wide afterEach is scoped inside the very first describe, so
  // this suite needs its own cleanup hooks to keep the DOM, role
  // override, fixture and (crucially) localStorage from bleeding across
  // cases or into the rest of the file.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    // Start every case with a clean store so a previous run's persisted
    // baseline can't make a "fell back to default" assertion pass for
    // the wrong reason.
    window.localStorage.clear();
    mockedRoles.push("org_admin");
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    mockedRoles.length = 0;
    purgerDigestActivityOverride = null;
    // Reset the simulated signed-in admin back to the file-wide default
    // (id 1) and clear the per-user persistence so neither leaks into
    // the next test.
    authState.userId = 1;
    window.localStorage.clear();
  });

  // Radix Select uses pointer-capture APIs JSDOM doesn't ship; polyfill
  // them (idempotently) so userEvent.click on the trigger doesn't throw
  // "target.hasPointerCapture is not a function". Mirrors the Task #1309
  // suite above.
  {
    const proto = Element.prototype as unknown as Record<string, unknown>;
    if (typeof proto.scrollIntoView !== "function") {
      proto.scrollIntoView = () => undefined;
    }
    if (typeof proto.hasPointerCapture !== "function") {
      proto.hasPointerCapture = () => false;
    }
    if (typeof proto.releasePointerCapture !== "function") {
      proto.releasePointerCapture = () => undefined;
    }
    if (typeof proto.setPointerCapture !== "function") {
      proto.setPointerCapture = () => undefined;
    }
  }

  // Pick "vs 7-day avg" through the live Radix Select so the test
  // exercises the real onValueChange → setPurgerActivityBaseline →
  // writeLS path (not a hand-poked localStorage value), then return the
  // trigger so the caller can assert its rendered label.
  async function pickSevenDayAvg(user: ReturnType<typeof userEvent.setup>) {
    const trigger = await screen.findByTestId("select-purger-digest-baseline");
    // Defaults to "vs yesterday" before the admin touches it.
    expect(trigger).toHaveTextContent("vs yesterday");
    await user.click(trigger);
    const avg7dOption = await screen.findByTestId(
      "option-purger-baseline-avg7d",
    );
    await user.click(avg7dOption);
    await waitFor(() => {
      expect(trigger).toHaveTextContent("vs 7-day avg");
    });
    return trigger;
  }

  it("keeps 'vs 7-day avg' selected after the page is remounted (reload) for the same admin", async () => {
    authState.userId = 1;

    vi.useRealTimers(); // userEvent + radix Select need real timers
    const user = userEvent.setup();

    const first = renderPage();
    await pickSevenDayAvg(user);

    // Simulate a reload: tear the page down and mount it fresh. The
    // selector's lazy initial state must hydrate from the persisted
    // per-user choice rather than snapping back to the default.
    first.unmount();

    renderPage();
    const triggerAfterReload = await screen.findByTestId(
      "select-purger-digest-baseline",
    );
    expect(triggerAfterReload).toHaveTextContent("vs 7-day avg");
    expect(triggerAfterReload).not.toHaveTextContent("vs yesterday");
  });

  it("falls back to the default ('vs yesterday') for a different admin on the same browser", async () => {
    // Admin #1 picks the steadier 7-day baseline; this writes their
    // per-user key into the shared localStorage.
    authState.userId = 1;

    vi.useRealTimers(); // userEvent + radix Select need real timers
    const user = userEvent.setup();

    const first = renderPage();
    await pickSevenDayAvg(user);
    first.unmount();

    // A different admin now signs in on the same browser. Because the
    // persistence is scoped per user.id, admin #2 has no stored choice
    // and must see the default "vs yesterday" — never admin #1's pick.
    authState.userId = 2;

    renderPage();
    const triggerForSecondAdmin = await screen.findByTestId(
      "select-purger-digest-baseline",
    );
    expect(triggerForSecondAdmin).toHaveTextContent("vs yesterday");
    expect(triggerForSecondAdmin).not.toHaveTextContent("vs 7-day avg");
  });
});
