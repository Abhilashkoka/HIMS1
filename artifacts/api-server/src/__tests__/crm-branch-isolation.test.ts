/**
 * CRM branch isolation — unit-level checks.
 *
 * Verifies that branchVisibilityClause produces the correct semantics for
 * the three roles we care about:
 *
 *   - HQ-tier roles (super_admin / org_admin / hq_manager) get NO branch
 *     filter at all (returns undefined → callers omit the clause).
 *
 *   - Non-HQ roles (branch_admin / sales_rep / etc) get a SQL clause that
 *     ORs together: branchId = actor.branchId, visibility ∈ ('org','shared'),
 *     assignedTo = actor.userId. This is the row-level filter every CRM
 *     read/update on branch-scoped tables composes alongside the org guard.
 *
 *   - When an actor has NO branchId AND no visibility/assignedTo columns
 *     are passed, the clause collapses to undefined (no extra restriction,
 *     org filter still applies).
 *
 * The actual SQL is opaque to us (Drizzle SQL nodes), so we assert on
 * presence/absence and on the recorded arguments via a tiny patched eq/or
 * recorder. This keeps the test deterministic and dependency-free.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";


interface Recorded {
  kind: "eq" | "or" | "in";
  args: unknown[];
}

const recorded: Recorded[] = [];

vi.mock("drizzle-orm", () => {
  return {
    eq: (a: unknown, b: unknown) => {
      const node: Recorded = { kind: "eq", args: [a, b] };
      recorded.push(node);
      return node;
    },
    or: (...args: unknown[]) => {
      const node: Recorded = { kind: "or", args };
      recorded.push(node);
      return node;
    },
    sql: (strings: TemplateStringsArray, ..._values: unknown[]) => {
      const node = { kind: "sql", raw: strings.join("?") };
      // we don't push sql because the helper doesn't return it standalone
      return node;
    },
  };
});

vi.mock("@workspace/db", () => ({}));

import { branchVisibilityClause } from "../services/crm/crmUtils";

const branchIdCol = { _: "branchId" } as never;
const visibilityCol = { _: "visibility" } as never;
const assignedToCol = { _: "assignedTo" } as never;

beforeEach(() => {
  recorded.length = 0;
});

describe("branchVisibilityClause — HQ bypass", () => {
  it("returns undefined for super_admin", () => {
    const out = branchVisibilityClause(
      { userId: 1, orgId: 1, role: "super_admin", branchId: null },
      { branchId: branchIdCol, visibility: visibilityCol, assignedTo: assignedToCol },
    );
    expect(out).toBeUndefined();
  });

  it("returns undefined for org_admin", () => {
    const out = branchVisibilityClause(
      { userId: 1, orgId: 1, role: "org_admin", branchId: null },
      { branchId: branchIdCol },
    );
    expect(out).toBeUndefined();
  });

  it("returns undefined for hq_manager", () => {
    const out = branchVisibilityClause(
      { userId: 1, orgId: 1, role: "hq_manager", branchId: null },
      { branchId: branchIdCol, visibility: visibilityCol, assignedTo: assignedToCol },
    );
    expect(out).toBeUndefined();
  });
});

describe("branchVisibilityClause — non-HQ branch user", () => {
  it("ORs branchId / visibility / assignedTo together when all columns present", () => {
    const out = branchVisibilityClause(
      { userId: 7, orgId: 1, role: "branch_admin", branchId: 2 },
      { branchId: branchIdCol, visibility: visibilityCol, assignedTo: assignedToCol },
    );
    expect(out).toBeDefined();
    const orNode = recorded.find((r) => r.kind === "or");
    expect(orNode).toBeDefined();
    // Three predicates: eq(branchId,2), sql(visibility), eq(assignedTo,7)
    expect(orNode!.args.length).toBe(3);
  });

  it("falls back to branchId-only when only branchId column is provided", () => {
    const out = branchVisibilityClause(
      { userId: 7, orgId: 1, role: "branch_admin", branchId: 2 },
      { branchId: branchIdCol },
    );
    expect(out).toBeDefined();
    const orNode = recorded.find((r) => r.kind === "or");
    expect(orNode).toBeDefined();
    expect(orNode!.args.length).toBe(1);
  });

  it("returns undefined when actor has no branchId AND no visibility/assignedTo columns", () => {
    const out = branchVisibilityClause(
      { userId: 7, orgId: 1, role: "branch_admin", branchId: null },
      { branchId: branchIdCol },
    );
    expect(out).toBeUndefined();
  });

  it("still returns a clause when actor has no branchId but visibility/assignedTo cols exist", () => {
    const out = branchVisibilityClause(
      { userId: 7, orgId: 1, role: "branch_admin", branchId: null },
      { branchId: branchIdCol, visibility: visibilityCol, assignedTo: assignedToCol },
    );
    expect(out).toBeDefined();
    const orNode = recorded.find((r) => r.kind === "or");
    expect(orNode).toBeDefined();
    // No branch eq because branchId is null; only visibility + assignedTo.
    expect(orNode!.args.length).toBe(2);
  });
});

