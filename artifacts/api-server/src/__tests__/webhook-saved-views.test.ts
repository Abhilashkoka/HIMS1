import { describe, it, expect } from "vitest";
import { sanitizeWebhookSavedViews } from "../services/webhook-saved-views";

describe("sanitizeWebhookSavedViews (Task #297)", () => {
  it("returns [] for non-array input", () => {
    expect(sanitizeWebhookSavedViews(null)).toEqual([]);
    expect(sanitizeWebhookSavedViews({})).toEqual([]);
    expect(sanitizeWebhookSavedViews("nope")).toEqual([]);
  });

  it("trims names, drops empty/duplicate names, preserves order", () => {
    const out = sanitizeWebhookSavedViews([
      { name: "  Heavy webhooks  ", subSort: "bytes_desc", minMb: "50", minRows: "", subUrlQuery: "" },
      { name: "", subSort: null, minMb: "", minRows: "", subUrlQuery: "" },
      { name: "Heavy webhooks", subSort: "bytes_asc", minMb: "1", minRows: "", subUrlQuery: "" },
      { name: "Failing partner", subSort: null, minMb: "", minRows: "", subUrlQuery: "acme.example" },
    ]);
    expect(out.map(v => v.name)).toEqual(["Heavy webhooks", "Failing partner"]);
    expect(out[0].subSort).toBe("bytes_desc");
    expect(out[0].minMb).toBe("50");
    expect(out[1].subUrlQuery).toBe("acme.example");
  });

  it("clamps invalid sorts to null and drops negative/non-numeric thresholds", () => {
    const out = sanitizeWebhookSavedViews([
      { name: "junk", subSort: "garbage", minMb: "-5", minRows: "abc", subUrlQuery: "" },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].subSort).toBeNull();
    expect(out[0].minMb).toBe("");
    expect(out[0].minRows).toBe("");
  });

  it("drops items with overlong names (>60 chars)", () => {
    const long = "x".repeat(61);
    const out = sanitizeWebhookSavedViews([
      { name: long, subSort: null, minMb: "", minRows: "", subUrlQuery: "" },
      { name: "ok", subSort: null, minMb: "", minRows: "", subUrlQuery: "" },
    ]);
    expect(out.map(v => v.name)).toEqual(["ok"]);
  });

  it("preserves all valid sort enum values", () => {
    const sorts = [
      "bytes_desc", "bytes_asc",
      "rows_desc", "rows_asc",
      "url_asc", "url_desc",
      "branch_asc", "branch_desc",
    ] as const;
    const out = sanitizeWebhookSavedViews(
      sorts.map((s, i) => ({
        name: `view-${i}`, subSort: s, minMb: "", minRows: "", subUrlQuery: "",
      })),
    );
    expect(out.map(v => v.subSort)).toEqual(sorts);
  });
});
