import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { assertEntityBranchAllowed, resolveRequestBranchScope } from "../lib/branch-scope";
import { logAuditTrail } from "../lib/audit-logger";

const router = Router();

function handleError(res: Response, e: any, context: string = "operation") {
  console.error(`[PreAuth] ${context} error:`, e.message || e);
  res.status(500).json({ error: `Pre-auth ${context} failed` });
}

router.use("/preauth", requireAuth);

router.post("/preauth/ensure-tables", requireRbac("billing","billing_tpa",null,"create"), async (_req: Request, res: Response) => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS preauth_requests (
        id SERIAL PRIMARY KEY,
        preauth_number VARCHAR(30) NOT NULL UNIQUE,
        admission_id INTEGER REFERENCES ipd_admissions(id),
        patient_id INTEGER NOT NULL REFERENCES patients(id),
        doctor_id INTEGER REFERENCES doctors(id),
        branch_id INTEGER NOT NULL REFERENCES auth_branches(id),
        tpa_id INTEGER,
        policy_number VARCHAR(50),
        insurance_card_number VARCHAR(50),
        request_type VARCHAR(20) NOT NULL DEFAULT 'initial',
        admission_type VARCHAR(20) NOT NULL DEFAULT 'planned',
        status VARCHAR(30) NOT NULL DEFAULT 'draft',
        diagnosis_codes JSONB,
        procedures JSONB,
        estimated_cost REAL DEFAULT 0,
        room_type VARCHAR(30),
        room_charges_per_day REAL DEFAULT 0,
        expected_los INTEGER DEFAULT 1,
        documents_checklist JSONB,
        submission_mode VARCHAR(20),
        submitted_at TIMESTAMPTZ,
        submitted_by VARCHAR(100),
        tat_deadline TIMESTAMPTZ,
        parent_preauth_id INTEGER,
        denial_reason TEXT,
        denial_category VARCHAR(50),
        appeal_notes TEXT,
        notes TEXT,
        status_log JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS preauth_approvals (
        id SERIAL PRIMARY KEY,
        preauth_id INTEGER NOT NULL REFERENCES preauth_requests(id),
        approval_type VARCHAR(20) NOT NULL DEFAULT 'full',
        approved_amount REAL NOT NULL DEFAULT 0,
        approved_items JSONB,
        approval_number VARCHAR(50),
        approval_letter_url VARCHAR(500),
        valid_from TIMESTAMPTZ,
        valid_to TIMESTAMPTZ,
        remarks TEXT,
        recorded_by VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS preauth_queries (
        id SERIAL PRIMARY KEY,
        preauth_id INTEGER NOT NULL REFERENCES preauth_requests(id),
        query_text TEXT NOT NULL,
        query_from VARCHAR(20) NOT NULL DEFAULT 'tpa',
        query_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        response_deadline TIMESTAMPTZ,
        response_text TEXT,
        response_date TIMESTAMPTZ,
        responded_by VARCHAR(100),
        attachments JSONB,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS preauth_documents (
        id SERIAL PRIMARY KEY,
        preauth_id INTEGER NOT NULL REFERENCES preauth_requests(id),
        document_name VARCHAR(200) NOT NULL,
        document_type VARCHAR(50) NOT NULL DEFAULT 'other',
        file_url TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        is_submitted_to_tpa BOOLEAN NOT NULL DEFAULT false,
        submitted_at TIMESTAMPTZ,
        replaced_by_doc_id INTEGER,
        uploaded_by VARCHAR(100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS preauth_seq START 1`);
    await db.execute(sql`ALTER TABLE preauth_documents ALTER COLUMN file_url TYPE TEXT`);
    res.json({ message: "Pre-auth tables ensured" });
  } catch (e: any) { handleError(res, e, "table setup"); }
});

function generatePreauthNumber(seq: number, branch?: string): string {
  const year = new Date().getFullYear();
  const br = branch || "HQ";
  return `PA/${year}/${br}/${String(seq).padStart(4, "0")}`;
}

const VALID_TRANSITIONS: Record<string, string[]> = {
  draft: ["submitted", "cancelled"],
  submitted: ["acknowledged", "query_raised", "approved", "partially_approved", "denied", "cancelled"],
  acknowledged: ["query_raised", "approved", "partially_approved", "denied", "cancelled"],
  query_raised: ["submitted", "approved", "partially_approved", "denied", "cancelled"],
  approved: ["cancelled"],
  partially_approved: ["approved", "cancelled"],
  denied: ["submitted"],
  cancelled: [],
};

router.get("/preauth/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    // Branch isolation: scoped users only see their own branch's counts.
    // Optional ?branch=<id> override only takes effect if it intersects scope.
    const scope = resolveRequestBranchScope(req);
    let branchClause = sql``;
    const rawBranch = req.query.branch;
    if (rawBranch !== undefined && rawBranch !== "" && rawBranch !== "all") {
      const explicit = Number(rawBranch);
      if (!Number.isFinite(explicit) || (scope !== null && !scope.includes(explicit))) {
        return res.json({});
      }
      branchClause = sql`WHERE branch_id = ${explicit}`;
    } else if (scope !== null) {
      if (scope.length === 0) return res.json({});
      branchClause = sql`WHERE branch_id = ANY(ARRAY[${sql.join(scope.map(n => sql`${n}`), sql`, `)}]::int[])`;
    }
    const result = await db.execute(sql`
      SELECT
        count(*) FILTER (WHERE status = 'draft') as draft,
        count(*) FILTER (WHERE status = 'submitted') as submitted,
        count(*) FILTER (WHERE status IN ('submitted','acknowledged')) as pending_response,
        count(*) FILTER (WHERE status = 'approved') as approved,
        count(*) FILTER (WHERE status = 'partially_approved') as partially_approved,
        count(*) FILTER (WHERE status = 'query_raised') as query_raised,
        count(*) FILTER (WHERE status = 'denied') as denied,
        count(*) FILTER (WHERE status = 'cancelled') as cancelled,
        count(*) as total,
        count(*) FILTER (WHERE tat_deadline IS NOT NULL AND tat_deadline < NOW() AND status NOT IN ('approved','denied','cancelled','partially_approved')) as overdue
      FROM preauth_requests
      ${branchClause}
    `);
    return res.json(result.rows[0] || {});
  } catch (e: any) { return handleError(res, e); }
});

router.get("/preauth/requests", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, search, patient_id } = req.query;
    const parts = [sql`
      SELECT pr.*, p.first_name || ' ' || p.last_name as patient_name,
        d.first_name || ' ' || d.last_name as doctor_name, t.tpa_name
      FROM preauth_requests pr
      LEFT JOIN patients p ON pr.patient_id = p.id
      LEFT JOIN doctors d ON pr.doctor_id = d.id
      LEFT JOIN tpa_master t ON pr.tpa_id = t.id
    `];
    const conds: any[] = [];
    if (req.user?.role === "doctor") {
      const doctorLookup = await db.execute(sql`SELECT id FROM doctors WHERE id = (SELECT employee_id FROM auth_users WHERE id = ${req.user.userId})`);
      const doctorId = doctorLookup.rows[0]?.id;
      if (doctorId) {
        conds.push(sql`pr.doctor_id = ${doctorId}`);
      } else {
        return res.json([]);
      }
    }
    if (status && status !== "all") conds.push(sql`pr.status = ${status}`);
    if (patient_id) conds.push(sql`pr.patient_id = ${Number(patient_id)}`);
    if (search) conds.push(sql`(pr.preauth_number ILIKE ${'%' + search + '%'} OR p.first_name ILIKE ${'%' + search + '%'} OR p.last_name ILIKE ${'%' + search + '%'})`);
    // Branch isolation: scoped users see only their branch's preauth requests.
    // Optional ?branch=<id> override only takes effect if it intersects scope.
    const scope = resolveRequestBranchScope(req);
    const rawBranch = req.query.branch;
    if (rawBranch !== undefined && rawBranch !== "" && rawBranch !== "all") {
      const explicit = Number(rawBranch);
      if (!Number.isFinite(explicit) || (scope !== null && !scope.includes(explicit))) {
        return res.json([]);
      }
      conds.push(sql`pr.branch_id = ${explicit}`);
    } else if (scope !== null) {
      if (scope.length === 0) return res.json([]);
      conds.push(sql`pr.branch_id = ANY(ARRAY[${sql.join(scope.map(n => sql`${n}`), sql`, `)}]::int[])`);
    }
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY pr.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    return res.json(result.rows);
  } catch (e: any) { return handleError(res, e); }
});

router.get("/preauth/requests/:id", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== "doctor") {
      if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", String(req.params.id)))) return;
    }
    const result = await db.execute(sql`
      SELECT pr.*, p.first_name || ' ' || p.last_name as patient_name,
        p.phone as patient_phone, p.date_of_birth as patient_dob, p.gender as patient_gender,
        d.first_name || ' ' || d.last_name as doctor_name, d.specialization as doctor_specialization,
        t.tpa_name, t.preauth_email as tpa_email, t.preauth_portal_url as tpa_portal_url,
        t.preauth_phone as tpa_phone, t.submission_mode as tpa_submission_mode,
        ia.admission_date, ia.diagnosis as admission_diagnosis, ia.status as admission_status
      FROM preauth_requests pr
      LEFT JOIN patients p ON pr.patient_id = p.id
      LEFT JOIN doctors d ON pr.doctor_id = d.id
      LEFT JOIN tpa_master t ON pr.tpa_id = t.id
      LEFT JOIN ipd_admissions ia ON pr.admission_id = ia.id
      WHERE pr.id = ${Number(req.params.id)}
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Not found" });
    if (req.user?.role === "doctor") {
      const doctorLookup = await db.execute(sql`SELECT id FROM doctors WHERE id = (SELECT employee_id FROM auth_users WHERE id = ${req.user.userId})`);
      const doctorId = doctorLookup.rows[0]?.id;
      if (doctorId && (result.rows[0] as any).doctor_id !== doctorId) {
        return res.status(403).json({ error: "Access denied: not your patient" });
      }
    }
    return res.json(result.rows[0]);
  } catch (e: any) { return handleError(res, e); }
});

router.post("/preauth/requests", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.patient_id) return res.status(400).json({ error: "patient_id required" });

    const seqResult = await db.execute(sql`SELECT nextval('preauth_seq') as seq`);
    const seq = Number(seqResult.rows[0]?.seq || 1);
    const preauthNumber = generatePreauthNumber(seq, b.branch);

    const tatHours = b.admission_type === "emergency" ? 2 : 6;
    const tatDeadline = b.status === "submitted" ? new Date(Date.now() + tatHours * 60 * 60 * 1000).toISOString() : null;

    const initialLog = [{
      status: "draft",
      timestamp: new Date().toISOString(),
      user: b.created_by || "system",
      notes: "Pre-auth request created"
    }];

    let branchId: number | null = b.branch_id ?? null;
    if (branchId == null && b.admission_id) {
      const ad = await db.execute(sql`SELECT branch_id FROM ipd_admissions WHERE id = ${b.admission_id}`);
      branchId = (ad.rows[0] as any)?.branch_id ?? null;
    }
    if (branchId == null) branchId = (req as any).user?.branchId ?? null;
    if (!assertBranchAllowed(req, res, branchId, { allowNull: false })) return;

    const result = await db.execute(sql`
      INSERT INTO preauth_requests (preauth_number, admission_id, patient_id, doctor_id, branch_id, tpa_id,
        policy_number, insurance_card_number, request_type, admission_type, status,
        diagnosis_codes, procedures, estimated_cost, room_type, room_charges_per_day, expected_los,
        documents_checklist, submission_mode, notes, status_log, parent_preauth_id,
        tat_deadline)
      VALUES (${preauthNumber}, ${b.admission_id || null}, ${b.patient_id}, ${b.doctor_id || null},
        ${branchId}, ${b.tpa_id || null}, ${b.policy_number || null}, ${b.insurance_card_number || null},
        ${b.request_type || 'initial'}, ${b.admission_type || 'planned'}, ${b.status || 'draft'},
        ${JSON.stringify(b.diagnosis_codes || [])}, ${JSON.stringify(b.procedures || [])},
        ${b.estimated_cost || 0}, ${b.room_type || null}, ${b.room_charges_per_day || 0},
        ${b.expected_los || 1}, ${JSON.stringify(b.documents_checklist || [])},
        ${b.submission_mode || null}, ${b.notes || null}, ${JSON.stringify(initialLog)},
        ${b.parent_preauth_id || null}, ${tatDeadline})
      RETURNING *
    `);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "preauth", entityId: (result.rows[0] as any).id, action: "create" });
    }
    return res.json({ message: "Pre-auth request created", data: result.rows[0] });
  } catch (e: any) { return handleError(res, e); }
});

router.patch("/preauth/requests/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const oldPreauth = await db.execute(sql`SELECT * FROM preauth_requests WHERE id = ${Number(id)}`);
    if (!oldPreauth.rows[0]) return res.status(404).json({ error: "Pre-auth not found" });
    const oldData: any = oldPreauth.rows[0];
    if (!assertBranchAllowed(req, res, oldData.branch_id ?? null, { allowNull: false })) return;
    const s: any[] = [];

    const fields = ['admission_id', 'patient_id', 'doctor_id', 'tpa_id', 'policy_number',
      'insurance_card_number', 'request_type', 'admission_type', 'room_type',
      'room_charges_per_day', 'expected_los', 'submission_mode', 'notes',
      'denial_reason', 'denial_category', 'appeal_notes', 'estimated_cost'];

    for (const k of fields) {
      if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`);
    }

    if (f.diagnosis_codes !== undefined) s.push(sql`diagnosis_codes = ${JSON.stringify(f.diagnosis_codes)}`);
    if (f.procedures !== undefined) s.push(sql`procedures = ${JSON.stringify(f.procedures)}`);
    if (f.documents_checklist !== undefined) s.push(sql`documents_checklist = ${JSON.stringify(f.documents_checklist)}`);

    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE preauth_requests SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    const allTrackedFields = [...fields, 'diagnosis_codes', 'procedures', 'documents_checklist'];
    for (const k of allTrackedFields) {
      if (f[k] !== undefined) {
        const oldVal = oldData[k];
        const newVal = f[k];
        const oldStr = oldVal != null ? (typeof oldVal === 'object' ? JSON.stringify(oldVal) : String(oldVal)) : '';
        const newStr = typeof newVal === 'object' ? JSON.stringify(newVal) : String(newVal);
        if (oldStr !== newStr) {
          await logAuditTrail(req, { entityType: "preauth", entityId: Number(id), action: "update", fieldName: k, oldValue: oldStr, newValue: newStr });
        }
      }
    }
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: any) { return handleError(res, e); }
});

router.post("/preauth/requests/:id/status", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, user, notes } = req.body;
    if (!status) return res.status(400).json({ error: "status required" });

    const existing = await db.execute(sql`SELECT * FROM preauth_requests WHERE id = ${Number(id)}`);
    if (!existing.rows[0]) return res.status(404).json({ error: "Not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id ?? null, { allowNull: false })) return;

    const currentStatus = (existing.rows[0] as any).status;
    const allowed = VALID_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: `Cannot transition from '${currentStatus}' to '${status}'` });
    }

    const currentLog = (existing.rows[0] as any).status_log || [];
    const newLog = [...currentLog, {
      status,
      timestamp: new Date().toISOString(),
      user: user || "system",
      notes: notes || `Status changed to ${status}`
    }];

    const updates: any[] = [
      sql`status = ${status}`,
      sql`status_log = ${JSON.stringify(newLog)}`,
      sql`updated_at = NOW()`
    ];

    if (status === "submitted") {
      const admType = (existing.rows[0] as any).admission_type;
      const tatHours = admType === "emergency" ? 2 : 6;
      updates.push(sql`submitted_at = NOW()`);
      updates.push(sql`submitted_by = ${user || 'system'}`);
      updates.push(sql`tat_deadline = ${new Date(Date.now() + tatHours * 60 * 60 * 1000).toISOString()}`);
    }

    const result = await db.execute(sql`UPDATE preauth_requests SET ${sql.join(updates, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    await logAuditTrail(req, { entityType: "preauth", entityId: Number(id), action: "status_change", fieldName: "status", oldValue: currentStatus, newValue: status });
    return res.json({ message: "Status updated", data: result.rows[0] });
  } catch (e: any) { return handleError(res, e); }
});

router.get("/preauth/approvals/:preauthId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", String(req.params.preauthId)))) return;
    const result = await db.execute(sql`SELECT * FROM preauth_approvals WHERE preauth_id = ${Number(req.params.preauthId)} ORDER BY created_at DESC`);
    res.json(result.rows);
  } catch (e: any) { handleError(res, e); }
});

router.post("/preauth/approvals", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.preauth_id || !b.approved_amount) return res.status(400).json({ error: "preauth_id and approved_amount required" });
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", b.preauth_id))) return;
    const result = await db.execute(sql`
      INSERT INTO preauth_approvals (preauth_id, approval_type, approved_amount, approved_items,
        approval_number, approval_letter_url, valid_from, valid_to, remarks, recorded_by)
      VALUES (${b.preauth_id}, ${b.approval_type || 'full'}, ${b.approved_amount},
        ${JSON.stringify(b.approved_items || [])}, ${b.approval_number || null},
        ${b.approval_letter_url || null}, ${b.valid_from || null}, ${b.valid_to || null},
        ${b.remarks || null}, ${b.recorded_by || null})
      RETURNING *
    `);
    const newStatus = b.approval_type === "partial" ? "partially_approved" : "approved";
    const existing = await db.execute(sql`SELECT status, status_log FROM preauth_requests WHERE id = ${b.preauth_id}`);
    const oldStatus = (existing.rows[0] as any)?.status;
    const currentLog = (existing.rows[0] as any)?.status_log || [];
    const newLog = [...currentLog, { status: newStatus, timestamp: new Date().toISOString(), user: b.recorded_by || "system", notes: `Approval recorded: Rs ${b.approved_amount}` }];
    await db.execute(sql`UPDATE preauth_requests SET status = ${newStatus}, status_log = ${JSON.stringify(newLog)}, updated_at = NOW() WHERE id = ${b.preauth_id}`);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "preauth_approval", entityId: (result.rows[0] as any).id, action: "create", metadata: { preauthId: b.preauth_id, approvedAmount: b.approved_amount } });
      await logAuditTrail(req, { entityType: "preauth", entityId: b.preauth_id, action: "status_change", fieldName: "status", oldValue: oldStatus, newValue: newStatus });
    }
    return res.json({ message: "Approval recorded", data: result.rows[0] });
  } catch (e: any) { return handleError(res, e); }
});

router.get("/preauth/all-open-queries", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    // Branch isolation: scoped users only see queries for their own branch's preauths.
    // Optional ?branch=<id> override only takes effect if it intersects scope.
    const scope = resolveRequestBranchScope(req);
    let branchClause = sql``;
    const rawBranch = req.query.branch;
    if (rawBranch !== undefined && rawBranch !== "" && rawBranch !== "all") {
      const explicit = Number(rawBranch);
      if (!Number.isFinite(explicit) || (scope !== null && !scope.includes(explicit))) {
        return res.json([]);
      }
      branchClause = sql`AND pr.branch_id = ${explicit}`;
    } else if (scope !== null) {
      if (scope.length === 0) return res.json([]);
      branchClause = sql`AND pr.branch_id = ANY(ARRAY[${sql.join(scope.map(n => sql`${n}`), sql`, `)}]::int[])`;
    }
    const result = await db.execute(sql`
      SELECT pq.*, pr.preauth_number, p.first_name || ' ' || p.last_name as patient_name
      FROM preauth_queries pq
      JOIN preauth_requests pr ON pq.preauth_id = pr.id
      LEFT JOIN patients p ON pr.patient_id = p.id
      WHERE pq.status = 'pending' ${branchClause}
      ORDER BY pq.query_date DESC
    `);
    return res.json(result.rows);
  } catch (e: any) { return handleError(res, e); }
});

router.get("/preauth/queries/:preauthId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", String(req.params.preauthId)))) return;
    const result = await db.execute(sql`SELECT * FROM preauth_queries WHERE preauth_id = ${Number(req.params.preauthId)} ORDER BY query_date DESC`);
    res.json(result.rows);
  } catch (e: any) { handleError(res, e); }
});

router.post("/preauth/queries", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.preauth_id || !b.query_text) return res.status(400).json({ error: "preauth_id and query_text required" });
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", b.preauth_id))) return;
    const result = await db.execute(sql`
      INSERT INTO preauth_queries (preauth_id, query_text, query_from, response_deadline, status)
      VALUES (${b.preauth_id}, ${b.query_text}, ${b.query_from || 'tpa'},
        ${b.response_deadline || null}, 'pending')
      RETURNING *
    `);
    const existing = await db.execute(sql`SELECT status_log FROM preauth_requests WHERE id = ${b.preauth_id}`);
    const currentLog = (existing.rows[0] as any)?.status_log || [];
    const newLog = [...currentLog, { status: "query_raised", timestamp: new Date().toISOString(), user: b.created_by || "system", notes: "TPA query received" }];
    await db.execute(sql`UPDATE preauth_requests SET status = 'query_raised', status_log = ${JSON.stringify(newLog)}, updated_at = NOW() WHERE id = ${b.preauth_id}`);
    return res.json({ message: "Query recorded", data: result.rows[0] });
  } catch (e: any) { return handleError(res, e); }
});

router.patch("/preauth/queries/:id/respond", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { response_text, responded_by, attachments } = req.body;
    if (!response_text) return res.status(400).json({ error: "response_text required" });
    if (!(await assertEntityBranchAllowed(req, res, "preauth_queries", String(id)))) return;
    const result = await db.execute(sql`
      UPDATE preauth_queries SET
        response_text = ${response_text},
        response_date = NOW(),
        responded_by = ${responded_by || null},
        attachments = ${JSON.stringify(attachments || [])},
        status = 'responded'
      WHERE id = ${Number(id)}
      RETURNING *
    `);
    if (result.rows[0]) {
      const preauthId = (result.rows[0] as any).preauth_id;
      const pending = await db.execute(sql`SELECT count(*) as cnt FROM preauth_queries WHERE preauth_id = ${preauthId} AND status = 'pending'`);
      if (Number((pending.rows[0] as any)?.cnt) === 0) {
        const existing = await db.execute(sql`SELECT status_log FROM preauth_requests WHERE id = ${preauthId}`);
        const currentLog = (existing.rows[0] as any)?.status_log || [];
        const newLog = [...currentLog, { status: "submitted", timestamp: new Date().toISOString(), user: responded_by || "system", notes: "All queries responded, resubmitted" }];
        await db.execute(sql`UPDATE preauth_requests SET status = 'submitted', status_log = ${JSON.stringify(newLog)}, updated_at = NOW() WHERE id = ${preauthId}`);
      }
    }
    return res.json({ message: "Response submitted", data: result.rows[0] });
  } catch (e: any) { return handleError(res, e); }
});

router.get("/preauth/documents/:preauthId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", String(req.params.preauthId)))) return;
    const result = await db.execute(sql`SELECT * FROM preauth_documents WHERE preauth_id = ${Number(req.params.preauthId)} ORDER BY created_at DESC`);
    res.json(result.rows);
  } catch (e: any) { handleError(res, e); }
});

router.post("/preauth/documents", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.preauth_id || !b.document_name) return res.status(400).json({ error: "preauth_id and document_name required" });
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", b.preauth_id))) return;

    let version = 1;
    if (b.replace_doc_id) {
      const old = await db.execute(sql`SELECT version FROM preauth_documents WHERE id = ${Number(b.replace_doc_id)}`);
      version = Number((old.rows[0] as any)?.version || 0) + 1;
      await db.execute(sql`UPDATE preauth_documents SET replaced_by_doc_id = -1 WHERE id = ${Number(b.replace_doc_id)}`);
    }

    const result = await db.execute(sql`
      INSERT INTO preauth_documents (preauth_id, document_name, document_type, file_url, version, uploaded_by)
      VALUES (${b.preauth_id}, ${b.document_name}, ${b.document_type || 'other'},
        ${b.file_url || null}, ${version}, ${b.uploaded_by || null})
      RETURNING *
    `);

    if (b.replace_doc_id) {
      await db.execute(sql`UPDATE preauth_documents SET replaced_by_doc_id = ${(result.rows[0] as any).id} WHERE id = ${Number(b.replace_doc_id)}`);
    }

    return res.json({ message: "Document uploaded", data: result.rows[0] });
  } catch (e: any) { return handleError(res, e); }
});

router.patch("/preauth/documents/:id/mark-submitted", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!(await assertEntityBranchAllowed(req, res, "preauth_documents", String(req.params.id)))) return;
    const result = await db.execute(sql`
      UPDATE preauth_documents SET is_submitted_to_tpa = true, submitted_at = NOW()
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    const doc = result.rows[0] as any;
    if (doc) {
      await logAuditTrail(req, { entityType: "preauth_document", entityId: doc.id, action: "update", fieldName: "is_submitted_to_tpa", oldValue: "false", newValue: "true" });
    }
    res.json({ message: "Marked as submitted", data: doc });
  } catch (e: any) { handleError(res, e); }
});

router.post("/preauth/requests/:id/submit-email", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", String(id)))) return;
    const preauth = await db.execute(sql`
      SELECT pr.*, t.preauth_email, t.tpa_name
      FROM preauth_requests pr
      LEFT JOIN tpa_master t ON pr.tpa_id = t.id
      WHERE pr.id = ${Number(id)}
    `);
    if (!preauth.rows[0]) return res.status(404).json({ error: "Not found" });
    const pa = preauth.rows[0] as any;
    if (!pa.preauth_email) return res.status(400).json({ error: "TPA preauth email not configured" });

    const emailData = {
      to: pa.preauth_email,
      subject: `Pre-Authorization Request - ${pa.preauth_number}`,
      body: `Dear ${pa.tpa_name},\n\nPlease find attached pre-authorization request ${pa.preauth_number}.\n\nPatient: ${pa.patient_id}\nAdmission Type: ${pa.admission_type}\nEstimated Cost: Rs ${pa.estimated_cost}\n\nRegards,\nHospital Insurance Desk`,
      preauth_number: pa.preauth_number,
    };

    const existing = await db.execute(sql`SELECT status_log FROM preauth_requests WHERE id = ${Number(id)}`);
    const currentLog = (existing.rows[0] as any)?.status_log || [];
    const newLog = [...currentLog, { status: "submitted", timestamp: new Date().toISOString(), user: req.body.user || "system", notes: `Email composed for ${pa.preauth_email}` }];
    const oldStatus = pa.status;
    await db.execute(sql`UPDATE preauth_requests SET status = 'submitted', submitted_at = NOW(), submitted_by = ${req.body.user || 'system'}, submission_mode = 'email', status_log = ${JSON.stringify(newLog)}, tat_deadline = ${new Date(Date.now() + (pa.admission_type === 'emergency' ? 2 : 6) * 60 * 60 * 1000).toISOString()}, updated_at = NOW() WHERE id = ${Number(id)}`);
    await logAuditTrail(req, { entityType: "preauth", entityId: Number(id), action: "status_change", fieldName: "status", oldValue: oldStatus, newValue: "submitted", metadata: { submissionMode: "email" } });

    return res.json({ message: "Email composed", email: emailData });
  } catch (e: any) { return handleError(res, e); }
});

router.post("/preauth/requests/:id/submit-portal", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "preauth_requests", String(id)))) return;
    const preauth = await db.execute(sql`
      SELECT pr.*, t.preauth_portal_url, t.tpa_name
      FROM preauth_requests pr
      LEFT JOIN tpa_master t ON pr.tpa_id = t.id
      WHERE pr.id = ${Number(id)}
    `);
    if (!preauth.rows[0]) return res.status(404).json({ error: "Not found" });
    const pa = preauth.rows[0] as any;

    const existing = await db.execute(sql`SELECT status_log FROM preauth_requests WHERE id = ${Number(id)}`);
    const currentLog = (existing.rows[0] as any)?.status_log || [];
    const newLog = [...currentLog, { status: "submitted", timestamp: new Date().toISOString(), user: req.body.user || "system", notes: `Submitted via portal${pa.preauth_portal_url ? ': ' + pa.preauth_portal_url : ''}` }];
    const oldStatus = pa.status;
    await db.execute(sql`UPDATE preauth_requests SET status = 'submitted', submitted_at = NOW(), submitted_by = ${req.body.user || 'system'}, submission_mode = 'online_portal', status_log = ${JSON.stringify(newLog)}, tat_deadline = ${new Date(Date.now() + (pa.admission_type === 'emergency' ? 2 : 6) * 60 * 60 * 1000).toISOString()}, updated_at = NOW() WHERE id = ${Number(id)}`);
    await logAuditTrail(req, { entityType: "preauth", entityId: Number(id), action: "status_change", fieldName: "status", oldValue: oldStatus, newValue: "submitted", metadata: { submissionMode: "online_portal" } });

    return res.json({ message: "Portal submission logged", portal_url: pa.preauth_portal_url || null });
  } catch (e: any) { return handleError(res, e); }
});

router.get("/preauth/admissions-lookup", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { search } = req.query;
    const parts = [sql`
      SELECT ia.*, p.first_name || ' ' || p.last_name as patient_name, p.phone, p.date_of_birth, p.gender,
        d.first_name || ' ' || d.last_name as doctor_name, d.specialization
      FROM ipd_admissions ia
      LEFT JOIN patients p ON ia.patient_id = p.id
      LEFT JOIN doctors d ON ia.doctor_id = d.id
      WHERE ia.status = 'admitted'
    `];
    const scope = resolveRequestBranchScope(req);
    if (scope !== null) {
      if (scope.length === 0) return res.json([]);
      parts.push(sql`AND ia.branch_id = ANY(ARRAY[${sql.join(scope.map(n => sql`${n}`), sql`, `)}]::int[])`);
    }
    if (search) parts.push(sql`AND (p.first_name ILIKE ${'%' + search + '%'} OR p.last_name ILIKE ${'%' + search + '%'} OR CAST(ia.id AS TEXT) = ${search})`);
    parts.push(sql`ORDER BY ia.admission_date DESC LIMIT 20`);
    const result = await db.execute(sql.join(parts, sql` `));
    return res.json(result.rows);
  } catch (e: any) { return handleError(res, e); }
});

export default router;
