import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql, SQL } from "drizzle-orm";
import { requireAuth, requireRole, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import {
  resolveRequestBranchScope,
  branchScopeWhere,
  patientInScope,
  admissionInScope,
  requireUserBranchId,
} from "../lib/branch-scope";
import { seedGovernmentSchemes } from "../seed/government-schemes-seed";
import { seedTpaModule, ensurePreauthTables } from "../seed/tpa-seed";
import { ensureFleetTables, seedFleetModule } from "../seed/fleet-seed";

const router = Router();

function handleError(res: Response, e: unknown, context: string = "operation") {
  const err = e as Error & { cause?: Error; message?: string };
  console.error(`[GovSchemes] ${context} error:`, err.message || e);
  if (err.cause) console.error(`[GovSchemes] ${context} cause:`, err.cause?.message || err.cause);
  res.status(500).json({ error: `Government scheme ${context} failed` });
}

router.use("/government-schemes", requireAuth);

router.post("/government-schemes/ensure-tables", requireRbac("billing","billing_tpa",null,"create"), async (_req: Request, res: Response) => {
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS government_schemes (
        id SERIAL PRIMARY KEY,
        scheme_code VARCHAR(30),
        scheme_name VARCHAR(200) NOT NULL,
        scheme_type VARCHAR(30) NOT NULL DEFAULT 'PMJAY',
        description TEXT,
        is_active BOOLEAN NOT NULL DEFAULT true,
        empanelment_id VARCHAR(50),
        empanelment_valid_upto TIMESTAMPTZ,
        api_endpoint VARCHAR(500),
        api_status VARCHAR(20) NOT NULL DEFAULT 'disconnected',
        portal_url VARCHAR(500),
        helpdesk_phone VARCHAR(20),
        helpdesk_email VARCHAR(255),
        nodal_officer VARCHAR(200),
        package_list_url VARCHAR(500),
        claim_portal_url VARCHAR(500),
        config JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`ALTER TABLE government_schemes DROP CONSTRAINT IF EXISTS government_schemes_scheme_type_check`);
    const columnsToAdd = [
      { name: 'description', type: 'TEXT' },
      { name: 'api_status', type: "VARCHAR(20) DEFAULT 'disconnected'" },
      { name: 'nodal_officer', type: 'VARCHAR(200)' },
      { name: 'package_list_url', type: 'VARCHAR(500)' },
      { name: 'claim_portal_url', type: 'VARCHAR(500)' },
      { name: 'config', type: 'JSONB' },
      { name: 'portal_url', type: 'VARCHAR(500)' },
      { name: 'helpdesk_phone', type: 'VARCHAR(20)' },
      { name: 'helpdesk_email', type: 'VARCHAR(255)' },
      { name: 'scheme_code', type: 'VARCHAR(30)' },
      { name: 'empanelment_valid_upto', type: 'TIMESTAMPTZ' },
      { name: 'state', type: 'VARCHAR(50)' },
    ];
    for (const col of columnsToAdd) {
      await db.execute(sql`ALTER TABLE government_schemes ADD COLUMN IF NOT EXISTS ${sql.raw(col.name)} ${sql.raw(col.type)}`);
    }
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS pmjay_transactions (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES auth_branches(id),
        patient_id INTEGER NOT NULL REFERENCES patients(id),
        admission_id INTEGER REFERENCES ipd_admissions(id),
        scheme_id INTEGER REFERENCES government_schemes(id),
        pmjay_id VARCHAR(30) NOT NULL,
        beneficiary_name VARCHAR(200),
        family_id VARCHAR(30),
        verification_status VARCHAR(20) NOT NULL DEFAULT 'pending',
        verified_at TIMESTAMPTZ,
        biometric_verified BOOLEAN NOT NULL DEFAULT false,
        hbp_package_code VARCHAR(30),
        hbp_package_name VARCHAR(300),
        hbp_specialty VARCHAR(100),
        package_amount REAL DEFAULT 0,
        pre_auth_id VARCHAR(50),
        pre_auth_status VARCHAR(30) NOT NULL DEFAULT 'not_submitted',
        pre_auth_submitted_at TIMESTAMPTZ,
        pre_auth_approved_at TIMESTAMPTZ,
        pre_auth_amount REAL DEFAULT 0,
        claim_id VARCHAR(50),
        claim_status VARCHAR(30) NOT NULL DEFAULT 'not_submitted',
        claim_amount REAL DEFAULT 0,
        claim_submitted_at TIMESTAMPTZ,
        claim_approved_at TIMESTAMPTZ,
        claim_paid_at TIMESTAMPTZ,
        claim_paid_amount REAL DEFAULT 0,
        diagnosis_codes JSONB,
        procedure_codes JSONB,
        documents JSONB,
        status_log JSONB,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS cghs_transactions (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES auth_branches(id),
        patient_id INTEGER NOT NULL REFERENCES patients(id),
        admission_id INTEGER REFERENCES ipd_admissions(id),
        scheme_id INTEGER REFERENCES government_schemes(id),
        cghs_card_number VARCHAR(30) NOT NULL,
        beneficiary_name VARCHAR(200),
        beneficiary_type VARCHAR(30),
        pay_level VARCHAR(10),
        ward_entitlement VARCHAR(30),
        verification_status VARCHAR(20) NOT NULL DEFAULT 'pending',
        verified_at TIMESTAMPTZ,
        treatment_type VARCHAR(50),
        cghs_rate_applied REAL DEFAULT 0,
        total_billed_amount REAL DEFAULT 0,
        cghs_payable_amount REAL DEFAULT 0,
        patient_payable_amount REAL DEFAULT 0,
        claim_form_number VARCHAR(50),
        claim_status VARCHAR(30) NOT NULL DEFAULT 'not_submitted',
        claim_submitted_at TIMESTAMPTZ,
        claim_approved_at TIMESTAMPTZ,
        claim_paid_at TIMESTAMPTZ,
        claim_paid_amount REAL DEFAULT 0,
        referral_required BOOLEAN NOT NULL DEFAULT false,
        referral_number VARCHAR(50),
        documents JSONB,
        status_log JSONB,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS echs_transactions (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES auth_branches(id),
        patient_id INTEGER NOT NULL REFERENCES patients(id),
        admission_id INTEGER REFERENCES ipd_admissions(id),
        scheme_id INTEGER REFERENCES government_schemes(id),
        echs_card_number VARCHAR(30) NOT NULL,
        beneficiary_name VARCHAR(200),
        dependent_relation VARCHAR(30),
        verification_status VARCHAR(20) NOT NULL DEFAULT 'pending',
        verified_at TIMESTAMPTZ,
        procedure_name VARCHAR(300),
        estimated_cost REAL DEFAULT 0,
        requires_zo_approval BOOLEAN NOT NULL DEFAULT false,
        zo_approval_status VARCHAR(30),
        zo_approval_date TIMESTAMPTZ,
        zo_approval_number VARCHAR(50),
        zo_remarks TEXT,
        claim_id VARCHAR(50),
        claim_status VARCHAR(30) NOT NULL DEFAULT 'not_submitted',
        claim_amount REAL DEFAULT 0,
        claim_submitted_at TIMESTAMPTZ,
        claim_approved_at TIMESTAMPTZ,
        claim_paid_at TIMESTAMPTZ,
        claim_paid_amount REAL DEFAULT 0,
        documents JSONB,
        status_log JSONB,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS state_scheme_transactions (
        id SERIAL PRIMARY KEY,
        branch_id INTEGER REFERENCES auth_branches(id),
        patient_id INTEGER NOT NULL REFERENCES patients(id),
        admission_id INTEGER REFERENCES ipd_admissions(id),
        scheme_id INTEGER NOT NULL REFERENCES government_schemes(id),
        scheme_name VARCHAR(200) NOT NULL,
        beneficiary_id VARCHAR(50) NOT NULL,
        beneficiary_name VARCHAR(200),
        verification_status VARCHAR(20) NOT NULL DEFAULT 'pending',
        verified_at TIMESTAMPTZ,
        package_code VARCHAR(30),
        package_name VARCHAR(300),
        package_amount REAL DEFAULT 0,
        pre_auth_id VARCHAR(50),
        pre_auth_status VARCHAR(30) NOT NULL DEFAULT 'not_submitted',
        pre_auth_submitted_at TIMESTAMPTZ,
        pre_auth_approved_at TIMESTAMPTZ,
        pre_auth_amount REAL DEFAULT 0,
        claim_id VARCHAR(50),
        claim_status VARCHAR(30) NOT NULL DEFAULT 'not_submitted',
        claim_amount REAL DEFAULT 0,
        claim_submitted_at TIMESTAMPTZ,
        claim_approved_at TIMESTAMPTZ,
        claim_paid_at TIMESTAMPTZ,
        claim_paid_amount REAL DEFAULT 0,
        documents JSONB,
        status_log JSONB,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await seedGovernmentSchemes();
    await ensurePreauthTables();
    await seedTpaModule();
    await ensureFleetTables();
    await seedFleetModule();
    res.json({ message: "Government scheme tables ensured and seed data loaded" });
  } catch (e: unknown) { handleError(res, e, "table setup"); }
});

router.get("/government-schemes/dashboard", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const branchClause = (alias: string) => {
      if (scope === null) return sql``;
      if (scope.length === 0) return sql`WHERE FALSE`;
      return sql`WHERE ${sql.raw(alias)}.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
    };
    const pmjay = await db.execute(sql`
      SELECT
        count(*) as total,
        count(*) FILTER (WHERE pre_auth_status = 'approved') as active_preauth,
        count(*) FILTER (WHERE claim_status = 'submitted') as pending_claims,
        count(*) FILTER (WHERE claim_status = 'approved') as approved_claims,
        count(*) FILTER (WHERE claim_status = 'paid') as paid_claims,
        COALESCE(SUM(claim_amount) FILTER (WHERE claim_status IN ('submitted','approved')), 0) as outstanding_amount,
        COALESCE(SUM(claim_paid_amount) FILTER (WHERE claim_status = 'paid'), 0) as paid_amount
      FROM pmjay_transactions pt ${branchClause("pt")}
    `);
    const cghs = await db.execute(sql`
      SELECT
        count(*) as total,
        count(*) FILTER (WHERE claim_status = 'submitted') as pending_claims,
        count(*) FILTER (WHERE claim_status = 'approved') as approved_claims,
        count(*) FILTER (WHERE claim_status = 'paid') as paid_claims,
        COALESCE(SUM(cghs_payable_amount) FILTER (WHERE claim_status IN ('submitted','approved')), 0) as outstanding_amount,
        COALESCE(SUM(claim_paid_amount) FILTER (WHERE claim_status = 'paid'), 0) as paid_amount
      FROM cghs_transactions ct ${branchClause("ct")}
    `);
    const echs = await db.execute(sql`
      SELECT
        count(*) as total,
        count(*) FILTER (WHERE claim_status = 'submitted') as pending_claims,
        count(*) FILTER (WHERE zo_approval_status = 'pending') as pending_zo_approval,
        count(*) FILTER (WHERE claim_status = 'approved') as approved_claims,
        count(*) FILTER (WHERE claim_status = 'paid') as paid_claims,
        COALESCE(SUM(claim_amount) FILTER (WHERE claim_status IN ('submitted','approved')), 0) as outstanding_amount,
        COALESCE(SUM(claim_paid_amount) FILTER (WHERE claim_status = 'paid'), 0) as paid_amount
      FROM echs_transactions et ${branchClause("et")}
    `);
    const stateSchemes = await db.execute(sql`
      SELECT
        count(*) as total,
        count(*) FILTER (WHERE claim_status = 'submitted') as pending_claims,
        count(*) FILTER (WHERE claim_status = 'approved') as approved_claims,
        count(*) FILTER (WHERE claim_status = 'paid') as paid_claims,
        COALESCE(SUM(claim_amount) FILTER (WHERE claim_status IN ('submitted','approved')), 0) as outstanding_amount,
        COALESCE(SUM(claim_paid_amount) FILTER (WHERE claim_status = 'paid'), 0) as paid_amount
      FROM state_scheme_transactions st ${branchClause("st")}
    `);
    const schemes = await db.execute(sql`
      SELECT id, scheme_code, scheme_name, scheme_type, is_active, COALESCE(api_status, 'disconnected') as api_status FROM government_schemes ORDER BY scheme_name
    `);
    res.json({
      pmjay: pmjay.rows[0] || {},
      cghs: cghs.rows[0] || {},
      echs: echs.rows[0] || {},
      stateSchemes: stateSchemes.rows[0] || {},
      schemes: schemes.rows,
    });
  } catch (e: unknown) { handleError(res, e, "dashboard"); }
});

router.get("/government-schemes/schemes", requireRbac("billing","billing_tpa",null,"view"), async (_req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`SELECT * FROM government_schemes ORDER BY scheme_name`);
    res.json(result.rows);
  } catch (e: unknown) { handleError(res, e, "list schemes"); }
});

router.post("/government-schemes/schemes", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.scheme_code || !b.scheme_name || !b.scheme_type) {
      return res.status(400).json({ error: "scheme_code, scheme_name, scheme_type required" });
    }
    const result = await db.execute(sql`
      INSERT INTO government_schemes (scheme_code, scheme_name, scheme_type, description, is_active,
        empanelment_id, empanelment_valid_upto, api_endpoint, api_status,
        portal_url, helpdesk_phone, helpdesk_email, nodal_officer, package_list_url, claim_portal_url, config)
      VALUES (${b.scheme_code}, ${b.scheme_name}, ${b.scheme_type}, ${b.description || null},
        ${b.is_active !== false}, ${b.empanelment_id || null}, ${b.empanelment_valid_upto || null},
        ${b.api_endpoint || null}, ${b.api_status || 'disconnected'},
        ${b.portal_url || null}, ${b.helpdesk_phone || null}, ${b.helpdesk_email || null},
        ${b.nodal_officer || null}, ${b.package_list_url || null}, ${b.claim_portal_url || null},
        ${JSON.stringify(b.config || {})})
      RETURNING *
    `);
    return res.json({ message: "Scheme created", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "create scheme"); }
});

router.patch("/government-schemes/schemes/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const s: SQL[] = [];
    const fields = ['scheme_name', 'description', 'empanelment_id', 'api_endpoint', 'api_status',
      'portal_url', 'helpdesk_phone', 'helpdesk_email', 'nodal_officer', 'package_list_url', 'claim_portal_url'];
    for (const k of fields) {
      if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`);
    }
    if (f.is_active !== undefined) s.push(sql`is_active = ${f.is_active}`);
    if (f.empanelment_valid_upto !== undefined) s.push(sql`empanelment_valid_upto = ${f.empanelment_valid_upto}`);
    if (f.config !== undefined) s.push(sql`config = ${JSON.stringify(f.config)}`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE government_schemes SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Scheme updated", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "update scheme"); }
});

router.delete("/government-schemes/schemes/:id", requireRbac("billing","billing_tpa",null,"void"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const result = await db.execute(sql`DELETE FROM government_schemes WHERE id = ${Number(id)} RETURNING id, scheme_name`);
    if (!result.rows[0]) return res.status(404).json({ error: "Scheme not found" });
    return res.json({ message: "Scheme deleted", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "delete scheme"); }
});

router.post("/government-schemes/pmjay/verify", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { pmjay_id, patient_id } = req.body;
    if (!pmjay_id || !patient_id) return res.status(400).json({ error: "pmjay_id and patient_id required" });

    const mockResponse = {
      verified: true,
      beneficiary_name: "Mock Beneficiary",
      family_id: "FAM" + pmjay_id.slice(-6),
      status: "active",
      eligible_packages: true,
      card_valid: true,
      message: "Beneficiary verified successfully (stub response - connect to PMJAY NHA API for live verification)"
    };
    return res.json(mockResponse);
  } catch (e: unknown) { return handleError(res, e, "PMJAY verify"); }
});

router.get("/government-schemes/pmjay/hbp-packages", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { search, specialty } = req.query;
    const parts = [sql`SELECT * FROM pmjay_hbp_packages WHERE 1=1`];
    if (search) parts.push(sql`AND (package_name ILIKE ${'%' + search + '%'} OR package_code ILIKE ${'%' + search + '%'})`);
    if (specialty) parts.push(sql`AND specialty ILIKE ${'%' + specialty + '%'}`);
    parts.push(sql`ORDER BY specialty, package_name LIMIT 100`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: unknown) { handleError(res, e, "HBP search"); }
});

router.post("/government-schemes/pmjay/pre-auth", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.patient_id || !b.pmjay_id) return res.status(400).json({ error: "patient_id and pmjay_id required" });
    if (!(await patientInScope(req, res, b.patient_id))) return;
    if (b.admission_id && !(await admissionInScope(req, res, b.admission_id))) return;
    const branchId = requireUserBranchId(req, res, b.branch_id);
    if (branchId === null) return;
    const log = [{ status: "created", timestamp: new Date().toISOString(), notes: "Transaction created" }];
    const result = await db.execute(sql`
      INSERT INTO pmjay_transactions (branch_id, patient_id, admission_id, scheme_id, pmjay_id, beneficiary_name, family_id,
        verification_status, hbp_package_code, hbp_package_name, hbp_specialty, package_amount,
        pre_auth_status, diagnosis_codes, procedure_codes, documents, status_log, notes)
      VALUES (${branchId}, ${b.patient_id}, ${b.admission_id || null}, ${b.scheme_id || null}, ${b.pmjay_id},
        ${b.beneficiary_name || null}, ${b.family_id || null}, ${b.verification_status || 'verified'},
        ${b.hbp_package_code || null}, ${b.hbp_package_name || null}, ${b.hbp_specialty || null},
        ${b.package_amount || 0}, 'submitted',
        ${JSON.stringify(b.diagnosis_codes || [])}, ${JSON.stringify(b.procedure_codes || [])},
        ${JSON.stringify(b.documents || [])}, ${JSON.stringify(log)}, ${b.notes || null})
      RETURNING *
    `);
    return res.json({ message: "PMJAY pre-auth submitted", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "PMJAY pre-auth"); }
});

router.get("/government-schemes/pmjay/transactions", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, search, patient_id } = req.query;
    const scope = resolveRequestBranchScope(req);
    const parts = [sql`
      SELECT pt.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn
      FROM pmjay_transactions pt
      LEFT JOIN patients p ON pt.patient_id = p.id
    `];
    const conds: SQL[] = [];
    if (scope !== null) {
      if (scope.length === 0) conds.push(sql`FALSE`);
      else conds.push(sql`pt.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`);
    }
    if (status && status !== "all") conds.push(sql`pt.claim_status = ${status}`);
    if (patient_id) conds.push(sql`pt.patient_id = ${Number(patient_id)}`);
    if (search) conds.push(sql`(pt.pmjay_id ILIKE ${'%' + search + '%'} OR p.first_name ILIKE ${'%' + search + '%'} OR p.last_name ILIKE ${'%' + search + '%'})`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY pt.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: unknown) { handleError(res, e, "PMJAY list"); }
});

router.patch("/government-schemes/pmjay/transactions/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const existing = await db.execute(sql`SELECT branch_id FROM pmjay_transactions WHERE id = ${Number(id)}`);
    if (!existing.rows[0]) return res.status(404).json({ error: "Transaction not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id)) return;
    const s: SQL[] = [];
    const fields = ['pre_auth_status', 'pre_auth_id', 'pre_auth_amount', 'claim_status', 'claim_id',
      'claim_amount', 'claim_paid_amount', 'notes', 'hbp_package_code', 'hbp_package_name', 'hbp_specialty', 'package_amount'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    if (f.claim_status === 'submitted') s.push(sql`claim_submitted_at = NOW()`);
    if (f.claim_status === 'approved') s.push(sql`claim_approved_at = NOW()`);
    if (f.claim_status === 'paid') s.push(sql`claim_paid_at = NOW()`);
    if (f.pre_auth_status === 'approved') s.push(sql`pre_auth_approved_at = NOW()`);
    if (f.diagnosis_codes !== undefined) s.push(sql`diagnosis_codes = ${JSON.stringify(f.diagnosis_codes)}`);
    if (f.procedure_codes !== undefined) s.push(sql`procedure_codes = ${JSON.stringify(f.procedure_codes)}`);
    if (f.documents !== undefined) s.push(sql`documents = ${JSON.stringify(f.documents)}`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE pmjay_transactions SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "PMJAY update"); }
});

router.post("/government-schemes/pmjay/claim-status-sync", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { transaction_id } = req.body;
    if (!transaction_id) return res.status(400).json({ error: "transaction_id required" });
    const txn = await db.execute(sql`SELECT * FROM pmjay_transactions WHERE id = ${Number(transaction_id)}`);
    if (!txn.rows[0]) return res.status(404).json({ error: "Transaction not found" });
    if (!assertBranchAllowed(req, res, (txn.rows[0] as any).branch_id)) return;

    const mockSync = {
      synced: true,
      portal_status: (txn.rows[0] as Record<string, unknown>).claim_status,
      last_sync: new Date().toISOString(),
      message: "Claim status synced (stub response - connect to PMJAY NHA portal for live sync)"
    };
    return res.json(mockSync);
  } catch (e: unknown) { return handleError(res, e, "PMJAY claim sync"); }
});

router.post("/government-schemes/cghs/validate", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { cghs_card_number, patient_id } = req.body;
    if (!cghs_card_number || !patient_id) return res.status(400).json({ error: "cghs_card_number and patient_id required" });

    const mockResponse = {
      valid: true,
      beneficiary_name: "Mock CGHS Beneficiary",
      beneficiary_type: "serving",
      card_valid: true,
      message: "CGHS card validated (stub response - connect to CGHS portal for live validation)"
    };
    return res.json(mockResponse);
  } catch (e: unknown) { return handleError(res, e, "CGHS validate"); }
});

router.post("/government-schemes/cghs/ward-entitlement", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { pay_level } = req.body;
    if (!pay_level) return res.status(400).json({ error: "pay_level required" });
    const level = String(pay_level);

    const result = await db.execute(sql`
      SELECT ward_type as ward, room_rent_limit FROM cghs_ward_entitlements WHERE pay_level = ${level}
    `);

    if (result.rows.length > 0) {
      const row = result.rows[0] as Record<string, unknown>;
      return res.json({ pay_level: level, ward: row.ward, room_rent_limit: row.room_rent_limit });
    } else {
      return res.json({ pay_level: level, ward: "general", room_rent_limit: 1000 });
    }
  } catch (e: unknown) { return handleError(res, e, "CGHS entitlement"); }
});

router.post("/government-schemes/cghs/transactions", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.patient_id || !b.cghs_card_number) return res.status(400).json({ error: "patient_id and cghs_card_number required" });
    if (!(await patientInScope(req, res, b.patient_id))) return;
    if (b.admission_id && !(await admissionInScope(req, res, b.admission_id))) return;
    const branchId = requireUserBranchId(req, res, b.branch_id);
    if (branchId === null) return;
    const log = [{ status: "created", timestamp: new Date().toISOString(), notes: "CGHS transaction created" }];
    const claimFormNumber = `CGHS/${new Date().getFullYear()}/${String(Date.now()).slice(-6)}`;
    const result = await db.execute(sql`
      INSERT INTO cghs_transactions (branch_id, patient_id, admission_id, scheme_id, cghs_card_number, beneficiary_name,
        beneficiary_type, pay_level, ward_entitlement, verification_status, treatment_type,
        cghs_rate_applied, total_billed_amount, cghs_payable_amount, patient_payable_amount,
        claim_form_number, referral_required, referral_number, documents, status_log, notes)
      VALUES (${branchId}, ${b.patient_id}, ${b.admission_id || null}, ${b.scheme_id || null}, ${b.cghs_card_number},
        ${b.beneficiary_name || null}, ${b.beneficiary_type || null}, ${b.pay_level || null},
        ${b.ward_entitlement || null}, ${b.verification_status || 'verified'}, ${b.treatment_type || null},
        ${b.cghs_rate_applied || 0}, ${b.total_billed_amount || 0}, ${b.cghs_payable_amount || 0},
        ${b.patient_payable_amount || 0}, ${claimFormNumber},
        ${b.referral_required || false}, ${b.referral_number || null},
        ${JSON.stringify(b.documents || [])}, ${JSON.stringify(log)}, ${b.notes || null})
      RETURNING *
    `);
    return res.json({ message: "CGHS transaction created", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "CGHS create"); }
});

router.get("/government-schemes/cghs/transactions", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, search } = req.query;
    const scope = resolveRequestBranchScope(req);
    const parts = [sql`
      SELECT ct.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn
      FROM cghs_transactions ct LEFT JOIN patients p ON ct.patient_id = p.id
    `];
    const conds: SQL[] = [];
    if (scope !== null) {
      if (scope.length === 0) conds.push(sql`FALSE`);
      else conds.push(sql`ct.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`);
    }
    if (status && status !== "all") conds.push(sql`ct.claim_status = ${status}`);
    if (search) conds.push(sql`(ct.cghs_card_number ILIKE ${'%' + search + '%'} OR p.first_name ILIKE ${'%' + search + '%'})`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY ct.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: unknown) { handleError(res, e, "CGHS list"); }
});

router.patch("/government-schemes/cghs/transactions/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const existing = await db.execute(sql`SELECT branch_id FROM cghs_transactions WHERE id = ${Number(id)}`);
    if (!existing.rows[0]) return res.status(404).json({ error: "Transaction not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id)) return;
    const s: SQL[] = [];
    const fields = ['claim_status', 'claim_paid_amount', 'cghs_payable_amount', 'patient_payable_amount',
      'total_billed_amount', 'cghs_rate_applied', 'notes', 'treatment_type'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    if (f.claim_status === 'submitted') s.push(sql`claim_submitted_at = NOW()`);
    if (f.claim_status === 'approved') s.push(sql`claim_approved_at = NOW()`);
    if (f.claim_status === 'paid') s.push(sql`claim_paid_at = NOW()`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE cghs_transactions SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "CGHS update"); }
});

router.post("/government-schemes/echs/verify", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { echs_card_number, patient_id } = req.body;
    if (!echs_card_number || !patient_id) return res.status(400).json({ error: "echs_card_number and patient_id required" });

    const mockResponse = {
      valid: true,
      beneficiary_name: "Mock ECHS Beneficiary",
      dependent_relation: "self",
      card_valid: true,
      message: "ECHS card verified (stub response - connect to ECHS portal for live verification)"
    };
    return res.json(mockResponse);
  } catch (e: unknown) { return handleError(res, e, "ECHS verify"); }
});

router.post("/government-schemes/echs/transactions", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.patient_id || !b.echs_card_number) return res.status(400).json({ error: "patient_id and echs_card_number required" });
    if (!(await patientInScope(req, res, b.patient_id))) return;
    if (b.admission_id && !(await admissionInScope(req, res, b.admission_id))) return;
    const branchId = requireUserBranchId(req, res, b.branch_id);
    if (branchId === null) return;
    const requiresZo = (b.estimated_cost || 0) > 50000;
    const log = [{ status: "created", timestamp: new Date().toISOString(), notes: "ECHS transaction created" }];
    const result = await db.execute(sql`
      INSERT INTO echs_transactions (branch_id, patient_id, admission_id, scheme_id, echs_card_number, beneficiary_name,
        dependent_relation, verification_status, procedure_name, estimated_cost,
        requires_zo_approval, zo_approval_status, claim_amount, documents, status_log, notes)
      VALUES (${branchId}, ${b.patient_id}, ${b.admission_id || null}, ${b.scheme_id || null}, ${b.echs_card_number},
        ${b.beneficiary_name || null}, ${b.dependent_relation || null}, ${b.verification_status || 'verified'},
        ${b.procedure_name || null}, ${b.estimated_cost || 0},
        ${requiresZo}, ${requiresZo ? 'pending' : null}, ${b.claim_amount || b.estimated_cost || 0},
        ${JSON.stringify(b.documents || [])}, ${JSON.stringify(log)}, ${b.notes || null})
      RETURNING *
    `);
    return res.json({
      message: "ECHS transaction created",
      data: result.rows[0],
      zo_approval_required: requiresZo,
      zo_message: requiresZo ? "Procedure cost exceeds ₹50,000 — Zone Office approval required" : null
    });
  } catch (e: unknown) { return handleError(res, e, "ECHS create"); }
});

router.get("/government-schemes/echs/transactions", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, search } = req.query;
    const scope = resolveRequestBranchScope(req);
    const parts = [sql`
      SELECT et.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn
      FROM echs_transactions et LEFT JOIN patients p ON et.patient_id = p.id
    `];
    const conds: SQL[] = [];
    if (scope !== null) {
      if (scope.length === 0) conds.push(sql`FALSE`);
      else conds.push(sql`et.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`);
    }
    if (status && status !== "all") conds.push(sql`et.claim_status = ${status}`);
    if (search) conds.push(sql`(et.echs_card_number ILIKE ${'%' + search + '%'} OR p.first_name ILIKE ${'%' + search + '%'})`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY et.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: unknown) { handleError(res, e, "ECHS list"); }
});

router.patch("/government-schemes/echs/transactions/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const existing = await db.execute(sql`SELECT branch_id FROM echs_transactions WHERE id = ${Number(id)}`);
    if (!existing.rows[0]) return res.status(404).json({ error: "Transaction not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id)) return;
    const s: SQL[] = [];
    const fields = ['claim_status', 'claim_amount', 'claim_paid_amount', 'zo_approval_status',
      'zo_approval_number', 'zo_remarks', 'notes', 'procedure_name', 'estimated_cost'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    if (f.zo_approval_status === 'approved') s.push(sql`zo_approval_date = NOW()`);
    if (f.claim_status === 'submitted') s.push(sql`claim_submitted_at = NOW()`);
    if (f.claim_status === 'approved') s.push(sql`claim_approved_at = NOW()`);
    if (f.claim_status === 'paid') s.push(sql`claim_paid_at = NOW()`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE echs_transactions SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "ECHS update"); }
});

router.post("/government-schemes/state/verify", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { beneficiary_id, patient_id, scheme_id } = req.body;
    if (!beneficiary_id || !patient_id) return res.status(400).json({ error: "beneficiary_id and patient_id required" });

    const scheme = scheme_id
      ? await db.execute(sql`SELECT scheme_name FROM government_schemes WHERE id = ${scheme_id}`)
      : null;
    const schemeName = scheme?.rows?.[0] ? (scheme.rows[0] as Record<string, string>).scheme_name : "State Scheme";

    const mockResponse = {
      verified: true,
      beneficiary_id,
      beneficiary_name: "Mock State Scheme Beneficiary",
      scheme_name: schemeName,
      family_id: "SFAM" + beneficiary_id.slice(-6),
      status: "active",
      eligible: true,
      message: `Beneficiary verified for ${schemeName} (stub response - connect to state portal for live verification)`
    };
    return res.json(mockResponse);
  } catch (e: unknown) { return handleError(res, e, "state scheme verify"); }
});

router.get("/government-schemes/state/packages", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { scheme_id, search } = req.query;

    const statePackages = [
      { code: "SP-CAR-001", name: "Cardiac Surgery Package", specialty: "Cardiology", amount: 150000 },
      { code: "SP-ORT-001", name: "Joint Replacement Package", specialty: "Orthopedics", amount: 90000 },
      { code: "SP-ONC-001", name: "Cancer Treatment Package", specialty: "Oncology", amount: 200000 },
      { code: "SP-NEU-001", name: "Brain Surgery Package", specialty: "Neurosurgery", amount: 180000 },
      { code: "SP-URO-001", name: "Kidney Transplant Package", specialty: "Urology", amount: 250000 },
      { code: "SP-GYN-001", name: "Maternity Package (LSCS)", specialty: "Obstetrics", amount: 20000 },
      { code: "SP-GYN-002", name: "Maternity Package (Normal)", specialty: "Obstetrics", amount: 10000 },
      { code: "SP-OPH-001", name: "Cataract Surgery Package", specialty: "Ophthalmology", amount: 15000 },
      { code: "SP-ENT-001", name: "Cochlear Implant Package", specialty: "ENT", amount: 500000 },
      { code: "SP-GEN-001", name: "General Surgery Package", specialty: "General Surgery", amount: 30000 },
      { code: "SP-PED-001", name: "Pediatric Surgery Package", specialty: "Pediatrics", amount: 50000 },
      { code: "SP-PUL-001", name: "Thoracic Surgery Package", specialty: "Pulmonology", amount: 70000 },
    ];

    let filtered = statePackages;
    if (search) {
      const searchStr = String(search).toLowerCase();
      filtered = statePackages.filter(p =>
        p.name.toLowerCase().includes(searchStr) ||
        p.code.toLowerCase().includes(searchStr) ||
        p.specialty.toLowerCase().includes(searchStr)
      );
    }

    res.json(filtered);
  } catch (e: unknown) { handleError(res, e, "state packages"); }
});

router.post("/government-schemes/state/transactions", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.patient_id || !b.scheme_id || !b.beneficiary_id) {
      return res.status(400).json({ error: "patient_id, scheme_id, beneficiary_id required" });
    }
    if (!(await patientInScope(req, res, b.patient_id))) return;
    if (b.admission_id && !(await admissionInScope(req, res, b.admission_id))) return;
    const branchId = requireUserBranchId(req, res, b.branch_id);
    if (branchId === null) return;
    const scheme = await db.execute(sql`SELECT scheme_name FROM government_schemes WHERE id = ${b.scheme_id}`);
    const schemeName = (scheme.rows[0] as Record<string, string>)?.scheme_name || "State Scheme";
    const log = [{ status: "created", timestamp: new Date().toISOString(), notes: "State scheme transaction created" }];
    const result = await db.execute(sql`
      INSERT INTO state_scheme_transactions (branch_id, patient_id, admission_id, scheme_id, scheme_name, beneficiary_id,
        beneficiary_name, verification_status, package_code, package_name, package_amount,
        pre_auth_status, claim_amount, documents, status_log, notes)
      VALUES (${branchId}, ${b.patient_id}, ${b.admission_id || null}, ${b.scheme_id}, ${schemeName}, ${b.beneficiary_id},
        ${b.beneficiary_name || null}, ${b.verification_status || 'verified'},
        ${b.package_code || null}, ${b.package_name || null}, ${b.package_amount || 0},
        ${b.pre_auth_status || 'not_submitted'}, ${b.claim_amount || b.package_amount || 0},
        ${JSON.stringify(b.documents || [])}, ${JSON.stringify(log)}, ${b.notes || null})
      RETURNING *
    `);
    return res.json({ message: "State scheme transaction created", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "state scheme create"); }
});

router.get("/government-schemes/state/transactions", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { status, search, scheme_id } = req.query;
    const scope = resolveRequestBranchScope(req);
    const parts = [sql`
      SELECT st.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn
      FROM state_scheme_transactions st LEFT JOIN patients p ON st.patient_id = p.id
    `];
    const conds: SQL[] = [];
    if (scope !== null) {
      if (scope.length === 0) conds.push(sql`FALSE`);
      else conds.push(sql`st.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`);
    }
    if (status && status !== "all") conds.push(sql`st.claim_status = ${status}`);
    if (scheme_id) conds.push(sql`st.scheme_id = ${Number(scheme_id)}`);
    if (search) conds.push(sql`(st.beneficiary_id ILIKE ${'%' + search + '%'} OR p.first_name ILIKE ${'%' + search + '%'})`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY st.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: unknown) { handleError(res, e, "state scheme list"); }
});

router.patch("/government-schemes/state/transactions/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const existing = await db.execute(sql`SELECT branch_id FROM state_scheme_transactions WHERE id = ${Number(id)}`);
    if (!existing.rows[0]) return res.status(404).json({ error: "Transaction not found" });
    if (!assertBranchAllowed(req, res, (existing.rows[0] as any).branch_id)) return;
    const s: SQL[] = [];
    const fields = ['pre_auth_status', 'pre_auth_id', 'pre_auth_amount', 'claim_status', 'claim_id',
      'claim_amount', 'claim_paid_amount', 'notes', 'package_code', 'package_name', 'package_amount'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    if (f.claim_status === 'submitted') s.push(sql`claim_submitted_at = NOW()`);
    if (f.claim_status === 'approved') s.push(sql`claim_approved_at = NOW()`);
    if (f.claim_status === 'paid') s.push(sql`claim_paid_at = NOW()`);
    if (f.pre_auth_status === 'approved') s.push(sql`pre_auth_approved_at = NOW()`);
    if (f.pre_auth_status === 'submitted') s.push(sql`pre_auth_submitted_at = NOW()`);
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE state_scheme_transactions SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    return res.json({ message: "Updated", data: result.rows[0] });
  } catch (e: unknown) { return handleError(res, e, "state scheme update"); }
});

router.post("/government-schemes/esi/verify", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { esi_number, patient_id } = req.body;
    if (!esi_number || !patient_id) return res.status(400).json({ error: "esi_number and patient_id required" });

    const mockResponse = {
      valid: true,
      beneficiary_name: "Mock ESI Beneficiary",
      employer: "Mock Employer Pvt Ltd",
      dispensary: "ESI Dispensary No. 23",
      ip_number: esi_number,
      status: "active",
      contribution_valid: true,
      message: "ESI beneficiary verified (stub response - connect to ESIC portal for live verification)"
    };
    return res.json(mockResponse);
  } catch (e: unknown) { return handleError(res, e, "ESI verify"); }
});

router.post("/government-schemes/esi/referral", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { esi_number, patient_id, referring_dispensary, referred_hospital, diagnosis, treatment_required } = req.body;
    if (!esi_number || !patient_id) return res.status(400).json({ error: "esi_number and patient_id required" });

    const referralNumber = `ESI/REF/${new Date().getFullYear()}/${String(Date.now()).slice(-6)}`;
    const mockResponse = {
      referral_number: referralNumber,
      esi_number,
      patient_id,
      referring_dispensary: referring_dispensary || "ESI Dispensary",
      referred_hospital: referred_hospital || "Hospital",
      diagnosis: diagnosis || "",
      treatment_required: treatment_required || "",
      status: "approved",
      valid_until: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      message: "ESI referral generated (stub response - connect to ESIC portal for live referral)"
    };
    return res.json(mockResponse);
  } catch (e: unknown) { return handleError(res, e, "ESI referral"); }
});

router.post("/government-schemes/esi/claim", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { esi_number, patient_id, referral_number, treatment_details, claim_amount } = req.body;
    if (!esi_number || !patient_id) return res.status(400).json({ error: "esi_number and patient_id required" });

    const claimId = `ESI/CLM/${new Date().getFullYear()}/${String(Date.now()).slice(-6)}`;
    const mockResponse = {
      claim_id: claimId,
      esi_number,
      patient_id,
      referral_number: referral_number || null,
      treatment_details: treatment_details || "",
      claim_amount: claim_amount || 0,
      status: "submitted",
      submitted_at: new Date().toISOString(),
      message: "ESI claim submitted (stub response - connect to ESIC portal for live claim submission)"
    };
    return res.json(mockResponse);
  } catch (e: unknown) { return handleError(res, e, "ESI claim"); }
});

router.get("/government-schemes/claim-tracker", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { scheme_type } = req.query;
    const showAll = !scheme_type || scheme_type === "all";
    const scope = resolveRequestBranchScope(req);
    const branchFilter = (alias: string) => {
      if (scope === null) return sql``;
      if (scope.length === 0) return sql`AND FALSE`;
      return sql`AND ${sql.raw(alias)}.branch_id = ANY(ARRAY[${sql.join(scope.map(id => sql`${id}`), sql`, `)}]::int[])`;
    };
    interface ClaimEntry { id: number; scheme: string; beneficiary_id: string; description: string; status: string; amount: number; paid_amount: number; submitted_at: string | null; approved_at: string | null; paid_at: string | null; patient_name: string }
    const claims: ClaimEntry[] = [];

    if (showAll || scheme_type === "pmjay") {
      const pmjay = await db.execute(sql`
        SELECT pt.id, 'PMJAY' as scheme, pt.pmjay_id as beneficiary_id, pt.hbp_package_name as description,
          pt.claim_status as status, pt.claim_amount as amount, pt.claim_paid_amount as paid_amount,
          pt.claim_submitted_at as submitted_at, pt.claim_approved_at as approved_at, pt.claim_paid_at as paid_at,
          p.first_name || ' ' || p.last_name as patient_name
        FROM pmjay_transactions pt LEFT JOIN patients p ON pt.patient_id = p.id
        WHERE pt.claim_status != 'not_submitted' ${branchFilter("pt")}
        ORDER BY pt.created_at DESC
      `);
      claims.push(...(pmjay.rows as unknown as ClaimEntry[]));
    }
    if (showAll || scheme_type === "cghs") {
      const cghs = await db.execute(sql`
        SELECT ct.id, 'CGHS' as scheme, ct.cghs_card_number as beneficiary_id, ct.treatment_type as description,
          ct.claim_status as status, ct.cghs_payable_amount as amount, ct.claim_paid_amount as paid_amount,
          ct.claim_submitted_at as submitted_at, ct.claim_approved_at as approved_at, ct.claim_paid_at as paid_at,
          p.first_name || ' ' || p.last_name as patient_name
        FROM cghs_transactions ct LEFT JOIN patients p ON ct.patient_id = p.id
        WHERE ct.claim_status != 'not_submitted' ${branchFilter("ct")}
        ORDER BY ct.created_at DESC
      `);
      claims.push(...(cghs.rows as unknown as ClaimEntry[]));
    }
    if (showAll || scheme_type === "echs") {
      const echs = await db.execute(sql`
        SELECT et.id, 'ECHS' as scheme, et.echs_card_number as beneficiary_id, et.procedure_name as description,
          et.claim_status as status, et.claim_amount as amount, et.claim_paid_amount as paid_amount,
          et.claim_submitted_at as submitted_at, et.claim_approved_at as approved_at, et.claim_paid_at as paid_at,
          p.first_name || ' ' || p.last_name as patient_name
        FROM echs_transactions et LEFT JOIN patients p ON et.patient_id = p.id
        WHERE et.claim_status != 'not_submitted' ${branchFilter("et")}
        ORDER BY et.created_at DESC
      `);
      claims.push(...(echs.rows as unknown as ClaimEntry[]));
    }
    if (showAll || scheme_type === "state") {
      const state = await db.execute(sql`
        SELECT st.id, st.scheme_name as scheme, st.beneficiary_id, st.package_name as description,
          st.claim_status as status, st.claim_amount as amount, st.claim_paid_amount as paid_amount,
          st.claim_submitted_at as submitted_at, st.claim_approved_at as approved_at, st.claim_paid_at as paid_at,
          p.first_name || ' ' || p.last_name as patient_name
        FROM state_scheme_transactions st LEFT JOIN patients p ON st.patient_id = p.id
        WHERE st.claim_status != 'not_submitted' ${branchFilter("st")}
        ORDER BY st.created_at DESC
      `);
      claims.push(...(state.rows as unknown as ClaimEntry[]));
    }
    res.json(claims);
  } catch (e: unknown) { handleError(res, e, "claim tracker"); }
});

export default router;
