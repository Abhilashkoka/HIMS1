import PDFDocument from "pdfkit";
import bwipjs from "bwip-js/node";
import { format } from "date-fns";
import { db, brandingSettingsTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";

interface OrgBrand {
  brandName: string;
  brandTagline: string;
  logoBuffer: Buffer | null;
  footerText: string;
}

async function loadOrgBrand(): Promise<OrgBrand> {
  const fallback: OrgBrand = {
    brandName: "MedCore Hospital & Diagnostics",
    brandTagline: "123 Healthcare Avenue, Medical District, Metro City - 400001 | Phone: +91 22 1234 5678 | NABL: MC-1234",
    logoBuffer: null,
    footerText: "NABL Accredited Laboratory | Reg No: MC-1234",
  };
  try {
    const rows = await db
      .select()
      .from(brandingSettingsTable)
      .where(and(eq(brandingSettingsTable.scope, "organization"), isNull(brandingSettingsTable.scopeId)))
      .limit(1);
    const spec = (rows[0]?.spec || {}) as Record<string, unknown>;
    let logoBuffer: Buffer | null = null;
    const logoUrl = typeof spec.logoDataUrl === "string" ? spec.logoDataUrl : null;
    // Only PNG/JPEG can be embedded by pdfkit reliably.
    if (logoUrl) {
      const m = logoUrl.match(/^data:image\/(png|jpe?g);base64,(.+)$/i);
      if (m) {
        try {
          logoBuffer = Buffer.from(m[2], "base64");
        } catch {
          logoBuffer = null;
        }
      }
    }
    return {
      brandName: (typeof spec.brandName === "string" && spec.brandName.trim()) || fallback.brandName,
      brandTagline: (typeof spec.brandTagline === "string" && spec.brandTagline.trim()) || fallback.brandTagline,
      logoBuffer,
      footerText: (typeof spec.brandTagline === "string" && spec.brandTagline.trim())
        ? spec.brandTagline.trim()
        : fallback.footerText,
    };
  } catch {
    return fallback;
  }
}

interface PatientInfo {
  mrn: string;
  firstName: string;
  lastName: string;
  dateOfBirth: Date | string;
  gender: string;
  phone: string;
  aadhaarNumber?: string | null;
}

interface OrderInfo {
  orderNumber: string;
  createdAt: Date | string;
  priority: string;
}

interface SampleInfo {
  sampleNumber: string;
  sampleType?: string | null;
  barcode?: string | null;
  collectedAt?: Date | string | null;
}

interface ResultRow {
  parameter: string;
  value: string | null;
  unit: string | null;
  normalRange: string | null;
  flag: string | null;
}

interface TestInfo {
  name: string;
  department: string;
}

interface ReportData {
  patient: PatientInfo;
  order: OrderInfo;
  sample: SampleInfo;
  test: TestInfo;
  results: ResultRow[];
  approvedBy: string;
  approvedAt: Date | string;
  reportDate: Date;
}

const COLORS = {
  primary: "#1a1a2e" as const,
  accent: "#0f3460" as const,
  headerBg: "#f8f9fa" as const,
  border: "#dee2e6" as const,
  flagHigh: "#dc2626" as const,
  flagLow: "#2563eb" as const,
  flagCritical: "#991b1b" as const,
  text: "#212529" as const,
  muted: "#6c757d" as const,
  white: "#ffffff" as const,
};

function getTemplateType(testName: string): string {
  const n = testName.toLowerCase();
  if (n.includes("cbc") || n.includes("complete blood count") || n.includes("hemogram")) return "cbc";
  if (n.includes("lft") || n.includes("liver function")) return "lft";
  if (n.includes("kft") || n.includes("kidney function") || n.includes("renal function") || n.includes("rft")) return "kft";
  if (n.includes("lipid") || n.includes("cholesterol")) return "lipid";
  if (n.includes("thyroid") || n.includes("tsh") || n.includes("t3") || n.includes("t4")) return "thyroid";
  if (n.includes("urine") || n.includes("urinalysis")) return "urine";
  if (n.includes("culture") || n.includes("sensitivity") || n.includes("c/s")) return "culture";
  return "general";
}

function getTemplateSubtitle(templateType: string): string {
  const map: Record<string, string> = {
    cbc: "HAEMATOLOGY REPORT",
    lft: "BIOCHEMISTRY REPORT - LIVER FUNCTION",
    kft: "BIOCHEMISTRY REPORT - RENAL FUNCTION",
    lipid: "BIOCHEMISTRY REPORT - LIPID PROFILE",
    thyroid: "ENDOCRINOLOGY REPORT - THYROID PROFILE",
    urine: "CLINICAL PATHOLOGY - URINE ANALYSIS",
    culture: "MICROBIOLOGY REPORT - CULTURE & SENSITIVITY",
    general: "PATHOLOGY REPORT",
  };
  return map[templateType] || "PATHOLOGY REPORT";
}

function flagLabel(flag: string | null): string {
  if (!flag || flag === "normal") return "";
  const m: Record<string, string> = {
    low: "L",
    high: "H",
    critical_low: "LL",
    critical_high: "HH",
    L: "L",
    H: "H",
    LL: "LL",
    HH: "HH",
  };
  return m[flag] || flag;
}

function flagColor(flag: string | null): string {
  if (!flag || flag === "normal") return COLORS.text;
  if (["critical_low", "critical_high", "LL", "HH"].includes(flag)) return COLORS.flagCritical;
  if (["high", "H"].includes(flag)) return COLORS.flagHigh;
  if (["low", "L"].includes(flag)) return COLORS.flagLow;
  return COLORS.text;
}

function calculateAge(dob: Date | string): string {
  const birth = new Date(dob);
  const now = new Date();
  let years = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) years--;
  return `${years} Y`;
}

function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "--";
  return format(new Date(d), "dd-MMM-yyyy, hh:mm a");
}

async function generateBarcodePng(text: string): Promise<Buffer> {
  return bwipjs.toBuffer({
    bcid: "code128",
    text,
    scale: 2,
    height: 12,
    includetext: true,
    textxalign: "center",
    textsize: 8,
  });
}

export async function generateLabReportPdf(data: ReportData): Promise<Buffer> {
  const templateType = getTemplateType(data.test.name);
  const templateSubtitle = getTemplateSubtitle(templateType);
  const brand = await loadOrgBrand();

  return new Promise(async (resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "A4",
        margins: { top: 40, bottom: 60, left: 45, right: 45 },
        info: {
          Title: `Lab Report - ${data.order.orderNumber}`,
          Author: brand.brandName,
          Subject: `${data.test.name} Report`,
        },
      });

      const chunks: Buffer[] = [];
      doc.on("data", (chunk: Buffer) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      const pageWidth = 595.28 - 45 - 45;
      let y = 40;

      if (brand.logoBuffer) {
        try {
          doc.image(brand.logoBuffer, 45, y, { fit: [44, 44] });
        } catch {
          // ignore decode errors and just print text
        }
      }

      doc
        .fontSize(18)
        .font("Helvetica-Bold")
        .fillColor(COLORS.primary)
        .text(brand.brandName, 45, y, { width: pageWidth, align: "center" });
      y += 22;

      doc
        .fontSize(8)
        .font("Helvetica")
        .fillColor(COLORS.muted)
        .text(brand.brandTagline, 45, y, { width: pageWidth, align: "center" });
      y += 16;

      doc
        .moveTo(45, y)
        .lineTo(45 + pageWidth, y)
        .strokeColor(COLORS.primary)
        .lineWidth(2)
        .stroke();
      y += 4;
      doc
        .moveTo(45, y)
        .lineTo(45 + pageWidth, y)
        .strokeColor(COLORS.accent)
        .lineWidth(0.5)
        .stroke();
      y += 12;

      doc
        .fontSize(10)
        .font("Helvetica-Bold")
        .fillColor(COLORS.accent)
        .text(templateSubtitle, 45, y, { width: pageWidth, align: "center" });
      y += 20;

      const boxY = y;
      const boxH = 80;
      doc
        .roundedRect(45, boxY, pageWidth, boxH, 3)
        .fillColor(COLORS.headerBg)
        .fill();

      doc.fillColor(COLORS.text);
      const col1 = 55;
      const col2 = 55 + pageWidth / 2;
      y = boxY + 10;

      doc.fontSize(7.5).font("Helvetica").fillColor(COLORS.muted);
      doc.text("Patient Name", col1, y);
      doc.text("Lab No / Order ID", col2, y);
      y += 10;
      doc.fontSize(9).font("Helvetica-Bold").fillColor(COLORS.text);
      doc.text(`${data.patient.firstName} ${data.patient.lastName}`, col1, y);
      doc.text(data.order.orderNumber, col2, y);
      y += 14;

      doc.fontSize(7.5).font("Helvetica").fillColor(COLORS.muted);
      doc.text("Age / Gender", col1, y);
      doc.text("Sample Collected", col2, y);
      y += 10;
      doc.fontSize(9).font("Helvetica-Bold").fillColor(COLORS.text);
      doc.text(`${calculateAge(data.patient.dateOfBirth)} / ${data.patient.gender}`, col1, y);
      doc.text(fmtDate(data.sample.collectedAt), col2, y);
      y += 14;

      doc.fontSize(7.5).font("Helvetica").fillColor(COLORS.muted);
      doc.text("MRN / Phone", col1, y);
      doc.text("Report Date", col2, y);
      y += 10;
      doc.fontSize(9).font("Helvetica-Bold").fillColor(COLORS.text);
      doc.text(`${data.patient.mrn} / ${data.patient.phone}`, col1, y);
      doc.text(fmtDate(data.reportDate), col2, y);

      y = boxY + boxH + 8;

      if (data.sample.sampleType || data.order.priority !== "routine") {
        doc.fontSize(7.5).font("Helvetica").fillColor(COLORS.muted);
        const extras: string[] = [];
        if (data.sample.sampleType) extras.push(`Sample: ${data.sample.sampleType}`);
        if (data.order.priority !== "routine") extras.push(`Priority: ${data.order.priority.toUpperCase()}`);
        extras.push(`Sample No: ${data.sample.sampleNumber}`);
        doc.text(extras.join("  |  "), col1, y);
        y += 14;
      }

      doc
        .fontSize(9)
        .font("Helvetica-Bold")
        .fillColor(COLORS.primary)
        .text(data.test.name.toUpperCase(), 45, y);
      y += 4;
      doc.moveTo(45, y + 10).lineTo(45 + pageWidth, y + 10).strokeColor(COLORS.border).lineWidth(0.5).stroke();
      y += 16;

      const colWidths = [pageWidth * 0.35, pageWidth * 0.18, pageWidth * 0.10, pageWidth * 0.27, pageWidth * 0.10];
      const colX = [45];
      for (let i = 1; i < colWidths.length; i++) colX.push(colX[i - 1] + colWidths[i - 1]);

      const headers = ["Parameter", "Result", "Unit", "Reference Range", "Flag"];
      doc.rect(45, y, pageWidth, 18).fillColor(COLORS.primary).fill();
      doc.fontSize(8).font("Helvetica-Bold").fillColor(COLORS.white);
      headers.forEach((h, i) => {
        doc.text(h, colX[i] + 4, y + 5, { width: colWidths[i] - 8 });
      });
      y += 18;

      let rowIndex = 0;
      for (const r of data.results) {
        if (y > 700) {
          doc.addPage();
          y = 40;
        }

        const rowH = 18;
        if (rowIndex % 2 === 0) {
          doc.rect(45, y, pageWidth, rowH).fillColor("#f8f9fa").fill();
        }

        doc.fontSize(8).font("Helvetica").fillColor(COLORS.text);
        doc.text(r.parameter, colX[0] + 4, y + 5, { width: colWidths[0] - 8 });

        const valColor = flagColor(r.flag);
        const isCritical = ["critical_low", "critical_high", "LL", "HH"].includes(r.flag || "");
        doc.font(isCritical ? "Helvetica-Bold" : "Helvetica").fillColor(valColor);
        doc.text(r.value || "--", colX[1] + 4, y + 5, { width: colWidths[1] - 8 });

        doc.font("Helvetica").fillColor(COLORS.text);
        doc.text(r.unit || "", colX[2] + 4, y + 5, { width: colWidths[2] - 8 });
        doc.text(r.normalRange || "--", colX[3] + 4, y + 5, { width: colWidths[3] - 8 });

        const fl = flagLabel(r.flag);
        if (fl) {
          doc.font("Helvetica-Bold").fillColor(valColor);
          doc.text(fl, colX[4] + 4, y + 5, { width: colWidths[4] - 8 });
        }

        doc.moveTo(45, y + rowH).lineTo(45 + pageWidth, y + rowH).strokeColor("#e9ecef").lineWidth(0.3).stroke();
        y += rowH;
        rowIndex++;
      }

      doc.moveTo(45, y).lineTo(45 + pageWidth, y).strokeColor(COLORS.border).lineWidth(0.5).stroke();
      y += 6;

      if (templateType === "culture") {
        doc.fontSize(7).font("Helvetica-Oblique").fillColor(COLORS.muted);
        doc.text("Note: Antibiotic sensitivity interpretation - S: Sensitive, R: Resistant, I: Intermediate", 55, y);
        y += 12;
        doc.text("Culture results are preliminary. Final identification may require additional testing.", 55, y);
        y += 16;
      }

      const flagLegendY = y;
      doc.fontSize(7).font("Helvetica").fillColor(COLORS.muted);
      doc.text("Flag Legend:  ", 55, flagLegendY);
      const legendX = 55 + doc.widthOfString("Flag Legend:  ");
      doc.fillColor(COLORS.flagLow).text("L = Low", legendX, flagLegendY);
      const lx2 = legendX + doc.widthOfString("L = Low") + 12;
      doc.fillColor(COLORS.flagHigh).text("H = High", lx2, flagLegendY);
      const lx3 = lx2 + doc.widthOfString("H = High") + 12;
      doc.fillColor(COLORS.flagCritical).text("LL = Critical Low", lx3, flagLegendY);
      const lx4 = lx3 + doc.widthOfString("LL = Critical Low") + 12;
      doc.fillColor(COLORS.flagCritical).text("HH = Critical High", lx4, flagLegendY);
      y += 24;

      if (y > 650) {
        doc.addPage();
        y = 40;
      }

      doc.moveTo(45, y).lineTo(45 + pageWidth, y).strokeColor(COLORS.border).lineWidth(0.3).stroke();
      y += 16;

      const sigX = 45 + pageWidth - 200;
      doc.fontSize(8).font("Helvetica").fillColor(COLORS.muted).text("Verified & Signed by:", sigX, y);
      y += 12;
      doc.fontSize(10).font("Helvetica-Bold").fillColor(COLORS.primary).text(data.approvedBy, sigX, y);
      y += 14;
      doc.fontSize(8).font("Helvetica").fillColor(COLORS.muted).text("Pathologist", sigX, y);
      y += 10;
      doc.fontSize(7).font("Helvetica").fillColor(COLORS.muted).text(`Approved: ${fmtDate(data.approvedAt)}`, sigX, y);
      y += 8;

      doc.rect(sigX, y, 150, 30).strokeColor(COLORS.border).lineWidth(0.5).stroke();
      doc.fontSize(7).font("Helvetica-Oblique").fillColor("#adb5bd").text("Digital Signature", sigX + 40, y + 10);

      const barcodeText = data.sample.barcode || data.sample.sampleNumber || data.order.orderNumber;
      try {
        const barcodePng = await generateBarcodePng(barcodeText);
        const barcodeX = 45 + (pageWidth - 160) / 2;
        const barcodeY = 780;
        doc.image(barcodePng, barcodeX, barcodeY, { width: 160, height: 30 });
      } catch (_) {
        doc.fontSize(7).font("Courier").fillColor(COLORS.muted).text(barcodeText, 45, 790, { width: pageWidth, align: "center" });
      }

      doc.fontSize(6).font("Helvetica").fillColor("#adb5bd");
      doc.text("This is a computer-generated report. No signature is required if generated electronically.", 45, 815, { width: pageWidth, align: "center" });
      doc.text(`${brand.footerText} | ${brand.brandName}`, 45, 823, { width: pageWidth, align: "center" });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
