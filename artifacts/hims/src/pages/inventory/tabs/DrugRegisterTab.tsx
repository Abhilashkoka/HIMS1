import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { FileText, BookOpen, Trash2, BarChart3, Plus, AlertTriangle, CheckCircle, Download, ArrowLeft, FileCheck, X, Printer, Bell, ShieldAlert, FileSpreadsheet, ClipboardCheck, RotateCcw } from 'lucide-react';

import { API, narcAuthHeaders, useFetch, useAuthFetch, StatCard } from '../_shared';
function DrugRegisterTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"dashboard" | "licenses" | "classifications" | "register" | "reconciliation" | "cdsco" | "addLicense" | "addEntry" | "narcoticRegister" | "narcoticEntry" | "narcoticCorrection" | "narcoticDestruction" | "narcoticRecon" | "narcoticReconForm" | "varianceAlerts" | "form6" | "form1">("dashboard");
  const [registerItemId, setRegisterItemId] = useState("all");
  const [registerDateFrom, setRegisterDateFrom] = useState("");
  const [registerDateTo, setRegisterDateTo] = useState("");
  const [reconMonth, setReconMonth] = useState(String(new Date().getMonth() + 1));
  const [reconYear, setReconYear] = useState(String(new Date().getFullYear()));
  const [cdscoItemId, setCdscoItemId] = useState("");
  const [cdscoFrom, setCdscoFrom] = useState("");
  const [cdscoTo, setCdscoTo] = useState("");
  const [cdscoData, setCdscoData] = useState<any>(null);
  const [classForm, setClassForm] = useState({ itemId: "", scheduleType: "H" });
  const [licenseForm, setLicenseForm] = useState({ licenseType: "retail_drug", licenseNumber: "", issuedBy: "", issuedDate: "", validUpto: "", remarks: "" });
  const [entryForm, setEntryForm] = useState({
    itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0],
    quantity: "", patientName: "", patientId: "", prescriptionNumber: "", doctorName: "", doctorRegNumber: "",
    witnessName: "", remarks: "",
  });

  const [narcItemId, setNarcItemId] = useState("all");
  const [narcDateFrom, setNarcDateFrom] = useState("");
  const [narcDateTo, setNarcDateTo] = useState("");
  const [narcBatchFilter, setNarcBatchFilter] = useState("");
  const [narcEntryForm, setNarcEntryForm] = useState({
    itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0],
    quantity: "", patientName: "", patientAge: "", patientId: "", prescriptionNumber: "",
    doctorName: "", doctorRegNumber: "", witnessName: "", witnessDesignation: "", remarks: "",
  });
  const [narcDestructionForm, setNarcDestructionForm] = useState({
    itemId: "", batchNo: "", transactionDate: new Date().toISOString().split("T")[0],
    quantity: "", witnessName: "", destructionWitness1: "", destructionWitness2: "",
    destructionMethod: "", remarks: "",
  });
  const [correctionForm, setCorrectionForm] = useState({
    refId: "", correctionReason: "", countersignedBy: "", correctedQuantity: "",
    transactionType: "receipt", witnessName: "",
  });
  const [reconForm, setReconForm] = useState({
    itemId: "", batchNo: "", reconciliationDate: new Date().toISOString().split("T")[0],
    reconciliationType: "daily", physicalCount: "", witnessName: "", witnessDesignation: "",
    remarks: "",
  });
  const [form6ItemId, setForm6ItemId] = useState("");
  const [form6From, setForm6From] = useState("");
  const [form6To, setForm6To] = useState("");
  const [form1Year, setForm1Year] = useState(String(new Date().getFullYear()));

  const { data: stats } = useFetch<any>(["drug-stats"], "/inventory/drug-licenses/stats");
  const { data: licenses, refetch: refetchLicenses } = useFetch<any[]>(["drug-licenses"], "/inventory/drug-licenses");
  const { data: classifications, refetch: refetchClass } = useFetch<any[]>(["schedule-class"], "/inventory/schedule-classifications");
  const { data: registerItems } = useFetch<any[]>(["register-items"], "/inventory/controlled-register/items");
  const { data: register, refetch: refetchRegister } = useFetch<any[]>(
    ["controlled-register", registerItemId, registerDateFrom, registerDateTo],
    `/inventory/controlled-register?${registerItemId !== "all" ? `itemId=${registerItemId}&` : ""}${registerDateFrom ? `dateFrom=${registerDateFrom}&` : ""}${registerDateTo ? `dateTo=${registerDateTo}` : ""}`
  );
  const { data: items } = useFetch<any[]>(["items-list"], "/inventory/items?limit=999");
  const { data: reconData, refetch: refetchRecon } = useFetch<any>(
    ["recon", reconMonth, reconYear],
    `/inventory/controlled-register/reconciliation?month=${reconMonth}&year=${reconYear}`
  );

  const { data: narcStats } = useAuthFetch<any>(["narc-stats"], "/inventory/narcotic-register/stats");
  const { data: narcItems } = useAuthFetch<any[]>(["narc-items"], "/inventory/narcotic-register/items");
  const { data: narcRegister, refetch: refetchNarcRegister } = useAuthFetch<any[]>(
    ["narc-register", narcItemId, narcDateFrom, narcDateTo, narcBatchFilter],
    `/inventory/narcotic-register?${narcItemId !== "all" ? `itemId=${narcItemId}&` : ""}${narcDateFrom ? `dateFrom=${narcDateFrom}&` : ""}${narcDateTo ? `dateTo=${narcDateTo}&` : ""}${narcBatchFilter ? `batchNo=${narcBatchFilter}` : ""}`
  );
  const { data: narcReconHistory, refetch: refetchNarcRecon } = useAuthFetch<any[]>(["narc-recon"], "/inventory/narcotic-reconciliation");
  const { data: varianceAlerts, refetch: refetchAlerts } = useAuthFetch<any[]>(["variance-alerts"], "/inventory/narcotic-variance-alerts?status=open");

  const createLicense = async () => {
    const r = await authFetch(`${API}/inventory/drug-licenses`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(licenseForm),
    });
    if (!r.ok) { alert("Error creating license"); return; }
    alert("License added successfully");
    refetchLicenses(); qc.invalidateQueries({ queryKey: ["drug-stats"] });
    setView("licenses"); setLicenseForm({ licenseType: "retail_drug", licenseNumber: "", issuedBy: "", issuedDate: "", validUpto: "", remarks: "" });
  };

  const addClassification = async () => {
    if (!classForm.itemId) return;
    const r = await authFetch(`${API}/inventory/schedule-classifications`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: parseInt(classForm.itemId), scheduleType: classForm.scheduleType }),
    });
    if (!r.ok) { alert("Error"); return; }
    refetchClass(); qc.invalidateQueries({ queryKey: ["drug-stats"] });
    setClassForm({ itemId: "", scheduleType: "H" });
  };

  const removeClassification = async (itemId: number) => {
    if (!confirm("Remove schedule classification for this item?")) return;
    await authFetch(`${API}/inventory/schedule-classifications/${itemId}`, { method: "DELETE" });
    refetchClass(); qc.invalidateQueries({ queryKey: ["drug-stats"] });
  };

  const createEntry = async () => {
    const r = await authFetch(`${API}/inventory/controlled-register`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...entryForm,
        itemId: parseInt(entryForm.itemId),
        quantity: parseFloat(entryForm.quantity) || 0,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Entry recorded. New balance: ${d.newBalance}`);
    refetchRegister(); qc.invalidateQueries({ queryKey: ["drug-stats"] }); qc.invalidateQueries({ queryKey: ["register-items"] });
    setView("register");
    setEntryForm({ itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0], quantity: "", patientName: "", patientId: "", prescriptionNumber: "", doctorName: "", doctorRegNumber: "", witnessName: "", remarks: "" });
  };

  const fetchCdsco = async () => {
    if (!cdscoItemId) { alert("Select an item"); return; }
    const params = `itemId=${cdscoItemId}${cdscoFrom ? `&dateFrom=${cdscoFrom}` : ""}${cdscoTo ? `&dateTo=${cdscoTo}` : ""}`;
    const r = await authFetch(`${API}/inventory/controlled-register/cdsco-report?${params}`);
    if (!r.ok) { alert("Error"); return; }
    setCdscoData(await r.json());
  };

  const createNarcEntry = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-register`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        ...narcEntryForm,
        itemId: parseInt(narcEntryForm.itemId),
        quantity: parseFloat(narcEntryForm.quantity) || 0,
        patientAge: narcEntryForm.patientAge ? parseInt(narcEntryForm.patientAge) : undefined,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Entry recorded. New balance: ${d.newBalance}`);
    refetchNarcRegister(); qc.invalidateQueries({ queryKey: ["narc-stats"] }); qc.invalidateQueries({ queryKey: ["narc-items"] });
    setView("narcoticRegister");
    setNarcEntryForm({ itemId: "", batchNo: "", transactionType: "receipt", transactionDate: new Date().toISOString().split("T")[0], quantity: "", patientName: "", patientAge: "", patientId: "", prescriptionNumber: "", doctorName: "", doctorRegNumber: "", witnessName: "", witnessDesignation: "", remarks: "" });
  };

  const createDestructionEntry = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-register`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        itemId: parseInt(narcDestructionForm.itemId),
        batchNo: narcDestructionForm.batchNo,
        transactionType: "destruction",
        transactionDate: narcDestructionForm.transactionDate,
        quantity: parseFloat(narcDestructionForm.quantity) || 0,
        witnessName: narcDestructionForm.witnessName,
        destructionWitness1: narcDestructionForm.destructionWitness1,
        destructionWitness2: narcDestructionForm.destructionWitness2,
        destructionMethod: narcDestructionForm.destructionMethod,
        remarks: narcDestructionForm.remarks,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    alert("Destruction record created successfully");
    refetchNarcRegister(); qc.invalidateQueries({ queryKey: ["narc-stats"] });
    setView("narcoticRegister");
    setNarcDestructionForm({ itemId: "", batchNo: "", transactionDate: new Date().toISOString().split("T")[0], quantity: "", witnessName: "", destructionWitness1: "", destructionWitness2: "", destructionMethod: "", remarks: "" });
  };

  const submitCorrection = async () => {
    if (!correctionForm.refId) { alert("Select an entry to correct"); return; }
    const r = await authFetch(`${API}/inventory/narcotic-register/${correctionForm.refId}/correction`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        correctionReason: correctionForm.correctionReason,
        countersignedBy: correctionForm.countersignedBy,
        correctedQuantity: parseFloat(correctionForm.correctedQuantity) || 0,
        transactionType: correctionForm.transactionType,
        witnessName: correctionForm.witnessName,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    alert("Correction entry recorded");
    refetchNarcRegister(); qc.invalidateQueries({ queryKey: ["narc-stats"] });
    setView("narcoticRegister");
    setCorrectionForm({ refId: "", correctionReason: "", countersignedBy: "", correctedQuantity: "", transactionType: "receipt", witnessName: "" });
  };

  const submitReconciliation = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-reconciliation`, {
      method: "POST", headers: narcAuthHeaders(),
      body: JSON.stringify({
        itemId: parseInt(reconForm.itemId),
        batchNo: reconForm.batchNo || undefined,
        reconciliationDate: reconForm.reconciliationDate,
        reconciliationType: reconForm.reconciliationType,
        physicalCount: parseFloat(reconForm.physicalCount) || 0,
        witnessName: reconForm.witnessName,
        witnessDesignation: reconForm.witnessDesignation || undefined,
        remarks: reconForm.remarks || undefined,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    if (d.hasVariance) {
      alert(`Reconciliation recorded. VARIANCE DETECTED: Physical count (${d.reconciliation.physical_count}) differs from system balance (${d.systemBalance}). Variance: ${d.variance}. An alert has been generated.`);
    } else {
      alert("Reconciliation recorded. No variance detected.");
    }
    refetchNarcRecon(); refetchAlerts(); qc.invalidateQueries({ queryKey: ["narc-stats"] });
    setView("narcoticRecon");
    setReconForm({ itemId: "", batchNo: "", reconciliationDate: new Date().toISOString().split("T")[0], reconciliationType: "daily", physicalCount: "", witnessName: "", witnessDesignation: "", remarks: "" });
  };

  const acknowledgeAlert = async (id: number) => {
    const resolution = prompt("Enter resolution notes:");
    if (resolution === null) return;
    const r = await authFetch(`${API}/inventory/narcotic-variance-alerts/${id}/acknowledge`, {
      method: "PUT", headers: narcAuthHeaders(),
      body: JSON.stringify({ resolution }),
    });
    if (r.ok) { refetchAlerts(); qc.invalidateQueries({ queryKey: ["narc-stats"] }); }
  };

  const printForm6 = async () => {
    if (!form6ItemId) { alert("Select an item"); return; }
    const params = `itemId=${form6ItemId}${form6From ? `&dateFrom=${form6From}` : ""}${form6To ? `&dateTo=${form6To}` : ""}&format=pdf`;
    const r = await authFetch(`${API}/inventory/narcotic-register/form6?${params}`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` } });
    if (!r.ok) { alert("Error generating PDF"); return; }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `NDPS_Form6.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printForm1 = async () => {
    const r = await authFetch(`${API}/inventory/narcotic-register/form1?year=${form1Year}&format=pdf`, { headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` } });
    if (!r.ok) { alert("Error generating PDF"); return; }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `NDPS_Form1_${form1Year}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const printRegister = async () => {
    if (!register || register.length === 0) { alert("No data to print"); return; }
    const { jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF({ orientation: "landscape" });
    doc.setFontSize(14);
    doc.text("NARCOTIC / CONTROLLED SUBSTANCE REGISTER", 148, 12, { align: "center" });
    doc.setFontSize(8);
    doc.text(`(Maintained under Narcotic Drugs and Psychotropic Substances Act, 1985)`, 148, 18, { align: "center" });
    const itemName = register[0]?.item_name || "All Items";
    const schedule = register[0]?.schedule_type || "";
    doc.text(`Item: ${itemName}  |  Schedule: ${schedule}  |  Printed: ${new Date().toLocaleDateString()}`, 148, 24, { align: "center" });
    doc.line(10, 26, 287, 26);

    const tableData = register.map(r => [
      r.id,
      new Date(r.transaction_date).toLocaleDateString(),
      r.batch_no || "--",
      r.transaction_type.toUpperCase(),
      ["receipt", "return"].includes(r.transaction_type) ? String(r.quantity) : "",
      ["issue", "destruction"].includes(r.transaction_type) ? String(r.quantity) : "",
      String(r.balance_after),
      r.prescription_number || "",
      r.doctor_name || "",
      r.patient_name || "",
      r.witness_name || "",
      r.is_correction ? `CORR #${r.correction_ref_id}` : "",
    ]);

    autoTable(doc, {
      startY: 30,
      head: [["S.No", "Date", "Batch", "Type", "Received", "Issued", "Balance", "Rx No.", "Doctor", "Patient", "Witness", "Remarks"]],
      body: tableData,
      theme: "grid",
      styles: { fontSize: 7, cellPadding: 1.5 },
      headStyles: { fillColor: [0, 0, 0], fontSize: 7 },
      columnStyles: {
        0: { cellWidth: 12 }, 1: { cellWidth: 22 }, 2: { cellWidth: 20 }, 3: { cellWidth: 18 },
        4: { cellWidth: 18, halign: "right" }, 5: { cellWidth: 18, halign: "right" }, 6: { cellWidth: 18, halign: "right" },
      },
    });

    const pageCount = (doc as any).internal.getNumberOfPages();
    for (let pg = 1; pg <= pageCount; pg++) {
      doc.setPage(pg);
      doc.setFontSize(7);
      doc.text(`Page ${pg} of ${pageCount}`, 280, 200, { align: "right" });
      doc.text("Signature of Pharmacist: _______________     Countersigned: _______________", 10, 200);
    }
    doc.save(`Narcotic_Register_${itemName.replace(/\s/g, "_")}.pdf`);
  };

  const printCdsco = async () => {
    if (!cdscoData) return;
    const { jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF({ orientation: "landscape" });
    doc.setFontSize(14);
    doc.text("CDSCO INSPECTION REPORT", 148, 12, { align: "center" });
    doc.setFontSize(9);
    doc.text(`Controlled Substance Transaction History`, 148, 18, { align: "center" });
    doc.setFontSize(8);
    const it = cdscoData.item;
    doc.text(`Item: ${it.name} (${it.item_code})  |  Schedule: ${it.schedule_type || "N/A"}`, 10, 26);
    doc.text(`Period: ${cdscoFrom || "All"} to ${cdscoTo || "Present"}  |  Generated: ${new Date().toLocaleString()}`, 10, 31);
    doc.line(10, 33, 287, 33);

    const rows = (cdscoData.transactions || []).map((t: any) => [
      t.id, new Date(t.transaction_date).toLocaleDateString(), t.batch_no || "--",
      t.transaction_type.toUpperCase(),
      ["receipt", "return"].includes(t.transaction_type) ? String(t.quantity) : "",
      ["issue", "destruction"].includes(t.transaction_type) ? String(t.quantity) : "",
      String(t.balance_after), t.prescription_number || "", t.doctor_name || "",
      t.doctor_reg_number || t.pl_doctor_reg || "", t.patient_name || "", t.witness_name || "",
      t.is_correction ? `CORRECTION: ${t.correction_reason || ""}` : (t.remarks || ""),
    ]);

    autoTable(doc, {
      startY: 36,
      head: [["#", "Date", "Batch", "Type", "Recd", "Issued", "Bal", "Rx No", "Doctor", "Dr. Reg#", "Patient", "Witness", "Remarks"]],
      body: rows,
      theme: "grid",
      styles: { fontSize: 6.5, cellPadding: 1.2 },
      headStyles: { fillColor: [0, 0, 0], fontSize: 6.5 },
    });

    doc.setFontSize(7);
    doc.text("Authorized Signatory: _______________     Date: _______________     Seal:", 10, (doc as any).lastAutoTable.finalY + 15);
    doc.save(`CDSCO_Report_${it.item_code}.pdf`);
  };

  const licenseTypeLabel: Record<string, string> = { retail_drug: "Retail Drug", wholesale_drug: "Wholesale Drug", manufacturing: "Manufacturing", pharmacy: "Pharmacy" };
  const scheduleColor: Record<string, string> = { H: "bg-blue-100 text-blue-700", H1: "bg-indigo-100 text-indigo-700", X: "bg-red-100 text-red-700", G: "bg-green-100 text-green-700", narcotic: "bg-red-200 text-red-800", psychotropic: "bg-violet-100 text-violet-700", OTC: "bg-gray-100 text-gray-600" };
  const isIssue = entryForm.transactionType === "issue" || entryForm.transactionType === "destruction";

  if (view === "addLicense") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("licenses")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Add Drug License</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-2xl">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">License Type *</Label>
              <Select value={licenseForm.licenseType} onValueChange={v => setLicenseForm(f => ({ ...f, licenseType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="retail_drug">Retail Drug License</SelectItem>
                  <SelectItem value="wholesale_drug">Wholesale Drug License</SelectItem>
                  <SelectItem value="manufacturing">Manufacturing License</SelectItem>
                  <SelectItem value="pharmacy">Pharmacy License</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">License Number *</Label><Input className="h-8 text-xs" value={licenseForm.licenseNumber} onChange={e => setLicenseForm(f => ({ ...f, licenseNumber: e.target.value }))} /></div>
            <div><Label className="text-xs">Issued By</Label><Input className="h-8 text-xs" value={licenseForm.issuedBy} onChange={e => setLicenseForm(f => ({ ...f, issuedBy: e.target.value }))} /></div>
            <div><Label className="text-xs">Issued Date</Label><Input type="date" className="h-8 text-xs" value={licenseForm.issuedDate} onChange={e => setLicenseForm(f => ({ ...f, issuedDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Valid Upto *</Label><Input type="date" className="h-8 text-xs" value={licenseForm.validUpto} onChange={e => setLicenseForm(f => ({ ...f, validUpto: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={licenseForm.remarks} onChange={e => setLicenseForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("licenses")}>Cancel</Button>
            <Button size="sm" onClick={createLicense} disabled={!licenseForm.licenseNumber || !licenseForm.validUpto}>Add License</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "addEntry") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("register")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Register Entry</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Item *</Label>
              <Select value={entryForm.itemId} onValueChange={v => setEntryForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select controlled item" /></SelectTrigger>
                <SelectContent>
                  {(classifications || []).filter(c => ["X", "narcotic", "psychotropic"].includes(c.schedule_type)).map((c: any) => (
                    <SelectItem key={c.item_id} value={String(c.item_id)}>{c.item_name} ({c.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Transaction Type *</Label>
              <Select value={entryForm.transactionType} onValueChange={v => setEntryForm(f => ({ ...f, transactionType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="receipt">Receipt</SelectItem>
                  <SelectItem value="issue">Issue</SelectItem>
                  <SelectItem value="return">Return</SelectItem>
                  <SelectItem value="destruction">Destruction</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={entryForm.transactionDate} onChange={e => setEntryForm(f => ({ ...f, transactionDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={entryForm.batchNo} onChange={e => setEntryForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Quantity *</Label><Input type="number" className="h-8 text-xs" value={entryForm.quantity} onChange={e => setEntryForm(f => ({ ...f, quantity: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Name {isIssue ? "*" : ""}</Label><Input className="h-8 text-xs" value={entryForm.witnessName} onChange={e => setEntryForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          {(entryForm.transactionType === "issue") && (
            <>
              <div className="border-t pt-3">
                <h3 className="text-xs font-semibold mb-2 text-red-700">Prescription Details (mandatory for controlled substance issue)</h3>
                <div className="grid grid-cols-3 gap-3">
                  <div><Label className="text-xs">Prescription No *</Label><Input className="h-8 text-xs" value={entryForm.prescriptionNumber} onChange={e => setEntryForm(f => ({ ...f, prescriptionNumber: e.target.value }))} /></div>
                  <div><Label className="text-xs">Doctor Name *</Label><Input className="h-8 text-xs" value={entryForm.doctorName} onChange={e => setEntryForm(f => ({ ...f, doctorName: e.target.value }))} /></div>
                  <div><Label className="text-xs">Doctor Reg. No</Label><Input className="h-8 text-xs" value={entryForm.doctorRegNumber} onChange={e => setEntryForm(f => ({ ...f, doctorRegNumber: e.target.value }))} /></div>
                  <div><Label className="text-xs">Patient Name *</Label><Input className="h-8 text-xs" value={entryForm.patientName} onChange={e => setEntryForm(f => ({ ...f, patientName: e.target.value }))} /></div>
                  <div><Label className="text-xs">Patient ID</Label><Input className="h-8 text-xs" value={entryForm.patientId} onChange={e => setEntryForm(f => ({ ...f, patientId: e.target.value }))} /></div>
                </div>
              </div>
            </>
          )}
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={entryForm.remarks} onChange={e => setEntryForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("register")}>Cancel</Button>
            <Button size="sm" onClick={createEntry} disabled={!entryForm.itemId || !entryForm.quantity}>Record Entry</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "licenses") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Drug Licenses</h2>
          </div>
          <Button size="sm" onClick={() => setView("addLicense")}><Plus className="h-3.5 w-3.5 mr-1" />Add License</Button>
        </div>
        <div className="space-y-2">
          {(licenses || []).map((lic: any) => {
            const days = parseInt(lic.days_until_expiry);
            const expired = days <= 0;
            const expiring = days > 0 && days <= 90;
            return (
              <div key={lic.id} className={`border rounded-lg p-4 ${expired ? "bg-red-50 border-red-300" : expiring ? "bg-amber-50 border-amber-300" : ""}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-semibold">{lic.license_number}</span>
                    <span className="inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-blue-100 text-blue-700">{licenseTypeLabel[lic.license_type] || lic.license_type}</span>
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${lic.status === "active" ? "bg-green-100 text-green-700" : lic.status === "expired" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{lic.status}</span>
                  </div>
                  <span className={`text-xs font-medium ${expired ? "text-red-600" : expiring ? "text-amber-600" : "text-green-600"}`}>
                    {expired ? `Expired ${Math.abs(days)}d ago` : `${days}d remaining`}
                  </span>
                </div>
                <div className="flex gap-4 mt-1 text-xs text-muted-foreground">
                  {lic.issued_by && <span>Issued by: {lic.issued_by}</span>}
                  {lic.issued_date && <span>Issued: {new Date(lic.issued_date).toLocaleDateString()}</span>}
                  <span>Valid upto: {new Date(lic.valid_upto).toLocaleDateString()}</span>
                </div>
              </div>
            );
          })}
          {(licenses || []).length === 0 && <div className="text-center py-8 text-muted-foreground text-sm">No drug licenses registered</div>}
        </div>
      </div>
    );
  }

  if (view === "classifications") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Schedule Classifications</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 max-w-lg">
          <h3 className="text-xs font-semibold mb-2">Assign Schedule to Item</h3>
          <div className="flex gap-2 items-end">
            <div className="flex-1">
              <Label className="text-xs">Item</Label>
              <Select value={classForm.itemId} onValueChange={v => setClassForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                <SelectContent>
                  {(Array.isArray(items) ? items : (items as any)?.items || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.item_code})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-36">
              <Label className="text-xs">Schedule</Label>
              <Select value={classForm.scheduleType} onValueChange={v => setClassForm(f => ({ ...f, scheduleType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="OTC">OTC</SelectItem>
                  <SelectItem value="G">Schedule G</SelectItem>
                  <SelectItem value="H">Schedule H</SelectItem>
                  <SelectItem value="H1">Schedule H1</SelectItem>
                  <SelectItem value="X">Schedule X</SelectItem>
                  <SelectItem value="narcotic">Narcotic</SelectItem>
                  <SelectItem value="psychotropic">Psychotropic</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={addClassification} disabled={!classForm.itemId}><Plus className="h-3.5 w-3.5" /></Button>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Code</th>
                <th className="text-center px-3 py-2 font-medium">Schedule</th>
                <th className="text-center px-3 py-2 font-medium">Rx Required</th>
                <th className="text-center px-3 py-2 font-medium">Register Entry</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(classifications || []).map((c: any) => (
                <tr key={c.id} className="hover:bg-gray-50">
                  <td className="px-3 py-2">{c.item_name}</td>
                  <td className="px-3 py-2 font-mono">{c.item_code}</td>
                  <td className="px-3 py-2 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${scheduleColor[c.schedule_type] || ""}`}>{c.schedule_type}</span>
                  </td>
                  <td className="px-3 py-2 text-center">{c.requires_prescription ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <span className="text-muted-foreground">--</span>}</td>
                  <td className="px-3 py-2 text-center">{c.requires_register_entry ? <CheckCircle className="h-3.5 w-3.5 text-red-600 mx-auto" /> : <span className="text-muted-foreground">--</span>}</td>
                  <td className="px-3 py-2"><Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => removeClassification(c.item_id)}><X className="h-3 w-3" /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "register") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Narcotic / Controlled Substance Register</h2>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={printRegister}><Printer className="h-3.5 w-3.5 mr-1" />Print Register (Form 6)</Button>
            <Button size="sm" onClick={() => setView("addEntry")}><Plus className="h-3.5 w-3.5 mr-1" />New Entry</Button>
          </div>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Item</Label>
            <Select value={registerItemId} onValueChange={v => { setRegisterItemId(v); }}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Controlled Items</SelectItem>
                {(registerItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={registerDateFrom} onChange={e => setRegisterDateFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={registerDateTo} onChange={e => setRegisterDateTo(e.target.value)} /></div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-900 text-white sticky top-0">
                <tr>
                  <th className="text-left px-2 py-2 font-medium">S.No</th>
                  <th className="text-left px-2 py-2 font-medium">Date</th>
                  <th className="text-left px-2 py-2 font-medium">Item</th>
                  <th className="text-left px-2 py-2 font-medium">Batch</th>
                  <th className="text-center px-2 py-2 font-medium">Type</th>
                  <th className="text-right px-2 py-2 font-medium">Received</th>
                  <th className="text-right px-2 py-2 font-medium">Issued</th>
                  <th className="text-right px-2 py-2 font-medium bg-gray-700">Balance</th>
                  <th className="text-left px-2 py-2 font-medium">Rx No.</th>
                  <th className="text-left px-2 py-2 font-medium">Doctor</th>
                  <th className="text-left px-2 py-2 font-medium">Patient</th>
                  <th className="text-left px-2 py-2 font-medium">Witness</th>
                  <th className="text-left px-2 py-2 font-medium">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(register || []).map((r: any) => (
                  <tr key={r.id} className={`hover:bg-gray-50 ${r.is_correction ? "bg-amber-50" : ""} ${parseFloat(r.balance_after) < 0 ? "bg-red-50" : ""}`}>
                    <td className="px-2 py-1.5">{r.id}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{new Date(r.transaction_date).toLocaleDateString()}</td>
                    <td className="px-2 py-1.5">{r.item_name}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-2 py-1.5 text-center">
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                        r.transaction_type === "receipt" ? "bg-green-100 text-green-700" :
                        r.transaction_type === "issue" ? "bg-red-100 text-red-700" :
                        r.transaction_type === "return" ? "bg-blue-100 text-blue-700" :
                        "bg-gray-100 text-gray-700"
                      }`}>{r.transaction_type}</span>
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-green-700">
                      {["receipt", "return"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-red-700">
                      {["issue", "destruction"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className={`px-2 py-1.5 text-right font-semibold bg-gray-50 ${parseFloat(r.balance_after) < 0 ? "text-red-600" : ""}`}>{r.balance_after}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.prescription_number || ""}</td>
                    <td className="px-2 py-1.5">{r.doctor_name || ""}</td>
                    <td className="px-2 py-1.5">{r.patient_name || ""}</td>
                    <td className="px-2 py-1.5">{r.witness_name || ""}</td>
                    <td className="px-2 py-1.5 text-[10px] text-muted-foreground">{r.is_correction ? `CORR #${r.correction_ref_id}` : r.remarks || ""}</td>
                  </tr>
                ))}
                {(register || []).length === 0 && (
                  <tr><td colSpan={13} className="px-3 py-8 text-center text-muted-foreground">No register entries found</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (view === "reconciliation") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Monthly Narcotic Reconciliation</h2>
          </div>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-24">
            <Label className="text-xs">Month</Label>
            <Select value={reconMonth} onValueChange={setReconMonth}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {[...Array(12)].map((_, i) => <SelectItem key={i + 1} value={String(i + 1)}>{new Date(2000, i).toLocaleString("default", { month: "short" })}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="w-24">
            <Label className="text-xs">Year</Label>
            <Input type="number" className="h-8 text-xs" value={reconYear} onChange={e => setReconYear(e.target.value)} />
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Batch</th>
                <th className="text-center px-3 py-2 font-medium">Schedule</th>
                <th className="text-right px-3 py-2 font-medium">Opening Bal</th>
                <th className="text-right px-3 py-2 font-medium">Received</th>
                <th className="text-right px-3 py-2 font-medium">Issued</th>
                <th className="text-right px-3 py-2 font-medium">Closing Bal</th>
                <th className="text-center px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(reconData?.items || []).map((r: any, i: number) => {
                const expected = parseFloat(r.opening_balance || 0) + parseFloat(r.total_received) - parseFloat(r.total_issued);
                const actual = parseFloat(r.closing_balance || 0);
                const match = Math.abs(expected - actual) < 0.01;
                return (
                  <tr key={i} className={`hover:bg-gray-50 ${!match ? "bg-red-50" : ""}`}>
                    <td className="px-3 py-2">{r.item_name}</td>
                    <td className="px-3 py-2 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-3 py-2 text-center">
                      <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${scheduleColor[r.schedule_type] || ""}`}>{r.schedule_type}</span>
                    </td>
                    <td className="px-3 py-2 text-right">{r.opening_balance ?? 0}</td>
                    <td className="px-3 py-2 text-right text-green-700 font-medium">{r.total_received}</td>
                    <td className="px-3 py-2 text-right text-red-700 font-medium">{r.total_issued}</td>
                    <td className="px-3 py-2 text-right font-semibold">{r.closing_balance ?? 0}</td>
                    <td className="px-3 py-2 text-center">
                      {match ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <AlertTriangle className="h-3.5 w-3.5 text-red-600 mx-auto" />}
                    </td>
                  </tr>
                );
              })}
              {(reconData?.items || []).length === 0 && (
                <tr><td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">No transactions found for this period</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "cdsco") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">CDSCO Inspection Report</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Controlled Item *</Label>
            <Select value={cdscoItemId} onValueChange={setCdscoItemId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
              <SelectContent>
                {(registerItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={cdscoFrom} onChange={e => setCdscoFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={cdscoTo} onChange={e => setCdscoTo(e.target.value)} /></div>
          <Button size="sm" onClick={fetchCdsco}>Generate Report</Button>
          {cdscoData && <Button size="sm" variant="outline" onClick={printCdsco}><Printer className="h-3.5 w-3.5 mr-1" />Print PDF</Button>}
        </div>
        {cdscoData && (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold">{cdscoData.item.name}</span>
              <span className="text-xs text-muted-foreground">{cdscoData.item.item_code}</span>
              {cdscoData.item.schedule_type && (
                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${scheduleColor[cdscoData.item.schedule_type] || ""}`}>{cdscoData.item.schedule_type}</span>
              )}
              <span className="text-xs text-muted-foreground">{cdscoData.transactions.length} transactions</span>
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-900 text-white">
                  <tr>
                    <th className="text-left px-2 py-2 font-medium">#</th>
                    <th className="text-left px-2 py-2 font-medium">Date</th>
                    <th className="text-left px-2 py-2 font-medium">Batch</th>
                    <th className="text-center px-2 py-2 font-medium">Type</th>
                    <th className="text-right px-2 py-2 font-medium">Recd</th>
                    <th className="text-right px-2 py-2 font-medium">Issued</th>
                    <th className="text-right px-2 py-2 font-medium bg-gray-700">Balance</th>
                    <th className="text-left px-2 py-2 font-medium">Rx No</th>
                    <th className="text-left px-2 py-2 font-medium">Doctor (Reg#)</th>
                    <th className="text-left px-2 py-2 font-medium">Patient</th>
                    <th className="text-left px-2 py-2 font-medium">Witness</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(cdscoData.transactions || []).map((t: any) => (
                    <tr key={t.id} className={`hover:bg-gray-50 ${t.is_correction ? "bg-amber-50" : ""}`}>
                      <td className="px-2 py-1.5">{t.id}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap">{new Date(t.transaction_date).toLocaleDateString()}</td>
                      <td className="px-2 py-1.5 font-mono text-[10px]">{t.batch_no || "--"}</td>
                      <td className="px-2 py-1.5 text-center">
                        <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                          t.transaction_type === "receipt" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
                        }`}>{t.transaction_type}</span>
                      </td>
                      <td className="px-2 py-1.5 text-right text-green-700">{["receipt", "return"].includes(t.transaction_type) ? t.quantity : ""}</td>
                      <td className="px-2 py-1.5 text-right text-red-700">{["issue", "destruction"].includes(t.transaction_type) ? t.quantity : ""}</td>
                      <td className="px-2 py-1.5 text-right font-semibold bg-gray-50">{t.balance_after}</td>
                      <td className="px-2 py-1.5 font-mono text-[10px]">{t.prescription_number || ""}</td>
                      <td className="px-2 py-1.5">{t.doctor_name}{t.doctor_reg_number ? ` (${t.doctor_reg_number})` : ""}</td>
                      <td className="px-2 py-1.5">{t.patient_name || ""}</td>
                      <td className="px-2 py-1.5">{t.witness_name || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (view === "narcoticRegister") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">NDPS Narcotic Register</h2>
            <span className="text-[10px] bg-red-100 text-red-700 px-2 py-0.5 rounded font-medium">Write-Once Ledger</span>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticCorrection")}><RotateCcw className="h-3.5 w-3.5 mr-1" />Correction</Button>
            <Button size="sm" variant="outline" className="text-red-600 border-red-200" onClick={() => setView("narcoticDestruction")}><Trash2 className="h-3.5 w-3.5 mr-1" />Destruction</Button>
            <Button size="sm" onClick={() => setView("narcoticEntry")}><Plus className="h-3.5 w-3.5 mr-1" />New Entry</Button>
          </div>
        </div>
        <div className="flex gap-3 items-end">
          <div className="w-48">
            <Label className="text-xs">Drug</Label>
            <Select value={narcItemId} onValueChange={setNarcItemId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Narcotic Items</SelectItem>
                {(narcItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={narcDateFrom} onChange={e => setNarcDateFrom(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={narcDateTo} onChange={e => setNarcDateTo(e.target.value)} /></div>
          <div><Label className="text-xs">Batch No</Label><Input placeholder="Filter by batch" className="h-8 text-xs w-32" value={narcBatchFilter} onChange={e => setNarcBatchFilter(e.target.value)} /></div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-900 text-white sticky top-0">
                <tr>
                  <th className="text-left px-2 py-2 font-medium">S.No</th>
                  <th className="text-left px-2 py-2 font-medium">Date</th>
                  <th className="text-left px-2 py-2 font-medium">Item</th>
                  <th className="text-left px-2 py-2 font-medium">Batch</th>
                  <th className="text-center px-2 py-2 font-medium">Type</th>
                  <th className="text-right px-2 py-2 font-medium">Received</th>
                  <th className="text-right px-2 py-2 font-medium">Issued</th>
                  <th className="text-right px-2 py-2 font-medium bg-gray-700">Balance</th>
                  <th className="text-left px-2 py-2 font-medium">Rx No.</th>
                  <th className="text-left px-2 py-2 font-medium">Doctor (Reg#)</th>
                  <th className="text-left px-2 py-2 font-medium">Patient</th>
                  <th className="text-left px-2 py-2 font-medium">Witness</th>
                  <th className="text-left px-2 py-2 font-medium">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(narcRegister || []).map((r: any) => (
                  <tr key={r.id} className={`${r.is_correction ? "bg-amber-50" : ""} ${r.transaction_type === "destruction" ? "bg-red-50" : ""}`}>
                    <td className="px-2 py-1.5">{r.id}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{new Date(r.transaction_date).toLocaleDateString()}</td>
                    <td className="px-2 py-1.5">{r.item_name}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-2 py-1.5 text-center">
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${
                        r.transaction_type === "receipt" ? "bg-green-100 text-green-700" :
                        r.transaction_type === "issue" ? "bg-red-100 text-red-700" :
                        r.transaction_type === "return" ? "bg-blue-100 text-blue-700" :
                        r.transaction_type === "destruction" ? "bg-gray-800 text-white" :
                        "bg-gray-100 text-gray-700"
                      }`}>{r.transaction_type}</span>
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-green-700">
                      {["receipt", "return"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium text-red-700">
                      {["issue", "destruction", "transfer"].includes(r.transaction_type) ? r.quantity : ""}
                    </td>
                    <td className="px-2 py-1.5 text-right font-semibold bg-gray-50">{r.balance_after}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px]">{r.prescription_number || ""}</td>
                    <td className="px-2 py-1.5">{r.doctor_name}{r.doctor_reg_number ? ` (${r.doctor_reg_number})` : ""}</td>
                    <td className="px-2 py-1.5">{r.patient_name || ""}{r.patient_age ? ` (${r.patient_age}y)` : ""}</td>
                    <td className="px-2 py-1.5">{r.witness_name || ""}</td>
                    <td className="px-2 py-1.5 text-[10px] text-muted-foreground">
                      {r.is_correction ? <span className="text-amber-700 font-medium">CORR #{r.correction_ref_id}</span> : ""}
                      {r.transaction_type === "destruction" ? <span className="text-red-700 font-medium">DESTROYED</span> : ""}
                      {!r.is_correction && r.transaction_type !== "destruction" ? (r.remarks || "") : ""}
                    </td>
                  </tr>
                ))}
                {(narcRegister || []).length === 0 && (
                  <tr><td colSpan={13} className="px-3 py-8 text-center text-muted-foreground">No narcotic register entries found</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticEntry") {
    const narcIsIssue = narcEntryForm.transactionType === "issue";
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRegister")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Narcotic Register Entry</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Drug *</Label>
              <Select value={narcEntryForm.itemId} onValueChange={v => setNarcEntryForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select narcotic drug" /></SelectTrigger>
                <SelectContent>
                  {(narcItems || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Transaction Type *</Label>
              <Select value={narcEntryForm.transactionType} onValueChange={v => setNarcEntryForm(f => ({ ...f, transactionType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="receipt">Receipt</SelectItem>
                  <SelectItem value="issue">Issue</SelectItem>
                  <SelectItem value="return">Return</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={narcEntryForm.transactionDate} onChange={e => setNarcEntryForm(f => ({ ...f, transactionDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={narcEntryForm.batchNo} onChange={e => setNarcEntryForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Quantity *</Label><Input type="number" className="h-8 text-xs" value={narcEntryForm.quantity} onChange={e => setNarcEntryForm(f => ({ ...f, quantity: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Name {narcIsIssue ? "*" : ""}</Label><Input className="h-8 text-xs" value={narcEntryForm.witnessName} onChange={e => setNarcEntryForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Witness Designation</Label><Input className="h-8 text-xs max-w-xs" value={narcEntryForm.witnessDesignation} onChange={e => setNarcEntryForm(f => ({ ...f, witnessDesignation: e.target.value }))} /></div>
          {narcIsIssue && (
            <div className="border-t pt-3">
              <h3 className="text-xs font-semibold mb-2 text-red-700">Prescription Details (mandatory for narcotic issue)</h3>
              <div className="grid grid-cols-3 gap-3">
                <div><Label className="text-xs">Prescription No *</Label><Input className="h-8 text-xs" value={narcEntryForm.prescriptionNumber} onChange={e => setNarcEntryForm(f => ({ ...f, prescriptionNumber: e.target.value }))} /></div>
                <div><Label className="text-xs">Doctor Name *</Label><Input className="h-8 text-xs" value={narcEntryForm.doctorName} onChange={e => setNarcEntryForm(f => ({ ...f, doctorName: e.target.value }))} /></div>
                <div><Label className="text-xs">Doctor Reg. No *</Label><Input className="h-8 text-xs" value={narcEntryForm.doctorRegNumber} onChange={e => setNarcEntryForm(f => ({ ...f, doctorRegNumber: e.target.value }))} /></div>
                <div><Label className="text-xs">Patient Name *</Label><Input className="h-8 text-xs" value={narcEntryForm.patientName} onChange={e => setNarcEntryForm(f => ({ ...f, patientName: e.target.value }))} /></div>
                <div><Label className="text-xs">Patient Age *</Label><Input type="number" className="h-8 text-xs" value={narcEntryForm.patientAge} onChange={e => setNarcEntryForm(f => ({ ...f, patientAge: e.target.value }))} /></div>
                <div><Label className="text-xs">Patient ID *</Label><Input className="h-8 text-xs" value={narcEntryForm.patientId} onChange={e => setNarcEntryForm(f => ({ ...f, patientId: e.target.value }))} /></div>
              </div>
            </div>
          )}
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={narcEntryForm.remarks} onChange={e => setNarcEntryForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          {narcIsIssue && (!narcEntryForm.prescriptionNumber || !narcEntryForm.doctorName || !narcEntryForm.doctorRegNumber || !narcEntryForm.patientName || !narcEntryForm.patientAge || !narcEntryForm.patientId || !narcEntryForm.witnessName) && (
            <p className="text-xs text-red-600">All prescription, doctor, patient, and witness fields are mandatory for narcotic issue transactions.</p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRegister")}>Cancel</Button>
            <Button size="sm" onClick={createNarcEntry} disabled={!narcEntryForm.itemId || !narcEntryForm.quantity || (narcEntryForm.transactionType === "issue" && (!narcEntryForm.prescriptionNumber || !narcEntryForm.doctorName || !narcEntryForm.doctorRegNumber || !narcEntryForm.patientName || !narcEntryForm.patientAge || !narcEntryForm.patientId || !narcEntryForm.witnessName))}>Record Entry</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticDestruction") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRegister")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Record Narcotic Destruction</h2>
        </div>
        <div className="border border-red-200 rounded-lg p-4 space-y-4 max-w-3xl bg-red-50/30">
          <div className="bg-red-100 text-red-800 text-xs p-2 rounded">This records the destruction of expired/damaged narcotic substances. Two witnesses and destruction method are mandatory for regulatory compliance.</div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Drug *</Label>
              <Select value={narcDestructionForm.itemId} onValueChange={v => setNarcDestructionForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select drug" /></SelectTrigger>
                <SelectContent>
                  {(narcItems || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={narcDestructionForm.batchNo} onChange={e => setNarcDestructionForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={narcDestructionForm.transactionDate} onChange={e => setNarcDestructionForm(f => ({ ...f, transactionDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Quantity Destroyed *</Label><Input type="number" className="h-8 text-xs" value={narcDestructionForm.quantity} onChange={e => setNarcDestructionForm(f => ({ ...f, quantity: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Destruction Method *</Label>
              <Select value={narcDestructionForm.destructionMethod} onValueChange={v => setNarcDestructionForm(f => ({ ...f, destructionMethod: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select method" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="incineration">Incineration</SelectItem>
                  <SelectItem value="chemical_decomposition">Chemical Decomposition</SelectItem>
                  <SelectItem value="flushing">Flushing (as per guidelines)</SelectItem>
                  <SelectItem value="encapsulation">Encapsulation & Landfill</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Witness (Primary) *</Label><Input className="h-8 text-xs" value={narcDestructionForm.witnessName} onChange={e => setNarcDestructionForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          <div className="border-t pt-3">
            <h3 className="text-xs font-semibold mb-2">Destruction Witnesses (Two Required)</h3>
            <div className="grid grid-cols-2 gap-3">
              <div><Label className="text-xs">Witness 1 Name *</Label><Input className="h-8 text-xs" value={narcDestructionForm.destructionWitness1} onChange={e => setNarcDestructionForm(f => ({ ...f, destructionWitness1: e.target.value }))} /></div>
              <div><Label className="text-xs">Witness 2 Name *</Label><Input className="h-8 text-xs" value={narcDestructionForm.destructionWitness2} onChange={e => setNarcDestructionForm(f => ({ ...f, destructionWitness2: e.target.value }))} /></div>
            </div>
          </div>
          <div><Label className="text-xs">Remarks *</Label><Input className="h-8 text-xs" value={narcDestructionForm.remarks} onChange={e => setNarcDestructionForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRegister")}>Cancel</Button>
            <Button size="sm" variant="destructive" onClick={createDestructionEntry}
              disabled={!narcDestructionForm.itemId || !narcDestructionForm.quantity || !narcDestructionForm.destructionWitness1 || !narcDestructionForm.destructionWitness2 || !narcDestructionForm.destructionMethod || !narcDestructionForm.witnessName || !narcDestructionForm.remarks}>
              Record Destruction
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticCorrection") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRegister")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Correction Entry</h2>
        </div>
        <div className="border border-amber-200 rounded-lg p-4 space-y-4 max-w-3xl bg-amber-50/30">
          <div className="bg-amber-100 text-amber-800 text-xs p-2 rounded">Original entries remain immutable. A new correction entry will be created with a cross-reference. Dual signature (countersigning) is required.</div>
          <div className="grid grid-cols-3 gap-3">
            <div><Label className="text-xs">Original Entry # *</Label><Input type="number" className="h-8 text-xs" placeholder="Entry ID to correct" value={correctionForm.refId} onChange={e => setCorrectionForm(f => ({ ...f, refId: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Correction Type *</Label>
              <Select value={correctionForm.transactionType} onValueChange={v => setCorrectionForm(f => ({ ...f, transactionType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="receipt">Receipt (Add)</SelectItem>
                  <SelectItem value="issue">Issue (Subtract)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Corrected Quantity *</Label><Input type="number" className="h-8 text-xs" value={correctionForm.correctedQuantity} onChange={e => setCorrectionForm(f => ({ ...f, correctedQuantity: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Reason for Correction *</Label><Input className="h-8 text-xs" value={correctionForm.correctionReason} onChange={e => setCorrectionForm(f => ({ ...f, correctionReason: e.target.value }))} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Countersigned By (Dual Signature) *</Label><Input className="h-8 text-xs" value={correctionForm.countersignedBy} onChange={e => setCorrectionForm(f => ({ ...f, countersignedBy: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Name *</Label><Input className="h-8 text-xs" value={correctionForm.witnessName} onChange={e => setCorrectionForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRegister")}>Cancel</Button>
            <Button size="sm" onClick={submitCorrection}
              disabled={!correctionForm.refId || !correctionForm.correctionReason || !correctionForm.countersignedBy || !correctionForm.correctedQuantity || !correctionForm.witnessName}>
              Submit Correction
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "narcoticRecon") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">Narcotic Stock Reconciliation</h2>
          </div>
          <Button size="sm" onClick={() => setView("narcoticReconForm")}><Plus className="h-3.5 w-3.5 mr-1" />New Reconciliation</Button>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Date</th>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Batch</th>
                <th className="text-center px-3 py-2 font-medium">Type</th>
                <th className="text-right px-3 py-2 font-medium">System Bal</th>
                <th className="text-right px-3 py-2 font-medium">Physical Count</th>
                <th className="text-right px-3 py-2 font-medium">Variance</th>
                <th className="text-left px-3 py-2 font-medium">Witness</th>
                <th className="text-left px-3 py-2 font-medium">Performed By</th>
                <th className="text-center px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(narcReconHistory || []).map((r: any) => {
                const v = parseFloat(r.variance);
                const hasVar = Math.abs(v) > 0.001;
                return (
                  <tr key={r.id} className={hasVar ? "bg-red-50" : ""}>
                    <td className="px-3 py-2 whitespace-nowrap">{new Date(r.reconciliation_date).toLocaleDateString()}</td>
                    <td className="px-3 py-2">{r.item_name}</td>
                    <td className="px-3 py-2 font-mono text-[10px]">{r.batch_no || "--"}</td>
                    <td className="px-3 py-2 text-center"><span className="inline-block px-1.5 py-0.5 rounded text-[9px] font-medium bg-blue-100 text-blue-700">{r.reconciliation_type}</span></td>
                    <td className="px-3 py-2 text-right">{r.system_balance}</td>
                    <td className="px-3 py-2 text-right font-medium">{r.physical_count}</td>
                    <td className={`px-3 py-2 text-right font-semibold ${hasVar ? "text-red-600" : "text-green-600"}`}>{v > 0 ? "+" : ""}{r.variance}</td>
                    <td className="px-3 py-2">{r.witness_name}</td>
                    <td className="px-3 py-2">{r.performed_by}</td>
                    <td className="px-3 py-2 text-center">
                      {hasVar ? <AlertTriangle className="h-3.5 w-3.5 text-red-600 mx-auto" /> : <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" />}
                    </td>
                  </tr>
                );
              })}
              {(narcReconHistory || []).length === 0 && (
                <tr><td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">No reconciliation records found</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "narcoticReconForm") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("narcoticRecon")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Submit Reconciliation</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="bg-blue-50 text-blue-800 text-xs p-2 rounded">Enter the physical count for a narcotic drug. The system will automatically compare it against the running balance and generate a variance alert if discrepancies are found.</div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Drug *</Label>
              <Select value={reconForm.itemId} onValueChange={v => setReconForm(f => ({ ...f, itemId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select drug" /></SelectTrigger>
                <SelectContent>
                  {(narcItems || []).map((i: any) => (
                    <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Type</Label>
              <Select value={reconForm.reconciliationType} onValueChange={v => setReconForm(f => ({ ...f, reconciliationType: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Date *</Label><Input type="date" className="h-8 text-xs" value={reconForm.reconciliationDate} onChange={e => setReconForm(f => ({ ...f, reconciliationDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Batch No</Label><Input className="h-8 text-xs" value={reconForm.batchNo} onChange={e => setReconForm(f => ({ ...f, batchNo: e.target.value }))} /></div>
            <div><Label className="text-xs">Physical Count *</Label><Input type="number" className="h-8 text-xs" value={reconForm.physicalCount} onChange={e => setReconForm(f => ({ ...f, physicalCount: e.target.value }))} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Witness Name *</Label><Input className="h-8 text-xs" value={reconForm.witnessName} onChange={e => setReconForm(f => ({ ...f, witnessName: e.target.value }))} /></div>
            <div><Label className="text-xs">Witness Designation</Label><Input className="h-8 text-xs" value={reconForm.witnessDesignation} onChange={e => setReconForm(f => ({ ...f, witnessDesignation: e.target.value }))} /></div>
          </div>
          <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs" value={reconForm.remarks} onChange={e => setReconForm(f => ({ ...f, remarks: e.target.value }))} /></div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("narcoticRecon")}>Cancel</Button>
            <Button size="sm" onClick={submitReconciliation}
              disabled={!reconForm.itemId || !reconForm.physicalCount || !reconForm.witnessName}>
              Submit Reconciliation
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "varianceAlerts") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Narcotic Variance Alerts</h2>
          {(varianceAlerts || []).length > 0 && <span className="text-[10px] bg-red-100 text-red-700 px-2 py-0.5 rounded font-medium">{varianceAlerts!.length} Open</span>}
        </div>
        <div className="space-y-2">
          {(varianceAlerts || []).map((a: any) => (
            <div key={a.id} className={`border rounded-lg p-4 ${a.severity === "critical" ? "border-red-400 bg-red-50" : "border-amber-300 bg-amber-50"}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <AlertTriangle className={`h-5 w-5 ${a.severity === "critical" ? "text-red-600" : "text-amber-600"}`} />
                  <div>
                    <span className="text-sm font-semibold">{a.item_name}</span>
                    <span className="text-xs text-muted-foreground ml-2">{a.item_code}</span>
                    {a.schedule_type && <span className={`ml-2 inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${scheduleColor[a.schedule_type] || ""}`}>{a.schedule_type}</span>}
                  </div>
                </div>
                <Button size="sm" variant="outline" onClick={() => acknowledgeAlert(a.id)}>Acknowledge</Button>
              </div>
              <div className="grid grid-cols-4 gap-4 mt-3 text-xs">
                <div><span className="text-muted-foreground">System Balance:</span> <span className="font-semibold">{a.system_balance}</span></div>
                <div><span className="text-muted-foreground">Physical Count:</span> <span className="font-semibold">{a.physical_count}</span></div>
                <div><span className="text-muted-foreground">Variance:</span> <span className={`font-semibold ${parseFloat(a.variance) !== 0 ? "text-red-600" : ""}`}>{a.variance}</span></div>
                <div><span className="text-muted-foreground">Severity:</span> <span className={`font-semibold ${a.severity === "critical" ? "text-red-600" : "text-amber-600"}`}>{a.severity.toUpperCase()}</span></div>
              </div>
              <div className="flex gap-4 mt-2 text-xs text-muted-foreground">
                <span>Date: {new Date(a.reconciliation_date).toLocaleDateString()}</span>
                <span>Performed by: {a.performed_by}</span>
                <span>Witness: {a.recon_witness}</span>
              </div>
            </div>
          ))}
          {(varianceAlerts || []).length === 0 && (
            <div className="text-center py-12 text-muted-foreground">
              <CheckCircle className="h-8 w-8 mx-auto mb-2 text-green-500" />
              <p className="text-sm">No open variance alerts</p>
              <p className="text-xs mt-1">All narcotic stock reconciliations are within acceptable limits</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (view === "form6") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">NDPS Form 6 — Register of Narcotic Drugs</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end flex-wrap">
          <div className="w-48">
            <Label className="text-xs">Drug *</Label>
            <Select value={form6ItemId} onValueChange={setForm6ItemId}>
              <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select drug" /></SelectTrigger>
              <SelectContent>
                {(narcItems || []).map((i: any) => (
                  <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.schedule_type})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div><Label className="text-xs">From</Label><Input type="date" className="h-8 text-xs w-36" value={form6From} onChange={e => setForm6From(e.target.value)} /></div>
          <div><Label className="text-xs">To</Label><Input type="date" className="h-8 text-xs w-36" value={form6To} onChange={e => setForm6To(e.target.value)} /></div>
          <Button size="sm" onClick={printForm6} disabled={!form6ItemId}><Download className="h-3.5 w-3.5 mr-1" />Generate Form 6 PDF</Button>
        </div>
        <div className="bg-blue-50 text-blue-800 text-xs p-3 rounded border border-blue-200">
          <strong>NDPS Rules Form 6</strong> — Register maintained under Rule 53(2) of the Narcotic Drugs and Psychotropic Substances Rules, 1985.
          Select a drug and date range, then click Generate to download the government-prescribed format PDF with numbered pages.
        </div>
      </div>
    );
  }

  if (view === "form1") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">NDPS Form 1 — Annual Return</h2>
        </div>
        <div className="border rounded-lg p-3 bg-gray-50 flex gap-3 items-end">
          <div className="w-32">
            <Label className="text-xs">Financial Year Starting</Label>
            <Input type="number" className="h-8 text-xs" value={form1Year} onChange={e => setForm1Year(e.target.value)} />
          </div>
          <Button size="sm" onClick={printForm1}><Download className="h-3.5 w-3.5 mr-1" />Generate Form 1 PDF</Button>
        </div>
        <div className="bg-blue-50 text-blue-800 text-xs p-3 rounded border border-blue-200">
          <strong>NDPS Act Form 1</strong> — Annual Return under Section 9(1)(b) of the Narcotic Drugs and Psychotropic Substances Act, 1985.
          This report summarizes all narcotic drug consumption for the financial year (April to March). Select the starting year and click Generate.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Drug License & Narcotic Register</h2>
          <p className="text-xs text-muted-foreground">Drug license management, schedule classifications, and controlled substance tracking</p>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-3 gap-3">
          <StatCard label="Active Licenses" value={stats.active_licenses} icon={<FileCheck className="h-4 w-4 text-green-600" />} />
          <StatCard label="Expiring Soon (90d)" value={stats.expiring_soon} icon={<Bell className="h-4 w-4 text-amber-500" />} variant={parseInt(stats.expiring_soon) > 0 ? "warning" : ""} />
          <StatCard label="Negative Balance Alerts" value={stats.negative_balance_alerts} icon={<AlertTriangle className="h-4 w-4 text-red-500" />} variant={parseInt(stats.negative_balance_alerts) > 0 ? "danger" : ""} />
        </div>
      )}

      {(varianceAlerts || []).length > 0 && (
        <div className="border border-red-400 rounded-lg p-3 bg-red-50">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600" />
              <span className="text-xs font-semibold text-red-800">Narcotic Variance Alerts</span>
              <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded">{varianceAlerts!.length} Open</span>
            </div>
            <Button size="sm" variant="ghost" className="text-xs text-red-700 h-6" onClick={() => setView("varianceAlerts")}>View All</Button>
          </div>
          <div className="space-y-1">
            {varianceAlerts!.slice(0, 3).map((a: any) => (
              <div key={a.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1 border border-red-200">
                <span className="font-medium">{a.item_name}</span>
                <span className="text-red-600 font-medium">Variance: {a.variance}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {licenses && licenses.some((l: any) => parseInt(l.days_until_expiry) <= 90 && parseInt(l.days_until_expiry) > 0) && (
        <div className="border border-amber-300 rounded-lg p-3 bg-amber-50">
          <div className="flex items-center gap-2 mb-2">
            <Bell className="h-4 w-4 text-amber-600" />
            <span className="text-xs font-semibold text-amber-800">License Expiry Alerts</span>
          </div>
          <div className="space-y-1">
            {licenses.filter((l: any) => parseInt(l.days_until_expiry) <= 90 && parseInt(l.days_until_expiry) > 0).map((l: any) => (
              <div key={l.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                <span>{licenseTypeLabel[l.license_type]} - {l.license_number}</span>
                <span className="text-amber-600 font-medium">{l.days_until_expiry}d remaining</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
        <button onClick={() => setView("narcoticRegister")} className="border border-red-200 rounded-lg p-4 text-left hover:bg-red-50/50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <BookOpen className="h-5 w-5 text-red-600" />
            <span className="text-sm font-semibold">NDPS Narcotic Register</span>
          </div>
          <p className="text-xs text-muted-foreground">Write-once ledger for all narcotic and Schedule X transactions (NDPS Act compliant)</p>
          <div className="flex gap-2 mt-2">
            <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{narcStats?.recent_entries || 0} entries (30d)</span>
            {parseInt(narcStats?.open_alerts || "0") > 0 && <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded">{narcStats?.open_alerts} alerts</span>}
          </div>
        </button>

        <button onClick={() => setView("narcoticRecon")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <ClipboardCheck className="h-5 w-5 text-green-600" />
            <span className="text-sm font-semibold">Stock Reconciliation</span>
          </div>
          <p className="text-xs text-muted-foreground">Daily/monthly physical count with witness sign-off and variance alerts</p>
          <div className="mt-2">
            <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">{narcStats?.recent_reconciliations || 0} this week</span>
          </div>
        </button>

        <button onClick={() => setView("varianceAlerts")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <AlertTriangle className="h-5 w-5 text-red-500" />
            <span className="text-sm font-semibold">Variance Alerts</span>
          </div>
          <p className="text-xs text-muted-foreground">View open narcotic variance alerts requiring investigation</p>
          <div className="mt-2">
            <span className={`text-[10px] px-1.5 py-0.5 rounded ${parseInt(narcStats?.open_alerts || "0") > 0 ? "bg-red-100 text-red-700" : "bg-green-100 text-green-700"}`}>
              {narcStats?.open_alerts || 0} open alerts
            </span>
          </div>
        </button>

        <button onClick={() => setView("form6")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileSpreadsheet className="h-5 w-5 text-blue-600" />
            <span className="text-sm font-semibold">Form 6 (NDPS)</span>
          </div>
          <p className="text-xs text-muted-foreground">Generate narcotic register in NDPS Rules Form 6 prescribed format (PDF)</p>
        </button>

        <button onClick={() => setView("form1")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileText className="h-5 w-5 text-indigo-600" />
            <span className="text-sm font-semibold">Form 1 (Annual Return)</span>
          </div>
          <p className="text-xs text-muted-foreground">Annual narcotic consumption report under NDPS Act Section 9(1)(b)</p>
        </button>

        <button onClick={() => setView("licenses")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileCheck className="h-5 w-5 text-blue-500" />
            <span className="text-sm font-semibold">Drug Licenses</span>
          </div>
          <p className="text-xs text-muted-foreground">View and manage all drug licenses with expiry tracking</p>
          <div className="flex gap-2 mt-2">
            <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded">{stats?.active_licenses || 0} Active</span>
            <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{stats?.expired_licenses || 0} Expired</span>
          </div>
        </button>

        <button onClick={() => setView("classifications")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <ShieldAlert className="h-5 w-5 text-violet-500" />
            <span className="text-sm font-semibold">Schedule Classifications</span>
          </div>
          <p className="text-xs text-muted-foreground">Assign drug schedules (H, H1, X, Narcotic, Psychotropic, OTC) to items</p>
          <div className="mt-2">
            <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">{stats?.controlled_items || 0} Controlled Items</span>
          </div>
        </button>

        <button onClick={() => setView("register")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <BookOpen className="h-5 w-5 text-gray-500" />
            <span className="text-sm font-semibold">Legacy Register</span>
          </div>
          <p className="text-xs text-muted-foreground">Original controlled substance register (general tracking)</p>
        </button>

        <button onClick={() => setView("reconciliation")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <BarChart3 className="h-5 w-5 text-gray-500" />
            <span className="text-sm font-semibold">Legacy Reconciliation</span>
          </div>
          <p className="text-xs text-muted-foreground">Monthly balance verification for general controlled substances</p>
        </button>

        <button onClick={() => setView("cdsco")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition-colors">
          <div className="flex items-center gap-2 mb-2">
            <FileSpreadsheet className="h-5 w-5 text-amber-600" />
            <span className="text-sm font-semibold">CDSCO Inspection Report</span>
          </div>
          <p className="text-xs text-muted-foreground">Complete transaction history for any controlled item, printable for inspections</p>
        </button>
      </div>
    </div>
  );
}



export default DrugRegisterTab;
