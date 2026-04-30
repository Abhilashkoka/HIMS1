import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import type { Server } from "node:http";
import supertest from "supertest";

// Task #351 — integration test for the shared-view presence indicator
// over the SSE channel mounted by /api/public-api/webhooks/saved-views/
// events/stream. The indicator is the user-visible piece of Task #324
// and is easy to break invisibly (the org filter on the SSE channel,
// the in-memory sweeper TTL, the emit-on-change deduper). This test
// drives the full path: route POST → presence service → emitter →
// SSE handler → bytes on the wire.
//
// We listen as Bob in ORG_A and assert:
//   1. A POST /presence by Alice in ORG_A surfaces a `shared_view_presence`
//      frame on Bob's stream with Alice in the editor list.
//   2. A POST /presence by an outsider in ORG_B is dropped by the org
//      filter and never reaches Bob's stream.
//   3. After the heartbeat falls silent, the periodic sweeper evicts
//      the entry past the 12s TTL and emits a final empty-editors
//      frame to Bob's stream.
//
// The sweep tick (5s) plus TTL (12s) means test (3) waits ~17s for an
// eviction. That fits inside the 30s vitest timeout — using fake
// timers here would mean intercepting the live HTTP server's own
// timeout machinery, which is messier than a real-time wait.

const TAG = `__svpres351i__${process.pid}`;
const ORG_A = 991_353;
const ORG_B = 991_354;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

describe("Task #351: shared-view presence over the SSE stream", () => {
  let app: Express;
  let svc: typeof import("../services/public-api/saved-views");
  let bus: typeof import("../realtime/presenceBus");
  let server: Server;
  let port = 0;

  let aliceId = 0;
  let aliceToken = "";
  let bobToken = "";
  let outsiderId = 0;
  let outsiderToken = "";

  let savedViewsTable = "webhook_saved_views";

  const seedAdmin = async (
    handle: string, fullName: string, orgId: number,
  ): Promise<{ id: number; token: string }> => {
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
    return { id, token };
  };

  beforeAll(async () => {
    svc = await import("../services/public-api/saved-views");
    bus = await import("../realtime/presenceBus");
    await svc.bootstrapSavedViews();
    savedViewsTable = svc.getSavedViewsTable();

    const mod = await import("../app");
    app = mod.default as Express;

    const a = await seedAdmin("alice", "Alice Editor", ORG_A);
    aliceId = a.id;
    aliceToken = a.token;
    const b = await seedAdmin("bob", "Bob Watcher", ORG_A);
    bobToken = b.token;
    const o = await seedAdmin("outsider", "Outsider Admin", ORG_B);
    outsiderId = o.id;
    outsiderToken = o.token;

    // Seed an org-shared row in each org so the presence-ping route's
    // "view exists as shared (or not at all)" precondition is satisfied
    // — otherwise the POST would be rejected before ever reaching the
    // emitter, and the SSE assertion would be testing the wrong thing.
    await db.execute(sql`
      DELETE FROM ${sql.identifier(savedViewsTable)}
       WHERE org_id IN (${ORG_A}, ${ORG_B})
    `);
    await db.execute(sql`
      INSERT INTO ${sql.identifier(savedViewsTable)}
        (org_id, user_id, name, scope)
      VALUES (${ORG_A}, ${aliceId}, ${"Edited By Alice"}, 'org')
    `);
    await db.execute(sql`
      INSERT INTO ${sql.identifier(savedViewsTable)}
        (org_id, user_id, name, scope)
      VALUES (${ORG_B}, ${outsiderId}, ${"Outsider Only"}, 'org')
    `);

    // Boot a real listening socket so we can hold the SSE connection
    // open via raw http.request — supertest's buffered API can't
    // service long-lived event-streams.
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") port = addr.port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    svc.stopSharedViewPresenceSweeper();
    svc.__resetSharedViewPresenceForTests();
    await new Promise<void>((resolve) => {
      if (!server) { resolve(); return; }
      server.close(() => resolve());
    });
    try {
      await db.execute(sql`
        DELETE FROM ${sql.identifier(savedViewsTable)}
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
            path: `/api/public-api/webhooks/saved-views/events/stream?token=${encodeURIComponent(token)}`,
            method: "GET",
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => { body += chunk; });

            // Poll for the ready frame so we don't trigger emits before
            // the SSE handler has subscribed to the emitter — otherwise
            // the join event would be lost between bind and listen.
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

            // Hard ceiling so a bug in the route or our polling never
            // hangs the suite past the vitest test timeout.
            setTimeout(() => {
              clearInterval(readyPoll);
              req.destroy();
              resolve(body);
            }, tailMs + 25_000);
          },
        );
        req.on("error", () => {
          // req.destroy() in the resolve path triggers an error event
          // on this side; treat it as a no-op since we've already
          // captured the body via the data handler.
        });
        req.end();
      })();
    });
  };

  it("forwards a shared_view_presence event to the SSE stream when an admin pings via the route", async () => {
    svc.__resetSharedViewPresenceForTests();
    svc.stopSharedViewPresenceSweeper();

    const body = await collectSseFor(bobToken, 500, async () => {
      const r = await supertest(app)
        .post("/api/public-api/webhooks/saved-views/presence")
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ viewName: "Edited By Alice" });
      expect(r.status).toBe(200);
    });

    // The presence frame is one or more `event: shared_view_presence`
    // chunks followed by a JSON `data:` line. Assert the wire format
    // and the org/view/editor metadata we expect to round-trip.
    expect(body).toContain("event: shared_view_presence");
    expect(body).toContain('"viewName":"Edited By Alice"');
    expect(body).toContain(`"orgId":${ORG_A}`);
    expect(body).toContain(`"userId":${aliceId}`);
    expect(body).toContain('"actorName":"Alice Editor"');
  });

  it("does not leak presence pings from another org into the caller's SSE stream", async () => {
    svc.__resetSharedViewPresenceForTests();
    svc.stopSharedViewPresenceSweeper();

    const body = await collectSseFor(bobToken, 500, async () => {
      // Foreign-org ping: should be filtered out by the org guard in
      // the SSE handler and never reach Bob's wire.
      const foreign = await supertest(app)
        .post("/api/public-api/webhooks/saved-views/presence")
        .set("Authorization", `Bearer ${outsiderToken}`)
        .send({ viewName: "Outsider Only" });
      expect(foreign.status).toBe(200);

      // Same-org ping: must reach Bob — we assert the positive so the
      // negative isn't a flake of the listener never receiving anything
      // (e.g. the SSE handler regressed to silently dropping all events).
      const local = await supertest(app)
        .post("/api/public-api/webhooks/saved-views/presence")
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ viewName: "Edited By Alice" });
      expect(local.status).toBe(200);
    });

    expect(body).toContain('"viewName":"Edited By Alice"');
    expect(body).not.toContain('"viewName":"Outsider Only"');
    // Defence in depth: outsider's user id never lands in Bob's stream.
    expect(body).not.toContain(`"userId":${outsiderId}`);
  });

  // Helper for Task #623: open an SSE stream as `token`, return the
  // `http.ClientRequest` so the caller can `req.destroy()` to simulate
  // a tab crash. Resolves once the `event: ready` frame has been
  // observed so the SSE handler is fully subscribed before the caller
  // does anything that would emit. The collected body is held in the
  // returned object so the caller can also inspect what reached the
  // wire AFTER the destroy (when relevant — usually only nothing).
  const openSseStream = (
    token: string,
  ): Promise<{
    req: import("node:http").ClientRequest;
    body: { text: string };
  }> => {
    return new Promise((resolve, reject) => {
      void (async () => {
        const http = await import("node:http");
        const body = { text: "" };
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port,
            path: `/api/public-api/webhooks/saved-views/events/stream?token=${encodeURIComponent(token)}`,
            method: "GET",
          },
          (res) => {
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => { body.text += chunk; });
            const readyPoll = setInterval(() => {
              if (!body.text.includes("event: ready")) return;
              clearInterval(readyPoll);
              resolve({ req, body });
            }, 25);
            // Hard ceiling so a bug in the route never hangs the test.
            setTimeout(() => {
              clearInterval(readyPoll);
              reject(new Error("SSE ready frame never observed"));
            }, 10_000);
          },
        );
        // The destroy() in tests will trigger an error event; swallow
        // it so it doesn't surface as an unhandled rejection.
        req.on("error", () => undefined);
        req.end();
      })();
    });
  };

  it("releases the user's presence rows when the SSE stream closes (Task #623 fast path)", async () => {
    svc.__resetSharedViewPresenceForTests();
    bus.__resetPresenceBusForTests();
    svc.stopSharedViewPresenceSweeper();

    // Killing Alice's SSE stream (no DELETE) must release her
    // presence row well under the 12s TTL — Bob sees editors:[]
    // within ~1.5s.
    const aliceStream = await openSseStream(aliceToken);

    const bodyP = collectSseFor(bobToken, 2_500, async () => {
      const ping = await supertest(app)
        .post("/api/public-api/webhooks/saved-views/presence")
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ viewName: "Edited By Alice" });
      expect(ping.status).toBe(200);
      // Pause so Bob's stream receives the join frame before the
      // clear, otherwise the two writes can merge into one read.
      await new Promise((r) => setTimeout(r, 100));
      aliceStream.req.destroy();
    });

    const body = await bodyP;
    expect(body).toContain("event: shared_view_presence");
    expect(body).toContain('"viewName":"Edited By Alice"');
    expect(body).toContain(`"userId":${aliceId}`);
    expect(body).toContain('"editors":[]');
    expect(svc.listSharedViewPresenceForOrg(ORG_A)).toEqual([]);
  });

  it("does NOT release presence when another live SSE stream from the same user remains (Task #623 multi-tab gating)", async () => {
    svc.__resetSharedViewPresenceForTests();
    bus.__resetPresenceBusForTests();
    svc.stopSharedViewPresenceSweeper();

    // Two tabs from Alice; closing one must keep her presence row
    // because the other stream is still live.
    const tabOne = await openSseStream(aliceToken);
    const tabTwo = await openSseStream(aliceToken);

    const body = await collectSseFor(bobToken, 2_500, async () => {
      const ping = await supertest(app)
        .post("/api/public-api/webhooks/saved-views/presence")
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ viewName: "Edited By Alice" });
      expect(ping.status).toBe(200);
      await new Promise((r) => setTimeout(r, 100));
      tabOne.req.destroy();
    });

    try {
      expect(body).toContain('"viewName":"Edited By Alice"');
      expect(body).toContain(`"userId":${aliceId}`);
      // No empty-editors frame — gating prevented the fast-clear.
      expect(body).not.toContain('"editors":[]');
      const snap = svc.listSharedViewPresenceForOrg(ORG_A);
      const row = snap.find((r) => r.viewName === "Edited By Alice");
      expect(row?.editors.map((e) => e.userId)).toEqual([aliceId]);
    } finally {
      tabTwo.req.destroy();
      await new Promise((r) => setTimeout(r, 200));
    }
  });

  it("closes the SSE stream when the lease acquire fails — must not leave an untracked live stream that could trigger a false fast-clear later (Round 5 review)", async () => {
    svc.__resetSharedViewPresenceForTests();
    bus.__resetPresenceBusForTests();
    svc.stopSharedViewPresenceSweeper();

    // Seed a presence row for Alice BEFORE installing the failing
    // stub — the presence ping uses the same bus publisher to fan
    // out, so we want the seed write to land cleanly.
    const ping = await supertest(app)
      .post("/api/public-api/webhooks/saved-views/presence")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ viewName: "Edited By Alice" });
    expect(ping.status).toBe(200);

    // Now inject a stub Redis publisher that throws on every
    // pipeline exec — simulates a transient Redis failure during
    // the SSE handshake. `publish` is a no-op so any unrelated
    // bus traffic during the test doesn't 500. The route MUST end
    // the response (no `ready` frame) instead of keeping an
    // unleased SSE alive.
    const stub = {
      multi: () => {
        const pipe: Record<string, unknown> = {};
        pipe.hset = () => pipe;
        pipe.expire = () => pipe;
        pipe.hdel = () => pipe;
        pipe.hlen = () => pipe;
        pipe.exec = async () => {
          throw new Error("simulated redis blip");
        };
        return pipe;
      },
      publish: async () => 0,
      del: async () => 1,
    };
    bus.__setPresenceBusPublisherForTests(stub as never);

    try {
      // Open the SSE — expect it to end quickly without ever
      // sending a `ready` frame.
      const http = await import("node:http");
      const got = await new Promise<{ body: string; ended: boolean }>(
        (resolve) => {
          const req = http.request(
            {
              hostname: "127.0.0.1",
              port,
              path: `/api/public-api/webhooks/saved-views/events/stream?token=${encodeURIComponent(aliceToken)}`,
              method: "GET",
            },
            (res) => {
              let body = "";
              res.setEncoding("utf8");
              res.on("data", (c: string) => { body += c; });
              res.on("end", () => resolve({ body, ended: true }));
              setTimeout(() => {
                req.destroy();
                resolve({ body, ended: false });
              }, 5_000);
            },
          );
          req.on("error", () => undefined);
          req.end();
        },
      );

      expect(got.ended).toBe(true);
      expect(got.body).not.toContain("event: ready");

      // Alice's presence row is untouched — the failed-acquire path
      // never fast-clears, and there's no untracked SSE that could
      // later cause a peer's release to falsely evict her.
      const snap = svc.listSharedViewPresenceForOrg(ORG_A);
      const row = snap.find((r) => r.viewName === "Edited By Alice");
      expect(row?.editors.map((e) => e.userId)).toEqual([aliceId]);
    } finally {
      bus.__setPresenceBusPublisherForTests(null);
    }
  }, 15_000);

  it("forwards a shared_view_presence event when the sweeper evicts an expired entry", async () => {
    svc.__resetSharedViewPresenceForTests();
    svc.stopSharedViewPresenceSweeper();

    // Ping via the route, then start the sweeper. This sets lastSeenAt
    // to "now-ish" and queues an eviction ~12s later when the next
    // sweep tick runs.
    const ping = await supertest(app)
      .post("/api/public-api/webhooks/saved-views/presence")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ viewName: "Edited By Alice" });
    expect(ping.status).toBe(200);

    svc.startSharedViewPresenceSweeper();
    try {
      // Open the SSE *after* the join event has fired so the only
      // presence frame we should see in the wait window is the
      // empty-editors eviction the sweeper publishes.
      const body = await collectSseFor(bobToken, 17_000, async () => { /* idle */ });
      expect(body).toContain("event: shared_view_presence");
      expect(body).toContain('"viewName":"Edited By Alice"');
      expect(body).toContain('"editors":[]');
    } finally {
      svc.stopSharedViewPresenceSweeper();
    }
  }, 30_000);
});
