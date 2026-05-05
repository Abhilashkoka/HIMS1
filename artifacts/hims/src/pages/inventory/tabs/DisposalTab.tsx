import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Plus, Search, CheckCircle, XCircle, ArrowLeft, X, Printer } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { API, useFetch, StatusBadge, BMW_CATEGORIES, DISPOSAL_TYPES } from '../_shared';
function DisposalTab() {
  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [detailData, setDetailData] = useState<any>(null);
  const { data: disposals = [] } = useFetch<any[]>(["inv-disposals"], "/inventory/disposals");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: itemsData = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: stock = [] } = useFetch<any[]>(["inv-stock-all"], "/inventory/stock");
  const qc = useQueryClient();

  const [form, setForm] = useState({
    disposalDate: new Date().toISOString().split("T")[0],
    disposalType: "expired" as string,
    branchId: "",
    bmwCategory: "",
    disposedBy: "",
    remarks: "",
  });
  const [dispItems, setDispItems] = useState<{ itemId: number; itemName: string; qty: number; batchNo: string; expiryDate: string; unitCost: string; reason: string; bmwCategory: string }[]>([]);
  const [itemSearch, setItemSearch] = useState("");

  const resetForm = () => {
    setForm({ disposalDate: new Date().toISOString().split("T")[0], disposalType: "expired", branchId: "", bmwCategory: "", disposedBy: "", remarks: "" });
    setDispItems([]);
    setItemSearch("");
  };

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/disposals`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-disposals"] }); qc.invalidateQueries({ queryKey: ["inv-stock"] }); setView("list"); resetForm(); },
    onError: (err: any) => alert(err.message),
  });

  const approveMutation = useMutation({
    mutationFn: ({ id, approvedBy }: { id: number; approvedBy: string }) =>
      authFetch(`${API}/inventory/disposals/${id}/approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ["inv-disposals"] }); qc.invalidateQueries({ queryKey: ["inv-stock"] }); qc.invalidateQueries({ queryKey: ["inv-ledger"] }); setDetailData(data); },
    onError: (err: any) => alert(err.message),
  });

  const rejectMutation = useMutation({
    mutationFn: ({ id, rejectedBy, rejectionReason }: { id: number; rejectedBy: string; rejectionReason?: string }) =>
      authFetch(`${API}/inventory/disposals/${id}/reject`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rejectedBy, rejectionReason }) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ["inv-disposals"] }); setDetailData(data); },
    onError: (err: any) => alert(err.message),
  });

  const addItemFromStock = (s: any) => {
    if (dispItems.find(di => di.itemId === s.itemId && di.batchNo === (s.batchNo || ""))) return;
    setDispItems([...dispItems, {
      itemId: s.itemId, itemName: s.itemName, qty: Math.min(1, s.currentQty),
      batchNo: s.batchNo || "", expiryDate: s.expiryDate || "",
      unitCost: s.unitCost || "0", reason: form.disposalType === "expired" ? "Short expiry / expired" : "",
      bmwCategory: form.bmwCategory || "",
    }]);
    setItemSearch("");
  };

  const updateDispItem = (idx: number, field: string, value: any) => {
    setDispItems(prev => prev.map((it, i) => i === idx ? { ...it, [field]: value } : it));
  };

  const totalWriteOff = dispItems.reduce((s, it) => s + it.qty * parseFloat(it.unitCost || "0"), 0);

  const filteredStock = stock.filter((s: any) =>
    (s.itemName?.toLowerCase().includes(itemSearch.toLowerCase()) || s.itemCode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    s.currentQty > 0
  ).slice(0, 10);

  if (view === "detail" && detailData) {
    const d = detailData;
    const items = (d.items || []) as any[];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Disposal Note: {d.disposalNumber}</h3>
          <div className="flex items-center gap-2">
            {d.status === "approved" && d.certificateNumber && (
              <Button variant="outline" size="sm" onClick={() => window.open(`${API}/inventory/disposals/${d.id}/certificate`, "_blank")}>
                <Printer className="h-3.5 w-3.5 mr-1" />Certificate
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-xs">
          <div><span className="text-muted-foreground">Date</span><p className="font-medium mt-0.5">{d.disposalDate}</p></div>
          <div><span className="text-muted-foreground">Type</span><p className="font-medium mt-0.5 capitalize">{d.disposalType}</p></div>
          <div><span className="text-muted-foreground">Branch</span><p className="font-medium mt-0.5">{d.branchName || "Main"}</p></div>
          <div><span className="text-muted-foreground">Status</span><p className="mt-0.5"><StatusBadge status={d.status} /></p></div>
          <div><span className="text-muted-foreground">Disposed By</span><p className="font-medium mt-0.5">{d.disposedBy || "-"}</p></div>
          <div><span className="text-muted-foreground">BMW Category</span><p className="font-medium mt-0.5">{BMW_CATEGORIES.find(c => c.code === d.bmwCategory)?.label || d.bmwCategory || "N/A"}</p></div>
          <div><span className="text-muted-foreground">Write-off Value</span><p className="font-medium mt-0.5 text-red-700">Rs {parseFloat(d.writeOffValue || "0").toLocaleString()}</p></div>
          {d.certificateNumber && <div><span className="text-muted-foreground">Certificate #</span><p className="font-medium mt-0.5">{d.certificateNumber}</p></div>}
          {d.approvedBy && <div><span className="text-muted-foreground">Approved By</span><p className="font-medium mt-0.5">{d.approvedBy}</p></div>}
          {d.approvedAt && <div><span className="text-muted-foreground">Approved On</span><p className="font-medium mt-0.5">{new Date(d.approvedAt).toLocaleDateString()}</p></div>}
          {d.rejectedBy && <div><span className="text-muted-foreground">Rejected By</span><p className="font-medium mt-0.5 text-red-700">{d.rejectedBy}</p></div>}
          {d.rejectionReason && <div className="col-span-2"><span className="text-muted-foreground">Rejection Reason</span><p className="font-medium mt-0.5 text-red-700">{d.rejectionReason}</p></div>}
        </div>

        {d.remarks && <div className="bg-muted/20 rounded-lg p-3 text-xs"><span className="text-muted-foreground">Remarks:</span> {d.remarks}</div>}

        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th>
              <th className="p-2.5">Expiry</th><th className="p-2.5 text-right">Qty</th>
              <th className="p-2.5 text-right">Value</th><th className="p-2.5">Reason</th><th className="p-2.5">BMW Cat.</th>
            </tr></thead>
            <tbody>
              {items.map((it: any, idx: number) => (
                <tr key={idx} className="border-b last:border-0">
                  <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                  <td className="p-2.5 font-medium">{it.itemName}</td>
                  <td className="p-2.5 text-xs font-mono">{it.batchNo || "-"}</td>
                  <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                  <td className="p-2.5 text-right">{it.qty}</td>
                  <td className="p-2.5 text-right text-xs">Rs {(it.qty * parseFloat(it.unitCost || "0")).toFixed(2)}</td>
                  <td className="p-2.5 text-xs">{it.reason}</td>
                  <td className="p-2.5 text-xs">{BMW_CATEGORIES.find(c => c.code === it.bmwCategory)?.label?.split(" - ")[0] || it.bmwCategory || "-"}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="bg-muted/30 font-medium">
              <td colSpan={4} className="p-2.5 text-right text-xs">Total Write-off</td>
              <td className="p-2.5 text-right">{items.reduce((s: number, it: any) => s + it.qty, 0)}</td>
              <td className="p-2.5 text-right text-red-700">Rs {parseFloat(d.writeOffValue || "0").toLocaleString()}</td>
              <td colSpan={2}></td>
            </tr></tfoot>
          </table>
        </div>

        {d.status === "pending" && (
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => approveMutation.mutate({ id: d.id, approvedBy: "Branch Manager" })}>
              <CheckCircle className="h-3.5 w-3.5 mr-1" />Approve & Write-off
            </Button>
            <Button size="sm" variant="destructive" onClick={() => {
              const reason = prompt("Rejection reason (optional):");
              rejectMutation.mutate({ id: d.id, rejectedBy: "Branch Manager", rejectionReason: reason || undefined });
            }}>
              <XCircle className="h-3.5 w-3.5 mr-1" />Reject
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Disposal Note</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Cancel</Button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
          <div>
            <Label className="text-xs">Disposal Date</Label>
            <Input type="date" value={form.disposalDate} onChange={e => setForm({ ...form, disposalDate: e.target.value })} className="h-9 text-sm" />
          </div>
          <div>
            <Label className="text-xs">Disposal Type</Label>
            <Select value={form.disposalType} onValueChange={v => setForm({ ...form, disposalType: v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {DISPOSAL_TYPES.map(dt => <SelectItem key={dt.code} value={dt.code}>{dt.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId || "none"} onValueChange={v => setForm({ ...form, branchId: v === "none" ? "" : v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">-- Main Store --</SelectItem>
                {branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">BMW Category (per BMW Rules 2016)</Label>
            <Select value={form.bmwCategory || "none"} onValueChange={v => setForm({ ...form, bmwCategory: v === "none" ? "" : v })}>
              <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="Select BMW category" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">-- Not Applicable --</SelectItem>
                {BMW_CATEGORIES.map(c => <SelectItem key={c.code} value={c.code}>{c.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Disposed By</Label>
            <Input value={form.disposedBy} onChange={e => setForm({ ...form, disposedBy: e.target.value })} placeholder="Name of person disposing" className="h-9 text-sm" />
          </div>
          <div>
            <Label className="text-xs">Remarks</Label>
            <Input value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} placeholder="Optional notes" className="h-9 text-sm" />
          </div>
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-3">Items for Disposal</h4>
          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search stock items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => setItemSearch(code)} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredStock.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-56 overflow-y-auto">
                {filteredStock.map((s: any) => (
                  <div key={`${s.itemId}-${s.batchNo}`} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => addItemFromStock(s)}>
                    <div className="flex-1">
                      <span className="font-mono text-muted-foreground mr-2">{s.itemCode}</span>
                      <span>{s.itemName}</span>
                    </div>
                    <div className="flex items-center gap-3 text-muted-foreground">
                      {s.batchNo && <span className="font-mono">{s.batchNo}</span>}
                      {s.expiryDate && <span className={new Date(s.expiryDate) < new Date() ? "text-red-600 font-semibold" : ""}>{s.expiryDate}</span>}
                      <span>Qty: {s.currentQty}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {dispItems.length > 0 ? (
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5">Expiry</th>
                <th className="p-2.5 text-right">Qty</th><th className="p-2.5 text-right">Unit Cost</th>
                <th className="p-2.5 text-right">Value</th><th className="p-2.5">Reason</th><th className="p-2.5">BMW Cat.</th><th className="p-2.5 w-8"></th>
              </tr></thead>
              <tbody>
                {dispItems.map((it, idx) => (
                  <tr key={idx} className="border-b last:border-0">
                    <td className="p-2.5 font-medium text-xs">{it.itemName}</td>
                    <td className="p-2.5 font-mono text-xs">{it.batchNo || "-"}</td>
                    <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                    <td className="p-2.5"><Input type="number" min={1} value={it.qty} onChange={e => updateDispItem(idx, "qty", parseInt(e.target.value) || 1)} className="w-20 h-7 text-xs text-right" /></td>
                    <td className="p-2.5 text-right text-xs">Rs {parseFloat(it.unitCost).toFixed(2)}</td>
                    <td className="p-2.5 text-right text-xs text-red-700">Rs {(it.qty * parseFloat(it.unitCost)).toFixed(2)}</td>
                    <td className="p-2.5"><Input value={it.reason} onChange={e => updateDispItem(idx, "reason", e.target.value)} placeholder="Reason..." className="h-7 text-xs w-40" /></td>
                    <td className="p-2.5">
                      <Select value={it.bmwCategory || "none"} onValueChange={v => updateDispItem(idx, "bmwCategory", v === "none" ? "" : v)}>
                        <SelectTrigger className="h-7 text-xs w-28"><SelectValue placeholder="BMW" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">N/A</SelectItem>
                          {BMW_CATEGORIES.map(c => <SelectItem key={c.code} value={c.code}>{c.label.split(" - ")[0]}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className="p-2.5"><button onClick={() => setDispItems(prev => prev.filter((_, i) => i !== idx))} className="text-red-500 hover:text-red-700"><X className="h-3.5 w-3.5" /></button></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr className="bg-muted/30 font-medium">
                <td colSpan={3} className="p-2.5 text-right text-xs">Total Write-off</td>
                <td className="p-2.5 text-right">{dispItems.reduce((s, it) => s + it.qty, 0)}</td>
                <td className="p-2.5"></td>
                <td className="p-2.5 text-right text-red-700 font-bold">Rs {totalWriteOff.toFixed(2)}</td>
                <td colSpan={3}></td>
              </tr></tfoot>
            </table>
          </div>
        ) : (
          <div className="border rounded-lg p-8 text-center text-muted-foreground text-sm">Search and add stock items for disposal above</div>
        )}

        <div className="flex items-center gap-2 pt-2">
          <Button disabled={dispItems.length === 0 || !form.disposedBy || createMutation.isPending} onClick={() => {
            createMutation.mutate({
              ...form,
              branchId: form.branchId ? parseInt(form.branchId) : undefined,
              bmwCategory: form.bmwCategory || undefined,
              items: dispItems,
            });
          }}>
            {createMutation.isPending ? "Creating..." : "Submit for Approval"}
          </Button>
          <span className="text-xs text-muted-foreground">Requires branch manager approval for financial write-off</span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-base font-semibold">Disposal Notes</h3>
          <span className="text-xs text-muted-foreground">({disposals.length} records)</span>
        </div>
        <Button size="sm" className="h-8 text-xs" onClick={() => { resetForm(); setView("create"); }}><Plus className="h-3.5 w-3.5 mr-1" />New Disposal</Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Disposal #</th><th className="p-3">Date</th><th className="p-3">Type</th>
            <th className="p-3">Branch</th><th className="p-3">BMW Cat.</th>
            <th className="p-3 text-right">Items</th><th className="p-3 text-right">Write-off</th>
            <th className="p-3">Status</th><th className="p-3">Certificate</th>
          </tr></thead>
          <tbody>
            {disposals.map((d: any) => (
              <tr key={d.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => { authFetch(`${API}/inventory/disposals/${d.id}`).then(r => r.json()).then(data => { setDetailData(data); setView("detail"); }); }}>
                <td className="p-3 font-mono text-xs font-medium">{d.disposalNumber}</td>
                <td className="p-3 text-xs">{d.disposalDate}</td>
                <td className="p-3">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                    d.disposalType === "expired" ? "bg-red-100 text-red-800" :
                    d.disposalType === "damaged" ? "bg-orange-100 text-orange-800" :
                    d.disposalType === "recalled" ? "bg-purple-100 text-purple-800" :
                    "bg-gray-100 text-gray-800"
                  }`}>{d.disposalType}</span>
                </td>
                <td className="p-3 text-xs">{d.branchName || "Main"}</td>
                <td className="p-3 text-xs">{BMW_CATEGORIES.find(c => c.code === d.bmwCategory)?.label?.split(" -")[0] || "-"}</td>
                <td className="p-3 text-right text-xs">{(d.items || []).length}</td>
                <td className="p-3 text-right text-xs text-red-700 font-medium">Rs {parseFloat(d.writeOffValue || "0").toLocaleString()}</td>
                <td className="p-3"><StatusBadge status={d.status} /></td>
                <td className="p-3 text-xs font-mono">{d.certificateNumber || "-"}</td>
              </tr>
            ))}
            {disposals.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-muted-foreground">No disposal records. Create one to begin tracking write-offs.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ────────── Reports Tab ──────────


export default DisposalTab;
