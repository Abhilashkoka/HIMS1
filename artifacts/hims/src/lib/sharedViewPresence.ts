// Pure helpers for the shared-view editor presence indicator on the
// Webhooks admin chip row. These are extracted so the chip-row
// overflow bubble logic (Task #450 — "+N" must reflect the
// active/idle mix of the editors hidden behind it) can be unit
// tested without standing up the giant WebhookSubscriptions page.
//
// The same idle-after-2-minutes threshold is repeated inline in
// `WebhookSubscriptions.tsx` so the existing visible-bubble closures
// (`isEditorIdle`, `formatEditingFor`) keep working unchanged. The
// helpers below intentionally take an explicit `nowMs` rather than
// reading `Date.now()` themselves so tests can pin the clock.

export const PRESENCE_IDLE_AFTER_MS = 120_000;

export type SharedViewPresenceEditorLike = {
  userId: number;
  actorName?: string | null;
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  lastActivityAt?: string | null;
};

export function isEditorIdleAt(
  editor: SharedViewPresenceEditorLike,
  nowMs: number,
): boolean {
  const ref = editor.lastActivityAt ?? editor.lastSeenAt;
  if (!ref) return false;
  const t = new Date(ref).getTime();
  if (!Number.isFinite(t)) return false;
  return nowMs - t > PRESENCE_IDLE_AFTER_MS;
}

export function formatEditingForAt(
  sinceIso: string | null | undefined,
  nowMs: number,
): string {
  if (!sinceIso) return "";
  const t = new Date(sinceIso).getTime();
  if (!Number.isFinite(t)) return "";
  const diffMs = Math.max(0, nowMs - t);
  const sec = Math.floor(diffMs / 1000);
  if (sec < 10) return "just now";
  if (sec < 60) return `~${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `~${min}m`;
  const hr = Math.floor(min / 60);
  return `~${hr}h`;
}

// Summary used by the chip-row "+N" overflow bubble (Task #450).
//
// `allIdle` is true only when EVERY hidden editor is idle — that is
// the signal the overflow bubble uses to fade to the same amber
// treatment as the visible idle bubbles. As soon as one hidden
// editor is still actively typing the bubble stays bright so admins
// don't get a misleading "everyone is idle" cue from a chip whose
// only active editor happens to be hidden behind the overflow.
//
// `titleText` is a comma-separated rundown of the hidden editors
// (`Name (~Xm, idle)`) so hovering the overflow bubble surfaces the
// same per-editor "(~Xm, idle?)" detail that the visible bubbles
// already expose via their own `title` attribute.
export function summarizeHiddenEditorsForOverflow(
  hidden: SharedViewPresenceEditorLike[],
  nowMs: number,
): { allIdle: boolean; titleText: string } {
  if (hidden.length === 0) {
    return { allIdle: false, titleText: "" };
  }
  const allIdle = hidden.every((e) => isEditorIdleAt(e, nowMs));
  const titleText = hidden
    .map((e) => {
      const who = e.actorName?.trim() || "Another admin";
      const elapsed = formatEditingForAt(e.firstSeenAt, nowMs);
      const idle = isEditorIdleAt(e, nowMs);
      if (elapsed && idle) return `${who} (${elapsed}, idle)`;
      if (elapsed) return `${who} (${elapsed})`;
      if (idle) return `${who} (idle)`;
      return who;
    })
    .join(", ");
  return { allIdle, titleText };
}
