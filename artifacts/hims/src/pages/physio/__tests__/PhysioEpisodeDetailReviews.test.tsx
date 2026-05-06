import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, within } from "@testing-library/react";

// Task #1093 — lock down the new pending-review banner on the
// episode detail Reviews tab: scheduled date, "Mark complete"
// affordance, and inline reschedule control.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

const mockParams = { id: "11" };
const setLocationSpy = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useParams: () => mockParams,
    useLocation: () => ["/physio/episodes/11", setLocationSpy],
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

// Radix Tabs only mounts the active TabsContent, and its triggers
// listen on pointer events that jsdom + fireEvent.click don't drive
// reliably. Stub the wrapper to render every TabsContent eagerly so
// the test can find the Reviews tab without simulating tab switches.
vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TabsList: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TabsTrigger: ({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) =>
    <button {...props}>{children}</button>,
  TabsContent: ({ children }: { children: React.ReactNode; value: string }) =>
    <div>{children}</div>,
}));
vi.mock("../components/SessionTimeline", () => ({
  SessionTimeline: () => <div data-testid="stub-session-timeline" />,
}));
vi.mock("../components/ProgressStatusBadge", () => ({
  ProgressStatusBadge: () => <div data-testid="stub-progress-badge" />,
}));
vi.mock("../components/AiInsightCard", () => ({
  AiInsightCard: ({ content }: { content: React.ReactNode }) => (
    <div data-testid="ai-insight-card">{content}</div>
  ),
}));

const { api } = vi.hoisted(() => ({
  api: {
    getEpisode: vi.fn(),
    setEpisodeStatus: vi.fn(),
    listAssessments: vi.fn(),
    listPlans: vi.fn(),
    listSessions: vi.fn(),
    listReviews: vi.fn(),
    listHeps: vi.fn(),
    listOutcomes: vi.fn(),
    listDischargeAssessments: vi.fn(),
    listAppointments: vi.fn(),
    rescheduleReview: vi.fn(),
    // Task #1157 — ReviewsTab now also reads/writes per-(physio,
    // episode) snooze state. The reload() Promise.all calls
    // getReviewSnooze; if it's undefined the synchronous TypeError
    // bypasses the .catch() and the whole reload throws, leaving no
    // rows mounted.
    getReviewSnooze: vi.fn().mockResolvedValue({ snooze: null }),
    snoozeReview: vi.fn().mockResolvedValue({
      snooze: { snoozedUntil: new Date(Date.now() + 86_400_000).toISOString() },
    }),
    clearReviewSnooze: vi.fn().mockResolvedValue({ ok: true }),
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

import PhysioEpisodeDetail from "../PhysioEpisodeDetail";

const EPISODE_ID = 11;
const EPISODE = {
  id: EPISODE_ID,
  orgId: 1,
  patientId: 5,
  episodeNumber: "EP-001",
  episodeStatus: "active",
  episodeType: "outpatient",
  primaryPhysioId: null,
  diagnosis: null,
  icd10Primary: null,
  bodyRegion: null,
  totalSessionsPlanned: null,
  sessionsCompleted: 0,
  sessionsCancelled: 0,
  sessionsNoShow: 0,
  startDate: null,
  dischargeDate: null,
  referralId: null,
  progressStatus: null,
};

function makeReview(overrides: Record<string, unknown> = {}) {
  return {
    id: 99,
    orgId: 1,
    episodeId: EPISODE_ID,
    patientId: 5,
    physioId: null,
    reviewDate: "2026-04-25T10:00:00.000Z",
    sessionsSinceLast: 2,
    painScore: 4,
    romMeasurements: null,
    strengthTesting: null,
    functionalScores: null,
    goalsReview: null,
    aiTrajectory: null,
    aiTrajectoryDetail: null,
    clinicalDecision: null,
    planModificationNotes: null,
    referringDoctorNotified: false,
    scheduledDate: null,
    reviewStatus: "completed",
    createdAt: "2026-04-25T10:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  api.getEpisode.mockResolvedValue(EPISODE);
  api.listReviews.mockResolvedValue({ reviews: [], pending: null });
  // Other tabs' loaders are stubbed defensively in case React renders
  // them eagerly under the Tabs wrapper.
  api.listAssessments.mockResolvedValue({ assessments: [] });
  api.listPlans.mockResolvedValue({ plans: [] });
  api.listSessions.mockResolvedValue({ sessions: [] });
  api.listHeps.mockResolvedValue({ heps: [] });
  api.listOutcomes.mockResolvedValue({ outcomes: [] });
  api.listDischargeAssessments?.mockResolvedValue?.({ discharges: [] });
  api.listAppointments?.mockResolvedValue?.({ appointments: [] });
  // Task #1157 — ReviewsTab.reload() Promise.all calls
  // getReviewSnooze. The blanket mockReset() above wipes any
  // resolved-value defaults set during the api object literal, so we
  // re-prime here. Without this, the call returns undefined
  // synchronously and `.catch()` throws, which kills the whole load
  // and leaves no banners or rows to assert against.
  api.getReviewSnooze.mockResolvedValue({ snooze: null });
  api.snoozeReview.mockResolvedValue({
    snooze: { snoozedUntil: new Date(Date.now() + 86_400_000).toISOString() },
  });
  api.clearReviewSnooze.mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function openReviewsTab() {
  render(<PhysioEpisodeDetail />);
  // Wait for the episode load so the tab list is rendered.
  await waitFor(() => expect(screen.getByTestId("tab-physio-progress")).toBeInTheDocument());
  fireEvent.click(screen.getByTestId("tab-physio-progress"));
}

describe("Task #1093 — episode Reviews tab pending banner", () => {
  it("renders the next pending review's scheduled date with a Mark complete button", async () => {
    api.listReviews.mockResolvedValue({
      reviews: [],
      pending: makeReview({
        id: 555,
        reviewStatus: "pending",
        scheduledDate: "2099-06-15",
        painScore: null,
        sessionsSinceLast: null,
      }),
    });

    await openReviewsTab();

    const banner = await screen.findByTestId("pending-physio-review-555");
    // Date label uses local date formatting; assert it contains the
    // year so we don't bind the test to a specific locale.
    expect(within(banner).getByTestId("text-pending-scheduled-date").textContent)
      .toContain("2099");
    // A future-dated pending row should be marked "Pending", not "Overdue".
    expect(within(banner).getByTestId("badge-pending-status").textContent)
      .toMatch(/Pending/i);

    // "Mark complete" routes the user to the new-review form.
    fireEvent.click(within(banner).getByTestId("button-physio-review-mark-complete"));
    expect(setLocationSpy).toHaveBeenCalledWith(
      `/physio/episodes/${EPISODE_ID}/progress/new`,
    );
  });

  it("flags pending reviews scheduled in the past as Overdue", async () => {
    api.listReviews.mockResolvedValue({
      reviews: [],
      pending: makeReview({
        id: 556,
        reviewStatus: "pending",
        scheduledDate: "2000-01-01",
      }),
    });

    await openReviewsTab();

    const banner = await screen.findByTestId("pending-physio-review-556");
    expect(within(banner).getByTestId("badge-pending-status").textContent)
      .toMatch(/Overdue/i);
  });

  it("PUTs a new scheduledDate when the user reschedules", async () => {
    api.listReviews.mockResolvedValue({
      reviews: [],
      pending: makeReview({
        id: 557,
        reviewStatus: "pending",
        scheduledDate: "2099-06-15",
      }),
    });
    api.rescheduleReview.mockResolvedValue(
      makeReview({
        id: 557,
        reviewStatus: "pending",
        scheduledDate: "2099-07-01",
      }),
    );

    await openReviewsTab();

    const banner = await screen.findByTestId("pending-physio-review-557");
    fireEvent.change(within(banner).getByTestId("input-physio-review-reschedule"), {
      target: { value: "2099-07-01" },
    });
    fireEvent.click(within(banner).getByTestId("button-physio-review-reschedule"));

    await waitFor(() => {
      expect(api.rescheduleReview).toHaveBeenCalledWith(557, "2099-07-01");
    });
    await waitFor(() => {
      expect(within(banner).getByTestId("text-pending-scheduled-date").textContent)
        .toContain("2099");
    });
  });

  it("does not render the pending banner when no pending review is scheduled", async () => {
    api.listReviews.mockResolvedValue({
      reviews: [makeReview()],
      pending: null,
    });

    await openReviewsTab();

    // The completed history row should still render.
    await screen.findByTestId("row-physio-review-99");
    expect(screen.queryByTestId(/^pending-physio-review-/)).toBeNull();
  });

  // Task #1223 — when the inbox links here with ?reviewId=N (from
  // the J4 `physio_review_due` notification payload), the matching
  // pending banner / history row should ring briefly so the
  // therapist sees what triggered the notification, and an unknown
  // id should toast instead of silently landing nowhere.
  describe("?reviewId deep-link highlight", () => {
    const originalSearch = window.location.search;
    const originalScroll = (Element.prototype as unknown as { scrollIntoView?: () => void }).scrollIntoView;
    beforeEach(() => {
      // jsdom doesn't implement scrollIntoView; the highlight effect
      // calls it via querySelector — stub it so we don't throw.
      (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
    });
    afterEach(() => {
      window.history.replaceState({}, "", "/" + originalSearch);
      if (originalScroll) {
        (Element.prototype as unknown as { scrollIntoView?: () => void }).scrollIntoView = originalScroll;
      } else {
        delete (Element.prototype as unknown as { scrollIntoView?: () => void }).scrollIntoView;
      }
    });

    it("rings the matching pending banner when ?reviewId matches", async () => {
      window.history.replaceState({}, "", "/?reviewId=558");
      api.listReviews.mockResolvedValue({
        reviews: [],
        pending: makeReview({
          id: 558,
          reviewStatus: "pending",
          scheduledDate: "2099-06-15",
        }),
      });

      render(<PhysioEpisodeDetail />);

      const banner = await screen.findByTestId("pending-physio-review-558");
      await waitFor(() => {
        expect(banner.getAttribute("data-highlighted")).toBe("true");
      });
    });

    it("rings the matching history row when ?reviewId points at a completed review", async () => {
      window.history.replaceState({}, "", "/?reviewId=100");
      api.listReviews.mockResolvedValue({
        reviews: [makeReview({ id: 100, reviewStatus: "completed" })],
        pending: null,
      });

      render(<PhysioEpisodeDetail />);

      const row = await screen.findByTestId("row-physio-review-100");
      await waitFor(() => {
        expect(row.getAttribute("data-highlighted")).toBe("true");
      });
    });

    it("toasts and skips the highlight when ?reviewId is unknown", async () => {
      window.history.replaceState({}, "", "/?reviewId=9999");
      api.listReviews.mockResolvedValue({
        reviews: [makeReview({ id: 100, reviewStatus: "completed" })],
        pending: null,
      });

      render(<PhysioEpisodeDetail />);

      await screen.findByTestId("row-physio-review-100");
      await waitFor(() => {
        expect(toastSpy).toHaveBeenCalledWith(
          expect.objectContaining({ title: expect.stringMatching(/find that review/i) }),
        );
      });
      const row = screen.getByTestId("row-physio-review-100");
      expect(row.getAttribute("data-highlighted")).toBeNull();
    });
  });

  it("visually distinguishes the completed history rows with a Completed badge", async () => {
    api.listReviews.mockResolvedValue({
      reviews: [makeReview({ id: 100, reviewStatus: "completed" })],
      pending: makeReview({
        id: 558,
        reviewStatus: "pending",
        scheduledDate: "2099-06-15",
      }),
    });

    await openReviewsTab();

    const completed = await screen.findByTestId("row-physio-review-100");
    expect(completed.textContent).toMatch(/Completed/);
    // The pending banner is rendered separately above the history.
    const pending = screen.getByTestId("pending-physio-review-558");
    expect(pending.textContent).toMatch(/Pending|Overdue/);
  });
});
