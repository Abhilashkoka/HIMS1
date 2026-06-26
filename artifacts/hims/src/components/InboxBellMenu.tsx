import { useState } from "react";
import { Bell } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  useInbox,
  PhysioInboxRowItem,
  type InboxRecipientType,
} from "@/pages/physio/components/PhysioInbox";

/**
 * Task #1220 — generic in-app notification bell for the global header.
 *
 * Originally added for therapists in the physio sub-nav (Task #1207),
 * the same bell + popover now also lives in the receptionist and
 * admin top bars so they catch alerts the moment they happen instead
 * of having to navigate to a dashboard card.
 *
 * The `recipientType` prop is the only meaningful axis between the
 * three roles:
 *
 *   - "physio"      — therapist's personal inbox (recipient_id = me)
 *   - "coordinator" — receptionist / front-desk org-wide inbox
 *   - "department"  — admin org-wide inbox
 *
 * The shared `useInbox` hook + `PhysioInboxRowItem` keep the look
 * identical across roles, per the task's "visually consistent across
 * roles" requirement. `surface` controls the testid namespace so the
 * three bell instances never collide in tests.
 */
export type InboxBellSurface = "physio" | "reception" | "admin";

export interface InboxBellMenuProps {
  recipientType: InboxRecipientType;
  surface: InboxBellSurface;
  /** Heading shown at the top of the popover (e.g. "Notifications"). */
  heading?: string;
  /** Empty-state copy. Each role gets a slightly different message. */
  emptyMessage?: string;
  /**
   * Colour classes for the trigger button. The fixed layout
   * (size/position) stays constant; this only swaps the text/hover
   * colours so the bell reads correctly on a dark surface — e.g. the
   * mobile PWA's slate-900 top bar (Task #1243) — without affecting the
   * light desktop header that omits the prop.
   */
  triggerClassName?: string;
}

export function InboxBellMenu({
  recipientType,
  surface,
  heading = "Notifications",
  emptyMessage = "You're all caught up — no new alerts.",
  triggerClassName = "text-muted-foreground hover:bg-accent hover:text-foreground",
}: InboxBellMenuProps) {
  const [open, setOpen] = useState(false);
  const { rows, unreadCount, error, markRead, markAllRead } = useInbox({
    limit: 20,
    recipientType,
  });

  const safeRows = rows ?? [];
  const hasUnread = unreadCount > 0;
  const badgeLabel = unreadCount > 99 ? "99+" : String(unreadCount);

  const tid = (suffix: string) => `${surface}-bell-${suffix}`;
  // The dashboard card and the three bell surfaces all reuse
  // `PhysioInboxRowItem`, but its built-in surface enum only knows
  // "dashboard" | "bell". Every bell variant maps to "bell" so the
  // existing per-row testids (link-physio-bell-inbox-… etc.) keep
  // working; the per-bell `surface` prop here only namespaces the
  // wrapper's testids (button + popover + count badge).

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            hasUnread ? `${heading}, ${unreadCount} unread` : heading
          }
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid={tid("btn")}
          data-recipient-type={recipientType}
          data-unread-count={unreadCount}
          className={`relative inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors ${triggerClassName}`}
        >
          <Bell className="h-4 w-4" />
          {hasUnread && (
            <span
              className="absolute -top-0.5 -right-0.5 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full bg-amber-500 text-[10px] font-semibold text-white inline-flex items-center justify-center"
              data-testid={tid("count")}
            >
              {badgeLabel}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-[min(24rem,calc(100vw-1rem))] p-0"
        data-testid={tid("popover")}
      >
        <div className="px-4 py-3 border-b flex items-center gap-2">
          <Bell className="h-4 w-4 text-amber-600" />
          <h2 className="text-sm font-medium">{heading}</h2>
          <span
            className={
              "rounded-full px-2 py-0.5 text-xs font-medium " +
              (hasUnread
                ? "bg-amber-100 text-amber-800"
                : "bg-muted text-muted-foreground")
            }
            data-testid={tid("popover-count")}
          >
            {unreadCount} unread
          </span>
          {hasUnread && (
            <button
              type="button"
              className="ml-auto text-xs text-emerald-700 hover:underline"
              onClick={() => void markAllRead()}
              data-testid={tid("mark-all")}
            >
              Mark all as read
            </button>
          )}
        </div>
        {error ? (
          <div className="p-4 text-sm text-red-600" data-testid={tid("error")}>
            Couldn't load notifications: {error}
          </div>
        ) : safeRows.length === 0 ? (
          <div
            className="p-6 text-sm text-muted-foreground"
            data-testid={tid("empty")}
          >
            {emptyMessage}
          </div>
        ) : (
          <ul
            className="divide-y max-h-[28rem] overflow-y-auto"
            data-testid={tid("list")}
          >
            {safeRows.map((r) => (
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
