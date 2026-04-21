// SCOPE: org-wide — fraud-audit endpoints expose org-level audit data restricted
// to super_admin / org_admin via RBAC. No branch_id column; no scoping needed.
import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requireRole, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { runFraudDetectionEngine, logAuditTrail } from "../lib/audit-logger";

const router = Router();

(async () => {
  try {
    // Ensure the append-only audit table exists before installing the
    // immutability trigger. Mirrors lib/db/src/schema/fraud-audit.ts.
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS audit_trail_tpa (
        id SERIAL PRIMARY KEY,
        entity_type VARCHAR(30) NOT NULL,
        entity_id INTEGER NOT NULL,
        action VARCHAR(20) NOT NULL,
        field_name VARCHAR(100),
        old_value TEXT,
        new_value TEXT,
        change_reason TEXT,
        bill_id INTEGER,
        preauth_id INTEGER,
        admission_id INTEGER,
        patient_id INTEGER,
        user_id INTEGER,
        user_name VARCHAR(200),
        ip_address VARCHAR(50),
        session_id INTEGER,
        metadata JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_trail_tpa_entity ON audit_trail_tpa(entity_type, entity_id)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_trail_tpa_user ON audit_trail_tpa(user_id, created_at)`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_audit_trail_tpa_created ON audit_trail_tpa(created_at)`);

    await db.execute(sql`
      CREATE OR REPLACE FUNCTION prevent_audit_trail_mutation() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'audit_trail_tpa is append-only. UPDATE and DELETE operations are prohibited.';
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.execute(sql`
      DROP TRIGGER IF EXISTS audit_trail_immutable ON audit_trail_tpa;
    `);
    await db.execute(sql`
      CREATE TRIGGER audit_trail_immutable
        BEFORE UPDATE OR DELETE ON audit_trail_tpa
        FOR EACH ROW EXECUTE FUNCTION prevent_audit_trail_mutation();
    `);
    console.log("[Audit] audit_trail_tpa table + immutability trigger installed");
  } catch (e: any) {
    console.error("[CRITICAL] Failed to create audit immutability trigger:", e.message);
    console.error("[CRITICAL] audit_trail_tpa table may be mutable. Resolve before accepting audit data.");
  }
})();

router.use("/fraud-audit", requireAuth);

router.get("/fraud-audit/alerts/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const [summary, byType, bySeverity, recent] = await Promise.all([
      db.execute(sql`
        SELECT count(*) as total,
          count(*) FILTER (WHERE status = 'open') as open_count,
          count(*) FILTER (WHERE status = 'investigating') as investigating_count,
          count(*) FILTER (WHERE status = 'resolved') as resolved_count,
          count(*) FILTER (WHERE severity = 'critical') as critical_count,
          count(*) FILTER (WHERE severity = 'high') as high_count
        FROM fraud_alerts
      `),
      db.execute(sql`
        SELECT alert_type, count(*) as count, 
          count(*) FILTER (WHERE status = 'open') as open_count
        FROM fraud_alerts GROUP BY alert_type ORDER BY count DESC
      `),
      db.execute(sql`
        SELECT severity, count(*) as count
        FROM fraud_alerts WHERE status IN ('open','investigating')
        GROUP BY severity ORDER BY 
          CASE severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END
      `),
      db.execute(sql`
        SELECT fa.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn,
          ib.bill_number, au.full_name as assigned_to_name
        FROM fraud_alerts fa
        LEFT JOIN patients p ON fa.patient_id = p.id
        LEFT JOIN insurance_bills ib ON fa.bill_id = ib.id
        LEFT JOIN auth_users au ON fa.assigned_to = au.id
        ORDER BY fa.created_at DESC LIMIT 20
      `),
    ]);
    res.json({
      summary: summary.rows[0],
      byType: byType.rows,
      bySeverity: bySeverity.rows,
      recentAlerts: recent.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/alerts", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, alert_type, severity, patient_id, date_from, date_to } = req.query;
    const conds: any[] = [];
    if (status && status !== "all") conds.push(sql`fa.status = ${String(status)}`);
    if (alert_type && alert_type !== "all") conds.push(sql`fa.alert_type = ${String(alert_type)}`);
    if (severity && severity !== "all") conds.push(sql`fa.severity = ${String(severity)}`);
    if (patient_id) conds.push(sql`fa.patient_id = ${Number(patient_id)}`);
    if (date_from) conds.push(sql`fa.created_at >= ${String(date_from)}::timestamptz`);
    if (date_to) conds.push(sql`fa.created_at <= ${String(date_to)}::timestamptz`);

    let where = sql`WHERE 1=1`;
    for (const c of conds) where = sql`${where} AND ${c}`;

    const result = await db.execute(sql`
      SELECT fa.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        ib.bill_number, au.full_name as assigned_to_name,
        ru.full_name as resolved_by_name
      FROM fraud_alerts fa
      LEFT JOIN patients p ON fa.patient_id = p.id
      LEFT JOIN insurance_bills ib ON fa.bill_id = ib.id
      LEFT JOIN auth_users au ON fa.assigned_to = au.id
      LEFT JOIN auth_users ru ON fa.resolved_by = ru.id
      ${where}
      ORDER BY fa.created_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/alerts/:id", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT fa.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        ib.bill_number, ib.total_billed_amount, ib.tpa_payable_amount,
        au.full_name as assigned_to_name, ru.full_name as resolved_by_name,
        rep.full_name as reported_by_name
      FROM fraud_alerts fa
      LEFT JOIN patients p ON fa.patient_id = p.id
      LEFT JOIN insurance_bills ib ON fa.bill_id = ib.id
      LEFT JOIN auth_users au ON fa.assigned_to = au.id
      LEFT JOIN auth_users ru ON fa.resolved_by = ru.id
      LEFT JOIN auth_users rep ON fa.reported_by = rep.id
      WHERE fa.id = ${Number(req.params.id)}
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Alert not found" });
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/fraud-audit/alerts/manual", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.description || !b.alert_type) {
      return res.status(400).json({ error: "description and alert_type are required" });
    }
    const seq = await db.execute(sql`SELECT nextval(pg_get_serial_sequence('fraud_alerts', 'id')) as n`);
    const num = String(seq.rows[0].n).padStart(5, "0");
    const alertNumber = `FRA-${num}`;

    const result = await db.execute(sql`
      INSERT INTO fraud_alerts (id, alert_number, alert_type, severity, status, source,
        bill_id, preauth_id, admission_id, patient_id, description, rule_details,
        is_anonymous, reported_by)
      VALUES (${Number(seq.rows[0].n)}, ${alertNumber}, ${b.alert_type}, ${b.severity || 'medium'}, 'open', 'manual',
        ${b.bill_id || null}, ${b.preauth_id || null}, ${b.admission_id || null},
        ${b.patient_id || null}, ${b.description}, ${b.rule_details || null},
        ${b.is_anonymous || false}, ${b.is_anonymous ? null : (req.user?.userId || null)})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.patch("/fraud-audit/alerts/:id/assign", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { assigned_to } = req.body;
    const oldAlert = await db.execute(sql`SELECT status, assigned_to FROM fraud_alerts WHERE id = ${Number(req.params.id)}`);
    const result = await db.execute(sql`
      UPDATE fraud_alerts SET assigned_to = ${assigned_to}, assigned_at = NOW(),
        status = 'investigating', updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Alert not found" });
    await logAuditTrail(req, { entityType: "fraud_alert", entityId: Number(req.params.id), action: "update", fieldName: "assigned_to", oldValue: (oldAlert.rows[0] as any)?.assigned_to || '', newValue: assigned_to });
    await logAuditTrail(req, { entityType: "fraud_alert", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: (oldAlert.rows[0] as any)?.status, newValue: "investigating" });
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.patch("/fraud-audit/alerts/:id/notes", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { investigation_notes } = req.body;
    const result = await db.execute(sql`
      UPDATE fraud_alerts SET investigation_notes = ${investigation_notes}, updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Alert not found" });
    await logAuditTrail(req, { entityType: "fraud_alert", entityId: Number(req.params.id), action: "update", fieldName: "investigation_notes", newValue: investigation_notes });
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.patch("/fraud-audit/alerts/:id/resolve", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { resolution, resolution_notes } = req.body;
    if (!resolution) return res.status(400).json({ error: "resolution is required" });
    const validResolutions = ["no_fraud", "corrected", "reported_to_tpa", "escalated"];
    if (!validResolutions.includes(resolution)) {
      return res.status(400).json({ error: `Invalid resolution. Must be one of: ${validResolutions.join(", ")}` });
    }
    const oldAlert = await db.execute(sql`SELECT status FROM fraud_alerts WHERE id = ${Number(req.params.id)}`);
    const result = await db.execute(sql`
      UPDATE fraud_alerts SET resolution = ${resolution}, resolution_notes = ${resolution_notes || null},
        resolved_by = ${req.user?.userId || null}, resolved_at = NOW(),
        status = 'resolved', updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Alert not found" });
    await logAuditTrail(req, { entityType: "fraud_alert", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: (oldAlert.rows[0] as any)?.status, newValue: "resolved", changeReason: resolution_notes || resolution });
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/fraud-audit/detect/:billId", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const billId = Number(req.params.billId);
    const bill = await db.execute(sql`SELECT id FROM insurance_bills WHERE id = ${billId}`);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });

    const result = await runFraudDetectionEngine(billId);
    res.json({ bill_id: billId, alerts_generated: result.alertsGenerated, alerts: result.alerts });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/audit-trail", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { entity_type, action, user_id, date_from, date_to, entity_id } = req.query;
    const conds: any[] = [];
    if (entity_type && entity_type !== "all") conds.push(sql`at.entity_type = ${String(entity_type)}`);
    if (action && action !== "all") conds.push(sql`at.action = ${String(action)}`);
    if (user_id) conds.push(sql`at.user_id = ${Number(user_id)}`);
    if (entity_id) conds.push(sql`at.entity_id = ${Number(entity_id)}`);
    if (date_from) conds.push(sql`at.created_at >= ${String(date_from)}::timestamptz`);
    if (date_to) conds.push(sql`at.created_at <= ${String(date_to)}::timestamptz`);

    let where = sql`WHERE 1=1`;
    for (const c of conds) where = sql`${where} AND ${c}`;

    const result = await db.execute(sql`
      SELECT at.*, au.full_name as user_full_name
      FROM audit_trail_tpa at
      LEFT JOIN auth_users au ON at.user_id = au.id
      ${where}
      ORDER BY at.created_at DESC
      LIMIT 500
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/audit-trail/export", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { entity_type, action, user_id, date_from, date_to, format } = req.query;
    const conds: any[] = [];
    if (entity_type && entity_type !== "all") conds.push(sql`at.entity_type = ${String(entity_type)}`);
    if (action && action !== "all") conds.push(sql`at.action = ${String(action)}`);
    if (user_id) conds.push(sql`at.user_id = ${Number(user_id)}`);
    if (date_from) conds.push(sql`at.created_at >= ${String(date_from)}::timestamptz`);
    if (date_to) conds.push(sql`at.created_at <= ${String(date_to)}::timestamptz`);

    let where = sql`WHERE 1=1`;
    for (const c of conds) where = sql`${where} AND ${c}`;

    const result = await db.execute(sql`
      SELECT at.*, au.full_name as user_full_name
      FROM audit_trail_tpa at
      LEFT JOIN auth_users au ON at.user_id = au.id
      ${where}
      ORDER BY at.created_at DESC
    `);

    if (format === "csv") {
      const rows = result.rows as any[];
      const headers = ["ID", "Entity Type", "Entity ID", "Action", "Field", "Old Value", "New Value", "User", "IP Address", "Reason", "Timestamp"];
      const csvEscape = (val: any) => {
        const s = String(val ?? "");
        if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      };
      const csvRows = rows.map(r =>
        [r.id, r.entity_type, r.entity_id, r.action, r.field_name || "", r.old_value || "", r.new_value || "", r.user_full_name || r.user_name || "", r.ip_address || "", r.change_reason || "", r.created_at].map(csvEscape).join(",")
      );
      const csv = [headers.map(csvEscape).join(","), ...csvRows].join("\n");
      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", "attachment; filename=audit_trail.csv");
      return res.send(csv);
    }

    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/amendments", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, bill_id } = req.query;
    const conds: any[] = [];
    if (status && status !== "all") conds.push(sql`ba.status = ${String(status)}`);
    if (bill_id) conds.push(sql`ba.bill_id = ${Number(bill_id)}`);

    let where = sql`WHERE 1=1`;
    for (const c of conds) where = sql`${where} AND ${c}`;

    const result = await db.execute(sql`
      SELECT ba.*, ib.bill_number, ib.total_billed_amount, ib.status as bill_status,
        p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        req.full_name as requested_by_name, apr.full_name as approved_by_name,
        rej.full_name as rejected_by_name
      FROM bill_amendments ba
      JOIN insurance_bills ib ON ba.bill_id = ib.id
      JOIN patients p ON ib.patient_id = p.id
      LEFT JOIN auth_users req ON ba.requested_by = req.id
      LEFT JOIN auth_users apr ON ba.approved_by = apr.id
      LEFT JOIN auth_users rej ON ba.rejected_by = rej.id
      ${where}
      ORDER BY ba.created_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/fraud-audit/amendments", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.bill_id || !b.reason) {
      return res.status(400).json({ error: "bill_id and reason are required" });
    }

    const bill = await db.execute(sql`SELECT * FROM insurance_bills WHERE id = ${b.bill_id}`);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    const billData: any = bill.rows[0];
    if (!["generated", "submitted", "approved", "settled"].includes(billData.status)) {
      return res.status(400).json({ error: "Bill must be finalized (generated/submitted/approved/settled) to request amendment" });
    }

    const seq = await db.execute(sql`SELECT nextval(pg_get_serial_sequence('bill_amendments', 'id')) as n`);
    const amendNum = `AMD-${String(seq.rows[0].n).padStart(5, "0")}`;

    const result = await db.execute(sql`
      INSERT INTO bill_amendments (id, bill_id, amendment_number, status, reason, field_changes, requested_by)
      VALUES (${Number(seq.rows[0].n)}, ${b.bill_id}, ${amendNum}, 'pending', ${b.reason},
        ${b.field_changes ? JSON.stringify(b.field_changes) : null}::jsonb,
        ${req.user?.userId || null})
      RETURNING *
    `);

    await db.execute(sql`
      INSERT INTO audit_trail_tpa (entity_type, entity_id, action, field_name, new_value,
        change_reason, user_id, user_name, ip_address, session_id)
      VALUES ('insurance_bill', ${b.bill_id}, 'amendment_requested', 'status', 'amendment_pending',
        ${b.reason}, ${req.user?.userId || null}, ${req.user?.username || null},
        ${req.ip || null}, ${req.user?.sessionId || null})
    `);

    res.status(201).json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.patch("/fraud-audit/amendments/:id/approve", requireAuth, async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "billing_manager") {
      return res.status(403).json({ error: "Only users with the billing_manager role can approve bill amendments." });
    }
    const amendment = await db.execute(sql`
      SELECT * FROM bill_amendments WHERE id = ${Number(req.params.id)}
    `);
    if (!amendment.rows[0]) return res.status(404).json({ error: "Amendment not found" });
    const amd: any = amendment.rows[0];
    if (amd.status !== "pending") return res.status(400).json({ error: "Only pending amendments can be approved" });

    const result = await db.execute(sql`
      UPDATE bill_amendments SET status = 'approved', approved_by = ${req.user?.userId || null},
        approved_at = NOW(), updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);

    await logAuditTrail(req, { entityType: "bill_amendment", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: "pending", newValue: "approved" });

    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.patch("/fraud-audit/amendments/:id/reject", requireAuth, async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "billing_manager") {
      return res.status(403).json({ error: "Only users with the billing_manager role can reject bill amendments." });
    }
    const { rejection_reason } = req.body;
    if (!rejection_reason) return res.status(400).json({ error: "rejection_reason is required" });

    const amendment = await db.execute(sql`
      SELECT * FROM bill_amendments WHERE id = ${Number(req.params.id)}
    `);
    if (!amendment.rows[0]) return res.status(404).json({ error: "Amendment not found" });
    if ((amendment.rows[0] as any).status !== "pending") {
      return res.status(400).json({ error: "Only pending amendments can be rejected" });
    }

    const result = await db.execute(sql`
      UPDATE bill_amendments SET status = 'rejected', rejected_by = ${req.user?.userId || null},
        rejected_at = NOW(), rejection_reason = ${rejection_reason}, updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    await logAuditTrail(req, { entityType: "bill_amendment", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: "pending", newValue: "rejected", changeReason: rejection_reason });
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/users", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT id, full_name, role FROM auth_users WHERE is_active = true ORDER BY full_name
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/bills-lookup", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT ib.id, ib.bill_number, ib.status, ib.total_billed_amount,
        p.first_name || ' ' || p.last_name as patient_name, p.mrn
      FROM insurance_bills ib
      JOIN patients p ON ib.patient_id = p.id
      ORDER BY ib.created_at DESC LIMIT 100
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
