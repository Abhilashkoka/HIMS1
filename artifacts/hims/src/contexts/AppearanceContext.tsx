import { createContext, useContext, useEffect, useMemo, useRef, useState, useCallback, ReactNode } from "react";
import {
  ThemeSpec,
  Scope,
  DEFAULT_THEME,
  resolveTheme,
  applyTheme,
  saveTheme,
  loadTheme,
  loadOrgLocked,
  saveOrgLocked,
  loadBranchLocked,
  saveBranchLocked,
  EVENT_NAME,
} from "@/lib/appearance";
import { useAuth } from "@/contexts/AuthContext";
import {
  fetchBranding,
  saveBrandingScope,
  deleteBrandingScope,
  setBrandingLock,
} from "@/lib/branding-api";

interface AppearanceCtx {
  spec: ThemeSpec;
  lockedBy: Scope | null;
  scope: Scope;
  setScope: (s: Scope) => void;
  patch: (partial: Partial<ThemeSpec>) => void;
  reset: () => void;
  orgLocked: boolean;
  setOrgLocked: (v: boolean) => void;
  branchLocked: boolean;
  setBranchLocked: (v: boolean) => void;
  canEditOrg: boolean;
  canEditBranch: boolean;
  branchId: number | null;
  userId: number | string | null;
  reloadFromStorage: () => void;
  syncStatus: "idle" | "saving" | "error";
}

const Ctx = createContext<AppearanceCtx | null>(null);

const SYNC_DEBOUNCE_MS = 600;

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const branchId = user?.branchId ?? null;
  const role = user?.role ?? "guest";
  const canEditOrg = role === "org_admin" || role === "super_admin";
  const canEditBranch = canEditOrg || role === "branch_admin" || role === "admin";

  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick(t => t + 1), []);

  const [scope, setScope] = useState<Scope>(() => (canEditOrg ? "organization" : canEditBranch ? "branch" : "user"));
  const [syncStatus, setSyncStatus] = useState<"idle" | "saving" | "error">("idle");

  useEffect(() => {
    setScope(canEditOrg ? "organization" : canEditBranch ? "branch" : "user");
  }, [canEditOrg, canEditBranch, userId]);

  const { spec, lockedBy } = useMemo(
    () => resolveTheme({ userId: userId ?? undefined, branchId: branchId ?? undefined }),
    [userId, branchId, tick]
  );

  useEffect(() => {
    applyTheme(spec);
  }, [spec]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handler = () => refresh();
    const storageHandler = (e: StorageEvent) => {
      if (e.key && (e.key.startsWith("hims_theme_") || e.key === "hims_theme_org_locked")) refresh();
    };
    window.addEventListener(EVENT_NAME, handler);
    window.addEventListener("storage", storageHandler);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const mqHandler = () => {
      if (spec.mode === "system") applyTheme(spec);
    };
    mq.addEventListener?.("change", mqHandler);
    return () => {
      window.removeEventListener(EVENT_NAME, handler);
      window.removeEventListener("storage", storageHandler);
      mq.removeEventListener?.("change", mqHandler);
    };
  }, [refresh, spec]);

  // Load from server when auth becomes available; merge into localStorage.
  useEffect(() => {
    let cancelled = false;
    if (!userId) return;
    (async () => {
      const payload = await fetchBranding();
      if (cancelled || !payload) return;
      if (payload.organization) {
        saveTheme("organization", undefined, payload.organization.spec || {});
        saveOrgLocked(!!payload.organization.locked);
      }
      if (payload.branch && branchId != null) {
        saveTheme("branch", branchId, payload.branch.spec || {});
        saveBranchLocked(branchId, !!payload.branch.locked);
      }
      if (payload.user) {
        saveTheme("user", userId, payload.user.spec || {});
      }
      refresh();
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, branchId, refresh]);

  const orgLocked = loadOrgLocked();
  const branchLocked = branchId != null ? loadBranchLocked(branchId) : false;

  // Debounced server sync per scope.
  const syncTimers = useRef<Record<Scope, ReturnType<typeof setTimeout> | null>>({
    organization: null,
    branch: null,
    user: null,
  });

  const queueSync = useCallback((targetScope: Scope, fullSpec: Partial<ThemeSpec> | null) => {
    if (typeof window === "undefined") return;
    const existing = syncTimers.current[targetScope];
    if (existing) clearTimeout(existing);
    setSyncStatus("saving");
    syncTimers.current[targetScope] = setTimeout(async () => {
      let ok = false;
      if (fullSpec === null) {
        ok = await deleteBrandingScope(targetScope);
      } else {
        const res = await saveBrandingScope(targetScope, fullSpec);
        ok = res.ok;
      }
      setSyncStatus(ok ? "idle" : "error");
    }, SYNC_DEBOUNCE_MS);
  }, []);

  const patch = useCallback((partial: Partial<ThemeSpec>) => {
    const id = scope === "user" ? userId ?? undefined : scope === "branch" ? branchId ?? undefined : undefined;
    if (scope === "organization" && !canEditOrg) return;
    if (scope === "branch" && !canEditBranch) return;
    const current = loadTheme(scope, id) || {};
    const next = { ...current, ...partial };
    saveTheme(scope, id, next);
    queueSync(scope, next);
    refresh();
  }, [scope, userId, branchId, canEditOrg, canEditBranch, refresh, queueSync]);

  const reset = useCallback(() => {
    const id = scope === "user" ? userId ?? undefined : scope === "branch" ? branchId ?? undefined : undefined;
    if (scope === "organization" && !canEditOrg) return;
    if (scope === "branch" && !canEditBranch) return;
    saveTheme(scope, id, null);
    queueSync(scope, null);
    refresh();
  }, [scope, userId, branchId, canEditOrg, canEditBranch, refresh, queueSync]);

  const setOrgLockedHandler = useCallback((v: boolean) => {
    if (!canEditOrg) return;
    saveOrgLocked(v);
    setSyncStatus("saving");
    setBrandingLock("organization", v).then((ok) => setSyncStatus(ok ? "idle" : "error"));
    refresh();
  }, [canEditOrg, refresh]);

  const setBranchLockedHandler = useCallback((v: boolean) => {
    if (!canEditBranch || branchId == null) return;
    saveBranchLocked(branchId, v);
    setSyncStatus("saving");
    setBrandingLock("branch", v).then((ok) => setSyncStatus(ok ? "idle" : "error"));
    refresh();
  }, [canEditBranch, branchId, refresh]);

  const value: AppearanceCtx = {
    spec,
    lockedBy,
    scope,
    setScope,
    patch,
    reset,
    orgLocked,
    setOrgLocked: setOrgLockedHandler,
    branchLocked,
    setBranchLocked: setBranchLockedHandler,
    canEditOrg,
    canEditBranch,
    branchId,
    userId: userId ?? null,
    reloadFromStorage: refresh,
    syncStatus,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAppearance() {
  const ctx = useContext(Ctx);
  if (!ctx) {
    return {
      spec: DEFAULT_THEME,
      lockedBy: null as Scope | null,
      scope: "user" as Scope,
      setScope: () => {},
      patch: () => {},
      reset: () => {},
      orgLocked: false,
      setOrgLocked: () => {},
      branchLocked: false,
      setBranchLocked: () => {},
      canEditOrg: false,
      canEditBranch: false,
      branchId: null,
      userId: null,
      reloadFromStorage: () => {},
      syncStatus: "idle" as const,
    } as AppearanceCtx;
  }
  return ctx;
}

/**
 * Convenience hook for non-settings screens (login page, print headers,
 * report covers, sidebar, etc.) that just want the active brand details.
 * Always returns the merged effective theme for the current user.
 */
export function useBranding() {
  const { spec } = useAppearance();
  return {
    brandName: spec.brandName,
    brandTagline: spec.brandTagline,
    logoDataUrl: spec.logoDataUrl,
    faviconDataUrl: spec.faviconDataUrl,
    primaryColor: spec.primary,
    accentColor: spec.accent,
    successColor: spec.success,
    warningColor: spec.warning,
    destructiveColor: spec.destructive,
  };
}
