/**
 * Shared visual primitives reused by all CRM pages.  These are tiny
 * wrappers around the design-system components so each page stays
 * declarative.
 */
import { type ReactNode } from "react";
import { Loader2, AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { ApiError } from "@/lib/crm/api";

/**
 * Returns the human-readable error message from a thrown value, preferring
 * `ApiError.body.error` when available.  Centralises what every dialog
 * used to do inline with `(err as any).body?.error`.
 */
export function apiErrorMessage(err: unknown, fallback = "Save failed"): string {
  if (err instanceof ApiError) {
    return err.body.error || fallback;
  }
  if (err instanceof Error) {
    return err.message || fallback;
  }
  return fallback;
}

/** Returns server-side per-field validation errors, or null. */
export function apiFieldErrors(err: unknown): Record<string, string> | null {
  if (err instanceof ApiError) {
    return err.body.fields ?? null;
  }
  return null;
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-border bg-background/95 px-6 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1 className="text-xl font-semibold leading-tight text-foreground" data-testid="page-title">
          {title}
        </h1>
        {description && (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex-1 overflow-auto px-6 py-4", className)}>{children}</div>;
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 text-muted-foreground">
      <Loader2 className="h-5 w-5 animate-spin" />
      <p className="text-sm">{label}</p>
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const e = error as ApiError | Error | null;
  const message = (e as ApiError | null)?.body?.error || (e as Error | null)?.message || "Something went wrong";
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-destructive/30 bg-destructive/5 py-8 text-center">
      <AlertCircle className="h-5 w-5 text-destructive" />
      <p className="text-sm font-medium text-destructive">{message}</p>
      {onRetry && (
        <button
          onClick={onRetry}
          className="rounded-md border border-destructive/40 px-3 py-1 text-xs font-medium text-destructive hover:bg-destructive/10"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-md border border-dashed border-border py-10 text-center">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {description && <p className="text-xs text-muted-foreground max-w-sm">{description}</p>}
      {action}
    </div>
  );
}

const STATUS_TONES: Record<string, string> = {
  new: "bg-sky-100 text-sky-700",
  contacted: "bg-blue-100 text-blue-700",
  qualified: "bg-emerald-100 text-emerald-700",
  unqualified: "bg-rose-100 text-rose-700",
  converted: "bg-violet-100 text-violet-700",
  open: "bg-blue-100 text-blue-700",
  won: "bg-emerald-100 text-emerald-700",
  lost: "bg-rose-100 text-rose-700",
  draft: "bg-slate-100 text-slate-700",
  sent: "bg-blue-100 text-blue-700",
  accepted: "bg-emerald-100 text-emerald-700",
  rejected: "bg-rose-100 text-rose-700",
  active: "bg-emerald-100 text-emerald-700",
  paused: "bg-amber-100 text-amber-700",
  completed: "bg-violet-100 text-violet-700",
  pending: "bg-slate-100 text-slate-700",
  in_progress: "bg-blue-100 text-blue-700",
  cancelled: "bg-rose-100 text-rose-700",
};

export function StatusBadge({ value }: { value?: string | null }) {
  const v = (value || "—").toLowerCase();
  return (
    <Badge className={cn("font-normal", STATUS_TONES[v] || "bg-muted text-muted-foreground")}
           variant="secondary">
      {value || "—"}
    </Badge>
  );
}

export function formatMoney(value: number | string | null | undefined, currency = "INR") {
  if (value === null || value === undefined || value === "") return "—";
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return "—";
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(n);
  } catch {
    return `${currency} ${n.toLocaleString()}`;
  }
}

export function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleDateString();
  } catch {
    return value;
  }
}

/**
 * Returns a short relative phrase comparing the given date (interpreted as
 * a calendar day in the viewer's local timezone) against today — e.g.
 * `"in 28 days"`, `"renews today"`, or `"overdue by 3 days"`. Designed for
 * renewal-style countdowns where the date is a deadline, not a timestamp.
 *
 * Returns `null` when the value is missing or unparseable so callers can
 * decide whether to render anything at all.
 */
export function formatRelativeDays(value: string | null | undefined): string | null {
  if (!value) return null;
  const target = new Date(value);
  if (Number.isNaN(target.getTime())) return null;
  // Compare at day granularity in local time to avoid off-by-one issues
  // around midnight / DST transitions.
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const diffDays = Math.round((startOfDay(target) - startOfDay(new Date())) / MS_PER_DAY);
  if (diffDays === 0) return "renews today";
  if (diffDays > 0) return `in ${diffDays} day${diffDays === 1 ? "" : "s"}`;
  const overdue = -diffDays;
  return `overdue by ${overdue} day${overdue === 1 ? "" : "s"}`;
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
}

/**
 * Surfaces server-side validation errors from the standard error envelope
 * directly under the corresponding form field.  Falls back to nothing when
 * the error doesn't pertain to this field.
 */
export function FieldError({ name, error }: { name: string; error: unknown }) {
  const fields = (error as ApiError | null)?.body?.fields;
  const message = fields && fields[name];
  if (!message) return null;
  return <p className="mt-1 text-xs text-destructive">{message}</p>;
}
