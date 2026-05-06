import { useState } from "react";
import { ChevronDown, ChevronRight, CheckCircle2, XCircle, Clock, AlertCircle } from "lucide-react";
import type { PhysioSession } from "@/lib/physio-api";
import { ProgressStatusBadge } from "./ProgressStatusBadge";

export interface SessionTimelineProps {
  sessions: PhysioSession[];
  onSessionClick?: (sessionId: number) => void;
  // Task #1223 — when a `physio_ai_soap_ready` inbox row is opened,
  // PhysioEpisodeDetail forwards the matching session id here so we
  // can ring the corresponding entry. Cleared by the parent after a
  // brief fade so the highlight is transient.
  highlightSessionId?: number | null;
}

function AttendanceBadge({ status }: { status: string }) {
  const styles: Record<string, { bg: string; icon: React.ReactNode }> = {
    present: { bg: "bg-emerald-100 text-emerald-700", icon: <CheckCircle2 className="h-3 w-3" /> },
    cancelled: { bg: "bg-amber-100 text-amber-700", icon: <XCircle className="h-3 w-3" /> },
    late_cancel: { bg: "bg-amber-100 text-amber-700", icon: <Clock className="h-3 w-3" /> },
    no_show: { bg: "bg-rose-100 text-rose-700", icon: <AlertCircle className="h-3 w-3" /> },
  };
  const s = styles[status] || styles.present;
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded ${s.bg}`}>
      {s.icon}
      {status.replace("_", " ")}
    </span>
  );
}

function TimelineEntry({
  session,
  isLast,
  onSessionClick,
  highlighted = false,
}: {
  session: PhysioSession;
  isLast: boolean;
  onSessionClick?: (id: number) => void;
  highlighted?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const isSigned = session.signedAt != null;

  return (
    <div
      className={
        "flex gap-3 rounded-md transition-colors " +
        (highlighted ? "ring-2 ring-amber-400 bg-amber-100/70 px-2 py-1" : "")
      }
      data-testid={`timeline-entry-${session.id}`}
      data-highlighted={highlighted ? "true" : undefined}
    >
      <div className="flex flex-col items-center">
        <div
          className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-medium border-2 ${
            isSigned
              ? "border-emerald-500 bg-emerald-50 text-emerald-700"
              : "border-slate-300 bg-card text-muted-foreground"
          }`}
        >
          {session.sessionNumber ?? "?"}
        </div>
        {!isLast && (
          <div className={`w-px flex-1 min-h-[24px] ${isSigned ? "bg-emerald-300" : "bg-border"}`} />
        )}
      </div>

      <div className="flex-1 pb-4">
        <button
          type="button"
          className="flex items-center gap-2 text-left w-full hover:bg-muted/50 rounded px-1 py-0.5 transition-colors"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <ChevronDown className="h-3 w-3 text-muted-foreground" /> : <ChevronRight className="h-3 w-3 text-muted-foreground" />}
          <span className="text-xs font-medium">{session.sessionDate ?? "—"}</span>
          <AttendanceBadge status={session.attendanceStatus} />
          {isSigned && (
            <span className="text-[10px] px-1 py-0.5 rounded bg-emerald-100 text-emerald-700">Signed</span>
          )}
          {!isSigned && (
            <span className="text-[10px] px-1 py-0.5 rounded bg-slate-100 text-slate-700">Draft</span>
          )}
          {session.progressStatus && <ProgressStatusBadge status={session.progressStatus} size="sm" />}
        </button>

        {expanded && (
          <div className="mt-2 ml-5 rounded border bg-card p-2.5 space-y-1.5 text-xs">
            {session.painScore != null && (
              <div><span className="text-muted-foreground">Pain:</span> {session.painScore}/10</div>
            )}
            {session.durationMinutes != null && (
              <div><span className="text-muted-foreground">Duration:</span> {session.durationMinutes} min</div>
            )}
            {session.hepCompliance && (
              <div><span className="text-muted-foreground">HEP:</span> {session.hepCompliance.replace("_", " ")}</div>
            )}
            {session.soapSubjective && (
              <div><span className="text-muted-foreground font-medium">S:</span> {session.soapSubjective}</div>
            )}
            {session.soapObjective && (
              <div><span className="text-muted-foreground font-medium">O:</span> {session.soapObjective}</div>
            )}
            {session.soapAssessment && (
              <div><span className="text-muted-foreground font-medium">A:</span> {session.soapAssessment}</div>
            )}
            {session.soapPlan && (
              <div><span className="text-muted-foreground font-medium">P:</span> {session.soapPlan}</div>
            )}
            {session.responseToTreatment && (
              <div><span className="text-muted-foreground">Response:</span> {session.responseToTreatment}</div>
            )}
            {session.adverseReaction && (
              <div className="text-amber-700">
                <AlertCircle className="h-3 w-3 inline mr-1" />
                Adverse reaction: {session.adverseReactionDetail || "Yes"}
              </div>
            )}
            {session.planNextSession && (
              <div><span className="text-muted-foreground">Next session plan:</span> {session.planNextSession}</div>
            )}
            {onSessionClick && (
              <button
                type="button"
                onClick={() => onSessionClick(session.id)}
                className="text-primary text-[10px] hover:underline mt-1"
              >
                Open full session note →
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function SessionTimeline({ sessions, onSessionClick, highlightSessionId = null }: SessionTimelineProps) {
  const sorted = [...sessions].sort((a, b) => {
    const dateA = a.sessionDate || "";
    const dateB = b.sessionDate || "";
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    return (a.sessionNumber ?? 0) - (b.sessionNumber ?? 0);
  });

  if (sorted.length === 0) {
    return (
      <div className="text-sm text-muted-foreground py-4 text-center" data-testid="session-timeline-empty">
        No sessions recorded yet.
      </div>
    );
  }

  return (
    <div className="py-2" data-testid="session-timeline">
      {sorted.map((s, idx) => (
        <TimelineEntry
          key={s.id}
          session={s}
          isLast={idx === sorted.length - 1}
          onSessionClick={onSessionClick}
          highlighted={highlightSessionId === s.id}
        />
      ))}
    </div>
  );
}
