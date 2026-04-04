import { format } from "date-fns";

const esc = (str: string | null | undefined) =>
  (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export interface PrintPrescriptionOptions {
  patientName: string;
  patientMrn?: string;
  patientAge?: string;
  patientGender?: string;
  doctorName: string;
  admissionId?: number;
}

export function printPrescription(rx: any, opts: PrintPrescriptionOptions) {
  const printWindow = window.open("", "_blank");
  if (!printWindow) return;
  const meds = Array.isArray(rx.medications) ? rx.medications : [];
  printWindow.document.write(`
    <html><head><title>Prescription</title>
    <style>
      body { font-family: 'Segoe UI', sans-serif; padding: 40px; max-width: 800px; margin: 0 auto; color: #1a1a1a; }
      h1 { font-size: 20px; text-align: center; border-bottom: 2px solid #333; padding-bottom: 10px; }
      .patient-info { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 16px 0; font-size: 13px; }
      .patient-info span { color: #666; }
      .header-note, .footer-note { background: #f8f8f8; padding: 12px; border-radius: 4px; margin: 12px 0; font-size: 13px; }
      table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 13px; }
      th { background: #f0f0f0; text-align: left; padding: 8px; font-weight: 600; border: 1px solid #ddd; }
      td { padding: 8px; border: 1px solid #ddd; }
      .section-title { font-size: 14px; font-weight: 600; margin: 20px 0 8px; text-transform: uppercase; color: #444; letter-spacing: 0.5px; }
      .tests { margin: 8px 0; font-size: 13px; }
      .tests li { margin: 4px 0; }
      .diagnosis { background: #f0f7ff; padding: 12px; border-radius: 4px; margin: 12px 0; font-size: 13px; }
      .footer { margin-top: 40px; display: flex; justify-content: space-between; font-size: 12px; color: #666; }
      .signature { margin-top: 60px; text-align: right; }
      .signature-line { border-top: 1px solid #333; width: 200px; margin-left: auto; padding-top: 4px; }
      @media print { body { padding: 20px; } }
    </style></head><body>
    <h1>MedCore HIMS -- Prescription</h1>
    <div class="patient-info">
      <div><span>Patient:</span> <strong>${esc(opts.patientName)}</strong></div>
      <div><span>Date:</span> ${format(new Date(rx.createdAt || new Date()), "MMM d, yyyy")}</div>
      ${opts.patientMrn ? `<div><span>MRN:</span> ${esc(opts.patientMrn)}</div>` : ""}
      <div><span>Doctor:</span> Dr. ${esc(opts.doctorName)}</div>
      ${opts.patientAge || opts.patientGender ? `<div><span>Age/Gender:</span> ${esc(opts.patientAge) || "--"} / ${esc(opts.patientGender) || "--"}</div>` : ""}
      ${opts.admissionId ? `<div><span>Admission:</span> #${opts.admissionId}</div>` : ""}
    </div>
    ${rx.headerNote ? `<div class="header-note">${esc(rx.headerNote)}</div>` : ""}
    ${rx.diagnosis ? `<div class="diagnosis"><strong>Diagnosis:</strong> ${esc(rx.diagnosis)}</div>` : ""}
    ${meds.length > 0 ? `
      <div class="section-title">Medications</div>
      <table>
        <thead><tr><th>#</th><th>Medicine</th><th>Dose</th><th>Frequency</th><th>Duration</th><th>Route</th><th>Instructions</th></tr></thead>
        <tbody>${meds.map((m: any, i: number) => `<tr><td>${i + 1}</td><td>${esc(m.name)}</td><td>${esc(m.dosage)}</td><td>${esc(m.frequency)}</td><td>${esc(m.duration)}</td><td>${esc(m.route)}</td><td>${esc(m.instructions) || "--"}</td></tr>`).join("")}</tbody>
      </table>` : ""}
    ${rx.pathologyTests?.length ? `<div class="section-title">Pathology Tests</div><ul class="tests">${rx.pathologyTests.map((t: string) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
    ${rx.radiologyTests?.length ? `<div class="section-title">Radiology Tests</div><ul class="tests">${rx.radiologyTests.map((t: string) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
    ${rx.surgeryRecommendation ? `<div class="section-title">Surgery Recommendation</div><p style="font-size:13px">${esc(rx.surgeryRecommendation)}</p>` : ""}
    ${rx.footerNote ? `<div class="footer-note">${esc(rx.footerNote)}</div>` : ""}
    <div class="signature"><div class="signature-line">Dr. ${esc(opts.doctorName)}</div></div>
    <div class="footer"><span>Printed on ${format(new Date(), "MMM d, yyyy h:mm a")}</span><span>MedCore HIMS</span></div>
    </body></html>
  `);
  printWindow.document.close();
  printWindow.print();
}
