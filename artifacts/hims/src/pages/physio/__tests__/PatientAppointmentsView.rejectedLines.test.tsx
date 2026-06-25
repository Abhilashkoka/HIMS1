import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/**
 * Task #1265 — end-to-end coverage for the appointments rejected-action notice.
 *
 * Task #1183 gave the appointments portal the same per-action
 * rejected-notice surface the HEP portal got in Task #1132: when a
 * queued confirm / reschedule is replayed on reconnect and the server
 * rejects it with a 4xx, the patient gets one banner line per dropped
 * action that names *which* appointment was lost (date + time) and
 * *why* in plain language. `formatRejectedAppointmentNotice` is
 * unit-tested in isolation, but nothing pinned that
 * `PatientAppointmentsView` actually wires the flush output into
 * distinct `appts-rejected-line-{i}` rows — a regression in the state
 * shape, the render lookup, or the dismiss handler would slip through.
 *
 * Unlike the HEP test (which stubs `flushQueue` directly), this test
 * drives the *real* flush: it seeds a queued confirm + reschedule on
 * disk, then mocks only the POSTs to fail with
 * `APPT_NOT_CONFIRMABLE` / `APPT_NOT_RESCHEDULABLE`. So the whole
 * wiring — enqueue → mount flush → `flushAppointmentQueue` →
 * `setRejected` → `formatRejectedAppointmentNotice` → list rows — is
 * exercised exactly as it runs in the browser.
 */

const portalGet = vi.fn();
const portalPost = vi.fn();

vi.mock("@/lib/physio-portal-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/physio-portal-api")>(
    "@/lib/physio-portal-api",
  );
  return {
    ...actual,
    physioPortalGet: (...args: unknown[]) => portalGet(...args),
    physioPortalPost: (...args: unknown[]) => portalPost(...args),
  };
});

// InstallPrompt touches `window.matchMedia`, which jsdom doesn't ship.
vi.mock("@/components/InstallPrompt", () => ({
  InstallPrompt: () => null,
}));

import {
  describeAppointmentRejectionCode,
  enqueueAppointmentAction,
  formatRejectedDate,
} from "@/lib/physio-portal-offline";
import type {
  PhysioPortalMyAppointment,
  PhysioPortalMyAppointmentsResponse,
} from "@/lib/physio-portal-api";
import PatientAppointmentsView from "../PatientAppointmentsView";

const TOKEN = "tok_appts_rejected_lines";

// Two upcoming appointments — one the patient queued a confirm for,
// one a reschedule. Dates are far in the past so `formatRejectedDate`
// always renders the "Fri 15 Mar 2024"-style label rather than
// "today" / "yesterday", keeping the assertions stable regardless of
// when CI runs. The two rows differ in both date and time so a
// regression that collapsed them into a single line would fail rather
// than pass by coincidence.
const CONFIRM_APPT: PhysioPortalMyAppointment = {
  id: 101,
  appointmentDate: "2024-03-15",
  startTime: "10:00:00",
  endTime: "10:30:00",
  appointmentType: "follow_up",
  appointmentStatus: "scheduled",
  patientConfirmedAt: null,
  rescheduleRequestedAt: null,
  rescheduleRequestReason: null,
};

const RESCHEDULE_APPT: PhysioPortalMyAppointment = {
  id: 202,
  appointmentDate: "2024-04-22",
  startTime: "14:30:00",
  endTime: "15:00:00",
  appointmentType: "review",
  appointmentStatus: "scheduled",
  patientConfirmedAt: null,
  rescheduleRequestedAt: null,
  rescheduleRequestReason: null,
};

function makeAppointments(): PhysioPortalMyAppointmentsResponse {
  return {
    patient: { firstName: "Sam" },
    upcoming: [CONFIRM_APPT, RESCHEDULE_APPT],
    past: [],
  };
}

function renderView() {
  const { hook } = memoryLocation({
    path: `/physio/portal/appointments/${TOKEN}`,
    static: true,
  });
  return render(
    <Router hook={hook}>
      <Route
        path="/physio/portal/appointments/:token"
        component={PatientAppointmentsView}
      />
    </Router>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  portalGet.mockReset();
  portalPost.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("Task #1265: PatientAppointmentsView renders one rejected-action line per dropped queued action", () => {
  it("names the date and time of each rejected confirm / reschedule, then the dismiss button clears the notice", async () => {
    // Seed the offline queue exactly as a patient's offline taps
    // would: a confirm for appt 101 and a reschedule for appt 202.
    // Explicit timestamps fix the replay order so line 0 is the
    // confirm and line 1 is the reschedule.
    enqueueAppointmentAction(TOKEN, { kind: "confirm", apptId: CONFIRM_APPT.id }, 1000);
    enqueueAppointmentAction(
      TOKEN,
      { kind: "reschedule", apptId: RESCHEDULE_APPT.id, reason: "Travelling that day" },
      2000,
    );

    // The page-load GET succeeds, which is what triggers the mount
    // flush of the queued actions.
    portalGet.mockResolvedValue(makeAppointments());

    // Both POSTs fail with a 4xx carrying the appointment-specific
    // reason code, so the real `flushAppointmentQueue` drops each
    // entry and records it as a rejection (Task #1116 semantics).
    portalPost.mockImplementation((url: string) => {
      if (typeof url === "string" && url.endsWith("/confirm")) {
        return Promise.reject({ status: 409, code: "APPT_NOT_CONFIRMABLE" });
      }
      if (typeof url === "string" && url.endsWith("/reschedule")) {
        return Promise.reject({ status: 409, code: "APPT_NOT_RESCHEDULABLE" });
      }
      return Promise.reject({ status: 400, code: "UNEXPECTED" });
    });

    renderView();

    // The rejected notice appears with exactly two list rows — one
    // per dropped action — keyed by index.
    const line0 = await screen.findByTestId("appts-rejected-line-0");
    const line1 = await screen.findByTestId("appts-rejected-line-1");
    expect(screen.getByTestId("appts-rejected-notice")).toBeInTheDocument();
    // No third row leaked in.
    expect(screen.queryByTestId("appts-rejected-line-2")).toBeNull();

    const confirmDate = formatRejectedDate(CONFIRM_APPT.appointmentDate!);
    const rescheduleDate = formatRejectedDate(RESCHEDULE_APPT.appointmentDate!);
    const confirmReason = describeAppointmentRejectionCode("APPT_NOT_CONFIRMABLE");
    const rescheduleReason = describeAppointmentRejectionCode("APPT_NOT_RESCHEDULABLE");
    // Sanity-check: the two reason strings and dates really do differ,
    // so a regression rendering the same line twice would fail below
    // rather than pass by coincidence.
    expect(confirmReason).not.toBeNull();
    expect(rescheduleReason).not.toBeNull();
    expect(confirmReason).not.toEqual(rescheduleReason);
    expect(confirmDate).not.toEqual(rescheduleDate);

    // Line 0 names the confirm appointment's own date + 12-hour time
    // and its own reason — not the reschedule row's.
    expect(line0.textContent).toContain("confirm");
    expect(line0.textContent).toContain(confirmDate);
    expect(line0.textContent).toContain("10:00 AM");
    expect(line0.textContent).toContain(confirmReason!);
    expect(line0.textContent).not.toContain(rescheduleDate);
    expect(line0.textContent).not.toContain(rescheduleReason!);

    // Line 1 names the reschedule appointment's own date + 12-hour
    // time and its own reason.
    expect(line1.textContent).toContain("reschedule");
    expect(line1.textContent).toContain(rescheduleDate);
    expect(line1.textContent).toContain("2:30 PM");
    expect(line1.textContent).toContain(rescheduleReason!);
    expect(line1.textContent).not.toContain(confirmDate);
    expect(line1.textContent).not.toContain(confirmReason!);

    // Dismiss removes the whole notice — both list rows with it.
    const user = userEvent.setup();
    await user.click(screen.getByTestId("button-appts-dismiss-rejected"));

    await waitFor(() => {
      expect(screen.queryByTestId("appts-rejected-notice")).toBeNull();
    });
    expect(screen.queryByTestId("appts-rejected-line-0")).toBeNull();
    expect(screen.queryByTestId("appts-rejected-line-1")).toBeNull();
  });
});
