import { db } from "./index";
import { pathTestMasterTable, pathTatConfigTable, pathReferenceRangesTable } from "./schema/pathology";
import { sql } from "drizzle-orm";

const tests = [
  { name: "Complete Blood Count (CBC)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: "300.00", parameters: [{ name: "WBC", unit: "cells/uL", normalRange: "4500-11000" }, { name: "RBC", unit: "M/uL", normalRange: "4.5-5.5" }, { name: "Hemoglobin", unit: "g/dL", normalRange: "12-17" }, { name: "Hematocrit", unit: "%", normalRange: "36-48" }, { name: "Platelet Count", unit: "K/uL", normalRange: "150-400" }, { name: "MCV", unit: "fL", normalRange: "80-100" }, { name: "MCH", unit: "pg", normalRange: "27-33" }, { name: "MCHC", unit: "g/dL", normalRange: "32-36" }] },
  { name: "Lipid Profile", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 180, price: "500.00", parameters: [{ name: "Total Cholesterol", unit: "mg/dL", normalRange: "<200" }, { name: "LDL", unit: "mg/dL", normalRange: "<100" }, { name: "HDL", unit: "mg/dL", normalRange: ">40" }, { name: "Triglycerides", unit: "mg/dL", normalRange: "<150" }, { name: "VLDL", unit: "mg/dL", normalRange: "5-40" }] },
  { name: "Liver Function Test (LFT)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 180, price: "600.00", parameters: [{ name: "Total Bilirubin", unit: "mg/dL", normalRange: "0.1-1.2" }, { name: "Direct Bilirubin", unit: "mg/dL", normalRange: "0.0-0.3" }, { name: "SGOT (AST)", unit: "U/L", normalRange: "10-40" }, { name: "SGPT (ALT)", unit: "U/L", normalRange: "7-56" }, { name: "ALP", unit: "U/L", normalRange: "44-147" }, { name: "GGT", unit: "U/L", normalRange: "9-48" }, { name: "Total Protein", unit: "g/dL", normalRange: "6.0-8.3" }, { name: "Albumin", unit: "g/dL", normalRange: "3.5-5.0" }] },
  { name: "Kidney Function Test (KFT)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 180, price: "600.00", parameters: [{ name: "Blood Urea", unit: "mg/dL", normalRange: "7-20" }, { name: "Serum Creatinine", unit: "mg/dL", normalRange: "0.7-1.3" }, { name: "Uric Acid", unit: "mg/dL", normalRange: "3.5-7.2" }, { name: "BUN", unit: "mg/dL", normalRange: "6-20" }, { name: "eGFR", unit: "mL/min/1.73m2", normalRange: ">90" }] },
  { name: "Thyroid Profile (T3, T4, TSH)", department: "Endocrinology", tubeColour: "Red (Plain)", tatMinutes: 240, price: "700.00", parameters: [{ name: "T3", unit: "ng/dL", normalRange: "80-200" }, { name: "T4", unit: "ug/dL", normalRange: "4.5-12.0" }, { name: "TSH", unit: "mIU/L", normalRange: "0.4-4.0" }] },
  { name: "Blood Sugar Fasting", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 60, price: "100.00", parameters: [{ name: "Fasting Blood Sugar", unit: "mg/dL", normalRange: "70-100" }] },
  { name: "Blood Sugar PP", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 60, price: "100.00", parameters: [{ name: "Postprandial Blood Sugar", unit: "mg/dL", normalRange: "<140" }] },
  { name: "HbA1c", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: "500.00", parameters: [{ name: "HbA1c", unit: "%", normalRange: "<5.7" }, { name: "Estimated Average Glucose", unit: "mg/dL", normalRange: "<117" }] },
  { name: "ESR", department: "Hematology", tubeColour: "Black (Citrate)", tatMinutes: 60, price: "100.00", parameters: [{ name: "ESR (Westergren)", unit: "mm/hr", normalRange: "Male: 0-15, Female: 0-20" }] },
  { name: "Prothrombin Time (PT/INR)", department: "Hematology", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: "350.00", parameters: [{ name: "PT", unit: "sec", normalRange: "11-13.5" }, { name: "INR", unit: "", normalRange: "0.8-1.1" }] },
  { name: "APTT", department: "Hematology", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: "400.00", parameters: [{ name: "APTT", unit: "sec", normalRange: "25-35" }] },
  { name: "Blood Group & Rh Typing", department: "Blood Bank", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: "150.00", parameters: [{ name: "Blood Group", unit: "", normalRange: "A/B/AB/O" }, { name: "Rh Factor", unit: "", normalRange: "Positive/Negative" }] },
  { name: "Urine Routine & Microscopy", department: "Clinical Pathology", tubeColour: "N/A (Urine Container)", tatMinutes: 60, price: "150.00", parameters: [{ name: "Colour", unit: "", normalRange: "Pale Yellow" }, { name: "pH", unit: "", normalRange: "4.5-8.0" }, { name: "Specific Gravity", unit: "", normalRange: "1.005-1.030" }, { name: "Protein", unit: "", normalRange: "Nil" }, { name: "Glucose", unit: "", normalRange: "Nil" }, { name: "Pus Cells", unit: "/HPF", normalRange: "0-5" }, { name: "RBCs", unit: "/HPF", normalRange: "0-2" }, { name: "Epithelial Cells", unit: "/HPF", normalRange: "Few" }] },
  { name: "Serum Electrolytes", department: "Biochemistry", tubeColour: "Green (Lithium Heparin)", tatMinutes: 120, price: "400.00", parameters: [{ name: "Sodium", unit: "mEq/L", normalRange: "136-145" }, { name: "Potassium", unit: "mEq/L", normalRange: "3.5-5.0" }, { name: "Chloride", unit: "mEq/L", normalRange: "98-106" }] },
  { name: "C-Reactive Protein (CRP)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 120, price: "300.00", parameters: [{ name: "CRP", unit: "mg/L", normalRange: "<10" }] },
  { name: "Vitamin D (25-OH)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 480, price: "1200.00", parameters: [{ name: "25-OH Vitamin D", unit: "ng/mL", normalRange: "30-100" }] },
  { name: "Vitamin B12", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 480, price: "800.00", parameters: [{ name: "Vitamin B12", unit: "pg/mL", normalRange: "200-900" }] },
  { name: "Iron Studies", department: "Hematology", tubeColour: "Red (Plain)", tatMinutes: 240, price: "700.00", parameters: [{ name: "Serum Iron", unit: "ug/dL", normalRange: "60-170" }, { name: "TIBC", unit: "ug/dL", normalRange: "250-400" }, { name: "Ferritin", unit: "ng/mL", normalRange: "12-300" }, { name: "Transferrin Saturation", unit: "%", normalRange: "20-50" }] },
  { name: "Widal Test", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: "250.00", parameters: [{ name: "S. Typhi O", unit: "", normalRange: "<1:80" }, { name: "S. Typhi H", unit: "", normalRange: "<1:80" }, { name: "S. Paratyphi AH", unit: "", normalRange: "<1:80" }, { name: "S. Paratyphi BH", unit: "", normalRange: "<1:80" }] },
  { name: "Dengue NS1 Antigen", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 60, price: "500.00", parameters: [{ name: "NS1 Antigen", unit: "", normalRange: "Negative" }] },
  { name: "Malaria Parasite (MP)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 60, price: "150.00", parameters: [{ name: "Peripheral Smear for MP", unit: "", normalRange: "Not Detected" }, { name: "Rapid Card Test", unit: "", normalRange: "Negative" }] },
  { name: "HIV 1 & 2 Antibody", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: "350.00", parameters: [{ name: "HIV 1 & 2 Ab", unit: "", normalRange: "Non-Reactive" }] },
  { name: "HBsAg (Hepatitis B)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: "300.00", parameters: [{ name: "HBsAg", unit: "", normalRange: "Non-Reactive" }] },
  { name: "Anti-HCV (Hepatitis C)", department: "Serology", tubeColour: "Red (Plain)", tatMinutes: 120, price: "400.00", parameters: [{ name: "Anti-HCV", unit: "", normalRange: "Non-Reactive" }] },
  { name: "Blood Culture & Sensitivity", department: "Microbiology", tubeColour: "Yellow (Blood Culture Bottle)", tatMinutes: 4320, price: "1200.00", parameters: [{ name: "Culture Result", unit: "", normalRange: "No Growth" }, { name: "Organism Isolated", unit: "", normalRange: "N/A" }, { name: "Sensitivity Pattern", unit: "", normalRange: "N/A" }] },
  { name: "Urine Culture & Sensitivity", department: "Microbiology", tubeColour: "N/A (Sterile Container)", tatMinutes: 2880, price: "800.00", parameters: [{ name: "Colony Count", unit: "CFU/mL", normalRange: "<10000" }, { name: "Organism Isolated", unit: "", normalRange: "N/A" }, { name: "Sensitivity Pattern", unit: "", normalRange: "N/A" }] },
  { name: "Stool Routine & Microscopy", department: "Clinical Pathology", tubeColour: "N/A (Stool Container)", tatMinutes: 120, price: "200.00", parameters: [{ name: "Colour", unit: "", normalRange: "Brown" }, { name: "Consistency", unit: "", normalRange: "Formed" }, { name: "Occult Blood", unit: "", normalRange: "Negative" }, { name: "Ova/Cysts", unit: "", normalRange: "Not Seen" }, { name: "Pus Cells", unit: "/HPF", normalRange: "0-5" }] },
  { name: "Semen Analysis", department: "Clinical Pathology", tubeColour: "N/A (Sterile Container)", tatMinutes: 120, price: "400.00", parameters: [{ name: "Volume", unit: "mL", normalRange: "1.5-5.0" }, { name: "Count", unit: "million/mL", normalRange: ">15" }, { name: "Motility", unit: "%", normalRange: ">40" }, { name: "Morphology Normal", unit: "%", normalRange: ">4" }] },
  { name: "Serum Calcium", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: "200.00", parameters: [{ name: "Total Calcium", unit: "mg/dL", normalRange: "8.5-10.5" }, { name: "Ionized Calcium", unit: "mmol/L", normalRange: "1.12-1.32" }] },
  { name: "Serum Phosphorus", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: "200.00", parameters: [{ name: "Phosphorus", unit: "mg/dL", normalRange: "2.5-4.5" }] },
  { name: "Serum Magnesium", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: "250.00", parameters: [{ name: "Magnesium", unit: "mg/dL", normalRange: "1.7-2.2" }] },
  { name: "Amylase", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: "350.00", parameters: [{ name: "Serum Amylase", unit: "U/L", normalRange: "28-100" }] },
  { name: "Lipase", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: "400.00", parameters: [{ name: "Serum Lipase", unit: "U/L", normalRange: "0-160" }] },
  { name: "D-Dimer", department: "Hematology", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: "800.00", parameters: [{ name: "D-Dimer", unit: "ng/mL FEU", normalRange: "<500" }] },
  { name: "Troponin I", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 60, price: "800.00", parameters: [{ name: "Troponin I", unit: "ng/mL", normalRange: "<0.04" }] },
  { name: "Pro-BNP (NT-proBNP)", department: "Biochemistry", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: "1500.00", parameters: [{ name: "NT-proBNP", unit: "pg/mL", normalRange: "<125" }] },
  { name: "PSA (Total)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 240, price: "600.00", parameters: [{ name: "Total PSA", unit: "ng/mL", normalRange: "<4.0" }] },
  { name: "RA Factor", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 120, price: "350.00", parameters: [{ name: "RA Factor", unit: "IU/mL", normalRange: "<14" }] },
  { name: "Anti-CCP Antibody", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: "900.00", parameters: [{ name: "Anti-CCP", unit: "U/mL", normalRange: "<20 (Negative)" }] },
  { name: "ANA (Antinuclear Antibody)", department: "Immunology", tubeColour: "Red (Plain)", tatMinutes: 240, price: "800.00", parameters: [{ name: "ANA by IFA", unit: "", normalRange: "Negative" }, { name: "Titre", unit: "", normalRange: "N/A" }, { name: "Pattern", unit: "", normalRange: "N/A" }] },
  { name: "Procalcitonin", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: "1200.00", parameters: [{ name: "Procalcitonin", unit: "ng/mL", normalRange: "<0.5" }] },
  { name: "Lactate (Lactic Acid)", department: "Biochemistry", tubeColour: "Grey (Fluoride)", tatMinutes: 60, price: "400.00", parameters: [{ name: "Lactate", unit: "mmol/L", normalRange: "0.5-2.2" }] },
  { name: "ABG (Arterial Blood Gas)", department: "Biochemistry", tubeColour: "Green (Heparin Syringe)", tatMinutes: 30, price: "500.00", parameters: [{ name: "pH", unit: "", normalRange: "7.35-7.45" }, { name: "pCO2", unit: "mmHg", normalRange: "35-45" }, { name: "pO2", unit: "mmHg", normalRange: "80-100" }, { name: "HCO3", unit: "mmol/L", normalRange: "22-26" }, { name: "Base Excess", unit: "mmol/L", normalRange: "-2 to +2" }] },
  { name: "Fibrinogen", department: "Hematology", tubeColour: "Blue (Citrate)", tatMinutes: 120, price: "500.00", parameters: [{ name: "Fibrinogen", unit: "mg/dL", normalRange: "200-400" }] },
  { name: "Reticulocyte Count", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: "250.00", parameters: [{ name: "Reticulocyte Count", unit: "%", normalRange: "0.5-2.5" }] },
  { name: "G6PD (Quantitative)", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 240, price: "600.00", parameters: [{ name: "G6PD Activity", unit: "U/g Hb", normalRange: "4.6-13.5" }] },
  { name: "Hemoglobin Electrophoresis", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 480, price: "800.00", parameters: [{ name: "HbA", unit: "%", normalRange: ">95" }, { name: "HbA2", unit: "%", normalRange: "2.0-3.5" }, { name: "HbF", unit: "%", normalRange: "<2" }, { name: "HbS", unit: "%", normalRange: "0" }] },
  { name: "Folate (Folic Acid)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 480, price: "700.00", parameters: [{ name: "Serum Folate", unit: "ng/mL", normalRange: "3.0-17.0" }] },
  { name: "LDH (Lactate Dehydrogenase)", department: "Biochemistry", tubeColour: "Red (Plain)", tatMinutes: 120, price: "300.00", parameters: [{ name: "LDH", unit: "U/L", normalRange: "140-280" }] },
  { name: "Peripheral Blood Smear", department: "Hematology", tubeColour: "Purple (EDTA)", tatMinutes: 120, price: "200.00", parameters: [{ name: "RBC Morphology", unit: "", normalRange: "Normocytic Normochromic" }, { name: "WBC Differential", unit: "", normalRange: "Normal" }, { name: "Platelet Morphology", unit: "", normalRange: "Adequate" }] },
];

async function seed() {
  console.log("Clearing existing pathology data (all tables)...");
  await db.execute(sql`DELETE FROM path_critical_alerts`);
  await db.execute(sql`DELETE FROM path_sample_events`);
  await db.execute(sql`DELETE FROM path_results`);
  await db.execute(sql`DELETE FROM path_qc_log`);
  await db.execute(sql`DELETE FROM path_reports`);
  await db.execute(sql`DELETE FROM path_billing`);
  await db.execute(sql`DELETE FROM path_samples`);
  await db.execute(sql`DELETE FROM path_order_tests`);
  await db.execute(sql`DELETE FROM path_orders`);
  await db.execute(sql`DELETE FROM path_tat_config`);
  await db.execute(sql`DELETE FROM path_reference_ranges`);
  await db.execute(sql`DELETE FROM path_test_master`);
  await db.execute(sql`ALTER SEQUENCE path_test_master_id_seq RESTART WITH 1`);
  await db.execute(sql`ALTER SEQUENCE path_tat_config_id_seq RESTART WITH 1`);
  await db.execute(sql`ALTER SEQUENCE path_orders_id_seq RESTART WITH 1`);
  await db.execute(sql`ALTER SEQUENCE path_samples_id_seq RESTART WITH 1`);
  await db.execute(sql`ALTER SEQUENCE path_billing_id_seq RESTART WITH 1`);
  await db.execute(sql`ALTER SEQUENCE path_reference_ranges_id_seq RESTART WITH 1`);

  console.log(`Seeding ${tests.length} pathology tests...`);
  const inserted = await db.insert(pathTestMasterTable).values(tests).returning();

  console.log("Seeding TAT config for each test...");
  const tatConfigs = inserted.map((t) => ({
    testId: t.id,
    routineTat: t.tatMinutes,
    urgentTat: Math.round(t.tatMinutes * 0.6),
    statTat: Math.round(t.tatMinutes * 0.3),
  }));
  await db.insert(pathTatConfigTable).values(tatConfigs);

  console.log("Seeding reference ranges (age/gender-adjusted)...");
  const refRanges: Array<{
    testId: number;
    parameter: string;
    gender: string;
    ageMin: number;
    ageMax: number;
    lowCritical: string | null;
    low: string | null;
    high: string | null;
    highCritical: string | null;
    unit: string;
    deltaThresholdPct: string | null;
  }> = [];

  const testMap = new Map(inserted.map((t) => [t.name, t]));

  const cbc = testMap.get("Complete Blood Count (CBC)")!;
  refRanges.push(
    { testId: cbc.id, parameter: "Hemoglobin", gender: "male", ageMin: 18, ageMax: 150, lowCritical: "7.0", low: "13.0", high: "17.5", highCritical: "20.0", unit: "g/dL", deltaThresholdPct: "20" },
    { testId: cbc.id, parameter: "Hemoglobin", gender: "female", ageMin: 18, ageMax: 150, lowCritical: "7.0", low: "12.0", high: "16.0", highCritical: "20.0", unit: "g/dL", deltaThresholdPct: "20" },
    { testId: cbc.id, parameter: "Hemoglobin", gender: "all", ageMin: 0, ageMax: 17, lowCritical: "5.0", low: "10.0", high: "16.0", highCritical: "20.0", unit: "g/dL", deltaThresholdPct: "20" },
    { testId: cbc.id, parameter: "WBC", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "2000", low: "4500", high: "11000", highCritical: "30000", unit: "cells/uL", deltaThresholdPct: "50" },
    { testId: cbc.id, parameter: "Platelet Count", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "50", low: "150", high: "400", highCritical: "1000", unit: "K/uL", deltaThresholdPct: "50" },
    { testId: cbc.id, parameter: "RBC", gender: "male", ageMin: 18, ageMax: 150, lowCritical: null, low: "4.5", high: "5.5", highCritical: null, unit: "M/uL", deltaThresholdPct: "15" },
    { testId: cbc.id, parameter: "RBC", gender: "female", ageMin: 18, ageMax: 150, lowCritical: null, low: "4.0", high: "5.0", highCritical: null, unit: "M/uL", deltaThresholdPct: "15" },
    { testId: cbc.id, parameter: "Hematocrit", gender: "male", ageMin: 18, ageMax: 150, lowCritical: "20", low: "38", high: "50", highCritical: "60", unit: "%", deltaThresholdPct: "15" },
    { testId: cbc.id, parameter: "Hematocrit", gender: "female", ageMin: 18, ageMax: 150, lowCritical: "20", low: "36", high: "44", highCritical: "60", unit: "%", deltaThresholdPct: "15" },
    { testId: cbc.id, parameter: "MCV", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "80", high: "100", highCritical: null, unit: "fL", deltaThresholdPct: "10" },
    { testId: cbc.id, parameter: "MCH", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "27", high: "33", highCritical: null, unit: "pg", deltaThresholdPct: "10" },
    { testId: cbc.id, parameter: "MCHC", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "32", high: "36", highCritical: null, unit: "g/dL", deltaThresholdPct: "10" },
  );

  const lft = testMap.get("Liver Function Test (LFT)")!;
  refRanges.push(
    { testId: lft.id, parameter: "Total Bilirubin", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "0.1", high: "1.2", highCritical: "10.0", unit: "mg/dL", deltaThresholdPct: "50" },
    { testId: lft.id, parameter: "Direct Bilirubin", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "0.0", high: "0.3", highCritical: "5.0", unit: "mg/dL", deltaThresholdPct: "50" },
    { testId: lft.id, parameter: "SGOT (AST)", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "10", high: "40", highCritical: "500", unit: "U/L", deltaThresholdPct: "30" },
    { testId: lft.id, parameter: "SGPT (ALT)", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "7", high: "56", highCritical: "500", unit: "U/L", deltaThresholdPct: "30" },
    { testId: lft.id, parameter: "ALP", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "44", high: "147", highCritical: null, unit: "U/L", deltaThresholdPct: "30" },
    { testId: lft.id, parameter: "GGT", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "9", high: "48", highCritical: null, unit: "U/L", deltaThresholdPct: "30" },
    { testId: lft.id, parameter: "Total Protein", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "6.0", high: "8.3", highCritical: null, unit: "g/dL", deltaThresholdPct: "15" },
    { testId: lft.id, parameter: "Albumin", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "1.5", low: "3.5", high: "5.0", highCritical: null, unit: "g/dL", deltaThresholdPct: "20" },
  );

  const kft = testMap.get("Kidney Function Test (KFT)")!;
  refRanges.push(
    { testId: kft.id, parameter: "Blood Urea", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "7", high: "20", highCritical: "100", unit: "mg/dL", deltaThresholdPct: "30" },
    { testId: kft.id, parameter: "Serum Creatinine", gender: "male", ageMin: 18, ageMax: 150, lowCritical: null, low: "0.7", high: "1.3", highCritical: "10.0", unit: "mg/dL", deltaThresholdPct: "25" },
    { testId: kft.id, parameter: "Serum Creatinine", gender: "female", ageMin: 18, ageMax: 150, lowCritical: null, low: "0.6", high: "1.1", highCritical: "10.0", unit: "mg/dL", deltaThresholdPct: "25" },
    { testId: kft.id, parameter: "Uric Acid", gender: "male", ageMin: 18, ageMax: 150, lowCritical: null, low: "3.5", high: "7.2", highCritical: null, unit: "mg/dL", deltaThresholdPct: "20" },
    { testId: kft.id, parameter: "Uric Acid", gender: "female", ageMin: 18, ageMax: 150, lowCritical: null, low: "2.6", high: "6.0", highCritical: null, unit: "mg/dL", deltaThresholdPct: "20" },
    { testId: kft.id, parameter: "BUN", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "6", high: "20", highCritical: "100", unit: "mg/dL", deltaThresholdPct: "30" },
    { testId: kft.id, parameter: "eGFR", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "15", low: "60", high: null, highCritical: null, unit: "mL/min/1.73m2", deltaThresholdPct: "25" },
  );

  const thyroid = testMap.get("Thyroid Profile (T3, T4, TSH)")!;
  refRanges.push(
    { testId: thyroid.id, parameter: "TSH", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "0.01", low: "0.4", high: "4.0", highCritical: "50.0", unit: "mIU/L", deltaThresholdPct: "50" },
    { testId: thyroid.id, parameter: "T3", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "80", high: "200", highCritical: null, unit: "ng/dL", deltaThresholdPct: "30" },
    { testId: thyroid.id, parameter: "T4", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "4.5", high: "12.0", highCritical: null, unit: "ug/dL", deltaThresholdPct: "30" },
  );

  const lipid = testMap.get("Lipid Profile")!;
  refRanges.push(
    { testId: lipid.id, parameter: "Total Cholesterol", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: null, high: "200", highCritical: "300", unit: "mg/dL", deltaThresholdPct: "20" },
    { testId: lipid.id, parameter: "LDL", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: null, high: "100", highCritical: "190", unit: "mg/dL", deltaThresholdPct: "25" },
    { testId: lipid.id, parameter: "HDL", gender: "male", ageMin: 18, ageMax: 150, lowCritical: null, low: "40", high: null, highCritical: null, unit: "mg/dL", deltaThresholdPct: "20" },
    { testId: lipid.id, parameter: "HDL", gender: "female", ageMin: 18, ageMax: 150, lowCritical: null, low: "50", high: null, highCritical: null, unit: "mg/dL", deltaThresholdPct: "20" },
    { testId: lipid.id, parameter: "Triglycerides", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: null, high: "150", highCritical: "500", unit: "mg/dL", deltaThresholdPct: "30" },
    { testId: lipid.id, parameter: "VLDL", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: "5", high: "40", highCritical: null, unit: "mg/dL", deltaThresholdPct: "30" },
  );

  const electrolytes = testMap.get("Serum Electrolytes")!;
  refRanges.push(
    { testId: electrolytes.id, parameter: "Sodium", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "120", low: "136", high: "145", highCritical: "160", unit: "mEq/L", deltaThresholdPct: "5" },
    { testId: electrolytes.id, parameter: "Potassium", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "2.5", low: "3.5", high: "5.0", highCritical: "6.5", unit: "mEq/L", deltaThresholdPct: "15" },
    { testId: electrolytes.id, parameter: "Chloride", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "80", low: "98", high: "106", highCritical: "120", unit: "mEq/L", deltaThresholdPct: "10" },
  );

  const bsf = testMap.get("Blood Sugar Fasting")!;
  refRanges.push(
    { testId: bsf.id, parameter: "Fasting Blood Sugar", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "40", low: "70", high: "100", highCritical: "400", unit: "mg/dL", deltaThresholdPct: "30" },
  );

  const bspp = testMap.get("Blood Sugar PP")!;
  refRanges.push(
    { testId: bspp.id, parameter: "Postprandial Blood Sugar", gender: "all", ageMin: 0, ageMax: 150, lowCritical: "40", low: null, high: "140", highCritical: "400", unit: "mg/dL", deltaThresholdPct: "30" },
  );

  const troponin = testMap.get("Troponin I")!;
  refRanges.push(
    { testId: troponin.id, parameter: "Troponin I", gender: "all", ageMin: 0, ageMax: 150, lowCritical: null, low: null, high: "0.04", highCritical: "0.4", unit: "ng/mL", deltaThresholdPct: "50" },
  );

  if (refRanges.length > 0) {
    await db.insert(pathReferenceRangesTable).values(refRanges);
  }

  console.log(`Done! Seeded ${inserted.length} tests, TAT configs, and ${refRanges.length} reference ranges.`);
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
