import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1069 — lock down the new Phase 8 Outcome Tracker page.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

const mockParams = { episodeId: "11" };
const setLocationSpy = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useParams: () => mockParams,
    useLocation: () => ["/physio/episodes/11/outcomes", setLocationSpy],
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

// recharts pulls in ResizeObserver / DOM dimensions which jsdom hates;
// the trend chart isn't what we're verifying here.
vi.mock("../components/OutcomeTrendChart", () => ({
  OutcomeTrendChart: () => <div data-testid="stub-outcome-trend-chart" />,
}));

vi.mock("../components/AiInsightCard", () => ({
  AiInsightCard: ({ content }: { content: React.ReactNode }) => (
    <div data-testid="ai-insight-card">{content}</div>
  ),
}));

const { api } = vi.hoisted(() => ({
  api: {
    listOutcomes: vi.fn(),
    listPlans: vi.fn(),
    createOutcome: vi.fn(),
    updateOutcome: vi.fn(),
    deleteOutcome: vi.fn(),
    getOutcomeScoreConfig: vi.fn(),
    getEpisode: vi.fn(),
    ai: vi.fn(),
  },
}));
// Preserve the real helpers (resolveEnabledInstruments,
// unionEnabledInstruments, INSTRUMENT_ALIASES, describePhysioSaveError)
// so the component can still resolve admin-configured instrument scopes
// and format INVALID_BODY save errors — only the network-facing
// physioApi is stubbed.
vi.mock("@/lib/physio-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/physio-api")>(
    "@/lib/physio-api",
  );
  return {
    ...actual,
    physioApi: api,
  };
});

import PhysioOutcomeTracker from "../PhysioOutcomeTracker";

const EPISODE_ID = 11;

const EXISTING_SCORE = {
  id: 77,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: 5,
  physioId: null,
  scoreDate: "2026-04-20",
  measurementPoint: "baseline",
  scoreName: "NPRS",
  rawScore: "6",
  maxScore: "10",
  percentageScore: "60",
  interpretation: "Moderate pain at baseline",
  changeFromBaseline: null,
  mcidAchieved: null,
  createdAt: "2026-04-20T10:00:00.000Z",
};

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  api.listOutcomes.mockResolvedValue({ outcomes: [EXISTING_SCORE] });
  api.listPlans.mockResolvedValue({ plans: [] });
  // No admin-configured restriction by default → every canonical
  // instrument stays selectable, matching pre-#1086 behaviour.
  api.getOutcomeScoreConfig.mockResolvedValue({ physioOutcomeScoreConfig: null });
  // Episode with no condition signals by default → derivation is a
  // no-op and the specialty filter stays on its union default.
  api.getEpisode.mockResolvedValue({
    id: EPISODE_ID,
    bodyRegion: null,
    diagnosis: null,
    icd10Primary: null,
    specialty: null,
  });
});

afterEach(() => {
  cleanup();
});

describe("Task #1069: <PhysioOutcomeTracker /> — create flow", () => {
  it("POSTs only allow-listed fields (no server-computed mcidAchieved / percentageScore)", async () => {
    api.createOutcome.mockResolvedValue({ ...EXISTING_SCORE, id: 78 });

    render(<PhysioOutcomeTracker />);

    // Wait until the existing score row is rendered, then open the form.
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);
    fireEvent.click(screen.getByTestId("button-physio-outcome-new"));

    fireEvent.change(screen.getByTestId("input-physio-outcome-raw"), {
      target: { value: "4" },
    });
    fireEvent.change(screen.getByTestId("textarea-physio-outcome-interpretation"), {
      target: { value: "Mild pain after 4 weeks" },
    });

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));

    await waitFor(() => expect(api.createOutcome).toHaveBeenCalledTimes(1));
    const body = api.createOutcome.mock.calls[0][0] as Record<string, unknown>;

    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.scoreName).toBe("NPRS");
    expect(body.measurementPoint).toBe("baseline");
    expect(body.rawScore).toBe(4);
    expect(body.maxScore).toBe(10);
    expect(body.interpretation).toBe("Mild pain after 4 weeks");

    // The strict server schema rejects these — they are server-computed
    // or AI-only and must never be sent from the form.
    expect(body).not.toHaveProperty("mcidAchieved");
    expect(body).not.toHaveProperty("percentageScore");
    expect(body).not.toHaveProperty("changeFromBaseline");
    expect(body).not.toHaveProperty("scoreDate");
  });

  it("omits raw/max/interpretation when the user leaves them blank", async () => {
    api.createOutcome.mockResolvedValue({ ...EXISTING_SCORE, id: 79 });
    render(<PhysioOutcomeTracker />);
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);

    fireEvent.click(screen.getByTestId("button-physio-outcome-new"));
    // Leave raw blank, blank max as well.
    fireEvent.change(screen.getByTestId("input-physio-outcome-raw"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByTestId("input-physio-outcome-max"), {
      target: { value: "" },
    });

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));
    await waitFor(() => expect(api.createOutcome).toHaveBeenCalled());
    const body = api.createOutcome.mock.calls[0][0] as Record<string, unknown>;

    expect(body.scoreName).toBe("NPRS");
    expect(body).not.toHaveProperty("rawScore");
    expect(body).not.toHaveProperty("maxScore");
    expect(body).not.toHaveProperty("interpretation");
  });
});

describe("Task #1069: <PhysioOutcomeTracker /> — update flow", () => {
  it("PUTs only allow-listed fields and never the episodeId", async () => {
    api.updateOutcome.mockResolvedValue({ ...EXISTING_SCORE, rawScore: "3" });

    render(<PhysioOutcomeTracker />);
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);

    fireEvent.click(screen.getByTestId(`button-physio-outcome-edit-${EXISTING_SCORE.id}`));

    // The form is now populated with the existing score; change raw.
    await waitFor(() =>
      expect(screen.getByTestId("input-physio-outcome-raw")).toHaveValue(6),
    );
    fireEvent.change(screen.getByTestId("input-physio-outcome-raw"), {
      target: { value: "3" },
    });

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));

    await waitFor(() => expect(api.updateOutcome).toHaveBeenCalledTimes(1));
    const [id, body] = api.updateOutcome.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(EXISTING_SCORE.id);
    expect(body.scoreName).toBe("NPRS");
    expect(body.rawScore).toBe(3);
    expect(body.maxScore).toBe(10);
    expect(body).not.toHaveProperty("episodeId");
    expect(body).not.toHaveProperty("mcidAchieved");
    expect(body).not.toHaveProperty("percentageScore");
    expect(api.createOutcome).not.toHaveBeenCalled();
  });
});

describe("Task #1084: <PhysioOutcomeTracker /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.createOutcome.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            mcidAchieved: { _errors: ["Unrecognized key"] },
          },
        },
      }),
    );

    render(<PhysioOutcomeTracker />);
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);
    fireEvent.click(screen.getByTestId("button-physio-outcome-new"));
    fireEvent.change(screen.getByTestId("input-physio-outcome-raw"), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("mcidAchieved"),
        }),
      );
    });
  });
});

describe("Task #1096: <PhysioOutcomeTracker /> — specialty auto-pick", () => {
  const CONFIG = {
    musculoskeletal: ["NPRS", "OKS", "KOOS"],
    neurological: ["NPRS", "BBS", "TUG"],
    cardiopulmonary: ["NPRS", "TUG"],
  };

  it("pre-selects the specialty derived from the episode's diagnosis", async () => {
    api.getOutcomeScoreConfig.mockResolvedValue({ physioOutcomeScoreConfig: CONFIG });
    api.getEpisode.mockResolvedValue({
      id: EPISODE_ID,
      bodyRegion: null,
      diagnosis: "Left knee osteoarthritis",
      icd10Primary: null,
      specialty: null,
    });

    render(<PhysioOutcomeTracker />);
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);

    // The specialty filter only renders in the create form.
    fireEvent.click(screen.getByTestId("button-physio-outcome-new"));
    const trigger = await screen.findByTestId("select-physio-outcome-specialty");
    await waitFor(() => expect(trigger).toHaveTextContent("musculoskeletal"));
  });

  it("prefers an explicit episode.specialty over the derived category", async () => {
    api.getOutcomeScoreConfig.mockResolvedValue({ physioOutcomeScoreConfig: CONFIG });
    // Diagnosis reads musculoskeletal, but the episode is explicitly
    // tagged neurological — the explicit tag wins.
    api.getEpisode.mockResolvedValue({
      id: EPISODE_ID,
      bodyRegion: "knee",
      diagnosis: "knee pain",
      icd10Primary: null,
      specialty: "Neurological",
    });

    render(<PhysioOutcomeTracker />);
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);
    fireEvent.click(screen.getByTestId("button-physio-outcome-new"));
    const trigger = await screen.findByTestId("select-physio-outcome-specialty");
    await waitFor(() => expect(trigger).toHaveTextContent("neurological"));
  });

  it("leaves the union default when nothing matches a configured specialty", async () => {
    api.getOutcomeScoreConfig.mockResolvedValue({ physioOutcomeScoreConfig: CONFIG });
    api.getEpisode.mockResolvedValue({
      id: EPISODE_ID,
      bodyRegion: null,
      diagnosis: null,
      icd10Primary: null,
      specialty: null,
    });

    render(<PhysioOutcomeTracker />);
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);
    fireEvent.click(screen.getByTestId("button-physio-outcome-new"));
    const trigger = await screen.findByTestId("select-physio-outcome-specialty");
    expect(trigger).toHaveTextContent("All enabled instruments");
  });
});

describe("Task #1069: <PhysioOutcomeTracker /> — AI interpret button", () => {
  it("calls interpretOutcomeScore and renders the AI panel inline with the row", async () => {
    api.ai.mockResolvedValue({
      data: {
        severity_category: "Mild",
        interpretation: "Pain dropped two points; consistent with NPRS MCID.",
        mcid_achieved: true,
        mcid_threshold: 2,
        change_significance: "clinically_significant",
        population_comparison: "Within 1 SD of recovering cohort.",
      },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 33,
    });

    render(<PhysioOutcomeTracker />);
    await screen.findByTestId(`row-physio-outcome-${EXISTING_SCORE.id}`);

    fireEvent.click(
      screen.getByTestId(`button-physio-outcome-interpret-${EXISTING_SCORE.id}`),
    );

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "interpretOutcomeScore",
        expect.objectContaining({
          score_name: "NPRS",
          raw_score: 6,
          max_score: 10,
        }),
      );
    });

    // AI insight card now rendered for this row.
    const card = await screen.findByTestId("ai-insight-card");
    expect(card).toHaveTextContent(/MCID achieved/i);
    expect(card).toHaveTextContent("Pain dropped two points");
  });
});
