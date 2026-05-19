import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  cleanup,
  waitFor,
  fireEvent,
  act,
  screen,
} from "@testing-library/react";

// Task #1377 — pin the three confirm-button states in the OPD booking
// flow and the 409 branching paths that landed alongside them. The
// confirm panel has three exclusive states:
//   1. "Confirm Appointment"  — default, before any successful book
//   2. "✓ Appointment Booked" — green disabled, immediately after success
//      (with "Book Another" + "View Today's Appointments" follow-ups)
//   3. "Appointment Already Booked" — gray disabled, re-entry while the
//      patient id is in `bookedPatientIds`
// And the 409 path branches three ways based on `existing.status`:
//   - "booked"      → open the Reschedule modal pre-populated
//   - "completed"   → one-shot retry with appointment_type="review"
//   - "in_progress" → surface the "currently with the doctor" warning
//
// A regression in any of these would silently degrade the booking UX,
// so we lock them down here with the same fetch-mock pattern used by
// the other vitest suites in artifacts/hims/src/__tests__.

vi.mock("@/contexts/BranchContext", () => ({
  useBranch: () => ({
    selectedBranchId: 1,
    setSelectedBranchId: () => {},
    canSwitch: false,
    options: [],
    selectedBranchName: "Main",
  }),
  BranchProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../../components/PatientRegistrationForm", () => ({
  default: () => null,
}));

import OPDAppointments, { BookAppointment } from "../OPDAppointments";

type FetchHandler = (
  url: string,
  init: RequestInit | undefined,
) => Response | Promise<Response>;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installFetchRouter() {
  const calls: Array<{ url: string; method: string; body: string | null }> = [];
  const routes: Array<{ match: (url: string, init?: RequestInit) => boolean; handler: FetchHandler }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method || "GET").toUpperCase();
    const body = init?.body != null ? String(init.body) : null;
    calls.push({ url, method, body });
    const hit = routes.find((r) => r.match(url, init));
    if (hit) return hit.handler(url, init);
    // Default: empty array. Many of the parent's load* helpers tolerate
    // empty payloads without throwing.
    return jsonResponse([]);
  });
  (globalThis as unknown as { fetch: typeof fetch }).fetch =
    fetchMock as unknown as typeof fetch;
  return {
    calls,
    fetchMock,
    on(matcher: RegExp | string, handler: FetchHandler, method?: string) {
      routes.unshift({
        match: (url, init) => {
          const m = (init?.method || "GET").toUpperCase();
          if (method && method.toUpperCase() !== m) return false;
          return typeof matcher === "string" ? url.includes(matcher) : matcher.test(url);
        },
        handler,
      });
    },
    countCalls(matcher: RegExp | string, method?: string) {
      return calls.filter((c) => {
        if (method && method.toUpperCase() !== c.method) return false;
        return typeof matcher === "string" ? c.url.includes(matcher) : matcher.test(c.url);
      }).length;
    },
    findCalls(matcher: RegExp | string, method?: string) {
      return calls.filter((c) => {
        if (method && method.toUpperCase() !== c.method) return false;
        return typeof matcher === "string" ? c.url.includes(matcher) : matcher.test(c.url);
      });
    },
  };
}

describe("Task #1377 — BookAppointment confirm-button states", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const baseData = {
    department_id: "1",
    doctor_id: "10",
    date: "2026-05-20",
    slot: { slot_start: "09:00:00", slot_end: "09:15:00", consultation_fees: 500 },
    patient: { id: 42, first_name: "Asha", last_name: "Patel", uhid: "UH-42", phone: "555" },
    appointment_type: "new",
    priority: "normal",
    notes: "",
    referral_partner: null,
  };

  const baseProps = {
    step: "confirm",
    setStep: () => {},
    setData: () => {},
    departments: [],
    doctors: [{ id: 10, first_name: "Doctor", last_name: "Strange", department_id: 1 }],
    slots: null,
    loadSlots: () => {},
    patientSearch: "",
    setPatientSearch: () => {},
    patientResults: [],
    setPatientResults: () => {},
    searchPatients: () => {},
    loading: false,
    referralSearch: "",
    setReferralSearch: () => {},
    referralResults: [],
    setReferralResults: () => {},
    searchReferralPartners: () => {},
  };

  it("renders the default 'Confirm Appointment' button and fires onBook when clicked", () => {
    const onBook = vi.fn();
    render(
      <BookAppointment
        {...baseProps}
        data={baseData}
        bookedPatientIds={new Set<number>()}
        justBooked={false}
        clearJustBooked={() => {}}
        onResetBookingForm={() => {}}
        onGoToToday={() => {}}
        onBook={onBook}
      />,
    );
    const btn = screen.getByRole("button", { name: /confirm appointment/i });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(onBook).toHaveBeenCalledTimes(1);
  });

  it("after a successful book (justBooked=true) shows '✓ Appointment Booked' and Book Another resets the form", () => {
    const onResetBookingForm = vi.fn();
    const onGoToToday = vi.fn();
    render(
      <BookAppointment
        {...baseProps}
        data={baseData}
        bookedPatientIds={new Set<number>([42])}
        justBooked={true}
        clearJustBooked={() => {}}
        onResetBookingForm={onResetBookingForm}
        onGoToToday={onGoToToday}
        onBook={() => {}}
      />,
    );
    const booked = screen.getByRole("button", { name: /appointment booked/i });
    expect(booked).toBeDisabled();
    expect(booked.textContent).toMatch(/✓/);
    // The default confirm button must NOT be present in this state.
    expect(screen.queryByRole("button", { name: /^confirm appointment$/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /book another/i }));
    expect(onResetBookingForm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /view today's appointments/i }));
    expect(onGoToToday).toHaveBeenCalledTimes(1);
  });

  it("on re-entry with the patient already in bookedPatientIds renders the disabled 'Appointment Already Booked' button", () => {
    const onBook = vi.fn();
    render(
      <BookAppointment
        {...baseProps}
        data={baseData}
        bookedPatientIds={new Set<number>([42])}
        justBooked={false}
        clearJustBooked={() => {}}
        onResetBookingForm={() => {}}
        onGoToToday={() => {}}
        onBook={onBook}
      />,
    );
    const already = screen.getByRole("button", { name: /appointment already booked/i });
    expect(already).toBeDisabled();
    // The active confirm/booked buttons must not be present.
    expect(screen.queryByRole("button", { name: /^confirm appointment$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^appointment booked$/i })).toBeNull();
    // Clicks on a disabled button do not fire onClick.
    fireEvent.click(already);
    expect(onBook).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------------------------
// Full-page tests that exercise the parent bookAppointment() function's
// 409-handling branches. We navigate the wizard with realistic clicks and
// route all backend calls through a fetch router.
// -------------------------------------------------------------------------

async function walkToConfirmStep(): Promise<void> {
  // Switch to the "Book Appointment" sub-tab.
  fireEvent.click(await screen.findByRole("button", { name: /book appointment/i }));
  // Step 1: skip department selection.
  fireEvent.click(await screen.findByRole("button", { name: /all departments/i }));
  // Step 2: pick the only doctor.
  fireEvent.click(await screen.findByRole("button", { name: /doctor strange/i }));
  // Step 3: slots load via useEffect. Pick the first available slot.
  const slotBtn = await screen.findByRole("button", { name: /9:00 am/i });
  fireEvent.click(slotBtn);
  // Step 4: search for the patient, then pick from the results list.
  const search = await screen.findByPlaceholderText(/search by name, uhid, phone/i);
  fireEvent.change(search, { target: { value: "as" } });
  fireEvent.click(await screen.findByRole("button", { name: /asha patel/i }));
  // Step 5: Review & Confirm.
  fireEvent.click(await screen.findByRole("button", { name: /review & confirm/i }));
}

describe("Task #1377 — OPDAppointments booking 409 branches", () => {
  let router: ReturnType<typeof installFetchRouter>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    try {
      window.localStorage.setItem("hims_access_token", "test-token");
      window.localStorage.setItem("hims_selected_branch", "1");
    } catch {
      /* ignore */
    }
    router = installFetchRouter();
    // Bootstrap data the page loads on mount / when entering "book".
    router.on(/\/api\/opd\/doctors\/list$/, () =>
      jsonResponse([
        { id: 10, first_name: "Doctor", last_name: "Strange", department_id: 1, specialization: "General", department_name: "GP" },
      ]),
    );
    router.on(/\/api\/departments(\?|$)/, () =>
      jsonResponse([{ id: 1, name: "General" }]),
    );
    router.on(/\/api\/opd\/appointments\/stats/, () => jsonResponse({}));
    router.on(/\/api\/opd\/appointments\?date=/, () => jsonResponse([]));
    router.on(/\/api\/opd\/doctors\/10\/availability/, () =>
      jsonResponse({
        doctor_name: "Doctor Strange",
        available_slots: 1,
        total_slots: 1,
        slots: [{ slot_start: "09:00:00", slot_end: "09:15:00", available: true, consultation_fees: 500 }],
      }),
    );
    router.on(/\/api\/opd\/patients\/search/, () =>
      jsonResponse([
        { id: 42, first_name: "Asha", last_name: "Patel", uhid: "UH-42", phone: "555", gender: "F", date_of_birth: "1990-01-01" },
      ]),
    );
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    try {
      window.localStorage.clear();
      // The page's booked-patient hint is persisted in sessionStorage
      // (`hims_opd_booked_hint_v1`). Without clearing it here, a
      // successful book in one test re-hydrates `bookedPatientIds` in
      // the next test and replaces the "Confirm Appointment" CTA with
      // the disabled "Appointment Already Booked" state, breaking
      // walkToConfirmStep's button lookup.
      window.sessionStorage.clear();
    } catch {
      /* ignore */
    }
  });

  it("409 with existing status='booked' opens the Reschedule modal pre-populated", async () => {
    router.on(
      /\/api\/opd\/appointments\/book$/,
      () => jsonResponse({ existing: { id: 777 }, error: "exists" }, 409),
      "POST",
    );
    router.on(/\/api\/opd\/appointments\/777$/, () =>
      jsonResponse({
        id: 777,
        appointment_number: "APT-777",
        status: "booked",
      }),
    );

    render(<OPDAppointments />);
    await walkToConfirmStep();
    fireEvent.click(await screen.findByRole("button", { name: /^confirm appointment$/i }));

    // Reschedule modal opens with the existing appointment's number and
    // is pre-populated with the date/slot the user just chose.
    const heading = await screen.findByText(/reschedule appointment/i);
    expect(heading).toBeInTheDocument();
    expect(screen.getAllByText(/APT-777/).length).toBeGreaterThan(0);

    // The reschedule form is pre-populated with the date the user just
    // chose in the wizard and the slot's start time.
    const today = new Date().toISOString().split("T")[0];
    const dateInput = screen.getByDisplayValue(today) as HTMLInputElement;
    expect(dateInput).toBeInTheDocument();
    expect(dateInput.type).toBe("date");
    const startTime = screen.getByDisplayValue("09:00:00") as HTMLInputElement;
    expect(startTime).toBeInTheDocument();
    expect(startTime.type).toBe("time");
  });

  it("409 with existing status='completed' triggers one retry with appointment_type='review' and reports success", async () => {
    let bookCalls = 0;
    router.on(
      /\/api\/opd\/appointments\/book$/,
      async (_url, init) => {
        bookCalls += 1;
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (bookCalls === 1) {
          expect(body.appointment_type).toBe("new");
          return jsonResponse({ existing: { id: 888 }, error: "exists" }, 409);
        }
        expect(body.appointment_type).toBe("review");
        return jsonResponse({ appointment_number: "APT-REV-1", token_number: 7 });
      },
      "POST",
    );
    router.on(/\/api\/opd\/appointments\/888$/, () =>
      jsonResponse({ id: 888, appointment_number: "APT-888", status: "completed" }),
    );

    render(<OPDAppointments />);
    await walkToConfirmStep();
    fireEvent.click(await screen.findByRole("button", { name: /^confirm appointment$/i }));

    // After the auto-retry we should see the "Review appointment booked"
    // success toast and the post-success button state.
    await screen.findByRole("button", { name: /appointment booked/i });
    await waitFor(() => {
      expect(
        router.findCalls(/\/api\/opd\/appointments\/book$/, "POST").length,
      ).toBe(2);
    });

    // Sanity check: a third call would indicate runaway recursion.
    expect(
      router.findCalls(/\/api\/opd\/appointments\/book$/, "POST").length,
    ).toBe(2);
  });

  it("409 with existing status='in_progress' surfaces the 'currently with the doctor' warning and does not retry", async () => {
    let bookCalls = 0;
    router.on(
      /\/api\/opd\/appointments\/book$/,
      () => {
        bookCalls += 1;
        return jsonResponse({ existing: { id: 999 }, error: "exists" }, 409);
      },
      "POST",
    );
    router.on(/\/api\/opd\/appointments\/999$/, () =>
      jsonResponse({
        id: 999,
        appointment_number: "APT-999",
        status: "in_progress",
      }),
    );

    render(<OPDAppointments />);
    await walkToConfirmStep();
    fireEvent.click(await screen.findByRole("button", { name: /^confirm appointment$/i }));

    await screen.findByText(/currently with the doctor/i);
    expect(screen.getByText(/APT-999/)).toBeInTheDocument();
    // The Reschedule modal must NOT open for an in-progress visit.
    expect(screen.queryByText(/reschedule appointment/i)).toBeNull();
    // Exactly one book attempt — no retry for in_progress.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(bookCalls).toBe(1);
  });
});
