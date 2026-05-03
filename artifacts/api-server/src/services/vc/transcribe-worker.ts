/**
 * VC session-completed → MedASR worker (Task #982).
 *
 * Subscribes once to the in-process `vc.session.completed` event the
 * `endSession()` service emits when a live consultation flips to
 * `completed`. For each event we:
 *
 *   1. Look up the session row and verify the recording finalised
 *      (`audio_file_path` set, `medasr_transcript_status='pending'`).
 *      Anything else is treated as a no-op so the worker stays
 *      idempotent across restarts and re-emits.
 *   2. Mark the row `processing` and read the master WAV (either from
 *      object storage `gs://...` or from the local-disk fallback).
 *   3. POST the audio to `/medasr/transcribe` via
 *      `transcribeConsultationAudio` (gated by `vcAiSessionTranscription`).
 *   4. POST the transcript to `/medasr/summarize-consultation` via
 *      `generateSoapNotes` (gated by `vcAiClinicalSummary`).
 *   5. Persist the transcript + clinical_summary on the session row.
 *      The post-consult screen reads from there. Failures land the row
 *      in `failed` with `medasr_error` populated; the doctor still sees
 *      the recording but no transcript.
 *
 * Deliberate choices:
 *   - We DON'T retry inside the worker. A failed transcription leaves
 *     `medasr_error` populated; ops can re-trigger by flipping the row
 *     back to `pending` and re-emitting (or via a future admin button).
 *   - Listener registration is idempotent — `register()` can be called
 *     more than once during dev hot reloads without stacking handlers.
 *   - The handler is async/fire-and-forget on the event-emitter side,
 *     but every error is caught + logged; we never let it bubble into
 *     the `endSession()` synchronous emit path.
 */

import { readFileSync } from "fs";
import { Storage } from "@google-cloud/storage";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import emitter from "../../realtime/realtimeEmitter";
import { logger } from "../../lib/logger";
import {
  generateSoapNotes,
  transcribeConsultationAudio,
} from "./ai-service";

interface SessionCompletedEvent {
  sessionId: number;
  orgId: number;
  branchId: number | null;
  appointmentId: number;
  status: "completed" | "dropped" | "no_show";
  endedReason: string;
  endedByUserId: number | null;
  durationSecs: number | null;
  timestamp?: string;
}

type SessionRow = {
  id: number;
  org_id: number;
  branch_id: number | null;
  appointment_id: number;
  audio_file_path: string | null;
  medasr_transcript_status: string | null;
  audio_duration_secs: number | null;
} & Record<string, unknown>;

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
let storageSingleton: Storage | null = null;
function getStorage(): Storage | null {
  if (!process.env["DEFAULT_OBJECT_STORAGE_BUCKET_ID"]) return null;
  if (!storageSingleton) {
    storageSingleton = new Storage({
      credentials: {
        audience: "replit",
        subject_token_type: "access_token",
        token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
        type: "external_account",
        credential_source: {
          url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
          format: { type: "json", subject_token_field_name: "access_token" },
        },
        universe_domain: "googleapis.com",
      },
      projectId: "",
    });
  }
  return storageSingleton;
}

/**
 * Read the master WAV from `audio_file_path`. Supports both the
 * `gs://bucket/key` shape (production / Replit App Storage) and a
 * plain local filesystem path (dev / tests, where no bucket is wired).
 */
async function readAudioFile(audioFilePath: string): Promise<Buffer> {
  const gs = audioFilePath.match(/^gs:\/\/([^/]+)\/(.+)$/);
  if (gs) {
    const [, bucket, key] = gs;
    const storage = getStorage();
    if (!storage) {
      throw new Error("DEFAULT_OBJECT_STORAGE_BUCKET_ID not configured; cannot read gs:// path");
    }
    const [buf] = await storage.bucket(bucket!).file(key!).download();
    return buf;
  }
  return readFileSync(audioFilePath);
}

/** Atomically claim a `pending` session for processing. Returns the
 *  row only when the CAS succeeds — concurrent workers / re-emits get
 *  null and exit cleanly without duplicate AI charges. */
async function claimSessionForProcessing(sessionId: number): Promise<SessionRow | null> {
  const r = await db.execute<SessionRow>(sql`
    UPDATE vc_sessions
       SET medasr_transcript_status = 'processing',
           medasr_error = NULL,
           updated_at = NOW()
     WHERE id = ${sessionId}
       AND audio_file_path IS NOT NULL
       AND medasr_transcript_status = 'pending'
     RETURNING id, org_id, branch_id, appointment_id, audio_file_path,
               medasr_transcript_status, audio_duration_secs;
  `);
  return r.rows[0] ?? null;
}

async function markFailed(sessionId: number, message: string): Promise<void> {
  await db.execute(sql`
    UPDATE vc_sessions
       SET medasr_transcript_status = 'failed',
           medasr_error = ${message.slice(0, 500)},
           medasr_processed_at = NOW(),
           updated_at = NOW()
     WHERE id = ${sessionId};
  `);
}

async function persistResults(args: {
  sessionId: number;
  transcriptText: string;
  transcriptLanguage: string;
  clinicalSummary: Record<string, unknown> | null;
}): Promise<void> {
  await db.execute(sql`
    UPDATE vc_sessions
       SET transcript_text       = ${args.transcriptText},
           transcript_language   = ${args.transcriptLanguage},
           clinical_summary      = ${args.clinicalSummary as unknown as object | null}::jsonb,
           medasr_transcript_status = 'done',
           medasr_processed_at   = NOW(),
           medasr_error          = NULL,
           updated_at            = NOW()
     WHERE id = ${args.sessionId};
  `);
}

/**
 * Handle one `vc.session.completed` event. Exported for tests so they
 * can await the full pipeline without racing the event-emitter's
 * fire-and-forget invocation.
 */
export async function handleSessionCompleted(payload: SessionCompletedEvent): Promise<void> {
  // Only fully-completed sessions get processed. dropped / no_show
  // sessions never carry a useful transcript.
  if (payload.status !== "completed") return;

  const claimed = await claimSessionForProcessing(payload.sessionId);
  if (!claimed) {
    // Either no audio (recording disabled), or another worker already
    // claimed this session, or the row is in a non-pending state. All
    // of these are no-ops by design.
    return;
  }

  const audioPath = claimed.audio_file_path!;
  const ctx = {
    orgId: claimed.org_id,
    branchId: claimed.branch_id,
    appointmentId: claimed.appointment_id,
    sessionId: claimed.id,
  };

  let audio: Buffer;
  try {
    audio = await readAudioFile(audioPath);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error({ sessionId: claimed.id, err: msg }, "[VC transcribe] read audio failed");
    await markFailed(claimed.id, `read_audio_failed: ${msg}`);
    return;
  }

  const transcribed = await transcribeConsultationAudio({ audio, language: "en" }, ctx);
  if (!transcribed.success) {
    logger.warn(
      { sessionId: claimed.id, reason: transcribed.reason, message: transcribed.message },
      "[VC transcribe] MedASR transcribe failed",
    );
    await markFailed(
      claimed.id,
      `transcribe_${transcribed.reason}: ${transcribed.message}`,
    );
    return;
  }

  const transcriptText = transcribed.data.text;
  // Even with a successful transcribe, if the transcript is empty
  // (silence / consent revoked mid-call) skip the SOAP step — the
  // model would just hallucinate from nothing.
  let clinicalSummary: Record<string, unknown> | null = null;
  if (transcriptText.trim().length > 0) {
    const soap = await generateSoapNotes(
      { transcript: transcriptText },
      ctx,
    );
    if (soap.success) {
      clinicalSummary = soap.data as unknown as Record<string, unknown>;
    } else {
      // Disabled-by-toggle or model error — keep the transcript and
      // surface a partial result. The post-consult screen renders the
      // transcript and lets the doctor compose the summary by hand.
      logger.warn(
        { sessionId: claimed.id, reason: soap.reason, message: soap.message },
        "[VC transcribe] clinical summary unavailable; storing transcript only",
      );
    }
  }

  try {
    await persistResults({
      sessionId: claimed.id,
      transcriptText,
      transcriptLanguage: "en",
      clinicalSummary,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error({ sessionId: claimed.id, err: msg }, "[VC transcribe] persist failed");
    await markFailed(claimed.id, `persist_failed: ${msg}`);
  }
}

const HANDLER_TAG = Symbol.for("vc.transcribe.worker.handler");
type TaggedHandler = ((p: SessionCompletedEvent) => void) & { [HANDLER_TAG]?: true };

/**
 * Register the listener on the in-process realtimeEmitter. Idempotent:
 * a second call during dev hot reloads is a no-op rather than stacking
 * a duplicate handler. Called once at server boot from `index.ts`.
 */
export function registerVcTranscribeWorker(): void {
  const existing = emitter.listeners("vc.session.completed") as TaggedHandler[];
  if (existing.some((h) => h[HANDLER_TAG])) return;
  const handler: TaggedHandler = (payload) => {
    void handleSessionCompleted(payload).catch((e) => {
      logger.error({ err: e }, "[VC transcribe] worker handler crashed");
    });
  };
  handler[HANDLER_TAG] = true;
  emitter.on("vc.session.completed", handler);
  logger.info("[VC transcribe] worker registered");
}
