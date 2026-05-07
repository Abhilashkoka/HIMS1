/**
 * Task #1229 — collapse multiple stale-HEP rejections that arrive in
 * a short window for the same patient + HEP into a single queued
 * `physio_queued_log_dropped` row.
 *
 * Background
 * ----------
 * Task #1199 dispatches one patient email per stale-HEP POST. A
 * patient who logged offline across several days will, on flush,
 * trigger one POST per dropped day — so a 4 May + 5 May + 6 May
 * queue today produces three near-identical emails. The original
 * task body's example wording was a single email naming every
 * affected day ("Your saved updates from 4 May, 5 May and 6 May
 * couldn't be carried over"), and the existing
 * `formatRejectedNotice` helper already renders a multi-day list
 * cleanly.
 *
 * Strategy
 * --------
 * Before queuing a new row we look for an *unsent* (`status =
 * 'queued'`) row of the same notification type for the same patient
 * + HEP that was created within the merge window. If one exists we
 * append the new day to its `payload.logDates`, re-render the
 * `detail` body via `formatRejectedNotice`, and UPDATE in place so
 * the dispatcher still ships exactly one email. If nothing matches
 * we fall through to the normal single-day enqueue path.
 *
 * Once the dispatcher has shipped a row (`status = 'sent'`) we no
 * longer merge into it — at that point the patient already received
 * the first email and a follow-up day legitimately deserves a
 * second message rather than a silent drop.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { recordPhysioEvent } from "./notificationTypes";
import { formatRejectedNotice } from "./rejected-log-notice";

/**
 * How long the first stale-HEP rejection waits before its email is
 * dispatched, and (equivalently) how long a follow-up rejection is
 * still considered "the same flush" and merged into the existing
 * queued row.
 *
 * The two windows are deliberately the same value: we delay the
 * dispatcher pickup of the first row by `MERGE_WINDOW_MS` so a
 * follow-up POST in the same offline-queue flush has time to merge
 * into it before the dispatcher claims and ships it. If the windows
 * diverged we'd be back to the original bug — the dispatcher could
 * send the first email while later POSTs were still in flight.
 *
 * 60 seconds comfortably covers a single offline-queue drain (which
 * fires the dropped POSTs back-to-back within a few seconds) and
 * keeps the patient's email latency well under a minute.
 */
const MERGE_WINDOW_MS = 60_000;
const MERGE_WINDOW_SECONDS = Math.floor(MERGE_WINDOW_MS / 1000);

export interface QueueOrMergeDroppedLogNoticeOpts {
  orgId: number | null;
  episodeId: number | null;
  patientId: number;
  hepId: number;
  logDate: string;
  staleHepVersion: number;
  currentHepVersion: number;
  /** Test seam — the relative date renderer needs `today` to pick
   * "today"/"yesterday"/weekday-day-month wording. */
  today?: Date;
}

export async function queueOrMergeDroppedLogNotice(
  opts: QueueOrMergeDroppedLogNoticeOpts,
): Promise<void> {
  const today = opts.today ?? new Date();
  try {
    // Find any still-queued sibling rows for the same patient + HEP
    // that were created within the merge window. We match on
    // `payload->>'hepId'` (the canonical pin set by the single-day
    // path below) so a different HEP for the same patient never gets
    // merged in by accident.
    const existing = await db.execute(sql`
      SELECT id, payload
        FROM physio_notifications_log
       WHERE notification_type = 'physio_queued_log_dropped'
         AND recipient_id = ${opts.patientId}
         AND status = 'queued'
         AND payload->>'hepId' = ${String(opts.hepId)}
         AND created_at > NOW() - (${MERGE_WINDOW_SECONDS} || ' seconds')::interval
       ORDER BY id ASC
    `);
    const rows = ((existing as { rows?: unknown[] }).rows ?? []) as Array<{
      id: number;
      payload: Record<string, unknown> | null;
    }>;

    if (rows.length > 0) {
      // Keep the oldest queued row (so the dispatcher's pickup order
      // doesn't change) and fold every later sibling — plus the new
      // day — into it. A second sibling only exists if two POSTs
      // raced past the SELECT above; we collapse them here so the
      // patient still gets exactly one email.
      const target = rows[0]!;
      const prev = (target.payload ?? {}) as Record<string, unknown>;
      const prevDates = collectLogDates(prev);

      const siblingDates = rows
        .slice(1)
        .flatMap((r) => collectLogDates(r.payload ?? {}));

      const merged = Array.from(
        new Set<string>([...prevDates, ...siblingDates, opts.logDate]),
      ).sort();

      // If the new day was already represented (re-tries of the same
      // POST) nothing changes — but we still collapse stray siblings
      // when present.
      const datesChanged = merged.length !== prevDates.length;
      const hasStraySiblings = rows.length > 1;
      if (!datesChanged && !hasStraySiblings) return;

      const lines = formatRejectedNotice(
        merged.map((d) => ({ logDate: d, code: "HEP_VERSION_STALE" as const })),
        today,
      );
      const detail = lines.join("\n");
      const newPayload: Record<string, unknown> = {
        ...prev,
        detail,
        logDates: merged,
        // Keep the legacy single-day field in sync with the first
        // affected day so older readers (and the existing single-day
        // assertions) still see a sensible value.
        logDate: merged[0],
        currentHepVersion: opts.currentHepVersion,
      };

      await db.execute(sql`
        UPDATE physio_notifications_log
           SET message = ${detail},
               payload = ${JSON.stringify(newPayload)}::jsonb,
               updated_at = NOW()
         WHERE id = ${target.id}
      `);

      if (hasStraySiblings) {
        const dropIds = rows.slice(1).map((r) => r.id);
        await db.execute(sql`
          DELETE FROM physio_notifications_log
           WHERE id = ANY(${dropIds}::int[])
             AND status = 'queued'
        `);
      }
      return;
    }

    // No mergeable row — fall through to the regular single-day
    // enqueue. We pre-render the detail line here (rather than
    // letting the dispatcher do it) so the batching path and the
    // single-day path share the exact same wording.
    const detail = formatRejectedNotice(
      [{ logDate: opts.logDate, code: "HEP_VERSION_STALE" }],
      today,
    )[0]!;
    await recordPhysioEvent("physio_queued_log_dropped", {
      orgId: opts.orgId,
      episodeId: opts.episodeId,
      recipientId: opts.patientId,
      message: detail,
      payload: {
        detail,
        logDate: opts.logDate,
        logDates: [opts.logDate],
        hepId: opts.hepId,
        staleHepVersion: opts.staleHepVersion,
        currentHepVersion: opts.currentHepVersion,
      },
      // Hold off the dispatcher for the merge window so any follow-up
      // stale-HEP POST in the same offline-queue flush has a chance
      // to merge into this row before it ships.
      enqueueDelayMs: MERGE_WINDOW_MS,
    });
  } catch (e) {
    // Audit-row failures must never break a clinical write — the
    // route already returned 409 to the patient by the time we get
    // here. Log and move on.
    // eslint-disable-next-line no-console
    console.warn("[physio/dropped-log-notice] queue/merge failed", e);
  }
}

function collectLogDates(payload: Record<string, unknown>): string[] {
  const list = payload["logDates"];
  if (Array.isArray(list)) {
    return list.filter((d): d is string => typeof d === "string");
  }
  const single = payload["logDate"];
  return typeof single === "string" ? [single] : [];
}
