import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import type { Server } from "node:http";
import supertest from "supertest";

// Task #486 — integration test for the audit-history filter set's
// cross-tab realtime sync. Task #417 made the filter bundle per-user
// and server-stored so the same admin sees the same filters on their
// laptop and tablet on first paint, but a peer-tab change wouldn't
// surface in the open tab until refresh. This test drives the full
// path:
//
//   PUT/DELETE /api/public-api/webhooks/audit-history/filters
//     → audit-history-filters service emit
//     → emitter (AUDIT_HISTORY_FILTERS_CHANNEL)
//     → SSE handler at /audit-history/filters/stream
//     → bytes on the wire
//
// We listen as Alice on her laptop (one token / session) and assert:
//   1. A PUT by Alice on her tablet (different token / session, same
//      user id) surfaces an `audit_history_filters_changed` frame on
//      the laptop's stream with action="updated" and the new bundle.
//   2. A DELETE by the tablet surfaces a frame with action="deleted"
//      and the BLANK_FILTERS payload.
//   3. A PUT by Bob in the same org never reaches Alice's stream —
//      the channel is per-account, not per-org.
//   4. A PUT in another tenant entirely never reaches Alice's stream.
//   5. A PUT carrying the same `clientId` Alice's laptop tab might
//      have used round-trips on the wire so the writer's own EventSource
//      can drop its own echo (we assert the field is on the frame).

const TAG = `__ahf486i__${process.pid}`;
const ORG_A = 991_486;
const ORG_B = 991_487;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

describe("Task #486: audit-history filters cross-tab SSE", () => {
  let app: Express;
  let server: Server;
  let port = 0;

  let aliceId = 0;
  let aliceLaptopToken = "";
  let aliceTabletToken = "";
  let bobToken = "";
  let outsiderToken = "";

  const seedAdmin = async (
    handle: string, fullName: string, orgId: number,
  ): Promise<{ id: number; token: string; sessionId: number }> => {
    const u = await db.execute(sql`
      INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
      VALUES (${`${TAG}-${handle}`}, 'x', ${fullName}, 'org_admin', NULL, true)
      RETURNING id
    `);
    const id = Number(
      (u as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
    );
    const s = await db.execute(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${id}, NULL, now(), now() + interval '1 hour', true)
      RETURNING id
    `);
    const sessionId = Number(
      (s as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
    );
    const token = jwt.sign(
      {
        userId: id,
        username: `${TAG}-${handle}`,
        role: "org_admin",
        branchId: null,
        sessionId,
        orgId,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );
    return { id, token, sessionId };
  };

  const tokenForExistingUser = async (
    userId: number, username: string, orgId: number,
  ): Promise<string> => {
    const s = await db.execute(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${userId}, NULL, now(), now() + interval '1 hour', true)
      RETURNING id
    `);
    const sessionId = Number(
      (s as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
    );
    return jwt.sign(
      {
        userId,
        username,
        role: "org_admin",
        branchId: null,
        sessionId,
        orgId,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );
  };

  beforeAll(async () => {
    const { bootstrapAuditHistoryFilters } = await import(
      "../services/public-api/audit-history-filters"
    );
    await bootstrapAuditHistoryFilters();

    const mod = await import("../app");
    app = mod.default as Express;

    const a = await seedAdmin("alice", "Alice Editor", ORG_A);
    aliceId = a.id;
    aliceLaptopToken = a.token;
    // A second session for the same user simulates "logged in on
    // another device" — the SSE handler should fan out to both.
    aliceTabletToken = await tokenForExistingUser(
      aliceId, `${TAG}-alice`, ORG_A,
    );
    const b = await seedAdmin("bob", "Bob Watcher", ORG_A);
    bobToken = b.token;
    const o = await seedAdmin("outsider", "Outsider Admin", ORG_B);
    outsiderToken = o.token;

    await db.execute(sql`
      DELETE FROM webhook_audit_history_filters
       WHERE org_id IN (${ORG_A}, ${ORG_B})
    `);

    // Boot a real listening socket so the SSE connection can stay
    // open across the test — supertest's buffered API can't service
    // long-lived event-streams.
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") port = addr.port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      if (!server) { resolve(); return; }
      server.close(() => resolve());
    });
    try {
      await db.execute(sql`
        DELETE FROM webhook_audit_history_filters
         WHERE org_id IN (${ORG_A}, ${ORG_B})
      `);
    } catch {
      // best-effort cleanup
    }
  });

  // Open the SSE stream as `token`, wait for the "ready" frame, run
  // `whileOpen`, then collect events for `tailMs` more before closing
  // and returning the raw event-stream body.
  const collectSseFor = (
    token: string,
    tailMs: number,
    whileOpen: () => Promise<void>,
  ): Promise<string> => {
    return new Promise<string>((resolve, reject) => {
      void (async () => {
        const http = await import("node:http");
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port,
            path: `/api/public-api/webhooks/audit-history/filters/stream?token=${encodeURIComponent(token)}`,
            method: "GET",
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => { body += chunk; });

            // Poll for the ready frame so we don't trigger emits
            // before the SSE handler has subscribed to the emitter.
            const readyPoll = setInterval(() => {
              if (!body.includes("event: ready")) return;
              clearInterval(readyPoll);
              whileOpen()
                .then(() => {
                  setTimeout(() => {
                    req.destroy();
                    resolve(body);
                  }, tailMs);
                })
                .catch((err) => {
                  req.destroy();
                  reject(err);
                });
            }, 25);

            // Hard ceiling so a bug in the route or our polling
            // never hangs the suite past the vitest test timeout.
            setTimeout(() => {
              clearInterval(readyPoll);
              req.destroy();
              resolve(body);
            }, tailMs + 25_000);
          },
        );
        req.on("error", () => {
          // req.destroy() in the resolve path triggers an error
          // event; treat it as a no-op since the body has already
          // been captured by the data handler.
        });
        req.end();
      })();
    });
  };

  it("forwards an updated bundle to the same admin's other tab", async () => {
    const body = await collectSseFor(aliceLaptopToken, 500, async () => {
      const r = await supertest(app)
        .put("/api/public-api/webhooks/audit-history/filters")
        .set("Authorization", `Bearer ${aliceTabletToken}`)
        .send({
          actorUserId: 42, viewName: "Storage", action: "deleted",
          clientId: "tablet-tab-1",
        });
      expect(r.status).toBe(200);
    });

    expect(body).toContain("event: audit_history_filters_changed");
    expect(body).toContain('"action":"updated"');
    expect(body).toContain('"viewName":"Storage"');
    expect(body).toContain('"actorUserId":42');
    expect(body).toContain(`"orgId":${ORG_A}`);
    expect(body).toContain(`"userId":${aliceId}`);
    // clientId round-trip — the writer's own EventSource needs this
    // field to ignore the echo of its own change.
    expect(body).toContain('"clientId":"tablet-tab-1"');
  });

  it("forwards a delete frame with the blank baseline payload", async () => {
    // Pre-condition: there's a non-blank row from the previous test.
    const body = await collectSseFor(aliceLaptopToken, 500, async () => {
      const r = await supertest(app)
        .delete(
          "/api/public-api/webhooks/audit-history/filters?clientId=tablet-tab-2",
        )
        .set("Authorization", `Bearer ${aliceTabletToken}`);
      expect(r.status).toBe(200);
    });

    expect(body).toContain("event: audit_history_filters_changed");
    expect(body).toContain('"action":"deleted"');
    // BLANK_FILTERS shape rides along so the laptop tab can apply the
    // wipe directly without an extra GET.
    expect(body).toContain('"actorUserId":null');
    expect(body).toContain('"viewName":""');
    expect(body).toContain('"action":"all"');
    expect(body).toContain('"clientId":"tablet-tab-2"');
  });

  it("does not leak a peer admin's filter change to Alice's stream", async () => {
    const body = await collectSseFor(aliceLaptopToken, 500, async () => {
      // Bob in the same org puts his own bundle. The filter table is
      // per-user, so Alice's stream must not receive this event —
      // Bob's filters are unrelated to her audit panel.
      const peer = await supertest(app)
        .put("/api/public-api/webhooks/audit-history/filters")
        .set("Authorization", `Bearer ${bobToken}`)
        .send({
          actorUserId: null, viewName: "BobOnly", action: "updated",
          clientId: "bob-tab",
        });
      expect(peer.status).toBe(200);

      // Same admin emit — the positive case so the negative isn't
      // a flake of "the listener never receives anything".
      const own = await supertest(app)
        .put("/api/public-api/webhooks/audit-history/filters")
        .set("Authorization", `Bearer ${aliceTabletToken}`)
        .send({
          actorUserId: null, viewName: "AliceOnly", action: "updated",
          clientId: "tablet-tab-3",
        });
      expect(own.status).toBe(200);
    });

    expect(body).toContain('"viewName":"AliceOnly"');
    expect(body).not.toContain('"viewName":"BobOnly"');
  });

  it("does not leak a different tenant's change to Alice's stream", async () => {
    const body = await collectSseFor(aliceLaptopToken, 500, async () => {
      const foreign = await supertest(app)
        .put("/api/public-api/webhooks/audit-history/filters")
        .set("Authorization", `Bearer ${outsiderToken}`)
        .send({
          actorUserId: null, viewName: "ForeignTenant", action: "updated",
          clientId: "outsider-tab",
        });
      expect(foreign.status).toBe(200);

      // Same-admin ping for the positive case.
      const own = await supertest(app)
        .put("/api/public-api/webhooks/audit-history/filters")
        .set("Authorization", `Bearer ${aliceTabletToken}`)
        .send({
          actorUserId: null, viewName: "MineAgain", action: "updated",
          clientId: "tablet-tab-4",
        });
      expect(own.status).toBe(200);
    });

    expect(body).toContain('"viewName":"MineAgain"');
    expect(body).not.toContain('"viewName":"ForeignTenant"');
  });

  it("rejects an SSE connection without a token", async () => {
    const r = await supertest(app)
      .get("/api/public-api/webhooks/audit-history/filters/stream");
    expect(r.status).toBe(401);
  });
});
