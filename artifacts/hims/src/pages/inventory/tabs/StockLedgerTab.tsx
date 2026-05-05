import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { ArrowLeftRight, Plus, Search, TrendingDown, CheckCircle, XCircle, Eye, Upload, ArrowLeft, X, Printer } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { API, useFetch, StatusBadge } from '../_shared';
function StockLedgerTab() {
  const [view, setView] = useState<"balance" | "ledger" | "issue" | "issue-list" | "issue-detail" | "adjust" | "adjust-list" | "adjust-detail" | "item-detail" | "return-list" | "return-create" | "return-detail">("balance");
  const [search, setSearch] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [expiringOnly, setExpiringOnly] = useState(false);
  const [branchFilter, setBranchFilter] = useState("");
  const [ledgerItemId, setLedgerItemId] = useState("");
  const [ledgerTxnType, setLedgerTxnType] = useState("all");
  const [ledgerFrom, setLedgerFrom] = useState("");
  const [ledgerTo, setLedgerTo] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);

  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: departments = [] } = useFetch<any[]>(["inv-departments"], "/inventory/departments");
  const qc = useQueryClient();

  const balanceParams = new URLSearchParams();
  if (search) balanceParams.set("search", search);
  if (lowOnly) balanceParams.set("lowStock", "true");
  if (expiringOnly) balanceParams.set("expiring", "true");
  if (branchFilter) balanceParams.set("branchId", branchFilter);

  const { data: stock = [] } = useFetch<any[]>(["inv-stock", search, lowOnly, expiringOnly, branchFilter], `/inventory/stock?${balanceParams}`);
  const { data: summary } = useFetch<any>(["inv-stock-summary", branchFilter], `/inventory/stock/summary${branchFilter ? `?branchId=${branchFilter}` : ""}`);

  const ledgerParams = new URLSearchParams();
  if (ledgerItemId) ledgerParams.set("itemId", ledgerItemId);
  if (ledgerTxnType !== "all") ledgerParams.set("type", ledgerTxnType);
  if (ledgerFrom) ledgerParams.set("from", ledgerFrom);
  if (ledgerTo) ledgerParams.set("to", ledgerTo);
  if (branchFilter) ledgerParams.set("branchId", branchFilter);
  const { data: ledger = [] } = useFetch<any[]>(["inv-ledger", ledgerItemId, ledgerTxnType, ledgerFrom, ledgerTo, branchFilter], `/inventory/stock-ledger?${ledgerParams}`);

  const { data: itemDetail } = useFetch<any>(["inv-item-detail", selectedItemId], selectedItemId ? `/inventory/stock/item/${selectedItemId}` : "");

  const [issueForm, setIssueForm] = useState({ departmentId: "", issuedBy: "", issueDate: new Date().toISOString().split("T")[0], remarks: "", issueType: "department" as "department" | "patient" | "counter_sale", patientId: "", patientName: "", saleId: "", manualOverride: false, overrideReason: "" });
  const [issueItems, setIssueItems] = useState<{ itemId: number; itemName: string; qty: number; batchNo: string }[]>([]);
  const [issueSearch, setIssueSearch] = useState("");
  const [patientSearch, setPatientSearch] = useState("");
  const [patientResults, setPatientResults] = useState<any[]>([]);
  const [issueDetailView, setIssueDetailView] = useState<any>(null);

  const { data: issues = [] } = useFetch<any[]>(["inv-issues"], "/inventory/issues");

  const searchPatients = async (q: string) => {
    setPatientSearch(q);
    if (q.length < 2) { setPatientResults([]); return; }
    try {
      const r = await authFetch(`${API}/inventory/patients/search?q=${encodeURIComponent(q)}`);
      const data = await r.json();
      setPatientResults(data);
    } catch { setPatientResults([]); }
  };

  const issueMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/issue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      qc.invalidateQueries({ queryKey: ["inv-issues"] });
      setView("issue-list"); resetIssueForm();
    },
    onError: (err: any) => alert(err.message),
  });

  const resetIssueForm = () => {
    setIssueForm({ departmentId: "", issuedBy: "", issueDate: new Date().toISOString().split("T")[0], remarks: "", issueType: "department", patientId: "", patientName: "", saleId: "", manualOverride: false, overrideReason: "" });
    setIssueItems([]); setIssueSearch(""); setPatientSearch(""); setPatientResults([]);
  };

  const { data: deptReturns = [] } = useFetch<any[]>(["inv-dept-returns"], "/inventory/returns");
  const [returnDetailView, setReturnDetailView] = useState<any>(null);
  const [returnForm, setReturnForm] = useState({ departmentId: "", returnedBy: "", receivedBy: "", returnDate: new Date().toISOString().split("T")[0], remarks: "", issueNoteId: "" });
  const [returnItems, setReturnItems] = useState<{ itemId: number; itemName: string; issuedQty: number; returnQty: number; batchNo: string; expiryDate: string; unitCost: string; condition: string }[]>([]);
  const [returnIssueSearch, setReturnIssueSearch] = useState("");
  const [returnItemSearch, setReturnItemSearch] = useState("");

  const loadReturnableItems = async (issueId: string) => {
    try {
      const r = await authFetch(`${API}/inventory/issues/${issueId}/returnable`);
      const data = await r.json();
      if (data.returnable) {
        setReturnItems(data.returnable.map((it: any) => ({
          itemId: it.itemId, itemName: it.itemName || `Item #${it.itemId}`,
          issuedQty: it.issuedQty, returnQty: Math.min(1, it.maxReturn),
          batchNo: it.batchNo || "", expiryDate: it.expiryDate || "",
          unitCost: it.unitCost || "0", condition: "good",
        })));
        if (data.issue?.departmentId) setReturnForm(f => ({ ...f, departmentId: String(data.issue.departmentId) }));
        if (data.issue?.branchId) setBranchFilter(String(data.issue.branchId));
      }
    } catch { /* ignore */ }
  };

  const returnMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/returns`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-dept-returns"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      setView("return-list");
      setReturnForm({ departmentId: "", returnedBy: "", receivedBy: "", returnDate: new Date().toISOString().split("T")[0], remarks: "", issueNoteId: "" });
      setReturnItems([]);
    },
    onError: (err: any) => alert(err.message),
  });

  const returnApproveMutation = useMutation({
    mutationFn: ({ id, approvedBy, receivedBy }: { id: number; approvedBy: string; receivedBy?: string }) =>
      authFetch(`${API}/inventory/returns/${id}/approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy, receivedBy }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-dept-returns"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      setReturnDetailView(data);
    },
    onError: (err: any) => alert(err.message),
  });

  const returnRejectMutation = useMutation({
    mutationFn: ({ id, approvedBy, remarks }: { id: number; approvedBy: string; remarks?: string }) =>
      authFetch(`${API}/inventory/returns/${id}/reject`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy, remarks }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-dept-returns"] });
      setReturnDetailView(data);
    },
    onError: (err: any) => alert(err.message),
  });

  const POSITIVE_REASONS = [
    { code: "stock_found", label: "Stock Found" },
    { code: "customer_return", label: "Customer Return" },
    { code: "patient_return", label: "Patient Return" },
    { code: "count_correction_up", label: "Count Correction (Increase)" },
    { code: "transfer_in_manual", label: "Manual Transfer In" },
    { code: "opening_balance", label: "Opening Balance" },
    { code: "other_positive", label: "Other (Positive)" },
  ];
  const NEGATIVE_REASONS = [
    { code: "breakage", label: "Breakage" },
    { code: "damage", label: "Damage" },
    { code: "expiry_writeoff", label: "Short Expiry Write-off" },
    { code: "theft_loss", label: "Theft / Loss" },
    { code: "count_correction_down", label: "Count Correction (Decrease)" },
    { code: "spillage", label: "Spillage" },
    { code: "quality_reject", label: "Quality Reject" },
    { code: "other_negative", label: "Other (Negative)" },
  ];

  const [adjustForm, setAdjustForm] = useState({
    itemId: "", batchNo: "", adjustmentType: "positive" as "positive" | "negative",
    adjustmentQty: "", reasonCode: "", reasonDetail: "", adjustedBy: "", authorizedBy: "",
    adjustmentDate: new Date().toISOString().split("T")[0],
  });
  const resetAdjustForm = () => setAdjustForm({ itemId: "", batchNo: "", adjustmentType: "positive", adjustmentQty: "", reasonCode: "", reasonDetail: "", adjustedBy: "", authorizedBy: "", adjustmentDate: new Date().toISOString().split("T")[0] });

  const { data: adjustments = [] } = useFetch<any[]>(["inv-adjustments"], "/inventory/adjustments");
  const [adjDetailView, setAdjDetailView] = useState<any>(null);

  const adjustMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/stock/adjust`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-adjustments"] });
      setView("adjust-list"); resetAdjustForm();
    },
    onError: (err: any) => alert(err.message),
  });

  const adjActionMutation = useMutation({
    mutationFn: ({ id, action, payload }: { id: number; action: string; payload: any }) =>
      authFetch(`${API}/inventory/adjustments/${id}/${action}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-adjustments"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      setAdjDetailView(null); setView("adjust-list");
    },
    onError: (err: any) => alert(err.message),
  });

  const openItemDetail = (itemId: number) => { setSelectedItemId(itemId); setView("item-detail"); };

  const filteredIssueItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(issueSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(issueSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(issueSearch.toLowerCase())) &&
    !issueItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  if (view === "issue-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">Issuance History</h3>
            <span className="text-xs text-muted-foreground">({issues.length} records)</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("balance")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
            <Button size="sm" className="h-8 text-xs" onClick={() => { resetIssueForm(); setView("issue"); }}><Plus className="h-3.5 w-3.5 mr-1" />New Issue</Button>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">Issue #</th><th className="p-2.5">Type</th><th className="p-2.5">Date</th><th className="p-2.5">Department / Patient</th><th className="p-2.5">Branch</th><th className="p-2.5 text-right">Items</th><th className="p-2.5">Status</th>
            </tr></thead>
            <tbody>
              {issues.length === 0 ? <tr><td colSpan={7} className="p-6 text-center text-muted-foreground text-sm">No issue notes found</td></tr> :
                issues.map((iss: any) => (
                  <tr key={iss.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => { setIssueDetailView(iss); setView("issue-detail"); }}>
                    <td className="p-2.5 font-mono text-xs font-medium">{iss.issueNumber}</td>
                    <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${iss.issueType === "patient" ? "bg-purple-100 text-purple-800" : iss.issueType === "counter_sale" ? "bg-amber-100 text-amber-800" : "bg-blue-100 text-blue-800"}`}>{iss.issueType === "counter_sale" ? "Counter Sale" : iss.issueType === "patient" ? "Patient" : "Department"}</span></td>
                    <td className="p-2.5 text-xs">{iss.issueDate ? new Date(iss.issueDate).toLocaleDateString() : "--"}</td>
                    <td className="p-2.5 text-xs">{iss.patientName || iss.departmentName || "--"}</td>
                    <td className="p-2.5 text-xs">{iss.branchName || "--"}</td>
                    <td className="p-2.5 text-right text-xs">{(iss.items || []).length}</td>
                    <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${iss.status === "approved" ? "bg-green-100 text-green-800" : iss.status === "rejected" ? "bg-red-100 text-red-800" : "bg-yellow-100 text-yellow-800"}`}>{iss.status || "issued"}</span></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "issue-detail" && issueDetailView) {
    const iss = issueDetailView;
    const items = (iss.items || []) as any[];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Issue Note: {iss.issueNumber}</h3>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => window.open(`${API}/inventory/issues/${iss.id}/print`, "_blank")}><Printer className="h-3.5 w-3.5 mr-1" />Print</Button>
            <Button variant="outline" size="sm" onClick={() => setView("issue-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-xs">
          <div><span className="text-muted-foreground">Type</span><p className="font-medium mt-0.5">{iss.issueType === "counter_sale" ? "Counter Sale" : iss.issueType === "patient" ? "Patient" : "Department"}</p></div>
          <div><span className="text-muted-foreground">Date</span><p className="font-medium mt-0.5">{iss.issueDate ? new Date(iss.issueDate).toLocaleDateString() : "--"}</p></div>
          <div><span className="text-muted-foreground">{iss.issueType === "patient" ? "Patient" : "Department"}</span><p className="font-medium mt-0.5">{iss.patientName || iss.departmentName || "--"}{iss.patientMrn ? ` (MRN: ${iss.patientMrn})` : ""}</p></div>
          <div><span className="text-muted-foreground">Branch</span><p className="font-medium mt-0.5">{iss.branchName || "--"}</p></div>
          <div><span className="text-muted-foreground">Issued By</span><p className="font-medium mt-0.5">{iss.issuedBy}</p></div>
          <div><span className="text-muted-foreground">Status</span><p className="font-medium mt-0.5">{iss.status || "issued"}</p></div>
          {iss.saleId && <div><span className="text-muted-foreground">Sale ID</span><p className="font-medium mt-0.5">{iss.saleId}</p></div>}
          {iss.manualOverride && <div><span className="text-muted-foreground">Manual Override</span><p className="font-medium mt-0.5 text-amber-700">Yes - {iss.overrideReason}</p></div>}
        </div>
        {iss.remarks && <div className="bg-muted/20 rounded-lg p-3 text-xs"><span className="text-muted-foreground">Remarks:</span> {iss.remarks}</div>}
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5 text-right">Qty</th><th className="p-2.5">Expiry</th>
            </tr></thead>
            <tbody>
              {items.map((it: any, idx: number) => (
                <tr key={idx} className="border-b last:border-0">
                  <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                  <td className="p-2.5 font-medium">{it.itemName || `Item #${it.itemId}`}</td>
                  <td className="p-2.5 text-xs font-mono">{it.batchNo || "--"}</td>
                  <td className="p-2.5 text-right">{it.qty}</td>
                  <td className="p-2.5 text-xs">{it.expiryDate ? new Date(it.expiryDate).toLocaleDateString() : "--"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "issue") {
    const ISSUE_TYPES = [{ value: "department", label: "Department" }, { value: "patient", label: "Patient" }, { value: "counter_sale", label: "Counter Sale" }];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Issue Stock (FEFO/FIFO)</h3>
          <Button variant="outline" size="sm" onClick={() => setView("issue-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">
          Items are issued using FEFO (First Expiry, First Out) by default. Enable manual override to select a specific batch.
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">Issue Type *</Label>
            <Select value={issueForm.issueType} onValueChange={v => setIssueForm({ ...issueForm, issueType: v as any, departmentId: "", patientId: "", patientName: "" })}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>{ISSUE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {issueForm.issueType === "department" && (
            <div>
              <Label className="text-xs">Department *</Label>
              <Select value={issueForm.departmentId} onValueChange={v => setIssueForm({ ...issueForm, departmentId: v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select department" /></SelectTrigger>
                <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {issueForm.issueType === "patient" && (
            <div className="relative">
              <Label className="text-xs">Patient *</Label>
              {issueForm.patientId ? (
                <div className="mt-1 flex items-center gap-2 border rounded-md px-3 py-2 text-sm bg-muted/30">
                  <span className="flex-1">{issueForm.patientName}</span>
                  <Button variant="ghost" size="sm" className="h-5 w-5 p-0" onClick={() => setIssueForm({ ...issueForm, patientId: "", patientName: "" })}><X className="h-3 w-3" /></Button>
                </div>
              ) : (
                <>
                  <Input value={patientSearch} onChange={e => searchPatients(e.target.value)} placeholder="Search by name or MRN..." className="mt-1" />
                  {patientResults.length > 0 && (
                    <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                      {patientResults.map((p: any) => (
                        <div key={p.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setIssueForm({ ...issueForm, patientId: String(p.id), patientName: p.fullName }); setPatientResults([]); setPatientSearch(""); }}>
                          <span className="font-mono text-muted-foreground mr-2">{p.mrn}</span>
                          <span className="flex-1">{p.fullName}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
          {issueForm.issueType === "counter_sale" && (
            <div>
              <Label className="text-xs">Sale/Receipt ID</Label>
              <Input value={issueForm.saleId} onChange={e => setIssueForm({ ...issueForm, saleId: e.target.value })} className="mt-1" placeholder="Optional" />
            </div>
          )}
          <div>
            <Label className="text-xs">Issued By *</Label>
            <Input value={issueForm.issuedBy} onChange={e => setIssueForm({ ...issueForm, issuedBy: e.target.value })} className="mt-1" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Issue Date *</Label>
            <Input type="date" value={issueForm.issueDate} onChange={e => setIssueForm({ ...issueForm, issueDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Remarks</Label>
            <Input value={issueForm.remarks} onChange={e => setIssueForm({ ...issueForm, remarks: e.target.value })} className="mt-1" placeholder="Optional" />
          </div>
        </div>
        <div className="border rounded-lg p-3">
          <div className="flex items-center gap-3 mb-1">
            <input type="checkbox" id="manual-override" checked={issueForm.manualOverride} onChange={e => setIssueForm({ ...issueForm, manualOverride: e.target.checked, overrideReason: "" })} className="rounded" />
            <Label htmlFor="manual-override" className="text-xs cursor-pointer">Manual Batch Override (bypass FEFO)</Label>
          </div>
          {issueForm.manualOverride && (
            <div className="mt-2">
              <Label className="text-xs">Override Reason *</Label>
              <Input value={issueForm.overrideReason} onChange={e => setIssueForm({ ...issueForm, overrideReason: e.target.value })} className="mt-1" placeholder="Reason for overriding FEFO selection" />
            </div>
          )}
        </div>
        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Items to Issue</h4>
          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={issueSearch} onChange={e => setIssueSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { setIssueItems([...issueItems, { itemId: match.id, itemName: match.name, qty: 1, batchNo: "" }]); }
                else { setIssueSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {issueSearch && filteredIssueItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredIssueItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setIssueItems([...issueItems, { itemId: it.id, itemName: it.name, qty: 1, batchNo: "" }]); setIssueSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {issueItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Item</th>
                  {issueForm.manualOverride && <th className="p-2.5">Batch No.</th>}
                  <th className="p-2.5 text-right">Issue Qty</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {issueItems.map((it, idx) => (
                    <tr key={idx} className="border-b last:border-0">
                      <td className="p-2.5 font-medium">{it.itemName}</td>
                      {issueForm.manualOverride && (
                        <td className="p-2.5">
                          <Input value={it.batchNo} onChange={e => { const items = [...issueItems]; items[idx].batchNo = e.target.value; setIssueItems(items); }} className="w-32 h-7 text-xs" placeholder="Batch #" />
                        </td>
                      )}
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.qty} min={1} onChange={e => { const items = [...issueItems]; items[idx].qty = Math.max(1, parseInt(e.target.value) || 1); setIssueItems(items); }} className="w-20 h-7 text-xs text-right ml-auto" />
                      </td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setIssueItems(issueItems.filter((_, i) => i !== idx))}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => setView("issue-list")}>Cancel</Button>
          <Button onClick={() => {
            if (!issueForm.issuedBy || issueItems.length === 0) return;
            if (issueForm.issueType === "department" && !issueForm.departmentId) return;
            if (issueForm.issueType === "patient" && !issueForm.patientId) return;
            if (issueForm.manualOverride && !issueForm.overrideReason) return;
            issueMutation.mutate({
              issueType: issueForm.issueType,
              departmentId: issueForm.departmentId ? parseInt(issueForm.departmentId) : undefined,
              patientId: issueForm.patientId ? parseInt(issueForm.patientId) : undefined,
              saleId: issueForm.saleId || undefined,
              branchId: branchFilter ? parseInt(branchFilter) : undefined,
              issuedBy: issueForm.issuedBy,
              issueDate: issueForm.issueDate,
              remarks: issueForm.remarks || undefined,
              manualOverride: issueForm.manualOverride || undefined,
              overrideReason: issueForm.manualOverride ? issueForm.overrideReason : undefined,
              items: issueItems.map(it => ({ itemId: it.itemId, qty: it.qty, ...(issueForm.manualOverride && it.batchNo ? { batchNo: it.batchNo } : {}) })),
            });
          }} disabled={!issueForm.issuedBy || issueItems.length === 0 || issueMutation.isPending}>
            {issueMutation.isPending ? "Issuing..." : "Issue Stock (FEFO)"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "return-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">Department Returns</h3>
            <span className="text-xs text-muted-foreground">({deptReturns.length} records)</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("balance")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
            <Button size="sm" className="h-8 text-xs" onClick={() => { setReturnForm({ departmentId: "", returnedBy: "", receivedBy: "", returnDate: new Date().toISOString().split("T")[0], remarks: "", issueNoteId: "" }); setReturnItems([]); setView("return-create"); }}><Plus className="h-3.5 w-3.5 mr-1" />New Return</Button>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">Return #</th><th className="p-2.5">Date</th><th className="p-2.5">Department</th><th className="p-2.5">Against Issue</th><th className="p-2.5">Branch</th><th className="p-2.5 text-right">Items</th><th className="p-2.5">Status</th>
            </tr></thead>
            <tbody>
              {deptReturns.length === 0 ? <tr><td colSpan={7} className="p-6 text-center text-muted-foreground text-sm">No returns found</td></tr> :
                deptReturns.map((ret: any) => (
                  <tr key={ret.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => { setReturnDetailView(ret); setView("return-detail"); }}>
                    <td className="p-2.5 font-mono text-xs font-medium">{ret.returnNumber}</td>
                    <td className="p-2.5 text-xs">{ret.returnDate ? new Date(ret.returnDate).toLocaleDateString() : "--"}</td>
                    <td className="p-2.5 text-xs">{ret.departmentName || "--"}</td>
                    <td className="p-2.5 text-xs font-mono">{ret.issueNumber || "--"}</td>
                    <td className="p-2.5 text-xs">{ret.branchName || "--"}</td>
                    <td className="p-2.5 text-right text-xs">{(ret.items || []).length}</td>
                    <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${ret.status === "approved" ? "bg-green-100 text-green-800" : ret.status === "rejected" ? "bg-red-100 text-red-800" : "bg-yellow-100 text-yellow-800"}`}>{ret.status}</span></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "return-detail" && returnDetailView) {
    const ret = returnDetailView;
    const items = (ret.items || []) as any[];
    const goodItems = items.filter((it: any) => it.condition === "good");
    const damagedItems = items.filter((it: any) => it.condition !== "good");
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Return: {ret.returnNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => setView("return-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-xs">
          <div><span className="text-muted-foreground">Date</span><p className="font-medium mt-0.5">{ret.returnDate ? new Date(ret.returnDate).toLocaleDateString() : "--"}</p></div>
          <div><span className="text-muted-foreground">Department</span><p className="font-medium mt-0.5">{ret.departmentName || "--"}</p></div>
          <div><span className="text-muted-foreground">Against Issue</span><p className="font-medium mt-0.5 font-mono">{ret.issueNumber || "Standalone"}</p></div>
          <div><span className="text-muted-foreground">Branch</span><p className="font-medium mt-0.5">{ret.branchName || "--"}</p></div>
          <div><span className="text-muted-foreground">Returned By</span><p className="font-medium mt-0.5">{ret.returnedBy}</p></div>
          <div><span className="text-muted-foreground">Received By</span><p className="font-medium mt-0.5">{ret.receivedBy || "--"}</p></div>
          <div><span className="text-muted-foreground">Status</span><p className="font-medium mt-0.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${ret.status === "approved" ? "bg-green-100 text-green-800" : ret.status === "rejected" ? "bg-red-100 text-red-800" : "bg-yellow-100 text-yellow-800"}`}>{ret.status}</span></p></div>
          {ret.approvedBy && <div><span className="text-muted-foreground">Approved By</span><p className="font-medium mt-0.5">{ret.approvedBy}</p></div>}
        </div>
        {ret.remarks && <div className="bg-muted/20 rounded-lg p-3 text-xs"><span className="text-muted-foreground">Remarks:</span> {ret.remarks}</div>}
        {damagedItems.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
            {damagedItems.length} item(s) returned as damaged/expired -- these will not be credited back to stock.
          </div>
        )}
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5 text-right">Issued</th><th className="p-2.5 text-right">Returned</th><th className="p-2.5">Condition</th>
            </tr></thead>
            <tbody>
              {items.map((it: any, idx: number) => (
                <tr key={idx} className="border-b last:border-0">
                  <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                  <td className="p-2.5 font-medium">{it.itemName || `Item #${it.itemId}`}</td>
                  <td className="p-2.5 text-xs font-mono">{it.batchNo || "--"}</td>
                  <td className="p-2.5 text-right text-xs">{it.issuedQty || "--"}</td>
                  <td className="p-2.5 text-right font-medium">{it.returnQty}</td>
                  <td className="p-2.5"><span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${it.condition === "good" ? "bg-green-100 text-green-800" : it.condition === "damaged" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}`}>{it.condition}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ret.status === "pending" && (
          <div className="flex justify-end gap-2 pt-2 border-t">
            <Button variant="outline" className="text-red-600 border-red-200 hover:bg-red-50" onClick={() => {
              const reason = prompt("Rejection reason (optional):");
              returnRejectMutation.mutate({ id: ret.id, approvedBy: "admin", remarks: reason || undefined });
            }} disabled={returnRejectMutation.isPending}><XCircle className="h-3.5 w-3.5 mr-1" />Reject</Button>
            <Button onClick={() => {
              const receivedBy = prompt("Received by (store keeper name):");
              if (!receivedBy) return;
              returnApproveMutation.mutate({ id: ret.id, approvedBy: "admin", receivedBy });
            }} disabled={returnApproveMutation.isPending}><CheckCircle className="h-3.5 w-3.5 mr-1" />{returnApproveMutation.isPending ? "Approving..." : "Approve & Credit Stock"}</Button>
          </div>
        )}
      </div>
    );
  }

  if (view === "return-create") {
    const deptIssues = issues.filter((iss: any) => iss.issueType === "department" && iss.departmentId);
    const filteredDeptIssues = returnIssueSearch ? deptIssues.filter((iss: any) =>
      iss.issueNumber?.toLowerCase().includes(returnIssueSearch.toLowerCase()) ||
      iss.departmentName?.toLowerCase().includes(returnIssueSearch.toLowerCase())
    ).slice(0, 8) : [];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Return Stock to Store</h3>
          <Button variant="outline" size="sm" onClick={() => setView("return-list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">
          Return unused items from a department back to the store. You can link to an existing issue note for partial return tracking, or create a standalone return. Only items in "good" condition are credited back to stock.
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div className="relative">
            <Label className="text-xs">Against Issue Note (optional)</Label>
            {returnForm.issueNoteId ? (
              <div className="mt-1 flex items-center gap-2 border rounded-md px-3 py-2 text-sm bg-muted/30">
                <span className="flex-1 font-mono text-xs">{deptIssues.find((i: any) => String(i.id) === returnForm.issueNoteId)?.issueNumber || returnForm.issueNoteId}</span>
                <Button variant="ghost" size="sm" className="h-5 w-5 p-0" onClick={() => { setReturnForm({ ...returnForm, issueNoteId: "", departmentId: "" }); setReturnItems([]); }}><X className="h-3 w-3" /></Button>
              </div>
            ) : (
              <>
                <Input value={returnIssueSearch} onChange={e => setReturnIssueSearch(e.target.value)} placeholder="Search by issue # or dept..." className="mt-1" />
                {filteredDeptIssues.length > 0 && (
                  <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {filteredDeptIssues.map((iss: any) => (
                      <div key={iss.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => {
                        setReturnForm({ ...returnForm, issueNoteId: String(iss.id), departmentId: String(iss.departmentId || "") });
                        setReturnIssueSearch("");
                        loadReturnableItems(String(iss.id));
                      }}>
                        <span className="font-mono text-muted-foreground mr-2">{iss.issueNumber}</span>
                        <span className="flex-1">{iss.departmentName || "--"}</span>
                        <span className="text-muted-foreground ml-2">{iss.issueDate ? new Date(iss.issueDate).toLocaleDateString() : ""}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div>
            <Label className="text-xs">Department *</Label>
            <Select value={returnForm.departmentId} onValueChange={v => setReturnForm({ ...returnForm, departmentId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select department" /></SelectTrigger>
              <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Return Date *</Label>
            <Input type="date" value={returnForm.returnDate} onChange={e => setReturnForm({ ...returnForm, returnDate: e.target.value })} className="mt-1" />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">Returned By *</Label>
            <Input value={returnForm.returnedBy} onChange={e => setReturnForm({ ...returnForm, returnedBy: e.target.value })} className="mt-1" placeholder="Ward nurse / dept staff" />
          </div>
          <div>
            <Label className="text-xs">Received By</Label>
            <Input value={returnForm.receivedBy} onChange={e => setReturnForm({ ...returnForm, receivedBy: e.target.value })} className="mt-1" placeholder="Store keeper (optional)" />
          </div>
          <div>
            <Label className="text-xs">Remarks</Label>
            <Input value={returnForm.remarks} onChange={e => setReturnForm({ ...returnForm, remarks: e.target.value })} className="mt-1" placeholder="Optional" />
          </div>
        </div>
        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Items to Return</h4>
          {!returnForm.issueNoteId && (
            <div className="relative mb-3">
              <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={returnItemSearch} onChange={e => setReturnItemSearch(e.target.value)} placeholder="Search items to add manually..." className="pl-9 h-9 text-sm" />
              {returnItemSearch && (allItems || []).filter((it: any) =>
                (it.name?.toLowerCase().includes(returnItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(returnItemSearch.toLowerCase())) &&
                !returnItems.find(ri => ri.itemId === it.id)
              ).slice(0, 8).length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                  {(allItems || []).filter((it: any) =>
                    (it.name?.toLowerCase().includes(returnItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(returnItemSearch.toLowerCase())) &&
                    !returnItems.find(ri => ri.itemId === it.id)
                  ).slice(0, 8).map((it: any) => (
                    <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => {
                      setReturnItems([...returnItems, { itemId: it.id, itemName: it.name, issuedQty: 0, returnQty: 1, batchNo: "", expiryDate: "", unitCost: "0", condition: "good" }]);
                      setReturnItemSearch("");
                    }}>
                      <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                      <span className="flex-1">{it.name}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {returnItems.length > 0 ? (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Item</th><th className="p-2.5">Batch</th>
                  {returnForm.issueNoteId && <th className="p-2.5 text-right">Issued</th>}
                  <th className="p-2.5 text-right">Return Qty</th><th className="p-2.5">Condition</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {returnItems.map((it, idx) => (
                    <tr key={idx} className="border-b last:border-0">
                      <td className="p-2.5 font-medium text-xs">{it.itemName}</td>
                      <td className="p-2.5 text-xs font-mono">{it.batchNo || "--"}</td>
                      {returnForm.issueNoteId && <td className="p-2.5 text-right text-xs">{it.issuedQty}</td>}
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.returnQty} min={1} max={it.issuedQty || undefined} onChange={e => { const items = [...returnItems]; items[idx].returnQty = Math.max(1, parseInt(e.target.value) || 1); setReturnItems(items); }} className="w-20 h-7 text-xs text-right ml-auto" />
                      </td>
                      <td className="p-2.5">
                        <Select value={it.condition} onValueChange={v => { const items = [...returnItems]; items[idx].condition = v; setReturnItems(items); }}>
                          <SelectTrigger className="h-7 text-xs w-28"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="good">Good</SelectItem>
                            <SelectItem value="damaged">Damaged</SelectItem>
                            <SelectItem value="expired">Expired</SelectItem>
                          </SelectContent>
                        </Select>
                      </td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setReturnItems(returnItems.filter((_, i) => i !== idx))}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-center text-sm text-muted-foreground py-6 border rounded-lg">
              {returnForm.issueNoteId ? "No returnable items found for this issue note" : "Search and add items to return"}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => setView("return-list")}>Cancel</Button>
          <Button onClick={() => {
            if (!returnForm.departmentId || !returnForm.returnedBy || returnItems.length === 0) return;
            returnMutation.mutate({
              departmentId: parseInt(returnForm.departmentId),
              branchId: branchFilter ? parseInt(branchFilter) : undefined,
              issueNoteId: returnForm.issueNoteId ? parseInt(returnForm.issueNoteId) : undefined,
              returnDate: returnForm.returnDate,
              returnedBy: returnForm.returnedBy,
              receivedBy: returnForm.receivedBy || undefined,
              remarks: returnForm.remarks || undefined,
              items: returnItems.map(it => ({
                itemId: it.itemId, returnQty: it.returnQty, issuedQty: it.issuedQty,
                batchNo: it.batchNo || undefined, expiryDate: it.expiryDate || undefined,
                unitCost: it.unitCost || undefined, condition: it.condition,
              })),
            });
          }} disabled={!returnForm.departmentId || !returnForm.returnedBy || returnItems.length === 0 || returnMutation.isPending}>
            {returnMutation.isPending ? "Submitting..." : "Submit Return"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "adjust-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold">Adjustment History</h3>
            <span className="text-xs text-muted-foreground">({adjustments.length} records)</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("balance")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
            <Button size="sm" className="h-8 text-xs" onClick={() => setView("adjust")}><Plus className="h-3.5 w-3.5 mr-1" />New Adjustment</Button>
          </div>
        </div>

        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Adj #</th><th className="p-3">Item</th><th className="p-3">Type</th>
              <th className="p-3 text-right">Qty</th><th className="p-3">Reason</th><th className="p-3">Adjusted By</th>
              <th className="p-3">Authorized By</th><th className="p-3">Status</th><th className="p-3">Actions</th>
            </tr></thead>
            <tbody>
              {adjustments.length === 0 && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No adjustments recorded yet</td></tr>}
              {adjustments.map((a: any) => (
                <tr key={a.id} className="border-b last:border-0 hover:bg-muted/30 cursor-pointer" onClick={() => { setAdjDetailView(a); setView("adjust-detail"); }}>
                  <td className="p-3 font-mono text-xs">{a.adjustmentNumber}</td>
                  <td className="p-3 text-xs">{a.itemName}</td>
                  <td className="p-3">
                    <span className={`text-xs px-1.5 py-0.5 rounded ${a.adjustmentType === "positive" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                      {a.adjustmentType === "positive" ? "Positive" : "Negative"}
                    </span>
                  </td>
                  <td className="p-3 text-right font-mono font-medium">{a.adjustmentType === "positive" ? "+" : "-"}{a.adjustmentQty}</td>
                  <td className="p-3 text-xs">{a.reasonCode.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}</td>
                  <td className="p-3 text-xs">{a.adjustedBy}</td>
                  <td className="p-3 text-xs">{a.authorizedBy}</td>
                  <td className="p-3"><StatusBadge status={a.status} /></td>
                  <td className="p-3" onClick={e => e.stopPropagation()}>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => { setAdjDetailView(a); setView("adjust-detail"); }}><Eye className="h-3 w-3" /></Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (view === "adjust-detail" && adjDetailView) {
    const a = adjDetailView;
    const reasonLabel = a.reasonCode.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase());
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Adjustment: {a.adjustmentNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("adjust-list"); setAdjDetailView(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Item</span><span className="font-medium">{a.itemName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Item Code</span><span className="font-mono text-xs">{a.itemCode}</span></div>
          <div><span className="text-xs text-muted-foreground block">Type</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${a.adjustmentType === "positive" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
              {a.adjustmentType === "positive" ? "Positive (+)" : "Negative (-)"}
            </span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={a.status} /></div>

          <div><span className="text-xs text-muted-foreground block">Adjustment Qty</span>
            <span className={`font-semibold ${a.adjustmentType === "positive" ? "text-green-600" : "text-red-600"}`}>{a.adjustmentType === "positive" ? "+" : "-"}{a.adjustmentQty}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Opening Qty</span>{a.openingQty}</div>
          <div><span className="text-xs text-muted-foreground block">Closing Qty</span><span className="font-medium">{a.closingQty}</span></div>
          <div><span className="text-xs text-muted-foreground block">Batch</span>{a.batchNo || "-"}</div>

          <div><span className="text-xs text-muted-foreground block">Reason Code</span><span className="font-medium">{reasonLabel}</span></div>
          {a.reasonDetail && <div className="col-span-3"><span className="text-xs text-muted-foreground block">Reason Details</span>{a.reasonDetail}</div>}
          <div><span className="text-xs text-muted-foreground block">Branch</span>{a.branchName || "All / Unassigned"}</div>
          <div><span className="text-xs text-muted-foreground block">Date</span>{a.adjustmentDate}</div>
          <div><span className="text-xs text-muted-foreground block">Adjusted By</span>{a.adjustedBy}</div>
          <div><span className="text-xs text-muted-foreground block">Authorized By</span><span className="font-medium">{a.authorizedBy}</span></div>

          {a.approvedBy && <div><span className="text-xs text-muted-foreground block">{a.status === "rejected" ? "Rejected By" : "Approved By"}</span>{a.approvedBy}</div>}
          {a.approvedAt && <div><span className="text-xs text-muted-foreground block">{a.status === "rejected" ? "Rejected At" : "Approved At"}</span>{new Date(a.approvedAt).toLocaleString()}</div>}
          {a.rejectionReason && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Rejection Reason</span><span className="text-red-600">{a.rejectionReason}</span></div>}
        </div>

        {a.status === "pending" && (
          <div className="flex justify-end gap-2 border-t pt-4">
            <Button variant="outline" className="text-red-600 border-red-200" onClick={() => {
              const reason = prompt("Rejection reason:");
              if (reason) adjActionMutation.mutate({ id: a.id, action: "reject", payload: { rejectedBy: "Admin", reason } });
            }} disabled={adjActionMutation.isPending}><XCircle className="h-3.5 w-3.5 mr-1" />Reject</Button>
            <Button onClick={() => adjActionMutation.mutate({ id: a.id, action: "approve", payload: { approvedBy: "Admin" } })} disabled={adjActionMutation.isPending}>
              <CheckCircle className="h-3.5 w-3.5 mr-1" />{adjActionMutation.isPending ? "Processing..." : "Approve & Apply"}
            </Button>
          </div>
        )}

        {a.status === "approved" && (
          <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-xs text-green-800">
            This adjustment has been approved and applied to the stock ledger. Opening: {a.openingQty}, Closing: {a.closingQty}.
          </div>
        )}
      </div>
    );
  }

  if (view === "adjust") {
    const activeReasons = adjustForm.adjustmentType === "positive" ? POSITIVE_REASONS : NEGATIVE_REASONS;
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Stock Adjustment</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("adjust-list"); resetAdjustForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="flex gap-2 mb-2">
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${adjustForm.adjustmentType === "positive" ? "bg-green-600 text-white border-green-600" : "hover:bg-muted border-border"}`}
            onClick={() => setAdjustForm({ ...adjustForm, adjustmentType: "positive", reasonCode: "" })}>Positive Adjustment (+)</button>
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${adjustForm.adjustmentType === "negative" ? "bg-red-600 text-white border-red-600" : "hover:bg-muted border-border"}`}
            onClick={() => setAdjustForm({ ...adjustForm, adjustmentType: "negative", reasonCode: "" })}>Negative Adjustment (-)</button>
        </div>

        {adjustForm.adjustmentType === "positive" ? (
          <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-xs text-green-800">
            Positive adjustments add stock: found stock, customer/patient returns, count corrections (upward). Requires authorization and approval before stock is updated.
          </div>
        ) : (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
            Negative adjustments reduce stock: breakage, damage, expiry write-off, theft/loss. Requires authorization and approval before stock is updated.
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Item *</Label>
            <Select value={adjustForm.itemId} onValueChange={v => setAdjustForm({ ...adjustForm, itemId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select item" /></SelectTrigger>
              <SelectContent>{allItems.map((it: any) => <SelectItem key={it.id} value={String(it.id)}>{it.itemCode} - {it.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Batch No (optional)</Label>
            <Input value={adjustForm.batchNo} onChange={e => setAdjustForm({ ...adjustForm, batchNo: e.target.value })} className="mt-1" placeholder="Leave blank for unbatched" />
          </div>
          <div>
            <Label className="text-xs">Quantity * (always positive)</Label>
            <Input type="number" min={1} value={adjustForm.adjustmentQty} onChange={e => setAdjustForm({ ...adjustForm, adjustmentQty: e.target.value })} className="mt-1" placeholder="Enter quantity" />
          </div>
          <div>
            <Label className="text-xs">Reason Code *</Label>
            <Select value={adjustForm.reasonCode} onValueChange={v => setAdjustForm({ ...adjustForm, reasonCode: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select reason" /></SelectTrigger>
              <SelectContent>{activeReasons.map(r => <SelectItem key={r.code} value={r.code}>{r.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="col-span-2">
            <Label className="text-xs">Reason Detail (optional)</Label>
            <Textarea value={adjustForm.reasonDetail} onChange={e => setAdjustForm({ ...adjustForm, reasonDetail: e.target.value })} className="mt-1" rows={2} placeholder="Additional details about this adjustment" />
          </div>
          <div>
            <Label className="text-xs">Adjusted By *</Label>
            <Input value={adjustForm.adjustedBy} onChange={e => setAdjustForm({ ...adjustForm, adjustedBy: e.target.value })} className="mt-1" placeholder="Person making the adjustment" />
          </div>
          <div>
            <Label className="text-xs">Authorized By * (supervisor/manager)</Label>
            <Input value={adjustForm.authorizedBy} onChange={e => setAdjustForm({ ...adjustForm, authorizedBy: e.target.value })} className="mt-1" placeholder="Authorizing supervisor" />
          </div>
          <div>
            <Label className="text-xs">Date *</Label>
            <Input type="date" value={adjustForm.adjustmentDate} onChange={e => setAdjustForm({ ...adjustForm, adjustmentDate: e.target.value })} className="mt-1" />
          </div>
        </div>

        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
          Adjustments require approval before stock is updated. After submission, the adjustment will appear as "Pending" and must be approved to take effect.
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("adjust-list"); resetAdjustForm(); }}>Cancel</Button>
          <Button onClick={() => {
            if (!adjustForm.itemId || !adjustForm.adjustmentQty || !adjustForm.reasonCode || !adjustForm.adjustedBy || !adjustForm.authorizedBy) return;
            adjustMutation.mutate({
              itemId: parseInt(adjustForm.itemId),
              branchId: branchFilter ? parseInt(branchFilter) : undefined,
              batchNo: adjustForm.batchNo || undefined,
              adjustmentType: adjustForm.adjustmentType,
              adjustmentQty: parseInt(adjustForm.adjustmentQty),
              reasonCode: adjustForm.reasonCode,
              reasonDetail: adjustForm.reasonDetail || undefined,
              adjustedBy: adjustForm.adjustedBy,
              authorizedBy: adjustForm.authorizedBy,
              adjustmentDate: adjustForm.adjustmentDate,
            });
          }} disabled={!adjustForm.itemId || !adjustForm.adjustmentQty || !adjustForm.reasonCode || !adjustForm.adjustedBy || !adjustForm.authorizedBy || adjustMutation.isPending}>
            {adjustMutation.isPending ? "Submitting..." : "Submit for Approval"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "item-detail" && itemDetail) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Item Stock Detail: {itemDetail.item?.name}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("balance"); setSelectedItemId(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
        <div className="grid grid-cols-4 gap-4">
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">Total Quantity</div>
            <div className="text-xl font-bold mt-1">{itemDetail.totalQty}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">WAC (Weighted Avg Cost)</div>
            <div className="text-xl font-bold mt-1">Rs {parseFloat(itemDetail.wac || "0").toFixed(2)}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">Total Stock Value</div>
            <div className="text-xl font-bold mt-1">Rs {parseFloat(itemDetail.totalValue || "0").toLocaleString()}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-4">
            <div className="text-xs text-muted-foreground">Active Batches</div>
            <div className="text-xl font-bold mt-1">{itemDetail.batches?.length || 0}</div>
          </div>
        </div>
        <div>
          <h4 className="text-sm font-semibold mb-2">Batches / Stock Breakdown</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Batch</th><th className="p-2.5">Branch</th><th className="p-2.5">Expiry</th>
                <th className="p-2.5 text-right">Qty</th><th className="p-2.5 text-right">Unit Cost</th>
                <th className="p-2.5 text-right">Value</th><th className="p-2.5">Status</th>
              </tr></thead>
              <tbody>
                {(itemDetail.batches || []).map((b: any) => {
                  const today = new Date(); today.setHours(0,0,0,0);
                  const expiryMs = b.expiryDate ? new Date(b.expiryDate + "T00:00:00").getTime() : null;
                  const daysToExpiry = expiryMs ? Math.ceil((expiryMs - today.getTime()) / 86400000) : null;
                  const isExpired = daysToExpiry !== null && daysToExpiry < 0;
                  const isExpiring30 = daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry <= 30;
                  const isExpiring60 = daysToExpiry !== null && daysToExpiry > 30 && daysToExpiry <= 60;
                  const isExpiring90 = daysToExpiry !== null && daysToExpiry > 60 && daysToExpiry <= 90;
                  const isShortExpiry = isExpired || isExpiring30;
                  return (
                    <tr key={b.id} className={`border-b last:border-0 ${isExpired ? "bg-red-100/70" : isExpiring30 ? "bg-red-50/60" : isExpiring60 ? "bg-orange-50/50" : isExpiring90 ? "bg-amber-50/40" : "hover:bg-muted/30"}`}>
                      <td className={`p-2.5 font-mono text-xs ${isShortExpiry ? "text-red-700" : ""}`}>{b.batchNo || "Unbatched"}</td>
                      <td className="p-2.5 text-xs">{b.branchName || "-"}</td>
                      <td className={`p-2.5 text-xs ${isExpired ? "text-red-700 font-bold" : isExpiring30 ? "text-red-600 font-semibold" : isExpiring60 ? "text-orange-600" : ""}`}>
                        {b.expiryDate || "N/A"}
                        {daysToExpiry !== null && daysToExpiry <= 90 && (
                          <span className={`ml-1 text-[10px] ${isExpired ? "text-red-700" : isExpiring30 ? "text-red-600" : isExpiring60 ? "text-orange-600" : "text-amber-600"}`}>
                            ({isExpired ? "EXPIRED" : `${daysToExpiry}d`})
                          </span>
                        )}
                      </td>
                      <td className="p-2.5 text-right font-medium">{b.currentQty}</td>
                      <td className="p-2.5 text-right">Rs {parseFloat(b.unitCost || "0").toFixed(2)}</td>
                      <td className="p-2.5 text-right">Rs {(b.currentQty * parseFloat(b.unitCost || "0")).toFixed(2)}</td>
                      <td className="p-2.5">
                        <div className="flex flex-wrap gap-1">
                          {isExpired && <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded font-bold">EXPIRED</span>}
                          {isExpiring30 && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-semibold">Expiring Soon</span>}
                          {isExpiring60 && <span className="text-[10px] bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">60d Expiry</span>}
                          {isExpiring90 && <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">90d Expiry</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <div className="text-xs text-muted-foreground">Valuation: Weighted Average Cost (WAC) -- GST compliant</div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {summary && (
        <div className="grid grid-cols-6 gap-3">
          <div className="bg-muted/30 rounded-lg p-3">
            <div className="text-xs text-muted-foreground">Unique Items</div>
            <div className="text-lg font-bold">{summary.total_items}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-3">
            <div className="text-xs text-muted-foreground">Total Qty</div>
            <div className="text-lg font-bold">{summary.total_qty?.toLocaleString()}</div>
          </div>
          <div className="bg-muted/30 rounded-lg p-3">
            <div className="text-xs text-muted-foreground">Stock Value</div>
            <div className="text-lg font-bold">Rs {parseFloat(summary.total_value || "0").toLocaleString()}</div>
          </div>
          <div className="bg-amber-50 rounded-lg p-3">
            <div className="text-xs text-amber-600">Low Stock</div>
            <div className="text-lg font-bold text-amber-700">{summary.low_stock_items}</div>
          </div>
          <div className="bg-orange-50 rounded-lg p-3">
            <div className="text-xs text-orange-600">Expiring (90d)</div>
            <div className="text-lg font-bold text-orange-700">{summary.expiring_batches}</div>
          </div>
          <div className="bg-red-50 rounded-lg p-3">
            <div className="text-xs text-red-600">Expired</div>
            <div className="text-lg font-bold text-red-700">{summary.expired_batches}</div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex border rounded-lg overflow-hidden">
          <button className={`px-3 py-1.5 text-xs font-medium ${view === "balance" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setView("balance")}>Current Stock</button>
          <button className={`px-3 py-1.5 text-xs font-medium ${view === "ledger" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setView("ledger")}>Transaction Ledger</button>
        </div>
        <Select value={branchFilter || "all"} onValueChange={v => setBranchFilter(v === "all" ? "" : v)}>
          <SelectTrigger className="h-8 w-40 text-xs"><SelectValue placeholder="All Branches" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Branches</SelectItem>
            {branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {view === "balance" && (
          <>
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search stock..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9 h-8 text-xs" />
            </div>
            <BarcodeScanner onScan={(code) => setSearch(code)} buttonSize="sm" buttonVariant="outline" label="Scan" buttonClassName="h-8 text-xs" />
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={lowOnly} onChange={e => setLowOnly(e.target.checked)} />Low Stock</label>
            <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={expiringOnly} onChange={e => setExpiringOnly(e.target.checked)} />Expiring</label>
          </>
        )}
        {view === "ledger" && (
          <>
            <Select value={ledgerTxnType} onValueChange={setLedgerTxnType}>
              <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="GRN">GRN</SelectItem>
                <SelectItem value="issue">Issue</SelectItem>
                <SelectItem value="transfer">Transfer</SelectItem>
                <SelectItem value="adjustment">Adjustment</SelectItem>
                <SelectItem value="return">Return</SelectItem>
                <SelectItem value="disposal">Disposal</SelectItem>
              </SelectContent>
            </Select>
            <Input type="date" value={ledgerFrom} onChange={e => setLedgerFrom(e.target.value)} className="h-8 w-36 text-xs" placeholder="From" />
            <Input type="date" value={ledgerTo} onChange={e => setLedgerTo(e.target.value)} className="h-8 w-36 text-xs" placeholder="To" />
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setView("return-list")}>
            <Upload className="h-3.5 w-3.5 mr-1" />Returns
          </Button>
          <Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setView("adjust-list")}>
            <ArrowLeftRight className="h-3.5 w-3.5 mr-1" />Adjustments
          </Button>
          <Button size="sm" className="h-8 text-xs" onClick={() => setView("issue-list")}>
            <TrendingDown className="h-3.5 w-3.5 mr-1" />Issue Stock
          </Button>
        </div>
      </div>

      {view === "balance" ? (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Code</th><th className="p-3">Item</th><th className="p-3">Category</th>
              <th className="p-3">Branch</th><th className="p-3">Batch</th><th className="p-3">Expiry</th>
              <th className="p-3 text-right">Qty</th><th className="p-3 text-right">WAC</th>
              <th className="p-3 text-right">Value</th><th className="p-3">Status</th>
            </tr></thead>
            <tbody>
              {stock.map((s: any) => {
                const isLow = s.currentQty <= s.reorderLevel;
                const today = new Date(); today.setHours(0,0,0,0);
                const expiryMs = s.expiryDate ? new Date(s.expiryDate + "T00:00:00").getTime() : null;
                const daysToExpiry = expiryMs ? Math.ceil((expiryMs - today.getTime()) / 86400000) : null;
                const isExpired = daysToExpiry !== null && daysToExpiry < 0;
                const isExpiring30 = daysToExpiry !== null && daysToExpiry >= 0 && daysToExpiry <= 30;
                const isExpiring60 = daysToExpiry !== null && daysToExpiry > 30 && daysToExpiry <= 60;
                const isExpiring90 = daysToExpiry !== null && daysToExpiry > 60 && daysToExpiry <= 90;
                const isShortExpiry = isExpired || isExpiring30;
                return (
                  <tr key={s.id} className={`border-b last:border-0 cursor-pointer ${isExpired ? "bg-red-100/70" : isExpiring30 ? "bg-red-50/60" : isExpiring60 ? "bg-orange-50/50" : isExpiring90 ? "bg-amber-50/40" : isLow ? "bg-amber-50" : "hover:bg-muted/30"}`} onClick={() => openItemDetail(s.itemId)}>
                    <td className={`p-3 font-mono text-xs ${isShortExpiry ? "text-red-700" : ""}`}>{s.itemCode}</td>
                    <td className={`p-3 font-medium ${isShortExpiry ? "text-red-800" : ""}`}>{s.itemName}</td>
                    <td className="p-3 text-muted-foreground text-xs">{s.categoryName || "-"}</td>
                    <td className="p-3 text-xs">{s.branchName || "-"}</td>
                    <td className={`p-3 font-mono text-xs ${isShortExpiry ? "text-red-700" : ""}`}>{s.batchNo || "-"}</td>
                    <td className={`p-3 text-xs ${isExpired ? "text-red-700 font-bold" : isExpiring30 ? "text-red-600 font-semibold" : isExpiring60 ? "text-orange-600 font-medium" : ""}`}>
                      {s.expiryDate || "-"}
                      {daysToExpiry !== null && daysToExpiry <= 90 && (
                        <span className={`ml-1 text-[10px] ${isExpired ? "text-red-700" : isExpiring30 ? "text-red-600" : isExpiring60 ? "text-orange-600" : "text-amber-600"}`}>
                          ({isExpired ? "EXPIRED" : `${daysToExpiry}d`})
                        </span>
                      )}
                    </td>
                    <td className="p-3 text-right font-medium">{s.currentQty}</td>
                    <td className="p-3 text-right text-xs">Rs {parseFloat(s.unitCost || "0").toFixed(2)}</td>
                    <td className="p-3 text-right font-medium">Rs {(s.currentQty * parseFloat(s.unitCost || "0")).toLocaleString()}</td>
                    <td className="p-3">
                      <div className="flex flex-wrap gap-1">
                        {isExpired && <span className="text-[10px] bg-red-200 text-red-800 px-1.5 py-0.5 rounded font-bold">EXPIRED</span>}
                        {isExpiring30 && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-semibold">Expiring Soon</span>}
                        {isExpiring60 && <span className="text-[10px] bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded">60d Expiry</span>}
                        {isExpiring90 && <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">90d Expiry</span>}
                        {isLow && <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">Low Stock</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {stock.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">No stock data</td></tr>}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Date</th><th className="p-3">Item</th><th className="p-3">Branch</th>
              <th className="p-3">Batch</th><th className="p-3">Type</th>
              <th className="p-3 text-right">Opening</th><th className="p-3 text-right">In</th>
              <th className="p-3 text-right">Out</th><th className="p-3 text-right">Closing</th>
              <th className="p-3 text-right">Value</th><th className="p-3">Remarks</th>
            </tr></thead>
            <tbody>
              {ledger.map((l: any) => (
                <tr key={l.id} className="border-b last:border-0 hover:bg-muted/30">
                  <td className="p-3 text-xs">{l.transactionDate}</td>
                  <td className="p-3 font-medium text-xs">{l.itemName || `#${l.itemId}`}</td>
                  <td className="p-3 text-xs">{l.branchName || "-"}</td>
                  <td className="p-3 font-mono text-xs">{l.batchNo || "-"}</td>
                  <td className="p-3"><StatusBadge status={l.transactionType} /></td>
                  <td className="p-3 text-right text-xs text-muted-foreground">{l.openingQty ?? "-"}</td>
                  <td className="p-3 text-right text-green-600 font-medium">{l.quantityIn > 0 ? `+${l.quantityIn}` : "-"}</td>
                  <td className="p-3 text-right text-red-600 font-medium">{l.quantityOut > 0 ? `-${l.quantityOut}` : "-"}</td>
                  <td className="p-3 text-right font-medium">{l.closingQty ?? l.balanceQty}</td>
                  <td className="p-3 text-right text-xs">{l.totalValue ? `Rs ${parseFloat(l.totalValue).toLocaleString()}` : "-"}</td>
                  <td className="p-3 text-muted-foreground text-xs max-w-[200px] truncate">{l.remarks || "-"}</td>
                </tr>
              ))}
              {ledger.length === 0 && <tr><td colSpan={11} className="p-6 text-center text-muted-foreground">No transactions</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{view === "balance" ? stock.length : ledger.length} records -- Valuation: Weighted Average Cost (WAC)</p>
      </div>
    </div>
  );
}

// ────────── Transfers Tab ──────────


export default StockLedgerTab;
