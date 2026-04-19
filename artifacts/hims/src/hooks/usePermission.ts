import { useAuth } from "@/contexts/AuthContext";

export function useAllowedBranches() {
  const { allowedBranchIds, allowedBranches, rbacAdmin } = useAuth();
  return {
    /** null = unrestricted (admin or all-branch user) */
    allowedBranchIds: rbacAdmin ? null : allowedBranchIds,
    /** id+name list filtered to scope (or all branches when unrestricted) */
    branches: allowedBranches,
    isAllBranches: rbacAdmin || allowedBranchIds === null,
    isBranchAllowed: (branchId: number | null | undefined) => {
      if (rbacAdmin) return true;
      if (allowedBranchIds === null) return true;
      if (branchId == null) return false;
      return allowedBranchIds.includes(Number(branchId));
    },
  };
}

function key(module: string, screen?: string | null, tab?: string | null, action?: string) {
  return `${module}:${screen || "*"}:${tab || "*"}:${action}`;
}

export function usePermission() {
  const { rbacAdmin, rbacPermissions } = useAuth();

  const can = (module: string, action: string, screen?: string | null, tab?: string | null) => {
    if (rbacAdmin) return true;
    return !!rbacPermissions[key(module, screen, tab, action)];
  };

  const canAny = (module: string, actions: string[], screen?: string | null, tab?: string | null) => {
    if (rbacAdmin) return true;
    return actions.some(a => rbacPermissions[key(module, screen, tab, a)]);
  };

  const canAll = (module: string, actions: string[], screen?: string | null, tab?: string | null) => {
    if (rbacAdmin) return true;
    return actions.every(a => rbacPermissions[key(module, screen, tab, a)]);
  };

  const allowedActions = (module: string, screen?: string | null, tab?: string | null): string[] => {
    if (rbacAdmin) return ["*"];
    const prefix = `${module}:${screen || "*"}:${tab || "*"}:`;
    return Object.keys(rbacPermissions)
      .filter(k => k.startsWith(prefix) && rbacPermissions[k])
      .map(k => k.slice(prefix.length));
  };

  return { can, canAny, canAll, allowedActions, isAdmin: rbacAdmin };
}
