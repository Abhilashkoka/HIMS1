import { describe, it, expect, beforeEach, vi } from "vitest";

type Sub = {
  id: number;
  org_id: number;
  branch_id: number | null;
  url: string;
  event_types: string[];
};
const subs: Sub[] = [];
let nextSubId = 1;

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
  if (q.value !== undefined && !Array.isArray(q.queryChunks)) {
    if (Array.isArray(q.value)) text.push(q.value.join(""));
    else text.push(String(q.value));
    return;
  }
  if (Array.isArray(q.queryChunks)) {
    for (const c of q.queryChunks) flatten(c, text, params);
    return;
  }
  text.push("?");
  params.push(q);
}

function compile(q: any): { text: string; params: any[] } {
  const t: string[] = [];
  const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

function parseArrayLit(lit: string): string[] {
  const inner = lit.replace(/^\{|\}$/g, "");
  return inner ? inner.split(",") : [];
}

vi.mock("@workspace/db", () => {
  const execute = vi.fn(async (q: any) => {
    const { text, params } = compile(q);
    if (
      text.includes("create table") ||
      text.includes("alter table") ||
      text.includes("create index") ||
      text.includes("create unique index") ||
      text.startsWith("do $$")
    ) {
      return { rows: [] };
    }
    if (text.startsWith("insert into webhook_subscriptions")) {
      const [orgId, branchId, url, _secret, eventsLit, _createdBy] = params;
      const row: Sub = {
        id: nextSubId++,
        org_id: Number(orgId),
        branch_id: branchId == null ? null : Number(branchId),
        url: String(url),
        event_types: parseArrayLit(String(eventsLit)),
      };
      subs.push(row);
      return { rows: [{ id: row.id }] };
    }
    return { rows: [] };
  });
  return {
    db: {
      execute,
      // updateSubscription wraps its read/write in db.transaction. The
      // accept-path edit tests run past validation into the tx, so the
      // mock hands the callback a `tx` with the same execute handler.
      // The SELECT ... FOR UPDATE returns no rows here, so the update
      // resolves to null (subscription not found) — which is exactly
      // what we assert: validation passed without throwing.
      transaction: vi.fn(async (cb: any) => cb({ execute })),
    },
  };
});

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import express, { type Express } from "express";
import supertest from "supertest";
import {
  createSubscription,
  updateSubscription,
  UnknownWebhookEventError,
  RetiredWebhookEventError,
  WEBHOOK_EVENTS_DOCS_PATH,
  levenshteinDistance,
  suggestClosestEventName,
} from "../services/public-api/webhooks";
import { ALL_WEBHOOK_EVENT_NAMES } from "../services/public-api/webhook-events";

describe("createSubscription unknown-event validation", () => {
  beforeEach(() => {
    subs.length = 0;
    nextSubId = 1;
  });

  it("accepts canonical event names from the published catalogue", async () => {
    const result = await createSubscription({
      orgId: 1,
      branchId: 1,
      url: "https://partner.example.com/hook",
      eventTypes: ["patient.created", "visit.created", "bill.paid"],
      createdBy: 1,
    });
    expect(result.id).toBeGreaterThan(0);
    expect(subs).toHaveLength(1);
    expect(subs[0]!.event_types).toEqual([
      "patient.created",
      "visit.created",
      "bill.paid",
    ]);
  });

  it("accepts the wildcard \"*\" subscription", async () => {
    const result = await createSubscription({
      orgId: 1,
      branchId: 1,
      url: "https://partner.example.com/hook",
      eventTypes: ["*"],
      createdBy: 1,
    });
    expect(result.id).toBeGreaterThan(0);
    expect(subs[0]!.event_types).toEqual(["*"]);
  });

  it("rejects an unknown event name with structured fields", async () => {
    await expect(
      createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["patiet.created"],
        createdBy: 1,
      }),
    ).rejects.toMatchObject({
      name: "UnknownWebhookEventError",
      code: "unknown_webhook_event",
      unknownEvents: ["patiet.created"],
      docsUrl: WEBHOOK_EVENTS_DOCS_PATH,
    });
    expect(subs).toHaveLength(0);
  });

  it("suggests the closest catalogue name for a near typo", async () => {
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["patiet.created"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnknownWebhookEventError);
    const err = caught as UnknownWebhookEventError;
    expect(err.suggestions).toEqual({ "patiet.created": "patient.created" });
    expect(err.message).toContain("did you mean patient.created?");
  });

  it("returns no suggestion for an unrelated bogus name", async () => {
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["completely.bogus"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnknownWebhookEventError);
    const err = caught as UnknownWebhookEventError;
    expect(err.suggestions).toEqual({ "completely.bogus": null });
    expect(err.message).not.toContain("did you mean");
  });

  it("builds a per-name suggestion map for a mixed list", async () => {
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["patiet.created", "completely.bogus", "vist.created"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnknownWebhookEventError);
    const err = caught as UnknownWebhookEventError;
    expect(err.suggestions).toEqual({
      "patiet.created": "patient.created",
      "completely.bogus": null,
      "vist.created": "visit.created",
    });
  });

  it("error message names the offender and points at the docs", async () => {
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["not.a.real.event"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnknownWebhookEventError);
    const err = caught as UnknownWebhookEventError;
    expect(err.message).toContain("not.a.real.event");
    expect(err.message).toContain(WEBHOOK_EVENTS_DOCS_PATH);
  });

  it("surfaces every unknown name in a mixed list", async () => {
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["patient.created", "patiet.created", "vist.created"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnknownWebhookEventError);
    const err = caught as UnknownWebhookEventError;
    expect(err.unknownEvents).toEqual(["patiet.created", "vist.created"]);
    expect(err.message).toContain("patiet.created");
    expect(err.message).toContain("vist.created");
    expect(subs).toHaveLength(0);
  });

  it("every name in ALL_WEBHOOK_EVENT_NAMES is accepted", async () => {
    const result = await createSubscription({
      orgId: 1,
      branchId: 1,
      url: "https://partner.example.com/hook",
      eventTypes: [...ALL_WEBHOOK_EVENT_NAMES],
      createdBy: 1,
    });
    expect(result.id).toBeGreaterThan(0);
  });

  it("rejects the retired billing.posted alias and points at bill.created", async () => {
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["billing.posted"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RetiredWebhookEventError);
    const err = caught as RetiredWebhookEventError;
    expect(err.code).toBe("retired_webhook_event");
    expect(err.retiredEvents).toEqual([
      { event: "billing.posted", canonical: "bill.created" },
    ]);
    expect(err.message).toContain("billing.posted");
    expect(err.message).toContain("bill.created");
    expect(err.docsUrl).toBe(WEBHOOK_EVENTS_DOCS_PATH);
    expect(subs).toHaveLength(0);
  });

  it("rejects the retired billing.paid alias and points at bill.paid", async () => {
    await expect(
      createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["billing.paid"],
        createdBy: 1,
      }),
    ).rejects.toMatchObject({
      name: "RetiredWebhookEventError",
      code: "retired_webhook_event",
      retiredEvents: [{ event: "billing.paid", canonical: "bill.paid" }],
      docsUrl: WEBHOOK_EVENTS_DOCS_PATH,
    });
    expect(subs).toHaveLength(0);
  });

  it("surfaces every retired name in a mixed list", async () => {
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["bill.created", "billing.posted", "billing.paid"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RetiredWebhookEventError);
    const err = caught as RetiredWebhookEventError;
    expect(err.retiredEvents).toEqual([
      { event: "billing.posted", canonical: "bill.created" },
      { event: "billing.paid",   canonical: "bill.paid" },
    ]);
    expect(subs).toHaveLength(0);
  });

  it("retired check fires before unknown check (mixed list with both)", async () => {
    // A subscribe attempt that mixes a retired alias with a typo
    // should surface the retired error first — partners get a clear
    // diagnostic about the migration before having to chase the typo
    // separately.
    let caught: unknown = null;
    try {
      await createSubscription({
        orgId: 1,
        branchId: 1,
        url: "https://partner.example.com/hook",
        eventTypes: ["billing.posted", "patiet.created"],
        createdBy: 1,
      });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RetiredWebhookEventError);
    expect(caught).not.toBeInstanceOf(UnknownWebhookEventError);
    expect(subs).toHaveLength(0);
  });
});

describe("POST /api/public-api/webhooks unknown-event response", () => {
  let app: Express;

  beforeEach(async () => {
    subs.length = 0;
    nextSubId = 1;
    // Build a minimal app that mounts the public-api router with auth
    // middleware stubbed to inject an org_admin user. Avoids dragging
    // the full app graph in for a focused route assertion.
    vi.resetModules();
    vi.doMock("../middleware/auth", () => ({
      requireAuth: (req: any, _res: any, next: any) => {
        req.user = { id: 1, orgId: 42, role: "org_admin", branchId: null };
        next();
      },
      requireRole: () => (_req: any, _res: any, next: any) => next(),
      authenticateToken: (_req: any, _res: any, next: any) => next(),
    }));
    vi.doMock("../middleware/api-key", () => ({
      requireApiKey: (_req: any, _res: any, next: any) => next(),
      requireScope: () => (_req: any, _res: any, next: any) => next(),
    }));
    const router = (await import("../routes/public-api")).default;
    app = express();
    app.use(express.json());
    app.use("/api", router);
  });

  it("returns 400 with code, unknownEvents, and docsUrl for a typo", async () => {
    const res = await supertest(app)
      .post("/api/public-api/webhooks")
      .send({
        url: "https://partner.example.com/hook",
        eventTypes: ["patiet.created"],
        branchId: 7,
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("unknown_webhook_event");
    expect(res.body.unknownEvents).toEqual(["patiet.created"]);
    expect(res.body.docsUrl).toBe(WEBHOOK_EVENTS_DOCS_PATH);
    expect(res.body.error).toContain("patiet.created");
    expect(res.body.error).toContain(WEBHOOK_EVENTS_DOCS_PATH);
    expect(res.body.suggestions).toEqual({ "patiet.created": "patient.created" });
    expect(subs).toHaveLength(0);
  });

  it("includes a per-name suggestions map (typo + bogus) in the response", async () => {
    const res = await supertest(app)
      .post("/api/public-api/webhooks")
      .send({
        url: "https://partner.example.com/hook",
        eventTypes: ["patiet.created", "completely.bogus"],
        branchId: 7,
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("unknown_webhook_event");
    expect(res.body.suggestions).toEqual({
      "patiet.created": "patient.created",
      "completely.bogus": null,
    });
    expect(subs).toHaveLength(0);
  });

  it("lists every unknown name in a mixed-list response", async () => {
    const res = await supertest(app)
      .post("/api/public-api/webhooks")
      .send({
        url: "https://partner.example.com/hook",
        eventTypes: ["patient.created", "patiet.created", "vist.created"],
        branchId: 7,
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("unknown_webhook_event");
    expect(res.body.unknownEvents).toEqual(["patiet.created", "vist.created"]);
    expect(subs).toHaveLength(0);
  });

  it("returns 201 when every event name is in the catalogue", async () => {
    const res = await supertest(app)
      .post("/api/public-api/webhooks")
      .send({
        url: "https://partner.example.com/hook",
        eventTypes: ["patient.created", "*"],
        branchId: 7,
      });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeGreaterThan(0);
    expect(subs).toHaveLength(1);
  });

  it("returns 400 with retired_webhook_event for the retired billing.posted alias", async () => {
    const res = await supertest(app)
      .post("/api/public-api/webhooks")
      .send({
        url: "https://partner.example.com/hook",
        eventTypes: ["billing.posted"],
        branchId: 7,
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("retired_webhook_event");
    expect(res.body.retiredEvents).toEqual([
      { event: "billing.posted", canonical: "bill.created" },
    ]);
    expect(res.body.docsUrl).toBe(WEBHOOK_EVENTS_DOCS_PATH);
    expect(res.body.error).toContain("billing.posted");
    expect(res.body.error).toContain("bill.created");
    // Crucially the response must NOT carry the unknown-event shape —
    // partners that branch on `code` should never see this name treated
    // as an unknown typo.
    expect(res.body.unknownEvents).toBeUndefined();
    expect(subs).toHaveLength(0);
  });

  it("lists every retired name in a mixed-list response", async () => {
    const res = await supertest(app)
      .post("/api/public-api/webhooks")
      .send({
        url: "https://partner.example.com/hook",
        eventTypes: ["bill.created", "billing.posted", "billing.paid"],
        branchId: 7,
      });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("retired_webhook_event");
    expect(res.body.retiredEvents).toEqual([
      { event: "billing.posted", canonical: "bill.created" },
      { event: "billing.paid",   canonical: "bill.paid" },
    ]);
    expect(subs).toHaveLength(0);
  });
});

describe("suggestion helpers", () => {
  it("levenshteinDistance computes edit distance", () => {
    expect(levenshteinDistance("patiet.created", "patient.created")).toBe(1);
    expect(levenshteinDistance("abc", "abc")).toBe(0);
    expect(levenshteinDistance("", "abc")).toBe(3);
    expect(levenshteinDistance("kitten", "sitting")).toBe(3);
  });

  it("suggestClosestEventName returns the nearest catalogue name within distance", () => {
    expect(suggestClosestEventName("patiet.created")).toBe("patient.created");
    expect(suggestClosestEventName("vist.created")).toBe("visit.created");
    expect(suggestClosestEventName("bil.paid")).toBe("bill.paid");
  });

  it("suggestClosestEventName returns null when nothing is close enough", () => {
    expect(suggestClosestEventName("completely.bogus")).toBeNull();
    expect(suggestClosestEventName("zzzzzzzzzz")).toBeNull();
  });

  it("exact catalogue names are within distance 0 of themselves", () => {
    for (const name of ALL_WEBHOOK_EVENT_NAMES) {
      expect(suggestClosestEventName(name)).toBe(name);
    }
  });
});

describe("updateSubscription rejects retired event names", () => {
  // The PATCH path mirrors POST: an admin who tries to edit an
  // existing subscription's event_types onto a retired alias gets
  // the same actionable error pointing at the canonical name. Without
  // this guard, the alias removal would only block fresh subscribes,
  // leaving the edit path as a back door onto a now-unknown name.

  it("rejects PATCH that adds the retired billing.posted alias", async () => {
    let caught: unknown = null;
    try {
      await updateSubscription(
        1, // orgId
        99, // existing subscription id (DB lookups are mocked to no-op,
            // but validation runs before any DB call so the throw fires)
        null, // branchScope
        { eventTypes: ["billing.posted"] },
        7, // actorUserId
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(RetiredWebhookEventError);
    const err = caught as RetiredWebhookEventError;
    expect(err.code).toBe("retired_webhook_event");
    expect(err.retiredEvents).toEqual([
      { event: "billing.posted", canonical: "bill.created" },
    ]);
  });

  it("rejects PATCH that adds the retired billing.paid alias", async () => {
    await expect(
      updateSubscription(
        1,
        99,
        null,
        { eventTypes: ["billing.paid", "bill.created"] },
        7,
      ),
    ).rejects.toMatchObject({
      name: "RetiredWebhookEventError",
      code: "retired_webhook_event",
      retiredEvents: [{ event: "billing.paid", canonical: "bill.paid" }],
    });
  });
});

describe("updateSubscription rejects unknown event names", () => {
  // Mirrors the createSubscription unknown-event suite for the edit
  // path: a partner who fixes one typo by editing the subscription
  // must not be able to re-introduce a different unknown name and
  // silently get zero deliveries again. The PATCH path now applies the
  // same KNOWN_WEBHOOK_EVENT_NAMES guard the POST path uses. The
  // accept cases run past validation into the (mocked) transaction,
  // which finds no existing row and resolves to null — proving
  // validation passed without throwing.

  beforeEach(() => {
    subs.length = 0;
    nextSubId = 1;
  });

  it("accepts canonical event names from the published catalogue", async () => {
    await expect(
      updateSubscription(
        1,
        99,
        null,
        { eventTypes: ["patient.created", "visit.created", "bill.paid"] },
        7,
      ),
    ).resolves.toBeNull();
  });

  it("accepts the wildcard \"*\" on edit", async () => {
    await expect(
      updateSubscription(1, 99, null, { eventTypes: ["*"] }, 7),
    ).resolves.toBeNull();
  });

  it("rejects an unknown event name with structured fields", async () => {
    await expect(
      updateSubscription(
        1,
        99,
        null,
        { eventTypes: ["patiet.created"] },
        7,
      ),
    ).rejects.toMatchObject({
      name: "UnknownWebhookEventError",
      code: "unknown_webhook_event",
      unknownEvents: ["patiet.created"],
      docsUrl: WEBHOOK_EVENTS_DOCS_PATH,
    });
  });

  it("surfaces every unknown name in a mixed list", async () => {
    let caught: unknown = null;
    try {
      await updateSubscription(
        1,
        99,
        null,
        { eventTypes: ["patient.created", "patiet.created", "vist.created"] },
        7,
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(UnknownWebhookEventError);
    const err = caught as UnknownWebhookEventError;
    expect(err.unknownEvents).toEqual(["patiet.created", "vist.created"]);
    expect(err.message).toContain("patiet.created");
    expect(err.message).toContain("vist.created");
  });
});
