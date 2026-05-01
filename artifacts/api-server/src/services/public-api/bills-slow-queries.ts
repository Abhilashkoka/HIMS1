/**
 * Task #250: Slow `/v1/bills` query audit log.
 *
 * The admin-facing `EXPLAIN ANALYZE` route added in Task #232 is operator-
 * pull — useful for ad-hoc plan checks, but it can't tell us when a real
 * partner's `/v1/bills?from=&to=` call is quietly degrading in production.
 *
 * This service captures slow `/v1/bills` calls into a dedicated per-org
 * log so finance/ops can triage regressions proactively. Recording is
 * gated behind a per-org threshold + sampling rate so chatty partners
 * can't fill the log during a single regression. Each slow row stores:
 *
 *   - org_id / branch_id (the API key's tenant scope)
 *   - api_key_id of the caller (for fingerprinting)
 *   - filters JSONB (cancelled, category, from, to, dateField, limit, cursor)
 *   - db_time_ms (how long the SELECT itself took)
 *   - row_count (how many rows the partner pulled)
 *   - top_node_type (`Limit`, `Index Scan`, `Seq Scan`, …)
 *   - plan_summary (one-line `Limit -> Index Scan using …`)
 *   - indexes_used (TEXT[])
 *   - seq_scan (true when any node in the plan is a Seq Scan over patient_bills)
 *
 * The capture path runs `EXPLAIN (FORMAT JSON)` (without ANALYZE — the
 * actual SELECT was already executed and we don't want to double the
 * cost) on the same SQL text the route built. The query text is byte-
 * identical so the planner picks the same plan it just used.
 *
 * Config (per-org singleton row):
 *   - thresholdMs (default 250)
 *   - sampleRate  (default 1.0 — log every slow call)
 *
 * RBAC: lifecycle and listing are admin-only (`org_admin`,
 * `super_admin`, `branch_admin`). Branch-scoped admins only see rows for
 * branches in their scope (and the always-NULL "org-wide" rows that
 * came from non-branch-scoped API keys are also visible to them so a
 * regression on the root key isn't invisible to a branch-pinned admin).
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export const DEFAULT_SLOW_BILLS_THRESHOLD_MS = 250;
export const DEFAULT_SLOW_BILLS_SAMPLE_RATE = 1.0;

export async function bootstrapBillsSlowQueries(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS public_api_bills_slow_queries (
      id              BIGSERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      branch_id       INTEGER,
      api_key_id      BIGINT,
      filters         JSONB NOT NULL,
      db_time_ms      INTEGER NOT NULL,
      row_count       INTEGER NOT NULL,
      top_node_type   TEXT,
      plan_summary    TEXT NOT NULL,
      indexes_used    TEXT[] NOT NULL DEFAULT '{}',
      seq_scan        BOOLEAN NOT NULL DEFAULT false,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS public_api_bills_slow_queries_org_idx
      ON public_api_bills_slow_queries (org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS public_api_bills_slow_queries_branch_idx
      ON public_api_bills_slow_queries (org_id, branch_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS public_api_bills_slow_query_config (
      org_id        INTEGER PRIMARY KEY,
      threshold_ms  INTEGER NOT NULL,
      sample_rate   DOUBLE PRECISION NOT NULL,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by    INTEGER
    );
  `);
  bootstrapped = true;
}

export interface SlowQueryConfig {
  thresholdMs: number;
  sampleRate: number;
}

export async function getSlowQueryConfig(orgId: number): Promise<SlowQueryConfig> {
  await bootstrapBillsSlowQueries();
  const r = (await db.execute(sql`
    SELECT threshold_ms, sample_rate
    FROM public_api_bills_slow_query_config
    WHERE org_id = ${orgId}
    LIMIT 1
  `)) as unknown as { rows: Array<{ threshold_ms: number; sample_rate: number }> };
  const row = r.rows[0];
  if (!row) {
    return {
      thresholdMs: DEFAULT_SLOW_BILLS_THRESHOLD_MS,
      sampleRate: DEFAULT_SLOW_BILLS_SAMPLE_RATE,
    };
  }
  return {
    thresholdMs: Number(row.threshold_ms),
    sampleRate: Number(row.sample_rate),
  };
}

/**
 * Validate + persist new config for an org. Threshold must be a
 * non-negative integer (0 = log every call — useful for tests) and at
 * most 60_000ms (one minute) so a fat-finger doesn't silently disable
 * logging by setting a number larger than any real query. Sample rate
 * must be in [0, 1].
 */
export async function setSlowQueryConfig(
  orgId: number,
  opts: { thresholdMs: number; sampleRate: number; updatedBy?: number | null },
): Promise<SlowQueryConfig> {
  await bootstrapBillsSlowQueries();
  const t = Math.floor(Number(opts.thresholdMs));
  if (!Number.isFinite(t) || t < 0 || t > 60_000) {
    throw new Error("thresholdMs must be an integer between 0 and 60000");
  }
  const s = Number(opts.sampleRate);
  if (!Number.isFinite(s) || s < 0 || s > 1) {
    throw new Error("sampleRate must be a number between 0 and 1");
  }
  await db.execute(sql`
    INSERT INTO public_api_bills_slow_query_config
      (org_id, threshold_ms, sample_rate, updated_at, updated_by)
    VALUES (${orgId}, ${t}, ${s}, NOW(), ${opts.updatedBy ?? null})
    ON CONFLICT (org_id) DO UPDATE SET
      threshold_ms = EXCLUDED.threshold_ms,
      sample_rate  = EXCLUDED.sample_rate,
      updated_at   = NOW(),
      updated_by   = EXCLUDED.updated_by
  `);
  return { thresholdMs: t, sampleRate: s };
}

/**
 * Lightweight plan inspector. EXPLAIN (FORMAT JSON) returns either a
 * parsed array or a JSON-encoded string depending on the driver — we
 * accept both. Returns null when the shape is unrecognised so the
 * caller can skip recording rather than persisting garbage.
 */
type PlanNode = {
  "Node Type"?: string;
  "Index Name"?: string;
  "Relation Name"?: string;
  "Plans"?: PlanNode[];
};

export interface PlanSummary {
  topNodeType: string | null;
  indexesUsed: string[];
  seqScan: boolean;
  planSummary: string;
}

export function summarizeBillsPlan(raw: unknown): PlanSummary | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try { parsed = JSON.parse(raw); } catch { return null; }
  }
  const top = Array.isArray(parsed) && parsed[0] ? (parsed[0] as { Plan?: PlanNode }) : null;
  const root = top?.Plan ?? null;
  if (!root) return null;
  const indexes = new Set<string>();
  let seq = false;
  const walk = (n: PlanNode) => {
    if (typeof n["Index Name"] === "string" && n["Index Name"]) {
      indexes.add(n["Index Name"]);
    }
    if (
      n["Node Type"] === "Seq Scan" &&
      typeof n["Relation Name"] === "string" &&
      n["Relation Name"] === "patient_bills"
    ) {
      seq = true;
    }
    if (Array.isArray(n.Plans)) for (const c of n.Plans) walk(c);
  };
  walk(root);
  // Build a one-line summary by walking the leftmost child chain — that
  // mirrors how EXPLAIN's text output reads top-down. Cap depth so
  // pathological plans can't blow up the audit row.
  const chain: string[] = [];
  let cursor: PlanNode | null = root;
  for (let i = 0; i < 6 && cursor; i += 1) {
    const node = cursor["Node Type"] ?? "Unknown";
    const idx = cursor["Index Name"];
    chain.push(idx ? `${node} using ${idx}` : node);
    cursor = Array.isArray(cursor.Plans) && cursor.Plans.length > 0
      ? cursor.Plans[0]!
      : null;
  }
  return {
    topNodeType: typeof root["Node Type"] === "string" ? root["Node Type"] : null,
    indexesUsed: Array.from(indexes).sort(),
    seqScan: seq,
    planSummary: chain.join(" -> "),
  };
}

export interface RecordSlowQueryInput {
  orgId: number;
  branchId: number | null;
  apiKeyId: number | null;
  filters: Record<string, unknown>;
  dbTimeMs: number;
  rowCount: number;
  plan: PlanSummary;
}

export async function recordSlowBillsQuery(opts: RecordSlowQueryInput): Promise<void> {
  await bootstrapBillsSlowQueries();
  const indexesLit = `{${opts.plan.indexesUsed
    .map((s) => `"${s.replace(/"/g, '\\"')}"`)
    .join(",")}}`;
  await db.execute(sql`
    INSERT INTO public_api_bills_slow_queries
      (org_id, branch_id, api_key_id, filters, db_time_ms, row_count,
       top_node_type, plan_summary, indexes_used, seq_scan)
    VALUES (${opts.orgId}, ${opts.branchId}, ${opts.apiKeyId},
            ${JSON.stringify(opts.filters)}::jsonb,
            ${Math.max(0, Math.round(opts.dbTimeMs))}, ${opts.rowCount},
            ${opts.plan.topNodeType}, ${opts.plan.planSummary},
            ${indexesLit}::text[], ${opts.plan.seqScan})
  `);
}

export interface SlowQueryRow {
  id: number;
  branch_id: number | null;
  api_key_id: number | null;
  api_key_name: string | null;
  filters: Record<string, unknown>;
  db_time_ms: number;
  row_count: number;
  top_node_type: string | null;
  plan_summary: string;
  indexes_used: string[];
  seq_scan: boolean;
  created_at: string;
}

export async function listSlowBillsQueries(
  orgId: number,
  branchScope: number[] | null,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ rows: SlowQueryRow[]; total: number; limit: number; offset: number }> {
  await bootstrapBillsSlowQueries();
  const limit = Math.min(Math.max(Math.floor(Number(opts.limit) || 50), 1), 500);
  const offset = Math.max(Math.floor(Number(opts.offset) || 0), 0);
  // Branch scope: when present, the caller is a branch-scoped admin and
  // can only see rows for one of their branches. We deliberately also
  // include rows where branch_id IS NULL — those came from a non-branch-
  // scoped (org-wide) API key, and a regression on the root key
  // shouldn't be invisible to a branch admin who is the only one
  // watching the slow-call surface.
  const branchClause = branchScope === null
    ? sql``
    : branchScope.length === 0
      ? sql`AND q.branch_id IS NULL`
      : sql`AND (q.branch_id IS NULL OR q.branch_id = ANY(${`{${branchScope
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0)
          .join(",")}}`}::int[]))`;
  const countRows = (await db.execute(sql`
    SELECT COUNT(*)::int AS total
    FROM public_api_bills_slow_queries q
    WHERE q.org_id = ${orgId}
    ${branchClause}
  `)) as unknown as { rows: { total: number }[] };
  const total = Number(countRows.rows[0]?.total ?? 0);
  const rows = (await db.execute(sql`
    SELECT q.id, q.branch_id, q.api_key_id,
           k.name AS api_key_name,
           q.filters, q.db_time_ms, q.row_count,
           q.top_node_type, q.plan_summary, q.indexes_used,
           q.seq_scan, q.created_at
    FROM public_api_bills_slow_queries q
    LEFT JOIN public_api_keys k ON k.id = q.api_key_id
    WHERE q.org_id = ${orgId}
    ${branchClause}
    ORDER BY q.created_at DESC, q.id DESC
    LIMIT ${limit} OFFSET ${offset}
  `)) as unknown as { rows: SlowQueryRow[] };
  return { rows: rows.rows, total, limit, offset };
}

// Test helper: reset the latch so integration tests that drop / recreate
// the table can re-bootstrap on the next call.
export function _resetBootstrapForTests(): void {
  bootstrapped = false;
}
