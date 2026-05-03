/**
 * VC Dashboard data endpoints.
 *
 *   GET /vc/dashboard/today    — today's appointments + AI risk badges
 *   GET /vc/dashboard/branch   — VC-only branch view (live + heatmap + geo)
 *   GET /vc/dashboard/insights — AI insights panel (no-show flags,
 *                                slot recs, AI errors last 24h)
 *
 * Branch authorization: uses the shared `resolveScopeWithQuery` /
 * `branchScopeSql` helpers so we honour `req.allowedBranchIds`
 * populated by RBAC, validate the optional `?branchId` query param,
 * and fail closed for empty scopes.
 */
import { Router } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensureVcTables } from "../../services/vc/bootstrap";
import { resolveScopeWithQuery, branchScopeSql } from "../../lib/branch-scope";

const router = Router();

router.get(
  "/vc/dashboard/today",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const u = (req as any).user;
    const orgId = Number(u?.orgId ?? 1);
    const scoped = resolveScopeWithQuery(req, res);
    if (!scoped.ok) return;
    const bf = (alias: string) => branchScopeSql(scoped.scope, alias) ?? sql`TRUE`;
    try {
      const apptRes = await db.execute(sql`
        SELECT a.id, a.patient_id, a.doctor_id, a.status, a.scheduled_at,
               a.reason_text, a.payment_status, a.fee_charged_amount, a.currency,
               a.ai_triage_flag, a.no_show_probability, a.subscription_covered,
               COALESCE(p.first_name || ' ' || p.last_name, 'Patient #' || a.patient_id) AS patient_name,
               COALESCE(d.first_name || ' ' || d.last_name, 'Doctor #' || a.doctor_id) AS doctor_name,
               t.chief_complaint
          FROM vc_appointments a
          LEFT JOIN patients p ON p.id = a.patient_id
          LEFT JOIN doctors d ON d.id = a.doctor_id
          LEFT JOIN vc_triage_forms t ON t.id = a.triage_form_id
         WHERE a.org_id = ${orgId}
           AND ${bf("a.branch_id")}
           AND DATE(a.scheduled_at AT TIME ZONE 'UTC') = CURRENT_DATE
         ORDER BY a.scheduled_at ASC
         LIMIT 200
      `);

      const kpiRes = await db.execute(sql`
        SELECT
          COUNT(*)::int AS total_today,
          COUNT(*) FILTER (WHERE status='completed')::int AS completed,
          COUNT(*) FILTER (WHERE status IN ('scheduled','checked_in'))::int AS upcoming,
          COUNT(*) FILTER (WHERE status='in_consultation')::int AS in_consultation,
          COUNT(*) FILTER (WHERE status='cancelled')::int AS cancelled,
          COUNT(*) FILTER (WHERE status='no_show')::int AS no_show,
          COUNT(*) FILTER (WHERE no_show_probability >= 0.7
                            AND status IN ('scheduled','checked_in'))::int AS high_risk
          FROM vc_appointments
         WHERE org_id = ${orgId}
           AND ${bf("branch_id")}
           AND DATE(scheduled_at AT TIME ZONE 'UTC') = CURRENT_DATE
      `);

      const waitRes = await db.execute(sql`
        SELECT COUNT(*)::int AS waiting,
               COALESCE(MAX(EXTRACT(EPOCH FROM (NOW() - entered_at))/60.0), 0)::int AS longest_wait_min
          FROM vc_waiting_room
         WHERE org_id = ${orgId}
           AND ${bf("branch_id")}
           AND status = 'waiting'
      `);

      const sessRes = await db.execute(sql`
        SELECT COUNT(*)::int AS active
          FROM vc_sessions
         WHERE org_id = ${orgId}
           AND ${bf("branch_id")}
           AND status = 'active'
      `);

      res.json({
        ok: true,
        appointments: (apptRes as any).rows,
        kpis: {
          ...((kpiRes as any).rows[0] ?? {}),
          waiting: (waitRes as any).rows[0]?.waiting ?? 0,
          longest_wait_min: (waitRes as any).rows[0]?.longest_wait_min ?? 0,
          active_sessions: (sessRes as any).rows[0]?.active ?? 0,
        },
      });
    } catch (e) {
      req.log?.error?.({ err: e }, "vc dashboard today failed");
      res.status(500).json({ ok: false, error: "dashboard_failed" });
    }
  },
);

router.get(
  "/vc/dashboard/branch",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const u = (req as any).user;
    const orgId = Number(u?.orgId ?? 1);
    const scoped = resolveScopeWithQuery(req, res);
    if (!scoped.ok) return;
    const bf = (alias: string) => branchScopeSql(scoped.scope, alias) ?? sql`TRUE`;
    // Single-branch context (admin selected a branch, or non-admin
    // pinned to their JWT branch) → show the branch info card.
    const singleBranchId = Array.isArray(scoped.scope) && scoped.scope.length === 1
      ? scoped.scope[0]
      : null;
    try {
      const branchInfo = singleBranchId
        ? (await db.execute(sql`SELECT id, name, code, branch_type FROM auth_branches WHERE id = ${singleBranchId}`)) as any
        : { rows: [] };
      const isVcOnly = branchInfo.rows[0]?.branch_type === "vc_only";

      const live = await db.execute(sql`
        SELECT
          (SELECT COUNT(*)::int FROM vc_sessions
            WHERE org_id=${orgId} AND ${bf("branch_id")} AND status='active') AS active_sessions,
          (SELECT COUNT(*)::int FROM vc_waiting_room
            WHERE org_id=${orgId} AND ${bf("branch_id")} AND status='waiting') AS waiting,
          (SELECT COUNT(*)::int FROM vc_appointments
            WHERE org_id=${orgId} AND ${bf("branch_id")}
              AND DATE(scheduled_at AT TIME ZONE 'UTC')=CURRENT_DATE) AS today_total
      `);

      const heatmap = await db.execute(sql`
        SELECT EXTRACT(DOW FROM scheduled_at AT TIME ZONE 'UTC')::int AS dow,
               EXTRACT(HOUR FROM scheduled_at AT TIME ZONE 'UTC')::int AS hour,
               COUNT(*)::int AS bookings
          FROM vc_appointments
         WHERE org_id=${orgId}
           AND ${bf("branch_id")}
           AND scheduled_at >= NOW() - INTERVAL '28 days'
         GROUP BY dow, hour
         ORDER BY dow, hour
      `);

      const geo = await db.execute(sql`
        SELECT COALESCE(NULLIF(TRIM(SPLIT_PART(p.address, ',', 1)), ''), 'Unknown') AS city,
               COUNT(*)::int AS appointments
          FROM vc_appointments a
          JOIN patients p ON p.id = a.patient_id
         WHERE a.org_id=${orgId}
           AND ${bf("a.branch_id")}
           AND a.scheduled_at >= NOW() - INTERVAL '90 days'
         GROUP BY city
         ORDER BY appointments DESC
         LIMIT 15
      `);

      res.json({
        ok: true,
        branch: branchInfo.rows[0] ?? null,
        is_vc_only: isVcOnly,
        live: (live as any).rows[0] ?? {},
        heatmap: (heatmap as any).rows,
        geography: (geo as any).rows,
      });
    } catch (e) {
      req.log?.error?.({ err: e }, "vc branch dashboard failed");
      res.status(500).json({ ok: false, error: "branch_dashboard_failed" });
    }
  },
);

router.get(
  "/vc/dashboard/insights",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const u = (req as any).user;
    const orgId = Number(u?.orgId ?? 1);
    const scoped = resolveScopeWithQuery(req, res);
    if (!scoped.ok) return;
    const bf = (alias: string) => branchScopeSql(scoped.scope, alias) ?? sql`TRUE`;
    try {
      const noShowFlags = await db.execute(sql`
        SELECT a.id, a.patient_id, a.doctor_id, a.scheduled_at,
               a.no_show_probability,
               COALESCE(p.first_name || ' ' || p.last_name, 'Patient #' || a.patient_id) AS patient_name,
               COALESCE(d.first_name || ' ' || d.last_name, 'Doctor #' || a.doctor_id) AS doctor_name
          FROM vc_appointments a
          LEFT JOIN patients p ON p.id = a.patient_id
          LEFT JOIN doctors d ON d.id = a.doctor_id
         WHERE a.org_id=${orgId}
           AND ${bf("a.branch_id")}
           AND a.status IN ('scheduled','checked_in')
           AND a.scheduled_at BETWEEN NOW() AND NOW() + INTERVAL '36 hours'
           AND a.no_show_probability >= 0.7
         ORDER BY a.no_show_probability DESC, a.scheduled_at ASC
         LIMIT 25
      `);

      const slotRecs = await db.execute(sql`
        SELECT id, doctor_id, week_starts_on, suggestions, expected_load_change_pct, summary, status
          FROM vc_slot_recommendations
         WHERE org_id=${orgId}
           AND ${bf("branch_id")}
           AND status='pending'
         ORDER BY week_starts_on DESC, doctor_id ASC
         LIMIT 20
      `);

      const aiErrors = await db.execute(sql`
        SELECT function_key, COUNT(*)::int AS errors
          FROM vc_ai_logs
         WHERE org_id=${orgId}
           AND ${bf("branch_id")}
           AND success = false
           AND invoked_at >= NOW() - INTERVAL '24 hours'
         GROUP BY function_key
         ORDER BY errors DESC
         LIMIT 10
      `);

      res.json({
        ok: true,
        no_show_flags: (noShowFlags as any).rows,
        slot_recommendations: (slotRecs as any).rows,
        ai_errors_24h: (aiErrors as any).rows,
      });
    } catch (e) {
      req.log?.error?.({ err: e }, "vc dashboard insights failed");
      res.status(500).json({ ok: false, error: "insights_failed" });
    }
  },
);

export default router;
