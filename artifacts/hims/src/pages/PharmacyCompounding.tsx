import { authFetch } from "@/lib/authFetch";
import { escapeHtml } from "@/lib/sanitizePrint";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  Beaker, Plus, ClipboardCheck, Package, Play, CheckCircle, XCircle,
  Thermometer, FileText, Tag, ChevronRight, FlaskConical,
  Clock, Shield, Printer, Droplets, Trash2, ShieldCheck, Radiation,
  SprayCan, Eye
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

const ORDER_TYPE_LABELS: Record<string, string> = {
  IV_admixture: "IV Admixture",
  TPN: "TPN (Total Parenteral Nutrition)",
  chemotherapy: "Chemotherapy",
  topical: "Topical",
  oral_liquid: "Oral Liquid",
  custom: "Custom",
};

const STATUS_COLORS: Record<string, string> = {
  ordered: "bg-blue-100 text-blue-700",
  in_preparation: "bg-amber-100 text-amber-700",
  quality_check: "bg-purple-100 text-purple-700",
  ready: "bg-green-100 text-green-700",
  dispensed: "bg-gray-100 text-gray-600",
  discarded: "bg-red-100 text-red-700",
};

const PRIORITY_STYLES: Record<string, string> = {
  stat: "bg-red-600 text-white",
  urgent: "bg-amber-500 text-white",
  routine: "bg-gray-200 text-gray-700",
};

const STORAGE_LABELS: Record<string, string> = {
  room_temp: "Room Temperature",
  refrigerated: "Refrigerated (2-8C)",
  protect_from_light: "Protect from Light",
};

type SubTab = "orders" | "clean-rooms" | "templates" | "chemo-safety" | "activity";

export default function PharmacyCompounding() {
  const [subTab, setSubTab] = useState<SubTab>("orders");
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);

  const SUB_TABS: { id: SubTab; label: string; icon: any }[] = [
    { id: "orders", label: "Compounding Orders", icon: FlaskConical },
    { id: "clean-rooms", label: "Clean Rooms", icon: Shield },
    { id: "chemo-safety", label: "Chemo Safety", icon: Radiation },
    { id: "templates", label: "Templates", icon: FileText },
    { id: "activity", label: "Activity Log", icon: Clock },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 border-b pb-3">
        <div className="p-2 bg-purple-100 rounded-lg">
          <Beaker className="h-5 w-5 text-purple-600" />
        </div>
        <div>
          <h2 className="text-lg font-semibold">IV Admixture & Compounding</h2>
          <p className="text-sm text-muted-foreground">Sterile compounding, TPN, chemotherapy preparation, and quality control</p>
        </div>
      </div>

      <DashboardStats />

      {selectedOrderId ? (
        <div>
          <Button variant="outline" size="sm" onClick={() => setSelectedOrderId(null)} className="mb-3">
            Back to Orders
          </Button>
          <OrderDetailView orderId={selectedOrderId} />
        </div>
      ) : (
        <>
          <div className="flex gap-1 bg-muted/50 rounded-lg p-1 flex-wrap">
            {SUB_TABS.map(t => (
              <button key={t.id} onClick={() => setSubTab(t.id)}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium transition-all ${
                  subTab === t.id ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                <t.icon className="h-4 w-4" />{t.label}
              </button>
            ))}
          </div>

          {subTab === "orders" && <OrdersTab onSelect={setSelectedOrderId} />}
          {subTab === "clean-rooms" && <CleanRoomsTab />}
          {subTab === "chemo-safety" && <ChemoSafetyTab />}
          {subTab === "templates" && <TemplatesTab />}
          {subTab === "activity" && <ActivityTab />}
        </>
      )}
    </div>
  );
}

function DashboardStats() {
  const { data } = useQuery({
    queryKey: ["compounding-dashboard"],
    queryFn: () => apiFetch("/pharmacy/compounding/dashboard"),
    refetchInterval: 30000,
  });
  if (!data) return null;
  const o = data.orders;
  const r = data.clean_rooms;
  return (
    <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
      <StatCard label="Ordered" value={o.ordered} accent="text-blue-600" />
      <StatCard label="In Preparation" value={o.in_preparation} accent="text-amber-600" />
      <StatCard label="Quality Check" value={o.quality_check} accent="text-purple-600" />
      <StatCard label="Ready" value={o.ready} accent="text-green-600" />
      <StatCard label="STAT Pending" value={o.stat_pending} accent="text-red-600" />
      <StatCard label="Clean Rooms" value={`${r.operational}/${r.total}`} accent="text-teal-600" />
    </div>
  );
}

function OrdersTab({ onSelect }: { onSelect: (id: number) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showCreate, setShowCreate] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");

  const queryParams = new URLSearchParams();
  if (statusFilter !== "all") queryParams.set("status", statusFilter);
  if (typeFilter !== "all") queryParams.set("type", typeFilter);

  const { data: orders = [] } = useQuery({
    queryKey: ["compounding-orders", statusFilter, typeFilter],
    queryFn: () => apiFetch(`/pharmacy/compounding/orders?${queryParams}`),
    refetchInterval: 15000,
  });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[160px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="ordered">Ordered</SelectItem>
              <SelectItem value="in_preparation">In Preparation</SelectItem>
              <SelectItem value="quality_check">Quality Check</SelectItem>
              <SelectItem value="ready">Ready</SelectItem>
              <SelectItem value="dispensed">Dispensed</SelectItem>
            </SelectContent>
          </Select>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[160px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="IV_admixture">IV Admixture</SelectItem>
              <SelectItem value="TPN">TPN</SelectItem>
              <SelectItem value="chemotherapy">Chemotherapy</SelectItem>
              <SelectItem value="topical">Topical</SelectItem>
              <SelectItem value="oral_liquid">Oral Liquid</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" onClick={() => setShowCreate(true)}>
          <Plus className="h-4 w-4 mr-1" />New Order
        </Button>
      </div>

      {orders.length === 0 ? (
        <div className="text-center py-12 text-muted-foreground">
          <FlaskConical className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p>No compounding orders found</p>
        </div>
      ) : (
        <div className="space-y-2">
          {orders.map((o: any) => (
            <div key={o.id} className="border rounded-lg p-3 hover:bg-muted/30 cursor-pointer transition-colors"
              onClick={() => onSelect(o.id)}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${PRIORITY_STYLES[o.priority]}`}>
                    {o.priority.toUpperCase()}
                  </span>
                  <span className="font-mono text-sm font-medium">{o.order_number}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[o.status]}`}>
                    {o.status.replace(/_/g, ' ')}
                  </span>
                </div>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </div>
              <div className="mt-1.5 flex items-center justify-between">
                <div>
                  <span className="text-sm font-medium">{o.formulation_name}</span>
                  <span className="text-xs text-muted-foreground ml-2">({ORDER_TYPE_LABELS[o.order_type]})</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  {o.volume_ml && <span>{o.volume_ml} mL</span>}
                  {o.ingredient_count > 0 && <span className="ml-2">{o.ingredient_count} ingredients</span>}
                </div>
              </div>
              <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
                {o.required_by_datetime && (
                  <span className={new Date(o.required_by_datetime) < new Date() ? 'text-red-600 font-medium' : ''}>
                    Required by: {new Date(o.required_by_datetime).toLocaleString()}
                  </span>
                )}
                {o.beyond_use_date && <span>BUD: {o.beyond_use_date}</span>}
                {o.storage_condition && <span>{STORAGE_LABELS[o.storage_condition]}</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreate && <CreateOrderDialog onClose={() => setShowCreate(false)} onCreated={() => {
        qc.invalidateQueries({ queryKey: ["compounding-orders"] });
        qc.invalidateQueries({ queryKey: ["compounding-dashboard"] });
        setShowCreate(false);
      }} />}
    </div>
  );
}

function CreateOrderDialog({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    order_type: "", formulation_name: "", base_solution: "", volume_ml: "",
    rate_ml_per_hr: "", storage_condition: "room_temp", special_instructions: "",
    priority: "routine", nutritionist_flag: false, template_id: "",
    required_by_datetime: "",
  });
  const [ingredients, setIngredients] = useState<{ ingredient_name: string; quantity: string; unit: string; mixing_instructions: string }[]>([]);

  const { data: templates = [] } = useQuery({
    queryKey: ["compounding-templates", form.order_type],
    queryFn: () => apiFetch(`/pharmacy/compounding/templates${form.order_type ? `?type=${form.order_type}` : ''}`),
    enabled: true,
  });

  const createMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/compounding/orders", d),
    onSuccess: () => { toast({ title: "Compounding order created" }); onCreated(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const applyTemplate = (tid: string) => {
    setForm(f => ({ ...f, template_id: tid }));
    const tmpl = templates.find((t: any) => t.id === parseInt(tid));
    if (tmpl) {
      setForm(f => ({
        ...f,
        template_id: tid,
        formulation_name: tmpl.template_name,
        base_solution: tmpl.base_solution || "",
        volume_ml: tmpl.volume_ml ? String(tmpl.volume_ml) : "",
        storage_condition: tmpl.storage_condition || "room_temp",
      }));
      const parsedIngr = typeof tmpl.ingredients === 'string' ? JSON.parse(tmpl.ingredients) : tmpl.ingredients;
      setIngredients((parsedIngr || []).map((i: any) => ({
        ingredient_name: i.name, quantity: String(i.qty), unit: i.unit, mixing_instructions: "",
      })));
    }
  };

  const addIngredient = () => {
    setIngredients(prev => [...prev, { ingredient_name: "", quantity: "", unit: "mL", mixing_instructions: "" }]);
  };

  const handleSubmit = () => {
    if (!form.order_type || !form.formulation_name) return;
    createMut.mutate({
      ...form,
      volume_ml: form.volume_ml ? parseFloat(form.volume_ml) : undefined,
      rate_ml_per_hr: form.rate_ml_per_hr ? parseFloat(form.rate_ml_per_hr) : undefined,
      template_id: form.template_id ? parseInt(form.template_id) : undefined,
      required_by_datetime: form.required_by_datetime || undefined,
      ingredients: ingredients.filter(i => i.ingredient_name && i.quantity).map((i, idx) => ({
        ingredient_name: i.ingredient_name,
        quantity: parseFloat(i.quantity),
        unit: i.unit,
        sequence_order: idx + 1,
        mixing_instructions: i.mixing_instructions || undefined,
      })),
    });
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>New Compounding Order</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Order Type *</Label>
              <Select value={form.order_type} onValueChange={v => setForm(f => ({ ...f, order_type: v, template_id: "" }))}>
                <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
                <SelectContent>
                  {Object.entries(ORDER_TYPE_LABELS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>{v}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Priority</Label>
              <Select value={form.priority} onValueChange={v => setForm(f => ({ ...f, priority: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="routine">Routine</SelectItem>
                  <SelectItem value="urgent">Urgent</SelectItem>
                  <SelectItem value="stat">STAT (Immediate)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {form.order_type && templates.length > 0 && (
            <div>
              <Label>Load from Template</Label>
              <Select value={form.template_id} onValueChange={applyTemplate}>
                <SelectTrigger><SelectValue placeholder="Select template (optional)" /></SelectTrigger>
                <SelectContent>
                  {templates.filter((t: any) => !form.order_type || t.order_type === form.order_type).map((t: any) => (
                    <SelectItem key={t.id} value={String(t.id)}>{t.template_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div>
            <Label>Formulation Name *</Label>
            <Input value={form.formulation_name} onChange={e => setForm(f => ({ ...f, formulation_name: e.target.value }))}
              placeholder="e.g. Vancomycin 1g in NS 250mL" />
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <Label>Base Solution</Label>
              <Input value={form.base_solution} onChange={e => setForm(f => ({ ...f, base_solution: e.target.value }))}
                placeholder="e.g. Normal Saline 0.9%" />
            </div>
            <div>
              <Label>Volume (mL)</Label>
              <Input type="number" value={form.volume_ml} onChange={e => setForm(f => ({ ...f, volume_ml: e.target.value }))} />
            </div>
            <div>
              <Label>Rate (mL/hr)</Label>
              <Input type="number" value={form.rate_ml_per_hr} onChange={e => setForm(f => ({ ...f, rate_ml_per_hr: e.target.value }))} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Storage Condition</Label>
              <Select value={form.storage_condition} onValueChange={v => setForm(f => ({ ...f, storage_condition: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries(STORAGE_LABELS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>{v}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Required By</Label>
              <Input type="datetime-local" value={form.required_by_datetime}
                onChange={e => setForm(f => ({ ...f, required_by_datetime: e.target.value }))} />
            </div>
          </div>

          {form.order_type === 'TPN' && (
            <div className="flex items-center gap-2">
              <input type="checkbox" checked={form.nutritionist_flag}
                onChange={e => setForm(f => ({ ...f, nutritionist_flag: e.target.checked }))} />
              <label className="text-sm">Nutritionist involvement required</label>
            </div>
          )}

          {form.order_type === 'chemotherapy' && (
            <div className="bg-red-50 border border-red-200 rounded p-2 text-sm text-red-800">
              <strong>Chemotherapy:</strong> Requires oncologist + pharmacist dual sign-off before preparation.
              Independent double-check mandatory during quality control.
            </div>
          )}

          <div>
            <Label>Special Instructions</Label>
            <Textarea value={form.special_instructions} onChange={e => setForm(f => ({ ...f, special_instructions: e.target.value }))}
              placeholder="e.g. Infuse over 60 minutes..." rows={2} />
          </div>

          <div className="border rounded-lg p-3">
            <div className="flex items-center justify-between mb-2">
              <h4 className="font-medium text-sm">Ingredients ({ingredients.length})</h4>
              <Button size="sm" variant="outline" onClick={addIngredient}>
                <Plus className="h-3 w-3 mr-1" />Add
              </Button>
            </div>
            {ingredients.length === 0 ? (
              <p className="text-xs text-muted-foreground">No ingredients added. Select a template or add manually.</p>
            ) : (
              <div className="space-y-2 max-h-[200px] overflow-y-auto">
                {ingredients.map((ing, i) => (
                  <div key={i} className="grid grid-cols-12 gap-2 items-end">
                    <div className="col-span-1 text-xs text-muted-foreground text-center font-mono">{i + 1}</div>
                    <div className="col-span-5">
                      <Input className="h-7 text-xs" value={ing.ingredient_name} placeholder="Ingredient"
                        onChange={e => { const u = [...ingredients]; u[i] = { ...u[i], ingredient_name: e.target.value }; setIngredients(u); }} />
                    </div>
                    <div className="col-span-2">
                      <Input className="h-7 text-xs" type="number" value={ing.quantity} placeholder="Qty"
                        onChange={e => { const u = [...ingredients]; u[i] = { ...u[i], quantity: e.target.value }; setIngredients(u); }} />
                    </div>
                    <div className="col-span-2">
                      <Input className="h-7 text-xs" value={ing.unit} placeholder="Unit"
                        onChange={e => { const u = [...ingredients]; u[i] = { ...u[i], unit: e.target.value }; setIngredients(u); }} />
                    </div>
                    <div className="col-span-2">
                      <Button size="sm" variant="ghost" className="h-7 text-xs text-red-500"
                        onClick={() => setIngredients(prev => prev.filter((_, j) => j !== i))}>Remove</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={!form.order_type || !form.formulation_name}>Create Order</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OrderDetailView({ orderId }: { orderId: number }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [showPrepare, setShowPrepare] = useState(false);
  const [showComplete, setShowComplete] = useState(false);
  const [showQC, setShowQC] = useState(false);
  const [showLabel, setShowLabel] = useState<any>(null);
  const [showPPE, setShowPPE] = useState(false);
  const [showWaste, setShowWaste] = useState(false);

  const { data: order } = useQuery({
    queryKey: ["compounding-order", orderId],
    queryFn: () => apiFetch(`/pharmacy/compounding/orders/${orderId}`),
  });
  const { data: formulations = [] } = useQuery({
    queryKey: ["compounding-formulations", orderId],
    queryFn: () => apiFetch(`/pharmacy/compounding/orders/${orderId}/formulations`),
  });
  const { data: records = [] } = useQuery({
    queryKey: ["compounding-records", orderId],
    queryFn: () => apiFetch(`/pharmacy/compounding/orders/${orderId}/records`),
  });

  const statusMut = useMutation({
    mutationFn: ({ status }: { status: string }) => apiPatch(`/pharmacy/compounding/orders/${orderId}/status`, { status }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["compounding-order", orderId] });
      qc.invalidateQueries({ queryKey: ["compounding-orders"] });
      qc.invalidateQueries({ queryKey: ["compounding-dashboard"] });
      toast({ title: data.message });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const signoffMut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/orders/${orderId}/signoff`, d),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["compounding-order", orderId] });
      toast({ title: data.message });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const verifyMut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/orders/${orderId}/formulations/verify`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["compounding-formulations", orderId] });
      toast({ title: "Ingredients verified" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const labelMut = useMutation({
    mutationFn: (recId: number) => apiPatch(`/pharmacy/compounding/records/${recId}/label`, {}),
    onSuccess: (data) => { toast({ title: "Label generated" }); setShowLabel(data.label); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  if (!order) return <div className="text-center py-8 text-muted-foreground">Loading...</div>;

  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const latestRecord = records[0] as any;

  return (
    <div className="space-y-4">
      <div className="border rounded-lg p-4 bg-muted/30">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-lg font-bold">{order.order_number}</span>
              <span className={`text-xs px-2 py-0.5 rounded-full font-bold ${PRIORITY_STYLES[order.priority]}`}>
                {order.priority.toUpperCase()}
              </span>
              <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[order.status]}`}>
                {order.status.replace(/_/g, ' ')}
              </span>
            </div>
            <h3 className="font-semibold mt-1">{order.formulation_name}</h3>
            <span className="text-sm text-muted-foreground">{ORDER_TYPE_LABELS[order.order_type]}</span>
          </div>
          <div className="text-right text-sm space-y-0.5">
            {order.volume_ml && <div>Volume: <strong>{order.volume_ml} mL</strong></div>}
            {order.rate_ml_per_hr && <div>Rate: <strong>{order.rate_ml_per_hr} mL/hr</strong></div>}
            {order.beyond_use_date && <div>BUD: <strong>{order.beyond_use_date} {order.beyond_use_time || ''}</strong></div>}
            {order.storage_condition && <div>{STORAGE_LABELS[order.storage_condition]}</div>}
          </div>
        </div>
        {order.special_instructions && (
          <div className="mt-2 bg-background rounded p-2 text-sm">
            <strong>Instructions:</strong> {order.special_instructions}
          </div>
        )}

        {order.order_type === 'chemotherapy' && (
          <div className="mt-2 bg-red-50 border border-red-200 rounded p-2 text-sm">
            <strong>Chemotherapy Dual Sign-Off:</strong>
            <div className="flex gap-4 mt-1">
              <div>
                Oncologist: {order.oncologist_signoff ? (
                  <span className="text-green-600 font-medium">{order.oncologist_signoff}</span>
                ) : (
                  <Button size="sm" variant="outline" className="h-6 text-xs ml-1"
                    onClick={() => signoffMut.mutate({ role: 'oncologist', signer: prompt('Oncologist name:') || '' })}>
                    Sign Off
                  </Button>
                )}
              </div>
              <div>
                Pharmacist: {order.pharmacist_signoff ? (
                  <span className="text-green-600 font-medium">{order.pharmacist_signoff}</span>
                ) : (
                  <Button size="sm" variant="outline" className="h-6 text-xs ml-1"
                    onClick={() => signoffMut.mutate({ role: 'pharmacist', signer: prompt('Pharmacist name:') || '' })}>
                    Sign Off
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="flex gap-2 flex-wrap">
        {order.status === 'ordered' && (
          <Button size="sm" onClick={() => setShowPrepare(true)}>
            <Play className="h-4 w-4 mr-1" />Start Preparation
          </Button>
        )}
        {order.status === 'in_preparation' && latestRecord && !latestRecord.final_check_by && (
          <Button size="sm" onClick={() => setShowComplete(true)}>
            <CheckCircle className="h-4 w-4 mr-1" />Complete Preparation
          </Button>
        )}
        {order.status === 'quality_check' && (
          <Button size="sm" variant="outline" onClick={() => setShowQC(true)}>
            <ClipboardCheck className="h-4 w-4 mr-1" />Add QC Check
          </Button>
        )}
        {order.status === 'quality_check' && (
          <Button size="sm" onClick={() => statusMut.mutate({ status: 'ready' })}>
            <CheckCircle className="h-4 w-4 mr-1" />Mark Ready
          </Button>
        )}
        {order.status === 'ready' && (
          <Button size="sm" onClick={() => statusMut.mutate({ status: 'dispensed' })}>
            <Package className="h-4 w-4 mr-1" />Dispense
          </Button>
        )}
        {latestRecord && (
          <Button size="sm" variant="outline" onClick={() => {
            if (latestRecord.label_printed && latestRecord.label_data) {
              try {
                setShowLabel(typeof latestRecord.label_data === 'string' ? JSON.parse(latestRecord.label_data) : latestRecord.label_data);
              } catch { labelMut.mutate(latestRecord.id); }
            } else {
              labelMut.mutate(latestRecord.id);
            }
          }}>
            {latestRecord.label_printed ? <Printer className="h-4 w-4 mr-1" /> : <Tag className="h-4 w-4 mr-1" />}
            {latestRecord.label_printed ? "View Label" : "Generate Label"}
          </Button>
        )}
        {order.order_type === 'chemotherapy' && latestRecord && (
          <>
            <Button size="sm" variant="outline" onClick={() => setShowPPE(true)}>
              <ShieldCheck className="h-4 w-4 mr-1" />PPE Checklist
            </Button>
            <Button size="sm" variant="outline" onClick={() => setShowWaste(true)}>
              <Trash2 className="h-4 w-4 mr-1" />Waste Log
            </Button>
          </>
        )}
      </div>

      <div className="border rounded-lg p-4">
        <h4 className="font-medium mb-3 flex items-center gap-2">
          <FlaskConical className="h-4 w-4" />Ingredients ({formulations.length})
        </h4>
        {formulations.length === 0 ? (
          <p className="text-sm text-muted-foreground">No ingredients listed</p>
        ) : (
          <div className="space-y-1">
            <div className="grid grid-cols-12 gap-2 text-xs font-medium text-muted-foreground border-b pb-1">
              <div className="col-span-1">#</div>
              <div className="col-span-5">Ingredient</div>
              <div className="col-span-2 text-right">Quantity</div>
              <div className="col-span-2">Unit</div>
              <div className="col-span-2 text-center">Verified</div>
            </div>
            {formulations.map((f: any) => (
              <div key={f.id} className={`grid grid-cols-12 gap-2 items-center text-sm py-1 border-b last:border-0 ${f.verified ? 'bg-green-50' : ''}`}>
                <div className="col-span-1 font-mono text-xs text-muted-foreground">{f.sequence_order}</div>
                <div className="col-span-5 font-medium">{f.ingredient_name}</div>
                <div className="col-span-2 text-right font-mono">{f.quantity}</div>
                <div className="col-span-2 text-muted-foreground">{f.unit}</div>
                <div className="col-span-2 text-center">
                  {f.verified ? (
                    <CheckCircle className="h-4 w-4 text-green-600 mx-auto" />
                  ) : (
                    <XCircle className="h-4 w-4 text-gray-300 mx-auto" />
                  )}
                </div>
              </div>
            ))}
            {formulations.some((f: any) => !f.verified) && (
              <Button size="sm" variant="outline" className="mt-2"
                onClick={() => verifyMut.mutate({ verified_by: getUsername() })}>
                <CheckCircle className="h-3 w-3 mr-1" />Verify All Ingredients
              </Button>
            )}
          </div>
        )}
      </div>

      {records.length > 0 && (
        <div className="border rounded-lg p-4">
          <h4 className="font-medium mb-3">Preparation Records</h4>
          <div className="space-y-2">
            {records.map((r: any) => (
              <div key={r.id} className="border rounded p-3">
                <div className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs bg-muted px-2 py-0.5 rounded">{r.batch_number}</span>
                    <span>Prepared by: <strong>{r.prepared_by}</strong></span>
                  </div>
                  <span className="text-xs text-muted-foreground">{r.room_name || 'No clean room'}</span>
                </div>
                <div className="mt-1 flex gap-4 text-xs text-muted-foreground">
                  {r.preparation_start && <span>Start: {new Date(r.preparation_start).toLocaleString()}</span>}
                  {r.preparation_end && <span>End: {new Date(r.preparation_end).toLocaleString()}</span>}
                  {r.temperature_at_prep && <span className="flex items-center gap-0.5"><Thermometer className="h-3 w-3" />{r.temperature_at_prep}C</span>}
                  {r.humidity_at_prep && <span>Humidity: {r.humidity_at_prep}%</span>}
                  {r.final_check_by && <span className="text-green-600">Final check: {r.final_check_by}</span>}
                  {r.label_printed && <span className="flex items-center gap-0.5"><Tag className="h-3 w-3" />Label printed</span>}
                </div>
                <QualityChecksView recordId={r.id} />
              </div>
            ))}
          </div>
        </div>
      )}

      {showPrepare && <PrepareDialog orderId={orderId} onClose={() => setShowPrepare(false)} onDone={() => {
        setShowPrepare(false);
        qc.invalidateQueries({ queryKey: ["compounding-records", orderId] });
        qc.invalidateQueries({ queryKey: ["compounding-order", orderId] });
        qc.invalidateQueries({ queryKey: ["compounding-dashboard"] });
      }} />}

      {showComplete && latestRecord && <CompleteDialog recordId={latestRecord.id} onClose={() => setShowComplete(false)} onDone={() => {
        setShowComplete(false);
        qc.invalidateQueries({ queryKey: ["compounding-records", orderId] });
        qc.invalidateQueries({ queryKey: ["compounding-order", orderId] });
        qc.invalidateQueries({ queryKey: ["compounding-dashboard"] });
      }} />}

      {showQC && latestRecord && <QCDialog recordId={latestRecord.id} preparedBy={latestRecord.prepared_by} orderType={order.order_type}
        onClose={() => setShowQC(false)} onDone={() => {
          setShowQC(false);
          qc.invalidateQueries({ queryKey: ["compounding-records", orderId] });
        }} />}

      {showLabel && <LabelPreviewDialog label={showLabel} onClose={() => setShowLabel(null)} />}

      {showPPE && latestRecord && <PPEChecklistDialog recordId={latestRecord.id} onClose={() => setShowPPE(false)} />}

      {showWaste && latestRecord && <WasteLogDialog recordId={latestRecord.id} onClose={() => setShowWaste(false)} />}
    </div>
  );
}

function QualityChecksView({ recordId }: { recordId: number }) {
  const { data: checks = [] } = useQuery({
    queryKey: ["compounding-qc", recordId],
    queryFn: () => apiFetch(`/pharmacy/compounding/records/${recordId}/quality-checks`),
  });
  if (!checks.length) return null;
  return (
    <div className="mt-2 ml-4">
      <span className="text-xs font-medium text-muted-foreground">Quality Checks:</span>
      <div className="flex gap-2 mt-1 flex-wrap">
        {checks.map((c: any) => (
          <span key={c.id} className={`text-[10px] px-2 py-0.5 rounded-full ${
            c.result === 'pass' ? 'bg-green-100 text-green-700' :
            c.result === 'fail' ? 'bg-red-100 text-red-700' :
            'bg-gray-100 text-gray-600'
          }`}>
            {c.check_type}: {c.result} ({c.checked_by})
          </span>
        ))}
      </div>
    </div>
  );
}

function PrepareDialog({ orderId, onClose, onDone }: { orderId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const [form, setForm] = useState({ prepared_by: getUsername(), clean_room_id: "", temperature_at_prep: "", humidity_at_prep: "" });

  const { data: rooms = [] } = useQuery({
    queryKey: ["clean-rooms"],
    queryFn: () => apiFetch("/pharmacy/compounding/clean-rooms"),
  });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/orders/${orderId}/records`, d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const operationalRooms = rooms.filter((r: any) => r.status === 'operational' && r.cert_status !== 'expired');

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Start Preparation</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Prepared By *</Label>
            <Input value={form.prepared_by} onChange={e => setForm(f => ({ ...f, prepared_by: e.target.value }))} />
          </div>
          <div>
            <Label>Clean Room *</Label>
            <Select value={form.clean_room_id} onValueChange={v => setForm(f => ({ ...f, clean_room_id: v }))}>
              <SelectTrigger><SelectValue placeholder="Select clean room" /></SelectTrigger>
              <SelectContent>
                {operationalRooms.map((r: any) => (
                  <SelectItem key={r.id} value={String(r.id)}>
                    {r.room_name} ({r.iso_classification.replace('_', ' ')})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Temperature (C)</Label>
              <Input type="number" step="0.1" value={form.temperature_at_prep}
                onChange={e => setForm(f => ({ ...f, temperature_at_prep: e.target.value }))} />
            </div>
            <div>
              <Label>Humidity (%)</Label>
              <Input type="number" step="0.1" value={form.humidity_at_prep}
                onChange={e => setForm(f => ({ ...f, humidity_at_prep: e.target.value }))} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.prepared_by || !form.clean_room_id) return;
            mut.mutate({
              prepared_by: form.prepared_by,
              clean_room_id: parseInt(form.clean_room_id),
              temperature_at_prep: form.temperature_at_prep ? parseFloat(form.temperature_at_prep) : undefined,
              humidity_at_prep: form.humidity_at_prep ? parseFloat(form.humidity_at_prep) : undefined,
            });
          }}>Start Preparation</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CompleteDialog({ recordId, onClose, onDone }: { recordId: number; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const [form, setForm] = useState({ final_check_by: "", ingredients_verified_by: getUsername(), waste_notes: "" });

  const mut = useMutation({
    mutationFn: (d: any) => apiPatch(`/pharmacy/compounding/records/${recordId}/complete`, d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Complete Preparation</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Final Check By *</Label>
            <Input value={form.final_check_by} onChange={e => setForm(f => ({ ...f, final_check_by: e.target.value }))}
              placeholder="Pharmacist performing final check" />
          </div>
          <div>
            <Label>Ingredients Verified By</Label>
            <Input value={form.ingredients_verified_by} onChange={e => setForm(f => ({ ...f, ingredients_verified_by: e.target.value }))} />
          </div>
          <div>
            <Label>Waste Notes (optional)</Label>
            <Textarea value={form.waste_notes} onChange={e => setForm(f => ({ ...f, waste_notes: e.target.value }))}
              placeholder="Document any waste or overfill quantities" rows={2} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.final_check_by) return;
            mut.mutate({
              final_check_by: form.final_check_by,
              ingredients_verified_by: form.ingredients_verified_by || undefined,
              waste_qty: form.waste_notes ? [{ note: form.waste_notes }] : undefined,
            });
          }}>Complete & Move to QC</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function QCDialog({ recordId, preparedBy, orderType, onClose, onDone }: {
  recordId: number; preparedBy: string; orderType: string; onClose: () => void; onDone: () => void
}) {
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const [form, setForm] = useState({ check_type: "visual", result: "pass", checked_by: getUsername(), remarks: "" });

  const mut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/records/${recordId}/quality-checks`, d),
    onSuccess: (data) => { toast({ title: data.message }); onDone(); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Quality Check</DialogTitle></DialogHeader>
        {orderType === 'chemotherapy' && (
          <div className="bg-red-50 border border-red-200 rounded p-2 text-sm text-red-800">
            <strong>Independent double-check required.</strong> Checker must be different from preparer ({preparedBy}).
          </div>
        )}
        <div className="space-y-3">
          <div>
            <Label>Check Type *</Label>
            <Select value={form.check_type} onValueChange={v => setForm(f => ({ ...f, check_type: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="visual">Visual Inspection</SelectItem>
                <SelectItem value="pH">pH Check</SelectItem>
                <SelectItem value="osmolality">Osmolality</SelectItem>
                <SelectItem value="sterility">Sterility</SelectItem>
                <SelectItem value="particulate">Particulate Matter</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Result *</Label>
            <Select value={form.result} onValueChange={v => setForm(f => ({ ...f, result: v }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pass">Pass</SelectItem>
                <SelectItem value="fail">Fail</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Checked By *</Label>
            <Input value={form.checked_by} onChange={e => setForm(f => ({ ...f, checked_by: e.target.value }))} />
          </div>
          <div>
            <Label>Remarks</Label>
            <Textarea value={form.remarks} onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))} rows={2} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => {
            if (!form.checked_by) return;
            mut.mutate(form);
          }}>Submit QC Check</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LabelPreviewDialog({ label, onClose }: { label: any; onClose: () => void }) {
  const printLabel = () => {
    const w = window.open('', '_blank', 'width=500,height=700');
    if (!w) return;
    w.document.write(`<html><head><title>Compounding Label</title><style>
      body{font-family:Arial,sans-serif;padding:20px;font-size:12px;max-width:400px;margin:0 auto}
      .border{border:2px solid #000;padding:16px;border-radius:4px}
      .warn{background:#fee;border:2px solid red;padding:6px;text-align:center;font-weight:bold;font-size:14px;margin:8px 0;color:red}
      .iv-warn{background:#eef;border:2px solid #00c;padding:6px;text-align:center;font-weight:bold;font-size:14px;margin:8px 0;color:#00c}
      table{width:100%;border-collapse:collapse;margin:8px 0} td{padding:2px 4px;border-bottom:1px solid #eee}
      h2{margin:0 0 4px;font-size:16px;text-align:center} .mono{font-family:monospace}
      .small{font-size:10px;color:#666} .center{text-align:center}
      @media print{body{padding:5mm}}
    </style></head><body><div class="border">`);
    if (label.patient) {
      w.document.write(`<div style="border-bottom:1px solid #000;padding-bottom:6px;margin-bottom:8px">
        <strong>Patient:</strong> ${escapeHtml(label.patient.name) || 'N/A'}<br/>
        <strong>MRN:</strong> ${escapeHtml(label.patient.mrn) || 'N/A'}
        ${label.patient.ward ? ` | <strong>Ward:</strong> ${escapeHtml(label.patient.ward)}` : ''}
        ${label.patient.bed ? ` | <strong>Bed:</strong> ${escapeHtml(label.patient.bed)}` : ''}
      </div>`);
    }
    w.document.write(`<h2>${escapeHtml(label.formulation_name)}</h2>`);
    if (label.base_solution) w.document.write(`<div class="center small">Base: ${escapeHtml(label.base_solution)}</div>`);
    label.warnings?.forEach((warn: string) => {
      const cls = warn.includes('CYTOTOXIC') ? 'warn' : 'iv-warn';
      w.document.write(`<div class="${cls}">${escapeHtml(warn)}</div>`);
    });
    if (label.ingredients?.length) {
      w.document.write('<table><tr><th style="text-align:left">Ingredient</th><th style="text-align:right">Qty</th><th>Unit</th></tr>');
      label.ingredients.forEach((i: any) => {
        w.document.write(`<tr><td>${escapeHtml(i.name)}</td><td style="text-align:right" class="mono">${escapeHtml(i.qty)}</td><td>${escapeHtml(i.unit)}</td></tr>`);
      });
      w.document.write('</table>');
    }
    w.document.write(`<table>`);
    w.document.write(`<tr><td><strong>Volume:</strong></td><td>${escapeHtml(label.volume_ml) || '-'} mL</td></tr>`);
    if (label.rate_ml_per_hr) w.document.write(`<tr><td><strong>Rate:</strong></td><td>${escapeHtml(label.rate_ml_per_hr)} mL/hr</td></tr>`);
    if (label.infusion_duration_hr) w.document.write(`<tr><td><strong>Infusion Duration:</strong></td><td>${escapeHtml(label.infusion_duration_hr)} hours</td></tr>`);
    w.document.write(`<tr><td><strong>Storage:</strong></td><td>${escapeHtml(label.storage_label) || escapeHtml(label.storage_condition)}</td></tr>`);
    w.document.write(`<tr><td><strong>Prepared:</strong></td><td>${label.prepared_at ? escapeHtml(new Date(label.prepared_at).toLocaleString()) : '-'}</td></tr>`);
    w.document.write(`<tr><td><strong>BUD:</strong></td><td style="font-weight:bold;color:red">${escapeHtml(label.beyond_use_date) || '-'} ${escapeHtml(label.beyond_use_time) || ''}</td></tr>`);
    w.document.write(`<tr><td><strong>Batch:</strong></td><td class="mono">${escapeHtml(label.batch_number)}</td></tr>`);
    w.document.write(`<tr><td><strong>Order:</strong></td><td class="mono">${escapeHtml(label.order_number)}</td></tr>`);
    w.document.write(`<tr><td><strong>Prepared By:</strong></td><td>${escapeHtml(label.prepared_by) || '-'}</td></tr>`);
    w.document.write(`<tr><td><strong>Checked By:</strong></td><td>${escapeHtml(label.checked_by) || '-'}</td></tr>`);
    w.document.write('</table>');
    if (label.special_instructions) w.document.write(`<div style="margin-top:8px;font-size:10px;border-top:1px solid #ccc;padding-top:4px"><strong>Instructions:</strong> ${escapeHtml(label.special_instructions)}</div>`);
    w.document.write('</div></body></html>');
    w.document.close();
    setTimeout(() => w.print(), 300);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Printer className="h-5 w-5" />Label Preview</DialogTitle></DialogHeader>
        <div className="border-2 border-black rounded-lg p-4 bg-white text-sm">
          {label.patient && (
            <div className="border-b border-black pb-2 mb-3">
              <div className="font-bold">Patient: {label.patient.name || 'N/A'}</div>
              <div className="text-xs">MRN: {label.patient.mrn || 'N/A'}
                {label.patient.ward && ` | Ward: ${label.patient.ward}`}
                {label.patient.bed && ` | Bed: ${label.patient.bed}`}
              </div>
            </div>
          )}
          <h3 className="text-center font-bold text-base">{label.formulation_name}</h3>
          {label.base_solution && <div className="text-center text-xs text-muted-foreground">Base: {label.base_solution}</div>}

          {label.warnings?.map((w: string, i: number) => (
            <div key={i} className={`text-center font-bold text-sm py-1 px-2 rounded my-2 ${
              w.includes('CYTOTOXIC') ? 'bg-red-100 border-2 border-red-500 text-red-700' : 'bg-blue-100 border-2 border-blue-500 text-blue-700'
            }`}>{w}</div>
          ))}

          {label.ingredients?.length > 0 && (
            <div className="mt-2 border rounded overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-100"><tr><th className="text-left p-1">Ingredient</th><th className="text-right p-1">Qty</th><th className="p-1">Unit</th></tr></thead>
                <tbody>
                  {label.ingredients.map((i: any, idx: number) => (
                    <tr key={idx} className="border-t"><td className="p-1">{i.name}</td><td className="p-1 text-right font-mono">{i.qty}</td><td className="p-1">{i.unit}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid grid-cols-2 gap-x-4 gap-y-1 mt-3 text-xs">
            <div><strong>Volume:</strong> {label.volume_ml || '-'} mL</div>
            {label.rate_ml_per_hr && <div><strong>Rate:</strong> {label.rate_ml_per_hr} mL/hr</div>}
            {label.infusion_duration_hr && <div><strong>Duration:</strong> {label.infusion_duration_hr}h</div>}
            <div><strong>Storage:</strong> {label.storage_label || label.storage_condition}</div>
            <div><strong>Prepared:</strong> {label.prepared_at ? new Date(label.prepared_at).toLocaleString() : '-'}</div>
            <div className="text-red-600 font-bold"><strong>BUD:</strong> {label.beyond_use_date || '-'} {label.beyond_use_time || ''}</div>
            <div><strong>Batch:</strong> <span className="font-mono">{label.batch_number}</span></div>
            <div><strong>Order:</strong> <span className="font-mono">{label.order_number}</span></div>
            <div><strong>Prepared By:</strong> {label.prepared_by || '-'}</div>
            <div><strong>Checked By:</strong> {label.checked_by || '-'}</div>
          </div>
          {label.special_instructions && (
            <div className="mt-2 border-t pt-2 text-xs"><strong>Instructions:</strong> {label.special_instructions}</div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={printLabel}><Printer className="h-4 w-4 mr-1" />Print Label</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PPEChecklistDialog({ recordId, onClose }: { recordId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const { data: existing = [] } = useQuery({
    queryKey: ["ppe-checklist", recordId],
    queryFn: () => apiFetch(`/pharmacy/compounding/records/${recordId}/ppe-checklist`),
  });

  const PPE_ITEMS = [
    { key: "double_gloves", label: "Double Gloves (chemo-rated)" },
    { key: "chemo_gown", label: "Chemotherapy Gown (closed front, long sleeves)" },
    { key: "face_shield", label: "Face Shield" },
    { key: "n95_respirator", label: "N95 Respirator" },
    { key: "shoe_covers", label: "Shoe Covers" },
    { key: "hair_cover", label: "Hair Cover / Bouffant Cap" },
    { key: "eye_protection", label: "Eye Protection / Goggles" },
    { key: "closed_system_transfer", label: "Closed System Transfer Device (CSTD)" },
    { key: "spill_kit_available", label: "Chemo Spill Kit Available at Workstation" },
  ];

  const [form, setForm] = useState<Record<string, boolean>>(
    PPE_ITEMS.reduce((acc, item) => ({ ...acc, [item.key]: false }), {} as Record<string, boolean>)
  );
  const [verifiedBy, setVerifiedBy] = useState("");
  const allChecked = PPE_ITEMS.every(item => form[item.key]);

  const mut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/records/${recordId}/ppe-checklist`, d),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["ppe-checklist", recordId] });
      toast({ title: data.message });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const latestPPE = existing[0];

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-amber-600" />PPE Verification Checklist
        </DialogTitle></DialogHeader>

        {latestPPE && (
          <div className={`border rounded-lg p-3 ${latestPPE.all_items_verified ? 'bg-green-50 border-green-300' : 'bg-amber-50 border-amber-300'}`}>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">Latest PPE Check</span>
              <span className={`text-xs px-2 py-0.5 rounded-full ${latestPPE.all_items_verified ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
                {latestPPE.all_items_verified ? 'All Verified' : 'Incomplete'}
              </span>
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              By: {latestPPE.completed_by} {latestPPE.verified_by && `| Verified: ${latestPPE.verified_by}`}
              {' | '}{new Date(latestPPE.completed_at).toLocaleString()}
            </div>
            <div className="grid grid-cols-3 gap-1 mt-2">
              {PPE_ITEMS.map(item => (
                <div key={item.key} className={`text-[10px] px-1 py-0.5 rounded ${latestPPE[item.key] ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                  {latestPPE[item.key] ? '\u2713' : '\u2717'} {item.label.split('(')[0].trim()}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="border rounded-lg p-3">
          <h5 className="font-medium text-sm mb-2">New PPE Check</h5>
          <div className="space-y-2">
            {PPE_ITEMS.map(item => (
              <label key={item.key} className={`flex items-center gap-2 text-sm p-1.5 rounded ${form[item.key] ? 'bg-green-50' : 'hover:bg-muted/30'}`}>
                <input type="checkbox" checked={form[item.key]}
                  onChange={e => setForm(f => ({ ...f, [item.key]: e.target.checked }))}
                  className="h-4 w-4" />
                {item.label}
              </label>
            ))}
          </div>
          <div className="mt-3">
            <Label>Verified By (second person)</Label>
            <Input value={verifiedBy} onChange={e => setVerifiedBy(e.target.value)} placeholder="Second verifier name" />
          </div>
        </div>

        {!allChecked && (
          <div className="bg-red-50 border border-red-200 rounded p-2 text-sm text-red-800">
            All PPE items must be checked before cytotoxic compounding can proceed safely.
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => mut.mutate({ ...form, completed_by: getUsername(), verified_by: verifiedBy || undefined })}
            className={allChecked ? '' : 'bg-amber-500 hover:bg-amber-600'}>
            {allChecked ? 'Submit PPE Check' : 'Submit (Incomplete)'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WasteLogDialog({ recordId, onClose }: { recordId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const { data: records = [] } = useQuery({
    queryKey: ["chemo-waste", recordId],
    queryFn: () => apiFetch(`/pharmacy/compounding/records/${recordId}/waste`),
  });

  const [form, setForm] = useState({
    waste_type: "vials", container_id: "", quantity: "", disposed_by: getUsername(), witnessed_by: "", remarks: "",
  });

  const WASTE_TYPES = [
    { value: "sharps", label: "Sharps (needles, syringes)" },
    { value: "vials", label: "Empty Vials" },
    { value: "tubing", label: "Tubing / IV Sets" },
    { value: "gloves", label: "Gloves" },
    { value: "gowns", label: "Gowns" },
    { value: "spill_cleanup", label: "Spill Cleanup Materials" },
    { value: "unused_drug", label: "Unused Drug" },
    { value: "other", label: "Other" },
  ];

  const mut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/records/${recordId}/waste`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["chemo-waste", recordId] });
      toast({ title: "Waste disposal recorded" });
      setForm(f => ({ ...f, waste_type: "vials", container_id: "", quantity: "", witnessed_by: "", remarks: "" }));
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Trash2 className="h-5 w-5 text-red-600" />Cytotoxic Waste Disposal Log
        </DialogTitle></DialogHeader>

        <div className="bg-red-50 border border-red-200 rounded p-2 text-sm text-red-800">
          All cytotoxic waste must be disposed in designated yellow cytotoxic waste containers.
          Witness signature required for unused drug disposal.
        </div>

        {records.length > 0 && (
          <div className="border rounded-lg p-3">
            <h5 className="text-sm font-medium mb-2">Waste Records ({records.length})</h5>
            <div className="space-y-1 max-h-[150px] overflow-y-auto">
              {records.map((r: any) => (
                <div key={r.id} className="flex items-center justify-between text-xs border-b pb-1">
                  <div>
                    <span className="font-medium capitalize">{r.waste_type.replace(/_/g, ' ')}</span>
                    {r.quantity && <span className="text-muted-foreground ml-1">({r.quantity})</span>}
                  </div>
                  <div className="text-muted-foreground">
                    {r.disposed_by} {r.witnessed_by && `/ ${r.witnessed_by}`}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Waste Type *</Label>
              <Select value={form.waste_type} onValueChange={v => setForm(f => ({ ...f, waste_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {WASTE_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Container ID</Label>
              <Input value={form.container_id} onChange={e => setForm(f => ({ ...f, container_id: e.target.value }))} placeholder="CW-2026-XXX" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Quantity</Label>
              <Input value={form.quantity} onChange={e => setForm(f => ({ ...f, quantity: e.target.value }))} placeholder="e.g. 2 vials, 1 pair" />
            </div>
            <div>
              <Label>Witnessed By</Label>
              <Input value={form.witnessed_by} onChange={e => setForm(f => ({ ...f, witnessed_by: e.target.value }))} />
            </div>
          </div>
          <div>
            <Label>Remarks</Label>
            <Input value={form.remarks} onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))} />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => {
            if (!form.waste_type) return;
            mut.mutate(form);
          }}>Record Disposal</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CleanRoomsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedRoom, setSelectedRoom] = useState<any>(null);

  const { data: rooms = [] } = useQuery({
    queryKey: ["clean-rooms"],
    queryFn: () => apiFetch("/pharmacy/compounding/clean-rooms"),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => apiPatch(`/pharmacy/compounding/clean-rooms/${id}`, data),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["clean-rooms"] }); toast({ title: "Room updated" }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const ROOM_TYPE_LABELS: Record<string, string> = {
    laminar_flow: "Laminar Flow Hood",
    biological_safety_cabinet: "Biological Safety Cabinet",
    isolator: "Isolator",
    general: "General Compounding",
  };

  return (
    <div className="space-y-3">
      <h4 className="font-medium">Clean Room Status</h4>
      {rooms.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">No clean rooms configured</p>
      ) : (
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-3">
          {rooms.map((rm: any) => {
            const certColor = rm.cert_status === 'expired' ? 'border-red-300 bg-red-50' :
              rm.cert_status === 'expiring_soon' ? 'border-amber-300 bg-amber-50' : 'border-green-300 bg-green-50';
            return (
              <div key={rm.id} className={`border-2 rounded-lg p-4 ${certColor}`}>
                <div className="flex items-center justify-between mb-2">
                  <h5 className="font-medium text-sm">{rm.room_name}</h5>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                    rm.status === 'operational' ? 'bg-green-100 text-green-700' :
                    rm.status === 'under_maintenance' ? 'bg-amber-100 text-amber-700' :
                    'bg-red-100 text-red-700'
                  }`}>{rm.status.replace(/_/g, ' ')}</span>
                </div>
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between"><span>Type:</span><span className="font-medium">{ROOM_TYPE_LABELS[rm.room_type] || rm.room_type}</span></div>
                  <div className="flex justify-between"><span>ISO Class:</span><span className="font-mono font-medium">{rm.iso_classification?.replace('_', ' ')}</span></div>
                  <div className="flex justify-between">
                    <span>Certification:</span>
                    <span className={`font-medium ${rm.cert_status === 'expired' ? 'text-red-600' : rm.cert_status === 'expiring_soon' ? 'text-amber-600' : 'text-green-600'}`}>
                      {rm.cert_status === 'expired' ? 'EXPIRED' : rm.cert_status === 'expiring_soon' ? 'Expiring Soon' : 'Valid'}
                    </span>
                  </div>
                  {rm.certification_valid_upto && (
                    <div className="flex justify-between"><span>Valid Until:</span><span>{new Date(rm.certification_valid_upto).toLocaleDateString()}</span></div>
                  )}
                  <div className="flex justify-between">
                    <span className="flex items-center gap-0.5"><Thermometer className="h-3 w-3" />Temp:</span>
                    <span className="font-mono">{rm.temperature_celsius || '-'}C</span>
                  </div>
                  <div className="flex justify-between"><span>Humidity:</span><span className="font-mono">{rm.humidity_percent || '-'}%</span></div>
                  {rm.last_cleaned_at && (
                    <div className="flex justify-between"><span>Last Cleaned:</span><span>{new Date(rm.last_cleaned_at).toLocaleString()}</span></div>
                  )}
                </div>
                <div className="flex flex-wrap gap-1 mt-3">
                  <Button size="sm" variant="outline" className="h-6 text-[10px]"
                    onClick={() => setSelectedRoom(rm)}>
                    <Eye className="h-3 w-3 mr-0.5" />Details
                  </Button>
                  {rm.status === 'operational' && (
                    <Button size="sm" variant="outline" className="h-6 text-[10px]"
                      onClick={() => updateMut.mutate({ id: rm.id, data: { last_cleaned_at: new Date().toISOString() } })}>
                      Log Cleaning
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {selectedRoom && <CleanRoomDetailDialog room={selectedRoom} onClose={() => setSelectedRoom(null)} />}
    </div>
  );
}

function CleanRoomDetailDialog({ room, onClose }: { room: any; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const { data: envLogs = [] } = useQuery({
    queryKey: ["env-logs", room.id],
    queryFn: () => apiFetch(`/pharmacy/compounding/clean-rooms/${room.id}/env-logs`),
  });

  const { data: cleaningLogs = [] } = useQuery({
    queryKey: ["cleaning-logs", room.id],
    queryFn: () => apiFetch(`/pharmacy/compounding/clean-rooms/${room.id}/cleaning-logs`),
  });

  const [detailTab, setDetailTab] = useState<"env" | "cleaning" | "cert">("env");
  const [envForm, setEnvForm] = useState({ temperature_celsius: "", humidity_percent: "", pressure_differential: "", particle_count: "", logged_by: getUsername() });
  const [cleanForm, setCleanForm] = useState({
    cleaning_method: "routine", cleaning_agents: "", areas_cleaned: "", cleaned_by: getUsername(), verified_by: "",
  });

  const envMut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/clean-rooms/${room.id}/env-logs`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["env-logs", room.id] });
      toast({ title: "Environment log recorded" });
      setEnvForm(f => ({ ...f, temperature_celsius: "", humidity_percent: "", pressure_differential: "", particle_count: "" }));
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const cleanMut = useMutation({
    mutationFn: (d: any) => apiPost(`/pharmacy/compounding/clean-rooms/${room.id}/cleaning-logs`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cleaning-logs", room.id] });
      qc.invalidateQueries({ queryKey: ["clean-rooms"] });
      toast({ title: "Cleaning log recorded" });
      setCleanForm(f => ({ ...f, cleaning_method: "routine", cleaning_agents: "", areas_cleaned: "", verified_by: "" }));
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const renewCertMut = useMutation({
    mutationFn: (d: any) => apiPatch(`/pharmacy/compounding/clean-rooms/${room.id}/certify`, d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["clean-rooms"] });
      toast({ title: "Certification renewed" });
      onClose();
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2">
          <Shield className="h-5 w-5" />{room.room_name} - Management
        </DialogTitle></DialogHeader>

        <div className="flex gap-1 border-b pb-2">
          {[
            { key: "env" as const, label: "Environment", Icon: Thermometer },
            { key: "cleaning" as const, label: "Cleaning", Icon: Droplets },
            { key: "cert" as const, label: "Certification", Icon: Shield },
          ].map(({ key, label, Icon }) => (
            <button key={key} onClick={() => setDetailTab(key)}
              className={`flex items-center gap-1 px-3 py-1.5 text-xs rounded-md transition-colors ${detailTab === key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted'}`}>
              <Icon className="h-3 w-3" />{label}
            </button>
          ))}
        </div>

        {detailTab === "env" && <div className="space-y-3 mt-3">
            <div className="border rounded-lg p-3">
              <h5 className="text-sm font-medium mb-2">Log Environment Conditions</h5>
              <div className="grid grid-cols-2 gap-2">
                <div><Label className="text-xs">Temperature (C) *</Label>
                  <Input type="number" step="0.1" value={envForm.temperature_celsius}
                    onChange={e => setEnvForm(f => ({ ...f, temperature_celsius: e.target.value }))} placeholder="20.0" /></div>
                <div><Label className="text-xs">Humidity (%) *</Label>
                  <Input type="number" step="0.1" value={envForm.humidity_percent}
                    onChange={e => setEnvForm(f => ({ ...f, humidity_percent: e.target.value }))} placeholder="45.0" /></div>
                <div><Label className="text-xs">Pressure Diff (Pa)</Label>
                  <Input type="number" step="0.1" value={envForm.pressure_differential}
                    onChange={e => setEnvForm(f => ({ ...f, pressure_differential: e.target.value }))} /></div>
                <div><Label className="text-xs">Particle Count</Label>
                  <Input type="number" value={envForm.particle_count}
                    onChange={e => setEnvForm(f => ({ ...f, particle_count: e.target.value }))} /></div>
              </div>
              <Button size="sm" className="mt-2" onClick={() => {
                if (!envForm.temperature_celsius || !envForm.humidity_percent) return;
                envMut.mutate(envForm);
              }}>Record Environment</Button>
            </div>

            {envLogs.length > 0 && (
              <div className="border rounded-lg p-3">
                <h5 className="text-sm font-medium mb-2">Recent Environment Logs ({envLogs.length})</h5>
                <div className="space-y-1 max-h-[200px] overflow-y-auto">
                  {envLogs.map((log: any) => (
                    <div key={log.id} className={`flex items-center justify-between text-xs border-b pb-1 ${log.within_spec ? '' : 'bg-amber-50'}`}>
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${log.within_spec ? 'bg-green-500' : 'bg-amber-500'}`} />
                        <span>Temp: {log.temperature_celsius}C | Humidity: {log.humidity_percent}%</span>
                        {log.particle_count && <span>| Particles: {log.particle_count}</span>}
                      </div>
                      <div className="text-muted-foreground">{new Date(log.logged_at).toLocaleString()}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>}

          {detailTab === "cleaning" && <div className="space-y-3 mt-3">
            <div className="border rounded-lg p-3">
              <h5 className="text-sm font-medium mb-2">Log Cleaning Activity</h5>
              <div className="space-y-2">
                <div><Label className="text-xs">Cleaning Method *</Label>
                  <Select value={cleanForm.cleaning_method} onValueChange={v => setCleanForm(f => ({ ...f, cleaning_method: v }))}>
                    <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="routine">Routine</SelectItem>
                      <SelectItem value="deep">Deep Clean</SelectItem>
                      <SelectItem value="spill">Spill Cleanup</SelectItem>
                      <SelectItem value="pre_compounding">Pre-Compounding</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div><Label className="text-xs">Cleaning Agents Used</Label>
                  <Input value={cleanForm.cleaning_agents} onChange={e => setCleanForm(f => ({ ...f, cleaning_agents: e.target.value }))} placeholder="70% IPA, Sporicidin" /></div>
                <div><Label className="text-xs">Areas Cleaned</Label>
                  <Input value={cleanForm.areas_cleaned} onChange={e => setCleanForm(f => ({ ...f, areas_cleaned: e.target.value }))} placeholder="Hood interior, work surface" /></div>
                <div><Label className="text-xs">Verified By</Label>
                  <Input value={cleanForm.verified_by} onChange={e => setCleanForm(f => ({ ...f, verified_by: e.target.value }))} /></div>
              </div>
              <Button size="sm" className="mt-2" onClick={() => cleanMut.mutate(cleanForm)}>Record Cleaning</Button>
            </div>

            {cleaningLogs.length > 0 && (
              <div className="border rounded-lg p-3">
                <h5 className="text-sm font-medium mb-2">Cleaning History ({cleaningLogs.length})</h5>
                <div className="space-y-1 max-h-[200px] overflow-y-auto">
                  {cleaningLogs.map((log: any) => (
                    <div key={log.id} className="flex items-center justify-between text-xs border-b pb-1">
                      <div>
                        <span className="font-medium capitalize">{(log.cleaning_method || '').replace(/_/g, ' ')}</span>
                        {log.cleaning_agents && <span className="text-muted-foreground ml-1">({log.cleaning_agents})</span>}
                      </div>
                      <div className="text-muted-foreground">{log.cleaned_by} | {new Date(log.cleaned_at).toLocaleString()}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>}

          {detailTab === "cert" && <div className="space-y-3 mt-3">
            <div className={`border-2 rounded-lg p-4 ${room.cert_status === 'expired' ? 'border-red-300 bg-red-50' : room.cert_status === 'expiring_soon' ? 'border-amber-300 bg-amber-50' : 'border-green-300 bg-green-50'}`}>
              <div className="flex items-center justify-between mb-3">
                <h5 className="font-medium">Certification Status</h5>
                <span className={`text-xs px-2 py-1 rounded-full font-medium ${
                  room.cert_status === 'expired' ? 'bg-red-100 text-red-700' : room.cert_status === 'expiring_soon' ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'
                }`}>{room.cert_status === 'expired' ? 'EXPIRED' : room.cert_status === 'expiring_soon' ? 'Expiring Soon' : 'Valid'}</span>
              </div>
              <div className="text-sm space-y-1">
                <div>ISO Classification: <strong>{room.iso_classification?.replace('_', ' ')}</strong></div>
                <div>Valid Until: <strong>{room.certification_valid_upto ? new Date(room.certification_valid_upto).toLocaleDateString() : 'N/A'}</strong></div>
                <div>Last Certified: <strong>{(room.last_certification_date || room.last_certified_at) ? new Date(room.last_certification_date || room.last_certified_at).toLocaleDateString() : 'N/A'}</strong></div>
              </div>
            </div>
            {(room.cert_status === 'expired' || room.cert_status === 'expiring_soon') && (
              <Button onClick={() => {
                const today = new Date().toISOString().slice(0, 10);
                const validUpto = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
                renewCertMut.mutate({ certification_date: today, valid_upto: validUpto });
              }}>
                <Shield className="h-4 w-4 mr-1" />Renew Certification (6 months)
              </Button>
            )}
          </div>}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChemoSafetyTab() {
  const { toast } = useToast();
  const getUsername = () => {
    try { const t = token(); if (!t) return ""; const p = JSON.parse(atob(t.split('.')[1])); return p.username || p.sub || ""; } catch { return ""; }
  };

  const { data: spills = [] } = useQuery({
    queryKey: ["chemo-spills"],
    queryFn: () => apiFetch("/pharmacy/compounding/spill-logs"),
  });

  const [showSpillForm, setShowSpillForm] = useState(false);
  const [spillForm, setSpillForm] = useState({
    drug_name: "", spill_location: "", spill_surface: "counter", spill_volume_ml: "",
    severity: "minor", reported_by: getUsername(), cleanup_by: "", cleanup_method: "",
    personnel_exposed: false, exposure_details: "", medical_evaluation_needed: false,
  });

  const qc = useQueryClient();
  const spillMut = useMutation({
    mutationFn: (d: any) => apiPost("/pharmacy/compounding/spill-logs", d),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["chemo-spills"] });
      toast({ title: "Spill incident recorded" });
      setShowSpillForm(false);
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="font-medium">Chemotherapy Safety Management</h4>
        <Button size="sm" onClick={() => setShowSpillForm(true)}>
          <SprayCan className="h-4 w-4 mr-1" />Report Spill
        </Button>
      </div>

      <div className="grid md:grid-cols-3 gap-3">
        <div className="border rounded-lg p-3 bg-red-50 border-red-200">
          <h5 className="font-medium text-sm flex items-center gap-1 text-red-700"><Radiation className="h-4 w-4" />Spill Protocol</h5>
          <ol className="text-xs mt-2 space-y-1 list-decimal list-inside text-red-800">
            <li>Alert personnel - clear the area</li>
            <li>Don appropriate PPE (double gloves, gown, face shield)</li>
            <li>Contain spill with absorbent pads (work inward)</li>
            <li>Clean with appropriate decontaminant</li>
            <li>Dispose all materials in cytotoxic waste container</li>
            <li>Document incident and notify supervisor</li>
          </ol>
        </div>
        <div className="border rounded-lg p-3 bg-amber-50 border-amber-200">
          <h5 className="font-medium text-sm flex items-center gap-1 text-amber-700"><ShieldCheck className="h-4 w-4" />Required PPE</h5>
          <ul className="text-xs mt-2 space-y-1 text-amber-800">
            <li>Double chemo-rated gloves</li>
            <li>Closed-front chemo gown (long sleeves, elastic cuffs)</li>
            <li>Face shield or splash goggles</li>
            <li>N95 respirator (powder drugs)</li>
            <li>Shoe and hair covers</li>
            <li>Closed System Transfer Device (CSTD)</li>
          </ul>
        </div>
        <div className="border rounded-lg p-3 bg-blue-50 border-blue-200">
          <h5 className="font-medium text-sm flex items-center gap-1 text-blue-700"><Trash2 className="h-4 w-4" />Waste Disposal</h5>
          <ul className="text-xs mt-2 space-y-1 text-blue-800">
            <li>All materials in yellow cytotoxic containers</li>
            <li>Sharps in dedicated chemo sharps bins</li>
            <li>Unused drug: witness-verified disposal</li>
            <li>PPE removed in reverse order</li>
            <li>Double bag all contaminated materials</li>
            <li>Log all waste with container IDs</li>
          </ul>
        </div>
      </div>

      <div className="border rounded-lg p-3">
        <h5 className="font-medium text-sm mb-2">Spill Incident Log ({spills.length})</h5>
        {spills.length === 0 ? (
          <p className="text-center py-4 text-sm text-muted-foreground">No spill incidents recorded</p>
        ) : (
          <div className="space-y-2">
            {spills.map((s: any) => (
              <div key={s.id} className={`border rounded p-2 text-xs ${s.severity === 'major' ? 'border-red-300 bg-red-50' : 'border-amber-200'}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium uppercase ${
                      s.severity === 'major' ? 'bg-red-100 text-red-700' : s.severity === 'moderate' ? 'bg-amber-100 text-amber-700' : 'bg-yellow-100 text-yellow-700'
                    }`}>{s.severity}</span>
                    <span className="font-medium">{s.drug_name || 'Unknown drug'}</span>
                    <span className="text-muted-foreground">at {s.spill_location} ({s.spill_surface})</span>
                  </div>
                  <span className="text-muted-foreground">{new Date(s.occurred_at).toLocaleString()}</span>
                </div>
                <div className="mt-1 text-muted-foreground">
                  Reported by: {s.reported_by}
                  {s.cleanup_by && ` | Cleanup by: ${s.cleanup_by}`}
                  {s.cleanup_method && ` | Method: ${s.cleanup_method}`}
                  {s.resolved_at && <span className="ml-1 text-green-600">(Resolved)</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <Dialog open={showSpillForm} onOpenChange={setShowSpillForm}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle className="flex items-center gap-2 text-red-600">
            <SprayCan className="h-5 w-5" />Report Chemotherapy Spill
          </DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Drug Name *</Label>
              <Input value={spillForm.drug_name} onChange={e => setSpillForm(f => ({ ...f, drug_name: e.target.value }))} placeholder="Drug name and concentration" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Spill Location *</Label>
                <Input value={spillForm.spill_location} onChange={e => setSpillForm(f => ({ ...f, spill_location: e.target.value }))} placeholder="e.g. Clean Room A, Prep Area" /></div>
              <div><Label>Volume (mL)</Label>
                <Input type="number" step="0.1" value={spillForm.spill_volume_ml} onChange={e => setSpillForm(f => ({ ...f, spill_volume_ml: e.target.value }))} /></div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Surface *</Label>
                <Select value={spillForm.spill_surface} onValueChange={v => setSpillForm(f => ({ ...f, spill_surface: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="floor">Floor</SelectItem>
                    <SelectItem value="counter">Counter</SelectItem>
                    <SelectItem value="bsc_interior">BSC Interior</SelectItem>
                    <SelectItem value="skin">Skin</SelectItem>
                    <SelectItem value="clothing">Clothing</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Severity *</Label>
                <Select value={spillForm.severity} onValueChange={v => setSpillForm(f => ({ ...f, severity: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="minor">Minor</SelectItem>
                    <SelectItem value="moderate">Moderate</SelectItem>
                    <SelectItem value="major">Major</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Cleanup By</Label>
                <Input value={spillForm.cleanup_by} onChange={e => setSpillForm(f => ({ ...f, cleanup_by: e.target.value }))} /></div>
              <div><Label>Cleanup Method</Label>
                <Input value={spillForm.cleanup_method} onChange={e => setSpillForm(f => ({ ...f, cleanup_method: e.target.value }))} placeholder="e.g. Spill kit, absorbent pads" /></div>
            </div>
            <div className="flex gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={spillForm.personnel_exposed} onChange={e => setSpillForm(f => ({ ...f, personnel_exposed: e.target.checked }))} className="h-4 w-4" />
                Personnel Exposed
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={spillForm.medical_evaluation_needed} onChange={e => setSpillForm(f => ({ ...f, medical_evaluation_needed: e.target.checked }))} className="h-4 w-4" />
                Medical Evaluation Needed
              </label>
            </div>
            {spillForm.personnel_exposed && (
              <div><Label>Exposure Details</Label>
                <Textarea value={spillForm.exposure_details} onChange={e => setSpillForm(f => ({ ...f, exposure_details: e.target.value }))} rows={2} placeholder="Describe exposure and personnel affected" /></div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowSpillForm(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => {
              if (!spillForm.drug_name || !spillForm.spill_location || !spillForm.spill_surface || !spillForm.severity) return;
              spillMut.mutate(spillForm);
            }}>Report Spill</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TemplatesTab() {
  const { data: templates = [] } = useQuery({
    queryKey: ["compounding-templates-all"],
    queryFn: () => apiFetch("/pharmacy/compounding/templates"),
  });

  return (
    <div className="space-y-3">
      <h4 className="font-medium">Formulation Templates ({templates.length})</h4>
      {templates.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">No templates available</p>
      ) : (
        <div className="grid md:grid-cols-2 gap-3">
          {templates.map((t: any) => {
            const ingredients = typeof t.ingredients === 'string' ? JSON.parse(t.ingredients) : (t.ingredients || []);
            return (
              <div key={t.id} className="border rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <h5 className="font-medium text-sm">{t.template_name}</h5>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-100 text-purple-700">
                    {ORDER_TYPE_LABELS[t.order_type] || t.order_type}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground space-y-0.5">
                  {t.base_solution && <div>Base: {t.base_solution}</div>}
                  {t.volume_ml && <div>Volume: {t.volume_ml} mL</div>}
                  <div>Storage: {STORAGE_LABELS[t.storage_condition] || t.storage_condition}</div>
                  <div>BUD: {t.beyond_use_hours}h</div>
                </div>
                <div className="mt-2 border-t pt-2">
                  <span className="text-[10px] font-medium text-muted-foreground">Ingredients ({ingredients.length}):</span>
                  <div className="mt-1 space-y-0.5">
                    {ingredients.map((ing: any, i: number) => (
                      <div key={i} className="text-[11px] flex justify-between">
                        <span>{ing.name}</span>
                        <span className="font-mono text-muted-foreground">{ing.qty} {ing.unit}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ActivityTab() {
  const { data: logs = [] } = useQuery({
    queryKey: ["compounding-activity"],
    queryFn: () => apiFetch("/pharmacy/compounding/activity-log"),
  });

  return (
    <div className="space-y-3">
      <h4 className="font-medium">Recent Activity</h4>
      {logs.length === 0 ? (
        <p className="text-center py-8 text-muted-foreground">No activity yet</p>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="text-left p-2">Order</th>
                <th className="text-left p-2">Formulation</th>
                <th className="text-left p-2">Batch</th>
                <th className="text-left p-2">Prepared By</th>
                <th className="text-left p-2">Clean Room</th>
                <th className="text-left p-2">Status</th>
                <th className="text-left p-2">Date</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l: any, i: number) => (
                <tr key={i} className="border-t">
                  <td className="p-2 font-mono text-xs">{l.order_number}</td>
                  <td className="p-2">{l.formulation_name}</td>
                  <td className="p-2 font-mono text-xs">{l.batch_number}</td>
                  <td className="p-2">{l.prepared_by}</td>
                  <td className="p-2 text-xs">{l.room_name || '-'}</td>
                  <td className="p-2">
                    <span className={`text-xs px-2 py-0.5 rounded-full ${STATUS_COLORS[l.status]}`}>
                      {l.status?.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="p-2 text-xs text-muted-foreground">
                    {l.preparation_start ? new Date(l.preparation_start).toLocaleString() : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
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
