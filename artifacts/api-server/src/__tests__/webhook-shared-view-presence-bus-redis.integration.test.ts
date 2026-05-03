import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import jwt from "jsonwebtoken";
import type { Express } from "express";
import type { Server } from "node:http";
import supertest from "supertest";

// Task #460 — end-to-end coverage for the Redis pub/sub wiring in
// `realtime/presenceBus.ts`. The hermetic multi-replica test
// (webhook-shared-view-presence-multireplica.test.ts) drives
// `applyRemotePresenceOp` directly and never touches Redis, so a
// regression in the channel name, the JSON envelope shape, or the
// self-publish filter would slip past CI today and only surface in
// production once two API replicas are running. This test boots two
// API instances inside the same Vitest fork (each gets its own fresh
// presenceBus + saved-views module graph via vi.resetModules), points
// them at the same REDIS_URL, and asserts that a POST/DELETE on
// instance A surfaces a `shared_view_presence` SSE frame on instance
// B's stream.
//
// Gated on REDIS_URL: skipped cleanly when no Redis is available so
// the rest of CI keeps passing.

const REDIS_URL = process.env.REDIS_URL;
const TAG = `__svpres460i__${process.pid}`;
const ORG = 991_460;
const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";

interface Replica {
  app: Express;
  server: Server;
  port: number;
  svc: typeof import("../services/public-api/saved-views");
  bus: typeof import("../realtime/presenceBus");
  // Task #459 events bus is co-initialised by
  // `startSharedViewPresenceSweeper` and opens its own Redis sockets;
  // we hold a reference per replica so afterAll can close them too,
  // otherwise the leaked ioredis clients keep Vitest alive after the
  // test file completes.
  eventsBus: typeof import("../realtime/sharedViewEventsBus");
}

// `vi.resetModules` drops the module registry so the next batch of
// dynamic imports returns fresh module instances. Each replica must
// own its own presenceBus singletons (publisher, subscriber,
// INSTANCE_ID) and saved-views `presenceMap`; without resetModules
// the second replica would alias the first replica's modules and
// we'd be exercising one in-process bus instead of two.
const loadReplica = async (): Promise<Replica> => {
  vi.resetModules();
  const svc = await import("../services/public-api/saved-views");
  const bus = await import("../realtime/presenceBus");
  const eventsBus = await import("../realtime/sharedViewEventsBus");
  const mod = await import("../app");
  const app = mod.default as Express;
  await svc.bootstrapSavedViews();
  // Starting the sweeper also wires up the cross-replica presence
  // bus on this replica via `initPresenceBus(applyRemotePresenceOp)`
  // and the shared-view events bus via `initSharedViewEventsBus`.
  // Both must be torn down in afterAll so their Redis sockets close.
  svc.startSharedViewPresenceSweeper();
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const addr = server.address();
  const port = addr && typeof addr !== "string" ? addr.port : 0;
  return { app, server, port, svc, bus, eventsBus };
};

describe.skipIf(!REDIS_URL)(
  "Task #460: shared-view presence bus over a real Redis (two API processes)",
  () => {
    let A: Replica;
    let B: Replica;
    let aliceId = 0;
    let aliceToken = "";
    let bobToken = "";
    let savedViewsTable = "webhook_saved_views";

    const seedAdmin = async (
      handle: string,
      fullName: string,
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
          orgId: ORG,
        },
        JWT_SECRET,
        { expiresIn: "1h" },
      );
      return { id, token };
    };

    // Probe a real round-trip from A → Redis → B until B observes
    // the editor in its local presenceMap. ioredis fires `SUBSCRIBE`
    // asynchronously inside `initPresenceBus` and there's no public
    // readiness signal, so a fixed sleep can drop the first publish
    // on a slow runner under at-most-once pub/sub semantics. Polling
    // a synthetic round-trip proves wiring is up before the asserts
    // start, deterministically.
    const waitForBusReady = async (timeoutMs = 5_000): Promise<void> => {
      const probeView = `__bus_ready_${process.pid}__`;
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        await A.svc.pingSharedViewPresence({
          orgId: ORG,
          userId: aliceId,
          viewName: probeView,
        });
        const seenOnB = B.svc
          .listSharedViewPresenceForOrg(ORG)
          .some((r) => r.viewName === probeView);
        if (seenOnB) {
          // Tear down the probe state on both replicas before any
          // real test runs. Clearing on A also fans the clear out to
          // B via the bus, but we additionally reset B's local map
          // so the assert in test 1 starts from a known empty state
          // even if Redis happens to be slower than the reset call.
          A.svc.clearSharedViewPresence({
            orgId: ORG,
            userId: aliceId,
            viewName: probeView,
          });
          await new Promise((r) => setTimeout(r, 50));
          A.svc.__resetSharedViewPresenceForTests();
          B.svc.__resetSharedViewPresenceForTests();
          return;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(
        `Cross-replica bus did not deliver a probe op from A to B within ${timeoutMs}ms — Redis subscriber wiring may be broken.`,
      );
    };

    beforeAll(async () => {
      // Boot two replicas serially so the bootstrap CREATE TABLE IF
      // NOT EXISTS calls don't race each other against the same DB.
      A = await loadReplica();
      B = await loadReplica();

      // Sanity check: distinct bus instance ids — otherwise the
      // self-publish filter inside presenceBus would drop B's
      // inbound ops as if they were its own and the test would
      // falsely pass with zero events.
      expect(A.bus.getPresenceBusInstanceId()).not.toBe(
        B.bus.getPresenceBusInstanceId(),
      );
      // Both buses must be enabled — if REDIS_URL is set but
      // ioredis can't reach it, `initPresenceBus` swallows the
      // error and degrades silently. We want a hard failure here
      // instead of a green test that didn't actually exercise Redis.
      expect(A.bus.isPresenceBusEnabled()).toBe(true);
      expect(B.bus.isPresenceBusEnabled()).toBe(true);

      savedViewsTable = A.svc.getSavedViewsTable();

      const a = await seedAdmin("alice", "Alice OnInstanceA");
      aliceId = a.id;
      aliceToken = a.token;
      const b = await seedAdmin("bob", "Bob OnInstanceB");
      bobToken = b.token;

      // Seed the org-shared row in the shared DB so both replicas'
      // `pingSharedViewPresence` precondition passes.
      await db.execute(sql`
        DELETE FROM ${sql.identifier(savedViewsTable)}
         WHERE org_id = ${ORG}
      `);
      await db.execute(sql`
        INSERT INTO ${sql.identifier(savedViewsTable)}
          (org_id, user_id, name, scope)
        VALUES (${ORG}, ${aliceId}, ${"Edited Across Replicas"}, 'org')
      `);

      // Deterministically prove the cross-replica bus is live before
      // we assert anything. See `waitForBusReady` for rationale.
      await waitForBusReady();
    }, 30_000);

    afterAll(async () => {
      A?.svc.stopSharedViewPresenceSweeper();
      B?.svc.stopSharedViewPresenceSweeper();
      A?.svc.__resetSharedViewPresenceForTests();
      B?.svc.__resetSharedViewPresenceForTests();
      // Close BOTH Redis-backed buses on each replica. Missing the
      // events bus shutdown leaks ioredis sockets that keep Vitest
      // hanging after the file completes (Task #460 review fix).
      await Promise.allSettled([
        A?.bus.shutdownPresenceBus(),
        B?.bus.shutdownPresenceBus(),
        A?.eventsBus.shutdownSharedViewEventsBus(),
        B?.eventsBus.shutdownSharedViewEventsBus(),
      ]);
      await Promise.all(
        [A?.server, B?.server].map(
          (s) =>
            new Promise<void>((resolve) => {
              if (!s) return resolve();
              s.close(() => resolve());
            }),
        ),
      );
      try {
        await db.execute(sql`
          DELETE FROM ${sql.identifier(savedViewsTable)}
           WHERE org_id = ${ORG}
        `);
      } catch {
        // best-effort cleanup
      }
    });

    // Open an SSE stream against `replica` as `token`, wait for the
    // `event: ready` frame, run `whileOpen`, then collect events for
    // `tailMs` more before closing.
    const collectSseFrom = (
      replica: Replica,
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
              port: replica.port,
              path: `/api/public-api/webhooks/saved-views/events/stream?token=${encodeURIComponent(token)}`,
              method: "GET",
            },
            (res) => {
              let body = "";
              res.setEncoding("utf8");
              res.on("data", (chunk: string) => {
                body += chunk;
              });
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
              setTimeout(() => {
                clearInterval(readyPoll);
                req.destroy();
                resolve(body);
              }, tailMs + 25_000);
            },
          );
          req.on("error", () => undefined);
          req.end();
        })();
      });
    };

    it("propagates a POST /presence ping on instance A to an SSE stream on instance B via Redis pub/sub", async () => {
      A.svc.__resetSharedViewPresenceForTests();
      B.svc.__resetSharedViewPresenceForTests();

      const body = await collectSseFrom(B, bobToken, 1_500, async () => {
        const r = await supertest(A.app)
          .post("/api/public-api/webhooks/saved-views/presence")
          .set("Authorization", `Bearer ${aliceToken}`)
          .send({ viewName: "Edited Across Replicas" });
        expect(r.status).toBe(200);
      });

      expect(body).toContain("event: shared_view_presence");
      expect(body).toContain('"viewName":"Edited Across Replicas"');
      expect(body).toContain(`"orgId":${ORG}`);
      expect(body).toContain(`"userId":${aliceId}`);
      expect(body).toContain('"actorName":"Alice OnInstanceA"');

      const snapB = B.svc.listSharedViewPresenceForOrg(ORG);
      const rowB = snapB.find((r) => r.viewName === "Edited Across Replicas");
      expect(rowB?.editors.map((e) => e.userId)).toEqual([aliceId]);
    }, 15_000);

    it("propagates a DELETE /presence clear on instance A to an SSE stream on instance B", async () => {
      A.svc.__resetSharedViewPresenceForTests();
      B.svc.__resetSharedViewPresenceForTests();

      // Seed Alice on B by pinging on A and polling until B sees
      // her — deterministic alternative to a fixed sleep, so the
      // subsequent clear can't race ahead of the ping on a slow
      // runner (a clear with no matching entry is a silent no-op).
      const ping = await supertest(A.app)
        .post("/api/public-api/webhooks/saved-views/presence")
        .set("Authorization", `Bearer ${aliceToken}`)
        .send({ viewName: "Edited Across Replicas" });
      expect(ping.status).toBe(200);
      const seedDeadline = Date.now() + 5_000;
      while (Date.now() < seedDeadline) {
        const seen = B.svc
          .listSharedViewPresenceForOrg(ORG)
          .some((r) => r.viewName === "Edited Across Replicas");
        if (seen) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(
        B.svc
          .listSharedViewPresenceForOrg(ORG)
          .some((r) => r.viewName === "Edited Across Replicas"),
      ).toBe(true);

      const body = await collectSseFrom(B, bobToken, 1_500, async () => {
        const clear = await supertest(A.app)
          .delete("/api/public-api/webhooks/saved-views/presence")
          .set("Authorization", `Bearer ${aliceToken}`)
          .send({ viewName: "Edited Across Replicas" });
        expect(clear.status).toBe(200);
      });

      expect(body).toContain("event: shared_view_presence");
      expect(body).toContain('"viewName":"Edited Across Replicas"');
      expect(body).toContain('"editors":[]');

      const snapB = B.svc.listSharedViewPresenceForOrg(ORG);
      const rowB = snapB.find((r) => r.viewName === "Edited Across Replicas");
      expect(rowB?.editors ?? []).toEqual([]);
    }, 15_000);
  },
);
