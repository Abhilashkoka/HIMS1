import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1893 — coverage for the outcome instrument picker + custom
// labels (curated multi-select from Task #1097) and the instrument
// normalisation helpers in physio-api.ts. Two concerns:
//   • the exported resolveEnabledInstruments / unionEnabledInstruments
//     (which exercise the private normaliseInstrument) correctly map
//     canonical codes and `other:<label>` custom entries, and ignore
//     anything unrecognised now that the free-text alias map is gone;
//   • the PhysioSettings outcome section round-trips checkbox toggles
//     and custom add/remove into the saved config payload.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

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

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(async () => ({ ok: true, json: async () => [] })),
}));

const { api, notificationsApi } = vi.hoisted(() => ({
  api: {
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
  },
  notificationsApi: {
    getPreferences: vi.fn(),
    setPreferences: vi.fn(),
  },
}));

vi.mock("@/lib/physio-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/physio-api")>(
    "@/lib/physio-api",
  );
  return {
    ...actual,
    physioApi: { ...actual.physioApi, ...api },
    physioNotificationsApi: { ...actual.physioNotificationsApi, ...notificationsApi },
  };
});

import PhysioSettings from "../PhysioSettings";
import {
  resolveEnabledInstruments,
  unionEnabledInstruments,
  isCustomInstrument,
  formatCustomInstrument,
  customInstrumentLabel,
  type PhysioModuleSettings,
  type PhysioNotificationTemplateMap,
} from "@/lib/physio-api";

// ──────────────────────────────────────────────────────────────────
// Helper unit tests — normalisation via the exported resolvers
// ──────────────────────────────────────────────────────────────────

describe("resolveEnabledInstruments", () => {
  it("returns null when config or specialty is missing", () => {
    expect(resolveEnabledInstruments(null, "musculoskeletal")).toBeNull();
    expect(resolveEnabledInstruments({ musculoskeletal: ["NPRS"] }, null)).toBeNull();
    expect(resolveEnabledInstruments(undefined, undefined)).toBeNull();
  });

  it("returns null when the specialty key is absent (unknown → unfiltered)", () => {
    expect(
      resolveEnabledInstruments({ musculoskeletal: ["NPRS"] }, "neurological"),
    ).toBeNull();
  });

  it("returns an empty set when the specialty is present but has no instruments", () => {
    const out = resolveEnabledInstruments({ musculoskeletal: [] }, "musculoskeletal");
    expect(out).toBeInstanceOf(Set);
    expect(out!.size).toBe(0);
  });

  it("maps canonical codes case-insensitively", () => {
    const out = resolveEnabledInstruments(
      { musculoskeletal: ["NPRS", "koos", "OkS"] },
      "musculoskeletal",
    );
    expect(out).not.toBeNull();
    expect([...out!].sort()).toEqual(["KOOS", "NPRS", "OKS"]);
  });

  it("collapses custom other:<label> entries to the canonical 'other' code", () => {
    const out = resolveEnabledInstruments(
      { musculoskeletal: [formatCustomInstrument("Grip Strength"), "NPRS"] },
      "musculoskeletal",
    );
    expect([...out!].sort()).toEqual(["NPRS", "other"]);
  });

  it("dedupes multiple custom entries into a single 'other'", () => {
    const out = resolveEnabledInstruments(
      {
        musculoskeletal: [
          formatCustomInstrument("Grip Strength"),
          formatCustomInstrument("6MWT"),
        ],
      },
      "musculoskeletal",
    );
    expect([...out!]).toEqual(["other"]);
  });

  it("ignores unrecognised free-text entries (alias map removed)", () => {
    const out = resolveEnabledInstruments(
      { musculoskeletal: ["pain scale", "vas", "NPRS"] },
      "musculoskeletal",
    );
    expect([...out!]).toEqual(["NPRS"]);
  });

  it("skips non-string and malformed list values", () => {
    const out = resolveEnabledInstruments(
      // @ts-expect-error — intentionally malformed config to prove robustness
      { musculoskeletal: ["NPRS", 42, null, undefined, {}] },
      "musculoskeletal",
    );
    expect([...out!]).toEqual(["NPRS"]);
  });

  it("returns null when the specialty value is not an array", () => {
    expect(
      // @ts-expect-error — intentionally malformed config value
      resolveEnabledInstruments({ musculoskeletal: "NPRS" }, "musculoskeletal"),
    ).toBeNull();
  });
});

describe("unionEnabledInstruments", () => {
  it("returns null only when no config is loaded", () => {
    expect(unionEnabledInstruments(null)).toBeNull();
    expect(unionEnabledInstruments(undefined)).toBeNull();
  });

  it("returns an empty set for an empty config (strict deny, not fallback)", () => {
    const out = unionEnabledInstruments({});
    expect(out).toBeInstanceOf(Set);
    expect(out!.size).toBe(0);
  });

  it("unions canonical codes across every specialty", () => {
    const out = unionEnabledInstruments({
      musculoskeletal: ["NPRS", "KOOS"],
      neurological: ["BBS", "NPRS"],
    });
    expect([...out!].sort()).toEqual(["BBS", "KOOS", "NPRS"]);
  });

  it("includes 'other' once when any specialty has a custom entry", () => {
    const out = unionEnabledInstruments({
      musculoskeletal: [formatCustomInstrument("Grip")],
      neurological: ["BBS", formatCustomInstrument("Tone")],
    });
    expect([...out!].sort()).toEqual(["BBS", "other"]);
  });

  it("resolves to an empty set when every entry is unrecognised", () => {
    const out = unionEnabledInstruments({ musculoskeletal: ["pain scale", "vas"] });
    expect(out!.size).toBe(0);
  });
});

describe("custom instrument helpers", () => {
  it("isCustomInstrument detects the other:<label> prefix tolerantly", () => {
    expect(isCustomInstrument("other:Grip Strength")).toBe(true);
    expect(isCustomInstrument("  OTHER:Grip ")).toBe(true);
    expect(isCustomInstrument("NPRS")).toBe(false);
    expect(isCustomInstrument("other")).toBe(false);
  });

  it("formatCustomInstrument encodes a trimmed label", () => {
    expect(formatCustomInstrument("  Grip Strength  ")).toBe("other:Grip Strength");
  });

  it("customInstrumentLabel extracts the display name", () => {
    expect(customInstrumentLabel("other:Grip Strength")).toBe("Grip Strength");
    expect(customInstrumentLabel("  other:6MWT  ")).toBe("6MWT");
  });

  it("round-trips format → label", () => {
    const encoded = formatCustomInstrument("Single Leg Hop");
    expect(isCustomInstrument(encoded)).toBe(true);
    expect(customInstrumentLabel(encoded)).toBe("Single Leg Hop");
  });
});

// ──────────────────────────────────────────────────────────────────
// Component test — PhysioSettings outcome section
// ──────────────────────────────────────────────────────────────────

const NOTIFICATION_TEMPLATES: PhysioNotificationTemplateMap = {
  appointment_reminder: { body: "", channels: [] },
  appointment_no_show: { body: "", channels: [] },
  hep_assigned: { body: "", channels: [] },
  hep_reminder: { body: "", channels: [] },
  progress_review_due: { body: "", channels: [] },
  discharge_summary: { body: "", channels: [] },
};

function baseSettings(
  over: Partial<PhysioModuleSettings> = {},
): PhysioModuleSettings {
  return {
    physioModuleEnabled: true,
    physioEnabledBranches: [],
    physioEnabledAt: null,
    physioDisabledAt: null,
    physioEnabledBy: null,
    physioIpdIntegration: true,
    physioHepPortalEnabled: true,
    physioTelePhysioEnabled: true,
    physioBillingRates: {
      initial_assessment: 0,
      treatment_session: 0,
      progress_review: 0,
      discharge_assessment: 0,
      tele_physio_session: 0,
      ipd_session: 0,
    },
    physioBillingGstRate: 0,
    physioDefaultSessionMinutes: 30,
    physioGracePeriodMinutes: 10,
    physioLateArrivalNotifyEnabled: true,
    physioProgressReviewWeeks: 4,
    physioSessionRecordingEnabled: false,
    physioOutcomeScoreConfig: { musculoskeletal: ["NPRS"] },
    physioNotificationTemplates: NOTIFICATION_TEMPLATES,
    physioAiMasterEnabled: false,
    physioAiAssessmentToolsEnabled: false,
    physioAiTreatmentPlanEnabled: false,
    physioAiSoapEnabled: false,
    physioAiTrajectoryEnabled: false,
    physioAiIpdProtocolEnabled: false,
    physioAiPhaseAdvanceEnabled: false,
    physioAiNoShowEnabled: false,
    physioAiHepComplianceEnabled: false,
    physioAiOutcomeInterpretEnabled: false,
    physioAiDischargeEnabled: false,
    physioAiRecoveryTimelineEnabled: false,
    physioAiHepSuggestEnabled: false,
    physioAiMovementVideoEnabled: false,
    physioAiTranslateEnabled: false,
    physioAiSurgeonAlertEnabled: false,
    physioAiAnalyticsEnabled: false,
    ...over,
  };
}

describe("PhysioSettings — outcome instrument picker", () => {
  beforeEach(() => {
    toastSpy.mockReset();
    api.getSettings.mockReset();
    api.updateSettings.mockReset();
    notificationsApi.getPreferences.mockReset();
    notificationsApi.getPreferences.mockResolvedValue({
      mutedTypes: [],
      availableTypes: [],
    });
    // updateSettings echoes back the patched settings so the optimistic
    // state survives the save.
    api.updateSettings.mockImplementation(async (patch: Record<string, unknown>) =>
      baseSettings(patch as Partial<PhysioModuleSettings>),
    );
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  async function renderSettings(over: Partial<PhysioModuleSettings> = {}) {
    api.getSettings.mockResolvedValue(baseSettings(over));
    render(<PhysioSettings />);
    await waitFor(() =>
      expect(screen.getByTestId("row-physio-outcome-config")).toBeInTheDocument(),
    );
  }

  it("toggling a canonical instrument checkbox is reflected in the saved payload", async () => {
    await renderSettings({ physioOutcomeScoreConfig: { musculoskeletal: ["NPRS"] } });

    // KOOS starts unchecked; enable it.
    const koos = screen.getByTestId(
      "checkbox-physio-outcome-musculoskeletal-KOOS",
    ) as HTMLInputElement;
    expect(koos.checked).toBe(false);
    fireEvent.click(koos);
    expect(koos.checked).toBe(true);

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    const payload = api.updateSettings.mock.calls[0][0];
    expect(payload.physioOutcomeScoreConfig.musculoskeletal.sort()).toEqual([
      "KOOS",
      "NPRS",
    ]);
  });

  it("unchecking a canonical instrument removes it from the saved payload", async () => {
    await renderSettings({
      physioOutcomeScoreConfig: { musculoskeletal: ["NPRS", "KOOS"] },
    });

    const nprs = screen.getByTestId(
      "checkbox-physio-outcome-musculoskeletal-NPRS",
    ) as HTMLInputElement;
    expect(nprs.checked).toBe(true);
    fireEvent.click(nprs);
    expect(nprs.checked).toBe(false);

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    const payload = api.updateSettings.mock.calls[0][0];
    expect(payload.physioOutcomeScoreConfig.musculoskeletal).toEqual(["KOOS"]);
  });

  it("adding a custom instrument stores it as other:<label> in the payload", async () => {
    await renderSettings({ physioOutcomeScoreConfig: { musculoskeletal: ["NPRS"] } });

    fireEvent.change(screen.getByTestId("input-physio-outcome-add-musculoskeletal"), {
      target: { value: "Grip Strength" },
    });
    fireEvent.click(screen.getByTestId("button-physio-outcome-add-musculoskeletal"));

    // Chip shows the friendly label, not the encoded value.
    expect(
      screen.getByTestId("chip-physio-outcome-musculoskeletal-custom"),
    ).toHaveTextContent("Grip Strength");

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    const payload = api.updateSettings.mock.calls[0][0];
    expect(payload.physioOutcomeScoreConfig.musculoskeletal).toEqual([
      "NPRS",
      "other:Grip Strength",
    ]);
  });

  it("removing a custom instrument drops it from the payload", async () => {
    await renderSettings({
      physioOutcomeScoreConfig: {
        musculoskeletal: ["NPRS", "other:Grip Strength"],
      },
    });

    expect(
      screen.getByTestId("chip-physio-outcome-musculoskeletal-custom"),
    ).toHaveTextContent("Grip Strength");

    fireEvent.click(
      screen.getByTestId("button-physio-outcome-remove-custom-musculoskeletal"),
    );

    expect(
      screen.queryByTestId("chip-physio-outcome-musculoskeletal-custom"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    const payload = api.updateSettings.mock.calls[0][0];
    expect(payload.physioOutcomeScoreConfig.musculoskeletal).toEqual(["NPRS"]);
  });

  it("does not add a blank custom instrument", async () => {
    await renderSettings({ physioOutcomeScoreConfig: { musculoskeletal: ["NPRS"] } });

    fireEvent.change(screen.getByTestId("input-physio-outcome-add-musculoskeletal"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByTestId("button-physio-outcome-add-musculoskeletal"));

    expect(
      screen.queryByTestId("chip-physio-outcome-musculoskeletal-custom"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("button-physio-outcome-save"));
    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledTimes(1));
    const payload = api.updateSettings.mock.calls[0][0];
    expect(payload.physioOutcomeScoreConfig.musculoskeletal).toEqual(["NPRS"]);
  });
});
