import { useEffect, useState } from "react";
import { Link } from "wouter";
import { CheckCircle2, XCircle, Loader2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  classifyStatus,
  pollPaymentIntent,
  reconcilePaymentIntent,
  type PaymentIntentSnapshot,
} from "@/lib/payment-checkout";

/**
 * Landing page that PayU and PhonePe redirect the browser to after
 * hosted checkout. It reads the intent id from the URL (the gateway
 * preserves the `?intent=N` query the server stamped into surl/furl
 * /redirectUrl), then polls `GET /api/payments/intents/:id` until the
 * intent reaches a terminal state.
 *
 * `expected` lets the route distinguish the success path (where we expect
 * a captured/succeeded outcome) from the failure path (where the user
 * cancelled or the gateway reported a failure). When the polled status
 * eventually contradicts the URL bucket — e.g. the user landed on the
 * success page but the webhook says `failed` — we show the truthful
 * outcome rather than the URL hint, because the polled intent is the
 * source of truth.
 */
export default function PaymentReturn({ expected }: { expected: "success" | "failure" }) {
  const [intentId, setIntentId] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<PaymentIntentSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stillPolling, setStillPolling] = useState(true);
  // Bumping `pollAttempt` re-runs the polling effect — that's how the
  // "Check again" retry button kicks off a fresh poll + reconcile cycle
  // without remounting the component (which would lose the `intentId`
  // we already parsed from the URL).
  const [pollAttempt, setPollAttempt] = useState(0);
  // Distinct from the generic `error`: when the deadline elapsed and
  // the gateway still says pending, we want a different (calmer) UI
  // than a hard error. `deadlineHit` flips to true once a poll cycle
  // returns without a terminal status.
  const [deadlineHit, setDeadlineHit] = useState(false);
  // While the user is hitting "Check again" we drive a one-shot
  // reconcile call rather than a fresh poll loop — much faster
  // feedback (one HTTP round-trip vs up to 90s of polling).
  const [reconciling, setReconciling] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("intent");
    const id = raw && /^\d+$/.test(raw) ? Number(raw) : null;
    if (!id) {
      setError("Missing or invalid intent id in URL.");
      setStillPolling(false);
      return;
    }
    setIntentId(id);
    setError(null);
    setDeadlineHit(false);
    setStillPolling(true);

    // AbortController unmounts cleanly cancel the polling loop; React 18
    // strict-mode double-mount in dev would otherwise leave a phantom
    // poller running.
    const ctl = new AbortController();
    pollPaymentIntent(id, {
      signal: ctl.signal,
      onUpdate: (s) => setSnapshot(s),
    })
      .then((s) => {
        setSnapshot(s);
        setStillPolling(false);
        // pollPaymentIntent now performs the deadline-reconcile
        // internally — if it returns a non-terminal snapshot we know
        // the gateway said "still pending" and the UI should show the
        // retry surface instead of spinning forever.
        if (classifyStatus(s.status) === "pending") {
          setDeadlineHit(true);
        }
      })
      .catch((e: unknown) => {
        if ((e as Error)?.name === "AbortError") return;
        setError(e instanceof Error ? e.message : String(e));
        setStillPolling(false);
      });

    return () => ctl.abort();
    // pollAttempt drives the retry — every increment re-runs polling
    // for the same intent id we already have.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollAttempt]);

  const bucket = snapshot ? classifyStatus(snapshot.status) : null;
  // Trust the polled status when present; otherwise fall back to the
  // route hint while the first poll is in flight.
  const outcome = bucket ?? (expected === "success" ? "pending" : "failed");

  // "Still pending" is a distinct UI state from "currently polling":
  // we've finished a polling cycle (or a manual reconcile) and the
  // gateway has confirmed the payment really hasn't resolved yet.
  const stillPending = outcome === "pending" && deadlineHit && !stillPolling;

  async function handleRetry() {
    if (intentId == null || reconciling) return;
    setReconciling(true);
    setError(null);
    try {
      // One-shot reconcile: cheaper than restarting a 90s poll loop,
      // and since reconcile is idempotent server-side this is safe to
      // tap repeatedly.
      const s = await reconcilePaymentIntent(intentId);
      setSnapshot(s);
      const next = classifyStatus(s.status);
      if (next !== "pending") {
        // Terminal — clear the still-pending banner, the regular
        // success/failure UI takes over.
        setDeadlineHit(false);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReconciling(false);
    }
  }

  function handleResumePolling() {
    // Bump the attempt counter to re-trigger the polling effect.
    setPollAttempt((n) => n + 1);
  }

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4">
      <Card className="max-w-md w-full">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {outcome === "succeeded" ? (
              <>
                <CheckCircle2 className="h-5 w-5 text-green-600" /> Payment received
              </>
            ) : outcome === "failed" ? (
              <>
                <XCircle className="h-5 w-5 text-red-600" /> Payment did not complete
              </>
            ) : stillPending ? (
              <>
                <AlertCircle className="h-5 w-5 text-amber-600" /> Payment still pending
              </>
            ) : (
              <>
                <Loader2 className="h-5 w-5 animate-spin" /> Confirming with the gateway…
              </>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {error ? (
            <div className="flex items-start gap-2 rounded border border-destructive/40 bg-destructive/5 p-3 text-destructive">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          {intentId != null ? (
            <div className="rounded bg-muted/50 p-3 text-xs space-y-1 font-mono">
              <div>Intent #{intentId}</div>
              {snapshot ? (
                <>
                  <div>Status: {snapshot.status}</div>
                  <div>
                    Amount: {snapshot.amount} {snapshot.currency}
                  </div>
                  <div>Gateway: {snapshot.gateway}</div>
                  {snapshot.failureReason ? (
                    <div className="text-red-600 break-all">
                      Reason: {snapshot.failureReason}
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}

          {stillPending ? (
            // The gateway has confirmed (via the just-now reconcile call
            // baked into pollPaymentIntent) that this payment is genuinely
            // unresolved at their end. Most often the user closed the
            // hosted checkout window before completing, or the bank's OTP
            // step is still outstanding. We tell them what we know rather
            // than what we'd like to know.
            <div className="space-y-2">
              <p className="text-muted-foreground">
                We checked with the gateway and the payment hasn't been
                confirmed yet. This can happen when the bank takes a few
                extra minutes to authorise, or if the checkout window was
                closed before completion.
              </p>
              <p className="text-muted-foreground">
                <strong>No charge has been finalised.</strong> If money was
                deducted from your account, it will be auto-reversed within
                a few business days. You can also tap "Check again" to
                re-query the gateway.
              </p>
              <p className="text-muted-foreground text-sm">
                It's safe to close this page — our system will keep
                checking with the gateway in the background. Once the
                bank confirms the outcome, we'll send you a notification
                via SMS or email so you don't have to wait here. The
                payment will also appear in your billing history.
              </p>
            </div>
          ) : outcome === "pending" ? (
            <p className="text-muted-foreground">
              Hold tight — the gateway sometimes takes a few seconds to
              confirm. We'll update this page automatically.
            </p>
          ) : outcome === "succeeded" ? (
            <p className="text-muted-foreground">
              Your payment has been confirmed. You can close this tab or
              return to billing.
            </p>
          ) : (
            <p className="text-muted-foreground">
              The payment didn't go through. No charge has been made — you
              can retry from the billing screen.
            </p>
          )}

          {stillPending ? (
            <div className="flex gap-2">
              <Button
                onClick={handleRetry}
                disabled={reconciling}
                className="flex-1"
              >
                {reconciling ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Checking…
                  </>
                ) : (
                  "Check again"
                )}
              </Button>
              <Button
                variant="outline"
                onClick={handleResumePolling}
                disabled={reconciling}
                className="flex-1"
              >
                Keep waiting
              </Button>
            </div>
          ) : null}

          <div className="flex gap-2">
            <Button asChild variant="outline" className="flex-1">
              <Link href="/ipd/advance-deposits">Back to deposits</Link>
            </Button>
            <Button asChild className="flex-1">
              <Link href="/billing">Back to billing</Link>
            </Button>
          </div>

          {stillPolling && intentId != null && !error ? (
            <p className="text-xs text-muted-foreground">
              Still checking… (this stops automatically when the gateway
              responds)
            </p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
