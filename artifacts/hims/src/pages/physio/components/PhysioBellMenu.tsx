import { useState } from "react";
import { Bell } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useInbox, PhysioInboxRowItem } from "./PhysioInbox";

/**
 * Task #1207 — global notification bell for the physio header.
 *
 * Lives inside `PhysioSubNav` so the badge follows a clinician onto
 * every physio page (schedule, episode detail, reports, …) — not
 * just the dashboard. Clicking the bell opens a popover with the
 * same row list that the dashboard's "Notifications" card shows
 * (Task #1147), with the same Open / Mark read / Mark all actions.
 *
 * Polling lives in the shared `useInbox` hook so the badge updates
 * roughly every 30 seconds without a page refresh, matching the
 * Done-looks-like spec for this task.
 */
export function PhysioBellMenu() {
  const [open, setOpen] = useState(false);
  const { rows, unreadCount, error, sseStale, markRead, markAllRead } =
    useInbox({
      limit: 20,
    });

  const hasUnread = unreadCount > 0;
  const badgeLabel = unreadCount > 99 ? "99+" : String(unreadCount);
  // Task #1241 — when the realtime stream has been down for more than
  // a few seconds, hint that we're back on slower polling so a
  // clinician knows to refresh manually if something looks urgent.
  const offlineHint = "Live updates paused — retrying";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            hasUnread
              ? `Notifications, ${unreadCount} unread${
                  sseStale ? `. ${offlineHint}` : ""
                }`
              : `Notifications${sseStale ? `. ${offlineHint}` : ""}`
          }
          title={sseStale ? offlineHint : undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid="btn-physio-bell"
          data-unread-count={unreadCount}
          data-sse-stale={sseStale ? "true" : "false"}
          className="relative inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
        >
          <Bell className="h-4 w-4" />
          {hasUnread && (
            <span
              className="absolute -top-0.5 -right-0.5 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full bg-amber-500 text-[10px] font-semibold text-white inline-flex items-center justify-center"
              data-testid="badge-physio-bell-count"
            >
              {badgeLabel}
            </span>
          )}
          {sseStale && (
            <span
              className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-slate-400 ring-2 ring-background"
              data-testid="dot-physio-bell-offline"
              aria-hidden="true"
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-96 p-0"
        data-testid="popover-physio-bell"
      >
        <div className="px-4 py-3 border-b flex items-center gap-2">
          <Bell className="h-4 w-4 text-amber-600" />
          <h2 className="text-sm font-medium">Notifications</h2>
          <span
            className={
              "rounded-full px-2 py-0.5 text-xs font-medium " +
              (hasUnread
                ? "bg-amber-100 text-amber-800"
                : "bg-muted text-muted-foreground")
            }
            data-testid="badge-physio-bell-popover-count"
          >
            {unreadCount} unread
          </span>
          {hasUnread && (
            <button
              type="button"
              className="ml-auto text-xs text-emerald-700 hover:underline"
              onClick={() => void markAllRead()}
              data-testid="btn-physio-bell-mark-all"
            >
              Mark all as read
            </button>
          )}
        </div>
        {error ? (
          <div
            className="p-4 text-sm text-red-600"
            data-testid="text-physio-bell-error"
          >
            Couldn't load notifications: {error}
          </div>
        ) : rows.length === 0 ? (
          <div
            className="p-6 text-sm text-muted-foreground"
            data-testid="text-physio-bell-empty"
          >
            You're all caught up — no new alerts on your caseload.
          </div>
        ) : (
          <ul
            className="divide-y max-h-[28rem] overflow-y-auto"
            data-testid="list-physio-bell-inbox"
          >
            {rows.map((r) => (
              <PhysioInboxRowItem
                key={r.id}
                row={r}
                surface="bell"
                onMarkRead={markRead}
                onOpen={() => setOpen(false)}
              />
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
