import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
};

const statusColor: Record<string, string> = {
  present: "bg-emerald-100 text-emerald-800", absent: "bg-red-100 text-red-800", late: "bg-amber-100 text-amber-800",
  half_day: "bg-orange-100 text-orange-800", left_early: "bg-yellow-100 text-yellow-800",
  on_leave: "bg-gray-100 text-gray-600", holiday: "bg-blue-100 text-blue-800",
  weekly_off: "bg-slate-100 text-slate-600", comp_off: "bg-purple-100 text-purple-800",
};

export default function AttendanceTab() {
  const [subView, setSubView] = useState("dashboard");
  return (
    <Tabs value={subView} onValueChange={setSubView}>
      <TabsList className="mb-4">
        <TabsTrigger value="dashboard">Live Dashboard</TabsTrigger>
        <TabsTrigger value="grid">Attendance Grid</TabsTrigger>
        <TabsTrigger value="absent-alerts">Absent Alerts</TabsTrigger>
        <TabsTrigger value="regularization">Regularization</TabsTrigger>
        <TabsTrigger value="staff-history">Staff History</TabsTrigger>
        <TabsTrigger value="biometric">Biometric Status</TabsTrigger>
        <TabsTrigger value="manual-entry">Manual Entry</TabsTrigger>
      </TabsList>
      <TabsContent value="dashboard"><AttendanceDashboard /></TabsContent>
      <TabsContent value="grid"><AttendanceGrid /></TabsContent>
      <TabsContent value="absent-alerts"><AbsentAlerts /></TabsContent>
      <TabsContent value="regularization"><RegularizationPanel /></TabsContent>
      <TabsContent value="staff-history"><StaffHistory /></TabsContent>
      <TabsContent value="biometric"><BiometricStatus /></TabsContent>
      <TabsContent value="manual-entry"><ManualEntry /></TabsContent>
    </Tabs>
  );
}

function AttendanceDashboard() {
  const [data, setData] = useState<any>(null);
  const load = () => apiFetch("/roster/attendance/dashboard").then(setData).catch(() => {});
  useEffect(() => { load(); }, []);

  if (!data) return <p className="text-sm text-gray-500">Loading...</p>;
  const s = data.summary;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Live Attendance -- {data.date}</h3>
        <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
      </div>
      <div className="grid grid-cols-3 md:grid-cols-6 gap-3">
        {[
          { label: "Scheduled", value: s.scheduled, color: "text-blue-700" },
          { label: "Present", value: s.present, color: "text-emerald-700" },
          { label: "Absent", value: s.absent, color: "text-red-700" },
          { label: "Late", value: s.late, color: "text-amber-700" },
          { label: "On Leave", value: s.onLeave, color: "text-gray-600" },
          { label: "On OT", value: s.onOT, color: "text-purple-700" },
        ].map(c => (
          <Card key={c.label}><CardContent className="p-4 text-center">
            <p className={`text-2xl font-bold ${c.color}`}>{c.value}</p>
            <p className="text-xs text-gray-500 mt-1">{c.label}</p>
          </CardContent></Card>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Late Today</CardTitle></CardHeader>
          <CardContent>
            {data.lateList.length === 0 ? <p className="text-xs text-gray-400">None</p> :
              <div className="space-y-1">{data.lateList.map((l: any) => (
                <div key={l.id} className="flex justify-between text-xs border-b py-1">
                  <span>{l.staff_name}</span><Badge variant="outline">{l.late_by_mins} min</Badge>
                </div>
              ))}</div>}
          </CardContent>
        </Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-red-700">Absent Today</CardTitle></CardHeader>
          <CardContent>
            {data.absentList.length === 0 ? <p className="text-xs text-gray-400">None</p> :
              <div className="space-y-1">{data.absentList.map((a: any) => (
                <div key={a.id} className="flex justify-between text-xs border-b py-1">
                  <span>{a.staff_name}</span>
                  <Badge variant={a.replacement_status === 'replacement_found' ? 'default' : 'destructive'} className="text-[10px]">
                    {a.replacement_status || 'no replacement'}
                  </Badge>
                </div>
              ))}</div>}
          </CardContent>
        </Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-sm text-purple-700">Overtime Today</CardTitle></CardHeader>
          <CardContent>
            {data.otList.length === 0 ? <p className="text-xs text-gray-400">None</p> :
              <div className="space-y-1">{data.otList.map((o: any) => (
                <div key={o.id} className="flex justify-between text-xs border-b py-1">
                  <span>{o.staff_name}</span><Badge variant="outline">{o.ot_hours} hrs</Badge>
                </div>
              ))}</div>}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function AttendanceGrid() {
  const [records, setRecords] = useState<any[]>([]);
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [statusFilter, setStatusFilter] = useState("");

  const load = () => {
    let url = `/roster/attendance?date=${date}`;
    if (statusFilter) url += `&status=${statusFilter}`;
    apiFetch(url).then(d => setRecords(d.records || [])).catch(() => {});
  };
  useEffect(() => { load(); }, [date, statusFilter]);

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div><Label>Date</Label><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></div>
        <div><Label>Status</Label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-36"><SelectValue placeholder="All" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              {Object.keys(statusColor).map(s => <SelectItem key={s} value={s}>{s.replace(/_/g, ' ')}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
      </div>
      <div className="border rounded-lg overflow-auto max-h-[500px]">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 sticky top-0"><tr>
            <th className="text-left p-2">Staff</th><th className="text-left p-2">Shift</th>
            <th className="text-left p-2">Scheduled</th><th className="text-left p-2">Check-in</th>
            <th className="text-left p-2">Check-out</th><th className="text-left p-2">Hours</th>
            <th className="text-left p-2">Status</th><th className="text-left p-2">Late</th>
            <th className="text-left p-2">OT</th>
          </tr></thead>
          <tbody>{records.map(r => (
            <tr key={r.id} className="border-t hover:bg-gray-50">
              <td className="p-2">{r.staff_name}</td>
              <td className="p-2"><Badge variant="outline" className="text-[10px]">{r.shift_code || '--'}</Badge></td>
              <td className="p-2 text-xs">{r.scheduled_checkin || '--'} - {r.scheduled_checkout || '--'}</td>
              <td className="p-2 text-xs">{r.actual_checkin_time ? new Date(r.actual_checkin_time).toLocaleTimeString() : '--'}</td>
              <td className="p-2 text-xs">{r.actual_checkout_time ? new Date(r.actual_checkout_time).toLocaleTimeString() : '--'}</td>
              <td className="p-2 text-xs">{r.actual_hours_worked || '--'}</td>
              <td className="p-2"><Badge className={`text-[10px] ${statusColor[r.attendance_status] || ''}`}>{r.attendance_status}</Badge></td>
              <td className="p-2 text-xs">{r.late_by_mins ? `${r.late_by_mins}m` : '--'}</td>
              <td className="p-2 text-xs">{r.ot_hours ? `${r.ot_hours}h` : '--'}</td>
            </tr>
          ))}</tbody>
        </table>
        {records.length === 0 && <p className="text-center text-sm text-gray-400 py-8">No attendance records for this date</p>}
      </div>
    </div>
  );
}

function AbsentAlerts() {
  const [replacements, setReplacements] = useState<any[]>([]);
  const [detecting, setDetecting] = useState(false);
  const [result, setResult] = useState<any>(null);

  const load = () => apiFetch("/roster/attendance/replacements").then(d => setReplacements(d.requests || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const detectAbsent = async () => {
    setDetecting(true);
    try {
      const r = await apiFetch("/roster/attendance/detect-absent", { method: "POST" });
      setResult(r);
      load();
    } catch (e: any) { setResult({ error: e.message }); }
    setDetecting(false);
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">Absent Detection & Replacement</h3>
        <Button onClick={detectAbsent} disabled={detecting}>{detecting ? "Detecting..." : "Run Absent Detection"}</Button>
      </div>
      {result && (
        <Card><CardContent className="p-3 text-sm">
          {result.error ? <p className="text-red-600">{result.error}</p> :
            <p>Detected {result.count} absent staff for {result.date}</p>}
        </CardContent></Card>
      )}
      <div className="border rounded-lg overflow-auto max-h-[400px]">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 sticky top-0"><tr>
            <th className="text-left p-2">Absent Staff</th><th className="text-left p-2">Date</th>
            <th className="text-left p-2">Shift</th><th className="text-left p-2">Status</th>
            <th className="text-left p-2">Suggested</th><th className="text-left p-2">Actions</th>
          </tr></thead>
          <tbody>{replacements.map(r => {
            let suggested: any[] = [];
            try { suggested = typeof r.suggested_replacements === 'string' ? JSON.parse(r.suggested_replacements) : (r.suggested_replacements || []); } catch { suggested = []; }
            return (
              <tr key={r.id} className="border-t hover:bg-gray-50">
                <td className="p-2">{r.absent_staff_name}</td>
                <td className="p-2 text-xs">{r.absent_date?.split('T')[0]}</td>
                <td className="p-2 text-xs">{r.shift_name || '--'}</td>
                <td className="p-2"><Badge variant={r.status === 'replacement_found' ? 'default' : 'destructive'} className="text-[10px]">{r.status}</Badge></td>
                <td className="p-2 text-xs">{suggested.length > 0 ? suggested.map((s: any) => s.name).join(', ') : 'None'}</td>
                <td className="p-2">
                  {r.status === 'open' && suggested.length > 0 && (
                    <Button size="sm" variant="outline" className="text-xs h-6" onClick={async () => {
                      await apiFetch(`/roster/attendance/replacements/${r.id}`, { method: "PUT", body: JSON.stringify({ action: 'confirm', replacement_staff_id: suggested[0].staff_id }) });
                      load();
                    }}>Assign {suggested[0].name}</Button>
                  )}
                </td>
              </tr>
            );
          })}</tbody>
        </table>
        {replacements.length === 0 && <p className="text-center text-sm text-gray-400 py-8">No replacement requests</p>}
      </div>
    </div>
  );
}

function RegularizationPanel() {
  const [requests, setRequests] = useState<any[]>([]);
  const load = () => apiFetch("/roster/attendance/regularization-pending").then(d => setRequests(d.requests || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  return (
    <div className="space-y-4">
      <h3 className="font-semibold">Pending Regularization Requests</h3>
      <div className="border rounded-lg overflow-auto max-h-[400px]">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 sticky top-0"><tr>
            <th className="text-left p-2">Staff</th><th className="text-left p-2">Date</th>
            <th className="text-left p-2">Current Status</th><th className="text-left p-2">Reason</th>
            <th className="text-left p-2">Actions</th>
          </tr></thead>
          <tbody>{requests.map(r => (
            <tr key={r.id} className="border-t hover:bg-gray-50">
              <td className="p-2">{r.staff_name}</td>
              <td className="p-2 text-xs">{r.attendance_date?.split('T')[0]}</td>
              <td className="p-2"><Badge className={`text-[10px] ${statusColor[r.attendance_status] || ''}`}>{r.attendance_status}</Badge></td>
              <td className="p-2 text-xs max-w-[200px] truncate">{r.regularization_reason}</td>
              <td className="p-2 flex gap-1">
                <Button size="sm" variant="outline" className="text-xs h-6" onClick={async () => {
                  await apiFetch(`/roster/attendance/${r.id}/regularize-approve`, { method: "PUT", body: JSON.stringify({ action: 'approve' }) });
                  load();
                }}>Approve</Button>
                <Button size="sm" variant="ghost" className="text-xs h-6 text-red-600" onClick={async () => {
                  await apiFetch(`/roster/attendance/${r.id}/regularize-approve`, { method: "PUT", body: JSON.stringify({ action: 'reject' }) });
                  load();
                }}>Reject</Button>
              </td>
            </tr>
          ))}</tbody>
        </table>
        {requests.length === 0 && <p className="text-center text-sm text-gray-400 py-8">No pending regularization requests</p>}
      </div>
    </div>
  );
}

function StaffHistory() {
  const [staffId, setStaffId] = useState("");
  const [month, setMonth] = useState(String(new Date().getMonth() + 1));
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [data, setData] = useState<any>(null);

  const load = () => {
    if (!staffId) return;
    apiFetch(`/roster/attendance/staff-history/${staffId}?month=${month}&year=${year}`).then(setData).catch(() => {});
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-3 items-end">
        <div><Label>Staff ID</Label><Input value={staffId} onChange={e => setStaffId(e.target.value)} placeholder="Enter staff ID" className="w-32" /></div>
        <div><Label>Month</Label>
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
            <SelectContent>{Array.from({ length: 12 }, (_, i) => <SelectItem key={i + 1} value={String(i + 1)}>{new Date(2000, i).toLocaleString('default', { month: 'short' })}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div><Label>Year</Label><Input value={year} onChange={e => setYear(e.target.value)} className="w-20" /></div>
        <Button onClick={load}>Load</Button>
      </div>

      {data && (
        <>
          <div className="grid grid-cols-5 md:grid-cols-11 gap-2">
            {[
              { label: "Present", value: data.summary.present, color: "text-emerald-700" },
              { label: "Absent", value: data.summary.absent, color: "text-red-700" },
              { label: "Late", value: data.summary.late, color: "text-amber-700" },
              { label: "Half Day", value: data.summary.halfDay, color: "text-orange-700" },
              { label: "Left Early", value: data.summary.leftEarly, color: "text-yellow-700" },
              { label: "Leave", value: data.summary.onLeave, color: "text-gray-600" },
              { label: "Holiday", value: data.summary.holiday, color: "text-blue-700" },
              { label: "Off", value: data.summary.weeklyOff, color: "text-slate-600" },
              { label: "Comp-Off", value: data.summary.compOff, color: "text-purple-700" },
              { label: "Total Hrs", value: data.summary.totalHours.toFixed(1), color: "text-gray-800" },
              { label: "OT Hrs", value: data.summary.otHours.toFixed(1), color: "text-purple-700" },
            ].map(c => (
              <div key={c.label} className="text-center border rounded p-2">
                <p className={`text-lg font-bold ${c.color}`}>{c.value}</p>
                <p className="text-[10px] text-gray-500">{c.label}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <div key={d} className="text-center text-xs font-medium text-gray-500 p-1">{d}</div>)}
            {(() => {
              const firstDay = new Date(Number(year), Number(month) - 1, 1).getDay();
              const daysInMonth = new Date(Number(year), Number(month), 0).getDate();
              const cells = [];
              for (let i = 0; i < firstDay; i++) cells.push(<div key={`empty-${i}`} />);
              for (let d = 1; d <= daysInMonth; d++) {
                const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
                const rec = (data.records as any[]).find(r => r.attendance_date?.split('T')[0] === dateStr);
                const bgClass = rec ? (statusColor[rec.attendance_status]?.split(' ')[0] || 'bg-gray-50') : 'bg-gray-50';
                cells.push(
                  <div key={d} className={`text-center text-xs p-1 rounded ${bgClass} border`} title={rec?.attendance_status || 'no record'}>
                    <span className="font-medium">{d}</span>
                    {rec && <p className="text-[9px] truncate">{rec.attendance_status}</p>}
                  </div>
                );
              }
              return cells;
            })()}
          </div>
        </>
      )}
    </div>
  );
}

function BiometricStatus() {
  const [devices, setDevices] = useState<any[]>([]);
  const load = () => apiFetch("/roster/attendance/biometric-status").then(d => setDevices(d.devices || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold">Biometric Device Status</h3>
        <Button variant="outline" size="sm" onClick={load}>Refresh</Button>
      </div>
      <div className="border rounded-lg overflow-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50"><tr>
            <th className="text-left p-2">Device ID</th><th className="text-left p-2">Location</th>
            <th className="text-left p-2">Last Punch</th><th className="text-left p-2">Unprocessed</th>
            <th className="text-left p-2">Status</th>
          </tr></thead>
          <tbody>{devices.map((d, i) => {
            const lastPunch = d.last_punch ? new Date(d.last_punch) : null;
            const isOffline = !lastPunch || (Date.now() - lastPunch.getTime()) > 3600000;
            return (
              <tr key={i} className="border-t hover:bg-gray-50">
                <td className="p-2 font-mono text-xs">{d.device_id}</td>
                <td className="p-2 text-xs">{d.device_location || '--'}</td>
                <td className="p-2 text-xs">{lastPunch ? lastPunch.toLocaleString() : '--'}</td>
                <td className="p-2"><Badge variant={parseInt(d.unprocessed) > 0 ? 'destructive' : 'default'} className="text-[10px]">{d.unprocessed}</Badge></td>
                <td className="p-2"><Badge variant={isOffline ? 'destructive' : 'default'} className="text-[10px]">{isOffline ? 'OFFLINE' : 'ONLINE'}</Badge></td>
              </tr>
            );
          })}</tbody>
        </table>
        {devices.length === 0 && <p className="text-center text-sm text-gray-400 py-8">No biometric devices registered</p>}
      </div>
    </div>
  );
}

function ManualEntry() {
  const [form, setForm] = useState({ staff_id: "", attendance_date: new Date().toISOString().split('T')[0], status: "present", checkin_time: "", checkout_time: "", hours_worked: "", reason: "" });
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  const submit = async () => {
    setError(""); setMsg("");
    try {
      await apiFetch("/roster/attendance/manual", {
        method: "POST",
        body: JSON.stringify({ ...form, staff_id: parseInt(form.staff_id), hours_worked: form.hours_worked ? parseFloat(form.hours_worked) : null, checkin_time: form.checkin_time || null, checkout_time: form.checkout_time || null }),
      });
      setMsg("Manual attendance entry saved");
    } catch (e: any) { setError(e.message); }
  };

  return (
    <div className="max-w-lg space-y-4">
      <h3 className="font-semibold">Manual Attendance Entry</h3>
      <p className="text-xs text-gray-500">For biometric failure, forgot to punch, or new joinee</p>
      <div className="grid gap-3">
        <div><Label>Staff ID</Label><Input value={form.staff_id} onChange={e => setForm({ ...form, staff_id: e.target.value })} /></div>
        <div><Label>Date</Label><Input type="date" value={form.attendance_date} onChange={e => setForm({ ...form, attendance_date: e.target.value })} /></div>
        <div><Label>Status</Label>
          <Select value={form.status} onValueChange={v => setForm({ ...form, status: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="present">Present</SelectItem><SelectItem value="absent">Absent</SelectItem>
              <SelectItem value="late">Late</SelectItem><SelectItem value="half_day">Half Day</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><Label>Check-in Time</Label><Input type="datetime-local" value={form.checkin_time} onChange={e => setForm({ ...form, checkin_time: e.target.value })} /></div>
          <div><Label>Check-out Time</Label><Input type="datetime-local" value={form.checkout_time} onChange={e => setForm({ ...form, checkout_time: e.target.value })} /></div>
        </div>
        <div><Label>Hours Worked</Label><Input value={form.hours_worked} onChange={e => setForm({ ...form, hours_worked: e.target.value })} placeholder="Auto-calculated if times provided" /></div>
        <div><Label>Reason (mandatory)</Label><Input value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Biometric failure" /></div>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {msg && <p className="text-sm text-emerald-600">{msg}</p>}
      <Button onClick={submit}>Save Manual Entry</Button>
    </div>
  );
}
