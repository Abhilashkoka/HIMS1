import { useEffect, useMemo, useState, useCallback } from "react";
import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ShieldAlert, RotateCcw, Loader2 } from "lucide-react";
import {
  MODULE_REGISTRY,
  MODULE_CATEGORY_ORDER,
  type ModuleRegistryEntry,
} from "@workspace/shared";

const API = import.meta.env.VITE_API_URL || "/api";

interface BranchLite { id: number; name: string }

interface TogglesResponse {
  modules: ModuleRegistryEntry[];
  branches: BranchLite[];
  orgOverrides: Record<string, boolean>;
  branchOverrides: Record<string, Record<string, boolean>>;
  effective: Record<string, boolean>;
}

/**
 * Settings → Modules tab.
 *
 * Renders one switch per registry entry, grouped by category. The "Org default"
 * column edits the org-level row in `module_toggles`. Switching to a branch tab
 * edits per-branch overrides; clearing an override reverts the branch to the
 * org default.
 *
 * Backend gates this UI to org_admin / super_admin via
 * `requireOrgOrSuperAdmin`. The component additionally checks `hasRole` so
 * non-admins who somehow land here see a friendly notice instead of a confused
 * blank list.
 */
export default function SettingsModuleToggles() {
  const { hasRole, refreshPermissions } = useAuth();
  const { toast } = useToast();
  const allowed = hasRole("org_admin", "super_admin");

  const [data, setData] = useState<TogglesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedScope, setSelectedScope] = useState<"org" | string>("org");
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await authFetch(`${API}/admin/module-toggles`);
      if (!r.ok) {
        if (r.status === 403) {
          setError("Only Org Admin and Super Admin can manage module toggles.");
          setData(null);
          return;
        }
        throw new Error(`HTTP ${r.status}`);
      }
      const json = (await r.json()) as TogglesResponse;
      setData(json);
    } catch (e) {
      setError((e as Error).message || "Failed to load module toggles");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!allowed) {
      setLoading(false);
      return;
    }
    void load();
  }, [allowed, load]);

  const grouped = useMemo(() => {
    const buckets = new Map<string, ModuleRegistryEntry[]>();
    for (const cat of MODULE_CATEGORY_ORDER) buckets.set(cat.id, []);
    for (const m of MODULE_REGISTRY) {
      buckets.get(m.category)?.push(m);
    }
    return MODULE_CATEGORY_ORDER.map((c) => ({ ...c, items: buckets.get(c.id) ?? [] }));
  }, []);

  const setPending = (key: string, on: boolean) => {
    setPendingKeys((prev) => {
      const next = new Set(prev);
      if (on) next.add(key); else next.delete(key);
      return next;
    });
  };

  const branchIdForScope = (): number | null =>
    selectedScope === "org" ? null : Number(selectedScope);

  /**
   * Resolve what state the switch should display for the active scope.
   * For org scope this is just the org override (or registry default).
   * For a branch scope we show the branch override if present, otherwise
   * the org override, otherwise the registry default — matching the
   * resolver precedence on the backend.
   */
  const computeShown = (m: ModuleRegistryEntry): { checked: boolean; source: "branch" | "org" | "default" } => {
    if (!data) return { checked: m.defaultEnabled, source: "default" };
    const branchId = branchIdForScope();
    if (branchId != null) {
      const branchOverride = data.branchOverrides[String(branchId)]?.[m.key];
      if (typeof branchOverride === "boolean") return { checked: branchOverride, source: "branch" };
    }
    const orgOverride = data.orgOverrides[m.key];
    if (typeof orgOverride === "boolean") return { checked: orgOverride, source: "org" };
    return { checked: m.defaultEnabled, source: "default" };
  };

  const handleToggle = async (m: ModuleRegistryEntry, next: boolean) => {
    if (m.required) return;
    if (!data) return;
    const branchId = branchIdForScope();
    setPending(m.key, true);
    try {
      const r = await authFetch(`${API}/admin/module-toggles`, {
        method: "PUT",
        body: JSON.stringify({ moduleKey: m.key, branchId, isEnabled: next }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({} as { error?: string }));
        throw new Error(body.error || `HTTP ${r.status}`);
      }
      // Optimistic local update so the switch reflects immediately.
      setData((prev) => {
        if (!prev) return prev;
        if (branchId == null) {
          return { ...prev, orgOverrides: { ...prev.orgOverrides, [m.key]: next } };
        }
        const branchKey = String(branchId);
        const existing = prev.branchOverrides[branchKey] ?? {};
        return {
          ...prev,
          branchOverrides: {
            ...prev.branchOverrides,
            [branchKey]: { ...existing, [m.key]: next },
          },
        };
      });
      // Refresh effective state from the server so the sidebar updates.
      void refreshPermissions();
      toast({
        title: next ? "Module enabled" : "Module disabled",
        description: branchId == null
          ? `${m.label} is now ${next ? "enabled" : "disabled"} for the whole organization.`
          : `${m.label} override saved for the selected branch.`,
      });
    } catch (e) {
      toast({
        title: "Save failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setPending(m.key, false);
    }
  };

  const handleClearOverride = async (m: ModuleRegistryEntry) => {
    if (!data) return;
    const branchId = branchIdForScope();
    setPending(m.key, true);
    try {
      const params = new URLSearchParams({ moduleKey: m.key });
      if (branchId != null) params.set("branchId", String(branchId));
      const r = await authFetch(`${API}/admin/module-toggles?${params.toString()}`, {
        method: "DELETE",
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({} as { error?: string }));
        throw new Error(body.error || `HTTP ${r.status}`);
      }
      setData((prev) => {
        if (!prev) return prev;
        if (branchId == null) {
          const next = { ...prev.orgOverrides };
          delete next[m.key];
          return { ...prev, orgOverrides: next };
        }
        const branchKey = String(branchId);
        const branch = { ...(prev.branchOverrides[branchKey] ?? {}) };
        delete branch[m.key];
        return {
          ...prev,
          branchOverrides: { ...prev.branchOverrides, [branchKey]: branch },
        };
      });
      void refreshPermissions();
      toast({
        title: "Override cleared",
        description: branchId == null
          ? `${m.label} now uses the registry default.`
          : `${m.label} now inherits the org default for this branch.`,
      });
    } catch (e) {
      toast({
        title: "Clear failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setPending(m.key, false);
    }
  };

  if (!allowed) {
    return (
      <Card data-testid="module-toggles-locked">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="h-4 w-4 text-destructive" /> Restricted
          </CardTitle>
          <CardDescription>
            Only Org Admin and Super Admin can change module on/off switches.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card data-testid="module-toggles-card">
      <CardHeader>
        <CardTitle>Modules</CardTitle>
        <CardDescription>
          Activate or deactivate modules for the whole organization or for a
          specific branch. Branch overrides win over the org default; clearing
          an override returns the branch to the org default. Required modules
          (Settings, Dashboard) cannot be disabled.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error && (
          <div className="text-sm text-destructive" data-testid="module-toggles-error">{error}</div>
        )}
        {loading && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="module-toggles-loading">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        )}
        {!loading && data && (
          <Tabs value={selectedScope} onValueChange={setSelectedScope} className="space-y-4">
            <TabsList className="flex flex-wrap h-auto gap-1" data-testid="module-toggles-scope-tabs">
              <TabsTrigger value="org" data-testid="scope-org">Org default</TabsTrigger>
              {data.branches.map((b) => (
                <TabsTrigger
                  key={b.id}
                  value={String(b.id)}
                  data-testid={`scope-branch-${b.id}`}
                >
                  {b.name}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value={selectedScope} className="space-y-6">
              {grouped.map((group) => group.items.length === 0 ? null : (
                <div key={group.id} className="space-y-3">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                    {group.label}
                  </h3>
                  <div className="space-y-2">
                    {group.items.map((m) => {
                      const { checked, source } = computeShown(m);
                      const isPending = pendingKeys.has(m.key);
                      const branchId = branchIdForScope();
                      const showsOverride = branchId == null
                        ? source === "org"
                        : source === "branch";
                      return (
                        <div
                          key={m.key}
                          className="flex items-start justify-between gap-4 rounded-md border p-3"
                          data-testid={`module-row-${m.key}`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <p className="font-medium">{m.label}</p>
                              {m.required && (
                                <Badge variant="secondary" data-testid={`badge-required-${m.key}`}>Required</Badge>
                              )}
                              {!m.required && source === "branch" && branchId != null && (
                                <Badge variant="outline" data-testid={`badge-branch-override-${m.key}`}>Branch override</Badge>
                              )}
                              {!m.required && branchId == null && source === "default" && (
                                <Badge variant="outline" data-testid={`badge-default-${m.key}`}>Default</Badge>
                              )}
                            </div>
                            <p className="text-sm text-muted-foreground">{m.description}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            {!m.required && showsOverride && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => void handleClearOverride(m)}
                                disabled={isPending}
                                data-testid={`button-clear-${m.key}`}
                                title={branchId == null ? "Revert to registry default" : "Inherit org default"}
                              >
                                <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reset
                              </Button>
                            )}
                            <Switch
                              checked={checked}
                              disabled={isPending || m.required}
                              onCheckedChange={(v) => void handleToggle(m, v)}
                              data-testid={`switch-module-${m.key}`}
                              aria-label={`Toggle ${m.label}`}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </TabsContent>
          </Tabs>
        )}
      </CardContent>
    </Card>
  );
}
