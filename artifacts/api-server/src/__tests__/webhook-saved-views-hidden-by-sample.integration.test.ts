import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #452 — saved-views payload now carries up to 3 most-recent
// hider samples (`hiddenBySample`) inline so the chip tooltip can
// list names + "Hidden N days ago" without requiring the user to
// click into the popover. The drill-in popover stays as a "+N more"
// affordance for chips with more than 3 hiders. Server-side gating
// mirrors the existing /hiders route: only the chip's author or an
// org admin (org_admin / super_admin) sees the names; every other
// caller sees an empty array even if they can see hiddenByCount.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svdv452__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_452;

let savedViewsTable = "webhook_saved_views";

let authorId = 0;
let orgAdminId = 0;
let peerOneId = 0;
let peerTwoId = 0;
let peerThreeId = 0;
let peerFourId = 0;

let authorToken = "";
let orgAdminToken = "";
let peerOneToken = "";
let peerTwoToken = "";
let peerThreeToken = "";
let peerFourToken = "";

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

  // Author publishes the shared chip; a separate org admin exercises
  // the "an org admin who is NOT the author can also see the inline
  // hider names" branch. The four peers exercise hide ordering and
  // the +N-more overflow case (count > 3 → sample stays at 3).
  async function makeUser(suffix: string, name: string, role: string): Promise<number> {
    const u = await exec<{ id: number }>(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-${suffix}`}, 'x', ${name}, ${role}, NULL, true) RETURNING id
    `);
    return Number(u.rows[0]!.id);
  }
  async function makeSession(userId: number): Promise<number> {
    const s = await exec<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    return Number(s.rows[0]!.id);
  }

  // Authors of shared chips are necessarily org_admin (the scope=org
  // upsert is gated on that role). The interesting access-control
  // boundary for #452 is therefore "non-author org admin sees names"
  // vs "non-author non-org-admin (branch admin) sees count only" —
  // exactly the same gate the existing /hiders drill-in route applies.
  authorId = await makeUser("author", "Author Admin", "org_admin");
  orgAdminId = await makeUser("orgadmin", "Org Admin", "org_admin");
  peerOneId = await makeUser("peer1", "Peer One", "org_admin");
  peerTwoId = await makeUser("peer2", "Peer Two", "branch_admin");
  peerThreeId = await makeUser("peer3", "Peer Three", "branch_admin");
  peerFourId = await makeUser("peer4", "Peer Four", "branch_admin");

  authorToken = makeToken(authorId, await makeSession(authorId), `${TAG}-author`, "org_admin");
  orgAdminToken = makeToken(orgAdminId, await makeSession(orgAdminId), `${TAG}-orgadmin`, "org_admin");
  peerOneToken = makeToken(peerOneId, await makeSession(peerOneId), `${TAG}-peer1`, "org_admin");
  peerTwoToken = makeToken(peerTwoId, await makeSession(peerTwoId), `${TAG}-peer2`, "branch_admin");
  peerThreeToken = makeToken(peerThreeId, await makeSession(peerThreeId), `${TAG}-peer3`, "branch_admin");
  peerFourToken = makeToken(peerFourId, await makeSession(peerFourId), `${TAG}-peer4`, "branch_admin");

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);

  for (const name of ["Heavy partners", "Acme failures"]) {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${authorToken}`)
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

interface HiderSample {
  userId: number;
  name: string | null;
  hiddenAt: string;
}
interface SavedViewRow {
  name: string;
  scope: "user" | "org";
  hiddenByCount: number;
  hiddenBySample: HiderSample[];
  authorUserId: number;
}

async function listFor(token: string): Promise<SavedViewRow[]> {
  const r = await request()
    .get("/api/public-api/webhooks/saved-views")
    .set("Authorization", `Bearer ${token}`);
  expect(r.status).toBe(200);
  return r.body.rows as SavedViewRow[];
}

async function setHidden(token: string, name: string, hidden: boolean): Promise<void> {
  const r = await request()
    .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(name)}`)
    .set("Authorization", `Bearer ${token}`)
    .send({ hidden });
  expect(r.status).toBe(200);
}

// Force a known relative ordering on hidden_at so we can assert the
// "most-recent first" sort the SQL applies. We backdate prefs rows
// after the PUT writes them to "now()" so the test is independent of
// machine clock resolution.
async function backdate(name: string, userId: number, isoOffsetMinutes: number): Promise<void> {
  await exec(sql`
    UPDATE webhook_shared_view_prefs
       SET hidden_at = now() - (${isoOffsetMinutes}::int || ' minutes')::interval
     WHERE org_id = ${ORG_ID} AND user_id = ${userId} AND name = ${name}
  `);
}

describe("Task #452: hiddenBySample inline samples on shared chips", () => {
  it("baseline: nobody has hidden anything; sample is empty for every chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    const rows = await listFor(authorToken);
    for (const r of rows) {
      expect(Array.isArray(r.hiddenBySample)).toBe(true);
      expect(r.hiddenBySample).toHaveLength(0);
    }
  });

  it("author sees up to 3 most-recent hider names + timestamps inline", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // Three peers hide; we backdate to enforce most-recent-first
    // ordering: peerThree most recent, then peerOne, then peerTwo.
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);
    await setHidden(peerThreeToken, "Heavy partners", true);
    await backdate("Heavy partners", peerOneId, 60);
    await backdate("Heavy partners", peerTwoId, 240);
    await backdate("Heavy partners", peerThreeId, 5);

    const rows = await listFor(authorToken);
    const heavy = rows.find((r) => r.name === "Heavy partners")!;
    expect(heavy.hiddenByCount).toBe(3);
    expect(heavy.hiddenBySample).toHaveLength(3);
    expect(heavy.hiddenBySample.map((h) => h.userId)).toEqual([
      peerThreeId, peerOneId, peerTwoId,
    ]);
    expect(heavy.hiddenBySample.map((h) => h.name)).toEqual([
      "Peer Three", "Peer One", "Peer Two",
    ]);
    for (const h of heavy.hiddenBySample) {
      expect(typeof h.hiddenAt).toBe("string");
      expect(Number.isFinite(Date.parse(h.hiddenAt))).toBe(true);
    }
  });

  it("caps the inline sample at 3 even when more admins have hidden the chip (drill-in popover handles +N more)", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);
    await setHidden(peerThreeToken, "Heavy partners", true);
    await setHidden(peerFourToken, "Heavy partners", true);

    const rows = await listFor(authorToken);
    const heavy = rows.find((r) => r.name === "Heavy partners")!;
    expect(heavy.hiddenByCount).toBe(4);
    expect(heavy.hiddenBySample).toHaveLength(3);
  });

  it("excludes the calling admin from their own inline sample", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // Author hides their own chip plus two peers hide it. The author's
    // sample should list the two peers only — the same exclusion the
    // count column applies, so the tooltip and the drill-in agree.
    await setHidden(authorToken, "Heavy partners", true);
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);

    const authorRows = await listFor(authorToken);
    const heavyForAuthor = authorRows.find((r) => r.name === "Heavy partners")!;
    expect(heavyForAuthor.hiddenByCount).toBe(2);
    expect(heavyForAuthor.hiddenBySample.map((h) => h.userId).sort()).toEqual(
      [peerOneId, peerTwoId].sort(),
    );
    expect(heavyForAuthor.hiddenBySample.map((h) => h.userId)).not.toContain(authorId);
  });

  it("an org admin who is NOT the author also sees inline names", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);

    const rows = await listFor(orgAdminToken);
    const heavy = rows.find((r) => r.name === "Heavy partners")!;
    expect(heavy.hiddenByCount).toBe(2);
    expect(heavy.hiddenBySample).toHaveLength(2);
    expect(heavy.hiddenBySample.map((h) => h.userId).sort()).toEqual(
      [peerOneId, peerTwoId].sort(),
    );
  });

  it("a peer branch admin who is NOT the author and NOT an org admin sees count but NO inline names", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // peerOne and peerTwo hide; peerThree is the caller — they're a
    // peer branch admin (not the author, not an org admin), so they
    // should see the count but the names array must stay empty so
    // their chip tooltip degrades to the count-only hint.
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);

    const rows = await listFor(peerThreeToken);
    const heavy = rows.find((r) => r.name === "Heavy partners")!;
    expect(heavy.hiddenByCount).toBe(2);
    expect(heavy.hiddenBySample).toHaveLength(0);
  });

  it("personal chips always report an empty hiddenBySample even after peers hide unrelated shared chips", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${authorToken}`)
      .send({
        name: "Author personal", subSort: null, minMb: "",
        minRows: "", subUrlQuery: "", scope: "user",
      });
    expect(r.status).toBe(200);
    await setHidden(peerOneToken, "Heavy partners", true);

    const rows = await listFor(authorToken);
    const personal = rows.find((r) => r.name === "Author personal")!;
    expect(personal.scope).toBe("user");
    expect(personal.hiddenBySample).toHaveLength(0);
  });
});
