import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { DeliveryAlertSnoozeControl } from "../WebhookSubscriptions";

type DeliveryAlertStateDTO = {
  subscriptionId: number;
  lastAlertAt: string | null;
  lastAlertStreak: number;
  snoozedUntil: string | null;
  snoozedByUserId: number | null;
  snoozedAt: string | null;
  consecFailuresThreshold: number;
  failureHoursThreshold: number;
  cooldownHours: number;
  consecFailuresOverride: number | null;
  failureHoursOverride: number | null;
  cooldownHoursOverride: number | null;
  orgConsecFailures: number | null;
  orgFailureHours: number | null;
  orgCooldownHours: number | null;
  envConsecFailures: number;
  envFailureHours: number;
  envCooldownHours: number;
  emailConfigured: boolean;
  slackConfigured: boolean;
  webhookConfigured: boolean;
};

function makeState(
  overrides: Partial<DeliveryAlertStateDTO> & { subscriptionId: number },
): DeliveryAlertStateDTO {
  return {
    lastAlertAt: null,
    lastAlertStreak: 0,
    snoozedUntil: null,
    snoozedByUserId: null,
    snoozedAt: null,
    consecFailuresThreshold: 5,
    failureHoursThreshold: 6,
    cooldownHours: 4,
    consecFailuresOverride: null,
    failureHoursOverride: null,
    cooldownHoursOverride: null,
    orgConsecFailures: null,
    orgFailureHours: null,
    orgCooldownHours: null,
    envConsecFailures: 10,
    envFailureHours: 12,
    envCooldownHours: 8,
    emailConfigured: true,
    slackConfigured: false,
    webhookConfigured: false,
    ...overrides,
  };
}

function renderControl(
  subscriptionId: number,
  state: DeliveryAlertStateDTO,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <DeliveryAlertSnoozeControl
        subscriptionId={subscriptionId}
        state={state}
        onSnooze={() => {}}
        onUnsnooze={() => {}}
        onSaveOverrides={() => {}}
        isMutating={false}
        isSavingOverrides={false}
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

// Task #1322 — Task #1306 added an inline effective-threshold chip to each
// webhook row that colours itself and writes its tooltip based on whether the
// consec-failures threshold comes from a per-row override, an org-level
// override, or the platform default. The resolution order is
// sub override > org override > platform default. There was no automated
// test guarding this, so a regression that flips a row to the wrong source
// (or drops the chip) would slip past CI. These tests pin the contract.
describe("DeliveryAlertSnoozeControl — effective-threshold source chip", () => {
  it("marks the chip as 'sub' when a per-row override is set", () => {
    const subscriptionId = 101;
    renderControl(
      subscriptionId,
      makeState({
        subscriptionId,
        consecFailuresOverride: 3,
        consecFailuresThreshold: 3,
        orgConsecFailures: 7,
        envConsecFailures: 10,
      }),
    );

    const chip = screen.getByTestId(
      `chip-delivery-alert-threshold-${subscriptionId}`,
    );
    expect(chip.getAttribute("data-source")).toBe("sub");
    expect(chip.textContent).toContain("≥3 fails");

    const tooltip = chip.getAttribute("title") ?? "";
    expect(tooltip).toContain("this row's override");
    // All three source values from the DTO are surfaced in the tooltip.
    expect(tooltip).toContain("This row: 3");
    expect(tooltip).toContain("Org default: 7");
    expect(tooltip).toContain("Platform default: 10");
  });

  it("marks the chip as 'org' when only an org override is set", () => {
    const subscriptionId = 202;
    renderControl(
      subscriptionId,
      makeState({
        subscriptionId,
        consecFailuresOverride: null,
        orgConsecFailures: 7,
        consecFailuresThreshold: 7,
        envConsecFailures: 10,
      }),
    );

    const chip = screen.getByTestId(
      `chip-delivery-alert-threshold-${subscriptionId}`,
    );
    expect(chip.getAttribute("data-source")).toBe("org");
    expect(chip.textContent).toContain("≥7 fails");

    const tooltip = chip.getAttribute("title") ?? "";
    expect(tooltip).toContain("org default");
    // The per-row value is absent ("—"), org and platform values present.
    expect(tooltip).toContain("This row: —");
    expect(tooltip).toContain("Org default: 7");
    expect(tooltip).toContain("Platform default: 10");
  });

  it("marks the chip as 'platform' when neither override is set", () => {
    const subscriptionId = 303;
    renderControl(
      subscriptionId,
      makeState({
        subscriptionId,
        consecFailuresOverride: null,
        orgConsecFailures: null,
        consecFailuresThreshold: 10,
        envConsecFailures: 10,
      }),
    );

    const chip = screen.getByTestId(
      `chip-delivery-alert-threshold-${subscriptionId}`,
    );
    expect(chip.getAttribute("data-source")).toBe("platform");
    expect(chip.textContent).toContain("≥10 fails");

    const tooltip = chip.getAttribute("title") ?? "";
    expect(tooltip).toContain("platform default");
    // Both override slots are empty ("—"); only the platform value is real.
    expect(tooltip).toContain("This row: —");
    expect(tooltip).toContain("Org default: —");
    expect(tooltip).toContain("Platform default: 10");
  });
});
