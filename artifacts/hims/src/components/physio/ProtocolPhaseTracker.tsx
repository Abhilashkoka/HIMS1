import { Check, CircleDashed, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PhysioProtocolPhase } from "@/lib/physio-api";

export interface ProtocolPhaseTrackerProps {
  phases: PhysioProtocolPhase[];
  currentPhase: number;
  pendingPhase?: number | null;
  postOpDay?: number | null;
  className?: string;
  onSelect?: (phaseNumber: number) => void;
  selectedPhase?: number | null;
  /**
   * Phase progression criteria the physio has marked complete. The criteria
   * checklist is rendered for the current/selected phase using the phase's
   * `progressionCriteria` array; entries appearing in this set render as
   * complete (check), others render as unmet (dashed circle).
   */
  criteriaMet?: string[];
  /**
   * If false (default), the criteria checklist always renders read-only.
   * If true, items become clickable and `onCriteriaToggle` is fired.
   */
  criteriaInteractive?: boolean;
  onCriteriaToggle?: (criterion: string, met: boolean) => void;
}

function asStringArray(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .map((v) => (typeof v === "string" ? v : v && typeof v === "object" && "label" in (v as any) ? String((v as any).label ?? "") : String(v ?? "")))
      .filter((s) => s.trim().length > 0);
  }
  if (typeof value === "string") {
    return value.split(/\r?\n|;|,/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export function ProtocolPhaseTracker({
  phases,
  currentPhase,
  pendingPhase,
  postOpDay,
  className,
  onSelect,
  selectedPhase,
  criteriaMet,
  criteriaInteractive,
  onCriteriaToggle,
}: ProtocolPhaseTrackerProps) {
  if (!phases || phases.length === 0) {
    return (
      <div
        className={cn("rounded-md border bg-muted/30 px-4 py-3 text-xs text-muted-foreground", className)}
        data-testid="protocol-phase-tracker-empty"
      >
        No rehab protocol phases assigned yet.
      </div>
    );
  }

  const focusPhase =
    phases.find((p) => p.phaseNumber === (selectedPhase ?? currentPhase)) ?? null;
  const focusCriteria = asStringArray(focusPhase?.progressionCriteria);
  const metSet = new Set((criteriaMet ?? []).map((s) => s.toLowerCase()));

  return (
    <div
      className={cn("rounded-md border bg-card p-4", className)}
      data-testid="protocol-phase-tracker"
    >
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-medium">Rehab Protocol Phases</h3>
        {typeof postOpDay === "number" && (
          <span className="text-[11px] text-muted-foreground" data-testid="phase-tracker-pod">
            POD {postOpDay}
          </span>
        )}
      </div>

      <ol className="grid gap-2" style={{ gridTemplateColumns: `repeat(${phases.length}, minmax(0, 1fr))` }}>
        {phases.map((phase) => {
          const isComplete = phase.phaseNumber < currentPhase;
          const isCurrent = phase.phaseNumber === currentPhase;
          const isPending = pendingPhase != null && phase.phaseNumber === pendingPhase;
          const isSelected = selectedPhase != null && phase.phaseNumber === selectedPhase;
          const isFuture = phase.phaseNumber > currentPhase && !isPending;
          const interactive = typeof onSelect === "function";
          return (
            <li key={phase.id} className="min-w-0">
              <button
                type="button"
                onClick={interactive ? () => onSelect!(phase.phaseNumber) : undefined}
                disabled={!interactive}
                data-testid={`phase-step-${phase.phaseNumber}`}
                className={cn(
                  "group w-full rounded-md border p-2 text-left transition-all",
                  isComplete && "border-emerald-300 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/30",
                  isCurrent && "border-primary bg-primary/5 ring-2 ring-primary/20",
                  isPending && !isCurrent && "border-amber-400 bg-amber-50/70 dark:border-amber-700 dark:bg-amber-950/30",
                  isFuture && "border-dashed border-border bg-muted/20",
                  isSelected && !isCurrent && "ring-2 ring-primary/40",
                  interactive && "cursor-pointer hover:border-primary/60",
                  !interactive && "cursor-default",
                )}
              >
                <div className="mb-1 flex items-center gap-1.5">
                  <span
                    className={cn(
                      "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
                      isComplete && "bg-emerald-500 text-white",
                      isCurrent && "bg-primary text-primary-foreground",
                      isPending && !isCurrent && "bg-amber-500 text-white",
                      isFuture && "bg-muted text-muted-foreground",
                    )}
                  >
                    {isComplete ? <Check className="h-3 w-3" /> : phase.phaseNumber}
                  </span>
                  <span className="truncate text-xs font-medium">
                    {phase.phaseName ?? `Phase ${phase.phaseNumber}`}
                  </span>
                  {isPending && !isCurrent && (
                    <Lock className="h-3 w-3 text-amber-600 ml-auto shrink-0" aria-label="Pending sign-off" />
                  )}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {phase.phaseStartDay != null && phase.phaseEndDay != null
                    ? `Day ${phase.phaseStartDay}–${phase.phaseEndDay}`
                    : phase.phaseStartDay != null
                      ? `From day ${phase.phaseStartDay}`
                      : "—"}
                </div>
                <div className="mt-1 text-[10px] uppercase tracking-wide">
                  {isComplete && <span className="text-emerald-700 dark:text-emerald-300">Complete</span>}
                  {isCurrent && <span className="text-primary">Current</span>}
                  {isPending && !isCurrent && (
                    <span className="text-amber-700 dark:text-amber-300">Pending sign-off</span>
                  )}
                  {isFuture && <span className="text-muted-foreground">Upcoming</span>}
                </div>
              </button>
            </li>
          );
        })}
      </ol>

      {focusPhase && (
        <div
          className="mt-3 rounded-md border bg-muted/20 p-3"
          data-testid={`phase-criteria-${focusPhase.phaseNumber}`}
        >
          <div className="mb-2 text-[11px] uppercase tracking-wide text-muted-foreground">
            {focusPhase.phaseName ?? `Phase ${focusPhase.phaseNumber}`} — progression criteria
          </div>
          {focusCriteria.length === 0 ? (
            <p className="text-xs text-muted-foreground">No advancement criteria defined for this phase.</p>
          ) : (
            <ul className="space-y-1.5">
              {focusCriteria.map((c, i) => {
                const met = metSet.has(c.toLowerCase());
                const interactive = !!criteriaInteractive && typeof onCriteriaToggle === "function";
                return (
                  <li key={`${focusPhase.id}-${i}`}>
                    <button
                      type="button"
                      onClick={interactive ? () => onCriteriaToggle!(c, !met) : undefined}
                      disabled={!interactive}
                      data-testid={`criterion-${i}`}
                      className={cn(
                        "flex w-full items-start gap-2 rounded px-1.5 py-1 text-left text-xs",
                        interactive && "cursor-pointer hover:bg-muted/40",
                        !interactive && "cursor-default",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full",
                          met ? "bg-emerald-500 text-white" : "border border-muted-foreground/40 bg-background text-muted-foreground",
                        )}
                      >
                        {met ? <Check className="h-2.5 w-2.5" /> : <CircleDashed className="h-2.5 w-2.5" />}
                      </span>
                      <span className={cn(met ? "text-foreground" : "text-muted-foreground")}>{c}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
