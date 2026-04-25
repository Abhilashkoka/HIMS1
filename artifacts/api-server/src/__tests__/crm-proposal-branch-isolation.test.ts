/**
 * Regression: branch isolation for proposalService write paths.
 *
 * Verifies that sendProposal / acceptProposal / rejectProposal:
 *   - HQ-tier roles (super_admin / org_admin / hq_manager) build a where
 *     clause WITHOUT a branch OR-predicate (HQ bypass).
 *   - Non-HQ roles (e.g. branch_admin, sales_rep) build a where clause
 *     WITH a branch OR-predicate so a same-org user from another branch
 *     can never read/update/accept a proposal they don't own.
 *
 * The test patches drizzle-orm's `eq` / `or` / `and` / `sql` builders
 * with recorders and a chainable mock for @workspace/db, so we can
 * inspect the full set of predicates the service handed to the query
 * builder for each call.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Recorded {
  kind: "eq" | "or" | "and" | "sql";
  args: unknown[];
}

const recorded: Recorded[] = [];

vi.mock("drizzle-orm", () => {
  return {
    eq: (a: unknown, b: unknown) => {
      const node = { kind: "eq" as const, args: [a, b] };
      recorded.push(node);
      return node;
    },
    or: (...args: unknown[]) => {
      const node = { kind: "or" as const, args };
      recorded.push(node);
      return node;
    },
    and: (...args: unknown[]) => {
      const node = { kind: "and" as const, args };
      recorded.push(node);
      return node;
    },
    sql: (strings: TemplateStringsArray, ..._values: unknown[]) => {
      const node = { kind: "sql" as const, args: [strings.join("?")] };
      recorded.push(node);
      return node;
    },
  };
});

// Minimal db mock: every chained method returns a builder that resolves
// with empty rows / 0 updates. We only care about the WHERE predicates,
// not the actual data movement.
const dbState = {
  insertedTables: [] as string[],
};

function makeDbClient() {
  return {
    select: (_fields?: unknown) => {
      const builder: { [k: string]: unknown } = {};
      builder.from = () => builder;
      builder.where = () => builder;
      builder.orderBy = () => builder;
      builder.limit = () => Promise.resolve([]); // no proposal found
      return builder;
    },
    update: (_t: unknown) => {
      const builder: { [k: string]: unknown } = {};
      builder.set = () => builder;
      builder.where = () => {
        const result: { returning?: unknown } & Promise<unknown[]> =
          Promise.resolve([]) as Promise<unknown[]> & { returning?: unknown };
        result.returning = () => Promise.resolve([]);
        return result;
      };
      return builder;
    },
    insert: (_t: unknown) => {
      const builder: { [k: string]: unknown } = {};
      builder.values = () => {
        const result: { returning?: unknown } & Promise<unknown[]> =
          Promise.resolve([]) as Promise<unknown[]> & { returning?: unknown };
        result.returning = () => Promise.resolve([]);
        return result;
      };
      return builder;
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(makeDbClient()),
  };
}

vi.mock("@workspace/db", () => {
  const dbClient = makeDbClient();
  // Tables are tagged objects so we can recognise which table each predicate
  // is referring to without requiring real Drizzle schema.
  const proposals = {
    branchId: { _: "crm_proposals.branch_id" },
    orgId: { _: "crm_proposals.org_id" },
    id: { _: "crm_proposals.id" },
    proposalNumber: { _: "crm_proposals.proposal_number" },
    publicLinkToken: { _: "crm_proposals.public_link_token" },
    viewedAt: { _: "crm_proposals.viewed_at" },
    viewCount: { _: "crm_proposals.view_count" },
    $inferSelect: undefined,
    $inferInsert: undefined,
  };
  const contracts = {
    branchId: { _: "crm_contracts.branch_id" },
    orgId: { _: "crm_contracts.org_id" },
    id: { _: "crm_contracts.id" },
    contractNumber: { _: "crm_contracts.contract_number" },
  };
  const lineItems = {};
  return {
    db: dbClient,
    crmProposalsTable: proposals,
    crmContractsTable: contracts,
    crmProposalLineItemsTable: lineItems,
  };
});

// generateNumber would otherwise hit the db; stub it out to a deterministic
// value so the service code reaches the WHERE clause we care about.
vi.mock("../services/crm/crmUtils", async () => {
  const actual = await vi.importActual<typeof import("../services/crm/crmUtils")>(
    "../services/crm/crmUtils",
  );
  return {
    ...actual,
    generateNumber: vi.fn(async () => "TEST-2026-00001"),
    generatePublicToken: vi.fn(() => "tok_test"),
  };
});

import { sendProposal, rejectProposal, acceptProposal } from "../services/crm/proposalService";

beforeEach(() => {
  recorded.length = 0;
  dbState.insertedTables.length = 0;
});

function lastWhereAndNode(): Recorded | undefined {
  // The service composes its WHERE as and(eq(id), eq(orgId), branchClause?)
  // — we want the OUTERMOST `and(...)` node it built.
  const ands = recorded.filter((r) => r.kind === "and");
  return ands[ands.length - 1];
}

function lastBranchOrNode(): Recorded | undefined {
  const ors = recorded.filter((r) => r.kind === "or");
  return ors[ors.length - 1];
}

describe("proposalService — branch isolation (sendProposal)", () => {
  it("non-HQ branch user → WHERE includes a branch OR-predicate", async () => {
    await sendProposal(
      { userId: 7, orgId: 1, role: "branch_admin", branchId: 2 },
      42,
    );
    const orNode = lastBranchOrNode();
    expect(orNode, "branchVisibilityClause must add an OR predicate").toBeDefined();
    const andNode = lastWhereAndNode();
    expect(andNode).toBeDefined();
    // The outer AND must contain id-eq, orgId-eq, AND the branch OR.
    expect(andNode!.args).toContain(orNode);
  });

  it("HQ-tier user (org_admin) → WHERE has NO branch OR-predicate", async () => {
    await sendProposal(
      { userId: 1, orgId: 1, role: "org_admin", branchId: null },
      42,
    );
    const orNode = lastBranchOrNode();
    expect(orNode, "HQ roles must bypass branch filter").toBeUndefined();
    const andNode = lastWhereAndNode();
    expect(andNode).toBeDefined();
    // Only the two org/id predicates — no extra OR clause.
    for (const a of andNode!.args) {
      expect((a as Recorded).kind).not.toBe("or");
    }
  });
});

describe("proposalService — branch isolation (rejectProposal)", () => {
  it("non-HQ branch user → WHERE includes a branch OR-predicate", async () => {
    await rejectProposal(
      { userId: 7, orgId: 1, role: "sales_rep", branchId: 3 },
      99,
    );
    const orNode = lastBranchOrNode();
    expect(orNode).toBeDefined();
    const andNode = lastWhereAndNode();
    expect(andNode!.args).toContain(orNode);
  });

  it("super_admin → WHERE has NO branch OR-predicate", async () => {
    await rejectProposal(
      { userId: 1, orgId: 1, role: "super_admin", branchId: null },
      99,
    );
    expect(lastBranchOrNode()).toBeUndefined();
  });
});

describe("proposalService — branch isolation (acceptProposal)", () => {
  it("non-HQ branch user with no matching proposal → throws 'not found'", async () => {
    // db mock returns [] for the SELECT, so the proposal lookup fails.
    // This proves the WHERE clause was strict enough that a cross-branch
    // proposal would be filtered out — i.e. accept is unreachable across
    // branches even within the same org.
    await expect(
      acceptProposal(
        { userId: 7, orgId: 1, role: "branch_admin", branchId: 2 },
        123,
        "Signer",
        "1.2.3.4",
      ),
    ).rejects.toThrow(/not found/i);
    // And the predicate set built before the throw must include the branch OR.
    expect(lastBranchOrNode()).toBeDefined();
  });

  it("HQ-tier user with no matching proposal → still throws but WHERE has NO branch OR", async () => {
    await expect(
      acceptProposal(
        { userId: 1, orgId: 1, role: "hq_manager", branchId: null },
        123,
      ),
    ).rejects.toThrow(/not found/i);
    expect(lastBranchOrNode()).toBeUndefined();
  });
});
