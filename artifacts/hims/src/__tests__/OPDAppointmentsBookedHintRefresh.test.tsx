import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, waitFor, fireEvent, act, screen } from "@testing-library/react";

// Task #1381 — pin the sessionStorage-backed "Appointment Already Booked"
// hint introduced in Task #1376. After a receptionist books a patient
// for a given (branch, doctor, date), the disabled "Appointment Already
// Booked" button must reappear on the confirm step *after a page
// refresh* (a fresh mount of OPDAppointments) for that same scope —
// driven purely from sessionStorage, with no extra booking POST. The
// hint must also remain scoped: a different doctor in the same session
// must still show the normal enabled "Confirm Appointment" button.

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

vi.mock("../components/PatientRegistrationForm", () => ({
  default: () => null,
}));

import OPDAppointments from "../pages/OPDAppointments";

type FetchHandler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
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
    findCalls(matcher: RegExp | string, method?: string) {
      return calls.filter((c) => {
        if (method && method.toUpperCase() !== c.method) return false;
        return typeof matcher === "string" ? c.url.includes(matcher) : matcher.test(c.url);
      });
    },
  };
}

const DOCTOR_A = {
  id: 10, first_name: "Doctor", last_name: "Strange", department_id: 1,
  specialization: "General", department_name: "General",
};
const DOCTOR_B = {
  id: 11, first_name: "Doctor", last_name: "Wong", department_id: 1,
  specialization: "General", department_name: "General",
};
const PATIENT = {
  id: 42, first_name: "Asha", last_name: "Patel", uhid: "UH-42",
  phone: "555", gender: "F", date_of_birth: "1990-01-01",
};
const SLOT = { slot_start: "09:00:00", slot_end: "09:15:00", available: true, consultation_fees: 500 };

function seedRoutes(router: ReturnType<typeof installFetchRouter>) {
  router.on(/\/api\/opd\/doctors\/list$/, () => jsonResponse([DOCTOR_A, DOCTOR_B]));
  router.on(/\/api\/departments(\?|$)/, () => jsonResponse([{ id: 1, name: "General" }]));
  router.on(/\/api\/opd\/appointments\/stats/, () => jsonResponse({}));
  router.on(/\/api\/opd\/appointments\?date=/, () => jsonResponse([]));
  router.on(/\/api\/opd\/doctors\/\d+\/availability/, () =>
    jsonResponse({
      doctor_name: "Doctor",
      available_slots: 1,
      total_slots: 1,
      slots: [SLOT],
    }),
  );
  router.on(/\/api\/opd\/patients\/search/, () => jsonResponse([PATIENT]));
}

async function walkToConfirmStep(doctor: { first_name: string; last_name: string }) {
  fireEvent.click(await screen.findByRole("button", { name: /book appointment/i }));
  fireEvent.click(await screen.findByRole("button", { name: /all departments/i }));
  fireEvent.click(
    await screen.findByRole("button", { name: new RegExp(`${doctor.first_name} ${doctor.last_name}`, "i") }),
  );
  fireEvent.click(await screen.findByRole("button", { name: /9:00 am/i }));
  const search = await screen.findByPlaceholderText(/search by name, uhid, phone/i);
  fireEvent.change(search, { target: { value: "as" } });
  fireEvent.click(await screen.findByRole("button", { name: /asha patel/i }));
  fireEvent.click(await screen.findByRole("button", { name: /review & confirm/i }));
}

describe("Task #1381 — 'Appointment Already Booked' state survives a page refresh", () => {
  let router: ReturnType<typeof installFetchRouter>;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.localStorage.setItem("hims_access_token", "test-token");
    window.localStorage.setItem("hims_selected_branch", "1");
    router = installFetchRouter();
    seedRoutes(router);
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it("after a real in-app booking, a fresh mount of OPDAppointments rehydrates the disabled 'Appointment Already Booked' button from sessionStorage with no extra booking call", async () => {
    // 1. The first booking succeeds. The page should call saveBookedHint
    //    on success, which writes to sessionStorage.
    router.on(
      /\/api\/opd\/appointments\/book$/,
      () => jsonResponse({ appointment_number: "APT-1", token_number: 1 }),
      "POST",
    );

    // 2. Mount, walk through the wizard, and click Confirm.
    const first = render(<OPDAppointments />);
    await walkToConfirmStep(DOCTOR_A);
    fireEvent.click(await screen.findByRole("button", { name: /^confirm appointment$/i }));
    // Post-success state: green "✓ Appointment Booked" appears.
    await screen.findByRole("button", { name: /^appointment booked$/i });

    // Exactly one booking POST was issued.
    expect(router.findCalls(/\/api\/opd\/appointments\/book$/, "POST")).toHaveLength(1);

    // The hint was persisted into sessionStorage under the documented
    // key, scoped to (branch, doctor, date) and listing the patient id.
    const stored = JSON.parse(
      window.sessionStorage.getItem("hims_opd_booked_hint_v1") || "{}",
    );
    const scopeKeys = Object.keys(stored);
    expect(scopeKeys).toHaveLength(1);
    expect(scopeKeys[0]).toMatch(/^1\|10\|\d{4}-\d{2}-\d{2}$/);
    expect(stored[scopeKeys[0]]).toContain(PATIENT.id);

    // 3. Simulate a page refresh: unmount the page entirely, then
    //    re-mount it. sessionStorage persists across this remount, but
    //    in-memory React state (bookedPatientIds, justBooked, …) does
    //    not — exactly what would happen on a browser reload.
    first.unmount();
    // Reset the call log so the post-refresh assertions only see fresh
    // network activity. fetch handlers are preserved.
    router.calls.length = 0;

    render(<OPDAppointments />);
    await walkToConfirmStep(DOCTOR_A);

    // 4. The confirm step now shows the disabled "Appointment Already
    //    Booked" button, rehydrated purely from sessionStorage.
    const already = await screen.findByRole("button", {
      name: /appointment already booked/i,
    });
    expect(already).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^confirm appointment$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^appointment booked$/i })).toBeNull();

    // 5. Critically, no booking POST was issued after the refresh —
    //    the duplicate-check was satisfied purely from sessionStorage,
    //    no server round-trip required.
    expect(router.findCalls(/\/api\/opd\/appointments\/book$/, "POST")).toHaveLength(0);

    // Clicking the disabled button must not fire a booking either.
    fireEvent.click(already);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(router.findCalls(/\/api\/opd\/appointments\/book$/, "POST")).toHaveLength(0);
  });

  it("scopes the hint per (doctor, date): in the same session, a different doctor still shows the normal enabled 'Confirm Appointment' button", async () => {
    router.on(
      /\/api\/opd\/appointments\/book$/,
      () => jsonResponse({ appointment_number: "APT-1", token_number: 1 }),
      "POST",
    );

    // Book once with Doctor Strange (id 10) so the hint is written.
    const first = render(<OPDAppointments />);
    await walkToConfirmStep(DOCTOR_A);
    fireEvent.click(await screen.findByRole("button", { name: /^confirm appointment$/i }));
    await screen.findByRole("button", { name: /^appointment booked$/i });

    // Simulate a refresh, then drive the wizard with a DIFFERENT
    // doctor (Doctor Wong, id 11) for the same patient. The hint was
    // scoped to doctor 10, so doctor 11 should be unaffected.
    first.unmount();
    router.calls.length = 0;
    render(<OPDAppointments />);
    await walkToConfirmStep(DOCTOR_B);

    const confirm = await screen.findByRole("button", {
      name: /^confirm appointment$/i,
    });
    expect(confirm).toBeEnabled();
    expect(screen.queryByRole("button", { name: /appointment already booked/i })).toBeNull();

    // No booking call was made yet in this scope-isolation assertion —
    // we only verified the button state.
    await waitFor(() => {
      expect(router.findCalls(/\/api\/opd\/appointments\/book$/, "POST")).toHaveLength(0);
    });
  });
});
