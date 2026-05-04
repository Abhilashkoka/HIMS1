import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  BedDouble, DollarSign, AlertTriangle, CheckCircle, ArrowUpCircle, RefreshCw,
  FileText, CreditCard, Banknote, Clock, XCircle, Search, Plus, ArrowRight,
  Globe,
} from "lucide-react";
import { useListBeds, useListPatients } from "@workspace/api-client-react";
import {
  classifyStatus,
  createPaymentIntent,
  findActiveIntent,
  launchHostedCheckout,
  mountStripePaymentElement,
  openRazorpayCheckout,
  pollPaymentIntent,
  type CreateIntentResponse,
  type StripePaymentElementHandle,
} from "@/lib/payment-checkout";

const API = import.meta.env.VITE_API_URL || "/api";

interface BedBlockingRequest {
  id: number; patient_id: number; bed_id: number; admission_type: string;
  cost_estimate: string; advance_required: string; advance_collected: string | null;
  status: string; expires_at: string | null; patient_name: string; patient_mrn: string;
  bed_number: string; ward_name: string; created_at: string; notes: string | null;
  expected_admission_date?: string | null;
}

interface DashboardEntry {
  admission_id: number; patient_id: number; patient_name: string; patient_mrn: string;
  bed_number: string; ward_name: string; admission_date: string; admission_days: number;
  running_bill_total: string; deposit_balance: string; total_deposited: string;
  balance: number; utilizationPercent: number; balanceIndicator: string;
}

interface FinalBillData {
  admissionId: number; patientId: number; totalCharges: number; totalDeposited: number;
  netDepositBalance: number; balanceDue: number; refundAmount: number; status: string;
  charges: { charge_category: string; description: string; quantity: number; unit_rate: string; amount: string; charge_date: string; department_name?: string | null }[];
  deposits: { deposit_number: string; deposit_type: string; amount: string; payment_mode: string; created_at: string; receipt_number?: string }[];
  categoryTotals: Record<string, number>;
}

interface RefundEntry {
  id: number; admission_id: number; patient_id: number; refund_amount: string;
  refund_mode: string | null; reason: string | null; status: string;
  patient_name: string; patient_mrn: string; created_at: string;
}

interface CreatePayload { patientId: number; bedId: number; admissionType: string; costEstimate: string; expectedAdmissionDate?: string; notes?: string }
interface PayPayload { amount: string; paymentMode: string; paymentReference?: string }
interface TopupPayload { patientId: number; admissionId: number; amount: string; paymentMode: string; paymentReference?: string; notes?: string }
interface RefundPayload { admissionId: number; patientId: number; refundAmount: string; refundMode?: string; reason?: string }

function apiFetch(path: string, opts?: RequestInit) {
  const token = localStorage.getItem("hims_access_token") || "";
  return authFetch(`${API}${path}`, {
    ...opts,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...opts?.headers },
  }).then(async (r) => {
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || "Request failed");
    return data;
  });
}

const paymentModes = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "card", label: "Card" },
  { value: "neft", label: "NEFT" },
  { value: "cheque", label: "Cheque" },
  // "online" routes through the configured payment gateway (Razorpay,
  // Stripe, PayU, or PhonePe). The gateway-router on the server picks
  // the right adapter based on currency/branch defaults; the client
  // doesn't get to choose.
  { value: "online", label: "Online (Gateway)" },
];

const admissionTypes = [
  { value: "general", label: "General (25%)" },
  { value: "surgical", label: "Surgical (50%)" },
  { value: "icu", label: "ICU (75%)" },
  { value: "maternity", label: "Maternity (40%)" },
  { value: "emergency", label: "Emergency (30%)" },
];

const chargeCategories = [
  "room", "doctor_visits", "nursing", "procedures", "lab", "radiology",
  "pharmacy", "ot", "consumables", "blood", "other",
];

function formatCurrency(val: number | string) {
  return `₹${Number(val || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
}

function formatDate(d: string) {
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function formatDateTime(d: string) {
  return new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function statusColor(status: string) {
  const map: Record<string, string> = {
    PENDING_PAYMENT: "bg-yellow-100 text-yellow-800",
    BED_BLOCKED: "bg-blue-100 text-blue-800",
    CONVERTED: "bg-green-100 text-green-800",
    CANCELLED: "bg-red-100 text-red-800",
    EXPIRED: "bg-gray-100 text-gray-800",
    requested: "bg-yellow-100 text-yellow-800",
    approved: "bg-blue-100 text-blue-800",
    processed: "bg-green-100 text-green-800",
    collected: "bg-emerald-100 text-emerald-800",
    unclaimed: "bg-orange-100 text-orange-800",
  };
  return map[status] || "bg-gray-100 text-gray-800";
}

function balanceColorClass(indicator: string) {
  const map: Record<string, string> = {
    green: "border-green-400 bg-green-50",
    yellow: "border-yellow-400 bg-yellow-50",
    red: "border-red-400 bg-red-50",
    black: "border-gray-800 bg-gray-100",
  };
  return map[indicator] || "";
}

function BedBlockingTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: beds } = useListBeds();
  const { data: patients } = useListPatients();
  const [showCreate, setShowCreate] = useState(false);
  const [showPay, setShowPay] = useState<BedBlockingRequest | null>(null);
  const [form, setForm] = useState({ patientId: "", bedId: "", admissionType: "general", costEstimate: "", expectedAdmissionDate: "", notes: "" });
  const [payForm, setPayForm] = useState({ amount: "", paymentMode: "cash", paymentReference: "" });
  // Inline-gateway state. `inlineIntent` is the most recent intent for
  // which the SDK is being mounted; `inlinePhase` tracks whether we're
  // waiting for the patient's input ("collecting"), Stripe to confirm
  // ("confirming"), or polling our own intent for the webhook to land
  // ("polling"). The Razorpay path skips "collecting" because the SDK
  // owns the modal; the Stripe path uses all three.
  const [inlineIntent, setInlineIntent] = useState<CreateIntentResponse | null>(null);
  const [inlinePhase, setInlinePhase] = useState<"collecting" | "confirming" | "polling" | "idle">("idle");
  const [inlineError, setInlineError] = useState<string | null>(null);
  const stripeContainerRef = useRef<HTMLDivElement | null>(null);
  const stripeHandleRef = useRef<StripePaymentElementHandle | null>(null);

  const { data: requests, isLoading } = useQuery({
    queryKey: ["bed-blocking"],
    queryFn: () => apiFetch("/ipd/bed-blocking"),
  });

  const createMutation = useMutation({
    mutationFn: (data: CreatePayload) => apiFetch("/ipd/bed-blocking", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bed-blocking"] });
      toast({ title: "Bed blocking request created" });
      setShowCreate(false);
      setForm({ patientId: "", bedId: "", admissionType: "general", costEstimate: "", expectedAdmissionDate: "", notes: "" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const payMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: PayPayload }) => apiFetch(`/ipd/bed-blocking/${id}/pay`, { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bed-blocking"] });
      toast({ title: "Advance paid, bed blocked" });
      setShowPay(null);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  /**
   * Wait for the server-side webhook to flip the intent into a terminal
   * state, then close the dialog and refresh the bed-blocking list. Used
   * by both the Razorpay handler and the Stripe `confirm()` resolution
   * path — they both need to wait for the webhook before they can
   * confidently call the deposit "received".
   */
  async function waitForIntentAndFinish(intentId: number, gateway: string) {
    setInlinePhase("polling");
    try {
      const snapshot = await pollPaymentIntent(intentId, { intervalMs: 2_000, timeoutMs: 90_000 });
      const bucket = classifyStatus(snapshot.status);
      if (bucket === "succeeded") {
        toast({ title: `${gateway} payment confirmed`, description: "Bed will be blocked once the deposit is recorded." });
        queryClient.invalidateQueries({ queryKey: ["bed-blocking"] });
        setShowPay(null);
        setInlineIntent(null);
        setInlinePhase("idle");
      } else if (bucket === "failed") {
        setInlineError(snapshot.failureReason ?? `${gateway} reported the payment as ${snapshot.status}.`);
        setInlinePhase("collecting");
      } else {
        // Webhook still hasn't arrived after the timeout — leave the
        // dialog open with a hint so the user can keep waiting or close
        // out manually. PaymentReturn-style polling is what the redirect
        // flow uses; this is the inline equivalent.
        setInlineError("The gateway hasn't confirmed yet. Refresh in a minute and check the deposit list.");
        setInlinePhase("collecting");
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setInlineError(`Couldn't confirm with the gateway: ${msg}`);
      setInlinePhase("collecting");
    }
  }

  // "Online" path: ask the server for a payment intent (which routes to
  // the configured gateway) and then dispatch the right launcher:
  //   - PayU/PhonePe → submit a hidden form / redirect (top-level nav).
  //   - Razorpay     → open the SDK modal in-page.
  //   - Stripe       → mount the Payment Element in a sub-dialog and let
  //                    the user submit when ready.
  // Razorpay's modal owns its own UI so we don't need a sub-dialog; we
  // just transition into the "polling" phase as soon as its `handler`
  // callback fires (the webhook is still the source of truth).
  const onlinePayMutation = useMutation({
    mutationFn: async ({ id, amount }: { id: number; amount: number }) => {
      const amountMinor = Math.round(amount * 100);

      const existing = await findActiveIntent({
        linkedEntityType: "ipd_advance",
        linkedEntityId: id,
        amount: amountMinor,
      });
      if (existing) return existing;

      const intent = await createPaymentIntent({
        amount: amountMinor,
        currency: "INR",
        patientId: showPay?.patient_id,
        description: `Bed blocking advance for ${showPay?.patient_name}`,
        patient: { id: showPay?.patient_id, name: showPay?.patient_name },
        linkedEntity: { type: "ipd_advance", id },
        metadata: { bedBlockingRequestId: id },
      });
      return intent;
    },
    onSuccess: async (intent) => {
      setInlineError(null);

      if (intent.status === "processing") {
        setInlineIntent(intent);
        void waitForIntentAndFinish(intent.intentId, intent.gateway);
        return;
      }

      // Pre-set the inline intent for both Stripe (so the sub-dialog's
      // effect can mount the Payment Element on the next render) and
      // Razorpay (so the Pay button is disabled while the modal is up
      // and any "Waiting for…" banner can render). Razorpay overwrites
      // the phase to "polling" once its `handler` callback fires.
      if (intent.gateway === "stripe" || intent.gateway === "razorpay") {
        setInlineIntent(intent);
        setInlinePhase("collecting");
      }
      const launched = launchHostedCheckout(intent, {
        onInlineMount: (i) => {
          if (i.gateway === "razorpay") {
            // Fire-and-await is fine here — `openRazorpayCheckout`
            // resolves once the modal has been opened (not when the
            // patient pays). The SDK's own callbacks drive the rest.
            void openRazorpayCheckout(i, {
              name: "Bed blocking advance",
              description: showPay ? `Patient ${showPay.patient_name} • Bed ${showPay.bed_number}` : undefined,
              prefill: { name: showPay?.patient_name },
              onSuccess: () => {
                // Webhook is the source of truth — flip into polling
                // immediately so the dialog doesn't look frozen while
                // we wait for `payment.captured` to be ingested.
                void waitForIntentAndFinish(i.intentId, "Razorpay");
              },
              onDismiss: () => {
                // User closed the modal without paying. Clear the inline
                // state so the Pay button is re-enabled.
                setInlineIntent(null);
                setInlinePhase("idle");
                toast({ title: "Razorpay checkout dismissed", description: "No charge has been made." });
              },
              onError: (err) => {
                setInlineError(err.description ?? err.code ?? "Razorpay declined the payment.");
                setInlineIntent(null);
                setInlinePhase("idle");
              },
            }).catch((err: Error) => {
              // SDK script-load or setup error — surface and reset.
              setInlineError(err.message);
              setInlineIntent(null);
              setInlinePhase("idle");
            });
          }
        },
      });
      if (launched.kind === "redirected") {
        // Page is navigating away — show a brief notice in case the
        // redirect is delayed (PayU sometimes takes 1–2s to accept the
        // form POST under flaky network).
        toast({ title: `Redirecting to ${intent.gateway}…` });
      }
    },
    onError: (err: Error) =>
      toast({ title: "Could not start online payment", description: err.message, variant: "destructive" }),
  });

  // Mount the Stripe Payment Element when the inline intent flips to a
  // Stripe one and the dialog has rendered the container. Tear it down
  // when the inline state is cleared (modal dismissed, gateway switch,
  // unmount) so the Element doesn't leak across dialog reopens.
  useEffect(() => {
    if (!inlineIntent || inlineIntent.gateway !== "stripe") return;
    const container = stripeContainerRef.current;
    if (!container) return;

    let cancelled = false;
    let handle: StripePaymentElementHandle | null = null;
    mountStripePaymentElement(inlineIntent, { container })
      .then((h) => {
        if (cancelled) {
          h.unmount();
          return;
        }
        handle = h;
        stripeHandleRef.current = h;
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setInlineError(err.message);
        }
      });
    return () => {
      cancelled = true;
      handle?.unmount();
      stripeHandleRef.current = null;
    };
  }, [inlineIntent]);

  async function confirmStripePayment() {
    const handle = stripeHandleRef.current;
    const intent = inlineIntent;
    if (!handle || !intent) return;
    setInlineError(null);
    setInlinePhase("confirming");
    try {
      await handle.confirm();
      await waitForIntentAndFinish(intent.intentId, "Stripe");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setInlineError(msg);
      setInlinePhase("collecting");
    }
  }

  function dismissStripeDialog() {
    stripeHandleRef.current?.unmount();
    stripeHandleRef.current = null;
    setInlineIntent(null);
    setInlinePhase("idle");
    setInlineError(null);
  }

  const cancelMutation = useMutation({
    mutationFn: (id: number) => apiFetch(`/ipd/bed-blocking/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason: "Cancelled by staff" }) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["bed-blocking"] });
      toast({ title: "Request cancelled" });
    },
  });

  const availableBeds = beds?.filter((b) => b.status === "available") || [];

  const advPct: Record<string, number> = { general: 25, surgical: 50, icu: 75, maternity: 40, emergency: 30 };
  const estimatedAdvance = Number(form.costEstimate || 0) * (advPct[form.admissionType] || 25) / 100;

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-lg font-semibold">Bed Blocking Requests</h2>
        <Button onClick={() => setShowCreate(true)}><Plus className="h-4 w-4 mr-2" /> New Request</Button>
      </div>

      {isLoading ? (
        <div className="space-y-2">{[1, 2, 3].map(i => <div key={i} className="h-16 bg-muted animate-pulse rounded" />)}</div>
      ) : !requests?.length ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground"><BedDouble className="h-10 w-10 mx-auto mb-3 opacity-40" />No bed blocking requests</CardContent></Card>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Patient</TableHead>
                <TableHead>Bed / Ward</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Cost Est.</TableHead>
                <TableHead>Adv. Required</TableHead>
                <TableHead>Adv. Paid</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Expected Date</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(requests as BedBlockingRequest[]).map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.patient_name}<br /><span className="text-xs text-muted-foreground">{r.patient_mrn}</span></TableCell>
                  <TableCell>{r.bed_number}<br /><span className="text-xs text-muted-foreground">{r.ward_name}</span></TableCell>
                  <TableCell className="capitalize">{r.admission_type}</TableCell>
                  <TableCell>{formatCurrency(r.cost_estimate)}</TableCell>
                  <TableCell>{formatCurrency(r.advance_required)}</TableCell>
                  <TableCell>{formatCurrency(r.advance_collected || 0)}</TableCell>
                  <TableCell><Badge className={statusColor(r.status)}>{r.status}</Badge></TableCell>
                  <TableCell>{r.expected_admission_date ? formatDate(r.expected_admission_date) : "—"}</TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {r.status === "PENDING_PAYMENT" && (
                        <>
                          <Button size="sm" variant="default" onClick={() => { setShowPay(r); setPayForm({ amount: r.advance_required, paymentMode: "cash", paymentReference: "" }); }}>
                            <DollarSign className="h-3 w-3 mr-1" /> Pay
                          </Button>
                          <Button size="sm" variant="outline" className="text-destructive" onClick={() => cancelMutation.mutate(r.id)}>
                            <XCircle className="h-3 w-3" />
                          </Button>
                        </>
                      )}
                      {r.status === "BED_BLOCKED" && (
                        <Button size="sm" variant="outline" className="text-destructive" onClick={() => cancelMutation.mutate(r.id)}>Cancel</Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>New Bed Blocking Request</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Patient</Label>
                <Select value={form.patientId} onValueChange={(v) => setForm({ ...form, patientId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select patient" /></SelectTrigger>
                  <SelectContent>{patients?.map((p) => <SelectItem key={p.id} value={String(p.id)}>{p.firstName} {p.lastName}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Bed</Label>
                <Select value={form.bedId} onValueChange={(v) => setForm({ ...form, bedId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select bed" /></SelectTrigger>
                  <SelectContent>{availableBeds.map((b) => <SelectItem key={b.id} value={String(b.id)}>{b.bedNumber} - {b.wardName}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Admission Type</Label>
                <Select value={form.admissionType} onValueChange={(v) => setForm({ ...form, admissionType: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{admissionTypes.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Expected Admission</Label>
                <Input type="date" value={form.expectedAdmissionDate} onChange={(e) => setForm({ ...form, expectedAdmissionDate: e.target.value })} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Estimated Cost</Label>
              <Input type="number" placeholder="0.00" value={form.costEstimate} onChange={(e) => setForm({ ...form, costEstimate: e.target.value })} />
            </div>
            {Number(form.costEstimate) > 0 && (
              <Card className="bg-blue-50 border-blue-200">
                <CardContent className="py-3 flex justify-between items-center">
                  <span className="text-sm text-blue-800">Advance Required ({advPct[form.admissionType]}%)</span>
                  <span className="font-bold text-blue-900">{formatCurrency(estimatedAdvance)}</span>
                </CardContent>
              </Card>
            )}
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} rows={2} />
            </div>
            <Button className="w-full" disabled={!form.patientId || !form.bedId || createMutation.isPending} onClick={() => createMutation.mutate({
              patientId: parseInt(form.patientId), bedId: parseInt(form.bedId), admissionType: form.admissionType,
              costEstimate: form.costEstimate, expectedAdmissionDate: form.expectedAdmissionDate || undefined, notes: form.notes || undefined,
            })}>
              {createMutation.isPending ? "Creating..." : "Create Blocking Request"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!showPay} onOpenChange={(v) => !v && setShowPay(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Pay Advance for Bed Blocking</DialogTitle></DialogHeader>
          {showPay && (
            <div className="space-y-4 pt-2">
              <div className="bg-muted/50 rounded p-3 text-sm space-y-1">
                <div><strong>Patient:</strong> {showPay.patient_name}</div>
                <div><strong>Bed:</strong> {showPay.bed_number} ({showPay.ward_name})</div>
                <div><strong>Minimum Required:</strong> {formatCurrency(showPay.advance_required)}</div>
              </div>
              <div className="space-y-1.5">
                <Label>Amount</Label>
                <Input type="number" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Payment Mode</Label>
                <Select value={payForm.paymentMode} onValueChange={(v) => setPayForm({ ...payForm, paymentMode: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{paymentModes.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {payForm.paymentMode !== "cash" && payForm.paymentMode !== "online" && (
                <div className="space-y-1.5">
                  <Label>Reference</Label>
                  <Input value={payForm.paymentReference} onChange={(e) => setPayForm({ ...payForm, paymentReference: e.target.value })} placeholder="Transaction ID" />
                </div>
              )}
              {payForm.paymentMode === "online" ? (
                <>
                  <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900 flex items-start gap-2">
                    <Globe className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      Depending on the configured gateway you'll either
                      be redirected to a hosted page (PayU, PhonePe) or
                      complete the payment in-page (Razorpay, Stripe).
                      The deposit is recorded once the gateway confirms.
                    </span>
                  </div>
                  {inlineError ? (
                    <div className="rounded border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                      {inlineError}
                    </div>
                  ) : null}
                  {inlinePhase === "polling" && inlineIntent?.gateway === "razorpay" ? (
                    <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">
                      Waiting for Razorpay to confirm the payment…
                    </div>
                  ) : null}
                  <Button
                    className="w-full"
                    disabled={
                      onlinePayMutation.isPending ||
                      !Number(payForm.amount) ||
                      inlinePhase === "polling" ||
                      (inlineIntent?.gateway === "razorpay" && inlinePhase !== "idle")
                    }
                    onClick={() =>
                      onlinePayMutation.mutate({ id: showPay.id, amount: Number(payForm.amount) })
                    }
                  >
                    {onlinePayMutation.isPending
                      ? "Starting checkout…"
                      : inlinePhase === "polling"
                        ? "Confirming with the gateway…"
                        : `Pay ${formatCurrency(payForm.amount)} online`}
                  </Button>
                </>
              ) : (
                <Button className="w-full" disabled={payMutation.isPending} onClick={() => payMutation.mutate({ id: showPay.id, data: payForm })}>
                  {payMutation.isPending ? "Processing..." : `Pay ${formatCurrency(payForm.amount)}`}
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Stripe Payment Element sub-dialog. Opens once `onlinePayMutation`
          resolves with a Stripe-routed intent and `inlineIntent` is set;
          the useEffect above mounts the Element into `stripeContainerRef`.
          Closed by either a successful confirm() or the user clicking
          "Cancel" / dismissing the dialog. */}
      <Dialog
        open={!!inlineIntent && inlineIntent.gateway === "stripe"}
        onOpenChange={(v) => {
          if (!v && inlinePhase !== "polling") dismissStripeDialog();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Stripe checkout</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">
              {inlineIntent && showPay
                ? `Paying ${formatCurrency((inlineIntent.amount ?? 0) / 100)} for ${showPay.patient_name} (Bed ${showPay.bed_number}).`
                : "Loading payment form…"}
            </div>
            {/* Stripe.js mounts the Payment Element into this div via a
                ref. The min-height keeps the dialog from flickering
                while the SDK injects its iframe. */}
            <div ref={stripeContainerRef} className="min-h-[180px]" data-testid="stripe-element-mount" />
            {inlineError ? (
              <div className="rounded border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                {inlineError}
              </div>
            ) : null}
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="flex-1"
                disabled={inlinePhase === "polling" || inlinePhase === "confirming"}
                onClick={dismissStripeDialog}
              >
                Cancel
              </Button>
              <Button
                className="flex-1"
                disabled={inlinePhase === "confirming" || inlinePhase === "polling"}
                onClick={() => void confirmStripePayment()}
              >
                {inlinePhase === "confirming"
                  ? "Submitting…"
                  : inlinePhase === "polling"
                    ? "Confirming…"
                    : `Pay ${formatCurrency(payForm.amount)}`}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DepositDashboardTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showTopup, setShowTopup] = useState<DashboardEntry | null>(null);
  const [topupForm, setTopupForm] = useState({ amount: "", paymentMode: "cash", paymentReference: "", notes: "" });
  const [searchTerm, setSearchTerm] = useState("");

  const { data: dashboard, isLoading } = useQuery({
    queryKey: ["deposit-dashboard"],
    queryFn: () => apiFetch("/ipd/deposit-dashboard"),
  });

  const topupMutation = useMutation({
    mutationFn: (data: TopupPayload) => apiFetch("/ipd/deposits/topup", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["deposit-dashboard"] });
      toast({ title: "Top-up recorded" });
      setShowTopup(null);
      setTopupForm({ amount: "", paymentMode: "cash", paymentReference: "", notes: "" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const filtered = dashboard?.filter((d: DashboardEntry) => {
    if (!searchTerm) return true;
    const s = searchTerm.toLowerCase();
    return d.patient_name?.toLowerCase().includes(s) || d.patient_mrn?.toLowerCase().includes(s) || d.bed_number?.toLowerCase().includes(s);
  }) || [];

  const exhaustedCount = filtered.filter((d: DashboardEntry) => d.balanceIndicator === "black" || d.balanceIndicator === "red").length;

  return (
    <div className="space-y-4">
      {exhaustedCount > 0 && (
        <Card className="border-red-300 bg-red-50">
          <CardContent className="py-3 flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 text-red-600" />
            <span className="text-red-800 font-medium">{exhaustedCount} patient(s) with critically low or exhausted deposits</span>
          </CardContent>
        </Card>
      )}

      <div className="flex items-center gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search by patient name, MRN, or bed..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
        </div>
        <div className="flex gap-2 text-xs">
          <Badge variant="outline" className="bg-green-50 border-green-300 text-green-700">{">"} 40% balance</Badge>
          <Badge variant="outline" className="bg-yellow-50 border-yellow-300 text-yellow-700">20-40%</Badge>
          <Badge variant="outline" className="bg-red-50 border-red-300 text-red-700">{"<"} 20%</Badge>
          <Badge variant="outline" className="bg-gray-100 border-gray-800 text-gray-800">Exhausted</Badge>
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map(i => <div key={i} className="h-40 bg-muted animate-pulse rounded-lg" />)}
        </div>
      ) : !filtered.length ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">No active admissions with deposit tracking</CardContent></Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((d: DashboardEntry) => (
            <Card key={d.admission_id} className={`border-2 ${balanceColorClass(d.balanceIndicator)}`}>
              <CardContent className="pt-4 pb-3 space-y-3">
                <div className="flex justify-between items-start">
                  <div>
                    <p className="font-semibold">{d.patient_name}</p>
                    <p className="text-xs text-muted-foreground">{d.patient_mrn} | Bed {d.bed_number} ({d.ward_name})</p>
                    <p className="text-xs text-muted-foreground">{d.admission_days || 0} days admitted</p>
                  </div>
                  <Badge variant="outline" className={
                    d.balanceIndicator === "green" ? "bg-green-100 text-green-800" :
                    d.balanceIndicator === "yellow" ? "bg-yellow-100 text-yellow-800" :
                    d.balanceIndicator === "red" ? "bg-red-100 text-red-800" : "bg-gray-800 text-white"
                  }>{d.utilizationPercent}% used</Badge>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="bg-white/60 rounded p-2">
                    <p className="text-[10px] uppercase text-muted-foreground">Running Bill</p>
                    <p className="text-sm font-bold">{formatCurrency(d.running_bill_total)}</p>
                  </div>
                  <div className="bg-white/60 rounded p-2">
                    <p className="text-[10px] uppercase text-muted-foreground">Deposited</p>
                    <p className="text-sm font-bold">{formatCurrency(d.total_deposited)}</p>
                  </div>
                  <div className="bg-white/60 rounded p-2">
                    <p className="text-[10px] uppercase text-muted-foreground">Balance</p>
                    <p className={`text-sm font-bold ${Number(d.balance) < 0 ? "text-red-600" : ""}`}>{formatCurrency(d.balance)}</p>
                  </div>
                </div>
                <Button size="sm" className="w-full" variant="outline" onClick={() => {
                  setShowTopup(d);
                  setTopupForm({ amount: "", paymentMode: "cash", paymentReference: "", notes: "" });
                }}>
                  <ArrowUpCircle className="h-3 w-3 mr-1" /> Collect Top-up
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={!!showTopup} onOpenChange={(v) => !v && setShowTopup(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Top-Up Deposit</DialogTitle></DialogHeader>
          {showTopup && (
            <div className="space-y-4 pt-2">
              <div className="bg-muted/50 rounded p-3 text-sm space-y-1">
                <div><strong>Patient:</strong> {showTopup.patient_name}</div>
                <div><strong>Current Balance:</strong> {formatCurrency(showTopup.balance)}</div>
                <div><strong>Running Bill:</strong> {formatCurrency(showTopup.running_bill_total)}</div>
              </div>
              <div className="space-y-1.5">
                <Label>Amount</Label>
                <Input type="number" placeholder="0.00" value={topupForm.amount} onChange={(e) => setTopupForm({ ...topupForm, amount: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Payment Mode</Label>
                <Select value={topupForm.paymentMode} onValueChange={(v) => setTopupForm({ ...topupForm, paymentMode: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{paymentModes.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {topupForm.paymentMode !== "cash" && (
                <div className="space-y-1.5">
                  <Label>Reference</Label>
                  <Input value={topupForm.paymentReference} onChange={(e) => setTopupForm({ ...topupForm, paymentReference: e.target.value })} />
                </div>
              )}
              <div className="space-y-1.5">
                <Label>Notes</Label>
                <Input value={topupForm.notes} onChange={(e) => setTopupForm({ ...topupForm, notes: e.target.value })} />
              </div>
              <Button className="w-full" disabled={!topupForm.amount || topupMutation.isPending} onClick={() => topupMutation.mutate({
                patientId: showTopup.patient_id, admissionId: showTopup.admission_id,
                amount: topupForm.amount, paymentMode: topupForm.paymentMode,
                paymentReference: topupForm.paymentReference || undefined, notes: topupForm.notes || undefined,
              })}>
                {topupMutation.isPending ? "Processing..." : `Add Top-Up ${topupForm.amount ? formatCurrency(topupForm.amount) : ""}`}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FinalBillTab() {
  const { toast } = useToast();
  const [admissionId, setAdmissionId] = useState("");
  const [finalBill, setFinalBill] = useState<FinalBillData | null>(null);
  const [loading, setLoading] = useState(false);

  const loadFinalBill = async () => {
    if (!admissionId) return;
    setLoading(true);
    try {
      const data = await apiFetch("/ipd/discharge-billing/finalize", { method: "POST", body: JSON.stringify({ admissionId: parseInt(admissionId) }) });
      setFinalBill(data);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toast({ title: "Error", description: errMsg, variant: "destructive" });
    }
    setLoading(false);
  };

  const handleClearance = async () => {
    if (!admissionId) return;
    try {
      const data = await apiFetch("/ipd/discharge-billing/clearance", { method: "POST", body: JSON.stringify({ admissionId: parseInt(admissionId) }) });
      toast({ title: data.cleared ? "Clearance Granted" : "Clearance Denied", description: data.message, variant: data.cleared ? "default" : "destructive" });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toast({ title: "Error", description: errMsg, variant: "destructive" });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div className="space-y-1.5 flex-1">
          <Label>Admission ID</Label>
          <Input type="number" placeholder="Enter admission ID" value={admissionId} onChange={(e) => setAdmissionId(e.target.value)} />
        </div>
        <Button onClick={loadFinalBill} disabled={loading || !admissionId}>
          {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4 mr-2" />}
          Generate Final Bill
        </Button>
      </div>

      {finalBill && (
        <div className="grid grid-cols-3 gap-4">
          <Card className="col-span-1">
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><FileText className="h-4 w-4" /> Charges</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {Object.entries(finalBill.categoryTotals || {}).map(([cat, total]) => (
                <div key={cat} className="flex justify-between text-sm">
                  <span className="capitalize">{cat.replace(/_/g, " ")}</span>
                  <span className="font-medium">{formatCurrency(total as number)}</span>
                </div>
              ))}
              <div className="border-t pt-2 flex justify-between font-bold">
                <span>Total Charges</span>
                <span>{formatCurrency(finalBill.totalCharges)}</span>
              </div>
            </CardContent>
          </Card>

          <Card className="col-span-1">
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><CreditCard className="h-4 w-4" /> Advance Adjustments</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              {finalBill.deposits?.map((d, i: number) => (
                <div key={i} className="flex justify-between text-sm">
                  <span className="text-muted-foreground">{d.deposit_number} ({d.deposit_type})</span>
                  <span className="text-green-600">-{formatCurrency(d.amount)}</span>
                </div>
              ))}
              <div className="border-t pt-2 flex justify-between font-bold">
                <span>Total Deposited</span>
                <span className="text-green-600">{formatCurrency(finalBill.totalDeposited)}</span>
              </div>
            </CardContent>
          </Card>

          <Card className={`col-span-1 ${finalBill.refundAmount > 0 ? "border-green-300 bg-green-50" : finalBill.balanceDue > 0 ? "border-red-300 bg-red-50" : "border-blue-300 bg-blue-50"}`}>
            <CardHeader className="pb-2"><CardTitle className="text-sm flex items-center gap-2"><Banknote className="h-4 w-4" /> Settlement</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="flex justify-between text-sm">
                <span>Total Charges</span>
                <span>{formatCurrency(finalBill.totalCharges)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span>Less: Net Deposit Balance</span>
                <span className="text-green-600">-{formatCurrency(finalBill.netDepositBalance)}</span>
              </div>
              <div className="border-t pt-2">
                {finalBill.balanceDue > 0 ? (
                  <div className="flex justify-between font-bold text-red-700">
                    <span>Balance Due</span>
                    <span>{formatCurrency(finalBill.balanceDue)}</span>
                  </div>
                ) : finalBill.refundAmount > 0 ? (
                  <div className="flex justify-between font-bold text-green-700">
                    <span>Refund Due</span>
                    <span>{formatCurrency(finalBill.refundAmount)}</span>
                  </div>
                ) : (
                  <div className="flex justify-between font-bold text-blue-700">
                    <span>Status</span>
                    <span>Fully Settled</span>
                  </div>
                )}
              </div>
              <Button className="w-full mt-2" variant={finalBill.balanceDue > 0 ? "destructive" : "default"} onClick={handleClearance}>
                <CheckCircle className="h-4 w-4 mr-2" /> Request Billing Clearance
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {finalBill && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Itemized Charges</CardTitle></CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead>Dept</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Rate</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {finalBill.charges?.map((c, i: number) => (
                  <TableRow key={i}>
                    <TableCell className="text-xs">{formatDate(c.charge_date)}</TableCell>
                    <TableCell className="capitalize text-xs">{c.charge_category?.replace(/_/g, " ")}</TableCell>
                    <TableCell className="text-xs">{c.description}</TableCell>
                    <TableCell className="text-xs">{c.department_name || "—"}</TableCell>
                    <TableCell className="text-right text-xs">{c.quantity}</TableCell>
                    <TableCell className="text-right text-xs">{formatCurrency(c.unit_rate)}</TableCell>
                    <TableCell className="text-right text-xs font-medium">{formatCurrency(c.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function RefundTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ admissionId: "", patientId: "", refundAmount: "", refundMode: "", reason: "" });
  const [statusFilter, setStatusFilter] = useState("all");

  const { data: refunds, isLoading } = useQuery({
    queryKey: ["ipd-refunds", statusFilter],
    queryFn: () => apiFetch(`/ipd/refunds${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`),
  });

  const createMutation = useMutation({
    mutationFn: (data: { admissionId: number; patientId: number; refundAmount: string; refundMode: string; reason: string }) => apiFetch("/ipd/refunds", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ipd-refunds"] });
      toast({ title: "Refund request created" });
      setShowCreate(false);
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const actionMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: { action: string; refundMode?: string; refundReference?: string } }) => apiFetch(`/ipd/refunds/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ipd-refunds"] });
      toast({ title: "Refund updated" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const statusOptions = ["all", "requested", "approved", "processed", "collected", "unclaimed"];

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">Refund Tracker</h2>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>{statusOptions.map(s => <SelectItem key={s} value={s} className="capitalize">{s === "all" ? "All Status" : s}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <Button onClick={() => setShowCreate(true)}><Plus className="h-4 w-4 mr-2" /> New Refund</Button>
      </div>

      {isLoading ? (
        <div className="space-y-2">{[1, 2, 3].map(i => <div key={i} className="h-14 bg-muted animate-pulse rounded" />)}</div>
      ) : !refunds?.length ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">No refund records</CardContent></Card>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Patient</TableHead>
                <TableHead>Admission</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Created</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(refunds as RefundEntry[]).map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium">{r.patient_name}<br /><span className="text-xs text-muted-foreground">{r.patient_mrn}</span></TableCell>
                  <TableCell>#{r.admission_id}</TableCell>
                  <TableCell className="font-medium">{formatCurrency(r.refund_amount)}</TableCell>
                  <TableCell className="capitalize">{r.refund_mode || "—"}</TableCell>
                  <TableCell><Badge className={statusColor(r.status)}>{r.status}</Badge></TableCell>
                  <TableCell className="text-xs max-w-[200px] truncate">{r.reason || "—"}</TableCell>
                  <TableCell className="text-xs">{formatDateTime(r.created_at)}</TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      {r.status === "requested" && (
                        <Button size="sm" variant="outline" onClick={() => actionMutation.mutate({ id: r.id, data: { action: "approve" } })}>Approve</Button>
                      )}
                      {r.status === "approved" && (
                        <Button size="sm" variant="outline" onClick={() => actionMutation.mutate({ id: r.id, data: { action: "process" } })}>Process</Button>
                      )}
                      {r.status === "processed" && (
                        <Button size="sm" variant="outline" onClick={() => actionMutation.mutate({ id: r.id, data: { action: "collect" } })}>
                          <CheckCircle className="h-3 w-3 mr-1" /> Collected
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create Refund Request</DialogTitle></DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Admission ID</Label>
                <Input type="number" value={form.admissionId} onChange={(e) => setForm({ ...form, admissionId: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Patient ID</Label>
                <Input type="number" value={form.patientId} onChange={(e) => setForm({ ...form, patientId: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Refund Amount</Label>
                <Input type="number" placeholder="0.00" value={form.refundAmount} onChange={(e) => setForm({ ...form, refundAmount: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Refund Mode</Label>
                <Select value={form.refundMode} onValueChange={(v) => setForm({ ...form, refundMode: v })}>
                  <SelectTrigger><SelectValue placeholder="Select mode" /></SelectTrigger>
                  <SelectContent>{paymentModes.map(m => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Reason</Label>
              <Textarea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} rows={2} />
            </div>
            <Button className="w-full" disabled={!form.admissionId || !form.patientId || !form.refundAmount || createMutation.isPending} onClick={() => createMutation.mutate({
              admissionId: parseInt(form.admissionId), patientId: parseInt(form.patientId),
              refundAmount: form.refundAmount, refundMode: form.refundMode || "", reason: form.reason || "",
            })}>
              {createMutation.isPending ? "Creating..." : "Submit Refund Request"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function IpdAdvanceDeposits() {
  return (
    <div className="p-8 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">IPD Advance Deposits</h1>
        <p className="text-muted-foreground">Manage bed blocking, advance deposits, discharge billing, and refunds.</p>
      </div>

      <Tabs defaultValue="deposit-dashboard">
        <TabsList>
          <TabsTrigger value="bed-blocking">Bed Blocking</TabsTrigger>
          <TabsTrigger value="deposit-dashboard">Deposit Dashboard</TabsTrigger>
          <TabsTrigger value="final-bill">Final Bill</TabsTrigger>
          <TabsTrigger value="refunds">Refunds</TabsTrigger>
        </TabsList>

        <TabsContent value="bed-blocking" className="mt-4">
          <BedBlockingTab />
        </TabsContent>
        <TabsContent value="deposit-dashboard" className="mt-4">
          <DepositDashboardTab />
        </TabsContent>
        <TabsContent value="final-bill" className="mt-4">
          <FinalBillTab />
        </TabsContent>
        <TabsContent value="refunds" className="mt-4">
          <RefundTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
