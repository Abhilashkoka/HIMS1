import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #418 — locks in the audit-panel filter contract added by
// Task #358 (`actorUserId`, `viewName`, `action` on
// GET /public-api/webhooks/saved-views/events) and the actors
// dropdown endpoint (GET /public-api/webhooks/saved-views/events/actors).
//
// What we're protecting against:
//   1. A future refactor of `listSharedViewEvents` silently dropping
//      one of the three filter clauses.
//   2. The `viewName` ILIKE substring losing its `%`/`_` escaping
//      (which would turn admin-typed text into wildcards and surface
//      audit rows the admin didn't ask for).
//   3. `beforeId` paging broadening the filter set on the second page
//      (a regression that would let "Load older" leak unrelated rows
//      back into a narrowed view).
//   4. `listSharedViewEventActors` deduping incorrectly so the
//      dropdown surfaces the same admin twice or — worse — leaks
//      actors from another org into this org's dropdown.
//   5. Cross-tenant leakage on either endpoint.
//
// We seed events directly via `recordSharedViewEvent` (rather than
// driving them through the saved-views POST/DELETE routes) because
// the routes deliberately skip recording self-events, which would
// obscure the param semantics under test here.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svev418__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_A = 994_181;
const ORG_B = 994_182;

let savedViewsTable = "webhook_saved_views";

let alexAId = 0;
let baileyAId = 0;
let alexAToken = "";
let baileyAToken = "";

let casseyBId = 0;
let casseyBToken = "";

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

interface EventRow {
  id: number;
  actorUserId: number;
  actorName: string | null;
  viewName: string;
  action: "updated" | "deleted" | "hidden_by";
  createdAt: string;
  snapshot: {
    subSort: string | null;
    minMb: string;
    minRows: string;
    subUrlQuery: string;
  } | null;
}

interface ActorRow {
  actorUserId: number;
  actorName: string | null;
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default as Express;
  request = () => supertest(app);

  const sv = await import("../services/public-api/saved-views");
  await sv.bootstrapSavedViews();
  savedViewsTable = sv.getSavedViewsTable();

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-alex`}, 'x', ${"Filter Alex"}, 'org_admin', NULL, true) RETURNING id
  `);
  alexAId = Number(ua.rows[0]!.id);
  const ub = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-bailey`}, 'x', ${"Filter Bailey"}, 'org_admin', NULL, true) RETURNING id
  `);
  baileyAId = Number(ub.rows[0]!.id);
  const uc = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-cassey`}, 'x', ${"Filter Cassey"}, 'org_admin', NULL, true) RETURNING id
  `);
  casseyBId = Number(uc.rows[0]!.id);

  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${alexAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${baileyAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sc = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${casseyBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  alexAToken   = makeToken(alexAId,   Number(sa.rows[0]!.id), `${TAG}-alex`,   "org_admin", ORG_A);
  baileyAToken = makeToken(baileyAId, Number(sb.rows[0]!.id), `${TAG}-bailey`, "org_admin", ORG_A);
  casseyBToken = makeToken(casseyBId, Number(sc.rows[0]!.id), `${TAG}-cassey`, "org_admin", ORG_B);

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id IN (${ORG_A}, ${ORG_B})`);
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id IN (${ORG_A}, ${ORG_B})`);

  // Org A seed: a deliberate mix of actors / view names / actions so
  // each filter axis has at least two distinct values to assert on.
  // Two of the names embed a literal `%` and a literal `_` — they
  // exist specifically to validate the LIKE escaping path.
  await sv.recordSharedViewEvent({
    orgId: ORG_A, actorUserId: alexAId,   viewName: "Storage rollup",   action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_A, actorUserId: alexAId,   viewName: "Storage rollup",   action: "deleted",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_A, actorUserId: baileyAId, viewName: "Storage rollup",   action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_A, actorUserId: baileyAId, viewName: "Failure triage",   action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_A, actorUserId: alexAId,   viewName: "Failure triage",   action: "deleted",
  });
  // Literal-special-character names (Task #358's escape requirement).
  await sv.recordSharedViewEvent({
    orgId: ORG_A, actorUserId: baileyAId, viewName: "100%_storage",     action: "updated",
  });
  await sv.recordSharedViewEvent({
    orgId: ORG_A, actorUserId: alexAId,   viewName: "regular_storage",  action: "updated",
  });

  // Org B seed: a single event by an Org B admin on a name that exists
  // verbatim in Org A. The actors endpoint and the events endpoint
  // must NEVER surface this row to an Org A caller, and vice versa.
  await sv.recordSharedViewEvent({
    orgId: ORG_B, actorUserId: casseyBId, viewName: "Storage rollup",   action: "updated",
  });
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id IN (${ORG_A}, ${ORG_B})`);
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id IN (${ORG_A}, ${ORG_B})`);
    await exec(sql`DELETE FROM auth_sessions WHERE user_id IN (${alexAId}, ${baileyAId}, ${casseyBId})`);
    await exec(sql`DELETE FROM auth_users    WHERE id      IN (${alexAId}, ${baileyAId}, ${casseyBId})`);
  } catch { /* best-effort */ }
});

const seededNamesA = new Set([
  "Storage rollup",
  "Failure triage",
  "100%_storage",
  "regular_storage",
]);
const ourEventsA = (events: EventRow[]) =>
  events.filter((e) => seededNamesA.has(e.viewName));

describe("Task #358/418: shared-view audit history filters", () => {
  it("actorUserId filter narrows to events authored by that one admin", async () => {
    const feed = await request()
      .get(`/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&actorUserId=${alexAId}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourEventsA(feed.body.events as EventRow[]);
    // Alex authored four of the seven Org A events (Storage rollup
    // updated + deleted, Failure triage deleted, regular_storage
    // updated). Bailey's three rows must not appear.
    expect(ours.length).toBe(4);
    expect(ours.every((e) => e.actorUserId === alexAId)).toBe(true);
  });

  it("viewName filter is a case-insensitive substring match", async () => {
    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&viewName=STORAGE%20ROLLUP")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourEventsA(feed.body.events as EventRow[]);
    // All three Storage rollup rows match (case-insensitive). The
    // "100%_storage" row must NOT match — its name does not contain
    // the substring "storage rollup".
    expect(ours.length).toBe(3);
    expect(ours.every((e) => e.viewName === "Storage rollup")).toBe(true);
  });

  it("viewName partial substring still matches case-insensitively", async () => {
    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&viewName=triAGE")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourEventsA(feed.body.events as EventRow[]);
    expect(ours.length).toBe(2);
    expect(ours.every((e) => e.viewName === "Failure triage")).toBe(true);
  });

  it("action filter narrows to a single action verb", async () => {
    const feed = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&action=deleted")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourEventsA(feed.body.events as EventRow[]);
    // Two seeded deletes (Storage rollup deleted by Alex, Failure
    // triage deleted by Alex). All five "updated" rows must be gone.
    expect(ours.length).toBe(2);
    expect(ours.every((e) => e.action === "deleted")).toBe(true);
  });

  it("malformed action values are dropped silently (no extra filter)", async () => {
    const baseline = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100")
      .set("Authorization", `Bearer ${alexAToken}`);
    const noisy = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&action=DROP")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(baseline.status).toBe(200);
    expect(noisy.status).toBe(200);
    expect(ourEventsA(noisy.body.events as EventRow[]).map((e) => e.id))
      .toEqual(ourEventsA(baseline.body.events as EventRow[]).map((e) => e.id));
  });

  it("non-numeric actorUserId is dropped silently (no extra filter)", async () => {
    const baseline = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100")
      .set("Authorization", `Bearer ${alexAToken}`);
    const noisy = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&actorUserId=notanumber")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(baseline.status).toBe(200);
    expect(noisy.status).toBe(200);
    expect(ourEventsA(noisy.body.events as EventRow[]).map((e) => e.id))
      .toEqual(ourEventsA(baseline.body.events as EventRow[]).map((e) => e.id));
  });

  it("all three filters combine (AND-style, not broadened)", async () => {
    const feed = await request()
      .get(
        `/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100`
        + `&actorUserId=${alexAId}&viewName=Storage%20rollup&action=updated`,
      )
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourEventsA(feed.body.events as EventRow[]);
    // Exactly one row matches: Storage rollup updated by Alex.
    expect(ours.length).toBe(1);
    expect(ours[0]!.actorUserId).toBe(alexAId);
    expect(ours[0]!.viewName).toBe("Storage rollup");
    expect(ours[0]!.action).toBe("updated");
  });

  it("literal `%` in a stored view name is matched literally, not as a wildcard", async () => {
    // Positive baseline: searching for the literal substring "100%_"
    // must return the seeded "100%_storage" row.
    const literal = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&viewName=100%25_")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(literal.status).toBe(200);
    const literalOurs = ourEventsA(literal.body.events as EventRow[]);
    expect(literalOurs.length).toBe(1);
    expect(literalOurs[0]!.viewName).toBe("100%_storage");

    // Wildcard discriminator: viewName=`100%s`.
    //   - With escape (correct): pattern looks for the literal
    //     substring "100%s" — NOT present in "100%_storage" (which
    //     has "100%_" followed by "storage", not "100%s"). Result: 0.
    //   - Without escape (regression): the `%` in the user's input
    //     becomes a SQL wildcard so the pattern `%100%s%` matches
    //     anything containing "100" followed (anywhere) by "s" —
    //     "100%_storage" matches. Result: 1.
    // Asserting 0 here guards the escape path.
    const wildcard = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&viewName=100%25s")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(wildcard.status).toBe(200);
    expect(ourEventsA(wildcard.body.events as EventRow[]).length).toBe(0);
  });

  it("literal `_` in a stored view name is matched literally, not as a single-char wildcard", async () => {
    // Positive baseline: "ar_st" appears as a literal substring inside
    // "regular_storage" (positions r-e-g-u-l-[a-r-_-s-t]) and is NOT
    // present anywhere in "100%_storage". So a literal-match query
    // must return exactly the one row.
    const literal = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&viewName=ar_st")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(literal.status).toBe(200);
    const ours = ourEventsA(literal.body.events as EventRow[]);
    expect(ours.length).toBe(1);
    expect(ours[0]!.viewName).toBe("regular_storage");

    // Wildcard discriminator: viewName=`r_g`.
    //   - With escape (correct): pattern looks for the literal
    //     substring "r_g". Neither "regular_storage" (which contains
    //     "r_s", not "r_g") nor "100%_storage" contains it. Result: 0.
    //   - Without escape (regression): `_` becomes a SQL single-char
    //     wildcard so `r_g` matches r + any-char + g. "regular_storage"
    //     contains "reg" at the start (r-e-g) and so does
    //     "100%_storage" via its tail (r-a-g in "rage"). Result: 2.
    // Asserting 0 here guards the underscore-escape path.
    const wildcard = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&viewName=r_g")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(wildcard.status).toBe(200);
    expect(ourEventsA(wildcard.body.events as EventRow[]).length).toBe(0);
  });

  it("beforeId paging keeps the same filter set on the second page (no broadening)", async () => {
    // Filter to "updated" only — the Org A seed contains five
    // updates. With limit=2 we expect to walk them in two pages
    // (2 + 2) and a tail of 1, all still constrained to "updated".
    const filterQs = "includeSelf=1&action=updated&limit=2";
    const page1 = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${filterQs}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(page1.status).toBe(200);
    const page1Events = page1.body.events as EventRow[];
    expect(page1Events.length).toBe(2);
    expect(page1Events.every((e) => e.action === "updated")).toBe(true);
    const oldestId = Number(page1.body.oldestId);
    expect(oldestId).toBeGreaterThan(0);

    const page2 = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${filterQs}&beforeId=${oldestId}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(page2.status).toBe(200);
    const page2Events = page2.body.events as EventRow[];
    // Critical assertion: the second page must NOT broaden — every
    // returned row is still an "updated" event. A regression that
    // dropped `action` from the second-page query would surface
    // "deleted" rows here.
    expect(page2Events.length).toBeGreaterThan(0);
    expect(page2Events.every((e) => e.action === "updated")).toBe(true);
    for (const ev of page2Events) {
      expect(ev.id).toBeLessThan(oldestId);
    }
    // No id overlap between pages.
    const page1Ids = new Set(page1Events.map((e) => e.id));
    for (const ev of page2Events) {
      expect(page1Ids.has(ev.id)).toBe(false);
    }
  });

  it("beforeId paging keeps actorUserId AND viewName on the second page", async () => {
    // Stronger check: combine all three filters so the second-page
    // assertion exercises the full filter pipeline. Alex authored
    // two Storage-rollup rows (one updated, one deleted). With
    // action=updated those collapse to one — pad the assertion by
    // testing actor + view alone (no action) so we have two rows
    // to walk across two pages.
    const filterQs = `includeSelf=1&actorUserId=${alexAId}&viewName=Storage%20rollup&limit=1`;
    const page1 = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${filterQs}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(page1.status).toBe(200);
    const p1 = page1.body.events as EventRow[];
    expect(p1.length).toBe(1);
    expect(p1[0]!.actorUserId).toBe(alexAId);
    expect(p1[0]!.viewName).toBe("Storage rollup");

    const oldestId = Number(page1.body.oldestId);
    const page2 = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${filterQs}&beforeId=${oldestId}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(page2.status).toBe(200);
    const p2 = page2.body.events as EventRow[];
    expect(p2.length).toBe(1);
    expect(p2[0]!.actorUserId).toBe(alexAId);
    expect(p2[0]!.viewName).toBe("Storage rollup");
    expect(p2[0]!.id).toBeLessThan(oldestId);
  });

  it("appliedFilters echo reflects sanitised values for valid input", async () => {
    const feed = await request()
      .get(
        `/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100`
        + `&actorUserId=${alexAId}&viewName=Storage%20rollup&action=updated`,
      )
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    expect(feed.body.appliedFilters).toEqual({
      actorUserId: alexAId,
      viewName: "Storage rollup",
      action: "updated",
      afterCreatedAt: null,
      beforeCreatedAt: null,
    });
  });

  it("appliedFilters echo reports null for filters the server dropped", async () => {
    const feed = await request()
      .get(
        `/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100`
        + `&actorUserId=notanumber&action=DROP&afterCreatedAt=not-a-date`,
      )
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    expect(feed.body.appliedFilters).toEqual({
      actorUserId: null,
      viewName: null,
      action: null,
      afterCreatedAt: null,
      beforeCreatedAt: null,
    });
  });

  it("never returns events from another org, even with permissive filters", async () => {
    // Cassey (Org B) authored a "Storage rollup" event in their own
    // org. From Alex's Org A view the events feed must never surface
    // Cassey's row no matter how loose the filters are.
    const feedAsAlex = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feedAsAlex.status).toBe(200);
    const events = feedAsAlex.body.events as EventRow[];
    expect(events.every((e) => e.actorUserId !== casseyBId)).toBe(true);

    // And the symmetric direction: Cassey's Org B feed must not
    // contain Alex / Bailey or any of the Org A view names.
    const feedAsCassey = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100")
      .set("Authorization", `Bearer ${casseyBToken}`);
    expect(feedAsCassey.status).toBe(200);
    const evB = feedAsCassey.body.events as EventRow[];
    for (const e of evB) {
      expect(e.actorUserId).not.toBe(alexAId);
      expect(e.actorUserId).not.toBe(baileyAId);
    }
  });

  it("cross-org leak guard: Org A's actorUserId can't pull Org A rows into an Org B caller", async () => {
    // Even though Alex's id exists in Org A's event log, Cassey's
    // org-scoped query should still come back empty for that filter
    // — `org_id` always wraps the WHERE clause.
    const feed = await request()
      .get(`/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&actorUserId=${alexAId}`)
      .set("Authorization", `Bearer ${casseyBToken}`);
    expect(feed.status).toBe(200);
    const events = feed.body.events as EventRow[];
    // All of Alex's events live in Org A — none should be visible to Cassey.
    expect(events.every((e) => e.actorUserId !== alexAId)).toBe(true);
  });
});

describe("Task #358/418: shared-view audit history actors endpoint", () => {
  it("returns one entry per (actorUserId, actorName) pair within the org", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events/actors")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(res.status).toBe(200);
    const actors = res.body.actors as ActorRow[];
    // Of the actors returned, only consider the two we seeded for
    // Org A (the env may have unrelated rows from other tests).
    const ours = actors.filter(
      (a) => a.actorUserId === alexAId || a.actorUserId === baileyAId,
    );
    // Both actors present, exactly once each (no dupes from the
    // many events each authored).
    expect(ours.length).toBe(2);
    const ids = ours.map((a) => a.actorUserId).sort((a, b) => a - b);
    const expected = [alexAId, baileyAId].sort((a, b) => a - b);
    expect(ids).toEqual(expected);

    // Names round-trip from auth_users.full_name.
    const byId = new Map(ours.map((a) => [a.actorUserId, a.actorName]));
    expect(byId.get(alexAId)).toBe("Filter Alex");
    expect(byId.get(baileyAId)).toBe("Filter Bailey");
  });

  it("never surfaces another org's actors (Task #525)", async () => {
    // Cassey (Org B) appears in Org B's event log but must NOT
    // appear in Alex's Org A actors response.
    const resA = await request()
      .get("/api/public-api/webhooks/saved-views/events/actors")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(resA.status).toBe(200);
    const actorsA = resA.body.actors as ActorRow[];
    expect(actorsA.every((a) => a.actorUserId !== casseyBId)).toBe(true);

    // And the symmetric direction.
    const resB = await request()
      .get("/api/public-api/webhooks/saved-views/events/actors")
      .set("Authorization", `Bearer ${casseyBToken}`);
    expect(resB.status).toBe(200);
    const actorsB = resB.body.actors as ActorRow[];
    expect(actorsB.every((a) => a.actorUserId !== alexAId && a.actorUserId !== baileyAId)).toBe(true);
    // Cassey's own id is the only one we seeded for Org B; they
    // should appear in their own org's response.
    expect(actorsB.some((a) => a.actorUserId === casseyBId)).toBe(true);
  });
});

// Task #525 — Task #483 added a unique-prefix cross-org leak assertion
// to the CSV export tests (`webhook-shared-view-events-csv.integration
// .test.ts`). The JSON list endpoint backing the audit panel and the
// `/events/actors` dropdown read from the same `webhook_shared_view
// _events` table and have an equivalent `WHERE org_id = …` clause that
// could silently regress. This describe block mirrors the CSV pattern
// for those two reads:
//
//   * Seed events under ORG_B using a process-unique view-name prefix
//     (so the assertions are immune to noise from other tests) AND a
//     fresh actor whose ONLY events live under ORG_B (so the actors
//     dropdown assertion can pin on that exact id rather than fishing
//     for view names).
//   * As Org A's admin, hit the JSON list and assert (a) the org A
//     baseline rows are still there (so the test isn't trivially
//     passing on an empty response), (b) no row carries the cross-org
//     view-name prefix, and (c) the symmetric negative-space query
//     filtering on that prefix comes back empty.
//   * As Org A's admin, hit the actors dropdown and assert the
//     cross-org-only actor is absent. Then sanity-check the same call
//     from an Org B admin returns it — otherwise the negative
//     assertion above could pass simply because the seed never landed.
describe("Task #525: cross-org isolation for the JSON list and actors dropdown", () => {
  const CROSS_TAG = `orgB525-${TAG}`;
  let crossOrgOnlyActorId = 0;

  beforeAll(async () => {
    const sv = await import("../services/public-api/saved-views");
    // Brand-new user whose ONLY events live under ORG_B. If
    // `listSharedViewEventActors` ever drops its `WHERE org_id = …`
    // clause, this id will surface in Org A's dropdown response.
    const u = await exec<{ id: number }>(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-orgB-only`}, 'x', ${"Cross Org B Only"}, 'org_admin', NULL, true) RETURNING id
    `);
    crossOrgOnlyActorId = Number(u.rows[0]!.id);

    await sv.recordSharedViewEvent({
      orgId: ORG_B, actorUserId: crossOrgOnlyActorId,
      viewName: `${CROSS_TAG}-leak-1`, action: "updated",
    });
    await sv.recordSharedViewEvent({
      orgId: ORG_B, actorUserId: crossOrgOnlyActorId,
      viewName: `${CROSS_TAG}-leak-2`, action: "deleted",
    });
    await sv.recordSharedViewEvent({
      orgId: ORG_B, actorUserId: crossOrgOnlyActorId,
      viewName: `${CROSS_TAG}-leak-3`, action: "updated",
    });
  });

  afterAll(async () => {
    try {
      await exec(sql`DELETE FROM webhook_shared_view_events WHERE actor_user_id = ${crossOrgOnlyActorId}`);
      await exec(sql`DELETE FROM auth_users WHERE id = ${crossOrgOnlyActorId}`);
    } catch { /* best-effort */ }
  });

  it("does not leak events from other orgs into the caller's JSON list", async () => {
    const res = await request()
      .get("/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(res.status).toBe(200);
    const events = res.body.events as EventRow[];

    // Sanity-check: the Org A baseline rows from `beforeAll` must
    // still be present, otherwise the no-leak assertion below would
    // trivially pass on an accidentally-empty response.
    expect(events.some((e) => seededNamesA.has(e.viewName))).toBe(true);

    // No row in Org A's list may carry the ORG_B-only view-name
    // prefix. A substring check is enough because `CROSS_TAG`
    // embeds `process.pid` AND is prefixed with `orgB525-`, so it
    // cannot collide with anything else seeded in this test file.
    for (const e of events) {
      expect(e.viewName.includes(CROSS_TAG)).toBe(false);
    }

    // Negative-space mirror of the CSV test: filtering Org A on the
    // cross-org prefix must come back with zero rows. If the
    // `WHERE org_id = …` clause were dropped, the ORG_B rows would
    // satisfy the viewName filter and land here.
    const filtered = await request()
      .get(`/api/public-api/webhooks/saved-views/events?includeSelf=1&limit=100&viewName=${encodeURIComponent(CROSS_TAG)}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(filtered.status).toBe(200);
    expect((filtered.body.events as EventRow[]).length).toBe(0);
  });

  it("does not leak actors from other orgs into the caller's editor dropdown", async () => {
    const resA = await request()
      .get("/api/public-api/webhooks/saved-views/events/actors")
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(resA.status).toBe(200);
    const actorsA = resA.body.actors as ActorRow[];

    // The Org-B-only actor must not appear in Org A's dropdown.
    expect(actorsA.every((a) => a.actorUserId !== crossOrgOnlyActorId)).toBe(true);

    // Symmetric sanity-check: the same call from Cassey (Org B)
    // DOES return the Org-B-only actor — proves the seed actually
    // landed and the negative assertion above is meaningful rather
    // than passing because the row was never written.
    const resB = await request()
      .get("/api/public-api/webhooks/saved-views/events/actors")
      .set("Authorization", `Bearer ${casseyBToken}`);
    expect(resB.status).toBe(200);
    const actorsB = resB.body.actors as ActorRow[];
    expect(actorsB.some((a) => a.actorUserId === crossOrgOnlyActorId)).toBe(true);
  });
});

// Task #530 — Task #481 added `afterCreatedAt` / `beforeCreatedAt` to the
// shared-view audit endpoints (JSON list + CSV export) so admins can
// scope the audit panel to a date window from the panel's date pickers.
// These tests pin down the filter's behaviour on the JSON list endpoint:
//
//   * Bounds are inclusive on both ends — a row whose `created_at`
//     exactly matches the bound is kept.
//   * `afterCreatedAt` and `beforeCreatedAt` compose (AND-style) so
//     a `from`+`to` window narrows correctly.
//   * Malformed ISO input degrades to "no filter" (matches the
//     `parseIsoDateParam` contract in `routes/public-api.ts`) so a
//     stale browser tab can't lock the admin out of their own panel.
//   * An inverted window (`from > to`) returns zero rows rather than
//     silently swapping the bounds, which would mask an admin typo.
//
// We seed three events under ORG_A with a unique view-name tag, then
// stamp their `created_at` via a direct UPDATE so the assertions can
// pin on exact ISO bounds. Cleanup runs in `afterAll` (the existing
// org-scoped sweep at the top of the file also catches them).
describe("Task #530/481: shared-view audit history date-range filter (JSON)", () => {
  const DR_TAG = `dr530-${TAG}`;
  // Three well-spaced timestamps so a `from`+`to` window can land
  // strictly inside the middle row's neighbourhood without ambiguity.
  const T1 = "2024-01-10T00:00:00.000Z";
  const T2 = "2024-02-15T12:00:00.000Z";
  const T3 = "2024-03-20T23:59:59.000Z";
  let id1 = 0;
  let id2 = 0;
  let id3 = 0;

  const ourDrEvents = (events: EventRow[]) =>
    events.filter((e) => e.viewName.startsWith(DR_TAG));

  beforeAll(async () => {
    const sv = await import("../services/public-api/saved-views");
    const r1 = await exec<{ id: number }>(sql`
      INSERT INTO webhook_shared_view_events
        (org_id, actor_user_id, actor_name, view_name, action, target_user_id)
      VALUES (${ORG_A}, ${alexAId}, ${"Filter Alex"}, ${`${DR_TAG}-jan`}, 'updated', NULL)
      RETURNING id
    `);
    id1 = Number(r1.rows[0]!.id);
    const r2 = await exec<{ id: number }>(sql`
      INSERT INTO webhook_shared_view_events
        (org_id, actor_user_id, actor_name, view_name, action, target_user_id)
      VALUES (${ORG_A}, ${alexAId}, ${"Filter Alex"}, ${`${DR_TAG}-feb`}, 'updated', NULL)
      RETURNING id
    `);
    id2 = Number(r2.rows[0]!.id);
    const r3 = await exec<{ id: number }>(sql`
      INSERT INTO webhook_shared_view_events
        (org_id, actor_user_id, actor_name, view_name, action, target_user_id)
      VALUES (${ORG_A}, ${alexAId}, ${"Filter Alex"}, ${`${DR_TAG}-mar`}, 'updated', NULL)
      RETURNING id
    `);
    id3 = Number(r3.rows[0]!.id);
    // Stamp `created_at` to the well-known sentinels above so the
    // route-level filter is asserted against exact bounds.
    await exec(sql`UPDATE webhook_shared_view_events SET created_at = ${T1} WHERE id = ${id1}`);
    await exec(sql`UPDATE webhook_shared_view_events SET created_at = ${T2} WHERE id = ${id2}`);
    await exec(sql`UPDATE webhook_shared_view_events SET created_at = ${T3} WHERE id = ${id3}`);
    // Touch sv so the import isn't tree-shaken out of the test bundle
    // (also ensures bootstrap has run before the route is hit).
    void sv;
  });

  afterAll(async () => {
    try {
      await exec(sql`DELETE FROM webhook_shared_view_events WHERE id IN (${id1}, ${id2}, ${id3})`);
    } catch { /* best-effort */ }
  });

  // Pin the route to our three seeded rows so noise from earlier
  // describe blocks (which seed under ORG_A too) can't shift the
  // counts. Filter by viewName=DR_TAG so the panel + route exercise
  // the date filter on top of the view-name filter — exactly the
  // composition shape the panel ships with.
  const baseQs = `includeSelf=1&limit=100&viewName=${encodeURIComponent(DR_TAG)}`;

  it("afterCreatedAt narrows to rows on/after the bound (inclusive)", async () => {
    // Bound exactly at T2 — keeps Feb (==) and Mar (>), drops Jan.
    const feed = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${baseQs}&afterCreatedAt=${encodeURIComponent(T2)}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourDrEvents(feed.body.events as EventRow[]);
    const ids = ours.map((e) => e.id).sort((a, b) => a - b);
    expect(ids).toEqual([id2, id3].sort((a, b) => a - b));
    expect(feed.body.appliedFilters?.afterCreatedAt).toBe(new Date(T2).toISOString());
  });

  it("beforeCreatedAt narrows to rows on/before the bound (inclusive)", async () => {
    // Bound exactly at T2 — keeps Jan (<) and Feb (==), drops Mar.
    const feed = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${baseQs}&beforeCreatedAt=${encodeURIComponent(T2)}`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourDrEvents(feed.body.events as EventRow[]);
    const ids = ours.map((e) => e.id).sort((a, b) => a - b);
    expect(ids).toEqual([id1, id2].sort((a, b) => a - b));
    expect(feed.body.appliedFilters?.beforeCreatedAt).toBe(new Date(T2).toISOString());
  });

  it("afterCreatedAt + beforeCreatedAt combine into a closed window", async () => {
    // Window strictly inside [T1, T3] but inclusive of T2 on both
    // sides — only the Feb row survives.
    const feed = await request()
      .get(
        `/api/public-api/webhooks/saved-views/events?${baseQs}`
        + `&afterCreatedAt=${encodeURIComponent("2024-02-01T00:00:00.000Z")}`
        + `&beforeCreatedAt=${encodeURIComponent("2024-02-28T23:59:59.999Z")}`,
      )
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourDrEvents(feed.body.events as EventRow[]);
    expect(ours.map((e) => e.id)).toEqual([id2]);
  });

  it("malformed afterCreatedAt degrades to 'no filter' (parseIsoDateParam contract)", async () => {
    // A bogus value must NOT 400 the panel and must NOT silently
    // narrow the result — the route layer is expected to drop it.
    // The echoed `appliedFilters.afterCreatedAt` should come back null.
    const feed = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${baseQs}&afterCreatedAt=not-a-date`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourDrEvents(feed.body.events as EventRow[]);
    // All three seeded rows still come back — the malformed bound
    // didn't narrow anything.
    expect(ours.map((e) => e.id).sort((a, b) => a - b))
      .toEqual([id1, id2, id3].sort((a, b) => a - b));
    expect(feed.body.appliedFilters?.afterCreatedAt).toBeNull();
  });

  it("malformed beforeCreatedAt degrades to 'no filter' too", async () => {
    const feed = await request()
      .get(`/api/public-api/webhooks/saved-views/events?${baseQs}&beforeCreatedAt=garbage`)
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourDrEvents(feed.body.events as EventRow[]);
    expect(ours.map((e) => e.id).sort((a, b) => a - b))
      .toEqual([id1, id2, id3].sort((a, b) => a - b));
    expect(feed.body.appliedFilters?.beforeCreatedAt).toBeNull();
  });

  it("inverted window (from > to) returns zero rows rather than swapping bounds", async () => {
    // `from` is AFTER `to` — the SQL `created_at >= from AND
    // created_at <= to` evaluates to false for every row, so the
    // result must be empty. A regression that auto-swapped the bounds
    // would surface all three rows here.
    const feed = await request()
      .get(
        `/api/public-api/webhooks/saved-views/events?${baseQs}`
        + `&afterCreatedAt=${encodeURIComponent(T3)}`
        + `&beforeCreatedAt=${encodeURIComponent(T1)}`,
      )
      .set("Authorization", `Bearer ${alexAToken}`);
    expect(feed.status).toBe(200);
    const ours = ourDrEvents(feed.body.events as EventRow[]);
    expect(ours.length).toBe(0);
  });
});
