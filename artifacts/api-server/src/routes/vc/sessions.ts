/**
 * VC live-session REST router (Task #959 §5–§6).
 *
 * Five endpoints power the doctor-side consultation room:
 *   POST /api/vc/sessions/:appointmentId/start      → start or resume
 *   POST /api/vc/sessions/:id/end                   → terminal transition
 *   POST /api/vc/sessions/:id/recording-chunk       → raw WAV upload
 *   POST /api/vc/sessions/:id/recording-finalize    → stitch + checksum
 *   GET  /api/vc/sessions/:id                       → state poll
 *
 * The chunk endpoint takes raw `audio/wav` bytes (not multipart) so
 * the browser can `fetch(blob)` the recorder output directly without
 * an extra base64 hop. A 5 MiB ceiling is enforced via
 * `express.raw({ limit })` to match `recording.ts:MAX_CHUNK_BYTES`.
 *
 * The Socket.IO `/api/vc/ws` namespace owns the live signalling. This
 * REST surface is the slow-path control plane (start/end + recording).
 */
import express, { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensureVcTables } from "../../services/vc/bootstrap";
import {
  startSessionForAppointment,
  endSession,
  getSessionById,
  isRecordingPermitted,
  type VcSessionEndReason,
} from "../../services/vc/sessions";
import { uploadChunk, finalizeRecording } from "../../services/vc/recording";
import { getActiveIceServersForOrg } from "../../services/vc/ice-servers";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const router = Router();

/**
 * Build the ICE-server set returned alongside the room id.
 * Env contract (Task #959):
 *   STUN_URL          comma-separated stun: URLs (default Google STUN)
 *   TURN_URL          comma-separated turn[s]: URLs (optional)
 *   TURN_USERNAME     TURN username
 *   TURN_CREDENTIAL   TURN credential
 *
 * Legacy `VC_*` names are still honoured as a fallback so an in-flight
 * deployment doesn't lose TURN config across the rename.
 */
interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}
function getEnvIceServers(): IceServer[] {
  const servers: IceServer[] = [];
  const stunRaw =
    process.env.STUN_URL ??
    process.env.VC_STUN_URL ??
    "stun:stun.l.google.com:19302";
  const stun = stunRaw.split(",").map((s) => s.trim()).filter(Boolean);
  if (stun.length) servers.push({ urls: stun });

  const turnRaw = process.env.TURN_URL ?? process.env.VC_TURN_URL ?? "";
  const turn = turnRaw.split(",").map((s) => s.trim()).filter(Boolean);
  if (turn.length) {
    const username = process.env.TURN_USERNAME ?? process.env.VC_TURN_USERNAME;
    const credential = process.env.TURN_CREDENTIAL ?? process.env.VC_TURN_CREDENTIAL;
    const entry: IceServer = { urls: turn };
    if (username) entry.username = username;
    if (credential) entry.credential = credential;
    servers.push(entry);
  }
  return servers;
}

/**
 * Merge per-org configured ICE servers (Task #981) ahead of the env
 * defaults. If the org has any active rows in `vc_ice_servers`, those
 * become the primary set and the env-configured STUN/TURN is appended
 * as fallback so the call still works when the operator-configured
 * relay is misconfigured.
 */
async function getIceServers(orgId: number | null | undefined): Promise<IceServer[]> {
  const dbServers = await getActiveIceServersForOrg(orgId);
  const envServers = getEnvIceServers();
  return [...dbServers, ...envServers];
}

const startParams = z.object({
  appointmentId: z.coerce.number().int().positive(),
});

// Spec acceptance criteria reference `vc.session.start` as the gate.
// In this codebase that maps to RBAC subject=`vc_sessions`,
// action=`create` (no project-wide explicit-permission-key registry).
// The doctor↔appointment binding check below is the substantive
// enforcement; the RBAC line is a coarse authn gate.
router.post(
  "/vc/sessions/:appointmentId/start",
  requireAuth,
  requireRbac("vc", "vc_sessions", null, "create"),
  async (req, res) => {
    await ensureVcTables();
    const parsed = startParams.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_PARAMS" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const branchId = req.user?.branchId ?? null;

    // Doctor↔appointment binding: only the assigned doctor — or
    // super_admin — may start the session. We look up the appointment
    // first so we can return a precise 404/403 instead of a generic
    // RBAC failure later in the flow.
    const apptRow = await db.execute<{
      doctor_id: number;
      org_id: number;
      patient_id: number;
      payment_status: string;
    }>(sql`
      SELECT doctor_id, org_id, patient_id, payment_status
        FROM vc_appointments
       WHERE id = ${parsed.data.appointmentId} AND org_id = ${orgId}
       LIMIT 1;
    `);
    const appt = apptRow.rows[0];
    if (!appt) {
      res.status(404).json({ code: "APPOINTMENT_NOT_FOUND" });
      return;
    }
    const callerRole = req.user?.role;
    const callerId = req.user?.userId;
    if (
      callerRole !== "super_admin" &&
      Number(appt.doctor_id) !== Number(callerId)
    ) {
      res.status(403).json({ code: "DOCTOR_NOT_ASSIGNED" });
      return;
    }
    // Task #975 — refuse to start the live session for an unpaid
    // appointment. A doctor accidentally calling Start before the
    // patient settles up would otherwise let an uncovered consult
    // proceed for free. `paid` and `covered_by_subscription` pass.
    const apptPaymentStatus = String(appt.payment_status ?? "pending");
    if (
      apptPaymentStatus !== "paid" &&
      apptPaymentStatus !== "covered_by_subscription"
    ) {
      res.status(402).json({
        code: "PAYMENT_REQUIRED",
        paymentStatus: apptPaymentStatus,
      });
      return;
    }

    const r = await startSessionForAppointment({
      orgId,
      branchId,
      appointmentId: parsed.data.appointmentId,
      startedByUserId: req.user?.userId ?? null,
    });
    if (!r.ok) {
      const status = r.reason === "APPOINTMENT_NOT_FOUND" ? 404 : 409;
      res.status(status).json({ code: r.reason });
      return;
    }
    // Task #960: kick off chronic-trajectory analysis for repeat
    // chronic patients. Best-effort, non-blocking — the cached JSONB
    // result lands on vc_appointments.ai_chronic_trajectory.
    import("../../services/vc/postSessionPipeline")
      .then(({ maybeRunChronicTrajectory }) =>
        maybeRunChronicTrajectory({
          orgId,
          branchId,
          appointmentId: parsed.data.appointmentId,
          patientId: Number((appt as any).patient_id ?? 0) || 0,
          doctorId: Number(appt.doctor_id),
        }),
      )
      .catch((e) => console.warn("[vc/sessions] chronic-trajectory dispatch failed:", e));

    res.status(r.result.created ? 201 : 200).json({
      sessionId: r.result.session.id,
      roomId: r.result.session.roomId,
      status: r.result.session.status,
      activeModality: r.result.session.activeModality,
      created: r.result.created,
      // Spec §5: clients consume these directly to construct the
      // RTCPeerConnection on the doctor side. Patient gets the same
      // set via the public portal (vc-public.ts → /portal/start).
      iceServers: await getIceServers(orgId),
      // Socket.IO connection coordinates: the VC signaller is mounted
      // as a NAMESPACE on the existing dashboards Engine.IO server.
      socketPath: "/api/dashboards/ws",
      socketNamespace: "/api/vc/ws",
    });
  },
);

const endBody = z.object({
  reason: z
    .enum(["doctor_ended", "patient_ended", "network_dropped", "no_show_timeout"])
    .default("doctor_ended"),
});

router.post(
  "/vc/sessions/:id/end",
  requireAuth,
  requireRbac("vc", "vc_sessions", null, "edit"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const parsed = endBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    // Authz: load the session and enforce org match + assigned-doctor
    // (or super_admin) ownership before allowing termination. Without
    // this, any caller with `vc_sessions:edit` could end an arbitrary
    // session id (IDOR).
    const orgId = req.user?.orgId ?? 1;
    const callerRole = req.user?.role;
    const callerId = req.user?.userId;
    const session = await getSessionById(id);
    if (!session || session.orgId !== orgId) {
      res.status(404).json({ code: "SESSION_NOT_FOUND" });
      return;
    }
    if (callerRole !== "super_admin") {
      const apptRow = await db.execute<{ doctor_id: number }>(sql`
        SELECT doctor_id FROM vc_appointments
         WHERE id = ${session.appointmentId} AND org_id = ${orgId}
         LIMIT 1;
      `);
      const docId = apptRow.rows[0]?.doctor_id;
      if (docId == null || Number(docId) !== Number(callerId)) {
        res.status(403).json({ code: "DOCTOR_NOT_ASSIGNED" });
        return;
      }
    }
    const r = await endSession({
      sessionId: id,
      reason: parsed.data.reason as VcSessionEndReason,
      endedByUserId: req.user?.userId ?? null,
    });
    if (!r.ok) {
      const status = r.reason === "SESSION_NOT_FOUND" ? 404 : 409;
      res.status(status).json({ code: r.reason });
      return;
    }
    res.json({
      sessionId: r.session.id,
      status: r.session.status,
      durationSecs: r.session.durationSecs,
      endedAt: r.session.endedAt?.toISOString() ?? null,
    });
  },
);

router.get(
  "/vc/sessions/:id",
  requireAuth,
  requireRbac("vc", "vc_sessions", null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const session = await getSessionById(id);
    if (!session || session.orgId !== orgId) {
      res.status(404).json({ code: "SESSION_NOT_FOUND" });
      return;
    }
    res.json({
      sessionId: session.id,
      roomId: session.roomId,
      status: session.status,
      activeModality: session.activeModality,
      startedAt: session.startedAt?.toISOString() ?? null,
      endedAt: session.endedAt?.toISOString() ?? null,
      durationSecs: session.durationSecs,
      reconnectUntilAt: session.reconnectUntilAt?.toISOString() ?? null,
    });
  },
);

/**
 * Multipart chunk upload (Task #959 §6).
 * Form fields:
 *   chunkIndex   numeric, monotonically increasing, idempotent on retry
 *   uploadedBy   "doctor" | "patient"
 *   chunk        the WAV file part (up to 5 MiB, 16 kHz / mono / 16-bit)
 *
 * Multer keeps the file in memory so we can hand the Buffer straight
 * to `uploadChunk`, which validates the WAV header + uploads to
 * object storage.
 */
const recordingChunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

router.post(
  "/vc/sessions/:id/recording-chunk",
  requireAuth,
  requireRbac("vc", "vc_sessions", "vc_recordings", "create"),
  recordingChunkUpload.single("chunk"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }

    // Field names come either from form fields or, for backwards
    // compat with already-deployed clients, the legacy `X-Chunk-Index`
    // / `X-Uploaded-By` headers.
    const fields = (req.body ?? {}) as Record<string, string>;
    const chunkIndexRaw =
      fields["chunkIndex"] ??
      req.header("X-Chunk-Index") ??
      req.header("x-chunk-index");
    const chunkIndex = Number(chunkIndexRaw);
    if (!Number.isFinite(chunkIndex) || chunkIndex < 0) {
      res.status(400).json({ code: "INVALID_CHUNK_INDEX" });
      return;
    }
    const uploadedBy = (
      fields["uploadedBy"] ??
      req.header("X-Uploaded-By") ??
      "doctor"
    ).toLowerCase();
    if (uploadedBy !== "patient" && uploadedBy !== "doctor") {
      res.status(400).json({ code: "INVALID_UPLOADED_BY" });
      return;
    }

    const orgId = req.user?.orgId ?? 1;
    const session = await getSessionById(id);
    if (!session || session.orgId !== orgId) {
      res.status(404).json({ code: "SESSION_NOT_FOUND" });
      return;
    }

    const file = req.file;
    if (!file || !file.buffer || file.buffer.byteLength === 0) {
      res.status(400).json({ code: "EMPTY_BODY" });
      return;
    }

    const result = await uploadChunk({
      orgId: session.orgId,
      sessionId: session.id,
      appointmentId: session.appointmentId,
      chunkIndex,
      uploadedBy,
      data: file.buffer,
    });
    if (!result.ok) {
      const map: Record<typeof result.reason, number> = {
        RECORDING_NOT_PERMITTED: 403,
        CHUNK_TOO_LARGE: 413,
        DUPLICATE_CHUNK_INDEX: 409,
        INVALID_WAV: 400,
      };
      res.status(map[result.reason]).json({ code: result.reason });
      return;
    }
    res.status(201).json({ chunkId: result.chunkId });
  },
);

router.post(
  "/vc/sessions/:id/recording-finalize",
  requireAuth,
  requireRbac("vc", "vc_sessions", "vc_recordings", "create"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const session = await getSessionById(id);
    if (!session || session.orgId !== orgId) {
      res.status(404).json({ code: "SESSION_NOT_FOUND" });
      return;
    }
    const result = await finalizeRecording({
      orgId: session.orgId,
      sessionId: session.id,
      appointmentId: session.appointmentId,
    });
    if (!result.ok) {
      const map: Record<string, number> = {
        NO_CHUNKS: 404,
        RECORDING_NOT_PERMITTED: 403,
        CHUNK_FORMAT_REJECTED: 422,
        CHUNK_FORMAT_MISMATCH: 422,
      };
      res.status(map[result.reason] ?? 500).json({
        code: result.reason,
        ...("chunkIndex" in result ? { chunkIndex: result.chunkIndex } : {}),
      });
      return;
    }
    res.status(201).json({
      sessionId: session.id,
      audioFilePath: result.audioFilePath,
      audioFileSha256: result.audioFileSha256,
      audioDurationSecs: result.audioDurationSecs,
      chunkCount: result.chunkCount,
    });
  },
);

/**
 * Read-only consent + org gate probe used by the doctor UI to decide
 * whether to start the recorder MediaRecorder at room-join time.
 */
router.get(
  "/vc/sessions/:id/recording-permission",
  requireAuth,
  requireRbac("vc", "vc_sessions", null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const session = await getSessionById(id);
    if (!session || session.orgId !== orgId) {
      res.status(404).json({ code: "SESSION_NOT_FOUND" });
      return;
    }
    const perm = await isRecordingPermitted(session.orgId, session.appointmentId);
    res.json({ allowed: perm.allowed, reason: perm.reason ?? null });
  },
);

/**
 * Read-only transcript + AI clinical summary for the doctor's
 * post-consult screen (Task #982). The MedASR worker writes to these
 * columns when `vc.session.completed` fires; while
 * `medasr_transcript_status` is `pending`/`processing` the doctor UI
 * polls this endpoint until it flips to `done` (or `failed`, in which
 * case `medasrError` is rendered).
 */
router.get(
  "/vc/sessions/:id/transcript",
  requireAuth,
  requireRbac("vc", "vc_sessions", null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const session = await getSessionById(id);
    if (!session || session.orgId !== orgId) {
      res.status(404).json({ code: "SESSION_NOT_FOUND" });
      return;
    }
    const row = await db.execute<{
      transcript_text: string | null;
      transcript_language: string | null;
      clinical_summary: unknown | null;
      medasr_transcript_status: string | null;
      medasr_processed_at: Date | null;
      medasr_error: string | null;
      audio_duration_secs: number | null;
    }>(sql`
      SELECT transcript_text, transcript_language, clinical_summary,
             medasr_transcript_status, medasr_processed_at, medasr_error,
             audio_duration_secs
        FROM vc_sessions
       WHERE id = ${id}
       LIMIT 1;
    `);
    const r = row.rows[0];
    res.json({
      sessionId: id,
      status: r?.medasr_transcript_status ?? null,
      transcriptText: r?.transcript_text ?? null,
      transcriptLanguage: r?.transcript_language ?? null,
      clinicalSummary: r?.clinical_summary ?? null,
      processedAt: r?.medasr_processed_at?.toISOString() ?? null,
      medasrError: r?.medasr_error ?? null,
      audioDurationSecs: r?.audio_duration_secs ?? null,
    });
  },
);

const summaryPatchBody = z
  .object({
    subjective: z.string().max(20_000),
    objective: z.string().max(20_000),
    assessment: z.string().max(20_000),
    plan: z.string().max(20_000),
    diagnosis_codes: z.array(z.string().max(50)).max(50).default([]),
    medications_mentioned: z.array(z.string().max(200)).max(100).default([]),
    follow_up_date: z.string().max(40).default(""),
    follow_up_notes: z.string().max(4000).default(""),
  })
  .partial();

/**
 * Doctor-edited override of the AI clinical summary (Task #982). The
 * worker seeds `clinical_summary` from the SOAP author; the post-consult
 * screen merges any field the doctor changes back in via this PATCH.
 * Whole-row replace semantics — the request body is the new summary.
 */
router.patch(
  "/vc/sessions/:id/summary",
  requireAuth,
  requireRbac("vc", "vc_sessions", null, "edit"),
  async (req, res) => {
    await ensureVcTables();
    const id = Number(req.params["id"]);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ code: "INVALID_ID" });
      return;
    }
    const parsed = summaryPatchBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const orgId = req.user?.orgId ?? 1;
    const session = await getSessionById(id);
    if (!session || session.orgId !== orgId) {
      res.status(404).json({ code: "SESSION_NOT_FOUND" });
      return;
    }
    const existing = await db.execute<{ clinical_summary: Record<string, unknown> | null }>(sql`
      SELECT clinical_summary FROM vc_sessions WHERE id = ${id} LIMIT 1;
    `);
    const merged = {
      ...(existing.rows[0]?.clinical_summary ?? {}),
      ...parsed.data,
    };
    await db.execute(sql`
      UPDATE vc_sessions
         SET clinical_summary = ${merged as unknown as object}::jsonb,
             updated_at = NOW()
       WHERE id = ${id};
    `);
    res.json({ sessionId: id, clinicalSummary: merged });
  },
);

export default router;
