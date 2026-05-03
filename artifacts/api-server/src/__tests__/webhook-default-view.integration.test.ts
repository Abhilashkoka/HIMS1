import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";

/**
 * Task #306: Per-user "Default view" baseline is now persisted on the
 * server so an admin who sets a default on a laptop also sees it on
 * their tablet. This integration test exercises the live HTTP routes
 * against real Postgres:
 *
 *   GET    /api/public-api/webhooks/default-view
 *   PUT    /api/public-api/webhooks/default-view
 *   DELETE /api/public-api/webhooks/default-view
 *
 * It also asserts the per-user keying (userA cannot read userB's
 * default even within the same org).
 */

let app: any;
let request: any;
let supertest: any;

const TAG = `__dvdv__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_306;

let userAId = 0;
let userBId = 0;
let userATokenLaptop = "";
let userATokenTablet = "";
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
  app.use((err: any, _req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    console.error("ROUTE ERROR:", err?.message);
    res.status(500).json({ error: err?.message ?? "Internal error" });
  });
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const { bootstrapDefaultView } = await import(
    "../services/public-api/default-view"
  );
  await bootstrapDefaultView();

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

  const sa1 = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sa2 = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  userATokenLaptop = makeToken(userAId, Number((sa1.rows[0] as any).id), `${TAG}-a`);
  userATokenTablet = makeToken(userAId, Number((sa2.rows[0] as any).id), `${TAG}-a`);
  userBToken = makeToken(userBId, Number((sb.rows[0] as any).id), `${TAG}-b`);

  await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
  // Task #328 — also clear stale history rows from previous runs so
  // the keep-window assertions below don't see residual entries.
  await exec(sql`
    DELETE FROM webhook_default_view_history WHERE org_id = ${ORG_ID}
  `);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
  } catch {}
  // Task #328 — also clear the history table so the test org's row
  // count stays at zero across runs of the integration suite.
  try {
    await exec(sql`
      DELETE FROM webhook_default_view_history WHERE org_id = ${ORG_ID}
    `);
  } catch {}
  // Task #495 — drop any staging tokens the undo tests may have
  // left behind. Real tokens TTL out after 15s, but cleaning up
  // explicitly keeps the table empty between local re-runs.
  try {
    await exec(sql`
      DELETE FROM webhook_default_view_undo_staging WHERE org_id = ${ORG_ID}
    `);
  } catch {}
});

describe("Task #306: per-user webhook default view", () => {
  it("starts with no default for a fresh user", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(r.status).toBe(200);
    // Task #310 added updatedAt + deviceLabel siblings to `view`.
    // When the row doesn't exist, all three are null.
    expect(r.body).toEqual({
      view: null,
      updatedAt: null,
      deviceLabel: null,
    });
  });

  it("PUTs a default on the laptop and re-reads it from the tablet for the same admin", async () => {
    const view = {
      subSort: "bytes_desc",
      minMb: "50",
      minRows: "100",
      subUrlQuery: "acme.com",
      pageSize: 50,
    };
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send(view);
    expect(put.status).toBe(200);
    expect(put.body.view).toMatchObject(view);

    const tablet = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenTablet}`);
    expect(tablet.status).toBe(200);
    expect(tablet.body.view).toMatchObject(view);
  });

  it("upserts (overwrites) on a second PUT instead of creating a duplicate", async () => {
    const next = {
      subSort: "rows_asc",
      minMb: "",
      minRows: "10",
      subUrlQuery: "",
      pageSize: 25,
    };
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`)
      .send(next);
    expect(put.status).toBe(200);
    expect(put.body.view).toMatchObject(next);

    const get = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(get.body.view).toMatchObject(next);
  });

  it("does not leak userA's default to userB in the same org", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userBToken}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      view: null,
      updatedAt: null,
      deviceLabel: null,
    });
  });

  it("sanitises an invalid sort / page size to safe defaults", async () => {
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userBToken}`)
      .send({
        subSort: "nonsense_sort",
        minMb: "not-a-number",
        minRows: "-5",
        subUrlQuery: 12345,
        pageSize: 7,
      });
    expect(put.status).toBe(200);
    expect(put.body.view).toEqual({
      subSort: null,
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      pageSize: 25,
    });
  });

  it("DELETEs the default and reads back null", async () => {
    const del = await request()
      .delete("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });

    const get = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(get.body).toEqual({
      view: null,
      updatedAt: null,
      deviceLabel: null,
    });
  });

  it("DELETE is idempotent (no 404 on already-empty)", async () => {
    const del = await request()
      .delete("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userATokenLaptop}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ ok: true });
  });

  it("Task #310: PUT records updatedAt + a friendly device label parsed from the User-Agent", async () => {
    // Use a fresh user so prior tests don't pollute the assertions.
    const ua = await exec(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-c`}, 'x', ${`${TAG}-c`}, 'org_admin', NULL, true) RETURNING id
    `);
    const userCId = Number((ua.rows[0] as any).id);
    const sa = await exec(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userCId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const userCToken = makeToken(userCId, Number((sa.rows[0] as any).id), `${TAG}-c`);

    // Mac Chrome UA → "Chrome on Mac"; the route should record both
    // updated_at (within the test window) and the parsed label.
    const before = Date.now();
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userCToken}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      )
      .send({
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(put.status).toBe(200);
    expect(put.body.deviceLabel).toBe("Chrome on Mac");
    expect(typeof put.body.updatedAt).toBe("string");
    const putAt = new Date(put.body.updatedAt).getTime();
    expect(putAt).toBeGreaterThanOrEqual(before - 1000);
    expect(putAt).toBeLessThanOrEqual(Date.now() + 1000);

    // GET surfaces the same metadata so a second device can render the
    // "Set N hours ago from <device>" tooltip on the chip.
    const get = await request()
      .get("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userCToken}`);
    expect(get.body.deviceLabel).toBe("Chrome on Mac");
    expect(get.body.updatedAt).toBe(put.body.updatedAt);

    // Overwriting from another device updates the label and bumps
    // updated_at, which is the whole point of the feature.
    const put2 = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userCToken}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      )
      .send({
        subSort: "rows_desc",
        minMb: "",
        minRows: "5",
        subUrlQuery: "",
        pageSize: 50,
      });
    expect(put2.status).toBe(200);
    expect(put2.body.deviceLabel).toBe("Safari on iPad");
    expect(new Date(put2.body.updatedAt).getTime())
      .toBeGreaterThanOrEqual(putAt);
  });

  it("Task #310: stores null deviceLabel when the User-Agent is missing or unparseable", async () => {
    const ua = await exec(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-d`}, 'x', ${`${TAG}-d`}, 'org_admin', NULL, true) RETURNING id
    `);
    const userDId = Number((ua.rows[0] as any).id);
    const sa = await exec(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userDId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const userDToken = makeToken(userDId, Number((sa.rows[0] as any).id), `${TAG}-d`);

    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${userDToken}`)
      .set("User-Agent", "totally-opaque-cli/1.2.3")
      .send({
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(put.status).toBe(200);
    expect(put.body.deviceLabel).toBeNull();
    expect(typeof put.body.updatedAt).toBe("string");
  });

  it("rejects unauthenticated requests", async () => {
    const r1 = await request().get("/api/public-api/webhooks/default-view");
    expect([401, 403]).toContain(r1.status);
    const r2 = await request()
      .put("/api/public-api/webhooks/default-view")
      .send({ subSort: null, minMb: "", minRows: "", subUrlQuery: "", pageSize: 25 });
    expect([401, 403]).toContain(r2.status);
    const r3 = await request().delete("/api/public-api/webhooks/default-view");
    expect([401, 403]).toContain(r3.status);
    const r4 = await request().get(
      "/api/public-api/webhooks/default-view/history",
    );
    expect([401, 403]).toContain(r4.status);
  });

  // ── Task #346: optimistic concurrency on PUT /default-view ───────────
  // The chip lives on a per-admin row, but a single admin can have the
  // page open in two tabs (laptop + tablet). Without OCC, the second
  // PUT silently clobbers whatever the first PUT just saved. Mirror
  // the saved-views OCC affordance: clients send `expectedUpdatedAt`
  // (the watermark from the GET they last loaded), the server only
  // touches the row when the watermark still matches, and otherwise
  // returns 409 with the current authoritative bundle so the UI can
  // open a compare-and-pick modal.

  describe("OCC (optimistic concurrency) — Task #346", () => {
    it("matching expectedUpdatedAt updates the row and bumps the watermark", async () => {
      await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
      // Seed a baseline so the second call is an UPDATE, not an INSERT.
      const seed = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({ subSort: "bytes_desc", minMb: "1", minRows: "10", subUrlQuery: "x", pageSize: 25 });
      expect(seed.status).toBe(200);
      const seedUpdatedAt = seed.body.updatedAt as string;
      expect(seedUpdatedAt).toBeTruthy();

      const r = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenTablet}`)
        .send({
          subSort: "rows_desc",
          minMb: "2",
          minRows: "20",
          subUrlQuery: "y",
          pageSize: 50,
          expectedUpdatedAt: seedUpdatedAt,
        });
      expect(r.status).toBe(200);
      expect(r.body.view.subSort).toBe("rows_desc");
      expect(r.body.view.pageSize).toBe(50);
      expect(r.body.updatedAt).toBeTruthy();
      // Watermark must have moved forward (strictly greater).
      expect(new Date(r.body.updatedAt).getTime()).toBeGreaterThan(
        new Date(seedUpdatedAt).getTime(),
      );
    });

    it("stale expectedUpdatedAt returns 409 with the current authoritative bundle", async () => {
      await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
      // Both tabs load the same baseline.
      const seed = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({ subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "", pageSize: 25 });
      expect(seed.status).toBe(200);
      const sharedToken = seed.body.updatedAt as string;

      // Tablet wins the race first.
      const tabletWins = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenTablet}`)
        .send({
          subSort: "rows_desc",
          minMb: "5",
          minRows: "",
          subUrlQuery: "tablet",
          pageSize: 100,
          expectedUpdatedAt: sharedToken,
        });
      expect(tabletWins.status).toBe(200);
      const tabletWatermark = tabletWins.body.updatedAt as string;
      expect(new Date(tabletWatermark).getTime()).toBeGreaterThan(
        new Date(sharedToken).getTime(),
      );

      // Laptop submits with the stale watermark — must 409 and surface
      // the tablet's saved row so the UI can render the diff.
      const laptopLoses = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({
          subSort: "url_asc",
          minMb: "9",
          minRows: "9",
          subUrlQuery: "laptop",
          pageSize: 25,
          expectedUpdatedAt: sharedToken,
        });
      expect(laptopLoses.status).toBe(409);
      expect(laptopLoses.body.error).toBe("stale_default_view");
      expect(laptopLoses.body.current).toBeTruthy();
      expect(laptopLoses.body.current.view.subSort).toBe("rows_desc");
      expect(laptopLoses.body.current.view.subUrlQuery).toBe("tablet");
      expect(laptopLoses.body.current.view.pageSize).toBe(100);
      expect(laptopLoses.body.current.updatedAt).toBe(tabletWatermark);

      // The losing PUT must NOT have mutated the row.
      const verify = await request()
        .get("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`);
      expect(verify.status).toBe(200);
      expect(verify.body.view.subSort).toBe("rows_desc");
      expect(verify.body.view.subUrlQuery).toBe("tablet");
      expect(verify.body.view.pageSize).toBe(100);
      expect(verify.body.updatedAt).toBe(tabletWatermark);
    });

    it("expectedUpdatedAt against a deleted row returns 409 with current.view=null", async () => {
      await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
      // Tab loaded a row that another tab has since cleared.
      const seed = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({ subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "", pageSize: 25 });
      expect(seed.status).toBe(200);
      const staleToken = seed.body.updatedAt as string;

      const cleared = await request()
        .delete("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenTablet}`);
      expect([200, 204]).toContain(cleared.status);

      const r = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({
          subSort: "rows_desc",
          minMb: "",
          minRows: "",
          subUrlQuery: "",
          pageSize: 25,
          expectedUpdatedAt: staleToken,
        });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe("stale_default_view");
      expect(r.body.current).toBeTruthy();
      expect(r.body.current.view).toBeNull();
      expect(r.body.current.updatedAt).toBeNull();
    });

    it("omitting expectedUpdatedAt keeps legacy last-write-wins behaviour", async () => {
      await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
      // First save creates the row; legacy clients have no token to send.
      const r1 = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({ subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "", pageSize: 25 });
      expect(r1.status).toBe(200);

      // Second save from a "legacy" client also omits the token — must
      // still succeed (200), overwriting whatever's there. This keeps
      // older bundled JS from breaking the moment OCC ships.
      const r2 = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenTablet}`)
        .send({ subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "", pageSize: 50 });
      expect(r2.status).toBe(200);
      expect(r2.body.view.subSort).toBe("rows_desc");
      expect(r2.body.view.pageSize).toBe(50);
    });

    it("DELETE remains last-write-wins (no OCC token surface)", async () => {
      await exec(sql`DELETE FROM webhook_default_views WHERE org_id = ${ORG_ID}`);
      const seed = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({ subSort: "bytes_desc", minMb: "", minRows: "", subUrlQuery: "", pageSize: 25 });
      expect(seed.status).toBe(200);

      const r = await request()
        .delete("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenTablet}`);
      expect([200, 204]).toContain(r.status);
    });
  });

  // Task #463: Task #354 added Branch and Event-count column sorts to the
  // Active subscriptions table on top of the existing Storage / URL sorts.
  // Task #410 fixed the shared-views allow-list for both new sorts and
  // covered them with a round-trip test in
  // `webhook-saved-views-shared.integration.test.ts`, but the personal
  // default-view normalize was only updated for `branch_*` — `events_*`
  // was silently dropped to null on PUT, so an admin who set their default
  // while sorted by Event count landed on the table's fallback sort the
  // next time they opened the page on a fresh device. Round-trip both
  // `branch_*` and `events_*` through PUT (save) -> GET (reload on a
  // second device) so a future trim of `VALID_SORTS` fails loudly here.
  it("Branch and Events default-view sorts round-trip through PUT -> GET", async () => {
    const sorts = ["branch_asc", "branch_desc", "events_asc", "events_desc"] as const;

    for (const subSort of sorts) {
      // Start clean so each iteration's GET reflects this iteration's PUT
      // and not a leftover row from an earlier loop.
      await exec(sql`
        DELETE FROM webhook_default_views
        WHERE org_id = ${ORG_ID} AND user_id = ${userAId}
      `);

      const put = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenLaptop}`)
        .send({
          subSort,
          minMb: "",
          minRows: "",
          subUrlQuery: "",
          pageSize: 25,
        });
      expect(put.status).toBe(200);
      expect(put.body.view?.subSort, `PUT must preserve ${subSort}`).toBe(subSort);

      // Re-read from a different session for the same admin — this is the
      // "open the Webhooks page on a new device" path the bug describes.
      const get = await request()
        .get("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${userATokenTablet}`);
      expect(get.status).toBe(200);
      expect(get.body.view?.subSort, `GET must restore ${subSort}`).toBe(subSort);
    }
  });
});

/**
 * Task #328: history of overwrites + clears so admins can see the
 * last few baselines they had on their Default view chip and one-
 * click restore them. The integration test exercises the round-trip
 * against real Postgres:
 *
 *   GET /api/public-api/webhooks/default-view/history
 *
 * and asserts the side-effects on the live setDefaultView /
 * clearDefaultView routes (a row is archived on every overwrite/clear,
 * the list is per-user, and the keep-window caps the row count).
 */
describe("Task #328: webhook default view history", () => {
  // Each test gets its own user so prior history doesn't leak across
  // assertions — the prune logic only kicks in inside one user's
  // window, so isolating users is the cleanest way to keep counts
  // deterministic.
  async function makeUserAndToken(suffix: string) {
    const u = await exec(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-h-${suffix}`}, 'x', ${`${TAG}-h-${suffix}`}, 'org_admin', NULL, true)
      RETURNING id
    `);
    const userId = Number((u.rows[0] as any).id);
    const s = await exec(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const token = makeToken(userId, Number((s.rows[0] as any).id), `${TAG}-h-${suffix}`);
    return { userId, token };
  }

  it("returns an empty list for a user with no history", async () => {
    const { token } = await makeUserAndToken("empty");
    const r = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);
    // Task #421: GET now also returns `total` so the dialog can
    // surface a "+N more" hint and the "Clear history" confirm can
    // spell out the real blast radius. Empty list → total=0.
    expect(r.body).toEqual({ rows: [], total: 0 });
  });

  it("does NOT archive the very first PUT (there's nothing to remember)", async () => {
    const { token } = await makeUserAndToken("first");
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      )
      .send({
        subSort: "bytes_desc",
        minMb: "",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(put.status).toBe(200);
    const hist = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${token}`);
    expect(hist.status).toBe(200);
    expect(hist.body.rows).toEqual([]);
  });

  it("archives the previous default on overwrite (PUT after PUT)", async () => {
    const { token } = await makeUserAndToken("overwrite");
    // First PUT establishes a baseline. UA → "Chrome on Mac".
    const firstPut = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      )
      .send({
        subSort: "bytes_desc",
        minMb: "100",
        minRows: "",
        subUrlQuery: "acme.com",
        pageSize: 50,
      });
    expect(firstPut.status).toBe(200);
    const firstUpdatedAt = firstPut.body.updatedAt as string;
    expect(typeof firstUpdatedAt).toBe("string");

    // Second PUT overwrites — the FIRST baseline should land in
    // history with its original updated_at as `setAt` and "Chrome on
    // Mac" as deviceLabel (NOT the second PUT's UA).
    const secondPut = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      )
      .send({
        subSort: "rows_asc",
        minMb: "",
        minRows: "10",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(secondPut.status).toBe(200);

    const hist = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${token}`);
    expect(hist.status).toBe(200);
    expect(hist.body.rows).toHaveLength(1);
    const entry = hist.body.rows[0];
    expect(entry.deviceLabel).toBe("Chrome on Mac");
    expect(entry.setAt).toBe(firstUpdatedAt);
    expect(entry.view).toMatchObject({
      subSort: "bytes_desc",
      minMb: "100",
      minRows: "",
      subUrlQuery: "acme.com",
      pageSize: 50,
    });
    expect(typeof entry.id).toBe("number");
  });

  it("archives the previous default on DELETE (clearDefaultView)", async () => {
    const { token } = await makeUserAndToken("clear");
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`)
      .set(
        "User-Agent",
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Firefox/124.0",
      )
      .send({
        subSort: "url_asc",
        minMb: "5",
        minRows: "1",
        subUrlQuery: "partner.test",
        pageSize: 100,
      });
    expect(put.status).toBe(200);
    const setAt = put.body.updatedAt as string;

    const del = await request()
      .delete("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(200);

    const hist = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${token}`);
    expect(hist.status).toBe(200);
    expect(hist.body.rows).toHaveLength(1);
    expect(hist.body.rows[0].setAt).toBe(setAt);
    expect(hist.body.rows[0].deviceLabel).toBe("Firefox on Linux");
    expect(hist.body.rows[0].view).toMatchObject({
      subSort: "url_asc",
      minMb: "5",
      minRows: "1",
      subUrlQuery: "partner.test",
      pageSize: 100,
    });
  });

  it("DELETE on an empty default does not archive anything", async () => {
    const { token } = await makeUserAndToken("clear-empty");
    const del = await request()
      .delete("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(200);
    const hist = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${token}`);
    expect(hist.body.rows).toEqual([]);
  });

  it("returns rows newest-first and respects the ?limit query param", async () => {
    const { token } = await makeUserAndToken("order");
    // Three overwrites → two history entries (the very first PUT
    // doesn't archive anything, since there was nothing to remember).
    for (const ms of ["10", "20", "30"]) {
      const r = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${token}`)
        .send({
          subSort: "bytes_desc",
          minMb: ms,
          minRows: "",
          subUrlQuery: "",
          pageSize: 25,
        });
      expect(r.status).toBe(200);
    }
    const hist = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${token}`);
    expect(hist.body.rows).toHaveLength(2);
    // Newest-first: the LAST archive (minMb=20) sits above the first
    // archive (minMb=10).
    expect(hist.body.rows[0].view.minMb).toBe("20");
    expect(hist.body.rows[1].view.minMb).toBe("10");

    const limited = await request()
      .get("/api/public-api/webhooks/default-view/history?limit=1")
      .set("Authorization", `Bearer ${token}`);
    expect(limited.body.rows).toHaveLength(1);
    expect(limited.body.rows[0].view.minMb).toBe("20");
  });

  it("does not leak one user's history to another user in the same org", async () => {
    const a = await makeUserAndToken("leak-a");
    const b = await makeUserAndToken("leak-b");
    // userA writes + overwrites so A has one history row.
    for (const ms of ["1", "2"]) {
      await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${a.token}`)
        .send({
          subSort: "bytes_desc",
          minMb: ms,
          minRows: "",
          subUrlQuery: "",
          pageSize: 25,
        });
    }
    const histB = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${b.token}`);
    expect(histB.body.rows).toEqual([]);
    const histA = await request()
      .get("/api/public-api/webhooks/default-view/history")
      .set("Authorization", `Bearer ${a.token}`);
    expect(histA.body.rows).toHaveLength(1);
  });

  it("does NOT prune rows that are <30 days old, even when there are more than 10 of them", async () => {
    // The keep-window is "top 10 OR newer than 30 days, whichever is
    // larger" — so a busy admin who tweaks their default several times
    // a day stays under the cap by virtue of the 30-day floor, and we
    // only ever drop genuinely stale rows. Asserting this directly is
    // important so a future "tighten the cap to a hard 10" refactor
    // doesn't silently delete history the admin still expects to see.
    const { token, userId } = await makeUserAndToken("recent-burst");
    for (let i = 0; i < 15; i++) {
      const r = await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${token}`)
        .send({
          subSort: "bytes_desc",
          minMb: String(i),
          minRows: "",
          subUrlQuery: "",
          pageSize: 25,
        });
      expect(r.status).toBe(200);
    }
    // 15 PUTs → 14 archive rows (the very first PUT had nothing to
    // archive). All <30 days old, so all 14 survive.
    const countRow = await exec(sql`
      SELECT COUNT(*)::int AS n FROM webhook_default_view_history
      WHERE org_id = ${ORG_ID} AND user_id = ${userId}
    `);
    expect(Number((countRow.rows[0] as any).n)).toBe(14);

    // The dialog itself only renders ~5 — assert the route's limit
    // clamp picks the five newest off the top.
    const hist = await request()
      .get("/api/public-api/webhooks/default-view/history?limit=5")
      .set("Authorization", `Bearer ${token}`);
    expect(hist.body.rows.map((r: any) => r.view.minMb))
      .toEqual(["13", "12", "11", "10", "9"]);
    // Task #421 — `total` reports the unfiltered archive count
    // even when `rows` is capped. Without this the "Clear history"
    // confirm would understate the blast radius and the "+N more"
    // hint would never light up.
    expect(hist.body.total).toBe(14);
  });

  it("returns total=rows.length when the cap isn't reached (Task #421)", async () => {
    // When the table holds fewer than `limit` rows, total and
    // rows.length agree — i.e. no "+N more" hint is needed and the
    // "Remove all N changes" confirm naturally matches what the
    // admin can see in the dialog.
    const { token } = await makeUserAndToken("total-undercap");
    for (const ms of ["1", "2", "3"]) {
      await request()
        .put("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${token}`)
        .send({
          subSort: "bytes_desc",
          minMb: ms,
          minRows: "",
          subUrlQuery: "",
          pageSize: 25,
        });
    }
    const hist = await request()
      .get("/api/public-api/webhooks/default-view/history?limit=5")
      .set("Authorization", `Bearer ${token}`);
    // Three PUTs → two archive rows (the very first PUT had nothing
    // to archive). limit=5 so rows.length === total === 2.
    expect(hist.body.rows).toHaveLength(2);
    expect(hist.body.total).toBe(2);
  });

  it("prunes rows >30 days old down to the top-10 most recent on the next archive", async () => {
    // The "top-10" arm of the keep-window only kicks in for rows
    // outside the 30-day floor: an admin who hasn't touched their
    // default in months should still see the breadcrumb of their old
    // baseline, but an admin who churned 50 times last quarter
    // shouldn't accumulate forever.
    const { token, userId } = await makeUserAndToken("ancient-burst");
    // Seed 15 ancient archive rows directly — beyond the 30-day floor
    // so they're prune candidates the next time anything triggers a
    // sweep. set_at is staggered so we can predict which ones survive
    // the top-10 cut.
    for (let i = 0; i < 15; i++) {
      await exec(sql`
        INSERT INTO webhook_default_view_history
          (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
           page_size, device_label, set_at, archived_at)
        VALUES
          (${ORG_ID}, ${userId}, 'bytes_desc', ${`old${i}`}, '', '', 25,
           'Chrome on Mac',
           NOW() - interval '60 days' - (${i} || ' minutes')::interval,
           NOW() - interval '60 days')
      `);
    }
    // First PUT for this user → no live row to archive, but the prune
    // step still runs unconditionally and trims the ancient pile down
    // to 10.
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`)
      .send({
        subSort: "bytes_desc",
        minMb: "live",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(put.status).toBe(200);
    const countRow = await exec(sql`
      SELECT COUNT(*)::int AS n FROM webhook_default_view_history
      WHERE org_id = ${ORG_ID} AND user_id = ${userId}
    `);
    expect(Number((countRow.rows[0] as any).n)).toBe(10);
    // The 10 newest of the ancient pile are old0..old9 (set_at
    // descends as i ascends because we subtract more minutes for
    // larger i).
    const survivors = await exec(sql`
      SELECT min_mb FROM webhook_default_view_history
      WHERE org_id = ${ORG_ID} AND user_id = ${userId}
      ORDER BY set_at DESC, id DESC
    `);
    expect((survivors.rows as any[]).map((r) => r.min_mb)).toEqual(
      ["old0", "old1", "old2", "old3", "old4",
       "old5", "old6", "old7", "old8", "old9"],
    );
  });

  // ── Task #369: DELETE /default-view/history (Clear history) ──────────
  // The Manage views dialog gets a "Clear history" affordance behind
  // an AlertDialog so admins who cycled through several drafts can
  // dismiss the breadcrumb trail rather than wait for the 30-day
  // prune. The route MUST be strictly per-user (one admin's clear
  // never wipes another admin's rows in the same org) and MUST be
  // idempotent (a confirm-then-confirm-again sequence still 200s).
  describe("DELETE /default-view/history — Task #369", () => {
    it("wipes every archived row for the calling user and returns the count", async () => {
      const { token, userId } = await makeUserAndToken("clear-mine");
      // Two PUTs → one archived row. Confirm the precondition before
      // we exercise the wipe path itself.
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      const before = await exec(sql`
        SELECT COUNT(*)::int AS n FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${userId}
      `);
      expect(Number((before.rows[0] as any).n)).toBe(1);

      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(del.status).toBe(200);
      // Task #422: a successful wipe also returns a one-shot undo
      // token. The exact value is opaque (random), so just assert
      // the shape — `undoToken` is a non-empty string.
      expect(del.body.ok).toBe(true);
      expect(del.body.cleared).toBe(1);
      expect(typeof del.body.undoToken).toBe("string");
      expect(del.body.undoToken.length).toBeGreaterThan(0);

      // History list goes back to empty for the calling user.
      const hist = await request()
        .get("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(hist.status).toBe(200);
      expect(hist.body.rows).toEqual([]);
    });

    it("does NOT touch the live Default-view row — only archives are wiped", async () => {
      const { token, userId } = await makeUserAndToken("clear-keeps-live");
      // Two PUTs leaves one archive row AND a live row.
      for (const ms of ["10", "20"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${token}`)
          .send({
            subSort: "rows_asc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 50,
          });
      }
      const liveBefore = await exec(sql`
        SELECT min_mb FROM webhook_default_views
        WHERE org_id = ${ORG_ID} AND user_id = ${userId}
      `);
      expect((liveBefore.rows[0] as any).min_mb).toBe("20");

      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(del.status).toBe(200);

      // Live row still says 20 — the admin's current default is
      // untouched, only their breadcrumb trail was cleared.
      const liveAfter = await exec(sql`
        SELECT min_mb FROM webhook_default_views
        WHERE org_id = ${ORG_ID} AND user_id = ${userId}
      `);
      expect((liveAfter.rows[0] as any).min_mb).toBe("20");
      const get = await request()
        .get("/api/public-api/webhooks/default-view")
        .set("Authorization", `Bearer ${token}`);
      expect(get.body.view).toMatchObject({ minMb: "20" });
    });

    it("is per-user — clearing user A does not touch user B's history rows in the same org", async () => {
      const a = await makeUserAndToken("clear-iso-a");
      const b = await makeUserAndToken("clear-iso-b");
      // Both users build up history (two PUTs each → one archive each).
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${a.token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      for (const ms of ["3", "4"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${b.token}`)
          .send({
            subSort: "rows_asc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 50,
          });
      }
      // Sanity: each user has exactly one archive row.
      const aBefore = await exec(sql`
        SELECT COUNT(*)::int AS n FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${a.userId}
      `);
      const bBefore = await exec(sql`
        SELECT COUNT(*)::int AS n FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${b.userId}
      `);
      expect(Number((aBefore.rows[0] as any).n)).toBe(1);
      expect(Number((bBefore.rows[0] as any).n)).toBe(1);

      // User A clears — user B's archive must stay intact.
      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${a.token}`);
      expect(del.status).toBe(200);
      expect(del.body.cleared).toBe(1);

      const aAfter = await exec(sql`
        SELECT COUNT(*)::int AS n FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${a.userId}
      `);
      const bAfter = await exec(sql`
        SELECT COUNT(*)::int AS n FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${b.userId}
      `);
      expect(Number((aAfter.rows[0] as any).n)).toBe(0);
      expect(Number((bAfter.rows[0] as any).n)).toBe(1);
      // And user B's history list still surfaces the row through the
      // GET — proving the per-user keying isn't just at the table
      // level but flows through the route.
      const histB = await request()
        .get("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${b.token}`);
      expect(histB.body.rows).toHaveLength(1);
      expect(histB.body.rows[0].view.minMb).toBe("3");
    });

    it("is idempotent — calling clear twice in a row still 200s and returns cleared=0 on the second call", async () => {
      const { token } = await makeUserAndToken("clear-idem");
      // Build up one archive row first so the first DELETE has work
      // to do — that lets us assert the count delta cleanly.
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      const first = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(first.status).toBe(200);
      expect(first.body.cleared).toBe(1);

      const second = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(second.status).toBe(200);
      expect(second.body.cleared).toBe(0);
    });

    it("on a user who never had any history, returns 200 + cleared=0", async () => {
      const { token } = await makeUserAndToken("clear-fresh");
      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(del.status).toBe(200);
      // Task #422: an empty wipe has nothing to bring back, so
      // `undoToken` is null and the UI suppresses the Undo button.
      expect(del.body).toEqual({ ok: true, cleared: 0, undoToken: null });
    });

    it("rejects unauthenticated DELETE requests with 401 or 403", async () => {
      const r = await request().delete(
        "/api/public-api/webhooks/default-view/history",
      );
      expect([401, 403]).toContain(r.status);
    });
  });

  // ── Task #422: POST /default-view/history/undo (Undo Clear) ──────────
  // The Manage views dialog now shows a toast with "Undo" after a
  // successful wipe so admins who confirmed reflexively can rescue
  // their breadcrumb trail. The route MUST:
  //   - re-insert exactly the rows that were just cleared (preserving
  //     set_at / archived_at so the history list looks identical)
  //   - reject tokens that have expired or never existed (HTTP 410)
  //   - reject tokens that belong to a different admin (HTTP 410)
  //   - be single-use (a doubled click can't double-restore)
  describe("POST /default-view/history/undo — Task #422", () => {
    it("restores the archived rows when called with a fresh token", async () => {
      const { token, userId } = await makeUserAndToken("undo-restore");
      // Two PUTs → one archive row to wipe.
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      const histBefore = await request()
        .get("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(histBefore.body.rows).toHaveLength(1);
      const archivedSnapshot = histBefore.body.rows[0];

      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(del.body.cleared).toBe(1);
      const undoToken: string = del.body.undoToken;
      expect(undoToken).toBeTruthy();

      // Undo brings the row back.
      const undo = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({ token: undoToken });
      expect(undo.status).toBe(200);
      expect(undo.body).toEqual({ ok: true, restored: 1 });

      // History list shows the same archived snapshot again, with
      // the same `setAt`, `view`, and `deviceLabel` — only the
      // synthetic `id` may change because BIGSERIAL allocates a
      // new one on the re-INSERT.
      const histAfter = await request()
        .get("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      expect(histAfter.body.rows).toHaveLength(1);
      expect(histAfter.body.rows[0].view).toEqual(archivedSnapshot.view);
      expect(histAfter.body.rows[0].setAt).toEqual(archivedSnapshot.setAt);
      expect(histAfter.body.rows[0].deviceLabel).toEqual(
        archivedSnapshot.deviceLabel,
      );

      // And the underlying row count for the user is back to 1.
      const after = await exec(sql`
        SELECT COUNT(*)::int AS n FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${userId}
      `);
      expect(Number((after.rows[0] as any).n)).toBe(1);
    });

    it("is single-use — a second undo with the same token returns 410", async () => {
      const { token } = await makeUserAndToken("undo-once");
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      const undoToken: string = del.body.undoToken;

      const first = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({ token: undoToken });
      expect(first.status).toBe(200);

      const second = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({ token: undoToken });
      // Task #540: a second undo with a token whose staging row was
      // claimed by the first call surfaces as `undo_consumed`, not
      // `undo_expired` — the wall-clock window hasn't moved, the
      // row is just gone. Distinct error code lets the toast tell
      // the admin what really happened.
      expect(second.status).toBe(410);
      expect(second.body.error).toBe("undo_consumed");
    });

    it("rejects undo with a token that belongs to a different admin", async () => {
      const a = await makeUserAndToken("undo-iso-a");
      const b = await makeUserAndToken("undo-iso-b");
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${a.token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${a.token}`);
      const undoToken: string = del.body.undoToken;

      // User B tries to claim user A's wipe — the per-user gate on
      // the service refuses, returning 410. User A's history stays
      // empty (the undo never ran). Task #540: the cross-user case
      // gets its own error code (`undo_not_yours`) so the toast
      // doesn't tell user B "expired" when the row is actually
      // sitting there ready to go for someone else.
      const replay = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${b.token}`)
        .send({ token: undoToken });
      expect(replay.status).toBe(410);
      expect(replay.body.error).toBe("undo_not_yours");

      const histA = await request()
        .get("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${a.token}`);
      expect(histA.body.rows).toEqual([]);

      // User A can still consume their own token after the failed
      // cross-user replay (the bad attempt didn't burn the token).
      const ownUndo = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${a.token}`)
        .send({ token: undoToken });
      expect(ownUndo.status).toBe(200);
      expect(ownUndo.body.restored).toBe(1);
    });

    it("returns 410 once the undo window has expired", async () => {
      const { token } = await makeUserAndToken("undo-expired");
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      const del = await request()
        .delete("/api/public-api/webhooks/default-view/history")
        .set("Authorization", `Bearer ${token}`);
      const undoToken: string = del.body.undoToken;

      // Force the staged entry past its expiry without sleeping the
      // real 15-second window.
      const { _expireAllUndoEntriesForTest } = await import(
        "../services/public-api/default-view"
      );
      await _expireAllUndoEntriesForTest();

      const undo = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({ token: undoToken });
      expect(undo.status).toBe(410);
      expect(undo.body.error).toBe("undo_expired");
    });

    it("returns 400 when no token is supplied", async () => {
      const { token } = await makeUserAndToken("undo-no-token");
      const undo = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({});
      expect(undo.status).toBe(400);
      expect(undo.body.error).toBe("token_required");
    });

    it("returns 410 for a token that never existed", async () => {
      const { token } = await makeUserAndToken("undo-bogus");
      const undo = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({ token: "this-token-was-never-issued" });
      // Task #540: a token that was never staged surfaces as
      // `undo_consumed` (the staging row is "really gone"). The
      // client can't tell "never existed" from "already used"
      // apart and shouldn't need to — both mean the same thing
      // to the toast copy.
      expect(undo.status).toBe(410);
      expect(undo.body.error).toBe("undo_consumed");
    });

    it("rejects unauthenticated undo POSTs with 401 or 403", async () => {
      const r = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .send({ token: "x" });
      expect([401, 403]).toContain(r.status);
    });

    // Task #495: the undo staging used to live in a per-process Map,
    // so an API restart (or a load-balancer flip to a second
    // instance) during the 10s window would invalidate the in-flight
    // token even though the wall-clock window hadn't elapsed.
    // Persisting the staging in a shared table fixes that — there is
    // no in-memory state for a restart to wipe. We exercise the
    // shared-storage contract directly: write a token to the staging
    // table as if "another API instance" had handed it out, then
    // confirm THIS process can consume it via the public undo route.
    it("survives an API restart (shared staging is keyed off the DB, not process memory)", async () => {
      const { token, userId } = await makeUserAndToken("undo-restart");
      // Build up an archive row so the undo has something to restore.
      for (const ms of ["1", "2"]) {
        await request()
          .put("/api/public-api/webhooks/default-view")
          .set("Authorization", `Bearer ${token}`)
          .send({
            subSort: "bytes_desc",
            minMb: ms,
            minRows: "",
            subUrlQuery: "",
            pageSize: 25,
          });
      }
      // Snapshot the live archive row so we can stage an "external"
      // undo token for it. In production this row would have been
      // captured by the DELETE on a peer instance; we read it back
      // out of the history table to keep the test self-contained.
      const archived = await exec(sql`
        DELETE FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${userId}
        RETURNING sub_sort, min_mb, min_rows, sub_url_query, page_size,
                  device_label, set_at, archived_at
      `);
      expect(archived.rows.length).toBe(1);

      // Pretend a different API instance handed the client this
      // token. The current process has never seen it — it lives only
      // in the shared staging table.
      const externalToken = `external-${Date.now().toString(36)}`;
      await exec(sql`
        INSERT INTO webhook_default_view_undo_staging
          (token, org_id, user_id, payload, expires_at)
        VALUES
          (${externalToken}, ${ORG_ID}, ${userId},
           ${JSON.stringify(archived.rows)}::jsonb,
           NOW() + interval '15 seconds')
      `);

      // Undo via the public route — proves THIS process can consume
      // a token it never staged in its own memory.
      const undo = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({ token: externalToken });
      expect(undo.status).toBe(200);
      expect(undo.body).toEqual({ ok: true, restored: 1 });

      // The staged row was claimed-and-deleted, not just consumed
      // from memory — a second undo attempt with the same token
      // returns 410 because the staging row is gone. Task #540:
      // that surfaces as `undo_consumed` (not `undo_expired`),
      // matching the behaviour of the same-process single-use case.
      const replay = await request()
        .post("/api/public-api/webhooks/default-view/history/undo")
        .set("Authorization", `Bearer ${token}`)
        .send({ token: externalToken });
      expect(replay.status).toBe(410);
      expect(replay.body.error).toBe("undo_consumed");

      // And the archive row is back in the history table.
      const after = await exec(sql`
        SELECT COUNT(*)::int AS n FROM webhook_default_view_history
        WHERE org_id = ${ORG_ID} AND user_id = ${userId}
      `);
      expect(Number((after.rows[0] as any).n)).toBe(1);
    });
  });

  it("keeps recent rows alongside ancient ones — union of the two windows, not intersection", async () => {
    const { token, userId } = await makeUserAndToken("union");
    // Two "recent" rows the admin would expect to see in the dialog,
    // and 15 ancient ones beyond the 30-day floor that should prune
    // down to 10.
    for (const lbl of ["recent-a", "recent-b"]) {
      await exec(sql`
        INSERT INTO webhook_default_view_history
          (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
           page_size, device_label, set_at, archived_at)
        VALUES
          (${ORG_ID}, ${userId}, 'bytes_desc', ${lbl}, '', '', 25,
           'Chrome on Mac', NOW() - interval '5 days', NOW() - interval '5 days')
      `);
    }
    for (let i = 0; i < 15; i++) {
      await exec(sql`
        INSERT INTO webhook_default_view_history
          (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
           page_size, device_label, set_at, archived_at)
        VALUES
          (${ORG_ID}, ${userId}, 'bytes_desc', ${`old${i}`}, '', '', 25,
           'Chrome on Mac',
           NOW() - interval '60 days' - (${i} || ' minutes')::interval,
           NOW() - interval '60 days')
      `);
    }
    // Trigger a prune.
    const put = await request()
      .put("/api/public-api/webhooks/default-view")
      .set("Authorization", `Bearer ${token}`)
      .send({
        subSort: "bytes_desc",
        minMb: "live",
        minRows: "",
        subUrlQuery: "",
        pageSize: 25,
      });
    expect(put.status).toBe(200);

    const survivors = await exec(sql`
      SELECT min_mb FROM webhook_default_view_history
      WHERE org_id = ${ORG_ID} AND user_id = ${userId}
      ORDER BY set_at DESC, id DESC
    `);
    const labels = (survivors.rows as any[]).map((r) => r.min_mb);
    // Both recent rows survive (they're inside the 30-day floor).
    expect(labels).toContain("recent-a");
    expect(labels).toContain("recent-b");
    // The two recent rows fill the top 2 of the top-10 window, so 8
    // of the ancient rows survive and 7 are pruned.
    const ancientSurvivors = labels.filter((l) => l.startsWith("old"));
    expect(ancientSurvivors).toHaveLength(8);
  });
});

