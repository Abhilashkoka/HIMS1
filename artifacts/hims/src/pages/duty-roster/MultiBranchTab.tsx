import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
};

export default function MultiBranchTab() {
  const [view, setView] = useState<"overview" | "staffing" | "cross-branch" | "compliance" | "payroll">("overview");
  const [overview, setOverview] = useState<any>(null);
  const [staffing, setStaffing] = useState<any>(null);
  const [crossBranchStaff, setCrossBranchStaff] = useState<any[]>([]);
  const [complianceSummary, setComplianceSummary] = useState<any>(null);
  const [payrollSummary, setPayrollSummary] = useState<any>(null);
  const [selectedBranch, setSelectedBranch] = useState("");
  const [staffingDate, setStaffingDate] = useState(new Date().toISOString().split("T")[0]);
  const [showAssignDialog, setShowAssignDialog] = useState(false);
  const [assignForm, setAssignForm] = useState<any>({ staff_id: "", target_branch_id: "", assignment_date: "", shift_id: "" });
  const [shifts, setShifts] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const now = new Date();
  const [compMonth, setCompMonth] = useState(String(now.getMonth() + 1));
  const [compYear, setCompYear] = useState(String(now.getFullYear()));
  const [payrollFrom, setPayrollFrom] = useState("");
  const [payrollTo, setPayrollTo] = useState("");

  const loadOverview = () => { setLoading(true); apiFetch("/roster/branch/overview").then(setOverview).catch(e => setError(e.message)).finally(() => setLoading(false)); };
  const loadStaffing = (branchId: string) => { apiFetch(`/roster/branch/${branchId}/staffing?date=${staffingDate}`).then(setStaffing).catch(e => setError(e.message)); };
  const loadCrossBranch = () => { apiFetch("/roster/branch/cross-branch-staff").then(d => setCrossBranchStaff(d.staff || [])).catch(e => setError(e.message)); };
  const loadCompliance = () => { apiFetch(`/roster/branch/compliance-summary?month=${compMonth}&year=${compYear}`).then(setComplianceSummary).catch(e => setError(e.message)); };
  const loadPayroll = () => { if (payrollFrom && payrollTo) apiFetch(`/roster/branch/payroll-summary?period_from=${payrollFrom}&period_to=${payrollTo}`).then(setPayrollSummary).catch(e => setError(e.message)); };

  useEffect(() => { loadOverview(); apiFetch("/roster/shifts").then(d => setShifts(d.shifts || [])).catch(() => {}); }, []);
  useEffect(() => { if (selectedBranch) loadStaffing(selectedBranch); }, [selectedBranch, staffingDate]);

  const toggleCrossBranch = async (staffId: number, val: boolean) => {
    try {
      await apiFetch(`/roster/branch/staff/${staffId}/cross-branch`, { method: "PUT", body: JSON.stringify({ can_cross_branch: val }) });
      loadCrossBranch();
    } catch (e: any) { setError(e.message); }
  };

  const submitCrossAssign = async () => {
    try {
      setError("");
      await apiFetch("/roster/branch/cross-assign", { method: "POST", body: JSON.stringify(assignForm) });
      setShowAssignDialog(false);
      setAssignForm({ staff_id: "", target_branch_id: "", assignment_date: "", shift_id: "" });
    } catch (e: any) { setError(e.message); }
  };

  const adequacyColor = (a: string) => a === "green" ? "bg-green-100 text-green-800" : a === "amber" ? "bg-yellow-100 text-yellow-800" : "bg-red-100 text-red-800";

  return (
    <div>
      <div className="flex gap-2 mb-4 flex-wrap">
        {(["overview", "staffing", "cross-branch", "compliance", "payroll"] as const).map(v => (
          <Button key={v} variant={view === v ? "default" : "outline"} size="sm" onClick={() => { setView(v); if (v === "cross-branch") loadCrossBranch(); if (v === "compliance") loadCompliance(); if (v === "payroll") loadPayroll(); }}>
            {v === "overview" ? "Branch Overview" : v === "staffing" ? "Staffing Adequacy" : v === "cross-branch" ? "Cross-Branch Staff" : v === "compliance" ? "Compliance Summary" : "Payroll Summary"}
          </Button>
        ))}
      </div>
      {error && <p className="text-sm text-red-600 mb-3">{error}</p>}

      {view === "overview" && (
        <div>
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-lg font-semibold">Multi-Branch Dashboard</h3>
            <Button size="sm" onClick={loadOverview} disabled={loading}>{loading ? "Loading..." : "Refresh"}</Button>
          </div>
          {overview && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {overview.branches.map((b: any) => (
                <Card key={b.branch_id} className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => { setSelectedBranch(String(b.branch_id)); setView("staffing"); }}>
                  <CardHeader className="pb-2"><CardTitle className="text-base">Branch {b.branch_id}</CardTitle></CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div><span className="text-muted-foreground">Staff:</span> <span className="font-medium">{b.staff_count}</span></div>
                      <div><span className="text-muted-foreground">Open Violations:</span> <Badge variant={b.open_violations > 0 ? "destructive" : "secondary"}>{b.open_violations}</Badge></div>
                      <div><span className="text-muted-foreground">Published:</span> <span className="font-medium">{b.periods?.published || 0}</span></div>
                      <div><span className="text-muted-foreground">Draft:</span> <span className="font-medium">{b.periods?.draft || 0}</span></div>
                    </div>
                    {b.departments?.length > 0 && (
                      <div className="mt-3 border-t pt-2">
                        <p className="text-xs text-muted-foreground mb-1">Departments:</p>
                        <div className="flex flex-wrap gap-1">
                          {b.departments.map((d: any, i: number) => (
                            <Badge key={i} variant="outline" className="text-xs">{d.department_name || `Dept ${d.department_id}`}: {d.staff_count}</Badge>
                          ))}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
          {overview && overview.branches.length === 0 && <p className="text-muted-foreground text-center py-8">No branch data available</p>}
        </div>
      )}

      {view === "staffing" && (
        <div>
          <div className="flex gap-3 mb-4 items-end">
            <div><Label>Branch</Label><Input value={selectedBranch} onChange={e => setSelectedBranch(e.target.value)} placeholder="Branch ID" /></div>
            <div><Label>Date</Label><Input type="date" value={staffingDate} onChange={e => setStaffingDate(e.target.value)} /></div>
            <Button size="sm" onClick={() => { if (selectedBranch) loadStaffing(selectedBranch); }}>Load</Button>
          </div>
          {staffing && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Department</th><th className="p-3 text-right">Total Staff</th><th className="p-3 text-right">On Duty</th><th className="p-3 text-right">Minimum</th><th className="p-3 text-right">Optimal</th><th className="p-3 text-center">Adequacy</th></tr></thead>
                <tbody>
                  {staffing.departments.map((d: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">{d.department_name || `Dept ${d.department_id}`}</td><td className="p-3 text-right">{d.total_staff}</td><td className="p-3 text-right">{d.on_duty}</td><td className="p-3 text-right">{d.min_staff_per_shift || "-"}</td><td className="p-3 text-right">{d.optimal_staff_per_shift || "-"}</td><td className="p-3 text-center"><Badge className={adequacyColor(d.adequacy)}>{d.adequacy}</Badge></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {view === "cross-branch" && (
        <div>
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-lg font-semibold">Cross-Branch Eligible Staff</h3>
            <Button size="sm" onClick={() => setShowAssignDialog(true)}>Cross-Assign Staff</Button>
          </div>
          {crossBranchStaff.length > 0 ? (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Name</th><th className="p-3 text-left">Department</th><th className="p-3 text-left">Home Branch</th><th className="p-3 text-center">Cross-Branch</th></tr></thead>
                <tbody>
                  {crossBranchStaff.map((s: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">{s.staff_name}</td><td className="p-3">{s.department_name}</td><td className="p-3">{s.branch_id}</td><td className="p-3 text-center"><Switch checked={s.can_cross_branch} onCheckedChange={v => toggleCrossBranch(s.staff_id, v)} /></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-muted-foreground text-center py-8">No cross-branch eligible staff. Enable cross-branch flag on staff profiles.</p>}
        </div>
      )}

      {view === "compliance" && (
        <div>
          <div className="flex gap-3 mb-4 items-end">
            <div><Label>Month</Label><Select value={compMonth} onValueChange={setCompMonth}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger><SelectContent>{Array.from({ length: 12 }, (_, i) => <SelectItem key={i + 1} value={String(i + 1)}>{new Date(2024, i).toLocaleString("default", { month: "long" })}</SelectItem>)}</SelectContent></Select></div>
            <div><Label>Year</Label><Input className="w-24" value={compYear} onChange={e => setCompYear(e.target.value)} /></div>
            <Button size="sm" onClick={loadCompliance}>Load</Button>
          </div>
          {complianceSummary && complianceSummary.branches?.length > 0 ? (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Branch</th><th className="p-3 text-right">Total Violations</th><th className="p-3 text-right">Critical</th><th className="p-3 text-right">Resolved</th><th className="p-3 text-right">Resolution Rate</th></tr></thead>
                <tbody>
                  {complianceSummary.branches.map((b: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">Branch {b.branch_id}</td><td className="p-3 text-right">{b.total_violations}</td><td className="p-3 text-right"><Badge variant="destructive">{b.critical}</Badge></td><td className="p-3 text-right">{b.resolved}</td><td className="p-3 text-right">{b.resolution_rate}%</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-muted-foreground text-center py-8">No compliance data for selected period</p>}
        </div>
      )}

      {view === "payroll" && (
        <div>
          <div className="flex gap-3 mb-4 items-end">
            <div><Label>Period From</Label><Input type="date" value={payrollFrom} onChange={e => setPayrollFrom(e.target.value)} /></div>
            <div><Label>Period To</Label><Input type="date" value={payrollTo} onChange={e => setPayrollTo(e.target.value)} /></div>
            <Button size="sm" onClick={loadPayroll}>Load</Button>
          </div>
          {payrollSummary && payrollSummary.branches?.length > 0 ? (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Branch</th><th className="p-3 text-right">Staff</th><th className="p-3 text-right">Total Hours</th><th className="p-3 text-right">Earnings</th><th className="p-3 text-right">Deductions</th><th className="p-3 text-right">Net</th></tr></thead>
                <tbody>
                  {payrollSummary.branches.map((b: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">Branch {b.branch_id}</td><td className="p-3 text-right">{b.staff_count}</td><td className="p-3 text-right">{Number(b.total_hours || 0).toFixed(1)}</td><td className="p-3 text-right">{Number(b.total_earnings || 0).toFixed(2)}</td><td className="p-3 text-right">{Number(b.total_deductions || 0).toFixed(2)}</td><td className="p-3 text-right font-medium">{Number(b.net_total || 0).toFixed(2)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-muted-foreground text-center py-8">No payroll data for selected period</p>}
        </div>
      )}

      <Dialog open={showAssignDialog} onOpenChange={setShowAssignDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cross-Branch Assignment</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Staff ID</Label><Input value={assignForm.staff_id} onChange={e => setAssignForm({ ...assignForm, staff_id: e.target.value })} placeholder="Staff member ID" /></div>
            <div><Label>Target Branch ID</Label><Input value={assignForm.target_branch_id} onChange={e => setAssignForm({ ...assignForm, target_branch_id: e.target.value })} placeholder="Branch to assign to" /></div>
            <div><Label>Assignment Date</Label><Input type="date" value={assignForm.assignment_date} onChange={e => setAssignForm({ ...assignForm, assignment_date: e.target.value })} /></div>
            <div><Label>Shift</Label>
              <Select value={assignForm.shift_id} onValueChange={v => setAssignForm({ ...assignForm, shift_id: v })}>
                <SelectTrigger><SelectValue placeholder="Select shift..." /></SelectTrigger>
                <SelectContent>{shifts.filter((s: any) => s.is_working_shift).map((s: any) => <SelectItem key={s.id} value={String(s.id)}>{s.shift_code} - {s.shift_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={submitCrossAssign}>Assign</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
