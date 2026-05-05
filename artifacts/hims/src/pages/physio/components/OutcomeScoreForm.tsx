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
  itemResponses?: number[];
}

export interface OutcomeScoreFormProps {
  value: OutcomeScoreEntry[];
  onChange: (entries: OutcomeScoreEntry[]) => void;
  readOnly?: boolean;
  /**
   * Restrict the "Add outcome tool" dropdown to the canonical
   * instrument codes enabled by the org's outcome-score config for
   * the active specialty. Pass `null`/omit to show every instrument.
   * Already-recorded entries are always rendered, even if their
   * instrument is no longer enabled, so historical data isn't hidden.
   */
  enabledInstruments?: Set<OutcomeScoreName> | null;
}

interface QuestionnaireItem {
  question: string;
  options: string[];
}

interface QuestionnaireDefinition {
  items: QuestionnaireItem[];
  scoreDirection: "lower_better" | "higher_better";
}

const NDI_ITEMS: QuestionnaireItem[] = [
  {
    question: "Pain Intensity",
    options: ["No pain", "Mild pain", "Moderate pain", "Fairly severe pain", "Very severe pain", "Worst imaginable pain"],
  },
  {
    question: "Personal Care",
    options: ["No problems", "Can manage alone, slowly", "Need help, manage most care", "Need help every day", "Need help with most care", "Cannot dress, wash with difficulty"],
  },
  {
    question: "Lifting",
    options: ["Can lift heavy weights", "Can lift heavy, extra pain", "Pain prevents heavy, OK from table", "Pain prevents heavy, OK light-medium from table", "Can lift very light weights", "Cannot lift anything"],
  },
  {
    question: "Reading",
    options: ["No trouble", "Slight neck pain, can read as long as wanted", "Moderate pain, can read as long as wanted", "Moderate pain, cannot read as long as wanted", "Severe pain, can hardly read", "Cannot read at all"],
  },
  {
    question: "Headaches",
    options: ["No headaches", "Slight, infrequent headaches", "Moderate, infrequent headaches", "Moderate, frequent headaches", "Severe, frequent headaches", "Almost constant headaches"],
  },
  {
    question: "Concentration",
    options: ["Full concentration", "Slight difficulty", "Reasonable concentration", "A lot of difficulty", "A great deal of difficulty", "Cannot concentrate at all"],
  },
  {
    question: "Work",
    options: ["As much as wanted", "Can do usual work, no more", "Can do most usual work", "Cannot do usual work", "Can hardly do any work", "Cannot do any work"],
  },
  {
    question: "Driving",
    options: ["No trouble driving", "Slight neck pain while driving", "Moderate pain, can drive as long as wanted", "Moderate pain, cannot drive as long as wanted", "Severe pain, limited driving", "Cannot drive at all"],
  },
  {
    question: "Sleeping",
    options: ["No trouble sleeping", "Slight sleep disturbance (<1 hr)", "Mild sleep disturbance (1-2 hrs)", "Moderate sleep disturbance (2-3 hrs)", "Severe sleep disturbance (3-5 hrs)", "Hardly any sleep (5-7 hrs)"],
  },
  {
    question: "Recreation",
    options: ["No trouble with activities", "Slight pain, can enjoy all", "Some pain, manages most", "A lot of pain, limits activities", "Hardly any activities due to pain", "Cannot do any activities"],
  },
];

const ODI_ITEMS: QuestionnaireItem[] = [
  {
    question: "Pain Intensity",
    options: ["No pain at the moment", "Pain is very mild", "Pain is moderate", "Pain is fairly severe", "Pain is very severe", "Pain is the worst imaginable"],
  },
  {
    question: "Personal Care (washing, dressing)",
    options: ["Normal without extra pain", "Normal but causes extra pain", "Painful, slow and careful", "Need some help, manage most care", "Need help every day for most care", "Cannot dress, wash with difficulty"],
  },
  {
    question: "Lifting",
    options: ["Can lift heavy weights", "Can lift heavy, extra pain", "Pain prevents heavy lifting from floor", "Pain prevents heavy, OK light-medium from table", "Can lift very light weights", "Cannot lift or carry anything"],
  },
  {
    question: "Walking",
    options: ["No pain for any distance", "Pain prevents walking > 1 mile", "Pain prevents walking > 0.5 mile", "Pain prevents walking > 100 yards", "Can only walk with a stick/crutch", "In bed most of the time"],
  },
  {
    question: "Sitting",
    options: ["Can sit in any chair as long as liked", "Only in a favourite chair", "Pain prevents sitting > 1 hour", "Pain prevents sitting > 30 min", "Pain prevents sitting > 10 min", "Sitting avoided entirely"],
  },
  {
    question: "Standing",
    options: ["Can stand as long as wanted", "Can stand as long as wanted with extra pain", "Pain prevents standing > 1 hour", "Pain prevents standing > 30 min", "Pain prevents standing > 10 min", "Standing avoided entirely"],
  },
  {
    question: "Sleeping",
    options: ["Sleep never disturbed", "Sleep occasionally disturbed", "Sleep regularly disturbed (< 6 hrs)", "Sleep regularly disturbed (< 4 hrs)", "Sleep regularly disturbed (< 2 hrs)", "Pain prevents any sleep"],
  },
  {
    question: "Sex Life (if applicable)",
    options: ["Normal, no extra pain", "Normal with some extra pain", "Nearly normal, very painful", "Severely restricted by pain", "Nearly absent because of pain", "Pain prevents any sex life"],
  },
  {
    question: "Social Life",
    options: ["Normal, no extra pain", "Normal but increases pain", "No significant effect but increases pain", "Pain restricts more energetic interests", "Pain restricts social life, home more", "Hardly any social life because of pain"],
  },
  {
    question: "Travelling",
    options: ["Can travel anywhere, no pain", "Can travel anywhere, extra pain", "Pain is bad but > 2 hr journeys OK", "Pain restricts to < 1 hr journeys", "Pain restricts to short necessary journeys < 30 min", "Prevents travel except for treatment"],
  },
];

const QUESTIONNAIRES: Partial<Record<OutcomeScoreName, QuestionnaireDefinition>> = {
  NDI: { items: NDI_ITEMS, scoreDirection: "lower_better" },
  ODI: { items: ODI_ITEMS, scoreDirection: "lower_better" },
};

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

function NprsSlider({
  value,
  onChange,
  readOnly,
}: {
  value: number | null;
  onChange: (v: number) => void;
  readOnly?: boolean;
}) {
  const labels = ["No pain", "", "", "Mild", "", "", "Moderate", "", "Severe", "", "Worst"];
  return (
    <div className="space-y-2" data-testid="nprs-slider">
      <div className="flex items-center gap-1">
        {Array.from({ length: 11 }, (_, i) => (
          <button
            key={i}
            type="button"
            disabled={readOnly}
            onClick={() => onChange(i)}
            className={`w-8 h-8 rounded text-xs font-medium border transition-colors ${
              value === i
                ? i <= 3
                  ? "bg-emerald-500 text-white border-emerald-600"
                  : i <= 6
                    ? "bg-amber-500 text-white border-amber-600"
                    : "bg-red-500 text-white border-red-600"
                : "bg-card border-border hover:bg-muted"
            } ${readOnly ? "cursor-default" : "cursor-pointer"}`}
          >
            {i}
          </button>
        ))}
      </div>
      <div className="flex justify-between text-[10px] text-muted-foreground px-1">
        {labels.map((l, i) => (
          <span key={i} className="w-8 text-center">{l}</span>
        ))}
      </div>
    </div>
  );
}

function QuestionnaireForm({
  definition,
  responses,
  onChange,
  readOnly,
  entryIndex,
}: {
  definition: QuestionnaireDefinition;
  responses: number[];
  onChange: (responses: number[], total: number) => void;
  readOnly?: boolean;
  entryIndex: number;
}) {
  const handleChange = (qIdx: number, optIdx: number) => {
    const next = [...responses];
    next[qIdx] = optIdx;
    onChange(next, next.reduce((sum, v) => sum + (v >= 0 ? v : 0), 0));
  };

  return (
    <div className="space-y-3 mt-2" data-testid="questionnaire-form">
      {definition.items.map((item, qIdx) => (
        <div key={qIdx} className="rounded border bg-muted/30 p-2">
          <p className="text-xs font-medium mb-1.5">
            {qIdx + 1}. {item.question}
          </p>
          <div className="space-y-0.5">
            {item.options.map((opt, oIdx) => (
              <label
                key={oIdx}
                className={`flex items-center gap-2 text-xs px-2 py-1 rounded cursor-pointer transition-colors ${
                  responses[qIdx] === oIdx ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted"
                } ${readOnly ? "pointer-events-none" : ""}`}
              >
                <input
                  type="radio"
                  name={`q-${entryIndex}-${qIdx}`}
                  checked={responses[qIdx] === oIdx}
                  onChange={() => handleChange(qIdx, oIdx)}
                  disabled={readOnly}
                  className="w-3 h-3"
                />
                <span className="text-[10px] text-muted-foreground w-4">[{oIdx}]</span>
                {opt}
              </label>
            ))}
          </div>
        </div>
      ))}
      <div className="text-xs text-muted-foreground">
        Answered: {responses.filter((r) => r >= 0).length} / {definition.items.length}
      </div>
    </div>
  );
}

export function OutcomeScoreForm({
  value,
  onChange,
  readOnly,
  enabledInstruments,
}: OutcomeScoreFormProps) {
  const [addingTool, setAddingTool] = useState<OutcomeScoreName | "">("");

  const usedTools = new Set(value.map((e) => e.scoreName));
  const availableTools = SCORE_TOOLS.filter((t) => {
    if (usedTools.has(t.name)) return false;
    if (enabledInstruments && !enabledInstruments.has(t.name)) return false;
    return true;
  });

  const addScore = () => {
    if (!addingTool) return;
    const tool = SCORE_TOOLS.find((t) => t.name === addingTool);
    if (!tool) return;
    const q = QUESTIONNAIRES[addingTool];
    const itemResponses = q ? new Array(q.items.length).fill(-1) : undefined;
    onChange([
      ...value,
      {
        scoreName: tool.name,
        rawScore: null,
        maxScore: tool.maxDefault,
        percentageScore: null,
        severity: "",
        itemResponses,
      },
    ]);
    setAddingTool("");
  };

  const updateRawScore = (idx: number, rawStr: string) => {
    const next = [...value];
    const raw = rawStr === "" ? null : Number(rawStr);
    const max = next[idx].maxScore ?? 0;
    const pct = raw !== null && max > 0 ? Math.round((raw / max) * 100) : null;
    const severity = raw !== null && max > 0 ? computeSeverity(next[idx].scoreName, raw, max) : "";
    next[idx] = { ...next[idx], rawScore: raw, percentageScore: pct, severity };
    onChange(next);
  };

  const updateFromQuestionnaire = (idx: number, responses: number[], total: number) => {
    const next = [...value];
    const max = next[idx].maxScore ?? 0;
    const pct = max > 0 ? Math.round((total / max) * 100) : null;
    const severity = max > 0 ? computeSeverity(next[idx].scoreName, total, max) : "";
    next[idx] = {
      ...next[idx],
      rawScore: total,
      percentageScore: pct,
      severity,
      itemResponses: responses,
    };
    onChange(next);
  };

  const updateNprs = (idx: number, score: number) => {
    const next = [...value];
    const max = 10;
    const pct = Math.round((score / max) * 100);
    const severity = computeSeverity("NPRS", score, max);
    next[idx] = { ...next[idx], rawScore: score, percentageScore: pct, severity };
    onChange(next);
  };

  const removeScore = (idx: number) => {
    onChange(value.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-3" data-testid="outcome-score-form">
      {value.map((entry, idx) => {
        const tool = SCORE_TOOLS.find((t) => t.name === entry.scoreName);
        const questionnaire = QUESTIONNAIRES[entry.scoreName];
        const isNprs = entry.scoreName === "NPRS";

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

            {isNprs ? (
              <div className="space-y-2">
                <NprsSlider
                  value={entry.rawScore}
                  onChange={(v) => updateNprs(idx, v)}
                  readOnly={readOnly}
                />
                <div className="flex items-center gap-4 mt-1">
                  <span className="text-xs text-muted-foreground">
                    Score: <span className="font-medium text-foreground">{entry.rawScore ?? "—"}</span> / 10
                  </span>
                  {entry.severity && (
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-xs ${
                        SEVERITY_COLORS[entry.severity] ?? "bg-slate-100 text-slate-800"
                      }`}
                    >
                      {entry.severity}
                    </span>
                  )}
                </div>
              </div>
            ) : questionnaire ? (
              <div className="space-y-2">
                <QuestionnaireForm
                  definition={questionnaire}
                  responses={entry.itemResponses ?? new Array(questionnaire.items.length).fill(-1)}
                  onChange={(responses, total) => updateFromQuestionnaire(idx, responses, total)}
                  readOnly={readOnly}
                  entryIndex={idx}
                />
                <div className="flex items-center gap-4 mt-1 pt-2 border-t">
                  <span className="text-xs text-muted-foreground">
                    Total: <span className="font-medium text-foreground">{entry.rawScore ?? "—"}</span> / {entry.maxScore}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {entry.percentageScore !== null ? `${entry.percentageScore}%` : ""}
                  </span>
                  {entry.severity && (
                    <span
                      className={`inline-block px-2 py-0.5 rounded text-xs ${
                        SEVERITY_COLORS[entry.severity] ?? "bg-slate-100 text-slate-800"
                      }`}
                    >
                      {entry.severity}
                    </span>
                  )}
                </div>
              </div>
            ) : (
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
                      onChange={(e) => updateRawScore(idx, e.target.value)}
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
            )}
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
      {!readOnly &&
        availableTools.length === 0 &&
        enabledInstruments &&
        enabledInstruments.size === 0 && (
          <div
            className="rounded border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
            data-testid="outcome-no-enabled-instruments"
          >
            No outcome instruments are enabled for this specialty. An admin can
            enable instruments in Physio Settings → Clinical content.
          </div>
        )}
    </div>
  );
}
