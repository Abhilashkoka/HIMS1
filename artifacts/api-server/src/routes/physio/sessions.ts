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
import { getPhysioSettings } from "../../services/physio/settings";
import {
  applyPackageToSession,
  createBillForSession,
  PHYSIO_SESSION_TYPES,
  type SessionForBilling,
} from "../../services/physio/billing";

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
    /** Section 11 — billing rate selector. Defaults to `treatment_session`. */
    sessionType: z.enum(PHYSIO_SESSION_TYPES).optional(),
    /** Section 11 — link this session to a pre-paid package. */
    billingPackageId: z.number().int().positive().optional(),
    /** IPD-specific rate selection (also stored on the row for reporting). */
    ipdSession: z.boolean().optional(),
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
            sessionType: parsed.data.sessionType,
            billingPackageId: parsed.data.billingPackageId,
            ipdSession: parsed.data.ipdSession ?? false,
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
          "sessionType", "billingPackageId", "ipdSession",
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

      // Episode visibility check is a read against tables not touched
      // by sign-off, so we can do it before the transaction. Inside
      // the tx we only need the row-locked session note.
      // The locked SELECT below also returns episodeId for the route
      // response shape, but visibility (branch isolation) is enforced
      // here so we never even open a transaction for a session the
      // caller can't see.
      const [pre] = await db
        .select({
          id: physioSessionNotesTable.id,
          episodeId: physioSessionNotesTable.episodeId,
        })
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.id, id),
            eq(physioSessionNotesTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!pre) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, pre.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }

      // Sign-off + auto-bill must be ATOMIC under concurrent
      // requests. We open a single transaction that:
      //   1. SELECT … FOR UPDATE the session row (PG row lock so a
      //      sibling sign request blocks until we commit/rollback).
      //   2. Re-validates state (signed_at IS NULL,
      //      billing_item_id IS NULL, narrative content present).
      //   3. Creates the bill / consumes the package using the same
      //      tx so the bill row, billing_item_id stamp, and
      //      signed_at timestamp commit together — or all roll back
      //      if any step fails. This eliminates the race where two
      //      concurrent signs could each insert a duplicate
      //      patient_bills row.
      type BillingResult = {
        billId?: number | null;
        netAmount?: number;
        rateKey?: string;
        unitRate?: number;
        quantity?: number;
        packageId?: number;
        sessionsRemaining?: number;
        skipped?: "already_billed" | "non_present_attendance";
      };
      // The transaction returns both the response payload AND any
      // deferred-event emitter the bill helper produced. Emitting
      // inside the tx would risk a ghost `bill.created` event if the
      // tx later rolled back, so the helper hands the emit closure
      // back to us; we fire it after `db.transaction` resolves
      // (i.e. after commit).
      const { row, billing: billingResult, emitBillEvent } = await db.transaction(async (tx) => {
        const lockedRes = await tx.execute<{
          id: number;
          patient_id: number;
          physio_id: number | null;
          branch_id: number | null;
          attendance_status: string;
          signed_at: Date | null;
          soap_subjective: string | null;
          soap_objective: string | null;
          soap_assessment: string | null;
          soap_plan: string | null;
          subjective_notes: string | null;
          session_type: string | null;
          billing_item_id: number | null;
          billing_package_id: number | null;
          ipd_session: boolean | null;
          duration_minutes: number | null;
        }>(sql`
          SELECT id, patient_id, physio_id, branch_id, attendance_status, signed_at,
                 soap_subjective, soap_objective, soap_assessment, soap_plan,
                 subjective_notes, session_type, billing_item_id, billing_package_id,
                 ipd_session, duration_minutes
            FROM physio_session_notes
           WHERE id = ${id} AND org_id = ${orgId}
           FOR UPDATE
        `);
        const locked = (lockedRes as unknown as { rows: any[] }).rows[0];
        if (!locked) {
          throw Object.assign(new Error("not found"), { status: 404, code: "NOT_FOUND" });
        }
        if (locked.signed_at) {
          // Either pre-existing signature OR a concurrent sign that
          // committed while we waited on the row lock — same answer.
          throw Object.assign(new Error("already signed"), { status: 409, code: "ALREADY_SIGNED" });
        }
        if (locked.attendance_status === "present") {
          const hasContent = !!(
            locked.soap_subjective || locked.soap_objective ||
            locked.soap_assessment || locked.soap_plan ||
            locked.subjective_notes
          );
          if (!hasContent) {
            throw Object.assign(new Error("session incomplete"), {
              status: 422,
              code: "SESSION_INCOMPLETE",
              message: "SOAP or subjective notes required",
            });
          }
        }

        let billing: BillingResult = {};
        let deferredEmit: (() => void) | undefined;
        if (locked.billing_item_id != null) {
          billing = { skipped: "already_billed", billId: locked.billing_item_id };
        } else if (locked.attendance_status !== "present") {
          billing = { skipped: "non_present_attendance" };
        } else {
          const sessionForBilling: SessionForBilling = {
            id: locked.id,
            orgId,
            branchId: locked.branch_id ?? ep.branchId ?? null,
            patientId: locked.patient_id,
            physioId: locked.physio_id,
            sessionType: locked.session_type as SessionForBilling["sessionType"],
            durationMinutes: locked.duration_minutes,
            ipdSession: !!locked.ipd_session,
          };
          if (locked.billing_package_id != null) {
            // Package path reuses the package's purchase invoice id;
            // no new patient_bills row is created so no domain
            // event needs to fire from this branch.
            const applied = await applyPackageToSession(
              sessionForBilling,
              locked.billing_package_id,
              tx,
            );
            billing = {
              packageId: applied.packageId,
              billId: applied.billId,
              sessionsRemaining: applied.sessionsRemaining,
            };
          } else {
            const settings = await getPhysioSettings(orgId);
            const created = await createBillForSession(
              sessionForBilling,
              settings,
              req.user?.userId ?? null,
              tx,
            );
            billing = {
              billId: created.billId,
              netAmount: created.netAmount,
              rateKey: created.rateKey,
              unitRate: created.unitRate,
              quantity: created.quantity,
            };
            deferredEmit = created.emitDeferredEvent;
          }
        }

        // Final atomic claim of signed_at. The SELECT … FOR UPDATE
        // above already serialised us, but we still gate on
        // signed_at IS NULL as a belt-and-braces check so a bug in
        // a future caller can't accidentally re-sign.
        const updRes = await tx.execute<Record<string, any>>(sql`
          UPDATE physio_session_notes
             SET signed_at = NOW(), updated_at = NOW()
           WHERE id = ${id} AND org_id = ${orgId} AND signed_at IS NULL
           RETURNING *
        `);
        const updated = (updRes as unknown as { rows: any[] }).rows[0];
        if (!updated) {
          throw Object.assign(new Error("already signed"), { status: 409, code: "ALREADY_SIGNED" });
        }
        return { row: updated, billing, emitBillEvent: deferredEmit };
      });
      // Tx has committed. Safe to fire the domain event so finance /
      // public-api consumers see the new physio_session bill.
      emitBillEvent?.();
      res.json({ ...row, billing: billingResult });
    } catch (err: any) {
      const status = err?.status ?? 500;
      const code = err?.code ?? "PHYSIO_SESSION_SIGN_FAILED";
      if (status >= 500) req.log?.error?.({ err }, "physio session sign failed");
      res.status(status).json({ code, message: err?.message });
    }
  },
);

export default router;
