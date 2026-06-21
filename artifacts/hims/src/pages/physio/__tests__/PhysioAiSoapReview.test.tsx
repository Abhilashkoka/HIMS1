import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1091 — the AI SOAP review "Confirm & apply" save must surface
// the field the server rejected (INVALID_BODY) instead of the bare
// (e as Error).message toast.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

let mockParams: Record<string, string | undefined> = { episodeId: "11", sessionId: "88" };
const setLocationSpy = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useParams: () => mockParams,
    useLocation: () => ["/physio/episodes/11/session/88/soap-review", setLocationSpy],
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

const { api } = vi.hoisted(() => ({
  api: {
    getSession: vi.fn(),
    updateSession: vi.fn(),
    ai: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/physio-api")>(
    "@/lib/physio-api",
  );
  return {
    ...actual,
    physioApi: api,
  };
});

import PhysioAiSoapReview from "../PhysioAiSoapReview";

const EXISTING_SESSION = {
  id: 88,
  orgId: 1,
  episodeId: 11,
  patientId: 5,
  sessionNumber: 3,
  sessionDate: "2026-04-25",
  signedAt: null,
  aiSoapDraft: {
    subjective: "Reports reduced pain",
    objective: "ROM improved",
    assessment: "Progressing well",
    plan: "Continue plan",
  },
  medasrTranscript: "Patient reports reduced pain after exercises.",
};

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  mockParams = { episodeId: "11", sessionId: "88" };
  api.getSession.mockResolvedValue(EXISTING_SESSION);
});

afterEach(() => {
  cleanup();
});

describe("Task #1091: <PhysioAiSoapReview /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.updateSession.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            soapSubjective: { _errors: ["String too long"] },
          },
        },
      }),
    );

    render(<PhysioAiSoapReview />);

    const confirmBtn = await screen.findByTestId("button-soap-confirm");
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("soapSubjective"),
        }),
      );
    });
  });
});
