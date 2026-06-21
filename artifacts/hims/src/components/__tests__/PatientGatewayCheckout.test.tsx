import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from "@testing-library/react";
import type {
  CreateIntentResponse,
  PaymentGateway,
  PaymentIntentSnapshot,
  StripePaymentElementHandle,
  RazorpayLaunchOptions,
} from "@/lib/payment-checkout";

// The component drives the whole inline-checkout state machine on top of
// the pure DOM helpers in `@/lib/payment-checkout`. We fully mock that
// module so we can assert phase transitions and callback wiring without
// loading the real Razorpay/Stripe SDKs.
const checkoutMock = vi.hoisted(() => ({
  classifyStatus: vi.fn(),
  launchHostedCheckout: vi.fn(),
  mountStripePaymentElement: vi.fn(),
  openRazorpayCheckout: vi.fn(),
  pollPaymentIntent: vi.fn(),
}));

vi.mock("@/lib/payment-checkout", () => checkoutMock);

import {
  PatientGatewayCheckout,
  type PatientGatewayCheckoutProps,
} from "../PatientGatewayCheckout";

// ---------------------------------------------------------------------------
// Test fixtures / helpers
// ---------------------------------------------------------------------------

function makeIntent(
  gateway: PaymentGateway,
  overrides: Partial<CreateIntentResponse> = {},
): CreateIntentResponse {
  return {
    intentId: 101,
    gateway,
    gatewayOrderId: "order_test",
    publicKeyId: "key_test",
    amount: 50000, // minor units → ₹500.00
    currency: "INR",
    status: "created",
    ...overrides,
  };
}

function snapshot(
  status: string,
  overrides: Partial<PaymentIntentSnapshot> = {},
): PaymentIntentSnapshot {
  return {
    id: 101,
    status,
    amount: 50000,
    currency: "INR",
    gateway: "razorpay",
    gatewayOrderId: "order_test",
    ...overrides,
  };
}

// The opts the component passes into `openRazorpayCheckout` — captured so
// the test can drive Razorpay's onSuccess/onDismiss/onError callbacks.
let lastRazorpayOpts: RazorpayLaunchOptions | undefined;
// The handle returned from `mountStripePaymentElement`, so the test can
// assert confirm()/unmount() wiring.
let lastStripeHandle: StripePaymentElementHandle | undefined;

function baseProps(
  overrides: Partial<PatientGatewayCheckoutProps> = {},
): PatientGatewayCheckoutProps {
  return {
    intent: null,
    onResolved: vi.fn(),
    onDismiss: vi.fn(),
    onRedirected: vi.fn(),
    onPhaseChange: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  lastRazorpayOpts = undefined;
  lastStripeHandle = undefined;

  checkoutMock.classifyStatus.mockReset();
  checkoutMock.launchHostedCheckout.mockReset();
  checkoutMock.mountStripePaymentElement.mockReset();
  checkoutMock.openRazorpayCheckout.mockReset();
  checkoutMock.pollPaymentIntent.mockReset();

  // Faithful re-implementation of the real classifier.
  checkoutMock.classifyStatus.mockImplementation((status: string) => {
    if (status === "succeeded" || status === "captured") return "succeeded";
    if (status === "failed" || status === "cancelled" || status === "expired")
      return "failed";
    return "pending";
  });

  // Razorpay/Stripe → inline (fire onInlineMount); PayU/PhonePe → redirected.
  checkoutMock.launchHostedCheckout.mockImplementation(
    (
      intent: CreateIntentResponse,
      opts?: { onInlineMount?: (i: CreateIntentResponse) => void },
    ) => {
      if (intent.gateway === "razorpay" || intent.gateway === "stripe") {
        opts?.onInlineMount?.(intent);
        return { kind: "inline" as const };
      }
      return { kind: "redirected" as const };
    },
  );

  checkoutMock.openRazorpayCheckout.mockImplementation(
    (_intent: CreateIntentResponse, opts: RazorpayLaunchOptions) => {
      lastRazorpayOpts = opts;
      return Promise.resolve();
    },
  );

  checkoutMock.mountStripePaymentElement.mockImplementation(() => {
    lastStripeHandle = {
      confirm: vi.fn().mockResolvedValue(undefined),
      unmount: vi.fn(),
    };
    return Promise.resolve(lastStripeHandle);
  });

  checkoutMock.pollPaymentIntent.mockResolvedValue(snapshot("succeeded"));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function phases(spy: PatientGatewayCheckoutProps["onPhaseChange"]) {
  return (spy as ReturnType<typeof vi.fn>).mock.calls.map(
    (c: unknown[]) => c[0],
  );
}

// ---------------------------------------------------------------------------
// Razorpay flow
// ---------------------------------------------------------------------------

describe("<PatientGatewayCheckout /> Razorpay flow", () => {
  it("transitions idle → collecting and opens the Razorpay modal when a razorpay intent arrives", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    expect(checkoutMock.openRazorpayCheckout).not.toHaveBeenCalled();

    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("razorpay")} />);

    await waitFor(() =>
      expect(checkoutMock.openRazorpayCheckout).toHaveBeenCalledTimes(1),
    );
    expect(phases(props.onPhaseChange)).toContain("collecting");
    expect(checkoutMock.launchHostedCheckout).toHaveBeenCalledTimes(1);
  });

  it("onSuccess drives collecting → polling → idle and calls onResolved", async () => {
    checkoutMock.pollPaymentIntent.mockResolvedValue(snapshot("captured"));
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("razorpay")} />);

    await waitFor(() => expect(lastRazorpayOpts).toBeDefined());

    await act(async () => {
      lastRazorpayOpts!.onSuccess?.({
        razorpay_payment_id: "pay_1",
        razorpay_order_id: "order_test",
        razorpay_signature: "sig",
      });
    });

    await waitFor(() => expect(props.onResolved).toHaveBeenCalledTimes(1));
    const reported = phases(props.onPhaseChange);
    expect(reported).toEqual(["collecting", "polling", "idle"]);
  });

  it("onDismiss resets to idle and calls the parent onDismiss", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("razorpay")} />);
    await waitFor(() => expect(lastRazorpayOpts).toBeDefined());

    await act(async () => {
      lastRazorpayOpts!.onDismiss?.();
    });

    expect(props.onDismiss).toHaveBeenCalledTimes(1);
    expect(checkoutMock.pollPaymentIntent).not.toHaveBeenCalled();
    expect(phases(props.onPhaseChange)).toEqual(["collecting", "idle"]);
  });

  it("onError surfaces the gateway error banner and returns to idle", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("razorpay")} />);
    await waitFor(() => expect(lastRazorpayOpts).toBeDefined());

    await act(async () => {
      lastRazorpayOpts!.onError?.({ description: "Card declined by bank" });
    });

    expect(await screen.findByText("Card declined by bank")).toBeInTheDocument();
    expect(phases(props.onPhaseChange)).toEqual(["collecting", "idle"]);
  });

  it("shows the 'waiting for Razorpay' notice while polling", async () => {
    // Keep polling pending so the notice stays visible long enough to assert.
    let resolvePoll: (s: PaymentIntentSnapshot) => void;
    checkoutMock.pollPaymentIntent.mockReturnValue(
      new Promise<PaymentIntentSnapshot>((r) => {
        resolvePoll = r;
      }),
    );
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("razorpay")} />);
    await waitFor(() => expect(lastRazorpayOpts).toBeDefined());

    await act(async () => {
      lastRazorpayOpts!.onSuccess?.({
        razorpay_payment_id: "pay_1",
        razorpay_order_id: "order_test",
        razorpay_signature: "sig",
      });
    });

    expect(
      await screen.findByText(/Waiting for Razorpay to confirm/i),
    ).toBeInTheDocument();

    await act(async () => {
      resolvePoll!(snapshot("succeeded"));
    });
    await waitFor(() => expect(props.onResolved).toHaveBeenCalled());
  });

  it("surfaces an error when openRazorpayCheckout itself rejects", async () => {
    checkoutMock.openRazorpayCheckout.mockRejectedValue(
      new Error("Razorpay SDK failed to load"),
    );
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("razorpay")} />);

    expect(
      await screen.findByText("Razorpay SDK failed to load"),
    ).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Polling resolution paths
// ---------------------------------------------------------------------------

describe("<PatientGatewayCheckout /> polling resolution", () => {
  async function driveRazorpaySuccess(props: PatientGatewayCheckoutProps) {
    const utils = render(<PatientGatewayCheckout {...props} />);
    utils.rerender(
      <PatientGatewayCheckout {...props} intent={makeIntent("razorpay")} />,
    );
    await waitFor(() => expect(lastRazorpayOpts).toBeDefined());
    await act(async () => {
      lastRazorpayOpts!.onSuccess?.({
        razorpay_payment_id: "pay_1",
        razorpay_order_id: "order_test",
        razorpay_signature: "sig",
      });
    });
    return utils;
  }

  it("succeeded → onResolved, no error, phase idle", async () => {
    checkoutMock.pollPaymentIntent.mockResolvedValue(snapshot("succeeded"));
    const props = baseProps();
    await driveRazorpaySuccess(props);
    await waitFor(() => expect(props.onResolved).toHaveBeenCalledTimes(1));
    expect(phases(props.onPhaseChange).at(-1)).toBe("idle");
  });

  it("failed → shows the failure reason and returns to collecting (no onResolved)", async () => {
    checkoutMock.pollPaymentIntent.mockResolvedValue(
      snapshot("failed", { failureReason: "Insufficient funds" }),
    );
    const props = baseProps();
    await driveRazorpaySuccess(props);

    expect(await screen.findByText("Insufficient funds")).toBeInTheDocument();
    expect(props.onResolved).not.toHaveBeenCalled();
    expect(phases(props.onPhaseChange).at(-1)).toBe("collecting");
  });

  it("pending → shows the 'not confirmed yet' guidance and returns to collecting", async () => {
    checkoutMock.pollPaymentIntent.mockResolvedValue(snapshot("requires_action"));
    const props = baseProps();
    await driveRazorpaySuccess(props);

    expect(
      await screen.findByText(/hasn't confirmed yet/i),
    ).toBeInTheDocument();
    expect(props.onResolved).not.toHaveBeenCalled();
    expect(phases(props.onPhaseChange).at(-1)).toBe("collecting");
  });

  it("polling rejection → shows the confirm error and returns to collecting", async () => {
    checkoutMock.pollPaymentIntent.mockRejectedValue(new Error("network down"));
    const props = baseProps();
    await driveRazorpaySuccess(props);

    expect(
      await screen.findByText(/Couldn't confirm with the gateway: network down/i),
    ).toBeInTheDocument();
    expect(phases(props.onPhaseChange).at(-1)).toBe("collecting");
  });
});

// ---------------------------------------------------------------------------
// Stripe flow
// ---------------------------------------------------------------------------

describe("<PatientGatewayCheckout /> Stripe flow", () => {
  it("opens the Stripe dialog and mounts the Payment Element", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("stripe")} />);

    expect(await screen.findByText("Stripe checkout")).toBeInTheDocument();
    await waitFor(() =>
      expect(checkoutMock.mountStripePaymentElement).toHaveBeenCalledTimes(1),
    );
    expect(phases(props.onPhaseChange)).toContain("collecting");
  });

  it("Pay button drives collecting → confirming → polling → idle and calls onResolved", async () => {
    checkoutMock.pollPaymentIntent.mockResolvedValue(snapshot("succeeded"));
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("stripe")} />);
    await waitFor(() => expect(lastStripeHandle).toBeDefined());

    const payButton = await screen.findByRole("button", { name: /^Pay/ });
    await act(async () => {
      fireEvent.click(payButton);
    });

    await waitFor(() => expect(props.onResolved).toHaveBeenCalledTimes(1));
    expect(lastStripeHandle!.confirm).toHaveBeenCalledTimes(1);
    const reported = phases(props.onPhaseChange);
    expect(reported).toEqual(["collecting", "confirming", "polling", "idle"]);
  });

  it("a failing confirm() shows the error and returns to collecting", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("stripe")} />);
    await waitFor(() => expect(lastStripeHandle).toBeDefined());
    (lastStripeHandle!.confirm as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("Your card was declined."),
    );

    const payButton = await screen.findByRole("button", { name: /^Pay/ });
    await act(async () => {
      fireEvent.click(payButton);
    });

    expect(
      (await screen.findAllByText("Your card was declined.")).length,
    ).toBeGreaterThan(0);
    expect(checkoutMock.pollPaymentIntent).not.toHaveBeenCalled();
    expect(phases(props.onPhaseChange).at(-1)).toBe("collecting");
  });

  it("Cancel button unmounts the Element, returns to idle and calls onDismiss", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("stripe")} />);
    await waitFor(() => expect(lastStripeHandle).toBeDefined());
    const handle = lastStripeHandle!;

    const cancelButton = await screen.findByRole("button", { name: "Cancel" });
    await act(async () => {
      fireEvent.click(cancelButton);
    });

    expect(handle.unmount).toHaveBeenCalled();
    expect(props.onDismiss).toHaveBeenCalledTimes(1);
    expect(phases(props.onPhaseChange).at(-1)).toBe("idle");
  });

  it("clearing the intent tears down the mounted Stripe Element", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("stripe")} />);
    await waitFor(() => expect(lastStripeHandle).toBeDefined());
    const handle = lastStripeHandle!;

    await act(async () => {
      rerender(<PatientGatewayCheckout {...props} intent={null} />);
    });

    expect(handle.unmount).toHaveBeenCalled();
    expect(phases(props.onPhaseChange).at(-1)).toBe("idle");
  });

  it("surfaces a mount failure as an error", async () => {
    checkoutMock.mountStripePaymentElement.mockRejectedValue(
      new Error("Stripe.js blocked"),
    );
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("stripe")} />);

    expect(
      (await screen.findAllByText("Stripe.js blocked")).length,
    ).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Redirected gateways (PayU / PhonePe)
// ---------------------------------------------------------------------------

describe("<PatientGatewayCheckout /> redirected gateways", () => {
  it("fires onRedirected('payu') for a PayU intent and does not open an inline widget", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("payu")} />);

    await waitFor(() =>
      expect(props.onRedirected).toHaveBeenCalledWith("payu"),
    );
    expect(checkoutMock.openRazorpayCheckout).not.toHaveBeenCalled();
    expect(checkoutMock.mountStripePaymentElement).not.toHaveBeenCalled();
    expect(screen.queryByText("Stripe checkout")).not.toBeInTheDocument();
  });

  it("fires onRedirected('phonepe') for a PhonePe intent", async () => {
    const props = baseProps();
    const { rerender } = render(<PatientGatewayCheckout {...props} />);
    rerender(<PatientGatewayCheckout {...props} intent={makeIntent("phonepe")} />);

    await waitFor(() =>
      expect(props.onRedirected).toHaveBeenCalledWith("phonepe"),
    );
  });
});

// ---------------------------------------------------------------------------
// Phase reporting lifecycle
// ---------------------------------------------------------------------------

describe("<PatientGatewayCheckout /> onPhaseChange lifecycle", () => {
  it("reports 'idle' to the parent when the component unmounts", async () => {
    const props = baseProps();
    const { unmount } = render(<PatientGatewayCheckout {...props} />);
    (props.onPhaseChange as ReturnType<typeof vi.fn>).mockClear();

    unmount();

    expect(props.onPhaseChange).toHaveBeenCalledWith("idle");
  });

  it("does not relaunch the same intent on re-render", async () => {
    const props = baseProps();
    const intent = makeIntent("razorpay");
    const { rerender } = render(
      <PatientGatewayCheckout {...props} intent={intent} />,
    );
    await waitFor(() =>
      expect(checkoutMock.openRazorpayCheckout).toHaveBeenCalledTimes(1),
    );

    // Re-render with the *same* intent object reference.
    rerender(<PatientGatewayCheckout {...props} intent={intent} />);
    rerender(<PatientGatewayCheckout {...props} intent={intent} />);

    expect(checkoutMock.openRazorpayCheckout).toHaveBeenCalledTimes(1);
    expect(checkoutMock.launchHostedCheckout).toHaveBeenCalledTimes(1);
  });
});
