import { db } from "@workspace/db";
import { consultationSymptomPhotosTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import type { ConsultationSymptomPhoto } from "@workspace/db";
import aiHub from "./aiHub";
import {
  signSymptomPhotoUrl,
  readSymptomPhotoBase64,
  DEFAULT_VIEW_TTL_SECONDS,
} from "./symptom-photo-storage";

/**
 * Service layer for pre-consultation symptom photos: runtime DDL bootstrap
 * (the dev migrate pipeline is blocked, mirroring `ai-model-settings.ts`),
 * CRUD queries, and the AI vision-analysis orchestration that runs on upload
 * and on manual re-analyze.
 */

export type SymptomPhotoSource = "opd_nurse" | "vc_patient";
export type SymptomPhotoAiStatus =
  | "pending"
  | "analyzing"
  | "done"
  | "error"
  | "unavailable";

/** Routable AI task for symptom-photo vision analysis (see ai-model-registry). */
export const SYMPTOM_PHOTO_TASK = "symptom_photo_diagnosis";

/* ───────────────────────── runtime table creation ───────────────────────── */

let tablesReady: Promise<void> | null = null;
export function ensureSymptomPhotoTables(): Promise<void> {
  if (!tablesReady) {
    tablesReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS consultation_symptom_photos (
          id                  SERIAL PRIMARY KEY,
          org_id              INTEGER NOT NULL,
          branch_id           INTEGER,
          source              VARCHAR(24) NOT NULL,
          visit_id            INTEGER,
          vc_consultation_id  INTEGER,
          patient_id          INTEGER,
          object_key          VARCHAR(512) NOT NULL,
          content_type        VARCHAR(128),
          file_size           BIGINT,
          body_site           VARCHAR(128),
          caption             VARCHAR(512),
          included_in_soap    BOOLEAN NOT NULL DEFAULT FALSE,
          ai_status           VARCHAR(24) NOT NULL DEFAULT 'pending',
          ai_findings         JSONB,
          ai_model            VARCHAR(128),
          ai_error            TEXT,
          ai_analyzed_at      TIMESTAMPTZ,
          uploaded_by         INTEGER,
          created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS consultation_symptom_photos_visit_idx
          ON consultation_symptom_photos(visit_id)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS consultation_symptom_photos_vc_idx
          ON consultation_symptom_photos(vc_consultation_id)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS consultation_symptom_photos_org_branch_idx
          ON consultation_symptom_photos(org_id, branch_id)
      `);
    })();
  }
  return tablesReady;
}

/* ───────────────────────── queries ───────────────────────── */

export async function getPhotoById(
  id: number,
): Promise<ConsultationSymptomPhoto | undefined> {
  const [row] = await db
    .select()
    .from(consultationSymptomPhotosTable)
    .where(eq(consultationSymptomPhotosTable.id, id))
    .limit(1);
  return row;
}

export async function listPhotosForVisit(
  orgId: number,
  visitId: number,
): Promise<ConsultationSymptomPhoto[]> {
  return db
    .select()
    .from(consultationSymptomPhotosTable)
    .where(and(
      eq(consultationSymptomPhotosTable.orgId, orgId),
      eq(consultationSymptomPhotosTable.visitId, visitId),
    ))
    .orderBy(consultationSymptomPhotosTable.createdAt);
}

export async function listPhotosForVcConsultation(
  orgId: number,
  vcConsultationId: number,
): Promise<ConsultationSymptomPhoto[]> {
  return db
    .select()
    .from(consultationSymptomPhotosTable)
    .where(and(
      eq(consultationSymptomPhotosTable.orgId, orgId),
      eq(consultationSymptomPhotosTable.vcConsultationId, vcConsultationId),
    ))
    .orderBy(consultationSymptomPhotosTable.createdAt);
}

export interface InsertPhotoArgs {
  orgId: number;
  branchId: number | null;
  source: SymptomPhotoSource;
  visitId?: number | null;
  vcConsultationId?: number | null;
  patientId?: number | null;
  objectKey: string;
  contentType: string;
  fileSize: number;
  bodySite?: string | null;
  caption?: string | null;
  uploadedBy?: number | null;
}

export async function insertPhoto(
  args: InsertPhotoArgs,
): Promise<ConsultationSymptomPhoto> {
  const [row] = await db
    .insert(consultationSymptomPhotosTable)
    .values({
      orgId: args.orgId,
      branchId: args.branchId,
      source: args.source,
      visitId: args.visitId ?? null,
      vcConsultationId: args.vcConsultationId ?? null,
      patientId: args.patientId ?? null,
      objectKey: args.objectKey,
      contentType: args.contentType,
      fileSize: args.fileSize,
      bodySite: args.bodySite ?? null,
      caption: args.caption ?? null,
      uploadedBy: args.uploadedBy ?? null,
      aiStatus: "pending",
    })
    .returning();
  return row;
}

export async function setIncludedInSoap(
  id: number,
  included: boolean,
): Promise<void> {
  await db
    .update(consultationSymptomPhotosTable)
    .set({ includedInSoap: included, updatedAt: new Date() })
    .where(eq(consultationSymptomPhotosTable.id, id));
}

export async function deletePhotoRow(id: number): Promise<void> {
  await db
    .delete(consultationSymptomPhotosTable)
    .where(eq(consultationSymptomPhotosTable.id, id));
}

async function setAiStatus(
  id: number,
  status: SymptomPhotoAiStatus,
): Promise<void> {
  await db
    .update(consultationSymptomPhotosTable)
    .set({ aiStatus: status, updatedAt: new Date() })
    .where(eq(consultationSymptomPhotosTable.id, id));
}

/* ───────────────────────── view shaping ───────────────────────── */

export interface SymptomPhotoView {
  id: number;
  source: SymptomPhotoSource;
  visitId: number | null;
  vcConsultationId: number | null;
  patientId: number | null;
  bodySite: string | null;
  caption: string | null;
  includedInSoap: boolean;
  aiStatus: SymptomPhotoAiStatus;
  aiFindings: unknown;
  aiModel: string | null;
  aiError: string | null;
  aiAnalyzedAt: string | null;
  uploadedBy: number | null;
  createdAt: string;
  /** Short-lived signed GET URL; null when storage is unconfigured. */
  url: string | null;
}

/** Shape a DB row into the client view, minting a fresh signed URL. */
export async function toPhotoView(
  row: ConsultationSymptomPhoto,
  ttlSec: number = DEFAULT_VIEW_TTL_SECONDS,
): Promise<SymptomPhotoView> {
  let url: string | null = null;
  try {
    url = await signSymptomPhotoUrl(row.objectKey, ttlSec);
  } catch {
    url = null;
  }
  return {
    id: row.id,
    source: row.source as SymptomPhotoSource,
    visitId: row.visitId ?? null,
    vcConsultationId: row.vcConsultationId ?? null,
    patientId: row.patientId ?? null,
    bodySite: row.bodySite ?? null,
    caption: row.caption ?? null,
    includedInSoap: row.includedInSoap,
    aiStatus: row.aiStatus as SymptomPhotoAiStatus,
    aiFindings: row.aiFindings ?? null,
    aiModel: row.aiModel ?? null,
    aiError: row.aiError ?? null,
    aiAnalyzedAt: row.aiAnalyzedAt ? new Date(row.aiAnalyzedAt).toISOString() : null,
    uploadedBy: row.uploadedBy ?? null,
    createdAt: new Date(row.createdAt).toISOString(),
    url,
  };
}

export async function toPhotoViews(
  rows: ConsultationSymptomPhoto[],
  ttlSec: number = DEFAULT_VIEW_TTL_SECONDS,
): Promise<SymptomPhotoView[]> {
  return Promise.all(rows.map((r) => toPhotoView(r, ttlSec)));
}

/* ───────────────────────── AI orchestration ───────────────────────── */

export interface AnalyzePhotoContext {
  patient_context?: Record<string, unknown>;
  clinical_context?: Record<string, unknown>;
  preferred_language?: string;
  user_id?: number;
}

/**
 * Run vision analysis for one stored photo and persist the result. Reads the
 * image back from object storage, routes through the configured vision model
 * via `aiHub.analyzeImages`, and writes findings / model / status onto the row.
 *
 * Designed to be awaited or fired-and-forgotten — it never throws; failures are
 * recorded as `ai_status = 'error' | 'unavailable'` so the UI can surface them.
 */
export async function analyzePhoto(
  photoId: number,
  ctx: AnalyzePhotoContext = {},
): Promise<void> {
  let row: ConsultationSymptomPhoto | undefined;
  try {
    row = await getPhotoById(photoId);
    if (!row) return;

    const image = await readSymptomPhotoBase64(row.objectKey);
    if (!image) {
      await db
        .update(consultationSymptomPhotosTable)
        .set({
          aiStatus: "unavailable",
          aiError: "Object storage not configured",
          updatedAt: new Date(),
        })
        .where(eq(consultationSymptomPhotosTable.id, photoId));
      return;
    }

    await setAiStatus(photoId, "analyzing");

    const promptParts = ["Analyse the attached pre-consultation symptom photo."];
    if (row.bodySite) promptParts.push(`Body site noted by staff: ${row.bodySite}.`);
    if (row.caption) promptParts.push(`Caption: ${row.caption}.`);

    const resp = await aiHub.analyzeImages({
      task: SYMPTOM_PHOTO_TASK,
      module: "vision",
      images: [{ data: image.data, mime_type: image.mimeType }],
      prompt: promptParts.join(" "),
      patient_context: ctx.patient_context,
      clinical_context: ctx.clinical_context,
      preferred_language: ctx.preferred_language || "en",
      org_id: row.orgId,
      branch_id: row.branchId ?? undefined,
      patient_id: row.patientId ?? undefined,
      entity_type: "consultation_symptom_photo",
      entity_id: photoId,
      user_id: ctx.user_id,
    });

    if (resp.status === "success" && resp.result != null) {
      const model = resp.resolved
        ? `${resp.resolved.providerId}/${resp.resolved.modelId}`
        : null;
      await db
        .update(consultationSymptomPhotosTable)
        .set({
          aiStatus: "done",
          aiFindings: resp.result as Record<string, unknown>,
          aiModel: model,
          aiError: null,
          aiAnalyzedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(consultationSymptomPhotosTable.id, photoId));
      return;
    }

    const status: SymptomPhotoAiStatus =
      resp.status === "timeout" || resp.status === "unavailable"
        ? "unavailable"
        : "error";
    await db
      .update(consultationSymptomPhotosTable)
      .set({
        aiStatus: status,
        aiError: resp.error || `AI analysis ${resp.status}`,
        updatedAt: new Date(),
      })
      .where(eq(consultationSymptomPhotosTable.id, photoId));
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    try {
      await db
        .update(consultationSymptomPhotosTable)
        .set({ aiStatus: "error", aiError: message, updatedAt: new Date() })
        .where(eq(consultationSymptomPhotosTable.id, photoId));
    } catch {
      // best-effort; the original failure is what matters
    }
  }
}
