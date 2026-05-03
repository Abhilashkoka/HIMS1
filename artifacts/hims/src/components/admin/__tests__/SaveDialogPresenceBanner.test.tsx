import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { SaveDialogPresenceBanner } from "../SaveDialogPresenceBanner";
import {
  PRESENCE_IDLE_AFTER_MS,
  type SharedViewPresenceEditorLike,
} from "@/lib/sharedViewPresence";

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

describe("SaveDialogPresenceBanner (Task #964)", () => {
  it("renders nothing when no other editors are present", () => {
    const { container } = render(
      <SaveDialogPresenceBanner others={[]} nowMs={NOW} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders an active row with the overwrite warning when at least one editor is active", () => {
    const others = [
      editor({
        userId: 1,
        actorName: "Pat Active",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.2),
      }),
    ];
    render(<SaveDialogPresenceBanner others={others} nowMs={NOW} />);

    const banner = screen.getByTestId("text-saved-view-presence");
    expect(banner.getAttribute("data-editor-any-active")).toBe("1");
    expect(banner.getAttribute("data-editor-active-count")).toBe("1");
    expect(banner.getAttribute("data-editor-idle-count")).toBe("0");
    expect(banner.className).toContain("bg-amber-50");
    expect(banner.className).not.toContain("bg-amber-50/60");

    const dot = screen.getByTestId("text-saved-view-presence-dot");
    expect(dot.getAttribute("data-editor-pulse")).toBe("1");
    expect(dot.className).toContain("animate-pulse");

    const active = screen.getByTestId("text-saved-view-presence-active");
    expect(active.textContent).toContain("Pat Active (~1m)");
    expect(active.textContent).toContain(
      "is currently editing this shared view. Save now and you may overwrite their change.",
    );
    expect(screen.queryByTestId("text-saved-view-presence-idle")).toBeNull();

    expect(banner.getAttribute("aria-label")).toBe(
      "Pat Active (~1m) is currently editing this shared view. Save now and you may overwrite their change.",
    );
  });

  it("groups active above idle and emits both rows when the mix is split", () => {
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
    render(<SaveDialogPresenceBanner others={others} nowMs={NOW} />);

    const banner = screen.getByTestId("text-saved-view-presence");
    expect(banner.getAttribute("data-editor-active-count")).toBe("1");
    expect(banner.getAttribute("data-editor-idle-count")).toBe("1");
    expect(banner.getAttribute("data-editor-active-names")).toBe(
      "Pat Active (~1m)",
    );
    expect(banner.getAttribute("data-editor-idle-names")).toBe(
      "Sam Idle (~5m, idle)",
    );

    const idle = screen.getByTestId("text-saved-view-presence-idle");
    expect(idle.className).toContain("opacity-70");
    expect(idle.textContent).toContain("Sam Idle (~5m, idle)");
    expect(idle.textContent).toContain("has the dialog open but is idle.");
  });

  it("drops the overwrite advice and softens the chrome when EVERY editor is idle", () => {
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
    render(<SaveDialogPresenceBanner others={others} nowMs={NOW} />);

    const banner = screen.getByTestId("text-saved-view-presence");
    expect(banner.getAttribute("data-editor-any-active")).toBe("0");
    expect(banner.getAttribute("data-editor-active-count")).toBe("0");
    expect(banner.getAttribute("data-editor-idle-count")).toBe("2");
    expect(banner.className).toContain("bg-amber-50/60");

    const dot = screen.getByTestId("text-saved-view-presence-dot");
    expect(dot.getAttribute("data-editor-pulse")).toBe("0");
    expect(dot.className).not.toContain("animate-pulse");

    expect(screen.queryByTestId("text-saved-view-presence-active")).toBeNull();
    const idle = screen.getByTestId("text-saved-view-presence-idle");
    expect(idle.textContent).toContain("Pat (~5m, idle), Jess (~8m, idle)");
    expect(idle.textContent).toContain("have the dialog open but are idle.");

    expect(banner.textContent ?? "").not.toMatch(/overwrite/i);
    expect(banner.textContent ?? "").not.toMatch(/currently editing/i);
    expect(banner.getAttribute("aria-label")).toBe(
      "Pat (~5m, idle), Jess (~8m, idle) have the dialog open but are idle.",
    );
  });

  it("walks an editor over the 2-minute idle threshold — overwrite advice flips off as they go idle", () => {
    const lastTypedAt = new Date(NOW).toISOString();
    const stillEditing: SharedViewPresenceEditorLike = {
      userId: 7,
      actorName: "Walker",
      firstSeenAt: lastTypedAt,
      lastSeenAt: lastTypedAt,
      lastActivityAt: lastTypedAt,
    };

    // T+90s — still inside the 120s window → active row is rendered,
    // idle row is absent, banner pulses, overwrite copy is present.
    const before = render(
      <SaveDialogPresenceBanner others={[stillEditing]} nowMs={NOW + 90_000} />,
    );
    let banner = screen.getByTestId("text-saved-view-presence");
    expect(banner.getAttribute("data-editor-any-active")).toBe("1");
    expect(screen.getByTestId("text-saved-view-presence-active").textContent)
      .toContain("Save now and you may overwrite their change.");
    expect(screen.queryByTestId("text-saved-view-presence-idle")).toBeNull();
    expect(banner.getAttribute("aria-label")).toMatch(/currently editing/);
    expect(banner.getAttribute("aria-label")).toMatch(/overwrite their change/);
    before.unmount();

    // T+121s — one second past the 120s threshold → active row is
    // gone, idle row appears, banner aria/copy no longer mention
    // "overwrite" or "currently editing".
    render(
      <SaveDialogPresenceBanner
        others={[stillEditing]}
        nowMs={NOW + PRESENCE_IDLE_AFTER_MS + 1_000}
      />,
    );
    banner = screen.getByTestId("text-saved-view-presence");
    expect(banner.getAttribute("data-editor-any-active")).toBe("0");
    expect(screen.queryByTestId("text-saved-view-presence-active")).toBeNull();
    const idleRow = screen.getByTestId("text-saved-view-presence-idle");
    expect(idleRow.textContent).toContain(
      "has the dialog open but is idle.",
    );
    expect(idleRow.textContent).toContain("Walker");
    expect(idleRow.textContent).toContain("idle");
    expect(banner.getAttribute("aria-label")).not.toMatch(/overwrite/i);
    expect(banner.getAttribute("aria-label")).not.toMatch(/currently editing/i);
    expect(banner.className).toContain("bg-amber-50/60");
  });

  it("renders a profile photo when an editor has avatarUrl, falling back to initials otherwise (Task #926)", () => {
    const others = [
      editor({
        userId: 1,
        actorName: "Pat Active",
        avatarUrl: "https://example.com/pat.jpg",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.2),
      }),
      editor({
        userId: 2,
        actorName: "Sam Idle",
        avatarUrl: null,
        firstSeenAt: minutesAgo(5),
        lastActivityAt: minutesAgo(5),
      }),
    ];
    render(<SaveDialogPresenceBanner others={others} nowMs={NOW} />);

    const patBubble = screen.getByTestId("avatar-saved-view-presence-1");
    expect(patBubble.getAttribute("data-editor-has-photo")).toBe("1");
    expect(patBubble.getAttribute("data-editor-idle")).toBe("0");
    expect(patBubble.getAttribute("title")).toBe("Pat Active");
    const img = patBubble.querySelector("img");
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("https://example.com/pat.jpg");
    expect(img?.getAttribute("alt")).toBe("");

    const samBubble = screen.getByTestId("avatar-saved-view-presence-2");
    expect(samBubble.getAttribute("data-editor-has-photo")).toBe("0");
    expect(samBubble.getAttribute("data-editor-idle")).toBe("1");
    expect(samBubble.querySelector("img")).toBeNull();
    expect(samBubble.textContent).toBe("SI");
  });

  it("stacks multiple editor avatars in their respective active/idle rows (Task #926)", () => {
    const others = [
      editor({
        userId: 1,
        actorName: "Pat Active",
        firstSeenAt: minutesAgo(1),
        lastActivityAt: minutesAgo(0.2),
      }),
      editor({
        userId: 2,
        actorName: "Quinn Active",
        firstSeenAt: minutesAgo(2),
        lastActivityAt: minutesAgo(0.3),
      }),
      editor({
        userId: 3,
        actorName: "Sam Idle",
        firstSeenAt: minutesAgo(5),
        lastActivityAt: minutesAgo(5),
      }),
    ];
    render(<SaveDialogPresenceBanner others={others} nowMs={NOW} />);

    const stacks = screen.getAllByTestId("text-saved-view-presence-avatars");
    expect(stacks).toHaveLength(2);
    const [activeStack, idleStack] = stacks;
    expect(activeStack.getAttribute("data-editor-count")).toBe("2");
    expect(activeStack.getAttribute("data-editor-idle")).toBe("0");
    expect(activeStack.className).toContain("-space-x-1");
    expect(idleStack.getAttribute("data-editor-count")).toBe("1");
    expect(idleStack.getAttribute("data-editor-idle")).toBe("1");

    expect(screen.getByTestId("avatar-saved-view-presence-1")).toBeTruthy();
    expect(screen.getByTestId("avatar-saved-view-presence-2")).toBeTruthy();
    expect(screen.getByTestId("avatar-saved-view-presence-3")).toBeTruthy();

    const idleBubble = screen.getByTestId("avatar-saved-view-presence-3");
    expect(idleBubble.className).toContain("amber-200");
    const activeBubble = screen.getByTestId("avatar-saved-view-presence-1");
    expect(activeBubble.className).toContain("amber-500");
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
    render(<SaveDialogPresenceBanner others={others} nowMs={NOW} />);
    expect(
      screen.getByTestId("text-saved-view-presence-active-names").textContent,
    ).toBe("Another admin (~30s)");
  });
});
