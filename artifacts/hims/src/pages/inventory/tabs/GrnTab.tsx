import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { Plus, Search, CheckCircle, XCircle, Eye, Download, ArrowLeft, X } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import GrnQrScanner from '@/components/inventory/GrnQrScanner';

import { API, useFetch, StatusBadge } from '../_shared';
function GrnTab() {
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: grns = [] } = useFetch<any[]>(["inv-grn", statusFilter], `/inventory/grn${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: vendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: approvedPos = [] } = useFetch<any[]>(["inv-approved-pos"], "/inventory/approved-pos-for-grn");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const { data: grnItems = [] } = useFetch<any[]>(["inv-grn-items", selectedId], selectedId ? `/inventory/grn/${selectedId}/items` : "");
  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [detailGrn, setDetailGrn] = useState<any>(null);
  const qc = useQueryClient();

  const [grnType, setGrnType] = useState<"manual" | "from_po">("manual");
  const [selectedPoId, setSelectedPoId] = useState("");
  const [poData, setPoData] = useState<any>(null);
  const [loadingPo, setLoadingPo] = useState(false);
  const [form, setForm] = useState({ vendorId: "", branchId: "", receivedBy: "", receiveDate: new Date().toISOString().split("T")[0], invoiceNumber: "", invoiceDate: "", invoiceAmount: "", remarks: "" });
  const [lineItems, setLineItems] = useState<any[]>([]);
  const [itemSearch, setItemSearch] = useState("");

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/grn`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-grn"] });
      qc.invalidateQueries({ queryKey: ["inv-pos"] });
      qc.invalidateQueries({ queryKey: ["inv-approved-pos"] });
      if (data.totalRejected > 0) alert(`GRN created with ${data.totalRejected} rejected items. Return Note: ${data.returnNoteNumber || "pending"}`);
      setView("list"); resetForm();
    },
  });

  const approveMutation = useMutation({
    mutationFn: (payload: { id: number; approvedBy: string }) => authFetch(`${API}/inventory/grn/${payload.id}/approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy: payload.approvedBy }) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["inv-grn"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["grn-bill"] });
      if (data?.autoDraftedBillId) {
        alert(`GRN approved. Draft vendor bill #${data.autoDraftedBillId} created in Finance → Purchase Invoices.`);
      }
      setDetailGrn(null); setView("list");
    },
  });

  const { data: linkedBill } = useQuery<any>({
    queryKey: ["grn-bill", detailGrn?.id],
    enabled: !!detailGrn?.id,
    queryFn: () => authFetch(`${API}/finance/grns/${detailGrn.id}/draft-bill`).then(r => r.ok ? r.json() : null),
  });
  const createBillMutation = useMutation({
    mutationFn: (grnId: number) => authFetch(`${API}/finance/grns/${grnId}/draft-bill`, { method: "POST", headers: { "Content-Type": "application/json" } }).then(async r => {
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.error || "Failed");
      return body;
    }),
    onSuccess: (data: any) => {
      qc.invalidateQueries({ queryKey: ["grn-bill"] });
      const inv = data?.invoice || data;
      alert(`Draft bill ${inv?.system_reference || `#${inv?.id}`} ${data?.existing ? "already exists" : "created"} in Finance → Purchase Invoices.`);
    },
    onError: (e: any) => alert(e?.message || "Failed to create draft bill"),
  });

  const resetForm = () => {
    setForm({ vendorId: "", branchId: "", receivedBy: "", receiveDate: new Date().toISOString().split("T")[0], invoiceNumber: "", invoiceDate: "", invoiceAmount: "", remarks: "" });
    setLineItems([]); setSelectedPoId(""); setPoData(null); setGrnType("manual"); setItemSearch("");
  };

  const loadPoItems = async (poId: string) => {
    setSelectedPoId(poId);
    if (!poId) { setPoData(null); setLineItems([]); return; }
    setLoadingPo(true);
    try {
      const res = await authFetch(`${API}/inventory/grn/from-po/${poId}`);
      const data = await res.json();
      setPoData(data);
      setForm(f => ({ ...f, vendorId: String(data.po.vendorId), branchId: data.po.branchId ? String(data.po.branchId) : "" }));
      setLineItems(data.items.filter((it: any) => it.pendingQty > 0).map((it: any) => ({
        itemId: it.itemId, itemCode: it.itemCode, itemName: it.itemName,
        unitOfMeasure: it.unitOfMeasure, quantityReceived: it.pendingQty,
        quantityRejected: 0, unitRate: it.unitRate, mrp: "",
        batchNo: "", expiryDate: "", isExpiryTracked: it.isExpiryTracked,
        qcConditionOk: true, qcQtyMatches: true, qcExpiryValid: true, rejectionReason: "",
        orderedQty: it.orderedQty, pendingQty: it.pendingQty,
      })));
    } catch { /* ignore */ }
    setLoadingPo(false);
  };

  const addManualItem = (item: any) => {
    if (lineItems.find(i => i.itemId === item.id)) return;
    setLineItems([...lineItems, {
      itemId: item.id, itemCode: item.itemCode, itemName: item.name,
      unitOfMeasure: item.unitOfMeasure, quantityReceived: 1,
      quantityRejected: 0, unitRate: item.unitCost || "0", mrp: item.mrp || "",
      batchNo: "", expiryDate: "", isExpiryTracked: item.isExpiryTracked || false,
      qcConditionOk: true, qcQtyMatches: true, qcExpiryValid: true, rejectionReason: "",
    }]);
  };

  const removeItem = (itemId: number) => setLineItems(lineItems.filter(i => i.itemId !== itemId));
  const updateItem = (itemId: number, field: string, value: any) => {
    setLineItems(lineItems.map(i => i.itemId === itemId ? { ...i, [field]: value } : i));
  };

  const handleCreate = () => {
    if (!form.receivedBy || lineItems.length === 0 || (!form.vendorId && grnType === "manual")) return;
    const vendorId = parseInt(form.vendorId);
    createMutation.mutate({
      poId: grnType === "from_po" && selectedPoId ? parseInt(selectedPoId) : undefined,
      branchId: form.branchId ? parseInt(form.branchId) : undefined,
      vendorId, receivedBy: form.receivedBy, receiveDate: form.receiveDate,
      invoiceNumber: form.invoiceNumber || undefined,
      invoiceDate: form.invoiceDate || undefined,
      invoiceAmount: form.invoiceAmount || undefined,
      grnType, remarks: form.remarks || undefined,
      items: lineItems.map(it => ({
        itemId: it.itemId, batchNo: it.batchNo || undefined,
        expiryDate: it.expiryDate || undefined,
        quantityReceived: it.quantityReceived, quantityRejected: it.quantityRejected || 0,
        unitRate: String(it.unitRate), mrp: it.mrp || undefined,
        qcConditionOk: it.qcConditionOk, qcQtyMatches: it.qcQtyMatches,
        qcExpiryValid: it.qcExpiryValid,
        rejectionReason: it.rejectionReason || undefined,
        isExpiryTracked: it.isExpiryTracked,
      })),
    });
  };

  const openDetail = (g: any) => { setDetailGrn(g); setSelectedId(g.id); setView("detail"); };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !lineItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const totalRejected = lineItems.reduce((s, it) => s + (it.quantityRejected || 0), 0);
  const qcFails = lineItems.filter(it => !it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid);

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Goods Receipt Note</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="flex gap-2 mb-2">
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${grnType === "from_po" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => { setGrnType("from_po"); setLineItems([]); }}>From Purchase Order</button>
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${grnType === "manual" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => { setGrnType("manual"); setLineItems([]); setPoData(null); setSelectedPoId(""); }}>Manual Entry</button>
        </div>

        {grnType === "from_po" && (
          <div>
            <Label className="text-xs">Select Approved PO *</Label>
            <Select value={selectedPoId} onValueChange={loadPoItems}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select purchase order" /></SelectTrigger>
              <SelectContent>
                {approvedPos.map((po: any) => (
                  <SelectItem key={po.id} value={String(po.id)}>{po.poNumber} -- {po.vendorName} (Rs {parseFloat(po.grandTotal || "0").toLocaleString()})</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {loadingPo && <p className="text-xs text-muted-foreground mt-1">Loading PO items...</p>}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          {grnType === "manual" && (
            <div>
              <Label className="text-xs">Vendor *</Label>
              <Select value={form.vendorId} onValueChange={v => setForm({ ...form, vendorId: v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                <SelectContent>{vendors.filter((v: any) => v.isActive).map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          {grnType === "from_po" && poData && (
            <div>
              <Label className="text-xs">Vendor</Label>
              <Input value={poData.po.vendorName || ""} disabled className="mt-1" />
            </div>
          )}
          <div>
            <Label className="text-xs">Received By *</Label>
            <Input value={form.receivedBy} onChange={e => setForm({ ...form, receivedBy: e.target.value })} placeholder="Name of receiver" className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Receive Date *</Label>
            <Input type="date" value={form.receiveDate} onChange={e => setForm({ ...form, receiveDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId} onValueChange={v => setForm({ ...form, branchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Invoice Number</Label>
            <Input value={form.invoiceNumber} onChange={e => setForm({ ...form, invoiceNumber: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Invoice Date</Label>
            <Input type="date" value={form.invoiceDate} onChange={e => setForm({ ...form, invoiceDate: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Invoice Amount</Label>
            <Input type="number" value={form.invoiceAmount} onChange={e => setForm({ ...form, invoiceAmount: e.target.value })} className="mt-1" step="0.01" />
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" />
        </div>

        <div className="border-t pt-4">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold">Received Items ({lineItems.length}) -- Quality Check</h4>
            {grnType === "from_po" && (
              <GrnQrScanner
                onItemScanned={(scanned) => {
                  const match = allItems.find((it: any) => it.itemCode === scanned.item_code || it.itemCode === scanned.sku_code);
                  if (match) {
                    const existing = lineItems.find(i => i.itemId === match.id);
                    if (existing) {
                      updateItem(match.id, "batchNo", scanned.batch_number || existing.batchNo);
                      updateItem(match.id, "expiryDate", scanned.expiry_date || existing.expiryDate);
                      if (scanned.dispatch_qty || scanned.quantity) {
                        updateItem(match.id, "quantityReceived", scanned.dispatch_qty || scanned.quantity || existing.quantityReceived);
                      }
                    }
                  }
                }}
                existingItems={lineItems}
                poNumber={poData?.po?.poNumber}
                vendorId={form.vendorId}
              />
            )}
          </div>

          {grnType === "manual" && (
            <div className="relative mb-3">
              <div className="flex gap-2 items-center">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
                </div>
                <BarcodeScanner onScan={(code) => {
                  const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                  if (match) { addManualItem(match); }
                  else { setItemSearch(code); }
                }} buttonSize="sm" buttonVariant="outline" label="Scan" />
                <GrnQrScanner
                  onItemScanned={(scanned) => {
                    const match = allItems.find((it: any) => it.itemCode === scanned.item_code || it.itemCode === scanned.sku_code);
                    if (match) {
                      const existing = lineItems.find(i => i.itemId === match.id && i.batchNo === (scanned.batch_number || ""));
                      if (existing) {
                        updateItem(match.id, "quantityReceived", existing.quantityReceived + (scanned.dispatch_qty || scanned.quantity || 1));
                      } else {
                        setLineItems(prev => [...prev, {
                          itemId: match.id, itemCode: match.itemCode, itemName: match.name,
                          unitOfMeasure: match.unitOfMeasure, quantityReceived: scanned.dispatch_qty || scanned.quantity || 1,
                          quantityRejected: 0, unitRate: match.unitCost || "0", mrp: match.mrp || "",
                          batchNo: scanned.batch_number || "", expiryDate: scanned.expiry_date || "",
                          isExpiryTracked: match.isExpiryTracked || false,
                          qcConditionOk: true, qcQtyMatches: true, qcExpiryValid: true, rejectionReason: "",
                        }]);
                      }
                    }
                  }}
                  existingItems={lineItems}
                  poNumber={undefined}
                  vendorId={form.vendorId}
                />
              </div>
              {itemSearch && filteredSearchItems.length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                  {filteredSearchItems.map((it: any) => (
                    <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addManualItem(it); setItemSearch(""); }}>
                      <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                      <span className="flex-1">{it.name}</span>
                      <span className="text-muted-foreground">{it.unitOfMeasure}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {lineItems.length > 0 && (
            <div className="border rounded-lg overflow-x-auto">
              <table className="w-full text-sm min-w-[1000px]">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2">Code</th><th className="p-2">Item</th>
                  {grnType === "from_po" && <th className="p-2 text-right">Ordered</th>}
                  <th className="p-2 text-right">Rcvd Qty</th><th className="p-2 text-right">Rejected</th>
                  <th className="p-2">Batch #</th><th className="p-2">Expiry</th>
                  <th className="p-2 text-right">Rate</th><th className="p-2 text-right">MRP</th>
                  <th className="p-2 text-center">Cond.</th><th className="p-2 text-center">Qty OK</th><th className="p-2 text-center">Exp. OK</th>
                  <th className="p-2">Reject Reason</th><th className="p-2 w-8"></th>
                </tr></thead>
                <tbody>
                  {lineItems.map(it => (
                    <tr key={it.itemId} className={`border-b last:border-0 ${(!it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid || it.quantityRejected > 0) ? "bg-red-50/50" : ""}`}>
                      <td className="p-2 font-mono text-xs">{it.itemCode}</td>
                      <td className="p-2 text-xs">{it.itemName}</td>
                      {grnType === "from_po" && <td className="p-2 text-right text-xs text-muted-foreground">{it.orderedQty || "-"}</td>}
                      <td className="p-2 text-right">
                        <Input type="number" value={it.quantityReceived} onChange={e => updateItem(it.itemId, "quantityReceived", Math.max(0, parseInt(e.target.value) || 0))} className="w-16 h-7 text-xs text-right ml-auto" min={0} />
                      </td>
                      <td className="p-2 text-right">
                        <Input type="number" value={it.quantityRejected} onChange={e => updateItem(it.itemId, "quantityRejected", Math.max(0, parseInt(e.target.value) || 0))} className="w-16 h-7 text-xs text-right ml-auto" min={0} />
                      </td>
                      <td className="p-2">
                        <Input value={it.batchNo} onChange={e => updateItem(it.itemId, "batchNo", e.target.value)} className="w-24 h-7 text-xs" placeholder={it.isExpiryTracked ? "Required" : "Optional"} />
                      </td>
                      <td className="p-2">
                        {it.isExpiryTracked ? (
                          <Input type="date" value={it.expiryDate} onChange={e => updateItem(it.itemId, "expiryDate", e.target.value)} className="w-32 h-7 text-xs" />
                        ) : (
                          <span className="text-xs text-muted-foreground">N/A</span>
                        )}
                      </td>
                      <td className="p-2 text-right">
                        <Input type="number" value={it.unitRate} onChange={e => updateItem(it.itemId, "unitRate", e.target.value)} className="w-20 h-7 text-xs text-right ml-auto" step="0.01" />
                      </td>
                      <td className="p-2 text-right">
                        <Input type="number" value={it.mrp} onChange={e => updateItem(it.itemId, "mrp", e.target.value)} className="w-20 h-7 text-xs text-right ml-auto" step="0.01" />
                      </td>
                      <td className="p-2 text-center">
                        <input type="checkbox" checked={it.qcConditionOk} onChange={e => updateItem(it.itemId, "qcConditionOk", e.target.checked)} />
                      </td>
                      <td className="p-2 text-center">
                        <input type="checkbox" checked={it.qcQtyMatches} onChange={e => updateItem(it.itemId, "qcQtyMatches", e.target.checked)} />
                      </td>
                      <td className="p-2 text-center">
                        <input type="checkbox" checked={it.qcExpiryValid} onChange={e => updateItem(it.itemId, "qcExpiryValid", e.target.checked)} />
                      </td>
                      <td className="p-2">
                        {(it.quantityRejected > 0 || !it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid) && (
                          <Input value={it.rejectionReason} onChange={e => updateItem(it.itemId, "rejectionReason", e.target.value)} className="w-28 h-7 text-xs" placeholder="Reason" />
                        )}
                      </td>
                      <td className="p-2">{grnType === "manual" && <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => removeItem(it.itemId)}><X className="h-3 w-3" /></Button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {qcFails.length > 0 && (
            <div className="mt-3 bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800">
              {qcFails.length} item(s) failed quality check. {totalRejected > 0 && `${totalRejected} items rejected -- a Return Note will be auto-generated.`}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); resetForm(); }}>Cancel</Button>
          <Button onClick={handleCreate} disabled={!form.receivedBy || lineItems.length === 0 || createMutation.isPending || (grnType === "manual" && !form.vendorId)}>
            {createMutation.isPending ? "Creating..." : "Create GRN"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "detail" && detailGrn) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold flex items-center gap-2">
            GRN Detail: {detailGrn.grnNumber}
            {linkedBill && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700" title={`Linked draft bill ${linkedBill.system_reference}`}>
                Bill: {linkedBill.system_reference}
              </span>
            )}
          </h3>
          <div className="flex items-center gap-2">
            {detailGrn.status === "complete" && !linkedBill && (
              <Button variant="outline" size="sm" className="h-8 text-xs"
                onClick={() => createBillMutation.mutate(detailGrn.id)}
                disabled={createBillMutation.isPending}>
                {createBillMutation.isPending ? "Creating..." : "Create bill from GRN"}
              </Button>
            )}
            {detailGrn.returnNoteNumber && (
              <a href={`${API}/inventory/grn/${detailGrn.id}/return-note`} target="_blank" rel="noopener noreferrer">
                <Button variant="outline" size="sm" className="h-8 text-xs text-red-600 border-red-200"><Download className="h-3.5 w-3.5 mr-1" />Return Note</Button>
              </a>
            )}
            <Button variant="outline" size="sm" onClick={() => { setView("list"); setDetailGrn(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Vendor</span><span className="font-medium">{detailGrn.vendorName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Branch</span>{detailGrn.branchName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Received By</span>{detailGrn.receivedBy}</div>
          <div><span className="text-xs text-muted-foreground block">Receive Date</span>{detailGrn.receiveDate}</div>
          <div><span className="text-xs text-muted-foreground block">PO</span>{detailGrn.poNumber ? <span className="font-mono text-xs">{detailGrn.poNumber}</span> : "Manual"}</div>
          <div><span className="text-xs text-muted-foreground block">Invoice</span>{detailGrn.invoiceNumber || "N/A"}{detailGrn.invoiceDate ? ` (${detailGrn.invoiceDate})` : ""}</div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={detailGrn.status} /></div>
          <div><span className="text-xs text-muted-foreground block">QC Status</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${detailGrn.qcStatus === "passed" ? "bg-green-100 text-green-700" : detailGrn.qcStatus === "failed" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{detailGrn.qcStatus || "pending"}</span>
          </div>
          {detailGrn.returnNoteNumber && <div className="col-span-2"><span className="text-xs text-muted-foreground block">Return Note</span><span className="font-mono text-xs text-red-600">{detailGrn.returnNoteNumber}</span></div>}
          {detailGrn.approvedBy && <div className="col-span-2"><span className="text-xs text-muted-foreground block">Approved By</span>{detailGrn.approvedBy} ({detailGrn.approvedAt ? new Date(detailGrn.approvedAt).toLocaleDateString() : ""})</div>}
          {detailGrn.remarks && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Remarks</span>{detailGrn.remarks}</div>}
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-2">Received Items</h4>
          <div className="border rounded-lg overflow-x-auto">
            <table className="w-full text-sm min-w-[900px]">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th>
                <th className="p-2.5">Expiry</th><th className="p-2.5 text-right">Received</th>
                <th className="p-2.5 text-right">Rejected</th><th className="p-2.5 text-right">Accepted</th>
                <th className="p-2.5 text-right">Rate</th><th className="p-2.5 text-right">MRP</th>
                <th className="p-2.5 text-center">Cond.</th><th className="p-2.5 text-center">Qty</th><th className="p-2.5 text-center">Exp.</th>
                <th className="p-2.5">Reason</th>
              </tr></thead>
              <tbody>
                {grnItems.map((it: any) => (
                  <tr key={it.id} className={`border-b last:border-0 ${(it.quantityRejected > 0 || !it.qcConditionOk || !it.qcQtyMatches || !it.qcExpiryValid) ? "bg-red-50/30" : ""}`}>
                    <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-2.5">{it.itemName}</td>
                    <td className="p-2.5 text-xs">{it.batchNo || "-"}</td>
                    <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                    <td className="p-2.5 text-right">{it.quantityReceived}</td>
                    <td className={`p-2.5 text-right ${it.quantityRejected > 0 ? "text-red-600 font-medium" : ""}`}>{it.quantityRejected}</td>
                    <td className="p-2.5 text-right font-medium">{it.quantityAccepted}</td>
                    <td className="p-2.5 text-right">Rs {parseFloat(it.unitRate).toFixed(2)}</td>
                    <td className="p-2.5 text-right">{it.mrp ? `Rs ${parseFloat(it.mrp).toFixed(2)}` : "-"}</td>
                    <td className="p-2.5 text-center">{it.qcConditionOk ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <XCircle className="h-3.5 w-3.5 text-red-600 mx-auto" />}</td>
                    <td className="p-2.5 text-center">{it.qcQtyMatches ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <XCircle className="h-3.5 w-3.5 text-red-600 mx-auto" />}</td>
                    <td className="p-2.5 text-center">{it.qcExpiryValid ? <CheckCircle className="h-3.5 w-3.5 text-green-600 mx-auto" /> : <XCircle className="h-3.5 w-3.5 text-red-600 mx-auto" />}</td>
                    <td className="p-2.5 text-xs text-red-600">{it.rejectionReason || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {(detailGrn.status === "pending" || detailGrn.status === "partial") && (
          <div className="flex justify-end gap-2 border-t pt-4">
            <Button onClick={() => approveMutation.mutate({ id: detailGrn.id, approvedBy: "Admin" })} disabled={approveMutation.isPending}>
              <CheckCircle className="h-3.5 w-3.5 mr-1" />{approveMutation.isPending ? "Approving..." : "Approve GRN (Update Stock)"}
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{grns.length} goods received notes</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="partial">Partial</SelectItem>
              <SelectItem value="complete">Complete</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
          <Plus className="h-3.5 w-3.5 mr-1" />New GRN
        </Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">GRN #</th><th className="p-3">PO #</th><th className="p-3">Vendor</th><th className="p-3">Branch</th>
            <th className="p-3">Received By</th><th className="p-3">Date</th><th className="p-3">Invoice</th>
            <th className="p-3">QC</th><th className="p-3">Status</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {grns.length === 0 && <tr><td colSpan={10} className="p-8 text-center text-muted-foreground text-sm">No GRN records</td></tr>}
            {grns.map((g: any) => (
              <tr key={g.id} className="border-b last:border-0 hover:bg-muted/30 cursor-pointer" onClick={() => openDetail(g)}>
                <td className="p-3 font-mono text-xs">{g.grnNumber}</td>
                <td className="p-3 font-mono text-xs">{g.poNumber || <span className="text-muted-foreground">Manual</span>}</td>
                <td className="p-3">{g.vendorName}</td>
                <td className="p-3 text-xs">{g.branchName || "-"}</td>
                <td className="p-3">{g.receivedBy}</td>
                <td className="p-3 text-xs">{g.receiveDate}</td>
                <td className="p-3 text-xs">{g.invoiceNumber || "-"}{g.invoiceAmount ? ` (Rs ${parseFloat(g.invoiceAmount).toLocaleString()})` : ""}</td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${g.qcStatus === "passed" ? "bg-green-100 text-green-700" : g.qcStatus === "failed" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{g.qcStatus || "pending"}</span>
                </td>
                <td className="p-3"><StatusBadge status={g.status} /></td>
                <td className="p-3" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openDetail(g)}><Eye className="h-3 w-3" /></Button>
                    {g.returnNoteNumber && (
                      <a href={`${API}/inventory/grn/${g.id}/return-note`} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600"><Download className="h-3 w-3" /></Button>
                      </a>
                    )}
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

// ────────── Stock Ledger Tab ──────────


export default GrnTab;
