import { useState, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus, Search, Eye, CheckCircle, XCircle, Pill, AlertTriangle, Thermometer } from "lucide-react";
import { apiFetch, apiPost, DOSAGE_FORMS, SCHEDULE_TYPES, SEVERITY_COLORS, ZONE_COLORS, InfoField, FlagBadge } from "./_shared";
export default function DrugMasterTab() {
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
  const [detailTab, setDetailTab] = useState<"details" | "interactions" | "generics" | "rack" | "lasa">("details");
  const [rackAdjWarning, setRackAdjWarning] = useState<any>(null);

  const { data: lasaAlerts } = useQuery({
    queryKey: ["drug-lasa-alerts", drug.id],
    queryFn: () => apiFetch(`/pharmacy/lasa/check-alert?drugId=${drug.id}`),
  });

  useEffect(() => {
    if (detailTab !== "rack" || rackAdjWarning || !detail?.rackLocations?.length || !drug.id) return;
    const loc = detail.rackLocations[0];
    apiFetch(`/pharmacy/lasa/check-rack-adjacency?drugId=${drug.id}&rackCode=${loc.rack_code}&shelf=${loc.shelf}`)
      .then(res => setRackAdjWarning(res))
      .catch(err => console.error("Rack adjacency check failed:", err));
  }, [detailTab, drug.id, detail?.rackLocations, rackAdjWarning]);

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Pill className="h-5 w-5" />{drug.brand_name}
            <span className="text-sm font-normal text-muted-foreground">({drug.generic_name})</span>
            {lasaAlerts?.hasAlerts && (
              <span className="text-[10px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-medium">LASA</span>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="flex gap-1 bg-muted/50 rounded-lg p-1 mb-4">
          {[
            { id: "details" as const, label: "Details" },
            { id: "interactions" as const, label: `Interactions (${detail?.interactions?.length || 0})` },
            { id: "generics" as const, label: `Brands (${detail?.genericBrands?.length || 0})` },
            { id: "rack" as const, label: `Rack (${detail?.rackLocations?.length || 0})` },
            { id: "lasa" as const, label: `LASA (${lasaAlerts?.alerts?.length || 0})` },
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
            {rackAdjWarning && rackAdjWarning.hasWarning && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-1">
                <p className="text-xs font-semibold text-amber-800 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> LASA Rack Adjacency Warning</p>
                {rackAdjWarning.warnings.map((w: any, i: number) => (
                  <p key={i} className="text-xs text-amber-700">{w.message}</p>
                ))}
              </div>
            )}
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

        {detailTab === "lasa" && (
          <div className="space-y-2">
            {!lasaAlerts?.alerts?.length ? (
              <p className="text-sm text-muted-foreground p-4 text-center">No LASA pairs found for this drug</p>
            ) : (
              lasaAlerts.alerts.map((alert: any) => (
                <div key={alert.pairId} className={`border rounded-lg p-3 space-y-1 ${alert.riskLevel === 'high' ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'}`}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`text-xs px-2 py-0.5 rounded font-medium ${alert.riskLevel === 'high' ? 'bg-red-200 text-red-800' : 'bg-amber-200 text-amber-800'}`}>
                        {alert.riskLevel.toUpperCase()} RISK
                      </span>
                      <span className="text-xs text-muted-foreground">{alert.similarityType}</span>
                    </div>
                    {alert.requiresSecondVerification && (
                      <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded">Requires 2nd verification</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 mt-2">
                    <div>
                      <div className="text-xs text-muted-foreground">Paired with</div>
                      <div className="font-medium text-sm">{alert.otherDrug.brandName}</div>
                      <div className="text-xs text-muted-foreground">{alert.otherDrug.genericName} {alert.otherDrug.strength}</div>
                    </div>
                  </div>
                  {alert.notes && <p className="text-xs text-muted-foreground italic">{alert.notes}</p>}
                </div>
              ))
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
