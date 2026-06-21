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
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";
import { getPhysioSettings } from "../../services/physio/settings";
import { selectOverdueReviewsForOrg } from "../../services/physio/scheduler";
import { notifyReferringDoctorOfFlaggedReview } from "../../services/physio/notifications-dispatcher";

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

/**
 * Task #1120 — Upcoming progress reviews for the dashboard widget.
 *
 * Returns the next N pending reviews across the caller's caseload,
 * sorted by `scheduled_date` ascending so the most overdue rows
 * appear first. Each row carries enough patient + episode context
 * (name, MRN, episode number, diagnosis) to render the widget without
 * a follow-up round-trip per row.
 *
 * Scoping rules:
 *   • org_admin / super_admin → every pending review in the org
 *     (still constrained by the caller's branch scope when a branch
 *     filter is active on their session).
 *   • Everyone else → only reviews assigned to them
 *     (`physio_progress_reviews.physio_id = auth user id`).
 *
 * Mounted before `/physio/reviews/:id` so the literal `/upcoming`
 * segment is matched first instead of being parsed as an id (the
 * `:id` handler also has a numeric `next("route")` guard, but
 * route-order is the cheaper read).
 */
router.get(
  "/physio/reviews/upcoming",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const role = String(req.user?.role ?? "");
      const isAdmin = role === "org_admin" || role === "super_admin";
      const userId = Number(req.user?.userId);

      const limitRaw = Number(req.query.limit);
      const limit =
        Number.isFinite(limitRaw) && limitRaw > 0
          ? Math.min(50, Math.floor(limitRaw))
          : 10;

      // Empty branch scope = caller has no allowed branches → respond
      // with an empty list rather than firing a `branch_id IN ()` query.
      if (scope !== null && scope.length === 0) {
        res.json({ reviews: [] });
        return;
      }

      // Non-admin users without a userId on the JWT can never own a
      // pending review, so short-circuit instead of running a query
      // that would always return zero rows.
      if (!isAdmin && (!Number.isFinite(userId) || userId <= 0)) {
        res.json({ reviews: [] });
        return;
      }

      const branchClause =
        scope === null
          ? sql`TRUE`
          : scope.length === 1
            ? sql`e.branch_id = ${scope[0]}`
            : sql`e.branch_id = ANY(ARRAY[${sql.join(
                scope.map((id) => sql`${id}`),
                sql`, `,
              )}]::int[])`;
      const physioClause = isAdmin ? sql`TRUE` : sql`r.physio_id = ${userId}`;

      type UpcomingReviewRow = {
        id: number;
        episode_id: number;
        patient_id: number;
        physio_id: number | null;
        scheduled_date: string | null;
        episode_number: string | null;
        diagnosis: string | null;
        body_region: string | null;
        branch_id: number | null;
        patient_first_name: string | null;
        patient_last_name: string | null;
        patient_mrn: string | null;
      } & Record<string, unknown>;
      const result = await db.execute<UpcomingReviewRow>(sql`
        SELECT
          r.id,
          r.episode_id,
          r.patient_id,
          r.physio_id,
          r.scheduled_date::text AS scheduled_date,
          e.episode_number,
          e.diagnosis,
          e.body_region,
          e.branch_id,
          p.first_name AS patient_first_name,
          p.last_name  AS patient_last_name,
          p.mrn        AS patient_mrn
        FROM physio_progress_reviews r
        JOIN physio_care_episodes e
          ON e.id = r.episode_id AND e.org_id = r.org_id
        LEFT JOIN patients p ON p.id = r.patient_id
        WHERE r.org_id = ${orgId}
          AND r.review_status = 'pending'
          AND ${branchClause}
          AND ${physioClause}
        ORDER BY r.scheduled_date ASC NULLS LAST, r.id ASC
        LIMIT ${limit}
      `);

      const rows: UpcomingReviewRow[] = result.rows ?? [];
      res.json({
        reviews: rows.map((r) => ({
          id: Number(r.id),
          episodeId: Number(r.episode_id),
          patientId: Number(r.patient_id),
          physioId: r.physio_id == null ? null : Number(r.physio_id),
          scheduledDate: r.scheduled_date ?? null,
          episodeNumber: r.episode_number ?? null,
          diagnosis: r.diagnosis ?? null,
          bodyRegion: r.body_region ?? null,
          branchId: r.branch_id == null ? null : Number(r.branch_id),
          patientFirstName: r.patient_first_name ?? null,
          patientLastName: r.patient_last_name ?? null,
          patientMrn: r.patient_mrn ?? null,
        })),
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio upcoming reviews failed");
      res.status(500).json({ code: "PHYSIO_UPCOMING_REVIEWS_FAILED" });
    }
  },
);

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
      // Completed reviews form the clinical history shown in the
      // episode timeline. Pending placeholder rows are surfaced
      // separately via `pending` so the UI can render them as a
      // "next review due on …" banner without polluting the history
      // list (and so the J4 dashboard / notification stream still
      // owns the overdue-nag surface).
      const rows = await db
        .select()
        .from(physioProgressReviewsTable)
        .where(
          and(
            eq(physioProgressReviewsTable.episodeId, episodeId),
            eq(physioProgressReviewsTable.orgId, ep.orgId),
            ne(physioProgressReviewsTable.reviewStatus, "pending"),
          ),
        )
        .orderBy(desc(physioProgressReviewsTable.reviewDate));
      // There should only ever be one pending row per episode (the
      // POST handler deletes the prior placeholder before scheduling
      // the next one), but order by `scheduled_date` defensively in
      // case a legacy install ended up with more than one — the
      // clinician should see the next-due date, not an arbitrary one.
      const [pending] = await db
        .select()
        .from(physioProgressReviewsTable)
        .where(
          and(
            eq(physioProgressReviewsTable.episodeId, episodeId),
            eq(physioProgressReviewsTable.orgId, ep.orgId),
            eq(physioProgressReviewsTable.reviewStatus, "pending"),
          ),
        )
        .orderBy(physioProgressReviewsTable.scheduledDate)
        .limit(1);
      res.json({ reviews: rows, pending: pending ?? null });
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
      // Pre-load the org-level review interval so the next-review
      // placeholder uses the same value across the whole transaction.
      // Treated as best-effort: if settings load fails we just skip
      // auto-scheduling rather than blocking the clinical insert.
      let reviewWeeks: number | null = null;
      // IANA timezone the org runs its clinic in. The next-review
      // placeholder's `scheduled_date` is a pure calendar date, so it
      // must be computed against the org's local "today" — not the DB
      // session timezone (which is server-dependent and would drift the
      // date by a day for orgs far from UTC). Defaults to "UTC" so orgs
      // that never set this keep the prior behaviour on a UTC DB.
      let reviewTz = "UTC";
      try {
        const settings = await getPhysioSettings(ep.orgId);
        const w = settings.physioProgressReviewWeeks;
        if (typeof w === "number" && w > 0) reviewWeeks = w;
        if (typeof settings.physioReviewTimezone === "string" && settings.physioReviewTimezone) {
          reviewTz = settings.physioReviewTimezone;
        }
      } catch (e) {
        req.log?.warn?.({ err: e }, "physio settings load failed");
      }
      const decision = parsed.data.clinicalDecision ?? "continue";
      const scheduleNext =
        reviewWeeks !== null && decision !== "discharge" && decision !== "refer_back";
      const physioId = parsed.data.physioId ?? req.user?.userId ?? null;

      // Wrap "resolve prior pending placeholder + record completed
      // review + schedule next pending placeholder" in a single
      // transaction so we never end up in a partial state where, say,
      // the placeholder is removed but the new completed row failed
      // to insert.
      let row = await db.transaction(async (tx) => {
        // Compute "sessions since last review" for the badge / kpi.
        // Done inside the tx so a concurrent insert can't shift the
        // count between read and write.
        const sinceRes = await tx.execute<{ n: string }>(sql`
          SELECT COUNT(*)::text AS n
            FROM physio_session_notes
           WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}
             AND attendance_status = 'present'
             AND session_date > COALESCE(
               (SELECT MAX(review_date)::date FROM physio_progress_reviews
                  WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}
                    AND review_status = 'completed'),
               '1970-01-01'::date
             )
        `);
        const sessionsSinceLast = Number(sinceRes.rows?.[0]?.n ?? 0);

        // Pending rows are pure scheduling placeholders with no
        // clinical content (NULL pain/ROM/etc.). Once the review they
        // represent has actually been performed they should disappear
        // entirely — DELETEing keeps the clinical history clean and
        // stops the J4 scheduler from nagging on them.
        await tx.execute(sql`
          DELETE FROM physio_progress_reviews
          WHERE org_id     = ${ep.orgId}
            AND episode_id = ${ep.id}
            AND review_status = 'pending'
        `);

        const [inserted] = await tx
          .insert(physioProgressReviewsTable)
          .values({
            orgId: ep.orgId,
            episodeId: ep.id,
            patientId: ep.patientId,
            physioId,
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
            reviewStatus: "completed",
          })
          .returning();

        // Section 12 follow-up: when a review is completed (and the
        // clinical decision keeps the patient on plan), pre-schedule
        // the next pending review at `today + physioProgressReviewWeeks`.
        // The J4 scheduler picks this row up once it goes overdue and
        // pings the assigned physio. Skipped on discharge / refer_back
        // since the episode is winding down.
        if (scheduleNext) {
          await tx.execute(sql`
            INSERT INTO physio_progress_reviews
              (org_id, episode_id, patient_id, physio_id,
               scheduled_date, review_status)
            VALUES (
              ${ep.orgId},
              ${ep.id},
              ${ep.patientId},
              ${physioId},
              -- "today" in the org's clinical timezone, then add the
              -- review interval. NOW() AT TIME ZONE <tz> yields the
              -- local wall-clock timestamp, whose ::date is the org's
              -- current calendar day regardless of the DB session zone.
              (((NOW() AT TIME ZONE ${reviewTz})::date) + (${reviewWeeks} * INTERVAL '7 days'))::date,
              'pending'
            )
          `);
        }

        return inserted;
      });

      // Task #1162 — close the referral loop. When the review is saved
      // with a `refer_back` clinical decision OR a worsening AI
      // trajectory (`deteriorating`), notify the episode's referring
      // doctor through the physio notifications dispatcher and flip the
      // `referring_doctor_notified` flag so the UI badge stays accurate.
      // Done AFTER the transaction commits (we never want to dispatch
      // for an uncommitted review) and kept best-effort so a
      // notification failure can't 500 the clinical write.
      const worseningTrajectory = parsed.data.aiTrajectory === "deteriorating";
      if (decision === "refer_back" || worseningTrajectory) {
        try {
          const { notified } = await notifyReferringDoctorOfFlaggedReview({
            orgId: ep.orgId,
            episodeId: ep.id,
            patientId: ep.patientId,
            reviewId: row.id,
            trigger: decision === "refer_back" ? "refer_back" : "deteriorating",
            trajectoryDetail: parsed.data.aiTrajectoryDetail ?? null,
          });
          if (notified && !row.referringDoctorNotified) {
            const [updated] = await db
              .update(physioProgressReviewsTable)
              .set({ referringDoctorNotified: true })
              .where(
                and(
                  eq(physioProgressReviewsTable.id, row.id),
                  eq(physioProgressReviewsTable.orgId, ep.orgId),
                ),
              )
              .returning();
            if (updated) row = updated;
          }
        } catch (e) {
          req.log?.warn?.({ err: e }, "physio referring-doctor notify failed");
        }
      }

      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio review create failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_CREATE_FAILED" });
    }
  },
);

/**
 * Task #1158 — "My overdue reviews" caseload list.
 *
 * Returns the same set the J4 cron iterates each morning
 * (`physio_progress_reviews` rows where `review_status = 'pending'
 * AND scheduled_date <= CURRENT_DATE`), minus already-completed
 * reviews — the SELECT only matches `pending` rows, and the POST
 * handler DELETEs the pending placeholder the moment a review is
 * actually completed, so a clinician completing one item from this
 * list will see it disappear on the next refresh.
 *
 * Filtering:
 *   - `physioId=me` (default) → scope to the JWT userId so a
 *     clinician opening the widget sees only their own caseload.
 *   - `physioId=<n>` → arbitrary physio id. Still scoped by the
 *     caller's org_id and branch scope so RBAC and tenant isolation
 *     remain in force; a manager looking at someone else's overdue
 *     list cannot see another org or another branch's data.
 *
 * Branch scoping piggybacks on `resolveRequestBranchScope` (same
 * helper used by `loadVisibleEpisode`) so a single-branch user only
 * sees overdue reviews for episodes in their branch.
 *
 * Mounted BEFORE `GET /physio/reviews/:id` so the literal `/overdue`
 * does not get tested against the numeric-id guard first.
 */
router.get(
  "/physio/reviews/overdue",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const rawPhysio = String(req.query.physioId ?? "me");
      let physioId: number | null = null;
      if (rawPhysio === "" || rawPhysio === "me") {
        const me = Number((req as any).user?.userId);
        if (!Number.isFinite(me) || me <= 0) {
          res.status(400).json({ code: "INVALID_PHYSIO_ID" });
          return;
        }
        physioId = me;
      } else if (rawPhysio === "all") {
        // Explicit opt-out for managers viewing the org-wide picture.
        physioId = null;
      } else {
        const n = Number(rawPhysio);
        if (!Number.isFinite(n) || n <= 0) {
          res.status(400).json({ code: "INVALID_PHYSIO_ID" });
          return;
        }
        physioId = n;
      }
      const reviews = await selectOverdueReviewsForOrg(orgId, {
        physioId,
        branchIds: scope,
      });
      res.json({
        reviews,
        count: reviews.length,
        physioId,
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio reviews overdue list failed");
      res.status(500).json({ code: "PHYSIO_REVIEWS_OVERDUE_FAILED" });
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

const rescheduleBody = z
  .object({
    scheduledDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "scheduledDate must be YYYY-MM-DD")
      .refine((s) => {
        // Reject syntactically-valid but semantically-invalid dates
        // like 2026-99-99 or 2026-02-30 before they reach Postgres.
        const [y, m, d] = s.split("-").map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        return (
          dt.getUTCFullYear() === y &&
          dt.getUTCMonth() === m - 1 &&
          dt.getUTCDate() === d
        );
      }, "scheduledDate is not a valid calendar date"),
  })
  .strict();

// Reschedule the pending placeholder review to a new date. Only
// `pending` rows can be rescheduled — completed reviews represent
// performed clinical work and editing their `scheduled_date` would
// be meaningless. Kept as a dedicated route (rather than overloading
// the generic PUT) so the J4 scheduler-facing fields stay isolated
// from the clinical fields that the PUT handler accepts.
router.put(
  "/physio/reviews/:id/reschedule",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        res.status(400).json({ code: "INVALID_ID" });
        return;
      }
      const parsed = rescheduleBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [existing] = await db
        .select({
          id: physioProgressReviewsTable.id,
          episodeId: physioProgressReviewsTable.episodeId,
          reviewStatus: physioProgressReviewsTable.reviewStatus,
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
      if (existing.reviewStatus !== "pending") {
        res.status(409).json({ code: "NOT_PENDING" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .update(physioProgressReviewsTable)
        .set({ scheduledDate: parsed.data.scheduledDate })
        .where(
          and(
            eq(physioProgressReviewsTable.id, id),
            eq(physioProgressReviewsTable.orgId, orgId),
            eq(physioProgressReviewsTable.reviewStatus, "pending"),
          ),
        )
        .returning();
      // Defensive guard: if a concurrent request flipped the row to
      // completed (or deleted it) between the pre-check and this
      // UPDATE, the WHERE will match nothing and `row` will be
      // undefined. Return 409 instead of leaking a `null` JSON body.
      if (!row) {
        res.status(409).json({ code: "NOT_PENDING" });
        return;
      }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio review reschedule failed");
      res.status(500).json({ code: "PHYSIO_REVIEW_RESCHEDULE_FAILED" });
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
