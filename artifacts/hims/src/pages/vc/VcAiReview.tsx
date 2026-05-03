/**
 * Post-session AI review surface (Task #960).
 *
 * The pipeline drafts SOAP automatically when a session ends; the
 * doctor lands here to review/edit, then signs. Signing flips
 * `ai_soap_confirmed` and triggers patient-summary + follow-up PDF
 * generation downstream.
 *
 * Status pills reflect the per-step columns on `vc_appointments`:
 *   ai_summary_status, ai_followup_letter_status, ai_chronic_trajectory.
 *
 * Kept deliberately minimal — the rich SOAP editor lives elsewhere
 * (clinical-notes module). This page is the AI-specific gate.
 */
import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";

const API = import.meta.env.VITE_API_URL || "/api";

interface SoapDraft {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  source: string;
  status: string;
  sessionId: number | null;
}

interface ApptStatus {
  ai_soap_confirmed: boolean;
  ai_summary_status: string | null;
  ai_summary_pdf_url: string | null;
  ai_followup_letter_status: string | null;
  medgemma_soap_status?: string | null;
}

function StatusPill({ label, value }: { label: string; value: string | null }) {
  const tone =
    value === "completed"
      ? "bg-emerald-100 text-emerald-800"
      : value === "failed"
        ? "bg-red-100 text-red-800"
        : value === "running"
          ? "bg-amber-100 text-amber-800"
          : "bg-slate-100 text-slate-700";
  return (
    <div className={`rounded px-2 py-1 text-xs ${tone}`} data-testid={`pill-${label}`}>
      <span className="font-medium">{label}:</span> {value ?? "pending"}
    </div>
  );
}

export default function VcAiReview() {
  const params = useParams<{ appointmentId: string }>();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const appointmentId = Number(params.appointmentId);

  const [draft, setDraft] = useState<SoapDraft | null>(null);
  const [status, setStatus] = useState<ApptStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Polling pulls both the SOAP draft and the post-sign PDF status.
  // Stops once both deliverables are settled.
  useEffect(() => {
    if (!Number.isFinite(appointmentId)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      try {
        const [a, b] = await Promise.all([
          authFetch(`${API}/vc/appointments/${appointmentId}/soap`),
          authFetch(`${API}/vc/appointments/${appointmentId}/ai-status`),
        ]);
        if (!cancelled && a.ok) setDraft((await a.json()) as SoapDraft);
        if (!cancelled && b.ok) setStatus((await b.json()) as ApptStatus);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
      const settled =
        status?.ai_summary_status === "completed" &&
        status?.ai_followup_letter_status === "completed";
      if (!cancelled && !settled) timer = setTimeout(tick, 4000);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [appointmentId, status?.ai_summary_status, status?.ai_followup_letter_status]);

  const onSign = async () => {
    if (!draft || !draft.sessionId) {
      toast({
        title: "No session linked to this draft",
        variant: "destructive",
      });
      return;
    }
    setBusy(true);
    try {
      const r = await authFetch(
        `${API}/vc/sessions/${draft.sessionId}/sign-soap`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            subjective: draft.subjective,
            objective: draft.objective,
            assessment: draft.assessment,
            plan: draft.plan,
          }),
        },
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        toast({
          title: "Could not sign SOAP",
          description: body?.error ?? `HTTP ${r.status}`,
          variant: "destructive",
        });
      } else {
        toast({ title: "SOAP signed. Patient deliverables are being generated." });
        setStatus((s) => (s ? { ...s, ai_soap_confirmed: true } : s));
      }
    } finally {
      setBusy(false);
    }
  };

  if (!Number.isFinite(appointmentId)) {
    return <p className="p-6 text-sm text-muted-foreground">Invalid appointment.</p>;
  }
  if (error) {
    return (
      <p className="p-6 text-sm text-red-600" data-testid="vc-ai-review-error">
        {error}
      </p>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-6" data-testid="vc-ai-review">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Post-session review</h1>
          <p className="text-sm text-muted-foreground">
            Review and sign the AI-drafted SOAP. Patient deliverables run after you sign.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => navigate("/vc/appointments")}>
          Back
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="vc-ai-status">
        <StatusPill label="SOAP" value={status?.medgemma_soap_status ?? null} />
        <StatusPill label="Summary" value={status?.ai_summary_status ?? null} />
        <StatusPill label="Follow-up" value={status?.ai_followup_letter_status ?? null} />
        <div className="rounded bg-slate-100 px-2 py-1 text-xs">
          <span className="font-medium">Signed:</span>{" "}
          {status?.ai_soap_confirmed ? "yes" : "no"}
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">SOAP draft</CardTitle>
          <CardDescription>
            Source:{" "}
            <Badge variant="outline" data-testid="vc-soap-source">
              {draft?.source ?? "—"}
            </Badge>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {(["subjective", "objective", "assessment", "plan"] as const).map((k) => (
            <div key={k}>
              <label className="text-xs uppercase text-muted-foreground">{k}</label>
              <Textarea
                value={draft?.[k] ?? ""}
                onChange={(e) =>
                  setDraft((d) => (d ? { ...d, [k]: e.target.value } : d))
                }
                rows={k === "subjective" || k === "plan" ? 4 : 3}
                disabled={!draft || status?.ai_soap_confirmed}
                data-testid={`textarea-${k}`}
              />
            </div>
          ))}
          <div className="flex items-center justify-between">
            <Button
              onClick={onSign}
              disabled={!draft || busy || status?.ai_soap_confirmed}
              data-testid="btn-sign-soap"
            >
              {status?.ai_soap_confirmed ? "Signed" : busy ? "Signing…" : "Sign SOAP"}
            </Button>
            {status?.ai_summary_pdf_url ? (
              <a
                href={status.ai_summary_pdf_url}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-primary underline"
                data-testid="link-summary-pdf"
              >
                Open patient summary PDF
              </a>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
