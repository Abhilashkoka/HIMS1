/**
 * VC Reports endpoint.
 *
 *   GET /vc/reports/:reportKey?fromDate=&toDate=&branchId=
 *
 * Each report is a single SQL aggregation suitable for one chart.
 *
 * Keys:
 *   revenue, session_volume, doctor_performance, patient_satisfaction,
 *   ai_performance, subscription, corporate, slot_optimisation,
 *   cross_branch
 *
 * Branch authorization: admins may pass any `branchId`; non-admins are
 * hard-pinned to `req.user.branchId`.
 */
import { Router } from "express";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensureVcTables } from "../../services/vc/bootstrap";
import { resolveScopeWithQuery, branchScopeSql, type BranchScope } from "../../lib/branch-scope";

const router = Router();

interface ReportCtx {
  orgId: number;
  scope: BranchScope;
  fromDate: string;
  toDate: string;
}

function bf(scope: BranchScope, alias: string): SQL {
  return branchScopeSql(scope, alias) ?? sql`TRUE`;
}

const REPORT_KEYS = [
  "revenue",
  "session_volume",
  "doctor_performance",
  "patient_satisfaction",
  "ai_performance",
  "subscription",
  "corporate",
  "slot_optimisation",
  "cross_branch",
] as const;
type ReportKey = (typeof REPORT_KEYS)[number];

const REPORT_QUERIES: Record<ReportKey, (c: ReportCtx) => SQL> = {
  revenue: (c) => sql`
    SELECT TO_CHAR(DATE_TRUNC('day', a.scheduled_at), 'YYYY-MM-DD') AS day,
           COALESCE(SUM(CAST(a.fee_charged_amount AS NUMERIC)), 0)::float AS revenue,
           COUNT(*) FILTER (WHERE a.status='completed')::int AS completed,
           COUNT(*) FILTER (WHERE a.subscription_covered)::int AS subscription_covered
      FROM vc_appointments a
     WHERE a.org_id=${c.orgId}
       AND ${bf(c.scope, "a.branch_id")}
       AND a.scheduled_at BETWEEN ${c.fromDate}::timestamptz AND ${c.toDate}::timestamptz
     GROUP BY day
     ORDER BY day ASC
  `,

  session_volume: (c) => sql`
    SELECT TO_CHAR(DATE_TRUNC('day', s.started_at), 'YYYY-MM-DD') AS day,
           COUNT(*)::int AS sessions,
           COALESCE(AVG(s.duration_secs)/60.0, 0)::float AS avg_duration_min,
           COUNT(*) FILTER (WHERE s.status='dropped')::int AS dropped
      FROM vc_sessions s
      JOIN vc_appointments a ON a.id = s.appointment_id
     WHERE a.org_id=${c.orgId}
       AND ${bf(c.scope, "a.branch_id")}
       AND s.started_at BETWEEN ${c.fromDate}::timestamptz AND ${c.toDate}::timestamptz
     GROUP BY day
     ORDER BY day ASC
  `,

  doctor_performance: (c) => sql`
    SELECT a.doctor_id,
           COALESCE(d.first_name || ' ' || d.last_name, 'Doctor #' || a.doctor_id) AS doctor_name,
           COUNT(*) FILTER (WHERE a.status='completed')::int AS completed,
           COUNT(*) FILTER (WHERE a.status='no_show')::int AS no_shows,
           COALESCE(AVG(s.duration_secs)/60.0, 0)::float AS avg_duration_min,
           COALESCE(AVG(f.doctor_rating), 0)::float AS avg_rating
      FROM vc_appointments a
      LEFT JOIN doctors d ON d.id = a.doctor_id
      LEFT JOIN vc_sessions s ON s.appointment_id = a.id
      LEFT JOIN vc_feedback f ON f.appointment_id = a.id
     WHERE a.org_id=${c.orgId}
       AND ${bf(c.scope, "a.branch_id")}
       AND a.scheduled_at BETWEEN ${c.fromDate}::timestamptz AND ${c.toDate}::timestamptz
     GROUP BY a.doctor_id, d.first_name, d.last_name
     ORDER BY completed DESC
     LIMIT 50
  `,

  patient_satisfaction: (c) => sql`
    SELECT TO_CHAR(DATE_TRUNC('week', f.submitted_at), 'YYYY-MM-DD') AS week,
           COALESCE(AVG(f.doctor_rating), 0)::float AS avg_doctor_rating,
           COALESCE(AVG(f.platform_rating), 0)::float AS avg_platform_rating,
           COALESCE(AVG(f.nps_score), 0)::float AS avg_nps,
           COUNT(*)::int AS responses
      FROM vc_feedback f
      JOIN vc_appointments a ON a.id = f.appointment_id
     WHERE a.org_id=${c.orgId}
       AND ${bf(c.scope, "a.branch_id")}
       AND f.submitted_at BETWEEN ${c.fromDate}::timestamptz AND ${c.toDate}::timestamptz
     GROUP BY week
     ORDER BY week ASC
  `,

  ai_performance: (c) => sql`
    SELECT function_key,
           COUNT(*)::int AS calls,
           COUNT(*) FILTER (WHERE success)::int AS successes,
           COUNT(*) FILTER (WHERE NOT success)::int AS failures,
           COALESCE(AVG(latency_ms), 0)::float AS avg_latency_ms,
           COALESCE(SUM(cost_usd), 0)::float AS total_cost_usd
      FROM vc_ai_logs
     WHERE org_id=${c.orgId}
       AND ${bf(c.scope, "branch_id")}
       AND invoked_at BETWEEN ${c.fromDate}::timestamptz AND ${c.toDate}::timestamptz
     GROUP BY function_key
     ORDER BY calls DESC
  `,

  subscription: (c) => sql`
    SELECT TO_CHAR(DATE_TRUNC('month', start_date), 'YYYY-MM') AS month,
           COUNT(*)::int AS new_subs,
           COUNT(*) FILTER (WHERE status='active')::int AS active,
           COUNT(*) FILTER (WHERE status='expired')::int AS expired,
           COALESCE(SUM(CAST(price_amount AS NUMERIC)), 0)::float AS revenue
      FROM vc_patient_subscriptions
     WHERE org_id=${c.orgId}
       AND ${bf(c.scope, "branch_id")}
       AND start_date BETWEEN ${c.fromDate}::date AND ${c.toDate}::date
     GROUP BY month
     ORDER BY month ASC
  `,

  corporate: (c) => sql`
    SELECT cp.id, cp.plan_name, cp.contracted_seats,
           COUNT(DISTINCT ce.id)::int AS active_employees,
           COUNT(DISTINCT a.id)::int AS appointments_in_window
      FROM vc_corporate_plans cp
      LEFT JOIN vc_corporate_employees ce ON ce.plan_id = cp.id AND ce.status='active'
      LEFT JOIN vc_appointments a ON a.corporate_employee_id = ce.id
        AND a.scheduled_at BETWEEN ${c.fromDate}::timestamptz AND ${c.toDate}::timestamptz
     WHERE cp.org_id=${c.orgId}
       AND ${bf(c.scope, "cp.branch_id")}
     GROUP BY cp.id, cp.plan_name, cp.contracted_seats
     ORDER BY appointments_in_window DESC
     LIMIT 30
  `,

  slot_optimisation: (c) => sql`
    SELECT r.id, r.doctor_id, r.week_starts_on,
           r.expected_load_change_pct, r.summary, r.status,
           COALESCE(d.first_name || ' ' || d.last_name, 'Doctor #' || r.doctor_id) AS doctor_name,
           jsonb_array_length(COALESCE(r.suggestions, '[]'::jsonb)) AS suggestion_count
      FROM vc_slot_recommendations r
      LEFT JOIN doctors d ON d.id = r.doctor_id
     WHERE r.org_id=${c.orgId}
       AND ${bf(c.scope, "r.branch_id")}
       AND r.week_starts_on BETWEEN ${c.fromDate}::date AND ${c.toDate}::date
     ORDER BY r.week_starts_on DESC, r.doctor_id ASC
     LIMIT 100
  `,

  cross_branch: (c) => sql`
    SELECT a.branch_id,
           COALESCE(b.name, 'Branch #' || a.branch_id) AS branch_name,
           COUNT(*)::int AS appointments,
           COUNT(*) FILTER (WHERE a.status='completed')::int AS completed,
           COUNT(*) FILTER (WHERE a.status='no_show')::int AS no_shows,
           COALESCE(SUM(CAST(a.fee_charged_amount AS NUMERIC)), 0)::float AS revenue
      FROM vc_appointments a
      LEFT JOIN auth_branches b ON b.id = a.branch_id
     WHERE a.org_id=${c.orgId}
       AND ${bf(c.scope, "a.branch_id")}
       AND a.scheduled_at BETWEEN ${c.fromDate}::timestamptz AND ${c.toDate}::timestamptz
     GROUP BY a.branch_id, b.name
     ORDER BY appointments DESC
  `,
};

router.get(
  "/vc/reports/:reportKey",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const reportKey = req.params.reportKey as ReportKey;
    if (!REPORT_KEYS.includes(reportKey)) {
      res.status(404).json({ ok: false, error: "unknown_report" });
      return;
    }
    const u = (req as any).user;
    const orgId = Number(u?.orgId ?? 1);
    const scoped = resolveScopeWithQuery(req, res);
    if (!scoped.ok) return;
    const today = new Date();
    const monthAgo = new Date(today.getTime() - 30 * 86400000);
    const fromDate = (req.query.fromDate as string | undefined) || monthAgo.toISOString().slice(0, 10);
    const toDate = (req.query.toDate as string | undefined) || today.toISOString().slice(0, 10);
    const ctx: ReportCtx = {
      orgId,
      scope: scoped.scope,
      fromDate: fromDate.includes("T") ? fromDate : `${fromDate}T00:00:00.000Z`,
      toDate: toDate.includes("T") ? toDate : `${toDate}T23:59:59.999Z`,
    };
    try {
      const r = await db.execute(REPORT_QUERIES[reportKey](ctx));
      res.json({ ok: true, key: reportKey, fromDate, toDate, rows: (r as any).rows });
    } catch (e) {
      req.log?.error?.({ err: e, reportKey }, "vc report failed");
      res.status(500).json({ ok: false, error: "report_failed" });
    }
  },
);

router.get(
  "/vc/reports",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (_req, res) => {
    res.json({ ok: true, keys: REPORT_KEYS });
  },
);

export default router;
