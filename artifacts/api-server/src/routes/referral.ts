import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { branchFilterRaw, resolveRequestBranchScope, isBranchAllowed, branchScopeRawClause } from "../lib/branch-scope";
import { assertBranchAllowed } from "../middleware/require-permission";
import { pool } from "@workspace/db";

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

const router = Router();

function getUser(req: Request) {
  const u = (req as any).user || {};
  if (!u.orgId) u.orgId = u.org_id ?? 0;
  if (!u.branchId) u.branchId = u.branch_id ?? null;
  (req as any).user = u;
  return u;
}

/**
 * Resolve the effective branch_id to write into a new referral record.
 * - org_admin / super_admin (scope === null): may pass body.branch_id; else fall back to JWT branchId.
 * - scoped users: must use one of the allowed branches; body branch_id (if any) must be in scope.
 * Returns null if no branch can be safely resolved (caller should 403).
 */
function resolveWriteBranch(req: Request, bodyBranchId?: number | null): number | null {
  const scope = resolveRequestBranchScope(req);
  const u = getUser(req);
  if (scope === null) {
    return Number(bodyBranchId ?? u.branchId ?? 0) || null;
  }
  if (scope.length === 0) return null;
  if (bodyBranchId != null) {
    return isBranchAllowed(scope, Number(bodyBranchId)) ? Number(bodyBranchId) : null;
  }
  if (u.branchId && isBranchAllowed(scope, u.branchId)) return Number(u.branchId);
  return scope[0];
}

/**
 * Assert the caller may operate on a referral_partners row by id.
 * Returns the loaded partner row, or null (after sending 403/404) if not allowed.
 */
async function loadPartnerInScope(req: Request, res: Response, partnerId: number | string) {
  const u = getUser(req);
  const { rows } = await pool.query(
    "SELECT * FROM referral_partners WHERE id = $1 AND org_id = $2",
    [partnerId, u.orgId],
  );
  if (!rows[0]) { res.status(404).json({ error: "Partner not found" }); return null; }
  if (!assertBranchAllowed(req, res, rows[0].branch_id ?? null, { allowNull: true })) return null;
  return rows[0];
}

/**
 * Assert the caller may operate on a referral_transactions row by id.
 * Returns the loaded transaction row, or null (after sending 403/404) if not allowed.
 */
async function loadTransactionInScope(req: Request, res: Response, txId: number | string) {
  const u = getUser(req);
  const { rows } = await pool.query(
    "SELECT * FROM referral_transactions WHERE id = $1 AND org_id = $2",
    [txId, u.orgId],
  );
  if (!rows[0]) { res.status(404).json({ error: "Transaction not found" }); return null; }
  if (!assertBranchAllowed(req, res, rows[0].branch_id ?? null, { allowNull: true })) return null;
  return rows[0];
}

/**
 * Assert the caller may operate on a referral_payment_batches row by id.
 * Returns the loaded batch row, or null (after sending 403/404) if not allowed.
 */
async function loadPaymentBatchInScope(req: Request, res: Response, batchId: number | string) {
  const u = getUser(req);
  const { rows } = await pool.query(
    "SELECT * FROM referral_payment_batches WHERE id = $1 AND org_id = $2",
    [batchId, u.orgId],
  );
  if (!rows[0]) { res.status(404).json({ error: "Batch not found" }); return null; }
  if (!assertBranchAllowed(req, res, rows[0].branch_id ?? null, { allowNull: true })) return null;
  return rows[0];
}

function branchFilter(req: Request, alias = "", paramOffset = 1) {
  const u = getUser(req);
  const prefix = alias ? `${alias}.` : "";
  const orgId = u?.orgId ?? u?.org_id ?? 0;
  const bf = branchFilterRaw(req, alias, paramOffset + 1);
  return {
    clause: `${prefix}org_id = $${paramOffset} AND ${bf.clause}`,
    params: [orgId, ...bf.params],
    nextParam: bf.nextParam,
  };
}

async function bootstrapReferralTables() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS referral_partners (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL,
        branch_id INT NOT NULL,
        partner_code VARCHAR UNIQUE NOT NULL,
        partner_name VARCHAR NOT NULL,
        partner_type VARCHAR NOT NULL DEFAULT 'clinic',
        contact_person VARCHAR,
        designation VARCHAR,
        phone VARCHAR NOT NULL,
        alternate_phone VARCHAR,
        email VARCHAR,
        whatsapp VARCHAR,
        address TEXT,
        city VARCHAR,
        district VARCHAR,
        state VARCHAR DEFAULT 'Andhra Pradesh',
        pincode VARCHAR,
        registration_number VARCHAR,
        gst_number VARCHAR,
        pan_number VARCHAR,
        bank_account_number VARCHAR,
        bank_ifsc VARCHAR,
        bank_name VARCHAR,
        bank_branch VARCHAR,
        is_rmp BOOLEAN DEFAULT FALSE,
        nmc_registration_number VARCHAR,
        specialisation VARCHAR,
        agreement_signed BOOLEAN DEFAULT FALSE,
        agreement_date DATE,
        agreement_pdf_url VARCHAR,
        agreement_valid_from DATE,
        agreement_valid_to DATE,
        agreement_renewal_alert_days INT DEFAULT 30,
        kyc_verified BOOLEAN DEFAULT FALSE,
        kyc_documents JSONB DEFAULT '[]',
        kyc_verified_by INT,
        kyc_verified_at TIMESTAMP,
        relationship_manager_id INT,
        total_referrals_received INT DEFAULT 0,
        total_referrals_sent INT DEFAULT 0,
        total_revenue_generated DECIMAL(15,2) DEFAULT 0,
        total_incentive_paid DECIMAL(15,2) DEFAULT 0,
        last_referral_date DATE,
        partner_health_score DECIMAL(5,2) DEFAULT 0,
        is_active BOOLEAN DEFAULT TRUE,
        created_by INT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS referral_incentive_plans (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL,
        plan_name VARCHAR NOT NULL,
        plan_description TEXT,
        partner_type VARCHAR,
        partner_id INT REFERENCES referral_partners(id),
        incentive_rules JSONB NOT NULL DEFAULT '[]',
        milestone_bonuses JSONB DEFAULT '[]',
        payment_cycle VARCHAR DEFAULT 'monthly',
        payment_mode VARCHAR DEFAULT 'bank_transfer',
        tds_applicable BOOLEAN DEFAULT TRUE,
        tds_section VARCHAR DEFAULT '194H',
        tds_percent DECIMAL(5,2) DEFAULT 10.00,
        is_rmp_plan BOOLEAN DEFAULT FALSE,
        compliance_reviewed BOOLEAN DEFAULT FALSE,
        compliance_reviewed_by INT,
        legal_disclaimer TEXT,
        effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
        effective_to DATE,
        is_active BOOLEAN DEFAULT TRUE,
        created_by INT,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS referral_transactions (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL,
        branch_id INT NOT NULL,
        referral_number VARCHAR UNIQUE NOT NULL,
        referral_direction VARCHAR NOT NULL DEFAULT 'incoming',
        referred_by_partner_id INT REFERENCES referral_partners(id),
        referred_by_doctor_id INT,
        referred_to_partner_id INT REFERENCES referral_partners(id),
        referred_to_doctor_name VARCHAR,
        referred_to_hospital_name VARCHAR,
        referred_to_department VARCHAR,
        referred_to_dept_id INT,
        referred_to_internal_doctor_id INT,
        patient_id INT,
        visit_id INT,
        admission_id INT,
        referral_date DATE NOT NULL DEFAULT CURRENT_DATE,
        referral_reason TEXT,
        clinical_summary TEXT,
        urgency VARCHAR DEFAULT 'routine',
        specialty_needed VARCHAR,
        referral_letter_source VARCHAR,
        raw_letter_text TEXT,
        ai_extracted_data JSONB,
        ai_extraction_confidence DECIMAL(5,2),
        ai_completeness_score DECIMAL(5,2),
        ai_missing_fields JSONB DEFAULT '[]',
        patient_arrived BOOLEAN DEFAULT FALSE,
        patient_arrived_at TIMESTAMP,
        appointment_id INT,
        visit_created_at TIMESTAMP,
        treatment_completed BOOLEAN DEFAULT FALSE,
        treatment_completed_at TIMESTAMP,
        ai_noshow_risk DECIMAL(5,2),
        ai_noshow_factors JSONB,
        proactive_followup_sent BOOLEAN DEFAULT FALSE,
        proactive_followup_sent_at TIMESTAMP,
        feedback_requested BOOLEAN DEFAULT FALSE,
        feedback_requested_at TIMESTAMP,
        feedback_received BOOLEAN DEFAULT FALSE,
        feedback_notes TEXT,
        feedback_received_at TIMESTAMP,
        feedback_reminder_count INT DEFAULT 0,
        referral_letter_url VARCHAR,
        referral_letter_generated_at TIMESTAMP,
        referral_letter_sent_at TIMESTAMP,
        referral_letter_sent_via VARCHAR,
        incentive_plan_id INT REFERENCES referral_incentive_plans(id),
        service_category VARCHAR,
        final_bill_id INT,
        gross_bill_amount DECIMAL(15,2) DEFAULT 0,
        excluded_items_amount DECIMAL(15,2) DEFAULT 0,
        excluded_items_detail JSONB DEFAULT '[]',
        net_bill_amount DECIMAL(15,2) DEFAULT 0,
        incentive_percent DECIMAL(5,2),
        calculated_incentive DECIMAL(15,2) DEFAULT 0,
        milestone_bonus DECIMAL(15,2) DEFAULT 0,
        total_incentive_gross DECIMAL(15,2) DEFAULT 0,
        tds_percent DECIMAL(5,2) DEFAULT 0,
        tds_amount DECIMAL(15,2) DEFAULT 0,
        total_incentive_net DECIMAL(15,2) DEFAULT 0,
        is_rmp_referral BOOLEAN DEFAULT FALSE,
        compliance_flag VARCHAR,
        ai_anomaly_detected BOOLEAN DEFAULT FALSE,
        ai_anomaly_flags JSONB DEFAULT '[]',
        anomaly_reviewed BOOLEAN DEFAULT FALSE,
        anomaly_reviewed_by INT,
        anomaly_review_notes TEXT,
        incentive_status VARCHAR DEFAULT 'pending',
        incentive_approved_by INT,
        incentive_approved_at TIMESTAMP,
        payment_batch_id INT,
        notes TEXT,
        created_by INT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS referral_payment_batches (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL,
        branch_id INT NOT NULL,
        batch_number VARCHAR UNIQUE NOT NULL,
        partner_id INT REFERENCES referral_partners(id),
        batch_period_from DATE,
        batch_period_to DATE,
        transaction_ids JSONB DEFAULT '[]',
        transaction_count INT DEFAULT 0,
        total_gross_incentive DECIMAL(15,2) DEFAULT 0,
        total_milestone_bonus DECIMAL(15,2) DEFAULT 0,
        total_tds_deducted DECIMAL(15,2) DEFAULT 0,
        total_net_payable DECIMAL(15,2) DEFAULT 0,
        payment_mode VARCHAR DEFAULT 'bank_transfer',
        payment_reference VARCHAR,
        payment_date DATE,
        tds_certificate_number VARCHAR,
        tds_form_16a_url VARCHAR,
        statement_pdf_url VARCHAR,
        statement_sent_at TIMESTAMP,
        status VARCHAR DEFAULT 'draft',
        prepared_by INT,
        approved_by INT,
        approved_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS referral_partner_ledger (
        id SERIAL PRIMARY KEY,
        partner_id INT REFERENCES referral_partners(id),
        org_id INT NOT NULL,
        transaction_date DATE DEFAULT CURRENT_DATE,
        entry_type VARCHAR NOT NULL,
        referral_transaction_id INT REFERENCES referral_transactions(id),
        payment_batch_id INT REFERENCES referral_payment_batches(id),
        description TEXT NOT NULL,
        credit_amount DECIMAL(15,2) DEFAULT 0,
        debit_amount DECIMAL(15,2) DEFAULT 0,
        tds_amount DECIMAL(15,2) DEFAULT 0,
        closing_balance DECIMAL(15,2) NOT NULL DEFAULT 0,
        created_by INT,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS referral_letters (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL,
        referral_transaction_id INT REFERENCES referral_transactions(id),
        patient_id INT,
        referring_doctor_id INT,
        referring_hospital_name VARCHAR,
        to_doctor_name VARCHAR,
        to_hospital_name VARCHAR,
        to_department VARCHAR,
        to_phone VARCHAR,
        to_email VARCHAR,
        clinical_summary TEXT,
        reason_for_referral TEXT,
        urgency VARCHAR,
        investigations_attached JSONB DEFAULT '[]',
        medications_at_referral JSONB DEFAULT '[]',
        ai_generated BOOLEAN DEFAULT FALSE,
        ai_draft TEXT,
        ai_interaction_log_id INT,
        final_content TEXT NOT NULL DEFAULT '',
        letter_pdf_url VARCHAR,
        signed_by INT,
        signed_at TIMESTAMP,
        sent_via VARCHAR,
        sent_at TIMESTAMP,
        delivery_confirmed BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS partner_health_scores (
        id SERIAL PRIMARY KEY,
        partner_id INT REFERENCES referral_partners(id),
        org_id INT NOT NULL,
        score_month DATE,
        volume_score DECIMAL(5,2) DEFAULT 0,
        quality_score DECIMAL(5,2) DEFAULT 0,
        revenue_score DECIMAL(5,2) DEFAULT 0,
        relationship_score DECIMAL(5,2) DEFAULT 0,
        engagement_score DECIMAL(5,2) DEFAULT 0,
        overall_score DECIMAL(5,2) DEFAULT 0,
        health_band VARCHAR,
        churn_probability DECIMAL(5,2) DEFAULT 0,
        ai_insights TEXT,
        ai_recommended_actions JSONB DEFAULT '[]',
        previous_score DECIMAL(5,2),
        score_change DECIMAL(5,2),
        calculated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS compliance_audit_log (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL,
        event_type VARCHAR NOT NULL,
        referral_transaction_id INT,
        partner_id INT REFERENCES referral_partners(id),
        user_id INT,
        event_description TEXT NOT NULL,
        event_data JSONB,
        severity VARCHAR DEFAULT 'info',
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS patient_loyalty (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL,
        patient_id INT,
        loyalty_code VARCHAR UNIQUE NOT NULL,
        total_points INT DEFAULT 0,
        redeemed_points INT DEFAULT 0,
        available_points INT DEFAULT 0,
        points_log JSONB DEFAULT '[]',
        total_referred INT DEFAULT 0,
        total_referred_visited INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_ref_partners_org ON referral_partners(org_id);
      CREATE INDEX IF NOT EXISTS idx_ref_partners_type ON referral_partners(partner_type);
      CREATE INDEX IF NOT EXISTS idx_ref_trans_org ON referral_transactions(org_id, branch_id);
      CREATE INDEX IF NOT EXISTS idx_ref_trans_partner ON referral_transactions(referred_by_partner_id);
      CREATE INDEX IF NOT EXISTS idx_ref_trans_direction ON referral_transactions(referral_direction);
      CREATE INDEX IF NOT EXISTS idx_ref_trans_status ON referral_transactions(incentive_status);
      CREATE INDEX IF NOT EXISTS idx_ref_trans_date ON referral_transactions(referral_date);
      CREATE INDEX IF NOT EXISTS idx_ref_ledger_partner ON referral_partner_ledger(partner_id);
      CREATE INDEX IF NOT EXISTS idx_ref_batches_partner ON referral_payment_batches(partner_id);
      CREATE INDEX IF NOT EXISTS idx_ref_health_partner ON partner_health_scores(partner_id, score_month);
      CREATE INDEX IF NOT EXISTS idx_compliance_audit_partner ON compliance_audit_log(partner_id);
      CREATE INDEX IF NOT EXISTS idx_patient_loyalty_patient ON patient_loyalty(patient_id);
    `);

    // Phase 2c: drop legacy DEFAULT 1 on org_id/branch_id from existing installs.
    // Fresh installs already omit the DEFAULT (see CREATE TABLE above). For existing
    // tables, ALTER COLUMN DROP DEFAULT is idempotent — safe to run on every boot.
    await client.query(`
      ALTER TABLE referral_partners ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE referral_partners ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE referral_incentive_plans ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE referral_transactions ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE referral_transactions ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE referral_payment_batches ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE referral_payment_batches ALTER COLUMN branch_id DROP DEFAULT;
      ALTER TABLE referral_partner_ledger ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE referral_letters ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE partner_health_scores ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE compliance_audit_log ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE patient_loyalty ALTER COLUMN org_id DROP DEFAULT;
    `);
    console.log("[Referral] Tables bootstrapped successfully");

    const { rows: existingPartners } = await client.query("SELECT COUNT(*) as c FROM referral_partners");
    if (parseInt(existingPartners[0].c) === 0) {
      await seedReferralData(client);
    }
  } catch (e: any) {
    console.error("[Referral] Bootstrap error:", e.message);
  } finally {
    client.release();
  }
}

async function seedReferralData(client: any) {
  const partners = [
    { code: 'REF/BR01/2025/00001', name: 'Sri Lakshmi Clinic', type: 'clinic', contact: 'Dr. Ramesh Kumar', phone: '9876543210', email: 'ramesh@srilakshmi.com', city: 'Vijayawada', district: 'Krishna', state: 'Andhra Pradesh', pincode: '520001', is_rmp: false, pan: 'ABCPK1234A', agreement: true, kyc: true, health: 82, specialisation: null },
    { code: 'REF/BR01/2025/00002', name: 'Apollo Health City', type: 'hospital', contact: 'Dr. Sunitha Reddy', phone: '9876543211', email: 'referrals@apollohc.com', city: 'Hyderabad', district: 'Rangareddy', state: 'Telangana', pincode: '500033', is_rmp: false, pan: 'AAACA1234B', agreement: true, kyc: true, health: 91, specialisation: null },
    { code: 'REF/BR01/2025/00003', name: 'Sai Diagnostics Centre', type: 'diagnostic_centre', contact: 'Mr. Venkat Rao', phone: '9876543212', email: 'venkat@saidiag.com', city: 'Guntur', district: 'Guntur', state: 'Andhra Pradesh', pincode: '522001', is_rmp: false, pan: 'ABCPS5678C', agreement: true, kyc: true, health: 74, specialisation: null },
    { code: 'REF/BR01/2025/00004', name: 'TCS Wellness Program', type: 'corporate', contact: 'Ms. Priya Sharma', phone: '9876543213', email: 'wellness@tcs.com', city: 'Hyderabad', district: 'Medchal', state: 'Telangana', pincode: '500081', is_rmp: false, pan: 'AAACT1234D', agreement: true, kyc: true, health: 88, specialisation: null },
    { code: 'REF/BR01/2025/00005', name: 'Dr. Raghav Naidu (RMP)', type: 'doctor_gp', contact: 'Dr. Raghav Naidu', phone: '9876543214', email: 'raghav.naidu@gmail.com', city: 'Tenali', district: 'Guntur', state: 'Andhra Pradesh', pincode: '522201', is_rmp: true, pan: 'ABCPN9012E', agreement: true, kyc: true, health: 65, specialisation: 'General Practice', nmc: 'AP-RMP-45678' },
    { code: 'REF/BR01/2025/00006', name: 'MedAsia International', type: 'international_coordinator', contact: 'Mr. Ahmed Khan', phone: '9876543215', email: 'ahmed@medasia.com', city: 'Chennai', district: 'Chennai', state: 'Tamil Nadu', pincode: '600001', is_rmp: false, pan: 'ABCPM3456F', agreement: true, kyc: true, health: 70, specialisation: null },
    { code: 'REF/BR01/2025/00007', name: 'Swasthya Wellness Centre', type: 'wellness_centre', contact: 'Dr. Ananya Patel', phone: '9876543216', email: 'ananya@swasthya.in', city: 'Vijayawada', district: 'Krishna', state: 'Andhra Pradesh', pincode: '520010', is_rmp: false, pan: 'ABCPS7890G', agreement: true, kyc: true, health: 58, specialisation: null },
    { code: 'REF/BR01/2025/00008', name: 'Care Foundation NGO', type: 'ngo', contact: 'Mrs. Lakshmi Devi', phone: '9876543217', email: 'lakshmi@carefoundation.org', city: 'Visakhapatnam', district: 'Visakhapatnam', state: 'Andhra Pradesh', pincode: '530001', is_rmp: false, pan: 'AABCC2345H', agreement: true, kyc: true, health: 45, specialisation: null },
    { code: 'REF/BR01/2025/00009', name: 'Star Health Insurance', type: 'insurance_aggregator', contact: 'Mr. Rajesh Gupta', phone: '9876543218', email: 'rajesh@starhealth.in', city: 'Chennai', district: 'Chennai', state: 'Tamil Nadu', pincode: '600002', is_rmp: false, pan: 'AABCS6789I', agreement: true, kyc: true, health: 79, specialisation: null },
    { code: 'REF/BR01/2025/00010', name: 'Narayana Clinic', type: 'clinic', contact: 'Dr. Srinivas Rao', phone: '9876543219', email: 'srinivas@narayanaclinic.com', city: 'Rajahmundry', district: 'East Godavari', state: 'Andhra Pradesh', pincode: '533101', is_rmp: false, pan: 'ABCPS1357J', agreement: true, kyc: true, health: 86, specialisation: null },
    { code: 'REF/BR01/2025/00011', name: 'Kamineni Hospitals', type: 'hospital', contact: 'Dr. Kiran Kumar', phone: '9876543220', email: 'referrals@kamineni.com', city: 'Hyderabad', district: 'Rangareddy', state: 'Telangana', pincode: '500068', is_rmp: false, pan: 'AAACK4567K', agreement: true, kyc: true, health: 93, specialisation: null },
    { code: 'REF/BR01/2025/00012', name: 'Dr. Padma Kumari (RMP)', type: 'doctor_gp', contact: 'Dr. Padma Kumari', phone: '9876543221', email: 'padma.kumari@gmail.com', city: 'Ongole', district: 'Prakasam', state: 'Andhra Pradesh', pincode: '523001', is_rmp: true, pan: 'ABCPK2468L', agreement: false, kyc: false, health: 35, specialisation: 'General Practice', nmc: 'AP-RMP-67890' },
    { code: 'REF/BR01/2025/00013', name: 'Vijaya Diagnostics', type: 'diagnostic_centre', contact: 'Mr. Krishna Mohan', phone: '9876543222', email: 'krishna@vijayadiag.com', city: 'Hyderabad', district: 'Hyderabad', state: 'Telangana', pincode: '500034', is_rmp: false, pan: 'ABCPV3579M', agreement: true, kyc: true, health: 77, specialisation: null },
    { code: 'REF/BR01/2025/00014', name: 'Infosys Health Hub', type: 'corporate', contact: 'Ms. Sneha Reddy', phone: '9876543223', email: 'health@infosys.com', city: 'Hyderabad', district: 'Rangareddy', state: 'Telangana', pincode: '500032', is_rmp: false, pan: 'AABCI4680N', agreement: true, kyc: true, health: 85, specialisation: null },
    { code: 'REF/BR01/2025/00015', name: 'Ravi ENT Clinic', type: 'clinic', contact: 'Dr. Ravi Shankar', phone: '9876543224', email: 'ravi@entclinic.com', city: 'Kakinada', district: 'East Godavari', state: 'Andhra Pradesh', pincode: '533001', is_rmp: false, pan: 'ABCPR5791O', agreement: true, kyc: true, health: 62, specialisation: 'ENT' },
    { code: 'REF/BR01/2025/00016', name: 'Lotus Eye Hospital', type: 'hospital', contact: 'Dr. Meera Iyer', phone: '9876543225', email: 'referrals@lotuseye.com', city: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu', pincode: '641001', is_rmp: false, pan: 'AAACL6802P', agreement: true, kyc: true, health: 71, specialisation: 'Ophthalmology' },
    { code: 'REF/BR01/2025/00017', name: 'Arogya Seva Trust', type: 'ngo', contact: 'Mr. Gopal Krishna', phone: '9876543226', email: 'gopal@arogyaseva.org', city: 'Nellore', district: 'Nellore', state: 'Andhra Pradesh', pincode: '524001', is_rmp: false, pan: 'AABCA7913Q', agreement: true, kyc: true, health: 42, specialisation: null },
    { code: 'REF/BR01/2025/00018', name: 'Max Bupa Health', type: 'insurance_aggregator', contact: 'Ms. Divya Jain', phone: '9876543227', email: 'divya@maxbupa.com', city: 'Delhi', district: 'New Delhi', state: 'Delhi', pincode: '110001', is_rmp: false, pan: 'AABCM8024R', agreement: true, kyc: true, health: 80, specialisation: null },
    { code: 'REF/BR01/2025/00019', name: 'Sree Cardiac Centre', type: 'clinic', contact: 'Dr. Suresh Babu', phone: '9876543228', email: 'suresh@sreecardiac.com', city: 'Tirupati', district: 'Chittoor', state: 'Andhra Pradesh', pincode: '517501', is_rmp: false, pan: 'ABCPS9135S', agreement: true, kyc: true, health: 89, specialisation: 'Cardiology' },
    { code: 'REF/BR01/2025/00020', name: 'Dr. Mahesh Prasad (RMP)', type: 'doctor_gp', contact: 'Dr. Mahesh Prasad', phone: '9876543229', email: 'mahesh.prasad@gmail.com', city: 'Eluru', district: 'West Godavari', state: 'Andhra Pradesh', pincode: '534001', is_rmp: true, pan: 'ABCPP0246T', agreement: true, kyc: true, health: 55, specialisation: 'General Practice', nmc: 'AP-RMP-11223' },
    { code: 'REF/BR01/2025/00021', name: 'Global MedTourism', type: 'international_coordinator', contact: 'Ms. Sarah Johnson', phone: '9876543230', email: 'sarah@globalmedtour.com', city: 'Bangalore', district: 'Bangalore Urban', state: 'Karnataka', pincode: '560001', is_rmp: false, pan: 'ABCPG1357U', agreement: true, kyc: true, health: 67, specialisation: null },
    { code: 'REF/BR01/2025/00022', name: 'Chaitanya Ortho Clinic', type: 'clinic', contact: 'Dr. Chaitanya Murthy', phone: '9876543231', email: 'chaitanya@orthoclinic.com', city: 'Vizag', district: 'Visakhapatnam', state: 'Andhra Pradesh', pincode: '530002', is_rmp: false, pan: 'ABCPC2468V', agreement: true, kyc: true, health: 75, specialisation: 'Orthopedics' },
    { code: 'REF/BR01/2025/00023', name: 'Sai Dental Care', type: 'clinic', contact: 'Dr. Sai Prasad', phone: '9876543232', email: 'sai@dentalcare.com', city: 'Vijayawada', district: 'Krishna', state: 'Andhra Pradesh', pincode: '520003', is_rmp: false, pan: 'ABCPS3579W', agreement: true, kyc: true, health: 63, specialisation: 'Dental' },
    { code: 'REF/BR01/2025/00024', name: 'HCL Healthcare Wing', type: 'corporate', contact: 'Mr. Arun Mehta', phone: '9876543233', email: 'healthcare@hcl.com', city: 'Noida', district: 'Gautam Buddh Nagar', state: 'Uttar Pradesh', pincode: '201301', is_rmp: false, pan: 'AABCH4680X', agreement: true, kyc: true, health: 72, specialisation: null },
    { code: 'REF/BR01/2025/00025', name: 'Tirumala Ayurveda', type: 'wellness_centre', contact: 'Dr. Bhavani Shankar', phone: '9876543234', email: 'bhavani@tirumalaayur.com', city: 'Tirupati', district: 'Chittoor', state: 'Andhra Pradesh', pincode: '517502', is_rmp: false, pan: 'ABCPT5791Y', agreement: true, kyc: true, health: 51, specialisation: 'Ayurveda' },
  ];

  for (const p of partners) {
    await client.query(`
      INSERT INTO referral_partners (org_id, branch_id, partner_code, partner_name, partner_type, contact_person, phone, email, city, district, state, pincode, is_rmp, nmc_registration_number, specialisation, pan_number, agreement_signed, agreement_date, agreement_valid_from, agreement_valid_to, kyc_verified, partner_health_score, bank_account_number, bank_ifsc, bank_name, bank_branch, is_active, created_by)
      VALUES (1, 1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, CURRENT_DATE - INTERVAL '180 days', CURRENT_DATE - INTERVAL '180 days', CURRENT_DATE + INTERVAL '180 days', $16, $17, '1234567890', 'SBIN0001234', 'State Bank of India', 'Main Branch', TRUE, 1)  /* tenant-leak-guard:allow seed-bootstrap-default-org */
    `, [p.code, p.name, p.type, p.contact, p.phone, p.email, p.city, p.district, p.state, p.pincode, p.is_rmp, p.nmc || null, p.specialisation, p.pan, p.agreement, p.kyc, p.health]);
  }

  const plans = [
    { name: 'Standard Clinic Plan', desc: 'Default incentive plan for referring clinics', type: 'clinic', rules: JSON.stringify([{service_category:'op_consultation',incentive_type:'percentage',value:10,basis:'net_bill',cap_per_patient:5000,minimum_bill_amount:500,exclude_items:['drugs']},{service_category:'ip_cash',incentive_type:'percentage',value:12,basis:'net_bill',cap_per_patient:50000,minimum_bill_amount:5000,exclude_items:['drugs','implants','consumables']},{service_category:'surgery',incentive_type:'percentage',value:15,basis:'net_bill',cap_per_patient:75000,minimum_bill_amount:10000,exclude_items:['drugs','implants','consumables']}]), milestones: JSON.stringify([{milestone_type:'monthly_referrals',threshold_value:10,bonus_type:'flat',bonus_value:5000,description:'10+ referrals monthly bonus'},{milestone_type:'monthly_referrals',threshold_value:25,bonus_type:'flat',bonus_value:15000,description:'25+ referrals quarterly bonus'}]) },
    { name: 'Hospital Referral Plan', desc: 'Inter-hospital referral incentive plan', type: 'hospital', rules: JSON.stringify([{service_category:'ip_cash',incentive_type:'percentage',value:8,basis:'net_bill',cap_per_patient:40000,minimum_bill_amount:10000,exclude_items:['drugs','implants','consumables','tpa_deduction']},{service_category:'surgery',incentive_type:'percentage',value:10,basis:'net_bill',cap_per_patient:60000,minimum_bill_amount:15000,exclude_items:['drugs','implants','consumables']}]), milestones: JSON.stringify([{milestone_type:'monthly_referrals',threshold_value:5,bonus_type:'flat',bonus_value:10000,description:'5+ referrals monthly bonus'}]) },
    { name: 'Diagnostics Centre Plan', desc: 'Plan for diagnostic centre referrals', type: 'diagnostic_centre', rules: JSON.stringify([{service_category:'op_investigation',incentive_type:'percentage',value:8,basis:'net_bill',cap_per_patient:3000,minimum_bill_amount:1000,exclude_items:[]},{service_category:'op_consultation',incentive_type:'flat_amount',value:200,basis:'fixed',cap_per_patient:200,minimum_bill_amount:500,exclude_items:[]}]), milestones: JSON.stringify([]) },
    { name: 'Corporate Health Plan', desc: 'Corporate tie-up incentive plan', type: 'corporate', rules: JSON.stringify([{service_category:'op_consultation',incentive_type:'percentage',value:5,basis:'net_bill',cap_per_patient:2000,minimum_bill_amount:500,exclude_items:['drugs']},{service_category:'ip_cash',incentive_type:'percentage',value:7,basis:'net_bill',cap_per_patient:30000,minimum_bill_amount:5000,exclude_items:['drugs','consumables']},{service_category:'package',incentive_type:'flat_amount',value:1500,basis:'fixed',cap_per_patient:1500,minimum_bill_amount:0,exclude_items:[]}]), milestones: JSON.stringify([{milestone_type:'quarterly_revenue',threshold_value:500000,bonus_type:'additional_percentage',bonus_value:2,description:'Rs 5L+ quarterly revenue bonus'}]) },
    { name: 'International Coordinator Plan', desc: 'Medical tourism coordinator plan', type: 'international_coordinator', rules: JSON.stringify([{service_category:'ip_cash',incentive_type:'percentage',value:15,basis:'net_bill',cap_per_patient:100000,minimum_bill_amount:20000,exclude_items:['drugs','implants']},{service_category:'surgery',incentive_type:'percentage',value:18,basis:'net_bill',cap_per_patient:150000,minimum_bill_amount:50000,exclude_items:['drugs','implants','consumables']}]), milestones: JSON.stringify([{milestone_type:'monthly_referrals',threshold_value:3,bonus_type:'flat',bonus_value:20000,description:'3+ international patients monthly bonus'}]) },
  ];

  for (const pl of plans) {
    await client.query(`
      INSERT INTO referral_incentive_plans (org_id, plan_name, plan_description, partner_type, incentive_rules, milestone_bonuses, effective_from, is_active, created_by)
      VALUES (1, $1, $2, $3, $4::jsonb, $5::jsonb, CURRENT_DATE - INTERVAL '365 days', TRUE, 1)  /* tenant-leak-guard:allow seed-bootstrap-default-org */
    `, [pl.name, pl.desc, pl.type, pl.rules, pl.milestones]);
  }

  const { rows: partnerRows } = await client.query("SELECT id, is_rmp FROM referral_partners ORDER BY id");
  const partnerIds = partnerRows.map((r: any) => r.id);
  const rmpPartnerIds = partnerRows.filter((r: any) => r.is_rmp).map((r: any) => r.id);

  const specialties = ['Cardiology','Orthopedics','Gastroenterology','Neurology','Ophthalmology','ENT','Urology','Gynecology','General Surgery','Pulmonology','Dermatology','Nephrology'];
  const urgencies = ['routine','routine','routine','urgent','urgent','emergency'];
  const directions = ['incoming','incoming','incoming','incoming','outgoing','outgoing','internal'];
  const statuses = ['pending','calculated','approved','paid','paid','on_hold','blocked_rmp'];

  for (let i = 1; i <= 45; i++) {
    const dir = directions[i % directions.length];
    const partnerId = partnerIds[i % partnerIds.length];
    const isRmpPartner = rmpPartnerIds.includes(partnerId);
    const status = isRmpPartner && dir === 'incoming' ? 'blocked_rmp' : statuses[i % statuses.length];
    const urgency = urgencies[i % urgencies.length];
    const specialty = specialties[i % specialties.length];
    const grossBill = Math.floor(Math.random() * 200000) + 5000;
    const netBill = Math.floor(grossBill * 0.85);
    const incentivePct = dir === 'incoming' ? (10 + (i % 8)) : 0;
    const calcIncentive = dir === 'incoming' ? Math.floor(netBill * incentivePct / 100) : 0;
    const tds = Math.floor(calcIncentive * 0.1);
    const daysAgo = Math.floor(Math.random() * 180);
    const arrived = dir === 'incoming' ? Math.random() > 0.2 : false;

    await client.query(`
      INSERT INTO referral_transactions (org_id, branch_id, referral_number, referral_direction, referred_by_partner_id, referred_to_partner_id, patient_id, referral_date, referral_reason, clinical_summary, urgency, specialty_needed, service_category, gross_bill_amount, net_bill_amount, incentive_percent, calculated_incentive, tds_percent, tds_amount, total_incentive_gross, total_incentive_net, incentive_status, patient_arrived, patient_arrived_at, is_rmp_referral, compliance_flag, ai_noshow_risk, created_by)
      VALUES (1, 1, $1, $2, $3, $4, $5, CURRENT_DATE - ($6 || ' days')::INTERVAL, $7, $8, $9, $10, $11, $12, $13, $14, $15, 10, $16, $15, $17, $18, $19, $20, $21, $22, $23, 1)  /* tenant-leak-guard:allow seed-bootstrap-default-org */
    `, [
      `RT/2025/BR01/${String(i).padStart(7, '0')}`,
      dir,
      dir === 'incoming' ? partnerId : null,
      dir === 'outgoing' ? partnerId : null,
      i,
      daysAgo,
      `Referral for ${specialty} consultation`,
      `Patient presenting with symptoms requiring ${specialty.toLowerCase()} evaluation. ${urgency === 'emergency' ? 'Immediate attention required.' : urgency === 'urgent' ? 'Early evaluation recommended.' : 'Routine evaluation suggested.'}`,
      urgency,
      specialty,
      dir === 'incoming' ? 'op_consultation' : null,
      grossBill,
      netBill,
      incentivePct,
      calcIncentive,
      tds,
      calcIncentive - tds,
      status,
      arrived,
      arrived ? new Date(Date.now() - Math.max(daysAgo - 2, 0) * 86400000).toISOString() : null,
      isRmpPartner,
      isRmpPartner ? 'rmp_blocked' : null,
      Math.floor(Math.random() * 80),
    ]);
  }

  for (let i = 0; i < 5; i++) {
    await client.query(`
      INSERT INTO referral_payment_batches (org_id, branch_id, batch_number, partner_id, batch_period_from, batch_period_to, transaction_count, total_gross_incentive, total_tds_deducted, total_net_payable, status, prepared_by)
      VALUES (1, 1, $1, $2, CURRENT_DATE - INTERVAL '60 days', CURRENT_DATE - INTERVAL '30 days', $3, $4, $5, $6, $7, 1)  /* tenant-leak-guard:allow seed-bootstrap-default-org */
    `, [
      `RPB/2025/03/${String(i + 1).padStart(5, '0')}`,
      partnerIds[i % partnerIds.length],
      Math.floor(Math.random() * 8) + 2,
      Math.floor(Math.random() * 80000) + 10000,
      Math.floor(Math.random() * 8000) + 1000,
      Math.floor(Math.random() * 72000) + 9000,
      i <= 3 ? 'paid' : 'pending_approval'
    ]);
  }

  for (let i = 0; i < 10; i++) {
    const hpId = partnerIds[i % partnerIds.length];
    await client.query(`
      INSERT INTO partner_health_scores (partner_id, org_id, score_month, volume_score, quality_score, revenue_score, relationship_score, engagement_score, overall_score, health_band, churn_probability, ai_insights, previous_score, score_change)
      VALUES ($1, 1, DATE_TRUNC('month', CURRENT_DATE), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    `, [
      hpId,
      60 + Math.random() * 40,
      70 + Math.random() * 30,
      50 + Math.random() * 50,
      60 + Math.random() * 40,
      40 + Math.random() * 60,
      65 + Math.random() * 30,
      i <= 3 ? 'champion' : i <= 6 ? 'active' : i <= 8 ? 'at_risk' : 'dormant',
      Math.random() * 40,
      `Partner shows ${i <= 5 ? 'strong' : 'declining'} referral engagement. ${i <= 5 ? 'Continue current engagement strategy.' : 'Schedule a relationship review meeting.'}`,
      60 + Math.random() * 25,
      (Math.random() - 0.3) * 10
    ]);
  }

  for (const evt of [
    { type: 'rmp_incentive_blocked', partner: partnerIds[4], desc: 'Incentive blocked for Dr. Raghav Naidu - RMP (NMC Reg: AP-RMP-45678)', sev: 'critical' },
    { type: 'rmp_incentive_blocked', partner: partnerIds[11], desc: 'Incentive blocked for Dr. Padma Kumari - RMP (NMC Reg: AP-RMP-67890)', sev: 'critical' },
    { type: 'kyc_blocked', partner: partnerIds[11], desc: 'Payment held - KYC incomplete for Dr. Padma Kumari', sev: 'warning' },
    { type: 'anomaly_detected', partner: partnerIds[0], desc: 'Unusual volume spike - 12 referrals in last 7 days from Sri Lakshmi Clinic', sev: 'warning' },
    { type: 'payment_approved', partner: partnerIds[0], desc: 'Batch payment RPB/2025/03/00001 approved for Rs. 45,000', sev: 'info' },
    { type: 'agreement_expired', partner: partnerIds[16], desc: 'Agreement for Arogya Seva Trust expiring in 15 days', sev: 'warning' },
    { type: 'tds_deducted', partner: partnerIds[2], desc: 'TDS of Rs. 3,200 deducted u/s 194H for Sai Diagnostics Centre', sev: 'info' },
  ]) {
    await client.query(`
      INSERT INTO compliance_audit_log (org_id, event_type, partner_id, event_description, severity)
      VALUES (1, $1, $2, $3, $4)  /* tenant-leak-guard:allow seed-bootstrap-default-org */
    `, [evt.type, evt.partner, evt.desc, evt.sev]);
  }

  console.log("[Referral] Seeded 25 partners, 5 plans, 45 transactions, 5 payment batches, 10 health scores, 7 compliance events");
}

bootstrapReferralTables();

// ═══════════════════════════════════════════════════════
// PARTNER MANAGEMENT
// ═══════════════════════════════════════════════════════

router.get("/referral/partners/search", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { q } = req.query as any;
    if (!q || q.length < 2) { res.json([]); return; }
    const bf = branchFilterRaw(req, "referral_partners", 3, "branch_id");
    const { rows } = await pool.query(`
      SELECT id, partner_code, partner_name, partner_type, contact_person, phone, city, specialisation
      FROM referral_partners
      WHERE org_id = $1 AND is_active = TRUE
        AND (partner_name ILIKE $2 OR partner_code ILIKE $2 OR contact_person ILIKE $2 OR city ILIKE $2 OR specialisation ILIKE $2)
        AND ${bf.clause}
      ORDER BY partner_name LIMIT 15
    `, [u.orgId, `%${q}%`, ...bf.params]);
    res.json(rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/partners/quick-add", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { doctor_name, phone, city, specialisation, registration_number, is_rmp } = req.body;
    if (!doctor_name || !phone) {
      res.status(400).json({ error: "Doctor name and phone are required" });
      return;
    }

    const dupCheck = await pool.query(
      `SELECT id, partner_name, partner_code FROM referral_partners WHERE org_id = $1 AND phone = $2 AND is_active = TRUE LIMIT 1`,
      [u.orgId, phone]
    );
    if (dupCheck.rows.length > 0) {
      res.status(409).json({ error: `A partner already exists with this phone number: ${dupCheck.rows[0].partner_name} (${dupCheck.rows[0].partner_code})`, existing: dupCheck.rows[0] });
      return;
    }

    const writeBranch = resolveWriteBranch(req, req.body.branch_id);
    if (!writeBranch) return res.status(403).json({ error: "No allowed branch for this operation" });

    const year = new Date().getFullYear();
    const branchCode = `BR${String(writeBranch).padStart(2, '0')}`;
    const { rows: seqRows } = await pool.query(`SELECT COUNT(*) + 1 as seq FROM referral_partners WHERE org_id = $1`, [u.orgId]);
    const partnerCode = `REF/${branchCode}/${year}/${String(seqRows[0].seq).padStart(5, '0')}`;

    const { rows } = await pool.query(`
      INSERT INTO referral_partners (org_id, branch_id, partner_code, partner_name, partner_type, contact_person, phone, city, specialisation, registration_number, is_rmp, nmc_registration_number, created_by)
      VALUES ($1, $2, $3, $4, 'doctor_gp', $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING *
    `, [u.orgId, writeBranch, partnerCode, doctor_name, doctor_name, phone, city || null, specialisation || null, registration_number || null, is_rmp || false, is_rmp ? registration_number : null, u.id]);

    if (is_rmp) {
      await pool.query(`INSERT INTO compliance_audit_log (org_id, event_type, partner_id, user_id, event_description, severity) VALUES ($1, 'rmp_attempt', $2, $3, $4, 'warning')`,
        [u.orgId, rows[0].id, u.id, `Quick-add RMP partner: ${doctor_name}. Incentive payments permanently blocked per NMC regulations.`]);
    }

    return res.status(201).json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/referral/partners", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "rp");
    const { type, status, health_band, search, page = "1", limit = "20" } = req.query as any;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    let where = bf.clause;
    const params = [...bf.params];
    let pi = params.length + 1;

    if (type) { where += ` AND rp.partner_type = $${pi++}`; params.push(type); }
    if (status === "active") where += " AND rp.is_active = TRUE";
    else if (status === "inactive") where += " AND rp.is_active = FALSE";
    if (search) { where += ` AND (rp.partner_name ILIKE $${pi} OR rp.partner_code ILIKE $${pi} OR rp.contact_person ILIKE $${pi} OR rp.city ILIKE $${pi})`; params.push(`%${search}%`); pi++; }
    if (health_band) {
      const bands: Record<string, string> = { champion: "rp.partner_health_score >= 80", active: "rp.partner_health_score >= 60 AND rp.partner_health_score < 80", at_risk: "rp.partner_health_score >= 40 AND rp.partner_health_score < 60", dormant: "rp.partner_health_score < 40" };
      if (bands[health_band]) where += ` AND ${bands[health_band]}`;
    }

    const countQ = await pool.query(`SELECT COUNT(*) FROM referral_partners rp WHERE ${where}`, params);
    const total = parseInt(countQ.rows[0].count);
    params.push(parseInt(limit), offset);
    const { rows } = await pool.query(`
      SELECT rp.*, 
        (SELECT COUNT(*) FROM referral_transactions rt WHERE rt.referred_by_partner_id = rp.id AND rt.referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as this_month_referrals,
        (SELECT COALESCE(SUM(rt.net_bill_amount), 0) FROM referral_transactions rt WHERE rt.referred_by_partner_id = rp.id AND rt.referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as this_month_revenue
      FROM referral_partners rp WHERE ${where} ORDER BY rp.partner_health_score DESC, rp.partner_name LIMIT $${pi} OFFSET $${pi + 1}
    `, params);
    res.json({ partners: rows, total, page: parseInt(page as string), limit: parseInt(limit as string) });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/referral/partners/:id", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const partner = await loadPartnerInScope(req, res, String(req.params.id));
    if (!partner) return;
    const { rows } = await pool.query(`
      SELECT rp.*,
        (SELECT COUNT(*) FROM referral_transactions rt WHERE rt.referred_by_partner_id = rp.id) as total_incoming,
        (SELECT COUNT(*) FROM referral_transactions rt WHERE rt.referred_to_partner_id = rp.id) as total_outgoing,
        (SELECT COALESCE(SUM(rt.total_incentive_net), 0) FROM referral_transactions rt WHERE rt.referred_by_partner_id = rp.id AND rt.incentive_status = 'paid') as total_paid,
        (SELECT COALESCE(SUM(rt.total_incentive_net), 0) FROM referral_transactions rt WHERE rt.referred_by_partner_id = rp.id AND rt.incentive_status IN ('calculated','approved')) as pending_amount
      FROM referral_partners rp WHERE rp.id = $1 AND rp.org_id = $2
    `, [req.params.id, u.orgId]);
    if (!rows[0]) return res.status(404).json({ error: "Partner not found" });

    const trend = await pool.query(`
      SELECT DATE_TRUNC('month', referral_date) as month, COUNT(*) as count, COALESCE(SUM(net_bill_amount), 0) as revenue
      FROM referral_transactions WHERE referred_by_partner_id = $1 AND referral_date >= CURRENT_DATE - INTERVAL '12 months'
      GROUP BY DATE_TRUNC('month', referral_date) ORDER BY month
    `, [req.params.id]);

    const healthScores = await pool.query(`
      SELECT * FROM partner_health_scores WHERE partner_id = $1 ORDER BY score_month DESC LIMIT 6
    `, [req.params.id]);

    return res.json({ partner: rows[0], monthly_trend: trend.rows, health_scores: healthScores.rows });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/partners", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const b = req.body;

    const writeBranch = resolveWriteBranch(req, b.branch_id);
    if (!writeBranch) return res.status(403).json({ error: "No allowed branch for this operation" });

    const year = new Date().getFullYear();
    const branchCode = `BR${String(writeBranch).padStart(2, '0')}`;
    const { rows: seqRows } = await pool.query(`SELECT COUNT(*) + 1 as seq FROM referral_partners WHERE org_id = $1`, [u.orgId]);
    const partnerCode = `REF/${branchCode}/${year}/${String(seqRows[0].seq).padStart(5, '0')}`;

    const { rows } = await pool.query(`
      INSERT INTO referral_partners (org_id, branch_id, partner_code, partner_name, partner_type, contact_person, designation, phone, alternate_phone, email, whatsapp, address, city, district, state, pincode, registration_number, gst_number, pan_number, bank_account_number, bank_ifsc, bank_name, bank_branch, is_rmp, nmc_registration_number, specialisation, agreement_signed, kyc_verified, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29)
      RETURNING *
    `, [u.orgId, writeBranch, partnerCode, b.partner_name, b.partner_type, b.contact_person, b.designation, b.phone, b.alternate_phone, b.email, b.whatsapp, b.address, b.city, b.district, b.state || 'Andhra Pradesh', b.pincode, b.registration_number, b.gst_number, b.pan_number, b.bank_account_number, b.bank_ifsc, b.bank_name, b.bank_branch, b.is_rmp || false, b.nmc_registration_number, b.specialisation, b.agreement_signed || false, b.kyc_verified || false, u.id]);

    if (b.is_rmp) {
      await pool.query(`INSERT INTO compliance_audit_log (org_id, event_type, partner_id, user_id, event_description, severity) VALUES ($1, 'rmp_attempt', $2, $3, $4, 'warning')`,
        [u.orgId, rows[0].id, u.id, `New RMP partner registered: ${b.partner_name}. Incentive payments will be permanently blocked per NMC regulations.`]);
    }

    return res.status(201).json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.put("/referral/partners/:id", requireAuth, requireRbac("referral",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await loadPartnerInScope(req, res, String(req.params.id))) return;
    const b = req.body;
    const fields = ['partner_name','partner_type','contact_person','designation','phone','alternate_phone','email','whatsapp','address','city','district','state','pincode','registration_number','gst_number','pan_number','bank_account_number','bank_ifsc','bank_name','bank_branch','is_rmp','nmc_registration_number','specialisation','agreement_signed','agreement_date','agreement_valid_from','agreement_valid_to','is_active'];
    const sets: string[] = [];
    const params: any[] = [req.params.id];
    let pi = 2;
    for (const f of fields) {
      if (b[f] !== undefined) { sets.push(`${f} = $${pi++}`); params.push(b[f]); }
    }
    if (sets.length === 0) return res.status(400).json({ error: "No fields to update" });
    sets.push("updated_at = NOW()");
    const { rows } = await pool.query(`UPDATE referral_partners SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, params);
    return res.json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/partners/:id/kyc-verify", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const partnerRow = await loadPartnerInScope(req, res, String(req.params.id));
    if (!partnerRow) return;
    const partner = [partnerRow];
    if (!partner[0]) return res.status(404).json({ error: "Partner not found" });
    if (!partner[0].pan_number) return res.status(400).json({ error: "PAN number required for KYC verification" });
    if (!partner[0].bank_account_number) return res.status(400).json({ error: "Bank account details required for KYC verification" });

    const { rows } = await pool.query(`
      UPDATE referral_partners SET kyc_verified = TRUE, kyc_verified_by = $2, kyc_verified_at = NOW(), kyc_documents = $3, updated_at = NOW() WHERE id = $1 RETURNING *
    `, [req.params.id, u.id, JSON.stringify(req.body.documents || [])]);

    await pool.query(`INSERT INTO compliance_audit_log (org_id, event_type, partner_id, user_id, event_description, severity) VALUES ($1, 'kyc_verified', $2, $3, $4, 'info')`,
      [u.orgId, req.params.id, u.id, `KYC verified for ${rows[0].partner_name}`]);

    return res.json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/partners/:id/assign-plan", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const partnerRow = await loadPartnerInScope(req, res, String(req.params.id));
    if (!partnerRow) return;
    const partner = [partnerRow];
    if (!partner[0]) return res.status(404).json({ error: "Partner not found" });

    if (partner[0].is_rmp) {
      await pool.query(`INSERT INTO compliance_audit_log (org_id, event_type, partner_id, user_id, event_description, severity) VALUES ($1, 'rmp_incentive_blocked', $2, $3, $4, 'critical')`,
        [u.orgId, req.params.id, u.id, `Attempted to assign incentive plan to RMP partner ${partner[0].partner_name}. BLOCKED per NMC Professional Conduct Regulations.`]);
      return res.status(403).json({ error: "Cannot assign incentive plans to Registered Medical Practitioners (RMP). This is a compliance violation per NMC regulations." });
    }

    const { plan_id } = req.body;
    const { rows: plan } = await pool.query("SELECT * FROM referral_incentive_plans WHERE id = $1 AND org_id = $2 AND is_active = TRUE", [plan_id, u.orgId]);
    if (!plan[0]) return res.status(404).json({ error: "Incentive plan not found" });

    await pool.query(`UPDATE referral_incentive_plans SET partner_id = $1 WHERE id = $2 AND org_id = $3`, [req.params.id, plan_id, u.orgId]);
    return res.json({ message: "Plan assigned successfully", partner: partner[0].partner_name, plan: plan[0].plan_name });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/referral/partners/:id/ledger", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!await loadPartnerInScope(req, res, String(req.params.id))) return;
    const { from_date, to_date } = req.query as any;
    let where = "partner_id = $1";
    const params: any[] = [req.params.id];
    let pi = 2;
    if (from_date) { where += ` AND transaction_date >= $${pi++}`; params.push(from_date); }
    if (to_date) { where += ` AND transaction_date <= $${pi++}`; params.push(to_date); }

    const { rows } = await pool.query(`SELECT * FROM referral_partner_ledger WHERE ${where} ORDER BY created_at DESC LIMIT 200`, params);
    const { rows: balance } = await pool.query(`SELECT COALESCE(SUM(credit_amount) - SUM(debit_amount), 0) as balance FROM referral_partner_ledger WHERE partner_id = $1`, [req.params.id]);
    res.json({ entries: rows, current_balance: parseFloat(balance[0].balance) });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/referral/partners/:id/dashboard", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!await loadPartnerInScope(req, res, String(req.params.id))) return;
    const pid = req.params.id;
    const [partnerQ, trendQ, healthQ, recentQ, anomalyQ, balanceQ] = await Promise.all([
      pool.query("SELECT * FROM referral_partners WHERE id = $1", [pid]),
      pool.query(`SELECT DATE_TRUNC('month', referral_date) as month, COUNT(*) as referrals, COALESCE(SUM(net_bill_amount),0) as revenue, COALESCE(SUM(total_incentive_net),0) as incentive FROM referral_transactions WHERE referred_by_partner_id = $1 AND referral_date >= CURRENT_DATE - INTERVAL '12 months' GROUP BY DATE_TRUNC('month', referral_date) ORDER BY month`, [pid]),
      pool.query("SELECT * FROM partner_health_scores WHERE partner_id = $1 ORDER BY score_month DESC LIMIT 1", [pid]),
      pool.query("SELECT * FROM referral_transactions WHERE referred_by_partner_id = $1 ORDER BY referral_date DESC LIMIT 10", [pid]),
      pool.query("SELECT * FROM referral_transactions WHERE referred_by_partner_id = $1 AND ai_anomaly_detected = TRUE ORDER BY created_at DESC LIMIT 5", [pid]),
      pool.query("SELECT COALESCE(SUM(credit_amount) - SUM(debit_amount), 0) as balance FROM referral_partner_ledger WHERE partner_id = $1", [pid])
    ]);
    res.json({
      partner: partnerQ.rows[0],
      monthly_trend: trendQ.rows,
      health_score: healthQ.rows[0] || null,
      recent_transactions: recentQ.rows,
      anomaly_flags: anomalyQ.rows,
      ledger_balance: parseFloat(balanceQ.rows[0].balance)
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// REFERRAL TRANSACTIONS
// ═══════════════════════════════════════════════════════

function generateReferralNumber(branchId: number): string {
  const year = new Date().getFullYear();
  const branchCode = `BR${String(branchId || 1).padStart(2, '0')}`; // tenant-leak-guard:allow cosmetic display code in referral number; tenant scoping enforced by caller
  const seq = Math.floor(Math.random() * 9999999) + 1;
  return `RT/${year}/${branchCode}/${String(seq).padStart(7, '0')}`;
}

router.post("/referral/incoming", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const b = req.body;
    const writeBranch = resolveWriteBranch(req, b.branch_id);
    if (!writeBranch) return res.status(403).json({ error: "No allowed branch for this operation" });
    if (!b.partner_id) { res.status(400).json({ error: "partner_id is required" }); return; }
    const partnerRow = await loadPartnerInScope(req, res, b.partner_id);
    if (!partnerRow) return;
    const refNum = generateReferralNumber(writeBranch);

    let noShowRisk = 20;
    const riskFactors: any = {};
    if (b.urgency === 'emergency') noShowRisk = 5;
    else if (b.urgency === 'urgent') noShowRisk = 15;
    else noShowRisk = 30;
    riskFactors.urgency = b.urgency;

    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/api/ai/query`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ module: "referral", task: "custom", clinicalContext: { clinical_text: b.clinical_summary || "" }, customPrompt: "Rate urgency of this referral: routine | urgent | emergency. Reply with ONE word only.", maxTokens: 10, temperature: 0.1 })
      });
      if (aiResp.ok) {
        const aiData: any = await aiResp.json();
        const detectedUrgency = aiData?.result?.text?.trim().toLowerCase();
        if (['routine','urgent','emergency'].includes(detectedUrgency) && detectedUrgency !== b.urgency) {
          riskFactors.ai_urgency_override = detectedUrgency;
        }
      }
    } catch {}

    const { rows } = await pool.query(`
      INSERT INTO referral_transactions (org_id, branch_id, referral_number, referral_direction, referred_by_partner_id, patient_id, visit_id, referral_date, referral_reason, clinical_summary, urgency, specialty_needed, referral_letter_source, raw_letter_text, ai_noshow_risk, ai_noshow_factors, created_by)
      VALUES ($1, $2, $3, 'incoming', $4, $5, $6, COALESCE($7, CURRENT_DATE), $8, $9, $10, $11, $12, $13, $14, $15, $16)
      RETURNING *
    `, [u.orgId, writeBranch, refNum, b.partner_id, b.patient_id, b.visit_id, b.referral_date, b.referral_reason, b.clinical_summary, b.urgency || 'routine', b.specialty_needed, b.referral_letter_source, b.raw_letter_text, noShowRisk, JSON.stringify(riskFactors), u.id]);

    await pool.query(`UPDATE referral_partners SET total_referrals_received = total_referrals_received + 1, last_referral_date = CURRENT_DATE, updated_at = NOW() WHERE id = $1`, [b.partner_id]);

    return res.status(201).json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/outgoing", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const b = req.body;
    const writeBranch = resolveWriteBranch(req, b.branch_id);
    if (!writeBranch) return res.status(403).json({ error: "No allowed branch for this operation" });
    if (b.partner_id) {
      const partnerRow = await loadPartnerInScope(req, res, b.partner_id);
      if (!partnerRow) return;
    }
    const refNum = generateReferralNumber(writeBranch);

    let aiDraft = "";
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/api/ai/query`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ module: "referral", task: "custom", clinicalContext: { reason: b.referral_reason, diagnosis: b.clinical_summary, urgency: b.urgency, to_doctor: b.referred_to_doctor_name, to_hospital: b.referred_to_hospital_name, to_department: b.referred_to_department }, customPrompt: "Generate a professional medical referral letter for an Indian hospital. Use formal clinical language. Include sections: reason for referral, relevant history, specific request. Format as a proper letter.", maxTokens: 512, temperature: 0.3 })
      });
      if (aiResp.ok) {
        const aiData: any = await aiResp.json();
        aiDraft = aiData?.result?.text || "";
      }
    } catch {}

    const { rows } = await pool.query(`
      INSERT INTO referral_transactions (org_id, branch_id, referral_number, referral_direction, referred_to_partner_id, referred_to_doctor_name, referred_to_hospital_name, referred_to_department, patient_id, visit_id, referral_date, referral_reason, clinical_summary, urgency, specialty_needed, created_by)
      VALUES ($1, $2, $3, 'outgoing', $4, $5, $6, $7, $8, $9, COALESCE($10, CURRENT_DATE), $11, $12, $13, $14, $15)
      RETURNING *
    `, [u.orgId, writeBranch, refNum, b.partner_id, b.referred_to_doctor_name, b.referred_to_hospital_name, b.referred_to_department, b.patient_id, b.visit_id, b.referral_date, b.referral_reason, b.clinical_summary, b.urgency || 'routine', b.specialty_needed, u.id]);

    if (aiDraft && b.patient_id) {
      await pool.query(`INSERT INTO referral_letters (org_id, referral_transaction_id, patient_id, to_doctor_name, to_hospital_name, to_department, reason_for_referral, clinical_summary, urgency, ai_generated, ai_draft, final_content) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE, $10, $10)`,
        [u.orgId, rows[0].id, b.patient_id, b.referred_to_doctor_name, b.referred_to_hospital_name, b.referred_to_department, b.referral_reason, b.clinical_summary, b.urgency || 'routine', aiDraft]);
    }

    if (b.partner_id) {
      await pool.query(`UPDATE referral_partners SET total_referrals_sent = total_referrals_sent + 1, last_referral_date = CURRENT_DATE, updated_at = NOW() WHERE id = $1`, [b.partner_id]);
    }

    return res.status(201).json({ ...rows[0], ai_letter_draft: aiDraft || null });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/internal", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const b = req.body;
    const writeBranch = resolveWriteBranch(req, b.branch_id);
    if (!writeBranch) return res.status(403).json({ error: "No allowed branch for this operation" });
    const refNum = generateReferralNumber(writeBranch);

    const { rows } = await pool.query(`
      INSERT INTO referral_transactions (org_id, branch_id, referral_number, referral_direction, referred_by_doctor_id, referred_to_dept_id, referred_to_internal_doctor_id, referred_to_department, patient_id, visit_id, referral_date, referral_reason, clinical_summary, urgency, specialty_needed, created_by)
      VALUES ($1, $2, $3, 'internal', $4, $5, $6, $7, $8, $9, CURRENT_DATE, $10, $11, $12, $13, $14)
      RETURNING *
    `, [u.orgId, writeBranch, refNum, b.referred_by_doctor_id || u.id, b.referred_to_dept_id, b.referred_to_internal_doctor_id, b.referred_to_department, b.patient_id, b.visit_id, b.referral_reason, b.clinical_summary, b.urgency || 'routine', b.specialty_needed, u.id]);

    return res.status(201).json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.get("/referral/transactions", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "rt");
    const { direction, status, partner_id, from_date, to_date, search, page = "1", limit = "20" } = req.query as any;
    const offset = (parseInt(page) - 1) * parseInt(limit);
    let where = bf.clause;
    const params = [...bf.params];
    let pi = params.length + 1;

    if (direction) { where += ` AND rt.referral_direction = $${pi++}`; params.push(direction); }
    if (status) { where += ` AND rt.incentive_status = $${pi++}`; params.push(status); }
    if (partner_id) { where += ` AND (rt.referred_by_partner_id = $${pi} OR rt.referred_to_partner_id = $${pi})`; params.push(partner_id); pi++; }
    if (from_date) { where += ` AND rt.referral_date >= $${pi++}`; params.push(from_date); }
    if (to_date) { where += ` AND rt.referral_date <= $${pi++}`; params.push(to_date); }
    if (search) { where += ` AND (rt.referral_number ILIKE $${pi} OR rt.referral_reason ILIKE $${pi} OR rt.specialty_needed ILIKE $${pi})`; params.push(`%${search}%`); pi++; }

    const countQ = await pool.query(`SELECT COUNT(*) FROM referral_transactions rt WHERE ${where}`, params);
    params.push(parseInt(limit), offset);
    const { rows } = await pool.query(`
      SELECT rt.*, 
        bp.partner_name as referred_by_name, bp.partner_code as referred_by_code, bp.partner_type as referred_by_type,
        tp.partner_name as referred_to_name, tp.partner_code as referred_to_code,
        p.first_name as patient_first_name, p.last_name as patient_last_name
      FROM referral_transactions rt
      LEFT JOIN referral_partners bp ON rt.referred_by_partner_id = bp.id
      LEFT JOIN referral_partners tp ON rt.referred_to_partner_id = tp.id
      LEFT JOIN patients p ON rt.patient_id = p.id
      WHERE ${where} ORDER BY rt.referral_date DESC, rt.id DESC LIMIT $${pi} OFFSET $${pi + 1}
    `, params);
    res.json({ transactions: rows, total: parseInt(countQ.rows[0].count), page: parseInt(page), limit: parseInt(limit) });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/referral/transactions/:id", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    if (!await loadTransactionInScope(req, res, String(req.params.id))) return;
    const { rows } = await pool.query(`
      SELECT rt.*, 
        bp.partner_name as referred_by_name, bp.partner_code as referred_by_code, bp.is_rmp as referred_by_is_rmp,
        tp.partner_name as referred_to_name, tp.partner_code as referred_to_code,
        p.first_name as patient_first_name, p.last_name as patient_last_name, p.phone as patient_phone
      FROM referral_transactions rt
      LEFT JOIN referral_partners bp ON rt.referred_by_partner_id = bp.id
      LEFT JOIN referral_partners tp ON rt.referred_to_partner_id = tp.id
      LEFT JOIN patients p ON rt.patient_id = p.id
      WHERE rt.id = $1
    `, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: "Transaction not found" });

    const letters = await pool.query("SELECT * FROM referral_letters WHERE referral_transaction_id = $1", [req.params.id]);
    return res.json({ transaction: rows[0], letters: letters.rows });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.put("/referral/transactions/:id/patient-arrived", requireAuth, requireRbac("referral",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await loadTransactionInScope(req, res, String(req.params.id))) return;
    const { rows } = await pool.query(`
      UPDATE referral_transactions SET patient_arrived = TRUE, patient_arrived_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *
    `, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: "Transaction not found" });
    return res.json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/transactions/:id/request-feedback", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    if (!await loadTransactionInScope(req, res, String(req.params.id))) return;
    const { rows } = await pool.query(`
      UPDATE referral_transactions SET feedback_requested = TRUE, feedback_requested_at = NOW(), feedback_reminder_count = feedback_reminder_count + 1, updated_at = NOW() WHERE id = $1 RETURNING *
    `, [req.params.id]);
    res.json(rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/transactions/:id/receive-feedback", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    if (!await loadTransactionInScope(req, res, String(req.params.id))) return;
    const { rows } = await pool.query(`
      UPDATE referral_transactions SET feedback_received = TRUE, feedback_received_at = NOW(), feedback_notes = $2, updated_at = NOW() WHERE id = $1 RETURNING *
    `, [req.params.id, req.body.feedback_notes]);
    res.json(rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// AI ENDPOINTS
// ═══════════════════════════════════════════════════════

router.post("/referral/ai/extract-letter", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { letter_text } = req.body;
    if (!letter_text) return res.status(400).json({ error: "letter_text required" });

    const bf = branchFilterRaw(req, "referral_partners", 2, "branch_id");
    const { rows: partners } = await pool.query(
      `SELECT id, partner_name, city FROM referral_partners WHERE is_active = TRUE AND org_id = $1 AND ${bf.clause} LIMIT 100`,
      [u.orgId, ...bf.params]
    );

    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/api/ai/query`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "referral", task: "custom",
          clinicalContext: { ocr_text: letter_text, known_partners: partners },
          customPrompt: `Extract structured data from this referral letter text. Return valid JSON only: {"patient_name":"","age":null,"gender":"","phone":"","diagnosis":"","urgency":"routine|urgent|emergency","specialty_needed":"","tests_done":[],"current_medications":[],"clinical_summary":"","referring_doctor_name":"","referring_clinic_name":"","referring_clinic_city":"","matched_partner_id":null,"confidence_score":0,"missing_fields":[],"completeness_score":0}`,
          maxTokens: 512, temperature: 0.1
        })
      });
      if (aiResp.ok) {
        const aiData: any = await aiResp.json();
        let extracted: any = {};
        try { extracted = JSON.parse(aiData?.result?.text || "{}"); } catch { extracted = { raw_ai_response: aiData?.result?.text }; }
        return res.json({ extracted, ai_available: true });
      }
    } catch {}

    return res.json({ extracted: { raw_text: letter_text, note: "AI service unavailable. Manual data entry required." }, ai_available: false });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/ai/detect-urgency", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { clinical_text } = req.body;
    if (!clinical_text) return res.status(400).json({ error: "clinical_text required" });

    const EMERGENCY_KW = ['chest pain','breathless','stroke','unconscious','seizure','bleeding','severe pain','acute abdomen','anaphylaxis','head injury','burns'];
    const URGENT_KW = ['urgent','asap','worsening','uncontrolled bp','high sugar','fever 5 days','diabetic foot','surgical consult'];
    const text = clinical_text.toLowerCase();

    if (EMERGENCY_KW.some((k: string) => text.includes(k))) return res.json({ urgency: 'emergency', method: 'keyword', confidence: 95 });
    if (URGENT_KW.some((k: string) => text.includes(k))) return res.json({ urgency: 'urgent', method: 'keyword', confidence: 90 });

    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/api/ai/query`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ module: "referral", task: "custom", clinicalContext: { clinical_text }, customPrompt: "Rate urgency of this referral: routine | urgent | emergency. Reply with ONE word only.", maxTokens: 10, temperature: 0.1 })
      });
      if (aiResp.ok) {
        const aiData: any = await aiResp.json();
        const u = aiData?.result?.text?.trim().toLowerCase() || 'routine';
        return res.json({ urgency: ['routine','urgent','emergency'].includes(u) ? u : 'routine', method: 'ai', confidence: 75 });
      }
    } catch {}

    return res.json({ urgency: 'routine', method: 'default', confidence: 50 });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/ai/match-specialist", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { specialty_needed, urgency, clinical_summary } = req.body;

    const { rows: doctors } = await pool.query(`
      SELECT u.id, u.full_name as name, u.department as specialty FROM users u WHERE u.role IN ('doctor','consultant') AND u.is_active = TRUE ORDER BY u.full_name LIMIT 50
    `);

    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/api/ai/query`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "referral", task: "custom",
          clinicalContext: { specialty_needed, urgency, clinical_summary, available_doctors: doctors },
          customPrompt: `Match this referral to the best available doctor. Return JSON: {"recommended_doctor_id":null,"recommendation_reason":"","confidence":0,"alternative_doctor_id":null}`,
          maxTokens: 256, temperature: 0.2
        })
      });
      if (aiResp.ok) {
        const aiData: any = await aiResp.json();
        let match: any = {};
        try { match = JSON.parse(aiData?.result?.text || "{}"); } catch { match = { raw: aiData?.result?.text }; }
        return res.json({ match, doctors, ai_available: true });
      }
    } catch {}

    const filtered = doctors.filter((d: any) => d.specialty?.toLowerCase().includes((specialty_needed || '').toLowerCase()));
    return res.json({
      match: { recommended_doctor_id: filtered[0]?.id || null, recommendation_reason: "Matched by specialty keyword", confidence: 60 },
      doctors: filtered.length > 0 ? filtered : doctors.slice(0, 5),
      ai_available: false
    });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/ai/predict-noshow", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { partner_id, urgency, patient_age, distance_km, appointment_date } = req.body;
    if (partner_id && !await loadPartnerInScope(req, res, partner_id)) return;
    let riskScore = 0;
    const factors: any = {};

    if (distance_km > 100) { riskScore += 20; factors.distance = 'high'; }
    else if (distance_km > 50) { riskScore += 10; factors.distance = 'medium'; }
    else factors.distance = 'low';

    if (urgency === 'routine') riskScore += 10;
    if (urgency === 'emergency') riskScore -= 20;
    factors.urgency = urgency;

    if (patient_age > 70) riskScore += 10;
    factors.age_risk = patient_age > 70 ? 'elevated' : 'normal';

    if (appointment_date) {
      const day = new Date(appointment_date).getDay();
      if (day === 0 || day === 6) { riskScore += 15; factors.weekend = true; }
    }

    if (partner_id) {
      const { rows } = await pool.query(`SELECT COUNT(*) as total, COUNT(*) FILTER (WHERE patient_arrived = TRUE) as arrived FROM referral_transactions WHERE referred_by_partner_id = $1`, [partner_id]);
      const showRate = rows[0].total > 0 ? (rows[0].arrived / rows[0].total) * 100 : 80;
      factors.partner_show_rate = showRate;
      if (showRate < 60) riskScore += 30;
      else if (showRate < 80) riskScore += 15;
    }

    riskScore = Math.min(Math.max(riskScore, 0), 100);
    res.json({
      risk_score: riskScore,
      risk_level: riskScore > 60 ? 'high' : riskScore > 35 ? 'medium' : 'low',
      factors,
      recommendation: riskScore > 60 ? 'Send proactive follow-up call + message to patient today' : riskScore > 35 ? 'Send appointment reminder 24 hours before' : 'Standard reminder sufficient'
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/ai/generate-letter", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/api/ai/query`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "referral", task: "custom",
          clinicalContext: {
            reason: b.reason, diagnosis: b.diagnosis, urgency: b.urgency,
            referring_doctor: b.referring_doctor, referring_hospital: b.referring_hospital,
            to_doctor: b.to_doctor, to_hospital: b.to_hospital, to_department: b.to_department,
            patient_age: b.patient_age, patient_gender: b.patient_gender,
            investigations_done: b.investigations_done, management_so_far: b.management_so_far
          },
          customPrompt: "Generate a professional medical referral letter for an Indian hospital. Use formal clinical language. Include all sections: reason for referral, relevant history, investigations done, management so far, specific request. Format as a proper letter with salutation and signature block.",
          maxTokens: 768, temperature: 0.3
        })
      });
      if (aiResp.ok) {
        const aiData: any = await aiResp.json();
        return res.json({ letter: aiData?.result?.text || "", ai_generated: true });
      }
    } catch {}

    const fallback = `Dear Dr. ${b.to_doctor || '[Doctor Name]'},\n\nRe: Referral for ${b.reason || 'Specialist Consultation'}\n\nI am referring the above patient for your expert opinion and management.\n\nClinical Summary: ${b.diagnosis || '[To be filled]'}\nUrgency: ${b.urgency || 'Routine'}\n\nKindly evaluate and advise.\n\nWith warm regards,\nDr. ${b.referring_doctor || '[Your Name]'}\n${b.referring_hospital || '[Hospital]'}`;
    return res.json({ letter: fallback, ai_generated: false });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/ai/detect-anomalies", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { partner_id } = req.body;
    if (!partner_id) { res.status(400).json({ error: "partner_id is required" }); return; }
    if (!await loadPartnerInScope(req, res, partner_id)) return;
    const flags: any[] = [];

    const { rows: recent } = await pool.query(`SELECT * FROM referral_transactions WHERE referred_by_partner_id = $1 AND referral_date >= CURRENT_DATE - INTERVAL '7 days'`, [partner_id]);
    if (recent.length >= 5) {
      flags.push({ flag_type: 'unusual_volume', description: `${recent.length} referrals in last 7 days`, severity: 'medium', recommended_action: 'Review referral pattern' });
    }

    const { rows: monthly } = await pool.query(`SELECT COUNT(*) as c FROM referral_transactions WHERE referred_by_partner_id = $1 AND referral_date >= DATE_TRUNC('month', CURRENT_DATE)`, [partner_id]);
    if (parseInt(monthly[0].c) > 20) {
      flags.push({ flag_type: 'volume_spike', description: `${monthly[0].c} referrals this month - significantly above average`, severity: 'low', recommended_action: 'Monitor pattern' });
    }

    const { rows: avgBill } = await pool.query(`SELECT AVG(gross_bill_amount) as avg FROM referral_transactions WHERE referred_by_partner_id = $1 AND gross_bill_amount > 0`, [partner_id]);
    const { rows: recentBills } = await pool.query(`SELECT gross_bill_amount FROM referral_transactions WHERE referred_by_partner_id = $1 AND gross_bill_amount > 0 ORDER BY created_at DESC LIMIT 3`, [partner_id]);
    const avg = parseFloat(avgBill[0]?.avg || 0);
    for (const rb of recentBills) {
      if (avg > 0 && parseFloat(rb.gross_bill_amount) > avg * 1.8) {
        flags.push({ flag_type: 'bill_inflation', description: `Recent bill Rs. ${parseFloat(rb.gross_bill_amount).toLocaleString('en-IN')} is 80%+ above average Rs. ${avg.toLocaleString('en-IN')}`, severity: 'medium', recommended_action: 'Verify billing before payment' });
        break;
      }
    }

    res.json({ anomaly_detected: flags.length > 0, flags, requires_review: flags.some(f => f.severity === 'high' || f.severity === 'medium') });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// INCENTIVE MANAGEMENT
// ═══════════════════════════════════════════════════════

router.get("/referral/incentive/pending", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "rt");
    const { rows } = await pool.query(`
      SELECT rt.*, rp.partner_name, rp.partner_code, rp.is_rmp,
        p.first_name as patient_first_name, p.last_name as patient_last_name
      FROM referral_transactions rt
      LEFT JOIN referral_partners rp ON rt.referred_by_partner_id = rp.id
      LEFT JOIN patients p ON rt.patient_id = p.id
      WHERE ${bf.clause} AND rt.incentive_status IN ('calculated','on_hold') AND rt.referral_direction = 'incoming'
      ORDER BY rt.referral_date DESC
    `, bf.params);
    res.json(rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/incentive/approve/:transactionId", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    if (!await loadTransactionInScope(req, res, String(req.params.transactionId))) return;
    const { rows: tx } = await pool.query("SELECT rt.*, rp.is_rmp FROM referral_transactions rt LEFT JOIN referral_partners rp ON rt.referred_by_partner_id = rp.id WHERE rt.id = $1", [req.params.transactionId]);
    if (!tx[0]) return res.status(404).json({ error: "Transaction not found" });

    if (tx[0].is_rmp) {
      await pool.query(`INSERT INTO compliance_audit_log (org_id, event_type, partner_id, user_id, event_description, severity) VALUES ($1, 'rmp_incentive_blocked', $2, $3, 'Attempted to approve incentive for RMP partner. BLOCKED.', 'critical')`,
        [u.orgId, tx[0].referred_by_partner_id, u.id]);
      return res.status(403).json({ error: "Cannot approve incentive for RMP partner" });
    }

    const { rows } = await pool.query(`
      UPDATE referral_transactions SET incentive_status = 'approved', incentive_approved_by = $2, incentive_approved_at = NOW(), updated_at = NOW() WHERE id = $1 RETURNING *
    `, [req.params.transactionId, u.id]);

    await pool.query(`INSERT INTO compliance_audit_log (org_id, event_type, referral_transaction_id, partner_id, user_id, event_description, severity) VALUES ($1, 'payment_approved', $2, $3, $4, $5, 'info')`,
      [u.orgId, rows[0].id, rows[0].referred_by_partner_id, u.id, `Incentive of Rs. ${rows[0].total_incentive_net} approved for referral ${rows[0].referral_number}`]);

    return res.json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/incentive/approve-bulk", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { transaction_ids } = req.body;
    if (!transaction_ids?.length) return res.status(400).json({ error: "transaction_ids required" });

    // Restrict to ids the caller may touch (org + branch scope).
    const bf = branchFilterRaw(req, "rt", 3, "branch_id");
    const scopedIdsQ = await pool.query(
      `SELECT rt.id FROM referral_transactions rt WHERE rt.id = ANY($1) AND rt.org_id = $2 AND ${bf.clause}`,
      [transaction_ids, u.orgId, ...bf.params],
    );
    const allowedIds = scopedIdsQ.rows.map((r: any) => r.id);
    if (allowedIds.length === 0) return res.json({ approved: 0, blocked_rmp: 0, blocked_ids: [], denied_out_of_scope: transaction_ids.length });

    const rmpCheck = await pool.query(`SELECT rt.id FROM referral_transactions rt JOIN referral_partners rp ON rt.referred_by_partner_id = rp.id WHERE rt.id = ANY($1) AND rp.is_rmp = TRUE`, [allowedIds]);
    const blockedIds = rmpCheck.rows.map((r: any) => r.id);
    const validIds = allowedIds.filter((id: number) => !blockedIds.includes(id));

    if (validIds.length > 0) {
      await pool.query(`UPDATE referral_transactions SET incentive_status = 'approved', incentive_approved_by = $2, incentive_approved_at = NOW(), updated_at = NOW() WHERE id = ANY($1) AND incentive_status IN ('calculated','on_hold')`, [validIds, u.id]);
    }

    return res.json({
      approved: validIds.length,
      blocked_rmp: blockedIds.length,
      blocked_ids: blockedIds,
      denied_out_of_scope: transaction_ids.length - allowedIds.length,
    });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.put("/referral/incentive/hold/:transactionId", requireAuth, requireRbac("referral",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await loadTransactionInScope(req, res, String(req.params.transactionId))) return;
    const { rows } = await pool.query(`UPDATE referral_transactions SET incentive_status = 'on_hold', notes = COALESCE(notes, '') || ' | HOLD: ' || $2, updated_at = NOW() WHERE id = $1 RETURNING *`, [req.params.transactionId, req.body.reason || 'No reason specified']);
    res.json(rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.put("/referral/incentive/dispute/:transactionId", requireAuth, requireRbac("referral",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!await loadTransactionInScope(req, res, String(req.params.transactionId))) return;
    const { rows } = await pool.query(`UPDATE referral_transactions SET incentive_status = 'disputed', notes = COALESCE(notes, '') || ' | DISPUTE: ' || $2, compliance_flag = 'disputed', updated_at = NOW() WHERE id = $1 RETURNING *`, [req.params.transactionId, req.body.dispute_reason || 'No reason specified']);
    res.json(rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// INCENTIVE PLANS
// ═══════════════════════════════════════════════════════

router.get("/referral/incentive-plans", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { rows } = await pool.query(`SELECT rip.*, rp.partner_name FROM referral_incentive_plans rip LEFT JOIN referral_partners rp ON rip.partner_id = rp.id WHERE rip.org_id = $1 ORDER BY rip.created_at DESC`, [u.orgId]);
    res.json(rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/incentive-plans", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const b = req.body;

    if (b.is_rmp_plan) return res.status(403).json({ error: "Cannot create incentive plans for RMP partners" });

    // Branch/org scope: when a specific partner is referenced, ensure caller can see it.
    if (b.partner_id != null) {
      const partner = await loadPartnerInScope(req, res, b.partner_id);
      if (!partner) return;
    }

    const { rows } = await pool.query(`
      INSERT INTO referral_incentive_plans (org_id, plan_name, plan_description, partner_type, partner_id, incentive_rules, milestone_bonuses, payment_cycle, tds_applicable, tds_section, tds_percent, effective_from, effective_to, legal_disclaimer, created_by)
      VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING *
    `, [u.orgId, b.plan_name, b.plan_description, b.partner_type, b.partner_id, JSON.stringify(b.incentive_rules || []), JSON.stringify(b.milestone_bonuses || []), b.payment_cycle || 'monthly', b.tds_applicable !== false, b.tds_section || '194H', b.tds_percent || 10, b.effective_from || new Date().toISOString().split('T')[0], b.effective_to, b.legal_disclaimer, u.id]);
    return res.status(201).json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// PAYMENT BATCHES
// ═══════════════════════════════════════════════════════

router.get("/referral/payments/batches", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const bf = branchFilter(req, "rpb");
    const { status, partner_id } = req.query as any;
    let where = bf.clause;
    const params = [...bf.params];
    let pi = params.length + 1;
    if (status) { where += ` AND rpb.status = $${pi++}`; params.push(status); }
    if (partner_id) { where += ` AND rpb.partner_id = $${pi++}`; params.push(partner_id); }

    const { rows } = await pool.query(`
      SELECT rpb.*, rp.partner_name, rp.partner_code
      FROM referral_payment_batches rpb
      LEFT JOIN referral_partners rp ON rpb.partner_id = rp.id
      WHERE ${where} ORDER BY rpb.created_at DESC
    `, params);
    res.json(rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/payments/create-batches", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const bf = branchFilterRaw(req, "", 2, "branch_id");
    const { rows: approved } = await pool.query(`
      SELECT referred_by_partner_id, branch_id, COUNT(*) as count,
        SUM(total_incentive_gross) as gross, SUM(tds_amount) as tds, SUM(total_incentive_net) as net,
        ARRAY_AGG(id) as ids
      FROM referral_transactions
      WHERE org_id = $1 AND incentive_status = 'approved' AND referred_by_partner_id IS NOT NULL
        AND ${bf.clause}
      GROUP BY referred_by_partner_id, branch_id
    `, [u.orgId, ...bf.params]);

    const batches = [];
    const now = new Date();
    const monthStr = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, '0')}`;

    for (const grp of approved) {
      const writeBranch = grp.branch_id ?? resolveWriteBranch(req, null);
      if (!writeBranch) continue;
      const batchNum = `RPB/${monthStr}/${String(Math.floor(Math.random() * 99999) + 1).padStart(5, '0')}`;
      const { rows } = await pool.query(`
        INSERT INTO referral_payment_batches (org_id, branch_id, batch_number, partner_id, batch_period_from, batch_period_to, transaction_ids, transaction_count, total_gross_incentive, total_tds_deducted, total_net_payable, status, prepared_by)
        VALUES ($1, $2, $3, $4, DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '1 month', DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '1 day', $5::jsonb, $6, $7, $8, $9, 'pending_approval', $10)
        RETURNING *
      `, [u.orgId, writeBranch, batchNum, grp.referred_by_partner_id, JSON.stringify(grp.ids), grp.count, grp.gross, grp.tds, grp.net, u.id]);
      batches.push(rows[0]);
    }

    res.json({ batches_created: batches.length, batches });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/payments/batches/:id/approve", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    if (!await loadPaymentBatchInScope(req, res, String(req.params.id))) return;
    const { rows } = await pool.query(`UPDATE referral_payment_batches SET status = 'approved', approved_by = $2, approved_at = NOW() WHERE id = $1 RETURNING *`, [req.params.id, u.id]);
    res.json(rows[0]);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.post("/referral/payments/batches/:id/mark-paid", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { payment_reference, payment_date } = req.body;
    const batchRow = await loadPaymentBatchInScope(req, res, String(req.params.id));
    if (!batchRow) return;
    const batch = [batchRow];

    await pool.query(`UPDATE referral_payment_batches SET status = 'paid', payment_reference = $2, payment_date = $3 WHERE id = $1`, [req.params.id, payment_reference, payment_date || new Date().toISOString().split('T')[0]]);

    const txIds = batch[0].transaction_ids || [];
    if (txIds.length > 0) {
      await pool.query(`UPDATE referral_transactions SET incentive_status = 'paid', payment_batch_id = $2, updated_at = NOW() WHERE id = ANY($1)`, [txIds, batch[0].id]);
    }

    const lastEntry = await pool.query("SELECT closing_balance FROM referral_partner_ledger WHERE partner_id = $1 ORDER BY created_at DESC LIMIT 1", [batch[0].partner_id]);
    const prevBalance = parseFloat(lastEntry.rows[0]?.closing_balance || 0);

    await pool.query(`INSERT INTO referral_partner_ledger (partner_id, org_id, entry_type, payment_batch_id, description, debit_amount, tds_amount, closing_balance, created_by) VALUES ($1, $2, 'debit', $3, $4, $5, $6, $7, $8)`,
      [batch[0].partner_id, u.orgId, batch[0].id, `Payment batch ${batch[0].batch_number} - Bank Transfer`, batch[0].total_net_payable, batch[0].total_tds_deducted, prevBalance - parseFloat(batch[0].total_net_payable), u.id]);

    await pool.query(`INSERT INTO compliance_audit_log (org_id, event_type, partner_id, user_id, event_description, severity) VALUES ($1, 'payment_approved', $2, $3, $4, 'info')`,
      [u.orgId, batch[0].partner_id, u.id, `Batch ${batch[0].batch_number} marked as paid. Reference: ${payment_reference}. Amount: Rs. ${batch[0].total_net_payable}`]);

    res.json({ message: "Batch marked as paid", batch_number: batch[0].batch_number });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/referral/payments/tds-report", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { financial_year } = req.query as any;
    const fy = financial_year || `${new Date().getFullYear() - 1}-${new Date().getFullYear()}`;
    const [fromYear] = fy.split('-');

    const { rows } = await pool.query(`
      SELECT rp.partner_name, rp.partner_code, rp.pan_number,
        COUNT(rt.id) as transaction_count,
        SUM(rt.total_incentive_gross) as total_gross,
        SUM(rt.tds_amount) as total_tds,
        SUM(rt.total_incentive_net) as total_net
      FROM referral_transactions rt
      JOIN referral_partners rp ON rt.referred_by_partner_id = rp.id
      WHERE rt.org_id = $1 AND rt.incentive_status = 'paid'
        AND rt.referral_date >= ($2 || '-04-01')::DATE
        AND rt.referral_date < (($2::INT + 1) || '-03-31')::DATE
      GROUP BY rp.id, rp.partner_name, rp.partner_code, rp.pan_number
      ORDER BY total_gross DESC
    `, [u.orgId, fromYear]);

    res.json({ financial_year: fy, entries: rows, total_tds: rows.reduce((s: number, r: any) => s + parseFloat(r.total_tds || 0), 0) });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// ANALYTICS & DASHBOARD
// ═══════════════════════════════════════════════════════

router.get("/referral/analytics/dashboard", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const orgId = u?.orgId ?? u?.org_id ?? 0;

    const [statsQ, topQ, pendingQ, healthDistQ, complianceQ, trendQ] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as this_month_total,
          COUNT(*) FILTER (WHERE referral_direction = 'incoming' AND referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as this_month_incoming,
          COUNT(*) FILTER (WHERE referral_direction = 'outgoing' AND referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as this_month_outgoing,
          COUNT(*) FILTER (WHERE referral_direction = 'internal' AND referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as this_month_internal,
          COALESCE(SUM(net_bill_amount) FILTER (WHERE referral_date >= DATE_TRUNC('month', CURRENT_DATE)), 0) as this_month_revenue,
          COALESCE(SUM(total_incentive_net) FILTER (WHERE incentive_status = 'paid' AND referral_date >= DATE_TRUNC('month', CURRENT_DATE)), 0) as this_month_incentive_paid,
          COALESCE(SUM(total_incentive_net) FILTER (WHERE incentive_status IN ('calculated','approved')), 0) as total_pending_incentive,
          COUNT(*) FILTER (WHERE ai_anomaly_detected = TRUE AND anomaly_reviewed = FALSE) as unreviewed_anomalies,
          COUNT(*) FILTER (WHERE patient_arrived = FALSE AND referral_direction = 'incoming' AND referral_date >= CURRENT_DATE - INTERVAL '30 days') as pending_arrivals,
          AVG(ai_noshow_risk) FILTER (WHERE referral_direction = 'incoming' AND referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as avg_noshow_risk
        FROM referral_transactions WHERE org_id = $1
      `, [orgId]),
      pool.query(`
        SELECT rp.id, rp.partner_name, rp.partner_type, rp.partner_health_score, rp.city,
          COUNT(rt.id) as referrals_this_month,
          COALESCE(SUM(rt.net_bill_amount), 0) as revenue_this_month
        FROM referral_partners rp
        LEFT JOIN referral_transactions rt ON rt.referred_by_partner_id = rp.id AND rt.referral_date >= DATE_TRUNC('month', CURRENT_DATE)
        WHERE rp.org_id = $1 AND rp.is_active = TRUE
        GROUP BY rp.id ORDER BY referrals_this_month DESC LIMIT 10
      `, [orgId]),
      pool.query(`SELECT SUM(total_net_payable) as amount, COUNT(*) as count FROM referral_payment_batches WHERE org_id = $1 AND status IN ('pending_approval','approved')`, [orgId]),
      pool.query(`
        SELECT 
          COUNT(*) FILTER (WHERE partner_health_score >= 80) as champion,
          COUNT(*) FILTER (WHERE partner_health_score >= 60 AND partner_health_score < 80) as active,
          COUNT(*) FILTER (WHERE partner_health_score >= 40 AND partner_health_score < 60) as at_risk,
          COUNT(*) FILTER (WHERE partner_health_score < 40) as dormant
        FROM referral_partners WHERE org_id = $1 AND is_active = TRUE
      `, [orgId]),
      pool.query(`SELECT * FROM compliance_audit_log WHERE org_id = $1 AND severity IN ('warning','critical') ORDER BY created_at DESC LIMIT 10`, [orgId]),
      pool.query(`
        SELECT DATE_TRUNC('month', referral_date) as month, 
          COUNT(*) FILTER (WHERE referral_direction = 'incoming') as incoming,
          COUNT(*) FILTER (WHERE referral_direction = 'outgoing') as outgoing,
          COALESCE(SUM(net_bill_amount), 0) as revenue
        FROM referral_transactions WHERE org_id = $1 AND referral_date >= CURRENT_DATE - INTERVAL '6 months'
        GROUP BY DATE_TRUNC('month', referral_date) ORDER BY month
      `, [orgId])
    ]);

    res.json({
      stats: statsQ.rows[0],
      top_partners: topQ.rows,
      pending_payments: pendingQ.rows[0],
      health_distribution: healthDistQ.rows[0],
      compliance_alerts: complianceQ.rows,
      monthly_trend: trendQ.rows
    });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/referral/analytics/partner-performance", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { rows } = await pool.query(`
      SELECT rp.id, rp.partner_name, rp.partner_code, rp.partner_type, rp.city, rp.partner_health_score, rp.is_rmp, rp.kyc_verified, rp.agreement_signed,
        COUNT(rt.id) as total_referrals,
        COUNT(rt.id) FILTER (WHERE rt.referral_date >= DATE_TRUNC('month', CURRENT_DATE)) as this_month,
        COALESCE(SUM(rt.net_bill_amount), 0) as total_revenue,
        COALESCE(SUM(rt.total_incentive_net) FILTER (WHERE rt.incentive_status = 'paid'), 0) as total_incentive_paid,
        CASE WHEN COALESCE(SUM(rt.total_incentive_net) FILTER (WHERE rt.incentive_status = 'paid'), 0) > 0 
          THEN ROUND(COALESCE(SUM(rt.net_bill_amount), 0) / NULLIF(SUM(rt.total_incentive_net) FILTER (WHERE rt.incentive_status = 'paid'), 0), 2)
          ELSE 0 END as roi,
        ROUND(AVG(CASE WHEN rt.patient_arrived THEN 100 ELSE 0 END)::numeric, 1) as show_rate
      FROM referral_partners rp
      LEFT JOIN referral_transactions rt ON rt.referred_by_partner_id = rp.id
      WHERE rp.org_id = $1 AND rp.is_active = TRUE
      GROUP BY rp.id ORDER BY total_revenue DESC
    `, [u.orgId]);
    res.json(rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

router.get("/referral/analytics/leakage", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { rows } = await pool.query(`
      SELECT specialty_needed, COUNT(*) as outgoing_count,
        COUNT(*) * 25000 as estimated_loss
      FROM referral_transactions
      WHERE org_id = $1 AND referral_direction = 'outgoing' AND referral_date >= CURRENT_DATE - INTERVAL '3 months'
      GROUP BY specialty_needed
      HAVING COUNT(*) >= 2
      ORDER BY outgoing_count DESC
    `, [u.orgId]);
    res.json({ leakage_items: rows, total_estimated_loss: rows.reduce((s: number, r: any) => s + parseInt(r.estimated_loss), 0) });
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// PATIENT LOYALTY
// ═══════════════════════════════════════════════════════

async function loadPatientInScope(req: Request, res: Response, patientId: number | string) {
  const u = getUser(req);
  const { rows } = await pool.query("SELECT id, registration_branch_id FROM patients WHERE id = $1 AND org_id = $2", [patientId, u.orgId]);
  if (!rows[0]) { res.status(404).json({ error: "Patient not found" }); return null; }
  if (!assertBranchAllowed(req, res, rows[0].registration_branch_id, { allowNull: true })) return null;
  return rows[0];
}

router.get("/referral/loyalty/:patientId", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    if (!await loadPatientInScope(req, res, String(req.params.patientId))) return;
    const { rows } = await pool.query("SELECT * FROM patient_loyalty WHERE patient_id = $1 AND org_id = $2", [req.params.patientId, u.orgId]);
    if (!rows[0]) return res.json({ patient_id: req.params.patientId, total_points: 0, available_points: 0, points_log: [] });
    return res.json(rows[0]);
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

router.post("/referral/loyalty/redeem", requireAuth, requireRbac("referral",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { patient_id, points_to_redeem, visit_id } = req.body;
    if (!patient_id) { res.status(400).json({ error: "patient_id is required" }); return; }
    if (!await loadPatientInScope(req, res, patient_id)) return;
    const { rows } = await pool.query("SELECT * FROM patient_loyalty WHERE patient_id = $1 AND org_id = $2", [patient_id, u.orgId]);
    if (!rows[0]) return res.status(404).json({ error: "Loyalty account not found" });
    if (rows[0].available_points < points_to_redeem) return res.status(400).json({ error: "Insufficient points" });

    const discount = points_to_redeem;
    const newLog = [...(rows[0].points_log || []), { date: new Date().toISOString(), event: 'redemption', points: -points_to_redeem, description: `Redeemed for Rs. ${discount} discount on visit ${visit_id}` }];

    const { rows: updated } = await pool.query(`
      UPDATE patient_loyalty SET redeemed_points = redeemed_points + $2, available_points = available_points - $2, points_log = $3::jsonb, updated_at = NOW() WHERE patient_id = $1 AND org_id = $4 RETURNING *
    `, [patient_id, points_to_redeem, JSON.stringify(newLog), u.orgId]);

    return res.json({ ...updated[0], discount_amount: discount });
  } catch (e: any) { return res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// COMPLIANCE AUDIT LOG
// ═══════════════════════════════════════════════════════

router.get("/referral/compliance/audit-log", requireAuth, requireRbac("referral",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = getUser(req);
    const { severity, event_type, page = "1", limit = "50" } = req.query as any;
    let where = "cal.org_id = $1";
    const params: any[] = [u.orgId];
    let pi = 2;
    if (severity) { where += ` AND cal.severity = $${pi++}`; params.push(severity); }
    if (event_type) { where += ` AND cal.event_type = $${pi++}`; params.push(event_type); }

    const offset = (parseInt(page) - 1) * parseInt(limit);
    params.push(parseInt(limit), offset);
    const { rows } = await pool.query(`
      SELECT cal.*, rp.partner_name FROM compliance_audit_log cal LEFT JOIN referral_partners rp ON cal.partner_id = rp.id WHERE ${where} ORDER BY cal.created_at DESC LIMIT $${pi} OFFSET $${pi + 1}
    `, params);
    res.json(rows);
  } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// ═══════════════════════════════════════════════════════
// PARTNER TYPES LIST
// ═══════════════════════════════════════════════════════

router.get("/referral/partner-types", requireAuth, requireRbac("referral",null,null,"view"), async (_req: Request, res: Response) => {
  res.json([
    { value: 'hospital', label: 'Hospital' },
    { value: 'clinic', label: 'Clinic' },
    { value: 'diagnostic_centre', label: 'Diagnostic Centre' },
    { value: 'corporate', label: 'Corporate' },
    { value: 'international_coordinator', label: 'International Coordinator' },
    { value: 'wellness_centre', label: 'Wellness Centre' },
    { value: 'ngo', label: 'NGO' },
    { value: 'insurance_aggregator', label: 'Insurance Aggregator' },
    { value: 'patient', label: 'Patient' },
    { value: 'doctor_gp', label: 'Doctor / GP' }
  ]);
});

export default router;
