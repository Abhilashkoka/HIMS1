import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  RotateCcw, Search, ScanBarcode, Eye, Package, Trash2,
  CheckCircle, XCircle, AlertTriangle, Clock, ArrowRight,
  Shield, Plus, Minus, FileText, BarChart3
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Failed"); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };

type ReturnTab = "counter" | "ipd" | "history" | "reports";

const RETURN_TYPE_LABELS: Record<string, string> = {
  patient_return: "Patient Return",
  IPD_discharge_return: "IPD Discharge",
  expired_return: "Expired",
  vendor_return: "Vendor Return",
  damaged_return: "Damaged",
};

const RETURN_TYPE_COLORS: Record<string, string> = {
  patient_return: "bg-blue-100 text-blue-700",
  IPD_discharge_return: "bg-purple-100 text-purple-700",
  expired_return: "bg-red-100 text-red-700",
  vendor_return: "bg-amber-100 text-amber-700",
  damaged_return: "bg-orange-100 text-orange-700",
};

const CONDITION_COLORS: Record<string, string> = {
  good: "bg-green-100 text-green-700",
  opened: "bg-amber-100 text-amber-700",
  damaged: "bg-red-100 text-red-700",
  expired: "bg-gray-100 text-gray-700",
};

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-amber-100 text-amber-700",
  approved: "bg-blue-100 text-blue-700",
  completed: "bg-green-100 text-green-700",
  rejected: "bg-red-100 text-red-700",
};

const STOCK_ACTION_LABELS: Record<string, string> = {
  reinstate: "Reinstate to Stock",
  quarantine: "Quarantine",
  dispose: "Dispose",
};

export default function PharmacyReturns() {
  const [tab, setTab] = useState<ReturnTab>("counter");

  const { data: stats } = useQuery({
    queryKey: ["return-stats"],
    queryFn: () => apiFetch("/pharmacy/returns/stats/summary"),
  });

  const TABS: { id: ReturnTab; label: string; icon: any }[] = [
    { id: "counter", label: "Return Counter", icon: RotateCcw },
    { id: "ipd", label: "IPD Discharge Return", icon: Package },
    { id: "history", label: "Return History", icon: Clock },
    { id: "reports", label: "Reports", icon: BarChart3 },
  ];

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-6 gap-3">
          <StatCard label="Today's Returns" value={stats.today_returns} icon={RotateCcw} />
          <StatCard label="Today's Refunds" value={`Rs. ${parseFloat(stats.today_refunds || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`} icon={FileText} />
          <StatCard label="Pending" value={stats.pending_returns} icon={Clock} />
          <StatCard label="Reinstated" value={stats.reinstated} icon={CheckCircle} color="text-green-600" />
          <StatCard label="Quarantined" value={stats.quarantined} icon={Shield} color="text-amber-600" />
          <StatCard label="Disposed" value={stats.disposed} icon={Trash2} color="text-red-600" />
        </div>
      )}

      <div className="flex gap-1 border-b">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`px-4 py-2 text-sm font-medium border-b-2 transition-all flex items-center gap-1.5 ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "counter" && <ReturnCounter />}
      {tab === "ipd" && <IpdDischargeReturn />}
      {tab === "history" && <ReturnHistory />}
      {tab === "reports" && <ReturnReports />}
    </div>
  );
}

function StatCard({ label, value, icon: Icon, color }: { label: string; value: any; icon: any; color?: string }) {
  return (
    <div className="border rounded-lg p-3 bg-background">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{label}</p>
        <Icon className={`h-4 w-4 ${color || 'text-muted-foreground'}`} />
      </div>
      <p className="text-lg font-bold mt-1">{value}</p>
    </div>
  );
}

// ===================== RETURN COUNTER =====================

function ReturnCounter() {
  const [billSearch, setBillSearch] = useState("");
  const [lookupBill, setLookupBill] = useState<any>(null);
  const [lookupError, setLookupError] = useState("");
  const [returnItems, setReturnItems] = useState<any[]>([]);
  const [refundMode, setRefundMode] = useState("cash");
  const [returnReason, setReturnReason] = useState("");
  const [approvedBy, setApprovedBy] = useState("");
  const [showSuccess, setShowSuccess] = useState<any>(null);
  const [manualMode, setManualMode] = useState(false);
  const [returnType, setReturnType] = useState("patient_return");
  const qc = useQueryClient();
  const { toast } = useToast();

  const lookupBillFn = async () => {
    if (!billSearch.trim()) return;
    setLookupError("");
    try {
      const data = await apiFetch(`/pharmacy/returns/lookup-bill/${encodeURIComponent(billSearch.trim())}`);
      setLookupBill(data);
      const items = typeof data.items === 'string' ? JSON.parse(data.items) : data.items || [];
      setReturnItems(items.map((it: any) => ({
        drug_name: it.drug_name || it.brand_name || '',
        generic_name: it.generic_name || '',
        drug_id: it.drug_id,
        batch_no: it.batch_no || '',
        expiry: it.expiry || '',
        qty_original: it.qty || 0,
        qty_returned: 0,
        mrp: parseFloat(it.mrp) || 0,
        refund_line_total: 0,
        reason: '',
        condition: 'good' as string,
        selected: false,
      })));
    } catch (e: any) {
      setLookupError(e.message || "Bill not found");
      setLookupBill(null);
      setReturnItems([]);
    }
  };

  const addManualItem = () => {
    setReturnItems([...returnItems, {
      drug_name: '', generic_name: '', drug_id: null, batch_no: '', expiry: '',
      qty_original: 0, qty_returned: 1, mrp: 0, refund_line_total: 0,
      reason: '', condition: 'good', selected: true,
    }]);
  };

  const updateItem = (idx: number, field: string, val: any) => {
    const updated = [...returnItems];
    (updated[idx] as any)[field] = val;
    if (field === 'qty_returned' || field === 'mrp') {
      updated[idx].refund_line_total = updated[idx].qty_returned * updated[idx].mrp;
    }
    if (field === 'selected' && val) {
      if (!updated[idx].qty_returned) updated[idx].qty_returned = 1;
      updated[idx].refund_line_total = updated[idx].qty_returned * updated[idx].mrp;
    }
    setReturnItems(updated);
  };

  const selectedItems = returnItems.filter(it => it.selected && it.qty_returned > 0);
  const totalRefund = selectedItems.reduce((s, it) => s + it.refund_line_total, 0);

  const createReturn = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/returns", data),
    onSuccess: (data) => {
      setShowSuccess(data);
      setBillSearch("");
      setLookupBill(null);
      setReturnItems([]);
      setReturnReason("");
      setApprovedBy("");
      qc.invalidateQueries({ queryKey: ["return-stats"] });
      qc.invalidateQueries({ queryKey: ["pharmacy-returns"] });
      toast({ title: `Return processed: ${data.return_number}` });
    },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const handleSubmit = () => {
    if (selectedItems.length === 0 || !approvedBy) return;
    createReturn.mutate({
      return_type: returnType,
      original_bill_id: lookupBill?.id,
      original_bill_number: lookupBill?.bill_number || lookupBill?.transaction_number,
      patient_id: lookupBill?.patient_id,
      items: selectedItems.map(it => ({
        drug_name: it.drug_name,
        generic_name: it.generic_name,
        drug_id: it.drug_id,
        batch_no: it.batch_no,
        expiry: it.expiry,
        qty_returned: it.qty_returned,
        mrp: it.mrp,
        refund_line_total: it.refund_line_total,
        reason: it.reason || returnReason,
        condition: it.condition,
      })),
      total_refund_amount: totalRefund,
      refund_mode: refundMode,
      return_reason: returnReason,
      approved_by: approvedBy,
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex-1 flex gap-2">
          <div className="relative flex-1">
            <ScanBarcode className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-10 h-9 text-sm" placeholder="Scan or enter original bill / invoice number..."
              value={billSearch} onChange={e => setBillSearch(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && lookupBillFn()}
              data-testid="return-bill-search" />
          </div>
          <Button size="sm" onClick={lookupBillFn} data-testid="btn-lookup-bill">
            <Search className="h-4 w-4 mr-1" />Lookup
          </Button>
        </div>
        <div className="border-l pl-3">
          <Button variant="outline" size="sm" onClick={() => { setManualMode(!manualMode); setLookupBill(null); setReturnItems([]); }}
            data-testid="btn-manual-return">
            {manualMode ? "Bill Lookup Mode" : "Manual Return"}
          </Button>
        </div>
      </div>

      {lookupError && (
        <div className="border border-red-200 bg-red-50 rounded-lg p-3 flex items-center gap-2 text-sm text-red-700">
          <XCircle className="h-4 w-4 flex-shrink-0" />{lookupError}
        </div>
      )}

      {manualMode && (
        <div className="border rounded-lg p-4 bg-muted/20 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Manual Return Entry</p>
            <select className="border rounded-md px-2 py-1 text-sm bg-background" value={returnType} onChange={e => setReturnType(e.target.value)} data-testid="select-return-type">
              <option value="patient_return">Patient Return</option>
              <option value="expired_return">Expired Return</option>
              <option value="vendor_return">Vendor Return</option>
              <option value="damaged_return">Damaged Return</option>
            </select>
          </div>
          <Button variant="outline" size="sm" onClick={addManualItem} data-testid="btn-add-manual-item"><Plus className="h-4 w-4 mr-1" />Add Item</Button>
        </div>
      )}

      {lookupBill && (
        <div className="border rounded-lg p-3 bg-blue-50 text-sm">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-semibold">Bill: {lookupBill.bill_number || lookupBill.transaction_number}</p>
              <p className="text-xs text-muted-foreground">
                {lookupBill.patient_name || lookupBill.customer_name || 'Walk-in'}
                {' | '}Date: {new Date(lookupBill.created_at).toLocaleDateString()}
                {' | '}Amount: Rs. {parseFloat(lookupBill.net_amount).toFixed(2)}
              </p>
            </div>
            <span className={`text-xs px-2 py-0.5 rounded ${lookupBill.source === 'pos' ? 'bg-green-100 text-green-700' : 'bg-blue-100 text-blue-700'}`}>
              {lookupBill.source === 'pos' ? 'POS Invoice' : 'Pharmacy Bill'}
            </span>
          </div>
        </div>
      )}

      {(returnItems.length > 0 || manualMode) && (
        <div className="border rounded-lg overflow-hidden">
          <div className="p-3 border-b bg-muted/30 flex items-center justify-between">
            <span className="font-semibold text-sm">Return Items</span>
            <span className="text-xs text-muted-foreground">{selectedItems.length} selected for return</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-muted/30">
                <tr>
                  {!manualMode && <th className="p-2 w-8"></th>}
                  <th className="text-left p-2">Drug</th>
                  <th className="text-center p-2 w-16">Orig Qty</th>
                  <th className="text-center p-2 w-20">Return Qty</th>
                  <th className="text-right p-2 w-16">MRP</th>
                  <th className="text-center p-2 w-24">Condition</th>
                  <th className="text-left p-2 w-28">Reason</th>
                  <th className="text-center p-2 w-24">Stock Action</th>
                  <th className="text-right p-2 w-20">Refund</th>
                  {manualMode && <th className="w-8"></th>}
                </tr>
              </thead>
              <tbody className="divide-y">
                {returnItems.map((item, idx) => {
                  const stockAction = item.condition === 'expired' ? 'Dispose' : item.condition === 'damaged' || item.condition === 'opened' ? 'Quarantine' : 'Reinstate';
                  const stockColor = item.condition === 'expired' ? 'text-red-600' : item.condition === 'good' ? 'text-green-600' : 'text-amber-600';
                  return (
                    <tr key={idx} className={item.selected ? 'bg-blue-50/50' : ''} data-testid={`return-item-${idx}`}>
                      {!manualMode && (
                        <td className="p-2 text-center">
                          <input type="checkbox" checked={item.selected} onChange={e => updateItem(idx, 'selected', e.target.checked)} />
                        </td>
                      )}
                      <td className="p-2">
                        {manualMode ? (
                          <Input className="h-6 text-xs" placeholder="Drug name" value={item.drug_name} onChange={e => updateItem(idx, 'drug_name', e.target.value)} />
                        ) : (
                          <div>
                            <p className="font-medium">{item.drug_name}</p>
                            {item.generic_name && <p className="text-muted-foreground">{item.generic_name}</p>}
                          </div>
                        )}
                      </td>
                      <td className="p-2 text-center">{item.qty_original || '-'}</td>
                      <td className="p-2 text-center">
                        <Input className="w-14 h-6 text-xs text-center mx-auto" type="number" min={0}
                          max={item.qty_original || 999} value={item.qty_returned}
                          onChange={e => updateItem(idx, 'qty_returned', Math.min(parseInt(e.target.value) || 0, item.qty_original || 999))} />
                      </td>
                      <td className="p-2 text-right">
                        {manualMode ? (
                          <Input className="w-16 h-6 text-xs text-right" type="number" value={item.mrp} onChange={e => updateItem(idx, 'mrp', parseFloat(e.target.value) || 0)} />
                        ) : (
                          item.mrp.toFixed(2)
                        )}
                      </td>
                      <td className="p-2 text-center">
                        <select className="border rounded px-1 py-0.5 text-[11px] bg-background" value={item.condition}
                          onChange={e => updateItem(idx, 'condition', e.target.value)}>
                          <option value="good">Good</option>
                          <option value="opened">Opened</option>
                          <option value="damaged">Damaged</option>
                          <option value="expired">Expired</option>
                        </select>
                      </td>
                      <td className="p-2">
                        <Input className="h-6 text-[11px]" placeholder="Reason" value={item.reason} onChange={e => updateItem(idx, 'reason', e.target.value)} />
                      </td>
                      <td className={`p-2 text-center text-[11px] font-medium ${stockColor}`}>{stockAction}</td>
                      <td className="p-2 text-right font-medium">{item.refund_line_total.toFixed(2)}</td>
                      {manualMode && (
                        <td className="p-2"><button className="text-red-400 hover:text-red-600" onClick={() => setReturnItems(returnItems.filter((_, i) => i !== idx))}><Trash2 className="h-3.5 w-3.5" /></button></td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(selectedItems.length > 0 || (manualMode && returnItems.length > 0)) && (
        <div className="grid grid-cols-4 gap-4">
          <div className="space-y-2">
            <Label className="text-xs">Return Reason</Label>
            <Input className="h-8 text-sm" value={returnReason} onChange={e => setReturnReason(e.target.value)} placeholder="Overall reason" data-testid="input-return-reason" />
          </div>
          <div className="space-y-2">
            <Label className="text-xs">Refund Mode</Label>
            <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={refundMode} onChange={e => setRefundMode(e.target.value)} data-testid="select-refund-mode">
              <option value="cash">Cash Refund</option>
              <option value="credit_note">Credit Note</option>
              <option value="bill_adjustment">Bill Adjustment</option>
            </select>
          </div>
          <div className="space-y-2">
            <Label className="text-xs">Approved By</Label>
            <Input className="h-8 text-sm" value={approvedBy} onChange={e => setApprovedBy(e.target.value)} placeholder="Pharmacist name" data-testid="input-approved-by" />
          </div>
          <div className="space-y-2">
            <Label className="text-xs">Total Refund</Label>
            <div className="h-8 flex items-center text-lg font-bold">Rs. {totalRefund.toFixed(2)}</div>
          </div>
        </div>
      )}

      {(selectedItems.length > 0 || (manualMode && returnItems.some(it => it.drug_name && it.qty_returned > 0))) && (
        <Button className="w-full h-10" disabled={!approvedBy || createReturn.isPending} onClick={handleSubmit} data-testid="btn-process-return">
          <RotateCcw className="h-4 w-4 mr-2" />
          {createReturn.isPending ? "Processing..." : `Process Return - Rs. ${totalRefund.toFixed(2)}`}
        </Button>
      )}

      <Dialog open={!!showSuccess} onOpenChange={() => setShowSuccess(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Return Processed</DialogTitle></DialogHeader>
          {showSuccess && (
            <div className="space-y-3 text-sm pt-2">
              <div className="bg-green-50 border border-green-200 rounded-lg p-4 text-center">
                <CheckCircle className="h-10 w-10 text-green-600 mx-auto mb-2" />
                <p className="font-bold text-lg">{showSuccess.return_number}</p>
                <p className="text-muted-foreground">Return successfully processed</p>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div><p className="text-muted-foreground">Type</p><p className="font-medium">{RETURN_TYPE_LABELS[showSuccess.return_type]}</p></div>
                <div><p className="text-muted-foreground">Refund</p><p className="font-medium">Rs. {parseFloat(showSuccess.total_refund_amount).toFixed(2)}</p></div>
                <div><p className="text-muted-foreground">Mode</p><p className="font-medium">{showSuccess.refund_mode?.replace('_', ' ')}</p></div>
                <div><p className="text-muted-foreground">Stock Action</p><p className="font-medium">{STOCK_ACTION_LABELS[showSuccess.stock_action]}</p></div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ===================== IPD DISCHARGE RETURN =====================

function IpdDischargeReturn() {
  const [admissionId, setAdmissionId] = useState("");
  const [ipdItems, setIpdItems] = useState<any[]>([]);
  const [loadError, setLoadError] = useState("");
  const [approvedBy, setApprovedBy] = useState("");
  const [showSuccess, setShowSuccess] = useState<any>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const loadItems = async () => {
    if (!admissionId) return;
    setLoadError("");
    try {
      const data = await apiFetch(`/pharmacy/returns/ipd-items/${admissionId}`);
      if (!data.items.length) { setLoadError("No pharmacy items found for this admission"); return; }
      setIpdItems(data.items.map((it: any) => ({ ...it, qty_returned: 0, condition: 'good', reason: '', selected: false })));
    } catch (e: any) { setLoadError(e.message); }
  };

  const updateItem = (idx: number, field: string, val: any) => {
    const updated = [...ipdItems];
    (updated[idx] as any)[field] = val;
    if (field === 'selected' && val && !updated[idx].qty_returned) {
      updated[idx].qty_returned = updated[idx].qty || 1;
    }
    setIpdItems(updated);
  };

  const selectedItems = ipdItems.filter(it => it.selected && it.qty_returned > 0);
  const totalRefund = selectedItems.reduce((s, it) => s + it.qty_returned * (parseFloat(it.mrp) || 0), 0);

  const createReturn = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/returns", data),
    onSuccess: (data) => {
      setShowSuccess(data);
      setIpdItems([]);
      setAdmissionId("");
      qc.invalidateQueries({ queryKey: ["return-stats"] });
      qc.invalidateQueries({ queryKey: ["pharmacy-returns"] });
      toast({ title: `IPD return processed: ${data.return_number}` });
    },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const handleSubmit = () => {
    if (selectedItems.length === 0 || !approvedBy) return;
    createReturn.mutate({
      return_type: 'IPD_discharge_return',
      admission_id: parseInt(admissionId),
      items: selectedItems.map(it => ({
        drug_name: it.drug_name || it.brand_name,
        generic_name: it.generic_name,
        drug_id: it.drug_id,
        batch_no: it.batch_no,
        qty_returned: it.qty_returned,
        mrp: parseFloat(it.mrp) || 0,
        refund_line_total: it.qty_returned * (parseFloat(it.mrp) || 0),
        reason: it.reason || 'IPD discharge - unused medicines',
        condition: it.condition,
      })),
      total_refund_amount: totalRefund,
      refund_mode: 'bill_adjustment',
      return_reason: 'IPD discharge return',
      approved_by: approvedBy,
    });
  };

  return (
    <div className="space-y-4">
      <div className="border rounded-lg p-4 bg-purple-50/50 space-y-3">
        <div className="flex items-center gap-2">
          <p className="font-semibold text-sm flex-1">IPD Discharge Return Checklist</p>
        </div>
        <p className="text-xs text-muted-foreground">Enter the IPD admission ID to load all pharmacy items issued during the stay. Select items being returned at discharge.</p>
        <div className="flex gap-2">
          <Input className="h-8 w-48 text-sm" placeholder="Admission ID" type="number" value={admissionId} onChange={e => setAdmissionId(e.target.value)} data-testid="input-admission-id" />
          <Button size="sm" onClick={loadItems} data-testid="btn-load-ipd-items">
            <Search className="h-4 w-4 mr-1" />Load Items
          </Button>
        </div>
        {loadError && <p className="text-xs text-red-600">{loadError}</p>}
      </div>

      {ipdItems.length > 0 && (
        <>
          <div className="border rounded-lg overflow-hidden">
            <div className="p-3 border-b bg-muted/30 flex items-center justify-between">
              <span className="font-semibold text-sm">Issued Items ({ipdItems.length})</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => setIpdItems(ipdItems.map(it => ({ ...it, selected: true, qty_returned: it.qty || 1 })))}>Select All</Button>
                <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => setIpdItems(ipdItems.map(it => ({ ...it, selected: false, qty_returned: 0 })))}>Clear</Button>
              </div>
            </div>
            <table className="w-full text-xs">
              <thead className="bg-muted/30">
                <tr>
                  <th className="p-2 w-8"></th>
                  <th className="text-left p-2">Drug</th>
                  <th className="text-left p-2 w-24">Bill #</th>
                  <th className="text-center p-2 w-16">Issued</th>
                  <th className="text-center p-2 w-20">Return Qty</th>
                  <th className="text-center p-2 w-24">Condition</th>
                  <th className="text-center p-2 w-24">Stock Action</th>
                  <th className="text-right p-2 w-16">MRP</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {ipdItems.map((it, idx) => {
                  const stockAction = it.condition === 'expired' ? 'Dispose' : it.condition !== 'good' ? 'Quarantine' : 'Reinstate';
                  const stockColor = it.condition === 'expired' ? 'text-red-600' : it.condition === 'good' ? 'text-green-600' : 'text-amber-600';
                  return (
                    <tr key={idx} className={it.selected ? 'bg-purple-50/50' : ''}>
                      <td className="p-2 text-center"><input type="checkbox" checked={it.selected} onChange={e => updateItem(idx, 'selected', e.target.checked)} /></td>
                      <td className="p-2"><p className="font-medium">{it.drug_name || it.brand_name}</p></td>
                      <td className="p-2 font-mono text-[10px]">{it.bill_number}</td>
                      <td className="p-2 text-center">{it.qty}</td>
                      <td className="p-2 text-center">
                        <Input className="w-14 h-6 text-xs text-center mx-auto" type="number" min={0} max={it.qty}
                          value={it.qty_returned} onChange={e => updateItem(idx, 'qty_returned', Math.min(parseInt(e.target.value) || 0, it.qty))} />
                      </td>
                      <td className="p-2 text-center">
                        <select className="border rounded px-1 py-0.5 text-[11px] bg-background" value={it.condition} onChange={e => updateItem(idx, 'condition', e.target.value)}>
                          <option value="good">Good</option>
                          <option value="opened">Opened</option>
                          <option value="damaged">Damaged</option>
                          <option value="expired">Expired</option>
                        </select>
                      </td>
                      <td className={`p-2 text-center text-[11px] font-medium ${stockColor}`}>{stockAction}</td>
                      <td className="p-2 text-right">{parseFloat(it.mrp || 0).toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex items-end gap-4">
            <div className="space-y-1.5 flex-1">
              <Label className="text-xs">Approved By (Pharmacist)</Label>
              <Input className="h-8 text-sm" value={approvedBy} onChange={e => setApprovedBy(e.target.value)} placeholder="Pharmacist name" data-testid="ipd-approved-by" />
            </div>
            <div className="text-right">
              <p className="text-xs text-muted-foreground">Total Bill Adjustment</p>
              <p className="text-xl font-bold">Rs. {totalRefund.toFixed(2)}</p>
            </div>
            <Button disabled={selectedItems.length === 0 || !approvedBy || createReturn.isPending} onClick={handleSubmit} data-testid="btn-process-ipd-return">
              {createReturn.isPending ? "Processing..." : "Process IPD Return"}
            </Button>
          </div>
        </>
      )}

      <Dialog open={!!showSuccess} onOpenChange={() => setShowSuccess(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>IPD Return Processed</DialogTitle></DialogHeader>
          {showSuccess && (
            <div className="space-y-3 text-sm pt-2 text-center">
              <CheckCircle className="h-10 w-10 text-green-600 mx-auto" />
              <p className="font-bold text-lg">{showSuccess.return_number}</p>
              <p className="text-muted-foreground">Bill adjustment: Rs. {parseFloat(showSuccess.total_refund_amount).toFixed(2)}</p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ===================== RETURN HISTORY =====================

function ReturnHistory() {
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [showDetail, setShowDetail] = useState<any>(null);

  const { data: returns, isLoading } = useQuery({
    queryKey: ["pharmacy-returns", typeFilter, statusFilter],
    queryFn: () => {
      let url = "/pharmacy/returns?";
      if (typeFilter) url += `return_type=${typeFilter}&`;
      if (statusFilter) url += `status=${statusFilter}&`;
      return apiFetch(url);
    },
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
          <option value="">All Types</option>
          {Object.entries(RETURN_TYPE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
          <option value="">All Status</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="completed">Completed</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Return #</th>
              <th className="text-left p-2.5 font-medium">Type</th>
              <th className="text-left p-2.5 font-medium">Original Bill</th>
              <th className="text-left p-2.5 font-medium">Patient</th>
              <th className="text-right p-2.5 font-medium">Refund</th>
              <th className="text-center p-2.5 font-medium">Mode</th>
              <th className="text-center p-2.5 font-medium">Stock</th>
              <th className="text-center p-2.5 font-medium">Status</th>
              <th className="text-left p-2.5 font-medium">Date</th>
              <th className="text-center p-2.5 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={10} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !returns || returns.length === 0 ? (
              <tr><td colSpan={10} className="p-8 text-center text-muted-foreground">No returns found</td></tr>
            ) : (
              returns.map((ret: any) => (
                <tr key={ret.id} className="hover:bg-muted/30">
                  <td className="p-2.5 font-mono text-xs">{ret.return_number}</td>
                  <td className="p-2.5"><span className={`text-xs px-1.5 py-0.5 rounded ${RETURN_TYPE_COLORS[ret.return_type] || 'bg-gray-100'}`}>{RETURN_TYPE_LABELS[ret.return_type]}</span></td>
                  <td className="p-2.5 font-mono text-xs">{ret.original_bill_number || '-'}</td>
                  <td className="p-2.5">{ret.patient_name || '-'}</td>
                  <td className="p-2.5 text-right font-semibold">Rs. {parseFloat(ret.total_refund_amount).toFixed(2)}</td>
                  <td className="p-2.5 text-center text-xs">{ret.refund_mode?.replace('_', ' ')}</td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-1.5 py-0.5 rounded ${ret.stock_action === 'reinstate' ? 'bg-green-100 text-green-700' : ret.stock_action === 'dispose' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>
                      {ret.stock_action}
                    </span>
                  </td>
                  <td className="p-2.5 text-center"><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[ret.status] || 'bg-gray-100'}`}>{ret.status}</span></td>
                  <td className="p-2.5 text-xs text-muted-foreground">{new Date(ret.created_at).toLocaleDateString()}</td>
                  <td className="p-2.5 text-center">
                    <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setShowDetail(ret)}><Eye className="h-3 w-3" /></Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={!!showDetail} onOpenChange={() => setShowDetail(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Return Details</DialogTitle></DialogHeader>
          {showDetail && <ReturnDetail ret={showDetail} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReturnDetail({ ret }: { ret: any }) {
  const items = typeof ret.items === 'string' ? JSON.parse(ret.items) : ret.items || [];
  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-2 gap-3">
        <div><p className="text-xs text-muted-foreground">Return Number</p><p className="font-mono font-semibold">{ret.return_number}</p></div>
        <div><p className="text-xs text-muted-foreground">Type</p><span className={`text-xs px-1.5 py-0.5 rounded ${RETURN_TYPE_COLORS[ret.return_type]}`}>{RETURN_TYPE_LABELS[ret.return_type]}</span></div>
        {ret.original_bill_number && <div><p className="text-xs text-muted-foreground">Original Bill</p><p className="font-mono">{ret.original_bill_number}</p></div>}
        <div><p className="text-xs text-muted-foreground">Status</p><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[ret.status]}`}>{ret.status}</span></div>
        <div><p className="text-xs text-muted-foreground">Refund Mode</p><p>{ret.refund_mode?.replace('_', ' ')}</p></div>
        <div><p className="text-xs text-muted-foreground">Stock Action</p><p>{STOCK_ACTION_LABELS[ret.stock_action]}</p></div>
        <div><p className="text-xs text-muted-foreground">Approved By</p><p>{ret.approved_by}</p></div>
        <div><p className="text-xs text-muted-foreground">Date</p><p>{new Date(ret.created_at).toLocaleString()}</p></div>
      </div>
      {ret.return_reason && <div><p className="text-xs text-muted-foreground">Reason</p><p>{ret.return_reason}</p></div>}
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2">Drug</th>
              <th className="text-center p-2">Qty</th>
              <th className="text-center p-2">Condition</th>
              <th className="text-center p-2">Stock</th>
              <th className="text-right p-2">Refund</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {items.map((it: any, i: number) => (
              <tr key={i}>
                <td className="p-2">{it.drug_name}</td>
                <td className="p-2 text-center">{it.qty_returned}</td>
                <td className="p-2 text-center"><span className={`px-1.5 py-0.5 rounded ${CONDITION_COLORS[it.condition] || 'bg-gray-100'}`}>{it.condition}</span></td>
                <td className="p-2 text-center text-[11px]">{it.stock_action || '-'}</td>
                <td className="p-2 text-right font-medium">Rs. {parseFloat(it.refund_line_total || 0).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-right text-lg font-bold">Total Refund: Rs. {parseFloat(ret.total_refund_amount).toFixed(2)}</div>
    </div>
  );
}

// ===================== REPORTS =====================

function ReturnReports() {
  const { data: byType } = useQuery({
    queryKey: ["return-reports-type"],
    queryFn: () => apiFetch("/pharmacy/returns/reports/by-type?days=30"),
  });

  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold">Return Reports - Last 30 Days</p>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-3 font-medium">Return Type</th>
              <th className="text-right p-3 font-medium">Count</th>
              <th className="text-right p-3 font-medium">Total Amount</th>
              <th className="text-right p-3 font-medium">Reinstated</th>
              <th className="text-right p-3 font-medium">Quarantined</th>
              <th className="text-right p-3 font-medium">Disposed</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {!byType || byType.length === 0 ? (
              <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">No return data available</td></tr>
            ) : (
              byType.map((row: any) => (
                <tr key={row.return_type} className="hover:bg-muted/30">
                  <td className="p-3">
                    <span className={`text-xs px-2 py-1 rounded ${RETURN_TYPE_COLORS[row.return_type] || 'bg-gray-100'}`}>
                      {RETURN_TYPE_LABELS[row.return_type] || row.return_type}
                    </span>
                  </td>
                  <td className="p-3 text-right font-semibold">{row.count}</td>
                  <td className="p-3 text-right">Rs. {parseFloat(row.total_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                  <td className="p-3 text-right text-green-600">{row.reinstated}</td>
                  <td className="p-3 text-right text-amber-600">{row.quarantined}</td>
                  <td className="p-3 text-right text-red-600">{row.disposed}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
