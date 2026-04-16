import { useAuth } from "@/contexts/AuthContext";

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
