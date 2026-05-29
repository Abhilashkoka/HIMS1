/**
 * System status helpers exposed by the public API.
 *
 * Task #493 — split a tiny "how long has this API replica been up?"
 * payload off from the heavier retention-stats endpoint so admin
 * chrome (the layout footer / a future /admin/system page) can show a
 * lightweight uptime indicator on EVERY admin screen without each
 * page taking a dependency on retention-stats. The Webhooks page
 * already surfaces the same signal via the retention payload's
 * `processUptimeMs`; this endpoint mirrors that source so the two
 * indicators agree to within sub-second clock skew.
 *
 * Task #541 — the dedicated /admin/system page also surfaces:
 *   - getApiSystemInfo() — light, env-derived build/version metadata
 *     (NODE_ENV, git SHA, build time, package version, node version,
 *     replica id, platform, pid). All values come from env vars or
 *     the `process` global so the call is essentially free and never
 *     touches the DB.
 *   - checkSystemHealth() — "is this thing on?" probes for the DB
 *     (always run), the cache backend (always run via a probe-key
 *     round trip — exercises Redis when configured), and the AI
 *     service (only when AI_SERVICE_URL is set so we don't spam a
 *     stale localhost:8000 default in deployments that don't run the
 *     Python service). Each check has its own short timeout so a
 *     dead dep can't tie up the whole page.
 *
 * Both helpers are deliberately scoped to "no DB joins, no per-tenant
 * data" so the page is safe to call on every admin screen and stays
 * cheap under load.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { promises as fs } from "fs";
import path from "path";
import { getCacheAdapter } from "../../lib/cache";
import {
  getRecentErrorCounts,
  type RecentErrorCounts,
} from "../../middleware/request-log";
import {
  getSharedViewPresenceReleaseCounters,
  getFleetSharedViewPresenceReleaseStats,
  type FleetSharedViewPresenceReleaseStats,
  type SharedViewPresenceReleaseCounters,
} from "./saved-views";

// Re-exported so callers have a single import surface for system-status helpers.
export { getRecentErrorCounts };
export type { RecentErrorCounts };

// Task #684 — re-exported alongside the rest of the system-status
// helpers so the route layer has one import for "anything you'd put
// on the /admin/system page". Surfaces the per-replica fast-path vs
// safety-net sweeper counters for shared-view presence releases. See
// saved-views.ts for the healthy-ratio rule of thumb (sweeper share
// should stay a small minority; >5% over a rolling window is the
// canary that the SSE-close fast path has regressed).
export { getSharedViewPresenceReleaseCounters };
export type { SharedViewPresenceReleaseCounters };

// Task #707 — fleet-wide variant: aggregates the per-replica counters
// above across every API replica that responds to a bus stats request,
// also surfacing the per-replica breakdown so admins can spot a single
// regressed replica even when the rollup looks healthy. Re-exported
// alongside the per-replica helper so the route layer has one import
// surface. Cheap on single-replica deployments — the underlying bus
// request short-circuits to a local snapshot when REDIS_URL is unset.
export { getFleetSharedViewPresenceReleaseStats };
export type { FleetSharedViewPresenceReleaseStats };

const API_PROCESS_STARTED_AT_MS = Date.now();

function readReplicaId(): string | null {
  // Optional, opt-in via env. We intentionally don't auto-fall back to
  // `os.hostname()` because container hostnames in many deployments
  // are random per-restart and would just be noise on the badge. If
  // an operator wants the replica id surfaced (e.g. behind a load
  // balancer with N replicas), they can set `API_REPLICA_ID`
  // explicitly — typically to the deploy/replica name from the
  // platform.
  const raw = process.env["API_REPLICA_ID"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Cap the length so a runaway env value can't blow up the badge UI.
  return trimmed.length > 64 ? trimmed.slice(0, 64) : trimmed;
}

export interface ApiReplicaUptime {
  // How long this API process has been up, in milliseconds. Derived
  // from `process.uptime()` so it tracks the actual Node process,
  // not the captured `Date.now()` at module load (which can drift if
  // the wall clock is adjusted).
  processUptimeMs: number;
  // ISO timestamp for when this API process started. Captured once at
  // module load so successive calls return a stable value (the UI
  // uses it as the hover-tooltip "started at" timestamp). Recomputing
  // it from `Date.now() - process.uptime()` on every call would let
  // sub-second drift show up as a fluttering tooltip.
  startedAt: string;
  // Optional human-readable identifier for which API replica handled
  // the request, sourced from the `API_REPLICA_ID` env var. Null
  // when unset so callers can hide the affordance entirely (rather
  // than rendering an empty value). The badge tooltip already calls
  // out that this is the single replica that handled the latest
  // request, not the cluster as a whole.
  replicaId: string | null;
}

export function getApiReplicaUptime(): ApiReplicaUptime {
  return {
    processUptimeMs: Math.round(process.uptime() * 1000),
    startedAt: new Date(API_PROCESS_STARTED_AT_MS).toISOString(),
    replicaId: readReplicaId(),
  };
}

// ── Build / version metadata ────────────────────────────────────────

// Resolve the API server's package.json once at module load so the
// info endpoint doesn't re-read the disk on every hit. Bundled output
// in dist/ shims __dirname via the esbuild banner; in dev/test the
// source path resolves against the repo. Either way we look one level
// up to find package.json.
// Three-state cache: `undefined` = not yet attempted; `null` = looked
// and found nothing (don't re-scan disk on every request); `string` =
// resolved version. Using `null` as the sentinel for "missing" keeps
// the function's `string | null` return type honest — an earlier
// version cached `""` here, which leaked an empty-string "version"
// into the API payload and rendered as a blank cell in the UI.
let CACHED_PACKAGE_VERSION: string | null | undefined = undefined;
async function readPackageVersion(): Promise<string | null> {
  if (CACHED_PACKAGE_VERSION !== undefined) return CACHED_PACKAGE_VERSION;
  // Try a few candidate locations so this works in `dist/` (bundled)
  // and from the source tree under vitest. We don't want to throw if
  // none resolve — the version field on /system/info is optional and
  // a missing value just means "unknown".
  const candidates = [
    path.resolve(__dirname, "..", "..", "..", "package.json"),
    path.resolve(__dirname, "..", "..", "package.json"),
    path.resolve(__dirname, "..", "package.json"),
    path.resolve(process.cwd(), "package.json"),
  ];
  for (const p of candidates) {
    try {
      const raw = await fs.readFile(p, "utf8");
      const json = JSON.parse(raw) as { name?: unknown; version?: unknown };
      // Only accept this package.json if the name matches — defends
      // against picking up a sibling artifact's version when running
      // from an unexpected CWD.
      if (typeof json.name === "string" && json.name === "@workspace/api-server"
          && typeof json.version === "string") {
        CACHED_PACKAGE_VERSION = json.version;
        return CACHED_PACKAGE_VERSION;
      }
    } catch {
      /* try next candidate */
    }
  }
  CACHED_PACKAGE_VERSION = null;
  return null;
}

function readEnvString(name: string, maxLen = 80): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function readGitSha(): string | null {
  // Common env vars that CI/CD systems set with the deploy commit.
  // First match wins. We accept a short prefix (7 chars) of any value
  // longer than that so the UI can display "abc1234" without the UI
  // having to slice it.
  const candidates = [
    "GIT_SHA",
    "GIT_COMMIT",
    "BUILD_GIT_SHA",
    "SOURCE_VERSION", // Heroku-style
    "VERCEL_GIT_COMMIT_SHA",
    "REPLIT_DEPLOYMENT_ID",
  ];
  for (const k of candidates) {
    const v = readEnvString(k, 80);
    if (v) return v;
  }
  return null;
}

function readBuildTime(): string | null {
  // Optional ISO timestamp set at build/deploy time. Validated as a
  // parseable date so an obviously malformed value doesn't show up
  // verbatim on the page.
  const raw = readEnvString("BUILD_TIME", 40) ?? readEnvString("BUILD_TIMESTAMP", 40);
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export interface ApiSystemInfo {
  nodeEnv: string;
  packageVersion: string | null;
  gitSha: string | null;
  buildTime: string | null;
  nodeVersion: string;
  platform: NodeJS.Platform;
  pid: number;
  startedAt: string;
  replicaId: string | null;
}

export async function getApiSystemInfo(): Promise<ApiSystemInfo> {
  const nodeEnv = readEnvString("NODE_ENV", 24) ?? "development";
  const packageVersion = await readPackageVersion();
  return {
    nodeEnv,
    packageVersion,
    gitSha: readGitSha(),
    buildTime: readBuildTime(),
    nodeVersion: process.version,
    platform: process.platform,
    pid: process.pid,
    startedAt: new Date(API_PROCESS_STARTED_AT_MS).toISOString(),
    replicaId: readReplicaId(),
  };
}

// ── Health probes ───────────────────────────────────────────────────

/**
 * Promise.race wrapper that rejects with a labelled timeout error.
 * Mirrors the helper used in routes/health.ts so the two surfaces
 * report timeouts in the same shape ("<label> timeout after Nms").
 */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, rej) => {
        timer = setTimeout(() => rej(new Error(`${label} timeout after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface SystemDependencyCheck {
  ok: boolean;
  // Wall-clock latency of the probe in ms. Useful as a "this is
  // alive but slow" signal even when ok=true.
  latencyMs: number;
  // Captured failure reason — only set when ok=false. We deliberately
  // don't include stack traces; the page is for triage, not deep
  // debugging.
  error?: string;
}

export interface SystemCacheCheck extends SystemDependencyCheck {
  // Backend kind so the UI can label the row "Redis" vs "in-memory"
  // — see lib/cache.ts. "redis" implies REDIS_URL is set; "memory"
  // means single-process fallback.
  kind: "memory" | "redis";
  configured: boolean;
}

// Task #609 — build/model metadata proxied from the AI service's
// /info endpoint. All fields are optional so the UI degrades
// gracefully when the AI service is an older build that hasn't
// shipped /info yet, when the body fails to parse, or when only
// /health is reachable.
export interface SystemAiServiceInfo {
  // Service identifier returned by the AI process — typically
  // "ai-service". Useful when AI_SERVICE_URL accidentally points at
  // a different microservice (e.g. ML or vision) so admins can spot
  // the misconfiguration.
  service?: string;
  // Semver-ish version string the AI service self-reports. This is
  // the "we rolled out v2.1 30 minutes ago" signal.
  version?: string;
  // Active model identifiers. Capped to short strings so a runaway
  // upstream value can't blow up the table cell.
  models?: {
    chat?: string;
    embedding?: string;
    embeddingDim?: number;
  };
  // Boolean feature flags — never secrets, only "is this surface
  // configured" indicators (e.g. llm has a key, rag has a DB).
  features?: Record<string, boolean>;
  // Optional human-readable identifier for which AI service replica
  // handled this /info probe, sourced from the AI service's
  // `AI_REPLICA_ID` env var (mirrors the API server's
  // `API_REPLICA_ID`). Omitted when unset upstream so callers can hide
  // the affordance entirely. Useful during partial roll-outs to spot
  // a laggard replica still serving an older build.
  replicaId?: string;
  // Task #659 — true when EXPECTED_AI_SERVICE_VERSION is configured
  // on the API server AND the live `version` reported by the AI
  // service's /info endpoint doesn't match it (after the same trim
  // we apply to other env values). Only set when a comparison was
  // actually possible — omitted entirely when no expectation is
  // configured or when the AI service didn't report a version, so
  // the absence of the field reads as "no opinion" in the UI rather
  // than as a quiet pass. Informational only: this does NOT flip
  // `aiService.ok` or the aggregate `SystemHealth.ok` — a stale
  // rollout is a warning to admins, not a hard failure.
  expectedVersion?: string;
  versionMismatch?: boolean;
}

export interface SystemAiServiceCheck extends SystemDependencyCheck {
  // True when AI_SERVICE_URL was explicitly set in the env. When
  // false the URL fell back to the localhost default and the check
  // was skipped (ok=false would be a false alarm in deployments
  // that simply don't run the Python AI service).
  configured: boolean;
  // The URL the probe targeted. Only included when configured=true
  // so we don't dox the localhost default to operators who don't run
  // the service. Capped to a reasonable length.
  url?: string;
  // Build/model metadata proxied from the AI service's /info
  // endpoint, when reachable. Omitted when the probe failed, the
  // service is an older build without /info, or the body couldn't
  // be parsed. The reachability badge depends on /health (the `ok`
  // field above), not on /info — so a successful /health probe with
  // a missing or unparseable /info still renders as "Reachable".
  info?: SystemAiServiceInfo;
}

export interface SystemHealth {
  db: SystemDependencyCheck;
  cache: SystemCacheCheck;
  aiService: SystemAiServiceCheck;
  // Aggregate: true when every *applicable* check passed. Skipped
  // checks (e.g. AI service when not configured) don't fail the
  // aggregate.
  ok: boolean;
}

async function checkDb(): Promise<SystemDependencyCheck> {
  const s = Date.now();
  try {
    await withTimeout(db.execute(sql`SELECT 1`), 1500, "db");
    return { ok: true, latencyMs: Date.now() - s };
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - s,
      error: (e as Error).message,
    };
  }
}

async function checkCache(): Promise<SystemCacheCheck> {
  const s = Date.now();
  const configured = !!process.env["REDIS_URL"];
  try {
    const cache = getCacheAdapter();
    // Round-trip a probe key through the adapter so a Redis backend
    // gets actually exercised (the readyz endpoint uses the same
    // technique). The adapter swallows Redis errors and degrades to
    // a no-op, so we have to verify the value made it back rather
    // than relying on set() to throw.
    const probeKey = `__system_status_${process.pid}_${s}`;
    await withTimeout(cache.set(probeKey, "1", 5_000), 1000, "cache.set");
    const v = await withTimeout(cache.get<string>(probeKey), 1000, "cache.get");
    // Best-effort cleanup of the probe key. Failure here is fine —
    // the 5s TTL will reap it shortly.
    cache.del(probeKey).catch(() => {});
    if (v !== "1") {
      return {
        ok: false,
        latencyMs: Date.now() - s,
        kind: cache.kind,
        configured,
        error: "set/get round-trip mismatch",
      };
    }
    return {
      ok: true,
      latencyMs: Date.now() - s,
      kind: cache.kind,
      configured,
    };
  } catch (e) {
    // If we couldn't even instantiate the adapter, fall back to
    // reporting "memory" since that's the no-config default, and
    // surface the failure.
    return {
      ok: false,
      latencyMs: Date.now() - s,
      kind: configured ? "redis" : "memory",
      configured,
      error: (e as Error).message,
    };
  }
}

// Cap a string we received from an upstream service before we echo it
// back to the admin UI. Defends against an upstream that returns a
// runaway model name / version field that would distort the table
// row. Returns undefined (not "") for non-strings or empty values so
// the consumer can skip the field entirely.
function clampUpstreamString(v: unknown, maxLen = 80): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (!t) return undefined;
  return t.length > maxLen ? t.slice(0, maxLen) : t;
}

// Translate the AI service's /info JSON body into our wire shape.
// Defensive: every field is optional and survives missing/malformed
// values without throwing, so a future schema change at the AI
// service end can never crash the admin status page. Any nested
// errors collapse to "field omitted" rather than propagating.
function parseAiServiceInfo(raw: unknown): SystemAiServiceInfo | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: SystemAiServiceInfo = {};

  const service = clampUpstreamString(obj["service"], 40);
  if (service) out.service = service;
  const version = clampUpstreamString(obj["version"], 40);
  if (version) out.version = version;
  // Same 64-char cap the AI service applies to AI_REPLICA_ID upstream;
  // we re-clamp defensively in case the body was hand-crafted.
  const replicaId = clampUpstreamString(obj["replicaId"], 64);
  if (replicaId) out.replicaId = replicaId;

  const modelsRaw = obj["models"];
  if (modelsRaw && typeof modelsRaw === "object" && !Array.isArray(modelsRaw)) {
    const m = modelsRaw as Record<string, unknown>;
    const models: NonNullable<SystemAiServiceInfo["models"]> = {};
    const chat = clampUpstreamString(m["chat"], 60);
    if (chat) models.chat = chat;
    const embedding = clampUpstreamString(m["embedding"], 60);
    if (embedding) models.embedding = embedding;
    if (typeof m["embeddingDim"] === "number" && Number.isFinite(m["embeddingDim"])) {
      models.embeddingDim = m["embeddingDim"] as number;
    }
    if (Object.keys(models).length > 0) out.models = models;
  }

  const featuresRaw = obj["features"];
  if (featuresRaw && typeof featuresRaw === "object" && !Array.isArray(featuresRaw)) {
    const features: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(featuresRaw as Record<string, unknown>)) {
      // Only accept boolean values, and cap the key length so an
      // upstream with weird flag names can't bloat the payload.
      if (typeof v === "boolean" && typeof k === "string" && k.length > 0 && k.length <= 40) {
        features[k] = v;
      }
    }
    if (Object.keys(features).length > 0) out.features = features;
  }

  // Task #659 — fold in the expected-vs-actual version comparison so
  // an old rollout shows up as a chip on the row. Reading the env on
  // every call (rather than caching at module load) keeps tests
  // deterministic — they can flip EXPECTED_AI_SERVICE_VERSION between
  // assertions without a process restart. The expectation is
  // independent of the rest of the /info payload, so it's surfaced
  // even when only a `version` came back.
  const expected = readEnvString("EXPECTED_AI_SERVICE_VERSION", 40);
  if (expected && out.version) {
    out.expectedVersion = expected;
    out.versionMismatch = expected !== out.version;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

async function fetchAiServiceInfo(base: string): Promise<SystemAiServiceInfo | undefined> {
  // Best-effort — never throws, never lets a slow / missing endpoint
  // hold up the parent health probe. Older AI service builds without
  // /info return 404 here and we collapse that to "no info" so the
  // reachability row still renders.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await fetch(`${base}/info`, { signal: ctrl.signal });
    if (!res.ok) return undefined;
    const body = await res.json();
    return parseAiServiceInfo(body);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function checkAiService(): Promise<SystemAiServiceCheck> {
  const s = Date.now();
  const rawUrl = process.env["AI_SERVICE_URL"];
  const configured = typeof rawUrl === "string" && rawUrl.trim().length > 0;
  if (!configured) {
    // Skipped — not a failure. The page renders this as "not
    // configured" so admins know the indicator is intentionally
    // absent rather than red.
    return { ok: true, latencyMs: 0, configured: false };
  }
  const base = rawUrl!.trim().replace(/\/+$/, "");
  // Cap the URL we echo back so a runaway env value can't blow up
  // the page's table cell width.
  const safeUrl = base.length > 200 ? base.slice(0, 200) : base;

  // Run reachability (/health) and metadata (/info) in parallel so
  // adding /info can't lengthen the probe wall-clock — total wait is
  // max(/health, /info), not sum. The reachability verdict comes
  // from /health alone (Task #541's contract); /info is a best-effort
  // metadata bonus surfaced under `info` when present.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  const healthP = fetch(`${base}/health`, { signal: ctrl.signal });
  const infoP = fetchAiServiceInfo(base);
  try {
    const res = await healthP;
    const info = await infoP;
    const latencyMs = Date.now() - s;
    if (res.ok) {
      const out: SystemAiServiceCheck = { ok: true, latencyMs, configured: true, url: safeUrl };
      if (info) out.info = info;
      return out;
    }
    const out: SystemAiServiceCheck = {
      ok: false,
      latencyMs,
      configured: true,
      url: safeUrl,
      error: `HTTP ${res.status}`,
    };
    if (info) out.info = info;
    return out;
  } catch (e) {
    const msg = (e as Error).name === "AbortError"
      ? "ai timeout after 1500ms"
      : (e as Error).message;
    // Make sure the in-flight /info fetch can't stick around after
    // this function returns — its catch swallows any abort error.
    const info = await infoP.catch(() => undefined);
    const out: SystemAiServiceCheck = {
      ok: false,
      latencyMs: Date.now() - s,
      configured: true,
      url: safeUrl,
      error: msg,
    };
    if (info) out.info = info;
    return out;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkSystemHealth(): Promise<SystemHealth> {
  // Run probes in parallel — total wall time is max(check), not sum.
  const [dbR, cacheR, aiR] = await Promise.all([
    checkDb(),
    checkCache(),
    checkAiService(),
  ]);
  // Aggregate ok: AI service skipped (not configured) does not fail
  // the aggregate; cache `ok=true` always counts even on memory
  // backend (single-process is a valid configuration).
  const ok = dbR.ok && cacheR.ok && (aiR.configured ? aiR.ok : true);
  return { db: dbR, cache: cacheR, aiService: aiR, ok };
}
