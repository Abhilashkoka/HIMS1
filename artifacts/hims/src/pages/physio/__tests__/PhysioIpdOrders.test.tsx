import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1083 — lock down the Phase 11 IPD Rehab Orders page so the
// API contract for advance-phase, sign-off and surgeon-alert payloads
// stays correct, and the AI compose path stamps aiGenerated +
// aiModelUsed onto the alert body.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: () => true }),
}));

const setLocationSpy = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useLocation: () => ["/physio/ipd-orders", setLocationSpy],
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

vi.mock("../components/AiInsightCard", () => ({
  AiInsightCard: ({ content }: { content: React.ReactNode }) => (
    <div data-testid="ai-insight-card">{content}</div>
  ),
}));

vi.mock("@/components/physio/ProtocolPhaseTracker", () => ({
  ProtocolPhaseTracker: () => <div data-testid="stub-phase-tracker" />,
}));

const { api } = vi.hoisted(() => ({
  api: {
    listIpdOrders: vi.fn(),
    getIpdOrder: vi.fn(),
    advanceIpdOrderPhase: vi.fn(),
    signOffIpdOrderPhase: vi.fn(),
    createIpdOrderAlert: vi.fn(),
    ai: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: api,
}));

import PhysioIpdOrders from "../PhysioIpdOrders";

const ORDER_ID = 42;
const PATIENT_ID = 7;

const ORDER_PHASE_PHYSIO = {
  id: ORDER_ID,
  orgId: 1,
  ipdAdmissionId: 1001,
  patientId: PATIENT_ID,
  physioReferralId: null,
  protocolId: 5,
  surgeryType: "TKR",
  surgeryDate: "2026-04-20",
  postOpDay: 3,
  weightBearingStatus: "FWB",
  orderStatus: "active",
  phaseAdvancementAuth: "physio" as const,
  currentPhaseNumber: 1,
  pendingPhaseNumber: null,
  pendingPhaseRequestedAt: null,
  pendingPhaseRequestedBy: null,
  lastPhaseAdvancedAt: null,
};

const ORDER_PHASE_PENDING = {
  ...ORDER_PHASE_PHYSIO,
  phaseAdvancementAuth: "surgeon_approval" as const,
  pendingPhaseNumber: 2,
  pendingPhaseRequestedAt: "2026-04-23T09:00:00.000Z",
  pendingPhaseRequestedBy: 99,
};

const PHASES = [
  { id: 1, protocolId: 5, phaseNumber: 1, phaseName: "Acute", progressionCriteria: ["Pain < 5"] },
  { id: 2, protocolId: 5, phaseNumber: 2, phaseName: "Subacute", progressionCriteria: ["ROM 0-90"] },
  { id: 3, protocolId: 5, phaseNumber: 3, phaseName: "Strengthening", progressionCriteria: [] },
];

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  api.listIpdOrders.mockResolvedValue({ orders: [ORDER_PHASE_PHYSIO] });
  api.getIpdOrder.mockResolvedValue({
    order: ORDER_PHASE_PHYSIO,
    phases: PHASES,
    alerts: [],
  });
  // Reset URL so other tests' `?orderId=` queries don't leak through.
  window.history.replaceState({}, "", "/physio/ipd-orders");
});

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/physio/ipd-orders");
});

describe("Task #1083: <PhysioIpdOrders /> — orderId pre-selection", () => {
  it("reads ?orderId= from the URL and fetches that order on mount", async () => {
    window.history.replaceState({}, "", `/physio/ipd-orders?orderId=${ORDER_ID}`);
    render(<PhysioIpdOrders />);
    await waitFor(() => expect(api.getIpdOrder).toHaveBeenCalledWith(ORDER_ID));
  });
});

describe("Task #1083: <PhysioIpdOrders /> — phase advancement", () => {
  it("POSTs only allow-listed fields (targetPhase / reason / forceImmediate)", async () => {
    api.advanceIpdOrderPhase.mockResolvedValue({
      order: { ...ORDER_PHASE_PHYSIO, currentPhaseNumber: 2 },
      pendingSignoff: false,
    });

    render(<PhysioIpdOrders />);
    await waitFor(() => expect(api.getIpdOrder).toHaveBeenCalled());

    fireEvent.change(await screen.findByTestId("input-advance-reason"), {
      target: { value: "ROM 0-90, painfree gait" },
    });

    fireEvent.click(screen.getByTestId("button-advance-phase"));

    await waitFor(() =>
      expect(api.advanceIpdOrderPhase).toHaveBeenCalledTimes(1),
    );
    const [id, body] = api.advanceIpdOrderPhase.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(ORDER_ID);
    expect(body.targetPhase).toBe(2);
    expect(body.reason).toBe("ROM 0-90, painfree gait");
    expect(body.forceImmediate).toBe(false);
    // No AI check has been run, so these are explicitly undefined.
    expect(body.aiCheckPassed).toBeUndefined();
    expect(body.aiRecommendation).toBeUndefined();
  });

  it("Sign-off approve calls signOffIpdOrderPhase(id, { approve: true })", async () => {
    api.getIpdOrder.mockResolvedValue({
      order: ORDER_PHASE_PENDING,
      phases: PHASES,
      alerts: [],
    });
    api.signOffIpdOrderPhase.mockResolvedValue({
      order: { ...ORDER_PHASE_PENDING, currentPhaseNumber: 2, pendingPhaseNumber: null },
      approved: true,
    });

    render(<PhysioIpdOrders />);

    fireEvent.click(await screen.findByTestId("button-signoff-approve"));

    await waitFor(() =>
      expect(api.signOffIpdOrderPhase).toHaveBeenCalledTimes(1),
    );
    const [id, body] = api.signOffIpdOrderPhase.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(ORDER_ID);
    expect(body).toEqual({ approve: true });
  });
});

describe("Task #1083: <PhysioIpdOrders /> — surgeon alert", () => {
  it("Manual alert POSTs urgency + concern + message with aiGenerated:false", async () => {
    api.createIpdOrderAlert.mockResolvedValue({ id: 999 });

    render(<PhysioIpdOrders />);

    fireEvent.click(await screen.findByTestId("button-raise-alert"));

    fireEvent.change(await screen.findByTestId("input-alert-concern"), {
      target: { value: "Wound dehiscence concern" },
    });
    fireEvent.change(screen.getByTestId("textarea-alert-message"), {
      target: { value: "Surgical wound opening on POD3 — please review." },
    });

    fireEvent.click(screen.getByTestId("button-submit-alert"));

    await waitFor(() =>
      expect(api.createIpdOrderAlert).toHaveBeenCalledTimes(1),
    );
    const [id, body] = api.createIpdOrderAlert.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(ORDER_ID);
    expect(body.urgency).toBe("high"); // default
    expect(body.concern).toBe("Wound dehiscence concern");
    expect(body.message).toBe("Surgical wound opening on POD3 — please review.");
    expect(body.aiGenerated).toBe(false);
    expect(body.aiModelUsed).toBeUndefined();
  });

  it("AI compose then submit POSTs aiGenerated:true with the AI modelUsed", async () => {
    api.ai.mockResolvedValue({
      data: {
        alert_message: "AI-drafted alert content for the surgeon.",
        urgency: "critical",
      },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 33,
    });
    api.createIpdOrderAlert.mockResolvedValue({ id: 1000 });

    render(<PhysioIpdOrders />);

    fireEvent.click(await screen.findByTestId("button-raise-alert"));

    fireEvent.click(await screen.findByTestId("button-ai-compose-alert"));

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "generateSurgeonAlert",
        expect.objectContaining({
          patient_id: PATIENT_ID,
          post_op_day: 3,
        }),
      );
    });

    // Wait for the AI draft to populate the message field.
    await waitFor(() =>
      expect(screen.getByTestId("textarea-alert-message"))
        .toHaveValue("AI-drafted alert content for the surgeon."),
    );

    fireEvent.click(screen.getByTestId("button-submit-alert"));

    await waitFor(() =>
      expect(api.createIpdOrderAlert).toHaveBeenCalledTimes(1),
    );
    const [id, body] = api.createIpdOrderAlert.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(ORDER_ID);
    expect(body.message).toBe("AI-drafted alert content for the surgeon.");
    expect(body.aiGenerated).toBe(true);
    expect(body.aiModelUsed).toBe("test-model");
  });
});
