/**
 * `useVcRoom` — shared client-side state machine for both the doctor
 * room (`VcConsultationRoom`) and the patient room (`PatientCallStage`).
 *
 * Owns:
 *   - getUserMedia acquisition + track toggles
 *   - Socket.IO connection on the VC namespace `/api/vc/ws` mounted on
 *     the dashboards Engine.IO endpoint (`/api/dashboards/ws`)
 *   - simple-peer WebRTC P2P
 *   - Fallback chain video → audio → chat with periodic stats observer
 *   - 60s reconnect window UI state
 *
 * Wire events (Task #959 §5):
 *   doctor → server:  doctor-ready, admit-patient, webrtc-offer,
 *                     ice-candidate, fallback-to-audio, fallback-to-chat,
 *                     chat-message, end-session, reconnect-attempt
 *   patient → server: patient-join, webrtc-answer, ice-candidate,
 *                     fallback-to-audio, fallback-to-chat, chat-message,
 *                     end-session, reconnect-attempt
 *   server → clients: patient-in-waiting, session-start,
 *                     fallback-to-audio, fallback-to-chat, chat-message
 *
 * Recording chunk uploads live in the doctor room only.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import SimplePeer from "simple-peer";

export type VcModality = "video" | "audio" | "chat";
export type VcRoomStatus =
  | "idle"
  | "permission"
  | "connecting"
  | "waiting"
  | "active"
  | "reconnecting"
  | "ended"
  | "failed";
export type VcConnectionQuality = "good" | "fair" | "poor" | "unknown";

export interface ChatLine {
  socketId: string;
  role: "patient" | "doctor";
  text: string;
  atIso: string;
}

export interface VcIceServer {
  urls: string[] | string;
  username?: string;
  credential?: string;
}

export interface UseVcRoomOptions {
  /** vc_sessions.room_id from POST /vc/sessions/.../start. */
  roomId: string;
  /** Doctor passes JWT; patient passes the appointment's join_token. */
  auth:
    | { token: string }
    | { joinToken: string };
  /** Drives session-start initiator: doctor=true, patient=false. */
  isInitiator: boolean;
  /** ICE server set returned from /start (or /portal/start for patient). */
  iceServers?: VcIceServer[];
  /** Engine.IO path; defaults to `/api/dashboards/ws`. */
  socketPath?: string;
  /** Socket.IO namespace; defaults to `/api/vc/ws`. */
  socketNamespace?: string;
  /** Called when the remote peer ends the call. */
  onPeerEndedCall?: () => void;
}

export interface UseVcRoomResult {
  status: VcRoomStatus;
  modality: VcModality;
  errorMessage: string | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  muted: boolean;
  videoOff: boolean;
  remotePresent: boolean;
  reconnectSecondsLeft: number | null;
  /** Live connection quality polled from getStats() every 3s. */
  connectionQuality: VcConnectionQuality;
  /** Latest sampled round-trip-time in ms (null until first sample). */
  rttMs: number | null;
  /** Latest sampled fraction-lost (0..1, null until first sample). */
  fractionLost: number | null;
  chatLog: ChatLine[];
  start: () => Promise<void>;
  toggleMute: () => void;
  toggleVideo: () => void;
  sendChat: (text: string) => void;
  changeModality: (next: VcModality, reason?: string) => void;
  /** Doctor-only: open the gate so the WebRTC handshake can begin. */
  admitPatient: () => void;
  endCall: () => Promise<void>;
}

interface JoinAck {
  ok: boolean;
  code?: string;
  socketId?: string;
  status?: string;
  activeModality?: VcModality;
  sessionId?: number;
  patientWaiting?: boolean;
  /** Set on doctor-ready when a patient is already in the room, so
   *  the doctor can target SDP at the patient on the very first offer
   *  (avoids the patient-first deadlock). */
  patientSocketId?: string | null;
}

const DEFAULT_SOCKET_PATH = "/api/dashboards/ws";
const DEFAULT_SOCKET_NAMESPACE = "/api/vc/ws";

export function useVcRoom(opts: UseVcRoomOptions): UseVcRoomResult {
  const [status, setStatus] = useState<VcRoomStatus>("idle");
  const [modality, setModality] = useState<VcModality>("video");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [videoOff, setVideoOff] = useState(false);
  const [remotePresent, setRemotePresent] = useState(false);
  const [reconnectSecondsLeft, setReconnectSecondsLeft] = useState<number | null>(null);
  const [chatLog, setChatLog] = useState<ChatLine[]>([]);
  const [connectionQuality, setConnectionQuality] = useState<VcConnectionQuality>("unknown");
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [fractionLost, setFractionLost] = useState<number | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const peerRef = useRef<SimplePeer.Instance | null>(null);
  const reconnectIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const statsIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const qualityIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const remoteSocketIdRef = useRef<string | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const sessionStartReceivedRef = useRef(false);

  const cleanupReconnect = useCallback(() => {
    if (reconnectIntervalRef.current) clearInterval(reconnectIntervalRef.current);
    reconnectIntervalRef.current = null;
    setReconnectSecondsLeft(null);
  }, []);

  const buildPeer = useCallback(
    (initiator: boolean, stream: MediaStream | null) => {
      const peer = new SimplePeer({
        initiator,
        trickle: true,
        ...(stream ? { stream } : {}),
        config: {
          iceServers: (opts.iceServers as RTCIceServer[] | undefined) ?? [
            { urls: "stun:stun.l.google.com:19302" },
          ],
        },
      });
      peer.on("signal", (data: SimplePeer.SignalData) => {
        const sock = socketRef.current;
        if (!sock) return;
        // If we don't yet know the remote socket id (e.g. patient
        // joined first and the doctor hasn't received a `patient-in-
        // waiting` with the actual id), let the server room-broadcast
        // it. The server's `relaySignal` falls back to `socket.to(roomId)`
        // when toSocketId is missing.
        const target = remoteSocketIdRef.current ?? undefined;
        const payload: { toSocketId?: string; payload: SimplePeer.SignalData } = {
          payload: data,
        };
        if (target) payload.toSocketId = target;
        if (data.type === "offer") {
          sock.emit("webrtc-offer", payload);
        } else if (data.type === "answer") {
          sock.emit("webrtc-answer", payload);
        } else {
          sock.emit("ice-candidate", payload);
        }
      });
      peer.on("stream", (s) => {
        setRemoteStream(s);
        setStatus("active");
        cleanupReconnect();
      });
      peer.on("error", (err) => {
        // eslint-disable-next-line no-console
        console.warn("[useVcRoom] peer error:", err);
      });
      peer.on("close", () => {
        setRemoteStream(null);
      });
      return peer;
    },
    [cleanupReconnect, opts.iceServers],
  );

  // 3-second quality sampler (Task #959 §5: visible quality badge).
  // Runs alongside the 5s downgrade observer so the UI can surface a
  // good/fair/poor pill independent of fallback decisions.
  const startQualityObserver = useCallback((peer: SimplePeer.Instance) => {
    if (qualityIntervalRef.current) clearInterval(qualityIntervalRef.current);
    qualityIntervalRef.current = setInterval(async () => {
      try {
        const internal = (peer as unknown as { _pc?: RTCPeerConnection })._pc;
        if (!internal) return;
        const stats = await internal.getStats();
        let loss = 0;
        let rtt = 0;
        stats.forEach((report) => {
          if (
            report.type === "remote-inbound-rtp" &&
            typeof (report as { fractionLost?: number }).fractionLost === "number"
          ) {
            loss = Math.max(loss, (report as { fractionLost: number }).fractionLost);
          }
          if (
            report.type === "candidate-pair" &&
            (report as { state?: string }).state === "succeeded" &&
            typeof (report as { currentRoundTripTime?: number }).currentRoundTripTime === "number"
          ) {
            rtt = Math.max(
              rtt,
              ((report as { currentRoundTripTime: number }).currentRoundTripTime) * 1000,
            );
          }
        });
        setFractionLost(loss);
        setRttMs(rtt);
        // Thresholds chosen to match the downgrade observer for a
        // consistent user-facing signal.
        let q: VcConnectionQuality = "good";
        if (loss > 0.12 || rtt > 800) q = "poor";
        else if (loss > 0.05 || rtt > 300) q = "fair";
        setConnectionQuality(q);
      } catch {
        /* getStats not available — leave previous value */
      }
    }, 3_000);
  }, []);

  const startStatsObserver = useCallback(
    (peer: SimplePeer.Instance) => {
      if (statsIntervalRef.current) clearInterval(statsIntervalRef.current);
      let badTicks = 0;
      statsIntervalRef.current = setInterval(async () => {
        try {
          const internal = (peer as unknown as { _pc?: RTCPeerConnection })._pc;
          if (!internal) return;
          const stats = await internal.getStats();
          let lossFraction = 0;
          let rttMs = 0;
          stats.forEach((report) => {
            if (
              report.type === "remote-inbound-rtp" &&
              typeof (report as { fractionLost?: number }).fractionLost === "number"
            ) {
              lossFraction = Math.max(
                lossFraction,
                (report as { fractionLost: number }).fractionLost,
              );
            }
            if (
              report.type === "candidate-pair" &&
              (report as { state?: string }).state === "succeeded" &&
              typeof (report as { currentRoundTripTime?: number }).currentRoundTripTime === "number"
            ) {
              rttMs = Math.max(
                rttMs,
                ((report as { currentRoundTripTime: number }).currentRoundTripTime) * 1000,
              );
            }
          });
          // 12% loss or >800ms RTT for two consecutive samples → downgrade.
          if (lossFraction > 0.12 || rttMs > 800) {
            badTicks += 1;
            if (badTicks >= 2) {
              badTicks = 0;
              if (modality === "video") {
                changeModalityRef.current?.("audio", "high_loss_or_rtt");
              } else if (modality === "audio") {
                changeModalityRef.current?.("chat", "high_loss_or_rtt");
              }
            }
          } else {
            badTicks = 0;
          }
        } catch {
          /* getStats not available — ignore */
        }
      }, 5_000);
    },
    [modality],
  );

  const startBothObservers = useCallback(
    (peer: SimplePeer.Instance) => {
      startStatsObserver(peer);
      startQualityObserver(peer);
    },
    [startStatsObserver, startQualityObserver],
  );

  const changeModalityRef = useRef<((m: VcModality, r?: string) => void) | null>(null);

  const acquireMedia = useCallback(async (m: VcModality): Promise<MediaStream | null> => {
    if (m === "chat") return null;
    const constraints: MediaStreamConstraints = {
      audio: true,
      video: m === "video",
    };
    return await navigator.mediaDevices.getUserMedia(constraints);
  }, []);

  const start = useCallback(async () => {
    if (status !== "idle") return;
    setStatus("permission");
    setErrorMessage(null);
    try {
      const stream = await acquireMedia("video");
      localStreamRef.current = stream;
      setLocalStream(stream);
    } catch (e) {
      try {
        const audio = await acquireMedia("audio");
        localStreamRef.current = audio;
        setLocalStream(audio);
        setModality("audio");
      } catch (e2) {
        setModality("chat");
        setErrorMessage(
          (e2 as Error)?.message ?? "Microphone and camera permission denied; using chat fallback.",
        );
      }
    }
    setStatus("connecting");

    const namespace = opts.socketNamespace ?? DEFAULT_SOCKET_NAMESPACE;
    const sock = io(`${window.location.origin}${namespace}`, {
      path: opts.socketPath ?? DEFAULT_SOCKET_PATH,
      auth: opts.auth,
      transports: ["websocket", "polling"],
      forceNew: true,
    });
    socketRef.current = sock;

    sock.on("connect", () => {
      const event = opts.isInitiator ? "doctor-ready" : "patient-join";
      sock.emit(
        event,
        { roomId: opts.roomId },
        (ack: JoinAck) => {
          if (!ack?.ok) {
            setStatus("failed");
            setErrorMessage(ack?.code ?? "JOIN_FAILED");
            return;
          }
          if (ack.activeModality) setModality(ack.activeModality);
          setStatus(ack.status === "active" ? "active" : "waiting");

          // Doctor-only: when the patient was already waiting at
          // handshake time, capture their socket id (so the very
          // first SDP offer is targeted) AND auto-admit them.
          if (opts.isInitiator && ack.patientWaiting) {
            if (ack.patientSocketId) {
              remoteSocketIdRef.current = ack.patientSocketId;
              setRemotePresent(true);
            }
            sock.emit("admit-patient", { roomId: opts.roomId });
          }
        },
      );
    });

    sock.on("connect_error", (err) => {
      // eslint-disable-next-line no-console
      console.error("[useVcRoom] socket connect_error:", err);
      setErrorMessage(err.message || "Connection failed");
      setStatus("failed");
    });

    sock.on(
      "patient-in-waiting",
      ({ socketId }: { socketId: string | null; role: string; atIso: string }) => {
        if (socketId) remoteSocketIdRef.current = socketId;
        setRemotePresent(true);
        if (opts.isInitiator) {
          socketRef.current?.emit("admit-patient", { roomId: opts.roomId });
        }
      },
    );

    sock.on(
      "session-start",
      ({ initiator, activeModality }: { initiator: "doctor"; activeModality?: VcModality }) => {
        if (sessionStartReceivedRef.current) return;
        sessionStartReceivedRef.current = true;
        if (activeModality) setModality(activeModality);
        if (opts.isInitiator && initiator === "doctor" && !peerRef.current) {
          const peer = buildPeer(true, localStreamRef.current);
          peerRef.current = peer;
          startBothObservers(peer);
        }
      },
    );

    sock.on(
      "webrtc-offer",
      ({ fromSocketId, payload }: { fromSocketId: string; payload: SimplePeer.SignalData }) => {
        remoteSocketIdRef.current = fromSocketId;
        setRemotePresent(true);
        let peer = peerRef.current;
        if (!peer) {
          peer = buildPeer(false, localStreamRef.current);
          peerRef.current = peer;
          startBothObservers(peer);
        }
        peer.signal(payload);
      },
    );

    sock.on(
      "webrtc-answer",
      ({ payload }: { fromSocketId: string; payload: SimplePeer.SignalData }) => {
        peerRef.current?.signal(payload);
      },
    );

    sock.on(
      "ice-candidate",
      ({ payload }: { fromSocketId: string; payload: SimplePeer.SignalData }) => {
        peerRef.current?.signal(payload);
      },
    );

    // Fallback events split by target modality (Task #959 §5).
    sock.on("fallback-to-audio", () => setModality("audio"));
    sock.on("fallback-to-chat", () => setModality("chat"));

    // Server-relayed chat lines from the remote peer.
    sock.on(
      "chat-message",
      ({
        fromSocketId,
        role,
        text,
        atIso,
      }: {
        fromSocketId: string;
        role: "patient" | "doctor";
        text: string;
        atIso: string;
      }) => {
        setChatLog((prev) => [...prev, { socketId: fromSocketId, role, text, atIso }]);
      },
    );

    sock.on(
      "reconnect-attempt",
      ({ socketId }: { socketId: string; role: string }) => {
        remoteSocketIdRef.current = socketId;
        setRemotePresent(true);
        cleanupReconnect();
        setStatus("active");
        if (opts.isInitiator) {
          try {
            peerRef.current?.destroy();
          } catch {
            /* ignore */
          }
          peerRef.current = null;
          const peer = buildPeer(true, localStreamRef.current);
          peerRef.current = peer;
          startBothObservers(peer);
        }
      },
    );

    sock.on("end-session", () => {
      cleanupReconnect();
      setStatus("ended");
      opts.onPeerEndedCall?.();
    });
  }, [acquireMedia, buildPeer, cleanupReconnect, opts, startBothObservers, status]);

  // Watch for unexpected remote stream loss → start countdown UI AND
  // emit `reconnect-attempt` so the server can broker rejoin within
  // its 60s window (Task #959 §5: reconnect contract).
  useEffect(() => {
    if (remoteStream) return;
    if (status !== "active") return;
    setStatus("reconnecting");
    setReconnectSecondsLeft(60);
    // Fire reconnect-attempt to the server. The server validates the
    // window (`reconnect_until_at`) and either re-broadcasts the
    // peer's socketId or returns RECONNECT_WINDOW_EXPIRED.
    const sock = socketRef.current;
    if (sock && opts.roomId) {
      sock.emit(
        "reconnect-attempt",
        { roomId: opts.roomId },
        (ack?: { ok: boolean; code?: string }) => {
          if (ack && !ack.ok) {
            cleanupReconnect();
            setStatus("ended");
            setErrorMessage(ack.code ?? "RECONNECT_FAILED");
          }
        },
      );
    }
    if (reconnectIntervalRef.current) clearInterval(reconnectIntervalRef.current);
    reconnectIntervalRef.current = setInterval(() => {
      setReconnectSecondsLeft((prev) => {
        if (prev == null) return null;
        if (prev <= 1) {
          cleanupReconnect();
          setStatus("ended");
          return null;
        }
        // Re-emit every 5s while the window is open so a transient
        // socket re-connect picks up the rejoin.
        const left = prev - 1;
        if (left > 0 && left % 5 === 0) {
          socketRef.current?.emit("reconnect-attempt", { roomId: opts.roomId });
        }
        return left;
      });
    }, 1000);
    return () => cleanupReconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteStream]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      const stream = localStreamRef.current;
      stream?.getAudioTracks().forEach((t) => (t.enabled = !next));
      return next;
    });
  }, []);

  const toggleVideo = useCallback(() => {
    setVideoOff((prev) => {
      const next = !prev;
      const stream = localStreamRef.current;
      stream?.getVideoTracks().forEach((t) => (t.enabled = !next));
      return next;
    });
  }, []);

  // Chat is the chat-fallback transport. We send the line over the
  // wire and ALSO append it to our local log so the sender sees it
  // immediately (the server only relays to the OTHER side).
  const sendChat = useCallback(
    (text: string) => {
      const trimmed = text.trim().slice(0, 4000);
      if (!trimmed) return;
      const sock = socketRef.current;
      const role: "patient" | "doctor" = opts.isInitiator ? "doctor" : "patient";
      sock?.emit("chat-message", { text: trimmed });
      setChatLog((prev) => [
        ...prev,
        {
          socketId: sock?.id ?? "self",
          role,
          text: trimmed,
          atIso: new Date().toISOString(),
        },
      ]);
    },
    [opts.isInitiator],
  );

  const changeModality = useCallback(
    (next: VcModality, reason = "manual") => {
      const sock = socketRef.current;
      if (next === "audio") sock?.emit("fallback-to-audio", { reason });
      else if (next === "chat") sock?.emit("fallback-to-chat", { reason });
      setModality(next);
      const stream = localStreamRef.current;
      if (stream && next !== "video") {
        stream.getVideoTracks().forEach((t) => {
          t.stop();
          stream.removeTrack(t);
        });
      }
    },
    [],
  );
  changeModalityRef.current = changeModality;

  const admitPatient = useCallback(() => {
    socketRef.current?.emit("admit-patient", { roomId: opts.roomId });
  }, [opts.roomId]);

  const endCall = useCallback(async () => {
    cleanupReconnect();
    socketRef.current?.emit("end-session", { reason: "user_ended" });
    setStatus("ended");
  }, [cleanupReconnect]);

  // Dev/test seam: expose the internal stats observer so Playwright
  // specs can drive it with a stub peer that returns canned getStats()
  // reports. Gated on `import.meta.env.DEV` so the production bundle
  // never carries this hook.
  useEffect(() => {
    if (import.meta.env.DEV) {
      (
        window as unknown as {
          __vcRoomTest?: {
            startStatsObserver: typeof startStatsObserver;
            startBothObservers: typeof startBothObservers;
          };
        }
      ).__vcRoomTest = { startStatsObserver, startBothObservers };
    }
  }, [startStatsObserver, startBothObservers]);

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      try {
        peerRef.current?.destroy();
      } catch {
        /* ignore */
      }
      socketRef.current?.disconnect();
      if (reconnectIntervalRef.current) clearInterval(reconnectIntervalRef.current);
      if (statsIntervalRef.current) clearInterval(statsIntervalRef.current);
      if (qualityIntervalRef.current) clearInterval(qualityIntervalRef.current);
      const stream = localStreamRef.current;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return {
    status,
    modality,
    errorMessage,
    localStream,
    remoteStream,
    muted,
    videoOff,
    remotePresent,
    reconnectSecondsLeft,
    connectionQuality,
    rttMs,
    fractionLost,
    chatLog,
    start,
    toggleMute,
    toggleVideo,
    sendChat,
    changeModality,
    admitPatient,
    endCall,
  };
}
