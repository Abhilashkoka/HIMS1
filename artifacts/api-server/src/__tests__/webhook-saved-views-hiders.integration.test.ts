import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #403 — drill-down endpoint behind the "N admins have hidden
// this" tooltip. Returns the names + per-user "hidden at" timestamps
// for the OTHER admins in the caller's org who soft-hid the named
// shared chip. Mirrors the access rules that gate `hiddenByCount`
// in the chip tooltip: authors and org admins can drill in; peer
// branch admins can't.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svdv403__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_403;
const OTHER_ORG_ID = 992_403;

let savedViewsTable = "webhook_saved_views";

let authorId = 0;
let peerOneId = 0;
let peerTwoId = 0;
let peerThreeId = 0;
let branchAdminId = 0;
let otherOrgAdminId = 0;

let authorToken = "";
let peerOneToken = "";
let peerTwoToken = "";
let peerThreeToken = "";
let branchAdminToken = "";
let otherOrgAdminToken = "";

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

function makeToken(opts: {
  userId: number; sessionId: number; username: string; role: string;
  orgId?: number;
}) {
  return jwt.sign(
    {
      userId: opts.userId,
      username: opts.username,
      role: opts.role,
      branchId: null,
      sessionId: opts.sessionId,
      orgId: opts.orgId ?? ORG_ID,
    },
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
  peerOneId = await makeUser("peer1", "Peer One Admin", "org_admin");
  peerTwoId = await makeUser("peer2", "Peer Two Admin", "branch_admin");
  peerThreeId = await makeUser("peer3", "Peer Three Admin", "branch_admin");
  branchAdminId = await makeUser("branch", "Branch Admin", "branch_admin");
  otherOrgAdminId = await makeUser("otherorg", "Other Org Admin", "org_admin");

  authorToken = makeToken({
    userId: authorId, sessionId: await makeSession(authorId),
    username: `${TAG}-author`, role: "org_admin",
  });
  peerOneToken = makeToken({
    userId: peerOneId, sessionId: await makeSession(peerOneId),
    username: `${TAG}-peer1`, role: "org_admin",
  });
  peerTwoToken = makeToken({
    userId: peerTwoId, sessionId: await makeSession(peerTwoId),
    username: `${TAG}-peer2`, role: "branch_admin",
  });
  peerThreeToken = makeToken({
    userId: peerThreeId, sessionId: await makeSession(peerThreeId),
    username: `${TAG}-peer3`, role: "branch_admin",
  });
  branchAdminToken = makeToken({
    userId: branchAdminId, sessionId: await makeSession(branchAdminId),
    username: `${TAG}-branch`, role: "branch_admin",
  });
  otherOrgAdminToken = makeToken({
    userId: otherOrgAdminId, sessionId: await makeSession(otherOrgAdminId),
    username: `${TAG}-otherorg`, role: "org_admin",
    orgId: OTHER_ORG_ID,
  });

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})`);
  await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})`);

  // One shared chip in the caller's org and another shared chip with
  // the SAME name in a sibling org — the org filter on the endpoint
  // must keep their hider lists separate.
  for (const [token, orgId] of [
    [authorToken, ORG_ID] as const,
    [otherOrgAdminToken, OTHER_ORG_ID] as const,
  ]) {
    const r = await request()
      .post("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "Heavy partners", subSort: null, minMb: "",
        minRows: "", subUrlQuery: "", scope: "org",
      });
    expect(r.status).toBe(200);
    expect(orgId).toBeDefined();
  }
  // A second shared chip in the primary org so we can test the
  // "name not found in this org" 404 path against a real-but-other
  // chip name without ambiguity.
  const r2 = await request()
    .post("/api/public-api/webhooks/saved-views")
    .set("Authorization", `Bearer ${authorToken}`)
    .send({
      name: "Acme failures", subSort: null, minMb: "",
      minRows: "", subUrlQuery: "", scope: "org",
    });
  expect(r2.status).toBe(200);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})`);
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})`);
  } catch { /* best-effort */ }
});

interface Hider { userId: number; name: string | null; hiddenAt: string }

async function setHidden(token: string, name: string, hidden: boolean): Promise<void> {
  const r = await request()
    .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(name)}`)
    .set("Authorization", `Bearer ${token}`)
    .send({ hidden });
  expect(r.status).toBe(200);
}

async function fetchHiders(token: string, name: string): Promise<{ status: number; hiders: Hider[] }> {
  const r = await request()
    .get(`/api/public-api/webhooks/saved-views/${encodeURIComponent(name)}/hiders`)
    .set("Authorization", `Bearer ${token}`);
  return { status: r.status, hiders: (r.body?.hiders as Hider[]) ?? [] };
}

describe("Task #403: shared-view hiders drill-down", () => {
  it("returns the names of OTHER admins who hid the chip, newest hide first", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(peerOneToken, "Heavy partners", true);
    // Backdate peerOne's hide so peerThree's hide reads as fresher.
    await exec(sql`
      UPDATE webhook_shared_view_prefs
      SET updated_at = NOW() - interval '7 days'
      WHERE org_id = ${ORG_ID}
        AND user_id = ${peerOneId}
        AND name = 'Heavy partners'
    `);
    await setHidden(peerThreeToken, "Heavy partners", true);

    const { status, hiders } = await fetchHiders(authorToken, "Heavy partners");
    expect(status).toBe(200);
    expect(hiders).toHaveLength(2);
    // Newest first.
    expect(hiders[0]!.userId).toBe(peerThreeId);
    expect(hiders[0]!.name).toBe("Peer Three Admin");
    expect(hiders[1]!.userId).toBe(peerOneId);
    expect(hiders[1]!.name).toBe("Peer One Admin");
    // ISO-ish strings round-trip cleanly.
    for (const h of hiders) {
      expect(Number.isFinite(Date.parse(h.hiddenAt))).toBe(true);
    }
  });

  it("excludes the calling admin from their own list", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(authorToken, "Heavy partners", true);
    await setHidden(peerOneToken, "Heavy partners", true);
    await setHidden(peerTwoToken, "Heavy partners", true);

    // Author drills in: should see peerOne + peerTwo, NOT themselves.
    const a = await fetchHiders(authorToken, "Heavy partners");
    expect(a.status).toBe(200);
    expect(a.hiders.map((h) => h.userId).sort()).toEqual(
      [peerOneId, peerTwoId].sort(),
    );

    // Org-admin peerOne drills in: should see author + peerTwo, NOT themselves.
    const p = await fetchHiders(peerOneToken, "Heavy partners");
    expect(p.status).toBe(200);
    expect(p.hiders.map((h) => h.userId).sort()).toEqual(
      [authorId, peerTwoId].sort(),
    );
  });

  it("does not surface admins who pinned but didn't hide the chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // peerOne PINS (not hides) — must not appear in the list.
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Heavy partners")}`)
      .set("Authorization", `Bearer ${peerOneToken}`)
      .send({ pinned: true });
    expect(r.status).toBe(200);
    await setHidden(peerTwoToken, "Heavy partners", true);

    const { status, hiders } = await fetchHiders(authorToken, "Heavy partners");
    expect(status).toBe(200);
    expect(hiders).toHaveLength(1);
    expect(hiders[0]!.userId).toBe(peerTwoId);
  });

  it("returns an empty list (200) when nobody else has hidden the chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    const { status, hiders } = await fetchHiders(authorToken, "Acme failures");
    expect(status).toBe(200);
    expect(hiders).toEqual([]);
  });

  it("404s when the named view doesn't exist as a shared chip in the caller's org", async () => {
    const { status } = await fetchHiders(authorToken, "Nonexistent chip");
    expect(status).toBe(404);
  });

  it("403s for a branch admin who isn't the chip's author", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(peerOneToken, "Heavy partners", true);

    const r = await request()
      .get(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Heavy partners")}/hiders`)
      .set("Authorization", `Bearer ${branchAdminToken}`);
    expect(r.status).toBe(403);
  });

  it("does not leak hiders across orgs even when the chip name matches", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id IN (${ORG_ID}, ${OTHER_ORG_ID})`);
    // peerOne hides the primary org's "Heavy partners".
    await setHidden(peerOneToken, "Heavy partners", true);

    // Other-org admin requests the same chip name — they have their
    // own "Heavy partners" chip in their org, but no hiders there yet,
    // and the primary org's hiders must not bleed in.
    const { status, hiders } = await fetchHiders(otherOrgAdminToken, "Heavy partners");
    expect(status).toBe(200);
    expect(hiders).toEqual([]);
  });

  it("does not shift the apparent hide-time when the same admin later pins or reorders the chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // peerOne hides the chip a week ago.
    await setHidden(peerOneToken, "Heavy partners", true);
    await exec(sql`
      UPDATE webhook_shared_view_prefs
      SET updated_at = NOW() - interval '7 days',
          hidden_at  = NOW() - interval '7 days'
      WHERE org_id = ${ORG_ID}
        AND user_id = ${peerOneId}
        AND name = 'Heavy partners'
    `);

    const before = await fetchHiders(authorToken, "Heavy partners");
    expect(before.status).toBe(200);
    expect(before.hiders).toHaveLength(1);
    const hiddenAtBefore = Date.parse(before.hiders[0]!.hiddenAt);

    // peerOne now PINS the same chip — touches updated_at but not
    // hidden_at, so the drill-down must still report the original
    // hide-time, not "today".
    const pinR = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Heavy partners")}`)
      .set("Authorization", `Bearer ${peerOneToken}`)
      .send({ pinned: true });
    expect(pinR.status).toBe(200);

    const after = await fetchHiders(authorToken, "Heavy partners");
    expect(after.status).toBe(200);
    expect(after.hiders).toHaveLength(1);
    const hiddenAtAfter = Date.parse(after.hiders[0]!.hiddenAt);
    // Same instant — the pin write must not have shifted it.
    expect(hiddenAtAfter).toBe(hiddenAtBefore);
    // And it's still about a week old, not "today".
    const ageDays = (Date.now() - hiddenAtAfter) / (1000 * 60 * 60 * 24);
    expect(ageDays).toBeGreaterThan(6);
  });

  it("re-stamps hide-time when an admin un-hides and then re-hides the chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    await setHidden(peerOneToken, "Heavy partners", true);
    // Backdate the original hide.
    await exec(sql`
      UPDATE webhook_shared_view_prefs
      SET hidden_at = NOW() - interval '30 days'
      WHERE org_id = ${ORG_ID}
        AND user_id = ${peerOneId}
        AND name = 'Heavy partners'
    `);
    // Unhide, then re-hide — this should reset the clock.
    await setHidden(peerOneToken, "Heavy partners", false);
    await setHidden(peerOneToken, "Heavy partners", true);

    const { status, hiders } = await fetchHiders(authorToken, "Heavy partners");
    expect(status).toBe(200);
    expect(hiders).toHaveLength(1);
    const ageSeconds = (Date.now() - Date.parse(hiders[0]!.hiddenAt)) / 1000;
    expect(ageSeconds).toBeLessThan(60);
  });

  // Task #451: hider drill-down now also surfaces the optional
  // one-line "why" each hider supplied alongside the chip's hide.
  // Reason is org-scoped (same auth surface as the rest of the
  // drill-down) and shows up as `reason: string|null` on each row.
  it("returns each hider's optional reason alongside their name", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
    // peerOne hides without a reason; peerTwo hides with one.
    const noReason = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Heavy partners")}`)
      .set("Authorization", `Bearer ${peerOneToken}`)
      .send({ hidden: true });
    expect(noReason.status).toBe(200);
    const withReason = await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Heavy partners")}`)
      .set("Authorization", `Bearer ${peerTwoToken}`)
      .send({ hidden: true, hideReason: "duplicates Acme" });
    expect(withReason.status).toBe(200);

    const r = await request()
      .get(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Heavy partners")}/hiders`)
      .set("Authorization", `Bearer ${authorToken}`);
    expect(r.status).toBe(200);
    const hiders = (r.body.hiders as Array<Hider & { reason: string | null }>);
    const byUser = new Map(hiders.map((h) => [h.userId, h] as const));
    expect(byUser.get(peerOneId)?.reason).toBeNull();
    expect(byUser.get(peerTwoId)?.reason).toBe("duplicates Acme");
  });

  it("requires authentication", async () => {
    const r = await request()
      .get(`/api/public-api/webhooks/saved-views/${encodeURIComponent("Heavy partners")}/hiders`);
    expect(r.status).toBe(401);
  });
});
