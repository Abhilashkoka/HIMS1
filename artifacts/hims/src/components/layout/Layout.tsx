import { ReactNode, useState, useEffect } from "react";
import { Sidebar } from "./Sidebar";
import { Menu, Building2 } from "lucide-react";
import { NotificationBell } from "@/components/NotificationBell";
import { BranchSwitcher } from "@/components/layout/BranchSwitcher";
import { EntitySwitcher } from "@/components/layout/EntitySwitcher";
import { useAuth } from "@/contexts/AuthContext";
import { useBranch } from "@/contexts/BranchContext";

interface LayoutProps {
  children: ReactNode;
}

const STORAGE_KEY = "hims-sidebar-collapsed";

export function Layout({ children }: LayoutProps) {
  const { hasRole, isAuthenticated, user } = useAuth();
  const { canSwitch, selectedBranchName } = useBranch();
  const showAdminBell = isAuthenticated && hasRole("org_admin", "super_admin");
  const isAdmin = !!user && (user.role === "org_admin" || user.role === "super_admin");
  const branchLabel = isAdmin
    ? selectedBranchName
    : (user?.branchName || (user?.branchId ? `Branch #${user.branchId}` : "All branches"));
  const showHeader = isAuthenticated || showAdminBell || canSwitch;
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(STORAGE_KEY) === "true"; } catch { return false; }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const check = () => {
      const mobile = window.innerWidth < 1024;
      setIsMobile(mobile);
      if (!mobile && mobileOpen) setMobileOpen(false);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [mobileOpen]);

  useEffect(() => {
    if (mobileOpen) {
      document.body.style.overflow = "hidden";
      return () => { document.body.style.overflow = ""; };
    }
  }, [mobileOpen]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(STORAGE_KEY, String(next)); } catch {}
  };

  return (
    <div className="flex h-screen w-full bg-background overflow-hidden">
      <Sidebar
        collapsed={collapsed}
        onToggle={toggleCollapsed}
        mobileOpen={mobileOpen}
        onMobileClose={() => setMobileOpen(false)}
      />
      <main className="flex-1 flex flex-col h-full overflow-hidden min-w-0">
        <div
          className={
            showHeader
              ? "flex items-center h-14 px-3 lg:px-4 border-b border-border bg-background flex-shrink-0"
              : "lg:hidden flex items-center h-14 px-3 border-b border-border bg-background flex-shrink-0"
          }
        >
          <button
            onClick={() => setMobileOpen(true)}
            className="lg:hidden p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
          >
            <Menu className="h-5 w-5" />
          </button>
          <span className="lg:hidden text-sm font-semibold text-foreground ml-2">MedCore HIMS</span>
          {isAuthenticated && user && (
            <div
              className="hidden lg:flex items-center gap-2 min-w-0"
              data-testid="user-branch-info"
            >
              <Building2 className="h-4 w-4 text-muted-foreground shrink-0" />
              <div className="flex flex-col leading-tight min-w-0">
                <span className="text-xs font-semibold text-foreground truncate">
                  {user.fullName || user.username}
                </span>
                <span className="text-[10px] text-muted-foreground truncate">
                  {branchLabel}
                </span>
              </div>
            </div>
          )}
          <div className="ml-auto flex items-center gap-2">
            <EntitySwitcher />
            {canSwitch && <BranchSwitcher />}
            {showAdminBell && <NotificationBell />}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {children}
        </div>
      </main>
    </div>
  );
}
