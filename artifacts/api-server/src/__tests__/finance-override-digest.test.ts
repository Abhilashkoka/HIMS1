import { describe, it, expect } from "vitest";
import { renderBranchDigest } from "../services/finance-override-digest";

const branch = { id: 7, name: "Whitefield Hospital", code: "WHT", org_id: 1 };

const stats = {
  totalOverrides: 5,
  totalAmount: 124500.5,
  byUser: [
    { user_id: 1, user_name: "Alice", override_count: 3, total_amount: 80000 },
    { user_id: 2, user_name: "Bob", override_count: 2, total_amount: 44500.5 },
  ],
  windowFrom: new Date("2026-04-13T00:00:00Z"),
  windowTo: new Date("2026-04-20T00:00:00Z"),
};

describe("renderBranchDigest", () => {
  it("subject mentions branch and override count", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.subject).toContain("Whitefield Hospital");
    expect(r.subject).toContain("5");
    expect(r.subject).toContain("override");
  });

  it("text body lists totals and top approvers", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.text).toContain("Total overrides:");
    expect(r.text).toContain("Total invoice value:");
    expect(r.text).toContain("Alice");
    expect(r.text).toContain("Bob");
    expect(r.text).toContain("Open the filtered approvals view:");
  });

  it("html body contains a deep link with the branch filter", () => {
    const r = renderBranchDigest(branch, stats);
    expect(r.html).toContain("branch_id=7");
    expect(r.html).toContain("match_overridden=true");
    expect(r.html).toContain("from_date=2026-04-13");
    // to_date is inclusive — subtract 1ms then format as YYYY-MM-DD
    expect(r.html).toContain("to_date=2026-04-19");
  });

  it("singularises subject when only one override", () => {
    const r = renderBranchDigest(branch, {
      ...stats,
      totalOverrides: 1,
      byUser: [stats.byUser[0]!],
    });
    expect(r.subject).toMatch(/1 three-way-match override this week/);
  });

  it("renders an empty state when there are no overrides", () => {
    const r = renderBranchDigest(branch, {
      ...stats,
      totalOverrides: 0,
      totalAmount: 0,
      byUser: [],
    });
    expect(r.html).toContain("(no overrides this week)");
    expect(r.text).toContain("(none)");
  });
});
