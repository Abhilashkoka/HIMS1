import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

// Task #1125 — the dashboard now rolls up today's late check-ins into
// a KPI tile and a drill-down list. These tests lock down:
//   • the KPI count matches the source of truth (appointments where
//     `lateByMinutes > 0`);
//   • the drill-down lists the late patients with minutes-late,
//     therapist and appointment time;
//   • the appointments fetch is scoped to today's date on both ends.

vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    // Mirror wouter v3's Link, which renders its own single <a> and
    // forwards className/data-testid/etc. straight onto it. The page no
    // longer nests its own <a> child, so the mock just spreads props.
    Link: ({
      href,
      children,
      ...rest
    }: {
      href?: string;
      children: React.ReactNode;
    } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
      <a href={href} {...rest}>
        {children}
      </a>
    ),
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

// Task #1172 — the overdue-reviews caseload picker is gated on the
// caller's role via `useOptionalAuth`. Stubbing the hook here lets
// individual tests pretend the page is being rendered for a manager
// (which surfaces the picker) or a rank-and-file physiotherapist
// (which keeps the picker hidden, the pre-1172 behaviour). Tests
// that don't override the mock fall through to `null` (no auth
// context), matching the legacy assumption.
const { authMock } = vi.hoisted(() => ({
  authMock: { current: null as null | { user: { id: number; role: string } } },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useOptionalAuth: () => authMock.current,
  useAuth: () => {
    if (!authMock.current) throw new Error("useAuth must be used within AuthProvider");
    return authMock.current;
  },
}));

const { api } = vi.hoisted(() => ({
  api: {
    queueReferrals: vi.fn(),
    reportSummary: vi.fn(),
    listAppointments: vi.fn(),
    upcomingReviews: vi.fn(),
    listOverdueReviews: vi.fn(),
    createReview: vi.fn(),
    rescheduleReview: vi.fn(),
    lateCheckinSummary: vi.fn(),
    packageStats: vi.fn(),
    rescheduleQueue: vi.fn(),
    clearReschedule: vi.fn(),
    // Task #1154 — the "Complete review" modal renders the shared
    // ProgressReviewForm, which loads episode context on mount and
    // submits via createReview. Stub the form's data calls so the
    // dialog can render inside the dashboard tests.
    getReview: vi.fn(),
    listSessions: vi.fn(),
    listReviews: vi.fn(),
    listOutcomes: vi.fn(),
    getEpisode: vi.fn(),
    updateReview: vi.fn(),
    ai: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: api,
}));

import PhysioDashboard from "../PhysioDashboard";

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

function appt(overrides: Partial<{
  id: number;
  startTime: string;
  patientId: number;
  physioId: number | null;
  lateByMinutes: number | null;
  patientName: string | null;
  physioName: string | null;
}>) {
  return {
    id: overrides.id ?? 1,
    orgId: 1,
    branchId: null,
    episodeId: null,
    patientId: overrides.patientId ?? 100,
    physioId: overrides.physioId ?? null,
    appointmentType: "session" as const,
    appointmentDate: "2026-05-05",
    startTime: overrides.startTime ?? "09:00:00",
    endTime: null,
    durationMinutes: 30,
    appointmentStatus: "completed" as const,
    sessionNoteId: null,
    billingInvoiceId: null,
    cancellationReason: null,
    noShowRiskScore: null,
    lateByMinutes: overrides.lateByMinutes ?? null,
    createdBy: null,
    createdAt: "2026-05-05T00:00:00Z",
    updatedAt: "2026-05-05T00:00:00Z",
    patientName: overrides.patientName ?? null,
    physioName: overrides.physioName ?? null,
  };
}

beforeEach(() => {
  authMock.current = null;
  for (const fn of Object.values(api)) fn.mockReset();
  api.queueReferrals.mockResolvedValue({ referrals: [] });
  api.reportSummary.mockResolvedValue(SUMMARY);
  api.upcomingReviews.mockResolvedValue({ reviews: [] });
  // Default to "no overdue reviews" so existing late-checkin tests
  // can keep their original assumptions; the Task #1158 block below
  // overrides this on the cases that exercise the new widget.
  api.listOverdueReviews.mockResolvedValue({ reviews: [], count: 0, physioId: 7 });
  // Task #1139 — by-therapist rollup + 14-day sparkline. Default to a
  // benign payload so the tile-only tests above don't have to care.
  // Test cases below override this for the rollup / sparkline assertions.
  api.lateCheckinSummary.mockResolvedValue({
    range: { from: "2026-05-05", to: "2026-05-05" },
    trend: { from: "2026-04-22", to: "2026-05-05", byDay: [] },
    byTherapist: [],
  });
  // Default to an empty package rollup so existing tests don't have to
  // care; the Task #1073 block overrides this for the widget assertions.
  api.packageStats.mockResolvedValue({
    activePackages: 0,
    expiringSoon: 0,
    sessionsOwed: 0,
    revenueThisMonth: 0,
    packages: [],
  });
  // Task #1104 — reschedule queue. Default to empty so the widget
  // stays hidden for tests that don't exercise it.
  api.rescheduleQueue.mockResolvedValue({ appointments: [], count: 0 });
  api.clearReschedule.mockResolvedValue({});
  // Task #1154 — ProgressReviewForm (rendered inside the "Complete
  // review" modal) loads episode context on mount. Default to benign
  // empty payloads so the dialog can open without throwing; tests that
  // submit override createReview.
  api.getReview.mockResolvedValue(null);
  api.listSessions.mockResolvedValue({ sessions: [] });
  api.listReviews.mockResolvedValue({ reviews: [] });
  api.listOutcomes.mockResolvedValue({ scores: [] });
  api.getEpisode.mockResolvedValue({ episode: { id: 10 } });
  api.ai.mockResolvedValue({});
  api.createReview.mockResolvedValue({ id: 999 });
  api.rescheduleReview.mockResolvedValue({ id: 1 });
  api.listAppointments.mockResolvedValue({
    appointments: [
      // Two late check-ins (different therapists/times) plus one
      // on-time row that must NOT contribute to the count.
      // Task #1140 — server-joined `patientName`/`physioName` flow
      // through so the drill-down shows names alongside the IDs.
      appt({
        id: 11,
        patientId: 501,
        physioId: 7,
        startTime: "09:00:00",
        lateByMinutes: 12,
        patientName: "Jane Patient",
        physioName: "Dr. Smith",
      }),
      appt({
        id: 12,
        patientId: 502,
        physioId: 8,
        startTime: "10:30:00",
        lateByMinutes: 5,
        patientName: "John Other",
        // Server-side join falls back to username when full_name is
        // missing so the therapist column never collapses to a bare id.
        physioName: "ortho-physio-2",
      }),
      appt({ id: 13, patientId: 503, physioId: 7, startTime: "11:00:00", lateByMinutes: null }),
      // `lateByMinutes === 0` is the "checked in inside grace window"
      // shape; treat as on-time.
      appt({ id: 14, patientId: 504, physioId: 9, startTime: "11:30:00", lateByMinutes: 0 }),
    ],
    limit: 500,
    offset: 0,
  });
});

afterEach(() => {
  cleanup();
});

describe("Task #1125: <PhysioDashboard /> — late check-in roll-up", () => {
  it("renders the late-check-ins KPI tile with today's count", async () => {
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    // Two appointments with lateByMinutes > 0 → count of 2.
    expect(kpi.textContent).toContain("2");
    expect(kpi.textContent).toMatch(/17 min total today/);

    // Fetch is scoped to a single calendar day on both ends, matching
    // the appointment row's `late_by_minutes` source.
    const args = api.listAppointments.mock.calls[0][0] as Record<string, unknown>;
    expect(args.from).toBe(args.to);
  });

  it("drills into a list of late patients with minutes-late, therapist and time", async () => {
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    await waitFor(() => {
      expect(screen.getByTestId("panel-physio-dashboard-late-checkins")).toBeInTheDocument();
    });

    const rowOne = screen.getByTestId("row-physio-dashboard-late-11");
    expect(rowOne.textContent).toContain("09:00");
    // Task #1140 — names from the server-side join show up alongside
    // (not instead of) the raw IDs so receptionists can act on the
    // row without flipping to the schedule.
    expect(rowOne.textContent).toContain("Jane Patient");
    expect(rowOne.textContent).toContain("Dr. Smith");
    expect(rowOne.textContent).toContain("#501");
    expect(rowOne.textContent).toContain("#7");
    expect(rowOne.textContent).toContain("+12m");

    const rowTwo = screen.getByTestId("row-physio-dashboard-late-12");
    expect(rowTwo.textContent).toContain("10:30");
    expect(rowTwo.textContent).toContain("John Other");
    expect(rowTwo.textContent).toContain("ortho-physio-2");
    expect(rowTwo.textContent).toContain("#502");
    expect(rowTwo.textContent).toContain("#8");
    expect(rowTwo.textContent).toContain("+5m");

    // On-time rows are excluded from the drill-down.
    expect(screen.queryByTestId("row-physio-dashboard-late-13")).toBeNull();
    expect(screen.queryByTestId("row-physio-dashboard-late-14")).toBeNull();
  });

  it("shows an empty state when no one is late today", async () => {
    api.listAppointments.mockResolvedValue({
      appointments: [
        appt({ id: 21, patientId: 600, physioId: 5, startTime: "09:00:00", lateByMinutes: null }),
      ],
      limit: 500,
      offset: 0,
    });
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    expect(kpi.textContent).toContain("0");
    expect(kpi.textContent).toMatch(/On time today/);

    fireEvent.click(kpi);
    await waitFor(() => {
      expect(screen.getByTestId("text-physio-dashboard-late-empty")).toBeInTheDocument();
    });
  });

  it("still renders the rest of the dashboard if the appointments fetch fails", async () => {
    api.listAppointments.mockRejectedValue(new Error("boom"));
    render(<PhysioDashboard />);

    // KPI bar renders (driven by reportSummary), and the late tile
    // gracefully degrades to a zero count instead of blanking the page.
    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    expect(kpi.textContent).toContain("0");
    expect(screen.getByTestId("kpi-physio-dashboard-attendance")).toBeInTheDocument();
  });
});

// Task #1139 — therapist-lead view on the late check-ins panel. The
// dashboard now also shows:
//   • a by-therapist rollup (count + total minutes) for the selected
//     range (Today / Last 7 days);
//   • a 14-day sparkline of late check-ins so leads can spot pattern
//     weeks even when today happens to be quiet.
// Both come from the new `lateCheckinSummary` aggregate endpoint.
describe("Task #1139: <PhysioDashboard /> — late check-ins by therapist", () => {
  it("requests today's rollup and a 14-day trend on mount", async () => {
    render(<PhysioDashboard />);

    await waitFor(() => {
      expect(api.lateCheckinSummary).toHaveBeenCalled();
    });
    const args = api.lateCheckinSummary.mock.calls[0][0] as Record<string, unknown>;
    expect(args.from).toBe(args.to); // today range by default
    expect(args.trendDays).toBe(14);
  });

  it("renders the by-therapist rollup with count + total minutes per therapist", async () => {
    api.lateCheckinSummary.mockResolvedValue({
      range: { from: "2026-05-05", to: "2026-05-05" },
      trend: { from: "2026-04-22", to: "2026-05-05", byDay: [] },
      byTherapist: [
        // Full name available — render it as the primary label.
        { physioId: 7, physioName: "Dr. Asha Patel", lateCount: 3, totalMinutes: 27 },
        // No full_name on the user row, but the server-side
        // COALESCE falls back to the username so the lead still
        // sees a human-readable label instead of just "#8".
        { physioId: 8, physioName: "ortho-physio-2", lateCount: 1, totalMinutes: 5 },
        { physioId: null, physioName: null, lateCount: 1, totalMinutes: 2 },
      ],
    });
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    const rollup = await screen.findByTestId(
      "table-physio-dashboard-late-by-therapist",
    );
    expect(rollup).toBeInTheDocument();

    const top = screen.getByTestId("row-physio-dashboard-late-by-therapist-7");
    expect(top.textContent).toContain("Dr. Asha Patel");
    expect(top.textContent).toContain("#7");
    expect(top.textContent).toContain("3");
    expect(top.textContent).toContain("27m");

    // Username fallback: when full_name is null/blank the server
    // returns the username instead of leaving the row faceless.
    const second = screen.getByTestId("row-physio-dashboard-late-by-therapist-8");
    expect(second.textContent).toContain("ortho-physio-2");
    expect(second.textContent).toContain("#8");
    expect(second.textContent).toContain("5m");

    // Unassigned appointments collapse into a labelled row instead of
    // disappearing — leads still need to see that someone slipped
    // through without a therapist on the booking.
    const unassigned = screen.getByTestId(
      "row-physio-dashboard-late-by-therapist-unassigned",
    );
    expect(unassigned.textContent).toContain("Unassigned");
    expect(unassigned.textContent).toContain("2m");

    // Total row sums everything so the lead doesn't have to add up
    // the per-therapist counts in their head.
    const total = screen.getByTestId("row-physio-dashboard-late-by-therapist-total");
    expect(total.textContent).toContain("5"); // 3 + 1 + 1
    expect(total.textContent).toContain("34m"); // 27 + 5 + 2
  });

  it("re-fetches the rollup with a 7-day window when 'Last 7 days' is selected", async () => {
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    // Wait for the panel + initial fetch to settle.
    await screen.findByTestId("panel-physio-dashboard-late-by-therapist");
    await waitFor(() => {
      expect(api.lateCheckinSummary).toHaveBeenCalled();
    });
    const initialCalls = api.lateCheckinSummary.mock.calls.length;

    fireEvent.click(screen.getByTestId("btn-physio-dashboard-late-range-7d"));

    await waitFor(() => {
      expect(api.lateCheckinSummary.mock.calls.length).toBeGreaterThan(initialCalls);
    });
    const lastCall = api.lateCheckinSummary.mock.calls.at(-1)![0] as Record<
      string,
      unknown
    >;
    // The new request spans 7 days: from + 6 days = to.
    const fromDate = new Date(`${lastCall.from as string}T00:00:00Z`).getTime();
    const toDate = new Date(`${lastCall.to as string}T00:00:00Z`).getTime();
    const dayMs = 24 * 60 * 60 * 1000;
    expect(Math.round((toDate - fromDate) / dayMs)).toBe(6);
  });

  it("renders a 14-day sparkline using the trend payload", async () => {
    api.lateCheckinSummary.mockResolvedValue({
      range: { from: "2026-05-05", to: "2026-05-05" },
      trend: {
        from: "2026-04-22",
        to: "2026-05-05",
        byDay: [
          { date: "2026-05-04", lateCount: 4, totalMinutes: 18 },
          { date: "2026-05-05", lateCount: 2, totalMinutes: 17 },
        ],
      },
      byTherapist: [],
    });
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    const svg = await screen.findByTestId("svg-physio-dashboard-late-trend");
    expect(svg).toBeInTheDocument();

    // Days with non-zero late counts are stamped on the chart so a
    // lead can hover them to see the per-day count.
    const peakDot = await screen.findByTestId(
      "dot-physio-dashboard-late-trend-2026-05-04",
    );
    expect(peakDot.getAttribute("data-late-count")).toBe("4");

    // Days with no late arrivals are still plotted (zero-filled) so
    // the x-axis stays evenly spaced across the trailing 14 days.
    const zeroDot = screen.getByTestId(
      "dot-physio-dashboard-late-trend-2026-04-22",
    );
    expect(zeroDot.getAttribute("data-late-count")).toBe("0");

    const total = screen.getByTestId("text-physio-dashboard-late-trend-total");
    expect(total.textContent).toContain("6 total"); // 4 + 2
  });

  it("shows an empty rollup state when no therapist had late arrivals in the range", async () => {
    render(<PhysioDashboard />); // default mock: empty byTherapist

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-late-by-therapist-empty"),
      ).toBeInTheDocument();
    });
  });

  it("still renders the rest of the dashboard if the late-checkin summary fetch fails", async () => {
    api.lateCheckinSummary.mockRejectedValue(new Error("boom"));
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    // The rollup surfaces an explicit "couldn't load" message instead
    // of crashing the dashboard or sitting on a misleading "Loading…"
    // placeholder. The per-row drill-down still renders off the
    // existing appointments fetch.
    await waitFor(() => {
      expect(screen.getByTestId("table-physio-dashboard-late")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-late-by-therapist-error"),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("text-physio-dashboard-late-by-therapist-loading"),
    ).not.toBeInTheDocument();
  });
});

// Task #1193 — clicking a therapist row in the by-therapist rollup
// pivots the per-row drill-down to that therapist only, with a
// clearly-visible "All therapists" affordance to clear the filter
// and the active filter mirrored in the panel header.
describe("Task #1193: <PhysioDashboard /> — per-therapist filter chip", () => {
  beforeEach(() => {
    api.lateCheckinSummary.mockResolvedValue({
      range: { from: "2026-05-05", to: "2026-05-05" },
      trend: { from: "2026-04-22", to: "2026-05-05", byDay: [] },
      byTherapist: [
        { physioId: 7, lateCount: 1, totalMinutes: 12 },
        { physioId: 8, lateCount: 1, totalMinutes: 5 },
      ],
    });
  });

  it("filters the per-row drill-down to the clicked therapist's late check-ins", async () => {
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    // Both therapists' rows are visible in the unfiltered drill-down.
    await screen.findByTestId("row-physio-dashboard-late-11");
    expect(screen.getByTestId("row-physio-dashboard-late-12")).toBeInTheDocument();

    // Click Dr. Smith's (physio #7) rollup row → drill-down narrows
    // to that therapist's late check-ins only.
    fireEvent.click(screen.getByTestId("row-physio-dashboard-late-by-therapist-7"));

    await waitFor(() => {
      expect(screen.queryByTestId("row-physio-dashboard-late-12")).toBeNull();
    });
    expect(screen.getByTestId("row-physio-dashboard-late-11")).toBeInTheDocument();

    // Active filter is mirrored in the panel header so the lead knows
    // what they're looking at, with the therapist's name surfaced from
    // the server-side join.
    const chip = screen.getByTestId("chip-physio-dashboard-late-filter");
    expect(chip.textContent).toContain("Dr. Smith");

    // The selected rollup row is flagged for visual highlighting.
    expect(
      screen
        .getByTestId("row-physio-dashboard-late-by-therapist-7")
        .getAttribute("data-selected"),
    ).toBe("true");
  });

  it("restores the unfiltered view via the 'All therapists' affordance", async () => {
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    await screen.findByTestId("row-physio-dashboard-late-by-therapist-7");
    fireEvent.click(screen.getByTestId("row-physio-dashboard-late-by-therapist-7"));

    await waitFor(() => {
      expect(screen.queryByTestId("row-physio-dashboard-late-12")).toBeNull();
    });

    // Clear via the header chip's "All therapists" button → drill-down
    // is restored and the filter chip is gone.
    fireEvent.click(screen.getByTestId("btn-physio-dashboard-late-filter-clear"));

    await waitFor(() => {
      expect(screen.getByTestId("row-physio-dashboard-late-12")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("chip-physio-dashboard-late-filter")).toBeNull();
  });

  it("toggles the filter off when the same therapist row is clicked again", async () => {
    render(<PhysioDashboard />);

    const kpi = await screen.findByTestId("kpi-physio-dashboard-late-checkins");
    fireEvent.click(kpi);

    await screen.findByTestId("row-physio-dashboard-late-by-therapist-7");
    fireEvent.click(screen.getByTestId("row-physio-dashboard-late-by-therapist-7"));

    await waitFor(() => {
      expect(screen.queryByTestId("row-physio-dashboard-late-12")).toBeNull();
    });

    fireEvent.click(screen.getByTestId("row-physio-dashboard-late-by-therapist-7"));

    await waitFor(() => {
      expect(screen.getByTestId("row-physio-dashboard-late-12")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("chip-physio-dashboard-late-filter")).toBeNull();
  });
});

// Task #1120 — "Next reviews due" widget. The widget should:
//   • render a row per pending review with patient + episode context;
//   • visually distinguish overdue / today / upcoming buckets so a
//     clinician can triage at a glance;
//   • show an empty state when nothing is due;
//   • not blank the dashboard if the upcomingReviews fetch fails.
function review(overrides: {
  id: number;
  episodeId?: number;
  patientId?: number;
  scheduledDate: string | null;
  episodeNumber?: string | null;
  patientFirstName?: string | null;
  patientLastName?: string | null;
  patientMrn?: string | null;
  diagnosis?: string | null;
}) {
  return {
    id: overrides.id,
    episodeId: overrides.episodeId ?? overrides.id * 10,
    patientId: overrides.patientId ?? overrides.id * 100,
    physioId: 7,
    scheduledDate: overrides.scheduledDate,
    episodeNumber: overrides.episodeNumber ?? `EP-${overrides.id}`,
    diagnosis: overrides.diagnosis ?? "ACL reconstruction",
    bodyRegion: "knee",
    branchId: null,
    patientFirstName: overrides.patientFirstName ?? "Pat",
    patientLastName: overrides.patientLastName ?? `Test${overrides.id}`,
    patientMrn: overrides.patientMrn ?? `MRN-${overrides.id}`,
  };
}

describe("Task #1120: <PhysioDashboard /> — next reviews due widget", () => {
  it("renders a row per pending review with patient + episode context", async () => {
    // Today is fixed at 2026-05-05 by the env (Date is real here, but
    // we use a wide date span so the bucketing is stable). The 3 rows
    // exercise overdue / today / upcoming so the visual buckets fire.
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    api.upcomingReviews.mockResolvedValue({
      reviews: [
        review({
          id: 1,
          scheduledDate: fiveDaysAgo,
          patientFirstName: "Asha",
          patientLastName: "Rao",
          patientMrn: "MRN-AR-1",
          episodeNumber: "EP-2026-001",
          diagnosis: "Post-op knee",
        }),
        review({
          id: 2,
          scheduledDate: today,
          patientFirstName: "Bo",
          patientLastName: "Lee",
          episodeNumber: "EP-2026-002",
        }),
        review({
          id: 3,
          scheduledDate: tomorrow,
          patientFirstName: "Cy",
          patientLastName: "Mehta",
          episodeNumber: "EP-2026-003",
        }),
      ],
    });

    render(<PhysioDashboard />);

    const card = await screen.findByTestId("card-physio-dashboard-upcoming-reviews");
    expect(card).toBeInTheDocument();

    const rowOverdue = await screen.findByTestId(
      "row-physio-dashboard-upcoming-review-1",
    );
    expect(rowOverdue.dataset.bucket).toBe("overdue");
    expect(rowOverdue.textContent).toContain("EP-2026-001");
    expect(rowOverdue.textContent).toContain("Asha Rao");
    expect(rowOverdue.textContent).toContain("MRN-AR-1");
    expect(rowOverdue.textContent).toContain("Post-op knee");
    // Overdue label includes the day delta so the clinician can
    // immediately see how late the review is.
    expect(rowOverdue.textContent).toMatch(/5 days overdue/);

    const rowToday = screen.getByTestId("row-physio-dashboard-upcoming-review-2");
    expect(rowToday.dataset.bucket).toBe("today");
    expect(rowToday.textContent).toContain("Today");
    expect(rowToday.textContent).toContain("Bo Lee");

    const rowUpcoming = screen.getByTestId("row-physio-dashboard-upcoming-review-3");
    expect(rowUpcoming.dataset.bucket).toBe("upcoming");
    expect(rowUpcoming.textContent).toMatch(/Tomorrow/);

    // Each row deep-links to the matching episode page so the
    // clinician can complete the review with a single click. The
    // wouter Link mock above renders the parent <a href=...> wrapper
    // around the testid'd inner anchor, matching the dashboard's
    // existing `<Link><a data-testid=…>` pattern.
    const inner = screen.getByTestId("link-physio-dashboard-upcoming-review-1");
    const wrapper = inner.closest("a[href]");
    expect(wrapper?.getAttribute("href")).toBe("/physio/episodes/10");

    // Header summary surfaces the overdue / today counts so a quick
    // scan of the dashboard tells the clinician how urgent the queue is.
    const summary = screen.getByTestId(
      "text-physio-dashboard-upcoming-reviews-summary",
    );
    expect(summary.textContent).toContain("1 overdue");
    expect(summary.textContent).toContain("1 today");
  });

  it("shows an empty state when no reviews are due", async () => {
    api.upcomingReviews.mockResolvedValue({ reviews: [] });
    render(<PhysioDashboard />);

    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-upcoming-reviews-empty"),
      ).toBeInTheDocument();
    });
    // No row testids leak when the list is empty.
    expect(
      screen.queryByTestId("list-physio-dashboard-upcoming-reviews"),
    ).toBeNull();
  });

  it("still renders the rest of the dashboard if the upcomingReviews fetch fails", async () => {
    api.upcomingReviews.mockRejectedValue(new Error("boom"));
    render(<PhysioDashboard />);

    // The widget gracefully renders the empty state instead of
    // blanking the surrounding KPIs / referral queue.
    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-upcoming-reviews-empty"),
      ).toBeInTheDocument();
    });
    expect(screen.getByTestId("kpi-physio-dashboard-attendance")).toBeInTheDocument();
  });
});

describe("Task #1154: <PhysioDashboard /> — inline complete / reschedule on next reviews due", () => {
  it("opens the full review form in a modal, pre-filled with the row's episode", async () => {
    api.upcomingReviews.mockResolvedValue({
      reviews: [
        review({
          id: 1,
          episodeId: 42,
          scheduledDate: new Date().toISOString().slice(0, 10),
          patientFirstName: "Asha",
          patientLastName: "Rao",
          episodeNumber: "EP-2026-001",
        }),
      ],
    });

    render(<PhysioDashboard />);

    const completeBtn = await screen.findByTestId(
      "button-physio-dashboard-upcoming-review-complete-1",
    );
    fireEvent.click(completeBtn);

    // The modal renders and shows the patient/episode context label.
    const dialog = await screen.findByTestId(
      "dialog-physio-dashboard-complete-review",
    );
    expect(dialog).toBeInTheDocument();
    const ctx = screen.getByTestId(
      "text-physio-dashboard-complete-review-context",
    );
    expect(ctx.textContent).toContain("EP-2026-001");
    expect(ctx.textContent).toContain("Asha Rao");

    // The form loads the surfaced episode's context (id 42) on mount.
    await waitFor(() => {
      expect(api.listSessions).toHaveBeenCalledWith(42);
    });
    expect(api.listReviews).toHaveBeenCalledWith(42);
  });

  it("drops the row and updates the summary after the form submits a new review", async () => {
    const today = new Date().toISOString().slice(0, 10);
    api.upcomingReviews.mockResolvedValue({
      reviews: [
        review({ id: 1, episodeId: 42, scheduledDate: today }),
        review({ id: 2, episodeId: 43, scheduledDate: today }),
      ],
    });

    render(<PhysioDashboard />);

    // Two "today" rows → summary shows 2 today.
    const summary = await screen.findByTestId(
      "text-physio-dashboard-upcoming-reviews-summary",
    );
    expect(summary.textContent).toContain("2 today");

    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-upcoming-review-complete-1",
      ),
    );
    await screen.findByTestId("dialog-physio-dashboard-complete-review");

    // Submit the form (Save button inside the modal form).
    fireEvent.click(await screen.findByTestId("button-physio-review-save"));

    await waitFor(() => {
      expect(api.createReview).toHaveBeenCalled();
    });

    // The completed row disappears and the summary updates to 1 today.
    await waitFor(() => {
      expect(
        screen.queryByTestId("row-physio-dashboard-upcoming-review-1"),
      ).toBeNull();
    });
    expect(
      screen.getByTestId("text-physio-dashboard-upcoming-reviews-summary")
        .textContent,
    ).toContain("1 today");
    expect(
      screen.getByTestId("row-physio-dashboard-upcoming-review-2"),
    ).toBeInTheDocument();
  });

  it("reschedules a row inline and removes it from the widget", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    api.upcomingReviews.mockResolvedValue({
      reviews: [review({ id: 1, episodeId: 42, scheduledDate: today })],
    });

    render(<PhysioDashboard />);

    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-upcoming-review-reschedule-1",
      ),
    );

    const dateInput = await screen.findByTestId(
      "input-physio-dashboard-upcoming-review-reschedule-1",
    );
    fireEvent.change(dateInput, { target: { value: nextWeek } });
    fireEvent.click(
      screen.getByTestId(
        "button-physio-dashboard-upcoming-review-reschedule-save-1",
      ),
    );

    await waitFor(() => {
      expect(api.rescheduleReview).toHaveBeenCalledWith(1, nextWeek);
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("row-physio-dashboard-upcoming-review-1"),
      ).toBeNull();
    });
  });
});

describe("Task #1158: <PhysioDashboard /> — overdue reviews caseload card", () => {
  it("requests the caller's own overdue reviews (physioId='me')", async () => {
    render(<PhysioDashboard />);

    await waitFor(() => {
      expect(api.listOverdueReviews).toHaveBeenCalled();
    });
    expect(api.listOverdueReviews).toHaveBeenCalledWith("me");
  });

  it("lists every overdue review with episode, patient, days-overdue and a deep link", async () => {
    api.listOverdueReviews.mockResolvedValue({
      reviews: [
        {
          id: 901,
          orgId: 1,
          episodeId: 5001,
          patientId: 701,
          scheduledDate: "2026-04-28",
          daysOverdue: 7,
          primaryPhysioId: 7,
          primaryPhysioName: "Dr. Jane Doe",
          episodeNumber: "EP-2026-0001",
          branchId: null,
          patientFirstName: "Asha",
          patientLastName: "Verma",
        },
        {
          id: 902,
          orgId: 1,
          episodeId: 5002,
          patientId: 702,
          scheduledDate: "2026-05-05",
          daysOverdue: 0,
          primaryPhysioId: 7,
          primaryPhysioName: "Dr. Jane Doe",
          episodeNumber: null,
          branchId: null,
          patientFirstName: null,
          patientLastName: null,
        },
      ],
      count: 2,
      physioId: 7,
    });

    render(<PhysioDashboard />);

    const count = await screen.findByTestId(
      "text-physio-dashboard-overdue-reviews-count",
    );
    expect(count.textContent).toContain("2 overdue reviews on your caseload");

    const list = await screen.findByTestId(
      "list-physio-dashboard-overdue-reviews",
    );
    expect(list).toBeInTheDocument();

    const rowOne = screen.getByTestId("row-physio-dashboard-overdue-review-901");
    expect(rowOne.textContent).toContain("EP-2026-0001");
    expect(rowOne.textContent).toContain("Asha Verma");
    expect(rowOne.textContent).toContain("Scheduled 2026-04-28");
    // Task #1256 — the owning physio's display name surfaces on the row
    // (with the id as a secondary detail) so it's obvious whose patient
    // is overdue.
    expect(
      screen.getByTestId("text-physio-dashboard-overdue-review-physio-901").textContent,
    ).toContain("Dr. Jane Doe (#7)");
    expect(
      screen.getByTestId("badge-physio-dashboard-overdue-review-901").textContent,
    ).toContain("7 days overdue");

    // The "Open" link goes to the episode's Progress tab (?tab=reviews)
    // — one click takes the clinician straight to where they record
    // the review, not just the episode summary. Wouter's <Link>
    // wraps the inner anchor and stamps `href` on the wrapper, so
    // the test inspects whichever element actually carries it.
    const openLink = screen.getByTestId(
      "link-physio-dashboard-overdue-review-901",
    );
    const linkHref =
      openLink.getAttribute("href") ??
      openLink.parentElement?.getAttribute("href");
    expect(linkHref).toBe("/physio/episodes/5001?tab=reviews");

    // Row with no episode number / no patient name falls back to
    // "Episode #<id>" / "Patient #<id>" so the row is still actionable
    // even when the upstream record is incomplete.
    const rowTwo = screen.getByTestId("row-physio-dashboard-overdue-review-902");
    expect(rowTwo.textContent).toContain("Episode #5002");
    expect(rowTwo.textContent).toContain("Patient #702");
    expect(
      screen.getByTestId("badge-physio-dashboard-overdue-review-902").textContent,
    ).toContain("Due today");
  });

  it("shows an empty state when no reviews are overdue on the caseload", async () => {
    api.listOverdueReviews.mockResolvedValue({
      reviews: [],
      count: 0,
      physioId: 7,
    });
    render(<PhysioDashboard />);

    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-overdue-reviews-empty"),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByTestId("text-physio-dashboard-overdue-reviews-count").textContent,
    ).toContain("All caught up");
  });

  it("still renders the rest of the dashboard if the overdue-reviews fetch fails", async () => {
    api.listOverdueReviews.mockRejectedValue(new Error("boom"));
    render(<PhysioDashboard />);

    // The card still renders with its empty state instead of crashing
    // the page or surfacing the raw error to the clinician.
    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-overdue-reviews-empty"),
      ).toBeInTheDocument();
    });
    // And the rest of the dashboard (referrals card, KPI tiles)
    // continues to mount.
    expect(screen.getByTestId("kpi-physio-dashboard-attendance")).toBeInTheDocument();
  });
});

describe("Task #1172: <PhysioDashboard /> — overdue reviews caseload picker", () => {
  it("hides the picker for non-manager roles (regular physiotherapist)", async () => {
    authMock.current = { user: { id: 7, role: "physiotherapist" } };
    render(<PhysioDashboard />);

    // The card itself still renders (the physio's own caseload), but
    // there is no caseload picker — the dropdown is gated to manager
    // roles only so a rank-and-file clinician cannot peek at someone
    // else's queue.
    await screen.findByTestId("card-physio-dashboard-overdue-reviews");
    expect(
      screen.queryByTestId("select-physio-dashboard-overdue-reviews-physio"),
    ).toBeNull();

    // Initial fetch still defaults to the caller's own caseload.
    expect(api.listOverdueReviews).toHaveBeenCalledWith("me");
  });

  it("shows the picker for branch_admin and lets them switch to the whole team / a specific physio", async () => {
    authMock.current = { user: { id: 99, role: "branch_admin" } };
    api.listOverdueReviews.mockResolvedValueOnce({
      reviews: [],
      count: 0,
      physioId: 99,
    });

    render(<PhysioDashboard />);
    const picker = (await screen.findByTestId(
      "select-physio-dashboard-overdue-reviews-physio",
    )) as HTMLSelectElement;
    expect(picker.value).toBe("me");

    // Flip to "Whole team" — should re-fire the API with "all" and
    // surface the rows that come back, including a per-physio entry
    // derived from the result set.
    api.listOverdueReviews.mockResolvedValueOnce({
      reviews: [
        {
          id: 1,
          orgId: 1,
          episodeId: 5001,
          patientId: 701,
          scheduledDate: "2026-04-28",
          daysOverdue: 9,
          primaryPhysioId: 7,
          primaryPhysioName: "Dr. Jane Doe",
          episodeNumber: "EP-0001",
          branchId: null,
          patientFirstName: "Asha",
          patientLastName: "Verma",
        },
        {
          id: 2,
          orgId: 1,
          episodeId: 5002,
          patientId: 702,
          scheduledDate: "2026-04-30",
          daysOverdue: 7,
          primaryPhysioId: 8,
          primaryPhysioName: null,
          episodeNumber: "EP-0002",
          branchId: null,
          patientFirstName: null,
          patientLastName: null,
        },
      ],
      count: 2,
      physioId: null,
    });
    fireEvent.change(picker, { target: { value: "all" } });

    await waitFor(() => {
      expect(api.listOverdueReviews).toHaveBeenLastCalledWith("all");
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-overdue-reviews-count").textContent,
      ).toContain("across the team");
    });

    // The dropdown is now hydrated with per-physio options derived
    // from the `physioId=all` result.
    const refetchedPicker = screen.getByTestId(
      "select-physio-dashboard-overdue-reviews-physio",
    ) as HTMLSelectElement;
    const optionValues = Array.from(refetchedPicker.options).map((o) => o.value);
    expect(optionValues).toEqual(expect.arrayContaining(["me", "all", "7", "8"]));
    // Task #1256 — each per-physio option shows the resolved display
    // name (with the id as a secondary detail), and falls back to
    // "Physio #N" when the name can't be resolved from the rows.
    const optionLabels = Array.from(refetchedPicker.options).map(
      (o) => o.textContent ?? "",
    );
    expect(optionLabels).toEqual(
      expect.arrayContaining(["Dr. Jane Doe (#7)", "Physio #8"]),
    );

    // Drilling into a specific physio re-fires the API with the
    // numeric id (not the string), which is the contract
    // `listOverdueReviews` expects.
    api.listOverdueReviews.mockResolvedValueOnce({
      reviews: [],
      count: 0,
      physioId: 8,
    });
    fireEvent.change(refetchedPicker, { target: { value: "8" } });
    await waitFor(() => {
      expect(api.listOverdueReviews).toHaveBeenLastCalledWith(8);
    });
  });

  it("re-fetches when a manager flips back to 'My caseload' after viewing the team", async () => {
    // Regression for the first attempt at this task: switching back to
    // "me" must replace the stale team rows with the caller's own
    // caseload, not silently leave the previous "all" data on screen
    // under the "My caseload" label.
    authMock.current = { user: { id: 99, role: "branch_admin" } };
    api.listOverdueReviews.mockResolvedValueOnce({
      reviews: [],
      count: 0,
      physioId: 99,
    });

    render(<PhysioDashboard />);
    const picker = (await screen.findByTestId(
      "select-physio-dashboard-overdue-reviews-physio",
    )) as HTMLSelectElement;

    api.listOverdueReviews.mockResolvedValueOnce({
      reviews: [
        {
          id: 31,
          orgId: 1,
          episodeId: 6001,
          patientId: 801,
          scheduledDate: "2026-04-25",
          daysOverdue: 12,
          primaryPhysioId: 7,
          episodeNumber: "EP-TEAM-0001",
          branchId: null,
          patientFirstName: "Team",
          patientLastName: "Patient",
        },
      ],
      count: 1,
      physioId: null,
    });
    fireEvent.change(picker, { target: { value: "all" } });
    await waitFor(() => {
      expect(api.listOverdueReviews).toHaveBeenLastCalledWith("all");
    });
    await screen.findByTestId("row-physio-dashboard-overdue-review-31");

    // Flip back to "My caseload" — the API must be called again with
    // "me" and the stale team row must disappear.
    api.listOverdueReviews.mockResolvedValueOnce({
      reviews: [],
      count: 0,
      physioId: 99,
    });
    fireEvent.change(picker, { target: { value: "me" } });
    await waitFor(() => {
      expect(api.listOverdueReviews).toHaveBeenLastCalledWith("me");
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("row-physio-dashboard-overdue-review-31"),
      ).toBeNull();
    });
    expect(
      screen.getByTestId("text-physio-dashboard-overdue-reviews-count").textContent,
    ).toContain("All caught up");
  });
});

describe("Task #1173: <PhysioDashboard /> — inline complete / reschedule on overdue rows", () => {
  const seedOverdue = () => {
    api.listOverdueReviews.mockResolvedValue({
      reviews: [
        {
          id: 901,
          orgId: 1,
          episodeId: 5001,
          patientId: 701,
          scheduledDate: "2026-04-28",
          daysOverdue: 7,
          primaryPhysioId: 7,
          episodeNumber: "EP-2026-0001",
          branchId: null,
          patientFirstName: "Asha",
          patientLastName: "Verma",
        },
        {
          id: 902,
          orgId: 1,
          episodeId: 5002,
          patientId: 702,
          scheduledDate: "2026-05-05",
          daysOverdue: 0,
          primaryPhysioId: 7,
          episodeNumber: "EP-2026-0002",
          branchId: null,
          patientFirstName: "Bob",
          patientLastName: "Singh",
        },
      ],
      count: 2,
      physioId: 7,
    });
  };

  it("Complete review (empty popover) fires createReview, removes the row in place and updates the count", async () => {
    seedOverdue();
    api.createReview.mockResolvedValue({ id: 12345 });

    render(<PhysioDashboard />);

    // Task #1254 — the complete button now opens a quick-note popover;
    // submitting with nothing filled keeps the bare `{ episodeId }`
    // "just clear the nag" behaviour.
    const completeBtn = await screen.findByTestId(
      "button-physio-dashboard-overdue-review-complete-901",
    );
    fireEvent.click(completeBtn);
    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-overdue-review-complete-submit-901",
      ),
    );

    await waitFor(() => {
      expect(api.createReview).toHaveBeenCalledWith({ episodeId: 5001 });
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("row-physio-dashboard-overdue-review-901"),
      ).not.toBeInTheDocument();
    });

    expect(
      screen.getByTestId("row-physio-dashboard-overdue-review-902"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("text-physio-dashboard-overdue-reviews-count").textContent,
    ).toContain("1 overdue review");
    expect(api.listOverdueReviews).toHaveBeenCalledTimes(1);
  });

  it("Task #1254 — Complete review forwards the optional pain score and note", async () => {
    seedOverdue();
    api.createReview.mockResolvedValue({ id: 12346 });

    render(<PhysioDashboard />);

    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-overdue-review-complete-901",
      ),
    );
    fireEvent.change(
      await screen.findByTestId(
        "input-physio-dashboard-overdue-review-pain-901",
      ),
      { target: { value: "4" } },
    );
    fireEvent.change(
      await screen.findByTestId(
        "textarea-physio-dashboard-overdue-review-note-901",
      ),
      { target: { value: "static, continue plan" } },
    );
    fireEvent.click(
      screen.getByTestId(
        "button-physio-dashboard-overdue-review-complete-submit-901",
      ),
    );

    await waitFor(() => {
      expect(api.createReview).toHaveBeenCalledWith({
        episodeId: 5001,
        painScore: 4,
        planModificationNotes: "static, continue plan",
      });
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("row-physio-dashboard-overdue-review-901"),
      ).not.toBeInTheDocument();
    });
  });

  it("Reschedule opens an inline date picker, posts the new date and removes the row", async () => {
    seedOverdue();
    api.rescheduleReview.mockResolvedValue({
      id: 901,
      scheduledDate: "2026-06-01",
    });

    render(<PhysioDashboard />);

    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-overdue-review-reschedule-901",
      ),
    );
    const input = await screen.findByTestId(
      "input-physio-dashboard-overdue-review-reschedule-901",
    );
    fireEvent.change(input, { target: { value: "2026-06-01" } });
    fireEvent.click(
      screen.getByTestId(
        "button-physio-dashboard-overdue-review-reschedule-save-901",
      ),
    );

    await waitFor(() => {
      expect(api.rescheduleReview).toHaveBeenCalledWith(901, "2026-06-01");
    });
    await waitFor(() => {
      expect(
        screen.queryByTestId("row-physio-dashboard-overdue-review-901"),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByTestId("text-physio-dashboard-overdue-reviews-count").textContent,
    ).toContain("1 overdue review");
  });

  it("falls back to the empty state once the last overdue row is resolved inline", async () => {
    api.listOverdueReviews.mockResolvedValue({
      reviews: [
        {
          id: 901,
          orgId: 1,
          episodeId: 5001,
          patientId: 701,
          scheduledDate: "2026-04-28",
          daysOverdue: 7,
          primaryPhysioId: 7,
          episodeNumber: "EP-2026-0001",
          branchId: null,
          patientFirstName: "Asha",
          patientLastName: "Verma",
        },
      ],
      count: 1,
      physioId: 7,
    });
    api.createReview.mockResolvedValue({ id: 99 });

    render(<PhysioDashboard />);
    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-overdue-review-complete-901",
      ),
    );
    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-overdue-review-complete-submit-901",
      ),
    );

    await waitFor(() => {
      expect(
        screen.getByTestId("text-physio-dashboard-overdue-reviews-empty"),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByTestId("text-physio-dashboard-overdue-reviews-count").textContent,
    ).toContain("All caught up");
  });

  it("keeps the row in place if the inline complete request fails", async () => {
    seedOverdue();
    api.createReview.mockRejectedValue(new Error("server boom"));

    render(<PhysioDashboard />);
    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-overdue-review-complete-901",
      ),
    );
    fireEvent.click(
      await screen.findByTestId(
        "button-physio-dashboard-overdue-review-complete-submit-901",
      ),
    );

    await waitFor(() => expect(api.createReview).toHaveBeenCalled());
    expect(
      screen.getByTestId("row-physio-dashboard-overdue-review-901"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("text-physio-dashboard-overdue-reviews-count").textContent,
    ).toContain("2 overdue reviews");
  });
});

// Task #1073 — package usage + revenue widget. Lets managers spot
// underused / near-expiry packages at a glance. The widget shows four
// KPIs (active packages, expiring ≤14d, sessions owed, revenue this
// month) plus a drill-down list of active packages, soonest-expiring
// first.
function pkg(overrides: Partial<{
  id: number;
  patientId: number;
  packageName: string;
  sessionType: string;
  totalSessions: number;
  sessionsUsed: number;
  validUntil: string | null;
  currency: string;
}>) {
  return {
    id: overrides.id ?? 1,
    orgId: 1,
    branchId: null,
    patientId: overrides.patientId ?? 100,
    episodeId: null,
    packageName: overrides.packageName ?? "10-session rehab",
    sessionType: overrides.sessionType ?? "treatment_session",
    totalSessions: overrides.totalSessions ?? 10,
    sessionsUsed: overrides.sessionsUsed ?? 0,
    priceAmount: "10000.00",
    gstRate: "18.00",
    currency: overrides.currency ?? "INR",
    status: "active",
    validUntil: overrides.validUntil ?? null,
    packageBillId: null,
    createdBy: null,
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-05-01T00:00:00Z",
  };
}

describe("Task #1073: <PhysioDashboard /> — package usage & revenue widget", () => {
  it("renders the four KPIs with formatted revenue", async () => {
    api.packageStats.mockResolvedValue({
      activePackages: 6,
      expiringSoon: 2,
      sessionsOwed: 31,
      revenueThisMonth: 125000,
      packages: [pkg({ id: 1 })],
    });
    render(<PhysioDashboard />);

    expect(
      (await screen.findByTestId("kpi-physio-dashboard-packages-active")).textContent,
    ).toContain("6");
    expect(
      screen.getByTestId("kpi-physio-dashboard-packages-expiring").textContent,
    ).toContain("2");
    expect(
      screen.getByTestId("kpi-physio-dashboard-packages-sessions-owed").textContent,
    ).toContain("31");
    // Revenue is rendered as a localized currency amount — assert the
    // raw figure is present (currency symbol/format may vary by locale).
    expect(
      screen.getByTestId("kpi-physio-dashboard-packages-revenue").textContent,
    ).toMatch(/125,?000/);
  });

  it("lists active packages with remaining sessions and an expiry badge", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const inFiveDays = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    api.packageStats.mockResolvedValue({
      activePackages: 1,
      expiringSoon: 1,
      sessionsOwed: 6,
      revenueThisMonth: 0,
      packages: [
        pkg({
          id: 42,
          patientId: 777,
          packageName: "Post-op knee block",
          totalSessions: 10,
          sessionsUsed: 4,
          validUntil: inFiveDays,
        }),
      ],
    });
    render(<PhysioDashboard />);

    const row = await screen.findByTestId("row-physio-dashboard-package-42");
    expect(row.textContent).toContain("Post-op knee block");
    expect(row.textContent).toContain("#777");
    // 10 total − 4 used = 6 remaining.
    expect(
      screen.getByTestId("text-physio-dashboard-package-sessions-42").textContent,
    ).toContain("6 / 10 left");
    // Within 14 days → an amber "expiring soon" badge with a day count.
    const badge = screen.getByTestId("badge-physio-dashboard-package-expiry-42");
    expect(badge.textContent).toContain(inFiveDays);
    expect(badge.className).toContain("amber");
    // Sanity: `today` is before the expiry so the row isn't flagged expired.
    expect(badge.textContent).not.toContain("expired");
    expect(today < inFiveDays).toBe(true);
  });

  it("shows an empty state when there are no active packages", async () => {
    render(<PhysioDashboard />); // default mock: empty packages
    expect(
      await screen.findByTestId("text-physio-dashboard-packages-empty"),
    ).toBeInTheDocument();
  });

  it("hides the widget entirely if the package stats fetch fails", async () => {
    api.packageStats.mockRejectedValue(new Error("boom"));
    render(<PhysioDashboard />);

    // The rest of the dashboard still renders (KPI bar driven by
    // reportSummary), but the package card never appears.
    await screen.findByTestId("kpi-physio-dashboard-attendance");
    expect(
      screen.queryByTestId("card-physio-dashboard-packages"),
    ).toBeNull();
  });
});
