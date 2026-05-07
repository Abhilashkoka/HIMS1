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
};

export type PhysioInboxApi = PhysioInboxState & {
  refresh: () => Promise<void>;
  markRead: (id: number) => Promise<void>;
  markAllRead: () => Promise<void>;
};

/**
 * Hook: poll the in-app inbox every `pollMs` (default 30s, matching
 * the task brief — "polls the inbox every ~30 seconds"). Polling is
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
    const start = () => {
      if (timer != null) return;
      timer = setInterval(() => {
        if (typeof document !== "undefined" && document.hidden) return;
        void refresh();
      }, pollMs);
    };
    const stop = () => {
      if (timer == null) return;
      clearInterval(timer);
      timer = null;
    };
    start();
    const onVisibility = () => {
      if (typeof document === "undefined") return;
      if (document.hidden) {
        stop();
      } else {
        // Refresh immediately on return so the badge isn't stale up
        // to a full poll interval.
        void refresh();
        start();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      cancelledRef.current = true;
      stop();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [refresh, pollMs]);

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

  return { rows, unreadCount, error, loading, refresh, markRead, markAllRead };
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
