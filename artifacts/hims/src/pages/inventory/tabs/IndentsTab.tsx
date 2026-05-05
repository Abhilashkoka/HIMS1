import { authFetch } from '@/lib/authFetch';
import { useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

import { Textarea } from '@/components/ui/textarea';
import { Plus, Search, AlertTriangle, IndianRupee, CheckCircle, XCircle, Eye, Upload, ArrowLeft, Link, X, Building2 } from 'lucide-react';
import { BarcodeScanner } from '@/components/BarcodeScanner';

import { Line } from 'recharts';
import { API, useFetch, fmtCurrency, StatusBadge } from '../_shared';
function ShortageAnalysisView({ user, onBack, onIndentsCreated }: { user: any; onBack: () => void; onIndentsCreated: () => void }) {
  const [step, setStep] = useState<"analyze" | "verify">("analyze");
  const [branchFilter, setBranchFilter] = useState("all");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedBranches, setSelectedBranches] = useState<Record<number, boolean>>({});
  const [excludedItems, setExcludedItems] = useState<Record<string, boolean>>({});
  const [qtyOverrides, setQtyOverrides] = useState<Record<string, number>>({});
  const [priority, setPriority] = useState("normal");
  const [generating, setGenerating] = useState(false);

  const { data: analysis, isLoading } = useQuery<any>({
    queryKey: ["shortage-analysis", branchFilter],
    queryFn: () => authFetch(`${API}/inventory/shortage-analysis${branchFilter !== "all" ? `?branchId=${branchFilter}` : ""}`, {
      headers: { Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` },
    }).then(r => r.json()),
  });

  const branches: any[] = analysis?.branches || [];
  const totalItems = analysis?.totalItems || 0;

  const toggleBranch = (bid: number) => setSelectedBranches(prev => ({ ...prev, [bid]: !prev[bid] }));
  const toggleAllBranches = () => {
    const allSelected = branches.every(b => selectedBranches[b.branchId]);
    const next: Record<number, boolean> = {};
    branches.forEach(b => { next[b.branchId] = !allSelected; });
    setSelectedBranches(next);
  };
  const toggleExclude = (branchId: number, itemId: number) => {
    const key = `${branchId}-${itemId}`;
    setExcludedItems(prev => ({ ...prev, [key]: !prev[key] }));
  };
  const updateQty = (branchId: number, itemId: number, qty: number) => {
    setQtyOverrides(prev => ({ ...prev, [`${branchId}-${itemId}`]: Math.max(1, qty) }));
  };

  const selectedBranchList = branches.filter(b => selectedBranches[b.branchId]);
  const verifyItems = selectedBranchList.map(b => ({
    ...b,
    items: b.items.filter((it: any) => !excludedItems[`${b.branchId}-${it.itemId}`]).map((it: any) => ({
      ...it,
      adjustedQty: qtyOverrides[`${b.branchId}-${it.itemId}`] ?? it.suggestedQty,
    })),
  })).filter(b => b.items.length > 0);

  const totalSelectedItems = verifyItems.reduce((s, b) => s + b.items.length, 0);
  const totalEstCost = verifyItems.reduce((s, b) => s + b.items.reduce((si: number, it: any) => si + (it.unitCost * it.adjustedQty), 0), 0);

  const handleGenerate = async () => {
    if (verifyItems.length === 0) return;
    setGenerating(true);
    try {
      const payload = {
        requestedBy: user?.fullName || "System (Auto)",
        priority,
        branches: verifyItems.map(b => ({
          branchId: b.branchId || null,
          items: b.items.map((it: any) => ({
            itemId: it.itemId,
            requestedQty: it.adjustedQty,
            currentStock: it.currentStock,
            reorderLevel: it.reorderLevel,
          })),
        })),
      };
      const res = await authFetch(`${API}/inventory/indents/auto-generate-bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("hims_access_token") || ""}` },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok) {
        alert(`${data.indentsCreated} draft indent(s) created successfully. They are now ready for review and approval.`);
        onIndentsCreated();
      } else {
        alert(data.error || "Failed to create indents");
      }
    } catch {
      alert("Network error");
    } finally {
      setGenerating(false);
    }
  };

  if (step === "verify") {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold">Verify & Create Draft Indents</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Review items and quantities before generating indent requests</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setStep("analyze")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back to Analysis</Button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="border rounded-lg p-3 bg-blue-50/50">
            <p className="text-xs text-muted-foreground">Branches</p>
            <p className="text-lg font-semibold">{verifyItems.length}</p>
          </div>
          <div className="border rounded-lg p-3 bg-amber-50/50">
            <p className="text-xs text-muted-foreground">Total Items</p>
            <p className="text-lg font-semibold">{totalSelectedItems}</p>
          </div>
          <div className="border rounded-lg p-3 bg-green-50/50">
            <p className="text-xs text-muted-foreground">Est. Cost</p>
            <p className="text-lg font-semibold">Rs. {totalEstCost.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 border rounded-lg p-3 bg-muted/30">
          <div className="flex items-center gap-2">
            <Label className="text-xs">Priority:</Label>
            <Select value={priority} onValueChange={setPriority}>
              <SelectTrigger className="h-7 w-28 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="normal">Normal</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1" />
          <p className="text-xs text-muted-foreground">Requested By: {user?.fullName || "System"}</p>
        </div>

        {verifyItems.map(branch => (
          <div key={branch.branchId} className="border rounded-lg overflow-hidden">
            <div className="bg-muted/50 px-4 py-2.5 flex items-center justify-between border-b">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-medium">{branch.branchName}</span>
                <span className="text-xs text-muted-foreground">({branch.items.length} items)</span>
              </div>
              <span className="text-xs font-medium">
                Rs. {branch.items.reduce((s: number, it: any) => s + it.unitCost * it.adjustedQty, 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}
              </span>
            </div>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted-foreground border-b bg-muted/20">
                <th className="p-2.5 w-8"></th>
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th>
                <th className="p-2.5 text-right">Stock</th><th className="p-2.5 text-right">Reorder</th>
                <th className="p-2.5 text-right">Shortage</th><th className="p-2.5 text-right">Order Qty</th>
                <th className="p-2.5">UoM</th><th className="p-2.5 text-right">Est. Cost</th>
              </tr></thead>
              <tbody>
                {branch.items.map((it: any) => {
                  const key = `${branch.branchId}-${it.itemId}`;
                  return (
                    <tr key={key} className="border-b last:border-0 hover:bg-muted/20">
                      <td className="p-2.5">
                        <button className="text-red-400 hover:text-red-600" onClick={() => toggleExclude(branch.branchId, it.itemId)} title="Remove">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </td>
                      <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                      <td className="p-2.5">{it.itemName}</td>
                      <td className={`p-2.5 text-right ${it.severity === "critical" ? "text-red-600 font-medium" : it.severity === "high" ? "text-orange-600" : ""}`}>{it.currentStock}</td>
                      <td className="p-2.5 text-right text-muted-foreground">{it.reorderLevel}</td>
                      <td className="p-2.5 text-right text-red-600">{it.shortageQty}</td>
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.adjustedQty} onChange={e => updateQty(branch.branchId, it.itemId, parseInt(e.target.value) || 1)} className="w-20 h-7 text-xs text-right ml-auto" min={1} />
                      </td>
                      <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                      <td className="p-2.5 text-right text-xs">Rs. {(it.unitCost * it.adjustedQty).toLocaleString("en-IN", { maximumFractionDigits: 0 })}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))}

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={onBack}>Cancel</Button>
          <Button onClick={handleGenerate} disabled={generating || totalSelectedItems === 0}>
            {generating ? "Creating Indents..." : `Generate ${verifyItems.length} Draft Indent(s)`}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold">Shortage Analysis by Branch</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Items below reorder level, grouped by branch. Select branches to generate draft indent requests.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">Analyzing stock levels across branches...</div>
      ) : branches.length === 0 ? (
        <div className="text-center py-12 border rounded-lg">
          <CheckCircle className="h-10 w-10 text-green-500 mx-auto mb-2" />
          <p className="font-medium">All stock levels are healthy</p>
          <p className="text-sm text-muted-foreground mt-1">No items are currently below their reorder level across any branch.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-4 gap-3">
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Branches with Shortages</p>
              <p className="text-xl font-semibold">{branches.length}</p>
            </div>
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Total Items Below Reorder</p>
              <p className="text-xl font-semibold text-amber-600">{totalItems}</p>
            </div>
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Critical Items</p>
              <p className="text-xl font-semibold text-red-600">{branches.reduce((s, b) => s + b.criticalCount, 0)}</p>
            </div>
            <div className="border rounded-lg p-3">
              <p className="text-xs text-muted-foreground">Est. Replenishment Cost</p>
              <p className="text-xl font-semibold">Rs. {branches.reduce((s, b) => s + b.estimatedCost, 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <input type="checkbox" checked={branches.every(b => selectedBranches[b.branchId])} onChange={toggleAllBranches} className="rounded" />
              <span className="text-xs text-muted-foreground">Select All</span>
            </div>
            <div className="flex-1" />
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <Input value={searchTerm} onChange={e => setSearchTerm(e.target.value)} placeholder="Search items..." className="h-8 pl-8 w-56 text-xs" />
            </div>
            <Select value={severityFilter} onValueChange={setSeverityFilter}>
              <SelectTrigger className="h-8 w-32 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Severity</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
                <SelectItem value="high">High</SelectItem>
                <SelectItem value="medium">Medium</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-3">
            {branches.map(branch => {
              const filteredItems = branch.items.filter((it: any) => {
                if (severityFilter !== "all" && it.severity !== severityFilter) return false;
                if (searchTerm && !it.itemName?.toLowerCase().includes(searchTerm.toLowerCase()) && !it.itemCode?.toLowerCase().includes(searchTerm.toLowerCase())) return false;
                return true;
              });
              if (filteredItems.length === 0) return null;
              return (
                <div key={branch.branchId} className="border rounded-lg overflow-hidden">
                  <div className="bg-muted/50 px-4 py-2.5 flex items-center justify-between border-b cursor-pointer" onClick={() => toggleBranch(branch.branchId)}>
                    <div className="flex items-center gap-3">
                      <input type="checkbox" checked={!!selectedBranches[branch.branchId]} onChange={() => toggleBranch(branch.branchId)} onClick={e => e.stopPropagation()} className="rounded" />
                      <Building2 className="h-4 w-4 text-muted-foreground" />
                      <span className="text-sm font-medium">{branch.branchName}</span>
                      <span className="text-xs bg-muted px-1.5 py-0.5 rounded">{branch.branchCode}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      {branch.criticalCount > 0 && <span className="text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700">{branch.criticalCount} critical</span>}
                      {branch.warningCount > 0 && <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">{branch.warningCount} warning</span>}
                      <span className="text-xs text-muted-foreground">{filteredItems.length} items</span>
                      <span className="text-xs font-medium">Rs. {branch.estimatedCost.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</span>
                    </div>
                  </div>
                  <table className="w-full text-sm">
                    <thead><tr className="text-left text-xs text-muted-foreground border-b bg-muted/20">
                      <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5">Severity</th>
                      <th className="p-2.5 text-right">Stock</th><th className="p-2.5 text-right">Reorder Lvl</th>
                      <th className="p-2.5 text-right">Shortage</th><th className="p-2.5 text-right">Suggested Qty</th>
                      <th className="p-2.5">UoM</th><th className="p-2.5 text-right">Est. Cost</th>
                    </tr></thead>
                    <tbody>
                      {filteredItems.map((it: any) => (
                        <tr key={it.itemId} className="border-b last:border-0 hover:bg-muted/20">
                          <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                          <td className="p-2.5">{it.itemName}</td>
                          <td className="p-2.5">
                            <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${it.severity === "critical" ? "bg-red-100 text-red-700" : it.severity === "high" ? "bg-orange-100 text-orange-700" : "bg-yellow-100 text-yellow-700"}`}>{it.severity}</span>
                          </td>
                          <td className={`p-2.5 text-right ${it.severity === "critical" ? "text-red-600 font-medium" : it.severity === "high" ? "text-orange-600" : ""}`}>{it.currentStock}</td>
                          <td className="p-2.5 text-right text-muted-foreground">{it.reorderLevel}</td>
                          <td className="p-2.5 text-right text-red-600">{it.shortageQty}</td>
                          <td className="p-2.5 text-right font-medium">{it.suggestedQty}</td>
                          <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                          <td className="p-2.5 text-right text-xs">Rs. {it.estimatedCost.toLocaleString("en-IN", { maximumFractionDigits: 0 })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t">
            <Button variant="outline" onClick={onBack}>Cancel</Button>
            <Button onClick={() => setStep("verify")} disabled={selectedBranchList.length === 0}>
              Proceed to Verify ({selectedBranchList.length} branch{selectedBranchList.length !== 1 ? "es" : ""})
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ────────── Indents Tab ──────────
function IndentsTab() {
  const { user } = useAuth();
  const [statusFilter, setStatusFilter] = useState("all");
  const { data: indents = [] } = useFetch<any[]>(["inv-indents", statusFilter], `/inventory/indents${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: departments = [] } = useFetch<any[]>(["departments-list"], "/inventory/departments");
  const { data: allItems = [] } = useFetch<any[]>(["inv-items-all"], "/inventory/items");
  const { data: branches = [] } = useFetch<any[]>(["branches-list"], "/inventory/branches");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const { data: detailItems = [] } = useFetch<any[]>(["inv-indent-items", selectedId], selectedId ? `/inventory/indents/${selectedId}/items` : "");
  const [view, setView] = useState<"list" | "create" | "approve" | "consolidate" | "shortage-analysis">("list");
  const [approveIndent, setApproveIndent] = useState<any>(null);
  const [consolidateIds, setConsolidateIds] = useState<number[]>([]);
  const qc = useQueryClient();
  const { toast } = useToast();

  const [form, setForm] = useState({ departmentId: "", branchId: "", requestedBy: "", priority: "normal", remarks: "" });
  const [indentItems, setIndentItems] = useState<any[]>([]);
  const [itemSearch, setItemSearch] = useState("");
  const [showShortage, setShowShortage] = useState(false);
  const { data: shortageItems = [] } = useFetch<any[]>(["inv-shortage"], "/inventory/shortage-items");

  const [approvalComments, setApprovalComments] = useState("");
  const [rejectedReason, setRejectedReason] = useState("");
  const [approvedQtys, setApprovedQtys] = useState<Record<number, number>>({});
  const [budgetGateResult, setBudgetGateResult] = useState<any>(null);

  const approveDeptId = approveIndent?.departmentId ?? null;
  const approveBranchId = approveIndent?.branchId ?? null;
  const { data: budgetUtil, isLoading: budgetLoading, isError: budgetError } = useQuery<any>({
    queryKey: ["inv-budget-util", approveDeptId, approveBranchId],
    queryFn: () => authFetch(`${API}/inventory/budget-utilization?departmentId=${approveDeptId}${approveBranchId ? `&branchId=${approveBranchId}` : ""}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    enabled: view === "approve" && !!approveDeptId,
  });

  const createMutation = useMutation({
    mutationFn: async (data: any) => {
      const r = await authFetch(`${API}/inventory/indents`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      if (!r.ok) {
        let msg = `Request failed (${r.status})`;
        try { const e = await r.json(); msg = e?.error || e?.message || msg; } catch {}
        throw new Error(msg);
      }
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); setForm({ departmentId: "", branchId: "", requestedBy: "", priority: "normal", remarks: "" }); setIndentItems([]);
      toast({ title: "Indent created", description: "Your indent request has been submitted." });
    },
    onError: (err: any) => {
      toast({ title: "Failed to create indent", description: err?.message || "Unable to submit indent.", variant: "destructive" });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async (payload: any) => {
      const r = await authFetch(`${API}/inventory/indents/${payload.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload.data) });
      if (!r.ok) {
        let msg = `Request failed (${r.status})`;
        try { const e = await r.json(); msg = e?.error || e?.message || msg; } catch {}
        throw new Error(msg);
      }
      return r.json();
    },
    onSuccess: (data) => {
      if (data.budgetGate === "blocked") {
        setBudgetGateResult(data);
        return;
      }
      if (data.budgetGate === "warning" && data.requiresAck) {
        setBudgetGateResult(data);
        return;
      }
      qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); setApproveIndent(null); setBudgetGateResult(null);
    },
    onError: (err: any) => {
      toast({ title: "Action failed", description: err?.message || "Unable to update indent.", variant: "destructive" });
    },
  });

  const autoGenMutation = useMutation({
    mutationFn: async () => {
      const r = await authFetch(`${API}/inventory/indents/auto-generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestedBy: "System (Auto)", priority: "normal" }) });
      if (!r.ok) {
        let msg = `Request failed (${r.status})`;
        try { const e = await r.json(); msg = e?.error || e?.message || msg; } catch {}
        throw new Error(msg);
      }
      return r.json();
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["inv-indents"] });
      if (!data.indentCreated) {
        toast({ title: "No indent generated", description: "No items are below reorder level." });
      } else {
        toast({ title: "Indent generated", description: "Auto-generated indent created successfully." });
      }
    },
    onError: (err: any) => {
      toast({ title: "Auto-generate failed", description: err?.message || "Unable to auto-generate indent.", variant: "destructive" });
    },
  });

  const addItem = (item: any) => {
    if (indentItems.find(i => i.itemId === item.itemId || i.itemId === item.id)) return;
    setIndentItems([...indentItems, {
      itemId: item.itemId || item.id,
      itemCode: item.itemCode,
      itemName: item.itemName || item.name,
      unitOfMeasure: item.unitOfMeasure,
      requestedQty: item.suggestedQty || 10,
      currentStock: item.currentStock ?? 0,
      reorderLevel: item.reorderLevel ?? 0,
    }]);
  };

  const removeItem = (itemId: number) => setIndentItems(indentItems.filter(i => i.itemId !== itemId));

  const updateItemQty = (itemId: number, qty: number) => {
    setIndentItems(indentItems.map(i => i.itemId === itemId ? { ...i, requestedQty: Math.max(1, qty) } : i));
  };

  const handleCreate = () => {
    if (!form.requestedBy || indentItems.length === 0) return;
    createMutation.mutate({
      departmentId: form.departmentId ? parseInt(form.departmentId) : undefined,
      branchId: form.branchId ? parseInt(form.branchId) : undefined,
      requestedBy: form.requestedBy,
      requestDate: new Date().toISOString().split("T")[0],
      priority: form.priority,
      remarks: form.remarks || undefined,
      items: indentItems.map(i => ({ itemId: i.itemId, requestedQty: i.requestedQty, currentStock: i.currentStock, reorderLevel: i.reorderLevel })),
    });
  };

  const handleApprove = (budgetOverride = false, budgetWarningAck = false) => {
    if (!approveIndent) return;
    const items = detailItems.map((it: any) => ({ id: it.id, approvedQty: approvedQtys[it.id] ?? it.requestedQty }));
    const data: any = { status: "approved", approvedBy: user?.fullName || "Admin", approvalComments, items, budgetOverride, budgetWarningAck };
    if (budgetOverride) {
      data.budgetOverrideBy = user?.fullName || user?.username;
      data.budgetOverrideRole = user?.role;
    }
    approveMutation.mutate({ id: approveIndent.id, data });
  };

  const handleReject = () => {
    if (!approveIndent || !rejectedReason) return;
    approveMutation.mutate({ id: approveIndent.id, data: { status: "rejected", rejectedReason } });
  };

  const handleSubmit = (id: number) => {
    approveMutation.mutate({ id, data: { status: "submitted" } });
  };

  const openApproval = (ind: any) => {
    setApproveIndent(ind);
    setSelectedId(ind.id);
    setApprovalComments("");
    setRejectedReason("");
    setApprovedQtys({});
    setView("approve");
  };

  const filteredSearchItems = allItems.filter((it: any) =>
    (it.name?.toLowerCase().includes(itemSearch.toLowerCase()) || it.itemCode?.toLowerCase().includes(itemSearch.toLowerCase()) || it.barcode?.toLowerCase().includes(itemSearch.toLowerCase())) &&
    !indentItems.find(i => i.itemId === it.id)
  ).slice(0, 8);

  const selectedIndent = indents.find((i: any) => i.id === selectedId);
  const approvedIndents = indents.filter((i: any) => i.status === "approved");

  if (view === "shortage-analysis") {
    return <ShortageAnalysisView user={user} onBack={() => setView("list")} onIndentsCreated={() => { qc.invalidateQueries({ queryKey: ["inv-indents"] }); setView("list"); }} />;
  }

  if (view === "create") {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Create Indent / Purchase Requisition</h3>
          <Button variant="outline" size="sm" onClick={() => setView("list")}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Requested By *</Label>
            <Input value={form.requestedBy} onChange={e => setForm({ ...form, requestedBy: e.target.value })} placeholder="Name of requester" className="mt-1" />
          </div>
          <div>
            <Label className="text-xs">Department</Label>
            <Select value={form.departmentId} onValueChange={v => setForm({ ...form, departmentId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select department" /></SelectTrigger>
              <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Branch</Label>
            <Select value={form.branchId} onValueChange={v => setForm({ ...form, branchId: v })}>
              <SelectTrigger className="mt-1"><SelectValue placeholder="Select branch" /></SelectTrigger>
              <SelectContent>{branches.map((b: any) => <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Priority</Label>
            <Select value={form.priority} onValueChange={v => setForm({ ...form, priority: v })}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="normal">Normal</SelectItem>
                <SelectItem value="urgent">Urgent</SelectItem>
                <SelectItem value="critical">Critical</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div>
          <Label className="text-xs">Remarks</Label>
          <Textarea value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} placeholder="Optional notes" className="mt-1" rows={2} />
        </div>

        <div className="border-t pt-4">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold">Items ({indentItems.length})</h4>
            <Button variant={showShortage ? "default" : "outline"} size="sm" className="h-7 text-xs" onClick={() => setShowShortage(!showShortage)}>
              <AlertTriangle className="h-3 w-3 mr-1" />{showShortage ? "Hide" : "Show"} Low Stock Items ({shortageItems.length})
            </Button>
          </div>

          {showShortage && shortageItems.length > 0 && (
            <div className="border rounded-lg p-3 mb-4 bg-amber-50/50">
              <p className="text-xs font-medium text-amber-800 mb-2">Items below reorder level -- click to add</p>
              <div className="grid grid-cols-1 gap-1 max-h-48 overflow-y-auto">
                {shortageItems.map((si: any) => (
                  <div key={si.itemId} className="flex items-center justify-between text-xs p-2 bg-white rounded border cursor-pointer hover:bg-muted/30" onClick={() => addItem(si)}>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-muted-foreground">{si.itemCode}</span>
                      <span>{si.itemName}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-red-600">Stock: {si.currentStock}</span>
                      <span className="text-muted-foreground">Reorder: {si.reorderLevel}</span>
                      <span className="text-green-700">Suggest: {si.suggestedQty}</span>
                      <Plus className="h-3.5 w-3.5 text-primary" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="relative mb-3">
            <div className="flex gap-2 items-center">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Search items or scan barcode..." className="pl-9 h-9 text-sm" />
              </div>
              <BarcodeScanner onScan={(code) => {
                const match = allItems.find((it: any) => it.barcode === code || it.itemCode === code);
                if (match) { addItem(match); }
                else { setItemSearch(code); }
              }} buttonSize="sm" buttonVariant="outline" label="Scan" />
            </div>
            {itemSearch && filteredSearchItems.length > 0 && (
              <div className="absolute z-10 w-full mt-1 bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredSearchItems.map((it: any) => (
                  <div key={it.id} className="flex items-center justify-between px-3 py-2 text-xs hover:bg-muted/30 cursor-pointer border-b last:border-0" onClick={() => { addItem(it); setItemSearch(""); }}>
                    <span className="font-mono text-muted-foreground mr-2">{it.itemCode}</span>
                    <span className="flex-1">{it.name}</span>
                    <span className="text-muted-foreground ml-2">{it.unitOfMeasure}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {indentItems.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Stock</th>
                  <th className="p-2.5 text-right">Reorder Lvl</th><th className="p-2.5 text-right">Qty *</th><th className="p-2.5">UoM</th><th className="p-2.5 w-8"></th>
                </tr></thead>
                <tbody>
                  {indentItems.map(it => (
                    <tr key={it.itemId} className="border-b last:border-0">
                      <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                      <td className="p-2.5">{it.itemName}</td>
                      <td className={`p-2.5 text-right ${it.currentStock <= it.reorderLevel ? "text-red-600 font-medium" : ""}`}>{it.currentStock}</td>
                      <td className="p-2.5 text-right text-muted-foreground">{it.reorderLevel}</td>
                      <td className="p-2.5 text-right">
                        <Input type="number" value={it.requestedQty} onChange={e => updateItemQty(it.itemId, parseInt(e.target.value) || 1)} className="w-20 h-7 text-xs text-right ml-auto" min={1} />
                      </td>
                      <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                      <td className="p-2.5"><Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={() => removeItem(it.itemId)}><X className="h-3 w-3" /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => setView("list")}>Cancel</Button>
          <Button onClick={handleCreate} disabled={!form.requestedBy || indentItems.length === 0 || createMutation.isPending}>
            {createMutation.isPending ? "Creating..." : "Create Indent"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "approve" && approveIndent) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">Review Indent: {approveIndent.indentNumber}</h3>
          <Button variant="outline" size="sm" onClick={() => { setView("list"); setApproveIndent(null); }}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        </div>

        <div className="grid grid-cols-3 gap-4 bg-muted/30 rounded-lg p-4 text-sm">
          <div><span className="text-xs text-muted-foreground block">Department</span>{approveIndent.departmentName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Requested By</span>{approveIndent.requestedBy}</div>
          <div><span className="text-xs text-muted-foreground block">Date</span>{approveIndent.requestDate}</div>
          <div><span className="text-xs text-muted-foreground block">Priority</span>
            <span className={`text-xs px-1.5 py-0.5 rounded ${approveIndent.priority === "urgent" ? "bg-red-100 text-red-700" : approveIndent.priority === "critical" ? "bg-red-200 text-red-800" : "bg-gray-100"}`}>{approveIndent.priority}</span>
          </div>
          <div><span className="text-xs text-muted-foreground block">Branch</span>{approveIndent.branchName || "N/A"}</div>
          <div><span className="text-xs text-muted-foreground block">Status</span><StatusBadge status={approveIndent.status} /></div>
          {approveIndent.remarks && <div className="col-span-3"><span className="text-xs text-muted-foreground block">Remarks</span>{approveIndent.remarks}</div>}
          {approveIndent.autoGenerated && <div className="col-span-3"><span className="text-xs font-medium text-amber-700">Auto-generated indent</span></div>}
        </div>

        {approveIndent.departmentId && (
          <div className="border rounded-lg p-4 bg-white">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h4 className="text-sm font-semibold flex items-center gap-2">
                  <IndianRupee className="h-4 w-4 text-muted-foreground" />
                  Department Budget Utilisation
                </h4>
                <p className="text-[11px] text-muted-foreground">
                  {approveIndent.departmentName || "Department"}{approveIndent.branchName ? ` · ${approveIndent.branchName}` : ""} · FY {budgetUtil?.financialYear || "current"}
                </p>
              </div>
            </div>
            {budgetLoading ? (
              <p className="text-xs text-muted-foreground">Loading budget data...</p>
            ) : budgetError ? (
              <p className="text-xs text-red-600">Failed to load budget utilisation.</p>
            ) : !budgetUtil?.allocations?.length ? (
              <p className="text-xs text-muted-foreground">No active budget allocation found for this department/branch in the current financial year.</p>
            ) : (
              <div className="space-y-2">
                {budgetUtil.allocations.map((a: any) => {
                  const pct = Number(a.utilizationPct) || 0;
                  const blocked = pct > 100;
                  const warn = pct > 90 && pct <= 100;
                  const tone = blocked
                    ? { bar: "bg-red-500", chip: "bg-red-100 text-red-700", row: "border-red-200 bg-red-50/40" }
                    : warn
                    ? { bar: "bg-amber-500", chip: "bg-amber-100 text-amber-800", row: "border-amber-200 bg-amber-50/40" }
                    : { bar: "bg-green-500", chip: "bg-green-100 text-green-700", row: "border-gray-200" };
                  const display = Math.min(pct, 100);
                  return (
                    <div key={a.allocationId} className={`border rounded-md p-3 ${tone.row}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold">{a.budgetHead}</p>
                          <p className="text-[11px] text-muted-foreground">
                            Allocated Rs {fmtCurrency(a.allocatedAmount)} · Utilised Rs {fmtCurrency(a.utilizedAmount)} · Remaining Rs {fmtCurrency(a.remainingAmount)}
                          </p>
                        </div>
                        <span className={`text-[10px] font-medium px-2 py-0.5 rounded whitespace-nowrap ${tone.chip}`}>
                          {pct.toFixed(1)}% used{blocked ? " · BLOCKED" : warn ? " · WARNING" : ""}
                        </span>
                      </div>
                      <div className="mt-2 h-2 w-full bg-muted rounded overflow-hidden">
                        <div className={`h-full ${tone.bar}`} style={{ width: `${display}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {budgetGateResult && budgetGateResult.budgetGate === "blocked" && (
          <div className="bg-red-50 border border-red-300 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-red-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-red-800">Budget Exceeded — Approval Blocked</h4>
                <p className="text-xs text-red-700 mt-1">{budgetGateResult.message}</p>
                <div className="mt-2 space-y-1">
                  {(budgetGateResult.blocks || []).map((b: any, i: number) => (
                    <p key={i} className="text-xs text-red-700">• {b.budgetHead}: {b.utilization.toFixed(1)}% utilized</p>
                  ))}
                  {(budgetGateResult.warnings || []).map((w: any, i: number) => (
                    <p key={i} className="text-xs text-amber-700">• {w.budgetHead}: {w.utilization.toFixed(1)}% utilized (warning)</p>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => handleApprove(true)}>
                    Override (Org Admin)
                  </Button>
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setBudgetGateResult(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        {budgetGateResult && budgetGateResult.budgetGate === "warning" && (
          <div className="bg-yellow-50 border border-yellow-300 rounded-lg p-4">
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-yellow-600 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-yellow-800">Budget Warning — Confirm Approval</h4>
                <p className="text-xs text-yellow-700 mt-1">{budgetGateResult.message}</p>
                <div className="mt-2 space-y-1">
                  {(budgetGateResult.warnings || []).map((w: any, i: number) => (
                    <p key={i} className="text-xs text-yellow-700">• {w.budgetHead}: {w.utilization.toFixed(1)}% utilized</p>
                  ))}
                </div>
                {budgetGateResult.requiresAck && (
                  <div className="mt-3 flex gap-2">
                    <Button size="sm" className="h-7 text-xs bg-yellow-600 hover:bg-yellow-700 text-white" onClick={() => handleApprove(false, true)} disabled={approveMutation.isPending}>
                      {approveMutation.isPending ? "Approving..." : "Approve anyway"}
                    </Button>
                    <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setBudgetGateResult(null)} disabled={approveMutation.isPending}>
                      Cancel
                    </Button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        <div>
          <h4 className="text-sm font-semibold mb-2">Line Items -- Set Approved Quantities</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                <th className="p-2.5">Code</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Stock</th>
                <th className="p-2.5 text-right">Requested</th><th className="p-2.5 text-right">Approved Qty</th><th className="p-2.5">UoM</th>
              </tr></thead>
              <tbody>
                {detailItems.map((it: any) => (
                  <tr key={it.id} className="border-b last:border-0">
                    <td className="p-2.5 font-mono text-xs">{it.itemCode}</td>
                    <td className="p-2.5">{it.itemName}</td>
                    <td className="p-2.5 text-right text-muted-foreground">{it.currentStock ?? "-"}</td>
                    <td className="p-2.5 text-right">{it.requestedQty}</td>
                    <td className="p-2.5 text-right">
                      <Input type="number" value={approvedQtys[it.id] ?? it.requestedQty} onChange={e => setApprovedQtys({ ...approvedQtys, [it.id]: parseInt(e.target.value) || 0 })} className="w-20 h-7 text-xs text-right ml-auto" min={0} />
                    </td>
                    <td className="p-2.5 text-muted-foreground text-xs">{it.unitOfMeasure}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Approval Comments</Label>
            <Textarea value={approvalComments} onChange={e => setApprovalComments(e.target.value)} placeholder="Comments for approval..." className="mt-1" rows={3} />
          </div>
          <div>
            <Label className="text-xs">Rejection Reason (required for reject)</Label>
            <Textarea value={rejectedReason} onChange={e => setRejectedReason(e.target.value)} placeholder="Reason for rejecting this indent..." className="mt-1" rows={3} />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t">
          <Button variant="outline" onClick={() => { setView("list"); setApproveIndent(null); }}>Cancel</Button>
          <Button variant="destructive" onClick={handleReject} disabled={!rejectedReason || approveMutation.isPending}>
            <XCircle className="h-3.5 w-3.5 mr-1" />Reject
          </Button>
          <Button onClick={() => handleApprove(false)} disabled={approveMutation.isPending}>
            <CheckCircle className="h-3.5 w-3.5 mr-1" />{approveMutation.isPending ? "Processing..." : "Approve"}
          </Button>
        </div>
      </div>
    );
  }

  if (view === "consolidate") {
    return <ConsolidateView indents={approvedIndents} onBack={() => { setView("list"); setConsolidateIds([]); }} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <p className="text-sm text-muted-foreground">{indents.length} indents</p>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-8 w-36 text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="submitted">Submitted</SelectItem>
              <SelectItem value="approved">Approved</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
              <SelectItem value="converted_to_po">Converted to PO</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("shortage-analysis")}>
            <AlertTriangle className="h-3.5 w-3.5 mr-1" />Shortage Analysis
          </Button>
          {approvedIndents.length >= 2 && (
            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setView("consolidate")}>
              <Link className="h-3.5 w-3.5 mr-1" />Consolidate ({approvedIndents.length})
            </Button>
          )}
          <Button size="sm" className="h-8 text-xs" onClick={() => setView("create")}>
            <Plus className="h-3.5 w-3.5 mr-1" />New Indent
          </Button>
        </div>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3">Indent #</th><th className="p-3">Branch</th><th className="p-3">Department</th>
            <th className="p-3">Requested By</th><th className="p-3">Date</th><th className="p-3">Priority</th>
            <th className="p-3">Status</th><th className="p-3">Actions</th>
          </tr></thead>
          <tbody>
            {indents.length === 0 && <tr><td colSpan={8} className="p-8 text-center text-muted-foreground text-sm">No indents found</td></tr>}
            {indents.map((ind: any) => (
              <tr key={ind.id} className={`border-b last:border-0 hover:bg-muted/30 cursor-pointer ${selectedId === ind.id ? "bg-muted/40" : ""}`} onClick={() => setSelectedId(selectedId === ind.id ? null : ind.id)}>
                <td className="p-3 font-mono text-xs">
                  {ind.indentNumber}
                  {ind.autoGenerated && <span className="ml-1 text-amber-600 text-[10px]">(auto)</span>}
                </td>
                <td className="p-3 text-xs">{ind.branchName || "-"}</td>
                <td className="p-3">{ind.departmentName || "-"}</td>
                <td className="p-3">{ind.requestedBy}</td>
                <td className="p-3 text-xs">{ind.requestDate}</td>
                <td className="p-3">
                  <span className={`text-xs px-1.5 py-0.5 rounded ${ind.priority === "urgent" ? "bg-red-100 text-red-700" : ind.priority === "critical" ? "bg-red-200 text-red-800" : "bg-gray-100"}`}>{ind.priority}</span>
                </td>
                <td className="p-3"><StatusBadge status={ind.status} /></td>
                <td className="p-3">
                  <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                    {ind.status === "draft" && (
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => handleSubmit(ind.id)}>
                        <Upload className="h-3 w-3 mr-1" />Submit
                      </Button>
                    )}
                    {ind.status === "submitted" && (
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => openApproval(ind)}>
                        <Eye className="h-3 w-3 mr-1" />Review
                      </Button>
                    )}
                    {(ind.status === "draft" || ind.status === "submitted") && (
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openApproval(ind)}>
                        <Eye className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {selectedId && detailItems.length > 0 && (
        <div className="border rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-sm font-semibold">Indent Items -- {selectedIndent?.indentNumber}</h4>
            {selectedIndent?.approvalComments && <span className="text-xs text-muted-foreground">Comments: {selectedIndent.approvalComments}</span>}
            {selectedIndent?.rejectedReason && <span className="text-xs text-red-600">Rejected: {selectedIndent.rejectedReason}</span>}
          </div>
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground">
              <th className="pb-2">Code</th><th className="pb-2">Item</th><th className="pb-2 text-right">Stock</th>
              <th className="pb-2 text-right">Requested</th><th className="pb-2 text-right">Approved</th><th className="pb-2">UoM</th>
            </tr></thead>
            <tbody>
              {detailItems.map((it: any) => (
                <tr key={it.id} className="border-b last:border-0">
                  <td className="py-2 font-mono text-xs">{it.itemCode}</td>
                  <td className="py-2">{it.itemName}</td>
                  <td className="py-2 text-right text-muted-foreground">{it.currentStock ?? "-"}</td>
                  <td className="py-2 text-right">{it.requestedQty}</td>
                  <td className="py-2 text-right">{it.approvedQty ?? "-"}</td>
                  <td className="py-2 text-muted-foreground">{it.unitOfMeasure}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ConsolidateView({ indents, onBack }: { indents: any[]; onBack: () => void }) {
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [consolidated, setConsolidated] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const toggleSelect = (id: number) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]);
    setConsolidated(null);
  };

  const handleConsolidate = async () => {
    if (selectedIds.length < 2) return;
    setLoading(true);
    try {
      const res = await authFetch(`${API}/inventory/indents/consolidate`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ indentIds: selectedIds }),
      });
      const data = await res.json();
      if (res.ok) setConsolidated(data);
    } catch { /* ignore */ }
    setLoading(false);
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">Consolidate Approved Indents into Purchase Order</h3>
        <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
      </div>

      <p className="text-sm text-muted-foreground">Select 2 or more approved indents to consolidate their items into a single purchase order.</p>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
            <th className="p-3 w-10"><input type="checkbox" checked={selectedIds.length === indents.length} onChange={() => setSelectedIds(selectedIds.length === indents.length ? [] : indents.map((i: any) => i.id))} /></th>
            <th className="p-3">Indent #</th><th className="p-3">Branch</th><th className="p-3">Department</th>
            <th className="p-3">Requested By</th><th className="p-3">Date</th><th className="p-3">Priority</th>
          </tr></thead>
          <tbody>
            {indents.map((ind: any) => (
              <tr key={ind.id} className={`border-b last:border-0 hover:bg-muted/30 cursor-pointer ${selectedIds.includes(ind.id) ? "bg-blue-50" : ""}`} onClick={() => toggleSelect(ind.id)}>
                <td className="p-3"><input type="checkbox" checked={selectedIds.includes(ind.id)} onChange={() => toggleSelect(ind.id)} /></td>
                <td className="p-3 font-mono text-xs">{ind.indentNumber}</td>
                <td className="p-3 text-xs">{ind.branchName || "-"}</td>
                <td className="p-3">{ind.departmentName || "-"}</td>
                <td className="p-3">{ind.requestedBy}</td>
                <td className="p-3 text-xs">{ind.requestDate}</td>
                <td className="p-3"><span className={`text-xs px-1.5 py-0.5 rounded ${ind.priority === "urgent" ? "bg-red-100 text-red-700" : "bg-gray-100"}`}>{ind.priority}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex justify-end">
        <Button onClick={handleConsolidate} disabled={selectedIds.length < 2 || loading} size="sm">
          {loading ? "Consolidating..." : `Consolidate ${selectedIds.length} Indents`}
        </Button>
      </div>

      {consolidated && (
        <div className="border rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold">Consolidated Items from {consolidated.indentCount} indents</h4>
            <p className="text-xs text-muted-foreground">Indents: {consolidated.indentNumbers?.join(", ")}</p>
          </div>
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground">
              <th className="pb-2">Code</th><th className="pb-2">Item</th><th className="pb-2 text-right">Total Qty</th>
              <th className="pb-2">UoM</th><th className="pb-2 text-right">Unit Cost</th><th className="pb-2 text-right">Est. Total</th>
            </tr></thead>
            <tbody>
              {consolidated.items?.map((it: any) => (
                <tr key={it.itemId} className="border-b last:border-0">
                  <td className="py-2 font-mono text-xs">{it.itemCode}</td>
                  <td className="py-2">{it.itemName}</td>
                  <td className="py-2 text-right font-medium">{it.totalQty}</td>
                  <td className="py-2 text-muted-foreground">{it.unitOfMeasure}</td>
                  <td className="py-2 text-right">Rs {parseFloat(it.unitCost).toFixed(2)}</td>
                  <td className="py-2 text-right font-medium">Rs {(it.totalQty * parseFloat(it.unitCost)).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-end pt-2 border-t">
            <p className="text-sm font-medium">
              Estimated Total: Rs {consolidated.items?.reduce((s: number, it: any) => s + it.totalQty * parseFloat(it.unitCost), 0).toLocaleString()}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ────────── Purchase Orders Tab ──────────


export default IndentsTab;
