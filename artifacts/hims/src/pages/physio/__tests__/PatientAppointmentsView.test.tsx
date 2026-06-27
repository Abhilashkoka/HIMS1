import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/**
 * Task #1284 — page-level coverage for the STORAGE_FULL branch in
 * `PatientAppointmentsView`.
 *
 * Task #1216 wired the appointments portal to surface a per-action
 * STORAGE_FULL notice and skip the misleading "Saved locally, will
 * sync when online" reassurance when `enqueueAppointmentAction`
 * reports the localStorage write was refused. The offline lib's
 * unit tests cover the rejection plumbing, but the page itself
 * doesn't have a Vitest + RTL test the way `PatientHepPortal` does.
 * Without one, a future refactor of the confirm / reschedule
 * branches could silently regress the swallow bug Task #1216 fixed.
 *
 * Mirrors the "renders a STORAGE_FULL notice (and skips 'Saved
 * locally') when the queue write is refused mid-submit" case in
 * `PatientHepPortal.test.tsx`.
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

import type {
  PhysioPortalMyAppointment,
  PhysioPortalMyAppointmentsResponse,
} from "@/lib/physio-portal-api";
import { loadAppointmentQueue } from "@/lib/physio-portal-offline";
import PatientAppointmentsView from "../PatientAppointmentsView";

const TOKEN = "tok_e2e_appts_storage_full";

function makeAppt(id: number): PhysioPortalMyAppointment {
  return {
    id,
    appointmentDate: "2026-06-15",
    startTime: "10:00:00",
    endTime: "10:30:00",
    appointmentType: "follow_up",
    appointmentStatus: "scheduled",
    patientConfirmedAt: null,
    rescheduleRequestedAt: null,
    rescheduleRequestReason: null,
  };
}

function makeResponse(): PhysioPortalMyAppointmentsResponse {
  return {
    patient: { firstName: "Sam" },
    upcoming: [makeAppt(501)],
    past: [],
  };
}

function renderPortal() {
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

describe("Task #1284: PatientAppointmentsView STORAGE_FULL notice", () => {
  it("renders a STORAGE_FULL notice (and skips 'Saved locally') when the confirm queue write is refused mid-submit", async () => {
    portalGet.mockResolvedValueOnce(makeResponse());
    // The confirm POST fails as a network error so we fall into the
    // enqueue branch.
    portalPost.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    // Refuse only the appointments queue-key write so the cache write
    // earlier in the lifecycle still goes through and the test can
    // drive the form.
    const realSetItem = Storage.prototype.setItem;
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === `hims-portal-appts-queue:${TOKEN}`) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        return realSetItem.call(this, key, value);
      });

    try {
      renderPortal();

      // Open the confirm card and submit.
      const start = await screen.findByTestId("button-confirm-501");
      const user = userEvent.setup();
      await user.click(start);
      const submit = await screen.findByTestId("button-confirm-submit");
      await user.click(submit);

      // The per-action rejected notice surfaces with the quota-
      // specific reason line.
      const notice = await screen.findByTestId("appts-rejected-notice");
      expect(notice).toBeInTheDocument();
      const line0 = await screen.findByTestId("appts-rejected-line-0");
      expect(line0.textContent ?? "").toMatch(/confirm/i);
      expect(line0.textContent ?? "").toMatch(/couldn't be saved/i);
      expect(line0.textContent ?? "").toMatch(/storage is full/i);
      expect(line0.textContent ?? "").toMatch(/freeing some space/i);
      expect(line0.textContent ?? "").toMatch(/different device/i);

      // Crucially, the misleading "Saved locally" reassurance from
      // the normal-enqueue branch must NOT fire — the entry isn't
      // actually on disk.
      expect(screen.queryByTestId("appts-queued-notice")).toBeNull();

      // The row must NOT be optimistically flipped to "You confirmed"
      // — that lie would have the patient turn up thinking they'd
      // confirmed when they hadn't. The "I'll be there" button is
      // still there.
      expect(screen.queryByTestId("appt-501-confirmed")).toBeNull();
      expect(screen.getByTestId("button-confirm-501")).toBeInTheDocument();

      // No queue chip either, because the queue genuinely didn't
      // grow (the write was refused).
      expect(screen.queryByTestId("appts-queue-count")).toBeNull();
      expect(loadAppointmentQueue(TOKEN)).toEqual([]);

      // Sanity: only the submit POST happened, no extra GETs.
      expect(portalPost).toHaveBeenCalledTimes(1);
      expect(portalGet).toHaveBeenCalledTimes(1);
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("renders a STORAGE_FULL notice (and preserves the typed reason) when the reschedule queue write is refused mid-submit", async () => {
    portalGet.mockResolvedValueOnce(makeResponse());
    portalPost.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const realSetItem = Storage.prototype.setItem;
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === `hims-portal-appts-queue:${TOKEN}`) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        return realSetItem.call(this, key, value);
      });

    try {
      renderPortal();

      const start = await screen.findByTestId("button-reschedule-501");
      const user = userEvent.setup();
      await user.click(start);

      // Type a reason — the patient may want to copy it elsewhere or
      // re-tap on a different device, so the text must survive a
      // STORAGE_FULL rejection.
      const reasonBox = await screen.findByTestId("appts-reschedule-reason");
      await user.type(reasonBox, "Travelling that morning");

      const submit = screen.getByTestId("button-reschedule-submit");
      await user.click(submit);

      // The per-action rejected notice surfaces and names the
      // reschedule verb plus the quota-specific reason line.
      const notice = await screen.findByTestId("appts-rejected-notice");
      expect(notice).toBeInTheDocument();
      const line0 = await screen.findByTestId("appts-rejected-line-0");
      expect(line0.textContent ?? "").toMatch(/reschedule/i);
      expect(line0.textContent ?? "").toMatch(/couldn't be saved/i);
      expect(line0.textContent ?? "").toMatch(/storage is full/i);
      expect(line0.textContent ?? "").toMatch(/freeing some space/i);
      expect(line0.textContent ?? "").toMatch(/different device/i);

      // The misleading "Saved locally" reassurance from the normal-
      // enqueue branch must NOT fire.
      expect(screen.queryByTestId("appts-queued-notice")).toBeNull();

      // Row must NOT be optimistically flipped to "Reschedule
      // requested" — the request never made it to disk so we must
      // not pretend it did.
      expect(screen.queryByTestId("appt-501-reschedule-pending")).toBeNull();

      // The reschedule card stays open with the typed reason still
      // in the textbox so the patient can copy it elsewhere or
      // re-tap on a different device. Verifying this directly
      // protects against a future refactor that quietly resets the
      // reason state alongside the action state on STORAGE_FULL.
      const reasonAfter = screen.getByTestId(
        "appts-reschedule-reason",
      ) as HTMLTextAreaElement;
      expect(reasonAfter.value).toBe("Travelling that morning");

      // Queue is genuinely empty.
      expect(screen.queryByTestId("appts-queue-count")).toBeNull();
      expect(loadAppointmentQueue(TOKEN)).toEqual([]);

      await waitFor(() => {
        expect(portalPost).toHaveBeenCalledTimes(1);
      });
      expect(portalGet).toHaveBeenCalledTimes(1);
    } finally {
      setItemSpy.mockRestore();
    }
  });
});

/**
 * Task #1283 — when the patient's phone is full, the appointments
 * cache write is silently refused. The page in front of them right
 * now still renders fine from the in-memory response, but the next
 * time they open the link without signal they'll see the generic
 * "this link doesn't seem to work" error instead of their cached
 * list. The portal must warn them up-front using the same dismissible
 * amber notice surface the HEP portal got in Task #1217.
 */
describe("Task #1283: PatientAppointmentsView cache-write-failed warning", () => {
  it("renders a dismissible warning when the appointments cache write is refused, even though the page still loads", async () => {
    portalGet.mockResolvedValueOnce(makeResponse());

    const realSetItem = Storage.prototype.setItem;
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === `hims-portal-appts-cache:${TOKEN}`) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        return realSetItem.call(this, key, value);
      });

    try {
      renderPortal();

      // The page renders fine — the response is in memory, the patient
      // can still see and act on their appointments today.
      expect(await screen.findByTestId("appts-title")).toBeInTheDocument();

      // The warning surfaces with patient-language guidance about
      // *both* fixes they can take (clear space or different device)
      // and the consequence (won't load offline).
      const notice = await screen.findByTestId(
        "appts-cache-write-failed-notice",
      );
      expect(notice.textContent ?? "").toMatch(/couldn't save your appointments/i);
      expect(notice.textContent ?? "").toMatch(/freeing some space/i);
      expect(notice.textContent ?? "").toMatch(/different device/i);
      expect(notice.textContent ?? "").toMatch(/without signal/i);

      // Tapping Dismiss removes the warning, same affordance the
      // rejected-notice (Task #1216) uses.
      const user = userEvent.setup();
      await user.click(
        screen.getByTestId("button-appts-dismiss-cache-write-failed"),
      );
      expect(
        screen.queryByTestId("appts-cache-write-failed-notice"),
      ).toBeNull();
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it("does NOT show the warning when the cache write succeeds (no false positives)", async () => {
    portalGet.mockResolvedValueOnce(makeResponse());

    renderPortal();

    // Wait for the page to settle so the cache write has happened
    // before we assert the negative.
    await screen.findByTestId("appts-title");
    await waitFor(() => {
      // Sanity: the cache really did land in storage.
      expect(
        window.localStorage.getItem(`hims-portal-appts-cache:${TOKEN}`),
      ).not.toBeNull();
    });

    expect(
      screen.queryByTestId("appts-cache-write-failed-notice"),
    ).toBeNull();
  });
});
