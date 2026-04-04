import { Link, useLocation } from "wouter";
import { 
  LayoutDashboard, 
  Users, 
  Stethoscope, 
  Bed, 
  Calendar, 
  FlaskConical, 
  UserRound, 
  Settings,
  Pill,
  ClipboardList,
  Activity,
  Microscope,
  ScanLine,
} from "lucide-react";
import { cn } from "@/lib/utils";

const navigation = [
  { name: "Dashboard", href: "/", icon: LayoutDashboard },
  {
    name: "Patients",
    href: "/patients",
    icon: Users,
  },
  {
    name: "OPD Module",
    icon: Stethoscope,
    children: [
      { name: "Queue & Workspace", href: "/opd" },
      { name: "Visit History", href: "/opd/visits" },
      { name: "Prescriptions", href: "/opd/prescriptions" },
    ],
  },
  {
    name: "IPD Module",
    icon: Bed,
    children: [
      { name: "Ward Overview", href: "/ipd" },
      { name: "Admissions", href: "/ipd/admissions" },
    ],
  },
  { name: "Appointments", href: "/appointments", icon: Calendar },
  { name: "Pathology", href: "/pathology", icon: Microscope },
  { name: "Radiology", href: "/radiology", icon: ScanLine },
  { name: "Lab Reports", href: "/lab-reports", icon: FlaskConical },
  { name: "Doctors", href: "/doctors", icon: UserRound },
  { name: "Settings", href: "/settings", icon: Settings },
];

export function Sidebar() {
  const [location] = useLocation();

  const isActive = (path: string) => {
    if (path === "/" && location !== "/") return false;
    return location.startsWith(path);
  };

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
          {navigation.map((item) => {
            if (item.children) {
              return (
                <div key={item.name} className="space-y-1 pb-2">
                  <div className="flex items-center px-2 py-2 text-sm font-medium text-sidebar-foreground/70">
                    <item.icon className="mr-3 h-5 w-5 flex-shrink-0" />
                    {item.name}
                  </div>
                  <div className="space-y-1 pl-10">
                    {item.children.map((subItem) => (
                      <Link
                        key={subItem.name}
                        href={subItem.href}
                        className={cn(
                          isActive(subItem.href)
                            ? "bg-sidebar-accent text-sidebar-accent-foreground"
                            : "text-sidebar-foreground/70 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground",
                          "group flex items-center rounded-md px-2 py-1.5 text-sm font-medium transition-colors"
                        )}
                      >
                        {subItem.name}
                      </Link>
                    ))}
                  </div>
                </div>
              );
            }

            return (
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
            );
          })}
        </nav>
      </div>
    </div>
  );
}
