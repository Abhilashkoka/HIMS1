/**
 * Object-storage helper for pre-consultation symptom photos.
 *
 * Mirrors `finance-override-pack-storage.ts`: Replit's App Storage uses a local
 * sidecar to mint short-lived GCS tokens, so the Storage client points at the
 * sidecar rather than the (unreachable) GCE metadata server, and V4 signing is
 * delegated to the sidecar's `/object-storage/signed-object-url` endpoint.
 *
 * Photos are stored under `<PRIVATE_OBJECT_DIR>/symptom-photos/YYYY-MM-DD/<uuid>.<ext>`.
 * If App Storage is not provisioned, `uploadSymptomPhoto` returns `null` so the
 * caller can fail-closed (reject the upload with a clear "storage not
 * configured" error) rather than silently dropping the bytes.
 */

import { randomUUID } from "node:crypto";
import { Storage } from "@google-cloud/storage";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
const REMOTE_PREFIX = "symptom-photos";

/** GCS V4 signed URLs cannot live longer than 7 days. */
const MAX_LINK_TTL_SECONDS = 7 * 24 * 3600;

/** Default signed view-URL lifetime: 1 hour (re-signed each time the list is fetched). */
export const DEFAULT_VIEW_TTL_SECONDS = 3600;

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
export function isSymptomPhotoStorageConfigured(): boolean {
  return !!(getBucketName() && getStorage() && getPrivateRoot());
}

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/gif": "gif",
};

/** Allowed content types for symptom photos. */
export function isAllowedImageMime(mime: string): boolean {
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
): Promise<string> {
  const response = await fetch(
    `${REPLIT_SIDECAR_ENDPOINT}/object-storage/signed-object-url`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bucket_name: bucketName,
        object_name: objectName,
        method: "GET",
        expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
      }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Failed to sign symptom photo URL, errorcode: ${response.status}`,
    );
  }
  const { signed_url: signedUrl } = (await response.json()) as {
    signed_url: string;
  };
  return signedUrl;
}

export interface SymptomPhotoUpload {
  /** Full in-bucket object key, persisted on the photo row. */
  key: string;
  /** Resolved content type (defaults to image/jpeg). */
  contentType: string;
  /** Byte length of the stored object. */
  size: number;
}

/**
 * Upload image bytes to App Storage. Returns `null` (never throws for the
 * not-configured case) when App Storage is unavailable so the caller can
 * fail-closed. Genuine upload failures throw.
 */
export async function uploadSymptomPhoto(
  bytes: Buffer,
  contentType: string,
  now: Date = new Date(),
): Promise<SymptomPhotoUpload | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  const root = getPrivateRoot();
  if (!bucketName || !storage || !root) return null;

  const mime = (contentType || "image/jpeg").toLowerCase();
  const ext = EXT_BY_MIME[mime] ?? "jpg";
  const key = [root, REMOTE_PREFIX, datePart(now), `${randomUUID()}.${ext}`].join("/");

  await storage.bucket(bucketName).file(key).save(bytes, {
    resumable: false,
    contentType: mime,
    metadata: {
      cacheControl: "private, max-age=0, no-store",
      metadata: { kind: "symptom-photo", createdAt: now.toISOString() },
    },
  });

  return { key, contentType: mime, size: bytes.length };
}

/** Mint a short-lived signed GET URL for a stored photo. Returns null when unconfigured. */
export async function signSymptomPhotoUrl(
  objectKey: string,
  ttlSec: number = DEFAULT_VIEW_TTL_SECONDS,
): Promise<string | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) return null;
  return signReadUrl(bucketName, objectKey, clampTtl(ttlSec));
}

/** Delete a stored photo. Swallows not-found; rethrows real failures. */
export async function deleteSymptomPhoto(objectKey: string): Promise<void> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) return;
  try {
    await storage.bucket(bucketName).file(objectKey).delete({ ignoreNotFound: true });
  } catch {
    // Object-storage cleanup is best-effort; the DB row is the source of truth.
  }
}

/** Read a stored photo back as base64 (used to re-feed the AI on re-analyze). */
export async function readSymptomPhotoBase64(
  objectKey: string,
): Promise<{ data: string; mimeType: string } | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) return null;
  const file = storage.bucket(bucketName).file(objectKey);
  const [buf] = await file.download();
  const [meta] = await file.getMetadata();
  return {
    data: buf.toString("base64"),
    mimeType: (meta.contentType as string) || "image/jpeg",
  };
}
