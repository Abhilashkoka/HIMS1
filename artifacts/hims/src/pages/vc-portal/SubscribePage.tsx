import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { authFetch } from "@/lib/authFetch";
import { CheckCircle2, CreditCard, Loader2 } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

interface Plan {
  id: number;
  planName: string;
  description: string | null;
  planType: "individual" | "family";
  cycle: "monthly" | "quarterly" | "yearly";
  visitsPerCycle: number | null;
  maxMembers: number;
  priceAmount: string;
  currency: string;
  priorityQueue: boolean;
  carryForward: boolean;
  isActive: boolean;
}

/**
 * In-app patient subscription picker. Reuses the staff `authFetch`
 * helper because the patient is signed into the HMS app already (per
 * Task #961 §10 — no public-token portal flow). After clicking
 * "Subscribe" we either redirect to the gateway checkout URL or — for
 * free / admin-trial plans — show an instant confirmation.
 */
export default function SubscribePage() {
  const [, navigate] = useLocation();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyPlanId, setBusyPlanId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  // The server pins the subscribe call to the authenticated patient's
  // own id (any body.patientId is ignored for patient callers), so
  // this page never needs to send one. Staff using the in-app picker
  // call the staff-side admin route instead.
  const params = new URLSearchParams(window.location.search);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const r = await authFetch(`${API}/vc/plans`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        if (!cancelled) setPlans((j?.rows ?? []) as Plan[]);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!cancelled) setError(msg);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function subscribe(plan: Plan) {
    setBusyPlanId(plan.id);
    setError(null);
    setConfirmation(null);
    try {
      // Note: we do NOT send a patientId — the server resolves it from
      // the authenticated patient session. Sending one would be a
      // broken-access-control footgun (the server now ignores it for
      // patient callers regardless).
      const r = await authFetch(`${API}/vc/subscriptions/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planId: plan.id,
          successUrl: `${window.location.origin}${window.location.pathname}?status=success`,
          failureUrl: `${window.location.origin}${window.location.pathname}?status=failed`,
        }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(String(body?.message ?? body?.code ?? `HTTP ${r.status}`));
      }
      const j = await r.json();
      if (j?.freePlan) {
        setConfirmation(`You're subscribed to ${plan.planName}. Visits are now covered.`);
        return;
      }
      if (j?.checkoutUrl) {
        window.location.href = String(j.checkoutUrl);
        return;
      }
      setConfirmation(`Subscription created (id ${j?.subscriptionId}). Awaiting payment confirmation.`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      setBusyPlanId(null);
    }
  }

  // After a redirect-back from the gateway, surface the result inline.
  const status = params.get("status");
  useEffect(() => {
    if (status === "success") {
      setConfirmation("Payment received — your subscription is active.");
    } else if (status === "failed") {
      setError("Payment failed — please try again or pick a different plan.");
    }
  }, [status]);

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6" data-testid="vc-subscribe-page">
      <div className="flex items-center gap-3">
        <CreditCard className="h-7 w-7 text-sky-600" />
        <div>
          <h1 className="text-2xl font-bold">Subscribe to a virtual consultation plan</h1>
          <p className="text-sm text-muted-foreground">
            Pick a plan to cover your virtual consultations for the cycle.
          </p>
        </div>
      </div>

      {confirmation ? (
        <Card className="border-emerald-300 bg-emerald-50/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Subscription confirmed
            </CardTitle>
            <CardDescription data-testid="confirmation-text">{confirmation}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={() => navigate("/vc")}>Back to dashboard</Button>
          </CardContent>
        </Card>
      ) : null}

      {error ? (
        <Card className="border-red-300 bg-red-50/40">
          <CardHeader>
            <CardTitle className="text-base text-red-700" data-testid="error-text">{error}</CardTitle>
          </CardHeader>
        </Card>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading plans…
        </div>
      ) : plans.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">No plans available</CardTitle>
            <CardDescription>Check back later — your clinic hasn't published any plans yet.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {plans.map((p) => (
            <Card key={p.id} data-testid={`plan-card-${p.id}`}>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">{p.planName}</CardTitle>
                    <CardDescription>{p.description ?? `${p.cycle} • ${p.planType}`}</CardDescription>
                  </div>
                  <div className="text-right">
                    <div className="text-xl font-bold">{p.currency} {p.priceAmount}</div>
                    <div className="text-xs text-muted-foreground">/ {p.cycle}</div>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                <ul className="text-sm space-y-1">
                  <li>• {p.visitsPerCycle == null ? "Unlimited" : `${p.visitsPerCycle} visits`} per cycle</li>
                  <li>• Up to {p.maxMembers} {p.maxMembers === 1 ? "member" : "members"}</li>
                  {p.priorityQueue ? <li>• Priority waiting room</li> : null}
                  {p.carryForward ? <li>• Carry-forward unused visits</li> : null}
                </ul>
                <div className="flex items-center justify-between">
                  <Badge variant="outline">{p.planType}</Badge>
                  <Button
                    onClick={() => void subscribe(p)}
                    disabled={busyPlanId !== null}
                    data-testid={`btn-subscribe-${p.id}`}
                  >
                    {busyPlanId === p.id ? "Processing…" : "Subscribe"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
