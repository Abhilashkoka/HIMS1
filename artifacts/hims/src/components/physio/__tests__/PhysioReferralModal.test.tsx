import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1075 — auto-suggest a rehab protocol when a physio referral is
// created. Locks down the PhysioReferralModal contract:
//
//   1. On open with surgical context, the modal calls suggestIpdProtocol
//      and pre-fills the Rehab protocol dropdown with the AI-matched
//      protocol id (shown via the "AI suggested" badge).
//   2. The companion IPD rehab order is created with that protocolId.
//   3. The user can skip the suggestion, and then no protocolId is sent.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

const { api } = vi.hoisted(() => ({
  api: {
    ai: vi.fn(),
    createReferral: vi.fn(),
    createIpdOrder: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: api,
}));

import { PhysioReferralModal } from "../PhysioReferralModal";

const BASE_PROPS = {
  open: true,
  onOpenChange: vi.fn(),
  patientId: 7,
  patientName: "Jane Smith",
  ipdAdmissionId: 5_001,
  uhid: "UH-1",
  referringDoctorId: 11,
  referringDept: "Orthopaedics",
  surgeryType: "Total knee replacement",
  postOpDay: 1,
  defaultDiagnosis: "TKA right",
};

const AI_RESPONSE = {
  data: {
    recommended_protocol: "Total Knee Arthroplasty Standard",
    recommended_protocol_id: 42,
    current_phase: "Phase 1 — protective",
    key_precautions: ["no hip flexion > 90°"],
    protocol_options: [
      { id: 42, name: "Total Knee Arthroplasty Standard", surgeryType: "TKA" },
      { id: 43, name: "Total Hip Arthroplasty Standard", surgeryType: "THA" },
    ],
  },
  source: "fallback",
  modelUsed: "stub",
  latencyMs: 1,
};

beforeEach(() => {
  // jsdom doesn't implement the Pointer Events / scrollIntoView APIs the
  // Radix Select primitive relies on; polyfill them so opening the
  // protocol dropdown doesn't throw.
  const protoAny = Element.prototype as unknown as Record<string, unknown>;
  if (typeof protoAny.hasPointerCapture !== "function") {
    protoAny.hasPointerCapture = () => false;
  }
  if (typeof protoAny.releasePointerCapture !== "function") {
    protoAny.releasePointerCapture = () => {};
  }
  if (typeof protoAny.setPointerCapture !== "function") {
    protoAny.setPointerCapture = () => {};
  }
  if (typeof protoAny.scrollIntoView !== "function") {
    protoAny.scrollIntoView = () => {};
  }
  toastSpy.mockReset();
  api.ai.mockReset();
  api.createReferral.mockReset();
  api.createIpdOrder.mockReset();
  api.createReferral.mockResolvedValue({ id: 9_001, referralNumber: "REF-1" });
  api.createIpdOrder.mockResolvedValue({ id: 7_001 });
});

afterEach(() => {
  cleanup();
});

describe("Task #1075 — PhysioReferralModal protocol auto-suggest", () => {
  it("pre-fills the AI-matched protocol and sends it on the IPD order", async () => {
    api.ai.mockResolvedValue(AI_RESPONSE);
    render(<PhysioReferralModal {...BASE_PROPS} />);

    // AI is asked for an IPD protocol suggestion with the surgical context.
    await waitFor(() => expect(api.ai).toHaveBeenCalledTimes(1));
    expect(api.ai).toHaveBeenCalledWith(
      "suggestIpdProtocol",
      expect.objectContaining({ surgery_type: "Total knee replacement", post_op_day: 1 }),
    );

    // The matched protocol is pre-selected (accepted) — badge confirms it.
    await waitFor(() =>
      expect(screen.getByTestId("badge-protocol-ai-suggested")).toBeInTheDocument(),
    );

    fireEvent.change(screen.getByTestId("textarea-reason"), {
      target: { value: "POD-1 mobilisation" },
    });
    fireEvent.click(screen.getByTestId("button-submit-referral"));

    await waitFor(() => expect(api.createIpdOrder).toHaveBeenCalledTimes(1));
    expect(api.createIpdOrder).toHaveBeenCalledWith(
      expect.objectContaining({ protocolId: 42 }),
    );
  });

  it("offers a Skip option so the user can decline the suggestion", async () => {
    api.ai.mockResolvedValue(AI_RESPONSE);
    render(<PhysioReferralModal {...BASE_PROPS} />);

    await waitFor(() =>
      expect(screen.getByTestId("badge-protocol-ai-suggested")).toBeInTheDocument(),
    );

    // The protocol dropdown exposes a "Skip — no protocol" choice so the
    // surgeon can decline the AI suggestion before submitting.
    fireEvent.click(screen.getByTestId("select-protocol"));
    expect(await screen.findByText("Skip — no protocol")).toBeInTheDocument();
  });

  it("defaults to skip when the AI match is not in the org protocol list", async () => {
    api.ai.mockResolvedValue({
      ...AI_RESPONSE,
      data: {
        ...AI_RESPONSE.data,
        recommended_protocol_id: null,
        protocol_options: [
          { id: 43, name: "Total Hip Arthroplasty Standard", surgeryType: "THA" },
        ],
      },
    });
    render(<PhysioReferralModal {...BASE_PROPS} />);

    await waitFor(() => expect(api.ai).toHaveBeenCalledTimes(1));
    // No accepted match → no badge, dropdown still available to pick manually.
    await waitFor(() => expect(screen.getByTestId("select-protocol")).toBeInTheDocument());
    expect(screen.queryByTestId("badge-protocol-ai-suggested")).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId("textarea-reason"), {
      target: { value: "POD-1 mobilisation" },
    });
    fireEvent.click(screen.getByTestId("button-submit-referral"));

    await waitFor(() => expect(api.createIpdOrder).toHaveBeenCalledTimes(1));
    expect(api.createIpdOrder.mock.calls[0][0].protocolId).toBeUndefined();
  });
});
