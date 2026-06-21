import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  type BodyRegion,
  regionsForMuscleGroup,
  BODY_REGION_LABELS,
} from "./bodyRegions";

export interface StrengthEntry {
  muscleGroup: string;
  side: "left" | "right" | "bilateral";
  grade: number | null;
  painOnTesting: boolean;
}

export interface StrengthTestGridProps {
  value: StrengthEntry[];
  onChange: (entries: StrengthEntry[]) => void;
  readOnly?: boolean;
  // When provided and non-empty, only muscle groups mapping to these regions
  // are shown by default, with a "Show all muscles" toggle. Null/empty keeps
  // the original behaviour of showing every muscle group.
  relevantRegions?: BodyRegion[] | null;
}

const OXFORD_GRADES: { value: string; label: string }[] = [
  { value: "none", label: "—" },
  { value: "0", label: "0 — No contraction" },
  { value: "1", label: "1 — Flicker" },
  { value: "2", label: "2 — Full ROM (gravity eliminated)" },
  { value: "3", label: "3 — Full ROM (against gravity)" },
  { value: "4", label: "4 — Against moderate resistance" },
  { value: "5", label: "5 — Normal" },
];

const DEFAULT_MUSCLE_GROUPS: { group: string; side: "left" | "right" }[] = [
  { group: "Deltoid", side: "left" },
  { group: "Deltoid", side: "right" },
  { group: "Biceps", side: "left" },
  { group: "Biceps", side: "right" },
  { group: "Triceps", side: "left" },
  { group: "Triceps", side: "right" },
  { group: "Wrist extensors", side: "left" },
  { group: "Wrist extensors", side: "right" },
  { group: "Grip", side: "left" },
  { group: "Grip", side: "right" },
  { group: "Hip flexors", side: "left" },
  { group: "Hip flexors", side: "right" },
  { group: "Quadriceps", side: "left" },
  { group: "Quadriceps", side: "right" },
  { group: "Hamstrings", side: "left" },
  { group: "Hamstrings", side: "right" },
  { group: "Gluteus medius", side: "left" },
  { group: "Gluteus medius", side: "right" },
  { group: "Tibialis anterior", side: "left" },
  { group: "Tibialis anterior", side: "right" },
  { group: "Gastrocnemius", side: "left" },
  { group: "Gastrocnemius", side: "right" },
  { group: "Core / Trunk", side: "left" },
  { group: "Core / Trunk", side: "right" },
];

export function getDefaultStrengthEntries(): StrengthEntry[] {
  return DEFAULT_MUSCLE_GROUPS.map((m) => ({
    muscleGroup: m.group,
    side: m.side,
    grade: null,
    painOnTesting: false,
  }));
}

export function StrengthTestGrid({
  value,
  onChange,
  readOnly,
  relevantRegions,
}: StrengthTestGridProps) {
  const [showAll, setShowAll] = useState(false);

  const update = (idx: number, patch: Partial<StrengthEntry>) => {
    const next = [...value];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };

  const hasFilter = !!relevantRegions && relevantRegions.length > 0;
  const regionSet = new Set(relevantRegions ?? []);

  // Preserve original indices so edits patch the right entry, and never hide a
  // muscle group that already has a grade recorded.
  const indexed = value.map((row, idx) => ({ row, idx }));
  const matchesFilter = (row: StrengthEntry) =>
    regionsForMuscleGroup(row.muscleGroup).some((r) => regionSet.has(r));
  const filtered = hasFilter
    ? indexed.filter(({ row }) => matchesFilter(row) || row.grade !== null || row.painOnTesting)
    : indexed;
  // If the filter would hide everything (e.g. relevant regions map to no
  // muscle group), fall back to showing all so the grid is never empty.
  const showFiltered = hasFilter && !showAll && filtered.length > 0;
  const rows = showFiltered ? filtered : indexed;
  const hiddenCount = indexed.length - filtered.length;

  let lastGroup = "";

  return (
    <div className="overflow-x-auto" data-testid="strength-test-grid">
      {hasFilter && (
        <div
          className="flex items-center justify-between gap-2 pb-2 text-xs flex-wrap"
          data-testid="strength-region-filter"
        >
          <span className="text-muted-foreground">
            {showFiltered ? (
              <>
                Showing{" "}
                {relevantRegions!
                  .map((r) => BODY_REGION_LABELS[r])
                  .join(", ")}{" "}
                — {hiddenCount} other muscle{hiddenCount !== 1 ? "s" : ""} hidden
              </>
            ) : (
              <>Showing all muscles</>
            )}
          </span>
          {(showFiltered || (showAll && filtered.length > 0)) && (
            <button
              type="button"
              onClick={() => setShowAll((s) => !s)}
              className="font-medium text-primary hover:underline"
              data-testid="strength-toggle-show-all"
            >
              {showFiltered ? "Show all muscles" : "Show relevant only"}
            </button>
          )}
        </div>
      )}
      <table className="w-full text-xs border-collapse">
        <thead>
          <tr className="border-b bg-muted/50">
            <th className="text-left px-2 py-1.5 font-medium w-36">Muscle group</th>
            <th className="text-center px-2 py-1.5 font-medium w-16">Side</th>
            <th className="text-left px-2 py-1.5 font-medium w-56">Oxford grade (0–5)</th>
            <th className="text-center px-2 py-1.5 font-medium w-14">Pain</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, idx }) => {
            const showGroup = row.muscleGroup !== lastGroup;
            lastGroup = row.muscleGroup;
            const isWeak = row.grade !== null && row.grade < 3;
            return (
              <tr
                key={idx}
                className={`border-b ${isWeak ? "bg-amber-50 dark:bg-amber-950/20" : ""}`}
                data-testid={`strength-row-${idx}`}
              >
                <td className="px-2 py-1 font-medium">
                  {showGroup ? row.muscleGroup : ""}
                </td>
                <td className="px-2 py-1 text-center text-muted-foreground capitalize">
                  {row.side === "bilateral" ? "Bilateral" : row.side === "left" ? "L" : "R"}
                </td>
                <td className="px-1 py-1">
                  {readOnly ? (
                    <span>{row.grade !== null ? OXFORD_GRADES.find((g) => g.value === String(row.grade))?.label ?? row.grade : "—"}</span>
                  ) : (
                    <Select
                      value={row.grade !== null ? String(row.grade) : "none"}
                      onValueChange={(v) => update(idx, { grade: v === "none" ? null : Number(v) })}
                    >
                      <SelectTrigger className="h-6 text-xs" data-testid={`strength-grade-${idx}`}>
                        <SelectValue placeholder="—" />
                      </SelectTrigger>
                      <SelectContent>
                        {OXFORD_GRADES.map((g) => (
                          <SelectItem key={g.value} value={g.value}>{g.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </td>
                <td className="px-2 py-1 text-center">
                  {readOnly ? (
                    row.painOnTesting ? "✓" : "—"
                  ) : (
                    <input
                      type="checkbox"
                      checked={row.painOnTesting}
                      onChange={(e) => update(idx, { painOnTesting: e.target.checked })}
                      data-testid={`strength-pain-${idx}`}
                    />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
