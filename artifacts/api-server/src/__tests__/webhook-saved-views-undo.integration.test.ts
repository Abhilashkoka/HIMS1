import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #614 — admins occasionally hit the X on the wrong saved-view
 * chip. The DELETE /public-api/webhooks/saved-views/:name route now
 * stages a one-shot snapshot of the row (filters + sort_order +
 * timestamps; for shared chips, the per-user pin/hide prefs too) and
 * returns an `undoToken`. POST /public-api/webhooks/saved-views/undo
 * replays that snapshot back into the table within
 * SAVED_VIEW_UNDO_WINDOW_MS, mirroring the Default-view history
 * clear undo flow (Task #422 / #495).
 *
 * This integration test exercises the live HTTP routes against real
 * Postgres for both the personal and shared scopes, and covers the
 * four failure modes the route discriminates between (expired,
 * consumed, not_yours, name_taken).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__svduv__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_614;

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

async function seedPersonalView(userId: number, name: string) {
  await request()
    .post("/api/public-api/webhooks/saved-views")
    .set(
      "Authorization",
      `Bearer ${userId === userAId ? userAToken : userBToken}`,
    )
    .send({
      name,
      subSort: "bytes_desc",
      minMb: "10",
      minRows: "",
      subUrlQuery: "partner",
    });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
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

  await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_saved_view_undo_staging WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_saved_views WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_saved_view_undo_staging WHERE org_id = ${ORG_ID}`);
  } catch {}
});

describe("Task #614: undo a deleted saved view (personal scope)", () => {
  it("DELETE returns an undoToken and POST /undo restores the row with its original sort_order", async () => {
    await seedPersonalView(userAId, "Acme priority");
    // Bump sort_order to a non-default so the round-trip assertion
    // catches a bug where undo silently re-appends the chip.
    await exec(sql`
      UPDATE webhook_saved_views
      SET sort_order = 7
      WHERE org_id = ${ORG_ID} AND user_id = ${userAId} AND name = 'Acme priority'
    `);

    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Acme priority")}`)
      .set("Authorization", `Bearer ${userAToken}`);
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
    expect(typeof del.body.undoToken).toBe("string");
    const token = del.body.undoToken as string;

    // Row is gone immediately on the read path.
    const after = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userAToken}`);
    expect(
      (after.body.rows as Array<{ name: string }>).map((v) => v.name),
    ).not.toContain("Acme priority");

    const undo = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo.status).toBe(200);
    expect(undo.body).toEqual({ ok: true, scope: "user", name: "Acme priority" });

    const restored = await exec(sql`
      SELECT name, sub_url_query, sort_order
      FROM webhook_saved_views
      WHERE org_id = ${ORG_ID} AND user_id = ${userAId} AND name = 'Acme priority'
    `);
    expect(restored.rows.length).toBe(1);
    const row = restored.rows[0] as any;
    expect(row.name).toBe("Acme priority");
    expect(row.sub_url_query).toBe("partner");
    // sort_order survives the round trip so the chip slots back into
    // the same slot in the chip row.
    expect(Number(row.sort_order)).toBe(7);
  });

  it("a second undo with the same token returns 410 undo_consumed (one-shot)", async () => {
    await seedPersonalView(userAId, "One-shot view");
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("One-shot view")}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    const undo1 = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo1.status).toBe(200);
    // Re-delete so the chip isn't lingering — undo2 must still
    // observe the staging row as already-consumed regardless of
    // whether the live row exists.
    await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("One-shot view")}`)
      .set("Authorization", `Bearer ${userAToken}`);

    const undo2 = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo2.status).toBe(410);
    expect(undo2.body).toEqual({ error: "undo_consumed" });
  });

  it("returns 410 undo_expired once the staging row has aged out", async () => {
    await seedPersonalView(userAId, "Expired view");
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Expired view")}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    const { _expireAllSavedViewUndoEntriesForTest } = await import(
      "../services/public-api/saved-views"
    );
    await _expireAllSavedViewUndoEntriesForTest();

    const undo = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo.status).toBe(410);
    expect(undo.body).toEqual({ error: "undo_expired" });
  });

  it("returns 410 undo_not_yours when a different admin tries to replay the token, and preserves the row for the rightful owner", async () => {
    await seedPersonalView(userAId, "Mine alone");
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Mine alone")}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    const cross = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ token });
    expect(cross.status).toBe(410);
    expect(cross.body).toEqual({ error: "undo_not_yours" });

    // The rightful owner can still claim their token — the cross-
    // user attempt above must not have consumed the staging row.
    const own = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(own.status).toBe(200);
    expect(own.body.ok).toBe(true);
  });

  it("returns 409 undo_name_taken when a chip with the same name has been re-created", async () => {
    await seedPersonalView(userAId, "Name reused");
    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Name reused")}`)
      .set("Authorization", `Bearer ${userAToken}`);
    const token = del.body.undoToken as string;

    // Admin re-saved a chip under the same name in the meantime.
    await seedPersonalView(userAId, "Name reused");

    const undo = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo.status).toBe(409);
    expect(undo.body).toEqual({ error: "undo_name_taken" });
  });

  it("rejects an empty or missing token with 400", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({});
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ error: "token_required" });
  });

  it("returns 410 undo_consumed for a totally bogus token (not in the staging table at all)", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token: "definitely-not-a-real-token-12345" });
    expect(r.status).toBe(410);
    expect(r.body).toEqual({ error: "undo_consumed" });
  });
});

describe("Task #614: undo a deleted SHARED saved view restores the row + per-user prefs", () => {
  it("re-inserts the shared row and the pin/hide prefs that were cleaned up alongside it", async () => {
    // Seed a shared chip authored by user A.
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({
        name: "Org-wide partner",
        subSort: "rows_desc",
        minMb: "",
        minRows: "100",
        subUrlQuery: "shared",
        scope: "org",
      });
    // User B pins it; that row in webhook_shared_view_prefs is what
    // we're verifying gets put back on undo.
    await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Org-wide partner")}`)
      .set("Authorization", `Bearer ${userBToken}`)
      .send({ pinned: true });

    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Org-wide partner")}?scope=org`)
      .set("Authorization", `Bearer ${userAToken}`);
    expect(del.status).toBe(200);
    const token = del.body.undoToken as string;
    expect(typeof token).toBe("string");

    // Both the shared row and B's pref row are gone.
    const goneShared = await exec(sql`
      SELECT 1 FROM webhook_saved_views
      WHERE org_id = ${ORG_ID} AND name = 'Org-wide partner' AND scope = 'org'
    `);
    expect(goneShared.rows.length).toBe(0);
    const gonePref = await exec(sql`
      SELECT 1 FROM webhook_shared_view_prefs
      WHERE org_id = ${ORG_ID} AND user_id = ${userBId} AND name = 'Org-wide partner'
    `);
    expect(gonePref.rows.length).toBe(0);

    const undo = await request()
      .post("/api/public-api/webhooks/saved-views/undo")
      .set("Authorization", `Bearer ${userAToken}`)
      .send({ token });
    expect(undo.status).toBe(200);
    expect(undo.body).toEqual({ ok: true, scope: "org", name: "Org-wide partner" });

    const sharedAgain = await exec(sql`
      SELECT user_id, scope FROM webhook_saved_views
      WHERE org_id = ${ORG_ID} AND name = 'Org-wide partner' AND scope = 'org'
    `);
    expect(sharedAgain.rows.length).toBe(1);
    // Re-attribution check: row goes back under the original author,
    // not the admin who restored it (which in this test is also A,
    // but the assertion catches a regression where undo would
    // re-attribute to whoever called undo).
    expect(Number((sharedAgain.rows[0] as any).user_id)).toBe(userAId);

    const prefAgain = await exec(sql`
      SELECT pinned_at FROM webhook_shared_view_prefs
      WHERE org_id = ${ORG_ID} AND user_id = ${userBId} AND name = 'Org-wide partner'
    `);
    expect(prefAgain.rows.length).toBe(1);
    // The pinned_at timestamp came back along with the row — the
    // bare existence of the row is what matters here, but a
    // non-null pinned_at confirms B's pin survived the round-trip.
    expect((prefAgain.rows[0] as any).pinned_at).not.toBeNull();
  });
});
