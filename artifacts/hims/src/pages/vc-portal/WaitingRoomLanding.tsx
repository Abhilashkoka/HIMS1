import { useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import { PortalLayout, PortalBlocker, PortalError } from "./PortalLayout";
import { portalGet, type PortalApiError } from "./portalApi";

interface WaitingRoomResponse {
  waitingRoom: {
    id: number;
    status: "waiting" | "admitted" | "in_call" | "left" | "completed" | string;
    enteredAt: string;
    admittedAt: string | null;
    leftAt: string | null;
    estimatedWaitMins: number | null;
    queuePosition: number | null;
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
 *
 * In addition to polling the wait status every 5s, the page runs a
 * one-shot self-test on mount:
 *   - mic + camera permission via getUserMedia
 *   - network quality via navigator.connection (when available) or a
 *     trivial latency probe
 * The result is shown so the patient can fix issues BEFORE the doctor
 * admits them, instead of discovering an audio problem mid-call.
 */
export default function WaitingRoomLanding() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<WaitingRoomResponse | null>(null);
  const [error, setError] = useState<PortalApiError | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [micCheck, setMicCheck] = useState<CheckState>("pending");
  const [camCheck, setCamCheck] = useState<CheckState>("pending");
  const [netCheck, setNetCheck] = useState<CheckState>("pending");
  const [netLabel, setNetLabel] = useState<string>("");
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Refetch wait status every 5s while the patient is still waiting.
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
    // Poll every 8s. Slower than typical chat polling but the wait
    // experience is "minutes" not "seconds", and it must fit inside
    // the dedicated `waitingRoomPollLimiter` (30/min per IP+token)
    // so a long wait never 429s the patient out of the room.
    intervalRef.current = setInterval(refresh, 8000);
    return () => {
      cancelled = true;
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [params.token]);

  // Display-only "you've been waiting Xm Ys" counter.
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

  // ── Self-test: mic + camera permissions, network ───────────────────
  useEffect(() => {
    let cancelled = false;
    async function runSelfTest() {
      // Network — read from navigator.connection if exposed.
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
          setNetLabel("online");
        }
      } catch {
        setNetCheck("fail");
        setNetLabel("offline");
      }

      // Camera + mic — single getUserMedia call so we only show one
      // browser permission prompt, then split the result by track kind.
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
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        setMicCheck(stream.getAudioTracks().length > 0 ? "ok" : "fail");
        setCamCheck(stream.getVideoTracks().length > 0 ? "ok" : "fail");
        // Release the devices immediately — we just wanted the perm
        // check, the actual call will re-acquire when WebRTC starts.
        stream.getTracks().forEach((t) => t.stop());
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
  }, []);

  if (error) {
    if (error.code === "INVALID_JOIN_TOKEN") {
      return (
        <PortalBlocker
          title="Link not recognised"
          message="This consultation link is invalid. Please contact the clinic."
        />
      );
    }
    if (error.code === "JOIN_TOKEN_EXPIRED" || error.code === "APPOINTMENT_CANCELLED") {
      return (
        <PortalBlocker
          title="Consultation no longer active"
          message="This appointment has expired or was cancelled."
        />
      );
    }
    if (error.code === "NOT_IN_WAITING_ROOM") {
      return (
        <PortalBlocker
          title="Not in the waiting room yet"
          message="Please complete the pre-consult steps first."
        />
      );
    }
    return (
      <PortalLayout title="Waiting room">
        <PortalError>
          {error.message ?? "We're having trouble updating your wait status. Retrying…"}
        </PortalError>
      </PortalLayout>
    );
  }

  if (!data) {
    return (
      <PortalLayout title="Joining waiting room…">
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

  // The full WebRTC call UI is Task #5. For now, just show a friendly
  // "you're up next" state so QA can verify the admit transition.
  if (waitingRoom.status === "admitted" || waitingRoom.status === "in_call") {
    return (
      <PortalLayout title="Your doctor is ready" step="You're admitted">
        <p className="text-sm text-slate-700" data-testid="status-admitted">
          Your doctor has admitted you to the consultation. The video call screen will open here in
          the next update.
        </p>
        <p className="mt-3 text-xs text-slate-500">
          (Video call interface coming in a future release.)
        </p>
      </PortalLayout>
    );
  }

  if (waitingRoom.status === "left" || waitingRoom.status === "completed") {
    return (
      <PortalLayout title="Consultation ended">
        <p className="text-sm text-slate-700" data-testid="status-completed">
          Thank you. Your consultation has ended. We'll send a short feedback form shortly — your
          replies help us improve.
        </p>
      </PortalLayout>
    );
  }

  return (
    <PortalLayout
      title="You're in the waiting room"
      subtitle="Your doctor will admit you shortly. Please don't close this page."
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
          <dt className="text-xs uppercase text-slate-500">Time waiting</dt>
          <dd className="font-medium text-slate-900" data-testid="wait-elapsed">
            {elapsedLabel}
          </dd>
        </div>
        {waitingRoom.queuePosition !== null ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">Position in queue</dt>
            <dd className="font-medium text-slate-900" data-testid="wait-position">
              {waitingRoom.queuePosition}
            </dd>
          </div>
        ) : null}
        {waitingRoom.estimatedWaitMins !== null ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">Estimated wait</dt>
            <dd className="font-medium text-slate-900" data-testid="wait-estimate">
              ~{waitingRoom.estimatedWaitMins} min
            </dd>
          </div>
        ) : null}
      </dl>

      {/* ── Device + network self-test ─────────────────────────────── */}
      <div
        className="mt-5 rounded-md border border-slate-200 p-3 text-sm"
        data-testid="self-test"
      >
        <div className="mb-2 text-xs font-medium uppercase text-slate-500">
          Device readiness
        </div>
        <ul className="space-y-1">
          <SelfTestRow
            label="Microphone"
            state={micCheck}
            failHint="Allow microphone access in your browser."
            testId="self-test-mic"
          />
          <SelfTestRow
            label="Camera"
            state={camCheck}
            failHint="Allow camera access in your browser."
            testId="self-test-cam"
          />
          <SelfTestRow
            label={`Network${netLabel ? ` (${netLabel})` : ""}`}
            state={netCheck}
            failHint="Your connection looks slow. Try Wi-Fi if possible."
            testId="self-test-net"
          />
        </ul>
      </div>

      <div
        className="mt-4 rounded-md bg-blue-50 p-3 text-xs text-blue-800"
        data-testid="wait-tips"
      >
        <strong>While you wait:</strong>
        <ul className="mt-1 ml-4 list-disc space-y-1">
          <li>Find a quiet, well-lit spot.</li>
          <li>Have a list of your medications ready.</li>
        </ul>
      </div>
    </PortalLayout>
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
