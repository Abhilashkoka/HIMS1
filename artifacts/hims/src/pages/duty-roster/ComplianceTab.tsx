import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
};

const severityColor: Record<string, string> = {
  critical: "bg-red-100 text-red-800", major: "bg-amber-100 text-amber-800", minor: "bg-yellow-100 text-yellow-800",
};
const violationStatusColor: Record<string, string> = {
  open: "bg-red-100 text-red-800", resolved: "bg-emerald-100 text-emerald-800",
  acknowledged: "bg-blue-100 text-blue-800", escalated: "bg-purple-100 text-purple-800",
};
const violationTypeLabels: Record<string, string> = {
  weekly_off_missing: "Weekly Off Missing", max_hours_exceeded: "Max Hours Exceeded",
  insufficient_rest: "Insufficient Rest", ot_without_approval: "OT Without Approval",
  night_shift_restriction_violation: "Night Shift Restriction", female_alone_night_shift: "Female Safety",
  consecutive_days_exceeded: "Consecutive Days Exceeded",
};

export default function ComplianceTab() {
  const [subView, setSubView] = useState("violations");
  return (
    <Tabs value={subView} onValueChange={setSubView}>
      <TabsList className="mb-4">
        <TabsTrigger value="violations">Violations</TabsTrigger>
        <TabsTrigger value="run-checks">Run Checks</TabsTrigger>
        <TabsTrigger value="report">Compliance Report</TabsTrigger>
      </TabsList>
      <TabsContent value="violations"><ViolationsList /></TabsContent>
      <TabsContent value="run-checks"><RunChecks /></TabsContent>
      <TabsContent value="report"><ComplianceReport /></TabsContent>
    </Tabs>
  );
}

function ViolationsList() {
  const [violations, setViolations] = useState<any[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [severityFilter, setSeverityFilter] = useState("");

  const load = () => {
    let url = '/roster/compliance/violations?';
    if (statusFilter) url += `status=${statusFilter}&`;
    if (severityFilter) url += `severity=${severityFilter}&`;
    apiFetch(url).then(d => setViolations(d.violations || [])).catch(() => {});
  };
  useEffect(() => { load(); }, [statusFilter, severityFilter]);

  const updateStatus = async (id: number, action: string) => {
    const notes = action === 'resolved' ? prompt('Resolution notes:') : null;
    await apiFetch(`/roster/compliance/violations/${id}`, { method: "PUT", body: JSON.stringify({ action, resolution_notes: notes }) });
    load();
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div><Label>Status</Label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-32"><SelectValue placeholder="All" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem><SelectItem value="open">Open</SelectItem>
              <SelectItem value="resolved">Resolved</SelectItem><SelectItem value="escalated">Escalated</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div><Label>Severity</Label>
          <Select value={severityFilter} onValueChange={setSeverityFilter}>
            <SelectTrigger className="w-32"><SelectValue placeholder="All" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem><SelectItem value="critical">Critical</SelectItem>
              <SelectItem value="major">Major</SelectItem><SelectItem value="minor">Minor</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
      </div>

      <div className="border rounded-lg overflow-auto max-h-[500px]">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 sticky top-0"><tr>
            <th className="text-left p-2">Date</th><th className="text-left p-2">Staff</th>
            <th className="text-left p-2">Type</th><th className="text-left p-2">Severity</th>
            <th className="text-left p-2">Description</th><th className="text-left p-2">Status</th>
            <th className="text-left p-2">Actions</th>
          </tr></thead>
          <tbody>{violations.map(v => (
            <tr key={v.id} className="border-t hover:bg-gray-50">
              <td className="p-2 text-xs">{v.violation_date?.split('T')[0]}</td>
              <td className="p-2">{v.staff_name}</td>
              <td className="p-2"><Badge variant="outline" className="text-[10px]">{violationTypeLabels[v.violation_type] || v.violation_type}</Badge></td>
              <td className="p-2"><Badge className={`text-[10px] ${severityColor[v.severity] || ''}`}>{v.severity}</Badge></td>
              <td className="p-2 text-xs max-w-[250px] truncate">{v.description}</td>
              <td className="p-2"><Badge className={`text-[10px] ${violationStatusColor[v.status] || ''}`}>{v.status}</Badge></td>
              <td className="p-2">
                {v.status === 'open' && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" className="text-xs h-6" onClick={() => updateStatus(v.id, 'resolved')}>Resolve</Button>
                    <Button size="sm" variant="outline" className="text-xs h-6" onClick={() => updateStatus(v.id, 'acknowledged')}>Ack</Button>
                    <Button size="sm" variant="ghost" className="text-xs h-6 text-red-600" onClick={() => updateStatus(v.id, 'escalated')}>Escalate</Button>
                  </div>
                )}
              </td>
            </tr>
          ))}</tbody>
        </table>
        {violations.length === 0 && <p className="text-center text-sm text-gray-400 py-8">No violations found</p>}
      </div>
    </div>
  );
}

function RunChecks() {
  const [fromDate, setFromDate] = useState(() => { const d = new Date(); d.setDate(1); return d.toISOString().split('T')[0]; });
  const [toDate, setToDate] = useState(new Date().toISOString().split('T')[0]);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<any>(null);

  const run = async () => {
    setRunning(true); setResult(null);
    try {
      const data = await apiFetch("/roster/compliance/run-checks", {
        method: "POST",
        body: JSON.stringify({ from_date: fromDate, to_date: toDate }),
      });
      setResult(data);
    } catch (e: any) { setResult({ error: e.message }); }
    setRunning(false);
  };

  return (
    <div className="space-y-4 max-w-2xl">
      <h3 className="font-semibold">Run Compliance Checks</h3>
      <p className="text-xs text-gray-500">Scans roster assignments for labour law violations in the specified date range.</p>
      <div className="flex gap-3 items-end">
        <div><Label>From</Label><Input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} /></div>
        <div><Label>To</Label><Input type="date" value={toDate} onChange={e => setToDate(e.target.value)} /></div>
        <Button onClick={run} disabled={running}>{running ? "Scanning..." : "Run Checks"}</Button>
      </div>

      {result && (
        <Card><CardContent className="p-4 space-y-3">
          {result.error ? <p className="text-red-600">{result.error}</p> : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="border rounded p-3 text-center">
                  <p className="text-2xl font-bold">{result.detected}</p>
                  <p className="text-xs text-gray-500">Total Violations Detected</p>
                </div>
                <div className="border rounded p-3 text-center">
                  <p className="text-2xl font-bold text-red-700">{result.newInserted}</p>
                  <p className="text-xs text-gray-500">New Violations Logged</p>
                </div>
              </div>

              {result.violations.length > 0 && (
                <div className="border rounded-lg overflow-auto max-h-[300px]">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-50 sticky top-0"><tr>
                      <th className="text-left p-2">Staff</th><th className="text-left p-2">Type</th>
                      <th className="text-left p-2">Severity</th><th className="text-left p-2">Description</th>
                    </tr></thead>
                    <tbody>{result.violations.map((v: any, i: number) => (
                      <tr key={i} className="border-t">
                        <td className="p-2">{v.staff_id}</td>
                        <td className="p-2"><Badge variant="outline" className="text-[9px]">{violationTypeLabels[v.violation_type] || v.violation_type}</Badge></td>
                        <td className="p-2"><Badge className={`text-[9px] ${severityColor[v.severity] || ''}`}>{v.severity}</Badge></td>
                        <td className="p-2 max-w-[300px] truncate">{v.description}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </CardContent></Card>
      )}
    </div>
  );
}

function ComplianceReport() {
  const [month, setMonth] = useState(String(new Date().getMonth() + 1));
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [report, setReport] = useState<any>(null);

  const load = () => apiFetch(`/roster/compliance/report?month=${month}&year=${year}`).then(setReport).catch(() => {});

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div><Label>Month</Label>
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
            <SelectContent>{Array.from({ length: 12 }, (_, i) => <SelectItem key={i + 1} value={String(i + 1)}>{new Date(2000, i).toLocaleString('default', { month: 'short' })}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div><Label>Year</Label><Input value={year} onChange={e => setYear(e.target.value)} className="w-20" /></div>
        <Button onClick={load}>Load Report</Button>
      </div>

      {report && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: "Total Violations", value: report.summary.totalViolations, color: "text-red-700" },
              { label: "Resolved", value: report.summary.resolvedViolations, color: "text-emerald-700" },
              { label: "Resolution Rate", value: `${report.summary.resolutionRate}%`, color: "text-blue-700" },
              { label: "Critical", value: report.summary.criticalViolations, color: "text-red-700" },
              { label: "Weekly Off Compliance", value: `${report.summary.weeklyOffComplianceRate}%`, color: "text-emerald-700" },
            ].map(c => (
              <Card key={c.label}><CardContent className="p-3 text-center">
                <p className={`text-xl font-bold ${c.color}`}>{c.value}</p>
                <p className="text-[10px] text-gray-500 mt-1">{c.label}</p>
              </CardContent></Card>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card><CardHeader className="pb-2"><CardTitle className="text-sm">By Violation Type</CardTitle></CardHeader>
              <CardContent>
                {report.byType.length === 0 ? <p className="text-xs text-gray-400">No violations</p> :
                  <div className="space-y-1">{report.byType.map((t: any, i: number) => (
                    <div key={i} className="flex justify-between text-xs border-b py-1">
                      <span>{violationTypeLabels[t.violation_type] || t.violation_type}</span>
                      <div className="flex gap-2">
                        <Badge className={`text-[9px] ${severityColor[t.severity] || ''}`}>{t.severity}</Badge>
                        <span className="font-medium">{t.cnt}</span>
                      </div>
                    </div>
                  ))}</div>}
              </CardContent>
            </Card>
            <Card><CardHeader className="pb-2"><CardTitle className="text-sm">By Department</CardTitle></CardHeader>
              <CardContent>
                {report.byDepartment.length === 0 ? <p className="text-xs text-gray-400">No violations</p> :
                  <div className="space-y-1">{report.byDepartment.map((d: any, i: number) => (
                    <div key={i} className="flex justify-between text-xs border-b py-1">
                      <span>{d.department_name || `Dept ${d.department_id}`}</span>
                      <div className="flex gap-2">
                        <span>{d.resolved}/{d.total} resolved</span>
                        <Badge variant="outline" className="text-[9px]">{Math.round((d.resolved / Math.max(d.total, 1)) * 100)}%</Badge>
                      </div>
                    </div>
                  ))}</div>}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
