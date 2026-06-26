import { useEffect, useState, useCallback } from "react";
import { useParams, useLocation } from "wouter";
import { ArrowLeft, FileSignature, Sparkles, AlertTriangle } from "lucide-react";
import {
  describePhysioSaveError,
  physioApi,
  type PhysioSession,
  type AttendanceStatus,
  type HepCompliance,
  type ProgressStatus,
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
import { ProgressStatusBadge } from "./components/ProgressStatusBadge";
import { useToast } from "@/hooks/use-toast";

type SectionKey = "attendance" | "clinical" | "treatments" | "soap" | "ai";

const TREATMENT_OPTIONS = [
  "Manual therapy — joint mobilisation",
  "Manual therapy — soft tissue release",
  "Therapeutic exercise — strengthening",
  "Therapeutic exercise — ROM",
  "Therapeutic exercise — functional",
  "Electrotherapy — TENS",
  "Electrotherapy — ultrasound",
  "Electrotherapy — IFT",
  "Taping / bracing",
  "Gait training",
  "Balance training",
  "Stretching programme",
  "Neuromuscular re-education",
  "Dry needling",
  "Heat therapy",
  "Cold therapy / cryotherapy",
  "Patient education",
  "Breathing exercises",
  "Postural correction",
];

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

export default function PhysioSessionNote() {
  const params = useParams<{ episodeId: string; sessionId?: string }>();
  const episodeId = Number(params.episodeId);
  const sessionId = params.sessionId ? Number(params.sessionId) : undefined;
  const isEdit = sessionId != null;
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [signing, setSigning] = useState(false);
  const [existingSession, setExistingSession] = useState<PhysioSession | null>(null);
  const isReadOnly = existingSession?.signedAt != null;

  const [attendanceStatus, setAttendanceStatus] = useState<AttendanceStatus>("present");
  const [cancellationReason, setCancellationReason] = useState("");
  const [sessionDate, setSessionDate] = useState(new Date().toISOString().slice(0, 10));
  const [sessionTime, setSessionTime] = useState("");
  const [durationMinutes, setDurationMinutes] = useState("30");
  const [painScore, setPainScore] = useState<number | null>(null);
  const [hepCompliance, setHepCompliance] = useState<HepCompliance | "">("");
  const [subjectiveNotes, setSubjectiveNotes] = useState("");
  const [responseToTreatment, setResponseToTreatment] = useState("");
  const [adverseReaction, setAdverseReaction] = useState(false);
  const [adverseReactionDetail, setAdverseReactionDetail] = useState("");
  const [assessmentNotes, setAssessmentNotes] = useState("");
  const [progressStatus, setProgressStatus] = useState<ProgressStatus | "">("");
  const [planNextSession, setPlanNextSession] = useState("");
  const [treatmentsAdministered, setTreatmentsAdministered] = useState<Set<string>>(new Set());

  const [soapSubjective, setSoapSubjective] = useState("");
  const [soapObjective, setSoapObjective] = useState("");
  const [soapAssessment, setSoapAssessment] = useState("");
  const [soapPlan, setSoapPlan] = useState("");

  const [aiSoapLoading, setAiSoapLoading] = useState(false);
  const [aiSoapDraft, setAiSoapDraft] = useState<{ s: string; o: string; a: string; p: string } | null>(null);
  const [aiMeta, setAiMeta] = useState<{ modelUsed?: string; source?: string; latencyMs?: number }>({});

  const [openSections, setOpenSections] = useState<Set<SectionKey>>(
    new Set(["attendance", "clinical", "treatments", "soap"]),
  );

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!isEdit) return;
    setLoading(true);
    physioApi.getSession(sessionId!)
      .then((s) => {
        setExistingSession(s);
        setAttendanceStatus(s.attendanceStatus);
        if (s.cancellationReason) setCancellationReason(s.cancellationReason);
        if (s.sessionDate) setSessionDate(s.sessionDate);
        if (s.sessionTime) setSessionTime(s.sessionTime);
        if (s.durationMinutes != null) setDurationMinutes(String(s.durationMinutes));
        if (s.painScore != null) setPainScore(s.painScore);
        if (s.hepCompliance) setHepCompliance(s.hepCompliance);
        if (s.subjectiveNotes) setSubjectiveNotes(s.subjectiveNotes);
        if (s.responseToTreatment) setResponseToTreatment(s.responseToTreatment);
        setAdverseReaction(s.adverseReaction);
        if (s.adverseReactionDetail) setAdverseReactionDetail(s.adverseReactionDetail);
        if (s.assessmentNotes) setAssessmentNotes(s.assessmentNotes);
        if (s.progressStatus) setProgressStatus(s.progressStatus);
        if (s.planNextSession) setPlanNextSession(s.planNextSession);
        if (s.soapSubjective) setSoapSubjective(s.soapSubjective);
        if (s.soapObjective) setSoapObjective(s.soapObjective);
        if (s.soapAssessment) setSoapAssessment(s.soapAssessment);
        if (s.soapPlan) setSoapPlan(s.soapPlan);
        const treatments = s.treatmentsAdministered as string[] | null;
        if (Array.isArray(treatments)) setTreatmentsAdministered(new Set(treatments));
      })
      .catch((e) => toast({ title: "Failed to load session", description: (e as Error).message, variant: "destructive" }))
      .finally(() => setLoading(false));
  }, [sessionId, isEdit, toast]);

  const handleAiSoap = async () => {
    setAiSoapLoading(true);
    try {
      const result = await physioApi.ai<{
        subjective?: string;
        objective?: string;
        assessment?: string;
        plan?: string;
        progress_status?: string;
        adverse_reaction_detected?: boolean;
        adverse_reaction_detail?: string;
      }>("generateSoapNotes", {
        episode_id: episodeId,
        session_id: sessionId,
        transcript: subjectiveNotes || "",
        session_context: {
          treatments: Array.from(treatmentsAdministered),
          pain_score: painScore,
          response_to_treatment: responseToTreatment,
          hep_compliance: hepCompliance || undefined,
        },
      });
      const d = result.data;
      setAiSoapDraft({
        s: d.subjective || "",
        o: d.objective || "",
        a: d.assessment || "",
        p: d.plan || "",
      });
      setAiMeta({ modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
      if (!openSections.has("ai")) {
        setOpenSections((prev) => new Set([...prev, "ai"]));
      }
      toast({ title: "AI SOAP draft generated" });
    } catch {
      toast({ title: "AI unavailable", description: "Complete SOAP notes manually.", variant: "destructive" });
    } finally {
      setAiSoapLoading(false);
    }
  };

  const applyAiSoap = () => {
    if (!aiSoapDraft) return;
    setSoapSubjective(aiSoapDraft.s);
    setSoapObjective(aiSoapDraft.o);
    setSoapAssessment(aiSoapDraft.a);
    setSoapPlan(aiSoapDraft.p);
    toast({ title: "AI SOAP applied", description: "Review and edit before signing." });
  };

  const buildPayload = () => {
    const p: Record<string, unknown> = { episodeId };
    p.attendanceStatus = attendanceStatus;
    if (sessionDate) p.sessionDate = sessionDate;
    if (sessionTime) p.sessionTime = sessionTime;
    if (durationMinutes) p.durationMinutes = Number(durationMinutes);

    if (attendanceStatus !== "present") {
      if (cancellationReason) p.cancellationReason = cancellationReason;
    } else {
      if (painScore != null) p.painScore = painScore;
      if (hepCompliance) p.hepCompliance = hepCompliance;
      if (subjectiveNotes) p.subjectiveNotes = subjectiveNotes;
      if (treatmentsAdministered.size > 0) p.treatmentsAdministered = Array.from(treatmentsAdministered);
      if (responseToTreatment) p.responseToTreatment = responseToTreatment;
      p.adverseReaction = adverseReaction;
      if (adverseReaction && adverseReactionDetail) p.adverseReactionDetail = adverseReactionDetail;
      if (assessmentNotes) p.assessmentNotes = assessmentNotes;
      if (progressStatus) p.progressStatus = progressStatus;
      if (planNextSession) p.planNextSession = planNextSession;
      if (soapSubjective) p.soapSubjective = soapSubjective;
      if (soapObjective) p.soapObjective = soapObjective;
      if (soapAssessment) p.soapAssessment = soapAssessment;
      if (soapPlan) p.soapPlan = soapPlan;
    }
    return p;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (isEdit) {
        await physioApi.updateSession(sessionId!, buildPayload());
        toast({ title: "Session updated" });
      } else {
        const created = await physioApi.createSession(buildPayload());
        toast({ title: "Session created" });
        setLocation(`/physio/episodes/${episodeId}/session/${created.id}`);
      }
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleSign = async () => {
    if (!sessionId) return;
    setSigning(true);
    try {
      await physioApi.updateSession(sessionId, buildPayload());
      await physioApi.signSession(sessionId);
      toast({ title: "Session signed and locked" });
      const s = await physioApi.getSession(sessionId);
      setExistingSession(s);
    } catch (e) {
      toast({ title: "Sign failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSigning(false);
    }
  };

  const canSign = isEdit && !isReadOnly && (
    attendanceStatus !== "present" ||
    soapSubjective || soapObjective || soapAssessment || soapPlan || subjectiveNotes
  );

  if (loading) {
    return (
      <div>
        <PhysioSubNav />
        <div className="max-w-5xl mx-auto p-4 md:p-6">
          <div className="text-sm text-muted-foreground">Loading session…</div>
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
              {isEdit ? `Session #${existingSession?.sessionNumber ?? ""}` : "New Session Note"}
            </h1>
            <p className="text-xs text-muted-foreground">Episode #{episodeId}</p>
          </div>
          {existingSession && (
            <div className="ml-auto flex items-center gap-2">
              {existingSession.signedAt ? (
                <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">Signed</span>
              ) : (
                <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-700">Draft</span>
              )}
              {existingSession.progressStatus && (
                <ProgressStatusBadge status={existingSession.progressStatus} size="sm" />
              )}
            </div>
          )}
        </div>

        <Section
          id="attendance"
          title="Attendance & Scheduling"
          open={openSections.has("attendance")}
          onToggle={() => toggleSection("attendance")}
        >
          <div className="grid sm:grid-cols-4 gap-3">
            <div>
              <Label className="text-xs">Attendance</Label>
              <Select
                value={attendanceStatus}
                onValueChange={(v) => setAttendanceStatus(v as AttendanceStatus)}
                disabled={isReadOnly}
              >
                <SelectTrigger className="h-8 text-xs" data-testid="select-session-attendance">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="present">Present</SelectItem>
                  <SelectItem value="late">Late</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                  <SelectItem value="late_cancel">Late cancel</SelectItem>
                  <SelectItem value="no_show">No-show</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Date</Label>
              <Input
                type="date"
                value={sessionDate}
                onChange={(e) => setSessionDate(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                data-testid="input-session-date"
              />
            </div>
            <div>
              <Label className="text-xs">Time</Label>
              <Input
                type="time"
                value={sessionTime}
                onChange={(e) => setSessionTime(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                data-testid="input-session-time"
              />
            </div>
            <div>
              <Label className="text-xs">Duration (min)</Label>
              <Input
                type="number" min={0} max={600}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                data-testid="input-session-duration"
              />
            </div>
          </div>
          {attendanceStatus !== "present" && (
            <div>
              <Label className="text-xs">Cancellation reason</Label>
              <Input
                value={cancellationReason}
                onChange={(e) => setCancellationReason(e.target.value)}
                readOnly={isReadOnly}
                className="h-8 text-xs"
                data-testid="input-session-cancel-reason"
              />
            </div>
          )}
        </Section>

        {attendanceStatus === "present" && (
          <>
            <Section
              id="clinical"
              title="Clinical Observations"
              open={openSections.has("clinical")}
              onToggle={() => toggleSection("clinical")}
            >
              <div>
                <Label className="text-xs">Pain Score (0–10)</Label>
                <PainScoreSlider
                  value={painScore}
                  onChange={setPainScore}
                  readOnly={isReadOnly}
                />
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">HEP Compliance</Label>
                  <Select
                    value={hepCompliance || "none"}
                    onValueChange={(v) => setHepCompliance(v === "none" ? "" : v as HepCompliance)}
                    disabled={isReadOnly}
                  >
                    <SelectTrigger className="h-8 text-xs" data-testid="select-session-hep">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">—</SelectItem>
                      <SelectItem value="done">Done fully</SelectItem>
                      <SelectItem value="partial">Partial</SelectItem>
                      <SelectItem value="not_done">Not done</SelectItem>
                      <SelectItem value="no_hep">No HEP assigned</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Progress Status</Label>
                  <Select
                    value={progressStatus || "none"}
                    onValueChange={(v) => setProgressStatus(v === "none" ? "" : v as ProgressStatus)}
                    disabled={isReadOnly}
                  >
                    <SelectTrigger className="h-8 text-xs" data-testid="select-session-progress">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">—</SelectItem>
                      <SelectItem value="on_track">On track</SelectItem>
                      <SelectItem value="ahead">Ahead</SelectItem>
                      <SelectItem value="behind">Behind</SelectItem>
                      <SelectItem value="plateau">Plateau</SelectItem>
                      <SelectItem value="deteriorating">Deteriorating</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label className="text-xs">Subjective notes</Label>
                <Textarea
                  rows={3}
                  value={subjectiveNotes}
                  onChange={(e) => setSubjectiveNotes(e.target.value)}
                  readOnly={isReadOnly}
                  className="text-xs"
                  placeholder="Patient-reported symptoms, concerns, functional changes…"
                  data-testid="textarea-session-subjective"
                />
              </div>
            </Section>

            <Section
              id="treatments"
              title="Treatments Administered"
              badge={
                treatmentsAdministered.size > 0 ? (
                  <span className="text-xs bg-muted px-1.5 rounded">{treatmentsAdministered.size}</span>
                ) : undefined
              }
              open={openSections.has("treatments")}
              onToggle={() => toggleSection("treatments")}
            >
              <div className="grid sm:grid-cols-2 gap-1">
                {TREATMENT_OPTIONS.map((t) => (
                  <label key={t} className={`flex items-center gap-2 text-xs px-2 py-1.5 rounded cursor-pointer transition-colors ${
                    treatmentsAdministered.has(t) ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted"
                  } ${isReadOnly ? "pointer-events-none" : ""}`}>
                    <input
                      type="checkbox"
                      checked={treatmentsAdministered.has(t)}
                      onChange={(e) => {
                        const next = new Set(treatmentsAdministered);
                        if (e.target.checked) next.add(t);
                        else next.delete(t);
                        setTreatmentsAdministered(next);
                      }}
                      disabled={isReadOnly}
                      className="w-3 h-3"
                    />
                    {t}
                  </label>
                ))}
              </div>
              <div className="mt-3">
                <Label className="text-xs">Response to treatment</Label>
                <Textarea
                  rows={2}
                  value={responseToTreatment}
                  onChange={(e) => setResponseToTreatment(e.target.value)}
                  readOnly={isReadOnly}
                  className="text-xs"
                  placeholder="How the patient responded to today's treatment…"
                  data-testid="textarea-session-response"
                />
              </div>
              <div className="flex items-center gap-2 mt-2">
                <input
                  type="checkbox"
                  id="adverse-reaction"
                  checked={adverseReaction}
                  onChange={(e) => setAdverseReaction(e.target.checked)}
                  disabled={isReadOnly}
                  className="w-3 h-3"
                />
                <Label htmlFor="adverse-reaction" className="text-xs flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3 text-amber-500" />
                  Adverse reaction
                </Label>
              </div>
              {adverseReaction && (
                <div>
                  <Label className="text-xs">Adverse reaction details</Label>
                  <Textarea
                    rows={2}
                    value={adverseReactionDetail}
                    onChange={(e) => setAdverseReactionDetail(e.target.value)}
                    readOnly={isReadOnly}
                    className="text-xs border-amber-300"
                    data-testid="textarea-session-adverse"
                  />
                </div>
              )}
            </Section>

            <Section
              id="soap"
              title="SOAP Notes"
              badge={
                (soapSubjective || soapObjective || soapAssessment || soapPlan) ? (
                  <span className="text-xs bg-emerald-100 text-emerald-700 px-1.5 rounded">Filled</span>
                ) : undefined
              }
              open={openSections.has("soap")}
              onToggle={() => toggleSection("soap")}
            >
              <div className="space-y-3">
                <div>
                  <Label className="text-xs font-semibold">S — Subjective</Label>
                  <Textarea
                    rows={3}
                    value={soapSubjective}
                    onChange={(e) => setSoapSubjective(e.target.value)}
                    readOnly={isReadOnly}
                    className="text-xs"
                    placeholder="Patient's description of symptoms and concerns…"
                    data-testid="textarea-soap-s"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold">O — Objective</Label>
                  <Textarea
                    rows={3}
                    value={soapObjective}
                    onChange={(e) => setSoapObjective(e.target.value)}
                    readOnly={isReadOnly}
                    className="text-xs"
                    placeholder="Clinical findings, measurements, observations…"
                    data-testid="textarea-soap-o"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold">A — Assessment</Label>
                  <Textarea
                    rows={3}
                    value={soapAssessment}
                    onChange={(e) => setSoapAssessment(e.target.value)}
                    readOnly={isReadOnly}
                    className="text-xs"
                    placeholder="Clinical interpretation and diagnosis…"
                    data-testid="textarea-soap-a"
                  />
                </div>
                <div>
                  <Label className="text-xs font-semibold">P — Plan</Label>
                  <Textarea
                    rows={3}
                    value={soapPlan}
                    onChange={(e) => setSoapPlan(e.target.value)}
                    readOnly={isReadOnly}
                    className="text-xs"
                    placeholder="Treatment plan, next steps, home programme…"
                    data-testid="textarea-soap-p"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">Assessment notes</Label>
                <Textarea
                  rows={2}
                  value={assessmentNotes}
                  onChange={(e) => setAssessmentNotes(e.target.value)}
                  readOnly={isReadOnly}
                  className="text-xs"
                  data-testid="textarea-session-assessment-notes"
                />
              </div>
              <div>
                <Label className="text-xs">Plan for next session</Label>
                <Textarea
                  rows={2}
                  value={planNextSession}
                  onChange={(e) => setPlanNextSession(e.target.value)}
                  readOnly={isReadOnly}
                  className="text-xs"
                  data-testid="textarea-session-next"
                />
              </div>
            </Section>

            {aiSoapDraft && (
              <Section
                id="ai"
                title="AI SOAP Draft"
                open={openSections.has("ai")}
                onToggle={() => toggleSection("ai")}
              >
                <AiInsightCard
                  title="AI-Generated SOAP Notes"
                  modelUsed={aiMeta.modelUsed}
                  source={aiMeta.source}
                  latencyMs={aiMeta.latencyMs}
                  content={
                    <div className="space-y-2">
                      <div className="grid sm:grid-cols-2 gap-3">
                        <div>
                          <p className="text-xs font-semibold mb-1">S — Subjective</p>
                          <p className="text-xs bg-muted/50 rounded p-2">{aiSoapDraft.s || "—"}</p>
                        </div>
                        <div>
                          <p className="text-xs font-semibold mb-1">O — Objective</p>
                          <p className="text-xs bg-muted/50 rounded p-2">{aiSoapDraft.o || "—"}</p>
                        </div>
                        <div>
                          <p className="text-xs font-semibold mb-1">A — Assessment</p>
                          <p className="text-xs bg-muted/50 rounded p-2">{aiSoapDraft.a || "—"}</p>
                        </div>
                        <div>
                          <p className="text-xs font-semibold mb-1">P — Plan</p>
                          <p className="text-xs bg-muted/50 rounded p-2">{aiSoapDraft.p || "—"}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 mt-2">
                        <Button size="sm" onClick={applyAiSoap} disabled={isReadOnly}>
                          Apply to SOAP fields
                        </Button>
                        {isEdit && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              sessionStorage.setItem(
                                `physio_soap_draft_${sessionId}`,
                                JSON.stringify({
                                  subjective: aiSoapDraft.s,
                                  objective: aiSoapDraft.o,
                                  assessment: aiSoapDraft.a,
                                  plan: aiSoapDraft.p,
                                }),
                              );
                              setLocation(`/physio/episodes/${episodeId}/session/${sessionId}/soap-review`);
                            }}
                          >
                            Review side-by-side
                          </Button>
                        )}
                      </div>
                    </div>
                  }
                />
              </Section>
            )}
          </>
        )}

        <div className="fixed bottom-0 left-0 right-0 bg-background border-t px-4 py-3 flex items-center justify-between z-50">
          <div className="flex items-center gap-2">
            {!isReadOnly && attendanceStatus === "present" && (
              <Button onClick={() => void handleAiSoap()} disabled={aiSoapLoading} variant="outline" size="sm">
                <Sparkles className="h-4 w-4 mr-1" />
                {aiSoapLoading ? "Generating…" : "AI SOAP"}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!isReadOnly && (
              <>
                <Button onClick={() => void handleSave()} disabled={saving} variant="outline" data-testid="button-session-save">
                  {saving ? "Saving…" : "Save draft"}
                </Button>
                {canSign && (
                  <Button onClick={() => void handleSign()} disabled={signing} data-testid="button-session-sign">
                    <FileSignature className="h-4 w-4 mr-1" />
                    {signing ? "Signing…" : "Sign & Lock"}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
