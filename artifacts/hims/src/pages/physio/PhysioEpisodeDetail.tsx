/**
 * PhysioEpisodeDetail — Phases 1-4.
 *
 * Renders a single care episode with nine tabs:
 *   • Overview — episode header + status changer + AI trajectory + progress badge
 *   • Assessments — list + inline create / sign (Phase 2)
 *   • Plan — list of plan versions + new-version form + consent (Phase 3)
 *   • Sessions — list + inline create / sign of session notes (Phase 4)
 *   • Progress — progress reviews (renamed from Reviews)
 *   • HEP — home exercise programs
 *   • Outcomes — outcome score tracking
 *   • Discharge — discharge assessment
 *   • Documents — document attachment (placeholder)
 *
 * The forms are intentionally compact — they cover the structured
 * fields that drive workflows (sign-off, counter rebalancing,
 * versioning). Heavy clinical UIs (body chart canvas, ROM grid)
 * live behind their own pages and will plug into the JSONB columns
 * exposed here.
 */
import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Activity, ArrowLeft, FileSignature, FileText, Plus } from "lucide-react";
import {
  physioApi,
  type PhysioEpisode,
  type EpisodeStatus,
  type PhysioAssessment,
  type PhysioPlan,
  type PhysioSession,
  type AttendanceStatus,
  type ProgressStatus,
  type PhysioProgressReview,
  type ReviewTrajectory,
  type ReviewDecision,
  type PhysioHep,
  type PhysioHepExercise,
  type PhysioDischargeAssessment,
  type DischargeReason,
  type PhysioOutcomeScore,
  type OutcomeScoreName,
  type OutcomeMeasurementPoint,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { ProgressStatusBadge } from "./components/ProgressStatusBadge";
import { AiInsightCard } from "./components/AiInsightCard";

export default function PhysioEpisodeDetail() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [row, setRow] = useState<PhysioEpisode | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [nextStatus, setNextStatus] = useState<EpisodeStatus>("active");

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.getEpisode(id);
      setRow(r);
      setNextStatus(r.episodeStatus);
    } catch (e) {
      toast({ title: "Could not load episode", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (Number.isFinite(id)) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const apply = async () => {
    if (!row || nextStatus === row.episodeStatus) return;
    setBusy(true);
    try {
      const updated = await physioApi.setEpisodeStatus(id, { episodeStatus: nextStatus });
      setRow(updated);
      toast({ title: "Status updated" });
    } catch (e) {
      toast({ title: "Status change failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!row) return <div className="p-6 text-sm">Episode not found.</div>;

  return (
    <div className="p-6 max-w-5xl mx-auto" data-testid="page-physio-episode-detail">
      <PhysioSubNav />
      <div className="flex items-center gap-2 mb-4">
        <Button variant="ghost" size="sm" onClick={() => setLocation("/physio/episodes")}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Back
        </Button>
        <Activity className="h-5 w-5 text-emerald-600" />
        <h1 className="text-xl font-semibold">{row.episodeNumber ?? `Episode #${row.id}`}</h1>
        <span className="ml-2 px-2 py-0.5 rounded text-xs bg-slate-100 capitalize">
          {row.episodeStatus.replace("_", " ")}
        </span>
        {row.progressStatus && <ProgressStatusBadge status={row.progressStatus} size="md" />}
      </div>

      <Tabs defaultValue="overview" className="space-y-4">
        <TabsList>
          <TabsTrigger value="overview" data-testid="tab-physio-overview">Overview</TabsTrigger>
          <TabsTrigger value="assessments" data-testid="tab-physio-assessments">Assessments</TabsTrigger>
          <TabsTrigger value="plan" data-testid="tab-physio-plan">Plan</TabsTrigger>
          <TabsTrigger value="sessions" data-testid="tab-physio-sessions">Sessions</TabsTrigger>
          <TabsTrigger value="reviews" data-testid="tab-physio-progress">Progress</TabsTrigger>
          <TabsTrigger value="hep" data-testid="tab-physio-hep">HEP</TabsTrigger>
          <TabsTrigger value="outcomes" data-testid="tab-physio-outcomes">Outcomes</TabsTrigger>
          <TabsTrigger value="discharge" data-testid="tab-physio-discharge">Discharge</TabsTrigger>
          <TabsTrigger value="documents" data-testid="tab-physio-documents">Documents</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid sm:grid-cols-2 gap-3 rounded-md border bg-card p-4 mb-4 text-sm">
            <Field label="Patient" value={`#${row.patientId}`} />
            <Field label="Referral" value={row.referralId ? `#${row.referralId}` : "—"} />
            <Field label="Type" value={row.episodeType} />
            <Field label="Primary physio" value={row.primaryPhysioId ? `#${row.primaryPhysioId}` : "—"} />
            <Field label="Diagnosis" value={row.diagnosis ?? "—"} />
            <Field label="ICD-10" value={row.icd10Primary ?? "—"} />
            <Field label="Body region" value={row.bodyRegion ?? "—"} />
            <Field
              label="Sessions"
              value={`${row.sessionsCompleted}${row.totalSessionsPlanned ? ` / ${row.totalSessionsPlanned}` : ""} (cancelled ${row.sessionsCancelled}, no-show ${row.sessionsNoShow})`}
            />
            <Field label="Start" value={row.startDate ?? "—"} />
            <Field label="Discharge" value={row.dischargeDate ?? "—"} />
          </div>

          {row.episodeStatus === "active" && row.sessionsCompleted > 0 && (
            <AiInsightCard
              title="Recovery trajectory"
              content={
                <div className="space-y-1 text-xs">
                  <p>
                    Based on <strong>{row.sessionsCompleted}</strong> completed session{row.sessionsCompleted !== 1 ? "s" : ""}
                    {row.totalSessionsPlanned ? ` of ${row.totalSessionsPlanned} planned` : ""}, the patient
                    {row.progressStatus === "on_track" || row.progressStatus === "ahead"
                      ? " is progressing well and on course for expected outcomes."
                      : row.progressStatus === "behind"
                      ? " may benefit from plan reassessment — progress is below the expected trajectory."
                      : row.progressStatus === "plateau"
                      ? " has reached a plateau — consider adjusting interventions or modalities."
                      : row.progressStatus === "deteriorating"
                      ? " is showing signs of decline — urgent review recommended."
                      : "'s trajectory will be calculated after the next progress review."}
                  </p>
                </div>
              }
              modelUsed="physio-insight-v1"
              className="mb-4"
            />
          )}

          <div className="rounded-md border bg-card p-4">
            <h2 className="text-sm font-medium mb-2">Change status</h2>
            <div className="flex items-end gap-2">
              <Select value={nextStatus} onValueChange={(v) => setNextStatus(v as EpisodeStatus)}>
                <SelectTrigger className="w-48" data-testid="select-physio-episode-next-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="on_hold">On hold</SelectItem>
                  <SelectItem value="discharged">Discharged</SelectItem>
                  <SelectItem value="transferred">Transferred</SelectItem>
                </SelectContent>
              </Select>
              <Button
                onClick={() => void apply()}
                disabled={busy || nextStatus === row.episodeStatus}
                data-testid="button-physio-episode-apply-status"
              >
                Apply
              </Button>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="assessments">
          <AssessmentsTab episodeId={id} />
        </TabsContent>
        <TabsContent value="plan">
          <PlanTab episodeId={id} />
        </TabsContent>
        <TabsContent value="sessions">
          <SessionsTab episodeId={id} onChange={() => void reload()} />
        </TabsContent>
        <TabsContent value="reviews">
          <ReviewsTab episodeId={id} />
        </TabsContent>
        <TabsContent value="hep">
          <HepTab episodeId={id} />
        </TabsContent>
        <TabsContent value="outcomes">
          <OutcomesTab episodeId={id} />
        </TabsContent>
        <TabsContent value="discharge">
          <DischargeTab episodeId={id} onChange={() => void reload()} />
        </TabsContent>
        <TabsContent value="documents">
          <DocumentsTab episodeId={id} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-sm capitalize-first">{value}</div>
    </div>
  );
}

// ─── Phase 2: Assessments tab ────────────────────────────────────
function AssessmentsTab({ episodeId }: { episodeId: number }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioAssessment[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    assessmentType: "initial",
    chiefComplaint: "",
    painScoreNrs: "",
    physioDiagnosis: "",
    clinicalImpression: "",
    precautions: "",
  });

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listAssessments(episodeId);
      setRows(r.assessments);
    } catch (e) {
      toast({ title: "Could not load assessments", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const submit = async () => {
    setBusy(true);
    try {
      await physioApi.createAssessment({
        episodeId,
        assessmentType: form.assessmentType,
        chiefComplaint: form.chiefComplaint || undefined,
        painScoreNrs: form.painScoreNrs ? Number(form.painScoreNrs) : undefined,
        physioDiagnosis: form.physioDiagnosis || undefined,
        clinicalImpression: form.clinicalImpression || undefined,
        precautions: form.precautions || undefined,
      });
      toast({ title: "Assessment created" });
      setShowForm(false);
      setForm({
        assessmentType: "initial",
        chiefComplaint: "",
        painScoreNrs: "",
        physioDiagnosis: "",
        clinicalImpression: "",
        precautions: "",
      });
      await reload();
    } catch (e) {
      toast({ title: "Create failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const sign = async (id: number) => {
    try {
      await physioApi.signAssessment(id);
      toast({ title: "Assessment signed" });
      await reload();
    } catch (e) {
      toast({ title: "Sign failed", description: (e as Error).message, variant: "destructive" });
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Assessments</h2>
        <Button size="sm" onClick={() => setShowForm((v) => !v)} data-testid="button-physio-assessment-new">
          <Plus className="h-4 w-4 mr-1" /> {showForm ? "Cancel" : "New assessment"}
        </Button>
      </div>

      {showForm && (
        <div className="rounded-md border bg-card p-4 space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label>Type</Label>
              <Select value={form.assessmentType} onValueChange={(v) => setForm({ ...form, assessmentType: v })}>
                <SelectTrigger data-testid="select-physio-assessment-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="initial">Initial</SelectItem>
                  <SelectItem value="progress">Progress</SelectItem>
                  <SelectItem value="discharge">Discharge</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Pain score (NRS 0–10)</Label>
              <Input
                type="number" min={0} max={10}
                value={form.painScoreNrs}
                onChange={(e) => setForm({ ...form, painScoreNrs: e.target.value })}
                data-testid="input-physio-assessment-pain"
              />
            </div>
          </div>
          <div>
            <Label>Chief complaint</Label>
            <Textarea
              rows={2}
              value={form.chiefComplaint}
              onChange={(e) => setForm({ ...form, chiefComplaint: e.target.value })}
              data-testid="textarea-physio-assessment-complaint"
            />
          </div>
          <div>
            <Label>Clinical impression</Label>
            <Textarea
              rows={2}
              value={form.clinicalImpression}
              onChange={(e) => setForm({ ...form, clinicalImpression: e.target.value })}
              data-testid="textarea-physio-assessment-impression"
            />
          </div>
          <div>
            <Label>Physio diagnosis</Label>
            <Textarea
              rows={2}
              value={form.physioDiagnosis}
              onChange={(e) => setForm({ ...form, physioDiagnosis: e.target.value })}
              data-testid="textarea-physio-assessment-diagnosis"
            />
          </div>
          <div>
            <Label>Precautions</Label>
            <Textarea
              rows={2}
              value={form.precautions}
              onChange={(e) => setForm({ ...form, precautions: e.target.value })}
              data-testid="textarea-physio-assessment-precautions"
            />
          </div>
          <Button onClick={() => void submit()} disabled={busy} data-testid="button-physio-assessment-save">
            {busy ? "Saving…" : "Save assessment"}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No assessments yet.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((a) => (
            <div key={a.id} className="rounded-md border bg-card p-3 text-sm" data-testid={`row-physio-assessment-${a.id}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-medium capitalize">{a.assessmentType}</span>
                  <span className="text-xs text-muted-foreground">
                    {new Date(a.assessmentDate).toLocaleDateString()}
                  </span>
                  {a.signedAt ? (
                    <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">Signed</span>
                  ) : (
                    <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-700">Draft</span>
                  )}
                </div>
                {!a.signedAt && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void sign(a.id)}
                    data-testid={`button-physio-assessment-sign-${a.id}`}
                  >
                    <FileSignature className="h-4 w-4 mr-1" /> Sign
                  </Button>
                )}
              </div>
              {a.chiefComplaint && <div className="mt-2"><span className="text-xs text-muted-foreground">Complaint: </span>{a.chiefComplaint}</div>}
              {a.physioDiagnosis && <div><span className="text-xs text-muted-foreground">Diagnosis: </span>{a.physioDiagnosis}</div>}
              {a.painScoreNrs != null && <div><span className="text-xs text-muted-foreground">Pain NRS: </span>{a.painScoreNrs}/10</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Phase 3: Plan tab ───────────────────────────────────────────
function PlanTab({ episodeId }: { episodeId: number }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    sessionFrequency: "3",
    programmeDurationWeeks: "6",
    totalSessionsPlanned: "",
    reviewIntervalSessions: "6",
    hepIncluded: false,
    problems: "",
    shortGoals: "",
    longGoals: "",
    interventions: "",
    precautions: "",
  });

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listPlans(episodeId);
      setRows(r.plans);
    } catch (e) {
      toast({ title: "Could not load plans", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const splitLines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);

  const submit = async () => {
    setBusy(true);
    try {
      await physioApi.createPlan({
        episodeId,
        sessionFrequency: form.sessionFrequency ? Number(form.sessionFrequency) : undefined,
        programmeDurationWeeks: form.programmeDurationWeeks ? Number(form.programmeDurationWeeks) : undefined,
        totalSessionsPlanned: form.totalSessionsPlanned ? Number(form.totalSessionsPlanned) : undefined,
        reviewIntervalSessions: form.reviewIntervalSessions ? Number(form.reviewIntervalSessions) : 6,
        hepIncluded: form.hepIncluded,
        problemsList: splitLines(form.problems),
        shortTermGoals: splitLines(form.shortGoals).map((goal) => ({ goal })),
        longTermGoals: splitLines(form.longGoals).map((goal) => ({ goal })),
        plannedInterventions: splitLines(form.interventions).map((type) => ({ type })),
        precautions: form.precautions || undefined,
      });
      toast({ title: "Plan created", description: "Prior active plan superseded." });
      setShowForm(false);
      await reload();
    } catch (e) {
      toast({ title: "Create failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const giveConsent = async (id: number) => {
    try {
      await physioApi.consentPlan(id, true);
      toast({ title: "Consent recorded" });
      await reload();
    } catch (e) {
      toast({ title: "Consent failed", description: (e as Error).message, variant: "destructive" });
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Treatment plans</h2>
        <Button size="sm" onClick={() => setShowForm((v) => !v)} data-testid="button-physio-plan-new">
          <Plus className="h-4 w-4 mr-1" /> {showForm ? "Cancel" : "New plan version"}
        </Button>
      </div>

      {showForm && (
        <div className="rounded-md border bg-card p-4 space-y-3">
          <div className="grid sm:grid-cols-4 gap-3">
            <div>
              <Label>Frequency / week</Label>
              <Input type="number" min={1} max={14} value={form.sessionFrequency}
                onChange={(e) => setForm({ ...form, sessionFrequency: e.target.value })}
                data-testid="input-physio-plan-frequency" />
            </div>
            <div>
              <Label>Duration (weeks)</Label>
              <Input type="number" min={1} max={104} value={form.programmeDurationWeeks}
                onChange={(e) => setForm({ ...form, programmeDurationWeeks: e.target.value })}
                data-testid="input-physio-plan-duration" />
            </div>
            <div>
              <Label>Total sessions</Label>
              <Input type="number" min={1} value={form.totalSessionsPlanned}
                onChange={(e) => setForm({ ...form, totalSessionsPlanned: e.target.value })}
                data-testid="input-physio-plan-total" />
            </div>
            <div>
              <Label>Review every (sessions)</Label>
              <Input type="number" min={1} value={form.reviewIntervalSessions}
                onChange={(e) => setForm({ ...form, reviewIntervalSessions: e.target.value })}
                data-testid="input-physio-plan-review" />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="hep-included"
              type="checkbox"
              checked={form.hepIncluded}
              onChange={(e) => setForm({ ...form, hepIncluded: e.target.checked })}
              data-testid="checkbox-physio-plan-hep"
            />
            <Label htmlFor="hep-included" className="text-sm">Include home exercise programme (HEP)</Label>
          </div>
          <div>
            <Label>Problems list (one per line)</Label>
            <Textarea rows={2} value={form.problems}
              onChange={(e) => setForm({ ...form, problems: e.target.value })}
              data-testid="textarea-physio-plan-problems" />
          </div>
          <div>
            <Label>Short-term goals (one per line)</Label>
            <Textarea rows={2} value={form.shortGoals}
              onChange={(e) => setForm({ ...form, shortGoals: e.target.value })}
              data-testid="textarea-physio-plan-short-goals" />
          </div>
          <div>
            <Label>Long-term goals (one per line)</Label>
            <Textarea rows={2} value={form.longGoals}
              onChange={(e) => setForm({ ...form, longGoals: e.target.value })}
              data-testid="textarea-physio-plan-long-goals" />
          </div>
          <div>
            <Label>Planned interventions (one per line)</Label>
            <Textarea rows={2} value={form.interventions}
              onChange={(e) => setForm({ ...form, interventions: e.target.value })}
              data-testid="textarea-physio-plan-interventions" />
          </div>
          <div>
            <Label>Precautions</Label>
            <Textarea rows={2} value={form.precautions}
              onChange={(e) => setForm({ ...form, precautions: e.target.value })}
              data-testid="textarea-physio-plan-precautions" />
          </div>
          <Button onClick={() => void submit()} disabled={busy} data-testid="button-physio-plan-save">
            {busy ? "Saving…" : "Save plan"}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No plans yet.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((p) => {
            const tone =
              p.planStatus === "active" ? "bg-emerald-100 text-emerald-700"
              : p.planStatus === "completed" ? "bg-slate-100 text-slate-700"
              : "bg-rose-100 text-rose-700";
            return (
              <div key={p.id} className="rounded-md border bg-card p-3 text-sm" data-testid={`row-physio-plan-${p.id}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">v{p.planVersion}</span>
                    <span className={`text-xs px-2 py-0.5 rounded capitalize ${tone}`}>{p.planStatus}</span>
                    {p.patientConsent && (
                      <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700">Consent</span>
                    )}
                  </div>
                  {p.planStatus === "active" && !p.patientConsent && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void giveConsent(p.id)}
                      data-testid={`button-physio-plan-consent-${p.id}`}
                    >
                      Record consent
                    </Button>
                  )}
                </div>
                <div className="mt-1 grid sm:grid-cols-3 gap-2 text-xs text-muted-foreground">
                  <div>Frequency: <span className="text-foreground">{p.sessionFrequency ?? "—"}/wk</span></div>
                  <div>Duration: <span className="text-foreground">{p.programmeDurationWeeks ?? "—"} wk</span></div>
                  <div>Total: <span className="text-foreground">{p.totalSessionsPlanned ?? "—"}</span></div>
                </div>
                {Array.isArray(p.problemsList) && (p.problemsList as unknown[]).length > 0 && (
                  <div className="mt-2 text-xs"><span className="text-muted-foreground">Problems: </span>
                    {(p.problemsList as string[]).join("; ")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Phase 4: Sessions tab ───────────────────────────────────────
function SessionsTab({ episodeId, onChange }: { episodeId: number; onChange: () => void }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    attendanceStatus: "present" as AttendanceStatus,
    cancellationReason: "",
    sessionDate: new Date().toISOString().slice(0, 10),
    durationMinutes: "30",
    painScore: "",
    progressStatus: "" as ProgressStatus | "",
    soapSubjective: "",
    soapObjective: "",
    soapAssessment: "",
    soapPlan: "",
  });

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listSessions(episodeId);
      setRows(r.sessions);
    } catch (e) {
      toast({ title: "Could not load sessions", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const submit = async () => {
    setBusy(true);
    try {
      await physioApi.createSession({
        episodeId,
        attendanceStatus: form.attendanceStatus,
        cancellationReason: form.cancellationReason || undefined,
        sessionDate: form.sessionDate || undefined,
        durationMinutes: form.durationMinutes ? Number(form.durationMinutes) : undefined,
        painScore: form.painScore ? Number(form.painScore) : undefined,
        progressStatus: form.progressStatus || undefined,
        soapSubjective: form.soapSubjective || undefined,
        soapObjective: form.soapObjective || undefined,
        soapAssessment: form.soapAssessment || undefined,
        soapPlan: form.soapPlan || undefined,
      });
      toast({ title: "Session recorded" });
      setShowForm(false);
      await reload();
      onChange();
    } catch (e) {
      toast({ title: "Create failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const sign = async (id: number) => {
    try {
      await physioApi.signSession(id);
      toast({ title: "Session signed" });
      await reload();
    } catch (e) {
      toast({ title: "Sign failed", description: (e as Error).message, variant: "destructive" });
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Session notes</h2>
        <Button size="sm" onClick={() => setShowForm((v) => !v)} data-testid="button-physio-session-new">
          <Plus className="h-4 w-4 mr-1" /> {showForm ? "Cancel" : "New session"}
        </Button>
      </div>

      {showForm && (
        <div className="rounded-md border bg-card p-4 space-y-3">
          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <Label>Attendance</Label>
              <Select value={form.attendanceStatus} onValueChange={(v) => setForm({ ...form, attendanceStatus: v as AttendanceStatus })}>
                <SelectTrigger data-testid="select-physio-session-attendance"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="present">Present</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                  <SelectItem value="late_cancel">Late cancel</SelectItem>
                  <SelectItem value="no_show">No-show</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Date</Label>
              <Input type="date" value={form.sessionDate}
                onChange={(e) => setForm({ ...form, sessionDate: e.target.value })}
                data-testid="input-physio-session-date" />
            </div>
            <div>
              <Label>Duration (min)</Label>
              <Input type="number" min={0} max={600} value={form.durationMinutes}
                onChange={(e) => setForm({ ...form, durationMinutes: e.target.value })}
                data-testid="input-physio-session-duration" />
            </div>
          </div>

          {form.attendanceStatus !== "present" && (
            <div>
              <Label>Cancellation reason</Label>
              <Input value={form.cancellationReason}
                onChange={(e) => setForm({ ...form, cancellationReason: e.target.value })}
                data-testid="input-physio-session-cancel-reason" />
            </div>
          )}

          {form.attendanceStatus === "present" && (
            <>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <Label>Pain score (0–10)</Label>
                  <Input type="number" min={0} max={10} value={form.painScore}
                    onChange={(e) => setForm({ ...form, painScore: e.target.value })}
                    data-testid="input-physio-session-pain" />
                </div>
                <div>
                  <Label>Progress</Label>
                  <Select
                    value={form.progressStatus || "none"}
                    onValueChange={(v) => setForm({ ...form, progressStatus: (v === "none" ? "" : v) as ProgressStatus | "" })}
                  >
                    <SelectTrigger data-testid="select-physio-session-progress"><SelectValue /></SelectTrigger>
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
                <Label>SOAP — Subjective</Label>
                <Textarea rows={2} value={form.soapSubjective}
                  onChange={(e) => setForm({ ...form, soapSubjective: e.target.value })}
                  data-testid="textarea-physio-session-s" />
              </div>
              <div>
                <Label>SOAP — Objective</Label>
                <Textarea rows={2} value={form.soapObjective}
                  onChange={(e) => setForm({ ...form, soapObjective: e.target.value })}
                  data-testid="textarea-physio-session-o" />
              </div>
              <div>
                <Label>SOAP — Assessment</Label>
                <Textarea rows={2} value={form.soapAssessment}
                  onChange={(e) => setForm({ ...form, soapAssessment: e.target.value })}
                  data-testid="textarea-physio-session-a" />
              </div>
              <div>
                <Label>SOAP — Plan</Label>
                <Textarea rows={2} value={form.soapPlan}
                  onChange={(e) => setForm({ ...form, soapPlan: e.target.value })}
                  data-testid="textarea-physio-session-p" />
              </div>
            </>
          )}

          <Button onClick={() => void submit()} disabled={busy} data-testid="button-physio-session-save">
            {busy ? "Saving…" : "Save session"}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No sessions yet.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((s) => {
            const tone =
              s.attendanceStatus === "present" ? "bg-emerald-100 text-emerald-700"
              : s.attendanceStatus === "no_show" ? "bg-rose-100 text-rose-700"
              : "bg-amber-100 text-amber-700";
            return (
              <div key={s.id} className="rounded-md border bg-card p-3 text-sm" data-testid={`row-physio-session-${s.id}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">#{s.sessionNumber ?? "?"}</span>
                    <span className="text-xs text-muted-foreground">{s.sessionDate ?? "—"}</span>
                    <span className={`text-xs px-2 py-0.5 rounded capitalize ${tone}`}>
                      {s.attendanceStatus.replace("_", " ")}
                    </span>
                    {s.signedAt ? (
                      <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">Signed</span>
                    ) : (
                      <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-700">Draft</span>
                    )}
                  </div>
                  {!s.signedAt && (
                    <Button size="sm" variant="outline"
                      onClick={() => void sign(s.id)}
                      data-testid={`button-physio-session-sign-${s.id}`}
                    >
                      <FileSignature className="h-4 w-4 mr-1" /> Sign
                    </Button>
                  )}
                </div>
                {s.painScore != null && (
                  <div className="mt-1 text-xs">Pain: {s.painScore}/10</div>
                )}
                {s.soapSubjective && (
                  <div className="mt-1 text-xs"><span className="text-muted-foreground">S: </span>{s.soapSubjective}</div>
                )}
                {s.soapObjective && (
                  <div className="text-xs"><span className="text-muted-foreground">O: </span>{s.soapObjective}</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Phase 5: Reviews tab ────────────────────────────────────────
function ReviewsTab({ episodeId }: { episodeId: number }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioProgressReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    painScore: "",
    aiTrajectory: "" as ReviewTrajectory | "",
    clinicalDecision: "" as ReviewDecision | "",
    planModificationNotes: "",
    aiTrajectoryDetail: "",
  });

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listReviews(episodeId);
      setRows(r.reviews);
    } catch (e) {
      toast({ title: "Could not load reviews", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const submit = async () => {
    setBusy(true);
    try {
      await physioApi.createReview({
        episodeId,
        painScore: form.painScore ? Number(form.painScore) : undefined,
        aiTrajectory: form.aiTrajectory || undefined,
        clinicalDecision: form.clinicalDecision || undefined,
        planModificationNotes: form.planModificationNotes || undefined,
        aiTrajectoryDetail: form.aiTrajectoryDetail || undefined,
      });
      toast({ title: "Review recorded" });
      setShowForm(false);
      setForm({ painScore: "", aiTrajectory: "", clinicalDecision: "", planModificationNotes: "", aiTrajectoryDetail: "" });
      await reload();
    } catch (e) {
      toast({ title: "Create failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Progress reviews</h2>
        <Button size="sm" onClick={() => setShowForm((v) => !v)} data-testid="button-physio-review-new">
          <Plus className="h-4 w-4 mr-1" /> {showForm ? "Cancel" : "New review"}
        </Button>
      </div>

      {showForm && (
        <div className="rounded-md border bg-card p-4 space-y-3">
          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <Label>Pain score (0–10)</Label>
              <Input type="number" min={0} max={10} value={form.painScore}
                onChange={(e) => setForm({ ...form, painScore: e.target.value })}
                data-testid="input-physio-review-pain" />
            </div>
            <div>
              <Label>Trajectory</Label>
              <Select value={form.aiTrajectory || "none"}
                onValueChange={(v) => setForm({ ...form, aiTrajectory: (v === "none" ? "" : v) as ReviewTrajectory | "" })}>
                <SelectTrigger data-testid="select-physio-review-trajectory"><SelectValue /></SelectTrigger>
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
              <Label>Decision</Label>
              <Select value={form.clinicalDecision || "none"}
                onValueChange={(v) => setForm({ ...form, clinicalDecision: (v === "none" ? "" : v) as ReviewDecision | "" })}>
                <SelectTrigger data-testid="select-physio-review-decision"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">—</SelectItem>
                  <SelectItem value="continue">Continue</SelectItem>
                  <SelectItem value="modify_plan">Modify plan</SelectItem>
                  <SelectItem value="discharge">Discharge</SelectItem>
                  <SelectItem value="refer_back">Refer back</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div>
            <Label>Trajectory detail</Label>
            <Textarea rows={2} value={form.aiTrajectoryDetail}
              onChange={(e) => setForm({ ...form, aiTrajectoryDetail: e.target.value })}
              data-testid="textarea-physio-review-detail" />
          </div>
          <div>
            <Label>Plan modification notes</Label>
            <Textarea rows={2} value={form.planModificationNotes}
              onChange={(e) => setForm({ ...form, planModificationNotes: e.target.value })}
              data-testid="textarea-physio-review-mod" />
          </div>
          <Button onClick={() => void submit()} disabled={busy} data-testid="button-physio-review-save">
            {busy ? "Saving…" : "Save review"}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No reviews yet.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.id} className="rounded-md border bg-card p-3 text-sm" data-testid={`row-physio-review-${r.id}`}>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">{new Date(r.reviewDate).toLocaleDateString()}</span>
                {r.aiTrajectory && (
                  <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700 capitalize">{r.aiTrajectory}</span>
                )}
                {r.clinicalDecision && (
                  <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-700 capitalize">
                    {r.clinicalDecision.replace("_", " ")}
                  </span>
                )}
                {r.sessionsSinceLast != null && (
                  <span className="text-xs text-muted-foreground">{r.sessionsSinceLast} sessions since last</span>
                )}
              </div>
              {r.painScore != null && <div className="mt-1 text-xs">Pain: {r.painScore}/10</div>}
              {r.aiTrajectoryDetail && <div className="mt-1 text-xs"><span className="text-muted-foreground">Detail: </span>{r.aiTrajectoryDetail}</div>}
              {r.planModificationNotes && <div className="text-xs"><span className="text-muted-foreground">Mods: </span>{r.planModificationNotes}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Phase 6: HEP tab ────────────────────────────────────────────
function HepTab({ episodeId }: { episodeId: number }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioHep[]>([]);
  const [exMap, setExMap] = useState<Record<number, PhysioHepExercise[]>>({});
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    hepName: "",
    overallFrequency: "Daily",
    specialInstructions: "",
    exercises: [{ exerciseName: "", sets: "", reps: "", holdSeconds: "", frequencyPerDay: "" }],
  });

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listHeps(episodeId);
      setRows(r.heps);
    } catch (e) {
      toast({ title: "Could not load HEPs", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const expand = async (id: number) => {
    if (exMap[id]) {
      setExMap(({ [id]: _drop, ...rest }) => rest);
      return;
    }
    try {
      const full = await physioApi.getHep(id);
      setExMap((m) => ({ ...m, [id]: full.exercises }));
    } catch (e) {
      toast({ title: "Could not load exercises", description: (e as Error).message, variant: "destructive" });
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const exercises = form.exercises
        .filter((e) => e.exerciseName.trim())
        .map((e) => ({
          exerciseName: e.exerciseName.trim(),
          sets: e.sets ? Number(e.sets) : undefined,
          reps: e.reps ? Number(e.reps) : undefined,
          holdSeconds: e.holdSeconds ? Number(e.holdSeconds) : undefined,
          frequencyPerDay: e.frequencyPerDay ? Number(e.frequencyPerDay) : undefined,
        }));
      await physioApi.createHep({
        episodeId,
        hepName: form.hepName || undefined,
        overallFrequency: form.overallFrequency || undefined,
        specialInstructions: form.specialInstructions || undefined,
        exercises,
      });
      toast({ title: "HEP created", description: "Prior active version superseded." });
      setShowForm(false);
      setForm({ hepName: "", overallFrequency: "Daily", specialInstructions: "",
        exercises: [{ exerciseName: "", sets: "", reps: "", holdSeconds: "", frequencyPerDay: "" }] });
      await reload();
    } catch (e) {
      toast({ title: "Create failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const send = async (id: number) => {
    try { await physioApi.sendHep(id); toast({ title: "Marked as sent" }); await reload(); }
    catch (e) { toast({ title: "Send failed", description: (e as Error).message, variant: "destructive" }); }
  };
  const cancel = async (id: number) => {
    try { await physioApi.cancelHep(id); toast({ title: "HEP cancelled" }); await reload(); }
    catch (e) { toast({ title: "Cancel failed", description: (e as Error).message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Home exercise programs</h2>
        <Button size="sm" onClick={() => setShowForm((v) => !v)} data-testid="button-physio-hep-new">
          <Plus className="h-4 w-4 mr-1" /> {showForm ? "Cancel" : "New HEP version"}
        </Button>
      </div>

      {showForm && (
        <div className="rounded-md border bg-card p-4 space-y-3">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label>HEP name</Label>
              <Input value={form.hepName}
                onChange={(e) => setForm({ ...form, hepName: e.target.value })}
                data-testid="input-physio-hep-name" />
            </div>
            <div>
              <Label>Overall frequency</Label>
              <Input value={form.overallFrequency}
                onChange={(e) => setForm({ ...form, overallFrequency: e.target.value })}
                data-testid="input-physio-hep-frequency" />
            </div>
          </div>
          <div>
            <Label>Special instructions</Label>
            <Textarea rows={2} value={form.specialInstructions}
              onChange={(e) => setForm({ ...form, specialInstructions: e.target.value })}
              data-testid="textarea-physio-hep-instructions" />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Exercises</Label>
              <Button size="sm" variant="outline" type="button"
                onClick={() => setForm({
                  ...form,
                  exercises: [...form.exercises, { exerciseName: "", sets: "", reps: "", holdSeconds: "", frequencyPerDay: "" }],
                })}
                data-testid="button-physio-hep-add-exercise">
                <Plus className="h-4 w-4 mr-1" /> Add exercise
              </Button>
            </div>
            {form.exercises.map((ex, idx) => (
              <div key={idx} className="grid sm:grid-cols-6 gap-2 rounded border p-2">
                <Input className="sm:col-span-2" placeholder="Name"
                  value={ex.exerciseName}
                  onChange={(e) => {
                    const next = [...form.exercises];
                    next[idx] = { ...next[idx], exerciseName: e.target.value };
                    setForm({ ...form, exercises: next });
                  }}
                  data-testid={`input-physio-hep-ex-name-${idx}`} />
                <Input type="number" placeholder="Sets" value={ex.sets}
                  onChange={(e) => {
                    const next = [...form.exercises];
                    next[idx] = { ...next[idx], sets: e.target.value };
                    setForm({ ...form, exercises: next });
                  }}
                  data-testid={`input-physio-hep-ex-sets-${idx}`} />
                <Input type="number" placeholder="Reps" value={ex.reps}
                  onChange={(e) => {
                    const next = [...form.exercises];
                    next[idx] = { ...next[idx], reps: e.target.value };
                    setForm({ ...form, exercises: next });
                  }}
                  data-testid={`input-physio-hep-ex-reps-${idx}`} />
                <Input type="number" placeholder="Hold (s)" value={ex.holdSeconds}
                  onChange={(e) => {
                    const next = [...form.exercises];
                    next[idx] = { ...next[idx], holdSeconds: e.target.value };
                    setForm({ ...form, exercises: next });
                  }}
                  data-testid={`input-physio-hep-ex-hold-${idx}`} />
                <Input type="number" placeholder="x/day" value={ex.frequencyPerDay}
                  onChange={(e) => {
                    const next = [...form.exercises];
                    next[idx] = { ...next[idx], frequencyPerDay: e.target.value };
                    setForm({ ...form, exercises: next });
                  }}
                  data-testid={`input-physio-hep-ex-freq-${idx}`} />
              </div>
            ))}
          </div>
          <Button onClick={() => void submit()} disabled={busy} data-testid="button-physio-hep-save">
            {busy ? "Saving…" : "Save HEP"}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No HEPs yet.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((h) => {
            const tone =
              h.hepStatus === "active" ? "bg-emerald-100 text-emerald-700"
              : h.hepStatus === "superseded" ? "bg-slate-100 text-slate-700"
              : h.hepStatus === "completed" ? "bg-blue-100 text-blue-700"
              : "bg-rose-100 text-rose-700";
            const ex = exMap[h.id];
            return (
              <div key={h.id} className="rounded-md border bg-card p-3 text-sm" data-testid={`row-physio-hep-${h.id}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">v{h.hepVersion}</span>
                    {h.hepName && <span>{h.hepName}</span>}
                    <span className={`text-xs px-2 py-0.5 rounded capitalize ${tone}`}>{h.hepStatus}</span>
                    {h.sentToPatient && (
                      <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700">Sent</span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => void expand(h.id)}
                      data-testid={`button-physio-hep-expand-${h.id}`}>
                      {ex ? "Hide" : "Show exercises"}
                    </Button>
                    {h.hepStatus === "active" && !h.sentToPatient && (
                      <Button size="sm" variant="outline" onClick={() => void send(h.id)}
                        data-testid={`button-physio-hep-send-${h.id}`}>Mark sent</Button>
                    )}
                    {h.hepStatus === "active" && (
                      <Button size="sm" variant="outline" onClick={() => void cancel(h.id)}
                        data-testid={`button-physio-hep-cancel-${h.id}`}>Cancel</Button>
                    )}
                  </div>
                </div>
                {h.overallFrequency && <div className="mt-1 text-xs">Frequency: {h.overallFrequency}</div>}
                {ex && (
                  <div className="mt-2 space-y-1">
                    {ex.length === 0 && <div className="text-xs text-muted-foreground">No exercises.</div>}
                    {ex.map((e) => (
                      <div key={e.id} className="text-xs border-l-2 pl-2">
                        <span className="font-medium">{e.exerciseName}</span>
                        {e.sets != null && <span className="text-muted-foreground"> · {e.sets}×{e.reps ?? "?"}</span>}
                        {e.holdSeconds != null && <span className="text-muted-foreground"> · hold {e.holdSeconds}s</span>}
                        {e.frequencyPerDay != null && <span className="text-muted-foreground"> · {e.frequencyPerDay}/day</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Phase 8: Outcomes tab ───────────────────────────────────────
function OutcomesTab({ episodeId }: { episodeId: number }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioOutcomeScore[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    scoreName: "NPRS" as OutcomeScoreName,
    measurementPoint: "baseline" as OutcomeMeasurementPoint,
    rawScore: "",
    maxScore: "",
    interpretation: "",
  });

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listOutcomes(episodeId);
      setRows(r.outcomes);
    } catch (e) {
      toast({ title: "Could not load outcomes", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const submit = async () => {
    setBusy(true);
    try {
      await physioApi.createOutcome({
        episodeId,
        scoreName: form.scoreName,
        measurementPoint: form.measurementPoint,
        rawScore: form.rawScore !== "" ? Number(form.rawScore) : undefined,
        maxScore: form.maxScore !== "" ? Number(form.maxScore) : undefined,
        interpretation: form.interpretation || undefined,
      });
      toast({ title: "Score recorded" });
      setShowForm(false);
      setForm({ scoreName: "NPRS", measurementPoint: "baseline", rawScore: "", maxScore: "", interpretation: "" });
      await reload();
    } catch (e) {
      toast({ title: "Create failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Outcome scores</h2>
        <Button size="sm" onClick={() => setShowForm((v) => !v)} data-testid="button-physio-outcome-new">
          <Plus className="h-4 w-4 mr-1" /> {showForm ? "Cancel" : "Record score"}
        </Button>
      </div>

      {showForm && (
        <div className="rounded-md border bg-card p-4 space-y-3">
          <div className="grid sm:grid-cols-4 gap-3">
            <div>
              <Label>Score</Label>
              <Select value={form.scoreName} onValueChange={(v) => setForm({ ...form, scoreName: v as OutcomeScoreName })}>
                <SelectTrigger data-testid="select-physio-outcome-name"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(["NPRS","KOOS","OKS","DASH","NDI","ODI","LEFS","TUG","BBS","HOOS","WOMAC","Barthel","MAS","PSFS","other"] as OutcomeScoreName[]).map((n) => (
                    <SelectItem key={n} value={n}>{n}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Point</Label>
              <Select value={form.measurementPoint}
                onValueChange={(v) => setForm({ ...form, measurementPoint: v as OutcomeMeasurementPoint })}>
                <SelectTrigger data-testid="select-physio-outcome-point"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="baseline">Baseline</SelectItem>
                  <SelectItem value="week_2">Week 2</SelectItem>
                  <SelectItem value="week_4">Week 4</SelectItem>
                  <SelectItem value="mid_treatment">Mid-treatment</SelectItem>
                  <SelectItem value="discharge">Discharge</SelectItem>
                  <SelectItem value="follow_up_3m">Follow-up 3m</SelectItem>
                  <SelectItem value="follow_up_6m">Follow-up 6m</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Raw score</Label>
              <Input type="number" step="0.01" value={form.rawScore}
                onChange={(e) => setForm({ ...form, rawScore: e.target.value })}
                data-testid="input-physio-outcome-raw" />
            </div>
            <div>
              <Label>Max score</Label>
              <Input type="number" step="0.01" value={form.maxScore}
                onChange={(e) => setForm({ ...form, maxScore: e.target.value })}
                data-testid="input-physio-outcome-max" />
            </div>
          </div>
          <div>
            <Label>Interpretation</Label>
            <Textarea rows={2} value={form.interpretation}
              onChange={(e) => setForm({ ...form, interpretation: e.target.value })}
              data-testid="textarea-physio-outcome-interpretation" />
          </div>
          <Button onClick={() => void submit()} disabled={busy} data-testid="button-physio-outcome-save">
            {busy ? "Saving…" : "Save score"}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No outcome scores recorded yet.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((s) => (
            <div key={s.id} className="rounded-md border bg-card p-3 text-sm" data-testid={`row-physio-outcome-${s.id}`}>
              <div className="flex items-center gap-2">
                <span className="font-medium">{s.scoreName}</span>
                {s.measurementPoint && (
                  <span className="text-xs px-2 py-0.5 rounded bg-slate-100 capitalize">
                    {s.measurementPoint.replace("_", " ")}
                  </span>
                )}
                <span className="text-xs text-muted-foreground">{new Date(s.scoreDate).toLocaleDateString()}</span>
                {s.mcidAchieved === true && (
                  <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">MCID</span>
                )}
              </div>
              <div className="mt-1 grid sm:grid-cols-3 gap-2 text-xs">
                <div>Raw: <span className="text-foreground">{s.rawScore ?? "—"}{s.maxScore ? ` / ${s.maxScore}` : ""}</span></div>
                {s.percentageScore && <div>Percent: <span className="text-foreground">{Number(s.percentageScore).toFixed(1)}%</span></div>}
                {s.changeFromBaseline && <div>Δ baseline: <span className="text-foreground">{s.changeFromBaseline}</span></div>}
              </div>
              {s.interpretation && <div className="mt-1 text-xs text-muted-foreground">{s.interpretation}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Phase 7: Discharge tab ──────────────────────────────────────
function DischargeTab({ episodeId, onChange }: { episodeId: number; onChange: () => void }) {
  const { toast } = useToast();
  const [row, setRow] = useState<PhysioDischargeAssessment | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    dischargeReason: "goals_met" as DischargeReason,
    finalPainScore: "",
    outcomeSummary: "",
    residualLimitations: "",
    recommendations: "",
    referralOnDischarge: "",
    dischargeHepPrescribed: false,
    returnIfNeeded: true,
  });

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.getDischarge(episodeId);
      setRow(r.discharge);
    } catch (e) {
      toast({ title: "Could not load discharge", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await physioApi.createDischarge({
        episodeId,
        dischargeReason: form.dischargeReason,
        finalPainScore: form.finalPainScore !== "" ? Number(form.finalPainScore) : undefined,
        outcomeSummary: form.outcomeSummary || undefined,
        residualLimitations: form.residualLimitations || undefined,
        recommendations: form.recommendations || undefined,
        referralOnDischarge: form.referralOnDischarge || undefined,
        dischargeHepPrescribed: form.dischargeHepPrescribed,
        returnIfNeeded: form.returnIfNeeded,
      });
      setRow(r);
      toast({ title: "Episode discharged" });
      onChange();
    } catch (e) {
      toast({ title: "Discharge failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const sendLetter = async () => {
    if (!row) return;
    try {
      const r = await physioApi.sendDischargeLetter(row.id);
      setRow(r);
      toast({ title: "Discharge letter sent" });
    } catch (e) {
      toast({ title: "Send failed", description: (e as Error).message, variant: "destructive" });
    }
  };

  if (loading) return <div className="text-sm text-muted-foreground">Loading…</div>;

  if (row) {
    return (
      <div className="space-y-3">
        <div className="rounded-md border bg-card p-4 text-sm" data-testid="card-physio-discharge">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-medium">Discharge summary</h2>
              {row.dischargeReason && (
                <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 capitalize">
                  {row.dischargeReason.replace("_", " ")}
                </span>
              )}
              {row.dischargeLetterSent ? (
                <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700">Letter sent</span>
              ) : (
                <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-700">Letter pending</span>
              )}
            </div>
            {!row.dischargeLetterSent && (
              <Button size="sm" variant="outline" onClick={() => void sendLetter()}
                data-testid="button-physio-discharge-send-letter">
                <FileSignature className="h-4 w-4 mr-1" /> Send letter
              </Button>
            )}
          </div>
          <div className="mt-2 grid sm:grid-cols-3 gap-2 text-xs">
            <div>Discharged: <span className="text-foreground">{new Date(row.dischargeDate).toLocaleDateString()}</span></div>
            {row.totalSessionsAttended != null && (
              <div>Sessions attended: <span className="text-foreground">{row.totalSessionsAttended}</span></div>
            )}
            {row.finalPainScore != null && (
              <div>Final pain: <span className="text-foreground">{row.finalPainScore}/10</span></div>
            )}
          </div>
          {row.outcomeSummary && (
            <div className="mt-2 text-xs"><span className="text-muted-foreground">Outcome: </span>{row.outcomeSummary}</div>
          )}
          {row.residualLimitations && (
            <div className="text-xs"><span className="text-muted-foreground">Residual limitations: </span>{row.residualLimitations}</div>
          )}
          {row.recommendations && (
            <div className="text-xs"><span className="text-muted-foreground">Recommendations: </span>{row.recommendations}</div>
          )}
          {row.referralOnDischarge && (
            <div className="text-xs"><span className="text-muted-foreground">Referral: </span>{row.referralOnDischarge}</div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <h2 className="text-sm font-medium">Discharge episode</h2>
      <div className="rounded-md border bg-card p-4 space-y-3">
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <Label>Reason</Label>
            <Select value={form.dischargeReason}
              onValueChange={(v) => setForm({ ...form, dischargeReason: v as DischargeReason })}>
              <SelectTrigger data-testid="select-physio-discharge-reason"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="goals_met">Goals met</SelectItem>
                <SelectItem value="plateau">Plateau</SelectItem>
                <SelectItem value="patient_request">Patient request</SelectItem>
                <SelectItem value="non_compliance">Non-compliance</SelectItem>
                <SelectItem value="referred_back">Referred back</SelectItem>
                <SelectItem value="transferred">Transferred</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Final pain (0–10)</Label>
            <Input type="number" min={0} max={10} value={form.finalPainScore}
              onChange={(e) => setForm({ ...form, finalPainScore: e.target.value })}
              data-testid="input-physio-discharge-pain" />
          </div>
        </div>
        <div>
          <Label>Outcome summary</Label>
          <Textarea rows={2} value={form.outcomeSummary}
            onChange={(e) => setForm({ ...form, outcomeSummary: e.target.value })}
            data-testid="textarea-physio-discharge-outcome" />
        </div>
        <div>
          <Label>Residual limitations</Label>
          <Textarea rows={2} value={form.residualLimitations}
            onChange={(e) => setForm({ ...form, residualLimitations: e.target.value })}
            data-testid="textarea-physio-discharge-residual" />
        </div>
        <div>
          <Label>Recommendations</Label>
          <Textarea rows={2} value={form.recommendations}
            onChange={(e) => setForm({ ...form, recommendations: e.target.value })}
            data-testid="textarea-physio-discharge-recommendations" />
        </div>
        <div>
          <Label>Referral on discharge</Label>
          <Input value={form.referralOnDischarge}
            onChange={(e) => setForm({ ...form, referralOnDischarge: e.target.value })}
            data-testid="input-physio-discharge-referral" />
        </div>
        <div className="flex items-center gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.dischargeHepPrescribed}
              onChange={(e) => setForm({ ...form, dischargeHepPrescribed: e.target.checked })}
              data-testid="checkbox-physio-discharge-hep" />
            Discharge HEP prescribed
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.returnIfNeeded}
              onChange={(e) => setForm({ ...form, returnIfNeeded: e.target.checked })}
              data-testid="checkbox-physio-discharge-return" />
            Return if needed
          </label>
        </div>
        <Button onClick={() => void submit()} disabled={busy} data-testid="button-physio-discharge-save">
          {busy ? "Discharging…" : "Discharge episode"}
        </Button>
      </div>
    </div>
  );
}

// ─── Phase 9: Documents tab (placeholder) ────────────────────────
function DocumentsTab({ episodeId }: { episodeId: number }) {
  return (
    <div className="space-y-3" data-testid="tab-content-physio-documents">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Documents</h2>
        <Button size="sm" disabled data-testid="button-physio-document-upload">
          <FileText className="h-4 w-4 mr-1" /> Upload document
        </Button>
      </div>
      <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
        <FileText className="h-8 w-8 mx-auto mb-2 opacity-40" />
        <p>No documents attached to episode #{episodeId} yet.</p>
        <p className="text-xs mt-1">Document upload and attachment will be available in a future update.</p>
      </div>
    </div>
  );
}
