/**
 * Service layer for physiotherapy episode documents.
 *
 * Clinicians attach clinical paperwork (consent forms, imaging reports,
 * referral letters) to a physio care episode. Each document's bytes live in
 * App Storage (see `document-storage.ts`); this module owns the metadata row
 * in `physio_episode_documents`, the runtime DDL bootstrap (mirroring
 * `symptom-photos.ts` because the dev migrate pipeline is blocked — see the
 * physio bootstrap notes), CRUD queries, and view shaping with fresh signed
 * download URLs.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  signPhysioDocumentUrl,
  DEFAULT_VIEW_TTL_SECONDS,
} from "./document-storage";

export type PhysioDocumentCategory =
  | "consent"
  | "imaging"
  | "referral"
  | "report"
  | "other";

export const PHYSIO_DOCUMENT_CATEGORIES: readonly PhysioDocumentCategory[] = [
  "consent",
  "imaging",
  "referral",
  "report",
  "other",
] as const;

export function isPhysioDocumentCategory(
  v: string,
): v is PhysioDocumentCategory {
  return (PHYSIO_DOCUMENT_CATEGORIES as readonly string[]).includes(v);
}

/* ───────────────────────── runtime table creation ───────────────────────── */

let tablesReady: Promise<void> | null = null;
export function ensurePhysioDocumentTables(): Promise<void> {
  if (!tablesReady) {
    tablesReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS physio_episode_documents (
          id            SERIAL PRIMARY KEY,
          org_id        INTEGER NOT NULL,
          branch_id     INTEGER,
          episode_id    INTEGER NOT NULL,
          patient_id    INTEGER,
          category      VARCHAR(24) NOT NULL DEFAULT 'other',
          file_name     VARCHAR(255) NOT NULL,
          object_key    VARCHAR(512) NOT NULL,
          content_type  VARCHAR(128),
          file_size     BIGINT,
          description   VARCHAR(1024),
          uploaded_by   INTEGER,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS physio_episode_documents_episode_idx
          ON physio_episode_documents(episode_id)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS physio_episode_documents_org_branch_idx
          ON physio_episode_documents(org_id, branch_id)
      `);
    })();
  }
  return tablesReady;
}

/* ───────────────────────── row type ───────────────────────── */

export interface PhysioDocumentRow {
  id: number;
  org_id: number;
  branch_id: number | null;
  episode_id: number;
  patient_id: number | null;
  category: string;
  file_name: string;
  object_key: string;
  content_type: string | null;
  file_size: number | null;
  description: string | null;
  uploaded_by: number | null;
  created_at: string;
  updated_at: string;
}

/* ───────────────────────── queries ───────────────────────── */

export async function getDocumentById(
  id: number,
): Promise<PhysioDocumentRow | undefined> {
  const r = await db.execute(sql`
    SELECT * FROM physio_episode_documents WHERE id = ${id} LIMIT 1
  `);
  return (r.rows?.[0] as unknown as PhysioDocumentRow | undefined) ?? undefined;
}

export async function listDocumentsForEpisode(
  orgId: number,
  episodeId: number,
): Promise<PhysioDocumentRow[]> {
  const r = await db.execute(sql`
    SELECT * FROM physio_episode_documents
     WHERE org_id = ${orgId} AND episode_id = ${episodeId}
     ORDER BY created_at DESC
  `);
  return (r.rows as unknown as PhysioDocumentRow[]) ?? [];
}

export interface InsertDocumentArgs {
  orgId: number;
  branchId: number | null;
  episodeId: number;
  patientId?: number | null;
  category: PhysioDocumentCategory;
  fileName: string;
  objectKey: string;
  contentType: string;
  fileSize: number;
  description?: string | null;
  uploadedBy?: number | null;
}

export async function insertDocument(
  args: InsertDocumentArgs,
): Promise<PhysioDocumentRow> {
  const r = await db.execute(sql`
    INSERT INTO physio_episode_documents (
      org_id, branch_id, episode_id, patient_id, category, file_name,
      object_key, content_type, file_size, description, uploaded_by
    ) VALUES (
      ${args.orgId}, ${args.branchId}, ${args.episodeId},
      ${args.patientId ?? null}, ${args.category}, ${args.fileName},
      ${args.objectKey}, ${args.contentType}, ${args.fileSize},
      ${args.description ?? null}, ${args.uploadedBy ?? null}
    )
    RETURNING *
  `);
  return r.rows[0] as unknown as PhysioDocumentRow;
}

export async function deleteDocumentRow(id: number): Promise<void> {
  await db.execute(sql`DELETE FROM physio_episode_documents WHERE id = ${id}`);
}

/* ───────────────────────── view shaping ───────────────────────── */

export interface PhysioDocumentView {
  id: number;
  episodeId: number;
  patientId: number | null;
  category: PhysioDocumentCategory;
  fileName: string;
  contentType: string | null;
  fileSize: number | null;
  description: string | null;
  uploadedBy: number | null;
  createdAt: string;
  /** Short-lived signed GET URL; null when storage is unconfigured. */
  url: string | null;
}

/** Shape a DB row into the client view, minting a fresh signed download URL. */
export async function toDocumentView(
  row: PhysioDocumentRow,
  ttlSec: number = DEFAULT_VIEW_TTL_SECONDS,
): Promise<PhysioDocumentView> {
  let url: string | null = null;
  try {
    url = await signPhysioDocumentUrl(row.object_key, ttlSec, row.file_name);
  } catch {
    url = null;
  }
  return {
    id: Number(row.id),
    episodeId: Number(row.episode_id),
    patientId: row.patient_id != null ? Number(row.patient_id) : null,
    category: (isPhysioDocumentCategory(row.category)
      ? row.category
      : "other") as PhysioDocumentCategory,
    fileName: row.file_name,
    contentType: row.content_type ?? null,
    fileSize: row.file_size != null ? Number(row.file_size) : null,
    description: row.description ?? null,
    uploadedBy: row.uploaded_by != null ? Number(row.uploaded_by) : null,
    createdAt: new Date(row.created_at).toISOString(),
    url,
  };
}

export async function toDocumentViews(
  rows: PhysioDocumentRow[],
  ttlSec: number = DEFAULT_VIEW_TTL_SECONDS,
): Promise<PhysioDocumentView[]> {
  return Promise.all(rows.map((r) => toDocumentView(r, ttlSec)));
}
