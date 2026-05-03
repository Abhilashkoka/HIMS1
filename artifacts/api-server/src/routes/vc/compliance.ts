/**
 * VC Compliance Log endpoint.
 *
 *   GET /vc/compliance — filterable read of vc_compliance_log.
 *
 * Filter params: eventType, severity, fromDate, toDate, doctorId,
 * patientId, appointmentId, q (free-text on description/subject).
 *
 * Branch authorization uses the shared `resolveScopeWithQuery` /
 * `branchScopeSql` helpers so the optional `?branchId` query param is
 * validated against `req.allowedBranchIds` from RBAC.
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
  "/vc/compliance",
  requireAuth,
  requireRbac("vc", null, null, "view"),
  async (req, res) => {
    await ensureVcTables();
    const u = (req as any).user;
    const orgId = Number(u?.orgId ?? 1);
    const scoped = resolveScopeWithQuery(req, res);
    if (!scoped.ok) return;
    const bfC = branchScopeSql(scoped.scope, "c.branch_id") ?? sql`TRUE`;
    const bfP = branchScopeSql(scoped.scope, "branch_id") ?? sql`TRUE`;

    const eventType = (req.query.eventType as string | undefined)?.trim() || null;
    const severity = (req.query.severity as string | undefined)?.trim() || null;
    const fromDate = (req.query.fromDate as string | undefined) || null;
    const toDate = (req.query.toDate as string | undefined) || null;
    const doctorId = req.query.doctorId ? Number(req.query.doctorId) : null;
    const patientId = req.query.patientId ? Number(req.query.patientId) : null;
    const appointmentId = req.query.appointmentId ? Number(req.query.appointmentId) : null;
    const q = (req.query.q as string | undefined)?.trim() || null;
    const limit = Math.min(1000, Number(req.query.limit ?? 200));

    try {
      const rows = await db.execute(sql`
        SELECT c.id, c.org_id, c.branch_id, c.event_type, c.severity,
               c.appointment_id, c.session_id, c.patient_id, c.doctor_id,
               c.actor_user_id, c.actor_role, c.subject, c.description,
               c.ip_address, c.meta, c.occurred_at,
               COALESCE(p.first_name || ' ' || p.last_name, NULL) AS patient_name,
               COALESCE(d.first_name || ' ' || d.last_name, NULL) AS doctor_name
          FROM vc_compliance_log c
          LEFT JOIN patients p ON p.id = c.patient_id
          LEFT JOIN doctors d ON d.id = c.doctor_id
         WHERE c.org_id = ${orgId}
           AND ${bfC}
           ${eventType ? sql`AND c.event_type = ${eventType}` : sql``}
           ${severity ? sql`AND c.severity = ${severity}` : sql``}
           ${fromDate ? sql`AND c.occurred_at >= ${fromDate}::timestamptz` : sql``}
           ${toDate ? sql`AND c.occurred_at <= ${toDate}::timestamptz` : sql``}
           ${doctorId ? sql`AND c.doctor_id = ${doctorId}` : sql``}
           ${patientId ? sql`AND c.patient_id = ${patientId}` : sql``}
           ${appointmentId ? sql`AND c.appointment_id = ${appointmentId}` : sql``}
           ${q ? sql`AND (c.description ILIKE ${"%" + q + "%"} OR c.subject ILIKE ${"%" + q + "%"})` : sql``}
         ORDER BY c.occurred_at DESC
         LIMIT ${limit}
      `);

      const event_types = await db.execute(sql`
        SELECT event_type, COUNT(*)::int AS count
          FROM vc_compliance_log
         WHERE org_id=${orgId} AND ${bfP}
           AND occurred_at >= NOW() - INTERVAL '90 days'
         GROUP BY event_type
         ORDER BY count DESC
         LIMIT 30
      `);

      res.json({
        ok: true,
        rows: (rows as any).rows,
        event_types: (event_types as any).rows,
      });
    } catch (e) {
      req.log?.error?.({ err: e }, "vc compliance fetch failed");
      res.status(500).json({ ok: false, error: "compliance_fetch_failed" });
    }
  },
);

export default router;
