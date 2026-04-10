import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

export async function seedGovernmentSchemes() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS pmjay_hbp_packages (
      id SERIAL PRIMARY KEY,
      package_code VARCHAR(30) NOT NULL,
      package_name VARCHAR(300) NOT NULL,
      specialty VARCHAR(100) NOT NULL,
      package_amount REAL NOT NULL DEFAULT 0,
      procedure_type VARCHAR(50),
      implant_included BOOLEAN DEFAULT false,
      pre_auth_required BOOLEAN DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const existing = await db.execute(sql`SELECT count(*) as cnt FROM pmjay_hbp_packages`);
  const hbpExists = Number((existing.rows[0] as Record<string, unknown>).cnt) > 0;

  if (!hbpExists) {
  const packages = [
    { code: "HBP-CAR-001", name: "Coronary Artery Bypass Graft (CABG) - Single Graft", specialty: "Cardiology & CTVS", amount: 120000, type: "surgical" },
    { code: "HBP-CAR-002", name: "Coronary Artery Bypass Graft (CABG) - Double Graft", specialty: "Cardiology & CTVS", amount: 170000, type: "surgical" },
    { code: "HBP-CAR-003", name: "Percutaneous Transluminal Coronary Angioplasty (PTCA) - Single Stent", specialty: "Cardiology & CTVS", amount: 120000, type: "interventional" },
    { code: "HBP-CAR-004", name: "Valve Replacement - Single Valve (Mechanical)", specialty: "Cardiology & CTVS", amount: 140000, type: "surgical" },
    { code: "HBP-CAR-005", name: "Permanent Pacemaker Implantation - Single Chamber", specialty: "Cardiology & CTVS", amount: 85000, type: "interventional" },
    { code: "HBP-CAR-006", name: "ASD/VSD Closure (Open Heart)", specialty: "Cardiology & CTVS", amount: 100000, type: "surgical" },
    { code: "HBP-CAR-007", name: "Coronary Angiography", specialty: "Cardiology & CTVS", amount: 12000, type: "diagnostic" },
    { code: "HBP-ORT-001", name: "Total Knee Replacement - Unilateral", specialty: "Orthopedics", amount: 80000, type: "surgical" },
    { code: "HBP-ORT-002", name: "Total Knee Replacement - Bilateral", specialty: "Orthopedics", amount: 130000, type: "surgical" },
    { code: "HBP-ORT-003", name: "Total Hip Replacement - Unilateral", specialty: "Orthopedics", amount: 80000, type: "surgical" },
    { code: "HBP-ORT-004", name: "Fracture Management - Femur (ORIF with Plate/Nail)", specialty: "Orthopedics", amount: 40000, type: "surgical" },
    { code: "HBP-ORT-005", name: "Spine Surgery - Single Level Discectomy", specialty: "Orthopedics", amount: 60000, type: "surgical" },
    { code: "HBP-ORT-006", name: "Arthroscopic Knee Surgery (ACL Repair)", specialty: "Orthopedics", amount: 50000, type: "surgical" },
    { code: "HBP-ONC-001", name: "Chemotherapy - Per Cycle (Standard Protocol)", specialty: "Oncology", amount: 12000, type: "medical" },
    { code: "HBP-ONC-002", name: "Radical Mastectomy with Axillary Clearance", specialty: "Oncology", amount: 35000, type: "surgical" },
    { code: "HBP-ONC-003", name: "Radiation Therapy - Full Course (25 Fractions)", specialty: "Oncology", amount: 50000, type: "radiotherapy" },
    { code: "HBP-ONC-004", name: "Radical Hysterectomy (Wertheim's)", specialty: "Oncology", amount: 40000, type: "surgical" },
    { code: "HBP-ONC-005", name: "Total Laryngectomy with Neck Dissection", specialty: "Oncology", amount: 60000, type: "surgical" },
    { code: "HBP-NEU-001", name: "Craniotomy for Tumor Excision", specialty: "Neurosurgery", amount: 100000, type: "surgical" },
    { code: "HBP-NEU-002", name: "VP Shunt for Hydrocephalus", specialty: "Neurosurgery", amount: 35000, type: "surgical" },
    { code: "HBP-NEU-003", name: "Cerebral Aneurysm Clipping", specialty: "Neurosurgery", amount: 120000, type: "surgical" },
    { code: "HBP-NEU-004", name: "Spinal Cord Tumor Excision", specialty: "Neurosurgery", amount: 90000, type: "surgical" },
    { code: "HBP-URO-001", name: "TURP (Prostate Surgery)", specialty: "Urology", amount: 25000, type: "surgical" },
    { code: "HBP-URO-002", name: "PCNL (Kidney Stone Removal)", specialty: "Urology", amount: 30000, type: "surgical" },
    { code: "HBP-URO-003", name: "Radical Nephrectomy", specialty: "Urology", amount: 50000, type: "surgical" },
    { code: "HBP-URO-004", name: "URSL (Ureteral Stone)", specialty: "Urology", amount: 18000, type: "surgical" },
    { code: "HBP-GAS-001", name: "Laparoscopic Cholecystectomy", specialty: "General Surgery", amount: 25000, type: "surgical" },
    { code: "HBP-GAS-002", name: "Appendectomy (Open/Laparoscopic)", specialty: "General Surgery", amount: 18000, type: "surgical" },
    { code: "HBP-GAS-003", name: "Hernia Repair (Inguinal - Laparoscopic)", specialty: "General Surgery", amount: 22000, type: "surgical" },
    { code: "HBP-GAS-004", name: "Thyroidectomy (Total)", specialty: "General Surgery", amount: 30000, type: "surgical" },
    { code: "HBP-GAS-005", name: "Colectomy (Partial/Total)", specialty: "General Surgery", amount: 50000, type: "surgical" },
    { code: "HBP-GAS-006", name: "Bariatric Surgery (Sleeve Gastrectomy)", specialty: "General Surgery", amount: 120000, type: "surgical" },
    { code: "HBP-OPH-001", name: "Cataract Surgery with IOL (Phacoemulsification)", specialty: "Ophthalmology", amount: 15000, type: "surgical" },
    { code: "HBP-OPH-002", name: "Vitrectomy", specialty: "Ophthalmology", amount: 40000, type: "surgical" },
    { code: "HBP-OPH-003", name: "Glaucoma Surgery (Trabeculectomy)", specialty: "Ophthalmology", amount: 20000, type: "surgical" },
    { code: "HBP-ENT-001", name: "Tympanoplasty", specialty: "ENT", amount: 20000, type: "surgical" },
    { code: "HBP-ENT-002", name: "FESS (Functional Endoscopic Sinus Surgery)", specialty: "ENT", amount: 25000, type: "surgical" },
    { code: "HBP-ENT-003", name: "Tonsillectomy", specialty: "ENT", amount: 12000, type: "surgical" },
    { code: "HBP-ENT-004", name: "Cochlear Implant", specialty: "ENT", amount: 600000, type: "surgical" },
    { code: "HBP-GYN-001", name: "Hysterectomy (Abdominal/Vaginal)", specialty: "Obstetrics & Gynaecology", amount: 30000, type: "surgical" },
    { code: "HBP-GYN-002", name: "Caesarean Section (LSCS)", specialty: "Obstetrics & Gynaecology", amount: 18000, type: "surgical" },
    { code: "HBP-GYN-003", name: "Normal Delivery (Institutional)", specialty: "Obstetrics & Gynaecology", amount: 9000, type: "medical" },
    { code: "HBP-PED-001", name: "Neonatal ICU Care (per day)", specialty: "Pediatrics", amount: 4000, type: "medical" },
    { code: "HBP-PED-002", name: "Congenital Heart Disease Repair", specialty: "Pediatrics", amount: 150000, type: "surgical" },
    { code: "HBP-PUL-001", name: "Bronchoscopy (Diagnostic/Therapeutic)", specialty: "Pulmonology", amount: 8000, type: "diagnostic" },
    { code: "HBP-PUL-002", name: "VATS (Video-Assisted Thoracic Surgery)", specialty: "Pulmonology", amount: 60000, type: "surgical" },
    { code: "HBP-NEP-001", name: "Dialysis (Hemodialysis - Per Session)", specialty: "Nephrology", amount: 2000, type: "medical" },
    { code: "HBP-NEP-002", name: "AV Fistula Creation", specialty: "Nephrology", amount: 12000, type: "surgical" },
    { code: "HBP-NEP-003", name: "Kidney Transplant (Live Donor)", specialty: "Nephrology", amount: 300000, type: "surgical" },
    { code: "HBP-DER-001", name: "Skin Grafting (Burns)", specialty: "Plastic Surgery", amount: 35000, type: "surgical" },
    { code: "HBP-DER-002", name: "Cleft Lip/Palate Repair", specialty: "Plastic Surgery", amount: 25000, type: "surgical" },
    { code: "HBP-GEN-001", name: "ICU Care (Medical - per day)", specialty: "General Medicine", amount: 4500, type: "medical" },
    { code: "HBP-GEN-002", name: "Dengue/Malaria Treatment Package", specialty: "General Medicine", amount: 10000, type: "medical" },
    { code: "HBP-GEN-003", name: "Snake Bite Treatment with Anti-Venom", specialty: "General Medicine", amount: 8000, type: "medical" },
    { code: "HBP-GEN-004", name: "COVID-19 Treatment (Moderate)", specialty: "General Medicine", amount: 15000, type: "medical" },
  ];

  for (const pkg of packages) {
    await db.execute(sql`
      INSERT INTO pmjay_hbp_packages (package_code, package_name, specialty, package_amount, procedure_type, pre_auth_required)
      VALUES (${pkg.code}, ${pkg.name}, ${pkg.specialty}, ${pkg.amount}, ${pkg.type}, true)
    `);
  }
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS cghs_ward_entitlements (
      id SERIAL PRIMARY KEY,
      pay_level VARCHAR(10) NOT NULL UNIQUE,
      ward_type VARCHAR(30) NOT NULL,
      room_rent_limit REAL NOT NULL,
      description VARCHAR(200),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const entitlementExists = await db.execute(sql`SELECT count(*) as cnt FROM cghs_ward_entitlements`);
  if (Number((entitlementExists.rows[0] as Record<string, unknown>).cnt) === 0) {
    const entitlements = [
      { level: "1", ward: "general", rent: 1000, desc: "Pay Level 1 - General Ward" },
      { level: "2", ward: "general", rent: 1000, desc: "Pay Level 2 - General Ward" },
      { level: "3", ward: "general", rent: 1000, desc: "Pay Level 3 - General Ward" },
      { level: "4", ward: "general", rent: 1000, desc: "Pay Level 4 - General Ward" },
      { level: "5", ward: "general", rent: 1000, desc: "Pay Level 5 - General Ward" },
      { level: "6", ward: "semi_private", rent: 2000, desc: "Pay Level 6 - Semi-Private Ward" },
      { level: "7", ward: "semi_private", rent: 2000, desc: "Pay Level 7 - Semi-Private Ward" },
      { level: "8", ward: "semi_private", rent: 2000, desc: "Pay Level 8 - Semi-Private Ward" },
      { level: "9", ward: "semi_private", rent: 3000, desc: "Pay Level 9 - Semi-Private Ward" },
      { level: "10", ward: "semi_private", rent: 3000, desc: "Pay Level 10 - Semi-Private Ward" },
      { level: "11", ward: "private", rent: 5000, desc: "Pay Level 11 - Private Ward" },
      { level: "12", ward: "private", rent: 5000, desc: "Pay Level 12 - Private Ward" },
      { level: "13", ward: "private", rent: 7500, desc: "Pay Level 13 - Private Ward" },
      { level: "13A", ward: "deluxe", rent: 7500, desc: "Pay Level 13A - Deluxe Ward" },
      { level: "14", ward: "deluxe", rent: 10000, desc: "Pay Level 14 - Deluxe Ward" },
    ];
    for (const e of entitlements) {
      await db.execute(sql`
        INSERT INTO cghs_ward_entitlements (pay_level, ward_type, room_rent_limit, description)
        VALUES (${e.level}, ${e.ward}, ${e.rent}, ${e.desc})
        ON CONFLICT (pay_level) DO NOTHING
      `);
    }
    console.log("[GovSchemes Seed] CGHS ward entitlement matrix seeded (15 pay levels)");
  }

  const defaultSchemes = [
    { code: "PMJAY", name: "Pradhan Mantri Jan Arogya Yojana (Ayushman Bharat)", type: "PMJAY", desc: "National health insurance scheme covering 10.74 crore families with ₹5 lakh coverage per family per year" },
    { code: "CGHS", name: "Central Government Health Scheme", type: "CGHS", desc: "Health scheme for central government employees and pensioners" },
    { code: "ECHS", name: "Ex-Servicemen Contributory Health Scheme", type: "ECHS", desc: "Health scheme for ex-servicemen and their dependents" },
    { code: "ESI", name: "Employees State Insurance Scheme", type: "ESI", desc: "Social security scheme for workers in the organized sector" },
    { code: "AAROGYASRI", name: "Dr. YSR Aarogyasri Health Care Trust", type: "State", desc: "Andhra Pradesh state health insurance scheme" },
    { code: "CMCHIS", name: "Chief Minister's Comprehensive Health Insurance Scheme", type: "State", desc: "Tamil Nadu state health insurance scheme" },
    { code: "MJPJAY", name: "Mahatma Jyotiba Phule Jan Arogya Yojana", type: "State", desc: "Maharashtra state health insurance scheme" },
    { code: "KARUNASREE", name: "Karunasree", type: "State", desc: "Kerala state health insurance scheme" },
  ];

  for (const s of defaultSchemes) {
    const exists = await db.execute(sql`
      SELECT id FROM government_schemes
      WHERE scheme_name = ${s.name} OR scheme_code = ${s.code}
        OR (scheme_type = ${s.code} AND scheme_code IS NULL)
        OR (scheme_name ILIKE ${'%' + s.code + '%'})
      LIMIT 1
    `);
    if ((exists.rows?.length || 0) === 0) {
      await db.execute(sql`
        INSERT INTO government_schemes (scheme_code, scheme_name, scheme_type, description, is_active, api_status)
        VALUES (${s.code}, ${s.name}, ${s.type}, ${s.desc}, true, 'disconnected')
      `);
    } else {
      const existingId = (exists.rows[0] as Record<string, unknown>).id;
      await db.execute(sql`
        UPDATE government_schemes SET
          scheme_code = COALESCE(scheme_code, ${s.code}),
          description = COALESCE(description, ${s.desc}),
          api_status = COALESCE(api_status, 'disconnected')
        WHERE id = ${existingId}
      `);
    }
  }
}
