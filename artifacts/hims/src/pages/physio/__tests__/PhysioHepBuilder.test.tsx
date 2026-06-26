import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1083 — lock down the Phase 6 HEP Builder page so the payload
// shape stays correct: never server-controlled hepStatus / hepVersion
// / portalToken, the exercises array always carries displayOrder.
//
// Task #1078 — "Save draft" now edits an existing, active, not-yet-sent
// HEP IN PLACE (updateHep / PUT) without bumping the version. A brand
// new HEP, or one that has already been sent, still goes through
// createHep (POST) which supersedes the prior active version. The
// explicit "Publish new version" button always creates a fresh version.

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
    useLocation: () => ["/physio/episodes/11/hep/new", setLocationSpy],
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

vi.mock("../components/HepComplianceBar", () => ({
  HepComplianceBar: () => <div data-testid="stub-hep-compliance-bar" />,
}));

// The full ExerciseCard is heavy — stub it with the minimum hooks the
// HepBuilder page actually wires (add from library, remove a draft).
vi.mock("../components/ExerciseCard", () => ({
  ExerciseCard: ({ variant, exercise, onAdd, onRemove, testId }: {
    variant: "library" | "prescribed";
    exercise: { exerciseName?: string };
    onAdd?: (ex: unknown) => void;
    onRemove?: () => void;
    testId?: string;
  }) => (
    <div data-testid={testId ?? `stub-exercise-card-${variant}`}>
      <span>{exercise?.exerciseName}</span>
      {variant === "library" && onAdd && (
        <button data-testid={`${testId}-add`} onClick={() => onAdd(exercise)}>add</button>
      )}
      {variant === "prescribed" && onRemove && (
        <button data-testid={`${testId}-remove`} onClick={onRemove}>remove</button>
      )}
    </div>
  ),
}));

const { api } = vi.hoisted(() => ({
  api: {
    getHep: vi.fn(),
    createHep: vi.fn(),
    updateHep: vi.fn(),
    sendHep: vi.fn(),
    listLibraryExercises: vi.fn(),
    listHepCompliance: vi.fn(),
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

import PhysioHepBuilder from "../PhysioHepBuilder";

const EPISODE_ID = 11;

const EXISTING_HEP = {
  id: 55,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: 5,
  physioId: null,
  hepName: "Knee post-op week 1",
  overallFrequency: "2x daily",
  validUntil: "2026-06-01",
  specialInstructions: "Stop if sharp pain.",
  hepVersion: 2,
  hepStatus: "active",
  sentToPatient: false,
  portalToken: "55.deadbeef",
  createdAt: "2026-04-20T10:00:00.000Z",
  exercises: [
    {
      id: 9001,
      hepId: 55,
      exerciseLibraryId: 1,
      exerciseName: "Quad set",
      description: "Straight-leg quad activation",
      sets: 3,
      reps: 10,
      holdSeconds: 5,
      frequencyPerDay: 3,
      restBetweenSets: 30,
      bodyPosition: "Long sit",
      equipmentNeeded: null,
      imageUrl: null,
      videoUrl: null,
      therapistNotes: null,
      painLimit: null,
      displayOrder: 1,
      createdAt: "2026-04-20T10:00:00.000Z",
    },
  ],
};

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  mockParams = { episodeId: String(EPISODE_ID) };
  api.listLibraryExercises.mockResolvedValue({ exercises: [] });
  api.listHepCompliance.mockResolvedValue({ logs: [] });
});

afterEach(() => {
  cleanup();
});

describe("Task #1083: <PhysioHepBuilder /> — create flow", () => {
  it("POSTs episodeId + exercises with displayOrder (never hepStatus / hepVersion / portalToken)", async () => {
    api.createHep.mockResolvedValue({ ...EXISTING_HEP, id: 100, hepVersion: 1 });

    render(<PhysioHepBuilder />);
    await waitFor(() => expect(api.listLibraryExercises).toHaveBeenCalled());

    // Add a custom exercise so the save can proceed.
    fireEvent.click(screen.getByTestId("button-hep-add-custom"));
    fireEvent.change(screen.getByTestId("input-hep-name"), {
      target: { value: "Knee post-op week 1" },
    });
    fireEvent.change(screen.getByTestId("input-hep-frequency"), {
      target: { value: "2x daily" },
    });

    fireEvent.click(screen.getByTestId("button-hep-save"));

    await waitFor(() => expect(api.createHep).toHaveBeenCalledTimes(1));
    expect(api.updateHep).not.toHaveBeenCalled();

    const body = api.createHep.mock.calls[0][0] as Record<string, unknown>;
    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.hepName).toBe("Knee post-op week 1");
    expect(body.overallFrequency).toBe("2x daily");
    expect(Array.isArray(body.exercises)).toBe(true);
    const exercises = body.exercises as Array<Record<string, unknown>>;
    expect(exercises).toHaveLength(1);
    expect(exercises[0].displayOrder).toBe(1);
    expect(exercises[0].exerciseName).toBe("Custom exercise");

    // Server-controlled fields must never be sent.
    expect(body).not.toHaveProperty("hepStatus");
    expect(body).not.toHaveProperty("hepVersion");
    expect(body).not.toHaveProperty("portalToken");
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("orgId");
    expect(body).not.toHaveProperty("patientId");
    expect(body).not.toHaveProperty("physioId");
    expect(body).not.toHaveProperty("createdAt");

    // After save, the page redirects to the new HEP id.
    await waitFor(() => {
      expect(setLocationSpy).toHaveBeenCalledWith(
        `/physio/episodes/${EPISODE_ID}/hep/100`,
        { replace: true },
      );
    });
  });
});

describe("Task #1083: <PhysioHepBuilder /> — edit flow", () => {
  beforeEach(() => {
    mockParams = { episodeId: String(EPISODE_ID), hepId: "55" };
    api.getHep.mockResolvedValue(EXISTING_HEP);
  });

  it("Task #1078: Save draft on an active, unsent HEP edits in place via updateHep (no version bump)", async () => {
    api.updateHep.mockResolvedValue({ ...EXISTING_HEP });

    render(<PhysioHepBuilder />);
    await waitFor(() =>
      expect(screen.getByTestId("input-hep-name"))
        .toHaveValue("Knee post-op week 1"),
    );

    fireEvent.click(screen.getByTestId("button-hep-save"));

    await waitFor(() => expect(api.updateHep).toHaveBeenCalledTimes(1));
    // In-place edit — the create endpoint must NOT be touched, so the
    // version is not bumped and the row is not redirected away.
    expect(api.createHep).not.toHaveBeenCalled();

    const [id, body] = api.updateHep.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(EXISTING_HEP.id);
    // The PUT /hep/:id schema is strict and rejects `episodeId` (a
    // create-only field) — the builder must strip it from the in-place
    // update payload or the request 400s.
    expect(body).not.toHaveProperty("episodeId");
    expect(body.hepName).toBe("Knee post-op week 1");
    const exercises = body.exercises as Array<Record<string, unknown>>;
    expect(exercises).toHaveLength(1);
    expect(exercises[0].exerciseName).toBe("Quad set");
    expect(exercises[0].displayOrder).toBe(1);
    // The server hep id must never be echoed back inside the exercise
    // body — the server re-mints the exercise rows.
    expect(exercises[0]).not.toHaveProperty("id");
    expect(exercises[0]).not.toHaveProperty("hepId");

    expect(body).not.toHaveProperty("hepStatus");
    expect(body).not.toHaveProperty("hepVersion");
    expect(body).not.toHaveProperty("portalToken");

    // In-place save stays on the same HEP — no redirect.
    expect(setLocationSpy).not.toHaveBeenCalled();
  });

  it("Task #1078: Publish new version on an active, unsent HEP calls createHep (bumps the version)", async () => {
    api.createHep.mockResolvedValue({ ...EXISTING_HEP, id: 56, hepVersion: 3 });

    render(<PhysioHepBuilder />);
    await waitFor(() =>
      expect(screen.getByTestId("input-hep-name"))
        .toHaveValue("Knee post-op week 1"),
    );

    fireEvent.click(screen.getByTestId("button-hep-publish"));

    await waitFor(() => expect(api.createHep).toHaveBeenCalledTimes(1));
    expect(api.updateHep).not.toHaveBeenCalled();

    const body = api.createHep.mock.calls[0][0] as Record<string, unknown>;
    expect(body.episodeId).toBe(EPISODE_ID);
    const exercises = body.exercises as Array<Record<string, unknown>>;
    expect(exercises[0].exerciseName).toBe("Quad set");
    expect(body).not.toHaveProperty("hepVersion");

    // Publishing mints a new id, so the page redirects to it.
    await waitFor(() => {
      expect(setLocationSpy).toHaveBeenCalledWith(
        `/physio/episodes/${EPISODE_ID}/hep/56`,
        { replace: true },
      );
    });
  });

  it("Task #1078: Save draft on an already-sent HEP creates a new version (createHep, no updateHep)", async () => {
    mockParams = { episodeId: String(EPISODE_ID), hepId: "55" };
    api.getHep.mockResolvedValue({ ...EXISTING_HEP, sentToPatient: true });
    api.createHep.mockResolvedValue({ ...EXISTING_HEP, id: 57, hepVersion: 3, sentToPatient: false });

    render(<PhysioHepBuilder />);
    await waitFor(() =>
      expect(screen.getByTestId("input-hep-name"))
        .toHaveValue("Knee post-op week 1"),
    );

    // The in-place "Publish new version" button is hidden once sent.
    expect(screen.queryByTestId("button-hep-publish")).toBeNull();

    fireEvent.click(screen.getByTestId("button-hep-save"));

    await waitFor(() => expect(api.createHep).toHaveBeenCalledTimes(1));
    expect(api.updateHep).not.toHaveBeenCalled();
  });

  it("Task #1078: Send on an active, unsent HEP persists edits in place first, then sends", async () => {
    api.updateHep.mockResolvedValue({ ...EXISTING_HEP });
    api.sendHep.mockResolvedValue({ ...EXISTING_HEP, sentToPatient: true });

    render(<PhysioHepBuilder />);
    await waitFor(() =>
      expect(screen.getByTestId("input-hep-name"))
        .toHaveValue("Knee post-op week 1"),
    );

    fireEvent.click(screen.getByTestId("button-hep-send"));

    // Persist edits in place (no version bump) before dispatching.
    await waitFor(() => expect(api.updateHep).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.sendHep).toHaveBeenCalledWith(EXISTING_HEP.id));
    expect(api.createHep).not.toHaveBeenCalled();
  });
});

describe("Task #1083: <PhysioHepBuilder /> — send flow without saved HEP", () => {
  it("Save & send first calls createHep, then sendHep on the new id", async () => {
    api.createHep.mockResolvedValue({ ...EXISTING_HEP, id: 101, hepVersion: 1 });
    api.sendHep.mockResolvedValue({ ...EXISTING_HEP, id: 101, hepStatus: "sent" });

    render(<PhysioHepBuilder />);
    await waitFor(() => expect(api.listLibraryExercises).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("button-hep-add-custom"));

    fireEvent.click(screen.getByTestId("button-hep-send"));

    await waitFor(() => expect(api.createHep).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.sendHep).toHaveBeenCalledWith(101));
    expect(api.updateHep).not.toHaveBeenCalled();
  });
});

describe("Task #1083: <PhysioHepBuilder /> — AI suggestions", () => {
  it("calls suggestHepExercises and accepting a suggestion adds a draft exercise", async () => {
    api.ai.mockResolvedValue({
      data: {
        suggestions: [
          { exerciseName: "Heel slides", sets: 3, reps: 12, holdSeconds: 0, frequencyPerDay: 2 },
        ],
        rationale: "ROM progression",
      },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 21,
    });
    api.createHep.mockResolvedValue({ ...EXISTING_HEP, id: 102 });

    render(<PhysioHepBuilder />);
    await waitFor(() => expect(api.listLibraryExercises).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("button-hep-ai-suggest"));

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "suggestHepExercises",
        expect.objectContaining({ episodeId: EPISODE_ID }),
      );
    });

    fireEvent.click(await screen.findByTestId("hep-ai-suggestion-0"));

    fireEvent.click(screen.getByTestId("button-hep-save"));
    await waitFor(() => expect(api.createHep).toHaveBeenCalled());
    const body = api.createHep.mock.calls[0][0] as Record<string, unknown>;
    const exercises = body.exercises as Array<Record<string, unknown>>;
    expect(exercises).toHaveLength(1);
    expect(exercises[0].exerciseName).toBe("Heel slides");
    expect(exercises[0].sets).toBe(3);
    expect(exercises[0].reps).toBe(12);
    expect(exercises[0].displayOrder).toBe(1);
  });
});

describe("Task #1091: <PhysioHepBuilder /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.createHep.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            hepName: { _errors: ["Required"] },
          },
        },
      }),
    );

    render(<PhysioHepBuilder />);

    fireEvent.click(screen.getByTestId("button-hep-add-custom"));
    fireEvent.change(screen.getByTestId("input-hep-name"), {
      target: { value: "Knee post-op week 1" },
    });

    fireEvent.click(screen.getByTestId("button-hep-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("hepName"),
        }),
      );
    });
  });
});

describe("Task #1896: <PhysioHepBuilder /> — send INVALID_BODY surfacing", () => {
  it("toast description names the offending field when send returns INVALID_BODY", async () => {
    // A brand-new HEP persists via createHep, then dispatches via
    // sendHep. The "Send failed" toast must surface the rejected field
    // when the dispatch endpoint returns INVALID_BODY.
    api.createHep.mockResolvedValue({ ...EXISTING_HEP, id: 101, hepVersion: 1 });
    api.sendHep.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            channel: { _errors: ["Invalid channel"] },
          },
        },
      }),
    );

    render(<PhysioHepBuilder />);
    await waitFor(() => expect(api.listLibraryExercises).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("button-hep-add-custom"));

    fireEvent.click(screen.getByTestId("button-hep-send"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Send failed",
          variant: "destructive",
          description: expect.stringContaining("channel"),
        }),
      );
    });
  });
});
