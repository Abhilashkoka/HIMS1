import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";

const TABS: { href: string; label: string }[] = [
  { href: "/crm/leads",            label: "Leads" },
  { href: "/crm/accounts",         label: "Accounts" },
  { href: "/crm/pipelines",        label: "Pipelines" },
  { href: "/crm/deals",            label: "Deals" },
  { href: "/crm/campaigns",        label: "Campaigns" },
  { href: "/crm/proposals",        label: "Proposals" },
  { href: "/crm/onboarding",       label: "Onboarding" },
  { href: "/crm/customer-health",  label: "Customer Health" },
  { href: "/crm/partners",         label: "Partners" },
  { href: "/crm/reports",          label: "Reports" },
];

export function CrmSubNav() {
  const [location] = useLocation();
  return (
    <nav
      aria-label="CRM sections"
      className="flex gap-1 overflow-x-auto border-b border-border bg-background/95 px-6"
      data-testid="crm-sub-nav"
    >
      {TABS.map((t) => {
        const active = location === t.href || location.startsWith(t.href + "/");
        return (
          <Link
            key={t.href}
            href={t.href}
            className={cn(
              "whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors",
              active
                ? "border-primary text-primary font-medium"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
            data-testid={`crm-sub-nav-${t.href.split("/").pop()}`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
