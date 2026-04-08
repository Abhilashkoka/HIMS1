import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  Pill, Search, Plus, ChevronLeft, Shield, AlertTriangle,
  Thermometer, MapPin, BookOpen, CheckCircle, XCircle,
  ListTree, Beaker, FileSpreadsheet, Eye, Pencil, Trash2,
  ToggleLeft, ToggleRight, Grid3X3
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const token = () => localStorage.getItem("hims_access_token") || "";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${token()}` });

async function apiFetch(url: string) {
  const res = await fetch(`${API}${url}`, { headers: headers() });
  if (!res.ok) throw new Error("Failed to fetch");
  return res.json();
}

async function apiPost(url: string, data: any) {
  const res = await fetch(`${API}${url}`, { method: "POST", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

async function apiPatch(url: string, data: any) {
  const res = await fetch(`${API}${url}`, { method: "PATCH", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

async function apiPut(url: string, data: any) {
  const res = await fetch(`${API}${url}`, { method: "PUT", headers: headers(), body: JSON.stringify(data) });
  if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || "Failed"); }
  return res.json();
}

async function apiDelete(url: string) {
  const res = await fetch(`${API}${url}`, { method: "DELETE", headers: headers() });
  if (!res.ok) throw new Error("Failed");
  return res.json();
}

type Tab = "drugs" | "categories" | "interactions" | "formulary" | "racks" | "checker" | "allergies";

const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: "drugs", label: "Drug Master", icon: Pill },
  { id: "categories", label: "Categories", icon: ListTree },
  { id: "formulary", label: "Formulary", icon: BookOpen },
  { id: "interactions", label: "Interactions DB", icon: AlertTriangle },
  { id: "checker", label: "Interaction Checker", icon: Beaker },
  { id: "allergies", label: "Allergies DB", icon: Shield },
  { id: "racks", label: "Rack Locations", icon: Grid3X3 },
];

const DOSAGE_FORMS = ["tablet", "capsule", "syrup", "injection", "cream", "drops", "inhaler", "patch", "powder", "solution"];
const SCHEDULE_TYPES = ["OTC", "G", "H", "H1", "X", "narcotic", "psychotropic"];
const SEVERITY_COLORS: Record<string, string> = {
  mild: "bg-blue-100 text-blue-700",
  moderate: "bg-amber-100 text-amber-700",
  severe: "bg-red-100 text-red-700",
  contraindicated: "bg-red-200 text-red-900",
};
const ZONE_COLORS: Record<string, string> = {
  ambient: "bg-green-100 text-green-700",
  refrigerated: "bg-blue-100 text-blue-700",
  frozen: "bg-indigo-100 text-indigo-700",
  narcotic_safe: "bg-red-100 text-red-700",
};

export default function Pharmacy() {
  const [tab, setTab] = useState<Tab>("drugs");
  const { data: stats } = useQuery({ queryKey: ["pharm-stats"], queryFn: () => apiFetch("/pharmacy/stats") });
  useQuery({ queryKey: ["pharm-drugs-list"], queryFn: () => apiFetch("/pharmacy/drugs") });

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Pharmacy</h1>
          <p className="text-sm text-muted-foreground">Drug Database & Formulary Management</p>
        </div>
        {stats && (
          <div className="flex gap-3">
            <StatCard label="Total Drugs" value={stats.total_drugs} />
            <StatCard label="Formulary" value={stats.formulary_drugs} />
            <StatCard label="Controlled" value={stats.controlled_drugs} accent="text-red-600" />
            <StatCard label="Interactions" value={stats.total_interactions} />
          </div>
        )}
      </div>

      <div className="flex gap-1 bg-muted/50 rounded-lg p-1">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-md text-sm font-medium transition-all ${
              tab === t.id ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="h-4 w-4" />{t.label}
          </button>
        ))}
      </div>

      {tab === "drugs" && <DrugMasterTab />}
      {tab === "categories" && <CategoriesTab />}
      {tab === "formulary" && <FormularyTab />}
      {tab === "interactions" && <InteractionsTab />}
      {tab === "checker" && <InteractionCheckerTab />}
      {tab === "allergies" && <AllergiesTab />}
      {tab === "racks" && <RackLocationsTab />}
    </div>
  );
}

function StatCard({ label, value, accent }: { label: string; value: number | string; accent?: string }) {
  return (
    <div className="bg-background border rounded-lg px-4 py-2 text-center min-w-[90px]">
      <div className={`text-lg font-bold ${accent || ""}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}

function DrugMasterTab() {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [scheduleFilter, setScheduleFilter] = useState("all");
  const [formFilter, setFormFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);
  const [selectedDrug, setSelectedDrug] = useState<any>(null);
  const [showDetail, setShowDetail] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (categoryFilter !== "all") params.set("categoryId", categoryFilter);
  if (scheduleFilter !== "all") params.set("scheduleType", scheduleFilter);
  if (formFilter !== "all") params.set("dosageForm", formFilter);

  const { data: drugs, isLoading } = useQuery({
    queryKey: ["pharm-drugs", search, categoryFilter, scheduleFilter, formFilter],
    queryFn: () => apiFetch(`/pharmacy/drugs?${params.toString()}`),
  });

  const { data: categories } = useQuery({ queryKey: ["pharm-categories"], queryFn: () => apiFetch("/pharmacy/categories") });

  const { data: drugDetail } = useQuery({
    queryKey: ["pharm-drug-detail", selectedDrug?.id],
    queryFn: () => apiFetch(`/pharmacy/drugs/${selectedDrug?.id}`),
    enabled: !!selectedDrug && showDetail,
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search brand, generic, manufacturer..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger className="w-[180px]"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Categories</SelectItem>
            {categories?.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={scheduleFilter} onValueChange={setScheduleFilter}>
          <SelectTrigger className="w-[130px]"><SelectValue placeholder="Schedule" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Schedules</SelectItem>
            {SCHEDULE_TYPES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={formFilter} onValueChange={setFormFilter}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Form" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Forms</SelectItem>
            {DOSAGE_FORMS.map(f => <SelectItem key={f} value={f}>{f.charAt(0).toUpperCase() + f.slice(1)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Drug</Button>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-3 font-medium">Brand Name</th>
              <th className="text-left p-3 font-medium">Generic Name</th>
              <th className="text-left p-3 font-medium">Manufacturer</th>
              <th className="text-left p-3 font-medium">Form</th>
              <th className="text-left p-3 font-medium">Strength</th>
              <th className="text-left p-3 font-medium">Schedule</th>
              <th className="text-right p-3 font-medium">MRP</th>
              <th className="text-center p-3 font-medium">Formulary</th>
              <th className="text-center p-3 font-medium">Flags</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan={10} className="p-8 text-center text-muted-foreground">Loading...</td></tr>
            ) : drugs?.length === 0 ? (
              <tr><td colSpan={10} className="p-8 text-center text-muted-foreground">No drugs found</td></tr>
            ) : (
              drugs?.map((d: any) => (
                <tr key={d.id} className="border-t hover:bg-muted/30 cursor-pointer" onClick={() => { setSelectedDrug(d); setShowDetail(true); }}>
                  <td className="p-3 font-medium">{d.brand_name}</td>
                  <td className="p-3 text-muted-foreground">{d.generic_name}</td>
                  <td className="p-3 text-muted-foreground">{d.manufacturer || "-"}</td>
                  <td className="p-3"><span className="capitalize">{d.dosage_form}</span></td>
                  <td className="p-3">{d.strength || "-"}</td>
                  <td className="p-3">
                    <span className={`text-xs px-2 py-0.5 rounded font-medium ${
                      d.schedule_type === "narcotic" || d.schedule_type === "psychotropic" || d.schedule_type === "X"
                        ? "bg-red-100 text-red-700" : d.schedule_type === "H1" ? "bg-amber-100 text-amber-700"
                        : d.schedule_type === "H" ? "bg-blue-100 text-blue-700" : "bg-green-100 text-green-700"
                    }`}>{d.schedule_type}</span>
                  </td>
                  <td className="p-3 text-right font-mono">{parseFloat(d.mrp || 0).toFixed(2)}</td>
                  <td className="p-3 text-center">
                    {d.is_formulary ? <CheckCircle className="h-4 w-4 text-green-600 mx-auto" /> : <XCircle className="h-4 w-4 text-red-400 mx-auto" />}
                  </td>
                  <td className="p-3 text-center">
                    <div className="flex items-center justify-center gap-1">
                      {d.is_cold_chain && <Thermometer className="h-3.5 w-3.5 text-blue-500" />}
                      {d.is_habit_forming && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
                    </div>
                  </td>
                  <td className="p-3">
                    <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); setSelectedDrug(d); setShowDetail(true); }}>
                      <Eye className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {showAdd && <AddDrugDialog categories={categories || []} onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-drugs"] }); qc.invalidateQueries({ queryKey: ["pharm-stats"] }); toast({ title: "Drug added" }); }} />}
      {showDetail && selectedDrug && <DrugDetailDialog drug={selectedDrug} detail={drugDetail} onClose={() => { setShowDetail(false); setSelectedDrug(null); }} />}
    </div>
  );
}

function AddDrugDialog({ categories, onClose, onDone }: { categories: any[]; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState<any>({
    brandName: "", genericName: "", manufacturer: "", drugCategoryId: null,
    dosageForm: "tablet", strength: "", unitOfMeasure: "strip", hsnCode: "",
    gstRate: 12, mrp: 0, scheduleType: "OTC", isHabitForming: false,
    isColdChain: false, storageCondition: "", reorderLevel: 10, minStock: 5,
    maxStock: 500, isFormulary: true, formularyNotes: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.brandName || !form.genericName) { toast({ title: "Brand and generic name required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/drugs", { ...form, drugCategoryId: form.drugCategoryId ? parseInt(form.drugCategoryId) : null });
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Add New Drug</DialogTitle></DialogHeader>
        <div className="grid grid-cols-2 gap-4">
          <div><Label>Brand Name *</Label><Input value={form.brandName} onChange={(e) => setForm({ ...form, brandName: e.target.value })} /></div>
          <div><Label>Generic Name *</Label><Input value={form.genericName} onChange={(e) => setForm({ ...form, genericName: e.target.value })} /></div>
          <div><Label>Manufacturer</Label><Input value={form.manufacturer} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} /></div>
          <div><Label>Category</Label>
            <Select value={form.drugCategoryId || "none"} onValueChange={(v) => setForm({ ...form, drugCategoryId: v === "none" ? null : v })}>
              <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                {categories.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div><Label>Dosage Form</Label>
            <Select value={form.dosageForm} onValueChange={(v) => setForm({ ...form, dosageForm: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{DOSAGE_FORMS.map(f => <SelectItem key={f} value={f}>{f.charAt(0).toUpperCase() + f.slice(1)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label>Strength</Label><Input value={form.strength} onChange={(e) => setForm({ ...form, strength: e.target.value })} placeholder="e.g. 500mg" /></div>
          <div><Label>Unit of Measure</Label><Input value={form.unitOfMeasure} onChange={(e) => setForm({ ...form, unitOfMeasure: e.target.value })} /></div>
          <div><Label>HSN Code</Label><Input value={form.hsnCode} onChange={(e) => setForm({ ...form, hsnCode: e.target.value })} /></div>
          <div><Label>GST Rate (%)</Label><Input type="number" value={form.gstRate} onChange={(e) => setForm({ ...form, gstRate: parseFloat(e.target.value) || 0 })} /></div>
          <div><Label>MRP</Label><Input type="number" value={form.mrp} onChange={(e) => setForm({ ...form, mrp: parseFloat(e.target.value) || 0 })} /></div>
          <div><Label>Schedule Type</Label>
            <Select value={form.scheduleType} onValueChange={(v) => setForm({ ...form, scheduleType: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{SCHEDULE_TYPES.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div><Label>Storage Condition</Label><Input value={form.storageCondition} onChange={(e) => setForm({ ...form, storageCondition: e.target.value })} placeholder="e.g. Store below 25C" /></div>
          <div className="flex items-center gap-4 col-span-2 pt-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.isFormulary} onChange={(e) => setForm({ ...form, isFormulary: e.target.checked })} className="rounded" />In Formulary
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.isColdChain} onChange={(e) => setForm({ ...form, isColdChain: e.target.checked })} className="rounded" />Cold Chain
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={form.isHabitForming} onChange={(e) => setForm({ ...form, isHabitForming: e.target.checked })} className="rounded" />Habit Forming
            </label>
          </div>
          <div className="col-span-2">
            <Label>Reorder / Min / Max Stock</Label>
            <div className="flex gap-2">
              <Input type="number" value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: parseInt(e.target.value) || 0 })} placeholder="Reorder" />
              <Input type="number" value={form.minStock} onChange={(e) => setForm({ ...form, minStock: parseInt(e.target.value) || 0 })} placeholder="Min" />
              <Input type="number" value={form.maxStock} onChange={(e) => setForm({ ...form, maxStock: parseInt(e.target.value) || 0 })} placeholder="Max" />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save Drug"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DrugDetailDialog({ drug, detail, onClose }: { drug: any; detail: any; onClose: () => void }) {
  const [detailTab, setDetailTab] = useState<"details" | "interactions" | "generics" | "rack">("details");

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pill className="h-5 w-5" />{drug.brand_name}
            <span className="text-sm font-normal text-muted-foreground">({drug.generic_name})</span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex gap-1 bg-muted/50 rounded-lg p-1 mb-4">
          {[
            { id: "details" as const, label: "Details" },
            { id: "interactions" as const, label: `Interactions (${detail?.interactions?.length || 0})` },
            { id: "generics" as const, label: `Brands (${detail?.genericBrands?.length || 0})` },
            { id: "rack" as const, label: `Rack (${detail?.rackLocations?.length || 0})` },
          ].map((t) => (
            <button key={t.id} onClick={() => setDetailTab(t.id)}
              className={`flex-1 text-xs font-medium py-2 rounded-md transition ${detailTab === t.id ? "bg-background shadow-sm" : "text-muted-foreground"}`}>
              {t.label}
            </button>
          ))}
        </div>

        {detailTab === "details" && (
          <div className="grid grid-cols-3 gap-3 text-sm">
            <InfoField label="Brand" value={drug.brand_name} />
            <InfoField label="Generic" value={drug.generic_name} />
            <InfoField label="Manufacturer" value={drug.manufacturer} />
            <InfoField label="Category" value={drug.category_name} />
            <InfoField label="Dosage Form" value={drug.dosage_form} />
            <InfoField label="Strength" value={drug.strength} />
            <InfoField label="Schedule" value={drug.schedule_type} />
            <InfoField label="MRP" value={`Rs ${parseFloat(drug.mrp || 0).toFixed(2)}`} />
            <InfoField label="GST" value={`${drug.gst_rate}%`} />
            <InfoField label="HSN" value={drug.hsn_code} />
            <InfoField label="Storage" value={drug.storage_condition} />
            <InfoField label="Unit" value={drug.unit_of_measure} />
            <InfoField label="Reorder Level" value={drug.reorder_level} />
            <InfoField label="Min Stock" value={drug.min_stock} />
            <InfoField label="Max Stock" value={drug.max_stock} />
            <div className="col-span-3 flex gap-4 pt-2">
              <FlagBadge label="Formulary" active={drug.is_formulary} />
              <FlagBadge label="Cold Chain" active={drug.is_cold_chain} />
              <FlagBadge label="Habit Forming" active={drug.is_habit_forming} />
            </div>
            {drug.formulary_notes && <div className="col-span-3"><Label className="text-xs text-muted-foreground">Formulary Notes</Label><p className="text-sm">{drug.formulary_notes}</p></div>}
          </div>
        )}

        {detailTab === "interactions" && (
          <div className="space-y-2">
            {!detail?.interactions?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No known interactions found</p>
            ) : (
              detail.interactions.map((i: any) => (
                <div key={i.id} className="border rounded-lg p-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <div className="font-medium text-sm">{i.drug_a_generic} + {i.drug_b_generic}</div>
                    <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity}</span>
                  </div>
                  {i.interaction_description && <p className="text-xs text-muted-foreground">{i.interaction_description}</p>}
                  {i.clinical_effect && <p className="text-xs"><span className="font-medium">Effect:</span> {i.clinical_effect}</p>}
                  {i.management_recommendation && <p className="text-xs"><span className="font-medium">Management:</span> {i.management_recommendation}</p>}
                </div>
              ))
            )}
          </div>
        )}

        {detailTab === "generics" && (
          <div className="space-y-2">
            {!detail?.genericBrands?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No generic-brand mappings</p>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className="text-left p-2 font-medium">Brand</th>
                      <th className="text-left p-2 font-medium">Manufacturer</th>
                      <th className="text-left p-2 font-medium">Strength</th>
                      <th className="text-left p-2 font-medium">Form</th>
                      <th className="text-center p-2 font-medium">Preferred</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.genericBrands.map((g: any) => (
                      <tr key={g.id} className="border-t">
                        <td className="p-2 font-medium">{g.brand_name}</td>
                        <td className="p-2 text-muted-foreground">{g.manufacturer}</td>
                        <td className="p-2">{g.strength}</td>
                        <td className="p-2 capitalize">{g.form}</td>
                        <td className="p-2 text-center">{g.is_preferred_generic ? <CheckCircle className="h-4 w-4 text-green-600 mx-auto" /> : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {detailTab === "rack" && (
          <div className="space-y-2">
            {!detail?.rackLocations?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No rack locations assigned</p>
            ) : (
              detail.rackLocations.map((r: any) => (
                <div key={r.id} className="border rounded-lg p-3 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-sm">{r.rack_code} / {r.shelf} / {r.bin}</div>
                    <div className="text-xs text-muted-foreground">{r.branch_name || "Branch"}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-xs px-2 py-0.5 rounded ${ZONE_COLORS[r.zone_type] || "bg-gray-100"}`}>{r.zone_type}</span>
                    {r.primary_location && <span className="text-xs bg-primary/10 text-primary px-2 py-0.5 rounded">Primary</span>}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InfoField({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value || "-"}</div>
    </div>
  );
}

function FlagBadge({ label, active }: { label: string; active: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded ${active ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>
      {active ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}{label}
    </span>
  );
}

function CategoriesTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("none");
  const [desc, setDesc] = useState("");
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: categories, isLoading } = useQuery({ queryKey: ["pharm-categories"], queryFn: () => apiFetch("/pharmacy/categories") });

  const topLevel = categories?.filter((c: any) => !c.parent_category_id) || [];
  const getChildren = (parentId: number) => categories?.filter((c: any) => c.parent_category_id === parentId) || [];

  const handleAdd = async () => {
    if (!name.trim()) return;
    try {
      await apiPost("/pharmacy/categories", { name, parentCategoryId: parentId !== "none" ? parseInt(parentId) : null, description: desc || undefined });
      qc.invalidateQueries({ queryKey: ["pharm-categories"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: "Category added" });
      setShowAdd(false); setName(""); setParentId("none"); setDesc("");
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="text-lg font-semibold">Drug Categories</h3>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Category</Button>
      </div>

      {isLoading ? <p className="text-muted-foreground text-sm">Loading...</p> : (
        <div className="grid grid-cols-2 gap-4">
          {topLevel.map((cat: any) => (
            <div key={cat.id} className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-2">
                <h4 className="font-semibold">{cat.name}</h4>
                <span className="text-xs text-muted-foreground">{cat.drug_count} drugs</span>
              </div>
              {cat.description && <p className="text-xs text-muted-foreground mb-2">{cat.description}</p>}
              {getChildren(cat.id).length > 0 && (
                <div className="ml-4 space-y-1 border-l pl-3">
                  {getChildren(cat.id).map((child: any) => (
                    <div key={child.id} className="flex items-center justify-between text-sm">
                      <span>{child.name}</span>
                      <span className="text-xs text-muted-foreground">{child.drug_count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Category</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><Label>Parent Category</Label>
              <Select value={parentId} onValueChange={setParentId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None (Top Level)</SelectItem>
                  {topLevel.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div><Label>Description</Label><Input value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={handleAdd}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FormularyTab() {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "in" | "out">("all");
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (filter === "in") params.set("formularyOnly", "true");

  const { data: drugs } = useQuery({
    queryKey: ["pharm-formulary", search, filter],
    queryFn: () => apiFetch(`/pharmacy/drugs?${params.toString()}`),
  });

  const filtered = filter === "out" ? drugs?.filter((d: any) => !d.is_formulary) : drugs;

  const toggleFormulary = async (drug: any) => {
    try {
      await apiPut(`/pharmacy/drugs/${drug.id}/formulary`, { isFormulary: !drug.is_formulary });
      qc.invalidateQueries({ queryKey: ["pharm-formulary"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: `${drug.brand_name} ${!drug.is_formulary ? "added to" : "removed from"} formulary` });
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search drugs..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <div className="flex gap-1 bg-muted/50 rounded-lg p-1">
          {[{ id: "all" as const, label: "All" }, { id: "in" as const, label: "In Formulary" }, { id: "out" as const, label: "Non-Formulary" }].map((f) => (
            <button key={f.id} onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition ${filter === f.id ? "bg-background shadow-sm" : "text-muted-foreground"}`}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr>
              <th className="text-left p-3 font-medium">Drug</th>
              <th className="text-left p-3 font-medium">Generic</th>
              <th className="text-left p-3 font-medium">Category</th>
              <th className="text-left p-3 font-medium">Schedule</th>
              <th className="text-left p-3 font-medium">Notes</th>
              <th className="text-center p-3 font-medium">Status</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {filtered?.map((d: any) => (
              <tr key={d.id} className="border-t hover:bg-muted/30">
                <td className="p-3 font-medium">{d.brand_name}</td>
                <td className="p-3 text-muted-foreground">{d.generic_name}</td>
                <td className="p-3 text-muted-foreground">{d.category_name || "-"}</td>
                <td className="p-3"><span className="text-xs px-2 py-0.5 rounded bg-gray-100">{d.schedule_type}</span></td>
                <td className="p-3 text-xs text-muted-foreground max-w-[200px] truncate">{d.formulary_notes || "-"}</td>
                <td className="p-3 text-center">
                  {d.is_formulary
                    ? <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded">In Formulary</span>
                    : <span className="text-xs bg-red-100 text-red-700 px-2 py-0.5 rounded">Non-Formulary</span>}
                </td>
                <td className="p-3">
                  <Button variant="ghost" size="sm" onClick={() => toggleFormulary(d)}>
                    {d.is_formulary ? <ToggleRight className="h-4 w-4 text-green-600" /> : <ToggleLeft className="h-4 w-4 text-gray-400" />}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function InteractionsTab() {
  const [search, setSearch] = useState("");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (severityFilter !== "all") params.set("severity", severityFilter);

  const { data: interactions } = useQuery({
    queryKey: ["pharm-interactions", search, severityFilter],
    queryFn: () => apiFetch(`/pharmacy/interactions?${params.toString()}`),
  });

  const handleDelete = async (id: number) => {
    try {
      await apiDelete(`/pharmacy/interactions/${id}`);
      qc.invalidateQueries({ queryKey: ["pharm-interactions"] });
      qc.invalidateQueries({ queryKey: ["pharm-stats"] });
      toast({ title: "Interaction deleted" });
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search drugs..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={severityFilter} onValueChange={setSeverityFilter}>
          <SelectTrigger className="w-[160px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Severities</SelectItem>
            <SelectItem value="contraindicated">Contraindicated</SelectItem>
            <SelectItem value="severe">Severe</SelectItem>
            <SelectItem value="moderate">Moderate</SelectItem>
            <SelectItem value="mild">Mild</SelectItem>
          </SelectContent>
        </Select>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Interaction</Button>
      </div>

      <div className="space-y-2">
        {interactions?.map((i: any) => (
          <div key={i.id} className="border rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm">{i.drug_a_generic}</span>
                <span className="text-muted-foreground text-sm">+</span>
                <span className="font-semibold text-sm">{i.drug_b_generic}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity}</span>
                <Button variant="ghost" size="sm" onClick={() => handleDelete(i.id)}><Trash2 className="h-4 w-4 text-red-400" /></Button>
              </div>
            </div>
            {i.interaction_description && <p className="text-sm text-muted-foreground">{i.interaction_description}</p>}
            {i.clinical_effect && <p className="text-sm"><span className="font-medium">Clinical Effect:</span> {i.clinical_effect}</p>}
            {i.management_recommendation && <p className="text-sm"><span className="font-medium">Management:</span> {i.management_recommendation}</p>}
          </div>
        ))}
      </div>

      {showAdd && <AddInteractionDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-interactions"] }); qc.invalidateQueries({ queryKey: ["pharm-stats"] }); toast({ title: "Interaction added" }); }} />}
    </div>
  );
}

function AddInteractionDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ drugAGeneric: "", drugBGeneric: "", severity: "moderate", interactionDescription: "", clinicalEffect: "", managementRecommendation: "" });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.drugAGeneric || !form.drugBGeneric) { toast({ title: "Both drug names required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/interactions", form);
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Drug Interaction</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug A (Generic) *</Label><Input value={form.drugAGeneric} onChange={(e) => setForm({ ...form, drugAGeneric: e.target.value })} /></div>
          <div><Label>Drug B (Generic) *</Label><Input value={form.drugBGeneric} onChange={(e) => setForm({ ...form, drugBGeneric: e.target.value })} /></div>
          <div><Label>Severity</Label>
            <Select value={form.severity} onValueChange={(v) => setForm({ ...form, severity: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mild">Mild</SelectItem>
                <SelectItem value="moderate">Moderate</SelectItem>
                <SelectItem value="severe">Severe</SelectItem>
                <SelectItem value="contraindicated">Contraindicated</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Description</Label><Input value={form.interactionDescription} onChange={(e) => setForm({ ...form, interactionDescription: e.target.value })} /></div>
          <div><Label>Clinical Effect</Label><Input value={form.clinicalEffect} onChange={(e) => setForm({ ...form, clinicalEffect: e.target.value })} /></div>
          <div><Label>Management</Label><Input value={form.managementRecommendation} onChange={(e) => setForm({ ...form, managementRecommendation: e.target.value })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InteractionCheckerTab() {
  const [drugInputs, setDrugInputs] = useState(["__none__", "__none__"]);
  const [result, setResult] = useState<any>(null);
  const [checking, setChecking] = useState(false);
  const { toast } = useToast();

  const { data: drugs, isLoading: drugsLoading } = useQuery({ queryKey: ["pharm-drugs-list"], queryFn: () => apiFetch("/pharmacy/drugs") });
  const genericNames = [...new Set((drugs || []).map((d: any) => d.generic_name))].sort();

  const addDrug = () => setDrugInputs([...drugInputs, "__none__"]);
  const removeDrug = (idx: number) => { if (drugInputs.length > 2) setDrugInputs(drugInputs.filter((_, i) => i !== idx)); };
  const updateDrug = (idx: number, val: string) => { const n = [...drugInputs]; n[idx] = val; setDrugInputs(n); };

  const checkInteractions = async () => {
    const names = drugInputs.filter(n => n && n !== "__none__");
    if (names.length < 2) { toast({ title: "Enter at least 2 drugs", variant: "destructive" }); return; }
    setChecking(true);
    try {
      const res = await apiPost("/pharmacy/check-interactions", { drugNames: names });
      setResult(res);
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setChecking(false);
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h3 className="text-lg font-semibold mb-1">Drug Interaction Checker</h3>
        <p className="text-sm text-muted-foreground">Enter two or more drugs to check for known interactions and allergen cross-reactivity</p>
      </div>

      {drugsLoading && <p className="text-sm text-muted-foreground">Loading drug database...</p>}
      <div className="space-y-3">
        {drugInputs.map((drug, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground w-16">Drug {idx + 1}</span>
            <select
              value={drug}
              onChange={(e) => updateDrug(idx, e.target.value)}
              className="flex-1 h-10 rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`drug-select-${idx + 1}`}
            >
              <option value="__none__">-- Select drug (generic name) --</option>
              {genericNames.map((g: string) => <option key={g} value={g}>{g}</option>)}
            </select>
            {drugInputs.length > 2 && (
              <Button variant="ghost" size="sm" onClick={() => removeDrug(idx)}><XCircle className="h-4 w-4 text-red-400" /></Button>
            )}
          </div>
        ))}
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={addDrug}><Plus className="h-4 w-4 mr-1" />Add Drug</Button>
          <Button size="sm" onClick={checkInteractions} disabled={checking}>
            {checking ? "Checking..." : "Check Interactions"}
          </Button>
        </div>
      </div>

      {result && (
        <div className="space-y-4">
          <div className="flex gap-3">
            <StatCard label="Drugs Checked" value={result.drugCount} />
            <StatCard label="Pairs Checked" value={result.pairsChecked} />
            <StatCard label="Interactions Found" value={result.interactionsFound} accent={result.interactionsFound > 0 ? "text-red-600" : undefined} />
            <StatCard label="Allergy Warnings" value={result.allergyWarnings?.length || 0} accent={result.allergyWarnings?.length > 0 ? "text-amber-600" : undefined} />
          </div>

          {result.interactionsFound === 0 && result.allergyWarnings?.length === 0 ? (
            <div className="border rounded-lg p-6 text-center">
              <CheckCircle className="h-8 w-8 text-green-500 mx-auto mb-2" />
              <p className="font-medium">No interactions found</p>
              <p className="text-sm text-muted-foreground">The selected drugs have no known interactions in the database</p>
            </div>
          ) : (
            <>
              {result.interactions?.length > 0 && (
                <div>
                  <h4 className="font-semibold text-sm mb-2 flex items-center gap-1"><AlertTriangle className="h-4 w-4 text-red-500" />Drug Interactions</h4>
                  <div className="space-y-2">
                    {result.interactions.map((i: any, idx: number) => (
                      <div key={idx} className={`border-l-4 rounded-r-lg p-3 space-y-1 ${
                        i.severity === "contraindicated" || i.severity === "severe" ? "border-red-500 bg-red-50"
                        : i.severity === "moderate" ? "border-amber-500 bg-amber-50" : "border-blue-500 bg-blue-50"}`}>
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{i.drug_a_generic} + {i.drug_b_generic}</span>
                          <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[i.severity]}`}>{i.severity.toUpperCase()}</span>
                        </div>
                        {i.interaction_description && <p className="text-sm">{i.interaction_description}</p>}
                        {i.clinical_effect && <p className="text-xs"><span className="font-medium">Effect:</span> {i.clinical_effect}</p>}
                        {i.management_recommendation && <p className="text-xs"><span className="font-medium">Recommendation:</span> {i.management_recommendation}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.allergyWarnings?.length > 0 && (
                <div>
                  <h4 className="font-semibold text-sm mb-2 flex items-center gap-1"><Shield className="h-4 w-4 text-amber-500" />Allergy Warnings</h4>
                  <div className="space-y-2">
                    {result.allergyWarnings.map((a: any, idx: number) => (
                      <div key={idx} className="border-l-4 border-amber-500 bg-amber-50 rounded-r-lg p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-sm">{a.drug_generic} -- {a.allergen_class}</span>
                          <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[a.severity]}`}>{a.severity}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">Reaction: {a.reaction_type}</p>
                        {a.cross_reactivity_drugs?.length > 0 && (
                          <p className="text-xs">Cross-reactive: {(typeof a.cross_reactivity_drugs === "string" ? JSON.parse(a.cross_reactivity_drugs) : a.cross_reactivity_drugs).join(", ")}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function AllergiesTab() {
  const [showAdd, setShowAdd] = useState(false);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: allergies } = useQuery({ queryKey: ["pharm-allergies"], queryFn: () => apiFetch("/pharmacy/allergies") });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="text-lg font-semibold">Drug Allergy Database</h3>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Entry</Button>
      </div>

      <div className="space-y-2">
        {allergies?.map((a: any) => {
          const crossDrugs = typeof a.cross_reactivity_drugs === "string" ? JSON.parse(a.cross_reactivity_drugs) : (a.cross_reactivity_drugs || []);
          return (
            <div key={a.id} className="border rounded-lg p-4">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{a.drug_generic}</span>
                  <span className="text-xs bg-gray-100 px-2 py-0.5 rounded">{a.allergen_class}</span>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded font-medium ${SEVERITY_COLORS[a.severity]}`}>{a.severity}</span>
              </div>
              {a.reaction_type && <p className="text-sm text-muted-foreground">Reaction: {a.reaction_type}</p>}
              {crossDrugs.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  <span className="text-xs text-muted-foreground mr-1">Cross-reactive:</span>
                  {crossDrugs.map((d: string) => (
                    <span key={d} className="text-xs bg-red-50 text-red-700 px-1.5 py-0.5 rounded">{d}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {showAdd && <AddAllergyDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-allergies"] }); toast({ title: "Allergy entry added" }); }} />}
    </div>
  );
}

function AddAllergyDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ drugGeneric: "", allergenClass: "", crossReactivityDrugs: "", reactionType: "", severity: "moderate" });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.drugGeneric || !form.allergenClass) { toast({ title: "Drug and allergen class required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/allergies", {
        ...form,
        crossReactivityDrugs: form.crossReactivityDrugs ? form.crossReactivityDrugs.split(",").map(s => s.trim()) : [],
      });
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Drug Allergy Entry</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Drug (Generic) *</Label><Input value={form.drugGeneric} onChange={(e) => setForm({ ...form, drugGeneric: e.target.value })} /></div>
          <div><Label>Allergen Class *</Label><Input value={form.allergenClass} onChange={(e) => setForm({ ...form, allergenClass: e.target.value })} placeholder="e.g. Beta-Lactam, NSAID" /></div>
          <div><Label>Cross-Reactive Drugs (comma-separated)</Label><Input value={form.crossReactivityDrugs} onChange={(e) => setForm({ ...form, crossReactivityDrugs: e.target.value })} placeholder="Drug1, Drug2" /></div>
          <div><Label>Reaction Type</Label><Input value={form.reactionType} onChange={(e) => setForm({ ...form, reactionType: e.target.value })} placeholder="e.g. Anaphylaxis" /></div>
          <div><Label>Severity</Label>
            <Select value={form.severity} onValueChange={(v) => setForm({ ...form, severity: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mild">Mild</SelectItem>
                <SelectItem value="moderate">Moderate</SelectItem>
                <SelectItem value="severe">Severe</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RackLocationsTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [showAssign, setShowAssign] = useState<any>(null);
  const qc = useQueryClient();
  const { toast } = useToast();

  const { data: racks } = useQuery({ queryKey: ["pharm-racks"], queryFn: () => apiFetch("/pharmacy/racks") });

  const grouped: Record<string, any[]> = {};
  racks?.forEach((r: any) => {
    const key = r.rack_code;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(r);
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-semibold">Rack Location Map</h3>
          <p className="text-sm text-muted-foreground">Visual grid of storage locations with occupancy</p>
        </div>
        <Button size="sm" onClick={() => setShowAdd(true)}><Plus className="h-4 w-4 mr-1" />Add Location</Button>
      </div>

      <div className="grid grid-cols-3 gap-4">
        {Object.entries(grouped).map(([rackCode, locations]) => (
          <div key={rackCode} className="border rounded-lg overflow-hidden">
            <div className="bg-muted/50 px-4 py-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Grid3X3 className="h-4 w-4" />
                <span className="font-semibold">{rackCode}</span>
              </div>
              <span className={`text-xs px-2 py-0.5 rounded ${ZONE_COLORS[locations[0]?.zone_type] || "bg-gray-100"}`}>
                {locations[0]?.zone_type}
              </span>
            </div>
            <div className="p-3 space-y-2">
              {locations.map((loc: any) => {
                const occupancyPct = loc.capacity > 0 ? (loc.current_occupancy / loc.capacity) * 100 : 0;
                return (
                  <div key={loc.id} className="flex items-center justify-between text-sm border rounded p-2">
                    <div>
                      <span className="font-medium">{loc.shelf}/{loc.bin}</span>
                      <div className="text-xs text-muted-foreground">{loc.assigned_drugs} drugs assigned</div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs text-muted-foreground">{loc.current_occupancy}/{loc.capacity}</div>
                      <div className="w-16 h-1.5 bg-gray-200 rounded-full mt-1">
                        <div className={`h-full rounded-full ${occupancyPct > 80 ? "bg-red-500" : occupancyPct > 50 ? "bg-amber-500" : "bg-green-500"}`}
                          style={{ width: `${Math.min(occupancyPct, 100)}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {showAdd && <AddRackDialog onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); qc.invalidateQueries({ queryKey: ["pharm-racks"] }); toast({ title: "Rack location added" }); }} />}
    </div>
  );
}

function AddRackDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({ branchId: 1, rackCode: "", shelf: "", bin: "", zoneType: "ambient", capacity: 100 });
  const [submitting, setSubmitting] = useState(false);
  const { toast } = useToast();

  const handleSubmit = async () => {
    if (!form.rackCode) { toast({ title: "Rack code required", variant: "destructive" }); return; }
    setSubmitting(true);
    try {
      await apiPost("/pharmacy/racks", form);
      onDone();
    } catch (err: any) { toast({ title: err.message, variant: "destructive" }); }
    setSubmitting(false);
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle>Add Rack Location</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Rack Code *</Label><Input value={form.rackCode} onChange={(e) => setForm({ ...form, rackCode: e.target.value })} placeholder="e.g. R-A3" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Shelf</Label><Input value={form.shelf} onChange={(e) => setForm({ ...form, shelf: e.target.value })} placeholder="e.g. S1" /></div>
            <div><Label>Bin</Label><Input value={form.bin} onChange={(e) => setForm({ ...form, bin: e.target.value })} placeholder="e.g. B1" /></div>
          </div>
          <div><Label>Zone Type</Label>
            <Select value={form.zoneType} onValueChange={(v) => setForm({ ...form, zoneType: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ambient">Ambient</SelectItem>
                <SelectItem value="refrigerated">Refrigerated</SelectItem>
                <SelectItem value="frozen">Frozen</SelectItem>
                <SelectItem value="narcotic_safe">Narcotic Safe</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div><Label>Capacity</Label><Input type="number" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: parseInt(e.target.value) || 100 })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={submitting}>{submitting ? "Saving..." : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
