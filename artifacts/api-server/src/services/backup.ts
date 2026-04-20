/**
 * Database backup service (Phase 2 batch 2c).
 *
 * Strategy:
 *   - Use `pg_dump --format=custom -Z 6` to produce a compressed, restorable
 *     binary dump (use with `pg_restore`, NOT `psql`).
 *   - Stream pg_dump's stdout straight into a tmp file in /tmp/hims-backups.
 *   - Upload the tmp file to App Storage (GCS) at:
 *         <PRIVATE_OBJECT_DIR>/db-backups/YYYY-MM-DD/<HHMMSSZ>_hims.dump
 *   - Prune old backups beyond the retention window (default 14 days) from
 *     both the local tmp dir and remote GCS prefix.
 *   - If App Storage isn't provisioned (DEFAULT_OBJECT_STORAGE_BUCKET_ID
 *     unset), the tmp file is kept on disk and a warning is logged. This
 *     mirrors the Redis-optional pattern for the cache and queue adapters:
 *     the API works without external infra, just with reduced durability.
 *
 * Triggers:
 *   - `runDatabaseBackup()` — invoked by the daily scheduler (see
 *     `services/backup-scheduler.ts`) and the admin "run now" endpoint.
 *   - `listRecentBackups()` — surfaces existing backups for the admin UI.
 *
 * Restore drill:
 *   See replit.md → "Backups" section.
 */

import { spawn } from "child_process";
import { randomUUID } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { Storage, type File as GcsFile } from "@google-cloud/storage";

export interface BackupResult {
  success: boolean;
  fileName: string;
  localPath: string;
  remoteKey: string | null;
  sizeBytes: number;
  durationMs: number;
  uploaded: boolean;
  error?: string;
}

export interface BackupListEntry {
  fileName: string;
  remoteKey: string;
  sizeBytes: number;
  createdAt: string; // ISO
}

const LOCAL_DIR = path.join(os.tmpdir(), "hims-backups");
const REMOTE_PREFIX = "db-backups";
const DEFAULT_RETENTION_DAYS = Number(process.env.BACKUP_RETENTION_DAYS ?? 14);

// Replit's App Storage uses a local sidecar to mint short-lived GCS tokens —
// the standard GCE metadata server is unreachable here, so we must point the
// Storage client at the sidecar.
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

function getBucketName(): string | null {
  return process.env.DEFAULT_OBJECT_STORAGE_BUCKET_ID || null;
}

/** Strip the leading "/<bucket>/" so the remainder is the GCS object key. */
function getPrivateRoot(): string {
  const dir = process.env.PRIVATE_OBJECT_DIR ?? "";
  // PRIVATE_OBJECT_DIR is like "/replit-objstore-xxx/.private". The bucket
  // name is the first path segment; the rest is the in-bucket prefix.
  const stripped = dir.replace(/^\/+/, "");
  const slash = stripped.indexOf("/");
  return slash === -1 ? "" : stripped.slice(slash + 1);
}

function ensureLocalDir(): void {
  if (!fs.existsSync(LOCAL_DIR)) fs.mkdirSync(LOCAL_DIR, { recursive: true });
}

function nowParts(): { datePart: string; timePart: string; suffix: string } {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    datePart: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    timePart: `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`,
    // Short random suffix prevents filename collisions when run-now and the
    // scheduled job land in the same second, or when two operators click
    // "run now" at the same time.
    suffix: randomUUID().slice(0, 8),
  };
}

// Process-wide mutex so concurrent calls (admin "run now" + scheduler, or two
// admins clicking simultaneously) are serialised. The second caller waits and
// returns the result of the in-flight backup so we don't waste a pg_dump.
let activeRun: Promise<BackupResult> | null = null;

/** Run pg_dump and stream output to `outputPath`. Resolves on clean exit. */
function runPgDump(outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) return reject(new Error("DATABASE_URL not set"));

    // --format=custom (-Fc) → restorable via pg_restore.
    // -Z 6  → moderate gzip compression (default 6) baked into the dump.
    // --no-owner / --no-acl → portable across DB owners.
    const args = ["--format=custom", "-Z", "6", "--no-owner", "--no-acl", dbUrl];
    const child = spawn("pg_dump", args, { stdio: ["ignore", "pipe", "pipe"] });

    const out = fs.createWriteStream(outputPath);
    child.stdout.pipe(out);

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (err) => {
      out.close();
      reject(err);
    });
    child.on("close", (code) => {
      out.close(() => {
        if (code === 0) resolve();
        else reject(new Error(`pg_dump exited ${code}: ${stderr.trim()}`));
      });
    });
  });
}

export async function runDatabaseBackup(): Promise<BackupResult> {
  if (activeRun) return activeRun;
  activeRun = doBackup().finally(() => { activeRun = null; });
  return activeRun;
}

async function doBackup(): Promise<BackupResult> {
  const started = Date.now();
  ensureLocalDir();
  const { datePart, timePart, suffix } = nowParts();
  const fileName = `${timePart}_${suffix}_hims.dump`;
  const localPath = path.join(LOCAL_DIR, `${datePart}_${fileName}`);

  try {
    await runPgDump(localPath);
  } catch (err) {
    const msg = (err as Error).message;
    console.error(`[Backup] pg_dump failed: ${msg}`);
    if (fs.existsSync(localPath)) {
      try { fs.unlinkSync(localPath); } catch { /* ignore */ }
    }
    return {
      success: false,
      fileName,
      localPath,
      remoteKey: null,
      sizeBytes: 0,
      durationMs: Date.now() - started,
      uploaded: false,
      error: msg,
    };
  }

  const sizeBytes = fs.statSync(localPath).size;
  let remoteKey: string | null = null;
  let uploaded = false;
  let uploadErr: string | undefined;

  const bucketName = getBucketName();
  const storage = getStorage();
  const bucketConfigured = !!(bucketName && storage);

  if (bucketConfigured) {
    const root = getPrivateRoot();
    if (!root) {
      // Fail closed — refusing to upload restorable PHI to the bucket root
      // when the private dir prefix is missing/misconfigured.
      uploadErr =
        "PRIVATE_OBJECT_DIR is not configured correctly; refusing to upload backup to bucket root";
      console.error(`[Backup] ${uploadErr}`);
    } else {
      remoteKey = [root, REMOTE_PREFIX, datePart, fileName].join("/");
      try {
        await storage!.bucket(bucketName!).upload(localPath, {
          destination: remoteKey,
          resumable: false,
          metadata: {
            contentType: "application/octet-stream",
            metadata: { kind: "pg_dump", createdAt: new Date().toISOString() },
          },
        });
        uploaded = true;
      } catch (err) {
        uploadErr = (err as Error).message;
        console.error(`[Backup] Upload to GCS failed: ${uploadErr}`);
      }
    }
  } else {
    console.warn(
      "[Backup] App Storage not provisioned — backup kept locally only at " +
        localPath
    );
  }

  // Prune older backups regardless of upload status — local tmp must not
  // accumulate forever.
  await pruneOldBackups(DEFAULT_RETENTION_DAYS).catch((e) =>
    console.warn(`[Backup] Pruning failed: ${(e as Error).message}`)
  );

  // Durability rule: if a bucket is configured the backup is only "successful"
  // when the off-server upload landed. Local-only mode (no bucket configured)
  // is still considered successful — operators have explicitly opted in by
  // not provisioning App Storage.
  const success = bucketConfigured ? uploaded : true;
  console.log(
    `[Backup] ${success ? "OK" : "FAIL"}: ${fileName} (${(
      sizeBytes /
      1024 /
      1024
    ).toFixed(2)} MB, uploaded=${uploaded}) in ${Date.now() - started}ms`
  );

  return {
    success,
    fileName,
    localPath,
    remoteKey,
    sizeBytes,
    durationMs: Date.now() - started,
    uploaded,
    error: uploadErr,
  };
}

export async function listRecentBackups(limit = 30): Promise<BackupListEntry[]> {
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) {
    // Local-only fallback.
    ensureLocalDir();
    const files = fs.readdirSync(LOCAL_DIR);
    return files
      .map((f) => {
        const full = path.join(LOCAL_DIR, f);
        const st = fs.statSync(full);
        return {
          fileName: f,
          remoteKey: full,
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1))
      .slice(0, limit);
  }

  const root = getPrivateRoot();
  const prefix = [root, REMOTE_PREFIX].filter(Boolean).join("/") + "/";
  const [files] = await storage.bucket(bucketName).getFiles({ prefix });
  return files
    .map((f: GcsFile) => ({
      fileName: f.name.split("/").pop() || f.name,
      remoteKey: f.name,
      sizeBytes: Number(f.metadata?.size ?? 0),
      createdAt: String(f.metadata?.timeCreated ?? new Date().toISOString()),
    }))
    .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1))
    .slice(0, limit);
}

async function pruneOldBackups(retentionDays: number): Promise<void> {
  const cutoff = Date.now() - retentionDays * 24 * 3600 * 1000;

  // Local prune.
  if (fs.existsSync(LOCAL_DIR)) {
    for (const f of fs.readdirSync(LOCAL_DIR)) {
      const full = path.join(LOCAL_DIR, f);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoff) {
          fs.unlinkSync(full);
          console.log(`[Backup] Pruned local backup ${f}`);
        }
      } catch {
        /* ignore */
      }
    }
  }

  // Remote prune.
  const bucketName = getBucketName();
  const storage = getStorage();
  if (!bucketName || !storage) return;
  const root = getPrivateRoot();
  const prefix = [root, REMOTE_PREFIX].filter(Boolean).join("/") + "/";
  const [files] = await storage.bucket(bucketName).getFiles({ prefix });
  for (const f of files) {
    const created = Date.parse(String(f.metadata?.timeCreated ?? ""));
    if (Number.isFinite(created) && created < cutoff) {
      try {
        await f.delete();
        console.log(`[Backup] Pruned remote backup ${f.name}`);
      } catch (err) {
        console.warn(
          `[Backup] Failed to prune remote ${f.name}: ${(err as Error).message}`
        );
      }
    }
  }
}
