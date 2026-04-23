import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Webhook, Plus, Trash2, GitBranch, Globe } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

interface Subscription {
  id: number;
  url: string;
  branch_id: number | null;
  event_types?: string[];
  eventTypes?: string[];
  is_active?: boolean;
  isActive?: boolean;
  created_at?: string;
  createdAt?: string;
}

interface Delivery {
  id: number;
  subscription_id: number;
  event_id: number;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  next_attempt_at: string | null;
  delivered_at: string | null;
  created_at: string;
  url: string;
  branch_id: number | null;
}

interface Branch { id: number; name: string }

function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  return authFetch(`${API}${url}`, init).then(async (r) => {
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${r.status})`);
    }
    return r.json();
  });
}

function BranchCell({ branchId, branches }: { branchId: number | null; branches: Branch[] }) {
  if (branchId == null) {
    return (
      <Badge variant="secondary" className="gap-1">
        <Globe className="h-3 w-3" /> All branches
      </Badge>
    );
  }
  const name = branches.find((b) => b.id === branchId)?.name ?? `Branch #${branchId}`;
  return (
    <Badge variant="outline" className="gap-1">
      <GitBranch className="h-3 w-3" /> {name}
    </Badge>
  );
}

export default function WebhookSubscriptions() {
  const { user, hasRole } = useAuth();
  const isOrgAdmin = hasRole("org_admin", "super_admin");
  const { toast } = useToast();
  const qc = useQueryClient();

  const subsQuery = useQuery<{ rows: Subscription[] }>({
    queryKey: ["public-api-webhooks"],
    queryFn: () => jsonFetch<{ rows: Subscription[] }>("/public-api/webhooks"),
  });

  const deliveriesQuery = useQuery<{ rows: Delivery[] }>({
    queryKey: ["public-api-webhook-deliveries"],
    queryFn: () => jsonFetch<{ rows: Delivery[] }>("/public-api/webhooks/deliveries?limit=50"),
  });

  // Org admins need the branch list to choose a target. Branch admins do not.
  const branchesQuery = useQuery<Branch[]>({
    queryKey: ["admin-branches"],
    queryFn: () => jsonFetch<Branch[]>("/admin/branches"),
    enabled: isOrgAdmin,
  });

  const branches: Branch[] = useMemo(() => {
    if (isOrgAdmin) return branchesQuery.data ?? [];
    // Branch admin: synthesise a single-entry list from their own user record
    // so the BranchCell can resolve names without an extra fetch.
    if (user?.branchId != null) return [{ id: user.branchId, name: user.branchName ?? `Branch #${user.branchId}` }];
    return [];
  }, [isOrgAdmin, branchesQuery.data, user?.branchId, user?.branchName]);

  // Create form state
  const [url, setUrl] = useState("");
  const [eventsRaw, setEventsRaw] = useState("");
  // "" = org-wide ; otherwise stringified branch id
  const [targetBranch, setTargetBranch] = useState<string>("");

  const create = useMutation({
    mutationFn: () => {
      const eventTypes = eventsRaw.split(",").map((s) => s.trim()).filter(Boolean);
      const body: Record<string, unknown> = { url: url.trim(), eventTypes };
      if (isOrgAdmin && targetBranch !== "") body.branchId = Number(targetBranch);
      return jsonFetch<Subscription>("/public-api/webhooks", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      setUrl(""); setEventsRaw(""); setTargetBranch("");
      qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
      toast({ title: "Subscription created" });
    },
    onError: (e: Error) => toast({ title: "Failed to create subscription", description: e.message, variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: (id: number) => jsonFetch<{ ok: true }>(`/public-api/webhooks/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
      toast({ title: "Subscription removed" });
    },
    onError: (e: Error) => toast({ title: "Failed to remove", description: e.message, variant: "destructive" }),
  });

  const subs = subsQuery.data?.rows ?? [];
  const deliveries = deliveriesQuery.data?.rows ?? [];

  return (
    <div className="p-8 max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <Webhook className="h-6 w-6" /> Webhook Subscriptions
        </h1>
        <p className="text-muted-foreground">
          Push outbound HTTP events to partner systems. Subscriptions can be org-wide or pinned to a single branch.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Create subscription</CardTitle>
          <CardDescription>
            Enter the destination URL and a comma-separated list of event types
            (e.g. <code>patient.created, visit.updated</code>).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Destination URL</Label>
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/hooks/hims"
                data-testid="input-webhook-url"
              />
            </div>
            <div className="space-y-2">
              <Label>Event types (comma separated)</Label>
              <Input
                value={eventsRaw}
                onChange={(e) => setEventsRaw(e.target.value)}
                placeholder="patient.created, visit.updated"
                data-testid="input-webhook-events"
              />
            </div>
          </div>

          <div className="space-y-2 max-w-sm">
            <Label>Scope</Label>
            {isOrgAdmin ? (
              <Select value={targetBranch === "" ? "__all__" : targetBranch} onValueChange={(v) => setTargetBranch(v === "__all__" ? "" : v)}>
                <SelectTrigger data-testid="select-webhook-branch">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All branches (org-wide)</SelectItem>
                  {(branchesQuery.data ?? []).map((b) => (
                    <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <div className="text-sm rounded-md border bg-muted/40 px-3 py-2 flex items-center gap-2" data-testid="text-webhook-branch-fixed">
                <GitBranch className="h-3.5 w-3.5" />
                {user?.branchName ?? (user?.branchId != null ? `Branch #${user.branchId}` : "Your branch")}
                <span className="text-xs text-muted-foreground ml-1">(branch admins can only manage their own branch)</span>
              </div>
            )}
          </div>

          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || !url.trim() || !eventsRaw.trim()}
            data-testid="button-create-webhook"
          >
            <Plus className="h-4 w-4 mr-1" />
            {create.isPending ? "Creating..." : "Create subscription"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Active subscriptions</CardTitle>
          <CardDescription>
            {subsQuery.isLoading ? "Loading..." : `${subs.length} subscription${subs.length === 1 ? "" : "s"}.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {subs.length === 0 && !subsQuery.isLoading ? (
            <p className="text-sm text-muted-foreground text-center py-8">No subscriptions yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">URL</th>
                    <th className="text-left font-medium px-4 py-2">Branch</th>
                    <th className="text-left font-medium px-4 py-2">Events</th>
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {subs.map((s) => {
                    const events = s.event_types ?? s.eventTypes ?? [];
                    return (
                      <tr key={s.id} className="border-t" data-testid={`row-webhook-${s.id}`}>
                        <td className="px-4 py-2 font-mono text-xs break-all">{s.url}</td>
                        <td className="px-4 py-2" data-testid={`cell-webhook-branch-${s.id}`}>
                          <BranchCell branchId={s.branch_id} branches={branches} />
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap gap-1">
                            {events.map((e) => (
                              <Badge key={e} variant="outline" className="text-xs">{e}</Badge>
                            ))}
                          </div>
                        </td>
                        <td className="px-4 py-2 text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => remove.mutate(s.id)}
                            disabled={remove.isPending}
                            data-testid={`button-delete-webhook-${s.id}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent deliveries</CardTitle>
          <CardDescription>
            Last {deliveries.length} delivery attempt{deliveries.length === 1 ? "" : "s"}.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {deliveries.length === 0 && !deliveriesQuery.isLoading ? (
            <p className="text-sm text-muted-foreground text-center py-8">No deliveries recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">When</th>
                    <th className="text-left font-medium px-4 py-2">Event</th>
                    <th className="text-left font-medium px-4 py-2">URL</th>
                    <th className="text-left font-medium px-4 py-2">Branch</th>
                    <th className="text-left font-medium px-4 py-2">Status</th>
                    <th className="text-right font-medium px-4 py-2">Attempts</th>
                    <th className="text-right font-medium px-4 py-2">HTTP</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id} className="border-t align-top" data-testid={`row-delivery-${d.id}`}>
                      <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(d.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs">{d.event_type}</td>
                      <td className="px-4 py-2 font-mono text-xs break-all">{d.url}</td>
                      <td className="px-4 py-2" data-testid={`cell-delivery-branch-${d.id}`}>
                        <BranchCell branchId={d.branch_id} branches={branches} />
                      </td>
                      <td className="px-4 py-2">
                        <Badge
                          variant={d.status === "delivered" ? "default" : d.status === "failed" ? "destructive" : "secondary"}
                          className="text-xs"
                        >
                          {d.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 text-right">{d.attempts}</td>
                      <td className="px-4 py-2 text-right text-xs">{d.response_code ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
