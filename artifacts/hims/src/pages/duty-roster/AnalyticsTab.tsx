import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
};

function KPIDashboard() {
  const [kpis, setKpis] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const load = () => { setLoading(true); apiFetch("/roster/analytics/dashboard").then(d => setKpis(d.kpis)).catch(() => {}).finally(() => setLoading(false)); };
  useEffect(() => { load(); }, []);

  if (!kpis) return <p className="text-center py-8 text-muted-foreground">Loading dashboard...</p>;

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h3 className="text-lg font-semibold">Real-Time KPIs</h3>
        <Button size="sm" variant="outline" onClick={load} disabled={loading}>Refresh</Button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <Card><CardContent className="pt-4 text-center"><p className="text-3xl font-bold">{kpis.attendanceRate}%</p><p className="text-sm text-muted-foreground">Attendance Rate</p><p className="text-xs">{kpis.presentCount}/{kpis.totalScheduled} present</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-3xl font-bold">{kpis.activeReplacements}</p><p className="text-sm text-muted-foreground">Active Replacements</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-3xl font-bold">{kpis.calloutsToday}</p><p className="text-sm text-muted-foreground">Callouts Today</p></CardContent></Card>
        <Card><CardContent className="pt-4 text-center"><p className="text-3xl font-bold">{kpis.pendingHandovers}</p><p className="text-sm text-muted-foreground">Pending Handovers</p>{kpis.pendingHandovers > 0 && <Badge variant="destructive" className="mt-1">Alert</Badge>}</CardContent></Card>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Card><CardContent className="pt-4"><p className="text-sm font-medium mb-2">Open Compliance Violations</p><p className="text-2xl font-bold">{kpis.openViolations}</p></CardContent></Card>
        <Card><CardContent className="pt-4"><p className="text-sm font-medium mb-2">Departments with Absences</p>{kpis.absentDepartments?.length > 0 ? <div className="flex flex-wrap gap-1">{kpis.absentDepartments.map((d: any, i: number) => <Badge key={i} variant="outline">{d.department_name || `Dept ${d.department_id}`}</Badge>)}</div> : <p className="text-muted-foreground text-sm">None</p>}</CardContent></Card>
      </div>
    </div>
  );
}

function OTTrend() {
  const [trend, setTrend] = useState<any[]>([]);
  const [months, setMonths] = useState("6");
  const load = () => { apiFetch(`/roster/analytics/ot-trend?months=${months}`).then(d => setTrend(d.trend || [])).catch(() => {}); };
  useEffect(() => { load(); }, []);

  const allDepts = [...new Set(trend.flatMap(t => t.departments.map((d: any) => d.department_name || `Dept ${d.department_id}`)))];
  const maxOT = Math.max(1, ...trend.flatMap(t => t.departments.map((d: any) => parseFloat(d.ot_hours || 0))));

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end">
        <div><Label>Months</Label><Select value={months} onValueChange={v => { setMonths(v); }}><SelectTrigger className="w-24"><SelectValue /></SelectTrigger><SelectContent>{[3,6,9,12].map(n => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent></Select></div>
        <Button size="sm" onClick={load}>Load</Button>
      </div>
      {trend.length > 0 && (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted"><tr><th className="p-3 text-left">Department</th>{trend.map((t, i) => <th key={i} className="p-3 text-right">{t.month}</th>)}</tr></thead>
            <tbody>
              {allDepts.map((dept, di) => (
                <tr key={di} className="border-t">
                  <td className="p-3 font-medium">{dept}</td>
                  {trend.map((t, ti) => {
                    const d = t.departments.find((x: any) => (x.department_name || `Dept ${x.department_id}`) === dept);
                    const hrs = parseFloat(d?.ot_hours || 0);
                    const pct = hrs / maxOT * 100;
                    return <td key={ti} className="p-3 text-right"><div className="flex items-center justify-end gap-2"><div className="w-16 bg-gray-100 rounded-full h-2"><div className="h-2 rounded-full bg-blue-500" style={{ width: `${pct}%` }}></div></div><span>{hrs.toFixed(1)}h</span></div></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {trend.length === 0 && <p className="text-center py-8 text-muted-foreground">No OT data available</p>}
    </div>
  );
}

function AbsenteeismReport() {
  const [data, setData] = useState<any>(null);
  const now = new Date();
  const [fromDate, setFromDate] = useState(new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split("T")[0]);
  const [toDate, setToDate] = useState(now.toISOString().split("T")[0]);
  const [threshold, setThreshold] = useState("3");

  const load = () => { apiFetch(`/roster/analytics/absenteeism?from_date=${fromDate}&to_date=${toDate}&threshold=${threshold}`).then(setData).catch(() => {}); };
  useEffect(() => { load(); }, []);

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end flex-wrap">
        <div><Label>From</Label><Input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} /></div>
        <div><Label>To</Label><Input type="date" value={toDate} onChange={e => setToDate(e.target.value)} /></div>
        <div><Label>Threshold</Label><Input type="number" className="w-20" value={threshold} onChange={e => setThreshold(e.target.value)} /></div>
        <Button size="sm" onClick={load}>Generate</Button>
      </div>
      {data && (
        <div className="space-y-6">
          <div>
            <h4 className="font-semibold mb-2">By Department</h4>
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Department</th><th className="p-3 text-right">Absent Days</th><th className="p-3 text-right">Total Records</th><th className="p-3 text-right">Rate</th></tr></thead>
                <tbody>
                  {data.byDepartment?.map((d: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">{d.department_name || `Dept ${d.department_id}`}</td><td className="p-3 text-right">{d.absent_count}</td><td className="p-3 text-right">{d.total_records}</td><td className="p-3 text-right"><Badge variant={parseFloat(d.absenteeism_rate) > 10 ? "destructive" : "secondary"}>{d.absenteeism_rate}%</Badge></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          {data.habitualAbsentees?.length > 0 && (
            <div>
              <h4 className="font-semibold mb-2">Habitual Absentees ({">="}{threshold} days)</h4>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-muted"><tr><th className="p-3 text-left">Staff</th><th className="p-3 text-right">Absent Days</th></tr></thead>
                  <tbody>
                    {data.habitualAbsentees.map((s: any, i: number) => (
                      <tr key={i} className="border-t"><td className="p-3">{s.staff_name || `Staff ${s.staff_id}`}</td><td className="p-3 text-right"><Badge variant="destructive">{s.absent_days}</Badge></td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div>
            <h4 className="font-semibold mb-2">Absence by Day of Week</h4>
            <div className="flex gap-2">{data.byDayOfWeek?.map((d: any, i: number) => (
              <Card key={i} className="flex-1 text-center"><CardContent className="pt-3 pb-3"><p className="text-lg font-bold">{d.count}</p><p className="text-xs text-muted-foreground">{d.day}</p></CardContent></Card>
            ))}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function NightShiftFairness() {
  const [data, setData] = useState<any>(null);
  const load = () => { apiFetch("/roster/analytics/night-shift-fairness").then(setData).catch(() => {}); };
  useEffect(() => { load(); }, []);

  return (
    <div>
      <Button size="sm" onClick={load} className="mb-4">Refresh</Button>
      {data && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-4">
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.fairnessMetrics.mean}</p><p className="text-sm text-muted-foreground">Mean Night Shifts</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.fairnessMetrics.stdDeviation}</p><p className="text-sm text-muted-foreground">Std Deviation</p><p className="text-xs">{data.fairnessMetrics.stdDeviation < 2 ? "Fair" : "Uneven"}</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.fairnessMetrics.totalStaff}</p><p className="text-sm text-muted-foreground">Staff with Night Shifts</p></CardContent></Card>
          </div>
          {data.highest && data.lowest && (
            <div className="grid grid-cols-2 gap-4">
              <Card><CardContent className="pt-4"><p className="text-sm text-muted-foreground">Highest</p><p className="font-medium">{data.highest.staff_name}</p><p className="text-lg font-bold">{data.highest.night_shifts} shifts</p></CardContent></Card>
              <Card><CardContent className="pt-4"><p className="text-sm text-muted-foreground">Lowest</p><p className="font-medium">{data.lowest.staff_name}</p><p className="text-lg font-bold">{data.lowest.night_shifts} shifts</p></CardContent></Card>
            </div>
          )}
          {data.staff?.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Staff</th><th className="p-3 text-right">Night Shifts (3 months)</th><th className="p-3">Distribution</th></tr></thead>
                <tbody>
                  {data.staff.map((s: any, i: number) => {
                    const max = parseInt(data.highest?.night_shifts || 1);
                    const pct = parseInt(s.night_shifts) / max * 100;
                    return <tr key={i} className="border-t"><td className="p-3">{s.staff_name}</td><td className="p-3 text-right">{s.night_shifts}</td><td className="p-3"><div className="w-full bg-gray-100 rounded-full h-3"><div className="h-3 rounded-full bg-indigo-500" style={{ width: `${pct}%` }}></div></div></td></tr>;
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function StaffingAdequacy() {
  const [data, setData] = useState<any>(null);
  const now = new Date();
  const [fromDate, setFromDate] = useState(now.toISOString().split("T")[0]);
  const [toDate, setToDate] = useState(new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().split("T")[0]);

  const load = () => { apiFetch(`/roster/analytics/staffing-adequacy?from_date=${fromDate}&to_date=${toDate}`).then(setData).catch(() => {}); };
  useEffect(() => { load(); }, []);

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end">
        <div><Label>From</Label><Input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} /></div>
        <div><Label>To</Label><Input type="date" value={toDate} onChange={e => setToDate(e.target.value)} /></div>
        <Button size="sm" onClick={load}>Generate</Button>
      </div>
      {data && (
        <div className="space-y-4">
          <Card><CardContent className="pt-4"><div className="flex gap-4"><div><p className="text-sm text-muted-foreground">Understaffed Shifts</p><p className="text-2xl font-bold">{data.understaffedCount}</p></div></div></CardContent></Card>
          {data.understaffed?.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Date</th><th className="p-3 text-left">Department</th><th className="p-3 text-left">Shift</th><th className="p-3 text-right">Scheduled</th><th className="p-3 text-right">Minimum</th><th className="p-3 text-right">Shortfall</th></tr></thead>
                <tbody>
                  {data.understaffed.map((u: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">{u.date}</td><td className="p-3">{u.department}</td><td className="p-3">{u.shift}</td><td className="p-3 text-right">{u.scheduled}</td><td className="p-3 text-right">{u.minimum}</td><td className="p-3 text-right"><Badge variant="destructive">-{u.shortfall}</Badge></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.understaffed?.length === 0 && <p className="text-center py-4 text-muted-foreground">All shifts adequately staffed</p>}
        </div>
      )}
    </div>
  );
}

function RosterSummary() {
  const [data, setData] = useState<any>(null);
  const [periods, setPeriods] = useState<any[]>([]);
  const [periodId, setPeriodId] = useState("");
  const [deptId, setDeptId] = useState("");

  useEffect(() => { apiFetch("/roster/periods").then(d => setPeriods(d.periods || [])).catch(() => {}); }, []);
  const load = () => { if (periodId) apiFetch(`/roster/analytics/roster-summary?period_id=${periodId}${deptId ? `&department_id=${deptId}` : ""}`).then(setData).catch(() => {}); };

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end">
        <div><Label>Period</Label><Select value={periodId} onValueChange={setPeriodId}><SelectTrigger className="w-48"><SelectValue placeholder="Select period..." /></SelectTrigger><SelectContent>{periods.map(p => <SelectItem key={p.id} value={String(p.id)}>{p.period_name}</SelectItem>)}</SelectContent></Select></div>
        <div><Label>Department (opt.)</Label><Input value={deptId} onChange={e => setDeptId(e.target.value)} placeholder="ID" className="w-24" /></div>
        <Button size="sm" onClick={load}>Generate</Button>
      </div>
      {data && data.grid?.length > 0 && (
        <div className="border rounded-lg overflow-auto max-h-[500px]">
          <table className="text-xs">
            <thead className="bg-muted sticky top-0"><tr><th className="p-2 text-left whitespace-nowrap">Staff</th>{data.dates.map((d: string, i: number) => <th key={i} className="p-2 text-center whitespace-nowrap">{d.slice(5)}</th>)}</tr></thead>
            <tbody>
              {data.grid.map((row: any, ri: number) => (
                <tr key={ri} className="border-t"><td className="p-2 whitespace-nowrap font-medium">{row.staff_name}</td>{row.shifts.map((s: any, si: number) => <td key={si} className="p-2 text-center"><span className="inline-block px-1 rounded text-xs" style={{ backgroundColor: s?.color || "transparent" }}>{s?.code || "-"}</span></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.grid?.length === 0 && <p className="text-center py-8 text-muted-foreground">No assignments found</p>}
    </div>
  );
}

function IndividualRoster() {
  const [data, setData] = useState<any>(null);
  const [staffId, setStaffId] = useState("");
  const now = new Date();
  const [month, setMonth] = useState(String(now.getMonth() + 1));
  const [year, setYear] = useState(String(now.getFullYear()));

  const load = () => { if (staffId) apiFetch(`/roster/analytics/individual-roster/${staffId}?month=${month}&year=${year}`).then(setData).catch(() => {}); };

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end flex-wrap">
        <div><Label>Staff ID</Label><Input value={staffId} onChange={e => setStaffId(e.target.value)} placeholder="Staff ID" className="w-24" /></div>
        <div><Label>Month</Label><Select value={month} onValueChange={setMonth}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger><SelectContent>{Array.from({ length: 12 }, (_, i) => <SelectItem key={i + 1} value={String(i + 1)}>{new Date(2024, i).toLocaleString("default", { month: "long" })}</SelectItem>)}</SelectContent></Select></div>
        <div><Label>Year</Label><Input className="w-24" value={year} onChange={e => setYear(e.target.value)} /></div>
        <Button size="sm" onClick={load}>Generate</Button>
      </div>
      {data && (
        <div className="space-y-4">
          <Card><CardHeader className="pb-2"><CardTitle className="text-base">{data.staff_name}</CardTitle></CardHeader><CardContent>
            <p className="text-sm text-muted-foreground mb-2">{data.period.from} to {data.period.to}</p>
            <div className="flex gap-2 flex-wrap">{Object.entries(data.shiftTotals || {}).map(([code, count]: any) => <Badge key={code} variant="outline">{code}: {count}</Badge>)}</div>
          </CardContent></Card>
          {data.assignments?.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Date</th><th className="p-3 text-left">Shift</th><th className="p-3 text-left">Time</th><th className="p-3 text-left">Type</th></tr></thead>
                <tbody>
                  {data.assignments.map((a: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">{new Date(a.assignment_date).toLocaleDateString()}</td><td className="p-3"><span className="inline-block px-2 py-0.5 rounded text-xs" style={{ backgroundColor: a.color_code || "#ddd" }}>{a.shift_code || a.shift_name}</span></td><td className="p-3 text-muted-foreground">{a.start_time || "-"} - {a.end_time || "-"}</td><td className="p-3">{a.assignment_type}</td></tr>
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

function OnCallPerformance() {
  const [data, setData] = useState<any>(null);
  const now = new Date();
  const [fromDate, setFromDate] = useState(new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split("T")[0]);
  const [toDate, setToDate] = useState(now.toISOString().split("T")[0]);

  const load = () => { apiFetch(`/roster/analytics/oncall-performance?from_date=${fromDate}&to_date=${toDate}`).then(setData).catch(() => {}); };
  useEffect(() => { load(); }, []);

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end">
        <div><Label>From</Label><Input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} /></div>
        <div><Label>To</Label><Input type="date" value={toDate} onChange={e => setToDate(e.target.value)} /></div>
        <Button size="sm" onClick={load}>Generate</Button>
      </div>
      {data && (
        <div className="space-y-6">
          {data.byDepartment?.length > 0 && (
            <div><h4 className="font-semibold mb-2">By Department</h4>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-muted"><tr><th className="p-3 text-left">Department</th><th className="p-3 text-right">Callouts</th><th className="p-3 text-right">Avg Response (min)</th><th className="p-3 text-right">Acknowledged</th></tr></thead>
                  <tbody>{data.byDepartment.map((d: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">{d.department_name || `Dept ${d.department_id}`}</td><td className="p-3 text-right">{d.callout_count}</td><td className="p-3 text-right">{d.avg_response_mins ? Number(d.avg_response_mins).toFixed(1) : "-"}</td><td className="p-3 text-right">{d.acknowledged_count}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          )}
          {data.byDoctor?.length > 0 && (
            <div><h4 className="font-semibold mb-2">By Doctor</h4>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-muted"><tr><th className="p-3 text-left">Doctor</th><th className="p-3 text-right">Callouts</th><th className="p-3 text-right">Avg Response (min)</th><th className="p-3 text-right">Escalated</th></tr></thead>
                  <tbody>{data.byDoctor.map((d: any, i: number) => (
                    <tr key={i} className="border-t"><td className="p-3">{d.staff_name}</td><td className="p-3 text-right">{d.callout_count}</td><td className="p-3 text-right">{d.avg_response_mins ? Number(d.avg_response_mins).toFixed(1) : "-"}</td><td className="p-3 text-right">{d.escalated_count > 0 ? <Badge variant="destructive">{d.escalated_count}</Badge> : "0"}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          )}
          {(!data.byDepartment?.length && !data.byDoctor?.length) && <p className="text-center py-8 text-muted-foreground">No on-call performance data</p>}
        </div>
      )}
    </div>
  );
}

function PreferenceFulfillment() {
  const [data, setData] = useState<any>(null);
  const [periods, setPeriods] = useState<any[]>([]);
  const [periodId, setPeriodId] = useState("");

  useEffect(() => { apiFetch("/roster/periods").then(d => setPeriods(d.periods || [])).catch(() => {}); }, []);
  const load = () => { if (periodId) apiFetch(`/roster/analytics/preference-fulfillment?period_id=${periodId}`).then(setData).catch(() => {}); };

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end">
        <div><Label>Period</Label><Select value={periodId} onValueChange={setPeriodId}><SelectTrigger className="w-48"><SelectValue placeholder="Select period..." /></SelectTrigger><SelectContent>{periods.map(p => <SelectItem key={p.id} value={String(p.id)}>{p.period_name}</SelectItem>)}</SelectContent></Select></div>
        <Button size="sm" onClick={load}>Generate</Button>
      </div>
      {data && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-4">
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.summary.totalPreferences}</p><p className="text-sm text-muted-foreground">Total Preferences</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.summary.fulfilled}</p><p className="text-sm text-muted-foreground">Fulfilled</p></CardContent></Card>
            <Card><CardContent className="pt-4 text-center"><p className="text-2xl font-bold">{data.summary.fulfillmentRate}%</p><p className="text-sm text-muted-foreground">Fulfillment Rate</p></CardContent></Card>
          </div>
          {data.byStaff?.length > 0 && (
            <div className="border rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Staff</th><th className="p-3 text-right">Total</th><th className="p-3 text-right">Fulfilled</th><th className="p-3 text-right">Rate</th></tr></thead>
                <tbody>{data.byStaff.map((s: any, i: number) => (
                  <tr key={i} className="border-t"><td className="p-3">{s.name}</td><td className="p-3 text-right">{s.total}</td><td className="p-3 text-right">{s.fulfilled}</td><td className="p-3 text-right"><Badge variant={s.rate >= 70 ? "secondary" : "destructive"}>{s.rate}%</Badge></td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PayrollComponentSummary() {
  const [data, setData] = useState<any>(null);
  const [periodFrom, setPeriodFrom] = useState("");
  const [periodTo, setPeriodTo] = useState("");

  const load = () => { if (periodFrom && periodTo) apiFetch(`/roster/analytics/payroll-summary?period_from=${periodFrom}&period_to=${periodTo}`).then(setData).catch(() => {}); };

  return (
    <div>
      <div className="flex gap-3 mb-4 items-end">
        <div><Label>Period From</Label><Input type="date" value={periodFrom} onChange={e => setPeriodFrom(e.target.value)} /></div>
        <div><Label>Period To</Label><Input type="date" value={periodTo} onChange={e => setPeriodTo(e.target.value)} /></div>
        <Button size="sm" onClick={load}>Generate</Button>
      </div>
      {data && (
        <div className="space-y-4">
          {data.overall && (
            <div className="grid grid-cols-3 md:grid-cols-7 gap-3">
              {[["Night", data.overall.night], ["Weekend", data.overall.weekend], ["Holiday", data.overall.holiday], ["OT", data.overall.ot], ["On-Call", data.overall.oncall], ["Deductions", data.overall.deductions], ["Net", data.overall.net]].map(([label, val]: any, i) => (
                <Card key={i}><CardContent className="pt-3 pb-3 text-center"><p className="text-sm font-bold">{Number(val || 0).toFixed(0)}</p><p className="text-xs text-muted-foreground">{label}</p></CardContent></Card>
              ))}
            </div>
          )}
          {data.byDepartment?.length > 0 && (
            <div className="border rounded-lg overflow-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted"><tr><th className="p-3 text-left">Department</th><th className="p-3 text-right">Staff</th><th className="p-3 text-right">Night</th><th className="p-3 text-right">Weekend</th><th className="p-3 text-right">Holiday</th><th className="p-3 text-right">OT</th><th className="p-3 text-right">On-Call</th><th className="p-3 text-right">Deductions</th><th className="p-3 text-right">Net</th></tr></thead>
                <tbody>{data.byDepartment.map((d: any, i: number) => (
                  <tr key={i} className="border-t"><td className="p-3">{d.department_name || `Dept ${d.department_id}`}</td><td className="p-3 text-right">{d.staff_count}</td><td className="p-3 text-right">{Number(d.night_allowance || 0).toFixed(0)}</td><td className="p-3 text-right">{Number(d.weekend_allowance || 0).toFixed(0)}</td><td className="p-3 text-right">{Number(d.holiday_allowance || 0).toFixed(0)}</td><td className="p-3 text-right">{Number(d.ot_amount || 0).toFixed(0)}</td><td className="p-3 text-right">{Number(d.oncall_amount || 0).toFixed(0)}</td><td className="p-3 text-right">{Number(d.deductions || 0).toFixed(0)}</td><td className="p-3 text-right font-medium">{Number(d.net_total || 0).toFixed(0)}</td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AnalyticsTab() {
  const [report, setReport] = useState("dashboard");

  const reports = [
    { id: "dashboard", label: "Dashboard" },
    { id: "roster-summary", label: "Roster Summary" },
    { id: "individual", label: "Individual Roster" },
    { id: "staffing", label: "Staffing Adequacy" },
    { id: "ot", label: "OT Analysis" },
    { id: "absenteeism", label: "Absenteeism" },
    { id: "night-shift", label: "Night Shift Fairness" },
    { id: "oncall", label: "On-Call Performance" },
    { id: "preferences", label: "Preference Fulfillment" },
    { id: "payroll", label: "Payroll Summary" },
  ];

  return (
    <div>
      <div className="flex gap-1.5 mb-4 flex-wrap">
        {reports.map(r => (
          <Button key={r.id} variant={report === r.id ? "default" : "outline"} size="sm" onClick={() => setReport(r.id)}>{r.label}</Button>
        ))}
      </div>
      {report === "dashboard" && <KPIDashboard />}
      {report === "roster-summary" && <RosterSummary />}
      {report === "individual" && <IndividualRoster />}
      {report === "staffing" && <StaffingAdequacy />}
      {report === "ot" && <OTTrend />}
      {report === "absenteeism" && <AbsenteeismReport />}
      {report === "night-shift" && <NightShiftFairness />}
      {report === "oncall" && <OnCallPerformance />}
      {report === "preferences" && <PreferenceFulfillment />}
      {report === "payroll" && <PayrollComponentSummary />}
    </div>
  );
}
