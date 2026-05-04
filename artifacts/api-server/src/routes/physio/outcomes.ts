/**
 * Physiotherapy & Rehab addon — Outcome Scores (Phase 8).
 *
 * Endpoints:
 *   GET    /api/physio/outcomes/episode/:episodeId
 *   POST   /api/physio/outcomes
 *   GET    /api/physio/outcomes/:id
 *   PUT    /api/physio/outcomes/:id
 *   DELETE /api/physio/outcomes/:id
 *
 * On insert, if there is an existing baseline row for the same
 * (episode, score_name), `change_from_baseline` and `mcid_achieved`
 * are computed server-side from `raw_score`. MCID thresholds are
 * conservative defaults — a future settings table can override them
 * per-org.
 *
 * RBAC: piggybacks on `physio_reports` (the spec lists Outcomes
 * under the Physio Reports screen).
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioOutcomeScoresTable,
  physioCareEpisodesTable,
} from "@workspace/db";
import { and, asc, eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { MCID_THRESHOLDS, IMPROVE_DIRECTION } from "../../services/physio/aiFallback";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const SCORE_NAMES = [
  "NPRS", "KOOS", "OKS", "DASH", "NDI", "ODI", "LEFS", "TUG", "BBS",
  "HOOS", "WOMAC", "Barthel", "MAS", "PSFS", "other",
] as const;
const MEASUREMENT_POINTS = [
  "baseline", "week_2", "week_4", "mid_treatment", "discharge",
  "follow_up_3m", "follow_up_6m",
] as const;

/** Re-exported from aiFallback.ts for convenience in this module. */
const MCID = MCID_THRESHOLDS;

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
  "/physio/outcomes/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_reports", null, "view"),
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
        .from(physioOutcomeScoresTable)
        .where(
          and(
            eq(physioOutcomeScoresTable.episodeId, episodeId),
            eq(physioOutcomeScoresTable.orgId, ep.orgId),
          ),
        )
        .orderBy(asc(physioOutcomeScoresTable.scoreName), asc(physioOutcomeScoresTable.scoreDate));
      res.json({ outcomes: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio outcomes list failed");
      res.status(500).json({ code: "PHYSIO_OUTCOMES_LIST_FAILED" });
    }
  },
);

const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    scoreName: z.enum(SCORE_NAMES),
    measurementPoint: z.enum(MEASUREMENT_POINTS).optional(),
    rawScore: z.number().optional(),
    maxScore: z.number().optional(),
    interpretation: z.string().optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/outcomes",
  requireAuth,
  requireRbac("physio", "physio_reports", null, "create"),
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
      // Compute change_from_baseline + mcid_achieved when a baseline
      // row exists for the same (episode, score_name).
      let changeFromBaseline: number | null = null;
      let mcidAchieved: boolean | null = null;
      if (parsed.data.rawScore != null && parsed.data.measurementPoint !== "baseline") {
        const [baseline] = await db
          .select({ rawScore: physioOutcomeScoresTable.rawScore })
          .from(physioOutcomeScoresTable)
          .where(
            and(
              eq(physioOutcomeScoresTable.orgId, ep.orgId),
              eq(physioOutcomeScoresTable.episodeId, ep.id),
              eq(physioOutcomeScoresTable.scoreName, parsed.data.scoreName),
              eq(physioOutcomeScoresTable.measurementPoint, "baseline"),
            ),
          )
          .limit(1);
        if (baseline?.rawScore != null) {
          const base = Number(baseline.rawScore);
          if (Number.isFinite(base)) {
            changeFromBaseline = parsed.data.rawScore - base;
            const mcid = MCID[parsed.data.scoreName];
            if (mcid != null) {
              const dir = IMPROVE_DIRECTION[parsed.data.scoreName] ?? "decrease";
              mcidAchieved = dir === "decrease"
                ? changeFromBaseline <= -mcid
                : changeFromBaseline >= mcid;
            }
          }
        }
      }
      const percentageScore =
        parsed.data.rawScore != null && parsed.data.maxScore != null && parsed.data.maxScore > 0
          ? (parsed.data.rawScore / parsed.data.maxScore) * 100
          : null;
      const [row] = await db
        .insert(physioOutcomeScoresTable)
        .values({
          orgId: ep.orgId,
          episodeId: ep.id,
          patientId: ep.patientId,
          physioId: parsed.data.physioId ?? req.user?.userId ?? null,
          measurementPoint: parsed.data.measurementPoint,
          scoreName: parsed.data.scoreName,
          rawScore: parsed.data.rawScore?.toString(),
          maxScore: parsed.data.maxScore?.toString(),
          percentageScore: percentageScore != null ? percentageScore.toFixed(2) : null,
          interpretation: parsed.data.interpretation,
          changeFromBaseline: changeFromBaseline != null ? changeFromBaseline.toString() : null,
          mcidAchieved,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio outcome create failed");
      res.status(500).json({ code: "PHYSIO_OUTCOME_CREATE_FAILED" });
    }
  },
);

router.get(
  "/physio/outcomes/:id",
  requireAuth,
  requireRbac("physio", "physio_reports", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioOutcomeScoresTable)
        .where(
          and(
            eq(physioOutcomeScoresTable.id, id),
            eq(physioOutcomeScoresTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio outcome get failed");
      res.status(500).json({ code: "PHYSIO_OUTCOME_GET_FAILED" });
    }
  },
);

const updateBody = createBody.partial().omit({ episodeId: true });

router.put(
  "/physio/outcomes/:id",
  requireAuth,
  requireRbac("physio", "physio_reports", null, "edit"),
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
          id: physioOutcomeScoresTable.id,
          episodeId: physioOutcomeScoresTable.episodeId,
        })
        .from(physioOutcomeScoresTable)
        .where(
          and(
            eq(physioOutcomeScoresTable.id, id),
            eq(physioOutcomeScoresTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const patch: Record<string, unknown> = {};
      if (parsed.data.scoreName !== undefined) patch.scoreName = parsed.data.scoreName;
      if (parsed.data.measurementPoint !== undefined) patch.measurementPoint = parsed.data.measurementPoint;
      if (parsed.data.rawScore !== undefined) patch.rawScore = parsed.data.rawScore.toString();
      if (parsed.data.maxScore !== undefined) patch.maxScore = parsed.data.maxScore.toString();
      if (parsed.data.interpretation !== undefined) patch.interpretation = parsed.data.interpretation;
      const [row] = await db
        .update(physioOutcomeScoresTable)
        .set(patch as any)
        .where(eq(physioOutcomeScoresTable.id, id))
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio outcome update failed");
      res.status(500).json({ code: "PHYSIO_OUTCOME_UPDATE_FAILED" });
    }
  },
);

router.delete(
  "/physio/outcomes/:id",
  requireAuth,
  requireRbac("physio", "physio_reports", null, "void"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioOutcomeScoresTable.id,
          episodeId: physioOutcomeScoresTable.episodeId,
        })
        .from(physioOutcomeScoresTable)
        .where(
          and(
            eq(physioOutcomeScoresTable.id, id),
            eq(physioOutcomeScoresTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      await db.delete(physioOutcomeScoresTable).where(eq(physioOutcomeScoresTable.id, id));
      res.status(204).end();
    } catch (err) {
      req.log?.error?.({ err }, "physio outcome delete failed");
      res.status(500).json({ code: "PHYSIO_OUTCOME_DELETE_FAILED" });
    }
  },
);

export default router;
