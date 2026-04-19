import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

interface DbRow {
  id: number;
  cnt?: string;
  seq?: string;
  n?: string;
  patient_id?: number;
  [key: string]: unknown;
}

const SEED_TPA_NAMES = [
  "Medi Assist Insurance TPA Pvt. Ltd.",
  "Vidal Health Insurance TPA Pvt. Ltd.",
  "Paramount Health Services & Insurance TPA Pvt. Ltd.",
  "MDIndia Health Insurance TPA Pvt. Ltd.",
  "Health India Insurance TPA Services Pvt. Ltd.",
  "Raksha Health Insurance TPA Pvt. Ltd.",
  "Heritage Health Insurance TPA Pvt. Ltd.",
  "Good Health Insurance TPA Ltd.",
];

export async function ensurePreauthTables() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS preauth_requests (
      id SERIAL PRIMARY KEY,
      preauth_number VARCHAR(30) NOT NULL UNIQUE,
      admission_id INTEGER REFERENCES ipd_admissions(id),
      patient_id INTEGER NOT NULL REFERENCES patients(id),
      doctor_id INTEGER REFERENCES doctors(id),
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
  await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS preauth_seq START 1`);
}

function getRowId(row: DbRow): number {
  return Number(row.id);
}

function getRowCount(row: DbRow): number {
  return Number(row.cnt);
}

export async function seedTpaModule() {
  const marker = await db.execute(sql`SELECT count(*) as cnt FROM copay_rules WHERE condition_details LIKE '%Seed complete marker%'`);
  if (getRowCount(marker.rows[0] as DbRow) > 0) {
    console.log("[TPA Seed] Data already exists, skipping seed.");
    return;
  }

  console.log("[TPA Seed] Seeding insurance companies...");
  const insurers = [
    { name: "Star Health and Allied Insurance Co. Ltd.", type: "private_sector", gstin: "33AAACS4906R1Z3", pan: "AAACS4906R", address: "No.1, New Tank Street, Valluvar Kottam High Road, Nungambakkam, Chennai 600034" },
    { name: "ICICI Lombard General Insurance Co. Ltd.", type: "private_sector", gstin: "27AAACI3804G1ZB", pan: "AAACI3804G", address: "ICICI Lombard House, 414, Veer Savarkar Marg, Prabhadevi, Mumbai 400025" },
    { name: "HDFC ERGO General Insurance Co. Ltd.", type: "private_sector", gstin: "27AAACH2119R1ZJ", pan: "AAACH2119R", address: "1st Floor, HDFC House, 165-166, Backbay Reclamation, Mumbai 400020" },
    { name: "Bajaj Allianz General Insurance Co. Ltd.", type: "private_sector", gstin: "27AADCB2498A1ZW", pan: "AADCB2498A", address: "Bajaj Allianz House, Airport Road, Yerawada, Pune 411006" },
    { name: "Max Bupa Health Insurance Co. Ltd.", type: "private_sector", gstin: "07AAGCM4598R1ZE", pan: "AAGCM4598R", address: "Max House, 1 Dr. Jha Marg, Okhla Phase-III, New Delhi 110020" },
    { name: "New India Assurance Co. Ltd.", type: "public_sector", gstin: "27AAACN4391K1ZI", pan: "AAACN4391K", address: "87, M.G. Road, Fort, Mumbai 400001" },
    { name: "United India Insurance Co. Ltd.", type: "public_sector", gstin: "33AAACU2845F1ZG", pan: "AAACU2845F", address: "24, Whites Road, Royapettah, Chennai 600014" },
    { name: "Oriental Insurance Co. Ltd.", type: "public_sector", gstin: "07AAACO0198P1ZJ", pan: "AAACO0198P", address: "Oriental House, A-25/27, Asaf Ali Road, New Delhi 110002" },
    { name: "National Insurance Co. Ltd.", type: "public_sector", gstin: "19AABCN8415E1ZG", pan: "AABCN8415E", address: "3, Middleton Street, Kolkata 700071" },
    { name: "Care Health Insurance Ltd.", type: "private_sector", gstin: "06AABCR7641R1ZD", pan: "AABCR7641R", address: "SCO 12-13, Sector 34-A, Chandigarh 160034" },
  ];

  const insurerIds: number[] = [];
  for (const ins of insurers) {
    const existing = await db.execute(sql`SELECT id FROM insurance_companies WHERE company_name = ${ins.name} LIMIT 1`);
    if (existing.rows.length > 0) {
      insurerIds.push(getRowId(existing.rows[0] as DbRow));
    } else {
      const r = await db.execute(sql`
        INSERT INTO insurance_companies (company_name, company_type, gstin, pan, registered_address)
        VALUES (${ins.name}, ${ins.type}, ${ins.gstin}, ${ins.pan}, ${ins.address})
        RETURNING id
      `);
      insurerIds.push(getRowId(r.rows[0] as DbRow));
    }
  }

  console.log("[TPA Seed] Seeding TPA master entries...");
  const tpas = [
    { name: SEED_TPA_NAMES[0], type: "TPA", empNum: "TPA/IRDAI/001/2024", insurerIdx: 0, email: "preauth@mediassist.in", phone: "1800-209-3444", portal: "https://www.mediassistindia.com", claimsEmail: "claims@mediassist.in", claimsPhone: "1800-209-3444", escalationName: "Rajesh Kumar", escalationPhone: "+91 9876543210", escalationEmail: "escalation@mediassist.in", paymentDays: 30 },
    { name: SEED_TPA_NAMES[1], type: "TPA", empNum: "TPA/IRDAI/002/2024", insurerIdx: 1, email: "preauth@vidalhealth.com", phone: "1800-425-0606", portal: "https://www.vidalhealth.com", claimsEmail: "claims@vidalhealth.com", claimsPhone: "1800-425-0606", escalationName: "Priya Sharma", escalationPhone: "+91 9876543211", escalationEmail: "escalation@vidalhealth.com", paymentDays: 45 },
    { name: SEED_TPA_NAMES[2], type: "TPA", empNum: "TPA/IRDAI/003/2024", insurerIdx: 2, email: "preauth@paramounttpa.com", phone: "1800-233-7800", portal: "https://www.paramounttpa.com", claimsEmail: "claims@paramounttpa.com", claimsPhone: "1800-233-7800", escalationName: "Amit Patel", escalationPhone: "+91 9876543212", escalationEmail: "escalation@paramounttpa.com", paymentDays: 30 },
    { name: SEED_TPA_NAMES[3], type: "TPA", empNum: "TPA/IRDAI/004/2024", insurerIdx: 3, email: "preauth@maborong.com", phone: "1800-209-7800", portal: "https://www.maborong.com", claimsEmail: "claims@maborong.com", claimsPhone: "1800-209-7800", escalationName: "Sanjay Gupta", escalationPhone: "+91 9876543213", escalationEmail: "escalation@maborong.com", paymentDays: 30 },
    { name: SEED_TPA_NAMES[4], type: "TPA", empNum: "TPA/IRDAI/005/2024", insurerIdx: 4, email: "preauth@healthindia.in", phone: "1800-102-4488", portal: "https://www.healthindiatpa.com", claimsEmail: "claims@healthindia.in", claimsPhone: "1800-102-4488", escalationName: "Kavita Reddy", escalationPhone: "+91 9876543214", escalationEmail: "escalation@healthindia.in", paymentDays: 45 },
    { name: SEED_TPA_NAMES[5], type: "TPA", empNum: "TPA/IRDAI/006/2024", insurerIdx: 5, email: "preauth@rakshatpa.com", phone: "1800-209-0330", portal: "https://www.rakshatpa.com", claimsEmail: "claims@rakshatpa.com", claimsPhone: "1800-209-0330", escalationName: "Suresh Iyer", escalationPhone: "+91 9876543215", escalationEmail: "escalation@rakshatpa.com", paymentDays: 60 },
    { name: SEED_TPA_NAMES[6], type: "TPA", empNum: "TPA/IRDAI/007/2024", insurerIdx: 6, email: "preauth@heritagetpa.com", phone: "1800-233-6166", portal: "https://www.heritagehealthtpa.com", claimsEmail: "claims@heritagetpa.com", claimsPhone: "1800-233-6166", escalationName: "Meena Kapoor", escalationPhone: "+91 9876543216", escalationEmail: "escalation@heritagetpa.com", paymentDays: 30 },
    { name: SEED_TPA_NAMES[7], type: "TPA", empNum: "TPA/IRDAI/008/2024", insurerIdx: 7, email: "preauth@goodhealthtpa.com", phone: "1800-102-4477", portal: "https://www.goodhealthplan.com", claimsEmail: "claims@goodhealthtpa.com", claimsPhone: "1800-102-4477", escalationName: "Anand Verma", escalationPhone: "+91 9876543217", escalationEmail: "escalation@goodhealthtpa.com", paymentDays: 45 },
  ];

  const validFrom = "2024-01-01";
  const validTo = "2026-12-31";
  const tpaIds: number[] = [];

  for (const tpa of tpas) {
    const existing = await db.execute(sql`SELECT id FROM tpa_master WHERE tpa_name = ${tpa.name} LIMIT 1`);
    if (existing.rows.length > 0) {
      tpaIds.push(getRowId(existing.rows[0] as DbRow));
    } else {
      const r = await db.execute(sql`
        INSERT INTO tpa_master (insurance_company_id, tpa_name, tpa_type, empanelment_number, empanelment_date, valid_upto,
          preauth_email, preauth_phone, preauth_portal_url, claims_email, claims_phone,
          escalation_contact_name, escalation_phone, escalation_email,
          submission_mode, payment_cycle_days, tds_applicable, tds_rate_percent, gst_on_tds, status)
        VALUES (${insurerIds[tpa.insurerIdx]}, ${tpa.name}, ${tpa.type},
          ${tpa.empNum}, ${validFrom}, ${validTo},
          ${tpa.email}, ${tpa.phone}, ${tpa.portal},
          ${tpa.claimsEmail}, ${tpa.claimsPhone},
          ${tpa.escalationName}, ${tpa.escalationPhone}, ${tpa.escalationEmail},
          'online_portal', ${tpa.paymentDays}, true, ${10}, false, 'active')
        RETURNING id
      `);
      tpaIds.push(getRowId(r.rows[0] as DbRow));
    }
  }

  if (tpaIds.length !== tpas.length) {
    throw new Error(`[TPA Seed] Expected ${tpas.length} TPA IDs but got ${tpaIds.length}. Cannot proceed.`);
  }

  console.log("[TPA Seed] Seeding TPA contacts...");
  const contactsData = [
    { tpaIdx: 0, contacts: [
      { name: "Dr. Anita Deshmukh", designation: "Medical Director", dept: "preauth", phone: "+91 9812345001", email: "anita.deshmukh@mediassist.in", primary: true },
      { name: "Ravi Shankar", designation: "Claims Manager", dept: "claims", phone: "+91 9812345002", email: "ravi.shankar@mediassist.in", primary: false },
      { name: "Neha Joshi", designation: "Relationship Manager", dept: "claims", phone: "+91 9812345003", email: "neha.joshi@mediassist.in", primary: false },
    ]},
    { tpaIdx: 1, contacts: [
      { name: "Dr. Vikram Singh", designation: "Chief Medical Officer", dept: "preauth", phone: "+91 9812345004", email: "vikram.singh@vidalhealth.com", primary: true },
      { name: "Sneha Nair", designation: "Senior Claims Analyst", dept: "claims", phone: "+91 9812345005", email: "sneha.nair@vidalhealth.com", primary: false },
    ]},
    { tpaIdx: 2, contacts: [
      { name: "Dr. Ramesh Babu", designation: "Medical Head", dept: "preauth", phone: "+91 9812345006", email: "ramesh.babu@paramounttpa.com", primary: true },
      { name: "Sunita Rao", designation: "Claims Coordinator", dept: "claims", phone: "+91 9812345007", email: "sunita.rao@paramounttpa.com", primary: false },
      { name: "Manoj Kumar", designation: "IT Coordinator", dept: "claims", phone: "+91 9812345008", email: "manoj.kumar@paramounttpa.com", primary: false },
    ]},
    { tpaIdx: 3, contacts: [
      { name: "Dr. Lakshmi Menon", designation: "Medical Officer", dept: "preauth", phone: "+91 9812345009", email: "lakshmi.menon@maborong.com", primary: true },
      { name: "Karthik Rajan", designation: "Claims Head", dept: "claims", phone: "+91 9812345010", email: "karthik.rajan@maborong.com", primary: false },
    ]},
    { tpaIdx: 4, contacts: [
      { name: "Dr. Sunil Mehta", designation: "Medical Director", dept: "preauth", phone: "+91 9812345011", email: "sunil.mehta@healthindia.in", primary: true },
      { name: "Pallavi Desai", designation: "Claims Manager", dept: "claims", phone: "+91 9812345012", email: "pallavi.desai@healthindia.in", primary: false },
    ]},
    { tpaIdx: 5, contacts: [
      { name: "Dr. Arvind Khanna", designation: "CMO", dept: "preauth", phone: "+91 9812345013", email: "arvind.khanna@rakshatpa.com", primary: true },
      { name: "Deepa Krishnan", designation: "Senior Analyst", dept: "claims", phone: "+91 9812345014", email: "deepa.krishnan@rakshatpa.com", primary: false },
    ]},
    { tpaIdx: 6, contacts: [
      { name: "Dr. Pooja Agarwal", designation: "Medical Head", dept: "preauth", phone: "+91 9812345015", email: "pooja.agarwal@heritagetpa.com", primary: true },
      { name: "Vishal Sharma", designation: "Claims Lead", dept: "claims", phone: "+91 9812345016", email: "vishal.sharma@heritagetpa.com", primary: false },
      { name: "Asha Pillai", designation: "Operations Manager", dept: "claims", phone: "+91 9812345017", email: "asha.pillai@heritagetpa.com", primary: false },
    ]},
    { tpaIdx: 7, contacts: [
      { name: "Dr. Naveen Jain", designation: "Medical Officer", dept: "preauth", phone: "+91 9812345018", email: "naveen.jain@goodhealthtpa.com", primary: true },
      { name: "Rekha Gupta", designation: "Claims Analyst", dept: "claims", phone: "+91 9812345019", email: "rekha.gupta@goodhealthtpa.com", primary: false },
    ]},
  ];

  for (const cd of contactsData) {
    for (const c of cd.contacts) {
      const existing = await db.execute(sql`SELECT id FROM tpa_contacts WHERE tpa_id = ${tpaIds[cd.tpaIdx]} AND email = ${c.email} LIMIT 1`);
      if (existing.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO tpa_contacts (tpa_id, contact_name, designation, department, phone, email, is_primary)
          VALUES (${tpaIds[cd.tpaIdx]}, ${c.name}, ${c.designation}, ${c.dept}, ${c.phone}, ${c.email}, ${c.primary})
        `);
      }
    }
  }

  console.log("[TPA Seed] Seeding tariff rate cards and procedure rates...");
  const rateCardIds: number[] = [];
  const roomTypes = ["general", "semi_private"];
  const dailyRates = [2500, 4500];

  for (let i = 0; i < tpaIds.length; i++) {
    for (let j = 0; j < 2; j++) {
      const cardName = `${tpas[i].name.split(' ')[0]} - ${roomTypes[j]} Ward Tariff 2024-25`;
      const existing = await db.execute(sql`SELECT id FROM tariff_rate_cards WHERE card_name = ${cardName} LIMIT 1`);
      if (existing.rows.length > 0) {
        rateCardIds.push(getRowId(existing.rows[0] as DbRow));
      } else {
        const r = await db.execute(sql`
          INSERT INTO tariff_rate_cards (tpa_id, card_name, effective_from, effective_to, room_type, daily_rate, is_active)
          VALUES (${tpaIds[i]}, ${cardName}, ${validFrom}, ${validTo}, ${roomTypes[j]}, ${dailyRates[j]}, true)
          RETURNING id
        `);
        rateCardIds.push(getRowId(r.rows[0] as DbRow));
      }
    }
  }

  const procedures = [
    { name: "Coronary Artery Bypass Graft (CABG)", icd10: "I25.1", cpt: "33533", category: "surgical", rate: 180000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 10, implant: "separate" },
    { name: "Percutaneous Coronary Intervention (PCI/PTCA)", icd10: "I25.1", cpt: "92928", category: "surgical", rate: 150000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 5, implant: "separate" },
    { name: "Total Knee Replacement - Unilateral", icd10: "M17.1", cpt: "27447", category: "surgical", rate: 200000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 7, implant: "separate" },
    { name: "Total Hip Replacement - Unilateral", icd10: "M16.1", cpt: "27130", category: "surgical", rate: 220000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 7, implant: "separate" },
    { name: "Laparoscopic Cholecystectomy", icd10: "K80.2", cpt: "47562", category: "surgical", rate: 55000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 3, implant: "included" },
    { name: "Appendectomy (Laparoscopic)", icd10: "K35.8", cpt: "44970", category: "surgical", rate: 45000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 3, implant: "included" },
    { name: "Caesarean Section (LSCS)", icd10: "O82", cpt: "59510", category: "surgical", rate: 50000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 5, implant: "included" },
    { name: "Normal Delivery (Vaginal)", icd10: "O80", cpt: "59400", category: "medical", rate: 25000, room: true, pharmacy: true, consumables: false, doctorFee: true, maxStay: 3, implant: "included" },
    { name: "Cataract Surgery - Phacoemulsification with IOL", icd10: "H25.0", cpt: "66984", category: "surgical", rate: 35000, room: false, pharmacy: true, consumables: true, doctorFee: true, maxStay: 1, implant: "included" },
    { name: "Hernia Repair (Laparoscopic)", icd10: "K40.9", cpt: "49650", category: "surgical", rate: 55000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 3, implant: "separate" },
    { name: "TURP - Prostate Surgery", icd10: "N40", cpt: "52601", category: "surgical", rate: 60000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 4, implant: "included" },
    { name: "PCNL - Kidney Stone Removal", icd10: "N20.0", cpt: "50080", category: "surgical", rate: 75000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 4, implant: "included" },
    { name: "Spine Surgery - Lumbar Discectomy", icd10: "M51.1", cpt: "63030", category: "surgical", rate: 150000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 5, implant: "separate" },
    { name: "Hysterectomy (Abdominal)", icd10: "N80", cpt: "58150", category: "surgical", rate: 65000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 5, implant: "included" },
    { name: "Tympanoplasty", icd10: "H72.9", cpt: "69631", category: "surgical", rate: 40000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 3, implant: "included" },
    { name: "Dialysis - Hemodialysis (per session)", icd10: "N18.5", cpt: "90935", category: "medical", rate: 3000, room: false, pharmacy: true, consumables: true, doctorFee: false, maxStay: 0, implant: "included" },
    { name: "Chemotherapy (per cycle)", icd10: "C80", cpt: "96413", category: "medical", rate: 25000, room: false, pharmacy: true, consumables: true, doctorFee: true, maxStay: 1, implant: "included" },
    { name: "ICU Care (per day)", icd10: "R65.2", cpt: "99291", category: "medical", rate: 8000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 0, implant: "included" },
    { name: "Dengue Treatment Package", icd10: "A90", cpt: "99223", category: "medical", rate: 25000, room: true, pharmacy: true, consumables: false, doctorFee: true, maxStay: 5, implant: "included" },
    { name: "FESS - Sinus Surgery", icd10: "J32.9", cpt: "31254", category: "surgical", rate: 55000, room: true, pharmacy: true, consumables: true, doctorFee: true, maxStay: 2, implant: "included" },
  ];

  for (const rcId of rateCardIds) {
    const tpaIdx = Math.floor(rateCardIds.indexOf(rcId) / 2);
    const varianceFactor = 0.85 + (tpaIdx * 0.04);
    for (const proc of procedures) {
      const adjustedRate = Math.round(proc.rate * varianceFactor);
      const existing = await db.execute(sql`
        SELECT id FROM tariff_procedure_rates WHERE rate_card_id = ${rcId} AND procedure_name = ${proc.name} LIMIT 1
      `);
      if (existing.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO tariff_procedure_rates (rate_card_id, tpa_id, procedure_name, icd10_code, cpt_code, procedure_category,
            package_rate, includes_room, includes_pharmacy, includes_consumables, includes_doctor_fee, max_stay_days, implant_billing)
          VALUES (${rcId}, ${tpaIds[tpaIdx]}, ${proc.name}, ${proc.icd10}, ${proc.cpt}, ${proc.category},
            ${adjustedRate}, ${proc.room}, ${proc.pharmacy}, ${proc.consumables}, ${proc.doctorFee}, ${proc.maxStay || null}, ${proc.implant})
        `);
      }
    }
  }

  console.log("[TPA Seed] Seeding exclusion rules...");
  const exclusionTemplates = [
    { type: "procedure", name: "Cosmetic/Plastic Surgery (elective)", code: "EXC-001", reason: "Elective cosmetic procedures not covered under standard health insurance" },
    { type: "procedure", name: "Dental Treatment (non-accidental)", code: "EXC-002", reason: "Routine dental procedures excluded unless related to accident/injury" },
    { type: "procedure", name: "Infertility Treatment & IVF", code: "EXC-003", reason: "Infertility treatments not covered under standard policy" },
    { type: "item", name: "Vitamins & Nutritional Supplements", code: "EXC-004", reason: "Over-the-counter vitamins/supplements not payable" },
    { type: "item", name: "Personal Comfort Items (toiletries, tissues)", code: "EXC-005", reason: "Non-medical personal comfort items excluded" },
    { type: "procedure", name: "Weight Management / Bariatric Surgery", code: "EXC-006", reason: "Excluded unless medically necessary with BMI > 40" },
    { type: "item", name: "Registration & Admission Charges", code: "EXC-007", reason: "Administrative charges not payable by TPA" },
    { type: "procedure", name: "Self-inflicted Injuries", code: "EXC-008", reason: "Injuries due to self-harm or suicide attempt excluded" },
  ];

  for (let i = 0; i < tpaIds.length; i++) {
    const numExclusions = 5 + (i % 4);
    for (let j = 0; j < numExclusions && j < exclusionTemplates.length; j++) {
      const excl = exclusionTemplates[j];
      const existing = await db.execute(sql`
        SELECT id FROM tpa_exclusion_rules WHERE tpa_id = ${tpaIds[i]} AND item_code = ${excl.code} LIMIT 1
      `);
      if (existing.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO tpa_exclusion_rules (tpa_id, exclusion_type, item_name, item_code, exclusion_reason, is_absolute)
          VALUES (${tpaIds[i]}, ${excl.type}, ${excl.name}, ${excl.code}, ${excl.reason}, true)
        `);
      }
    }
  }

  console.log("[TPA Seed] Seeding sub-limit rules...");
  const sublimitTemplates = [
    { benefit: "room_rent", limitType: "per_day", value: 5000, appliesTo: "all", notes: "Maximum room rent per day for General Ward" },
    { benefit: "room_rent", limitType: "per_day", value: 10000, appliesTo: "specific_room_category", notes: "Maximum room rent per day for Private Ward" },
    { benefit: "icu_charges", limitType: "per_day", value: 10000, appliesTo: "all", notes: "ICU charges capped at Rs 10,000 per day" },
    { benefit: "consumables", limitType: "per_admission", value: 15000, appliesTo: "all", notes: "Consumables limited to Rs 15,000 per admission" },
    { benefit: "ambulance", limitType: "per_admission", value: 3000, appliesTo: "all", notes: "Ambulance charges limited to Rs 3,000 per admission" },
  ];

  for (let i = 0; i < tpaIds.length; i++) {
    const numSublimits = 3 + (i % 3);
    for (let j = 0; j < numSublimits && j < sublimitTemplates.length; j++) {
      const sl = sublimitTemplates[j];
      const adjustedValue = Math.round(sl.value * (0.9 + (i * 0.05)));
      const existing = await db.execute(sql`
        SELECT id FROM tpa_sublimit_rules WHERE tpa_id = ${tpaIds[i]} AND benefit_type = ${sl.benefit} AND applies_to = ${sl.appliesTo} LIMIT 1
      `);
      if (existing.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO tpa_sublimit_rules (tpa_id, benefit_type, limit_type, limit_value, applies_to, notes)
          VALUES (${tpaIds[i]}, ${sl.benefit}, ${sl.limitType}, ${adjustedValue}, ${sl.appliesTo}, ${sl.notes})
        `);
      }
    }
  }

  console.log("[TPA Seed] Seeding copay rules...");
  const copayTemplates = [
    { type: "fixed_percent", percent: 10, amount: null, appliesTo: "age_above_60", condition: "Applicable for policyholders aged 60+" },
    { type: "fixed_percent", percent: 20, amount: null, appliesTo: "room_upgrade", condition: "Copay on room upgrade beyond entitled category" },
    { type: "fixed_amount", percent: null, amount: 500, appliesTo: "specific_procedure", condition: "Fixed copay for emergency department procedures" },
    { type: "fixed_percent", percent: 15, amount: null, appliesTo: "specific_disease", condition: "Copay applicable after 2-year waiting period for PED" },
  ];

  for (let i = 0; i < tpaIds.length; i++) {
    const numCopays = 2 + (i % 3);
    for (let j = 0; j < numCopays && j < copayTemplates.length; j++) {
      const cp = copayTemplates[j];
      const existing = await db.execute(sql`
        SELECT id FROM copay_rules WHERE tpa_id = ${tpaIds[i]} AND applies_to = ${cp.appliesTo} LIMIT 1
      `);
      if (existing.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO copay_rules (tpa_id, copay_type, copay_percent, copay_amount, applies_to, condition_details)
          VALUES (${tpaIds[i]}, ${cp.type}, ${cp.percent}, ${cp.amount}, ${cp.appliesTo}, ${cp.condition})
        `);
      }
    }
  }

  console.log("[TPA Seed] Seeding corporate accounts and employees...");
  const corporates = [
    { name: "Tata Consultancy Services (TCS)", industry: "IT Services", hrName: "Priya Krishnamurthy", hrPhone: "+91 22 6778 9000", hrEmail: "hr.insurance@tcs.com", insurer: "Star Health", policy: "SH/GRP/2024/TCS/001", creditLimit: 5000000, outstanding: 1250000 },
    { name: "Infosys Ltd.", industry: "IT Services", hrName: "Anand Raghavan", hrPhone: "+91 80 2852 0261", hrEmail: "hr.benefits@infosys.com", insurer: "ICICI Lombard", policy: "IL/GRP/2024/INF/001", creditLimit: 4000000, outstanding: 800000 },
    { name: "Wipro Ltd.", industry: "IT Services", hrName: "Sunita Nambiar", hrPhone: "+91 80 2844 0011", hrEmail: "hr.insurance@wipro.com", insurer: "HDFC ERGO", policy: "HE/GRP/2024/WIP/001", creditLimit: 3500000, outstanding: 650000 },
    { name: "Reliance Industries Ltd.", industry: "Conglomerate", hrName: "Rajesh Bhardwaj", hrPhone: "+91 22 3555 5000", hrEmail: "hr.medical@ril.com", insurer: "Bajaj Allianz", policy: "BA/GRP/2024/RIL/001", creditLimit: 10000000, outstanding: 2500000 },
    { name: "Larsen & Toubro Ltd.", industry: "Engineering & Construction", hrName: "Deepak Malhotra", hrPhone: "+91 22 6752 5656", hrEmail: "hr.insurance@larsentoubro.com", insurer: "New India Assurance", policy: "NIA/GRP/2024/LNT/001", creditLimit: 4500000, outstanding: 1100000 },
  ];

  const corpIds: number[] = [];
  for (const corp of corporates) {
    const existing = await db.execute(sql`SELECT id FROM corporate_accounts WHERE company_name = ${corp.name} LIMIT 1`);
    if (existing.rows.length > 0) {
      corpIds.push(getRowId(existing.rows[0] as DbRow));
    } else {
      const r = await db.execute(sql`
        INSERT INTO corporate_accounts (company_name, industry, hr_contact_name, hr_phone, hr_email,
          insurance_provider, policy_number, policy_valid_upto, credit_limit, current_outstanding, payment_cycle_days, billing_cycle)
        VALUES (${corp.name}, ${corp.industry}, ${corp.hrName}, ${corp.hrPhone}, ${corp.hrEmail},
          ${corp.insurer}, ${corp.policy}, ${"2026-03-31"}, ${corp.creditLimit}, ${corp.outstanding}, ${30}, 'monthly')
        RETURNING id
      `);
      corpIds.push(getRowId(r.rows[0] as DbRow));
    }
  }

  const employeeTemplates = [
    [
      { empId: "TCS-EMP-10001", name: "Arjun Menon", designation: "Senior Software Engineer", dob: "1990-05-15", sumInsured: 500000 },
      { empId: "TCS-EMP-10002", name: "Divya Sharma", designation: "Product Manager", dob: "1988-11-22", sumInsured: 500000 },
      { empId: "TCS-EMP-10003", name: "Rohan Gupta", designation: "Financial Analyst", dob: "1992-03-10", sumInsured: 500000 },
      { empId: "TCS-EMP-10004", name: "Meera Iyer", designation: "HR Business Partner", dob: "1985-07-28", sumInsured: 750000 },
    ],
    [
      { empId: "INF-EMP-20001", name: "Vikash Patel", designation: "Cloud Architect", dob: "1987-09-14", sumInsured: 500000 },
      { empId: "INF-EMP-20002", name: "Sneha Reddy", designation: "Data Scientist", dob: "1993-01-05", sumInsured: 500000 },
      { empId: "INF-EMP-20003", name: "Amit Kumar", designation: "Operations Lead", dob: "1984-12-18", sumInsured: 500000 },
    ],
    [
      { empId: "WIP-EMP-30001", name: "Pradeep Nair", designation: "DevOps Engineer", dob: "1991-06-30", sumInsured: 400000 },
      { empId: "WIP-EMP-30002", name: "Lakshmi Venkatesh", designation: "QA Lead", dob: "1989-08-12", sumInsured: 400000 },
      { empId: "WIP-EMP-30003", name: "Siddharth Jain", designation: "Software Engineer", dob: "1995-02-25", sumInsured: 400000 },
    ],
    [
      { empId: "RIL-EMP-40001", name: "Ashok Mehta", designation: "Plant Manager", dob: "1980-04-20", sumInsured: 1000000 },
      { empId: "RIL-EMP-40002", name: "Rashmi Bose", designation: "Category Head", dob: "1986-10-08", sumInsured: 1000000 },
      { empId: "RIL-EMP-40003", name: "Nitin Agarwal", designation: "Network Engineer", dob: "1994-07-16", sumInsured: 750000 },
      { empId: "RIL-EMP-40004", name: "Kavita Thakur", designation: "CFO Office", dob: "1982-01-30", sumInsured: 1500000 },
      { empId: "RIL-EMP-40005", name: "Suresh Patil", designation: "Field Supervisor", dob: "1978-11-11", sumInsured: 750000 },
    ],
    [
      { empId: "LNT-EMP-50001", name: "Ramakrishnan S.", designation: "Project Director", dob: "1975-03-22", sumInsured: 750000 },
      { empId: "LNT-EMP-50002", name: "Pooja Saxena", designation: "Systems Engineer", dob: "1990-09-05", sumInsured: 500000 },
      { empId: "LNT-EMP-50003", name: "Harish Namboodiri", designation: "Technical Lead", dob: "1988-05-18", sumInsured: 500000 },
    ],
  ];

  for (let i = 0; i < corpIds.length; i++) {
    for (const emp of employeeTemplates[i]) {
      const existing = await db.execute(sql`
        SELECT id FROM corporate_employees WHERE corporate_account_id = ${corpIds[i]} AND employee_id = ${emp.empId} LIMIT 1
      `);
      if (existing.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO corporate_employees (corporate_account_id, employee_id, employee_name, designation,
            date_of_birth, sum_insured)
          VALUES (${corpIds[i]}, ${emp.empId}, ${emp.name}, ${emp.designation},
            ${emp.dob}, ${emp.sumInsured})
        `);
      }
    }
  }

  console.log("[TPA Seed] Seeding pre-authorization requests...");
  const patientResult = await db.execute(sql`SELECT id FROM patients ORDER BY id LIMIT 10`);
  const patientIds = patientResult.rows.map((r) => Number((r as DbRow).id));

  const doctorResult = await db.execute(sql`SELECT id FROM doctors ORDER BY id LIMIT 5`);
  const doctorIds = doctorResult.rows.map((r) => Number((r as DbRow).id));

  // Pull branch_id alongside id/patient so that downstream preauth/insurance
  // bill seed rows can be tagged with the admission's branch (keeps multi-
  // branch report queries honest without relying on the bootstrap backfill).
  const admissionBranchCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='ipd_admissions' AND column_name='branch_id'
  `);
  const admissionResult = admissionBranchCol.rows.length > 0
    ? await db.execute(sql`SELECT id, patient_id, branch_id FROM ipd_admissions ORDER BY id LIMIT 10`)
    : await db.execute(sql`SELECT id, patient_id, NULL::int AS branch_id FROM ipd_admissions ORDER BY id LIMIT 10`);
  const admissions = admissionResult.rows.map((r) => ({
    id: Number((r as DbRow).id),
    patientId: Number((r as DbRow).patient_id),
    branchId: (r as DbRow).branch_id != null ? Number((r as DbRow).branch_id) : null,
  }));

  // Patient-level fallback branch in case the admission row predates branch_id.
  const patientBranchById = new Map<number, number | null>();
  if (patientIds.length > 0) {
    const patientBranchRows = await db.execute(sql`
      SELECT id, registration_branch_id FROM patients
      WHERE id IN (${sql.join(patientIds.map(id => sql`${id}`), sql`, `)})
    `);
    for (const r of patientBranchRows.rows) {
      patientBranchById.set(
        Number((r as DbRow).id),
        (r as DbRow).registration_branch_id != null
          ? Number((r as DbRow).registration_branch_id)
          : null,
      );
    }
  }

  // Default branch as last-resort fallback so seed rows are never null when at
  // least one branch exists.
  const defaultBranchRow = await db.execute(sql`
    SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1
  `);
  const defaultBranchId = defaultBranchRow.rows.length > 0
    ? Number((defaultBranchRow.rows[0] as DbRow).id)
    : null;

  function resolveBranchId(admBranch: number | null, patId: number): number | null {
    if (admBranch != null) return admBranch;
    const fromPatient = patientBranchById.get(patId);
    if (fromPatient != null) return fromPatient;
    return defaultBranchId;
  }

  if (patientIds.length > 0 && admissions.length > 0) {
    await ensurePreauthTables();

    const preauthData: Array<{
      patIdx: number; admIdx: number; tpaIdx: number; doctIdx: number;
      status: string; type: string; admType: string; estCost: number;
      room: string; roomRate: number; los: number; policy: string;
      procedures: Array<{ name: string; cptCode: string; icd10Code: string; estimatedCost: number; tpaRate: number; category: string }>;
      denialReason?: string; denialCategory?: string;
    }> = [
      { patIdx: 0, admIdx: 0, tpaIdx: 0, doctIdx: 0, status: "approved", type: "initial", admType: "planned", estCost: 180000, room: "semi_private", roomRate: 4500, los: 7, policy: "SH/IND/2024/100001", procedures: [{ name: "CABG", cptCode: "33533", icd10Code: "I25.1", estimatedCost: 180000, tpaRate: 153000, category: "surgical" }] },
      { patIdx: 1, admIdx: 1, tpaIdx: 1, doctIdx: 1, status: "submitted", type: "initial", admType: "emergency", estCost: 55000, room: "general", roomRate: 2500, los: 3, policy: "IL/IND/2024/200001", procedures: [{ name: "Appendectomy", cptCode: "44970", icd10Code: "K35.8", estimatedCost: 45000, tpaRate: 40500, category: "surgical" }] },
      { patIdx: 2, admIdx: 2, tpaIdx: 2, doctIdx: 2, status: "denied", type: "initial", admType: "planned", estCost: 200000, room: "private", roomRate: 8000, los: 7, policy: "HE/IND/2024/300001", procedures: [{ name: "Total Knee Replacement", cptCode: "27447", icd10Code: "M17.1", estimatedCost: 200000, tpaRate: 186000, category: "surgical" }], denialReason: "Pre-existing condition waiting period not completed (12 months remaining)", denialCategory: "waiting_period" },
      { patIdx: 3, admIdx: 3, tpaIdx: 3, doctIdx: 0, status: "query_raised", type: "initial", admType: "planned", estCost: 65000, room: "semi_private", roomRate: 4500, los: 5, policy: "BA/IND/2024/400001", procedures: [{ name: "Hysterectomy", cptCode: "58150", icd10Code: "N80", estimatedCost: 65000, tpaRate: 60000, category: "surgical" }] },
      { patIdx: 4, admIdx: 4, tpaIdx: 4, doctIdx: 1, status: "draft", type: "initial", admType: "planned", estCost: 35000, room: "general", roomRate: 2500, los: 1, policy: "MB/IND/2024/500001", procedures: [{ name: "Cataract Surgery", cptCode: "66984", icd10Code: "H25.0", estimatedCost: 35000, tpaRate: 31500, category: "surgical" }] },
    ];

    const preauthIds: number[] = [];
    for (let i = 0; i < preauthData.length; i++) {
      const pa = preauthData[i];
      const patId = patientIds[pa.patIdx % patientIds.length];
      const adm = admissions[pa.admIdx % admissions.length];
      const admId = adm?.id || null;
      const docId = doctorIds[pa.doctIdx % doctorIds.length] || null;
      const branchId = resolveBranchId(adm?.branchId ?? null, patId);

      const seqResult = await db.execute(sql`SELECT nextval('preauth_seq') as seq`);
      const seq = Number((seqResult.rows[0] as DbRow).seq || 1);
      const preauthNumber = `PA/2025/HQ/${String(seq).padStart(4, "0")}`;

      const statusLog = [
        { status: "draft", timestamp: new Date(Date.now() - (10 - i) * 86400000).toISOString(), user: "system", notes: "Pre-auth request created" },
      ];
      if (pa.status !== "draft") {
        statusLog.push({ status: "submitted", timestamp: new Date(Date.now() - (9 - i) * 86400000).toISOString(), user: "billing_desk", notes: "Submitted to TPA" });
      }
      if (pa.status === "approved") {
        statusLog.push({ status: "approved", timestamp: new Date(Date.now() - (7 - i) * 86400000).toISOString(), user: "tpa_system", notes: "Approved by TPA" });
      }
      if (pa.status === "denied") {
        statusLog.push({ status: "denied", timestamp: new Date(Date.now() - (7 - i) * 86400000).toISOString(), user: "tpa_system", notes: pa.denialReason || "Denied" });
      }
      if (pa.status === "query_raised") {
        statusLog.push({ status: "query_raised", timestamp: new Date(Date.now() - (8 - i) * 86400000).toISOString(), user: "tpa_system", notes: "Query raised by TPA" });
      }

      const submittedAt = pa.status !== "draft" ? new Date(Date.now() - (9 - i) * 86400000).toISOString() : null;

      const r = await db.execute(sql`
        INSERT INTO preauth_requests (preauth_number, admission_id, patient_id, doctor_id, branch_id, tpa_id,
          policy_number, request_type, admission_type, status,
          diagnosis_codes, procedures, estimated_cost, room_type, room_charges_per_day, expected_los,
          submission_mode, submitted_at, submitted_by, notes, status_log,
          denial_reason, denial_category)
        VALUES (${preauthNumber}, ${admId}, ${patId}, ${docId}, ${branchId}, ${tpaIds[pa.tpaIdx]},
          ${pa.policy}, ${pa.type}, ${pa.admType}, ${pa.status},
          ${JSON.stringify(pa.procedures.map(p => ({ code: p.icd10Code, description: p.name })))},
          ${JSON.stringify(pa.procedures)},
          ${pa.estCost}, ${pa.room}, ${pa.roomRate}, ${pa.los},
          'online_portal', ${submittedAt}, ${submittedAt ? 'billing_desk' : null},
          ${"Sample pre-auth for " + pa.procedures[0].name},
          ${JSON.stringify(statusLog)},
          ${pa.denialReason || null}, ${pa.denialCategory || null})
        ON CONFLICT (preauth_number) DO NOTHING
        RETURNING id
      `);
      if (r.rows.length > 0) {
        preauthIds.push(getRowId(r.rows[0] as DbRow));
      }
    }

    if (preauthIds[0]) {
      const existingApproval = await db.execute(sql`SELECT id FROM preauth_approvals WHERE preauth_id = ${preauthIds[0]} LIMIT 1`);
      if (existingApproval.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO preauth_approvals (preauth_id, approval_type, approved_amount, approved_items,
            approval_number, valid_from, valid_to, remarks, recorded_by)
          VALUES (${preauthIds[0]}, 'full', ${153000},
            ${JSON.stringify([{ name: "CABG", requestedAmount: 180000, approvedAmount: 153000, remarks: "Approved at package rate" }])},
            ${"APR/2025/0001"}, ${new Date(Date.now() - 7 * 86400000).toISOString()}, ${new Date(Date.now() + 30 * 86400000).toISOString()},
            'Approved as per package rate. Room upgrade charges to be borne by patient.', 'tpa_medical_officer')
        `);
      }
    }

    if (preauthIds[3]) {
      const existingQueries = await db.execute(sql`SELECT id FROM preauth_queries WHERE preauth_id = ${preauthIds[3]} LIMIT 1`);
      if (existingQueries.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO preauth_queries (preauth_id, query_text, query_from, response_deadline, status)
          VALUES (${preauthIds[3]},
            'Please provide latest ultrasound report and endometrial biopsy report to confirm medical necessity for hysterectomy.',
            'tpa', ${new Date(Date.now() + 3 * 86400000).toISOString()}, 'pending')
        `);
        await db.execute(sql`
          INSERT INTO preauth_queries (preauth_id, query_text, query_from, response_deadline, response_text, response_date, responded_by, status)
          VALUES (${preauthIds[3]},
            'Please confirm if the patient has been on conservative management for at least 6 months before recommending surgery.',
            'tpa', ${new Date(Date.now() - 1 * 86400000).toISOString()},
            'Patient has been on hormonal therapy for 8 months with no improvement. Conservative management details attached.',
            ${new Date(Date.now() - 0.5 * 86400000).toISOString()}, 'dr_consulting', 'responded')
        `);
      }
    }

    console.log("[TPA Seed] Seeding claim submissions...");
    await db.execute(sql`CREATE SEQUENCE IF NOT EXISTS claim_number_seq START 1`);

    const claimData = [
      { patIdx: 0, admIdx: 0, tpaIdx: 0, preauthIdx: 0, status: "settled", amount: 185000, billAmount: 195000, tpaPayable: 153000, patientPayable: 42000 },
      { patIdx: 1, admIdx: 1, tpaIdx: 1, preauthIdx: 1, status: "submitted", amount: 52000, billAmount: 52000, tpaPayable: 42000, patientPayable: 10000 },
      { patIdx: 2, admIdx: 2, tpaIdx: 2, preauthIdx: null as number | null, status: "under_processing", amount: 210000, billAmount: 220000, tpaPayable: 186000, patientPayable: 34000 },
      { patIdx: 3, admIdx: 3, tpaIdx: 3, preauthIdx: 3, status: "query_raised", amount: 72000, billAmount: 72000, tpaPayable: 60000, patientPayable: 12000 },
      { patIdx: 4, admIdx: 4, tpaIdx: 4, preauthIdx: 4, status: "partially_approved", amount: 38000, billAmount: 38000, tpaPayable: 31500, patientPayable: 6500 },
    ];

    const claimIds: number[] = [];
    for (let i = 0; i < claimData.length; i++) {
      const cd = claimData[i];
      const patId = patientIds[cd.patIdx % patientIds.length];
      const adm = admissions[cd.admIdx % admissions.length];
      const admId = adm?.id || null;
      const branchId = resolveBranchId(adm?.branchId ?? null, patId);

      const billNumber = `INS/2025/${String(i + 1).padStart(4, "0")}`;
      const billStatus = cd.status === "settled" ? "settled" : (cd.status === "partially_approved" ? "submitted" : "draft");

      const existingBill = await db.execute(sql`SELECT id FROM insurance_bills WHERE bill_number = ${billNumber} LIMIT 1`);
      let billId: number;
      if (existingBill.rows.length > 0) {
        billId = getRowId(existingBill.rows[0] as DbRow);
      } else {
        const billR = await db.execute(sql`
          INSERT INTO insurance_bills (admission_id, patient_id, branch_id, bill_number, bill_type, billing_mode, status,
            tpa_id, policy_number, total_billed_amount, tpa_payable_amount, patient_payable_amount,
            approved_amount, settlement_amount, created_by)
          VALUES (${admId || 1}, ${patId}, ${branchId}, ${billNumber}, 'final', 'cashless', ${billStatus},
            ${tpaIds[cd.tpaIdx]}, ${"POL/2024/" + String(i + 1).padStart(3, "0")},
            ${cd.billAmount}, ${cd.tpaPayable}, ${cd.patientPayable},
            ${cd.tpaPayable}, ${cd.status === "settled" ? cd.tpaPayable : 0}, 'seed_system')
          RETURNING id
        `);
        billId = getRowId(billR.rows[0] as DbRow);

        const billItems = [
          { category: "room", name: "Room Charges - Semi Private Ward", qty: 5, unitRate: 4500, gross: 22500 },
          { category: "procedure", name: procedures[i % procedures.length].name, qty: 1, unitRate: cd.tpaPayable * 0.6, gross: cd.tpaPayable * 0.6 },
          { category: "pharmacy", name: "Pharmacy Charges", qty: 1, unitRate: cd.billAmount * 0.15, gross: cd.billAmount * 0.15 },
          { category: "consumable", name: "Consumables & Disposables", qty: 1, unitRate: cd.billAmount * 0.1, gross: cd.billAmount * 0.1 },
          { category: "investigation", name: "Investigations & Diagnostics", qty: 1, unitRate: cd.billAmount * 0.08, gross: cd.billAmount * 0.08 },
        ];

        for (const item of billItems) {
          const tpaPay = Math.round(item.gross * (cd.tpaPayable / cd.billAmount));
          const patPay = Math.round(item.gross - tpaPay);
          await db.execute(sql`
            INSERT INTO insurance_bill_items (bill_id, admission_id, charge_date, charge_source, item_category,
              item_name, quantity, unit_rate, gross_amount, tpa_payable, patient_payable)
            VALUES (${billId}, ${admId || 1}, NOW(), 'billing', ${item.category},
              ${item.name}, ${item.qty}, ${item.unitRate}, ${item.gross}, ${tpaPay}, ${patPay})
          `);
        }
      }

      const seqR = await db.execute(sql`SELECT nextval('claim_number_seq') as n`);
      const claimNum = `CLM/2025/${String((seqR.rows[0] as DbRow).n).padStart(4, "0")}`;

      const submissionDate = new Date(Date.now() - (15 - i * 3) * 86400000).toISOString().split("T")[0];

      const claimR = await db.execute(sql`
        INSERT INTO claim_submissions (claim_number, admission_id, patient_id, tpa_id,
          insurance_bill_id, preauth_id, submission_type, claim_amount, status,
          submission_date)
        VALUES (${claimNum}, ${admId || 1}, ${patId}, ${tpaIds[cd.tpaIdx]},
          ${billId}, ${cd.preauthIdx !== null ? preauthIds[cd.preauthIdx] : null},
          'cashless_final', ${cd.amount}, ${cd.status},
          ${submissionDate})
        ON CONFLICT (claim_number) DO NOTHING
        RETURNING id
      `);
      if (claimR.rows.length > 0) {
        claimIds.push(getRowId(claimR.rows[0] as DbRow));
      }
    }

    if (claimIds[3]) {
      const existingClaimQueries = await db.execute(sql`SELECT id FROM claim_queries WHERE claim_id = ${claimIds[3]} LIMIT 1`);
      if (existingClaimQueries.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO claim_queries (claim_id, query_source, query_text, query_type, status)
          VALUES (${claimIds[3]}, 'TPA',
            'Please provide itemized pharmacy bills and investigation reports for verification.',
            'documentation', 'open')
        `);
        await db.execute(sql`
          INSERT INTO claim_queries (claim_id, query_source, query_text, query_type,
            response_text, response_submitted_at, status)
          VALUES (${claimIds[3]}, 'TPA',
            'Clarification required on the number of ICU days billed vs actual ICU stay records.',
            'financial', 'ICU stay was 3 days as per ICU records attached. Billing corrected accordingly.',
            ${new Date(Date.now() - 2 * 86400000).toISOString()}, 'responded')
        `);
      }
    }

    if (claimIds[0]) {
      const existingSettlement0 = await db.execute(sql`SELECT id FROM claim_settlements WHERE claim_id = ${claimIds[0]} LIMIT 1`);
      if (existingSettlement0.rows.length === 0) {
        const netSettled = 145000;
        await db.execute(sql`
          INSERT INTO claim_settlements (claim_id, settlement_date, payment_mode, utr_number,
            bank_name, gross_settlement_amount, tds_deducted, tds_rate, net_amount_received,
            total_deductions)
          VALUES (${claimIds[0]}, ${new Date(Date.now() - 5 * 86400000).toISOString().split("T")[0]},
            'NEFT', 'UTR20250001234567', 'HDFC Bank',
            ${153000}, ${8000}, ${10}, ${netSettled}, ${8000})
        `);
      }
    }

    if (claimIds[4]) {
      const existingSettlement4 = await db.execute(sql`SELECT id FROM claim_settlements WHERE claim_id = ${claimIds[4]} LIMIT 1`);
      if (existingSettlement4.rows.length === 0) {
        const netPartial = 25000;
        await db.execute(sql`
          INSERT INTO claim_settlements (claim_id, settlement_date, payment_mode, utr_number,
            bank_name, gross_settlement_amount, tds_deducted, tds_rate, net_amount_received,
            total_deductions)
          VALUES (${claimIds[4]}, ${new Date(Date.now() - 3 * 86400000).toISOString().split("T")[0]},
            'NEFT', 'UTR20250009876543', 'ICICI Bank',
            ${28000}, ${3000}, ${10}, ${netPartial}, ${3000})
        `);
      }
    }
  } else {
    console.log("[TPA Seed] No patients/admissions found. Master data seeded; preauth/claim workflow data skipped.");
  }

  await db.execute(sql`
    INSERT INTO copay_rules (tpa_id, copay_type, copay_percent, copay_amount, applies_to, condition_details)
    VALUES (${tpaIds[0]}, 'fixed_amount', null, 0, 'all', 'Seed complete marker - do not delete')
  `);

  const counts = await db.execute(sql`
    SELECT
      (SELECT count(*) FROM insurance_companies) as insurers,
      (SELECT count(*) FROM tpa_master) as tpas,
      (SELECT count(*) FROM tpa_contacts) as contacts,
      (SELECT count(*) FROM tariff_rate_cards) as rate_cards,
      (SELECT count(*) FROM tariff_procedure_rates) as proc_rates,
      (SELECT count(*) FROM tpa_exclusion_rules) as exclusions,
      (SELECT count(*) FROM tpa_sublimit_rules) as sublimits,
      (SELECT count(*) FROM copay_rules) as copays,
      (SELECT count(*) FROM corporate_accounts) as corps,
      (SELECT count(*) FROM corporate_employees) as employees,
      (SELECT count(*) FROM preauth_requests) as preauths,
      (SELECT count(*) FROM claim_submissions) as claims
  `);
  const c = counts.rows[0] as Record<string, unknown>;
  console.log(`[TPA Seed] Complete: ${c.insurers} insurers, ${c.tpas} TPAs, ${c.contacts} contacts, ${c.rate_cards} rate cards, ${c.proc_rates} procedure rates, ${c.exclusions} exclusions, ${c.sublimits} sublimits, ${c.copays} copays, ${c.corps} corporates, ${c.employees} employees, ${c.preauths} preauths, ${c.claims} claims`);
}
