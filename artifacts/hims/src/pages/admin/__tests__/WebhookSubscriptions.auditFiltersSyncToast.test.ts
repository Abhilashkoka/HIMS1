import { describe, it, expect } from "vitest";

import {
  buildAuditFiltersSyncToast,
  isOwnAuditFiltersSyncEcho,
} from "../WebhookSubscriptions";

// Task #1436 — covers the two pure pieces that back the cross-device
// audit-filter sync toast (Task #532) inside WebhookSubscriptions.tsx:
//   - buildAuditFiltersSyncToast: the receiving tab's toast wording —
//     names the writer's device ("Synced from your Chrome on Mac.") and
//     falls back to a generic "another device" hint when the writer's
//     UA wasn't parseable. The page calls this from the SSE
//     `audit_history_filters_changed` handler (applyIncoming).
//   - isOwnAuditFiltersSyncEcho: the clientId dedupe that drops the
//     echo of the tab's OWN change so it never re-toasts / stomps its
//     own (possibly newer) local state.
//
// These are extracted + unit-tested in isolation rather than mounting
// the 22k-line page, matching the rest of this file's satellite tests
// (see the rescueShapeEmpty / deliveryAlertThresholdChip suites).

describe("buildAuditFiltersSyncToast — names the writing device", () => {
  it("names the device on an updated echo with a parsed label", () => {
    expect(
      buildAuditFiltersSyncToast({
        action: "updated",
        deviceLabel: "Chrome on Mac",
      }),
    ).toEqual({
      title: "Audit filters updated",
      description: "Synced from your Chrome on Mac.",
    });
  });

  it("names the device on a deleted echo with a parsed label", () => {
    expect(
      buildAuditFiltersSyncToast({
        action: "deleted",
        deviceLabel: "Safari on iPad",
      }),
    ).toEqual({
      title: "Audit filters cleared",
      description: "Synced from your Safari on iPad.",
    });
  });

  it("falls back to 'another device' when the device label is null", () => {
    expect(
      buildAuditFiltersSyncToast({ action: "updated", deviceLabel: null }),
    ).toEqual({
      title: "Audit filters updated",
      description: "Synced from another device.",
    });
  });

  it("falls back to 'another device' when the device label is empty", () => {
    expect(
      buildAuditFiltersSyncToast({ action: "deleted", deviceLabel: "" }),
    ).toEqual({
      title: "Audit filters cleared",
      description: "Synced from another device.",
    });
  });
});

describe("isOwnAuditFiltersSyncEcho — clientId self-echo dedupe", () => {
  it("treats a matching clientId as the tab's own echo (drop it)", () => {
    expect(isOwnAuditFiltersSyncEcho("tab-A", "tab-A")).toBe(true);
  });

  it("treats a peer tab's different clientId as a genuine change", () => {
    expect(isOwnAuditFiltersSyncEcho("tab-B", "tab-A")).toBe(false);
  });

  it("never drops an echo with a missing incoming clientId", () => {
    expect(isOwnAuditFiltersSyncEcho(null, "tab-A")).toBe(false);
    expect(isOwnAuditFiltersSyncEcho(undefined, "tab-A")).toBe(false);
    expect(isOwnAuditFiltersSyncEcho("", "tab-A")).toBe(false);
  });

  it("never drops an echo when this tab has no local clientId yet", () => {
    expect(isOwnAuditFiltersSyncEcho("tab-A", null)).toBe(false);
    expect(isOwnAuditFiltersSyncEcho("tab-A", undefined)).toBe(false);
  });

  it("does not collapse two empty clientIds into a self-match", () => {
    // Both blank must NOT be treated as 'same tab' — a legacy writer
    // that never tagged its request shouldn't silently suppress the
    // toast on an untagged listener.
    expect(isOwnAuditFiltersSyncEcho("", "")).toBe(false);
  });
});
