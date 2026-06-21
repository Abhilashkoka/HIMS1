/**
 * Physiotherapy & Rehab addon — Episode Documents router.
 *
 * Clinicians attach clinical paperwork (consent forms, imaging reports,
 * referral letters) to a care episode. Bytes live in App Storage; metadata
 * lives in `physio_episode_documents`.
 *
 * Endpoints:
 *   GET    /api/physio/episodes/:episodeId/documents   — list (fresh signed URLs)
 *   POST   /api/physio/episodes/:episodeId/documents   — upload (base64)
 *   DELETE /api/physio/documents/:documentId           — remove (row + object)
 *
 * All routes are branch-scoped: the parent episode's branch must be within the
 * caller's allowed branch set, mirroring the symptom-photos router.
 */
import { Router, type Request, type Response } from "express";
import express from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { assertBranchAllowed } from "../../middleware/require-permission";
import {
  ensurePhysioDocumentTables,
  listDocumentsForEpisode,
  insertDocument,
  getDocumentById,
  deleteDocumentRow,
  toDocumentView,
  toDocumentViews,
  isPhysioDocumentCategory,
  type PhysioDocumentCategory,
} from "../../services/physio/documents";
import {
  uploadPhysioDocument,
  deletePhysioDocument,
  isAllowedDocumentMime,
  isPhysioDocumentStorageConfigured,
  MAX_DOCUMENT_BYTES,
} from "../../services/physio/document-storage";

const router = Router();

/** Larger body parser only for the base64 upload route (~34 MB encoded for 25 MB raw). */
const documentJson = express.json({ limit: "36mb" });

function resolveOrgId(req: Request): number {
  return (req.user as { orgId?: number } | undefined)?.orgId ?? 1;
}

/** Load an episode's branch + patient and assert the caller may access that branch. */
async function loadEpisodeScoped(
  req: Request,
  res: Response,
  episodeId: number,
): Promise<{ branchId: number | null; patientId: number | null } | null> {
  const orgId = resolveOrgId(req);
  const r = await db.execute(sql`
    SELECT branch_id, patient_id FROM physio_care_episodes
     WHERE id = ${episodeId} AND org_id = ${orgId}
     LIMIT 1
  `);
  const row = r.rows?.[0] as
    | { branch_id: number | null; patient_id: number | null }
    | undefined;
  if (!row) {
    res.status(404).json({ code: "EPISODE_NOT_FOUND" });
    return null;
  }
  const branchId: number | null =
    row.branch_id != null ? Number(row.branch_id) : null;
  if (branchId != null && !assertBranchAllowed(req, res, branchId)) return null;
  return {
    branchId,
    patientId: row.patient_id != null ? Number(row.patient_id) : null,
  };
}

const uploadSchema = z
  .object({
    fileBase64: z.string().min(1),
    fileName: z.string().min(1).max(255),
    contentType: z.string().min(1).max(128),
    category: z.string().max(24).optional(),
    description: z.string().max(1024).optional(),
  })
  .strict();

/**
 * POST /api/physio/episodes/:episodeId/documents
 * Upload one clinical document (base64) attached to the episode.
 */
router.post(
  "/physio/episodes/:episodeId/documents",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "edit"),
  documentJson,
  async (req: Request, res: Response) => {
    try {
      const episodeId = Number(req.params.episodeId);
      if (!Number.isInteger(episodeId) || episodeId <= 0) {
        return res.status(400).json({ code: "INVALID_EPISODE_ID" });
      }
      if (!isPhysioDocumentStorageConfigured()) {
        return res.status(503).json({ code: "STORAGE_NOT_CONFIGURED" });
      }
      const parsed = uploadSchema.safeParse(req.body);
      if (!parsed.success) {
        return res
          .status(400)
          .json({ code: "INVALID_BODY", details: parsed.error.format() });
      }
      const mime = parsed.data.contentType.toLowerCase();
      if (!isAllowedDocumentMime(mime)) {
        return res
          .status(415)
          .json({ code: "UNSUPPORTED_FILE_TYPE", message: `Unsupported file type: ${mime}` });
      }
      const category: PhysioDocumentCategory =
        parsed.data.category && isPhysioDocumentCategory(parsed.data.category)
          ? parsed.data.category
          : "other";

      const scope = await loadEpisodeScoped(req, res, episodeId);
      if (!scope) return;

      await ensurePhysioDocumentTables();

      const base64 = parsed.data.fileBase64.replace(/^data:[^;]+;base64,/, "");
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length === 0) {
        return res.status(400).json({ code: "EMPTY_FILE" });
      }
      if (bytes.length > MAX_DOCUMENT_BYTES) {
        return res.status(413).json({
          code: "FILE_TOO_LARGE",
          message: `File exceeds the ${Math.floor(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB limit`,
        });
      }

      const stored = await uploadPhysioDocument(bytes, mime);
      if (!stored) {
        return res.status(503).json({ code: "STORAGE_NOT_CONFIGURED" });
      }

      const row = await insertDocument({
        orgId: resolveOrgId(req),
        branchId: scope.branchId,
        episodeId,
        patientId: scope.patientId,
        category,
        fileName: parsed.data.fileName,
        objectKey: stored.key,
        contentType: stored.contentType,
        fileSize: stored.size,
        description: parsed.data.description ?? null,
        uploadedBy: req.user?.userId ?? null,
      });

      const view = await toDocumentView(row);
      return res.status(201).json(view);
    } catch (err: unknown) {
      req.log?.error({ err }, "[physio documents POST] failed");
      return res.status(500).json({ code: "PHYSIO_DOCUMENT_UPLOAD_FAILED" });
    }
  },
);

/**
 * GET /api/physio/episodes/:episodeId/documents
 * List an episode's documents with fresh signed download URLs.
 */
router.get(
  "/physio/episodes/:episodeId/documents",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "view"),
  async (req: Request, res: Response) => {
    try {
      const episodeId = Number(req.params.episodeId);
      if (!Number.isInteger(episodeId) || episodeId <= 0) {
        return res.status(400).json({ code: "INVALID_EPISODE_ID" });
      }
      const scope = await loadEpisodeScoped(req, res, episodeId);
      if (!scope) return;
      await ensurePhysioDocumentTables();
      const rows = await listDocumentsForEpisode(resolveOrgId(req), episodeId);
      const documents = await toDocumentViews(rows);
      return res.json({
        documents,
        storageConfigured: isPhysioDocumentStorageConfigured(),
      });
    } catch (err: unknown) {
      req.log?.error({ err }, "[physio documents GET] failed");
      return res.status(500).json({ code: "PHYSIO_DOCUMENTS_LIST_FAILED" });
    }
  },
);

/**
 * DELETE /api/physio/documents/:documentId
 * Remove a document (DB row + stored object).
 */
router.delete(
  "/physio/documents/:documentId",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "delete"),
  async (req: Request, res: Response) => {
    try {
      const documentId = Number(req.params.documentId);
      if (!Number.isInteger(documentId) || documentId <= 0) {
        return res.status(400).json({ code: "INVALID_DOCUMENT_ID" });
      }
      await ensurePhysioDocumentTables();
      const row = await getDocumentById(documentId);
      if (!row || Number(row.org_id) !== resolveOrgId(req)) {
        return res.status(404).json({ code: "DOCUMENT_NOT_FOUND" });
      }
      const branchId = row.branch_id != null ? Number(row.branch_id) : null;
      if (branchId != null && !assertBranchAllowed(req, res, branchId)) return;
      await deleteDocumentRow(row.id);
      void deletePhysioDocument(row.object_key);
      return res.json({ ok: true, id: Number(row.id) });
    } catch (err: unknown) {
      req.log?.error({ err }, "[physio documents DELETE] failed");
      return res.status(500).json({ code: "PHYSIO_DOCUMENT_DELETE_FAILED" });
    }
  },
);

export default router;
