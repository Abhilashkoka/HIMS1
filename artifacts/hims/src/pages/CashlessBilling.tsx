import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { formatBillPurpose } from "@workspace/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  ChevronDown, ChevronRight, Search, Plus, FileText, RefreshCw, AlertTriangle,
  Package, Eye, Ban, ArrowUpDown, Check, X, Printer
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });
async function apiFetch(url: string) { const r = await authFetch(`${API}${url}`, { headers: headers() }); if (!r.ok) throw new Error("Failed"); return r.json(); }
async function apiPost(url: string, data: any) { const r = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }
async function apiPatch(url: string, data: any) { const r = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) }); if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed"); } return r.json(); }

type SubTab = "live-bill" | "split-summary" | "packages" | "non-payables" | "comparison" | "cghs-rates";

const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
  { id: "live-bill", label: "Live Bill", icon: FileText },
  { id: "split-summary", label: "Split Summary", icon: ArrowUpDown },
  { id: "packages", label: "Package Groups", icon: Package },
  { id: "non-payables", label: "Non-Payables", icon: Ban },
  { id: "comparison", label: "Bill Comparison", icon: Eye },
  { id: "cghs-rates", label: "CGHS / PMJAY", icon: Check },
];

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700",
  generated: "bg-blue-100 text-blue-700",
  submitted: "bg-indigo-100 text-indigo-700",
  queried: "bg-amber-100 text-amber-700",
  approved: "bg-green-100 text-green-700",
  settled: "bg-emerald-100 text-emerald-700",
};

const CLASSIFICATION_COLORS: Record<string, string> = {
  tpa_payable: "text-green-700",
  excluded: "text-red-600",
  copay_split: "text-amber-600",
  room_upgrade: "text-orange-600",
  patient_payable: "text-red-500",
};

export default function CashlessBilling() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_billing");
  const [sub, setSub] = useState<SubTab>("live-bill");
  const [selectedAdmissionId, setSelectedAdmissionId] = useState<number | null>(null);
  const [selectedBillId, setSelectedBillId] = useState<number | null>(null);
  const [showNewBillDialog, setShowNewBillDialog] = useState(false);

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Cashless Billing Engine</h1>
        {canWrite && <Button size="sm" onClick={() => setShowNewBillDialog(true)}>
          <Plus className="h-4 w-4 mr-1" /> New Insurance Bill
        </Button>}
      </div>

      <BillSelector
        selectedBillId={selectedBillId}
        onSelectBill={(billId, admissionId) => { setSelectedBillId(billId); setSelectedAdmissionId(admissionId); }}
      />

      {selectedBillId && (
        <>
          <SplitSummaryBar billId={selectedBillId} />
          <div className="flex gap-1 border-b overflow-x-auto">
            {SUB_TABS.map(t => (
              <button key={t.id} onClick={() => setSub(t.id)}
                className={`px-3 py-2 text-sm whitespace-nowrap border-b-2 transition-colors flex items-center gap-1.5 ${sub === t.id ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
                <t.icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            ))}
          </div>
          {sub === "live-bill" && <LiveBillView billId={selectedBillId} admissionId={selectedAdmissionId!} />}
          {sub === "split-summary" && <SplitSummaryDetail billId={selectedBillId} admissionId={selectedAdmissionId!} />}
          {sub === "packages" && <PackageGroupsView billId={selectedBillId} admissionId={selectedAdmissionId!} />}
          {sub === "non-payables" && <NonPayablesView billId={selectedBillId} />}
          {sub === "comparison" && <BillComparisonView billId={selectedBillId} />}
          {sub === "cghs-rates" && <CghsPmjayView billId={selectedBillId} />}
        </>
      )}

      {!selectedBillId && (
        <div className="border rounded-lg p-12 text-center">
          <FileText className="h-12 w-12 mx-auto text-muted-foreground/50 mb-3" />
          <p className="text-lg font-medium text-muted-foreground">Select or create an insurance bill to get started</p>
          <p className="text-sm text-muted-foreground mt-1">Choose an active bill from the list above or create a new one for an IPD admission</p>
        </div>
      )}

      <NewBillDialog open={showNewBillDialog} onClose={() => setShowNewBillDialog(false)}
        onCreated={(billId, admissionId) => { setSelectedBillId(billId); setSelectedAdmissionId(admissionId); setShowNewBillDialog(false); }} />
    </div>
  );
}

function BillSelector({ selectedBillId, onSelectBill }: { selectedBillId: number | null; onSelectBill: (billId: number, admissionId: number) => void }) {
  const { data: bills = [] } = useQuery({ queryKey: ["insurance-bills"], queryFn: () => apiFetch("/cashless-billing/bills") });

  if (bills.length === 0) return null;

  return (
    <div className="border rounded-lg overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-muted/50">
          <tr>
            <th className="p-2 text-left">Bill #</th>
            <th className="p-2 text-left">Patient</th>
            <th className="p-2 text-left">TPA</th>
            <th className="p-2 text-left">Type</th>
            <th className="p-2 text-left">Status</th>
            <th className="p-2 text-right">Total Billed</th>
            <th className="p-2 text-right">TPA Payable</th>
            <th className="p-2 text-left">Created</th>
          </tr>
        </thead>
        <tbody>
          {bills.map((b: any) => (
            <tr key={b.id}
              className={`border-t cursor-pointer transition-colors ${selectedBillId === b.id ? "bg-primary/5" : "hover:bg-muted/30"}`}
              onClick={() => onSelectBill(b.id, b.admission_id)}>
              <td className="p-2 font-mono text-xs font-medium">{b.bill_number}</td>
              <td className="p-2">{b.patient_name} <span className="text-xs text-muted-foreground">({b.mrn})</span></td>
              <td className="p-2 text-xs">{b.tpa_name || "-"}</td>
              <td className="p-2 text-xs">{formatBillPurpose(b.bill_type)}</td>
              <td className="p-2"><span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[b.status] || ""}`}>{b.status}</span></td>
              <td className="p-2 text-right font-mono">₹{Number(b.total_billed_amount || 0).toLocaleString()}</td>
              <td className="p-2 text-right font-mono text-green-700">₹{Number(b.tpa_payable_amount || 0).toLocaleString()}</td>
              <td className="p-2 text-xs text-muted-foreground">{b.created_at ? new Date(b.created_at).toLocaleDateString() : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SplitSummaryBar({ billId }: { billId: number }) {
  const { data: bill } = useQuery({ queryKey: ["insurance-bill", billId], queryFn: () => apiFetch(`/cashless-billing/bills/${billId}`) });
  if (!bill) return null;

  const segments = [
    { label: "TPA Payable", value: bill.tpa_payable_amount, color: "bg-green-500", textColor: "text-green-700" },
    { label: "Patient Payable", value: bill.patient_payable_amount, color: "bg-red-400", textColor: "text-red-600" },
    { label: "Co-Pay", value: bill.copay_amount, color: "bg-amber-400", textColor: "text-amber-700" },
    { label: "Excluded", value: bill.excluded_amount, color: "bg-gray-400", textColor: "text-gray-600" },
    { label: "Room Upgrade", value: bill.room_upgrade_amount, color: "bg-orange-400", textColor: "text-orange-700" },
  ];
  const total = bill.total_billed_amount || 1;

  return (
    <div className="border rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">Split Summary — {bill.bill_number}</span>
        <span className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_COLORS[bill.status] || ""}`}>{bill.status}</span>
      </div>
      <div className="flex h-3 rounded-full overflow-hidden bg-gray-100">
        {segments.map((s, i) => s.value > 0 && (
          <div key={i} className={`${s.color} transition-all`} style={{ width: `${(s.value / total) * 100}%` }} title={`${s.label}: ₹${Number(s.value).toLocaleString()}`} />
        ))}
      </div>
      <div className="flex flex-wrap gap-4 text-xs">
        {segments.map((s, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <div className={`w-2.5 h-2.5 rounded-sm ${s.color}`} />
            <span className="text-muted-foreground">{s.label}:</span>
            <span className={`font-medium ${s.textColor}`}>₹{Number(s.value || 0).toLocaleString()}</span>
          </div>
        ))}
        <div className="ml-auto font-medium text-sm">
          Total: ₹{Number(bill.total_billed_amount || 0).toLocaleString()}
        </div>
      </div>
    </div>
  );
}

function LiveBillView({ billId, admissionId }: { billId: number; admissionId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showAddItem, setShowAddItem] = useState(false);
  const [itemForm, setItemForm] = useState<any>({});

  const { data: bill } = useQuery({ queryKey: ["insurance-bill", billId], queryFn: () => apiFetch(`/cashless-billing/bills/${billId}`) });
  const { data: items = [] } = useQuery({ queryKey: ["insurance-bill-items", billId], queryFn: () => apiFetch(`/cashless-billing/items/${billId}`) });

  const addItemMut = useMutation({
    mutationFn: (d: any) => apiPost("/cashless-billing/items", d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-bill-items", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bill", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bills"] });
      setShowAddItem(false);
      setItemForm({});
      toast({ title: "Item added" });
    },
  });

  const classifyMut = useMutation({
    mutationFn: () => apiPost("/cashless-billing/auto-classify", { bill_id: billId, admission_id: admissionId }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["insurance-bill-items", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bill", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bills"] });
      toast({ title: `Classified ${data.updated} items` });
    },
  });

  const statusMut = useMutation({
    mutationFn: (status: string) => apiPatch(`/cashless-billing/bills/${billId}/status`, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-bill", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bills"] });
      toast({ title: "Status updated" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const interimMut = useMutation({
    mutationFn: () => apiPost("/cashless-billing/generate-interim", { bill_id: billId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-bill", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bills"] });
      toast({ title: "Interim bill generated" });
    },
  });

  const finalMut = useMutation({
    mutationFn: () => apiPost("/cashless-billing/generate-final", { bill_id: billId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-bill", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bills"] });
      toast({ title: "Final bill generated" });
    },
  });

  const reviseMut = useMutation({
    mutationFn: () => apiPost("/cashless-billing/revise", { bill_id: billId }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["insurance-bills"] });
      toast({ title: `Revision created: ${data.bill_number}` });
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setShowAddItem(true)}>
            <Plus className="h-4 w-4 mr-1" /> Add Charge
          </Button>
          <Button size="sm" variant="outline" onClick={() => classifyMut.mutate()} disabled={classifyMut.isPending}>
            <RefreshCw className={`h-4 w-4 mr-1 ${classifyMut.isPending ? "animate-spin" : ""}`} /> Auto-Classify
          </Button>
        </div>
        <div className="flex gap-2">
          {bill?.status === "draft" && (
            <>
              <Button size="sm" variant="outline" onClick={() => interimMut.mutate()}>Generate Interim</Button>
              <Button size="sm" onClick={() => finalMut.mutate()}>Generate Final</Button>
            </>
          )}
          {bill?.status === "generated" && (
            <Button size="sm" onClick={() => statusMut.mutate("submitted")}>Submit to TPA</Button>
          )}
          {bill?.status === "submitted" && (
            <Button size="sm" variant="outline" onClick={() => statusMut.mutate("approved")}>Mark Approved</Button>
          )}
          {bill?.status === "queried" && (
            <Button size="sm" variant="outline" onClick={() => reviseMut.mutate()}>Create Revision</Button>
          )}
          {bill?.status === "approved" && (
            <Button size="sm" onClick={() => statusMut.mutate("settled")}>Mark Settled</Button>
          )}
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="p-2 text-left">Date</th>
              <th className="p-2 text-left">Source</th>
              <th className="p-2 text-left">Category</th>
              <th className="p-2 text-left">Item</th>
              <th className="p-2 text-right">Qty</th>
              <th className="p-2 text-right">Rate</th>
              <th className="p-2 text-right">Gross</th>
              <th className="p-2 text-right">TPA Pay</th>
              <th className="p-2 text-right">Patient Pay</th>
              <th className="p-2 text-left">Classification</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item: any) => (
              <tr key={item.id} className={`border-t ${item.is_excluded ? "bg-red-50/50" : item.is_package_item ? "bg-blue-50/30" : ""}`}>
                <td className="p-2 text-xs">{item.charge_date ? new Date(item.charge_date).toLocaleDateString() : ""}</td>
                <td className="p-2 text-xs capitalize">{item.charge_source}</td>
                <td className="p-2 text-xs capitalize">{item.item_category}</td>
                <td className="p-2">
                  <span className="font-medium">{item.item_name}</span>
                  {item.is_implant && <span className="ml-1 text-xs bg-purple-100 text-purple-700 px-1 rounded">Implant</span>}
                  {item.is_room_charge && <span className="ml-1 text-xs bg-blue-100 text-blue-700 px-1 rounded">Room</span>}
                  {item.is_package_item && <span className="ml-1 text-xs bg-cyan-100 text-cyan-700 px-1 rounded">Pkg</span>}
                </td>
                <td className="p-2 text-right">{item.quantity}</td>
                <td className="p-2 text-right font-mono">₹{Number(item.unit_rate || 0).toLocaleString()}</td>
                <td className="p-2 text-right font-mono">₹{Number(item.gross_amount || 0).toLocaleString()}</td>
                <td className="p-2 text-right font-mono text-green-700">₹{Number(item.tpa_payable || 0).toLocaleString()}</td>
                <td className="p-2 text-right font-mono text-red-600">₹{Number(item.patient_payable || 0).toLocaleString()}</td>
                <td className="p-2">
                  <span className={`text-xs font-medium ${CLASSIFICATION_COLORS[item.payable_classification] || ""}`}>
                    {item.payable_classification?.replace(/_/g, " ")}
                  </span>
                  {item.is_excluded && item.exclusion_reason && (
                    <div className="text-xs text-red-500 mt-0.5">{item.exclusion_reason}</div>
                  )}
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">No charges posted yet</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Dialog open={showAddItem} onOpenChange={setShowAddItem}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Add Charge Item</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><Label>Item Name</Label><Input value={itemForm.item_name || ""} onChange={e => setItemForm({ ...itemForm, item_name: e.target.value })} /></div>
            <div><Label>Category</Label>
              <Select value={itemForm.item_category || "general"} onValueChange={v => setItemForm({ ...itemForm, item_category: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">General</SelectItem>
                  <SelectItem value="room">Room & Board</SelectItem>
                  <SelectItem value="procedure">Procedure</SelectItem>
                  <SelectItem value="pharmacy">Pharmacy</SelectItem>
                  <SelectItem value="lab">Lab/Pathology</SelectItem>
                  <SelectItem value="radiology">Radiology</SelectItem>
                  <SelectItem value="ot">Operation Theater</SelectItem>
                  <SelectItem value="consumable">Consumable</SelectItem>
                  <SelectItem value="implant">Implant</SelectItem>
                  <SelectItem value="doctor_fee">Doctor Fee</SelectItem>
                  <SelectItem value="nursing">Nursing</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label>Source</Label>
              <Select value={itemForm.charge_source || "billing"} onValueChange={v => setItemForm({ ...itemForm, charge_source: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="billing">Billing</SelectItem>
                  <SelectItem value="pharmacy">Pharmacy</SelectItem>
                  <SelectItem value="lab">Lab</SelectItem>
                  <SelectItem value="radiology">Radiology</SelectItem>
                  <SelectItem value="ot">OT</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label>Quantity</Label><Input type="number" value={itemForm.quantity || "1"} onChange={e => setItemForm({ ...itemForm, quantity: e.target.value })} /></div>
            <div><Label>Unit Rate (₹)</Label><Input type="number" value={itemForm.unit_rate || ""} onChange={e => setItemForm({ ...itemForm, unit_rate: e.target.value })} /></div>
            <div className="col-span-2 flex gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={itemForm.is_room_charge || false} onChange={e => setItemForm({ ...itemForm, is_room_charge: e.target.checked })} />
                Room Charge
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={itemForm.is_implant || false} onChange={e => setItemForm({ ...itemForm, is_implant: e.target.checked })} />
                Implant
              </label>
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => addItemMut.mutate({
              ...itemForm,
              bill_id: billId,
              admission_id: admissionId,
              quantity: Number(itemForm.quantity || 1),
              unit_rate: Number(itemForm.unit_rate || 0),
            })} disabled={!itemForm.item_name || addItemMut.isPending}>
              Add Item
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SplitSummaryDetail({ billId, admissionId }: { billId: number; admissionId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: bill } = useQuery({ queryKey: ["insurance-bill", billId], queryFn: () => apiFetch(`/cashless-billing/bills/${billId}`) });
  const { data: items = [] } = useQuery({ queryKey: ["insurance-bill-items", billId], queryFn: () => apiFetch(`/cashless-billing/items/${billId}`) });

  const roomCheckMut = useMutation({
    mutationFn: () => apiPost("/cashless-billing/room-rent-check", { bill_id: billId, admission_id: admissionId }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["insurance-bill-items", billId] });
      qc.invalidateQueries({ queryKey: ["insurance-bill", billId] });
      if (data.alert) toast({ title: "Room Upgrade Alert", description: data.alert_message, variant: "destructive" });
      else toast({ title: "Room rent check complete" });
    },
  });

  if (!bill) return null;

  const byClassification: Record<string, any[]> = {};
  items.forEach((item: any) => {
    const cls = item.payable_classification || "tpa_payable";
    if (!byClassification[cls]) byClassification[cls] = [];
    byClassification[cls].push(item);
  });

  const summaryCards = [
    { label: "Total Billed", value: bill.total_billed_amount, color: "border-blue-200 bg-blue-50" },
    { label: "TPA Payable", value: bill.tpa_payable_amount, color: "border-green-200 bg-green-50" },
    { label: "Patient Payable", value: bill.patient_payable_amount, color: "border-red-200 bg-red-50" },
    { label: "Co-Pay", value: bill.copay_amount, color: "border-amber-200 bg-amber-50" },
    { label: "Excluded", value: bill.excluded_amount, color: "border-gray-200 bg-gray-50" },
    { label: "Room Upgrade", value: bill.room_upgrade_amount, color: "border-orange-200 bg-orange-50" },
    { label: "Package Savings", value: bill.package_savings_amount, color: "border-cyan-200 bg-cyan-50" },
    { label: "Shortfall", value: bill.shortfall_amount, color: "border-pink-200 bg-pink-50" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">Detailed Split Summary</h3>
        <Button size="sm" variant="outline" onClick={() => roomCheckMut.mutate()} disabled={roomCheckMut.isPending}>
          <RefreshCw className={`h-4 w-4 mr-1 ${roomCheckMut.isPending ? "animate-spin" : ""}`} /> Run Room Rent Check
        </Button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {summaryCards.map((c, i) => (
          <div key={i} className={`border rounded-lg p-3 ${c.color}`}>
            <div className="text-xs text-muted-foreground">{c.label}</div>
            <div className="text-lg font-bold mt-1">₹{Number(c.value || 0).toLocaleString()}</div>
          </div>
        ))}
      </div>

      {Object.entries(byClassification).map(([cls, clsItems]) => (
        <div key={cls} className="border rounded-lg overflow-hidden">
          <div className="bg-muted/50 p-2 flex items-center justify-between">
            <span className={`font-medium text-sm capitalize ${CLASSIFICATION_COLORS[cls] || ""}`}>{cls.replace(/_/g, " ")}</span>
            <span className="text-xs text-muted-foreground">{clsItems.length} items — ₹{clsItems.reduce((s: number, i: any) => s + (i.gross_amount || 0), 0).toLocaleString()}</span>
          </div>
          <table className="w-full text-xs">
            <tbody>
              {clsItems.map((item: any) => (
                <tr key={item.id} className="border-t">
                  <td className="p-1.5">{item.item_name}</td>
                  <td className="p-1.5 text-right font-mono">₹{Number(item.gross_amount || 0).toLocaleString()}</td>
                  <td className="p-1.5 text-right font-mono text-green-700">₹{Number(item.tpa_payable || 0).toLocaleString()}</td>
                  <td className="p-1.5 text-right font-mono text-red-600">₹{Number(item.patient_payable || 0).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

function PackageGroupsView({ billId, admissionId }: { billId: number; admissionId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [expandedPkg, setExpandedPkg] = useState<number | null>(null);
  const [showNewPkg, setShowNewPkg] = useState(false);
  const [pkgForm, setPkgForm] = useState<any>({});

  const { data: packages = [] } = useQuery({ queryKey: ["insurance-packages", billId], queryFn: () => apiFetch(`/cashless-billing/packages/${billId}`) });

  const createPkgMut = useMutation({
    mutationFn: (d: any) => apiPost("/cashless-billing/packages", d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["insurance-packages", billId] });
      setShowNewPkg(false);
      setPkgForm({});
      toast({ title: "Package group created" });
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Package Billing Groups</h3>
        <Button size="sm" onClick={() => setShowNewPkg(true)}><Plus className="h-4 w-4 mr-1" /> New Package</Button>
      </div>

      {packages.length === 0 && (
        <div className="border rounded-lg p-8 text-center text-muted-foreground">
          <Package className="h-8 w-8 mx-auto mb-2 opacity-50" />
          <p>No package billing groups yet</p>
        </div>
      )}

      {packages.map((pkg: any) => (
        <div key={pkg.id} className="border rounded-lg overflow-hidden">
          <div className="bg-muted/30 p-3 flex items-center justify-between cursor-pointer" onClick={() => setExpandedPkg(expandedPkg === pkg.id ? null : pkg.id)}>
            <div className="flex items-center gap-2">
              {expandedPkg === pkg.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              <span className="font-medium">{pkg.package_name}</span>
              {pkg.package_code && <span className="text-xs font-mono text-muted-foreground">{pkg.package_code}</span>}
            </div>
            <div className="flex items-center gap-4 text-sm">
              <span>Package: <span className="font-mono font-medium">₹{Number(pkg.package_rate || 0).toLocaleString()}</span></span>
              <span>Actual: <span className="font-mono">₹{Number(pkg.actual_charges_total || 0).toLocaleString()}</span></span>
              {pkg.package_savings > 0 && <span className="text-green-600">Savings: ₹{Number(pkg.package_savings).toLocaleString()}</span>}
            </div>
          </div>
          {expandedPkg === pkg.id && (
            <div className="p-3 border-t">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs mb-3">
                <div>Includes Room: {pkg.includes_room ? <Check className="inline h-3 w-3 text-green-600" /> : <X className="inline h-3 w-3 text-red-400" />}</div>
                <div>Includes Pharmacy: {pkg.includes_pharmacy ? <Check className="inline h-3 w-3 text-green-600" /> : <X className="inline h-3 w-3 text-red-400" />}</div>
                <div>Includes Consumables: {pkg.includes_consumables ? <Check className="inline h-3 w-3 text-green-600" /> : <X className="inline h-3 w-3 text-red-400" />}</div>
                <div>Includes Doctor Fee: {pkg.includes_doctor_fee ? <Check className="inline h-3 w-3 text-green-600" /> : <X className="inline h-3 w-3 text-red-400" />}</div>
              </div>
              {pkg.items?.length > 0 ? (
                <table className="w-full text-xs">
                  <thead className="bg-muted/50"><tr><th className="p-1.5 text-left">Item</th><th className="p-1.5 text-right">Amount</th></tr></thead>
                  <tbody>
                    {pkg.items.map((item: any, i: number) => (
                      <tr key={i} className="border-t">
                        <td className="p-1.5">{item.item_name}</td>
                        <td className="p-1.5 text-right font-mono">₹{Number(item.gross_amount || 0).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="text-xs text-muted-foreground">No items assigned to this package yet</p>}
              <p className="text-xs text-muted-foreground mt-2">Implants are always billed separately from package</p>
            </div>
          )}
        </div>
      ))}

      <Dialog open={showNewPkg} onOpenChange={setShowNewPkg}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create Package Group</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Package Name</Label><Input value={pkgForm.package_name || ""} onChange={e => setPkgForm({ ...pkgForm, package_name: e.target.value })} /></div>
            <div><Label>Package Code</Label><Input value={pkgForm.package_code || ""} onChange={e => setPkgForm({ ...pkgForm, package_code: e.target.value })} /></div>
            <div><Label>Package Rate (₹)</Label><Input type="number" value={pkgForm.package_rate || ""} onChange={e => setPkgForm({ ...pkgForm, package_rate: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pkgForm.includes_room || false} onChange={e => setPkgForm({ ...pkgForm, includes_room: e.target.checked })} /> Includes Room</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pkgForm.includes_pharmacy || false} onChange={e => setPkgForm({ ...pkgForm, includes_pharmacy: e.target.checked })} /> Includes Pharmacy</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pkgForm.includes_consumables || false} onChange={e => setPkgForm({ ...pkgForm, includes_consumables: e.target.checked })} /> Includes Consumables</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pkgForm.includes_doctor_fee || false} onChange={e => setPkgForm({ ...pkgForm, includes_doctor_fee: e.target.checked })} /> Includes Doctor Fee</label>
            </div>
            <div><Label>Max Stay Days</Label><Input type="number" value={pkgForm.max_stay_days || ""} onChange={e => setPkgForm({ ...pkgForm, max_stay_days: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button onClick={() => createPkgMut.mutate({
              ...pkgForm, bill_id: billId, admission_id: admissionId,
              package_rate: Number(pkgForm.package_rate || 0),
              max_stay_days: pkgForm.max_stay_days ? Number(pkgForm.max_stay_days) : null,
            })} disabled={!pkgForm.package_name}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function NonPayablesView({ billId }: { billId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: nonPayables = [] } = useQuery({ queryKey: ["bill-non-payables", billId], queryFn: () => apiFetch(`/cashless-billing/non-payables/${billId}`) });

  const disputeMut = useMutation({
    mutationFn: ({ id, is_disputed, dispute_notes }: any) => apiPatch(`/cashless-billing/non-payables/${id}/dispute`, { is_disputed, dispute_notes }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["bill-non-payables", billId] });
      toast({ title: "Updated" });
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Non-Payable Items</h3>
        <Button size="sm" variant="outline" onClick={() => window.print()}>
          <Printer className="h-4 w-4 mr-1" /> Print List
        </Button>
      </div>

      {nonPayables.length === 0 ? (
        <div className="border rounded-lg p-8 text-center text-muted-foreground">
          <Ban className="h-8 w-8 mx-auto mb-2 opacity-50" />
          <p>No non-payable items</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="p-2 text-left">Item</th>
                <th className="p-2 text-right">Amount</th>
                <th className="p-2 text-left">Reason</th>
                <th className="p-2 text-left">Category</th>
                <th className="p-2 text-left">Status</th>
                <th className="p-2 text-left">Actions</th>
              </tr>
            </thead>
            <tbody>
              {nonPayables.map((np: any) => (
                <tr key={np.id} className="border-t">
                  <td className="p-2 font-medium">{np.item_name}</td>
                  <td className="p-2 text-right font-mono text-red-600">₹{Number(np.amount || 0).toLocaleString()}</td>
                  <td className="p-2 text-xs">{np.reason}</td>
                  <td className="p-2 text-xs capitalize">{np.reason_category}</td>
                  <td className="p-2">
                    {np.is_disputed ? (
                      <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-700 font-medium">Disputed</span>
                    ) : (
                      <span className="text-xs px-2 py-0.5 rounded bg-red-100 text-red-700 font-medium">Non-Payable</span>
                    )}
                  </td>
                  <td className="p-2">
                    {!np.is_disputed ? (
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => disputeMut.mutate({ id: np.id, is_disputed: true, dispute_notes: "Under review" })}>
                        Dispute
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => disputeMut.mutate({ id: np.id, is_disputed: false, dispute_notes: null })}>
                        Resolve
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="text-xs text-muted-foreground">
        Total non-payable: ₹{nonPayables.reduce((s: number, np: any) => s + (np.amount || 0), 0).toLocaleString()}
      </div>
    </div>
  );
}

function BillComparisonView({ billId }: { billId: number }) {
  const { data: bill } = useQuery({ queryKey: ["insurance-bill", billId], queryFn: () => apiFetch(`/cashless-billing/bills/${billId}`) });
  if (!bill) return null;

  const approved = bill.approved_amount || 0;
  const billed = bill.total_billed_amount || 0;
  const settled = bill.settlement_amount || 0;
  const shortfall = bill.shortfall_amount || 0;
  const maxVal = Math.max(approved, billed, settled, 1);

  const bars = [
    { label: "Approved Amount", value: approved, color: "bg-blue-500" },
    { label: "Billed Amount", value: billed, color: "bg-indigo-500" },
    { label: "Settlement Received", value: settled, color: "bg-green-500" },
  ];

  return (
    <div className="space-y-6">
      <h3 className="font-semibold">Bill Comparison: Approved vs Billed vs Settlement</h3>

      <div className="space-y-4">
        {bars.map((bar, i) => (
          <div key={i}>
            <div className="flex justify-between text-sm mb-1">
              <span>{bar.label}</span>
              <span className="font-mono font-medium">₹{Number(bar.value).toLocaleString()}</span>
            </div>
            <div className="h-8 bg-gray-100 rounded-lg overflow-hidden">
              <div className={`h-full ${bar.color} rounded-lg transition-all flex items-center justify-end pr-2`}
                style={{ width: `${(bar.value / maxVal) * 100}%` }}>
                {bar.value > 0 && <span className="text-xs text-white font-medium">{((bar.value / maxVal) * 100).toFixed(0)}%</span>}
              </div>
            </div>
          </div>
        ))}
      </div>

      {shortfall > 0 && (
        <div className="border border-amber-200 bg-amber-50 rounded-lg p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-600 mt-0.5" />
          <div>
            <p className="font-medium text-amber-800">Shortfall Detected</p>
            <p className="text-sm text-amber-700 mt-1">
              Billed amount exceeds approved amount by <span className="font-mono font-bold">₹{Number(shortfall).toLocaleString()}</span>.
              This amount will be patient-payable unless additional pre-auth enhancement is obtained.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">TPA Payable</div>
          <div className="text-2xl font-bold text-green-700 mt-1">₹{Number(bill.tpa_payable_amount || 0).toLocaleString()}</div>
        </div>
        <div className="border rounded-lg p-4">
          <div className="text-sm text-muted-foreground">Patient Payable</div>
          <div className="text-2xl font-bold text-red-600 mt-1">₹{Number(bill.patient_payable_amount || 0).toLocaleString()}</div>
        </div>
      </div>

      {bill.version > 1 && (
        <div className="border rounded-lg p-3">
          <p className="text-sm font-medium mb-2">Bill Versions</p>
          <p className="text-xs text-muted-foreground">Current: Version {bill.version} {bill.parent_bill_id ? `(revised from bill #${bill.parent_bill_id})` : ""}</p>
          {bill.change_log?.map((log: any, i: number) => (
            <div key={i} className="text-xs mt-1 text-muted-foreground">
              {new Date(log.timestamp).toLocaleString()}: {log.field} — {log.oldValue} → {log.newValue}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CghsPmjayView({ billId }: { billId: number }) {
  const { toast } = useToast();

  const cghsCheckMut = useMutation({
    mutationFn: () => apiPost("/cashless-billing/cghs-check", { bill_id: billId }),
  });

  const pmjayCheckMut = useMutation({
    mutationFn: () => apiPost("/cashless-billing/pmjay-check", { bill_id: billId }),
  });

  return (
    <div className="space-y-6">
      <h3 className="font-semibold">CGHS & PMJAY Compliance</h3>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="border rounded-lg p-4 space-y-3">
          <h4 className="font-medium">CGHS Rate Check</h4>
          <p className="text-sm text-muted-foreground">Verify all charges against CGHS rate schedule and ward entitlement per pay level</p>
          <Button size="sm" onClick={() => cghsCheckMut.mutate()} disabled={cghsCheckMut.isPending}>
            Run CGHS Check
          </Button>
          {cghsCheckMut.data && (
            <div className="mt-3 space-y-2">
              {!cghsCheckMut.data.is_cghs ? (
                <p className="text-sm text-muted-foreground">This bill is not under CGHS scheme</p>
              ) : (
                <>
                  <p className="text-sm">Scheme: <span className="font-medium">{cghsCheckMut.data.scheme_name}</span></p>
                  <p className="text-sm">Ward Entitlement: <span className="font-medium capitalize">{cghsCheckMut.data.ward_entitlement}</span></p>
                  <p className="text-sm">Total Items: {cghsCheckMut.data.total_items}</p>
                  {cghsCheckMut.data.mismatch_count > 0 ? (
                    <div className="border border-red-200 bg-red-50 rounded-lg p-3 space-y-2">
                      <p className="text-sm font-medium text-red-700">{cghsCheckMut.data.mismatch_count} Rate Mismatch(es)</p>
                      {cghsCheckMut.data.mismatches.map((m: any, i: number) => (
                        <div key={i} className="text-xs border-t border-red-200 pt-1">
                          <span className="font-medium">{m.item_name}</span>
                          <div className="flex gap-3 mt-0.5">
                            <span>Billed: <span className="font-mono text-red-600">₹{Number(m.billed_rate).toLocaleString()}</span></span>
                            <span>CGHS: <span className="font-mono text-green-600">₹{Number(m.cghs_rate).toLocaleString()}</span></span>
                            <span>Diff: <span className="font-mono text-red-600">₹{Number(m.difference).toLocaleString()}</span></span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="border border-green-200 bg-green-50 rounded-lg p-3">
                      <p className="text-sm text-green-700 flex items-center gap-1"><Check className="h-4 w-4" /> All rates compliant with CGHS schedule</p>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="border rounded-lg p-4 space-y-3">
          <h4 className="font-medium">PMJAY / Ayushman Check</h4>
          <p className="text-sm text-muted-foreground">Verify HBP package inclusions and no balance billing to patient per NHA guidelines</p>
          <Button size="sm" onClick={() => pmjayCheckMut.mutate()} disabled={pmjayCheckMut.isPending}>
            Run PMJAY Check
          </Button>
          {pmjayCheckMut.data && (
            <div className="mt-3 space-y-2">
              {!pmjayCheckMut.data.is_pmjay ? (
                <p className="text-sm text-muted-foreground">This bill is not under PMJAY scheme</p>
              ) : (
                <>
                  <p className="text-sm">Scheme: <span className="font-medium">{pmjayCheckMut.data.scheme_name}</span></p>
                  <p className="text-sm">Total Billed: <span className="font-mono">₹{Number(pmjayCheckMut.data.total_billed).toLocaleString()}</span></p>
                  <p className="text-sm">Package Rate: <span className="font-mono">₹{Number(pmjayCheckMut.data.total_package_rate).toLocaleString()}</span></p>
                  {pmjayCheckMut.data.compliance_status === 'compliant' ? (
                    <div className="border border-green-200 bg-green-50 rounded-lg p-3">
                      <p className="text-sm text-green-700 flex items-center gap-1"><Check className="h-4 w-4" /> No balance billing — PMJAY compliant</p>
                    </div>
                  ) : (
                    <div className="border border-red-200 bg-red-50 rounded-lg p-3 space-y-2">
                      <p className="text-sm font-medium text-red-700 flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> Balance Billing Violation</p>
                      {pmjayCheckMut.data.balance_billing_violations?.map((v: any, i: number) => (
                        <div key={i} className="text-xs">
                          {v.item_name}: Patient charged ₹{Number(v.patient_payable).toLocaleString()}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function NewBillDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (billId: number, admissionId: number) => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<any>({});
  const { data: admissions = [] } = useQuery({
    queryKey: ["ipd-admissions-active"],
    queryFn: () => apiFetch("/cashless-billing/bills").then(() => []).catch(() => []),
    enabled: false,
  });

  const createMut = useMutation({
    mutationFn: (d: any) => apiPost("/cashless-billing/bills", d),
    onSuccess: (data) => {
      toast({ title: `Bill created: ${data.bill_number}` });
      onCreated(data.id, data.admission_id);
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Create Insurance Bill</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Admission ID</Label><Input type="number" value={form.admission_id || ""} onChange={e => setForm({ ...form, admission_id: e.target.value })} placeholder="IPD Admission ID" /></div>
          <div><Label>Patient ID</Label><Input type="number" value={form.patient_id || ""} onChange={e => setForm({ ...form, patient_id: e.target.value })} placeholder="Patient ID" /></div>
          <div><Label>Bill Type</Label>
            <Select value={form.bill_type || "interim"} onValueChange={v => setForm({ ...form, bill_type: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="interim">Interim</SelectItem>
                <SelectItem value="final">Final</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Billing Mode</Label>
            <Select value={form.billing_mode || "cashless"} onValueChange={v => setForm({ ...form, billing_mode: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="cashless">Cashless</SelectItem>
                <SelectItem value="reimbursement">Reimbursement</SelectItem>
                <SelectItem value="cghs">CGHS</SelectItem>
                <SelectItem value="pmjay">PMJAY</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>TPA ID (optional)</Label><Input type="number" value={form.tpa_id || ""} onChange={e => setForm({ ...form, tpa_id: e.target.value })} /></div>
          <div><Label>Policy Number (optional)</Label><Input value={form.policy_number || ""} onChange={e => setForm({ ...form, policy_number: e.target.value })} /></div>
          <div><Label>Approved Amount (optional)</Label><Input type="number" value={form.approved_amount || ""} onChange={e => setForm({ ...form, approved_amount: e.target.value })} /></div>
        </div>
        <DialogFooter>
          <Button onClick={() => createMut.mutate({
            ...form,
            admission_id: Number(form.admission_id),
            patient_id: Number(form.patient_id),
            tpa_id: form.tpa_id ? Number(form.tpa_id) : null,
            approved_amount: form.approved_amount ? Number(form.approved_amount) : 0,
          })} disabled={!form.admission_id || !form.patient_id || createMut.isPending}>
            Create Bill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatCard({ label, value, sub }: { label: string; value: any; sub?: string }) {
  return (
    <div className="border rounded-lg p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-bold mt-1">{value}</div>
      {sub && <div className="text-xs text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}
