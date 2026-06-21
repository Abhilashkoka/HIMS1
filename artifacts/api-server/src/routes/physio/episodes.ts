/**
 * Physiotherapy & Rehab addon — Care Episodes router.
 *
 * Endpoints:
 *   GET    /api/physio/episodes                    — list w/ filters
 *   POST   /api/physio/episodes                    — create
 *   GET    /api/physio/episodes/:id                — fetch one
 *   PUT    /api/physio/episodes/:id/status         — change status
 *   GET    /api/physio/episodes/patient/:patientId — by patient
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { physioCareEpisodesTable, physioReferralsTable } from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { clearReviewSnoozesForEpisode } from "../../services/physio/snoozes";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const EPISODE_TYPES = ["outpatient", "inpatient", "tele", "home"] as const;
const EPISODE_STATUSES = ["active", "on_hold", "discharged", "transferred"] as const;

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}
function getBranchId(req: any): number | null {
  const b = req.user?.branchId;
  return typeof b === "number" && Number.isFinite(b) ? b : null;
}

/**
 * Allocate the next per-org episode number under a Postgres advisory
 * lock keyed by (org_id, year_salt). Same contract as the referral
 * allocator — see referrals.ts for rationale.
 */
async function allocateEpisodeNumber(tx: any, orgId: number): Promise<string> {
  const year = new Date().getUTCFullYear();
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${orgId}, ${year * 31 + 19})`);
  const prefix = `PHE-${year}-`;
  const r = await tx.execute(sql`
    SELECT COUNT(*)::text AS n FROM physio_care_episodes
     WHERE org_id = ${orgId} AND episode_number LIKE ${prefix + "%"}
  `);
  return `${prefix}${String(Number(r.rows?.[0]?.n ?? 0) + 1).padStart(5, "0")}`;
}

const listQuery = z.object({
  status: z.enum(EPISODE_STATUSES).optional(),
  episodeType: z.enum(EPISODE_TYPES).optional(),
  primaryPhysioId: z.coerce.number().int().positive().optional(),
  patientId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get(
  "/physio/episodes",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const q = listQuery.safeParse(req.query);
      if (!q.success) {
        res.status(400).json({ code: "INVALID_QUERY", details: q.error.format() });
        return;
      }
      const conds: any[] = [eq(physioCareEpisodesTable.orgId, orgId)];
      const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      if (q.data.status) conds.push(eq(physioCareEpisodesTable.episodeStatus, q.data.status));
      if (q.data.episodeType) conds.push(eq(physioCareEpisodesTable.episodeType, q.data.episodeType));
      if (q.data.primaryPhysioId)
        conds.push(eq(physioCareEpisodesTable.primaryPhysioId, q.data.primaryPhysioId));
      if (q.data.patientId) conds.push(eq(physioCareEpisodesTable.patientId, q.data.patientId));
      const rows = await db
        .select()
        .from(physioCareEpisodesTable)
        .where(and(...conds))
        .orderBy(desc(physioCareEpisodesTable.createdAt))
        .limit(q.data.limit)
        .offset(q.data.offset);
      res.json({ episodes: rows, limit: q.data.limit, offset: q.data.offset });
    } catch (err) {
      req.log?.error?.({ err }, "physio episodes list failed");
      res.status(500).json({ code: "PHYSIO_EPISODES_LIST_FAILED" });
    }
  },
);

const createBody = z
  .object({
    patientId: z.number().int().positive(),
    referralId: z.number().int().positive().optional(),
    episodeType: z.enum(EPISODE_TYPES).default("outpatient"),
    ipdAdmissionId: z.number().int().positive().optional(),
    primaryPhysioId: z.number().int().positive().optional(),
    diagnosis: z.string().optional(),
    icd10Primary: z.string().max(20).optional(),
    icd10Secondary: z.unknown().optional(),
    bodyRegion: z.string().max(60).optional(),
    specialty: z.string().max(60).optional(),
    totalSessionsPlanned: z.number().int().positive().optional(),
    startDate: z.string().optional(),
    branchId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/episodes",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const callerBranch = getBranchId(req);
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      // Episode insert + (optional) source-referral status bump must
      // be atomic: a partial commit could either create an episode
      // pointing at a still-pending referral OR (worse) leave the
      // referral consumed without an episode. Both writes go in one
      // transaction so a failure rolls back cleanly.
      const result = await db.transaction(async (tx) => {
        let resolvedBranch = parsed.data.branchId ?? callerBranch ?? null;
        if (parsed.data.referralId) {
          const [ref] = await tx
            .select({
              id: physioReferralsTable.id,
              orgId: physioReferralsTable.orgId,
              branchId: physioReferralsTable.branchId,
              status: physioReferralsTable.referralStatus,
            })
            .from(physioReferralsTable)
            .where(eq(physioReferralsTable.id, parsed.data.referralId))
            .limit(1);
          if (!ref || ref.orgId !== orgId) {
            throw Object.assign(new Error("referral not found"), { code: "REFERRAL_NOT_FOUND", status: 404 });
          }
          if (resolvedBranch == null) resolvedBranch = ref.branchId ?? null;
        }
        const num = await allocateEpisodeNumber(tx, orgId);
        const [inserted] = await tx
          .insert(physioCareEpisodesTable)
          .values({
            orgId,
            branchId: resolvedBranch,
            patientId: parsed.data.patientId,
            referralId: parsed.data.referralId,
            episodeNumber: num,
            episodeType: parsed.data.episodeType,
            ipdAdmissionId: parsed.data.ipdAdmissionId,
            primaryPhysioId: parsed.data.primaryPhysioId,
            episodeStatus: "active",
            startDate: parsed.data.startDate,
            diagnosis: parsed.data.diagnosis,
            icd10Primary: parsed.data.icd10Primary,
            icd10Secondary: parsed.data.icd10Secondary as any,
            bodyRegion: parsed.data.bodyRegion,
            specialty: parsed.data.specialty,
            totalSessionsPlanned: parsed.data.totalSessionsPlanned,
          } as any)
          .returning();
        if (parsed.data.referralId) {
          await tx
            .update(physioReferralsTable)
            .set({
              referralStatus: "in_progress",
              firstSessionAt: new Date(),
              updatedAt: new Date(),
            } as any)
            .where(
              and(
                eq(physioReferralsTable.id, parsed.data.referralId),
                eq(physioReferralsTable.orgId, orgId),
              ),
            );
        }
        return inserted;
      });
      res.status(201).json(result);
    } catch (err: any) {
      if (err?.status === 404 && err?.code === "REFERRAL_NOT_FOUND") {
        res.status(404).json({ code: "REFERRAL_NOT_FOUND" });
        return;
      }
      req.log?.error?.({ err }, "physio episode create failed");
      res.status(500).json({ code: "PHYSIO_EPISODE_CREATE_FAILED" });
    }
  },
);

router.get(
  "/physio/episodes/patient/:patientId",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const pid = Number(req.params.patientId);
      if (!Number.isFinite(pid) || pid <= 0) { res.status(400).json({ code: "INVALID_PATIENT_ID" }); return; }
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioCareEpisodesTable.orgId, orgId),
        eq(physioCareEpisodesTable.patientId, pid),
      ];
      const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const rows = await db
        .select()
        .from(physioCareEpisodesTable)
        .where(and(...conds))
        .orderBy(desc(physioCareEpisodesTable.createdAt));
      res.json({ episodes: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio episodes by patient failed");
      res.status(500).json({ code: "PHYSIO_EPISODES_BY_PATIENT_FAILED" });
    }
  },
);

router.get(
  "/physio/episodes/:id",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioCareEpisodesTable.id, id),
        eq(physioCareEpisodesTable.orgId, orgId),
      ];
      const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const [row] = await db
        .select()
        .from(physioCareEpisodesTable)
        .where(and(...conds))
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio episode get failed");
      res.status(500).json({ code: "PHYSIO_EPISODE_GET_FAILED" });
    }
  },
);

const statusBody = z
  .object({
    episodeStatus: z.enum(EPISODE_STATUSES),
    dischargeDate: z.string().optional(),
  })
  .strict();

router.put(
  "/physio/episodes/:id/status",
  requireAuth,
  requireRbac("physio", "physio_episodes", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = statusBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const scope = resolveRequestBranchScope(req);
      const patch: Record<string, unknown> = {
        episodeStatus: parsed.data.episodeStatus,
        updatedAt: new Date(),
      };
      if (parsed.data.episodeStatus === "discharged") {
        patch.dischargeDate = parsed.data.dischargeDate ?? new Date().toISOString().slice(0, 10);
      } else if (parsed.data.dischargeDate) {
        patch.dischargeDate = parsed.data.dischargeDate;
      }
      const conds: any[] = [
        eq(physioCareEpisodesTable.id, id),
        eq(physioCareEpisodesTable.orgId, orgId),
      ];
      const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const [row] = await db
        .update(physioCareEpisodesTable)
        .set(patch as any)
        .where(and(...conds))
        .returning();
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Task #1176 — once an episode leaves the active queue, no
      // future review reminders will fire for it, so per-(physio,
      // episode) snoozes are pure clutter. Clear them on any
      // terminal status transition. Best-effort: a failure here
      // shouldn't fail the status PUT itself.
      if (
        parsed.data.episodeStatus === "discharged" ||
        parsed.data.episodeStatus === "transferred"
      ) {
        try {
          await clearReviewSnoozesForEpisode({ orgId, episodeId: id });
        } catch (e) {
          req.log?.warn?.({ err: e, episodeId: id }, "physio snooze cleanup failed");
        }
      }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio episode status failed");
      res.status(500).json({ code: "PHYSIO_EPISODE_STATUS_FAILED" });
    }
  },
);

export default router;
