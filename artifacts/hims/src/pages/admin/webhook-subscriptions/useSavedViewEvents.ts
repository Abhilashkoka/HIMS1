import { useEffect, useRef, useState, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SharedViewEventDTO,
  SharedViewPresenceEditor,
} from "./types";

const SUB_SHARED_VIEW_EVENTS_SINCE_KEY =
  "hims.webhookSubs.sharedViewEvents.sinceId";

function readLS(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, value: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (value == null || value === "") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* quota / disabled storage — fall back to in-memory only */
  }
}

interface UseSavedViewEventsOptions {
  userIdForMigration: number | null;
  accessToken: string | null | undefined;
  apiBase: string;
  jsonFetch: <T>(url: string, init?: RequestInit) => Promise<T>;
  setSharedViewPresence: React.Dispatch<
    React.SetStateAction<Map<string, SharedViewPresenceEditor[]>>
  >;
  /**
   * Called once per non-empty events batch (poll response or SSE-triggered
   * refetch). The consumer owns toast presentation, stale-save-peer
   * detection, and any other ambient-state-driven processing of the batch.
   * The hook itself owns cursor advancement and saved-views invalidation,
   * so the callback can be a fresh closure every render — it is stashed
   * in a ref internally and the effect's dependency array is exhaustive.
   */
  onEventsBatch: (events: SharedViewEventDTO[]) => void;
}

/**
 * Owns the saved-view shared events polling query, the SSE connection
 * lifecycle (with backoff + opportunistic reconnect on online/visibility),
 * the per-admin since-cursor in localStorage, and the seen-toast id set
 * used by the consumer for dedupe. Extracted from WebhookSubscriptions
 * so its effects can be reasoned about in isolation.
 *
 * The presence-push handler in the SSE stream needs to update the
 * presence state owned by `useSavedViewPresence`, so the setter is
 * passed in. This keeps the realtime pipeline single-sourced (one SSE
 * channel feeds both event toasts and presence pushes) without merging
 * the two hooks.
 */
export function useSavedViewEvents(opts: UseSavedViewEventsOptions) {
  const {
    userIdForMigration,
    accessToken,
    apiBase,
    jsonFetch,
    setSharedViewPresence,
    onEventsBatch,
  } = opts;
  const qc = useQueryClient();
  // Always read the freshest closure inside the effect below without
  // needing it as a useEffect dep (which would defeat the whole point
  // of moving the effect out of the parent component).
  const onEventsBatchRef = useRef(onEventsBatch);
  onEventsBatchRef.current = onEventsBatch;

  const readSharedSince = useCallback((): number => {
    if (userIdForMigration == null) return 0;
    const raw = readLS(SUB_SHARED_VIEW_EVENTS_SINCE_KEY);
    try {
      const parsed = raw ? JSON.parse(raw) : {};
      const n = Number(
        parsed && typeof parsed === "object"
          ? (parsed as Record<string, unknown>)[String(userIdForMigration)]
          : 0,
      );
      // 0 = "first poll for this admin"; the server interprets this as
      // "return the most recent capped batch" so a brand-new visit
      // doesn't silently swallow events that happened pre-load.
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch {
      return 0;
    }
  }, [userIdForMigration]);

  const writeSharedSince = useCallback(
    (nextId: number) => {
      if (userIdForMigration == null) return;
      const raw = readLS(SUB_SHARED_VIEW_EVENTS_SINCE_KEY);
      let obj: Record<string, number> = {};
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        if (parsed && typeof parsed === "object")
          obj = parsed as Record<string, number>;
      } catch {
        /* corrupt — start fresh */
      }
      obj[String(userIdForMigration)] = nextId;
      writeLS(SUB_SHARED_VIEW_EVENTS_SINCE_KEY, JSON.stringify(obj));
    },
    [userIdForMigration],
  );

  // Keep the cursor in a ref so the polling query reads the latest
  // value without re-creating the queryFn on every render.
  const sharedViewSinceRef = useRef<number>(0);
  // De-dupe toast IDs across renders so a re-render with the same
  // events array doesn't fire the toast twice. Declared up here so
  // we can reset it whenever the active admin changes (shared
  // browser / user switch) — otherwise the next admin's legitimate
  // toasts would be suppressed by the previous admin's seen-id set.
  const sharedEventToastIds = useRef<Set<number>>(new Set());
  // Per-user idempotency cursor for the events processing effect
  // below. Lives alongside `sharedViewSinceRef` and the toast-id set
  // so all three reset together on a user switch — without this,
  // admin B's lower watermark would be silently suppressed by admin
  // A's already-processed cursor and B's incoming events would never
  // fire toasts / stale-peer warnings / saved-views invalidation.
  const lastProcessedCursorRef = useRef<number>(-1);
  useEffect(() => {
    const seed = readSharedSince();
    sharedViewSinceRef.current = seed;
    sharedEventToastIds.current = new Set();
    // Seed the processed cursor one below the per-user watermark so
    // the very next batch (which by definition reports an `advance`
    // strictly greater than this seed) is processed. Resetting to
    // `-1` would also work for fresh users but would re-process the
    // first poll for a returning user whose watermark is already > 0.
    lastProcessedCursorRef.current = seed - 1;
  }, [userIdForMigration, readSharedSince]);

  // Realtime SSE connection state (Task #316). When the push channel
  // is live we stretch the REST poll to a much longer interval so the
  // server doesn't get hit every minute per open tab — the SSE handles
  // sub-second delivery. The poll stays in place as a safety net for
  // dropped sockets, proxy misconfig, or long-running tabs whose SSE
  // got torn down without a clean close event.
  const [sharedSseConnected, setSharedSseConnected] = useState(false);
  const sharedViewEventsQuery = useQuery<{
    events: SharedViewEventDTO[];
    nextCursor: number;
  }>({
    queryKey: ["public-api-webhooks-shared-view-events", userIdForMigration],
    queryFn: () =>
      jsonFetch<{ events: SharedViewEventDTO[]; nextCursor: number }>(
        `/public-api/webhooks/saved-views/events?sinceId=${encodeURIComponent(
          String(sharedViewSinceRef.current),
        )}`,
      ),
    enabled: userIdForMigration != null,
    refetchOnWindowFocus: true,
    // 60s while we're falling back to polling only; 10 minutes once the
    // realtime push channel is live (it covers the latency requirement,
    // poll just guards against a silently-dropped socket).
    refetchInterval: sharedSseConnected ? 600_000 : 60_000,
    staleTime: 30_000,
  });

  // EventSource subscription: when another admin in the org edits or
  // deletes a shared view, the server emits on the realtime channel
  // and pushes a `shared_view_event` to this connection within seconds.
  // We don't toast off the SSE payload directly — instead we trigger a
  // refetch of the events query so the existing cursor / dedupe / toast
  // pipeline (which also handles the offline-load case) runs once and
  // owns toast presentation. That keeps SSE and poll paths consistent.
  useEffect(() => {
    if (userIdForMigration == null) return;
    if (!accessToken) return;
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let retries = 0;
    let cancelled = false;
    // Tracks whether the stream is currently live (the server has
    // emitted `ready`). Kept as a local variable rather than reading
    // the React state because the opportunistic-reconnect handlers
    // below need the freshest value within the same effect closure.
    let isConnected = false;
    const SSE_RETRY_BASE_MS = 5_000;
    const SSE_RETRY_MAX_MS = 60_000;

    const connect = () => {
      if (cancelled) return;
      try {
        const url = `${apiBase}/public-api/webhooks/saved-views/events/stream?token=${encodeURIComponent(
          accessToken,
        )}`;
        es = new EventSource(url);
      } catch {
        return;
      }
      es.addEventListener("ready", () => {
        retries = 0;
        isConnected = true;
        setSharedSseConnected(true);
        // When the SSE channel comes up (initial connect or reconnect)
        // re-pull the presence snapshot so any editors who joined
        // while we were disconnected aren't missed. Owned here rather
        // than in useSavedViewPresence so the realtime pipeline stays
        // single-sourced (presence pushes flow through this same SSE).
        qc.invalidateQueries({
          queryKey: [
            "public-api-webhooks-shared-view-presence",
            userIdForMigration,
          ],
        });
      });
      es.addEventListener("shared_view_event", () => {
        // Refetch the poll-shaped events feed; its onSuccess handler
        // owns dedupe + toast presentation + cursor advancement.
        qc.invalidateQueries({
          queryKey: [
            "public-api-webhooks-shared-view-events",
            userIdForMigration,
          ],
        });
        // Task #315 — also refresh the audit history panel so a
        // teammate's just-saved edit appears at the top within
        // seconds without waiting for the panel's own poll.
        qc.invalidateQueries({
          queryKey: [
            "public-api-webhooks-shared-view-events-history",
            userIdForMigration,
          ],
        });
      });
      // Presence pushes (Task #324). The payload is the full editors
      // snapshot for one shared view; we replace just that view's slot
      // in the local presence map so chip badges and the Save dialog
      // indicator update within seconds of the editor opening or
      // closing their dialog.
      es.addEventListener("shared_view_presence", (msg: MessageEvent) => {
        try {
          const data = JSON.parse(msg.data) as {
            viewName?: string;
            editors?: SharedViewPresenceEditor[];
          };
          const viewName = String(data?.viewName ?? "");
          if (!viewName) return;
          const editors = Array.isArray(data.editors) ? data.editors : [];
          setSharedViewPresence((prev) => {
            const next = new Map(prev);
            if (editors.length === 0) next.delete(viewName);
            else next.set(viewName, editors);
            return next;
          });
        } catch {
          /* malformed payload — ignore rather than blow up the SSE loop */
        }
      });
      es.onerror = () => {
        es?.close();
        es = null;
        isConnected = false;
        setSharedSseConnected(false);
        if (cancelled) return;
        retries += 1;
        const delay = Math.min(
          SSE_RETRY_BASE_MS * Math.pow(2, retries - 1),
          SSE_RETRY_MAX_MS,
        );
        retryTimer = window.setTimeout(connect, delay);
      };
    };
    // Opportunistic reconnect: when the tab regains focus or the
    // browser reports the network came back, short-circuit any
    // in-flight exponential-backoff timer and try a fresh connect
    // immediately. Without this, an admin returning to the tab
    // after a long outage (e.g. proxy maintenance) can sit on the
    // 60s retry ceiling for nearly a full minute before realtime
    // updates resume — even though the network is already healthy.
    // The gate is `isConnected`, which only flips true after the
    // server emits `ready` — so a pre-ready EventSource is treated
    // as "not connected" and may be recycled here. That's
    // intentional: a stuck handshake is exactly the case where an
    // online/focus signal is the most useful "try again now" prompt.
    const opportunisticReconnect = () => {
      if (cancelled) return;
      if (isConnected) return;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      // Reset the backoff counter — this isn't another failed retry,
      // it's an externally-signalled "the network is probably back
      // now" prompt, so the next attempt should fire immediately and
      // (if it fails) start the backoff over from the base delay.
      retries = 0;
      // Tear down any half-open ES so connect() can construct a
      // fresh one rather than racing two sockets.
      if (es) {
        try {
          es.close();
        } catch {
          /* close() is safe to call repeatedly; ignore errors */
        }
        es = null;
      }
      connect();
    };
    const onOnline = () => opportunisticReconnect();
    const onVisibilityChange = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "visible") opportunisticReconnect();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    connect();
    return () => {
      cancelled = true;
      setSharedSseConnected(false);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      es?.close();
      es = null;
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [
    userIdForMigration,
    accessToken,
    apiBase,
    qc,
    setSharedViewPresence,
  ]);

  // Process each events batch the polling query returns. The cursor
  // advancement and saved-views invalidation are owned by the hook so
  // the dependency array is fully exhaustive — no
  // `eslint-disable react-hooks/exhaustive-deps`.
  //
  // Idempotency guard: we key on the query's `dataUpdatedAt` (a
  // monotonic timestamp TanStack Query bumps only when a fetch
  // actually lands) rather than `data` (whose reference can churn
  // across ambient parent re-renders). And we additionally short-
  // circuit any batch whose reported `nextCursor` does not advance
  // past `sharedViewSinceRef.current`, so a re-delivery of the same
  // events — or a refetch that returned the same watermark — cannot
  // re-invoke `onEventsBatch` or `qc.invalidateQueries(saved-views)`.
  // This is the bug Task #350 worked around with an exhaustive-deps
  // suppression; the fix here removes both the suppression and the
  // re-entry hazard.
  useEffect(() => {
    const data = sharedViewEventsQuery.data;
    if (!data) return;
    const events = data.events ?? [];
    const advance = Number(data.nextCursor) || 0;
    // Skip if this batch's watermark is not strictly newer than what
    // we already advanced to. Equality is intentionally treated as a
    // no-op — the same watermark means the server returned no rows
    // we haven't already shown the consumer.
    if (advance <= lastProcessedCursorRef.current) return;
    lastProcessedCursorRef.current = advance;
    if (events.length === 0) {
      if (advance > sharedViewSinceRef.current) {
        sharedViewSinceRef.current = advance;
        writeSharedSince(advance);
      }
      return;
    }
    onEventsBatchRef.current(events);
    qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
    if (advance > sharedViewSinceRef.current) {
      sharedViewSinceRef.current = advance;
      writeSharedSince(advance);
    }
  }, [sharedViewEventsQuery.dataUpdatedAt, qc, writeSharedSince, sharedViewEventsQuery.data]);

  return {
    sharedSseConnected,
    sharedViewEventsQuery,
    sharedViewSinceRef,
    sharedEventToastIds,
    readSharedSince,
    writeSharedSince,
  };
}
