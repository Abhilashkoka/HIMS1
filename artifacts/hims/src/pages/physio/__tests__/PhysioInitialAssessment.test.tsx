import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1083 — lock down the Phase 2 Initial Assessment page so the
// payload shape (no signedAt, no AI-only keys) cannot regress and
// AI suggestion + sign-flow behaviour stays correct.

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
    useLocation: () => ["/physio/episodes/11/assessment/new", setLocationSpy],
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

// The form widgets pull in canvas / heavy DOM and aren't what we
// verify here — we exercise the page-level payload, AI, and sign
// flows. Each stub also re-exports the `getDefault*` helper the page
// imports at module-load time.
vi.mock("../components/BodyChartCanvas", () => ({
  BodyChartCanvas: () => <div data-testid="stub-body-chart" />,
}));
vi.mock("../components/RomMeasurementTable", () => ({
  RomMeasurementTable: () => <div data-testid="stub-rom-table" />,
  getDefaultRomEntries: () => [],
}));
vi.mock("../components/StrengthTestGrid", () => ({
  StrengthTestGrid: () => <div data-testid="stub-strength-grid" />,
  getDefaultStrengthEntries: () => [],
}));
vi.mock("../components/SpecialTestsPanel", () => ({
  SpecialTestsPanel: () => <div data-testid="stub-special-tests" />,
  getDefaultSpecialTests: () => [],
  TESTS_BY_REGION: {
    Shoulder: ["Hawkins-Kennedy", "Empty can (Jobe's)"],
  },
}));
vi.mock("../components/OutcomeScoreForm", () => ({
  OutcomeScoreForm: () => <div data-testid="stub-outcome-form" />,
}));

const { api } = vi.hoisted(() => ({
  api: {
    getAssessment: vi.fn(),
    getOutcomeScoreConfig: vi.fn(),
    getEpisode: vi.fn(),
    getReferral: vi.fn(),
    createAssessment: vi.fn(),
    updateAssessment: vi.fn(),
    signAssessment: vi.fn(),
    ai: vi.fn(),
  },
}));
// Preserve the real helpers (resolveEnabledInstruments,
// unionEnabledInstruments, deriveEpisodeSpecialty) so the page's
// specialty auto-pick exercises the production derivation logic — only
// the network-facing physioApi is stubbed.
vi.mock("@/lib/physio-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/physio-api")>(
    "@/lib/physio-api",
  );
  return {
    ...actual,
    physioApi: api,
  };
});

import PhysioInitialAssessment from "../PhysioInitialAssessment";

const EPISODE_ID = 11;

const EXISTING_ASSESSMENT = {
  id: 42,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: 5,
  physioId: null,
  assessmentType: "initial",
  chiefComplaint: "Right shoulder pain after fall",
  onsetDate: "2026-04-01",
  onsetType: "traumatic",
  durationWeeks: 3,
  painScoreNrs: 6,
  bodyChartData: [],
  aggravatingFactors: "Overhead reach",
  easingFactors: "Rest",
  previousEpisodes: false,
  previousPhysio: false,
  previousPhysioOutcome: null,
  redFlags: [],
  yellowFlags: [],
  posturalFindings: null,
  gaitFindings: null,
  romMeasurements: [],
  strengthTesting: [],
  specialTests: [],
  functionalScores: [],
  clinicalImpression: "Subacromial impingement",
  physioDiagnosis: "Rotator cuff tendinopathy",
  icd10Suggestion: "M75.1",
  precautions: null,
  contraindications: null,
  signedAt: null,
  createdAt: "2026-04-20T10:00:00.000Z",
};

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  api.getOutcomeScoreConfig.mockResolvedValue({ physioOutcomeScoreConfig: null });
  // Episode with no condition signals + no referral by default → the
  // specialty auto-pick stays on its union default and referral
  // prefill is a no-op.
  api.getEpisode.mockResolvedValue({
    id: EPISODE_ID,
    referralId: null,
    bodyRegion: null,
    diagnosis: null,
    icd10Primary: null,
    specialty: null,
  });
  api.getReferral.mockResolvedValue({});
  mockParams = { episodeId: String(EPISODE_ID) };
});

afterEach(() => {
  cleanup();
});

describe("Task #1083: <PhysioInitialAssessment /> — create flow", () => {
  it("POSTs only filled fields and never the signedAt key", async () => {
    api.createAssessment.mockResolvedValue({ ...EXISTING_ASSESSMENT, id: 100 });

    render(<PhysioInitialAssessment />);

    fireEvent.change(screen.getByTestId("textarea-chief-complaint"), {
      target: { value: "Right shoulder pain after fall" },
    });
    fireEvent.change(screen.getByTestId("input-pain-score"), {
      target: { value: "6" },
    });
    fireEvent.change(screen.getByTestId("textarea-aggravating"), {
      target: { value: "Overhead reach" },
    });

    fireEvent.click(screen.getByTestId("btn-save-assessment"));

    await waitFor(() => expect(api.createAssessment).toHaveBeenCalledTimes(1));
    const body = api.createAssessment.mock.calls[0][0] as Record<string, unknown>;

    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.assessmentType).toBe("initial");
    expect(body.chiefComplaint).toBe("Right shoulder pain after fall");
    expect(body.painScoreNrs).toBe(6);
    expect(body.aggravatingFactors).toBe("Overhead reach");

    // Empty optional fields are omitted on the create endpoint.
    expect(body).not.toHaveProperty("easingFactors");
    expect(body).not.toHaveProperty("clinicalImpression");
    expect(body).not.toHaveProperty("physioDiagnosis");
    expect(body).not.toHaveProperty("posturalFindings");

    // Server-controlled / locking fields must never be sent.
    expect(body).not.toHaveProperty("signedAt");
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("orgId");
    expect(body).not.toHaveProperty("patientId");
    expect(body).not.toHaveProperty("physioId");
    expect(body).not.toHaveProperty("createdAt");

    // Redirects to the saved assessment URL.
    await waitFor(() => {
      expect(setLocationSpy).toHaveBeenCalledWith(
        `/physio/episodes/${EPISODE_ID}/assessment/100`,
      );
    });
  });
});

describe("Task #1083: <PhysioInitialAssessment /> — update + sign flow", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), assessmentId: "42" };
    api.getAssessment.mockResolvedValue(EXISTING_ASSESSMENT);
  });

  it("PUTs the full payload (never signedAt) and stays on the page", async () => {
    api.updateAssessment.mockResolvedValue({
      ...EXISTING_ASSESSMENT,
      painScoreNrs: 4,
    });

    render(<PhysioInitialAssessment />);

    await waitFor(() =>
      expect(screen.getByTestId("textarea-chief-complaint"))
        .toHaveValue("Right shoulder pain after fall"),
    );

    fireEvent.change(screen.getByTestId("input-pain-score"), {
      target: { value: "4" },
    });

    fireEvent.click(screen.getByTestId("btn-save-assessment"));

    await waitFor(() => expect(api.updateAssessment).toHaveBeenCalledTimes(1));
    const [id, body] = api.updateAssessment.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(EXISTING_ASSESSMENT.id);
    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.assessmentType).toBe("initial");
    expect(body.chiefComplaint).toBe("Right shoulder pain after fall");
    expect(body.painScoreNrs).toBe(4);
    // Edit mode sends the full payload including null-able optional fields.
    expect(body).toHaveProperty("posturalFindings");
    expect(body).toHaveProperty("gaitFindings");

    // Server-controlled fields must never be in the body.
    expect(body).not.toHaveProperty("signedAt");
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("orgId");
    expect(body).not.toHaveProperty("createdAt");

    // Edit flow does not redirect.
    expect(setLocationSpy).not.toHaveBeenCalled();
    expect(api.createAssessment).not.toHaveBeenCalled();
  });

  it("Sign action issues updateAssessment then signAssessment for the same id", async () => {
    api.updateAssessment.mockResolvedValue(EXISTING_ASSESSMENT);
    api.signAssessment.mockResolvedValue({
      ...EXISTING_ASSESSMENT,
      signedAt: "2026-04-25T10:00:00.000Z",
    });

    render(<PhysioInitialAssessment />);
    await waitFor(() =>
      expect(screen.getByTestId("textarea-chief-complaint"))
        .toHaveValue("Right shoulder pain after fall"),
    );

    fireEvent.click(screen.getByTestId("btn-sign-assessment"));

    await waitFor(() => expect(api.signAssessment).toHaveBeenCalledTimes(1));
    expect(api.updateAssessment).toHaveBeenCalledTimes(1);
    expect(api.updateAssessment.mock.calls[0][0]).toBe(EXISTING_ASSESSMENT.id);
    expect(api.signAssessment.mock.calls[0][0]).toBe(EXISTING_ASSESSMENT.id);

    // Sign endpoint takes no body.
    expect(api.signAssessment.mock.calls[0].length).toBe(1);

    // The pre-sign update body must still not include signedAt.
    const updateBody = api.updateAssessment.mock.calls[0][1] as Record<string, unknown>;
    expect(updateBody).not.toHaveProperty("signedAt");
  });
});

describe("Task #1096: <PhysioInitialAssessment /> — specialty auto-pick", () => {
  const CONFIG = {
    musculoskeletal: ["NPRS", "OKS"],
    neurological: ["NPRS", "BBS"],
  };

  it("pre-selects the specialty derived from the episode's ICD-10", async () => {
    api.getOutcomeScoreConfig.mockResolvedValue({ physioOutcomeScoreConfig: CONFIG });
    // ICD-10 G-chapter → neurological.
    api.getEpisode.mockResolvedValue({
      id: EPISODE_ID,
      referralId: null,
      bodyRegion: null,
      diagnosis: "Parkinson's disease",
      icd10Primary: "G20",
      specialty: null,
    });

    render(<PhysioInitialAssessment />);

    // The specialty filter lives inside the collapsible "Outcome
    // measures" section, which is collapsed by default — expand it.
    const section = await screen.findByTestId("section-outcomes");
    fireEvent.click(section.querySelector("button")!);

    const trigger = await screen.findByTestId("select-physio-outcome-specialty");
    await waitFor(() => expect(trigger).toHaveTextContent("neurological"));
  });

  it("leaves the union default when nothing matches a configured specialty", async () => {
    api.getOutcomeScoreConfig.mockResolvedValue({ physioOutcomeScoreConfig: CONFIG });
    api.getEpisode.mockResolvedValue({
      id: EPISODE_ID,
      referralId: null,
      bodyRegion: null,
      diagnosis: null,
      icd10Primary: null,
      specialty: null,
    });

    render(<PhysioInitialAssessment />);

    const section = await screen.findByTestId("section-outcomes");
    fireEvent.click(section.querySelector("button")!);

    const trigger = await screen.findByTestId("select-physio-outcome-specialty");
    expect(trigger).toHaveTextContent("All enabled instruments");
  });
});

describe("Task #1083: <PhysioInitialAssessment /> — AI suggest button", () => {
  it("calls suggestAssessmentTools with the chief complaint as body_region", async () => {
    api.ai.mockResolvedValue({
      data: {
        special_tests: ["Hawkins-Kennedy", "Empty can"],
        outcome_measures: ["DASH"],
        icd10_suggestion: { code: "M75.1", description: "Rotator cuff tear" },
        red_flag_screens: [],
      },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 21,
    });

    render(<PhysioInitialAssessment />);

    // The AI button is gated on a non-empty chief complaint.
    fireEvent.change(screen.getByTestId("textarea-chief-complaint"), {
      target: { value: "Right shoulder pain after fall" },
    });

    fireEvent.click(screen.getByTestId("btn-ai-suggest"));

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "suggestAssessmentTools",
        expect.objectContaining({
          body_region: "Right shoulder pain after fall",
          diagnosis_text: "Right shoulder pain after fall",
        }),
      );
    });

    // The suggestions panel renders inside our AI insight card stub.
    expect(await screen.findByTestId("ai-insight-card")).toBeInTheDocument();
  });
});

describe("Task #1896: <PhysioInitialAssessment /> — sign INVALID_BODY surfacing", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), assessmentId: "42" };
    api.getAssessment.mockResolvedValue(EXISTING_ASSESSMENT);
  });

  it("toast description names the offending field when sign returns INVALID_BODY", async () => {
    api.updateAssessment.mockResolvedValue(EXISTING_ASSESSMENT);
    api.signAssessment.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            chiefComplaint: { _errors: ["Required"] },
          },
        },
      }),
    );

    render(<PhysioInitialAssessment />);
    await waitFor(() =>
      expect(screen.getByTestId("textarea-chief-complaint"))
        .toHaveValue("Right shoulder pain after fall"),
    );

    fireEvent.click(screen.getByTestId("btn-sign-assessment"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Sign failed",
          variant: "destructive",
          description: expect.stringContaining("chiefComplaint"),
        }),
      );
    });
  });
});
