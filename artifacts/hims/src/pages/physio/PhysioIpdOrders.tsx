import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { format } from "date-fns";
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronRight,
  Loader2,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import {
  physioApi,
  type PhysioAlertUrgency,
  type PhysioIpdOrderDetail,
  type PhysioIpdRehabOrder,
  type PhysioIpdSurgeonAlert,
  type PhysioProtocolPhase,
} from "@/lib/physio-api";
import { ProtocolPhaseTracker } from "@/components/physio/ProtocolPhaseTracker";
import { AiInsightCard } from "./components/AiInsightCard";
import { PhysioSubNav } from "./components/PhysioSubNav";

interface AdvanceCheckResult {
  advancement_recommended: boolean;
  criteria_met: string[];
  criteria_not_met: string[];
  clinical_concerns: string[];
  recommendation: "advance" | "continue_current" | "flag_surgeon";
  modelUsed?: string;
  source?: string;
  latencyMs?: number;
}

const URGENCY_OPTIONS: { value: PhysioAlertUrgency; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "critical", label: "Critical" },
];

function urgencyClasses(urgency: PhysioAlertUrgency) {
  switch (urgency) {
    case "critical": return "border-red-300 bg-red-50 text-red-700";
    case "high":     return "border-amber-300 bg-amber-50 text-amber-700";
    case "medium":   return "border-yellow-300 bg-yellow-50 text-yellow-700";
    default:         return "border-slate-300 bg-slate-50 text-slate-700";
  }
}

export default function PhysioIpdOrders() {
  const { toast } = useToast();
  const [location] = useLocation();
  const [orders, setOrders] = useState<PhysioIpdRehabOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<PhysioIpdOrderDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Pre-select via ?orderId=N in URL.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const v = Number(sp.get("orderId"));
    if (Number.isFinite(v) && v > 0) setSelectedId(v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);

  const reloadList = async () => {
    setLoading(true);
    try {
      const { orders } = await physioApi.listIpdOrders("active");
      setOrders(orders);
      if (selectedId == null && orders.length > 0) setSelectedId(orders[0].id);
    } catch (e) {
      toast({ title: "Could not load orders", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const reloadDetail = async (id: number) => {
    setDetailLoading(true);
    try {
      setDetail(await physioApi.getIpdOrder(id));
    } catch (e) {
      toast({ title: "Could not load order", description: (e as Error).message, variant: "destructive" });
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => { void reloadList(); /* eslint-disable-next-line */ }, []);
  useEffect(() => { if (selectedId != null) void reloadDetail(selectedId); }, [selectedId]);

  return (
    <div className="p-6 max-w-7xl mx-auto" data-testid="page-physio-ipd-orders">
      <PhysioSubNav />
      <div className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Activity className="h-5 w-5 text-emerald-600" />
          <h1 className="text-xl font-semibold">IPD Rehab Orders</h1>
        </div>
        <Button variant="outline" size="sm" onClick={reloadList} disabled={loading}>
          <RefreshCw className={`h-4 w-4 mr-1 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_1fr]">
        <OrdersList
          orders={orders}
          selectedId={selectedId}
          onSelect={setSelectedId}
          loading={loading}
        />
        <OrderDetailPane
          detail={detail}
          loading={detailLoading}
          onChanged={async () => {
            if (selectedId != null) await reloadDetail(selectedId);
            await reloadList();
          }}
        />
      </div>
    </div>
  );
}

// ── Orders list ──────────────────────────────────────────────────
function OrdersList({
  orders,
  selectedId,
  onSelect,
  loading,
}: {
  orders: PhysioIpdRehabOrder[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  loading: boolean;
}) {
  return (
    <Card data-testid="ipd-orders-list">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold">
          Active orders <span className="text-muted-foreground font-normal">({orders.length})</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="px-2">
        {loading ? (
          <div className="flex items-center justify-center py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading…
          </div>
        ) : orders.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">No active IPD rehab orders.</p>
        ) : (
          <ul className="space-y-1">
            {orders.map((o) => {
              const active = o.id === selectedId;
              return (
                <li key={o.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(o.id)}
                    className={`w-full rounded-md px-2 py-2 text-left text-xs transition-colors ${
                      active ? "bg-primary/10 border border-primary/40" : "hover:bg-muted/40 border border-transparent"
                    }`}
                    data-testid={`ipd-order-row-${o.id}`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium">Adm #{o.ipdAdmissionId}</span>
                      <Badge variant="outline" className="text-[10px]">Phase {o.currentPhaseNumber}</Badge>
                    </div>
                    <div className="mt-0.5 text-muted-foreground truncate">
                      {o.surgeryType ?? "Rehab order"}{o.postOpDay != null ? ` · POD ${o.postOpDay}` : ""}
                    </div>
                    {o.pendingPhaseNumber != null && (
                      <div className="mt-1 inline-flex items-center gap-1 text-[10px] text-amber-700">
                        <AlertTriangle className="h-3 w-3" /> Pending phase {o.pendingPhaseNumber} sign-off
                      </div>
                    )}
                    <ChevronRight className="h-3 w-3 text-muted-foreground absolute" style={{ display: "none" }} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// ── Order detail ─────────────────────────────────────────────────
function OrderDetailPane({
  detail,
  loading,
  onChanged,
}: {
  detail: PhysioIpdOrderDetail | null;
  loading: boolean;
  onChanged: () => Promise<void>;
}) {
  if (loading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading order…
        </CardContent>
      </Card>
    );
  }
  if (!detail || !detail.order) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Activity className="h-6 w-6 text-muted-foreground/40" />
          Select an IPD rehab order from the list to view details.
        </CardContent>
      </Card>
    );
  }
  const { order, phases, alerts } = detail;
  return (
    <div className="space-y-4">
      <OrderSummaryCard order={order} />
      <PhaseAdvancementCard order={order} phases={phases} onChanged={onChanged} />
      <SurgeonAlertHistoryCard order={order} alerts={alerts} onChanged={onChanged} />
    </div>
  );
}

function OrderSummaryCard({ order }: { order: PhysioIpdRehabOrder }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-sm font-semibold">
            Order #{order.id} — Admission #{order.ipdAdmissionId}
          </CardTitle>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="capitalize text-[10px]">{order.orderStatus}</Badge>
            <Badge variant="outline" className="capitalize text-[10px]">
              Auth: {(order.phaseAdvancementAuth ?? "physio").replace("_", " ")}
            </Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
          <Field label="Surgery" value={order.surgeryType ?? "—"} />
          <Field label="Surgery date" value={order.surgeryDate ? format(new Date(order.surgeryDate), "MMM d, yyyy") : "—"} />
          <Field label="POD" value={order.postOpDay != null ? `Day ${order.postOpDay}` : "—"} />
          <Field label="Weight bearing" value={order.weightBearingStatus ?? "—"} />
          <Field label="Current phase" value={`Phase ${order.currentPhaseNumber}`} />
          <Field
            label="Last advanced"
            value={order.lastPhaseAdvancedAt ? format(new Date(order.lastPhaseAdvancedAt), "MMM d, h:mm a") : "—"}
          />
          <Field label="Patient ID" value={`#${order.patientId}`} />
          <Field label="Referral ID" value={order.physioReferralId != null ? `#${order.physioReferralId}` : "—"} />
        </div>
      </CardContent>
    </Card>
  );
}

// ── Phase advancement (AI check + sign-off) ─────────────────────
function PhaseAdvancementCard({
  order,
  phases,
  onChanged,
}: {
  order: PhysioIpdRehabOrder;
  phases: PhysioProtocolPhase[];
  onChanged: () => Promise<void>;
}) {
  const { toast } = useToast();
  const sortedPhases = useMemo(
    () => [...phases].sort((a, b) => a.phaseNumber - b.phaseNumber),
    [phases],
  );
  const currentIdx = sortedPhases.findIndex((p) => p.phaseNumber === order.currentPhaseNumber);
  const nextPhase = currentIdx >= 0 ? sortedPhases[currentIdx + 1] : sortedPhases[0];
  const [targetPhase, setTargetPhase] = useState<number | null>(nextPhase?.phaseNumber ?? null);
  const [criteriaMet, setCriteriaMet] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [aiResult, setAiResult] = useState<AdvanceCheckResult | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [advanceBusy, setAdvanceBusy] = useState(false);
  const [signoffBusy, setSignoffBusy] = useState(false);

  useEffect(() => {
    setTargetPhase(nextPhase?.phaseNumber ?? null);
    setCriteriaMet({});
    setAiResult(null);
    setReason("");
  }, [order.id, order.currentPhaseNumber, nextPhase?.phaseNumber]);

  const targetPhaseObj = sortedPhases.find((p) => p.phaseNumber === targetPhase) ?? null;
  const criteriaList: string[] = useMemo(() => {
    const raw = (targetPhaseObj?.progressionCriteria ?? null) as unknown;
    if (Array.isArray(raw)) return raw.map((x) => String(x));
    if (raw && typeof raw === "object") return Object.keys(raw as Record<string, unknown>);
    return [];
  }, [targetPhaseObj]);

  const requiresSignoff =
    order.phaseAdvancementAuth === "surgeon_approval" || order.phaseAdvancementAuth === "joint";

  const runAiCheck = async () => {
    if (!targetPhaseObj) {
      toast({ title: "Pick a target phase", variant: "destructive" });
      return;
    }
    setAiBusy(true);
    try {
      const result = await physioApi.ai<{
        advancement_recommended: boolean;
        criteria_met: string[];
        criteria_not_met: string[];
        clinical_concerns: string[];
        recommendation: "advance" | "continue_current" | "flag_surgeon";
      }>("checkPhaseAdvancement", {
        criteria_required: criteriaList,
        criteria_met: Object.keys(criteriaMet).filter((k) => criteriaMet[k]),
        current_phase: order.currentPhaseNumber,
        target_phase: targetPhaseObj.phaseNumber,
        post_op_day: order.postOpDay ?? undefined,
      });
      setAiResult({ ...result.data, modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
    } catch (e) {
      toast({ title: "AI check failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setAiBusy(false);
    }
  };

  const requestAdvance = async (forceImmediate = false) => {
    if (!targetPhase) return;
    setAdvanceBusy(true);
    try {
      const { pendingSignoff } = await physioApi.advanceIpdOrderPhase(order.id, {
        targetPhase,
        reason: reason.trim() || undefined,
        aiCheckPassed: aiResult?.advancement_recommended ?? undefined,
        aiRecommendation: aiResult?.recommendation,
        forceImmediate,
      });
      toast({
        title: pendingSignoff ? "Advancement awaiting sign-off" : "Phase advanced",
      });
      await onChanged();
    } catch (e) {
      toast({ title: "Advance failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setAdvanceBusy(false);
    }
  };

  const decidePending = async (approve: boolean) => {
    setSignoffBusy(true);
    try {
      await physioApi.signOffIpdOrderPhase(order.id, { approve });
      toast({ title: approve ? "Phase approved" : "Pending advancement rejected" });
      await onChanged();
    } catch (e) {
      toast({ title: "Sign-off failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSignoffBusy(false);
    }
  };

  return (
    <Card data-testid="phase-advancement-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <Activity className="h-4 w-4" /> Phase advancement
          {requiresSignoff && (
            <Badge variant="outline" className="text-[10px]">Surgeon sign-off required</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <ProtocolPhaseTracker
          phases={sortedPhases}
          currentPhase={order.currentPhaseNumber}
          pendingPhase={order.pendingPhaseNumber}
          postOpDay={order.postOpDay}
          selectedPhase={targetPhase}
          onSelect={(n) => setTargetPhase(n)}
        />

        {order.pendingPhaseNumber != null && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-700 dark:bg-amber-950/40">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium text-amber-900 dark:text-amber-200">
                  Pending sign-off — phase {order.pendingPhaseNumber}
                </div>
                <div className="text-amber-800 dark:text-amber-300">
                  Requested {order.pendingPhaseRequestedAt ? format(new Date(order.pendingPhaseRequestedAt), "MMM d, h:mm a") : "—"}
                  {order.pendingPhaseRequestedBy ? ` by user #${order.pendingPhaseRequestedBy}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => decidePending(false)} disabled={signoffBusy}>
                  Reject
                </Button>
                <Button size="sm" onClick={() => decidePending(true)} disabled={signoffBusy} data-testid="button-signoff-approve">
                  {signoffBusy ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}
                  Approve sign-off
                </Button>
              </div>
            </div>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="target-phase">Target phase</Label>
            <Select
              value={targetPhase != null ? String(targetPhase) : ""}
              onValueChange={(v) => setTargetPhase(Number(v))}
            >
              <SelectTrigger id="target-phase" data-testid="select-target-phase">
                <SelectValue placeholder="Select phase" />
              </SelectTrigger>
              <SelectContent>
                {sortedPhases
                  .filter((p) => p.phaseNumber > order.currentPhaseNumber)
                  .map((p) => (
                    <SelectItem key={p.id} value={String(p.phaseNumber)}>
                      Phase {p.phaseNumber} — {p.phaseName ?? "—"}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="advance-reason">Reason / clinical justification</Label>
            <Input
              id="advance-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. ROM 0–110, painfree gait"
              data-testid="input-advance-reason"
            />
          </div>
        </div>

        {criteriaList.length > 0 && (
          <div className="rounded-md border bg-card p-3">
            <div className="mb-2 text-xs font-medium">Progression criteria</div>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {criteriaList.map((c) => (
                <label key={c} className="flex items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={!!criteriaMet[c]}
                    onChange={(e) => setCriteriaMet((prev) => ({ ...prev, [c]: e.target.checked }))}
                    data-testid={`criterion-${c.replace(/\s+/g, "-").toLowerCase()}`}
                  />
                  <span>{c}</span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={runAiCheck} disabled={aiBusy} data-testid="button-ai-phase-check">
            {aiBusy ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Sparkles className="h-3 w-3 mr-1" />}
            Run AI phase check
          </Button>
          <Button
            size="sm"
            onClick={() => requestAdvance(false)}
            disabled={advanceBusy || targetPhase == null}
            data-testid="button-advance-phase"
          >
            {advanceBusy ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}
            {requiresSignoff ? "Request advancement" : "Advance phase"}
          </Button>
          {requiresSignoff && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => requestAdvance(true)}
              disabled={advanceBusy || targetPhase == null}
              data-testid="button-advance-immediate"
            >
              Skip sign-off (override)
            </Button>
          )}
        </div>

        {aiResult && (
          <AiInsightCard
            title={`AI recommendation — ${aiResult.recommendation.replace("_", " ")}`}
            modelUsed={aiResult.modelUsed}
            source={aiResult.source}
            latencyMs={aiResult.latencyMs}
            content={
              <div className="space-y-1.5">
                <p>
                  Advancement recommended:{" "}
                  <strong>{aiResult.advancement_recommended ? "Yes" : "No"}</strong>
                </p>
                {aiResult.criteria_met.length > 0 && (
                  <p><strong>Met:</strong> {aiResult.criteria_met.join(", ")}</p>
                )}
                {aiResult.criteria_not_met.length > 0 && (
                  <p><strong>Not met:</strong> {aiResult.criteria_not_met.join(", ")}</p>
                )}
                {aiResult.clinical_concerns.length > 0 && (
                  <p><strong>Concerns:</strong> {aiResult.clinical_concerns.join("; ")}</p>
                )}
              </div>
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

// ── Surgeon alert history (with raise + AI compose) ─────────────
function SurgeonAlertHistoryCard({
  order,
  alerts,
  onChanged,
}: {
  order: PhysioIpdRehabOrder;
  alerts: PhysioIpdSurgeonAlert[];
  onChanged: () => Promise<void>;
}) {
  const { toast } = useToast();
  const { hasRole } = useAuth();
  const canAcknowledge = hasRole("doctor", "medical_director");
  const [open, setOpen] = useState(false);
  const [urgency, setUrgency] = useState<PhysioAlertUrgency>("high");
  const [concern, setConcern] = useState("");
  const [message, setMessage] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiModelUsed, setAiModelUsed] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [ackingId, setAckingId] = useState<number | null>(null);

  const acknowledgeAlert = async (alertId: number) => {
    setAckingId(alertId);
    try {
      await physioApi.acknowledgeIpdOrderAlert(order.id, alertId);
      toast({ title: "Alert acknowledged" });
      await onChanged();
    } catch (e) {
      toast({ title: "Could not acknowledge alert", description: (e as Error).message, variant: "destructive" });
    } finally {
      setAckingId(null);
    }
  };

  const reset = () => {
    setUrgency("high");
    setConcern("");
    setMessage("");
    setAiModelUsed(null);
  };

  const composeWithAi = async () => {
    setAiBusy(true);
    try {
      const result = await physioApi.ai<{ alert_message: string; urgency: string; model_used?: string }>(
        "generateSurgeonAlert",
        {
          patient_id: order.patientId,
          bed: undefined,
          post_op_day: order.postOpDay ?? undefined,
          concern: concern || "Progress concern",
        },
      );
      setMessage(result.data.alert_message);
      setAiModelUsed(result.modelUsed);
      if (result.data.urgency && (URGENCY_OPTIONS as { value: PhysioAlertUrgency }[]).some((o) => o.value === result.data.urgency)) {
        setUrgency(result.data.urgency as PhysioAlertUrgency);
      }
      toast({ title: "AI alert drafted" });
    } catch (e) {
      toast({ title: "AI draft failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setAiBusy(false);
    }
  };

  const submitAlert = async () => {
    if (!message.trim()) {
      toast({ title: "Message required", variant: "destructive" });
      return;
    }
    setSubmitting(true);
    try {
      await physioApi.createIpdOrderAlert(order.id, {
        urgency,
        concern: concern.trim() || undefined,
        message: message.trim(),
        aiGenerated: aiModelUsed != null,
        aiModelUsed: aiModelUsed ?? undefined,
      });
      toast({ title: "Alert sent to surgeon" });
      setOpen(false);
      reset();
      await onChanged();
    } catch (e) {
      toast({ title: "Could not send alert", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card data-testid="surgeon-alert-history">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" /> Surgeon alerts
            <Badge variant="outline" className="text-[10px]">{alerts.length}</Badge>
          </CardTitle>
          <Button size="sm" onClick={() => setOpen(true)} data-testid="button-raise-alert">
            <AlertTriangle className="h-3 w-3 mr-1" /> Raise alert
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {alerts.length === 0 ? (
          <p className="text-xs text-muted-foreground">No surgeon alerts raised yet.</p>
        ) : (
          <ul className="space-y-2">
            {alerts.map((a) => (
              <li key={a.id} className="rounded-md border bg-card p-3 text-xs" data-testid={`alert-row-${a.id}`}>
                <div className="flex items-center gap-2 mb-1">
                  <Badge variant="outline" className={`text-[10px] capitalize ${urgencyClasses(a.urgency)}`}>
                    {a.urgency}
                  </Badge>
                  <span className="text-muted-foreground">
                    {format(new Date(a.createdAt), "MMM d, yyyy h:mm a")}
                  </span>
                  {a.aiGenerated && (
                    <Badge variant="outline" className="text-[10px] border-indigo-300 bg-indigo-50 text-indigo-700">
                      AI
                    </Badge>
                  )}
                  {a.acknowledgedAt && (
                    <Badge variant="outline" className="text-[10px] border-emerald-300 bg-emerald-50 text-emerald-700">
                      Acknowledged
                    </Badge>
                  )}
                  {!a.acknowledgedAt && canAcknowledge && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="ml-auto h-6 px-2 text-[10px]"
                      onClick={() => acknowledgeAlert(a.id)}
                      disabled={ackingId === a.id}
                      data-testid={`button-ack-alert-${a.id}`}
                    >
                      {ackingId === a.id ? (
                        <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3 mr-1" />
                      )}
                      Acknowledge
                    </Button>
                  )}
                </div>
                {a.concern && <div className="font-medium">{a.concern}</div>}
                {a.message && <p className="text-muted-foreground mt-0.5 whitespace-pre-wrap">{a.message}</p>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
        <DialogContent className="sm:max-w-[520px]" data-testid="raise-alert-modal">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600" /> Raise surgeon alert
            </DialogTitle>
            <DialogDescription>
              Notify the ordering surgeon about a clinical concern on this rehab order.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-1">
            <div className="space-y-1">
              <Label htmlFor="alert-urgency">Urgency</Label>
              <Select value={urgency} onValueChange={(v) => setUrgency(v as PhysioAlertUrgency)}>
                <SelectTrigger id="alert-urgency" data-testid="select-alert-urgency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {URGENCY_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="alert-concern">Concern</Label>
              <Input
                id="alert-concern"
                value={concern}
                onChange={(e) => setConcern(e.target.value)}
                placeholder="e.g. Wound dehiscence concern"
                data-testid="input-alert-concern"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="alert-message">Message *</Label>
              <Textarea
                id="alert-message"
                rows={5}
                value={message}
                onChange={(e) => { setMessage(e.target.value); setAiModelUsed(null); }}
                placeholder="Describe the clinical concern and recommended action."
                data-testid="textarea-alert-message"
              />
              {aiModelUsed && (
                <p className="text-[10px] text-indigo-500">AI-drafted via {aiModelUsed} — review before sending.</p>
              )}
            </div>
            <div>
              <Button variant="outline" size="sm" onClick={composeWithAi} disabled={aiBusy} data-testid="button-ai-compose-alert">
                {aiBusy ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Sparkles className="h-3 w-3 mr-1" />}
                Compose with AI
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={submitting}>Cancel</Button>
            <Button onClick={submitAlert} disabled={submitting} data-testid="button-submit-alert">
              {submitting ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}
              Send alert
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="font-medium text-foreground truncate">{value}</div>
    </div>
  );
}
