import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { physioNotificationsApi, type PhysioInboxRow } from "@/lib/physio-api";

/**
 * Task #1207 — shared inbox primitives used by both the dashboard
 * "Notifications" card (Task #1147) and the new global bell badge in
 * the physio header. Centralising the row rendering, the link/label
 * derivation, and the polling state machine here keeps the two
 * surfaces visually identical and prevents the two from drifting
 * apart as the alert types grow.
 */

export type PhysioInboxState = {
  rows: PhysioInboxRow[];
  unreadCount: number;
  error: string | null;
  loading: boolean;
  /**
   * `true` once the realtime SSE stream has been disconnected for
   * more than a few seconds (Task #1241). Consumers use this to show
   * a subtle "live updates paused" hint so a clinician knows they're
   * temporarily back on the slower ~30 s polling path. Stays `false`
   * during the brief initial connect and during momentary reconnects.
   */
  sseStale: boolean;
};

export type PhysioInboxApi = PhysioInboxState & {
  refresh: () => Promise<void>;
  markRead: (id: number) => Promise<void>;
  markAllRead: () => Promise<void>;
};

/**
 * Hook: stream the in-app inbox over SSE so new alerts surface
 * within ~1 s of the server writing them (Task #1221). The previous
 * 30 s polling loop (Task #1207) is kept as a thin fallback for the
 * brief windows when the EventSource is closed — until the SSE
 * `inbox_ready` frame lands, and again after the connection drops
 * (until the browser's automatic reconnect succeeds). Polling is
 * paused whenever the browser tab is hidden so a clinician's open
 * tab in a back pocket doesn't hammer the API. `markRead` /
 * `markAllRead` flip state optimistically and re-fetch on success
 * so a second tab reading the same caseload converges quickly.
 *
 * Task #1220 — `recipientType` lets the same hook power the new
 * receptionist (`coordinator`) and admin (`department`) bells in
 * `Layout.tsx` alongside the original therapist (`physio`) bell.
 */
export type InboxRecipientType = "physio" | "coordinator" | "department";

export function useInbox(
  opts: {
    limit?: number;
    pollMs?: number;
    recipientType?: InboxRecipientType;
  } = {},
): PhysioInboxApi {
  const { limit = 20, pollMs = 30_000, recipientType = "physio" } = opts;
  const [rows, setRows] = useState<PhysioInboxRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sseStale, setSseStale] = useState(false);
  const cancelledRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const r = await physioNotificationsApi.listInbox({ limit, recipientType });
      if (cancelledRef.current) return;
      setRows(r.rows);
      setUnreadCount(r.unreadCount);
      setError(null);
    } catch (e) {
      if (cancelledRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!cancelledRef.current) setLoading(false);
    }
  }, [limit, recipientType]);

  useEffect(() => {
    cancelledRef.current = false;
    void refresh();
    let timer: ReturnType<typeof setInterval> | null = null;
    let es: EventSource | null = null;
    let sseConnected = false;
    // Task #1241 — debounce the "live updates paused" hint so a brief
    // socket blip (or the normal ~1 s initial connect) never flashes
    // it. Only after the stream has been down for STALE_AFTER_MS do we
    // flag the bell as stale.
    const STALE_AFTER_MS = 4_000;
    let staleTimer: ReturnType<typeof setTimeout> | null = null;
    const armStaleTimer = () => {
      if (staleTimer != null) return;
      staleTimer = setTimeout(() => {
        staleTimer = null;
        if (cancelledRef.current) return;
        setSseStale(true);
      }, STALE_AFTER_MS);
    };
    const clearStale = () => {
      if (staleTimer != null) {
        clearTimeout(staleTimer);
        staleTimer = null;
      }
      if (!cancelledRef.current) setSseStale(false);
    };
    const startPolling = () => {
      if (timer != null) return;
      timer = setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) return;
        void refresh();
      }, pollMs);
    };
    const stopPolling = () => {
      if (timer == null) return;
      clearInterval(timer);
      timer = null;
    };

    // Open the realtime stream. We still kick off the polling timer
    // immediately as a safety net — the `inbox_ready` frame stops it
    // the moment the server confirms the channel is live, and an
    // `error` event re-arms it if the socket later drops.
    startPolling();
    // We begin disconnected; arm the countdown so the hint appears if
    // the stream never comes up (e.g. polling-only path below). It's
    // cancelled the moment `inbox_ready` lands.
    armStaleTimer();
    const token =
      typeof window !== "undefined"
        ? window.localStorage.getItem("hims_access_token")
        : null;
    if (
      token &&
      typeof window !== "undefined" &&
      typeof window.EventSource !== "undefined"
    ) {
      try {
        es = new window.EventSource(
          `/api/physio/notifications/inbox/stream?token=${encodeURIComponent(token)}`,
        );
        es.addEventListener("inbox_ready", (ev) => {
          if (cancelledRef.current) return;
          sseConnected = true;
          clearStale();
          stopPolling();
          // Reconcile in case rows landed between the initial REST
          // fetch and the first SSE frame.
          void refresh();
          // Use the server's authoritative unread count as a quick
          // patch even before the refresh resolves so the badge
          // doesn't flicker.
          try {
            const data = JSON.parse((ev as MessageEvent).data) as {
              unreadCount: number | null;
            };
            if (typeof data.unreadCount === "number") {
              setUnreadCount(data.unreadCount);
            }
          } catch {}
        });
        es.addEventListener("inbox_new", (ev) => {
          if (cancelledRef.current) return;
          try {
            const data = JSON.parse((ev as MessageEvent).data) as {
              row: PhysioInboxRow;
            };
            const incoming = data.row;
            if (!incoming || typeof incoming.id !== "number") return;
            // Dedupe both the row list AND the unread bump — if the
            // emitter ever fires the same row id twice (e.g. on a
            // reconnect race) we don't want the badge to drift up
            // past the true server-side count.
            let inserted = false;
            setRows((prev) => {
              if (prev.some((r) => r.id === incoming.id)) return prev;
              inserted = true;
              return [incoming, ...prev].slice(0, limit);
            });
            if (inserted && incoming.readAt == null) {
              setUnreadCount((n) => n + 1);
            }
            setError(null);
          } catch {
            // If parsing fails, fall back to a full refresh so we
            // never silently miss a new alert.
            void refresh();
          }
        });
        es.onerror = () => {
          // EventSource auto-reconnects; while it's down, fall back
          // to polling so the badge still moves on the original ~30 s
          // cadence. We deliberately don't surface the error — the
          // last-good badge is more useful than a red banner here.
          // We do, however, arm the debounced "live updates paused"
          // hint (Task #1241) so a clinician knows latency is higher;
          // it's cleared again as soon as `inbox_ready` fires.
          sseConnected = false;
          startPolling();
          armStaleTimer();
        };
      } catch {
        // EventSource construction blew up (e.g., CSP) — fall back to
        // the polling-only path silently. The stale timer armed above
        // will surface the hint after the debounce.
        es = null;
      }
    }

    const onVisibility = () => {
      if (typeof document === "undefined") return;
      if (document.hidden) {
        stopPolling();
      } else {
        // Refresh immediately on return so the badge isn't stale —
        // the SSE event for anything that fired while we were hidden
        // may have been missed if the connection was severed.
        void refresh();
        if (!sseConnected) startPolling();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      cancelledRef.current = true;
      stopPolling();
      if (es) {
        es.close();
        es = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [refresh, pollMs, limit]);

  const markRead = useCallback(
    async (id: number) => {
      // Optimistic flip — the badge should drop the instant a
      // clinician acknowledges a row, before the round-trip lands.
      setRows((prev) =>
        prev.map((r) =>
          r.id === id && r.readAt == null
            ? { ...r, readAt: new Date().toISOString() }
            : r,
        ),
      );
      setUnreadCount((n) => Math.max(0, n - 1));
      try {
        await physioNotificationsApi.markInboxRead(id, { recipientType });
      } finally {
        void refresh();
      }
    },
    [refresh, recipientType],
  );

  const markAllRead = useCallback(async () => {
    setRows((prev) =>
      prev.map((r) => (r.readAt ? r : { ...r, readAt: new Date().toISOString() })),
    );
    setUnreadCount(0);
    try {
      await physioNotificationsApi.markAllInboxRead({ recipientType });
    } finally {
      void refresh();
    }
  }, [refresh, recipientType]);

  return {
    rows,
    unreadCount,
    error,
    loading,
    sseStale,
    refresh,
    markRead,
    markAllRead,
  };
}

export function inboxRowLabel(type: string): string {
  switch (type) {
    case "physio_late_arrival":
      return "Patient running late";
    case "physio_hep_alert":
      return "HEP non-compliance alert";
    case "physio_review_due":
      return "Progress review due";
    case "physio_ai_soap_ready":
      return "AI SOAP draft ready";
    default:
      return type.replace(/^physio_/, "").replace(/_/g, " ");
  }
}

function pickPositiveInt(
  payload: Record<string, unknown> | null,
  key: string,
): number | null {
  if (!payload) return null;
  const v = payload[key];
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.trunc(v);
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  }
  return null;
}

export function inboxRowLink(row: PhysioInboxRow): string {
  // `physio_late_arrival` rows always carry an `appointmentId` and
  // refer to today's schedule slot — so the schedule view (with the
  // appointment id in the query string) is the most useful landing
  // place. Non-late types fall back to the episode page when we know
  // it, otherwise to the schedule.
  if (row.notificationType === "physio_late_arrival") {
    if (row.appointmentId != null) {
      return `/physio/schedule?appointmentId=${row.appointmentId}`;
    }
    return "/physio/schedule";
  }
  if (row.episodeId != null) {
    // Task #1223 — for non-late inbox rows, pre-select the relevant
    // tab and (when the dispatcher embedded the target id in the
    // payload) tell PhysioEpisodeDetail which review/SOAP draft to
    // scroll + ring on arrival. Mirrors the appointmentId hop used by
    // the schedule deep-link.
    const params = new URLSearchParams();
    if (row.notificationType === "physio_review_due") {
      params.set("tab", "reviews");
      const reviewId = pickPositiveInt(row.payload, "reviewId");
      if (reviewId != null) params.set("reviewId", String(reviewId));
    } else if (row.notificationType === "physio_ai_soap_ready") {
      params.set("tab", "sessions");
      // The dispatcher writes the source session id into the payload —
      // we accept either `soapDraftId` or the more conventional
      // `sessionId` so older rows still land on the right tab.
      const draftId =
        pickPositiveInt(row.payload, "soapDraftId") ??
        pickPositiveInt(row.payload, "sessionId");
      if (draftId != null) params.set("soapDraftId", String(draftId));
    }
    const qs = params.toString();
    return `/physio/episodes/${row.episodeId}${qs ? `?${qs}` : ""}`;
  }
  if (row.appointmentId != null) {
    return `/physio/schedule?appointmentId=${row.appointmentId}`;
  }
  return "/physio/schedule";
}

export function inboxRowDetail(row: PhysioInboxRow): string {
  // The dispatcher renders `payload.detail` into the SMS/email body
  // (see notifications-dispatcher.ts), so reuse the same string in
  // the bell row when present. Falls back to the raw `message`.
  const p = row.payload ?? null;
  if (
    p &&
    typeof p === "object" &&
    typeof (p as Record<string, unknown>)["detail"] === "string"
  ) {
    return (p as Record<string, string>)["detail"]!;
  }
  return row.message ?? "";
}

export function fmtRelativeTime(iso: string | null): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const deltaSec = Math.round((Date.now() - t) / 1000);
  if (deltaSec < 60) return "just now";
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`;
  if (deltaSec < 86400) return `${Math.floor(deltaSec / 3600)}h ago`;
  return `${Math.floor(deltaSec / 86400)}d ago`;
}

/**
 * `surface` lets the two consumers pick distinct testid prefixes so
 * the dashboard card's existing testids (Task #1147) remain stable
 * while the bell popover gets its own namespace.
 */
export function PhysioInboxRowItem({
  row,
  surface,
  onMarkRead,
  onOpen,
}: {
  row: PhysioInboxRow;
  surface: "dashboard" | "bell";
  onMarkRead: (id: number) => void | Promise<void>;
  onOpen?: (row: PhysioInboxRow) => void;
}) {
  const label = inboxRowLabel(row.notificationType);
  const detail = inboxRowDetail(row);
  const href = inboxRowLink(row);
  const unread = row.readAt == null;
  const prefix =
    surface === "dashboard"
      ? "physio-dashboard-inbox"
      : "physio-bell-inbox";
  return (
    <li
      className={
        "px-4 py-3 flex items-start gap-3 " + (unread ? "bg-amber-50/40" : "")
      }
      data-testid={`row-${prefix}-${row.id}`}
      data-unread={unread ? "true" : "false"}
    >
      <span
        className={
          "mt-1.5 h-2 w-2 rounded-full shrink-0 " +
          (unread ? "bg-amber-500" : "bg-slate-300")
        }
        aria-label={unread ? "unread" : "read"}
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-medium">{label}</span>
          <span
            className="text-xs text-muted-foreground"
            data-testid={`text-${prefix}-time-${row.id}`}
          >
            {fmtRelativeTime(row.sentAt ?? row.createdAt)}
          </span>
        </div>
        {detail && (
          <div className="text-sm text-muted-foreground truncate">{detail}</div>
        )}
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <Link href={href}>
          <a
            className="text-xs text-emerald-700 hover:underline"
            data-testid={`link-${prefix}-${row.id}`}
            onClick={() => {
              // Auto-acknowledge on click — the user has clearly seen
              // the alert if they followed the link, so don't leave
              // it unread on the bell.
              if (unread) void onMarkRead(row.id);
              onOpen?.(row);
            }}
          >
            Open
          </a>
        </Link>
        {unread && (
          <button
            type="button"
            className="text-xs text-muted-foreground hover:text-foreground"
            onClick={() => void onMarkRead(row.id)}
            data-testid={`btn-${prefix}-read-${row.id}`}
          >
            Mark read
          </button>
        )}
      </div>
    </li>
  );
}
