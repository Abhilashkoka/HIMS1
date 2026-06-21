import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type TestResult = "positive" | "negative" | "not_performed";

export interface SpecialTestEntry {
  region: string;
  testName: string;
  result: TestResult;
  notes: string;
}

export interface SpecialTestsPanelProps {
  value: SpecialTestEntry[];
  onChange: (entries: SpecialTestEntry[]) => void;
  readOnly?: boolean;
  highlightedTests?: string[];
}

export const TESTS_BY_REGION: Record<string, string[]> = {
  Shoulder: [
    "Neer's impingement",
    "Hawkins-Kennedy",
    "Empty can (Jobe's)",
    "Speed's test",
    "Apprehension test",
    "O'Brien's (Active compression)",
    "Drop arm test",
    "Lift-off test",
  ],
  Elbow: [
    "Cozen's (lateral epicondylitis)",
    "Mill's test",
    "Reverse Cozen's (medial epicondylitis)",
    "Valgus stress",
    "Varus stress",
  ],
  Wrist: [
    "Phalen's test",
    "Tinel's sign (carpal tunnel)",
    "Finkelstein's test",
    "Watson's test (scaphoid shift)",
  ],
  "Cervical spine": [
    "Spurling's test",
    "Distraction test",
    "Upper limb tension test (ULTT)",
    "Sharp-Purser test",
    "Vertebral artery test",
  ],
  "Thoracic / Lumbar spine": [
    "Straight leg raise (SLR)",
    "Crossed SLR",
    "Slump test",
    "Prone instability test",
    "Femoral nerve stretch",
    "Kemp's test",
  ],
  "Sacroiliac joint": [
    "Gaenslen's test",
    "FABER (Patrick's)",
    "Compression test",
    "Distraction test",
    "Sacral thrust",
  ],
  Hip: [
    "FABER (Patrick's)",
    "FADIR",
    "Thomas test",
    "Ober's test",
    "Trendelenburg test",
    "Craig's test",
  ],
  Knee: [
    "Anterior drawer",
    "Lachman's test",
    "Posterior drawer",
    "McMurray's test",
    "Apley's compression",
    "Valgus stress (MCL)",
    "Varus stress (LCL)",
    "Patellar apprehension",
    "Clarke's test (patella grind)",
  ],
  Ankle: [
    "Anterior drawer (ankle)",
    "Talar tilt",
    "Thompson's test (Achilles)",
    "Squeeze test (syndesmosis)",
    "Windlass test (plantar fascia)",
  ],
};

const RESULT_OPTIONS: { value: TestResult; label: string; color: string }[] = [
  { value: "not_performed", label: "Not performed", color: "text-muted-foreground" },
  { value: "positive", label: "Positive", color: "text-red-600" },
  { value: "negative", label: "Negative", color: "text-emerald-600" },
];

export function getDefaultSpecialTests(): SpecialTestEntry[] {
  const entries: SpecialTestEntry[] = [];
  for (const [region, tests] of Object.entries(TESTS_BY_REGION)) {
    for (const testName of tests) {
      entries.push({ region, testName, result: "not_performed", notes: "" });
    }
  }
  return entries;
}

export function SpecialTestsPanel({ value, onChange, readOnly, highlightedTests }: SpecialTestsPanelProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const regions = Object.keys(TESTS_BY_REGION);

  const toggle = (region: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(region)) next.delete(region);
      else next.add(region);
      return next;
    });
  };

  const update = (idx: number, patch: Partial<SpecialTestEntry>) => {
    const next = [...value];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };

  const regionTests = (region: string) => {
    const tests: { entry: SpecialTestEntry; idx: number }[] = [];
    for (let i = 0; i < value.length; i++) {
      if (value[i].region === region) tests.push({ entry: value[i], idx: i });
    }
    return tests;
  };

  const positiveCount = (region: string) =>
    regionTests(region).filter((t) => t.entry.result === "positive").length;

  return (
    <div className="space-y-1" data-testid="special-tests-panel">
      {regions.map((region) => {
        const isOpen = expanded.has(region);
        const tests = regionTests(region);
        const pos = positiveCount(region);
        const hasHighlight = tests.some((t) => highlightedTests?.includes(t.entry.testName));
        return (
          <div key={region} className="rounded-md border">
            <button
              type="button"
              onClick={() => toggle(region)}
              className={`flex items-center gap-2 w-full px-3 py-2 text-left text-sm font-medium hover:bg-muted/50 transition-colors ${
                hasHighlight ? "bg-indigo-50 dark:bg-indigo-950/20" : ""
              }`}
              data-testid={`special-tests-region-${region.replace(/[\s/]/g, "-").toLowerCase()}`}
            >
              {isOpen ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              )}
              {region}
              {pos > 0 && (
                <span className="ml-auto text-xs px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">
                  {pos} positive
                </span>
              )}
              {hasHighlight && (
                <span className="text-xs px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                  AI suggested
                </span>
              )}
            </button>
            {isOpen && (
              <div className="border-t divide-y">
                {tests.map(({ entry, idx }) => {
                  const isHighlighted = highlightedTests?.includes(entry.testName);
                  return (
                    <div
                      key={idx}
                      className={`px-3 py-2 grid sm:grid-cols-[1fr_160px_1fr] gap-2 items-start ${
                        isHighlighted ? "bg-indigo-50/50 dark:bg-indigo-950/10" : ""
                      }`}
                      data-testid={`special-test-${idx}`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs">{entry.testName}</span>
                        {isHighlighted && (
                          <span className="text-[10px] px-1 py-0 rounded bg-indigo-100 text-indigo-600">AI</span>
                        )}
                      </div>
                      <div>
                        {readOnly ? (
                          <span className={`text-xs capitalize ${
                            RESULT_OPTIONS.find((o) => o.value === entry.result)?.color ?? ""
                          }`}>
                            {entry.result.replace("_", " ")}
                          </span>
                        ) : (
                          <Select
                            value={entry.result}
                            onValueChange={(v) => update(idx, { result: v as TestResult })}
                          >
                            <SelectTrigger className="h-6 text-xs" data-testid={`special-test-result-${idx}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {RESULT_OPTIONS.map((o) => (
                                <SelectItem key={o.value} value={o.value}>
                                  {o.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </div>
                      <div>
                        {readOnly ? (
                          entry.notes && <span className="text-xs text-muted-foreground">{entry.notes}</span>
                        ) : (
                          <Textarea
                            rows={1}
                            className="text-xs min-h-[28px] resize-none"
                            placeholder="Notes"
                            value={entry.notes}
                            onChange={(e) => update(idx, { notes: e.target.value })}
                            data-testid={`special-test-notes-${idx}`}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
