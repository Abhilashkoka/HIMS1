import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { ArrowLeftRight, Plus, Search, AlertTriangle, TrendingDown, IndianRupee, Eye, ArrowLeft, FileCheck, Activity, Bell, QrCode, Wrench, Monitor } from 'lucide-react';

import { Line } from 'recharts';

import { API, useFetch, fmtCurrency, StatCard } from '../_shared';
function AssetsTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"list" | "create" | "detail" | "maintenance">("list");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [catFilter, setCatFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailTab, setDetailTab] = useState<"details" | "amc" | "maintenance" | "depreciation">("details");
  const [detail, setDetail] = useState<any>(null);
  const [showAmcForm, setShowAmcForm] = useState(false);
  const [showTicketForm, setShowTicketForm] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);

  const [form, setForm] = useState({
    name: "", category: "", make: "", model: "", serialNumber: "",
    purchaseDate: "", purchaseValue: "", warrantyExpiry: "",
    usefulLifeYears: "5", depreciationMethod: "SLM", depreciationRate: "",
    locationDescription: "", branchId: "",
  });
  const [amcForm, setAmcForm] = useState({ amcNumber: "", startDate: "", endDate: "", amcValue: "", coverage: "comprehensive", remarks: "" });
  const [ticketForm, setTicketForm] = useState({ maintenanceType: "breakdown", description: "", assignedToName: "", reportedBy: "admin" });
  const [transferForm, setTransferForm] = useState({ toBranchId: "", newLocation: "" });

  const { data: stats } = useFetch<any>(["asset-stats"], "/inventory/assets/stats");
  const { data: assets, refetch } = useFetch<any[]>(["assets", search, statusFilter, catFilter], `/inventory/assets?search=${search}&status=${statusFilter}&category=${catFilter}`);
  const { data: categories } = useFetch<string[]>(["asset-cats"], "/inventory/assets/categories");
  const { data: board, refetch: refetchBoard } = useFetch<any>(["asset-board"], "/inventory/asset-maintenance/board");
  const { data: amcDue } = useFetch<any[]>(["amc-due"], "/inventory/asset-amc/renewal-due?days=60");

  const loadDetail = async (id: number) => {
    const r = await authFetch(`${API}/inventory/assets/${id}`);
    if (r.ok) { const d = await r.json(); setDetail(d); setSelectedId(id); setView("detail"); setDetailTab("details"); }
  };

  const createAsset = async () => {
    const r = await authFetch(`${API}/inventory/assets`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...form, purchaseValue: parseFloat(form.purchaseValue) || 0,
        usefulLifeYears: parseInt(form.usefulLifeYears) || 5,
        depreciationRate: form.depreciationRate ? parseFloat(form.depreciationRate) : undefined,
        branchId: form.branchId ? parseInt(form.branchId) : null,
        createdBy: "admin",
      }),
    });
    if (!r.ok) { alert("Error creating asset"); return; }
    const d = await r.json();
    if (d.success) {
      alert(`Asset created: ${d.asset.asset_tag}`);
      refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] }); qc.invalidateQueries({ queryKey: ["asset-cats"] });
      setView("list"); setForm({ name: "", category: "", make: "", model: "", serialNumber: "", purchaseDate: "", purchaseValue: "", warrantyExpiry: "", usefulLifeYears: "5", depreciationMethod: "SLM", depreciationRate: "", locationDescription: "", branchId: "" });
    }
  };

  const createAmc = async () => {
    if (!selectedId) return;
    const r = await authFetch(`${API}/inventory/asset-amc`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetId: selectedId, ...amcForm, amcValue: parseFloat(amcForm.amcValue) || 0 }),
    });
    if (!r.ok) { alert("Error"); return; }
    setShowAmcForm(false); setAmcForm({ amcNumber: "", startDate: "", endDate: "", amcValue: "", coverage: "comprehensive", remarks: "" });
    loadDetail(selectedId);
  };

  const createTicket = async () => {
    if (!selectedId) return;
    const r = await authFetch(`${API}/inventory/asset-maintenance`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetId: selectedId, ...ticketForm }),
    });
    if (!r.ok) { alert("Error"); return; }
    setShowTicketForm(false); setTicketForm({ maintenanceType: "breakdown", description: "", assignedToName: "", reportedBy: "admin" });
    loadDetail(selectedId); refetch(); refetchBoard(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const updateTicketStatus = async (ticketId: number, status: string) => {
    const body: any = { status };
    if (status === "resolved") {
      const notes = prompt("Resolution notes:");
      const cost = prompt("Repair cost (0 if none):");
      body.resolutionNotes = notes || "";
      body.cost = parseFloat(cost || "0");
    }
    const r = await authFetch(`${API}/inventory/asset-maintenance/${ticketId}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!r.ok) { alert("Error"); return; }
    if (detail) loadDetail(selectedId!);
    refetchBoard(); refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const transferAsset = async () => {
    if (!selectedId) return;
    const r = await authFetch(`${API}/inventory/assets/${selectedId}/transfer`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toBranchId: transferForm.toBranchId ? parseInt(transferForm.toBranchId) : null, newLocation: transferForm.newLocation, transferredBy: "admin" }),
    });
    if (!r.ok) { alert("Error"); return; }
    setShowTransfer(false); setTransferForm({ toBranchId: "", newLocation: "" });
    loadDetail(selectedId); refetch();
  };

  const condemnAsset = async (id: number) => {
    const reason = prompt("Condemnation reason:");
    if (!reason) return;
    const r = await authFetch(`${API}/inventory/assets/${id}/condemn`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason, condemnedBy: "admin" }),
    });
    if (!r.ok) { alert("Error"); return; }
    loadDetail(id); refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const disposeAsset = async (id: number) => {
    if (!confirm("Dispose this asset? This will write off the remaining book value.")) return;
    const r = await authFetch(`${API}/inventory/assets/${id}/dispose`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Disposed. Write-off value: ${fmtCurrency(d.writeOffValue)}`);
    loadDetail(id); refetch(); qc.invalidateQueries({ queryKey: ["asset-stats"] });
  };

  const generateDepreciation = async (id: number) => {
    const r = await authFetch(`${API}/inventory/assets/${id}/depreciation/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
    });
    if (!r.ok) { alert("Error"); return; }
    const d = await r.json();
    alert(`Generated ${d.yearsGenerated} year depreciation schedule`);
    loadDetail(id);
  };

  const printQr = async (asset: any) => {
    const { jsPDF } = await import('jspdf');
    const doc = new jsPDF({ unit: "mm", format: [80, 50] });
    doc.setFontSize(8);
    doc.text(asset.asset_tag, 5, 8);
    doc.setFontSize(6);
    doc.text(asset.name, 5, 13);
    doc.text(`S/N: ${asset.serial_number || "N/A"}`, 5, 17);
    doc.text(`Make: ${asset.make || ""} ${asset.model || ""}`, 5, 21);
    doc.setFontSize(16);
    doc.text("QR", 55, 20);
    doc.setFontSize(5);
    doc.text(JSON.stringify({ tag: asset.asset_tag, id: asset.id }), 5, 28);
    doc.save(`QR_${asset.asset_tag}.pdf`);
  };

  const statusColor: Record<string, string> = { active: "bg-green-100 text-green-700", under_repair: "bg-amber-100 text-amber-700", condemned: "bg-red-100 text-red-700", disposed: "bg-gray-100 text-gray-500" };
  const maintTypeColor: Record<string, string> = { preventive: "bg-blue-100 text-blue-700", breakdown: "bg-red-100 text-red-700", calibration: "bg-violet-100 text-violet-700" };
  const maintStatusColor: Record<string, string> = { open: "bg-red-100 text-red-700", in_progress: "bg-amber-100 text-amber-700", resolved: "bg-green-100 text-green-700" };

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Register New Asset</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-3xl">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Asset Name *</Label><Input className="h-8 text-xs" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g., Ventilator Model V500" /></div>
            <div><Label className="text-xs">Category</Label><Input className="h-8 text-xs" value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} placeholder="e.g., Medical Equipment" /></div>
            <div><Label className="text-xs">Make</Label><Input className="h-8 text-xs" value={form.make} onChange={e => setForm(f => ({ ...f, make: e.target.value }))} placeholder="e.g., Draeger" /></div>
            <div><Label className="text-xs">Model</Label><Input className="h-8 text-xs" value={form.model} onChange={e => setForm(f => ({ ...f, model: e.target.value }))} placeholder="e.g., Savina 300" /></div>
            <div><Label className="text-xs">Serial Number</Label><Input className="h-8 text-xs" value={form.serialNumber} onChange={e => setForm(f => ({ ...f, serialNumber: e.target.value }))} /></div>
            <div><Label className="text-xs">Purchase Date</Label><Input type="date" className="h-8 text-xs" value={form.purchaseDate} onChange={e => setForm(f => ({ ...f, purchaseDate: e.target.value }))} /></div>
            <div><Label className="text-xs">Purchase Value</Label><Input type="number" className="h-8 text-xs" value={form.purchaseValue} onChange={e => setForm(f => ({ ...f, purchaseValue: e.target.value }))} /></div>
            <div><Label className="text-xs">Warranty Expiry</Label><Input type="date" className="h-8 text-xs" value={form.warrantyExpiry} onChange={e => setForm(f => ({ ...f, warrantyExpiry: e.target.value }))} /></div>
            <div><Label className="text-xs">Useful Life (Years)</Label><Input type="number" className="h-8 text-xs" value={form.usefulLifeYears} onChange={e => setForm(f => ({ ...f, usefulLifeYears: e.target.value }))} /></div>
            <div>
              <Label className="text-xs">Depreciation Method</Label>
              <Select value={form.depreciationMethod} onValueChange={v => setForm(f => ({ ...f, depreciationMethod: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="SLM">Straight Line (SLM)</SelectItem>
                  <SelectItem value="WDV">Written Down Value (WDV)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2"><Label className="text-xs">Location</Label><Input className="h-8 text-xs" value={form.locationDescription} onChange={e => setForm(f => ({ ...f, locationDescription: e.target.value }))} placeholder="e.g., ICU Bay 3" /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("list")}>Cancel</Button>
            <Button size="sm" onClick={createAsset} disabled={!form.name}>Register Asset</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "detail" && detail) {
    const a = detail;
    const detailTabs = [
      { value: "details", label: "Details", icon: <Eye className="h-3.5 w-3.5 mr-1" /> },
      { value: "amc", label: `AMC (${(a.amcs || []).length})`, icon: <FileCheck className="h-3.5 w-3.5 mr-1" /> },
      { value: "maintenance", label: `Maintenance (${(a.maintenance || []).length})`, icon: <Wrench className="h-3.5 w-3.5 mr-1" /> },
      { value: "depreciation", label: `Depreciation (${(a.depreciation || []).length})`, icon: <TrendingDown className="h-3.5 w-3.5 mr-1" /> },
    ];
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => { setView("list"); setDetail(null); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold">{a.name}</h2>
                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${statusColor[a.status] || ""}`}>{a.status.replace(/_/g, " ")}</span>
              </div>
              <p className="text-xs text-muted-foreground">{a.asset_tag} | {a.make} {a.model} | S/N: {a.serial_number || "N/A"}</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => printQr(a)}><QrCode className="h-3.5 w-3.5 mr-1" />Print QR</Button>
            {a.status === "active" && <Button size="sm" variant="outline" onClick={() => setShowTransfer(true)}><ArrowLeftRight className="h-3.5 w-3.5 mr-1" />Transfer</Button>}
            {a.status === "active" && <Button size="sm" variant="outline" onClick={() => setShowTicketForm(true)}><Wrench className="h-3.5 w-3.5 mr-1" />Log Ticket</Button>}
            {a.status === "active" && <Button size="sm" variant="outline" className="text-red-600" onClick={() => condemnAsset(a.id)}>Condemn</Button>}
            {a.status === "condemned" && <Button size="sm" variant="outline" className="text-red-600" onClick={() => disposeAsset(a.id)}>Dispose</Button>}
          </div>
        </div>

        {showTransfer && (
          <div className="border rounded-lg p-4 bg-gray-50 space-y-3 max-w-md">
            <h3 className="text-sm font-semibold">Transfer Asset</h3>
            <div><Label className="text-xs">New Location</Label><Input className="h-8 text-xs" value={transferForm.newLocation} onChange={e => setTransferForm(f => ({ ...f, newLocation: e.target.value }))} /></div>
            <div className="flex gap-2"><Button size="sm" onClick={transferAsset}>Transfer</Button><Button size="sm" variant="outline" onClick={() => setShowTransfer(false)}>Cancel</Button></div>
          </div>
        )}

        {showTicketForm && (
          <div className="border rounded-lg p-4 bg-gray-50 space-y-3 max-w-lg">
            <h3 className="text-sm font-semibold">Log Maintenance Ticket</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">Type</Label>
                <Select value={ticketForm.maintenanceType} onValueChange={v => setTicketForm(f => ({ ...f, maintenanceType: v }))}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="breakdown">Breakdown</SelectItem>
                    <SelectItem value="preventive">Preventive</SelectItem>
                    <SelectItem value="calibration">Calibration</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label className="text-xs">Assigned To</Label><Input className="h-8 text-xs" value={ticketForm.assignedToName} onChange={e => setTicketForm(f => ({ ...f, assignedToName: e.target.value }))} /></div>
            </div>
            <div><Label className="text-xs">Description</Label><Textarea className="text-xs" rows={2} value={ticketForm.description} onChange={e => setTicketForm(f => ({ ...f, description: e.target.value }))} /></div>
            <div className="flex gap-2"><Button size="sm" onClick={createTicket}>Create Ticket</Button><Button size="sm" variant="outline" onClick={() => setShowTicketForm(false)}>Cancel</Button></div>
          </div>
        )}

        <div className="flex gap-1 border-b">
          {detailTabs.map(t => (
            <button key={t.value} onClick={() => setDetailTab(t.value as any)}
              className={`flex items-center px-3 py-2 text-xs font-medium border-b-2 transition-colors ${detailTab === t.value ? "border-black text-black" : "border-transparent text-muted-foreground hover:text-black"}`}>
              {t.icon}{t.label}
            </button>
          ))}
        </div>

        {detailTab === "details" && (
          <div className="grid grid-cols-2 gap-4">
            <div className="border rounded-lg p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Asset Information</h3>
              {[["Asset Tag", a.asset_tag], ["Category", a.category], ["Make / Model", `${a.make || ""} ${a.model || ""}`], ["Serial Number", a.serial_number], ["Location", a.location_description], ["Branch", a.branch_name || "N/A"]].map(([l, v]) => (
                <div key={l as string} className="flex justify-between text-xs"><span className="text-muted-foreground">{l}</span><span className="font-medium">{v || "--"}</span></div>
              ))}
            </div>
            <div className="border rounded-lg p-4 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Financial</h3>
              {[
                ["Purchase Date", a.purchase_date ? new Date(a.purchase_date).toLocaleDateString() : "--"],
                ["Purchase Value", fmtCurrency(a.purchase_value)],
                ["Current Book Value", fmtCurrency(a.current_book_value)],
                ["Depreciation Method", a.depreciation_method],
                ["Depreciation Rate", `${parseFloat(a.depreciation_rate)}%`],
                ["Useful Life", `${a.useful_life_years} years`],
                ["Warranty Expiry", a.warranty_expiry ? new Date(a.warranty_expiry).toLocaleDateString() : "--"],
              ].map(([l, v]) => (
                <div key={l as string} className="flex justify-between text-xs"><span className="text-muted-foreground">{l}</span><span className="font-medium">{v || "--"}</span></div>
              ))}
            </div>
          </div>
        )}

        {detailTab === "amc" && (
          <div className="space-y-3">
            <div className="flex justify-end">
              {!showAmcForm && <Button size="sm" onClick={() => setShowAmcForm(true)}><Plus className="h-3.5 w-3.5 mr-1" />Add AMC</Button>}
            </div>
            {showAmcForm && (
              <div className="border rounded-lg p-4 bg-gray-50 space-y-3">
                <h3 className="text-sm font-semibold">New AMC Contract</h3>
                <div className="grid grid-cols-3 gap-3">
                  <div><Label className="text-xs">AMC Number</Label><Input className="h-8 text-xs" value={amcForm.amcNumber} onChange={e => setAmcForm(f => ({ ...f, amcNumber: e.target.value }))} /></div>
                  <div><Label className="text-xs">Start Date</Label><Input type="date" className="h-8 text-xs" value={amcForm.startDate} onChange={e => setAmcForm(f => ({ ...f, startDate: e.target.value }))} /></div>
                  <div><Label className="text-xs">End Date</Label><Input type="date" className="h-8 text-xs" value={amcForm.endDate} onChange={e => setAmcForm(f => ({ ...f, endDate: e.target.value }))} /></div>
                  <div><Label className="text-xs">Value</Label><Input type="number" className="h-8 text-xs" value={amcForm.amcValue} onChange={e => setAmcForm(f => ({ ...f, amcValue: e.target.value }))} /></div>
                  <div>
                    <Label className="text-xs">Coverage</Label>
                    <Select value={amcForm.coverage} onValueChange={v => setAmcForm(f => ({ ...f, coverage: v }))}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="comprehensive">Comprehensive</SelectItem>
                        <SelectItem value="non_comprehensive">Non-Comprehensive</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex gap-2"><Button size="sm" onClick={createAmc}>Save AMC</Button><Button size="sm" variant="outline" onClick={() => setShowAmcForm(false)}>Cancel</Button></div>
              </div>
            )}
            {(a.amcs || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No AMC contracts</div>
            ) : (
              <div className="space-y-2">
                {(a.amcs || []).map((am: any) => {
                  const daysLeft = am.end_date ? Math.ceil((new Date(am.end_date).getTime() - Date.now()) / 86400000) : 0;
                  const expiring = daysLeft <= 60 && daysLeft > 0;
                  const expired = daysLeft <= 0;
                  return (
                    <div key={am.id} className={`border rounded-lg p-3 ${expired ? "bg-red-50 border-red-200" : expiring ? "bg-amber-50 border-amber-200" : ""}`}>
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <span className="text-sm font-semibold">{am.amc_number || "N/A"}</span>
                          <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${am.status === "active" ? "bg-green-100 text-green-700" : am.status === "expired" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{am.status}</span>
                          <span className={`text-[10px] ${expired ? "text-red-600 font-semibold" : expiring ? "text-amber-600 font-semibold" : "text-muted-foreground"}`}>
                            {expired ? `Expired ${Math.abs(daysLeft)}d ago` : `${daysLeft}d remaining`}
                          </span>
                        </div>
                        <span className="text-sm font-medium">{fmtCurrency(am.amc_value)}</span>
                      </div>
                      <div className="flex gap-4 mt-1 text-xs text-muted-foreground">
                        <span>{am.coverage?.replace(/_/g, " ")}</span>
                        <span>{new Date(am.start_date).toLocaleDateString()} - {new Date(am.end_date).toLocaleDateString()}</span>
                        {am.vendor_name && <span>Vendor: {am.vendor_name}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {detailTab === "maintenance" && (
          <div className="space-y-3">
            {(a.maintenance || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No maintenance records</div>
            ) : (
              <div className="space-y-2">
                {(a.maintenance || []).map((m: any) => (
                  <div key={m.id} className="border rounded-lg p-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${maintTypeColor[m.maintenance_type] || ""}`}>{m.maintenance_type}</span>
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${maintStatusColor[m.status] || ""}`}>{m.status.replace(/_/g, " ")}</span>
                        <span className="text-xs">{m.description}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {m.cost > 0 && <span className="text-xs font-medium">{fmtCurrency(m.cost)}</span>}
                        {m.status === "open" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateTicketStatus(m.id, "in_progress")}>Start</Button>}
                        {m.status === "in_progress" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateTicketStatus(m.id, "resolved")}>Resolve</Button>}
                      </div>
                    </div>
                    <div className="flex gap-4 mt-1 text-[10px] text-muted-foreground">
                      <span>Reported: {new Date(m.reported_at).toLocaleDateString()}</span>
                      {m.assigned_to_name && <span>Assigned: {m.assigned_to_name}</span>}
                      {m.resolved_at && <span>Resolved: {new Date(m.resolved_at).toLocaleDateString()}</span>}
                      {m.resolution_notes && <span>Notes: {m.resolution_notes}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {detailTab === "depreciation" && (
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button size="sm" onClick={() => generateDepreciation(a.id)}><Activity className="h-3.5 w-3.5 mr-1" />Generate Schedule</Button>
            </div>
            {(a.depreciation || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No depreciation schedule. Click "Generate Schedule" to create one.</div>
            ) : (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Financial Year</th>
                      <th className="text-right px-3 py-2 font-medium">Opening Value</th>
                      <th className="text-right px-3 py-2 font-medium">Depreciation</th>
                      <th className="text-right px-3 py-2 font-medium">Closing Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {(a.depreciation || []).map((d: any) => (
                      <tr key={d.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 font-medium">{d.financial_year}</td>
                        <td className="px-3 py-2 text-right">{fmtCurrency(d.opening_value)}</td>
                        <td className="px-3 py-2 text-right text-red-600">{fmtCurrency(d.depreciation_amount)}</td>
                        <td className="px-3 py-2 text-right font-medium">{fmtCurrency(d.closing_value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (view === "maintenance") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Maintenance Board</h2>
        </div>
        <div className="grid grid-cols-3 gap-4">
          {[
            { title: "Open", items: board?.open || [], color: "border-red-300", bg: "bg-red-50" },
            { title: "In Progress", items: board?.inProgress || [], color: "border-amber-300", bg: "bg-amber-50" },
            { title: "Resolved (Recent)", items: board?.resolved || [], color: "border-green-300", bg: "bg-green-50" },
          ].map(col => (
            <div key={col.title} className={`border-2 ${col.color} rounded-lg`}>
              <div className={`${col.bg} px-3 py-2 border-b flex items-center justify-between`}>
                <span className="text-xs font-semibold">{col.title}</span>
                <span className="text-xs text-muted-foreground">{col.items.length}</span>
              </div>
              <div className="p-2 space-y-2 max-h-[500px] overflow-y-auto">
                {col.items.map((m: any) => (
                  <div key={m.id} className="border rounded p-2 bg-white text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">{m.asset_name}</span>
                      <span className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-medium ${maintTypeColor[m.maintenance_type] || ""}`}>{m.maintenance_type}</span>
                    </div>
                    <p className="text-muted-foreground text-[10px]">{m.description || "--"}</p>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-muted-foreground">{m.asset_tag}</span>
                      {m.status === "open" && <Button size="sm" variant="outline" className="h-5 text-[9px] px-1.5" onClick={() => updateTicketStatus(m.id, "in_progress")}>Start</Button>}
                      {m.status === "in_progress" && <Button size="sm" variant="outline" className="h-5 text-[9px] px-1.5" onClick={() => updateTicketStatus(m.id, "resolved")}>Resolve</Button>}
                    </div>
                  </div>
                ))}
                {col.items.length === 0 && <p className="text-center text-muted-foreground text-[10px] py-4">No items</p>}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Asset & Equipment Register</h2>
          <p className="text-xs text-muted-foreground">Track, maintain, and depreciate hospital assets and equipment</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setView("maintenance")}><Wrench className="h-3.5 w-3.5 mr-1" />Maintenance Board</Button>
          <Button size="sm" onClick={() => setView("create")}><Plus className="h-3.5 w-3.5 mr-1" />Register Asset</Button>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-4 gap-3">
          <StatCard label="Total Assets" value={stats.total} icon={<Monitor className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Under Repair" value={stats.underRepair} icon={<Wrench className="h-4 w-4 text-amber-500" />} variant={stats.underRepair > 0 ? "warning" : ""} />
          <StatCard label="Open Tickets" value={stats.openTickets} icon={<AlertTriangle className="h-4 w-4 text-red-500" />} variant={stats.openTickets > 0 ? "danger" : ""} />
          <StatCard label="Total Book Value" value={fmtCurrency(stats.totalBookValue || 0)} icon={<IndianRupee className="h-4 w-4 text-green-600" />} />
        </div>
      )}

      {amcDue && amcDue.length > 0 && (
        <div className="border border-amber-300 rounded-lg p-3 bg-amber-50">
          <div className="flex items-center gap-2 mb-2">
            <Bell className="h-4 w-4 text-amber-600" />
            <span className="text-xs font-semibold text-amber-800">AMC Renewal Due ({amcDue.length} contracts expiring within 60 days)</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {amcDue.slice(0, 6).map((am: any) => (
              <div key={am.id} className="flex items-center justify-between text-xs bg-white rounded px-2 py-1">
                <span>{am.asset_tag} - {am.asset_name}</span>
                <span className={`font-medium ${parseInt(am.days_until_expiry) <= 0 ? "text-red-600" : "text-amber-600"}`}>
                  {parseInt(am.days_until_expiry) <= 0 ? `Expired ${Math.abs(parseInt(am.days_until_expiry))}d ago` : `${am.days_until_expiry}d left`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <div className="flex-1 relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input placeholder="Search assets by name, tag, serial number..." className="pl-8 h-9 text-xs" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36 h-9 text-xs"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="under_repair">Under Repair</SelectItem>
            <SelectItem value="condemned">Condemned</SelectItem>
            <SelectItem value="disposed">Disposed</SelectItem>
          </SelectContent>
        </Select>
        <Select value={catFilter} onValueChange={setCatFilter}>
          <SelectTrigger className="w-40 h-9 text-xs"><SelectValue placeholder="Category" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Categories</SelectItem>
            {(categories || []).map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 sticky top-0">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Asset Tag</th>
                <th className="text-left px-3 py-2 font-medium">Name</th>
                <th className="text-left px-3 py-2 font-medium">Category</th>
                <th className="text-left px-3 py-2 font-medium">Make / Model</th>
                <th className="text-left px-3 py-2 font-medium">Location</th>
                <th className="text-right px-3 py-2 font-medium">Book Value</th>
                <th className="text-center px-3 py-2 font-medium">Status</th>
                <th className="text-center px-3 py-2 font-medium">AMC</th>
                <th className="text-center px-3 py-2 font-medium">Tickets</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(assets || []).map((a: any) => (
                <tr key={a.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => loadDetail(a.id)}>
                  <td className="px-3 py-2 font-mono font-medium">{a.asset_tag}</td>
                  <td className="px-3 py-2">{a.name}</td>
                  <td className="px-3 py-2">{a.category || "--"}</td>
                  <td className="px-3 py-2">{a.make} {a.model}</td>
                  <td className="px-3 py-2 text-muted-foreground">{a.location_description || "--"}</td>
                  <td className="px-3 py-2 text-right font-medium">{fmtCurrency(a.current_book_value)}</td>
                  <td className="px-3 py-2 text-center">
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${statusColor[a.status] || ""}`}>{a.status.replace(/_/g, " ")}</span>
                  </td>
                  <td className="px-3 py-2 text-center">
                    {a.active_amc_count > 0 ? <span className="inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-green-100 text-green-700">{a.active_amc_count}</span> : <span className="text-muted-foreground">--</span>}
                  </td>
                  <td className="px-3 py-2 text-center">
                    {a.open_tickets > 0 ? <span className="inline-block px-2 py-0.5 rounded text-[10px] font-medium bg-red-100 text-red-700">{a.open_tickets}</span> : <span className="text-muted-foreground">--</span>}
                  </td>
                  <td className="px-3 py-2" onClick={e => e.stopPropagation()}>
                    <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={() => printQr(a)}>
                      <QrCode className="h-3 w-3" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}



export default AssetsTab;
