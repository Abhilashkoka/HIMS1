import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { FileText, ClipboardList, Plus, AlertTriangle, ChevronRight, CheckCircle, Clock, Eye, ArrowLeft, FileCheck, Printer, RotateCcw } from 'lucide-react';

import { API, useFetch, StatCard } from '../_shared';
function RecallTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"dashboard" | "list" | "create" | "detail" | "history" | "patientImpact">("dashboard");
  const [selectedRecallId, setSelectedRecallId] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [actionDialog, setActionDialog] = useState<any>(null);
  const [historyFrom, setHistoryFrom] = useState("");
  const [historyTo, setHistoryTo] = useState("");

  const [createForm, setCreateForm] = useState({ itemId: "", batchNo: "", recallSource: "manufacturer" as string, reason: "", severity: "major" as string, actionRequired: "quarantine" as string });

  const { data: stats } = useFetch<any>(["recall-stats"], "/inventory/recalls/dashboard/stats");
  const { data: recalls } = useFetch<any[]>(["recalls", statusFilter, severityFilter], `/inventory/recalls?status=${statusFilter}&severity=${severityFilter}`);
  const { data: items } = useFetch<any[]>(["inv-items-list"], "/inventory/items");
  const { data: recallDetail } = useQuery<any>({
    queryKey: ["recall-detail", selectedRecallId],
    queryFn: () => authFetch(`${API}/inventory/recalls/${selectedRecallId}`).then(r => r.json()),
    enabled: !!selectedRecallId,
  });
  const { data: patientImpact } = useQuery<any>({
    queryKey: ["recall-patient-impact", selectedRecallId],
    queryFn: () => authFetch(`${API}/inventory/recalls/${selectedRecallId}/patient-impact`).then(r => r.json()),
    enabled: !!selectedRecallId && view === "patientImpact",
  });
  const { data: historyData } = useQuery<any[]>({
    queryKey: ["recall-history", historyFrom, historyTo],
    queryFn: () => authFetch(`${API}/inventory/recalls/report/history?from=${historyFrom}&to=${historyTo}`).then(r => r.json()),
    enabled: view === "history",
  });

  const selectedItem = items?.find((i: any) => String(i.id) === createForm.itemId);
  const severityColor: Record<string, string> = { critical: "bg-red-600 text-white", major: "bg-amber-500 text-white", minor: "bg-blue-500 text-white" };
  const statusColor: Record<string, string> = { active: "bg-red-100 text-red-700 border-red-300", resolved: "bg-green-100 text-green-700 border-green-300" };
  const actionStatusColor: Record<string, string> = { pending: "bg-amber-100 text-amber-700", actioned: "bg-blue-100 text-blue-700", verified: "bg-green-100 text-green-700" };
  const sourceLabel: Record<string, string> = { vendor: "Vendor", manufacturer: "Manufacturer", regulatory: "Regulatory Authority", internal: "Internal QA" };

  const createRecall = async () => {
    if (!createForm.itemId || !createForm.batchNo || !createForm.reason) return;
    const r = await authFetch(`${API}/inventory/recalls`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemId: parseInt(createForm.itemId), batchNo: createForm.batchNo, recallSource: createForm.recallSource, reason: createForm.reason, severity: createForm.severity, actionRequired: createForm.actionRequired }),
    });
    if (r.ok) {
      const data = await r.json();
      qc.invalidateQueries({ queryKey: ["recalls"] });
      qc.invalidateQueries({ queryKey: ["recall-stats"] });
      setSelectedRecallId(data.recall.id);
      setView("detail");
    }
  };

  const submitBranchAction = async () => {
    if (!actionDialog || !selectedRecallId) return;
    const r = await authFetch(`${API}/inventory/recalls/${selectedRecallId}/branch-action`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branchId: actionDialog.branch_id, qtyQuarantined: parseFloat(actionDialog.qty_quarantined || "0"), qtyReturned: parseFloat(actionDialog.qty_returned || "0"), qtyDestroyed: parseFloat(actionDialog.qty_destroyed || "0"), notes: actionDialog.notes || "" }),
    });
    if (r.ok) { setActionDialog(null); qc.invalidateQueries({ queryKey: ["recall-detail"] }); qc.invalidateQueries({ queryKey: ["recall-stats"] }); }
  };

  const verifyBranch = async (branchId: number) => {
    const r = await authFetch(`${API}/inventory/recalls/${selectedRecallId}/verify-branch`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branchId }),
    });
    if (r.ok) { qc.invalidateQueries({ queryKey: ["recall-detail"] }); qc.invalidateQueries({ queryKey: ["recall-stats"] }); }
  };

  const resolveRecall = async () => {
    const r = await authFetch(`${API}/inventory/recalls/${selectedRecallId}/resolve`, { method: "PUT", headers: { "Content-Type": "application/json" } });
    if (r.ok) { qc.invalidateQueries({ queryKey: ["recalls"] }); qc.invalidateQueries({ queryKey: ["recall-stats"] }); qc.invalidateQueries({ queryKey: ["recall-detail"] }); }
  };

  const printRecallCertificate = async () => {
    if (!recallDetail) return;
    const rc = recallDetail.recall;
    const { jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text("RECALL CERTIFICATE", 105, 20, { align: "center" });
    doc.setFontSize(10);
    doc.text(`Recall Number: ${rc.recall_number}`, 14, 35);
    doc.text(`Date Issued: ${new Date(rc.issued_date).toLocaleDateString()}`, 14, 42);
    doc.text(`Status: ${rc.status.toUpperCase()}`, 14, 49);
    doc.text(`Severity: ${rc.severity.toUpperCase()}`, 120, 35);
    doc.text(`Source: ${sourceLabel[rc.recall_source] || rc.recall_source}`, 120, 42);
    doc.text(`Action Required: ${rc.action_required.toUpperCase()}`, 120, 49);
    doc.setDrawColor(0); doc.line(14, 54, 196, 54);
    doc.setFontSize(11);
    doc.text("Product Information", 14, 62);
    doc.setFontSize(10);
    doc.text(`Item: ${rc.item_name || "N/A"} (${rc.item_code || "N/A"})`, 14, 69);
    doc.text(`Batch/Lot Number: ${rc.batch_no}`, 14, 76);
    doc.text(`Reason: ${rc.reason}`, 14, 83);
    doc.setFontSize(11);
    doc.text("Branch Action Summary", 14, 96);
    const rows = recallDetail.branchActions.map((a: any) => [
      a.branch_name, String(a.qty_affected), String(a.qty_quarantined), String(a.qty_returned), String(a.qty_destroyed), a.status.toUpperCase(), a.action_taken_by || "-",
    ]);
    autoTable(doc, { startY: 100, head: [["Branch", "Affected", "Quarantined", "Returned", "Destroyed", "Status", "Actioned By"]], body: rows, styles: { fontSize: 8 }, headStyles: { fillColor: [30, 41, 59] } });
    const finalY = (doc as any).lastAutoTable?.finalY || 140;
    doc.setFontSize(9);
    doc.text("Authorized Signature: ____________________", 14, finalY + 20);
    doc.text("Date: ____________________", 120, finalY + 20);
    doc.text(`Generated: ${new Date().toLocaleString()}`, 14, finalY + 35);
    doc.save(`Recall_Certificate_${rc.recall_number}.pdf`);
  };

  const printPatientImpactReport = async () => {
    if (!patientImpact) return;
    const rc = patientImpact.recall;
    const { jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF();
    doc.setFontSize(16);
    doc.text("PATIENT IMPACT REPORT", 105, 20, { align: "center" });
    doc.setFontSize(10);
    doc.text(`Recall: ${rc.recall_number} | Batch: ${rc.batch_no}`, 14, 35);
    doc.text(`Total Patients Affected: ${patientImpact.totalPatients}`, 14, 42);
    const rows = patientImpact.issuedRecords.map((r: any) => [
      r.patient_name || "N/A", r.department || "N/A", r.branch_name || "N/A", String(r.quantity || ""), new Date(r.issue_date || r.created_at).toLocaleDateString(),
    ]);
    autoTable(doc, { startY: 50, head: [["Patient/Recipient", "Department", "Branch", "Qty Issued", "Date"]], body: rows, styles: { fontSize: 8 }, headStyles: { fillColor: [153, 27, 27] } });
    doc.save(`Patient_Impact_${rc.recall_number}.pdf`);
  };

  if (view === "dashboard") {
    return (
      <div className="space-y-6">
        {stats?.criticalRecalls > 0 && (
          <div className="bg-red-600 text-white p-4 rounded-lg flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 flex-shrink-0" />
            <div>
              <div className="font-semibold">{stats.criticalRecalls} Critical Recall{stats.criticalRecalls > 1 ? "s" : ""} Active</div>
              <div className="text-sm text-red-100">Immediate action required -- critical severity recalls need urgent branch response</div>
            </div>
          </div>
        )}
        <div className="grid grid-cols-4 gap-4">
          <StatCard label="Active Recalls" value={stats?.activeRecalls ?? 0} icon={<RotateCcw className="h-4 w-4" />} variant={stats?.activeRecalls > 0 ? "danger" : undefined} />
          <StatCard label="Critical Recalls" value={stats?.criticalRecalls ?? 0} icon={<AlertTriangle className="h-4 w-4" />} variant={stats?.criticalRecalls > 0 ? "danger" : undefined} />
          <StatCard label="Pending Branch Actions" value={stats?.pendingBranchActions ?? 0} icon={<Clock className="h-4 w-4" />} variant={stats?.pendingBranchActions > 0 ? "warning" : undefined} />
          <StatCard label="Resolved (30d)" value={stats?.resolvedLast30Days ?? 0} icon={<CheckCircle className="h-4 w-4" />} />
        </div>
        <div className="grid grid-cols-3 gap-4">
          <button onClick={() => setView("create")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition">
            <Plus className="h-5 w-5 mb-2 text-red-600" />
            <div className="font-medium text-sm">Create Recall Notice</div>
            <div className="text-xs text-muted-foreground">Issue new product recall</div>
          </button>
          <button onClick={() => setView("list")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition">
            <ClipboardList className="h-5 w-5 mb-2 text-blue-600" />
            <div className="font-medium text-sm">Recall Register</div>
            <div className="text-xs text-muted-foreground">All recalls with branch tracking</div>
          </button>
          <button onClick={() => setView("history")} className="border rounded-lg p-4 text-left hover:bg-gray-50 transition">
            <FileText className="h-5 w-5 mb-2 text-gray-600" />
            <div className="font-medium text-sm">Recall History Report</div>
            <div className="text-xs text-muted-foreground">Historical recall data</div>
          </button>
        </div>
        {stats?.recentRecalls?.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold mb-3">Active Recalls</h3>
            <div className="space-y-2">
              {stats.recentRecalls.map((r: any) => (
                <div key={r.id} className={`border rounded-lg p-3 flex items-center justify-between cursor-pointer hover:bg-gray-50 ${r.severity === "critical" ? "border-red-400 bg-red-50" : ""}`} onClick={() => { setSelectedRecallId(r.id); setView("detail"); }}>
                  <div className="flex items-center gap-3">
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[r.severity]}`}>{r.severity.toUpperCase()}</span>
                    <div>
                      <div className="text-sm font-medium">{r.item_name} -- Batch {r.batch_no}</div>
                      <div className="text-xs text-muted-foreground">{r.recall_number} | {sourceLabel[r.recall_source]}</div>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-gray-400" />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 mb-4">
          <Button variant="ghost" size="sm" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h3 className="text-lg font-semibold">Create Recall Notice</h3>
        </div>
        <div className="grid grid-cols-2 gap-4 max-w-3xl">
          <div>
            <Label>Item</Label>
            <Select value={createForm.itemId} onValueChange={v => setCreateForm(p => ({ ...p, itemId: v, batchNo: "" }))}>
              <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
              <SelectContent>{items?.map((i: any) => <SelectItem key={i.id} value={String(i.id)}>{i.item_code} - {i.item_name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label>Batch / Lot Number</Label>
            <Input value={createForm.batchNo} onChange={e => setCreateForm(p => ({ ...p, batchNo: e.target.value }))} placeholder="Enter batch number" />
          </div>
          <div>
            <Label>Recall Source</Label>
            <Select value={createForm.recallSource} onValueChange={v => setCreateForm(p => ({ ...p, recallSource: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="vendor">Vendor</SelectItem>
                <SelectItem value="manufacturer">Manufacturer</SelectItem>
                <SelectItem value="regulatory">Regulatory Authority</SelectItem>
                <SelectItem value="internal">Internal QA</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Severity</Label>
            <Select value={createForm.severity} onValueChange={v => setCreateForm(p => ({ ...p, severity: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="major">Major</SelectItem>
                <SelectItem value="minor">Minor</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Action Required</Label>
            <Select value={createForm.actionRequired} onValueChange={v => setCreateForm(p => ({ ...p, actionRequired: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="quarantine">Quarantine</SelectItem>
                <SelectItem value="return">Return to Vendor</SelectItem>
                <SelectItem value="destroy">Destroy</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label>Reason for Recall</Label>
            <Textarea value={createForm.reason} onChange={e => setCreateForm(p => ({ ...p, reason: e.target.value }))} placeholder="Detailed reason for product recall..." rows={3} />
          </div>
        </div>
        {createForm.severity === "critical" && (
          <div className="bg-red-50 border border-red-300 rounded-lg p-3 max-w-3xl">
            <div className="flex items-center gap-2 text-red-700 text-sm font-medium"><AlertTriangle className="h-4 w-4" />Critical Severity</div>
            <div className="text-xs text-red-600 mt-1">Critical recalls will immediately flag affected batches across all branches. Auto-quarantine will block issuance of matched batches.</div>
          </div>
        )}
        <Button onClick={createRecall} disabled={!createForm.itemId || !createForm.batchNo || !createForm.reason}>
          <Plus className="h-4 w-4 mr-1" />Create Recall Notice
        </Button>
      </div>
    );
  }

  if (view === "list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Button variant="ghost" size="sm" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h3 className="text-lg font-semibold">Recall Register</h3>
        </div>
        <div className="flex gap-3 items-end">
          <div>
            <Label className="text-xs">Status</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="resolved">Resolved</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Severity</Label>
            <Select value={severityFilter} onValueChange={setSeverityFilter}>
              <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="major">Major</SelectItem>
                <SelectItem value="minor">Minor</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left p-3 font-medium">Recall #</th>
                <th className="text-left p-3 font-medium">Severity</th>
                <th className="text-left p-3 font-medium">Item</th>
                <th className="text-left p-3 font-medium">Batch</th>
                <th className="text-left p-3 font-medium">Source</th>
                <th className="text-left p-3 font-medium">Action</th>
                <th className="text-left p-3 font-medium">Qty Affected</th>
                <th className="text-left p-3 font-medium">Branch Progress</th>
                <th className="text-left p-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {recalls?.map((r: any) => {
                const total = parseInt(r.total_branches) || 0;
                const verified = parseInt(r.verified_branches) || 0;
                const pct = total > 0 ? Math.round((verified / total) * 100) : 0;
                return (
                  <tr key={r.id} className={`border-b hover:bg-gray-50 cursor-pointer ${r.severity === "critical" && r.status === "active" ? "bg-red-50" : ""}`} onClick={() => { setSelectedRecallId(r.id); setView("detail"); }}>
                    <td className="p-3 font-mono text-xs">{r.recall_number}</td>
                    <td className="p-3"><span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[r.severity]}`}>{r.severity.toUpperCase()}</span></td>
                    <td className="p-3">{r.item_name}<div className="text-xs text-muted-foreground">{r.item_code}</div></td>
                    <td className="p-3 font-mono text-xs">{r.batch_no}</td>
                    <td className="p-3 text-xs">{sourceLabel[r.recall_source]}</td>
                    <td className="p-3 text-xs capitalize">{r.action_required}</td>
                    <td className="p-3 text-right">{parseFloat(r.total_qty_affected).toLocaleString()}</td>
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden"><div className="h-full bg-green-500 rounded-full" style={{ width: `${pct}%` }} /></div>
                        <span className="text-xs text-muted-foreground">{verified}/{total}</span>
                      </div>
                    </td>
                    <td className="p-3"><span className={`text-[10px] font-medium px-2 py-0.5 rounded border ${statusColor[r.status]}`}>{r.status.toUpperCase()}</span></td>
                  </tr>
                );
              })}
              {(!recalls || recalls.length === 0) && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No recalls found</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "detail" && recallDetail) {
    const rc = recallDetail.recall;
    const actions = recallDetail.branchActions || [];
    const affectedActions = actions.filter((a: any) => parseFloat(a.qty_affected) > 0);
    const allVerified = actions.length > 0 && actions.every((a: any) => a.status === "verified");
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h3 className="text-lg font-semibold">Recall Detail</h3>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[rc.severity]}`}>{rc.severity.toUpperCase()}</span>
            <span className={`text-[10px] font-medium px-2 py-0.5 rounded border ${statusColor[rc.status]}`}>{rc.status.toUpperCase()}</span>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setView("patientImpact")}><Eye className="h-3.5 w-3.5 mr-1" />Patient Impact</Button>
            <Button variant="outline" size="sm" onClick={printRecallCertificate}><Printer className="h-3.5 w-3.5 mr-1" />Print Certificate</Button>
            {rc.status === "active" && allVerified && <Button size="sm" onClick={resolveRecall} className="bg-green-600 hover:bg-green-700"><CheckCircle className="h-3.5 w-3.5 mr-1" />Resolve Recall</Button>}
          </div>
        </div>

        {rc.severity === "critical" && rc.status === "active" && (
          <div className="bg-red-600 text-white p-3 rounded-lg flex items-center gap-2 text-sm">
            <AlertTriangle className="h-4 w-4 flex-shrink-0" />
            <span className="font-medium">CRITICAL RECALL ACTIVE -- Affected batches are blocked from issuance across all branches</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div className="border rounded-lg p-4 space-y-2">
            <h4 className="font-medium text-sm mb-3">Recall Information</h4>
            <div className="grid grid-cols-2 gap-y-2 text-sm">
              <span className="text-muted-foreground">Recall Number</span><span className="font-mono">{rc.recall_number}</span>
              <span className="text-muted-foreground">Issued Date</span><span>{new Date(rc.issued_date).toLocaleDateString()}</span>
              <span className="text-muted-foreground">Source</span><span>{sourceLabel[rc.recall_source]}</span>
              <span className="text-muted-foreground">Action Required</span><span className="capitalize font-medium">{rc.action_required}</span>
              <span className="text-muted-foreground">Created By</span><span>{rc.created_by || "-"}</span>
            </div>
          </div>
          <div className="border rounded-lg p-4 space-y-2">
            <h4 className="font-medium text-sm mb-3">Product Details</h4>
            <div className="grid grid-cols-2 gap-y-2 text-sm">
              <span className="text-muted-foreground">Item Name</span><span>{rc.item_name}</span>
              <span className="text-muted-foreground">Item Code</span><span className="font-mono">{rc.item_code}</span>
              <span className="text-muted-foreground">Batch / Lot</span><span className="font-mono font-medium">{rc.batch_no}</span>
            </div>
            <div className="mt-2">
              <span className="text-xs text-muted-foreground">Reason</span>
              <p className="text-sm mt-1">{rc.reason}</p>
            </div>
          </div>
        </div>

        <div>
          <h4 className="font-medium text-sm mb-3">Branch Action Tracker</h4>
          {affectedActions.length === 0 && <p className="text-sm text-muted-foreground border rounded-lg p-4">No branches have affected stock for this batch.</p>}
          <div className="space-y-2">
            {actions.map((a: any) => {
              const affected = parseFloat(a.qty_affected);
              if (affected === 0 && a.status === "verified") return null;
              const accounted = parseFloat(a.qty_quarantined) + parseFloat(a.qty_returned) + parseFloat(a.qty_destroyed);
              const pct = affected > 0 ? Math.min(100, Math.round((accounted / affected) * 100)) : 100;
              return (
                <div key={a.id} className={`border rounded-lg p-3 ${a.status === "pending" && affected > 0 ? "border-amber-300 bg-amber-50" : ""}`}>
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">{a.branch_name}</span>
                      <span className={`text-[10px] px-2 py-0.5 rounded ${actionStatusColor[a.status]}`}>{a.status.toUpperCase()}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {a.status === "pending" && affected > 0 && rc.status === "active" && (
                        <Button size="sm" variant="outline" onClick={() => setActionDialog({ ...a })}><FileCheck className="h-3.5 w-3.5 mr-1" />Record Action</Button>
                      )}
                      {a.status === "actioned" && rc.status === "active" && (
                        <Button size="sm" variant="outline" className="text-green-700 border-green-300" onClick={() => verifyBranch(a.branch_id)}><CheckCircle className="h-3.5 w-3.5 mr-1" />Verify</Button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-5 gap-2 text-xs">
                    <div><span className="text-muted-foreground">Affected</span><div className="font-medium">{affected}</div></div>
                    <div><span className="text-muted-foreground">Quarantined</span><div className="font-medium">{parseFloat(a.qty_quarantined)}</div></div>
                    <div><span className="text-muted-foreground">Returned</span><div className="font-medium">{parseFloat(a.qty_returned)}</div></div>
                    <div><span className="text-muted-foreground">Destroyed</span><div className="font-medium">{parseFloat(a.qty_destroyed)}</div></div>
                    <div><span className="text-muted-foreground">Completion</span>
                      <div className="flex items-center gap-1">
                        <div className="flex-1 h-1.5 bg-gray-200 rounded-full"><div className="h-full bg-green-500 rounded-full" style={{ width: `${pct}%` }} /></div>
                        <span>{pct}%</span>
                      </div>
                    </div>
                  </div>
                  {a.notes && <div className="text-xs text-muted-foreground mt-2">Notes: {a.notes}</div>}
                  {a.action_taken_by && <div className="text-xs text-muted-foreground mt-1">By: {a.action_taken_by} at {a.action_taken_at ? new Date(a.action_taken_at).toLocaleString() : "-"}</div>}
                </div>
              );
            })}
          </div>
        </div>

        <Dialog open={!!actionDialog} onOpenChange={o => !o && setActionDialog(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Record Branch Action -- {actionDialog?.branch_name}</DialogTitle></DialogHeader>
            {actionDialog && (
              <div className="space-y-3">
                <div className="bg-gray-50 rounded p-3 text-sm">
                  <div>Affected Qty: <strong>{parseFloat(actionDialog.qty_affected)}</strong></div>
                  <div>Action Required: <strong className="capitalize">{rc.action_required}</strong></div>
                </div>
                <div>
                  <Label>Qty Quarantined</Label>
                  <Input type="number" min="0" value={actionDialog.qty_quarantined} onChange={e => setActionDialog((p: any) => ({ ...p, qty_quarantined: e.target.value }))} />
                </div>
                <div>
                  <Label>Qty Returned to Vendor</Label>
                  <Input type="number" min="0" value={actionDialog.qty_returned} onChange={e => setActionDialog((p: any) => ({ ...p, qty_returned: e.target.value }))} />
                </div>
                <div>
                  <Label>Qty Destroyed</Label>
                  <Input type="number" min="0" value={actionDialog.qty_destroyed} onChange={e => setActionDialog((p: any) => ({ ...p, qty_destroyed: e.target.value }))} />
                </div>
                <div>
                  <Label>Notes</Label>
                  <Textarea value={actionDialog.notes || ""} onChange={e => setActionDialog((p: any) => ({ ...p, notes: e.target.value }))} placeholder="Action details..." />
                </div>
                <Button className="w-full" onClick={submitBranchAction}>Submit Action</Button>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  if (view === "patientImpact") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setView("detail")}><ArrowLeft className="h-4 w-4 mr-1" />Back to Detail</Button>
            <h3 className="text-lg font-semibold">Patient Impact Report</h3>
          </div>
          {patientImpact?.issuedRecords?.length > 0 && (
            <Button variant="outline" size="sm" onClick={printPatientImpactReport}><Printer className="h-3.5 w-3.5 mr-1" />Print Report</Button>
          )}
        </div>
        {patientImpact && (
          <>
            <div className="bg-red-50 border border-red-300 rounded-lg p-4">
              <div className="text-sm font-medium text-red-800">Recall: {patientImpact.recall.recall_number} -- Batch {patientImpact.recall.batch_no}</div>
              <div className="text-2xl font-bold text-red-700 mt-1">{patientImpact.totalPatients} Patient{patientImpact.totalPatients !== 1 ? "s" : ""} Potentially Affected</div>
              <div className="text-xs text-red-600 mt-1">Based on issue notes referencing this batch number</div>
            </div>
            {patientImpact.issuedRecords.length > 0 ? (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 border-b">
                    <tr>
                      <th className="text-left p-3 font-medium">Patient / Recipient</th>
                      <th className="text-left p-3 font-medium">Department</th>
                      <th className="text-left p-3 font-medium">Branch</th>
                      <th className="text-left p-3 font-medium">Qty Issued</th>
                      <th className="text-left p-3 font-medium">Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {patientImpact.issuedRecords.map((r: any, i: number) => (
                      <tr key={i} className="border-b">
                        <td className="p-3">{r.patient_name || "N/A"}</td>
                        <td className="p-3">{r.department || "N/A"}</td>
                        <td className="p-3">{r.branch_name || "N/A"}</td>
                        <td className="p-3">{r.quantity || "-"}</td>
                        <td className="p-3">{new Date(r.issue_date || r.created_at).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="border rounded-lg p-8 text-center text-muted-foreground">
                <CheckCircle className="h-8 w-8 mx-auto mb-2 text-green-500" />
                <div className="font-medium">No Patient Impact Found</div>
                <div className="text-sm">No issue notes match this batch number -- no patients received this recalled batch</div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  if (view === "history") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 mb-2">
          <Button variant="ghost" size="sm" onClick={() => setView("dashboard")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h3 className="text-lg font-semibold">Recall History Report</h3>
        </div>
        <div className="flex gap-3 items-end">
          <div>
            <Label className="text-xs">From</Label>
            <Input type="date" value={historyFrom} onChange={e => setHistoryFrom(e.target.value)} className="w-[160px]" />
          </div>
          <div>
            <Label className="text-xs">To</Label>
            <Input type="date" value={historyTo} onChange={e => setHistoryTo(e.target.value)} className="w-[160px]" />
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 border-b">
              <tr>
                <th className="text-left p-3 font-medium">Recall #</th>
                <th className="text-left p-3 font-medium">Severity</th>
                <th className="text-left p-3 font-medium">Item</th>
                <th className="text-left p-3 font-medium">Batch</th>
                <th className="text-left p-3 font-medium">Source</th>
                <th className="text-left p-3 font-medium">Action</th>
                <th className="text-left p-3 font-medium">Qty Affected</th>
                <th className="text-left p-3 font-medium">Issued</th>
                <th className="text-left p-3 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {historyData?.map((r: any) => (
                <tr key={r.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => { setSelectedRecallId(r.id); setView("detail"); }}>
                  <td className="p-3 font-mono text-xs">{r.recall_number}</td>
                  <td className="p-3"><span className={`text-[10px] font-bold px-2 py-0.5 rounded ${severityColor[r.severity]}`}>{r.severity.toUpperCase()}</span></td>
                  <td className="p-3">{r.item_name}</td>
                  <td className="p-3 font-mono text-xs">{r.batch_no}</td>
                  <td className="p-3 text-xs">{sourceLabel[r.recall_source]}</td>
                  <td className="p-3 text-xs capitalize">{r.action_required}</td>
                  <td className="p-3 text-right">{parseFloat(r.total_qty_affected).toLocaleString()}</td>
                  <td className="p-3 text-xs">{new Date(r.issued_date).toLocaleDateString()}</td>
                  <td className="p-3"><span className={`text-[10px] font-medium px-2 py-0.5 rounded border ${statusColor[r.status]}`}>{r.status.toUpperCase()}</span></td>
                </tr>
              ))}
              {(!historyData || historyData.length === 0) && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No recall history found for selected date range</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return <div className="p-4 text-muted-foreground">Loading...</div>;
}



export default RecallTab;
