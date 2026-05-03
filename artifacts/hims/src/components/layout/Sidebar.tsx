import { Link, useLocation } from "wouter";
import { 
  LayoutDashboard, 
  Users, 
  Bed, 
  UserRound, 
  Settings,
  Activity,
  Microscope,
  ScanLine,
  Scissors,
  Building2,
  Package,
  LogOut,
  Shield,
  Wallet,
  Smartphone,
  Pill,
  FileCheck,
  CreditCard,
  BarChart3,
  Droplets,
  Truck,
  CalendarDays,
  ClipboardList,
  Calendar,
  GitBranch,
  Landmark,
  Briefcase,
  ChevronsLeft,
  ChevronsRight,
  ChevronDown,
  ChevronRight,
  Video,
  Heart,
  X,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { MODULE_REGISTRY } from "@workspace/shared";
import { useAuth } from "@/contexts/AuthContext";
import { useAppearance } from "@/contexts/AppearanceContext";
import { isSafeImageDataUrl } from "@/lib/appearance";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

type NavItem = {
  /** i18n key under nav.* */
  i18nKey: string;
  /** Default English label, used as fallback. */
  name: string;
  href: string;
  icon: any;
  children?: { i18nKey: string; name: string; href: string }[];
};

const ROLE_LABELS: Record<string, string> = {
  org_admin: "Org Admin",
  super_admin: "Super Admin",
  branch_admin: "Branch Admin",
  branch_manager: "Branch Manager",
  billing_manager: "Billing Manager",
  compliance_officer: "Compliance Officer",
  tpa_coordinator: "TPA Coordinator",
  billing_executive: "Billing Executive",
  accounts_executive: "Accounts Executive",
  medical_director: "Medical Director",
  doctor: "Doctor",
  nurse: "Nurse",
  receptionist: "Receptionist",
  front_desk: "Front Desk",
  pharmacist: "Pharmacist",
  pharmacy_manager: "Pharmacy Manager",
  senior_pharmacist: "Senior Pharmacist",
  pharmacy_technician: "Pharmacy Technician",
  billing_cashier: "Billing Cashier",
  auditor: "Auditor",
  lab_tech: "Lab Tech",
  store_keeper: "Store Keeper",
  accountant: "Accountant",
};

/**
 * Sidebar href → module key map. Derived from the canonical MODULE_REGISTRY
 * so adding a new module's entry there (with its `paths`) automatically
 * causes its sidebar item to be hidden when the toggle is off — no manual
 * sync required. The few sidebar-only entries (root dashboard, settings,
 * admin sub-pages) that don't belong to a regular module's `paths` list
 * are layered on as overrides.
 */
const MODULE_MAP: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const m of MODULE_REGISTRY) {
    for (const p of m.paths ?? []) map[p] = m.key;
  }
  // Sidebar-only routes that are not part of any module's gated `paths`.
  map["/"] = "dashboard";
  map["/admin"] = "settings";
  map["/admin/rbac"] = "settings";
  map["/admin/webhooks"] = "settings";
  map["/dashboard-management"] = "settings";
  map["/settings"] = "settings";
  return map;
})();

const navigation: NavItem[] = [
  { i18nKey: "nav.dashboard", name: "Dashboard", href: "/", icon: LayoutDashboard },
  { i18nKey: "nav.patients", name: "Patients", href: "/patients", icon: Users },
  { i18nKey: "nav.opdModule", name: "OPD Module", href: "/opd/module", icon: ClipboardList },
  { i18nKey: "nav.ipd", name: "IPD", href: "/ipd", icon: Bed },
  { i18nKey: "nav.ipdDeposits", name: "IPD Deposits", href: "/ipd/advance-deposits", icon: Wallet },
  { i18nKey: "nav.operationTheater", name: "Operation Theater", href: "/operation-theater", icon: Scissors },
  { i18nKey: "nav.bookAppointments", name: "Book Appointments", href: "/book-appointments", icon: Calendar },
  { i18nKey: "nav.pathology", name: "Pathology", href: "/pathology", icon: Microscope },
  { i18nKey: "nav.radiology", name: "Radiology", href: "/radiology", icon: ScanLine },
  { i18nKey: "nav.bloodBank", name: "Blood Bank", href: "/blood-bank", icon: Droplets },
  { i18nKey: "nav.fleet", name: "Fleet & Ambulance", href: "/fleet", icon: Truck },
  { i18nKey: "nav.dutyRoster", name: "Duty Roster", href: "/duty-roster", icon: CalendarDays },
  { i18nKey: "nav.doctors", name: "Doctors", href: "/doctors", icon: UserRound },
  { i18nKey: "nav.inventory", name: "Inventory", href: "/inventory", icon: Package },
  { i18nKey: "nav.pharmacy", name: "Pharmacy", href: "/pharmacy", icon: Pill },
  { i18nKey: "nav.tpaInsurance", name: "TPA / Insurance", href: "/tpa-insurance", icon: FileCheck },
  { i18nKey: "nav.referral", name: "Referral Mgmt", href: "/referral-management", icon: GitBranch },
  // VC addon — opt-in. Gated by MODULE_REGISTRY ("vc" defaultEnabled:false),
  // so this entry only renders when the org has the addon turned on.
  {
    i18nKey: "nav.vc", name: "Virtual Consult", href: "/vc", icon: Video,
    children: [
      { i18nKey: "nav.vcDashboard", name: "Dashboard", href: "/vc" },
      { i18nKey: "nav.vcSchedule", name: "Schedule", href: "/vc/schedule" },
      { i18nKey: "nav.vcAppointments", name: "Appointments", href: "/vc/appointments" },
      { i18nKey: "nav.vcCorporate", name: "Corporate plans", href: "/vc/corporate" },
      { i18nKey: "nav.vcSettings", name: "Settings", href: "/vc/settings" },
    ],
  },
  {
    i18nKey: "nav.crm", name: "CRM", href: "/crm", icon: Briefcase,
    children: [
      { i18nKey: "nav.crmLeads", name: "Leads", href: "/crm/leads" },
      { i18nKey: "nav.crmAccounts", name: "Accounts", href: "/crm/accounts" },
      { i18nKey: "nav.crmPipelines", name: "Pipelines", href: "/crm/pipelines" },
      { i18nKey: "nav.crmDeals", name: "Deals", href: "/crm/deals" },
      { i18nKey: "nav.crmCampaigns", name: "Campaigns", href: "/crm/campaigns" },
      { i18nKey: "nav.crmProposals", name: "Proposals", href: "/crm/proposals" },
      { i18nKey: "nav.crmOnboarding", name: "Onboarding", href: "/crm/onboarding" },
      { i18nKey: "nav.crmPartners", name: "Partners", href: "/crm/partners" },
      { i18nKey: "nav.crmReports", name: "Reports", href: "/crm/reports" },
    ],
  },
  // Physiotherapy & Rehabilitation addon. Foundation entry — backend
  // 403s with PHYSIO_MODULE_DISABLED until an Org Admin enables the
  // module in Settings → Modules. A follow-up task will register
  // `physio` in MODULE_REGISTRY so this entry hides automatically
  // (matching the VC pattern via STRICT_TOGGLE_MODULES).
  {
    i18nKey: "nav.physio", name: "Physiotherapy", href: "/physio", icon: Activity,
    children: [
      { i18nKey: "nav.physioDashboard", name: "Dashboard", href: "/physio" },
      { i18nKey: "nav.physioReferrals", name: "Referrals", href: "/physio/referrals" },
      { i18nKey: "nav.physioEpisodes", name: "Care Episodes", href: "/physio/episodes" },
    ],
  },
  // Mother & Child Care (MCH). Sub-items are rendered for everyone with
  // module access; per-user RBAC further hides screens that the caller's
  // role isn't granted (e.g. pediatricians don't see fertility/ANC entries).
  {
    i18nKey: "nav.mch", name: "Mother & Child", href: "/mch", icon: Heart,
    children: [
      { i18nKey: "nav.mchDashboard", name: "Dashboard", href: "/mch" },
      { i18nKey: "nav.mchCouples", name: "Couples", href: "/mch/couples" },
      { i18nKey: "nav.mchCycles", name: "Fertility Cycles", href: "/mch/fertility-cycles" },
      { i18nKey: "nav.mchPregnancies", name: "Pregnancies", href: "/mch/pregnancies" },
      { i18nKey: "nav.mchAnc", name: "ANC Visits", href: "/mch/anc" },
      { i18nKey: "nav.mchLabor", name: "Labor & Delivery", href: "/mch/labor" },
      { i18nKey: "nav.mchNewborns", name: "Newborns", href: "/mch/newborns" },
      { i18nKey: "nav.mchNicu", name: "NICU", href: "/mch/nicu" },
      { i18nKey: "nav.mchPediatrics", name: "Pediatric Visits", href: "/mch/pediatrics" },
      { i18nKey: "nav.mchVaccinations", name: "Vaccinations", href: "/mch/vaccinations" },
    ],
  },
  { i18nKey: "nav.billing", name: "Billing", href: "/billing", icon: CreditCard },
  { i18nKey: "nav.finance", name: "Finance", href: "/finance", icon: Landmark },
  { i18nKey: "nav.financialReports", name: "Financial Reports", href: "/financial-reports", icon: BarChart3 },
  { i18nKey: "nav.budgetControl", name: "Budget Control", href: "/budget-control", icon: Wallet },
  { i18nKey: "nav.humanResources", name: "Human Resources", href: "/hr", icon: Building2 },
  { i18nKey: "nav.dashboardManagement", name: "Dashboard Mgmt", href: "/dashboard-management", icon: LayoutDashboard },
  {
    i18nKey: "nav.administration", name: "Administration", href: "/admin", icon: Shield,
    children: [
      { i18nKey: "nav.adminOverview", name: "Overview", href: "/admin" },
      { i18nKey: "nav.rbac", name: "RBAC", href: "/admin/rbac" },
      { i18nKey: "nav.webhooks", name: "Webhooks", href: "/admin/webhooks" },
      { i18nKey: "nav.paymentGateways", name: "Payment Gateways", href: "/admin/payment-gateways" },
      { i18nKey: "nav.paymentsPending", name: "Payments → Pending", href: "/admin/payments-pending" },
      { i18nKey: "nav.systemStatus", name: "System Status", href: "/admin/system" },
    ],
  },
  { i18nKey: "nav.settings", name: "Settings", href: "/settings", icon: Settings },
];

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

export function Sidebar({ collapsed, onToggle, mobileOpen, onMobileClose }: SidebarProps) {
  const [location] = useLocation();
  const { user, logout, hasPermission, hasRole, disabledModules } = useAuth();
  const disabledSet = new Set(disabledModules);
  // Org/super admins still see disabled modules in the sidebar so they can
  // navigate to Settings → Modules and flip them back on. Everyone else has
  // disabled modules hidden from nav entirely.
  //
  // Exception: paid addons listed in STRICT_TOGGLE_MODULES are hidden for
  // EVERYONE (including admins) when disabled. Without this, an admin in
  // an org that has not purchased the VC addon would still see the
  // "Virtual Consult" entry and hit a backend 403. The org-level toggle
  // is exposed instead in Settings → Modules → "Subscribe to VC".
  const STRICT_TOGGLE_MODULES = new Set(["vc"]);
  const isAdminViewer = hasRole("org_admin", "super_admin");
  const isModuleEnabled = (moduleKey: string | undefined) => {
    if (!moduleKey) return true;
    if (disabledSet.has(moduleKey) && STRICT_TOGGLE_MODULES.has(moduleKey)) return false;
    if (isAdminViewer) return true;
    return !disabledSet.has(moduleKey);
  };
  const appearance = useAppearance();
  const { t } = useTranslation();
  const navLabel = (item: NavItem) => t(item.i18nKey, { defaultValue: item.name });
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({
    // Auto-open the Administration group when the user is on any /admin/* route.
    Administration: location.startsWith("/admin"),
    // Auto-open the CRM group when the user is currently inside any CRM page.
    CRM: location.startsWith("/crm"),
  }));

  const toggleGroup = (name: string) =>
    setOpenGroups(prev => ({ ...prev, [name]: !prev[name] }));

  const isActive = (path: string) => {
    if (path === "/" && location !== "/") return false;
    return location.startsWith(path);
  };

  // For child links inside a group: when a child shares its href with the
  // parent group (e.g. the Administration "Overview" child at /admin), only
  // mark it active on an exact match so it doesn't light up alongside its
  // siblings on /admin/rbac, /admin/webhooks, etc.
  const isChildActive = (childHref: string, parentHref: string) => {
    if (childHref === parentHref) return location === childHref;
    return isActive(childHref);
  };

  const TPA_PERMISSIONS = ["tpa_master", "tpa_reports", "tpa_preauth", "tpa_registration", "tpa_billing", "tpa_claims", "tpa_reconciliation", "tpa_fraud"];
  const CRM_PERMISSIONS = ["crm", "crm_leads", "crm_accounts", "crm_pipelines", "crm_deals", "crm_campaigns", "crm_proposals", "crm_onboarding", "crm_partners", "crm_reports"];

  const childIsVisible = (childHref: string) => {
    // System Status is role-gated, mirroring the page's own hasRole check.
    if (childHref === "/admin/system") {
      return hasRole("org_admin", "super_admin", "branch_admin");
    }
    const mod = MODULE_MAP[childHref];
    if (!mod) return true;
    if (!isModuleEnabled(mod)) return false;
    // CRM children are gated on screen-specific tokens (e.g. crm_leads).
    // Operators with the umbrella `crm` permission see everything.
    if (mod.startsWith("crm_") && hasPermission("crm")) return true;
    return hasPermission(mod);
  };

  const visibleNav = navigation
    .map(item => {
      if (!item.children?.length) return item;
      const visibleChildren = item.children.filter(c => childIsVisible(c.href));
      return { ...item, children: visibleChildren };
    })
    .filter(item => {
      if (item.href === "/tpa-insurance") {
        if (!isModuleEnabled("tpa_master")) return false;
        return TPA_PERMISSIONS.some(p => hasPermission(p));
      }
      if (item.href === "/crm") {
        if (!isModuleEnabled("crm")) return false;
        // Show the CRM group when the user has any CRM permission AND at
        // least one child screen survived per-item gating.
        return CRM_PERMISSIONS.some(p => hasPermission(p)) && (item.children?.length ?? 0) > 0;
      }
      if (item.href === "/admin") {
        // Show the Administration group whenever any child screen
        // survived per-item gating (children carry their own role /
        // permission checks via childIsVisible).
        return (item.children?.length ?? 0) > 0;
      }
      const mod = MODULE_MAP[item.href];
      if (!isModuleEnabled(mod)) return false;
      // For grouped items, hide the group when no children remain visible
      // even if the group's own permission gate is open.
      if (item.children) {
        if (mod && !hasPermission(mod)) return false;
        return item.children.length > 0;
      }
      if (!mod) return true;
      return hasPermission(mod);
    });

  const sidebarContent = (
    <div className={cn(
      "flex h-full flex-col bg-sidebar border-r border-sidebar-border transition-all duration-200",
      collapsed ? "w-16" : "w-60"
    )}>
      <div className={cn(
        "flex h-14 shrink-0 items-center border-b border-sidebar-border",
        collapsed ? "justify-center px-2" : "px-4"
      )}>
        {appearance.spec.showSidebarLogo && isSafeImageDataUrl(appearance.spec.logoDataUrl) ? (
          <img src={appearance.spec.logoDataUrl!} alt={appearance.spec.brandName} className="h-7 w-7 object-contain flex-shrink-0 rounded" />
        ) : (
          <Activity className="h-5 w-5 text-primary flex-shrink-0" />
        )}
        {!collapsed && (
          <span className="text-base font-semibold text-sidebar-foreground ml-2 whitespace-nowrap truncate" title={appearance.spec.brandName}>
            {appearance.spec.brandName}
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col overflow-y-auto py-3">
        <nav className={cn("flex-1 space-y-0.5", collapsed ? "px-2" : "px-3")}>
          {visibleNav.map((item) => {
            const hasChildren = !!item.children?.length;
            const groupOpen = !!openGroups[item.name];
            const groupActive = isActive(item.href);

            if (hasChildren) {
              return (
                <div key={item.name}>
                  <button
                    type="button"
                    onClick={() => toggleGroup(item.name)}
                    className={cn(
                      groupActive
                        ? "bg-sidebar-accent text-sidebar-accent-foreground"
                        : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                      "group w-full flex items-center rounded-md text-sm font-medium transition-colors",
                      collapsed ? "justify-center px-2 py-2" : "px-2.5 py-1.5"
                    )}
                    title={collapsed ? navLabel(item) : undefined}
                    data-testid={`nav-group-${item.name.toLowerCase()}`}
                  >
                    <item.icon
                      className={cn(
                        groupActive ? "text-sidebar-accent-foreground" : "text-sidebar-foreground/70 group-hover:text-sidebar-foreground",
                        "h-4.5 w-4.5 flex-shrink-0",
                        collapsed ? "" : "mr-2.5"
                      )}
                      aria-hidden="true"
                    />
                    {!collapsed && (
                      <>
                        <span className="truncate flex-1 text-left">{navLabel(item)}</span>
                        {groupOpen
                          ? <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                          : <ChevronRight className="h-3.5 w-3.5 opacity-70" />}
                      </>
                    )}
                  </button>
                  {!collapsed && groupOpen && (
                    <div className="mt-0.5 ml-7 space-y-0.5 border-l border-sidebar-border/50 pl-2">
                      {item.children!.map(child => (
                        <Link
                          key={child.href}
                          href={child.href}
                          onClick={onMobileClose}
                          className={cn(
                            isChildActive(child.href, item.href)
                              ? "bg-sidebar-accent text-sidebar-accent-foreground"
                              : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                            "block rounded-md text-sm font-medium transition-colors px-2.5 py-1"
                          )}
                          data-testid={`nav-${item.name.toLowerCase()}-${child.name.toLowerCase()}`}
                        >
                          <span className="truncate">{t(child.i18nKey, { defaultValue: child.name })}</span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              );
            }

            return (
              <Link
                key={item.name}
                href={item.href}
                onClick={onMobileClose}
                className={cn(
                  isActive(item.href)
                    ? "bg-sidebar-accent text-sidebar-accent-foreground"
                    : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                  "group flex items-center rounded-md text-sm font-medium transition-colors",
                  collapsed ? "justify-center px-2 py-2" : "px-2.5 py-1.5"
                )}
                title={collapsed ? navLabel(item) : undefined}
              >
                <item.icon
                  className={cn(
                    isActive(item.href) ? "text-sidebar-accent-foreground" : "text-sidebar-foreground/70 group-hover:text-sidebar-foreground",
                    "h-4.5 w-4.5 flex-shrink-0",
                    collapsed ? "" : "mr-2.5"
                  )}
                  aria-hidden="true"
                />
                {!collapsed && <span className="truncate">{navLabel(item)}</span>}
              </Link>
            );
          })}
        </nav>
      </div>

      {user && (
        <div className={cn("border-t border-sidebar-border", collapsed ? "p-2" : "p-3")}>
          {collapsed ? (
            <div className="flex flex-col items-center gap-2">
              <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-xs font-semibold text-primary" title={user.fullName}>
                {user.fullName.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase()}
              </div>
              <LanguageSwitcher collapsed className="!p-1.5" />
              <button onClick={() => logout()} className="text-muted-foreground hover:text-foreground p-1.5 rounded-md hover:bg-sidebar-accent/50 transition-colors" title={t("common.logout")}>
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2.5 mb-2">
                <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-semibold text-primary flex-shrink-0">
                  {user.fullName.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-sidebar-foreground truncate">{user.fullName}</p>
                  <div className="flex items-center gap-1">
                    <Shield className="h-2.5 w-2.5 text-muted-foreground" />
                    <span className="text-[10px] text-muted-foreground">{ROLE_LABELS[user.role] || user.role}</span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 mb-1">
                <LanguageSwitcher className="flex-1 justify-center text-[10px]" />
              </div>
              <div className="flex gap-1">
                <Link href="/mobile" onClick={onMobileClose} className="flex items-center gap-1.5 flex-1 px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors">
                  <Smartphone className="h-3 w-3" />
                  Mobile
                </Link>
                <button onClick={() => logout()} className="flex items-center gap-1.5 flex-1 px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors">
                  <LogOut className="h-3 w-3" />
                  {t("common.logout")}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <button
        onClick={onToggle}
        className={cn(
          "hidden lg:flex items-center justify-center border-t border-sidebar-border py-2 text-muted-foreground hover:text-sidebar-foreground hover:bg-sidebar-accent/50 transition-colors"
        )}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
      </button>
    </div>
  );

  return (
    <>
      <div className="hidden lg:block flex-shrink-0">
        {sidebarContent}
      </div>

      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="fixed inset-0 bg-black/40" onClick={onMobileClose} />
          <div className="relative z-50 w-60 flex-shrink-0">
            <button
              onClick={onMobileClose}
              className="absolute top-3 right-3 z-10 text-sidebar-foreground/70 hover:text-sidebar-foreground p-1 rounded-md"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="h-full">
              <div className="flex h-full w-60 flex-col bg-sidebar border-r border-sidebar-border">
                <div className="flex h-14 shrink-0 items-center px-4 border-b border-sidebar-border">
                  <Activity className="h-5 w-5 text-primary flex-shrink-0" />
                  <span className="text-base font-semibold text-sidebar-foreground ml-2">MedCore HIMS</span>
                </div>
                <div className="flex flex-1 flex-col overflow-y-auto py-3">
                  <nav className="flex-1 space-y-0.5 px-3">
                    {visibleNav.map((item) => {
                      const hasChildren = !!item.children?.length;
                      const groupOpen = !!openGroups[item.name];
                      const groupActive = isActive(item.href);

                      if (hasChildren) {
                        return (
                          <div key={item.name}>
                            <button
                              type="button"
                              onClick={() => toggleGroup(item.name)}
                              className={cn(
                                groupActive
                                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                                  : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                                "group w-full flex items-center rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors"
                              )}
                              data-testid={`nav-group-mobile-${item.name.toLowerCase()}`}
                            >
                              <item.icon
                                className={cn(
                                  groupActive ? "text-sidebar-accent-foreground" : "text-sidebar-foreground/70 group-hover:text-sidebar-foreground",
                                  "mr-2.5 h-4.5 w-4.5 flex-shrink-0"
                                )}
                                aria-hidden="true"
                              />
                              <span className="truncate flex-1 text-left">{navLabel(item)}</span>
                              {groupOpen
                                ? <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                                : <ChevronRight className="h-3.5 w-3.5 opacity-70" />}
                            </button>
                            {groupOpen && (
                              <div className="mt-0.5 ml-7 space-y-0.5 border-l border-sidebar-border/50 pl-2">
                                {item.children!.map(child => (
                                  <Link
                                    key={child.href}
                                    href={child.href}
                                    onClick={onMobileClose}
                                    className={cn(
                                      isChildActive(child.href, item.href)
                                        ? "bg-sidebar-accent text-sidebar-accent-foreground"
                                        : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                                      "block rounded-md text-sm font-medium transition-colors px-2.5 py-1"
                                    )}
                                    data-testid={`nav-mobile-${item.name.toLowerCase()}-${child.name.toLowerCase()}`}
                                  >
                                    <span className="truncate">{t(child.i18nKey, { defaultValue: child.name })}</span>
                                  </Link>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      }

                      return (
                        <Link
                          key={item.name}
                          href={item.href}
                          onClick={onMobileClose}
                          className={cn(
                            isActive(item.href)
                              ? "bg-sidebar-accent text-sidebar-accent-foreground"
                              : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                            "group flex items-center rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors"
                          )}
                        >
                          <item.icon
                            className={cn(
                              isActive(item.href) ? "text-sidebar-accent-foreground" : "text-sidebar-foreground/70",
                              "mr-2.5 h-4.5 w-4.5 flex-shrink-0"
                            )}
                          />
                          <span className="truncate">{navLabel(item)}</span>
                        </Link>
                      );
                    })}
                  </nav>
                </div>
                {user && (
                  <div className="border-t border-sidebar-border p-3">
                    <div className="flex items-center gap-2.5 mb-2">
                      <div className="h-7 w-7 rounded-full bg-primary/10 flex items-center justify-center text-xs font-semibold text-primary">
                        {user.fullName.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-sidebar-foreground truncate">{user.fullName}</p>
                        <span className="text-[10px] text-muted-foreground">{ROLE_LABELS[user.role] || user.role}</span>
                      </div>
                    </div>
                    <div className="mb-1">
                      <LanguageSwitcher className="w-full justify-center text-[10px]" />
                    </div>
                    <button onClick={() => logout()} className="flex items-center gap-1.5 w-full px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors">
                      <LogOut className="h-3 w-3" />
                      {t("common.logout")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
