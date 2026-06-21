import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

/**
 * Task #1058 — physio AI payload contract tests.
 *
 * The physio frontend pages talk to the AI backend through
 * `physioApi.ai(fn, body)`. Each page hand-builds the request body and
 * hand-maps the response into local React state. If either side of that
 * contract drifts from the backend `AiPlan` / `AiSoap` shapes
 * (artifacts/api-server/src/services/physio/aiTypes.ts), the AI features
 * silently degrade — the request omits a key the backend keys off, or a
 * returned field never lands in the form.
 *
 * These tests pin both halves of the contract for the three AI surfaces:
 *
 *   1. PhysioTreatmentPlan  — generateTreatmentPlan request shape +
 *                             AiPlan → form-state mapping (applyAiDraft).
 *   2. PhysioSessionNote    — generateSoapNotes request shape +
 *                             AiSoap → SOAP-field mapping (applyAiSoap).
 *   3. PhysioAiSoapReview   — generateSoapNotes regenerate request shape +
 *                             AiSoap → draft-field mapping (handleRegenerate).
 *
 * We render the real pages so the actual handlers run; only the network
 * (`physioApi`), routing (`wouter`), toasts, and two presentational
 * wrappers are stubbed.
 */

// ── Toast ────────────────────────────────────────────────────────────
const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

// ── Routing ──────────────────────────────────────────────────────────
// `useParams` / `useLocation` are read at render time; the page never
// needs a real Router for these tests. `routeParams` is mutated per-test
// before render so each page sees the ids it expects.
const { routeParams, setLocationSpy } = vi.hoisted(() => ({
  routeParams: { current: {} as Record<string, string> },
  setLocationSpy: vi.fn(),
}));
vi.mock("wouter", () => ({
  useParams: () => routeParams.current,
  useLocation: () => ["/", setLocationSpy] as const,
}));

// ── Network ──────────────────────────────────────────────────────────
const { api } = vi.hoisted(() => ({
  api: {
    ai: vi.fn(),
    getPlan: vi.fn(),
    createPlan: vi.fn(),
    updatePlan: vi.fn(),
    getSession: vi.fn(),
    createSession: vi.fn(),
    updateSession: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({ physioApi: api }));

// ── Presentational stubs ─────────────────────────────────────────────
// PhysioSubNav pulls in wouter <Link> + a bell menu we don't care about.
vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => null,
}));
// AiInsightCard wraps the page-supplied `content` (which holds the
// Apply button); render the content through so the button is clickable.
vi.mock("../components/AiInsightCard", () => ({
  AiInsightCard: ({ content }: { content: React.ReactNode }) => (
    <div data-testid="ai-insight-card">{content}</div>
  ),
}));

import PhysioTreatmentPlan from "../PhysioTreatmentPlan";
import PhysioSessionNote from "../PhysioSessionNote";
import PhysioAiSoapReview from "../PhysioAiSoapReview";

// `physioApi.ai` resolves with the `{ data, source, modelUsed, latencyMs }`
// envelope the real client returns; helper keeps the wrapper consistent.
function aiEnvelope<T>(data: T) {
  return { data, source: "service", modelUsed: "gemma4", latencyMs: 12 };
}

beforeEach(() => {
  routeParams.current = {};
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  api.ai.mockReset();
  api.getPlan.mockReset();
  api.createPlan.mockReset();
  api.updatePlan.mockReset();
  api.getSession.mockReset();
  api.createSession.mockReset();
  api.updateSession.mockReset();
});

afterEach(() => {
  cleanup();
});

// ─────────────────────────────────────────────────────────────────────
// 1. PhysioTreatmentPlan — generateTreatmentPlan
// ─────────────────────────────────────────────────────────────────────
describe("PhysioTreatmentPlan — generateTreatmentPlan contract", () => {
  // A complete AiPlan as the backend would return it (aiTypes.ts).
  const fullAiPlan = {
    model_used: "gemma4",
    problems_list: ["Reduced knee flexion ROM", "Quadriceps weakness"],
    short_term_goals: [
      { goal: "Achieve 90° knee flexion", target_value: 90, target_unit: "deg", target_weeks: 2 },
    ],
    long_term_goals: [
      { goal: "Return to running", target_value: 5, target_unit: "km", target_weeks: 8 },
    ],
    recommended_interventions: [
      { type: "Manual therapy", rationale: "Improve joint mobility", frequency: "2x/wk" },
      { type: "Strengthening", rationale: "Restore quads strength", frequency: "3x/wk" },
    ],
    suggested_exercises: [],
    session_frequency_per_week: 4,
    programme_duration_weeks: 9,
    precautions_to_highlight: ["Avoid deep squats", "No impact loading for 4 weeks"],
    hep_recommended: true,
  };

  it("sends episode_id + current_problems and maps the full AiPlan into the form", async () => {
    routeParams.current = { episodeId: "42" };
    api.ai.mockResolvedValue(aiEnvelope(fullAiPlan));

    render(<PhysioTreatmentPlan />);

    // Type a problem so current_problems is non-empty (handleAiGenerate
    // filters out blank rows).
    fireEvent.change(screen.getByTestId("input-problem-0"), {
      target: { value: "Post-op knee stiffness" },
    });

    fireEvent.click(screen.getByRole("button", { name: /ai assist/i }));

    // ── Request contract ──────────────────────────────────────────
    await waitFor(() => expect(api.ai).toHaveBeenCalledTimes(1));
    const [fn, body] = api.ai.mock.calls[0]!;
    expect(fn).toBe("generateTreatmentPlan");
    expect(body).toHaveProperty("episode_id", 42);
    expect(body).toHaveProperty("current_problems");
    expect(body.current_problems).toEqual(["Post-op knee stiffness"]);

    // ── Apply the draft → response mapping ────────────────────────
    const applyBtn = await screen.findByRole("button", { name: /apply ai draft/i });
    fireEvent.click(applyBtn);

    // problems_list → problem inputs
    await waitFor(() =>
      expect(screen.getByTestId("input-problem-0")).toHaveValue("Reduced knee flexion ROM"),
    );
    expect(screen.getByTestId("input-problem-1")).toHaveValue("Quadriceps weakness");

    // short/long goals → goal description inputs
    expect(screen.getByTestId("input-stg-goal-0")).toHaveValue("Achieve 90° knee flexion");
    expect(screen.getByTestId("input-ltg-goal-0")).toHaveValue("Return to running");

    // session_frequency_per_week / programme_duration_weeks → schedule
    expect(screen.getByTestId("input-plan-frequency")).toHaveValue(4);
    expect(screen.getByTestId("input-plan-duration")).toHaveValue(9);

    // hep_recommended → HEP checkbox
    expect(screen.getByTestId("checkbox-plan-hep")).toBeChecked();

    // precautions_to_highlight → precautions textarea (newline-joined)
    expect(screen.getByTestId("textarea-plan-precautions")).toHaveValue(
      "Avoid deep squats\nNo impact loading for 4 weeks",
    );
  });

  it("surfaces a destructive toast (no crash) when the AI call fails", async () => {
    routeParams.current = { episodeId: "7" };
    api.ai.mockRejectedValue(new Error("AI down"));

    render(<PhysioTreatmentPlan />);
    fireEvent.click(screen.getByRole("button", { name: /ai assist/i }));

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: "AI unavailable", variant: "destructive" }),
      ),
    );
    // No draft section appeared.
    expect(screen.queryByRole("button", { name: /apply ai draft/i })).not.toBeInTheDocument();
  });
});

// ─────────────────────────────────────────────────────────────────────
// 2. PhysioSessionNote — generateSoapNotes
// ─────────────────────────────────────────────────────────────────────
describe("PhysioSessionNote — generateSoapNotes contract", () => {
  const fullAiSoap = {
    model_used: "gemma4",
    subjective: "Patient reports reduced pain since last visit.",
    objective: "Knee flexion improved to 100°.",
    assessment: "Progressing as expected.",
    plan: "Continue strengthening, add proprioception drills.",
    progress_status: "on_track" as const,
    adverse_reaction_detected: false,
    adverse_reaction_detail: "",
  };

  it("sends transcript + session_context and maps the AiSoap reply into the SOAP draft", async () => {
    // New session (no sessionId) so the page renders without a getSession call.
    routeParams.current = { episodeId: "55" };
    api.ai.mockResolvedValue(aiEnvelope(fullAiSoap));

    render(<PhysioSessionNote />);

    // Fill the subjective notes (becomes `transcript`) and pick a pain
    // score (becomes session_context.pain_score).
    fireEvent.change(screen.getByTestId("textarea-session-subjective"), {
      target: { value: "Doing better, less stiffness in the morning." },
    });
    // Pain slider buttons are 0..10; click "3".
    fireEvent.click(screen.getByTestId("pain-slider").querySelectorAll("button")[3]!);

    fireEvent.click(screen.getByRole("button", { name: /ai soap/i }));

    // ── Request contract ──────────────────────────────────────────
    await waitFor(() => expect(api.ai).toHaveBeenCalledTimes(1));
    const [fn, body] = api.ai.mock.calls[0]!;
    expect(fn).toBe("generateSoapNotes");
    expect(body).toHaveProperty("episode_id", 55);
    expect(body).toHaveProperty("transcript", "Doing better, less stiffness in the morning.");
    expect(body).toHaveProperty("session_context");
    const ctx = body.session_context as Record<string, unknown>;
    expect(ctx).toHaveProperty("treatments");
    expect(Array.isArray(ctx.treatments)).toBe(true);
    expect(ctx).toHaveProperty("pain_score", 3);

    // ── Apply the draft → SOAP fields ─────────────────────────────
    const applyBtn = await screen.findByRole("button", { name: /apply to soap fields/i });
    fireEvent.click(applyBtn);

    await waitFor(() =>
      expect(screen.getByTestId("textarea-soap-s")).toHaveValue(fullAiSoap.subjective),
    );
    expect(screen.getByTestId("textarea-soap-o")).toHaveValue(fullAiSoap.objective);
    expect(screen.getByTestId("textarea-soap-a")).toHaveValue(fullAiSoap.assessment);
    expect(screen.getByTestId("textarea-soap-p")).toHaveValue(fullAiSoap.plan);
  });

  it("tolerates a partial AiSoap reply (missing keys default to empty strings)", async () => {
    routeParams.current = { episodeId: "55" };
    // Backend returns only subjective + plan; objective/assessment absent.
    api.ai.mockResolvedValue(
      aiEnvelope({ model_used: "gemma4", subjective: "Just the S.", plan: "Just the P." }),
    );

    render(<PhysioSessionNote />);
    fireEvent.click(screen.getByRole("button", { name: /ai soap/i }));

    const applyBtn = await screen.findByRole("button", { name: /apply to soap fields/i });
    fireEvent.click(applyBtn);

    await waitFor(() =>
      expect(screen.getByTestId("textarea-soap-s")).toHaveValue("Just the S."),
    );
    expect(screen.getByTestId("textarea-soap-p")).toHaveValue("Just the P.");
    // Missing fields must not become "undefined" strings.
    expect(screen.getByTestId("textarea-soap-o")).toHaveValue("");
    expect(screen.getByTestId("textarea-soap-a")).toHaveValue("");
  });
});

// ─────────────────────────────────────────────────────────────────────
// 3. PhysioAiSoapReview — generateSoapNotes (regenerate)
// ─────────────────────────────────────────────────────────────────────
describe("PhysioAiSoapReview — generateSoapNotes regenerate contract", () => {
  const sessionRow = {
    id: 901,
    episodeId: 55,
    sessionNumber: 3,
    sessionDate: "2026-06-20",
    painScore: 5,
    subjectiveNotes: "Therapist note: tolerating load.",
    medasrTranscript: "Transcribed: patient says knee feels stronger.",
    signedAt: null,
    aiSoapDraft: null,
  };

  it("regenerate sends transcript + session_context and maps the AiSoap reply into the draft", async () => {
    routeParams.current = { episodeId: "55", sessionId: "901" };
    api.getSession.mockResolvedValue(sessionRow);
    api.ai.mockResolvedValue(
      aiEnvelope({
        model_used: "gemma4",
        subjective: "Regenerated S.",
        objective: "Regenerated O.",
        assessment: "Regenerated A.",
        plan: "Regenerated P.",
        progress_status: "ahead",
        adverse_reaction_detected: false,
        adverse_reaction_detail: "",
      }),
    );

    render(<PhysioAiSoapReview />);

    // Wait for the session to load (the regenerate button appears once
    // loading resolves).
    const regenBtn = await screen.findByRole("button", { name: /regenerate/i });
    fireEvent.click(regenBtn);

    // ── Request contract ──────────────────────────────────────────
    await waitFor(() => expect(api.ai).toHaveBeenCalledTimes(1));
    const [fn, body] = api.ai.mock.calls[0]!;
    expect(fn).toBe("generateSoapNotes");
    expect(body).toHaveProperty("episode_id", 55);
    expect(body).toHaveProperty("session_id", 901);
    // Prefers the MedASR transcript over therapist subjective notes.
    expect(body).toHaveProperty("transcript", sessionRow.medasrTranscript);
    expect(body).toHaveProperty("session_context");
    expect((body.session_context as Record<string, unknown>).pain_score).toBe(5);

    // ── Response → editable draft textareas ───────────────────────
    await waitFor(() =>
      expect(screen.getByTestId("textarea-ai-soap-s")).toHaveValue("Regenerated S."),
    );
    expect(screen.getByTestId("textarea-ai-soap-o")).toHaveValue("Regenerated O.");
    expect(screen.getByTestId("textarea-ai-soap-a")).toHaveValue("Regenerated A.");
    expect(screen.getByTestId("textarea-ai-soap-p")).toHaveValue("Regenerated P.");
  });

  it("falls back to subjectiveNotes for the transcript when no MedASR transcript exists", async () => {
    routeParams.current = { episodeId: "55", sessionId: "902" };
    api.getSession.mockResolvedValue({
      ...sessionRow,
      id: 902,
      medasrTranscript: null,
    });
    api.ai.mockResolvedValue(
      aiEnvelope({ model_used: "gemma4", subjective: "S", objective: "", assessment: "", plan: "" }),
    );

    render(<PhysioAiSoapReview />);
    const regenBtn = await screen.findByRole("button", { name: /regenerate/i });
    fireEvent.click(regenBtn);

    await waitFor(() => expect(api.ai).toHaveBeenCalledTimes(1));
    const [, body] = api.ai.mock.calls[0]!;
    expect(body).toHaveProperty("transcript", sessionRow.subjectiveNotes);
  });
});
