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
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SVGProps,
} from "react";
import { Link, useLocation, useSearch } from "wouter";
import {
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  HeartPulse,
  Minus,
  RefreshCw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import { authFetch } from "@/lib/authFetch";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  useCreateCustomerHealthSavedView,
  useCustomerHealth,
  useCustomerHealthSavedViews,
  useDeleteCustomerHealthSavedView,
  useMyFollowups,
  useUpdateCustomerHealthSavedView,
} from "@/lib/crm/hooks";
import type {
  CrmCustomerHealthRow,
  CrmCustomerHealthSavedView,
  CrmFollowupTask,
} from "@/lib/crm/api";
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

// Task #672 — allowed values for the per-dimension mini-trend window
// toggle on the expanded row. Kept in lockstep with the server-side
// cap in `crm.ts` (SUBSCORE_HISTORY_LIMIT_MAX = 26): any value here
// must be ≤ that cap or the API will silently clamp it.
const SUB_HISTORY_OPTIONS = [4, 8, 12] as const;
type SubHistoryWeeks = (typeof SUB_HISTORY_OPTIONS)[number];
const SUB_HISTORY_DEFAULT: SubHistoryWeeks = 4;
const SUB_HISTORY_STORAGE_KEY = "crm.customerHealth.subHistoryWeeks";

/**
 * Per-user choice of mini-trend window (4 / 8 / 12 weeks), persisted in
 * localStorage so it sticks across page loads. SSR-safe: falls back to
 * the default when `window`/`localStorage` are unavailable or when the
 * stored value isn't one of the allowed options (e.g. left over from a
 * future build that supported other values).
 */
function useSubHistoryWeeks(): [SubHistoryWeeks, (n: SubHistoryWeeks) => void] {
  const [value, setValue] = useState<SubHistoryWeeks>(() => {
    if (typeof window === "undefined") return SUB_HISTORY_DEFAULT;
    try {
      const raw = window.localStorage.getItem(SUB_HISTORY_STORAGE_KEY);
      const parsed = raw === null ? NaN : Number(raw);
      return (SUB_HISTORY_OPTIONS as readonly number[]).includes(parsed)
        ? (parsed as SubHistoryWeeks)
        : SUB_HISTORY_DEFAULT;
    } catch {
      return SUB_HISTORY_DEFAULT;
    }
  });
  const set = (n: SubHistoryWeeks) => {
    setValue(n);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(SUB_HISTORY_STORAGE_KEY, String(n));
    } catch {
      /* private mode / quota — silently keep the in-memory value */
    }
  };
  return [value, set];
}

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

// Page size for the customer-health table. Matches the historical hard-coded
// `limit: 50` so existing snapshots / tests aren't disturbed.
const HEALTH_PAGE_SIZE = 50;

// Default `minDrop` value seeded into the filter input when the CSM enables
// the chip. Five points is small enough to surface meaningful weekly
// movement without flooding the table with rounding noise.
const DEFAULT_MIN_DROP = 5;

// Build the query string for the CSV export. Mirrors the JSON list
// params (search, risk, grade, sort, order, minDrop) so CSMs always get
// "exactly the rows on screen" — pagination params are intentionally
// dropped because the export covers the whole filter result, not just a
// page of it.
function buildHealthCsvQuery(state: {
  search: string;
  risk: string;
  grade: string;
  sortByDrop: boolean;
  dropOrder: "asc" | "desc";
  minDrop: number | null;
  // Optional "as of" pin (YYYY-MM-DD). When present the export uses each
  // account's latest snapshot on or before that date so a re-pull after
  // the nightly recompute reproduces the same numbers. Deliberately not
  // baked into saved views — those capture filters, not a point in time.
  asOf?: string | null;
}): string {
  const p = new URLSearchParams();
  if (state.search) p.set("search", state.search);
  if (state.risk && state.risk !== "any") p.set("risk", state.risk);
  if (state.grade && state.grade !== "any") p.set("grade", state.grade);
  if (state.sortByDrop) {
    p.set("sort", "biggestDrop");
    p.set("order", state.dropOrder);
  }
  if (state.minDrop !== null && state.minDrop > 0) {
    p.set("minDrop", String(state.minDrop));
  }
  if (state.asOf) p.set("asOf", state.asOf);
  const qs = p.toString();
  return qs ? `?${qs}` : "";
}

// Today's date as a YYYY-MM-DD string in the user's *local* timezone, so
// the "as of" picker defaults to what a CSM thinks of as "today" rather
// than a UTC date that may be a day off in the evening.
function todayLocalISODate(): string {
  const d = new Date();
  const localMs = d.getTime() - d.getTimezoneOffset() * 60000;
  return new Date(localMs).toISOString().slice(0, 10);
}

function CustomerHealthTable() {
  // The URL query string is the single source of truth for the search
  // text, risk/grade filters, current page, and the biggest-drop sort +
  // filter chip. That way refreshing the browser, deep-linking from
  // chat, or walking back/forward in history all reproduce the exact
  // same view a CSM was looking at. `useSearch` keeps us subscribed so
  // popstate (back/forward) navigations re-derive state automatically.
  // `useLocation` only gives us the pathname so we can build a
  // `pathname?qs` href when pushing updates.
  const searchString = useSearch();
  const [pathname, navigate] = useLocation();

  const urlState = useMemo(() => {
    const p = new URLSearchParams(searchString);
    const rawRisk = p.get("risk") ?? "any";
    const risk = RISK_OPTIONS.some((o) => o.value === rawRisk) ? rawRisk : "any";
    const rawGrade = p.get("grade") ?? "any";
    const grade = GRADE_OPTIONS.some((o) => o.value === rawGrade) ? rawGrade : "any";
    const text = p.get("q") ?? "";
    const pageRaw = Number(p.get("page"));
    const page =
      Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
    // Sort: when `sort=biggestDrop` is present the server orders accounts
    // by largest weekly sub-score drop. `order=asc` flips the direction;
    // anything else (including missing) means the default "desc" so CSMs
    // see the worst movers first.
    const sortByDrop = p.get("sort") === "biggestDrop";
    const dropOrder: "asc" | "desc" =
      p.get("order") === "asc" ? "asc" : "desc";
    // Filter chip: `minDrop` is null when the chip is off, otherwise the
    // minimum drop magnitude (in points). Clamped 1-100 to match the
    // server contract; the server applies this pre-pagination so totals
    // and Prev/Next stay consistent.
    const minDropRaw = Number(p.get("minDrop"));
    const minDrop =
      Number.isFinite(minDropRaw) && minDropRaw >= 1
        ? Math.min(100, Math.floor(minDropRaw))
        : null;
    return { search: text, risk, grade, page, sortByDrop, dropOrder, minDrop };
  }, [searchString]);

  const { search, risk, grade, page, sortByDrop, dropOrder, minDrop } = urlState;
  const offset = (page - 1) * HEALTH_PAGE_SIZE;


  // `accountId` URL param: weekly health-drop digest emails deep-link
  // to `/crm/customer-health?accountId=N`. We use it to auto-expand
  // the matching row on first load. It's a one-shot hint (consumed
  // when the row is first auto-expanded) so the user can collapse it
  // afterwards without it springing back open.
  const deepLinkAccountId = useMemo(() => {
    const p = new URLSearchParams(searchString);
    const n = Number(p.get("accountId"));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
  }, [searchString]);

  // Track which row is currently expanded so users can drill into the
  // sub-score breakdown inline without leaving the dashboard. Single-
  // open accordion behaviour keeps the table compact when CSMs are
  // scanning many accounts. This is purely UI state, not URL state.
  const [expandedId, setExpandedId] = useState<number | null>(
    deepLinkAccountId,
  );
  const deepLinkConsumed = useRef(false);

  // Any change to the visible result set (filters or page) closes the
  // expanded row so a stale breakdown doesn't linger over fresh rows.
  // We skip this on the very first render when a deep-link accountId
  // is present, so the digest's link reliably opens the drawer.
  useEffect(() => {
    if (!deepLinkConsumed.current && deepLinkAccountId !== null) {
      deepLinkConsumed.current = true;
      return;
    }
    setExpandedId(null);
  }, [search, risk, grade, page, sortByDrop, dropOrder, minDrop, deepLinkAccountId]);

  // Centralised URL writer: only the keys present in `next` are touched,
  // and "default" values (empty search, "any" filter, page 1, sort off,
  // desc order, no minDrop) are dropped from the query string so shared
  // links stay tidy.
  function updateUrl(
    next: Partial<{
      search: string;
      risk: string;
      grade: string;
      page: number;
      sortByDrop: boolean;
      dropOrder: "asc" | "desc";
      minDrop: number | null;
    }>,
    options: { replace?: boolean } = {},
  ) {
    const p = new URLSearchParams(window.location.search);
    if (next.search !== undefined) {
      if (next.search) p.set("q", next.search);
      else p.delete("q");
    }
    if (next.risk !== undefined) {
      if (next.risk && next.risk !== "any") p.set("risk", next.risk);
      else p.delete("risk");
    }
    if (next.grade !== undefined) {
      if (next.grade && next.grade !== "any") p.set("grade", next.grade);
      else p.delete("grade");
    }
    if (next.page !== undefined) {
      if (next.page > 1) p.set("page", String(next.page));
      else p.delete("page");
    }
    if (next.sortByDrop !== undefined) {
      if (next.sortByDrop) p.set("sort", "biggestDrop");
      else {
        // Turning sort off clears the companion `order` so we don't
        // leave a no-op param hanging in shared links.
        p.delete("sort");
        p.delete("order");
      }
    }
    if (next.dropOrder !== undefined) {
      // `desc` is the default; only persist `asc` so the URL stays tidy
      // when CSMs use the standard "biggest drops first" view.
      if (next.dropOrder === "asc") p.set("order", "asc");
      else p.delete("order");
    }
    if (next.minDrop !== undefined) {
      if (next.minDrop !== null && next.minDrop > 0) {
        p.set("minDrop", String(next.minDrop));
      } else {
        p.delete("minDrop");
      }
    }
    const qs = p.toString();
    navigate(qs ? `${pathname}?${qs}` : pathname, {
      replace: options.replace ?? false,
    });
  }

  // Filter handlers reset to page 1 in the same URL update so we never
  // land on a stale offset that no longer exists in the narrowed result
  // set. Risk/grade dropdown changes and pager clicks push so
  // back/forward walks through them. Search keystrokes use `replace` so
  // we don't get one history entry per character — but we record the
  // search text the user had when they focused the input and, on
  // blur/Enter, "commit" any net change with a real history push so
  // back/forward also walks through completed search edits.
  const focusSearchRef = useRef<string>(search);
  const onSearchFocus = () => {
    focusSearchRef.current = search;
  };
  const commitSearch = () => {
    if (search !== focusSearchRef.current) {
      // Navigate to the same URL with push semantics so history records
      // the committed search text. Reset focus baseline to the new
      // committed value so a subsequent blur with no further edits
      // doesn't push a duplicate entry.
      updateUrl({}, { replace: false });
      focusSearchRef.current = search;
    }
  };
  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitSearch();
    }
  };
  const onSearchChange = (value: string) =>
    updateUrl({ search: value, page: 1 }, { replace: true });
  const onRiskChange = (value: string) => updateUrl({ risk: value, page: 1 });
  const onGradeChange = (value: string) =>
    updateUrl({ grade: value, page: 1 });
  // Filter chip + sort header push to the URL so deep-links and
  // back/forward also walk through these views. Both reset to page 1
  // since the filtered/sorted set has its own pagination.
  const onMinDropChange = (value: number | null) =>
    updateUrl({ minDrop: value, page: 1 });
  // Task #715 — when a CSM lands on a deep-link several filters deep,
  // a one-click reset clears every persisted query key (`q`, `risk`,
  // `grade`, `sort`, `order`, `minDrop`, `page`) and snaps the table
  // back to the default view. Hidden when nothing is filtered so the
  // toolbar stays uncluttered.
  const hasActiveFilters =
    search !== "" ||
    risk !== "any" ||
    grade !== "any" ||
    sortByDrop ||
    dropOrder !== "desc" ||
    minDrop !== null ||
    page !== 1;
  const onResetFilters = () => {
    updateUrl({
      search: "",
      risk: "any",
      grade: "any",
      sortByDrop: false,
      dropOrder: "desc",
      minDrop: null,
      page: 1,
    });
  };
  const onBiggestDropToggle = () => {
    // Three-state cycle: off → desc (biggest drops first) → asc
    // (smallest drops first) → off. Keeps the header click both
    // turn-on and direction-toggle.
    if (!sortByDrop) {
      updateUrl({ sortByDrop: true, dropOrder: "desc", page: 1 });
    } else if (dropOrder === "desc") {
      updateUrl({ dropOrder: "asc", page: 1 });
    } else {
      updateUrl({ sortByDrop: false, dropOrder: "desc", page: 1 });
    }
  };

  // Task #672 — CSMs pick the per-dimension mini-trend window (4 / 8 /
  // 12 weeks) from the expanded row, and the choice persists per user
  // in localStorage so the next page load remembers it. Lives here on
  // the page (not inside the panel) so the same value is plumbed into
  // every row's request and the query cache keys by the chosen
  // window — switching the toggle invalidates instead of mixing
  // payloads from two different windows.
  const [subHistoryWeeks, setSubHistoryWeeks] = useSubHistoryWeeks();

  const params = useMemo(() => {
    const p: Record<string, unknown> = {
      limit: HEALTH_PAGE_SIZE,
      offset,
      historyLimit: 12,
      subScoreHistoryLimit: subHistoryWeeks,
    };
    if (search) p.search = search;
    if (risk !== "any") p.risk = risk;
    if (grade !== "any") p.grade = grade;
    if (sortByDrop) {
      p.sort = "biggestDrop";
      p.order = dropOrder;
    }
    if (minDrop !== null && minDrop > 0) p.minDrop = minDrop;
    // Deep links from the weekly health-drop digest carry an
    // `accountId` query param. Pass it through so the API guarantees
    // the target row is in the response (otherwise pagination/filters
    // could leave the deep-linked drawer pointing at a row that isn't
    // on the current page).
    if (deepLinkAccountId !== null) p.accountId = deepLinkAccountId;
    return p;
  }, [search, risk, grade, sortByDrop, dropOrder, minDrop, offset, deepLinkAccountId, subHistoryWeeks]);

  const query = useCustomerHealth(params);
  const rows = query.data?.rows ?? [];
  const total = query.data?.total ?? 0;

  // CSV download. Uses authFetch so the bearer token + branch header
  // travel with the request — opening the URL in a new tab would lose
  // them and 401 the user out. Filter/sort state mirrors the table's
  // query string so what the CSM sees on screen is exactly what hits
  // the spreadsheet.
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  // "As of" pin for the CSV export: defaults to today so the normal
  // download is unchanged, but a CSM can dial it back to re-pull the
  // exact snapshot they shared on a previous day (Task #720). UI-only
  // state — it never touches the table's filters or URL.
  const [asOf, setAsOf] = useState<string>(() => todayLocalISODate());
  const downloadCsv = async () => {
    if (exporting) return;
    setExporting(true);
    const apiBase =
      (import.meta.env.VITE_API_URL as string | undefined) || "/api";
    const qs = buildHealthCsvQuery({
      search,
      risk,
      grade,
      sortByDrop,
      dropOrder,
      minDrop,
      asOf,
    });
    try {
      const res = await authFetch(`${apiBase}/crm/customer-health.csv${qs}`);
      if (!res.ok) {
        let msg = `Download failed (${res.status})`;
        try {
          const body = await res.json();
          if (body?.error) msg = body.error;
        } catch {
          /* not JSON — keep generic message */
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const stamp = asOf || new Date().toISOString().slice(0, 10);
      a.download = `customer-health-${stamp}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Couldn't export the CSV",
        description: err instanceof Error ? err.message : "Please try again.",
      });
    } finally {
      setExporting(false);
    }
  };
  const startIdx = total === 0 ? 0 : offset + 1;
  const endIdx = offset + rows.length;
  const hasPrev = offset > 0;
  const hasNext = endIdx < total;
  const showPager = total > HEALTH_PAGE_SIZE;
  // Page coordinates: the URL holds the current 1-based page directly,
  // so `currentPage` is just `page` from the parsed URL state.
  const totalPages = Math.max(1, Math.ceil(total / HEALTH_PAGE_SIZE));
  const currentPage = page;

  // If the user lands on a deep link with a `page` param past the end of
  // the (filtered) result set, snap them to the last available page once
  // the totals query resolves so they see real data instead of an empty
  // table with confusing pagination text. Replace mode keeps the broken
  // URL out of history so back doesn't bounce them right back to the
  // out-of-range page. Guard on `query.isSuccess` so we don't clamp
  // before we know the real total (or while a filter change is in flight).
  useEffect(() => {
    if (!query.isSuccess) return;
    if (page > totalPages) {
      updateUrl({ page: totalPages }, { replace: true });
    }
    // updateUrl/page-derivation are stable across renders for a given
    // URL, so we only need to react when the totals or current page move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.isSuccess, totalPages, page]);

  // The jump-to-page input is locally controlled so the user can clear it
  // and type a new number without us yanking the value back on every
  // keystroke. We re-sync to the canonical current page whenever the user
  // navigates by Prev/Next, by filter reset, or by submitting the input.
  const [pageInput, setPageInput] = useState(String(currentPage));
  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const goToPage = (target: number) => {
    if (!Number.isFinite(target)) return;
    const clamped = Math.min(Math.max(1, Math.trunc(target)), totalPages);
    if (clamped !== currentPage) {
      updateUrl({ page: clamped });
    }
    // Always re-sync the input — if the user typed "999" we want the field
    // to snap back to the clamped page number after submit.
    setPageInput(String(clamped));
  };

  const submitPageInput = () => {
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isNaN(parsed)) {
      setPageInput(String(currentPage));
      return;
    }
    goToPage(parsed);
  };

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
          <div className="flex flex-wrap items-center gap-2">
            <SavedViewsMenu
              currentFilterQuery={buildHealthCsvQuery({
                search,
                risk,
                grade,
                sortByDrop,
                dropOrder,
                minDrop,
              })}
              onApply={(qs) => {
                // `qs` is the raw query-body (no leading "?") captured
                // when the view was saved. Push it verbatim into the URL
                // so the existing URL → state derivation re-applies the
                // filters and the Download CSV button automatically aims
                // at the same filtered set.
                navigate(qs ? `${pathname}?${qs}` : pathname, {
                  replace: false,
                });
              }}
            />
            <div
              className="flex items-center gap-1.5"
              title="Export each account's latest snapshot on or before this date. Pin a past date to re-pull the exact numbers you shared earlier."
            >
              <label
                htmlFor="health-csv-asof"
                className="whitespace-nowrap text-xs text-muted-foreground"
              >
                As of
              </label>
              <Input
                id="health-csv-asof"
                type="date"
                value={asOf}
                max={todayLocalISODate()}
                onChange={(e) => setAsOf(e.target.value)}
                className="h-8 w-[9.5rem]"
                data-testid="input-health-csv-asof"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={downloadCsv}
              disabled={exporting || query.isLoading || total === 0}
              data-testid="button-download-health-csv"
              title={
                total === 0
                  ? "No accounts to export"
                  : "Download every account that matches the current filters as a CSV"
              }
            >
              <Download className="mr-1.5 h-3.5 w-3.5" />
              {exporting ? "Exporting…" : "Download CSV"}
            </Button>
            {hasActiveFilters && (
              <Button
                variant="outline"
                size="sm"
                onClick={onResetFilters}
                data-testid="button-reset-health-filters"
                title="Clear search, filters, and sort and return to the default view"
              >
                <X className="mr-1.5 h-3.5 w-3.5" />
                Reset filters
              </Button>
            )}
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
        </div>

        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              onFocus={onSearchFocus}
              onBlur={commitSearch}
              onKeyDown={onSearchKeyDown}
              placeholder="Search by account name or number"
              className="pl-8"
              data-testid="input-search-health"
            />
          </div>
          <Select value={risk} onValueChange={onRiskChange}>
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
          <Select value={grade} onValueChange={onGradeChange}>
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

        <BiggestDropFilter
          minDrop={minDrop}
          onChange={onMinDropChange}
        />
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
                  <TableHead className="w-6" />
                  <TableHead>Account</TableHead>
                  <TableHead className="text-right">Score</TableHead>
                  <TableHead>Grade</TableHead>
                  <TableHead>Risk</TableHead>
                  <TableHead>Trend</TableHead>
                  <TableHead>
                    <BiggestDropSortToggle
                      sortByDrop={sortByDrop}
                      dropOrder={dropOrder}
                      onClick={onBiggestDropToggle}
                    />
                  </TableHead>
                  <TableHead className="hidden md:table-cell">12-snapshot history</TableHead>
                  <TableHead className="hidden lg:table-cell">Owner</TableHead>
                  <TableHead className="hidden lg:table-cell">Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <HealthRow
                    key={row.accountId}
                    row={row}
                    expanded={expandedId === row.accountId}
                    onToggle={() =>
                      setExpandedId((cur) => (cur === row.accountId ? null : row.accountId))
                    }
                    subHistoryWeeks={subHistoryWeeks}
                    onSubHistoryWeeksChange={setSubHistoryWeeks}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {showPager && !query.isLoading && !query.isError && (
          <div
            className="mt-3 flex flex-col items-start justify-between gap-2 border-t pt-3 sm:flex-row sm:items-center"
            data-testid="health-pagination"
          >
            <div
              className="text-xs text-muted-foreground"
              data-testid="health-pagination-summary"
            >
              Showing {startIdx}–{endIdx} of {total} accounts
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!hasPrev || query.isFetching}
                onClick={() => updateUrl({ page: Math.max(1, currentPage - 1) })}
                data-testid="button-health-prev"
              >
                <ChevronLeft className="mr-1 h-3.5 w-3.5" />
                Previous
              </Button>
              <form
                className="flex items-center gap-1.5 text-xs text-muted-foreground"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitPageInput();
                }}
                data-testid="health-pagination-jump"
              >
                <label htmlFor="health-page-input" className="sr-only">
                  Jump to page
                </label>
                <span>Page</span>
                <Input
                  id="health-page-input"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={totalPages}
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={submitPageInput}
                  disabled={query.isFetching || totalPages <= 1}
                  className="h-8 w-16 text-center text-xs"
                  aria-label={`Jump to page (1 to ${totalPages})`}
                  data-testid="input-health-page"
                />
                <span data-testid="health-page-total">of {totalPages}</span>
              </form>
              <Button
                variant="outline"
                size="sm"
                disabled={!hasNext || query.isFetching}
                onClick={() => updateUrl({ page: currentPage + 1 })}
                data-testid="button-health-next"
              >
                Next
                <ChevronRight className="ml-1 h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function HealthRow({
  row,
  expanded,
  onToggle,
  subHistoryWeeks,
  onSubHistoryWeeksChange,
}: {
  row: CrmCustomerHealthRow;
  expanded: boolean;
  onToggle: () => void;
  subHistoryWeeks: SubHistoryWeeks;
  onSubHistoryWeeksChange: (n: SubHistoryWeeks) => void;
}) {
  const score = typeof row.compositeScore === "number" ? row.compositeScore : null;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <Fragment>
      <TableRow
        data-testid={`health-row-${row.accountId}`}
        aria-expanded={expanded}
        className="cursor-pointer hover:bg-muted/40"
        onClick={onToggle}
      >
        <TableCell className="w-6 pr-0">
          <button
            type="button"
            onClick={(e) => {
              // The whole row is clickable, but a focusable button keeps
              // the affordance accessible to keyboard / screen-reader users.
              e.stopPropagation();
              onToggle();
            }}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={expanded ? "Hide score breakdown" : "Show score breakdown"}
            data-testid={`health-toggle-${row.accountId}`}
          >
            <Chevron className="h-4 w-4" />
          </button>
        </TableCell>
        <TableCell>
          <Link
            href={`/crm/accounts/${row.accountId}`}
            className="text-sm font-medium text-primary hover:underline"
            data-testid={`health-link-${row.accountId}`}
            // Don't toggle the row when the user is opening the account.
            onClick={(e) => e.stopPropagation()}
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
        <TableCell>
          <BiggestWeeklyChangeCell row={row} />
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
      {expanded && (
        <TableRow
          data-testid={`health-detail-${row.accountId}`}
          className="bg-muted/30 hover:bg-muted/30"
        >
          <TableCell colSpan={10} className="p-0">
            <HealthDetailPanel
              row={row}
              subHistoryWeeks={subHistoryWeeks}
              onSubHistoryWeeksChange={onSubHistoryWeeksChange}
            />
          </TableCell>
        </TableRow>
      )}
    </Fragment>
  );
}

function BiggestDropSortToggle({
  sortByDrop,
  dropOrder,
  onClick,
}: {
  sortByDrop: boolean;
  dropOrder: "asc" | "desc";
  onClick: () => void;
}) {
  const Icon = !sortByDrop
    ? ArrowUpDown
    : dropOrder === "desc"
    ? ArrowDown
    : ArrowUp;
  const ariaSort = !sortByDrop
    ? "none"
    : dropOrder === "desc"
    ? "descending"
    : "ascending";
  return (
    <button
      type="button"
      onClick={onClick}
      aria-sort={ariaSort}
      className={`-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs font-medium hover:bg-muted ${
        sortByDrop ? "text-foreground" : "text-muted-foreground"
      }`}
      data-testid="health-sort-biggest-drop"
      title="Top sub-score mover this week. Click to sort by biggest weekly drop."
    >
      Biggest weekly change
      <Icon className="h-3 w-3" />
    </button>
  );
}

function BiggestDropFilter({
  minDrop,
  onChange,
}: {
  minDrop: number | null;
  onChange: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState<string>(
    minDrop !== null ? String(minDrop) : String(DEFAULT_MIN_DROP),
  );
  useEffect(() => {
    if (minDrop !== null) setDraft(String(minDrop));
  }, [minDrop]);

  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setDraft(String(DEFAULT_MIN_DROP));
      onChange(DEFAULT_MIN_DROP);
      return;
    }
    const clamped = Math.min(parsed, 100);
    setDraft(String(clamped));
    onChange(clamped);
  };

  if (minDrop === null) {
    return (
      <div className="mt-3">
        <Button
          variant="outline"
          size="sm"
          onClick={() => onChange(DEFAULT_MIN_DROP)}
          data-testid="button-enable-drop-filter"
        >
          <TrendingDown className="mr-1.5 h-3.5 w-3.5 text-rose-500" />
          Filter by big drops
        </Button>
      </div>
    );
  }
  return (
    <div
      className="mt-3 flex flex-wrap items-center gap-2"
      data-testid="health-drop-filter-chip"
    >
      <Badge
        variant="outline"
        className="gap-1 border-rose-300 bg-rose-50 text-xs font-medium text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-100"
      >
        <TrendingDown className="h-3 w-3" />
        <span>Drops of ≥</span>
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={100}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          className="h-6 w-14 border-rose-300 bg-white px-1.5 py-0 text-center text-xs"
          aria-label="Minimum drop in points"
          data-testid="input-min-drop"
        />
        <span>pts</span>
        <button
          type="button"
          onClick={() => onChange(null)}
          aria-label="Clear drop filter"
          className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-rose-200/60 dark:hover:bg-rose-900/40"
          data-testid="button-clear-drop-filter"
        >
          <X className="h-3 w-3" />
        </button>
      </Badge>
    </div>
  );
}

function BiggestWeeklyChangeCell({ row }: { row: CrmCustomerHealthRow }) {
  const top = useMemo(
    () => biggestDelta(buildSubScores(row)),
    [row],
  );
  if (!top || top.delta === null) {
    return (
      <span
        className="text-xs text-muted-foreground"
        data-testid={`health-biggest-cell-${row.accountId}`}
      >
        —
      </span>
    );
  }
  const isDrop = top.delta < 0;
  const Icon = isDrop ? TrendingDown : TrendingUp;
  const cls = isDrop
    ? "text-rose-600 dark:text-rose-400"
    : "text-emerald-600 dark:text-emerald-400";
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-medium ${cls}`}
      data-testid={`health-biggest-cell-${row.accountId}`}
      title={`${top.label} ${isDrop ? "dropped" : "rose"} ${Math.abs(
        top.delta,
      )} pts since the previous snapshot`}
    >
      <Icon className="h-3.5 w-3.5" />
      <span>{top.label}</span>
      <span className="tabular-nums">
        {top.delta > 0 ? "+" : ""}
        {top.delta}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Detail panel — shown inline when a row is expanded
// ---------------------------------------------------------------------------

/** Sub-score dimensions, in display order. */
const SUBSCORE_FIELDS: Array<{
  key: "usage" | "payment" | "support" | "engagement" | "nps";
  label: string;
  current: keyof Pick<
    CrmCustomerHealthRow,
    "usageScore" | "paymentScore" | "supportScore" | "engagementScore" | "npsScore"
  >;
  previous: keyof NonNullable<CrmCustomerHealthRow["previousSnapshot"]>;
  history: keyof NonNullable<CrmCustomerHealthRow["subScoreHistory"]>;
}> = [
  { key: "usage", label: "Usage", current: "usageScore", previous: "usageScore", history: "usage" },
  { key: "payment", label: "Payments", current: "paymentScore", previous: "paymentScore", history: "payment" },
  { key: "support", label: "Support", current: "supportScore", previous: "supportScore", history: "support" },
  { key: "engagement", label: "Engagement", current: "engagementScore", previous: "engagementScore", history: "engagement" },
  { key: "nps", label: "NPS", current: "npsScore", previous: "npsScore", history: "nps" },
];

// Exported for unit-test coverage — see CustomerHealth.delta.test.ts.
export interface SubScoreDelta {
  key: string;
  label: string;
  current: number | null;
  previous: number | null;
  delta: number | null;
}

export function buildSubScores(row: CrmCustomerHealthRow): SubScoreDelta[] {
  const prev = row.previousSnapshot;
  return SUBSCORE_FIELDS.map((f) => {
    const current = (row[f.current] ?? null) as number | null;
    const previous = prev ? ((prev[f.previous] ?? null) as number | null) : null;
    const delta =
      current !== null && previous !== null ? current - previous : null;
    return { key: f.key, label: f.label, current, previous, delta };
  });
}

/** Sub-score with the largest absolute delta; null if every delta is null/zero. */
export function biggestDelta(subs: SubScoreDelta[]): SubScoreDelta | null {
  let best: SubScoreDelta | null = null;
  for (const s of subs) {
    if (s.delta === null || s.delta === 0) continue;
    if (best === null || Math.abs(s.delta) > Math.abs(best.delta!)) {
      best = s;
    }
  }
  return best;
}

/**
 * 4 / 8 / 12 weeks segmented control above the sub-score cards on the
 * expanded row (Task #672). Lifts state up to the page so every row
 * shares the same window and the same TanStack Query cache entry.
 */
function SubHistoryWindowToggle({
  value,
  onChange,
  accountId,
}: {
  value: SubHistoryWeeks;
  onChange: (n: SubHistoryWeeks) => void;
  accountId: number;
}) {
  return (
    <div
      className="flex items-center gap-2 text-xs text-muted-foreground"
      data-testid={`health-subhistory-toggle-${accountId}`}
      role="group"
      aria-label="Mini-trend window"
    >
      <span>Mini-trend window</span>
      <div className="inline-flex overflow-hidden rounded-md border">
        {SUB_HISTORY_OPTIONS.map((n) => {
          const active = n === value;
          return (
            <button
              key={n}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(n)}
              className={`px-2 py-1 text-xs tabular-nums transition-colors ${
                active
                  ? "bg-primary text-primary-foreground"
                  : "bg-background hover:bg-muted"
              }`}
              data-testid={`health-subhistory-option-${accountId}-${n}`}
            >
              {n}w
            </button>
          );
        })}
      </div>
    </div>
  );
}

function HealthDetailPanel({
  row,
  subHistoryWeeks,
  onSubHistoryWeeksChange,
}: {
  row: CrmCustomerHealthRow;
  subHistoryWeeks: SubHistoryWeeks;
  onSubHistoryWeeksChange: (n: SubHistoryWeeks) => void;
}) {
  const subs = useMemo(() => buildSubScores(row), [row]);
  const top = useMemo(() => biggestDelta(subs), [subs]);

  return (
    <div className="space-y-3 px-4 py-3">
      {top ? (
        <DeltaCallout delta={top} previousAt={row.previousSnapshot?.computedAt ?? null} />
      ) : (
        <p
          className="text-xs text-muted-foreground"
          data-testid={`health-delta-empty-${row.accountId}`}
        >
          {row.previousSnapshot
            ? "No sub-score moved since the previous snapshot."
            : "First snapshot — nothing to compare against yet."}
        </p>
      )}

      <SubHistoryWindowToggle
        value={subHistoryWeeks}
        onChange={onSubHistoryWeeksChange}
        accountId={row.accountId}
      />

      <div
        className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5"
        data-testid={`health-subscores-${row.accountId}`}
      >
        {subs.map((s) => {
          const dim = SUBSCORE_FIELDS.find((f) => f.key === s.key)!;
          const series = row.subScoreHistory?.[dim.history] ?? [];
          return (
            <SubScoreCard
              key={s.key}
              sub={s}
              highlighted={top?.key === s.key}
              series={series}
              previousAt={row.previousSnapshot?.computedAt ?? null}
              testId={`health-subscore-${row.accountId}-${s.key}`}
            />
          );
        })}
      </div>

      {row.aiSummary && (
        <div
          className="flex gap-2 rounded-md border bg-background/60 p-3 text-xs"
          data-testid={`health-summary-${row.accountId}`}
        >
          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
          <div>
            <div className="mb-0.5 font-medium text-foreground">AI summary</div>
            <p className="leading-relaxed text-muted-foreground">{row.aiSummary}</p>
          </div>
        </div>
      )}
    </div>
  );
}

function DeltaCallout({
  delta,
  previousAt,
}: {
  delta: SubScoreDelta;
  previousAt: string | null;
}) {
  // Composing the natural-language summary here keeps the test/data
  // contract clear: copy is "<Label> <verb> <abs> pts since <when>".
  const dropped = (delta.delta ?? 0) < 0;
  const verb = dropped ? "dropped" : "rose";
  const Icon = dropped ? TrendingDown : TrendingUp;
  const cls = dropped
    ? "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-100"
    : "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-100";
  const when = previousAt ? `since ${formatDate(previousAt)}` : "since the previous snapshot";
  return (
    <div
      className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium ${cls}`}
      data-testid="health-biggest-delta"
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span>
        {delta.label} {verb} {Math.abs(delta.delta!)} pts {when}
        {delta.previous !== null && delta.current !== null && (
          <span className="ml-1 font-normal opacity-80">
            ({delta.previous} → {delta.current})
          </span>
        )}
      </span>
    </div>
  );
}

function SubScoreCard({
  sub,
  highlighted,
  series,
  previousAt,
  testId,
}: {
  sub: SubScoreDelta;
  highlighted: boolean;
  /**
   * Trailing per-dimension snapshots (oldest → newest) for the inline
   * mini-trend sparkline. Empty / single-point series fall through to a
   * compact placeholder so the card height stays consistent across the
   * 5 columns even when one dimension lacks history (Task #620).
   */
  series: Array<{ value: number; computedAt: string }>;
  /**
   * `computedAt` of the previous snapshot that the delta pill compares
   * against. When this matches a point in `series`, that point is given
   * a distinct marker so the eye can connect the pill to the chart.
   */
  previousAt: string | null;
  testId: string;
}) {
  const ringCls = highlighted
    ? "ring-2 ring-primary/60"
    : "ring-1 ring-border";
  return (
    <div
      className={`rounded-md bg-background/60 p-2 ${ringCls}`}
      data-testid={testId}
    >
      <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {sub.label}
      </div>
      <div className="mt-0.5 flex items-baseline justify-between gap-1">
        <span className={`text-sm font-semibold tabular-nums ${scoreClass(sub.current)}`}>
          {sub.current === null ? "—" : sub.current}
        </span>
        <DeltaPill delta={sub.delta} />
      </div>
      <SubScoreTrend
        series={series}
        label={sub.label}
        previousAt={previousAt}
        testId={`${testId}-trend`}
      />
    </div>
  );
}

/**
 * Mini per-dimension trend chart shown beneath the score + delta on each
 * SubScoreCard. Uses Recharts so we get hover tooltips for free — point
 * the cursor at any dot and the rendered tooltip shows the snapshot date
 * and value, which is exactly the behaviour the task calls for.
 *
 * Renders a compact "Not enough history" placeholder rather than an
 * empty chart when the dimension only has 0–1 points. Critically, the
 * placeholder takes up the same vertical space as the chart so the
 * 5-column grid stays aligned even when some dimensions never had data.
 */
function SubScoreTrend({
  series,
  label,
  previousAt,
  testId,
}: {
  series: Array<{ value: number; computedAt: string }>;
  label: string;
  /**
   * `computedAt` of the snapshot the delta pill compares against. If a
   * point in `series` matches this timestamp, that point is drawn as a
   * hollow ring so the eye can connect "Payments dropped 22 pts" to the
   * exact dot on the sparkline.
   */
  previousAt: string | null;
  testId: string;
}) {
  if (!series || series.length < 2) {
    return (
      <div
        className="mt-1 flex h-8 items-center text-[10px] text-muted-foreground"
        data-testid={`${testId}-empty`}
      >
        Not enough history
      </div>
    );
  }

  // Direction colour mirrors the row-level Sparkline so a CSM scanning
  // the expanded panel reads the same colour language at a glance.
  const last = series[series.length - 1].value;
  const first = series[0].value;
  const stroke =
    last > first
      ? "hsl(142 71% 45%)" // emerald-500-ish
      : last < first
      ? "hsl(346 77% 50%)" // rose-500-ish
      : "hsl(215 16% 47%)"; // muted-foreground

  // Find the series index that corresponds to the previous-snapshot
  // timestamp. -1 when there's no prior snapshot or the prior snapshot
  // falls outside the trailing window we charted.
  const previousIndex =
    previousAt === null
      ? -1
      : series.findIndex((p) => p.computedAt === previousAt);

  return (
    <div
      className="mt-1 h-8"
      data-testid={testId}
      role="img"
      aria-label={`${label} history: ${series.map((p) => p.value).join(", ")}`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart
          data={series}
          margin={{ top: 2, right: 2, bottom: 0, left: 2 }}
        >
          {/* Hidden axes — Recharts still uses them to scale the line.
              Tooltip targets the dataKey, so the dataKey *must* match
              the field name used inside Tooltip's payload below. */}
          <XAxis dataKey="computedAt" hide />
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Tooltip
            cursor={false}
            contentStyle={{
              fontSize: 11,
              padding: "4px 8px",
              borderRadius: 6,
              border: "1px solid hsl(var(--border))",
              background: "hsl(var(--popover))",
              color: "hsl(var(--popover-foreground))",
            }}
            labelFormatter={(label: string) => formatDate(label)}
            formatter={(value: number) => [value, "Score"]}
          />
          <Line
            type="monotone"
            dataKey="value"
            stroke={stroke}
            strokeWidth={1.5}
            dot={(props: {
              cx?: number;
              cy?: number;
              index?: number;
              payload?: { computedAt?: string };
            }) => {
              const { cx, cy, index, payload } = props;
              if (cx == null || cy == null) {
                // Recharts can call the dot renderer before layout has
                // settled; bail out with an empty SVG fragment rather
                // than rendering at (0,0).
                return <g />;
              }
              const isPrev = index === previousIndex;
              // Hollow ring (white fill, coloured stroke) for the
              // previous-snapshot point; solid filled dot otherwise.
              // The ring is also slightly larger so it reads as a
              // deliberate marker rather than a normal data point.
              return (
                <circle
                  cx={cx}
                  cy={cy}
                  r={isPrev ? 2.5 : 1.5}
                  stroke={stroke}
                  strokeWidth={isPrev ? 1.25 : 1}
                  fill={isPrev ? "hsl(var(--background))" : stroke}
                  data-testid={
                    isPrev ? `${testId}-prev-marker` : undefined
                  }
                  data-prev-marker={isPrev ? "true" : undefined}
                />
              );
            }}
            activeDot={{ r: 3, stroke, fill: stroke }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function DeltaPill({ delta }: { delta: number | null }) {
  if (delta === null) {
    return <span className="text-[10px] text-muted-foreground">no prior</span>;
  }
  if (delta === 0) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[10px] text-muted-foreground">
        <Minus className="h-3 w-3" />0
      </span>
    );
  }
  const isUp = delta > 0;
  const Icon = isUp ? TrendingUp : TrendingDown;
  const cls = isUp
    ? "text-emerald-600 dark:text-emerald-400"
    : "text-rose-600 dark:text-rose-400";
  return (
    <span className={`inline-flex items-center gap-0.5 text-[10px] font-medium ${cls}`}>
      <Icon className="h-3 w-3" />
      {isUp ? "+" : ""}
      {delta}
    </span>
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

// ---------------------------------------------------------------------------
// Saved views menu (Task #718)
// ---------------------------------------------------------------------------

/**
 * Dropdown next to Refresh / Download CSV that lets CSMs save the
 * current filter URL (search + risk + grade + sort + minDrop) as a
 * named view, then re-apply / rename / delete saved views in one click.
 *
 * `currentFilterQuery` is the raw query-string body (no leading "?")
 * already built by `buildHealthCsvQuery` for the CSV button — sharing
 * the builder guarantees "save view" and "Download CSV" stay
 * byte-identical, so what a CSM saved is what their spreadsheet will
 * contain when they re-apply it next Friday.
 */
function SavedViewsMenu({
  currentFilterQuery,
  onApply,
}: {
  currentFilterQuery: string;
  onApply: (filterQuery: string) => void;
}) {
  const { toast } = useToast();
  const query = useCustomerHealthSavedViews();
  const views = query.data?.rows ?? [];
  const limits = query.data?.limits;
  const atCap =
    limits !== undefined && views.length >= limits.maxPerUser;

  // Strip the leading "?" so save / apply round-trips byte-for-byte
  // through the server (which stores the body only).
  const currentBody = currentFilterQuery.startsWith("?")
    ? currentFilterQuery.slice(1)
    : currentFilterQuery;

  // Editing state: which dialog is open and (for rename/delete) the
  // view it's targeting. Single piece of state keeps the JSX simple
  // and prevents two dialogs from racing if the user double-clicks.
  type EditState =
    | { kind: "closed" }
    | { kind: "create" }
    | { kind: "rename"; view: CrmCustomerHealthSavedView }
    | { kind: "delete"; view: CrmCustomerHealthSavedView };
  const [edit, setEdit] = useState<EditState>({ kind: "closed" });

  const create = useCreateCustomerHealthSavedView({
    onSuccess: ({ view }) => {
      toast({
        title: "Saved view created",
        description: `"${view.name}" will reapply these filters in one click.`,
      });
      setEdit({ kind: "closed" });
    },
    onError: (err) => {
      toast({
        variant: "destructive",
        title: "Couldn't save that view",
        description: apiErrorMessage(err, "Please try again."),
      });
    },
  });

  const rename = useUpdateCustomerHealthSavedView({
    onSuccess: ({ view }) => {
      toast({ title: `Renamed to "${view.name}"` });
      setEdit({ kind: "closed" });
    },
    onError: (err) => {
      toast({
        variant: "destructive",
        title: "Couldn't rename that view",
        description: apiErrorMessage(err, "Please try again."),
      });
    },
  });

  const remove = useDeleteCustomerHealthSavedView({
    onSuccess: () => {
      toast({ title: "Saved view deleted" });
      setEdit({ kind: "closed" });
    },
    onError: (err) => {
      toast({
        variant: "destructive",
        title: "Couldn't delete that view",
        description: apiErrorMessage(err, "Please try again."),
      });
    },
  });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            data-testid="button-saved-views-menu"
          >
            <Bookmark className="mr-1.5 h-3.5 w-3.5" />
            Saved views
            {views.length > 0 && (
              <span
                className="ml-1.5 rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground"
                data-testid="saved-views-count"
              >
                {views.length}
              </span>
            )}
            <ChevronDown className="ml-1 h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-72"
          data-testid="saved-views-menu"
        >
          <DropdownMenuLabel>Saved filter views</DropdownMenuLabel>
          <DropdownMenuItem
            onSelect={() => setEdit({ kind: "create" })}
            disabled={atCap}
            data-testid="saved-views-save-current"
          >
            <Plus className="mr-2 h-3.5 w-3.5" />
            Save current filters as…
            {atCap && (
              <span className="ml-auto text-[10px] text-muted-foreground">
                limit reached
              </span>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {query.isLoading ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">
              Loading…
            </div>
          ) : views.length === 0 ? (
            <div
              className="px-2 py-1.5 text-xs text-muted-foreground"
              data-testid="saved-views-empty"
            >
              No saved views yet. Set up your filters, then click "Save
              current filters as…" above.
            </div>
          ) : (
            views.map((view) => (
              <div
                key={view.id}
                className="flex items-center gap-1 px-1"
                data-testid={`saved-view-row-${view.id}`}
              >
                <button
                  type="button"
                  onClick={() => onApply(view.filterQuery)}
                  className="flex-1 truncate rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus:bg-accent focus:outline-none"
                  data-testid={`saved-view-apply-${view.id}`}
                  title={
                    view.filterQuery
                      ? `Apply: ?${view.filterQuery}`
                      : "Apply: (no filters)"
                  }
                >
                  {view.name}
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      aria-label={`More actions for ${view.name}`}
                      data-testid={`saved-view-actions-${view.id}`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onSelect={() =>
                        setEdit({ kind: "rename", view })
                      }
                      data-testid={`saved-view-rename-${view.id}`}
                    >
                      <Pencil className="mr-2 h-3.5 w-3.5" />
                      Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() =>
                        setEdit({ kind: "delete", view })
                      }
                      className="text-rose-600 focus:text-rose-700"
                      data-testid={`saved-view-delete-${view.id}`}
                    >
                      <Trash2 className="mr-2 h-3.5 w-3.5" />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {edit.kind === "create" && (
        <SavedViewNameDialog
          title="Save current filters as a view"
          description="Name this view so you can reapply the same filters in one click later."
          submitLabel={create.isPending ? "Saving…" : "Save view"}
          submitting={create.isPending}
          maxLen={limits?.maxNameLen ?? 80}
          onCancel={() => setEdit({ kind: "closed" })}
          onSubmit={(name) =>
            create.mutate({ name, filterQuery: currentBody })
          }
          testId="dialog-save-view"
        />
      )}
      {edit.kind === "rename" && (
        <SavedViewNameDialog
          title="Rename saved view"
          description={`Change the name of "${edit.view.name}".`}
          submitLabel={rename.isPending ? "Saving…" : "Rename"}
          submitting={rename.isPending}
          initialName={edit.view.name}
          maxLen={limits?.maxNameLen ?? 80}
          onCancel={() => setEdit({ kind: "closed" })}
          onSubmit={(name) =>
            rename.mutate({ id: edit.view.id, name })
          }
          testId="dialog-rename-view"
        />
      )}
      {edit.kind === "delete" && (
        <Dialog open onOpenChange={(o) => !o && setEdit({ kind: "closed" })}>
          <DialogContent data-testid="dialog-delete-view">
            <DialogHeader>
              <DialogTitle>Delete saved view?</DialogTitle>
              <DialogDescription>
                "{edit.view.name}" will be removed. This can't be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setEdit({ kind: "closed" })}
                disabled={remove.isPending}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => remove.mutate({ id: edit.view.id })}
                disabled={remove.isPending}
                data-testid="button-confirm-delete-view"
              >
                {remove.isPending ? "Deleting…" : "Delete view"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/**
 * Shared name-only dialog for "Save current as…" and "Rename". Keeping
 * the two flows in one component prevents the create and rename forms
 * from drifting on validation/UX (trim, max length, submit on Enter).
 */
function SavedViewNameDialog({
  title,
  description,
  submitLabel,
  submitting,
  initialName,
  maxLen,
  onCancel,
  onSubmit,
  testId,
}: {
  title: string;
  description: string;
  submitLabel: string;
  submitting: boolean;
  initialName?: string;
  maxLen: number;
  onCancel: () => void;
  onSubmit: (name: string) => void;
  testId: string;
}) {
  const [name, setName] = useState(initialName ?? "");
  const trimmed = name.trim();
  const canSubmit =
    !submitting && trimmed.length > 0 && trimmed.length <= maxLen;
  return (
    <Dialog open onOpenChange={(o) => !o && !submitting && onCancel()}>
      <DialogContent data-testid={testId}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit) onSubmit(trimmed);
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. QBR — High risk B/C"
            maxLength={maxLen}
            autoFocus
            data-testid="input-saved-view-name"
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            {trimmed.length}/{maxLen}
          </p>
          <DialogFooter className="mt-4">
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!canSubmit}
              data-testid="button-submit-saved-view"
            >
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
