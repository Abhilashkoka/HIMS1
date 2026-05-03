/**
 * Socket.IO namespace signaller for the VC live room (Task #959 §5).
 *
 * Mounted as namespace `/api/vc/ws` on the existing dashboards
 * Socket.IO server. Clients connect with:
 *
 *     io(`${origin}/api/vc/ws`, {
 *       path: "/api/dashboards/ws",
 *       auth: { token } | { joinToken },
 *     });
 *
 * Wire events:
 *   doctor → server : doctor-ready, admit-patient, webrtc-offer,
 *                     ice-candidate, fallback-to-audio,
 *                     fallback-to-chat, chat-message, end-session,
 *                     reconnect-attempt
 *   patient → server: patient-join, webrtc-answer, ice-candidate,
 *                     fallback-to-audio, fallback-to-chat,
 *                     chat-message, end-session, reconnect-attempt
 *   server → clients: patient-in-waiting, session-start,
 *                     fallback-to-audio, fallback-to-chat,
 *                     chat-message, end-session, reconnect-attempt
 *
 * SDP/ICE payloads are opaque to the server.
 */
import type { Namespace, Socket } from "socket.io";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { verifyToken, type AuthPayload } from "../middleware/auth";
import {
  appendTechnicalIssue,
  clearReconnectWindow,
  endSession,
  getSessionById,
  recordPeerJoin,
  startReconnectWindow,
  transitionTo,
  type VcModality,
} from "../services/vc/sessions";

interface VcSocketPeer {
  roomId: string;
  sessionId: number;
  appointmentId: number;
  role: "patient" | "doctor";
  /** Doctor only — JWT subject. */
  userId: number | null;
}

type VcSocket = Socket & { vcAuth?: VcSocketPeer; vcUser?: AuthPayload };

interface RoomPayload {
  roomId: string;
}

interface SignalPayload {
  toSocketId?: string;
  payload: unknown;
}

interface FallbackReasonPayload {
  reason?: string;
}

interface ChatMessagePayload {
  text: string;
}

async function authenticateVcSocket(socket: VcSocket): Promise<
  | { ok: true; role: "doctor"; user: AuthPayload }
  | { ok: true; role: "patient"; appointmentId: number }
  | { ok: false; reason: string }
> {
  const authObj = socket.handshake.auth ?? {};
  const queryObj = socket.handshake.query ?? {};
  const jwt =
    (authObj as Record<string, unknown>)["token"] ??
    (queryObj as Record<string, unknown>)["token"];
  const joinToken =
    (authObj as Record<string, unknown>)["joinToken"] ??
    (queryObj as Record<string, unknown>)["joinToken"];

  if (typeof jwt === "string" && jwt.length > 0) {
    try {
      const payload = verifyToken(jwt);
      return { ok: true, role: "doctor", user: payload };
    } catch {
      return { ok: false, reason: "INVALID_TOKEN" };
    }
  }
  if (typeof joinToken === "string" && joinToken.length > 0) {
    const found = await db.execute<{
      id: number;
      status: string;
      join_token_expires_at: string | null;
    }>(sql`
      SELECT id, status, join_token_expires_at
        FROM vc_appointments
       WHERE join_token = ${joinToken}
       LIMIT 1;
    `);
    const row = found.rows[0];
    if (!row) return { ok: false, reason: "INVALID_JOIN_TOKEN" };
    if (row.status === "cancelled") return { ok: false, reason: "APPOINTMENT_CANCELLED" };
    if (
      row.join_token_expires_at &&
      new Date(row.join_token_expires_at).getTime() < Date.now()
    ) {
      return { ok: false, reason: "JOIN_TOKEN_EXPIRED" };
    }
    return { ok: true, role: "patient", appointmentId: Number(row.id) };
  }
  return { ok: false, reason: "AUTH_REQUIRED" };
}

export function attachVcSignaller(ns: Namespace): void {
  ns.use(async (socket, next) => {
    const result = await authenticateVcSocket(socket as VcSocket);
    if (!result.ok) {
      next(new Error(result.reason));
      return;
    }
    if (result.role === "doctor") {
      (socket as VcSocket).vcUser = result.user;
    } else {
      (socket as VcSocket).vcAuth = {
        roomId: "",
        sessionId: 0,
        appointmentId: result.appointmentId,
        role: "patient",
        userId: null,
      };
    }
    next();
  });

  ns.on("connection", (rawSocket) => {
    const socket = rawSocket as VcSocket;

    // ── doctor-ready ────────────────────────────────────────────────
    socket.on("doctor-ready", async (payload: RoomPayload, ack?: (r: unknown) => void) => {
      try {
        if (!socket.vcUser) {
          ack?.({ ok: false, code: "NOT_DOCTOR" });
          return;
        }
        if (!payload?.roomId) {
          ack?.({ ok: false, code: "ROOM_REQUIRED" });
          return;
        }
        const session = await getSessionByRoomId(payload.roomId);
        if (!session) {
          ack?.({ ok: false, code: "ROOM_NOT_FOUND" });
          return;
        }
        if (
          session.status === "completed" ||
          session.status === "dropped" ||
          session.status === "no_show"
        ) {
          ack?.({ ok: false, code: "SESSION_TERMINATED" });
          return;
        }
        const allowed = await isDoctorBoundToAppointment(
          session.appointmentId,
          socket.vcUser,
        );
        if (!allowed) {
          ack?.({ ok: false, code: "FORBIDDEN" });
          return;
        }

        socket.vcAuth = {
          roomId: session.roomId,
          sessionId: session.id,
          appointmentId: session.appointmentId,
          role: "doctor",
          userId: socket.vcUser.userId,
        };
        await socket.join(session.roomId);
        const updated = await recordPeerJoin(session.id, "doctor");
        if (session.reconnectUntilAt) await clearReconnectWindow(session.id);

        // Resolve the patient's currently-connected socket so the
        // doctor can target SDP at it. Without this, the doctor's
        // peer.on('signal') has no `remoteSocketIdRef` and the offer
        // is dropped → patient-first call deadlock.
        let patientSocketId: string | null = null;
        if (updated?.patientJoinedAt) {
          for (const [, s] of ns.sockets) {
            const sa = (s as VcSocket).vcAuth;
            if (sa?.role === "patient" && sa.sessionId === session.id) {
              patientSocketId = s.id;
              break;
            }
          }
          socket.emit("patient-in-waiting", {
            socketId: patientSocketId,
            role: "patient",
            atIso: updated.patientJoinedAt.toISOString(),
          });
        }

        ack?.({
          ok: true,
          sessionId: session.id,
          status: updated?.status ?? session.status,
          activeModality: updated?.activeModality ?? session.activeModality,
          socketId: socket.id,
          patientWaiting: !!updated?.patientJoinedAt,
          patientSocketId,
        });

        if (updated?.status === "active") {
          ns.to(session.roomId).emit("session-start", {
            sessionId: session.id,
            initiator: "doctor",
            atIso: new Date().toISOString(),
            activeModality: updated.activeModality,
          });
        }
      } catch (e) {
        console.error("[vc/ws] doctor-ready failed:", e);
        ack?.({ ok: false, code: "INTERNAL" });
      }
    });

    // ── patient-join ────────────────────────────────────────────────
    socket.on("patient-join", async (payload: RoomPayload, ack?: (r: unknown) => void) => {
      try {
        const expectedAppt = socket.vcAuth?.appointmentId;
        if (!expectedAppt || socket.vcAuth?.role !== "patient") {
          ack?.({ ok: false, code: "NOT_PATIENT" });
          return;
        }
        if (!payload?.roomId) {
          ack?.({ ok: false, code: "ROOM_REQUIRED" });
          return;
        }
        const session = await getSessionByRoomId(payload.roomId);
        if (!session) {
          ack?.({ ok: false, code: "ROOM_NOT_FOUND" });
          return;
        }
        if (session.appointmentId !== expectedAppt) {
          ack?.({ ok: false, code: "FORBIDDEN" });
          return;
        }
        if (
          session.status === "completed" ||
          session.status === "dropped" ||
          session.status === "no_show"
        ) {
          ack?.({ ok: false, code: "SESSION_TERMINATED" });
          return;
        }

        socket.vcAuth = {
          roomId: session.roomId,
          sessionId: session.id,
          appointmentId: session.appointmentId,
          role: "patient",
          userId: null,
        };
        await socket.join(session.roomId);
        const updated = await recordPeerJoin(session.id, "patient");
        if (session.reconnectUntilAt) await clearReconnectWindow(session.id);

        socket.to(session.roomId).emit("patient-in-waiting", {
          socketId: socket.id,
          role: "patient",
          atIso: new Date().toISOString(),
        });

        ack?.({
          ok: true,
          sessionId: session.id,
          status: updated?.status ?? session.status,
          activeModality: updated?.activeModality ?? session.activeModality,
          socketId: socket.id,
        });

        if (updated?.status === "active") {
          ns.to(session.roomId).emit("session-start", {
            sessionId: session.id,
            initiator: "doctor",
            atIso: new Date().toISOString(),
            activeModality: updated.activeModality,
          });
        }
      } catch (e) {
        console.error("[vc/ws] patient-join failed:", e);
        ack?.({ ok: false, code: "INTERNAL" });
      }
    });

    // ── admit-patient: also flips the waiting_room row so the
    //    patient's waiting-room poll surfaces the admitted state.
    socket.on("admit-patient", async (_payload: RoomPayload | undefined, ack?: (r: unknown) => void) => {
      const auth = socket.vcAuth;
      if (!auth || auth.role !== "doctor") {
        ack?.({ ok: false, code: "NOT_DOCTOR" });
        return;
      }
      const cur = await getSessionById(auth.sessionId);
      if (!cur) {
        ack?.({ ok: false, code: "SESSION_NOT_FOUND" });
        return;
      }
      if (cur.status === "waiting") {
        if (!cur.patientJoinedAt) {
          ack?.({ ok: false, code: "NO_PATIENT_PRESENT" });
          return;
        }
        const promoted = await transitionTo(auth.sessionId, "active");
        if (!promoted) {
          ack?.({ ok: false, code: "INVALID_TRANSITION" });
          return;
        }
      }
      // Bridge waiting-room row → admitted so the patient portal poll
      // sees the transition without a separate REST round-trip.
      await db.execute(sql`
        UPDATE vc_waiting_room
           SET status = 'admitted',
               admitted_at = COALESCE(admitted_at, NOW()),
               updated_at = NOW()
         WHERE appointment_id = ${cur.appointmentId}
           AND status = 'waiting';
      `);
      const after = await getSessionById(auth.sessionId);
      ns.to(auth.roomId).emit("session-start", {
        sessionId: auth.sessionId,
        initiator: "doctor",
        atIso: new Date().toISOString(),
        activeModality: after?.activeModality ?? cur.activeModality,
      });
      ack?.({ ok: true, status: after?.status ?? "active" });
    });

    // ── WebRTC signalling relay ─────────────────────────────────────
    socket.on("webrtc-offer", (data: SignalPayload) =>
      relaySignal(socket, "webrtc-offer", data),
    );
    socket.on("webrtc-answer", (data: SignalPayload) =>
      relaySignal(socket, "webrtc-answer", data),
    );
    socket.on("ice-candidate", (data: SignalPayload) =>
      relaySignal(socket, "ice-candidate", data),
    );

    // ── fallback-to-audio: video → audio downgrade ──────────────────
    socket.on(
      "fallback-to-audio",
      (data: FallbackReasonPayload, ack?: (r: unknown) => void) =>
        handleFallback(socket, ns, "audio", data?.reason, ack),
    );

    // ── fallback-to-chat: audio (or video) → chat downgrade ─────────
    socket.on(
      "fallback-to-chat",
      (data: FallbackReasonPayload, ack?: (r: unknown) => void) =>
        handleFallback(socket, ns, "chat", data?.reason, ack),
    );

    // ── chat-message: real chat fallback relay ──────────────────────
    socket.on("chat-message", (data: ChatMessagePayload, ack?: (r: unknown) => void) => {
      const auth = socket.vcAuth;
      if (!auth) {
        ack?.({ ok: false, code: "NOT_JOINED" });
        return;
      }
      const text = String(data?.text ?? "").slice(0, 4000).trim();
      if (!text) {
        ack?.({ ok: false, code: "EMPTY_MESSAGE" });
        return;
      }
      socket.to(auth.roomId).emit("chat-message", {
        fromSocketId: socket.id,
        role: auth.role,
        text,
        atIso: new Date().toISOString(),
      });
      ack?.({ ok: true });
    });

    // ── reconnect-attempt: rejoin within 60s window ─────────────────
    socket.on(
      "reconnect-attempt",
      async (payload: RoomPayload, ack?: (r: unknown) => void) => {
        try {
          if (!payload?.roomId) {
            ack?.({ ok: false, code: "ROOM_REQUIRED" });
            return;
          }
          const session = await getSessionByRoomId(payload.roomId);
          if (!session) {
            ack?.({ ok: false, code: "ROOM_NOT_FOUND" });
            return;
          }
          // Enforce reconnect window: only allow rejoin while the
          // 60s grace period is still open. The janitor flips lapsed
          // rows to `dropped` separately, but a live request can race
          // ahead of the janitor — bail explicitly.
          if (session.status === "completed" || session.status === "dropped" || session.status === "no_show") {
            ack?.({ ok: false, code: "SESSION_TERMINATED" });
            return;
          }
          if (
            session.reconnectUntilAt &&
            session.reconnectUntilAt.getTime() < Date.now()
          ) {
            ack?.({ ok: false, code: "RECONNECT_WINDOW_EXPIRED" });
            return;
          }
          if (socket.vcUser) {
            const allowed = await isDoctorBoundToAppointment(
              session.appointmentId,
              socket.vcUser,
            );
            if (!allowed) {
              ack?.({ ok: false, code: "FORBIDDEN" });
              return;
            }
            socket.vcAuth = {
              roomId: session.roomId,
              sessionId: session.id,
              appointmentId: session.appointmentId,
              role: "doctor",
              userId: socket.vcUser.userId,
            };
          } else if (
            socket.vcAuth?.role === "patient" &&
            socket.vcAuth.appointmentId === session.appointmentId
          ) {
            socket.vcAuth = {
              ...socket.vcAuth,
              roomId: session.roomId,
              sessionId: session.id,
            };
          } else {
            ack?.({ ok: false, code: "FORBIDDEN" });
            return;
          }
          await socket.join(session.roomId);
          await clearReconnectWindow(session.id);
          socket.to(session.roomId).emit("reconnect-attempt", {
            socketId: socket.id,
            role: socket.vcAuth?.role ?? null,
          });
          ack?.({ ok: true, sessionId: session.id, status: session.status });
        } catch (e) {
          console.error("[vc/ws] reconnect-attempt failed:", e);
          ack?.({ ok: false, code: "INTERNAL" });
        }
      },
    );

    // ── end-session: terminal transition ────────────────────────────
    socket.on("end-session", async (data: { reason?: string }, ack?: (r: unknown) => void) => {
      const auth = socket.vcAuth;
      if (!auth) {
        ack?.({ ok: false, code: "NOT_JOINED" });
        return;
      }
      const reason =
        auth.role === "patient" ? "patient_ended" : "doctor_ended";
      const r = await endSession({
        sessionId: auth.sessionId,
        reason,
        endedByUserId: auth.userId,
      });
      if (!r.ok) {
        ack?.({ ok: false, code: r.reason });
        return;
      }
      ns.to(auth.roomId).emit("end-session", {
        reason: data?.reason ?? reason,
        sessionId: auth.sessionId,
      });
      ack?.({ ok: true });
    });

    socket.on("disconnect", async () => {
      const auth = socket.vcAuth;
      if (!auth) return;
      const cur = await getSessionById(auth.sessionId);
      if (cur && (cur.status === "active" || cur.status === "waiting")) {
        await startReconnectWindow(auth.sessionId, 60);
      }
    });
  });
}

async function handleFallback(
  socket: VcSocket,
  ns: Namespace,
  target: VcModality,
  reason: string | undefined,
  ack: ((r: unknown) => void) | undefined,
): Promise<void> {
  try {
    const auth = socket.vcAuth;
    if (!auth) {
      ack?.({ ok: false, code: "NOT_JOINED" });
      return;
    }
    const cur = await getSessionById(auth.sessionId);
    if (!cur) {
      ack?.({ ok: false, code: "SESSION_NOT_FOUND" });
      return;
    }
    if (cur.activeModality === target) {
      ack?.({ ok: true, modality: target });
      return;
    }
    await appendTechnicalIssue(auth.sessionId, {
      reason: reason ?? "client_request",
      from: cur.activeModality,
      to: target,
    });
    const event = target === "audio" ? "fallback-to-audio" : "fallback-to-chat";
    ns.to(auth.roomId).emit(event, {
      modality: target,
      reason: reason ?? "client_request",
    });
    ack?.({ ok: true, modality: target });
  } catch (e) {
    console.error("[vc/ws] fallback failed:", e);
    ack?.({ ok: false, code: "INTERNAL" });
  }
}

function relaySignal(socket: VcSocket, event: string, data: SignalPayload): void {
  const auth = socket.vcAuth;
  if (!auth) return;
  if (data?.toSocketId) {
    socket.to(data.toSocketId).emit(event, {
      fromSocketId: socket.id,
      payload: data.payload,
    });
  } else {
    socket.to(auth.roomId).emit(event, {
      fromSocketId: socket.id,
      payload: data.payload,
    });
  }
}

async function getSessionByRoomId(roomId: string) {
  const found = await db.execute(sql`
    SELECT * FROM vc_sessions WHERE room_id = ${roomId} LIMIT 1;
  `);
  const row = found.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: Number(row["id"]),
    orgId: Number(row["org_id"]),
    branchId: row["branch_id"] == null ? null : Number(row["branch_id"]),
    appointmentId: Number(row["appointment_id"]),
    roomId: String(row["room_id"]),
    status: String(row["status"]),
    activeModality: String(row["active_modality"] ?? "video") as VcModality,
    reconnectUntilAt: row["reconnect_until_at"]
      ? new Date(row["reconnect_until_at"] as string)
      : null,
  };
}

async function isDoctorBoundToAppointment(
  appointmentId: number,
  user: AuthPayload,
): Promise<boolean> {
  if (user.role === "super_admin") return true;
  const r = await db.execute<{ doctor_id: number }>(sql`
    SELECT doctor_id FROM vc_appointments
     WHERE id = ${appointmentId}
     LIMIT 1;
  `);
  const docId = r.rows[0]?.doctor_id;
  return docId != null && Number(docId) === Number(user.userId);
}

/**
 * Reconnect-window janitor. Flips sessions whose `reconnect_until_at`
 * has lapsed to `dropped` so the row doesn't stay live forever.
 */
export function startVcReconnectJanitor(intervalMs = 15_000): NodeJS.Timeout {
  return setInterval(async () => {
    try {
      const stale = await db.execute<{ id: number }>(sql`
        SELECT id FROM vc_sessions
         WHERE reconnect_until_at IS NOT NULL
           AND reconnect_until_at < NOW()
           AND status IN ('waiting','active');
      `);
      for (const row of stale.rows) {
        await transitionTo(Number(row.id), "dropped", { failureReason: "network_dropped" });
        await clearReconnectWindow(Number(row.id));
      }
    } catch (e) {
      console.error("[vc/ws] reconnect janitor failed:", e);
    }
  }, intervalMs);
}
