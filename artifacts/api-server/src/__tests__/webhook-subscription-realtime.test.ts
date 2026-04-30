import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #323 — when an admin creates or disables a webhook subscription,
// the service must push the change onto the realtime emitter channel
// in addition to writing it to the table. The SSE stream subscribes to
// that channel so the WebhookSubscriptions page refetches within
// seconds instead of waiting for the next REST poll.

const TAG = `__whsub323__${process.pid}`;
const ORG_ID = 992_323;

describe("Task #323: webhook subscription realtime emission", () => {
  let createSubscription: typeof import("../services/public-api/webhooks").createSubscription;
  let deactivateSubscription: typeof import("../services/public-api/webhooks").deactivateSubscription;
  let updateSubscription: typeof import("../services/public-api/webhooks").updateSubscription;
  let listSubscriptionAudit: typeof import("../services/public-api/webhooks").listSubscriptionAudit;
  let WEBHOOK_SUBSCRIPTIONS_CHANNEL: string;
  let emitter: typeof import("../realtime/realtimeEmitter").default;
  let actorId = 0;

  beforeAll(async () => {
    const wh = await import("../services/public-api/webhooks");
    await wh.bootstrapWebhooks();
    createSubscription = wh.createSubscription;
    deactivateSubscription = wh.deactivateSubscription;
    updateSubscription = wh.updateSubscription;
    listSubscriptionAudit = wh.listSubscriptionAudit;
    WEBHOOK_SUBSCRIPTIONS_CHANNEL = wh.WEBHOOK_SUBSCRIPTIONS_CHANNEL;
    emitter = (await import("../realtime/realtimeEmitter")).default;

    const u = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-actor`}, 'x', ${"Realtime Subscriber"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    actorId = Number(
      (u as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
    );

    await db.execute(sql`
      DELETE FROM webhook_subscriptions WHERE org_id = ${ORG_ID}
    `);
  });

  it("emits a 'created' event on the realtime channel when a subscription is created", async () => {
    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      if (Number(payload.orgId) === ORG_ID) received.push(payload);
    };
    emitter.on(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    let createdId = 0;
    try {
      const sub = await createSubscription({
        orgId: ORG_ID,
        branchId: null,
        url: "https://example.test/hooks/created",
        eventTypes: ["bill.created"],
        createdBy: actorId,
      });
      createdId = Number(sub.id);
    } finally {
      emitter.off(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    }
    const ours = received.find(
      (p) => Number(p.subscriptionId) === createdId,
    );
    expect(ours).toBeTruthy();
    expect(ours!.action).toBe("created");
    expect(ours!.url).toBe("https://example.test/hooks/created");
    expect(Number(ours!.actorUserId)).toBe(actorId);
    expect(ours!.actorName).toBe("Realtime Subscriber");
    expect(ours!.branchId).toBeNull();
  });

  it("emits a 'deleted' event when a subscription is deactivated", async () => {
    // Seed a subscription quietly (the create push fires too — we only
    // care about the delete one in this assertion).
    const sub = await createSubscription({
      orgId: ORG_ID,
      branchId: null,
      url: "https://example.test/hooks/deleted",
      eventTypes: ["bill.created"],
      createdBy: actorId,
    });

    const subId = Number(sub.id);
    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      if (
        Number(payload.orgId) === ORG_ID &&
        payload.action === "deleted" &&
        Number(payload.subscriptionId) === subId
      ) {
        received.push(payload);
      }
    };
    emitter.on(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    try {
      const ok = await deactivateSubscription(ORG_ID, subId, null, actorId);
      expect(ok).toBe(true);
    } finally {
      emitter.off(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    }
    expect(received.length).toBe(1);
    const evt = received[0]!;
    expect(evt.url).toBe("https://example.test/hooks/deleted");
    expect(Number(evt.actorUserId)).toBe(actorId);
    expect(evt.actorName).toBe("Realtime Subscriber");
  });

  it("emits an 'updated' event when a subscription is edited", async () => {
    // Seed a subscription quietly (the create push fires too — we only
    // care about the update one in this assertion).
    const sub = await createSubscription({
      orgId: ORG_ID,
      branchId: null,
      url: "https://example.test/hooks/before-edit",
      eventTypes: ["bill.created"],
      createdBy: actorId,
    });
    const subId = Number(sub.id);

    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      if (
        Number(payload.orgId) === ORG_ID &&
        payload.action === "updated" &&
        Number(payload.subscriptionId) === subId
      ) {
        received.push(payload);
      }
    };
    emitter.on(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    try {
      const row = await updateSubscription(
        ORG_ID,
        subId,
        null,
        {
          url: "https://example.test/hooks/after-edit",
          eventTypes: ["bill.created", "billing.cancelled"],
          active: false,
        },
        actorId,
      );
      expect(row).not.toBeNull();
      expect(row!.url).toBe("https://example.test/hooks/after-edit");
      expect(row!.active).toBe(false);
    } finally {
      emitter.off(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    }
    expect(received.length).toBe(1);
    const evt = received[0]!;
    // The push carries the post-update URL so peer admins' toasts show
    // the new endpoint, not the stale one.
    expect(evt.url).toBe("https://example.test/hooks/after-edit");
    expect(Number(evt.actorUserId)).toBe(actorId);
    expect(evt.actorName).toBe("Realtime Subscriber");
    expect(evt.branchId).toBeNull();
  });

  it("does not emit an 'updated' event when no fields are provided", async () => {
    // No-op edits (stray empty PATCH) shouldn't spam peer admins with
    // a toast for nothing — the service short-circuits before emit.
    const sub = await createSubscription({
      orgId: ORG_ID,
      branchId: null,
      url: "https://example.test/hooks/noop",
      eventTypes: ["bill.created"],
      createdBy: actorId,
    });
    const subId = Number(sub.id);
    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      if (
        Number(payload.orgId) === ORG_ID &&
        payload.action === "updated" &&
        Number(payload.subscriptionId) === subId
      ) {
        received.push(payload);
      }
    };
    emitter.on(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    try {
      const row = await updateSubscription(ORG_ID, subId, null, {}, actorId);
      expect(row).not.toBeNull();
    } finally {
      emitter.off(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    }
    expect(received.length).toBe(0);
  });

  it("does not emit an 'updated' event when the row is out of scope", async () => {
    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      if (Number(payload.orgId) === ORG_ID && payload.action === "updated") {
        received.push(payload);
      }
    };
    emitter.on(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    try {
      // Bogus id that the org doesn't own.
      const row = await updateSubscription(
        ORG_ID,
        99_999_999,
        null,
        { url: "https://example.test/hooks/should-not-emit" },
        actorId,
      );
      expect(row).toBeNull();
    } finally {
      emitter.off(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    }
    expect(received.length).toBe(0);
  });

  it("does not emit a delete event when the row is out of scope", async () => {
    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      if (Number(payload.orgId) === ORG_ID && payload.action === "deleted") {
        received.push(payload);
      }
    };
    emitter.on(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    try {
      // Bogus id that the org doesn't own.
      const ok = await deactivateSubscription(ORG_ID, 99_999_999, null, actorId);
      expect(ok).toBe(false);
    } finally {
      emitter.off(WEBHOOK_SUBSCRIPTIONS_CHANNEL, handler);
    }
    expect(received.length).toBe(0);
  });

  // Subscription edit audit trail: every real change writes one
  // diff row; no-op edits write nothing.
  describe("subscription edit audit trail", () => {
    it("writes one audit row per real edit with before/after diff", async () => {
      const sub = await createSubscription({
        orgId: ORG_ID,
        branchId: null,
        url: "https://example.test/hooks/audit-before",
        eventTypes: ["bill.created"],
        createdBy: actorId,
      });
      const subId = Number(sub.id);

      const row = await updateSubscription(
        ORG_ID,
        subId,
        null,
        {
          url: "https://example.test/hooks/audit-after",
          eventTypes: ["bill.created", "billing.cancelled"],
          active: false,
        },
        actorId,
      );
      expect(row).not.toBeNull();

      const audit = await listSubscriptionAudit(ORG_ID, subId, null);
      expect(audit).not.toBeNull();
      expect(audit!.length).toBe(1);
      const a = audit![0]!;
      expect(a.action).toBe("updated");
      expect(a.previous_url).toBe("https://example.test/hooks/audit-before");
      expect(a.new_url).toBe("https://example.test/hooks/audit-after");
      expect(a.previous_event_types).toEqual(["bill.created"]);
      expect(a.new_event_types).toEqual(["bill.created", "billing.cancelled"]);
      expect(a.previous_active).toBe(true);
      expect(a.new_active).toBe(false);
      expect(a.actor_user_id).toBe(actorId);
      expect(a.actor_name).toBe("Realtime Subscriber");
    });

    it("writes no audit row when fields are unchanged", async () => {
      const sub = await createSubscription({
        orgId: ORG_ID,
        branchId: null,
        url: "https://example.test/hooks/audit-noop",
        eventTypes: ["bill.created"],
        createdBy: actorId,
      });
      const subId = Number(sub.id);

      // Setting url + eventTypes to the same values must not log an
      // edit — otherwise a stray PATCH from the UI would pollute the
      // history with meaningless rows.
      const row = await updateSubscription(
        ORG_ID,
        subId,
        null,
        {
          url: "https://example.test/hooks/audit-noop",
          eventTypes: ["bill.created"],
          active: true,
        },
        actorId,
      );
      expect(row).not.toBeNull();

      const audit = await listSubscriptionAudit(ORG_ID, subId, null);
      expect(audit).not.toBeNull();
      expect(audit!.length).toBe(0);
    });

    it("returns null from listSubscriptionAudit when sub is out of scope", async () => {
      const audit = await listSubscriptionAudit(ORG_ID, 99_999_999, null);
      expect(audit).toBeNull();
    });

    it("orders multiple edits newest first", async () => {
      const sub = await createSubscription({
        orgId: ORG_ID,
        branchId: null,
        url: "https://example.test/hooks/audit-order-1",
        eventTypes: ["bill.created"],
        createdBy: actorId,
      });
      const subId = Number(sub.id);

      await updateSubscription(
        ORG_ID,
        subId,
        null,
        { url: "https://example.test/hooks/audit-order-2" },
        actorId,
      );
      await updateSubscription(
        ORG_ID,
        subId,
        null,
        { url: "https://example.test/hooks/audit-order-3" },
        actorId,
      );

      const audit = await listSubscriptionAudit(ORG_ID, subId, null);
      expect(audit).not.toBeNull();
      expect(audit!.length).toBe(2);
      // Newest first — the History panel shows the most recent
      // re-point at the top so the admin sees current state context.
      expect(audit![0]!.new_url).toBe("https://example.test/hooks/audit-order-3");
      expect(audit![1]!.new_url).toBe("https://example.test/hooks/audit-order-2");
    });
  });

  describe("SSE endpoint auth + branch scope", () => {
    let app: Express;
    let request: () => ReturnType<typeof supertest>;
    const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
    const ORG_ID_BRANCH = 992_324;
    let BRANCH_A = 0;
    let BRANCH_B = 0;
    let branchAdminAToken = "";
    let branchAdminAId = 0;

    const issueToken = async (
      role: string,
      branchId: number | null,
      orgId: number,
    ): Promise<{ token: string; userId: number }> => {
      const u = await db.execute(sql`
        INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
        VALUES (${`${TAG}-${role}-${branchId ?? "null"}-${Date.now()}`}, 'x', ${role + " User"}, ${role}, ${branchId}, true)
        RETURNING id
      `);
      const userId = Number(
        (u as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const s = await db.execute(sql`
        INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
        VALUES (${userId}, ${branchId}, now(), now() + interval '1 hour', true) RETURNING id
      `);
      const sessionId = Number(
        (s as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const token = jwt.sign(
        {
          userId,
          username: `${TAG}-${role}`,
          role,
          branchId,
          sessionId,
          orgId,
        },
        JWT_SECRET,
        { expiresIn: "1h" },
      );
      return { token, userId };
    };

    beforeAll(async () => {
      const mod = await import("../app");
      app = mod.default as Express;
      request = () => supertest(app);
      // Create two real branches so the auth_users.branch_id FK is
      // satisfied — branch ids are auto-assigned, captured here.
      const ba = await db.execute(sql`
        INSERT INTO auth_branches (code, name, branch_type, is_active)
        VALUES (${`${TAG}-A`}, ${`${TAG}-A`}, 'clinic', true)
        RETURNING id
      `);
      BRANCH_A = Number(
        (ba as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const bb = await db.execute(sql`
        INSERT INTO auth_branches (code, name, branch_type, is_active)
        VALUES (${`${TAG}-B`}, ${`${TAG}-B`}, 'clinic', true)
        RETURNING id
      `);
      BRANCH_B = Number(
        (bb as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const a = await issueToken("branch_admin", BRANCH_A, ORG_ID_BRANCH);
      branchAdminAToken = a.token;
      branchAdminAId = a.userId;
    });

    it("rejects connections with no token", async () => {
      const res = await request().get(
        "/api/public-api/webhooks/subscriptions/stream",
      );
      expect(res.status).toBe(401);
    });

    it("rejects connections from non-admin roles", async () => {
      const { token } = await issueToken("staff", null, ORG_ID);
      const res = await request().get(
        `/api/public-api/webhooks/subscriptions/stream?token=${encodeURIComponent(token)}`,
      );
      expect(res.status).toBe(403);
    });

    // Helper: open the SSE stream for a token, listen briefly while we
    // emit events, then close. Returns the raw event-stream text. We
    // use the http module directly because supertest's buffered API
    // doesn't suit a long-lived SSE connection — we need to abort the
    // client side once enough time has passed to receive any in-scope
    // pushes.
    const collectSseFor = (
      token: string,
      durationMs: number,
      doEmit: () => Promise<void>,
    ): Promise<string> => {
      return new Promise<string>((resolve, reject) => {
        // supertest doesn't expose the underlying server — start one.
        const server = app.listen(0, async () => {
          const addr = server.address();
          if (!addr || typeof addr === "string") {
            server.close();
            reject(new Error("no addr"));
            return;
          }
          const port = addr.port;
          const http = await import("node:http");
          const req = http.request(
            {
              hostname: "127.0.0.1",
              port,
              path: `/api/public-api/webhooks/subscriptions/stream?token=${encodeURIComponent(token)}`,
              method: "GET",
            },
            (res) => {
              let body = "";
              res.setEncoding("utf8");
              res.on("data", (chunk: string) => {
                body += chunk;
              });
              // Wait long enough for the "ready" frame, then trigger
              // emits, then wait again for those frames to be flushed.
              setTimeout(async () => {
                try {
                  await doEmit();
                } catch (e) {
                  // surface emit errors instead of timing out silently
                  req.destroy();
                  server.close();
                  reject(e);
                  return;
                }
                setTimeout(() => {
                  req.destroy();
                  server.close(() => resolve(body));
                }, durationMs);
              }, 100);
            },
          );
          req.on("error", () => {
            // destroy() fires error on this side — only treat as fatal
            // if we haven't resolved yet.
          });
          req.end();
        });
      });
    };

    it("a branch admin does NOT receive events for other branches or org-wide subs", async () => {
      const body = await collectSseFor(branchAdminAToken, 250, async () => {
        // Emit three events: peer-branch (B), org-wide (null), and own-branch (A).
        // Only the own-branch one should appear in the stream body.
        const { default: emitter } = await import("../realtime/realtimeEmitter");
        emitter.emitChange(WEBHOOK_SUBSCRIPTIONS_CHANNEL, {
          orgId: ORG_ID_BRANCH,
          subscriptionId: 50_001,
          branchId: BRANCH_B,
          url: "https://peer-branch.test/hook",
          action: "created",
          actorUserId: 999_001,
          actorName: "Other Admin",
        });
        emitter.emitChange(WEBHOOK_SUBSCRIPTIONS_CHANNEL, {
          orgId: ORG_ID_BRANCH,
          subscriptionId: 50_002,
          branchId: null,
          url: "https://org-wide.test/hook",
          action: "deleted",
          actorUserId: 999_002,
          actorName: "Org Admin",
        });
        emitter.emitChange(WEBHOOK_SUBSCRIPTIONS_CHANNEL, {
          orgId: ORG_ID_BRANCH,
          subscriptionId: 50_003,
          branchId: BRANCH_A,
          url: "https://own-branch.test/hook",
          action: "created",
          actorUserId: 999_003,
          actorName: "Sibling Admin",
        });
      });
      // Own-branch event present.
      expect(body).toContain("https://own-branch.test/hook");
      // Out-of-scope events suppressed.
      expect(body).not.toContain("https://peer-branch.test/hook");
      expect(body).not.toContain("https://org-wide.test/hook");
    });

    it("a branch admin still suppresses self-triggered events for own branch", async () => {
      const body = await collectSseFor(branchAdminAToken, 250, async () => {
        const { default: emitter } = await import("../realtime/realtimeEmitter");
        emitter.emitChange(WEBHOOK_SUBSCRIPTIONS_CHANNEL, {
          orgId: ORG_ID_BRANCH,
          subscriptionId: 50_004,
          branchId: BRANCH_A,
          url: "https://self-action.test/hook",
          action: "created",
          // Skip-self: same userId as the connected admin.
          actorUserId: branchAdminAId,
          actorName: "Self",
        });
      });
      expect(body).not.toContain("https://self-action.test/hook");
    });

    it("an org admin receives events for ALL branches in the org", async () => {
      const { token } = await issueToken("org_admin", null, ORG_ID_BRANCH);
      const body = await collectSseFor(token, 250, async () => {
        const { default: emitter } = await import("../realtime/realtimeEmitter");
        emitter.emitChange(WEBHOOK_SUBSCRIPTIONS_CHANNEL, {
          orgId: ORG_ID_BRANCH,
          subscriptionId: 50_010,
          branchId: BRANCH_B,
          url: "https://org-admin-sees-b.test/hook",
          action: "created",
          actorUserId: 999_010,
          actorName: "Other Admin",
        });
        emitter.emitChange(WEBHOOK_SUBSCRIPTIONS_CHANNEL, {
          orgId: ORG_ID_BRANCH,
          subscriptionId: 50_011,
          branchId: null,
          url: "https://org-admin-sees-orgwide.test/hook",
          action: "deleted",
          actorUserId: 999_011,
          actorName: "Other Admin",
        });
      });
      expect(body).toContain("https://org-admin-sees-b.test/hook");
      expect(body).toContain("https://org-admin-sees-orgwide.test/hook");
    });
  });
});
