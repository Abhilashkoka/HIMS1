import { useEffect, useRef, useState, useCallback } from "react";
import {
  classifyStatus,
  launchHostedCheckout,
  mountStripePaymentElement,
  openRazorpayCheckout,
  pollPaymentIntent,
  type CreateIntentResponse,
  type StripePaymentElementHandle,
} from "@/lib/payment-checkout";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export type CheckoutPhase = "idle" | "collecting" | "confirming" | "polling";

export interface PatientGatewayCheckoutProps {
  intent: CreateIntentResponse | null;
  onResolved: () => void;
  onDismiss: () => void;
  onRedirected?: (gateway: string) => void;
  onPhaseChange?: (phase: CheckoutPhase) => void;
  razorpayName?: string;
  razorpayDescription?: string;
  razorpayPrefill?: { name?: string; email?: string; contact?: string };
  stripeLabel?: string;
  formatAmount?: (amountMajorUnits: number) => string;
}

export function PatientGatewayCheckout(props: PatientGatewayCheckoutProps) {
  const {
    intent,
    stripeLabel,
    formatAmount = (v) =>
      `₹${v.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`,
  } = props;

  const onResolvedRef = useRef(props.onResolved);
  onResolvedRef.current = props.onResolved;
  const onDismissRef = useRef(props.onDismiss);
  onDismissRef.current = props.onDismiss;
  const onRedirectedRef = useRef(props.onRedirected);
  onRedirectedRef.current = props.onRedirected;
  const onPhaseChangeRef = useRef(props.onPhaseChange);
  onPhaseChangeRef.current = props.onPhaseChange;
  const razorpayNameRef = useRef(props.razorpayName);
  razorpayNameRef.current = props.razorpayName;
  const razorpayDescriptionRef = useRef(props.razorpayDescription);
  razorpayDescriptionRef.current = props.razorpayDescription;
  const razorpayPrefillRef = useRef(props.razorpayPrefill);
  razorpayPrefillRef.current = props.razorpayPrefill;

  const [phase, setPhaseState] = useState<CheckoutPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [stripeContainer, setStripeContainer] =
    useState<HTMLDivElement | null>(null);
  const stripeHandleRef = useRef<StripePaymentElementHandle | null>(null);
  const launchedIntentId = useRef<number | null>(null);

  const setPhase = useCallback((p: CheckoutPhase) => {
    setPhaseState(p);
    onPhaseChangeRef.current?.(p);
  }, []);

  useEffect(() => {
    return () => {
      onPhaseChangeRef.current?.("idle");
    };
  }, []);

  async function waitForIntentAndFinish(intentId: number, gateway: string) {
    setPhase("polling");
    try {
      const snapshot = await pollPaymentIntent(intentId, {
        intervalMs: 2_000,
        timeoutMs: 90_000,
      });
      const bucket = classifyStatus(snapshot.status);
      if (bucket === "succeeded") {
        setPhase("idle");
        setError(null);
        launchedIntentId.current = null;
        onResolvedRef.current();
      } else if (bucket === "failed") {
        setError(
          snapshot.failureReason ??
            `${gateway} reported the payment as ${snapshot.status}.`,
        );
        setPhase("collecting");
      } else {
        setError(
          "The gateway hasn't confirmed yet. Refresh in a minute and check the payment status.",
        );
        setPhase("collecting");
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(`Couldn't confirm with the gateway: ${msg}`);
      setPhase("collecting");
    }
  }

  // Open (or re-open) the Razorpay SDK modal for a given intent. Extracted
  // so both the initial launch and the user-triggered "Retry" reuse the
  // exact same intent — re-trying never creates a new server-side intent.
  // On decline/error we keep `launchedIntentId` pinned to this intent (so
  // the launch effect won't auto-relaunch) and drop the phase back to
  // "idle", which is what surfaces the Retry button.
  function launchRazorpay(i: CreateIntentResponse) {
    launchedIntentId.current = i.intentId;
    setError(null);
    setPhase("collecting");
    void openRazorpayCheckout(i, {
      name: razorpayNameRef.current,
      description: razorpayDescriptionRef.current,
      prefill: razorpayPrefillRef.current,
      onSuccess: () => {
        void waitForIntentAndFinish(i.intentId, "Razorpay");
      },
      onDismiss: () => {
        launchedIntentId.current = null;
        setPhase("idle");
        onDismissRef.current();
      },
      onError: (err) => {
        setError(
          err.description ?? err.code ?? "Razorpay declined the payment.",
        );
        // Keep `launchedIntentId` so a retry re-opens this same intent.
        setPhase("idle");
      },
    }).catch((err: Error) => {
      setError(err.message);
      // Keep `launchedIntentId` so a retry re-opens this same intent.
      setPhase("idle");
    });
  }

  useEffect(() => {
    if (!intent) {
      if (launchedIntentId.current !== null) {
        launchedIntentId.current = null;
        setPhase("idle");
        setError(null);
      }
      return;
    }

    if (launchedIntentId.current === intent.intentId) return;
    launchedIntentId.current = intent.intentId;
    setError(null);

    // Stripe needs an explicit "collecting" pre-set so its dialog (gated on
    // `phase !== "idle"`) opens before the Payment Element mounts. Razorpay
    // must NOT be pre-set here: `launchHostedCheckout` fires `onInlineMount`
    // synchronously on this same tick, and `launchRazorpay` sets "collecting"
    // itself — pre-setting it here too would emit a duplicate "collecting".
    if (intent.gateway === "stripe") {
      setPhase("collecting");
    }

    const launched = launchHostedCheckout(intent, {
      onInlineMount: (i) => {
        if (i.gateway === "razorpay") {
          launchRazorpay(i);
        }
      },
    });

    if (launched.kind === "redirected") {
      onRedirectedRef.current?.(intent.gateway);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent, setPhase]);

  useEffect(() => {
    if (!intent || intent.gateway !== "stripe" || !stripeContainer) return;

    let cancelled = false;
    let handle: StripePaymentElementHandle | null = null;
    mountStripePaymentElement(intent, { container: stripeContainer })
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
          setError(err.message);
        }
      });
    return () => {
      cancelled = true;
      handle?.unmount();
      stripeHandleRef.current = null;
    };
  }, [intent, stripeContainer]);

  async function confirmStripePayment() {
    const handle = stripeHandleRef.current;
    if (!handle || !intent) return;
    setError(null);
    setPhase("confirming");
    try {
      await handle.confirm();
      await waitForIntentAndFinish(intent.intentId, "Stripe");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setPhase("collecting");
    }
  }

  function dismissStripeDialog() {
    stripeHandleRef.current?.unmount();
    stripeHandleRef.current = null;
    launchedIntentId.current = null;
    setPhase("idle");
    setError(null);
    onDismissRef.current();
  }

  // Re-open the Razorpay modal for the SAME intent after a decline/error.
  // No new server-side intent is created — we just relaunch the SDK.
  function retryRazorpay() {
    if (!intent || intent.gateway !== "razorpay") return;
    launchRazorpay(intent);
  }

  const isStripeOpen =
    !!intent && intent.gateway === "stripe" && phase !== "idle";

  // A Razorpay attempt declined/errored out and the modal has closed; the
  // intent is still valid, so offer to re-open it rather than forcing a
  // brand-new intent.
  const canRetryRazorpay =
    !!error &&
    !!intent &&
    intent.gateway === "razorpay" &&
    phase === "idle";

  return (
    <>
      {error && (
        <div className="rounded border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive flex items-center justify-between gap-2">
          <span>{error}</span>
          {canRetryRazorpay && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0"
              onClick={retryRazorpay}
              data-testid="razorpay-retry"
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {phase === "polling" && intent?.gateway === "razorpay" && (
        <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">
          Waiting for Razorpay to confirm the payment…
        </div>
      )}

      <Dialog
        open={isStripeOpen}
        onOpenChange={(v) => {
          if (!v && phase !== "polling") dismissStripeDialog();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Stripe checkout</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">
              {stripeLabel ||
                (intent
                  ? `Paying ${formatAmount((intent.amount ?? 0) / 100)}`
                  : "Loading payment form…")}
            </div>
            <div
              ref={setStripeContainer}
              className="min-h-[180px]"
              data-testid="stripe-element-mount"
            />
            {error && (
              <div className="rounded border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                {error}
              </div>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="flex-1"
                disabled={phase === "polling" || phase === "confirming"}
                onClick={dismissStripeDialog}
              >
                Cancel
              </Button>
              <Button
                className="flex-1"
                disabled={phase === "confirming" || phase === "polling"}
                onClick={() => void confirmStripePayment()}
              >
                {phase === "confirming"
                  ? "Submitting…"
                  : phase === "polling"
                    ? "Confirming…"
                    : error
                      ? `Retry ${intent ? formatAmount((intent.amount ?? 0) / 100) : ""}`
                      : `Pay ${intent ? formatAmount((intent.amount ?? 0) / 100) : ""}`}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
