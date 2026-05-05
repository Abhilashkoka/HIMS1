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
