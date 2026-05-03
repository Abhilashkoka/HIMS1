import { useEffect, useState, useCallback, type MutableRefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SharedViewPresenceEditor } from "./types";

// How long an editor must be idle (no heartbeat) before the chip
// avatar fades to indicate "probably stepped away" rather than
// "actively typing" (Task #400). Sits comfortably above the 12s
// server-side TTL so a single missed heartbeat doesn't flip the
// bubble; admins only see the stale treatment when an editor has
// genuinely been quiet for a couple of minutes.
export const PRESENCE_IDLE_AFTER_MS = 120_000;

interface UseSavedViewPresenceOptions {
  userIdForMigration: number | null;
  /**
   * Ref to the live SSE-connected flag. Read inside the query's
   * refetchInterval callback so we don't need a circular state dep on
   * useSavedViewEvents (which itself needs the presence setter for
   * `shared_view_presence` SSE pushes).
   */
  sseConnectedRef: MutableRefObject<boolean>;
  jsonFetch: <T>(url: string, init?: RequestInit) => Promise<T>;
}

/**
 * Owns presence state, the presence GET poll, the coarse "now" clock
 * tick that drives the "editing for ~3m" copy, and the small render
 * helpers used by chip badges and the Save dialog. Extracted from
 * WebhookSubscriptions so its effects only depend on its own scope and
 * can't be perturbed by unrelated re-renders on the giant page (the
 * root cause of Task #350's infinite-loop trap).
 */
export function useSavedViewPresence(opts: UseSavedViewPresenceOptions) {
  const { userIdForMigration, sseConnectedRef, jsonFetch } = opts;

  const [sharedViewPresence, setSharedViewPresence] = useState<
    Map<string, SharedViewPresenceEditor[]>
  >(() => new Map());

  // Coarse "now" tick (Task #400). The presence elapsed-time copy on
  // the chip tooltip and the Save dialog banner depends on the wall
  // clock, so we bump this counter every 30 seconds to nudge React
  // into re-rendering the affected nodes. 30s gives "~3m" copy that
  // is never more than 30s stale while staying out of every other
  // render pass on the page. The interval is set up here (rather than
  // inside the chip mapper) so a single timer serves the whole page.
  const [presenceClockTick, setPresenceClockTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      setPresenceClockTick((n) => (n + 1) % 1_000_000);
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Render-friendly "Bailey has been editing for ~3m" copy. Returns
  // an empty string if we don't yet have a `firstSeenAt` (e.g. an
  // older cached snapshot from before the wire shape carried it),
  // letting callers fall back to the original name-only message.
  // Recompute is driven by the parent component's re-render whenever
  // `presenceClockTick` advances, so this function stays pure.
  const formatEditingFor = useCallback(
    (sinceIso: string | null | undefined): string => {
      if (!sinceIso) return "";
      const t = new Date(sinceIso).getTime();
      if (!Number.isFinite(t)) return "";
      const diffMs = Math.max(0, Date.now() - t);
      const sec = Math.floor(diffMs / 1000);
      if (sec < 10) return "just now";
      if (sec < 60) return `~${sec}s`;
      const min = Math.floor(sec / 60);
      if (min < 60) return `~${min}m`;
      const hr = Math.floor(min / 60);
      return `~${hr}h`;
    },
    [],
  );

  // True when the editor hasn't done anything in the Save dialog
  // (typed, toggled the share checkbox, etc.) for longer than the
  // idle threshold — the chip avatar uses this to render a faded
  // amber bubble (Task #400) so admins can tell at a glance who is
  // still actively typing vs. who left the dialog open. We read
  // `lastActivityAt` rather than `lastSeenAt` because the heartbeat
  // keeps `lastSeenAt` fresh as long as the dialog is open, but only
  // a real interaction bumps `lastActivityAt` — the exact distinction
  // the idle treatment is meant to surface. Stale snapshots from
  // before the upgrade only carry `lastSeenAt`, so we fall back to
  // it; on those snapshots the editor will simply never appear idle
  // (the conservative outcome).
  const isEditorIdle = useCallback(
    (editor: SharedViewPresenceEditor | null | undefined): boolean => {
      if (!editor) return false;
      const ref = editor.lastActivityAt ?? editor.lastSeenAt;
      if (!ref) return false;
      const t = new Date(ref).getTime();
      if (!Number.isFinite(t)) return false;
      return Date.now() - t > PRESENCE_IDLE_AFTER_MS;
    },
    [],
  );

  // Poll interval mirrors the events query: a tight 60s when SSE isn't
  // confirmed live, a much looser 10 minutes once the push channel is
  // proven up so we don't hammer the API for a feature that only
  // matters during the few seconds a Save dialog is open.
  const presenceQuery = useQuery<{
    rows: Array<{ viewName: string; editors: SharedViewPresenceEditor[] }>;
  }>({
    queryKey: ["public-api-webhooks-shared-view-presence", userIdForMigration],
    queryFn: () =>
      jsonFetch<{
        rows: Array<{ viewName: string; editors: SharedViewPresenceEditor[] }>;
      }>("/public-api/webhooks/saved-views/presence"),
    enabled: userIdForMigration != null,
    refetchOnWindowFocus: true,
    // Read the latest SSE-connected flag through the ref so this hook
    // doesn't need a circular state dep on useSavedViewEvents.
    refetchInterval: () => (sseConnectedRef.current ? 600_000 : 60_000),
    staleTime: 30_000,
  });

  useEffect(() => {
    const data = presenceQuery.data;
    if (!data) return;
    // Replace the local snapshot wholesale — the GET returns the
    // authoritative current presence for the org, so any view name
    // not in the response no longer has anyone editing.
    const next = new Map<string, SharedViewPresenceEditor[]>();
    for (const row of data.rows ?? []) {
      const name = String(row?.viewName ?? "");
      if (!name) continue;
      const editors = Array.isArray(row.editors) ? row.editors : [];
      if (editors.length > 0) next.set(name, editors);
    }
    setSharedViewPresence(next);
  }, [presenceQuery.data]);

  // (Reconnect-invalidate is owned by useSavedViewEvents; on the SSE
  // `ready` event it invalidates the presence query directly, which
  // keeps the realtime pipeline single-sourced.)

  return {
    sharedViewPresence,
    setSharedViewPresence,
    presenceClockTick,
    formatEditingFor,
    isEditorIdle,
    PRESENCE_IDLE_AFTER_MS,
  };
}
