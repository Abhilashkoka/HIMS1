import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #298 — org-shared webhook saved views.
// Verifies persistence model, cross-user visibility, and the
// author-or-org-admin authorization rules for edit/delete.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svdv298__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_298;

let savedViewsTable = "webhook_saved_views";

let adminAId = 0;
let adminBId = 0;
let branchAdminId = 0;

let adminAToken = "";
let adminBToken = "";
let branchAdminToken = "";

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
  const uba = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-ba`}, 'x', ${"Branch Admin"}, 'branch_admin', NULL, true) RETURNING id
  `);
  branchAdminId = Number(uba.rows[0]!.id);

  const sa = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sb = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminBId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  const sba = await exec<{ id: number }>(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${branchAdminId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminAToken = makeToken(adminAId, Number(sa.rows[0]!.id), `${TAG}-a`, "org_admin");
  adminBToken = makeToken(adminBId, Number(sb.rows[0]!.id), `${TAG}-b`, "org_admin");
  branchAdminToken = makeToken(branchAdminId, Number(sba.rows[0]!.id), `${TAG}-ba`, "branch_admin");

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
  } catch {
    // best-effort cleanup
  }
});

interface SavedViewRow {
  name: string;
  scope: "user" | "org";
  authorUserId: number;
  authorName: string | null;
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
}

describe("Task #298: org-shared webhook saved views", () => {
  it("org admin publishes a shared view; peer admin sees it with author info", async () => {
    const post = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        name: "Failing partner: Acme",
        subSort: "rows_desc",
        minMb: "",
        minRows: "100",
        subUrlQuery: "acme.com",
        scope: "org",
      });
    expect(post.status).toBe(200);

    const peer = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(peer.status).toBe(200);
    const rows = peer.body.rows as SavedViewRow[];
    const found = rows.find((r) => r.name === "Failing partner: Acme");
    expect(found).toBeTruthy();
    expect(found!.scope).toBe("org");
    expect(found!.authorUserId).toBe(adminAId);
    expect(found!.authorName).toBe("Admin A");
  });

  it("a non-org-admin (branch_admin) cannot publish a shared view (403)", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${branchAdminToken}`)
      .send({
        name: "Sneaky shared",
        subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org",
      });
    expect(r.status).toBe(403);
  });

  it("a different org admin can edit the shared view in place", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "Failing partner: Acme",
        subSort: "bytes_desc",
        minMb: "10",
        minRows: "",
        subUrlQuery: "acme.com",
        scope: "org",
      });
    expect(r.status).toBe(200);

    const peer = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`);
    const rows = peer.body.rows as SavedViewRow[];
    const found = rows.find((r) => r.name === "Failing partner: Acme")!;
    expect(found.subSort).toBe("bytes_desc");
    expect(found.minMb).toBe("10");
    expect(found.authorUserId).toBe(adminAId);
  });

  it("personal and shared can coexist with the same name", async () => {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "Failing partner: Acme",
        subSort: null, minMb: "", minRows: "", subUrlQuery: "personal-flavour",
        scope: "user",
      });
    expect(r.status).toBe(200);

    const list = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`);
    const rows = list.body.rows as SavedViewRow[];
    const matches = rows.filter((r) => r.name === "Failing partner: Acme");
    expect(matches.length).toBe(2);
    expect(matches.map((m) => m.scope).sort()).toEqual(["org", "user"]);
  });

  it("a non-org-admin (branch_admin) cannot delete a shared view (403)", async () => {
    const r = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Failing partner: Acme")}?scope=org`)
      .set("Authorization", `Bearer ${branchAdminToken}`);
    expect(r.status).toBe(403);
  });

  it("a different org admin can delete the shared view", async () => {
    const r = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Failing partner: Acme")}?scope=org`)
      .set("Authorization", `Bearer ${adminBToken}`);
    expect(r.status).toBe(200);

    const list = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`);
    const rows = list.body.rows as SavedViewRow[];
    const found = rows.find((r) => r.name === "Failing partner: Acme" && r.scope === "org");
    expect(found).toBeUndefined();
  });

  it("personal-shared name promotion path works after the original owner deletes their shared row", async () => {
    const first = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        name: "Unique shared", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org",
      });
    expect(first.status).toBe(200);

    const personal = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "Unique shared", subSort: null, minMb: "", minRows: "", subUrlQuery: "personal",
        scope: "user",
      });
    expect(personal.status).toBe(200);

    const del = await request()
      .delete(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Unique shared")}?scope=org`)
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(del.status).toBe(200);

    const promote = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        name: "Unique shared", subSort: null, minMb: "", minRows: "", subUrlQuery: "personal",
        scope: "org",
      });
    expect(promote.status).toBe(200);
  });

  it("author who has lost org-admin can still edit their own shared view; non-author non-org-admin cannot", async () => {
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        name: "Author edit test", subSort: null, minMb: "", minRows: "", subUrlQuery: "v1",
        scope: "org",
      });

    const sa2 = await exec<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${adminAId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const aDemotedToken = makeToken(adminAId, Number(sa2.rows[0]!.id), `${TAG}-a`, "branch_admin");

    const ownEdit = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${aDemotedToken}`)
      .send({
        name: "Author edit test", subSort: "rows_desc", minMb: "", minRows: "", subUrlQuery: "v2",
        scope: "org",
      });
    expect(ownEdit.status).toBe(200);

    const branchTry = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${branchAdminToken}`)
      .send({
        name: "Author edit test", subSort: "rows_asc", minMb: "", minRows: "", subUrlQuery: "v3",
        scope: "org",
      });
    expect(branchTry.status).toBe(403);

    const branchCreate = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${aDemotedToken}`)
      .send({
        name: "Brand new from demoted user", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org",
      });
    expect(branchCreate.status).toBe(403);
  });

  // Task #410: Task #354 added Branch and Events column sorts to the
  // Active subscriptions table on top of the existing Storage / URL sorts.
  // The earlier coverage in this file only exercised `bytes_*` / `rows_*`
  // / `url_asc` chips, so a regression that quietly dropped `branch_*` /
  // `events_*` from `normalizeView`'s allow-list would survive the entire
  // suite — the chip would still save and reload, but `subSort` would come
  // back as null and the next apply would land on the default sort instead
  // of the one the admin chose. Round-trip each new sort through POST
  // (save), GET (reload), and a re-POST with the same value (apply path)
  // so a future trim of VALID_SORTS fails loudly here.
  it("Branch and Events shared chip sorts round-trip through save -> reload -> apply", async () => {
    const sorts = ["branch_asc", "branch_desc", "events_asc", "events_desc"] as const;

    for (const subSort of sorts) {
      const name = `Sort round-trip: ${subSort}`;
      const post = await request()
        .post("/api/public-api/webhooks/saved-views")
        .set("Authorization", `Bearer ${adminAToken}`)
        .send({
          name,
          subSort,
          minMb: "",
          minRows: "",
          subUrlQuery: "",
          scope: "org",
        });
      expect(post.status).toBe(200);

      const peer = await request()
        .get("/api/public-api/webhooks/saved-views")
        .set("Authorization", `Bearer ${adminBToken}`);
      expect(peer.status).toBe(200);
      const rows = peer.body.rows as SavedViewRow[];
      const found = rows.find((r) => r.name === name && r.scope === "org");
      expect(found, `expected shared view ${name} in peer list`).toBeTruthy();
      expect(found!.subSort).toBe(subSort);

      // Apply path: re-saving the same chip with the round-tripped value
      // (which is what the chip-click handler does — read the live row,
      // push it back into the URL/state, then persist) must keep `subSort`
      // intact instead of normalizing it back to null.
      const apply = await request()
        .post("/api/public-api/webhooks/saved-views")
        .set("Authorization", `Bearer ${adminAToken}`)
        .send({
          name,
          subSort: found!.subSort,
          minMb: found!.minMb,
          minRows: found!.minRows,
          subUrlQuery: found!.subUrlQuery,
          scope: "org",
        });
      expect(apply.status).toBe(200);

      const after = await request()
        .get("/api/public-api/webhooks/saved-views")
        .set("Authorization", `Bearer ${adminAToken}`);
      const reloaded = (after.body.rows as SavedViewRow[])
        .find((r) => r.name === name && r.scope === "org");
      expect(reloaded!.subSort).toBe(subSort);
    }
  });

  it("replace=true wipes only personal chips; shared views survive", async () => {
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        name: "Survives wipe", subSort: null, minMb: "", minRows: "", subUrlQuery: "",
        scope: "org",
      });
    await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({
        name: "Personal chip", subSort: "url_asc", minMb: "", minRows: "", subUrlQuery: "",
        scope: "user",
      });

    const wipe = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ replace: true, views: [] });
    expect(wipe.status).toBe(200);

    const list = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`);
    const rows = list.body.rows as SavedViewRow[];
    const sharedNames = rows.filter((r) => r.scope === "org").map((r) => r.name);
    expect(sharedNames).toContain("Survives wipe");
    expect(rows.filter((r) => r.scope === "user")).toEqual([]);
  });
});
