import { describe, it, expect } from "vitest";
import {
  validateRecipients,
  MAX_EXTRA_RECIPIENTS,
} from "../services/admin-alert-digest";

/**
 * Unit coverage for `validateRecipients` — the per-entry recipient
 * validator that powers the "N saved, M skipped" feedback on the Alert
 * Digest settings tab. It must keep the good entries, drop the bad ones
 * with an explanatory reason, and never throw on odd input.
 */
describe("validateRecipients", () => {
  it("accepts, lowercases, trims, de-dupes and sorts valid emails", () => {
    const r = validateRecipients([
      "  Ops@Example.COM ",
      "finance-watch@example.com",
      "ops@example.com",
    ]);
    expect(r.accepted).toEqual([
      "finance-watch@example.com",
      "ops@example.com",
    ]);
    expect(r.dropped).toEqual([
      { value: "ops@example.com", reason: "duplicate" },
    ]);
  });

  it("flags blank entries as empty", () => {
    const r = validateRecipients(["", "   ", "good@example.com"]);
    expect(r.accepted).toEqual(["good@example.com"]);
    expect(r.dropped.map(d => d.reason)).toEqual(["empty", "empty"]);
  });

  it("flags malformed addresses without failing the whole list", () => {
    const r = validateRecipients(["oncall@", "good@example.com", "no-at"]);
    expect(r.accepted).toEqual(["good@example.com"]);
    expect(r.dropped).toEqual([
      { value: "oncall@", reason: "malformed" },
      { value: "no-at", reason: "malformed" },
    ]);
  });

  it("treats an absurdly long string as malformed", () => {
    const long = `${"a".repeat(260)}@example.com`;
    const r = validateRecipients([long]);
    expect(r.accepted).toEqual([]);
    expect(r.dropped).toEqual([{ value: long, reason: "malformed" }]);
  });

  it("caps accepted entries at MAX_EXTRA_RECIPIENTS and reports the overflow", () => {
    const many = Array.from(
      { length: MAX_EXTRA_RECIPIENTS + 3 },
      (_, i) => `user${i}@example.com`,
    );
    const r = validateRecipients(many);
    expect(r.accepted).toHaveLength(MAX_EXTRA_RECIPIENTS);
    expect(r.dropped).toHaveLength(3);
    expect(r.dropped.every(d => d.reason === "cap")).toBe(true);
  });

  it("returns empty report for non-array input", () => {
    expect(validateRecipients(undefined)).toEqual({ accepted: [], dropped: [] });
    expect(validateRecipients(null)).toEqual({ accepted: [], dropped: [] });
    expect(validateRecipients("a@b.com")).toEqual({ accepted: [], dropped: [] });
  });
});

describe("admin digest settings PATCH schema — extraRecipients", () => {
  it("accepts a malformed entry at the schema level so the service can report it", async () => {
    // The schema deliberately validates entries as plain strings; the
    // per-entry email check moved into `validateRecipients` so a single
    // bad address no longer fails the whole save.
    const { digestUpdateSchema } = await import("../routes/admin");
    const r = digestUpdateSchema.safeParse({
      extraRecipients: ["good@example.com", "oncall@"],
    });
    expect(r.success).toBe(true);
  });

  it("still rejects an over-long raw list", async () => {
    const { digestUpdateSchema } = await import("../routes/admin");
    const r = digestUpdateSchema.safeParse({
      extraRecipients: Array.from({ length: 201 }, () => "x@example.com"),
    });
    expect(r.success).toBe(false);
  });
});
