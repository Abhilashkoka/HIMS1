/**
 * PatientProgressView — Task #1009.
 *
 * Public, token-gated companion to PatientHepPortal. Mounted at
 *   /physio/portal/progress/:token
 *
 * Surfaces the patient's own progress without exposing PHI from
 * other patients in the same episode (the token only authorizes the
 * single HEP, and from there we resolve the parent episode).
 *
 * Sections:
 *  - Episode summary chips (sessions completed / planned, no-shows)
 *  - 14-day HEP adherence strip
 *  - Outcome score trend list (NPRS, KOOS, etc.) with sparklines
 *  - Session attendance history (last 20)
 */
import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";
import { Activity, BarChart3, CalendarClock } from "lucide-react";
import {
  physioPortalGet,
  type PhysioPortalHepResponse,
  type PhysioPortalProgressResponse,
  type PhysioPortalAppointmentsResponse,
  type PortalApiError,
} from "@/lib/physio-portal-api";
import { HepComplianceBar } from "./components/HepComplianceBar";
import { Badge } from "@/components/ui/badge";
import { InstallPrompt } from "@/components/InstallPrompt";

export default function PatientProgressView() {
  const params = useParams<{ token: string }>();
  const [hep, setHep] = useState<PhysioPortalHepResponse | null>(null);
  const [progress, setProgress] = useState<PhysioPortalProgressResponse | null>(null);
  const [appts, setAppts] = useState<PhysioPortalAppointmentsResponse | null>(null);
  const [err, setErr] = useState<PortalApiError | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([
      physioPortalGet<PhysioPortalHepResponse>(`api/physio/public/hep/${params.token}`),
      physioPortalGet<PhysioPortalProgressResponse>(`api/physio/public/progress/${params.token}`),
      physioPortalGet<PhysioPortalAppointmentsResponse>(`api/physio/public/appointments/${params.token}`).catch(
        () => ({ appointments: [] }) as PhysioPortalAppointmentsResponse,
      ),
    ])
      .then(([h, p, a]) => {
        if (cancelled) return;
        setHep(h);
        setProgress(p);
        setAppts(a);
      })
      .catch((e: PortalApiError) => {
        if (!cancelled) setErr(e);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [params.token]);

  if (loading) {
    return (
      <Shell>
        <div className="flex justify-center py-10" aria-busy="true" data-testid="progress-loading">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" />
        </div>
      </Shell>
    );
  }

  if (err || !hep || !progress) {
    return (
      <Shell>
        <div
          className="rounded-md border bg-rose-50 border-rose-200 p-4 text-sm text-rose-900"
          data-testid="progress-error"
        >
          <h2 className="font-medium mb-1">This link doesn't seem to work.</h2>
          <p>The link may have expired. Please ask your physio for a new one.</p>
        </div>
      </Shell>
    );
  }

  const ep = progress.episode;
  const remaining =
    ep && ep.totalSessionsPlanned != null
      ? Math.max(0, ep.totalSessionsPlanned - ep.sessionsCompleted)
      : null;

  // group outcome scores by score name for compact trend lists
  const outcomesByScore = new Map<string, typeof progress.outcomes>();
  for (const o of progress.outcomes) {
    const list = outcomesByScore.get(o.scoreName) ?? [];
    list.push(o);
    outcomesByScore.set(o.scoreName, list);
  }

  return (
    <Shell>
      <header className="mb-4">
        <div className="flex items-center gap-2 mb-1">
          <BarChart3 className="h-5 w-5 text-emerald-600" />
          <h1 className="text-xl font-semibold flex-1" data-testid="progress-title">
            Your progress
          </h1>
          <InstallPrompt label="Install" />
        </div>
        {hep.patient && (
          <p className="text-sm text-muted-foreground" data-testid="progress-patient">
            For {hep.patient.firstName}
          </p>
        )}
      </header>

      {ep && (
        <section className="rounded-md border bg-card p-4 mb-4" data-testid="progress-episode">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <Stat
              label="Sessions done"
              value={String(ep.sessionsCompleted)}
              testId="stat-sessions-done"
            />
            <Stat
              label="Planned"
              value={ep.totalSessionsPlanned != null ? String(ep.totalSessionsPlanned) : "—"}
              testId="stat-sessions-planned"
            />
            <Stat
              label="Remaining"
              value={remaining != null ? String(remaining) : "—"}
              testId="stat-sessions-remaining"
            />
            <Stat
              label="Missed"
              value={String(ep.sessionsCancelled + ep.sessionsNoShow)}
              testId="stat-sessions-missed"
            />
          </div>
          {ep.startDate && (
            <p className="text-xs text-muted-foreground mt-2">
              Started {ep.startDate}
              {ep.episodeNumber ? ` • Episode ${ep.episodeNumber}` : ""}
            </p>
          )}
        </section>
      )}

      <section className="rounded-md border bg-card p-4 mb-4">
        <div className="flex items-center gap-2 mb-2">
          <Activity className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-medium">Home exercise streak</h2>
        </div>
        <HepComplianceBar
          logs={hep.recentLogs}
          days={14}
          size="sm"
          testId="progress-compliance"
        />
      </section>

      <section className="rounded-md border bg-card p-4 mb-4" data-testid="progress-outcomes">
        <h2 className="text-sm font-medium mb-2">Outcome scores</h2>
        {outcomesByScore.size === 0 ? (
          <p className="text-sm text-muted-foreground">
            No outcome scores recorded yet. Your physio will add these at key milestones.
          </p>
        ) : (
          <div className="space-y-3">
            {Array.from(outcomesByScore.entries()).map(([name, list]) => {
              const sorted = list
                .slice()
                .sort((a, b) => a.scoreDate.localeCompare(b.scoreDate));
              const first = sorted[0];
              const last = sorted[sorted.length - 1];
              const series = sorted.map((s) => Number(s.percentageScore ?? s.rawScore ?? 0));
              return (
                <div
                  key={name}
                  className="flex items-center justify-between gap-3"
                  data-testid={`progress-outcome-${name}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium uppercase">{name}</div>
                    <div className="text-xs text-muted-foreground">
                      {first.scoreDate}
                      {sorted.length > 1 ? ` → ${last.scoreDate}` : ""} ·{" "}
                      {sorted.length} reading{sorted.length === 1 ? "" : "s"}
                    </div>
                  </div>
                  <Sparkline values={series} />
                  <div className="text-right">
                    <div className="text-sm font-semibold">
                      {last.percentageScore ?? last.rawScore ?? "—"}
                      {last.percentageScore ? "%" : ""}
                    </div>
                    {last.measurementPoint && (
                      <Badge variant="outline" className="text-[10px]">
                        {last.measurementPoint.replace(/_/g, " ")}
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {appts && appts.appointments.length > 0 && (
        <section
          className="rounded-md border bg-card p-4 mb-4"
          data-testid="progress-appointments"
        >
          <h2 className="text-sm font-medium mb-2">Upcoming visits</h2>
          <ul className="space-y-1 text-sm">
            {appts.appointments.map((a) => (
              <li key={a.id} className="flex items-center gap-3">
                <span className="font-medium">{a.sessionDate ?? "TBD"}</span>
                <span className="text-muted-foreground">{a.sessionTime ?? ""}</span>
                {a.attendanceStatus && (
                  <Badge variant="outline" className="capitalize">
                    {a.attendanceStatus.replace(/_/g, " ")}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {progress.sessions.length > 0 && (
        <section className="rounded-md border bg-card p-4" data-testid="progress-sessions">
          <h2 className="text-sm font-medium mb-2">Recent visits</h2>
          <ul className="space-y-1 text-sm">
            {progress.sessions.slice(0, 10).map((s) => (
              <li key={s.id} className="flex items-center gap-3">
                <span className="w-12 text-muted-foreground">#{s.sessionNumber ?? "—"}</span>
                <span className="font-medium">{s.sessionDate ?? "—"}</span>
                {s.attendanceStatus && (
                  <Badge
                    variant="outline"
                    className="capitalize"
                    data-attendance={s.attendanceStatus}
                  >
                    {s.attendanceStatus.replace(/_/g, " ")}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex items-center justify-center mt-4">
        <Link
          href={`/physio/portal/appointments/${params.token}`}
          className="text-sm text-emerald-700 inline-flex items-center gap-1 hover:underline"
          data-testid="link-portal-appointments"
        >
          <CalendarClock className="h-4 w-4" />
          See and confirm your appointments
        </Link>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 p-4">
      <div className="max-w-2xl mx-auto" data-testid="page-physio-patient-progress">
        {children}
      </div>
    </div>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div data-testid={testId}>
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}

function Sparkline({ values }: { values: number[] }) {
  if (values.length === 0) return null;
  const w = 80;
  const h = 24;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const step = values.length > 1 ? w / (values.length - 1) : w;
  const points = values
    .map((v, i) => {
      const x = i * step;
      const y = h - ((v - min) / range) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width={w} height={h} aria-hidden className="text-emerald-600">
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
