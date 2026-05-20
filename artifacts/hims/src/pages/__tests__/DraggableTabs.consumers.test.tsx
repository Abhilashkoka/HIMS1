import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// Task #531 — consumer-level coverage for the Task #488 keyboard
// reorder cue on the two real DraggableTabsList call sites:
// `IpdPatient` and `Consultation`. The unit spec at
// `src/components/ui/__tests__/draggable-tabs.test.tsx` already
// proves the component itself behaves correctly; this suite walks an
// admin/clinician through grabbing a real tab on the actual page,
// pressing arrow keys, and asserts that the page-level wiring (Radix
// Tabs roving focus, parent containers, surrounding flex/opacity
// utilities) does not eat the cue.

// ---------------------------------------------------------------------------
// Shared, mutable wouter route mocks so each test can scope the page
// to a specific admission / queue id without re-installing the mock.
// ---------------------------------------------------------------------------

let routeMap: Record<string, Record<string, string>> = {};
let lastNavigate = vi.fn();

vi.mock("wouter", () => ({
  useRoute: (pattern: string) => {
    const params = routeMap[pattern];
    return params ? [true, params] : [false, null];
  },
  useLocation: () => ["/", lastNavigate] as const,
}));

// ---------------------------------------------------------------------------
// Toast / branch / heavy child mocks. Each child that has its own
// data-fetching is reduced to a noop so the test only exercises the
// tab strip we care about.
// ---------------------------------------------------------------------------

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: vi.fn(), dismiss: vi.fn() }),
}));

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(async () => new Response("{}", { status: 200 })),
}));

vi.mock("@/components/physio/IpdPhysioPanel", () => ({
  IpdPhysioPanel: () => null,
}));
vi.mock("@/components/physio/PhysioReferralModal", () => ({
  PhysioReferralModal: () => null,
}));
vi.mock("@/lib/physio-api", () => ({
  physioApi: { getIntegrationFlags: vi.fn(async () => null) },
}));

vi.mock("@/components/prescriptions", () => ({
  PrescriptionDialog: () => null,
  PrescriptionList: () => null,
  MedicationTable: () => null,
  printPrescription: vi.fn(),
}));

// Consultation imports OPDConsultation as a child page; render
// nothing so the tab-strip is the only thing under assert.
vi.mock("../OPDConsultation", () => ({ default: () => null }));

// ---------------------------------------------------------------------------
// @workspace/api-client-react — the IPD/OPD pages call dozens of
// generated hooks. Stub the ones the pages actually use to return
// safe, empty data so the page renders past the early-return guards
// and shows the tab strip.
// ---------------------------------------------------------------------------

const baseAdmission = {
  id: 1,
  patientId: 1,
  patientName: "Test Patient",
  bedNumber: "B-101",
  wardName: "General",
  doctorId: 10,
  doctorName: "Smith",
  admissionDate: new Date("2026-01-01T10:00:00Z").toISOString(),
  status: "admitted",
  caseNumber: "C-1",
  diagnosis: "",
  notes: "",
};

const baseQueueEntry = {
  id: 1,
  patientId: 1,
  patientName: "Test Patient",
  patientMrn: "MRN-1",
  caseNumber: "C-1",
  doctorName: "Smith",
  tokenNumber: 1,
  checkInTime: new Date("2026-01-01T10:00:00Z").toISOString(),
  status: "in_consultation",
  priority: "normal",
};

vi.mock("@workspace/api-client-react", () => {
  const idle = { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() };
  return {
    // IPD-side
    useGetIpdAdmission: () => ({ data: baseAdmission, isLoading: false }),
    useUpdateIpdAdmission: () => idle,
    // shared
    useGetPatient: () => ({ data: undefined }),
    useGetPatientVitals: () => ({ data: undefined }),
    useGetPatientTimeline: () => ({ data: undefined }),
    useListPrescriptions: () => ({ data: [] }),
    useListLabReports: () => ({ data: [] }),
    useListBills: () => ({ data: [] }),
    // OPD-side
    useListOpdQueue: () => ({ data: [baseQueueEntry] }),
    useUpdateQueueEntry: () => idle,
    useListOpdVisits: () => ({ data: [] }),
    useListAppointments: () => ({ data: [] }),
    useCreateBill: () => idle,
    useGetQueueNurseAssessment: () => ({ data: null }),
    // query-key helpers (consumed by invalidate calls only — return
    // any unique array literal).
    getListIpdAdmissionsQueryKey: () => ["ipd-admissions"],
    getListBedsQueryKey: () => ["beds"],
    getListOpdQueueQueryKey: () => ["opd-queue"],
    getGetQueueStatsQueryKey: () => ["queue-stats"],
    getListBillsQueryKey: () => ["bills"],
  };
});

// Imports must come after the vi.mock() declarations above.
import IpdPatient from "../IpdPatient";
import Consultation from "../Consultation";

function withClient(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

beforeEach(() => {
  routeMap = {};
  lastNavigate = vi.fn();
  // Each suite uses its own storage key inside useDraggableTabs;
  // wipe to keep the IPD/OPD tab orders deterministic across tests.
  try {
    localStorage.clear();
  } catch {}
});

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------------------
// Assertion helpers — operate on the rendered tab strip, not on the
// component under test, so a regression in the consumer wiring (e.g.
// a parent that wraps the trigger in a container that clobbers
// opacity, or a Radix layer that swallows Space) shows up here.
// ---------------------------------------------------------------------------

const hasOpacityFifty = (el: HTMLElement) =>
  el.className.split(/\s+/).includes("opacity-50");

function expectAllSidesCleared(values: string[]) {
  for (const v of values) {
    expect(screen.getByTestId(`tab-${v}`)).toHaveAttribute(
      "data-kb-drop-side",
      "",
    );
    expect(screen.queryByTestId(`tab-drop-line-${v}`)).not.toBeInTheDocument();
  }
}

function pressGrip(value: string, key: string) {
  // Wrap in act() because the keydown handler triggers React state
  // updates (announcement, drop-side, reorder) that the consumer
  // page then re-renders against.
  act(() => {
    fireEvent.keyDown(screen.getByTestId(`drag-handle-tab-${value}`), { key });
  });
}

// ---------------------------------------------------------------------------
// IpdPatient
// ---------------------------------------------------------------------------

describe("IpdPatient — keyboard reorder cue (Task #531)", () => {
  beforeEach(() => {
    routeMap = { "/ipd/patient/:admissionId": { admissionId: "1" } };
  });

  it("Space grabs the Medication tab, ArrowRight/ArrowLeft flip data-kb-drop-side on the displaced neighbour, Escape clears everything", () => {
    render(withClient(<IpdPatient />));

    // Sanity: the tab strip is on-screen and the grip is reachable.
    const grabbedTab = "medication";
    expect(screen.getByTestId(`tab-${grabbedTab}`)).toBeInTheDocument();
    expect(
      screen.getByTestId(`drag-handle-tab-${grabbedTab}`),
    ).toHaveAttribute("aria-pressed", "false");

    // Pickup → opacity-50 + data-kb-grabbed=1, no cue yet.
    pressGrip(grabbedTab, " ");
    const grabbedTrigger = screen.getByTestId(`tab-${grabbedTab}`);
    expect(grabbedTrigger).toHaveAttribute("data-kb-grabbed", "1");
    expect(hasOpacityFifty(grabbedTrigger)).toBe(true);
    expect(
      screen.getByTestId(`drag-handle-tab-${grabbedTab}`),
    ).toHaveAttribute("aria-pressed", "true");
    expectAllSidesCleared(["overview", "nurse-notes", grabbedTab, "prescription"]);

    // ArrowRight: Medication trades places with Prescription, which
    // is now to the LEFT of Medication and should show its RIGHT
    // edge cue (matches the component contract: displaced neighbour
    // gets the cue on the side facing the grabbed tab's new slot).
    pressGrip(grabbedTab, "ArrowRight");
    expect(screen.getByTestId("tab-prescription")).toHaveAttribute(
      "data-kb-drop-side",
      "right",
    );
    expect(screen.getByTestId("tab-drop-line-prescription")).toHaveAttribute(
      "data-side",
      "right",
    );
    // Grabbed tab still grabbed & dim.
    expect(screen.getByTestId(`tab-${grabbedTab}`)).toHaveAttribute(
      "data-kb-grabbed",
      "1",
    );
    expect(hasOpacityFifty(screen.getByTestId(`tab-${grabbedTab}`))).toBe(true);

    // ArrowLeft: Medication swaps back; the cue must flip to LEFT
    // on Prescription (now back to the right of Medication).
    pressGrip(grabbedTab, "ArrowLeft");
    expect(screen.getByTestId("tab-prescription")).toHaveAttribute(
      "data-kb-drop-side",
      "left",
    );
    expect(screen.getByTestId("tab-drop-line-prescription")).toHaveAttribute(
      "data-side",
      "left",
    );

    // Escape clears the grab and the cue everywhere.
    pressGrip(grabbedTab, "Escape");
    expect(screen.getByTestId(`tab-${grabbedTab}`)).toHaveAttribute(
      "data-kb-grabbed",
      "0",
    );
    expect(hasOpacityFifty(screen.getByTestId(`tab-${grabbedTab}`))).toBe(false);
    expect(
      screen.getByTestId(`drag-handle-tab-${grabbedTab}`),
    ).toHaveAttribute("aria-pressed", "false");
    expectAllSidesCleared([
      "overview",
      "nurse-notes",
      grabbedTab,
      "prescription",
    ]);
  });

  it("Space again (after a move) drops the tab, clearing data-kb-grabbed and the neighbour cue", () => {
    render(withClient(<IpdPatient />));

    pressGrip("medication", " ");
    pressGrip("medication", "ArrowRight");
    // Sanity — the cue is up before drop.
    expect(screen.getByTestId("tab-prescription")).toHaveAttribute(
      "data-kb-drop-side",
      "right",
    );

    pressGrip("medication", " ");
    expect(screen.getByTestId("tab-medication")).toHaveAttribute(
      "data-kb-grabbed",
      "0",
    );
    expect(hasOpacityFifty(screen.getByTestId("tab-medication"))).toBe(false);
    expect(screen.getByTestId("tab-prescription")).toHaveAttribute(
      "data-kb-drop-side",
      "",
    );
    expect(screen.queryByTestId("tab-drop-line-prescription")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Consultation (OPD)
// ---------------------------------------------------------------------------

describe("Consultation — keyboard reorder cue (Task #531)", () => {
  beforeEach(() => {
    routeMap = { "/opd/consultation/:queueId": { queueId: "1" } };
  });

  it("Space + ArrowRight on Medication lights Procedures' RIGHT cue; ArrowLeft flips it to LEFT; Escape clears", () => {
    render(withClient(<Consultation />));

    const grabbedTab = "medication";
    // Sanity: tab strip rendered with the default OPD order
    // (Overview, Visits, Vitals, Lab Investigation, Medication,
    // Procedures, …) so Medication's neighbour to the right is
    // Procedures.
    expect(screen.getByTestId(`tab-${grabbedTab}`)).toBeInTheDocument();
    expect(screen.getByTestId("tab-procedures")).toBeInTheDocument();

    // Pickup.
    pressGrip(grabbedTab, " ");
    expect(screen.getByTestId(`tab-${grabbedTab}`)).toHaveAttribute(
      "data-kb-grabbed",
      "1",
    );
    expect(hasOpacityFifty(screen.getByTestId(`tab-${grabbedTab}`))).toBe(true);
    expectAllSidesCleared([grabbedTab, "procedures", "lab-investigation"]);

    // ArrowRight → Procedures (now to the left of Medication) gets
    // its RIGHT cue.
    pressGrip(grabbedTab, "ArrowRight");
    expect(screen.getByTestId("tab-procedures")).toHaveAttribute(
      "data-kb-drop-side",
      "right",
    );
    expect(screen.getByTestId("tab-drop-line-procedures")).toHaveAttribute(
      "data-side",
      "right",
    );

    // ArrowLeft → Procedures swaps back, cue flips to LEFT.
    pressGrip(grabbedTab, "ArrowLeft");
    expect(screen.getByTestId("tab-procedures")).toHaveAttribute(
      "data-kb-drop-side",
      "left",
    );
    expect(screen.getByTestId("tab-drop-line-procedures")).toHaveAttribute(
      "data-side",
      "left",
    );

    // Escape clears.
    pressGrip(grabbedTab, "Escape");
    expect(screen.getByTestId(`tab-${grabbedTab}`)).toHaveAttribute(
      "data-kb-grabbed",
      "0",
    );
    expect(hasOpacityFifty(screen.getByTestId(`tab-${grabbedTab}`))).toBe(false);
    expectAllSidesCleared([grabbedTab, "procedures", "lab-investigation"]);
  });

  it("Space again drops the OPD tab and clears the neighbour cue without Escape", () => {
    render(withClient(<Consultation />));

    pressGrip("medication", " ");
    pressGrip("medication", "ArrowLeft");
    // Lab Investigation (originally to the left of Medication) gets
    // the LEFT cue after the swap.
    expect(screen.getByTestId("tab-lab-investigation")).toHaveAttribute(
      "data-kb-drop-side",
      "left",
    );

    pressGrip("medication", " ");
    expect(screen.getByTestId("tab-medication")).toHaveAttribute(
      "data-kb-grabbed",
      "0",
    );
    expect(hasOpacityFifty(screen.getByTestId("tab-medication"))).toBe(false);
    expect(screen.getByTestId("tab-lab-investigation")).toHaveAttribute(
      "data-kb-drop-side",
      "",
    );
    expect(
      screen.queryByTestId("tab-drop-line-lab-investigation"),
    ).not.toBeInTheDocument();
  });
});
