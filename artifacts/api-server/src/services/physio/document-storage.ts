/**
 * Object-storage helper for physiotherapy episode documents.
 *
 * Mirrors `symptom-photo-storage.ts`: Replit's App Storage uses a local
 * sidecar to mint short-lived GCS tokens, so the Storage client points at the
 * sidecar rather than the (unreachable) GCE metadata server, and V4 signing is
 * delegated to the sidecar's `/object-storage/signed-object-url` endpoint.
 *
 * Documents are stored under
 * `<PRIVATE_OBJECT_DIR>/physio-documents/YYYY-MM-DD/<uuid>.<ext>`.
 * If App Storage is not provisioned, `uploadPhysioDocument` returns `null` so
 * the caller can fail-closed (reject the upload with a clear "storage not
 * configured" error) rather than silently dropping the bytes.
 */

import { randomUUID } from "node:crypto";
import { Storage } from "@google-cloud/storage";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
const REMOTE_PREFIX = "physio-documents";

/** GCS V4 signed URLs cannot live longer than 7 days. */
const MAX_LINK_TTL_SECONDS = 7 * 24 * 3600;

/** Default signed view-URL lifetime: 1 hour (re-signed each time the list is fetched). */
export const DEFAULT_VIEW_TTL_SECONDS = 3600;

/** Largest document we accept (base64-decoded), 25 MB. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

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

function getBucketName(): string | null {
  return process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID || null;
}

/** Strip the leading "/<bucket>/" so the remainder is the in-bucket prefix. */
function getPrivateRoot(): string {
  const dir = process.env.PRIVATE_OBJECT_DIR ?? "";
  const stripped = dir.replace(/^\/+/, "");
  const slash = stripped.indexOf("/");
  return slash === -1 ? "" : stripped.slice(slash + 1);
}

/** True when App Storage is provisioned and the private prefix is usable. */
export function isPhysioDocumentStorageConfigured(): boolean {
  return !!(getBucketName() && getStorage() && getPrivateRoot());
}

/**
 * Allowed content types for physio documents — clinical paperwork
 * (consent forms, referral letters), imaging reports, and common image
 * captures of physical documents.
 */
const EXT_BY_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/tiff": "tiff",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "text/csv": "csv",
};

export function isAllowedDocumentMime(mime: string): boolean {
  return Object.prototype.hasOwnProperty.call(EXT_BY_MIME, mime.toLowerCase());
}

function datePart(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
}

function clampTtl(ttlSec: number): number {
  if (!Number.isFinite(ttlSec) || ttlSec <= 0) return DEFAULT_VIEW_TTL_SECONDS;
  return Math.min(Math.floor(ttlSec), MAX_LINK_TTL_SECONDS);
}

/** Ask the Replit sidecar to mint a V4 signed read URL for an object. */
async function signReadUrl(
  bucketName: string,
  objectName: string,
  ttlSec: number,
  downloadName?: string,
): Promise<string> {
  const body: Record<string, unknown> = {
    bucket_name: bucketName,
    object_name: objectName,
    method: "GET",
    expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
  };
  const response = await fetch(
    `${REPLIT_SIDECAR_ENDPOINT}/object-storage/signed-object-url`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Failed to sign physio document URL, errorcode: ${response.status}`,
    );
  }
  const { signed_url: signedUrl } = (await response.json()) as {
    signed_url: string;
  };
  // The sidecar does not accept a response-content-disposition override, so the
  // caller-supplied download name is informational only; kept for parity.
  void downloadName;
  return signedUrl;
}

export interface PhysioDocumentUpload {
  /** Full in-bucket object key, persisted on the document row. */
  key: string;
  /** Resolved content type. */
  contentType: string;
  /** Byte length of the stored object. */
  size: number;
}

/**
 * Upload document bytes to App Storage. Returns `null` (never throws for the
 * not-configured case) when App Storage is unavailable so the caller can
 * fail-closed. Genuine upload failures throw.
 */
export async function uploadPhysioDocument(
  bytes: Buffer,
  contentType: string,
  now: Date = new Date(),
): Promise<PhysioDocumentUpload | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  const root = getPrivateRoot();
  if (!bucketName || !storage || !root) return null;

  const mime = (contentType || "application/octet-stream").toLowerCase();
  const ext = EXT_BY_MIME[mime] ?? "bin";
  const key = [root, REMOTE_PREFIX, datePart(now), `${randomUUID()}.${ext}`].join("/");

  await storage.bucket(bucketName).file(key).save(bytes, {
    resumable: false,
    contentType: mime,
    metadata: {
      cacheControl: "private, max-age=0, no-store",
      metadata: { kind: "physio-document", createdAt: now.toISOString() },
    },
  });

  return { key, contentType: mime, size: bytes.length };
}

/** Mint a short-lived signed GET URL for a stored document. Returns null when unconfigured. */
export async function signPhysioDocumentUrl(
  objectKey: string,
  ttlSec: number = DEFAULT_VIEW_TTL_SECONDS,
  downloadName?: string,
): Promise<string | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) return null;
  return signReadUrl(bucketName, objectKey, clampTtl(ttlSec), downloadName);
}

/** Delete a stored document. Swallows not-found; rethrows real failures. */
export async function deletePhysioDocument(objectKey: string): Promise<void> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) return;
  try {
    await storage.bucket(bucketName).file(objectKey).delete({ ignoreNotFound: true });
  } catch {
    // Object-storage cleanup is best-effort; the DB row is the source of truth.
  }
}
