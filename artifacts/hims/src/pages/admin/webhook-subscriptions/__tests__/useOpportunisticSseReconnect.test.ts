import { describe, it, expect, beforeEach, vi } from "vitest";
import { attachOpportunisticSseReconnect } from "../useOpportunisticSseReconnect";

// Unit coverage for the shared opportunistic-reconnect helper that
// backs all four realtime SSE channels (saved-views events,
// subscriptions-stream, audit-history-filters, and the global
// notification bell's admin-alerts). The behaviour-level recovery
// guarantees are exercised per call site in the page/component suites;
// this file pins the single shared implementation in isolation so a
// future tweak to the gating rule has a focused regression net.

function makeLifecycle() {
  return {
    resetBackoff: vi.fn(),
    closeEs: vi.fn(),
    connect: vi.fn(),
  };
}

function fireOnline() {
  window.dispatchEvent(new Event("online"));
}

function fireVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("attachOpportunisticSseReconnect", () => {
  beforeEach(() => {
    fireVisibility("visible");
  });

  it("recycles the connection (reset backoff → close → connect, in order) on 'online' while disconnected", () => {
    const lifecycle = makeLifecycle();
    const order: string[] = [];
    lifecycle.resetBackoff.mockImplementation(() => order.push("reset"));
    lifecycle.closeEs.mockImplementation(() => order.push("close"));
    lifecycle.connect.mockImplementation(() => order.push("connect"));

    const ctrl = attachOpportunisticSseReconnect({
      isCancelled: () => false,
      lifecycle,
    });

    fireOnline();

    expect(order).toEqual(["reset", "close", "connect"]);
    ctrl.detach();
  });

  it("reconnects when the tab becomes visible again", () => {
    const lifecycle = makeLifecycle();
    const ctrl = attachOpportunisticSseReconnect({
      isCancelled: () => false,
      lifecycle,
    });

    fireVisibility("visible");

    expect(lifecycle.connect).toHaveBeenCalledTimes(1);
    ctrl.detach();
  });

  it("does NOT reconnect when visibility flips to hidden", () => {
    const lifecycle = makeLifecycle();
    const ctrl = attachOpportunisticSseReconnect({
      isCancelled: () => false,
      lifecycle,
    });

    fireVisibility("hidden");

    expect(lifecycle.connect).not.toHaveBeenCalled();
    ctrl.detach();
  });

  it("skips the reconnect while the stream is currently live (no reconnect storm)", () => {
    const lifecycle = makeLifecycle();
    const ctrl = attachOpportunisticSseReconnect({
      isCancelled: () => false,
      lifecycle,
    });

    ctrl.markConnected();
    fireOnline();
    fireVisibility("visible");

    expect(lifecycle.connect).not.toHaveBeenCalled();
    ctrl.detach();
  });

  it("reconnects again once the live stream drops (markDisconnected re-arms the gate)", () => {
    const lifecycle = makeLifecycle();
    const ctrl = attachOpportunisticSseReconnect({
      isCancelled: () => false,
      lifecycle,
    });

    ctrl.markConnected();
    fireOnline();
    expect(lifecycle.connect).not.toHaveBeenCalled();

    ctrl.markDisconnected();
    fireOnline();
    expect(lifecycle.connect).toHaveBeenCalledTimes(1);
    ctrl.detach();
  });

  it("short-circuits when the surrounding effect has been cancelled", () => {
    const lifecycle = makeLifecycle();
    let cancelled = false;
    const ctrl = attachOpportunisticSseReconnect({
      isCancelled: () => cancelled,
      lifecycle,
    });

    cancelled = true;
    fireOnline();
    fireVisibility("visible");

    expect(lifecycle.connect).not.toHaveBeenCalled();
    ctrl.detach();
  });

  it("detach removes both listeners so a late signal can't reconnect a torn-down effect", () => {
    const lifecycle = makeLifecycle();
    const ctrl = attachOpportunisticSseReconnect({
      isCancelled: () => false,
      lifecycle,
    });

    ctrl.detach();
    fireOnline();
    fireVisibility("visible");

    expect(lifecycle.connect).not.toHaveBeenCalled();
  });
});
