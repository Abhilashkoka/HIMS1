import { Router, type IRouter } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { db, labReportsTable, patientsTable, doctorsTable } from "@workspace/db";

const router: IRouter = Router();

const pathologyTestCatalog = [
  { id: 1, testName: "Complete Blood Count (CBC)", testCode: "PATH-001", category: "Hematology", sampleType: "Blood", normalRange: "WBC: 4500-11000/uL, RBC: 4.5-5.5M/uL", unit: "cells/uL", price: 350, turnaroundTime: "4-6 hours" },
  { id: 2, testName: "Blood Glucose Fasting", testCode: "PATH-002", category: "Biochemistry", sampleType: "Blood", normalRange: "70-100 mg/dL", unit: "mg/dL", price: 150, turnaroundTime: "2-4 hours" },
  { id: 3, testName: "Blood Glucose PP", testCode: "PATH-003", category: "Biochemistry", sampleType: "Blood", normalRange: "< 140 mg/dL", unit: "mg/dL", price: 150, turnaroundTime: "2-4 hours" },
  { id: 4, testName: "HbA1c", testCode: "PATH-004", category: "Biochemistry", sampleType: "Blood", normalRange: "< 5.7%", unit: "%", price: 500, turnaroundTime: "6-8 hours" },
  { id: 5, testName: "Lipid Profile", testCode: "PATH-005", category: "Biochemistry", sampleType: "Blood", normalRange: "Total Cholesterol < 200 mg/dL", unit: "mg/dL", price: 600, turnaroundTime: "4-6 hours" },
  { id: 6, testName: "Liver Function Test (LFT)", testCode: "PATH-006", category: "Biochemistry", sampleType: "Blood", normalRange: "SGPT: 7-56 U/L, SGOT: 10-40 U/L", unit: "U/L", price: 700, turnaroundTime: "4-6 hours" },
  { id: 7, testName: "Kidney Function Test (KFT)", testCode: "PATH-007", category: "Biochemistry", sampleType: "Blood", normalRange: "Creatinine: 0.7-1.3 mg/dL, BUN: 7-20 mg/dL", unit: "mg/dL", price: 700, turnaroundTime: "4-6 hours" },
  { id: 8, testName: "Thyroid Profile (T3, T4, TSH)", testCode: "PATH-008", category: "Endocrinology", sampleType: "Blood", normalRange: "TSH: 0.4-4.0 mIU/L", unit: "mIU/L", price: 800, turnaroundTime: "6-8 hours" },
  { id: 9, testName: "Urine Routine & Microscopy", testCode: "PATH-009", category: "Microbiology", sampleType: "Urine", normalRange: "pH: 4.5-8.0", unit: null, price: 200, turnaroundTime: "2-3 hours" },
  { id: 10, testName: "ESR (Erythrocyte Sedimentation Rate)", testCode: "PATH-010", category: "Hematology", sampleType: "Blood", normalRange: "Male: 0-15 mm/hr, Female: 0-20 mm/hr", unit: "mm/hr", price: 150, turnaroundTime: "1-2 hours" },
  { id: 11, testName: "Prothrombin Time (PT/INR)", testCode: "PATH-011", category: "Hematology", sampleType: "Blood", normalRange: "PT: 11-13.5 sec, INR: 0.8-1.1", unit: "sec", price: 400, turnaroundTime: "2-4 hours" },
  { id: 12, testName: "Blood Culture & Sensitivity", testCode: "PATH-012", category: "Microbiology", sampleType: "Blood", normalRange: "No growth", unit: null, price: 1200, turnaroundTime: "48-72 hours" },
  { id: 13, testName: "Serum Electrolytes (Na, K, Cl)", testCode: "PATH-013", category: "Biochemistry", sampleType: "Blood", normalRange: "Na: 136-145 mEq/L, K: 3.5-5.0 mEq/L", unit: "mEq/L", price: 500, turnaroundTime: "2-4 hours" },
  { id: 14, testName: "C-Reactive Protein (CRP)", testCode: "PATH-014", category: "Immunology", sampleType: "Blood", normalRange: "< 10 mg/L", unit: "mg/L", price: 450, turnaroundTime: "4-6 hours" },
  { id: 15, testName: "Vitamin D (25-OH)", testCode: "PATH-015", category: "Biochemistry", sampleType: "Blood", normalRange: "30-100 ng/mL", unit: "ng/mL", price: 1200, turnaroundTime: "24 hours" },
  { id: 16, testName: "Vitamin B12", testCode: "PATH-016", category: "Biochemistry", sampleType: "Blood", normalRange: "200-900 pg/mL", unit: "pg/mL", price: 900, turnaroundTime: "24 hours" },
  { id: 17, testName: "Iron Studies (Serum Iron, TIBC, Ferritin)", testCode: "PATH-017", category: "Hematology", sampleType: "Blood", normalRange: "Ferritin: 12-300 ng/mL", unit: "ng/mL", price: 800, turnaroundTime: "6-8 hours" },
  { id: 18, testName: "Widal Test", testCode: "PATH-018", category: "Serology", sampleType: "Blood", normalRange: "< 1:80", unit: null, price: 300, turnaroundTime: "2-4 hours" },
  { id: 19, testName: "Dengue NS1 Antigen", testCode: "PATH-019", category: "Serology", sampleType: "Blood", normalRange: "Negative", unit: null, price: 500, turnaroundTime: "1-2 hours" },
  { id: 20, testName: "Malaria Parasite (MP)", testCode: "PATH-020", category: "Hematology", sampleType: "Blood", normalRange: "Not detected", unit: null, price: 200, turnaroundTime: "1-2 hours" },
];

router.get("/pathology/tests", async (_req, res): Promise<void> => {
  res.json(pathologyTestCatalog);
});

router.get("/pathology/reports", async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
  const status = req.query.status as string | undefined;

  let conditions = [eq(labReportsTable.testCategory, "pathology")];
  if (patientId) conditions.push(eq(labReportsTable.patientId, patientId));
  if (status) conditions.push(eq(labReportsTable.status, status));

  const reports = await db
    .select({
      id: labReportsTable.id,
      patientId: labReportsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: labReportsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      testName: labReportsTable.testName,
      testCategory: labReportsTable.testCategory,
      status: labReportsTable.status,
      results: labReportsTable.results,
      normalRange: labReportsTable.normalRange,
      remarks: labReportsTable.remarks,
      orderedAt: labReportsTable.orderedAt,
      completedAt: labReportsTable.completedAt,
      createdAt: labReportsTable.createdAt,
    })
    .from(labReportsTable)
    .leftJoin(patientsTable, eq(labReportsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(labReportsTable.doctorId, doctorsTable.id))
    .where(and(...conditions))
    .orderBy(desc(labReportsTable.orderedAt));

  res.json(reports);
});

export default router;
