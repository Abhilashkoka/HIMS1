import { pool } from "@workspace/db";

/**
 * Test-alias seed.
 *
 * Doctors routinely write tests as shorthand ("CBC", "LFT", "RFT", "BSF",
 * "HbA1c", "CXR PA"). The catalog picker / AI auto-mapper does fuzzy
 * matching on the canonical name, but that misses shorthand whose token
 * structure is too far from the full name (e.g. "BSF" → "Blood Sugar
 * Fasting"). This seed adds an `aliases text[]` column to both masters
 * and populates the well-known clinical shorthand. The catalog-match
 * endpoint queries `name` AND `aliases`, treating an exact alias hit as
 * score 1.0 + exact so it auto-maps just like a canonical name.
 *
 * The seed is idempotent and additive: it merges new aliases into the
 * existing array (no duplicates) instead of replacing it, so admin-added
 * aliases are preserved across redeploys.
 */

// --- pathology aliases (key = exact canonical name in path_test_master) ---
const PATHOLOGY_ALIASES: Record<string, string[]> = {
  "Complete Blood Count (CBC)": ["CBC", "C.B.C", "Complete Blood Count", "Full Blood Count", "FBC"],
  "Hemoglobin (Hb)": ["Hb", "HGB", "Haemoglobin", "Hemoglobin"],
  "Hematocrit (PCV)": ["PCV", "HCT", "Packed Cell Volume"],
  "Total Leucocyte Count (TLC)": ["TLC", "WBC", "Total Count", "WBC Count"],
  "Differential Leucocyte Count (DLC)": ["DLC", "DC", "Diff Count", "Differential Count"],
  "Absolute Eosinophil Count": ["AEC"],
  "Platelet Count": ["Platelets", "PLT", "Platelet"],
  "Peripheral Blood Smear": ["PBS", "PS", "Peripheral Smear", "Blood Smear"],
  "ESR": ["ESR", "E.S.R", "Sed Rate", "Erythrocyte Sed Rate"],
  "Reticulocyte Count": ["Retic", "Retic Count"],
  "HbA1c": ["HbA1c", "A1c", "HBA1C", "Glycated Hemoglobin", "Glycosylated Hb"],
  "HbF (Fetal Haemoglobin)": ["HbF", "Fetal Hb"],

  "Blood Sugar Fasting": ["BSF", "FBS", "FBG", "Fasting Blood Sugar", "Fasting Glucose", "Sugar Fasting"],
  "Blood Sugar PP": ["BSPP", "PPBS", "PPBG", "PP", "Sugar PP", "Post Prandial Sugar", "Blood Glucose PP", "BSL-PP"],
  "Blood Sugar Random": ["BSR", "RBS", "RBG", "Random Sugar", "Random Glucose"],
  "GTT (5 samples)": ["GTT", "Glucose Tolerance Test"],
  "OGTT (3 samples)": ["OGTT", "Oral GTT", "Oral Glucose Tolerance"],
  "Fructosamine": ["Fructosamine"],

  "Liver Function Test (LFT)": ["LFT", "L.F.T", "Liver Profile", "Liver Function", "LFTs"],
  "Kidney Function Test (KFT)": ["KFT", "RFT", "K.F.T", "R.F.T", "Renal Function Test", "Renal Profile", "Kidney Profile"],
  "SGOT (AST)": ["SGOT", "AST", "GOT"],
  "SGPT (ALT)": ["SGPT", "ALT", "GPT"],
  "Alkaline Phosphatase": ["ALP", "Alk Phos"],
  "GGT (Gamma GT)": ["GGT", "Gamma GT", "GGTP"],
  "Bilirubin (Total + Direct + Indirect)": ["Bilirubin", "T Bili", "TBili", "Bili", "Total Bilirubin"],
  "Total Protein": ["TP", "Total Protein", "Serum Protein"],
  "Serum Albumin": ["Albumin", "Alb", "S Alb"],
  "A/G Ratio": ["A/G", "AG Ratio", "Albumin Globulin Ratio"],
  "BUN (Blood Urea Nitrogen)": ["BUN"],
  "Blood Urea": ["Urea", "S Urea", "Serum Urea"],
  "Serum Creatinine": ["Creatinine", "Cr", "S Cr", "Sr Cr", "Serum Cr", "Creat"],
  "Uric Acid": ["Uric Acid", "S Uric Acid"],
  "eGFR (Creatinine Clearance)": ["eGFR", "EGFR", "GFR", "Creatinine Clearance"],
  "Microalbumin (Urine Spot)": ["Microalb", "Micro Albumin", "Urine Microalbumin"],
  "Urine 24-hr Creatinine Clearance": ["CrCl", "24h CrCl", "Creatinine Clearance 24h"],
  "Urine 24-hr Protein": ["24h Urine Protein", "24-hour Urine Protein"],

  "Serum Electrolytes": ["Electrolytes", "Sr Electrolytes", "S Electrolytes", "SE"],
  "Serum Sodium": ["Sodium", "Na", "Na+"],
  "Serum Potassium": ["Potassium", "K", "K+"],
  "Serum Chloride": ["Chloride", "Cl", "Cl-"],
  "Serum Calcium": ["Calcium", "Ca", "S Ca", "Sr Ca"],
  "Ionised Calcium": ["iCa", "Ionized Ca", "iCal"],
  "Serum Magnesium": ["Magnesium", "Mg", "S Mg"],
  "Serum Phosphorus": ["Phosphorus", "PO4", "Phosphate", "S Phos"],

  "Lipid Profile": ["LP", "Lipid", "Lipid Panel", "Cholesterol Panel"],
  // Note: "TC" intentionally omitted — it is colloquially used for both
  // "Total Cholesterol" (lipid context) and "Total Count" (CBC context).
  // Forcing the doctor to pick disambiguates safely.
  "Total Cholesterol": ["TChol", "Total Chol", "Cholesterol Total"],
  "Triglycerides": ["TG", "Trig", "TGL"],
  "HDL Cholesterol": ["HDL", "Good Cholesterol"],
  "LDL Cholesterol (Direct)": ["LDL", "LDL Direct", "Bad Cholesterol"],
  "Apolipoprotein A1": ["ApoA", "ApoA1"],
  "Apolipoprotein B": ["ApoB"],
  "Lipoprotein (a) [Lp(a)]": ["Lp(a)", "LPA", "Lipoprotein a"],
  "Homocysteine": ["Hcy", "Homocyst"],
  "hs-CRP (High-Sensitivity)": ["hsCRP", "hs CRP", "High Sensitivity CRP"],
  "C-Reactive Protein (CRP)": ["CRP", "C Reactive Protein"],

  "Thyroid Profile (T3, T4, TSH)": ["TFT", "Thyroid Function Test", "Thyroid Profile", "T3 T4 TSH"],
  "TSH (Ultra-Sensitive)": ["TSH", "uTSH", "Ultra Sensitive TSH"],
  "Free T3": ["FT3", "Free T3"],
  "Free T4": ["FT4", "Free T4"],
  "Anti-TPO (Thyroid Peroxidase)": ["Anti TPO", "TPO", "TPOAb"],
  "Anti-Thyroglobulin (Anti-Tg)": ["Anti Tg", "TgAb"],
  "Thyroglobulin": ["Tg", "Thyroglobulin"],

  "Vitamin D (25-OH)": ["Vit D", "VitD", "25 OH D", "25-OH-D", "Vitamin D"],
  "Vitamin B12": ["B12", "Vit B12", "Cobalamin"],
  "Folate (Folic Acid)": ["Folate", "Folic Acid", "Folic"],
  "Vitamin A": ["Vit A"],
  "Vitamin B1 (Thiamine)": ["B1", "Thiamine", "Vit B1"],
  "Vitamin B6 (Pyridoxal)": ["B6", "Vit B6", "Pyridoxine"],
  "Vitamin E": ["Vit E", "Tocopherol"],
  "Vitamin K": ["Vit K"],
  "Iron Studies": ["Iron Profile", "Iron Panel"],
  "Serum Iron": ["Iron", "S Iron", "Fe"],
  "Serum Ferritin": ["Ferritin", "S Ferritin"],
  "TIBC": ["TIBC", "Total Iron Binding Capacity"],

  "Prothrombin Time (PT/INR)": ["PT", "INR", "PT INR", "PT/INR", "Prothrombin"],
  "APTT": ["APTT", "aPTT", "PTT"],
  "D-Dimer": ["D Dimer", "D-dimer", "DD"],
  "Fibrinogen": ["Fibrinogen", "Fib"],
  "Bleeding Time": ["BT", "Bleeding Time"],
  "Clotting Time": ["CT", "Clotting Time"],
  "Thrombin Time": ["TT", "Thrombin Time"],

  "ABG (Arterial Blood Gas)": ["ABG", "Arterial Blood Gas"],
  "Lactate (Lactic Acid)": ["Lactate", "Lactic Acid"],
  "Ammonia": ["NH3", "Ammonia"],
  "Procalcitonin": ["PCT", "Procal"],
  "LDH (Lactate Dehydrogenase)": ["LDH"],
  "CK Total (Creatine Kinase)": ["CK", "CPK", "CK Total"],
  "CK-MB": ["CKMB", "CK-MB", "CK MB"],
  "Troponin I": ["Trop I", "TnI", "Troponin I"],
  "Troponin T (High-Sensitivity)": ["Trop T", "TnT", "hs TnT", "hs-cTnT"],
  "Pro-BNP (NT-proBNP)": ["BNP", "ProBNP", "NT proBNP", "NTproBNP", "NT-proBNP"],
  "Amylase": ["Amylase"],
  "Lipase": ["Lipase"],

  "Blood Group & Rh Typing": ["Blood Group", "BG", "BGRh", "Blood Group Rh", "Group & Rh"],
  "Cross-Match (Compatibility)": ["Cross Match", "X Match", "XM", "Compatibility"],
  "Direct Coombs Test (DCT)": ["DCT", "Direct Coombs"],
  "Indirect Coombs Test (ICT)": ["ICT", "Indirect Coombs"],

  "HBsAg (Hepatitis B)": ["HBsAg", "Australia Antigen", "Hep B Surface Ag"],
  "Anti-HCV (Hepatitis C)": ["Anti HCV", "HCV Ab", "Hepatitis C Antibody"],
  "Anti-HAV IgM (Hepatitis A)": ["Anti HAV", "HAV IgM"],
  "Anti-HEV IgM (Hepatitis E)": ["Anti HEV", "HEV IgM"],
  "HBV DNA (Quantitative)": ["HBV DNA", "Hep B DNA"],
  "HCV RNA (Quantitative)": ["HCV RNA", "Hep C RNA"],
  "HBeAg + Anti-HBe": ["HBeAg", "HBe Antigen"],
  "HIV 1 & 2 Antibody": ["HIV", "HIV I II", "HIV 1 2", "HIV Antibody"],
  "VDRL / RPR (Syphilis)": ["VDRL", "RPR", "Syphilis"],
  "TPHA (Treponema pallidum)": ["TPHA"],
  "Widal Test": ["Widal"],
  "Typhidot IgM + IgG": ["Typhidot"],
  "Dengue NS1 Antigen": ["Dengue NS1", "NS1"],
  "Dengue IgM + IgG": ["Dengue IgM", "Dengue IgG", "Dengue Serology"],
  "Chikungunya IgM": ["Chikungunya", "Chik IgM"],
  "Scrub Typhus IgM": ["Scrub Typhus"],
  "Leptospira IgM": ["Lepto", "Leptospira"],
  "Malaria Parasite (MP)": ["MP", "MPS", "Malaria Parasite", "Malaria Smear"],
  "Malaria Antigen (Rapid)": ["Malaria Antigen", "MP Ag", "Malaria Card"],
  "COVID-19 RT-PCR": ["COVID PCR", "COVID RT PCR", "RTPCR", "COVID Test", "SARS CoV 2 PCR"],
  "COVID-19 Antibody (IgG)": ["COVID Antibody", "COVID Ab", "COVID IgG"],
  "CBNAAT / GeneXpert MTB-RIF": ["CBNAAT", "GeneXpert", "Gene Xpert", "MTB RIF"],
  "AFB Smear (Ziehl-Neelsen)": ["AFB", "AFB Smear", "ZN Stain", "Sputum AFB"],
  "AFB Culture (MGIT)": ["AFB Culture", "MGIT", "TB Culture"],

  "Blood Culture & Sensitivity": ["Blood C/S", "Blood Culture", "BC", "BACT-C"],
  "Urine Culture & Sensitivity": ["Urine C/S", "Urine Culture", "UC"],
  "Pus Culture & Sensitivity": ["Pus C/S", "Pus Culture"],
  "Stool Culture & Sensitivity": ["Stool C/S", "Stool Culture"],
  "Sputum Culture & Sensitivity": ["Sputum C/S", "Sputum Culture"],
  "Throat Swab Culture": ["Throat Swab", "Throat Culture"],
  "Fungal Culture": ["Fungal Culture"],
  "Gram Stain": ["Gram Stain", "Gram"],
  "KOH Mount (Fungal Smear)": ["KOH", "KOH Mount"],

  "Urine Routine & Microscopy": ["Urine R/M", "Urine R/E", "Urine RE", "Urine Routine", "UR", "URM"],
  "Urine Pregnancy Test": ["UPT", "Pregnancy Test", "Urine Beta hCG"],
  "Urine for Bile Salts & Pigments": ["Bile Salts", "Bile Pigments"],
  "Urine Bence-Jones Protein": ["Bence Jones", "BJP"],
  "Stool Routine & Microscopy": ["Stool R/M", "Stool RE", "Stool Routine"],
  "Stool Occult Blood": ["FOB", "Occult Blood", "OB"],
  "Stool for Reducing Substances": ["Reducing Substance", "Reducing Substances"],

  "FSH (Follicle Stimulating Hormone)": ["FSH"],
  "LH (Luteinising Hormone)": ["LH"],
  "Prolactin": ["PRL", "Prolactin"],
  "Estradiol (E2)": ["E2", "Estradiol"],
  "Progesterone": ["Prog", "Progesterone", "P4"],
  // "T" alone is too generic (could mean Testosterone, T3, T4, Temperature).
  "Testosterone (Total)": ["Testo", "Total Testosterone", "T Testo", "Testosterone Total"],
  "Testosterone (Free)": ["Free Testo", "Free T", "FreeT"],
  "AMH (Anti-Müllerian Hormone)": ["AMH", "Anti Mullerian"],
  "DHEAS": ["DHEAS", "DHEA S"],
  "Beta-hCG (Quantitative)": ["BHCG", "Beta hCG", "B hCG", "Quantitative hCG"],
  "Cortisol (AM/PM)": ["Cortisol", "Cort"],
  "Growth Hormone (GH)": ["GH", "Growth Hormone"],
  "IGF-1 (Somatomedin C)": ["IGF1", "IGF-1", "Somatomedin C"],
  "Insulin (Fasting)": ["Insulin", "Fasting Insulin"],
  "C-Peptide": ["C Peptide", "C-Peptide"],
  "ACTH": ["ACTH"],
  "Aldosterone": ["Aldo", "Aldosterone"],
  "Renin (Plasma)": ["PRA", "Renin"],
  "PTH (Parathyroid Hormone, Intact)": ["PTH", "iPTH", "Parathyroid Hormone"],
  "Calcitonin": ["Calcitonin"],

  "PSA (Total)": ["PSA", "Total PSA"],
  "Free PSA": ["Free PSA", "fPSA"],
  "AFP (Alpha-Fetoprotein)": ["AFP", "Alpha Fetoprotein"],
  "CEA": ["CEA"],
  "CA 125": ["CA125", "CA-125"],
  "CA 15-3": ["CA15-3", "CA 153"],
  "CA 19-9": ["CA19-9", "CA 199"],
  "CA 72-4": ["CA72-4", "CA 724"],
  "Beta-2 Microglobulin": ["B2M", "Beta 2 Microglobulin"],
  "Chromogranin A": ["CgA", "Chromogranin"],

  "ANA (Antinuclear Antibody)": ["ANA", "ANA IFA"],
  "ANA Profile (IFA + Blot)": ["ANA Profile", "ANA Blot"],
  "Anti-dsDNA": ["dsDNA", "Anti dsDNA"],
  "Anti-CCP Antibody": ["CCP", "Anti CCP", "ACPA"],
  "RA Factor": ["RA", "RF", "Rheumatoid Factor"],
  "ASO Titre": ["ASO", "ASLO"],
  "HLA-B27": ["HLA B27", "B27"],
  "Complement C3": ["C3"],
  "Complement C4": ["C4"],
  "c-ANCA + p-ANCA": ["ANCA", "c ANCA", "p ANCA"],
  "Lupus Anticoagulant": ["LA", "Lupus Anticoag"],

  "Pap Smear": ["Pap", "Pap Smear", "PAP"],
  "Liquid-Based Cytology (LBC)": ["LBC", "Liquid Cytology"],
  "FNAC (Fine Needle Aspiration Cytology)": ["FNAC", "FNA"],
  "Histopathology - Large Specimen": ["HPE Large", "Histopath Large"],
  "Histopathology - Small Specimen": ["HPE Small", "Histopath Small", "Biopsy"],
  "Bone Marrow Aspiration": ["BMA", "Bone Marrow"],
  "Frozen Section": ["Frozen Section", "FS"],
  "Immunohistochemistry (per marker)": ["IHC"],
  "Karyotyping": ["Karyotype"],
  "FISH (HER2/neu)": ["FISH", "HER2 FISH"],

  "Semen Analysis": ["Semen Analysis", "Semenogram"],
  "CSF Routine + Cytology + Biochemistry": ["CSF", "CSF Analysis", "CSF Study"],
  "Body Fluid Cytology (Pleural/Ascitic)": ["Body Fluid Cytology", "Pleural Fluid Cytology", "Ascitic Fluid Cytology"],

  "Lead (Blood)": ["Lead", "Blood Lead"],
  "G6PD (Quantitative)": ["G6PD"],
  "Sickling Test": ["Sickling Test"],
  "Hemoglobin Electrophoresis": ["Hb Electrophoresis", "Hb EP", "Electrophoresis"],
  "JAK2 V617F Mutation": ["JAK2", "JAK2 Mutation"],
  "BCR-ABL (Qualitative)": ["BCR ABL", "BCR-ABL"],
  "H. pylori Stool Antigen": ["H Pylori", "H. Pylori Ag", "HpSA"],

  "Phenytoin Level": ["Phenytoin", "Dilantin"],
  "Carbamazepine Level": ["Carbamazepine", "Tegretol"],
  "Valproic Acid Level": ["Valproic Acid", "Valproate"],
  "Digoxin Level": ["Digoxin"],
  "Lithium Level": ["Lithium"],
  "Cyclosporine Level": ["Cyclosporine"],
  "Tacrolimus Level (FK-506)": ["Tacrolimus", "FK 506"],
  "Vancomycin (Trough)": ["Vancomycin", "Vanco"],
};

// --- radiology aliases (key = exact canonical name in investigation_master) ---
const RADIOLOGY_ALIASES: Record<string, string[]> = {
  "X-Ray Chest PA View": ["CXR", "Chest X-ray", "Chest XR", "CXR PA", "X-Ray Chest", "Chest Xray"],
  "X-Ray Chest PA + Lateral": ["CXR PA Lat", "Chest X-ray PA Lat"],
  "X-Ray Chest AP (Portable)": ["Portable CXR", "CXR Portable", "Bedside CXR"],
  "X-Ray Abdomen Erect": ["X-Ray Abdomen", "AXR Erect"],
  "X-Ray Abdomen Supine + Erect": ["AXR", "Plain X-Ray Abdomen"],
  "X-Ray KUB (Kidney-Ureter-Bladder)": ["KUB", "X-Ray KUB", "Plain KUB"],
  "X-Ray PNS (Paranasal Sinuses) Water's View": ["X-Ray PNS", "PNS X-Ray", "Water's View"],
  "OPG (Orthopantomogram)": ["OPG", "Orthopantomogram", "Panoramic X-Ray"],
  "Cephalogram (Lateral)": ["Cephalogram", "Lateral Ceph"],
  "X-Ray Knee AP + Lateral": ["X-Ray Knee", "Knee X-Ray"],
  "X-Ray Cervical Spine AP + Lateral": ["X-Ray C Spine", "C Spine X-Ray", "Cervical Spine X-Ray"],
  "X-Ray Lumbosacral Spine AP + Lateral": ["X-Ray LS Spine", "LS Spine X-Ray", "Lumbosacral X-Ray"],
  "X-Ray Dorsal Spine AP + Lateral": ["X-Ray D Spine", "Dorsal Spine X-Ray", "Thoracic Spine X-Ray"],

  "HRCT Chest": ["HRCT", "HRCT Thorax", "High Resolution CT Chest", "CT Chest HRCT", "CT Scan Chest (HRCT)"],
  "CT Chest (Contrast)": ["CECT Chest", "CECT Thorax", "Contrast CT Chest"],
  "CT Chest / Thorax (Plain)": ["NCCT Chest", "Plain CT Chest", "CT Thorax Plain"],
  "CT Brain (Contrast)": ["CECT Brain", "CECT Head", "Contrast CT Brain", "CT Head Contrast"],
  "CT Brain Plain + Contrast": ["CT Brain Plain Contrast"],
  "CT Brain Plain Test": ["NCCT Brain", "NCCT Head", "Plain CT Brain", "CT Head Plain"],
  "CT Abdomen (Plain)": ["NCCT Abdomen", "Plain CT Abdomen"],
  "CT Abdomen + Pelvis (Contrast)": ["CECT Abdomen Pelvis", "Contrast CT Abdomen Pelvis"],
  "CT Abdomen + Pelvis (Plain)": ["NCCT Abdomen Pelvis", "Plain CT Abdomen Pelvis"],
  "CT KUB (Stone Protocol)": ["CT KUB", "Stone Protocol CT", "CT Stone"],
  "CT PNS / Paranasal Sinuses": ["CT PNS", "CT Sinus"],
  "CT Pulmonary Angiogram (CTPA)": ["CTPA", "CT Pulmonary Angio"],
  "CT Coronary Angiogram": ["CT Coronary", "CT Coronary Angio", "CTCA"],
  "CT Calcium Scoring": ["Calcium Score", "Coronary Calcium Score"],
  "CT Neck (Contrast)": ["CECT Neck"],
  "CT Neck (Plain)": ["NCCT Neck", "Plain CT Neck"],
  "CT Spine (Single Region)": ["CT Spine"],
  "CT Triple Phase Liver": ["Triple Phase CT Liver"],

  "MRI Brain (Plain)": ["MRI Brain", "MRI Head", "Plain MRI Brain"],
  "MRI Brain (Contrast)": ["MRI Brain Contrast", "Contrast MRI Brain"],
  "MRI Brain + MRA + MRV": ["MRI Brain MRA MRV"],
  "MRA Brain (Magnetic Resonance Angiography)": ["MRA", "MRA Brain"],
  "MRV Brain (Magnetic Resonance Venography)": ["MRV", "MRV Brain"],
  "MRCP (Magnetic Resonance Cholangiopancreatography)": ["MRCP"],
  "MRI Abdomen (Plain)": ["MRI Abdomen", "Plain MRI Abdomen"],
  "MRI Cervical Spine": ["MRI C Spine", "MRI Cervical"],
  "MRI Dorsal Spine": ["MRI D Spine", "MRI Dorsal", "MRI Thoracic Spine"],
  "MRI Lumbosacral Spine": ["MRI LS Spine", "MRI LS", "MRI Lumbar Spine"],
  "MRI Whole Spine Screening": ["MRI Whole Spine", "Whole Spine MRI"],
  "MRI Knee": ["MRI Knee"],
  "MRI Hip": ["MRI Hip"],
  "MRI Shoulder": ["MRI Shoulder"],
  "MRI Ankle / Foot": ["MRI Ankle", "MRI Foot"],
  "MRI Wrist / Hand": ["MRI Wrist", "MRI Hand"],
  "MRI Pelvis": ["MRI Pelvis"],
  "MRI Breast Bilateral (Contrast)": ["MRI Breast"],

  "USG Abdomen (Whole)": ["USG Abdomen", "Ultrasound Abdomen", "Abdominal Ultrasound", "Whole Abdomen USG"],
  "USG Upper Abdomen": ["Upper Abdomen USG", "USG UA"],
  "USG KUB": ["USG KUB", "Ultrasound KUB"],
  "USG Pelvis (TAS)": ["USG Pelvis", "TAS", "Trans Abdominal USG"],
  "USG TVS (Transvaginal)": ["TVS", "USG TVS", "Transvaginal USG", "Transvaginal Sonography"],
  "USG Obstetric (First Trimester)": ["USG Obs 1st Trim", "First Trimester USG"],
  "USG Obstetric Growth Scan (3rd Trimester)": ["Growth Scan", "USG Growth Scan", "3rd Trim USG"],
  "USG Breast Bilateral": ["USG Breast", "Ultrasound Breast"],
  "USG Neck (Thyroid)": ["USG Thyroid", "Thyroid USG", "USG Neck"],
  "USG Scrotum / Testis": ["USG Scrotum", "Scrotal USG"],
  "USG Soft Tissue (Local)": ["Soft Tissue USG"],
  "NT Scan (11-13 weeks)": ["NT Scan", "Nuchal Translucency"],
  "Anomaly Scan / Level II (18-22 weeks)": ["Anomaly Scan", "Level II Scan", "TIFFA"],

  "Echocardiography 2D + Color Doppler": ["2D Echo", "ECHO", "Echocardiography", "Echo"],
  "Color Doppler – Carotid Bilateral": ["Carotid Doppler", "Carotid Color Doppler"],
  "Color Doppler – Fetal": ["Fetal Doppler"],
  "Color Doppler – Lower Limb Arterial (Single)": ["LL Arterial Doppler", "Arterial Doppler LL"],
  "Color Doppler – Lower Limb Venous (Single)": ["LL Venous Doppler", "Venous Doppler LL"],
  "Color Doppler – Renal Arteries": ["Renal Doppler"],

  "Digital Mammography Bilateral": ["Mammo", "Mammography", "Mammogram"],
  "Digital Mammography Unilateral": ["Unilateral Mammo"],
  "Mammography + USG Breast": ["Mammo + USG"],

  "DEXA Scan – Spine + Hip": ["DEXA", "BMD", "Bone Density", "DEXA Spine Hip"],
  "DEXA Scan – Whole Body": ["DEXA Whole Body"],
  "Bone Age Estimation (Wrist)": ["Bone Age"],

  "HSG (Hysterosalpingography)": ["HSG"],
  "IVP (Intravenous Pyelogram)": ["IVP", "IVU"],
  "MCU (Micturating Cystourethrogram)": ["MCU", "MCUG"],

  "PET-CT Whole Body (FDG)": ["PET CT", "PETCT", "FDG PET", "Whole Body PET CT"],
  "PET-CT Brain (FDG)": ["PET Brain", "FDG PET Brain"],
  "PET-CT Cardiac Viability": ["Cardiac PET", "Viability PET"],
};

async function ensureColumn(table: string): Promise<void> {
  // Idempotent: add aliases column + GIN index. ALTER TABLE ADD COLUMN
  // IF NOT EXISTS is a single statement so it serializes naturally.
  await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}';`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ${table}_aliases_gin ON ${table} USING gin (aliases);`);
}

async function mergeAliases(
  table: string,
  nameColumn: string,
  map: Record<string, string[]>,
  scope?: { orgScoped: boolean },
): Promise<{ updated: number; missing: string[] }> {
  let updated = 0;
  const missing: string[] = [];
  for (const [name, aliases] of Object.entries(map)) {
    if (!aliases.length) continue;
    // Use array_cat + array distinct via subquery so admin-added aliases
    // are preserved and we never insert duplicates.
    const sql = scope?.orgScoped
      ? `UPDATE ${table} SET aliases = (
             SELECT ARRAY(SELECT DISTINCT unnest(array_cat(COALESCE(aliases, '{}'::text[]), $2::text[])))
           )
           WHERE ${nameColumn} = $1
             AND is_active = true
           RETURNING id;`
      : `UPDATE ${table} SET aliases = (
             SELECT ARRAY(SELECT DISTINCT unnest(array_cat(COALESCE(aliases, '{}'::text[]), $2::text[])))
           )
           WHERE ${nameColumn} = $1
             AND is_active = true
           RETURNING id;`;
    const r = await pool.query(sql, [name, aliases]);
    if (r.rowCount && r.rowCount > 0) updated += r.rowCount;
    else missing.push(name);
  }
  return { updated, missing };
}

export async function seedTestAliases(): Promise<void> {
  await ensureColumn("path_test_master");
  await ensureColumn("investigation_master");

  const path = await mergeAliases("path_test_master", "name", PATHOLOGY_ALIASES);
  const rad = await mergeAliases("investigation_master", "investigation_name", RADIOLOGY_ALIASES, { orgScoped: true });

  // Quiet by default — only surface the count and any unmatched canonical
  // names (likely typos in this seed file or master renames upstream).
  console.log(`[Test Aliases Seed] pathology: ${path.updated} rows updated, ${path.missing.length} canonical names not in master`);
  if (path.missing.length) console.log("  unmatched (pathology):", path.missing.slice(0, 10).join(" | "), path.missing.length > 10 ? `...+${path.missing.length - 10} more` : "");
  console.log(`[Test Aliases Seed] radiology: ${rad.updated} rows updated, ${rad.missing.length} canonical names not in master`);
  if (rad.missing.length) console.log("  unmatched (radiology):", rad.missing.slice(0, 10).join(" | "), rad.missing.length > 10 ? `...+${rad.missing.length - 10} more` : "");
}
