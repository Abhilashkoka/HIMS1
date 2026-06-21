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
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Activity, ArrowLeft, BellOff, CalendarPlus, Download, ExternalLink, FileSignature, FileText, Plus, Trash2, Upload } from "lucide-react";
import {
  physioApi,
  physioDocumentsApi,
  PHYSIO_DOCUMENT_CATEGORIES,
  type PhysioEpisode,
  type EpisodeStatus,
  type PhysioAssessment,
  type PhysioPlan,
  type PhysioSession,
  type AttendanceStatus,
  type ProgressStatus,
  type PhysioProgressReview,
  type PhysioHep,
  type PhysioHepExercise,
  type PhysioDischargeAssessment,
  type PhysioOutcomeScore,
  type PhysioAppointment,
  type AppointmentType,
  type PhysioDocument,
  type PhysioDocumentCategory,
  type PhysioPatientBill,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { SessionTimeline } from "./components/SessionTimeline";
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
import { OutcomeTrendChart } from "./components/OutcomeTrendChart";
import { OutcomeTrendSignals } from "./components/OutcomeTrendSignals";

// Task #1119 — set of tab values rendered by `<Tabs>` below. Used by
// `resolveInitialTab` to decide whether a `?tab=` deep-link from a
// notification email is honoured or quietly ignored (so a stale link
// after a UI rename never lands on a missing tab).
const PHYSIO_EPISODE_TAB_VALUES = [
  "overview",
  "assessments",
  "plan",
  "sessions",
  "reviews",
  "hep",
  "outcomes",
  "discharge",
  "documents",
  "billing",
] as const;
type PhysioEpisodeTab = (typeof PHYSIO_EPISODE_TAB_VALUES)[number];

export function resolveInitialTab(search: string): PhysioEpisodeTab {
  try {
    const params = new URLSearchParams(search ?? "");
    const candidate = params.get("tab");
    if (
      candidate &&
      (PHYSIO_EPISODE_TAB_VALUES as readonly string[]).includes(candidate)
    ) {
      return candidate as PhysioEpisodeTab;
    }
    // Task #1223 — when the inbox links here without an explicit
    // `?tab=` but DOES carry a highlight target, jump to the tab that
    // owns the target so the auto-scroll has something to land on.
    if (params.get("reviewId")) return "reviews";
    if (params.get("soapDraftId")) return "sessions";
  } catch {
    // URLSearchParams is forgiving, but defensively fall through to
    // the default tab if anything throws.
  }
  return "overview";
}

function parsePositiveIntParam(search: string, key: string): number | null {
  try {
    const raw = new URLSearchParams(search ?? "").get(key);
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.trunc(n);
  } catch {
    return null;
  }
}

export default function PhysioEpisodeDetail() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [row, setRow] = useState<PhysioEpisode | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [nextStatus, setNextStatus] = useState<EpisodeStatus>("active");
  // Task #1119 — local state seeded once from `?tab=` so deep links
  // from overdue-review notification emails land on the right tab.
  // Lazy initializer (the `() =>` form) means we only parse the URL
  // on the first render; subsequent tab clicks update state via
  // `setActiveTab` so the controlled `<Tabs value>` stays reactive.
  const [activeTab, setActiveTab] = useState<PhysioEpisodeTab>(() =>
    resolveInitialTab(typeof window !== "undefined" ? window.location.search : ""),
  );
  // Task #1223 — read the inbox deep-link highlight ids once on mount.
  // We snapshot here (not via wouter's `useSearch`) so the hand-off
  // mirrors the existing `?tab=` resolution and a manual click on
  // another tab below doesn't re-trigger the highlight.
  const initialHighlights = useMemo(() => {
    const search = typeof window !== "undefined" ? window.location.search : "";
    return {
      reviewId: parsePositiveIntParam(search, "reviewId"),
      soapDraftId: parsePositiveIntParam(search, "soapDraftId"),
    };
  }, []);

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

      <Tabs
        // Task #1119 — controlled value backed by local state so deep
        // links such as `/physio/episodes/123?tab=reviews` (sent by
        // overdue-review notification emails) land directly on the
        // matching tab AND subsequent clicks still re-render. The
        // initial state is seeded once from the URL via
        // `resolveInitialTab`; clicking a tab updates state and
        // mirrors the new value back into the URL via
        // `history.replaceState` so the link stays shareable. Defaults
        // to "overview" when no/unknown `tab` query param is present
        // so the existing entry points behave exactly as before.
        value={activeTab}
        onValueChange={(v) => {
          const next = (PHYSIO_EPISODE_TAB_VALUES as readonly string[]).includes(v)
            ? (v as PhysioEpisodeTab)
            : "overview";
          setActiveTab(next);
          if (typeof window === "undefined") return;
          const url = new URL(window.location.href);
          if (next === "overview") url.searchParams.delete("tab");
          else url.searchParams.set("tab", next);
          window.history.replaceState({}, "", url.toString());
        }}
        className="space-y-4"
      >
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
          <TabsTrigger value="billing" data-testid="tab-physio-billing">Bills</TabsTrigger>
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

          <EpisodeBookingPanel
            episodeId={id}
            patientId={row.patientId}
            primaryPhysioId={row.primaryPhysioId}
          />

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
          <SessionsTab
            episodeId={id}
            onChange={() => void reload()}
            highlightSessionId={initialHighlights.soapDraftId}
          />
        </TabsContent>
        <TabsContent value="reviews">
          <ReviewsTab episodeId={id} highlightReviewId={initialHighlights.reviewId} />
        </TabsContent>
        <TabsContent value="hep">
          <HepTab episodeId={id} />
        </TabsContent>
        <TabsContent value="outcomes">
          <OutcomesTab episodeId={id} />
        </TabsContent>
        <TabsContent value="discharge">
          <DischargeTab episodeId={id} />
        </TabsContent>
        <TabsContent value="documents">
          <DocumentsTab episodeId={id} />
        </TabsContent>
        <TabsContent value="billing">
          <BillsTab patientId={row.patientId} />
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
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<PhysioAssessment[]>([]);
  const [loading, setLoading] = useState(true);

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

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Assessments</h2>
        <Button
          size="sm"
          onClick={() => setLocation(`/physio/episodes/${episodeId}/assessment/new`)}
          data-testid="button-physio-assessment-new"
        >
          <Plus className="h-4 w-4 mr-1" /> New assessment
        </Button>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="text-sm text-muted-foreground">No assessments yet.</div>
      ) : (
        <div className="space-y-2">
          {rows.map((a) => (
            <div
              key={a.id}
              className="rounded-md border bg-card p-3 text-sm cursor-pointer hover:border-primary/40 transition-colors"
              onClick={() => setLocation(`/physio/episodes/${episodeId}/assessment/${a.id}`)}
              data-testid={`row-physio-assessment-${a.id}`}
            >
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
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-xs"
                  onClick={(e) => { e.stopPropagation(); setLocation(`/physio/episodes/${episodeId}/assessment/${a.id}`); }}
                  data-testid={`button-physio-assessment-open-${a.id}`}
                >
                  <FileText className="h-4 w-4 mr-1" /> {a.signedAt ? "View" : "Edit"}
                </Button>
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
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<PhysioPlan[]>([]);
  const [loading, setLoading] = useState(true);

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
        <Button size="sm" onClick={() => setLocation(`/physio/episodes/${episodeId}/plan/new`)} data-testid="button-physio-plan-new">
          <Plus className="h-4 w-4 mr-1" /> New plan version
        </Button>
      </div>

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
                  <div className="flex items-center gap-2">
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
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-xs"
                      onClick={(e) => { e.stopPropagation(); setLocation(`/physio/episodes/${episodeId}/plan/${p.id}`); }}
                      data-testid={`button-physio-plan-open-${p.id}`}
                    >
                      <ExternalLink className="h-3 w-3 mr-1" /> {p.planStatus === "active" ? "Edit" : "View"}
                    </Button>
                  </div>
                </div>
                <div className="mt-1 grid sm:grid-cols-3 gap-2 text-xs text-muted-foreground">
                  <div>Frequency: <span className="text-foreground">{p.sessionFrequency ?? "—"}/wk</span></div>
                  <div>Duration: <span className="text-foreground">{p.programmeDurationWeeks ?? "—"} wk</span></div>
                  <div>Total: <span className="text-foreground">{p.totalSessionsPlanned ?? "—"}</span></div>
                </div>
                {Array.isArray(p.problemsList) && (p.problemsList as unknown[]).length > 0 && (
                  <div className="mt-2 text-xs"><span className="text-muted-foreground">Problems: </span>
                    {(p.problemsList as Array<string | { text: string }>).map((item) =>
                      typeof item === "string" ? item : item?.text ?? "",
                    ).filter(Boolean).join("; ")}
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
function SessionsTab({
  episodeId,
  highlightSessionId,
}: {
  episodeId: number;
  onChange: () => void;
  highlightSessionId?: number | null;
}) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<PhysioSession[]>([]);
  const [loading, setLoading] = useState(true);
  // Task #1223 — locally-mirrored highlight so we can clear it after
  // the fade window without mutating the parent's URL-derived prop.
  const [highlight, setHighlight] = useState<number | null>(
    highlightSessionId ?? null,
  );
  const lastResolvedRef = useRef<number | null>(null);

  useEffect(() => {
    if (highlightSessionId == null) return;
    if (lastResolvedRef.current === highlightSessionId) return;
    lastResolvedRef.current = highlightSessionId;
    setHighlight(highlightSessionId);
  }, [highlightSessionId]);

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

  // Task #1223 — once the rows are loaded, scroll the highlighted
  // entry into view and let the ring fade after a couple of seconds.
  // An unknown / archived id falls back to a brief toast so a stale
  // notification never strands the therapist on a tab they didn't
  // mean to open.
  useEffect(() => {
    if (highlight == null) return;
    if (loading) return;
    const found = rows.some((r) => r.id === highlight);
    if (!found) {
      toast({
        title: "Couldn't find that SOAP draft",
        description: "It may have been signed or removed.",
      });
      setHighlight(null);
      return;
    }
    const scrollTimer = window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-testid="timeline-entry-${highlight}"]`,
      );
      if (!el) return;
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        el.scrollIntoView();
      }
    }, 0);
    const clearTimer = window.setTimeout(() => setHighlight(null), 2500);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [highlight, loading, rows, toast]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Session notes</h2>
        <Button size="sm" onClick={() => setLocation(`/physio/episodes/${episodeId}/session/new`)} data-testid="button-physio-session-new">
          <Plus className="h-4 w-4 mr-1" /> New session
        </Button>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : (
        <SessionTimeline
          sessions={rows}
          onSessionClick={(id) => setLocation(`/physio/episodes/${episodeId}/session/${id}`)}
          highlightSessionId={highlight}
        />
      )}
    </div>
  );
}

// ─── Phase 5: Reviews tab ────────────────────────────────────────
//
// Task #1157 — clinicians can snooze the J4 `physio_review_due` nag
// for an individual episode (3 days / 1 week presets). The snooze is
// surfaced inline on the pending banner. Email CTAs deep-link here
// with `?tab=reviews&snooze=N`; we honour that exactly once on first
// render so a single click from the inbox parks the reminder.
function ReviewsTab({
  episodeId,
  highlightReviewId,
}: {
  episodeId: number;
  highlightReviewId?: number | null;
}) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<PhysioProgressReview[]>([]);
  const [pending, setPending] = useState<PhysioProgressReview | null>(null);
  const [loading, setLoading] = useState(true);
  const [rescheduling, setRescheduling] = useState(false);
  const [editingDate, setEditingDate] = useState<string>("");
  const [snooze, setSnooze] = useState<{
    snoozedUntil: string;
  } | null>(null);
  const [snoozing, setSnoozing] = useState<number | null>(null);
  // Task #1174 — "Custom…" snooze picker. When `customOpen` is true we
  // show an inline numeric input (1–90 days) so clinicians can park a
  // review for an arbitrary window like "until next month's clinic".
  const [customOpen, setCustomOpen] = useState(false);
  const [customDays, setCustomDays] = useState<string>("14");
  // Task #1223 — locally-mirrored highlight so we can clear it after
  // the fade window without mutating the parent's URL-derived prop.
  const [highlight, setHighlight] = useState<number | null>(
    highlightReviewId ?? null,
  );
  const lastResolvedRef = useRef<number | null>(null);

  useEffect(() => {
    if (highlightReviewId == null) return;
    if (lastResolvedRef.current === highlightReviewId) return;
    lastResolvedRef.current = highlightReviewId;
    setHighlight(highlightReviewId);
  }, [highlightReviewId]);

  const reload = async () => {
    setLoading(true);
    try {
      const [r, s] = await Promise.all([
        physioApi.listReviews(episodeId),
        physioApi.getReviewSnooze(episodeId).catch(() => ({ snooze: null })),
      ]);
      setRows(r.reviews);
      setPending(r.pending ?? null);
      setEditingDate(r.pending?.scheduledDate ?? "");
      setSnooze(s.snooze ? { snoozedUntil: s.snooze.snoozedUntil } : null);
    } catch (e) {
      toast({ title: "Could not load reviews", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  // Task #1157 — honour `?snooze=N` deep-link from the email CTA
  // exactly once. We strip the query param immediately so a refresh
  // doesn't re-apply the snooze, and we wait for the initial reload
  // to finish so we don't race with the GET that hydrates `snooze`.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (loading) return;
    const url = new URL(window.location.href);
    const raw = url.searchParams.get("snooze");
    if (!raw) return;
    const days = Math.trunc(Number(raw));
    if (!Number.isFinite(days) || days < 1) {
      url.searchParams.delete("snooze");
      window.history.replaceState({}, "", url.toString());
      return;
    }
    url.searchParams.delete("snooze");
    window.history.replaceState({}, "", url.toString());
    setSnoozing(days);
    physioApi
      .snoozeReview(episodeId, days)
      .then((r) => {
        setSnooze({ snoozedUntil: r.snooze.snoozedUntil });
        toast({
          title: `Reminder snoozed for ${days} day${days === 1 ? "" : "s"}`,
          description: `You won't be nudged again until ${new Date(r.snooze.snoozedUntil).toLocaleString()}.`,
        });
      })
      .catch((e) => {
        toast({
          title: "Snooze failed",
          description: (e as Error).message,
          variant: "destructive",
        });
      })
      .finally(() => setSnoozing(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, episodeId]);

  // Task #1223 — once the rows + pending banner are loaded, scroll
  // the highlighted review into view and let the ring fade after a
  // couple of seconds. The pending banner uses
  // `pending-physio-review-${id}` and history rows use
  // `row-physio-review-${id}` — match either. An unknown id (already
  // signed, archived, or otherwise gone) toasts and clears so a stale
  // notification never strands the therapist on a dead link.
  useEffect(() => {
    if (highlight == null) return;
    if (loading) return;
    const isPending = pending?.id === highlight;
    const isRow = rows.some((r) => r.id === highlight);
    if (!isPending && !isRow) {
      toast({
        title: "Couldn't find that review",
        description: "It may have been completed or removed.",
      });
      setHighlight(null);
      return;
    }
    const scrollTimer = window.setTimeout(() => {
      const selector = isPending
        ? `[data-testid="pending-physio-review-${highlight}"]`
        : `[data-testid="row-physio-review-${highlight}"]`;
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) return;
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        el.scrollIntoView();
      }
    }, 0);
    const clearTimer = window.setTimeout(() => setHighlight(null), 2500);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [highlight, loading, pending, rows, toast]);

  const reschedule = async () => {
    if (!pending || !editingDate || editingDate === pending.scheduledDate) return;
    setRescheduling(true);
    try {
      const updated = await physioApi.rescheduleReview(pending.id, editingDate);
      setPending(updated);
      setEditingDate(updated.scheduledDate ?? "");
      toast({ title: "Next review rescheduled" });
    } catch (e) {
      toast({ title: "Reschedule failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setRescheduling(false);
    }
  };

  const applySnooze = async (days: number): Promise<boolean> => {
    setSnoozing(days);
    try {
      const r = await physioApi.snoozeReview(episodeId, days);
      setSnooze({ snoozedUntil: r.snooze.snoozedUntil });
      toast({
        title: `Reminder snoozed for ${days} day${days === 1 ? "" : "s"}`,
        description: `You won't be nudged again until ${new Date(r.snooze.snoozedUntil).toLocaleString()}.`,
      });
      return true;
    } catch (e) {
      toast({ title: "Snooze failed", description: (e as Error).message, variant: "destructive" });
      return false;
    } finally {
      setSnoozing(null);
    }
  };

  const clearSnooze = async () => {
    setSnoozing(-1);
    try {
      await physioApi.clearReviewSnooze(episodeId);
      setSnooze(null);
      toast({ title: "Snooze cleared", description: "Overdue reminders will resume." });
    } catch (e) {
      toast({ title: "Could not clear snooze", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSnoozing(null);
    }
  };

  // Highlight pending rows whose scheduled date has already passed
  // so clinicians immediately see the review is overdue. Use the
  // user's local calendar date (not UTC) so a clinician at 10pm
  // local time doesn't see "today's" review flip to Overdue
  // prematurely just because UTC has rolled over. A review whose
  // scheduledDate IS today is still "Pending" — only strictly past
  // dates count as overdue.
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const isOverdue = !!(pending?.scheduledDate && pending.scheduledDate < todayIso);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Progress reviews</h2>
        <Button
          size="sm"
          onClick={() => setLocation(`/physio/episodes/${episodeId}/progress/new`)}
          data-testid="button-physio-review-new"
        >
          <Plus className="h-4 w-4 mr-1" /> New review
        </Button>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : (
        <>
          {pending && (
            <div
              className={`rounded-md border-l-4 p-3 text-sm transition-colors ${
                isOverdue
                  ? "border-l-red-500 bg-red-50 dark:bg-red-950/20"
                  : "border-l-amber-500 bg-amber-50 dark:bg-amber-950/20"
              } border border-border ${
                highlight === pending.id ? "ring-2 ring-amber-400" : ""
              }`}
              data-testid={`pending-physio-review-${pending.id}`}
              data-highlighted={highlight === pending.id ? "true" : undefined}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`text-xs font-medium px-2 py-0.5 rounded ${
                      isOverdue
                        ? "bg-red-100 text-red-700"
                        : "bg-amber-100 text-amber-700"
                    }`}
                    data-testid="badge-pending-status"
                  >
                    {isOverdue ? "Overdue" : "Pending"}
                  </span>
                  <span className="text-xs text-muted-foreground">Next review due</span>
                  <span className="font-medium" data-testid="text-pending-scheduled-date">
                    {pending.scheduledDate
                      ? new Date(pending.scheduledDate + "T00:00:00").toLocaleDateString()
                      : "—"}
                  </span>
                </div>
                <Button
                  size="sm"
                  onClick={() => setLocation(`/physio/episodes/${episodeId}/progress/new`)}
                  data-testid="button-physio-review-mark-complete"
                >
                  <FileSignature className="h-3 w-3 mr-1" /> Mark complete
                </Button>
              </div>
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                <Label className="text-xs text-muted-foreground" htmlFor={`reschedule-${pending.id}`}>
                  Reschedule:
                </Label>
                <Input
                  id={`reschedule-${pending.id}`}
                  type="date"
                  className="h-8 w-44 text-xs"
                  value={editingDate}
                  onChange={(e) => setEditingDate(e.target.value)}
                  data-testid="input-physio-review-reschedule"
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void reschedule()}
                  disabled={
                    rescheduling || !editingDate || editingDate === pending.scheduledDate
                  }
                  data-testid="button-physio-review-reschedule"
                >
                  {rescheduling ? "Saving…" : "Save"}
                </Button>
              </div>
              {/* Task #1157 — snooze controls live next to reschedule.
                  When an active snooze exists we show the date + an
                  "Unsnooze" button instead of the snooze presets, so
                  the clinician sees the current state at a glance. */}
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                <BellOff className="h-3 w-3 text-muted-foreground" />
                {snooze ? (
                  <>
                    <span
                      className="text-xs text-muted-foreground"
                      data-testid="text-physio-review-snooze-active"
                    >
                      Snoozed until {new Date(snooze.snoozedUntil).toLocaleString()}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void clearSnooze()}
                      disabled={snoozing !== null}
                      data-testid="button-physio-review-unsnooze"
                    >
                      {snoozing === -1 ? "Clearing…" : "Unsnooze"}
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="text-xs text-muted-foreground">Snooze reminder:</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void applySnooze(3)}
                      disabled={snoozing !== null}
                      data-testid="button-physio-review-snooze-3d"
                    >
                      {snoozing === 3 ? "Saving…" : "3 days"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void applySnooze(7)}
                      disabled={snoozing !== null}
                      data-testid="button-physio-review-snooze-7d"
                    >
                      {snoozing === 7 ? "Saving…" : "1 week"}
                    </Button>
                    {/* Task #1174 — "Custom…" opens an inline 1–90 day picker.
                        We keep the two presets above untouched so email CTAs
                        (which deep-link via ?snooze=N with the same presets)
                        still match the in-app shortcuts. */}
                    {customOpen ? (
                      <>
                        <Input
                          type="number"
                          min={1}
                          max={90}
                          value={customDays}
                          onChange={(e) => setCustomDays(e.target.value)}
                          className="h-8 w-20"
                          data-testid="input-physio-review-snooze-custom-days"
                          aria-label="Snooze for custom number of days (1 to 90)"
                        />
                        <span className="text-xs text-muted-foreground">days</span>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            snoozing !== null ||
                            !Number.isInteger(Number(customDays)) ||
                            Number(customDays) < 1 ||
                            Number(customDays) > 90
                          }
                          onClick={() => {
                            const n = Number(customDays);
                            if (!Number.isInteger(n) || n < 1 || n > 90) return;
                            void applySnooze(n).then((ok) => {
                              if (ok) setCustomOpen(false);
                            });
                          }}
                          data-testid="button-physio-review-snooze-custom-apply"
                        >
                          {snoozing !== null ? "Saving…" : "Apply"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setCustomOpen(false)}
                          disabled={snoozing !== null}
                          data-testid="button-physio-review-snooze-custom-cancel"
                        >
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setCustomOpen(true)}
                        disabled={snoozing !== null}
                        data-testid="button-physio-review-snooze-custom"
                      >
                        Custom…
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {rows.length === 0 && !pending ? (
            <div className="text-sm text-muted-foreground">No reviews yet.</div>
          ) : rows.length === 0 ? (
            <div className="text-xs text-muted-foreground">
              No completed reviews yet.
            </div>
          ) : (
            <div className="space-y-2">
              {rows.map((r) => (
                <div
                  key={r.id}
                  className={`rounded-md border bg-card p-3 text-sm cursor-pointer hover:border-primary/40 transition-colors ${
                    highlight === r.id ? "ring-2 ring-amber-400 bg-amber-100/70" : ""
                  }`}
                  onClick={() => setLocation(`/physio/episodes/${episodeId}/progress/${r.id}`)}
                  data-testid={`row-physio-review-${r.id}`}
                  data-highlighted={highlight === r.id ? "true" : undefined}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">
                        Completed
                      </span>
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
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-xs"
                      onClick={(e) => { e.stopPropagation(); setLocation(`/physio/episodes/${episodeId}/progress/${r.id}`); }}
                      data-testid={`button-physio-review-open-${r.id}`}
                    >
                      <ExternalLink className="h-3 w-3 mr-1" /> Open
                    </Button>
                  </div>
                  {r.painScore != null && <div className="mt-1 text-xs">Pain: {r.painScore}/10</div>}
                  {r.aiTrajectoryDetail && <div className="mt-1 text-xs line-clamp-2"><span className="text-muted-foreground">Detail: </span>{r.aiTrajectoryDetail}</div>}
                  {r.planModificationNotes && <div className="text-xs line-clamp-2"><span className="text-muted-foreground">Mods: </span>{r.planModificationNotes}</div>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Phase 6: HEP tab ────────────────────────────────────────────
function HepTab({ episodeId }: { episodeId: number }) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<PhysioHep[]>([]);
  const [exMap, setExMap] = useState<Record<number, PhysioHepExercise[]>>({});
  const [loading, setLoading] = useState(true);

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

  const newHep = () => setLocation(`/physio/episodes/${episodeId}/hep/new`);
  const openBuilder = (id: number) => setLocation(`/physio/episodes/${episodeId}/hep/${id}`);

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
        <Button size="sm" onClick={newHep} data-testid="button-physio-hep-new">
          <Plus className="h-4 w-4 mr-1" /> New HEP version
        </Button>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
          <Activity className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No home exercise programs yet.</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={newHep}
            data-testid="button-physio-hep-new-empty">
            <Plus className="h-4 w-4 mr-1" /> Build the first HEP
          </Button>
        </div>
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
              <div key={h.id}
                className="rounded-md border bg-card p-3 text-sm cursor-pointer hover:border-primary/40 transition-colors"
                onClick={() => openBuilder(h.id)}
                data-testid={`row-physio-hep-${h.id}`}>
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
                    <Button size="sm" variant="outline"
                      onClick={(e) => { e.stopPropagation(); void expand(h.id); }}
                      data-testid={`button-physio-hep-expand-${h.id}`}>
                      {ex ? "Hide" : "Show exercises"}
                    </Button>
                    <Button size="sm" variant="outline"
                      onClick={(e) => { e.stopPropagation(); openBuilder(h.id); }}
                      data-testid={`button-physio-hep-open-${h.id}`}>
                      <ExternalLink className="h-4 w-4 mr-1" /> Open in builder
                    </Button>
                    {h.hepStatus === "active" && !h.sentToPatient && (
                      <Button size="sm" variant="outline"
                        onClick={(e) => { e.stopPropagation(); void send(h.id); }}
                        data-testid={`button-physio-hep-send-${h.id}`}>Mark sent</Button>
                    )}
                    {h.hepStatus === "active" && (
                      <Button size="sm" variant="outline"
                        onClick={(e) => { e.stopPropagation(); void cancel(h.id); }}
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
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<PhysioOutcomeScore[]>([]);
  const [loading, setLoading] = useState(true);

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

  const recent = rows.slice(0, 5);
  const tracker = `/physio/episodes/${episodeId}/outcomes`;
  const mcidCount = rows.filter((s) => s.mcidAchieved === true).length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Outcome scores</h2>
        <Button size="sm" onClick={() => setLocation(tracker)} data-testid="button-physio-outcome-new">
          <ExternalLink className="h-4 w-4 mr-1" /> Open tracker
        </Button>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div
          className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground cursor-pointer hover:border-primary/40 transition-colors"
          onClick={() => setLocation(tracker)}
          data-testid="empty-physio-outcomes"
        >
          No outcome scores recorded yet. Open the tracker to record a baseline.
        </div>
      ) : (
        <>
          <div data-testid="physio-episode-outcomes-trend">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs uppercase tracking-wide text-muted-foreground">
                Trend
              </h3>
              {mcidCount > 0 && (
                <span
                  className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700"
                  data-testid="physio-episode-outcomes-mcid-count"
                >
                  {mcidCount} MCID achieved
                </span>
              )}
            </div>
            <OutcomeTrendChart scores={rows} height={200} />
            <OutcomeTrendSignals scores={rows} />
          </div>
        <div className="space-y-2">
          {recent.map((s) => (
            <div
              key={s.id}
              className="rounded-md border bg-card p-3 text-sm cursor-pointer hover:border-primary/40 transition-colors"
              onClick={() => setLocation(tracker)}
              data-testid={`row-physio-outcome-${s.id}`}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-medium">{s.scoreName}</span>
                {s.measurementPoint && (
                  <span className="text-xs px-2 py-0.5 rounded bg-slate-100 capitalize">
                    {s.measurementPoint.replace(/_/g, " ")}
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
              {s.interpretation && <div className="mt-1 text-xs text-muted-foreground line-clamp-2">{s.interpretation}</div>}
            </div>
          ))}
          {rows.length > recent.length && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-xs"
              onClick={() => setLocation(tracker)}
              data-testid="button-physio-outcomes-more"
            >
              View all {rows.length} scores in tracker →
            </Button>
          )}
        </div>
        </>
      )}
    </div>
  );
}

// ─── Phase 7: Discharge tab ──────────────────────────────────────
function DischargeTab({ episodeId }: { episodeId: number; onChange?: () => void }) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [row, setRow] = useState<PhysioDischargeAssessment | null>(null);
  const [loading, setLoading] = useState(true);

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

  if (loading) return <div className="text-sm text-muted-foreground">Loading…</div>;

  if (row) {
    const dischargeUrl = `/physio/episodes/${episodeId}/discharge/${row.id}`;
    return (
      <div className="space-y-3">
        <div
          className="rounded-md border bg-card p-4 text-sm cursor-pointer hover:border-primary/40 transition-colors"
          onClick={() => setLocation(dischargeUrl)}
          data-testid="card-physio-discharge"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-medium">Discharge summary</h2>
              {row.dischargeReason && (
                <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 capitalize">
                  {row.dischargeReason.replace(/_/g, " ")}
                </span>
              )}
              {row.dischargeLetterSent ? (
                <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700">Letter sent</span>
              ) : (
                <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-700">Letter pending</span>
              )}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={(e) => { e.stopPropagation(); setLocation(dischargeUrl); }}
              data-testid="button-physio-discharge-open"
            >
              <ExternalLink className="h-3 w-3 mr-1" /> Open
            </Button>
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
            <div className="mt-2 text-xs line-clamp-2"><span className="text-muted-foreground">Outcome: </span>{row.outcomeSummary}</div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Discharge episode</h2>
        <Button
          size="sm"
          onClick={() => setLocation(`/physio/episodes/${episodeId}/discharge/new`)}
          data-testid="button-physio-discharge-start"
        >
          <FileSignature className="h-4 w-4 mr-1" /> Start discharge
        </Button>
      </div>
      <div
        className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground cursor-pointer hover:border-primary/40 transition-colors"
        onClick={() => setLocation(`/physio/episodes/${episodeId}/discharge/new`)}
        data-testid="empty-physio-discharge"
      >
        No discharge recorded. Open the discharge form to summarise outcomes, goals achieved, recommendations, and send the letter.
      </div>
    </div>
  );
}

// ─── Phase 13: Inline appointment booking on Overview ────────────
function EpisodeBookingPanel({
  episodeId,
  patientId,
  primaryPhysioId,
}: {
  episodeId: number;
  patientId: number;
  primaryPhysioId: number | null;
}) {
  const { toast } = useToast();
  const [items, setItems] = useState<PhysioAppointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [time, setTime] = useState("09:00");
  const [type, setType] = useState<AppointmentType>("session");
  const [duration, setDuration] = useState("30");

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listAppointments({ episodeId, limit: 25 });
      setItems(r.appointments);
    } catch (e) {
      toast({
        title: "Could not load appointments",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeId]);

  const upcoming = items.filter(
    (a) =>
      a.appointmentStatus === "scheduled" &&
      new Date(`${a.appointmentDate}T${a.startTime}`) >= new Date(),
  );

  const book = async () => {
    setBusy(true);
    try {
      await physioApi.createAppointment({
        episodeId,
        patientId,
        physioId: primaryPhysioId ?? undefined,
        appointmentType: type,
        appointmentDate: date,
        startTime: time,
        durationMinutes: Number(duration) || undefined,
      });
      toast({ title: "Appointment booked" });
      void reload();
    } catch (e) {
      toast({
        title: "Booking failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (id: number) => {
    if (!window.confirm("Cancel this appointment?")) return;
    try {
      await physioApi.cancelAppointment(id);
      toast({ title: "Cancelled" });
      void reload();
    } catch (e) {
      toast({
        title: "Cancel failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    }
  };

  return (
    <div
      className="rounded-md border bg-card p-4 mb-4"
      data-testid="panel-physio-episode-booking"
    >
      <div className="flex items-center gap-2 mb-2">
        <CalendarPlus className="h-4 w-4 text-emerald-600" />
        <h2 className="text-sm font-medium">Book appointment</h2>
      </div>
      <div className="grid sm:grid-cols-4 gap-3 mb-3">
        <div className="grid gap-1.5">
          <Label>Type</Label>
          <Select value={type} onValueChange={(v) => setType(v as AppointmentType)}>
            <SelectTrigger data-testid="select-physio-episode-appt-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="initial_assessment">Initial assessment</SelectItem>
              <SelectItem value="session">Session</SelectItem>
              <SelectItem value="progress_review">Progress review</SelectItem>
              <SelectItem value="discharge">Discharge</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ph-ep-bk-date">Date</Label>
          <Input
            id="ph-ep-bk-date"
            type="date"
            data-testid="input-physio-episode-appt-date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ph-ep-bk-time">Time</Label>
          <Input
            id="ph-ep-bk-time"
            type="time"
            data-testid="input-physio-episode-appt-time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="ph-ep-bk-dur">Duration (min)</Label>
          <Input
            id="ph-ep-bk-dur"
            data-testid="input-physio-episode-appt-duration"
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
          />
        </div>
      </div>
      <Button
        onClick={() => void book()}
        disabled={busy}
        size="sm"
        data-testid="button-physio-episode-book-appointment"
      >
        <CalendarPlus className="h-4 w-4 mr-1" /> Book
      </Button>

      <div className="mt-4">
        <h3 className="text-xs uppercase tracking-wide text-muted-foreground mb-1">
          Upcoming
        </h3>
        {loading ? (
          <div className="text-xs text-muted-foreground">Loading…</div>
        ) : upcoming.length === 0 ? (
          <div className="text-xs text-muted-foreground">
            No upcoming appointments scheduled.
          </div>
        ) : (
          <ul className="text-sm divide-y" data-testid="list-physio-episode-upcoming">
            {upcoming.slice(0, 5).map((a) => (
              <li
                key={a.id}
                className="py-2 flex items-center gap-3"
                data-testid={`row-physio-episode-appt-${a.id}`}
              >
                <span className="font-mono text-xs">
                  {a.appointmentDate} {a.startTime.slice(0, 5)}
                </span>
                <span className="text-xs px-1.5 py-0.5 rounded bg-slate-100 capitalize">
                  {a.appointmentType.replace("_", " ")}
                </span>
                {a.physioId && (
                  <span className="text-xs text-muted-foreground">
                    Physio #{a.physioId}
                  </span>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => void cancel(a.id)}
                  data-testid={`button-physio-episode-appt-cancel-${a.id}`}
                >
                  Cancel
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ─── Phase 9: Documents tab ──────────────────────────────────────
const DOCUMENT_ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.webp,.gif,.heic,.heif,.tiff,.doc,.docx,.txt,.csv,application/pdf,image/*,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/csv";

/** Max upload size mirrors the server's MAX_DOCUMENT_BYTES (25 MB). */
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

function formatFileSize(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Read a File into a bare base64 string (no data: prefix). */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Unexpected file read result"));
        return;
      }
      const comma = result.indexOf(",");
      resolve(comma === -1 ? result : result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("File read failed"));
    reader.readAsDataURL(file);
  });
}

function DocumentsTab({ episodeId }: { episodeId: number }) {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [storageConfigured, setStorageConfigured] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [category, setCategory] = useState<PhysioDocumentCategory>("other");
  const [description, setDescription] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioDocumentsApi.list(episodeId);
      setRows(r.documents);
      setStorageConfigured(r.storageConfigured);
    } catch (e) {
      toast({ title: "Could not load documents", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [episodeId]);

  const handleFile = async (file: File) => {
    if (file.size > MAX_DOCUMENT_BYTES) {
      toast({
        title: "File too large",
        description: `${file.name} is ${formatFileSize(file.size)}; the limit is 25 MB.`,
        variant: "destructive",
      });
      return;
    }
    setUploading(true);
    try {
      const fileBase64 = await fileToBase64(file);
      await physioDocumentsApi.upload(episodeId, {
        fileBase64,
        fileName: file.name,
        contentType: file.type || "application/octet-stream",
        category,
        description: description.trim() || undefined,
      });
      toast({ title: "Document uploaded", description: file.name });
      setDescription("");
      await reload();
    } catch (e) {
      toast({ title: "Upload failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const onInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void handleFile(file);
  };

  const handleDelete = async (doc: PhysioDocument) => {
    if (!window.confirm(`Remove "${doc.fileName}" from this episode?`)) return;
    setDeletingId(doc.id);
    try {
      await physioDocumentsApi.remove(doc.id);
      toast({ title: "Document removed", description: doc.fileName });
      setRows((prev) => prev.filter((d) => d.id !== doc.id));
    } catch (e) {
      toast({ title: "Delete failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setDeletingId(null);
    }
  };

  const categoryLabel = (value: PhysioDocumentCategory): string =>
    PHYSIO_DOCUMENT_CATEGORIES.find((c) => c.value === value)?.label ?? "Other";

  return (
    <div className="space-y-3" data-testid="tab-content-physio-documents">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Documents</h2>
        <div className="flex items-center gap-2">
          <Select
            value={category}
            onValueChange={(v) => setCategory(v as PhysioDocumentCategory)}
          >
            <SelectTrigger className="h-9 w-40" data-testid="select-physio-document-category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PHYSIO_DOCUMENT_CATEGORIES.map((c) => (
                <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <input
            ref={fileInputRef}
            type="file"
            accept={DOCUMENT_ACCEPT}
            className="hidden"
            onChange={onInputChange}
            data-testid="input-physio-document-file"
          />
          <Button
            size="sm"
            disabled={uploading || !storageConfigured}
            onClick={() => fileInputRef.current?.click()}
            data-testid="button-physio-document-upload"
          >
            <Upload className="h-4 w-4 mr-1" /> {uploading ? "Uploading…" : "Upload document"}
          </Button>
        </div>
      </div>

      <div>
        <Input
          placeholder="Optional description (e.g. Pre-op consent, 12 Jun MRI)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          disabled={uploading}
          data-testid="input-physio-document-description"
        />
      </div>

      {!storageConfigured && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800" data-testid="text-physio-document-storage-warning">
          Document storage is not configured for this environment. Uploads are disabled.
        </div>
      )}

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
          <FileText className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No documents attached to episode #{episodeId} yet.</p>
          <p className="text-xs mt-1">Attach consent forms, imaging reports, or referral letters.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((doc) => (
            <div
              key={doc.id}
              className="rounded-md border bg-card p-3 text-sm"
              data-testid={`row-physio-document-${doc.id}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="font-medium truncate" title={doc.fileName}>{doc.fileName}</span>
                  <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                    {categoryLabel(doc.category)}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {doc.url && (
                    <Button
                      asChild
                      size="sm"
                      variant="ghost"
                      className="text-xs"
                      data-testid={`button-physio-document-download-${doc.id}`}
                    >
                      <a href={doc.url} target="_blank" rel="noopener noreferrer" download={doc.fileName}>
                        <Download className="h-4 w-4 mr-1" /> Download
                      </a>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-xs text-destructive hover:text-destructive"
                    disabled={deletingId === doc.id}
                    onClick={() => void handleDelete(doc)}
                    data-testid={`button-physio-document-delete-${doc.id}`}
                  >
                    <Trash2 className="h-4 w-4 mr-1" /> {deletingId === doc.id ? "Removing…" : "Remove"}
                  </Button>
                </div>
              </div>
              {doc.description && (
                <div className="mt-1 text-xs text-muted-foreground">{doc.description}</div>
              )}
              <div className="mt-1 text-xs text-muted-foreground">
                {formatFileSize(doc.fileSize)} · {new Date(doc.createdAt).toLocaleString()}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Task #1071: Bills tab ───────────────────────────────────────
// Lists every physio_session + physio_package bill for the patient so
// front-desk / physio staff can review and reprint receipts without
// switching to the general billing screen. Each row deep-links to the
// existing Billing module view (`/billing?bill=…`) for the print/PDF
// receipt. Package rows show consumption ("X of Y sessions consumed")
// next to the originating package's bill.
function formatBillMoney(value: string | null | undefined): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function billStatusClass(status: string | null, cancelled: boolean | null): string {
  if (cancelled) return "bg-rose-100 text-rose-700";
  switch (status) {
    case "paid":
      return "bg-emerald-100 text-emerald-700";
    case "partial":
      return "bg-amber-100 text-amber-700";
    case "pending":
      return "bg-slate-100 text-slate-700";
    case "draft":
      return "bg-slate-100 text-slate-500";
    default:
      return "bg-slate-100 text-slate-700";
  }
}

function BillsTab({ patientId }: { patientId: number }) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const [rows, setRows] = useState<PhysioPatientBill[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.listPatientBills(patientId);
      setRows(r.bills);
    } catch (e) {
      toast({ title: "Could not load bills", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void reload(); /* eslint-disable-next-line */ }, [patientId]);

  const openBill = (bill: PhysioPatientBill) => {
    if (!bill.billNumber) return;
    setLocation(`/billing?bill=${encodeURIComponent(bill.billNumber)}`);
  };

  return (
    <div className="space-y-3" data-testid="tab-content-physio-billing">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium">Bills &amp; receipts</h2>
        {!loading && rows.length > 0 && (
          <span className="text-xs text-muted-foreground" data-testid="text-physio-billing-count">
            {rows.length} bill{rows.length !== 1 ? "s" : ""}
          </span>
        )}
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : rows.length === 0 ? (
        <div
          className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground"
          data-testid="empty-physio-billing"
        >
          <FileText className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No physio session or package bills for this patient yet.</p>
          <p className="text-xs mt-1">Bills appear here once a session is signed off or a package is sold.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((bill) => {
            const isPackage = bill.billType === "physio_package";
            return (
              <div
                key={bill.id}
                className="rounded-md border bg-card p-3 text-sm"
                data-testid={`row-physio-bill-${bill.id}`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="font-medium truncate" title={bill.billNumber ?? undefined}>
                      {bill.billNumber ?? `Bill #${bill.id}`}
                    </span>
                    <span className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                      {isPackage ? "Package" : "Session"}
                    </span>
                    <span
                      className={`text-xs px-2 py-0.5 rounded shrink-0 capitalize ${billStatusClass(bill.paymentStatus, bill.isCancelled)}`}
                      data-testid={`badge-physio-bill-status-${bill.id}`}
                    >
                      {bill.isCancelled ? "Cancelled" : (bill.paymentStatus ?? "—")}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-xs shrink-0"
                    disabled={!bill.billNumber}
                    onClick={() => openBill(bill)}
                    data-testid={`button-physio-bill-open-${bill.id}`}
                  >
                    <ExternalLink className="h-4 w-4 mr-1" /> View / reprint
                  </Button>
                </div>

                <div className="mt-2 grid sm:grid-cols-3 gap-2 text-xs">
                  <div>
                    Amount: <span className="text-foreground font-medium">{formatBillMoney(bill.netAmount)}</span>
                  </div>
                  <div>
                    GST: <span className="text-foreground">{formatBillMoney(bill.gstAmount)}</span>
                  </div>
                  <div>
                    Date:{" "}
                    <span className="text-foreground">
                      {bill.createdAt ? new Date(bill.createdAt).toLocaleDateString() : "—"}
                    </span>
                  </div>
                </div>

                {isPackage && bill.packageName && (
                  <div className="mt-2 text-xs text-muted-foreground" data-testid={`text-physio-bill-package-${bill.id}`}>
                    <span className="font-medium text-foreground">{bill.packageName}</span>
                    {bill.packageTotalSessions != null && (
                      <> — {bill.packageSessionsUsed ?? 0} of {bill.packageTotalSessions} sessions consumed</>
                    )}
                    {bill.packageStatus && (
                      <span className="ml-2 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 capitalize">
                        {bill.packageStatus}
                      </span>
                    )}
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
