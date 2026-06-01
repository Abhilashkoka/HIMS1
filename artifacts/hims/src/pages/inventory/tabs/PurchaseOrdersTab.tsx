import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { Plus, Search, IndianRupee, CheckCircle, XCircle, Eye, Download, ArrowLeft, FileCheck, X, AlertTriangle } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { API, useFetch, fmtCurrency, StatusBadge } from '../_shared';
function PurchaseOrdersTab() {
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: pos = [] } = useFetch<any[]>(["inv-pos", statusFilter], `/inventory/purchase-orders${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { user } = useAuth();
  const { data: vendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: approvedIndents = [] } = useFetch<any[]>(["inv-indents-approved"], "/inventory/indents?status=approved");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const { data: poItems = [] } = useFetch<any[]>(["inv-po-items", selectedId], selectedId ? `/inventory/purchase-orders/${selectedId}/items` : "");
  const { data: approvalAudit = [] } = useFetch<any[]>(["inv-po-approval-audit", selectedId], selectedId ? `/inventory/purchase-orders/${selectedId}/approval-audit` : "");
  const [view, setView] = useState<"list" | "create" | "detail" | "from-indent">("list");
  const [detailPo, setDetailPo] = useState<any>(null);
  const qc = useQueryClient();

  const GST_SLABS = ["0", "5", "12", "18", "28"];

  const [form, setForm] = useState({ vendorId: "", branchId: "", expectedDeliveryDate: "", remarks: "", createdBy: "" });
  const [poLineItems, setPoLineItems] = useState<any[]>([]);
  const [itemSearch, setItemSearch] = useState("");

  const [indentForm, setIndentForm] = useState({ indentId: "", vendorId: "", expectedDeliveryDate: "", gstRate: "18", remarks: "", createdBy: "" });

  const [approvalComments, setApprovalComments] = useState("");
  const [rejectedReason, setRejectedReason] = useState("");
  const [deliveryQtys, setDeliveryQtys] = useState<Record<number, number>>({});
  const [budgetGateResult, setBudgetGateResult] = useState<any>(null);

  const approveDeptId = view === "detail" && detailPo?.status === "draft" ? (detailPo?.departmentId ?? null) : null;
  const approveBranchId = view === "detail" && detailPo?.status === "draft" ? (detailPo?.branchId ?? null) : null;
  const { data: poBudgetUtil, isLoading: poBudgetLoading, isError: poBudgetError } = useQuery<any>({
    queryKey: ["inv-po-budget-util", approveDeptId, approveBranchId],
    queryFn: () => authFetch(`${API}/inventory/budget-utilization?departmentId=${approveDeptId}${approveBranchId ? `&branchId=${approveBranchId}` : ""}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    enabled: !!approveDeptId,
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/purchase-orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-pos"] }); setView("list"); resetForm(); },
  });

  const fromIndentMutation = useMutation({
    mutationFn: (data: { indentId: number; payload: any }) => authFetch(`${API}/inventory/purchase-orders/from-indent/${data.indentId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data.payload) }).then(r => { if (!r.ok) throw r.json(); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-pos"] }); qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); },
  });

  const patchMutation = useMutation({
    mutationFn: (payload: { id: number; data: any }) => authFetch(`${API}/inventory/purchase-orders/${payload.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload.data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: (data: any) => {
      if (data?.budgetGate === "blocked") { setBudgetGateResult(data); return; }
      if (data?.budgetGate === "warning" && data.requiresAck) { setBudgetGateResult(data); return; }
      qc.invalidateQueries({ queryKey: ["inv-pos"] }); qc.invalidateQueries({ queryKey: ["inv-po-approval-audit", selectedId] }); setDetailPo(null); setView("list"); setBudgetGateResult(null);
    },
  });

  const deliveryMutation = useMutation({
    mutationFn: (payload: { id: number; items: any[] }) => authFetch(`${API}/inventory/purchase-orders/${payload.id}/delivery`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: payload.items }) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-pos"] }); qc.invalidateQueries({ queryKey: ["inv-po-items", selectedId] }); },
  });

  const resetForm = () => {
    setForm({ vendorId: "", branchId: "", expectedDeliveryDate: "", remarks: "", createdBy: "" });
    setPoLineItems([]);
    setItemSearch("");
  };

  const addLineItem = async (item: any) => {
    if (poLineItems.find(i => i.itemId === item.id)) return;
    let unitRate = item.unitCost || "0";
    let gstRate = "18";
    let rateSource = "";
    try {
      const r = await authFetch(`${API}/inventory/rate-contracts/lookup/${item.id}`);
      const rates = await r.json();
      const vendorRate = form.vendorId ? rates.find((rc: any) => String(rc.vendor_id) === form.vendorId) : rates[0];
      if (vendorRate) { unitRate = String(vendorRate.contract_rate); gstRate = String(vendorRate.gst_rate || "18"); rateSource = vendorRate.contract_number; }
    } catch {}
    setPoLineItems([...poLineItems, {
      itemId: item.id, itemCode: item.itemCode, itemName: item.name,
      unitOfMeasure: item.unitOfMeasure, quantity: 1,
      unitRate, gstRate, rateSource,
    }]);
  };

  const removeLineItem = (itemId: number) => setPoLineItems(poLineItems.filter(i => i.itemId !== itemId));

  const updateLine = (itemId: number, field: string, value: any) => {
    setPoLineItems(poLineItems.map(i => i.itemId === itemId ? { ...i, [field]: value } : i));
  };

  const calcLine = (it: any) => {
    const lineTotal = it.quantity * parseFloat(it.unitRate || "0");
    const lineGst = lineTotal * parseFloat(it.gstRate || "18") / 100;
    return { lineTotal, lineGst, lineGrand: lineTotal + lineGst };
  };

  const totals = poLineItems.reduce((acc, it) => {
    const c = calcLine(it);
    return { sub: acc.sub + c.lineTotal, gst: acc.gst + c.lineGst, grand: acc.grand + c.lineGrand };
  }, { sub: 0, gst: 0, grand: 0 });

  const handleCreatePo = () => {
    if (!form.vendorId || poLineItems.length === 0) return;
    createMutation.mutate({
      vendorId: parseInt(form.vendorId),
      branchId: form.branchId ? parseInt(form.branchId) : undefined,
      orderDate: new Date().toISOString().split("T")[0],
      expectedDeliveryDate: form.expectedDeliveryDate || undefined,
      remarks: form.remarks || undefined,
      createdBy: form.createdBy || undefined,
      items: poLineItems.map(it => ({
        itemId: it.itemId, quantity: it.quantity,
        unitRate: String(it.unitRate), gstRate: String(it.gstRate),
      })),
    });
  };

  const handleFromIndent = () => {
    if (!indentForm.indentId || !indentForm.vendorId) return;
    fromIndentMutation.mutate({
      indentId: parseInt(indentForm.indentId),
      payload: {
        vendorId: parseInt(indentForm.vendorId),
        expectedDeliveryDate: indentForm.expectedDeliveryDate || undefined,
        gstRate: indentForm.gstRate,
        remarks: indentForm.remarks || undefined,
        createdBy: indentForm.createdBy || undefined,
      },
    });
  };

  const openDetail = (po: any) => {
    setDetailPo(po);
    setSelectedId(po.id);
    setApprovalComments("");
    setRejectedReason("");
    setDeliveryQtys({});
    setView("detail");
  };

  const handleApprove = (budgetOverride = false, budgetWarningAck = false) => {
    if (!detailPo) return;
    const data: any = {
      status: "approved",
      approvedBy: user?.fullName || "Admin",
      approvalComments: approvalComments || undefined,
      budgetOverride,
      budgetWarningAck,
    };
    if (budgetOverride) {
      data.budgetOverrideBy = user?.fullName || user?.username;
      data.budgetOverrideRole = user?.role;
    }
    patchMutation.mutate({ id: detailPo.id, data });
  };

  const handleReject = () => {
    if (!detailPo || !rejectedReason) return;
    patchMutation.mutate({ id: detailPo.id, data: { status: "rejected", rejectedReason } });
  };

  const handleUpdateDelivery = () => {
    if (!detailPo) return;
    const items = Object.entries(deliveryQtys).map(([id, qty]) => ({ id: parseInt(id), receivedQty: qty }));
    if (items.length === 0) return;
    deliveryMutation.mutate({ id: detailPo.id, items });
  };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !poLineItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Purchase Order</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Vendor *</Label>
            <Select value={form.vendorId} onValueChange={v => setForm({ ...form, vendorId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
              <SelectContent>{vendors.filter((v: any) => v.isActive).map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId} onValueChange={v => setForm({ ...form, branchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Expected Delivery Date</Label>
            <Input type="date" value={form.expectedDeliveryDate} onChange={e => setForm({ ...form, expectedDeliveryDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Created By</Label>
            <Input value={form.createdBy} onChange={e => setForm({ ...form, createdBy: e.target.value })} placeholder="Name" className="mt-1" />
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" />
        </div>

        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Line Items ({poLineItems.length})</h4>

          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { addLineItem(match); }
                else { setItemSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredSearchItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredSearchItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addLineItem(it); setItemSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                    <span className="text-muted-foreground ml-2">{it.unitOfMeasure}</span>
                    <span className="ml-2">Rs {parseFloat(it.unitCost || "0").toFixed(2)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {poLineItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th>
                  <th className="p-2.5 text-right">Unit Rate</th><th className="p-2.5 text-right">GST %</th>
                  <th className="p-2.5 text-right">GST Amt</th><th className="p-2.5 text-right">Line Total</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {poLineItems.map(it => {
                    const c = calcLine(it);
                    return (
                      <tr key={it.itemId} className="border-b last:border-0">
                        <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                        <td className="p-2.5">
                          <span>{it.itemName}</span>
                          {it.rateSource && <span className="ml-1.5 text-[9px] px-1 py-0.5 bg-green-100 text-green-700 rounded font-mono">{it.rateSource}</span>}
                        </td>
                        <td className="p-2.5 text-right">
                          <Input type="number" value={it.quantity} onChange={e => updateLine(it.itemId, "quantity", Math.max(1, parseInt(e.target.value) || 1))} className="w-20 h-7 text-xs text-right ml-auto" min={1} />
                        </td>
                        <td className="p-2.5 text-right">
                          <Input type="number" value={it.unitRate} onChange={e => updateLine(it.itemId, "unitRate", e.target.value)} className="w-24 h-7 text-xs text-right ml-auto" step="0.01" />
                        </td>
                        <td className="p-2.5 text-right">
                          <Select value={it.gstRate} onValueChange={v => updateLine(it.itemId, "gstRate", v)}>
                            <SelectTrigger className="w-20 h-7 text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>{GST_SLABS.map(s => <SelectItem key={s} value={s}>{s}%</SelectItem>)}</SelectContent>
                          </Select>
                        </td>
                        <td className="p-2.5 text-right text-xs">Rs {c.lineGst.toFixed(2)}</td>
                        <td className="p-2.5 text-right text-xs font-medium">Rs {c.lineGrand.toFixed(2)}</td>
                        <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => removeLineItem(it.itemId)}><X className="h-3 w-3" /></Button></td>
                      </tr>
                    );
                  })}
                  <tr className="bg-muted/30 font-medium text-xs">
                    <td colSpan={5} className="p-2.5 text-right">Subtotal / GST / Grand Total</td>
                    <td className="p-2.5 text-right">Rs {totals.gst.toFixed(2)}</td>
                    <td className="p-2.5 text-right">Rs {totals.grand.toFixed(2)}</td>
                    <td></td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>

        {totals.grand > 100000 && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
            High-value PO (Rs {totals.grand.toLocaleString()}) -- will require org_admin approval after submission.
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); resetForm(); }}>Cancel</Button>
          <Button onClick={handleCreatePo} disabled={!form.vendorId || poLineItems.length === 0 || createMutation.isPending}>
            {createMutation.isPending ? "Creating..." : "Create PO"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "from-indent") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Generate PO from Approved Indent</h3>
          <Button variant="outline" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        {approvedIndents.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground text-sm">No approved indents available for PO generation.</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs">Select Approved Indent *</Label>
                <Select value={indentForm.indentId} onValueChange={v => setIndentForm({ ...indentForm, indentId: v })}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select indent" /></SelectTrigger>
                  <SelectContent>
                    {approvedIndents.map((ind: any) => (
                      <SelectItem key={ind.id} value={String(ind.id)}>{ind.indentNumber} -- {ind.departmentName || "N/A"} ({ind.requestDate})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Vendor *</Label>
                <Select value={indentForm.vendorId} onValueChange={v => setIndentForm({ ...indentForm, vendorId: v })}>
                  <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                  <SelectContent>{vendors.filter((v: any) => v.isActive).map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Expected Delivery Date</Label>
                <Input type="date" value={indentForm.expectedDeliveryDate} onChange={e => setIndentForm({ ...indentForm, expectedDeliveryDate: e.target.value })} className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Default GST Rate</Label>
                <Select value={indentForm.gstRate} onValueChange={v => setIndentForm({ ...indentForm, gstRate: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>{GST_SLABS.map(s => <SelectItem key={s} value={s}>{s}%</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Created By</Label>
                <Input value={indentForm.createdBy} onChange={e => setIndentForm({ ...indentForm, createdBy: e.target.value })} placeholder="Name" className="mt-1" />
              </div>
            </div>
            <div>
              <Label className="text-xs">Remarks</Label>
              <Textarea value={indentForm.remarks} onChange={e => setIndentForm({ ...indentForm, remarks: e.target.value })} rows={2} className="mt-1" />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t">
              <Button variant="outline" onClick={() => setView("list")}>Cancel</Button>
              <Button onClick={handleFromIndent} disabled={!indentForm.indentId || !indentForm.vendorId || fromIndentMutation.isPending}>
                {fromIndentMutation.isPending ? "Generating..." : "Generate PO from Indent"}
              </Button>
            </div>
          </>
        )}
      </div>
    );
  }

  if (view === "detail" && detailPo) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">PO Detail: {detailPo.poNumber}</h3>
          <div className="flex items-center gap-2">
            <a href={`${API}/inventory/purchase-orders/${detailPo.id}/pdf`} target="_blank" rel="noopener noreferrer">
              <Button variant="outline" size="sm" className="h-8 text-xs"><Download className="h-3.5 w-3.5 mr-1" />View PDF</Button>
            </a>
            <Button variant="outline" size="sm" onClick={() => { setView("list"); setDetailPo(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Vendor</span><span className="font-medium">{detailPo.vendorName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Branch</span>{detailPo.branchName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Order Date</span>{detailPo.orderDate}</div>
          <div><span className="text-xs text-muted-foreground block">Delivery Date</span>{detailPo.expectedDeliveryDate || "TBD"}</div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={detailPo.status} /></div>
          <div><span className="text-xs text-muted-foreground block">Delivery</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${detailPo.deliveryStatus === "complete" ? "bg-green-100 text-green-700" : detailPo.deliveryStatus === "partial" ? "bg-amber-100 text-amber-700" : "bg-gray-100"}`}>{detailPo.deliveryStatus || "pending"}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Grand Total</span><span className="font-medium">Rs {parseFloat(detailPo.grandTotal || "0").toLocaleString()}</span></div>
          {detailPo.indentNumber && <div><span className="text-xs text-muted-foreground block">From Indent</span><span className="font-mono text-xs">{detailPo.indentNumber}</span></div>}
          {detailPo.requiresHigherApproval && detailPo.status === "draft" && (
            <div className="col-span-4"><span className="text-xs font-medium text-amber-700">High-value PO -- requires org_admin approval</span></div>
          )}
          {detailPo.approvalComments && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Approval Comments</span>{detailPo.approvalComments}</div>}
          {detailPo.rejectedReason && <div className="col-span-4"><span className="text-xs text-red-600 block">Rejected</span>{detailPo.rejectedReason}</div>}
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-2">Line Items</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th>
                <th className="p-2.5 text-right">Rate</th><th className="p-2.5 text-right">GST %</th>
                <th className="p-2.5 text-right">GST Amt</th><th className="p-2.5 text-right">Total</th>
                <th className="p-2.5 text-right">Received</th><th className="p-2.5 text-right">Pending</th>
                {detailPo.status === "approved" && <th className="p-2.5 text-right">Update Rcvd</th>}
              </tr></thead>
              <tbody>
                {poItems.map((it: any) => (
                  <tr key={it.id} className="border-b last:border-0">
                    <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-2.5">{it.itemName}</td>
                    <td className="p-2.5 text-right">{it.quantity}</td>
                    <td className="p-2.5 text-right">Rs {parseFloat(it.unitRate).toFixed(2)}</td>
                    <td className="p-2.5 text-right">{it.gstRate}%</td>
                    <td className="p-2.5 text-right">Rs {parseFloat(it.gstAmount || "0").toFixed(2)}</td>
                    <td className="p-2.5 text-right font-medium">Rs {parseFloat(it.totalAmount).toFixed(2)}</td>
                    <td className="p-2.5 text-right">{it.receivedQty ?? 0}</td>
                    <td className={`p-2.5 text-right ${(it.pendingQty ?? 0) > 0 ? "text-amber-600" : "text-green-600"}`}>{it.pendingQty ?? 0}</td>
                    {detailPo.status === "approved" && (
                      <td className="p-2.5 text-right">
                        <Input type="number" value={deliveryQtys[it.id] ?? it.receivedQty ?? 0}
                          onChange={e => setDeliveryQtys({ ...deliveryQtys, [it.id]: Math.min(it.quantity, Math.max(0, parseInt(e.target.value) || 0)) })}
                          className="w-20 h-7 text-xs text-right ml-auto" min={0} max={it.quantity} />
                      </td>
                    )}
                  </tr>
                ))}
                <tr className="bg-muted/30 font-medium text-xs">
                  <td colSpan={5} className="p-2.5 text-right">Totals</td>
                  <td className="p-2.5 text-right">Rs {parseFloat(detailPo.gstAmount || "0").toLocaleString()}</td>
                  <td className="p-2.5 text-right">Rs {parseFloat(detailPo.grandTotal || "0").toLocaleString()}</td>
                  <td colSpan={detailPo.status === "approved" ? 3 : 2}></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {detailPo.status === "approved" && (
          <div className="flex justify-end">
            <Button size="sm" onClick={handleUpdateDelivery} disabled={Object.keys(deliveryQtys).length === 0 || deliveryMutation.isPending}>
              {deliveryMutation.isPending ? "Updating..." : "Update Delivery Receipt"}
            </Button>
          </div>
        )}

        {detailPo.status === "draft" && (
          <div className="border rounded-lg p-4 bg-white">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h4 className="text-sm font-semibold flex items-center gap-2">
                  <IndianRupee className="h-4 w-4 text-muted-foreground" />
                  Department Budget Utilisation
                </h4>
                <p className="text-[11px] text-muted-foreground">
                  {detailPo.departmentName || (detailPo.departmentId ? "Department" : "No linked department")}{detailPo.branchName ? ` · ${detailPo.branchName}` : ""} · FY {poBudgetUtil?.financialYear || "current"}
                </p>
              </div>
            </div>
            {!detailPo.departmentId ? (
              <p className="text-xs text-muted-foreground">This PO is not linked to an indent, so no department budget can be checked.</p>
            ) : poBudgetLoading ? (
              <p className="text-xs text-muted-foreground">Loading budget data...</p>
            ) : poBudgetError ? (
              <p className="text-xs text-red-600">Failed to load budget utilisation.</p>
            ) : !poBudgetUtil?.allocations?.length ? (
              <p className="text-xs text-muted-foreground">No active budget allocation found for this department/branch in the current financial year.</p>
            ) : (
              <div className="space-y-2">
                {poBudgetUtil.allocations.map((a: any) => {
                  const pct = Number(a.utilizationPct) || 0;
                  const blocked = pct > 100;
                  const warn = pct > 90 && pct <= 100;
                  const tone = blocked
                    ? { bar: "bg-red-500", chip: "bg-red-100 text-red-700", row: "border-red-200 bg-red-50/40" }
                    : warn
                    ? { bar: "bg-amber-500", chip: "bg-amber-100 text-amber-800", row: "border-amber-200 bg-amber-50/40" }
                    : { bar: "bg-green-500", chip: "bg-green-100 text-green-700", row: "border-gray-200" };
                  const display = Math.min(pct, 100);
                  return (
                    <div key={a.allocationId} className={`border rounded-md p-3 ${tone.row}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold">{a.budgetHead}</p>
                          <p className="text-[11px] text-muted-foreground">
                            Allocated Rs {fmtCurrency(a.allocatedAmount)} · Utilised Rs {fmtCurrency(a.utilizedAmount)} · Remaining Rs {fmtCurrency(a.remainingAmount)}
                          </p>
                        </div>
                        <span className={`text-[10px] font-medium px-2 py-0.5 rounded whitespace-nowrap ${tone.chip}`}>
                          {pct.toFixed(1)}% used{blocked ? " · BLOCKED" : warn ? " · WARNING" : ""}
                        </span>
                      </div>
                      <div className="mt-2 h-2 w-full bg-muted rounded overflow-hidden">
                        <div className={`h-full ${tone.bar}`} style={{ width: `${display}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {budgetGateResult && budgetGateResult.budgetGate === "blocked" && (
          <div className="bg-red-50 border border-red-300 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-red-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-red-800">Budget Exceeded — Approval Blocked</h4>
                <p className="text-xs text-red-700 mt-1">{budgetGateResult.message}</p>
                <div className="mt-2 space-y-1">
                  {(budgetGateResult.blocks || []).map((b: any, i: number) => (
                    <p key={i} className="text-xs text-red-700">• {b.budgetHead}: {b.utilization.toFixed(1)}% utilized</p>
                  ))}
                  {(budgetGateResult.warnings || []).map((w: any, i: number) => (
                    <p key={i} className="text-xs text-amber-700">• {w.budgetHead}: {w.utilization.toFixed(1)}% utilized (warning)</p>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => handleApprove(true)} disabled={patchMutation.isPending}>
                    Override (Org Admin)
                  </Button>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setBudgetGateResult(null)} disabled={patchMutation.isPending}>
                    Cancel
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {budgetGateResult && budgetGateResult.budgetGate === "warning" && (
          <div className="bg-yellow-50 border border-yellow-300 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-yellow-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-yellow-800">Budget Warning — Confirm Approval</h4>
                <p className="text-xs text-yellow-700 mt-1">{budgetGateResult.message}</p>
                <div className="mt-2 space-y-1">
                  {(budgetGateResult.warnings || []).map((w: any, i: number) => (
                    <p key={i} className="text-xs text-yellow-700">• {w.budgetHead}: {w.utilization.toFixed(1)}% utilized</p>
                  ))}
                </div>
                {budgetGateResult.requiresAck && (
                  <div className="mt-3 flex gap-2">
                    <Button size="sm" className="h-7 text-xs bg-yellow-600 hover:bg-yellow-700 text-white" onClick={() => handleApprove(false, true)} disabled={patchMutation.isPending}>
                      {patchMutation.isPending ? "Approving..." : "Approve anyway"}
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setBudgetGateResult(null)} disabled={patchMutation.isPending}>
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {detailPo.status === "draft" && (
          <div className="space-y-3 border-t pt-4">
            <h4 className="text-sm font-semibold">Approval / Rejection</h4>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs">Approval Comments</Label>
                <Textarea value={approvalComments} onChange={e => setApprovalComments(e.target.value)} rows={3} className="mt-1" placeholder="Comments for approval..." />
              </div>
              <div>
                <Label className="text-xs">Rejection Reason (required for reject)</Label>
                <Textarea value={rejectedReason} onChange={e => setRejectedReason(e.target.value)} rows={3} className="mt-1" placeholder="Reason for rejecting..." />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="destructive" onClick={handleReject} disabled={!rejectedReason || patchMutation.isPending}>
                <XCircle className="h-3.5 w-3.5 mr-1" />Reject
              </Button>
              <Button onClick={() => handleApprove(false)} disabled={patchMutation.isPending}>
                <CheckCircle className="h-3.5 w-3.5 mr-1" />{patchMutation.isPending ? "Processing..." : "Approve PO"}
              </Button>
            </div>
          </div>
        )}

        {approvalAudit.length > 0 && (
          <div className="space-y-2 border-t pt-4">
            <h4 className="text-sm font-semibold flex items-center gap-2">
              <FileCheck className="h-4 w-4 text-muted-foreground" />
              Approval Audit Trail ({approvalAudit.length})
            </h4>
            <p className="text-[11px] text-muted-foreground">
              Every approval attempt is logged here, including duplicate clicks and re-approvals.
            </p>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">When</th><th className="p-2.5">Approver</th>
                  <th className="p-2.5">Prior Status</th><th className="p-2.5">Type</th>
                  <th className="p-2.5">Comments</th>
                </tr></thead>
                <tbody>
                  {approvalAudit.map((a: any) => (
                    <tr key={a.id} className="border-b last:border-0">
                      <td className="p-2.5 text-xs whitespace-nowrap">{a.createdAt ? new Date(a.createdAt).toLocaleString() : "--"}</td>
                      <td className="p-2.5 text-xs">{a.approverName || "Unknown"}</td>
                      <td className="p-2.5 text-xs">{a.priorStatus || "--"}</td>
                      <td className="p-2.5">
                        {a.isNoop ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-medium whitespace-nowrap">Re-approval (no-op)</span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700 font-medium whitespace-nowrap">Original approval</span>
                        )}
                      </td>
                      <td className="p-2.5 text-xs text-muted-foreground max-w-xs truncate" title={a.approvalComments || ""}>{a.approvalComments || "--"}</td>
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

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{pos.length} purchase orders</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          {approvedIndents.length > 0 && (
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("from-indent")}>
              <FileCheck className="h-3.5 w-3.5 mr-1" />PO from Indent ({approvedIndents.length})
            </Button>
          )}
          <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
            <Plus className="h-3.5 w-3.5 mr-1" />New PO
          </Button>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">PO #</th><th className="p-3">Vendor</th><th className="p-3">Branch</th>
            <th className="p-3">Date</th><th className="p-3">Delivery</th>
            <th className="p-3 text-right">Grand Total</th><th className="p-3">Status</th>
            <th className="p-3">Delivery</th><th className="p-3">Source</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {pos.length === 0 && <tr><td colSpan={10} className="p-8 text-center text-muted-foreground text-sm">No purchase orders found</td></tr>}
            {pos.map((po: any) => (
              <tr key={po.id} className={`border-b last:border-0 hover:bg-muted/30 cursor-pointer ${selectedId === po.id ? "bg-muted/40" : ""}`} onClick={() => openDetail(po)}>
                <td className="p-3 font-mono text-xs">{po.poNumber}</td>
                <td className="p-3">{po.vendorName}</td>
                <td className="p-3 text-xs">{po.branchName || "-"}</td>
                <td className="p-3 text-xs">{po.orderDate}</td>
                <td className="p-3 text-xs">{po.expectedDeliveryDate || "-"}</td>
                <td className="p-3 text-right font-medium">Rs {parseFloat(po.grandTotal || "0").toLocaleString()}</td>
                <td className="p-3"><StatusBadge status={po.status} /></td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${po.deliveryStatus === "complete" ? "bg-green-100 text-green-700" : po.deliveryStatus === "partial" ? "bg-amber-100 text-amber-700" : "bg-gray-100"}`}>{po.deliveryStatus || "pending"}</span>
                </td>
                <td className="p-3 text-xs">{po.indentNumber ? <span className="font-mono">{po.indentNumber}</span> : <span className="text-muted-foreground">Manual</span>}</td>
                <td className="p-3" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openDetail(po)}>
                      <Eye className="h-3 w-3" />
                    </Button>
                    <a href={`${API}/inventory/purchase-orders/${po.id}/pdf`} target="_blank" rel="noopener noreferrer">
                      <Button size="sm" variant="ghost" className="h-7 text-xs"><Download className="h-3 w-3" /></Button>
                    </a>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ────────── GRN Tab ──────────


export default PurchaseOrdersTab;
