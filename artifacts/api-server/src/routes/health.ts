import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { getCacheAdapter } from "../lib/cache";
import { getQueueAdapter } from "../lib/queue";

const router: IRouter = Router();

/**
 * Liveness — returns 200 as long as the process can serve HTTP. Do not
 * add dependency checks here; orchestrators (k8s, AWS ALB, Replit
 * deploy) use this to decide whether to kill+restart the pod.
 */
router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

/**
 * Readiness — returns 200 only when the process can actually serve
 * traffic (DB reachable, cache reachable, queue adapter responding).
 * Used by load balancers to decide whether to send traffic.
 *
 * Returns 503 with a `checks` object listing each dependency's
 * status + latency so on-call can see at a glance what's down.
 *
 * Has its own short timeout — total response budget is ~2s so an
 * unhealthy dep doesn't tie up the LB probe.
 */
router.get("/readyz", async (_req, res) => {
  const t0 = Date.now();
  const withTimeout = async <T>(p: Promise<T>, ms: number, label: string): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        p,
        new Promise<T>((_, rej) => {
          timer = setTimeout(() => rej(new Error(`${label} timeout after ${ms}ms`)), ms);
        }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  };

  // Run dep checks in PARALLEL so total wall-time = max(check), not sum.
  // Each check has its own short budget; total /readyz budget ~1.5s.
  const dbCheck = (async () => {
    const s = Date.now();
    try {
      await withTimeout(db.execute(sql`SELECT 1`), 1500, "db");
      return { ok: true, ms: Date.now() - s };
    } catch (e) { return { ok: false, ms: Date.now() - s, err: (e as Error).message }; }
  })();
  const cacheCheck = (async () => {
    const s = Date.now();
    try {
      const cache = getCacheAdapter();
      // TTL is in MILLISECONDS per CacheAdapter contract — give the
      // probe key 5s to live so the immediate get() never sees expiry,
      // and the key is GC'd quickly afterward.
      const probeKey = `__readyz_${process.pid}_${s}`;
      await withTimeout(cache.set(probeKey, "1", 5_000), 1000, "cache.set");
      const v = await withTimeout(cache.get(probeKey), 1000, "cache.get");
      const ok = v === "1";
      return ok
        ? { ok, ms: Date.now() - s }
        : { ok, ms: Date.now() - s, err: "set/get round-trip mismatch" };
    } catch (e) { return { ok: false, ms: Date.now() - s, err: (e as Error).message }; }
  })();
  const queueCheck = (async () => {
    const s = Date.now();
    try {
      const q = getQueueAdapter();
      // The adapter's stats() catches Redis errors and returns zeros,
      // so we can't rely on it throwing. Instead, do a lightweight
      // backend ping: for BullMQ this exercises Redis through the
      // adapter, for memory it's a no-op map lookup.
      const stats = await withTimeout(q.stats("email:send"), 1000, "queue.stats");
      // Belt-and-braces: if BullMQ silently zeroed because Redis is
      // unreachable, treat that as not-ready (waiting+active=0 with
      // no completed history is fine; only flag explicit -1 markers
      // that the adapter emits on error paths).
      const failed = stats?.failed ?? 0;
      if (failed === -1) {
        return { ok: false, ms: Date.now() - s, err: "queue backend reported error sentinel" };
      }
      return { ok: true, ms: Date.now() - s };
    } catch (e) { return { ok: false, ms: Date.now() - s, err: (e as Error).message }; }
  })();

  const [dbR, cacheR, queueR] = await Promise.all([dbCheck, cacheCheck, queueCheck]);
  const checks = { db: dbR, cache: cacheR, queue: queueR };
  const ok = Object.values(checks).every((c) => c.ok);
  res.status(ok ? 200 : 503).json({
    status: ok ? "ready" : "degraded",
    totalMs: Date.now() - t0,
    checks,
  });
});

export default router;
