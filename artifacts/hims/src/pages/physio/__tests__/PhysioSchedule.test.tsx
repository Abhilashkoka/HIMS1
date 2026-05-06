import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

// Task #1208 — `/physio/schedule?appointmentId=N` deep link from the
// inbox should: switch the day picker to the appointment's date,
// scroll + ring the matching row, fade after a couple of seconds, and
// fall back to today + toast on unknown / cancelled ids.

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  if (typeof proto.scrollIntoView !== "function") {
    proto.scrollIntoView = () => undefined;
  }
  if (typeof proto.hasPointerCapture !== "function") {
    proto.hasPointerCapture = () => false;
  }
  if (typeof proto.releasePointerCapture !== "function") {
    proto.releasePointerCapture = () => undefined;
  }
  if (typeof proto.setPointerCapture !== "function") {
    proto.setPointerCapture = () => undefined;
  }
});

const { api } = vi.hoisted(() => ({
  api: {
    listAppointments: vi.fn(),
    getAppointment: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: api,
}));

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

// Wouter's `useSearch` listens to its own router's location events
// rather than re-reading `window.location.search` each render, which
// makes `window.history.replaceState` between tests unreliable. Stub
// it from a mutable holder so each test can swap in its own query
// string deterministically. `vi.hoisted` is required so the holder
// exists when the hoisted `vi.mock` factory runs at import time.
const { searchHolder } = vi.hoisted(() => ({
  searchHolder: { value: "" } as { value: string },
}));
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useSearch: () => searchHolder.value,
  };
});

import PhysioSchedule from "../PhysioSchedule";

const TODAY = new Date().toISOString().slice(0, 10);
const FUTURE = (() => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 3);
  return d.toISOString().slice(0, 10);
})();

function appt(overrides: Partial<{
  id: number;
  appointmentDate: string;
  startTime: string;
  patientId: number;
  appointmentStatus: "scheduled" | "completed" | "cancelled" | "no_show";
}>) {
  return {
    id: overrides.id ?? 1,
    orgId: 1,
    branchId: null,
    episodeId: null,
    patientId: overrides.patientId ?? 100,
    physioId: null,
    appointmentType: "session" as const,
    appointmentDate: overrides.appointmentDate ?? TODAY,
    startTime: overrides.startTime ?? "09:00:00",
    endTime: null,
    durationMinutes: 30,
    appointmentStatus: overrides.appointmentStatus ?? "scheduled",
    sessionNoteId: null,
    billingInvoiceId: null,
    cancellationReason: null,
    noShowRiskScore: null,
    lateByMinutes: null,
    createdBy: null,
    createdAt: "2026-05-05T00:00:00Z",
    updatedAt: "2026-05-05T00:00:00Z",
    patientName: null,
    physioName: null,
  };
}

beforeEach(() => {
  toastSpy.mockReset();
  api.listAppointments.mockReset();
  api.getAppointment.mockReset();
  searchHolder.value = "";
  // Default: empty schedule, so individual tests can override per-day.
  api.listAppointments.mockResolvedValue({
    appointments: [],
    limit: 500,
    offset: 0,
  });
});

afterEach(() => {
  cleanup();
});

describe("Task #1208: <PhysioSchedule /> — deep link highlight", () => {
  it("switches the day picker to the appointment's date and rings the row", async () => {
    api.getAppointment.mockResolvedValue(
      appt({ id: 42, appointmentDate: FUTURE, startTime: "14:30:00" }),
    );
    api.listAppointments.mockImplementation(async (params: Record<string, string>) => {
      // Day-scoped query is `from === to`; the week-strip query has a range.
      if (params.from === FUTURE && params.to === FUTURE) {
        return {
          appointments: [
            appt({ id: 42, appointmentDate: FUTURE, startTime: "14:30:00", patientId: 700 }),
            appt({ id: 43, appointmentDate: FUTURE, startTime: "15:00:00", patientId: 701 }),
          ],
          limit: 500,
          offset: 0,
        };
      }
      return { appointments: [], limit: 500, offset: 0 };
    });

    searchHolder.value = "appointmentId=42";
    render(<PhysioSchedule />);

    // The deep-link target row should land on the page once the
    // day's appointments resolve. Locked-in by data-highlighted so
    // we're not asserting on tailwind class names.
    const target = await screen.findByTestId("row-physio-appointment-42");
    await waitFor(() => {
      expect(target.getAttribute("data-highlighted")).toBe("true");
    });

    // The day picker itself flipped to the appointment's date.
    const dayInput = screen.getByTestId("input-physio-schedule-day") as HTMLInputElement;
    expect(dayInput.value).toBe(FUTURE);

    // Sibling rows on the same day are not highlighted.
    expect(
      screen.getByTestId("row-physio-appointment-43").getAttribute("data-highlighted"),
    ).toBeNull();

    // No "couldn't find" / "cancelled" toast on the happy path.
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it("clears the highlight after a short fade window", async () => {
    api.getAppointment.mockResolvedValue(
      appt({ id: 77, appointmentDate: TODAY, startTime: "10:00:00" }),
    );
    api.listAppointments.mockResolvedValue({
      appointments: [appt({ id: 77, appointmentDate: TODAY, startTime: "10:00:00" })],
      limit: 500,
      offset: 0,
    });

    searchHolder.value = "appointmentId=77";
    render(<PhysioSchedule />);

    const row = await screen.findByTestId("row-physio-appointment-77");
    await waitFor(() => {
      expect(row.getAttribute("data-highlighted")).toBe("true");
    });

    // Fade window is ~2.5s; allow some slack for the polling loop.
    // The row stays in the DOM, only the highlight comes off.
    await waitFor(
      () => {
        expect(
          screen
            .getByTestId("row-physio-appointment-77")
            .getAttribute("data-highlighted"),
        ).toBeNull();
      },
      { timeout: 4000, interval: 100 },
    );
  });

  it("falls back to today with a toast when the appointment is unknown", async () => {
    api.getAppointment.mockRejectedValue(
      Object.assign(new Error("HTTP_404: Not found"), { status: 404 }),
    );

    searchHolder.value = "appointmentId=999";
    render(<PhysioSchedule />);

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalled();
    });
    const args = toastSpy.mock.calls[0][0] as { title: string };
    expect(args.title).toMatch(/couldn't find/i);

    // Day picker stays on today (the default).
    const dayInput = screen.getByTestId("input-physio-schedule-day") as HTMLInputElement;
    expect(dayInput.value).toBe(TODAY);
  });

  it("shows a 'Jump to today' button after deep-linking to a past day and snaps back when clicked", async () => {
    // Task #1224 — picking up the deep-link to a past appointment
    // (e.g. a late-arrival notification opened the next morning)
    // should surface a one-tap way back to today's schedule. The
    // button must NOT appear when the picker is already on today.
    const PAST = (() => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() - 7);
      return d.toISOString().slice(0, 10);
    })();
    api.getAppointment.mockResolvedValue(
      appt({ id: 88, appointmentDate: PAST, startTime: "09:00:00" }),
    );
    api.listAppointments.mockImplementation(async (params: Record<string, string>) => {
      if (params.from === PAST && params.to === PAST) {
        return {
          appointments: [appt({ id: 88, appointmentDate: PAST, startTime: "09:00:00" })],
          limit: 500,
          offset: 0,
        };
      }
      return { appointments: [], limit: 500, offset: 0 };
    });

    searchHolder.value = "appointmentId=88";
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<PhysioSchedule />);

    // Wait until the deep-link jump has flipped the day picker.
    await waitFor(() => {
      const dayInput = screen.getByTestId(
        "input-physio-schedule-day",
      ) as HTMLInputElement;
      expect(dayInput.value).toBe(PAST);
    });

    const jump = screen.getByTestId("button-physio-schedule-jump-today");
    expect(jump).toBeTruthy();

    await user.click(jump);

    await waitFor(() => {
      const dayInput = screen.getByTestId(
        "input-physio-schedule-day",
      ) as HTMLInputElement;
      expect(dayInput.value).toBe(TODAY);
    });

    // Once we're back on today, the button hides itself.
    expect(
      screen.queryByTestId("button-physio-schedule-jump-today"),
    ).toBeNull();
  });

  it("does not render 'Jump to today' on the default (today) view", async () => {
    render(<PhysioSchedule />);
    // Wait for the initial load so the day picker has settled.
    await waitFor(() => {
      expect(api.listAppointments).toHaveBeenCalled();
    });
    expect(
      screen.queryByTestId("button-physio-schedule-jump-today"),
    ).toBeNull();
  });

  it("falls back to today with a toast when the appointment is cancelled", async () => {
    api.getAppointment.mockResolvedValue(
      appt({
        id: 55,
        appointmentDate: FUTURE,
        startTime: "11:00:00",
        appointmentStatus: "cancelled",
      }),
    );

    searchHolder.value = "appointmentId=55";
    render(<PhysioSchedule />);

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalled();
    });
    const args = toastSpy.mock.calls[0][0] as { title: string };
    expect(args.title).toMatch(/cancelled/i);

    const dayInput = screen.getByTestId("input-physio-schedule-day") as HTMLInputElement;
    expect(dayInput.value).toBe(TODAY);
    // No row carries the highlight on a fall-back.
    expect(document.querySelector('[data-highlighted="true"]')).toBeNull();
  });
});
