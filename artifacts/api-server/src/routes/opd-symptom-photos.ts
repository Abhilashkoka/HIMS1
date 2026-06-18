import { Router, type IRouter, type Request, type Response } from "express";
import express from "express";
import { z } from "zod";
import { pool } from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { assertBranchAllowed } from "../middleware/require-permission";
import {
  ensureSymptomPhotoTables,
  insertPhoto,
  listPhotosForVisit,
  getPhotoById,
  setIncludedInSoap,
  deletePhotoRow,
  analyzePhoto,
  toPhotoView,
  toPhotoViews,
  type AnalyzePhotoContext,
} from "../services/symptom-photos";
import {
  uploadSymptomPhoto,
  deleteSymptomPhoto,
  isAllowedImageMime,
  isSymptomPhotoStorageConfigured,
} from "../services/symptom-photo-storage";

/**
 * OPD pre-consultation symptom photos.
 *
 * A nurse captures photos on a clinic mobile device before the doctor sees the
 * patient. Each photo is stored in object storage and (by default) analyzed by
 * the vision-capable LLM on upload. The doctor decides per-photo whether it is
 * surfaced inside the SOAP note via `included_in_soap`.
 *
 * All routes are branch-scoped: the parent OPD visit's branch must be within
 * the caller's allowed branch set.
 */

const router: IRouter = Router();

/** Larger body parser only for the base64 upload route. */
const photoJson = express.json({ limit: "12mb" });

function resolveOrgId(req: Request): number {
  return (req.user as { orgId?: number } | undefined)?.orgId ?? 1;
}

/** Load a visit's branch + patient and assert the caller may access that branch. */
async function loadVisitScoped(
  req: Request,
  res: Response,
  visitId: number,
): Promise<{ branchId: number | null; patientId: number | null } | null> {
  const r = await pool.query(
    "SELECT branch_id, patient_id FROM opd_visits WHERE id = $1",
    [visitId],
  );
  if (r.rows.length === 0) {
    res.status(404).json({ error: "Visit not found" });
    return null;
  }
  const branchId: number | null = r.rows[0].branch_id ?? null;
  if (branchId != null && !assertBranchAllowed(req, res, branchId)) return null;
  return { branchId, patientId: r.rows[0].patient_id ?? null };
}

/** Build a minimal patient context for the vision prompt. */
async function loadPatientContext(
  patientId: number | null,
): Promise<Record<string, unknown> | undefined> {
  if (patientId == null) return undefined;
  const r = await pool.query(
    `SELECT date_of_birth, gender, known_allergies, chronic_conditions
       FROM patients WHERE id = $1`,
    [patientId],
  );
  const p = r.rows[0];
  if (!p) return undefined;
  const age = p.date_of_birth
    ? Math.floor((Date.now() - new Date(p.date_of_birth).getTime()) / 31557600000)
    : undefined;
  return {
    age,
    gender: p.gender ?? undefined,
    known_allergies: p.known_allergies ?? undefined,
    chronic_conditions: p.chronic_conditions ?? undefined,
  };
}

const uploadSchema = z
  .object({
    imageBase64: z.string().min(1),
    contentType: z.string().min(1).max(128),
    bodySite: z.string().max(128).optional(),
    caption: z.string().max(512).optional(),
  })
  .strict();

/**
 * POST /api/opd/visits/:visitId/symptom-photos
 * Upload one symptom photo (base64) and kick off async AI analysis.
 */
router.post(
  "/opd/visits/:visitId/symptom-photos",
  requireAuth,
  requireRbac("opd", null, null, "create"),
  photoJson,
  async (req: Request, res: Response) => {
    try {
      const visitId = Number(req.params.visitId);
      if (!Number.isInteger(visitId)) {
        return res.status(400).json({ error: "Invalid visit id" });
      }
      if (!isSymptomPhotoStorageConfigured()) {
        return res.status(503).json({ error: "Object storage is not configured" });
      }
      const parsed = uploadSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid payload", details: parsed.error.flatten() });
      }
      const mime = parsed.data.contentType.toLowerCase();
      if (!isAllowedImageMime(mime)) {
        return res.status(415).json({ error: `Unsupported image type: ${mime}` });
      }

      const scope = await loadVisitScoped(req, res, visitId);
      if (!scope) return;

      await ensureSymptomPhotoTables();

      const base64 = parsed.data.imageBase64.replace(/^data:[^;]+;base64,/, "");
      const bytes = Buffer.from(base64, "base64");
      if (bytes.length === 0) {
        return res.status(400).json({ error: "Empty image" });
      }

      const stored = await uploadSymptomPhoto(bytes, mime);
      if (!stored) {
        return res.status(503).json({ error: "Object storage is not configured" });
      }

      const orgId = resolveOrgId(req);
      const row = await insertPhoto({
        orgId,
        branchId: scope.branchId,
        source: "opd_nurse",
        visitId,
        patientId: scope.patientId,
        objectKey: stored.key,
        contentType: stored.contentType,
        fileSize: stored.size,
        bodySite: parsed.data.bodySite ?? null,
        caption: parsed.data.caption ?? null,
        uploadedBy: req.user?.userId ?? null,
      });

      // Fire-and-forget AI analysis with patient context.
      const patientContext = await loadPatientContext(scope.patientId);
      const ctx: AnalyzePhotoContext = {
        patient_context: patientContext,
        user_id: req.user?.userId,
      };
      void analyzePhoto(row.id, ctx);

      const view = await toPhotoView(row);
      return res.status(201).json(view);
    } catch (err: unknown) {
      req.log?.error({ err }, "[opd-symptom-photos POST] failed");
      return res.status(500).json({ error: "Failed to upload symptom photo" });
    }
  },
);

/**
 * GET /api/opd/visits/:visitId/symptom-photos
 * List a visit's photos with fresh signed URLs + AI findings.
 */
router.get(
  "/opd/visits/:visitId/symptom-photos",
  requireAuth,
  requireRbac("opd", null, null, "view"),
  async (req: Request, res: Response) => {
    try {
      const visitId = Number(req.params.visitId);
      if (!Number.isInteger(visitId)) {
        return res.status(400).json({ error: "Invalid visit id" });
      }
      const scope = await loadVisitScoped(req, res, visitId);
      if (!scope) return;
      await ensureSymptomPhotoTables();
      const rows = await listPhotosForVisit(resolveOrgId(req), visitId);
      const views = await toPhotoViews(rows);
      return res.json({ photos: views, storageConfigured: isSymptomPhotoStorageConfigured() });
    } catch (err: unknown) {
      req.log?.error({ err }, "[opd-symptom-photos GET] failed");
      return res.status(500).json({ error: "Failed to list symptom photos" });
    }
  },
);

/** Load a photo by id and assert branch access; returns the row or null (after responding). */
async function loadPhotoScoped(
  req: Request,
  res: Response,
): Promise<Awaited<ReturnType<typeof getPhotoById>> | null> {
  const photoId = Number(req.params.photoId);
  if (!Number.isInteger(photoId)) {
    res.status(400).json({ error: "Invalid photo id" });
    return null;
  }
  await ensureSymptomPhotoTables();
  const row = await getPhotoById(photoId);
  if (!row || row.orgId !== resolveOrgId(req)) {
    res.status(404).json({ error: "Photo not found" });
    return null;
  }
  if (row.branchId != null && !assertBranchAllowed(req, res, row.branchId)) {
    return null;
  }
  return row;
}

const includeSchema = z.object({ included: z.boolean() }).strict();

/**
 * PATCH /api/opd/symptom-photos/:photoId/include
 * Toggle whether the photo (and its AI findings) appear in the SOAP note.
 */
router.patch(
  "/opd/symptom-photos/:photoId/include",
  requireAuth,
  requireRbac("opd", null, null, "edit"),
  async (req: Request, res: Response) => {
    try {
      const parsed = includeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid payload" });
      }
      const row = await loadPhotoScoped(req, res);
      if (!row) return;
      await setIncludedInSoap(row.id, parsed.data.included);
      const updated = await getPhotoById(row.id);
      return res.json(updated ? await toPhotoView(updated) : { id: row.id });
    } catch (err: unknown) {
      req.log?.error({ err }, "[opd-symptom-photos PATCH include] failed");
      return res.status(500).json({ error: "Failed to update photo" });
    }
  },
);

/**
 * POST /api/opd/symptom-photos/:photoId/reanalyze
 * Manually re-run AI vision analysis for one photo.
 */
router.post(
  "/opd/symptom-photos/:photoId/reanalyze",
  requireAuth,
  requireRbac("opd", null, null, "edit"),
  async (req: Request, res: Response) => {
    try {
      const row = await loadPhotoScoped(req, res);
      if (!row) return;
      const patientContext = await loadPatientContext(row.patientId ?? null);
      await analyzePhoto(row.id, {
        patient_context: patientContext,
        user_id: req.user?.userId,
      });
      const updated = await getPhotoById(row.id);
      return res.json(updated ? await toPhotoView(updated) : { id: row.id });
    } catch (err: unknown) {
      req.log?.error({ err }, "[opd-symptom-photos reanalyze] failed");
      return res.status(500).json({ error: "Failed to re-analyze photo" });
    }
  },
);

/**
 * DELETE /api/opd/symptom-photos/:photoId
 * Remove a photo (DB row + stored object).
 */
router.delete(
  "/opd/symptom-photos/:photoId",
  requireAuth,
  requireRbac("opd", null, null, "delete"),
  async (req: Request, res: Response) => {
    try {
      const row = await loadPhotoScoped(req, res);
      if (!row) return;
      await deletePhotoRow(row.id);
      void deleteSymptomPhoto(row.objectKey);
      return res.json({ ok: true, id: row.id });
    } catch (err: unknown) {
      req.log?.error({ err }, "[opd-symptom-photos DELETE] failed");
      return res.status(500).json({ error: "Failed to delete photo" });
    }
  },
);

export default router;
