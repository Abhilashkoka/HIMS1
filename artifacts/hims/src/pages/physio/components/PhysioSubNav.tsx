import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";
import { PhysioBellMenu } from "./PhysioBellMenu";

const TABS: { href: string; label: string }[] = [
  { href: "/physio",            label: "Dashboard" },
  { href: "/physio/referrals",  label: "Referral Queue" },
  { href: "/physio/episodes",   label: "Care Episodes" },
  { href: "/physio/schedule",   label: "Schedule" },
  { href: "/physio/ipd-orders", label: "IPD Rehab" },
  { href: "/physio/library",    label: "Exercise Library" },
  { href: "/physio/reports",    label: "Reports" },
  { href: "/physio/notifications", label: "Notifications" },
  { href: "/physio/snoozes",    label: "Snoozes" },
  { href: "/physio/settings",   label: "Settings" },
];

export function PhysioSubNav() {
  const [location] = useLocation();
  return (
    <nav
      aria-label="Physiotherapy sections"
      className="-mt-2 mb-4 flex items-center gap-1 overflow-x-auto border-b border-border"
      data-testid="physio-sub-nav"
    >
      {TABS.map((t) => {
        const hasDescendantTab = TABS.some(
          (o) => o.href !== t.href && o.href.startsWith(t.href + "/"),
        );
        const active = hasDescendantTab
          ? location === t.href
          : location === t.href || location.startsWith(t.href + "/");
        return (
          <Link
            key={t.href}
            href={t.href}
            className={cn(
              "whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors",
              active
                ? "border-primary text-primary font-medium"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
            data-testid={`physio-sub-nav-${t.href.split("/").pop() || "dashboard"}`}
          >
            {t.label}
          </Link>
        );
      })}
      {/* Task #1207 — global notification bell. Pushed to the right
          edge of the sub-nav so the badge is visible on every physio
          page (schedule, episode detail, reports, …) without each
          page having to wire it up itself. */}
      <div className="ml-auto flex items-center pl-2 pr-1">
        <PhysioBellMenu />
      </div>
    </nav>
  );
}
