import { useEffect, useState, useCallback } from "react";
import { ArrowLeft, Sparkles, AlertTriangle, CheckCircle2 } from "lucide-react";
import {
  physioApi,
  describePhysioSaveError,
  type PhysioProgressReview,
  type PhysioSession,
  type PhysioOutcomeScore,
  type ReviewTrajectory,
  type ReviewDecision,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PhysioSubNav } from "./PhysioSubNav";
import { AiInsightCard } from "./AiInsightCard";
import { useToast } from "@/hooks/use-toast";

type SectionKey =
  | "context"
  | "outcomes"
  | "metrics"
  | "goals"
  | "trajectory"
  | "decision"
  | "ai";

interface OutcomeCompareRow {
  scoreName: string;
  initial: { rawScore: number | null; date: string } | null;
  current: { rawScore: number | null; date: string } | null;
  delta: number | null;
}

function buildOutcomeComparison(outcomes: PhysioOutcomeScore[]): OutcomeCompareRow[] {
  const byName = new Map<string, PhysioOutcomeScore[]>();
  for (const o of outcomes) {
    const arr = byName.get(o.scoreName) ?? [];
    arr.push(o);
    byName.set(o.scoreName, arr);
  }
  const rows: OutcomeCompareRow[] = [];
  for (const [scoreName, arr] of byName) {
    const sorted = arr.slice().sort(
      (a, b) => new Date(a.scoreDate).getTime() - new Date(b.scoreDate).getTime(),
    );
    const baseline = sorted.find((o) => o.measurementPoint === "baseline") ?? sorted[0];
    const current = sorted[sorted.length - 1];
    const initialRaw = baseline?.rawScore != null ? Number(baseline.rawScore) : null;
    const currentRaw = current?.rawScore != null ? Number(current.rawScore) : null;
    const delta =
      initialRaw != null && currentRaw != null && current?.id !== baseline?.id
        ? currentRaw - initialRaw
        : null;
    rows.push({
      scoreName,
      initial: baseline ? { rawScore: initialRaw, date: baseline.scoreDate } : null,
      current:
        current && current.id !== baseline?.id
          ? { rawScore: currentRaw, date: current.scoreDate }
          : null,
      delta,
    });
  }
  return rows.sort((a, b) => a.scoreName.localeCompare(b.scoreName));
}

interface GoalsReviewStruct {
  achieved: string[];
  partial: string[];
  notAchieved: string[];
  notes: string;
}

function parseGoalsReview(input: unknown): GoalsReviewStruct {
  const empty: GoalsReviewStruct = { achieved: [], partial: [], notAchieved: [], notes: "" };
  if (!input || typeof input !== "object") return empty;
  const obj = input as Record<string, unknown>;
  return {
    achieved: Array.isArray(obj.achieved) ? (obj.achieved as unknown[]).map((s) => String(s)) : [],
    partial: Array.isArray(obj.partial) ? (obj.partial as unknown[]).map((s) => String(s)) : [],
    notAchieved: Array.isArray(obj.notAchieved)
      ? (obj.notAchieved as unknown[]).map((s) => String(s))
      : [],
    notes: typeof obj.notes === "string" ? obj.notes : "",
  };
}

function splitLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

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

function PainScoreSlider({
  value,
  onChange,
  readOnly,
}: {
  value: number | null;
  onChange: (v: number) => void;
  readOnly?: boolean;
}) {
  return (
    <div className="space-y-1" data-testid="pain-slider">
      <div className="flex items-center gap-0.5">
        {Array.from({ length: 11 }, (_, i) => (
          <button
            key={i}
            type="button"
            disabled={readOnly}
            onClick={() => onChange(i)}
            className={`w-7 h-7 rounded text-xs font-medium border transition-colors ${
              value === i
                ? i <= 3
                  ? "bg-emerald-500 text-white border-emerald-600"
                  : i <= 6
                    ? "bg-amber-500 text-white border-amber-600"
                    : "bg-red-500 text-white border-red-600"
                : "bg-card border-border hover:bg-muted"
            } ${readOnly ? "cursor-default" : "cursor-pointer"}`}
            data-testid={`pain-slider-${i}`}
          >
            {i}
          </button>
        ))}
      </div>
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>No pain</span>
        <span>Worst</span>
      </div>
    </div>
  );
}

interface AiTrajectoryPayload {
  trajectory: "improving" | "stable" | "plateau" | "deteriorating";
  trajectory_summary: string;
  goal_achievement_rate: number;
  predicted_sessions_to_discharge: number;
  clinical_recommendation: "continue" | "modify_plan" | "escalate";
  recommendation_rationale: string;
  specific_alerts: string[];
}

function aiTrajectoryToReviewTrajectory(t: AiTrajectoryPayload["trajectory"]): ReviewTrajectory {
  switch (t) {
    case "improving": return "improving";
    case "deteriorating": return "deteriorating";
    case "stable":
    case "plateau":
    default:
      return "static";
  }
}

function aiRecToDecision(r: AiTrajectoryPayload["clinical_recommendation"]): ReviewDecision {
  switch (r) {
    case "modify_plan": return "modify_plan";
    case "escalate": return "refer_back";
    case "continue":
    default:
      return "continue";
  }
}

/**
 * Task #1120 / #1154 — the progress-review form, extracted from the
 * full-page `PhysioProgressReview` route so the same clinical form can
 * be reused inline.
 *
 * `layout="page"` renders the standalone route chrome (the physio
 * sub-nav, a back button, and a fixed action bar pinned to the bottom
 * of the viewport). `layout="modal"` strips the page chrome and uses a
 * static action bar so the form sits naturally inside a dialog/drawer
 * (the dashboard "Next reviews due" widget opens it pre-filled with the
 * episode it surfaced).
 *
 * Navigation is fully delegated to the host via `onSaved`/`onCancel`,
 * so neither variant has to know about routing — the page wrapper
 * redirects after a create; the modal closes and drops the resolved
 * row from the widget.
 */
export function ProgressReviewForm({
  episodeId,
  reviewId,
  layout = "page",
  onSaved,
  onCancel,
  contextLabel,
}: {
  episodeId: number;
  reviewId?: number;
  layout?: "page" | "modal";
  /** Called after a successful create/update. `isEdit` distinguishes them. */
  onSaved?: (review: PhysioProgressReview, isEdit: boolean) => void;
  onCancel?: () => void;
  /** Extra context line shown in the form header (e.g. patient name). */
  contextLabel?: string;
}) {
  const isEdit = reviewId != null;
  const { toast } = useToast();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [existing, setExisting] = useState<PhysioProgressReview | null>(null);

  const [sessionsSinceLast, setSessionsSinceLast] = useState("");
  const [painScore, setPainScore] = useState<number | null>(null);
  const [romNotes, setRomNotes] = useState("");
  const [strengthNotes, setStrengthNotes] = useState("");
  const [functionalNotes, setFunctionalNotes] = useState("");
  const [goalsAchievedText, setGoalsAchievedText] = useState("");
  const [goalsPartialText, setGoalsPartialText] = useState("");
  const [goalsNotAchievedText, setGoalsNotAchievedText] = useState("");
  const [goalsReviewNotes, setGoalsReviewNotes] = useState("");
  const [outcomeRows, setOutcomeRows] = useState<OutcomeCompareRow[]>([]);
  const [aiTrajectory, setAiTrajectory] = useState<ReviewTrajectory | "">("");
  const [aiTrajectoryDetail, setAiTrajectoryDetail] = useState("");
  const [clinicalDecision, setClinicalDecision] = useState<ReviewDecision | "">("");
  const [planModificationNotes, setPlanModificationNotes] = useState("");
  const [referringDoctorNotified, setReferringDoctorNotified] = useState(false);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiTrajectoryPayload | null>(null);
  const [aiMeta, setAiMeta] = useState<{ modelUsed?: string; source?: string; latencyMs?: number }>({});

  const [openSections, setOpenSections] = useState<Set<SectionKey>>(
    new Set(["context", "outcomes", "metrics", "goals", "trajectory", "decision"]),
  );

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // Load existing review when editing
  useEffect(() => {
    if (!isEdit) return;
    setLoading(true);
    physioApi.getReview(reviewId!)
      .then((r) => {
        setExisting(r);
        if (r.sessionsSinceLast != null) setSessionsSinceLast(String(r.sessionsSinceLast));
        if (r.painScore != null) setPainScore(r.painScore);
        if (r.romMeasurements && typeof r.romMeasurements === "object" && (r.romMeasurements as { notes?: string }).notes) {
          setRomNotes(String((r.romMeasurements as { notes?: string }).notes));
        }
        if (r.strengthTesting && typeof r.strengthTesting === "object" && (r.strengthTesting as { notes?: string }).notes) {
          setStrengthNotes(String((r.strengthTesting as { notes?: string }).notes));
        }
        if (r.functionalScores && typeof r.functionalScores === "object" && (r.functionalScores as { notes?: string }).notes) {
          setFunctionalNotes(String((r.functionalScores as { notes?: string }).notes));
        }
        const parsedGoals = parseGoalsReview(r.goalsReview);
        if (parsedGoals.achieved.length) setGoalsAchievedText(parsedGoals.achieved.join("\n"));
        if (parsedGoals.partial.length) setGoalsPartialText(parsedGoals.partial.join("\n"));
        if (parsedGoals.notAchieved.length) setGoalsNotAchievedText(parsedGoals.notAchieved.join("\n"));
        if (parsedGoals.notes) setGoalsReviewNotes(parsedGoals.notes);
        if (r.aiTrajectory) setAiTrajectory(r.aiTrajectory);
        if (r.aiTrajectoryDetail) setAiTrajectoryDetail(r.aiTrajectoryDetail);
        if (r.clinicalDecision) setClinicalDecision(r.clinicalDecision);
        if (r.planModificationNotes) setPlanModificationNotes(r.planModificationNotes);
        setReferringDoctorNotified(r.referringDoctorNotified);
      })
      .catch((e) => toast({ title: "Failed to load review", description: (e as Error).message, variant: "destructive" }))
      .finally(() => setLoading(false));
  }, [reviewId, isEdit, toast]);

  // Auto-default sessions since last review (new only)
  useEffect(() => {
    if (isEdit) return;
    let cancelled = false;
    (async () => {
      try {
        const [sessRes, reviewsRes] = await Promise.all([
          physioApi.listSessions(episodeId),
          physioApi.listReviews(episodeId),
        ]);
        if (cancelled) return;
        const lastReview = reviewsRes.reviews
          .map((r) => new Date(r.reviewDate).getTime())
          .sort((a, b) => b - a)[0];
        const attendedSinceLast = (sessRes.sessions as PhysioSession[]).filter((s) => {
          if (s.attendanceStatus !== "present") return false;
          if (!s.sessionDate) return false;
          if (!lastReview) return true;
          return new Date(s.sessionDate).getTime() > lastReview;
        }).length;
        setSessionsSinceLast(String(attendedSinceLast));
      } catch {
        // non-fatal: leave blank
      }
    })();
    return () => { cancelled = true; };
  }, [episodeId, isEdit]);

  // Outcome comparison (initial vs current) — load once
  useEffect(() => {
    let cancelled = false;
    Promise.resolve(physioApi.listOutcomes(episodeId))
      .then((res) => {
        if (cancelled) return;
        setOutcomeRows(buildOutcomeComparison(res.outcomes as PhysioOutcomeScore[]));
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [episodeId]);

  const handleAiAnalyse = async () => {
    setAiLoading(true);
    try {
      const [sessRes, outcomeRes] = await Promise.all([
        physioApi.listSessions(episodeId),
        physioApi.listOutcomes(episodeId),
      ]);
      const sessions = sessRes.sessions as PhysioSession[];
      const pain_scores = sessions
        .filter((s) => s.attendanceStatus === "present" && s.painScore != null)
        .map((s) => s.painScore as number);
      const outcome_scores = (outcomeRes.outcomes as PhysioOutcomeScore[])
        .filter((o) => o.rawScore != null)
        .map((o) => ({
          score_name: o.scoreName,
          raw_score: Number(o.rawScore),
          max_score: o.maxScore != null ? Number(o.maxScore) : undefined,
        }));
      const ep = await physioApi.getEpisode(episodeId);
      const result = await physioApi.ai<AiTrajectoryPayload>("analyseProgressTrajectory", {
        episode_id: episodeId,
        pain_scores,
        outcome_scores,
        sessions_completed: ep.sessionsCompleted,
        sessions_planned: ep.totalSessionsPlanned ?? undefined,
      });
      setAiResult(result.data);
      setAiMeta({ modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
      if (!openSections.has("ai")) {
        setOpenSections((prev) => new Set([...prev, "ai"]));
      }
      toast({ title: "AI analysis ready" });
    } catch {
      toast({ title: "AI unavailable", description: "Complete the trajectory manually.", variant: "destructive" });
    } finally {
      setAiLoading(false);
    }
  };

  const applyAi = () => {
    if (!aiResult) return;
    setAiTrajectory(aiTrajectoryToReviewTrajectory(aiResult.trajectory));
    setAiTrajectoryDetail(aiResult.trajectory_summary || aiResult.recommendation_rationale || "");
    setClinicalDecision(aiRecToDecision(aiResult.clinical_recommendation));
    if (aiResult.clinical_recommendation === "modify_plan" && aiResult.recommendation_rationale) {
      setPlanModificationNotes((prev) => prev || aiResult.recommendation_rationale);
    }
    toast({ title: "AI applied", description: "Review and adjust before saving." });
  };

  const buildPayload = () => {
    const body: Record<string, unknown> = { episodeId };
    if (painScore != null) body.painScore = painScore;
    if (romNotes.trim()) body.romMeasurements = { notes: romNotes.trim() };
    if (strengthNotes.trim()) body.strengthTesting = { notes: strengthNotes.trim() };
    if (functionalNotes.trim()) body.functionalScores = { notes: functionalNotes.trim() };
    const achieved = splitLines(goalsAchievedText);
    const partial = splitLines(goalsPartialText);
    const notAchieved = splitLines(goalsNotAchievedText);
    const notes = goalsReviewNotes.trim();
    if (achieved.length || partial.length || notAchieved.length || notes) {
      body.goalsReview = { achieved, partial, notAchieved, notes };
    }
    if (aiTrajectory) body.aiTrajectory = aiTrajectory;
    if (aiTrajectoryDetail.trim()) body.aiTrajectoryDetail = aiTrajectoryDetail.trim();
    if (clinicalDecision) body.clinicalDecision = clinicalDecision;
    if (planModificationNotes.trim()) body.planModificationNotes = planModificationNotes.trim();
    body.referringDoctorNotified = referringDoctorNotified;
    return body;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (isEdit) {
        const r = await physioApi.updateReview(reviewId!, buildPayload());
        toast({ title: "Review updated" });
        onSaved?.(r, true);
      } else {
        const r = await physioApi.createReview(buildPayload());
        toast({ title: "Review saved" });
        onSaved?.(r, false);
      }
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    if (layout === "page") {
      return (
        <div>
          <PhysioSubNav />
          <div className="max-w-5xl mx-auto p-4 md:p-6">
            <div className="text-sm text-muted-foreground">Loading review…</div>
          </div>
        </div>
      );
    }
    return (
      <div className="p-2 text-sm text-muted-foreground" data-testid="text-physio-review-loading">
        Loading review…
      </div>
    );
  }

  const body = (
    <div className={layout === "page" ? "space-y-4" : "space-y-4"}>
      <div className="flex items-center gap-3">
        {layout === "page" && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onCancel?.()}
            data-testid="button-physio-review-back"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
        )}
        {layout === "page" && (
          <div>
            <h1 className="text-lg font-semibold">
              {isEdit ? "Progress Review" : "New Progress Review"}
            </h1>
            <p className="text-xs text-muted-foreground">
              Episode #{episodeId}
              {existing && ` · ${new Date(existing.reviewDate).toLocaleDateString()}`}
            </p>
          </div>
        )}
        {layout === "modal" && contextLabel && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="text-physio-review-context"
          >
            {contextLabel}
          </p>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleAiAnalyse()}
            disabled={aiLoading}
            data-testid="button-physio-review-ai"
          >
            <Sparkles className="h-4 w-4 mr-1" />
            {aiLoading ? "Analysing…" : "AI trajectory"}
          </Button>
        </div>
      </div>

      <Section
        id="context"
        title="Context"
        open={openSections.has("context")}
        onToggle={() => toggleSection("context")}
      >
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <Label>Sessions since last review</Label>
            <div
              className="mt-1 h-9 rounded-md border bg-muted/40 px-3 flex items-center text-sm"
              data-testid="input-physio-review-sessions-since"
            >
              {sessionsSinceLast === "" ? "—" : sessionsSinceLast}
            </div>
            <p className="text-[10px] text-muted-foreground mt-1">
              Auto-computed by the server from attended sessions since the last review.
            </p>
          </div>
          <div>
            <Label>Current pain (0–10)</Label>
            <PainScoreSlider value={painScore} onChange={setPainScore} />
          </div>
        </div>
      </Section>

      <Section
        id="metrics"
        title="Re-assessment metrics"
        open={openSections.has("metrics")}
        onToggle={() => toggleSection("metrics")}
      >
        <div>
          <Label>Range of motion</Label>
          <Textarea
            rows={2}
            value={romNotes}
            onChange={(e) => setRomNotes(e.target.value)}
            placeholder="e.g. R shoulder flex 140° (was 120°), abd 110° (was 95°)"
            data-testid="textarea-physio-review-rom"
          />
        </div>
        <div>
          <Label>Strength testing</Label>
          <Textarea
            rows={2}
            value={strengthNotes}
            onChange={(e) => setStrengthNotes(e.target.value)}
            placeholder="e.g. R quads 4/5 (was 3+/5), R hamstrings 4/5"
            data-testid="textarea-physio-review-strength"
          />
        </div>
        <div>
          <Label>Functional scores</Label>
          <Textarea
            rows={2}
            value={functionalNotes}
            onChange={(e) => setFunctionalNotes(e.target.value)}
            placeholder="e.g. TUG 12s (was 18s), 10MWT 1.1m/s"
            data-testid="textarea-physio-review-functional"
          />
        </div>
      </Section>

      <Section
        id="outcomes"
        title="Outcome score comparison"
        badge={
          outcomeRows.length > 0 ? (
            <span className="text-[10px] text-muted-foreground">
              {outcomeRows.length} {outcomeRows.length === 1 ? "score" : "scores"}
            </span>
          ) : undefined
        }
        open={openSections.has("outcomes")}
        onToggle={() => toggleSection("outcomes")}
      >
        {outcomeRows.length === 0 ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="text-physio-review-outcomes-empty"
          >
            No outcome scores recorded for this episode yet.
          </p>
        ) : (
          <div
            className="overflow-x-auto"
            data-testid="table-physio-review-outcomes"
          >
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-1 pr-3 font-medium">Score</th>
                  <th className="py-1 pr-3 font-medium">Initial</th>
                  <th className="py-1 pr-3 font-medium">Current</th>
                  <th className="py-1 font-medium">Change</th>
                </tr>
              </thead>
              <tbody>
                {outcomeRows.map((row) => (
                  <tr
                    key={row.scoreName}
                    className="border-b last:border-b-0"
                    data-testid={`row-physio-review-outcome-${row.scoreName}`}
                  >
                    <td className="py-1.5 pr-3 font-medium">{row.scoreName}</td>
                    <td className="py-1.5 pr-3">
                      {row.initial?.rawScore != null
                        ? `${row.initial.rawScore} (${new Date(row.initial.date).toLocaleDateString()})`
                        : "—"}
                    </td>
                    <td className="py-1.5 pr-3">
                      {row.current?.rawScore != null
                        ? `${row.current.rawScore} (${new Date(row.current.date).toLocaleDateString()})`
                        : "—"}
                    </td>
                    <td className="py-1.5">
                      {row.delta == null ? (
                        "—"
                      ) : (
                        <span
                          className={
                            row.delta > 0
                              ? "text-emerald-700"
                              : row.delta < 0
                                ? "text-red-700"
                                : "text-muted-foreground"
                          }
                        >
                          {row.delta > 0 ? "+" : ""}
                          {row.delta}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section
        id="goals"
        title="Goals review"
        open={openSections.has("goals")}
        onToggle={() => toggleSection("goals")}
      >
        <div>
          <Label>Goals achieved (one per line)</Label>
          <Textarea
            rows={2}
            value={goalsAchievedText}
            onChange={(e) => setGoalsAchievedText(e.target.value)}
            placeholder="Short/long-term goals the patient has met."
            data-testid="textarea-physio-review-goals-achieved"
          />
        </div>
        <div>
          <Label>Goals partially achieved (one per line)</Label>
          <Textarea
            rows={2}
            value={goalsPartialText}
            onChange={(e) => setGoalsPartialText(e.target.value)}
            placeholder="Goals showing progress but not yet met."
            data-testid="textarea-physio-review-goals-partial"
          />
        </div>
        <div>
          <Label>Goals not achieved (one per line)</Label>
          <Textarea
            rows={2}
            value={goalsNotAchievedText}
            onChange={(e) => setGoalsNotAchievedText(e.target.value)}
            placeholder="Goals with no measurable progress."
            data-testid="textarea-physio-review-goals-not"
          />
        </div>
        <div>
          <Label>Goals notes</Label>
          <Textarea
            rows={2}
            value={goalsReviewNotes}
            onChange={(e) => setGoalsReviewNotes(e.target.value)}
            placeholder="Additional context on goal progress."
            data-testid="textarea-physio-review-goals"
          />
        </div>
      </Section>

      {aiResult && (
        <Section
          id="ai"
          title="AI trajectory analysis"
          badge={<span className="text-xs bg-indigo-100 text-indigo-700 px-1.5 rounded">AI</span>}
          open={openSections.has("ai")}
          onToggle={() => toggleSection("ai")}
        >
          <AiInsightCard
            title="Progress trajectory"
            modelUsed={aiMeta.modelUsed}
            source={aiMeta.source}
            latencyMs={aiMeta.latencyMs}
            content={
              <div className="space-y-2">
                <div className="grid sm:grid-cols-3 gap-2 text-xs">
                  <div>
                    <span className="text-muted-foreground">Trajectory: </span>
                    <span className="font-medium capitalize">{aiResult.trajectory}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Goal achievement: </span>
                    <span className="font-medium">{Math.round(aiResult.goal_achievement_rate * 100)}%</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Predicted sessions to discharge: </span>
                    <span className="font-medium">{aiResult.predicted_sessions_to_discharge}</span>
                  </div>
                </div>
                {aiResult.trajectory_summary && (
                  <p className="text-sm">{aiResult.trajectory_summary}</p>
                )}
                <div className="text-xs">
                  <span className="text-muted-foreground">Recommendation: </span>
                  <span className="font-medium capitalize">{aiResult.clinical_recommendation.replace("_", " ")}</span>
                  {aiResult.recommendation_rationale && ` — ${aiResult.recommendation_rationale}`}
                </div>
                {aiResult.specific_alerts.length > 0 && (
                  <ul className="text-xs space-y-1 mt-2">
                    {aiResult.specific_alerts.map((a, i) => (
                      <li key={i} className="flex items-start gap-1.5">
                        <AlertTriangle className="h-3 w-3 mt-0.5 text-amber-600 shrink-0" />
                        <span>{a}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="pt-2">
                  <Button size="sm" onClick={applyAi} data-testid="button-physio-review-apply-ai">
                    <CheckCircle2 className="h-4 w-4 mr-1" /> Apply to form
                  </Button>
                </div>
              </div>
            }
          />
        </Section>
      )}

      <Section
        id="trajectory"
        title="Trajectory & detail"
        open={openSections.has("trajectory")}
        onToggle={() => toggleSection("trajectory")}
      >
        <div>
          <Label>Trajectory</Label>
          <Select
            value={aiTrajectory || "none"}
            onValueChange={(v) => setAiTrajectory(v === "none" ? "" : (v as ReviewTrajectory))}
          >
            <SelectTrigger data-testid="select-physio-review-trajectory">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">—</SelectItem>
              <SelectItem value="improving">Improving</SelectItem>
              <SelectItem value="static">Static</SelectItem>
              <SelectItem value="deteriorating">Deteriorating</SelectItem>
              <SelectItem value="mixed">Mixed</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Trajectory detail</Label>
          <Textarea
            rows={3}
            value={aiTrajectoryDetail}
            onChange={(e) => setAiTrajectoryDetail(e.target.value)}
            placeholder="Narrative summary of progress since last review"
            data-testid="textarea-physio-review-detail"
          />
        </div>
      </Section>

      <Section
        id="decision"
        title="Clinical decision"
        open={openSections.has("decision")}
        onToggle={() => toggleSection("decision")}
      >
        <div>
          <Label>Decision</Label>
          <Select
            value={clinicalDecision || "none"}
            onValueChange={(v) =>
              setClinicalDecision(v === "none" ? "" : (v as ReviewDecision))
            }
          >
            <SelectTrigger data-testid="select-physio-review-decision">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">—</SelectItem>
              <SelectItem value="continue">Continue current plan</SelectItem>
              <SelectItem value="modify_plan">Modify plan</SelectItem>
              <SelectItem value="discharge">Discharge</SelectItem>
              <SelectItem value="refer_back">Refer back to surgeon/MD</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Plan modification notes</Label>
          <Textarea
            rows={2}
            value={planModificationNotes}
            onChange={(e) => setPlanModificationNotes(e.target.value)}
            placeholder="What will change in the plan? (frequency, focus, exercises…)"
            data-testid="textarea-physio-review-mod"
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={referringDoctorNotified}
            onChange={(e) => setReferringDoctorNotified(e.target.checked)}
            data-testid="checkbox-physio-review-notify"
          />
          Referring doctor notified
        </label>
      </Section>
    </div>
  );

  const footer = (
    <Button
      variant="outline"
      size="sm"
      onClick={() => onCancel?.()}
      data-testid="button-physio-review-cancel"
    >
      Cancel
    </Button>
  );

  const saveButton = (
    <Button
      onClick={() => void handleSave()}
      disabled={saving}
      data-testid="button-physio-review-save"
    >
      {saving ? "Saving…" : isEdit ? "Save changes" : "Save review"}
    </Button>
  );

  if (layout === "modal") {
    return (
      <div>
        {body}
        <div className="border-t mt-4 pt-3 flex items-center justify-between gap-2">
          {footer}
          {saveButton}
        </div>
      </div>
    );
  }

  return (
    <div>
      <PhysioSubNav />
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4 pb-24">
        {body}
        <div className="fixed bottom-0 left-0 right-0 border-t bg-card/95 backdrop-blur z-10">
          <div className="max-w-5xl mx-auto p-3 flex items-center justify-between gap-2">
            {footer}
            {saveButton}
          </div>
        </div>
      </div>
    </div>
  );
}
