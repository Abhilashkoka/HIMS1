/**
 * Physiotherapy & Rehab addon — Initial / Progress / Discharge
 * Assessments router (Phase 2).
 *
 * Endpoints (all auth + physioFeatureGuard + RBAC):
 *   GET    /api/physio/assessments/episode/:episodeId
 *   POST   /api/physio/assessments
 *   GET    /api/physio/assessments/:id
 *   PUT    /api/physio/assessments/:id
 *   POST   /api/physio/assessments/:id/sign
 *
 * Branch scoping is enforced by joining through the parent episode,
 * which carries `branch_id`. The assessment table itself is keyed by
 * episode + patient and inherits scope via that join.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioInitialAssessmentsTable,
  physioCareEpisodesTable,
} from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const ASSESSMENT_TYPES = ["initial", "progress", "discharge"] as const;
const ONSET_TYPES = ["post_surgical", "traumatic", "insidious", "post_infective", "other"] as const;

// ── bodyChartData (PainMarker[]) contract ────────────────────────
//
// The pain-marker shape must round-trip the explicit `side` label
// added in Task #1189 so reloading an assessment doesn't quietly
// drop or rederive it. We validate the shape here on the wire so
// the field is documented and protected by the schema instead of
// surviving accidentally as an unknown key.
//
// Compatibility constraints (Task #1203):
//   - `side` is OPTIONAL: rows persisted before #1189 don't have
//     it, and the client (`BodyChartCanvas.ensureSide`) backfills
//     missing values from the marker coordinate. Saving such a
//     payload again must not be rejected.
//   - `.passthrough()` keeps any forward-compatible extra keys
//     (e.g. future annotation metadata) instead of stripping them,
//     so a newer client writing through an older server doesn't
//     silently lose data.
const PAIN_TYPES = ["sharp", "dull", "burning", "aching", "numbness"] as const;
const BODY_SIDES = ["left", "right", "midline"] as const;

export const painMarkerSchema = z
  .object({
    id: z.string().min(1),
    x: z.number(),
    y: z.number(),
    view: z.enum(["front", "back"]),
    painType: z.enum(PAIN_TYPES),
    side: z.enum(BODY_SIDES).optional(),
  })
  .passthrough();

export const bodyChartDataSchema = z.array(painMarkerSchema);

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}

/**
 * Verify the caller may access the given episode (org + branch
 * scope). Returns the episode row, or null if not visible. Used by
 * every assessment handler so the assessment row inherits the
 * episode's branch isolation without storing branch_id twice.
 */
async function loadVisibleEpisode(req: any, episodeId: number): Promise<{
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
} | null> {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const conds: any[] = [
    eq(physioCareEpisodesTable.id, episodeId),
    eq(physioCareEpisodesTable.orgId, orgId),
  ];
  const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select({
      id: physioCareEpisodesTable.id,
      orgId: physioCareEpisodesTable.orgId,
      branchId: physioCareEpisodesTable.branchId,
      patientId: physioCareEpisodesTable.patientId,
    })
    .from(physioCareEpisodesTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

// ── GET /assessments/episode/:episodeId ───────────────────────────
router.get(
  "/physio/assessments/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" });
        return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const rows = await db
        .select()
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.episodeId, episodeId),
            eq(physioInitialAssessmentsTable.orgId, ep.orgId),
          ),
        )
        .orderBy(desc(physioInitialAssessmentsTable.assessmentDate));
      res.json({ assessments: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio assessments list failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENTS_LIST_FAILED" });
    }
  },
);

// ── POST /assessments ────────────────────────────────────────────
const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    assessmentType: z.enum(ASSESSMENT_TYPES).default("initial"),
    chiefComplaint: z.string().optional(),
    onsetDate: z.string().optional(),
    onsetType: z.enum(ONSET_TYPES).optional(),
    durationWeeks: z.number().int().min(0).optional(),
    painScoreNrs: z.number().int().min(0).max(10).optional(),
    bodyChartData: bodyChartDataSchema.optional(),
    aggravatingFactors: z.string().optional(),
    easingFactors: z.string().optional(),
    previousEpisodes: z.boolean().optional(),
    previousPhysio: z.boolean().optional(),
    previousPhysioOutcome: z.string().optional(),
    redFlags: z.unknown().optional(),
    yellowFlags: z.unknown().optional(),
    posturalFindings: z.string().optional(),
    gaitFindings: z.string().optional(),
    romMeasurements: z.unknown().optional(),
    strengthTesting: z.unknown().optional(),
    specialTests: z.unknown().optional(),
    neurologicalFindings: z.unknown().optional(),
    functionalScores: z.unknown().optional(),
    clinicalImpression: z.string().optional(),
    physioDiagnosis: z.string().optional(),
    icd10Suggestion: z.string().max(20).optional(),
    precautions: z.string().optional(),
    contraindications: z.string().optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/assessments",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const ep = await loadVisibleEpisode(req, parsed.data.episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const [row] = await db
        .insert(physioInitialAssessmentsTable)
        .values({
          orgId: ep.orgId,
          episodeId: ep.id,
          patientId: ep.patientId,
          physioId: parsed.data.physioId ?? req.user?.userId ?? null,
          assessmentType: parsed.data.assessmentType,
          chiefComplaint: parsed.data.chiefComplaint,
          onsetDate: parsed.data.onsetDate,
          onsetType: parsed.data.onsetType,
          durationWeeks: parsed.data.durationWeeks,
          painScoreNrs: parsed.data.painScoreNrs,
          bodyChartData: parsed.data.bodyChartData as any,
          aggravatingFactors: parsed.data.aggravatingFactors,
          easingFactors: parsed.data.easingFactors,
          previousEpisodes: parsed.data.previousEpisodes,
          previousPhysio: parsed.data.previousPhysio,
          previousPhysioOutcome: parsed.data.previousPhysioOutcome,
          redFlags: parsed.data.redFlags as any,
          yellowFlags: parsed.data.yellowFlags as any,
          posturalFindings: parsed.data.posturalFindings,
          gaitFindings: parsed.data.gaitFindings,
          romMeasurements: parsed.data.romMeasurements as any,
          strengthTesting: parsed.data.strengthTesting as any,
          specialTests: parsed.data.specialTests as any,
          neurologicalFindings: parsed.data.neurologicalFindings as any,
          functionalScores: parsed.data.functionalScores as any,
          clinicalImpression: parsed.data.clinicalImpression,
          physioDiagnosis: parsed.data.physioDiagnosis,
          icd10Suggestion: parsed.data.icd10Suggestion,
          precautions: parsed.data.precautions,
          contraindications: parsed.data.contraindications,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment create failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_CREATE_FAILED" });
    }
  },
);

// ── GET /assessments/:id ─────────────────────────────────────────
router.get(
  "/physio/assessments/:id",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Branch-scope check via parent episode.
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment get failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_GET_FAILED" });
    }
  },
);

// ── PUT /assessments/:id ─────────────────────────────────────────
const updateBody = z
  .object({
    episodeId: z.number().int().positive().optional(),
    assessmentType: z.enum(ASSESSMENT_TYPES).optional(),
    chiefComplaint: z.string().nullable().optional(),
    onsetDate: z.string().nullable().optional(),
    onsetType: z.enum(ONSET_TYPES).nullable().optional(),
    durationWeeks: z.number().int().min(0).nullable().optional(),
    painScoreNrs: z.number().int().min(0).max(10).nullable().optional(),
    bodyChartData: bodyChartDataSchema.nullable().optional(),
    aggravatingFactors: z.string().nullable().optional(),
    easingFactors: z.string().nullable().optional(),
    previousEpisodes: z.boolean().nullable().optional(),
    previousPhysio: z.boolean().nullable().optional(),
    previousPhysioOutcome: z.string().nullable().optional(),
    redFlags: z.unknown().nullable().optional(),
    yellowFlags: z.unknown().nullable().optional(),
    posturalFindings: z.string().nullable().optional(),
    gaitFindings: z.string().nullable().optional(),
    romMeasurements: z.unknown().nullable().optional(),
    strengthTesting: z.unknown().nullable().optional(),
    specialTests: z.unknown().nullable().optional(),
    neurologicalFindings: z.unknown().nullable().optional(),
    functionalScores: z.unknown().nullable().optional(),
    clinicalImpression: z.string().nullable().optional(),
    physioDiagnosis: z.string().nullable().optional(),
    icd10Suggestion: z.string().max(20).nullable().optional(),
    precautions: z.string().nullable().optional(),
    contraindications: z.string().nullable().optional(),
    physioId: z.number().int().positive().nullable().optional(),
  })
  .strict();

router.put(
  "/physio/assessments/:id",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [existing] = await db
        .select({
          id: physioInitialAssessmentsTable.id,
          episodeId: physioInitialAssessmentsTable.episodeId,
          signedAt: physioInitialAssessmentsTable.signedAt,
        })
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.signedAt) {
        res.status(409).json({ code: "ASSESSMENT_LOCKED", message: "signed assessments are immutable" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      const fields: Array<keyof typeof parsed.data> = [
        "assessmentType", "chiefComplaint", "onsetDate", "onsetType",
        "durationWeeks", "painScoreNrs", "bodyChartData", "aggravatingFactors",
        "easingFactors", "previousEpisodes", "previousPhysio",
        "previousPhysioOutcome", "redFlags", "yellowFlags", "posturalFindings",
        "gaitFindings", "romMeasurements", "strengthTesting", "specialTests",
        "neurologicalFindings", "functionalScores", "clinicalImpression",
        "physioDiagnosis", "icd10Suggestion", "precautions", "contraindications",
      ];
      for (const k of fields) {
        if (parsed.data[k] !== undefined) patch[k as string] = parsed.data[k] as any;
      }
      const [row] = await db
        .update(physioInitialAssessmentsTable)
        .set(patch as any)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment update failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_UPDATE_FAILED" });
    }
  },
);

// ── POST /assessments/:id/sign ───────────────────────────────────
router.post(
  "/physio/assessments/:id/sign",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioInitialAssessmentsTable.id,
          episodeId: physioInitialAssessmentsTable.episodeId,
          signedAt: physioInitialAssessmentsTable.signedAt,
          physioDiagnosis: physioInitialAssessmentsTable.physioDiagnosis,
          clinicalImpression: physioInitialAssessmentsTable.clinicalImpression,
        })
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.signedAt) {
        res.status(409).json({ code: "ALREADY_SIGNED" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Sign-off gate: require at least one of physio_diagnosis or
      // clinical_impression so we don't lock empty stubs.
      if (!existing.physioDiagnosis && !existing.clinicalImpression) {
        res.status(422).json({ code: "ASSESSMENT_INCOMPLETE", message: "physio_diagnosis or clinical_impression required" });
        return;
      }
      const [row] = await db
        .update(physioInitialAssessmentsTable)
        .set({ signedAt: new Date(), updatedAt: new Date() } as any)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment sign failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_SIGN_FAILED" });
    }
  },
);

export default router;
