import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";

const TABS: { href: string; label: string }[] = [
  { href: "/vc",               label: "Dashboard" },
  { href: "/vc/schedule",      label: "Schedule" },
  { href: "/vc/appointments",  label: "Appointments" },
  { href: "/vc/compliance",    label: "Compliance" },
  { href: "/vc/reports",       label: "Reports" },
  { href: "/vc/subscriptions", label: "Subscriptions" },
  { href: "/vc/corporate",     label: "Corporate" },
  { href: "/vc/settings",      label: "Settings" },
];

export function VcSubNav() {
  const [location] = useLocation();
  return (
    <nav
      aria-label="Virtual Consult sections"
      className="-mt-2 mb-4 flex gap-1 overflow-x-auto border-b border-border"
      data-testid="vc-sub-nav"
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
            data-testid={`vc-sub-nav-${t.href.split("/").pop() || "dashboard"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
