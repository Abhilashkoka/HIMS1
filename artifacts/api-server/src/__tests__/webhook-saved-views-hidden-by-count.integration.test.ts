import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #352 — authors and org admins see how many OTHER admins have
// soft-hidden a shared chip via `webhook_shared_view_prefs`. The
// count is folded into the saved-views read so the chip tooltip can
// render "N admins have hidden this" with no extra round-trip.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svdv352__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_352;

let savedViewsTable = "webhook_saved_views";

let authorId = 0;
let peerOneId = 0;
let peerTwoId = 0;
let peerThreeId = 0;

let authorToken = "";
let peerOneToken = "";
let peerTwoToken = "";
let peerThreeToken = "";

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

  // Author (org admin) publishes the shared chips. Peers exercise the
  // hide pref so we can verify the aggregate counts how many DIFFERENT
  // admins have hidden each chip and excludes the calling admin.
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

  authorId = await makeUser("author", "Author Admin", "org_admin");
  peerOneId = await makeUser("peer1", "Peer One", "org_admin");
  peerTwoId = await makeUser("peer2", "Peer Two", "branch_admin");
  peerThreeId = await makeUser("peer3", "Peer Three", "branch_admin");

  authorToken = makeToken(authorId, await makeSession(authorId), `${TAG}-author`, "org_admin");
  peerOneToken = makeToken(peerOneId, await makeSession(peerOneId), `${TAG}-peer1`, "org_admin");
  peerTwoToken = makeToken(peerTwoId, await makeSession(peerTwoId), `${TAG}-peer2`, "branch_admin");
  peerThreeToken = makeToken(peerThreeId, await makeSession(peerThreeId), `${TAG}-peer3`, "branch_admin");

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);

  // Two shared chips authored by the author admin, plus a personal
  // chip the author keeps to themselves so we can verify it always
  // reports `hiddenByCount: 0`.
  for (const name of ["Heavy partners", "Acme failures"]) {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${authorToken}`)
      .send({ name, subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org" });
    expect(r.status).toBe(200);
  }
  const r = await request()
    .post("/api/public-api/webhooks/saved-views")
    .set("Authorization", `Bearer ${authorToken}`)
    .send({
      name: "Author personal", subSort: null, minMb: "",
      minRows: "", subUrlQuery: "", scope: "user",
    });
  expect(r.status).toBe(200);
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
  hiddenByCount: number;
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

describe("Task #352: hiddenByCount aggregate on shared chips", () => {
  it("baseline: nobody has hidden anything; count is 0 for every chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    const rows = await listFor(authorToken);
    for (const r of rows) {
      expect(r.hiddenByCount).toBe(0);
    }
  });

  it("personal chips always report hiddenByCount = 0 even after peers hide unrelated shared chips", async () => {
    await setHidden(peerOneToken, "Heavy partners", true);
    const rows = await listFor(authorToken);
    const personal = rows.find((r) => r.name === "Author personal")!;
    expect(personal.scope).toBe("user");
    expect(personal.hiddenByCount).toBe(0);
  });

  it("counts each peer admin who has hidden a shared chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);
    await setHidden(peerThreeToken, "Heavy partners", true);

    const rows = await listFor(authorToken);
    const heavy = rows.find((r) => r.name === "Heavy partners")!;
    expect(heavy.scope).toBe("org");
    expect(heavy.hiddenByCount).toBe(3);

    // Sibling shared chip nobody hid stays at 0.
    const acme = rows.find((r) => r.name === "Acme failures")!;
    expect(acme.hiddenByCount).toBe(0);
  });

  it("excludes the calling admin from their own hiddenByCount", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // Author hides their own chip AND two peers hide it. The author's
    // tooltip should report 2 (not 3) because they shouldn't be
    // counted in their own "other admins" total.
    await setHidden(authorToken, "Heavy partners", true);
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);

    const authorRows = await listFor(authorToken);
    const heavyForAuthor = authorRows.find((r) => r.name === "Heavy partners")!;
    expect(heavyForAuthor.hiddenByCount).toBe(2);
    // The author's own per-caller `hidden` flag still flips to true so
    // the Manage views dialog can offer an unhide affordance.
    expect(heavyForAuthor.hidden).toBe(true);

    // From peerOne's perspective the count is still 2 (author + peerTwo)
    // and excludes peerOne themselves.
    const peerOneRows = await listFor(peerOneToken);
    const heavyForPeerOne = peerOneRows.find((r) => r.name === "Heavy partners")!;
    expect(heavyForPeerOne.hiddenByCount).toBe(2);
    expect(heavyForPeerOne.hidden).toBe(true);

    // PeerThree never hid the chip — they see all three of the others
    // who have.
    const peerThreeRows = await listFor(peerThreeToken);
    const heavyForPeerThree = peerThreeRows.find((r) => r.name === "Heavy partners")!;
    expect(heavyForPeerThree.hiddenByCount).toBe(3);
    expect(heavyForPeerThree.hidden).toBe(false);
  });

  it("unhiding a shared chip decrements the aggregate", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(peerOneToken, "Acme failures", true);
    await setHidden(peerTwoToken, "Acme failures", true);

    let rows = await listFor(authorToken);
    let acme = rows.find((r) => r.name === "Acme failures")!;
    expect(acme.hiddenByCount).toBe(2);

    await setHidden(peerOneToken, "Acme failures", false);
    rows = await listFor(authorToken);
    acme = rows.find((r) => r.name === "Acme failures")!;
    expect(acme.hiddenByCount).toBe(1);

    await setHidden(peerTwoToken, "Acme failures", false);
    rows = await listFor(authorToken);
    acme = rows.find((r) => r.name === "Acme failures")!;
    expect(acme.hiddenByCount).toBe(0);
  });

  it("pinning without hiding does NOT inflate the count", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // Pin (only) — there's a prefs row but `hidden = false`. The
    // aggregate must filter on hidden=true so a pinned-but-not-hidden
    // chip still reports a count of 0.
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Heavy partners")}`)
      .set("Authorization", `Bearer ${peerOneToken}`)
      .send({ pinned: true });
    expect(r.status).toBe(200);

    const rows = await listFor(authorToken);
    const heavy = rows.find((r) => r.name === "Heavy partners")!;
    expect(heavy.hiddenByCount).toBe(0);
  });
});
