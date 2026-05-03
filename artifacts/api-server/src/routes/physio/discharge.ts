/**
 * Physiotherapy & Rehab addon — Discharge Assessments (Phase 7).
 *
 * Endpoints:
 *   GET    /api/physio/discharge/episode/:episodeId
 *   POST   /api/physio/discharge
 *   GET    /api/physio/discharge/:id
 *   PUT    /api/physio/discharge/:id
 *   POST   /api/physio/discharge/:id/send-letter
 *
 * One discharge per (org, episode) is enforced by a unique index in
 * bootstrap. Creating a discharge auto-flips the parent episode to
 * `discharged` (and stamps `discharge_date`) inside the same
 * transaction so the listing screens stay consistent.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioDischargeAssessmentsTable,
  physioCareEpisodesTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const DISCHARGE_REASONS = [
  "goals_met", "plateau", "patient_request", "non_compliance",
  "referred_back", "transferred", "other",
] as const;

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
      sessionsCompleted: physioCareEpisodesTable.sessionsCompleted,
    })
    .from(physioCareEpisodesTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

router.get(
  "/physio/discharge/episode/:episodeId",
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
      const [row] = await db
        .select()
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.episodeId, episodeId),
            eq(physioDischargeAssessmentsTable.orgId, ep.orgId),
          ),
        )
        .limit(1);
      res.json({ discharge: row ?? null });
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge get failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_GET_FAILED" });
    }
  },
);

const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    dischargeReason: z.enum(DISCHARGE_REASONS),
    finalPainScore: z.number().int().min(0).max(10).optional(),
    finalRomMeasurements: z.unknown().optional(),
    finalFunctionalScores: z.unknown().optional(),
    outcomeSummary: z.string().optional(),
    percentageImprovement: z.unknown().optional(),
    goalsAchieved: z.unknown().optional(),
    goalsPartial: z.unknown().optional(),
    goalsNotAchieved: z.unknown().optional(),
    residualLimitations: z.string().optional(),
    dischargeHepPrescribed: z.boolean().optional(),
    recommendations: z.string().optional(),
    returnIfNeeded: z.boolean().optional(),
    referralOnDischarge: z.string().optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/discharge",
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
      const today = new Date().toISOString().slice(0, 10);
      const result = await db.transaction(async (tx) => {
        // Insert with ON CONFLICT to surface 409 cleanly.
        try {
          const [row] = await tx
            .insert(physioDischargeAssessmentsTable)
            .values({
              orgId: ep.orgId,
              episodeId: ep.id,
              patientId: ep.patientId,
              physioId: parsed.data.physioId ?? req.user?.userId ?? null,
              dischargeReason: parsed.data.dischargeReason,
              totalSessionsAttended: ep.sessionsCompleted ?? 0,
              finalPainScore: parsed.data.finalPainScore,
              finalRomMeasurements: parsed.data.finalRomMeasurements as any,
              finalFunctionalScores: parsed.data.finalFunctionalScores as any,
              outcomeSummary: parsed.data.outcomeSummary,
              percentageImprovement: parsed.data.percentageImprovement as any,
              goalsAchieved: parsed.data.goalsAchieved as any,
              goalsPartial: parsed.data.goalsPartial as any,
              goalsNotAchieved: parsed.data.goalsNotAchieved as any,
              residualLimitations: parsed.data.residualLimitations,
              dischargeHepPrescribed: parsed.data.dischargeHepPrescribed ?? false,
              recommendations: parsed.data.recommendations,
              returnIfNeeded: parsed.data.returnIfNeeded ?? false,
              referralOnDischarge: parsed.data.referralOnDischarge,
            } as any)
            .returning();
          // Flip parent episode to discharged.
          await tx.execute(sql`
            UPDATE physio_care_episodes
               SET episode_status = 'discharged',
                   discharge_date = COALESCE(discharge_date, ${today}::date),
                   updated_at = NOW()
             WHERE id = ${ep.id} AND org_id = ${ep.orgId}
          `);
          return row;
        } catch (e: any) {
          if (String(e?.code) === "23505") {
            throw Object.assign(new Error("already discharged"), {
              status: 409, code: "DISCHARGE_EXISTS",
            });
          }
          throw e;
        }
      });
      res.status(201).json(result);
    } catch (err: any) {
      const status = err?.status ?? 500;
      const code = err?.code ?? "PHYSIO_DISCHARGE_CREATE_FAILED";
      if (status >= 500) req.log?.error?.({ err }, "physio discharge create failed");
      res.status(status).json({ code });
    }
  },
);

router.get(
  "/physio/discharge/:id",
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
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.id, id),
            eq(physioDischargeAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge get-one failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_GET_FAILED" });
    }
  },
);

const updateBody = createBody.partial().omit({ episodeId: true });

router.put(
  "/physio/discharge/:id",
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
          id: physioDischargeAssessmentsTable.id,
          episodeId: physioDischargeAssessmentsTable.episodeId,
          dischargeLetterSent: physioDischargeAssessmentsTable.dischargeLetterSent,
        })
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.id, id),
            eq(physioDischargeAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.dischargeLetterSent) {
        res.status(409).json({ code: "DISCHARGE_LOCKED", message: "letter sent — discharge is immutable" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed.data)) {
        if (v !== undefined) patch[k] = v;
      }
      const [row] = await db
        .update(physioDischargeAssessmentsTable)
        .set(patch as any)
        .where(eq(physioDischargeAssessmentsTable.id, id))
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge update failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_UPDATE_FAILED" });
    }
  },
);

router.post(
  "/physio/discharge/:id/send-letter",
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
          id: physioDischargeAssessmentsTable.id,
          episodeId: physioDischargeAssessmentsTable.episodeId,
          dischargeLetterSent: physioDischargeAssessmentsTable.dischargeLetterSent,
        })
        .from(physioDischargeAssessmentsTable)
        .where(
          and(
            eq(physioDischargeAssessmentsTable.id, id),
            eq(physioDischargeAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.dischargeLetterSent) { res.status(409).json({ code: "ALREADY_SENT" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .update(physioDischargeAssessmentsTable)
        .set({ dischargeLetterSent: true, dischargeLetterSentAt: new Date() } as any)
        .where(eq(physioDischargeAssessmentsTable.id, id))
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio discharge send-letter failed");
      res.status(500).json({ code: "PHYSIO_DISCHARGE_SEND_FAILED" });
    }
  },
);

export default router;
