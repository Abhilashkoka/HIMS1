/**
 * Server-side mirror of `formatRejectedNotice` from
 * `artifacts/hims/src/lib/physio-portal-offline.ts` (Task #1199).
 *
 * The patient portal already shows an in-page notice when a queued
 * submission was dropped because the physio re-published the HEP
 * (Task #1144). When the server itself catches the same situation
 * (a queued POST replays with a stale `hepVersion`), we send the
 * patient an out-of-band email so a patient who never reopens the
 * link still hears about it. The email body must read identically
 * to the in-page notice — same "Your update for {day} couldn't be
 * saved." opener, same "Your physio updated your programme" reason
 * — so the patient sees one consistent story across both surfaces.
 *
 * Kept colocated with the dispatcher rather than imported from the
 * frontend artifact because workspace packages cannot import from
 * each other.
 */

export interface RejectedSubmission {
  logDate: string;
  code?: string;
}

/** Patient-language explanation for known server reason codes. */
function describeRejectionCode(code: string | undefined): string | null {
  switch (code) {
    case "HEP_VERSION_STALE":
      return "Your physio updated your programme — please log today against the new version.";
    case "HEP_NOT_ACTIVE":
      return "Your physio has paused this programme.";
    case "INVALID_HEP_TOKEN":
      return "Your programme link has expired or been replaced — please ask your physio for a new one.";
    case "INVALID_BODY":
    case "PORTAL_LOG_INVALID":
      return "Some of the values didn't pass the server's checks — please re-enter today's update.";
    default:
      return null;
  }
}

/**
 * Render `YYYY-MM-DD` as "today" / "yesterday" / "Mon 4 May" — same
 * shape as the frontend helper so the wording is byte-identical
 * across surfaces. Falls back to the raw string if the input isn't
 * a parseable date so we never ship a blank notice.
 */
export function formatRejectedDate(logDate: string, today: Date = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(logDate);
  if (!m) return logDate;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== y ||
    dt.getMonth() !== mo - 1 ||
    dt.getDate() !== d
  ) {
    return logDate;
  }
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  if (logDate === todayKey) return "today";
  const yest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const yestKey = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, "0")}-${String(yest.getDate()).padStart(2, "0")}`;
  if (logDate === yestKey) return "yesterday";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(dt);
  } catch {
    return logDate;
  }
}

/**
 * Build one notice line per rejected submission, mirroring the
 * frontend `formatRejectedNotice`. Each line names the affected day
 * so a patient who logged across several offline days still knows
 * which one they need to re-enter.
 */
export function formatRejectedNotice(
  rejected: RejectedSubmission[],
  today: Date = new Date(),
): string[] {
  return rejected.map((r) => {
    const dateStr = formatRejectedDate(r.logDate, today);
    const reason = describeRejectionCode(r.code);
    const head = `Your update for ${dateStr} couldn't be saved.`;
    return reason ? `${head} ${reason}` : `${head} Please log it again.`;
  });
}

/**
 * Convenience wrapper for the most common server-side case: a single
 * stale-HEP rejection arriving on a public log POST. Returns the one
 * notice line (with the `HEP_VERSION_STALE` phrasing baked in) that
 * the dispatcher will render as the email's `detail` paragraph.
 */
export function formatRejectedNoticeForStaleHep(
  logDate: string,
  today: Date = new Date(),
): string {
  return formatRejectedNotice([{ logDate, code: "HEP_VERSION_STALE" }], today)[0]!;
}
