import { describe, it, expect } from "vitest";
import {
  formatBytes,
  tooLargeReplayLabel,
  tooLargeReplayNote,
} from "../WebhookSubscriptions";

/**
 * Task #832 — the delivery drawer's "payload-size note" must show the
 * RIGHT numbers when an outbound body was too large to replay.
 *
 * `tooLargeReplayLabel` / `tooLargeReplayNote` are the exact functions
 * the drawer renders (text-detail-headers-note) for an over-cap,
 * non-replayable delivery. They compose the actual recorded size
 * (`requestBodyBytes`, from the server `request_body_bytes` column) and
 * the configured cap (`requestBodyMaxBytes`, from /retention-stats)
 * into the "(87 KB, cap 64 KB)" suffix. These tests pin that the
 * suffix carries both numbers, in the right order, and degrades
 * gracefully when either half is missing (legacy rows / stats not yet
 * loaded) — so the note can never silently show a wrong or stale size.
 */

const CAP_64KB = 64 * 1024; // matches DEFAULT_WEBHOOK_REQUEST_BODY_MAX_BYTES
const SIZE_87KB = 90_000; // ~87.9 KB — the canonical over-cap example

describe("Task #832: drawer payload-size note shows the correct size + cap", () => {
  it("formatBytes renders 1024-based, human-friendly units", () => {
    expect(formatBytes(SIZE_87KB)).toBe("87.9 KB");
    expect(formatBytes(CAP_64KB)).toBe("64.0 KB");
    expect(formatBytes(512)).toBe("512 B");
    // Null / zero / negative collapse to "0 B" rather than "NaN ..."
    expect(formatBytes(null)).toBe("0 B");
    expect(formatBytes(0)).toBe("0 B");
  });

  it("headline label embeds BOTH the recorded size and the configured cap", () => {
    const label = tooLargeReplayLabel({ requestBodyBytes: SIZE_87KB }, CAP_64KB);
    expect(label).toContain("Body too large to replay");
    // The size comes first, the cap second — exactly the "(87.9 KB, cap 64.0 KB)" shape.
    expect(label).toContain("(87.9 KB, cap 64.0 KB)");
    expect(label.indexOf("87.9 KB")).toBeLessThan(label.indexOf("cap 64.0 KB"));
  });

  it("attempt-row note embeds BOTH the recorded size and the configured cap", () => {
    const note = tooLargeReplayNote(
      { requestBodyBytes: SIZE_87KB, requestBodyTooLarge: true },
      CAP_64KB,
    );
    expect(note).toContain("Body too large to replay");
    expect(note).toContain("(87.9 KB, cap 64.0 KB)");
    expect(note).toContain("cannot be replayed");
  });

  it("falls back to cap-only when the row never recorded a byte count (legacy)", () => {
    const label = tooLargeReplayLabel({ requestBodyBytes: null }, CAP_64KB);
    expect(label).toContain("(cap 64.0 KB)");
    // No stray size half — the cap value isn't preceded by a "size, " segment.
    expect(label).not.toMatch(/\d[\d.]* [KMGT]?B, cap/);
  });

  it("falls back to size-only when the retention-stats cap hasn't loaded yet", () => {
    const label = tooLargeReplayLabel({ requestBodyBytes: SIZE_87KB }, undefined);
    expect(label).toContain("(87.9 KB)");
    // No "cap <number>" comparison is shown when the cap is unknown.
    expect(label).not.toMatch(/cap \d/);
  });

  it("omits the suffix entirely when neither size nor cap is known", () => {
    const label = tooLargeReplayLabel({ requestBodyBytes: null }, null);
    expect(label).toBe(
      "Body too large to replay — outbound body exceeded the configured size cap and was not stored.",
    );
    expect(label).not.toContain("(");
  });

  it("the note distinguishes capped-body deliveries from generic non-replayable ones", () => {
    // requestBodyTooLarge=false → generic "capped or never sent" message,
    // NOT the size/cap note (so we never imply an over-cap size that
    // didn't happen).
    const generic = tooLargeReplayNote(
      { requestBodyBytes: null, requestBodyTooLarge: false },
      CAP_64KB,
    );
    expect(generic).not.toContain("cap 64 KB");
    expect(generic).toContain("cannot be replayed");
  });
});
