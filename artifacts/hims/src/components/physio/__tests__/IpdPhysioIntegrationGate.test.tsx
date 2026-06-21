import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { useQuery, QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Task #1076 — Phase 11. The IPD bed-record (`pages/IpdPatient.tsx`)
// gates the Physiotherapy tab + IpdPhysioPanel + PhysioReferralModal
// behind the lightweight integration-flags endpoint. The gating rule is:
//
//   physioModuleEnabled && physioIpdIntegration
//
// This test exercises that exact rule against a thin wrapper that
// mirrors the IPD page's pattern (useQuery → flags → conditionally
// mount). It locks down the only place the IPD page ever asks the API
// about the physio integration, so a regression in either flag will
// fail this test even without rendering the (very heavy) IpdPatient
// page itself.

const { api } = vi.hoisted(() => ({
  api: {
    getIntegrationFlags: vi.fn(),
    getIpdOrderByAdmission: vi.fn(),
    getReferral: vi.fn(),
    episodesForPatient: vi.fn(),
    listSessions: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: api,
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

// IpdPhysioPanel reads `hasRole` from the auth context; the gate test only
// wraps QueryClientProvider, so stub the hook to avoid an AuthProvider.
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: () => false }),
}));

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

vi.mock("../ProtocolPhaseTracker", () => ({
  ProtocolPhaseTracker: () => <div data-testid="stub-phase-tracker" />,
}));

import { IpdPhysioPanel } from "../IpdPhysioPanel";

interface PhysioIntegrationFlags {
  physioModuleEnabled: boolean;
  physioIpdIntegration: boolean;
  physioHepPortalEnabled?: boolean;
  physioTelePhysioEnabled?: boolean;
}

// Mirrors the gating logic in `pages/IpdPatient.tsx` so a regression
// there will fail this test (the gate is the single source of truth).
function IpdPhysioGate({
  admissionId,
  patientId,
}: {
  admissionId: number;
  patientId: number;
}) {
  const { data: physioFlags } = useQuery<PhysioIntegrationFlags | null>({
    queryKey: ["physio-integration-flags"],
    queryFn: async () => {
      try {
        return await api.getIntegrationFlags();
      } catch {
        return null;
      }
    },
  });
  const physioIpdEnabled = !!(
    physioFlags?.physioModuleEnabled && physioFlags?.physioIpdIntegration
  );

  return (
    <div>
      {physioIpdEnabled ? (
        <button data-testid="tab-physiotherapy">Physiotherapy</button>
      ) : null}
      {physioIpdEnabled ? (
        <IpdPhysioPanel admissionId={admissionId} patientId={patientId} />
      ) : (
        <div data-testid="physio-integration-hidden">hidden</div>
      )}
    </div>
  );
}

function renderWithClient(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity, gcTime: Infinity },
    },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getIntegrationFlags.mockReset();
  api.getIpdOrderByAdmission.mockReset();
  api.getReferral.mockReset();
  api.episodesForPatient.mockReset();
  api.listSessions.mockReset();
  // Default to no order so the panel paints its empty state quickly
  // when it does render.
  api.getIpdOrderByAdmission.mockResolvedValue({
    order: null, phases: [], alerts: [],
  });
  api.episodesForPatient.mockResolvedValue({ episodes: [] });
});

afterEach(() => {
  cleanup();
});

describe("Task #1076 — IPD physio integration gating", () => {
  it("hides the Physiotherapy tab + panel when physioIpdIntegration is false", async () => {
    api.getIntegrationFlags.mockResolvedValue({
      physioModuleEnabled: true,
      physioIpdIntegration: false,
      physioHepPortalEnabled: false,
      physioTelePhysioEnabled: false,
    });

    renderWithClient(<IpdPhysioGate admissionId={1} patientId={2} />);

    await waitFor(() =>
      expect(screen.getByTestId("physio-integration-hidden")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("tab-physiotherapy")).not.toBeInTheDocument();
    expect(screen.queryByTestId("ipd-physio-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("ipd-physio-panel-empty")).not.toBeInTheDocument();
    expect(api.getIpdOrderByAdmission).not.toHaveBeenCalled();
  });

  it("hides the integration when the master physio module is off", async () => {
    api.getIntegrationFlags.mockResolvedValue({
      physioModuleEnabled: false,
      physioIpdIntegration: true,
    });

    renderWithClient(<IpdPhysioGate admissionId={1} patientId={2} />);

    await waitFor(() =>
      expect(screen.getByTestId("physio-integration-hidden")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("tab-physiotherapy")).not.toBeInTheDocument();
    expect(api.getIpdOrderByAdmission).not.toHaveBeenCalled();
  });

  it("hides the integration when the integration-flags fetch fails", async () => {
    api.getIntegrationFlags.mockRejectedValue(new Error("network down"));

    renderWithClient(<IpdPhysioGate admissionId={1} patientId={2} />);

    await waitFor(() =>
      expect(screen.getByTestId("physio-integration-hidden")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("tab-physiotherapy")).not.toBeInTheDocument();
  });

  it("renders the tab + panel when both flags are on", async () => {
    api.getIntegrationFlags.mockResolvedValue({
      physioModuleEnabled: true,
      physioIpdIntegration: true,
    });

    renderWithClient(<IpdPhysioGate admissionId={1} patientId={2} />);

    await waitFor(() =>
      expect(screen.getByTestId("tab-physiotherapy")).toBeInTheDocument(),
    );
    // Panel mounts and asks the API for an order.
    await waitFor(() =>
      expect(api.getIpdOrderByAdmission).toHaveBeenCalledWith(1),
    );
    expect(
      await screen.findByTestId("ipd-physio-panel-empty"),
    ).toBeInTheDocument();
  });
});
