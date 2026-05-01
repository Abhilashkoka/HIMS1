import { describe, it, expect, beforeEach, vi } from "vitest";

type Sub = {
  id: number;
  org_id: number;
  branch_id: number | null;
  url: string;
  secret: string;
  event_types: string[];
  active: boolean;
};

type Delivery = {
  id: number;
  subscription_id: number;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  next_attempt_at: string;
  delivered_at: string | null;
  created_at: string;
  dropped_response_headers: string[] | null;
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
let nextSubId = 1;
let nextDelivId = 1;

// SQL flattener — same trick as webhook-branch-isolation.test.ts so we can
// inspect what drizzle is about to send to Postgres without standing up a
// real DB. We collect the literal text + params, then route on simple
// pattern matches.
function flatten(q: any, text: string[], params: any[]): void {
  if (q === null || q === undefined) { text.push("?"); params.push(q); return; }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?"); params.push(q); return;
  }
  if (Array.isArray(q)) { for (const c of q) flatten(c, text, params); return; }
  if (q.value !== undefined && !Array.isArray(q.queryChunks)) {
    if (Array.isArray(q.value)) text.push(q.value.join(""));
    else text.push(String(q.value));
    return;
  }
  if (Array.isArray(q.queryChunks)) {
    for (const c of q.queryChunks) flatten(c, text, params);
    return;
  }
  text.push("?"); params.push(q);
}
function compile(q: any): { text: string; params: any[] } {
  const t: string[] = []; const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = compile(q);
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // ─── getSubscription ───────────────────────────────────────────────
      // SELECT id, branch_id, url, event_types, active, created_at FROM
      // webhook_subscriptions WHERE id=? AND org_id=? [AND branch_id=ANY(?)] LIMIT 1
      if (text.includes("from webhook_subscriptions") && text.includes("select id, branch_id, url")) {
        const id = Number(params[0]);
        const orgId = Number(params[1]);
        const hasBranchFilter = text.includes("branch_id = any");
        const branchIds: number[] | null = hasBranchFilter
          ? String(params[2]).replace(/[{}]/g, "").split(",").map(Number)
          : null;
        const row = subs.find(s =>
          s.id === id && s.org_id === orgId &&
          (branchIds === null || (s.branch_id !== null && branchIds.includes(s.branch_id))),
        );
        return { rows: row ? [{ ...row }] : [] };
      }

      // ─── listDeliveriesForSubscription ─────────────────────────────────
      if (text.startsWith("select id, subscription_id, event_id") && text.includes("from webhook_deliveries")) {
        // Param order matches the SQL builder: subId, orgId, then any
        // active filter values in the order they appear in the query
        // text (status, eventType, since, until, cursor), and finally the
        // LIMIT value.
        let i = 0;
        const subId = Number(params[i++]);
        const orgId = Number(params[i++]);
        const valid = subs.some(s => s.id === subId && s.org_id === orgId);
        if (!valid) return { rows: [] };
        let statusFilter: string | null = null;
        let eventLike: string | null = null;
        let since: Date | null = null;
        let until: Date | null = null;
        let cursor: number | null = null;
        if (text.includes("and status =")) statusFilter = String(params[i++]);
        if (text.includes("and event_type ilike")) eventLike = String(params[i++]).toLowerCase();
        if (text.includes("and created_at >=")) since = new Date(String(params[i++]));
        if (text.includes("and created_at <=")) until = new Date(String(params[i++]));
        if (text.includes("and id <")) cursor = Number(params[i++]);
        const limitVal = Number(params[i]);
        const filtered = deliveries
          .filter(d => d.subscription_id === subId)
          .filter(d => statusFilter === null || d.status === statusFilter)
          .filter(d => eventLike === null || d.event_type.toLowerCase().includes(eventLike.replace(/%/g, "")))
          .filter(d => since === null || new Date(d.created_at) >= since)
          .filter(d => until === null || new Date(d.created_at) <= until)
          .filter(d => cursor === null || d.id < cursor)
          .sort((a, b) => b.id - a.id)
          .slice(0, Number.isFinite(limitVal) && limitVal > 0 ? limitVal : undefined)
          // Mirror the COALESCE(array_length(dropped_response_headers, 1), 0)
          // projection the real SQL adds so listDeliveriesForSubscription
          // callers can see the per-row count without opening the drawer
          // (Task #238).
          .map(d => ({
            ...d,
            dropped_response_headers_count: d.dropped_response_headers?.length ?? 0,
          }));
        return { rows: filtered };
      }

      // ─── redeliverDelivery ─────────────────────────────────────────────
      // UPDATE webhook_deliveries d SET status='retry', next_attempt_at=NOW(),
      // last_error=NULL FROM webhook_subscriptions s WHERE d.id=? AND
      // d.subscription_id=s.id AND d.status='failed' AND s.org_id=?
      // AND s.active=true [AND s.branch_id = ANY(?)]
      if (
        text.startsWith("update webhook_deliveries d") &&
        text.includes("d.status = 'failed'") &&
        text.includes("from webhook_subscriptions s")
      ) {
        const deliveryId = Number(params[0]);
        const orgId = Number(params[1]);
        const hasBranchFilter = text.includes("s.branch_id = any");
        const branchIds: number[] | null = hasBranchFilter
          ? String(params[2]).replace(/[{}]/g, "").split(",").map(Number)
          : null;
        const d = deliveries.find(x => x.id === deliveryId);
        if (!d || d.status !== "failed") return { rows: [] };
        const s = subs.find(x => x.id === d.subscription_id && x.org_id === orgId && x.active);
        if (!s) return { rows: [] };
        if (branchIds !== null && (s.branch_id === null || !branchIds.includes(s.branch_id))) {
          return { rows: [] };
        }
        d.status = "retry";
        d.last_error = null;
        d.next_attempt_at = new Date().toISOString();
        return { rows: [{ id: d.id }] };
      }

      // ── flushPending sweep / inserts: harmless no-op for these tests
      if (
        text.startsWith("update webhook_") || text.startsWith("with locked") ||
        text.startsWith("insert into webhook_")
      ) return { rows: [] };

      return { rows: [] };
    }),
  },
}));

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import {
  getSubscription, listDeliveriesForSubscription, redeliverDelivery,
} from "../services/public-api/webhooks";

function seedSub(orgId: number, branchId: number | null, active = true): Sub {
  const s: Sub = {
    id: nextSubId++, org_id: orgId, branch_id: branchId,
    url: "https://e.example.com", secret: "whsec_x",
    event_types: ["patient.created"], active,
  };
  subs.push(s);
  return s;
}
function seedDelivery(
  subId: number,
  status: string,
  last_error: string | null = "boom",
  droppedResponseHeaders: string[] | null = null,
): Delivery {
  const d: Delivery = {
    id: nextDelivId++, subscription_id: subId,
    event_id: `evt_${nextDelivId}`, event_type: "patient.created",
    status, attempts: 3, response_code: 500, last_error,
    next_attempt_at: new Date().toISOString(), delivered_at: null,
    created_at: new Date().toISOString(),
    dropped_response_headers: droppedResponseHeaders,
  };
  deliveries.push(d);
  return d;
}

beforeEach(() => {
  subs.length = 0; deliveries.length = 0;
  nextSubId = 1; nextDelivId = 1;
});

describe("getSubscription", () => {
  it("org-scoped admin sees subscriptions in their org", async () => {
    const s = seedSub(10, 1);
    const got = await getSubscription(10, s.id);
    expect(got?.id).toBe(s.id);
  });

  it("returns null for a subscription in another org", async () => {
    const s = seedSub(10, 1);
    const got = await getSubscription(99, s.id);
    expect(got).toBeNull();
  });

  it("branch-scoped admin sees only their branch's subs", async () => {
    const own = seedSub(10, 1);
    const other = seedSub(10, 2);
    const orgWide = seedSub(10, null);
    expect((await getSubscription(10, own.id, [1]))?.id).toBe(own.id);
    expect(await getSubscription(10, other.id, [1])).toBeNull();
    // org-wide (NULL) subscription is hidden from branch admins
    expect(await getSubscription(10, orgWide.id, [1])).toBeNull();
  });

  it("returns null when branch scope is empty", async () => {
    const s = seedSub(10, 1);
    expect(await getSubscription(10, s.id, [])).toBeNull();
  });
});

describe("listDeliveriesForSubscription", () => {
  it("returns deliveries for a sub the caller can see", async () => {
    const s = seedSub(10, 1);
    seedDelivery(s.id, "failed");
    seedDelivery(s.id, "delivered");
    const { rows } = await listDeliveriesForSubscription(10, s.id);
    expect(rows).toHaveLength(2);
  });

  it("does not return deliveries when subscription is in another org", async () => {
    const s = seedSub(10, 1);
    seedDelivery(s.id, "failed");
    const { rows } = await listDeliveriesForSubscription(99, s.id);
    expect(rows).toHaveLength(0);
  });

  it("filters by status", async () => {
    const s = seedSub(10, 1);
    seedDelivery(s.id, "failed");
    seedDelivery(s.id, "delivered");
    seedDelivery(s.id, "delivered");
    const { rows } = await listDeliveriesForSubscription(10, s.id, { status: "delivered" });
    expect(rows).toHaveLength(2);
  });

  it("ignores unknown status values (returns all rows)", async () => {
    const s = seedSub(10, 1);
    seedDelivery(s.id, "failed");
    seedDelivery(s.id, "delivered");
    const { rows } = await listDeliveriesForSubscription(10, s.id, { status: "; DROP TABLE--" });
    expect(rows).toHaveLength(2);
  });

  it("filters by event-type substring", async () => {
    const s = seedSub(10, 1);
    const a = seedDelivery(s.id, "delivered"); a.event_type = "patient.created";
    const b = seedDelivery(s.id, "delivered"); b.event_type = "appointment.created";
    const c = seedDelivery(s.id, "delivered"); c.event_type = "appointment.cancelled";
    const { rows } = await listDeliveriesForSubscription(10, s.id, { eventType: "appointment" });
    expect(rows).toHaveLength(2);
  });

  it("filters by date range (since / until)", async () => {
    const s = seedSub(10, 1);
    const oldRow = seedDelivery(s.id, "delivered");
    oldRow.created_at = "2026-01-01T00:00:00.000Z";
    const midRow = seedDelivery(s.id, "delivered");
    midRow.created_at = "2026-02-01T00:00:00.000Z";
    const newRow = seedDelivery(s.id, "delivered");
    newRow.created_at = "2026-03-01T00:00:00.000Z";
    const { rows } = await listDeliveriesForSubscription(10, s.id, {
      since: "2026-01-15T00:00:00.000Z",
      until: "2026-02-15T00:00:00.000Z",
    });
    expect(rows).toHaveLength(1);
    expect((rows[0] as { id: number }).id).toBe(midRow.id);
  });

  it("includes dropped_response_headers_count per row (0 when none discarded)", async () => {
    const s = seedSub(10, 1);
    seedDelivery(s.id, "delivered", null, null);
    seedDelivery(s.id, "delivered", null, []);
    seedDelivery(s.id, "delivered", null, ["x-debug-trace", "x-internal-id", "set-cookie"]);
    const { rows } = await listDeliveriesForSubscription(10, s.id);
    // Newest-first ordering: the 3-header row was inserted last so it
    // comes back first, then the empty array, then the NULL row.
    const counts = rows.map((r: any) => r.dropped_response_headers_count);
    expect(counts).toEqual([3, 0, 0]);
  });

  it("paginates with cursor and returns nextCursor", async () => {
    const s = seedSub(10, 1);
    for (let n = 0; n < 5; n++) seedDelivery(s.id, "delivered");
    const page1 = await listDeliveriesForSubscription(10, s.id, { limit: 2 });
    expect(page1.rows).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await listDeliveriesForSubscription(10, s.id, { limit: 2, cursor: page1.nextCursor! });
    expect(page2.rows).toHaveLength(2);
    const ids1 = page1.rows.map((r: any) => r.id);
    const ids2 = page2.rows.map((r: any) => r.id);
    expect(ids1.some(id => ids2.includes(id))).toBe(false);
    const page3 = await listDeliveriesForSubscription(10, s.id, { limit: 2, cursor: page2.nextCursor! });
    expect(page3.rows).toHaveLength(1);
    expect(page3.nextCursor).toBeNull();
  });
});

describe("redeliverDelivery", () => {
  it("re-queues a failed delivery and clears last_error", async () => {
    const s = seedSub(10, 1);
    const d = seedDelivery(s.id, "failed", "HTTP 500");
    const ok = await redeliverDelivery(10, d.id);
    expect(ok).toBe(true);
    expect(d.status).toBe("retry");
    expect(d.last_error).toBeNull();
  });

  it("refuses to re-queue a delivered webhook (would double-fire partner)", async () => {
    const s = seedSub(10, 1);
    const d = seedDelivery(s.id, "delivered", null);
    const ok = await redeliverDelivery(10, d.id);
    expect(ok).toBe(false);
    expect(d.status).toBe("delivered");
  });

  it("refuses to re-queue a row already in retry (avoids racing the flusher)", async () => {
    const s = seedSub(10, 1);
    const d = seedDelivery(s.id, "retry", "HTTP 500");
    const ok = await redeliverDelivery(10, d.id);
    expect(ok).toBe(false);
    expect(d.status).toBe("retry");
  });

  it("refuses to re-queue a pending row", async () => {
    const s = seedSub(10, 1);
    const d = seedDelivery(s.id, "pending", null);
    const ok = await redeliverDelivery(10, d.id);
    expect(ok).toBe(false);
  });

  it("refuses when the parent subscription is inactive", async () => {
    const s = seedSub(10, 1, /* active */ false);
    const d = seedDelivery(s.id, "failed", "HTTP 500");
    const ok = await redeliverDelivery(10, d.id);
    expect(ok).toBe(false);
  });

  it("refuses when the delivery is in another org", async () => {
    const s = seedSub(10, 1);
    const d = seedDelivery(s.id, "failed", "HTTP 500");
    const ok = await redeliverDelivery(99, d.id);
    expect(ok).toBe(false);
  });

  it("branch admin can re-queue a delivery for their own branch", async () => {
    const s = seedSub(10, 1);
    const d = seedDelivery(s.id, "failed", "HTTP 500");
    const ok = await redeliverDelivery(10, d.id, [1]);
    expect(ok).toBe(true);
  });

  it("branch admin cannot re-queue a delivery for another branch", async () => {
    const s = seedSub(10, 2);
    const d = seedDelivery(s.id, "failed", "HTTP 500");
    const ok = await redeliverDelivery(10, d.id, [1]);
    expect(ok).toBe(false);
    expect(d.status).toBe("failed");
  });

  it("branch admin cannot re-queue a delivery for an org-wide subscription", async () => {
    const s = seedSub(10, null);
    const d = seedDelivery(s.id, "failed", "HTTP 500");
    const ok = await redeliverDelivery(10, d.id, [1]);
    expect(ok).toBe(false);
  });

  it("returns false for an empty branch scope", async () => {
    const s = seedSub(10, 1);
    const d = seedDelivery(s.id, "failed", "HTTP 500");
    const ok = await redeliverDelivery(10, d.id, []);
    expect(ok).toBe(false);
  });
});
