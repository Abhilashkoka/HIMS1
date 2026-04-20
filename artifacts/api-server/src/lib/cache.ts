/**
 * Pluggable cache adapter.
 *
 * - When REDIS_URL is set, uses Redis (ioredis) so cache state is shared
 *   across horizontally-scaled API instances.
 * - Otherwise falls back to an in-process Map with TTL — preserves the
 *   pre-existing behaviour on single-instance deployments.
 *
 * The adapter is async for both implementations so callers don't need to
 * branch on backend choice.
 */

import IORedis, { type Redis } from "ioredis";

export type CacheKind = "memory" | "redis";

export interface CacheAdapter {
  readonly kind: CacheKind;
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  del(key: string): Promise<void>;
  /** Delete every key whose name starts with the given prefix. */
  delByPrefix(prefix: string): Promise<number>;
  clear(): Promise<void>;
  close(): Promise<void>;
}

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

class MemoryCache implements CacheAdapter {
  readonly kind = "memory" as const;
  private store = new Map<string, MemoryEntry<unknown>>();

  async get<T>(key: string): Promise<T | undefined> {
    const e = this.store.get(key) as MemoryEntry<T> | undefined;
    if (!e) return undefined;
    if (e.expiresAt < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return e.value;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  async delByPrefix(prefix: string): Promise<number> {
    let n = 0;
    for (const k of [...this.store.keys()]) {
      if (k.startsWith(prefix)) {
        this.store.delete(k);
        n++;
      }
    }
    return n;
  }

  async clear(): Promise<void> {
    this.store.clear();
  }

  async close(): Promise<void> {
    /* no-op */
  }
}

class RedisCache implements CacheAdapter {
  readonly kind = "redis" as const;
  private redis: Redis;
  private namespace: string;

  constructor(url: string, namespace = "hims") {
    this.namespace = namespace;
    // lazyConnect=false (default) — connect immediately so failures surface
    // at boot rather than on first request.
    this.redis = new IORedis(url, {
      maxRetriesPerRequest: 3,
      enableAutoPipelining: true,
    });
    this.redis.on("error", (err) => {
      console.error("[Cache:Redis] connection error:", err.message);
    });
  }

  private k(key: string): string {
    return `${this.namespace}:${key}`;
  }

  // Resilience policy: a Redis outage must NOT take down the API. Every
  // operation is wrapped in try/catch and degrades to "cache miss / no-op"
  // on error so RBAC checks fall through to the database instead of 500ing.
  private logErr(op: string, e: unknown) {
    const msg = (e as any)?.message ?? String(e);
    console.error(`[Cache:Redis] ${op} failed (degrading to no-op): ${msg}`);
  }

  async get<T>(key: string): Promise<T | undefined> {
    try {
      const raw = await this.redis.get(this.k(key));
      if (raw === null) return undefined;
      return JSON.parse(raw) as T;
    } catch (e) {
      this.logErr("get", e);
      return undefined;
    }
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    try {
      await this.redis.set(this.k(key), JSON.stringify(value), "PX", ttlMs);
    } catch (e) {
      this.logErr("set", e);
    }
  }

  async del(key: string): Promise<void> {
    try {
      await this.redis.del(this.k(key));
    } catch (e) {
      this.logErr("del", e);
    }
  }

  async delByPrefix(prefix: string): Promise<number> {
    try {
      const match = `${this.k(prefix)}*`;
      let cursor = "0";
      let count = 0;
      do {
        const [next, keys] = await this.redis.scan(cursor, "MATCH", match, "COUNT", 200);
        cursor = next;
        if (keys.length > 0) {
          count += keys.length;
          await this.redis.unlink(...keys);
        }
      } while (cursor !== "0");
      return count;
    } catch (e) {
      this.logErr("delByPrefix", e);
      return 0;
    }
  }

  async clear(): Promise<void> {
    await this.delByPrefix("");
  }

  async close(): Promise<void> {
    await this.redis.quit().catch(() => {
      /* swallow */
    });
  }
}

let singleton: CacheAdapter | null = null;

export function getCacheAdapter(): CacheAdapter {
  if (singleton) return singleton;
  const url = process.env.REDIS_URL;
  if (url) {
    singleton = new RedisCache(url);
    console.log("[Cache] Using Redis cache adapter");
  } else {
    singleton = new MemoryCache();
    console.log("[Cache] Using in-memory cache adapter (set REDIS_URL to enable Redis)");
  }
  return singleton;
}

/** For tests — replace the global adapter. */
export function __setCacheAdapter(adapter: CacheAdapter): void {
  singleton = adapter;
}
