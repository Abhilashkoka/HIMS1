/**
 * VC patient summary + follow-up letter PDF generators (Task #960).
 *
 * Uses pdfkit (already a dep — see services/labReportPdf.ts) and
 * writes to disk under VC_AI_PDF_DIR (default ./vc-ai-pdfs/<orgId>/).
 * The returned URL is a relative path that the api-server later
 * serves via a static-file route or signed URL — out of scope here.
 */
import PDFDocument from "pdfkit";
import { existsSync, mkdirSync, createWriteStream } from "fs";
import { resolve, join } from "path";

const PDF_ROOT = resolve(process.env.VC_AI_PDF_DIR ?? "./vc-ai-pdfs");

function ensureDir(orgId: number): string {
  const dir = join(PDF_ROOT, String(orgId));
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

export interface PatientSummaryPdfInput {
  orgId: number;
  appointmentId: number;
  patientName: string;
  doctorName: string;
  visitDate: Date;
  greeting: string;
  body: string;
  closing: string;
  prescriptions: Array<{ name: string; instructions?: string }>;
  followUpPlan?: string;
  /** Optional translated copy appended below the English body. */
  translated?: { language: string; greeting: string; body: string; closing: string } | null;
}

export async function generatePatientSummaryPdf(
  input: PatientSummaryPdfInput,
): Promise<{ relativePath: string; absolutePath: string }> {
  const dir = ensureDir(input.orgId);
  const filename = `summary-${input.appointmentId}-${Date.now()}.pdf`;
  const absolutePath = join(dir, filename);
  const relativePath = `/vc-ai-pdfs/${input.orgId}/${filename}`;

  await new Promise<void>((res, rej) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const out = createWriteStream(absolutePath);
    doc.pipe(out);
    out.on("finish", () => res());
    out.on("error", rej);

    doc.fontSize(18).text("Visit Summary", { align: "center" });
    doc.moveDown(0.5);
    doc
      .fontSize(10)
      .text(`Patient: ${input.patientName}`)
      .text(`Doctor: ${input.doctorName}`)
      .text(`Date: ${input.visitDate.toISOString().slice(0, 10)}`);
    doc.moveDown();

    doc.fontSize(11).text(input.greeting);
    doc.moveDown(0.5);
    doc.text(input.body, { align: "left" });
    doc.moveDown(0.5);

    if (input.prescriptions.length > 0) {
      doc.fontSize(12).text("Prescriptions", { underline: true });
      doc.fontSize(10);
      for (const p of input.prescriptions) {
        doc.text(`• ${p.name}${p.instructions ? ` — ${p.instructions}` : ""}`);
      }
      doc.moveDown(0.5);
    }

    if (input.followUpPlan) {
      doc.fontSize(12).text("Follow-up plan", { underline: true });
      doc.fontSize(10).text(input.followUpPlan);
      doc.moveDown(0.5);
    }

    doc.fontSize(11).text(input.closing);

    if (input.translated) {
      doc.addPage();
      doc.fontSize(14).text(`Translation (${input.translated.language})`, { align: "center" });
      doc.moveDown();
      doc.fontSize(11).text(input.translated.greeting);
      doc.moveDown(0.5);
      doc.text(input.translated.body);
      doc.moveDown(0.5);
      doc.text(input.translated.closing);
    }

    doc.moveDown(2);
    doc
      .fontSize(8)
      .fillColor("#666")
      .text(
        "This summary was AI-drafted and reviewed by your doctor. It is not a substitute for in-person care.",
        { align: "center" },
      );
    doc.end();
  });

  return { relativePath, absolutePath };
}

export interface FollowupLetterPdfInput {
  orgId: number;
  appointmentId: number;
  patientName: string;
  doctorName: string;
  subject: string;
  body: string;
  signOff: string;
}

export async function generateFollowupLetterPdf(
  input: FollowupLetterPdfInput,
): Promise<{ relativePath: string; absolutePath: string }> {
  const dir = ensureDir(input.orgId);
  const filename = `followup-${input.appointmentId}-${Date.now()}.pdf`;
  const absolutePath = join(dir, filename);
  const relativePath = `/vc-ai-pdfs/${input.orgId}/${filename}`;

  await new Promise<void>((res, rej) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const out = createWriteStream(absolutePath);
    doc.pipe(out);
    out.on("finish", () => res());
    out.on("error", rej);

    doc.fontSize(16).text("Follow-up", { align: "center" });
    doc.moveDown();
    doc.fontSize(11).text(`Subject: ${input.subject}`);
    doc.moveDown(0.5);
    doc.text(`Dear ${input.patientName},`);
    doc.moveDown(0.5);
    doc.text(input.body);
    doc.moveDown();
    doc.text(input.signOff);
    doc.moveDown();
    doc.text(`— Dr. ${input.doctorName}`);
    doc.end();
  });

  return { relativePath, absolutePath };
}
