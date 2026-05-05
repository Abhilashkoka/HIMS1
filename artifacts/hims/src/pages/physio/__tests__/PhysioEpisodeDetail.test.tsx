import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

// Task #1129 — lock down that the episode detail Outcomes tab now
// renders the OutcomeTrendChart (plus the MCID-achieved badge) when
// the episode has any recorded outcome scores, and falls back to the
// empty state when there are none.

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
// the test can find the Outcomes tab without simulating tab switches.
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

// recharts pulls in ResizeObserver / DOM dimensions which jsdom hates;
// we only care that the chart container is mounted, not its visuals.
vi.mock("../components/OutcomeTrendChart", () => ({
  OutcomeTrendChart: ({ scores }: { scores: Array<{ id: number }> }) => (
    <div data-testid="stub-outcome-trend-chart" data-score-count={scores.length} />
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
    getHep: vi.fn(),
    listOutcomes: vi.fn(),
    getDischarge: vi.fn(),
    listAppointments: vi.fn(),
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

function makeScore(overrides: Record<string, unknown> = {}) {
  return {
    id: 77,
    orgId: 1,
    episodeId: EPISODE_ID,
    patientId: 5,
    physioId: null,
    scoreDate: "2026-04-20",
    measurementPoint: "baseline",
    scoreName: "NPRS",
    rawScore: "6",
    maxScore: "10",
    percentageScore: "60",
    interpretation: "Moderate pain at baseline",
    changeFromBaseline: null,
    mcidAchieved: null,
    createdAt: "2026-04-20T10:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  api.getEpisode.mockResolvedValue(EPISODE);
  // Defensive stubs — every tab loader fires under the eager Tabs
  // stub, so each list endpoint must resolve to keep the page from
  // toasting "could not load" errors.
  api.listAssessments.mockResolvedValue({ assessments: [] });
  api.listPlans.mockResolvedValue({ plans: [] });
  api.listSessions.mockResolvedValue({ sessions: [] });
  api.listReviews.mockResolvedValue({ reviews: [], pending: null });
  api.listHeps.mockResolvedValue({ heps: [] });
  api.getHep.mockResolvedValue(null);
  api.listOutcomes.mockResolvedValue({ outcomes: [] });
  api.getDischarge.mockResolvedValue(null);
  api.listAppointments.mockResolvedValue({ appointments: [] });
});

afterEach(() => {
  cleanup();
});

describe("Task #1129 — episode Outcomes tab trend chart", () => {
  it("shows the empty state and no trend chart when there are no scores", async () => {
    api.listOutcomes.mockResolvedValue({ outcomes: [] });

    render(<PhysioEpisodeDetail />);

    // Wait for the empty-state placeholder to confirm the Outcomes
    // tab finished loading.
    await screen.findByTestId("empty-physio-outcomes");

    expect(screen.queryByTestId("physio-episode-outcomes-trend")).toBeNull();
    expect(screen.queryByTestId("stub-outcome-trend-chart")).toBeNull();
    expect(screen.queryByTestId("physio-episode-outcomes-mcid-count")).toBeNull();
  });

  it("renders the trend chart container when the episode has any recorded scores", async () => {
    api.listOutcomes.mockResolvedValue({
      outcomes: [
        makeScore({ id: 77, scoreDate: "2026-04-20", mcidAchieved: null }),
        makeScore({ id: 78, scoreDate: "2026-04-27", rawScore: "4", mcidAchieved: null }),
      ],
    });

    render(<PhysioEpisodeDetail />);

    const trend = await screen.findByTestId("physio-episode-outcomes-trend");
    const chart = await screen.findByTestId("stub-outcome-trend-chart");
    expect(trend).toContainElement(chart);
    // The chart receives the full scores array, not just the recent slice.
    expect(chart.getAttribute("data-score-count")).toBe("2");
    // Empty state must NOT also render alongside the chart.
    expect(screen.queryByTestId("empty-physio-outcomes")).toBeNull();
  });

  it("hides the MCID-achieved badge when no score has mcidAchieved === true", async () => {
    api.listOutcomes.mockResolvedValue({
      outcomes: [
        makeScore({ id: 77, mcidAchieved: null }),
        makeScore({ id: 78, mcidAchieved: false }),
      ],
    });

    render(<PhysioEpisodeDetail />);

    await screen.findByTestId("physio-episode-outcomes-trend");
    expect(screen.queryByTestId("physio-episode-outcomes-mcid-count")).toBeNull();
  });

  it("shows the MCID-achieved badge with the correct count when at least one score achieved MCID", async () => {
    api.listOutcomes.mockResolvedValue({
      outcomes: [
        makeScore({ id: 77, mcidAchieved: null }),
        makeScore({ id: 78, mcidAchieved: true }),
        makeScore({ id: 79, mcidAchieved: true }),
      ],
    });

    render(<PhysioEpisodeDetail />);

    const badge = await screen.findByTestId("physio-episode-outcomes-mcid-count");
    expect(badge.textContent).toMatch(/2 MCID achieved/);
  });
});
