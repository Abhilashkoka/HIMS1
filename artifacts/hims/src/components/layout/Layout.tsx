import { ReactNode, useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Sidebar } from "./Sidebar";
import { Menu, Building2, RefreshCw } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { NotificationBell } from "@/components/NotificationBell";
import { InboxBellMenu } from "@/components/InboxBellMenu";
import { BranchSwitcher } from "@/components/layout/BranchSwitcher";
import { EntitySwitcher } from "@/components/layout/EntitySwitcher";
import { ApiReplicaUptime } from "@/components/ApiReplicaUptime";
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
  // Task #1220 — surface the same in-app bell that physiotherapists
  // got in their sub-nav (Task #1207) for the two roles that also
  // receive in-app notifications but used to have to navigate to a
  // dashboard card to find them. Each role only sees rows addressed
  // to its server-side `recipient_type` bucket, so a receptionist
  // never sees therapist alerts and vice versa.
  const showReceptionInboxBell =
    isAuthenticated &&
    hasRole("receptionist", "front_desk", "vc_coordinator", "branch_manager");
  const showAdminInboxBell =
    isAuthenticated && hasRole("org_admin", "super_admin", "branch_admin");
  // Task #493 — the API replica uptime indicator is gated to all admin
  // roles the underlying /public-api/system/uptime endpoint allows
  // (org/super/branch admin), not just the entity-switcher set
  // (`isAdmin`), so a branch admin triaging an incident on their
  // own branch's pages still sees "did this just restart?".
  const showApiReplicaUptime =
    isAuthenticated && hasRole("org_admin", "super_admin", "branch_admin");
  const branchLabel = isAdmin
    ? selectedBranchName
    : (user?.branchName || (user?.branchId ? `Branch #${user.branchId}` : "All branches"));
  const showHeader = isAuthenticated || showAdminBell || canSwitch;
  // Manual "Refresh data" button in the header. Even though React Query
  // is configured to refetch on window focus + reconnect, the focus
  // event isn't reliably fired when the app runs inside an iframe (the
  // Replit Canvas preview, an embedded portal, etc.) because the parent
  // page owns focus, not the iframe's window. This button gives the
  // user an unambiguous way to force every active query on the current
  // page to refetch from the server.
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      // `invalidateQueries()` marks every cached query stale AND, for
      // queries currently mounted on screen, triggers a refetch. That's
      // exactly the "pull latest from server" behaviour the user wants.
      await queryClient.invalidateQueries();
      toast({ title: "Data refreshed", description: "Showing the latest from the server." });
    } catch (err: any) {
      toast({
        title: "Refresh failed",
        description: err?.message || "Could not refresh data. Try again.",
        variant: "destructive",
      });
    } finally {
      setRefreshing(false);
    }
  };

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
    return undefined;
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
            {/*
              Task #493 — surface the API replica's uptime in the
              shared admin chrome so admins can spot a recently
              restarted replica from any admin screen, not just the
              Webhooks page where the badge originally shipped (Task
              #425). Gated to admin roles since the underlying
              endpoint is admin-only; the `enabled` prop keeps staff
              tabs from issuing a guaranteed 401/403 round-trip on
              every page load.
            */}
            <ApiReplicaUptime
              enabled={showApiReplicaUptime}
              className="hidden sm:inline-flex"
            />
            {isAuthenticated && (
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing}
                aria-label="Refresh data"
                title="Refresh data on this page"
                data-testid="button-refresh-data"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-accent border border-border transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                />
                <span className="hidden sm:inline">{refreshing ? "Refreshing…" : "Refresh"}</span>
              </button>
            )}
            <EntitySwitcher />
            {canSwitch && <BranchSwitcher />}
            {showReceptionInboxBell && (
              <InboxBellMenu
                recipientType="coordinator"
                surface="reception"
                heading="Notifications"
                emptyMessage="You're all caught up — no new front-desk alerts."
              />
            )}
            {showAdminInboxBell && (
              <InboxBellMenu
                recipientType="department"
                surface="admin"
                heading="Notifications"
                emptyMessage="You're all caught up — no new department alerts."
              />
            )}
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
