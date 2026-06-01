/**
 * Object-storage helper for the weekly finance override audit pack.
 *
 * When a branch's weekly override CSV is too large to email as an inline
 * attachment (see `getOverridePackAttachMaxBytes` in
 * `finance-override-digest.ts`), the digest uploads the CSV to App Storage
 * (GCS) under `<PRIVATE_OBJECT_DIR>/override-audit-packs/YYYY-MM-DD/<file>`
 * and emails a short-lived signed download URL instead.
 *
 * Auth mirrors `services/backup.ts`: Replit's App Storage uses a local
 * sidecar to mint short-lived GCS tokens, so the Storage client is pointed
 * at the sidecar rather than the (unreachable) GCE metadata server. Signing
 * is delegated to the same sidecar's `/object-storage/signed-object-url`
 * endpoint — the federated credentials have no private key, so we cannot
 * sign V4 URLs locally.
 *
 * If App Storage is not provisioned (DEFAULT_OBJECT_STORAGE_BUCKET_ID unset)
 * or PRIVATE_OBJECT_DIR is misconfigured, `uploadOverridePack` returns
 * `null` so the caller can fall back to an inline attachment.
 */

import { Storage } from "@google-cloud/storage";

const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";
const REMOTE_PREFIX = "override-audit-packs";

/** GCS V4 signed URLs cannot live longer than 7 days. */
const MAX_LINK_TTL_SECONDS = 7 * 24 * 3600;

/** Default signed-URL lifetime: 7 days, so finance has the full week to grab it. */
export const DEFAULT_LINK_TTL_SECONDS = MAX_LINK_TTL_SECONDS;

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
 * Resolve the signed-URL lifetime (seconds) from
 * `FINANCE_OVERRIDE_DIGEST_LINK_TTL_MINUTES`. Falls back to the 7-day default
 * and is clamped to the GCS V4 maximum of 7 days.
 */
export function getOverridePackLinkTtlSeconds(): number {
  const raw = process.env["FINANCE_OVERRIDE_DIGEST_LINK_TTL_MINUTES"];
  if (raw == null || raw === "") return DEFAULT_LINK_TTL_SECONDS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LINK_TTL_SECONDS;
  return Math.min(Math.floor(n) * 60, MAX_LINK_TTL_SECONDS);
}

/** True when App Storage is provisioned and the private prefix is usable. */
export function isOverridePackStorageConfigured(): boolean {
  return !!(getBucketName() && getStorage() && getPrivateRoot());
}

export interface OverridePackUpload {
  /** Short-lived signed GET URL the email links to. */
  url: string;
  /** ISO timestamp at which `url` stops working. */
  expiresAt: string;
  /** Full in-bucket object key. */
  key: string;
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
      `Failed to sign override pack URL, errorcode: ${response.status}`,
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
 * Upload the override CSV to App Storage and return a short-lived signed
 * download URL. Returns `null` (never throws for the not-configured case)
 * when App Storage is unavailable so the caller can fall back to attaching
 * the CSV inline. Genuine upload/signing failures throw.
 */
export async function uploadOverridePack(
  filename: string,
  csv: string | Buffer,
  now: Date = new Date(),
): Promise<OverridePackUpload | null> {
  const bucketName = getBucketName();
  const storage = getStorage();
  const root = getPrivateRoot();
  if (!bucketName || !storage || !root) return null;

  const key = [root, REMOTE_PREFIX, datePart(now), filename].join("/");
  const content = Buffer.isBuffer(csv) ? csv : Buffer.from(csv, "utf8");
  await storage.bucket(bucketName).file(key).save(content, {
    resumable: false,
    contentType: "text/csv; charset=utf-8",
    metadata: {
      cacheControl: "private, max-age=0, no-store",
      metadata: { kind: "override-audit-pack", createdAt: now.toISOString() },
    },
  });

  const ttlSec = getOverridePackLinkTtlSeconds();
  const url = await signReadUrl(bucketName, key, ttlSec);
  const expiresAt = new Date(now.getTime() + ttlSec * 1000).toISOString();
  return { url, expiresAt, key };
}
