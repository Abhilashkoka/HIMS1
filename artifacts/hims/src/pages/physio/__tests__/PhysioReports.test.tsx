import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1095 — lock down that the Phase 12 Physio Reports page mounts
// every chart section and re-issues all of its aggregate fetches when
// the date-range picker / refresh button change the active period.
// This exists because the page has *no* component-level coverage
// today, and the loader effect plus chart wiring is easy to break
// silently during refactors.

vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) => (
      <a href={href}>{children}</a>
    ),
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

const { api } = vi.hoisted(() => ({
  api: {
    reportSummary: vi.fn(),
    reportOutcomes: vi.fn(),
    reportAttendance: vi.fn(),
    reportHepCompliance: vi.fn(),
    reportPhysioPerformance: vi.fn(),
    reportIpdRehab: vi.fn(),
    reportAiWeekly: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: api,
}));

import PhysioReports from "../PhysioReports";

const SUMMARY = {
  period: { from: "2026-04-01T00:00:00.000Z", to: "2026-05-01T23:59:59.999Z" },
  referrals: { pending: 3, accepted: 5, inProgress: 4, newInPeriod: 2 },
  episodes: { active: 12, discharged: 7, onHold: 1, startedInPeriod: 4 },
  sessions: {
    total: 50, attended: 42, noShows: 4, cancelled: 4,
    attendanceRate: 84, noShowRate: 8, avgPainScore: 3.2,
  },
  discharges: { total: 7, avgEpisodeDays: 21 },
  safety: { openAlerts: 0 },
};

const OUTCOMES = {
  period: SUMMARY.period,
  bucket: "week" as const,
  byScore: [
    { scoreName: "NPRS", samples: 10, avgScore: 4, avgChange: -2, mcidAchievementRate: 60 },
    { scoreName: "ODI", samples: 8, avgScore: 30, avgChange: -8, mcidAchievementRate: 50 },
  ],
  // Two consecutive weekly buckets per score so the trend chart has
  // something to plot — verifies that the new over-time visualisation
  // mounts alongside the existing per-score comparison chart.
  byBucket: [
    { bucket: "2026-04-13", scoreName: "NPRS", samples: 5, avgScore: 5, mcidAchievementRate: 50 },
    { bucket: "2026-04-13", scoreName: "ODI", samples: 4, avgScore: 32, mcidAchievementRate: 40 },
    { bucket: "2026-04-20", scoreName: "NPRS", samples: 5, avgScore: 3, mcidAchievementRate: 70 },
    { bucket: "2026-04-20", scoreName: "ODI", samples: 4, avgScore: 28, mcidAchievementRate: 60 },
  ],
};

const ATTENDANCE = {
  period: SUMMARY.period,
  byDay: [
    { date: "2026-04-20", attended: 8, noShows: 1, cancelled: 0, lateCancels: 0 },
    { date: "2026-04-21", attended: 6, noShows: 0, cancelled: 1, lateCancels: 1 },
  ],
};

const HEP = {
  period: SUMMARY.period,
  distribution: [
    { compliance: "full", sessions: 18 },
    { compliance: "partial", sessions: 6 },
    { compliance: "missed", sessions: 2 },
  ],
  complianceRate: 78,
};

const IPD = {
  period: SUMMARY.period,
  byType: [
    { episodeType: "post_op", episodes: 5, avgSessions: 6 },
    { episodes: 3, episodeType: "stroke", avgSessions: 9 },
  ],
};

const PERF = {
  period: SUMMARY.period,
  byPhysio: [
    { physioId: 1, sessionsTotal: 25, sessionsAttended: 22, episodes: 5, attendanceRate: 88, avgPain: 3.1 },
    { physioId: 2, sessionsTotal: 18, sessionsAttended: 15, episodes: 4, attendanceRate: 83, avgPain: 3.4 },
  ],
};

const WEEKLY = {
  period: SUMMARY.period,
  metrics: { totalSessions: 50, attendanceRate: 84, hepComplianceRate: 78, topDiagnosis: "LBP" },
  insights: ["Attendance held steady week over week.", "HEP adherence is the main lever."],
  modelUsed: "test-model",
  source: "live",
};

// Recharts' ResponsiveContainer relies on ResizeObserver, which jsdom
// does not ship. The other physio test files dodge this by stubbing
// the chart components themselves; here the whole point is that the
// chart containers render, so install the same trivial shim the
// Webhook / DesignerCanvas suites use.
let prevResizeObserver: unknown;

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.reportSummary.mockResolvedValue(SUMMARY);
  api.reportOutcomes.mockResolvedValue(OUTCOMES);
  api.reportAttendance.mockResolvedValue(ATTENDANCE);
  api.reportHepCompliance.mockResolvedValue(HEP);
  api.reportPhysioPerformance.mockResolvedValue(PERF);
  api.reportIpdRehab.mockResolvedValue(IPD);
  api.reportAiWeekly.mockResolvedValue(WEEKLY);

  prevResizeObserver = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  (globalThis as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  cleanup();
  if (prevResizeObserver === undefined) {
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  } else {
    (globalThis as { ResizeObserver: unknown }).ResizeObserver = prevResizeObserver;
  }
});

describe("Task #1095: <PhysioReports /> — chart sections render with the active date range", () => {
  it("renders every chart container once the aggregate endpoints resolve", async () => {
    render(<PhysioReports />);

    // Wait for the first chart to mount — proxy for "all 6 fetches resolved
    // and the page has flipped out of the per-section loading state".
    await screen.findByTestId("chart-physio-outcomes");

    expect(screen.getByTestId("chart-physio-attendance")).toBeInTheDocument();
    expect(screen.getByTestId("chart-physio-attendance-rate")).toBeInTheDocument();
    expect(screen.getByTestId("chart-physio-hep")).toBeInTheDocument();
    expect(screen.getByTestId("chart-physio-ipd")).toBeInTheDocument();
    expect(screen.getByTestId("chart-physio-performance")).toBeInTheDocument();

    // Task #1134 — every section header (and the KPI row) shows the
    // active window so the user never has to scroll back to the date
    // picker. The fixture period spans Apr 1 – May 1, 2026.
    const expectedLabel = "Apr 1 – May 1, 2026";
    for (const testid of [
      "row-physio-kpis-period",
      "section-outcomes-period",
      "section-attendance-period",
      "section-hep-period",
      "section-ipd-rehab-period",
      "section-physio-performance-period",
      "section-ai-weekly-period",
    ]) {
      expect(screen.getByTestId(testid)).toHaveTextContent(expectedLabel);
    }

    // Period-bound endpoints all received the same default-window period.
    expect(api.reportSummary).toHaveBeenCalledTimes(1);
    expect(api.reportOutcomes).toHaveBeenCalledTimes(1);
    expect(api.reportAttendance).toHaveBeenCalledTimes(1);
    expect(api.reportHepCompliance).toHaveBeenCalledTimes(1);
    expect(api.reportPhysioPerformance).toHaveBeenCalledTimes(1);

    const firstCallPeriod = api.reportSummary.mock.calls[0][0] as { from: string; to: string };
    // Task #1113: IPD rehab and the AI weekly recap must also receive
    // the picker's period payload — they used to be called with no
    // arguments, which silently ignored the active window.
    for (const fn of [
      api.reportOutcomes,
      api.reportAttendance,
      api.reportHepCompliance,
      api.reportPhysioPerformance,
      api.reportIpdRehab,
      api.reportAiWeekly,
    ]) {
      expect((fn.mock.calls[0][0] as { from: string; to: string }).from).toBe(firstCallPeriod.from);
      expect((fn.mock.calls[0][0] as { from: string; to: string }).to).toBe(firstCallPeriod.to);
    }
  });

  it("re-issues every period-bound fetch with the new from/to when the picker changes", async () => {
    render(<PhysioReports />);
    await screen.findByTestId("chart-physio-outcomes");

    // Sanity: each period-bound endpoint hit once on first mount.
    expect(api.reportSummary).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByTestId("input-physio-reports-from"), {
      target: { value: "2026-01-01" },
    });
    fireEvent.change(screen.getByTestId("input-physio-reports-to"), {
      target: { value: "2026-02-15" },
    });

    // Each input change re-runs the loader effect, so by now there
    // are at least 3 calls per period-bound endpoint. Verify the
    // *latest* call carried the picker's new window with the
    // `T00:00:00.000Z` / `T23:59:59.999Z` envelope the page applies.
    await waitFor(() => {
      const calls = api.reportSummary.mock.calls;
      const last = calls[calls.length - 1][0] as { from: string; to: string };
      expect(last.from).toBe("2026-01-01T00:00:00.000Z");
      expect(last.to).toBe("2026-02-15T23:59:59.999Z");
    });

    for (const fn of [
      api.reportOutcomes,
      api.reportAttendance,
      api.reportHepCompliance,
      api.reportPhysioPerformance,
      // Task #1113: IPD rehab and AI weekly recap honour the picker
      // too, so their *latest* call must carry the picker's new
      // from/to envelope just like the other five aggregates.
      api.reportIpdRehab,
      api.reportAiWeekly,
    ]) {
      const calls = fn.mock.calls;
      const last = calls[calls.length - 1][0] as { from: string; to: string };
      expect(last.from).toBe("2026-01-01T00:00:00.000Z");
      expect(last.to).toBe("2026-02-15T23:59:59.999Z");
    }
  });

  it("re-fires every aggregate fetch when the refresh button is clicked", async () => {
    render(<PhysioReports />);
    await screen.findByTestId("chart-physio-outcomes");

    const before = {
      summary: api.reportSummary.mock.calls.length,
      outcomes: api.reportOutcomes.mock.calls.length,
      attendance: api.reportAttendance.mock.calls.length,
      hep: api.reportHepCompliance.mock.calls.length,
      perf: api.reportPhysioPerformance.mock.calls.length,
      ipd: api.reportIpdRehab.mock.calls.length,
      weekly: api.reportAiWeekly.mock.calls.length,
    };

    fireEvent.click(screen.getByTestId("button-physio-reports-refresh"));

    await waitFor(() => {
      expect(api.reportSummary.mock.calls.length).toBe(before.summary + 1);
    });
    expect(api.reportOutcomes.mock.calls.length).toBe(before.outcomes + 1);
    expect(api.reportAttendance.mock.calls.length).toBe(before.attendance + 1);
    expect(api.reportHepCompliance.mock.calls.length).toBe(before.hep + 1);
    expect(api.reportPhysioPerformance.mock.calls.length).toBe(before.perf + 1);
    // IPD and AI weekly currently ignore the period payload but still
    // sit inside the refreshKey-driven loader effect, so they MUST
    // re-fire on every refresh too — otherwise their panels would
    // stale out the moment the user hits the button.
    expect(api.reportIpdRehab.mock.calls.length).toBe(before.ipd + 1);
    expect(api.reportAiWeekly.mock.calls.length).toBe(before.weekly + 1);

    // The re-issued call still carries a from/to envelope (the page
    // re-derives it from the picker's current value on every run).
    const last = api.reportSummary.mock.calls[api.reportSummary.mock.calls.length - 1][0] as {
      from: string;
      to: string;
    };
    expect(last.from).toMatch(/T00:00:00\.000Z$/);
    expect(last.to).toMatch(/T23:59:59\.999Z$/);
  });

  it("re-renders every section's period label when the endpoints echo a new window", async () => {
    // Task #1134 — the labels live off each endpoint's `period` echo,
    // so swapping the mocks to return a fresh window and forcing a
    // re-fetch via the picker must roll all seven labels forward in
    // lockstep. Without this, only the section whose period changed
    // would update and the page would drift out of sync.
    render(<PhysioReports />);
    await screen.findByTestId("chart-physio-outcomes");

    expect(screen.getByTestId("section-outcomes-period")).toHaveTextContent(
      "Apr 1 – May 1, 2026",
    );

    const NEW_PERIOD = {
      from: "2025-12-01T00:00:00.000Z",
      to: "2025-12-31T23:59:59.999Z",
    };
    api.reportSummary.mockResolvedValue({ ...SUMMARY, period: NEW_PERIOD });
    api.reportOutcomes.mockResolvedValue({ ...OUTCOMES, period: NEW_PERIOD });
    api.reportAttendance.mockResolvedValue({ ...ATTENDANCE, period: NEW_PERIOD });
    api.reportHepCompliance.mockResolvedValue({ ...HEP, period: NEW_PERIOD });
    api.reportPhysioPerformance.mockResolvedValue({ ...PERF, period: NEW_PERIOD });
    api.reportIpdRehab.mockResolvedValue({ ...IPD, period: NEW_PERIOD });
    api.reportAiWeekly.mockResolvedValue({ ...WEEKLY, period: NEW_PERIOD });

    fireEvent.change(screen.getByTestId("input-physio-reports-from"), {
      target: { value: "2025-12-01" },
    });
    fireEvent.change(screen.getByTestId("input-physio-reports-to"), {
      target: { value: "2025-12-31" },
    });

    const expectedLabel = "Dec 1 – Dec 31, 2025";
    for (const testid of [
      "row-physio-kpis-period",
      "section-outcomes-period",
      "section-attendance-period",
      "section-hep-period",
      "section-ipd-rehab-period",
      "section-physio-performance-period",
      "section-ai-weekly-period",
    ]) {
      await waitFor(() => {
        expect(screen.getByTestId(testid)).toHaveTextContent(expectedLabel);
      });
    }
  });

  it("preserves the picker's updated window when refresh is clicked after a date change", async () => {
    render(<PhysioReports />);
    await screen.findByTestId("chart-physio-outcomes");

    fireEvent.change(screen.getByTestId("input-physio-reports-from"), {
      target: { value: "2025-12-01" },
    });
    fireEvent.change(screen.getByTestId("input-physio-reports-to"), {
      target: { value: "2025-12-31" },
    });

    // Wait for the picker change to fan back out before recording the
    // baseline, so the refresh assertion below isn't racing the input
    // change effect.
    await waitFor(() => {
      const calls = api.reportSummary.mock.calls;
      const last = calls[calls.length - 1][0] as { from: string; to: string };
      expect(last.from).toBe("2025-12-01T00:00:00.000Z");
      expect(last.to).toBe("2025-12-31T23:59:59.999Z");
    });

    const baselineSummaryCalls = api.reportSummary.mock.calls.length;

    fireEvent.click(screen.getByTestId("button-physio-reports-refresh"));

    await waitFor(() => {
      expect(api.reportSummary.mock.calls.length).toBe(baselineSummaryCalls + 1);
    });

    // The refresh-driven re-fetch must reuse the picker's *updated*
    // window — not snap back to the default 30-day envelope or to a
    // stale period from the first mount.
    for (const fn of [
      api.reportSummary,
      api.reportOutcomes,
      api.reportAttendance,
      api.reportHepCompliance,
      api.reportPhysioPerformance,
      // Task #1113: IPD rehab and AI weekly recap also re-fire on
      // refresh and must reuse the picker's *updated* window — not
      // snap back to the default 30-day envelope or to a stale period.
      api.reportIpdRehab,
      api.reportAiWeekly,
    ]) {
      const last = fn.mock.calls[fn.mock.calls.length - 1][0] as { from: string; to: string };
      expect(last.from).toBe("2025-12-01T00:00:00.000Z");
      expect(last.to).toBe("2025-12-31T23:59:59.999Z");
    }
  });
});

describe("Task #1135: <PhysioReports /> — IPD rehab subtitle reflects the picker's window", () => {
  // Task #1124 made `/api/physio/reports/ipd-rehab` echo back `period`
  // and surfaced it as a subtitle on the IPD section header so users
  // can tell at a glance what window the bars actually cover. Without
  // a component-level assertion, a future refactor of the `Section`
  // wrapper or `formatPeriodLabel` helper could silently drop the
  // label and we'd be back to "the bars look mysterious".
  it("renders the IPD section subtitle with the IPD endpoint's echoed period on first mount", async () => {
    render(<PhysioReports />);
    await screen.findByTestId("chart-physio-ipd");

    // The IPD mock returns SUMMARY.period (Apr 1 – May 1, 2026), and
    // `formatPeriodLabel` collapses the year on the from-side when the
    // window stays inside one calendar year. Match the month/day
    // labels rather than the entire string so we don't get tripped up
    // by the unicode en-dash separator the helper inserts.
    const subtitle = screen.getByTestId("section-ipd-rehab-period");
    expect(subtitle).toBeInTheDocument();
    expect(subtitle).toHaveTextContent("Apr 1");
    expect(subtitle).toHaveTextContent("May 1, 2026");
  });

  it("updates the IPD section subtitle when the date-range picker changes", async () => {
    // Echo the picker's period back from the IPD endpoint — the page
    // renders the subtitle from `ipd.data.period`, so without an
    // echo the label would freeze on whatever the first mock returned
    // even after the picker fans the new window out to every endpoint.
    api.reportIpdRehab.mockReset();
    api.reportIpdRehab.mockImplementation((p: { from: string; to: string }) =>
      Promise.resolve({ ...IPD, period: p }),
    );

    render(<PhysioReports />);
    await screen.findByTestId("chart-physio-ipd");

    fireEvent.change(screen.getByTestId("input-physio-reports-from"), {
      target: { value: "2026-01-01" },
    });
    fireEvent.change(screen.getByTestId("input-physio-reports-to"), {
      target: { value: "2026-02-15" },
    });

    // Once the IPD endpoint resolves with the picker's new window the
    // subtitle must reflect "Jan 1 – Feb 15, 2026" — the year stays
    // collapsed on the from-side because both endpoints fall in 2026.
    await waitFor(() => {
      const subtitle = screen.getByTestId("section-ipd-rehab-period");
      expect(subtitle).toHaveTextContent("Jan 1");
      expect(subtitle).toHaveTextContent("Feb 15, 2026");
    });
  });
});

describe("Task #1112: <PhysioReports /> — one failing report does not blank the page", () => {
  it("renders the failed section's *-error testid while every other section keeps mounting", async () => {
    // Reject only the HEP compliance fetch; the page header explicitly
    // promises that "per-card error states keep one slow report from
    // blanking the screen", so the surviving sections must still render
    // their chart containers, the KPI row must stay visible, and the
    // failed section must surface its own `*-error` slot with the
    // rejection's message.
    api.reportHepCompliance.mockReset();
    api.reportHepCompliance.mockRejectedValue(new Error("hep blew up"));

    render(<PhysioReports />);

    // Surviving sections still mount their chart containers — proxy
    // for "the loader effect's per-endpoint guard didn't tear the
    // whole page down on a single rejection".
    await screen.findByTestId("chart-physio-outcomes");
    expect(screen.getByTestId("chart-physio-attendance")).toBeInTheDocument();
    expect(screen.getByTestId("chart-physio-ipd")).toBeInTheDocument();
    expect(screen.getByTestId("chart-physio-performance")).toBeInTheDocument();

    // KPI row stays visible — the summary endpoint is unaffected by
    // the HEP rejection, so the top-of-page metrics must keep
    // rendering even while one card is in its error state.
    expect(screen.getByTestId("row-physio-kpis")).toBeInTheDocument();

    // The failed section surfaces its *-error testid with the
    // rejection's message (the Section wrapper renders
    // `${testid}-error` from `loadable.error`).
    const hepError = await screen.findByTestId("section-hep-error");
    expect(hepError).toHaveTextContent("hep blew up");

    // And the HEP section's chart container does NOT mount — so the
    // assertion above isn't passing trivially because the wrapper
    // rendered both the children and the error slot.
    expect(screen.queryByTestId("chart-physio-hep")).not.toBeInTheDocument();

    // Task #1185 — the failed section's header still shows the
    // requested window (sourced from the picker state) so the user
    // can tell which range the busted card was trying to plot. The
    // KPI row caption falls through the same fallback, so it must
    // also stay visible if the summary endpoint had errored. Here
    // the summary mock is fine, so we just confirm the HEP header
    // displays the picker's default 30-day window.
    const hepPeriod = screen.getByTestId("section-hep-period");
    expect(hepPeriod).toBeInTheDocument();
    expect(hepPeriod.textContent ?? "").toMatch(/\d/);
    expect(screen.getByTestId("row-physio-kpis-period")).toBeInTheDocument();
  });

  it("still shows the picker's window above the KPI row and on every section header when every endpoint fails", async () => {
    // Task #1185 — when *all* endpoints reject, none of them echo a
    // `period` back, so the page must fall through to the picker
    // state for both the KPI row caption and every section subtitle.
    // Without this, a global outage (auth flap, gateway timeout, …)
    // would blank the date context the user just configured.
    for (const fn of Object.values(api)) {
      fn.mockReset();
      fn.mockRejectedValue(new Error("everything is on fire"));
    }

    render(<PhysioReports />);

    // Pin the picker to a known window so the assertions don't
    // depend on whatever the default 30-day envelope happens to be
    // at test-clock time.
    fireEvent.change(screen.getByTestId("input-physio-reports-from"), {
      target: { value: "2026-03-01" },
    });
    fireEvent.change(screen.getByTestId("input-physio-reports-to"), {
      target: { value: "2026-03-31" },
    });

    const expectedLabel = "Mar 1 – Mar 31, 2026";
    for (const testid of [
      "row-physio-kpis-period",
      "section-outcomes-period",
      "section-attendance-period",
      "section-hep-period",
      "section-ipd-rehab-period",
      "section-physio-performance-period",
      "section-ai-weekly-period",
    ]) {
      await waitFor(() => {
        expect(screen.getByTestId(testid)).toHaveTextContent(expectedLabel);
      });
    }

    // The error slot for each section is still rendered alongside the
    // header — proves the period label sits in the header, not in the
    // children, and so survives the error branch in <Section>.
    expect(await screen.findByTestId("section-outcomes-error")).toBeInTheDocument();
    expect(screen.getByTestId("section-hep-error")).toBeInTheDocument();
  });
});

describe("Task #1267: <PhysioReports /> — humanised per-section error states", () => {
  it("shows a friendly message, the requested window, and the raw error behind a disclosure", async () => {
    api.reportHepCompliance.mockReset();
    api.reportHepCompliance.mockRejectedValue(new Error("hep blew up"));

    render(<PhysioReports />);

    // Pin the picker so the friendly message's window is deterministic.
    fireEvent.change(screen.getByTestId("input-physio-reports-from"), {
      target: { value: "2026-04-01" },
    });
    fireEvent.change(screen.getByTestId("input-physio-reports-to"), {
      target: { value: "2026-05-01" },
    });

    const hepError = await screen.findByTestId("section-hep-error");

    // Friendly, action-oriented copy — names the report, the window,
    // and tells the user what to do. No raw "hep blew up" up front.
    expect(hepError).toHaveTextContent(/We couldn.t load the HEP compliance data/);
    expect(hepError).toHaveTextContent("Apr 1 – May 1, 2026");
    expect(hepError).toHaveTextContent(/Try again, or refresh the page/);

    // The raw rejection message stays available behind "Show details"
    // for support escalations — it lives in the disclosure body, not
    // the headline.
    const raw = screen.getByTestId("section-hep-error-raw");
    expect(raw).toHaveTextContent("hep blew up");
    expect(screen.getByTestId("section-hep-error-details")).toBeInTheDocument();
  });

  it("re-fires only the failed endpoint when its 'Try again' button is clicked", async () => {
    api.reportHepCompliance.mockReset();
    api.reportHepCompliance.mockRejectedValue(new Error("hep blew up"));

    render(<PhysioReports />);

    // Let the initial fan-out settle: the failed card surfaces its
    // error and every other card resolves its chart.
    await screen.findByTestId("section-hep-error");
    await screen.findByTestId("chart-physio-outcomes");

    const before = {
      summary: api.reportSummary.mock.calls.length,
      outcomes: api.reportOutcomes.mock.calls.length,
      attendance: api.reportAttendance.mock.calls.length,
      hep: api.reportHepCompliance.mock.calls.length,
      perf: api.reportPhysioPerformance.mock.calls.length,
      ipd: api.reportIpdRehab.mock.calls.length,
      weekly: api.reportAiWeekly.mock.calls.length,
    };

    // The retry now succeeds — prove the card recovers in place.
    api.reportHepCompliance.mockReset();
    api.reportHepCompliance.mockResolvedValue(HEP);

    fireEvent.click(screen.getByTestId("section-hep-retry"));

    // Only the HEP endpoint re-fires; the other six stay untouched so
    // the retry can't stampede a healthy page.
    await waitFor(() => {
      expect(screen.getByTestId("chart-physio-hep")).toBeInTheDocument();
    });
    expect(api.reportHepCompliance.mock.calls.length).toBe(1);
    expect(api.reportSummary.mock.calls.length).toBe(before.summary);
    expect(api.reportOutcomes.mock.calls.length).toBe(before.outcomes);
    expect(api.reportAttendance.mock.calls.length).toBe(before.attendance);
    expect(api.reportPhysioPerformance.mock.calls.length).toBe(before.perf);
    expect(api.reportIpdRehab.mock.calls.length).toBe(before.ipd);
    expect(api.reportAiWeekly.mock.calls.length).toBe(before.weekly);

    // The error state is gone now that the card recovered.
    expect(screen.queryByTestId("section-hep-error")).not.toBeInTheDocument();
  });
});
