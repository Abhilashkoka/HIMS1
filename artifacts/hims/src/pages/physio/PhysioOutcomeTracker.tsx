import { useEffect, useMemo, useState, useCallback } from "react";
import { useParams, useLocation } from "wouter";
import { ArrowLeft, Plus, Sparkles, Trash2, CheckCircle2 } from "lucide-react";
import {
  physioApi,
  resolveEnabledInstruments,
  unionEnabledInstruments,
  deriveEpisodeSpecialty,
  describePhysioSaveError,
  type PhysioOutcomeScore,
  type OutcomeScoreName,
  type OutcomeMeasurementPoint,
  type PhysioPlan,
  type PhysioEpisode,
  type PhysioOutcomeScoreConfig,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { AiInsightCard } from "./components/AiInsightCard";
import { OutcomeTrendChart, type OutcomeGoalLine } from "./components/OutcomeTrendChart";
import { useToast } from "@/hooks/use-toast";

const SCORE_NAMES: OutcomeScoreName[] = [
  "NPRS", "KOOS", "OKS", "DASH", "NDI", "ODI", "LEFS", "TUG", "BBS",
  "HOOS", "WOMAC", "Barthel", "MAS", "PSFS", "other",
];

const MEASUREMENT_POINTS: { value: OutcomeMeasurementPoint; label: string }[] = [
  { value: "baseline", label: "Baseline" },
  { value: "week_2", label: "Week 2" },
  { value: "week_4", label: "Week 4" },
  { value: "mid_treatment", label: "Mid-treatment" },
  { value: "discharge", label: "Discharge" },
  { value: "follow_up_3m", label: "Follow-up 3m" },
  { value: "follow_up_6m", label: "Follow-up 6m" },
];

const DEFAULT_MAX_BY_NAME: Partial<Record<OutcomeScoreName, number>> = {
  NPRS: 10, KOOS: 100, HOOS: 100, OKS: 48, DASH: 100,
  NDI: 50, ODI: 50, LEFS: 80, BBS: 56, WOMAC: 96,
  Barthel: 100, MAS: 4, PSFS: 10, TUG: 30,
};

interface AiInterpretPayload {
  severity_category: string;
  interpretation: string;
  mcid_achieved: boolean | null;
  mcid_threshold: number | null;
  change_significance: "clinically_significant" | "minimal" | "no_change";
  population_comparison: string;
}

function severityTone(s: string): string {
  const v = s.toLowerCase();
  if (/(severe|significant|extreme|crippled|complete|high)/.test(v)) return "bg-red-100 text-red-800";
  if (/(moderate|partial|medium)/.test(v)) return "bg-amber-100 text-amber-800";
  if (/(mild|minimal|normal|good|low|independent)/.test(v)) return "bg-emerald-100 text-emerald-800";
  return "bg-slate-100 text-slate-800";
}

interface ScoreFormState {
  scoreName: OutcomeScoreName;
  measurementPoint: OutcomeMeasurementPoint;
  rawScore: string;
  maxScore: string;
  interpretation: string;
}

function emptyForm(): ScoreFormState {
  return {
    scoreName: "NPRS",
    measurementPoint: "baseline",
    rawScore: "",
    maxScore: "10",
    interpretation: "",
  };
}

export default function PhysioOutcomeTracker() {
  const params = useParams<{ episodeId: string }>();
  const episodeId = Number(params.episodeId);
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [scores, setScores] = useState<PhysioOutcomeScore[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ScoreFormState>(emptyForm);
  const [filterScore, setFilterScore] = useState<OutcomeScoreName | "all">("all");

  const [activePlan, setActivePlan] = useState<PhysioPlan | null>(null);
  const [goals, setGoals] = useState<OutcomeGoalLine[]>([]);

  const [aiLoadingId, setAiLoadingId] = useState<number | null>(null);
  const [aiResults, setAiResults] = useState<Record<number, { data: AiInterpretPayload; meta: { modelUsed?: string; source?: string; latencyMs?: number } }>>({});

  // Org-level outcome-score config drives which instruments are
  // selectable in the "Record outcome score" dropdown. The trend
  // filter still lists every score the episode actually has so a
  // newly-disabled instrument with historical data stays visible.
  const [outcomeConfig, setOutcomeConfig] = useState<PhysioOutcomeScoreConfig | null>(null);
  const [outcomeSpecialty, setOutcomeSpecialty] = useState<string>("");
  // Episode context drives the auto-selected specialty filter (Task:
  // auto-pick the right outcome instruments per patient). Best-effort —
  // a failed load just leaves the dropdown on its union default.
  const [episode, setEpisode] = useState<PhysioEpisode | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Use the lightweight clinician-readable endpoint — `getSettings`
    // requires `physio_settings` view permission which therapists
    // don't have. On error we leave `outcomeConfig` null so the
    // dropdown fails open, but the happy path strictly honours the
    // admin config.
    physioApi
      .getOutcomeScoreConfig()
      .then((r) => {
        if (cancelled) return;
        setOutcomeConfig(r.physioOutcomeScoreConfig ?? null);
      })
      .catch(() => {
        /* non-fatal — fall back to unfiltered dropdown */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load the episode so we can auto-pick its specialty filter below.
  useEffect(() => {
    if (!Number.isFinite(episodeId) || episodeId <= 0) return;
    let cancelled = false;
    physioApi
      .getEpisode(episodeId)
      .then((e) => {
        if (!cancelled) setEpisode(e);
      })
      .catch(() => {
        /* non-fatal — auto-pick simply doesn't run */
      });
    return () => {
      cancelled = true;
    };
  }, [episodeId]);

  const outcomeSpecialtyKeys = useMemo(
    () => (outcomeConfig ? Object.keys(outcomeConfig).sort() : []),
    [outcomeConfig],
  );

  // Auto-pick the specialty filter from the episode's condition once,
  // matching the Initial Assessment behaviour. Only applied while the
  // filter is still on its default; a manual pick is never overridden,
  // and a derived key with no matching configured specialty is a no-op.
  const [specialtyAutoApplied, setSpecialtyAutoApplied] = useState(false);
  useEffect(() => {
    if (specialtyAutoApplied) return;
    if (outcomeSpecialtyKeys.length === 0 || !episode) return;
    // Never clobber an early manual pick made before the episode/config
    // finished loading — only auto-apply while still on the default.
    if (outcomeSpecialty === "") {
      const derived = deriveEpisodeSpecialty(episode, outcomeSpecialtyKeys);
      if (derived) setOutcomeSpecialty(derived);
    }
    setSpecialtyAutoApplied(true);
  }, [specialtyAutoApplied, outcomeSpecialtyKeys, episode, outcomeSpecialty]);

  const enabledInstruments = useMemo<Set<OutcomeScoreName> | null>(() => {
    if (outcomeSpecialty) {
      return resolveEnabledInstruments(outcomeConfig, outcomeSpecialty);
    }
    return unionEnabledInstruments(outcomeConfig);
  }, [outcomeConfig, outcomeSpecialty]);

  // null → admin hasn't restricted (show every canonical instrument).
  // Set (incl. empty) → admin has explicitly configured this scope, so
  // honour it exactly — an empty set means "nothing selectable" and
  // the form must surface a hint instead of silently showing all.
  const selectableScoreNames = useMemo<OutcomeScoreName[]>(() => {
    if (!enabledInstruments) return SCORE_NAMES;
    return SCORE_NAMES.filter((n) => enabledInstruments.has(n));
  }, [enabledInstruments]);

  // Avoid an async race: if the form is already open with a default
  // scoreName when the config arrives (or when the specialty filter
  // narrows mid-edit on a NEW score), coerce it onto the first
  // allowed instrument so a now-disallowed value can never be saved.
  // Editing an existing score is left untouched — the original
  // instrument stays visible even if it has since been disabled.
  useEffect(() => {
    if (!showForm || editingId != null) return;
    if (selectableScoreNames.length === 0) return;
    if (!selectableScoreNames.includes(form.scoreName)) {
      setScoreNameAndMax(selectableScoreNames[0]);
    }
    // setScoreNameAndMax is stable enough; including it would loop
    // because it captures `form` via the functional setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showForm, editingId, selectableScoreNames, form.scoreName]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const r = await physioApi.listOutcomes(episodeId);
      setScores(r.outcomes);
    } catch (e) {
      toast({ title: "Could not load outcomes", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [episodeId, toast]);

  useEffect(() => { void reload(); }, [reload]);

  // Load active plan to extract goal target lines
  useEffect(() => {
    let cancelled = false;
    physioApi.listPlans(episodeId)
      .then((r) => {
        if (cancelled) return;
        const active = r.plans.find((p) => p.planStatus === "active") ?? null;
        setActivePlan(active);
        if (!active) { setGoals([]); return; }
        const allGoals = [
          ...(Array.isArray(active.shortTermGoals) ? (active.shortTermGoals as Array<Record<string, unknown>>) : []),
          ...(Array.isArray(active.longTermGoals) ? (active.longTermGoals as Array<Record<string, unknown>>) : []),
        ];
        const extracted: OutcomeGoalLine[] = [];
        for (const g of allGoals) {
          const measure = String(g.measure ?? "");
          const targetValue = typeof g.target_value === "number" ? g.target_value : Number(measure.match(/\d+(\.\d+)?/)?.[0] ?? NaN);
          const unit = String(g.target_unit ?? "").toUpperCase();
          if (!Number.isFinite(targetValue)) continue;
          const matchedName = SCORE_NAMES.find(
            (n) => n !== "other" && (unit === n.toUpperCase() || measure.toUpperCase().includes(n.toUpperCase())),
          );
          if (matchedName) {
            extracted.push({ scoreName: matchedName, targetValue, label: `${matchedName} target ${targetValue}` });
          }
        }
        setGoals(extracted);
      })
      .catch(() => { /* non-fatal */ });
    return () => { cancelled = true; };
  }, [episodeId]);

  const startNew = () => {
    setEditingId(null);
    const fresh = emptyForm();
    const first = selectableScoreNames[0];
    if (first) {
      fresh.scoreName = first;
      fresh.maxScore = String(DEFAULT_MAX_BY_NAME[first] ?? fresh.maxScore);
    }
    setForm(fresh);
    setShowForm(true);
  };

  const startEdit = (s: PhysioOutcomeScore) => {
    setEditingId(s.id);
    setForm({
      scoreName: s.scoreName,
      measurementPoint: (s.measurementPoint ?? "baseline") as OutcomeMeasurementPoint,
      rawScore: s.rawScore ?? "",
      maxScore: s.maxScore ?? String(DEFAULT_MAX_BY_NAME[s.scoreName] ?? ""),
      interpretation: s.interpretation ?? "",
    });
    setShowForm(true);
  };

  const setScoreNameAndMax = (name: OutcomeScoreName) => {
    setForm((f) => ({
      ...f,
      scoreName: name,
      maxScore: String(DEFAULT_MAX_BY_NAME[name] ?? f.maxScore),
    }));
  };

  const submit = async () => {
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        scoreName: form.scoreName,
        measurementPoint: form.measurementPoint,
      };
      if (form.rawScore !== "") body.rawScore = Number(form.rawScore);
      if (form.maxScore !== "") body.maxScore = Number(form.maxScore);
      if (form.interpretation.trim()) body.interpretation = form.interpretation.trim();
      if (editingId != null) {
        await physioApi.updateOutcome(editingId, body);
        toast({ title: "Score updated" });
      } else {
        body.episodeId = episodeId;
        await physioApi.createOutcome(body);
        toast({ title: "Score recorded" });
      }
      setShowForm(false);
      setEditingId(null);
      setForm(emptyForm());
      await reload();
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number) => {
    if (!confirm("Delete this outcome score?")) return;
    try {
      await physioApi.deleteOutcome(id);
      toast({ title: "Score deleted" });
      await reload();
    } catch (e) {
      toast({ title: "Delete failed", description: (e as Error).message, variant: "destructive" });
    }
  };

  const interpret = async (s: PhysioOutcomeScore) => {
    if (s.rawScore == null) {
      toast({ title: "No raw score", description: "Cannot interpret an empty score.", variant: "destructive" });
      return;
    }
    setAiLoadingId(s.id);
    try {
      const baseline = scores
        .filter((o) => o.scoreName === s.scoreName && o.measurementPoint === "baseline" && o.rawScore != null)
        .sort((a, b) => new Date(a.scoreDate).getTime() - new Date(b.scoreDate).getTime())[0];
      const result = await physioApi.ai<AiInterpretPayload>("interpretOutcomeScore", {
        score_name: s.scoreName,
        raw_score: Number(s.rawScore),
        max_score: s.maxScore != null ? Number(s.maxScore) : undefined,
        baseline_score: baseline?.rawScore != null ? Number(baseline.rawScore) : undefined,
      });
      setAiResults((prev) => ({
        ...prev,
        [s.id]: { data: result.data, meta: { modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs } },
      }));
      toast({ title: "AI interpretation ready" });
    } catch {
      toast({ title: "AI unavailable", variant: "destructive" });
    } finally {
      setAiLoadingId(null);
    }
  };

  const filtered = filterScore === "all" ? scores : scores.filter((s) => s.scoreName === filterScore);
  const displayedGoals = filterScore === "all"
    ? goals
    : goals.filter((g) => g.scoreName === filterScore);

  return (
    <div>
      <PhysioSubNav />
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4 pb-24">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLocation(`/physio/episodes/${episodeId}`)}
            data-testid="button-physio-outcomes-back"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-semibold">Outcome tracker</h1>
            <p className="text-xs text-muted-foreground">
              Episode #{episodeId}
              {activePlan && ` · ${goals.length} goal target line${goals.length === 1 ? "" : "s"} from active plan`}
            </p>
          </div>
          <div className="ml-auto">
            <Button size="sm" onClick={startNew} data-testid="button-physio-outcome-new">
              <Plus className="h-4 w-4 mr-1" /> Record score
            </Button>
          </div>
        </div>

        <div className="rounded-md border bg-card p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium">Trend</h2>
            <div className="flex items-center gap-2">
              <Label className="text-xs">Filter:</Label>
              <Select value={filterScore} onValueChange={(v) => setFilterScore(v as OutcomeScoreName | "all")}>
                <SelectTrigger className="h-8 w-44 text-xs" data-testid="select-physio-outcome-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All scores</SelectItem>
                  {SCORE_NAMES.filter((n) => scores.some((s) => s.scoreName === n)).map((n) => (
                    <SelectItem key={n} value={n}>{n}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <OutcomeTrendChart scores={filtered} goals={displayedGoals} />
        </div>

        {showForm && (
          <div className="rounded-md border bg-card p-4 space-y-3" data-testid="form-physio-outcome">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="text-sm font-medium">
                {editingId != null ? "Edit score" : "Record outcome score"}
              </h2>
              {outcomeSpecialtyKeys.length > 0 && editingId == null && (
                <div
                  className="flex items-center gap-2"
                  data-testid="row-physio-outcome-specialty-filter"
                >
                  <Label className="text-xs text-muted-foreground">Specialty:</Label>
                  <Select
                    value={outcomeSpecialty || "__all__"}
                    onValueChange={(v) => {
                      const next = v === "__all__" ? "" : v;
                      setOutcomeSpecialty(next);
                      const allowed = next
                        ? resolveEnabledInstruments(outcomeConfig, next)
                        : unionEnabledInstruments(outcomeConfig);
                      if (allowed && !allowed.has(form.scoreName)) {
                        const first = SCORE_NAMES.find((n) => allowed.has(n));
                        if (first) setScoreNameAndMax(first);
                      }
                    }}
                  >
                    <SelectTrigger
                      className="h-8 w-56 text-xs"
                      data-testid="select-physio-outcome-specialty"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all__">All enabled instruments</SelectItem>
                      {outcomeSpecialtyKeys.map((k) => (
                        <SelectItem key={k} value={k}>
                          {k.replace(/_/g, " ")}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
            {editingId == null && selectableScoreNames.length === 0 && (
              <div
                className="rounded border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                data-testid="physio-outcome-no-enabled-instruments"
              >
                No outcome instruments are enabled
                {outcomeSpecialty
                  ? ` for the "${outcomeSpecialty.replace(/_/g, " ")}" specialty`
                  : ""}
                . An admin can enable instruments in Physio Settings → Clinical
                content.
              </div>
            )}
            <div className="grid sm:grid-cols-4 gap-3">
              <div>
                <Label>Score</Label>
                <Select
                  value={form.scoreName}
                  onValueChange={(v) => setScoreNameAndMax(v as OutcomeScoreName)}
                  disabled={editingId != null || selectableScoreNames.length === 0}
                >
                  <SelectTrigger data-testid="select-physio-outcome-name"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {selectableScoreNames.map((n) => (
                      <SelectItem key={n} value={n}>{n}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Point</Label>
                <Select
                  value={form.measurementPoint}
                  onValueChange={(v) => setForm((f) => ({ ...f, measurementPoint: v as OutcomeMeasurementPoint }))}
                >
                  <SelectTrigger data-testid="select-physio-outcome-point"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {MEASUREMENT_POINTS.map((p) => (
                      <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Raw score</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={form.rawScore}
                  onChange={(e) => setForm((f) => ({ ...f, rawScore: e.target.value }))}
                  data-testid="input-physio-outcome-raw"
                />
              </div>
              <div>
                <Label>Max score</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={form.maxScore}
                  onChange={(e) => setForm((f) => ({ ...f, maxScore: e.target.value }))}
                  data-testid="input-physio-outcome-max"
                />
              </div>
            </div>
            <div>
              <Label>Interpretation</Label>
              <Textarea
                rows={2}
                value={form.interpretation}
                onChange={(e) => setForm((f) => ({ ...f, interpretation: e.target.value }))}
                data-testid="textarea-physio-outcome-interpretation"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                onClick={() => void submit()}
                disabled={busy || (editingId == null && selectableScoreNames.length === 0)}
                data-testid="button-physio-outcome-save"
              >
                {busy ? "Saving…" : editingId != null ? "Save changes" : "Save score"}
              </Button>
              <Button
                variant="outline"
                onClick={() => { setShowForm(false); setEditingId(null); setForm(emptyForm()); }}
                data-testid="button-physio-outcome-cancel"
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        <div className="space-y-3">
          <h2 className="text-sm font-medium">All scores ({filtered.length})</h2>
          {loading ? (
            <div className="text-sm text-muted-foreground">Loading…</div>
          ) : filtered.length === 0 ? (
            <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
              No outcome scores recorded yet.
            </div>
          ) : (
            <div className="space-y-2">
              {filtered.map((s) => {
                const ai = aiResults[s.id];
                return (
                  <div
                    key={s.id}
                    className="rounded-md border bg-card p-3 text-sm space-y-2"
                    data-testid={`row-physio-outcome-${s.id}`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium">{s.scoreName}</span>
                        {s.measurementPoint && (
                          <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-700 capitalize">
                            {s.measurementPoint.replace(/_/g, " ")}
                          </span>
                        )}
                        <span className="text-xs text-muted-foreground">
                          {new Date(s.scoreDate).toLocaleDateString()}
                        </span>
                        {s.mcidAchieved === true && (
                          <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">MCID</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void interpret(s)}
                          disabled={aiLoadingId === s.id}
                          data-testid={`button-physio-outcome-interpret-${s.id}`}
                        >
                          <Sparkles className="h-3.5 w-3.5 mr-1" />
                          {aiLoadingId === s.id ? "…" : "Interpret"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => startEdit(s)}
                          data-testid={`button-physio-outcome-edit-${s.id}`}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void remove(s.id)}
                          data-testid={`button-physio-outcome-delete-${s.id}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                    <div className="grid sm:grid-cols-3 gap-2 text-xs">
                      <div>
                        Raw: <span className="font-medium">{s.rawScore ?? "—"}</span>
                        {s.maxScore && <span className="text-muted-foreground"> / {s.maxScore}</span>}
                      </div>
                      {s.percentageScore && (
                        <div>Percent: <span className="font-medium">{Number(s.percentageScore).toFixed(1)}%</span></div>
                      )}
                      {s.changeFromBaseline && (
                        <div>Δ baseline: <span className="font-medium">{s.changeFromBaseline}</span></div>
                      )}
                    </div>
                    {s.interpretation && (
                      <div className="text-xs text-muted-foreground">{s.interpretation}</div>
                    )}
                    {ai && (
                      <AiInsightCard
                        title="AI interpretation"
                        modelUsed={ai.meta.modelUsed}
                        source={ai.meta.source}
                        latencyMs={ai.meta.latencyMs}
                        content={
                          <div className="space-y-1.5 text-xs">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className={`inline-block px-2 py-0.5 rounded text-xs ${severityTone(ai.data.severity_category)}`}
                              >
                                {ai.data.severity_category}
                              </span>
                              <span className="text-muted-foreground">
                                Change: <span className="font-medium capitalize">{ai.data.change_significance.replace(/_/g, " ")}</span>
                              </span>
                              {ai.data.mcid_achieved === true && (
                                <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 inline-flex items-center gap-1">
                                  <CheckCircle2 className="h-3 w-3" /> MCID achieved
                                </span>
                              )}
                              {ai.data.mcid_threshold != null && (
                                <span className="text-muted-foreground">
                                  MCID threshold: {ai.data.mcid_threshold}
                                </span>
                              )}
                            </div>
                            {ai.data.interpretation && <p>{ai.data.interpretation}</p>}
                            {ai.data.population_comparison && (
                              <p className="text-muted-foreground">{ai.data.population_comparison}</p>
                            )}
                          </div>
                        }
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
