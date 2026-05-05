import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

import { Plus, Search, AlertTriangle, Upload, Download, Filter } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { API, useFetch } from '../_shared';
function ItemsTab() {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [catFilter, setCatFilter] = useState("all");
  const [subCatFilter, setSubCatFilter] = useState("all");
  const [expiryFilter, setExpiryFilter] = useState("all");
  const [batchFilter, setBatchFilter] = useState("all");
  const [showFilters, setShowFilters] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showHsn, setShowHsn] = useState(false);
  const [hsnSearch, setHsnSearch] = useState("");
  const [importResult, setImportResult] = useState<any>(null);
  const qc = useQueryClient();
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (typeFilter !== "all") params.set("itemType", typeFilter);
  if (catFilter !== "all") params.set("categoryId", catFilter);
  if (subCatFilter !== "all") params.set("subCategoryId", subCatFilter);
  if (expiryFilter !== "all") params.set("expiryTracked", expiryFilter);
  if (batchFilter !== "all") params.set("batchTracked", batchFilter);

  const { data: items = [] } = useFetch<any[]>(["inv-items", search, typeFilter, catFilter, subCatFilter, expiryFilter, batchFilter], `/inventory/items?${params}`);
  const { data: categories = [] } = useFetch<any[]>(["inv-categories"], "/inventory/categories");
  const hsnParams = new URLSearchParams();
  if (hsnSearch) hsnParams.set("search", hsnSearch);
  const { data: hsnCodes = [] } = useFetch<any[]>(["inv-hsn", hsnSearch], `/inventory/hsn-codes?${hsnParams}`);

  const parentCategories = categories.filter((c: any) => !c.parentId);
  const subCategories = categories.filter((c: any) => c.parentId && (catFilter === "all" || c.parentId === parseInt(catFilter)));

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-items"] }); setShowAdd(false); },
  });

  const importMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/items/bulk-import`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: (data) => { setImportResult(data); qc.invalidateQueries({ queryKey: ["inv-items"] }); },
  });

  const [form, setForm] = useState<any>({ itemCode: "", name: "", genericName: "", categoryId: "", subCategoryId: "", unitOfMeasure: "Nos", itemType: "general", reorderLevel: 10, maxLevel: 500, minLevel: 5, unitCost: "", mrp: "", manufacturer: "", hsnCode: "", storageCondition: "", isExpiryTracked: false, isBatchTracked: false });

  const formSubCategories = categories.filter((c: any) => c.parentId && form.categoryId && c.parentId === parseInt(form.categoryId));

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const lines = text.split("\n").filter(l => l.trim());
      if (lines.length < 2) return;
      const headers = lines[0].split(",").map(h => h.trim().toLowerCase());
      const items = lines.slice(1).map(line => {
        const vals = line.split(",").map(v => v.trim().replace(/^"|"$/g, ""));
        const row: any = {};
        headers.forEach((h, i) => {
          const v = vals[i] || "";
          if (h === "itemcode" || h === "item_code") row.itemCode = v;
          else if (h === "name") row.name = v;
          else if (h === "genericname" || h === "generic_name") row.genericName = v;
          else if (h === "unitofmeasure" || h === "unit_of_measure" || h === "uom") row.unitOfMeasure = v || "Nos";
          else if (h === "hsncode" || h === "hsn_code" || h === "hsn") row.hsnCode = v;
          else if (h === "gstrate" || h === "gst_rate" || h === "gst") row.gstRate = v;
          else if (h === "itemtype" || h === "item_type" || h === "type") row.itemType = v || "general";
          else if (h === "manufacturer") row.manufacturer = v;
          else if (h === "unitcost" || h === "unit_cost") row.unitCost = v;
          else if (h === "mrp") row.mrp = v;
          else if (h === "reorderlevel" || h === "reorder_level") row.reorderLevel = parseInt(v) || 10;
          else if (h === "maxlevel" || h === "max_level") row.maxLevel = parseInt(v) || 500;
          else if (h === "minlevel" || h === "min_level") row.minLevel = parseInt(v) || 5;
          else if (h === "storagecondition" || h === "storage_condition") row.storageCondition = v;
          else if (h === "expirytracked" || h === "is_expiry_tracked") row.isExpiryTracked = v === "true" || v === "1" || v === "yes";
          else if (h === "batchtracked" || h === "is_batch_tracked") row.isBatchTracked = v === "true" || v === "1" || v === "yes";
        });
        return row;
      }).filter(r => r.itemCode && r.name);
      if (items.length > 0) importMutation.mutate({ items });
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const downloadTemplate = () => {
    const header = "itemCode,name,genericName,unitOfMeasure,hsnCode,gstRate,itemType,manufacturer,unitCost,mrp,reorderLevel,maxLevel,minLevel,storageCondition,expiryTracked,batchTracked";
    const sample = "ITEM-001,Sample Item,Generic Name,Nos,30049099,12,medicine,Manufacturer,100.00,150.00,10,500,5,Room Temperature,true,true";
    const blob = new Blob([header + "\n" + sample + "\n"], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "item_import_template.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const activeFilterCount = [typeFilter, catFilter, subCatFilter, expiryFilter, batchFilter].filter(f => f !== "all").length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search by name, code, or generic name..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
          </div>
          <BarcodeScanner onScan={(code) => setSearch(code)} buttonSize="sm" buttonVariant="outline" label="Scan" />
          <Button variant="outline" size="sm" onClick={() => setShowFilters(!showFilters)} className={activeFilterCount > 0 ? "border-blue-400 text-blue-700" : ""}>
            <Filter className="h-3.5 w-3.5 mr-1" />Filters{activeFilterCount > 0 && ` (${activeFilterCount})`}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowHsn(true)}>HSN Lookup</Button>
          <Button variant="outline" size="sm" onClick={() => setShowImport(true)}><Upload className="h-3.5 w-3.5 mr-1" />Import CSV</Button>
          <Dialog open={showAdd} onOpenChange={setShowAdd}>
            <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />Add Item</Button></DialogTrigger>
            <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
              <DialogHeader><DialogTitle>Add New Item</DialogTitle></DialogHeader>
              <div className="grid grid-cols-2 gap-4">
                <div><Label>Item Code *</Label><Input value={form.itemCode} onChange={e => setForm({ ...form, itemCode: e.target.value })} /></div>
                <div><Label>Name *</Label><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
                <div><Label>Generic Name</Label><Input value={form.genericName} onChange={e => setForm({ ...form, genericName: e.target.value })} /></div>
                <div><Label>Category</Label>
                  <Select value={form.categoryId?.toString() || ""} onValueChange={v => setForm({ ...form, categoryId: parseInt(v), subCategoryId: "" })}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>{parentCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><Label>Sub-Category</Label>
                  <Select value={form.subCategoryId?.toString() || ""} onValueChange={v => setForm({ ...form, subCategoryId: parseInt(v) })} disabled={!form.categoryId || formSubCategories.length === 0}>
                    <SelectTrigger><SelectValue placeholder={formSubCategories.length === 0 ? "No sub-categories" : "Select"} /></SelectTrigger>
                    <SelectContent>{formSubCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><Label>Unit of Measure</Label><Input value={form.unitOfMeasure} onChange={e => setForm({ ...form, unitOfMeasure: e.target.value })} /></div>
                <div><Label>Item Type</Label>
                  <Select value={form.itemType} onValueChange={v => setForm({ ...form, itemType: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="medicine">Medicine</SelectItem>
                      <SelectItem value="surgical">Surgical</SelectItem>
                      <SelectItem value="equipment">Equipment</SelectItem>
                      <SelectItem value="reagent">Reagent</SelectItem>
                      <SelectItem value="general">General</SelectItem>
                      <SelectItem value="perishable">Perishable</SelectItem>
                      <SelectItem value="fmcg">FMCG</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div><Label>HSN/SAC Code</Label><Input value={form.hsnCode} onChange={e => setForm({ ...form, hsnCode: e.target.value })} placeholder="e.g. 30049099" /></div>
                <div><Label>Manufacturer</Label><Input value={form.manufacturer} onChange={e => setForm({ ...form, manufacturer: e.target.value })} /></div>
                <div><Label>Unit Cost</Label><Input value={form.unitCost} onChange={e => setForm({ ...form, unitCost: e.target.value })} /></div>
                <div><Label>MRP</Label><Input value={form.mrp} onChange={e => setForm({ ...form, mrp: e.target.value })} /></div>
                <div><Label>Storage Condition</Label><Input value={form.storageCondition} onChange={e => setForm({ ...form, storageCondition: e.target.value })} placeholder="e.g. 2-8C Refrigerated" /></div>
                <div><Label>Reorder Level</Label><Input type="number" value={form.reorderLevel} onChange={e => setForm({ ...form, reorderLevel: parseInt(e.target.value) || 0 })} /></div>
                <div><Label>Min Level</Label><Input type="number" value={form.minLevel} onChange={e => setForm({ ...form, minLevel: parseInt(e.target.value) || 0 })} /></div>
                <div><Label>Max Level</Label><Input type="number" value={form.maxLevel} onChange={e => setForm({ ...form, maxLevel: parseInt(e.target.value) || 0 })} /></div>
                <div className="flex items-center gap-4 col-span-2">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isExpiryTracked} onChange={e => setForm({ ...form, isExpiryTracked: e.target.checked })} />Track Expiry</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isBatchTracked} onChange={e => setForm({ ...form, isBatchTracked: e.target.checked })} />Track Batch</label>
                </div>
              </div>
              <div className="flex justify-end gap-2 mt-4">
                <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
                <Button onClick={() => { const d = { ...form }; if (d.categoryId === "") delete d.categoryId; if (d.subCategoryId === "") delete d.subCategoryId; addMutation.mutate(d); }} disabled={!form.itemCode || !form.name || addMutation.isPending}>{addMutation.isPending ? "Saving..." : "Save Item"}</Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {showFilters && (
        <div className="flex items-center gap-3 p-3 border rounded-lg bg-muted/30 flex-wrap">
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[140px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="medicine">Medicine</SelectItem>
              <SelectItem value="surgical">Surgical</SelectItem>
              <SelectItem value="equipment">Equipment</SelectItem>
              <SelectItem value="reagent">Reagent</SelectItem>
              <SelectItem value="general">General</SelectItem>
              <SelectItem value="perishable">Perishable</SelectItem>
              <SelectItem value="fmcg">FMCG</SelectItem>
            </SelectContent>
          </Select>
          <Select value={catFilter} onValueChange={v => { setCatFilter(v); setSubCatFilter("all"); }}>
            <SelectTrigger className="w-[170px] h-8 text-xs"><SelectValue placeholder="All Categories" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              {parentCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {subCategories.length > 0 && (
            <Select value={subCatFilter} onValueChange={setSubCatFilter}>
              <SelectTrigger className="w-[180px] h-8 text-xs"><SelectValue placeholder="All Sub-Categories" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Sub-Categories</SelectItem>
                {subCategories.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <Select value={expiryFilter} onValueChange={setExpiryFilter}>
            <SelectTrigger className="w-[150px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Expiry: All</SelectItem>
              <SelectItem value="true">Expiry Tracked</SelectItem>
              <SelectItem value="false">Not Tracked</SelectItem>
            </SelectContent>
          </Select>
          <Select value={batchFilter} onValueChange={setBatchFilter}>
            <SelectTrigger className="w-[150px] h-8 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Batch: All</SelectItem>
              <SelectItem value="true">Batch Tracked</SelectItem>
              <SelectItem value="false">Not Tracked</SelectItem>
            </SelectContent>
          </Select>
          {activeFilterCount > 0 && (
            <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => { setTypeFilter("all"); setCatFilter("all"); setSubCatFilter("all"); setExpiryFilter("all"); setBatchFilter("all"); }}>Clear All</Button>
          )}
        </div>
      )}

      <Dialog open={showImport} onOpenChange={(o) => { setShowImport(o); if (!o) setImportResult(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Bulk Import Items (CSV)</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">Upload a CSV file with item data. Required columns: <code className="text-xs bg-muted px-1 rounded">itemCode</code>, <code className="text-xs bg-muted px-1 rounded">name</code>. Optional: genericName, unitOfMeasure, hsnCode, gstRate, itemType, manufacturer, unitCost, mrp, reorderLevel, maxLevel, minLevel, storageCondition, expiryTracked, batchTracked.</p>
            <div className="flex gap-3">
              <Button variant="outline" size="sm" onClick={downloadTemplate}><Download className="h-3.5 w-3.5 mr-1" />Download Template</Button>
              <label className="cursor-pointer">
                <Button variant="default" size="sm" asChild><span><Upload className="h-3.5 w-3.5 mr-1" />Upload CSV</span></Button>
                <input type="file" accept=".csv,.txt" className="hidden" onChange={handleCsvUpload} />
              </label>
            </div>
            {importMutation.isPending && <p className="text-sm text-blue-600">Importing items...</p>}
            {importResult && (
              <div className="p-3 border rounded-lg bg-muted/30 text-sm space-y-1">
                <p className="font-medium">Import Complete</p>
                <p className="text-green-700">Imported: {importResult.imported}</p>
                {importResult.skipped > 0 && <p className="text-amber-700">Skipped (duplicates): {importResult.skipped}</p>}
                {importResult.errors?.length > 0 && (
                  <div className="text-xs text-red-600 max-h-32 overflow-y-auto mt-1">
                    {importResult.errors.map((e: string, i: number) => <p key={i}>{e}</p>)}
                  </div>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showHsn} onOpenChange={setShowHsn}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>HSN / SAC Code Lookup</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search by code or description..." value={hsnSearch} onChange={e => setHsnSearch(e.target.value)} className="pl-9" />
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2">Code</th><th className="p-2">Type</th><th className="p-2">Description</th><th className="p-2 text-right">GST %</th>
                </tr></thead>
                <tbody>
                  {hsnCodes.map((h: any) => (
                    <tr key={h.id} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="p-2 font-mono text-xs font-medium">{h.code}</td>
                      <td className="p-2"><span className={`text-xs px-1.5 py-0.5 rounded ${h.codeType === "sac" ? "bg-blue-100 text-blue-700" : "bg-gray-100"}`}>{h.codeType.toUpperCase()}</span></td>
                      <td className="p-2 text-muted-foreground">{h.description}</td>
                      <td className="p-2 text-right">{parseFloat(h.gstRate)}%</td>
                    </tr>
                  ))}
                  {hsnCodes.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-muted-foreground">No codes found</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">{hsnCodes.length} codes</p>
          </div>
        </DialogContent>
      </Dialog>

      <div className="border rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-3">Code</th><th className="p-3">Name</th><th className="p-3">Category</th><th className="p-3">Sub-Category</th>
              <th className="p-3">Type</th><th className="p-3">UoM</th><th className="p-3 text-right">Unit Cost</th>
              <th className="p-3 text-right">MRP</th><th className="p-3 text-right">Stock</th><th className="p-3 text-right">Reorder</th>
            </tr></thead>
            <tbody>
              {items.map((it: any) => {
                const isLow = it.stockQty <= it.reorderLevel;
                return (
                  <tr key={it.id} className={`border-b last:border-0 hover:bg-muted/30 ${isLow ? "bg-amber-50" : ""}`}>
                    <td className="p-3 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-3 font-medium">
                      <div>{it.name}</div>
                      {it.genericName && <div className="text-xs text-muted-foreground">{it.genericName}</div>}
                    </td>
                    <td className="p-3 text-muted-foreground">{it.categoryName || "-"}</td>
                    <td className="p-3 text-muted-foreground text-xs">{it.subCategoryName || "-"}</td>
                    <td className="p-3"><span className="px-1.5 py-0.5 rounded text-xs bg-gray-100">{it.itemType}</span></td>
                    <td className="p-3">{it.unitOfMeasure}</td>
                    <td className="p-3 text-right">{it.unitCost ? `Rs ${parseFloat(it.unitCost).toFixed(2)}` : "-"}</td>
                    <td className="p-3 text-right">{it.mrp ? `Rs ${parseFloat(it.mrp).toFixed(2)}` : "-"}</td>
                    <td className={`p-3 text-right font-medium ${isLow ? "text-amber-600" : ""}`}>{it.stockQty}{isLow && <AlertTriangle className="inline h-3 w-3 ml-1" />}</td>
                    <td className="p-3 text-right text-muted-foreground">{it.reorderLevel}</td>
                  </tr>
                );
              })}
              {items.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">No items found</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{items.length} items</p>
    </div>
  );
}

// ────────── Vendors Tab ──────────


export default ItemsTab;
