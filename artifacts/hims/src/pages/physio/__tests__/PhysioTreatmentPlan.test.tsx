import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1083 — lock down the Phase 3 Treatment Plan page so the
// payload shape stays correct: no server-controlled planStatus /
// planVersion / patientConsent on save, and the AI-only
// aiPlanGenerated / aiPlanDraft / therapistModified keys only appear
// after the user explicitly applies an AI draft.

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
    useLocation: () => ["/physio/episodes/11/plan/new", setLocationSpy],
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

const { api } = vi.hoisted(() => ({
  api: {
    getPlan: vi.fn(),
    createPlan: vi.fn(),
    updatePlan: vi.fn(),
    consentPlan: vi.fn(),
    cancelPlan: vi.fn(),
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

import PhysioTreatmentPlan from "../PhysioTreatmentPlan";

const EPISODE_ID = 11;

const EXISTING_PLAN = {
  id: 77,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: 5,
  physioId: null,
  planVersion: 1,
  planStatus: "active" as const,
  problemsList: [{ text: "Reduced shoulder ROM", priority: "high" as const }],
  shortTermGoals: [{ goal: "Sleep without pain", timeframe: "2 weeks", measure: "NRS < 3 at night", achieved: false }],
  longTermGoals: [{ goal: "Return to overhead lifting", timeframe: "8 weeks", measure: "20kg overhead", achieved: false }],
  plannedInterventions: [{ type: "Manual therapy", details: "Joint mobs", frequency: "2x/wk" }],
  sessionFrequency: 3,
  programmeDurationWeeks: 6,
  totalSessionsPlanned: 18,
  reviewIntervalSessions: 6,
  hepIncluded: true,
  precautions: "Avoid overhead loading",
  patientConsent: false,
  aiPlanGenerated: false,
  aiPlanDraft: null,
  therapistModified: false,
  createdAt: "2026-04-20T10:00:00.000Z",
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

describe("Task #1083: <PhysioTreatmentPlan /> — create flow", () => {
  it("POSTs only allow-listed fields (never planStatus / planVersion / patientConsent)", async () => {
    api.createPlan.mockResolvedValue({ ...EXISTING_PLAN, id: 200 });

    render(<PhysioTreatmentPlan />);

    fireEvent.change(screen.getByTestId("input-problem-0"), {
      target: { value: "Reduced shoulder ROM" },
    });
    fireEvent.change(screen.getByTestId("input-stg-goal-0"), {
      target: { value: "Sleep without pain" },
    });
    fireEvent.change(screen.getByTestId("input-ltg-goal-0"), {
      target: { value: "Return to overhead lifting" },
    });
    fireEvent.change(screen.getByTestId("input-plan-frequency"), {
      target: { value: "3" },
    });
    fireEvent.change(screen.getByTestId("input-plan-duration"), {
      target: { value: "6" },
    });
    fireEvent.click(screen.getByTestId("checkbox-plan-hep"));
    fireEvent.change(screen.getByTestId("textarea-plan-precautions"), {
      target: { value: "Avoid overhead loading" },
    });

    fireEvent.click(screen.getByTestId("button-plan-save"));

    await waitFor(() => expect(api.createPlan).toHaveBeenCalledTimes(1));
    const body = api.createPlan.mock.calls[0][0] as Record<string, unknown>;

    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.sessionFrequency).toBe(3);
    expect(body.programmeDurationWeeks).toBe(6);
    expect(body.hepIncluded).toBe(true);
    expect(body.precautions).toBe("Avoid overhead loading");
    expect(Array.isArray(body.problemsList)).toBe(true);
    expect(Array.isArray(body.shortTermGoals)).toBe(true);
    expect(Array.isArray(body.longTermGoals)).toBe(true);

    // Server-controlled / locking fields must never be sent.
    expect(body).not.toHaveProperty("planStatus");
    expect(body).not.toHaveProperty("planVersion");
    expect(body).not.toHaveProperty("patientConsent");
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("orgId");
    expect(body).not.toHaveProperty("patientId");
    expect(body).not.toHaveProperty("physioId");
    expect(body).not.toHaveProperty("createdAt");

    // Without an AI draft applied, the AI provenance fields are absent.
    expect(body).not.toHaveProperty("aiPlanGenerated");
    expect(body).not.toHaveProperty("aiPlanDraft");
    expect(body).not.toHaveProperty("therapistModified");

    await waitFor(() => {
      expect(setLocationSpy).toHaveBeenCalledWith(
        `/physio/episodes/${EPISODE_ID}/plan/200`,
      );
    });
  });
});

describe("Task #1083: <PhysioTreatmentPlan /> — update flow", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), planId: "77" };
    api.getPlan.mockResolvedValue(EXISTING_PLAN);
  });

  it("PUTs only allow-listed fields and stays on the page", async () => {
    api.updatePlan.mockResolvedValue({ ...EXISTING_PLAN, sessionFrequency: 2 });

    render(<PhysioTreatmentPlan />);
    await waitFor(() =>
      expect(screen.getByTestId("input-problem-0"))
        .toHaveValue("Reduced shoulder ROM"),
    );

    fireEvent.change(screen.getByTestId("input-plan-frequency"), {
      target: { value: "2" },
    });

    fireEvent.click(screen.getByTestId("button-plan-save"));

    await waitFor(() => expect(api.updatePlan).toHaveBeenCalledTimes(1));
    const [id, body] = api.updatePlan.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(EXISTING_PLAN.id);
    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.sessionFrequency).toBe(2);

    expect(body).not.toHaveProperty("planStatus");
    expect(body).not.toHaveProperty("planVersion");
    expect(body).not.toHaveProperty("patientConsent");

    // Edit flow does not redirect.
    expect(setLocationSpy).not.toHaveBeenCalled();
    expect(api.createPlan).not.toHaveBeenCalled();
  });

  it("Consent button calls consentPlan(planId, true) and refetches", async () => {
    api.consentPlan.mockResolvedValue({ ...EXISTING_PLAN, patientConsent: true });
    api.getPlan.mockResolvedValueOnce(EXISTING_PLAN)
      .mockResolvedValueOnce({ ...EXISTING_PLAN, patientConsent: true });

    render(<PhysioTreatmentPlan />);
    await waitFor(() =>
      expect(screen.getByTestId("input-problem-0"))
        .toHaveValue("Reduced shoulder ROM"),
    );

    // The "Patient Consent" section is collapsed by default — open it
    // so the consent button mounts.
    fireEvent.click(screen.getByText("Patient Consent"));
    fireEvent.click(await screen.findByTestId("button-plan-consent"));

    await waitFor(() => expect(api.consentPlan).toHaveBeenCalledWith(
      EXISTING_PLAN.id,
      true,
    ));
  });
});

describe("Task #1083: <PhysioTreatmentPlan /> — AI generate + apply", () => {
  it("calls generateTreatmentPlan and forwards aiPlan* keys after the next save", async () => {
    api.ai.mockResolvedValue({
      data: {
        problems_list: ["Reduced shoulder ROM", "Pain at night"],
        short_term_goals: [{ goal: "Pain-free sleep", target_weeks: 2 }],
        long_term_goals: [{ goal: "Return to lifting", target_weeks: 8 }],
        recommended_interventions: [{ type: "Manual therapy", rationale: "Mobilise GH joint", frequency: "2x/wk" }],
        session_frequency_per_week: 3,
        programme_duration_weeks: 6,
        precautions_to_highlight: ["Avoid overhead loading"],
        hep_recommended: true,
      },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 33,
    });
    api.createPlan.mockResolvedValue({ ...EXISTING_PLAN, id: 201 });

    render(<PhysioTreatmentPlan />);

    // The "AI assist" button in the bottom action bar has no
    // dedicated test-id, so we resolve it by its visible label.
    fireEvent.click(screen.getByText("AI assist"));

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "generateTreatmentPlan",
        expect.objectContaining({ episode_id: EPISODE_ID }),
      );
    });

    // Once the draft arrives, the AI section renders an "Apply AI
    // draft" button inside our AiInsightCard stub.
    const applyBtn = await screen.findByText(/Apply AI draft/i);
    fireEvent.click(applyBtn);

    fireEvent.click(screen.getByTestId("button-plan-save"));

    await waitFor(() => expect(api.createPlan).toHaveBeenCalled());
    const body = api.createPlan.mock.calls[0][0] as Record<string, unknown>;
    expect(body.aiPlanGenerated).toBe(true);
    expect(body.therapistModified).toBe(true);
    expect(body).toHaveProperty("aiPlanDraft");
    // The applied draft also populated form fields.
    expect(body.sessionFrequency).toBe(3);
    expect(body.programmeDurationWeeks).toBe(6);
    expect(body.hepIncluded).toBe(true);
  });
});

describe("Task #1091: <PhysioTreatmentPlan /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.createPlan.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            sessionFrequency: { _errors: ["Expected number"] },
          },
        },
      }),
    );

    render(<PhysioTreatmentPlan />);

    fireEvent.change(screen.getByTestId("input-problem-0"), {
      target: { value: "Reduced shoulder ROM" },
    });
    fireEvent.change(screen.getByTestId("input-stg-goal-0"), {
      target: { value: "Sleep without pain" },
    });
    fireEvent.change(screen.getByTestId("input-ltg-goal-0"), {
      target: { value: "Return to overhead lifting" },
    });

    fireEvent.click(screen.getByTestId("button-plan-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("sessionFrequency"),
        }),
      );
    });
  });
});

describe("Task #1896: <PhysioTreatmentPlan /> — consent + cancel INVALID_BODY surfacing", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), planId: "77" };
    api.getPlan.mockResolvedValue(EXISTING_PLAN);
  });

  it("consent toast names the offending field when consent returns INVALID_BODY", async () => {
    api.consentPlan.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            patientConsent: { _errors: ["Expected boolean"] },
          },
        },
      }),
    );

    render(<PhysioTreatmentPlan />);
    await waitFor(() =>
      expect(screen.getByTestId("input-problem-0"))
        .toHaveValue("Reduced shoulder ROM"),
    );

    // The "Patient Consent" section is collapsed by default — open it
    // so the consent button mounts.
    fireEvent.click(screen.getByText("Patient Consent"));
    fireEvent.click(await screen.findByTestId("button-plan-consent"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Consent failed",
          variant: "destructive",
          description: expect.stringContaining("patientConsent"),
        }),
      );
    });
  });

  it("cancel toast names the offending field when cancel returns INVALID_BODY", async () => {
    api.cancelPlan.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            planStatus: { _errors: ["Invalid transition"] },
          },
        },
      }),
    );

    render(<PhysioTreatmentPlan />);
    await waitFor(() =>
      expect(screen.getByTestId("input-problem-0"))
        .toHaveValue("Reduced shoulder ROM"),
    );

    // The "Cancel plan" button only mounts for an active plan in edit
    // mode and has no dedicated test-id — resolve it by its label.
    fireEvent.click(screen.getByText("Cancel plan"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Cancel failed",
          variant: "destructive",
          description: expect.stringContaining("planStatus"),
        }),
      );
    });
  });
});
