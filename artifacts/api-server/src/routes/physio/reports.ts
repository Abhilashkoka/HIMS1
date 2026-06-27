/**
 * Physiotherapy & Rehab addon — Reports & Analytics router (Phase 12).
 *
 * Endpoints (Section 9 of the spec):
 *   GET /api/physio/reports/summary           — KPI cards for the dashboard
 *   GET /api/physio/reports/outcomes          — outcome score aggregates
 *   GET /api/physio/reports/attendance        — attendance / no-show
 *   GET /api/physio/reports/ipd-rehab         — IPD post-surgical rehab
 *   GET /api/physio/reports/hep-compliance    — HEP compliance distribution
 *   GET /api/physio/reports/physio-performance — per-physio KPI table
 *   GET /api/physio/reports/ai-weekly         — AI-generated weekly recap
 *
 * All endpoints accept `?from=ISO&to=ISO` (default last 30 days) and
 * are scoped to the caller's org_id. Branch scoping mirrors the rest
 * of the addon. Numeric outputs round to 1 decimal so the UI can
 * render them directly.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { callPhysioAi } from "../../services/physio/aiService";
import { branchScopeSql, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

interface PeriodInput {
  from: string;
  to: string;
}

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) return 1;
  return id;
}

/**
 * Build an `AND <col> = ANY(...)` fragment for the caller's branch scope,
 * or an empty fragment when the caller is org/super_admin (scope === null).
 * Returns `AND FALSE` when the user has no allowed branches so aggregates
 * deterministically zero out instead of leaking other branches' data.
 *
 * `columnExpr` is a raw SQL column reference like `"e.branch_id"` or
 * `"physio_session_notes.branch_id"`.
 */
function branchAnd(req: any, columnExpr: string): SQL {
  const scope = resolveRequestBranchScope(req);
  const clause = branchScopeSql(scope, columnExpr);
  return clause ? sql` AND ${clause}` : sql``;
}

function parsePeriod(req: any): PeriodInput {
  const now = new Date();
  const def = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const from = typeof req.query?.from === "string" && req.query.from ? new Date(req.query.from) : def;
  const to = typeof req.query?.to === "string" && req.query.to ? new Date(req.query.to) : now;
  return {
    from: (Number.isNaN(from.getTime()) ? def : from).toISOString(),
    to: (Number.isNaN(to.getTime()) ? now : to).toISOString(),
  };
}

function rows<T>(r: unknown): T[] {
  return (r as { rows?: T[] })?.rows ?? [];
}

// ── GET /reports/summary ────────────────────────────────────────
router.get(
  "/physio/reports/summary",
  requireAuth,
  requireRbac("physio", "physio_dashboard", "physio_dashboard", "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      const { from, to } = parsePeriod(req);

      // Branch filtering: each subquery applies the caller's scope to
      // its own table's `branch_id`. The discharge subquery filters on
      // the joined episode (discharge_assessments has no branch_id of its
      // own). Outcomes are joined to episodes for the same reason.
      const refsBranch = branchAnd(req, "physio_referrals.branch_id");
      const epsBranch = branchAnd(req, "physio_care_episodes.branch_id");
      const sessBranch = branchAnd(req, "physio_session_notes.branch_id");
      const dischBranch = branchAnd(req, "e.branch_id");

      const [refs, eps, sess, disc, alerts] = await Promise.all([
        db.execute(sql`
          SELECT
            COUNT(*) FILTER (WHERE referral_status='pending')      AS pending,
            COUNT(*) FILTER (WHERE referral_status='accepted')     AS accepted,
            COUNT(*) FILTER (WHERE referral_status='in_progress')  AS in_progress,
            COUNT(*) FILTER (WHERE created_at >= ${from} AND created_at <= ${to}) AS new_in_period
          FROM physio_referrals WHERE org_id=${org}${refsBranch}
        `),
        db.execute(sql`
          SELECT
            COUNT(*) FILTER (WHERE episode_status='active')      AS active,
            COUNT(*) FILTER (WHERE episode_status='discharged')  AS discharged,
            COUNT(*) FILTER (WHERE episode_status='on_hold')     AS on_hold,
            COUNT(*) FILTER (WHERE start_date >= ${from})        AS started_in_period
          FROM physio_care_episodes WHERE org_id=${org}${epsBranch}
        `),
        db.execute(sql`
          SELECT
            COUNT(*) FILTER (WHERE attendance_status='present')      AS attended,
            COUNT(*) FILTER (WHERE attendance_status='no_show')      AS no_shows,
            COUNT(*) FILTER (WHERE attendance_status='cancelled')    AS cancelled,
            COUNT(*) FILTER (WHERE attendance_status='late_cancel')  AS late_cancels,
            AVG(pain_score)::float                                   AS avg_pain
          FROM physio_session_notes
          WHERE org_id=${org} AND session_date BETWEEN ${from}::date AND ${to}::date${sessBranch}
        `),
        // Average episode duration: discharge.discharge_date − episode.start_date
        // (NOT discharge.created_at, which would only measure how long the
        // physio took to type the discharge note — clinically meaningless).
        db.execute(sql`
          SELECT
            COUNT(*)                                                 AS total,
            AVG(GREATEST(0, EXTRACT(EPOCH FROM (d.discharge_date - e.start_date::timestamptz)) / 86400))::float AS avg_episode_days
          FROM physio_discharge_assessments d
          JOIN physio_care_episodes e ON e.id = d.episode_id
          WHERE d.org_id=${org} AND d.discharge_date IS NOT NULL
            AND d.discharge_date BETWEEN ${from} AND ${to}${dischBranch}
        `),
        db.execute(sql`
          SELECT COUNT(*) AS open_alerts
          FROM physio_session_notes
          WHERE org_id=${org} AND adverse_reaction = TRUE
            AND session_date BETWEEN ${from}::date AND ${to}::date${sessBranch}
        `),
      ]);

      const refRow = rows<any>(refs)[0] ?? {};
      const epRow = rows<any>(eps)[0] ?? {};
      const sessRow = rows<any>(sess)[0] ?? {};
      const discRow = rows<any>(disc)[0] ?? {};
      const alertRow = rows<any>(alerts)[0] ?? {};

      const totalSessions =
        Number(sessRow.attended ?? 0) +
        Number(sessRow.no_shows ?? 0) +
        Number(sessRow.cancelled ?? 0) +
        Number(sessRow.late_cancels ?? 0);
      const attendanceRate =
        totalSessions > 0 ? round1((Number(sessRow.attended ?? 0) / totalSessions) * 100) : 0;
      const noShowRate =
        totalSessions > 0 ? round1((Number(sessRow.no_shows ?? 0) / totalSessions) * 100) : 0;

      res.json({
        period: { from, to },
        referrals: {
          pending: Number(refRow.pending ?? 0),
          accepted: Number(refRow.accepted ?? 0),
          inProgress: Number(refRow.in_progress ?? 0),
          newInPeriod: Number(refRow.new_in_period ?? 0),
        },
        episodes: {
          active: Number(epRow.active ?? 0),
          discharged: Number(epRow.discharged ?? 0),
          onHold: Number(epRow.on_hold ?? 0),
          startedInPeriod: Number(epRow.started_in_period ?? 0),
        },
        sessions: {
          total: totalSessions,
          attended: Number(sessRow.attended ?? 0),
          noShows: Number(sessRow.no_shows ?? 0),
          cancelled: Number(sessRow.cancelled ?? 0),
          attendanceRate,
          noShowRate,
          avgPainScore: round1(Number(sessRow.avg_pain ?? 0)),
        },
        discharges: {
          total: Number(discRow.total ?? 0),
          avgEpisodeDays: round1(Number(discRow.avg_episode_days ?? 0)),
        },
        safety: {
          openAlerts: Number(alertRow.open_alerts ?? 0),
        },
      });
    } catch (err) {
      console.error("[physio/reports/summary] failed", err);
      res.status(500).json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to load summary" });
    }
  },
);

// ── GET /reports/outcomes ───────────────────────────────────────
router.get(
  "/physio/reports/outcomes",
  requireAuth,
  requireRbac("physio", "physio_reports", "physio_reports", "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      const { from, to } = parsePeriod(req);
      // physio_outcome_scores has no branch_id of its own — every row
      // is keyed to an episode, and episodes carry the branch. We join
      // through to apply the caller's branch scope.
      const branchClause = branchAnd(req, "e.branch_id");

      // Auto-pick a bucket grain from the requested span so the trend
      // chart stays legible: short windows get daily points, multi-week
      // windows get a weekly cadence, and quarter-plus spans collapse
      // to monthly aggregates so we don't spit out 90+ x-axis ticks.
      const spanDays =
        (new Date(to).getTime() - new Date(from).getTime()) / 86_400_000;
      const bucketUnit: "day" | "week" | "month" =
        spanDays <= 14 ? "day" : spanDays <= 120 ? "week" : "month";
      const bucketExpr =
        bucketUnit === "day"
          ? sql`date_trunc('day', o.score_date)::date`
          : bucketUnit === "week"
            ? sql`date_trunc('week', o.score_date)::date`
            : sql`date_trunc('month', o.score_date)::date`;

      const [perScore, perBucket] = await Promise.all([
        db.execute(sql`
          SELECT
            o.score_name                                     AS score_name,
            COUNT(*)                                         AS samples,
            AVG(o.raw_score)::float                          AS avg_score,
            AVG(o.change_from_baseline)::float               AS avg_change,
            COUNT(*) FILTER (WHERE o.mcid_achieved IS TRUE)  AS mcid_count
          FROM physio_outcome_scores o
          JOIN physio_care_episodes e ON e.id = o.episode_id
          WHERE o.org_id=${org} AND o.score_date BETWEEN ${from} AND ${to}${branchClause}
          GROUP BY o.score_name
          ORDER BY samples DESC
        `),
        db.execute(sql`
          SELECT
            ${bucketExpr}                                    AS bucket,
            o.score_name                                     AS score_name,
            COUNT(*)                                         AS samples,
            AVG(o.raw_score)::float                          AS avg_score,
            COUNT(*) FILTER (WHERE o.mcid_achieved IS TRUE)  AS mcid_count
          FROM physio_outcome_scores o
          JOIN physio_care_episodes e ON e.id = o.episode_id
          WHERE o.org_id=${org} AND o.score_date BETWEEN ${from} AND ${to}${branchClause}
          GROUP BY bucket, o.score_name
          ORDER BY bucket ASC, samples DESC
        `),
      ]);

      const byScore = rows<any>(perScore).map((row) => ({
        scoreName: row.score_name,
        samples: Number(row.samples ?? 0),
        avgScore: round1(Number(row.avg_score ?? 0)),
        avgChange: round1(Number(row.avg_change ?? 0)),
        mcidAchievementRate:
          Number(row.samples ?? 0) > 0
            ? round1((Number(row.mcid_count ?? 0) / Number(row.samples)) * 100)
            : 0,
      }));

      const byBucket = rows<any>(perBucket).map((row) => {
        const bucket =
          row.bucket instanceof Date
            ? row.bucket.toISOString().slice(0, 10)
            : String(row.bucket).slice(0, 10);
        const samples = Number(row.samples ?? 0);
        return {
          bucket,
          scoreName: row.score_name,
          samples,
          avgScore: round1(Number(row.avg_score ?? 0)),
          mcidAchievementRate:
            samples > 0
              ? round1((Number(row.mcid_count ?? 0) / samples) * 100)
              : 0,
        };
      });

      res.json({
        period: { from, to },
        bucket: bucketUnit,
        byScore,
        byBucket,
      });
    } catch (err) {
      console.error("[physio/reports/outcomes] failed", err);
      res.status(500).json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to load outcomes report" });
    }
  },
);

// ── GET /reports/attendance ─────────────────────────────────────
router.get(
  "/physio/reports/attendance",
  requireAuth,
  requireRbac("physio", "physio_reports", "physio_reports", "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      const { from, to } = parsePeriod(req);
      const branchClause = branchAnd(req, "physio_session_notes.branch_id");
      const r = await db.execute(sql`
        SELECT
          session_date,
          COUNT(*) FILTER (WHERE attendance_status='present')      AS attended,
          COUNT(*) FILTER (WHERE attendance_status='no_show')      AS no_shows,
          COUNT(*) FILTER (WHERE attendance_status='cancelled')    AS cancelled,
          COUNT(*) FILTER (WHERE attendance_status='late_cancel')  AS late_cancels
        FROM physio_session_notes
        WHERE org_id=${org} AND session_date BETWEEN ${from}::date AND ${to}::date${branchClause}
        GROUP BY session_date
        ORDER BY session_date
      `);
      const byDay = rows<any>(r).map((row) => ({
        date: row.session_date,
        attended: Number(row.attended ?? 0),
        noShows: Number(row.no_shows ?? 0),
        cancelled: Number(row.cancelled ?? 0),
        lateCancels: Number(row.late_cancels ?? 0),
      }));
      res.json({ period: { from, to }, byDay });
    } catch (err) {
      console.error("[physio/reports/attendance] failed", err);
      res.status(500).json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to load attendance report" });
    }
  },
);

// ── GET /reports/ipd-rehab ──────────────────────────────────────
router.get(
  "/physio/reports/ipd-rehab",
  requireAuth,
  requireRbac("physio", "physio_reports", "physio_reports", "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      const { from, to } = parsePeriod(req);
      const branchClause = branchAnd(req, "physio_care_episodes.branch_id");
      // Honour the page's date-range picker: count episodes whose
      // start_date falls in the window. start_date may be null when an
      // episode was created but not yet started, so fall back to
      // created_at for those rows so they don't disappear silently.
      const r = await db.execute(sql`
        SELECT
          episode_type,
          COUNT(*)                                          AS episodes,
          AVG(sessions_completed)::float                    AS avg_sessions
        FROM physio_care_episodes
        WHERE org_id=${org}${branchClause}
          AND (
            (start_date IS NOT NULL
              AND start_date BETWEEN ${from}::date AND ${to}::date)
            OR (start_date IS NULL
              AND created_at BETWEEN ${from} AND ${to})
          )
        GROUP BY episode_type
        ORDER BY episodes DESC
      `);
      const byType = rows<any>(r).map((row) => ({
        episodeType: row.episode_type,
        episodes: Number(row.episodes ?? 0),
        avgSessions: round1(Number(row.avg_sessions ?? 0)),
      }));
      res.json({ period: { from, to }, byType });
    } catch (err) {
      console.error("[physio/reports/ipd-rehab] failed", err);
      res.status(500).json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to load IPD rehab report" });
    }
  },
);

// ── GET /reports/hep-compliance ─────────────────────────────────
router.get(
  "/physio/reports/hep-compliance",
  requireAuth,
  requireRbac("physio", "physio_reports", "physio_reports", "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      const { from, to } = parsePeriod(req);
      const branchClause = branchAnd(req, "physio_session_notes.branch_id");
      const r = await db.execute(sql`
        SELECT
          hep_compliance,
          COUNT(*)::int AS sessions
        FROM physio_session_notes
        WHERE org_id=${org} AND session_date BETWEEN ${from}::date AND ${to}::date
          AND hep_compliance IS NOT NULL${branchClause}
        GROUP BY hep_compliance
        ORDER BY sessions DESC
      `);
      const distribution = rows<any>(r).map((row) => ({
        compliance: row.hep_compliance,
        sessions: Number(row.sessions ?? 0),
      }));
      const total = distribution.reduce((s, d) => s + d.sessions, 0);
      const done = distribution.find((d) => d.compliance === "done")?.sessions ?? 0;
      const partial = distribution.find((d) => d.compliance === "partial")?.sessions ?? 0;
      const complianceRate = total > 0 ? round1(((done + partial * 0.5) / total) * 100) : 0;
      res.json({ period: { from, to }, distribution, complianceRate });
    } catch (err) {
      console.error("[physio/reports/hep-compliance] failed", err);
      res.status(500).json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to load HEP compliance report" });
    }
  },
);

// ── GET /reports/physio-performance ─────────────────────────────
router.get(
  "/physio/reports/physio-performance",
  requireAuth,
  requireRbac("physio", "physio_reports", "physio_reports", "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      const { from, to } = parsePeriod(req);
      const branchClause = branchAnd(req, "physio_session_notes.branch_id");
      const r = await db.execute(sql`
        SELECT
          physio_session_notes.physio_id                       AS physio_id,
          NULLIF(TRIM(COALESCE(auth_users.full_name, auth_users.username, '')), '')
                                                               AS physio_name,
          COUNT(*)                                              AS sessions_total,
          COUNT(*) FILTER (WHERE attendance_status='present')   AS sessions_attended,
          COUNT(DISTINCT episode_id)                            AS episodes,
          AVG(pain_score)::float                                AS avg_pain
        FROM physio_session_notes
        LEFT JOIN auth_users
          ON auth_users.id = physio_session_notes.physio_id
        WHERE org_id=${org} AND physio_id IS NOT NULL
          AND session_date BETWEEN ${from}::date AND ${to}::date${branchClause}
        GROUP BY physio_session_notes.physio_id, auth_users.full_name, auth_users.username
        ORDER BY sessions_total DESC
        LIMIT 50
      `);
      const byPhysio = rows<any>(r).map((row) => ({
        physioId: Number(row.physio_id),
        physioName:
          typeof row.physio_name === "string" && row.physio_name.trim() !== ""
            ? row.physio_name
            : null,
        sessionsTotal: Number(row.sessions_total ?? 0),
        sessionsAttended: Number(row.sessions_attended ?? 0),
        episodes: Number(row.episodes ?? 0),
        attendanceRate:
          Number(row.sessions_total ?? 0) > 0
            ? round1((Number(row.sessions_attended ?? 0) / Number(row.sessions_total)) * 100)
            : 0,
        avgPain: round1(Number(row.avg_pain ?? 0)),
      }));
      res.json({ period: { from, to }, byPhysio });
    } catch (err) {
      console.error("[physio/reports/physio-performance] failed", err);
      res.status(500).json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to load physio performance" });
    }
  },
);

// ── GET /reports/ai-weekly ──────────────────────────────────────
router.get(
  "/physio/reports/ai-weekly",
  requireAuth,
  requireRbac("physio", "physio_reports", "physio_reports", "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      // Honour the page's date-range picker. When no `from`/`to` is
      // supplied the recap falls back to the historical "last 7 days"
      // window so the endpoint stays backwards compatible. When the
      // caller does pass an explicit range, the AI prompt's period
      // label switches to "the selected period" so the generated
      // insights don't keep referring to "this week".
      const hasExplicitFrom = typeof req.query?.from === "string" && req.query.from !== "";
      const hasExplicitTo = typeof req.query?.to === "string" && req.query.to !== "";
      const usingPicker = hasExplicitFrom || hasExplicitTo;
      let from: string;
      let to: string;
      if (usingPicker) {
        const parsed = parsePeriod(req);
        from = parsed.from;
        to = parsed.to;
      } else {
        const now = new Date();
        from = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
        to = now.toISOString();
      }
      const periodLabel = usingPicker ? "the selected period" : "this week";

      const sessBranch = branchAnd(req, "physio_session_notes.branch_id");
      const refsBranch = branchAnd(req, "physio_referrals.branch_id");
      const sessRow = rows<any>(
        await db.execute(sql`
          SELECT
            COUNT(*)                                              AS total,
            COUNT(*) FILTER (WHERE attendance_status='present')   AS attended,
            COUNT(*) FILTER (WHERE hep_compliance IN ('done','partial')) AS hep_ok
          FROM physio_session_notes
          WHERE org_id=${org} AND session_date BETWEEN ${from}::date AND ${to}::date${sessBranch}
        `),
      )[0] ?? {};
      const total = Number(sessRow.total ?? 0);
      const attendance = total > 0 ? Number(sessRow.attended ?? 0) / total : 0;
      const hep = total > 0 ? Number(sessRow.hep_ok ?? 0) / total : 0;
      const topDx =
        rows<any>(
          await db.execute(sql`
            SELECT diagnosis, COUNT(*) AS n FROM physio_referrals
            WHERE org_id=${org} AND created_at BETWEEN ${from} AND ${to}
              AND diagnosis IS NOT NULL${refsBranch}
            GROUP BY diagnosis ORDER BY n DESC LIMIT 1
          `),
        )[0]?.diagnosis ?? "most diagnoses";

      const ai = await callPhysioAi(
        "generatePopulationAnalytics",
        {
          period_label: periodLabel,
          attendance_rate: attendance,
          hep_compliance_rate: hep,
          top_diagnosis: topDx,
        },
        { orgId: req.user?.orgId ?? null },
      );
      res.json({
        period: { from, to },
        metrics: {
          totalSessions: total,
          attendanceRate: round1(attendance * 100),
          hepComplianceRate: round1(hep * 100),
          topDiagnosis: topDx,
        },
        insights: (ai.data as any)?.insights ?? [],
        modelUsed: ai.modelUsed,
        source: ai.source,
      });
    } catch (err) {
      console.error("[physio/reports/ai-weekly] failed", err);
      res.status(500).json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to generate weekly recap" });
    }
  },
);

// ── GET /reports/late-checkins ──────────────────────────────────
//
// Task #1139 — therapist-lead view on the Physio dashboard. The
// existing late check-ins drill-down lists rows one-by-one, which
// makes it hard to spot which therapist (or which day) had the most
// late arrivals. This endpoint aggregates the same source as the
// dashboard tile (`physio_appointments.late_by_minutes IS NOT NULL`
// and > 0) two different ways:
//
//   • `byTherapist` — `physio_id`, late count, total late minutes for
//     the requested date range. Used by the dashboard's
//     "By therapist" rollup so leads can see staffing patterns.
//   • `byDay` — late count + total late minutes per day across the
//     trailing N days (default 14). Used to render the sparkline.
//
// Same RBAC + branch scoping as the rest of the dashboard tile.
const lateCheckinQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").optional(),
  trendDays: z.coerce.number().int().min(1).max(60).default(14),
});

router.get(
  "/physio/reports/late-checkins",
  requireAuth,
  requireRbac("physio", "physio_dashboard", null, "view"),
  async (req, res) => {
    try {
      const org = getOrgId(req);
      const q = lateCheckinQuery.safeParse(req.query);
      if (!q.success) {
        res.status(400).json({ code: "INVALID_QUERY", details: q.error.format() });
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      const to = q.data.to ?? today;
      const from = q.data.from ?? to;
      // Trend window: trendDays back from `to`, inclusive of both ends
      // so a `trendDays=14` request returns 14 calendar days of data.
      // The regex on `from`/`to` accepts impossible dates like
      // "2026-13-40", so we re-parse here and 400 instead of falling
      // through to a 500 on `NaN` arithmetic below.
      const toMs = Date.parse(`${to}T00:00:00Z`);
      const fromMs = Date.parse(`${from}T00:00:00Z`);
      if (
        !Number.isFinite(toMs) ||
        !Number.isFinite(fromMs) ||
        fromMs > toMs
      ) {
        res.status(400).json({ code: "INVALID_DATE_RANGE" });
        return;
      }
      const trendFromMs = toMs - (q.data.trendDays - 1) * 86_400_000;
      const trendFrom = new Date(trendFromMs).toISOString().slice(0, 10);

      const branchClause = branchAnd(req, "physio_appointments.branch_id");

      const [byTherapistRes, byDayRes, byTherapistDayRes] = await Promise.all([
        db.execute(sql`
          SELECT
            physio_appointments.physio_id              AS physio_id,
            NULLIF(TRIM(COALESCE(auth_users.full_name, auth_users.username, '')), '')
                                                       AS physio_name,
            COUNT(*)::int                              AS late_count,
            SUM(late_by_minutes)::int                  AS total_minutes
          FROM physio_appointments
          LEFT JOIN auth_users
            ON auth_users.id = physio_appointments.physio_id
          WHERE physio_appointments.org_id = ${org}
            AND late_by_minutes IS NOT NULL
            AND late_by_minutes > 0
            AND appointment_date BETWEEN ${from}::date AND ${to}::date${branchClause}
          GROUP BY physio_appointments.physio_id, auth_users.full_name, auth_users.username
          ORDER BY late_count DESC, total_minutes DESC NULLS LAST
          LIMIT 100
        `),
        db.execute(sql`
          SELECT
            appointment_date          AS date,
            COUNT(*)::int             AS late_count,
            SUM(late_by_minutes)::int AS total_minutes
          FROM physio_appointments
          WHERE org_id = ${org}
            AND late_by_minutes IS NOT NULL
            AND late_by_minutes > 0
            AND appointment_date BETWEEN ${trendFrom}::date AND ${to}::date${branchClause}
          GROUP BY appointment_date
          ORDER BY appointment_date ASC
        `),
        // Task #1272 — per-therapist day buckets across the same trend
        // window so the dashboard sparkline can follow the active
        // therapist filter (set by clicking a by-therapist rollup row)
        // without re-aggregating client-side. `physio_id` is grouped
        // raw (NULL = unassigned) so the frontend can key it the same
        // way as the rollup ("unassigned" vs String(physioId)).
        db.execute(sql`
          SELECT
            physio_appointments.physio_id AS physio_id,
            appointment_date              AS date,
            COUNT(*)::int                 AS late_count,
            SUM(late_by_minutes)::int     AS total_minutes
          FROM physio_appointments
          WHERE org_id = ${org}
            AND late_by_minutes IS NOT NULL
            AND late_by_minutes > 0
            AND appointment_date BETWEEN ${trendFrom}::date AND ${to}::date${branchClause}
          GROUP BY physio_appointments.physio_id, appointment_date
          ORDER BY appointment_date ASC
        `),
      ]);

      const byTherapist = rows<any>(byTherapistRes).map((r) => ({
        physioId: r.physio_id == null ? null : Number(r.physio_id),
        physioName:
          typeof r.physio_name === "string" && r.physio_name.trim() !== ""
            ? r.physio_name
            : null,
        lateCount: Number(r.late_count ?? 0),
        totalMinutes: Number(r.total_minutes ?? 0),
      }));
      const byDay = rows<any>(byDayRes).map((r) => ({
        date:
          r.date instanceof Date
            ? r.date.toISOString().slice(0, 10)
            : String(r.date).slice(0, 10),
        lateCount: Number(r.late_count ?? 0),
        totalMinutes: Number(r.total_minutes ?? 0),
      }));
      const byTherapistDay = rows<any>(byTherapistDayRes).map((r) => ({
        physioId: r.physio_id == null ? null : Number(r.physio_id),
        date:
          r.date instanceof Date
            ? r.date.toISOString().slice(0, 10)
            : String(r.date).slice(0, 10),
        lateCount: Number(r.late_count ?? 0),
        totalMinutes: Number(r.total_minutes ?? 0),
      }));

      res.json({
        range: { from, to },
        trend: { from: trendFrom, to, byDay, byTherapistDay },
        byTherapist,
      });
    } catch (err) {
      console.error("[physio/reports/late-checkins] failed", err);
      res
        .status(500)
        .json({ code: "PHYSIO_REPORT_FAILED", message: "Failed to load late check-ins report" });
    }
  },
);

function round1(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

export default router;
