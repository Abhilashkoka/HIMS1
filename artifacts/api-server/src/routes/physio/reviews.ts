/**
 * Physiotherapy & Rehab addon — Progress Reviews router (Phase 5).
 *
 * Endpoints:
 *   GET    /api/physio/reviews/episode/:episodeId
 *   POST   /api/physio/reviews
 *   GET    /api/physio/reviews/:id
 *   PUT    /api/physio/reviews/:id
 *
 * A progress review is a periodic clinical re-evaluation (typically
 * every plan.review_interval_sessions). It does NOT lock like an
 * assessment — clinicians may revise interpretation as data arrives.
 * RBAC piggybacks on `physio_assessments` since the spec lists
 * Progress under the Assessments screen.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioProgressReviewsTable,
  physioCareEpisodesTable,
} from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const TRAJECTORIES = ["improving", "static", "deteriorating", "mixed"] as const;
const DECISIONS = ["continue", "modify_plan", "discharge", "refer_back"] as const;

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}

async function loadVisibleEpisode(req: any, episodeId: number) {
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

router.get(
  "/physio/reviews/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" }); return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const rows = await db
        .select()
        .from(physioProgressReviewsTable)
        .where(
          and(
            eq(physioProgressReviewsTable.episodeId, episodeId),
            eq(physioProgressReviewsTable.orgId, ep.orgId),
          ),
        )
        .orderBy(desc(physioProgressReviewsTable.reviewDate));
      res.json({ reviews: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio reviews list failed");
      res.status(500).json({ code: "PHYSIO_REVIEWS_LIST_FAILED" });
    }
  },
);

const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    painScore: z.number().int().min(0).max(10).optional(),
    romMeasurements: z.unknown().optional(),
    strengthTesting: z.unknown().optional(),
    functionalScores: z.unknown().optional(),
    goalsReview: z.unknown().optional(),
    aiTrajectory: z.enum(TRAJECTORIES).optional(),
    aiTrajectoryDetail: z.string().optional(),
    clinicalDecision: z.enum(DECISIONS).optional(),
    planModificationNotes: z.string().optional(),
    referringDoctorNotified: z.boolean().optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/reviews",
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
      // Compute "sessions since last review" for the badge / kpi.
      const sinceRes = await db.execute<{ n: string }>(sql`
        SELECT COUNT(*)::text AS n
          FROM physio_session_notes
         WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}
           AND attendance_status = 'present'
           AND session_date > COALESCE(
             (SELECT MAX(review_date)::date FROM physio_progress_reviews
                WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}),
             '1970-01-01'::date
           )
      `);
      const sessionsSinceLast = Number(sinceRes.rows?.[0]?.n ?? 0);
      const [row] = await db
        .insert(physioProgressReviewsTable)
        .values({
          orgId: ep.orgId,
          episodeId: ep.id,
          patientId: ep.patientId,
          physioId: parsed.data.physioId ?? req.user?.userId ?? null,
          sessionsSinceLast,
          painScore: parsed.data.painScore,
          romMeasurements: parsed.data.romMeasurements as any,
          strengthTesting: parsed.data.strengthTesting as any,
          functionalScores: parsed.data.functionalScores as any,
          goalsReview: parsed.data.goalsReview as any,
          aiTrajectory: parsed.data.aiTrajectory,
          aiTrajectoryDetail: parsed.data.aiTrajectoryDetail,
          clinicalDecision: parsed.data.clinicalDecision,
          planModificationNotes: parsed.data.planModificationNotes,
          referringDoctorNotified: parsed.data.referringDoctorNotified ?? false,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio review create failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_CREATE_FAILED" });
    }
  },
);

router.get(
  "/physio/reviews/:id",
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
        .from(physioProgressReviewsTable)
        .where(
          and(
            eq(physioProgressReviewsTable.id, id),
            eq(physioProgressReviewsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio review get failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_GET_FAILED" });
    }
  },
);

const updateBody = createBody.partial().extend({});

router.put(
  "/physio/reviews/:id",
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
          id: physioProgressReviewsTable.id,
          episodeId: physioProgressReviewsTable.episodeId,
        })
        .from(physioProgressReviewsTable)
        .where(
          and(
            eq(physioProgressReviewsTable.id, id),
            eq(physioProgressReviewsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const patch: Record<string, unknown> = {};
      const fields: Array<keyof typeof parsed.data> = [
        "painScore", "romMeasurements", "strengthTesting", "functionalScores",
        "goalsReview", "aiTrajectory", "aiTrajectoryDetail", "clinicalDecision",
        "planModificationNotes", "referringDoctorNotified",
      ];
      for (const k of fields) {
        if (parsed.data[k] !== undefined) patch[k as string] = parsed.data[k] as any;
      }
      const [row] = await db
        .update(physioProgressReviewsTable)
        .set(patch as any)
        .where(
          and(
            eq(physioProgressReviewsTable.id, id),
            eq(physioProgressReviewsTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio review update failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_UPDATE_FAILED" });
    }
  },
);

export default router;
