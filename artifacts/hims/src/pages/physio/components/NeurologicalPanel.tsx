import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// ── Structured Observation & Neurological panel (Task #1276) ──────
//
// The `neurological_findings` JSONB column was created for a
// structured neuro exam but the UI only ever wrote the free-text
// posturalFindings / gaitFindings columns, so the wire schema had to
// stay an open passthrough object. This component finally produces a
// concrete shape — deep tendon reflexes, dermatome sensation, and
// myotome strength, each tested per side — so the schema can be
// tightened to mirror it. The interface below is the single source
// of truth shared by the page and (mirrored by) the server schema.

export type ReflexGrade = "0" | "1+" | "2+" | "3+" | "4+";
export type SensationStatus = "normal" | "reduced" | "absent" | "altered";

export interface ReflexEntry {
  reflex: string;
  left: ReflexGrade | null;
  right: ReflexGrade | null;
}

export interface DermatomeEntry {
  level: string;
  left: SensationStatus | null;
  right: SensationStatus | null;
}

export interface MyotomeEntry {
  level: string;
  // Oxford 0–5 motor grade, kept as a number so it round-trips the
  // same way StrengthTestGrid grades do.
  left: number | null;
  right: number | null;
}

export interface NeurologicalFindings {
  reflexes: ReflexEntry[];
  dermatomes: DermatomeEntry[];
  myotomes: MyotomeEntry[];
}

const REFLEX_GRADES: { value: string; label: string }[] = [
  { value: "none", label: "—" },
  { value: "0", label: "0 — Absent" },
  { value: "1+", label: "1+ — Diminished" },
  { value: "2+", label: "2+ — Normal" },
  { value: "3+", label: "3+ — Brisk" },
  { value: "4+", label: "4+ — Clonus" },
];

const SENSATION_STATUSES: { value: string; label: string }[] = [
  { value: "none", label: "—" },
  { value: "normal", label: "Normal" },
  { value: "reduced", label: "Reduced" },
  { value: "absent", label: "Absent" },
  { value: "altered", label: "Altered / paraesthesia" },
];

const MYOTOME_GRADES: { value: string; label: string }[] = [
  { value: "none", label: "—" },
  { value: "0", label: "0 — No contraction" },
  { value: "1", label: "1 — Flicker" },
  { value: "2", label: "2 — Gravity eliminated" },
  { value: "3", label: "3 — Against gravity" },
  { value: "4", label: "4 — Against resistance" },
  { value: "5", label: "5 — Normal" },
];

const DEFAULT_REFLEXES: string[] = [
  "Biceps (C5–C6)",
  "Brachioradialis (C6)",
  "Triceps (C7)",
  "Patellar / Knee (L3–L4)",
  "Achilles / Ankle (S1)",
  "Plantar (Babinski)",
];

const DEFAULT_LEVELS: string[] = [
  "C5",
  "C6",
  "C7",
  "C8",
  "T1",
  "L2",
  "L3",
  "L4",
  "L5",
  "S1",
];

export function getDefaultNeurologicalFindings(): NeurologicalFindings {
  return {
    reflexes: DEFAULT_REFLEXES.map((reflex) => ({ reflex, left: null, right: null })),
    dermatomes: DEFAULT_LEVELS.map((level) => ({ level, left: null, right: null })),
    myotomes: DEFAULT_LEVELS.map((level) => ({ level, left: null, right: null })),
  };
}

export interface NeurologicalPanelProps {
  value: NeurologicalFindings;
  onChange: (next: NeurologicalFindings) => void;
  readOnly?: boolean;
}

export function NeurologicalPanel({ value, onChange, readOnly }: NeurologicalPanelProps) {
  const updateReflex = (idx: number, patch: Partial<ReflexEntry>) => {
    const reflexes = [...value.reflexes];
    reflexes[idx] = { ...reflexes[idx], ...patch };
    onChange({ ...value, reflexes });
  };
  const updateDermatome = (idx: number, patch: Partial<DermatomeEntry>) => {
    const dermatomes = [...value.dermatomes];
    dermatomes[idx] = { ...dermatomes[idx], ...patch };
    onChange({ ...value, dermatomes });
  };
  const updateMyotome = (idx: number, patch: Partial<MyotomeEntry>) => {
    const myotomes = [...value.myotomes];
    myotomes[idx] = { ...myotomes[idx], ...patch };
    onChange({ ...value, myotomes });
  };

  return (
    <div className="space-y-5" data-testid="neuro-panel">
      {/* Deep tendon reflexes */}
      <div className="overflow-x-auto" data-testid="neuro-reflexes">
        <h4 className="text-xs font-semibold mb-1.5">Deep tendon reflexes</h4>
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="text-left px-2 py-1.5 font-medium w-48">Reflex</th>
              <th className="text-left px-2 py-1.5 font-medium w-44">Left</th>
              <th className="text-left px-2 py-1.5 font-medium w-44">Right</th>
            </tr>
          </thead>
          <tbody>
            {value.reflexes.map((row, idx) => (
              <tr key={idx} className="border-b" data-testid={`neuro-reflex-row-${idx}`}>
                <td className="px-2 py-1 font-medium">{row.reflex}</td>
                {(["left", "right"] as const).map((sideKey) => (
                  <td key={sideKey} className="px-1 py-1">
                    {readOnly ? (
                      <span>
                        {row[sideKey] != null
                          ? REFLEX_GRADES.find((g) => g.value === row[sideKey])?.label ?? row[sideKey]
                          : "—"}
                      </span>
                    ) : (
                      <Select
                        value={row[sideKey] ?? "none"}
                        onValueChange={(v) =>
                          updateReflex(idx, {
                            [sideKey]: v === "none" ? null : (v as ReflexGrade),
                          })
                        }
                      >
                        <SelectTrigger
                          className="h-6 text-xs"
                          data-testid={`neuro-reflex-${sideKey}-${idx}`}
                        >
                          <SelectValue placeholder="—" />
                        </SelectTrigger>
                        <SelectContent>
                          {REFLEX_GRADES.map((g) => (
                            <SelectItem key={g.value} value={g.value}>{g.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Dermatomes (sensation) */}
      <div className="overflow-x-auto" data-testid="neuro-dermatomes">
        <h4 className="text-xs font-semibold mb-1.5">Dermatomes — sensation</h4>
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="text-left px-2 py-1.5 font-medium w-48">Level</th>
              <th className="text-left px-2 py-1.5 font-medium w-44">Left</th>
              <th className="text-left px-2 py-1.5 font-medium w-44">Right</th>
            </tr>
          </thead>
          <tbody>
            {value.dermatomes.map((row, idx) => (
              <tr key={idx} className="border-b" data-testid={`neuro-dermatome-row-${idx}`}>
                <td className="px-2 py-1 font-medium">{row.level}</td>
                {(["left", "right"] as const).map((sideKey) => (
                  <td key={sideKey} className="px-1 py-1">
                    {readOnly ? (
                      <span>
                        {row[sideKey] != null
                          ? SENSATION_STATUSES.find((s) => s.value === row[sideKey])?.label ?? row[sideKey]
                          : "—"}
                      </span>
                    ) : (
                      <Select
                        value={row[sideKey] ?? "none"}
                        onValueChange={(v) =>
                          updateDermatome(idx, {
                            [sideKey]: v === "none" ? null : (v as SensationStatus),
                          })
                        }
                      >
                        <SelectTrigger
                          className="h-6 text-xs"
                          data-testid={`neuro-dermatome-${sideKey}-${idx}`}
                        >
                          <SelectValue placeholder="—" />
                        </SelectTrigger>
                        <SelectContent>
                          {SENSATION_STATUSES.map((s) => (
                            <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Myotomes (motor) */}
      <div className="overflow-x-auto" data-testid="neuro-myotomes">
        <h4 className="text-xs font-semibold mb-1.5">Myotomes — motor (Oxford 0–5)</h4>
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="text-left px-2 py-1.5 font-medium w-48">Level</th>
              <th className="text-left px-2 py-1.5 font-medium w-44">Left</th>
              <th className="text-left px-2 py-1.5 font-medium w-44">Right</th>
            </tr>
          </thead>
          <tbody>
            {value.myotomes.map((row, idx) => (
              <tr key={idx} className="border-b" data-testid={`neuro-myotome-row-${idx}`}>
                <td className="px-2 py-1 font-medium">{row.level}</td>
                {(["left", "right"] as const).map((sideKey) => (
                  <td key={sideKey} className="px-1 py-1">
                    {readOnly ? (
                      <span>
                        {row[sideKey] != null
                          ? MYOTOME_GRADES.find((g) => g.value === String(row[sideKey]))?.label ?? row[sideKey]
                          : "—"}
                      </span>
                    ) : (
                      <Select
                        value={row[sideKey] != null ? String(row[sideKey]) : "none"}
                        onValueChange={(v) =>
                          updateMyotome(idx, {
                            [sideKey]: v === "none" ? null : Number(v),
                          })
                        }
                      >
                        <SelectTrigger
                          className="h-6 text-xs"
                          data-testid={`neuro-myotome-${sideKey}-${idx}`}
                        >
                          <SelectValue placeholder="—" />
                        </SelectTrigger>
                        <SelectContent>
                          {MYOTOME_GRADES.map((g) => (
                            <SelectItem key={g.value} value={g.value}>{g.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
