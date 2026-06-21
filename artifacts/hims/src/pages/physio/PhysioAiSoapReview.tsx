import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { ArrowLeft, CheckCircle2, RefreshCw } from "lucide-react";
import { describePhysioSaveError, physioApi, type PhysioSession } from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { useToast } from "@/hooks/use-toast";

interface SoapDraft {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
}

export default function PhysioAiSoapReview() {
  const params = useParams<{ episodeId: string; sessionId: string }>();
  const episodeId = Number(params.episodeId);
  const sessionId = Number(params.sessionId);
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<PhysioSession | null>(null);
  const [aiDraft, setAiDraft] = useState<SoapDraft>({ subjective: "", objective: "", assessment: "", plan: "" });
  const [regenerating, setRegenerating] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setLoading(true);
    physioApi.getSession(sessionId)
      .then((s) => {
        setSession(s);
        const storageKey = `physio_soap_draft_${sessionId}`;
        const cached = sessionStorage.getItem(storageKey);
        if (cached) {
          try {
            const parsed = JSON.parse(cached) as SoapDraft;
            setAiDraft({
              subjective: parsed.subjective || "",
              objective: parsed.objective || "",
              assessment: parsed.assessment || "",
              plan: parsed.plan || "",
            });
            sessionStorage.removeItem(storageKey);
            return;
          } catch { /* fall through to server draft */ }
        }
        const draft = s.aiSoapDraft as SoapDraft | null;
        if (draft) {
          setAiDraft({
            subjective: draft.subjective || "",
            objective: draft.objective || "",
            assessment: draft.assessment || "",
            plan: draft.plan || "",
          });
        }
      })
      .catch((e) => toast({ title: "Failed to load session", description: (e as Error).message, variant: "destructive" }))
      .finally(() => setLoading(false));
  }, [sessionId, toast]);

  const handleRegenerate = async () => {
    setRegenerating(true);
    try {
      const result = await physioApi.ai<{
        subjective?: string;
        objective?: string;
        assessment?: string;
        plan?: string;
        progress_status?: string;
        adverse_reaction_detected?: boolean;
        adverse_reaction_detail?: string;
      }>("generateSoapNotes", {
        episode_id: episodeId,
        session_id: sessionId,
        transcript: session?.medasrTranscript || session?.subjectiveNotes || "",
        session_context: {
          pain_score: session?.painScore,
        },
      });
      setAiDraft({
        subjective: result.data.subjective || "",
        objective: result.data.objective || "",
        assessment: result.data.assessment || "",
        plan: result.data.plan || "",
      });
      toast({ title: "AI SOAP regenerated" });
    } catch {
      toast({ title: "AI unavailable", variant: "destructive" });
    } finally {
      setRegenerating(false);
    }
  };

  const handleConfirm = async () => {
    setConfirming(true);
    try {
      await physioApi.updateSession(sessionId, {
        soapSubjective: aiDraft.subjective || undefined,
        soapObjective: aiDraft.objective || undefined,
        soapAssessment: aiDraft.assessment || undefined,
        soapPlan: aiDraft.plan || undefined,
      });
      toast({ title: "SOAP notes confirmed and saved" });
      setLocation(`/physio/episodes/${episodeId}/session/${sessionId}`);
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setConfirming(false);
    }
  };

  if (loading) {
    return (
      <div>
        <PhysioSubNav />
        <div className="max-w-7xl mx-auto p-4 md:p-6">
          <div className="text-sm text-muted-foreground">Loading…</div>
        </div>
      </div>
    );
  }

  const isReadOnly = session?.signedAt != null;
  const transcript = (session?.medasrTranscript as string) || "";

  return (
    <div>
      <PhysioSubNav />
      <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setLocation(`/physio/episodes/${episodeId}/session/${sessionId}`)}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-semibold">AI SOAP Review</h1>
            <p className="text-xs text-muted-foreground">
              Session #{session?.sessionNumber ?? "?"} — {session?.sessionDate ?? "—"}
            </p>
          </div>
          {isReadOnly && (
            <span className="ml-auto text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">Signed (read-only)</span>
          )}
        </div>

        <div className="grid md:grid-cols-2 gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">AI SOAP Draft</h2>
              {!isReadOnly && (
                <Button variant="outline" size="sm" onClick={() => void handleRegenerate()} disabled={regenerating}>
                  <RefreshCw className={`h-3 w-3 mr-1 ${regenerating ? "animate-spin" : ""}`} />
                  {regenerating ? "Regenerating…" : "Regenerate"}
                </Button>
              )}
            </div>
            <div className="rounded-md border bg-card p-3 space-y-3">
              <div>
                <Label className="text-xs font-semibold">S — Subjective</Label>
                <Textarea
                  rows={4}
                  value={aiDraft.subjective}
                  onChange={(e) => setAiDraft({ ...aiDraft, subjective: e.target.value })}
                  readOnly={isReadOnly}
                  className="text-xs mt-1"
                  data-testid="textarea-ai-soap-s"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">O — Objective</Label>
                <Textarea
                  rows={4}
                  value={aiDraft.objective}
                  onChange={(e) => setAiDraft({ ...aiDraft, objective: e.target.value })}
                  readOnly={isReadOnly}
                  className="text-xs mt-1"
                  data-testid="textarea-ai-soap-o"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">A — Assessment</Label>
                <Textarea
                  rows={4}
                  value={aiDraft.assessment}
                  onChange={(e) => setAiDraft({ ...aiDraft, assessment: e.target.value })}
                  readOnly={isReadOnly}
                  className="text-xs mt-1"
                  data-testid="textarea-ai-soap-a"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">P — Plan</Label>
                <Textarea
                  rows={4}
                  value={aiDraft.plan}
                  onChange={(e) => setAiDraft({ ...aiDraft, plan: e.target.value })}
                  readOnly={isReadOnly}
                  className="text-xs mt-1"
                  data-testid="textarea-ai-soap-p"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-sm font-semibold">MedASR Transcript</h2>
            <div className="rounded-md border bg-card p-3">
              {transcript ? (
                <pre className="text-xs whitespace-pre-wrap font-mono text-muted-foreground leading-relaxed max-h-[600px] overflow-y-auto">
                  {transcript}
                </pre>
              ) : (
                <div className="text-xs text-muted-foreground py-8 text-center">
                  No transcript available for this session.
                  <br />
                  <span className="text-[10px]">Audio recording and transcription are handled by the media infrastructure.</span>
                </div>
              )}
            </div>

            {session?.subjectiveNotes && (
              <div className="rounded-md border bg-muted/30 p-3">
                <h3 className="text-xs font-semibold mb-1">Therapist&apos;s subjective notes</h3>
                <p className="text-xs text-muted-foreground">{session.subjectiveNotes}</p>
              </div>
            )}
          </div>
        </div>

        {!isReadOnly && (
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setLocation(`/physio/episodes/${episodeId}/session/${sessionId}`)}>
              Cancel
            </Button>
            <Button onClick={() => void handleConfirm()} disabled={confirming} data-testid="button-soap-confirm">
              <CheckCircle2 className="h-4 w-4 mr-1" />
              {confirming ? "Saving…" : "Confirm & apply SOAP"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
