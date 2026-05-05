import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { FileText, BarChart3, Plus, Search, AlertTriangle, ChevronRight, CheckCircle, ArrowLeft, X } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { API, useFetch, StatusBadge } from '../_shared';
function ProcurementTab() {
  const [view, setView] = useState<"contracts" | "rfq-list" | "rfq-create" | "rfq-detail" | "contract-create">("contracts");
  const [selectedRfq, setSelectedRfq] = useState<any>(null);
  const { data: contracts = [] } = useFetch<any[]>(["inv-rate-contracts"], "/inventory/rate-contracts");
  const { data: rfqs = [] } = useFetch<any[]>(["inv-quotations"], "/inventory/quotations");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: allVendors = [] } = useFetch<any[]>(["inv-vendors"], "/inventory/vendors");
  const { data: expiryAlerts = [] } = useFetch<any[]>(["inv-rc-expiry"], "/inventory/rate-contracts/expiry-alerts");
  const { data: rcReport = [] } = useFetch<any[]>(["inv-rc-report"], "/inventory/rate-contracts/report");
  const qc = useQueryClient();

  const [rcForm, setRcForm] = useState<any>({ vendorId: "", title: "", validFrom: "", validTo: "", termsConditions: "" });
  const [rcItems, setRcItems] = useState<any[]>([]);
  const [rcItemSearch, setRcItemSearch] = useState("");

  const [rfqForm, setRfqForm] = useState<any>({ title: "", submissionDeadline: "", remarks: "" });
  const [rfqItems, setRfqItems] = useState<any[]>([]);
  const [rfqVendors, setRfqVendors] = useState<number[]>([]);
  const [rfqItemSearch, setRfqItemSearch] = useState("");
  const [rfqStep, setRfqStep] = useState(1);

  const [rfqDetail, setRfqDetail] = useState<any>(null);
  const [responseEditing, setResponseEditing] = useState<number | null>(null);
  const [responseItems, setResponseItems] = useState<any[]>([]);

  const [showReport, setShowReport] = useState(false);

  const filteredRcItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(rcItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(rcItemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(rcItemSearch.toLowerCase())) &&
    !rcItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const filteredRfqItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(rfqItemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(rfqItemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(rfqItemSearch.toLowerCase())) &&
    !rfqItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const createContract = async () => {
    const missing: string[] = [];
    if (!rcForm.vendorId) missing.push("Vendor");
    if (!rcForm.validFrom) missing.push("Valid From");
    if (!rcForm.validTo) missing.push("Valid To");
    if (rcItems.length === 0) missing.push("at least one Item");
    if (missing.length > 0) { alert("Please provide: " + missing.join(", ")); return; }
    try {
      const payload = {
        vendorId: parseInt(rcForm.vendorId),
        title: rcForm.title || undefined,
        validFrom: rcForm.validFrom,
        validTo: rcForm.validTo,
        termsConditions: rcForm.termsConditions || undefined,
        items: rcItems.map((it: any) => ({
          itemId: Number(it.itemId),
          contractRate: String(it.contractRate ?? "0"),
          gstRate: String(it.gstRate ?? "18"),
          minOrderQty: it.minOrderQty != null ? Number(it.minOrderQty) : undefined,
          maxOrderQty: it.maxOrderQty != null ? Number(it.maxOrderQty) : undefined,
        })),
      };
      const r = await authFetch(`${API}/inventory/rate-contracts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.success) { alert(`Contract ${d.contractNumber} created`); qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] }); setView("contracts"); setRcForm({ vendorId: "", title: "", validFrom: "", validTo: "", termsConditions: "" }); setRcItems([]); }
      else alert(d.error || `Error creating contract (HTTP ${r.status})`);
    } catch (err: any) { alert("Error creating contract: " + (err?.message || "network error")); }
  };

  const activateContract = async (cn: string) => {
    await authFetch(`${API}/inventory/rate-contracts/${cn}/activate`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy: "admin" }) });
    qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] });
  };

  const terminateContract = async (cn: string) => {
    if (!confirm("Terminate this contract?")) return;
    await authFetch(`${API}/inventory/rate-contracts/${cn}/terminate`, { method: "PUT" });
    qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] });
  };

  const createRfq = async () => {
    if (!rfqForm.title || rfqItems.length === 0 || rfqVendors.length === 0) { alert("Complete all steps"); return; }
    try {
      const r = await authFetch(`${API}/inventory/quotations`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...rfqForm, items: rfqItems, invitedVendors: rfqVendors, createdBy: "admin" }) });
      const d = await r.json();
      if (d.success) { alert(`RFQ ${d.rfqNumber} created`); qc.invalidateQueries({ queryKey: ["inv-quotations"] }); setView("rfq-list"); setRfqStep(1); setRfqForm({ title: "", submissionDeadline: "", remarks: "" }); setRfqItems([]); setRfqVendors([]); }
      else alert(d.error);
    } catch { alert("Error creating RFQ"); }
  };

  const loadRfqDetail = async (id: number) => {
    try {
      const r = await authFetch(`${API}/inventory/quotations/${id}`);
      if (!r.ok) { alert("Failed to load RFQ details"); return; }
      const d = await r.json();
      setRfqDetail(d); setSelectedRfq(d); setView("rfq-detail");
    } catch { alert("Error loading RFQ details"); }
  };

  const sendRfq = async (id: number) => {
    await authFetch(`${API}/inventory/quotations/${id}/send`, { method: "PUT" });
    loadRfqDetail(id); qc.invalidateQueries({ queryKey: ["inv-quotations"] });
  };

  const closeRfq = async (id: number) => {
    await authFetch(`${API}/inventory/quotations/${id}/close`, { method: "PUT" });
    loadRfqDetail(id); qc.invalidateQueries({ queryKey: ["inv-quotations"] });
  };

  const submitResponse = async (respId: number) => {
    await authFetch(`${API}/inventory/quotation-responses/${respId}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: responseItems }) });
    setResponseEditing(null); if (rfqDetail) loadRfqDetail(rfqDetail.id);
  };

  const generateCs = async (id: number) => {
    const r = await authFetch(`${API}/inventory/quotations/${id}/generate-cs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ generatedBy: "admin" }) });
    const d = await r.json();
    if (d.success) loadRfqDetail(id); else alert(d.error || "Error generating CS");
  };

  const awardRfq = async (id: number, vendorId: number, convertTo: string) => {
    const r = await authFetch(`${API}/inventory/quotations/${id}/award`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vendorId, approvedBy: "admin", convertTo, validFrom: new Date().toISOString().split("T")[0], validTo: new Date(Date.now() + 365 * 86400000).toISOString().split("T")[0] }) });
    const d = await r.json();
    if (d.success) { alert(`Awarded! Converted to ${d.convertedTo}: ${d.contractNumber || d.poNumber}`); loadRfqDetail(id); qc.invalidateQueries({ queryKey: ["inv-rate-contracts"] }); qc.invalidateQueries({ queryKey: ["inv-quotations"] }); }
    else alert(d.error);
  };

  const StatusBadge = ({ status }: { status: string }) => {
    const colors: Record<string, string> = { active: "bg-green-100 text-green-800", draft: "bg-gray-100 text-gray-700", expired: "bg-red-100 text-red-700", terminated: "bg-red-100 text-red-700", sent: "bg-blue-100 text-blue-700", closed: "bg-amber-100 text-amber-700", awarded: "bg-green-100 text-green-800", pending: "bg-gray-100 text-gray-600", submitted: "bg-blue-100 text-blue-700", shortlisted: "bg-green-100 text-green-700", rejected: "bg-red-100 text-red-700" };
    return <span className={`px-2 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide ${colors[status] || "bg-gray-100 text-gray-700"}`}>{status}</span>;
  };

  const daysUntilExpiry = (d: string) => { const diff = Math.ceil((new Date(d).getTime() - Date.now()) / 86400000); return diff; };

  if (view === "contract-create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setView("contracts")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Rate Contract</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label className="text-xs">Vendor *</Label>
              <Select value={rcForm.vendorId} onValueChange={v => setRcForm({ ...rcForm, vendorId: v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                <SelectContent>{allVendors.map((v: any) => <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Title</Label><Input value={rcForm.title} onChange={e => setRcForm({ ...rcForm, title: e.target.value })} placeholder="e.g. Annual Supply 2026-27" className="mt-1" /></div>
            <div><Label className="text-xs">Valid From *</Label><Input type="date" value={rcForm.validFrom} onChange={e => setRcForm({ ...rcForm, validFrom: e.target.value })} className="mt-1" /></div>
            <div><Label className="text-xs">Valid To *</Label><Input type="date" value={rcForm.validTo} onChange={e => setRcForm({ ...rcForm, validTo: e.target.value })} className="mt-1" /></div>
          </div>
          <div>
            <Label className="text-xs">Terms & Conditions</Label>
            <Textarea value={rcForm.termsConditions} onChange={e => setRcForm({ ...rcForm, termsConditions: e.target.value })} rows={2} className="mt-1" />
          </div>
          <div className="border-t pt-4">
            <h4 className="text-sm font-semibold mb-3">Contract Items ({rcItems.length})</h4>
            <div className="relative mb-3">
              <div className="flex gap-2 items-center">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <Input value={rcItemSearch} onChange={e => setRcItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
                </div>
                <BarcodeScanner onScan={(code) => {
                  const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                  if (match) { setRcItems([...rcItems, { itemId: match.id, itemName: match.name, contractRate: match.unitCost || "0", gstRate: match.gstRate || "18" }]); }
                  else setRcItemSearch(code);
                }} buttonSize="sm" buttonVariant="outline" label="Scan" />
              </div>
              {rcItemSearch && filteredRcItems.length > 0 && (
                <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                  {filteredRcItems.map((it: any) => (
                    <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setRcItems([...rcItems, { itemId: it.id, itemName: it.name, contractRate: it.unitCost || "0", gstRate: it.gstRate || "18" }]); setRcItemSearch(""); }}>
                      <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                      <span className="flex-1">{it.name}</span>
                      <span className="text-muted-foreground">Rs {it.unitCost || "0"}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {rcItems.length > 0 && (
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                    <th className="p-2.5">Item</th><th className="p-2.5 text-right">Rate</th><th className="p-2.5 text-right">GST %</th><th className="p-2.5 text-right">Max Qty/Order</th><th className="p-2.5 w-8"></th>
                  </tr></thead>
                  <tbody>
                    {rcItems.map((it, idx) => (
                      <tr key={idx} className="border-b last:border-0">
                        <td className="p-2.5 text-xs">{it.itemName}</td>
                        <td className="p-2.5"><Input type="number" value={it.contractRate} onChange={e => { const u = [...rcItems]; u[idx].contractRate = e.target.value; setRcItems(u); }} className="h-7 w-24 text-xs text-right ml-auto" /></td>
                        <td className="p-2.5"><Input type="number" value={it.gstRate} onChange={e => { const u = [...rcItems]; u[idx].gstRate = e.target.value; setRcItems(u); }} className="h-7 w-16 text-xs text-right ml-auto" /></td>
                        <td className="p-2.5"><Input type="number" value={it.maxOrderQty || ""} onChange={e => { const u = [...rcItems]; u[idx].maxOrderQty = parseInt(e.target.value) || undefined; setRcItems(u); }} className="h-7 w-20 text-xs text-right ml-auto" placeholder="No limit" /></td>
                        <td className="p-2.5"><button onClick={() => setRcItems(rcItems.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600"><X className="h-3.5 w-3.5" /></button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <div className="flex justify-end items-center gap-3 pt-2">
            {(() => {
              const miss: string[] = [];
              if (!rcForm.vendorId) miss.push("Vendor");
              if (!rcForm.validFrom) miss.push("Valid From");
              if (!rcForm.validTo) miss.push("Valid To");
              if (rcItems.length === 0) miss.push("Items");
              return miss.length > 0 ? <span className="text-xs text-amber-600">Missing: {miss.join(", ")}</span> : null;
            })()}
            <Button variant="outline" onClick={() => setView("contracts")}>Cancel</Button>
            <Button onClick={createContract}>Create Contract</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "rfq-create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => { setView("rfq-list"); setRfqStep(1); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New RFQ / Quotation Request</h2>
        </div>
        <div className="flex items-center gap-1 mb-4">
          {["Items", "Vendors", "Review & Send"].map((s, i) => (
            <div key={i} className="flex items-center gap-1">
              <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium ${rfqStep === i + 1 ? "bg-primary text-primary-foreground" : rfqStep > i + 1 ? "bg-green-100 text-green-700" : "bg-muted text-muted-foreground"}`}>
                <span className="w-4 h-4 rounded-full bg-white/20 flex items-center justify-center text-[10px]">{rfqStep > i + 1 ? <CheckCircle className="h-3 w-3" /> : i + 1}</span>
                {s}
              </div>
              {i < 2 && <ChevronRight className="h-3 w-3 text-muted-foreground" />}
            </div>
          ))}
        </div>

        {rfqStep === 1 && (
          <div className="border rounded-lg p-4 space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="col-span-2"><Label className="text-xs">RFQ Title *</Label><Input value={rfqForm.title} onChange={e => setRfqForm({ ...rfqForm, title: e.target.value })} placeholder="e.g. Annual Supply of Lab Reagents" className="mt-1" /></div>
              <div><Label className="text-xs">Submission Deadline</Label><Input type="date" value={rfqForm.submissionDeadline} onChange={e => setRfqForm({ ...rfqForm, submissionDeadline: e.target.value })} className="mt-1" /></div>
              <div><Label className="text-xs">Remarks</Label><Input value={rfqForm.remarks} onChange={e => setRfqForm({ ...rfqForm, remarks: e.target.value })} className="mt-1" /></div>
            </div>
            <div>
              <h4 className="text-sm font-semibold mb-3">Items ({rfqItems.length})</h4>
              <div className="relative mb-3">
                <div className="flex gap-2 items-center">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input value={rfqItemSearch} onChange={e => setRfqItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
                  </div>
                  <BarcodeScanner onScan={(code) => {
                    const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                    if (match) { setRfqItems([...rfqItems, { itemId: match.id, itemName: match.name, quantity: 100, unitOfMeasure: match.unitOfMeasure || "Nos" }]); }
                    else setRfqItemSearch(code);
                  }} buttonSize="sm" buttonVariant="outline" label="Scan" />
                </div>
                {rfqItemSearch && filteredRfqItems.length > 0 && (
                  <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {filteredRfqItems.map((it: any) => (
                      <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setRfqItems([...rfqItems, { itemId: it.id, itemName: it.name, quantity: 100, unitOfMeasure: it.unitOfMeasure || "Nos" }]); setRfqItemSearch(""); }}>
                        <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                        <span className="flex-1">{it.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {rfqItems.length > 0 && (
                <div className="border rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                      <th className="p-2.5">Item</th><th className="p-2.5 text-right">Quantity</th><th className="p-2.5">UoM</th><th className="p-2.5 w-8"></th>
                    </tr></thead>
                    <tbody>{rfqItems.map((it, idx) => (
                      <tr key={idx} className="border-b last:border-0">
                        <td className="p-2.5 text-xs">{it.itemName}</td>
                        <td className="p-2.5"><Input type="number" value={it.quantity} onChange={e => { const u = [...rfqItems]; u[idx].quantity = parseInt(e.target.value) || 0; setRfqItems(u); }} className="h-7 w-24 text-xs text-right ml-auto" /></td>
                        <td className="p-2.5 text-xs">{it.unitOfMeasure}</td>
                        <td className="p-2.5"><button onClick={() => setRfqItems(rfqItems.filter((_, i) => i !== idx))} className="text-red-400 hover:text-red-600"><X className="h-3.5 w-3.5" /></button></td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="flex justify-end"><Button onClick={() => setRfqStep(2)} disabled={rfqItems.length === 0 || !rfqForm.title}>Next: Select Vendors</Button></div>
          </div>
        )}

        {rfqStep === 2 && (
          <div className="border rounded-lg p-4 space-y-4">
            <h4 className="text-sm font-semibold">Invite Vendors ({rfqVendors.length} selected)</h4>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {allVendors.map((v: any) => (
                <label key={v.id} className={`flex items-start gap-3 p-3 border rounded-lg cursor-pointer transition-colors ${rfqVendors.includes(v.id) ? "border-primary bg-primary/5" : "hover:bg-muted/30"}`}>
                  <input type="checkbox" checked={rfqVendors.includes(v.id)} onChange={e => { if (e.target.checked) setRfqVendors([...rfqVendors, v.id]); else setRfqVendors(rfqVendors.filter(id => id !== v.id)); }} className="mt-0.5" />
                  <div>
                    <p className="text-sm font-medium">{v.name}</p>
                    <p className="text-[10px] text-muted-foreground">{v.contactPerson} -- {v.city}, {v.state}</p>
                    {v.gstin && <p className="text-[10px] font-mono text-muted-foreground">GSTIN: {v.gstin}</p>}
                  </div>
                </label>
              ))}
            </div>
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setRfqStep(1)}>Back</Button>
              <Button onClick={() => setRfqStep(3)} disabled={rfqVendors.length === 0}>Next: Review</Button>
            </div>
          </div>
        )}

        {rfqStep === 3 && (
          <div className="border rounded-lg p-4 space-y-4">
            <h4 className="text-sm font-semibold">Review & Create RFQ</h4>
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div><span className="text-xs text-muted-foreground">Title:</span> <span className="font-medium">{rfqForm.title}</span></div>
              <div><span className="text-xs text-muted-foreground">Deadline:</span> <span className="font-medium">{rfqForm.submissionDeadline || "Not set"}</span></div>
              <div><span className="text-xs text-muted-foreground">Items:</span> <span className="font-medium">{rfqItems.length}</span></div>
              <div><span className="text-xs text-muted-foreground">Vendors Invited:</span> <span className="font-medium">{rfqVendors.length}</span></div>
            </div>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b"><th className="p-2.5">Item</th><th className="p-2.5 text-right">Qty</th><th className="p-2.5">UoM</th></tr></thead>
                <tbody>{rfqItems.map((it, idx) => (<tr key={idx} className="border-b last:border-0"><td className="p-2.5 text-xs">{it.itemName}</td><td className="p-2.5 text-xs text-right">{it.quantity}</td><td className="p-2.5 text-xs">{it.unitOfMeasure}</td></tr>))}</tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">Vendors: {rfqVendors.map(id => allVendors.find((v: any) => v.id === id)?.name).filter(Boolean).join(", ")}</p>
            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setRfqStep(2)}>Back</Button>
              <Button onClick={createRfq}>Create RFQ</Button>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (view === "rfq-detail" && rfqDetail) {
    const rfqItemsList = typeof rfqDetail.items === "string" ? JSON.parse(rfqDetail.items) : rfqDetail.items;
    const cs = rfqDetail.comparativeStatement;
    const csItems = cs ? (typeof cs.cs_data === "string" ? JSON.parse(cs.cs_data) : cs.cs_data)?.items || [] : [];

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => setView("rfq-list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <h2 className="text-lg font-semibold">{rfqDetail.rfq_number}</h2>
              <p className="text-xs text-muted-foreground">{rfqDetail.title}</p>
            </div>
            <StatusBadge status={rfqDetail.status} />
          </div>
          <div className="flex gap-2">
            {rfqDetail.status === "draft" && <Button size="sm" variant="outline" onClick={() => sendRfq(rfqDetail.id)}>Send to Vendors</Button>}
            {(rfqDetail.status === "sent" || rfqDetail.status === "draft") && <Button size="sm" variant="outline" onClick={() => closeRfq(rfqDetail.id)}>Close Submissions</Button>}
            {(rfqDetail.responses || []).some((r: any) => r.status === "submitted") && !cs && (
              <Button size="sm" onClick={() => generateCs(rfqDetail.id)}>Generate Comparative Statement</Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Items</p><p className="text-xl font-bold">{rfqItemsList.length}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Vendors Invited</p><p className="text-xl font-bold">{(rfqDetail.responses || []).length}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Responses</p><p className="text-xl font-bold">{(rfqDetail.responses || []).filter((r: any) => r.status === "submitted").length}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Deadline</p><p className="text-sm font-bold">{rfqDetail.submission_deadline || "Not set"}</p></div>
        </div>

        <div>
          <h3 className="text-sm font-semibold mb-2">Vendor Responses</h3>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Vendor</th><th className="p-2.5">Status</th><th className="p-2.5 text-right">Total Amount</th><th className="p-2.5">Submitted</th><th className="p-2.5 text-right">Actions</th>
              </tr></thead>
              <tbody>
                {(rfqDetail.responses || []).map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="p-2.5 text-xs font-medium">{r.vendor_name}</td>
                    <td className="p-2.5"><StatusBadge status={r.status} /></td>
                    <td className="p-2.5 text-xs text-right font-mono">{r.status === "submitted" ? `Rs ${parseFloat(r.total_amount || 0).toFixed(2)}` : "--"}</td>
                    <td className="p-2.5 text-xs text-muted-foreground">{r.submitted_at ? new Date(r.submitted_at).toLocaleDateString() : "--"}</td>
                    <td className="p-2.5 text-right">
                      {r.status === "pending" && (
                        <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => {
                          setResponseEditing(r.id);
                          setResponseItems(rfqItemsList.map((it: any) => ({ itemId: it.itemId, quotedRate: "", remarks: "" })));
                        }}>Enter Quote</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {responseEditing && (
          <Dialog open={!!responseEditing} onOpenChange={() => setResponseEditing(null)}>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Enter Vendor Quote</DialogTitle></DialogHeader>
              <div className="space-y-3">
                {responseItems.map((ri, idx) => {
                  const item = rfqItemsList.find((it: any) => it.itemId === ri.itemId);
                  return (
                    <div key={idx} className="flex items-center gap-3">
                      <span className="text-xs flex-1">{item?.itemName || `Item #${ri.itemId}`}</span>
                      <Input type="number" value={ri.quotedRate} onChange={e => { const u = [...responseItems]; u[idx].quotedRate = e.target.value; setResponseItems(u); }} placeholder="Rate" className="h-7 w-28 text-xs" />
                    </div>
                  );
                })}
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" onClick={() => setResponseEditing(null)}>Cancel</Button>
                  <Button size="sm" onClick={() => submitResponse(responseEditing)} disabled={responseItems.some(r => !r.quotedRate)}>Submit Quote</Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        )}

        {cs && csItems.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold">Comparative Statement</h3>
              {cs.l1_vendor_id && rfqDetail.status !== "awarded" && (
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => awardRfq(rfqDetail.id, cs.l1_vendor_id, "rate_contract")}>Award as Rate Contract</Button>
                  <Button size="sm" variant="outline" onClick={() => awardRfq(rfqDetail.id, cs.l1_vendor_id, "po")}>Award as PO</Button>
                </div>
              )}
            </div>
            <div className="border rounded-lg overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                    <th className="p-2.5 sticky left-0 bg-muted/50">Item</th>
                    <th className="p-2.5 text-right">Qty</th>
                    {(() => {
                      const vendorNames = new Set<string>();
                      csItems.forEach((ci: any) => ci.vendorQuotes?.forEach((vq: any) => vendorNames.add(vq.vendorName)));
                      return Array.from(vendorNames).map(name => <th key={name} className="p-2.5 text-right">{name}</th>);
                    })()}
                  </tr>
                </thead>
                <tbody>
                  {csItems.map((ci: any, idx: number) => {
                    const vendorNames: string[] = [];
                    const allVendorNames = new Set<string>();
                    csItems.forEach((c: any) => c.vendorQuotes?.forEach((vq: any) => allVendorNames.add(vq.vendorName)));
                    return (
                      <tr key={idx} className="border-b last:border-0">
                        <td className="p-2.5 text-xs font-medium sticky left-0 bg-white">{ci.itemName}</td>
                        <td className="p-2.5 text-xs text-right">{ci.quantity}</td>
                        {Array.from(allVendorNames).map(name => {
                          const vq = ci.vendorQuotes?.find((v: any) => v.vendorName === name);
                          if (!vq) return <td key={name} className="p-2.5 text-xs text-right text-muted-foreground">--</td>;
                          const bg = vq.rank === 1 ? "bg-green-50 text-green-800 font-bold" : vq.rank === 2 ? "bg-yellow-50 text-yellow-800" : "bg-red-50 text-red-700";
                          return <td key={name} className={`p-2.5 text-xs text-right ${bg}`}>Rs {vq.quotedRate?.toFixed(2)} <span className="text-[9px] opacity-70">({vq.rankLabel})</span></td>;
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {cs.l1_vendor_id && (
              <p className="text-xs text-green-700 mt-2 font-medium">Overall L1 Vendor: {(rfqDetail.responses || []).find((r: any) => r.vendor_id === cs.l1_vendor_id)?.vendor_name || `Vendor #${cs.l1_vendor_id}`}</p>
            )}
          </div>
        )}
      </div>
    );
  }

  if (view === "rfq-list") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => setView("contracts")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <h2 className="text-lg font-semibold">RFQ / Tender Management</h2>
          </div>
          <Button size="sm" onClick={() => setView("rfq-create")}><Plus className="h-4 w-4 mr-1" />New RFQ</Button>
        </div>
        {rfqs.length === 0 ? (
          <div className="border rounded-lg p-12 text-center text-muted-foreground text-sm">No RFQs created yet</div>
        ) : (
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">RFQ #</th><th className="p-2.5">Title</th><th className="p-2.5">Status</th>
                <th className="p-2.5 text-right">Items</th><th className="p-2.5 text-right">Responses</th><th className="p-2.5">Deadline</th><th className="p-2.5">Created</th>
              </tr></thead>
              <tbody>
                {rfqs.map((q: any) => (
                  <tr key={q.id} className="border-b last:border-0 hover:bg-muted/20 cursor-pointer" onClick={() => loadRfqDetail(q.id)}>
                    <td className="p-2.5 text-xs font-mono font-medium text-primary">{q.rfq_number}</td>
                    <td className="p-2.5 text-xs">{q.title}</td>
                    <td className="p-2.5"><StatusBadge status={q.status} /></td>
                    <td className="p-2.5 text-xs text-right">{(typeof q.items === "string" ? JSON.parse(q.items) : q.items || []).length}</td>
                    <td className="p-2.5 text-xs text-right">{q.submitted_count || 0}/{q.response_count || 0}</td>
                    <td className="p-2.5 text-xs">{q.submission_deadline || "--"}</td>
                    <td className="p-2.5 text-xs text-muted-foreground">{new Date(q.created_at).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Rate Contracts & Procurement</h2>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowReport(!showReport)}><BarChart3 className="h-3.5 w-3.5 mr-1" />Rate Report</Button>
          <Button variant="outline" size="sm" onClick={() => setView("rfq-list")}><FileText className="h-3.5 w-3.5 mr-1" />RFQ / Tenders</Button>
          <Button size="sm" onClick={() => setView("contract-create")}><Plus className="h-4 w-4 mr-1" />New Contract</Button>
        </div>
      </div>

      {expiryAlerts.length > 0 && (
        <div className="border border-amber-300 bg-amber-50 rounded-lg p-3">
          <div className="flex items-center gap-2 mb-2"><AlertTriangle className="h-4 w-4 text-amber-600" /><span className="text-sm font-semibold text-amber-800">Expiry Alerts</span></div>
          <div className="space-y-1">
            {expiryAlerts.map((a: any, i: number) => (
              <p key={i} className="text-xs text-amber-700">{a.contract_number}: {a.vendor_name} -- expires in {a.days_to_expiry} days ({a.valid_to})</p>
            ))}
          </div>
        </div>
      )}

      {showReport && (
        <div className="border rounded-lg p-4">
          <h3 className="text-sm font-semibold mb-3">Item-wise Contracted Rates</h3>
          {rcReport.length === 0 ? <p className="text-sm text-muted-foreground">No active/draft contracts</p> : (
            <div className="overflow-x-auto max-h-[400px]">
              <table className="w-full text-sm">
                <thead className="sticky top-0"><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2">Item</th><th className="p-2">Code</th><th className="p-2">Vendor</th><th className="p-2">Contract #</th>
                  <th className="p-2 text-right">Rate</th><th className="p-2 text-right">GST %</th><th className="p-2">Status</th><th className="p-2">Valid Until</th><th className="p-2">Days Left</th>
                </tr></thead>
                <tbody>
                  {rcReport.map((r: any, i: number) => (
                    <tr key={i} className="border-b last:border-0">
                      <td className="p-2 text-xs">{r.item_name}</td>
                      <td className="p-2 text-xs font-mono text-muted-foreground">{r.item_code}</td>
                      <td className="p-2 text-xs">{r.vendor_name}</td>
                      <td className="p-2 text-xs font-mono">{r.contract_number}</td>
                      <td className="p-2 text-xs text-right font-medium">Rs {parseFloat(r.contract_rate).toFixed(2)}</td>
                      <td className="p-2 text-xs text-right">{r.gst_rate}%</td>
                      <td className="p-2"><StatusBadge status={r.status} /></td>
                      <td className="p-2 text-xs">{r.valid_to}</td>
                      <td className="p-2 text-xs"><span className={parseInt(r.days_remaining) <= 30 ? "text-red-600 font-medium" : parseInt(r.days_remaining) <= 90 ? "text-amber-600" : "text-green-600"}>{r.days_remaining}d</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="border rounded-lg p-3">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Total Contracts</p>
          <p className="text-2xl font-bold mt-1">{contracts.length}</p>
        </div>
        <div className="border rounded-lg p-3">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Active</p>
          <p className="text-2xl font-bold text-green-700 mt-1">{contracts.filter((c: any) => c.status === "active").length}</p>
        </div>
        <div className="border rounded-lg p-3">
          <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Expiring Soon</p>
          <p className="text-2xl font-bold text-amber-600 mt-1">{expiryAlerts.length}</p>
        </div>
      </div>

      {contracts.length === 0 ? (
        <div className="border rounded-lg p-12 text-center text-muted-foreground text-sm">No rate contracts yet</div>
      ) : (
        <div className="space-y-3">
          {contracts.map((c: any) => {
            const days = daysUntilExpiry(c.validTo);
            const isExpired = days < 0;
            return (
              <div key={c.contractNumber} className={`border rounded-lg p-4 ${isExpired ? "border-red-200 bg-red-50/30" : days <= 30 ? "border-amber-200 bg-amber-50/30" : ""}`}>
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold">{c.contractNumber}</span>
                      <StatusBadge status={isExpired && c.status === "active" ? "expired" : c.status} />
                      {days > 0 && days <= 30 && <span className="text-[10px] px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded font-medium">{days}d left</span>}
                      {isExpired && <span className="text-[10px] px-1.5 py-0.5 bg-red-100 text-red-700 rounded font-medium">Expired</span>}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">{c.vendorName}{c.title ? ` -- ${c.title}` : ""}</p>
                    <p className="text-[10px] text-muted-foreground">{c.validFrom} to {c.validTo} -- {c.items.length} item{c.items.length !== 1 ? "s" : ""}</p>
                  </div>
                  <div className="flex gap-1">
                    {c.status === "draft" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => activateContract(c.contractNumber)}>Activate</Button>}
                    {c.status === "active" && <Button size="sm" variant="outline" className="h-7 text-xs text-red-600 hover:text-red-700" onClick={() => terminateContract(c.contractNumber)}>Terminate</Button>}
                  </div>
                </div>
                <div className="mt-3 border-t pt-2">
                  <table className="w-full text-xs">
                    <thead><tr className="text-muted-foreground">
                      <th className="text-left py-1 font-medium">Item</th><th className="text-left py-1 font-medium">Code</th>
                      <th className="text-right py-1 font-medium">Rate</th><th className="text-right py-1 font-medium">GST</th><th className="text-right py-1 font-medium">Max Qty</th>
                    </tr></thead>
                    <tbody>
                      {c.items.map((it: any) => (
                        <tr key={it.id}>
                          <td className="py-1">{it.itemName}</td>
                          <td className="py-1 font-mono text-muted-foreground">{it.itemCode}</td>
                          <td className="py-1 text-right font-medium">Rs {parseFloat(it.contractRate).toFixed(2)}</td>
                          <td className="py-1 text-right">{it.gstRate}%</td>
                          <td className="py-1 text-right">{it.maxOrderQty || "--"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}



export default ProcurementTab;
