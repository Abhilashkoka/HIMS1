import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { useTranslation } from "react-i18next";
import { PortalLayout, PortalBlocker, PortalError } from "./PortalLayout";
import { portalGet, type PortalApiError } from "./portalApi";
import { useVcRoom } from "../vc/useVcRoom";

interface WaitingRoomResponse {
  waitingRoom: {
    id: number;
    status: "waiting" | "admitted" | "in_call" | "left" | "completed" | string;
    enteredAt: string;
    admittedAt: string | null;
    leftAt: string | null;
    estimatedWaitMins: number | null;
    queuePosition: number | null;
    /** Filled in once the doctor has started the live session. */
    roomId: string | null;
    /** ICE servers + socket coordinates for the patient's WebRTC PeerConnection. */
    iceServers?: Array<{ urls: string[] | string; username?: string; credential?: string }>;
    socketPath?: string;
    socketNamespace?: string;
  };
  appointment: {
    id: number;
    scheduledAt: string;
    status: string;
  };
  doctor: {
    displayName: string;
    specialization: string;
    photoUrl: string | null;
  } | null;
}

type CheckState = "pending" | "running" | "ok" | "fail";

/**
 * Post-OTP landing page where the patient waits for the doctor to
 * admit them.
 */
export default function WaitingRoomLanding() {
  const params = useParams<{ token: string }>();
  const { t } = useTranslation();
  const [data, setData] = useState<WaitingRoomResponse | null>(null);
  const [error, setError] = useState<PortalApiError | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [micCheck, setMicCheck] = useState<CheckState>("pending");
  const [camCheck, setCamCheck] = useState<CheckState>("pending");
  const [netCheck, setNetCheck] = useState<CheckState>("pending");
  const [netLabel, setNetLabel] = useState<string>("");
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      try {
        const r = await portalGet<WaitingRoomResponse>(
          `api/public/vc/waiting-room/${params.token}`,
        );
        if (cancelled) return;
        setData(r);
        setError(null);
      } catch (e) {
        if (cancelled) return;
        setError(e as PortalApiError);
      }
    }
    refresh();
    intervalRef.current = setInterval(refresh, 8000);
    return () => {
      cancelled = true;
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [params.token]);

  useEffect(() => {
    if (!data?.waitingRoom?.enteredAt) return;
    const start = new Date(data.waitingRoom.enteredAt).getTime();
    function tick() {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    }
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [data?.waitingRoom?.enteredAt]);

  useEffect(() => {
    let cancelled = false;
    async function runSelfTest() {
      try {
        const conn = (
          navigator as Navigator & {
            connection?: { effectiveType?: string; downlink?: number };
          }
        ).connection;
        if (conn?.effectiveType) {
          const eff = conn.effectiveType;
          setNetLabel(eff);
          setNetCheck(["4g", "5g"].includes(eff) ? "ok" : "fail");
        } else {
          setNetCheck("ok");
          setNetLabel(t("portal.waiting.netOnline"));
        }
      } catch {
        setNetCheck("fail");
        setNetLabel(t("portal.waiting.netOffline"));
      }

      setMicCheck("running");
      setCamCheck("running");
      if (!navigator.mediaDevices?.getUserMedia) {
        if (!cancelled) {
          setMicCheck("fail");
          setCamCheck("fail");
        }
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: true,
        });
        if (cancelled) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        setMicCheck(stream.getAudioTracks().length > 0 ? "ok" : "fail");
        setCamCheck(stream.getVideoTracks().length > 0 ? "ok" : "fail");
        stream.getTracks().forEach((tr) => tr.stop());
      } catch {
        if (cancelled) return;
        setMicCheck("fail");
        setCamCheck("fail");
      }
    }
    runSelfTest();
    return () => {
      cancelled = true;
    };
  }, [t]);

  if (error) {
    if (error.code === "INVALID_JOIN_TOKEN") {
      return (
        <PortalBlocker
          title={t("portal.blocker.linkNotRecognisedTitle")}
          message={t("portal.blocker.linkNotRecognisedShort")}
        />
      );
    }
    if (error.code === "JOIN_TOKEN_EXPIRED" || error.code === "APPOINTMENT_CANCELLED") {
      return (
        <PortalBlocker
          title={t("portal.blocker.consultationNotActiveTitle")}
          message={t("portal.blocker.consultationNotActiveMessage")}
        />
      );
    }
    if (error.code === "NOT_IN_WAITING_ROOM") {
      return (
        <PortalBlocker
          title={t("portal.blocker.notInWaitingTitle")}
          message={t("portal.blocker.notInWaitingMessage")}
        />
      );
    }
    return (
      <PortalLayout title={t("portal.waiting.title")}>
        <PortalError>{error.message ?? t("portal.waiting.errorMsg")}</PortalError>
      </PortalLayout>
    );
  }

  if (!data) {
    return (
      <PortalLayout title={t("portal.waiting.joiningTitle")}>
        <div className="flex justify-center py-6" data-testid="waiting-loading" aria-busy="true">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      </PortalLayout>
    );
  }

  const { waitingRoom, doctor } = data;
  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  const elapsedLabel = `${mins}m ${secs.toString().padStart(2, "0")}s`;

  if (waitingRoom.roomId) {
    return (
      <PortalLayout title={t("portal.waiting.connectedTitle")} step={t("portal.waiting.connectedStep")}>
        <PatientCallStage
          token={params.token}
          roomId={waitingRoom.roomId}
          doctorName={doctor?.displayName ?? t("portal.waiting.defaultDoctor")}
          iceServers={waitingRoom.iceServers}
          socketPath={waitingRoom.socketPath}
          socketNamespace={waitingRoom.socketNamespace}
        />
      </PortalLayout>
    );
  }

  if (waitingRoom.status === "left" || waitingRoom.status === "completed") {
    return (
      <PortalLayout title={t("portal.waiting.endedTitle")}>
        <p className="text-sm text-slate-700" data-testid="status-completed">
          {t("portal.waiting.endedMessage")}
        </p>
      </PortalLayout>
    );
  }

  return (
    <PortalLayout
      title={t("portal.waiting.mainTitle")}
      subtitle={t("portal.waiting.mainSubtitle")}
    >
      {doctor ? (
        <div
          className="mb-3 flex items-center gap-3 rounded-md bg-slate-50 p-3 text-sm"
          data-testid="waiting-doctor-card"
        >
          {doctor.photoUrl ? (
            <img
              src={doctor.photoUrl}
              alt=""
              className="h-10 w-10 rounded-full object-cover"
              data-testid="waiting-doctor-photo"
            />
          ) : (
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-300 text-sm font-medium text-slate-700"
              aria-hidden
              data-testid="waiting-doctor-initials"
            >
              {doctor.displayName
                .replace(/^Dr\.\s*/i, "")
                .split(/\s+/)
                .map((p) => p[0])
                .filter(Boolean)
                .slice(0, 2)
                .join("")
                .toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="truncate font-medium text-slate-900">{doctor.displayName}</div>
            <div className="truncate text-xs text-slate-500">{doctor.specialization}</div>
          </div>
        </div>
      ) : null}

      <dl className="space-y-3 text-sm">
        <div>
          <dt className="text-xs uppercase text-slate-500">{t("portal.waiting.timeWaiting")}</dt>
          <dd className="font-medium text-slate-900" data-testid="wait-elapsed">
            {elapsedLabel}
          </dd>
        </div>
        {waitingRoom.queuePosition !== null ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">{t("portal.waiting.queuePosition")}</dt>
            <dd className="font-medium text-slate-900" data-testid="wait-position">
              {waitingRoom.queuePosition}
            </dd>
          </div>
        ) : null}
        {waitingRoom.estimatedWaitMins !== null ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">{t("portal.waiting.estimatedWait")}</dt>
            <dd className="font-medium text-slate-900" data-testid="wait-estimate">
              {t("portal.waiting.estimatedWaitValue", { mins: waitingRoom.estimatedWaitMins })}
            </dd>
          </div>
        ) : null}
      </dl>

      <div
        className="mt-5 rounded-md border border-slate-200 p-3 text-sm"
        data-testid="self-test"
      >
        <div className="mb-2 text-xs font-medium uppercase text-slate-500">
          {t("portal.waiting.deviceReadiness")}
        </div>
        <ul className="space-y-1">
          <SelfTestRow
            label={t("portal.waiting.mic")}
            state={micCheck}
            failHint={t("portal.waiting.micFailHint")}
            testId="self-test-mic"
          />
          <SelfTestRow
            label={t("portal.waiting.cam")}
            state={camCheck}
            failHint={t("portal.waiting.camFailHint")}
            testId="self-test-cam"
          />
          <SelfTestRow
            label={
              netLabel
                ? t("portal.waiting.networkWithLabel", { label: netLabel })
                : t("portal.waiting.network")
            }
            state={netCheck}
            failHint={t("portal.waiting.netFailHint")}
            testId="self-test-net"
          />
        </ul>
      </div>

      <div
        className="mt-4 rounded-md bg-blue-50 p-3 text-xs text-blue-800"
        data-testid="wait-tips"
      >
        <strong>{t("portal.waiting.tipsHeader")}</strong>
        <ul className="mt-1 ml-4 list-disc space-y-1">
          <li>{t("portal.waiting.tip1")}</li>
          <li>{t("portal.waiting.tip2")}</li>
        </ul>
      </div>
    </PortalLayout>
  );
}

function PatientCallStage({
  token,
  roomId,
  doctorName,
  iceServers,
  socketPath,
  socketNamespace,
}: {
  token: string;
  roomId: string;
  doctorName: string;
  iceServers?: Array<{ urls: string[] | string; username?: string; credential?: string }>;
  socketPath?: string;
  socketNamespace?: string;
}) {
  const { t } = useTranslation();
  const room = useVcRoom({
    roomId,
    auth: { joinToken: token },
    isInitiator: false,
    iceServers,
    socketPath,
    socketNamespace,
  });
  useEffect(() => {
    void room.start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const remoteRef = useRef<HTMLVideoElement>(null);
  const localRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (remoteRef.current) remoteRef.current.srcObject = room.remoteStream;
  }, [room.remoteStream]);
  useEffect(() => {
    if (localRef.current) localRef.current.srcObject = room.localStream;
  }, [room.localStream]);

  return (
    <div className="space-y-3" data-testid="patient-call-stage">
      <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
        {room.remoteStream ? (
          <video
            ref={remoteRef}
            className="h-full w-full object-cover"
            autoPlay
            playsInline
            data-testid="patient-remote-video"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-slate-300">
            {room.status === "reconnecting" ? (
              <span data-testid="patient-reconnect">
                {t("portal.waiting.reconnecting", { seconds: room.reconnectSecondsLeft ?? 0 })}
              </span>
            ) : room.status === "ended" ? (
              <span data-testid="patient-call-ended">{t("portal.waiting.callEnded")}</span>
            ) : (
              <span>{t("portal.waiting.connectingTo", { doctor: doctorName })}</span>
            )}
          </div>
        )}
        {room.localStream ? (
          <video
            ref={localRef}
            muted
            autoPlay
            playsInline
            className="absolute bottom-2 right-2 h-24 w-32 rounded border border-white/40 object-cover"
            data-testid="patient-local-video"
          />
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        <button
          type="button"
          onClick={room.toggleMute}
          className="rounded border px-2 py-1"
          data-testid="patient-toggle-mute"
        >
          {room.muted ? t("portal.waiting.unmute") : t("portal.waiting.mute")}
        </button>
        <button
          type="button"
          onClick={room.toggleVideo}
          className="rounded border px-2 py-1"
          data-testid="patient-toggle-video"
        >
          {room.videoOff ? t("portal.waiting.showVideo") : t("portal.waiting.hideVideo")}
        </button>
        <button
          type="button"
          onClick={() => void room.endCall()}
          className="ml-auto rounded bg-red-600 px-2 py-1 text-white"
          data-testid="patient-end-call"
        >
          {t("portal.waiting.leaveCall")}
        </button>
      </div>
      <p className="text-xs text-slate-500" data-testid="patient-call-status">
        {t("portal.waiting.callStatus", { status: room.status, mode: room.modality })}
      </p>
    </div>
  );
}

function SelfTestRow({
  label,
  state,
  failHint,
  testId,
}: {
  label: string;
  state: CheckState;
  failHint: string;
  testId: string;
}) {
  const dot =
    state === "ok"
      ? "bg-green-500"
      : state === "fail"
        ? "bg-red-500"
        : state === "running"
          ? "bg-amber-500 animate-pulse"
          : "bg-slate-300";
  return (
    <li className="flex items-start gap-2" data-testid={testId} data-state={state}>
      <span className={`mt-1.5 inline-block h-2 w-2 rounded-full ${dot}`} aria-hidden />
      <span className="flex-1">
        <span className="text-slate-800">{label}</span>
        {state === "fail" ? (
          <span className="ml-2 text-xs text-red-600">{failHint}</span>
        ) : null}
      </span>
    </li>
  );
}
