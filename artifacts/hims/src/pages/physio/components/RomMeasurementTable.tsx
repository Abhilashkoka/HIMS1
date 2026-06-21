import { useState } from "react";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  type BodyRegion,
  regionForJoint,
  BODY_REGION_LABELS,
} from "./bodyRegions";

export interface RomEntry {
  joint: string;
  plane: string;
  activeRom: number | null;
  passiveRom: number | null;
  endFeel: string;
  painOnMovement: boolean;
}

export interface RomMeasurementTableProps {
  value: RomEntry[];
  onChange: (entries: RomEntry[]) => void;
  readOnly?: boolean;
  // When provided and non-empty, only joints mapping to these regions are
  // shown by default, with a "Show all joints" toggle to reveal the rest.
  // Null/empty keeps the original behaviour of showing every joint.
  relevantRegions?: BodyRegion[] | null;
}

const DEFAULT_JOINTS: { joint: string; plane: string; normal: number }[] = [
  { joint: "Cervical", plane: "Flexion", normal: 50 },
  { joint: "Cervical", plane: "Extension", normal: 60 },
  { joint: "Cervical", plane: "Lat. Flexion L", normal: 45 },
  { joint: "Cervical", plane: "Lat. Flexion R", normal: 45 },
  { joint: "Cervical", plane: "Rotation L", normal: 80 },
  { joint: "Cervical", plane: "Rotation R", normal: 80 },
  { joint: "Shoulder", plane: "Flexion", normal: 180 },
  { joint: "Shoulder", plane: "Extension", normal: 60 },
  { joint: "Shoulder", plane: "Abduction", normal: 180 },
  { joint: "Shoulder", plane: "Int. Rotation", normal: 70 },
  { joint: "Shoulder", plane: "Ext. Rotation", normal: 90 },
  { joint: "Elbow", plane: "Flexion", normal: 150 },
  { joint: "Elbow", plane: "Extension", normal: 0 },
  { joint: "Wrist", plane: "Flexion", normal: 80 },
  { joint: "Wrist", plane: "Extension", normal: 70 },
  { joint: "Lumbar", plane: "Flexion", normal: 60 },
  { joint: "Lumbar", plane: "Extension", normal: 25 },
  { joint: "Lumbar", plane: "Lat. Flexion L", normal: 25 },
  { joint: "Lumbar", plane: "Lat. Flexion R", normal: 25 },
  { joint: "Hip", plane: "Flexion", normal: 120 },
  { joint: "Hip", plane: "Extension", normal: 30 },
  { joint: "Hip", plane: "Abduction", normal: 45 },
  { joint: "Hip", plane: "Int. Rotation", normal: 35 },
  { joint: "Hip", plane: "Ext. Rotation", normal: 45 },
  { joint: "Knee", plane: "Flexion", normal: 135 },
  { joint: "Knee", plane: "Extension", normal: 0 },
  { joint: "Ankle", plane: "Dorsiflexion", normal: 20 },
  { joint: "Ankle", plane: "Plantarflexion", normal: 50 },
];

const END_FEEL_OPTIONS = [
  { value: "none", label: "—" },
  { value: "firm", label: "Firm" },
  { value: "hard", label: "Hard" },
  { value: "soft", label: "Soft" },
  { value: "empty", label: "Empty" },
  { value: "springy", label: "Springy block" },
  { value: "spasm", label: "Muscle spasm" },
];

export function getDefaultRomEntries(): RomEntry[] {
  return DEFAULT_JOINTS.map((j) => ({
    joint: j.joint,
    plane: j.plane,
    activeRom: null,
    passiveRom: null,
    endFeel: "none",
    painOnMovement: false,
  }));
}

export function RomMeasurementTable({
  value,
  onChange,
  readOnly,
  relevantRegions,
}: RomMeasurementTableProps) {
  const [showAll, setShowAll] = useState(false);

  const update = (idx: number, patch: Partial<RomEntry>) => {
    const next = [...value];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };

  const clampDeg = (v: string): number | null => {
    if (v === "") return null;
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(180, Math.round(n)));
  };

  const normalFor = (joint: string, plane: string): number | null => {
    const match = DEFAULT_JOINTS.find((j) => j.joint === joint && j.plane === plane);
    return match?.normal ?? null;
  };

  const hasFilter = !!relevantRegions && relevantRegions.length > 0;
  const regionSet = new Set(relevantRegions ?? []);

  // Keep original indices so edits patch the right entry, and so a row that
  // already has data is never hidden (the clinician must always see what they
  // recorded). Rows are { row, idx }.
  const indexed = value.map((row, idx) => ({ row, idx }));
  const matchesFilter = (row: RomEntry) => {
    const region = regionForJoint(row.joint);
    return region !== null && regionSet.has(region);
  };
  const hasData = (row: RomEntry) =>
    row.activeRom !== null ||
    row.passiveRom !== null ||
    (row.endFeel !== "" && row.endFeel !== "none") ||
    row.painOnMovement;
  const filtered = hasFilter
    ? indexed.filter(({ row }) => matchesFilter(row) || hasData(row))
    : indexed;
  // If the filter would hide everything (e.g. relevant regions map to no ROM
  // joint), fall back to showing all so the table is never empty.
  const showFiltered = hasFilter && !showAll && filtered.length > 0;
  const rows = showFiltered ? filtered : indexed;
  const hiddenCount = indexed.length - filtered.length;

  let lastJoint = "";

  return (
    <div className="overflow-x-auto" data-testid="rom-measurement-table">
      {hasFilter && (
        <div
          className="flex items-center justify-between gap-2 pb-2 text-xs flex-wrap"
          data-testid="rom-region-filter"
        >
          <span className="text-muted-foreground">
            {showFiltered ? (
              <>
                Showing{" "}
                {relevantRegions!
                  .map((r) => BODY_REGION_LABELS[r])
                  .join(", ")}{" "}
                — {hiddenCount} other joint{hiddenCount !== 1 ? "s" : ""} hidden
              </>
            ) : (
              <>Showing all joints</>
            )}
          </span>
          {(showFiltered || (showAll && filtered.length > 0)) && (
            <button
              type="button"
              onClick={() => setShowAll((s) => !s)}
              className="font-medium text-primary hover:underline"
              data-testid="rom-toggle-show-all"
            >
              {showFiltered ? "Show all joints" : "Show relevant only"}
            </button>
          )}
        </div>
      )}
      <table className="w-full text-xs border-collapse">
        <thead>
          <tr className="border-b bg-muted/50">
            <th className="text-left px-2 py-1.5 font-medium w-24">Joint</th>
            <th className="text-left px-2 py-1.5 font-medium w-28">Plane</th>
            <th className="text-center px-2 py-1.5 font-medium w-20">Active (°)</th>
            <th className="text-center px-2 py-1.5 font-medium w-20">Passive (°)</th>
            <th className="text-center px-2 py-1.5 font-medium w-20">Normal (°)</th>
            <th className="text-left px-2 py-1.5 font-medium w-28">End feel</th>
            <th className="text-center px-2 py-1.5 font-medium w-14">Pain</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, idx }) => {
            const showJoint = row.joint !== lastJoint;
            lastJoint = row.joint;
            const norm = normalFor(row.joint, row.plane);
            const isReduced =
              row.activeRom !== null && norm !== null && row.activeRom < norm * 0.75;
            return (
              <tr
                key={idx}
                className={`border-b ${isReduced ? "bg-amber-50 dark:bg-amber-950/20" : ""}`}
                data-testid={`rom-row-${idx}`}
              >
                <td className="px-2 py-1 font-medium">
                  {showJoint ? row.joint : ""}
                </td>
                <td className="px-2 py-1 text-muted-foreground">{row.plane}</td>
                <td className="px-1 py-1">
                  {readOnly ? (
                    <span className="block text-center">{row.activeRom ?? "—"}</span>
                  ) : (
                    <Input
                      type="number"
                      min={0}
                      max={180}
                      className="h-6 text-xs text-center w-16 mx-auto"
                      value={row.activeRom ?? ""}
                      onChange={(e) => update(idx, { activeRom: clampDeg(e.target.value) })}
                      data-testid={`rom-active-${idx}`}
                    />
                  )}
                </td>
                <td className="px-1 py-1">
                  {readOnly ? (
                    <span className="block text-center">{row.passiveRom ?? "—"}</span>
                  ) : (
                    <Input
                      type="number"
                      min={0}
                      max={180}
                      className="h-6 text-xs text-center w-16 mx-auto"
                      value={row.passiveRom ?? ""}
                      onChange={(e) => update(idx, { passiveRom: clampDeg(e.target.value) })}
                      data-testid={`rom-passive-${idx}`}
                    />
                  )}
                </td>
                <td className="px-2 py-1 text-center text-muted-foreground">
                  {norm ?? "—"}
                </td>
                <td className="px-1 py-1">
                  {readOnly ? (
                    <span>{row.endFeel || "—"}</span>
                  ) : (
                    <Select
                      value={row.endFeel}
                      onValueChange={(v) => update(idx, { endFeel: v })}
                    >
                      <SelectTrigger className="h-6 text-xs w-24" data-testid={`rom-endfeel-${idx}`}>
                        <SelectValue placeholder="—" />
                      </SelectTrigger>
                      <SelectContent>
                        {END_FEEL_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </td>
                <td className="px-2 py-1 text-center">
                  {readOnly ? (
                    row.painOnMovement ? "✓" : "—"
                  ) : (
                    <input
                      type="checkbox"
                      checked={row.painOnMovement}
                      onChange={(e) => update(idx, { painOnMovement: e.target.checked })}
                      data-testid={`rom-pain-${idx}`}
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
