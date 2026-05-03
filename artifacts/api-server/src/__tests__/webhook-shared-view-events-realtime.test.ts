import "./setup";
import { describe, it, expect, beforeAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import supertest from "supertest";

// Task #316 — when a peer admin edits/deletes a shared view, the
// recordSharedViewEvent helper must push the change onto the realtime
// emitter channel in addition to writing it to the events table. The
// SSE stream subscribes to that channel so the WebhookSubscriptions
// page can toast within seconds instead of waiting for the next 60s
// REST poll.

const TAG = `__svev316__${process.pid}`;
const ORG_ID = 991_316;

describe("Task #316: shared-view realtime emission", () => {
  let recordSharedViewEvent: typeof import("../services/public-api/saved-views").recordSharedViewEvent;
  let SHARED_VIEW_EVENTS_CHANNEL: string;
  let emitter: typeof import("../realtime/realtimeEmitter").default;
  let actorId = 0;

  beforeAll(async () => {
    const sv = await import("../services/public-api/saved-views");
    await sv.bootstrapSavedViews();
    recordSharedViewEvent = sv.recordSharedViewEvent;
    SHARED_VIEW_EVENTS_CHANNEL = sv.SHARED_VIEW_EVENTS_CHANNEL;
    emitter = (await import("../realtime/realtimeEmitter")).default;

    const u = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-actor`}, 'x', ${"Realtime Editor"}, 'org_admin', NULL, true)
      RETURNING id
    `);
    actorId = Number(
      (u as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
    );

    await db.execute(sql`
      DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}
    `);
  });

  it("emits on the realtime channel with org/actor/view metadata when an event is recorded", async () => {
    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      received.push(payload);
    };
    emitter.on(SHARED_VIEW_EVENTS_CHANNEL, handler);
    try {
      await recordSharedViewEvent({
        orgId: ORG_ID,
        actorUserId: actorId,
        viewName: "Realtime View",
        action: "updated",
      });
    } finally {
      emitter.off(SHARED_VIEW_EVENTS_CHANNEL, handler);
    }

    const ours = received.find(
      (p) => p.orgId === ORG_ID && p.viewName === "Realtime View",
    );
    expect(ours).toBeTruthy();
    expect(ours!.actorUserId).toBe(actorId);
    expect(ours!.action).toBe("updated");
    expect(ours!.actorName).toBe("Realtime Editor");
    expect(typeof ours!.eventId).toBe("number");
    expect(Number(ours!.eventId)).toBeGreaterThan(0);
  });

  it("emits an event for deletes too", async () => {
    const received: Array<Record<string, unknown>> = [];
    const handler = (payload: Record<string, unknown>) => {
      if (payload.orgId === ORG_ID) received.push(payload);
    };
    emitter.on(SHARED_VIEW_EVENTS_CHANNEL, handler);
    try {
      await recordSharedViewEvent({
        orgId: ORG_ID,
        actorUserId: actorId,
        viewName: "Removed View",
        action: "deleted",
      });
    } finally {
      emitter.off(SHARED_VIEW_EVENTS_CHANNEL, handler);
    }

    const found = received.find((p) => p.viewName === "Removed View");
    expect(found).toBeTruthy();
    expect(found!.action).toBe("deleted");
  });

  // Task #459 — cross-replica fanout. The Redis pub/sub bus is gated
  // on REDIS_URL, so we drive the receiving-replica path directly via
  // `applyRemoteSharedViewEvent` (mirroring how the presence-bus
  // multi-replica tests drive `applyRemotePresenceOp`). The bus
  // subscriber's job is to invoke this function with the payload it
  // pulled off Redis; this exercises the receiving end-to-end without
  // standing up a real Redis instance, while leaving the without-
  // REDIS_URL no-op behaviour for `publishSharedViewEvent` covered by
  // the single-process emit tests above (which keep passing because
  // the publish path is a deliberate no-op when the bus is disabled).
  describe("Task #459: cross-replica fanout via applyRemoteSharedViewEvent", () => {
    let applyRemoteSharedViewEvent: typeof import("../services/public-api/saved-views").applyRemoteSharedViewEvent;

    beforeAll(async () => {
      const sv = await import("../services/public-api/saved-views");
      applyRemoteSharedViewEvent = sv.applyRemoteSharedViewEvent;
    });

    it("re-emits an inbound event onto the local emitter so the SSE forwarder picks it up", async () => {
      const received: Array<Record<string, unknown>> = [];
      const handler = (payload: Record<string, unknown>) => {
        if (payload.orgId === ORG_ID) received.push(payload);
      };
      emitter.on(SHARED_VIEW_EVENTS_CHANNEL, handler);
      try {
        applyRemoteSharedViewEvent({
          orgId: ORG_ID,
          actorUserId: actorId,
          actorName: "Editor On Replica A",
          viewName: "Cross Replica Edit",
          action: "updated",
          eventId: 99_999,
          snapshot: null,
          snapshotIsBackfilled: false,
          targetUserId: null,
          hideReason: null,
        });
      } finally {
        emitter.off(SHARED_VIEW_EVENTS_CHANNEL, handler);
      }
      const found = received.find((p) => p.viewName === "Cross Replica Edit");
      expect(found).toBeTruthy();
      expect(found!.action).toBe("updated");
      expect(found!.actorUserId).toBe(actorId);
      expect(found!.eventId).toBe(99_999);
    });

    it("preserves targetUserId on inbound events so the addressee filter still applies on the receiving replica", async () => {
      const received: Array<Record<string, unknown>> = [];
      const handler = (payload: Record<string, unknown>) => {
        if (payload.orgId === ORG_ID) received.push(payload);
      };
      emitter.on(SHARED_VIEW_EVENTS_CHANNEL, handler);
      try {
        applyRemoteSharedViewEvent({
          orgId: ORG_ID,
          actorUserId: actorId,
          actorName: "Hider",
          viewName: "Targeted Heads Up",
          action: "hidden_by",
          eventId: 99_998,
          snapshot: null,
          snapshotIsBackfilled: false,
          targetUserId: 42,
          hideReason: "Cleaning up",
        });
      } finally {
        emitter.off(SHARED_VIEW_EVENTS_CHANNEL, handler);
      }
      const found = received.find((p) => p.viewName === "Targeted Heads Up");
      expect(found).toBeTruthy();
      expect(found!.targetUserId).toBe(42);
      expect(found!.hideReason).toBe("Cleaning up");
    });
  });

  describe("Task #459: bus-disabled no-op (no REDIS_URL)", () => {
    it("publishSharedViewEvent is a no-op and isSharedViewEventsBusEnabled() returns false without REDIS_URL", async () => {
      // The bus module guards every Redis call on a non-null
      // `publisher`, which only gets set when init was called with
      // REDIS_URL present. Calling publish without any wiring must
      // therefore be safe (no throw, no observable side-effect) so
      // single-process deploys behave exactly as they did before
      // Task #459 landed.
      const bus = await import("../realtime/sharedViewEventsBus");
      expect(bus.isSharedViewEventsBusEnabled()).toBe(false);
      expect(() =>
        bus.publishSharedViewEvent({
          orgId: ORG_ID,
          viewName: "No Redis",
          action: "updated",
        }),
      ).not.toThrow();
    });
  });

  describe("SSE endpoint auth", () => {
    let app: Express;
    let request: () => ReturnType<typeof supertest>;
    const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

    beforeAll(async () => {
      const mod = await import("../app");
      app = mod.default as Express;
      request = () => supertest(app);
    });

    it("rejects connections with no token", async () => {
      const res = await request().get(
        "/api/public-api/webhooks/saved-views/events/stream",
      );
      expect(res.status).toBe(401);
    });

    it("rejects connections from non-admin roles", async () => {
      // Create a regular (non-admin) user + session and use their token.
      const u = await db.execute(sql`
        INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
        VALUES (${`${TAG}-staff`}, 'x', ${"Staff User"}, 'staff', NULL, true)
        RETURNING id
      `);
      const staffId = Number(
        (u as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const s = await db.execute(sql`
        INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
        VALUES (${staffId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
      `);
      const sessionId = Number(
        (s as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const token = jwt.sign(
        {
          userId: staffId,
          username: `${TAG}-staff`,
          role: "staff",
          branchId: null,
          sessionId,
          orgId: ORG_ID,
        },
        JWT_SECRET,
        { expiresIn: "1h" },
      );
      const res = await request().get(
        `/api/public-api/webhooks/saved-views/events/stream?token=${encodeURIComponent(token)}`,
      );
      expect(res.status).toBe(403);
    });
  });
});
