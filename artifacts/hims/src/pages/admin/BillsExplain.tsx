import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Activity, ChevronLeft, Database, Play, AlertTriangle, CheckCircle2, XCircle, Clock, Layers, Pin, PinOff, ArrowDown, ArrowUp, Minus } from "lucide-react";
import { Link } from "wouter";

const API = import.meta.env.VITE_API_URL || "/api";

interface Branch { id: number; name: string }

interface ExplainSummary {
  topNodeType: string | null;
  indexesUsed: string[];
  totalRows: number | null;
  planningTimeMs: number | null;
  executionTimeMs: number | null;
  usesBillsDateRangeIndex: boolean;
}

interface ExplainResponse {
  orgId: number;
  branchId: number | null;
  filters: {
    from: string | null;
    to: string | null;
    category: string | null;
    cancelled: boolean;
    limit: number;
  };
  summary: ExplainSummary;
  plan: unknown;
}

// Built-in cancellation categories from the server (BUILTIN_CANCELLATION_CATEGORIES
// in artifacts/api-server/src/services/public-api/domain-events.ts). Kept inline
// so this page doesn't have to make a second round-trip just to populate the
// dropdown — the server still validates the value, and unknown choices come
// back as a 400 with the canonical allow-list which we surface in the error.
const BUILTIN_CATEGORIES = [
  "duplicate",
  "appointment_cancelled",
  "patient_request",
  "other",
] as const;

// localStorage helpers + persistence keys for the filter inputs. Same
// admin quality-of-life win as the Webhooks deliveries log (DEL_*_KEY in
// WebhookSubscriptions.tsx): keep the From / To / Branch / Category / Row
// limit choices across reloads so operators triaging the same partner
// repeatedly don't have to re-enter them.
function readLS(key: string): string | null {
  if (typeof window === "undefined") return null;
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeLS(key: string, value: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (value == null || value === "") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch { /* quota / disabled storage — fall back to in-memory only */ }
}

const LS_FROM_KEY = "hims.billsExplain.from";
const LS_TO_KEY = "hims.billsExplain.to";
const LS_BRANCH_KEY = "hims.billsExplain.branch";
const LS_CATEGORY_KEY = "hims.billsExplain.category";
const LS_LIMIT_KEY = "hims.billsExplain.limit";

const DEFAULT_LIMIT = "50";
const fmtDate = (d: Date) => d.toISOString().slice(0, 10);
// Default to "last 30 days" so admins clicking "Run plan" on first load
// get a representative window without having to fill in dates. Computed
// fresh on each call so the Reset button always snaps back to today.
function defaultFrom(): string {
  return fmtDate(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
}
function defaultTo(): string {
  return fmtDate(new Date());
}

async function jsonFetch<T>(url: string): Promise<T> {
  const res = await authFetch(`${API}${url}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

function formatMs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1) return `${ms.toFixed(3)} ms`;
  if (ms < 1000) return `${ms.toFixed(2)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

// Renders the delta between a current timing value and a pinned baseline.
// Lower is better for query timings, so a decrease is shown green and an
// increase red. Returns null when either side is missing so we don't imply
// a comparison we can't actually make.
function TimeDelta({
  valueMs,
  baselineMs,
  testId,
}: {
  valueMs: number | null;
  baselineMs: number | null;
  testId?: string;
}) {
  if (
    valueMs == null ||
    baselineMs == null ||
    !Number.isFinite(valueMs) ||
    !Number.isFinite(baselineMs)
  ) {
    return null;
  }
  const delta = valueMs - baselineMs;
  if (Math.abs(delta) < 1e-9) {
    return (
      <span
        className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground"
        data-testid={testId}
      >
        <Minus className="h-3 w-3" /> no change
      </span>
    );
  }
  const faster = delta < 0;
  const pct = baselineMs > 0 ? (Math.abs(delta) / baselineMs) * 100 : null;
  return (
    <span
      className={`mt-1 inline-flex items-center gap-1 text-xs font-medium ${
        faster
          ? "text-emerald-600 dark:text-emerald-400"
          : "text-destructive"
      }`}
      data-testid={testId}
    >
      {faster ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />}
      {faster ? "−" : "+"}
      {formatMs(Math.abs(delta))}
      {pct != null ? ` (${faster ? "−" : "+"}${pct.toFixed(0)}%)` : ""}
      {" vs pinned"}
    </span>
  );
}

// Renders the body of a single plan (badge, stat grid, indexes, raw JSON).
// When `baseline` is provided, the planning/execution stats show a delta vs
// the baseline and indexes-used are diff-highlighted: indexes that are new
// relative to the baseline are emerald, indexes that disappeared are shown
// struck-through. Passing `baseline` for the pinned column (with the current
// plan as baseline) lets it flag removed indexes too.
function PlanBody({
  result,
  baseline,
  showDeltas,
  testIdPrefix,
}: {
  result: ExplainResponse;
  baseline: ExplainSummary | null;
  showDeltas: boolean;
  testIdPrefix: string;
}) {
  const [showRawPlan, setShowRawPlan] = useState(false);
  const summary = result.summary;
  const baselineIndexes = baseline?.indexesUsed ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {summary.usesBillsDateRangeIndex ? (
          <Badge
            className="bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800 inline-flex items-center gap-1"
            data-testid={`${testIdPrefix}-badge-uses-date-range-index`}
          >
            <CheckCircle2 className="h-3 w-3" /> Uses bills date-range index
          </Badge>
        ) : (
          <Badge
            variant="destructive"
            className="inline-flex items-center gap-1"
            data-testid={`${testIdPrefix}-badge-uses-date-range-index`}
          >
            <XCircle className="h-3 w-3" /> Date-range index NOT used
          </Badge>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="rounded-md border p-3" data-testid={`${testIdPrefix}-stat-top-node`}>
          <div className="text-xs text-muted-foreground flex items-center gap-1">
            <Layers className="h-3 w-3" /> Top node type
          </div>
          <div className="text-lg font-semibold mt-1">{summary.topNodeType ?? "—"}</div>
        </div>
        <div className="rounded-md border p-3" data-testid={`${testIdPrefix}-stat-planning-time`}>
          <div className="text-xs text-muted-foreground flex items-center gap-1">
            <Clock className="h-3 w-3" /> Planning time
          </div>
          <div className="text-lg font-semibold mt-1">{formatMs(summary.planningTimeMs)}</div>
          {showDeltas ? (
            <TimeDelta
              valueMs={summary.planningTimeMs}
              baselineMs={baseline?.planningTimeMs ?? null}
              testId={`${testIdPrefix}-delta-planning-time`}
            />
          ) : null}
        </div>
        <div className="rounded-md border p-3" data-testid={`${testIdPrefix}-stat-execution-time`}>
          <div className="text-xs text-muted-foreground flex items-center gap-1">
            <Clock className="h-3 w-3" /> Execution time
          </div>
          <div className="text-lg font-semibold mt-1">{formatMs(summary.executionTimeMs)}</div>
          {showDeltas ? (
            <TimeDelta
              valueMs={summary.executionTimeMs}
              baselineMs={baseline?.executionTimeMs ?? null}
              testId={`${testIdPrefix}-delta-execution-time`}
            />
          ) : null}
        </div>
        <div className="rounded-md border p-3" data-testid={`${testIdPrefix}-stat-total-rows`}>
          <div className="text-xs text-muted-foreground">Top-node rows</div>
          <div className="text-lg font-semibold mt-1">
            {summary.totalRows == null ? "—" : summary.totalRows.toLocaleString()}
          </div>
        </div>
      </div>

      <div>
        <div className="text-xs text-muted-foreground mb-1">Indexes used</div>
        {summary.indexesUsed.length === 0 ? (
          <div className="text-sm text-muted-foreground" data-testid={`${testIdPrefix}-text-no-indexes`}>
            None — the planner did not pick up any index for this query.
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5" data-testid={`${testIdPrefix}-list-indexes`}>
            {summary.indexesUsed.map((name) => {
              const isNew = baseline != null && !baselineIndexes.includes(name);
              return (
                <Badge
                  key={name}
                  variant="secondary"
                  className={`font-mono text-xs ${
                    isNew
                      ? "bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800"
                      : ""
                  }`}
                  data-testid={`${testIdPrefix}-chip-index-${name}`}
                >
                  {name}
                  {isNew ? <span className="ml-1">＋</span> : null}
                </Badge>
              );
            })}
          </div>
        )}
        {/* Indexes present in the baseline but missing here (dropped). */}
        {baseline != null
          ? (() => {
              const removed = baselineIndexes.filter(
                (name) => !summary.indexesUsed.includes(name),
              );
              if (removed.length === 0) return null;
              return (
                <div
                  className="flex flex-wrap gap-1.5 mt-1.5"
                  data-testid={`${testIdPrefix}-list-removed-indexes`}
                >
                  {removed.map((name) => (
                    <Badge
                      key={name}
                      variant="outline"
                      className="font-mono text-xs line-through text-muted-foreground"
                      data-testid={`${testIdPrefix}-chip-removed-index-${name}`}
                    >
                      {name}
                      <span className="ml-1 no-underline">−</span>
                    </Badge>
                  ))}
                </div>
              );
            })()
          : null}
      </div>

      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowRawPlan((v) => !v)}
          data-testid={`${testIdPrefix}-button-toggle-raw-plan`}
          aria-expanded={showRawPlan}
        >
          {showRawPlan ? "Hide raw plan JSON" : "Show raw plan JSON"}
        </Button>
        {showRawPlan ? (
          <pre
            className="mt-2 p-3 rounded-md border bg-muted text-xs overflow-x-auto max-h-[480px]"
            data-testid={`${testIdPrefix}-pre-raw-plan`}
          >
            {JSON.stringify(result.plan, null, 2)}
          </pre>
        ) : null}
      </div>
    </div>
  );
}

function PlanScopeDescription({ result }: { result: ExplainResponse }) {
  return (
    <>
      org #{result.orgId}
      {result.branchId != null ? <> · branch #{result.branchId}</> : <> · all branches</>}
      {" "}· limit {result.filters.limit}
    </>
  );
}

export default function BillsExplain() {
  const { user, hasRole } = useAuth();

  // Server-side gate is requireRole("org_admin", "super_admin", "branch_admin").
  // Mirror it here so non-admins land on a clear message rather than an
  // empty form that 403s on submit.
  const isAdmin = hasRole("org_admin", "super_admin", "branch_admin");
  // Branch admins are pinned to their own branch by the server, so the
  // branch picker is only useful for org/super admins.
  const isOrgOrSuperAdmin = hasRole("org_admin", "super_admin");

  const branchesQuery = useQuery<Branch[]>({
    queryKey: ["admin-branches"],
    queryFn: () => jsonFetch<Branch[]>("/admin/branches"),
    enabled: isOrgOrSuperAdmin,
  });

  const branches: Branch[] = useMemo(() => {
    if (isOrgOrSuperAdmin) return branchesQuery.data ?? [];
    if (user?.branchId != null) {
      return [{ id: user.branchId, name: user.branchName ?? `Branch #${user.branchId}` }];
    }
    return [];
  }, [isOrgOrSuperAdmin, branchesQuery.data, user?.branchId, user?.branchName]);

  // Lazy-initialize each filter from localStorage so a returning admin
  // sees their last-used window/scope with no flash of defaults. Values
  // are validated on read so a tampered/legacy entry falls back cleanly.
  const [from, setFrom] = useState<string>(() => readLS(LS_FROM_KEY) ?? defaultFrom());
  const [to, setTo] = useState<string>(() => readLS(LS_TO_KEY) ?? defaultTo());
  const [branchId, setBranchId] = useState<string>(() => {
    const raw = readLS(LS_BRANCH_KEY);
    if (!raw || raw === "any") return "any";
    // Numeric branch id only; if the branch no longer exists the server
    // simply returns no rows, same UX as picking a stale branch.
    return /^\d+$/.test(raw) ? raw : "any";
  });
  const [category, setCategory] = useState<string>(() => {
    const raw = readLS(LS_CATEGORY_KEY);
    return raw && (BUILTIN_CATEGORIES as readonly string[]).includes(raw) ? raw : "any";
  });
  const [limit, setLimit] = useState<string>(() => {
    const raw = readLS(LS_LIMIT_KEY);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n > 0 ? raw! : DEFAULT_LIMIT;
  });
  // Snapshot of a previously-run plan, kept client-side so admins can A/B
  // compare it against the next plan they run (e.g. before/after an index
  // migration, or one branch vs another). The per-column raw-plan toggle now
  // lives inside PlanBody, so there is no top-level showRawPlan state here.
  const [pinned, setPinned] = useState<ExplainResponse | null>(null);

  // Write-through each filter to localStorage on change. Defaults are
  // stored as null (removeItem) so cleared state doesn't pin a stale value.
  useEffect(() => { writeLS(LS_FROM_KEY, from); }, [from]);
  useEffect(() => { writeLS(LS_TO_KEY, to); }, [to]);
  useEffect(() => { writeLS(LS_BRANCH_KEY, branchId === "any" ? null : branchId); }, [branchId]);
  useEffect(() => { writeLS(LS_CATEGORY_KEY, category === "any" ? null : category); }, [category]);
  useEffect(() => { writeLS(LS_LIMIT_KEY, limit === DEFAULT_LIMIT ? null : limit); }, [limit]);

  const resetFilters = () => {
    setFrom(defaultFrom());
    setTo(defaultTo());
    setBranchId("any");
    setCategory("any");
    setLimit(DEFAULT_LIMIT);
  };

  const explain = useMutation<ExplainResponse, Error, void>({
    mutationFn: () => {
      const qs = new URLSearchParams();
      if (from.trim()) qs.set("from", from.trim());
      if (to.trim()) qs.set("to", to.trim());
      if (branchId !== "any") qs.set("branchId", branchId);
      if (category !== "any") qs.set("category", category);
      const lim = Number(limit);
      if (Number.isFinite(lim) && lim > 0) qs.set("limit", String(Math.min(lim, 200)));
      const q = qs.toString();
      return jsonFetch<ExplainResponse>(
        `/public-api/bills/explain${q ? `?${q}` : ""}`,
      );
    },
  });

  if (!isAdmin) {
    return (
      <div className="p-6">
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            You don't have permission to view the bills query plan page.
          </CardContent>
        </Card>
      </div>
    );
  }

  const result = explain.data;
  const summary = result?.summary;

  return (
    <div className="p-4 lg:p-6 space-y-4 max-w-5xl">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <Link
            href="/admin/webhooks"
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-1"
            data-testid="link-back-to-webhooks"
          >
            <ChevronLeft className="h-4 w-4" /> Back to webhooks
          </Link>
          <h1 className="text-xl font-semibold text-foreground flex items-center gap-2">
            <Activity className="h-5 w-5" aria-hidden="true" />
            Bills query plan
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Run <code className="text-xs">EXPLAIN&nbsp;ANALYZE</code> against the canonical
            <code className="text-xs"> /v1/bills?from=&amp;to=</code> partner query for the
            current org. Use this to confirm the date-range index is being used and to
            spot regressions before partners do.
          </p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filters</CardTitle>
          <CardDescription>
            Pick the same window and scope a partner key would. Branch admins are
            automatically pinned to their own branch.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="space-y-1">
              <Label htmlFor="bills-explain-from">From</Label>
              <Input
                id="bills-explain-from"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                data-testid="input-from"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bills-explain-to">To</Label>
              <Input
                id="bills-explain-to"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                data-testid="input-to"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bills-explain-branch">Branch</Label>
              {isOrgOrSuperAdmin ? (
                <Select value={branchId} onValueChange={setBranchId}>
                  <SelectTrigger id="bills-explain-branch" data-testid="select-branch">
                    <SelectValue placeholder="All branches" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">All branches (org-wide)</SelectItem>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id="bills-explain-branch"
                  value={branches[0]?.name ?? "Your branch"}
                  disabled
                  data-testid="input-branch-pinned"
                />
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="bills-explain-category">Cancellation category</Label>
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger id="bills-explain-category" data-testid="select-category">
                  <SelectValue placeholder="Any" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="any">Any (no category filter)</SelectItem>
                  {BUILTIN_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="bills-explain-limit">Row limit</Label>
              <Input
                id="bills-explain-limit"
                type="number"
                min={1}
                max={200}
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                data-testid="input-limit"
              />
            </div>
          </div>
          <div className="mt-4 flex items-center gap-2">
            <Button
              onClick={() => explain.mutate()}
              disabled={explain.isPending}
              data-testid="button-run-explain"
            >
              <Play className="h-4 w-4 mr-1" />
              {explain.isPending ? "Running…" : "Run plan"}
            </Button>
            <Button
              variant="outline"
              onClick={resetFilters}
              data-testid="button-reset-filters"
            >
              Reset filters
            </Button>
            {explain.isError ? (
              <span
                className="inline-flex items-center gap-1 text-sm text-destructive"
                data-testid="text-explain-error"
              >
                <AlertTriangle className="h-4 w-4" /> {explain.error.message}
              </span>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {result && summary ? (
        <div
          className={
            pinned
              ? "grid grid-cols-1 lg:grid-cols-2 gap-4 items-start max-w-none"
              : ""
          }
        >
          {pinned ? (
            <Card data-testid="card-pinned-summary" className="border-primary/40">
              <CardHeader>
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <CardTitle className="text-base flex items-center gap-2">
                      <Pin className="h-4 w-4 text-primary" /> Pinned plan
                    </CardTitle>
                    <CardDescription>
                      <PlanScopeDescription result={pinned} />
                    </CardDescription>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setPinned(null)}
                    data-testid="button-clear-pinned"
                  >
                    <PinOff className="h-4 w-4 mr-1" /> Clear pinned plan
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {/* Baseline column. Pass the current summary so we can flag
                    indexes the current plan dropped relative to this one. */}
                <PlanBody
                  result={pinned}
                  baseline={summary}
                  showDeltas={false}
                  testIdPrefix="pinned"
                />
              </CardContent>
            </Card>
          ) : null}

          <Card data-testid="card-explain-summary">
            <CardHeader>
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Database className="h-4 w-4" />{" "}
                    {pinned ? "Current plan" : "Plan summary"}
                  </CardTitle>
                  <CardDescription>
                    <PlanScopeDescription result={result} />
                  </CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPinned(result)}
                  data-testid="button-pin-plan"
                >
                  <Pin className="h-4 w-4 mr-1" />
                  {pinned ? "Pin this plan" : "Pin plan"}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <PlanBody
                result={result}
                baseline={pinned?.summary ?? null}
                showDeltas={!!pinned}
                testIdPrefix="current"
              />
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
