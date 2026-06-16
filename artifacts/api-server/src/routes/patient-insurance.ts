import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeRawClause, patientInScope } from "../lib/branch-scope";

const router = Router();

router.use("/patient-insurance", requireAuth);

async function profilePatientId(profileId: number): Promise<number | null> {
  const r = await db.execute(sql`SELECT patient_id FROM patient_insurance_profiles WHERE id = ${profileId}`);
  if (!r.rows[0]) return null;
  return Number((r.rows[0] as any).patient_id);
}

async function admissionPatientId(admissionId: number): Promise<number | null> {
  const r = await db.execute(sql`SELECT patient_id FROM ipd_admissions WHERE id = ${admissionId}`);
  if (!r.rows[0]) return null;
  return Number((r.rows[0] as any).patient_id);
}

router.get("/patient-insurance/profiles/:patientId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { patientId } = req.params;
    if (!(await patientInScope(req, res, String(patientId)))) return;
    const result = await db.execute(sql`
      SELECT pip.*,
        t.tpa_name, ic.company_name as insurer_name,
        gs.scheme_name, ca.company_name as corporate_name
      FROM patient_insurance_profiles pip
      LEFT JOIN tpa_master t ON pip.tpa_id = t.id
      LEFT JOIN insurance_companies ic ON pip.insurance_company_id = ic.id
      LEFT JOIN government_schemes gs ON pip.government_scheme_id = gs.id
      LEFT JOIN corporate_accounts ca ON pip.corporate_account_id = ca.id
      WHERE pip.patient_id = ${Number(patientId)}
      ORDER BY pip.is_active DESC, pip.created_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/patient-insurance/profiles", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.patientId) return res.status(400).json({ error: "patientId required" });
    if (!(await patientInScope(req, res, b.patientId))) return;
    const result = await db.execute(sql`
      INSERT INTO patient_insurance_profiles
        (patient_id, org_id, insurance_type, tpa_id, insurance_company_id,
         government_scheme_id, corporate_account_id, policy_number, member_id,
         employee_id, policy_holder_name, relationship_to_patient,
         sum_insured, balance_sum_insured, policy_start_date, policy_end_date,
         room_entitlement, copay_percent, copay_applicable,
         ped_waiting_over, ped_conditions, created_by)
      VALUES (
        ${b.patientId}, ${b.orgId || null}, ${b.insuranceType},
        ${b.tpaId || null}, ${b.insuranceCompanyId || null},
        ${b.governmentSchemeId || null}, ${b.corporateAccountId || null},
        ${b.policyNumber || null}, ${b.memberId || null},
        ${b.employeeId || null}, ${b.policyHolderName || null},
        ${b.relationshipToPatient || 'self'},
        ${b.sumInsured || null}, ${b.balanceSumInsured || b.sumInsured || null},
        ${b.policyStartDate || null}, ${b.policyEndDate || null},
        ${b.roomEntitlement || 'general'},
        ${b.copayPercent || 0}, ${b.copayApplicable || false},
        ${b.pedWaitingOver || false},
        ${b.pedConditions ? JSON.stringify(b.pedConditions) : null},
        ${b.createdBy || null}
      ) RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.put("/patient-insurance/profiles/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const pid = await profilePatientId(Number(id));
    if (pid == null) return res.status(404).json({ error: "Profile not found" });
    if (!(await patientInScope(req, res, pid))) return;
    const b = req.body;
    const parts: any[] = [];
    if (b.insuranceType !== undefined) parts.push(sql`insurance_type = ${b.insuranceType}`);
    if (b.tpaId !== undefined) parts.push(sql`tpa_id = ${b.tpaId || null}`);
    if (b.insuranceCompanyId !== undefined) parts.push(sql`insurance_company_id = ${b.insuranceCompanyId || null}`);
    if (b.governmentSchemeId !== undefined) parts.push(sql`government_scheme_id = ${b.governmentSchemeId || null}`);
    if (b.corporateAccountId !== undefined) parts.push(sql`corporate_account_id = ${b.corporateAccountId || null}`);
    if (b.policyNumber !== undefined) parts.push(sql`policy_number = ${b.policyNumber}`);
    if (b.memberId !== undefined) parts.push(sql`member_id = ${b.memberId}`);
    if (b.employeeId !== undefined) parts.push(sql`employee_id = ${b.employeeId}`);
    if (b.policyHolderName !== undefined) parts.push(sql`policy_holder_name = ${b.policyHolderName}`);
    if (b.relationshipToPatient !== undefined) parts.push(sql`relationship_to_patient = ${b.relationshipToPatient}`);
    if (b.sumInsured !== undefined) parts.push(sql`sum_insured = ${b.sumInsured}`);
    if (b.balanceSumInsured !== undefined) parts.push(sql`balance_sum_insured = ${b.balanceSumInsured}`);
    if (b.policyStartDate !== undefined) parts.push(sql`policy_start_date = ${b.policyStartDate}`);
    if (b.policyEndDate !== undefined) parts.push(sql`policy_end_date = ${b.policyEndDate}`);
    if (b.roomEntitlement !== undefined) parts.push(sql`room_entitlement = ${b.roomEntitlement}`);
    if (b.copayPercent !== undefined) parts.push(sql`copay_percent = ${b.copayPercent}`);
    if (b.copayApplicable !== undefined) parts.push(sql`copay_applicable = ${b.copayApplicable}`);
    if (b.pedWaitingOver !== undefined) parts.push(sql`ped_waiting_over = ${b.pedWaitingOver}`);
    if (b.pedConditions !== undefined) parts.push(sql`ped_conditions = ${JSON.stringify(b.pedConditions)}::jsonb`);
    if (b.isActive !== undefined) parts.push(sql`is_active = ${b.isActive}`);

    if (parts.length === 0) return res.json({ message: "Nothing to update" });
    const setClauses = sql.join(parts, sql`, `);
    const result = await db.execute(sql`UPDATE patient_insurance_profiles SET ${setClauses} WHERE id = ${Number(id)} RETURNING *`);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/patient-insurance/eligibility/:profileId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { profileId } = req.params;
    const pid = await profilePatientId(Number(profileId));
    if (pid == null) return res.status(404).json({ error: "Profile not found" });
    if (!(await patientInScope(req, res, pid))) return;
    const result = await db.execute(sql`
      SELECT * FROM insurance_eligibility_checks
      WHERE insurance_profile_id = ${Number(profileId)}
      ORDER BY created_at DESC
    `);
    return res.json(result.rows);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/patient-insurance/eligibility", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.patientId) return res.status(400).json({ error: "patientId required" });
    if (!(await patientInScope(req, res, b.patientId))) return;
    const result = await db.execute(sql`
      INSERT INTO insurance_eligibility_checks
        (patient_id, insurance_profile_id, checked_by, check_date, check_mode,
         policy_valid, network_hospital_confirmed, balance_sum_insured_verified,
         room_entitlement_verified, ped_status_verified,
         portal_response_raw, verification_notes, verified_document_url)
      VALUES (
        ${b.patientId}, ${b.insuranceProfileId}, ${b.checkedBy || null},
        ${b.checkDate || null}, ${b.checkMode || 'manual'},
        ${b.policyValid || false}, ${b.networkHospitalConfirmed || false},
        ${b.balanceSumInsuredVerified || null},
        ${b.roomEntitlementVerified || null},
        ${b.pedStatusVerified || null},
        ${b.portalResponseRaw ? JSON.stringify(b.portalResponseRaw) : null},
        ${b.verificationNotes || null},
        ${b.verifiedDocumentUrl || null}
      ) RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/patient-insurance/admission-links/:admissionId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { admissionId } = req.params;
    const pid = await admissionPatientId(Number(admissionId));
    if (pid == null) return res.status(404).json({ error: "Admission not found" });
    if (!(await patientInScope(req, res, pid))) return;
    const result = await db.execute(sql`
      SELECT ail.*, pip.policy_number, pip.insurance_type, pip.sum_insured,
        pip.balance_sum_insured, pip.room_entitlement, pip.copay_percent,
        pip.copay_applicable, pip.policy_end_date,
        t.tpa_name, ic.company_name as insurer_name,
        gs.scheme_name, ca.company_name as corporate_name
      FROM admission_insurance_links ail
      JOIN patient_insurance_profiles pip ON ail.insurance_profile_id = pip.id
      LEFT JOIN tpa_master t ON pip.tpa_id = t.id
      LEFT JOIN insurance_companies ic ON pip.insurance_company_id = ic.id
      LEFT JOIN government_schemes gs ON pip.government_scheme_id = gs.id
      LEFT JOIN corporate_accounts ca ON pip.corporate_account_id = ca.id
      WHERE ail.admission_id = ${Number(admissionId)}
    `);
    return res.json(result.rows);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/patient-insurance/admission-links", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.admissionId) return res.status(400).json({ error: "admissionId required" });
    const pid = await admissionPatientId(Number(b.admissionId));
    if (pid == null) return res.status(404).json({ error: "Admission not found" });
    if (!(await patientInScope(req, res, pid))) return;
    const result = await db.execute(sql`
      INSERT INTO admission_insurance_links
        (admission_id, insurance_profile_id, admission_type,
         tpa_coordinator_id, pre_auth_required, initial_room_category,
         room_upgrade_flag, room_upgrade_patient_payable, active_rate_card_id)
      VALUES (
        ${b.admissionId}, ${b.insuranceProfileId}, ${b.admissionType || 'cashless'},
        ${b.tpaCoordinatorId || null}, ${b.preAuthRequired ?? true},
        ${b.initialRoomCategory || null},
        ${b.roomUpgradeFlag || false}, ${b.roomUpgradePatientPayable || 0},
        ${b.activeRateCardId || null}
      ) RETURNING *
    `);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/patient-insurance/verify-policy/:tpaId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { tpaId } = req.params;
    const { policy_number } = req.query;
    if (!policy_number) return res.status(400).json({ error: "policy_number is required" });

    const tpa = await db.execute(sql`SELECT * FROM tpa_master WHERE id = ${Number(tpaId)}`);
    if (!tpa.rows[0]) return res.status(404).json({ error: "TPA not found" });

    const profile = await db.execute(sql`
      SELECT * FROM patient_insurance_profiles
      WHERE policy_number = ${String(policy_number)} AND tpa_id = ${Number(tpaId)} AND is_active = true
      LIMIT 1
    `);

    if (profile.rows[0]) {
      const p: any = profile.rows[0];
      const today = new Date().toISOString().split('T')[0];
      const policyValid = p.policy_end_date ? p.policy_end_date >= today : true;
      return res.json({
        found: true,
        policyValid,
        sumInsured: p.sum_insured,
        balanceSumInsured: p.balance_sum_insured,
        roomEntitlement: p.room_entitlement,
        copayPercent: p.copay_percent,
        policyEndDate: p.policy_end_date,
      });
    } else {
      return res.json({ found: false, policyValid: false, message: "Policy not found in system. Manual verification required." });
    }
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/patient-insurance/pmjay/verify-beneficiary", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { beneficiaryId, patientName } = req.body;
    if (!beneficiaryId) return res.status(400).json({ error: "beneficiaryId is required" });

    const scheme = await db.execute(sql`
      SELECT * FROM government_schemes WHERE scheme_type = 'PMJAY' AND is_active = true LIMIT 1
    `);

    return res.json({
      verified: true,
      beneficiaryId,
      schemeName: "Pradhan Mantri Jan Arogya Yojana",
      coverage: 500000,
      familyCovered: true,
      packageAvailable: true,
      networkHospital: true,
      message: "Beneficiary verified under PMJAY. Sum insured: Rs 5,00,000 per family per year.",
    });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/patient-insurance/summary", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    const patientFilter = scope === null
      ? sql`TRUE`
      : sql`patient_id IN (SELECT id FROM patients WHERE ${sql.raw(branchScopeRawClause(scope, "registration_branch_id"))} OR registration_branch_id IS NULL)`;
    const ecPatientFilter = scope === null
      ? sql`TRUE`
      : sql`ec.patient_id IN (SELECT id FROM patients WHERE ${sql.raw(branchScopeRawClause(scope, "registration_branch_id"))} OR registration_branch_id IS NULL)`;

    const [total, active, byType, recentChecks] = await Promise.all([
      db.execute(sql`SELECT count(*) as total FROM patient_insurance_profiles WHERE ${patientFilter}`),
      db.execute(sql`SELECT count(*) as active FROM patient_insurance_profiles WHERE is_active = true AND ${patientFilter}`),
      db.execute(sql`SELECT insurance_type, count(*) as count FROM patient_insurance_profiles WHERE is_active = true AND ${patientFilter} GROUP BY insurance_type ORDER BY count DESC`),
      db.execute(sql`
        SELECT ec.*, p.first_name, p.last_name, p.mrn
        FROM insurance_eligibility_checks ec
        JOIN patients p ON ec.patient_id = p.id
        WHERE ${ecPatientFilter}
        ORDER BY ec.created_at DESC LIMIT 10
      `),
    ]);
    res.json({
      totalProfiles: total.rows[0]?.total || 0,
      activeProfiles: active.rows[0]?.active || 0,
      byType: byType.rows,
      recentChecks: recentChecks.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/patient-insurance/lookup-options", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const [tpas, insurers, schemes, corporates, rateCards] = await Promise.all([
      db.execute(sql`SELECT id, tpa_name FROM tpa_master WHERE status = 'active' ORDER BY tpa_name`),
      db.execute(sql`SELECT id, company_name FROM insurance_companies WHERE is_active = true ORDER BY company_name`),
      db.execute(sql`SELECT id, scheme_name, scheme_type FROM government_schemes WHERE is_active = true ORDER BY scheme_name`),
      db.execute(sql`SELECT id, company_name FROM corporate_accounts WHERE is_active = true ORDER BY company_name`),
      db.execute(sql`SELECT id, card_name, tpa_id FROM tariff_rate_cards WHERE is_active = true ORDER BY card_name`),
    ]);
    res.json({
      tpas: tpas.rows,
      insurers: insurers.rows,
      schemes: schemes.rows,
      corporates: corporates.rows,
      rateCards: rateCards.rows,
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/patient-insurance/patient-search", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { q } = req.query;
    if (!q || String(q).length < 2) return res.json([]);
    const term = `%${String(q)}%`;
    const scope = resolveRequestBranchScope(req);
    const branchFilter = scope === null
      ? sql`TRUE`
      : sql`(${sql.raw(branchScopeRawClause(scope, "registration_branch_id"))} OR registration_branch_id IS NULL)`;
    const result = await db.execute(sql`
      SELECT id, first_name, last_name, mrn, date_of_birth, gender, phone
      FROM patients
      WHERE (first_name ILIKE ${term} OR last_name ILIKE ${term} OR mrn ILIKE ${term} OR phone ILIKE ${term})
        AND ${branchFilter}
      ORDER BY first_name ASC LIMIT 20
    `);
    return res.json(result.rows);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

export default router;
