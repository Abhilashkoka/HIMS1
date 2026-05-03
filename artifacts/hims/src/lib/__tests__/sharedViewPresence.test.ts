import { describe, it, expect } from "vitest";
import {
  isEditorIdleAt,
  formatEditingForAt,
  summarizeHiddenEditorsForOverflow,
  summarizeSaveDialogPresence,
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

describe("summarizeSaveDialogPresence (Task #964)", () => {
  it("returns empty buckets when no other editors are present", () => {
    const summary = summarizeSaveDialogPresence([], NOW);
    expect(summary.active).toEqual([]);
    expect(summary.idle).toEqual([]);
    expect(summary.anyActive).toBe(false);
    expect(summary.activeNamesWithDuration).toBe("");
    expect(summary.idleNamesWithDuration).toBe("");
    expect(summary.ariaLabel).toBe("");
  });

  it("splits active and idle editors and emits the overwrite warning when at least one is active", () => {
    const others = [
      editor({
        userId: 1,
        actorName: "Pat Active",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.2),
      }),
      editor({
        userId: 2,
        actorName: "Sam Idle",
        firstSeenAt: minutesAgo(5),
        lastActivityAt: minutesAgo(5),
      }),
    ];
    const summary = summarizeSaveDialogPresence(others, NOW);
    expect(summary.active.map((e) => e.userId)).toEqual([1]);
    expect(summary.idle.map((e) => e.userId)).toEqual([2]);
    expect(summary.anyActive).toBe(true);
    expect(summary.activeNamesWithDuration).toBe("Pat Active (~1m)");
    expect(summary.idleNamesWithDuration).toBe("Sam Idle (~5m, idle)");
    expect(summary.ariaLabel).toBe(
      "Pat Active (~1m) is currently editing this shared view. Save now and you may overwrite their change. Sam Idle (~5m, idle) has the dialog open but is idle.",
    );
  });

  it("uses plural copy when multiple active editors exist", () => {
    const others = [
      editor({
        userId: 1,
        actorName: "Pat",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.2),
      }),
      editor({
        userId: 2,
        actorName: "Jess",
        firstSeenAt: minutesAgo(2),
        lastActivityAt: minutesAgo(0.5),
      }),
    ];
    const summary = summarizeSaveDialogPresence(others, NOW);
    expect(summary.anyActive).toBe(true);
    expect(summary.idle).toEqual([]);
    expect(summary.ariaLabel).toBe(
      "Pat (~1m), Jess (~2m) are currently editing this shared view. Save now and you may overwrite their changes.",
    );
  });

  it("drops the overwrite advice when EVERY other editor is idle", () => {
    const others = [
      editor({
        userId: 1,
        actorName: "Pat",
        firstSeenAt: minutesAgo(5),
        lastActivityAt: minutesAgo(5),
      }),
      editor({
        userId: 2,
        actorName: "Jess",
        firstSeenAt: minutesAgo(8),
        lastActivityAt: minutesAgo(8),
      }),
    ];
    const summary = summarizeSaveDialogPresence(others, NOW);
    expect(summary.anyActive).toBe(false);
    expect(summary.active).toEqual([]);
    expect(summary.activeNamesWithDuration).toBe("");
    expect(summary.idleNamesWithDuration).toBe(
      "Pat (~5m, idle), Jess (~8m, idle)",
    );
    expect(summary.ariaLabel).toBe(
      "Pat (~5m, idle), Jess (~8m, idle) have the dialog open but are idle.",
    );
    expect(summary.ariaLabel).not.toMatch(/overwrite/i);
    expect(summary.ariaLabel).not.toMatch(/currently editing/i);
  });

  it("uses singular 'has the dialog open but is idle' copy for a lone idle editor", () => {
    const others = [
      editor({
        userId: 9,
        actorName: "Solo",
        firstSeenAt: minutesAgo(4),
        lastActivityAt: minutesAgo(4),
      }),
    ];
    const summary = summarizeSaveDialogPresence(others, NOW);
    expect(summary.anyActive).toBe(false);
    expect(summary.ariaLabel).toBe(
      "Solo (~4m, idle) has the dialog open but is idle.",
    );
  });

  it("walks an editor over the 2-minute idle threshold — overwrite advice flips off as they go idle", () => {
    const startedAt = new Date(NOW).toISOString();
    const lastTypedAt = new Date(NOW).toISOString();
    const stillEditing: SharedViewPresenceEditorLike = {
      userId: 7,
      actorName: "Walker",
      firstSeenAt: startedAt,
      lastSeenAt: lastTypedAt,
      lastActivityAt: lastTypedAt,
    };

    // T+90s: still inside the 120s threshold → active, warning ON.
    const active = summarizeSaveDialogPresence(
      [stillEditing],
      NOW + 90_000,
    );
    expect(active.anyActive).toBe(true);
    expect(active.active.map((e) => e.userId)).toEqual([7]);
    expect(active.idle).toEqual([]);
    expect(active.ariaLabel).toMatch(/currently editing/);
    expect(active.ariaLabel).toMatch(/overwrite their change/);

    // T+121s: one second past the 120s threshold → idle, warning OFF.
    const idle = summarizeSaveDialogPresence(
      [stillEditing],
      NOW + PRESENCE_IDLE_AFTER_MS + 1_000,
    );
    expect(idle.anyActive).toBe(false);
    expect(idle.active).toEqual([]);
    expect(idle.idle.map((e) => e.userId)).toEqual([7]);
    expect(idle.ariaLabel).toMatch(/has the dialog open but is idle/);
    expect(idle.ariaLabel).not.toMatch(/overwrite/i);
    expect(idle.ariaLabel).not.toMatch(/currently editing/i);
  });

  it("falls back to 'Another admin' when an editor's name is missing", () => {
    const others = [
      editor({
        userId: 99,
        actorName: null,
        firstSeenAt: minutesAgo(0.5),
        lastActivityAt: minutesAgo(0.1),
      }),
    ];
    const summary = summarizeSaveDialogPresence(others, NOW);
    expect(summary.activeNamesWithDuration).toBe("Another admin (~30s)");
  });
});
