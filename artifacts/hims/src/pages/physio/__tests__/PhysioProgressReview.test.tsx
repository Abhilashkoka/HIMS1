import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1069 — lock down the new Phase 5 Progress Review page so the
// payload bug we just fixed (sending the server-computed
// `sessionsSinceLast` field, which the strict zod schema rejects)
// cannot regress.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

// Mock wouter so we can drive `useParams` per-test for the new vs.
// edit routes, and capture redirects after a successful create.
let mockParams: Record<string, string | undefined> = { episodeId: "11" };
const setLocationSpy = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useParams: () => mockParams,
    useLocation: () => ["/physio/episodes/11/progress/new", setLocationSpy],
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

// physioApi is fully mocked — every method the page can call is a spy.
const { api } = vi.hoisted(() => ({
  api: {
    getReview: vi.fn(),
    listSessions: vi.fn(),
    listReviews: vi.fn(),
    listOutcomes: vi.fn(),
    getEpisode: vi.fn(),
    ai: vi.fn(),
    createReview: vi.fn(),
    updateReview: vi.fn(),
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

import PhysioProgressReview from "../PhysioProgressReview";

const EPISODE_ID = 11;

const SESSIONS = [
  { id: 1, attendanceStatus: "present", sessionDate: "2026-04-20", painScore: 5 },
  { id: 2, attendanceStatus: "present", sessionDate: "2026-04-22", painScore: 4 },
  { id: 3, attendanceStatus: "no_show", sessionDate: "2026-04-23", painScore: null },
];

const EXISTING_REVIEW = {
  id: 99,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: 5,
  physioId: null,
  reviewDate: "2026-04-25",
  sessionsSinceLast: 2,
  painScore: 4,
  romMeasurements: { notes: "Shoulder flex 140°" },
  strengthTesting: { notes: "Quads 4/5" },
  functionalScores: { notes: "TUG 12s" },
  goalsReview: {
    achieved: ["Walk 100m"],
    partial: ["Climb stairs"],
    notAchieved: [],
    notes: "On track",
  },
  aiTrajectory: "improving",
  aiTrajectoryDetail: "Steady gains",
  clinicalDecision: "continue",
  planModificationNotes: "",
  referringDoctorNotified: false,
  createdAt: "2026-04-25T10:00:00.000Z",
};

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  mockParams = { episodeId: String(EPISODE_ID) };

  // Defaults — most tests don't use these, but they must resolve so
  // the unguarded effects don't throw.
  api.listSessions.mockResolvedValue({ sessions: SESSIONS });
  api.listReviews.mockResolvedValue({ reviews: [] });
  api.listOutcomes.mockResolvedValue({ outcomes: [] });
  api.getEpisode.mockResolvedValue({
    id: EPISODE_ID,
    sessionsCompleted: 6,
    totalSessionsPlanned: 12,
  });
});

afterEach(() => {
  cleanup();
});

describe("Task #1069: <PhysioProgressReview /> — create flow", () => {
  it("POSTs only allow-listed fields (never the server-computed sessionsSinceLast)", async () => {
    api.createReview.mockResolvedValue({ id: 200 });

    render(<PhysioProgressReview />);

    // Wait until the auto-default sessions-since-last effect resolved
    // so we know the form is fully wired before the user interacts.
    await waitFor(() => {
      expect(screen.getByTestId("input-physio-review-sessions-since"))
        .toHaveTextContent("2");
    });

    fireEvent.click(screen.getByTestId("pain-slider-4"));
    fireEvent.change(screen.getByTestId("textarea-physio-review-rom"), {
      target: { value: "R shoulder flex 140°" },
    });
    fireEvent.change(screen.getByTestId("textarea-physio-review-goals-achieved"), {
      target: { value: "Walk 100m\nReach overhead" },
    });
    fireEvent.click(screen.getByTestId("checkbox-physio-review-notify"));

    fireEvent.click(screen.getByTestId("button-physio-review-save"));

    await waitFor(() => {
      expect(api.createReview).toHaveBeenCalledTimes(1);
    });
    const body = api.createReview.mock.calls[0][0] as Record<string, unknown>;

    // The bug: front-end was sending the server-computed
    // `sessionsSinceLast` field which the strict zod schema rejects.
    // The payload must never include that key.
    expect(body).not.toHaveProperty("sessionsSinceLast");

    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.painScore).toBe(4);
    expect(body.romMeasurements).toEqual({ notes: "R shoulder flex 140°" });
    expect(body.goalsReview).toEqual({
      achieved: ["Walk 100m", "Reach overhead"],
      partial: [],
      notAchieved: [],
      notes: "",
    });
    expect(body.referringDoctorNotified).toBe(true);

    // After save, redirects to the saved-review URL.
    await waitFor(() => {
      expect(setLocationSpy).toHaveBeenCalledWith(
        `/physio/episodes/${EPISODE_ID}/progress/200`,
      );
    });
  });

  it("does not send empty optional fields", async () => {
    api.createReview.mockResolvedValue({ id: 201 });
    render(<PhysioProgressReview />);
    await waitFor(() =>
      expect(screen.getByTestId("input-physio-review-sessions-since"))
        .toHaveTextContent("2"),
    );

    // Save without filling anything — pain not picked, no notes.
    fireEvent.click(screen.getByTestId("button-physio-review-save"));
    await waitFor(() => expect(api.createReview).toHaveBeenCalled());
    const body = api.createReview.mock.calls[0][0] as Record<string, unknown>;

    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body).not.toHaveProperty("painScore");
    expect(body).not.toHaveProperty("romMeasurements");
    expect(body).not.toHaveProperty("strengthTesting");
    expect(body).not.toHaveProperty("functionalScores");
    expect(body).not.toHaveProperty("goalsReview");
    expect(body).not.toHaveProperty("aiTrajectory");
    expect(body).not.toHaveProperty("clinicalDecision");
    expect(body).not.toHaveProperty("planModificationNotes");
    expect(body).not.toHaveProperty("sessionsSinceLast");
    expect(body.referringDoctorNotified).toBe(false);
  });
});

describe("Task #1069: <PhysioProgressReview /> — update flow", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), reviewId: "99" };
    api.getReview.mockResolvedValue(EXISTING_REVIEW);
  });

  it("PUTs the patch without sessionsSinceLast and stays on the page", async () => {
    api.updateReview.mockResolvedValue({ ...EXISTING_REVIEW, painScore: 3 });

    render(<PhysioProgressReview />);

    // Existing review hydrates the form.
    await waitFor(() => {
      expect(screen.getByTestId("textarea-physio-review-rom"))
        .toHaveValue("Shoulder flex 140°");
    });

    fireEvent.click(screen.getByTestId("pain-slider-3"));
    fireEvent.change(screen.getByTestId("textarea-physio-review-mod"), {
      target: { value: "Add hip mobility drills" },
    });

    fireEvent.click(screen.getByTestId("button-physio-review-save"));

    await waitFor(() => {
      expect(api.updateReview).toHaveBeenCalledTimes(1);
    });
    const [id, body] = api.updateReview.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(99);
    expect(body).not.toHaveProperty("sessionsSinceLast");
    expect(body.painScore).toBe(3);
    expect(body.planModificationNotes).toBe("Add hip mobility drills");
    expect(body.episodeId).toBe(EPISODE_ID);

    // Edit flow does not redirect.
    expect(setLocationSpy).not.toHaveBeenCalled();
    // Server-computed field never sent on the create endpoint either.
    expect(api.createReview).not.toHaveBeenCalled();
  });
});

describe("Task #1084: <PhysioProgressReview /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.createReview.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            sessionsSinceLast: { _errors: ["Unrecognized key"] },
          },
        },
      }),
    );

    render(<PhysioProgressReview />);
    await waitFor(() =>
      expect(screen.getByTestId("input-physio-review-sessions-since"))
        .toHaveTextContent("2"),
    );

    fireEvent.click(screen.getByTestId("button-physio-review-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("sessionsSinceLast"),
        }),
      );
    });
  });
});

describe("Task #1069: <PhysioProgressReview /> — AI trajectory button", () => {
  it("calls analyseProgressTrajectory and applies the result to the form", async () => {
    api.ai.mockResolvedValue({
      data: {
        trajectory: "improving",
        trajectory_summary: "Pain trending down, ROM up.",
        goal_achievement_rate: 0.6,
        predicted_sessions_to_discharge: 4,
        clinical_recommendation: "modify_plan",
        recommendation_rationale: "Add proprioception work.",
        specific_alerts: ["Watch for fatigue"],
      },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 42,
    });

    render(<PhysioProgressReview />);
    await waitFor(() =>
      expect(screen.getByTestId("input-physio-review-sessions-since"))
        .toHaveTextContent("2"),
    );

    fireEvent.click(screen.getByTestId("button-physio-review-ai"));

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "analyseProgressTrajectory",
        expect.objectContaining({
          episode_id: EPISODE_ID,
          sessions_completed: 6,
          sessions_planned: 12,
          pain_scores: [5, 4],
        }),
      );
    });

    // The "Apply to form" button only appears once aiResult is set.
    const applyBtn = await screen.findByTestId("button-physio-review-apply-ai");
    fireEvent.click(applyBtn);

    // Form fields populated from the AI payload.
    await waitFor(() => {
      expect(screen.getByTestId("textarea-physio-review-detail"))
        .toHaveValue("Pain trending down, ROM up.");
    });
    expect(screen.getByTestId("textarea-physio-review-mod"))
      .toHaveValue("Add proprioception work.");
  });
});
