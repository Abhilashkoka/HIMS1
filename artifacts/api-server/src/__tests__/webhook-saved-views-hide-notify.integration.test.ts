import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #404 — when a peer admin newly hides a shared chip, a targeted
// "hidden_by" event is emitted into the shared-view events feed
// addressed to the chip's author. The toast pipeline (the
// `?includeSelf=0` poll) surfaces broadcast events PLUS heads-ups
// addressed to the caller; the audit history panel
// (`?includeSelf=1`) keeps returning broadcast-only rows so the
// org-wide log stays clean. Authors can opt out per chip via
// PUT /saved-views/notify-on-hide/:name.

let app: Express;
let request: () => ReturnType<typeof supertest>;

const TAG = `__svdv404__${process.pid}`;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const ORG_ID = 991_404;

let savedViewsTable = "webhook_saved_views";

let authorId = 0;
let peerOneId = 0;
let peerTwoId = 0;
let authorToken = "";
let peerOneToken = "";
let peerTwoToken = "";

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
    VALUES (${`${TAG}-author`}, 'x', ${"Author"}, 'org_admin', NULL, true) RETURNING id
  `);
  authorId = Number(ua.rows[0]!.id);
  const u1 = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-peer1`}, 'x', ${"Peer One"}, 'org_admin', NULL, true) RETURNING id
  `);
  peerOneId = Number(u1.rows[0]!.id);
  const u2 = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-peer2`}, 'x', ${"Peer Two"}, 'org_admin', NULL, true) RETURNING id
  `);
  peerTwoId = Number(u2.rows[0]!.id);

  for (const [uid, label] of [[authorId, "author"], [peerOneId, "peer1"], [peerTwoId, "peer2"]] as const) {
    const sess = await exec<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${uid}, NULL, now(), now() + interval '1 hour', true) RETURNING id
    `);
    const token = makeToken(uid, Number(sess.rows[0]!.id), `${TAG}-${label}`, "org_admin");
    if (label === "author") authorToken = token;
    else if (label === "peer1") peerOneToken = token;
    else peerTwoToken = token;
  }

  await exec(sql`DELETE FROM ${sql.identifier(savedViewsTable)} WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);

  // Three shared chips published by the author so we can exercise
  // hide / re-hide / opt-out behaviour without polluting the others.
  for (const name of [
    "Heads-up alpha",
    "Heads-up beta",
    "Opt-out target",
    "Self-hide chip",
    "Re-hide chip",
  ]) {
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
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
  } catch { /* best-effort */ }
});

interface SharedViewEventRow {
  id: number;
  actorUserId: number;
  actorName: string | null;
  viewName: string;
  action: "updated" | "deleted" | "hidden_by";
  createdAt: string;
  targetUserId: number | null;
  hideReason: string | null;
  hideNotificationBody: string | null;
}
interface SavedViewRow {
  name: string;
  scope: "user" | "org";
  authorUserId?: number;
  hidden: boolean;
  notifyOnHide: boolean;
}

async function listEventsFor(token: string, includeSelf: boolean): Promise<SharedViewEventRow[]> {
  const qs = includeSelf ? "?includeSelf=1&limit=50" : "?limit=50";
  const r = await request()
    .get(`/api/public-api/webhooks/saved-views/events${qs}`)
    .set("Authorization", `Bearer ${token}`);
  expect(r.status).toBe(200);
  return r.body.events as SharedViewEventRow[];
}

async function listSavedViewsFor(token: string): Promise<SavedViewRow[]> {
  const r = await request()
    .get("/api/public-api/webhooks/saved-views")
    .set("Authorization", `Bearer ${token}`);
  expect(r.status).toBe(200);
  return r.body.rows as SavedViewRow[];
}

async function setHidden(
  token: string,
  name: string,
  hidden: boolean,
  hideReason?: string | null,
) {
  const body: { hidden: boolean; hideReason?: string | null } = { hidden };
  if (hideReason !== undefined) body.hideReason = hideReason;
  const r = await request()
    .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(name)}`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);
  expect(r.status).toBe(200);
}

describe("Task #404: notify-on-hide for shared chips", () => {
  it("baseline: notifyOnHide defaults to true on freshly published chips", async () => {
    const rows = await listSavedViewsFor(authorToken);
    const alpha = rows.find((r) => r.name === "Heads-up alpha")!;
    expect(alpha.scope).toBe("org");
    expect(alpha.notifyOnHide).toBe(true);
  });

  it("peer hide produces a targeted event the author receives via the toast poll", async () => {
    await setHidden(peerOneToken, "Heads-up alpha", true);
    const events = await listEventsFor(authorToken, false);
    const evt = events.find(
      (e) => e.viewName === "Heads-up alpha" && e.action === "hidden_by",
    );
    expect(evt).toBeDefined();
    expect(evt!.actorUserId).toBe(peerOneId);
    expect(evt!.targetUserId).toBe(authorId);
  });

  it("a different peer admin doesn't see another author's heads-up", async () => {
    const events = await listEventsFor(peerTwoToken, false);
    const leak = events.find(
      (e) => e.viewName === "Heads-up alpha" && e.action === "hidden_by",
    );
    expect(leak).toBeUndefined();
  });

  it("audit history panel never returns hidden_by rows even for the author", async () => {
    // includeSelf=1 is the panel mode and explicitly omits the
    // targeted-event filter so per-author hide notifications never
    // pollute the org-wide log.
    const events = await listEventsFor(authorToken, true);
    const leak = events.find((e) => e.action === "hidden_by");
    expect(leak).toBeUndefined();
  });

  it("self-hide by the author does NOT emit a heads-up event", async () => {
    await setHidden(authorToken, "Self-hide chip", true);
    const events = await listEventsFor(authorToken, false);
    const leak = events.find(
      (e) => e.viewName === "Self-hide chip" && e.action === "hidden_by",
    );
    expect(leak).toBeUndefined();
  });

  it("re-hiding an already-hidden chip is silent (no duplicate heads-up)", async () => {
    // Peer one already hid "Heads-up alpha" above; re-PUTting the
    // same hidden=true must not enqueue a second event for the
    // author. We snapshot the count before and after.
    const before = (await listEventsFor(authorToken, false)).filter(
      (e) => e.viewName === "Heads-up alpha" && e.action === "hidden_by",
    ).length;
    await setHidden(peerOneToken, "Heads-up alpha", true);
    const after = (await listEventsFor(authorToken, false)).filter(
      (e) => e.viewName === "Heads-up alpha" && e.action === "hidden_by",
    ).length;
    expect(after).toBe(before);
  });

  it("after author opts out, peer hides are silent for that chip", async () => {
    // Author flips notifyOnHide off on the chip.
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/notify-on-hide/${encodeURIComponent("Opt-out target")}`)
      .set("Authorization", `Bearer ${authorToken}`)
      .send({ notifyOnHide: false });
    expect(r.status).toBe(200);
    const optedOut = (r.body.rows as SavedViewRow[]).find(
      (x) => x.name === "Opt-out target",
    )!;
    expect(optedOut.notifyOnHide).toBe(false);
    // Peer hides the opted-out chip — no event should land for the
    // author. Use a fresh peer (peerTwo) so we don't conflate with
    // any earlier setup activity.
    await setHidden(peerTwoToken, "Opt-out target", true);
    const events = await listEventsFor(authorToken, false);
    const leak = events.find(
      (e) => e.viewName === "Opt-out target" && e.action === "hidden_by",
    );
    expect(leak).toBeUndefined();
  });

  it("non-author peer cannot toggle the author's notify-on-hide", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/notify-on-hide/${encodeURIComponent("Heads-up beta")}`)
      .set("Authorization", `Bearer ${peerOneToken}`)
      .send({ notifyOnHide: false });
    expect(r.status).toBe(403);
    // Author's preference unchanged.
    const rows = await listSavedViewsFor(authorToken);
    const beta = rows.find((r) => r.name === "Heads-up beta")!;
    expect(beta.notifyOnHide).toBe(true);
  });

  it("notify-on-hide on a non-existent chip returns 404", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/notify-on-hide/${encodeURIComponent("Not a chip")}`)
      .set("Authorization", `Bearer ${authorToken}`)
      .send({ notifyOnHide: false });
    expect(r.status).toBe(404);
  });

  it("notify-on-hide with no boolean field returns 400", async () => {
    const r = await request()
      .put(`/api/public-api/webhooks/saved-views/notify-on-hide/${encodeURIComponent("Heads-up beta")}`)
      .set("Authorization", `Bearer ${authorToken}`)
      .send({});
    expect(r.status).toBe(400);
  });

  // Task #970 — surface the hider's rationale (Task #451) inline in
  // the chip-author hide-notification body so the author sees the
  // context without clicking through to the drill-down. Captured on
  // the event row at hide time so later prefs mutations don't
  // retroactively rewrite the heads-up.
  describe("Task #970: hider's reason rides the heads-up event", () => {
    it("hide WITH a reason — payload carries the trimmed text and renders it in the body", async () => {
      // Use a fresh chip so this test is independent of the rest.
      const name = "Reason chip";
      const r = await request()
        .post("/api/public-api/webhooks/saved-views")
        .set("Authorization", `Bearer ${authorToken}`)
        .send({ name, subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org" });
      expect(r.status).toBe(200);
      // Peer hides with a reason — the route trims surrounding
      // whitespace before the service writes the event row, so we
      // expect the trimmed value on the wire.
      await setHidden(peerOneToken, name, true, "  duplicates Acme  ");
      const events = await listEventsFor(authorToken, false);
      const evt = events.find(
        (e) => e.viewName === name && e.action === "hidden_by",
      );
      expect(evt).toBeDefined();
      expect(evt!.actorUserId).toBe(peerOneId);
      expect(evt!.targetUserId).toBe(authorId);
      expect(evt!.hideReason).toBe("duplicates Acme");
      // Reason renders in the hide-notification body line.
      expect(evt!.hideNotificationBody).not.toBeNull();
      expect(evt!.hideNotificationBody!).toContain("duplicates Acme");
      expect(evt!.hideNotificationBody!).not.toContain("no reason given");
    });

    it("hide WITHOUT a reason — body falls back to 'no reason given' and omits any reason text", async () => {
      const name = "No-reason chip";
      const r = await request()
        .post("/api/public-api/webhooks/saved-views")
        .set("Authorization", `Bearer ${authorToken}`)
        .send({ name, subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org" });
      expect(r.status).toBe(200);
      // Peer hides via the textarea-skipped path — no hideReason
      // field on the body, so the column collapses to NULL.
      await setHidden(peerOneToken, name, true);
      const events = await listEventsFor(authorToken, false);
      const evt = events.find(
        (e) => e.viewName === name && e.action === "hidden_by",
      );
      expect(evt).toBeDefined();
      expect(evt!.hideReason).toBeNull();
      // Body still names the hider, falls back to "no reason given",
      // and the actual (non-existent) reason text is omitted.
      expect(evt!.hideNotificationBody).not.toBeNull();
      expect(evt!.hideNotificationBody!).toContain("no reason given");
    });

    it("hide with a whitespace-only reason — collapses to null and renders 'no reason given'", async () => {
      // Mirrors the prefs-route trim behaviour: an all-whitespace
      // input is indistinguishable from "no reason given" for the
      // author and writes NULL to both the prefs and the event row.
      const name = "Whitespace reason chip";
      const r = await request()
        .post("/api/public-api/webhooks/saved-views")
        .set("Authorization", `Bearer ${authorToken}`)
        .send({ name, subSort: null, minMb: "", minRows: "", subUrlQuery: "", scope: "org" });
      expect(r.status).toBe(200);
      await setHidden(peerOneToken, name, true, "   \t   ");
      const events = await listEventsFor(authorToken, false);
      const evt = events.find(
        (e) => e.viewName === name && e.action === "hidden_by",
      );
      expect(evt).toBeDefined();
      expect(evt!.hideReason).toBeNull();
      expect(evt!.hideNotificationBody).not.toBeNull();
      expect(evt!.hideNotificationBody!).toContain("no reason given");
    });

    it("non-hidden_by events never surface a hideReason or notification body", async () => {
      // Sanity-check the wire shape: edit/delete events must come
      // back with hideReason === null AND hideNotificationBody ===
      // null because the body is only meaningful for hidden_by rows.
      const events = await listEventsFor(authorToken, true);
      for (const e of events) {
        if (e.action !== "hidden_by") {
          expect(e.hideReason).toBeNull();
          expect(e.hideNotificationBody).toBeNull();
        }
      }
    });
  });

  it("toggling hidden back to false then true emits a fresh heads-up", async () => {
    // The "new hide" rule is keyed off the false→true edge — once
    // the peer has unhidden the chip, a subsequent re-hide is a
    // genuinely new hide and must notify the author again.
    await setHidden(peerOneToken, "Re-hide chip", true);
    const firstCount = (await listEventsFor(authorToken, false)).filter(
      (e) => e.viewName === "Re-hide chip" && e.action === "hidden_by",
    ).length;
    expect(firstCount).toBeGreaterThanOrEqual(1);
    await setHidden(peerOneToken, "Re-hide chip", false);
    await setHidden(peerOneToken, "Re-hide chip", true);
    const secondCount = (await listEventsFor(authorToken, false)).filter(
      (e) => e.viewName === "Re-hide chip" && e.action === "hidden_by",
    ).length;
    expect(secondCount).toBe(firstCount + 1);
  });
});
