import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  Clock, Plus, Wifi, WifiOff, Fingerprint, ScanFace,
  Activity, Users, AlertTriangle, RefreshCw, Monitor,
  ArrowDownToLine, ArrowUpFromLine, ChevronRight
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend, LineChart, Line, CartesianGrid
} from "recharts";

const API = import.meta.env.VITE_API_URL || "/api";
function useFetch<T>(key: string[], url: string) {
  return useQuery<T>({ queryKey: key, queryFn: () => authFetch(`${API}${url}`).then(r => r.json()) });
}

const COLORS = ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"];

function StatusDot({ status }: { status: string }) {
  const color = status === "active" ? "bg-emerald-500" : status === "offline" ? "bg-red-500" : "bg-amber-500";
  return <span className={`inline-block w-2 h-2 rounded-full ${color}`} />;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    present: "bg-emerald-50 text-emerald-700 border-emerald-200",
    absent: "bg-red-50 text-red-700 border-red-200",
    late: "bg-amber-50 text-amber-700 border-amber-200",
    "half-day": "bg-orange-50 text-orange-700 border-orange-200",
    "on-leave": "bg-blue-50 text-blue-700 border-blue-200",
    active: "bg-emerald-50 text-emerald-700 border-emerald-200",
    offline: "bg-red-50 text-red-700 border-red-200",
    maintenance: "bg-amber-50 text-amber-700 border-amber-200",
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${styles[status] || "bg-gray-50 text-gray-700 border-gray-200"}`}>
      {status}
    </span>
  );
}

export default function AttendanceBiometricsTab() {
  const [view, setView] = useState<"dashboard" | "logs" | "shifts" | "devices">("dashboard");
  const today = new Date().toISOString().split("T")[0];
  const [dateFilter, setDateFilter] = useState(today);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 border-b pb-2">
        {(["dashboard", "shifts", "logs", "devices"] as const).map((v) => (
          <button key={v} onClick={() => setView(v)}
            className={`px-3 py-1.5 text-sm font-medium rounded transition-colors ${view === v ? "bg-primary text-white" : "text-muted-foreground hover:bg-muted"}`}>
            {v === "dashboard" ? "Real-time Dashboard" : v === "shifts" ? "Shift-wise Tracking" : v === "logs" ? "Biometric Logs" : "Device Management"}
          </button>
        ))}
        <div className="flex-1" />
        <Input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="w-44" />
      </div>

      {view === "dashboard" && <DashboardView date={dateFilter} />}
      {view === "shifts" && <ShiftView date={dateFilter} />}
      {view === "logs" && <LogsView date={dateFilter} />}
      {view === "devices" && <DevicesView />}
    </div>
  );
}

function DashboardView({ date }: { date: string }) {
  const { data: dash, isLoading } = useFetch<any>(["attendance-dashboard", date], `/hr/attendance-dashboard?date=${date}`);

  if (isLoading || !dash) return <div className="text-center py-12 text-muted-foreground">Loading dashboard...</div>;

  const statusData = [
    { name: "Present", value: dash.present, color: "#10b981" },
    { name: "Late", value: dash.late, color: "#f59e0b" },
    { name: "Absent", value: dash.absent, color: "#ef4444" },
    { name: "Half Day", value: dash.halfDay, color: "#f97316" },
    { name: "On Leave", value: dash.onLeave, color: "#3b82f6" },
    { name: "Not Marked", value: dash.notMarked, color: "#d1d5db" },
  ].filter(d => d.value > 0);

  const sourceData = (dash.sourceBreakdown || []).map((s: any) => ({
    name: s.source === "biometric" ? "Biometric" : s.source === "manual" ? "Manual" : "App",
    value: s.count,
  }));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-6 gap-3">
        <KpiCard label="Total Employees" value={dash.totalEmployees} icon={<Users className="h-4 w-4 text-blue-600" />} />
        <KpiCard label="Present" value={dash.present} icon={<Activity className="h-4 w-4 text-emerald-600" />} accent="text-emerald-700" />
        <KpiCard label="Late" value={dash.late} icon={<Clock className="h-4 w-4 text-amber-600" />} accent="text-amber-700" />
        <KpiCard label="Absent" value={dash.absent} icon={<AlertTriangle className="h-4 w-4 text-red-600" />} accent="text-red-700" />
        <KpiCard label="Attendance Rate" value={`${dash.attendanceRate}%`} icon={<Activity className="h-4 w-4 text-violet-600" />} accent="text-violet-700" />
        <KpiCard label="Biometric Punches" value={dash.biometricPunches} icon={<Fingerprint className="h-4 w-4 text-cyan-600" />} />
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div className="border rounded-lg p-4">
          <h4 className="text-sm font-semibold mb-3">Attendance Status</h4>
          <ResponsiveContainer width="100%" height={200}>
            <PieChart>
              <Pie data={statusData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={80} paddingAngle={2}>
                {statusData.map((d, i) => <Cell key={i} fill={d.color} />)}
              </Pie>
              <Tooltip />
              <Legend iconSize={8} wrapperStyle={{ fontSize: "11px" }} />
            </PieChart>
          </ResponsiveContainer>
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="text-sm font-semibold mb-3">Source Breakdown</h4>
          {sourceData.length > 0 ? (
            <ResponsiveContainer width="100%" height={200}>
              <PieChart>
                <Pie data={sourceData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={80} paddingAngle={2}>
                  {sourceData.map((_: any, i: number) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip />
                <Legend iconSize={8} wrapperStyle={{ fontSize: "11px" }} />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <div className="flex items-center justify-center h-[200px] text-sm text-muted-foreground">No source data</div>
          )}
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="text-sm font-semibold mb-3">Device Status</h4>
          <div className="space-y-4 pt-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2"><Monitor className="h-4 w-4 text-muted-foreground" /> Total Devices</div>
              <span className="text-lg font-bold">{dash.devices.total}</span>
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2"><Wifi className="h-4 w-4 text-emerald-600" /> Online</div>
              <span className="text-lg font-bold text-emerald-700">{dash.devices.active}</span>
            </div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2"><WifiOff className="h-4 w-4 text-red-600" /> Offline</div>
              <span className="text-lg font-bold text-red-700">{dash.devices.offline}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="border rounded-lg p-4">
          <h4 className="text-sm font-semibold mb-3">7-Day Attendance Trend</h4>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={dash.weeklyTrend || []}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis dataKey="date" tickFormatter={(v: string) => v.slice(5)} tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip />
              <Line type="monotone" dataKey="present" stroke="#10b981" strokeWidth={2} name="Present" dot={false} />
              <Line type="monotone" dataKey="late" stroke="#f59e0b" strokeWidth={2} name="Late" dot={false} />
              <Line type="monotone" dataKey="absent" stroke="#ef4444" strokeWidth={2} name="Absent" dot={false} />
              <Legend iconSize={8} wrapperStyle={{ fontSize: "11px" }} />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div className="border rounded-lg p-4">
          <h4 className="text-sm font-semibold mb-3">Shift-wise Summary</h4>
          {(dash.shiftBreakdown || []).length > 0 ? (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={dash.shiftBreakdown}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="shiftName" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="present" fill="#10b981" name="Present" radius={[2, 2, 0, 0]} />
                <Bar dataKey="late" fill="#f59e0b" name="Late" radius={[2, 2, 0, 0]} />
                <Bar dataKey="absent" fill="#ef4444" name="Absent" radius={[2, 2, 0, 0]} />
                <Legend iconSize={8} wrapperStyle={{ fontSize: "11px" }} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="flex items-center justify-center h-[220px] text-sm text-muted-foreground">No shift data</div>
          )}
        </div>
      </div>

      {(dash.departmentBreakdown || []).length > 0 && (
        <div className="border rounded-lg p-4">
          <h4 className="text-sm font-semibold mb-3">Department-wise Attendance</h4>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={dash.departmentBreakdown} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
              <XAxis type="number" tick={{ fontSize: 11 }} />
              <YAxis type="category" dataKey="departmentName" tick={{ fontSize: 11 }} width={120} />
              <Tooltip />
              <Bar dataKey="present" fill="#10b981" name="Present" stackId="a" />
              <Bar dataKey="late" fill="#f59e0b" name="Late" stackId="a" />
              <Bar dataKey="absent" fill="#ef4444" name="Absent" stackId="a" />
              <Legend iconSize={8} wrapperStyle={{ fontSize: "11px" }} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

function ShiftView({ date }: { date: string }) {
  const { data: rows = [], isLoading } = useFetch<any[]>(["attendance-by-shift", date], `/hr/attendance-by-shift?date=${date}`);
  const { data: shifts = [] } = useFetch<any[]>(["hr-shifts"], "/hr/shifts");

  const byShift: Record<string, { shiftName: string; start: string; end: string; night: boolean; employees: any[] }> = {};
  rows.forEach((r: any) => {
    const key = r.shiftName || "Unassigned";
    if (!byShift[key]) byShift[key] = { shiftName: key, start: r.shiftStart || "--", end: r.shiftEnd || "--", night: r.isNightShift || false, employees: [] };
    byShift[key].employees.push(r);
  });

  if (isLoading) return <div className="text-center py-12 text-muted-foreground">Loading...</div>;

  return (
    <div className="space-y-4">
      {Object.keys(byShift).length === 0 && (
        <div className="text-center py-12 text-muted-foreground border rounded-lg">No shift-wise attendance records for this date.</div>
      )}
      {shifts.map((shift: any) => {
        const group = byShift[shift.name];
        if (!group) return null;
        const presentCount = group.employees.filter((e: any) => e.status === "present").length;
        const lateCount = group.employees.filter((e: any) => e.status === "late").length;
        const absentCount = group.employees.filter((e: any) => e.status === "absent").length;
        return (
          <ShiftCard key={shift.id} shiftName={group.shiftName} start={group.start} end={group.end}
            night={group.night} employees={group.employees}
            presentCount={presentCount} lateCount={lateCount} absentCount={absentCount} />
        );
      })}
      {byShift["Unassigned"] && (
        <ShiftCard shiftName="Unassigned" start="--" end="--" night={false}
          employees={byShift["Unassigned"].employees}
          presentCount={byShift["Unassigned"].employees.filter((e: any) => e.status === "present").length}
          lateCount={byShift["Unassigned"].employees.filter((e: any) => e.status === "late").length}
          absentCount={byShift["Unassigned"].employees.filter((e: any) => e.status === "absent").length} />
      )}
    </div>
  );
}

function ShiftCard({ shiftName, start, end, night, employees, presentCount, lateCount, absentCount }: {
  shiftName: string; start: string; end: string; night: boolean; employees: any[];
  presentCount: number; lateCount: number; absentCount: number;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <div className="border rounded-lg">
      <div className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-muted/20" onClick={() => setExpanded(!expanded)}>
        <ChevronRight className={`h-4 w-4 transition-transform ${expanded ? "rotate-90" : ""}`} />
        <div className="flex items-center gap-2">
          <Clock className="h-4 w-4 text-muted-foreground" />
          <span className="font-semibold">{shiftName}</span>
          <span className="text-xs text-muted-foreground">({start} - {end})</span>
          {night && <span className="text-xs bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded">Night</span>}
        </div>
        <div className="flex-1" />
        <div className="flex gap-2 text-xs">
          <span className="px-2 py-1 rounded bg-emerald-50 text-emerald-700">{presentCount} present</span>
          <span className="px-2 py-1 rounded bg-amber-50 text-amber-700">{lateCount} late</span>
          <span className="px-2 py-1 rounded bg-red-50 text-red-700">{absentCount} absent</span>
        </div>
      </div>
      {expanded && (
        <div className="border-t">
          <table className="w-full text-sm">
            <thead><tr className="bg-muted/30 text-xs text-muted-foreground">
              <th className="text-left py-2 px-4 font-medium">Employee</th>
              <th className="text-left py-2 px-4 font-medium">Code</th>
              <th className="text-left py-2 px-4 font-medium">Department</th>
              <th className="text-left py-2 px-4 font-medium">Check In</th>
              <th className="text-left py-2 px-4 font-medium">Check Out</th>
              <th className="text-left py-2 px-4 font-medium">Source</th>
              <th className="text-right py-2 px-4 font-medium">Overtime</th>
              <th className="text-center py-2 px-4 font-medium">Status</th>
            </tr></thead>
            <tbody>
              {employees.map((e: any, i: number) => (
                <tr key={i} className="border-t hover:bg-muted/10">
                  <td className="py-2 px-4 font-medium">{e.employeeName}</td>
                  <td className="py-2 px-4 text-xs text-muted-foreground font-mono">{e.employeeCode}</td>
                  <td className="py-2 px-4 text-sm">{e.departmentName || "--"}</td>
                  <td className="py-2 px-4">{e.checkIn ? new Date(e.checkIn).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "--"}</td>
                  <td className="py-2 px-4">{e.checkOut ? new Date(e.checkOut).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "--"}</td>
                  <td className="py-2 px-4">
                    <span className="inline-flex items-center gap-1 text-xs">
                      {e.source === "biometric" ? <Fingerprint className="h-3 w-3" /> : e.source === "face" ? <ScanFace className="h-3 w-3" /> : null}
                      {e.source}
                    </span>
                  </td>
                  <td className="py-2 px-4 text-right text-xs">{parseFloat(e.overtime || "0") > 0 ? `${e.overtime}h` : "--"}</td>
                  <td className="py-2 px-4 text-center"><StatusBadge status={e.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function LogsView({ date }: { date: string }) {
  const [deviceFilter, setDeviceFilter] = useState("all");
  const { data: logs = [], isLoading } = useFetch<any[]>(
    ["biometric-logs", date, deviceFilter],
    `/hr/biometric-logs?date=${date}${deviceFilter !== "all" ? `&deviceId=${deviceFilter}` : ""}`
  );
  const { data: devices = [] } = useFetch<any[]>(["biometric-devices"], "/hr/biometric-devices");

  if (isLoading) return <div className="text-center py-12 text-muted-foreground">Loading...</div>;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <Select value={deviceFilter} onValueChange={setDeviceFilter}>
          <SelectTrigger className="w-52"><SelectValue placeholder="All Devices" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Devices</SelectItem>
            {devices.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">{logs.length} records</span>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2.5 px-3 font-medium">Time</th>
            <th className="text-left py-2.5 px-3 font-medium">Employee</th>
            <th className="text-left py-2.5 px-3 font-medium">Code</th>
            <th className="text-center py-2.5 px-3 font-medium">Punch</th>
            <th className="text-left py-2.5 px-3 font-medium">Device</th>
            <th className="text-left py-2.5 px-3 font-medium">Location</th>
            <th className="text-left py-2.5 px-3 font-medium">Mode</th>
            <th className="text-center py-2.5 px-3 font-medium">Temp</th>
            <th className="text-center py-2.5 px-3 font-medium">Processed</th>
          </tr></thead>
          <tbody>
            {logs.length === 0 && <tr><td colSpan={9} className="text-center py-8 text-muted-foreground">No biometric logs for this date.</td></tr>}
            {logs.map((l: any) => (
              <tr key={l.id} className="border-t hover:bg-muted/20">
                <td className="py-2.5 px-3 font-mono text-xs">{new Date(l.punchTime).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td>
                <td className="py-2.5 px-3 font-medium">{l.employeeName}</td>
                <td className="py-2.5 px-3 text-xs text-muted-foreground font-mono">{l.employeeCode}</td>
                <td className="py-2.5 px-3 text-center">
                  <span className={`inline-flex items-center gap-1 text-xs font-medium ${l.punchType === "in" ? "text-emerald-700" : "text-blue-700"}`}>
                    {l.punchType === "in" ? <ArrowDownToLine className="h-3 w-3" /> : <ArrowUpFromLine className="h-3 w-3" />}
                    {l.punchType.toUpperCase()}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-xs">{l.deviceName}</td>
                <td className="py-2.5 px-3 text-xs text-muted-foreground">{l.deviceLocation || "--"}</td>
                <td className="py-2.5 px-3">
                  <span className="inline-flex items-center gap-1 text-xs">
                    {l.verificationMode === "fingerprint" ? <Fingerprint className="h-3 w-3" /> : <ScanFace className="h-3 w-3" />}
                    {l.verificationMode}
                  </span>
                </td>
                <td className="py-2.5 px-3 text-center text-xs">{l.temperature ? `${l.temperature}°C` : "--"}</td>
                <td className="py-2.5 px-3 text-center">
                  {l.isProcessed ? <span className="text-emerald-600 text-xs">Yes</span> : <span className="text-amber-600 text-xs">Pending</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DevicesView() {
  const qc = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const { data: devices = [] } = useFetch<any[]>(["biometric-devices"], "/hr/biometric-devices");
  const { data: departments = [] } = useFetch<any[]>(["departments"], "/departments");

  const [form, setForm] = useState<any>({ deviceCode: "", name: "", type: "fingerprint", location: "", ipAddress: "", serialNumber: "" });

  const addMutation = useMutation({
    mutationFn: async (data: any) => {
      const r = await authFetch(`${API}/hr/biometric-devices`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, departmentId: data.departmentId ? parseInt(data.departmentId) : undefined }),
      });
      if (!r.ok) { const err = await r.json().catch(() => ({})); throw new Error(err.error || "Failed"); }
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["biometric-devices"] }); setShowAdd(false); setForm({ deviceCode: "", name: "", type: "fingerprint", location: "", ipAddress: "", serialNumber: "" }); },
  });

  const syncMutation = useMutation({
    mutationFn: async (id: number) => {
      const r = await authFetch(`${API}/hr/biometric-devices/${id}/sync`, { method: "POST" });
      if (!r.ok) throw new Error("Sync failed");
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["biometric-devices"] }); },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, status }: { id: number; status: string }) => {
      const r = await authFetch(`${API}/hr/biometric-devices/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!r.ok) throw new Error("Update failed");
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["biometric-devices"] }); },
  });

  const activeCount = devices.filter((d: any) => d.status === "active").length;
  const offlineCount = devices.filter((d: any) => d.status === "offline").length;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex gap-2 text-xs">
          <span className="px-2 py-1 rounded bg-emerald-50 text-emerald-700">Online: {activeCount}</span>
          <span className="px-2 py-1 rounded bg-red-50 text-red-700">Offline: {offlineCount}</span>
          <span className="px-2 py-1 rounded bg-gray-50 text-gray-700">Total: {devices.length}</span>
        </div>
        <div className="flex-1" />
        <Dialog open={showAdd} onOpenChange={setShowAdd}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Add Device</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Register Biometric Device</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Device Code *</Label><Input value={form.deviceCode} onChange={(e) => setForm({ ...form, deviceCode: e.target.value })} placeholder="BIO-XXX-01" /></div>
                <div><Label>Name *</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Main Gate Scanner" /></div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Type</Label>
                  <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="fingerprint">Fingerprint</SelectItem>
                      <SelectItem value="face">Face Recognition</SelectItem>
                      <SelectItem value="iris">Iris Scanner</SelectItem>
                      <SelectItem value="card">RFID Card</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div><Label>Department</Label>
                  <Select value={form.departmentId || ""} onValueChange={(v) => setForm({ ...form, departmentId: v })}>
                    <SelectTrigger><SelectValue placeholder="All / Common" /></SelectTrigger>
                    <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div><Label>Location</Label><Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="Main Gate - Ground Floor" /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>IP Address</Label><Input value={form.ipAddress} onChange={(e) => setForm({ ...form, ipAddress: e.target.value })} placeholder="192.168.1.100" /></div>
                <div><Label>Serial Number</Label><Input value={form.serialNumber} onChange={(e) => setForm({ ...form, serialNumber: e.target.value })} /></div>
              </div>
            </div>
            {addMutation.isError && <p className="text-sm text-red-600">{(addMutation.error as Error)?.message}</p>}
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.deviceCode || !form.name || addMutation.isPending}>
                {addMutation.isPending ? "Adding..." : "Register Device"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {devices.length === 0 && <div className="col-span-2 text-center py-8 text-muted-foreground border rounded-lg">No biometric devices registered.</div>}
        {devices.map((d: any) => (
          <div key={d.id} className="border rounded-lg p-4">
            <div className="flex items-start justify-between mb-2">
              <div className="flex items-center gap-2">
                <StatusDot status={d.status} />
                <span className="font-semibold">{d.name}</span>
              </div>
              <StatusBadge status={d.status} />
            </div>
            <div className="text-xs text-muted-foreground space-y-1">
              <div className="flex items-center gap-4">
                <span>Code: <span className="font-mono">{d.deviceCode}</span></span>
                <span>Type: {d.type === "fingerprint" ? "Fingerprint" : d.type === "face" ? "Face Recognition" : d.type === "iris" ? "Iris" : "RFID"}</span>
              </div>
              {d.location && <div>Location: {d.location}</div>}
              {d.departmentName && <div>Department: {d.departmentName}</div>}
              <div className="flex items-center gap-4">
                {d.ipAddress && <span>IP: {d.ipAddress}</span>}
                {d.serialNumber && <span>S/N: {d.serialNumber}</span>}
              </div>
              {d.lastSync && <div>Last Sync: {new Date(d.lastSync).toLocaleString()}</div>}
            </div>
            <div className="flex gap-2 mt-3">
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => syncMutation.mutate(d.id)}>
                <RefreshCw className="h-3 w-3 mr-1" /> Sync Now
              </Button>
              {d.status === "active" ? (
                <Button size="sm" variant="outline" className="h-7 text-xs text-red-600" onClick={() => toggleMutation.mutate({ id: d.id, status: "offline" })}>
                  <WifiOff className="h-3 w-3 mr-1" /> Disable
                </Button>
              ) : (
                <Button size="sm" variant="outline" className="h-7 text-xs text-emerald-600" onClick={() => toggleMutation.mutate({ id: d.id, status: "active" })}>
                  <Wifi className="h-3 w-3 mr-1" /> Enable
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function KpiCard({ label, value, icon, accent }: { label: string; value: string | number; icon: React.ReactNode; accent?: string }) {
  return (
    <div className="rounded-lg border bg-card p-3 flex items-center gap-2.5">
      <div className="p-1.5 rounded-full bg-muted/40">{icon}</div>
      <div>
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={`text-lg font-bold ${accent || ""}`}>{value}</div>
      </div>
    </div>
  );
}
