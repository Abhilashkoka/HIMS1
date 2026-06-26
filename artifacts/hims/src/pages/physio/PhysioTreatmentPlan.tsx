import { useEffect, useState, useCallback } from "react";
import { useParams, useLocation } from "wouter";
import { ArrowLeft, Plus, Trash2, Sparkles, CheckCircle2, XCircle, Clock } from "lucide-react";
import {
  describePhysioSaveError,
  physioApi,
  type PhysioPlan,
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
import { useToast } from "@/hooks/use-toast";

interface Problem {
  text: string;
  priority: "high" | "medium" | "low";
}

interface SmartGoal {
  goal: string;
  timeframe: string;
  measure: string;
  achieved: boolean;
}

interface Intervention {
  type: string;
  details: string;
  frequency: string;
}

type SectionKey = "problems" | "goals" | "interventions" | "schedule" | "ai" | "recovery" | "consent";

function Section({
  id,
  title,
  badge,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  badge?: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-md border bg-card" data-testid={`section-${id}`}>
      <button
        type="button"
        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm font-medium hover:bg-muted/50 transition-colors"
        onClick={onToggle}
      >
        <span className="flex items-center gap-2">
          {title}
          {badge}
        </span>
        <span className="text-xs text-muted-foreground">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="border-t px-4 py-3 space-y-3">{children}</div>}
    </div>
  );
}

export default function PhysioTreatmentPlan() {
  const params = useParams<{ episodeId: string; planId?: string }>();
  const episodeId = Number(params.episodeId);
  const planId = params.planId ? Number(params.planId) : undefined;
  const isEdit = planId != null;
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [existingPlan, setExistingPlan] = useState<PhysioPlan | null>(null);
  const isReadOnly = existingPlan != null && existingPlan.planStatus !== "active";

  const [problems, setProblems] = useState<Problem[]>([{ text: "", priority: "high" }]);
  const [shortTermGoals, setShortTermGoals] = useState<SmartGoal[]>([{ goal: "", timeframe: "2 weeks", measure: "", achieved: false }]);
  const [longTermGoals, setLongTermGoals] = useState<SmartGoal[]>([{ goal: "", timeframe: "6 weeks", measure: "", achieved: false }]);
  const [interventions, setInterventions] = useState<Intervention[]>([{ type: "", details: "", frequency: "" }]);

  const [sessionFrequency, setSessionFrequency] = useState("3");
  const [programmeDurationWeeks, setProgrammeDurationWeeks] = useState("6");
  const [totalSessionsPlanned, setTotalSessionsPlanned] = useState("");
  const [reviewIntervalSessions, setReviewIntervalSessions] = useState("6");
  const [hepIncluded, setHepIncluded] = useState(false);
  const [precautions, setPrecautions] = useState("");

  const [aiLoading, setAiLoading] = useState(false);
  const [aiDraft, setAiDraft] = useState<Record<string, unknown> | null>(null);
  const [aiMeta, setAiMeta] = useState<{ modelUsed?: string; source?: string; latencyMs?: number }>({});

  const [recoveryTimeline, setRecoveryTimeline] = useState<{
    estimated_weeks_to_discharge: number;
    confidence: string;
    key_prognostic_factors: string[];
    factors_that_may_delay: string[];
    disclaimer: string;
  } | null>(null);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryMeta, setRecoveryMeta] = useState<{ modelUsed?: string; source?: string; latencyMs?: number }>({});

  const [openSections, setOpenSections] = useState<Set<SectionKey>>(
    new Set(["problems", "goals", "interventions", "schedule"]),
  );

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const calculatedTotal = sessionFrequency && programmeDurationWeeks
    ? Number(sessionFrequency) * Number(programmeDurationWeeks)
    : null;

  useEffect(() => {
    if (!isEdit) return;
    setLoading(true);
    physioApi.getPlan(planId!)
      .then((plan) => {
        setExistingPlan(plan);
        if (Array.isArray(plan.problemsList)) {
          setProblems((plan.problemsList as Array<string | Problem>).map((p) =>
            typeof p === "string" ? { text: p, priority: "high" as const } : p,
          ));
        }
        if (Array.isArray(plan.shortTermGoals)) {
          setShortTermGoals((plan.shortTermGoals as SmartGoal[]).map((g) => ({
            goal: g.goal || "",
            timeframe: g.timeframe || "2 weeks",
            measure: g.measure || "",
            achieved: g.achieved || false,
          })));
        }
        if (Array.isArray(plan.longTermGoals)) {
          setLongTermGoals((plan.longTermGoals as SmartGoal[]).map((g) => ({
            goal: g.goal || "",
            timeframe: g.timeframe || "6 weeks",
            measure: g.measure || "",
            achieved: g.achieved || false,
          })));
        }
        if (Array.isArray(plan.plannedInterventions)) {
          setInterventions((plan.plannedInterventions as Intervention[]).map((i) => ({
            type: i.type || "",
            details: i.details || "",
            frequency: i.frequency || "",
          })));
        }
        if (plan.sessionFrequency != null) setSessionFrequency(String(plan.sessionFrequency));
        if (plan.programmeDurationWeeks != null) setProgrammeDurationWeeks(String(plan.programmeDurationWeeks));
        if (plan.totalSessionsPlanned != null) setTotalSessionsPlanned(String(plan.totalSessionsPlanned));
        setReviewIntervalSessions(String(plan.reviewIntervalSessions));
        setHepIncluded(plan.hepIncluded);
        if (plan.precautions) setPrecautions(plan.precautions);
        if (plan.aiPlanDraft) setAiDraft(plan.aiPlanDraft as Record<string, unknown>);
      })
      .catch((e) => toast({ title: "Failed to load plan", description: (e as Error).message, variant: "destructive" }))
      .finally(() => setLoading(false));
  }, [planId, isEdit, toast]);

  const handleAiGenerate = async () => {
    setAiLoading(true);
    try {
      const result = await physioApi.ai<{
        problems_list?: string[];
        short_term_goals?: Array<{ goal: string; target_value?: number; target_unit?: string; target_weeks?: number }>;
        long_term_goals?: Array<{ goal: string; target_value?: number; target_unit?: string; target_weeks?: number }>;
        recommended_interventions?: Array<{ type: string; rationale?: string; frequency?: string }>;
        session_frequency_per_week?: number;
        programme_duration_weeks?: number;
        precautions_to_highlight?: string[];
        hep_recommended?: boolean;
      }>("generateTreatmentPlan", {
        episode_id: episodeId,
        current_problems: problems.filter((p) => p.text).map((p) => p.text),
      });
      setAiDraft(result.data as unknown as Record<string, unknown>);
      setAiMeta({ modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
      if (!openSections.has("ai")) {
        setOpenSections((prev) => new Set([...prev, "ai"]));
      }
      toast({ title: "AI draft generated" });
    } catch {
      toast({ title: "AI unavailable", description: "You can complete the plan manually.", variant: "destructive" });
    } finally {
      setAiLoading(false);
    }
  };

  const applyAiDraft = () => {
    if (!aiDraft) return;
    const d = aiDraft as Record<string, unknown>;
    if (Array.isArray(d.problems_list)) {
      setProblems(d.problems_list.map((p: unknown) => ({ text: String(p), priority: "high" as const })));
    }
    if (Array.isArray(d.short_term_goals)) {
      setShortTermGoals((d.short_term_goals as Array<Record<string, unknown>>).map((g) => ({
        goal: String(g.goal || ""),
        timeframe: g.target_weeks ? `${g.target_weeks} weeks` : "2 weeks",
        measure: g.target_value != null && g.target_unit ? `${g.target_value} ${g.target_unit}` : "",
        achieved: false,
      })));
    }
    if (Array.isArray(d.long_term_goals)) {
      setLongTermGoals((d.long_term_goals as Array<Record<string, unknown>>).map((g) => ({
        goal: String(g.goal || ""),
        timeframe: g.target_weeks ? `${g.target_weeks} weeks` : "8 weeks",
        measure: g.target_value != null && g.target_unit ? `${g.target_value} ${g.target_unit}` : "",
        achieved: false,
      })));
    }
    if (Array.isArray(d.recommended_interventions)) {
      setInterventions((d.recommended_interventions as Array<Record<string, unknown>>).map((i) => ({
        type: String(i.type || ""), details: String(i.rationale || ""), frequency: String(i.frequency || ""),
      })));
    }
    if (typeof d.session_frequency_per_week === "number") setSessionFrequency(String(d.session_frequency_per_week));
    if (typeof d.programme_duration_weeks === "number") setProgrammeDurationWeeks(String(d.programme_duration_weeks));
    if (typeof d.hep_recommended === "boolean") setHepIncluded(d.hep_recommended);
    if (Array.isArray(d.precautions_to_highlight) && d.precautions_to_highlight.length > 0) {
      setPrecautions((d.precautions_to_highlight as string[]).join("\n"));
    }
    toast({ title: "AI draft applied", description: "Review and edit as needed before saving." });
  };

  const handleRecoveryTimeline = async () => {
    setRecoveryLoading(true);
    try {
      const result = await physioApi.ai<{
        estimated_weeks_to_discharge: number;
        confidence: "low" | "moderate" | "high";
        key_prognostic_factors: string[];
        factors_that_may_delay: string[];
        disclaimer: string;
      }>("predictRecoveryTimeline", {
        episode_id: episodeId,
        session_frequency_planned: sessionFrequency ? Number(sessionFrequency) : undefined,
      });
      setRecoveryTimeline(result.data);
      setRecoveryMeta({ modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
      if (!openSections.has("recovery")) {
        setOpenSections((prev) => new Set([...prev, "recovery"]));
      }
      toast({ title: "Recovery timeline generated" });
    } catch {
      toast({ title: "AI unavailable", description: "Recovery timeline could not be generated.", variant: "destructive" });
    } finally {
      setRecoveryLoading(false);
    }
  };

  const buildPayload = () => {
    const p: Record<string, unknown> = { episodeId };
    const validProblems = problems.filter((pr) => pr.text.trim());
    if (validProblems.length > 0) p.problemsList = validProblems;
    const validSTG = shortTermGoals.filter((g) => g.goal.trim());
    if (validSTG.length > 0) p.shortTermGoals = validSTG;
    const validLTG = longTermGoals.filter((g) => g.goal.trim());
    if (validLTG.length > 0) p.longTermGoals = validLTG;
    const validInt = interventions.filter((i) => i.type.trim());
    if (validInt.length > 0) p.plannedInterventions = validInt;
    if (sessionFrequency) p.sessionFrequency = Number(sessionFrequency);
    if (programmeDurationWeeks) p.programmeDurationWeeks = Number(programmeDurationWeeks);
    if (totalSessionsPlanned) p.totalSessionsPlanned = Number(totalSessionsPlanned);
    if (reviewIntervalSessions) p.reviewIntervalSessions = Number(reviewIntervalSessions);
    p.hepIncluded = hepIncluded;
    if (precautions) p.precautions = precautions;
    if (aiDraft) {
      p.aiPlanGenerated = true;
      p.aiPlanDraft = aiDraft;
      p.therapistModified = true;
    }
    return p;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (isEdit) {
        await physioApi.updatePlan(planId!, buildPayload());
        toast({ title: "Plan updated" });
      } else {
        const created = await physioApi.createPlan(buildPayload());
        toast({ title: "Plan created", description: "Prior active plan superseded." });
        setLocation(`/physio/episodes/${episodeId}/plan/${created.id}`);
      }
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleConsent = async () => {
    if (!planId) return;
    try {
      await physioApi.consentPlan(planId, true);
      toast({ title: "Patient consent recorded" });
      const plan = await physioApi.getPlan(planId);
      setExistingPlan(plan);
    } catch (e) {
      toast({ title: "Consent failed", description: describePhysioSaveError(e), variant: "destructive" });
    }
  };

  const handleCancel = async () => {
    if (!planId) return;
    try {
      await physioApi.cancelPlan(planId);
      toast({ title: "Plan cancelled" });
      setLocation(`/physio/episodes/${episodeId}`);
    } catch (e) {
      toast({ title: "Cancel failed", description: describePhysioSaveError(e), variant: "destructive" });
    }
  };

  if (loading) {
    return (
      <div>
        <PhysioSubNav />
        <div className="max-w-5xl mx-auto p-4 md:p-6">
          <div className="text-sm text-muted-foreground">Loading plan…</div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PhysioSubNav />
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4 pb-24">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setLocation(`/physio/episodes/${episodeId}`)}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-semibold">
              {isEdit ? `Treatment Plan v${existingPlan?.planVersion ?? ""}` : "New Treatment Plan"}
            </h1>
            <p className="text-xs text-muted-foreground">Episode #{episodeId}</p>
          </div>
          {existingPlan && (
            <div className="ml-auto flex items-center gap-2">
              {existingPlan.planStatus === "active" && (
                <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">Active</span>
              )}
              {existingPlan.planStatus === "completed" && (
                <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-700">Completed</span>
              )}
              {existingPlan.planStatus === "cancelled" && (
                <span className="text-xs px-2 py-0.5 rounded bg-rose-100 text-rose-700">Cancelled</span>
              )}
              {existingPlan.patientConsent && (
                <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700">
                  <CheckCircle2 className="h-3 w-3 inline mr-0.5" />Consent
                </span>
              )}
            </div>
          )}
        </div>

        <Section
          id="problems"
          title="Problems List"
          badge={<span className="text-xs bg-muted px-1.5 rounded">{problems.filter((p) => p.text).length}</span>}
          open={openSections.has("problems")}
          onToggle={() => toggleSection("problems")}
        >
          {problems.map((p, idx) => (
            <div key={idx} className="flex items-start gap-2">
              <div className="flex-1">
                <Input
                  placeholder={`Problem ${idx + 1}`}
                  value={p.text}
                  onChange={(e) => {
                    const next = [...problems];
                    next[idx] = { ...next[idx], text: e.target.value };
                    setProblems(next);
                  }}
                  readOnly={isReadOnly}
                  className="h-8 text-sm"
                  data-testid={`input-problem-${idx}`}
                />
              </div>
              <Select
                value={p.priority}
                onValueChange={(v) => {
                  const next = [...problems];
                  next[idx] = { ...next[idx], priority: v as Problem["priority"] };
                  setProblems(next);
                }}
                disabled={isReadOnly}
              >
                <SelectTrigger className="w-24 h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="high">High</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="low">Low</SelectItem>
                </SelectContent>
              </Select>
              {!isReadOnly && problems.length > 1 && (
                <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setProblems(problems.filter((_, i) => i !== idx))}>
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
          ))}
          {!isReadOnly && (
            <Button variant="outline" size="sm" onClick={() => setProblems([...problems, { text: "", priority: "medium" }])}>
              <Plus className="h-3 w-3 mr-1" /> Add problem
            </Button>
          )}
        </Section>

        <Section
          id="goals"
          title="SMART Goals"
          badge={
            <span className="text-xs bg-muted px-1.5 rounded">
              {shortTermGoals.filter((g) => g.goal).length + longTermGoals.filter((g) => g.goal).length}
            </span>
          }
          open={openSections.has("goals")}
          onToggle={() => toggleSection("goals")}
        >
          <div>
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Short-term Goals</h3>
            {shortTermGoals.map((g, idx) => (
              <div key={idx} className="flex items-start gap-2 mb-2">
                <div className="flex-1 grid sm:grid-cols-3 gap-2">
                  <Input
                    placeholder="Goal description"
                    value={g.goal}
                    onChange={(e) => {
                      const next = [...shortTermGoals];
                      next[idx] = { ...next[idx], goal: e.target.value };
                      setShortTermGoals(next);
                    }}
                    readOnly={isReadOnly}
                    className="h-8 text-xs sm:col-span-1"
                    data-testid={`input-stg-goal-${idx}`}
                  />
                  <Input
                    placeholder="Timeframe (e.g. 2 weeks)"
                    value={g.timeframe}
                    onChange={(e) => {
                      const next = [...shortTermGoals];
                      next[idx] = { ...next[idx], timeframe: e.target.value };
                      setShortTermGoals(next);
                    }}
                    readOnly={isReadOnly}
                    className="h-8 text-xs"
                  />
                  <Input
                    placeholder="Measurable outcome"
                    value={g.measure}
                    onChange={(e) => {
                      const next = [...shortTermGoals];
                      next[idx] = { ...next[idx], measure: e.target.value };
                      setShortTermGoals(next);
                    }}
                    readOnly={isReadOnly}
                    className="h-8 text-xs"
                  />
                </div>
                {!isReadOnly && shortTermGoals.length > 1 && (
                  <Button variant="ghost" size="sm" className="h-8 w-8 p-0"
                    onClick={() => setShortTermGoals(shortTermGoals.filter((_, i) => i !== idx))}>
                    <Trash2 className="h-3 w-3" />
                  </Button>
                )}
              </div>
            ))}
            {!isReadOnly && (
              <Button variant="outline" size="sm" onClick={() => setShortTermGoals([...shortTermGoals, { goal: "", timeframe: "2 weeks", measure: "", achieved: false }])}>
                <Plus className="h-3 w-3 mr-1" /> Add short-term goal
              </Button>
            )}
          </div>

          <div className="mt-4">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Long-term Goals</h3>
            {longTermGoals.map((g, idx) => (
              <div key={idx} className="flex items-start gap-2 mb-2">
                <div className="flex-1 grid sm:grid-cols-3 gap-2">
                  <Input
                    placeholder="Goal description"
                    value={g.goal}
                    onChange={(e) => {
                      const next = [...longTermGoals];
                      next[idx] = { ...next[idx], goal: e.target.value };
                      setLongTermGoals(next);
                    }}
                    readOnly={isReadOnly}
                    className="h-8 text-xs sm:col-span-1"
                    data-testid={`input-ltg-goal-${idx}`}
                  />
                  <Input
                    placeholder="Timeframe (e.g. 8 weeks)"
                    value={g.timeframe}
                    onChange={(e) => {
                      const next = [...longTermGoals];
                      next[idx] = { ...next[idx], timeframe: e.target.value };
                      setLongTermGoals(next);
                    }}
                    readOnly={isReadOnly}
                    className="h-8 text-xs"
                  />
                  <Input
                    placeholder="Measurable outcome"
                    value={g.measure}
                    onChange={(e) => {
                      const next = [...longTermGoals];
                      next[idx] = { ...next[idx], measure: e.target.value };
                      setLongTermGoals(next);
                    }}
                    readOnly={isReadOnly}
                    className="h-8 text-xs"
                  />
                </div>
                {!isReadOnly && longTermGoals.length > 1 && (
                  <Button variant="ghost" size="sm" className="h-8 w-8 p-0"
                    onClick={() => setLongTermGoals(longTermGoals.filter((_, i) => i !== idx))}>
                    <Trash2 className="h-3 w-3" />
                  </Button>
                )}
              </div>
            ))}
            {!isReadOnly && (
              <Button variant="outline" size="sm" onClick={() => setLongTermGoals([...longTermGoals, { goal: "", timeframe: "8 weeks", measure: "", achieved: false }])}>
                <Plus className="h-3 w-3 mr-1" /> Add long-term goal
              </Button>
            )}
          </div>
        </Section>

        <Section
          id="interventions"
          title="Planned Interventions"
          badge={<span className="text-xs bg-muted px-1.5 rounded">{interventions.filter((i) => i.type).length}</span>}
          open={openSections.has("interventions")}
          onToggle={() => toggleSection("interventions")}
        >
          {interventions.map((intv, idx) => (
            <div key={idx} className="flex items-start gap-2 mb-2">
              <div className="flex-1 grid sm:grid-cols-3 gap-2">
                <Select
                  value={intv.type || "none"}
                  onValueChange={(v) => {
                    const next = [...interventions];
                    next[idx] = { ...next[idx], type: v === "none" ? "" : v };
                    setInterventions(next);
                  }}
                  disabled={isReadOnly}
                >
                  <SelectTrigger className="h-8 text-xs" data-testid={`select-intervention-${idx}`}>
                    <SelectValue placeholder="Select type…" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Select type…</SelectItem>
                    <SelectItem value="Manual therapy">Manual therapy</SelectItem>
                    <SelectItem value="Therapeutic exercise">Therapeutic exercise</SelectItem>
                    <SelectItem value="Electrotherapy">Electrotherapy</SelectItem>
                    <SelectItem value="Hydrotherapy">Hydrotherapy</SelectItem>
                    <SelectItem value="Taping/bracing">Taping/bracing</SelectItem>
                    <SelectItem value="Gait training">Gait training</SelectItem>
                    <SelectItem value="Balance training">Balance training</SelectItem>
                    <SelectItem value="Stretching">Stretching</SelectItem>
                    <SelectItem value="Strengthening">Strengthening</SelectItem>
                    <SelectItem value="Neuromuscular re-education">Neuromuscular re-education</SelectItem>
                    <SelectItem value="Patient education">Patient education</SelectItem>
                    <SelectItem value="Dry needling">Dry needling</SelectItem>
                    <SelectItem value="Ultrasound">Ultrasound</SelectItem>
                    <SelectItem value="TENS">TENS</SelectItem>
                    <SelectItem value="Heat/cold therapy">Heat/cold therapy</SelectItem>
                    <SelectItem value="Other">Other</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  placeholder="Details / technique"
                  value={intv.details}
                  onChange={(e) => {
                    const next = [...interventions];
                    next[idx] = { ...next[idx], details: e.target.value };
                    setInterventions(next);
                  }}
                  readOnly={isReadOnly}
                  className="h-8 text-xs"
                />
                <Input
                  placeholder="Frequency (e.g. 3x/wk)"
                  value={intv.frequency}
                  onChange={(e) => {
                    const next = [...interventions];
                    next[idx] = { ...next[idx], frequency: e.target.value };
                    setInterventions(next);
                  }}
                  readOnly={isReadOnly}
                  className="h-8 text-xs"
                />
              </div>
              {!isReadOnly && interventions.length > 1 && (
                <Button variant="ghost" size="sm" className="h-8 w-8 p-0"
                  onClick={() => setInterventions(interventions.filter((_, i) => i !== idx))}>
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
          ))}
          {!isReadOnly && (
            <Button variant="outline" size="sm" onClick={() => setInterventions([...interventions, { type: "", details: "", frequency: "" }])}>
              <Plus className="h-3 w-3 mr-1" /> Add intervention
            </Button>
          )}
        </Section>

        <Section
          id="schedule"
          title="Session Schedule & HEP"
          open={openSections.has("schedule")}
          onToggle={() => toggleSection("schedule")}
        >
          <div className="grid sm:grid-cols-4 gap-3">
            <div>
              <Label className="text-xs">Frequency / week</Label>
              <Input
                type="number" min={1} max={14}
                value={sessionFrequency}
                onChange={(e) => setSessionFrequency(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                data-testid="input-plan-frequency"
              />
            </div>
            <div>
              <Label className="text-xs">Duration (weeks)</Label>
              <Input
                type="number" min={1} max={104}
                value={programmeDurationWeeks}
                onChange={(e) => setProgrammeDurationWeeks(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                data-testid="input-plan-duration"
              />
            </div>
            <div>
              <Label className="text-xs">Total sessions</Label>
              <Input
                type="number" min={1}
                value={totalSessionsPlanned}
                onChange={(e) => setTotalSessionsPlanned(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                placeholder={calculatedTotal ? `~${calculatedTotal}` : ""}
                data-testid="input-plan-total"
              />
              {calculatedTotal && !totalSessionsPlanned && (
                <p className="text-[10px] text-muted-foreground mt-0.5">Calculated: ~{calculatedTotal} sessions</p>
              )}
            </div>
            <div>
              <Label className="text-xs">Review every (sessions)</Label>
              <Input
                type="number" min={1} max={50}
                value={reviewIntervalSessions}
                onChange={(e) => setReviewIntervalSessions(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                data-testid="input-plan-review"
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="hep-included-plan"
              type="checkbox"
              checked={hepIncluded}
              onChange={(e) => setHepIncluded(e.target.checked)}
              disabled={isReadOnly}
              data-testid="checkbox-plan-hep"
            />
            <Label htmlFor="hep-included-plan" className="text-xs">Include home exercise programme (HEP)</Label>
          </div>
          <div>
            <Label className="text-xs">Precautions / Contraindications</Label>
            <Textarea
              rows={2}
              value={precautions}
              onChange={(e) => setPrecautions(e.target.value)}
              readOnly={isReadOnly}
              className="text-xs"
              data-testid="textarea-plan-precautions"
            />
          </div>
        </Section>

        {aiDraft && (
          <Section
            id="ai"
            title="AI Treatment Plan"
            open={openSections.has("ai")}
            onToggle={() => toggleSection("ai")}
          >
            <AiInsightCard
              title="AI-Generated Plan Draft"
              modelUsed={aiMeta.modelUsed}
              source={aiMeta.source}
              latencyMs={aiMeta.latencyMs}
              content={
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Button size="sm" onClick={applyAiDraft} disabled={isReadOnly}>
                      <CheckCircle2 className="h-3 w-3 mr-1" /> Apply AI draft
                    </Button>
                    <p className="text-[10px] text-muted-foreground">Review and edit after applying</p>
                  </div>
                  {Array.isArray((aiDraft as Record<string, unknown>).precautions_to_highlight) && (
                    <div>
                      <p className="text-xs font-medium mb-1">Precautions</p>
                      <ul className="text-xs text-muted-foreground list-disc pl-4 space-y-0.5">
                        {((aiDraft as Record<string, unknown>).precautions_to_highlight as string[]).map((p, i) => (
                          <li key={i}>{p}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              }
            />
          </Section>
        )}

        {recoveryTimeline && (
          <Section
            id="recovery"
            title="AI Recovery Timeline"
            open={openSections.has("recovery")}
            onToggle={() => toggleSection("recovery")}
          >
            <AiInsightCard
              title="Predicted Recovery Timeline"
              modelUsed={recoveryMeta.modelUsed}
              source={recoveryMeta.source}
              latencyMs={recoveryMeta.latencyMs}
              content={
                <div className="space-y-3">
                  <div className="flex items-center gap-4">
                    <div className="text-center">
                      <p className="text-2xl font-bold text-primary">{recoveryTimeline.estimated_weeks_to_discharge}</p>
                      <p className="text-[10px] text-muted-foreground">weeks to discharge</p>
                    </div>
                    <div className="text-center">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${
                        recoveryTimeline.confidence === "high" ? "bg-emerald-100 text-emerald-700" :
                        recoveryTimeline.confidence === "moderate" ? "bg-amber-100 text-amber-700" :
                        "bg-red-100 text-red-700"
                      }`}>
                        {recoveryTimeline.confidence} confidence
                      </span>
                    </div>
                  </div>
                  {recoveryTimeline.key_prognostic_factors.length > 0 && (
                    <div>
                      <p className="text-xs font-medium mb-1">Key Prognostic Factors</p>
                      <ul className="text-xs text-muted-foreground list-disc pl-4 space-y-0.5">
                        {recoveryTimeline.key_prognostic_factors.map((f, i) => <li key={i}>{f}</li>)}
                      </ul>
                    </div>
                  )}
                  {recoveryTimeline.factors_that_may_delay.length > 0 && (
                    <div>
                      <p className="text-xs font-medium mb-1">Factors That May Delay Recovery</p>
                      <ul className="text-xs text-amber-600 list-disc pl-4 space-y-0.5">
                        {recoveryTimeline.factors_that_may_delay.map((f, i) => <li key={i}>{f}</li>)}
                      </ul>
                    </div>
                  )}
                  {recoveryTimeline.disclaimer && (
                    <p className="text-[10px] text-muted-foreground italic border-t pt-2">{recoveryTimeline.disclaimer}</p>
                  )}
                </div>
              }
            />
          </Section>
        )}

        {isEdit && existingPlan?.planStatus === "active" && (
          <Section
            id="consent"
            title="Patient Consent"
            open={openSections.has("consent")}
            onToggle={() => toggleSection("consent")}
          >
            {existingPlan.patientConsent ? (
              <div className="flex items-center gap-2 text-sm text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                <span>Patient consent recorded on {existingPlan.patientConsentAt ? new Date(existingPlan.patientConsentAt).toLocaleString() : "—"}</span>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Record that the patient has been informed about and consented to this treatment plan.
                </p>
                <Button onClick={handleConsent} data-testid="button-plan-consent">
                  <CheckCircle2 className="h-4 w-4 mr-1" /> Record patient consent
                </Button>
              </div>
            )}
          </Section>
        )}

        <div className="fixed bottom-0 left-0 right-0 bg-background border-t px-4 py-3 flex items-center justify-between z-50">
          <div className="flex items-center gap-2">
            {!isReadOnly && (
              <>
                <Button onClick={() => void handleAiGenerate()} disabled={aiLoading} variant="outline" size="sm">
                  <Sparkles className="h-4 w-4 mr-1" />
                  {aiLoading ? "Generating…" : "AI assist"}
                </Button>
                <Button onClick={() => void handleRecoveryTimeline()} disabled={recoveryLoading} variant="outline" size="sm">
                  <Clock className="h-4 w-4 mr-1" />
                  {recoveryLoading ? "Predicting…" : "Recovery timeline"}
                </Button>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isEdit && existingPlan?.planStatus === "active" && (
              <Button variant="destructive" size="sm" onClick={() => void handleCancel()}>
                <XCircle className="h-4 w-4 mr-1" /> Cancel plan
              </Button>
            )}
            {!isReadOnly && (
              <Button onClick={() => void handleSave()} disabled={saving} data-testid="button-plan-save">
                <Clock className="h-4 w-4 mr-1" />
                {saving ? "Saving…" : isEdit ? "Update plan" : "Create plan"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
