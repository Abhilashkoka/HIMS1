import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1076 — Phase 11 IPD physio integration. Locks down the
// IpdPhysioPanel rendering contract used by the IPD bed-record page:
//
//   1. With no active order, the panel offers a "Refer to
//      Physiotherapy" CTA that fires `onRequestReferral` (the IPD
//      bed-record opens PhysioReferralModal in response).
//   2. With an active order, the panel renders the surgery /
//      protocol summary, surgeon alerts, and the Open shortcut to
//      the Physio IPD orders page.
//   3. Render failures surface a retry CTA and don't crash the
//      surrounding bed record.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: () => true }),
}));

// IpdPhysioPanel uses `<Link>` from wouter for the Open shortcut.
// Replace it with a plain anchor so we don't need a Router context.
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    Link: ({ href, children, ...rest }: any) => (
      <a href={href} {...rest}>
        {children}
      </a>
    ),
  };
});

// ProtocolPhaseTracker is exercised by its own tests; stub it here so
// the panel test focuses on the panel's own contract.
vi.mock("../ProtocolPhaseTracker", () => ({
  ProtocolPhaseTracker: ({ currentPhase, pendingPhase }: any) => (
    <div data-testid="stub-phase-tracker">
      phase {currentPhase}
      {pendingPhase != null ? ` (pending ${pendingPhase})` : ""}
    </div>
  ),
}));

const { api } = vi.hoisted(() => ({
  api: {
    getIpdOrderByAdmission: vi.fn(),
    getReferral: vi.fn(),
    episodesForPatient: vi.fn(),
    listSessions: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: api,
}));

import { IpdPhysioPanel } from "../IpdPhysioPanel";

const ADMISSION_ID = 5_001;
const PATIENT_ID = 9_201;

beforeEach(() => {
  toastSpy.mockReset();
  api.getIpdOrderByAdmission.mockReset();
  api.getReferral.mockReset();
  api.episodesForPatient.mockReset();
  api.listSessions.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("Task #1076 — IpdPhysioPanel", () => {
  it("renders the empty state with a Refer-to-Physiotherapy CTA when no order exists", async () => {
    api.getIpdOrderByAdmission.mockResolvedValue({
      order: null,
      phases: [],
      alerts: [],
    });
    api.episodesForPatient.mockResolvedValue({ episodes: [] });

    const onRequestReferral = vi.fn();
    render(
      <IpdPhysioPanel
        admissionId={ADMISSION_ID}
        patientId={PATIENT_ID}
        patientName="Jane Doe"
        onRequestReferral={onRequestReferral}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("ipd-physio-panel-empty")).toBeInTheDocument(),
    );

    const cta = screen.getByTestId("button-create-referral");
    expect(cta).toHaveTextContent(/refer to physiotherapy/i);
    fireEvent.click(cta);
    expect(onRequestReferral).toHaveBeenCalledTimes(1);
  });

  it("hides the Refer CTA when no `onRequestReferral` callback is supplied", async () => {
    api.getIpdOrderByAdmission.mockResolvedValue({
      order: null,
      phases: [],
      alerts: [],
    });
    api.episodesForPatient.mockResolvedValue({ episodes: [] });

    render(<IpdPhysioPanel admissionId={ADMISSION_ID} patientId={PATIENT_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("ipd-physio-panel-empty")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("button-create-referral")).not.toBeInTheDocument();
  });

  it("renders the active-order summary, sessions and surgeon alerts", async () => {
    const order = {
      id: 77,
      orgId: 1,
      branchId: 2,
      ipdAdmissionId: ADMISSION_ID,
      patientId: PATIENT_ID,
      orderingDoctorId: 33,
      physioReferralId: 14,
      surgeryType: "Total knee replacement",
      surgeryDate: "2026-04-20",
      postOpDay: 2,
      protocolId: 9,
      weightBearingStatus: "WBAT",
      romRestrictions: ["Knee flexion 0–60° for 2 weeks"],
      dressingPrecautions: null,
      dvtProphylaxisStatus: null,
      painManagementNotes: null,
      surgeonPrecautions: "No active extension past neutral",
      phaseAdvancementAuth: "surgeon_approval" as const,
      orderStatus: "active" as const,
      currentPhaseNumber: 1,
      pendingPhaseNumber: 2,
      pendingPhaseRequestedAt: "2026-04-22T10:00:00.000Z",
      pendingPhaseRequestedBy: 12,
      lastPhaseAdvancedAt: null,
      createdAt: "2026-04-20T10:00:00.000Z",
      updatedAt: "2026-04-22T10:00:00.000Z",
    };
    const phases = [
      {
        id: 1, protocolId: 9, phaseNumber: 1, phaseName: "Acute / protected",
        phaseStartDay: 0, phaseEndDay: 7, goals: null, progressionCriteria: null,
        precautions: "Strict precautions", defaultExercises: null,
        allowedInterventions: null, displayOrder: 0,
      },
      {
        id: 2, protocolId: 9, phaseNumber: 2, phaseName: "Subacute",
        phaseStartDay: 7, phaseEndDay: 21, goals: null, progressionCriteria: null,
        precautions: null, defaultExercises: null,
        allowedInterventions: null, displayOrder: 1,
      },
    ];
    const alerts = [
      {
        id: 555, orgId: 1, branchId: 2,
        ipdOrderId: 77, ipdAdmissionId: ADMISSION_ID, patientId: PATIENT_ID,
        surgeonId: 33, raisedBy: 12, urgency: "high" as const,
        concern: "Pain spike", message: "Pain unrelieved by analgesia.",
        aiGenerated: false, aiModelUsed: null,
        acknowledgedAt: null, acknowledgedBy: null,
        createdAt: "2026-04-22T11:00:00.000Z",
      },
    ];
    api.getIpdOrderByAdmission.mockResolvedValue({ order, phases, alerts });
    api.getReferral.mockResolvedValue({
      id: 14, orgId: 1, branchId: 2, patientId: PATIENT_ID, uhid: "UHID-1",
      referralNumber: "PHY-2026-0001", referralSource: "ipd",
      referringDoctorId: 33, referringDept: "Ortho", ipdAdmissionId: ADMISSION_ID,
      surgeryId: null, diagnosis: null, icd10Code: null,
      referralReason: null, urgency: "routine", precautions: null,
      contraindications: null, weightBearingStatus: "WBAT",
      referralStatus: "accepted", assignedPhysioId: 41,
      acceptedAt: null, firstSessionAt: null, dischargedAt: null,
      createdAt: "2026-04-20T10:00:00.000Z",
      updatedAt: "2026-04-20T10:00:00.000Z",
    });
    api.episodesForPatient.mockResolvedValue({
      episodes: [
        {
          id: 700, orgId: 1, branchId: 2, patientId: PATIENT_ID,
          referralId: 14, episodeNumber: "EP-2026-007", episodeType: "inpatient",
          ipdAdmissionId: ADMISSION_ID, primaryPhysioId: 41,
          episodeStatus: "active", startDate: "2026-04-20",
          dischargeDate: null, diagnosis: null, icd10Primary: null,
          bodyRegion: "knee", totalSessionsPlanned: 12, sessionsCompleted: 3,
          sessionsCancelled: 0, sessionsNoShow: 0, progressStatus: "on_track",
          createdAt: "2026-04-20T10:00:00.000Z",
          updatedAt: "2026-04-22T10:00:00.000Z",
        },
      ],
    });
    api.listSessions.mockResolvedValue({
      sessions: [
        {
          id: 4011, sessionDate: "2026-04-22", sessionNumber: 3,
          attendanceStatus: "present", painScore: 4,
          subjectiveNotes: "Tolerated bedside mobilisation.",
        },
        {
          id: 4010, sessionDate: "2026-04-21", sessionNumber: 2,
          attendanceStatus: "present", painScore: 6,
          subjectiveNotes: null,
        },
      ],
    });

    render(
      <IpdPhysioPanel
        admissionId={ADMISSION_ID}
        patientId={PATIENT_ID}
        patientName="Jane Doe"
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId("ipd-physio-panel")).toBeInTheDocument(),
    );

    // Surgical context.
    expect(screen.getByText(/Total knee replacement/i)).toBeInTheDocument();
    expect(screen.getByText(/Day 2/i)).toBeInTheDocument();
    expect(screen.getByText(/WBAT/i)).toBeInTheDocument();
    expect(screen.getByText(/no active extension past neutral/i)).toBeInTheDocument();

    // Phase tracker stub picked up the pending phase.
    expect(screen.getByTestId("stub-phase-tracker")).toHaveTextContent(
      "phase 1 (pending 2)",
    );

    // Referral + assigned physio summary.
    expect(screen.getByTestId("summary-referral")).toHaveTextContent(/accepted/i);
    expect(screen.getByTestId("summary-physio")).toHaveTextContent(/Physio #41/);

    // Latest pain score = 4 (from the most recent session).
    expect(screen.getByTestId("summary-pain")).toHaveTextContent("4");

    // Progress badge from the matching episode.
    expect(screen.getByTestId("badge-progress-status")).toHaveTextContent(/on track/i);

    // Recent sessions list rendered (2 of 2).
    expect(screen.getByTestId("recent-sessions").querySelectorAll("li")).toHaveLength(2);

    // Surgeon alert surfaced.
    expect(screen.getByTestId("ipd-alert-555")).toHaveTextContent(/pain spike/i);

    // Open shortcut points at the IPD orders page filtered to this order.
    const openLink = screen.getByTestId("link-open-ipd-order") as HTMLAnchorElement;
    expect(openLink.getAttribute("href")).toBe("/physio/ipd-orders?orderId=77");
  });

  it("shows an error state with a retry button when the API call fails", async () => {
    api.getIpdOrderByAdmission.mockRejectedValueOnce(new Error("boom"));
    api.episodesForPatient.mockResolvedValue({ episodes: [] });

    render(<IpdPhysioPanel admissionId={ADMISSION_ID} patientId={PATIENT_ID} />);

    await waitFor(() =>
      expect(screen.getByTestId("ipd-physio-panel-error")).toBeInTheDocument(),
    );
    expect(screen.getByText(/boom/i)).toBeInTheDocument();
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/could not load physiotherapy/i),
        variant: "destructive",
      }),
    );

    // Retry recovers cleanly.
    api.getIpdOrderByAdmission.mockResolvedValueOnce({
      order: null, phases: [], alerts: [],
    });
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await waitFor(() =>
      expect(screen.getByTestId("ipd-physio-panel-empty")).toBeInTheDocument(),
    );
  });
});
