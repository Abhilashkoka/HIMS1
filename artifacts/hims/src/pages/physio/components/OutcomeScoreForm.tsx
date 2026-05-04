import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { OutcomeScoreName } from "@/lib/physio-api";

export interface OutcomeScoreEntry {
  scoreName: OutcomeScoreName;
  rawScore: number | null;
  maxScore: number | null;
  percentageScore: number | null;
  severity: string;
}

export interface OutcomeScoreFormProps {
  value: OutcomeScoreEntry[];
  onChange: (entries: OutcomeScoreEntry[]) => void;
  readOnly?: boolean;
}

const SCORE_TOOLS: {
  name: OutcomeScoreName;
  label: string;
  maxDefault: number;
  severityFn: (pct: number) => string;
}[] = [
  {
    name: "NPRS",
    label: "Numeric Pain Rating Scale",
    maxDefault: 10,
    severityFn: (pct) =>
      pct <= 30 ? "Mild" : pct <= 60 ? "Moderate" : "Severe",
  },
  {
    name: "KOOS",
    label: "Knee Injury & Osteoarthritis Outcome Score",
    maxDefault: 100,
    severityFn: (pct) =>
      pct >= 75 ? "Normal" : pct >= 50 ? "Mild" : pct >= 25 ? "Moderate" : "Severe",
  },
  {
    name: "HOOS",
    label: "Hip Disability & Osteoarthritis Outcome Score",
    maxDefault: 100,
    severityFn: (pct) =>
      pct >= 75 ? "Normal" : pct >= 50 ? "Mild" : pct >= 25 ? "Moderate" : "Severe",
  },
  {
    name: "OKS",
    label: "Oxford Knee Score",
    maxDefault: 48,
    severityFn: (pct) =>
      pct >= 83 ? "Satisfactory" : pct >= 58 ? "Mild-Moderate" : pct >= 42 ? "Moderate-Severe" : "Severe",
  },
  {
    name: "DASH",
    label: "Disabilities of the Arm, Shoulder and Hand",
    maxDefault: 100,
    severityFn: (pct) =>
      pct <= 20 ? "Minimal" : pct <= 40 ? "Mild" : pct <= 60 ? "Moderate" : "Severe",
  },
  {
    name: "NDI",
    label: "Neck Disability Index",
    maxDefault: 50,
    severityFn: (pct) =>
      pct <= 20 ? "Minimal" : pct <= 40 ? "Mild" : pct <= 60 ? "Moderate" : pct <= 80 ? "Severe" : "Complete",
  },
  {
    name: "ODI",
    label: "Oswestry Disability Index",
    maxDefault: 50,
    severityFn: (pct) =>
      pct <= 20 ? "Minimal" : pct <= 40 ? "Moderate" : pct <= 60 ? "Severe" : "Crippled",
  },
  {
    name: "LEFS",
    label: "Lower Extremity Functional Scale",
    maxDefault: 80,
    severityFn: (pct) =>
      pct >= 75 ? "Minimal difficulty" : pct >= 50 ? "Moderate difficulty" : "Significant difficulty",
  },
  {
    name: "BBS",
    label: "Berg Balance Scale",
    maxDefault: 56,
    severityFn: (pct) =>
      pct >= 75 ? "Low fall risk" : pct >= 50 ? "Medium fall risk" : "High fall risk",
  },
  {
    name: "WOMAC",
    label: "Western Ontario & McMaster Universities Index",
    maxDefault: 96,
    severityFn: (pct) =>
      pct <= 25 ? "Mild" : pct <= 50 ? "Moderate" : pct <= 75 ? "Severe" : "Extreme",
  },
  {
    name: "Barthel",
    label: "Barthel Index (ADL)",
    maxDefault: 100,
    severityFn: (pct) =>
      pct >= 80 ? "Independent" : pct >= 60 ? "Mild dependence" : pct >= 40 ? "Moderate dependence" : "Severe dependence",
  },
  {
    name: "MAS",
    label: "Modified Ashworth Scale",
    maxDefault: 4,
    severityFn: (pct) =>
      pct <= 25 ? "No increase" : pct <= 50 ? "Slight increase" : pct <= 75 ? "More marked" : "Considerable/rigid",
  },
  {
    name: "PSFS",
    label: "Patient-Specific Functional Scale",
    maxDefault: 10,
    severityFn: (pct) =>
      pct >= 70 ? "Good function" : pct >= 40 ? "Moderate limitation" : "Significant limitation",
  },
  {
    name: "TUG",
    label: "Timed Up and Go (seconds)",
    maxDefault: 30,
    severityFn: (pct) =>
      pct <= 33 ? "Normal" : pct <= 67 ? "Moderate risk" : "High fall risk",
  },
];

function computeSeverity(name: OutcomeScoreName, raw: number, max: number): string {
  const tool = SCORE_TOOLS.find((t) => t.name === name);
  if (!tool || max === 0) return "";
  const pct = (raw / max) * 100;
  return tool.severityFn(pct);
}

const SEVERITY_COLORS: Record<string, string> = {
  Mild: "bg-emerald-100 text-emerald-800",
  Minimal: "bg-emerald-100 text-emerald-800",
  Normal: "bg-emerald-100 text-emerald-800",
  "Minimal difficulty": "bg-emerald-100 text-emerald-800",
  "Good function": "bg-emerald-100 text-emerald-800",
  Independent: "bg-emerald-100 text-emerald-800",
  "No increase": "bg-emerald-100 text-emerald-800",
  Satisfactory: "bg-emerald-100 text-emerald-800",
  "Low fall risk": "bg-emerald-100 text-emerald-800",
  Moderate: "bg-amber-100 text-amber-800",
  "Mild-Moderate": "bg-amber-100 text-amber-800",
  "Moderate difficulty": "bg-amber-100 text-amber-800",
  "Moderate limitation": "bg-amber-100 text-amber-800",
  "Mild dependence": "bg-amber-100 text-amber-800",
  "Slight increase": "bg-amber-100 text-amber-800",
  "Medium fall risk": "bg-amber-100 text-amber-800",
  "Moderate risk": "bg-amber-100 text-amber-800",
  "Moderate dependence": "bg-amber-100 text-amber-800",
  "Moderate-Severe": "bg-orange-100 text-orange-800",
  Severe: "bg-red-100 text-red-800",
  "Significant difficulty": "bg-red-100 text-red-800",
  "Significant limitation": "bg-red-100 text-red-800",
  "Severe dependence": "bg-red-100 text-red-800",
  "More marked": "bg-orange-100 text-orange-800",
  "High fall risk": "bg-red-100 text-red-800",
  Crippled: "bg-red-100 text-red-800",
  Complete: "bg-red-100 text-red-800",
  Extreme: "bg-red-100 text-red-800",
  "Considerable/rigid": "bg-red-100 text-red-800",
};

export function OutcomeScoreForm({ value, onChange, readOnly }: OutcomeScoreFormProps) {
  const [addingTool, setAddingTool] = useState<OutcomeScoreName | "">("");

  const usedTools = new Set(value.map((e) => e.scoreName));
  const availableTools = SCORE_TOOLS.filter((t) => !usedTools.has(t.name));

  const addScore = () => {
    if (!addingTool) return;
    const tool = SCORE_TOOLS.find((t) => t.name === addingTool);
    if (!tool) return;
    onChange([
      ...value,
      {
        scoreName: tool.name,
        rawScore: null,
        maxScore: tool.maxDefault,
        percentageScore: null,
        severity: "",
      },
    ]);
    setAddingTool("");
  };

  const updateScore = (idx: number, rawStr: string) => {
    const next = [...value];
    const raw = rawStr === "" ? null : Number(rawStr);
    const max = next[idx].maxScore ?? 0;
    const pct = raw !== null && max > 0 ? Math.round((raw / max) * 100) : null;
    const severity = raw !== null && max > 0 ? computeSeverity(next[idx].scoreName, raw, max) : "";
    next[idx] = { ...next[idx], rawScore: raw, percentageScore: pct, severity };
    onChange(next);
  };

  const removeScore = (idx: number) => {
    onChange(value.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-3" data-testid="outcome-score-form">
      {value.map((entry, idx) => {
        const tool = SCORE_TOOLS.find((t) => t.name === entry.scoreName);
        return (
          <div
            key={idx}
            className="rounded-md border bg-card p-3"
            data-testid={`outcome-entry-${idx}`}
          >
            <div className="flex items-center justify-between mb-2">
              <div>
                <span className="text-sm font-medium">{entry.scoreName}</span>
                {tool && (
                  <span className="ml-2 text-xs text-muted-foreground">{tool.label}</span>
                )}
              </div>
              {!readOnly && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 text-xs"
                  onClick={() => removeScore(idx)}
                  data-testid={`outcome-remove-${idx}`}
                >
                  Remove
                </Button>
              )}
            </div>
            <div className="grid sm:grid-cols-4 gap-2 items-end">
              <div>
                <Label className="text-xs">Raw score</Label>
                {readOnly ? (
                  <div className="text-sm">{entry.rawScore ?? "—"}</div>
                ) : (
                  <Input
                    type="number"
                    step="0.1"
                    min={0}
                    className="h-7 text-xs"
                    value={entry.rawScore ?? ""}
                    onChange={(e) => updateScore(idx, e.target.value)}
                    data-testid={`outcome-raw-${idx}`}
                  />
                )}
              </div>
              <div>
                <Label className="text-xs">Max</Label>
                <div className="text-sm text-muted-foreground">{entry.maxScore ?? "—"}</div>
              </div>
              <div>
                <Label className="text-xs">Percentage</Label>
                <div className="text-sm">
                  {entry.percentageScore !== null ? `${entry.percentageScore}%` : "—"}
                </div>
              </div>
              <div>
                <Label className="text-xs">Severity</Label>
                {entry.severity ? (
                  <span
                    className={`inline-block px-2 py-0.5 rounded text-xs ${
                      SEVERITY_COLORS[entry.severity] ?? "bg-slate-100 text-slate-800"
                    }`}
                  >
                    {entry.severity}
                  </span>
                ) : (
                  <div className="text-sm text-muted-foreground">—</div>
                )}
              </div>
            </div>
          </div>
        );
      })}

      {!readOnly && availableTools.length > 0 && (
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Label className="text-xs">Add outcome tool</Label>
            <Select value={addingTool} onValueChange={(v) => setAddingTool(v as OutcomeScoreName)}>
              <SelectTrigger className="h-8 text-xs" data-testid="outcome-add-tool">
                <SelectValue placeholder="Select tool…" />
              </SelectTrigger>
              <SelectContent>
                {availableTools.map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    {t.name} — {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={addScore}
            disabled={!addingTool}
            data-testid="outcome-add-btn"
          >
            Add
          </Button>
        </div>
      )}
    </div>
  );
}
