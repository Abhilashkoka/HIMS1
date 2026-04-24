import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #302: end-to-end round-trip test for the webhook saved-views
 * API.
 *
 * The sanitizer + scope/role guards are unit-tested in isolation, but
 * those tests don't touch Postgres, so a missing bootstrap, an
 * incorrect ON CONFLICT clause, or a per-user scoping bug would slip
 * past them. This test exercises the live HTTP routes against the real
 * DB to confirm the saved-views storage round-trips cleanly across two
 * distinct admins:
 *
 *   1. Each admin saves their own list via the bulk replace endpoint
 *      (the "Manage views" dialog flow).
 *   2. A subsequent GET for each admin returns only their own list —
 *      no cross-user leakage even within the same org.
 *   3. A second bulk save for admin A REPLACES the previous list
 *      rather than appending to it.
 *
 * Note on routes: the task description references the legacy
 * `/admin/webhook-saved-views` endpoints, which were retired in
 * Task #313 in favour of the per-row schema served from
 * `/public-api/webhooks/saved-views`. Those are the canonical
 * round-trip endpoints today and are what this test targets — the
 * round-trip property itself (per-user scoping, replace-not-append)
 * is unchanged by the storage migration.
 */

let app: any;
let request: any;

const TAG = `__svdv_rt__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_302;

let userAId = 0;
let userBId = 0;
let userAToken = "";
let userBToken = "";

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

function makeToken(userId: number, sessionId: number, username: string) {
  return jwt.sign(
    {
      userId,
      username,
      role: "org_admin",
      branchId: null,
      sessionId,
      orgId: ORG_ID,
    },
    JWT_SECRET,
    { expiresIn: "1h" },
  );
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  // Surface route-handler errors with their actual message — supertest
  // otherwise sees an opaque Express HTML 500 page.
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  const supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const { bootstrapSavedViews } = await import(
    "../services/public-api/saved-views"
  );
  await bootstrapSavedViews();

  const ua = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-a`}, 'x', ${`${TAG}-a`}, 'org_admin', NULL, true) RETURNING id
  `);
  userAId = Number((ua.rows[0] as any).id);
  const ub = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-b`}, 'x', ${`${TAG}-b`}, 'org_admin', NULL, true) RETURNING id
  `);
  userBId = Number((ub.rows[0] as any).id);

  const sa = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  userAToken = makeToken(userAId, Number((sa.rows[0] as any).id), `${TAG}-a`);
  userBToken = makeToken(userBId, Number((sb.rows[0] as any).id), `${TAG}-b`);

  // Clear any stale rows from a previous local run for the same synthetic org.
  await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG_ID}`);
    if (userAId || userBId) {
      await exec(sql`
        DELETE FROM auth_sessions
        WHERE user_id IN (${userAId}, ${userBId})
      `);
      await exec(sql`
        DELETE FROM auth_users
        WHERE id IN (${userAId}, ${userBId})
      `);
    }
  } catch {}
});

describe("Task #302: webhook saved views round-trip via the live API", () => {
  it("two distinct admins save different lists and only see their own on GET, and a second save replaces (not appends)", async () => {
    const aListV1 = [
      {
        name: "A: heavy webhooks",
        subSort: "bytes_desc",
        minMb: "50",
        minRows: "",
        subUrlQuery: "",
      },
      {
        name: "A: chatty rows",
        subSort: "rows_desc",
        minMb: "",
        minRows: "100",
        subUrlQuery: "",
      },
    ];
    const bList = [
      {
        name: "B: acme partner only",
        subSort: null,
        minMb: "",
        minRows: "",
        subUrlQuery: "acme.com",
      },
      {
        name: "B: stripe partner only",
        subSort: "url_asc",
        minMb: "",
        minRows: "",
        subUrlQuery: "stripe.com",
      },
      {
        name: "B: failing only",
        subSort: "bytes_asc",
        minMb: "1",
        minRows: "",
        subUrlQuery: "",
      },
    ];

    // ----- 1) Each admin PUTs (bulk-replaces) their own list. -----
    // The Manage-views dialog uses { replace: true, views } so the
    // entire list lands atomically; this is the closest analogue to a
    // PUT /webhook-saved-views in the per-row schema.
    const aSave = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ replace: true, views: aListV1 });
    expect(aSave.status).toBe(200);
    expect(
      (aSave.body.rows as Array<{ name: string }>).map((v) => v.name),
    ).toEqual(["A: heavy webhooks", "A: chatty rows"]);

    const bSave = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ replace: true, views: bList });
    expect(bSave.status).toBe(200);
    expect(
      (bSave.body.rows as Array<{ name: string }>).map((v) => v.name),
    ).toEqual([
      "B: acme partner only",
      "B: stripe partner only",
      "B: failing only",
    ]);

    // ----- 2) Per-user scoping: each GET returns only that user's list. -----
    const aGet = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userAToken}`);
    expect(aGet.status).toBe(200);
    const aNames = (aGet.body.rows as Array<{ name: string }>).map(
      (v) => v.name,
    );
    expect(aNames).toEqual(["A: heavy webhooks", "A: chatty rows"]);
    // Belt-and-braces: none of B's chip names should appear in A's GET.
    for (const bv of bList) {
      expect(aNames).not.toContain(bv.name);
    }
    // And A's stored author id is A's id, not B's — proves the row was
    // keyed by the authenticated user, not borrowed from someone else.
    for (const row of aGet.body.rows as Array<{ authorUserId: number }>) {
      expect(row.authorUserId).toBe(userAId);
    }

    const bGet = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(bGet.status).toBe(200);
    const bNames = (bGet.body.rows as Array<{ name: string }>).map(
      (v) => v.name,
    );
    expect(bNames).toEqual([
      "B: acme partner only",
      "B: stripe partner only",
      "B: failing only",
    ]);
    for (const av of aListV1) {
      expect(bNames).not.toContain(av.name);
    }
    for (const row of bGet.body.rows as Array<{ authorUserId: number }>) {
      expect(row.authorUserId).toBe(userBId);
    }

    // ----- 3) A second PUT replaces (not appends to) the first. -----
    // A entirely different list for admin A — one new chip and one
    // chip that did not exist before. If the upsert leaked into an
    // append, we'd see four rows; we must see exactly the two new ones.
    const aListV2 = [
      {
        name: "A: replaced — only this",
        subSort: "url_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "example.com",
      },
      {
        name: "A: replaced — and this",
        subSort: "rows_asc",
        minMb: "",
        minRows: "5",
        subUrlQuery: "",
      },
    ];
    const aReplace = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ replace: true, views: aListV2 });
    expect(aReplace.status).toBe(200);

    const aGet2 = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userAToken}`);
    expect(aGet2.status).toBe(200);
    const aNames2 = (aGet2.body.rows as Array<{ name: string }>).map(
      (v) => v.name,
    );
    expect(aNames2).toEqual([
      "A: replaced — only this",
      "A: replaced — and this",
    ]);
    expect(aNames2).not.toContain("A: heavy webhooks");
    expect(aNames2).not.toContain("A: chatty rows");

    // And admin B's list is unchanged by admin A's replace — final
    // proof that the replace path is correctly scoped to the caller
    // (no accidental cross-user wipe via a too-broad DELETE).
    const bGet2 = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(bGet2.status).toBe(200);
    expect(
      (bGet2.body.rows as Array<{ name: string }>).map((v) => v.name),
    ).toEqual([
      "B: acme partner only",
      "B: stripe partner only",
      "B: failing only",
    ]);
  });
});
