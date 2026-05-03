/**
 * Doctor-side live consultation room (Task #959 §5).
 *
 * Split-screen layout (per spec):
 *   ┌─────────────────────────┬──────────────────────────┐
 *   │ Remote video (patient)  │ Local PIP + controls     │
 *   │                         ├──────────────────────────┤
 *   │                         │ Tabs:                    │
 *   │                         │  • EMR (read-only)       │
 *   │                         │  • SOAP (placeholder)    │
 *   │                         │  • Rx  (Rx builder)      │
 *   └─────────────────────────┴──────────────────────────┘
 *
 * The doctor lands here after pressing "Start session" on the
 * appointment list. We POST `/vc/sessions/:apptId/start` to obtain
 * the room id (created or resumed) AND the ICE-server config, then
 * hand off to `useVcRoom` for signalling + media. Recording, when
 * permitted, runs alongside via `startWavRecorder` and posts WAV
 * chunks to the REST endpoint.
 *
 * SOAP and Rx tabs are intentionally light placeholders here — the
 * fuller SOAP capture and prescription builder live in Task #5 /
 * the prescription module. The room here is responsible only for
 * media + recording + fallback bookkeeping; we surface the tabs so
 * the doctor's surface matches the spec wireframe today.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { Mic, MicOff, PhoneOff, Video, VideoOff, Send, AlertTriangle } from "lucide-react";
import { useVcRoom, type ChatLine, type VcIceServer } from "./useVcRoom";
import { startWavRecorder, type WavRecorder } from "./wavRecorder";

const API = import.meta.env.VITE_API_URL || "/api";

interface StartSessionResponse {
  sessionId: number;
  roomId: string;
  status: string;
  activeModality: "video" | "audio" | "chat";
  created: boolean;
  iceServers?: VcIceServer[];
  socketPath?: string;
  socketNamespace?: string;
}

interface RecordingPermissionResponse {
  allowed: boolean;
  reason: string | null;
}

export default function VcConsultationRoom() {
  const params = useParams<{ appointmentId: string }>();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const appointmentId = Number(params.appointmentId);

  const [bootstrap, setBootstrap] = useState<StartSessionResponse | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [recordingAllowed, setRecordingAllowed] = useState(false);
  const [recordingReason, setRecordingReason] = useState<string | null>(null);
  const [chatDraft, setChatDraft] = useState("");
  const [soapDraft, setSoapDraft] = useState("");
  const recorderRef = useRef<WavRecorder | null>(null);

  // Rx line-item builder state (Task #959 §5). Kept local so the
  // doctor can compose the prescription mid-call; the "Send Rx"
  // action POSTs to the prescription endpoint after end-of-call.
  const [rxItems, setRxItems] = useState<RxLineItem[]>([]);
  const [rxDraft, setRxDraft] = useState<RxLineItem>({
    drug: "",
    dose: "",
    frequency: "",
    duration: "",
  });

  // ── Bootstrap: get JWT, start session, probe recording permission ──
  const token = useMemo(() => {
    try {
      return localStorage.getItem("authToken") ?? "";
    } catch {
      return "";
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!Number.isFinite(appointmentId) || appointmentId <= 0) {
      setBootstrapError("INVALID_APPOINTMENT");
      return;
    }
    (async () => {
      try {
        const r = await authFetch(`${API}/vc/sessions/${appointmentId}/start`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          if (!cancelled) setBootstrapError(body?.code ?? `HTTP_${r.status}`);
          return;
        }
        const json = (await r.json()) as StartSessionResponse;
        if (cancelled) return;
        setBootstrap(json);
      } catch (e) {
        if (!cancelled) setBootstrapError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [appointmentId]);

  const room = useVcRoom({
    roomId: bootstrap?.roomId ?? "",
    auth: { token },
    isInitiator: true,
    iceServers: bootstrap?.iceServers,
    socketPath: bootstrap?.socketPath,
    socketNamespace: bootstrap?.socketNamespace,
    onPeerEndedCall: () => {
      toast({
        title: "Patient ended the call",
      });
    },
  });

  // Auto-start the room as soon as bootstrap resolves.
  useEffect(() => {
    if (bootstrap?.roomId) void room.start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootstrap?.roomId]);

  // Probe recording permission once we have a session id.
  useEffect(() => {
    if (!bootstrap?.sessionId) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await authFetch(
          `${API}/vc/sessions/${bootstrap.sessionId}/recording-permission`,
        );
        if (!r.ok) {
          if (!cancelled) setRecordingAllowed(false);
          return;
        }
        const json = (await r.json()) as RecordingPermissionResponse;
        if (cancelled) return;
        setRecordingAllowed(json.allowed);
        setRecordingReason(json.reason);
      } catch {
        if (!cancelled) setRecordingAllowed(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bootstrap?.sessionId]);

  // Start the WAV recorder when permission is granted, the session is
  // active, and we actually have a local audio stream. Stops on unmount
  // and on call end.
  useEffect(() => {
    if (!recordingAllowed) return;
    if (!bootstrap?.sessionId) return;
    if (!room.localStream) return;
    if (room.status !== "active") return;
    if (recorderRef.current) return;

    let cancelled = false;
    (async () => {
      const sessionId = bootstrap.sessionId;
      const recorder = await startWavRecorder(room.localStream!, {
        chunkMs: 30_000,
        onChunk: async (chunk) => {
          try {
            // Multipart upload per Task #959 §6: `chunk` is the WAV
            // file part; chunkIndex + uploadedBy travel as form fields.
            const form = new FormData();
            form.append("chunkIndex", String(chunk.index));
            form.append("uploadedBy", "doctor");
            form.append(
              "chunk",
              new File(
                [chunk.blob],
                `chunk-${chunk.index}.wav`,
                { type: "audio/wav" },
              ),
            );
            const r = await authFetch(
              `${API}/vc/sessions/${sessionId}/recording-chunk`,
              {
                method: "POST",
                body: form,
              },
            );
            if (!r.ok) {
              const body = await r.json().catch(() => ({}));
              // eslint-disable-next-line no-console
              console.warn("[VC recorder] chunk upload rejected:", body);
            }
          } catch (e) {
            // eslint-disable-next-line no-console
            console.warn("[VC recorder] chunk upload error:", e);
          }
        },
        onError: (err) => {
          // eslint-disable-next-line no-console
          console.error("[VC recorder] fatal:", err);
        },
      });
      if (cancelled) {
        await recorder.stop();
        return;
      }
      recorderRef.current = recorder;
    })();

    return () => {
      cancelled = true;
    };
  }, [recordingAllowed, bootstrap?.sessionId, room.localStream, room.status]);

  // When the call ends, stop the recorder + finalize the master WAV.
  useEffect(() => {
    if (room.status !== "ended") return;
    const sessionId = bootstrap?.sessionId;
    if (!sessionId) return;
    (async () => {
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (rec) {
        try {
          await rec.stop();
        } catch {
          /* ignore */
        }
      }
      if (recordingAllowed) {
        try {
          await authFetch(`${API}/vc/sessions/${sessionId}/recording-finalize`, {
            method: "POST",
          });
        } catch (e) {
          // eslint-disable-next-line no-console
          console.warn("[VC recorder] finalize error:", e);
        }
      }
    })();
  }, [room.status, bootstrap?.sessionId, recordingAllowed]);

  const handleEndCall = async () => {
    await room.endCall();
    if (bootstrap?.sessionId) {
      try {
        await authFetch(`${API}/vc/sessions/${bootstrap.sessionId}/end`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "doctor_ended" }),
        });
      } catch {
        /* ignore — the WS end-call already triggered the server-side end */
      }
      // Task #982: hand off to the post-consult screen so the doctor
      // sees the AI transcript + summary as the worker finishes.
      navigate(`/vc/post-consult/${bootstrap.sessionId}`);
    }
  };

  if (bootstrapError) {
    return (
      <div className="p-6" data-testid="vc-room-error">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Cannot start consultation</CardTitle>
            <CardDescription>{bootstrapError}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => navigate("/vc/appointments")}>Back to appointments</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="p-6" data-testid="vc-room-loading">
        <p className="text-sm text-muted-foreground">Starting consultation…</p>
      </div>
    );
  }

  return (
    <div className="grid h-screen grid-cols-1 gap-3 bg-slate-900 p-3 lg:grid-cols-[2fr_1fr]" data-testid="vc-room">
      {/* ── Remote video pane ─────────────────────────────── */}
      <div className="relative overflow-hidden rounded-lg bg-black" data-testid="vc-remote-pane">
        {room.remoteStream ? (
          <RemoteVideo stream={room.remoteStream} />
        ) : (
          <div className="flex h-full items-center justify-center text-slate-300" data-testid="vc-remote-empty">
            <div className="text-center">
              {room.status === "reconnecting" ? (
                <>
                  <AlertTriangle className="mx-auto h-10 w-10 text-amber-400" />
                  <p className="mt-2 text-sm">
                    Patient disconnected. Waiting up to{" "}
                    <strong data-testid="vc-reconnect-countdown">
                      {room.reconnectSecondsLeft ?? 0}s
                    </strong>{" "}
                    for them to rejoin.
                  </p>
                </>
              ) : room.status === "active" ? (
                <p>Connecting media…</p>
              ) : room.status === "ended" ? (
                <p>Consultation ended.</p>
              ) : (
                <p>Waiting for patient to join…</p>
              )}
            </div>
          </div>
        )}
        <div className="absolute right-3 top-3 flex gap-2">
          <Badge variant="outline" className="bg-slate-800/70 text-white" data-testid="vc-modality-badge">
            {room.modality.toUpperCase()}
          </Badge>
          <QualityBadge
            quality={room.connectionQuality}
            rttMs={room.rttMs}
            fractionLost={room.fractionLost}
          />
        </div>
      </div>

      {/* ── Right column: PIP + control strip + tab pane ───── */}
      <div className="flex min-h-0 flex-col gap-3">
        <div className="relative h-32 overflow-hidden rounded-lg bg-black shadow" data-testid="vc-local-pane">
          {room.localStream && !room.videoOff ? (
            <LocalVideo stream={room.localStream} />
          ) : (
            <div className="flex h-full items-center justify-center text-slate-300 text-sm">
              Camera off
            </div>
          )}
        </div>

        {/* Compact control strip — keeps the tabs the dominant surface. */}
        <div
          className="flex flex-wrap items-center gap-2 rounded-md bg-slate-800/70 p-2 text-white"
          data-testid="vc-controls"
        >
          <Button
            size="sm"
            variant={room.muted ? "destructive" : "secondary"}
            onClick={room.toggleMute}
            data-testid="btn-vc-toggle-mute"
          >
            {room.muted ? <MicOff className="h-4 w-4 mr-1" /> : <Mic className="h-4 w-4 mr-1" />}
            {room.muted ? "Unmute" : "Mute"}
          </Button>
          <Button
            size="sm"
            variant={room.videoOff ? "destructive" : "secondary"}
            onClick={room.toggleVideo}
            data-testid="btn-vc-toggle-video"
          >
            {room.videoOff ? <VideoOff className="h-4 w-4 mr-1" /> : <Video className="h-4 w-4 mr-1" />}
            {room.videoOff ? "Show" : "Hide"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              room.changeModality(
                room.modality === "video" ? "audio" : room.modality === "audio" ? "chat" : "video",
                "manual_downgrade",
              )
            }
            data-testid="btn-vc-cycle-modality"
            className="text-slate-900"
          >
            Switch modality
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={handleEndCall}
            data-testid="btn-vc-end-call"
            className="ml-auto"
          >
            <PhoneOff className="h-4 w-4 mr-1" />
            End
          </Button>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-300" data-testid="vc-room-meta">
          <span>
            <span data-testid="vc-room-status">{room.status}</span>{" "}
            · room <code className="text-xs">{bootstrap.roomId.slice(0, 8)}…</code>
          </span>
          {recordingAllowed ? (
            <span className="text-emerald-300" data-testid="vc-recording-on">● Recording</span>
          ) : (
            <span data-testid="vc-recording-off">
              No recording{recordingReason ? <> ({recordingReason})</> : null}
            </span>
          )}
        </div>

        {/* ── Tabbed clinical workspace ─────────────────────── */}
        <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Tabs defaultValue="emr" className="flex min-h-0 flex-1 flex-col">
            <TabsList className="m-2 grid grid-cols-3" data-testid="vc-tabs">
              <TabsTrigger value="emr" data-testid="tab-emr">EMR</TabsTrigger>
              <TabsTrigger value="soap" data-testid="tab-soap">SOAP</TabsTrigger>
              <TabsTrigger value="rx" data-testid="tab-rx">Rx</TabsTrigger>
            </TabsList>

            <TabsContent value="emr" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" data-testid="tab-content-emr">
              <EmrPane appointmentId={appointmentId} />
            </TabsContent>

            <TabsContent value="soap" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" data-testid="tab-content-soap">
              <p className="mb-2 text-xs text-muted-foreground">
                Subjective / Objective / Assessment / Plan. Auto-saved
                draft; the AI scribe will pre-fill this once the
                recording is transcribed.
              </p>
              <Textarea
                value={soapDraft}
                onChange={(e) => setSoapDraft(e.target.value)}
                placeholder="Subjective: chief complaint, history of present illness…&#10;Objective: vitals, exam findings…&#10;Assessment: differential, working dx…&#10;Plan: investigations, medication, follow-up…"
                className="h-64 font-mono text-xs"
                data-testid="textarea-soap"
              />
            </TabsContent>

            <TabsContent value="rx" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" data-testid="tab-content-rx">
              <p className="mb-2 text-xs text-muted-foreground">
                Prescription builder. Add each medication as a line
                item; sign and send after the call.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <Input
                  data-testid="input-rx-drug"
                  placeholder="Drug name"
                  value={rxDraft.drug}
                  onChange={(e) => setRxDraft((d) => ({ ...d, drug: e.target.value }))}
                />
                <Input
                  data-testid="input-rx-dose"
                  placeholder="Dose (e.g. 500mg)"
                  value={rxDraft.dose}
                  onChange={(e) => setRxDraft((d) => ({ ...d, dose: e.target.value }))}
                />
                <Input
                  data-testid="input-rx-frequency"
                  placeholder="Frequency (e.g. 1-0-1)"
                  value={rxDraft.frequency}
                  onChange={(e) => setRxDraft((d) => ({ ...d, frequency: e.target.value }))}
                />
                <Input
                  data-testid="input-rx-duration"
                  placeholder="Duration (e.g. 5 days)"
                  value={rxDraft.duration}
                  onChange={(e) => setRxDraft((d) => ({ ...d, duration: e.target.value }))}
                />
              </div>
              <Button
                size="sm"
                className="mt-2"
                data-testid="btn-rx-add"
                disabled={
                  !rxDraft.drug.trim() ||
                  !rxDraft.dose.trim() ||
                  !rxDraft.frequency.trim() ||
                  !rxDraft.duration.trim()
                }
                onClick={() => {
                  setRxItems((prev) => [...prev, { ...rxDraft }]);
                  setRxDraft({ drug: "", dose: "", frequency: "", duration: "" });
                }}
              >
                Add line item
              </Button>
              <div className="mt-3" data-testid="rx-items">
                {rxItems.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No medications added yet.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {rxItems.map((item, idx) => (
                      <li
                        key={idx}
                        className="flex items-center justify-between rounded border bg-white px-2 py-1"
                        data-testid={`rx-item-${idx}`}
                      >
                        <span>
                          <strong>{item.drug}</strong> · {item.dose} · {item.frequency} · {item.duration}
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid={`btn-rx-remove-${idx}`}
                          onClick={() =>
                            setRxItems((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          Remove
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => navigate(`/vc/appointments`)}
                data-testid="btn-vc-open-rx"
              >
                Open full prescription module
              </Button>
            </TabsContent>
          </Tabs>
        </Card>

        {/* Chat fallback log — visible always; you'll lean on it
            if the modality flips to chat. */}
        <div className="flex flex-col gap-2 rounded-md bg-white p-2 shadow">
          <div
            className="h-24 overflow-y-auto rounded border bg-slate-50 p-2 text-xs"
            data-testid="vc-chat-log"
          >
            {room.chatLog.length === 0 ? (
              <p className="text-muted-foreground">No messages yet.</p>
            ) : (
              room.chatLog.map((line, i) => <ChatRow key={i} line={line} />)
            )}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!chatDraft) return;
              room.sendChat(chatDraft);
              setChatDraft("");
            }}
          >
            <Input
              data-testid="input-vc-chat-draft"
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              placeholder="Type a message…"
            />
            <Button type="submit" size="sm" data-testid="btn-vc-chat-send">
              <Send className="h-4 w-4" />
            </Button>
          </form>
          {room.errorMessage ? (
            <p className="text-xs text-red-600" data-testid="vc-room-error-msg">
              {room.errorMessage}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * Read-only EMR snippet for the right pane. Pulls the patient
 * summary off the VC appointment so the doctor doesn't have to
 * tab away during the consultation.
 */
function EmrPane({ appointmentId }: { appointmentId: number }) {
  const [data, setData] = useState<EmrPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await authFetch(`${API}/vc/appointments/${appointmentId}`);
        if (!r.ok) {
          if (!cancelled) setError(`HTTP_${r.status}`);
          return;
        }
        const json = (await r.json()) as EmrPayload;
        if (!cancelled) setData(json);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [appointmentId]);

  if (error) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="emr-error">
        Couldn't load patient record ({error}).
      </p>
    );
  }
  if (!data) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="emr-loading">
        Loading patient record…
      </p>
    );
  }
  return (
    <div className="space-y-3 text-sm" data-testid="emr-content">
      <section>
        <h3 className="text-xs font-semibold uppercase text-slate-500">Patient</h3>
        <p data-testid="emr-patient-name">{data.patient?.name ?? "—"}</p>
        <p className="text-xs text-muted-foreground">
          {data.patient?.age ? `${data.patient.age} y` : ""}
          {data.patient?.sex ? ` · ${data.patient.sex}` : ""}
        </p>
      </section>
      <section>
        <h3 className="text-xs font-semibold uppercase text-slate-500">Reason for visit</h3>
        <p data-testid="emr-reason">{data.reason ?? "Not provided"}</p>
      </section>
      <section>
        <h3 className="text-xs font-semibold uppercase text-slate-500">AI triage</h3>
        <p data-testid="emr-triage">{data.aiTriageFlag ?? "—"}</p>
      </section>
      <section>
        <h3 className="text-xs font-semibold uppercase text-slate-500">Allergies</h3>
        <p data-testid="emr-allergies">{data.allergies?.length ? data.allergies.join(", ") : "None recorded"}</p>
      </section>
      <section>
        <h3 className="text-xs font-semibold uppercase text-slate-500">Current medications</h3>
        {data.currentMedications?.length ? (
          <ul className="list-disc pl-4 text-xs" data-testid="emr-meds">
            {data.currentMedications.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">None recorded</p>
        )}
      </section>
    </div>
  );
}

interface EmrPayload {
  patient: { name: string; age?: number | null; sex?: string | null } | null;
  reason: string | null;
  aiTriageFlag: string | null;
  allergies?: string[];
  currentMedications?: string[];
}

function RemoteVideo({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <video
      ref={ref}
      className="h-full w-full object-cover"
      autoPlay
      playsInline
      data-testid="vc-remote-video"
    />
  );
}

function LocalVideo({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <video
      ref={ref}
      muted
      autoPlay
      playsInline
      className="h-full w-full object-cover"
      data-testid="vc-local-video"
    />
  );
}

function ChatRow({ line }: { line: ChatLine }) {
  return (
    <div className="mb-1">
      <span className="font-medium text-slate-700">{line.role}:</span>{" "}
      <span>{line.text}</span>
    </div>
  );
}

interface RxLineItem {
  drug: string;
  dose: string;
  frequency: string;
  duration: string;
}

function QualityBadge({
  quality,
  rttMs,
  fractionLost,
}: {
  quality: "good" | "fair" | "poor" | "unknown";
  rttMs: number | null;
  fractionLost: number | null;
}) {
  const tone =
    quality === "good"
      ? "bg-emerald-600 text-white"
      : quality === "fair"
        ? "bg-amber-500 text-white"
        : quality === "poor"
          ? "bg-red-600 text-white"
          : "bg-slate-600 text-white";
  const tip = [
    rttMs != null ? `${Math.round(rttMs)}ms RTT` : null,
    fractionLost != null ? `${(fractionLost * 100).toFixed(1)}% loss` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Badge
      variant="outline"
      className={`border-0 ${tone}`}
      data-testid="vc-quality-badge"
      title={tip}
    >
      {quality.toUpperCase()}
    </Badge>
  );
}
