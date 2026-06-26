import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1083 — lock down the Phase 4 Session Note page so the payload
// shape stays correct: no server-computed sessionNumber / signedAt
// keys, and clinical fields are only forwarded when the patient was
// actually present.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

let mockParams: Record<string, string | undefined> = { episodeId: "11" };
const setLocationSpy = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useParams: () => mockParams,
    useLocation: () => ["/physio/episodes/11/session/new", setLocationSpy],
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

vi.mock("../components/ProgressStatusBadge", () => ({
  ProgressStatusBadge: ({ status }: { status: string }) => (
    <span data-testid={`progress-badge-${status}`}>{status}</span>
  ),
}));

const { api } = vi.hoisted(() => ({
  api: {
    getSession: vi.fn(),
    createSession: vi.fn(),
    updateSession: vi.fn(),
    signSession: vi.fn(),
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

import PhysioSessionNote from "../PhysioSessionNote";

const EPISODE_ID = 11;

const EXISTING_SESSION = {
  id: 88,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: 5,
  physioId: null,
  sessionNumber: 4,
  attendanceStatus: "present" as const,
  cancellationReason: null,
  sessionDate: "2026-04-22",
  sessionTime: "10:00",
  durationMinutes: 30,
  painScore: 4,
  hepCompliance: "good" as const,
  subjectiveNotes: "Feeling stronger this week",
  treatmentsAdministered: ["Manual therapy — joint mobilisation"],
  responseToTreatment: "Tolerated well",
  adverseReaction: false,
  adverseReactionDetail: null,
  assessmentNotes: "ROM improving",
  progressStatus: "improving" as const,
  planNextSession: "Add scapular strengthening",
  soapSubjective: "Pain reduced, sleeping better",
  soapObjective: "Shoulder flex 150°",
  soapAssessment: "Improving rotator cuff function",
  soapPlan: "Progress to resistance band",
  signedAt: null,
  createdAt: "2026-04-22T10:00:00.000Z",
};

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  mockParams = { episodeId: String(EPISODE_ID) };
});

afterEach(() => {
  cleanup();
});

describe("Task #1083: <PhysioSessionNote /> — create flow (present)", () => {
  it("POSTs only allow-listed fields (never sessionNumber / signedAt)", async () => {
    api.createSession.mockResolvedValue({ ...EXISTING_SESSION, id: 200 });

    render(<PhysioSessionNote />);

    // Default attendance is "present" so clinical fields are visible.
    fireEvent.change(screen.getByTestId("input-session-duration"), {
      target: { value: "45" },
    });
    fireEvent.change(screen.getByTestId("textarea-session-subjective"), {
      target: { value: "Feeling stronger this week" },
    });
    fireEvent.change(screen.getByTestId("textarea-soap-s"), {
      target: { value: "Pain reduced, sleeping better" },
    });
    fireEvent.change(screen.getByTestId("textarea-soap-p"), {
      target: { value: "Progress to resistance band" },
    });

    fireEvent.click(screen.getByTestId("button-session-save"));

    await waitFor(() => expect(api.createSession).toHaveBeenCalledTimes(1));
    const body = api.createSession.mock.calls[0][0] as Record<string, unknown>;

    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.attendanceStatus).toBe("present");
    expect(body.durationMinutes).toBe(45);
    expect(body.subjectiveNotes).toBe("Feeling stronger this week");
    expect(body.soapSubjective).toBe("Pain reduced, sleeping better");
    expect(body.soapPlan).toBe("Progress to resistance band");
    expect(body.adverseReaction).toBe(false);

    // Server-computed / locking fields must never be sent.
    expect(body).not.toHaveProperty("sessionNumber");
    expect(body).not.toHaveProperty("signedAt");
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("orgId");
    expect(body).not.toHaveProperty("patientId");
    expect(body).not.toHaveProperty("physioId");
    expect(body).not.toHaveProperty("createdAt");

    // Empty optional fields are omitted.
    expect(body).not.toHaveProperty("painScore");
    expect(body).not.toHaveProperty("hepCompliance");
    expect(body).not.toHaveProperty("treatmentsAdministered");
    expect(body).not.toHaveProperty("planNextSession");

    await waitFor(() => {
      expect(setLocationSpy).toHaveBeenCalledWith(
        `/physio/episodes/${EPISODE_ID}/session/200`,
      );
    });
  });
});

describe("Task #1083: <PhysioSessionNote /> — update + sign flow", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), sessionId: "88" };
    api.getSession.mockResolvedValue(EXISTING_SESSION);
  });

  it("PUTs allow-listed fields and stays on the page", async () => {
    api.updateSession.mockResolvedValue({ ...EXISTING_SESSION, durationMinutes: 60 });

    render(<PhysioSessionNote />);
    await waitFor(() =>
      expect(screen.getByTestId("textarea-session-subjective"))
        .toHaveValue("Feeling stronger this week"),
    );

    fireEvent.change(screen.getByTestId("input-session-duration"), {
      target: { value: "60" },
    });

    fireEvent.click(screen.getByTestId("button-session-save"));

    await waitFor(() => expect(api.updateSession).toHaveBeenCalledTimes(1));
    const [id, body] = api.updateSession.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(EXISTING_SESSION.id);
    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.attendanceStatus).toBe("present");
    expect(body.durationMinutes).toBe(60);

    expect(body).not.toHaveProperty("sessionNumber");
    expect(body).not.toHaveProperty("signedAt");

    expect(setLocationSpy).not.toHaveBeenCalled();
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it("Sign action issues updateSession then signSession for the same id", async () => {
    api.updateSession.mockResolvedValue(EXISTING_SESSION);
    api.signSession.mockResolvedValue({
      ...EXISTING_SESSION,
      signedAt: "2026-04-25T10:00:00.000Z",
    });
    // The page refetches the session after sign.
    api.getSession.mockResolvedValueOnce(EXISTING_SESSION).mockResolvedValueOnce({
      ...EXISTING_SESSION,
      signedAt: "2026-04-25T10:00:00.000Z",
    });

    render(<PhysioSessionNote />);
    await waitFor(() =>
      expect(screen.getByTestId("textarea-session-subjective"))
        .toHaveValue("Feeling stronger this week"),
    );

    fireEvent.click(screen.getByTestId("button-session-sign"));

    await waitFor(() => expect(api.signSession).toHaveBeenCalledTimes(1));
    expect(api.updateSession).toHaveBeenCalledTimes(1);
    expect(api.updateSession.mock.calls[0][0]).toBe(EXISTING_SESSION.id);
    expect(api.signSession.mock.calls[0][0]).toBe(EXISTING_SESSION.id);
    // Sign endpoint takes no body.
    expect(api.signSession.mock.calls[0].length).toBe(1);

    const updateBody = api.updateSession.mock.calls[0][1] as Record<string, unknown>;
    expect(updateBody).not.toHaveProperty("signedAt");
    expect(updateBody).not.toHaveProperty("sessionNumber");
  });
});

describe("Task #1083: <PhysioSessionNote /> — AI SOAP button", () => {
  it("calls generateSoapNotes and applies the draft into SOAP fields", async () => {
    api.ai.mockResolvedValue({
      data: {
        subjective: "AI-drafted subjective",
        objective: "AI-drafted objective",
        assessment: "AI-drafted assessment",
        plan: "AI-drafted plan",
      },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 21,
    });

    render(<PhysioSessionNote />);

    // The "AI SOAP" button lives in the bottom action bar; it has no
    // dedicated test-id, so we resolve it by its visible label.
    fireEvent.click(screen.getByText(/AI SOAP/i));

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "generateSoapNotes",
        expect.objectContaining({ episode_id: EPISODE_ID }),
      );
    });

    // Apply button is rendered inside the AI section once the draft
    // arrives — find it by text.
    const applyBtn = await screen.findByText(/Apply to SOAP fields/i);
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(screen.getByTestId("textarea-soap-s")).toHaveValue("AI-drafted subjective");
    });
    expect(screen.getByTestId("textarea-soap-o")).toHaveValue("AI-drafted objective");
    expect(screen.getByTestId("textarea-soap-a")).toHaveValue("AI-drafted assessment");
    expect(screen.getByTestId("textarea-soap-p")).toHaveValue("AI-drafted plan");
  });
});

describe("Task #1091: <PhysioSessionNote /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.createSession.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            durationMinutes: { _errors: ["Expected number"] },
          },
        },
      }),
    );

    render(<PhysioSessionNote />);

    fireEvent.change(screen.getByTestId("input-session-duration"), {
      target: { value: "45" },
    });

    fireEvent.click(screen.getByTestId("button-session-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("durationMinutes"),
        }),
      );
    });
  });
});

describe("Task #1896: <PhysioSessionNote /> — sign INVALID_BODY surfacing", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), sessionId: "88" };
    api.getSession.mockResolvedValue(EXISTING_SESSION);
  });

  it("toast description names the offending field when sign returns INVALID_BODY", async () => {
    api.updateSession.mockResolvedValue(EXISTING_SESSION);
    api.signSession.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            soapPlan: { _errors: ["Required"] },
          },
        },
      }),
    );

    render(<PhysioSessionNote />);
    await waitFor(() =>
      expect(screen.getByTestId("textarea-session-subjective"))
        .toHaveValue("Feeling stronger this week"),
    );

    fireEvent.click(screen.getByTestId("button-session-sign"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Sign failed",
          variant: "destructive",
          description: expect.stringContaining("soapPlan"),
        }),
      );
    });
  });
});
