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

  // Task #451: optional one-line "why" the hider supplied. Stored
  // on webhook_shared_view_prefs.hide_reason and surfaced through
  // the existing hider drill-down. Server-side cap is 200 chars
  // and a whitespace-only entry collapses to NULL so the drill-down
  // doesn't render a blank line.
  describe("Task #451: hide_reason capture and trim/cap behaviour", () => {
    const HIDE_URL = (n: string) =>
      `/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(n)}`;

    async function dbReason(name: string, userId: number): Promise<string | null> {
      const r = await exec<{ hide_reason: string | null }>(sql`
        SELECT hide_reason FROM webhook_shared_view_prefs
        WHERE org_id = ${ORG_ID} AND user_id = ${userId} AND name = ${name}
      `);
      return r.rows[0]?.hide_reason ?? null;
    }

    it("PUT { hidden: true, hideReason } persists the trimmed reason", async () => {
      await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
      const r = await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true, hideReason: "  query is stale  " });
      expect(r.status).toBe(200);
      expect(await dbReason("Heavy partners", adminBId)).toBe("query is stale");
    });

    it("PUT { hidden: true } with no reason field writes NULL", async () => {
      await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
      const r = await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true });
      expect(r.status).toBe(200);
      expect(await dbReason("Heavy partners", adminBId)).toBeNull();
    });

    it("explicit null hideReason on hide writes NULL (Skip in the popover)", async () => {
      await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
      const r = await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true, hideReason: null });
      expect(r.status).toBe(200);
      expect(await dbReason("Heavy partners", adminBId)).toBeNull();
    });

    it("whitespace-only hideReason collapses to NULL", async () => {
      await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
      const r = await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true, hideReason: "    \t   " });
      expect(r.status).toBe(200);
      expect(await dbReason("Heavy partners", adminBId)).toBeNull();
    });

    it("hideReason longer than 200 chars is truncated server-side", async () => {
      await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
      const longish = "x".repeat(500);
      const r = await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true, hideReason: longish });
      expect(r.status).toBe(200);
      const stored = await dbReason("Heavy partners", adminBId);
      expect(stored).not.toBeNull();
      expect(stored!.length).toBe(200);
    });

    it("unhide clears any previously-stored reason", async () => {
      await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
      // Hide with reason, then unhide → row should keep the soft-state
      // bookkeeping but drop the rationale.
      await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true, hideReason: "wrong filters" });
      expect(await dbReason("Heavy partners", adminBId)).toBe("wrong filters");
      const u = await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: false });
      expect(u.status).toBe(200);
      expect(await dbReason("Heavy partners", adminBId)).toBeNull();
    });

    // Task #972: reason-only PUT lets admins update the rationale on
    // a chip they already hid without unhiding-then-rehiding (which
    // would clobber the original hidden_at and break the drill-down's
    // "Hidden N days ago" clock). The route now accepts a body with
    // only `hideReason` and the service updates ONLY hide_reason +
    // updated_at on the caller's existing hidden=true prefs row.
    describe("reason-only PUT", () => {
      it("updates hide_reason without touching hidden / hidden_at", async () => {
        await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
        // Hide first, capture the original hidden_at, then issue a
        // reason-only PUT and verify the timestamp is unchanged.
        await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hidden: true, hideReason: "stale query" });
        const before = await exec<{ hidden: boolean; hidden_at: string | null; hide_reason: string | null }>(sql`
          SELECT hidden, hidden_at, hide_reason FROM webhook_shared_view_prefs
          WHERE org_id = ${ORG_ID} AND user_id = ${adminBId} AND name = ${"Heavy partners"}
        `);
        expect(before.rows[0]!.hidden).toBe(true);
        expect(before.rows[0]!.hidden_at).not.toBeNull();
        expect(before.rows[0]!.hide_reason).toBe("stale query");
        const originalHiddenAt = before.rows[0]!.hidden_at;

        // Sleep a hair so a NOW() leak would surface as a different
        // timestamp; with the reason-only branch the column is left
        // alone so the value should match `originalHiddenAt` exactly.
        await new Promise((r) => setTimeout(r, 25));

        const r = await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hideReason: "  duplicates 'Acme failures'  " });
        expect(r.status).toBe(200);

        const after = await exec<{ hidden: boolean; hidden_at: string | null; hide_reason: string | null }>(sql`
          SELECT hidden, hidden_at, hide_reason FROM webhook_shared_view_prefs
          WHERE org_id = ${ORG_ID} AND user_id = ${adminBId} AND name = ${"Heavy partners"}
        `);
        expect(after.rows[0]!.hidden).toBe(true);
        expect(after.rows[0]!.hidden_at).toEqual(originalHiddenAt);
        expect(after.rows[0]!.hide_reason).toBe("duplicates 'Acme failures'");
      });

      it("explicit null hideReason clears the rationale but keeps the hide", async () => {
        await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
        await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hidden: true, hideReason: "wrong filters" });
        const r = await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hideReason: null });
        expect(r.status).toBe(200);
        const after = await exec<{ hidden: boolean; hidden_at: string | null; hide_reason: string | null }>(sql`
          SELECT hidden, hidden_at, hide_reason FROM webhook_shared_view_prefs
          WHERE org_id = ${ORG_ID} AND user_id = ${adminBId} AND name = ${"Heavy partners"}
        `);
        expect(after.rows[0]!.hidden).toBe(true);
        expect(after.rows[0]!.hidden_at).not.toBeNull();
        expect(after.rows[0]!.hide_reason).toBeNull();
      });

      it("returns 404 when caller has not hidden the chip", async () => {
        // Caller has no prefs row at all for this chip — the
        // reason-only branch should refuse to spawn a hidden=false
        // row carrying a stray rationale.
        await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
        const r = await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hideReason: "shouldn't apply" });
        expect(r.status).toBe(404);
        const exists = await exec(sql`
          SELECT 1 FROM webhook_shared_view_prefs
          WHERE org_id = ${ORG_ID} AND user_id = ${adminBId} AND name = ${"Heavy partners"}
        `);
        expect(exists.rows.length).toBe(0);
      });

      it("returns 404 when caller previously unhid the chip (hidden=false row)", async () => {
        // Hide → unhide leaves a hidden=false prefs row. A later
        // reason-only PUT must not write a rationale onto that row;
        // the only path that legitimately writes hide_reason is a
        // currently-hidden chip.
        await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
        await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hidden: true, hideReason: "stale" });
        await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hidden: false });
        const r = await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hideReason: "shouldn't apply" });
        expect(r.status).toBe(404);
        const after = await exec<{ hidden: boolean; hide_reason: string | null }>(sql`
          SELECT hidden, hide_reason FROM webhook_shared_view_prefs
          WHERE org_id = ${ORG_ID} AND user_id = ${adminBId} AND name = ${"Heavy partners"}
        `);
        expect(after.rows[0]!.hidden).toBe(false);
        expect(after.rows[0]!.hide_reason).toBeNull();
      });

      it("saved-views response surfaces caller's own hideReason", async () => {
        await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
        await request()
          .put(HIDE_URL("Heavy partners"))
          .set("Authorization", `Bearer ${adminBToken}`)
          .send({ hidden: true, hideReason: "duplicate" });
        const list = await request()
          .get("/api/public-api/webhooks/saved-views")
          .set("Authorization", `Bearer ${adminBToken}`);
        expect(list.status).toBe(200);
        const row = (list.body.rows as Array<{ name: string; hideReason: string | null; hidden: boolean }>)
          .find((r) => r.name === "Heavy partners")!;
        expect(row.hidden).toBe(true);
        expect(row.hideReason).toBe("duplicate");

        // Other admins (who haven't hidden the chip) get null on
        // their own row — the field exposes only the caller's row.
        const listA = await request()
          .get("/api/public-api/webhooks/saved-views")
          .set("Authorization", `Bearer ${adminAToken}`);
        const rowA = (listA.body.rows as Array<{ name: string; hideReason: string | null; hidden: boolean }>)
          .find((r) => r.name === "Heavy partners")!;
        expect(rowA.hidden).toBe(false);
        expect(rowA.hideReason).toBeNull();
      });
    });

    it("pin-only PUT (no hidden field) preserves an existing reason", async () => {
      await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
      // Hide with reason, then toggle pin separately — the rationale
      // shouldn't be dropped just because the admin pinned the chip.
      await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true, hideReason: "duplicate of Acme" });
      const p = await request()
        .put(HIDE_URL("Heavy partners"))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ pinned: true });
      expect(p.status).toBe(200);
      expect(await dbReason("Heavy partners", adminBId)).toBe("duplicate of Acme");
    });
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

describe("Task #408: bulk-unhide shared chips in one round-trip", () => {
  const bulkUrl = "/api/public-api/webhooks/saved-views/shared-prefs-bulk";
  const perChipUrl = (n: string) =>
    `/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(n)}`;

  // Hide all three shared chips for admin B so each test starts from
  // a deterministic "everything is hidden" baseline. Uses the existing
  // per-chip endpoint so the bulk endpoint under test is exercised in
  // isolation.
  async function hideAllThreeForB(): Promise<void> {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    for (const name of ["Heavy partners", "Acme failures", "Slow finance"]) {
      const r = await request()
        .put(perChipUrl(name))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true });
      expect(r.status).toBe(200);
    }
  }

  it("PUT shared-prefs-bulk clears hidden on every named chip in one call", async () => {
    await hideAllThreeForB();
    // Sanity: every chip starts hidden for B.
    const before = await listForB();
    const beforeShared = before.filter((r) =>
      ["Heavy partners", "Acme failures", "Slow finance"].includes(r.name),
    );
    expect(beforeShared.every((r) => r.hidden)).toBe(true);

    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    expect(r.status).toBe(200);
    expect(r.body.updated).toEqual(
      expect.arrayContaining(["Heavy partners", "Acme failures", "Slow finance"]),
    );
    expect(r.body.skipped).toEqual([]);
    // Refreshed saved-views list comes back in the same response —
    // no follow-up GET required.
    const rows = r.body.rows as SavedViewRow[];
    const shared = rows.filter((x) =>
      ["Heavy partners", "Acme failures", "Slow finance"].includes(x.name),
    );
    expect(shared.length).toBe(3);
    for (const row of shared) {
      expect(row.hidden).toBe(false);
    }
  });

  it("bulk hide=true sets hidden on every named chip", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures"],
        hidden: true,
      });
    expect(r.status).toBe(200);
    const rows = r.body.rows as SavedViewRow[];
    const heavy = rows.find((x) => x.name === "Heavy partners")!;
    const acme = rows.find((x) => x.name === "Acme failures")!;
    const slow = rows.find((x) => x.name === "Slow finance")!;
    expect(heavy.hidden).toBe(true);
    expect(acme.hidden).toBe(true);
    // The chip not in the names list stays unaffected.
    expect(slow.hidden).toBe(false);
  });

  it("bulk pref change is per-user — peer A's view is unaffected", async () => {
    await hideAllThreeForB();
    await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    const r = await request()
      .get("/api/public-api/webhooks/saved-views")
      .set("Authorization", `Bearer ${adminAToken}`);
    expect(r.status).toBe(200);
    // Admin A never hid these chips so the bulk action on B's prefs
    // can't touch A's `hidden` flags.
    const aShared = (r.body.rows as SavedViewRow[]).filter((x) =>
      ["Heavy partners", "Acme failures", "Slow finance"].includes(x.name),
    );
    for (const row of aShared) {
      expect(row.hidden).toBe(false);
    }
  });

  it("unknown names are silently skipped, valid names still apply", async () => {
    await hideAllThreeForB();
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Does not exist", "Heavy partners", "Acme failures"],
        hidden: false,
      });
    expect(r.status).toBe(200);
    expect(r.body.skipped).toEqual(["Does not exist"]);
    expect(r.body.updated).toEqual(
      expect.arrayContaining(["Heavy partners", "Acme failures"]),
    );
    const rows = r.body.rows as SavedViewRow[];
    expect(rows.find((x) => x.name === "Heavy partners")!.hidden).toBe(false);
    expect(rows.find((x) => x.name === "Acme failures")!.hidden).toBe(false);
    // The chip we never asked about stays in its prior hidden state.
    expect(rows.find((x) => x.name === "Slow finance")!.hidden).toBe(true);
  });

  it("unhide preserves a previously-pinned chip's pin position", async () => {
    // Pin Acme, then hide it. Bulk-unhide must not clear the pin —
    // the admin's prior intent has to survive the bulk action.
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    await request()
      .put(perChipUrl("Acme failures"))
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ pinned: true });
    await request()
      .put(perChipUrl("Acme failures"))
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ hidden: true });
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Acme failures"], hidden: false });
    expect(r.status).toBe(200);
    const acme = (r.body.rows as SavedViewRow[]).find(
      (x) => x.name === "Acme failures",
    )!;
    expect(acme.hidden).toBe(false);
    expect(acme.pinned).toBe(true);
  });

  it("PUT without a names array returns 400", async () => {
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ hidden: false });
    expect(r.status).toBe(400);
  });

  it("PUT without a boolean hidden returns 400", async () => {
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Heavy partners"] });
    expect(r.status).toBe(400);
  });

  it("empty names array is a no-op (200, refreshed list returned)", async () => {
    await hideAllThreeForB();
    const before = (await listForB())
      .filter((x) => ["Heavy partners", "Acme failures", "Slow finance"].includes(x.name))
      .map((x) => ({ name: x.name, hidden: x.hidden }));
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: [], hidden: false });
    expect(r.status).toBe(200);
    expect(r.body.updated).toEqual([]);
    expect(r.body.skipped).toEqual([]);
    const after = (r.body.rows as SavedViewRow[])
      .filter((x) => ["Heavy partners", "Acme failures", "Slow finance"].includes(x.name))
      .map((x) => ({ name: x.name, hidden: x.hidden }));
    expect(after).toEqual(before);
  });
});

// Task #615 — companion to the bulk-unhide PUT above. The chip-row
// "Unhide all" toast surfaces an Undo affordance backed by a one-shot
// token + the prior hidden-chip snapshot. Mirrors the default-view
// history-clear undo's three-way failure shape (Task #540) so the
// toast can render copy that matches what actually happened
// (expired vs. consumed vs. not-yours).
describe("Task #615: undo bulk-unhide of shared chips", () => {
  const bulkUrl = "/api/public-api/webhooks/saved-views/shared-prefs-bulk";
  const undoUrl =
    "/api/public-api/webhooks/saved-views/shared-prefs-bulk/undo";
  const perChipUrl = (n: string) =>
    `/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(n)}`;

  // Reset B's prefs and re-hide every shared chip so each test starts
  // from "everything is hidden", which is the only state the unhide
  // path actually has anything to undo.
  async function hideAllThreeForB(): Promise<void> {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    for (const name of ["Heavy partners", "Acme failures", "Slow finance"]) {
      const r = await request()
        .put(perChipUrl(name))
        .set("Authorization", `Bearer ${adminBToken}`)
        .send({ hidden: true });
      expect(r.status).toBe(200);
    }
  }

  it("PUT bulk unhide returns an undoToken + prior snapshot", async () => {
    await hideAllThreeForB();
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    expect(r.status).toBe(200);
    expect(typeof r.body.undoToken).toBe("string");
    expect((r.body.undoToken as string).length).toBeGreaterThan(0);
    const priorNames = (r.body.prior as Array<{ name: string }>).map(
      (p) => p.name,
    );
    expect(priorNames).toEqual(
      expect.arrayContaining(["Heavy partners", "Acme failures", "Slow finance"]),
    );
  });

  it("hide direction never returns an undoToken", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures"],
        hidden: true,
      });
    expect(r.status).toBe(200);
    expect(r.body.undoToken).toBeNull();
    expect(r.body.prior).toEqual([]);
  });

  it("no-op unhide (every chip already visible) returns null undoToken", async () => {
    // Start from "everything visible" so the bulk unhide has nothing
    // to actually undo. Suppressing the token here is what stops the
    // UI from rendering an Undo button that would 410 on click.
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    const r = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    expect(r.status).toBe(200);
    expect(r.body.undoToken).toBeNull();
    expect(r.body.prior).toEqual([]);
  });

  it("POST undo restores every chip in the staged snapshot", async () => {
    await hideAllThreeForB();
    const put = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    expect(put.status).toBe(200);
    const token = put.body.undoToken as string;
    expect(token).toBeTruthy();

    const r = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ token });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.restored).toBe(3);
    const shared = (r.body.rows as SavedViewRow[]).filter((x) =>
      ["Heavy partners", "Acme failures", "Slow finance"].includes(x.name),
    );
    expect(shared.length).toBe(3);
    for (const row of shared) {
      expect(row.hidden).toBe(true);
    }
  });

  it("undo is single-use — second call with the same token returns 410 undo_consumed", async () => {
    await hideAllThreeForB();
    const put = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    const token = put.body.undoToken as string;

    const first = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ token });
    expect(first.status).toBe(200);

    const second = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ token });
    expect(second.status).toBe(410);
    expect(second.body.error).toBe("undo_consumed");
  });

  it("undo from a different admin returns 410 undo_not_yours and leaves the row claimable", async () => {
    await hideAllThreeForB();
    const put = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    const token = put.body.undoToken as string;

    // Admin A in the same org tries to claim B's token.
    const wrong = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminAToken}`)
      .send({ token });
    expect(wrong.status).toBe(410);
    expect(wrong.body.error).toBe("undo_not_yours");

    // The staging row is preserved so the rightful owner can still
    // claim it after the cross-user replay attempt.
    const right = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ token });
    expect(right.status).toBe(200);
    expect(right.body.ok).toBe(true);
  });

  it("undo past the recovery window returns 410 undo_expired", async () => {
    await hideAllThreeForB();
    const put = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({
        names: ["Heavy partners", "Acme failures", "Slow finance"],
        hidden: false,
      });
    const token = put.body.undoToken as string;

    // Force the token's expires_at into the past without sleeping
    // the real 15s window. Mirrors the default-view undo test's
    // approach so the suite stays fast.
    const sv = await import("../services/public-api/saved-views");
    await sv._expireAllSharedUnhideUndoEntriesForTest();

    const r = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ token });
    expect(r.status).toBe(410);
    expect(r.body.error).toBe("undo_expired");
  });

  it("POST undo without a token returns 400", async () => {
    const r = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({});
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("token_required");
  });

  // Task #451: bulk-undo of an unhide must round-trip the hider's
  // optional rationale alongside hidden_at — otherwise a recovery
  // click would silently strip the "why" the admin originally typed
  // and the chip's drill-down would no longer match its pre-unhide
  // state.
  it("undo restores the hide_reason that was on the chip pre-unhide", async () => {
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    // Hide with a reason via the canonical PUT so we exercise the
    // same code path the chip's popover uses.
    await request()
      .put(`/api/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent("Heavy partners")}`)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ hidden: true, hideReason: "stale query" });

    // Bulk-unhide → row's hide_reason should clear, undo token issued.
    const put = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Heavy partners"], hidden: false });
    expect(put.status).toBe(200);
    const token = put.body.undoToken as string;
    expect(typeof token).toBe("string");
    const cleared = await exec<{ hide_reason: string | null }>(sql`
      SELECT hide_reason FROM webhook_shared_view_prefs
      WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}
        AND name = ${"Heavy partners"}
    `);
    expect(cleared.rows[0]?.hide_reason ?? null).toBeNull();

    // Undo restores both the hidden flag AND the original rationale.
    const undo = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ token });
    expect(undo.status).toBe(200);
    const restored = await exec<{ hide_reason: string | null; hidden: boolean }>(sql`
      SELECT hidden, hide_reason FROM webhook_shared_view_prefs
      WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}
        AND name = ${"Heavy partners"}
    `);
    expect(restored.rows[0]?.hidden).toBe(true);
    expect(restored.rows[0]?.hide_reason).toBe("stale query");
  });

  it("undo preserves the original hidden_at timestamp", async () => {
    // Hide one chip with a known hidden_at well in the past so we
    // can assert the undo restored it byte-for-byte rather than
    // re-stamping NOW(). The "Hidden N days ago" drill-down would
    // silently reset otherwise.
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}`);
    const fixedAt = "2024-01-15 10:00:00+00";
    await exec(sql`
      INSERT INTO webhook_shared_view_prefs
        (org_id, user_id, name, hidden, hidden_at, pinned_at, pin_sort_order)
      VALUES
        (${ORG_ID}, ${adminBId}, ${"Heavy partners"}, true,
         ${fixedAt}::timestamptz, NULL, NULL)
    `);

    const put = await request()
      .put(bulkUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ names: ["Heavy partners"], hidden: false });
    const token = put.body.undoToken as string;

    const undo = await request()
      .post(undoUrl)
      .set("Authorization", `Bearer ${adminBToken}`)
      .send({ token });
    expect(undo.status).toBe(200);

    const persisted = await exec<{ hidden_at: Date }>(sql`
      SELECT hidden_at FROM webhook_shared_view_prefs
      WHERE org_id = ${ORG_ID} AND user_id = ${adminBId}
        AND name = ${"Heavy partners"}
    `);
    const restoredAt = new Date(persisted.rows[0]!.hidden_at).toISOString();
    expect(restoredAt).toBe(new Date(fixedAt).toISOString());
  });
});
