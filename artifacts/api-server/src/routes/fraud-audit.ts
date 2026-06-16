import { Router, Request, Response, NextFunction } from "express";
import { db } from "@workspace/db";
import { sql, SQL } from "drizzle-orm";
import { requireAuth, requireRole, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { runFraudDetectionEngine, logAuditTrail, resolveBranchForBill } from "../lib/audit-logger";
import {
  resolveRequestBranchScope,
  patientInScope,
  admissionInScope,
  requireUserBranchId,
  isBranchAllowed,
} from "../lib/branch-scope";

const router = Router();

(async () => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS audit_trail_tpa (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES auth_branches(id),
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
    await db.execute(sql`CREATE INDEX IF NOT EXISTS audit_trail_tpa_branch_id_idx ON audit_trail_tpa(branch_id)`);

    await db.execute(sql`
      CREATE OR REPLACE FUNCTION prevent_audit_trail_mutation() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'audit_trail_tpa is append-only. UPDATE and DELETE operations are prohibited.';
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.execute(sql`DROP TRIGGER IF EXISTS audit_trail_immutable ON audit_trail_tpa;`);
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

/** Build a Drizzle SQL fragment that filters an aliased branch_id column. */
function branchFilterFragment(req: Request, alias: string): SQL {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return sql``;
  if (scope.length === 0) return sql`AND FALSE`;
  return sql`AND ${sql.raw(alias)}.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
}

/** Resolve the branch a fraud_alert / amendment should be tagged with from its
 *  related bill / preauth / admission / patient (in that order of preference). */
async function resolveAlertBranch(input: {
  bill_id?: number | null;
  preauth_id?: number | null;
  admission_id?: number | null;
  patient_id?: number | null;
}): Promise<number | null> {
  if (input.bill_id) {
    const r = await db.execute(sql`SELECT branch_id FROM insurance_bills WHERE id = ${input.bill_id}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  if (input.preauth_id) {
    const r = await db.execute(sql`SELECT branch_id FROM preauth_requests WHERE id = ${input.preauth_id}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  if (input.admission_id) {
    const r = await db.execute(sql`SELECT branch_id FROM ipd_admissions WHERE id = ${input.admission_id}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  if (input.patient_id) {
    const r = await db.execute(sql`SELECT registration_branch_id FROM patients WHERE id = ${input.patient_id}`);
    const v = (r.rows[0] as any)?.registration_branch_id;
    if (v != null) return Number(v);
  }
  return null;
}

router.get("/fraud-audit/alerts/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilterFragment(req, "fa");
    const where = sql`WHERE 1=1 ${bf}`;
    const [summary, byType, bySeverity, recent] = await Promise.all([
      db.execute(sql`
        SELECT count(*) as total,
          count(*) FILTER (WHERE status = 'open') as open_count,
          count(*) FILTER (WHERE status = 'investigating') as investigating_count,
          count(*) FILTER (WHERE status = 'resolved') as resolved_count,
          count(*) FILTER (WHERE severity = 'critical') as critical_count,
          count(*) FILTER (WHERE severity = 'high') as high_count
        FROM fraud_alerts fa ${where}
      `),
      db.execute(sql`
        SELECT alert_type, count(*) as count,
          count(*) FILTER (WHERE status = 'open') as open_count
        FROM fraud_alerts fa ${where}
        GROUP BY alert_type ORDER BY count DESC
      `),
      db.execute(sql`
        SELECT severity, count(*) as count
        FROM fraud_alerts fa ${where} AND status IN ('open','investigating')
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
        ${where}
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
    const conds: SQL[] = [];
    if (status && status !== "all") conds.push(sql`fa.status = ${String(status)}`);
    if (alert_type && alert_type !== "all") conds.push(sql`fa.alert_type = ${String(alert_type)}`);
    if (severity && severity !== "all") conds.push(sql`fa.severity = ${String(severity)}`);
    if (patient_id) conds.push(sql`fa.patient_id = ${Number(patient_id)}`);
    if (date_from) conds.push(sql`fa.created_at >= ${String(date_from)}::timestamptz`);
    if (date_to) conds.push(sql`fa.created_at <= ${String(date_to)}::timestamptz`);

    const bf = branchFilterFragment(req, "fa");
    let where = sql`WHERE 1=1 ${bf}`;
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
    if (!assertBranchAllowed(req, res, (result.rows[0] as any).branch_id)) return;
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/fraud-audit/alerts/manual", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.description || !b.alert_type) {
      return res.status(400).json({ error: "description and alert_type are required" });
    }

    if (b.patient_id && !(await patientInScope(req, res, b.patient_id))) return;
    if (b.admission_id && !(await admissionInScope(req, res, b.admission_id))) return;
    if (b.bill_id) {
      const billBranch = await resolveBranchForBill(Number(b.bill_id));
      if (billBranch === undefined) return res.status(404).json({ error: "Bill not found" });
      if (!assertBranchAllowed(req, res, billBranch)) return;
    }
    if (b.preauth_id) {
      const r = await db.execute(sql`SELECT branch_id FROM preauth_requests WHERE id = ${Number(b.preauth_id)}`);
      if (!r.rows[0]) return res.status(404).json({ error: "Pre-auth request not found" });
      if (!assertBranchAllowed(req, res, (r.rows[0] as any).branch_id)) return;
    }

    const derived = await resolveAlertBranch({
      bill_id: b.bill_id || null,
      preauth_id: b.preauth_id || null,
      admission_id: b.admission_id || null,
      patient_id: b.patient_id || null,
    });
    const branchId = requireUserBranchId(req, res, derived ?? b.branch_id);
    if (branchId === null) return;

    const seq = await db.execute(sql`SELECT nextval(pg_get_serial_sequence('fraud_alerts', 'id')) as n`);
    const num = String((seq.rows[0] as any).n).padStart(5, "0");
    const alertNumber = `FRA-${num}`;

    const result = await db.execute(sql`
      INSERT INTO fraud_alerts (id, branch_id, alert_number, alert_type, severity, status, source,
        bill_id, preauth_id, admission_id, patient_id, description, rule_details,
        is_anonymous, reported_by)
      VALUES (${Number((seq.rows[0] as any).n)}, ${branchId}, ${alertNumber}, ${b.alert_type}, ${b.severity || 'medium'}, 'open', 'manual',
        ${b.bill_id || null}, ${b.preauth_id || null}, ${b.admission_id || null},
        ${b.patient_id || null}, ${b.description}, ${b.rule_details || null},
        ${b.is_anonymous || false}, ${b.is_anonymous ? null : (req.user?.userId || null)})
      RETURNING *
    `);
    return res.status(201).json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

/** Helper: load a fraud alert and gate it to caller's branch scope. */
async function loadAlertScoped(req: Request, res: Response, id: number): Promise<any | null> {
  const r = await db.execute(sql`SELECT * FROM fraud_alerts WHERE id = ${id}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Alert not found" }); return null; }
  if (!assertBranchAllowed(req, res, (r.rows[0] as any).branch_id)) return null;
  return r.rows[0];
}

router.patch("/fraud-audit/alerts/:id/assign", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { assigned_to } = req.body;
    const oldAlert = await loadAlertScoped(req, res, Number(req.params.id));
    if (!oldAlert) return;
    const result = await db.execute(sql`
      UPDATE fraud_alerts SET assigned_to = ${assigned_to}, assigned_at = NOW(),
        status = 'investigating', updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    await logAuditTrail(req, { entityType: "fraud_alert", entityId: Number(req.params.id), action: "update", fieldName: "assigned_to", oldValue: oldAlert?.assigned_to || '', newValue: assigned_to });
    await logAuditTrail(req, { entityType: "fraud_alert", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: oldAlert?.status, newValue: "investigating" });
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.patch("/fraud-audit/alerts/:id/notes", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { investigation_notes } = req.body;
    const existing = await loadAlertScoped(req, res, Number(req.params.id));
    if (!existing) return;
    const result = await db.execute(sql`
      UPDATE fraud_alerts SET investigation_notes = ${investigation_notes}, updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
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
    const oldAlert = await loadAlertScoped(req, res, Number(req.params.id));
    if (!oldAlert) return;
    const result = await db.execute(sql`
      UPDATE fraud_alerts SET resolution = ${resolution}, resolution_notes = ${resolution_notes || null},
        resolved_by = ${req.user?.userId || null}, resolved_at = NOW(),
        status = 'resolved', updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    await logAuditTrail(req, { entityType: "fraud_alert", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: oldAlert.status, newValue: "resolved", changeReason: resolution_notes || resolution });
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/fraud-audit/detect/:billId", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const billId = Number(req.params.billId);
    const bill = await db.execute(sql`SELECT id, branch_id FROM insurance_bills WHERE id = ${billId}`);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    if (!assertBranchAllowed(req, res, (bill.rows[0] as any).branch_id)) return;

    const result = await runFraudDetectionEngine(billId);
    return res.json({ bill_id: billId, alerts_generated: result.alertsGenerated, alerts: result.alerts });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/audit-trail", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { entity_type, action, user_id, date_from, date_to, entity_id } = req.query;
    const conds: SQL[] = [];
    if (entity_type && entity_type !== "all") conds.push(sql`at.entity_type = ${String(entity_type)}`);
    if (action && action !== "all") conds.push(sql`at.action = ${String(action)}`);
    if (user_id) conds.push(sql`at.user_id = ${Number(user_id)}`);
    if (entity_id) conds.push(sql`at.entity_id = ${Number(entity_id)}`);
    if (date_from) conds.push(sql`at.created_at >= ${String(date_from)}::timestamptz`);
    if (date_to) conds.push(sql`at.created_at <= ${String(date_to)}::timestamptz`);

    const bf = branchFilterFragment(req, "at");
    let where = sql`WHERE 1=1 ${bf}`;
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
    const conds: SQL[] = [];
    if (entity_type && entity_type !== "all") conds.push(sql`at.entity_type = ${String(entity_type)}`);
    if (action && action !== "all") conds.push(sql`at.action = ${String(action)}`);
    if (user_id) conds.push(sql`at.user_id = ${Number(user_id)}`);
    if (date_from) conds.push(sql`at.created_at >= ${String(date_from)}::timestamptz`);
    if (date_to) conds.push(sql`at.created_at <= ${String(date_to)}::timestamptz`);

    const bf = branchFilterFragment(req, "at");
    let where = sql`WHERE 1=1 ${bf}`;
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
      // Prepend a UTF-8 BOM (\uFEFF) so Microsoft Excel on Windows
      // auto-detects UTF-8 instead of CP-1252 and renders non-Latin
      // characters (Hindi/Tamil/Chinese patient + staff names) correctly.
      const csv = "\uFEFF" + [headers.map(csvEscape).join(","), ...csvRows].join("\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", "attachment; filename=audit_trail.csv");
      return res.send(csv);
    }

    return res.json(result.rows);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/amendments", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, bill_id } = req.query;
    const conds: SQL[] = [];
    if (status && status !== "all") conds.push(sql`ba.status = ${String(status)}`);
    if (bill_id) conds.push(sql`ba.bill_id = ${Number(bill_id)}`);

    const bf = branchFilterFragment(req, "ba");
    let where = sql`WHERE 1=1 ${bf}`;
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
    if (!assertBranchAllowed(req, res, billData.branch_id)) return;
    if (!["generated", "submitted", "approved", "settled"].includes(billData.status)) {
      return res.status(400).json({ error: "Bill must be finalized (generated/submitted/approved/settled) to request amendment" });
    }

    const branchId = requireUserBranchId(req, res, billData.branch_id ?? b.branch_id);
    if (branchId === null) return;

    const seq = await db.execute(sql`SELECT nextval(pg_get_serial_sequence('bill_amendments', 'id')) as n`);
    const amendNum = `AMD-${String((seq.rows[0] as any).n).padStart(5, "0")}`;

    const result = await db.execute(sql`
      INSERT INTO bill_amendments (id, branch_id, bill_id, amendment_number, status, reason, field_changes, requested_by)
      VALUES (${Number((seq.rows[0] as any).n)}, ${branchId}, ${b.bill_id}, ${amendNum}, 'pending', ${b.reason},
        ${b.field_changes ? JSON.stringify(b.field_changes) : null}::jsonb,
        ${req.user?.userId || null})
      RETURNING *
    `);

    await db.execute(sql`
      INSERT INTO audit_trail_tpa (branch_id, entity_type, entity_id, action, field_name, new_value,
        change_reason, bill_id, user_id, user_name, ip_address, session_id)
      VALUES (${branchId}, 'insurance_bill', ${b.bill_id}, 'amendment_requested', 'status', 'amendment_pending',
        ${b.reason}, ${b.bill_id}, ${req.user?.userId || null}, ${req.user?.username || null},
        ${req.ip || null}, ${req.user?.sessionId || null})
    `);

    return res.status(201).json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

/** Helper: load amendment + gate by branch scope. Returns row or null after responding. */
async function loadAmendmentScoped(req: Request, res: Response, id: number): Promise<any | null> {
  const r = await db.execute(sql`SELECT * FROM bill_amendments WHERE id = ${id}`);
  if (!r.rows[0]) { res.status(404).json({ error: "Amendment not found" }); return null; }
  if (!assertBranchAllowed(req, res, (r.rows[0] as any).branch_id)) return null;
  return r.rows[0];
}

router.patch("/fraud-audit/amendments/:id/approve", requireAuth, async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "billing_manager") {
      return res.status(403).json({ error: "Only users with the billing_manager role can approve bill amendments." });
    }
    const amd = await loadAmendmentScoped(req, res, Number(req.params.id));
    if (!amd) return;
    if (amd.status !== "pending") return res.status(400).json({ error: "Only pending amendments can be approved" });

    const result = await db.execute(sql`
      UPDATE bill_amendments SET status = 'approved', approved_by = ${req.user?.userId || null},
        approved_at = NOW(), updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);

    await logAuditTrail(req, { entityType: "bill_amendment", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: "pending", newValue: "approved", metadata: { billId: amd.bill_id } });

    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.patch("/fraud-audit/amendments/:id/reject", requireAuth, async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "billing_manager") {
      return res.status(403).json({ error: "Only users with the billing_manager role can reject bill amendments." });
    }
    const { rejection_reason } = req.body;
    if (!rejection_reason) return res.status(400).json({ error: "rejection_reason is required" });

    const amd = await loadAmendmentScoped(req, res, Number(req.params.id));
    if (!amd) return;
    if (amd.status !== "pending") {
      return res.status(400).json({ error: "Only pending amendments can be rejected" });
    }

    const result = await db.execute(sql`
      UPDATE bill_amendments SET status = 'rejected', rejected_by = ${req.user?.userId || null},
        rejected_at = NOW(), rejection_reason = ${rejection_reason}, updated_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    await logAuditTrail(req, { entityType: "bill_amendment", entityId: Number(req.params.id), action: "status_change", fieldName: "status", oldValue: "pending", newValue: "rejected", changeReason: rejection_reason, metadata: { billId: amd.bill_id } });
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/users", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT id, full_name, role FROM auth_users WHERE is_active = true ORDER BY full_name
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/fraud-audit/bills-lookup", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const bf = scope === null ? sql`` :
      scope.length === 0 ? sql`WHERE FALSE` :
      sql`WHERE ib.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
    const result = await db.execute(sql`
      SELECT ib.id, ib.bill_number, ib.status, ib.total_billed_amount,
        p.first_name || ' ' || p.last_name as patient_name, p.mrn
      FROM insurance_bills ib
      JOIN patients p ON ib.patient_id = p.id
      ${bf}
      ORDER BY ib.created_at DESC LIMIT 100
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

export default router;
