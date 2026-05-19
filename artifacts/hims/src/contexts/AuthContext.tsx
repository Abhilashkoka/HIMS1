import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ROUTER_BASE,
  buildLoginRedirectPath,
  getCurrentInAppPath,
} from "@/lib/loginRedirect";

const API = import.meta.env.VITE_API_URL || "/api";
const INACTIVITY_TIMEOUT = 30 * 60 * 1000;
const TOKEN_REFRESH_BUFFER = 2 * 60 * 1000;

interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  email: string | null;
  role: string;
  branchId: number | null;
  branchName: string | null;
  permissions: string[];
}

interface AuthState {
  user: AuthUser | null;
  accessToken: string | null;
  refreshToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

const WRITE_ROLES: Record<string, string[]> = {
  tpa_master: ["org_admin", "super_admin", "branch_admin"],
  tpa_preauth: ["org_admin", "super_admin", "branch_admin", "billing_manager", "tpa_coordinator", "doctor"],
  tpa_claims: ["org_admin", "super_admin", "branch_admin", "billing_manager", "tpa_coordinator"],
  tpa_billing: ["org_admin", "super_admin", "branch_admin", "billing_manager", "billing_executive"],
  tpa_reconciliation: ["org_admin", "super_admin", "branch_admin", "billing_manager", "accounts_executive"],
  tpa_reports: ["org_admin", "super_admin", "branch_admin", "billing_manager"],
  tpa_fraud: ["org_admin", "super_admin", "branch_admin", "billing_manager", "medical_director", "compliance_officer"],
  tpa_registration: ["org_admin", "super_admin", "branch_admin", "tpa_coordinator", "front_desk"],
};

interface AuthContextType extends AuthState {
  login: (username: string, password: string) => Promise<{ success: boolean; error?: string; mfaRequired?: boolean; mfaToken?: string }>;
  loginWithMfa: (mfaToken: string, code: string) => Promise<{ success: boolean; error?: string }>;
  /**
   * Sign the current user out and send them to `/login`.
   *
   * - When called with no arguments (the UI "Logout" button) the user goes
   *   to a bare `/login` so the next sign-in lands on the dashboard.
   * - Internal callers (inactivity timer, refresh-token failure) pass
   *   `{ keepIntent: true }` so the current URL is preserved as a
   *   `?redirect=` param. After signing back in we send the admin to
   *   wherever they were trying to go before being kicked out.
   *
   * The optional first arg is typed loosely so existing usages like
   * `onClick={logout}` (which would pass a MouseEvent) keep working — only
   * an explicit `{ keepIntent: true }` opts in to redirect capture.
   */
  logout: (opts?: { keepIntent?: boolean }) => Promise<void>;
  hasPermission: (module: string) => boolean;
  hasRole: (...roles: string[]) => boolean;
  canWriteModule: (module: string) => boolean;
  rbacAdmin: boolean;
  rbacPermissions: Record<string, boolean>;
  /** null = all branches; number[] = explicit allowed branches */
  allowedBranchIds: number[] | null;
  /** Branches the user is allowed to see (id+name pairs) */
  allowedBranches: { id: number; name: string }[];
  /**
   * Module keys that are turned OFF for the caller's tenant/branch via
   * Settings → Modules. The Sidebar filters nav items whose MODULE_MAP key
   * is in this list. Org/super admins still see the entries (so they can
   * flip them back on) but other roles do not.
   */
  disabledModules: string[];
  refreshPermissions: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

function getStored(): { accessToken: string | null; refreshToken: string | null; user: AuthUser | null } {
  try {
    const accessToken = localStorage.getItem("hims_access_token");
    const refreshToken = localStorage.getItem("hims_refresh_token");
    const userStr = localStorage.getItem("hims_user");
    const user = userStr ? JSON.parse(userStr) : null;
    return { accessToken, refreshToken, user };
  } catch {
    return { accessToken: null, refreshToken: null, user: null };
  }
}

function setStored(accessToken: string, refreshToken: string, user: AuthUser) {
  localStorage.setItem("hims_access_token", accessToken);
  localStorage.setItem("hims_refresh_token", refreshToken);
  localStorage.setItem("hims_user", JSON.stringify(user));
}

function clearStored() {
  localStorage.removeItem("hims_access_token");
  localStorage.removeItem("hims_refresh_token");
  localStorage.removeItem("hims_user");
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    accessToken: null,
    refreshToken: null,
    isAuthenticated: false,
    isLoading: true,
  });

  // React Query cache handle — used to wipe per-user data on logout and
  // to force every active query to refetch fresh data after login so the
  // new user never sees stale dashboards/lists from the previous session.
  const queryClient = useQueryClient();

  const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const refreshingRef = useRef<Promise<boolean> | null>(null);
  const [rbacAdmin, setRbacAdmin] = useState(false);
  const [rbacPermissions, setRbacPermissions] = useState<Record<string, boolean>>({});
  const [allowedBranchIds, setAllowedBranchIds] = useState<number[] | null>(null);
  const [allowedBranches, setAllowedBranches] = useState<{ id: number; name: string }[]>([]);
  const [disabledModules, setDisabledModules] = useState<string[]>([]);

  const refreshPermissions = useCallback(async () => {
    const t = localStorage.getItem("hims_access_token");
    if (!t) return;
    try {
      const r = await fetch(`${API}/auth/permissions`, { headers: { Authorization: `Bearer ${t}` } });
      if (!r.ok) return;
      const data = await r.json();
      setRbacAdmin(!!data.admin);
      setRbacPermissions(data.permissions || {});
      setAllowedBranchIds(data.allowedBranchIds === undefined ? null : data.allowedBranchIds);
      setAllowedBranches(Array.isArray(data.branches) ? data.branches : []);
      setDisabledModules(Array.isArray(data.disabledModules) ? data.disabledModules : []);
    } catch {}
  }, []);

  const logout = useCallback(async (opts?: { keepIntent?: boolean }) => {
    // Optional-chained access keeps DOM event handlers safe: `onClick={logout}`
    // resolves to a structurally-compatible MouseEvent that simply doesn't
    // carry a `keepIntent` property, so `keepIntent` evaluates to false.
    // Only explicit `{ keepIntent: true }` from the inactivity timer / the
    // refresh-token failure path opts in to capturing the current URL.
    const keepIntent = opts?.keepIntent === true;

    const token = localStorage.getItem("hims_access_token");
    if (token) {
      try {
        await fetch(`${API}/auth/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        });
      } catch {}
    }
    clearStored();

    // Drop every cached query so the next user never sees the previous
    // user's data flash on screen before a refetch lands. Safe to call
    // even when nothing is cached.
    try { queryClient.clear(); } catch {}

    // Move the URL bar to `/login` (optionally with `?redirect=<current>`)
    // before flipping React state. We use `replaceState` so the current
    // protected URL doesn't end up in the back-button history. Wouter v3
    // patches `replaceState` to dispatch its own event, so the in-app router
    // re-renders with the new location automatically.
    if (typeof window !== "undefined") {
      const intent = keepIntent ? getCurrentInAppPath() : null;
      const target = keepIntent
        ? buildLoginRedirectPath(intent, { reason: "expired" })
        : "/login";
      const fullPath = `${ROUTER_BASE}${target}`;
      const currentFull = `${window.location.pathname}${window.location.search}`;
      if (currentFull !== fullPath) {
        try {
          window.history.replaceState(null, "", fullPath);
        } catch {}
      }
    }

    setRbacAdmin(false); setRbacPermissions({});
    setAllowedBranchIds(null); setAllowedBranches([]);
    setState({ user: null, accessToken: null, refreshToken: null, isAuthenticated: false, isLoading: false });
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
  }, []);

  const refreshAccessToken = useCallback(async (): Promise<boolean> => {
    if (refreshingRef.current) return refreshingRef.current;
    const promise = (async () => {
      const stored = getStored();
      if (!stored.refreshToken) { await logout({ keepIntent: true }); return false; }
      try {
        const res = await fetch(`${API}/auth/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: stored.refreshToken }),
        });
        if (!res.ok) { await logout({ keepIntent: true }); return false; }
        const data = await res.json();
        localStorage.setItem("hims_access_token", data.accessToken);
        localStorage.setItem("hims_refresh_token", data.refreshToken);
        setState(prev => ({ ...prev, accessToken: data.accessToken, refreshToken: data.refreshToken }));
        scheduleTokenRefresh();
        return true;
      } catch { await logout({ keepIntent: true }); return false; }
      finally { refreshingRef.current = null; }
    })();
    refreshingRef.current = promise;
    return promise;
  }, [logout, queryClient]);

  const scheduleTokenRefresh = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => { refreshAccessToken(); }, 7 * 60 * 60 * 1000);
  }, [refreshAccessToken]);

  const resetInactivityTimer = useCallback(() => {
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    if (!state.isAuthenticated && !getStored().accessToken) return;
    inactivityTimerRef.current = setTimeout(() => { logout({ keepIntent: true }); }, INACTIVITY_TIMEOUT);
  }, [state.isAuthenticated, logout]);

  useEffect(() => {
    const stored = getStored();
    if (stored.accessToken && stored.user) {
      setState({
        user: stored.user,
        accessToken: stored.accessToken,
        refreshToken: stored.refreshToken,
        isAuthenticated: true,
        isLoading: false,
      });
    } else {
      setState(prev => ({ ...prev, isLoading: false }));
    }
  }, []);

  useEffect(() => {
    if (!state.isAuthenticated) return;
    resetInactivityTimer();
    scheduleTokenRefresh();
    refreshPermissions();

    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    heartbeatRef.current = setInterval(async () => {
      const t = localStorage.getItem("hims_access_token");
      if (!t) return;
      try {
        const r = await fetch(`${API}/auth/heartbeat`, {
          method: "POST",
          headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
        });
        if (r.status === 401) {
          await refreshAccessToken();
        }
      } catch {}
    }, 5 * 60 * 1000);

    const events = ["mousedown", "keydown", "scroll", "touchstart"];
    const handler = () => resetInactivityTimer();
    events.forEach(e => window.addEventListener(e, handler));
    return () => {
      events.forEach(e => window.removeEventListener(e, handler));
      if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    };
  }, [state.isAuthenticated, resetInactivityTimer, scheduleTokenRefresh, refreshAccessToken]);

  const login = async (username: string, password: string) => {
    try {
      const res = await fetch(`${API}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Login failed" }));
        return { success: false, error: err.error || "Login failed" };
      }
      const data = await res.json();
      if (data.mfaRequired) {
        return { success: false, mfaRequired: true, mfaToken: data.mfaToken };
      }
      setStored(data.accessToken, data.refreshToken, data.user);
      // Defensive: cache should already be empty if the previous session
      // logged out cleanly, but clear it again so a hard refresh that
      // arrived at /login with a stale RQ cache still gets a clean slate.
      try { queryClient.clear(); } catch {}
      setState({
        user: data.user,
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        isAuthenticated: true,
        isLoading: false,
      });
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || "Network error" };
    }
  };

  const loginWithMfa = async (mfaToken: string, code: string) => {
    try {
      const res = await fetch(`${API}/auth/mfa/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mfaToken, code: code.trim() }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "MFA verification failed" }));
        return { success: false, error: err.error || "MFA verification failed" };
      }
      const data = await res.json();
      setStored(data.accessToken, data.refreshToken, data.user);
      try { queryClient.clear(); } catch {}
      setState({
        user: data.user,
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        isAuthenticated: true,
        isLoading: false,
      });
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || "Network error" };
    }
  };

  const hasPermission = (module: string) => {
    if (!state.user) return false;
    if (state.user.permissions.includes("*")) return true;
    return state.user.permissions.includes(module);
  };

  const hasRole = (...roles: string[]) => {
    if (!state.user) return false;
    if (state.user.role === "org_admin") return true;
    return roles.includes(state.user.role);
  };

  const canWriteModule = (module: string) => {
    if (!state.user) return false;
    const allowed = WRITE_ROLES[module];
    if (!allowed) return true;
    return allowed.includes(state.user.role);
  };

  return (
    <AuthContext.Provider value={{ ...state, login, loginWithMfa, logout, hasPermission, hasRole, canWriteModule, rbacAdmin, rbacPermissions, allowedBranchIds, allowedBranches, disabledModules, refreshPermissions }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

/**
 * Soft variant of `useAuth` that returns `null` instead of throwing
 * when the consumer is rendered outside an `<AuthProvider>` (typical
 * in unit tests that mount a single page in isolation). Use this for
 * non-essential UI that should degrade to a sensible default rather
 * than blow up the whole render — e.g. an RBAC-gated picker that
 * hides itself when the auth state is unknown.
 */
export function useOptionalAuth(): AuthContextType | null {
  return useContext(AuthContext);
}
