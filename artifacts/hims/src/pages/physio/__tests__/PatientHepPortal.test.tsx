import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/**
 * Task #1116 — end-to-end coverage for the patient HEP portal's
 * "Try now" button on the offline banner.
 *
 * `flushQueue` itself is exhaustively unit-tested in
 * `src/lib/__tests__/physio-portal-offline.test.ts`. What that file
 * doesn't pin is the actual page-level round-trip: a stuck queue in
 * localStorage → the rendered banner → the click handler → the queue
 * draining → the banner disappearing. That's the path patients on
 * captive-portal Wi-Fi (where `navigator.onLine` lies) rely on, so we
 * lock it down here so a rewire of the offline banner can't silently
 * break the one-tap escape hatch.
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
// The portal's offline-queue behaviour doesn't depend on it, so stub.
vi.mock("@/components/InstallPrompt", () => ({
  InstallPrompt: () => null,
}));

// Radix's <Slider /> measures itself with ResizeObserver, which jsdom
// doesn't ship. Stub a no-op so the form section renders.
if (typeof globalThis.ResizeObserver === "undefined") {
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
}

import {
  cacheHepResponse,
  enqueueSubmission,
  loadQueue,
  type PortalComplianceLogBody,
} from "@/lib/physio-portal-offline";
import type { PhysioPortalHepResponse } from "@/lib/physio-portal-api";
import PatientHepPortal from "../PatientHepPortal";

const TOKEN = "tok_e2e_drain";

function makeHep(version = 1): PhysioPortalHepResponse {
  return {
    hep: {
      id: 7,
      hepName: "Knee rehab",
      hepVersion: version,
      hepStatus: "active",
      issuedDate: "2026-05-01",
      validUntil: "2026-06-01",
      overallFrequency: "daily",
      specialInstructions: null,
    },
    patient: { firstName: "Sam" },
    exercises: [
      {
        id: 101,
        hepId: 7,
        exerciseLibraryId: null,
        exerciseName: "Quad set",
        description: null,
        sets: 3,
        reps: 10,
        holdSeconds: 5,
        frequencyPerDay: 1,
        restBetweenSets: 30,
        bodyPosition: null,
        equipmentNeeded: null,
        imageUrl: null,
        videoUrl: null,
        therapistNotes: null,
        painLimit: null,
        displayOrder: 1,
        createdAt: "2026-05-01T00:00:00.000Z",
      },
    ],
    recentLogs: [],
  };
}

function makeBody(logDate: string): PortalComplianceLogBody {
  return {
    overallCompliance: "done",
    exercisesCompleted: { "101": true, painScore: 2 },
    painScore: 2,
    logDate,
  };
}

function renderPortal() {
  const { hook } = memoryLocation({
    path: `/physio/portal/hep/${TOKEN}`,
    static: true,
  });
  return render(
    <Router hook={hook}>
      <Route path="/physio/portal/hep/:token" component={PatientHepPortal} />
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

describe("Task #1116 e2e: PatientHepPortal Try-now button drains a stuck offline queue", () => {
  it("drains the queue, swaps the cached HEP back to a network copy, and shows the synced notice", async () => {
    // The patient logged a submission, then the tab was closed before
    // signal returned. localStorage now holds a cached HEP + a queued
    // submission targeting that HEP version.
    cacheHepResponse(TOKEN, makeHep(1));
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, Date.now() - 2 * 60_000);
    expect(loadQueue(TOKEN)).toHaveLength(1);

    // Reopening the tab — the initial fetch still fails (captive
    // portal). The page falls back to the cached HEP. Crucially, the
    // cache-fallback path skips the auto-flush, so the queue stays
    // stuck and the "Try now" button is the patient's only way out.
    portalGet.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    renderPortal();

    const tryNow = await screen.findByTestId("button-portal-hep-retry-sync");
    expect(screen.getByTestId("portal-hep-queue-count").textContent).toContain("1");
    expect(portalPost).not.toHaveBeenCalled();

    // Wi-Fi recovers. Tap "Try now" — the queued POST should land,
    // and on success the page refetches the HEP so the offline banner
    // can flip back to a "live" state.
    portalPost.mockResolvedValueOnce({
      id: 9000,
      hepId: 7,
      patientId: 0,
      logDate: "2026-05-04",
      exercisesCompleted: { "101": true, painScore: 2 },
      overallCompliance: "done",
      patientNotes: null,
      loggedVia: "patient_app",
      createdAt: "2026-05-05T09:00:00.000Z",
    });
    portalGet.mockResolvedValueOnce(makeHep(1));

    const user = userEvent.setup();
    await user.click(tryNow);

    // Queue empties.
    await waitFor(() => {
      expect(loadQueue(TOKEN)).toEqual([]);
    });

    // Success notice surfaces in the form section.
    await waitFor(() => {
      expect(
        screen.getByTestId("portal-hep-queued-notice").textContent,
      ).toContain("Your saved updates have synced.");
    });

    // With queue=0 and source flipped back to "network" by the
    // post-success refetch, the offline banner and Try-now button are
    // gone — the patient is back to a normal-looking page.
    expect(screen.queryByTestId("portal-hep-offline-banner")).toBeNull();
    expect(screen.queryByTestId("button-portal-hep-retry-sync")).toBeNull();

    // POST was called exactly once (the manual click), GET twice
    // (initial failure + post-success refetch). No silent retries.
    expect(portalPost).toHaveBeenCalledTimes(1);
    expect(portalGet).toHaveBeenCalledTimes(2);
  });

  it("keeps the banner up and shows 'Still can't reach the server' when the manual retry also fails", async () => {
    cacheHepResponse(TOKEN, makeHep(1));
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 1, Date.now() - 2 * 60_000);

    // Initial fetch fails → cache fallback, no auto-flush.
    portalGet.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    // The manual retry hits the network too and also fails.
    portalPost.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    renderPortal();

    const tryNow = await screen.findByTestId("button-portal-hep-retry-sync");

    const user = userEvent.setup();
    await user.click(tryNow);

    // The "Still can't reach the server" notice surfaces so the
    // patient knows the tap actually did something — without it, a
    // silent no-op would have them hammering the button wondering
    // whether anything happened.
    await waitFor(() => {
      expect(
        screen.getByTestId("portal-hep-queued-notice").textContent,
      ).toContain("Still can't reach the server");
    });

    // Banner and button persist so the patient can try again later.
    expect(screen.getByTestId("portal-hep-offline-banner")).toBeInTheDocument();
    expect(screen.getByTestId("button-portal-hep-retry-sync")).toBeInTheDocument();

    // Queue is preserved — nothing got dropped, exactly one POST was
    // attempted, and no refetch was triggered.
    expect(loadQueue(TOKEN)).toHaveLength(1);
    expect(portalPost).toHaveBeenCalledTimes(1);
    expect(portalGet).toHaveBeenCalledTimes(1);
  });
});

/**
 * Task #1144 — when the patient comes back online and the cached HEP
 * version no longer matches the server's, the cache supersede used to
 * silently throw away every queued submission tagged against the old
 * version. The portal now surfaces the same per-day "Your update for
 * X couldn't be saved" notice the 4xx flush path uses, so the patient
 * can see which days they need to re-enter against the new programme.
 */
describe("Task #1144 e2e: PatientHepPortal surfaces queue drops caused by a HEP version supersede", () => {
  it("renders a per-day rejected notice when the initial fetch supersedes the cached HEP version", async () => {
    // Patient went offline holding v1 of the HEP and queued two days
    // worth of compliance logs against it. We use dates well in the
    // past so the formatter produces stable "Mon 5 Jan"-style labels
    // (today/yesterday would otherwise vary with the CI clock).
    cacheHepResponse(TOKEN, makeHep(1));
    enqueueSubmission(TOKEN, makeBody("2026-01-05"), 1, Date.now() - 4 * 60_000);
    enqueueSubmission(TOKEN, makeBody("2026-01-06"), 1, Date.now() - 2 * 60_000);
    expect(loadQueue(TOKEN)).toHaveLength(2);

    // They reconnect — the initial fetch succeeds, but the therapist
    // has re-published the HEP as v2 in the meantime. Old code path:
    // the queued v1 submissions vanished without a peep.
    portalGet.mockResolvedValueOnce(makeHep(2));

    renderPortal();

    // The notice surfaces both dropped days, each with a patient-
    // language explanation of *why* (programme was updated).
    const notice = await screen.findByTestId("portal-hep-rejected-notice");
    expect(notice).toBeInTheDocument();

    const line0 = await screen.findByTestId("portal-hep-rejected-line-0");
    const line1 = await screen.findByTestId("portal-hep-rejected-line-1");
    const lines = [line0.textContent ?? "", line1.textContent ?? ""].sort();
    // Each line names the day and explains the supersede.
    expect(lines[0]).toMatch(/5 Jan/);
    expect(lines[0]).toMatch(/couldn't be saved/i);
    expect(lines[0]).toMatch(/updated your programme/i);
    expect(lines[1]).toMatch(/6 Jan/);
    expect(lines[1]).toMatch(/updated your programme/i);

    // The queue was drained as part of the supersede, so the offline
    // banner's queue-count chip is gone.
    await waitFor(() => {
      expect(loadQueue(TOKEN)).toEqual([]);
    });
    expect(screen.queryByTestId("portal-hep-queue-count")).toBeNull();

    // Tapping Dismiss clears the notice — same affordance the 4xx
    // path uses, so we know we didn't accidentally fork the surface.
    const user = userEvent.setup();
    await user.click(screen.getByTestId("button-portal-hep-dismiss-rejected"));
    expect(screen.queryByTestId("portal-hep-rejected-notice")).toBeNull();
  });

  /**
   * Task #1198 — when localStorage is full on the patient's phone,
   * `enqueueSubmission` returns the un-persisted entry as a
   * `STORAGE_FULL` rejection. Before this task we silently swallowed
   * the quota error and showed the patient the same "Saved locally"
   * reassurance as a real queue, so they thought their day had been
   * captured when it had actually been dropped on the floor. The
   * portal must now feed the rejection through the same per-day
   * notice path Tasks #1132/#1144 use, suppress the misleading
   * "Saved locally" line, and not add an optimistic strip row that
   * would vanish on the next reload.
   */
  it("renders a STORAGE_FULL notice (and skips 'Saved locally') when the queue write is refused mid-submit", async () => {
    portalGet.mockResolvedValueOnce(makeHep(1));
    // The submit POST fails as a network error (offline) so we fall
    // into the enqueue branch.
    portalPost.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    // Refuse only the queue-key write so the cache write earlier in
    // the lifecycle still goes through and the test can drive the
    // submit form.
    const realSetItem = Storage.prototype.setItem;
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === `hims-portal-hep-queue:${TOKEN}`) {
          throw new DOMException(
            "The quota has been exceeded.",
            "QuotaExceededError",
          );
        }
        return realSetItem.call(this, key, value);
      });

    try {
      renderPortal();

      const submit = await screen.findByTestId("button-portal-hep-submit");
      const user = userEvent.setup();
      await user.click(submit);

      // The per-day rejected notice surfaces, named with today's
      // log date and the quota-specific reason line.
      const notice = await screen.findByTestId("portal-hep-rejected-notice");
      expect(notice).toBeInTheDocument();
      const line0 = await screen.findByTestId("portal-hep-rejected-line-0");
      expect(line0.textContent ?? "").toMatch(/couldn't be saved/i);
      expect(line0.textContent ?? "").toMatch(/storage is full/i);
      expect(line0.textContent ?? "").toMatch(/freeing some space/i);
      expect(line0.textContent ?? "").toMatch(/different device/i);

      // Crucially, the misleading "Saved locally" reassurance from
      // the normal-enqueue branch must NOT fire — the entry isn't
      // actually on disk.
      expect(screen.queryByTestId("portal-hep-queued-notice")).toBeNull();

      // And no optimistic queue chip, because the queue genuinely
      // didn't grow.
      expect(screen.queryByTestId("portal-hep-queue-count")).toBeNull();

      // Sanity: only the submit POST happened, no extra GETs.
      expect(portalPost).toHaveBeenCalledTimes(1);
      expect(portalGet).toHaveBeenCalledTimes(1);
    } finally {
      setItemSpy.mockRestore();
    }
  });

  /**
   * Task #1217 — when the patient's phone is full, the HEP cache
   * write is silently refused. The page in front of them right now
   * still renders fine from the in-memory response, but the next
   * time they open the link without signal they'll see the generic
   * "this link doesn't seem to work" error instead of their cached
   * programme. The portal must warn them up-front using the same
   * dismissible notice surface Tasks #1132 / #1144 / #1198 use.
   */
  describe("Task #1217: cache-write-failed warning", () => {
    it("renders a dismissible warning when the HEP cache write is refused, even though the page still loads", async () => {
      portalGet.mockResolvedValueOnce(makeHep(1));

      const realSetItem = Storage.prototype.setItem;
      const setItemSpy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key: string, value: string) {
          if (key === `hims-portal-hep-cache:${TOKEN}`) {
            throw new DOMException(
              "The quota has been exceeded.",
              "QuotaExceededError",
            );
          }
          return realSetItem.call(this, key, value);
        });

      try {
        renderPortal();

        // The page renders fine — the response is in memory, the
        // patient can still see and tick exercises today.
        expect(await screen.findByTestId("portal-hep-title")).toBeInTheDocument();

        // The warning surfaces with patient-language guidance about
        // *both* fixes they can take (clear space or different
        // device) and the consequence (won't load offline).
        const notice = await screen.findByTestId(
          "portal-hep-cache-write-failed-notice",
        );
        expect(notice.textContent ?? "").toMatch(/couldn't save your programme/i);
        expect(notice.textContent ?? "").toMatch(/freeing some space/i);
        expect(notice.textContent ?? "").toMatch(/different device/i);
        expect(notice.textContent ?? "").toMatch(/without signal/i);

        // Tapping Dismiss removes the warning, same affordance the
        // rejected-notice (Tasks #1132/#1144) uses.
        const user = userEvent.setup();
        await user.click(
          screen.getByTestId("button-portal-hep-dismiss-cache-write-failed"),
        );
        expect(
          screen.queryByTestId("portal-hep-cache-write-failed-notice"),
        ).toBeNull();
      } finally {
        setItemSpy.mockRestore();
      }
    });

    it("does NOT show the warning when the cache write succeeds (no false positives)", async () => {
      portalGet.mockResolvedValueOnce(makeHep(1));

      renderPortal();

      // Wait for the page to settle so any async cache write has
      // happened before we assert the negative.
      await screen.findByTestId("portal-hep-title");
      await waitFor(() => {
        // Sanity: the cache really did land in storage.
        expect(
          window.localStorage.getItem(`hims-portal-hep-cache:${TOKEN}`),
        ).not.toBeNull();
      });

      expect(
        screen.queryByTestId("portal-hep-cache-write-failed-notice"),
      ).toBeNull();
    });
  });

  it("does not show a notice when the cache lands on the same HEP version (no drops happened)", async () => {
    cacheHepResponse(TOKEN, makeHep(2));
    enqueueSubmission(TOKEN, makeBody("2026-05-04"), 2, Date.now() - 2 * 60_000);

    // Server returns the same v2 — re-cache, queue is preserved.
    portalGet.mockResolvedValueOnce(makeHep(2));
    // The auto-flush after the fetch will try to send the queued
    // entry; let it succeed so the queue empties cleanly.
    portalPost.mockResolvedValueOnce({
      id: 9100,
      hepId: 7,
      patientId: 0,
      logDate: "2026-05-04",
      exercisesCompleted: { "101": true, painScore: 2 },
      overallCompliance: "done",
      patientNotes: null,
      loggedVia: "patient_app",
      createdAt: "2026-05-05T09:00:00.000Z",
    });
    // The post-flush refetch lands on v2 too — still no supersede.
    portalGet.mockResolvedValueOnce(makeHep(2));

    renderPortal();

    // Wait for the page to settle (queue drained).
    await waitFor(() => {
      expect(loadQueue(TOKEN)).toEqual([]);
    });

    // No rejected notice anywhere — nothing was actually dropped.
    expect(screen.queryByTestId("portal-hep-rejected-notice")).toBeNull();
  });
});
