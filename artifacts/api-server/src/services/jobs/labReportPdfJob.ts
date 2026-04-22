/**
 * Background job: regenerate the PDF for an approved pathology report and
 * persist the path on `path_reports` + activity_log.
 *
 * Extracted from the inline `autoGenerateReport` logic in routes/pathology.ts
 * so it can run on a worker. The route now calls `enqueueLabReportPdf` and
 * returns immediately while the heavy pdfkit work happens out-of-band.
 *
 * The payload carries only IDs — every piece of data is re-fetched from the
 * database when the worker runs. This keeps the queue payload small and
 * tolerant of replay (BullMQ retries) — the worker always sees the latest
 * state of the order/results.
 */

import fs from "fs";
import path from "path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  patientsTable,
  pathOrdersTable,
  pathSamplesTable,
  pathResultsTable,
  pathTestMasterTable,
  pathReportsTable,
  labReportsTable,
  activityLogTable,
} from "@workspace/db";
import { generateLabReportPdf } from "../labReportPdf";

/**
 * Mirror of `syncLabReportStatus` in routes/pathology.ts. Kept in sync with
 * that function — when the auto-PDF job completes, the patient-facing
 * lab_reports row must transition to "completed" with the formatted result
 * lines and the PDF link in remarks.
 */
async function syncLabReportStatus(
  patientId: number,
  testName: string,
  status: string,
  results?: Array<{ parameter: string; value: string | null; unit: string | null; normalRange: string | null; flag: string | null }>,
  pdfUrl?: string
): Promise<void> {
  try {
    const validPriorStates =
      status === "processing" ? ["pending", "processing"] :
      status === "completed" ? ["pending", "processing"] :
      ["pending"];

    const matchingReports = await db
      .select({ id: labReportsTable.id })
      .from(labReportsTable)
      .where(
        and(
          eq(labReportsTable.patientId, patientId),
          eq(labReportsTable.testName, testName),
          eq(labReportsTable.testCategory, "pathology"),
          inArray(labReportsTable.status, validPriorStates)
        )
      )
      .orderBy(desc(labReportsTable.createdAt))
      .limit(1);

    if (matchingReports.length === 0) return;

    const updates: Record<string, unknown> = { status };
    if (status === "completed") updates.completedAt = new Date();

    if (results && results.length > 0) {
      const formatted = results
        .map((r) => {
          let line = `${r.parameter}: ${r.value || "--"}`;
          if (r.unit) line += ` ${r.unit}`;
          if (r.normalRange) line += ` (Ref: ${r.normalRange})`;
          if (r.flag && r.flag !== "normal") line += ` [${r.flag.toUpperCase()}]`;
          return line;
        })
        .join("\n");
      updates.results = formatted;

      const ranges = results
        .filter((r) => r.normalRange)
        .map((r) => `${r.parameter}: ${r.normalRange}`)
        .join("; ");
      if (ranges) updates.normalRange = ranges;
    }

    if (pdfUrl) updates.remarks = `PDF Report: ${pdfUrl}`;

    await db
      .update(labReportsTable)
      .set(updates)
      .where(eq(labReportsTable.id, matchingReports[0].id));
  } catch (e) {
    console.error("[Job pdf:lab-report] Failed to sync lab_reports status:", e);
  }
}

export interface LabReportPdfJobPayload {
  /** path_results.id of the result that triggered the (re)generation. */
  resultId: number;
  /** Cached at enqueue time so we still know who approved even if the
   *  result row is later edited. Optional — the row's data wins if absent. */
  approvedBy?: string;
  approvedAt?: string; // ISO timestamp
}

export interface LabReportPdfJobResult {
  generated: boolean;
  pdfUrl?: string;
  reason?: string;
}

export async function runLabReportPdfJob(
  payload: LabReportPdfJobPayload
): Promise<LabReportPdfJobResult> {
  const [approvedResult] = await db
    .select()
    .from(pathResultsTable)
    .where(eq(pathResultsTable.id, payload.resultId))
    .limit(1);
  if (!approvedResult) return { generated: false, reason: "result_missing" };

  const [sample] = await db
    .select()
    .from(pathSamplesTable)
    .where(eq(pathSamplesTable.id, approvedResult.sampleId))
    .limit(1);
  if (!sample?.orderId) return { generated: false, reason: "sample_missing" };

  const allResults = await db
    .select()
    .from(pathResultsTable)
    .where(
      and(
        eq(pathResultsTable.sampleId, approvedResult.sampleId),
        eq(pathResultsTable.testId, approvedResult.testId)
      )
    );

  const activeResults = allResults.filter((r) => r.status !== "rejected");
  const allApproved =
    activeResults.length > 0 && activeResults.every((r) => r.status === "approved");
  if (!allApproved) return { generated: false, reason: "not_all_approved" };

  // Capture for the lab_reports sync below — same shape used by the inline
  // legacy code path.
  const formattedResults = activeResults.map((r) => ({
    parameter: r.parameter,
    value: r.value,
    unit: r.unit,
    normalRange: r.normalRange,
    flag: r.flag,
  }));

  const [order] = await db
    .select()
    .from(pathOrdersTable)
    .where(eq(pathOrdersTable.id, sample.orderId));
  if (!order) return { generated: false, reason: "order_missing" };

  const [patient] = await db
    .select()
    .from(patientsTable)
    .where(eq(patientsTable.id, order.patientId));
  if (!patient) return { generated: false, reason: "patient_missing" };

  const [test] = await db
    .select()
    .from(pathTestMasterTable)
    .where(eq(pathTestMasterTable.id, approvedResult.testId));

  const pdfBuf = await generateLabReportPdf({
    patient: {
      mrn: patient.mrn,
      firstName: patient.firstName,
      lastName: patient.lastName,
      dateOfBirth: patient.dateOfBirth,
      gender: patient.gender,
      phone: patient.phone,
      aadhaarNumber: patient.aadhaarNumber,
    },
    order: {
      orderNumber: order.orderNumber,
      createdAt: order.createdAt,
      priority: order.priority,
    },
    sample: {
      sampleNumber: sample.sampleNumber,
      sampleType: sample.sampleType,
      barcode: sample.barcode,
      collectedAt: sample.collectedAt,
    },
    test: {
      name: test?.name || "Laboratory Test",
      department: test?.department || "General",
    },
    results: formattedResults,
    approvedBy: payload.approvedBy || (approvedResult as any).approvedBy || "Pathologist",
    approvedAt: payload.approvedAt
      ? new Date(payload.approvedAt)
      : (approvedResult as any).approvedAt || new Date(),
    reportDate: new Date(),
  });

  const reportsDir = path.join(process.cwd(), "reports");
  if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });

  const fileName = `${order.orderNumber}_${
    test?.name?.replace(/[^a-zA-Z0-9]/g, "_") || "test"
  }_${Date.now()}.pdf`;
  const filePath = path.join(reportsDir, fileName);
  fs.writeFileSync(filePath, pdfBuf);

  const pdfUrl = `/api/pathology/reports/pdf/${fileName}`;

  const [existing] = await db
    .select({ id: pathReportsTable.id })
    .from(pathReportsTable)
    .where(eq(pathReportsTable.orderId, sample.orderId))
    .limit(1);

  if (!existing) {
    await db.insert(pathReportsTable).values({
      orderId: sample.orderId,
      pdfUrl,
      dispatchedVia: "auto",
      dispatchedAt: new Date(),
    });
  } else {
    await db
      .update(pathReportsTable)
      .set({ pdfUrl, dispatchedAt: new Date() })
      .where(eq(pathReportsTable.id, existing.id));
  }

  await db.insert(activityLogTable).values({
    type: "report_generated",
    description: `PDF report auto-generated for ${
      test?.name || "Lab Test"
    } - ${order.orderNumber} (Patient: ${patient.firstName} ${patient.lastName})`,
    branchId: patient.registrationBranchId ?? null,
  });

  // Mirror of the legacy inline behaviour: mark the patient-facing
  // lab_reports row as completed and surface the PDF link in remarks.
  await syncLabReportStatus(
    order.patientId,
    test?.name || "",
    "completed",
    formattedResults,
    pdfUrl
  );

  return { generated: true, pdfUrl };
}
