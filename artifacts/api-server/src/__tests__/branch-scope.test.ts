import { describe, it, expect } from "vitest";
import type { Request } from "express";
import {
  resolveRequestBranchScope,
  branchFilterRaw,
  isAllBranches,
  branchScopeRawClause,
  branchScopeSql,
  isBranchAllowed,
  type BranchScope,
} from "../lib/branch-scope";

function fakeReq(opts: {
  user?: any;
  allowedBranchIds?: BranchScope;
} = {}): Request {
  const r: any = { headers: {} };
  if (opts.user !== undefined) r.user = opts.user;
  if ("allowedBranchIds" in opts) r.allowedBranchIds = opts.allowedBranchIds;
  return r as Request;
}

describe("resolveRequestBranchScope", () => {
  it("returns [] for unauthenticated request", () => {
    expect(resolveRequestBranchScope(fakeReq())).toEqual([]);
  });

  it("returns null (all branches) for org_admin regardless of branchId", () => {
    expect(resolveRequestBranchScope(fakeReq({ user: { role: "org_admin", branchId: 5 } }))).toBeNull();
  });

  it("returns null (all branches) for super_admin", () => {
    expect(resolveRequestBranchScope(fakeReq({ user: { role: "super_admin", branchId: null } }))).toBeNull();
  });

  it("uses req.allowedBranchIds when explicitly null (org-admin via middleware)", () => {
    expect(
      resolveRequestBranchScope(fakeReq({ user: { role: "doctor", branchId: 1 }, allowedBranchIds: null })),
    ).toBeNull();
  });

  it("uses req.allowedBranchIds array when provided", () => {
    expect(
      resolveRequestBranchScope(fakeReq({ user: { role: "doctor", branchId: 1 }, allowedBranchIds: [3, 4] })),
    ).toEqual([3, 4]);
  });

  it("falls back to JWT branchId when middleware did not populate scope", () => {
    expect(resolveRequestBranchScope(fakeReq({ user: { role: "doctor", branchId: 7 } }))).toEqual([7]);
  });

  it("returns [] when non-admin has no branchId and no scope (deny-all)", () => {
    expect(resolveRequestBranchScope(fakeReq({ user: { role: "doctor", branchId: null } }))).toEqual([]);
  });

  it("returns [] when allowedBranchIds is an empty array (no allowed branches)", () => {
    expect(
      resolveRequestBranchScope(fakeReq({ user: { role: "doctor", branchId: 9 }, allowedBranchIds: [] })),
    ).toEqual([]);
  });
});

describe("branchFilterRaw", () => {
  it("returns 1=1 for org_admin (no params, same offset)", () => {
    const out = branchFilterRaw(fakeReq({ user: { role: "org_admin" } }), "v", 5);
    expect(out).toEqual({ clause: "1=1", params: [], nextParam: 5 });
  });

  it("returns FALSE for user with no allowed branches", () => {
    const out = branchFilterRaw(fakeReq({ user: { role: "doctor", branchId: null } }), "v", 1);
    expect(out).toEqual({ clause: "FALSE", params: [], nextParam: 1 });
  });

  it("emits ANY clause with single branch fallback from JWT", () => {
    const out = branchFilterRaw(fakeReq({ user: { role: "doctor", branchId: 11 } }), "v", 1);
    expect(out.clause).toBe("v.branch_id = ANY($1::int[])");
    expect(out.params).toEqual([[11]]);
    expect(out.nextParam).toBe(2);
  });

  it("respects custom column name and param offset", () => {
    const out = branchFilterRaw(
      fakeReq({ user: { role: "doctor", branchId: 1 }, allowedBranchIds: [2, 3] }),
      "p",
      4,
      "registration_branch_id",
    );
    expect(out.clause).toBe("p.registration_branch_id = ANY($4::int[])");
    expect(out.params).toEqual([[2, 3]]);
    expect(out.nextParam).toBe(5);
  });

  it("works without alias", () => {
    const out = branchFilterRaw(
      fakeReq({ user: { role: "doctor", branchId: 1 }, allowedBranchIds: [9] }),
      "",
      1,
    );
    expect(out.clause).toBe("branch_id = ANY($1::int[])");
  });
});

describe("isAllBranches", () => {
  it("true only for null", () => {
    expect(isAllBranches(null)).toBe(true);
    expect(isAllBranches([])).toBe(false);
    expect(isAllBranches([1])).toBe(false);
  });
});

describe("branchScopeRawClause", () => {
  it("TRUE for null scope", () => {
    expect(branchScopeRawClause(null)).toBe("TRUE");
  });
  it("FALSE for empty scope", () => {
    expect(branchScopeRawClause([])).toBe("FALSE");
  });
  it("FALSE when only non-numeric values present", () => {
    expect(branchScopeRawClause([NaN as any])).toBe("FALSE");
  });
  it("emits ANY array literal with custom column", () => {
    expect(branchScopeRawClause([3, 7], "v.branch_id")).toBe("v.branch_id = ANY(ARRAY[3,7]::int[])");
  });
});

describe("branchScopeSql", () => {
  it("returns undefined for null scope (org/super admin)", () => {
    expect(branchScopeSql(null, "cs.branch_id")).toBeUndefined();
  });

  it("returns a FALSE SQL fragment for empty scope (deny-all)", () => {
    // Critical contract: callers that wrap this in `(col IS NULL OR <base>)`
    // must short-circuit on empty scope BEFORE applying the wrapper, otherwise
    // a deny-all user could see rows with NULL branch_id. Document that the
    // raw fragment for [] is FALSE so reviewers can spot wrapper misuse.
    const frag = branchScopeSql([], "cs.branch_id") as any;
    expect(frag).toBeDefined();
    // Drizzle SQL fragments expose .queryChunks; assert the rendered form
    // contains FALSE and nothing referring to the column.
    const rendered = JSON.stringify(frag);
    expect(rendered).toMatch(/FALSE/);
    expect(rendered).not.toMatch(/cs\.branch_id/);
  });

  it("returns a column-bound clause for a non-empty scope", () => {
    const frag = branchScopeSql([3, 7], "cs.branch_id") as any;
    expect(frag).toBeDefined();
    const rendered = JSON.stringify(frag);
    expect(rendered).toMatch(/cs\.branch_id/);
  });
});

describe("isBranchAllowed", () => {
  it("null scope allows any branchId, including null", () => {
    expect(isBranchAllowed(null, 1)).toBe(true);
    expect(isBranchAllowed(null, null)).toBe(true);
  });
  it("non-null scope rejects null branchId", () => {
    expect(isBranchAllowed([1, 2], null)).toBe(false);
    expect(isBranchAllowed([], null)).toBe(false);
  });
  it("returns true only when branchId is in scope", () => {
    expect(isBranchAllowed([1, 2], 2)).toBe(true);
    expect(isBranchAllowed([1, 2], 3)).toBe(false);
  });
});
