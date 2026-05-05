import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { Box, Truck, FileText, ReceiptText, BookOpen, Plus, TrendingDown, IndianRupee, ChevronRight, ArrowLeft, X, Handshake } from 'lucide-react';

import { API, useFetch, fmtCurrency, StatCard } from '../_shared';
function ConsignmentTab() {
  const qc = useQueryClient();
  const [view, setView] = useState<"list" | "create" | "detail" | "receipt" | "consume" | "invoice" | "balance">("list");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [detailTab, setDetailTab] = useState<"items" | "receipts" | "consumption" | "invoices">("items");
  const [statusFilter, setStatusFilter] = useState("all");

  const [agrForm, setAgrForm] = useState({ vendorId: "", startDate: "", endDate: "", billingCycle: "monthly", termsAndConditions: "" });
  const [itemForm, setItemForm] = useState({ itemId: "", agreedRate: "", gstRate: "18", maxConsignmentQty: "" });
  const [receiptItems, setReceiptItems] = useState<{ itemId: number; itemName: string; batchNo: string; expiryDate: string; qty: string }[]>([]);
  const [receiptRemarks, setReceiptRemarks] = useState("");
  const [consumeItems, setConsumeItems] = useState<{ itemId: number; itemName: string; qty: string; available: number }[]>([]);
  const [consumeForm, setConsumeForm] = useState({ patientName: "", patientId: "", consumedBy: "admin", remarks: "" });
  const [invoiceForm, setInvoiceForm] = useState({ periodFrom: "", periodTo: "" });

  const { data: stats } = useFetch<any>(["consignment-stats"], "/inventory/consignment/agreements/stats");
  const { data: agreements, refetch } = useFetch<any[]>(["consignment-agreements", statusFilter], `/inventory/consignment/agreements?status=${statusFilter}`);
  const { data: vendors } = useFetch<any[]>(["vendors-list"], "/inventory/vendors?limit=999");
  const { data: items } = useFetch<any[]>(["items-list"], "/inventory/items?limit=999");
  const { data: stockBalance, refetch: refetchBalance } = useFetch<any[]>(["consignment-balance"], "/inventory/consignment/stock-balance");

  const loadDetail = async (id: number) => {
    const r = await authFetch(`${API}/inventory/consignment/agreements/${id}`);
    if (r.ok) { const d = await r.json(); setDetail(d); setSelectedId(id); setView("detail"); setDetailTab("items"); }
  };

  const createAgreement = async () => {
    const r = await authFetch(`${API}/inventory/consignment/agreements`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        vendorId: parseInt(agrForm.vendorId),
        startDate: agrForm.startDate,
        endDate: agrForm.endDate,
        billingCycle: agrForm.billingCycle,
        termsAndConditions: agrForm.termsAndConditions || undefined,
      }),
    });
    if (!r.ok) { alert("Error creating agreement"); return; }
    const d = await r.json();
    alert(`Agreement created: ${d.agreement.agreement_number}`);
    refetch(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
    setView("list");
    setAgrForm({ vendorId: "", startDate: "", endDate: "", billingCycle: "monthly", termsAndConditions: "" });
  };

  const addItemToAgreement = async () => {
    if (!selectedId || !itemForm.itemId) return;
    const r = await authFetch(`${API}/inventory/consignment/items`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agreementId: selectedId,
        items: [{ itemId: parseInt(itemForm.itemId), agreedRate: parseFloat(itemForm.agreedRate) || 0, gstRate: parseFloat(itemForm.gstRate) || 0, maxConsignmentQty: parseInt(itemForm.maxConsignmentQty) || 0 }],
      }),
    });
    if (!r.ok) { alert("Error"); return; }
    setItemForm({ itemId: "", agreedRate: "", gstRate: "18", maxConsignmentQty: "" });
    loadDetail(selectedId);
  };

  const removeItem = async (ciId: number) => {
    if (!confirm("Remove this item from the agreement?")) return;
    const r = await authFetch(`${API}/inventory/consignment/items/${ciId}`, { method: "DELETE" });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    if (selectedId) loadDetail(selectedId);
  };

  const startReceipt = () => {
    if (!detail) return;
    setReceiptItems((detail.items || []).map((i: any) => ({
      itemId: i.item_id, itemName: i.item_name, batchNo: "", expiryDate: "", qty: "",
    })));
    setReceiptRemarks("");
    setView("receipt");
  };

  const submitReceipt = async () => {
    if (!selectedId) return;
    const validItems = receiptItems.filter(i => parseInt(i.qty) > 0);
    if (validItems.length === 0) { alert("Enter quantities for at least one item"); return; }
    const r = await authFetch(`${API}/inventory/consignment/receipts`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agreementId: selectedId,
        items: validItems.map(i => ({ itemId: i.itemId, batchNo: i.batchNo || undefined, expiryDate: i.expiryDate || undefined, qty: parseInt(i.qty) })),
        remarks: receiptRemarks || undefined,
        receivedBy: "admin",
      }),
    });
    if (!r.ok) { alert("Error recording receipt"); return; }
    alert("Consignment receipt recorded");
    loadDetail(selectedId); refetch(); refetchBalance(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const startConsume = () => {
    if (!detail) return;
    setConsumeItems((detail.items || []).filter((i: any) => i.current_consignment_qty > 0).map((i: any) => ({
      itemId: i.item_id, itemName: i.item_name, qty: "", available: i.current_consignment_qty,
    })));
    setConsumeForm({ patientName: "", patientId: "", consumedBy: "admin", remarks: "" });
    setView("consume");
  };

  const submitConsumption = async () => {
    if (!selectedId) return;
    const validItems = consumeItems.filter(i => parseInt(i.qty) > 0);
    if (validItems.length === 0) { alert("Enter quantities for at least one item"); return; }
    for (const item of validItems) {
      if (parseInt(item.qty) > item.available) { alert(`Cannot consume more than available (${item.available}) for ${item.itemName}`); return; }
    }
    const r = await authFetch(`${API}/inventory/consignment/consumption`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agreementId: selectedId,
        items: validItems.map(i => ({ itemId: i.itemId, qty: parseInt(i.qty) })),
        patientName: consumeForm.patientName || undefined,
        patientId: consumeForm.patientId || undefined,
        consumedBy: consumeForm.consumedBy || "admin",
        remarks: consumeForm.remarks || undefined,
      }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    alert("Consumption recorded");
    loadDetail(selectedId); refetch(); refetchBalance(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const generateInvoice = async () => {
    if (!selectedId || !invoiceForm.periodFrom || !invoiceForm.periodTo) { alert("Select period"); return; }
    const r = await authFetch(`${API}/inventory/consignment/invoices/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agreementId: selectedId, periodFrom: invoiceForm.periodFrom, periodTo: invoiceForm.periodTo }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error"); return; }
    const d = await r.json();
    alert(`Invoice generated: ${d.invoice.invoice_number} | Total: ${fmtCurrency(d.invoice.grand_total)}`);
    setInvoiceForm({ periodFrom: "", periodTo: "" });
    loadDetail(selectedId); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const updateInvoiceStatus = async (invId: number, status: string) => {
    const r = await authFetch(`${API}/inventory/consignment/invoices/${invId}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (!r.ok) { alert("Error"); return; }
    if (selectedId) loadDetail(selectedId);
    qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const closeAgreement = async (id: number) => {
    if (!confirm("Close this agreement? No more receipts or consumption will be allowed.")) return;
    const r = await authFetch(`${API}/inventory/consignment/agreements/${id}`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "closed" }),
    });
    if (!r.ok) { alert("Error"); return; }
    loadDetail(id); refetch(); qc.invalidateQueries({ queryKey: ["consignment-stats"] });
  };

  const invoiceStatusColor: Record<string, string> = { draft: "bg-amber-100 text-amber-700", sent: "bg-blue-100 text-blue-700", paid: "bg-green-100 text-green-700" };

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">New Consignment Agreement</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4 max-w-2xl">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Vendor *</Label>
              <Select value={agrForm.vendorId} onValueChange={v => setAgrForm(f => ({ ...f, vendorId: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select vendor" /></SelectTrigger>
                <SelectContent>
                  {(Array.isArray(vendors) ? vendors : (vendors as any)?.vendors || []).map((v: any) => (
                    <SelectItem key={v.id} value={String(v.id)}>{v.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Billing Cycle</Label>
              <Select value={agrForm.billingCycle} onValueChange={v => setAgrForm(f => ({ ...f, billingCycle: v }))}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="on_consumption">On Consumption</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                  <SelectItem value="monthly">Monthly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">Start Date *</Label><Input type="date" className="h-8 text-xs" value={agrForm.startDate} onChange={e => setAgrForm(f => ({ ...f, startDate: e.target.value }))} /></div>
            <div><Label className="text-xs">End Date *</Label><Input type="date" className="h-8 text-xs" value={agrForm.endDate} onChange={e => setAgrForm(f => ({ ...f, endDate: e.target.value }))} /></div>
            <div className="col-span-2"><Label className="text-xs">Terms & Conditions</Label><Textarea className="text-xs" rows={2} value={agrForm.termsAndConditions} onChange={e => setAgrForm(f => ({ ...f, termsAndConditions: e.target.value }))} /></div>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setView("list")}>Cancel</Button>
            <Button size="sm" onClick={createAgreement} disabled={!agrForm.vendorId || !agrForm.startDate || !agrForm.endDate}>Create Agreement</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "receipt" && detail) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("detail")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <div>
            <h2 className="text-lg font-semibold">Record Consignment Receipt</h2>
            <p className="text-xs text-muted-foreground">{detail.agreement_number} | {detail.vendor_name}</p>
          </div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium w-32">Batch No</th>
                <th className="text-left px-3 py-2 font-medium w-32">Expiry Date</th>
                <th className="text-right px-3 py-2 font-medium w-24">Quantity</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {receiptItems.map((item, idx) => (
                <tr key={item.itemId}>
                  <td className="px-3 py-2">{item.itemName}</td>
                  <td className="px-3 py-2"><Input className="h-7 text-xs" value={item.batchNo} onChange={e => { const n = [...receiptItems]; n[idx].batchNo = e.target.value; setReceiptItems(n); }} /></td>
                  <td className="px-3 py-2"><Input type="date" className="h-7 text-xs" value={item.expiryDate} onChange={e => { const n = [...receiptItems]; n[idx].expiryDate = e.target.value; setReceiptItems(n); }} /></td>
                  <td className="px-3 py-2"><Input type="number" className="h-7 text-xs text-right" value={item.qty} onChange={e => { const n = [...receiptItems]; n[idx].qty = e.target.value; setReceiptItems(n); }} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs max-w-md" value={receiptRemarks} onChange={e => setReceiptRemarks(e.target.value)} /></div>
        <div className="flex gap-2">
          <Button size="sm" onClick={submitReceipt}>Record Receipt</Button>
          <Button size="sm" variant="outline" onClick={() => setView("detail")}>Cancel</Button>
        </div>
      </div>
    );
  }

  if (view === "consume" && detail) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("detail")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <div>
            <h2 className="text-lg font-semibold">Record Consumption</h2>
            <p className="text-xs text-muted-foreground">{detail.agreement_number} | {detail.vendor_name}</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3 max-w-xl">
          <div><Label className="text-xs">Patient Name</Label><Input className="h-8 text-xs" value={consumeForm.patientName} onChange={e => setConsumeForm(f => ({ ...f, patientName: e.target.value }))} /></div>
          <div><Label className="text-xs">Patient ID</Label><Input className="h-8 text-xs" value={consumeForm.patientId} onChange={e => setConsumeForm(f => ({ ...f, patientId: e.target.value }))} /></div>
          <div><Label className="text-xs">Consumed By</Label><Input className="h-8 text-xs" value={consumeForm.consumedBy} onChange={e => setConsumeForm(f => ({ ...f, consumedBy: e.target.value }))} /></div>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-right px-3 py-2 font-medium">Available</th>
                <th className="text-right px-3 py-2 font-medium w-24">Consume Qty</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {consumeItems.map((item, idx) => (
                <tr key={item.itemId}>
                  <td className="px-3 py-2">{item.itemName}</td>
                  <td className="px-3 py-2 text-right font-medium">{item.available}</td>
                  <td className="px-3 py-2"><Input type="number" className="h-7 text-xs text-right" value={item.qty} onChange={e => { const n = [...consumeItems]; n[idx].qty = e.target.value; setConsumeItems(n); }} max={item.available} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div><Label className="text-xs">Remarks</Label><Input className="h-8 text-xs max-w-md" value={consumeForm.remarks} onChange={e => setConsumeForm(f => ({ ...f, remarks: e.target.value }))} /></div>
        <div className="flex gap-2">
          <Button size="sm" onClick={submitConsumption}>Record Consumption</Button>
          <Button size="sm" variant="outline" onClick={() => setView("detail")}>Cancel</Button>
        </div>
      </div>
    );
  }

  if (view === "invoice" && detail) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => { setView("detail"); setDetailTab("invoices"); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <div>
            <h2 className="text-lg font-semibold">Generate Consignment Invoice</h2>
            <p className="text-xs text-muted-foreground">{detail.agreement_number} | {detail.vendor_name} | Billing: {detail.billing_cycle?.replace(/_/g, " ")}</p>
          </div>
        </div>
        <div className="border rounded-lg p-4 max-w-lg space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><Label className="text-xs">Period From *</Label><Input type="date" className="h-8 text-xs" value={invoiceForm.periodFrom} onChange={e => setInvoiceForm(f => ({ ...f, periodFrom: e.target.value }))} /></div>
            <div><Label className="text-xs">Period To *</Label><Input type="date" className="h-8 text-xs" value={invoiceForm.periodTo} onChange={e => setInvoiceForm(f => ({ ...f, periodTo: e.target.value }))} /></div>
          </div>
          <p className="text-xs text-muted-foreground">The invoice will aggregate all consumption within this period and calculate amounts based on agreed rates.</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={generateInvoice} disabled={!invoiceForm.periodFrom || !invoiceForm.periodTo}>Generate Invoice</Button>
            <Button size="sm" variant="outline" onClick={() => { setView("detail"); setDetailTab("invoices"); }}>Cancel</Button>
          </div>
        </div>
      </div>
    );
  }

  if (view === "balance") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button size="sm" variant="ghost" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Consignment Stock Balance</h2>
        </div>
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <thead className="bg-gray-50">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Vendor</th>
                <th className="text-left px-3 py-2 font-medium">Agreement</th>
                <th className="text-left px-3 py-2 font-medium">Item</th>
                <th className="text-left px-3 py-2 font-medium">Code</th>
                <th className="text-right px-3 py-2 font-medium">Qty On Hand</th>
                <th className="text-right px-3 py-2 font-medium">Max Qty</th>
                <th className="text-right px-3 py-2 font-medium">Rate</th>
                <th className="text-right px-3 py-2 font-medium">Stock Value</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(stockBalance || []).map((sb: any, i: number) => (
                <tr key={i} className="hover:bg-gray-50">
                  <td className="px-3 py-2">{sb.vendor_name}</td>
                  <td className="px-3 py-2 font-mono text-[10px]">{sb.agreement_number}</td>
                  <td className="px-3 py-2">{sb.item_name}</td>
                  <td className="px-3 py-2 font-mono">{sb.item_code}</td>
                  <td className="px-3 py-2 text-right font-medium">{sb.current_consignment_qty}</td>
                  <td className="px-3 py-2 text-right text-muted-foreground">{sb.max_consignment_qty}</td>
                  <td className="px-3 py-2 text-right">{fmtCurrency(sb.agreed_rate)}</td>
                  <td className="px-3 py-2 text-right font-medium">{fmtCurrency(sb.stock_value)}</td>
                </tr>
              ))}
              {(stockBalance || []).length === 0 && (
                <tr><td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">No consignment stock on hand</td></tr>
              )}
            </tbody>
            {(stockBalance || []).length > 0 && (
              <tfoot className="bg-gray-50 border-t">
                <tr>
                  <td colSpan={7} className="px-3 py-2 text-right font-medium">Total Consignment Value:</td>
                  <td className="px-3 py-2 text-right font-semibold">{fmtCurrency((stockBalance || []).reduce((s: number, r: any) => s + parseFloat(r.stock_value || 0), 0))}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    );
  }

  if (view === "detail" && detail) {
    const subTabs = [
      { value: "items", label: `Items (${(detail.items || []).length})`, icon: <Box className="h-3.5 w-3.5 mr-1" /> },
      { value: "receipts", label: `Receipts (${(detail.receipts || []).length})`, icon: <ReceiptText className="h-3.5 w-3.5 mr-1" /> },
      { value: "consumption", label: `Consumption (${(detail.consumption || []).length})`, icon: <TrendingDown className="h-3.5 w-3.5 mr-1" /> },
      { value: "invoices", label: `Invoices (${(detail.invoices || []).length})`, icon: <FileText className="h-3.5 w-3.5 mr-1" /> },
    ];
    const totalStockValue = (detail.items || []).reduce((s: number, i: any) => s + i.current_consignment_qty * parseFloat(i.agreed_rate), 0);
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button size="sm" variant="ghost" onClick={() => { setView("list"); setDetail(null); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold">{detail.agreement_number}</h2>
                <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${detail.status === "active" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{detail.status}</span>
              </div>
              <p className="text-xs text-muted-foreground">{detail.vendor_name} | {detail.billing_cycle?.replace(/_/g, " ")} billing | {new Date(detail.start_date).toLocaleDateString()} - {new Date(detail.end_date).toLocaleDateString()}</p>
            </div>
          </div>
          <div className="flex gap-2">
            {detail.status === "active" && (
              <>
                <Button size="sm" variant="outline" onClick={startReceipt}><ReceiptText className="h-3.5 w-3.5 mr-1" />Record Receipt</Button>
                <Button size="sm" variant="outline" onClick={startConsume}><TrendingDown className="h-3.5 w-3.5 mr-1" />Record Consumption</Button>
                <Button size="sm" variant="outline" onClick={() => { setView("invoice"); }}><FileText className="h-3.5 w-3.5 mr-1" />Generate Invoice</Button>
                <Button size="sm" variant="outline" className="text-red-600" onClick={() => closeAgreement(detail.id)}>Close Agreement</Button>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <StatCard label="Items in Agreement" value={(detail.items || []).length} icon={<Box className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Consignment Stock Value" value={fmtCurrency(totalStockValue)} icon={<IndianRupee className="h-4 w-4 text-green-600" />} />
          <StatCard label="Invoices Generated" value={(detail.invoices || []).length} icon={<FileText className="h-4 w-4 text-violet-500" />} />
        </div>

        <div className="flex gap-1 border-b">
          {subTabs.map(t => (
            <button key={t.value} onClick={() => setDetailTab(t.value as any)}
              className={`flex items-center px-3 py-2 text-xs font-medium border-b-2 transition-colors ${detailTab === t.value ? "border-black text-black" : "border-transparent text-muted-foreground hover:text-black"}`}>
              {t.icon}{t.label}
            </button>
          ))}
        </div>

        {detailTab === "items" && (
          <div className="space-y-3">
            {detail.status === "active" && (
              <div className="border rounded-lg p-3 bg-gray-50">
                <h3 className="text-xs font-semibold mb-2">Add Item to Agreement</h3>
                <div className="flex gap-2 items-end">
                  <div className="flex-1">
                    <Label className="text-xs">Item</Label>
                    <Select value={itemForm.itemId} onValueChange={v => setItemForm(f => ({ ...f, itemId: v }))}>
                      <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Select item" /></SelectTrigger>
                      <SelectContent>
                        {(Array.isArray(items) ? items : (items as any)?.items || []).map((i: any) => (
                          <SelectItem key={i.id} value={String(i.id)}>{i.name} ({i.item_code})</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="w-28"><Label className="text-xs">Rate</Label><Input type="number" className="h-8 text-xs" value={itemForm.agreedRate} onChange={e => setItemForm(f => ({ ...f, agreedRate: e.target.value }))} /></div>
                  <div className="w-20"><Label className="text-xs">GST %</Label><Input type="number" className="h-8 text-xs" value={itemForm.gstRate} onChange={e => setItemForm(f => ({ ...f, gstRate: e.target.value }))} /></div>
                  <div className="w-24"><Label className="text-xs">Max Qty</Label><Input type="number" className="h-8 text-xs" value={itemForm.maxConsignmentQty} onChange={e => setItemForm(f => ({ ...f, maxConsignmentQty: e.target.value }))} /></div>
                  <Button size="sm" onClick={addItemToAgreement} disabled={!itemForm.itemId}><Plus className="h-3.5 w-3.5" /></Button>
                </div>
              </div>
            )}
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Item</th>
                    <th className="text-left px-3 py-2 font-medium">Code</th>
                    <th className="text-right px-3 py-2 font-medium">Agreed Rate</th>
                    <th className="text-right px-3 py-2 font-medium">GST %</th>
                    <th className="text-right px-3 py-2 font-medium">On Hand</th>
                    <th className="text-right px-3 py-2 font-medium">Max Qty</th>
                    <th className="text-right px-3 py-2 font-medium">Stock Value</th>
                    {detail.status === "active" && <th className="px-3 py-2"></th>}
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(detail.items || []).map((ci: any) => (
                    <tr key={ci.id} className="hover:bg-gray-50">
                      <td className="px-3 py-2">{ci.item_name}</td>
                      <td className="px-3 py-2 font-mono">{ci.item_code}</td>
                      <td className="px-3 py-2 text-right">{fmtCurrency(ci.agreed_rate)}</td>
                      <td className="px-3 py-2 text-right">{parseFloat(ci.gst_rate)}%</td>
                      <td className="px-3 py-2 text-right font-medium">{ci.current_consignment_qty}</td>
                      <td className="px-3 py-2 text-right text-muted-foreground">{ci.max_consignment_qty}</td>
                      <td className="px-3 py-2 text-right font-medium">{fmtCurrency(ci.current_consignment_qty * parseFloat(ci.agreed_rate))}</td>
                      {detail.status === "active" && (
                        <td className="px-3 py-2">
                          <Button size="sm" variant="ghost" className="h-6 text-[10px] text-red-600" onClick={() => removeItem(ci.id)}><X className="h-3 w-3" /></Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {detailTab === "receipts" && (
          <div className="space-y-2">
            {(detail.receipts || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No receipts recorded</div>
            ) : (detail.receipts || []).map((r: any) => {
              const ritems = typeof r.items === "string" ? JSON.parse(r.items) : r.items;
              return (
                <div key={r.id} className="border rounded-lg p-3">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-semibold">Receipt #{r.id}</span>
                      <span className="text-xs text-muted-foreground">{new Date(r.received_date).toLocaleDateString()}</span>
                      {r.grn_reference && <span className="text-[10px] font-mono bg-gray-100 px-1.5 py-0.5 rounded">{r.grn_reference}</span>}
                    </div>
                    <span className="text-xs text-muted-foreground">{r.received_by || "N/A"}</span>
                  </div>
                  <div className="flex gap-3 flex-wrap">
                    {ritems.map((it: any, idx: number) => {
                      const itemName = (detail.items || []).find((ci: any) => ci.item_id === it.itemId)?.item_name || `Item #${it.itemId}`;
                      return (
                        <span key={idx} className="text-[10px] bg-blue-50 text-blue-700 px-2 py-0.5 rounded">
                          {itemName}: {it.qty} {it.batchNo ? `(${it.batchNo})` : ""}
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {detailTab === "consumption" && (
          <div className="space-y-2">
            {(detail.consumption || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No consumption recorded</div>
            ) : (detail.consumption || []).map((c: any) => {
              const citems = typeof c.items === "string" ? JSON.parse(c.items) : c.items;
              return (
                <div key={c.id} className="border rounded-lg p-3">
                  <div className="flex items-center justify-between mb-1">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-semibold">{new Date(c.consumed_date).toLocaleDateString()}</span>
                      {c.patient_name && <span className="text-xs">Patient: {c.patient_name}</span>}
                      {c.patient_id && <span className="text-[10px] text-muted-foreground">(ID: {c.patient_id})</span>}
                    </div>
                    <span className="text-xs text-muted-foreground">{c.consumed_by || "N/A"}</span>
                  </div>
                  <div className="flex gap-3 flex-wrap">
                    {citems.map((it: any, idx: number) => {
                      const itemName = (detail.items || []).find((ci: any) => ci.item_id === it.itemId)?.item_name || `Item #${it.itemId}`;
                      return (
                        <span key={idx} className="text-[10px] bg-amber-50 text-amber-700 px-2 py-0.5 rounded">
                          {itemName}: {it.qty} consumed
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {detailTab === "invoices" && (
          <div className="space-y-2">
            {(detail.invoices || []).length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">No invoices generated</div>
            ) : (detail.invoices || []).map((inv: any) => {
              const iitems = typeof inv.items === "string" ? JSON.parse(inv.items) : inv.items;
              return (
                <div key={inv.id} className="border rounded-lg p-3">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-3">
                      <span className="text-sm font-semibold">{inv.invoice_number}</span>
                      <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${invoiceStatusColor[inv.status] || ""}`}>{inv.status}</span>
                      <span className="text-xs text-muted-foreground">
                        {new Date(inv.invoice_period_from).toLocaleDateString()} - {new Date(inv.invoice_period_to).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{fmtCurrency(inv.grand_total)}</span>
                      {inv.status === "draft" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateInvoiceStatus(inv.id, "sent")}>Mark Sent</Button>}
                      {inv.status === "sent" && <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={() => updateInvoiceStatus(inv.id, "paid")}>Mark Paid</Button>}
                    </div>
                  </div>
                  <div className="border rounded overflow-hidden">
                    <table className="w-full text-[10px]">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="text-left px-2 py-1 font-medium">Item</th>
                          <th className="text-right px-2 py-1 font-medium">Qty</th>
                          <th className="text-right px-2 py-1 font-medium">Rate</th>
                          <th className="text-right px-2 py-1 font-medium">Amount</th>
                          <th className="text-right px-2 py-1 font-medium">GST</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {iitems.map((it: any, idx: number) => (
                          <tr key={idx}>
                            <td className="px-2 py-1">{it.itemName}</td>
                            <td className="px-2 py-1 text-right">{it.consumedQty}</td>
                            <td className="px-2 py-1 text-right">{fmtCurrency(it.rate)}</td>
                            <td className="px-2 py-1 text-right">{fmtCurrency(it.amount)}</td>
                            <td className="px-2 py-1 text-right">{fmtCurrency(it.gstAmount)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-gray-50 border-t">
                        <tr>
                          <td colSpan={3} className="px-2 py-1 text-right font-medium">Subtotal / GST / Grand Total:</td>
                          <td className="px-2 py-1 text-right font-medium">{fmtCurrency(inv.total_amount)}</td>
                          <td className="px-2 py-1 text-right font-medium">{fmtCurrency(inv.gst_amount)}</td>
                        </tr>
                      </tfoot>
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

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">Consignment Stock Management</h2>
          <p className="text-xs text-muted-foreground">Manage vendor-owned consignment stock, consumption tracking, and billing</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setView("balance")}><BookOpen className="h-3.5 w-3.5 mr-1" />Stock Balance</Button>
          <Button size="sm" onClick={() => setView("create")}><Plus className="h-3.5 w-3.5 mr-1" />New Agreement</Button>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-4 gap-3">
          <StatCard label="Active Agreements" value={stats.active_agreements} icon={<Handshake className="h-4 w-4 text-blue-500" />} />
          <StatCard label="Active Vendors" value={stats.active_vendors} icon={<Truck className="h-4 w-4 text-violet-500" />} />
          <StatCard label="Consignment Stock Value" value={fmtCurrency(stats.total_consignment_value)} icon={<IndianRupee className="h-4 w-4 text-green-600" />} />
          <StatCard label="Pending Invoices" value={`${stats.pending_invoices} (${fmtCurrency(stats.pending_invoice_value)})`} icon={<FileText className="h-4 w-4 text-amber-500" />} variant={parseInt(stats.pending_invoices) > 0 ? "warning" : ""} />
        </div>
      )}

      <div className="flex items-center gap-3">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36 h-9 text-xs"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-gray-50">
            <tr>
              <th className="text-left px-3 py-2 font-medium">Agreement #</th>
              <th className="text-left px-3 py-2 font-medium">Vendor</th>
              <th className="text-left px-3 py-2 font-medium">Billing Cycle</th>
              <th className="text-left px-3 py-2 font-medium">Period</th>
              <th className="text-right px-3 py-2 font-medium">Items</th>
              <th className="text-right px-3 py-2 font-medium">Stock Value</th>
              <th className="text-center px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2"></th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {(agreements || []).map((a: any) => (
              <tr key={a.id} className="hover:bg-gray-50 cursor-pointer" onClick={() => loadDetail(a.id)}>
                <td className="px-3 py-2 font-mono font-medium">{a.agreement_number}</td>
                <td className="px-3 py-2">{a.vendor_name}</td>
                <td className="px-3 py-2">{(a.billing_cycle || "").replace(/_/g, " ")}</td>
                <td className="px-3 py-2 text-muted-foreground">{new Date(a.start_date).toLocaleDateString()} - {new Date(a.end_date).toLocaleDateString()}</td>
                <td className="px-3 py-2 text-right">{a.item_count}</td>
                <td className="px-3 py-2 text-right font-medium">{fmtCurrency(a.active_stock_value)}</td>
                <td className="px-3 py-2 text-center">
                  <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${a.status === "active" ? "bg-green-100 text-green-700" : "bg-gray-100 text-gray-500"}`}>{a.status}</span>
                </td>
                <td className="px-3 py-2"><ChevronRight className="h-3.5 w-3.5 text-muted-foreground" /></td>
              </tr>
            ))}
            {(agreements || []).length === 0 && (
              <tr><td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">No consignment agreements found</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}



export default ConsignmentTab;
