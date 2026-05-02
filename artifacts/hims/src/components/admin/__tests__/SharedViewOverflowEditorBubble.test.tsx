import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { SharedViewOverflowEditorBubble } from "../SharedViewOverflowEditorBubble";
import type { SharedViewPresenceEditorLike } from "@/lib/sharedViewPresence";

// Component-level coverage for the chip-row "+N" overflow bubble
// (Task #450). The pure helper that decides allIdle / titleText is
// already unit-tested in src/lib/__tests__/sharedViewPresence.test.ts;
// this spec proves the helper actually flows through the rendered
// JSX — class swap, data-* attributes, title text, and the
// don't-render-when-empty contract.

const NOW = Date.parse("2026-05-02T12:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const editor = (
  partial: Partial<SharedViewPresenceEditorLike> & { userId: number },
): SharedViewPresenceEditorLike => ({
  actorName: null,
  firstSeenAt: null,
  lastSeenAt: null,
  lastActivityAt: null,
  ...partial,
});

afterEach(() => cleanup());

describe("SharedViewOverflowEditorBubble (Task #450)", () => {
  it("renders nothing when there are no hidden editors", () => {
    const { container } = render(
      <SharedViewOverflowEditorBubble viewName="My View" hidden={[]} nowMs={NOW} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("stays bright when at least one hidden editor is active", () => {
    const hidden = [
      editor({
        userId: 1,
        actorName: "Sam Idle",
        firstSeenAt: minutesAgo(5),
        lastActivityAt: minutesAgo(5),
      }),
      editor({
        userId: 2,
        actorName: "Pat Active",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.2),
      }),
    ];
    render(
      <SharedViewOverflowEditorBubble
        viewName="Shared A"
        hidden={hidden}
        nowMs={NOW}
      />,
    );
    const bubble = screen.getByTestId("avatar-overflow-editing-saved-view-Shared A");
    expect(bubble.textContent).toBe("+2");
    expect(bubble.getAttribute("data-editor-idle")).toBe("0");
    expect(bubble.getAttribute("data-hidden-editor-count")).toBe("2");
    expect(bubble.className).toContain("bg-amber-500");
    expect(bubble.className).not.toContain("opacity-70");
    expect(bubble.getAttribute("title")).toBe(
      "Sam Idle (~5m, idle), Pat Active (~1m)",
    );
  });

  it("fades when EVERY hidden editor is idle", () => {
    const hidden = [
      editor({
        userId: 10,
        actorName: "Sam",
        firstSeenAt: minutesAgo(4),
        lastActivityAt: minutesAgo(4),
      }),
      editor({
        userId: 11,
        actorName: "Pat",
        firstSeenAt: minutesAgo(7),
        lastActivityAt: minutesAgo(7),
      }),
      editor({
        userId: 12,
        actorName: "Jess",
        firstSeenAt: minutesAgo(3),
        lastActivityAt: minutesAgo(3),
      }),
    ];
    render(
      <SharedViewOverflowEditorBubble
        viewName="Shared B"
        hidden={hidden}
        nowMs={NOW}
      />,
    );
    const bubble = screen.getByTestId("avatar-overflow-editing-saved-view-Shared B");
    expect(bubble.textContent).toBe("+3");
    expect(bubble.getAttribute("data-editor-idle")).toBe("1");
    expect(bubble.getAttribute("data-hidden-editor-count")).toBe("3");
    expect(bubble.className).toContain("bg-amber-200");
    expect(bubble.className).toContain("opacity-70");
    expect(bubble.getAttribute("title")).toBe(
      "Sam (~4m, idle), Pat (~7m, idle), Jess (~3m, idle)",
    );
  });

  it("is hidden from assistive tech (aria-hidden) — the visible bubbles + chip aria-label already announce presence", () => {
    const hidden = [
      editor({
        userId: 20,
        actorName: "Sam",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.1),
      }),
    ];
    render(
      <SharedViewOverflowEditorBubble
        viewName="Shared C"
        hidden={hidden}
        nowMs={NOW}
      />,
    );
    const bubble = screen.getByTestId("avatar-overflow-editing-saved-view-Shared C");
    expect(bubble.getAttribute("aria-hidden")).toBe("true");
  });
});
