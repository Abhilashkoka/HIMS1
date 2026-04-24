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
