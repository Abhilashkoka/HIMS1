import { useCallback, useEffect, useMemo, useState } from "react";
import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  ShieldAlert,
  Loader2,
  CheckCircle2,
  XCircle,
  Server,
  FlaskConical,
  Eye,
} from "lucide-react";
import { AI_TASK_CATEGORY_ORDER } from "@workspace/shared";

const API = import.meta.env.VITE_API_URL || "/api";

interface ProviderModel {
  id: string;
  label: string;
  multimodal: boolean;
}

interface ProviderView {
  id: string;
  label: string;
  description: string;
  isLocal: boolean;
  credentialAvailable: boolean;
  isEnabled: boolean;
  baseUrl: string | null;
  model: string | null;
  hasApiKey: boolean;
  supportsVision: boolean;
  models: ProviderModel[];
}

interface TaskView {
  key: string;
  label: string;
  description: string;
  category: string;
  multimodal: boolean;
  defaultProvider: string;
  defaultModel: string;
  providerId: string | null;
  modelId: string | null;
}

interface AiModelsResponse {
  providers: ProviderView[];
  tasks: TaskView[];
}

/** Encode a provider+model pair as a single Select value. */
function pack(providerId: string, modelId: string): string {
  return `${providerId}::${modelId}`;
}
function unpack(value: string): { providerId: string; modelId: string } {
  const idx = value.indexOf("::");
  return { providerId: value.slice(0, idx), modelId: value.slice(idx + 2) };
}

/**
 * Settings → AI Models tab.
 *
 * Two sections mirroring the multi-LLM routing layer:
 *   1. Provider cards — connection status, enable switch, and (for the custom
 *      local provider) the OpenAI-compatible endpoint config + vision flag.
 *   2. Per-task routing table — picks the provider+model each AI task uses.
 *      Image tasks only offer vision-capable models so a route can't strand
 *      symptom-photo analysis on a text-only model.
 *
 * Backend gates this to org_admin / super_admin via `requireOrgOrSuperAdmin`;
 * the component also checks `hasRole` so a non-admin deep link sees a notice.
 */
export default function SettingsAiModels() {
  const { hasRole } = useAuth();
  const { toast } = useToast();
  const allowed = hasRole("org_admin", "super_admin");

  const [data, setData] = useState<AiModelsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingTasks, setPendingTasks] = useState<Set<string>>(new Set());
  const [savingProvider, setSavingProvider] = useState<string | null>(null);

  // Local-provider draft fields (controlled separately from server state).
  const [localBaseUrl, setLocalBaseUrl] = useState("");
  const [localModel, setLocalModel] = useState("");
  const [localApiKey, setLocalApiKey] = useState("");
  const [localVision, setLocalVision] = useState(false);

  // Routing test control.
  const [testTask, setTestTask] = useState<string>("general_query");
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await authFetch(`${API}/admin/ai-models`);
      if (!r.ok) {
        if (r.status === 403) {
          setError("Only Org Admin and Super Admin can manage AI models.");
          setData(null);
          return;
        }
        throw new Error(`HTTP ${r.status}`);
      }
      const json = (await r.json()) as AiModelsResponse;
      setData(json);
      const local = json.providers.find((p) => p.isLocal);
      if (local) {
        setLocalBaseUrl(local.baseUrl ?? "");
        setLocalModel(local.model ?? "");
        setLocalVision(local.supportsVision);
        setLocalApiKey("");
      }
    } catch (e) {
      setError((e as Error).message || "Failed to load AI model settings");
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
    if (!data) return [];
    const buckets = new Map<string, TaskView[]>();
    for (const cat of AI_TASK_CATEGORY_ORDER) buckets.set(cat.id, []);
    for (const t of data.tasks) {
      if (!buckets.has(t.category)) buckets.set(t.category, []);
      buckets.get(t.category)!.push(t);
    }
    return AI_TASK_CATEGORY_ORDER.map((c) => ({
      ...c,
      items: buckets.get(c.id) ?? [],
    })).filter((g) => g.items.length > 0);
  }, [data]);

  const setTaskPending = (key: string, on: boolean) =>
    setPendingTasks((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  /**
   * Build the selectable provider+model options for one task, filtered to
   * vision-capable models when the task analyzes images. Disabled/unconfigured
   * providers are still offered (the resolver falls back) but annotated.
   */
  const optionsForTask = (task: TaskView) => {
    if (!data) return [] as Array<{ value: string; label: string; usable: boolean }>;
    const out: Array<{ value: string; label: string; usable: boolean }> = [];
    for (const p of data.providers) {
      const usable = p.isLocal
        ? p.isEnabled && Boolean(p.baseUrl && p.model)
        : p.isEnabled && p.credentialAvailable;
      if (p.isLocal) {
        if (!p.model) continue; // nothing to route to until configured
        if (task.multimodal && !p.supportsVision) continue;
        out.push({
          value: pack(p.id, p.model),
          label: `${p.label} — ${p.model}`,
          usable,
        });
      } else {
        for (const m of p.models) {
          if (task.multimodal && !m.multimodal) continue;
          out.push({
            value: pack(p.id, m.id),
            label: `${p.label} — ${m.label}`,
            usable,
          });
        }
      }
    }
    return out;
  };

  const handleRouteChange = async (task: TaskView, value: string) => {
    const { providerId, modelId } = unpack(value);
    setTaskPending(task.key, true);
    try {
      const r = await authFetch(`${API}/admin/ai-models/route`, {
        method: "PUT",
        body: JSON.stringify({ taskKey: task.key, providerId, modelId }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({} as { error?: string }));
        throw new Error(body.error || `HTTP ${r.status}`);
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              tasks: prev.tasks.map((t) =>
                t.key === task.key ? { ...t, providerId, modelId } : t,
              ),
            }
          : prev,
      );
      toast({
        title: "Route saved",
        description: `${task.label} now uses ${value.replace("::", " / ")}.`,
      });
    } catch (e) {
      toast({ title: "Save failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setTaskPending(task.key, false);
    }
  };

  const handleProviderEnable = async (provider: ProviderView, next: boolean) => {
    setSavingProvider(provider.id);
    try {
      const r = await authFetch(`${API}/admin/ai-models/provider`, {
        method: "PUT",
        body: JSON.stringify({ providerId: provider.id, isEnabled: next }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({} as { error?: string }));
        throw new Error(body.error || `HTTP ${r.status}`);
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              providers: prev.providers.map((p) =>
                p.id === provider.id ? { ...p, isEnabled: next } : p,
              ),
            }
          : prev,
      );
      toast({
        title: next ? "Provider enabled" : "Provider disabled",
        description: `${provider.label} is now ${next ? "available" : "unavailable"} for routing.`,
      });
    } catch (e) {
      toast({ title: "Save failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSavingProvider(null);
    }
  };

  const handleLocalSave = async (provider: ProviderView, enable: boolean) => {
    setSavingProvider(provider.id);
    try {
      const body: Record<string, unknown> = {
        providerId: provider.id,
        isEnabled: enable,
        baseUrl: localBaseUrl.trim() || null,
        model: localModel.trim() || null,
        supportsVision: localVision,
      };
      // Only send api_key when the admin typed one (empty = keep existing).
      if (localApiKey.trim()) body.apiKey = localApiKey.trim();
      const r = await authFetch(`${API}/admin/ai-models/provider`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const resp = await r.json().catch(() => ({} as { error?: string }));
        throw new Error(resp.error || `HTTP ${r.status}`);
      }
      toast({
        title: "Local LLM saved",
        description: enable
          ? "Your custom endpoint is configured and enabled."
          : "Settings saved (provider remains disabled).",
      });
      setLocalApiKey("");
      await load();
    } catch (e) {
      toast({ title: "Save failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSavingProvider(null);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const r = await authFetch(`${API}/admin/ai-models/test`, {
        method: "POST",
        body: JSON.stringify({ taskKey: testTask }),
      });
      const body = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        resolved?: { providerId: string; modelId: string; fellBack?: boolean };
        serviceStatus?: string;
        error?: string;
      };
      if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
      const route = body.resolved
        ? `${body.resolved.providerId} / ${body.resolved.modelId}`
        : "unknown";
      toast({
        title: body.ok ? "Route reachable" : "Route resolved, service unreachable",
        description: body.ok
          ? `Resolved to ${route} and the AI service replied.`
          : `Resolved to ${route}, but the AI service did not answer (${body.serviceStatus ?? "no status"}).`,
        variant: body.ok ? undefined : "destructive",
      });
    } catch (e) {
      toast({ title: "Test failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setTesting(false);
    }
  };

  if (!allowed) {
    return (
      <Card data-testid="ai-models-locked">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="h-4 w-4 text-destructive" /> Restricted
          </CardTitle>
          <CardDescription>
            Only Org Admin and Super Admin can manage AI model routing.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const local = data?.providers.find((p) => p.isLocal) ?? null;
  const cloudProviders = data?.providers.filter((p) => !p.isLocal) ?? [];

  return (
    <div className="space-y-6" data-testid="ai-models-panel">
      {error && (
        <div className="text-sm text-destructive" data-testid="ai-models-error">
          {error}
        </div>
      )}
      {loading && (
        <div
          className="flex items-center gap-2 text-sm text-muted-foreground"
          data-testid="ai-models-loading"
        >
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      )}

      {!loading && data && (
        <>
          {/* ── Providers ─────────────────────────────────────────── */}
          <Card data-testid="ai-providers-card">
            <CardHeader>
              <CardTitle>AI Providers</CardTitle>
              <CardDescription>
                Cloud providers connect automatically through Replit AI
                Integrations — their keys are managed for you and never stored
                here. Enable the providers you want available for routing. The
                Local LLM is your own OpenAI-compatible endpoint and stays
                disabled until you configure it.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {cloudProviders.map((p) => (
                <div
                  key={p.id}
                  className="flex items-start justify-between gap-4 rounded-md border p-3"
                  data-testid={`provider-row-${p.id}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium">{p.label}</p>
                      {p.credentialAvailable ? (
                        <Badge variant="secondary" className="gap-1" data-testid={`provider-creds-${p.id}`}>
                          <CheckCircle2 className="h-3 w-3" /> Credentials present
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="gap-1 text-muted-foreground" data-testid={`provider-nocreds-${p.id}`}>
                          <XCircle className="h-3 w-3" /> Not provisioned
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm text-muted-foreground">{p.description}</p>
                  </div>
                  <Switch
                    checked={p.isEnabled}
                    disabled={savingProvider === p.id || !p.credentialAvailable}
                    onCheckedChange={(v) => void handleProviderEnable(p, v)}
                    data-testid={`switch-provider-${p.id}`}
                    aria-label={`Enable ${p.label}`}
                  />
                </div>
              ))}

              {/* Local / custom provider */}
              {local && (
                <div
                  className="rounded-md border p-3 space-y-3"
                  data-testid="provider-row-local"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium flex items-center gap-1.5">
                          <Server className="h-4 w-4" /> {local.label}
                        </p>
                        <Badge
                          variant={local.isEnabled ? "secondary" : "outline"}
                          data-testid="provider-local-status"
                        >
                          {local.isEnabled ? "Enabled" : "Disabled"}
                        </Badge>
                        {local.hasApiKey && (
                          <Badge variant="outline" data-testid="provider-local-haskey">
                            Key set
                          </Badge>
                        )}
                      </div>
                      <p className="text-sm text-muted-foreground">{local.description}</p>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="local-base-url">Base URL</Label>
                      <Input
                        id="local-base-url"
                        placeholder="https://my-llm.internal/v1"
                        value={localBaseUrl}
                        onChange={(e) => setLocalBaseUrl(e.target.value)}
                        data-testid="input-local-base-url"
                      />
                    </div>
                    <div>
                      <Label htmlFor="local-model">Model name</Label>
                      <Input
                        id="local-model"
                        placeholder="llama-3.1-8b-instruct"
                        value={localModel}
                        onChange={(e) => setLocalModel(e.target.value)}
                        data-testid="input-local-model"
                      />
                    </div>
                    <div>
                      <Label htmlFor="local-api-key">
                        API key {local.hasApiKey && <span className="text-muted-foreground">(leave blank to keep)</span>}
                      </Label>
                      <Input
                        id="local-api-key"
                        type="password"
                        placeholder={local.hasApiKey ? "•••••••• set" : "optional"}
                        value={localApiKey}
                        onChange={(e) => setLocalApiKey(e.target.value)}
                        data-testid="input-local-api-key"
                      />
                    </div>
                    <div className="flex items-end">
                      <label className="flex items-center gap-2 text-sm" htmlFor="switch-local-vision">
                        <Switch
                          id="switch-local-vision"
                          checked={localVision}
                          onCheckedChange={setLocalVision}
                          data-testid="switch-local-vision"
                        />
                        <span className="flex items-center gap-1">
                          <Eye className="h-3.5 w-3.5" /> Supports image input (vision)
                        </span>
                      </label>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={savingProvider === local.id}
                      onClick={() => void handleLocalSave(local, false)}
                      data-testid="button-local-save"
                    >
                      {savingProvider === local.id ? "Saving…" : "Save"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        savingProvider === local.id ||
                        !localBaseUrl.trim() ||
                        !localModel.trim()
                      }
                      onClick={() => void handleLocalSave(local, true)}
                      data-testid="button-local-save-enable"
                    >
                      Save & enable
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* ── Per-task routing ──────────────────────────────────── */}
          <Card data-testid="ai-routing-card">
            <CardHeader>
              <CardTitle>Task Routing</CardTitle>
              <CardDescription>
                Choose which provider and model serves each AI task. Image tasks
                only list vision-capable models so photo analysis can never be
                routed to a text-only model. If a chosen provider is unavailable
                at runtime, the system automatically falls back to a working one.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {grouped.map((group) => (
                <div key={group.id} className="space-y-3">
                  <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                    {group.label}
                  </h3>
                  <div className="space-y-2">
                    {group.items.map((t) => {
                      const effProvider = t.providerId ?? t.defaultProvider;
                      const effModel = t.modelId ?? t.defaultModel;
                      const value = pack(effProvider, effModel);
                      const options = optionsForTask(t);
                      // Guarantee the current value is selectable even if its
                      // provider/model isn't in the filtered list.
                      if (!options.some((o) => o.value === value)) {
                        options.unshift({
                          value,
                          label: `${effProvider} — ${effModel}`,
                          usable: false,
                        });
                      }
                      const isPending = pendingTasks.has(t.key);
                      return (
                        <div
                          key={t.key}
                          className="flex items-start justify-between gap-4 rounded-md border p-3"
                          data-testid={`task-row-${t.key}`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p className="font-medium">{t.label}</p>
                              {t.multimodal && (
                                <Badge variant="outline" className="gap-1" data-testid={`badge-vision-${t.key}`}>
                                  <Eye className="h-3 w-3" /> Image
                                </Badge>
                              )}
                              {!t.providerId && (
                                <Badge variant="outline" data-testid={`badge-default-${t.key}`}>
                                  Default
                                </Badge>
                              )}
                            </div>
                            <p className="text-sm text-muted-foreground">{t.description}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            {isPending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                            <Select
                              value={value}
                              onValueChange={(v) => void handleRouteChange(t, v)}
                              disabled={isPending}
                            >
                              <SelectTrigger
                                className="w-[260px]"
                                data-testid={`select-route-${t.key}`}
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {options.map((o) => (
                                  <SelectItem
                                    key={o.value}
                                    value={o.value}
                                    data-testid={`route-option-${t.key}-${o.value}`}
                                  >
                                    {o.label}
                                    {!o.usable && " (unavailable)"}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* ── Test routing ──────────────────────────────────────── */}
          <Card data-testid="ai-test-card">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FlaskConical className="h-4 w-4" /> Test a route
              </CardTitle>
              <CardDescription>
                Resolve a task to its effective provider/model and send a tiny
                round-trip to confirm the AI service answers.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-end gap-3">
              <div>
                <Label htmlFor="test-task-select">Task</Label>
                <Select value={testTask} onValueChange={setTestTask}>
                  <SelectTrigger id="test-task-select" className="w-[260px]" data-testid="select-test-task">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {data.tasks.map((t) => (
                      <SelectItem key={t.key} value={t.key} data-testid={`test-task-${t.key}`}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                variant="secondary"
                onClick={() => void handleTest()}
                disabled={testing}
                data-testid="button-test-route"
              >
                {testing ? "Testing…" : "Run test"}
              </Button>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
