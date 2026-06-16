import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { logAuditTrail } from "../lib/audit-logger";
import { resolveRequestBranchScope, assertEntityBranchAllowed } from "../lib/branch-scope";

const router = Router();

router.use("/claims", requireAuth);

/**
 * Build a branch-scope WHERE fragment for `claim_submissions` rows. Honours
 * the caller's allowed branches plus an optional explicit `?branch=<id>`
 * override (which only takes effect when it intersects the caller's scope —
 * scoped users cannot peek into other branches by passing the parameter).
 *
 * Returns `TRUE` for org/super admin, `FALSE` for an empty/invalid scope,
 * and an `alias.branch_id = ...` predicate otherwise.
 */
function claimsBranchClause(req: Request, alias: string): SQL {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) return sql`FALSE`;
  const scope = resolveRequestBranchScope(req);
  const rawBranch = req.query.branch;
  if (rawBranch !== undefined && rawBranch !== "" && rawBranch !== "all") {
    const explicit = Number(rawBranch);
    if (!Number.isFinite(explicit)) return sql`FALSE`;
    if (scope !== null && !scope.includes(explicit)) return sql`FALSE`;
    return sql.raw(`${alias}.branch_id = ${explicit}`);
  }
  if (scope === null) return sql`TRUE`;
  if (scope.length === 0) return sql`FALSE`;
  const ids = scope.map(n => Number(n)).filter(n => Number.isFinite(n));
  if (ids.length === 0) return sql`FALSE`;
  return sql.raw(`${alias}.branch_id = ANY(ARRAY[${ids.join(",")}]::int[])`);
}

router.get("/claims/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const branchClause = claimsBranchClause(req, "cs");
    const [total, byStatus, aging, recentQueries] = await Promise.all([
      db.execute(sql`
        SELECT count(*) as total,
          count(*) FILTER (WHERE cs.status NOT IN ('settled','rejected')) as active,
          COALESCE(sum(cs.claim_amount),0) as total_amount,
          COALESCE(sum(cs.claim_amount) FILTER (WHERE cs.status NOT IN ('settled','rejected')),0) as outstanding_amount
        FROM claim_submissions cs WHERE ${branchClause}
      `),
      db.execute(sql`
        SELECT cs.status, count(*) as count, COALESCE(sum(cs.claim_amount),0) as amount
        FROM claim_submissions cs WHERE ${branchClause}
        GROUP BY cs.status ORDER BY count DESC
      `),
      db.execute(sql`
        SELECT
          count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '30 days') as within_30,
          count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '60 days' AND cs.created_at < NOW() - INTERVAL '30 days') as days_30_60,
          count(*) FILTER (WHERE cs.created_at >= NOW() - INTERVAL '90 days' AND cs.created_at < NOW() - INTERVAL '60 days') as days_60_90,
          count(*) FILTER (WHERE cs.created_at < NOW() - INTERVAL '90 days') as over_90
        FROM claim_submissions cs WHERE cs.status NOT IN ('settled','rejected') AND ${branchClause}
      `),
      db.execute(sql`
        SELECT cq.*, cs.claim_number
        FROM claim_queries cq
        JOIN claim_submissions cs ON cq.claim_id = cs.id
        WHERE cq.status IN ('open','overdue') AND ${branchClause}
        ORDER BY cq.query_received_at DESC LIMIT 10
      `),
    ]);
    res.json({
      summary: total.rows[0],
      byStatus: byStatus.rows,
      aging: aging.rows[0],
      openQueries: recentQueries.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/claims/queries-open", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const branchClause = claimsBranchClause(req, "cs");
    const result = await db.execute(sql`
      SELECT cq.*, cs.claim_number, p.first_name || ' ' || p.last_name as patient_name
      FROM claim_queries cq
      JOIN claim_submissions cs ON cq.claim_id = cs.id
      LEFT JOIN patients p ON cs.patient_id = p.id
      WHERE cq.status IN ('open', 'overdue') AND ${branchClause}
      ORDER BY cq.query_received_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/claims/list", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, tpa_id, search } = req.query;
    let where = sql`WHERE ${claimsBranchClause(req, "cs")}`;
    if (status && status !== "all") where = sql`${where} AND cs.status = ${String(status)}`;
    if (tpa_id) where = sql`${where} AND cs.tpa_id = ${Number(tpa_id)}`;
    if (search) where = sql`${where} AND (cs.claim_number ILIKE ${'%' + String(search) + '%'} OR p.first_name ILIKE ${'%' + String(search) + '%'} OR p.last_name ILIKE ${'%' + String(search) + '%'})`;

    const result = await db.execute(sql`
      SELECT cs.*, p.first_name, p.last_name, p.mrn,
        t.tpa_name, ib.bill_number, ib.total_billed_amount
      FROM claim_submissions cs
      JOIN patients p ON cs.patient_id = p.id
      LEFT JOIN tpa_master t ON cs.tpa_id = t.id
      LEFT JOIN insurance_bills ib ON cs.insurance_bill_id = ib.id
      ${where}
      ORDER BY cs.created_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/claims/lookup-options", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const branchClause =
      scope === null
        ? sql`TRUE`
        : scope.length === 0
        ? sql`FALSE`
        : sql`a.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
    const [tpas, admissions] = await Promise.all([
      db.execute(sql`SELECT id, tpa_name FROM tpa_master WHERE status = 'active' ORDER BY tpa_name`),
      db.execute(sql`
        SELECT a.id, a.patient_id, a.admission_date, a.diagnosis, p.first_name, p.last_name, p.mrn
        FROM ipd_admissions a JOIN patients p ON a.patient_id = p.id
        WHERE ${branchClause}
        ORDER BY a.admission_date DESC LIMIT 50
      `),
    ]);
    res.json({ tpas: tpas.rows, admissions: admissions.rows });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/claims/:id", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(id)))) return;
    const result = await db.execute(sql`
      SELECT cs.*, p.first_name, p.last_name, p.mrn, p.phone,
        t.tpa_name, t.claims_email,
        ib.bill_number, ib.total_billed_amount, ib.tpa_payable_amount, ib.patient_payable_amount,
        pip.policy_number, pip.sum_insured, pip.balance_sum_insured
      FROM claim_submissions cs
      JOIN patients p ON cs.patient_id = p.id
      LEFT JOIN tpa_master t ON cs.tpa_id = t.id
      LEFT JOIN insurance_bills ib ON cs.insurance_bill_id = ib.id
      LEFT JOIN patient_insurance_profiles pip ON cs.insurance_profile_id = pip.id
      WHERE cs.id = ${Number(id)}
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Claim not found" });
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/claims", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    const seq = await db.execute(sql`SELECT nextval('claim_number_seq') as n`);
    const num = String(seq.rows[0].n).padStart(4, "0");
    const year = new Date().getFullYear();
    const claimNumber = `CLM/${year}/${num}`;

    const result = await db.execute(sql`
      INSERT INTO claim_submissions
        (claim_number, admission_id, patient_id, insurance_profile_id, tpa_id,
         insurance_bill_id, preauth_id, submission_type, submission_mode,
         claim_amount, status, submitted_by)
      VALUES (
        ${claimNumber}, ${b.admissionId}, ${b.patientId},
        ${b.insuranceProfileId || null}, ${b.tpaId || null},
        ${b.insuranceBillId || null}, ${b.preauthId || null},
        ${b.submissionType || 'cashless_final'}, ${b.submissionMode || null},
        ${b.claimAmount || 0}, 'draft', ${b.submittedBy || null}
      ) RETURNING *
    `);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "claim", entityId: (result.rows[0] as any).id, action: "create" });
    }
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/claims/:id/status", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(id)))) return;
    const { status, tpaClaimReference, submissionDate, submissionMode } = req.body;
    const oldClaim = await db.execute(sql`SELECT status FROM claim_submissions WHERE id = ${Number(id)}`);
    const oldStatus = oldClaim.rows[0] ? (oldClaim.rows[0] as any).status : null;
    const parts: any[] = [sql`status = ${status}`, sql`updated_at = NOW()`];
    if (tpaClaimReference) parts.push(sql`tpa_claim_reference = ${tpaClaimReference}`);
    if (submissionDate) parts.push(sql`submission_date = ${submissionDate}`);
    if (submissionMode) parts.push(sql`submission_mode = ${submissionMode}`);
    if (status === 'submitted') parts.push(sql`submission_date = COALESCE(submission_date, CURRENT_DATE)`);
    if (status === 'acknowledged') parts.push(sql`acknowledged_at = NOW()`);

    const setClauses = sql.join(parts, sql`, `);
    const result = await db.execute(sql`UPDATE claim_submissions SET ${setClauses} WHERE id = ${Number(id)} RETURNING *`);
    if (!result.rows[0]) return res.status(404).json({ error: "Claim not found" });
    await logAuditTrail(req, { entityType: "claim", entityId: Number(id), action: "status_change", fieldName: "status", oldValue: oldStatus, newValue: status });
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/claims/:claimId/checklist", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const result = await db.execute(sql`
      SELECT * FROM claim_document_checklist
      WHERE claim_id = ${Number(claimId)}
      ORDER BY is_required DESC, document_type ASC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/claims/:claimId/checklist/generate", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const docTypes = [
      'discharge_summary', 'final_bill', 'preauth_letter',
      'investigation_reports', 'pharmacy_bills', 'OT_notes',
      'id_proof', 'policy_card', 'claim_form'
    ];
    const existing = await db.execute(sql`SELECT document_type FROM claim_document_checklist WHERE claim_id = ${Number(claimId)}`);
    const existingTypes = new Set(existing.rows.map((r: any) => r.document_type));

    for (const dt of docTypes) {
      if (!existingTypes.has(dt)) {
        const required = ['discharge_summary', 'final_bill', 'id_proof', 'claim_form'].includes(dt);
        await db.execute(sql`
          INSERT INTO claim_document_checklist (claim_id, document_type, is_required)
          VALUES (${Number(claimId)}, ${dt}, ${required})
        `);
      }
    }
    const result = await db.execute(sql`SELECT * FROM claim_document_checklist WHERE claim_id = ${Number(claimId)} ORDER BY is_required DESC, document_type ASC`);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/claims/checklist/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_document_checklist", String(id)))) return;
    const b = req.body;
    const parts: any[] = [];
    if (b.isUploaded !== undefined) {
      parts.push(sql`is_uploaded = ${b.isUploaded}`);
      if (b.isUploaded) parts.push(sql`uploaded_at = NOW()`);
    }
    if (b.isSubmitted !== undefined) {
      parts.push(sql`is_submitted = ${b.isSubmitted}`);
      if (b.isSubmitted) parts.push(sql`submitted_at = NOW()`);
    }
    if (b.documentUrl !== undefined) parts.push(sql`document_url = ${b.documentUrl}`);
    if (b.tpaRemarks !== undefined) parts.push(sql`tpa_remarks = ${b.tpaRemarks}`);
    if (parts.length === 0) return res.json({ message: "Nothing to update" });

    const setClauses = sql.join(parts, sql`, `);
    const result = await db.execute(sql`UPDATE claim_document_checklist SET ${setClauses} WHERE id = ${Number(id)} RETURNING *`);
    if (result.rows[0]) {
      const checklist: any = result.rows[0];
      await logAuditTrail(req, { entityType: "claim_checklist", entityId: Number(id), action: "update", metadata: { claimId: checklist.claim_id, updatedFields: Object.keys(b) } });
    }
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/claims/:claimId/queries", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const result = await db.execute(sql`
      SELECT * FROM claim_queries WHERE claim_id = ${Number(claimId)}
      ORDER BY query_received_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/claims/:claimId/queries", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const b = req.body;
    const oldClaim = await db.execute(sql`SELECT status FROM claim_submissions WHERE id = ${Number(claimId)}`);
    const result = await db.execute(sql`
      INSERT INTO claim_queries
        (claim_id, query_source, query_text, response_deadline, assigned_to, query_type)
      VALUES (
        ${Number(claimId)}, ${b.querySource || 'TPA'}, ${b.queryText},
        ${b.responseDeadline || null}, ${b.assignedTo || null},
        ${b.queryType || 'documentation'}
      ) RETURNING *
    `);
    await db.execute(sql`UPDATE claim_submissions SET status = 'query_raised', updated_at = NOW() WHERE id = ${Number(claimId)}`);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "claim_query", entityId: (result.rows[0] as any).id, action: "create", metadata: { claimId: Number(claimId) } });
      await logAuditTrail(req, { entityType: "claim", entityId: Number(claimId), action: "status_change", fieldName: "status", oldValue: (oldClaim.rows[0] as any)?.status, newValue: "query_raised" });
    }
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/claims/queries/:id/respond", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_queries", String(id)))) return;
    const { responseText, responseDocuments } = req.body;
    const oldQuery = await db.execute(sql`SELECT status, claim_id FROM claim_queries WHERE id = ${Number(id)}`);
    const result = await db.execute(sql`
      UPDATE claim_queries SET
        response_text = ${responseText},
        response_documents = ${responseDocuments ? JSON.stringify(responseDocuments) : null}::jsonb,
        response_submitted_at = NOW(),
        status = 'responded'
      WHERE id = ${Number(id)} RETURNING *
    `);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "claim_query", entityId: Number(id), action: "status_change", fieldName: "status", oldValue: (oldQuery.rows[0] as any)?.status, newValue: "responded", metadata: { claimId: (oldQuery.rows[0] as any)?.claim_id } });
    }
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/claims/:claimId/settlements", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const result = await db.execute(sql`
      SELECT * FROM claim_settlements WHERE claim_id = ${Number(claimId)}
      ORDER BY recorded_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/claims/:claimId/settlements", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const b = req.body;
    const netAmount = Number(b.grossSettlementAmount) - Number(b.totalDeductions || 0);
    const oldClaim = await db.execute(sql`SELECT status FROM claim_submissions WHERE id = ${Number(claimId)}`);
    const oldClaimStatus = oldClaim.rows[0] ? (oldClaim.rows[0] as any).status : null;
    const result = await db.execute(sql`
      INSERT INTO claim_settlements
        (claim_id, settlement_date, payment_mode, utr_number, cheque_number,
         bank_name, bank_reference, gross_settlement_amount,
         tds_deducted, tds_rate, net_amount_received,
         deduction_details, total_deductions,
         settlement_letter_url, recorded_by)
      VALUES (
        ${Number(claimId)}, ${b.settlementDate}, ${b.paymentMode},
        ${b.utrNumber || null}, ${b.chequeNumber || null},
        ${b.bankName || null}, ${b.bankReference || null},
        ${b.grossSettlementAmount}, ${b.tdsDeducted || 0}, ${b.tdsRate || 0},
        ${netAmount}, ${b.deductionDetails ? JSON.stringify(b.deductionDetails) : null}::jsonb,
        ${b.totalDeductions || 0}, ${b.settlementLetterUrl || null},
        ${b.recordedBy || null}
      ) RETURNING *
    `);
    await db.execute(sql`UPDATE claim_submissions SET status = 'settled', updated_at = NOW() WHERE id = ${Number(claimId)}`);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "settlement", entityId: (result.rows[0] as any).id, action: "create", metadata: { claimId: Number(claimId), netAmount } });
      await logAuditTrail(req, { entityType: "claim", entityId: Number(claimId), action: "status_change", fieldName: "status", oldValue: oldClaimStatus, newValue: "settled" });
    }

    const claim = await db.execute(sql`SELECT claim_amount FROM claim_submissions WHERE id = ${Number(claimId)}`);
    if (claim.rows[0] && netAmount < Number(claim.rows[0].claim_amount) * 0.95) {
      await db.execute(sql`UPDATE claim_submissions SET status = 'settled', updated_at = NOW() WHERE id = ${Number(claimId)}`);
    }
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/claims/:claimId/disputes", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const result = await db.execute(sql`
      SELECT * FROM claim_disputes WHERE claim_id = ${Number(claimId)}
      ORDER BY dispute_raised_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/claims/:claimId/disputes", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { claimId } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", String(claimId)))) return;
    const b = req.body;
    const oldClaim = await db.execute(sql`SELECT status FROM claim_submissions WHERE id = ${Number(claimId)}`);
    const result = await db.execute(sql`
      INSERT INTO claim_disputes
        (claim_id, settlement_id, dispute_type, dispute_amount,
         dispute_description, raised_by)
      VALUES (
        ${Number(claimId)}, ${b.settlementId || null},
        ${b.disputeType}, ${b.disputeAmount},
        ${b.disputeDescription}, ${b.raisedBy || null}
      ) RETURNING *
    `);
    await db.execute(sql`UPDATE claim_submissions SET status = 'disputed', updated_at = NOW() WHERE id = ${Number(claimId)}`);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "claim_dispute", entityId: (result.rows[0] as any).id, action: "create", metadata: { claimId: Number(claimId) } });
      await logAuditTrail(req, { entityType: "claim", entityId: Number(claimId), action: "status_change", fieldName: "status", oldValue: (oldClaim.rows[0] as any)?.status, newValue: "disputed" });
    }
    res.json(result.rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/claims/disputes/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!(await assertEntityBranchAllowed(req, res, "claim_disputes", String(id)))) return;
    const b = req.body;
    const oldDispute = await db.execute(sql`SELECT status, claim_id FROM claim_disputes WHERE id = ${Number(id)}`);
    const parts: any[] = [];
    if (b.tpaResponse !== undefined) parts.push(sql`tpa_response = ${b.tpaResponse}`);
    if (b.tpaResponse !== undefined) parts.push(sql`tpa_response_at = NOW()`);
    if (b.resolution !== undefined) parts.push(sql`resolution = ${b.resolution}`);
    if (b.resolvedAmount !== undefined) parts.push(sql`resolved_amount = ${b.resolvedAmount}`);
    if (b.status !== undefined) parts.push(sql`status = ${b.status}`);
    if (b.status === 'resolved') parts.push(sql`resolved_at = NOW()`);

    if (parts.length === 0) return res.json({ message: "Nothing to update" });
    const setClauses = sql.join(parts, sql`, `);
    const result = await db.execute(sql`UPDATE claim_disputes SET ${setClauses} WHERE id = ${Number(id)} RETURNING *`);
    if (result.rows[0] && b.status) {
      await logAuditTrail(req, { entityType: "claim_dispute", entityId: Number(id), action: "status_change", fieldName: "status", oldValue: (oldDispute.rows[0] as any)?.status, newValue: b.status, metadata: { claimId: (oldDispute.rows[0] as any)?.claim_id } });
    }
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/claims/documents", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.claim_id) return res.status(400).json({ error: "claim_id required" });
    if (!(await assertEntityBranchAllowed(req, res, "claim_submissions", b.claim_id))) return;
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS claim_documents (
        id SERIAL PRIMARY KEY,
        claim_id INTEGER NOT NULL,
        document_name VARCHAR(200) NOT NULL,
        document_type VARCHAR(50) NOT NULL DEFAULT 'other',
        file_url TEXT,
        uploaded_by VARCHAR(100),
        uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    const result = await db.execute(sql`
      INSERT INTO claim_documents (claim_id, document_name, document_type, file_url, uploaded_by, uploaded_at)
      VALUES (${b.claim_id}, ${b.document_name}, ${b.document_type || 'other'}, ${b.file_url}, ${b.uploaded_by || 'mobile'}, NOW())
      RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

export default router;
