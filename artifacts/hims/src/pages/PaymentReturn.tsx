import { useEffect, useState } from "react";
import { Link } from "wouter";
import { CheckCircle2, XCircle, Loader2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  classifyStatus,
  pollPaymentIntent,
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
      })
      .catch((e: unknown) => {
        if ((e as Error)?.name === "AbortError") return;
        setError(e instanceof Error ? e.message : String(e));
        setStillPolling(false);
      });

    return () => ctl.abort();
  }, []);

  const bucket = snapshot ? classifyStatus(snapshot.status) : null;
  // Trust the polled status when present; otherwise fall back to the
  // route hint while the first poll is in flight.
  const outcome = bucket ?? (expected === "success" ? "pending" : "failed");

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

          {outcome === "pending" ? (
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
