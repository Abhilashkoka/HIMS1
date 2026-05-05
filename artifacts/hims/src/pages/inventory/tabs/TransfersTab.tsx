import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { Truck, Plus, Search, ChevronRight, CheckCircle, XCircle, Eye, ArrowLeft, X } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { API, useFetch, StatusBadge } from '../_shared';
function TransfersTab() {
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: transfers = [] } = useFetch<any[]>(["inv-transfers", statusFilter], `/inventory/transfers${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const [view, setView] = useState<"list" | "create" | "detail">("list");
  const [detailTransfer, setDetailTransfer] = useState<any>(null);
  const [itemSearch, setItemSearch] = useState("");
  const qc = useQueryClient();

  const [form, setForm] = useState({ fromBranchId: "", toBranchId: "", transferType: "push" as "push" | "request", transferDate: new Date().toISOString().split("T")[0], requestedBy: "", remarks: "" });
  const [lineItems, setLineItems] = useState<{ itemId: number; itemName: string; qty: number; batchNo: string; expiryDate: string }[]>([]);

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/transfers`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-transfers"] }); setView("list"); resetForm(); },
    onError: (err: any) => alert(err.message),
  });

  const actionMutation = useMutation({
    mutationFn: ({ id, action, payload }: { id: number; action: string; payload: any }) =>
      authFetch(`${API}/inventory/transfers/${id}/${action}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error); }); return r.json(); }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-transfers"] });
      qc.invalidateQueries({ queryKey: ["inv-stock"] });
      qc.invalidateQueries({ queryKey: ["inv-ledger"] });
      qc.invalidateQueries({ queryKey: ["inv-stock-summary"] });
      setDetailTransfer(null); setView("list");
    },
    onError: (err: any) => alert(err.message),
  });

  const resetForm = () => {
    setForm({ fromBranchId: "", toBranchId: "", transferType: "push", transferDate: new Date().toISOString().split("T")[0], requestedBy: "", remarks: "" });
    setLineItems([]); setItemSearch("");
  };

  const addItem = (item: any) => {
    if (lineItems.find(i => i.itemId === item.id)) return;
    setLineItems([...lineItems, { itemId: item.id, itemName: item.name, qty: 1, batchNo: "", expiryDate: "" }]);
  };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !lineItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const handleCreate = () => {
    if (!form.fromBranchId || !form.toBranchId || !form.requestedBy || lineItems.length === 0) return;
    createMutation.mutate({
      fromBranchId: parseInt(form.fromBranchId), toBranchId: parseInt(form.toBranchId),
      transferType: form.transferType, transferDate: form.transferDate,
      requestedBy: form.requestedBy, remarks: form.remarks || undefined,
      items: lineItems.map(it => ({
        itemId: it.itemId, itemName: it.itemName, qty: it.qty,
        batchNo: it.batchNo || undefined, expiryDate: it.expiryDate || undefined,
      })),
    });
  };

  const openDetail = (t: any) => { setDetailTransfer(t); setView("detail"); };

  const statusFlow: Record<string, string> = { requested: "Pending Approval", approved: "Ready to Dispatch", dispatched: "In Transit", received: "Completed", rejected: "Rejected" };

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Stock Transfer</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); resetForm(); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="flex gap-2 mb-2">
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${form.transferType === "push" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setForm({ ...form, transferType: "push" })}>Push Stock (Central to Branch)</button>
          <button className={`px-3 py-1.5 text-xs font-medium rounded border ${form.transferType === "request" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`} onClick={() => setForm({ ...form, transferType: "request" })}>Request Stock (Branch Request)</button>
        </div>

        {form.transferType === "push" && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">
            Push transfers from central store are auto-approved. Select source and destination branches, then dispatch.
          </div>
        )}
        {form.transferType === "request" && (
          <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
            Branch requests require approval from the source branch before dispatch.
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">From Branch (Source) *</Label>
            <Select value={form.fromBranchId} onValueChange={v => setForm({ ...form, fromBranchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select source branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}{b.isCentralWarehouse ? " (Central)" : ""}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">To Branch (Destination) *</Label>
            <Select value={form.toBranchId} onValueChange={v => setForm({ ...form, toBranchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select destination branch" /></SelectTrigger>
              <SelectContent>{branches.filter((b: any) => String(b.id) !== form.fromBranchId).map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}{b.isCentralWarehouse ? " (Central)" : ""}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">{form.transferType === "push" ? "Initiated By" : "Requested By"} *</Label>
            <Input value={form.requestedBy} onChange={e => setForm({ ...form, requestedBy: e.target.value })} className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Transfer Date *</Label>
            <Input type="date" value={form.transferDate} onChange={e => setForm({ ...form, transferDate: e.target.value })} className="mt-1" />
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" />
        </div>

        <div className="border-t pt-4">
          <h4 className="text-sm font-semibold mb-3">Items to Transfer ({lineItems.length})</h4>
          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { addItem(match); }
                else { setItemSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredSearchItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredSearchItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addItem(it); setItemSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                    <span className="text-muted-foreground">{it.unitOfMeasure}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {lineItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th><th className="p-2.5">Batch</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {lineItems.map((it, idx) => (
                    <tr key={it.itemId} className="border-b last:border-0">
                      <td className="p-2.5 font-medium text-xs">{it.itemName}</td>
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.qty} min={1} onChange={e => { const items = [...lineItems]; items[idx].qty = Math.max(1, parseInt(e.target.value) || 1); setLineItems(items); }} className="w-20 h-7 text-xs text-right ml-auto" />
                      </td>
                      <td className="p-2.5">
                        <Input value={it.batchNo} onChange={e => { const items = [...lineItems]; items[idx].batchNo = e.target.value; setLineItems(items); }} className="w-28 h-7 text-xs" placeholder="Optional" />
                      </td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => setLineItems(lineItems.filter((_, i) => i !== idx))}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); resetForm(); }}>Cancel</Button>
          <Button onClick={handleCreate} disabled={!form.fromBranchId || !form.toBranchId || !form.requestedBy || lineItems.length === 0 || createMutation.isPending}>
            {createMutation.isPending ? "Creating..." : `Create ${form.transferType === "push" ? "Push" : "Request"} Transfer`}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "detail" && detailTransfer) {
    const t = detailTransfer;
    const items = (t.items || []) as any[];
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Transfer: {t.transferNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); setDetailTransfer(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-4 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">From</span><span className="font-medium">{t.fromBranchName}</span></div>
          <div><span className="text-xs text-muted-foreground block">To</span><span className="font-medium">{t.toBranchName}</span></div>
          <div><span className="text-xs text-muted-foreground block">Type</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${t.transferType === "push" ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-700"}`}>{t.transferType === "push" ? "Push (Central)" : "Request"}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={t.status} /></div>
          <div><span className="text-xs text-muted-foreground block">Transfer Date</span>{t.transferDate}</div>
          <div><span className="text-xs text-muted-foreground block">Requested By</span>{t.requestedBy || "-"}</div>
          {t.approvedBy && <div><span className="text-xs text-muted-foreground block">Approved By</span>{t.approvedBy}</div>}
          {t.dispatchedBy && <div><span className="text-xs text-muted-foreground block">Dispatched By</span>{t.dispatchedBy}</div>}
          {t.receivedBy && <div><span className="text-xs text-muted-foreground block">Received By</span>{t.receivedBy}</div>}
          {t.rejectionReason && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Rejection Reason</span><span className="text-red-600">{t.rejectionReason}</span></div>}
          {t.remarks && <div className="col-span-4"><span className="text-xs text-muted-foreground block">Remarks</span>{t.remarks}</div>}
        </div>

        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span>Workflow: </span>
          {["requested", "approved", "dispatched", "received"].map((s, idx) => (
            <span key={s} className="flex items-center gap-1">
              {idx > 0 && <ChevronRight className="h-3 w-3" />}
              <span className={`px-2 py-0.5 rounded ${t.status === s ? "bg-primary text-primary-foreground font-medium" : t.status === "rejected" && s === "requested" ? "bg-red-100 text-red-700" : ["requested", "approved", "dispatched", "received"].indexOf(t.status) > idx ? "bg-green-100 text-green-700" : "bg-muted"}`}>
                {statusFlow[s]}
              </span>
            </span>
          ))}
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-2">Transfer Items ({items.length})</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">#</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th>
                <th className="p-2.5">Batch</th><th className="p-2.5">Expiry</th>
              </tr></thead>
              <tbody>
                {items.map((it: any, idx: number) => (
                  <tr key={idx} className="border-b last:border-0">
                    <td className="p-2.5 text-xs text-muted-foreground">{idx + 1}</td>
                    <td className="p-2.5 font-medium">{it.itemName}</td>
                    <td className="p-2.5 text-right font-medium">{it.qty}</td>
                    <td className="p-2.5 font-mono text-xs">{it.batchNo || "-"}</td>
                    <td className="p-2.5 text-xs">{it.expiryDate || "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {t.status !== "received" && t.status !== "rejected" && (
          <div className="flex justify-end gap-2 border-t pt-4">
            {t.status === "requested" && (
              <>
                <Button variant="outline" className="text-red-600 border-red-200" onClick={() => {
                  const reason = prompt("Rejection reason:");
                  if (reason) actionMutation.mutate({ id: t.id, action: "reject", payload: { rejectedBy: "Admin", reason } });
                }} disabled={actionMutation.isPending}><XCircle className="h-3.5 w-3.5 mr-1" />Reject</Button>
                <Button onClick={() => actionMutation.mutate({ id: t.id, action: "approve", payload: { approvedBy: "Admin" } })} disabled={actionMutation.isPending}>
                  <CheckCircle className="h-3.5 w-3.5 mr-1" />{actionMutation.isPending ? "Processing..." : "Approve Request"}
                </Button>
              </>
            )}
            {t.status === "approved" && (
              <Button onClick={() => actionMutation.mutate({ id: t.id, action: "dispatch", payload: { dispatchedBy: "Store Keeper" } })} disabled={actionMutation.isPending}>
                <Truck className="h-3.5 w-3.5 mr-1" />{actionMutation.isPending ? "Processing..." : "Mark as Dispatched"}
              </Button>
            )}
            {t.status === "dispatched" && (
              <Button onClick={() => actionMutation.mutate({ id: t.id, action: "receive", payload: { receivedBy: "Branch Store" } })} disabled={actionMutation.isPending}>
                <CheckCircle className="h-3.5 w-3.5 mr-1" />{actionMutation.isPending ? "Processing..." : "Confirm Received"}
              </Button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{transfers.length} transfers</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="requested">Requested</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="dispatched">Dispatched</SelectItem>
              <SelectItem value="received">Received</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
          <Plus className="h-3.5 w-3.5 mr-1" />New Transfer
        </Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Transfer #</th><th className="p-3">Type</th><th className="p-3">From</th><th className="p-3">To</th>
            <th className="p-3">Date</th><th className="p-3">Items</th><th className="p-3">Status</th>
            <th className="p-3">Requested By</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {transfers.length === 0 && <tr><td colSpan={9} className="p-8 text-center text-muted-foreground">No transfers</td></tr>}
            {transfers.map((t: any) => (
              <tr key={t.id} className="border-b last:border-0 hover:bg-muted/30 cursor-pointer" onClick={() => openDetail(t)}>
                <td className="p-3 font-mono text-xs">{t.transferNumber}</td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${t.transferType === "push" ? "bg-blue-100 text-blue-700" : "bg-amber-100 text-amber-700"}`}>
                    {t.transferType === "push" ? "Push" : "Request"}
                  </span>
                </td>
                <td className="p-3">{t.fromBranchName}</td>
                <td className="p-3">{t.toBranchName}</td>
                <td className="p-3 text-xs">{t.transferDate}</td>
                <td className="p-3">{(t.items || []).length} items</td>
                <td className="p-3"><StatusBadge status={t.status} /></td>
                <td className="p-3 text-xs">{t.requestedBy || "-"}</td>
                <td className="p-3" onClick={e => e.stopPropagation()}>
                  <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openDetail(t)}><Eye className="h-3 w-3" /></Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}



export default TransfersTab;
