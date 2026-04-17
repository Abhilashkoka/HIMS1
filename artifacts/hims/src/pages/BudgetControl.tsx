import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  Wallet, LayoutDashboard, FileText, BarChart3, AlertTriangle,
  CheckCircle, XCircle, Clock, Plus, Save, IndianRupee,
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell,
  PieChart, Pie,
} from "recharts";

const API = import.meta.env.VITE_API_URL || "/api";

function useFetch<T>(key: string[], url: string) {
  return useQuery<T>({ queryKey: key, queryFn: () => authFetch(`${API}${url}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }) });
}

const BUDGET_HEADS = ["Pharmaceuticals", "Surgical Consumables", "Capital Assets", "Maintenance", "General Stores"];
const COLORS = ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed"];
const MONTH_NAMES = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"];

const fmtCurrency = (v: string | number) => {
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (isNaN(n)) return "0";
  if (n >= 10000000) return `${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `${(n / 100000).toFixed(2)} L`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toFixed(2);
};

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    pending: "bg-yellow-100 text-yellow-700",
    approved: "bg-green-100 text-green-700",
    rejected: "bg-red-100 text-red-700",
    ok: "bg-green-100 text-green-700",
    warning: "bg-yellow-100 text-yellow-700",
    blocked: "bg-red-100 text-red-700",
  };
  return <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${map[status] || "bg-gray-100 text-gray-700"}`}>{status}</span>;
}

function GaugeChart({ label, value, max, pct }: { label: string; value: number; max: number; pct: number }) {
  const color = pct > 90 ? "#dc2626" : pct > 75 ? "#d97706" : "#16a34a";
  const bgColor = pct > 90 ? "bg-red-50 border-red-200" : pct > 75 ? "bg-yellow-50 border-yellow-200" : "bg-green-50 border-green-200";
  const displayPct = Math.min(pct, 100);

  return (
    <div className={`rounded-lg border p-4 ${bgColor}`}>
      <h4 className="text-sm font-medium mb-3 truncate">{label}</h4>
      <div className="flex items-center justify-center mb-3">
        <div className="relative w-24 h-24">
          <svg viewBox="0 0 100 100" className="w-full h-full">
            <circle cx="50" cy="50" r="40" fill="none" stroke="#e5e7eb" strokeWidth="8" />
            <circle
              cx="50" cy="50" r="40" fill="none"
              stroke={color} strokeWidth="8"
              strokeDasharray={`${displayPct * 2.51} ${251 - displayPct * 2.51}`}
              strokeDashoffset="62.75"
              strokeLinecap="round"
              transform="rotate(-90 50 50)"
            />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-lg font-bold" style={{ color }}>{pct.toFixed(0)}%</span>
          </div>
        </div>
      </div>
      <div className="text-center space-y-1">
        <p className="text-xs text-muted-foreground">
          ₹{fmtCurrency(value)} / ₹{fmtCurrency(max)}
        </p>
        <p className="text-xs font-medium" style={{ color }}>
          {pct > 100 ? "Over Budget" : pct > 90 ? "Critical" : pct > 75 ? "High" : "Normal"}
        </p>
      </div>
    </div>
  );
}

const tabs = [
  { value: "allocation", label: "Budget Allocation", icon: <Wallet className="h-3.5 w-3.5 mr-1" /> },
  { value: "dashboard", label: "Utilization Dashboard", icon: <LayoutDashboard className="h-3.5 w-3.5 mr-1" /> },
  { value: "revisions", label: "Revision Requests", icon: <FileText className="h-3.5 w-3.5 mr-1" /> },
  { value: "reports", label: "Reports", icon: <BarChart3 className="h-3.5 w-3.5 mr-1" /> },
];

function getCurrentFY() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  if (m >= 4) return `${y}-${(y + 1).toString().slice(2)}`;
  return `${y - 1}-${y.toString().slice(2)}`;
}

function AllocationTab({ fy, branchId }: { fy: string; branchId: string }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const branchParam = branchId ? `&branchId=${branchId}` : "";
  const { data: allocations, isLoading } = useFetch<any[]>(["budget-allocations", fy, branchId], `/budget/allocations?financialYear=${fy}${branchParam}`);
  const { data: departments } = useFetch<any[]>(["departments"], "/inventory/departments");
  const { data: branches } = useFetch<any[]>(["branches"], "/inventory/branches");

  const [gridData, setGridData] = useState<Record<string, Record<string, { id?: number; amount: string }>>>({});
  const [initialized, setInitialized] = useState(false);

  if (allocations && departments && !initialized) {
    const grid: Record<string, Record<string, { id?: number; amount: string }>> = {};
    for (const dept of departments) {
      grid[dept.id] = {};
      for (const head of BUDGET_HEADS) {
        grid[dept.id][head] = { amount: "0" };
      }
    }
    for (const alloc of allocations) {
      if (grid[alloc.departmentId]) {
        grid[alloc.departmentId][alloc.budgetHead] = {
          id: alloc.id,
          amount: alloc.allocatedAmount || "0",
        };
      }
    }
    setGridData(grid);
    setInitialized(true);
  }

  const saveMutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await authFetch(`${API}/budget/allocations/bulk`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Failed to save");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["budget-allocations"] });
      queryClient.invalidateQueries({ queryKey: ["budget-utilization"] });
      setInitialized(false);
    },
  });

  const handleSave = () => {
    const allocationsArr: any[] = [];
    for (const [deptId, heads] of Object.entries(gridData)) {
      for (const [head, val] of Object.entries(heads)) {
        if (parseFloat(val.amount) > 0 || val.id) {
          allocationsArr.push({
            id: val.id,
            departmentId: parseInt(deptId),
            financialYear: fy,
            budgetHead: head,
            allocatedAmount: val.amount,
            branchId: branchId ? parseInt(branchId) : null,
            approvedBy: user?.fullName || user?.username,
          });
        }
      }
    }
    saveMutation.mutate({ allocations: allocationsArr });
  };

  const updateCell = (deptId: string, head: string, value: string) => {
    setGridData(prev => ({
      ...prev,
      [deptId]: { ...prev[deptId], [head]: { ...prev[deptId]?.[head], amount: value } },
    }));
  };

  if (isLoading) return <div className="text-center py-12 text-muted-foreground">Loading allocations...</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Budget Allocation Grid</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Set annual budgets per department and budget head for FY {fy}</p>
        </div>
        <Button size="sm" onClick={handleSave} disabled={saveMutation.isPending}>
          <Save className="h-3.5 w-3.5 mr-1" />
          {saveMutation.isPending ? "Saving..." : "Save All"}
        </Button>
      </div>

      {saveMutation.isSuccess && (
        <div className="bg-green-50 border border-green-200 rounded-md p-3 text-sm text-green-700 flex items-center gap-2">
          <CheckCircle className="h-4 w-4" /> Budget allocations saved successfully.
        </div>
      )}

      <div className="border rounded-lg overflow-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/50 border-b">
              <th className="p-3 text-left text-xs font-medium text-muted-foreground min-w-[180px]">Department</th>
              {BUDGET_HEADS.map(h => (
                <th key={h} className="p-3 text-right text-xs font-medium text-muted-foreground min-w-[140px]">{h}</th>
              ))}
              <th className="p-3 text-right text-xs font-medium text-muted-foreground min-w-[120px]">Total</th>
            </tr>
          </thead>
          <tbody>
            {departments?.map(dept => {
              const deptData = gridData[dept.id] || {};
              const total = BUDGET_HEADS.reduce((s, h) => s + parseFloat(deptData[h]?.amount || "0"), 0);
              return (
                <tr key={dept.id} className="border-b last:border-0 hover:bg-muted/20">
                  <td className="p-3 text-xs font-medium">{dept.name}</td>
                  {BUDGET_HEADS.map(h => (
                    <td key={h} className="p-2">
                      <Input
                        type="number"
                        min="0"
                        step="1000"
                        className="text-right text-xs h-8"
                        value={deptData[h]?.amount || "0"}
                        onChange={e => updateCell(dept.id.toString(), h, e.target.value)}
                      />
                    </td>
                  ))}
                  <td className="p-3 text-right text-xs font-bold">₹{fmtCurrency(total)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="bg-muted/30 border-t-2">
              <td className="p-3 text-xs font-bold">Grand Total</td>
              {BUDGET_HEADS.map(h => {
                const colTotal = departments?.reduce((s: number, dept: any) => {
                  return s + parseFloat(gridData[dept.id]?.[h]?.amount || "0");
                }, 0) || 0;
                return <td key={h} className="p-3 text-right text-xs font-bold">₹{fmtCurrency(colTotal)}</td>;
              })}
              <td className="p-3 text-right text-xs font-bold">
                ₹{fmtCurrency(departments?.reduce((s: number, dept: any) => {
                  return s + BUDGET_HEADS.reduce((hs, h) => hs + parseFloat(gridData[dept.id]?.[h]?.amount || "0"), 0);
                }, 0) || 0)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function DashboardTab({ fy, branchId }: { fy: string; branchId: string }) {
  const branchParam = branchId ? `&branchId=${branchId}` : "";
  const { data, isLoading } = useFetch<any>(["budget-dashboard", fy, branchId], `/budget/dashboard?financialYear=${fy}${branchParam}`);

  if (isLoading) return <div className="text-center py-12 text-muted-foreground">Loading dashboard...</div>;
  if (!data) return <div className="text-center py-12 text-muted-foreground">No data available</div>;

  const gauges = (data.gaugeData || []).map((g: any) => ({
    label: g.department_name,
    value: parseFloat(g.total_utilized || "0"),
    max: parseFloat(g.total_budget || "0"),
    pct: parseFloat(g.utilization_pct || "0"),
  }));

  const monthData = MONTH_NAMES.map((name, idx) => {
    const monthNum = idx < 9 ? idx + 4 : idx - 8;
    const item = (data.monthlyTrend || []).find((m: any) => m.month === monthNum);
    return { name, spend: item ? parseFloat(item.total_spend) : 0 };
  });

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold mb-3">Department Budget Utilization</h3>
        {gauges.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-8">No budget allocations found for FY {fy}. Set up allocations first.</p>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {gauges.map((g: any) => (
              <GaugeChart key={g.label} {...g} />
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="border rounded-lg p-4">
          <h3 className="text-sm font-semibold mb-4">Monthly Spend Trend (FY {fy})</h3>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={monthData}>
              <XAxis dataKey="name" tick={{ fontSize: 10 }} />
              <YAxis tick={{ fontSize: 10 }} tickFormatter={(v) => `₹${fmtCurrency(v)}`} />
              <Tooltip formatter={(v: number) => `₹${fmtCurrency(v)}`} />
              <Bar dataKey="spend" fill="#2563eb" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="border rounded-lg p-4">
          <h3 className="text-sm font-semibold mb-4">Top 5 Expenses</h3>
          {(data.topItems || []).length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No utilization data yet</p>
          ) : (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                    <th className="p-2.5">Description</th>
                    <th className="p-2.5">Type</th>
                    <th className="p-2.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(data.topItems || []).map((item: any, idx: number) => (
                    <tr key={idx} className="border-b last:border-0 hover:bg-muted/20">
                      <td className="p-2.5 text-xs">{item.description || "-"}</td>
                      <td className="p-2.5 text-xs"><StatusBadge status={item.reference_type} /></td>
                      <td className="p-2.5 text-xs text-right font-medium">₹{fmtCurrency(item.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RevisionsTab({ fy, branchId }: { fy: string; branchId: string }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({ allocationId: "", requestedAmount: "", justification: "" });
  const branchParam = branchId ? `&branchId=${branchId}` : "";

  const { data: requests, isLoading } = useFetch<any[]>(["budget-revisions", fy], `/budget/revision-requests?financialYear=${fy}`);
  const { data: utilSummary } = useFetch<any[]>(["budget-utilization", fy, branchId], `/budget/utilization-summary?financialYear=${fy}${branchParam}`);

  const createMutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await authFetch(`${API}/budget/revision-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["budget-revisions"] });
      setShowForm(false);
      setFormData({ allocationId: "", requestedAmount: "", justification: "" });
    },
  });

  const approveMutation = useMutation({
    mutationFn: async ({ id, action }: { id: number; action: "approve" | "reject" }) => {
      const res = await authFetch(`${API}/budget/revision-requests/${id}/${action}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvedBy: user?.fullName || user?.username, remarks: action === "approve" ? "Approved" : "Rejected" }),
      });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["budget-revisions"] });
      queryClient.invalidateQueries({ queryKey: ["budget-allocations"] });
      queryClient.invalidateQueries({ queryKey: ["budget-utilization"] });
    },
  });

  const handleCreate = () => {
    const alloc = (utilSummary || []).find((a: any) => a.allocation_id === parseInt(formData.allocationId));
    if (!alloc) return;
    createMutation.mutate({
      allocationId: parseInt(formData.allocationId),
      requestedBy: user?.fullName || user?.username,
      currentAmount: alloc.effective_amount?.toString() || "0",
      requestedAmount: formData.requestedAmount,
      justification: formData.justification,
    });
  };

  const isAdmin = user?.role === "org_admin" || user?.role === "branch_admin";

  if (isLoading) return <div className="text-center py-12 text-muted-foreground">Loading...</div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Budget Revision Requests</h3>
          <p className="text-xs text-muted-foreground mt-0.5">Request and manage mid-year budget revisions</p>
        </div>
        <Button size="sm" onClick={() => setShowForm(true)}>
          <Plus className="h-3.5 w-3.5 mr-1" /> New Request
        </Button>
      </div>

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent>
          <DialogHeader><DialogTitle>Request Budget Revision</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="text-xs">Budget Allocation</Label>
              <Select value={formData.allocationId} onValueChange={v => setFormData(p => ({ ...p, allocationId: v }))}>
                <SelectTrigger className="text-xs"><SelectValue placeholder="Select allocation" /></SelectTrigger>
                <SelectContent>
                  {(utilSummary || []).map((a: any) => (
                    <SelectItem key={a.allocation_id} value={a.allocation_id.toString()} className="text-xs">
                      {a.department_name} - {a.budget_head} (Current: ₹{fmtCurrency(a.effective_amount)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Requested Amount (₹)</Label>
              <Input type="number" min="0" value={formData.requestedAmount} onChange={e => setFormData(p => ({ ...p, requestedAmount: e.target.value }))} />
            </div>
            <div>
              <Label className="text-xs">Justification</Label>
              <Textarea value={formData.justification} onChange={e => setFormData(p => ({ ...p, justification: e.target.value }))} rows={3} />
            </div>
            <Button size="sm" onClick={handleCreate} disabled={!formData.allocationId || !formData.requestedAmount || !formData.justification || createMutation.isPending}>
              {createMutation.isPending ? "Submitting..." : "Submit Request"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
              <th className="p-2.5">Department</th>
              <th className="p-2.5">Budget Head</th>
              <th className="p-2.5 text-right">Current</th>
              <th className="p-2.5 text-right">Requested</th>
              <th className="p-2.5">Justification</th>
              <th className="p-2.5">Requested By</th>
              <th className="p-2.5">Status</th>
              <th className="p-2.5">Remarks</th>
              {isAdmin && <th className="p-2.5">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {(requests || []).map((r: any) => (
              <tr key={r.id} className="border-b last:border-0 hover:bg-muted/20">
                <td className="p-2.5 text-xs font-medium">{r.department_name}</td>
                <td className="p-2.5 text-xs">{r.budget_head}</td>
                <td className="p-2.5 text-xs text-right">₹{fmtCurrency(r.current_amount)}</td>
                <td className="p-2.5 text-xs text-right font-medium">₹{fmtCurrency(r.requested_amount)}</td>
                <td className="p-2.5 text-xs max-w-[200px] truncate">{r.justification}</td>
                <td className="p-2.5 text-xs">{r.requested_by}</td>
                <td className="p-2.5"><StatusBadge status={r.status} /></td>
                <td className="p-2.5 text-xs">{r.remarks || "-"}</td>
                {isAdmin && (
                  <td className="p-2.5">
                    {r.status === "pending" && (
                      <div className="flex gap-1">
                        <Button size="sm" variant="outline" className="h-6 text-[10px] px-2 text-green-700 border-green-300"
                          onClick={() => approveMutation.mutate({ id: r.id, action: "approve" })}>
                          <CheckCircle className="h-3 w-3 mr-0.5" /> Approve
                        </Button>
                        <Button size="sm" variant="outline" className="h-6 text-[10px] px-2 text-red-700 border-red-300"
                          onClick={() => approveMutation.mutate({ id: r.id, action: "reject" })}>
                          <XCircle className="h-3 w-3 mr-0.5" /> Reject
                        </Button>
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
            {(!requests || requests.length === 0) && (
              <tr><td colSpan={9} className="p-4 text-center text-muted-foreground text-xs">No revision requests</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ReportsTab({ fy, branchId }: { fy: string; branchId: string }) {
  const [reportType, setReportType] = useState("budget-vs-actual");
  const branchParam = branchId ? `&branchId=${branchId}` : "";

  const { data: bvaData } = useFetch<any[]>(["report-bva", fy, branchId], `/budget/reports/budget-vs-actual?financialYear=${fy}${branchParam}`);
  const { data: overBudgetData } = useFetch<any[]>(["report-overbudget", fy, branchId], `/budget/reports/over-budget?financialYear=${fy}${branchParam}`);
  const { data: revisionHistory } = useFetch<any[]>(["report-revisions", fy], `/budget/reports/revision-history?financialYear=${fy}`);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button size="sm" variant={reportType === "budget-vs-actual" ? "default" : "outline"} onClick={() => setReportType("budget-vs-actual")} className="text-xs">
          Budget vs Actual
        </Button>
        <Button size="sm" variant={reportType === "over-budget" ? "default" : "outline"} onClick={() => setReportType("over-budget")} className="text-xs">
          Over-budget Departments
        </Button>
        <Button size="sm" variant={reportType === "revision-history" ? "default" : "outline"} onClick={() => setReportType("revision-history")} className="text-xs">
          Revision History
        </Button>
      </div>

      {reportType === "budget-vs-actual" && (
        <div>
          <h3 className="text-sm font-semibold mb-2">Budget vs Actual — FY {fy}</h3>
          <div className="border rounded-lg overflow-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Department</th>
                  <th className="p-2.5">Budget Head</th>
                  <th className="p-2.5 text-right">Allocated</th>
                  <th className="p-2.5 text-right">Effective</th>
                  <th className="p-2.5 text-right">Actual</th>
                  <th className="p-2.5 text-right">Variance</th>
                  <th className="p-2.5 text-right">Utilization %</th>
                </tr>
              </thead>
              <tbody>
                {(bvaData || []).map((r: any, idx: number) => {
                  const pct = parseFloat(r.utilization_pct || "0");
                  const variance = parseFloat(r.variance || "0");
                  return (
                    <tr key={idx} className="border-b last:border-0 hover:bg-muted/20">
                      <td className="p-2.5 text-xs font-medium">{r.department_name}</td>
                      <td className="p-2.5 text-xs">{r.budget_head}</td>
                      <td className="p-2.5 text-xs text-right">₹{fmtCurrency(r.allocated_amount)}</td>
                      <td className="p-2.5 text-xs text-right">₹{fmtCurrency(r.effective_amount)}</td>
                      <td className="p-2.5 text-xs text-right font-medium">₹{fmtCurrency(r.actual_amount)}</td>
                      <td className={`p-2.5 text-xs text-right font-medium ${variance < 0 ? "text-red-600" : "text-green-600"}`}>
                        ₹{fmtCurrency(Math.abs(variance))} {variance < 0 ? "↑" : "↓"}
                      </td>
                      <td className="p-2.5 text-right">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                          pct > 100 ? "bg-red-100 text-red-700" : pct > 90 ? "bg-yellow-100 text-yellow-700" : "bg-green-100 text-green-700"
                        }`}>{pct.toFixed(1)}%</span>
                      </td>
                    </tr>
                  );
                })}
                {(!bvaData || bvaData.length === 0) && (
                  <tr><td colSpan={7} className="p-4 text-center text-muted-foreground text-xs">No data</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reportType === "over-budget" && (
        <div>
          <h3 className="text-sm font-semibold mb-2">Over-budget Departments — FY {fy}</h3>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Department</th>
                  <th className="p-2.5">Budget Head</th>
                  <th className="p-2.5 text-right">Budget</th>
                  <th className="p-2.5 text-right">Actual</th>
                  <th className="p-2.5 text-right">Over By</th>
                  <th className="p-2.5 text-right">Utilization %</th>
                </tr>
              </thead>
              <tbody>
                {(overBudgetData || []).map((r: any, idx: number) => (
                  <tr key={idx} className="border-b last:border-0 hover:bg-red-50/30">
                    <td className="p-2.5 text-xs font-medium">{r.department_name}</td>
                    <td className="p-2.5 text-xs">{r.budget_head}</td>
                    <td className="p-2.5 text-xs text-right">₹{fmtCurrency(r.effective_amount)}</td>
                    <td className="p-2.5 text-xs text-right font-medium text-red-600">₹{fmtCurrency(r.actual_amount)}</td>
                    <td className="p-2.5 text-xs text-right font-bold text-red-600">₹{fmtCurrency(r.over_amount)}</td>
                    <td className="p-2.5 text-right">
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-700">
                        {parseFloat(r.utilization_pct).toFixed(1)}%
                      </span>
                    </td>
                  </tr>
                ))}
                {(!overBudgetData || overBudgetData.length === 0) && (
                  <tr><td colSpan={6} className="p-4 text-center text-green-600 text-xs">All departments are within budget</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reportType === "revision-history" && (
        <div>
          <h3 className="text-sm font-semibold mb-2">Budget Revision History — FY {fy}</h3>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-muted/50 text-left text-xs text-muted-foreground border-b">
                  <th className="p-2.5">Date</th>
                  <th className="p-2.5">Department</th>
                  <th className="p-2.5">Budget Head</th>
                  <th className="p-2.5">Requested By</th>
                  <th className="p-2.5 text-right">Previous</th>
                  <th className="p-2.5 text-right">Requested</th>
                  <th className="p-2.5">Justification</th>
                  <th className="p-2.5">Status</th>
                  <th className="p-2.5">Approved By</th>
                </tr>
              </thead>
              <tbody>
                {(revisionHistory || []).map((r: any) => (
                  <tr key={r.id} className="border-b last:border-0 hover:bg-muted/20">
                    <td className="p-2.5 text-xs">{r.created_at ? new Date(r.created_at).toLocaleDateString("en-IN") : "-"}</td>
                    <td className="p-2.5 text-xs font-medium">{r.department_name}</td>
                    <td className="p-2.5 text-xs">{r.budget_head}</td>
                    <td className="p-2.5 text-xs">{r.requested_by}</td>
                    <td className="p-2.5 text-xs text-right">₹{fmtCurrency(r.current_amount)}</td>
                    <td className="p-2.5 text-xs text-right font-medium">₹{fmtCurrency(r.requested_amount)}</td>
                    <td className="p-2.5 text-xs max-w-[200px] truncate">{r.justification}</td>
                    <td className="p-2.5"><StatusBadge status={r.status} /></td>
                    <td className="p-2.5 text-xs">{r.approved_by || "-"}</td>
                  </tr>
                ))}
                {(!revisionHistory || revisionHistory.length === 0) && (
                  <tr><td colSpan={9} className="p-4 text-center text-muted-foreground text-xs">No revision history</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default function BudgetControl() {
  const [activeTab, setActiveTab] = useState("allocation");
  const [fy, setFy] = useState(getCurrentFY());
  const [branchId, setBranchId] = useState("");

  const { data: branches } = useFetch<any[]>(["branches"], "/inventory/branches");
  const { data: financialYears } = useFetch<string[]>(["budget-fy"], "/budget/financial-years");

  return (
    <div className="p-6 max-w-[1400px] mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Wallet className="h-5 w-5" /> Budget Control
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Manage procurement budgets, track utilization, and review financial reports</p>
        </div>
        <div className="flex items-center gap-3">
          <div>
            <Label className="text-[10px] text-muted-foreground">Financial Year</Label>
            <Select value={fy} onValueChange={setFy}>
              <SelectTrigger className="w-[120px] h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(financialYears || [getCurrentFY()]).map(y => (
                  <SelectItem key={y} value={y} className="text-xs">{y}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-[10px] text-muted-foreground">Branch</Label>
            <Select value={branchId} onValueChange={setBranchId}>
              <SelectTrigger className="w-[160px] h-8 text-xs"><SelectValue placeholder="All Branches" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all" className="text-xs">All Branches</SelectItem>
                {(branches || []).map((b: any) => (
                  <SelectItem key={b.id} value={b.id.toString()} className="text-xs">{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      <div className="flex gap-1 border-b pb-0">
        {tabs.map(t => (
          <button
            key={t.value}
            onClick={() => setActiveTab(t.value)}
            className={`flex items-center px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
              activeTab === t.value
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground hover:border-muted-foreground/30"
            }`}
          >
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      <div>
        {activeTab === "allocation" && <AllocationTab fy={fy} branchId={branchId === "all" ? "" : branchId} />}
        {activeTab === "dashboard" && <DashboardTab fy={fy} branchId={branchId === "all" ? "" : branchId} />}
        {activeTab === "revisions" && <RevisionsTab fy={fy} branchId={branchId === "all" ? "" : branchId} />}
        {activeTab === "reports" && <ReportsTab fy={fy} branchId={branchId === "all" ? "" : branchId} />}
      </div>
    </div>
  );
}
