/**
 * PatientAppointmentsView — Task #1081.
 *
 * Public, token-gated page rendered at
 *   /physio/portal/appointments/:token
 *
 * Lets a physio patient see their upcoming and recent past sessions
 * without having to log in. The token here is the same one used by
 * `PatientHepPortal` / `PatientProgressView`; the API resolves it to
 * a HEP, then shows every appointment for the HEP's patient.
 *
 * Patient actions:
 *  - "I'll be there" — confirms attendance. The server stamps
 *    `patient_confirmed_at` and immediately recomputes the no-show
 *    risk score, so coordinators see the lower number without
 *    waiting for the J2 cron sweep.
 *  - "Ask to reschedule" — sends an in-app notification to the
 *    coordinator queue (`physio_reschedule_requested`) along with an
 *    optional reason. We deliberately do NOT auto-cancel; staff still
 *    own the calendar.
 *
 * Out of scope per task: in-portal slot picking. Patients submit a
 * request and a human coordinator follows up on the new slot.
 */
import { useEffect, useMemo, useState } from "react";
import { useParams } from "wouter";
import { CalendarCheck, CalendarClock, Check, Clock, History } from "lucide-react";
import {
  physioPortalGet,
  physioPortalPost,
  type PhysioPortalAppointmentActionResponse,
  type PhysioPortalMyAppointment,
  type PhysioPortalMyAppointmentsResponse,
  type PortalApiError,
} from "@/lib/physio-portal-api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { InstallPrompt } from "@/components/InstallPrompt";

type ActionState =
  | { kind: "idle" }
  | { kind: "confirming"; apptId: number }
  | { kind: "rescheduling"; apptId: number }
  | { kind: "submitting"; apptId: number; mode: "confirm" | "reschedule" };

export default function PatientAppointmentsView() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<PhysioPortalMyAppointmentsResponse | null>(null);
  const [err, setErr] = useState<PortalApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<ActionState>({ kind: "idle" });
  const [reason, setReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    physioPortalGet<PhysioPortalMyAppointmentsResponse>(
      `api/physio/public/my-appointments/${params.token}`,
    )
      .then((d) => {
        if (!cancelled) setData(d);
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

  const apply = (updated: PhysioPortalMyAppointment) => {
    setData((prev) => {
      if (!prev) return prev;
      const swap = (list: PhysioPortalMyAppointment[]) =>
        list.map((a) => (a.id === updated.id ? { ...a, ...updated } : a));
      return { ...prev, upcoming: swap(prev.upcoming), past: swap(prev.past) };
    });
  };

  const submitConfirm = async (apptId: number) => {
    setAction({ kind: "submitting", apptId, mode: "confirm" });
    setActionError(null);
    try {
      const r = await physioPortalPost<PhysioPortalAppointmentActionResponse>(
        `api/physio/public/my-appointments/${params.token}/${apptId}/confirm`,
        {},
      );
      apply(r.appointment);
      setAction({ kind: "idle" });
    } catch (e) {
      const er = e as PortalApiError;
      setActionError(er?.message ?? `Could not confirm (${er?.code ?? "ERROR"})`);
      setAction({ kind: "idle" });
    }
  };

  const submitReschedule = async (apptId: number) => {
    setAction({ kind: "submitting", apptId, mode: "reschedule" });
    setActionError(null);
    try {
      const r = await physioPortalPost<PhysioPortalAppointmentActionResponse>(
        `api/physio/public/my-appointments/${params.token}/${apptId}/reschedule`,
        { reason: reason.trim() || undefined },
      );
      apply(r.appointment);
      setReason("");
      setAction({ kind: "idle" });
    } catch (e) {
      const er = e as PortalApiError;
      setActionError(er?.message ?? `Could not send request (${er?.code ?? "ERROR"})`);
      setAction({ kind: "idle" });
    }
  };

  if (loading) {
    return (
      <Shell>
        <div
          className="flex justify-center py-10"
          aria-busy="true"
          data-testid="appts-loading"
        >
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" />
        </div>
      </Shell>
    );
  }

  if (err || !data) {
    return (
      <Shell>
        <div
          className="rounded-md border bg-rose-50 border-rose-200 p-4 text-sm text-rose-900"
          data-testid="appts-error"
        >
          <h2 className="font-medium mb-1">This link doesn't seem to work.</h2>
          <p>The link may have expired. Please ask your physio for a new one.</p>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <header className="mb-4">
        <div className="flex items-center gap-2 mb-1">
          <CalendarClock className="h-5 w-5 text-emerald-600" />
          <h1 className="text-xl font-semibold flex-1" data-testid="appts-title">
            Your physio appointments
          </h1>
          <InstallPrompt label="Install" />
        </div>
        <p className="text-sm text-muted-foreground">
          Confirm you'll be there, or ask the clinic to find a new slot.
        </p>
      </header>

      <section
        className="rounded-md border bg-card p-4 mb-4"
        data-testid="appts-upcoming-section"
      >
        <div className="flex items-center gap-2 mb-3">
          <CalendarCheck className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-medium">Coming up</h2>
        </div>
        {data.upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="appts-upcoming-empty">
            You don't have any upcoming sessions on the calendar. Your physio will book
            the next one when you're due.
          </p>
        ) : (
          <ul className="space-y-3" data-testid="appts-upcoming-list">
            {data.upcoming.map((a) => (
              <AppointmentRow
                key={a.id}
                appt={a}
                upcoming
                onStartConfirm={() => {
                  setActionError(null);
                  setAction({ kind: "confirming", apptId: a.id });
                }}
                onStartReschedule={() => {
                  setActionError(null);
                  setReason("");
                  setAction({ kind: "rescheduling", apptId: a.id });
                }}
              />
            ))}
          </ul>
        )}
      </section>

      {action.kind === "confirming" && (
        <ConfirmCard
          appt={data.upcoming.find((x) => x.id === action.apptId)}
          onCancel={() => setAction({ kind: "idle" })}
          onSubmit={() => void submitConfirm(action.apptId)}
        />
      )}
      {action.kind === "rescheduling" && (
        <RescheduleCard
          appt={data.upcoming.find((x) => x.id === action.apptId)}
          reason={reason}
          onReason={setReason}
          onCancel={() => setAction({ kind: "idle" })}
          onSubmit={() => void submitReschedule(action.apptId)}
        />
      )}
      {action.kind === "submitting" && (
        <div
          className="rounded-md border bg-card p-3 mb-4 text-sm flex items-center gap-2"
          data-testid="appts-action-submitting"
        >
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" />
          {action.mode === "confirm" ? "Confirming…" : "Sending request…"}
        </div>
      )}
      {actionError && (
        <div
          className="rounded-md border bg-rose-50 border-rose-200 p-3 mb-4 text-sm text-rose-900"
          data-testid="appts-action-error"
        >
          {actionError}
        </div>
      )}

      <section className="rounded-md border bg-card p-4" data-testid="appts-past-section">
        <div className="flex items-center gap-2 mb-3">
          <History className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-medium">Recent visits</h2>
        </div>
        {data.past.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="appts-past-empty">
            Your past sessions will show up here once you've started care.
          </p>
        ) : (
          <ul className="space-y-2 text-sm" data-testid="appts-past-list">
            {data.past.map((a) => (
              <AppointmentRow key={a.id} appt={a} upcoming={false} />
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-muted-foreground text-center mt-4">
        This page is private to you. Don't share the link with others.
      </p>
    </Shell>
  );
}

function AppointmentRow({
  appt,
  upcoming,
  onStartConfirm,
  onStartReschedule,
}: {
  appt: PhysioPortalMyAppointment;
  upcoming: boolean;
  onStartConfirm?: () => void;
  onStartReschedule?: () => void;
}) {
  const tone = statusTone(appt);
  return (
    <li
      className="rounded-md border p-3"
      data-testid={`appt-${appt.id}`}
      data-status={appt.appointmentStatus ?? ""}
    >
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="min-w-0">
          <div className="font-medium text-sm flex items-center gap-2 flex-wrap">
            <span data-testid={`appt-${appt.id}-date`}>{formatDate(appt.appointmentDate)}</span>
            {appt.startTime && (
              <span className="text-muted-foreground inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {formatTime(appt.startTime)}
              </span>
            )}
          </div>
          <div className="text-xs text-muted-foreground mt-0.5 capitalize">
            {(appt.appointmentType ?? "session").replace(/_/g, " ")}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {tone && (
            <Badge variant={tone.variant} className={tone.className} data-testid={`appt-${appt.id}-status`}>
              {tone.label}
            </Badge>
          )}
        </div>
      </div>
      {upcoming && appt.appointmentStatus === "scheduled" && (
        <div className="flex items-center gap-2 flex-wrap mt-3">
          {appt.patientConfirmedAt ? (
            <span
              className="text-xs text-emerald-700 inline-flex items-center gap-1"
              data-testid={`appt-${appt.id}-confirmed`}
            >
              <Check className="h-3 w-3" /> You confirmed
            </span>
          ) : (
            <Button
              size="sm"
              onClick={onStartConfirm}
              data-testid={`button-confirm-${appt.id}`}
            >
              I'll be there
            </Button>
          )}
          {appt.rescheduleRequestedAt ? (
            <span
              className="text-xs text-amber-800 inline-flex items-center gap-1"
              data-testid={`appt-${appt.id}-reschedule-pending`}
            >
              Reschedule requested — clinic will call you
            </span>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={onStartReschedule}
              data-testid={`button-reschedule-${appt.id}`}
            >
              Ask to reschedule
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function ConfirmCard({
  appt,
  onCancel,
  onSubmit,
}: {
  appt: PhysioPortalMyAppointment | undefined;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  if (!appt) return null;
  return (
    <div
      className="rounded-md border bg-emerald-50 border-emerald-200 p-4 mb-4"
      data-testid="appts-confirm-card"
    >
      <h3 className="text-sm font-medium mb-1">Confirm your session</h3>
      <p className="text-sm text-emerald-900 mb-3">
        Confirming {formatDate(appt.appointmentDate)} at {formatTime(appt.startTime)} —
        thanks, your physio will know you're coming.
      </p>
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel} data-testid="button-confirm-cancel">
          Not now
        </Button>
        <Button size="sm" onClick={onSubmit} data-testid="button-confirm-submit">
          Yes, I'll be there
        </Button>
      </div>
    </div>
  );
}

function RescheduleCard({
  appt,
  reason,
  onReason,
  onCancel,
  onSubmit,
}: {
  appt: PhysioPortalMyAppointment | undefined;
  reason: string;
  onReason: (s: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  if (!appt) return null;
  return (
    <div
      className="rounded-md border bg-amber-50 border-amber-200 p-4 mb-4"
      data-testid="appts-reschedule-card"
    >
      <h3 className="text-sm font-medium mb-1">Ask to reschedule</h3>
      <p className="text-sm text-amber-900 mb-3">
        We'll let the clinic know {formatDate(appt.appointmentDate)} at{" "}
        {formatTime(appt.startTime)} doesn't work, and a coordinator will reach out
        with a new slot.
      </p>
      <Label className="text-xs">Anything we should know? (optional)</Label>
      <Textarea
        rows={2}
        value={reason}
        onChange={(e) => onReason(e.target.value)}
        placeholder="Travelling that morning, can't make it"
        data-testid="appts-reschedule-reason"
      />
      <div className="flex items-center justify-end gap-2 mt-3">
        <Button
          size="sm"
          variant="ghost"
          onClick={onCancel}
          data-testid="button-reschedule-cancel"
        >
          Never mind
        </Button>
        <Button size="sm" onClick={onSubmit} data-testid="button-reschedule-submit">
          Send request
        </Button>
      </div>
    </div>
  );
}

function statusTone(a: PhysioPortalMyAppointment):
  | { variant: "default" | "outline" | "secondary" | "destructive"; className?: string; label: string }
  | null {
  const s = a.appointmentStatus ?? "";
  if (s === "completed") return { variant: "outline", className: "text-emerald-700 border-emerald-300", label: "Done" };
  if (s === "cancelled") return { variant: "outline", className: "text-rose-700 border-rose-300", label: "Cancelled" };
  if (s === "no_show") return { variant: "outline", className: "text-rose-700 border-rose-300", label: "No-show" };
  if (s === "scheduled") {
    if (a.patientConfirmedAt) {
      return { variant: "outline", className: "text-emerald-700 border-emerald-300", label: "Confirmed" };
    }
    if (a.rescheduleRequestedAt) {
      return { variant: "outline", className: "text-amber-800 border-amber-300", label: "Reschedule asked" };
    }
    return { variant: "outline", label: "Scheduled" };
  }
  return null;
}

function formatDate(d: string | null): string {
  if (!d) return "TBD";
  // Render as "Mon, 12 May 2026" without pulling in a date library.
  const dt = new Date(`${d}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatTime(t: string | null): string {
  if (!t) return "";
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return t;
  const h = Number(m[1]);
  const mm = m[2];
  const am = h < 12;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${am ? "AM" : "PM"}`;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 p-4">
      <div className="max-w-2xl mx-auto" data-testid="page-physio-patient-appointments">
        {children}
      </div>
    </div>
  );
}
