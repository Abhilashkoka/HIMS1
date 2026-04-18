import { createContext, useContext, useEffect, useMemo, useState, useCallback, ReactNode } from "react";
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
}

const Ctx = createContext<AppearanceCtx | null>(null);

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

  const orgLocked = loadOrgLocked();
  const branchLocked = branchId != null ? loadBranchLocked(branchId) : false;

  const patch = useCallback((partial: Partial<ThemeSpec>) => {
    const id = scope === "user" ? userId ?? undefined : scope === "branch" ? branchId ?? undefined : undefined;
    if (scope === "organization" && !canEditOrg) return;
    if (scope === "branch" && !canEditBranch) return;
    const current = loadTheme(scope, id) || {};
    saveTheme(scope, id, { ...current, ...partial });
    refresh();
  }, [scope, userId, branchId, canEditOrg, canEditBranch, refresh]);

  const reset = useCallback(() => {
    const id = scope === "user" ? userId ?? undefined : scope === "branch" ? branchId ?? undefined : undefined;
    if (scope === "organization" && !canEditOrg) return;
    if (scope === "branch" && !canEditBranch) return;
    saveTheme(scope, id, null);
    refresh();
  }, [scope, userId, branchId, canEditOrg, canEditBranch, refresh]);

  const setOrgLockedHandler = useCallback((v: boolean) => {
    if (!canEditOrg) return;
    saveOrgLocked(v);
    refresh();
  }, [canEditOrg, refresh]);

  const setBranchLockedHandler = useCallback((v: boolean) => {
    if (!canEditBranch || branchId == null) return;
    saveBranchLocked(branchId, v);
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
    } as AppearanceCtx;
  }
  return ctx;
}
