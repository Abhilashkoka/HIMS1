import { useEffect, useState, useCallback } from "react";
import { useParams, useLocation } from "wouter";
import { ArrowLeft, FileSignature, Sparkles, CheckCircle2, Lock } from "lucide-react";
import {
  physioApi,
  type PhysioDischargeAssessment,
  type PhysioEpisode,
  type PhysioSession,
  type PhysioOutcomeScore,
  type DischargeReason,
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

type SectionKey = "summary" | "comparison" | "metrics" | "goals" | "recommendations" | "ai";

interface OutcomeBeforeAfterRow {
  scoreName: string;
  before: { rawScore: number | null; date: string } | null;
  after: { rawScore: number | null; date: string } | null;
  delta: number | null;
}

function buildBeforeAfter(outcomes: PhysioOutcomeScore[]): OutcomeBeforeAfterRow[] {
  const byName = new Map<string, PhysioOutcomeScore[]>();
  for (const o of outcomes) {
    const arr = byName.get(o.scoreName) ?? [];
    arr.push(o);
    byName.set(o.scoreName, arr);
  }
  const rows: OutcomeBeforeAfterRow[] = [];
  for (const [scoreName, arr] of byName) {
    const sorted = arr.slice().sort(
      (a, b) => new Date(a.scoreDate).getTime() - new Date(b.scoreDate).getTime(),
    );
    const before = sorted.find((o) => o.measurementPoint === "baseline") ?? sorted[0];
    const after =
      sorted.slice().reverse().find((o) => o.measurementPoint === "discharge") ??
      sorted[sorted.length - 1];
    const beforeRaw = before?.rawScore != null ? Number(before.rawScore) : null;
    const afterRaw = after?.rawScore != null ? Number(after.rawScore) : null;
    const delta =
      beforeRaw != null && afterRaw != null && before?.id !== after?.id
        ? afterRaw - beforeRaw
        : null;
    rows.push({
      scoreName,
      before: before ? { rawScore: beforeRaw, date: before.scoreDate } : null,
      after:
        after && after.id !== before?.id
          ? { rawScore: afterRaw, date: after.scoreDate }
          : null,
      delta,
    });
  }
  return rows.sort((a, b) => a.scoreName.localeCompare(b.scoreName));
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

const REASONS: { value: DischargeReason; label: string }[] = [
  { value: "goals_met", label: "Goals met" },
  { value: "plateau", label: "Plateau" },
  { value: "patient_request", label: "Patient request" },
  { value: "non_compliance", label: "Non-compliance" },
  { value: "referred_back", label: "Referred back" },
  { value: "transferred", label: "Transferred" },
  { value: "other", label: "Other" },
];

interface AiDischargePayload {
  summary_text: string;
}

export default function PhysioDischarge() {
  const params = useParams<{ episodeId: string; dischargeId?: string }>();
  const episodeId = Number(params.episodeId);
  const routeDischargeId = params.dischargeId ? Number(params.dischargeId) : undefined;
  const isNew = !routeDischargeId;
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingLetter, setSendingLetter] = useState(false);
  const [discharge, setDischarge] = useState<PhysioDischargeAssessment | null>(null);
  const [episode, setEpisode] = useState<PhysioEpisode | null>(null);

  const [reason, setReason] = useState<DischargeReason>("goals_met");
  const [finalPainScore, setFinalPainScore] = useState("");
  const [outcomeSummary, setOutcomeSummary] = useState("");
  const [goalsAchievedText, setGoalsAchievedText] = useState("");
  const [goalsPartialText, setGoalsPartialText] = useState("");
  const [goalsNotAchievedText, setGoalsNotAchievedText] = useState("");
  const [residualLimitations, setResidualLimitations] = useState("");
  const [recommendations, setRecommendations] = useState("");
  const [referralOnDischarge, setReferralOnDischarge] = useState("");
  const [dischargeHepPrescribed, setDischargeHepPrescribed] = useState(false);
  const [returnIfNeeded, setReturnIfNeeded] = useState(true);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiDischargePayload | null>(null);
  const [aiMeta, setAiMeta] = useState<{ modelUsed?: string; source?: string; latencyMs?: number }>({});

  const [beforeAfterRows, setBeforeAfterRows] = useState<OutcomeBeforeAfterRow[]>([]);
  const [signed, setSigned] = useState(false);

  const [openSections, setOpenSections] = useState<Set<SectionKey>>(
    new Set(["summary", "comparison", "metrics", "goals", "recommendations"]),
  );

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const isLocked = discharge?.dischargeLetterSent === true;

  const populateFromRow = useCallback((d: PhysioDischargeAssessment) => {
    setDischarge(d);
    if (d.dischargeLetterSent === true) setSigned(true);
    if (d.dischargeReason) setReason(d.dischargeReason);
    if (d.finalPainScore != null) setFinalPainScore(String(d.finalPainScore));
    if (d.outcomeSummary) setOutcomeSummary(d.outcomeSummary);
    if (Array.isArray(d.goalsAchieved)) setGoalsAchievedText((d.goalsAchieved as string[]).join("\n"));
    if (Array.isArray(d.goalsPartial)) setGoalsPartialText((d.goalsPartial as string[]).join("\n"));
    if (Array.isArray(d.goalsNotAchieved)) setGoalsNotAchievedText((d.goalsNotAchieved as string[]).join("\n"));
    if (d.residualLimitations) setResidualLimitations(d.residualLimitations);
    if (d.recommendations) setRecommendations(d.recommendations);
    if (d.referralOnDischarge) setReferralOnDischarge(d.referralOnDischarge);
    setDischargeHepPrescribed(d.dischargeHepPrescribed);
    setReturnIfNeeded(d.returnIfNeeded);
    if (d.aiDischargeSummary) {
      setAiResult({ summary_text: d.aiDischargeSummary });
    }
  }, []);

  // Load episode + (existing or by-id) discharge
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const ep = await physioApi.getEpisode(episodeId);
        if (cancelled) return;
        setEpisode(ep);
        if (routeDischargeId) {
          const d = await physioApi.getDischargeById(routeDischargeId);
          if (cancelled) return;
          populateFromRow(d);
        } else {
          const r = await physioApi.getDischarge(episodeId);
          if (cancelled) return;
          if (r.discharge) {
            populateFromRow(r.discharge);
            // Bookmark the canonical URL
            setLocation(`/physio/episodes/${episodeId}/discharge/${r.discharge.id}`, { replace: true });
          }
        }
      } catch (e) {
        if (!cancelled) {
          toast({ title: "Failed to load discharge", description: (e as Error).message, variant: "destructive" });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [episodeId, routeDischargeId, populateFromRow, setLocation, toast]);

  // Outcome before/after comparison — load once per episode
  useEffect(() => {
    let cancelled = false;
    physioApi
      .listOutcomes(episodeId)
      .then((res) => {
        if (cancelled) return;
        setBeforeAfterRows(buildBeforeAfter(res.outcomes as PhysioOutcomeScore[]));
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [episodeId]);

  const handleAiSummarise = async () => {
    setAiLoading(true);
    try {
      const [sessionsRes, outcomesRes] = await Promise.all([
        physioApi.listSessions(episodeId),
        physioApi.listOutcomes(episodeId),
      ]);
      const sessions = sessionsRes.sessions as PhysioSession[];
      const attended = sessions.filter((s) => s.attendanceStatus === "present");
      const attendanceRate = sessions.length > 0 ? attended.length / sessions.length : 0;
      const outcomes = outcomesRes.outcomes as PhysioOutcomeScore[];
      const baseline = outcomes
        .filter((o) => o.measurementPoint === "baseline")
        .sort((a, b) => new Date(a.scoreDate).getTime() - new Date(b.scoreDate).getTime())[0];
      const last = outcomes
        .filter((o) => o.scoreName === baseline?.scoreName)
        .sort((a, b) => new Date(b.scoreDate).getTime() - new Date(a.scoreDate).getTime())[0];
      const goalsAchieved = goalsAchievedText.split("\n").map((l) => l.trim()).filter(Boolean);

      const result = await physioApi.ai<AiDischargePayload>("generateDischargeSummary", {
        episode_id: episodeId,
        diagnosis: episode?.diagnosis ?? undefined,
        total_sessions: attended.length,
        attendance_rate: Number(attendanceRate.toFixed(2)),
        initial_outcome: baseline ? {
          score_name: baseline.scoreName,
          raw_score: baseline.rawScore != null ? Number(baseline.rawScore) : undefined,
        } : undefined,
        final_outcome: last ? {
          score_name: last.scoreName,
          raw_score: last.rawScore != null ? Number(last.rawScore) : undefined,
        } : undefined,
        goals_achieved: goalsAchieved.length > 0 ? goalsAchieved : undefined,
        recommendations: recommendations || undefined,
      });
      setAiResult(result.data);
      setAiMeta({ modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
      if (!openSections.has("ai")) {
        setOpenSections((prev) => new Set([...prev, "ai"]));
      }
      toast({ title: "AI summary ready" });
    } catch {
      toast({ title: "AI unavailable", description: "Complete the summary manually.", variant: "destructive" });
    } finally {
      setAiLoading(false);
    }
  };

  const applyAiSummary = () => {
    if (!aiResult) return;
    setOutcomeSummary(aiResult.summary_text);
    toast({ title: "Summary applied" });
  };

  const buildPayload = () => {
    const body: Record<string, unknown> = {};
    body.dischargeReason = reason;
    if (finalPainScore !== "") body.finalPainScore = Number(finalPainScore);
    if (outcomeSummary.trim()) body.outcomeSummary = outcomeSummary.trim();
    const ach = goalsAchievedText.split("\n").map((l) => l.trim()).filter(Boolean);
    const part = goalsPartialText.split("\n").map((l) => l.trim()).filter(Boolean);
    const not = goalsNotAchievedText.split("\n").map((l) => l.trim()).filter(Boolean);
    if (ach.length) body.goalsAchieved = ach;
    if (part.length) body.goalsPartial = part;
    if (not.length) body.goalsNotAchieved = not;
    if (residualLimitations.trim()) body.residualLimitations = residualLimitations.trim();
    if (recommendations.trim()) body.recommendations = recommendations.trim();
    if (referralOnDischarge.trim()) body.referralOnDischarge = referralOnDischarge.trim();
    body.dischargeHepPrescribed = dischargeHepPrescribed;
    body.returnIfNeeded = returnIfNeeded;
    return body;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (discharge) {
        const updated = await physioApi.updateDischarge(discharge.id, buildPayload());
        populateFromRow(updated);
        toast({ title: "Discharge updated" });
      } else {
        const created = await physioApi.createDischarge({ episodeId, ...buildPayload() });
        populateFromRow(created);
        setLocation(`/physio/episodes/${episodeId}/discharge/${created.id}`, { replace: true });
        toast({ title: "Episode discharged" });
      }
    } catch (e) {
      const err = e as Error & { body?: { code?: string } };
      if (err?.body?.code === "DISCHARGE_EXISTS") {
        toast({ title: "Already discharged", description: "Reloading existing discharge.", variant: "destructive" });
        const r = await physioApi.getDischarge(episodeId);
        if (r.discharge) populateFromRow(r.discharge);
      } else if (err?.body?.code === "DISCHARGE_LOCKED") {
        toast({ title: "Locked", description: "Discharge letter has been sent — record is immutable.", variant: "destructive" });
      } else {
        toast({ title: "Save failed", description: err.message, variant: "destructive" });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSendLetter = async () => {
    if (!discharge) return;
    if (!signed) {
      toast({
        title: "Sign first",
        description: "Tick the sign box to confirm before sending the letter.",
        variant: "destructive",
      });
      return;
    }
    setSendingLetter(true);
    try {
      const updated = await physioApi.sendDischargeLetter(discharge.id);
      populateFromRow(updated);
      toast({ title: "Discharge letter sent" });
    } catch (e) {
      toast({ title: "Send failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSendingLetter(false);
    }
  };

  if (loading) {
    return (
      <div>
        <PhysioSubNav />
        <div className="max-w-5xl mx-auto p-4 md:p-6">
          <div className="text-sm text-muted-foreground">Loading discharge…</div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PhysioSubNav />
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4 pb-24">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLocation(`/physio/episodes/${episodeId}`)}
            data-testid="button-physio-discharge-back"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-semibold">
              {discharge ? "Discharge Assessment" : isNew ? "Discharge Episode" : "Discharge Assessment"}
            </h1>
            <p className="text-xs text-muted-foreground">
              Episode #{episodeId}
              {discharge && ` · ${new Date(discharge.dischargeDate).toLocaleDateString()}`}
              {episode?.totalSessionsPlanned != null && ` · ${episode.sessionsCompleted}/${episode.totalSessionsPlanned} sessions`}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {isLocked ? (
              <span
                className="text-xs px-2 py-1 rounded bg-blue-100 text-blue-700 inline-flex items-center gap-1"
                data-testid="badge-physio-discharge-locked"
              >
                <Lock className="h-3 w-3" /> Locked (letter sent)
              </span>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleAiSummarise()}
                disabled={aiLoading}
                data-testid="button-physio-discharge-ai"
              >
                <Sparkles className="h-4 w-4 mr-1" />
                {aiLoading ? "Drafting…" : "AI summary"}
              </Button>
            )}
            {discharge && !isLocked && (
              <Button
                size="sm"
                onClick={() => void handleSendLetter()}
                disabled={sendingLetter || !signed}
                title={signed ? undefined : "Sign the assessment to enable sending"}
                data-testid="button-physio-discharge-send-letter"
              >
                <FileSignature className="h-4 w-4 mr-1" />
                {sendingLetter ? "Sending…" : "Sign & send letter"}
              </Button>
            )}
          </div>
        </div>

        <Section
          id="summary"
          title="Summary"
          open={openSections.has("summary")}
          onToggle={() => toggleSection("summary")}
        >
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label>Discharge reason</Label>
              <Select
                value={reason}
                onValueChange={(v) => setReason(v as DischargeReason)}
                disabled={isLocked}
              >
                <SelectTrigger data-testid="select-physio-discharge-reason"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {REASONS.map((r) => (
                    <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Final pain score (0–10)</Label>
              <Input
                type="number"
                min={0}
                max={10}
                value={finalPainScore}
                onChange={(e) => setFinalPainScore(e.target.value)}
                readOnly={isLocked}
                data-testid="input-physio-discharge-pain"
              />
            </div>
          </div>
          <div>
            <Label>Outcome summary</Label>
            <Textarea
              rows={4}
              value={outcomeSummary}
              onChange={(e) => setOutcomeSummary(e.target.value)}
              readOnly={isLocked}
              placeholder="Final clinical narrative — progress made, current status, and overall outcome."
              data-testid="textarea-physio-discharge-outcome"
            />
          </div>
        </Section>

        {aiResult && (
          <Section
            id="ai"
            title="AI discharge summary"
            badge={<span className="text-xs bg-indigo-100 text-indigo-700 px-1.5 rounded">AI</span>}
            open={openSections.has("ai")}
            onToggle={() => toggleSection("ai")}
          >
            <AiInsightCard
              title="Drafted discharge narrative"
              modelUsed={aiMeta.modelUsed}
              source={aiMeta.source}
              latencyMs={aiMeta.latencyMs}
              content={
                <div className="space-y-3">
                  <p className="whitespace-pre-wrap text-sm">{aiResult.summary_text}</p>
                  {!isLocked && (
                    <Button size="sm" onClick={applyAiSummary} data-testid="button-physio-discharge-apply-ai">
                      <CheckCircle2 className="h-4 w-4 mr-1" /> Use as outcome summary
                    </Button>
                  )}
                </div>
              }
            />
          </Section>
        )}

        <Section
          id="comparison"
          title="Before vs after outcomes"
          badge={
            beforeAfterRows.length > 0 ? (
              <span className="text-[10px] text-muted-foreground">
                {beforeAfterRows.length}{" "}
                {beforeAfterRows.length === 1 ? "score" : "scores"}
              </span>
            ) : undefined
          }
          open={openSections.has("comparison")}
          onToggle={() => toggleSection("comparison")}
        >
          {beforeAfterRows.length === 0 ? (
            <p
              className="text-xs text-muted-foreground"
              data-testid="text-physio-discharge-comparison-empty"
            >
              No outcome scores recorded for this episode yet.
            </p>
          ) : (
            <div
              className="overflow-x-auto"
              data-testid="table-physio-discharge-comparison"
            >
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-1 pr-3 font-medium">Score</th>
                    <th className="py-1 pr-3 font-medium">Before</th>
                    <th className="py-1 pr-3 font-medium">After</th>
                    <th className="py-1 font-medium">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {beforeAfterRows.map((row) => (
                    <tr
                      key={row.scoreName}
                      className="border-b last:border-b-0"
                      data-testid={`row-physio-discharge-comparison-${row.scoreName}`}
                    >
                      <td className="py-1.5 pr-3 font-medium">{row.scoreName}</td>
                      <td className="py-1.5 pr-3">
                        {row.before?.rawScore != null
                          ? `${row.before.rawScore} (${new Date(row.before.date).toLocaleDateString()})`
                          : "—"}
                      </td>
                      <td className="py-1.5 pr-3">
                        {row.after?.rawScore != null
                          ? `${row.after.rawScore} (${new Date(row.after.date).toLocaleDateString()})`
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
              rows={3}
              value={goalsAchievedText}
              onChange={(e) => setGoalsAchievedText(e.target.value)}
              readOnly={isLocked}
              data-testid="textarea-physio-discharge-goals-achieved"
            />
          </div>
          <div>
            <Label>Goals partially achieved (one per line)</Label>
            <Textarea
              rows={2}
              value={goalsPartialText}
              onChange={(e) => setGoalsPartialText(e.target.value)}
              readOnly={isLocked}
              data-testid="textarea-physio-discharge-goals-partial"
            />
          </div>
          <div>
            <Label>Goals not achieved (one per line)</Label>
            <Textarea
              rows={2}
              value={goalsNotAchievedText}
              onChange={(e) => setGoalsNotAchievedText(e.target.value)}
              readOnly={isLocked}
              data-testid="textarea-physio-discharge-goals-not"
            />
          </div>
        </Section>

        <Section
          id="metrics"
          title="Residual limitations"
          open={openSections.has("metrics")}
          onToggle={() => toggleSection("metrics")}
        >
          <div>
            <Label>Residual limitations</Label>
            <Textarea
              rows={3}
              value={residualLimitations}
              onChange={(e) => setResidualLimitations(e.target.value)}
              readOnly={isLocked}
              placeholder="Any remaining limitations the patient should be aware of."
              data-testid="textarea-physio-discharge-residual"
            />
          </div>
        </Section>

        <Section
          id="recommendations"
          title="Recommendations & follow-up"
          open={openSections.has("recommendations")}
          onToggle={() => toggleSection("recommendations")}
        >
          <div>
            <Label>Recommendations</Label>
            <Textarea
              rows={3}
              value={recommendations}
              onChange={(e) => setRecommendations(e.target.value)}
              readOnly={isLocked}
              placeholder="Activity guidance, return-to-sport criteria, ergonomic advice…"
              data-testid="textarea-physio-discharge-recommendations"
            />
          </div>
          <div>
            <Label>Referral on discharge</Label>
            <Input
              value={referralOnDischarge}
              onChange={(e) => setReferralOnDischarge(e.target.value)}
              readOnly={isLocked}
              placeholder="e.g. Orthopaedic follow-up in 6 weeks"
              data-testid="input-physio-discharge-referral"
            />
          </div>
          <div className="flex items-center gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={dischargeHepPrescribed}
                onChange={(e) => setDischargeHepPrescribed(e.target.checked)}
                disabled={isLocked}
                data-testid="checkbox-physio-discharge-hep"
              />
              Discharge HEP prescribed
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={returnIfNeeded}
                onChange={(e) => setReturnIfNeeded(e.target.checked)}
                disabled={isLocked}
                data-testid="checkbox-physio-discharge-return"
              />
              Return if needed
            </label>
          </div>
        </Section>

        <div className="fixed bottom-0 left-0 right-0 border-t bg-card/95 backdrop-blur z-10">
          <div className="max-w-5xl mx-auto p-3 flex flex-wrap items-center justify-between gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLocation(`/physio/episodes/${episodeId}`)}
              data-testid="button-physio-discharge-cancel"
            >
              Back to episode
            </Button>
            {discharge && !isLocked && (
              <label
                className="flex items-center gap-2 text-xs"
                data-testid="label-physio-discharge-sign"
              >
                <input
                  type="checkbox"
                  checked={signed}
                  onChange={(e) => setSigned(e.target.checked)}
                  data-testid="checkbox-physio-discharge-sign"
                />
                <FileSignature className="h-3.5 w-3.5" />
                <span>
                  I have reviewed this assessment and I am signing it as the
                  attending physiotherapist.
                </span>
              </label>
            )}
            {!isLocked && (
              <Button
                onClick={() => void handleSave()}
                disabled={saving}
                data-testid="button-physio-discharge-save"
              >
                {saving ? "Saving…" : discharge ? "Save changes" : "Discharge episode"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
