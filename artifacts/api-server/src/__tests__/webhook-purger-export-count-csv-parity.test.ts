// Task #1295 — regression test that pins the purger "≈ N ticks"
// preview returned by the new `.count` endpoints to the actual number
// of body rows produced by the matching `.csv` export route. The two
// route pairs share the same `parseRangeIso` parser and the same
// underlying table query but nothing in the suite forces them to
// agree; a future change to one (e.g. a new filter, a tightened
// cursor, a different bound semantic) could silently make the export
// popover lie about the download size.
//
// Covers both purger pairs:
//   - delivery-body:        /public-api/webhooks/purge-history.{count,csv}
//   - shared-view-events:   /public-api/webhooks/shared-view-events/purge-history.{count,csv}
//
// Strategy: mock `@workspace/db` with in-memory tables for the two
// `*_purge_*` history tables, mount the real `publicApiRouter`, seed
// a known number of rows across multiple time windows, then for
// several `from`/`to` combinations assert
// `count === <CSV body rows>` for each pair.

import { describe, it, expect, beforeEach, vi } from "vitest";

type PurgeRunRow = {
  id: number;
  ran_at: Date;
  cleared: number;
  duration_ms: number;
  success: boolean;
  error: string | null;
};

const deliveryBodyRuns: PurgeRunRow[] = [];
const sharedViewRuns: PurgeRunRow[] = [];

function flatten(q: any, text: string[], params: any[]): void {
  if (q === null || q === undefined) { text.push("?"); params.push(q); return; }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?"); params.push(q); return;
  }
  if (Array.isArray(q)) { for (const c of q) flatten(c, text, params); return; }
  if (q.value !== undefined && !Array.isArray(q.queryChunks)) {
    if (Array.isArray(q.value)) text.push(q.value.join(""));
    else text.push(String(q.value));
    return;
  }
  if (Array.isArray(q.queryChunks)) {
    for (const c of q.queryChunks) flatten(c, text, params);
    return;
  }
  text.push("?"); params.push(q);
}
function compile(q: any): { text: string; params: any[] } {
  const t: string[] = []; const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

// Filter+paginate a purge-runs table the same way the real
// `streamDelivery*` and `count*` SQL would, by reading the compiled
// SQL text + params off the executed query. We don't try to be a
// general-purpose SQL engine: we recognise the specific shapes the
// two services emit and short-circuit.
function applyRangeAndCursor(
  rows: PurgeRunRow[],
  text: string,
  params: any[],
): PurgeRunRow[] {
  let out = rows.slice();
  // Walk the params in order matching the SQL: fromIso?, toIso?,
  // beforeId?, batchSize. The text gives us which clauses exist.
  let pi = 0;
  if (text.includes("ran_at >=")) {
    const fromIso = String(params[pi++]);
    const fromMs = Date.parse(fromIso);
    out = out.filter(r => r.ran_at.getTime() >= fromMs);
  }
  if (text.includes("ran_at <") && !text.includes("ran_at <=")) {
    const toIso = String(params[pi++]);
    const toMs = Date.parse(toIso);
    out = out.filter(r => r.ran_at.getTime() < toMs);
  }
  if (text.includes("id <") && !text.includes("id <=")) {
    const beforeId = Number(params[pi++]);
    out = out.filter(r => r.id < beforeId);
  }
  out.sort((a, b) => b.id - a.id);
  // Last param is the LIMIT (batchSize) when present.
  if (text.includes("limit ?")) {
    const limit = Number(params[pi++]);
    if (Number.isFinite(limit)) out = out.slice(0, limit);
  }
  return out;
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index") ||
        text.includes("create or replace function") ||
        text.includes("create trigger") || text.includes("drop trigger") ||
        text.includes("comment on")
      ) return { rows: [] };

      // Count companion (delivery-body): SELECT COUNT(*)::bigint AS n
      // FROM webhook_purge_runs WHERE 1=1 [ran_at >= ?] [ran_at < ?]
      if (
        text.includes("count(*)") &&
        text.includes("from webhook_purge_runs")
      ) {
        const filtered = applyRangeAndCursor(deliveryBodyRuns, text, params);
        return { rows: [{ n: filtered.length }] };
      }
      // Count companion (shared-view-events).
      if (
        text.includes("count(*)") &&
        text.includes("from webhook_shared_view_events_purge_history")
      ) {
        const filtered = applyRangeAndCursor(sharedViewRuns, text, params);
        return { rows: [{ n: filtered.length }] };
      }

      // Streaming variant (delivery-body): newest-first paged SELECT.
      if (
        text.includes("from webhook_purge_runs") &&
        text.includes("order by id desc")
      ) {
        const rows = applyRangeAndCursor(deliveryBodyRuns, text, params).map(r => ({
          id: r.id,
          ran_at: r.ran_at,
          cleared: r.cleared,
          duration_ms: r.duration_ms,
          success: r.success,
          error: r.error,
        }));
        return { rows };
      }
      // Streaming variant (shared-view-events).
      if (
        text.includes("from webhook_shared_view_events_purge_history") &&
        text.includes("order by id desc")
      ) {
        const rows = applyRangeAndCursor(sharedViewRuns, text, params).map(r => ({
          id: r.id,
          ran_at: r.ran_at,
          cleared: r.cleared,
          duration_ms: r.duration_ms,
          success: r.success,
          error: r.error,
        }));
        return { rows };
      }

      // Anything else (settings reads, alert reconciles, etc.) — return
      // empty so the bootstrap and ancillary code paths are inert.
      return { rows: [] };
    }),
  },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

// Inject a super_admin so the requireRole gate on the purger routes
// passes without a real JWT.
vi.mock("../middleware/auth", () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = {
      userId: 1, id: 1, username: "tester",
      role: "super_admin", branchId: null, sessionId: 1, orgId: 1,
    };
    next();
  },
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock("../middleware/api-key", () => ({
  requireApiKey: (_req: any, _res: any, next: any) => next(),
  requireScope: () => (_req: any, _res: any, next: any) => next(),
}));

import express from "express";
import request from "supertest";
import publicApiRouter from "../routes/public-api";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api", publicApiRouter);
  return app;
}

// Seed N runs evenly spaced through a known span so the from/to
// windows below can pick well-defined slices. Day 0 is the most
// recent tick; older ticks have larger `daysAgo`.
function seedRuns(table: PurgeRunRow[], daysAgoList: number[]): void {
  const now = Date.now();
  for (let i = 0; i < daysAgoList.length; i++) {
    const ms = now - daysAgoList[i]! * 24 * 60 * 60 * 1000;
    table.push({
      id: i + 1,
      ran_at: new Date(ms),
      cleared: i,
      duration_ms: 100 + i,
      // Sprinkle one failed tick so the CSV serialiser exercises
      // both the success branch and the error column.
      success: i !== 2,
      error: i === 2 ? "simulated failure" : null,
    });
  }
}

beforeEach(() => {
  deliveryBodyRuns.length = 0;
  sharedViewRuns.length = 0;
});

// Drops the trailing newline (if any) and counts only non-empty lines
// after the header so a CSV that legitimately ends with `\n` doesn't
// inflate the body-row count by one.
function csvBodyRowCount(body: string): number {
  const lines = body.split("\n").filter(l => l.length > 0);
  // First line is the header row.
  return Math.max(0, lines.length - 1);
}

type RoutePair = {
  label: string;
  countPath: string;
  csvPath: string;
  table: PurgeRunRow[];
};

const PAIRS: RoutePair[] = [
  {
    label: "delivery-body",
    countPath: "/api/public-api/webhooks/purge-history.count",
    csvPath: "/api/public-api/webhooks/purge-history.csv",
    table: deliveryBodyRuns,
  },
  {
    label: "shared-view-events",
    countPath: "/api/public-api/webhooks/shared-view-events/purge-history.count",
    csvPath: "/api/public-api/webhooks/shared-view-events/purge-history.csv",
    table: sharedViewRuns,
  },
];

describe("Task #1295: purger .count matches .csv body row count", () => {
  for (const pair of PAIRS) {
    describe(pair.label, () => {
      it("agrees on every from/to window slice", async () => {
        // Seed runs at a known set of offsets so the windows below
        // exercise: open-on-both-sides, open-on-one-side, a tight
        // interior window, an empty window, and a window that
        // straddles the edge of the seeded data.
        seedRuns(pair.table, [0, 1, 2, 5, 10, 14, 20, 30, 45, 60]);

        const app = makeApp();
        const now = Date.now();
        const day = (n: number) =>
          new Date(now - n * 24 * 60 * 60 * 1000).toISOString();

        const windows: Array<{
          name: string;
          query: Record<string, string>;
        }> = [
          { name: "open both sides", query: {} },
          { name: "from-only (last 7 days)", query: { from: day(7) } },
          { name: "to-only (older than 7 days)", query: { to: day(7) } },
          { name: "tight interior (3-15 days ago)",
            query: { from: day(15), to: day(3) } },
          { name: "empty future window",
            query: { from: day(-2), to: day(-1) } },
          { name: "straddles oldest seeded tick",
            query: { from: day(90), to: day(40) } },
        ];

        for (const w of windows) {
          const countRes = await request(app)
            .get(pair.countPath)
            .query(w.query);
          expect(countRes.status, `count ${w.name}`).toBe(200);
          const reportedCount = Number(countRes.body?.count);
          expect(Number.isFinite(reportedCount)).toBe(true);

          const csvRes = await request(app)
            .get(pair.csvPath)
            .query(w.query)
            .buffer(true)
            .parse((res, cb) => {
              const chunks: Buffer[] = [];
              res.on("data", (c: Buffer) => chunks.push(c));
              res.on("end", () => cb(null, Buffer.concat(chunks).toString("utf8")));
            });
          expect(csvRes.status, `csv ${w.name}`).toBe(200);
          const bodyRows = csvBodyRowCount(csvRes.body as unknown as string);

          expect(bodyRows, `${pair.label} ${w.name}: count=${reportedCount}`)
            .toBe(reportedCount);
        }
      });

      it("rejects an invalid date the same way for both routes", async () => {
        // Belt-and-braces: the shared parser must 400 on both routes
        // (and never produce a CSV that disagrees with a non-200
        // count). If a future change loosens one but not the other
        // the parity contract above could be vacuously satisfied.
        const app = makeApp();
        const bad = { from: "not-a-real-date" };
        const c = await request(app).get(pair.countPath).query(bad);
        const x = await request(app).get(pair.csvPath).query(bad);
        expect(c.status).toBe(400);
        expect(x.status).toBe(400);
      });
    });
  }
});
