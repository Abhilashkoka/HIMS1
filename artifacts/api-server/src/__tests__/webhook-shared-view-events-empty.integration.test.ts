import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #478 — locks in the empty-history contract for a brand-new
// org with zero `webhook_shared_view_events` rows.
//
// Task #418 covers the populated-filter path; this test covers the
// inverse: if a future refactor of `listSharedViewEvents` returned
// `undefined` for `oldestId`, or `listSharedViewEventActors` started
// emitting a stray null/sentinel row when the table was empty, the
// audit panel's empty state would silently break and no existing
// test would catch it. We assert the exact shape both endpoints
// must return when there is nothing to show:
//   GET /saved-views/events         → { events: [], nextCursor: 0, oldestId: null }
//   GET /saved-views/events/actors  → { actors: [] }
//
// We pick an `orgId` that is not used by any other integration test
// in this suite (and proactively wipe any rows for it just before
// the assertions) so the empty-state guarantee is genuinely about
// "no rows" rather than "no rows we recognise".

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svev478__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
// Deliberately distinct from ORG_A/ORG_B in the filters test
// (994_181 / 994_182) and the CSV test, so a stale row from a
// crashed sibling run can't accidentally satisfy the empty-state
// assertions here.
const ORG_EMPTY = 994_478;

let savedViewsTable = "webhook_saved_views";

let adminUserId = 0;
let adminToken = "";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

function makeToken(
  userId: number, sessionId: number, username: string, role: string, orgId: number,
) {
  return jwt.sign(
    { userId, username, role, branchId: null, sessionId, orgId },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  const sv = await import("../services/public-api/saved-views");
  await sv.bootstrapSavedViews();
  savedViewsTable = sv.getSavedViewsTable();

  const u = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-admin`}, 'x', ${"Empty Admin"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number(u.rows[0]!.id);
  const s = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminToken = makeToken(adminUserId, Number(s.rows[0]!.id), `${TAG}-admin`, "org_admin", ORG_EMPTY);

  // Belt-and-braces: guarantee the empty-state precondition even if
  // a previous run crashed mid-test and left rows behind.
  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_EMPTY}`);
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_EMPTY}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_EMPTY}`);
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_EMPTY}`);
    await exec(sql`DELETE FROM auth_sessions WHERE user_id = ${adminUserId}`);
    await exec(sql`DELETE FROM auth_users    WHERE id      = ${adminUserId}`);
  } catch { /* best-effort */ }
});

describe("Task #478: shared-view audit history empty-state contract", () => {
  it("GET /saved-views/events returns { events: [], nextCursor: 0, oldestId: null } for an org with no events", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    // Assert the full body shape — not just `events.length === 0` —
    // so a regression that silently dropped `oldestId` (or returned
    // `undefined` instead of `null`) is caught here. Using
    // `toEqual` rather than `toMatchObject` so an unexpected extra
    // top-level key (e.g. an accidental `total: 0`) also fails.
    expect(res.body).toEqual({ events: [], nextCursor: 0, oldestId: null });
  });

  it("nextCursor stays at the caller's sinceId when there are no rows (toast poll never advances past unseen events)", async () => {
    // The toast pipeline path: includeSelf is omitted (so the
    // route's exclude-self branch runs), and a non-zero sinceId is
    // sent. With zero rows the watermark must come back unchanged
    // so a row inserted with id < sinceId on a later poll is still
    // delivered.
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events?sinceId=42")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ events: [], nextCursor: 42, oldestId: null });
  });

  it("beforeId paging on an empty history returns the same empty shape (no NaN/undefined leakage)", async () => {
    // Simulates the audit panel's "Load older" click against an
    // empty history — the request shouldn't 500 and the body shape
    // must still be the canonical empty-state object.
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&beforeId=999999")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.events).toEqual([]);
    expect(res.body.oldestId).toBeNull();
    // `nextCursor` semantics: when no rows are returned, it echoes
    // the caller's sinceId (0 by default).
    expect(res.body.nextCursor).toBe(0);
  });

  it("GET /saved-views/events/actors returns { actors: [] } for an org with no events", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events/actors")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    // Exact match: the dropdown's empty state depends on `actors`
    // being a present-but-empty array (not `undefined`, not a body
    // missing the key entirely). A regression that returned
    // `{ actors: undefined }` would JSON-serialise to `{}` here and
    // break the panel's `actors.length === 0` empty-state branch.
    expect(res.body).toEqual({ actors: [] });
  });
});
