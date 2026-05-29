/**
 * Shared formatters for the live "Available in MM:SS" recompute lockout
 * countdown. Two callers today:
 *
 *   - The bulk health-score recompute admin card on /crm/reports
 *     (Task #656 — `HealthRecomputeAdminCard`).
 *   - The per-account "Refresh" button on the Account 360 customer-health
 *     slot (Task #705 — `HealthSlot`).
 *
 * Keeping them in one module so both surfaces format the cooldown
 * identically — admins clicking between /crm/reports and an Account 360
 * page (or the Customer Health table) see the same "Available in 02:34"
 * copy instead of two competing dialects.
 */

/**
 * MM:SS (or H:MM:SS for >= 1h) live countdown clock. Two-digit padding
 * keeps the layout from reflowing as the clock ticks. Clamps negative
 * deltas to "00:00" so a clock that just expired never flashes a
 * negative value before the parent disables the timer.
 */
export function formatCountdownClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Toast-friendly retry copy for the 429 path: combines the live
 * countdown with the wall-clock retry time. Returns "" for malformed
 * input so the caller can drop the segment cleanly.
 */
export function formatRetryAfterCopy(nextAvailableAtIso: string): string {
  const target = new Date(nextAvailableAtIso);
  const targetMs = target.getTime();
  if (!Number.isFinite(targetMs)) return "";
  const wallClock = target.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const remainingMs = targetMs - Date.now();
  if (remainingMs <= 0) {
    return `You can try again now (cooldown ended at ${wallClock}).`;
  }
  return `Try again in ${formatCountdownClock(remainingMs)} (at ${wallClock}).`;
}
