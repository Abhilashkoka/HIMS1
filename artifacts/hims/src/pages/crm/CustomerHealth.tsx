/**
 * /crm/customer-health — Customer Success dashboard.
 *
 * Two surfaces from Task #557 stitched onto one page:
 *
 *   1. A "My Follow-ups" widget at the top, surfacing the tasks the
 *      daily scheduler has flipped to `overdue` for the current user
 *      (with an optional "due in the next 7 days" toggle).
 *   2. A paginated table of every account that has at least one
 *      `crm_account_health_scores` row, joined to the latest snapshot
 *      and decorated with a trailing sparkline of the last 12
 *      composite-score values.
 *
 * Branch scoping is enforced server-side; the same page renders
 * correctly for HQ admins (sees everything) and branch users (sees
 * their branch's accounts + their own tasks).
 *
 * The page is gated behind the same permission that controls the
 * Account 360 health slot (`crm:crm_accounts:view:health`). Without
 * that permission the page renders an EmptyState rather than a 403 so
 * the surrounding nav stays consistent.
 */
import { useMemo, useState, type SVGProps } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ClipboardList,
  HeartPulse,
  Minus,
  RefreshCw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { usePermission } from "@/hooks/usePermission";
import {
  useCompleteTask,
  useCustomerHealth,
  useMyFollowups,
} from "@/lib/crm/hooks";
import type { CrmCustomerHealthRow, CrmFollowupTask } from "@/lib/crm/api";
import {
  EmptyState,
  ErrorState,
  Loading,
  PageBody,
  PageHeader,
  apiErrorMessage,
  formatDate,
  formatDateTime,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

// Risk filter values mirror the values written by `healthScoreService`.
const RISK_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "any", label: "All risks" },
  { value: "critical", label: "Critical" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

const GRADE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "any", label: "All grades" },
  { value: "A", label: "A" },
  { value: "B", label: "B" },
  { value: "C", label: "C" },
  { value: "D", label: "D" },
  { value: "F", label: "F" },
];

export default function CrmCustomerHealth() {
  const { can } = usePermission();
  const hasPermission = can("crm", "view", "crm_accounts", "health");

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Customer Health"
        description="Track account churn risk and clear today's follow-ups in one place."
      />
      <CrmSubNav />
      <PageBody>
        {!hasPermission ? (
          <EmptyState
            title="Customer health is restricted"
            description="Ask an administrator to grant the CRM customer-health permission to see this page."
          />
        ) : (
          <div className="space-y-6">
            <FollowupsWidget />
            <CustomerHealthTable />
          </div>
        )}
      </PageBody>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Follow-ups widget
// ---------------------------------------------------------------------------

/**
 * Surfaces the scheduler-driven follow-up queue. Defaults to "overdue
 * only"; flipping the toggle includes pending/in-progress tasks that
 * fall due within the next 7 days. The widget refetches on focus so
 * the badge stays fresh after the daily scheduler runs.
 */
function FollowupsWidget() {
  const { toast } = useToast();
  const [includeUpcoming, setIncludeUpcoming] = useState(false);
  const params = useMemo(
    () => ({
      include: (includeUpcoming ? "all" : "overdue") as "all" | "overdue",
      lookaheadDays: 7,
      limit: 25,
    }),
    [includeUpcoming],
  );
  const query = useMyFollowups(params);
  const complete = useCompleteTask({
    onSuccess: () =>
      toast({ title: "Follow-up cleared", description: "Nice — one less thing to chase." }),
    onError: (err) =>
      toast({
        variant: "destructive",
        title: "Couldn't complete that follow-up",
        description: apiErrorMessage(err, "Please try again."),
      }),
  });

  const rows = query.data?.rows ?? [];
  const overdueCount = rows.filter((r) => (r.status ?? "").toLowerCase() === "overdue").length;

  return (
    <Card data-testid="followups-widget">
      <CardHeader className="pb-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardList className="h-4 w-4 text-amber-500" />
              My follow-ups
              {overdueCount > 0 && (
                <Badge
                  className="bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-200"
                  variant="secondary"
                  data-testid="followups-overdue-count"
                >
                  {overdueCount} overdue
                </Badge>
              )}
            </CardTitle>
            <CardDescription>
              Tasks the daily scheduler flipped to <strong>overdue</strong>
              {includeUpcoming ? ", plus anything due in the next 7 days." : "."}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={includeUpcoming ? "secondary" : "outline"}
              size="sm"
              onClick={() => setIncludeUpcoming((v) => !v)}
              data-testid="button-toggle-upcoming"
            >
              {includeUpcoming ? "Hide upcoming" : "Show upcoming"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => query.refetch()}
              data-testid="button-refresh-followups"
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {query.isLoading ? (
          <Loading label="Loading follow-ups…" />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="You're all caught up"
            description={
              includeUpcoming
                ? "No overdue or upcoming tasks assigned to you."
                : "No overdue tasks. Toggle 'Show upcoming' to see what's due in the next week."
            }
          />
        ) : (
          <ul className="divide-y divide-border" data-testid="followups-list">
            {rows.map((task) => (
              <FollowupRow
                key={task.id}
                task={task}
                onComplete={() => complete.mutate({ id: task.id })}
                disabled={complete.isPending}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function FollowupRow({
  task,
  onComplete,
  disabled,
}: {
  task: CrmFollowupTask;
  onComplete: () => void;
  disabled: boolean;
}) {
  const isOverdue = (task.status ?? "").toLowerCase() === "overdue";
  const due = task.dueDate ? new Date(task.dueDate) : null;
  const dueRelative = due ? formatRelativeDue(due) : null;
  const link = followupLink(task);

  return (
    <li
      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid={`followup-row-${task.id}`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {isOverdue ? (
            <Badge
              variant="outline"
              className="gap-1 border-rose-300 bg-rose-50 text-[10px] uppercase tracking-wide text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200"
            >
              <AlertTriangle className="h-3 w-3" />
              Overdue
            </Badge>
          ) : (
            <Badge
              variant="outline"
              className="text-[10px] uppercase tracking-wide text-muted-foreground"
            >
              {task.status ?? "pending"}
            </Badge>
          )}
          {task.priority && (
            <Badge variant="outline" className="text-[10px] uppercase tracking-wide">
              {task.priority}
            </Badge>
          )}
          <p className="truncate text-sm font-medium text-foreground" title={task.taskTitle}>
            {task.taskTitle}
          </p>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {due && (
            <span data-testid={`followup-due-${task.id}`}>
              Due {formatDateTime(task.dueDate)}
              {dueRelative && <span className="ml-1">({dueRelative})</span>}
            </span>
          )}
          {link && (
            <Link
              href={link.href}
              className="inline-flex items-center gap-1 text-primary hover:underline"
              data-testid={`followup-link-${task.id}`}
            >
              {link.label}
              <ArrowUpRight className="h-3 w-3" />
            </Link>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={onComplete}
          disabled={disabled}
          data-testid={`followup-complete-${task.id}`}
        >
          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
          {disabled ? "Saving…" : "Mark done"}
        </Button>
      </div>
    </li>
  );
}

function followupLink(task: CrmFollowupTask): { href: string; label: string } | null {
  if (task.accountId) {
    return {
      href: `/crm/accounts/${task.accountId}`,
      label: task.accountName ?? `Account #${task.accountId}`,
    };
  }
  if (task.dealId) {
    return {
      href: `/crm/deals?focus=${task.dealId}`,
      label: task.dealName ?? `Deal #${task.dealId}`,
    };
  }
  if (task.leadId) {
    return {
      href: `/crm/leads?focus=${task.leadId}`,
      label: task.leadName ?? `Lead #${task.leadId}`,
    };
  }
  return null;
}

function formatRelativeDue(due: Date): string {
  const now = Date.now();
  const diffMs = due.getTime() - now;
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "tomorrow";
  if (diffDays === -1) return "yesterday";
  if (diffDays > 0) return `in ${diffDays}d`;
  return `${Math.abs(diffDays)}d ago`;
}

// ---------------------------------------------------------------------------
// Customer health table
// ---------------------------------------------------------------------------

function CustomerHealthTable() {
  const [search, setSearch] = useState("");
  const [risk, setRisk] = useState("any");
  const [grade, setGrade] = useState("any");

  const params = useMemo(() => {
    const p: Record<string, unknown> = { limit: 50, historyLimit: 12 };
    if (search) p.search = search;
    if (risk !== "any") p.risk = risk;
    if (grade !== "any") p.grade = grade;
    return p;
  }, [search, risk, grade]);

  const query = useCustomerHealth(params);
  const rows = query.data?.rows ?? [];
  const total = query.data?.total ?? 0;

  return (
    <Card data-testid="customer-health-card">
      <CardHeader className="pb-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <HeartPulse className="h-4 w-4 text-rose-500" />
              Customer health
            </CardTitle>
            <CardDescription>
              Latest composite score, churn risk, and 12-snapshot trend per account.
              {total > 0 && (
                <span className="ml-1 text-muted-foreground">({total} accounts)</span>
              )}
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => query.refetch()}
            data-testid="button-refresh-health"
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>

        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by account name or number"
              className="pl-8"
              data-testid="input-search-health"
            />
          </div>
          <Select value={risk} onValueChange={setRisk}>
            <SelectTrigger className="w-full sm:w-40" data-testid="select-risk">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RISK_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={grade} onValueChange={setGrade}>
            <SelectTrigger className="w-full sm:w-32" data-testid="select-grade">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {GRADE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {query.isLoading ? (
          <Loading label="Loading customer health…" />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No health snapshots yet"
            description="Once the nightly scheduler scores accounts, they'll appear here. You can also recompute scores from any Account 360 page."
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                  <TableHead>Grade</TableHead>
                  <TableHead>Risk</TableHead>
                  <TableHead>Trend</TableHead>
                  <TableHead className="hidden md:table-cell">12-snapshot history</TableHead>
                  <TableHead className="hidden lg:table-cell">Owner</TableHead>
                  <TableHead className="hidden lg:table-cell">Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <HealthRow key={row.accountId} row={row} />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function HealthRow({ row }: { row: CrmCustomerHealthRow }) {
  const score = typeof row.compositeScore === "number" ? row.compositeScore : null;
  return (
    <TableRow data-testid={`health-row-${row.accountId}`}>
      <TableCell>
        <Link
          href={`/crm/accounts/${row.accountId}`}
          className="text-sm font-medium text-primary hover:underline"
          data-testid={`health-link-${row.accountId}`}
        >
          {row.accountName}
        </Link>
        <div className="text-[11px] text-muted-foreground">
          {row.accountNumber || `#${row.accountId}`}
          {row.industry ? ` · ${row.industry}` : ""}
        </div>
      </TableCell>
      <TableCell className={`text-right text-sm font-semibold tabular-nums ${scoreClass(score)}`}>
        {score === null ? "—" : score}
      </TableCell>
      <TableCell>
        {row.scoreGrade ? (
          <Badge variant="outline" className="font-medium">
            {row.scoreGrade}
          </Badge>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell>
        <RiskBadge risk={row.churnRisk ?? null} />
      </TableCell>
      <TableCell>
        <TrendIndicator trend={row.trend ?? null} />
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <Sparkline series={row.history} />
      </TableCell>
      <TableCell className="hidden text-sm text-muted-foreground lg:table-cell">
        {row.ownerName || (row.ownerId ? `User #${row.ownerId}` : "—")}
      </TableCell>
      <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
        <div>{formatDate(row.computedAt)}</div>
        {row.upsellOpportunity && (
          <div className="mt-0.5 inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
            <Sparkles className="h-3 w-3" />
            Upsell
          </div>
        )}
      </TableCell>
    </TableRow>
  );
}

function scoreClass(score: number | null): string {
  if (score === null) return "text-foreground";
  if (score >= 80) return "text-emerald-600 dark:text-emerald-400";
  if (score >= 60) return "text-amber-600 dark:text-amber-400";
  return "text-rose-600 dark:text-rose-400";
}

function RiskBadge({ risk }: { risk: string | null }) {
  if (!risk) return <span className="text-muted-foreground">—</span>;
  const norm = risk.toLowerCase();
  const cls =
    norm === "critical"
      ? "border-rose-300 bg-rose-100 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-200"
      : norm === "high"
      ? "border-orange-300 bg-orange-100 text-orange-900 dark:border-orange-900/50 dark:bg-orange-950/40 dark:text-orange-200"
      : norm === "medium"
      ? "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200"
      : "border-emerald-300 bg-emerald-100 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200";
  return (
    <Badge variant="outline" className={`gap-1 text-[10px] font-medium uppercase tracking-wide ${cls}`}>
      {(norm === "high" || norm === "critical") && <AlertTriangle className="h-3 w-3" />}
      {norm}
    </Badge>
  );
}

function TrendIndicator({ trend }: { trend: string | null }) {
  if (!trend) return <span className="text-muted-foreground">—</span>;
  const norm = trend.toLowerCase();
  const isUp = norm === "up" || norm === "improving" || norm === "rising";
  const isDown = norm === "down" || norm === "declining" || norm === "falling";
  const Icon = isUp ? TrendingUp : isDown ? TrendingDown : Minus;
  const cls = isUp
    ? "text-emerald-600 dark:text-emerald-400"
    : isDown
    ? "text-rose-600 dark:text-rose-400"
    : "text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${cls}`} title={`Trend: ${trend}`}>
      <Icon className="h-3.5 w-3.5" />
      <span className="capitalize">{trend}</span>
    </span>
  );
}

/**
 * Inline SVG sparkline. Kept dependency-free so this page doesn't drag
 * in a charting library just for one cell. Renders nothing when there
 * are fewer than two points (a single dot is meaningless).
 */
function Sparkline({
  series,
  width = 120,
  height = 32,
  ...rest
}: {
  /**
   * Trailing snapshots, oldest → newest. Renamed away from `points` so it
   * doesn't collide with the SVG `points` attribute on the spread props.
   */
  series: Array<{ score: number; computedAt: string }>;
  width?: number;
  height?: number;
} & Omit<SVGProps<SVGSVGElement>, "points">) {
  if (!series || series.length < 2) {
    return <span className="text-xs text-muted-foreground">Not enough history</span>;
  }
  const values = series.map((p) => p.score);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const stepX = series.length > 1 ? width / (series.length - 1) : 0;
  const path = values
    .map((v, i) => {
      const x = i * stepX;
      // Y is inverted in SVG: 0 is top, height is bottom.
      const y = height - ((v - min) / span) * height;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const last = values[values.length - 1];
  const first = values[0];
  const stroke =
    last > first
      ? "stroke-emerald-500"
      : last < first
      ? "stroke-rose-500"
      : "stroke-muted-foreground";
  const lastX = (values.length - 1) * stepX;
  const lastY = height - ((last - min) / span) * height;
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="overflow-visible"
      role="img"
      aria-label={`Composite score history: ${values.join(", ")}`}
      {...rest}
    >
      <path d={path} fill="none" strokeWidth={1.5} className={stroke} />
      <circle cx={lastX} cy={lastY} r={2} className={`${stroke} fill-current`} />
    </svg>
  );
}
