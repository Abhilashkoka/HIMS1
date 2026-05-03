/**
 * Doctor-side post-consult screen (Task #982).
 *
 * Lands here after `End call` on the VC consultation room. The MedASR
 * worker is processing the stitched WAV in the background, so we poll
 * `GET /vc/sessions/:id/transcript` until the row flips out of
 * `pending`/`processing`. The transcript renders read-only; the AI
 * SOAP summary is editable in-place and saved back via
 * `PATCH /vc/sessions/:id/summary`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";

const API = import.meta.env.VITE_API_URL || "/api";

type WorkerStatus = "pending" | "processing" | "done" | "failed" | null;

interface ClinicalSummary {
  subjective?: string;
  objective?: string;
  assessment?: string;
  plan?: string;
  diagnosis_codes?: string[];
  medications_mentioned?: string[];
  follow_up_date?: string;
  follow_up_notes?: string;
}

interface TranscriptResponse {
  sessionId: number;
  status: WorkerStatus;
  transcriptText: string | null;
  transcriptLanguage: string | null;
  clinicalSummary: ClinicalSummary | null;
  processedAt: string | null;
  medasrError: string | null;
  audioDurationSecs: number | null;
}

const POLL_MS = 4_000;

export default function VcPostConsult() {
  const params = useParams<{ sessionId: string }>();
  const sessionId = Number(params.sessionId);
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [data, setData] = useState<TranscriptResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ClinicalSummary>({});
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const dirtyRef = useRef(false);

  const pollActive = useMemo(
    () => data?.status === "pending" || data?.status === "processing" || data == null,
    [data],
  );

  useEffect(() => {
    if (!Number.isFinite(sessionId) || sessionId <= 0) {
      setError("INVALID_SESSION");
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      try {
        const r = await authFetch(`${API}/vc/sessions/${sessionId}/transcript`);
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          if (!cancelled) setError(body?.code ?? `HTTP_${r.status}`);
          return;
        }
        const json = (await r.json()) as TranscriptResponse;
        if (cancelled) return;
        setData(json);
        // Hydrate the editable form ONCE — don't clobber the doctor's
        // unsaved edits if the polling response comes back while they
        // are mid-typing.
        if (!dirtyRef.current && json.clinicalSummary) {
          setSummary(json.clinicalSummary);
        }
        if (json.status === "pending" || json.status === "processing" || json.status == null) {
          timer = setTimeout(tick, POLL_MS);
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [sessionId]);

  const update = <K extends keyof ClinicalSummary>(key: K, value: ClinicalSummary[K]) => {
    dirtyRef.current = true;
    setSummary((s) => ({ ...s, [key]: value }));
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await authFetch(`${API}/vc/sessions/${sessionId}/summary`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjective: summary.subjective ?? "",
          objective: summary.objective ?? "",
          assessment: summary.assessment ?? "",
          plan: summary.plan ?? "",
          diagnosis_codes: summary.diagnosis_codes ?? [],
          medications_mentioned: summary.medications_mentioned ?? [],
          follow_up_date: summary.follow_up_date ?? "",
          follow_up_notes: summary.follow_up_notes ?? "",
        }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.code ?? `HTTP_${r.status}`);
      }
      dirtyRef.current = false;
      setSavedAt(new Date());
      toast({ title: "Summary saved" });
    } catch (e) {
      toast({ title: "Save failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  if (error) {
    return (
      <div className="p-6" data-testid="post-consult-error">
        <Card>
          <CardHeader>
            <CardTitle>Cannot load consultation</CardTitle>
            <CardDescription>{error}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => navigate("/vc/appointments")}>Back to appointments</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-6" data-testid="post-consult">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Post-consult summary</h1>
          <p className="text-sm text-muted-foreground">
            Session #{sessionId}
            {data?.audioDurationSecs ? ` · ${data.audioDurationSecs}s recording` : ""}
          </p>
        </div>
        <StatusBadge status={data?.status ?? null} />
      </div>

      {pollActive ? (
        <Card data-testid="post-consult-processing">
          <CardHeader>
            <CardTitle className="text-base">
              {data?.status === "processing"
                ? "Transcribing & summarising…"
                : "Waiting for transcript…"}
            </CardTitle>
            <CardDescription>
              The transcript and AI clinical summary will appear here automatically. This usually takes under a minute.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      {data?.status === "failed" ? (
        <Card data-testid="post-consult-failed">
          <CardHeader>
            <CardTitle className="text-base">Transcription failed</CardTitle>
            <CardDescription>
              {data.medasrError ?? "The MedASR worker reported an unknown error."} You can still record the
              consultation summary manually below.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      {data?.transcriptText != null ? (
        <Card data-testid="post-consult-transcript">
          <CardHeader>
            <CardTitle className="text-base">Transcript</CardTitle>
            <CardDescription>
              {data.transcriptLanguage ? `Language: ${data.transcriptLanguage}` : null}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <pre
              className="max-h-80 overflow-auto whitespace-pre-wrap rounded border bg-slate-50 p-3 text-sm"
              data-testid="post-consult-transcript-text"
            >
              {data.transcriptText.trim() || "(empty transcript)"}
            </pre>
          </CardContent>
        </Card>
      ) : null}

      <Card data-testid="post-consult-summary">
        <CardHeader>
          <CardTitle className="text-base">Clinical summary (editable)</CardTitle>
          <CardDescription>
            Pre-filled from AI when available. Edit any field, then save.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {(["subjective", "objective", "assessment", "plan"] as const).map((key) => (
            <div key={key} className="space-y-1">
              <Label className="capitalize" htmlFor={`summary-${key}`}>
                {key}
              </Label>
              <Textarea
                id={`summary-${key}`}
                data-testid={`input-summary-${key}`}
                value={(summary[key] as string | undefined) ?? ""}
                onChange={(e) => update(key, e.target.value)}
                rows={3}
              />
            </div>
          ))}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="summary-followup-date">Follow-up date</Label>
              <Input
                id="summary-followup-date"
                data-testid="input-summary-followup-date"
                type="date"
                value={summary.follow_up_date ?? ""}
                onChange={(e) => update("follow_up_date", e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="summary-followup-notes">Follow-up notes</Label>
              <Input
                id="summary-followup-notes"
                data-testid="input-summary-followup-notes"
                value={summary.follow_up_notes ?? ""}
                onChange={(e) => update("follow_up_notes", e.target.value)}
              />
            </div>
          </div>
          <div className="flex items-center justify-between pt-2">
            <p className="text-xs text-muted-foreground">
              {savedAt ? `Last saved ${savedAt.toLocaleTimeString()}` : "Unsaved changes are not synced."}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => navigate("/vc/appointments")}>
                Done
              </Button>
              <Button onClick={save} disabled={saving} data-testid="btn-save-summary">
                {saving ? "Saving…" : "Save summary"}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function StatusBadge({ status }: { status: WorkerStatus }) {
  const tone =
    status === "done"
      ? "bg-emerald-600 text-white"
      : status === "failed"
        ? "bg-red-600 text-white"
        : status === "processing"
          ? "bg-amber-500 text-white"
          : "bg-slate-500 text-white";
  const label = status ?? "no recording";
  return (
    <Badge variant="outline" className={`border-0 ${tone}`} data-testid="post-consult-status">
      {label.toUpperCase()}
    </Badge>
  );
}
