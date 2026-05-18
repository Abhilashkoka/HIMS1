import { pool } from "@workspace/db";

/**
 * Pathology test catalog seed.
 *
 * Populates `path_test_master` with a comprehensive laboratory tariff.
 * The table is GLOBAL (no org_id / branch_id), so every org sees the
 * same canonical catalog.
 *
 * Idempotent — dedupe key is the test name (UNIQUE constraint installed
 * in-seed). Re-running is safe; existing rows are left untouched and
 * only missing rows are inserted. Prices for existing rows are NEVER
 * overwritten, so admin-tuned tariffs survive re-seeding.
 *
 * Coverage: ~130 tests across Hematology, Biochemistry, Endocrinology,
 * Serology, Immunology, Microbiology, Clinical Pathology, Blood Bank,
 * Histopathology, Cytology, Molecular, Tumour Markers, Allergy, Vitamins
 * & Trace Elements, Coagulation, Cardiac, Drug Levels, Urinalysis.
 * Rates reflect typical Indian private-hospital list prices in INR.
 */

interface PathSeed {
  name: string;
  department: string;
  tubeColour: string | null;
  tatMinutes: number;
  price: number;       // INR
}

const TESTS: PathSeed[] = [
  // ─────────────── HEMATOLOGY ───────────────
  { name: "Complete Blood Count (CBC)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 300 },
  { name: "Hemoglobin (Hb)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: 100 },
  { name: "Hematocrit (PCV)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: 100 },
  { name: "Total Leucocyte Count (TLC)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: 150 },
  { name: "Differential Leucocyte Count (DLC)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 200 },
  { name: "Platelet Count", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: 150 },
  { name: "ESR", department: "Hematology", tubeColour: "Black (Citrate)", tatMinutes: 60, price: 100 },
  { name: "Peripheral Blood Smear", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 200 },
  { name: "Reticulocyte Count", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 250 },
  { name: "Absolute Eosinophil Count", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 200 },
  { name: "Malaria Parasite (MP)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: 150 },
  { name: "Malaria Antigen (Rapid)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 30, price: 400 },
  { name: "G6PD (Quantitative)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: 600 },
  { name: "Hemoglobin Electrophoresis", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 480, price: 800 },
  { name: "HbF (Fetal Haemoglobin)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 480, price: 700 },
  { name: "Sickling Test", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 300 },
  { name: "Iron Studies", department: "Hematology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Serum Ferritin", department: "Hematology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "Serum Iron", department: "Hematology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 300 },
  { name: "TIBC", department: "Hematology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 300 },
  { name: "LE Cell Test", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: 400 },
  { name: "Bone Marrow Aspiration", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 2880, price: 3500 },

  // ─────────────── COAGULATION ───────────────
  { name: "Prothrombin Time (PT/INR)", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: 350 },
  { name: "APTT", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: 400 },
  { name: "D-Dimer", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: 800 },
  { name: "Fibrinogen", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: 500 },
  { name: "Bleeding Time", department: "Coagulation", tubeColour: null, tatMinutes: 30, price: 150 },
  { name: "Clotting Time", department: "Coagulation", tubeColour: null, tatMinutes: 30, price: 150 },
  { name: "Thrombin Time", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: 500 },
  { name: "Factor VIII Assay", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 480, price: 1500 },
  { name: "Factor IX Assay", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 480, price: 1500 },
  { name: "Protein C Activity", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 480, price: 1800 },
  { name: "Protein S Activity", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 480, price: 1800 },
  { name: "Antithrombin III", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 480, price: 1500 },
  { name: "Lupus Anticoagulant", department: "Coagulation", tubeColour: "Blue (Citrate)", tatMinutes: 480, price: 1800 },

  // ─────────────── BIOCHEMISTRY ───────────────
  { name: "Blood Sugar Fasting", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 60, price: 100 },
  { name: "Blood Sugar PP", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 60, price: 100 },
  { name: "Blood Sugar Random", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 60, price: 100 },
  { name: "HbA1c", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: 500 },
  { name: "OGTT (3 samples)", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 240, price: 400 },
  { name: "GTT (5 samples)", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 360, price: 600 },
  { name: "Fructosamine", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "Insulin (Fasting)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "C-Peptide", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 900 },
  { name: "Liver Function Test (LFT)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 180, price: 600 },
  { name: "SGOT (AST)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "SGPT (ALT)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "Alkaline Phosphatase", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "GGT (Gamma GT)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 300 },
  { name: "Bilirubin (Total + Direct + Indirect)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 250 },
  { name: "Serum Albumin", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "Total Protein", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "A/G Ratio", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "Serum Protein Electrophoresis", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1200 },
  { name: "Kidney Function Test (KFT)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 180, price: 600 },
  { name: "Blood Urea", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "Serum Creatinine", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "Uric Acid", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "BUN (Blood Urea Nitrogen)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "eGFR (Creatinine Clearance)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 180, price: 500 },
  { name: "Microalbumin (Urine Spot)", department: "Biochemistry", tubeColour: "N/A (Urine Container)", tatMinutes: 240, price: 400 },
  { name: "Lipid Profile", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 180, price: 500 },
  { name: "Total Cholesterol", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 150 },
  { name: "HDL Cholesterol", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "LDL Cholesterol (Direct)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 250 },
  { name: "Triglycerides", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "Apolipoprotein A1", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Apolipoprotein B", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Lipoprotein (a) [Lp(a)]", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "Serum Calcium", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "Ionised Calcium", department: "Biochemistry", tubeColour: "Green (Lithium Heparin)", tatMinutes: 60, price: 400 },
  { name: "Serum Phosphorus", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "Serum Magnesium", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 250 },
  { name: "Serum Electrolytes (Na, K, Cl)", department: "Biochemistry", tubeColour: "Green (Lithium Heparin)", tatMinutes: 120, price: 400 },
  { name: "Serum Sodium", department: "Biochemistry", tubeColour: "Green (Lithium Heparin)", tatMinutes: 60, price: 150 },
  { name: "Serum Potassium", department: "Biochemistry", tubeColour: "Green (Lithium Heparin)", tatMinutes: 60, price: 150 },
  { name: "Serum Chloride", department: "Biochemistry", tubeColour: "Green (Lithium Heparin)", tatMinutes: 60, price: 150 },
  { name: "ABG (Arterial Blood Gas)", department: "Biochemistry", tubeColour: "Green (Heparin Syringe)", tatMinutes: 30, price: 500 },
  { name: "Lactate (Lactic Acid)", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 60, price: 400 },
  { name: "Ammonia", department: "Biochemistry", tubeColour: "Green (Lithium Heparin)", tatMinutes: 60, price: 700 },
  { name: "Amylase", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 350 },
  { name: "Lipase", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 400 },
  { name: "CK Total (Creatine Kinase)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 350 },
  { name: "CK-MB", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 500 },
  { name: "LDH (Lactate Dehydrogenase)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 300 },
  { name: "Troponin I", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 60, price: 800 },
  { name: "Troponin T (High-Sensitivity)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 60, price: 1000 },
  { name: "Pro-BNP (NT-proBNP)", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 1500 },
  { name: "Procalcitonin", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 1200 },
  { name: "Homocysteine", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: 1100 },
  { name: "Osmolality (Serum)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: 400 },
  { name: "Osmolality (Urine)", department: "Biochemistry", tubeColour: "N/A (Urine Container)", tatMinutes: 120, price: 400 },

  // ─────────────── ENDOCRINOLOGY ───────────────
  { name: "Thyroid Profile (T3, T4, TSH)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Free T3", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 400 },
  { name: "Free T4", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 400 },
  { name: "TSH (Ultra-Sensitive)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 300 },
  { name: "Anti-TPO (Thyroid Peroxidase)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Anti-Thyroglobulin (Anti-Tg)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Thyroglobulin", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "Cortisol (AM/PM)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "ACTH", department: "Endocrinology", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: 900 },
  { name: "Aldosterone", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1200 },
  { name: "Renin (Plasma)", department: "Endocrinology", tubeColour: "Purple (EDTA)", tatMinutes: 480, price: 1500 },
  { name: "Growth Hormone (GH)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "IGF-1 (Somatomedin C)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1500 },
  { name: "Prolactin", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "LH (Luteinising Hormone)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "FSH (Follicle Stimulating Hormone)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "Testosterone (Total)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Testosterone (Free)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1200 },
  { name: "DHEAS", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Estradiol (E2)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Progesterone", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Beta-hCG (Quantitative)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "PTH (Parathyroid Hormone, Intact)", department: "Endocrinology", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: 1000 },
  { name: "Calcitonin", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1500 },
  { name: "AMH (Anti-Müllerian Hormone)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1800 },

  // ─────────────── VITAMINS & TRACE ELEMENTS ───────────────
  { name: "Vitamin D (25-OH)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1200 },
  { name: "Vitamin B12", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 480, price: 800 },
  { name: "Folate (Folic Acid)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 480, price: 700 },
  { name: "Vitamin A", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 720, price: 1500 },
  { name: "Vitamin E", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 720, price: 1500 },
  { name: "Vitamin K", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 720, price: 1800 },
  { name: "Vitamin B1 (Thiamine)", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 720, price: 1500 },
  { name: "Vitamin B6 (Pyridoxal)", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 720, price: 1800 },
  { name: "Serum Zinc", department: "Biochemistry", tubeColour: "Royal Blue (Trace Element)", tatMinutes: 720, price: 800 },
  { name: "Serum Copper", department: "Biochemistry", tubeColour: "Royal Blue (Trace Element)", tatMinutes: 720, price: 800 },
  { name: "Serum Selenium", department: "Biochemistry", tubeColour: "Royal Blue (Trace Element)", tatMinutes: 720, price: 1500 },
  { name: "Lead (Blood)", department: "Biochemistry", tubeColour: "Royal Blue (Trace Element)", tatMinutes: 720, price: 1200 },

  // ─────────────── SEROLOGY ───────────────
  { name: "HIV 1 & 2 Antibody", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 350 },
  { name: "HBsAg (Hepatitis B)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 300 },
  { name: "Anti-HCV (Hepatitis C)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 400 },
  { name: "Anti-HAV IgM (Hepatitis A)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "Anti-HEV IgM (Hepatitis E)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "HBeAg + Anti-HBe", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "HBV DNA (Quantitative)", department: "Molecular", tubeColour: "Purple (EDTA)", tatMinutes: 1440, price: 3500 },
  { name: "HCV RNA (Quantitative)", department: "Molecular", tubeColour: "Purple (EDTA)", tatMinutes: 1440, price: 4000 },
  { name: "VDRL / RPR (Syphilis)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 200 },
  { name: "TPHA (Treponema pallidum)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "Widal Test", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 250 },
  { name: "Typhidot IgM + IgG", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 500 },
  { name: "Dengue NS1 Antigen", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 60, price: 500 },
  { name: "Dengue IgM + IgG", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 600 },
  { name: "Chikungunya IgM", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Leptospira IgM", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "Scrub Typhus IgM", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Brucella Agglutination", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "ASO Titre", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 300 },
  { name: "COVID-19 RT-PCR", department: "Molecular", tubeColour: "Viral Transport Medium", tatMinutes: 1440, price: 800 },
  { name: "COVID-19 Antibody (IgG)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },

  // ─────────────── IMMUNOLOGY & AUTOIMMUNE ───────────────
  { name: "C-Reactive Protein (CRP)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 300 },
  { name: "hs-CRP (High-Sensitivity)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 500 },
  { name: "RA Factor", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 120, price: 350 },
  { name: "Anti-CCP Antibody", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 900 },
  { name: "ANA (Antinuclear Antibody)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "ANA Profile (IFA + Blot)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 1440, price: 2500 },
  { name: "Anti-dsDNA", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1200 },
  { name: "c-ANCA + p-ANCA", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1800 },
  { name: "Complement C3", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "Complement C4", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 500 },
  { name: "IgG, IgA, IgM (Total)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 900 },
  { name: "IgE (Total)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Allergy Panel - Food (20 allergens)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 2880, price: 5500 },
  { name: "Allergy Panel - Inhalant (20 allergens)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 2880, price: 5500 },
  { name: "HLA-B27", department: "Immunology", tubeColour: "Purple (EDTA)", tatMinutes: 1440, price: 2200 },

  // ─────────────── TUMOUR MARKERS ───────────────
  { name: "PSA (Total)", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Free PSA", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "CEA", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "AFP (Alpha-Fetoprotein)", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "CA 125", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },
  { name: "CA 15-3", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 240, price: 900 },
  { name: "CA 19-9", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 240, price: 900 },
  { name: "CA 72-4", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1200 },
  { name: "Beta-2 Microglobulin", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 480, price: 1200 },
  { name: "Chromogranin A", department: "Tumour Markers", tubeColour: "Red (Plain)", tatMinutes: 720, price: 2500 },

  // ─────────────── MICROBIOLOGY ───────────────
  { name: "Blood Culture & Sensitivity", department: "Microbiology", tubeColour: "Yellow (Blood Culture Bottle)", tatMinutes: 4320, price: 1200 },
  { name: "Urine Culture & Sensitivity", department: "Microbiology", tubeColour: "N/A (Sterile Container)", tatMinutes: 2880, price: 800 },
  { name: "Stool Culture & Sensitivity", department: "Microbiology", tubeColour: "N/A (Stool Container)", tatMinutes: 2880, price: 800 },
  { name: "Sputum Culture & Sensitivity", department: "Microbiology", tubeColour: "N/A (Sputum Container)", tatMinutes: 2880, price: 900 },
  { name: "Throat Swab Culture", department: "Microbiology", tubeColour: "Swab", tatMinutes: 2880, price: 700 },
  { name: "Pus Culture & Sensitivity", department: "Microbiology", tubeColour: "Swab", tatMinutes: 2880, price: 800 },
  { name: "AFB Smear (Ziehl-Neelsen)", department: "Microbiology", tubeColour: "N/A (Sputum Container)", tatMinutes: 240, price: 200 },
  { name: "AFB Culture (MGIT)", department: "Microbiology", tubeColour: "N/A (Sputum Container)", tatMinutes: 60480, price: 2500 },
  { name: "CBNAAT / GeneXpert MTB-RIF", department: "Microbiology", tubeColour: "N/A (Sputum Container)", tatMinutes: 240, price: 2000 },
  { name: "KOH Mount (Fungal Smear)", department: "Microbiology", tubeColour: "Swab", tatMinutes: 120, price: 250 },
  { name: "Fungal Culture", department: "Microbiology", tubeColour: "Swab", tatMinutes: 14400, price: 1500 },
  { name: "Gram Stain", department: "Microbiology", tubeColour: "Swab", tatMinutes: 60, price: 200 },
  { name: "H. pylori Stool Antigen", department: "Microbiology", tubeColour: "N/A (Stool Container)", tatMinutes: 240, price: 800 },

  // ─────────────── CLINICAL PATHOLOGY / URINALYSIS ───────────────
  { name: "Urine Routine & Microscopy", department: "Clinical Pathology", tubeColour: "N/A (Urine Container)", tatMinutes: 60, price: 150 },
  { name: "Urine for Bile Salts & Pigments", department: "Clinical Pathology", tubeColour: "N/A (Urine Container)", tatMinutes: 60, price: 150 },
  { name: "Urine 24-hr Protein", department: "Clinical Pathology", tubeColour: "N/A (24-hr Container)", tatMinutes: 240, price: 400 },
  { name: "Urine 24-hr Creatinine Clearance", department: "Clinical Pathology", tubeColour: "N/A (24-hr Container)", tatMinutes: 240, price: 500 },
  { name: "Urine Pregnancy Test", department: "Clinical Pathology", tubeColour: "N/A (Urine Container)", tatMinutes: 30, price: 150 },
  { name: "Urine Bence-Jones Protein", department: "Clinical Pathology", tubeColour: "N/A (Urine Container)", tatMinutes: 240, price: 600 },
  { name: "Stool Routine & Microscopy", department: "Clinical Pathology", tubeColour: "N/A (Stool Container)", tatMinutes: 120, price: 200 },
  { name: "Stool Occult Blood", department: "Clinical Pathology", tubeColour: "N/A (Stool Container)", tatMinutes: 60, price: 250 },
  { name: "Stool for Reducing Substances", department: "Clinical Pathology", tubeColour: "N/A (Stool Container)", tatMinutes: 60, price: 250 },
  { name: "Semen Analysis", department: "Clinical Pathology", tubeColour: "N/A (Sterile Container)", tatMinutes: 120, price: 400 },
  { name: "CSF Routine + Cytology + Biochemistry", department: "Clinical Pathology", tubeColour: "N/A (CSF Tube)", tatMinutes: 120, price: 800 },
  { name: "Body Fluid Cytology (Pleural/Ascitic)", department: "Clinical Pathology", tubeColour: "N/A (Sterile Container)", tatMinutes: 240, price: 700 },

  // ─────────────── BLOOD BANK ───────────────
  { name: "Blood Group & Rh Typing", department: "Blood Bank", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: 150 },
  { name: "Direct Coombs Test (DCT)", department: "Blood Bank", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: 400 },
  { name: "Indirect Coombs Test (ICT)", department: "Blood Bank", tubeColour: "Red (Plain)", tatMinutes: 120, price: 400 },
  { name: "Cross-Match (Compatibility)", department: "Blood Bank", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: 500 },
  { name: "Antibody Screening", department: "Blood Bank", tubeColour: "Red (Plain)", tatMinutes: 240, price: 800 },

  // ─────────────── HISTOPATHOLOGY & CYTOLOGY ───────────────
  { name: "Histopathology - Small Specimen", department: "Histopathology", tubeColour: "Formalin Container", tatMinutes: 4320, price: 1500 },
  { name: "Histopathology - Large Specimen", department: "Histopathology", tubeColour: "Formalin Container", tatMinutes: 5760, price: 3000 },
  { name: "Frozen Section", department: "Histopathology", tubeColour: "Saline Container", tatMinutes: 60, price: 3500 },
  { name: "Immunohistochemistry (per marker)", department: "Histopathology", tubeColour: "Block", tatMinutes: 4320, price: 1800 },
  { name: "FNAC (Fine Needle Aspiration Cytology)", department: "Cytology", tubeColour: "Slide", tatMinutes: 1440, price: 800 },
  { name: "Pap Smear", department: "Cytology", tubeColour: "Slide", tatMinutes: 1440, price: 600 },
  { name: "Liquid-Based Cytology (LBC)", department: "Cytology", tubeColour: "LBC Vial", tatMinutes: 1440, price: 1500 },

  // ─────────────── MOLECULAR / GENETICS ───────────────
  { name: "Karyotyping", department: "Molecular", tubeColour: "Green (Sodium Heparin)", tatMinutes: 20160, price: 4500 },
  { name: "BCR-ABL (Qualitative)", department: "Molecular", tubeColour: "Purple (EDTA)", tatMinutes: 4320, price: 3500 },
  { name: "JAK2 V617F Mutation", department: "Molecular", tubeColour: "Purple (EDTA)", tatMinutes: 7200, price: 4500 },
  { name: "FISH (HER2/neu)", department: "Molecular", tubeColour: "Block", tatMinutes: 7200, price: 8000 },

  // ─────────────── DRUG LEVELS / TDM ───────────────
  { name: "Phenytoin Level", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 600 },
  { name: "Valproic Acid Level", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Carbamazepine Level", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Digoxin Level", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Lithium Level", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 700 },
  { name: "Cyclosporine Level", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 480, price: 1500 },
  { name: "Tacrolimus Level (FK-506)", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 480, price: 1800 },
  { name: "Vancomycin (Trough)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: 1000 },
];

export async function seedPathologyTests(): Promise<void> {
  const client = await pool.connect();
  try {
    // 1. Ensure UNIQUE constraint on `name` so ON CONFLICT works and so
    //    the OPD finalize validator can rely on names being canonical.
    //    Done in a separate tx so the create-or-skip is atomic.
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'path_test_master_name_key'
            AND conrelid = 'path_test_master'::regclass
        ) THEN
          BEGIN
            ALTER TABLE path_test_master
              ADD CONSTRAINT path_test_master_name_key UNIQUE (name);
          EXCEPTION
            WHEN duplicate_object THEN NULL;
            WHEN duplicate_table THEN NULL;
          END;
        END IF;
      END $$;
    `);

    let inserted = 0;
    let kept = 0;
    for (const t of TESTS) {
      const r = await client.query(
        `INSERT INTO path_test_master (name, department, tube_colour, tat_minutes, price, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         ON CONFLICT (name) DO NOTHING
         RETURNING id`,
        [t.name, t.department, t.tubeColour, t.tatMinutes, t.price]
      );
      if (r.rowCount && r.rowCount > 0) inserted++;
      else kept++;
    }

    const total = await client.query(`SELECT COUNT(*)::int AS n FROM path_test_master WHERE is_active=true`);
    console.log(
      `[Pathology Tests Seed] inserted:${inserted} kept:${kept} total_active:${total.rows[0].n}`
    );
  } finally {
    client.release();
  }
}
