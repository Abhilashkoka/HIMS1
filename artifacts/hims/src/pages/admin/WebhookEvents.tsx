import { useState } from "react";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AlertTriangle, Inbox, Loader2, RefreshCw, Webhook } from "lucide-react";
import { AdminSubNav } from "./components/AdminSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

// Mirror of PAYMENT_GATEWAYS in lib/db/src/schema/payments.ts. Used only for
// the filter dropdown; the server is the source of truth for validation.
const GATEWAYS = ["razorpay", "stripe", "payu", "phonepe"] as const;

type ProcessingStatus = "received" | "processed" | "ignored" | "failed" | string;

interface WebhookEvent {
  id: number;
  gateway: string;
  eventId: string;
  eventType: string;
  signatureVerified: boolean;
  orgId: number | null;
  branchId: number | null;
  intentId: number | null;
  processingStatus: ProcessingStatus;
  processingError: string | null;
  receivedAt: string;
  processedAt: string | null;
}

interface EventsResponse {
  events: WebhookEvent[];
}

interface ReplayResult {
  status: "processed" | "ignored" | "failed";
  intentId?: number;
  previousStatus: string;
  processingStatus: string;
  processingError: string | null;
  processedAt: string | null;
  gateway: string;
  eventId: string;
  eventType: string;
}

function statusBadge(s: ProcessingStatus): {
  label: string;
  variant: "default" | "secondary" | "destructive" | "outline";
} {
  switch (s) {
    case "processed":
      return { label: "Processed", variant: "default" };
    case "failed":
      return { label: "Failed", variant: "destructive" };
    case "ignored":
      return { label: "Ignored", variant: "secondary" };
    case "received":
      return { label: "Received", variant: "outline" };
    default:
      return { label: String(s), variant: "outline" };
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

export default function WebhookEvents() {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [gatewayFilter, setGatewayFilter] = useState<string>("all");
  // The event the admin is about to replay (drives the confirm dialog).
  const [pendingReplay, setPendingReplay] = useState<WebhookEvent | null>(null);

  const queryKey = ["webhook-events", gatewayFilter];

  const params = new URLSearchParams();
  if (gatewayFilter !== "all") params.set("gateway", gatewayFilter);
  params.set("limit", "100");

  const eventsQ = useQuery<EventsResponse>({
    queryKey,
    queryFn: () =>
      authFetch(`${API}/payments/webhook-events?${params.toString()}`).then(async (r) => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error || `Failed (${r.status})`);
        }
        return r.json();
      }),
  });

  const replayMutation = useMutation({
    mutationFn: async (eventRowId: number) => {
      const r = await authFetch(`${API}/payments/webhook-events/${eventRowId}/replay`, {
        method: "POST",
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `Failed (${r.status})`);
      return body as { replay: ReplayResult };
    },
    onSuccess: (body, eventRowId) => {
      const replay = body?.replay;
      const newStatus = replay?.processingStatus ?? "unknown";
      const detail = replay?.intentId
        ? `Linked to intent #${replay.intentId}.`
        : replay?.processingError ?? "No matching intent.";
      toast({
        title: `Event #${eventRowId} replayed: ${newStatus}`,
        description: detail,
        variant: newStatus === "processed" ? "default" : "destructive",
      });
      void queryClient.invalidateQueries({ queryKey: ["webhook-events"] });
    },
    onError: (err: unknown, eventRowId) => {
      toast({
        title: `Replay failed for event #${eventRowId}`,
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    },
  });

  const events = eventsQ.data?.events ?? [];

  function confirmReplay() {
    if (!pendingReplay) return;
    const id = pendingReplay.id;
    setPendingReplay(null);
    replayMutation.mutate(id);
  }

  return (
    <div className="container mx-auto p-6 max-w-7xl space-y-6" data-testid="page-webhook-events">
      <AdminSubNav />
      <div>
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <Webhook className="h-6 w-6" /> Payments → Webhook Events
        </h1>
        <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
          Every payment webhook this org received, with its current{" "}
          <code>processing_status</code>. When an event landed but got stuck (often{" "}
          <em>"No matching intent"</em> from a routing miss, or the intent was created after the
          webhook arrived), fix the underlying config and then{" "}
          <strong>Replay</strong> the stored payload against our own receiver. Replays re-process the
          same event row — they never create a duplicate.
        </p>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Filters</CardTitle>
          <CardDescription className="text-xs">
            Showing the 100 most recent events for this org.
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
                  {GATEWAYS.map((g) => (
                    <SelectItem key={g} value={g}>
                      {g}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={() => eventsQ.refetch()}
              disabled={eventsQ.isFetching}
              data-testid="btn-refresh"
            >
              {eventsQ.isFetching ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <RefreshCw className="h-4 w-4 mr-1" />
              )}
              Refresh
            </Button>

            <div className="ml-auto text-xs text-muted-foreground">
              {eventsQ.data ? (
                <>
                  Showing <strong>{events.length}</strong> event{events.length === 1 ? "" : "s"}
                </>
              ) : null}
            </div>
          </div>
        </CardContent>
      </Card>

      {eventsQ.error ? (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Failed to load webhook events</AlertTitle>
          <AlertDescription>
            {eventsQ.error instanceof Error ? eventsQ.error.message : "Unknown error"}
            <span className="block mt-1 text-xs">
              You may not have permission — this view requires the <code>admin:view</code> capability.
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="p-0">
          {eventsQ.isLoading ? (
            <div className="p-6">
              <div className="h-8 w-48 bg-muted animate-pulse rounded mb-3" />
              <div className="h-12 bg-muted animate-pulse rounded mb-2" />
              <div className="h-12 bg-muted animate-pulse rounded mb-2" />
              <div className="h-12 bg-muted animate-pulse rounded" />
            </div>
          ) : events.length === 0 ? (
            <div
              className="p-10 text-center text-sm text-muted-foreground"
              data-testid="empty-state"
            >
              <Inbox className="h-8 w-8 mx-auto mb-2 opacity-60" />
              No webhook events for this org yet.
            </div>
          ) : (
            <Table data-testid="events-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Event</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Gateway</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Intent</TableHead>
                  <TableHead>Received</TableHead>
                  <TableHead>Detail</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((ev) => {
                  const sb = statusBadge(ev.processingStatus);
                  const replaying =
                    replayMutation.isPending && replayMutation.variables === ev.id;
                  return (
                    <TableRow key={ev.id} data-testid={`row-event-${ev.id}`}>
                      <TableCell className="font-mono text-xs">
                        <div>#{ev.id}</div>
                        <div
                          className="text-muted-foreground truncate max-w-[180px]"
                          title={ev.eventId}
                        >
                          {ev.eventId}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">{ev.eventType}</TableCell>
                      <TableCell className="text-sm">{ev.gateway}</TableCell>
                      <TableCell>
                        <Badge variant={sb.variant} data-testid={`status-${ev.id}`}>
                          {sb.label}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        {ev.intentId != null ? (
                          <span className="font-mono text-xs">#{ev.intentId}</span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs" title={new Date(ev.receivedAt).toISOString()}>
                        {formatDateTime(ev.receivedAt)}
                      </TableCell>
                      <TableCell className="text-xs">
                        {ev.processingError ? (
                          <span
                            className="text-muted-foreground truncate block max-w-[240px]"
                            title={ev.processingError}
                          >
                            {ev.processingError}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setPendingReplay(ev)}
                          disabled={replaying}
                          data-testid={`btn-replay-${ev.id}`}
                        >
                          {replaying ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5 mr-1" />
                          )}
                          Replay
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <AlertDialog
        open={pendingReplay != null}
        onOpenChange={(open) => {
          if (!open) setPendingReplay(null);
        }}
      >
        <AlertDialogContent data-testid="replay-confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Replay webhook event?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingReplay ? (
                <>
                  This re-processes the stored payload for{" "}
                  <strong>{pendingReplay.gateway}</strong> event{" "}
                  <span className="font-mono">{pendingReplay.eventId}</span> (#{pendingReplay.id})
                  against our own receiver. It updates the same event row in place — no duplicate is
                  created. Run this only after fixing the gateway secret or routing config.
                </>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="btn-replay-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmReplay} data-testid="btn-replay-confirm">
              Replay
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
