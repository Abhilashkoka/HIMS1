/**
 * PhysioEpisodeDetail — Phases 1-4.
 *
 * Renders a single care episode with four tabs:
 *   • Overview — episode header + status changer (Phase 1)
 *   • Assessments — list + inline create / sign (Phase 2)
 *   • Plan — list of plan versions + new-version form + consent (Phase 3)
 *   • Sessions — list + inline create / sign of session notes (Phase 4)
 *
 * The forms are intentionally compact — they cover the structured
 * fields that drive workflows (sign-off, counter rebalancing,
 * versioning). Heavy clinical UIs (body chart canvas, ROM grid)
 * live behind their own pages and will plug into the JSONB columns
 * exposed here.
 */
import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Activity, ArrowLeft, FileSignature, Plus } from "lucide-react";
import {
  physioApi,
  type PhysioEpisode,
  type EpisodeStatus,
  type PhysioAssessment,
  type PhysioPlan,
  type PhysioSession,
  type AttendanceStatus,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";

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
      <div className="flex items-center gap-2 mb-4">
        <Button variant="ghost" size="sm" onClick={() => setLocation("/physio/episodes")}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Back
        </Button>
        <Activity className="h-5 w-5 text-emerald-600" />
        <h1 className="text-xl font-semibold">{row.episodeNumber ?? `Episode #${row.id}`}</h1>
        <span className="ml-2 px-2 py-0.5 rounded text-xs bg-slate-100 capitalize">
          {row.episodeStatus.replace("_", " ")}
        </span>
      </div>

      <Tabs defaultValue="overview" className="space-y-4">
        <TabsList>
          <TabsTrigger value="overview" data-testid="tab-physio-overview">Overview</TabsTrigger>
          <TabsTrigger value="assessments" data-testid="tab-physio-assessments">Assessments</TabsTrigger>
          <TabsTrigger value="plan" data-testid="tab-physio-plan">Plan</TabsTrigger>
          <TabsTrigger value="sessions" data-testid="tab-physio-sessions">Sessions</TabsTrigger>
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
