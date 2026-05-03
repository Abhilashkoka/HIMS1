import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authFetch } from "@/lib/authFetch";
import { CheckCircle2, CreditCard, Loader2, LogIn } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const PORTAL_TOKEN_KEY = "vc_portal_token";
const PORTAL_TOKEN_EXP_KEY = "vc_portal_token_exp";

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

interface Subscription {
  subscribed: boolean;
  subscriptionId?: number;
  planName?: string;
  consultationsRemaining?: number | null;
  endDate?: string | null;
}

/**
 * Read the patient-portal token from localStorage. Falls
 * back to `null` when:
 *   - localStorage is unavailable (SSR / locked-down browser),
 *   - the stored token has crossed its `vc_portal_token_exp` stamp.
 *
 * Storing the expiry alongside the token lets us pre-empt a 401 from
 * the server when the JWT has trivially expired since the page was
 * last opened.
 */
function readPortalToken(): string | null {
  if (typeof window === "undefined") return null;
  const tok = window.localStorage.getItem(PORTAL_TOKEN_KEY);
  const exp = window.localStorage.getItem(PORTAL_TOKEN_EXP_KEY);
  if (!tok) return null;
  if (exp) {
    const ts = Date.parse(exp);
    if (Number.isFinite(ts) && ts <= Date.now()) {
      window.localStorage.removeItem(PORTAL_TOKEN_KEY);
      window.localStorage.removeItem(PORTAL_TOKEN_EXP_KEY);
      return null;
    }
  }
  return tok;
}

function clearPortalToken() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(PORTAL_TOKEN_KEY);
  window.localStorage.removeItem(PORTAL_TOKEN_EXP_KEY);
}

/**
 * `fetch` wrapper that prefers a patient-portal token over
 * the staff `authFetch`. When a portal token is present we ALWAYS use
 * it — staff using the in-app picker should hit the staff admin route
 * instead of the patient self-subscribe endpoint.
 */
async function portalOrStaffFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const portalToken = readPortalToken();
  if (portalToken) {
    const headers = new Headers(init.headers || {});
    headers.set("Authorization", `Bearer ${portalToken}`);
    if (init.body != null && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    return fetch(input, { ...init, headers });
  }
  return authFetch(input, init);
}

/**
 * In-app patient subscription picker. Prefers a patient-portal token
 * for Bearer auth, falling back to the staff session when
 * the page is opened by a clinic user. After clicking "Subscribe" we
 * either redirect to the gateway checkout URL or — for free / admin-
 * trial plans — show an instant confirmation.
 */
export default function SubscribePage() {
  const [, navigate] = useLocation();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyPlanId, setBusyPlanId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [mySub, setMySub] = useState<Subscription | null>(null);
  const [hasPortalToken, setHasPortalToken] = useState<boolean>(() => readPortalToken() != null);
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");

  // The server pins the subscribe call to the authenticated patient's
  // own id (any body.patientId is ignored for patient callers), so
  // this page never needs to send one. Staff using the in-app picker
  // call the staff-side admin route instead.

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const r = await portalOrStaffFetch(`${API}/vc/plans`);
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
  }, [hasPortalToken]);

  // Surface the patient's own current subscription (if any) so they
  // see "you're already on plan X" rather than re-subscribing blindly.
  useEffect(() => {
    if (!hasPortalToken) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await portalOrStaffFetch(`${API}/vc/subscriptions/me`);
        if (!r.ok) return;
        const j = (await r.json()) as Subscription;
        if (!cancelled) setMySub(j);
      } catch {
        /* non-fatal — page still works without it */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hasPortalToken]);

  async function subscribe(plan: Plan) {
    setBusyPlanId(plan.id);
    setError(null);
    setConfirmation(null);
    try {
      // Note: we do NOT send a patientId — the server resolves it from
      // the authenticated patient session. Sending one would be a
      // broken-access-control footgun (the server now ignores it for
      // patient callers regardless).
      const r = await portalOrStaffFetch(`${API}/vc/subscriptions/subscribe`, {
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

  // If the page was opened with `?portalToken=` (e.g. from a magic
  // link in an SMS/email), persist it and re-render under the patient
  // session. Done client-side rather than server-side so the staff
  // app's auth flow stays untouched.
  useEffect(() => {
    const t = params.get("portalToken");
    if (t && typeof window !== "undefined") {
      window.localStorage.setItem(PORTAL_TOKEN_KEY, t);
      const exp = params.get("portalTokenExp");
      if (exp) window.localStorage.setItem(PORTAL_TOKEN_EXP_KEY, exp);
      setHasPortalToken(true);
    }
    // The URL is read once on mount — `params` is intentionally not a
    // dependency since it's a fresh URLSearchParams object every render.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Render a lightweight phone-OTP login when the patient has no
  // portal session AND no staff session. Staff users on the same
  // route already get a Bearer header from `authFetch`; we detect
  // that by looking for the staff token in localStorage.
  const hasStaffToken =
    typeof window !== "undefined" &&
    !!window.localStorage.getItem("hims_access_token");
  if (!hasPortalToken && !hasStaffToken) {
    return (
      <PortalLoginPanel
        onSignedIn={() => setHasPortalToken(true)}
      />
    );
  }

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6" data-testid="vc-subscribe-page">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <CreditCard className="h-7 w-7 text-sky-600" />
          <div>
            <h1 className="text-2xl font-bold">Subscribe to a virtual consultation plan</h1>
            <p className="text-sm text-muted-foreground">
              Pick a plan to cover your virtual consultations for the cycle.
            </p>
          </div>
        </div>
        {hasPortalToken ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              clearPortalToken();
              setHasPortalToken(false);
            }}
            data-testid="btn-portal-signout"
          >
            Sign out
          </Button>
        ) : null}
      </div>

      {mySub?.subscribed ? (
        <Card className="border-sky-300 bg-sky-50/40" data-testid="my-subscription-card">
          <CardHeader>
            <CardTitle className="text-base">You're on {mySub.planName ?? "an active plan"}</CardTitle>
            <CardDescription>
              {mySub.consultationsRemaining == null
                ? "Unlimited visits this cycle."
                : `${mySub.consultationsRemaining} visits remaining`}
              {mySub.endDate ? ` • renews ${mySub.endDate.slice(0, 10)}` : ""}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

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

/**
 * Inline OTP-based login panel. Two-step:
 *   1. Submit phone (or email) + orgId → backend dispatches a 6-digit
 *      code via the public `portal/login/send` endpoint.
 *   2. Submit the code → backend mints a 1h portal JWT we stash in
 *      localStorage. The parent component re-renders against it.
 *
 * Both steps live on a public router gated only by an IP rate-limiter,
 * so we send the request unauthenticated. orgId is required because
 * patient phone numbers are NOT globally unique across orgs.
 */
function PortalLoginPanel({ onSignedIn }: { onSignedIn: () => void }) {
  const initialOrg =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("orgId") ?? ""
      : "";
  const [orgId, setOrgId] = useState<string>(initialOrg);
  const [phone, setPhone] = useState<string>("");
  const [code, setCode] = useState<string>("");
  const [step, setStep] = useState<"send" | "verify">("send");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [destinationMasked, setDestinationMasked] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`${API}/public/vc/portal/login/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId: Number(orgId), phone, channel: "sms" }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.code ?? `HTTP ${r.status}`);
      setDestinationMasked(j?.destinationMasked ?? null);
      setDevCode(j?.devCode ?? null);
      setStep("verify");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`${API}/public/vc/portal/login/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId: Number(orgId), phone, code }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.code ?? `HTTP ${r.status}`);
      if (typeof window !== "undefined") {
        window.localStorage.setItem(PORTAL_TOKEN_KEY, String(j.token));
        if (j.expiresAt) window.localStorage.setItem(PORTAL_TOKEN_EXP_KEY, String(j.expiresAt));
      }
      onSignedIn();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-md mx-auto p-6 space-y-4" data-testid="vc-portal-login">
      <div className="flex items-center gap-3">
        <LogIn className="h-7 w-7 text-sky-600" />
        <div>
          <h1 className="text-2xl font-bold">Sign in to manage your subscription</h1>
          <p className="text-sm text-muted-foreground">
            We'll text you a 6-digit code on the phone number on file at your clinic.
          </p>
        </div>
      </div>
      {error ? (
        <Card className="border-red-300 bg-red-50/40">
          <CardHeader>
            <CardTitle className="text-base text-red-700" data-testid="login-error">{error}</CardTitle>
          </CardHeader>
        </Card>
      ) : null}
      <Card>
        <CardContent className="space-y-3 pt-6">
          <div className="space-y-1">
            <Label htmlFor="login-org">Clinic ID</Label>
            <Input
              id="login-org"
              data-testid="login-org"
              value={orgId}
              onChange={(e) => setOrgId(e.target.value)}
              placeholder="e.g. 1"
              disabled={step === "verify" || busy}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="login-phone">Phone</Label>
            <Input
              id="login-phone"
              data-testid="login-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91…"
              disabled={step === "verify" || busy}
            />
          </div>
          {step === "verify" ? (
            <>
              {destinationMasked ? (
                <p className="text-xs text-muted-foreground">Code sent to {destinationMasked}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  If a matching record exists, a code was sent.
                </p>
              )}
              {devCode ? (
                <p className="text-xs text-muted-foreground" data-testid="login-dev-code">
                  Dev code: {devCode}
                </p>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor="login-code">6-digit code</Label>
                <Input
                  id="login-code"
                  data-testid="login-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  inputMode="numeric"
                  maxLength={6}
                  disabled={busy}
                />
              </div>
              <div className="flex items-center gap-2">
                <Button
                  onClick={() => void verify()}
                  disabled={busy || code.length !== 6 || !orgId || !phone}
                  data-testid="btn-login-verify"
                >
                  {busy ? "Verifying…" : "Verify & continue"}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setStep("send");
                    setCode("");
                  }}
                  disabled={busy}
                >
                  Back
                </Button>
              </div>
            </>
          ) : (
            <Button
              onClick={() => void send()}
              disabled={busy || !orgId || phone.length < 4}
              data-testid="btn-login-send"
            >
              {busy ? "Sending…" : "Send code"}
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
