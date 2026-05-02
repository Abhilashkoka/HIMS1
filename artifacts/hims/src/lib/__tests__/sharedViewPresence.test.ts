import { describe, it, expect } from "vitest";
import {
  isEditorIdleAt,
  formatEditingForAt,
  summarizeHiddenEditorsForOverflow,
  PRESENCE_IDLE_AFTER_MS,
  type SharedViewPresenceEditorLike,
} from "../sharedViewPresence";

// Pin the wall clock so the (~Xm, idle?) copy is stable across runs.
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

describe("isEditorIdleAt", () => {
  it("flags editors whose last activity is older than the idle threshold", () => {
    const e = editor({ userId: 1, lastActivityAt: minutesAgo(3) });
    expect(isEditorIdleAt(e, NOW)).toBe(true);
  });

  it("treats fresh activity as active", () => {
    const e = editor({ userId: 1, lastActivityAt: minutesAgo(0.5) });
    expect(isEditorIdleAt(e, NOW)).toBe(false);
  });

  it("falls back to lastSeenAt when lastActivityAt is missing", () => {
    const e = editor({ userId: 1, lastSeenAt: minutesAgo(3) });
    expect(isEditorIdleAt(e, NOW)).toBe(true);
  });

  it("conservatively returns false when neither timestamp is present", () => {
    const e = editor({ userId: 1 });
    expect(isEditorIdleAt(e, NOW)).toBe(false);
  });
});

describe("formatEditingForAt", () => {
  it("renders 'just now' under 10s", () => {
    expect(formatEditingForAt(new Date(NOW - 4_000).toISOString(), NOW)).toBe(
      "just now",
    );
  });
  it("renders ~Xs under a minute", () => {
    expect(formatEditingForAt(new Date(NOW - 30_000).toISOString(), NOW)).toBe(
      "~30s",
    );
  });
  it("renders ~Xm under an hour", () => {
    expect(formatEditingForAt(minutesAgo(3), NOW)).toBe("~3m");
  });
  it("renders empty when the timestamp is missing or unparseable", () => {
    expect(formatEditingForAt(undefined, NOW)).toBe("");
    expect(formatEditingForAt(null, NOW)).toBe("");
    expect(formatEditingForAt("not-a-date", NOW)).toBe("");
  });
});

describe("summarizeHiddenEditorsForOverflow (Task #450)", () => {
  it("returns no signal and an empty title when nothing is hidden", () => {
    expect(summarizeHiddenEditorsForOverflow([], NOW)).toEqual({
      allIdle: false,
      titleText: "",
    });
  });

  it("stays bright (allIdle=false) when at least one hidden editor is active", () => {
    const hidden = [
      editor({
        userId: 10,
        actorName: "Sam Idle",
        firstSeenAt: minutesAgo(5),
        lastActivityAt: minutesAgo(5),
      }),
      editor({
        userId: 11,
        actorName: "Pat Active",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.2),
      }),
    ];
    const summary = summarizeHiddenEditorsForOverflow(hidden, NOW);
    expect(summary.allIdle).toBe(false);
    expect(summary.titleText).toBe(
      "Sam Idle (~5m, idle), Pat Active (~1m)",
    );
  });

  it("fades (allIdle=true) when EVERY hidden editor is idle", () => {
    const hidden = [
      editor({
        userId: 20,
        actorName: "Sam",
        firstSeenAt: minutesAgo(4),
        lastActivityAt: minutesAgo(4),
      }),
      editor({
        userId: 21,
        actorName: "Pat",
        firstSeenAt: minutesAgo(7),
        lastActivityAt: minutesAgo(7),
      }),
    ];
    const summary = summarizeHiddenEditorsForOverflow(hidden, NOW);
    expect(summary.allIdle).toBe(true);
    expect(summary.titleText).toBe(
      "Sam (~4m, idle), Pat (~7m, idle)",
    );
  });

  it("does NOT fade when an editor sits exactly on the idle threshold", () => {
    // Strictly greater-than threshold is the active vs idle boundary
    // — an editor whose last activity is exactly PRESENCE_IDLE_AFTER_MS
    // ago is still considered active so a brief network hiccup
    // doesn't flicker the overflow bubble.
    const hidden = [
      editor({
        userId: 30,
        actorName: "Edge",
        firstSeenAt: new Date(NOW - PRESENCE_IDLE_AFTER_MS).toISOString(),
        lastActivityAt: new Date(NOW - PRESENCE_IDLE_AFTER_MS).toISOString(),
      }),
    ];
    expect(summarizeHiddenEditorsForOverflow(hidden, NOW).allIdle).toBe(false);
  });

  it("uses 'Another admin' when an editor's name is missing", () => {
    const hidden = [
      editor({
        userId: 40,
        actorName: null,
        firstSeenAt: minutesAgo(3),
        lastActivityAt: minutesAgo(3),
      }),
    ];
    expect(summarizeHiddenEditorsForOverflow(hidden, NOW).titleText).toBe(
      "Another admin (~3m, idle)",
    );
  });

  it("omits the elapsed segment when firstSeenAt is missing but still flags idle", () => {
    const hidden = [
      editor({
        userId: 50,
        actorName: "Stale Cache",
        lastActivityAt: minutesAgo(10),
      }),
    ];
    expect(summarizeHiddenEditorsForOverflow(hidden, NOW).titleText).toBe(
      "Stale Cache (idle)",
    );
  });
});
