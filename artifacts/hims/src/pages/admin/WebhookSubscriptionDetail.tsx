import { useMemo } from "react";
import { useParams, Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Webhook, ArrowLeft, RefreshCw, GitBranch, Globe, RotateCw } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

interface Subscription {
  id: number;
  url: string;
  branch_id: number | null;
  event_types: string[];
  active: boolean;
  created_at: string;
}

interface Delivery {
  id: number;
  subscription_id: number;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  next_attempt_at: string | null;
  delivered_at: string | null;
  created_at: string;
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

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "delivered") return "default";
  if (status === "failed") return "destructive";
  if (status === "retry") return "outline";
  return "secondary";
}

function fmtTs(ts: string | null | undefined): string {
  if (!ts) return "—";
  try { return new Date(ts).toLocaleString(); } catch { return String(ts); }
}

export default function WebhookSubscriptionDetail() {
  const { id } = useParams<{ id: string }>();
  const subId = Number(id);
  const { user, hasRole } = useAuth();
  const isOrgAdmin = hasRole("org_admin", "super_admin");
  const { toast } = useToast();
  const qc = useQueryClient();

  const detail = useQuery<{ subscription: Subscription; rows: Delivery[] }>({
    queryKey: ["public-api-webhook-detail", subId],
    queryFn: () => jsonFetch(`/public-api/webhooks/${subId}/deliveries?limit=100`),
    enabled: Number.isInteger(subId) && subId > 0,
    // Live feel: poll every 5s while the page is open
    refetchInterval: 5_000,
  });

  const branchesQuery = useQuery<Branch[]>({
    queryKey: ["admin-branches"],
    queryFn: () => jsonFetch<Branch[]>("/admin/branches"),
    enabled: isOrgAdmin,
  });

  const branches = useMemo<Branch[]>(() => {
    if (isOrgAdmin) return branchesQuery.data ?? [];
    if (user?.branchId != null) return [{ id: user.branchId, name: user.branchName ?? `Branch #${user.branchId}` }];
    return [];
  }, [isOrgAdmin, branchesQuery.data, user?.branchId, user?.branchName]);

  const redeliver = useMutation({
    mutationFn: (deliveryId: number) =>
      jsonFetch<{ ok: true }>(`/public-api/webhooks/deliveries/${deliveryId}/redeliver`, { method: "POST" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-detail", subId] });
      qc.invalidateQueries({ queryKey: ["public-api-webhook-deliveries"] });
      toast({ title: "Re-queued for delivery" });
    },
    onError: (e: Error) => toast({ title: "Failed to re-queue", description: e.message, variant: "destructive" }),
  });

  if (detail.isLoading) {
    return <div className="p-8 text-sm text-muted-foreground">Loading subscription…</div>;
  }
  if (detail.isError) {
    return (
      <div className="p-8 max-w-3xl space-y-4">
        <Link href="/admin/webhooks" className="text-sm text-muted-foreground inline-flex items-center gap-1" data-testid="link-back-webhooks">
          <ArrowLeft className="h-4 w-4" /> Back to subscriptions
        </Link>
        <p className="text-sm text-destructive" data-testid="text-detail-error">
          {(detail.error as Error)?.message ?? "Subscription not found."}
        </p>
      </div>
    );
  }

  const sub = detail.data!.subscription;
  const deliveries = detail.data!.rows;
  const branchName = sub.branch_id == null
    ? null
    : (branches.find((b) => b.id === sub.branch_id)?.name ?? `Branch #${sub.branch_id}`);

  return (
    <div className="p-8 max-w-6xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/admin/webhooks" className="text-sm text-muted-foreground inline-flex items-center gap-1" data-testid="link-back-webhooks">
            <ArrowLeft className="h-4 w-4" /> Back to subscriptions
          </Link>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2 mt-2">
            <Webhook className="h-6 w-6" /> Subscription #{sub.id}
          </h1>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => detail.refetch()}
          disabled={detail.isFetching}
          data-testid="button-refresh-deliveries"
        >
          <RefreshCw className={`h-4 w-4 mr-1 ${detail.isFetching ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-xs uppercase text-muted-foreground">URL</div>
            <div className="font-mono text-xs break-all" data-testid="text-sub-url">{sub.url}</div>
          </div>
          <div>
            <div className="text-xs uppercase text-muted-foreground">Scope</div>
            <div data-testid="text-sub-branch">
              {branchName == null ? (
                <Badge variant="secondary" className="gap-1"><Globe className="h-3 w-3" /> All branches</Badge>
              ) : (
                <Badge variant="outline" className="gap-1"><GitBranch className="h-3 w-3" /> {branchName}</Badge>
              )}
            </div>
          </div>
          <div>
            <div className="text-xs uppercase text-muted-foreground">Status</div>
            <Badge variant={sub.active ? "default" : "secondary"} data-testid="badge-sub-status">
              {sub.active ? "active" : "inactive"}
            </Badge>
          </div>
          <div>
            <div className="text-xs uppercase text-muted-foreground">Created</div>
            <div>{fmtTs(sub.created_at)}</div>
          </div>
          <div className="md:col-span-2">
            <div className="text-xs uppercase text-muted-foreground">Subscribed events</div>
            <div className="flex flex-wrap gap-1 mt-1">
              {(sub.event_types ?? []).map((e) => (
                <Badge key={e} variant="outline" className="text-xs">{e}</Badge>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent deliveries</CardTitle>
          <CardDescription>
            Live view of the last {deliveries.length} attempt{deliveries.length === 1 ? "" : "s"} for this subscription.
            Failed deliveries can be re-queued for another attempt.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8" data-testid="text-no-deliveries">
              No deliveries recorded for this subscription yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">When</th>
                    <th className="text-left font-medium px-4 py-2">Event type</th>
                    <th className="text-left font-medium px-4 py-2">Event id</th>
                    <th className="text-left font-medium px-4 py-2">Status</th>
                    <th className="text-right font-medium px-4 py-2">Attempts</th>
                    <th className="text-right font-medium px-4 py-2">HTTP</th>
                    <th className="text-left font-medium px-4 py-2">Next attempt</th>
                    <th className="text-left font-medium px-4 py-2">Last error</th>
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => {
                    // Only terminal-failed rows can be re-queued. The
                    // backend enforces this too — re-queueing a 'retry'
                    // would race the periodic flusher, and re-queueing a
                    // 'delivered' would double-fire the partner.
                    const canRedeliver = sub.active && d.status === "failed";
                    return (
                      <tr key={d.id} className="border-t align-top" data-testid={`row-delivery-${d.id}`}>
                        <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                          {fmtTs(d.created_at)}
                        </td>
                        <td className="px-4 py-2 font-mono text-xs">{d.event_type}</td>
                        <td className="px-4 py-2 font-mono text-xs break-all">{d.event_id}</td>
                        <td className="px-4 py-2">
                          <Badge variant={statusVariant(d.status)} className="text-xs" data-testid={`badge-status-${d.id}`}>
                            {d.status}
                          </Badge>
                        </td>
                        <td className="px-4 py-2 text-right" data-testid={`cell-attempts-${d.id}`}>{d.attempts}</td>
                        <td className="px-4 py-2 text-right text-xs" data-testid={`cell-response-${d.id}`}>
                          {d.response_code ?? "—"}
                        </td>
                        <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                          {fmtTs(d.next_attempt_at)}
                        </td>
                        <td className="px-4 py-2 text-xs text-destructive max-w-[24rem] break-words" data-testid={`cell-error-${d.id}`}>
                          {d.last_error ?? "—"}
                        </td>
                        <td className="px-4 py-2 text-right">
                          {canRedeliver ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => redeliver.mutate(d.id)}
                              disabled={redeliver.isPending}
                              data-testid={`button-redeliver-${d.id}`}
                            >
                              <RotateCw className="h-3.5 w-3.5 mr-1" />
                              Redeliver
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
        </CardContent>
      </Card>
    </div>
  );
}
