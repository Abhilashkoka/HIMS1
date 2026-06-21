import { createContext, useContext, useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import {
  ROUTER_BASE,
  buildVendorLoginRedirectPath,
  getCurrentVendorInAppPath,
} from "@/lib/loginRedirect";

const API = import.meta.env.VITE_API_URL || "/api";

// Mirror the admin AuthContext: sign a vendor out after 30 minutes of no
// interaction. The vendor portal issues a single 8h JWT with no refresh
// endpoint, so there is no token-refresh schedule to mirror here — only the
// inactivity timeout, which calls `logout({ keepIntent: true })` so the
// vendor is bounced to `/vendor-portal/login?redirect=<current-path>` and
// lands back on the same page after signing in again.
const INACTIVITY_TIMEOUT = 30 * 60 * 1000;

interface VendorUser {
  id: number;
  name: string;
  email: string;
  role: string;
  vendor_name: string;
  vendor_id: number;
}

interface VendorAuthState {
  user: VendorUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
}

interface VendorAuthContextType extends VendorAuthState {
  login: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  logout: (opts?: { keepIntent?: boolean }) => void;
  acceptInvite: (token: string, password: string, name: string) => Promise<{ success: boolean; error?: string }>;
}

const VendorAuthContext = createContext<VendorAuthContextType | null>(null);

function getStored() {
  try {
    const token = localStorage.getItem("vendor_portal_token");
    const userStr = localStorage.getItem("vendor_portal_user");
    const user = userStr ? JSON.parse(userStr) : null;
    return { token, user };
  } catch {
    return { token: null, user: null };
  }
}

function setStored(token: string, user: VendorUser) {
  localStorage.setItem("vendor_portal_token", token);
  localStorage.setItem("vendor_portal_user", JSON.stringify(user));
}

function clearStored() {
  localStorage.removeItem("vendor_portal_token");
  localStorage.removeItem("vendor_portal_user");
}

export function vendorAuthHeaders() {
  const token = localStorage.getItem("vendor_portal_token") || "";
  return { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
}

// The active provider registers its `logout` here so the module-level
// `vendorFetch` wrapper can react to a 401 (token rejected by the API) by
// logging the vendor out while preserving the page they were on. We keep this
// as a module-level callback (rather than threading `logout` through every
// call site) so any vendor API call routed through `vendorFetch` gets
// consistent redirect-capture behaviour.
let onVendorUnauthorized: ((opts?: { keepIntent?: boolean }) => void) | null = null;

/**
 * Auth-aware `fetch` for vendor-portal API calls. It attaches the vendor's
 * bearer token (and a JSON Content-Type when sending a non-FormData body) and,
 * on a 401 response, triggers `logout({ keepIntent: true })` so the vendor is
 * bounced to `/vendor-portal/login?redirect=<current-path>` and returned to the
 * same page after re-authenticating. The response is still returned so callers
 * keep their existing `res.ok` error handling.
 */
export async function vendorFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const token = localStorage.getItem("vendor_portal_token") || "";
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  const headers = new Headers(init.headers as HeadersInit | undefined);
  if (!headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!isFormData && init.body != null && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(input, { ...init, headers });
  if (res.status === 401) {
    onVendorUnauthorized?.({ keepIntent: true });
  }
  return res;
}

export function VendorAuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<VendorAuthState>({
    user: null,
    token: null,
    isAuthenticated: false,
    isLoading: true,
  });

  const inactivityTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const { token, user } = getStored();
    if (token && user) {
      setState({ user, token, isAuthenticated: true, isLoading: false });
    } else {
      setState((prev) => ({ ...prev, isLoading: false }));
    }
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    try {
      const res = await fetch(`${API}/vendor-portal/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) return { success: false, error: data.error || "Login failed" };
      setStored(data.token, data.user);
      setState({ user: data.user, token: data.token, isAuthenticated: true, isLoading: false });
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || "Network error" };
    }
  }, []);

  const logout = useCallback((opts?: { keepIntent?: boolean }) => {
    const keepIntent = opts?.keepIntent === true;
    clearStored();

    if (typeof window !== "undefined") {
      const intent = keepIntent ? getCurrentVendorInAppPath() : null;
      const target = keepIntent ? buildVendorLoginRedirectPath(intent) : "/vendor-portal/login";
      const fullPath = `${ROUTER_BASE}${target}`;
      const currentFull = `${window.location.pathname}${window.location.search}`;
      if (currentFull !== fullPath) {
        try {
          window.history.replaceState(null, "", fullPath);
        } catch {}
      }
    }

    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    setState({ user: null, token: null, isAuthenticated: false, isLoading: false });
  }, []);

  useEffect(() => {
    onVendorUnauthorized = logout;
    return () => {
      if (onVendorUnauthorized === logout) onVendorUnauthorized = null;
    };
  }, [logout]);

  // (Re)arm the inactivity countdown. Each qualifying interaction resets it;
  // when it fires we log the vendor out while preserving their current page so
  // they return to it after signing back in. Guarded so a stray reset after
  // logout (e.g. a trailing scroll event) never re-arms the timer.
  const resetInactivityTimer = useCallback(() => {
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    if (!state.isAuthenticated && !getStored().token) return;
    inactivityTimerRef.current = setTimeout(() => {
      logout({ keepIntent: true });
    }, INACTIVITY_TIMEOUT);
  }, [state.isAuthenticated, logout]);

  useEffect(() => {
    if (!state.isAuthenticated) return;
    resetInactivityTimer();

    const events = ["mousedown", "keydown", "scroll", "touchstart"];
    const handler = () => resetInactivityTimer();
    events.forEach((e) => window.addEventListener(e, handler));
    return () => {
      events.forEach((e) => window.removeEventListener(e, handler));
      if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    };
  }, [state.isAuthenticated, resetInactivityTimer]);

  const acceptInvite = useCallback(async (inviteToken: string, password: string, name: string) => {
    try {
      const res = await fetch(`${API}/vendor-portal/accept-invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: inviteToken, password, name }),
      });
      const data = await res.json();
      if (!res.ok) return { success: false, error: data.error || "Failed to accept invite" };
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || "Network error" };
    }
  }, []);

  return (
    <VendorAuthContext.Provider value={{ ...state, login, logout, acceptInvite }}>
      {children}
    </VendorAuthContext.Provider>
  );
}

export function useVendorAuth() {
  const ctx = useContext(VendorAuthContext);
  if (!ctx) throw new Error("useVendorAuth must be used within VendorAuthProvider");
  return ctx;
}
