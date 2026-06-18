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
// Task #842: how long a sampled slow-query row is kept before the
// background purger deletes it. Per-org config (parallel to the
// threshold + sample-rate knobs). 30 days matches the webhook
// delivery-body purger's default retention window.
export const DEFAULT_SLOW_BILLS_RETENTION_DAYS = 30;
// Upper bound on the retention knob so a fat-finger can't effectively
// disable purging by setting a multi-year window. ~5 years.
export const MAX_SLOW_BILLS_RETENTION_DAYS = 1825;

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

    -- Task #843: keep the full EXPLAIN (FORMAT JSON) tree + the rendered
    -- SQL alongside the one-line summary so an admin can drill into a
    -- single regression without re-running the query. Older rows
    -- captured before this column existed stay NULL — the detail drawer
    -- renders those gracefully (no plan tree / SQL shown).
    ALTER TABLE public_api_bills_slow_queries
      ADD COLUMN IF NOT EXISTS plan_json  JSONB,
      ADD COLUMN IF NOT EXISTS sql_text   TEXT,
      ADD COLUMN IF NOT EXISTS sql_params JSONB;

    CREATE TABLE IF NOT EXISTS public_api_bills_slow_query_config (
      org_id        INTEGER PRIMARY KEY,
      threshold_ms  INTEGER NOT NULL,
      sample_rate   DOUBLE PRECISION NOT NULL,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by    INTEGER
    );
    -- Task #842: per-org retention window for the slow-query log. Added
    -- to the existing config singleton so it lives next to the other
    -- per-org knobs and a single GET/PUT can read + write all three.
    ALTER TABLE public_api_bills_slow_query_config
      ADD COLUMN IF NOT EXISTS retention_days INTEGER NOT NULL DEFAULT ${sql.raw(
        String(DEFAULT_SLOW_BILLS_RETENTION_DAYS),
      )};

    -- Task #842: singleton row that records the last purger tick so the
    -- admin UI (and any other replica) sees the same "last ran" /
    -- rows-cleared figures even after a restart. Mirrors the
    -- webhook_purge_state pattern.
    CREATE TABLE IF NOT EXISTS public_api_bills_slow_query_purge_state (
      id                 INTEGER PRIMARY KEY DEFAULT 1,
      last_purge_at      TIMESTAMPTZ,
      last_purge_cleared INTEGER NOT NULL DEFAULT 0,
      cumulative_cleared BIGINT NOT NULL DEFAULT 0,
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT public_api_bills_slow_query_purge_state_singleton CHECK (id = 1)
    );
  `);
  bootstrapped = true;
}

export interface SlowQueryConfig {
  thresholdMs: number;
  sampleRate: number;
  retentionDays: number;
}

export async function getSlowQueryConfig(orgId: number): Promise<SlowQueryConfig> {
  await bootstrapBillsSlowQueries();
  const r = (await db.execute(sql`
    SELECT threshold_ms, sample_rate, retention_days
    FROM public_api_bills_slow_query_config
    WHERE org_id = ${orgId}
    LIMIT 1
  `)) as unknown as {
    rows: Array<{ threshold_ms: number; sample_rate: number; retention_days: number }>;
  };
  const row = r.rows[0];
  if (!row) {
    return {
      thresholdMs: DEFAULT_SLOW_BILLS_THRESHOLD_MS,
      sampleRate: DEFAULT_SLOW_BILLS_SAMPLE_RATE,
      retentionDays: DEFAULT_SLOW_BILLS_RETENTION_DAYS,
    };
  }
  return {
    thresholdMs: Number(row.threshold_ms),
    sampleRate: Number(row.sample_rate),
    retentionDays: Number(row.retention_days),
  };
}

/**
 * Validate + persist new config for an org. Threshold must be a
 * non-negative integer (0 = log every call — useful for tests) and at
 * most 60_000ms (one minute) so a fat-finger doesn't silently disable
 * logging by setting a number larger than any real query. Sample rate
 * must be in [0, 1]. Retention must be a positive integer day count
 * (>= 1 — zero would purge everything immediately) capped at
 * MAX_SLOW_BILLS_RETENTION_DAYS so an absurd window can't effectively
 * disable purging.
 */
export async function setSlowQueryConfig(
  orgId: number,
  opts: {
    thresholdMs: number;
    sampleRate: number;
    retentionDays?: number;
    updatedBy?: number | null;
  },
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
  // Retention is optional in the payload — when omitted we preserve the
  // org's current value (or the default if none) so an old client that
  // only knows about threshold + sample-rate can't silently reset it.
  let retentionDays: number;
  if (opts.retentionDays === undefined || opts.retentionDays === null) {
    retentionDays = (await getSlowQueryConfig(orgId)).retentionDays;
  } else {
    const r = Math.floor(Number(opts.retentionDays));
    if (!Number.isFinite(r) || r < 1 || r > MAX_SLOW_BILLS_RETENTION_DAYS) {
      throw new Error(
        `retentionDays must be an integer between 1 and ${MAX_SLOW_BILLS_RETENTION_DAYS}`,
      );
    }
    retentionDays = r;
  }
  await db.execute(sql`
    INSERT INTO public_api_bills_slow_query_config
      (org_id, threshold_ms, sample_rate, retention_days, updated_at, updated_by)
    VALUES (${orgId}, ${t}, ${s}, ${retentionDays}, NOW(), ${opts.updatedBy ?? null})
    ON CONFLICT (org_id) DO UPDATE SET
      threshold_ms   = EXCLUDED.threshold_ms,
      sample_rate    = EXCLUDED.sample_rate,
      retention_days = EXCLUDED.retention_days,
      updated_at     = NOW(),
      updated_by     = EXCLUDED.updated_by
  `);
  return { thresholdMs: t, sampleRate: s, retentionDays };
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
  /** Raw `EXPLAIN (FORMAT JSON)` output, stored verbatim for the drill-in drawer. */
  planJson?: unknown;
  /** The rendered (parametrised) SELECT text the planner saw. */
  sqlText?: string | null;
  /** Parameter values bound to `sqlText` ($1, $2, …). */
  sqlParams?: unknown[] | null;
}

export async function recordSlowBillsQuery(opts: RecordSlowQueryInput): Promise<void> {
  await bootstrapBillsSlowQueries();
  const indexesLit = `{${opts.plan.indexesUsed
    .map((s) => `"${s.replace(/"/g, '\\"')}"`)
    .join(",")}}`;
  // EXPLAIN (FORMAT JSON) arrives as either a parsed array (pg parses
  // json columns) or a JSON-encoded string depending on the driver.
  // Store valid JSON text either way: pass strings through untouched
  // (already JSON), stringify everything else. A non-JSON string would
  // make the `::jsonb` cast fail, so guard by re-parsing first.
  let planJsonParam: string | null = null;
  if (opts.planJson !== undefined && opts.planJson !== null) {
    if (typeof opts.planJson === "string") {
      try {
        JSON.parse(opts.planJson);
        planJsonParam = opts.planJson;
      } catch {
        planJsonParam = null;
      }
    } else {
      planJsonParam = JSON.stringify(opts.planJson);
    }
  }
  const sqlParamsParam =
    opts.sqlParams === undefined || opts.sqlParams === null
      ? null
      : JSON.stringify(opts.sqlParams);
  await db.execute(sql`
    INSERT INTO public_api_bills_slow_queries
      (org_id, branch_id, api_key_id, filters, db_time_ms, row_count,
       top_node_type, plan_summary, indexes_used, seq_scan,
       plan_json, sql_text, sql_params)
    VALUES (${opts.orgId}, ${opts.branchId}, ${opts.apiKeyId},
            ${JSON.stringify(opts.filters)}::jsonb,
            ${Math.max(0, Math.round(opts.dbTimeMs))}, ${opts.rowCount},
            ${opts.plan.topNodeType}, ${opts.plan.planSummary},
            ${indexesLit}::text[], ${opts.plan.seqScan},
            ${planJsonParam}::jsonb, ${opts.sqlText ?? null},
            ${sqlParamsParam}::jsonb)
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

// ── Task #842: retention purger ──────────────────────────────────────────
//
// The slow-query log grows one row per sampled slow `/v1/bills` call and
// has no natural ceiling, so storage cost and the admin listing's scan
// cost climb forever. This purger deletes rows past each org's
// configured `retentionDays` window on a background tick, mirroring the
// webhook delivery-body purger.
//
// Config: WEBHOOK-style env overrides.
//   BILLS_SLOW_QUERY_PURGE_INTERVAL_MS — default 3_600_000 (1h); 0 disarms
//   BILLS_SLOW_QUERY_PURGE_BATCH       — default 5_000 rows per tick

export const DEFAULT_SLOW_BILLS_PURGE_INTERVAL_MS = 60 * 60 * 1000;
export const DEFAULT_SLOW_BILLS_PURGE_BATCH = 5_000;

function readPurgeIntervalMs(): number {
  const raw = process.env["BILLS_SLOW_QUERY_PURGE_INTERVAL_MS"];
  if (raw === undefined || raw === "") return DEFAULT_SLOW_BILLS_PURGE_INTERVAL_MS;
  const n = Number(raw);
  // 0 is a valid sentinel meaning "disarm"; negatives / NaN fall back.
  if (!Number.isFinite(n) || n < 0) return DEFAULT_SLOW_BILLS_PURGE_INTERVAL_MS;
  return Math.floor(n);
}

function readPurgeBatch(): number {
  const raw = process.env["BILLS_SLOW_QUERY_PURGE_BATCH"];
  if (raw === undefined || raw === "") return DEFAULT_SLOW_BILLS_PURGE_BATCH;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_SLOW_BILLS_PURGE_BATCH;
  return Math.min(Math.floor(n), 100_000);
}

/**
 * Delete slow-query rows older than each owning org's configured
 * retention window. Rows whose org has no explicit config row fall back
 * to DEFAULT_SLOW_BILLS_RETENTION_DAYS via the LEFT JOIN COALESCE.
 *
 * Batched (CTE + LIMIT) so a large backlog never locks the table for
 * too long — the scheduler chips away at it over successive ticks. Pass
 * `retentionDays` to force a single uniform window (used by tests).
 *
 * The tick is persisted to the singleton purge-state row so the admin
 * UI sees the same "last ran" / rows-cleared figures after a restart.
 */
export async function purgeOldSlowBillsQueries(
  opts: { retentionDays?: number; batch?: number } = {},
): Promise<{ cleared: number; batch: number }> {
  await bootstrapBillsSlowQueries();
  const batch = opts.batch ?? readPurgeBatch();
  // When a uniform override is given, every row uses the same cutoff;
  // otherwise each row's cutoff is derived from its org's config.
  const cutoffExpr =
    opts.retentionDays === undefined
      ? sql`NOW() - (COALESCE(c.retention_days, ${DEFAULT_SLOW_BILLS_RETENTION_DAYS}) || ' days')::interval`
      : sql`NOW() - (${Math.max(0, Math.floor(Number(opts.retentionDays)))} || ' days')::interval`;
  const r = (await db.execute(sql`
    WITH victims AS (
      SELECT q.id
      FROM public_api_bills_slow_queries q
      LEFT JOIN public_api_bills_slow_query_config c ON c.org_id = q.org_id
      WHERE q.created_at < ${cutoffExpr}
      ORDER BY q.id ASC
      LIMIT ${batch}
    )
    DELETE FROM public_api_bills_slow_queries d
    USING victims
    WHERE d.id = victims.id
    RETURNING d.id
  `)) as unknown as { rows: Array<{ id: number }>; rowCount?: number | null };
  const cleared = Number(r.rowCount ?? r.rows?.length ?? 0);
  // Persist the tick. Singleton keyed on id=1; cumulative counter is
  // incremented atomically by adding this tick's cleared count.
  await db.execute(sql`
    INSERT INTO public_api_bills_slow_query_purge_state
      (id, last_purge_at, last_purge_cleared, cumulative_cleared, updated_at)
    VALUES (1, NOW(), ${cleared}, ${cleared}, NOW())
    ON CONFLICT (id) DO UPDATE SET
      last_purge_at      = EXCLUDED.last_purge_at,
      last_purge_cleared = EXCLUDED.last_purge_cleared,
      cumulative_cleared =
        public_api_bills_slow_query_purge_state.cumulative_cleared + EXCLUDED.last_purge_cleared,
      updated_at         = EXCLUDED.updated_at
  `);
  return { cleared, batch };
}

export interface SlowQueryRetentionStats {
  retentionDays: number;
  purgeIntervalMs: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  cumulativeCleared: number;
  totalRows: number;
  bytesHeld: number;
}

/**
 * Retention-card stats for the admin page. `retentionDays` is the
 * calling org's configured window; totalRows + bytesHeld are scoped to
 * the org (and, for branch admins, to their visible rows) so the figure
 * matches the listing above it. The last-purge / cumulative figures
 * come from the global singleton — the purger runs cross-org per tick,
 * so the "last ran" timestamp is a server-wide fact (the deliveries
 * card surfaces its singleton the same way).
 */
export async function getSlowQueryRetentionStats(
  orgId: number,
  branchScope: number[] | null,
): Promise<SlowQueryRetentionStats> {
  await bootstrapBillsSlowQueries();
  const cfg = await getSlowQueryConfig(orgId);
  const branchClause =
    branchScope === null
      ? sql``
      : branchScope.length === 0
        ? sql`AND q.branch_id IS NULL`
        : sql`AND (q.branch_id IS NULL OR q.branch_id = ANY(${`{${branchScope
            .map(Number)
            .filter((n) => Number.isInteger(n) && n > 0)
            .join(",")}}`}::int[]))`;
  const agg = (await db.execute(sql`
    SELECT COUNT(*)::bigint AS total_rows,
           COALESCE(SUM(pg_column_size(q.*)), 0)::bigint AS bytes_held
    FROM public_api_bills_slow_queries q
    WHERE q.org_id = ${orgId}
    ${branchClause}
  `)) as unknown as {
    rows: Array<{ total_rows: string | number; bytes_held: string | number }>;
  };
  const state = (await db.execute(sql`
    SELECT last_purge_at, last_purge_cleared, cumulative_cleared
    FROM public_api_bills_slow_query_purge_state
    WHERE id = 1
    LIMIT 1
  `)) as unknown as {
    rows: Array<{
      last_purge_at: string | Date | null;
      last_purge_cleared: number;
      cumulative_cleared: string | number;
    }>;
  };
  const s = state.rows[0];
  const lastPurgeAt = s?.last_purge_at
    ? s.last_purge_at instanceof Date
      ? s.last_purge_at.toISOString()
      : String(s.last_purge_at)
    : null;
  return {
    retentionDays: cfg.retentionDays,
    purgeIntervalMs: readPurgeIntervalMs(),
    lastPurgeAt,
    lastPurgeCleared: Number(s?.last_purge_cleared ?? 0),
    cumulativeCleared: Number(s?.cumulative_cleared ?? 0),
    totalRows: Number(agg.rows[0]?.total_rows ?? 0),
    bytesHeld: Number(agg.rows[0]?.bytes_held ?? 0),
  };
}

let purgeTimer: ReturnType<typeof setInterval> | null = null;

export function startSlowBillsQueryPurger(intervalMs?: number): void {
  if (purgeTimer) return;
  const iv = intervalMs ?? readPurgeIntervalMs();
  if (iv <= 0) {
    console.log(
      "[PublicAPI] slow-query retention purger disarmed (BILLS_SLOW_QUERY_PURGE_INTERVAL_MS=0)",
    );
    return;
  }
  purgeTimer = setInterval(() => {
    void purgeOldSlowBillsQueries()
      .then((res) => {
        if (res.cleared > 0) {
          console.log(
            `[PublicAPI] slow-query retention purge cleared ${res.cleared} row(s)`,
          );
        }
      })
      .catch((e) =>
        console.error("[PublicAPI] slow-query retention purge error:", e),
      );
  }, iv);
  if (typeof purgeTimer.unref === "function") purgeTimer.unref();
  console.log(
    `[PublicAPI] slow-query retention purger armed (every ${iv}ms, default retention ${DEFAULT_SLOW_BILLS_RETENTION_DAYS}d)`,
  );
}

export function stopSlowBillsQueryPurger(): void {
  if (purgeTimer) {
    clearInterval(purgeTimer);
    purgeTimer = null;
  }
}

// Full detail for one slow-query row (Task #843). Extends the list shape
// with the heavy fields the drill-in drawer needs: the raw EXPLAIN
// (FORMAT JSON) tree and the rendered SQL + bound parameters. These are
// nullable because rows captured before Task #843 (or rows where the
// EXPLAIN/render step failed) never stored them.
export interface SlowQueryDetail extends SlowQueryRow {
  plan_json: unknown | null;
  sql_text: string | null;
  sql_params: unknown[] | null;
}

/**
 * Fetch one slow-query row by id, enforcing the same org + branch-scope
 * rules as `listSlowBillsQueries`. Returns null when the row doesn't
 * exist or falls outside the caller's branch scope — the route maps that
 * to a 404 so a branch admin can't probe ids belonging to other branches.
 */
export async function getSlowBillsQueryDetail(
  orgId: number,
  branchScope: number[] | null,
  id: number,
): Promise<SlowQueryDetail | null> {
  await bootstrapBillsSlowQueries();
  if (!Number.isInteger(id) || id <= 0) return null;
  const branchClause = branchScope === null
    ? sql``
    : branchScope.length === 0
      ? sql`AND q.branch_id IS NULL`
      : sql`AND (q.branch_id IS NULL OR q.branch_id = ANY(${`{${branchScope
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0)
          .join(",")}}`}::int[]))`;
  const res = (await db.execute(sql`
    SELECT q.id, q.branch_id, q.api_key_id,
           k.name AS api_key_name,
           q.filters, q.db_time_ms, q.row_count,
           q.top_node_type, q.plan_summary, q.indexes_used,
           q.seq_scan, q.created_at,
           q.plan_json, q.sql_text, q.sql_params
    FROM public_api_bills_slow_queries q
    LEFT JOIN public_api_keys k ON k.id = q.api_key_id
    WHERE q.org_id = ${orgId}
      AND q.id = ${id}
    ${branchClause}
    LIMIT 1
  `)) as unknown as { rows: SlowQueryDetail[] };
  return res.rows[0] ?? null;
}

/**
 * Aggregated "filter combo" summary for the weekly slow-query digest.
 *
 * A combo groups slow `/v1/bills` rows by the *categorical shape* of
 * their filters (which filters were set, the dateField vocabulary, and
 * whether the plan fell back to a Seq Scan) — never the literal date
 * bounds, category value, or cursor. That keeps the digest email free
 * of any tenant-specific values while still letting admins see which
 * kind of partner call is degrading.
 */
export interface SlowBillsCombo {
  /** Categorical filter shape (no raw dates / category value / cursor). */
  filterShape: Record<string, unknown>;
  /** Number of slow calls logged for this combo in the window. */
  callCount: number;
  /** Mean db_time_ms across the combo's calls (rounded). */
  avgMs: number;
  /** 95th percentile db_time_ms across the combo's calls (rounded). */
  p95Ms: number;
  /** Slowest single db_time_ms in the combo. */
  maxMs: number;
  /** Sum of db_time_ms — the combo's total DB-time footprint. */
  totalMs: number;
  /** How many of the combo's calls fell back to a patient_bills Seq Scan. */
  seqScanCount: number;
  /** One-line plan summary of the slowest call in the combo (for triage). */
  worstPlanSummary: string | null;
  /** Most recent slow call in the combo (ISO). */
  lastSeenAt: string;
}

export interface TopSlowBillsResult {
  windowDays: number;
  totals: {
    /** Total slow calls logged across all combos in the window. */
    calls: number;
    /** Total db_time_ms across all slow calls in the window. */
    dbTimeMs: number;
    /** How many of those calls fell back to a Seq Scan. */
    seqScanCalls: number;
  };
  combos: SlowBillsCombo[];
}

/**
 * Top-N slow `/v1/bills` filter combos for an org over the last `days`
 * days, ranked by total DB-time footprint (sum of db_time_ms) then p95.
 * Mirrors `getTopFilterRescueCombos` in shape so the digest service can
 * consume it the same way.
 *
 * Privacy: the GROUP BY normalises filters to categorical flags only —
 * `cancelled`, `dateField`, and presence booleans for category/from/to.
 * The literal date bounds, category value, and pagination cursor are
 * never selected, so the digest email carries no tenant-specific values.
 */
export async function getTopSlowBillsCombos(
  orgId: number,
  opts: { days?: number; limit?: number } = {},
): Promise<TopSlowBillsResult> {
  await bootstrapBillsSlowQueries();
  const days = Math.max(1, Math.min(Math.floor(opts.days ?? 7), 365));
  const limit = Math.max(1, Math.min(Math.floor(opts.limit ?? 5), 20));

  const totalsRes = (await db.execute(sql`
    SELECT COUNT(*)::int                                   AS calls,
           COALESCE(SUM(db_time_ms), 0)::bigint            AS db_time_ms,
           COUNT(*) FILTER (WHERE seq_scan)::int           AS seq_scan_calls
    FROM public_api_bills_slow_queries
    WHERE org_id = ${orgId}
      AND created_at >= NOW() - (${days} || ' days')::interval
  `)) as unknown as {
    rows: Array<{ calls: number; db_time_ms: string | number; seq_scan_calls: number }>;
  };
  const tRow = totalsRes.rows[0];
  const totals = {
    calls: Number(tRow?.calls ?? 0),
    dbTimeMs: Number(tRow?.db_time_ms ?? 0),
    seqScanCalls: Number(tRow?.seq_scan_calls ?? 0),
  };

  // Normalise each row's filters to a categorical shape, then group on
  // it. `cancelled` is a boolean flag; `dateField` is a bounded
  // vocabulary; category/from/to collapse to "set"/"none" presence so
  // we never leak the literal value or date bounds.
  const combosRes = (await db.execute(sql`
    SELECT date_field,
           cancelled,
           has_category,
           has_from,
           has_to,
           COUNT(*)::int                                          AS call_count,
           ROUND(AVG(db_time_ms))::int                            AS avg_ms,
           ROUND(
             percentile_cont(0.95) WITHIN GROUP (ORDER BY db_time_ms)
           )::int                                                 AS p95_ms,
           MAX(db_time_ms)::int                                   AS max_ms,
           COALESCE(SUM(db_time_ms), 0)::bigint                   AS total_ms,
           COUNT(*) FILTER (WHERE seq_scan)::int                  AS seq_scan_count,
           (ARRAY_AGG(plan_summary ORDER BY db_time_ms DESC))[1]  AS worst_plan_summary,
           MAX(created_at)                                        AS last_seen_at
    FROM (
      SELECT db_time_ms,
             seq_scan,
             plan_summary,
             created_at,
             COALESCE(NULLIF(filters->>'dateField', ''), '(default)') AS date_field,
             COALESCE(filters->>'cancelled', 'false')                 AS cancelled,
             (filters ? 'category'
               AND COALESCE(filters->>'category', '') <> ''
               AND filters->>'category' <> 'null')                    AS has_category,
             (filters ? 'from'
               AND COALESCE(filters->>'from', '') <> ''
               AND filters->>'from' <> 'null')                        AS has_from,
             (filters ? 'to'
               AND COALESCE(filters->>'to', '') <> ''
               AND filters->>'to' <> 'null')                          AS has_to
      FROM public_api_bills_slow_queries
      WHERE org_id = ${orgId}
        AND created_at >= NOW() - (${days} || ' days')::interval
    ) shaped
    GROUP BY date_field, cancelled, has_category, has_from, has_to
    ORDER BY total_ms DESC, p95_ms DESC, last_seen_at DESC
    LIMIT ${limit}
  `)) as unknown as {
    rows: Array<{
      date_field: string;
      cancelled: string;
      has_category: boolean;
      has_from: boolean;
      has_to: boolean;
      call_count: number;
      avg_ms: number;
      p95_ms: number;
      max_ms: number;
      total_ms: string | number;
      seq_scan_count: number;
      worst_plan_summary: string | null;
      last_seen_at: string | Date;
    }>;
  };

  const combos: SlowBillsCombo[] = combosRes.rows.map((r) => {
    const last =
      r.last_seen_at instanceof Date
        ? r.last_seen_at.toISOString()
        : new Date(r.last_seen_at).toISOString();
    return {
      filterShape: {
        dateField: r.date_field,
        cancelled: r.cancelled === "true",
        category: r.has_category ? "set" : "none",
        from: r.has_from ? "set" : "none",
        to: r.has_to ? "set" : "none",
      },
      callCount: Number(r.call_count ?? 0),
      avgMs: Number(r.avg_ms ?? 0),
      p95Ms: Number(r.p95_ms ?? 0),
      maxMs: Number(r.max_ms ?? 0),
      totalMs: Number(r.total_ms ?? 0),
      seqScanCount: Number(r.seq_scan_count ?? 0),
      worstPlanSummary: r.worst_plan_summary ?? null,
      lastSeenAt: last,
    };
  });

  return { windowDays: days, totals, combos };
}

// Test helper: reset the latch so integration tests that drop / recreate
// the table can re-bootstrap on the next call.
export function _resetBootstrapForTests(): void {
  bootstrapped = false;
}
