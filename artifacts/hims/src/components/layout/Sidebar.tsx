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
  ChevronsLeft,
  ChevronsRight,
  ChevronDown,
  ChevronRight,
  X,
} from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { useAppearance } from "@/contexts/AppearanceContext";
import { isSafeImageDataUrl } from "@/lib/appearance";

type NavItem = {
  name: string;
  href: string;
  icon: any;
  children?: { name: string; href: string }[];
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

const MODULE_MAP: Record<string, string> = {
  "/": "dashboard",
  "/patients": "patients",
  "/opd/module": "opd",
  "/ipd": "ipd",
  "/ipd/advance-deposits": "ipd",
  "/operation-theater": "ot",
  "/book-appointments": "opd",
  "/pathology": "pathology",
  "/radiology": "radiology",
  "/doctors": "doctors",
  "/inventory": "inventory",
  "/pharmacy": "pharmacy",
  "/tpa-insurance": "tpa_master",
  "/billing": "billing",
  "/finance": "billing",
  "/financial-reports": "billing",
  "/blood-bank": "blood_bank",
  "/fleet": "fleet",
  "/duty-roster": "duty_roster",
  "/budget-control": "inventory",
  "/hr": "hr",
  "/admin": "settings",
  "/admin/rbac": "settings",
  "/referral-management": "referral",
  "/dashboard-management": "settings",
  "/settings": "settings",
};

const navigation = [
  { name: "Dashboard", href: "/", icon: LayoutDashboard },
  { name: "Patients", href: "/patients", icon: Users },
  { name: "OPD Module", href: "/opd/module", icon: ClipboardList },
  { name: "IPD", href: "/ipd", icon: Bed },
  { name: "IPD Deposits", href: "/ipd/advance-deposits", icon: Wallet },
  { name: "Operation Theater", href: "/operation-theater", icon: Scissors },
  { name: "Book Appointments", href: "/book-appointments", icon: Calendar },
  { name: "Pathology", href: "/pathology", icon: Microscope },
  { name: "Radiology", href: "/radiology", icon: ScanLine },
  { name: "Blood Bank", href: "/blood-bank", icon: Droplets },
  { name: "Fleet & Ambulance", href: "/fleet", icon: Truck },
  { name: "Duty Roster", href: "/duty-roster", icon: CalendarDays },
  { name: "Doctors", href: "/doctors", icon: UserRound },
  { name: "Inventory", href: "/inventory", icon: Package },
  { name: "Pharmacy", href: "/pharmacy", icon: Pill },
  { name: "TPA / Insurance", href: "/tpa-insurance", icon: FileCheck },
  { name: "Referral Mgmt", href: "/referral-management", icon: GitBranch },
  { name: "Billing", href: "/billing", icon: CreditCard },
  { name: "Finance", href: "/finance", icon: Landmark },
  { name: "Financial Reports", href: "/financial-reports", icon: BarChart3 },
  { name: "Budget Control", href: "/budget-control", icon: Wallet },
  { name: "Human Resources", href: "/hr", icon: Building2 },
  { name: "Dashboard Mgmt", href: "/dashboard-management", icon: LayoutDashboard },
  { name: "Administration", href: "/admin", icon: Shield },
  { name: "RBAC", href: "/admin/rbac", icon: Shield },
  { name: "Settings", href: "/settings", icon: Settings },
] as NavItem[];

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  mobileOpen: boolean;
  onMobileClose: () => void;
}

export function Sidebar({ collapsed, onToggle, mobileOpen, onMobileClose }: SidebarProps) {
  const [location] = useLocation();
  const { user, logout, hasPermission } = useAuth();
  const appearance = useAppearance();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({
    // Auto-open the RBAC group when the user is currently inside it.
    RBAC: location.startsWith("/admin/rbac"),
  }));

  const toggleGroup = (name: string) =>
    setOpenGroups(prev => ({ ...prev, [name]: !prev[name] }));

  const isActive = (path: string) => {
    if (path === "/" && location !== "/") return false;
    return location.startsWith(path);
  };

  const TPA_PERMISSIONS = ["tpa_master", "tpa_reports", "tpa_preauth", "tpa_registration", "tpa_billing", "tpa_claims", "tpa_reconciliation", "tpa_fraud"];

  const visibleNav = navigation.filter(item => {
    if (item.href === "/tpa-insurance") {
      return TPA_PERMISSIONS.some(p => hasPermission(p));
    }
    const mod = MODULE_MAP[item.href];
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
                    title={collapsed ? item.name : undefined}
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
                        <span className="truncate flex-1 text-left">{item.name}</span>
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
                            isActive(child.href)
                              ? "bg-sidebar-accent text-sidebar-accent-foreground"
                              : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                            "block rounded-md text-sm font-medium transition-colors px-2.5 py-1"
                          )}
                          data-testid={`nav-${item.name.toLowerCase()}-${child.name.toLowerCase()}`}
                        >
                          <span className="truncate">{child.name}</span>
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
                title={collapsed ? item.name : undefined}
              >
                <item.icon
                  className={cn(
                    isActive(item.href) ? "text-sidebar-accent-foreground" : "text-sidebar-foreground/70 group-hover:text-sidebar-foreground",
                    "h-4.5 w-4.5 flex-shrink-0",
                    collapsed ? "" : "mr-2.5"
                  )}
                  aria-hidden="true"
                />
                {!collapsed && <span className="truncate">{item.name}</span>}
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
              <button onClick={logout} className="text-muted-foreground hover:text-foreground p-1.5 rounded-md hover:bg-sidebar-accent/50 transition-colors" title="Sign Out">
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
              <div className="flex gap-1">
                <Link href="/mobile" onClick={onMobileClose} className="flex items-center gap-1.5 flex-1 px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors">
                  <Smartphone className="h-3 w-3" />
                  Mobile
                </Link>
                <button onClick={logout} className="flex items-center gap-1.5 flex-1 px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors">
                  <LogOut className="h-3 w-3" />
                  Sign Out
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
                    {visibleNav.map((item) => (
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
                        <span className="truncate">{item.name}</span>
                      </Link>
                    ))}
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
                    <button onClick={logout} className="flex items-center gap-1.5 w-full px-2 py-1 text-[10px] font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors">
                      <LogOut className="h-3 w-3" />
                      Sign Out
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
