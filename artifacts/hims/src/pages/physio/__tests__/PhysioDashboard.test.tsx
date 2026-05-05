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
    queueReferrals: vi.fn(),
    reportSummary: vi.fn(),
    listAppointments: vi.fn(),
    upcomingReviews: vi.fn(),
    listOverdueReviews: vi.fn(),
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
  };
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.queueReferrals.mockResolvedValue({ referrals: [] });
  api.reportSummary.mockResolvedValue(SUMMARY);
  api.upcomingReviews.mockResolvedValue({ reviews: [] });
  // Default to "no overdue reviews" so existing late-checkin tests
  // can keep their original assumptions; the Task #1158 block below
  // overrides this on the cases that exercise the new widget.
  api.listOverdueReviews.mockResolvedValue({ reviews: [], count: 0, physioId: 7 });
  api.listAppointments.mockResolvedValue({
    appointments: [
      // Two late check-ins (different therapists/times) plus one
      // on-time row that must NOT contribute to the count.
      appt({ id: 11, patientId: 501, physioId: 7, startTime: "09:00:00", lateByMinutes: 12 }),
      appt({ id: 12, patientId: 502, physioId: 8, startTime: "10:30:00", lateByMinutes: 5 }),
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
    expect(rowOne.textContent).toContain("#501");
    expect(rowOne.textContent).toContain("#7");
    expect(rowOne.textContent).toContain("+12m");

    const rowTwo = screen.getByTestId("row-physio-dashboard-late-12");
    expect(rowTwo.textContent).toContain("10:30");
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
