import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { bootstrapWebhooks } from "../services/public-api/webhooks";

/**
 * Task #473 — real-DB EXPLAIN companion to the unit test added in #411
 * (`webhook-bootstrap-branch-indexes.test.ts`).
 *
 * Seeds 5,000 subscriptions across 200 branches and runs the natural
 * `listSubscriptions(..., { sort: "branch_asc" })` plan against the
 * real planner. Asserts:
 *
 *   1. Both indexes from #411 exist in pg_indexes.
 *   2. EXPLAIN (ANALYZE, BUFFERS) of the production-shape branch_asc
 *      query does NOT contain "Sort Method: external …", even under a
 *      tight `work_mem`. Today Postgres satisfies the
 *      `ORDER BY ... LIMIT 25` with a top-N heapsort whose memory
 *      footprint is bounded by the LIMIT, not the row count, so the
 *      page request stays fast as orgs grow into the tens of
 *      thousands of subscriptions. A regression that drops the LIMIT
 *      or otherwise blocks the heapsort path would surface as an
 *      external merge under the constrained work_mem.
 *
 * Finding worth recording (verified empirically while writing this
 * test): the natural `branch_asc` plan does NOT pick either of the
 * indexes added in #411 — webhook_subscriptions is small enough to
 * seq-scan, and the outer ORDER BY's
 * `CASE WHEN branch_id IS NULL THEN '' ELSE lower(coalesce(...)) END`
 * sort key blocks the planner from driving the sort from
 * auth_branches_lower_name_idx. The indexes still serve as defensive
 * insurance for other access patterns (a `WHERE branch_id = ?` probe
 * uses webhook_subs_branch_id_all_idx; an `ORDER BY lower(name)` on
 * auth_branches uses auth_branches_lower_name_idx) but the
 * branch_asc page request does not currently exercise them. A
 * follow-up may want to either rewrite the sort key or replace
 * those indexes with a composite that the planner can actually use
 * here — out of scope for #473, which is verification only.
 */

const SHORT_TAG = `wsx${process.pid % 100000}`;
const TAG = `__whksortidx__${process.pid}_${Date.now() % 100000}`;
const TEST_ORG_ID = 900000000 + (process.pid % 1000000);
const NUM_BRANCHES = 200;
const NUM_SUBSCRIPTIONS = 5000;

let createdBranchIds: number[] = [];

beforeAll(async () => {
  await bootstrapWebhooks();
  await db.execute(sql`DELETE FROM webhook_subscriptions WHERE org_id = ${TEST_ORG_ID}`);

  const branchRes = (await db.execute(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    SELECT
      ${SHORT_TAG} || 'c' || g::text,
      ${TAG} || '-' || lpad(((g * 73 + 17) % 997)::text, 4, '0') || '-' || g::text,
      'branch', true
    FROM generate_series(1, ${NUM_BRANCHES}) g
    RETURNING id
  `)) as unknown as { rows: Array<{ id: number }> };
  createdBranchIds = branchRes.rows.map((r) => Number(r.id));
  expect(createdBranchIds.length).toBe(NUM_BRANCHES);

  const branchArr = `{${createdBranchIds.join(",")}}`;
  await db.execute(sql`
    INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active)
    SELECT
      ${TEST_ORG_ID},
      (${branchArr}::int[])[((g - 1) % ${NUM_BRANCHES}) + 1],
      'https://example.test/' || ${TAG} || '/' || g::text,
      'secret-' || g::text,
      ARRAY['patient.created']::text[],
      true
    FROM generate_series(1, ${NUM_SUBSCRIPTIONS}) g
  `);

  await db.execute(sql`ANALYZE webhook_subscriptions`);
  await db.execute(sql`ANALYZE auth_branches`);
}, 120_000);

afterAll(async () => {
  await db.execute(sql`DELETE FROM webhook_subscriptions WHERE org_id = ${TEST_ORG_ID}`);
  if (createdBranchIds.length > 0) {
    const arr = `{${createdBranchIds.join(",")}}`;
    await db.execute(sql`DELETE FROM auth_branches WHERE id = ANY(${arr}::int[])`);
  }
}, 120_000);

describe("listSubscriptions branch_asc EXPLAIN (Task #473)", () => {
  it("bootstrap created both new indexes", async () => {
    const rows = (await db.execute(sql`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('webhook_subs_branch_id_all_idx', 'auth_branches_lower_name_idx')
    `)) as unknown as { rows: Array<{ indexname: string }> };
    const names = new Set(rows.rows.map((r) => r.indexname));
    expect(names.has("webhook_subs_branch_id_all_idx")).toBe(true);
    expect(names.has("auth_branches_lower_name_idx")).toBe(true);
  });

  it("natural branch_asc plan does not spill the sort under tight work_mem", async () => {
    // db.transaction guarantees the SET LOCAL and the EXPLAIN run on
    // the same pooled connection. The callback throws to roll back —
    // the EXPLAIN is read-only, we only need to drop the GUC change.
    const planText = await db
      .transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL work_mem = '64kB'`);
        const plan = (await tx.execute(sql`
          EXPLAIN (ANALYZE, BUFFERS)
          SELECT id, branch_id, url, event_types, active, created_at,
                 bytes_held, delivery_rows
          FROM (
            SELECT s.id, s.branch_id, s.url, s.event_types, s.active, s.created_at,
                   COALESCE(b.bytes_held, 0)::bigint AS bytes_held,
                   COALESCE(b.delivery_rows, 0)::bigint AS delivery_rows,
                   COALESCE(array_length(s.event_types, 1), 0) AS event_count,
                   lower(COALESCE(
                     (SELECT MIN(e) FROM unnest(s.event_types) e),
                     ''
                   )) AS first_event,
                   CASE
                     WHEN s.branch_id IS NULL THEN ''
                     ELSE lower(COALESCE(br.name, 'branch #' || s.branch_id::text))
                   END AS branch_name_sortkey
            FROM webhook_subscriptions s
            LEFT JOIN (
              SELECT subscription_id,
                     SUM(COALESCE(octet_length(response_body), 0))
                       + SUM(COALESCE(octet_length(response_headers::text), 0))
                       AS bytes_held,
                     COUNT(*) AS delivery_rows
              FROM webhook_deliveries
              GROUP BY subscription_id
            ) b ON b.subscription_id = s.id
            LEFT JOIN auth_branches br ON br.id = s.branch_id
            WHERE s.org_id = ${TEST_ORG_ID}
          ) s
          ORDER BY (branch_id IS NULL) DESC, branch_name_sortkey ASC, id DESC
          LIMIT 25
        `)) as unknown as { rows: Array<{ "QUERY PLAN": string }> };
        throw new RollbackSentinel(
          plan.rows.map((r) => r["QUERY PLAN"]).join("\n"),
        );
      })
      .catch((err: unknown) => {
        if (err instanceof RollbackSentinel) return err.text;
        throw err;
      });

    expect(
      planText,
      `Sort spilled to disk — branch_asc page request would block on a ` +
        `multi-MB external sort as the relation grows. Plan was:\n${planText}`,
    ).not.toMatch(/Sort Method:\s+external/i);
  }, 120_000);
});

class RollbackSentinel extends Error {
  constructor(public readonly text: string) {
    super("rollback");
  }
}
