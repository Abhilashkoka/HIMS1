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
 */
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
