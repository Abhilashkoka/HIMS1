/**
 * VC recording chunk store + WAV stitcher (Task #959 §6).
 *
 * Each ~10s WAV chunk is uploaded to object storage at
 * `<private-root>/vc-recordings/<orgId>/<sessionId>/chunk-<index>.wav`.
 * The DB row holds metadata (`storage_uri`, `byte_size`, `chunk_index`)
 * but not the bytes. When no bucket is configured (dev / tests) we
 * fall back to BYTEA in the `data` column.
 *
 * `finalizeRecording()` reads chunks in order, fetches each from
 * object storage (or BYTEA fallback), validates the WAV format
 * (16 kHz mono 16-bit), strips per-chunk RIFF headers, glues the
 * raw PCM samples, and writes the master WAV plus SHA back to
 * `vc_sessions`.
 */
import { createHash } from "crypto";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { resolve, join } from "path";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { Storage } from "@google-cloud/storage";
import { isRecordingPermitted } from "./sessions";

const RECORDINGS_DIR = resolve(process.env.VC_RECORDINGS_DIR ?? "./vc-recordings");

/** Replit App Storage uses a sidecar to mint short-lived GCS tokens. */
const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
let storageSingleton: Storage | null = null;
function getStorage(): Storage | null {
  if (!process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID) return null;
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

/** Strip leading "/<bucket>/" from PRIVATE_OBJECT_DIR. */
function getPrivateRoot(): string {
  const dir = process.env.PRIVATE_OBJECT_DIR ?? "";
  const stripped = dir.replace(/^\/+/, "");
  const slash = stripped.indexOf("/");
  return slash === -1 ? "" : stripped.slice(slash + 1);
}

const REQUIRED_SAMPLE_RATE = 16000;
const REQUIRED_CHANNELS = 1;
const REQUIRED_BITS_PER_SAMPLE = 16;
/** 5 MiB hard cap per chunk. */
const MAX_CHUNK_BYTES = 5 * 1024 * 1024;

export interface ChunkUploadInput {
  orgId: number;
  sessionId: number;
  appointmentId: number;
  chunkIndex: number;
  uploadedBy: "patient" | "doctor";
  data: Buffer;
}

export type ChunkUploadResult =
  | { ok: true; chunkId: number }
  | {
      ok: false;
      reason:
        | "RECORDING_NOT_PERMITTED"
        | "CHUNK_TOO_LARGE"
        | "DUPLICATE_CHUNK_INDEX"
        | "INVALID_WAV";
    };

interface UploadedChunkLocation {
  storageUri: string | null;
  data: Buffer | null;
}

/**
 * Persist chunk bytes to the configured backend. Returns either a
 * `gs://` URI (object storage) or a Buffer (DB fallback).
 */
async function persistChunkBytes(
  orgId: number,
  sessionId: number,
  chunkIndex: number,
  data: Buffer,
): Promise<UploadedChunkLocation> {
  const bucket = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  const storage = getStorage();
  if (bucket && storage) {
    const root = getPrivateRoot();
    if (!root) {
      throw new Error(
        "PRIVATE_OBJECT_DIR is not configured; refusing to upload recording chunk to bucket root",
      );
    }
    const key = `${root}/vc-recordings/${orgId}/${sessionId}/chunk-${chunkIndex}.wav`;
    await storage.bucket(bucket).file(key).save(data, {
      contentType: "audio/wav",
      resumable: false,
      metadata: { cacheControl: "private, max-age=0, no-store" },
    });
    return { storageUri: `gs://${bucket}/${key}`, data: null };
  }
  return { storageUri: null, data };
}

/**
 * Fetch chunk bytes from object storage, falling back to the BYTEA
 * column when no `storage_uri` is set.
 */
async function readChunkBytes(row: {
  storage_uri: string | null;
  data: Buffer | null;
}): Promise<Buffer | null> {
  if (row.storage_uri) {
    const match = row.storage_uri.match(/^gs:\/\/([^/]+)\/(.+)$/);
    if (!match) return null;
    const [, bucket, key] = match;
    const storage = getStorage();
    if (!storage) return null;
    const [buf] = await storage.bucket(bucket!).file(key!).download();
    return buf;
  }
  if (row.data) {
    return Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data as Uint8Array);
  }
  return null;
}

export async function uploadChunk(input: ChunkUploadInput): Promise<ChunkUploadResult> {
  if (input.data.byteLength === 0 || input.data.byteLength > MAX_CHUNK_BYTES) {
    return { ok: false, reason: "CHUNK_TOO_LARGE" };
  }
  if (!looksLikeWav(input.data)) {
    return { ok: false, reason: "INVALID_WAV" };
  }
  const perm = await isRecordingPermitted(input.orgId, input.appointmentId);
  if (!perm.allowed) return { ok: false, reason: "RECORDING_NOT_PERMITTED" };

  const persisted = await persistChunkBytes(
    input.orgId,
    input.sessionId,
    input.chunkIndex,
    input.data,
  );

  try {
    const inserted = await db.execute<{ id: number }>(sql`
      INSERT INTO vc_recording_chunks
        (session_id, chunk_index, mime, byte_size, storage_uri, data, uploaded_by)
      VALUES
        (${input.sessionId}, ${input.chunkIndex}, 'audio/wav',
         ${input.data.byteLength}, ${persisted.storageUri},
         ${persisted.data}, ${input.uploadedBy})
      RETURNING id;
    `);
    const id = inserted.rows[0]?.id;
    return { ok: true, chunkId: Number(id) };
  } catch (e) {
    const direct = (e as { code?: string }).code;
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    if (direct === "23505" || cause === "23505") {
      return { ok: false, reason: "DUPLICATE_CHUNK_INDEX" };
    }
    throw e;
  }
}

function looksLikeWav(buf: Buffer): boolean {
  if (buf.byteLength < 44) return false;
  return (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WAVE"
  );
}

interface ParsedWav {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  pcm: Buffer;
}

function parseWav(buf: Buffer): ParsedWav | null {
  if (!looksLikeWav(buf)) return null;
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let pcm: Buffer | null = null;
  while (offset + 8 <= buf.byteLength) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (id === "fmt ") {
      if (size < 16) return null;
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (id === "data") {
      pcm = buf.subarray(bodyStart, bodyStart + size);
    }
    offset = bodyStart + size + (size % 2);
  }
  if (!pcm || sampleRate === 0 || channels === 0 || bitsPerSample === 0) return null;
  return { sampleRate, channels, bitsPerSample, pcm };
}

function buildWavHeader(opts: {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  pcmByteLength: number;
}): Buffer {
  const { sampleRate, channels, bitsPerSample, pcmByteLength } = opts;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmByteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmByteLength, 40);
  return header;
}

export interface FinalizeResult {
  ok: true;
  audioFilePath: string;
  audioFileSha256: string;
  audioDurationSecs: number;
  chunkCount: number;
}

export type FinalizeError =
  | { ok: false; reason: "NO_CHUNKS" }
  | { ok: false; reason: "RECORDING_NOT_PERMITTED" }
  | { ok: false; reason: "CHUNK_FORMAT_REJECTED"; chunkIndex: number }
  | { ok: false; reason: "CHUNK_FORMAT_MISMATCH"; chunkIndex: number };

export async function finalizeRecording(input: {
  orgId: number;
  sessionId: number;
  appointmentId: number;
}): Promise<FinalizeResult | FinalizeError> {
  const perm = await isRecordingPermitted(input.orgId, input.appointmentId);
  if (!perm.allowed) return { ok: false, reason: "RECORDING_NOT_PERMITTED" };

  const chunks = await db.execute<{
    chunk_index: number;
    storage_uri: string | null;
    data: Buffer | null;
  }>(sql`
    SELECT chunk_index, storage_uri, data
      FROM vc_recording_chunks
     WHERE session_id = ${input.sessionId}
     ORDER BY chunk_index ASC;
  `);
  if (chunks.rows.length === 0) return { ok: false, reason: "NO_CHUNKS" };

  const pcmParts: Buffer[] = [];
  let baseFmt: ParsedWav | null = null;
  for (const row of chunks.rows) {
    const buf = await readChunkBytes(row);
    if (!buf) {
      return { ok: false, reason: "CHUNK_FORMAT_REJECTED", chunkIndex: row.chunk_index };
    }
    const parsed = parseWav(buf);
    if (!parsed) {
      return { ok: false, reason: "CHUNK_FORMAT_REJECTED", chunkIndex: row.chunk_index };
    }
    if (!baseFmt) {
      if (
        parsed.sampleRate !== REQUIRED_SAMPLE_RATE ||
        parsed.channels !== REQUIRED_CHANNELS ||
        parsed.bitsPerSample !== REQUIRED_BITS_PER_SAMPLE
      ) {
        return { ok: false, reason: "CHUNK_FORMAT_MISMATCH", chunkIndex: row.chunk_index };
      }
      baseFmt = parsed;
    } else if (
      parsed.sampleRate !== baseFmt.sampleRate ||
      parsed.channels !== baseFmt.channels ||
      parsed.bitsPerSample !== baseFmt.bitsPerSample
    ) {
      return { ok: false, reason: "CHUNK_FORMAT_MISMATCH", chunkIndex: row.chunk_index };
    }
    pcmParts.push(parsed.pcm);
  }

  if (!baseFmt) return { ok: false, reason: "NO_CHUNKS" };
  const pcm = Buffer.concat(pcmParts);
  const header = buildWavHeader({
    sampleRate: baseFmt.sampleRate,
    channels: baseFmt.channels,
    bitsPerSample: baseFmt.bitsPerSample,
    pcmByteLength: pcm.byteLength,
  });
  const wav = Buffer.concat([header, pcm]);
  const sha = createHash("sha256").update(wav).digest("hex");
  const durationSecs = Math.round(
    pcm.byteLength / ((baseFmt.bitsPerSample / 8) * baseFmt.channels * baseFmt.sampleRate),
  );

  const audioPath = await writeMasterRecording({
    orgId: input.orgId,
    sessionId: input.sessionId,
    wav,
  });

  await db.execute(sql`
    UPDATE vc_sessions
       SET audio_file_path = ${audioPath},
           audio_file_sha256 = ${sha},
           audio_duration_secs = ${durationSecs},
           recording_url = ${audioPath},
           recording_sha256 = ${sha},
           recording_duration_secs = ${durationSecs},
           medasr_transcript_status = 'pending',
           updated_at = NOW()
     WHERE id = ${input.sessionId};
  `);

  return {
    ok: true,
    audioFilePath: audioPath,
    audioFileSha256: sha,
    audioDurationSecs: durationSecs,
    chunkCount: chunks.rows.length,
  };
}

async function writeMasterRecording(args: {
  orgId: number;
  sessionId: number;
  wav: Buffer;
}): Promise<string> {
  const bucketName = process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID;
  const storage = getStorage();
  if (bucketName && storage) {
    const root = getPrivateRoot();
    if (!root) {
      throw new Error(
        "PRIVATE_OBJECT_DIR is not configured correctly; refusing to upload recording to bucket root",
      );
    }
    const key = `${root}/vc-recordings/${args.orgId}/${args.sessionId}.wav`;
    const file = storage.bucket(bucketName).file(key);
    await file.save(args.wav, {
      contentType: "audio/wav",
      resumable: false,
      metadata: { cacheControl: "private, max-age=0, no-store" },
    });
    return `gs://${bucketName}/${key}`;
  }

  console.warn(
    "[vc/recording] DEFAULT_OBJECT_STORAGE_BUCKET_ID unset; writing recording to local disk fallback at",
    RECORDINGS_DIR,
  );
  const orgDir = join(RECORDINGS_DIR, String(args.orgId));
  if (!existsSync(orgDir)) mkdirSync(orgDir, { recursive: true });
  const audioPath = join(orgDir, `${args.sessionId}.wav`);
  writeFileSync(audioPath, args.wav);
  return audioPath;
}

export function _testOnlyRecordingsDir(): string {
  return RECORDINGS_DIR;
}
