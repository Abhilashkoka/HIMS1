/**
 * PatientHepPortal — Task #1009.
 *
 * Public, token-gated page rendered at
 *   /physio/portal/hep/:token
 *
 * The patient lands here from a WhatsApp/SMS link the therapist
 * generated in the HEP Builder. The route is unauthenticated; the
 * URL token is the only proof of access (server-side HMAC).
 *
 * The page lets the patient:
 *  - See their HEP exercises with image/video and dosage.
 *  - Tick off each exercise for "today" and submit a single
 *    compliance log (done / partial / not_done).
 *  - Record a 0–10 pain score and a free-text note.
 *  - See a 14-day adherence strip so they have a sense of streak.
 *
 * Out of scope per the task: full PWA install / offline cache,
 * push notifications, AI translation, video upload from camera.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "wouter";
import { Activity, CalendarClock, Send } from "lucide-react";
import {
  physioPortalGet,
  physioPortalPost,
  type PhysioPortalHepResponse,
  type PortalApiError,
} from "@/lib/physio-portal-api";
import type { PhysioHepComplianceLog } from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { ExerciseCard } from "./components/ExerciseCard";
import { HepComplianceBar } from "./components/HepComplianceBar";

export default function PatientHepPortal() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<PhysioPortalHepResponse | null>(null);
  const [err, setErr] = useState<PortalApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [done, setDone] = useState<Record<number, boolean>>({});
  const [pain, setPain] = useState<number>(2);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<PhysioHepComplianceLog | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    physioPortalGet<PhysioPortalHepResponse>(`api/physio/public/hep/${params.token}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        // pre-tick exercises completed in today's most recent log
        const today = new Date().toISOString().slice(0, 10);
        const todayLog = d.recentLogs.find((l) => l.logDate === today);
        if (todayLog && todayLog.exercisesCompleted && typeof todayLog.exercisesCompleted === "object") {
          const ec = todayLog.exercisesCompleted as Record<string, unknown>;
          const next: Record<number, boolean> = {};
          for (const ex of d.exercises) {
            if (ec[String(ex.id)] === true) next[ex.id] = true;
          }
          setDone(next);
        }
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

  const total = data?.exercises.length ?? 0;
  const completedCount = useMemo(() => Object.values(done).filter(Boolean).length, [done]);
  const overall = useMemo<"done" | "partial" | "not_done">(() => {
    if (total === 0) return "not_done";
    if (completedCount === total) return "done";
    if (completedCount === 0) return "not_done";
    return "partial";
  }, [completedCount, total]);

  const submit = async () => {
    if (!data) return;
    setSubmitting(true);
    try {
      const exercisesCompleted: Record<string, boolean | number> = { painScore: pain };
      for (const ex of data.exercises) exercisesCompleted[String(ex.id)] = !!done[ex.id];
      const log = await physioPortalPost<PhysioHepComplianceLog>(
        `api/physio/public/hep/${params.token}/log`,
        {
          overallCompliance: overall,
          exercisesCompleted,
          painScore: pain,
          patientNotes: notes || undefined,
        },
      );
      setSubmitted(log);
      setData((prev) => (prev ? { ...prev, recentLogs: [log, ...prev.recentLogs] } : prev));
    } catch (e) {
      const er = e as PortalApiError;
      alert(er?.message ?? `Could not log compliance (${er?.code ?? "ERROR"})`);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <Shell>
        <div
          className="flex justify-center py-10"
          data-testid="portal-loading"
          aria-busy="true"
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
          data-testid="portal-error"
        >
          <h2 className="font-medium mb-1">This link doesn't seem to work.</h2>
          <p>
            The link may have expired or been replaced. Please contact your physiotherapist
            to get a new one.
          </p>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <header className="mb-4">
        <div className="flex items-center gap-2 mb-1">
          <Activity className="h-5 w-5 text-emerald-600" />
          <h1 className="text-xl font-semibold" data-testid="portal-hep-title">
            {data.hep.hepName ?? "Your home exercises"}
          </h1>
        </div>
        {data.patient && (
          <p className="text-sm text-muted-foreground" data-testid="portal-hep-patient">
            For {data.patient.firstName}
          </p>
        )}
        <div className="text-xs text-muted-foreground mt-1 flex flex-wrap gap-x-4 gap-y-1">
          <span>Version {data.hep.hepVersion}</span>
          {data.hep.overallFrequency && <span>Frequency: {data.hep.overallFrequency}</span>}
          {data.hep.validUntil && <span>Valid until {data.hep.validUntil}</span>}
        </div>
        {data.hep.specialInstructions && (
          <p className="text-sm mt-2 rounded-md bg-amber-50 border border-amber-200 p-2 text-amber-900">
            {data.hep.specialInstructions}
          </p>
        )}
      </header>

      <section className="rounded-md border bg-card p-3 mb-4">
        <HepComplianceBar
          logs={data.recentLogs}
          days={14}
          size="sm"
          testId="portal-hep-compliance"
        />
      </section>

      <section className="space-y-2 mb-4" data-testid="portal-hep-exercises">
        {data.exercises.length === 0 ? (
          <div className="text-sm text-muted-foreground rounded-md border bg-card p-4">
            Your physio hasn't added any exercises to this programme yet.
          </div>
        ) : (
          data.exercises.map((ex) => (
            <ExerciseCard
              key={ex.id}
              variant="prescribed"
              exercise={ex}
              done={!!done[ex.id]}
              onToggleDone={(next) => setDone((p) => ({ ...p, [ex.id]: next }))}
              testId={`portal-ex-${ex.id}`}
            />
          ))
        )}
      </section>

      <section className="rounded-md border bg-card p-4 mb-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">How was it today?</h2>
          <span
            className="text-xs text-muted-foreground"
            data-testid="portal-hep-summary"
          >
            {completedCount} of {total} done
          </span>
        </div>
        <div>
          <Label className="text-xs">Pain right now (0 = none, 10 = worst)</Label>
          <div className="flex items-center gap-3">
            <Slider
              value={[pain]}
              min={0}
              max={10}
              step={1}
              onValueChange={(v) => setPain(v[0] ?? 0)}
              className="flex-1"
              data-testid="portal-hep-pain"
            />
            <span className="font-medium w-6 text-right" data-testid="portal-hep-pain-value">
              {pain}
            </span>
          </div>
        </div>
        <div>
          <Label className="text-xs">Notes for your physio (optional)</Label>
          <Textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Felt tightness on the left side after set 2"
            data-testid="portal-hep-notes"
          />
        </div>
        <div className="flex items-center justify-end gap-2">
          {submitted && (
            <span className="text-xs text-emerald-700" data-testid="portal-hep-submitted">
              Saved! Thanks for the update.
            </span>
          )}
          <Button
            onClick={() => void submit()}
            disabled={submitting || total === 0}
            data-testid="button-portal-hep-submit"
          >
            <Send className="h-4 w-4 mr-1" />
            {submitting ? "Saving…" : "Submit today's update"}
          </Button>
        </div>
      </section>

      <div className="flex items-center justify-center mb-3">
        <Link
          href={`/physio/portal/appointments/${params.token}`}
          className="text-sm text-emerald-700 inline-flex items-center gap-1 hover:underline"
          data-testid="link-portal-appointments"
        >
          <CalendarClock className="h-4 w-4" />
          See and confirm your appointments
        </Link>
      </div>
      <p className="text-xs text-muted-foreground text-center">
        This page is private to you. Don't share the link with others.
      </p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 p-4">
      <div className="max-w-2xl mx-auto" data-testid="page-physio-patient-hep">
        {children}
      </div>
    </div>
  );
}
