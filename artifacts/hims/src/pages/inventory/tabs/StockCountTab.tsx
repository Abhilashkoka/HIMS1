import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { Plus, Search, ArrowLeft, X, Printer, Calendar } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { API, useFetch, StatusBadge } from '../_shared';
function StockCountTab() {
  const [view, setView] = useState<"list" | "create" | "detail" | "count-entry">("list");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const { data: counts = [] } = useFetch<any[]>(["stock-counts"], "/inventory/stock-counts");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: allBranches = [] } = useFetch<any[]>(["branches"], "/admin/branches");
  const qc = useQueryClient();

  const [form, setForm] = useState<any>({ countType: "full", abcClass: "all", scheduledDate: "", title: "", remarks: "", branchId: "" });
  const [spotItemIds, setSpotItemIds] = useState<number[]>([]);
  const [spotSearch, setSpotSearch] = useState("");
  const [countEntries, setCountEntries] = useState<Record<number, { qty: string; remarks: string }>>({});
  const [barcodeSearch, setBarcodeSearch] = useState("");
  const [varianceFilter, setVarianceFilter] = useState<"all" | "variance" | "high">("all");
  const [showSystemQty, setShowSystemQty] = useState(false);

  const filteredSpotItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(spotSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(spotSearch.toLowerCase())) &&
    !spotItemIds.includes(it.id)
  ).slice(0, 8);

  const loadDetail = async (id: number) => {
    try {
      const r = await authFetch(`${API}/inventory/stock-counts/${id}`);
      if (!r.ok) { alert("Failed to load"); return; }
      const d = await r.json();
      setDetail(d); setSelectedId(id);
    } catch { alert("Error loading count"); }
  };

  const createCount = async () => {
    if (!form.scheduledDate) { alert("Scheduled date required"); return; }
    try {
      const r = await authFetch(`${API}/inventory/stock-counts`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, branchId: form.branchId ? parseInt(form.branchId) : undefined, spotItemIds: form.countType === "spot" ? spotItemIds : undefined, createdBy: "admin" }) });
      const d = await r.json();
      if (d.success) { alert("Stock count scheduled"); qc.invalidateQueries({ queryKey: ["stock-counts"] }); setView("list"); setForm({ countType: "full", abcClass: "all", scheduledDate: "", title: "", remarks: "", branchId: "" }); setSpotItemIds([]); }
      else alert(d.error);
    } catch { alert("Error creating count"); }
  };

  const startCount = async (id: number) => {
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/start`, { method: "PUT" });
    const d = await r.json();
    if (!d.success) { alert(d.error || "Error"); return; }
    qc.invalidateQueries({ queryKey: ["stock-counts"] }); loadDetail(id);
  };

  const cancelCount = async (id: number) => {
    if (!confirm("Cancel this stock count?")) return;
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/cancel`, { method: "PUT" });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error cancelling"); return; }
    qc.invalidateQueries({ queryKey: ["stock-counts"] }); loadDetail(id);
  };

  const saveEntry = async (sheetId: number) => {
    const entry = countEntries[sheetId];
    if (!entry || entry.qty === "") return;
    const r = await authFetch(`${API}/inventory/stock-count-sheets/${sheetId}`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ countedQty: parseFloat(entry.qty), countedBy: "admin", remarks: entry.remarks || undefined }) });
    const d = await r.json();
    if (d.success) loadDetail(selectedId!);
  };

  const saveBatchEntries = async () => {
    const entries = Object.entries(countEntries).filter(([_, v]) => v.qty !== "").map(([id, v]) => ({
      sheetId: parseInt(id), countedQty: parseFloat(v.qty), countedBy: "admin", remarks: v.remarks || undefined
    }));
    if (entries.length === 0) return;
    const r = await authFetch(`${API}/inventory/stock-count-sheets/batch`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries }) });
    if (!r.ok) { const d = await r.json().catch(() => ({})); alert(d.error || "Error saving batch"); return; }
    setCountEntries({}); loadDetail(selectedId!);
  };

  const submitCount = async (id: number) => {
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/submit`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submittedBy: "admin" }) });
    const d = await r.json();
    if (!d.success) { alert(d.error || "Error submitting"); return; }
    alert("Submitted for approval"); loadDetail(id); qc.invalidateQueries({ queryKey: ["stock-counts"] });
  };

  const approveCount = async (id: number, action: string) => {
    const remarks = action === "reject" ? prompt("Rejection reason:") || "" : "";
    const r = await authFetch(`${API}/inventory/stock-counts/${id}/approve`, { method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvedBy: "admin", action, remarks }) });
    const d = await r.json();
    if (d.success) {
      if (action === "approve") alert(`Approved. ${d.adjustmentsPosted} stock adjustments posted.`);
      else alert("Rejected. Count reset for recount.");
      loadDetail(id); qc.invalidateQueries({ queryKey: ["stock-counts"] });
    } else alert(d.error || "Error");
  };

  const printCountSheet = async () => {
    if (!detail) return;
    const { jsPDF } = await import('jspdf');
    const { default: autoTable } = await import('jspdf-autotable');
    const doc = new jsPDF();
    doc.setFontSize(14); doc.text(`Stock Count Sheet - ${detail.schedule.title || ""}`, 14, 20);
    doc.setFontSize(9);
    doc.text(`Type: ${detail.schedule.count_type} | Date: ${detail.schedule.scheduled_date} | Status: ${detail.schedule.status}`, 14, 28);
    const rows = detail.sheets.map((s: any, i: number) => [
      i + 1, s.item_code, s.item_name, s.batch_no || "--", s.unit_of_measure || "Nos", "", ""
    ]);
    autoTable(doc, {
      startY: 34, head: [["#", "Code", "Item", "Batch", "UoM", "Counted Qty", "Remarks"]],
      body: rows, styles: { fontSize: 7, cellPadding: 2 },
      headStyles: { fillColor: [30, 30, 30] },
    });
    doc.save(`StockCount_${detail.schedule.id}.pdf`);
  };

  const StatusBadge = ({ status }: { status: string }) => {
    const c: Record<string, string> = { scheduled: "bg-blue-100 text-blue-700", in_progress: "bg-amber-100 text-amber-700", completed: "bg-green-100 text-green-700", cancelled: "bg-gray-100 text-gray-500", pending: "bg-gray-100 text-gray-600", approved: "bg-green-100 text-green-700", rejected: "bg-red-100 text-red-700" };
    return <span className={`px-2 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide ${c[status] || "bg-gray-100 text-gray-700"}`}>{status?.replace("_", " ")}</span>;
  };

  if (view === "create") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
          <h2 className="text-lg font-semibold">Schedule Stock Count</h2>
        </div>
        <div className="border rounded-lg p-4 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label className="text-xs">Count Type *</Label>
              <Select value={form.countType} onValueChange={v => setForm({ ...form, countType: v })}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">Full Count</SelectItem>
                  <SelectItem value="cycle">Cycle Count (ABC Class)</SelectItem>
                  <SelectItem value="spot">Spot Count (Selected Items)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {form.countType === "cycle" && (
              <div>
                <Label className="text-xs">ABC Class</Label>
                <Select value={form.abcClass} onValueChange={v => setForm({ ...form, abcClass: v })}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Classes</SelectItem>
                    <SelectItem value="A">Class A (High Value)</SelectItem>
                    <SelectItem value="B">Class B (Medium Value)</SelectItem>
                    <SelectItem value="C">Class C (Low Value)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
            <div><Label className="text-xs">Scheduled Date *</Label><Input type="date" value={form.scheduledDate} onChange={e => setForm({ ...form, scheduledDate: e.target.value })} className="mt-1" /></div>
            <div><Label className="text-xs">Title</Label><Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g. Q1 2026 Full Count" className="mt-1" /></div>
            <div>
              <Label className="text-xs">Branch</Label>
              <Select value={form.branchId || "all"} onValueChange={v => setForm({ ...form, branchId: v === "all" ? "" : v })}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="All branches" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Branches</SelectItem>
                  {allBranches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2"><Label className="text-xs">Remarks</Label><Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} rows={2} className="mt-1" /></div>
          </div>

          {form.countType === "spot" && (
            <div className="border-t pt-4">
              <h4 className="text-sm font-semibold mb-3">Select Items for Spot Count ({spotItemIds.length})</h4>
              <div className="relative mb-3">
                <div className="flex gap-2 items-center">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                    <Input value={spotSearch} onChange={e => setSpotSearch(e.target.value)} placeholder="Search items..." className="pl-9 h-9 text-sm" />
                  </div>
                  <BarcodeScanner onScan={(code) => {
                    const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                    if (match && !spotItemIds.includes(match.id)) setSpotItemIds([...spotItemIds, match.id]);
                    else setSpotSearch(code);
                  }} buttonSize="sm" buttonVariant="outline" label="Scan" />
                </div>
                {spotSearch && filteredSpotItems.length > 0 && (
                  <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                    {filteredSpotItems.map((it: any) => (
                      <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { setSpotItemIds([...spotItemIds, it.id]); setSpotSearch(""); }}>
                        <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                        <span className="flex-1">{it.name}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              {spotItemIds.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {spotItemIds.map(id => {
                    const item = allItems.find((it: any) => it.id === id);
                    return (
                      <span key={id} className="inline-flex items-center gap-1 px-2 py-1 bg-muted rounded text-xs">
                        {item?.name || `Item #${id}`}
                        <button onClick={() => setSpotItemIds(spotItemIds.filter(i => i !== id))} className="text-muted-foreground hover:text-red-500"><X className="h-3 w-3" /></button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setView("list")}>Cancel</Button>
            <Button onClick={createCount} disabled={!form.scheduledDate || (form.countType === "spot" && spotItemIds.length === 0)}>Schedule Count</Button>
          </div>
        </div>
      </div>
    );
  }

  if ((view === "detail" || view === "count-entry") && detail) {
    const sched = detail.schedule;
    const sheets: any[] = detail.sheets || [];
    const approval = detail.approval;
    const totalItems = sheets.length;
    const countedItems = sheets.filter((s: any) => s.counted_qty !== null).length;
    const varianceItems = sheets.filter((s: any) => s.variance_qty && parseFloat(s.variance_qty) !== 0).length;
    const highVarianceItems = sheets.filter((s: any) => s.variance_pct && parseFloat(s.variance_pct) > 2).length;
    const totalVarianceValue = sheets.reduce((s: number, sh: any) => s + Math.abs(parseFloat(sh.variance_value || 0)), 0);
    const shortageValue = sheets.filter((s: any) => parseFloat(s.variance_qty || 0) > 0).reduce((s: number, sh: any) => s + Math.abs(parseFloat(sh.variance_value || 0)), 0);
    const excessValue = sheets.filter((s: any) => parseFloat(s.variance_qty || 0) < 0).reduce((s: number, sh: any) => s + Math.abs(parseFloat(sh.variance_value || 0)), 0);

    const filteredSheets = sheets.filter((s: any) => {
      if (varianceFilter === "variance") return s.counted_qty !== null && parseFloat(s.variance_qty || 0) !== 0;
      if (varianceFilter === "high") return s.variance_pct !== null && parseFloat(s.variance_pct || 0) > 2;
      return true;
    });

    const barcodeScan = async (code: string) => {
      const r = await authFetch(`${API}/inventory/stock-counts/barcode-lookup/${code}?scheduleId=${selectedId}`);
      const d = await r.json();
      if (d.length > 0) {
        const el = document.getElementById(`count-input-${d[0].id}`);
        if (el) { (el as HTMLInputElement).focus(); (el as HTMLInputElement).scrollIntoView({ behavior: "smooth", block: "center" }); }
      } else alert("Item not found in this count");
    };

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => { setView("list"); setDetail(null); setCountEntries({}); setShowSystemQty(false); }}><ArrowLeft className="h-4 w-4 mr-1" />Back</Button>
            <div>
              <h2 className="text-lg font-semibold">{sched.title || `Stock Count #${sched.id}`}</h2>
              <p className="text-xs text-muted-foreground">{sched.count_type} count -- {sched.scheduled_date}{sched.branch_name ? ` -- ${sched.branch_name}` : ""}</p>
            </div>
            <StatusBadge status={sched.status} />
            {approval && <StatusBadge status={`approval: ${approval.status}`} />}
          </div>
          <div className="flex gap-2">
            {sched.status === "scheduled" && <Button size="sm" onClick={() => startCount(sched.id)}>Start Count</Button>}
            {sched.status === "in_progress" && <Button size="sm" variant="outline" onClick={() => setView(view === "count-entry" ? "detail" : "count-entry")}>{view === "count-entry" ? "View Summary" : "Enter Counts"}</Button>}
            {sched.status === "in_progress" && countedItems === totalItems && !approval && <Button size="sm" onClick={() => submitCount(sched.id)}>Submit for Approval</Button>}
            {approval?.status === "pending" && (
              <>
                <Button size="sm" onClick={() => approveCount(sched.id, "approve")}>Approve & Post Adjustments</Button>
                <Button size="sm" variant="outline" className="text-red-600" onClick={() => approveCount(sched.id, "reject")}>Reject</Button>
              </>
            )}
            <Button size="sm" variant="outline" onClick={printCountSheet}><Printer className="h-3.5 w-3.5 mr-1" />Print Sheet</Button>
            {(sched.status === "scheduled" || sched.status === "in_progress") && <Button size="sm" variant="outline" className="text-red-600" onClick={() => cancelCount(sched.id)}>Cancel</Button>}
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Total Items</p><p className="text-xl font-bold">{totalItems}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Counted</p><p className="text-xl font-bold text-blue-700">{countedItems}/{totalItems}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Variance Items</p><p className="text-xl font-bold text-amber-600">{varianceItems}</p></div>
          <div className={`border rounded-lg p-3 ${highVarianceItems > 0 ? "border-red-300 bg-red-50" : ""}`}><p className="text-[10px] text-muted-foreground uppercase">High Variance (&gt;2%)</p><p className="text-xl font-bold text-red-600">{highVarianceItems}</p></div>
          <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Total Variance Value</p><p className="text-xl font-bold">Rs {totalVarianceValue.toFixed(0)}</p><p className="text-[9px] text-muted-foreground">Shortage: Rs {shortageValue.toFixed(0)} | Excess: Rs {excessValue.toFixed(0)}</p></div>
        </div>

        {view === "count-entry" && sched.status === "in_progress" && (
          <div className="border border-blue-200 bg-blue-50/50 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Count Entry</h3>
              <div className="flex items-center gap-3">
                <BarcodeScanner onScan={barcodeScan} buttonSize="sm" buttonVariant="outline" label="Scan Item" />
                <Button size="sm" variant="outline" onClick={saveBatchEntries} disabled={Object.values(countEntries).filter(v => v.qty !== "").length === 0}>Save All ({Object.values(countEntries).filter(v => v.qty !== "").length})</Button>
              </div>
            </div>
            <div className="space-y-1 max-h-[50vh] overflow-y-auto">
              {sheets.filter((s: any) => s.counted_qty === null).map((s: any) => (
                <div key={s.id} id={`count-row-${s.id}`} className="flex items-center gap-3 p-2 bg-white rounded border">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium truncate">{s.item_name}</p>
                    <p className="text-[10px] text-muted-foreground">{s.item_code}{s.batch_no ? ` | Batch: ${s.batch_no}` : ""}{s.expiry_date ? ` | Exp: ${s.expiry_date}` : ""}</p>
                  </div>
                  <Input id={`count-input-${s.id}`} type="number" placeholder="Qty"
                    value={countEntries[s.id]?.qty ?? ""} onChange={e => setCountEntries({ ...countEntries, [s.id]: { ...countEntries[s.id], qty: e.target.value, remarks: countEntries[s.id]?.remarks || "" } })}
                    className="h-8 w-24 text-sm text-right" min={0} />
                  <Input placeholder="Remarks" value={countEntries[s.id]?.remarks ?? ""}
                    onChange={e => setCountEntries({ ...countEntries, [s.id]: { ...countEntries[s.id], qty: countEntries[s.id]?.qty || "", remarks: e.target.value } })}
                    className="h-8 w-32 text-xs" />
                  <Button size="sm" className="h-8" onClick={() => saveEntry(s.id)} disabled={!countEntries[s.id]?.qty}>Save</Button>
                </div>
              ))}
              {sheets.filter((s: any) => s.counted_qty === null).length === 0 && (
                <p className="text-sm text-green-700 font-medium text-center py-4">All items counted</p>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center gap-3 mb-2">
          <div className="flex gap-1">
            {(["all", "variance", "high"] as const).map(f => (
              <Button key={f} size="sm" variant={varianceFilter === f ? "default" : "outline"} className="h-7 text-xs" onClick={() => setVarianceFilter(f)}>
                {f === "all" ? "All Items" : f === "variance" ? "With Variance" : "High Variance"}
              </Button>
            ))}
          </div>
          {(sched.status === "in_progress" || approval) && (
            <label className="flex items-center gap-1.5 text-xs cursor-pointer">
              <input type="checkbox" checked={showSystemQty} onChange={e => setShowSystemQty(e.target.checked)} />
              Show System Qty
            </label>
          )}
        </div>

        <div className="border rounded-lg overflow-x-auto max-h-[50vh]">
          <table className="w-full text-sm">
            <thead className="sticky top-0"><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5">Batch</th><th className="p-2.5">Expiry</th>
              {showSystemQty && <th className="p-2.5 text-right">System Qty</th>}
              <th className="p-2.5 text-right">Counted</th>
              {showSystemQty && <><th className="p-2.5 text-right">Variance</th><th className="p-2.5 text-right">Var %</th><th className="p-2.5 text-right">Var Value</th></>}
              <th className="p-2.5">Counted By</th>
            </tr></thead>
            <tbody>
              {filteredSheets.map((s: any) => {
                const vPct = parseFloat(s.variance_pct || 0);
                const vQty = parseFloat(s.variance_qty || 0);
                const isHigh = vPct > 2 && s.counted_qty !== null;
                return (
                  <tr key={s.id} className={`border-b last:border-0 ${isHigh ? "bg-red-50" : vQty !== 0 && s.counted_qty !== null ? "bg-amber-50/50" : ""}`}>
                    <td className="p-2.5 text-xs font-mono text-muted-foreground">{s.item_code}</td>
                    <td className="p-2.5 text-xs">{s.item_name}</td>
                    <td className="p-2.5 text-xs">{s.batch_no || "--"}</td>
                    <td className="p-2.5 text-xs">{s.expiry_date || "--"}</td>
                    {showSystemQty && <td className="p-2.5 text-xs text-right">{parseFloat(s.system_qty).toFixed(0)}</td>}
                    <td className="p-2.5 text-xs text-right font-medium">{s.counted_qty !== null ? parseFloat(s.counted_qty).toFixed(0) : <span className="text-muted-foreground">--</span>}</td>
                    {showSystemQty && (
                      <>
                        <td className={`p-2.5 text-xs text-right font-medium ${vQty > 0 ? "text-red-600" : vQty < 0 ? "text-green-600" : ""}`}>{s.counted_qty !== null ? (vQty > 0 ? `-${Math.abs(vQty).toFixed(0)}` : vQty < 0 ? `+${Math.abs(vQty).toFixed(0)}` : "0") : "--"}</td>
                        <td className={`p-2.5 text-xs text-right ${isHigh ? "text-red-700 font-bold" : ""}`}>{s.counted_qty !== null ? `${vPct.toFixed(1)}%` : "--"}</td>
                        <td className="p-2.5 text-xs text-right">{s.counted_qty !== null ? `Rs ${Math.abs(parseFloat(s.variance_value || 0)).toFixed(0)}` : "--"}</td>
                      </>
                    )}
                    <td className="p-2.5 text-xs text-muted-foreground">{s.counted_by || "--"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const scheduled = counts.filter((c: any) => c.status === "scheduled");
  const inProgress = counts.filter((c: any) => c.status === "in_progress");
  const completed = counts.filter((c: any) => c.status === "completed");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Physical Stock Count / Stocktaking</h2>
        <Button size="sm" onClick={() => setView("create")}><Plus className="h-4 w-4 mr-1" />Schedule Count</Button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Total Counts</p><p className="text-2xl font-bold">{counts.length}</p></div>
        <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Scheduled</p><p className="text-2xl font-bold text-blue-700">{scheduled.length}</p></div>
        <div className="border rounded-lg p-3 border-amber-200 bg-amber-50/30"><p className="text-[10px] text-muted-foreground uppercase">In Progress</p><p className="text-2xl font-bold text-amber-600">{inProgress.length}</p></div>
        <div className="border rounded-lg p-3"><p className="text-[10px] text-muted-foreground uppercase">Completed</p><p className="text-2xl font-bold text-green-700">{completed.length}</p></div>
      </div>

      {counts.length === 0 ? (
        <div className="border rounded-lg p-12 text-center text-muted-foreground text-sm">No stock counts scheduled yet</div>
      ) : (
        <div className="space-y-3">
          {counts.map((c: any) => (
            <div key={c.id} className={`border rounded-lg p-4 hover:bg-muted/10 cursor-pointer transition-colors ${c.status === "in_progress" ? "border-amber-300 bg-amber-50/20" : ""}`}
              onClick={() => { loadDetail(c.id); setView("detail"); }}>
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{c.title || `Stock Count #${c.id}`}</span>
                    <StatusBadge status={c.status} />
                    {c.approval_status && <StatusBadge status={`approval: ${c.approval_status}`} />}
                  </div>
                  <div className="flex items-center gap-3 mt-1">
                    <span className="text-xs text-muted-foreground"><Calendar className="h-3 w-3 inline mr-1" />{c.scheduled_date}</span>
                    <span className="text-xs text-muted-foreground">{c.count_type}{c.abc_class !== "all" ? ` (Class ${c.abc_class})` : ""}</span>
                    {c.branch_name && <span className="text-xs text-muted-foreground">{c.branch_name}</span>}
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-sm font-medium">{c.counted_items}/{c.total_items} items</p>
                  {parseInt(c.variance_items) > 0 && <p className="text-xs text-amber-600">{c.variance_items} with variance</p>}
                </div>
              </div>
              {c.status === "in_progress" && parseInt(c.total_items) > 0 && (
                <div className="mt-2 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                  <div className="h-full bg-amber-500 rounded-full transition-all" style={{ width: `${(parseInt(c.counted_items) / parseInt(c.total_items)) * 100}%` }} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}



export default StockCountTab;
