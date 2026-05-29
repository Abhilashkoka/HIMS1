import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  MinusCircle,
  RefreshCw,
  Server,
  GitCommit,
  Database,
  Cpu,
  Sparkles,
  HardDrive,
} from "lucide-react";
import { authFetch } from "@/lib/authFetch";
import { ApiReplicaUptime } from "@/components/ApiReplicaUptime";
import { useAuth } from "@/contexts/AuthContext";
import { AdminSubNav } from "./components/AdminSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

// Wire payloads — kept in sync with the matching shapes in
// artifacts/api-server/src/services/public-api/system-status.ts.
interface SystemInfoPayload {
  nodeEnv: string;
  packageVersion: string | null;
  gitSha: string | null;
  buildTime: string | null;
  nodeVersion: string;
  platform: string;
  pid: number;
  startedAt: string;
  replicaId: string | null;
}

interface DependencyCheck {
  ok: boolean;
  latencyMs: number;
  error?: string;
}
interface CacheCheck extends DependencyCheck {
  kind: "memory" | "redis";
  configured: boolean;
}
// Task #609 — optional build/model metadata proxied from the AI
// service's /info endpoint. Every field is optional so the row
// renders sensibly when the AI service is an older build that hasn't
// shipped /info yet, or when only /health was reachable.
interface AiServiceInfo {
  service?: string;
  version?: string;
  models?: {
    chat?: string;
    embedding?: string;
    embeddingDim?: number;
  };
  features?: Record<string, boolean>;
  // Task #658 — optional id for which AI replica handled this probe
  // (env-driven, opt-in via AI_REPLICA_ID upstream). Omitted when the
  // AI service didn't set it, so the badge hides entirely.
  replicaId?: string;
  // Task #659 — surfaced by the API server when EXPECTED_AI_SERVICE_VERSION
  // is configured and the live AI service /info version doesn't match it.
  // Both fields omitted (not false) when no comparison could be made, so
  // the absence reads as "no opinion" rather than as a quiet pass.
  expectedVersion?: string;
  versionMismatch?: boolean;
}
interface AiServiceCheck extends DependencyCheck {
  configured: boolean;
  url?: string;
  info?: AiServiceInfo;
}
interface SystemHealthPayload {
  db: DependencyCheck;
  cache: CacheCheck;
  aiService: AiServiceCheck;
  ok: boolean;
}

// Task #662 — one entry in the per-route 5xx offender breakdown.
// `route` is the sanitized Express route pattern (e.g. "/v1/bills/:id"),
// `count` is the number of 5xx samples for that pattern inside the
// long (15m) window.
interface RecentErrorRouteBucket {
  route: string;
  count: number;
}

interface RecentErrorsPayload {
  last5mCount: number;
  last15mCount: number;
  windowShortMs: number;
  windowLongMs: number;
  // Task #661 — per-minute 5xx counts over the long window, oldest
  // first. Length is fixed (15) so the sparkline x-axis is stable.
  perMinuteBuckets: number[];
  bucketSizeMs: number;
  alertThreshold: number;
  observedSinceMs: number;
  capacityReached: boolean;
  replicaId: string | null;
  // Task #662 — top offending routes inside the long window. Empty
  // when no 5xx have been bucketised (e.g. only errors thrown before
  // a route matched, or the replica just started).
  topRoutesLong: RecentErrorRouteBucket[];
  // Sticky lower-bound flag for the route map — true once the cap
  // on unique routes was hit and at least one new route was dropped
  // entirely from the breakdown (the count itself is still accurate).
  routeCapacityReached: boolean;
}

// Task #706 — wire shape of the per-replica presence-release counter
// endpoint added by Task #684. Matches
// SharedViewPresenceReleaseCounters in
// artifacts/api-server/src/services/public-api/saved-views.ts. The
// counters are lifetime monotonic totals on the replica that served
// the request; this page snapshots them over time client-side to
// derive a rolling sweeper-share chart.
interface PresenceReleaseStatsPayload {
  fastPath: number;
  ttlSweep: number;
  total: number;
  // [0,1]. Lifetime share — the chart computes a *rolling* share
  // over a shorter window from snapshot deltas instead of trusting
  // this directly, because lifetime totals smear a recent regression
  // across hours of healthy data.
  sweeperShare: number;
  // ISO 8601 instant the counters were last reset (process start).
  // Used to detect a replica restart and discard stale history.
  since: string;
}

// Mirrors the >5% canary documented next to the release counters in
// services/public-api/saved-views.ts. Kept as a constant rather than
// inlined so any change to the policy only has to land here on the
// frontend.
const PRESENCE_SWEEPER_SHARE_CANARY = 0.05;

// 30s poll × 20 samples ≈ 10-minute rolling window. Long enough to
// smooth out one-off ticks but short enough that a real regression
// becomes visible on the chart well before the next on-call shift.
const PRESENCE_HISTORY_CAP = 20;

interface PresenceSnapshot {
  fastPath: number;
  ttlSweep: number;
  total: number;
  since: string;
  // Date.now() when the snapshot was received by the client; used as
  // the x-axis anchor for the chart instead of `since`, which is the
  // process-start time.
  takenAt: number;
}

async function jsonFetch<T>(url: string): Promise<T> {
  const res = await authFetch(`${API}${url}`);
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json() as Promise<T>;
}

// Format milliseconds as a "1.23s" / "123ms" string. The latency
// values from the health endpoint are integers (Date.now() diffs),
// so the precision below is enough — sub-millisecond durations would
// always round to 0ms anyway.
function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatAbsoluteTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

function formatWindowLabel(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes >= 60) return `${Math.round(minutes / 60)}h`;
  return `${minutes}m`;
}

function formatObservedFor(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function NodeEnvBadge({ env }: { env: string }) {
  // Production deployments deserve a louder colour so admins triaging
  // a real incident notice they're looking at prod data; staging /
  // development get muted variants so screenshots from those envs are
  // visually distinct.
  const lower = env.toLowerCase();
  if (lower === "production") {
    return (
      <Badge
        className="bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800"
        data-testid="badge-node-env"
      >
        {env}
      </Badge>
    );
  }
  if (lower === "staging") {
    return (
      <Badge
        className="bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800"
        data-testid="badge-node-env"
      >
        {env}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" data-testid="badge-node-env">
      {env}
    </Badge>
  );
}

// Task #609 — render the build/model metadata the API server proxies
// from the AI service's /info endpoint. Each piece is independently
// optional so an older AI service that only ships some of these
// fields still produces a useful row (and a brand-new field on the
// AI side just shows up here without a UI deploy because the parent
// component already passes it through).
function AiServiceInfoMeta({ info }: { info: AiServiceInfo }) {
  const versionLabel = info.version
    ? info.service
      ? `${info.service} v${info.version}`
      : `v${info.version}`
    : info.service ?? null;

  const featureChips = info.features
    ? Object.entries(info.features)
        // Stable, alphabetical order so the chip set doesn't shuffle
        // between refreshes when the upstream object key order shifts.
        .sort(([a], [b]) => a.localeCompare(b))
    : [];

  return (
    <div className="space-y-1" data-testid="ai-service-info-meta">
      {versionLabel && (
        <div
          className="font-mono text-xs flex flex-wrap items-center gap-1.5"
          data-testid="text-ai-service-version"
        >
          <span>{versionLabel}</span>
          {info.replicaId && (
            // Task #658 — surface which AI replica handled this probe so
            // admins can spot a laggard during partial roll-outs (e.g.
            // 4/5 on v2.1, 1 still on v2.0). Only renders when the AI
            // service has AI_REPLICA_ID set.
            <Badge
              variant="outline"
              className="text-[10px] py-0 px-1.5 h-4 font-mono"
              title={`AI replica: ${info.replicaId}`}
              data-testid="badge-ai-service-replica-id"
            >
              {info.replicaId}
            </Badge>
          )}
          {/* Task #659 — informational warning chip when the API
              server's EXPECTED_AI_SERVICE_VERSION doesn't match the
              live version. Sits inline next to the version so admins
              triaging a stale rollout see the expected target without
              having to remember it. Does NOT affect the aggregate
              "All systems normal" badge — this is a heads-up, not a
              hard failure. */}
          {info.versionMismatch && info.expectedVersion && (
            <Badge
              variant="outline"
              className="text-[10px] py-0 px-1.5 h-4 inline-flex items-center gap-1 border-amber-300 text-amber-800 bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:bg-amber-900/30"
              title={`API server expects AI service v${info.expectedVersion}; live build is ${info.version ?? "unknown"}. The AI service may be running a stale rollout.`}
              data-testid="chip-ai-service-version-mismatch"
            >
              ⚠ expected v{info.expectedVersion}
            </Badge>
          )}
        </div>
      )}
      {info.models && (info.models.chat || info.models.embedding) && (
        <div className="text-xs" data-testid="text-ai-service-models">
          {info.models.chat && (
            <span data-testid="text-ai-service-model-chat">
              chat: <span className="font-mono">{info.models.chat}</span>
            </span>
          )}
          {info.models.chat && info.models.embedding && (
            <span className="mx-1.5 text-muted-foreground/50">·</span>
          )}
          {info.models.embedding && (
            <span data-testid="text-ai-service-model-embedding">
              embed: <span className="font-mono">{info.models.embedding}</span>
              {typeof info.models.embeddingDim === "number" && (
                <span className="text-muted-foreground"> ({info.models.embeddingDim}d)</span>
              )}
            </span>
          )}
        </div>
      )}
      {featureChips.length > 0 && (
        <div
          className="flex flex-wrap gap-1 pt-0.5"
          data-testid="list-ai-service-features"
        >
          {featureChips.map(([name, enabled]) => (
            <Badge
              key={name}
              variant="outline"
              className={
                "text-[10px] py-0 px-1.5 h-4 inline-flex items-center gap-1 " +
                (enabled
                  ? "border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300"
                  : "border-muted text-muted-foreground")
              }
              data-testid={`chip-ai-service-feature-${name}`}
            >
              {enabled ? "✓" : "·"} {name}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

interface CheckRowProps {
  label: string;
  icon: ReactNode;
  state: "ok" | "down" | "skipped";
  latencyMs?: number;
  meta?: string;
  // Optional rich meta — rendered below the plain `meta` line. Used
  // for the AI service row so admins can scan the active model /
  // version without expanding the row, while still keeping the
  // simple-string `meta` API for the DB/cache rows.
  extraMeta?: ReactNode;
  error?: string;
  testId: string;
}

function CheckRow({ label, icon, state, latencyMs, meta, extraMeta, error, testId }: CheckRowProps) {
  const statusBadge = (() => {
    if (state === "ok") {
      return (
        <Badge
          className="bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800 inline-flex items-center gap-1"
          data-testid={`${testId}-status`}
        >
          <CheckCircle2 className="h-3 w-3" /> Reachable
        </Badge>
      );
    }
    if (state === "down") {
      return (
        <Badge
          variant="destructive"
          className="inline-flex items-center gap-1"
          data-testid={`${testId}-status`}
        >
          <XCircle className="h-3 w-3" /> Unreachable
        </Badge>
      );
    }
    return (
      <Badge
        variant="outline"
        className="inline-flex items-center gap-1 text-muted-foreground"
        data-testid={`${testId}-status`}
      >
        <MinusCircle className="h-3 w-3" /> Not configured
      </Badge>
    );
  })();

  return (
    <div
      className="flex items-start justify-between gap-3 py-3 border-b border-border last:border-b-0"
      data-testid={testId}
    >
      <div className="flex items-start gap-2 min-w-0">
        <div className="mt-0.5 text-muted-foreground shrink-0">{icon}</div>
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">{label}</div>
          {meta && (
            <div
              className="text-xs text-muted-foreground truncate"
              data-testid={`${testId}-meta`}
            >
              {meta}
            </div>
          )}
          {extraMeta && (
            <div
              className="text-xs text-muted-foreground mt-0.5"
              data-testid={`${testId}-extra-meta`}
            >
              {extraMeta}
            </div>
          )}
          {state === "down" && error && (
            <div
              className="text-xs text-destructive mt-1 break-words"
              data-testid={`${testId}-error`}
            >
              {error}
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-col items-end gap-1 shrink-0">
        {statusBadge}
        {state !== "skipped" && typeof latencyMs === "number" && (
          <span
            className="text-[11px] text-muted-foreground tabular-nums"
            data-testid={`${testId}-latency`}
          >
            {formatLatency(latencyMs)}
          </span>
        )}
      </div>
    </div>
  );
}

export default function SystemStatus() {
  const { hasRole } = useAuth();
  // Defence-in-depth: the underlying endpoints are admin-gated server
  // side, but rendering an explicit "not authorised" card avoids
  // confusing a non-admin operator who navigates here directly with
  // an empty page that just spins forever on 401/403.
  const isAdmin = hasRole("org_admin", "super_admin", "branch_admin");

  const infoQuery = useQuery<SystemInfoPayload>({
    queryKey: ["public-api-system-info"],
    queryFn: () => jsonFetch<SystemInfoPayload>("/public-api/system/info"),
    enabled: isAdmin,
    // Build/version data essentially never changes within a process
    // lifetime — refresh on mount, then leave alone unless the user
    // hits the refresh button or navigates away and back.
    staleTime: 60_000,
    retry: 1,
  });

  const healthQuery = useQuery<SystemHealthPayload>({
    queryKey: ["public-api-system-health"],
    queryFn: () => jsonFetch<SystemHealthPayload>("/public-api/system/health"),
    enabled: isAdmin,
    // Periodic refetch so an admin who leaves the page open during
    // an incident sees recovery without hitting refresh manually.
    // 30s mirrors the staleTime on the uptime badge.
    refetchInterval: 30_000,
    staleTime: 15_000,
    retry: 1,
  });

  const recentErrorsQuery = useQuery<RecentErrorsPayload>({
    queryKey: ["public-api-system-recent-errors"],
    queryFn: () => jsonFetch<RecentErrorsPayload>("/public-api/system/recent-errors"),
    enabled: isAdmin,
    refetchInterval: 30_000,
    staleTime: 15_000,
    retry: 1,
  });

  // Task #706 — per-replica counters for shared-view editor-presence
  // release paths (fast SSE-close vs 12s TTL safety-net sweeper).
  // Polled on the same 30s cadence as the rest of the page so the
  // chart below can build a rolling sweeper-share history without an
  // extra timer. Tiny DB-free endpoint, safe to poll often.
  const presenceReleaseQuery = useQuery<PresenceReleaseStatsPayload>({
    queryKey: ["public-api-presence-release-stats"],
    queryFn: () =>
      jsonFetch<PresenceReleaseStatsPayload>(
        "/public-api/system/presence-release-stats",
      ),
    enabled: isAdmin,
    refetchInterval: 30_000,
    staleTime: 15_000,
    retry: 1,
  });

  // Client-side rolling history of presence-release snapshots. The
  // endpoint only exposes lifetime totals (Task #684 explicitly kept
  // it stateless on the server side), so the chart's rolling window
  // has to be reconstructed here from successive polls. We key the
  // push off react-query's `dataUpdatedAt` so we append exactly once
  // per fetch and don't double-count when an unrelated state change
  // re-renders the component.
  const [presenceHistory, setPresenceHistory] = useState<PresenceSnapshot[]>(
    [],
  );
  const lastIngestedAtRef = useRef<number>(0);
  useEffect(() => {
    const data = presenceReleaseQuery.data;
    const updatedAt = presenceReleaseQuery.dataUpdatedAt;
    if (!data || !updatedAt) return;
    if (updatedAt === lastIngestedAtRef.current) return;
    lastIngestedAtRef.current = updatedAt;
    setPresenceHistory((prev) => {
      // Detect a replica restart (or a load-balancer hop to a freshly
      // started replica): `since` changes, or the totals dropped
      // backwards. Either way the previous history belongs to a
      // different counter series and would smear into a nonsense
      // chart — start fresh.
      const last = prev[prev.length - 1];
      const restarted =
        last !== undefined &&
        (last.since !== data.since ||
          data.total < last.total ||
          data.fastPath < last.fastPath ||
          data.ttlSweep < last.ttlSweep);
      const next: PresenceSnapshot = {
        fastPath: data.fastPath,
        ttlSweep: data.ttlSweep,
        total: data.total,
        since: data.since,
        takenAt: updatedAt,
      };
      const base = restarted ? [] : prev;
      const appended = [...base, next];
      // Cap so the array can't grow without bound across long open
      // sessions; the chart only needs the last PRESENCE_HISTORY_CAP
      // points anyway.
      return appended.length > PRESENCE_HISTORY_CAP
        ? appended.slice(appended.length - PRESENCE_HISTORY_CAP)
        : appended;
    });
  }, [presenceReleaseQuery.data, presenceReleaseQuery.dataUpdatedAt]);

  // Per-interval sweeper share, derived from consecutive snapshot
  // deltas. An interval with zero releases contributes 0 share (not
  // NaN). The chart's first point requires two snapshots, so the
  // points array is one shorter than the history.
  const presenceIntervalShares = useMemo(() => {
    const out: { share: number; releases: number; takenAt: number }[] = [];
    for (let i = 1; i < presenceHistory.length; i++) {
      const prev = presenceHistory[i - 1]!;
      const curr = presenceHistory[i]!;
      const dTotal = curr.total - prev.total;
      const dTtl = curr.ttlSweep - prev.ttlSweep;
      const share = dTotal > 0 ? dTtl / dTotal : 0;
      out.push({ share, releases: dTotal, takenAt: curr.takenAt });
    }
    return out;
  }, [presenceHistory]);

  // Rolling sweeper share across the entire visible window. Computed
  // as (Δ ttlSweep) / (Δ total) between the oldest and newest
  // snapshot, which matches the >5% canary documented next to the
  // counters on the server. Falls back to the lifetime share from
  // the current payload while history is too short to take a delta.
  const presenceRollingShare = useMemo<number | null>(() => {
    if (presenceHistory.length >= 2) {
      const first = presenceHistory[0]!;
      const last = presenceHistory[presenceHistory.length - 1]!;
      const dTotal = last.total - first.total;
      const dTtl = last.ttlSweep - first.ttlSweep;
      if (dTotal > 0) return dTtl / dTotal;
      // No releases observed in the window — the fast path may simply
      // be idle. Treat as 0 share, not NaN, so the banner doesn't
      // trip on an empty denominator.
      return 0;
    }
    if (presenceReleaseQuery.data) {
      return presenceReleaseQuery.data.sweeperShare;
    }
    return null;
  }, [presenceHistory, presenceReleaseQuery.data]);

  const presenceCanaryTripped =
    presenceRollingShare !== null &&
    presenceRollingShare > PRESENCE_SWEEPER_SHARE_CANARY;

  const refresh = () => {
    void infoQuery.refetch();
    void healthQuery.refetch();
    void recentErrorsQuery.refetch();
    void presenceReleaseQuery.refetch();
  };

  const recentErrorsTripped = useMemo(() => {
    const data = recentErrorsQuery.data;
    if (!data) return false;
    return data.last5mCount > 0 && data.last5mCount >= data.alertThreshold;
  }, [recentErrorsQuery.data]);

  const depsTripped = useMemo(() => {
    if (healthQuery.isError) return true;
    if (!healthQuery.data) return false;
    return !healthQuery.data.ok;
  }, [healthQuery.isError, healthQuery.data]);

  const aggregate = useMemo<"ok" | "degraded" | "loading">(() => {
    if (healthQuery.isLoading) return "loading";
    if (depsTripped || recentErrorsTripped) return "degraded";
    if (!healthQuery.data) return "degraded";
    return "ok";
  }, [healthQuery.isLoading, healthQuery.data, depsTripped, recentErrorsTripped]);

  // Short, human-readable explanation of why the aggregate badge is in
  // its current state — surfaced via tooltip so admins can tell at a
  // glance whether the dependency probes or the recent-errors signal
  // is what flipped the header to Degraded.
  const aggregateTooltip = useMemo(() => {
    if (aggregate === "loading") return "Running health checks…";
    if (aggregate === "ok") {
      return "Dependency probes are healthy and recent error rate is below threshold.";
    }
    const reasons: string[] = [];
    if (depsTripped) reasons.push("a dependency probe is failing");
    if (recentErrorsTripped && recentErrorsQuery.data) {
      const d = recentErrorsQuery.data;
      reasons.push(
        `recent 5xx errors (${d.last5mCount}) reached the alert threshold (${d.alertThreshold}) in the last ${formatWindowLabel(d.windowShortMs)}`,
      );
    }
    if (reasons.length === 0) {
      return "Status data unavailable — treating as degraded.";
    }
    return `Degraded because ${reasons.join(" and ")}.`;
  }, [aggregate, depsTripped, recentErrorsTripped, recentErrorsQuery.data]);

  if (!isAdmin) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            You don't have permission to view the system status page.
          </CardContent>
        </Card>
      </div>
    );
  }

  const info = infoQuery.data;
  const health = healthQuery.data;
  const recentErrors = recentErrorsQuery.data;
  const isErrorBudgetExceeded =
    !!recentErrors && recentErrors.last5mCount >= recentErrors.alertThreshold && recentErrors.last5mCount > 0;

  return (
    <div className="p-4 lg:p-6 space-y-4 max-w-5xl">
      <AdminSubNav />
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold text-foreground flex items-center gap-2">
            <Activity className="h-5 w-5" aria-hidden="true" />
            System status
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Build, environment, and dependency reachability for the API
            replica that handled this request. Use this page when triaging —
            other replicas may report different uptime or version.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <TooltipProvider delayDuration={150}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0} aria-label={aggregateTooltip}>
                  {aggregate === "ok" && (
                    <Badge
                      className="bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800 inline-flex items-center gap-1"
                      data-testid="badge-aggregate-status"
                    >
                      <CheckCircle2 className="h-3 w-3" /> All systems normal
                    </Badge>
                  )}
                  {aggregate === "degraded" && (
                    <Badge
                      variant="destructive"
                      className="inline-flex items-center gap-1"
                      data-testid="badge-aggregate-status"
                    >
                      <XCircle className="h-3 w-3" /> Degraded
                    </Badge>
                  )}
                  {aggregate === "loading" && (
                    <Badge
                      variant="outline"
                      className="text-muted-foreground"
                      data-testid="badge-aggregate-status"
                    >
                      Checking…
                    </Badge>
                  )}
                </span>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                className="max-w-xs"
                data-testid="tooltip-aggregate-status"
              >
                {aggregateTooltip}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <ApiReplicaUptime />
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={infoQuery.isFetching || healthQuery.isFetching || recentErrorsQuery.isFetching}
            data-testid="button-refresh-system-status"
          >
            <RefreshCw
              className={
                "h-3.5 w-3.5 mr-1.5" +
                (infoQuery.isFetching || healthQuery.isFetching || recentErrorsQuery.isFetching ? " animate-spin" : "")
              }
            />
            Refresh
          </Button>
        </div>
      </div>

      {/* Build / version card */}
      <Card data-testid="card-system-info">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <GitCommit className="h-4 w-4 text-muted-foreground" />
            Build & environment
          </CardTitle>
          <CardDescription>
            Where this code came from and how this process is running.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {infoQuery.isLoading && (
            <div className="text-muted-foreground" data-testid="text-info-loading">
              Loading build info…
            </div>
          )}
          {infoQuery.isError && (
            <div className="text-destructive text-sm" data-testid="text-info-error">
              Failed to load build info: {(infoQuery.error as Error).message}
            </div>
          )}
          {info && (
            <dl
              className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3"
              data-testid="grid-system-info"
            >
              <InfoRow label="Environment" testId="row-env">
                <NodeEnvBadge env={info.nodeEnv} />
              </InfoRow>
              <InfoRow label="API version" testId="row-version">
                <span className="font-mono text-xs" data-testid="text-package-version">
                  {info.packageVersion ?? "—"}
                </span>
              </InfoRow>
              <InfoRow label="Git SHA" testId="row-git-sha">
                <span className="font-mono text-xs" data-testid="text-git-sha">
                  {info.gitSha ?? "—"}
                </span>
              </InfoRow>
              <InfoRow label="Build time" testId="row-build-time">
                <span className="text-xs" data-testid="text-build-time">
                  {formatAbsoluteTime(info.buildTime)}
                </span>
              </InfoRow>
              <InfoRow label="Replica id" testId="row-replica-id">
                <span className="font-mono text-xs" data-testid="text-replica-id">
                  {info.replicaId ?? "—"}
                </span>
              </InfoRow>
              <InfoRow label="Process started" testId="row-started-at">
                <span className="text-xs" data-testid="text-started-at">
                  {formatAbsoluteTime(info.startedAt)}
                </span>
              </InfoRow>
              <InfoRow label="Node.js" testId="row-node-version">
                <span className="font-mono text-xs" data-testid="text-node-version">
                  {info.nodeVersion}
                </span>
              </InfoRow>
              <InfoRow label="Platform / PID" testId="row-platform">
                <span className="font-mono text-xs" data-testid="text-platform">
                  {info.platform} · {info.pid}
                </span>
              </InfoRow>
            </dl>
          )}
        </CardContent>
      </Card>

      {/* Dependency reachability card */}
      <Card data-testid="card-system-health">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Server className="h-4 w-4 text-muted-foreground" />
            Dependencies
          </CardTitle>
          <CardDescription>
            Each probe runs in parallel with a short timeout, so a slow or
            unreachable dependency can't slow this page down. Latency is the
            wall-clock time of the last probe.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          {healthQuery.isLoading && (
            <div className="text-muted-foreground" data-testid="text-health-loading">
              Running checks…
            </div>
          )}
          {healthQuery.isError && (
            <div className="text-destructive text-sm" data-testid="text-health-error">
              Failed to run health checks: {(healthQuery.error as Error).message}
            </div>
          )}
          {health && (
            <div data-testid="list-checks">
              <CheckRow
                label="Database"
                icon={<Database className="h-4 w-4" />}
                state={health.db.ok ? "ok" : "down"}
                latencyMs={health.db.latencyMs}
                error={health.db.error}
                meta="PostgreSQL — SELECT 1 round-trip"
                testId="check-db"
              />
              <CheckRow
                label={
                  health.cache.kind === "redis"
                    ? "Cache (Redis)"
                    : "Cache (in-memory)"
                }
                icon={<HardDrive className="h-4 w-4" />}
                state={health.cache.ok ? "ok" : "down"}
                latencyMs={health.cache.latencyMs}
                error={health.cache.error}
                meta={
                  health.cache.kind === "redis"
                    ? "Redis backend — set/get probe round-trip"
                    : "In-process fallback — REDIS_URL not set"
                }
                testId="check-cache"
              />
              <CheckRow
                label="AI service"
                icon={<Sparkles className="h-4 w-4" />}
                state={
                  !health.aiService.configured
                    ? "skipped"
                    : health.aiService.ok
                      ? "ok"
                      : "down"
                }
                latencyMs={health.aiService.latencyMs}
                error={health.aiService.error}
                meta={
                  health.aiService.configured && health.aiService.url
                    ? `${health.aiService.url}/health`
                    : "AI_SERVICE_URL not set — probe skipped"
                }
                extraMeta={
                  health.aiService.configured && health.aiService.info
                    ? <AiServiceInfoMeta info={health.aiService.info} />
                    : undefined
                }
                testId="check-ai-service"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Recent 5xx volume on this replica over the last 5/15 minutes. */}
      <Card data-testid="card-recent-errors">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-muted-foreground" />
            Recent server errors
          </CardTitle>
          <CardDescription>
            5xx responses served by this replica over the last{" "}
            {recentErrors ? formatWindowLabel(recentErrors.windowShortMs) : "5m"}{" "}
            and{" "}
            {recentErrors ? formatWindowLabel(recentErrors.windowLongMs) : "15m"}.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          {recentErrorsQuery.isLoading && (
            <div className="text-muted-foreground" data-testid="text-recent-errors-loading">
              Loading recent error counts…
            </div>
          )}
          {recentErrorsQuery.isError && (
            <div className="text-destructive text-sm" data-testid="text-recent-errors-error">
              Failed to load recent errors: {(recentErrorsQuery.error as Error).message}
            </div>
          )}
          {recentErrors && (
            <div className="space-y-3" data-testid="recent-errors-body">
              <RecentErrorsSparkline
                buckets={
                  Array.isArray(recentErrors.perMinuteBuckets)
                    ? recentErrors.perMinuteBuckets
                    : new Array(15).fill(0)
                }
                bucketSizeMs={
                  typeof recentErrors.bucketSizeMs === "number" && recentErrors.bucketSizeMs > 0
                    ? recentErrors.bucketSizeMs
                    : 60_000
                }
                exceeded={isErrorBudgetExceeded}
              />
              <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
                <div data-testid="recent-errors-short">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">
                    Last {formatWindowLabel(recentErrors.windowShortMs)}
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <span
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-last-5m-count"
                    >
                      {recentErrors.last5mCount}
                    </span>
                    {isErrorBudgetExceeded ? (
                      <Badge
                        variant="destructive"
                        className="inline-flex items-center gap-1"
                        data-testid="badge-recent-errors-status"
                      >
                        <AlertTriangle className="h-3 w-3" /> At/above threshold
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="text-muted-foreground inline-flex items-center gap-1"
                        data-testid="badge-recent-errors-status"
                      >
                        <CheckCircle2 className="h-3 w-3" /> Within threshold
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    Threshold:{" "}
                    <span className="tabular-nums" data-testid="text-alert-threshold">
                      {recentErrors.alertThreshold}
                    </span>{" "}
                    in {formatWindowLabel(recentErrors.windowShortMs)}
                  </div>
                </div>
                <div data-testid="recent-errors-long">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">
                    Last {formatWindowLabel(recentErrors.windowLongMs)}
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <span
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-last-15m-count"
                    >
                      {recentErrors.last15mCount}
                    </span>
                  </div>
                </div>
              </div>
              {recentErrors.observedSinceMs < recentErrors.windowLongMs && (
                <div
                  className="text-xs text-muted-foreground"
                  data-testid="text-recent-errors-warmup"
                >
                  This replica has only been observing for{" "}
                  {formatObservedFor(recentErrors.observedSinceMs)} —
                  counts cover process uptime so far, not a full
                  {" "}{formatWindowLabel(recentErrors.windowLongMs)} window.
                </div>
              )}
              {recentErrors.capacityReached && (
                <div
                  className="text-xs text-muted-foreground"
                  data-testid="text-recent-errors-capped"
                >
                  In-memory buffer reached capacity — the count is a
                  lower bound. A sustained burst of errors has
                  pushed older samples out.
                </div>
              )}
              {/* Task #662 — per-route breakdown so the first triage
                  question ("which routes?") is answered without an
                  extra log dive. Only renders when at least one
                  bucketised 5xx exists; the small "0" cases that
                  come from errors thrown before a route matched
                  simply show no breakdown. */}
              {recentErrors.topRoutesLong.length > 0 && (
                <div
                  className="space-y-1 pt-2 border-t border-border"
                  data-testid="recent-errors-top-routes"
                >
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">
                    Top offending routes (last {formatWindowLabel(recentErrors.windowLongMs)})
                  </div>
                  <ul className="space-y-1" data-testid="list-top-routes">
                    {recentErrors.topRoutesLong.map((bucket) => (
                      <li
                        key={bucket.route}
                        className="flex items-center justify-between gap-3 text-sm"
                        data-testid={`top-route-${bucket.route}`}
                      >
                        <span className="font-mono text-xs truncate" title={bucket.route}>
                          {bucket.route}
                        </span>
                        <span
                          className="tabular-nums text-xs font-medium text-foreground shrink-0"
                          data-testid={`top-route-count-${bucket.route}`}
                        >
                          {bucket.count}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {recentErrors.routeCapacityReached && (
                    <div
                      className="text-xs text-muted-foreground"
                      data-testid="text-route-capacity-reached"
                    >
                      Per-route map hit its size cap — some offending
                      routes may be missing from this list. The total
                      counts above are unaffected.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Task #706 — rolling sweeper-share chart for shared-view
          editor-presence releases. The endpoint exposes lifetime
          totals; this card snapshots them on the page's poll interval
          and renders the per-interval share so admins can spot a slow
          regression in the SSE-close fast path without parsing logs. */}
      <Card data-testid="card-presence-release">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Activity className="h-4 w-4 text-muted-foreground" />
            Editor-presence release paths
          </CardTitle>
          <CardDescription>
            Share of shared-view editor-presence rows cleared by the
            12-second TTL safety-net sweeper instead of the SSE-close
            fast path. Healthy operation keeps this well under{" "}
            {Math.round(PRESENCE_SWEEPER_SHARE_CANARY * 100)}%;
            sustained higher values mean the fast path has regressed
            and the "X is editing" badge will start feeling sluggish.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          {presenceReleaseQuery.isLoading && (
            <div
              className="text-muted-foreground"
              data-testid="text-presence-release-loading"
            >
              Loading presence release counters…
            </div>
          )}
          {presenceReleaseQuery.isError && (
            <div
              className="text-destructive text-sm"
              data-testid="text-presence-release-error"
            >
              Failed to load presence release counters:{" "}
              {(presenceReleaseQuery.error as Error).message}
            </div>
          )}
          {presenceReleaseQuery.data && (
            <div className="space-y-3" data-testid="presence-release-body">
              {presenceCanaryTripped && (
                <div
                  className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
                  role="alert"
                  data-testid="banner-presence-canary"
                >
                  <AlertTriangle
                    className="h-4 w-4 mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <div className="text-xs">
                    Rolling sweeper share is{" "}
                    <span
                      className="tabular-nums font-semibold"
                      data-testid="text-presence-canary-share"
                    >
                      {(presenceRollingShare! * 100).toFixed(1)}%
                    </span>
                    , above the{" "}
                    {Math.round(PRESENCE_SWEEPER_SHARE_CANARY * 100)}%
                    canary. The SSE-close fast path is likely
                    regressing — peer admins will see the "X is
                    editing" badge clear ~12s late.
                  </div>
                </div>
              )}
              <PresenceReleaseSparkline
                points={presenceIntervalShares}
                exceeded={presenceCanaryTripped}
                threshold={PRESENCE_SWEEPER_SHARE_CANARY}
              />
              <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
                <div data-testid="presence-rolling-share">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">
                    Rolling sweeper share
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <span
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-presence-rolling-share"
                    >
                      {presenceRollingShare === null
                        ? "—"
                        : `${(presenceRollingShare * 100).toFixed(1)}%`}
                    </span>
                    {presenceCanaryTripped ? (
                      <Badge
                        variant="destructive"
                        className="inline-flex items-center gap-1"
                        data-testid="badge-presence-share-status"
                      >
                        <AlertTriangle className="h-3 w-3" /> Above canary
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="text-muted-foreground inline-flex items-center gap-1"
                        data-testid="badge-presence-share-status"
                      >
                        <CheckCircle2 className="h-3 w-3" /> Healthy
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    Canary:{" "}
                    <span
                      className="tabular-nums"
                      data-testid="text-presence-canary-threshold"
                    >
                      {Math.round(PRESENCE_SWEEPER_SHARE_CANARY * 100)}%
                    </span>{" "}
                    over a rolling window
                  </div>
                </div>
                <div data-testid="presence-fast-path">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">
                    Fast path (lifetime)
                  </div>
                  <div
                    className="text-2xl font-semibold tabular-nums mt-1"
                    data-testid="text-presence-fast-path"
                  >
                    {presenceReleaseQuery.data.fastPath.toLocaleString()}
                  </div>
                </div>
                <div data-testid="presence-ttl-sweep">
                  <div className="text-xs uppercase tracking-wide text-muted-foreground">
                    TTL sweeper (lifetime)
                  </div>
                  <div
                    className="text-2xl font-semibold tabular-nums mt-1"
                    data-testid="text-presence-ttl-sweep"
                  >
                    {presenceReleaseQuery.data.ttlSweep.toLocaleString()}
                  </div>
                </div>
              </div>
              {presenceHistory.length < 2 && (
                <div
                  className="text-xs text-muted-foreground"
                  data-testid="text-presence-warmup"
                >
                  Building rolling window — the chart needs at least
                  two polls (~30s apart) before a per-interval share
                  can be drawn. The number above is the lifetime
                  share from the most recent snapshot.
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Footnote */}
      <p
        className="text-xs text-muted-foreground flex items-center gap-1.5"
        data-testid="text-replica-footnote"
      >
        <Cpu className="h-3 w-3" />
        These signals reflect the single API replica that served this page.
        Other replicas in a multi-replica deployment may report different
        uptime, version, or dependency status.
      </p>
    </div>
  );
}

// Task #661 — tiny inline sparkline of per-minute 5xx counts so an
// admin watching the System Status card during an incident can tell
// at a glance whether errors are rising, holding steady, or
// recovering. Renders with raw SVG (mirrors the LateTrendSparkline
// pattern used elsewhere) to avoid pulling Recharts into this
// admin-only page just for a 15-point line. Buckets are oldest →
// newest; the rightmost dot is the in-progress current minute.
function RecentErrorsSparkline({
  buckets,
  bucketSizeMs,
  exceeded,
}: {
  buckets: number[];
  bucketSizeMs: number;
  exceeded: boolean;
}) {
  const total = buckets.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...buckets);
  const W = 180;
  const H = 28;
  const n = buckets.length;
  const stepX = n > 1 ? W / (n - 1) : W;
  const minutes = Math.max(1, Math.round(bucketSizeMs / 60_000) * n);
  const points = buckets
    .map((v, i) => {
      const x = i * stepX;
      const y = H - (v / max) * H;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const colorClass = exceeded ? "text-destructive" : "text-muted-foreground";
  return (
    <div
      className="flex items-center gap-3"
      data-testid="recent-errors-sparkline"
    >
      <span className="text-xs uppercase tracking-wide text-muted-foreground">
        Last {minutes}m
      </span>
      {total === 0 ? (
        <span
          className="text-xs text-muted-foreground"
          data-testid="text-recent-errors-sparkline-empty"
        >
          No 5xx in this window.
        </span>
      ) : (
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`5xx errors per minute over the last ${minutes} minutes; ${total} total.`}
          data-testid="svg-recent-errors-sparkline"
          className={`overflow-visible ${colorClass}`}
        >
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            points={points}
          />
          {buckets.map((v, i) => {
            const x = i * stepX;
            const y = H - (v / max) * H;
            return (
              <circle
                key={i}
                cx={x}
                cy={y}
                r={v > 0 ? 2 : 1.2}
                fill="currentColor"
                opacity={v > 0 ? 1 : 0.4}
                data-testid={`dot-recent-errors-sparkline-${i}`}
                data-bucket-count={v}
              >
                <title>
                  {(n - 1 - i) === 0
                    ? "Current minute"
                    : `${n - 1 - i} min ago`}
                  : {v} 5xx
                </title>
              </circle>
            );
          })}
        </svg>
      )}
    </div>
  );
}

// Task #706 — sparkline of per-interval sweeper-share % over the
// rolling window built up by polling the presence-release-stats
// endpoint. Each point is the share computed from one inter-poll
// delta (so a point exists only once we've seen two snapshots).
// Same raw-SVG approach as RecentErrorsSparkline above — avoids
// pulling Recharts into this admin-only card for what is at most
// PRESENCE_HISTORY_CAP - 1 points. The reference line at the canary
// threshold lets admins eyeball "are we trending toward 5%?" without
// needing to compare numbers point-by-point.
function PresenceReleaseSparkline({
  points,
  exceeded,
  threshold,
}: {
  points: { share: number; releases: number; takenAt: number }[];
  exceeded: boolean;
  threshold: number;
}) {
  const W = 240;
  const H = 40;
  // Anchor the y-axis at max(observed peak, 2× threshold) so the
  // threshold line never sits at the very top of the chart even on a
  // day where every interval was 0%. Capped at 1.0 because the share
  // is a fraction.
  const peak = points.reduce((m, p) => Math.max(m, p.share), 0);
  const yMax = Math.min(1, Math.max(peak, threshold * 2));
  const n = points.length;
  if (n === 0) {
    return (
      <div
        className="text-xs text-muted-foreground"
        data-testid="text-presence-sparkline-empty"
      >
        Waiting for the next poll to draw the rolling chart…
      </div>
    );
  }
  const stepX = n > 1 ? W / (n - 1) : W;
  const toY = (share: number) =>
    H - Math.min(1, share / (yMax || 1)) * (H - 2);
  const polyPoints = points
    .map((p, i) => {
      const x = n > 1 ? i * stepX : W / 2;
      const y = toY(p.share);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const colorClass = exceeded ? "text-destructive" : "text-emerald-600 dark:text-emerald-400";
  const thresholdY = toY(threshold);
  return (
    <div
      className="flex items-center gap-3"
      data-testid="presence-release-sparkline"
    >
      <span className="text-xs uppercase tracking-wide text-muted-foreground">
        Sweeper share
      </span>
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Per-interval sweeper share over the last ${n} sample${n === 1 ? "" : "s"}; peak ${(peak * 100).toFixed(1)}%.`}
        data-testid="svg-presence-release-sparkline"
        className={`overflow-visible ${colorClass}`}
      >
        {/* Canary reference line. Dashed amber so it visually sits
            "behind" the data line and doesn't compete with it for
            attention when the chart is healthy. */}
        <line
          x1={0}
          x2={W}
          y1={thresholdY}
          y2={thresholdY}
          stroke="currentColor"
          strokeWidth={0.75}
          strokeDasharray="3 3"
          className="text-amber-500/70"
          data-testid="line-presence-canary-threshold"
        />
        {n > 1 && (
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            points={polyPoints}
          />
        )}
        {points.map((p, i) => {
          const x = n > 1 ? i * stepX : W / 2;
          const y = toY(p.share);
          return (
            <circle
              key={i}
              cx={x}
              cy={y}
              r={p.releases > 0 ? 2 : 1.2}
              fill="currentColor"
              opacity={p.releases > 0 ? 1 : 0.4}
              data-testid={`dot-presence-sparkline-${i}`}
              data-share={p.share.toFixed(4)}
              data-releases={p.releases}
            >
              <title>
                {p.releases === 0
                  ? "No releases in this interval"
                  : `${(p.share * 100).toFixed(1)}% sweeper share (${p.releases} release${p.releases === 1 ? "" : "s"})`}
              </title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}

function InfoRow({
  label,
  children,
  testId,
}: {
  label: string;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3" data-testid={testId}>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground shrink-0">
        {label}
      </dt>
      <dd className="text-right min-w-0">{children}</dd>
    </div>
  );
}
