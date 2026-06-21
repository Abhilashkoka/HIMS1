/**
 * Cancel-and-retry intent reuse — client mutation path.
 *
 * When a staff member starts an online (gateway) advance payment, the
 * "Pay online" button fires `onlinePayMutation`. That mutation MUST first
 * look up an existing actionable intent via `findActiveIntent` for the
 * (linkedEntityType, linkedEntityId, amount) tuple and, when one exists,
 * reuse it instead of calling `createPaymentIntent` — otherwise every
 * retry mints a fresh gateway order and orphans the previous one.
 *
 * These tests render the real Bed Blocking tab and drive the actual Pay
 * dialog so the assertions pin the component's mutation behaviour, not a
 * reimplementation of it. `findActiveIntent` / `createPaymentIntent` are
 * spied so we can assert call order and counts across both branches:
 *   - active intent found  → reuse it, never create
 *   - no active intent     → fall back to create
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Radix Select/Dialog touch Pointer Events + scrollIntoView that jsdom
// doesn't ship; polyfill the handful of methods they call.
beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  if (typeof proto.hasPointerCapture !== "function") proto.hasPointerCapture = () => false;
  if (typeof proto.releasePointerCapture !== "function") proto.releasePointerCapture = () => undefined;
  if (typeof proto.setPointerCapture !== "function") proto.setPointerCapture = () => undefined;
  if (typeof proto.scrollIntoView !== "function") proto.scrollIntoView = () => undefined;
});

const findActiveIntentMock = vi.fn();
const createPaymentIntentMock = vi.fn();

vi.mock("@/lib/payment-checkout", () => ({
  findActiveIntent: (...args: unknown[]) => findActiveIntentMock(...args),
  createPaymentIntent: (...args: unknown[]) => createPaymentIntentMock(...args),
}));

// The gateway checkout widget needs Stripe/Razorpay SDKs — stub it out;
// these tests only care about the mutation that *produces* the intent.
vi.mock("@/components/PatientGatewayCheckout", () => ({
  PatientGatewayCheckout: () => null,
}));

// Generated API-client hooks used for the create dialog's dropdowns;
// irrelevant to the pay flow, so hand back empty lists.
vi.mock("@workspace/api-client-react", () => ({
  useListBeds: () => ({ data: [] }),
  useListPatients: () => ({ data: [] }),
}));

// authFetch wraps fetch with auth headers; delegate to the global fetch
// stub so the bed-blocking list resolves.
vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
}));

// The Bed Blocking tab mounts IpdPhysioPanel, which reads `hasRole` from the
// auth context; this test wraps only QueryClientProvider, so stub the hook
// to avoid needing an AuthProvider.
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: () => false }),
}));

import IpdAdvanceDeposits from "../IpdAdvanceDeposits";

const PENDING_REQUEST = {
  id: 4242,
  patient_id: 88,
  bed_id: 5,
  admission_type: "general",
  cost_estimate: "20000",
  advance_required: "5000",
  advance_collected: null,
  status: "PENDING_PAYMENT",
  expires_at: null,
  patient_name: "Asha Rao",
  patient_mrn: "MRN-001",
  bed_number: "B-12",
  ward_name: "General Ward",
  created_at: "2026-01-01T00:00:00Z",
  notes: null,
  expected_admission_date: null,
};

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/ipd/bed-blocking")) {
        return new Response(JSON.stringify([PENDING_REQUEST]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
}

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <IpdAdvanceDeposits />
    </QueryClientProvider>,
  );
}

/** Drive the UI up to (and including) clicking the "Pay … online" button. */
async function openOnlinePayAndSubmit(user: ReturnType<typeof userEvent.setup>) {
  // Default tab is the Deposit Dashboard — switch to Bed Blocking.
  await user.click(await screen.findByRole("tab", { name: /Bed Blocking/i }));

  // Row Pay button opens the advance dialog.
  await user.click(await screen.findByRole("button", { name: /^Pay$/ }));

  // Switch payment mode to the gateway ("online") option.
  await user.click(await screen.findByRole("combobox"));
  await user.click(await screen.findByRole("option", { name: /Online \(Gateway\)/i }));

  // The online pay button only renders once the mode is "online".
  const onlineBtn = await screen.findByRole("button", { name: /Pay .* online/i });
  await user.click(onlineBtn);
}

beforeEach(() => {
  findActiveIntentMock.mockReset();
  createPaymentIntentMock.mockReset();
  stubFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("onlinePayMutation — cancel-and-retry intent reuse", () => {
  it("reuses an existing active intent and does NOT create a new one", async () => {
    findActiveIntentMock.mockResolvedValue({
      intentId: 999,
      gateway: "stripe",
      gatewayOrderId: "pi_existing",
      publicKeyId: "pk_test",
      amount: 500000,
      currency: "INR",
      status: "requires_action",
      extra: {},
    });

    const user = userEvent.setup();
    renderPage();
    await openOnlinePayAndSubmit(user);

    await waitFor(() => expect(findActiveIntentMock).toHaveBeenCalledTimes(1));

    // Looked up by the exact (type, id, amount-in-minor-units) tuple.
    expect(findActiveIntentMock).toHaveBeenCalledWith({
      linkedEntityType: "ipd_advance",
      linkedEntityId: PENDING_REQUEST.id,
      amount: 500000,
    });
    // The whole point: no fresh order is minted when reuse succeeds.
    expect(createPaymentIntentMock).not.toHaveBeenCalled();
  });

  it("falls back to creating an intent when no active intent exists", async () => {
    findActiveIntentMock.mockResolvedValue(null);
    createPaymentIntentMock.mockResolvedValue({
      intentId: 1000,
      gateway: "stripe",
      gatewayOrderId: "pi_new",
      publicKeyId: "pk_test",
      amount: 500000,
      currency: "INR",
      status: "requires_action",
      extra: {},
    });

    const user = userEvent.setup();
    renderPage();
    await openOnlinePayAndSubmit(user);

    await waitFor(() => expect(createPaymentIntentMock).toHaveBeenCalledTimes(1));

    // Lookup still happens first — reuse is always attempted before create.
    expect(findActiveIntentMock).toHaveBeenCalledTimes(1);
    const findOrder = findActiveIntentMock.mock.invocationCallOrder[0];
    const createOrder = createPaymentIntentMock.mock.invocationCallOrder[0];
    expect(findOrder).toBeLessThan(createOrder);

    expect(createPaymentIntentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 500000,
        currency: "INR",
        linkedEntity: { type: "ipd_advance", id: PENDING_REQUEST.id },
      }),
    );
  });
});
