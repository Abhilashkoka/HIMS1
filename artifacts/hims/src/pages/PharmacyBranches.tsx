import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  Building2, Search, Plus, MapPin, Clock, Shield, Package,
  ArrowRightLeft, CheckCircle, XCircle, AlertTriangle, Eye,
  ChevronRight, Truck, ArrowRight, RefreshCw
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

async function apiFetch(url: string) {
  const res = await authFetch(`${API}${url}`, { headers: headers() });
  if (!res.ok) throw new Error("Failed to fetch");
  return res.json();
}
async function apiPost(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}
async function apiPut(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

type SubTab = "network" | "transfers" | "crosslookup" | "consolidated" | "manage";

const PHARMACY_TYPES: Record<string, { label: string; color: string }> = {
  main: { label: "Main Pharmacy", color: "bg-blue-100 text-blue-800" },
  satellite: { label: "Satellite", color: "bg-purple-100 text-purple-800" },
  emergency: { label: "Emergency", color: "bg-red-100 text-red-800" },
  OTC_kiosk: { label: "OTC Kiosk", color: "bg-green-100 text-green-800" },
};

const TRANSFER_STATUS: Record<string, { label: string; color: string }> = {
  requested: { label: "Requested", color: "bg-yellow-100 text-yellow-800" },
  approved: { label: "Approved", color: "bg-blue-100 text-blue-800" },
  rejected: { label: "Rejected", color: "bg-red-100 text-red-800" },
  dispatched: { label: "Dispatched", color: "bg-indigo-100 text-indigo-800" },
  in_transit: { label: "In Transit", color: "bg-purple-100 text-purple-800" },
  received: { label: "Received", color: "bg-green-100 text-green-800" },
  cancelled: { label: "Cancelled", color: "bg-gray-100 text-gray-700" },
};

const PRIORITY_COLORS: Record<string, string> = {
  normal: "text-gray-600",
  urgent: "text-amber-600 font-semibold",
  stat: "text-red-600 font-bold",
};

export default function PharmacyBranches() {
  const [subTab, setSubTab] = useState<SubTab>("network");

  const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
    { id: "network", label: "Network Map", icon: Building2 },
    { id: "transfers", label: "Inter-Pharmacy Transfers", icon: ArrowRightLeft },
    { id: "crosslookup", label: "Cross-Pharmacy Lookup", icon: Search },
    { id: "consolidated", label: "Consolidated Stock", icon: Package },
    { id: "manage", label: "Manage Pharmacies", icon: MapPin },
  ];

  return (
    <div className="space-y-4">
      <div className="flex gap-1 bg-muted/30 rounded-lg p-1">
        {SUB_TABS.map((t) => (
          <button key={t.id} onClick={() => setSubTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
              subTab === t.id ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="h-3.5 w-3.5" />{t.label}
          </button>
        ))}
      </div>

      {subTab === "network" && <NetworkOverview />}
      {subTab === "transfers" && <TransfersTab />}
      {subTab === "crosslookup" && <CrossLookupTab />}
      {subTab === "consolidated" && <ConsolidatedStockTab />}
      {subTab === "manage" && <ManagePharmaciesTab />}
    </div>
  );
}

function NetworkOverview() {
  const { data, isLoading } = useQuery({ queryKey: ["pharmacy-network"], queryFn: () => apiFetch("/pharmacy/branches/network/overview") });

  if (isLoading) return <div className="text-center py-12 text-muted-foreground">Loading network overview...</div>;
  if (!data) return null;

  const { branches, totals } = data;
  const mainPharmacies = branches.filter((b: any) => b.pharmacy_type === "main");
  const satellites = branches.filter((b: any) => b.pharmacy_type === "satellite");
  const emergencyPharmacies = branches.filter((b: any) => b.pharmacy_type === "emergency");
  const kiosks = branches.filter((b: any) => b.pharmacy_type === "OTC_kiosk");

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-4 gap-4">
        <KpiCard label="Total Pharmacies" value={totals.total_pharmacies} sub={`${totals.active_pharmacies} active`} />
        <KpiCard label="Total Stock Value" value={`Rs ${Number(totals.total_stock_value || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`} />
        <KpiCard label="Total Stock Units" value={Number(totals.total_stock_qty || 0).toLocaleString()} />
        <KpiCard label="Pending Transfers" value={branches.reduce((s: number, b: any) => s + Number(b.pending_transfers || 0), 0)} accent={true} />
      </div>

      {[
        { title: "Central / Main Pharmacies", items: mainPharmacies, icon: Building2 },
        { title: "Emergency Pharmacies", items: emergencyPharmacies, icon: AlertTriangle },
        { title: "Satellite Pharmacies", items: satellites, icon: MapPin },
        { title: "OTC Kiosks", items: kiosks, icon: Package },
      ].filter(g => g.items.length > 0).map((group) => (
        <div key={group.title}>
          <h3 className="text-sm font-semibold text-muted-foreground mb-2 flex items-center gap-2">
            <group.icon className="h-4 w-4" />{group.title}
          </h3>
          <div className="grid grid-cols-2 gap-3">
            {group.items.map((b: any) => (
              <PharmacyCard key={b.id} branch={b} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function PharmacyCard({ branch: b }: { branch: any }) {
  const typeInfo = PHARMACY_TYPES[b.pharmacy_type] || { label: b.pharmacy_type, color: "bg-gray-100" };
  const isLicenseExpiring = b.license_valid_upto && new Date(b.license_valid_upto) < new Date(Date.now() + 90 * 86400000);
  const isLicenseExpired = b.license_valid_upto && new Date(b.license_valid_upto) < new Date();

  return (
    <div className="border rounded-lg p-4 bg-background hover:shadow-sm transition-shadow">
      <div className="flex items-start justify-between mb-3">
        <div>
          <div className="font-semibold text-sm">{b.pharmacy_name}</div>
          {b.branch_name && <div className="text-xs text-muted-foreground">{b.branch_name}</div>}
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${typeInfo.color}`}>{typeInfo.label}</span>
          {b.is_24x7 && <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-emerald-100 text-emerald-700">24x7</span>}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 mb-3">
        <div className="text-center p-2 bg-muted/30 rounded">
          <div className="text-sm font-bold">{Number(b.stock_items || 0)}</div>
          <div className="text-[10px] text-muted-foreground">Stock Items</div>
        </div>
        <div className="text-center p-2 bg-muted/30 rounded">
          <div className="text-sm font-bold">{Number(b.total_qty || 0).toLocaleString()}</div>
          <div className="text-[10px] text-muted-foreground">Total Units</div>
        </div>
        <div className="text-center p-2 bg-muted/30 rounded">
          <div className="text-sm font-bold text-blue-700">Rs {Number(b.stock_value || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}</div>
          <div className="text-[10px] text-muted-foreground">Stock Value</div>
        </div>
      </div>

      <div className="space-y-1.5 text-xs text-muted-foreground">
        {b.pharmacist_name && (
          <div className="flex items-center gap-1.5"><Shield className="h-3 w-3" />Responsible: {b.pharmacist_name}</div>
        )}
        {b.drug_license_number && (
          <div className={`flex items-center gap-1.5 ${isLicenseExpired ? 'text-red-600' : isLicenseExpiring ? 'text-amber-600' : ''}`}>
            <CheckCircle className="h-3 w-3" />DL: {b.drug_license_number}
            {b.license_valid_upto && <span className="ml-1">(valid upto {new Date(b.license_valid_upto).toLocaleDateString("en-IN")})</span>}
          </div>
        )}
        {b.prescription_routing?.length > 0 && (
          <div className="flex items-center gap-1.5"><ArrowRight className="h-3 w-3" />Routes: {b.prescription_routing.join(", ")}</div>
        )}
        {Number(b.near_expiry) > 0 && (
          <div className="flex items-center gap-1.5 text-amber-600"><AlertTriangle className="h-3 w-3" />{b.near_expiry} near-expiry items</div>
        )}
        {Number(b.pending_transfers) > 0 && (
          <div className="flex items-center gap-1.5 text-blue-600"><ArrowRightLeft className="h-3 w-3" />{b.pending_transfers} pending transfers</div>
        )}
      </div>
    </div>
  );
}

function TransfersTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [selectedTransfer, setSelectedTransfer] = useState<any>(null);

  const { data: branches } = useQuery({ queryKey: ["pharmacy-branches-list"], queryFn: () => apiFetch("/pharmacy/branches") });
  const { data: transfers, isLoading } = useQuery({
    queryKey: ["pharmacy-transfers", statusFilter],
    queryFn: () => apiFetch(`/pharmacy/transfers${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`),
  });

  const approveMut = useMutation({
    mutationFn: (id: number) => apiPut(`/pharmacy/transfers/${id}/approve`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharmacy-transfers"] }); toast({ title: "Transfer approved" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const rejectMut = useMutation({
    mutationFn: (id: number) => apiPut(`/pharmacy/transfers/${id}/reject`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharmacy-transfers"] }); toast({ title: "Transfer rejected" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const dispatchMut = useMutation({
    mutationFn: (id: number) => apiPut(`/pharmacy/transfers/${id}/dispatch`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharmacy-transfers"] }); toast({ title: "Transfer dispatched" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const receiveMut = useMutation({
    mutationFn: (id: number) => apiPut(`/pharmacy/transfers/${id}/receive`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharmacy-transfers"] }); toast({ title: "Transfer received & stock updated" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex gap-2 items-center">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-44"><SelectValue placeholder="Filter by status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="requested">Requested</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="dispatched">Dispatched</SelectItem>
              <SelectItem value="received">Received</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" onClick={() => setShowCreate(true)}><Plus className="h-4 w-4 mr-1" />New Transfer Request</Button>
      </div>

      {isLoading ? <div className="text-center py-8 text-muted-foreground">Loading transfers...</div> : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-3 font-medium">Transfer #</th>
                <th className="text-left p-3 font-medium">From</th>
                <th className="text-left p-3 font-medium">To</th>
                <th className="text-left p-3 font-medium">Items</th>
                <th className="text-left p-3 font-medium">Priority</th>
                <th className="text-left p-3 font-medium">Status</th>
                <th className="text-left p-3 font-medium">Requested</th>
                <th className="text-left p-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(transfers || []).map((t: any) => {
                const items = typeof t.items === 'string' ? JSON.parse(t.items) : (t.items || []);
                const statusInfo = TRANSFER_STATUS[t.status] || { label: t.status, color: "bg-gray-100" };
                return (
                  <tr key={t.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => setSelectedTransfer(t)}>
                    <td className="p-3 font-mono text-xs">{t.transfer_number}</td>
                    <td className="p-3">{t.from_pharmacy_name}</td>
                    <td className="p-3">{t.to_pharmacy_name}</td>
                    <td className="p-3">{items.length} drug(s)</td>
                    <td className={`p-3 ${PRIORITY_COLORS[t.priority] || ''}`}>{t.priority?.toUpperCase()}</td>
                    <td className="p-3"><span className={`text-[10px] px-2 py-0.5 rounded-full ${statusInfo.color}`}>{statusInfo.label}</span></td>
                    <td className="p-3 text-xs text-muted-foreground">{t.requested_at ? new Date(t.requested_at).toLocaleDateString("en-IN") : "-"}</td>
                    <td className="p-3" onClick={e => e.stopPropagation()}>
                      <div className="flex gap-1">
                        {t.status === "requested" && (
                          <>
                            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => approveMut.mutate(t.id)}>
                              <CheckCircle className="h-3 w-3 mr-1" />Approve
                            </Button>
                            <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => rejectMut.mutate(t.id)}>
                              <XCircle className="h-3 w-3 mr-1" />Reject
                            </Button>
                          </>
                        )}
                        {t.status === "approved" && (
                          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => dispatchMut.mutate(t.id)}>
                            <Truck className="h-3 w-3 mr-1" />Dispatch
                          </Button>
                        )}
                        {t.status === "dispatched" && (
                          <Button size="sm" variant="outline" className="h-7 text-xs text-green-700" onClick={() => receiveMut.mutate(t.id)}>
                            <CheckCircle className="h-3 w-3 mr-1" />Receive
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {(transfers || []).length === 0 && (
                <tr><td colSpan={8} className="text-center py-8 text-muted-foreground">No transfers found</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {showCreate && <CreateTransferDialog branches={branches || []} onClose={() => setShowCreate(false)} />}
      {selectedTransfer && <TransferDetailDialog transfer={selectedTransfer} onClose={() => setSelectedTransfer(null)} />}
    </div>
  );
}

function CreateTransferDialog({ branches, onClose }: { branches: any[]; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [priority, setPriority] = useState("normal");
  const [reason, setReason] = useState("");
  const [items, setItems] = useState<{ drug_master_id: number; brand_name: string; batch_no: string; expiry_date: string; qty: number; mrp?: number }[]>([]);
  const [drugSearch, setDrugSearch] = useState("");

  const { data: availableStock } = useQuery({
    queryKey: ["transfer-stock-lookup", fromId, drugSearch],
    queryFn: () => drugSearch.length >= 2 && fromId ? apiFetch(`/pharmacy/branches/stock/cross-lookup?q=${encodeURIComponent(drugSearch)}`) : Promise.resolve([]),
    enabled: drugSearch.length >= 2 && !!fromId,
  });

  const filteredStock = (availableStock || []).filter((s: any) => String(s.pharmacy_branch_id) === fromId);

  const createMut = useMutation({
    mutationFn: (data: any) => apiPost("/pharmacy/transfers", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharmacy-transfers"] }); toast({ title: "Transfer request created" }); onClose(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const addItem = (stock: any) => {
    if (items.find(i => i.drug_master_id === stock.drug_id && i.batch_no === stock.batch_no)) return;
    setItems([...items, { drug_master_id: stock.drug_id, brand_name: stock.brand_name, batch_no: stock.batch_no, expiry_date: stock.expiry_date, qty: 1, mrp: stock.mrp }]);
    setDrugSearch("");
  };

  const updateItemQty = (idx: number, qty: number) => {
    const updated = [...items];
    updated[idx] = { ...updated[idx], qty };
    setItems(updated);
  };

  const removeItem = (idx: number) => setItems(items.filter((_, i) => i !== idx));

  const handleSubmit = () => {
    if (!fromId || !toId || items.length === 0) return;
    createMut.mutate({
      from_pharmacy_id: Number(fromId),
      to_pharmacy_id: Number(toId),
      items,
      reason: reason || undefined,
      priority,
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>New Inter-Pharmacy Transfer Request</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Source Pharmacy</Label>
              <Select value={fromId} onValueChange={setFromId}>
                <SelectTrigger><SelectValue placeholder="Select source" /></SelectTrigger>
                <SelectContent>
                  {branches.map((b: any) => (
                    <SelectItem key={b.id} value={String(b.id)}>{b.pharmacy_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Destination Pharmacy</Label>
              <Select value={toId} onValueChange={setToId}>
                <SelectTrigger><SelectValue placeholder="Select destination" /></SelectTrigger>
                <SelectContent>
                  {branches.filter((b: any) => String(b.id) !== fromId).map((b: any) => (
                    <SelectItem key={b.id} value={String(b.id)}>{b.pharmacy_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={priority} onValueChange={setPriority}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="normal">Normal</SelectItem>
                  <SelectItem value="urgent">Urgent</SelectItem>
                  <SelectItem value="stat">STAT (Immediate)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Reason</Label>
              <Input value={reason} onChange={e => setReason(e.target.value)} placeholder="Stock replenishment, emergency need..." />
            </div>
          </div>

          {fromId && (
            <div className="space-y-2">
              <Label>Add Drugs (search from source pharmacy stock)</Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-9" value={drugSearch} onChange={e => setDrugSearch(e.target.value)} placeholder="Search drug by name..." />
              </div>
              {filteredStock.length > 0 && (
                <div className="border rounded max-h-40 overflow-y-auto">
                  {filteredStock.map((s: any, i: number) => (
                    <div key={i} className="flex items-center justify-between p-2 hover:bg-muted/30 cursor-pointer text-xs border-b last:border-0"
                      onClick={() => addItem(s)}>
                      <div>
                        <span className="font-medium">{s.brand_name}</span>
                        <span className="text-muted-foreground ml-2">({s.generic_name})</span>
                        <span className="text-muted-foreground ml-2">Batch: {s.batch_no}</span>
                      </div>
                      <div className="text-right">
                        <span className="font-medium">Avail: {s.qty_available}</span>
                        <span className="text-muted-foreground ml-2">Rs {Number(s.mrp).toFixed(2)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {items.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="text-left p-2">Drug</th>
                    <th className="text-left p-2">Batch</th>
                    <th className="text-left p-2">Expiry</th>
                    <th className="text-left p-2">Qty</th>
                    <th className="p-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, idx) => (
                    <tr key={idx} className="border-t">
                      <td className="p-2">{item.brand_name}</td>
                      <td className="p-2 font-mono">{item.batch_no}</td>
                      <td className="p-2">{new Date(item.expiry_date).toLocaleDateString("en-IN")}</td>
                      <td className="p-2"><Input type="number" min={1} className="w-20 h-7 text-xs" value={item.qty} onChange={e => updateItemQty(idx, parseInt(e.target.value) || 1)} /></td>
                      <td className="p-2"><Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-500" onClick={() => removeItem(idx)}><XCircle className="h-3.5 w-3.5" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={!fromId || !toId || items.length === 0 || createMut.isPending}>
            {createMut.isPending ? "Creating..." : "Create Transfer Request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TransferDetailDialog({ transfer: t, onClose }: { transfer: any; onClose: () => void }) {
  const items = typeof t.items === 'string' ? JSON.parse(t.items) : (t.items || []);
  const statusInfo = TRANSFER_STATUS[t.status] || { label: t.status, color: "bg-gray-100" };

  const steps = [
    { label: "Requested", by: t.requested_by, at: t.requested_at, done: true },
    { label: "Approved", by: t.approved_by, at: t.approved_at, done: ["approved", "dispatched", "in_transit", "received"].includes(t.status) },
    { label: "Dispatched", by: t.dispatched_by, at: t.dispatched_at, done: ["dispatched", "in_transit", "received"].includes(t.status) },
    { label: "Received", by: t.received_by, at: t.received_at, done: t.status === "received" },
  ];

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Transfer {t.transfer_number}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <span className={`text-xs px-2 py-0.5 rounded-full ${statusInfo.color}`}>{statusInfo.label}</span>
            <span className={`text-xs ${PRIORITY_COLORS[t.priority] || ''}`}>Priority: {t.priority?.toUpperCase()}</span>
          </div>

          <div className="grid grid-cols-2 gap-3 text-sm">
            <div><span className="text-muted-foreground">From:</span> <strong>{t.from_pharmacy_name}</strong></div>
            <div><span className="text-muted-foreground">To:</span> <strong>{t.to_pharmacy_name}</strong></div>
          </div>

          {t.reason && <div className="text-sm"><span className="text-muted-foreground">Reason:</span> {t.reason}</div>}

          <div className="flex items-center gap-4">
            {steps.map((s, i) => (
              <div key={i} className="flex items-center gap-1">
                <div className={`h-6 w-6 rounded-full flex items-center justify-center text-[10px] font-bold ${s.done ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-400'}`}>
                  {s.done ? <CheckCircle className="h-3.5 w-3.5" /> : i + 1}
                </div>
                <div className="text-[10px]">
                  <div className={s.done ? 'font-medium' : 'text-muted-foreground'}>{s.label}</div>
                  {s.by && <div className="text-muted-foreground">{s.by}</div>}
                  {s.at && <div className="text-muted-foreground">{new Date(s.at).toLocaleDateString("en-IN")}</div>}
                </div>
                {i < steps.length - 1 && <ChevronRight className="h-3 w-3 text-muted-foreground mx-1" />}
              </div>
            ))}
          </div>

          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-xs">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left p-2">Drug</th>
                  <th className="text-left p-2">Batch</th>
                  <th className="text-left p-2">Expiry</th>
                  <th className="text-right p-2">Qty</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item: any, idx: number) => (
                  <tr key={idx} className="border-t">
                    <td className="p-2">{item.brand_name}</td>
                    <td className="p-2 font-mono">{item.batch_no}</td>
                    <td className="p-2">{item.expiry_date ? new Date(item.expiry_date).toLocaleDateString("en-IN") : "-"}</td>
                    <td className="p-2 text-right font-medium">{item.qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CrossLookupTab() {
  const [query, setQuery] = useState("");
  const [searchTerm, setSearchTerm] = useState("");

  const { data: results, isLoading } = useQuery({
    queryKey: ["cross-pharmacy-lookup", searchTerm],
    queryFn: () => searchTerm.length >= 2 ? apiFetch(`/pharmacy/branches/stock/cross-lookup?q=${encodeURIComponent(searchTerm)}`) : Promise.resolve([]),
    enabled: searchTerm.length >= 2,
  });

  const doSearch = () => setSearchTerm(query);

  const grouped: Record<string, any[]> = {};
  (results || []).forEach((r: any) => {
    const key = `${r.drug_id}-${r.brand_name}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(r);
  });

  return (
    <div className="space-y-4">
      <div className="flex gap-2 max-w-md">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search drug across all pharmacies..."
            onKeyDown={e => e.key === "Enter" && doSearch()} />
        </div>
        <Button onClick={doSearch} disabled={query.length < 2}><Search className="h-4 w-4 mr-1" />Search</Button>
      </div>

      {isLoading && <div className="text-center py-8 text-muted-foreground">Searching across all pharmacies...</div>}

      {searchTerm && Object.keys(grouped).length === 0 && !isLoading && (
        <div className="text-center py-8 text-muted-foreground">No stock found across any pharmacy for "{searchTerm}"</div>
      )}

      {Object.entries(grouped).map(([key, stocks]) => (
        <div key={key} className="border rounded-lg overflow-hidden">
          <div className="bg-muted/50 p-3">
            <div className="font-semibold text-sm">{stocks[0].brand_name}</div>
            <div className="text-xs text-muted-foreground">{stocks[0].generic_name} -- {stocks[0].strength} {stocks[0].dosage_form}</div>
          </div>
          <table className="w-full text-xs">
            <thead className="bg-muted/30">
              <tr>
                <th className="text-left p-2 font-medium">Pharmacy</th>
                <th className="text-left p-2 font-medium">Type</th>
                <th className="text-left p-2 font-medium">Batch</th>
                <th className="text-left p-2 font-medium">Expiry</th>
                <th className="text-right p-2 font-medium">Available</th>
                <th className="text-right p-2 font-medium">MRP</th>
                <th className="text-left p-2 font-medium">Rack</th>
              </tr>
            </thead>
            <tbody>
              {stocks.map((s: any, i: number) => {
                const typeInfo = PHARMACY_TYPES[s.pharmacy_type] || { label: s.pharmacy_type, color: "" };
                return (
                  <tr key={i} className="border-t">
                    <td className="p-2 font-medium">{s.pharmacy_name}</td>
                    <td className="p-2"><span className={`text-[10px] px-1.5 py-0.5 rounded ${typeInfo.color}`}>{typeInfo.label}</span></td>
                    <td className="p-2 font-mono">{s.batch_no}</td>
                    <td className="p-2">{s.expiry_date ? new Date(s.expiry_date).toLocaleDateString("en-IN") : "-"}</td>
                    <td className="p-2 text-right font-bold">{s.qty_available}</td>
                    <td className="p-2 text-right">Rs {Number(s.mrp).toFixed(2)}</td>
                    <td className="p-2">{s.rack_code || "-"}</td>
                  </tr>
                );
              })}
              <tr className="border-t bg-muted/20">
                <td colSpan={4} className="p-2 text-right font-medium">Total Available:</td>
                <td className="p-2 text-right font-bold text-blue-700">{stocks.reduce((s: number, x: any) => s + Number(x.qty_available), 0)}</td>
                <td colSpan={2}></td>
              </tr>
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

function ConsolidatedStockTab() {
  const { data: consolidated, isLoading } = useQuery({ queryKey: ["consolidated-stock"], queryFn: () => apiFetch("/pharmacy/branches/stock/consolidated") });
  const [filter, setFilter] = useState("");

  const filtered = (consolidated || []).filter((r: any) =>
    !filter || r.brand_name?.toLowerCase().includes(filter.toLowerCase()) || r.generic_name?.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <div className="space-y-4">
      <div className="flex gap-2 items-center">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-9" value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter consolidated stock..." />
        </div>
        <div className="text-sm text-muted-foreground">{filtered.length} drugs across all pharmacies</div>
      </div>

      {isLoading ? <div className="text-center py-8 text-muted-foreground">Loading consolidated view...</div> : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-3 font-medium">Drug</th>
                <th className="text-left p-3 font-medium">Generic Name</th>
                <th className="text-left p-3 font-medium">Form</th>
                <th className="text-right p-3 font-medium">Total Qty</th>
                <th className="text-right p-3 font-medium">Avg MRP</th>
                <th className="text-right p-3 font-medium">Total Value</th>
                <th className="text-left p-3 font-medium">Distribution</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r: any, i: number) => {
                const breakdown = typeof r.pharmacy_breakdown === 'string' ? JSON.parse(r.pharmacy_breakdown) : (r.pharmacy_breakdown || []);
                return (
                  <tr key={i} className="border-t hover:bg-muted/30">
                    <td className="p-3 font-medium">{r.brand_name}</td>
                    <td className="p-3 text-muted-foreground">{r.generic_name}</td>
                    <td className="p-3 text-xs">{r.dosage_form} {r.strength}</td>
                    <td className="p-3 text-right font-bold">{Number(r.total_qty).toLocaleString()}</td>
                    <td className="p-3 text-right">Rs {Number(r.avg_mrp).toFixed(2)}</td>
                    <td className="p-3 text-right text-blue-700 font-medium">Rs {Number(r.total_value).toLocaleString("en-IN", { maximumFractionDigits: 0 })}</td>
                    <td className="p-3">
                      <div className="flex flex-wrap gap-1">
                        {breakdown.filter((b: any) => b.qty > 0).map((b: any, j: number) => (
                          <span key={j} className="text-[10px] bg-muted px-1.5 py-0.5 rounded">{b.pharmacy_name}: {b.qty}</span>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={7} className="text-center py-8 text-muted-foreground">No stock data available</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ManagePharmaciesTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<any>(null);

  const { data: branches, isLoading } = useQuery({ queryKey: ["pharmacy-branches-manage"], queryFn: () => apiFetch("/pharmacy/branches") });
  const { data: pharmacists } = useQuery({ queryKey: ["pharmacists-list"], queryFn: () => apiFetch("/pharmacy/pharmacists") });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-sm text-muted-foreground">{(branches || []).length} pharmacy locations registered</div>
        <Button size="sm" onClick={() => { setEditing(null); setShowForm(true); }}><Plus className="h-4 w-4 mr-1" />Add Pharmacy</Button>
      </div>

      {isLoading ? <div className="text-center py-8 text-muted-foreground">Loading...</div> : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-3 font-medium">Pharmacy Name</th>
                <th className="text-left p-3 font-medium">Type</th>
                <th className="text-left p-3 font-medium">Drug License</th>
                <th className="text-left p-3 font-medium">License Valid Upto</th>
                <th className="text-left p-3 font-medium">Responsible Pharmacist</th>
                <th className="text-left p-3 font-medium">Operating Hours</th>
                <th className="text-left p-3 font-medium">Routes</th>
                <th className="text-left p-3 font-medium">Status</th>
                <th className="p-3"></th>
              </tr>
            </thead>
            <tbody>
              {(branches || []).map((b: any) => {
                const typeInfo = PHARMACY_TYPES[b.pharmacy_type] || { label: b.pharmacy_type, color: "" };
                const isExpiring = b.license_valid_upto && new Date(b.license_valid_upto) < new Date(Date.now() + 90 * 86400000);
                const isExpired = b.license_valid_upto && new Date(b.license_valid_upto) < new Date();
                return (
                  <tr key={b.id} className="border-t hover:bg-muted/30">
                    <td className="p-3">
                      <div className="font-medium">{b.pharmacy_name}</div>
                      {b.parent_pharmacy_name && <div className="text-xs text-muted-foreground">Parent: {b.parent_pharmacy_name}</div>}
                    </td>
                    <td className="p-3"><span className={`text-[10px] px-2 py-0.5 rounded-full ${typeInfo.color}`}>{typeInfo.label}</span></td>
                    <td className="p-3 font-mono text-xs">{b.drug_license_number || "-"}</td>
                    <td className={`p-3 text-xs ${isExpired ? 'text-red-600 font-bold' : isExpiring ? 'text-amber-600' : ''}`}>
                      {b.license_valid_upto ? new Date(b.license_valid_upto).toLocaleDateString("en-IN") : "-"}
                      {isExpired && " (EXPIRED)"}
                    </td>
                    <td className="p-3">{b.pharmacist_name || <span className="text-muted-foreground">Not assigned</span>}</td>
                    <td className="p-3 text-xs">
                      {b.is_24x7 ? <span className="font-medium text-emerald-700">24x7</span> :
                        Object.entries(b.operating_hours || {}).map(([k, v]) => <div key={k}>{k}: {String(v)}</div>)
                      }
                    </td>
                    <td className="p-3 text-xs">{(b.prescription_routing || []).join(", ") || "-"}</td>
                    <td className="p-3">
                      {b.is_active ?
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-green-100 text-green-700">Active</span> :
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-red-100 text-red-700">Inactive</span>
                      }
                    </td>
                    <td className="p-3">
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setEditing(b); setShowForm(true); }}>
                        <Eye className="h-3 w-3 mr-1" />Edit
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showForm && <PharmacyFormDialog editing={editing} branches={branches || []} pharmacists={pharmacists || []} onClose={() => { setShowForm(false); setEditing(null); qc.invalidateQueries({ queryKey: ["pharmacy-branches-manage"] }); }} />}
    </div>
  );
}

function PharmacyFormDialog({ editing, branches, pharmacists, onClose }: { editing: any; branches: any[]; pharmacists: any[]; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    pharmacy_name: editing?.pharmacy_name || "",
    pharmacy_type: editing?.pharmacy_type || "satellite",
    drug_license_number: editing?.drug_license_number || "",
    license_valid_upto: editing?.license_valid_upto?.split("T")[0] || "",
    responsible_pharmacist_id: editing?.responsible_pharmacist_id ? String(editing.responsible_pharmacist_id) : "",
    is_24x7: editing?.is_24x7 || false,
    prescription_routing: (editing?.prescription_routing || []).join(","),
    parent_pharmacy_id: editing?.parent_pharmacy_id ? String(editing.parent_pharmacy_id) : "",
    is_active: editing?.is_active !== false,
  });

  const saveMut = useMutation({
    mutationFn: (data: any) => editing ? apiPut(`/pharmacy/branches/${editing.id}`, data) : apiPost("/pharmacy/branches", data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["pharmacy-branches-manage"] }); toast({ title: editing ? "Pharmacy updated" : "Pharmacy created" }); onClose(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const handleSave = () => {
    saveMut.mutate({
      pharmacy_name: form.pharmacy_name,
      pharmacy_type: form.pharmacy_type,
      drug_license_number: form.drug_license_number || null,
      license_valid_upto: form.license_valid_upto || null,
      responsible_pharmacist_id: form.responsible_pharmacist_id ? Number(form.responsible_pharmacist_id) : null,
      is_24x7: form.is_24x7,
      prescription_routing: form.prescription_routing ? form.prescription_routing.split(",").map((s: string) => s.trim()).filter(Boolean) : [],
      parent_pharmacy_id: form.parent_pharmacy_id ? Number(form.parent_pharmacy_id) : null,
      is_active: form.is_active,
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{editing ? "Edit Pharmacy" : "Add New Pharmacy"}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Pharmacy Name</Label>
            <Input value={form.pharmacy_name} onChange={e => setForm({ ...form, pharmacy_name: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Type</Label>
              <Select value={form.pharmacy_type} onValueChange={v => setForm({ ...form, pharmacy_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="main">Main Pharmacy</SelectItem>
                  <SelectItem value="satellite">Satellite</SelectItem>
                  <SelectItem value="emergency">Emergency</SelectItem>
                  <SelectItem value="OTC_kiosk">OTC Kiosk</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Parent Pharmacy</Label>
              <Select value={form.parent_pharmacy_id || "none"} onValueChange={v => setForm({ ...form, parent_pharmacy_id: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="None (top-level)" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {branches.filter(b => !editing || b.id !== editing.id).map(b => (
                    <SelectItem key={b.id} value={String(b.id)}>{b.pharmacy_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Drug License Number</Label>
              <Input value={form.drug_license_number} onChange={e => setForm({ ...form, drug_license_number: e.target.value })} placeholder="DL-2024-MH-XXXXX" />
            </div>
            <div className="space-y-1.5">
              <Label>License Valid Upto</Label>
              <Input type="date" value={form.license_valid_upto} onChange={e => setForm({ ...form, license_valid_upto: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Responsible Pharmacist</Label>
              <Select value={form.responsible_pharmacist_id || "none"} onValueChange={v => setForm({ ...form, responsible_pharmacist_id: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="Select pharmacist" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not assigned</SelectItem>
                  {pharmacists.map((p: any) => (
                    <SelectItem key={p.id} value={String(p.id)}>{p.full_name} ({p.role})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Prescription Routing</Label>
              <Input value={form.prescription_routing} onChange={e => setForm({ ...form, prescription_routing: e.target.value })} placeholder="OPD, IPD, emergency" />
            </div>
          </div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.is_24x7} onChange={e => setForm({ ...form, is_24x7: e.target.checked })} className="rounded" />
              24x7 Operations
            </label>
            {editing && (
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" checked={form.is_active} onChange={e => setForm({ ...form, is_active: e.target.checked })} className="rounded" />
                Active
              </label>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave} disabled={!form.pharmacy_name || saveMut.isPending}>{saveMut.isPending ? "Saving..." : editing ? "Update" : "Create"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function KpiCard({ label, value, sub, accent }: { label: string; value: any; sub?: string; accent?: boolean }) {
  return (
    <div className="bg-background border rounded-lg p-4 text-center">
      <div className={`text-2xl font-bold ${accent ? 'text-amber-600' : ''}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      {sub && <div className="text-[10px] text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}
