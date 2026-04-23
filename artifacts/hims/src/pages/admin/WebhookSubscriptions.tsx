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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Webhook, Plus, Trash2, GitBranch, Globe, Send, RotateCw, ChevronRight } from "lucide-react";
import { Link } from "wouter";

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

  // Filters for the deliveries log
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [eventFilter, setEventFilter] = useState("");
  const [urlFilter, setUrlFilter] = useState("");
  const [branchFilter, setBranchFilter] = useState<string>("any");
  const [pageSize, setPageSize] = useState(50);

  const deliveriesQuery = useQuery<{ rows: Delivery[]; total: number; limit: number; offset: number }>({
    queryKey: ["public-api-webhook-deliveries", statusFilter, eventFilter, urlFilter, branchFilter, pageSize],
    queryFn: () => {
      const qs = new URLSearchParams();
      qs.set("limit", String(pageSize));
      qs.set("offset", "0");
      if (statusFilter !== "all") qs.set("status", statusFilter);
      if (eventFilter.trim()) qs.set("eventType", eventFilter.trim());
      if (urlFilter.trim()) qs.set("url", urlFilter.trim());
      if (branchFilter !== "any") qs.set("branchId", branchFilter);
      return jsonFetch<{ rows: Delivery[]; total: number; limit: number; offset: number }>(
        `/public-api/webhooks/deliveries?${qs.toString()}`,
      );
    },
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

  // Test-event dialog (org admins). branchSel: "" = org-wide, otherwise stringified id.
  const [testTarget, setTestTarget] = useState<Subscription | null>(null);
  const [testBranch, setTestBranch] = useState<string>("");

  const sendTest = useMutation({
    mutationFn: (vars: { sub: Subscription; branchId: number | null }) => {
      const events = vars.sub.event_types ?? vars.sub.eventTypes ?? [];
      const body: Record<string, unknown> = {};
      if (events.length > 0) body.eventType = events[0];
      // Org admins explicitly choose the source branch (null = org-wide).
      // Branch admins are pinned server-side and must not send branchId.
      if (isOrgAdmin && vars.branchId != null) body.branchId = vars.branchId;
      return jsonFetch<{ eventId: number; queued: number }>(
        "/public-api/webhooks/test",
        { method: "POST", body: JSON.stringify(body) },
      );
    },
    onSuccess: (out) => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-deliveries"] });
      setTestTarget(null);
      toast({
        title: "Test event sent",
        description: out.queued > 0
          ? `Queued ${out.queued} delivery${out.queued === 1 ? "" : "s"} — see Recent deliveries.`
          : "Event recorded but no subscribers matched.",
      });
    },
    onError: (e: Error) => toast({ title: "Failed to send test", description: e.message, variant: "destructive" }),
  });

  function onClickSendTest(sub: Subscription) {
    if (isOrgAdmin) {
      // Prefill the picker from the subscription's own scope.
      setTestBranch(sub.branch_id == null ? "" : String(sub.branch_id));
      setTestTarget(sub);
    } else {
      // Branch admins: fire immediately, server pins the branch.
      sendTest.mutate({ sub, branchId: null });
    }
  }

  const retry = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<{ ok: true; row: Delivery }>(`/public-api/webhooks/deliveries/${id}/retry`, { method: "POST" }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-deliveries"] });
      const status = data?.row?.status;
      toast({
        title: status === "delivered" ? "Delivery retried successfully" : "Delivery re-queued",
        description: status ? `New status: ${status}` : undefined,
      });
    },
    onError: (e: Error) => toast({ title: "Failed to retry delivery", description: e.message, variant: "destructive" }),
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
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            <Link href={`/admin/webhooks/${s.id}`}>
                              <Button
                                size="sm"
                                variant="ghost"
                                data-testid={`button-view-webhook-${s.id}`}
                              >
                                View deliveries <ChevronRight className="h-4 w-4 ml-1" />
                              </Button>
                            </Link>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onClickSendTest(s)}
                              disabled={sendTest.isPending && sendTest.variables?.sub.id === s.id}
                              data-testid={`button-test-webhook-${s.id}`}
                            >
                              <Send className="h-4 w-4 mr-1" />
                              {sendTest.isPending && sendTest.variables?.sub.id === s.id ? "Sending..." : "Send test"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => remove.mutate(s.id)}
                              disabled={remove.isPending}
                              data-testid={`button-delete-webhook-${s.id}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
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
            {deliveriesQuery.isLoading
              ? "Loading deliveries..."
              : `Showing ${deliveries.length} of ${deliveriesQuery.data?.total ?? deliveries.length} matching deliver${(deliveriesQuery.data?.total ?? deliveries.length) === 1 ? "y" : "ies"}.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 px-4 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Status</Label>
              <Select
                value={statusFilter}
                onValueChange={(v) => { setStatusFilter(v); setPageSize(50); }}
              >
                <SelectTrigger data-testid="select-delivery-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  <SelectItem value="delivered">Delivered</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Event type contains</Label>
              <Input
                value={eventFilter}
                onChange={(e) => { setEventFilter(e.target.value); setPageSize(50); }}
                placeholder="patient.created"
                data-testid="input-delivery-event"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">URL contains</Label>
              <Input
                value={urlFilter}
                onChange={(e) => { setUrlFilter(e.target.value); setPageSize(50); }}
                placeholder="example.com/hooks"
                data-testid="input-delivery-url"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Branch</Label>
              {isOrgAdmin ? (
                <Select
                  value={branchFilter}
                  onValueChange={(v) => { setBranchFilter(v); setPageSize(50); }}
                >
                  <SelectTrigger data-testid="select-delivery-branch">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any branch</SelectItem>
                    <SelectItem value="__all__">Org-wide subs only</SelectItem>
                    {(branchesQuery.data ?? []).map((b) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="text-xs rounded-md border bg-muted/40 px-3 py-2 flex items-center gap-2">
                  <GitBranch className="h-3.5 w-3.5" />
                  {user?.branchName ?? "Your branch"}
                </div>
              )}
            </div>
          </div>

          {deliveries.length === 0 && !deliveriesQuery.isLoading ? (
            <p className="text-sm text-muted-foreground text-center py-8" data-testid="text-no-deliveries">
              {statusFilter !== "all" || eventFilter || urlFilter || branchFilter !== "any"
                ? "No deliveries match the current filters."
                : "No deliveries recorded yet."}
            </p>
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
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => {
                    const canRetry = d.status !== "delivered" && d.status !== "sending";
                    return (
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
                      <td className="px-4 py-2 text-right">
                        {canRetry ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => retry.mutate(d.id)}
                            disabled={retry.isPending && retry.variables === d.id}
                            data-testid={`button-retry-delivery-${d.id}`}
                          >
                            <RotateCw className={`h-3 w-3 mr-1 ${retry.isPending && retry.variables === d.id ? "animate-spin" : ""}`} />
                            Retry
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {deliveriesQuery.data && deliveries.length < (deliveriesQuery.data.total ?? 0) && (
            <div className="flex justify-center pb-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPageSize((n) => n + 50)}
                disabled={deliveriesQuery.isFetching}
                data-testid="button-load-more-deliveries"
              >
                {deliveriesQuery.isFetching ? "Loading..." : `Load 50 more (${(deliveriesQuery.data.total ?? 0) - deliveries.length} remaining)`}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={testTarget !== null} onOpenChange={(open) => { if (!open) setTestTarget(null); }}>
        <DialogContent data-testid="dialog-send-test">
          <DialogHeader>
            <DialogTitle>Send test event</DialogTitle>
            <DialogDescription>
              Fires a synthetic <code>{testTarget?.event_types?.[0] ?? testTarget?.eventTypes?.[0] ?? "ping.test"}</code> event.
              Pick the source branch for the event — only subscriptions whose
              scope matches will receive the delivery.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>Source branch</Label>
            <Select value={testBranch === "" ? "__all__" : testBranch} onValueChange={(v) => setTestBranch(v === "__all__" ? "" : v)}>
              <SelectTrigger data-testid="select-test-branch">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All branches (org-wide)</SelectItem>
                {(branchesQuery.data ?? []).map((b) => (
                  <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Defaulted to this subscription's scope. Pick a different branch to verify cross-scope filtering.
            </p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setTestTarget(null)} disabled={sendTest.isPending}>Cancel</Button>
            <Button
              onClick={() => testTarget && sendTest.mutate({ sub: testTarget, branchId: testBranch === "" ? null : Number(testBranch) })}
              disabled={sendTest.isPending}
              data-testid="button-confirm-send-test"
            >
              <Send className="h-4 w-4 mr-1" />
              {sendTest.isPending ? "Sending..." : "Send test event"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
