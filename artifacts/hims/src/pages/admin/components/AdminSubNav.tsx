import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";

const TABS: { href: string; label: string }[] = [
  { href: "/admin",                  label: "Overview" },
  { href: "/admin/rbac",             label: "RBAC" },
  { href: "/admin/webhooks",         label: "Webhooks" },
  { href: "/admin/payment-gateways", label: "Payment Gateways" },
  { href: "/admin/payments-pending", label: "Payments Pending" },
  { href: "/admin/webhook-events",   label: "Webhook Events" },
  { href: "/admin/system",           label: "System Status" },
];

export function AdminSubNav() {
  const [location] = useLocation();
  return (
    <nav
      aria-label="Administration sections"
      className="-mt-2 mb-4 flex gap-1 overflow-x-auto border-b border-border"
      data-testid="admin-sub-nav"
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
            data-testid={`admin-sub-nav-${t.href.split("/").pop() || "overview"}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
