import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { formatBillPurpose } from "@workspace/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { TallManText } from "@/components/TallManText";
import {
  Receipt, Search, Plus, Eye, Pencil, Building2, CreditCard,
  Shield, FileText, DollarSign, Clock, CheckCircle, XCircle,
  AlertTriangle, ArrowRight, ChevronRight, Banknote, Phone
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
const apiFetch = async (url: string) => { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error(await r.text()); return r.json(); };
const apiPost = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPut = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };
const apiPatch = async (url: string, data: any) => { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({ error: "Failed" })); throw new Error(e.error || "Failed"); } return r.json(); };

type BillingTab = "bills" | "claims" | "tpa" | "credit";

const STATUS_COLORS: Record<string, string> = {
  paid: "bg-green-100 text-green-700",
  credit: "bg-amber-100 text-amber-700",
  insurance_pending: "bg-blue-100 text-blue-700",
  partially_paid: "bg-orange-100 text-orange-700",
  submitted: "bg-blue-100 text-blue-700",
  under_review: "bg-amber-100 text-amber-700",
  approved: "bg-green-100 text-green-700",
  partially_approved: "bg-orange-100 text-orange-700",
  rejected: "bg-red-100 text-red-700",
};

export default function PharmacyBilling() {
  const [tab, setTab] = useState<BillingTab>("bills");

  const { data: stats } = useQuery({
    queryKey: ["billing-stats"],
    queryFn: () => apiFetch("/pharmacy/billing/stats"),
  });

  const TABS: { id: BillingTab; label: string; icon: any }[] = [
    { id: "bills", label: "Bills", icon: Receipt },
    { id: "claims", label: "Insurance Claims", icon: Shield },
    { id: "tpa", label: "TPA / Insurers", icon: Building2 },
    { id: "credit", label: "Credit Accounts", icon: CreditCard },
  ];

  return (
    <div className="space-y-4">
      {stats && (
        <div className="grid grid-cols-5 gap-3">
          <StatCard label="Today's Bills" value={stats.today_bills} icon={Receipt} />
          <StatCard label="Today's Revenue" value={`Rs. ${parseFloat(stats.today_revenue || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`} icon={DollarSign} />
          <StatCard label="Pending Claims" value={stats.pending_claims} subtext={`Rs. ${parseFloat(stats.pending_claim_amount || 0).toLocaleString('en-IN')}`} icon={Clock} />
          <StatCard label="Outstanding Credit" value={`Rs. ${parseFloat(stats.total_outstanding || 0).toLocaleString('en-IN')}`} icon={CreditCard} />
          <StatCard label="Insurance Pending" value={stats.insurance_pending_bills} icon={Shield} />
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

      {tab === "bills" && <BillsTab />}
      {tab === "claims" && <ClaimsTab />}
      {tab === "tpa" && <TpaTab />}
      {tab === "credit" && <CreditTab />}
    </div>
  );
}

function StatCard({ label, value, subtext, icon: Icon }: { label: string; value: any; subtext?: string; icon: any }) {
  return (
    <div className="border rounded-lg p-3 bg-background">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">{label}</p>
        <Icon className="h-4 w-4 text-muted-foreground" />
      </div>
      <p className="text-lg font-bold mt-1">{value}</p>
      {subtext && <p className="text-[11px] text-muted-foreground">{subtext}</p>}
    </div>
  );
}

// ===================== BILLS TAB =====================

function BillsTab() {
  const [filter, setFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [showBill, setShowBill] = useState<any>(null);
  const [showCreate, setShowCreate] = useState(false);

  const { data: bills, isLoading } = useQuery({
    queryKey: ["pharmacy-bills", typeFilter, statusFilter],
    queryFn: () => {
      let url = "/pharmacy/billing/bills?";
      if (typeFilter) url += `bill_type=${typeFilter}&`;
      if (statusFilter) url += `payment_status=${statusFilter}&`;
      return apiFetch(url);
    },
  });

  const filtered = (bills || []).filter((b: any) =>
    !filter || b.bill_number?.toLowerCase().includes(filter.toLowerCase()) ||
    b.patient_name?.toLowerCase().includes(filter.toLowerCase()) ||
    b.customer_name?.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8 h-8 w-64 text-sm" placeholder="Search bills..." value={filter} onChange={e => setFilter(e.target.value)} />
          </div>
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
            <option value="">All Types</option>
            <option value="OPD">OPD</option>
            <option value="IPD">IPD</option>
            <option value="retail">Retail</option>
            <option value="insurance">Insurance</option>
          </select>
          <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="">All Status</option>
            <option value="paid">Paid</option>
            <option value="credit">Credit</option>
            <option value="insurance_pending">Insurance Pending</option>
            <option value="partially_paid">Partially Paid</option>
          </select>
        </div>
        <Button size="sm" onClick={() => setShowCreate(true)} data-testid="btn-create-bill"><Plus className="h-4 w-4 mr-1" />New Bill</Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Bill #</th>
              <th className="text-left p-2.5 font-medium">Type</th>
              <th className="text-left p-2.5 font-medium">Patient / Customer</th>
              <th className="text-right p-2.5 font-medium">Amount</th>
              <th className="text-center p-2.5 font-medium">Payment</th>
              <th className="text-center p-2.5 font-medium">Status</th>
              <th className="text-left p-2.5 font-medium">Date</th>
              <th className="text-center p-2.5 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No bills found</td></tr>
            ) : (
              filtered.map((bill: any) => (
                <tr key={bill.id} className="hover:bg-muted/30">
                  <td className="p-2.5 font-mono text-xs">{bill.bill_number}</td>
                  <td className="p-2.5"><span className={`text-xs px-1.5 py-0.5 rounded ${bill.bill_type === 'insurance' ? 'bg-blue-100 text-blue-700' : bill.bill_type === 'IPD' ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-700'}`}>{formatBillPurpose(bill.bill_type)}</span></td>
                  <td className="p-2.5">{bill.patient_name || bill.customer_name || '-'}</td>
                  <td className="p-2.5 text-right font-semibold">Rs. {parseFloat(bill.net_amount).toFixed(2)}</td>
                  <td className="p-2.5 text-center text-xs">{bill.payment_mode || '-'}</td>
                  <td className="p-2.5 text-center">
                    <span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[bill.payment_status] || 'bg-gray-100'}`}>{bill.payment_status?.replace('_', ' ')}</span>
                  </td>
                  <td className="p-2.5 text-xs text-muted-foreground">{new Date(bill.created_at).toLocaleDateString()}</td>
                  <td className="p-2.5 text-center">
                    <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setShowBill(bill)}><Eye className="h-3 w-3" /></Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={!!showBill} onOpenChange={() => setShowBill(null)}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Bill Details</DialogTitle></DialogHeader>
          {showBill && <BillDetail bill={showBill} />}
        </DialogContent>
      </Dialog>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Create Pharmacy Bill</DialogTitle></DialogHeader>
          <CreateBillForm onDone={() => setShowCreate(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BillDetail({ bill }: { bill: any }) {
  const items = typeof bill.items === 'string' ? JSON.parse(bill.items) : bill.items || [];
  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-2 gap-3">
        <div><p className="text-xs text-muted-foreground">Bill Number</p><p className="font-mono font-semibold">{bill.bill_number}</p></div>
        <div><p className="text-xs text-muted-foreground">Purpose</p><p className="font-semibold">{formatBillPurpose(bill.bill_type)}</p></div>
        <div><p className="text-xs text-muted-foreground">Patient / Customer</p><p>{bill.patient_name || bill.customer_name || '-'}</p></div>
        <div><p className="text-xs text-muted-foreground">Date</p><p>{new Date(bill.created_at).toLocaleString()}</p></div>
        {bill.tpa_name && <div><p className="text-xs text-muted-foreground">TPA / Insurer</p><p>{bill.tpa_name} - {bill.insurance_company}</p></div>}
        {bill.policy_number && <div><p className="text-xs text-muted-foreground">Policy #</p><p>{bill.policy_number}</p></div>}
        {bill.credit_account_name && <div><p className="text-xs text-muted-foreground">Credit Account</p><p>{bill.credit_account_name}</p></div>}
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2">Drug</th>
              <th className="text-right p-2">Qty</th>
              <th className="text-right p-2">MRP</th>
              <th className="text-right p-2">Disc</th>
              <th className="text-right p-2">GST</th>
              <th className="text-right p-2">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {items.map((it: any, i: number) => (
              <tr key={i}>
                <td className="p-2">{it.drug_name || it.brand_name}</td>
                <td className="p-2 text-right">{it.qty}</td>
                <td className="p-2 text-right">{parseFloat(it.mrp).toFixed(2)}</td>
                <td className="p-2 text-right">{parseFloat(it.discount || 0).toFixed(2)}</td>
                <td className="p-2 text-right">{parseFloat(it.gst_amount || 0).toFixed(2)}</td>
                <td className="p-2 text-right font-medium">{parseFloat(it.amount || it.line_total || 0).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="space-y-1 text-right">
        <p>Subtotal: Rs. {parseFloat(bill.subtotal).toFixed(2)}</p>
        {parseFloat(bill.discount_amount) > 0 && <p className="text-green-600">Discount: -Rs. {parseFloat(bill.discount_amount).toFixed(2)}</p>}
        <p>GST: Rs. {parseFloat(bill.gst_amount).toFixed(2)}</p>
        <p className="text-lg font-bold">Net: Rs. {parseFloat(bill.net_amount).toFixed(2)}</p>
      </div>
      <div className="flex items-center gap-2">
        <span className={`px-2 py-1 rounded text-xs ${STATUS_COLORS[bill.payment_status] || 'bg-gray-100'}`}>{bill.payment_status?.replace('_', ' ')}</span>
        {bill.payment_mode && <span className="text-xs text-muted-foreground">via {bill.payment_mode}</span>}
      </div>
    </div>
  );
}

function CreateBillForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [billType, setBillType] = useState("retail");
  const [paymentStatus, setPaymentStatus] = useState("paid");
  const [paymentMode, setPaymentMode] = useState("cash");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [tpaId, setTpaId] = useState("");
  const [policyNumber, setPolicyNumber] = useState("");
  const [preauthCode, setPreauthCode] = useState("");
  const [creditAccountId, setCreditAccountId] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [items, setItems] = useState<any[]>([]);
  const [discountAmount, setDiscountAmount] = useState(0);

  const { data: tpas } = useQuery({ queryKey: ["tpa-list"], queryFn: () => apiFetch("/pharmacy/billing/tpa") });
  const { data: creditAccounts } = useQuery({ queryKey: ["credit-accounts"], queryFn: () => apiFetch("/pharmacy/billing/credit-accounts") });
  const { data: drugResults } = useQuery({
    queryKey: ["bill-drug-search", searchQ],
    queryFn: () => apiFetch(`/pharmacy/pos/drug-search?q=${encodeURIComponent(searchQ)}`),
    enabled: searchQ.length >= 2,
  });

  const createBill = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/billing/bills", data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pharmacy-bills"] });
      qc.invalidateQueries({ queryKey: ["billing-stats"] });
      toast({ title: "Bill created" });
      onDone();
    },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const addItem = (drug: any) => {
    const mrp = parseFloat(drug.mrp) || 0;
    const gstRate = parseFloat(drug.gst_rate) || 0;
    const gstAmt = mrp * (gstRate / 100);
    setItems([...items, {
      drug_name: drug.brand_name,
      generic_name: drug.generic_name || '',
      qty: 1,
      mrp,
      discount: 0,
      gst_rate: gstRate,
      gst_amount: gstAmt,
      amount: mrp + gstAmt,
      hsn_code: drug.hsn_code || '',
    }]);
    setSearchQ("");
  };

  const updateItem = (idx: number, field: string, val: any) => {
    const updated = [...items];
    (updated[idx] as any)[field] = val;
    const it = updated[idx];
    const lineTotal = it.qty * it.mrp - it.discount;
    it.gst_amount = lineTotal * (it.gst_rate / 100);
    it.amount = lineTotal + it.gst_amount;
    setItems(updated);
  };

  const removeItem = (idx: number) => setItems(items.filter((_, i) => i !== idx));

  const subtotal = items.reduce((s, it) => s + it.qty * it.mrp, 0);
  const itemDisc = items.reduce((s, it) => s + (it.discount || 0), 0);
  const gstTotal = items.reduce((s, it) => s + it.gst_amount, 0);
  const netAmount = subtotal - itemDisc - discountAmount + gstTotal;

  const handleSubmit = () => {
    if (items.length === 0) return;
    createBill.mutate({
      bill_type: billType,
      items,
      subtotal,
      discount_amount: discountAmount + itemDisc,
      gst_amount: gstTotal,
      net_amount: netAmount,
      payment_status: paymentStatus,
      payment_mode: paymentMode,
      customer_name: customerName || undefined,
      customer_phone: customerPhone || undefined,
      tpa_id: tpaId ? parseInt(tpaId) : undefined,
      policy_number: policyNumber || undefined,
      preauth_code: preauthCode || undefined,
      credit_account_id: creditAccountId ? parseInt(creditAccountId) : undefined,
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs">Bill Type</Label>
          <select data-testid="select-bill-type" className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={billType}
            onChange={e => { setBillType(e.target.value); if (e.target.value === 'insurance') setPaymentStatus('insurance_pending'); else if (e.target.value !== 'retail') setPaymentStatus('credit'); else setPaymentStatus('paid'); }}>
            <option value="retail">Retail (OTC)</option>
            <option value="OPD">OPD</option>
            <option value="IPD">IPD</option>
            <option value="insurance">Insurance</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Customer Name</Label>
          <Input className="h-8 text-sm" value={customerName} onChange={e => setCustomerName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">Phone</Label>
          <Input className="h-8 text-sm" value={customerPhone} onChange={e => setCustomerPhone(e.target.value)} />
        </div>
      </div>

      {billType === 'insurance' && (
        <div className="grid grid-cols-3 gap-3 p-3 bg-blue-50 rounded-lg">
          <div className="space-y-1.5">
            <Label className="text-xs">TPA / Insurer</Label>
            <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={tpaId} onChange={e => setTpaId(e.target.value)}>
              <option value="">Select TPA</option>
              {(tpas || []).filter((t: any) => t.is_active).map((t: any) => <option key={t.id} value={t.id}>{t.tpa_name} - {t.insurance_company}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Policy Number</Label>
            <Input className="h-8 text-sm" value={policyNumber} onChange={e => setPolicyNumber(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Preauth Code</Label>
            <Input className="h-8 text-sm" value={preauthCode} onChange={e => setPreauthCode(e.target.value)} />
          </div>
        </div>
      )}

      {(billType === 'OPD' || billType === 'IPD') && (
        <div className="grid grid-cols-2 gap-3 p-3 bg-amber-50 rounded-lg">
          <div className="space-y-1.5">
            <Label className="text-xs">Credit Account (optional)</Label>
            <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={creditAccountId} onChange={e => { setCreditAccountId(e.target.value); if (e.target.value) setPaymentStatus('credit'); else setPaymentStatus('paid'); }}>
              <option value="">Direct Payment</option>
              {(creditAccounts || []).filter((c: any) => c.is_active).map((c: any) => <option key={c.id} value={c.id}>{c.account_name} ({c.account_type})</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Payment Status</Label>
            <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={paymentStatus} onChange={e => setPaymentStatus(e.target.value)}>
              <option value="paid">Paid</option>
              <option value="credit">Credit</option>
              <option value="partially_paid">Partially Paid</option>
            </select>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 h-8 text-sm" placeholder="Search drugs to add..." value={searchQ} onChange={e => setSearchQ(e.target.value)} data-testid="bill-drug-search" />
        </div>
        {searchQ.length >= 2 && drugResults && drugResults.length > 0 && (
          <div className="border rounded-lg bg-background shadow-lg max-h-36 overflow-y-auto">
            {drugResults.map((drug: any) => (
              <button key={drug.id} className="w-full text-left px-3 py-1.5 hover:bg-muted/50 border-b last:border-0 flex items-center justify-between text-sm"
                onClick={() => addItem(drug)}>
                <div>
                  {drug.lasa_info && drug.lasa_info.length > 0 ? (
                    <span><TallManText text={drug.lasa_info[0].tallman} className="inline" /> <span className="text-muted-foreground text-xs">({drug.generic_name})</span>
                    <span className="ml-1 text-[10px] bg-amber-100 text-amber-800 px-1 rounded font-medium">LASA</span></span>
                  ) : (
                    <span>{drug.brand_name} <span className="text-muted-foreground text-xs">({drug.generic_name})</span></span>
                  )}
                </div>
                <span className="font-semibold">Rs. {parseFloat(drug.mrp || 0).toFixed(2)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {items.length > 0 && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Drug</th>
                <th className="text-center p-2 w-16">Qty</th>
                <th className="text-right p-2 w-20">MRP</th>
                <th className="text-right p-2 w-16">Disc</th>
                <th className="text-right p-2 w-16">GST</th>
                <th className="text-right p-2 w-20">Amount</th>
                <th className="w-8"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((it, idx) => (
                <tr key={idx}>
                  <td className="p-2">{it.drug_name}</td>
                  <td className="p-2 text-center"><Input className="w-14 h-6 text-xs text-center mx-auto" type="number" min={1} value={it.qty} onChange={e => updateItem(idx, 'qty', parseInt(e.target.value) || 1)} /></td>
                  <td className="p-2 text-right">{it.mrp.toFixed(2)}</td>
                  <td className="p-2 text-right"><Input className="w-14 h-6 text-xs text-right" type="number" min={0} value={it.discount || ''} onChange={e => updateItem(idx, 'discount', parseFloat(e.target.value) || 0)} /></td>
                  <td className="p-2 text-right">{it.gst_amount.toFixed(2)}</td>
                  <td className="p-2 text-right font-medium">{it.amount.toFixed(2)}</td>
                  <td className="p-2"><button className="text-red-400 hover:text-red-600" onClick={() => removeItem(idx)}><XCircle className="h-3.5 w-3.5" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-end justify-between">
        <div className="space-y-1.5">
          <Label className="text-xs">Bill Discount</Label>
          <Input className="h-8 w-28 text-sm" type="number" min={0} value={discountAmount || ''} onChange={e => setDiscountAmount(parseFloat(e.target.value) || 0)} />
        </div>
        <div className="text-right space-y-0.5 text-sm">
          <p>Subtotal: Rs. {subtotal.toFixed(2)}</p>
          {(itemDisc + discountAmount) > 0 && <p className="text-green-600">Discount: -Rs. {(itemDisc + discountAmount).toFixed(2)}</p>}
          <p>GST: Rs. {gstTotal.toFixed(2)}</p>
          <p className="text-lg font-bold">Net: Rs. {netAmount.toFixed(2)}</p>
        </div>
      </div>

      {paymentStatus === 'paid' && (
        <div className="grid grid-cols-3 gap-2">
          {['cash', 'upi', 'card'].map(pm => (
            <button key={pm} className={`border rounded-lg p-2 text-xs font-medium text-center transition-all ${paymentMode === pm ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted'}`}
              onClick={() => setPaymentMode(pm)}>{pm.toUpperCase()}</button>
          ))}
        </div>
      )}

      <Button className="w-full" disabled={items.length === 0 || createBill.isPending || (billType === 'insurance' && !tpaId)} data-testid="btn-submit-bill"
        onClick={handleSubmit}>
        {createBill.isPending ? "Creating..." : `Create Bill - Rs. ${netAmount.toFixed(2)}`}
      </Button>
    </div>
  );
}

// ===================== CLAIMS TAB =====================

function ClaimsTab() {
  const [statusFilter, setStatusFilter] = useState("");
  const [showUpdate, setShowUpdate] = useState<any>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: claims, isLoading } = useQuery({
    queryKey: ["insurance-claims", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/billing/claims?${statusFilter ? `status=${statusFilter}` : ''}`),
  });

  const updateClaim = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/billing/claims/${id}`, data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-claims"] });
      qc.invalidateQueries({ queryKey: ["billing-stats"] });
      setShowUpdate(null);
      toast({ title: "Claim updated" });
    },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const CLAIM_STATUSES = ['submitted', 'under_review', 'approved', 'partially_approved', 'rejected', 'paid'];

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <p className="text-sm font-semibold flex-1">Insurance Claims Pipeline</p>
        <select className="border rounded-md px-2 py-1.5 text-sm bg-background" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
          <option value="">All Status</option>
          {CLAIM_STATUSES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </select>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-2.5 font-medium">Claim #</th>
              <th className="text-left p-2.5 font-medium">Bill #</th>
              <th className="text-left p-2.5 font-medium">TPA / Insurer</th>
              <th className="text-left p-2.5 font-medium">Patient</th>
              <th className="text-right p-2.5 font-medium">Claim Amt</th>
              <th className="text-right p-2.5 font-medium">Approved</th>
              <th className="text-center p-2.5 font-medium">Status</th>
              <th className="text-center p-2.5 font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {isLoading ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : !claims || claims.length === 0 ? (
              <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">No claims found</td></tr>
            ) : (
              claims.map((c: any) => (
                <tr key={c.id} className="hover:bg-muted/30">
                  <td className="p-2.5 font-mono text-xs">{c.claim_number}</td>
                  <td className="p-2.5 font-mono text-xs">{c.bill_number}</td>
                  <td className="p-2.5 text-xs">{c.tpa_name}<br /><span className="text-muted-foreground">{c.insurance_company}</span></td>
                  <td className="p-2.5">{c.patient_name || '-'}</td>
                  <td className="p-2.5 text-right">Rs. {parseFloat(c.claim_amount).toFixed(2)}</td>
                  <td className="p-2.5 text-right">{c.approved_amount ? `Rs. ${parseFloat(c.approved_amount).toFixed(2)}` : '-'}</td>
                  <td className="p-2.5 text-center"><span className={`text-xs px-2 py-0.5 rounded ${STATUS_COLORS[c.status] || 'bg-gray-100'}`}>{c.status?.replace('_', ' ')}</span></td>
                  <td className="p-2.5 text-center">
                    <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setShowUpdate(c)}><Pencil className="h-3 w-3" /></Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={!!showUpdate} onOpenChange={() => setShowUpdate(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Update Claim Status</DialogTitle></DialogHeader>
          {showUpdate && <ClaimUpdateForm claim={showUpdate} onSave={(data: any) => updateClaim.mutate({ id: showUpdate.id, data })} isPending={updateClaim.isPending} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ClaimUpdateForm({ claim, onSave, isPending }: { claim: any; onSave: (data: any) => void; isPending: boolean }) {
  const [status, setStatus] = useState(claim.status);
  const [approvedAmount, setApprovedAmount] = useState(claim.approved_amount || '');
  const [rejectedAmount, setRejectedAmount] = useState(claim.rejected_amount || '');
  const [rejectionReason, setRejectionReason] = useState(claim.rejection_reason || '');
  const [notes, setNotes] = useState(claim.notes || '');

  return (
    <div className="space-y-4 pt-2">
      <div className="text-sm">
        <p>Claim: <span className="font-mono font-bold">{claim.claim_number}</span></p>
        <p className="text-muted-foreground">Amount: Rs. {parseFloat(claim.claim_amount).toFixed(2)} | {claim.tpa_name}</p>
      </div>
      <div className="space-y-2">
        <Label>Status</Label>
        <select className="w-full border rounded-md px-3 py-2 text-sm bg-background" value={status} onChange={e => setStatus(e.target.value)} data-testid="select-claim-status">
          <option value="submitted">Submitted</option>
          <option value="under_review">Under Review</option>
          <option value="approved">Approved</option>
          <option value="partially_approved">Partially Approved</option>
          <option value="rejected">Rejected</option>
          <option value="paid">Paid</option>
        </select>
      </div>
      {['approved', 'partially_approved', 'paid'].includes(status) && (
        <div className="space-y-2">
          <Label>Approved Amount</Label>
          <Input type="number" value={approvedAmount} onChange={e => setApprovedAmount(e.target.value)} />
        </div>
      )}
      {['rejected', 'partially_approved'].includes(status) && (
        <div className="space-y-2">
          <Label>Rejected Amount</Label>
          <Input type="number" value={rejectedAmount} onChange={e => setRejectedAmount(e.target.value)} />
          <Label>Rejection Reason</Label>
          <Input value={rejectionReason} onChange={e => setRejectionReason(e.target.value)} />
        </div>
      )}
      <div className="space-y-2">
        <Label>Notes</Label>
        <Input value={notes} onChange={e => setNotes(e.target.value)} />
      </div>
      <Button className="w-full" disabled={isPending} onClick={() => onSave({
        status,
        approved_amount: approvedAmount ? parseFloat(approvedAmount) : undefined,
        rejected_amount: rejectedAmount ? parseFloat(rejectedAmount) : undefined,
        rejection_reason: rejectionReason || undefined,
        notes: notes || undefined,
      })} data-testid="btn-update-claim">{isPending ? "Updating..." : "Update Claim"}</Button>
    </div>
  );
}

// ===================== TPA TAB =====================

function TpaTab() {
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: tpas, isLoading } = useQuery({ queryKey: ["tpa-list"], queryFn: () => apiFetch("/pharmacy/billing/tpa") });

  const saveTpa = useMutation({
    mutationFn: (data: any) => editing ? apiPut(`/pharmacy/billing/tpa/${editing.id}`, data) : apiPost("/pharmacy/billing/tpa", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["tpa-list"] }); setShowForm(false); setEditing(null); toast({ title: editing ? "TPA updated" : "TPA added" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">TPA & Insurance Companies</p>
        <Button size="sm" onClick={() => { setEditing(null); setShowForm(true); }} data-testid="btn-add-tpa"><Plus className="h-4 w-4 mr-1" />Add TPA</Button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {isLoading ? <p className="text-muted-foreground text-sm col-span-2 py-8 text-center">Loading...</p> :
          (tpas || []).map((t: any) => (
            <div key={t.id} className="border rounded-lg p-4 hover:shadow-sm transition-shadow">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-semibold">{t.tpa_name}</p>
                  <p className="text-sm text-muted-foreground">{t.insurance_company}</p>
                </div>
                <div className="flex items-center gap-1">
                  <span className={`text-xs px-2 py-0.5 rounded ${t.is_active ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>{t.is_active ? 'Active' : 'Inactive'}</span>
                  <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => { setEditing(t); setShowForm(true); }}><Pencil className="h-3 w-3" /></Button>
                </div>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
                {t.contact_person && <p><span className="font-medium">Contact:</span> {t.contact_person}</p>}
                {t.empanelment_number && <p><span className="font-medium">Empanelment:</span> {t.empanelment_number}</p>}
                <p><span className="font-medium">Payment Cycle:</span> {t.payment_cycle_days} days</p>
                <p><span className="font-medium">Claims:</span> {t.claim_count || 0}</p>
                <p><span className="font-medium">Total Claims:</span> Rs. {parseFloat(t.total_claims || 0).toLocaleString('en-IN')}</p>
                <p><span className="font-medium">Submission:</span> {t.claim_submission_mode}</p>
              </div>
            </div>
          ))
        }
      </div>

      <Dialog open={showForm} onOpenChange={() => { setShowForm(false); setEditing(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit TPA" : "Add TPA"}</DialogTitle></DialogHeader>
          <TpaForm initial={editing} onSave={(data: any) => saveTpa.mutate(data)} isPending={saveTpa.isPending} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TpaForm({ initial, onSave, isPending }: { initial: any; onSave: (data: any) => void; isPending: boolean }) {
  const [form, setForm] = useState({
    tpa_name: initial?.tpa_name || '',
    insurance_company: initial?.insurance_company || '',
    contact_person: initial?.contact_person || '',
    phone: initial?.phone || '',
    email: initial?.email || '',
    empanelment_number: initial?.empanelment_number || '',
    claim_submission_mode: initial?.claim_submission_mode || 'online',
    payment_cycle_days: initial?.payment_cycle_days || 30,
    is_active: initial?.is_active ?? true,
  });
  const set = (f: string, v: any) => setForm({ ...form, [f]: v });

  return (
    <div className="space-y-3 pt-2">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5"><Label className="text-xs">TPA Name</Label><Input className="h-8 text-sm" value={form.tpa_name} onChange={e => set('tpa_name', e.target.value)} data-testid="input-tpa-name" /></div>
        <div className="space-y-1.5"><Label className="text-xs">Insurance Company</Label><Input className="h-8 text-sm" value={form.insurance_company} onChange={e => set('insurance_company', e.target.value)} /></div>
        <div className="space-y-1.5"><Label className="text-xs">Contact Person</Label><Input className="h-8 text-sm" value={form.contact_person} onChange={e => set('contact_person', e.target.value)} /></div>
        <div className="space-y-1.5"><Label className="text-xs">Phone</Label><Input className="h-8 text-sm" value={form.phone} onChange={e => set('phone', e.target.value)} /></div>
        <div className="space-y-1.5"><Label className="text-xs">Email</Label><Input className="h-8 text-sm" value={form.email} onChange={e => set('email', e.target.value)} /></div>
        <div className="space-y-1.5"><Label className="text-xs">Empanelment #</Label><Input className="h-8 text-sm" value={form.empanelment_number} onChange={e => set('empanelment_number', e.target.value)} /></div>
        <div className="space-y-1.5">
          <Label className="text-xs">Submission Mode</Label>
          <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={form.claim_submission_mode} onChange={e => set('claim_submission_mode', e.target.value)}>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
          </select>
        </div>
        <div className="space-y-1.5"><Label className="text-xs">Payment Cycle (days)</Label><Input className="h-8 text-sm" type="number" value={form.payment_cycle_days} onChange={e => set('payment_cycle_days', parseInt(e.target.value) || 30)} /></div>
      </div>
      <Button className="w-full" disabled={!form.tpa_name || !form.insurance_company || isPending} onClick={() => onSave(form)} data-testid="btn-save-tpa">
        {isPending ? "Saving..." : (initial ? "Update TPA" : "Add TPA")}
      </Button>
    </div>
  );
}

// ===================== CREDIT ACCOUNTS TAB =====================

function CreditTab() {
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: accounts, isLoading } = useQuery({ queryKey: ["credit-accounts"], queryFn: () => apiFetch("/pharmacy/billing/credit-accounts") });

  const saveAccount = useMutation({
    mutationFn: (data: any) => editing ? apiPut(`/pharmacy/billing/credit-accounts/${editing.id}`, data) : apiPost("/pharmacy/billing/credit-accounts", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["credit-accounts"] }); setShowForm(false); setEditing(null); toast({ title: editing ? "Account updated" : "Account created" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const ACCT_TYPE_COLORS: Record<string, string> = {
    corporate: "bg-blue-100 text-blue-700",
    govt: "bg-green-100 text-green-700",
    staff: "bg-purple-100 text-purple-700",
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold">Credit Accounts</p>
        <Button size="sm" onClick={() => { setEditing(null); setShowForm(true); }} data-testid="btn-add-credit"><Plus className="h-4 w-4 mr-1" />Add Account</Button>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {isLoading ? <p className="text-muted-foreground text-sm col-span-3 py-8 text-center">Loading...</p> :
          (accounts || []).map((a: any) => (
            <div key={a.id} className="border rounded-lg p-4 hover:shadow-sm transition-shadow">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-semibold">{a.account_name}</p>
                  <span className={`text-xs px-1.5 py-0.5 rounded ${ACCT_TYPE_COLORS[a.account_type] || 'bg-gray-100'}`}>{a.account_type}</span>
                </div>
                <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => { setEditing(a); setShowForm(true); }}><Pencil className="h-3 w-3" /></Button>
              </div>
              <div className="mt-3 space-y-1.5">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Credit Limit</span>
                  <span className="font-medium">Rs. {parseFloat(a.credit_limit).toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Outstanding</span>
                  <span className={`font-medium ${parseFloat(a.current_outstanding) > 0 ? 'text-red-600' : ''}`}>Rs. {parseFloat(a.current_outstanding).toLocaleString('en-IN')}</span>
                </div>
                <div className="w-full bg-muted rounded-full h-1.5 mt-1">
                  <div className={`h-1.5 rounded-full ${parseFloat(a.current_outstanding) / parseFloat(a.credit_limit) > 0.8 ? 'bg-red-500' : 'bg-blue-500'}`}
                    style={{ width: `${Math.min(100, (parseFloat(a.current_outstanding) / (parseFloat(a.credit_limit) || 1)) * 100)}%` }} />
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {a.contact_person && <span>Contact: {a.contact_person}</span>}
                  {a.payment_cycle_days && <span className="ml-2">Cycle: {a.payment_cycle_days} days</span>}
                </div>
              </div>
            </div>
          ))
        }
      </div>

      <Dialog open={showForm} onOpenChange={() => { setShowForm(false); setEditing(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing ? "Edit Credit Account" : "New Credit Account"}</DialogTitle></DialogHeader>
          <CreditForm initial={editing} onSave={(data: any) => saveAccount.mutate(data)} isPending={saveAccount.isPending} />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreditForm({ initial, onSave, isPending }: { initial: any; onSave: (data: any) => void; isPending: boolean }) {
  const [form, setForm] = useState({
    account_name: initial?.account_name || '',
    account_type: initial?.account_type || 'corporate',
    credit_limit: initial?.credit_limit || 0,
    payment_cycle_days: initial?.payment_cycle_days || 30,
    contact_person: initial?.contact_person || '',
    phone: initial?.phone || '',
    is_active: initial?.is_active ?? true,
  });
  const set = (f: string, v: any) => setForm({ ...form, [f]: v });

  return (
    <div className="space-y-3 pt-2">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5"><Label className="text-xs">Account Name</Label><Input className="h-8 text-sm" value={form.account_name} onChange={e => set('account_name', e.target.value)} data-testid="input-account-name" /></div>
        <div className="space-y-1.5">
          <Label className="text-xs">Account Type</Label>
          <select className="w-full border rounded-md px-2 py-1.5 text-sm bg-background" value={form.account_type} onChange={e => set('account_type', e.target.value)}>
            <option value="corporate">Corporate</option>
            <option value="govt">Government</option>
            <option value="staff">Staff</option>
          </select>
        </div>
        <div className="space-y-1.5"><Label className="text-xs">Credit Limit</Label><Input className="h-8 text-sm" type="number" value={form.credit_limit} onChange={e => set('credit_limit', parseFloat(e.target.value) || 0)} /></div>
        <div className="space-y-1.5"><Label className="text-xs">Payment Cycle (days)</Label><Input className="h-8 text-sm" type="number" value={form.payment_cycle_days} onChange={e => set('payment_cycle_days', parseInt(e.target.value) || 30)} /></div>
        <div className="space-y-1.5"><Label className="text-xs">Contact Person</Label><Input className="h-8 text-sm" value={form.contact_person} onChange={e => set('contact_person', e.target.value)} /></div>
        <div className="space-y-1.5"><Label className="text-xs">Phone</Label><Input className="h-8 text-sm" value={form.phone} onChange={e => set('phone', e.target.value)} /></div>
      </div>
      <Button className="w-full" disabled={!form.account_name || isPending} onClick={() => onSave(form)} data-testid="btn-save-credit">
        {isPending ? "Saving..." : (initial ? "Update Account" : "Create Account")}
      </Button>
    </div>
  );
}
