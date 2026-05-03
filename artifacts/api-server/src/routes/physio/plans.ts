/**
 * Physiotherapy & Rehab addon — Treatment Plans router (Phase 3).
 *
 * Endpoints:
 *   GET    /api/physio/plans/episode/:episodeId  — all versions
 *   POST   /api/physio/plans                     — create new version
 *   GET    /api/physio/plans/:id                 — fetch one
 *   PUT    /api/physio/plans/:id                 — edit (only if active)
 *   POST   /api/physio/plans/:id/consent         — record patient consent
 *   POST   /api/physio/plans/:id/cancel          — cancel a plan
 *
 * Versioning rule: at most one row per (episode_id, plan_status='active').
 * Creating a new plan auto-supersedes the prior active plan to status
 * 'completed' and bumps plan_version. Both writes happen in a single
 * transaction so the active-plan invariant cannot be broken by a crash.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioTreatmentPlansTable,
  physioCareEpisodesTable,
} from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const PLAN_STATUSES = ["active", "completed", "cancelled"] as const;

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

// ── GET /plans/episode/:episodeId ────────────────────────────────
router.get(
  "/physio/plans/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_plans", null, "view"),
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
        .from(physioTreatmentPlansTable)
        .where(
          and(
            eq(physioTreatmentPlansTable.episodeId, episodeId),
            eq(physioTreatmentPlansTable.orgId, ep.orgId),
          ),
        )
        .orderBy(desc(physioTreatmentPlansTable.planVersion));
      res.json({ plans: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio plans list failed");
      res.status(500).json({ code: "PHYSIO_PLANS_LIST_FAILED" });
    }
  },
);

// ── POST /plans ──────────────────────────────────────────────────
const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    problemsList: z.unknown().optional(),
    shortTermGoals: z.unknown().optional(),
    longTermGoals: z.unknown().optional(),
    plannedInterventions: z.unknown().optional(),
    sessionFrequency: z.number().int().min(1).max(14).optional(),
    programmeDurationWeeks: z.number().int().min(1).max(104).optional(),
    totalSessionsPlanned: z.number().int().min(1).max(500).optional(),
    reviewIntervalSessions: z.number().int().min(1).max(50).optional(),
    hepIncluded: z.boolean().optional(),
    precautions: z.string().optional(),
    aiPlanGenerated: z.boolean().optional(),
    aiPlanDraft: z.unknown().optional(),
    therapistModified: z.boolean().optional(),
    ipdProtocolId: z.number().int().positive().optional(),
    ipdCurrentPhase: z.number().int().min(1).optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/plans",
  requireAuth,
  requireRbac("physio", "physio_plans", null, "create"),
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
      // Atomic: supersede prior active plan + insert new one with the
      // next plan_version. The advisory lock keyed by (org, episode)
      // serialises concurrent creates so two callers can't both pass
      // the MAX-version read and end up with duplicate versions or
      // double-active plans. The unique partial index on
      // (org_id, episode_id) WHERE plan_status='active' is the
      // belt-and-braces DB invariant.
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`
          SELECT pg_advisory_xact_lock(
            hashtext(${"physio_plan:" + ep.orgId + ":" + ep.id})::bigint
          )
        `);
        const supersedeRes = await tx.execute<{ max_version: string | null }>(sql`
          SELECT MAX(plan_version)::text AS max_version
            FROM physio_treatment_plans
           WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}
        `);
        const nextVersion = Number(supersedeRes.rows?.[0]?.max_version ?? 0) + 1;
        await tx
          .update(physioTreatmentPlansTable)
          .set({ planStatus: "completed", updatedAt: new Date() } as any)
          .where(
            and(
              eq(physioTreatmentPlansTable.episodeId, ep.id),
              eq(physioTreatmentPlansTable.orgId, ep.orgId),
              eq(physioTreatmentPlansTable.planStatus, "active"),
            ),
          );
        const [inserted] = await tx
          .insert(physioTreatmentPlansTable)
          .values({
            orgId: ep.orgId,
            episodeId: ep.id,
            patientId: ep.patientId,
            physioId: parsed.data.physioId ?? req.user?.userId ?? null,
            planVersion: nextVersion,
            planStatus: "active",
            problemsList: parsed.data.problemsList as any,
            shortTermGoals: parsed.data.shortTermGoals as any,
            longTermGoals: parsed.data.longTermGoals as any,
            plannedInterventions: parsed.data.plannedInterventions as any,
            sessionFrequency: parsed.data.sessionFrequency,
            programmeDurationWeeks: parsed.data.programmeDurationWeeks,
            totalSessionsPlanned: parsed.data.totalSessionsPlanned,
            reviewIntervalSessions: parsed.data.reviewIntervalSessions ?? 6,
            hepIncluded: parsed.data.hepIncluded ?? false,
            precautions: parsed.data.precautions,
            aiPlanGenerated: parsed.data.aiPlanGenerated ?? false,
            aiPlanDraft: parsed.data.aiPlanDraft as any,
            therapistModified: parsed.data.therapistModified ?? false,
            ipdProtocolId: parsed.data.ipdProtocolId,
            ipdCurrentPhase: parsed.data.ipdCurrentPhase,
          } as any)
          .returning();
        return inserted;
      });
      res.status(201).json(result);
    } catch (err) {
      req.log?.error?.({ err }, "physio plan create failed");
      res.status(500).json({ code: "PHYSIO_PLAN_CREATE_FAILED" });
    }
  },
);

// ── GET /plans/:id ───────────────────────────────────────────────
router.get(
  "/physio/plans/:id",
  requireAuth,
  requireRbac("physio", "physio_plans", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioTreatmentPlansTable)
        .where(
          and(
            eq(physioTreatmentPlansTable.id, id),
            eq(physioTreatmentPlansTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio plan get failed");
      res.status(500).json({ code: "PHYSIO_PLAN_GET_FAILED" });
    }
  },
);

// ── PUT /plans/:id ───────────────────────────────────────────────
const updateBody = createBody.partial().extend({});

router.put(
  "/physio/plans/:id",
  requireAuth,
  requireRbac("physio", "physio_plans", null, "edit"),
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
          id: physioTreatmentPlansTable.id,
          episodeId: physioTreatmentPlansTable.episodeId,
          planStatus: physioTreatmentPlansTable.planStatus,
        })
        .from(physioTreatmentPlansTable)
        .where(
          and(
            eq(physioTreatmentPlansTable.id, id),
            eq(physioTreatmentPlansTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.planStatus !== "active") {
        res.status(409).json({ code: "PLAN_LOCKED", message: "non-active plans are immutable" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const patch: Record<string, unknown> = { updatedAt: new Date(), therapistModified: true };
      const fields: Array<keyof typeof parsed.data> = [
        "problemsList", "shortTermGoals", "longTermGoals", "plannedInterventions",
        "sessionFrequency", "programmeDurationWeeks", "totalSessionsPlanned",
        "reviewIntervalSessions", "hepIncluded", "precautions",
        "aiPlanDraft", "ipdProtocolId", "ipdCurrentPhase",
      ];
      for (const k of fields) {
        if (parsed.data[k] !== undefined) patch[k as string] = parsed.data[k] as any;
      }
      const [row] = await db
        .update(physioTreatmentPlansTable)
        .set(patch as any)
        .where(
          and(
            eq(physioTreatmentPlansTable.id, id),
            eq(physioTreatmentPlansTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio plan update failed");
      res.status(500).json({ code: "PHYSIO_PLAN_UPDATE_FAILED" });
    }
  },
);

// ── POST /plans/:id/consent ──────────────────────────────────────
const consentBody = z.object({ consent: z.boolean() }).strict();

router.post(
  "/physio/plans/:id/consent",
  requireAuth,
  requireRbac("physio", "physio_plans", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = consentBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [existing] = await db
        .select({
          id: physioTreatmentPlansTable.id,
          episodeId: physioTreatmentPlansTable.episodeId,
          planStatus: physioTreatmentPlansTable.planStatus,
        })
        .from(physioTreatmentPlansTable)
        .where(
          and(
            eq(physioTreatmentPlansTable.id, id),
            eq(physioTreatmentPlansTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.planStatus !== "active") {
        res.status(409).json({ code: "PLAN_INACTIVE" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .update(physioTreatmentPlansTable)
        .set({
          patientConsent: parsed.data.consent,
          patientConsentAt: parsed.data.consent ? new Date() : null,
          updatedAt: new Date(),
        } as any)
        .where(
          and(
            eq(physioTreatmentPlansTable.id, id),
            eq(physioTreatmentPlansTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio plan consent failed");
      res.status(500).json({ code: "PHYSIO_PLAN_CONSENT_FAILED" });
    }
  },
);

// ── POST /plans/:id/cancel ───────────────────────────────────────
router.post(
  "/physio/plans/:id/cancel",
  requireAuth,
  requireRbac("physio", "physio_plans", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioTreatmentPlansTable.id,
          episodeId: physioTreatmentPlansTable.episodeId,
          planStatus: physioTreatmentPlansTable.planStatus,
        })
        .from(physioTreatmentPlansTable)
        .where(
          and(
            eq(physioTreatmentPlansTable.id, id),
            eq(physioTreatmentPlansTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.planStatus !== "active") {
        res.status(409).json({ code: "PLAN_NOT_ACTIVE" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .update(physioTreatmentPlansTable)
        .set({ planStatus: "cancelled", updatedAt: new Date() } as any)
        .where(
          and(
            eq(physioTreatmentPlansTable.id, id),
            eq(physioTreatmentPlansTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio plan cancel failed");
      res.status(500).json({ code: "PHYSIO_PLAN_CANCEL_FAILED" });
    }
  },
);

export default router;
