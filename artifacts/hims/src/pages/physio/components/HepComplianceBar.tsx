/**
 * HepComplianceBar — Task #1009.
 *
 * Renders a small calendar strip showing the patient's HEP adherence
 * over a configurable trailing window (default 7 days). Each day cell
 * is colored by the highest-quality compliance log on that date:
 *   green  → done
 *   amber  → partial
 *   red    → not_done
 *   slate  → no log for that day (missed reporting, not the same as
 *            "not done" — surfaced as a hollow circle)
 *
 * Used in three places:
 *  • HEP Builder header (therapist view of the most recent program)
 *  • Patient HEP Portal home (lets the patient see their streak)
 *  • Patient Progress View (alongside outcome chart)
 */
import type { PhysioHepComplianceLog } from "@/lib/physio-api";
import { cn } from "@/lib/utils";

export interface HepComplianceBarProps {
  logs: PhysioHepComplianceLog[];
  /** Number of trailing days to render. Defaults to 7. */
  days?: number;
  /** End date for the strip (inclusive); defaults to today. */
  endDate?: Date;
  className?: string;
  /** Smaller cells for inline use. */
  size?: "sm" | "md";
  /** Hide the legend at the bottom. */
  hideLegend?: boolean;
  testId?: string;
}

type Bucket = "done" | "partial" | "not_done" | "missing";

const RANK: Record<Bucket, number> = {
  missing: 0,
  not_done: 1,
  partial: 2,
  done: 3,
};

function bucketFor(log: PhysioHepComplianceLog): Bucket {
  switch (log.overallCompliance) {
    case "done":
      return "done";
    case "partial":
      return "partial";
    case "not_done":
      return "not_done";
    default:
      return "missing";
  }
}

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function dayLabel(d: Date): string {
  return d.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 1);
}

export function HepComplianceBar({
  logs,
  days = 7,
  endDate,
  className,
  size = "md",
  hideLegend,
  testId,
}: HepComplianceBarProps) {
  const end = endDate ?? new Date();
  const tid = testId ?? "hep-compliance-bar";
  // index logs by date, keeping the highest-quality bucket per day
  const byDate = new Map<string, Bucket>();
  for (const log of logs) {
    const next = bucketFor(log);
    const prev = byDate.get(log.logDate);
    if (!prev || RANK[next] > RANK[prev]) byDate.set(log.logDate, next);
  }
  const cells: { date: Date; key: string; bucket: Bucket }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(end.getDate() - i);
    const key = fmtDate(d);
    cells.push({ date: d, key, bucket: byDate.get(key) ?? "missing" });
  }
  const completed = cells.filter((c) => c.bucket === "done").length;
  const partial = cells.filter((c) => c.bucket === "partial").length;
  const adherenceRate = days === 0 ? 0 : Math.round(((completed + 0.5 * partial) / days) * 100);
  const cellSize = size === "sm" ? "h-6 w-6 text-[10px]" : "h-9 w-9 text-xs";

  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid={tid}>
      <div className="flex items-center justify-between">
        <div className="text-xs text-muted-foreground">
          Last {days} day{days === 1 ? "" : "s"}
        </div>
        <div className="text-xs font-medium" data-testid={`${tid}-rate`}>
          {adherenceRate}% adherence
        </div>
      </div>
      <div className="flex items-end gap-1.5" role="group" aria-label="HEP daily compliance">
        {cells.map((c) => (
          <div key={c.key} className="flex flex-col items-center gap-1">
            <div
              className={cn(
                "rounded-md flex items-center justify-center font-medium border",
                cellSize,
                c.bucket === "done" && "bg-emerald-100 border-emerald-300 text-emerald-800",
                c.bucket === "partial" && "bg-amber-100 border-amber-300 text-amber-800",
                c.bucket === "not_done" && "bg-rose-100 border-rose-300 text-rose-800",
                c.bucket === "missing" && "bg-slate-50 border-dashed border-slate-300 text-slate-400",
              )}
              title={`${c.key} — ${labelFor(c.bucket)}`}
              data-testid={`${tid}-day-${c.key}`}
              data-bucket={c.bucket}
            >
              {c.date.getDate()}
            </div>
            <span className="text-[10px] text-muted-foreground" aria-hidden>
              {dayLabel(c.date)}
            </span>
          </div>
        ))}
      </div>
      {!hideLegend && (
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
          <Legend color="bg-emerald-200 border-emerald-300" label="Done" />
          <Legend color="bg-amber-200 border-amber-300" label="Partial" />
          <Legend color="bg-rose-200 border-rose-300" label="Missed" />
          <Legend color="bg-slate-50 border-dashed border-slate-300" label="No log" />
        </div>
      )}
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={cn("inline-block h-3 w-3 rounded border", color)} />
      {label}
    </span>
  );
}

function labelFor(b: Bucket): string {
  switch (b) {
    case "done":
      return "Completed";
    case "partial":
      return "Partial";
    case "not_done":
      return "Not done";
    case "missing":
      return "No log";
  }
}
