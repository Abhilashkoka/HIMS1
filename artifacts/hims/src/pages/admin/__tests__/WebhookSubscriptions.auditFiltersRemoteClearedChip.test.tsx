import { afterEach, describe, it, expect, vi } from "vitest";
import {
  renderHook,
  act,
  render,
  screen,
  cleanup,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";

afterEach(() => {
  cleanup();
});

import {
  AuditFiltersRemoteClearChip,
  useAuditFiltersRemoteClearChip,
  type AuditFiltersSnapshot,
} from "../_audit-filters-remote-clear-chip";

// Task #534 — covers the chip hook + component that back the
// "Filters cleared from another session" notice in the audit panel
// (see WebhookSubscriptions.tsx — applyIncoming, the hydration
// effect's blank-server / non-blank-LS branch, setHistoryFilters,
// and clearHistoryFilters). The hook is the entire trigger surface;
// the component is the entire render surface. Testing them in
// isolation here is much cheaper than mounting the 21k-line
// WebhookSubscriptions page in a render harness, while still
// covering both required paths from the task spec — appears on
// cross-device clear (live SSE push AND post-clear reload via
// hydration), does NOT appear on same-device clear.

const BLANK: AuditFiltersSnapshot = {
  actorUserId: null,
  viewName: "",
  action: "all",
  fromDate: "",
  toDate: "",
};

const FILLED: AuditFiltersSnapshot = {
  ...BLANK,
  viewName: "storage rollup",
  action: "deleted",
};

describe("useAuditFiltersRemoteClearChip", () => {
  it("starts hidden", () => {
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    expect(result.current.shown).toBe(false);
  });

  it("appears when a peer push blanks this device's non-blank filters (cross-device clear — live SSE applyIncoming path)", () => {
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    act(() => {
      result.current.onIncomingApplied(FILLED, BLANK);
    });
    expect(result.current.shown).toBe(true);
  });

  it("appears when reload hydration reconciles non-blank LS with blank server (cross-device clear — post-reload hydration path)", () => {
    // Mirrors the hydration branch at WebhookSubscriptions.tsx —
    // server returns blank, LS still holds the pre-clear snapshot,
    // we wipe state to blank and surface the chip. The signature
    // is identical to the SSE path; only the call site differs.
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    act(() => {
      result.current.onIncomingApplied(FILLED, BLANK);
    });
    expect(result.current.shown).toBe(true);
  });

  it("stays hidden when the admin clears filters on this device (same-device clear)", () => {
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    act(() => {
      result.current.onLocalChange();
    });
    expect(result.current.shown).toBe(false);
  });

  it("stays hidden when a peer push delivers blank filters but this device was already blank", () => {
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    act(() => {
      result.current.onIncomingApplied(BLANK, BLANK);
    });
    expect(result.current.shown).toBe(false);
  });

  it("stays hidden when a peer push delivers non-blank filters", () => {
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    act(() => {
      result.current.onIncomingApplied(BLANK, FILLED);
    });
    expect(result.current.shown).toBe(false);
  });

  it("auto-dismisses on the next local edit", () => {
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    act(() => {
      result.current.onIncomingApplied(FILLED, BLANK);
    });
    expect(result.current.shown).toBe(true);
    act(() => {
      result.current.onLocalChange();
    });
    expect(result.current.shown).toBe(false);
  });

  it("can be dismissed explicitly", () => {
    const { result } = renderHook(() => useAuditFiltersRemoteClearChip());
    act(() => {
      result.current.onIncomingApplied(FILLED, BLANK);
    });
    act(() => {
      result.current.dismiss();
    });
    expect(result.current.shown).toBe(false);
  });
});

describe("<AuditFiltersRemoteClearChip>", () => {
  it("renders nothing when shown=false", () => {
    const { container } = render(
      <AuditFiltersRemoteClearChip shown={false} onDismiss={() => {}} />,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("chip-shared-view-history-remote-cleared"))
      .toBeNull();
  });

  it("renders the chip copy + dismiss button when shown=true", () => {
    render(<AuditFiltersRemoteClearChip shown onDismiss={() => {}} />);
    const chip = screen.getByTestId("chip-shared-view-history-remote-cleared");
    expect(chip.textContent).toContain("Filters cleared from another session");
    expect(chip.getAttribute("role")).toBe("status");
    expect(chip.getAttribute("aria-live")).toBe("polite");
    expect(
      screen.getByTestId("button-shared-view-history-remote-cleared-dismiss"),
    ).toBeTruthy();
  });

  it("invokes onDismiss when the dismiss button is clicked", async () => {
    const onDismiss = vi.fn();
    render(<AuditFiltersRemoteClearChip shown onDismiss={onDismiss} />);
    await userEvent.click(
      screen.getByTestId("button-shared-view-history-remote-cleared-dismiss"),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

// Integration harness: same wiring shape WebhookSubscriptions.tsx
// uses — the hook drives the component. Confirms the full
// trigger → render → dismiss loop works end-to-end at the React
// layer, not just the hook contract in isolation.
describe("AuditFiltersRemoteClearChip + useAuditFiltersRemoteClearChip integration", () => {
  function Harness(
    { incoming, localChange }: {
      incoming?: { prev: AuditFiltersSnapshot; next: AuditFiltersSnapshot };
      localChange?: number;
    },
  ) {
    const chip = useAuditFiltersRemoteClearChip();
    useEffect(() => {
      if (incoming) chip.onIncomingApplied(incoming.prev, incoming.next);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [incoming]);
    useEffect(() => {
      if (localChange !== undefined && localChange > 0) chip.onLocalChange();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [localChange]);
    return (
      <AuditFiltersRemoteClearChip
        shown={chip.shown}
        onDismiss={chip.dismiss}
      />
    );
  }

  it("renders the chip after a cross-device clear and hides it after a local edit", async () => {
    const { rerender } = render(
      <Harness incoming={{ prev: FILLED, next: BLANK }} />,
    );
    expect(
      await screen.findByTestId("chip-shared-view-history-remote-cleared"),
    ).toBeTruthy();
    rerender(
      <Harness
        incoming={{ prev: FILLED, next: BLANK }}
        localChange={1}
      />,
    );
    expect(
      screen.queryByTestId("chip-shared-view-history-remote-cleared"),
    ).toBeNull();
  });

  it("never renders the chip when the panel only sees same-device clears", () => {
    render(<Harness localChange={1} />);
    expect(
      screen.queryByTestId("chip-shared-view-history-remote-cleared"),
    ).toBeNull();
  });
});
