import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";

const router = Router();

async function bootstrapProcedureMaster() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS procedure_master (
      id SERIAL PRIMARY KEY,
      org_id INTEGER DEFAULT 1,
      branch_id INTEGER,
      department VARCHAR(100) NOT NULL,
      procedure_name VARCHAR(255) NOT NULL,
      procedure_code VARCHAR(50),
      icd10_code VARCHAR(20),
      category VARCHAR(50) NOT NULL DEFAULT 'other',
      sub_category VARCHAR(100),
      default_cost NUMERIC DEFAULT 0,
      duration_minutes INTEGER DEFAULT 30,
      anaesthesia_type VARCHAR(50) DEFAULT 'none',
      requires_consent BOOLEAN DEFAULT true,
      requires_admission BOOLEAN DEFAULT false,
      complexity VARCHAR(20) DEFAULT 'moderate',
      gender_specific VARCHAR(10),
      age_group VARCHAR(50),
      is_active BOOLEAN DEFAULT true,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);

  await pool.query(`CREATE INDEX IF NOT EXISTS idx_procedure_master_dept ON procedure_master(department)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_procedure_master_active ON procedure_master(is_active)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_procedure_master_name ON procedure_master(procedure_name)`);

  // Phase 2c: drop legacy DEFAULT 1 on org_id from existing installs.
  await pool.query(`ALTER TABLE procedure_master ALTER COLUMN org_id DROP DEFAULT`);

  const { rows } = await pool.query(`SELECT COUNT(*) as cnt FROM procedure_master`);
  if (parseInt(rows[0].cnt) === 0) {
    await seedProcedureMaster();
  }
}

async function seedProcedureMaster() {
  const procedures = [
    // General Surgery
    { department: "General Surgery", procedure_name: "Appendectomy (Open)", procedure_code: "44950", icd10_code: "K35", category: "surgical", default_cost: 25000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Appendectomy (Laparoscopic)", procedure_code: "44970", icd10_code: "K35", category: "surgical", default_cost: 45000, duration_minutes: 45, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Laparoscopic Cholecystectomy", procedure_code: "47562", icd10_code: "K80", category: "surgical", default_cost: 55000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Open Cholecystectomy", procedure_code: "47600", icd10_code: "K80", category: "surgical", default_cost: 40000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Inguinal Hernia Repair (Open)", procedure_code: "49505", icd10_code: "K40", category: "surgical", default_cost: 30000, duration_minutes: 60, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Inguinal Hernia Repair (Laparoscopic)", procedure_code: "49650", icd10_code: "K40", category: "surgical", default_cost: 55000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Umbilical Hernia Repair", procedure_code: "49585", icd10_code: "K42", category: "surgical", default_cost: 25000, duration_minutes: 45, anaesthesia_type: "spinal", requires_admission: true, complexity: "simple" },
    { department: "General Surgery", procedure_name: "Incision and Drainage of Abscess", procedure_code: "10060", icd10_code: "L02", category: "surgical", default_cost: 5000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "General Surgery", procedure_name: "Excision of Lipoma", procedure_code: "11400", icd10_code: "D17", category: "surgical", default_cost: 8000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "General Surgery", procedure_name: "Excision of Sebaceous Cyst", procedure_code: "11420", icd10_code: "L72", category: "surgical", default_cost: 6000, duration_minutes: 25, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "General Surgery", procedure_name: "Hemorrhoidectomy", procedure_code: "46250", icd10_code: "K64", category: "surgical", default_cost: 20000, duration_minutes: 45, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Fistulectomy / Fistulotomy", procedure_code: "46270", icd10_code: "K60", category: "surgical", default_cost: 18000, duration_minutes: 40, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate" },
    { department: "General Surgery", procedure_name: "Mastectomy (Simple)", procedure_code: "19303", icd10_code: "C50", category: "surgical", default_cost: 60000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "General Surgery", procedure_name: "Thyroidectomy (Total)", procedure_code: "60240", icd10_code: "E04", category: "surgical", default_cost: 70000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "General Surgery", procedure_name: "Wound Suturing", procedure_code: "12001", icd10_code: "T14.1", category: "surgical", default_cost: 2000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "General Surgery", procedure_name: "Foreign Body Removal (Soft Tissue)", procedure_code: "10120", icd10_code: "T14", category: "surgical", default_cost: 3000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },

    // Orthopedics
    { department: "Orthopedics", procedure_name: "Total Knee Replacement (Unilateral)", procedure_code: "27447", icd10_code: "M17", category: "surgical", default_cost: 250000, duration_minutes: 120, anaesthesia_type: "spinal", requires_admission: true, complexity: "complex" },
    { department: "Orthopedics", procedure_name: "Total Hip Replacement (Unilateral)", procedure_code: "27130", icd10_code: "M16", category: "surgical", default_cost: 280000, duration_minutes: 150, anaesthesia_type: "spinal", requires_admission: true, complexity: "complex" },
    { department: "Orthopedics", procedure_name: "ACL Reconstruction (Arthroscopic)", procedure_code: "29888", icd10_code: "S83.5", category: "surgical", default_cost: 120000, duration_minutes: 90, anaesthesia_type: "spinal", requires_admission: true, complexity: "complex" },
    { department: "Orthopedics", procedure_name: "Fracture Fixation - ORIF (Long Bone)", procedure_code: "27236", icd10_code: "S72", category: "surgical", default_cost: 80000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Orthopedics", procedure_name: "Closed Reduction and Casting", procedure_code: "25600", icd10_code: "S52", category: "therapeutic", default_cost: 5000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Orthopedics", procedure_name: "Knee Arthroscopy (Diagnostic)", procedure_code: "29870", icd10_code: "M23", category: "diagnostic", default_cost: 40000, duration_minutes: 45, anaesthesia_type: "spinal", requires_admission: false, complexity: "moderate" },
    { department: "Orthopedics", procedure_name: "Meniscectomy (Arthroscopic)", procedure_code: "29881", icd10_code: "M23.3", category: "surgical", default_cost: 60000, duration_minutes: 60, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate" },
    { department: "Orthopedics", procedure_name: "Carpal Tunnel Release", procedure_code: "64721", icd10_code: "G56.0", category: "surgical", default_cost: 20000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Orthopedics", procedure_name: "Trigger Finger Release", procedure_code: "26055", icd10_code: "M65.3", category: "surgical", default_cost: 10000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Orthopedics", procedure_name: "Spinal Fusion (Lumbar)", procedure_code: "22612", icd10_code: "M43", category: "surgical", default_cost: 350000, duration_minutes: 180, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Orthopedics", procedure_name: "Lumbar Discectomy", procedure_code: "63030", icd10_code: "M51", category: "surgical", default_cost: 150000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Orthopedics", procedure_name: "Intra-articular Injection (Joint)", procedure_code: "20610", icd10_code: "M25", category: "therapeutic", default_cost: 3000, duration_minutes: 10, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },

    // Ophthalmology
    { department: "Ophthalmology", procedure_name: "Cataract Surgery - Phacoemulsification with IOL", procedure_code: "66984", icd10_code: "H25", category: "surgical", default_cost: 30000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Ophthalmology", procedure_name: "Cataract Surgery - SICS with IOL", procedure_code: "66982", icd10_code: "H25", category: "surgical", default_cost: 15000, duration_minutes: 40, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Ophthalmology", procedure_name: "Pterygium Excision with Graft", procedure_code: "65426", icd10_code: "H11.0", category: "surgical", default_cost: 12000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Ophthalmology", procedure_name: "Trabeculectomy (Glaucoma)", procedure_code: "66170", icd10_code: "H40", category: "surgical", default_cost: 25000, duration_minutes: 45, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Ophthalmology", procedure_name: "Vitrectomy (Posterior)", procedure_code: "67036", icd10_code: "H43", category: "surgical", default_cost: 80000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Ophthalmology", procedure_name: "Retinal Detachment Repair - Scleral Buckle", procedure_code: "67107", icd10_code: "H33", category: "surgical", default_cost: 60000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Ophthalmology", procedure_name: "LASIK / PRK (Refractive Surgery)", procedure_code: "65760", icd10_code: "H52", category: "surgical", default_cost: 40000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Ophthalmology", procedure_name: "Chalazion Excision", procedure_code: "67800", icd10_code: "H00.1", category: "surgical", default_cost: 3000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Ophthalmology", procedure_name: "Intravitreal Injection (Anti-VEGF)", procedure_code: "67028", icd10_code: "H35", category: "therapeutic", default_cost: 15000, duration_minutes: 10, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Ophthalmology", procedure_name: "DCR (Dacryocystorhinostomy)", procedure_code: "68720", icd10_code: "H04.5", category: "surgical", default_cost: 20000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },

    // ENT (Otorhinolaryngology)
    { department: "ENT", procedure_name: "Tonsillectomy", procedure_code: "42826", icd10_code: "J35.1", category: "surgical", default_cost: 18000, duration_minutes: 30, anaesthesia_type: "general", requires_admission: true, complexity: "simple" },
    { department: "ENT", procedure_name: "Adenoidectomy", procedure_code: "42830", icd10_code: "J35.2", category: "surgical", default_cost: 15000, duration_minutes: 25, anaesthesia_type: "general", requires_admission: true, complexity: "simple" },
    { department: "ENT", procedure_name: "Septoplasty", procedure_code: "30520", icd10_code: "J34.2", category: "surgical", default_cost: 25000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "ENT", procedure_name: "FESS (Functional Endoscopic Sinus Surgery)", procedure_code: "31254", icd10_code: "J32", category: "surgical", default_cost: 40000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "ENT", procedure_name: "Tympanoplasty", procedure_code: "69631", icd10_code: "H72", category: "surgical", default_cost: 35000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "ENT", procedure_name: "Mastoidectomy", procedure_code: "69601", icd10_code: "H70", category: "surgical", default_cost: 45000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "ENT", procedure_name: "Myringotomy with Tube Insertion", procedure_code: "69436", icd10_code: "H65", category: "surgical", default_cost: 10000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "ENT", procedure_name: "Microlaryngoscopy", procedure_code: "31535", icd10_code: "J38", category: "diagnostic", default_cost: 15000, duration_minutes: 30, anaesthesia_type: "general", requires_admission: false, complexity: "moderate" },
    { department: "ENT", procedure_name: "Rhinoplasty (Functional)", procedure_code: "30400", icd10_code: "J34", category: "surgical", default_cost: 50000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "ENT", procedure_name: "Foreign Body Removal (Ear/Nose/Throat)", procedure_code: "69200", icd10_code: "T16", category: "therapeutic", default_cost: 2000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },

    // Cardiology
    { department: "Cardiology", procedure_name: "Coronary Angiography (Diagnostic)", procedure_code: "93458", icd10_code: "I25", category: "diagnostic", default_cost: 25000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Cardiology", procedure_name: "Percutaneous Coronary Intervention (PCI/PTCA)", procedure_code: "92920", icd10_code: "I25.1", category: "surgical", default_cost: 200000, duration_minutes: 90, anaesthesia_type: "local", requires_admission: true, complexity: "complex" },
    { department: "Cardiology", procedure_name: "Coronary Artery Bypass Graft (CABG)", procedure_code: "33533", icd10_code: "I25.1", category: "surgical", default_cost: 350000, duration_minutes: 240, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Cardiology", procedure_name: "Permanent Pacemaker Implantation", procedure_code: "33208", icd10_code: "I44", category: "surgical", default_cost: 180000, duration_minutes: 60, anaesthesia_type: "local", requires_admission: true, complexity: "complex" },
    { department: "Cardiology", procedure_name: "ICD Implantation", procedure_code: "33249", icd10_code: "I47", category: "surgical", default_cost: 500000, duration_minutes: 90, anaesthesia_type: "local", requires_admission: true, complexity: "complex" },
    { department: "Cardiology", procedure_name: "Echocardiography (Transthoracic)", procedure_code: "93306", icd10_code: "I51", category: "diagnostic", default_cost: 2500, duration_minutes: 20, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Cardiology", procedure_name: "Transesophageal Echocardiography (TEE)", procedure_code: "93312", icd10_code: "I51", category: "diagnostic", default_cost: 8000, duration_minutes: 30, anaesthesia_type: "sedation", requires_admission: false, complexity: "moderate" },
    { department: "Cardiology", procedure_name: "Electrophysiology Study (EPS)", procedure_code: "93620", icd10_code: "I49", category: "diagnostic", default_cost: 50000, duration_minutes: 120, anaesthesia_type: "sedation", requires_admission: true, complexity: "complex" },
    { department: "Cardiology", procedure_name: "Cardiac Catheter Ablation (RF)", procedure_code: "93656", icd10_code: "I48", category: "surgical", default_cost: 150000, duration_minutes: 120, anaesthesia_type: "sedation", requires_admission: true, complexity: "complex" },
    { department: "Cardiology", procedure_name: "Balloon Mitral Valvuloplasty (BMV)", procedure_code: "92987", icd10_code: "I05", category: "surgical", default_cost: 100000, duration_minutes: 60, anaesthesia_type: "local", requires_admission: true, complexity: "complex" },

    // Urology
    { department: "Urology", procedure_name: "TURP (Transurethral Resection of Prostate)", procedure_code: "52601", icd10_code: "N40", category: "surgical", default_cost: 60000, duration_minutes: 60, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate", gender_specific: "male" },
    { department: "Urology", procedure_name: "PCNL (Percutaneous Nephrolithotomy)", procedure_code: "50080", icd10_code: "N20", category: "surgical", default_cost: 80000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Urology", procedure_name: "Ureteroscopy with Lithotripsy (URS)", procedure_code: "52356", icd10_code: "N20", category: "surgical", default_cost: 45000, duration_minutes: 45, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate" },
    { department: "Urology", procedure_name: "ESWL (Extracorporeal Shock Wave Lithotripsy)", procedure_code: "50590", icd10_code: "N20", category: "therapeutic", default_cost: 20000, duration_minutes: 30, anaesthesia_type: "sedation", requires_admission: false, complexity: "simple" },
    { department: "Urology", procedure_name: "Circumcision", procedure_code: "54150", icd10_code: "N47", category: "surgical", default_cost: 8000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "simple", gender_specific: "male" },
    { department: "Urology", procedure_name: "Hydrocelectomy", procedure_code: "55040", icd10_code: "N43", category: "surgical", default_cost: 15000, duration_minutes: 30, anaesthesia_type: "spinal", requires_admission: true, complexity: "simple", gender_specific: "male" },
    { department: "Urology", procedure_name: "Cystoscopy (Diagnostic)", procedure_code: "52000", icd10_code: "R31", category: "diagnostic", default_cost: 8000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Urology", procedure_name: "Nephrectomy (Laparoscopic)", procedure_code: "50546", icd10_code: "C64", category: "surgical", default_cost: 120000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Urology", procedure_name: "DJ Stent Placement", procedure_code: "50395", icd10_code: "N13", category: "surgical", default_cost: 15000, duration_minutes: 20, anaesthesia_type: "spinal", requires_admission: true, complexity: "simple" },

    // Gynecology & Obstetrics
    { department: "Gynecology & Obstetrics", procedure_name: "Normal Delivery (Vaginal)", procedure_code: "59400", icd10_code: "O80", category: "medical", default_cost: 20000, duration_minutes: 360, anaesthesia_type: "none", requires_admission: true, complexity: "moderate", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "Caesarean Section (LSCS)", procedure_code: "59510", icd10_code: "O82", category: "surgical", default_cost: 60000, duration_minutes: 60, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "Hysterectomy (Abdominal)", procedure_code: "58150", icd10_code: "N80", category: "surgical", default_cost: 80000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "Hysterectomy (Laparoscopic)", procedure_code: "58570", icd10_code: "N80", category: "surgical", default_cost: 100000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "Diagnostic Laparoscopy", procedure_code: "49320", icd10_code: "N73", category: "diagnostic", default_cost: 25000, duration_minutes: 30, anaesthesia_type: "general", requires_admission: false, complexity: "moderate", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "Hysteroscopy (Diagnostic)", procedure_code: "58555", icd10_code: "N85", category: "diagnostic", default_cost: 12000, duration_minutes: 20, anaesthesia_type: "sedation", requires_admission: false, complexity: "simple", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "D&C (Dilation and Curettage)", procedure_code: "58120", icd10_code: "N92", category: "surgical", default_cost: 8000, duration_minutes: 15, anaesthesia_type: "sedation", requires_admission: false, complexity: "simple", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "Tubectomy (Bilateral Tubal Ligation)", procedure_code: "58600", icd10_code: "Z30.2", category: "surgical", default_cost: 10000, duration_minutes: 30, anaesthesia_type: "spinal", requires_admission: true, complexity: "simple", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "Myomectomy (Laparoscopic)", procedure_code: "58545", icd10_code: "D25", category: "surgical", default_cost: 80000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex", gender_specific: "female" },
    { department: "Gynecology & Obstetrics", procedure_name: "IUCD Insertion", procedure_code: "58300", icd10_code: "Z30.1", category: "therapeutic", default_cost: 3000, duration_minutes: 10, anaesthesia_type: "none", requires_admission: false, complexity: "simple", gender_specific: "female" },

    // Gastroenterology
    { department: "Gastroenterology", procedure_name: "Upper GI Endoscopy (Diagnostic)", procedure_code: "43235", icd10_code: "K21", category: "diagnostic", default_cost: 5000, duration_minutes: 15, anaesthesia_type: "sedation", requires_admission: false, complexity: "simple" },
    { department: "Gastroenterology", procedure_name: "Colonoscopy (Diagnostic)", procedure_code: "45378", icd10_code: "K63", category: "diagnostic", default_cost: 8000, duration_minutes: 30, anaesthesia_type: "sedation", requires_admission: false, complexity: "moderate" },
    { department: "Gastroenterology", procedure_name: "Colonoscopy with Polypectomy", procedure_code: "45385", icd10_code: "K63.5", category: "surgical", default_cost: 15000, duration_minutes: 45, anaesthesia_type: "sedation", requires_admission: false, complexity: "moderate" },
    { department: "Gastroenterology", procedure_name: "ERCP (Endoscopic Retrograde Cholangiopancreatography)", procedure_code: "43260", icd10_code: "K83", category: "diagnostic", default_cost: 25000, duration_minutes: 60, anaesthesia_type: "sedation", requires_admission: true, complexity: "complex" },
    { department: "Gastroenterology", procedure_name: "ERCP with CBD Stone Extraction", procedure_code: "43264", icd10_code: "K80.5", category: "surgical", default_cost: 40000, duration_minutes: 90, anaesthesia_type: "sedation", requires_admission: true, complexity: "complex" },
    { department: "Gastroenterology", procedure_name: "Endoscopic Variceal Ligation (EVL)", procedure_code: "43244", icd10_code: "I85", category: "therapeutic", default_cost: 15000, duration_minutes: 30, anaesthesia_type: "sedation", requires_admission: true, complexity: "moderate" },
    { department: "Gastroenterology", procedure_name: "PEG Tube Insertion", procedure_code: "43246", icd10_code: "K94", category: "surgical", default_cost: 20000, duration_minutes: 30, anaesthesia_type: "sedation", requires_admission: true, complexity: "moderate" },
    { department: "Gastroenterology", procedure_name: "Liver Biopsy (Percutaneous)", procedure_code: "47000", icd10_code: "K76", category: "diagnostic", default_cost: 10000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },

    // Dermatology
    { department: "Dermatology", procedure_name: "Skin Biopsy (Punch)", procedure_code: "11104", icd10_code: "L98", category: "diagnostic", default_cost: 2000, duration_minutes: 10, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Dermatology", procedure_name: "Excision of Skin Lesion", procedure_code: "11600", icd10_code: "D23", category: "surgical", default_cost: 5000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Dermatology", procedure_name: "Cryotherapy (Wart/Lesion)", procedure_code: "17000", icd10_code: "B07", category: "therapeutic", default_cost: 1500, duration_minutes: 10, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Dermatology", procedure_name: "Electrocautery (Skin Tags/Warts)", procedure_code: "17110", icd10_code: "L91", category: "therapeutic", default_cost: 2000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Dermatology", procedure_name: "Chemical Peel", procedure_code: "15788", icd10_code: "L81", category: "therapeutic", default_cost: 3000, duration_minutes: 20, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Dermatology", procedure_name: "Intralesional Injection (Keloid/Acne)", procedure_code: "11900", icd10_code: "L91.0", category: "therapeutic", default_cost: 1000, duration_minutes: 10, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Dermatology", procedure_name: "PRP Therapy (Platelet Rich Plasma)", procedure_code: "0232T", icd10_code: "L65", category: "therapeutic", default_cost: 5000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },

    // Neurology / Neurosurgery
    { department: "Neurosurgery", procedure_name: "Craniotomy for Tumor Excision", procedure_code: "61510", icd10_code: "C71", category: "surgical", default_cost: 300000, duration_minutes: 240, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Neurosurgery", procedure_name: "VP Shunt Placement", procedure_code: "62223", icd10_code: "G91", category: "surgical", default_cost: 80000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Neurosurgery", procedure_name: "Cervical Discectomy (ACDF)", procedure_code: "63075", icd10_code: "M50", category: "surgical", default_cost: 180000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Neurosurgery", procedure_name: "Burr Hole Evacuation (Chronic SDH)", procedure_code: "61156", icd10_code: "I62", category: "surgical", default_cost: 50000, duration_minutes: 45, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "Neurology", procedure_name: "Lumbar Puncture", procedure_code: "62270", icd10_code: "G96", category: "diagnostic", default_cost: 5000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Neurology", procedure_name: "Nerve Conduction Study (NCS/EMG)", procedure_code: "95907", icd10_code: "G62", category: "diagnostic", default_cost: 4000, duration_minutes: 45, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Neurology", procedure_name: "EEG (Electroencephalography)", procedure_code: "95816", icd10_code: "G40", category: "diagnostic", default_cost: 2500, duration_minutes: 30, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },

    // Pulmonology
    { department: "Pulmonology", procedure_name: "Bronchoscopy (Diagnostic)", procedure_code: "31622", icd10_code: "J98", category: "diagnostic", default_cost: 10000, duration_minutes: 30, anaesthesia_type: "sedation", requires_admission: false, complexity: "moderate" },
    { department: "Pulmonology", procedure_name: "Bronchoscopy with BAL/Biopsy", procedure_code: "31625", icd10_code: "J84", category: "diagnostic", default_cost: 15000, duration_minutes: 45, anaesthesia_type: "sedation", requires_admission: true, complexity: "moderate" },
    { department: "Pulmonology", procedure_name: "Thoracentesis", procedure_code: "32554", icd10_code: "J91", category: "therapeutic", default_cost: 5000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: true, complexity: "simple" },
    { department: "Pulmonology", procedure_name: "Intercostal Drain (ICD) Insertion", procedure_code: "32551", icd10_code: "J93", category: "surgical", default_cost: 8000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Pulmonology", procedure_name: "Spirometry / Pulmonary Function Test", procedure_code: "94010", icd10_code: "J44", category: "diagnostic", default_cost: 1500, duration_minutes: 15, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Pulmonology", procedure_name: "Nebulization Therapy", procedure_code: "94640", icd10_code: "J45", category: "therapeutic", default_cost: 500, duration_minutes: 15, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },

    // Nephrology
    { department: "Nephrology", procedure_name: "Hemodialysis (per session)", procedure_code: "90935", icd10_code: "N18", category: "therapeutic", default_cost: 3000, duration_minutes: 240, anaesthesia_type: "none", requires_admission: false, complexity: "moderate" },
    { department: "Nephrology", procedure_name: "Peritoneal Dialysis (CAPD) Catheter Insertion", procedure_code: "49421", icd10_code: "N18", category: "surgical", default_cost: 20000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Nephrology", procedure_name: "AV Fistula Creation", procedure_code: "36818", icd10_code: "N18", category: "surgical", default_cost: 25000, duration_minutes: 60, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Nephrology", procedure_name: "Renal Biopsy (Percutaneous)", procedure_code: "50200", icd10_code: "N05", category: "diagnostic", default_cost: 15000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Nephrology", procedure_name: "Temporary Hemodialysis Catheter Insertion", procedure_code: "36556", icd10_code: "N17", category: "surgical", default_cost: 8000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: true, complexity: "simple" },

    // Oncology
    { department: "Oncology", procedure_name: "Chemotherapy Administration (per cycle)", procedure_code: "96413", icd10_code: "Z51.1", category: "therapeutic", default_cost: 15000, duration_minutes: 120, anaesthesia_type: "none", requires_admission: false, complexity: "moderate" },
    { department: "Oncology", procedure_name: "Bone Marrow Biopsy", procedure_code: "38221", icd10_code: "C90", category: "diagnostic", default_cost: 8000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Oncology", procedure_name: "Port-a-Cath Implantation", procedure_code: "36561", icd10_code: "Z45.2", category: "surgical", default_cost: 25000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Oncology", procedure_name: "FNAC (Fine Needle Aspiration Cytology)", procedure_code: "10021", icd10_code: "D49", category: "diagnostic", default_cost: 2000, duration_minutes: 10, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Oncology", procedure_name: "Core Needle Biopsy", procedure_code: "19100", icd10_code: "D49", category: "diagnostic", default_cost: 5000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },

    // Pediatrics
    { department: "Pediatrics", procedure_name: "Neonatal Resuscitation", procedure_code: "99465", icd10_code: "P21", category: "medical", default_cost: 10000, duration_minutes: 30, anaesthesia_type: "none", requires_admission: true, complexity: "complex", age_group: "neonate" },
    { department: "Pediatrics", procedure_name: "Lumbar Puncture (Pediatric)", procedure_code: "62270", icd10_code: "G03", category: "diagnostic", default_cost: 3000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: true, complexity: "moderate", age_group: "pediatric" },
    { department: "Pediatrics", procedure_name: "Phototherapy (Neonatal Jaundice)", procedure_code: "99460", icd10_code: "P59", category: "therapeutic", default_cost: 3000, duration_minutes: 1440, anaesthesia_type: "none", requires_admission: true, complexity: "simple", age_group: "neonate" },
    { department: "Pediatrics", procedure_name: "Exchange Transfusion (Neonatal)", procedure_code: "36456", icd10_code: "P55", category: "therapeutic", default_cost: 15000, duration_minutes: 120, anaesthesia_type: "none", requires_admission: true, complexity: "complex", age_group: "neonate" },
    { department: "Pediatrics", procedure_name: "Nebulization (Pediatric)", procedure_code: "94640", icd10_code: "J45", category: "therapeutic", default_cost: 300, duration_minutes: 15, anaesthesia_type: "none", requires_admission: false, complexity: "simple", age_group: "pediatric" },

    // Dental
    { department: "Dental", procedure_name: "Tooth Extraction (Simple)", procedure_code: "D7140", icd10_code: "K08", category: "surgical", default_cost: 500, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Dental", procedure_name: "Tooth Extraction (Surgical/Impacted)", procedure_code: "D7240", icd10_code: "K01", category: "surgical", default_cost: 3000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Dental", procedure_name: "Root Canal Treatment (Single Canal)", procedure_code: "D3310", icd10_code: "K04", category: "therapeutic", default_cost: 3000, duration_minutes: 60, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Dental", procedure_name: "Root Canal Treatment (Multi Canal)", procedure_code: "D3330", icd10_code: "K04", category: "therapeutic", default_cost: 5000, duration_minutes: 90, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Dental", procedure_name: "Dental Scaling and Polishing", procedure_code: "D1110", icd10_code: "K03", category: "therapeutic", default_cost: 1000, duration_minutes: 30, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Dental", procedure_name: "Dental Crown / Cap", procedure_code: "D2740", icd10_code: "K08", category: "therapeutic", default_cost: 5000, duration_minutes: 60, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Dental", procedure_name: "Dental Implant (Single)", procedure_code: "D6010", icd10_code: "K08", category: "surgical", default_cost: 25000, duration_minutes: 60, anaesthesia_type: "local", requires_admission: false, complexity: "complex" },

    // Plastic Surgery
    { department: "Plastic Surgery", procedure_name: "Skin Grafting (Split Thickness)", procedure_code: "15100", icd10_code: "T30", category: "surgical", default_cost: 20000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },
    { department: "Plastic Surgery", procedure_name: "Flap Reconstruction (Local)", procedure_code: "14000", icd10_code: "S01", category: "surgical", default_cost: 25000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Plastic Surgery", procedure_name: "Scar Revision", procedure_code: "13100", icd10_code: "L90.5", category: "surgical", default_cost: 10000, duration_minutes: 45, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Plastic Surgery", procedure_name: "Cleft Lip Repair", procedure_code: "40700", icd10_code: "Q36", category: "surgical", default_cost: 30000, duration_minutes: 90, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Plastic Surgery", procedure_name: "Cleft Palate Repair", procedure_code: "42200", icd10_code: "Q35", category: "surgical", default_cost: 35000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Plastic Surgery", procedure_name: "Burns Debridement", procedure_code: "16020", icd10_code: "T30", category: "surgical", default_cost: 15000, duration_minutes: 60, anaesthesia_type: "general", requires_admission: true, complexity: "moderate" },

    // Vascular Surgery
    { department: "Vascular Surgery", procedure_name: "Varicose Vein Surgery (Stripping)", procedure_code: "37718", icd10_code: "I83", category: "surgical", default_cost: 30000, duration_minutes: 60, anaesthesia_type: "spinal", requires_admission: true, complexity: "moderate" },
    { department: "Vascular Surgery", procedure_name: "Endovenous Laser Treatment (EVLT)", procedure_code: "36478", icd10_code: "I83", category: "surgical", default_cost: 40000, duration_minutes: 45, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Vascular Surgery", procedure_name: "Carotid Endarterectomy", procedure_code: "35301", icd10_code: "I65", category: "surgical", default_cost: 120000, duration_minutes: 120, anaesthesia_type: "general", requires_admission: true, complexity: "complex" },
    { department: "Vascular Surgery", procedure_name: "Peripheral Angioplasty and Stenting", procedure_code: "37228", icd10_code: "I73", category: "surgical", default_cost: 100000, duration_minutes: 90, anaesthesia_type: "local", requires_admission: true, complexity: "complex" },

    // Emergency Medicine
    { department: "Emergency Medicine", procedure_name: "Central Venous Catheter Insertion", procedure_code: "36556", icd10_code: "Z46.8", category: "surgical", default_cost: 8000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Emergency Medicine", procedure_name: "Endotracheal Intubation", procedure_code: "31500", icd10_code: "J96", category: "therapeutic", default_cost: 5000, duration_minutes: 5, anaesthesia_type: "none", requires_admission: true, complexity: "moderate" },
    { department: "Emergency Medicine", procedure_name: "Chest Tube Insertion (Emergency)", procedure_code: "32551", icd10_code: "J93", category: "surgical", default_cost: 8000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Emergency Medicine", procedure_name: "Wound Debridement", procedure_code: "11042", icd10_code: "T14", category: "surgical", default_cost: 5000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Emergency Medicine", procedure_name: "Fracture Splinting", procedure_code: "29125", icd10_code: "S52", category: "therapeutic", default_cost: 2000, duration_minutes: 15, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "Emergency Medicine", procedure_name: "Gastric Lavage", procedure_code: "91105", icd10_code: "T65", category: "therapeutic", default_cost: 3000, duration_minutes: 20, anaesthesia_type: "none", requires_admission: true, complexity: "simple" },
    { department: "Emergency Medicine", procedure_name: "CPR / ACLS", procedure_code: "92950", icd10_code: "I46", category: "medical", default_cost: 10000, duration_minutes: 30, anaesthesia_type: "none", requires_admission: true, complexity: "complex" },

    // Pain Management
    { department: "Pain Management", procedure_name: "Epidural Steroid Injection (Lumbar)", procedure_code: "62322", icd10_code: "M54", category: "therapeutic", default_cost: 8000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Pain Management", procedure_name: "Nerve Block (Peripheral)", procedure_code: "64450", icd10_code: "G89", category: "therapeutic", default_cost: 5000, duration_minutes: 15, anaesthesia_type: "local", requires_admission: false, complexity: "simple" },
    { department: "Pain Management", procedure_name: "Facet Joint Injection", procedure_code: "64493", icd10_code: "M47", category: "therapeutic", default_cost: 6000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: false, complexity: "moderate" },
    { department: "Pain Management", procedure_name: "Trigger Point Injection", procedure_code: "20552", icd10_code: "M79", category: "therapeutic", default_cost: 2000, duration_minutes: 10, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },

    // Radiology (Interventional)
    { department: "Interventional Radiology", procedure_name: "CT-Guided Biopsy", procedure_code: "77012", icd10_code: "D49", category: "diagnostic", default_cost: 15000, duration_minutes: 30, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Interventional Radiology", procedure_name: "USG-Guided Aspiration / Drainage", procedure_code: "76942", icd10_code: "R18", category: "therapeutic", default_cost: 8000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Interventional Radiology", procedure_name: "Angiography (Peripheral)", procedure_code: "36247", icd10_code: "I73", category: "diagnostic", default_cost: 20000, duration_minutes: 60, anaesthesia_type: "local", requires_admission: true, complexity: "moderate" },
    { department: "Interventional Radiology", procedure_name: "Uterine Artery Embolization", procedure_code: "37210", icd10_code: "D25", category: "surgical", default_cost: 80000, duration_minutes: 90, anaesthesia_type: "sedation", requires_admission: true, complexity: "complex", gender_specific: "female" },

    // Minor OPD Procedures
    { department: "General Medicine", procedure_name: "IV Cannulation", procedure_code: "36000", icd10_code: "Z51.8", category: "therapeutic", default_cost: 500, duration_minutes: 5, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "General Medicine", procedure_name: "Subcutaneous Injection", procedure_code: "96372", icd10_code: "Z23", category: "therapeutic", default_cost: 200, duration_minutes: 5, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "General Medicine", procedure_name: "Intramuscular Injection", procedure_code: "96372", icd10_code: "Z23", category: "therapeutic", default_cost: 200, duration_minutes: 5, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "General Medicine", procedure_name: "Ascitic Tap (Paracentesis)", procedure_code: "49082", icd10_code: "R18", category: "diagnostic", default_cost: 3000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: true, complexity: "simple" },
    { department: "General Medicine", procedure_name: "Pleural Tap (Thoracentesis)", procedure_code: "32554", icd10_code: "J91", category: "diagnostic", default_cost: 3000, duration_minutes: 20, anaesthesia_type: "local", requires_admission: true, complexity: "simple" },
    { department: "General Medicine", procedure_name: "Nasogastric Tube Insertion", procedure_code: "43752", icd10_code: "K92", category: "therapeutic", default_cost: 1000, duration_minutes: 10, anaesthesia_type: "none", requires_admission: true, complexity: "simple" },
    { department: "General Medicine", procedure_name: "Foley Catheterization", procedure_code: "51702", icd10_code: "R33", category: "therapeutic", default_cost: 1000, duration_minutes: 10, anaesthesia_type: "none", requires_admission: true, complexity: "simple" },
    { department: "General Medicine", procedure_name: "ECG (12-Lead)", procedure_code: "93000", icd10_code: "I51", category: "diagnostic", default_cost: 500, duration_minutes: 10, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
    { department: "General Medicine", procedure_name: "Blood Transfusion", procedure_code: "36430", icd10_code: "D64", category: "therapeutic", default_cost: 5000, duration_minutes: 120, anaesthesia_type: "none", requires_admission: true, complexity: "moderate" },
    { department: "General Medicine", procedure_name: "Wound Dressing Change", procedure_code: "97597", icd10_code: "T14", category: "therapeutic", default_cost: 500, duration_minutes: 15, anaesthesia_type: "none", requires_admission: false, complexity: "simple" },
  ];

  for (const p of procedures) {
    await pool.query(
      `INSERT INTO procedure_master (department, procedure_name, procedure_code, icd10_code, category, default_cost, duration_minutes, anaesthesia_type, requires_consent, requires_admission, complexity, gender_specific, age_group)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [p.department, p.procedure_name, p.procedure_code || null, p.icd10_code || null, p.category,
       p.default_cost, p.duration_minutes, p.anaesthesia_type, true,
       p.requires_admission, p.complexity, (p as any).gender_specific || null, (p as any).age_group || null]
    );
  }
  console.log(`[ProcedureMaster] Seeded ${procedures.length} procedures across ${new Set(procedures.map(p => p.department)).size} departments`);
}

bootstrapProcedureMaster().catch(e => console.error("[ProcedureMaster] Bootstrap error:", e.message));

router.get("/admin/procedure-master", requireAuth, async (req: Request, res: Response) => {
  try {
    const { department, category, search, is_active, complexity, page = "1", limit = "50" } = req.query;
    const conditions: string[] = [];
    const params: any[] = [];
    let pi = 1;

    if (department) { conditions.push(`department = $${pi++}`); params.push(department); }
    if (category) { conditions.push(`category = $${pi++}`); params.push(category); }
    if (complexity) { conditions.push(`complexity = $${pi++}`); params.push(complexity); }
    if (is_active !== undefined) { conditions.push(`is_active = $${pi++}`); params.push(is_active === "true"); }
    if (search) { conditions.push(`(procedure_name ILIKE $${pi} OR procedure_code ILIKE $${pi} OR icd10_code ILIKE $${pi})`); params.push(`%${search}%`); pi++; }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const offset = (parseInt(page as string) - 1) * parseInt(limit as string);

    const [dataRes, countRes] = await Promise.all([
      pool.query(`SELECT * FROM procedure_master ${where} ORDER BY department, procedure_name LIMIT $${pi++} OFFSET $${pi++}`, [...params, parseInt(limit as string), offset]),
      pool.query(`SELECT COUNT(*) as total FROM procedure_master ${where}`, params),
    ]);

    res.json({ data: dataRes.rows, total: parseInt(countRes.rows[0].total), page: parseInt(page as string), limit: parseInt(limit as string) });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/admin/procedure-master/departments", requireAuth, async (_req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`SELECT DISTINCT department FROM procedure_master ORDER BY department`);
    res.json(rows.map(r => r.department));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/admin/procedure-master/search", requireAuth, async (req: Request, res: Response) => {
  try {
    const { q, department, limit = "20" } = req.query;
    if (!q || (q as string).length < 2) { res.json([]); return; }
    const conditions = [`is_active = true`, `(procedure_name ILIKE $1 OR procedure_code ILIKE $1)`];
    const params: any[] = [`%${q}%`];
    let pi = 2;
    if (department) { conditions.push(`department = $${pi++}`); params.push(department); }
    params.push(parseInt(limit as string));
    const { rows } = await pool.query(
      `SELECT id, department, procedure_name, procedure_code, icd10_code, category, default_cost, duration_minutes, anaesthesia_type, requires_consent, requires_admission, complexity, gender_specific, age_group
       FROM procedure_master WHERE ${conditions.join(" AND ")} ORDER BY procedure_name LIMIT $${pi}`, params
    );
    res.json(rows);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/admin/procedure-master/:id", requireAuth, async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM procedure_master WHERE id = $1`, [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/procedure-master", requireAuth, requireRbac("admin",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { department, procedure_name, procedure_code, icd10_code, category, sub_category,
            default_cost, duration_minutes, anaesthesia_type, requires_consent, requires_admission,
            complexity, gender_specific, age_group, notes } = req.body;
    if (!department || !procedure_name) { res.status(400).json({ error: "department and procedure_name required" }); return; }
    const { rows } = await pool.query(
      `INSERT INTO procedure_master (department, procedure_name, procedure_code, icd10_code, category, sub_category, default_cost, duration_minutes, anaesthesia_type, requires_consent, requires_admission, complexity, gender_specific, age_group, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [department, procedure_name, procedure_code || null, icd10_code || null, category || "other", sub_category || null,
       parseFloat(default_cost) || 0, parseInt(duration_minutes) || 30, anaesthesia_type || "none",
       requires_consent !== false, requires_admission === true, complexity || "moderate",
       gender_specific || null, age_group || null, notes || null]
    );
    res.status(201).json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/admin/procedure-master/:id", requireAuth, requireRbac("admin",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const fields = ["department", "procedure_name", "procedure_code", "icd10_code", "category", "sub_category",
                    "default_cost", "duration_minutes", "anaesthesia_type", "requires_consent", "requires_admission",
                    "complexity", "gender_specific", "age_group", "notes", "is_active"];
    const updates: string[] = [];
    const params: any[] = [req.params.id];
    let pi = 2;
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        updates.push(`${f} = $${pi++}`);
        params.push(req.body[f]);
      }
    }
    if (!updates.length) { res.status(400).json({ error: "No fields to update" }); return; }
    updates.push("updated_at = NOW()");
    const { rows } = await pool.query(`UPDATE procedure_master SET ${updates.join(", ")} WHERE id = $1 RETURNING *`, params);
    if (!rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.delete("/admin/procedure-master/:id", requireAuth, requireRbac("admin",null,null,"void"), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`UPDATE procedure_master SET is_active = false, updated_at = NOW() WHERE id = $1 RETURNING *`, [req.params.id]);
    if (!rows.length) { res.status(404).json({ error: "Not found" }); return; }
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/procedure-master/bulk-toggle", requireAuth, requireRbac("admin",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { ids, is_active } = req.body;
    if (!ids || !Array.isArray(ids) || !ids.length) { res.status(400).json({ error: "ids array required" }); return; }
    const { rowCount } = await pool.query(
      `UPDATE procedure_master SET is_active = $1, updated_at = NOW() WHERE id = ANY($2)`,
      [is_active, ids]
    );
    res.json({ updated: rowCount });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
