import { Router, type IRouter } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { db, labReportsTable, patientsTable, doctorsTable } from "@workspace/db";

const router: IRouter = Router();

const radiologyTestCatalog = [
  { id: 1, testName: "Chest X-Ray (PA View)", testCode: "RAD-001", category: "X-Ray", modality: "X-Ray", bodyPart: "Chest", price: 400, preparationInstructions: "Remove metallic objects from chest area" },
  { id: 2, testName: "X-Ray Spine (AP/Lateral)", testCode: "RAD-002", category: "X-Ray", modality: "X-Ray", bodyPart: "Spine", price: 500, preparationInstructions: "No special preparation required" },
  { id: 3, testName: "X-Ray Abdomen (Erect)", testCode: "RAD-003", category: "X-Ray", modality: "X-Ray", bodyPart: "Abdomen", price: 400, preparationInstructions: null },
  { id: 4, testName: "X-Ray Knee Joint (AP/Lateral)", testCode: "RAD-004", category: "X-Ray", modality: "X-Ray", bodyPart: "Knee", price: 400, preparationInstructions: null },
  { id: 5, testName: "USG Abdomen & Pelvis", testCode: "RAD-005", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Abdomen/Pelvis", price: 1200, preparationInstructions: "Full bladder required. Fast for 6-8 hours before exam." },
  { id: 6, testName: "USG Obstetric (Pregnancy)", testCode: "RAD-006", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Pelvis", price: 1500, preparationInstructions: "Full bladder may be required for early pregnancy scans" },
  { id: 7, testName: "USG Thyroid", testCode: "RAD-007", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Neck", price: 800, preparationInstructions: "No special preparation" },
  { id: 8, testName: "USG KUB (Kidney, Ureter, Bladder)", testCode: "RAD-008", category: "Ultrasound", modality: "Ultrasound", bodyPart: "Abdomen", price: 1000, preparationInstructions: "Full bladder required" },
  { id: 9, testName: "CT Scan Brain (Plain)", testCode: "RAD-009", category: "CT Scan", modality: "CT", bodyPart: "Head", price: 3500, preparationInstructions: "Remove hair clips and earrings" },
  { id: 10, testName: "CT Scan Brain (Contrast)", testCode: "RAD-010", category: "CT Scan", modality: "CT", bodyPart: "Head", price: 5000, preparationInstructions: "Fast for 4 hours. Inform about kidney issues or contrast allergy." },
  { id: 11, testName: "CT Scan Chest (HRCT)", testCode: "RAD-011", category: "CT Scan", modality: "CT", bodyPart: "Chest", price: 4500, preparationInstructions: "Remove metallic objects" },
  { id: 12, testName: "CT Scan Abdomen (Contrast)", testCode: "RAD-012", category: "CT Scan", modality: "CT", bodyPart: "Abdomen", price: 5500, preparationInstructions: "Fast for 6 hours. Kidney function test required." },
  { id: 13, testName: "MRI Brain (Plain)", testCode: "RAD-013", category: "MRI", modality: "MRI", bodyPart: "Head", price: 6000, preparationInstructions: "No metallic implants. Remove all metallic items." },
  { id: 14, testName: "MRI Spine (Lumbar)", testCode: "RAD-014", category: "MRI", modality: "MRI", bodyPart: "Spine", price: 7000, preparationInstructions: "No metallic implants allowed in MRI suite" },
  { id: 15, testName: "MRI Knee Joint", testCode: "RAD-015", category: "MRI", modality: "MRI", bodyPart: "Knee", price: 6500, preparationInstructions: "No metallic implants. Inform about any surgical history." },
  { id: 16, testName: "ECG (Electrocardiogram)", testCode: "RAD-016", category: "Cardiac", modality: "ECG", bodyPart: "Heart", price: 300, preparationInstructions: "Relax for 10 minutes before test" },
  { id: 17, testName: "2D Echocardiography", testCode: "RAD-017", category: "Cardiac", modality: "Echo", bodyPart: "Heart", price: 2000, preparationInstructions: "No special preparation" },
  { id: 18, testName: "TMT (Treadmill Test)", testCode: "RAD-018", category: "Cardiac", modality: "Stress Test", bodyPart: "Heart", price: 2500, preparationInstructions: "Wear comfortable clothes and shoes. Avoid heavy meals 2 hours before." },
  { id: 19, testName: "Mammography", testCode: "RAD-019", category: "X-Ray", modality: "Mammography", bodyPart: "Breast", price: 1800, preparationInstructions: "Schedule 1 week after menstrual period. Do not use deodorant or powder." },
  { id: 20, testName: "Bone Densitometry (DEXA Scan)", testCode: "RAD-020", category: "Special", modality: "DEXA", bodyPart: "Full Body", price: 2500, preparationInstructions: "Do not take calcium supplements 24 hours before scan" },
];

router.get("/radiology/tests", async (_req, res): Promise<void> => {
  res.json(radiologyTestCatalog);
});

router.get("/radiology/reports", async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
  const status = req.query.status as string | undefined;

  let conditions: any[] = [eq(labReportsTable.testCategory, "radiology")];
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
