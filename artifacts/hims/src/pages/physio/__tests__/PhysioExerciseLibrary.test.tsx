import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1091 — the exercise library save (create/edit) must surface
// the field the server rejected (INVALID_BODY) instead of the bare
// (e as Error).message toast.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useLocation: () => ["/physio/library", vi.fn()],
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

vi.mock("../components/ExerciseCard", () => ({
  ExerciseCard: ({ exercise, onDelete }: {
    exercise: { id?: number; exerciseName?: string };
    onDelete?: (ex: unknown) => void;
  }) => (
    <div data-testid={`stub-exercise-card-${exercise?.id}`}>
      <span>{exercise?.exerciseName}</span>
      {onDelete && (
        <button
          data-testid={`stub-exercise-delete-${exercise?.id}`}
          onClick={() => onDelete(exercise)}
        >
          delete
        </button>
      )}
    </div>
  ),
}));

const { api } = vi.hoisted(() => ({
  api: {
    listLibraryExercises: vi.fn(),
    createLibraryExercise: vi.fn(),
    updateLibraryExercise: vi.fn(),
    deleteLibraryExercise: vi.fn(),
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

import PhysioExerciseLibrary from "../PhysioExerciseLibrary";

beforeEach(() => {
  toastSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  api.listLibraryExercises.mockResolvedValue({ exercises: [] });
});

afterEach(() => {
  cleanup();
});

describe("Task #1091: <PhysioExerciseLibrary /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.createLibraryExercise.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            exerciseName: { _errors: ["String too long"] },
          },
        },
      }),
    );

    render(<PhysioExerciseLibrary />);

    fireEvent.click(screen.getByTestId("button-physio-library-new"));

    fireEvent.change(screen.getByTestId("input-library-name"), {
      target: { value: "Standing hamstring stretch" },
    });

    fireEvent.click(screen.getByTestId("button-library-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("exerciseName"),
        }),
      );
    });
  });
});

describe("Task #1896: <PhysioExerciseLibrary /> — delete INVALID_BODY surfacing", () => {
  it("toast description names the offending field when delete returns INVALID_BODY", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    api.listLibraryExercises.mockResolvedValue({
      exercises: [{ id: 7, exerciseName: "Standing hamstring stretch" }],
    });
    api.deleteLibraryExercise.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            exerciseId: { _errors: ["Invalid id"] },
          },
        },
      }),
    );

    render(<PhysioExerciseLibrary />);

    fireEvent.click(await screen.findByTestId("stub-exercise-delete-7"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Delete failed",
          variant: "destructive",
          description: expect.stringContaining("exerciseId"),
        }),
      );
    });

    confirmSpy.mockRestore();
  });
});
