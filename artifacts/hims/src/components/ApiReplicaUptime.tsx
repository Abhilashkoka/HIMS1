import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock } from "lucide-react";
import { authFetch } from "@/lib/authFetch";

const API = import.meta.env.VITE_API_URL || "/api";

interface UptimePayload {
  processUptimeMs: number;
  startedAt: string;
  replicaId: string | null;
}

async function fetchUptime(): Promise<UptimePayload> {
  const res = await authFetch(`${API}/public-api/system/uptime`);
  if (!res.ok) {
    throw new Error(`Request failed (${res.status})`);
  }
  return res.json() as Promise<UptimePayload>;
}

// Formats ms into "Ns ago", "N minute(s) ago", etc. Mirrors the
// formatter the Webhooks page uses for its retention badge so the two
// indicators read identically when both are on screen at once.
function formatRelative(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
  const d = Math.floor(hr / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

export interface ApiReplicaUptimeProps {
  // Skip mounting the query (and the badge) when the caller knows the
  // viewer isn't an admin. The dedicated /public-api/system/uptime
  // endpoint is admin-gated server-side, but disabling the query here
  // avoids a guaranteed 401/403 round-trip on every staff page load.
  enabled?: boolean;
  className?: string;
}

/**
 * Task #493 — shared "API replica started X ago" badge. Mounted in the
 * admin layout chrome so the signal is visible from every admin
 * screen (not just the Webhooks page where it shipped originally as
 * Task #425). Fetches a tiny dedicated endpoint that returns just
 * `{ processUptimeMs, startedAt, replicaId? }` so the badge doesn't
 * pull in the heavier retention-stats payload.
 *
 * The tooltip explicitly calls out that this is the SINGLE replica
 * that handled the latest request — admins triaging an incident
 * shouldn't read this as "the cluster has been up X" when other
 * replicas may have restarted independently.
 */
export function ApiReplicaUptime({ enabled = true, className }: ApiReplicaUptimeProps) {
  const query = useQuery<UptimePayload>({
    queryKey: ["public-api-system-uptime"],
    queryFn: fetchUptime,
    // Keep the badge fresh enough to spot a recent restart without
    // hammering the endpoint. 60s mirrors the cadence WebhookSubscriptions
    // uses for its retention query (the original source of this badge).
    refetchInterval: 60_000,
    // Avoid spamming the endpoint when several admin chrome surfaces
    // happen to mount at once (e.g. quick navigation between pages).
    staleTime: 30_000,
    // Endpoint is best-effort; if it fails (auth lapse, transient
    // network), simply hide the badge rather than blocking the page
    // chrome. Don't retry aggressively for the same reason.
    retry: 1,
    enabled,
  });

  const relative = useMemo(() => {
    const ms = query.data?.processUptimeMs;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
    return formatRelative(ms);
  }, [query.data?.processUptimeMs, query.dataUpdatedAt]);

  // Absolute "started at" wall-clock string for the hover tooltip.
  // Prefer the server-supplied `startedAt` over recomputing from
  // `Date.now() - processUptimeMs` so the tooltip stays stable
  // between the 60s refetches (and so a small client/server clock
  // skew doesn't drift the visible value).
  const startedAtLocal = useMemo(() => {
    const iso = query.data?.startedAt;
    if (!iso) return null;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toLocaleString();
  }, [query.data?.startedAt, query.dataUpdatedAt]);

  if (!enabled || !relative) return null;

  const replicaSuffix = query.data?.replicaId
    ? ` (replica ${query.data.replicaId})`
    : "";
  const tooltip =
    `API replica started ${startedAtLocal ?? "(unknown)"}${replicaSuffix}` +
    ". This is the uptime of the single API replica that handled" +
    " your latest request, not the cluster as a whole — other" +
    " replicas may have been up for longer or shorter.";

  return (
    <span
      className={
        "shrink-0 inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-1 text-xs font-medium text-muted-foreground whitespace-nowrap" +
        (className ? ` ${className}` : "")
      }
      data-testid="badge-api-replica-uptime"
      title={tooltip}
      aria-label={`API replica started ${relative}${replicaSuffix}`}
    >
      <Clock className="h-3 w-3" aria-hidden="true" />
      <span className="text-muted-foreground hidden sm:inline">API replica started</span>
      <span className="text-muted-foreground sm:hidden">API up</span>
      <span
        className="font-semibold text-foreground tabular-nums"
        data-testid="text-api-replica-uptime"
      >
        {relative}
      </span>
      {query.data?.replicaId ? (
        <span
          className="text-muted-foreground hidden md:inline"
          data-testid="text-api-replica-id"
        >
          · {query.data.replicaId}
        </span>
      ) : null}
    </span>
  );
}

export default ApiReplicaUptime;
