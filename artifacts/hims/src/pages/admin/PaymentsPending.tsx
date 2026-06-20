import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useToast } from "@/hooks/use-toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquare,
  RefreshCw,
  Wallet,
  XCircle,
} from "lucide-react";
import { AdminSubNav } from "./components/AdminSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

type PendingStatus = "created" | "requires_action" | "processing";
type Outcome =
  | "succeeded"
  | "failed"
  | "pending"
  | "unsupported"
  | "already_terminal"
  | "unknown"
  | "error";

interface LastAttempt {
  at: number;
  outcome: Outcome;
  message: string | null;
  nextAttemptAt: number | null;
}

interface PendingIntent {
  id: number;
  orgId: number;
  branchId: number | null;
  gateway: string;
  gatewayOrderId: string | null;
  currency: string;
  amount: number;
  status: PendingStatus;
  linkedEntityType: string | null;
  linkedEntityId: number | null;
  patientId: number | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  ageMs: number;
  lastAttempt: LastAttempt | null;
}

interface NotificationLog {
  id: number;
  intentId: number;
  patientId: number | null;
  channel: "sms" | "whatsapp" | "email" | string;
  outcome: "succeeded" | "failed" | string;
  status: "sent" | "failed" | string;
  recipient: string | null;
  errorMessage: string | null;
  sentAt: string;
}

interface IntentDetailResponse {
  intent: PendingIntent;
  notifications: NotificationLog[];
}

interface BranchRow {
  id: number;
  name: string;
  code: string;
}

interface PendingResponse {
  intents: PendingIntent[];
  filters: {
    gateway: string | null;
    branchId: number | null;
    branchScope: "all" | "org" | "branch";
    olderThanMinutes: number;
    limit: number;
  };
  branches: BranchRow[];
  gateways: string[];
}

function formatRelative(ms: number): string {
  const abs = Math.abs(ms);
  const sec = Math.round(abs / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  const rem = min % 60;
  return rem === 0 ? `${hr}h` : `${hr}h ${rem}m`;
}

function formatAmount(minor: number, currency: string): string {
  const major = minor / 100;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    return `${major.toFixed(2)} ${currency}`;
  }
}

function statusVariant(s: PendingStatus): "default" | "secondary" | "outline" {
  if (s === "processing") return "default";
  if (s === "requires_action") return "secondary";
  return "outline";
}

function outcomeBadge(outcome: Outcome): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } {
  switch (outcome) {
    case "succeeded":   return { label: "Succeeded",        variant: "default" };
    case "failed":      return { label: "Failed",           variant: "destructive" };
    case "pending":     return { label: "Still pending",    variant: "secondary" };
    case "unsupported": return { label: "Unsupported",      variant: "outline" };
    case "already_terminal": return { label: "Already done", variant: "outline" };
    case "error":       return { label: "Error",            variant: "destructive" };
    default:            return { label: "Unknown",          variant: "outline" };
  }
}

export default function PaymentsPending() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [gatewayFilter, setGatewayFilter] = useState<string>("all");
  // "all" = every branch in this org; "org" = org-wide rows (branch_id IS NULL);
  // numeric string = a specific branch id.
  const [branchFilter, setBranchFilter] = useState<string>("all");
  const [olderThanMinutes, setOlderThanMinutes] = useState<string>("10");

  const queryKey = ["payments-pending", gatewayFilter, branchFilter, olderThanMinutes];

  const params = new URLSearchParams();
  if (gatewayFilter !== "all") params.set("gateway", gatewayFilter);
  if (branchFilter !== "all") params.set("branchId", branchFilter);
  params.set("olderThanMinutes", olderThanMinutes);

  const pendingQ = useQuery<PendingResponse>({
    queryKey,
    queryFn: () =>
      authFetch(`${API}/payments/intents/pending?${params.toString()}`).then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error || `Failed (${r.status})`);
        }
        return r.json();
      }),
    // Auto-refresh once per minute so the page stays close to live without
    // hammering the API. Operators can still hit the manual Refresh button.
    refetchInterval: 60_000,
  });

  const reconcileMutation = useMutation({
    mutationFn: async (intentId: number) => {
      const r = await authFetch(`${API}/payments/intents/${intentId}/reconcile`, {
        method: "POST",
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `Failed (${r.status})`);
      return body as { reconcile?: { outcome: Outcome; message: string } };
    },
    onSuccess: (body, intentId) => {
      const outcome = body?.reconcile?.outcome ?? "unknown";
      const msg = body?.reconcile?.message ?? "Reconciled";
      toast({
        title: `Intent #${intentId}: ${outcome}`,
        description: msg,
      });
      void queryClient.invalidateQueries({ queryKey: ["payments-pending"] });
    },
    onError: (err: unknown, intentId) => {
      toast({
        title: `Reconcile failed for #${intentId}`,
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    },
  });

  // Notification-history detail dialog. Holds the intent id whose patient
  // notification log we want to inspect (null = closed).
  const [notifIntentId, setNotifIntentId] = useState<number | null>(null);

  const notifQ = useQuery<IntentDetailResponse>({
    queryKey: ["payment-intent-notifications", notifIntentId],
    enabled: notifIntentId != null,
    queryFn: () =>
      authFetch(`${API}/payments/intents/${notifIntentId}`).then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error || `Failed (${r.status})`);
        }
        return r.json();
      }),
  });

  const data = pendingQ.data;
  const intents = data?.intents ?? [];
  const branches = data?.branches ?? [];
  const gateways = data?.gateways ?? [];
  const notifications = notifQ.data?.notifications ?? [];

  const branchNameById = useMemo(() => {
    const m = new Map<number, string>();
    for (const b of branches) m.set(b.id, b.code || b.name);
    return m;
  }, [branches]);

  function branchLabel(id: number | null): string {
    if (id == null) return "Org-wide";
    return branchNameById.get(id) ?? `Branch #${id}`;
  }

  return (
    <div className="container mx-auto p-6 max-w-7xl space-y-6" data-testid="page-payments-pending">
      <AdminSubNav />
      <div>
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <Wallet className="h-6 w-6" /> Payments → Pending
        </h1>
        <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
          Payment intents that are still in <code>created</code>, <code>requires_action</code>, or{" "}
          <code>processing</code> after the configured age threshold. The background reconciler retries
          these every minute (with a 2-minute per-intent backoff after a non-terminal answer); use{" "}
          <strong>Reconcile now</strong> to push a single intent through immediately.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Filters</CardTitle>
          <CardDescription className="text-xs">
            "Older than" defaults to 10 minutes — matching the reconciler's own stuck threshold. Set to 0
            to see every currently non-terminal intent in this org.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[180px]">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Gateway</label>
              <Select value={gatewayFilter} onValueChange={setGatewayFilter}>
                <SelectTrigger data-testid="filter-gateway">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All gateways</SelectItem>
                  {gateways.map((g) => (
                    <SelectItem key={g} value={g}>{g}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="min-w-[220px]">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Branch</label>
              <Select value={branchFilter} onValueChange={setBranchFilter}>
                <SelectTrigger data-testid="filter-branch">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All branches</SelectItem>
                  <SelectItem value="org">Org-wide (no branch)</SelectItem>
                  {branches.map((b) => (
                    <SelectItem key={b.id} value={String(b.id)}>
                      {b.name} {b.code ? `(${b.code})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="min-w-[160px]">
              <label className="text-xs font-medium text-muted-foreground block mb-1">Older than</label>
              <Select value={olderThanMinutes} onValueChange={setOlderThanMinutes}>
                <SelectTrigger data-testid="filter-age">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">No minimum</SelectItem>
                  <SelectItem value="5">5 minutes</SelectItem>
                  <SelectItem value="10">10 minutes</SelectItem>
                  <SelectItem value="30">30 minutes</SelectItem>
                  <SelectItem value="60">1 hour</SelectItem>
                  <SelectItem value="240">4 hours</SelectItem>
                  <SelectItem value="1440">24 hours</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => pendingQ.refetch()}
              disabled={pendingQ.isFetching}
              data-testid="btn-refresh"
            >
              {pendingQ.isFetching
                ? <Loader2 className="h-4 w-4 animate-spin mr-1" />
                : <RefreshCw className="h-4 w-4 mr-1" />}
              Refresh
            </Button>

            <div className="ml-auto text-xs text-muted-foreground">
              {data ? <>Showing <strong>{intents.length}</strong> pending intent{intents.length === 1 ? "" : "s"}</> : null}
            </div>
          </div>
        </CardContent>
      </Card>

      {pendingQ.error ? (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Failed to load pending intents</AlertTitle>
          <AlertDescription>
            {pendingQ.error instanceof Error ? pendingQ.error.message : "Unknown error"}
            <span className="block mt-1 text-xs">
              You may not have permission — this view requires the <code>admin:view</code> capability.
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="p-0">
          {pendingQ.isLoading ? (
            <div className="p-6">
              <div className="h-8 w-48 bg-muted animate-pulse rounded mb-3" />
              <div className="h-12 bg-muted animate-pulse rounded mb-2" />
              <div className="h-12 bg-muted animate-pulse rounded mb-2" />
              <div className="h-12 bg-muted animate-pulse rounded" />
            </div>
          ) : intents.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground" data-testid="empty-state">
              <Clock className="h-8 w-8 mx-auto mb-2 opacity-60" />
              No pending intents matching these filters. The reconciler is up to date.
            </div>
          ) : (
            <Table data-testid="pending-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Intent</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Gateway</TableHead>
                  <TableHead>Branch</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead>Age</TableHead>
                  <TableHead>Last reconcile</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {intents.map((it) => {
                  const last = it.lastAttempt;
                  const ob = last ? outcomeBadge(last.outcome) : null;
                  return (
                    <TableRow key={it.id} data-testid={`row-intent-${it.id}`}>
                      <TableCell className="font-mono text-xs">
                        <div>#{it.id}</div>
                        {it.description ? (
                          <div className="text-muted-foreground truncate max-w-[180px]" title={it.description}>
                            {it.description}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant={statusVariant(it.status)} data-testid={`status-${it.id}`}>
                          {it.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">{it.gateway}</TableCell>
                      <TableCell className="text-sm">{branchLabel(it.branchId)}</TableCell>
                      <TableCell className="text-right text-sm">
                        {formatAmount(it.amount, it.currency)}
                      </TableCell>
                      <TableCell className="text-sm" title={new Date(it.updatedAt).toISOString()}>
                        {formatRelative(it.ageMs)}
                      </TableCell>
                      <TableCell className="text-xs">
                        {last && last.at > 0 ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <Badge variant={ob!.variant} data-testid={`outcome-${it.id}`}>
                                {ob!.label}
                              </Badge>
                              <span className="text-muted-foreground">
                                {formatRelative(Date.now() - last.at)} ago
                              </span>
                            </div>
                            {last.message ? (
                              <div className="text-muted-foreground truncate max-w-[260px]" title={last.message}>
                                {last.message}
                              </div>
                            ) : null}
                            {last.nextAttemptAt && last.nextAttemptAt > Date.now() ? (
                              <div className="text-muted-foreground">
                                Next retry in {formatRelative(last.nextAttemptAt - Date.now())}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-muted-foreground italic" data-testid={`no-attempt-${it.id}`}>
                            No attempts yet (will retry)
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setNotifIntentId(it.id)}
                            data-testid={`btn-notifications-${it.id}`}
                          >
                            <Bell className="h-3.5 w-3.5 mr-1" />
                            Notifications
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => reconcileMutation.mutate(it.id)}
                            disabled={reconcileMutation.isPending && reconcileMutation.variables === it.id}
                            data-testid={`btn-reconcile-${it.id}`}
                          >
                            {reconcileMutation.isPending && reconcileMutation.variables === it.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                            ) : (
                              <RefreshCw className="h-3.5 w-3.5 mr-1" />
                            )}
                            Reconcile now
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={notifIntentId != null}
        onOpenChange={(open) => { if (!open) setNotifIntentId(null); }}
      >
        <DialogContent className="max-w-2xl" data-testid="dialog-notifications">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5" />
              Patient notifications {notifIntentId != null ? `— Intent #${notifIntentId}` : ""}
            </DialogTitle>
            <DialogDescription>
              SMS, WhatsApp, and email the reconciler dispatched to the patient when this
              payment resolved. One row per channel attempt.
            </DialogDescription>
          </DialogHeader>

          {notifQ.isLoading ? (
            <div className="py-8 flex justify-center" data-testid="notifications-loading">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : notifQ.error ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Failed to load notifications</AlertTitle>
              <AlertDescription>
                {notifQ.error instanceof Error ? notifQ.error.message : "Unknown error"}
              </AlertDescription>
            </Alert>
          ) : notifications.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground" data-testid="notifications-empty">
              <Bell className="h-8 w-8 mx-auto mb-2 opacity-60" />
              No notifications recorded for this intent yet. Notifications are only sent
              once the reconciler pushes a stuck payment to a terminal state.
            </div>
          ) : (
            <Table data-testid="notifications-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Channel</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead>Recipient</TableHead>
                  <TableHead>Sent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {notifications.map((n) => (
                  <TableRow key={n.id} data-testid={`notification-row-${n.id}`}>
                    <TableCell>
                      <span className="flex items-center gap-1.5 text-sm capitalize">
                        <ChannelIcon channel={n.channel} />
                        {n.channel}
                      </span>
                    </TableCell>
                    <TableCell>
                      {n.status === "sent" ? (
                        <Badge variant="default" className="gap-1">
                          <CheckCircle2 className="h-3 w-3" /> Sent
                        </Badge>
                      ) : (
                        <Badge variant="destructive" className="gap-1">
                          <XCircle className="h-3 w-3" /> Failed
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={n.outcome === "succeeded" ? "secondary" : "outline"}>
                        {n.outcome}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs font-mono">
                      {n.recipient ?? "—"}
                      {n.errorMessage ? (
                        <div className="text-destructive font-sans mt-1 max-w-[220px] truncate" title={n.errorMessage}>
                          {n.errorMessage}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-xs" title={new Date(n.sentAt).toISOString()}>
                      {new Date(n.sentAt).toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ChannelIcon({ channel }: { channel: string }) {
  if (channel === "email") return <Mail className="h-3.5 w-3.5 text-muted-foreground" />;
  if (channel === "whatsapp") return <MessageCircle className="h-3.5 w-3.5 text-muted-foreground" />;
  if (channel === "sms") return <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />;
  return <Bell className="h-3.5 w-3.5 text-muted-foreground" />;
}
