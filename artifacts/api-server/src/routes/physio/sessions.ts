/**
 * Physiotherapy & Rehab addon — Session Notes router (Phase 4).
 *
 * Endpoints:
 *   GET    /api/physio/sessions/episode/:episodeId
 *   POST   /api/physio/sessions
 *   GET    /api/physio/sessions/:id
 *   PUT    /api/physio/sessions/:id           — edit while unsigned
 *   POST   /api/physio/sessions/:id/sign      — final sign-off
 *
 * Side-effects:
 *  - On `attendance_status='present'`, increments
 *    physio_care_episodes.sessions_completed.
 *  - On `cancelled` or `late_cancel`, increments sessions_cancelled.
 *  - On `no_show`, increments sessions_no_show.
 *  All counter updates happen in the same transaction as the insert.
 *  Subsequent updates that change `attendance_status` re-balance the
 *  counters atomically.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioSessionNotesTable,
  physioCareEpisodesTable,
  physioTreatmentPlansTable,
} from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const ATTENDANCE_STATUSES = ["present", "cancelled", "no_show", "late_cancel"] as const;
const HEP_COMPLIANCE = ["done", "partial", "not_done", "no_hep"] as const;
const PROGRESS_STATUSES = ["on_track", "ahead", "behind", "plateau", "deteriorating"] as const;

type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}
function getBranchId(req: any): number | null {
  const b = req.user?.branchId;
  return typeof b === "number" && Number.isFinite(b) ? b : null;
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

/** Map an attendance status to the column on physio_care_episodes
 * that should be incremented. `present` increments sessions_completed,
 * etc. Returns null when status doesn't affect any counter (defensive
 * default). */
function counterColumnFor(status: AttendanceStatus): "sessions_completed" | "sessions_cancelled" | "sessions_no_show" | null {
  switch (status) {
    case "present":
      return "sessions_completed";
    case "cancelled":
    case "late_cancel":
      return "sessions_cancelled";
    case "no_show":
      return "sessions_no_show";
    default:
      return null;
  }
}

// ── GET /sessions/episode/:episodeId ─────────────────────────────
router.get(
  "/physio/sessions/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "view"),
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
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.episodeId, episodeId),
            eq(physioSessionNotesTable.orgId, ep.orgId),
          ),
        )
        .orderBy(desc(physioSessionNotesTable.sessionDate), desc(physioSessionNotesTable.id));
      res.json({ sessions: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio sessions list failed");
      res.status(500).json({ code: "PHYSIO_SESSIONS_LIST_FAILED" });
    }
  },
);

// ── POST /sessions ───────────────────────────────────────────────
const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    planId: z.number().int().positive().optional(),
    sessionDate: z.string().optional(),
    sessionTime: z.string().max(8).optional(),
    durationMinutes: z.number().int().min(0).max(600).optional(),
    attendanceStatus: z.enum(ATTENDANCE_STATUSES).default("present"),
    cancellationReason: z.string().optional(),
    painScore: z.number().int().min(0).max(10).optional(),
    hepCompliance: z.enum(HEP_COMPLIANCE).optional(),
    subjectiveNotes: z.string().optional(),
    objectiveMeasurements: z.unknown().optional(),
    treatmentsAdministered: z.unknown().optional(),
    responseToTreatment: z.string().optional(),
    adverseReaction: z.boolean().optional(),
    adverseReactionDetail: z.string().optional(),
    assessmentNotes: z.string().optional(),
    progressStatus: z.enum(PROGRESS_STATUSES).optional(),
    planNextSession: z.string().optional(),
    soapSubjective: z.string().optional(),
    soapObjective: z.string().optional(),
    soapAssessment: z.string().optional(),
    soapPlan: z.string().optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/sessions",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "create"),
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
      // Validate planId belongs to the same org + episode and is the
      // active version. Sessions logged against a wrong-episode or
      // cancelled plan would silently break downstream reporting.
      if (parsed.data.planId !== undefined) {
        const [plan] = await db
          .select({
            id: physioTreatmentPlansTable.id,
            episodeId: physioTreatmentPlansTable.episodeId,
            planStatus: physioTreatmentPlansTable.planStatus,
          })
          .from(physioTreatmentPlansTable)
          .where(
            and(
              eq(physioTreatmentPlansTable.id, parsed.data.planId),
              eq(physioTreatmentPlansTable.orgId, ep.orgId),
            ),
          )
          .limit(1);
        if (!plan || plan.episodeId !== ep.id) {
          res.status(400).json({ code: "PLAN_NOT_IN_EPISODE" });
          return;
        }
        if (plan.planStatus !== "active") {
          res.status(409).json({ code: "PLAN_NOT_ACTIVE" });
          return;
        }
      }
      const callerBranch = getBranchId(req);
      const result = await db.transaction(async (tx) => {
        // Compute next session_number per episode.
        const r = await tx.execute<{ n: string }>(sql`
          SELECT COUNT(*)::text AS n FROM physio_session_notes
           WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}
        `);
        const sessionNumber = Number(r.rows?.[0]?.n ?? 0) + 1;
        const [inserted] = await tx
          .insert(physioSessionNotesTable)
          .values({
            orgId: ep.orgId,
            branchId: ep.branchId ?? callerBranch ?? null,
            episodeId: ep.id,
            patientId: ep.patientId,
            physioId: parsed.data.physioId ?? req.user?.userId ?? null,
            planId: parsed.data.planId,
            sessionNumber,
            sessionDate: parsed.data.sessionDate ?? new Date().toISOString().slice(0, 10),
            sessionTime: parsed.data.sessionTime,
            durationMinutes: parsed.data.durationMinutes,
            attendanceStatus: parsed.data.attendanceStatus,
            cancellationReason: parsed.data.cancellationReason,
            painScore: parsed.data.painScore,
            hepCompliance: parsed.data.hepCompliance,
            subjectiveNotes: parsed.data.subjectiveNotes,
            objectiveMeasurements: parsed.data.objectiveMeasurements as any,
            treatmentsAdministered: parsed.data.treatmentsAdministered as any,
            responseToTreatment: parsed.data.responseToTreatment,
            adverseReaction: parsed.data.adverseReaction ?? false,
            adverseReactionDetail: parsed.data.adverseReactionDetail,
            assessmentNotes: parsed.data.assessmentNotes,
            progressStatus: parsed.data.progressStatus,
            planNextSession: parsed.data.planNextSession,
            soapSubjective: parsed.data.soapSubjective,
            soapObjective: parsed.data.soapObjective,
            soapAssessment: parsed.data.soapAssessment,
            soapPlan: parsed.data.soapPlan,
          } as any)
          .returning();
        // Bump the episode counter atomically with the insert.
        const col = counterColumnFor(parsed.data.attendanceStatus);
        if (col) {
          await tx.execute(sql`
            UPDATE physio_care_episodes
               SET ${sql.raw(col)} = ${sql.raw(col)} + 1,
                   updated_at = NOW()
             WHERE id = ${ep.id} AND org_id = ${ep.orgId}
          `);
        }
        return inserted;
      });
      res.status(201).json(result);
    } catch (err) {
      req.log?.error?.({ err }, "physio session create failed");
      res.status(500).json({ code: "PHYSIO_SESSION_CREATE_FAILED" });
    }
  },
);

// ── GET /sessions/:id ────────────────────────────────────────────
router.get(
  "/physio/sessions/:id",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.id, id),
            eq(physioSessionNotesTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio session get failed");
      res.status(500).json({ code: "PHYSIO_SESSION_GET_FAILED" });
    }
  },
);

// ── PUT /sessions/:id ────────────────────────────────────────────
const updateBody = createBody.partial().extend({});

router.put(
  "/physio/sessions/:id",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "edit"),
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
      const result = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({
            id: physioSessionNotesTable.id,
            episodeId: physioSessionNotesTable.episodeId,
            attendanceStatus: physioSessionNotesTable.attendanceStatus,
            signedAt: physioSessionNotesTable.signedAt,
          })
          .from(physioSessionNotesTable)
          .where(
            and(
              eq(physioSessionNotesTable.id, id),
              eq(physioSessionNotesTable.orgId, orgId),
            ),
          )
          .limit(1);
        if (!existing) {
          throw Object.assign(new Error("not found"), { status: 404, code: "NOT_FOUND" });
        }
        if (existing.signedAt) {
          throw Object.assign(new Error("locked"), { status: 409, code: "SESSION_LOCKED" });
        }
        const ep = await loadVisibleEpisode(req, existing.episodeId);
        if (!ep) {
          throw Object.assign(new Error("not found"), { status: 404, code: "NOT_FOUND" });
        }
        const patch: Record<string, unknown> = { updatedAt: new Date() };
        const fields: Array<keyof typeof parsed.data> = [
          "planId", "sessionDate", "sessionTime", "durationMinutes",
          "attendanceStatus", "cancellationReason", "painScore",
          "hepCompliance", "subjectiveNotes", "objectiveMeasurements",
          "treatmentsAdministered", "responseToTreatment", "adverseReaction",
          "adverseReactionDetail", "assessmentNotes", "progressStatus",
          "planNextSession", "soapSubjective", "soapObjective",
          "soapAssessment", "soapPlan",
        ];
        for (const k of fields) {
          if (parsed.data[k] !== undefined) patch[k as string] = parsed.data[k] as any;
        }
        // If attendance changed, swap counters atomically.
        const newStatus = parsed.data.attendanceStatus;
        if (newStatus && newStatus !== existing.attendanceStatus) {
          const oldCol = counterColumnFor(existing.attendanceStatus as AttendanceStatus);
          const newCol = counterColumnFor(newStatus);
          if (oldCol) {
            await tx.execute(sql`
              UPDATE physio_care_episodes
                 SET ${sql.raw(oldCol)} = GREATEST(${sql.raw(oldCol)} - 1, 0),
                     updated_at = NOW()
               WHERE id = ${ep.id} AND org_id = ${ep.orgId}
            `);
          }
          if (newCol) {
            await tx.execute(sql`
              UPDATE physio_care_episodes
                 SET ${sql.raw(newCol)} = ${sql.raw(newCol)} + 1,
                     updated_at = NOW()
               WHERE id = ${ep.id} AND org_id = ${ep.orgId}
            `);
          }
        }
        const [row] = await tx
          .update(physioSessionNotesTable)
          .set(patch as any)
          .where(
            and(
              eq(physioSessionNotesTable.id, id),
              eq(physioSessionNotesTable.orgId, orgId),
            ),
          )
          .returning();
        return row;
      });
      res.json(result);
    } catch (err: any) {
      const status = err?.status ?? 500;
      const code = err?.code ?? "PHYSIO_SESSION_UPDATE_FAILED";
      if (status >= 500) req.log?.error?.({ err }, "physio session update failed");
      res.status(status).json({ code });
    }
  },
);

// ── POST /sessions/:id/sign ──────────────────────────────────────
router.post(
  "/physio/sessions/:id/sign",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioSessionNotesTable.id,
          episodeId: physioSessionNotesTable.episodeId,
          attendanceStatus: physioSessionNotesTable.attendanceStatus,
          signedAt: physioSessionNotesTable.signedAt,
          soapSubjective: physioSessionNotesTable.soapSubjective,
          soapObjective: physioSessionNotesTable.soapObjective,
          soapAssessment: physioSessionNotesTable.soapAssessment,
          soapPlan: physioSessionNotesTable.soapPlan,
          subjectiveNotes: physioSessionNotesTable.subjectiveNotes,
        })
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.id, id),
            eq(physioSessionNotesTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.signedAt) { res.status(409).json({ code: "ALREADY_SIGNED" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Sign-off gate for `present` sessions: require some narrative
      // content (any SOAP field or subjective). Cancelled / no-show
      // sessions can be signed with just the cancellation reason.
      if (existing.attendanceStatus === "present") {
        const hasContent = !!(
          existing.soapSubjective || existing.soapObjective ||
          existing.soapAssessment || existing.soapPlan ||
          existing.subjectiveNotes
        );
        if (!hasContent) {
          res.status(422).json({ code: "SESSION_INCOMPLETE", message: "SOAP or subjective notes required" });
          return;
        }
      }
      const [row] = await db
        .update(physioSessionNotesTable)
        .set({ signedAt: new Date(), updatedAt: new Date() } as any)
        .where(
          and(
            eq(physioSessionNotesTable.id, id),
            eq(physioSessionNotesTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio session sign failed");
      res.status(500).json({ code: "PHYSIO_SESSION_SIGN_FAILED" });
    }
  },
);

export default router;
