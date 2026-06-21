/**
 * Pluggable background-job queue adapter (Phase 2 batch 2b).
 *
 * Mirrors the cache-adapter pattern in `./cache.ts`:
 *   - When REDIS_URL is set, uses BullMQ (durable, multi-worker, retries).
 *   - Otherwise falls back to an in-process queue with the same surface
 *     (durability is single-node and lost on restart, but the API contract
 *     is identical so application code never branches on backend).
 *
 * Resilience guarantee: enqueue() never throws. If the backend is unavailable
 * the job is logged and dropped (returns a synthetic job id with a `dropped:`
 * prefix) so a Redis outage cannot bring down the HTTP request that triggered
 * the job. Handler exceptions trigger BullMQ's built-in retries (or the
 * MemoryQueue's exponential backoff).
 */

import IORedis, { type Redis } from "ioredis";
import {
  Queue as BullQueue,
  Worker as BullWorker,
  type ConnectionOptions,
} from "bullmq";

export type QueueKind = "memory" | "bullmq";

export interface JobOptions {
  /** Total attempts including the first try. Default 3. */
  attempts?: number;
  /** Initial backoff delay in milliseconds. Doubles each retry. Default 2000. */
  backoffMs?: number;
  /** Delay before the first attempt, in milliseconds. */
  delayMs?: number;
}

export interface QueueStats {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
}

export interface RecentFailure {
  queue: string;
  jobId: string;
  payloadPreview: string;
  failedAt: number;
  message: string;
  attempts: number;
}

export interface QueueAdapter {
  readonly kind: QueueKind;
  enqueue<T>(name: string, payload: T, opts?: JobOptions): Promise<string>;
  registerHandler<T>(
    name: string,
    handler: (payload: T) => Promise<unknown>,
    concurrency?: number
  ): void;
  stats(name: string): Promise<QueueStats>;
  listQueues(): string[];
  recentFailures(limit?: number): RecentFailure[];
  close(): Promise<void>;
}

const DEFAULT_OPTS: Required<Pick<JobOptions, "attempts" | "backoffMs">> = {
  attempts: 3,
  backoffMs: 2000,
};

/* ------------------------------------------------------------------ */
/* Shared bookkeeping for the recent-failures ring buffer.            */
/* ------------------------------------------------------------------ */

class FailureRing {
  private buf: RecentFailure[] = [];
  private max = 50;
  push(f: RecentFailure) {
    this.buf.push(f);
    if (this.buf.length > this.max) this.buf.splice(0, this.buf.length - this.max);
  }
  list(limit = 20): RecentFailure[] {
    return this.buf.slice(-limit).reverse();
  }
}

function previewPayload(p: unknown): string {
  try {
    const s = JSON.stringify(p);
    return s.length > 200 ? s.slice(0, 200) + "…" : s;
  } catch {
    return "<unserialisable>";
  }
}

/* ------------------------------------------------------------------ */
/* In-memory queue                                                    */
/* ------------------------------------------------------------------ */

interface MemJob {
  id: string;
  name: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  backoffMs: number;
  /** When this job is allowed to run (Date.now() ms). */
  runAt: number;
}

interface MemQueueState {
  pending: MemJob[];
  active: number;
  completed: number;
  failed: number;
  handler?: (payload: unknown) => Promise<unknown>;
  concurrency: number;
}

class MemoryQueue implements QueueAdapter {
  readonly kind = "memory" as const;
  private queues = new Map<string, MemQueueState>();
  private failures = new FailureRing();
  private nextId = 1;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  private getOrCreate(name: string): MemQueueState {
    let q = this.queues.get(name);
    if (!q) {
      q = { pending: [], active: 0, completed: 0, failed: 0, concurrency: 1 };
      this.queues.set(name, q);
    }
    return q;
  }

  async enqueue<T>(name: string, payload: T, opts?: JobOptions): Promise<string> {
    if (this.closed) return `dropped:${name}:closed`;
    const q = this.getOrCreate(name);
    const id = `mem-${this.nextId++}`;
    const attempts = opts?.attempts ?? DEFAULT_OPTS.attempts;
    const backoffMs = opts?.backoffMs ?? DEFAULT_OPTS.backoffMs;
    const delayMs = opts?.delayMs ?? 0;
    q.pending.push({
      id,
      name,
      payload,
      attempts: 0,
      maxAttempts: attempts,
      backoffMs,
      runAt: Date.now() + delayMs,
    });
    this.kick();
    return id;
  }

  registerHandler<T>(
    name: string,
    handler: (payload: T) => Promise<unknown>,
    concurrency = 1
  ): void {
    const q = this.getOrCreate(name);
    q.handler = handler as (p: unknown) => Promise<unknown>;
    q.concurrency = Math.max(1, concurrency);
    this.kick();
  }

  private kick() {
    if (this.timer || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, 0);
  }

  private tick() {
    if (this.closed) return;
    let scheduledMore = false;
    for (const [, q] of this.queues) {
      if (!q.handler) continue;
      while (q.active < q.concurrency) {
        const now = Date.now();
        const idx = q.pending.findIndex((j) => j.runAt <= now);
        if (idx === -1) {
          if (q.pending.length > 0) scheduledMore = true; // delayed jobs
          break;
        }
        const [job] = q.pending.splice(idx, 1);
        q.active++;
        this.run(q, job!);
      }
    }
    if (scheduledMore) {
      // Re-poll soon for delayed/back-off jobs.
      if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.tick(); }, 250);
    }
  }

  private async run(q: MemQueueState, job: MemJob) {
    job.attempts++;
    try {
      await q.handler!(job.payload);
      q.completed++;
    } catch (err) {
      const msg = (err as any)?.message ?? String(err);
      if (job.attempts < job.maxAttempts) {
        // Exponential backoff: backoffMs * 2^(attempts-1)
        const delay = job.backoffMs * Math.pow(2, job.attempts - 1);
        job.runAt = Date.now() + delay;
        q.pending.push(job);
        console.warn(
          `[Queue:Memory] ${job.name} job ${job.id} failed (attempt ${job.attempts}/${job.maxAttempts}), retrying in ${delay}ms: ${msg}`
        );
      } else {
        q.failed++;
        this.failures.push({
          queue: job.name,
          jobId: job.id,
          payloadPreview: previewPayload(job.payload),
          failedAt: Date.now(),
          message: msg,
          attempts: job.attempts,
        });
        console.error(
          `[Queue:Memory] ${job.name} job ${job.id} permanently failed after ${job.attempts} attempts: ${msg}`
        );
      }
    } finally {
      q.active--;
      this.kick();
    }
  }

  async stats(name: string): Promise<QueueStats> {
    const q = this.queues.get(name);
    if (!q) return { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 };
    const now = Date.now();
    const waiting = q.pending.filter((j) => j.runAt <= now).length;
    const delayed = q.pending.length - waiting;
    return {
      waiting,
      active: q.active,
      completed: q.completed,
      failed: q.failed,
      delayed,
    };
  }

  listQueues(): string[] {
    return [...this.queues.keys()];
  }

  recentFailures(limit = 20): RecentFailure[] {
    return this.failures.list(limit);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

/* ------------------------------------------------------------------ */
/* BullMQ-backed queue                                                */
/* ------------------------------------------------------------------ */

class BullMqQueue implements QueueAdapter {
  readonly kind = "bullmq" as const;
  private redis: Redis;
  private queues = new Map<string, BullQueue>();
  private workers = new Map<string, BullWorker>();
  private failures = new FailureRing();
  private connection: ConnectionOptions;

  constructor(url: string) {
    // BullMQ requires a connection with maxRetriesPerRequest=null on its
    // blocking commands; we maintain a separate ioredis instance for queue
    // metadata reads (stats) so we can use sane retry behaviour there.
    this.redis = new IORedis(url, { maxRetriesPerRequest: 3 });
    this.redis.on("error", (e) =>
      console.error("[Queue:BullMQ] redis error:", e.message)
    );
    this.connection = { url } as unknown as ConnectionOptions;
  }

  private getOrCreate(name: string): BullQueue {
    let q = this.queues.get(name);
    if (!q) {
      q = new BullQueue(name, {
        connection: this.connection,
        defaultJobOptions: {
          removeOnComplete: { age: 3600, count: 1000 },
          removeOnFail: { age: 24 * 3600, count: 1000 },
        },
      });
      q.on("error", (e) =>
        console.error(`[Queue:BullMQ] queue ${name} error:`, e.message)
      );
      this.queues.set(name, q);
    }
    return q;
  }

  async enqueue<T>(name: string, payload: T, opts?: JobOptions): Promise<string> {
    try {
      const q = this.getOrCreate(name);
      const job = await q.add(name, payload as object, {
        attempts: opts?.attempts ?? DEFAULT_OPTS.attempts,
        backoff: {
          type: "exponential",
          delay: opts?.backoffMs ?? DEFAULT_OPTS.backoffMs,
        },
        delay: opts?.delayMs,
      });
      return String(job.id ?? "unknown");
    } catch (e) {
      const msg = (e as any)?.message ?? String(e);
      console.error(
        `[Queue:BullMQ] enqueue ${name} failed (dropping job to keep API up): ${msg}`
      );
      return `dropped:${name}:${Date.now()}`;
    }
  }

  registerHandler<T>(
    name: string,
    handler: (payload: T) => Promise<unknown>,
    concurrency = 1
  ): void {
    if (this.workers.has(name)) return;
    // BullMQ workers REQUIRE maxRetriesPerRequest=null on their blocking
    // connection. Pass URL with explicit null override.
    const worker = new BullWorker(
      name,
      async (job) => handler(job.data as T),
      {
        connection: { url: (this.connection as any).url, maxRetriesPerRequest: null } as any,
        concurrency,
      }
    );
    worker.on("failed", (job, err) => {
      const finalAttempt = (job?.attemptsMade ?? 0) >= (job?.opts.attempts ?? 1);
      if (finalAttempt) {
        this.failures.push({
          queue: name,
          jobId: String(job?.id ?? "unknown"),
          payloadPreview: previewPayload(job?.data),
          failedAt: Date.now(),
          message: err?.message ?? String(err),
          attempts: job?.attemptsMade ?? 0,
        });
        console.error(
          `[Queue:BullMQ] ${name} job ${job?.id} permanently failed after ${job?.attemptsMade} attempts: ${err?.message}`
        );
      } else {
        console.warn(
          `[Queue:BullMQ] ${name} job ${job?.id} attempt ${job?.attemptsMade} failed (will retry): ${err?.message}`
        );
      }
    });
    worker.on("error", (e) =>
      console.error(`[Queue:BullMQ] worker ${name} error:`, e.message)
    );
    this.workers.set(name, worker);
    // Touch the queue too so listQueues() shows it before any job is added.
    this.getOrCreate(name);
  }

  async stats(name: string): Promise<QueueStats> {
    try {
      const q = this.getOrCreate(name);
      const counts = await q.getJobCounts(
        "waiting",
        "active",
        "completed",
        "failed",
        "delayed"
      );
      return {
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        completed: counts.completed ?? 0,
        failed: counts.failed ?? 0,
        delayed: counts.delayed ?? 0,
      };
    } catch (e) {
      console.error(`[Queue:BullMQ] stats(${name}) failed:`, (e as any)?.message);
      return { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 };
    }
  }

  listQueues(): string[] {
    return [...this.queues.keys()];
  }

  recentFailures(limit = 20): RecentFailure[] {
    return this.failures.list(limit);
  }

  async close(): Promise<void> {
    await Promise.allSettled([
      ...[...this.workers.values()].map((w) => w.close()),
      ...[...this.queues.values()].map((q) => q.close()),
      this.redis.quit().catch(() => undefined),
    ]);
  }
}

/* ------------------------------------------------------------------ */
/* Singleton wiring                                                   */
/* ------------------------------------------------------------------ */

let singleton: QueueAdapter | null = null;

export function getQueueAdapter(): QueueAdapter {
  if (singleton) return singleton;
  const url = process.env.REDIS_URL;
  if (url) {
    singleton = new BullMqQueue(url);
    console.log("[Queue] Using BullMQ queue adapter");
  } else {
    singleton = new MemoryQueue();
    console.log(
      "[Queue] Using in-process memory queue (set REDIS_URL to enable BullMQ)"
    );
  }
  return singleton;
}

export async function shutdownQueue(): Promise<void> {
  if (!singleton) return;
  await singleton.close();
  singleton = null;
}

/** For tests — replace the global adapter. */
export function __setQueueAdapter(adapter: QueueAdapter): void {
  singleton = adapter;
}

/* ------------------------------------------------------------------ */
/* Canonical job names                                                */
/* ------------------------------------------------------------------ */

export const JOB_NAMES = {
  EMAIL_SEND: "email:send",
  PDF_LAB_REPORT: "pdf:lab-report",
  ABDM_DELIVER_HI: "abdm:deliver-hi",
  VC_NOTIFICATION_DISPATCH: "vc:notification-dispatch",
  VC_REMINDER_15MIN: "vc:reminder-15min",
  PHYSIO_NOTIFICATION_DISPATCH: "physio:notification-dispatch",
  WEBHOOK_EXPORT_DELIVERIES: "webhooks:export-deliveries",
} as const;
