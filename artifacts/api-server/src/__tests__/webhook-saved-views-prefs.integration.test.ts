import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #312 — per-user prefs for org-shared chips: each admin can pin
// shared chips to the front of their own chip row, and hide ones
// they don't care about. Both flags are scoped to the calling user
// and don't mutate the underlying shared row.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svdv312__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_312;

let savedViewsTable = "webhook_saved_views";

let adminAId = 0;
let adminBId = 0;
let adminAToken = "";
let adminBToken = "";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}
function makeToken(userId: number, sessionId: number, username: string, role: string) {
  return jwt.sign(
    { userId, username, role, branchId: null, sessionId, orgId: ORG_ID },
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

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-a`}, 'x', ${"Admin A"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminAId = Number(ua.rows[0]!.id);
  const ub = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-b`}, 'x', ${"Admin B"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminBId = Number(ub.rows[0]!.id);

  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminAToken = makeToken(adminAId, Number(sa.rows[0]!.id), `${TAG}-a`, "org_admin");
  adminBToken = makeToken(adminBId, Number(sb.rows[0]!.id), `${TAG}-b`, "org_admin");

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);

  // Two shared chips published by admin A so admin B can pin/hide them.
  for (const name of ["Heavy partners", "Acme failures", "Slow finance"]) {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ name, subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org" });
    expect(r.status).toBe(200);
  }
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
  } catch { /* best-effort */ }
});

interface SavedViewRow {
  name: string;
  scope: "user" | "org";
  pinned: boolean;
  hidden: boolean;
}

async function listForB(): Promise<SavedViewRow[]> {
  const r = await request()
    .get("/api/public-api/webhooks/saved-views")
    .set("Authorization", `Bearer ${adminBToken}`);
  expect(r.status).toBe(200);
  return r.body.rows as SavedViewRow[];
}

describe("Task #312: per-user prefs for shared chips", () => {
  it("baseline: shared chips appear unpinned and visible for peer admin", async () => {
    const rows = await listForB();
    const acme = rows.find((r) => r.name === "Acme failures")!;
    expect(acme.scope).toBe("org");
    expect(acme.pinned).toBe(false);
    expect(acme.hidden).toBe(false);
  });

  it("admin can pin a shared chip; pinned chip moves to front", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Acme failures")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: true });
    expect(r.status).toBe(200);
    const rows = (r.body.rows as SavedViewRow[]).filter((x) => !x.hidden);
    // Pinned shared chips render before everything else.
    expect(rows[0]!.name).toBe("Acme failures");
    expect(rows[0]!.pinned).toBe(true);
  });

  it("pin pref is per-user — peer A still sees the chip unpinned", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(r.status).toBe(200);
    const acme = (r.body.rows as SavedViewRow[]).find((x) => x.name === "Acme failures")!;
    expect(acme.pinned).toBe(false);
  });

  it("admin can hide a shared chip; it stays in the response with hidden=true", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Slow finance")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ hidden: true });
    expect(r.status).toBe(200);
    const slow = (r.body.rows as SavedViewRow[]).find((x) => x.name === "Slow finance")!;
    expect(slow.hidden).toBe(true);
  });

  it("hide pref is per-user — peer A still sees the chip visible", async () => {
    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`);
    const slow = (r.body.rows as SavedViewRow[]).find((x) => x.name === "Slow finance")!;
    expect(slow.hidden).toBe(false);
  });

  it("unpinning restores the original ordering for that chip", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Acme failures")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: false });
    expect(r.status).toBe(200);
    const acme = (r.body.rows as SavedViewRow[]).find((x) => x.name === "Acme failures")!;
    expect(acme.pinned).toBe(false);
  });

  it("unhide restores visibility for the chip", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Slow finance")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ hidden: false });
    expect(r.status).toBe(200);
    const slow = (r.body.rows as SavedViewRow[]).find((x) => x.name === "Slow finance")!;
    expect(slow.hidden).toBe(false);
  });

  it("PUT to a non-existent shared view returns 404", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Does not exist")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: true });
    expect(r.status).toBe(404);
  });

  it("PUT with no boolean fields returns 400", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Acme failures")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({});
    expect(r.status).toBe(400);
  });

  it("multiple pins preserve pin order (oldest pinned first)", async () => {
    // Reset prefs for B then pin two in sequence.
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Heavy partners")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: true });
    // Tiny delay so the second pinned_at timestamp is strictly later.
    await new Promise((r) => setTimeout(r, 10));
    await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Acme failures")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: true });

    const rows = (await listForB()).filter((r) => !r.hidden);
    const pinned = rows.filter((r) => r.pinned);
    expect(pinned.map((r) => r.name)).toEqual(["Heavy partners", "Acme failures"]);
  });
});

describe("Task #319: admins can reorder pinned shared chips", () => {
  const reorderUrl = "/api/public-api/webhooks/saved-views/shared-prefs-order";

  // Reset B's prefs and pin all three shared chips in a known order
  // so each test starts from a deterministic baseline.
  async function pinAllThreeForB(): Promise<void> {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    for (const name of ["Heavy partners", "Acme failures", "Slow finance"]) {
      const r = await request()
        .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(name)}`)
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ pinned: true });
      expect(r.status).toBe(200);
      // Stagger the pinned_at so a buggy implementation that ignores
      // pin_sort_order would pick a different (chronological) order.
      await new Promise((rs) => setTimeout(rs, 5));
    }
  }
  function pinnedNames(rows: SavedViewRow[]): string[] {
    return rows.filter((r) => r.pinned && !r.hidden).map((r) => r.name);
  }

  it("PUT shared-prefs-order renumbers the caller's pinned shared chips", async () => {
    await pinAllThreeForB();
    const before = await listForB();
    expect(pinnedNames(before)).toEqual(["Heavy partners", "Acme failures", "Slow finance"]);

    const r = await request()
      .put(reorderUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Slow finance", "Heavy partners", "Acme failures"] });
    expect(r.status).toBe(200);
    expect(pinnedNames(r.body.rows as SavedViewRow[])).toEqual([
      "Slow finance", "Heavy partners", "Acme failures",
    ]);

    // Re-list to confirm the order persists across requests.
    const after = await listForB();
    expect(pinnedNames(after)).toEqual([
      "Slow finance", "Heavy partners", "Acme failures",
    ]);
  });

  it("reorder is per-user — admin A's view of the chips is unaffected", async () => {
    await pinAllThreeForB();
    await request()
      .put(reorderUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Acme failures", "Slow finance", "Heavy partners"] });

    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(r.status).toBe(200);
    // Admin A never pinned these chips, so they appear with pinned=false.
    const aRows = r.body.rows as SavedViewRow[];
    const aShared = aRows.filter(
      (x) => ["Heavy partners", "Acme failures", "Slow finance"].includes(x.name),
    );
    for (const row of aShared) {
      expect(row.pinned).toBe(false);
    }
  });

  it("newly pinned chips are appended to the end of the reordered list", async () => {
    await pinAllThreeForB();
    // Custom order: Slow first, then Heavy, then Acme.
    await request()
      .put(reorderUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Slow finance", "Heavy partners", "Acme failures"] });
    // Unpin one then re-pin — the re-pin should land at the end of
    // the pinned list, not jump to the front.
    await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Slow finance")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: false });
    await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Slow finance")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: true });
    const rows = await listForB();
    expect(pinnedNames(rows)).toEqual([
      "Heavy partners", "Acme failures", "Slow finance",
    ]);
  });

  it("names not currently pinned are silently ignored", async () => {
    await pinAllThreeForB();
    // Pass a name the caller never pinned; it should be skipped, with
    // the rest reordered as requested.
    const r = await request()
      .put(reorderUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Does not exist", "Acme failures", "Heavy partners", "Slow finance"] });
    expect(r.status).toBe(200);
    expect(pinnedNames(r.body.rows as SavedViewRow[])).toEqual([
      "Acme failures", "Heavy partners", "Slow finance",
    ]);
  });

  it("PUT without a names array returns 400", async () => {
    const r = await request()
      .put(reorderUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({});
    expect(r.status).toBe(400);
  });

  it("empty names array is a no-op (200, no changes)", async () => {
    await pinAllThreeForB();
    const before = pinnedNames(await listForB());
    const r = await request()
      .put(reorderUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: [] });
    expect(r.status).toBe(200);
    expect(pinnedNames(r.body.rows as SavedViewRow[])).toEqual(before);
  });

  it("unpinned shared chips fall back to canonical order even after a previous reorder", async () => {
    // Pin all three, then deliberately reorder them in reverse so the
    // stored `pin_sort_order` (3, 2, 1) is opposite to creation order.
    await pinAllThreeForB();
    await request()
      .put(reorderUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Slow finance", "Acme failures", "Heavy partners"] });
    // Now unpin all three. We intentionally leave `pin_sort_order` in
    // the row (so re-pinning preserves prior intent) — but the GET
    // ordering must NOT use that stale value for unpinned chips.
    for (const name of ["Slow finance", "Acme failures", "Heavy partners"]) {
      const r = await request()
        .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(name)}`)
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ pinned: false });
      expect(r.status).toBe(200);
    }
    // All three should now appear unpinned, in their canonical
    // creation order ("Heavy partners", "Acme failures", "Slow finance"),
    // not in the reversed pin order they were last reshuffled to.
    const rows = await listForB();
    const sharedNames = rows
      .filter((x) => ["Heavy partners", "Acme failures", "Slow finance"].includes(x.name))
      .map((x) => x.name);
    expect(sharedNames).toEqual(["Heavy partners", "Acme failures", "Slow finance"]);
    for (const row of rows.filter((x) => sharedNames.includes(x.name))) {
      expect(row.pinned).toBe(false);
    }
  });
});
