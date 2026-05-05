import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Plus, Search, CheckCircle, Eye, ArrowLeft, Link, FileCheck, X } from 'lucide-react';

import PortalUsersPanel from '@/components/inventory/PortalUsersPanel';

import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { API, useFetch, renderRating } from '../_shared';
function VendorsTab() {
  const [showAdd, setShowAdd] = useState(false);
  const [selectedVendor, setSelectedVendor] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const qc = useQueryClient();
  const { data: vendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/vendors`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-vendors"] }); setShowAdd(false); },
  });

  const [form, setForm] = useState<any>({ name: "", contactPerson: "", phone: "", email: "", gstin: "", pan: "", address: "", city: "", state: "", paymentTerms: "Net 30", leadTimeDays: 7, vendorType: "supplier" });

  const filtered = vendors.filter((v: any) => {
    if (search && !v.name.toLowerCase().includes(search.toLowerCase()) && !(v.contactPerson || "").toLowerCase().includes(search.toLowerCase())) return false;
    if (typeFilter !== "all" && v.vendorType !== typeFilter) return false;
    return true;
  });

  if (selectedVendor) return <VendorDetail vendorId={selectedVendor} onBack={() => setSelectedVendor(null)} />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search vendors..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
          </div>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="supplier">Supplier</SelectItem>
              <SelectItem value="distributor">Distributor</SelectItem>
              <SelectItem value="manufacturer">Manufacturer</SelectItem>
              <SelectItem value="importer">Importer</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">{filtered.length} vendors</p>
        </div>
        <Dialog open={showAdd} onOpenChange={setShowAdd}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" />Add Vendor</Button></DialogTrigger>
          <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Add New Vendor</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-4">
              <div><Label>Company Name *</Label><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
              <div><Label>Contact Person</Label><Input value={form.contactPerson} onChange={e => setForm({ ...form, contactPerson: e.target.value })} /></div>
              <div><Label>Phone</Label><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label>Email</Label><Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></div>
              <div><Label>GSTIN</Label><Input value={form.gstin} onChange={e => setForm({ ...form, gstin: e.target.value })} placeholder="e.g. 07AABCT1332L1ZS" /></div>
              <div><Label>PAN</Label><Input value={form.pan} onChange={e => setForm({ ...form, pan: e.target.value })} placeholder="e.g. AABCT1332L" /></div>
              <div><Label>Payment Terms</Label>
                <Select value={form.paymentTerms} onValueChange={v => setForm({ ...form, paymentTerms: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Net 15">Net 15</SelectItem>
                    <SelectItem value="Net 30">Net 30</SelectItem>
                    <SelectItem value="Net 45">Net 45</SelectItem>
                    <SelectItem value="Net 60">Net 60</SelectItem>
                    <SelectItem value="Advance">Advance</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Lead Time (days)</Label><Input type="number" value={form.leadTimeDays} onChange={e => setForm({ ...form, leadTimeDays: parseInt(e.target.value) || 7 })} /></div>
              <div><Label>Vendor Type</Label>
                <Select value={form.vendorType} onValueChange={v => setForm({ ...form, vendorType: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="supplier">Supplier</SelectItem>
                    <SelectItem value="distributor">Distributor</SelectItem>
                    <SelectItem value="manufacturer">Manufacturer</SelectItem>
                    <SelectItem value="importer">Importer</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-2"><Label>Address</Label><Textarea rows={2} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} /></div>
              <div><Label>City</Label><Input value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} /></div>
              <div><Label>State</Label><Input value={form.state} onChange={e => setForm({ ...form, state: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.name || addMutation.isPending}>{addMutation.isPending ? "Saving..." : "Save Vendor"}</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Vendor</th><th className="p-3">Contact</th><th className="p-3">GSTIN</th>
            <th className="p-3">Type</th><th className="p-3">Payment</th><th className="p-3">Lead Time</th>
            <th className="p-3 text-center">Rating</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {filtered.map((v: any) => (
              <tr key={v.id} className="border-b last:border-0 hover:bg-muted/30">
                <td className="p-3">
                  <div className="font-medium">{v.name}</div>
                  {v.city && <div className="text-xs text-muted-foreground">{v.city}{v.state ? `, ${v.state}` : ""}</div>}
                </td>
                <td className="p-3 text-xs">
                  {v.contactPerson && <div>{v.contactPerson}</div>}
                  {v.phone && <div className="text-muted-foreground">{v.phone}</div>}
                  {v.email && <div className="text-muted-foreground">{v.email}</div>}
                </td>
                <td className="p-3 font-mono text-xs">{v.gstin || "-"}</td>
                <td className="p-3"><span className="px-1.5 py-0.5 rounded text-xs bg-gray-100 capitalize">{v.vendorType}</span></td>
                <td className="p-3 text-xs">{v.paymentTerms}</td>
                <td className="p-3 text-xs">{v.leadTimeDays}d</td>
                <td className="p-3 text-center">{renderRating(parseFloat(v.rating || "0"))}</td>
                <td className="p-3"><Button variant="ghost" size="sm" onClick={() => setSelectedVendor(v.id)}><Eye className="h-3.5 w-3.5 mr-1" />View</Button></td>
              </tr>
            ))}
            {filtered.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-muted-foreground">No vendors found</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}


function VendorDetail({ vendorId, onBack }: { vendorId: number; onBack: () => void }) {
  const [detailTab, setDetailTab] = useState<"overview" | "items" | "contracts" | "performance" | "portal_users">("overview");
  const { data: vendor } = useFetch<any>(["inv-vendor", vendorId], `/inventory/vendors/${vendorId}`);
  const { data: vendorItems = [] } = useFetch<any[]>(["inv-vendor-items", vendorId], `/inventory/vendors/${vendorId}/items`);
  const { data: contracts = [] } = useFetch<any[]>(["inv-rate-contracts", vendorId], `/inventory/rate-contracts?vendorId=${vendorId}`);
  const { data: perfData } = useFetch<any>(["inv-vendor-perf", vendorId], `/inventory/vendors/${vendorId}/performance`);
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], `/inventory/items`);
  const qc = useQueryClient();
  const [showAddItem, setShowAddItem] = useState(false);
  const [showAddContract, setShowAddContract] = useState(false);
  const [addItemForm, setAddItemForm] = useState<any>({ itemId: "", vendorItemCode: "", isPreferred: false, remarks: "" });
  const [addContractForm, setAddContractForm] = useState<any>({ contractNumber: "", itemId: "", contractRate: "", gstRate: "18", minOrderQty: 1, maxOrderQty: "", validFrom: "", validTo: "", termsConditions: "" });

  const addItemMut = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/vendors/${vendorId}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-vendor-items", vendorId] }); qc.invalidateQueries({ queryKey: ["inv-vendor", vendorId] }); setShowAddItem(false); setAddItemForm({ itemId: "", vendorItemCode: "", isPreferred: false, remarks: "" }); },
  });

  const addContractMut = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/inventory/rate-contracts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-rate-contracts", vendorId] }); qc.invalidateQueries({ queryKey: ["inv-vendor", vendorId] }); setShowAddContract(false); },
  });

  const removeItemMut = useMutation({
    mutationFn: (id: number) => authFetch(`${API}/inventory/vendor-items/${id}`, { method: "DELETE" }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["inv-vendor-items", vendorId] }); qc.invalidateQueries({ queryKey: ["inv-vendor", vendorId] }); },
  });

  if (!vendor) return <div className="p-8 text-center text-muted-foreground">Loading...</div>;

  const perfRecords = perfData?.records || [];
  const perfSummary = perfData?.summary;
  const activeItems = vendorItems.filter((vi: any) => vi.isActive);
  const activeContracts = contracts.filter((c: any) => c.status === "active");
  const expiredContracts = contracts.filter((c: any) => c.status === "expired");

  const perfChartData = [...perfRecords].reverse().map((r: any) => ({
    month: `${["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][r.periodMonth]} ${r.periodYear.toString().slice(-2)}`,
    delivery: parseFloat(r.deliveryScore || "0"),
    quality: parseFloat(r.qualityScore || "0"),
    overall: parseFloat(r.overallScore || "0"),
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
        <div className="flex-1">
          <h3 className="text-lg font-semibold">{vendor.name}</h3>
          <p className="text-xs text-muted-foreground">{vendor.city}{vendor.state ? `, ${vendor.state}` : ""} -- {vendor.vendorType} -- {vendor.paymentTerms}</p>
        </div>
        {renderRating(parseFloat(vendor.rating || "0"))}
      </div>

      <div className="grid grid-cols-4 gap-4">
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">{vendor.itemCount}</div><div className="text-xs text-muted-foreground">Items Supplied</div></div>
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">{vendor.activeContracts}</div><div className="text-xs text-muted-foreground">Active Contracts</div></div>
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">{vendor.totalPOs}</div><div className="text-xs text-muted-foreground">Purchase Orders</div></div>
        <div className="border rounded-lg p-3 text-center"><div className="text-2xl font-semibold">Rs {(parseFloat(vendor.totalPOValue || "0") / 1000).toFixed(0)}K</div><div className="text-xs text-muted-foreground">Total PO Value</div></div>
      </div>

      <div className="flex gap-1 border-b">
        {([["overview", "Overview"], ["items", "Item Mapping"], ["contracts", "Rate Contracts"], ["performance", "Performance"], ["portal_users", "Portal Users"]] as const).map(([key, label]) => (
          <button key={key} onClick={() => setDetailTab(key)} className={`px-4 py-2 text-sm border-b-2 transition-colors ${detailTab === key ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>{label}</button>
        ))}
      </div>

      {detailTab === "overview" && (
        <div className="grid grid-cols-2 gap-6">
          <div className="space-y-3">
            <h4 className="font-medium text-sm">Contact Information</h4>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Contact Person</span><span>{vendor.contactPerson || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Phone</span><span>{vendor.phone || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Email</span><span>{vendor.email || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Address</span><span className="text-right max-w-[200px]">{vendor.address || "-"}</span></div>
            </div>
          </div>
          <div className="space-y-3">
            <h4 className="font-medium text-sm">Business Details</h4>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">GSTIN</span><span className="font-mono text-xs">{vendor.gstin || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">PAN</span><span className="font-mono text-xs">{vendor.pan || "-"}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Vendor Type</span><span className="capitalize">{vendor.vendorType}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Payment Terms</span><span>{vendor.paymentTerms}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Lead Time</span><span>{vendor.leadTimeDays} days</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Status</span><span className={vendor.isActive ? "text-green-700" : "text-red-600"}>{vendor.isActive ? "Active" : "Inactive"}</span></div>
            </div>
          </div>
          {perfSummary && (
            <div className="col-span-2 space-y-3">
              <h4 className="font-medium text-sm">Performance Summary</h4>
              <div className="grid grid-cols-4 gap-3">
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold text-green-700">{perfSummary.onTimePercent}%</div><div className="text-xs text-muted-foreground">On-Time Delivery</div></div>
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold text-blue-700">{perfSummary.rejectionPercent}%</div><div className="text-xs text-muted-foreground">Rejection Rate</div></div>
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold">{perfSummary.avgQualityScore}</div><div className="text-xs text-muted-foreground">Avg Quality Score</div></div>
                <div className="border rounded p-2 text-center"><div className="text-lg font-semibold">{perfSummary.avgOverallScore}</div><div className="text-xs text-muted-foreground">Avg Overall Score</div></div>
              </div>
            </div>
          )}
        </div>
      )}

      {detailTab === "items" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">{activeItems.length} items mapped</p>
            <Dialog open={showAddItem} onOpenChange={setShowAddItem}>
              <DialogTrigger asChild><Button size="sm"><Link className="h-3.5 w-3.5 mr-1" />Map Item</Button></DialogTrigger>
              <DialogContent className="max-w-md">
                <DialogHeader><DialogTitle>Map Item to Vendor</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div><Label>Item *</Label>
                    <Select value={addItemForm.itemId?.toString() || ""} onValueChange={v => setAddItemForm({ ...addItemForm, itemId: parseInt(v) })}>
                      <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                      <SelectContent>{allItems.map((it: any) => <SelectItem key={it.id} value={it.id.toString()}>{it.itemCode} - {it.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div><Label>Vendor Item Code</Label><Input value={addItemForm.vendorItemCode} onChange={e => setAddItemForm({ ...addItemForm, vendorItemCode: e.target.value })} placeholder="Vendor's own code" /></div>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={addItemForm.isPreferred} onChange={e => setAddItemForm({ ...addItemForm, isPreferred: e.target.checked })} />Mark as Preferred Vendor</label>
                  <div><Label>Remarks</Label><Input value={addItemForm.remarks} onChange={e => setAddItemForm({ ...addItemForm, remarks: e.target.value })} /></div>
                </div>
                <div className="flex justify-end gap-2 mt-4">
                  <Button variant="outline" onClick={() => setShowAddItem(false)}>Cancel</Button>
                  <Button onClick={() => addItemMut.mutate(addItemForm)} disabled={!addItemForm.itemId || addItemMut.isPending}>{addItemMut.isPending ? "Saving..." : "Map Item"}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-3">Item Code</th><th className="p-3">Item Name</th><th className="p-3">Category</th>
                <th className="p-3">Vendor Code</th><th className="p-3">Preferred</th><th className="p-3">Last Supply</th><th className="p-3">Actions</th>
              </tr></thead>
              <tbody>
                {activeItems.map((vi: any) => (
                  <tr key={vi.id} className="border-b last:border-0 hover:bg-muted/30">
                    <td className="p-3 font-mono text-xs">{vi.itemCode}</td>
                    <td className="p-3 font-medium">{vi.itemName}</td>
                    <td className="p-3 text-muted-foreground text-xs">{vi.categoryName || "-"}</td>
                    <td className="p-3 font-mono text-xs">{vi.vendorItemCode || "-"}</td>
                    <td className="p-3">{vi.isPreferred ? <CheckCircle className="h-4 w-4 text-green-600" /> : <span className="text-xs text-muted-foreground">-</span>}</td>
                    <td className="p-3 text-xs">{vi.lastSupplyDate || "-"}</td>
                    <td className="p-3"><Button variant="ghost" size="sm" className="text-red-600 h-7" onClick={() => removeItemMut.mutate(vi.id)}><X className="h-3.5 w-3.5" /></Button></td>
                  </tr>
                ))}
                {activeItems.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">No items mapped to this vendor</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailTab === "contracts" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">{activeContracts.length} active, {expiredContracts.length} expired</p>
            <Dialog open={showAddContract} onOpenChange={setShowAddContract}>
              <DialogTrigger asChild><Button size="sm"><FileCheck className="h-3.5 w-3.5 mr-1" />New Contract</Button></DialogTrigger>
              <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
                <DialogHeader><DialogTitle>New Rate Contract</DialogTitle></DialogHeader>
                <div className="grid grid-cols-2 gap-4">
                  <div className="col-span-2"><Label>Contract Number *</Label><Input value={addContractForm.contractNumber} onChange={e => setAddContractForm({ ...addContractForm, contractNumber: e.target.value })} placeholder="e.g. RC-2026-020" /></div>
                  <div className="col-span-2"><Label>Item *</Label>
                    <Select value={addContractForm.itemId?.toString() || ""} onValueChange={v => setAddContractForm({ ...addContractForm, itemId: parseInt(v) })}>
                      <SelectTrigger><SelectValue placeholder="Select item" /></SelectTrigger>
                      <SelectContent>{allItems.map((it: any) => <SelectItem key={it.id} value={it.id.toString()}>{it.itemCode} - {it.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div><Label>Contract Rate (Rs) *</Label><Input value={addContractForm.contractRate} onChange={e => setAddContractForm({ ...addContractForm, contractRate: e.target.value })} /></div>
                  <div><Label>GST %</Label><Input value={addContractForm.gstRate} onChange={e => setAddContractForm({ ...addContractForm, gstRate: e.target.value })} /></div>
                  <div><Label>Min Order Qty</Label><Input type="number" value={addContractForm.minOrderQty} onChange={e => setAddContractForm({ ...addContractForm, minOrderQty: parseInt(e.target.value) || 1 })} /></div>
                  <div><Label>Max Order Qty</Label><Input type="number" value={addContractForm.maxOrderQty} onChange={e => setAddContractForm({ ...addContractForm, maxOrderQty: e.target.value })} /></div>
                  <div><Label>Valid From *</Label><Input type="date" value={addContractForm.validFrom} onChange={e => setAddContractForm({ ...addContractForm, validFrom: e.target.value })} /></div>
                  <div><Label>Valid To *</Label><Input type="date" value={addContractForm.validTo} onChange={e => setAddContractForm({ ...addContractForm, validTo: e.target.value })} /></div>
                  <div className="col-span-2"><Label>Terms & Conditions</Label><Textarea rows={3} value={addContractForm.termsConditions} onChange={e => setAddContractForm({ ...addContractForm, termsConditions: e.target.value })} /></div>
                </div>
                <div className="flex justify-end gap-2 mt-4">
                  <Button variant="outline" onClick={() => setShowAddContract(false)}>Cancel</Button>
                  <Button onClick={() => addContractMut.mutate({ ...addContractForm, vendorId: vendorId, maxOrderQty: addContractForm.maxOrderQty ? parseInt(addContractForm.maxOrderQty) : undefined, approvedBy: "Admin" })} disabled={!addContractForm.contractNumber || !addContractForm.itemId || !addContractForm.contractRate || !addContractForm.validFrom || !addContractForm.validTo || addContractMut.isPending}>{addContractMut.isPending ? "Saving..." : "Create Contract"}</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-3">Contract #</th><th className="p-3">Item</th><th className="p-3 text-right">Rate</th>
                <th className="p-3">GST %</th><th className="p-3">Order Qty</th><th className="p-3">Valid From</th><th className="p-3">Valid To</th><th className="p-3">Status</th>
              </tr></thead>
              <tbody>
                {contracts.map((c: any) => {
                  const isExpired = c.status === "expired";
                  const isExpiring = !isExpired && new Date(c.validTo) < new Date(Date.now() + 30 * 86400000);
                  return (
                    <tr key={c.id} className={`border-b last:border-0 hover:bg-muted/30 ${isExpired ? "opacity-60" : ""}`}>
                      <td className="p-3 font-mono text-xs">{c.contractNumber}</td>
                      <td className="p-3"><div className="font-medium text-xs">{c.itemName}</div><div className="text-xs text-muted-foreground">{c.itemCode}</div></td>
                      <td className="p-3 text-right font-medium">Rs {parseFloat(c.contractRate).toFixed(2)}</td>
                      <td className="p-3 text-xs">{parseFloat(c.gstRate)}%</td>
                      <td className="p-3 text-xs">{c.minOrderQty}{c.maxOrderQty ? ` - ${c.maxOrderQty}` : "+"}</td>
                      <td className="p-3 text-xs">{c.validFrom}</td>
                      <td className="p-3 text-xs">{c.validTo}</td>
                      <td className="p-3">
                        <span className={`px-1.5 py-0.5 rounded text-xs ${isExpired ? "bg-gray-100 text-gray-600" : isExpiring ? "bg-amber-100 text-amber-700" : "bg-green-100 text-green-700"}`}>
                          {isExpired ? "Expired" : isExpiring ? "Expiring Soon" : "Active"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {contracts.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-muted-foreground">No rate contracts</td></tr>}
              </tbody>
            </table>
          </div>
          {contracts.some((c: any) => c.termsConditions) && (
            <div className="space-y-2">
              <h4 className="font-medium text-sm">Contract Terms</h4>
              {contracts.filter((c: any) => c.termsConditions && c.status === "active").map((c: any) => (
                <div key={c.id} className="text-xs border rounded p-2 bg-muted/20">
                  <span className="font-medium">{c.contractNumber}</span>: {c.termsConditions}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {detailTab === "performance" && (
        <div className="space-y-4">
          {perfSummary && (
            <div className="grid grid-cols-5 gap-3">
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold text-green-700">{perfSummary.onTimePercent}%</div><div className="text-xs text-muted-foreground">On-Time Delivery</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold text-blue-700">{perfSummary.rejectionPercent}%</div><div className="text-xs text-muted-foreground">Rejection Rate</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold">{perfSummary.totalOrders}</div><div className="text-xs text-muted-foreground">Total Orders</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold">{perfSummary.totalReceived.toLocaleString()}</div><div className="text-xs text-muted-foreground">Items Received</div></div>
              <div className="border rounded-lg p-3 text-center"><div className="text-xl font-semibold">Rs {(parseFloat(perfSummary.totalValue) / 100000).toFixed(1)}L</div><div className="text-xs text-muted-foreground">Total Value</div></div>
            </div>
          )}

          {perfChartData.length > 0 && (
            <div className="border rounded-lg p-4">
              <h4 className="font-medium text-sm mb-3">Performance Trend (Last {perfChartData.length} Months)</h4>
              <div className="h-[200px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={perfChartData} barGap={2}>
                    <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                    <Tooltip contentStyle={{ fontSize: 12 }} formatter={(v: any) => `${parseFloat(v).toFixed(1)}%`} />
                    <Bar dataKey="delivery" name="Delivery" fill="#3b82f6" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="quality" name="Quality" fill="#22c55e" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="overall" name="Overall" fill="#6366f1" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-3">Period</th><th className="p-3 text-right">Orders</th><th className="p-3 text-right">On-Time</th>
                <th className="p-3 text-right">Late</th><th className="p-3 text-right">Received</th><th className="p-3 text-right">Rejected</th>
                <th className="p-3 text-right">Value</th><th className="p-3 text-right">Delivery %</th><th className="p-3 text-right">Quality %</th>
                <th className="p-3 text-right">Overall</th>
              </tr></thead>
              <tbody>
                {perfRecords.map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0 hover:bg-muted/30">
                    <td className="p-3 text-xs">{["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][r.periodMonth]} {r.periodYear}</td>
                    <td className="p-3 text-right">{r.totalOrders}</td>
                    <td className="p-3 text-right text-green-700">{r.onTimeDeliveries}</td>
                    <td className="p-3 text-right text-red-600">{r.lateDeliveries > 0 ? r.lateDeliveries : "-"}</td>
                    <td className="p-3 text-right">{r.totalItemsReceived.toLocaleString()}</td>
                    <td className="p-3 text-right text-red-600">{r.itemsRejected > 0 ? r.itemsRejected : "-"}</td>
                    <td className="p-3 text-right text-xs">Rs {(parseFloat(r.totalOrderValue) / 1000).toFixed(0)}K</td>
                    <td className="p-3 text-right"><span className={parseFloat(r.deliveryScore) >= 90 ? "text-green-700" : parseFloat(r.deliveryScore) >= 75 ? "text-amber-600" : "text-red-600"}>{parseFloat(r.deliveryScore).toFixed(1)}</span></td>
                    <td className="p-3 text-right"><span className={parseFloat(r.qualityScore) >= 99 ? "text-green-700" : "text-amber-600"}>{parseFloat(r.qualityScore).toFixed(1)}</span></td>
                    <td className="p-3 text-right font-medium">{parseFloat(r.overallScore).toFixed(1)}</td>
                  </tr>
                ))}
                {perfRecords.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">No performance data</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {detailTab === "portal_users" && (
        <PortalUsersPanel vendorId={vendorId} />
      )}
    </div>
  );
}

// ────────── Shortage Analysis View ──────────


export default VendorsTab;
