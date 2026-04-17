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
  ShieldAlert, Plus, CheckCircle, XCircle, Clock, AlertTriangle,
  Package, Lock, Unlock, RefreshCw, BarChart3, ClipboardCheck,
  ChevronRight, Pill, FileText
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
async function apiPatch(url: string, data: any) {
  const res = await authFetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

const LOCATION_TYPES = [
  { value: "ICU", label: "ICU" },
  { value: "OT", label: "Operation Theatre" },
  { value: "ER", label: "Emergency Room" },
  { value: "ward", label: "Ward" },
  { value: "labour_room", label: "Labour Room" },
  { value: "HDU", label: "HDU" },
  { value: "NICU", label: "NICU" },
  { value: "custom", label: "Custom" },
];

const STATUS_COLORS: Record<string, { bg: string; icon: any; label: string }> = {
  ok: { bg: "bg-green-100 border-green-300 text-green-800", icon: CheckCircle, label: "OK" },
  due_soon: { bg: "bg-amber-100 border-amber-300 text-amber-800", icon: Clock, label: "Due Soon" },
  overdue: { bg: "bg-red-100 border-red-300 text-red-800", icon: AlertTriangle, label: "Overdue" },
  discrepancy: { bg: "bg-red-100 border-red-300 text-red-800", icon: XCircle, label: "Discrepancy" },
  never_checked: { bg: "bg-gray-100 border-gray-300 text-gray-600", icon: Clock, label: "Never Checked" },
  unknown: { bg: "bg-gray-100 border-gray-300 text-gray-600", icon: Clock, label: "Unknown" },
};

type SubTab = "dashboard" | "detail";

export default function PharmacyCrashCart() {
  const [subTab, setSubTab] = useState<SubTab>("dashboard");
  const [selectedCartId, setSelectedCartId] = useState<number | null>(null);

  const selectCart = (id: number) => {
    setSelectedCartId(id);
    setSubTab("detail");
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 border-b pb-3">
        <div className="p-2 bg-red-100 rounded-lg">
          <ShieldAlert className="h-5 w-5 text-red-600" />
        </div>
        <div>
          <h2 className="text-lg font-semibold">Emergency Drug & Crash Cart Management</h2>
          <p className="text-sm text-muted-foreground">Crash cart inventory, daily checks, seal management, and compliance</p>
        </div>
      </div>

      <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">
        <strong>Critical:</strong> Crash carts must be checked at the defined frequency. Overdue checks and broken seals
        generate immediate alerts. All cart contents must match the approved drug list.
      </div>

      {subTab === "detail" && selectedCartId ? (
        <div>
          <Button variant="outline" size="sm" onClick={() => setSubTab("dashboard")} className="mb-3">
            Back to Dashboard
          </Button>
          <CartDetailView cartId={selectedCartId} />
        </div>
      ) : (
        <CartDashboard onSelectCart={selectCart} />
      )}
    </div>
  );
}

function CartDashboard({ onSelectCart }: { onSelectCart: (id: number) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showCreateForm, setShowCreateForm] = useState(false);

  const { data: carts = [] } = useQuery({
    queryKey: ["crash-carts"],
    queryFn: () => apiFetch("/pharmacy/crash-cart/carts"),
    refetchInterval: 30000,
  });

  const createMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/crash-cart/carts", d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["crash-carts"] }); setShowCreateForm(false); toast({ title: "Crash cart created" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const statusCounts = carts.reduce((acc: Record<string, number>, c: any) => {
    acc[c.check_status] = (acc[c.check_status] || 0) + 1;
    return acc;
  }, {});

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Crash Cart Dashboard</h3>
        <Button size="sm" onClick={() => setShowCreateForm(true)}>
          <Plus className="h-4 w-4 mr-1" />Add Crash Cart
        </Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <StatCard label="Total Carts" value={carts.length} accent="text-blue-600" />
        <StatCard label="OK" value={statusCounts.ok || 0} accent="text-green-600" />
        <StatCard label="Due Soon" value={statusCounts.due_soon || 0} accent="text-amber-600" />
        <StatCard label="Overdue" value={statusCounts.overdue || 0} accent="text-red-600" />
        <StatCard label="Discrepancy" value={statusCounts.discrepancy || 0} accent="text-red-700" />
      </div>

      {carts.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <ShieldAlert className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No crash carts configured</p>
          <p className="text-xs mt-1">Add your first crash cart to begin daily check tracking</p>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-3">
          {carts.map((cart: any) => {
            const st = STATUS_COLORS[cart.check_status] || STATUS_COLORS.unknown;
            const StIcon = st.icon;
            return (
              <div key={cart.id}
                className={`border-2 rounded-lg p-4 cursor-pointer hover:shadow-md transition-shadow ${st.bg}`}
                onClick={() => onSelectCart(cart.id)}>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-mono text-sm font-bold">{cart.cart_code}</span>
                  <div className="flex items-center gap-1">
                    <StIcon className="h-4 w-4" />
                    <span className="text-xs font-medium">{st.label}</span>
                  </div>
                </div>
                <h4 className="font-medium text-sm">{cart.cart_name}</h4>
                <div className="mt-2 space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span>Location:</span>
                    <span className="font-medium">{cart.location_type}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Drugs:</span>
                    <span className="font-medium">{cart.drug_count} items</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Check Freq:</span>
                    <span className="font-medium">Every {cart.check_frequency_hours}h</span>
                  </div>
                  {cart.current_seal && (
                    <div className="flex justify-between">
                      <span>Seal:</span>
                      <span className="font-mono font-medium flex items-center gap-1">
                        <Lock className="h-3 w-3" />{cart.current_seal}
                      </span>
                    </div>
                  )}
                  {cart.last_check_at && (
                    <div className="flex justify-between">
                      <span>Last Check:</span>
                      <span className="font-medium">{new Date(cart.last_check_at).toLocaleString()}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showCreateForm && <CreateCartDialog onClose={() => setShowCreateForm(false)} onSubmit={d => createMut.mutate(d)} />}
    </div>
  );
}

function CreateCartDialog({ onClose, onSubmit }: { onClose: () => void; onSubmit: (d: any) => void }) {
  const [form, setForm] = useState({
    cart_name: "", location_type: "", check_frequency_hours: "24",
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add Crash Cart</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Cart Name *</Label>
            <Input value={form.cart_name} onChange={e => setForm(f => ({ ...f, cart_name: e.target.value }))}
              placeholder="e.g. ER Crash Cart 1" />
          </div>
          <div>
            <Label>Location Type *</Label>
            <Select value={form.location_type} onValueChange={v => setForm(f => ({ ...f, location_type: v }))}>
              <SelectTrigger><SelectValue placeholder="Select location" /></SelectTrigger>
              <SelectContent>
                {LOCATION_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Check Frequency</Label>
            <Select value={form.check_frequency_hours} onValueChange={v => setForm(f => ({ ...f, check_frequency_hours: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="8">Every 8 hours (ICU/ER)</SelectItem>
                <SelectItem value="12">Every 12 hours</SelectItem>
                <SelectItem value="24">Every 24 hours (Standard)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.cart_name || !form.location_type) return;
            onSubmit({ ...form, check_frequency_hours: parseInt(form.check_frequency_hours) });
          }}>Create Cart</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type DetailTab = "drugs" | "checks" | "replenishments" | "seals" | "reports";

function CartDetailView({ cartId }: { cartId: number }) {
  const [detailTab, setDetailTab] = useState<DetailTab>("drugs");

  const { data: cart } = useQuery({
    queryKey: ["crash-cart", cartId],
    queryFn: () => apiFetch(`/pharmacy/crash-cart/carts/${cartId}`),
  });

  const DETAIL_TABS: { id: DetailTab; label: string; icon: any }[] = [
    { id: "drugs", label: "Drug List", icon: Pill },
    { id: "checks", label: "Check History", icon: ClipboardCheck },
    { id: "replenishments", label: "Replenishment History", icon: RefreshCw },
    { id: "seals", label: "Seal Log", icon: Lock },
    { id: "reports", label: "Reports", icon: BarChart3 },
  ];

  if (!cart) return <div className="text-center py-8 text-muted-foreground">Loading...</div>;

  return (
    <div className="space-y-4">
      <div className="border rounded-lg p-4 bg-muted/30">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-semibold text-lg">{cart.cart_name}</h3>
            <span className="font-mono text-sm text-muted-foreground">{cart.cart_code}</span>
          </div>
          <div className="text-right text-sm">
            <div>Location: <strong>{cart.location_type}</strong></div>
            <div>Check: Every <strong>{cart.check_frequency_hours}h</strong></div>
          </div>
        </div>
      </div>

      <div className="flex gap-1 bg-muted/50 rounded-lg p-1 flex-wrap">
        {DETAIL_TABS.map(t => (
          <button key={t.id} onClick={() => setDetailTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium transition-all ${
              detailTab === t.id ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {detailTab === "drugs" && <DrugListTab cartId={cartId} locationType={cart.location_type} />}
      {detailTab === "checks" && <CheckHistoryTab cartId={cartId} />}
      {detailTab === "replenishments" && <ReplenishmentTab cartId={cartId} />}
      {detailTab === "seals" && <SealLogTab cartId={cartId} />}
      {detailTab === "reports" && <ReportsTab />}
    </div>
  );
}

function DrugListTab({ cartId, locationType }: { cartId: number; locationType: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({ drug_master_id: "", required_qty: "", required_strength: "", required_form: "", storage_position: "", is_mandatory: true });

  const { data: drugs = [] } = useQuery({
    queryKey: ["crash-cart-drugs", cartId],
    queryFn: () => apiFetch(`/pharmacy/crash-cart/carts/${cartId}/drugs`),
  });

  const loadDefaultsMut = useMutation({
    mutationFn: () => apiPost(`/pharmacy/crash-cart/carts/${cartId}/load-defaults`, {}),
    onSuccess: (data) => { qc.invalidateQueries({ queryKey: ["crash-cart-drugs", cartId] }); toast({ title: data.message }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const addMut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/crash-cart/carts/${cartId}/drugs`, d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["crash-cart-drugs", cartId] }); setShowAdd(false); toast({ title: "Drug added" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Required Drug List ({drugs.length} items)</h4>
        <div className="flex gap-2">
          {drugs.length === 0 && (
            <Button size="sm" variant="outline" onClick={() => loadDefaultsMut.mutate()}>
              <Package className="h-4 w-4 mr-1" />Load {locationType} Defaults
            </Button>
          )}
          <Button size="sm" onClick={() => setShowAdd(true)}>
            <Plus className="h-4 w-4 mr-1" />Add Drug
          </Button>
        </div>
      </div>

      {drugs.length === 0 ? (
        <div className="text-center py-8 text-muted-foreground">
          <Package className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No drugs assigned to this cart</p>
          <p className="text-xs mt-1">Load default drugs for this cart type or add manually</p>
        </div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Drug</th>
                <th className="text-left p-2">Strength</th>
                <th className="text-left p-2">Form</th>
                <th className="text-center p-2">Req. Qty</th>
                <th className="text-left p-2">Position</th>
                <th className="text-center p-2">Mandatory</th>
              </tr>
            </thead>
            <tbody>
              {drugs.map((d: any) => (
                <tr key={d.id} className="border-t">
                  <td className="p-2 font-medium">{d.brand_name || d.generic_name || `Drug #${d.drug_master_id}`}</td>
                  <td className="p-2">{d.required_strength || "-"}</td>
                  <td className="p-2 capitalize">{d.required_form || "-"}</td>
                  <td className="p-2 text-center font-mono">{d.required_qty}</td>
                  <td className="p-2 text-xs">{d.storage_position || "-"}</td>
                  <td className="p-2 text-center">
                    {d.is_mandatory ? (
                      <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded-full">Required</span>
                    ) : (
                      <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded-full">Optional</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && (
        <Dialog open onOpenChange={() => setShowAdd(false)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Drug to Cart</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>Drug ID *</Label>
                <Input type="number" value={addForm.drug_master_id} onChange={e => setAddForm(f => ({ ...f, drug_master_id: e.target.value }))} />
              </div>
              <div>
                <Label>Required Quantity *</Label>
                <Input type="number" value={addForm.required_qty} onChange={e => setAddForm(f => ({ ...f, required_qty: e.target.value }))} />
              </div>
              <div>
                <Label>Strength</Label>
                <Input value={addForm.required_strength} onChange={e => setAddForm(f => ({ ...f, required_strength: e.target.value }))} placeholder="e.g. 1mg/mL" />
              </div>
              <div>
                <Label>Form</Label>
                <Input value={addForm.required_form} onChange={e => setAddForm(f => ({ ...f, required_form: e.target.value }))} placeholder="e.g. injection" />
              </div>
              <div>
                <Label>Storage Position</Label>
                <Input value={addForm.storage_position} onChange={e => setAddForm(f => ({ ...f, storage_position: e.target.value }))} placeholder="e.g. Tray 1 - Top" />
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={addForm.is_mandatory} onChange={e => setAddForm(f => ({ ...f, is_mandatory: e.target.checked }))} />
                <label className="text-sm">Mandatory drug</label>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => {
                if (!addForm.drug_master_id || !addForm.required_qty) return;
                addMut.mutate({
                  drug_master_id: parseInt(addForm.drug_master_id),
                  required_qty: parseInt(addForm.required_qty),
                  required_strength: addForm.required_strength || undefined,
                  required_form: addForm.required_form || undefined,
                  storage_position: addForm.storage_position || undefined,
                  is_mandatory: addForm.is_mandatory,
                });
              }}>Add Drug</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function CheckHistoryTab({ cartId }: { cartId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showCheckForm, setShowCheckForm] = useState(false);
  const [viewCheck, setViewCheck] = useState<any>(null);

  const { data: checks = [] } = useQuery({
    queryKey: ["crash-cart-checks", cartId],
    queryFn: () => apiFetch(`/pharmacy/crash-cart/carts/${cartId}/checks`),
  });

  const { data: drugs = [] } = useQuery({
    queryKey: ["crash-cart-drugs", cartId],
    queryFn: () => apiFetch(`/pharmacy/crash-cart/carts/${cartId}/drugs`),
  });

  const checkMut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/crash-cart/carts/${cartId}/checks`, d),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["crash-cart-checks", cartId] });
      qc.invalidateQueries({ queryKey: ["crash-carts"] });
      setShowCheckForm(false);
      toast({ title: data.message });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Check History</h4>
        <Button size="sm" onClick={() => setShowCheckForm(true)}>
          <ClipboardCheck className="h-4 w-4 mr-1" />Perform Check
        </Button>
      </div>

      {checks.length === 0 ? (
        <div className="text-center py-8 text-muted-foreground">
          <ClipboardCheck className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No checks performed yet</p>
        </div>
      ) : (
        <div className="space-y-2">
          {checks.map((c: any) => {
            const statusColor = c.status === 'ok' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700';
            const items = typeof c.check_items === 'string' ? JSON.parse(c.check_items) : (c.check_items || []);
            return (
              <div key={c.id} className="border rounded-lg p-3 hover:bg-muted/30 cursor-pointer" onClick={() => setViewCheck(c)}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={`text-xs px-2 py-0.5 rounded-full ${statusColor}`}>{c.status}</span>
                    <span className="text-sm">{c.checked_by}</span>
                    {c.witnessed_by && <span className="text-xs text-muted-foreground">(witnessed: {c.witnessed_by})</span>}
                  </div>
                  <span className="text-xs text-muted-foreground">{new Date(c.submitted_at).toLocaleString()}</span>
                </div>
                <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
                  <span>{items.length} items checked</span>
                  {c.seal_intact ? (
                    <span className="flex items-center gap-1 text-green-600"><Lock className="h-3 w-3" />Seal intact</span>
                  ) : (
                    <span className="flex items-center gap-1 text-red-600"><Unlock className="h-3 w-3" />Seal broken</span>
                  )}
                  {c.seal_number_before && <span>Seal: {c.seal_number_before}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showCheckForm && (
        <CheckFormDialog cartId={cartId} drugs={drugs} onClose={() => setShowCheckForm(false)}
          onSubmit={d => checkMut.mutate(d)} />
      )}

      {viewCheck && (
        <Dialog open onOpenChange={() => setViewCheck(null)}>
          <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Check Details</DialogTitle></DialogHeader>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span>Status:</span><span className={viewCheck.status === 'ok' ? 'text-green-600 font-medium' : 'text-red-600 font-medium'}>{viewCheck.status}</span></div>
              <div className="flex justify-between"><span>Checked By:</span><span>{viewCheck.checked_by}</span></div>
              <div className="flex justify-between"><span>Date:</span><span>{new Date(viewCheck.submitted_at).toLocaleString()}</span></div>
              <div className="flex justify-between"><span>Seal Intact:</span><span>{viewCheck.seal_intact ? "Yes" : "No"}</span></div>
              {viewCheck.seal_broken_reason && <div><span className="text-red-600">Break Reason: {viewCheck.seal_broken_reason}</span></div>}
              <h5 className="font-medium mt-3">Items:</h5>
              {(typeof viewCheck.check_items === 'string' ? JSON.parse(viewCheck.check_items) : (viewCheck.check_items || [])).map((item: any, i: number) => (
                <div key={i} className={`border rounded p-2 ${item.is_present && item.found_qty >= item.required_qty ? 'bg-green-50' : 'bg-red-50'}`}>
                  <div className="flex justify-between">
                    <span>Drug #{item.drug_id}</span>
                    <span>{item.is_present ? 'Present' : 'Missing'}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Required: {item.required_qty} | Found: {item.found_qty}
                    {item.expiry_date && ` | Expires: ${item.expiry_date}`}
                    {item.remarks && ` | ${item.remarks}`}
                  </div>
                </div>
              ))}
            </div>
            <DialogFooter><Button variant="outline" onClick={() => setViewCheck(null)}>Close</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function CheckFormDialog({ cartId, drugs, onClose, onSubmit }: {
  cartId: number; drugs: any[]; onClose: () => void; onSubmit: (d: any) => void
}) {
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const [form, setForm] = useState({
    checked_by: getUsername(),
    witnessed_by: "",
    seal_number_before: "",
    seal_intact: true,
    seal_broken_reason: "",
  });

  const [checkItems, setCheckItems] = useState(
    drugs.map((d: any) => ({
      drug_id: d.drug_master_id,
      required_qty: d.required_qty,
      found_qty: d.required_qty,
      expiry_date: "",
      is_present: true,
      is_sealed: true,
      remarks: "",
      drug_name: d.brand_name || d.generic_name || `Drug #${d.drug_master_id}`,
    }))
  );

  const handleSubmit = () => {
    if (!form.checked_by) return;
    onSubmit({
      ...form,
      seal_number_after: form.seal_number_before,
      check_items: checkItems.map(({ drug_name, ...rest }) => rest),
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClipboardCheck className="h-5 w-5 text-blue-600" />
            Daily Crash Cart Check
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label>Checked By *</Label>
            <Input value={form.checked_by} onChange={e => setForm(f => ({ ...f, checked_by: e.target.value }))} />
          </div>
          <div>
            <Label>Witnessed By</Label>
            <Input value={form.witnessed_by} onChange={e => setForm(f => ({ ...f, witnessed_by: e.target.value }))} />
          </div>
          <div>
            <Label>Seal Number</Label>
            <Input value={form.seal_number_before} onChange={e => setForm(f => ({ ...f, seal_number_before: e.target.value }))} placeholder="Current seal number" />
          </div>
          <div>
            <Label>Seal Status</Label>
            <Select value={form.seal_intact ? "intact" : "broken"} onValueChange={v => setForm(f => ({ ...f, seal_intact: v === "intact" }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="intact">Intact</SelectItem>
                <SelectItem value="broken">Broken</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {!form.seal_intact && (
          <div>
            <Label>Seal Broken Reason *</Label>
            <Input value={form.seal_broken_reason} onChange={e => setForm(f => ({ ...f, seal_broken_reason: e.target.value }))}
              placeholder="Reason for broken seal" />
          </div>
        )}

        <div className="border rounded-lg">
          <div className="bg-muted/50 p-2 font-medium text-sm">Item-by-Item Verification ({checkItems.length} items)</div>
          <div className="divide-y max-h-[300px] overflow-y-auto">
            {checkItems.map((item, i) => (
              <div key={i} className={`p-3 ${!item.is_present || item.found_qty < item.required_qty ? 'bg-red-50' : ''}`}>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-sm font-medium">{item.drug_name}</span>
                  <div className="flex items-center gap-2">
                    <label className="text-xs flex items-center gap-1">
                      <input type="checkbox" checked={item.is_present}
                        onChange={e => { const u = [...checkItems]; u[i] = { ...u[i], is_present: e.target.checked }; setCheckItems(u); }} />
                      Present
                    </label>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <span className="text-[10px] text-muted-foreground">Req: {item.required_qty}</span>
                    <Input type="number" className="h-7 text-xs" value={item.found_qty}
                      onChange={e => { const u = [...checkItems]; u[i] = { ...u[i], found_qty: parseInt(e.target.value) || 0 }; setCheckItems(u); }} />
                  </div>
                  <div>
                    <span className="text-[10px] text-muted-foreground">Expiry Date</span>
                    <Input type="date" className="h-7 text-xs" value={item.expiry_date}
                      onChange={e => { const u = [...checkItems]; u[i] = { ...u[i], expiry_date: e.target.value }; setCheckItems(u); }} />
                  </div>
                  <div>
                    <span className="text-[10px] text-muted-foreground">Remarks</span>
                    <Input className="h-7 text-xs" value={item.remarks}
                      onChange={e => { const u = [...checkItems]; u[i] = { ...u[i], remarks: e.target.value }; setCheckItems(u); }} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit}>Submit Check</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReplenishmentTab({ cartId }: { cartId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: replenishments = [] } = useQuery({
    queryKey: ["crash-cart-replenishments", cartId],
    queryFn: () => apiFetch(`/pharmacy/crash-cart/carts/${cartId}/replenishments`),
  });

  const completeMut = useMutation({
    mutationFn: ({ id, verified_by }: { id: number; verified_by: string }) =>
      apiPost(`/pharmacy/crash-cart/replenishments/${id}/complete`, { verified_by }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["crash-cart-replenishments", cartId] }); toast({ title: "Replenishment completed" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <h4 className="font-medium">Replenishment History</h4>

      {replenishments.length === 0 ? (
        <div className="text-center py-8 text-muted-foreground">
          <RefreshCw className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No replenishments recorded</p>
        </div>
      ) : (
        <div className="space-y-2">
          {replenishments.map((r: any) => {
            const items = typeof r.items === 'string' ? JSON.parse(r.items) : (r.items || []);
            return (
              <div key={r.id} className="border rounded-lg p-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={`text-xs px-2 py-0.5 rounded-full ${r.status === 'completed' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                      {r.status}
                    </span>
                    <span className="text-sm">By: {r.replenished_by}</span>
                    {r.verified_by && <span className="text-xs text-muted-foreground">Verified: {r.verified_by}</span>}
                  </div>
                  <span className="text-xs text-muted-foreground">{new Date(r.created_at).toLocaleString()}</span>
                </div>
                <div className="mt-1 text-xs text-muted-foreground">{items.length} item(s)</div>
                {r.status === 'pending' && (
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => {
                    const vb = prompt("Verified by (name):");
                    if (vb) completeMut.mutate({ id: r.id, verified_by: vb });
                  }}>
                    <CheckCircle className="h-3 w-3 mr-1" />Verify & Complete
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SealLogTab({ cartId }: { cartId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showIssue, setShowIssue] = useState(false);

  const { data: seals = [] } = useQuery({
    queryKey: ["crash-cart-seals", cartId],
    queryFn: () => apiFetch(`/pharmacy/crash-cart/carts/${cartId}/seals`),
  });

  const issueMut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/crash-cart/carts/${cartId}/seals`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["crash-cart-seals", cartId] });
      qc.invalidateQueries({ queryKey: ["crash-carts"] });
      setShowIssue(false);
      toast({ title: "New seal issued" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const activeSeal = seals.find((s: any) => s.status === 'active');

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Seal Management</h4>
        <Button size="sm" onClick={() => setShowIssue(true)}>
          <Lock className="h-4 w-4 mr-1" />Issue New Seal
        </Button>
      </div>

      {activeSeal && (
        <div className="border-2 border-green-300 bg-green-50 rounded-lg p-4 text-center">
          <Lock className="h-8 w-8 mx-auto text-green-600 mb-2" />
          <div className="text-2xl font-mono font-bold text-green-800">{activeSeal.seal_number}</div>
          <div className="text-sm text-green-700">Active Seal</div>
          <div className="text-xs text-muted-foreground mt-1">Issued: {new Date(activeSeal.issued_date).toLocaleDateString()} by {activeSeal.issued_by}</div>
        </div>
      )}

      {seals.length === 0 ? (
        <div className="text-center py-4 text-muted-foreground text-sm">No seals issued yet</div>
      ) : (
        <div className="space-y-2">
          {seals.filter((s: any) => s.status !== 'active' || !activeSeal).map((s: any) => (
            <div key={s.id} className="border rounded-lg p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-medium">{s.seal_number}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${
                    s.status === 'active' ? 'bg-green-100 text-green-700' :
                    s.status === 'broken' ? 'bg-red-100 text-red-700' :
                    'bg-gray-100 text-gray-600'
                  }`}>{s.status}</span>
                </div>
                <span className="text-xs text-muted-foreground">{new Date(s.created_at).toLocaleString()}</span>
              </div>
              {s.status === 'broken' && (
                <div className="mt-1 text-xs text-red-600">
                  Broken by: {s.broken_by} | Reason: {s.break_reason}
                  {s.broken_at && ` | At: ${new Date(s.broken_at).toLocaleString()}`}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {showIssue && (
        <Dialog open onOpenChange={() => setShowIssue(false)}>
          <DialogContent>
            <DialogHeader><DialogTitle>Issue New Seal</DialogTitle></DialogHeader>
            <IssueSealeForm onSubmit={d => issueMut.mutate(d)} defaultUser={getUsername()} />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function IssueSealeForm({ onSubmit, defaultUser }: { onSubmit: (d: any) => void; defaultUser: string }) {
  const [sealNum, setSealNum] = useState("");
  const [issuedBy, setIssuedBy] = useState(defaultUser);
  return (
    <div className="space-y-3">
      <div>
        <Label>Seal Number *</Label>
        <Input value={sealNum} onChange={e => setSealNum(e.target.value)} placeholder="e.g. SEAL-2026-0001" />
      </div>
      <div>
        <Label>Issued By *</Label>
        <Input value={issuedBy} onChange={e => setIssuedBy(e.target.value)} />
      </div>
      <Button className="w-full" onClick={() => { if (sealNum && issuedBy) onSubmit({ seal_number: sealNum, issued_by: issuedBy }); }}>
        Issue Seal
      </Button>
    </div>
  );
}

function ReportsTab() {
  const { data: compliance = [] } = useQuery({
    queryKey: ["crash-cart-compliance"],
    queryFn: () => apiFetch("/pharmacy/crash-cart/compliance-report?months=1"),
  });
  const { data: nearExpiry = [] } = useQuery({
    queryKey: ["crash-cart-near-expiry"],
    queryFn: () => apiFetch("/pharmacy/crash-cart/near-expiry"),
  });
  const { data: sealAudit = [] } = useQuery({
    queryKey: ["crash-cart-seal-audit"],
    queryFn: () => apiFetch("/pharmacy/crash-cart/seal-audit"),
  });

  return (
    <div className="space-y-6">
      <div className="border rounded-lg p-4">
        <h4 className="font-medium mb-3 flex items-center gap-2"><BarChart3 className="h-4 w-4" />Compliance Report (This Month)</h4>
        {compliance.length === 0 ? (
          <p className="text-sm text-muted-foreground">No data available</p>
        ) : (
          <div className="space-y-2">
            {compliance.map((c: any) => (
              <div key={c.id} className="flex items-center justify-between py-2 border-b last:border-0">
                <div>
                  <span className="font-medium text-sm">{c.cart_name}</span>
                  <span className="text-xs text-muted-foreground ml-2">{c.cart_code}</span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">{c.total_checks}/{c.expected_checks} checks</span>
                  <div className="w-24 bg-gray-200 rounded-full h-2">
                    <div className={`h-2 rounded-full ${c.compliance_rate >= 90 ? 'bg-green-500' : c.compliance_rate >= 70 ? 'bg-amber-500' : 'bg-red-500'}`}
                      style={{ width: `${Math.min(c.compliance_rate, 100)}%` }} />
                  </div>
                  <span className={`text-sm font-mono font-medium ${c.compliance_rate >= 90 ? 'text-green-600' : c.compliance_rate >= 70 ? 'text-amber-600' : 'text-red-600'}`}>
                    {c.compliance_rate}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border rounded-lg p-4">
        <h4 className="font-medium mb-3 flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" />Near-Expiry Drugs in Crash Carts (30 days)</h4>
        {nearExpiry.length === 0 ? (
          <p className="text-sm text-muted-foreground">No drugs expiring within 30 days</p>
        ) : (
          <div className="space-y-2">
            {nearExpiry.map((ne: any, i: number) => (
              <div key={i} className="flex items-center justify-between py-1.5 border-b last:border-0 text-sm">
                <div>
                  <span className="font-medium">{ne.cart_name}</span>
                  <span className="text-xs text-muted-foreground ml-2">Drug #{ne.drug_id}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs">Qty: {ne.found_qty}</span>
                  <span className={`text-xs font-medium ${new Date(ne.expiry_date) < new Date() ? 'text-red-600' : 'text-amber-600'}`}>
                    {new Date(ne.expiry_date) < new Date() ? 'EXPIRED' : `Exp: ${new Date(ne.expiry_date).toLocaleDateString()}`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border rounded-lg p-4">
        <h4 className="font-medium mb-3 flex items-center gap-2"><Unlock className="h-4 w-4 text-red-600" />Seal Break Audit</h4>
        {sealAudit.length === 0 ? (
          <p className="text-sm text-muted-foreground">No seal breaks recorded</p>
        ) : (
          <div className="space-y-2">
            {sealAudit.map((s: any) => (
              <div key={s.id} className="border rounded p-2 bg-red-50 text-sm">
                <div className="flex justify-between">
                  <span className="font-medium">{s.cart_name} ({s.cart_code})</span>
                  <span className="text-xs">{s.broken_at ? new Date(s.broken_at).toLocaleString() : ''}</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  Seal: {s.seal_number} | Broken by: {s.broken_by} | Reason: {s.break_reason}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="bg-background border rounded-lg px-4 py-3 text-center">
      <div className={`text-xl font-bold ${accent || ""}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}
