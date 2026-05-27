import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { rbacFetch } from "./rbac-api";
import { Download, RefreshCw } from "lucide-react";

interface Log {
  id: number;
  userId: number | null;
  userName: string | null;
  roleIds: number[] | null;
  moduleKey: string | null;
  screenKey: string | null;
  tabKey: string | null;
  actionKey: string | null;
  result: "allowed" | "denied";
  denyReason: string | null;
  ipAddress: string | null;
  apiEndpoint: string | null;
  httpMethod: string | null;
  checkedAt: string;
}

type Preset = {
  id: string;
  label: string;
  moduleKey?: string;
  actionKey?: string;
  description: string;
};

const PRESETS: Preset[] = [
  {
    id: "all",
    label: "All entries",
    description: "Recent permission decisions and admin actions",
  },
  {
    id: "crm-health-recompute",
    label: "Bulk health-score recomputes",
    moduleKey: "crm_health",
    actionKey: "recompute_all",
    description:
      "Every manual click and scheduled run of the CRM bulk health-score recompute. Useful when investigating an unexpected AI-bill spike.",
  },
];

// Parses the compact summary the bulk-recompute audit writer stores in
// `denyReason`, e.g. "[manual] ok=12 failed=1 total=13",
// "[scheduler] rate_limited", "[manual] error=AI down".
type RecomputeSource = "manual" | "scheduler" | "unknown";
type RecomputeOutcome = "ok" | "rate_limited" | "error" | "unknown";
interface ParsedRecompute {
  source: RecomputeSource;
  outcome: RecomputeOutcome;
  ok: number | null;
  failed: number | null;
  total: number | null;
  errorMessage: string | null;
}

function parseRecomputeSummary(reason: string | null, result: Log["result"]): ParsedRecompute {
  const out: ParsedRecompute = {
    source: "unknown",
    outcome: "unknown",
    ok: null,
    failed: null,
    total: null,
    errorMessage: null,
  };
  if (!reason) {
    out.outcome = result === "allowed" ? "ok" : "unknown";
    return out;
  }
  const sourceMatch = reason.match(/^\[(manual|scheduler)\]\s*/);
  let body = reason;
  if (sourceMatch) {
    out.source = sourceMatch[1] as RecomputeSource;
    body = reason.slice(sourceMatch[0].length);
  }
  if (body.startsWith("rate_limited")) {
    out.outcome = "rate_limited";
    return out;
  }
  if (body.startsWith("error=")) {
    out.outcome = "error";
    out.errorMessage = body.slice("error=".length).trim() || null;
    return out;
  }
  // ok=N failed=N total=N
  const ok = body.match(/ok=(\d+)/);
  const failed = body.match(/failed=(\d+)/);
  const total = body.match(/total=(\d+)/);
  if (ok || failed || total) {
    out.outcome = "ok";
    out.ok = ok ? Number(ok[1]) : null;
    out.failed = failed ? Number(failed[1]) : null;
    out.total = total ? Number(total[1]) : null;
    return out;
  }
  out.outcome = result === "allowed" ? "ok" : "unknown";
  return out;
}

function SourceBadge({ source }: { source: RecomputeSource }) {
  if (source === "manual") return <Badge variant="outline" data-testid="badge-source-manual">Manual</Badge>;
  if (source === "scheduler") return <Badge variant="secondary" data-testid="badge-source-scheduler">Scheduled</Badge>;
  return <Badge variant="outline">—</Badge>;
}

function OutcomeBadge({ outcome }: { outcome: RecomputeOutcome }) {
  if (outcome === "ok") return <Badge className="bg-green-600" data-testid="badge-outcome-ok">OK</Badge>;
  if (outcome === "rate_limited")
    return <Badge variant="destructive" data-testid="badge-outcome-rate-limited">Rate-limited</Badge>;
  if (outcome === "error") return <Badge variant="destructive" data-testid="badge-outcome-error">Error</Badge>;
  return <Badge variant="outline">—</Badge>;
}

// Convert a `datetime-local` input value ("YYYY-MM-DDTHH:mm") to an ISO
// string in the user's local timezone, or "" if blank.
function localInputToIso(v: string): string {
  if (!v) return "";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

// Convert an ISO timestamp back to the "YYYY-MM-DDTHH:mm" shape that
// the <input type="datetime-local"> control expects.
function isoToLocalInput(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function RbacAudit() {
  const { toast } = useToast();
  const search = useSearch();
  const [, setLocation] = useLocation();
  const [logs, setLogs] = useState<Log[]>([]);
  const [loading, setLoading] = useState(true);

  const initial = useMemo(() => {
    const sp = new URLSearchParams(search);
    return {
      presetId: sp.get("preset") || "all",
      from: sp.get("from") || "",
      to: sp.get("to") || "",
    };
  }, []); // read once on mount; subsequent changes flow from local state

  const [presetId, setPresetId] = useState<string>(initial.presetId);
  // Date inputs hold values in the user's local timezone; the ISO form is
  // computed only when we hit the server or write the URL.
  const [fromLocal, setFromLocal] = useState<string>(isoToLocalInput(initial.from));
  const [toLocal, setToLocal] = useState<string>(isoToLocalInput(initial.to));

  const preset = PRESETS.find(p => p.id === presetId) ?? PRESETS[0];

  const load = useCallback(async (p: Preset, fromIso: string, toIso: string) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: "300" });
      if (p.moduleKey) qs.set("moduleKey", p.moduleKey);
      if (p.actionKey) qs.set("actionKey", p.actionKey);
      if (fromIso) qs.set("from", fromIso);
      if (toIso) qs.set("to", toIso);
      const r = await rbacFetch<{ logs: Log[] }>(`/admin/rbac/audit-logs?${qs.toString()}`);
      setLogs(r.logs);
    } catch (e: any) {
      toast({ title: "Load failed", description: e.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  // Sync the URL whenever the filter (preset + date range) changes so the
  // view is shareable. Uses replaceState to avoid polluting browser history.
  useEffect(() => {
    const fromIso = localInputToIso(fromLocal);
    const toIso = localInputToIso(toLocal);
    const sp = new URLSearchParams();
    if (presetId && presetId !== "all") sp.set("preset", presetId);
    if (fromIso) sp.set("from", fromIso);
    if (toIso) sp.set("to", toIso);
    const qs = sp.toString();
    const next = qs ? `?${qs}` : "";
    if (next !== (search ? `?${search}` : "")) {
      setLocation(next, { replace: true });
    }
    load(preset, fromIso, toIso);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetId, fromLocal, toLocal]);

  const clearDates = () => {
    setFromLocal("");
    setToLocal("");
  };

  const refresh = () =>
    load(preset, localInputToIso(fromLocal), localInputToIso(toLocal));

  const isRecomputeView = preset.id === "crm-health-recompute";

  const parsedRows = useMemo(
    () => (isRecomputeView ? logs.map(l => ({ log: l, parsed: parseRecomputeSummary(l.denyReason, l.result) })) : []),
    [logs, isRecomputeView],
  );

  const downloadRecomputeCsv = () => {
    if (!isRecomputeView || parsedRows.length === 0) return;
    const header = ["Time", "Actor", "Source", "Outcome", "ok", "failed", "total", "Details"];
    const escape = (v: unknown) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = parsedRows.map(({ log: l, parsed }) => {
      const details =
        parsed.outcome === "error" && parsed.errorMessage
          ? parsed.errorMessage
          : parsed.outcome === "rate_limited"
            ? "Bounced by the per-org cooldown"
            : "";
      return [
        new Date(l.checkedAt).toISOString(),
        l.userName || (l.userId ?? ""),
        parsed.source,
        parsed.outcome,
        parsed.ok ?? "",
        parsed.failed ?? "",
        parsed.total ?? "",
        details,
      ]
        .map(escape)
        .join(",");
    });
    const csv = [header.join(","), ...rows].join("\n");
    const times = parsedRows.map(r => new Date(r.log.checkedAt).getTime()).filter(t => !Number.isNaN(t));
    const toDateStr = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const rangeLabel =
      times.length > 0
        ? `${toDateStr(Math.min(...times))}_to_${toDateStr(Math.max(...times))}`
        : toDateStr(Date.now());
    const filename = `recompute-history_${rangeLabel}.csv`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="container mx-auto p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">RBAC — Audit Log</h1>
          <p className="text-sm text-muted-foreground">{preset.description}</p>
        </div>
        <div className="flex items-center gap-2">
          {isRecomputeView && (
            <Button
              onClick={downloadRecomputeCsv}
              variant="outline"
              disabled={loading || parsedRows.length === 0}
              data-testid="button-download-recompute-csv"
            >
              <Download className="h-4 w-4 mr-2" />Download CSV
            </Button>
          )}
          <Button onClick={refresh} variant="outline" data-testid="button-refresh-audit">
            <RefreshCw className="h-4 w-4 mr-2" />Refresh
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3" aria-label="Date range filter">
        <div className="flex flex-col gap-1">
          <Label htmlFor="audit-from" className="text-xs">From</Label>
          <Input
            id="audit-from"
            type="datetime-local"
            value={fromLocal}
            onChange={e => setFromLocal(e.target.value)}
            className="h-9 w-[14rem]"
            data-testid="input-audit-from"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="audit-to" className="text-xs">To</Label>
          <Input
            id="audit-to"
            type="datetime-local"
            value={toLocal}
            onChange={e => setToLocal(e.target.value)}
            className="h-9 w-[14rem]"
            data-testid="input-audit-to"
          />
        </div>
        {(fromLocal || toLocal) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={clearDates}
            data-testid="button-clear-dates"
          >
            Clear dates
          </Button>
        )}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Audit log filter presets">
        {PRESETS.map(p => (
          <Button
            key={p.id}
            size="sm"
            variant={p.id === presetId ? "default" : "outline"}
            onClick={() => setPresetId(p.id)}
            data-testid={`filter-preset-${p.id}`}
            aria-pressed={p.id === presetId}
          >
            {p.label}
          </Button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Last {logs.length} entries</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {loading ? (
            <div>Loading...</div>
          ) : logs.length === 0 ? (
            <div className="py-8 text-center text-muted-foreground" data-testid="text-audit-empty">
              {isRecomputeView
                ? "No bulk health-score recomputes recorded yet. Manual clicks and scheduled runs will appear here."
                : "No audit entries yet. Sensitive actions and denied checks are recorded here."}
            </div>
          ) : isRecomputeView ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Actor</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead>ok / failed / total</TableHead>
                  <TableHead>Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {parsedRows.map(({ log: l, parsed }) => (
                  <TableRow key={l.id} data-testid={`row-recompute-${l.id}`}>
                    <TableCell className="text-xs whitespace-nowrap">
                      {new Date(l.checkedAt).toLocaleString()}
                    </TableCell>
                    <TableCell className="text-xs">
                      {l.userName || (l.userId ?? "—")}
                    </TableCell>
                    <TableCell><SourceBadge source={parsed.source} /></TableCell>
                    <TableCell><OutcomeBadge outcome={parsed.outcome} /></TableCell>
                    <TableCell className="font-mono text-xs whitespace-nowrap">
                      {parsed.outcome === "ok" && parsed.total !== null
                        ? `${parsed.ok ?? 0} / ${parsed.failed ?? 0} / ${parsed.total}`
                        : "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-md truncate">
                      {parsed.outcome === "error" && parsed.errorMessage
                        ? parsed.errorMessage
                        : parsed.outcome === "rate_limited"
                          ? "Bounced by the per-org cooldown"
                          : ""}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Module</TableHead>
                  <TableHead>Screen / Tab</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead>Endpoint</TableHead>
                  <TableHead>IP</TableHead>
                  <TableHead>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.map(l => (
                  <TableRow key={l.id} data-testid={`row-audit-${l.id}`}>
                    <TableCell className="text-xs whitespace-nowrap">{new Date(l.checkedAt).toLocaleString()}</TableCell>
                    <TableCell className="text-xs">{l.userName || (l.userId ?? "—")}</TableCell>
                    <TableCell className="font-mono text-xs">{l.moduleKey || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{[l.screenKey, l.tabKey].filter(Boolean).join(" / ") || "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{l.actionKey || "—"}</TableCell>
                    <TableCell>
                      {l.result === "allowed"
                        ? <Badge className="bg-green-600">ALLOW</Badge>
                        : <Badge variant="destructive">DENY</Badge>}
                    </TableCell>
                    <TableCell className="text-xs font-mono">{l.httpMethod ? `${l.httpMethod} ` : ""}{l.apiEndpoint || "—"}</TableCell>
                    <TableCell className="text-xs">{l.ipAddress || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground max-w-xs truncate">{l.denyReason || ""}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
