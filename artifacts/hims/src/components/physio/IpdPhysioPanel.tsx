import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { format } from "date-fns";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  HeartPulse,
  Loader2,
  RefreshCw,
  Sparkles,
  User,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import {
  physioApi,
  type PhysioEpisode,
  type PhysioIpdOrderDetail,
  type PhysioIpdSurgeonAlert,
  type PhysioReferral,
  type PhysioSession,
  type ProgressStatus,
} from "@/lib/physio-api";
import { ProtocolPhaseTracker } from "./ProtocolPhaseTracker";

const MAX_SESSION_PREVIEW = 3;

export interface IpdPhysioPanelProps {
  admissionId: number;
  patientId: number;
  patientName?: string;
  onRequestReferral?: () => void;
}

function urgencyBadge(urgency: PhysioIpdSurgeonAlert["urgency"]) {
  switch (urgency) {
    case "critical":
      return "border-red-300 bg-red-50 text-red-700";
    case "high":
      return "border-amber-300 bg-amber-50 text-amber-700";
    case "medium":
      return "border-yellow-300 bg-yellow-50 text-yellow-700";
    default:
      return "border-slate-300 bg-slate-50 text-slate-700";
  }
}

function progressBadgeStyles(status: ProgressStatus | null | undefined) {
  switch (status) {
    case "on_track":
      return "border-emerald-300 bg-emerald-50 text-emerald-700";
    case "ahead":
      return "border-blue-300 bg-blue-50 text-blue-700";
    case "behind":
      return "border-amber-300 bg-amber-50 text-amber-700";
    case "plateau":
      return "border-slate-300 bg-slate-50 text-slate-700";
    case "deteriorating":
      return "border-red-300 bg-red-50 text-red-700";
    default:
      return "border-muted bg-muted/30 text-muted-foreground";
  }
}

function formatProgressLabel(status: ProgressStatus | null | undefined): string {
  if (!status) return "No progress data";
  return status.replace(/_/g, " ");
}

function referralStatusStyles(status: PhysioReferral["referralStatus"]) {
  switch (status) {
    case "accepted":
    case "in_progress":
      return "border-emerald-300 bg-emerald-50 text-emerald-700";
    case "pending":
      return "border-amber-300 bg-amber-50 text-amber-700";
    case "discharged":
      return "border-blue-300 bg-blue-50 text-blue-700";
    case "cancelled":
      return "border-red-300 bg-red-50 text-red-700";
    default:
      return "border-slate-300 bg-slate-50 text-slate-700";
  }
}

export function IpdPhysioPanel({
  admissionId,
  patientId,
  patientName,
  onRequestReferral,
}: IpdPhysioPanelProps) {
  void patientName;
  const { toast } = useToast();
  const { hasRole } = useAuth();
  const canAcknowledge = hasRole("doctor", "medical_director");
  const [data, setData] = useState<PhysioIpdOrderDetail | null>(null);
  const [ackingId, setAckingId] = useState<number | null>(null);
  const [referral, setReferral] = useState<PhysioReferral | null>(null);
  const [episode, setEpisode] = useState<PhysioEpisode | null>(null);
  const [sessions, setSessions] = useState<PhysioSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedSession, setExpandedSession] = useState<number | null>(null);

  const reload = async () => {
    setLoading(true);
    setError(null);
    setExpandedSession(null);
    try {
      const result = await physioApi.getIpdOrderByAdmission(admissionId);
      setData(result);
      // Look up the active referral + episode + recent sessions for the
      // panel summary. All three are best-effort: a missing referral or
      // episode just means "not yet linked" — the panel still renders.
      const orderRef = result?.order?.physioReferralId ?? null;
      const [refRes, epRes] = await Promise.allSettled([
        orderRef
          ? physioApi.getReferral(orderRef)
          : Promise.resolve(null as PhysioReferral | null),
        physioApi.episodesForPatient(patientId),
      ]);
      const ref = refRes.status === "fulfilled" ? refRes.value : null;
      setReferral(ref);
      const episodes = epRes.status === "fulfilled" && epRes.value ? epRes.value.episodes : [];
      const matchEp =
        episodes.find((e) => e.ipdAdmissionId === admissionId) ??
        (ref ? episodes.find((e) => e.referralId === ref.id) ?? null : null);
      setEpisode(matchEp ?? null);
      if (matchEp) {
        try {
          const ses = await physioApi.listSessions(matchEp.id);
          const sorted = [...(ses.sessions ?? [])].sort((a, b) => {
            const da = a.sessionDate ? new Date(a.sessionDate).getTime() : 0;
            const db = b.sessionDate ? new Date(b.sessionDate).getTime() : 0;
            return db - da;
          });
          setSessions(sorted);
        } catch {
          setSessions([]);
        }
      } else {
        setSessions([]);
      }
    } catch (e) {
      const msg = (e as Error).message ?? "Failed to load physiotherapy data.";
      setError(msg);
      toast({
        title: "Could not load physiotherapy",
        description: msg,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (Number.isFinite(admissionId)) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admissionId, patientId]);

  const acknowledgeAlert = async (alertId: number) => {
    if (!data?.order) return;
    setAckingId(alertId);
    try {
      await physioApi.acknowledgeIpdOrderAlert(data.order.id, alertId);
      toast({ title: "Alert acknowledged" });
      await reload();
    } catch (e) {
      toast({
        title: "Could not acknowledge alert",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setAckingId(null);
    }
  };

  const order = data?.order ?? null;
  const phases = data?.phases ?? [];
  const alerts = data?.alerts ?? [];
  const openAlerts = useMemo(() => alerts.filter((a) => !a.acknowledgedAt), [alerts]);
  const aiAlerts = useMemo(() => alerts.filter((a) => a.aiGenerated), [alerts]);

  const currentPhase = useMemo(
    () => phases.find((p) => p.phaseNumber === order?.currentPhaseNumber) ?? null,
    [phases, order?.currentPhaseNumber],
  );

  const latestPainScore = useMemo(() => {
    for (const s of sessions) {
      if (typeof s.painScore === "number") return { value: s.painScore, date: s.sessionDate };
    }
    return null;
  }, [sessions]);

  const recentSessions = sessions.slice(0, MAX_SESSION_PREVIEW);

  if (loading) {
    return (
      <Card data-testid="ipd-physio-panel-loading">
        <CardContent className="flex items-center justify-center py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading physiotherapy…
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card data-testid="ipd-physio-panel-error">
        <CardContent className="flex flex-col items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <AlertTriangle className="h-5 w-5 text-amber-600" />
          <p>{error}</p>
          <Button variant="outline" size="sm" onClick={reload}>
            <RefreshCw className="h-4 w-4 mr-1" /> Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!order) {
    return (
      <Card data-testid="ipd-physio-panel-empty">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-600" /> Physiotherapy
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            No physiotherapy referral or rehab order on file for this admission.
          </p>
          {onRequestReferral && (
            <Button size="sm" onClick={onRequestReferral} data-testid="button-create-referral">
              <Activity className="h-4 w-4 mr-1" /> Refer to Physiotherapy
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4" data-testid="ipd-physio-panel">
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-600" /> Physiotherapy
            </CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-[10px] capitalize">
                {order.orderStatus}
              </Badge>
              <Button asChild size="sm" variant="outline">
                <Link href={`/physio/ipd-orders?orderId=${order.id}`} data-testid="link-open-ipd-order">
                  Open <ArrowUpRight className="h-3 w-3 ml-1" />
                </Link>
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <Field label="Surgery" value={order.surgeryType ?? "—"} />
            <Field label="Surgery date" value={order.surgeryDate ? format(new Date(order.surgeryDate), "MMM d, yyyy") : "—"} />
            <Field label="POD" value={order.postOpDay != null ? `Day ${order.postOpDay}` : "—"} />
            <Field label="Weight bearing" value={order.weightBearingStatus ?? "—"} />
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <SummaryTile
              label="Referral"
              testId="summary-referral"
              icon={<ClipboardList className="h-3.5 w-3.5 text-emerald-600" />}
            >
              {referral ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className={`text-[10px] capitalize ${referralStatusStyles(referral.referralStatus)}`}>
                    {referral.referralStatus.replace(/_/g, " ")}
                  </Badge>
                  {referral.referralNumber && (
                    <span className="text-[11px] text-muted-foreground">#{referral.referralNumber}</span>
                  )}
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">No active referral linked</span>
              )}
            </SummaryTile>

            <SummaryTile
              label="Assigned physio"
              testId="summary-physio"
              icon={<User className="h-3.5 w-3.5 text-emerald-600" />}
            >
              {referral?.assignedPhysioId ? (
                <span className="text-xs font-medium">Physio #{referral.assignedPhysioId}</span>
              ) : episode?.primaryPhysioId ? (
                <span className="text-xs font-medium">Physio #{episode.primaryPhysioId}</span>
              ) : (
                <span className="text-xs text-muted-foreground">Awaiting assignment</span>
              )}
            </SummaryTile>

            <SummaryTile
              label="Latest pain score"
              testId="summary-pain"
              icon={<HeartPulse className="h-3.5 w-3.5 text-rose-500" />}
            >
              {latestPainScore ? (
                <div className="flex items-baseline gap-1">
                  <span className="text-base font-semibold">{latestPainScore.value}</span>
                  <span className="text-[10px] text-muted-foreground">/10</span>
                  {latestPainScore.date && (
                    <span className="ml-1 text-[10px] text-muted-foreground">
                      · {format(new Date(latestPainScore.date), "MMM d")}
                    </span>
                  )}
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">No score recorded</span>
              )}
            </SummaryTile>
          </div>

          {episode && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 px-3 py-2 text-xs">
              <span className="text-muted-foreground">Progress:</span>
              <Badge
                variant="outline"
                className={`text-[10px] capitalize ${progressBadgeStyles(episode.progressStatus)}`}
                data-testid="badge-progress-status"
              >
                {formatProgressLabel(episode.progressStatus)}
              </Badge>
              <span className="text-muted-foreground">
                · {episode.sessionsCompleted} done
                {episode.totalSessionsPlanned ? ` / ${episode.totalSessionsPlanned} planned` : ""}
              </span>
              {episode.episodeNumber && (
                <span className="ml-auto text-muted-foreground">Episode {episode.episodeNumber}</span>
              )}
            </div>
          )}

          <ProtocolPhaseTracker
            phases={phases}
            currentPhase={order.currentPhaseNumber}
            pendingPhase={order.pendingPhaseNumber}
            postOpDay={order.postOpDay ?? undefined}
          />

          {currentPhase?.precautions && (
            <div className="rounded-md bg-muted/30 p-3 text-xs">
              <div className="font-medium mb-1">
                {currentPhase.phaseName ?? `Phase ${currentPhase.phaseNumber}`}
              </div>
              <p className="text-muted-foreground">
                <span className="font-medium text-foreground">Precautions:</span>{" "}
                {currentPhase.precautions}
              </p>
            </div>
          )}

          {(order.surgeonPrecautions || order.painManagementNotes || order.dressingPrecautions) && (
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              {order.surgeonPrecautions && (
                <NotesBlock label="Surgeon precautions" value={order.surgeonPrecautions} />
              )}
              {order.dressingPrecautions && (
                <NotesBlock label="Dressing precautions" value={order.dressingPrecautions} />
              )}
              {order.painManagementNotes && (
                <NotesBlock label="Pain management" value={order.painManagementNotes} />
              )}
              {order.dvtProphylaxisStatus && (
                <NotesBlock label="DVT prophylaxis" value={order.dvtProphylaxisStatus} />
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <ClipboardList className="h-4 w-4 text-emerald-600" /> Recent session notes
            <Badge variant="outline" className="ml-1 text-[10px]">
              {recentSessions.length}
              {sessions.length > MAX_SESSION_PREVIEW ? ` of ${sessions.length}` : ""}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {recentSessions.length === 0 ? (
            <p className="text-xs text-muted-foreground">No session notes recorded yet.</p>
          ) : (
            <ul className="space-y-2" data-testid="recent-sessions">
              {recentSessions.map((s) => {
                const expanded = expandedSession === s.id;
                return (
                  <li
                    key={s.id}
                    className="rounded-md border bg-card text-xs"
                    data-testid={`session-${s.id}`}
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedSession(expanded ? null : s.id)}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/30"
                    >
                      {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                      )}
                      <span className="font-medium">
                        {s.sessionDate ? format(new Date(s.sessionDate), "MMM d, yyyy") : "Undated"}
                      </span>
                      {s.sessionNumber != null && (
                        <span className="text-muted-foreground">· #{s.sessionNumber}</span>
                      )}
                      <Badge variant="outline" className="ml-1 text-[10px] capitalize">
                        {s.attendanceStatus.replace(/_/g, " ")}
                      </Badge>
                      {typeof s.painScore === "number" && (
                        <span className="ml-auto inline-flex items-center gap-1 text-muted-foreground">
                          <HeartPulse className="h-3 w-3 text-rose-500" /> {s.painScore}/10
                        </span>
                      )}
                    </button>
                    {expanded && (
                      <div className="space-y-2 border-t bg-muted/10 px-3 py-2">
                        {s.subjectiveNotes && (
                          <NotesBlock label="Subjective" value={s.subjectiveNotes} />
                        )}
                        {s.responseToTreatment && (
                          <NotesBlock label="Response" value={s.responseToTreatment} />
                        )}
                        {s.assessmentNotes && (
                          <NotesBlock label="Assessment" value={s.assessmentNotes} />
                        )}
                        {!s.subjectiveNotes && !s.responseToTreatment && !s.assessmentNotes && (
                          <p className="text-xs text-muted-foreground">No notes captured.</p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" /> Surgeon alerts
            <Badge variant="outline" className="ml-1 text-[10px]">{alerts.length}</Badge>
            {openAlerts.length > 0 && (
              <Badge variant="outline" className="text-[10px] border-red-300 bg-red-50 text-red-700">
                {openAlerts.length} open
              </Badge>
            )}
            {aiAlerts.length > 0 && (
              <Badge
                variant="outline"
                className="text-[10px] border-indigo-300 bg-indigo-50 text-indigo-700 inline-flex items-center gap-1"
              >
                <Sparkles className="h-3 w-3" /> {aiAlerts.length} AI
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {alerts.length === 0 ? (
            <p className="text-xs text-muted-foreground">No surgeon alerts raised.</p>
          ) : (
            <ul className="space-y-2">
              {alerts.slice(0, 5).map((a) => (
                <li
                  key={a.id}
                  className="rounded-md border bg-card p-2 text-xs"
                  data-testid={`ipd-alert-${a.id}`}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <Badge variant="outline" className={`text-[10px] capitalize ${urgencyBadge(a.urgency)}`}>
                      {a.urgency}
                    </Badge>
                    <span className="text-muted-foreground">
                      {format(new Date(a.createdAt), "MMM d, h:mm a")}
                    </span>
                    {a.aiGenerated && (
                      <Badge variant="outline" className="text-[10px] border-indigo-300 bg-indigo-50 text-indigo-700 inline-flex items-center gap-1">
                        <Sparkles className="h-3 w-3" /> AI
                      </Badge>
                    )}
                    {a.acknowledgedAt && (
                      <Badge variant="outline" className="text-[10px] border-emerald-300 bg-emerald-50 text-emerald-700">
                        Acknowledged
                      </Badge>
                    )}
                    {!a.acknowledgedAt && canAcknowledge && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-auto h-6 px-2 text-[10px]"
                        onClick={() => acknowledgeAlert(a.id)}
                        disabled={ackingId === a.id}
                        data-testid={`button-ack-alert-${a.id}`}
                      >
                        {ackingId === a.id ? (
                          <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3 mr-1" />
                        )}
                        Acknowledge
                      </Button>
                    )}
                  </div>
                  {a.concern && (
                    <div className="font-medium text-foreground">{a.concern}</div>
                  )}
                  {a.message && (
                    <p className="text-muted-foreground mt-0.5 line-clamp-3">{a.message}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="font-medium text-foreground truncate">{value}</div>
    </div>
  );
}

function SummaryTile({
  label,
  icon,
  children,
  testId,
}: {
  label: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="rounded-md border bg-card p-2.5" data-testid={testId}>
      <div className="mb-1 flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-muted-foreground">
        {icon}
        {label}
      </div>
      <div>{children}</div>
    </div>
  );
}

function NotesBlock({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border bg-card p-2">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-foreground whitespace-pre-wrap">{value}</div>
    </div>
  );
}
