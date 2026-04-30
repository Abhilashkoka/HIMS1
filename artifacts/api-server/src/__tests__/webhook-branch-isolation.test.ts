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
};

const subs: Sub[] = [];
const deliveries: Delivery[] = [];
let nextSubId = 1;
let nextDelivId = 1;

function flatten(q: any, text: string[], params: any[]): void {
  if (q === null || q === undefined) {
    text.push("?");
    params.push(q);
    return;
  }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?");
    params.push(q);
    return;
  }
  if (Array.isArray(q)) {
    for (const c of q) flatten(c, text, params);
    return;
  }
  // StringChunk: { value: [string] } (no queryChunks)
  if (q.value !== undefined && !Array.isArray(q.queryChunks)) {
    if (Array.isArray(q.value)) text.push(q.value.join(""));
    else text.push(String(q.value));
    return;
  }
  // SQL: has queryChunks
  if (Array.isArray(q.queryChunks)) {
    for (const c of q.queryChunks) flatten(c, text, params);
    return;
  }
  // Param-like
  text.push("?");
  params.push(q);
}

function compile(q: any): { text: string; params: any[] } {
  const t: string[] = [];
  const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

vi.mock("@workspace/db", () => {
  return {
    db: {
      execute: vi.fn(async (q: any) => {
        const { text, params } = compile(q);
        if (
          text.includes("create table") ||
          text.includes("alter table") ||
          text.includes("create index") ||
          text.includes("create unique index")
        ) {
          return { rows: [] };
        }
        if (text.startsWith("insert into webhook_subscriptions")) {
          // Param order matches: orgId, branchId, url, secret, eventsLit, createdBy
          const [orgId, branchId, url, secret, eventsLit, _createdBy] = params;
          const row: Sub = {
            id: nextSubId++,
            org_id: Number(orgId),
            branch_id: branchId == null ? null : Number(branchId),
            url: String(url),
            secret: String(secret),
            event_types: parseArrayLit(String(eventsLit)),
            active: true,
          };
          subs.push(row);
          return { rows: [{ id: row.id }] };
        }
        if (
          text.startsWith("select id from webhook_subscriptions") ||
          (text.includes("from webhook_subscriptions") && text.includes("select id"))
        ) {
          // Find org param (first ?), event-type param (last ?), branch param (middle if exists)
          // Easier: rely on placement keywords.
          const orgId = Number(params[0]);
          const anyMatch = text.includes("branch_id = any(");
          const orMatch = !anyMatch && text.includes("branch_id is null or branch_id =");
          const onlyNull = !orMatch && !anyMatch && text.includes("and branch_id is null");
          let branchVals: number[] = [];
          let eventType: string;
          if (anyMatch) {
            // Multi-branch fan-out (task-171). The branch list is
            // bound as a Postgres array literal parameter (e.g.
            // "{3,5}") at params[1]; eventType is at params[2].
            const lit = String(params[1] ?? "");
            const inner = lit.replace(/^\{|\}$/g, "");
            branchVals = inner
              ? inner
                  .split(",")
                  .map((s) => Number(s.trim()))
                  .filter((n) => Number.isFinite(n))
              : [];
            eventType = String(params[2]);
          } else if (orMatch) {
            branchVals = [Number(params[1])];
            eventType = String(params[2]);
          } else {
            eventType = String(params[1]);
          }
          const matched = subs.filter((s) => {
            if (s.org_id !== orgId || !s.active) return false;
            if (anyMatch) {
              if (!(s.branch_id === null || branchVals.includes(s.branch_id))) return false;
            } else if (orMatch) {
              if (!(s.branch_id === null || s.branch_id === branchVals[0])) return false;
            } else if (onlyNull) {
              if (s.branch_id !== null) return false;
            }
            if (!(s.event_types.includes(eventType) || s.event_types.includes("*"))) return false;
            return true;
          });
          return { rows: matched.map((s) => ({ id: s.id })) };
        }
        if (text.startsWith("insert into webhook_deliveries")) {
          const [subId, eventId, eventType] = params;
          if (
            deliveries.some(
              (d) => d.subscription_id === Number(subId) && d.event_id === String(eventId),
            )
          ) {
            return { rows: [] };
          }
          deliveries.push({
            id: nextDelivId++,
            subscription_id: Number(subId),
            event_id: String(eventId),
            event_type: String(eventType),
          });
          return { rows: [] };
        }
        if (text.startsWith("update webhook_") || text.startsWith("with locked")) {
          return { rows: [] };
        }
        return { rows: [] };
      }),
    },
  };
});

function parseArrayLit(lit: string): string[] {
  const inner = lit.replace(/^\{|\}$/g, "");
  return inner ? inner.split(",") : [];
}

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import { createSubscription, emitEvent } from "../services/public-api/webhooks";

describe("webhook branch-scoped delivery", () => {
  beforeEach(() => {
    subs.length = 0;
    deliveries.length = 0;
    nextSubId = 1;
    nextDelivId = 1;
  });

  it("does not deliver an event tagged with branch B to a subscription pinned to branch A", async () => {
    const subA = await createSubscription({
      orgId: 10, branchId: 1, url: "https://a.example.com/hook",
      eventTypes: ["patient.created"], createdBy: 1,
    });
    const subB = await createSubscription({
      orgId: 10, branchId: 2, url: "https://b.example.com/hook",
      eventTypes: ["patient.created"], createdBy: 1,
    });
    expect(subA.branchId).toBe(1);
    expect(subB.branchId).toBe(2);

    const out = await emitEvent({
      orgId: 10, eventType: "patient.created",
      payload: { id: 99 }, sourceBranchId: 2,
    });
    expect(out.subscriptions).toBe(1);

    const delivered = deliveries.map((d) => d.subscription_id);
    expect(delivered).toContain(subB.id);
    expect(delivered).not.toContain(subA.id);
  });

  it("delivers branch event to org-wide (NULL) subscriptions too", async () => {
    const orgWide = await createSubscription({
      orgId: 11, branchId: null, url: "https://org.example.com/hook",
      eventTypes: ["*"], createdBy: 1,
    });
    const branchSub = await createSubscription({
      orgId: 11, branchId: 5, url: "https://b5.example.com/hook",
      eventTypes: ["*"], createdBy: 1,
    });

    const out = await emitEvent({
      orgId: 11, eventType: "visit.created",
      payload: {}, sourceBranchId: 5,
    });
    expect(out.subscriptions).toBe(2);
    const delivered = deliveries.map((d) => d.subscription_id);
    expect(delivered).toContain(orgWide.id);
    expect(delivered).toContain(branchSub.id);
  });

  it("multi-branch fan-out delivers to subs pinned to either branch + org-wide, exactly once each", async () => {
    // task-171: inter-branch transfers fan out to both source and
    // destination branch via additionalBranchIds. Verify that:
    //   1. subs pinned to either branch in the set receive the event
    //   2. a sub pinned to an unrelated branch does NOT receive it
    //   3. org-wide subs receive exactly one row (no double-delivery)
    //   4. the (subscription_id, event_id) UNIQUE index keeps any
    //      single subscription from getting two rows
    const orgWide = await createSubscription({
      orgId: 20, branchId: null, url: "https://org.example.com/hook",
      eventTypes: ["admission.transferred"], createdBy: 1,
    });
    const subA = await createSubscription({
      orgId: 20, branchId: 3, url: "https://a.example.com/hook",
      eventTypes: ["admission.transferred"], createdBy: 1,
    });
    const subB = await createSubscription({
      orgId: 20, branchId: 5, url: "https://b.example.com/hook",
      eventTypes: ["admission.transferred"], createdBy: 1,
    });
    const subOther = await createSubscription({
      orgId: 20, branchId: 7, url: "https://c.example.com/hook",
      eventTypes: ["admission.transferred"], createdBy: 1,
    });

    const out = await emitEvent({
      orgId: 20,
      eventType: "admission.transferred",
      payload: { id: 312, oldBranchId: 3, newBranchId: 5 },
      sourceBranchId: 3,
      additionalBranchIds: [5],
    });
    expect(out.subscriptions).toBe(3);

    const delivered = deliveries.map((d) => d.subscription_id);
    expect(delivered).toContain(orgWide.id);
    expect(delivered).toContain(subA.id);
    expect(delivered).toContain(subB.id);
    expect(delivered).not.toContain(subOther.id);

    // No double delivery: each receiving sub appears exactly once.
    const counts = new Map<number, number>();
    for (const id of delivered) counts.set(id, (counts.get(id) ?? 0) + 1);
    expect(counts.get(orgWide.id)).toBe(1);
    expect(counts.get(subA.id)).toBe(1);
    expect(counts.get(subB.id)).toBe(1);
  });

  it("multi-branch fan-out de-duplicates a duplicate / equal source+additional branch", async () => {
    // Defensive: if a caller accidentally passes the same branch twice
    // (or sourceBranchId == additionalBranchIds[0]), emitEvent should
    // collapse the set to a single branch and stay on the cheaper
    // single-branch SQL shape — we just assert correct delivery here.
    const subA = await createSubscription({
      orgId: 21, branchId: 3, url: "https://a.example.com/hook",
      eventTypes: ["admission.transferred"], createdBy: 1,
    });
    const subOther = await createSubscription({
      orgId: 21, branchId: 9, url: "https://o.example.com/hook",
      eventTypes: ["admission.transferred"], createdBy: 1,
    });

    const out = await emitEvent({
      orgId: 21,
      eventType: "admission.transferred",
      payload: { id: 1 },
      sourceBranchId: 3,
      additionalBranchIds: [3, null, 0 as unknown as number],
    });
    expect(out.subscriptions).toBe(1);

    const delivered = deliveries.map((d) => d.subscription_id);
    expect(delivered).toEqual([subA.id]);
    expect(delivered).not.toContain(subOther.id);
  });

  it("an org-level event (sourceBranchId: null) is delivered only to NULL subscribers", async () => {
    // Use a published catalogue name (Task #127): createSubscription
    // now rejects names that aren't in ALL_WEBHOOK_EVENT_NAMES, so
    // this test was switched off the previous synthetic
    // `billing.report` placeholder onto a real event. The fan-out
    // semantics under test (NULL subscribers only when
    // sourceBranchId is null) don't depend on which specific event
    // name is used.
    const orgWide = await createSubscription({
      orgId: 12, branchId: null, url: "https://org.example.com/hook",
      eventTypes: ["bill.paid"], createdBy: 1,
    });
    const branchSub = await createSubscription({
      orgId: 12, branchId: 7, url: "https://b7.example.com/hook",
      eventTypes: ["bill.paid"], createdBy: 1,
    });

    const out = await emitEvent({
      orgId: 12, eventType: "bill.paid",
      payload: {}, sourceBranchId: null,
    });
    expect(out.subscriptions).toBe(1);
    const delivered = deliveries.map((d) => d.subscription_id);
    expect(delivered).toContain(orgWide.id);
    expect(delivered).not.toContain(branchSub.id);
  });
});
