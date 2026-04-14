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
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";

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
  { name: "Settings", href: "/settings", icon: Settings },
];

export function Sidebar() {
  const [location] = useLocation();
  const { user, logout, hasPermission } = useAuth();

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

  return (
    <div className="flex h-full w-64 flex-col bg-sidebar border-r border-sidebar-border">
      <div className="flex h-16 shrink-0 items-center px-6 border-b border-sidebar-border">
        <Activity className="h-6 w-6 text-primary mr-2" />
        <span className="text-lg font-semibold text-sidebar-foreground">
          MedCore HIMS
        </span>
      </div>
      <div className="flex flex-1 flex-col overflow-y-auto pt-4 pb-4">
        <nav className="flex-1 space-y-1 px-4">
          {visibleNav.map((item) => (
            <Link
              key={item.name}
              href={item.href}
              className={cn(
                isActive(item.href)
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                "group flex items-center rounded-md px-2 py-2 text-sm font-medium transition-colors"
              )}
            >
              <item.icon
                className={cn(
                  isActive(item.href) ? "text-sidebar-accent-foreground" : "text-sidebar-foreground/70 group-hover:text-sidebar-foreground",
                  "mr-3 h-5 w-5 flex-shrink-0"
                )}
                aria-hidden="true"
              />
              {item.name}
            </Link>
          ))}
        </nav>
      </div>

      {user && (
        <div className="border-t border-sidebar-border p-4">
          <div className="flex items-center gap-3 mb-3">
            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-xs font-semibold text-primary">
              {user.fullName.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-sidebar-foreground truncate">{user.fullName}</p>
              <div className="flex items-center gap-1.5">
                <Shield className="h-3 w-3 text-muted-foreground" />
                <span className="text-xs text-muted-foreground">{ROLE_LABELS[user.role] || user.role}</span>
              </div>
              {user.branchName && (
                <p className="text-xs text-muted-foreground truncate">{user.branchName}</p>
              )}
            </div>
          </div>
          <Link href="/mobile" className="flex items-center gap-2 w-full px-2 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors mb-1">
            <Smartphone className="h-3.5 w-3.5" />
            Mobile View
          </Link>
          <button
            onClick={logout}
            className="flex items-center gap-2 w-full px-2 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50 rounded-md transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      )}
    </div>
  );
}
