import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/**
 * Task #1145 — component-level coverage for the rejected-update notice.
 *
 * Task #1132 split the old "1 saved update couldn't be synced" toast
 * into one line per dropped day so a patient who lost three days on
 * the bus knows *which days* and *why* to re-enter. The formatter
 * helpers (`describeRejectionCode`, `formatRejectedDate`,
 * `formatRejectedNotice`) are unit-tested in isolation, but nothing
 * pinned that `PatientHepPortal` actually renders one
 * `portal-hep-rejected-line-{i}` row per entry — a regression that
 * collapsed the list back into a single line would slip through
 * today. This test fakes a flush that drops two days with different
 * reason codes and asserts both rows render distinctly, then that
 * the dismiss button clears the whole notice.
 */

const portalGet = vi.fn();
const portalPost = vi.fn();
const flushQueueMock = vi.fn();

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

// Only `flushQueue` is stubbed so the page receives the rejected
// entries we want; `formatRejectedNotice`, `describeRejectionCode`
// and the storage helpers stay real, which is the whole point —
// we're testing that the page wires the real formatter output into
// distinct list rows.
vi.mock("@/lib/physio-portal-offline", async () => {
  const actual = await vi.importActual<typeof import("@/lib/physio-portal-offline")>(
    "@/lib/physio-portal-offline",
  );
  return {
    ...actual,
    flushQueue: (...args: unknown[]) => flushQueueMock(...args),
  };
});

// InstallPrompt touches `window.matchMedia`, which jsdom doesn't ship.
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
  describeRejectionCode,
  formatRejectedDate,
  type RejectedSubmission,
} from "@/lib/physio-portal-offline";
import type { PhysioPortalHepResponse } from "@/lib/physio-portal-api";
import PatientHepPortal from "../PatientHepPortal";

const TOKEN = "tok_rejected_lines";

function makeHep(): PhysioPortalHepResponse {
  return {
    hep: {
      id: 7,
      hepName: "Knee rehab",
      hepVersion: 1,
      hepStatus: "active",
      issuedDate: "2026-05-01",
      validUntil: "2026-06-01",
      overallFrequency: "daily",
      specialInstructions: null,
    },
    patient: { firstName: "Sam" },
    exercises: [],
    recentLogs: [],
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
  flushQueueMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("Task #1145: PatientHepPortal renders one rejected-update line per dropped day", () => {
  it("renders a distinct portal-hep-rejected-line-{i} row for each rejected day with its own date and reason, and the dismiss button clears the notice", async () => {
    // Two rejections, different days and different reason codes, so
    // a regression that re-collapsed them into a single line would
    // be visible — both the date label and the reason text would
    // differ between rows. The dates are far in the past so
    // `formatRejectedDate` always renders the "Fri 15 Mar"-style
    // label rather than "today" / "yesterday", which keeps the
    // assertions stable regardless of when CI happens to run.
    const rejected: RejectedSubmission[] = [
      { id: "q1", logDate: "2024-03-15", status: 409, code: "HEP_VERSION_STALE" },
      { id: "q2", logDate: "2024-04-22", status: 410, code: "HEP_NOT_ACTIVE" },
    ];
    portalGet.mockResolvedValue(makeHep());
    // The page calls `flushQueue` once on mount via
    // `flushPendingSubmissions` after the initial fetch succeeds.
    // remaining=0 keeps the offline banner away so the only
    // user-visible artefact of the flush is the rejected notice.
    flushQueueMock.mockResolvedValueOnce({
      sent: 0,
      failed: 0,
      rejected,
      remaining: 0,
    });

    renderPortal();

    // The rejected notice container should appear with two list
    // rows — one per dropped day — keyed by their index.
    const line0 = await screen.findByTestId("portal-hep-rejected-line-0");
    const line1 = await screen.findByTestId("portal-hep-rejected-line-1");
    expect(screen.getByTestId("portal-hep-rejected-notice")).toBeInTheDocument();
    // No third row leaked in.
    expect(screen.queryByTestId("portal-hep-rejected-line-2")).toBeNull();

    const date0 = formatRejectedDate(rejected[0].logDate);
    const date1 = formatRejectedDate(rejected[1].logDate);
    const reason0 = describeRejectionCode(rejected[0].code);
    const reason1 = describeRejectionCode(rejected[1].code);
    // Sanity-check: the two reason strings really do differ, so a
    // regression that rendered the same line twice would fail the
    // assertions below rather than passing by coincidence.
    expect(reason0).not.toBeNull();
    expect(reason1).not.toBeNull();
    expect(reason0).not.toEqual(reason1);
    expect(date0).not.toEqual(date1);

    // Each line names its own date and its own patient-language
    // reason — not the other row's.
    expect(line0.textContent).toContain(date0);
    expect(line0.textContent).toContain(reason0!);
    expect(line0.textContent).not.toContain(date1);
    expect(line0.textContent).not.toContain(reason1!);

    expect(line1.textContent).toContain(date1);
    expect(line1.textContent).toContain(reason1!);
    expect(line1.textContent).not.toContain(date0);
    expect(line1.textContent).not.toContain(reason0!);

    // Dismiss removes the whole notice — both list rows with it.
    const user = userEvent.setup();
    await user.click(screen.getByTestId("button-portal-hep-dismiss-rejected"));

    await waitFor(() => {
      expect(screen.queryByTestId("portal-hep-rejected-notice")).toBeNull();
    });
    expect(screen.queryByTestId("portal-hep-rejected-line-0")).toBeNull();
    expect(screen.queryByTestId("portal-hep-rejected-line-1")).toBeNull();
  });
});
