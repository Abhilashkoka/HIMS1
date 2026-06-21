/**
 * Object-storage helper for background webhook delivery CSV exports
 * (Task #796).
 *
 * Heavy `deliveries.csv` exports for very large / slow tenants are
 * promoted to the background job runner instead of streaming over a
 * single HTTP request that can time out at the proxy. The job renders
 * the full CSV, uploads it to App Storage (GCS) under
 * `<PRIVATE_OBJECT_DIR>/webhook-deliveries-exports/YYYY-MM-DD/<file>`,
 * and emails the requesting admin a short-lived signed download URL.
 *
 * Auth mirrors `finance-override-pack-storage.ts` / `services/backup.ts`:
 * Replit's App Storage uses a local sidecar to mint short-lived GCS
 * tokens, so the Storage client is pointed at the sidecar rather than
 * the (unreachable) GCE metadata server. Signing is delegated to the
 * same sidecar's `/object-storage/signed-object-url` endpoint — the
 * federated credentials have no private key, so we cannot sign V4 URLs
 * locally.
 *
 * If App Storage is not provisioned (DEFAULT_OBJECT_STORAGE_BUCKET_ID
 * unset) or PRIVATE_OBJECT_DIR is misconfigured, `uploadWebhookExport`
 * returns `null` so the caller can mark the job failed with a clear
 * reason rather than crash.
 */

import { Storage } from "@google-cloud/storage";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
const REMOTE_PREFIX = "webhook-deliveries-exports";

/** GCS V4 signed URLs cannot live longer than 7 days. */
const MAX_LINK_TTL_SECONDS = 7 * 24 * 3600;

/** Default signed-URL / object lifetime: 7 days. */
export const DEFAULT_WEBHOOK_EXPORT_TTL_SECONDS = MAX_LINK_TTL_SECONDS;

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

/**
 * Resolve the signed-URL / object lifetime (seconds) from
 * `WEBHOOK_EXPORT_LINK_TTL_MINUTES`. Falls back to the 7-day default and
 * is clamped to the GCS V4 maximum of 7 days.
 */
export function getWebhookExportTtlSeconds(): number {
  const raw = process.env["WEBHOOK_EXPORT_LINK_TTL_MINUTES"];
  if (raw == null || raw === "") return DEFAULT_WEBHOOK_EXPORT_TTL_SECONDS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WEBHOOK_EXPORT_TTL_SECONDS;
  return Math.min(Math.floor(n) * 60, MAX_LINK_TTL_SECONDS);
}

/** True when App Storage is provisioned and the private prefix is usable. */
export function isWebhookExportStorageConfigured(): boolean {
  return !!(getBucketName() && getStorage() && getPrivateRoot());
}

export interface WebhookExportUpload {
  /** Short-lived signed GET URL the email links to. */
  url: string;
  /** ISO timestamp at which `url` stops working. */
  expiresAt: string;
  /** Full in-bucket object key. */
  key: string;
  /** Total bytes streamed to the object (UTF-8). */
  byteSize: number;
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
      `Failed to sign webhook export URL, errorcode: ${response.status}`,
    );
  }
  const { signed_url: signedUrl } = (await response.json()) as {
    signed_url: string;
  };
  return signedUrl;
}

function datePart(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
}

/**
 * Upload the rendered deliveries CSV to App Storage and return a
 * short-lived signed download URL. Returns `null` (never throws for the
 * not-configured case) when App Storage is unavailable so the caller can
 * mark the job failed cleanly. Genuine upload/signing failures throw.
 */
export async function uploadWebhookExport(
  filename: string,
  chunks: AsyncIterable<string>,
  now: Date = new Date(),
): Promise<WebhookExportUpload | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  const root = getPrivateRoot();
  if (!bucketName || !storage || !root) return null;

  const key = [root, REMOTE_PREFIX, datePart(now), filename].join("/");

  // Stream the CSV straight to GCS one chunk at a time so a multi-million
  // row export never has to be fully assembled in process memory. The
  // job yields the BOM+header then one string per delivery batch; we
  // encode each to UTF-8, count the bytes, and let backpressure from the
  // resumable=false upload stream throttle the producer.
  let byteSize = 0;
  async function* encoded(): AsyncGenerator<Buffer> {
    for await (const chunk of chunks) {
      const buf = Buffer.from(chunk, "utf8");
      byteSize += buf.length;
      yield buf;
    }
  }

  const writeStream = storage
    .bucket(bucketName)
    .file(key)
    .createWriteStream({
      resumable: false,
      contentType: "text/csv; charset=utf-8",
      metadata: {
        cacheControl: "private, max-age=0, no-store",
        metadata: { kind: "webhook-deliveries-export", createdAt: now.toISOString() },
      },
    });
  await pipeline(Readable.from(encoded()), writeStream);

  const ttlSec = getWebhookExportTtlSeconds();
  const url = await signReadUrl(bucketName, key, ttlSec);
  const expiresAt = new Date(now.getTime() + ttlSec * 1000).toISOString();
  return { url, expiresAt, key, byteSize };
}

/**
 * Delete a previously-uploaded export object from App Storage. Used by
 * the retention purger once a job's TTL has elapsed so expired CSVs don't
 * linger in the bucket indefinitely. Returns `true` when the object was
 * deleted (or was already gone) and `false` only when storage is
 * unavailable / the delete genuinely failed.
 */
export async function deleteWebhookExport(objectKey: string): Promise<boolean> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage || !objectKey) return false;
  try {
    await storage.bucket(bucketName).file(objectKey).delete({ ignoreNotFound: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-sign a previously-uploaded export object so the "Recent exports"
 * panel can hand the admin a fresh download URL even if the stored one
 * is close to / past expiry. Returns `null` when storage is unavailable.
 */
export async function reSignWebhookExport(
  objectKey: string,
): Promise<{ url: string; expiresAt: string } | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) return null;
  const ttlSec = getWebhookExportTtlSeconds();
  const url = await signReadUrl(bucketName, objectKey, ttlSec);
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString();
  return { url, expiresAt };
}
