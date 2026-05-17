import { authFetch } from "@/lib/authFetch";
import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import AttendanceTab from "./duty-roster/AttendanceTab";
import HandoverTab from "./duty-roster/HandoverTab";
import ComplianceTab from "./duty-roster/ComplianceTab";
import PayrollFeedTab from "./duty-roster/PayrollFeedTab";
import MultiBranchTab from "./duty-roster/MultiBranchTab";
import AnalyticsTab from "./duty-roster/AnalyticsTab";
import OptimizerTab from "./duty-roster/OptimizerTab";
import LocumTab from "./duty-roster/LocumTab";
import FatigueTab from "./duty-roster/FatigueTab";
import TemplatesTab from "./duty-roster/TemplatesTab";
import EmergencyTab from "./duty-roster/EmergencyTab";
import TrainingTab from "./duty-roster/TrainingTab";

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await authFetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
};

function ShiftMasterTab() {
  const [shifts, setShifts] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState<any>({ shift_code: "", shift_name: "", shift_type: "morning", start_time: "08:00", end_time: "14:00", duration_hours: 6, crosses_midnight: false, is_night_shift: false, is_working_shift: true, is_leave_type: false, is_oncall: false, night_allowance_amount: 0, weekend_allowance_amount: 0, holiday_allowance_amount: 0, color_code: "#3B82F6" });

  const load = () => apiFetch("/roster/shifts").then(d => setShifts(d.shifts || [])).catch(() => {});
  useEffect(() => { load(); }, []);

  const save = async () => {
    try {
      setError("");
      if (editId) {
        await apiFetch(`/roster/shifts/${editId}`, { method: "PUT", body: JSON.stringify(form) });
      } else {
        await apiFetch("/roster/shifts", { method: "POST", body: JSON.stringify(form) });
      }
      setShowForm(false); setEditId(null); load();
    } catch (e: any) { setError(e.message); }
  };

  const edit = (s: any) => {
    setForm({ shift_code: s.shift_code, shift_name: s.shift_name, shift_type: s.shift_type, start_time: s.start_time || "", end_time: s.end_time || "", duration_hours: s.duration_hours || 0, crosses_midnight: s.crosses_midnight, is_night_shift: s.is_night_shift, is_working_shift: s.is_working_shift, is_leave_type: s.is_leave_type, is_oncall: s.is_oncall, night_allowance_amount: s.night_allowance_amount || 0, weekend_allowance_amount: s.weekend_allowance_amount || 0, holiday_allowance_amount: s.holiday_allowance_amount || 0, color_code: s.color_code || "#3B82F6" });
    setEditId(s.id); setShowForm(true);
  };

  const shiftTypes = ["morning", "afternoon", "night", "long_day", "long_night", "split", "on_call", "general", "off", "leave", "comp_off", "maternity", "paternity", "training", "holiday", "extra_duty"];

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-lg font-semibold">Shift Master</h2>
        <Button onClick={() => { setForm({ shift_code: "", shift_name: "", shift_type: "morning", start_time: "08:00", end_time: "14:00", duration_hours: 6, crosses_midnight: false, is_night_shift: false, is_working_shift: true, is_leave_type: false, is_oncall: false, night_allowance_amount: 0, weekend_allowance_amount: 0, holiday_allowance_amount: 0, color_code: "#3B82F6" }); setEditId(null); setShowForm(true); }}>Add Shift</Button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
        {shifts.map((s: any) => (
          <Card key={s.id} className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => edit(s)}>
            <CardContent className="p-3">
              <div className="flex items-center gap-2 mb-1">
                <div className="w-8 h-8 rounded flex items-center justify-center text-white text-xs font-bold" style={{ backgroundColor: s.color_code || "#3B82F6" }}>{s.shift_code}</div>
                <span className="text-sm font-medium">{s.shift_name}</span>
              </div>
              <div className="text-xs text-muted-foreground">
                {s.start_time && s.end_time ? `${s.start_time?.slice(0,5)} - ${s.end_time?.slice(0,5)}` : s.is_leave_type ? "Leave" : "N/A"}
                {s.duration_hours ? ` (${s.duration_hours}h)` : ""}
              </div>
              <div className="flex gap-1 mt-1 flex-wrap">
                {s.is_night_shift && <Badge variant="secondary" className="text-[10px] px-1">Night</Badge>}
                {s.is_oncall && <Badge variant="outline" className="text-[10px] px-1">On-Call</Badge>}
                {s.is_leave_type && <Badge variant="outline" className="text-[10px] px-1">Leave</Badge>}
                {!s.is_active && <Badge variant="destructive" className="text-[10px] px-1">Inactive</Badge>}
              </div>
              {(s.night_allowance_amount > 0 || s.weekend_allowance_amount > 0 || s.holiday_allowance_amount > 0) && (
                <div className="text-[10px] text-muted-foreground mt-1">
                  {s.night_allowance_amount > 0 && `Night: INR ${s.night_allowance_amount} `}
                  {s.weekend_allowance_amount > 0 && `Wknd: INR ${s.weekend_allowance_amount} `}
                  {s.holiday_allowance_amount > 0 && `Hol: INR ${s.holiday_allowance_amount}`}
                </div>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editId ? "Edit Shift" : "Add Shift"}</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Shift Code</Label><Input value={form.shift_code} onChange={e => setForm({ ...form, shift_code: e.target.value })} /></div>
            <div><Label>Shift Name</Label><Input value={form.shift_name} onChange={e => setForm({ ...form, shift_name: e.target.value })} /></div>
            <div><Label>Type</Label>
              <Select value={form.shift_type} onValueChange={v => setForm({ ...form, shift_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{shiftTypes.map(t => <SelectItem key={t} value={t}>{t.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Color</Label><Input type="color" value={form.color_code} onChange={e => setForm({ ...form, color_code: e.target.value })} /></div>
            <div><Label>Start Time</Label><Input type="time" value={form.start_time} onChange={e => setForm({ ...form, start_time: e.target.value })} /></div>
            <div><Label>End Time</Label><Input type="time" value={form.end_time} onChange={e => setForm({ ...form, end_time: e.target.value })} /></div>
            <div><Label>Duration (hrs)</Label><Input type="number" value={form.duration_hours} onChange={e => setForm({ ...form, duration_hours: parseFloat(e.target.value) })} /></div>
            <div className="flex items-center gap-2 mt-6"><Switch checked={form.crosses_midnight} onCheckedChange={v => setForm({ ...form, crosses_midnight: v })} /><Label>Crosses Midnight</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.is_night_shift} onCheckedChange={v => setForm({ ...form, is_night_shift: v })} /><Label>Night Shift</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.is_working_shift} onCheckedChange={v => setForm({ ...form, is_working_shift: v })} /><Label>Working Shift</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.is_leave_type} onCheckedChange={v => setForm({ ...form, is_leave_type: v })} /><Label>Leave Type</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.is_oncall} onCheckedChange={v => setForm({ ...form, is_oncall: v })} /><Label>On-Call</Label></div>
            <div><Label>Night Allowance (INR)</Label><Input type="number" value={form.night_allowance_amount} onChange={e => setForm({ ...form, night_allowance_amount: parseFloat(e.target.value) })} /></div>
            <div><Label>Weekend Allowance (INR)</Label><Input type="number" value={form.weekend_allowance_amount} onChange={e => setForm({ ...form, weekend_allowance_amount: parseFloat(e.target.value) })} /></div>
            <div><Label>Holiday Allowance (INR)</Label><Input type="number" value={form.holiday_allowance_amount} onChange={e => setForm({ ...form, holiday_allowance_amount: parseFloat(e.target.value) })} /></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={save}>{editId ? "Update" : "Create"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DeptConfigTab() {
  const [configs, setConfigs] = useState<any[]>([]);
  const [shifts, setShifts] = useState<any[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState<any>({ department_id: "", shift_id: "", minimum_staff: 1, optimal_staff: 2, maximum_staff: 5, never_leave_unstaffed: false, require_senior_per_shift: false });

  const load = () => {
    apiFetch("/roster/dept-config").then(d => setConfigs(d.configs || [])).catch(() => {});
    apiFetch("/roster/shifts?is_active=true").then(d => setShifts(d.shifts || [])).catch(() => {});
    apiFetch("/roster/departments").then(d => setDepts(d.departments || d || [])).catch(() => setDepts([]));
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    try {
      setError("");
      await apiFetch("/roster/dept-config", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false); load();
    } catch (e: any) { setError(e.message); }
  };

  const getDeptName = (id: number) => depts.find((d: any) => d.id === id)?.name || `Dept ${id}`;

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-lg font-semibold">Department Shift Configuration</h2>
        <Button onClick={() => { setForm({ department_id: "", shift_id: "", minimum_staff: 1, optimal_staff: 2, maximum_staff: 5, never_leave_unstaffed: false, require_senior_per_shift: false }); setShowForm(true); }}>Add Config</Button>
      </div>
      <div className="rounded border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left">Department</th><th className="p-2 text-left">Shift</th><th className="p-2 text-center">Min</th><th className="p-2 text-center">Optimal</th><th className="p-2 text-center">Max</th><th className="p-2 text-center">Never Unstaff</th><th className="p-2 text-center">Senior Req</th></tr></thead>
          <tbody>
            {configs.map((c: any) => (
              <tr key={c.id} className="border-t hover:bg-muted/30">
                <td className="p-2">{getDeptName(c.department_id)}</td>
                <td className="p-2"><div className="flex items-center gap-1"><div className="w-3 h-3 rounded" style={{ backgroundColor: c.color_code || "#999" }}></div>{c.shift_name} ({c.shift_code})</div></td>
                <td className="p-2 text-center">{c.minimum_staff}</td>
                <td className="p-2 text-center">{c.optimal_staff}</td>
                <td className="p-2 text-center">{c.maximum_staff}</td>
                <td className="p-2 text-center">{c.never_leave_unstaffed ? "Yes" : "-"}</td>
                <td className="p-2 text-center">{c.require_senior_per_shift ? "Yes" : "-"}</td>
              </tr>
            ))}
            {!configs.length && <tr><td colSpan={7} className="p-4 text-center text-muted-foreground">No configurations. Add department shift rules to begin.</td></tr>}
          </tbody>
        </table>
      </div>
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Department Shift Config</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Department</Label>
              <Select value={String(form.department_id)} onValueChange={v => setForm({ ...form, department_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{depts.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Shift</Label>
              <Select value={String(form.shift_id)} onValueChange={v => setForm({ ...form, shift_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{shifts.filter((s: any) => s.is_working_shift).map((s: any) => <SelectItem key={s.id} value={String(s.id)}>{s.shift_name} ({s.shift_code})</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Minimum Staff</Label><Input type="number" value={form.minimum_staff} onChange={e => setForm({ ...form, minimum_staff: parseInt(e.target.value) })} /></div>
            <div><Label>Optimal Staff</Label><Input type="number" value={form.optimal_staff} onChange={e => setForm({ ...form, optimal_staff: parseInt(e.target.value) })} /></div>
            <div><Label>Maximum Staff</Label><Input type="number" value={form.maximum_staff} onChange={e => setForm({ ...form, maximum_staff: parseInt(e.target.value) })} /></div>
            <div className="flex items-center gap-2 mt-6"><Switch checked={form.never_leave_unstaffed} onCheckedChange={v => setForm({ ...form, never_leave_unstaffed: v })} /><Label>Never Leave Unstaffed</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.require_senior_per_shift} onCheckedChange={v => setForm({ ...form, require_senior_per_shift: v })} /><Label>Require Senior</Label></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={save}>Create</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CertificationsTab() {
  const [certs, setCerts] = useState<any[]>([]);
  const [staffCerts, setStaffCerts] = useState<any[]>([]);
  const [expiring, setExpiring] = useState<any[]>([]);
  const [view, setView] = useState<"master" | "staff" | "expiring">("master");
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ cert_code: "", cert_name: "", issuing_body: "", validity_years: "" });

  const [error, setError] = useState("");
  const load = () => {
    apiFetch("/roster/certifications").then(d => setCerts(d.certifications || [])).catch(() => {});
    apiFetch("/roster/staff-certifications").then(d => setStaffCerts(d.staffCertifications || [])).catch(() => {});
    apiFetch("/roster/staff-certifications/expiring?days=60").then(d => setExpiring(d.expiring || [])).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    try {
      setError("");
      await apiFetch("/roster/certifications", { method: "POST", body: JSON.stringify({ ...form, validity_years: form.validity_years ? parseInt(form.validity_years) : null }) });
      setShowForm(false); load();
    } catch (e: any) { setError(e.message); }
  };

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <div className="flex gap-2">
          <Button variant={view === "master" ? "default" : "outline"} size="sm" onClick={() => setView("master")}>Certification Types</Button>
          <Button variant={view === "staff" ? "default" : "outline"} size="sm" onClick={() => setView("staff")}>Staff Certifications</Button>
          <Button variant={view === "expiring" ? "default" : "outline"} size="sm" onClick={() => setView("expiring")}>
            Expiring Soon {expiring.length > 0 && <Badge variant="destructive" className="ml-1">{expiring.length}</Badge>}
          </Button>
        </div>
        {view === "master" && <Button onClick={() => { setForm({ cert_code: "", cert_name: "", issuing_body: "", validity_years: "" }); setShowForm(true); }}>Add Certification</Button>}
      </div>

      {view === "master" && (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50"><tr><th className="p-2 text-left">Code</th><th className="p-2 text-left">Name</th><th className="p-2 text-left">Issuing Body</th><th className="p-2 text-center">Validity</th><th className="p-2 text-center">Status</th></tr></thead>
            <tbody>
              {certs.map((c: any) => (
                <tr key={c.id} className="border-t hover:bg-muted/30">
                  <td className="p-2 font-mono">{c.cert_code}</td>
                  <td className="p-2">{c.cert_name}</td>
                  <td className="p-2 text-muted-foreground">{c.issuing_body || "-"}</td>
                  <td className="p-2 text-center">{c.validity_years ? `${c.validity_years} yr` : "Lifetime"}</td>
                  <td className="p-2 text-center"><Badge variant={c.is_active ? "default" : "secondary"}>{c.is_active ? "Active" : "Inactive"}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {view === "staff" && (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50"><tr><th className="p-2 text-left">Staff</th><th className="p-2 text-left">Certification</th><th className="p-2 text-left">Certificate #</th><th className="p-2 text-center">Expiry</th><th className="p-2 text-center">Status</th></tr></thead>
            <tbody>
              {staffCerts.map((sc: any) => {
                const isExpired = sc.expiry_date && new Date(sc.expiry_date) < new Date();
                const isExpiring = sc.expiry_date && !isExpired && new Date(sc.expiry_date) < new Date(Date.now() + 60 * 86400000);
                return (
                  <tr key={sc.id} className="border-t hover:bg-muted/30">
                    <td className="p-2">{sc.staff_name}</td>
                    <td className="p-2">{sc.cert_name} ({sc.cert_code})</td>
                    <td className="p-2 font-mono text-xs">{sc.certificate_number || "-"}</td>
                    <td className="p-2 text-center">{sc.expiry_date ? new Date(sc.expiry_date).toLocaleDateString("en-IN") : "N/A"}</td>
                    <td className="p-2 text-center"><Badge variant={isExpired ? "destructive" : isExpiring ? "secondary" : "default"}>{isExpired ? "Expired" : isExpiring ? "Expiring" : sc.status}</Badge></td>
                  </tr>
                );
              })}
              {!staffCerts.length && <tr><td colSpan={5} className="p-4 text-center text-muted-foreground">No staff certifications recorded yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {view === "expiring" && (
        <div>
          {!expiring.length && <p className="text-muted-foreground text-center py-8">No certifications expiring within 60 days.</p>}
          {expiring.map((e: any) => {
            const days = Math.ceil((new Date(e.expiry_date).getTime() - Date.now()) / 86400000);
            return (
              <Card key={e.id} className="mb-2">
                <CardContent className="p-3 flex justify-between items-center">
                  <div><span className="font-medium">{e.staff_name}</span> - {e.cert_name} ({e.cert_code})</div>
                  <Badge variant={days <= 15 ? "destructive" : days <= 30 ? "secondary" : "outline"}>
                    {days <= 0 ? "EXPIRED" : `${days} days left`}
                  </Badge>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Certification Type</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Code</Label><Input value={form.cert_code} onChange={e => setForm({ ...form, cert_code: e.target.value })} placeholder="e.g. BLS" /></div>
            <div><Label>Name</Label><Input value={form.cert_name} onChange={e => setForm({ ...form, cert_name: e.target.value })} placeholder="Basic Life Support" /></div>
            <div><Label>Issuing Body</Label><Input value={form.issuing_body} onChange={e => setForm({ ...form, issuing_body: e.target.value })} /></div>
            <div><Label>Validity (years, leave blank for lifetime)</Label><Input type="number" value={form.validity_years} onChange={e => setForm({ ...form, validity_years: e.target.value })} /></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={save}>Create</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function HolidayCalendarTab() {
  const [holidays, setHolidays] = useState<any[]>([]);
  const [year, setYear] = useState(new Date().getFullYear());
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<any>({ holiday_date: "", holiday_name: "", holiday_type: "hospital_declared", is_mandatory_off: false });

  const [error, setError] = useState("");
  const load = () => apiFetch(`/roster/holidays?year=${year}`).then(d => setHolidays(d.holidays || [])).catch(() => {});
  useEffect(() => { load(); }, [year]);

  const save = async () => {
    try {
      setError("");
      await apiFetch("/roster/holidays", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false); load();
    } catch (e: any) { setError(e.message); }
  };

  const remove = async (id: number) => {
    try { await apiFetch(`/roster/holidays/${id}`, { method: "DELETE" }); load(); } catch (e: any) { alert(e.message); }
  };

  const typeColors: Record<string, string> = { national: "bg-red-100 text-red-800", state: "bg-blue-100 text-blue-800", regional: "bg-green-100 text-green-800", hospital_declared: "bg-purple-100 text-purple-800" };

  const months = Array.from({ length: 12 }, (_, i) => i);

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">Holiday Calendar</h2>
          <div className="flex gap-1">
            <Button variant="outline" size="sm" onClick={() => setYear(y => y - 1)}>&lt;</Button>
            <span className="px-3 py-1 font-medium">{year}</span>
            <Button variant="outline" size="sm" onClick={() => setYear(y => y + 1)}>&gt;</Button>
          </div>
          <Badge variant="outline">{holidays.length} holidays</Badge>
        </div>
        <Button onClick={() => { setForm({ holiday_date: "", holiday_name: "", holiday_type: "hospital_declared", is_mandatory_off: false }); setShowForm(true); }}>Add Holiday</Button>
      </div>
      <div className="grid grid-cols-3 lg:grid-cols-4 gap-3">
        {months.map(m => {
          const monthHolidays = holidays.filter((h: any) => new Date(h.holiday_date).getMonth() === m);
          return (
            <Card key={m} className="overflow-hidden">
              <CardHeader className="p-2 bg-muted/50"><CardTitle className="text-sm">{new Date(year, m).toLocaleString("en-IN", { month: "long" })}</CardTitle></CardHeader>
              <CardContent className="p-2">
                {monthHolidays.length === 0 && <p className="text-xs text-muted-foreground">No holidays</p>}
                {monthHolidays.map((h: any) => (
                  <div key={h.id} className="flex justify-between items-start text-xs mb-1 group">
                    <div>
                      <span className="font-medium">{new Date(h.holiday_date).getDate()}</span>
                      <span className="ml-1">{h.holiday_name}</span>
                      <span className={`ml-1 px-1 rounded text-[10px] ${typeColors[h.holiday_type] || ""}`}>{h.holiday_type.replace(/_/g, " ")}</span>
                    </div>
                    <button onClick={() => remove(h.id)} className="text-red-400 hover:text-red-600 opacity-0 group-hover:opacity-100 text-xs">x</button>
                  </div>
                ))}
              </CardContent>
            </Card>
          );
        })}
      </div>
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add Holiday</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Date</Label><Input type="date" value={form.holiday_date} onChange={e => setForm({ ...form, holiday_date: e.target.value })} /></div>
            <div><Label>Holiday Name</Label><Input value={form.holiday_name} onChange={e => setForm({ ...form, holiday_name: e.target.value })} /></div>
            <div><Label>Type</Label>
              <Select value={form.holiday_type} onValueChange={v => setForm({ ...form, holiday_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="national">National</SelectItem>
                  <SelectItem value="state">State</SelectItem>
                  <SelectItem value="regional">Regional</SelectItem>
                  <SelectItem value="hospital_declared">Hospital Declared</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2"><Switch checked={form.is_mandatory_off} onCheckedChange={v => setForm({ ...form, is_mandatory_off: v })} /><Label>Mandatory Off</Label></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={save}>Add Holiday</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StaffProfilesTab() {
  const [profiles, setProfiles] = useState<any[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [users, setUsers] = useState<any[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [form, setForm] = useState<any>({ staff_id: "", department_id: "", designation: "", grade: "", role_type: "staff_nurse", employment_type: "permanent", max_shifts_per_week: 5, max_hours_per_week: 48, max_night_shifts_per_month: 10, is_pregnant: false, night_shift_restricted: false, can_be_cross_assigned: false });

  const [error, setError] = useState("");
  const load = () => {
    apiFetch("/roster/staff-profiles").then(d => setProfiles(d.profiles || [])).catch(() => {});
    apiFetch("/roster/users").then(d => setUsers(d.users || d || [])).catch(() => setUsers([]));
    apiFetch("/roster/departments").then(d => setDepts(d.departments || d || [])).catch(() => setDepts([]));
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    try {
      setError("");
      await apiFetch("/roster/staff-profiles", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false); load();
    } catch (e: any) { setError(e.message); }
  };

  const roleTypes = ["consultant", "resident", "senior_nurse", "staff_nurse", "technician", "pharmacist", "receptionist", "housekeeping", "security", "driver", "admin", "other"];
  const empTypes = ["permanent", "contractual", "visiting", "part_time", "locum", "trainee"];
  const getDeptName = (id: number) => depts.find((d: any) => d.id === id)?.name || `Dept ${id}`;

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-lg font-semibold">Staff Roster Profiles</h2>
        <Button onClick={() => { setForm({ staff_id: "", department_id: "", designation: "", grade: "", role_type: "staff_nurse", employment_type: "permanent", max_shifts_per_week: 5, max_hours_per_week: 48, max_night_shifts_per_month: 10, is_pregnant: false, night_shift_restricted: false, can_be_cross_assigned: false }); setShowForm(true); }}>Add Profile</Button>
      </div>
      <div className="rounded border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50"><tr><th className="p-2 text-left">Staff</th><th className="p-2 text-left">Department</th><th className="p-2 text-left">Role</th><th className="p-2 text-left">Employment</th><th className="p-2 text-center">Max Shifts/Wk</th><th className="p-2 text-center">Max Hrs/Wk</th><th className="p-2 text-center">Night Restrict</th><th className="p-2 text-center">Flags</th></tr></thead>
          <tbody>
            {profiles.map((p: any) => (
              <tr key={p.id} className="border-t hover:bg-muted/30">
                <td className="p-2 font-medium">{p.staff_name || `User #${p.staff_id}`}</td>
                <td className="p-2">{getDeptName(p.department_id)}</td>
                <td className="p-2">{p.role_type?.replace(/_/g, " ")}</td>
                <td className="p-2"><Badge variant="outline">{p.employment_type}</Badge></td>
                <td className="p-2 text-center">{p.max_shifts_per_week}</td>
                <td className="p-2 text-center">{p.max_hours_per_week}</td>
                <td className="p-2 text-center">{p.night_shift_restricted ? <Badge variant="destructive">Yes</Badge> : "-"}</td>
                <td className="p-2 text-center">
                  {p.is_pregnant && <Badge variant="secondary" className="mr-1">Pregnant</Badge>}
                  {p.can_be_cross_assigned && <Badge variant="outline" className="mr-1">Cross-Branch</Badge>}
                </td>
              </tr>
            ))}
            {!profiles.length && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No staff profiles yet. Add staff to enable roster planning.</td></tr>}
          </tbody>
        </table>
      </div>
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Add Staff Roster Profile</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Staff Member</Label>
              <Select value={String(form.staff_id)} onValueChange={v => setForm({ ...form, staff_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select staff..." /></SelectTrigger>
                <SelectContent>{users.map((u: any) => <SelectItem key={u.id} value={String(u.id)}>{u.full_name || u.username}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Department</Label>
              <Select value={String(form.department_id)} onValueChange={v => setForm({ ...form, department_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{depts.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Designation</Label><Input value={form.designation} onChange={e => setForm({ ...form, designation: e.target.value })} /></div>
            <div><Label>Grade</Label><Input value={form.grade} onChange={e => setForm({ ...form, grade: e.target.value })} /></div>
            <div>
              <Label>Role Type</Label>
              <Select value={form.role_type} onValueChange={v => setForm({ ...form, role_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{roleTypes.map(r => <SelectItem key={r} value={r}>{r.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Employment Type</Label>
              <Select value={form.employment_type} onValueChange={v => setForm({ ...form, employment_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{empTypes.map(e => <SelectItem key={e} value={e}>{e.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Max Shifts/Week</Label><Input type="number" value={form.max_shifts_per_week} onChange={e => setForm({ ...form, max_shifts_per_week: parseInt(e.target.value) })} /></div>
            <div><Label>Max Hours/Week</Label><Input type="number" value={form.max_hours_per_week} onChange={e => setForm({ ...form, max_hours_per_week: parseInt(e.target.value) })} /></div>
            <div><Label>Max Night Shifts/Month</Label><Input type="number" value={form.max_night_shifts_per_month} onChange={e => setForm({ ...form, max_night_shifts_per_month: parseInt(e.target.value) })} /></div>
            <div className="flex items-center gap-2 mt-6"><Switch checked={form.is_pregnant} onCheckedChange={v => setForm({ ...form, is_pregnant: v })} /><Label>Pregnant (declared)</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.night_shift_restricted} onCheckedChange={v => setForm({ ...form, night_shift_restricted: v })} /><Label>Night Shift Restricted</Label></div>
            <div className="flex items-center gap-2"><Switch checked={form.can_be_cross_assigned} onCheckedChange={v => setForm({ ...form, can_be_cross_assigned: v })} /><Label>Cross-Branch Eligible</Label></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={save}>Create Profile</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ConfigTab() {
  const [config, setConfig] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [saving, setSaving] = useState(false);

  const [error, setError] = useState("");
  const load = () => apiFetch("/roster/config").then(d => { setConfig(d); if (d) setForm(d); }).catch(() => {});
  useEffect(() => { load(); }, []);

  const save = async () => {
    try {
      setError(""); setSaving(true);
      await apiFetch("/roster/config", { method: "POST", body: JSON.stringify(form) });
      setSaving(false); load();
    } catch (e: any) { setError(e.message); setSaving(false); }
  };

  return (
    <div>
      <h2 className="text-lg font-semibold mb-4">Roster Configuration</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Scheduling Rules</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Roster Period</Label>
              <Select value={form.roster_period_type || "monthly"} onValueChange={v => setForm({ ...form, roster_period_type: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="weekly">Weekly</SelectItem><SelectItem value="fortnightly">Fortnightly</SelectItem><SelectItem value="monthly">Monthly</SelectItem></SelectContent>
              </Select>
            </div>
            <div><Label>Publish Before (days)</Label><Input type="number" value={form.publish_before_days ?? 7} onChange={e => setForm({ ...form, publish_before_days: parseInt(e.target.value) })} /></div>
            <div><Label>Minimum Rest Hours</Label><Input type="number" value={form.minimum_rest_hours ?? 12} onChange={e => setForm({ ...form, minimum_rest_hours: parseInt(e.target.value) })} /></div>
            <div><Label>Max Consecutive Night Shifts</Label><Input type="number" value={form.max_consecutive_night_shifts ?? 3} onChange={e => setForm({ ...form, max_consecutive_night_shifts: parseInt(e.target.value) })} /></div>
            <div><Label>Max Consecutive Working Days</Label><Input type="number" value={form.max_consecutive_working_days ?? 7} onChange={e => setForm({ ...form, max_consecutive_working_days: parseInt(e.target.value) })} /></div>
            <div><Label>Max Consecutive Weekends</Label><Input type="number" value={form.max_consecutive_weekends ?? 2} onChange={e => setForm({ ...form, max_consecutive_weekends: parseInt(e.target.value) })} /></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Attendance & Grace</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>Grace Period (mins)</Label><Input type="number" value={form.grace_period_minutes ?? 15} onChange={e => setForm({ ...form, grace_period_minutes: parseInt(e.target.value) })} /></div>
            <div><Label>Absent Alert After (mins)</Label><Input type="number" value={form.absent_alert_after_minutes ?? 30} onChange={e => setForm({ ...form, absent_alert_after_minutes: parseInt(e.target.value) })} /></div>
            <div><Label>Late Alert After (mins)</Label><Input type="number" value={form.late_alert_after_minutes ?? 30} onChange={e => setForm({ ...form, late_alert_after_minutes: parseInt(e.target.value) })} /></div>
            <div><Label>Night Shift Start</Label><Input type="time" value={form.night_shift_start_time?.slice(0, 5) || "22:00"} onChange={e => setForm({ ...form, night_shift_start_time: e.target.value })} /></div>
            <div><Label>Night Shift End</Label><Input type="time" value={form.night_shift_end_time?.slice(0, 5) || "06:00"} onChange={e => setForm({ ...form, night_shift_end_time: e.target.value })} /></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">On-Call & Swap Settings</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div><Label>On-Call Acknowledge Target (mins)</Label><Input type="number" value={form.oncall_acknowledge_target_mins ?? 30} onChange={e => setForm({ ...form, oncall_acknowledge_target_mins: parseInt(e.target.value) })} /></div>
            <div><Label>On-Call Arrive Target (mins)</Label><Input type="number" value={form.oncall_arrive_target_mins ?? 45} onChange={e => setForm({ ...form, oncall_arrive_target_mins: parseInt(e.target.value) })} /></div>
            <div><Label>On-Call Escalation (mins)</Label><Input type="number" value={form.oncall_escalation_mins ?? 15} onChange={e => setForm({ ...form, oncall_escalation_mins: parseInt(e.target.value) })} /></div>
            <div><Label>Swap Self-Approve (hrs before)</Label><Input type="number" value={form.swap_self_approve_hours ?? 24} onChange={e => setForm({ ...form, swap_self_approve_hours: parseInt(e.target.value) })} /></div>
            <div><Label>Swap Supervisor Approve (hrs)</Label><Input type="number" value={form.swap_supervisor_approve_hours ?? 4} onChange={e => setForm({ ...form, swap_supervisor_approve_hours: parseInt(e.target.value) })} /></div>
            <div><Label>Preference Submission Days Before</Label><Input type="number" value={form.preference_submission_days_before ?? 10} onChange={e => setForm({ ...form, preference_submission_days_before: parseInt(e.target.value) })} /></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Integrations</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between"><Label>Payroll Feed</Label><Switch checked={form.payroll_feed_enabled ?? false} onCheckedChange={v => setForm({ ...form, payroll_feed_enabled: v })} /></div>
            {form.payroll_feed_enabled && <div><Label>Payroll Feed Day</Label><Input type="number" min={1} max={28} value={form.payroll_feed_day ?? 1} onChange={e => setForm({ ...form, payroll_feed_day: parseInt(e.target.value) })} /></div>}
            <div className="flex items-center justify-between"><Label>Biometric Integration</Label><Switch checked={form.biometric_integration_enabled ?? false} onCheckedChange={v => setForm({ ...form, biometric_integration_enabled: v })} /></div>
            {form.biometric_integration_enabled && (
              <div>
                <Label>Device Type</Label>
                <Select value={form.biometric_device_type || ""} onValueChange={v => setForm({ ...form, biometric_device_type: v })}>
                  <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                  <SelectContent><SelectItem value="fingerprint">Fingerprint</SelectItem><SelectItem value="face">Face Recognition</SelectItem><SelectItem value="rfid">RFID</SelectItem><SelectItem value="manual">Manual</SelectItem></SelectContent>
                </Select>
              </div>
            )}
            <div className="flex items-center justify-between"><Label>Staff App</Label><Switch checked={form.staff_app_enabled ?? true} onCheckedChange={v => setForm({ ...form, staff_app_enabled: v })} /></div>
            <div className="flex items-center justify-between"><Label>Handover Module</Label><Switch checked={form.handover_module_enabled ?? true} onCheckedChange={v => setForm({ ...form, handover_module_enabled: v })} /></div>
          </CardContent>
        </Card>
      </div>
      {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
      <div className="mt-4"><Button onClick={save} disabled={saving}>{saving ? "Saving..." : "Save Configuration"}</Button></div>
    </div>
  );
}

function DashboardTab() {
  const [data, setData] = useState<any>(null);
  const [loadError, setLoadError] = useState<string>("");
  useEffect(() => {
    apiFetch("/roster/dashboard")
      .then((d) => { setData(d); setLoadError(""); })
      .catch((e: any) => setLoadError(e?.message || "Failed to load roster dashboard"));
  }, []);

  if (loadError) {
    const isBranchIssue = /no allowed branch/i.test(loadError);
    return (
      <Card>
        <CardContent className="p-6 text-center space-y-2">
          <p className="text-sm font-medium text-gray-800">
            {isBranchIssue ? "No branch selected" : "Couldn't load the roster dashboard"}
          </p>
          <p className="text-sm text-muted-foreground">
            {isBranchIssue
              ? "Your account isn't pinned to a branch yet. Pick a branch from the top-bar branch switcher, or ask an admin to assign one to your user."
              : loadError}
          </p>
        </CardContent>
      </Card>
    );
  }

  if (!data) return <div className="text-center py-8 text-muted-foreground">Loading...</div>;

  return (
    <div>
      <h2 className="text-lg font-semibold mb-4">Roster Dashboard</h2>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{data.shiftTypes?.length || 0}</div><div className="text-sm text-muted-foreground">Shift Types</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{data.staffByRole?.reduce((s: number, r: any) => s + parseInt(r.total), 0) || 0}</div><div className="text-sm text-muted-foreground">Staff Profiles</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{data.departmentsConfigured?.departments_configured || 0}</div><div className="text-sm text-muted-foreground">Depts Configured</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-2xl font-bold">{data.upcomingHolidays?.total || 0}</div><div className="text-sm text-muted-foreground">Upcoming Holidays</div></CardContent></Card>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Staff by Role Type</CardTitle></CardHeader>
          <CardContent>
            {data.staffByRole?.length ? data.staffByRole.map((r: any) => (
              <div key={r.role_type} className="flex justify-between py-1 border-b last:border-0">
                <span className="text-sm">{r.role_type?.replace(/_/g, " ")}</span>
                <Badge variant="outline">{r.total}</Badge>
              </div>
            )) : <p className="text-sm text-muted-foreground">No staff profiles yet</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Certification Status</CardTitle></CardHeader>
          <CardContent>
            <div className="flex justify-between py-1 border-b"><span className="text-sm">Total Certifications</span><Badge variant="outline">{data.certifications?.total || 0}</Badge></div>
            <div className="flex justify-between py-1 border-b"><span className="text-sm">Expired</span><Badge variant="destructive">{data.certifications?.expired || 0}</Badge></div>
            <div className="flex justify-between py-1"><span className="text-sm">Expiring (60 days)</span><Badge variant="secondary">{data.certifications?.expiring_soon || 0}</Badge></div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function RosterPlanningTab() {
  const [periods, setPeriods] = useState<any[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [selectedPeriod, setSelectedPeriod] = useState<any>(null);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [conflicts, setConflicts] = useState<any[]>([]);
  const [shifts, setShifts] = useState<any[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState<any>({ period_name: "", period_from: "", period_to: "", department_id: "" });

  const load = () => {
    apiFetch("/roster/periods").then(d => setPeriods(d.periods || [])).catch(() => {});
    apiFetch("/roster/departments").then(d => setDepts(d.departments || [])).catch(() => {});
    apiFetch("/roster/shifts").then(d => setShifts(d.shifts || [])).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const loadGrid = async (period: any) => {
    setSelectedPeriod(period);
    const [aRes, cRes] = await Promise.all([
      apiFetch(`/roster/assignments?period_id=${period.id}`).catch(() => ({ assignments: [] })),
      apiFetch(`/roster/conflicts?period_id=${period.id}`).catch(() => ({ conflicts: [] }))
    ]);
    setAssignments(aRes.assignments || []);
    setConflicts(cRes.conflicts || []);
    setShowGrid(true);
  };

  const createPeriod = async () => {
    try {
      setError("");
      const result = await apiFetch("/roster/periods", { method: "POST", body: JSON.stringify(form) });
      setShowCreate(false); load();
      loadGrid(result);
    } catch (e: any) { setError(e.message); }
  };

  const generate = async () => {
    if (!selectedPeriod) return;
    try {
      setGenerating(true); setError("");
      const result = await apiFetch(`/roster/generate/${selectedPeriod.id}`, { method: "POST" });
      setGenerating(false);
      loadGrid({ ...selectedPeriod, status: 'conflict_review' });
      load();
    } catch (e: any) { setError(e.message); setGenerating(false); }
  };

  const updateStatus = async (status: string, comments?: string) => {
    try {
      setError("");
      await apiFetch(`/roster/periods/${selectedPeriod.id}/status`, { method: "PUT", body: JSON.stringify({ status, comments }) });
      const updated = await apiFetch(`/roster/periods/${selectedPeriod.id}`);
      setSelectedPeriod(updated);
      load();
    } catch (e: any) { setError(e.message); }
  };

  const updateAssignment = async (assignmentId: number, shiftId: number) => {
    try {
      await apiFetch(`/roster/assignments/${assignmentId}`, { method: "PUT", body: JSON.stringify({ shift_id: shiftId, assignment_type: 'manually_assigned' }) });
      if (selectedPeriod) loadGrid(selectedPeriod);
    } catch (e: any) { setError(e.message); }
  };

  const resolveConflict = async (conflictId: number, status: string, notes?: string) => {
    try {
      await apiFetch(`/roster/conflicts/${conflictId}`, { method: "PUT", body: JSON.stringify({ status, resolution_notes: notes, override_reason: status === 'overridden' ? notes : undefined }) });
      if (selectedPeriod) loadGrid(selectedPeriod);
    } catch (e: any) { setError(e.message); }
  };

  const statusColors: Record<string, string> = { draft: "bg-gray-100 text-gray-800", conflict_review: "bg-yellow-100 text-yellow-800", dept_head_review: "bg-blue-100 text-blue-800", hr_review: "bg-purple-100 text-purple-800", approved: "bg-green-100 text-green-800", published: "bg-emerald-100 text-emerald-800", closed: "bg-gray-200 text-gray-600" };

  const dates = selectedPeriod ? (() => {
    const d: string[] = [];
    for (let dt = new Date(selectedPeriod.period_from); dt <= new Date(selectedPeriod.period_to); dt.setDate(dt.getDate() + 1)) {
      d.push(dt.toISOString().slice(0, 10));
    }
    return d;
  })() : [];

  const staffList = [...new Map(assignments.map((a: any) => [a.staff_id, { id: a.staff_id, name: a.staff_full_name || a.staff_name }])).values()];
  const redConflicts = conflicts.filter((c: any) => c.severity === 'red' && c.status === 'open');
  const amberConflicts = conflicts.filter((c: any) => c.severity === 'amber' && c.status === 'open');

  if (showGrid && selectedPeriod) {
    return (
      <div>
        <div className="flex justify-between items-center mb-4">
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={() => setShowGrid(false)}>Back</Button>
            <h2 className="text-lg font-semibold">{selectedPeriod.period_name}</h2>
            <span className={`px-2 py-0.5 rounded text-xs ${statusColors[selectedPeriod.status] || ""}`}>{selectedPeriod.status?.replace(/_/g, " ")}</span>
            <Badge variant="outline">{selectedPeriod.department_name || `Dept ${selectedPeriod.department_id}`}</Badge>
          </div>
          <div className="flex gap-2">
            {!selectedPeriod.is_locked && <Button size="sm" onClick={generate} disabled={generating}>{generating ? "Generating..." : "Auto-Generate"}</Button>}
            {selectedPeriod.status === 'conflict_review' && redConflicts.length === 0 && <Button size="sm" onClick={() => updateStatus('dept_head_review')}>Submit for Review</Button>}
            {selectedPeriod.status === 'dept_head_review' && <Button size="sm" onClick={() => updateStatus('hr_review')}>Approve (Dept Head)</Button>}
            {selectedPeriod.status === 'hr_review' && <Button size="sm" onClick={() => updateStatus('approved')}>Approve (HR)</Button>}
            {selectedPeriod.status === 'approved' && <Button size="sm" onClick={() => updateStatus('published')}>Publish</Button>}
          </div>
        </div>
        {error && <p className="text-sm text-red-600 mb-2">{error}</p>}
        <div className="flex gap-4">
          <div className="flex-1 overflow-auto">
            <div className="flex gap-2 mb-3">
              <Badge variant="outline">Staff: {staffList.length}</Badge>
              <Badge variant="outline">Shifts: {assignments.length}</Badge>
              {redConflicts.length > 0 && <Badge variant="destructive">{redConflicts.length} Red Conflicts</Badge>}
              {amberConflicts.length > 0 && <Badge variant="secondary">{amberConflicts.length} Amber Warnings</Badge>}
            </div>
            {assignments.length === 0 ? (
              <Card><CardContent className="p-8 text-center text-muted-foreground">No assignments yet. Click "Auto-Generate" to create the roster, or add staff profiles for this department first.</CardContent></Card>
            ) : (
              <div className="border rounded overflow-auto max-h-[60vh]">
                <table className="text-xs">
                  <thead className="bg-muted/50 sticky top-0 z-10">
                    <tr>
                      <th className="p-1.5 text-left sticky left-0 bg-muted/50 z-20 min-w-[120px]">Staff</th>
                      {dates.map(d => {
                        const dt = new Date(d);
                        const isWeekend = dt.getDay() === 0 || dt.getDay() === 6;
                        return <th key={d} className={`p-1 text-center min-w-[36px] ${isWeekend ? 'bg-blue-50' : ''}`}>{dt.getDate()}<br/><span className="text-[9px] text-muted-foreground">{['Su','Mo','Tu','We','Th','Fr','Sa'][dt.getDay()]}</span></th>;
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {staffList.map((s: any) => (
                      <tr key={s.id} className="border-t hover:bg-muted/20">
                        <td className="p-1.5 sticky left-0 bg-white z-10 font-medium truncate max-w-[120px]">{s.name}</td>
                        {dates.map(d => {
                          const a = assignments.find((a: any) => a.staff_id === s.id && a.assignment_date?.slice?.(0,10) === d);
                          const hasConflict = conflicts.some((c: any) => c.staff_id === s.id && c.conflict_date?.slice?.(0,10) === d && c.status === 'open');
                          const isWeekend = new Date(d).getDay() === 0 || new Date(d).getDay() === 6;
                          return (
                            <td key={d} className={`p-0.5 text-center ${isWeekend ? 'bg-blue-50/50' : ''} ${hasConflict ? 'ring-1 ring-red-500' : ''}`}>
                              {a ? (
                                <Select value={String(a.shift_id)} onValueChange={v => updateAssignment(a.id, parseInt(v))}>
                                  <SelectTrigger className="h-6 w-9 p-0 text-[10px] border-0" style={{ backgroundColor: a.color_code || '#e5e7eb', color: '#fff' }}>
                                    <span>{a.shift_code}</span>
                                  </SelectTrigger>
                                  <SelectContent>{shifts.map((sh: any) => <SelectItem key={sh.id} value={String(sh.id)}><span className="inline-block w-3 h-3 rounded mr-1" style={{ backgroundColor: sh.color_code }}></span>{sh.shift_code} - {sh.shift_name}</SelectItem>)}</SelectContent>
                                </Select>
                              ) : <span className="text-muted-foreground">-</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {conflicts.length > 0 && (
            <div className="w-72 border rounded p-3 overflow-y-auto max-h-[60vh]">
              <h3 className="font-semibold text-sm mb-2">Conflicts</h3>
              {redConflicts.map((c: any) => (
                <Card key={c.id} className="mb-2 border-red-300">
                  <CardContent className="p-2">
                    <div className="flex justify-between items-start">
                      <Badge variant="destructive" className="text-[10px]">RED</Badge>
                      <button onClick={() => resolveConflict(c.id, 'overridden', 'Manager override')} className="text-[10px] text-blue-600 hover:underline">Override</button>
                    </div>
                    <p className="text-xs mt-1">{c.description}</p>
                    <p className="text-[10px] text-muted-foreground">{c.conflict_date?.slice(0,10)} {c.staff_name && `- ${c.staff_name}`}</p>
                  </CardContent>
                </Card>
              ))}
              {amberConflicts.map((c: any) => (
                <Card key={c.id} className="mb-2 border-amber-300">
                  <CardContent className="p-2">
                    <div className="flex justify-between items-start">
                      <Badge variant="secondary" className="text-[10px]">AMBER</Badge>
                      <button onClick={() => resolveConflict(c.id, 'ignored')} className="text-[10px] text-blue-600 hover:underline">Dismiss</button>
                    </div>
                    <p className="text-xs mt-1">{c.description}</p>
                    <p className="text-[10px] text-muted-foreground">{c.conflict_date?.slice(0,10)}</p>
                  </CardContent>
                </Card>
              ))}
              {redConflicts.length === 0 && amberConflicts.length === 0 && <p className="text-xs text-muted-foreground">All conflicts resolved.</p>}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-lg font-semibold">Roster Planning</h2>
        <Button onClick={() => { setForm({ period_name: "", period_from: "", period_to: "", department_id: "" }); setShowCreate(true); }}>Create Period</Button>
      </div>
      <div className="grid gap-3">
        {periods.map((p: any) => (
          <Card key={p.id} className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => loadGrid(p)}>
            <CardContent className="p-4 flex justify-between items-center">
              <div>
                <div className="font-medium">{p.period_name}</div>
                <div className="text-sm text-muted-foreground">{p.department_name || `Dept ${p.department_id}`} | {p.period_from?.slice(0,10)} to {p.period_to?.slice(0,10)}</div>
                <div className="text-xs text-muted-foreground mt-1">Code: {p.period_code} | Staff: {p.total_staff_rostered} | Shifts: {p.total_shifts_planned}</div>
              </div>
              <div className="flex items-center gap-2">
                {p.red_conflicts_count > 0 && <Badge variant="destructive">{p.red_conflicts_count} red</Badge>}
                {p.amber_warnings_count > 0 && <Badge variant="secondary">{p.amber_warnings_count} amber</Badge>}
                <span className={`px-2 py-0.5 rounded text-xs ${statusColors[p.status] || ""}`}>{p.status?.replace(/_/g, " ")}</span>
              </div>
            </CardContent>
          </Card>
        ))}
        {!periods.length && <Card><CardContent className="p-8 text-center text-muted-foreground">No roster periods. Create one to begin planning.</CardContent></Card>}
      </div>
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent>
          <DialogHeader><DialogTitle>Create Roster Period</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Period Name</Label><Input value={form.period_name} onChange={e => setForm({ ...form, period_name: e.target.value })} placeholder="e.g. May 2026" /></div>
            <div>
              <Label>Department</Label>
              <Select value={String(form.department_id)} onValueChange={v => setForm({ ...form, department_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{depts.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>From</Label><Input type="date" value={form.period_from} onChange={e => setForm({ ...form, period_from: e.target.value })} /></div>
              <div><Label>To</Label><Input type="date" value={form.period_to} onChange={e => setForm({ ...form, period_to: e.target.value })} /></div>
            </div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={createPeriod}>Create</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function OnCallTab() {
  const [view, setView] = useState<"roster" | "callouts" | "report">("roster");
  const [rosters, setRosters] = useState<any[]>([]);
  const [callouts, setCallouts] = useState<any[]>([]);
  const [report, setReport] = useState<any[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [deptFilter, setDeptFilter] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [showCallout, setShowCallout] = useState(false);
  const [showAutoGen, setShowAutoGen] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState<any>({ department_id: "", oncall_date: "", first_oncall_staff_id: "", second_oncall_staff_id: "", third_oncall_staff_id: "", role_required: "", oncall_start_time: "18:00", oncall_end_time: "08:00", first_oncall_allowance: 500, callout_allowance: 1000 });
  const [calloutForm, setCalloutForm] = useState<any>({ oncall_roster_id: "", department_id: "", callout_reason: "", urgency: "urgent" });
  const [autoGenForm, setAutoGenForm] = useState<any>({ department_id: "", date_from: "", date_to: "", role_required: "" });
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());

  const load = () => {
    const today = new Date().toISOString().slice(0, 10);
    const endDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    apiFetch(`/roster/oncall?date_from=${today}&date_to=${endDate}${deptFilter && deptFilter !== 'all' ? `&department_id=${deptFilter}` : ''}`).then(d => setRosters(d.rosters || [])).catch(() => {});
    apiFetch("/roster/callouts").then(d => setCallouts(d.callouts || [])).catch(() => {});
    apiFetch("/roster/departments").then(d => setDepts(d.departments || [])).catch(() => {});
    apiFetch("/roster/users").then(d => setUsers(d.users || [])).catch(() => {});
  };
  useEffect(() => { load(); }, [deptFilter]);

  const loadReport = () => {
    apiFetch(`/roster/oncall-report?month=${month}&year=${year}${deptFilter && deptFilter !== 'all' ? `&department_id=${deptFilter}` : ''}`).then(d => setReport(d.report || [])).catch(() => {});
  };
  useEffect(() => { if (view === 'report') loadReport(); }, [view, month, year, deptFilter]);

  const createRoster = async () => {
    try {
      setError("");
      await apiFetch("/roster/oncall", { method: "POST", body: JSON.stringify(form) });
      setShowForm(false); load();
    } catch (e: any) { setError(e.message); }
  };

  const autoGenerate = async () => {
    try {
      setError("");
      await apiFetch("/roster/oncall/auto-generate", { method: "POST", body: JSON.stringify(autoGenForm) });
      setShowAutoGen(false); load();
    } catch (e: any) { setError(e.message); }
  };

  const initiateCallout = async () => {
    try {
      setError("");
      await apiFetch("/roster/callouts", { method: "POST", body: JSON.stringify(calloutForm) });
      setShowCallout(false); load();
    } catch (e: any) { setError(e.message); }
  };

  const acknowledgeCallout = async (id: number) => {
    try { await apiFetch(`/roster/callouts/${id}/acknowledge`, { method: "PUT" }); load(); } catch (e: any) { setError(e.message); }
  };

  const arriveCallout = async (id: number) => {
    try { await apiFetch(`/roster/callouts/${id}/arrive`, { method: "PUT" }); load(); } catch (e: any) { setError(e.message); }
  };

  const completeCallout = async (id: number) => {
    try { await apiFetch(`/roster/callouts/${id}/complete`, { method: "PUT", body: JSON.stringify({ outcome_notes: "Completed" }) }); load(); } catch (e: any) { setError(e.message); }
  };

  const escalateCallout = async (id: number, level: number) => {
    try { await apiFetch(`/roster/callouts/${id}/escalate`, { method: "PUT", body: JSON.stringify({ level }) }); load(); } catch (e: any) { setError(e.message); }
  };

  const statusColors: Record<string, string> = { initiated: "bg-red-100 text-red-800", acknowledged: "bg-yellow-100 text-yellow-800", attending: "bg-blue-100 text-blue-800", completed: "bg-green-100 text-green-800", cancelled: "bg-gray-100 text-gray-800" };
  const getUserName = (id: number) => users.find((u: any) => u.id === id)?.full_name || users.find((u: any) => u.id === id)?.username || `User #${id}`;

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <div className="flex gap-2">
          <Button variant={view === "roster" ? "default" : "outline"} size="sm" onClick={() => setView("roster")}>On-Call Roster</Button>
          <Button variant={view === "callouts" ? "default" : "outline"} size="sm" onClick={() => setView("callouts")}>
            Callouts {callouts.filter((c: any) => c.status !== 'completed' && c.status !== 'cancelled').length > 0 && <Badge variant="destructive" className="ml-1">{callouts.filter((c: any) => c.status !== 'completed' && c.status !== 'cancelled').length}</Badge>}
          </Button>
          <Button variant={view === "report" ? "default" : "outline"} size="sm" onClick={() => setView("report")}>Monthly Report</Button>
        </div>
        <div className="flex gap-2">
          <Select value={deptFilter} onValueChange={setDeptFilter}>
            <SelectTrigger className="w-[180px]"><SelectValue placeholder="All Departments" /></SelectTrigger>
            <SelectContent><SelectItem value="all">All Departments</SelectItem>{depts.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
          </Select>
          {view === "roster" && <>
            <Button size="sm" variant="outline" onClick={() => { setAutoGenForm({ department_id: deptFilter || "", date_from: "", date_to: "", role_required: "" }); setShowAutoGen(true); }}>Auto-Rotate</Button>
            <Button size="sm" onClick={() => { setForm({ department_id: deptFilter || "", oncall_date: "", first_oncall_staff_id: "", second_oncall_staff_id: "", third_oncall_staff_id: "", role_required: "", oncall_start_time: "18:00", oncall_end_time: "08:00", first_oncall_allowance: 500, callout_allowance: 1000 }); setShowForm(true); }}>Add On-Call</Button>
          </>}
          {view === "callouts" && <Button size="sm" variant="destructive" onClick={() => { setCalloutForm({ oncall_roster_id: "", department_id: "", callout_reason: "", urgency: "urgent" }); setShowCallout(true); }}>Initiate Callout</Button>}
        </div>
      </div>
      {error && <p className="text-sm text-red-600 mb-2">{error}</p>}

      {view === "roster" && (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50"><tr><th className="p-2 text-left">Date</th><th className="p-2 text-left">Department</th><th className="p-2 text-left">1st On-Call</th><th className="p-2 text-left">2nd On-Call</th><th className="p-2 text-left">3rd On-Call</th><th className="p-2 text-center">Time</th><th className="p-2 text-center">Allowance</th></tr></thead>
            <tbody>
              {rosters.map((r: any) => {
                const isToday = r.oncall_date?.slice(0,10) === new Date().toISOString().slice(0,10);
                return (
                  <tr key={r.id} className={`border-t hover:bg-muted/30 ${isToday ? 'bg-blue-50' : ''}`}>
                    <td className="p-2 font-medium">{new Date(r.oncall_date).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}{isToday && <Badge className="ml-1 text-[10px]">Today</Badge>}</td>
                    <td className="p-2">{r.department_name}</td>
                    <td className="p-2 font-medium">{r.first_oncall_name}</td>
                    <td className="p-2 text-muted-foreground">{r.second_oncall_name || "-"}</td>
                    <td className="p-2 text-muted-foreground">{r.third_oncall_name || "-"}</td>
                    <td className="p-2 text-center text-xs">{r.oncall_start_time?.slice(0,5)} - {r.oncall_end_time?.slice(0,5)}</td>
                    <td className="p-2 text-center text-xs">INR {r.first_oncall_allowance}</td>
                  </tr>
                );
              })}
              {!rosters.length && <tr><td colSpan={7} className="p-4 text-center text-muted-foreground">No on-call rosters for the next 30 days.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {view === "callouts" && (
        <div className="space-y-3">
          {callouts.map((c: any) => (
            <Card key={c.id} className={c.status === 'initiated' ? 'border-red-400 border-2' : ''}>
              <CardContent className="p-4">
                <div className="flex justify-between items-start">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`px-2 py-0.5 rounded text-xs ${statusColors[c.status] || ""}`}>{c.status}</span>
                      <Badge variant={c.urgency === 'emergency' ? 'destructive' : c.urgency === 'urgent' ? 'secondary' : 'outline'}>{c.urgency}</Badge>
                      <span className="font-medium">{c.department_name}</span>
                    </div>
                    <p className="text-sm">{c.callout_reason}</p>
                    <p className="text-xs text-muted-foreground mt-1">Called by: {c.called_by_name} | {c.callout_time && new Date(c.callout_time).toLocaleString("en-IN")}</p>
                    {c.first_oncall_name && <p className="text-xs mt-1">1st On-Call: <span className="font-medium">{c.first_oncall_name}</span> {c.first_oncall_acknowledged ? "(Acknowledged)" : "(Pending)"}</p>}
                    {c.escalated_to_second && <p className="text-xs text-amber-600">Escalated to 2nd: {c.second_oncall_name}</p>}
                    {c.finally_attended_by && <p className="text-xs text-green-600">Attended by: {c.attended_by_name} | Response: {c.response_time_mins}min | Arrival: {c.arrival_time_mins}min</p>}
                  </div>
                  <div className="flex gap-1">
                    {c.status === 'initiated' && <Button size="sm" onClick={() => acknowledgeCallout(c.id)}>Acknowledge</Button>}
                    {c.status === 'initiated' && !c.escalated_to_second && <Button size="sm" variant="outline" onClick={() => escalateCallout(c.id, 2)}>Escalate</Button>}
                    {c.status === 'acknowledged' && <Button size="sm" onClick={() => arriveCallout(c.id)}>Mark Arrived</Button>}
                    {c.status === 'attending' && <Button size="sm" variant="outline" onClick={() => completeCallout(c.id)}>Complete</Button>}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
          {!callouts.length && <Card><CardContent className="p-8 text-center text-muted-foreground">No callouts recorded.</CardContent></Card>}
        </div>
      )}

      {view === "report" && (
        <div>
          <div className="flex gap-2 mb-3">
            <Select value={String(month)} onValueChange={v => setMonth(parseInt(v))}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>{Array.from({length:12},(_,i)=>i+1).map(m => <SelectItem key={m} value={String(m)}>{new Date(2000, m-1).toLocaleString("en",{month:"long"})}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={String(year)} onValueChange={v => setYear(parseInt(v))}>
              <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
              <SelectContent>{[2025,2026,2027].map(y => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="rounded border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50"><tr><th className="p-2 text-left">Staff</th><th className="p-2 text-center">On-Call Days</th><th className="p-2 text-center">Callouts</th><th className="p-2 text-center">Avg Response</th><th className="p-2 text-center">Avg Arrival</th><th className="p-2 text-center">Breaches</th><th className="p-2 text-center">Standing Allow.</th><th className="p-2 text-center">Callout Fees</th></tr></thead>
              <tbody>
                {report.map((r: any) => (
                  <tr key={r.staff_id} className="border-t">
                    <td className="p-2 font-medium">{r.staff_name}</td>
                    <td className="p-2 text-center">{r.oncall_days}</td>
                    <td className="p-2 text-center">{r.callout_count}</td>
                    <td className="p-2 text-center">{r.avg_response_mins ? `${parseFloat(r.avg_response_mins).toFixed(0)} min` : '-'}</td>
                    <td className="p-2 text-center">{r.avg_arrival_mins ? `${parseFloat(r.avg_arrival_mins).toFixed(0)} min` : '-'}</td>
                    <td className="p-2 text-center">{(parseInt(r.response_breaches || 0) + parseInt(r.arrival_breaches || 0)) > 0 ? <Badge variant="destructive">{parseInt(r.response_breaches || 0) + parseInt(r.arrival_breaches || 0)}</Badge> : '-'}</td>
                    <td className="p-2 text-center">INR {parseFloat(r.total_standing_allowance || 0).toLocaleString()}</td>
                    <td className="p-2 text-center">INR {parseFloat(r.total_callout_fees || 0).toLocaleString()}</td>
                  </tr>
                ))}
                {!report.length && <tr><td colSpan={8} className="p-4 text-center text-muted-foreground">No on-call data for this period.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Add On-Call Schedule</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Department</Label>
              <Select value={String(form.department_id)} onValueChange={v => setForm({ ...form, department_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{depts.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Date</Label><Input type="date" value={form.oncall_date} onChange={e => setForm({ ...form, oncall_date: e.target.value })} /></div>
            <div>
              <Label>1st On-Call (Primary)</Label>
              <Select value={String(form.first_oncall_staff_id)} onValueChange={v => setForm({ ...form, first_oncall_staff_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{users.map((u: any) => <SelectItem key={u.id} value={String(u.id)}>{u.full_name || u.username}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>2nd On-Call (Backup)</Label>
              <Select value={String(form.second_oncall_staff_id || 0)} onValueChange={v => setForm({ ...form, second_oncall_staff_id: v === '0' ? null : parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Optional..." /></SelectTrigger>
                <SelectContent><SelectItem value="0">None</SelectItem>{users.map((u: any) => <SelectItem key={u.id} value={String(u.id)}>{u.full_name || u.username}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Start Time</Label><Input type="time" value={form.oncall_start_time} onChange={e => setForm({ ...form, oncall_start_time: e.target.value })} /></div>
            <div><Label>End Time</Label><Input type="time" value={form.oncall_end_time} onChange={e => setForm({ ...form, oncall_end_time: e.target.value })} /></div>
            <div><Label>Standing Allowance (INR)</Label><Input type="number" value={form.first_oncall_allowance} onChange={e => setForm({ ...form, first_oncall_allowance: parseFloat(e.target.value) })} /></div>
            <div><Label>Callout Fee (INR)</Label><Input type="number" value={form.callout_allowance} onChange={e => setForm({ ...form, callout_allowance: parseFloat(e.target.value) })} /></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={createRoster}>Add</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showCallout} onOpenChange={setShowCallout}>
        <DialogContent>
          <DialogHeader><DialogTitle>Initiate Callout</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label>On-Call Roster</Label>
              <Select value={String(calloutForm.oncall_roster_id)} onValueChange={v => { const r = rosters.find((r: any) => r.id === parseInt(v)); setCalloutForm({ ...calloutForm, oncall_roster_id: parseInt(v), department_id: r?.department_id }); }}>
                <SelectTrigger><SelectValue placeholder="Select today's on-call..." /></SelectTrigger>
                <SelectContent>{rosters.filter((r: any) => r.oncall_date?.slice(0,10) === new Date().toISOString().slice(0,10)).map((r: any) => <SelectItem key={r.id} value={String(r.id)}>{r.department_name} - {r.first_oncall_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Reason</Label><Input value={calloutForm.callout_reason} onChange={e => setCalloutForm({ ...calloutForm, callout_reason: e.target.value })} placeholder="Describe the reason..." /></div>
            <div>
              <Label>Urgency</Label>
              <Select value={calloutForm.urgency} onValueChange={v => setCalloutForm({ ...calloutForm, urgency: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="routine">Routine</SelectItem><SelectItem value="urgent">Urgent</SelectItem><SelectItem value="emergency">Emergency</SelectItem></SelectContent>
              </Select>
            </div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button variant="destructive" onClick={initiateCallout}>Initiate Callout</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showAutoGen} onOpenChange={setShowAutoGen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Auto-Rotate On-Call Schedule</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div>
              <Label>Department</Label>
              <Select value={String(autoGenForm.department_id)} onValueChange={v => setAutoGenForm({ ...autoGenForm, department_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{depts.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>From</Label><Input type="date" value={autoGenForm.date_from} onChange={e => setAutoGenForm({ ...autoGenForm, date_from: e.target.value })} /></div>
              <div><Label>To</Label><Input type="date" value={autoGenForm.date_to} onChange={e => setAutoGenForm({ ...autoGenForm, date_to: e.target.value })} /></div>
            </div>
            <div><Label>Role Required</Label><Input value={autoGenForm.role_required} onChange={e => setAutoGenForm({ ...autoGenForm, role_required: e.target.value })} placeholder="e.g. Senior Consultant" /></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={autoGenerate}>Generate</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SelfServiceTab() {
  const [view, setView] = useState<"my-roster" | "swaps" | "extra-duty" | "comp-off" | "approvals">("my-roster");
  const [myRoster, setMyRoster] = useState<any[]>([]);
  const [todayShift, setTodayShift] = useState<any>(null);
  const [buddies, setBuddies] = useState<any[]>([]);
  const [swaps, setSwaps] = useState<any[]>([]);
  const [extraDuty, setExtraDuty] = useState<any[]>([]);
  const [compOff, setCompOff] = useState<any[]>([]);
  const [openShifts, setOpenShifts] = useState<any[]>([]);
  const [pendingCounts, setPendingCounts] = useState<any>({ swaps: 0, extraDuty: 0, compOff: 0, total: 0 });
  const [pendingSwaps, setPendingSwaps] = useState<any[]>([]);
  const [pendingExtraDuty, setPendingExtraDuty] = useState<any[]>([]);
  const [pendingCompOff, setPendingCompOff] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [depts, setDepts] = useState<any[]>([]);
  const [shifts, setShifts] = useState<any[]>([]);
  const [showSwapForm, setShowSwapForm] = useState(false);
  const [showExtraDutyForm, setShowExtraDutyForm] = useState(false);
  const [showCompOffForm, setShowCompOffForm] = useState(false);
  const [error, setError] = useState("");
  const [rosterMonth, setRosterMonth] = useState(new Date().getMonth() + 1);
  const [rosterYear, setRosterYear] = useState(new Date().getFullYear());
  const [swapForm, setSwapForm] = useState<any>({ target_staff_id: "", requester_date: "", target_date: "", reason: "" });
  const [extraDutyForm, setExtraDutyForm] = useState<any>({ requested_date: "", requested_shift_id: "", department_id: "", reason: "" });
  const [compOffForm, setCompOffForm] = useState<any>({ comp_off_date: "", comp_off_earned_from_date: "", comp_off_earned_shift: "" });

  const loadMyRoster = () => {
    apiFetch(`/roster/my-roster?month=${rosterMonth}&year=${rosterYear}`).then(d => {
      setMyRoster(d.assignments || []);
      setTodayShift(d.todayShift || null);
      setBuddies(d.shiftBuddies || []);
    }).catch(() => {});
  };

  const loadRequests = () => {
    apiFetch("/roster/swaps?my=true").then(d => setSwaps(d.swaps || [])).catch(() => {});
    apiFetch("/roster/extra-duty?my=true").then(d => setExtraDuty(d.requests || [])).catch(() => {});
    apiFetch("/roster/comp-off?my=true").then(d => setCompOff(d.requests || [])).catch(() => {});
  };

  const loadApprovals = () => {
    apiFetch("/roster/pending-approvals").then(d => setPendingCounts(d)).catch(() => {});
    apiFetch("/roster/swaps/pending-approvals").then(d => setPendingSwaps(d.swaps || [])).catch(() => setPendingSwaps([]));
    apiFetch("/roster/extra-duty?status=pending").then(d => setPendingExtraDuty(d.requests || [])).catch(() => setPendingExtraDuty([]));
    apiFetch("/roster/comp-off?status=pending").then(d => setPendingCompOff(d.requests || [])).catch(() => setPendingCompOff([]));
  };

  const loadLookups = () => {
    apiFetch("/roster/users").then(d => setUsers(d.users || [])).catch(() => {});
    apiFetch("/roster/departments").then(d => setDepts(d.departments || [])).catch(() => {});
    apiFetch("/roster/shifts").then(d => setShifts(d.shifts || [])).catch(() => {});
  };

  useEffect(() => { loadLookups(); }, []);
  useEffect(() => { if (view === 'my-roster') loadMyRoster(); }, [view, rosterMonth, rosterYear]);
  useEffect(() => { if (view === 'swaps' || view === 'extra-duty' || view === 'comp-off') loadRequests(); }, [view]);
  useEffect(() => { if (view === 'approvals') loadApprovals(); }, [view]);

  const submitSwap = async () => {
    try {
      setError("");
      await apiFetch("/roster/swaps", { method: "POST", body: JSON.stringify(swapForm) });
      setShowSwapForm(false);
      loadRequests();
    } catch (e: any) { setError(e.message); }
  };

  const respondSwap = async (id: number, response: string, decline_reason?: string) => {
    try {
      await apiFetch(`/roster/swaps/${id}/respond`, { method: "PUT", body: JSON.stringify({ response, decline_reason }) });
      loadRequests();
    } catch (e: any) { setError(e.message); }
  };

  const approveSwap = async (id: number, action: string, notes?: string) => {
    try {
      await apiFetch(`/roster/swaps/${id}/approve`, { method: "PUT", body: JSON.stringify({ action, notes }) });
      loadApprovals();
    } catch (e: any) { setError(e.message); }
  };

  const submitExtraDuty = async () => {
    try {
      setError("");
      await apiFetch("/roster/extra-duty", { method: "POST", body: JSON.stringify(extraDutyForm) });
      setShowExtraDutyForm(false);
      loadRequests();
    } catch (e: any) { setError(e.message); }
  };

  const approveExtraDuty = async (id: number, action: string, rejection_reason?: string) => {
    try {
      await apiFetch(`/roster/extra-duty/${id}/approve`, { method: "PUT", body: JSON.stringify({ action, rejection_reason }) });
      loadApprovals();
    } catch (e: any) { setError(e.message); }
  };

  const submitCompOff = async () => {
    try {
      setError("");
      await apiFetch("/roster/comp-off", { method: "POST", body: JSON.stringify(compOffForm) });
      setShowCompOffForm(false);
      loadRequests();
    } catch (e: any) { setError(e.message); }
  };

  const approveCompOff = async (id: number, action: string, rejection_reason?: string) => {
    try {
      await apiFetch(`/roster/comp-off/${id}/approve`, { method: "PUT", body: JSON.stringify({ action, rejection_reason }) });
      loadApprovals();
    } catch (e: any) { setError(e.message); }
  };

  const statusColors: Record<string, string> = {
    pending: "bg-yellow-100 text-yellow-800", pending_target: "bg-yellow-100 text-yellow-800", pending_approval: "bg-blue-100 text-blue-800",
    target_accepted: "bg-blue-100 text-blue-800", approved: "bg-green-100 text-green-800", rejected: "bg-red-100 text-red-800",
    cancelled: "bg-gray-100 text-gray-600", expired: "bg-gray-100 text-gray-600"
  };

  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <div className="flex gap-2">
          <Button variant={view === "my-roster" ? "default" : "outline"} size="sm" onClick={() => setView("my-roster")}>My Roster</Button>
          <Button variant={view === "swaps" ? "default" : "outline"} size="sm" onClick={() => setView("swaps")}>Swap Requests</Button>
          <Button variant={view === "extra-duty" ? "default" : "outline"} size="sm" onClick={() => setView("extra-duty")}>Extra Duty</Button>
          <Button variant={view === "comp-off" ? "default" : "outline"} size="sm" onClick={() => setView("comp-off")}>Comp-Off</Button>
          <Button variant={view === "approvals" ? "default" : "outline"} size="sm" onClick={() => setView("approvals")}>
            Approvals {pendingCounts.total > 0 && <Badge variant="destructive" className="ml-1">{pendingCounts.total}</Badge>}
          </Button>
        </div>
      </div>
      {error && <p className="text-sm text-red-600 mb-2">{error}</p>}

      {view === "my-roster" && (
        <div>
          {todayShift && (
            <Card className="mb-4 border-blue-200 bg-blue-50/30">
              <CardContent className="p-4">
                <div className="flex justify-between items-center">
                  <div>
                    <p className="text-sm text-muted-foreground">Today's Shift</p>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="inline-block w-4 h-4 rounded" style={{ backgroundColor: todayShift.color_code }}></span>
                      <span className="font-semibold text-lg">{todayShift.shift_name}</span>
                      <Badge variant="outline">{todayShift.shift_start?.slice(0,5)} - {todayShift.shift_end?.slice(0,5)}</Badge>
                    </div>
                    <p className="text-sm text-muted-foreground mt-1">{todayShift.department_name}</p>
                  </div>
                  {buddies.length > 0 && (
                    <div>
                      <p className="text-xs text-muted-foreground mb-1">Shift Buddies</p>
                      {buddies.map((b: any) => <Badge key={b.id} variant="secondary" className="mr-1">{b.full_name || b.username}</Badge>)}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          )}
          <div className="flex gap-2 mb-3">
            <Select value={String(rosterMonth)} onValueChange={v => setRosterMonth(parseInt(v))}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>{Array.from({length:12},(_,i)=>i+1).map(m => <SelectItem key={m} value={String(m)}>{new Date(2000, m-1).toLocaleString("en",{month:"long"})}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={String(rosterYear)} onValueChange={v => setRosterYear(parseInt(v))}>
              <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
              <SelectContent>{[2025,2026,2027].map(y => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-7 gap-1">
            {["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(d => <div key={d} className="text-center text-xs font-medium text-muted-foreground p-1">{d}</div>)}
            {(() => {
              const firstDay = new Date(rosterYear, rosterMonth - 1, 1).getDay();
              const daysInMonth = new Date(rosterYear, rosterMonth, 0).getDate();
              const cells = [];
              for (let i = 0; i < firstDay; i++) cells.push(<div key={`e${i}`} />);
              for (let d = 1; d <= daysInMonth; d++) {
                const dateStr = `${rosterYear}-${String(rosterMonth).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
                const assignment = myRoster.find((a: any) => {
                  const ad = a.assignment_date?.toISOString?.()?.slice(0,10) || a.assignment_date;
                  return ad === dateStr;
                });
                const isToday = dateStr === new Date().toISOString().slice(0, 10);
                const isWeekend = new Date(dateStr).getDay() === 0 || new Date(dateStr).getDay() === 6;
                cells.push(
                  <div key={d} className={`border rounded p-1 min-h-[60px] text-center ${isToday ? 'ring-2 ring-blue-400' : ''} ${isWeekend ? 'bg-blue-50/50' : ''}`}>
                    <div className="text-xs text-muted-foreground">{d}</div>
                    {assignment && (
                      <div className="mt-1 px-1 py-0.5 rounded text-[10px] text-white font-medium" style={{ backgroundColor: assignment.color_code || '#6b7280' }}>
                        {assignment.shift_code}
                      </div>
                    )}
                  </div>
                );
              }
              return cells;
            })()}
          </div>
          {myRoster.length === 0 && <p className="text-center text-muted-foreground mt-4">No roster assignments for this month.</p>}
        </div>
      )}

      {view === "swaps" && (
        <div>
          <div className="flex justify-end mb-3">
            <Button size="sm" onClick={() => { setSwapForm({ target_staff_id: "", requester_date: "", target_date: "", reason: "" }); setShowSwapForm(true); }}>Request Swap</Button>
          </div>
          <div className="space-y-3">
            {swaps.map((s: any) => (
              <Card key={s.id}>
                <CardContent className="p-4">
                  <div className="flex justify-between items-start">
                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`px-2 py-0.5 rounded text-xs ${statusColors[s.status] || ""}`}>{s.status?.replace(/_/g, " ")}</span>
                        {s.all_validations_passed && <Badge variant="outline" className="text-green-600">Valid</Badge>}
                        {!s.all_validations_passed && <Badge variant="destructive">Issues</Badge>}
                      </div>
                      <div className="grid grid-cols-2 gap-4 mt-2 text-sm">
                        <div>
                          <p className="text-xs text-muted-foreground">You give</p>
                          <div className="flex items-center gap-1">
                            <span className="inline-block w-3 h-3 rounded" style={{ backgroundColor: s.requester_color }}></span>
                            <span className="font-medium">{s.requester_shift_code}</span>
                            <span className="text-muted-foreground">on {new Date(s.requester_date).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>
                          </div>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">You get</p>
                          <div className="flex items-center gap-1">
                            <span className="inline-block w-3 h-3 rounded" style={{ backgroundColor: s.target_color }}></span>
                            <span className="font-medium">{s.target_shift_code}</span>
                            <span className="text-muted-foreground">on {new Date(s.target_date).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>
                          </div>
                        </div>
                      </div>
                      <p className="text-xs text-muted-foreground mt-1">With: {s.target_full_name || s.target_name} {s.reason && `| Reason: ${s.reason}`}</p>
                    </div>
                    <div className="flex gap-1">
                      {s.status === 'pending_target' && s.target_staff_id === parseInt(localStorage.getItem("hims_user_id") || "0") && (
                        <>
                          <Button size="sm" onClick={() => respondSwap(s.id, 'accepted')}>Accept</Button>
                          <Button size="sm" variant="outline" onClick={() => respondSwap(s.id, 'declined', 'Not available')}>Decline</Button>
                        </>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
            {!swaps.length && <Card><CardContent className="p-8 text-center text-muted-foreground">No swap requests.</CardContent></Card>}
          </div>
        </div>
      )}

      {view === "extra-duty" && (
        <div>
          <div className="flex justify-end mb-3">
            <Button size="sm" onClick={() => { setExtraDutyForm({ requested_date: "", requested_shift_id: "", department_id: "", reason: "" }); setShowExtraDutyForm(true); }}>Request Extra Duty</Button>
          </div>
          <div className="space-y-3">
            {extraDuty.map((ed: any) => (
              <Card key={ed.id}>
                <CardContent className="p-4 flex justify-between items-center">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`px-2 py-0.5 rounded text-xs ${statusColors[ed.status] || ""}`}>{ed.status}</span>
                      <span className="font-medium">{ed.shift_code} - {ed.shift_name}</span>
                    </div>
                    <p className="text-sm">Date: {new Date(ed.requested_date).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })} | {ed.department_name}</p>
                    {ed.ot_hours && <p className="text-xs text-muted-foreground">OT: {ed.ot_hours}h {ed.ot_cap_check ? '' : '(exceeds OT cap)'} {ed.reason && `| ${ed.reason}`}</p>}
                    {!ed.ot_cap_check && <Badge variant="destructive" className="text-[10px]">OT Cap Exceeded</Badge>}
                  </div>
                  <div className="text-right text-sm">
                    {ed.approved_by_name && <p className="text-xs text-muted-foreground">By: {ed.approved_by_name}</p>}
                  </div>
                </CardContent>
              </Card>
            ))}
            {!extraDuty.length && <Card><CardContent className="p-8 text-center text-muted-foreground">No extra duty requests.</CardContent></Card>}
          </div>
        </div>
      )}

      {view === "comp-off" && (
        <div>
          <div className="flex justify-end mb-3">
            <Button size="sm" onClick={() => { setCompOffForm({ comp_off_date: "", comp_off_earned_from_date: "", comp_off_earned_shift: "" }); setShowCompOffForm(true); }}>Request Comp-Off</Button>
          </div>
          <div className="space-y-3">
            {compOff.map((co: any) => (
              <Card key={co.id}>
                <CardContent className="p-4 flex justify-between items-center">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className={`px-2 py-0.5 rounded text-xs ${statusColors[co.status] || ""}`}>{co.status}</span>
                    </div>
                    <p className="text-sm">Comp-Off Date: {new Date(co.comp_off_date).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}</p>
                    {co.comp_off_earned_from_date && <p className="text-xs text-muted-foreground">Earned from: {new Date(co.comp_off_earned_from_date).toLocaleDateString("en-IN")}</p>}
                    <p className="text-xs text-muted-foreground">Balance: {co.balance_before} &rarr; {co.balance_after}</p>
                  </div>
                  <div className="text-right text-sm">
                    {co.approved_by_name && <p className="text-xs text-muted-foreground">By: {co.approved_by_name}</p>}
                  </div>
                </CardContent>
              </Card>
            ))}
            {!compOff.length && <Card><CardContent className="p-8 text-center text-muted-foreground">No comp-off requests.</CardContent></Card>}
          </div>
        </div>
      )}

      {view === "approvals" && (
        <div>
          <div className="flex gap-4 mb-4">
            <Card className="flex-1"><CardContent className="p-4 text-center"><p className="text-2xl font-bold">{pendingCounts.swaps}</p><p className="text-xs text-muted-foreground">Swap Requests</p></CardContent></Card>
            <Card className="flex-1"><CardContent className="p-4 text-center"><p className="text-2xl font-bold">{pendingCounts.extraDuty}</p><p className="text-xs text-muted-foreground">Extra Duty</p></CardContent></Card>
            <Card className="flex-1"><CardContent className="p-4 text-center"><p className="text-2xl font-bold">{pendingCounts.compOff}</p><p className="text-xs text-muted-foreground">Comp-Off</p></CardContent></Card>
          </div>

          {pendingSwaps.length > 0 && (
            <div className="mb-4">
              <h3 className="font-semibold text-sm mb-2">Pending Swap Approvals</h3>
              {pendingSwaps.map((s: any) => (
                <Card key={s.id} className="mb-2">
                  <CardContent className="p-3 flex justify-between items-center">
                    <div>
                      <p className="text-sm font-medium">{s.requester_full_name || s.requester_name} wants to swap with {s.target_full_name || s.target_name}</p>
                      <p className="text-xs text-muted-foreground">{s.requester_shift_code} ({new Date(s.requester_date).toLocaleDateString("en-IN", {day:"numeric",month:"short"})}) for {s.target_shift_code} ({new Date(s.target_date).toLocaleDateString("en-IN", {day:"numeric",month:"short"})})</p>
                    </div>
                    <div className="flex gap-1">
                      <Button size="sm" onClick={() => approveSwap(s.id, 'approve')}>Approve</Button>
                      <Button size="sm" variant="outline" onClick={() => approveSwap(s.id, 'reject')}>Reject</Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {pendingExtraDuty.length > 0 && (
            <div className="mb-4">
              <h3 className="font-semibold text-sm mb-2">Pending Extra Duty Approvals</h3>
              {pendingExtraDuty.map((ed: any) => (
                <Card key={ed.id} className="mb-2">
                  <CardContent className="p-3 flex justify-between items-center">
                    <div>
                      <p className="text-sm font-medium">{ed.staff_full_name || ed.staff_name} - {ed.shift_code} ({ed.shift_name})</p>
                      <p className="text-xs text-muted-foreground">{new Date(ed.requested_date).toLocaleDateString("en-IN", {weekday:"short",day:"numeric",month:"short"})} | {ed.department_name} | OT: {ed.ot_hours}h {!ed.ot_cap_check ? '(EXCEEDS CAP)' : ''}</p>
                    </div>
                    <div className="flex gap-1">
                      <Button size="sm" onClick={() => approveExtraDuty(ed.id, 'approve')}>Approve</Button>
                      <Button size="sm" variant="outline" onClick={() => approveExtraDuty(ed.id, 'reject')}>Reject</Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {pendingCompOff.length > 0 && (
            <div className="mb-4">
              <h3 className="font-semibold text-sm mb-2">Pending Comp-Off Approvals</h3>
              {pendingCompOff.map((co: any) => (
                <Card key={co.id} className="mb-2">
                  <CardContent className="p-3 flex justify-between items-center">
                    <div>
                      <p className="text-sm font-medium">{co.staff_full_name || co.staff_name}</p>
                      <p className="text-xs text-muted-foreground">Comp-Off: {new Date(co.comp_off_date).toLocaleDateString("en-IN", {weekday:"short",day:"numeric",month:"short"})} | Balance: {co.balance_before}</p>
                    </div>
                    <div className="flex gap-1">
                      <Button size="sm" onClick={() => approveCompOff(co.id, 'approve')}>Approve</Button>
                      <Button size="sm" variant="outline" onClick={() => approveCompOff(co.id, 'reject')}>Reject</Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}

          {pendingCounts.total === 0 && <Card><CardContent className="p-8 text-center text-muted-foreground">No pending approvals.</CardContent></Card>}
        </div>
      )}

      <Dialog open={showSwapForm} onOpenChange={setShowSwapForm}>
        <DialogContent>
          <DialogHeader><DialogTitle>Request Shift Swap</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Your Shift Date</Label><Input type="date" value={swapForm.requester_date} onChange={e => setSwapForm({ ...swapForm, requester_date: e.target.value })} /></div>
            <div>
              <Label>Swap With</Label>
              <Select value={String(swapForm.target_staff_id)} onValueChange={v => setSwapForm({ ...swapForm, target_staff_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select staff..." /></SelectTrigger>
                <SelectContent>{users.map((u: any) => <SelectItem key={u.id} value={String(u.id)}>{u.full_name || u.username}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Their Shift Date</Label><Input type="date" value={swapForm.target_date} onChange={e => setSwapForm({ ...swapForm, target_date: e.target.value })} /></div>
            <div><Label>Reason</Label><Input value={swapForm.reason} onChange={e => setSwapForm({ ...swapForm, reason: e.target.value })} placeholder="Why do you need this swap?" /></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={submitSwap}>Submit Request</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showExtraDutyForm} onOpenChange={setShowExtraDutyForm}>
        <DialogContent>
          <DialogHeader><DialogTitle>Request Extra Duty</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Date</Label><Input type="date" value={extraDutyForm.requested_date} onChange={e => setExtraDutyForm({ ...extraDutyForm, requested_date: e.target.value })} /></div>
            <div>
              <Label>Department</Label>
              <Select value={String(extraDutyForm.department_id)} onValueChange={v => setExtraDutyForm({ ...extraDutyForm, department_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                <SelectContent>{depts.map((d: any) => <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Shift</Label>
              <Select value={String(extraDutyForm.requested_shift_id)} onValueChange={v => setExtraDutyForm({ ...extraDutyForm, requested_shift_id: parseInt(v) })}>
                <SelectTrigger><SelectValue placeholder="Select shift..." /></SelectTrigger>
                <SelectContent>{shifts.filter((s: any) => s.is_working_shift).map((s: any) => <SelectItem key={s.id} value={String(s.id)}><span className="inline-block w-3 h-3 rounded mr-1" style={{ backgroundColor: s.color_code }}></span>{s.shift_code} - {s.shift_name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Reason</Label><Input value={extraDutyForm.reason} onChange={e => setExtraDutyForm({ ...extraDutyForm, reason: e.target.value })} placeholder="Reason for extra duty" /></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={submitExtraDuty}>Submit Request</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showCompOffForm} onOpenChange={setShowCompOffForm}>
        <DialogContent>
          <DialogHeader><DialogTitle>Request Comp-Off</DialogTitle></DialogHeader>
          <div className="grid gap-3">
            <div><Label>Comp-Off Date</Label><Input type="date" value={compOffForm.comp_off_date} onChange={e => setCompOffForm({ ...compOffForm, comp_off_date: e.target.value })} /></div>
            <div><Label>Earned From Date</Label><Input type="date" value={compOffForm.comp_off_earned_from_date} onChange={e => setCompOffForm({ ...compOffForm, comp_off_earned_from_date: e.target.value })} /></div>
            <div><Label>Earned From Shift</Label><Input value={compOffForm.comp_off_earned_shift} onChange={e => setCompOffForm({ ...compOffForm, comp_off_earned_shift: e.target.value })} placeholder="e.g. Morning on 15-Apr" /></div>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <DialogFooter><Button onClick={submitCompOff}>Submit Request</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function DutyRoster() {
  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">Duty Roster Management</h1>
      <Tabs defaultValue="dashboard">
        <TabsList className="mb-4 flex-wrap">
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="roster-planning">Roster Planning</TabsTrigger>
          <TabsTrigger value="oncall">On-Call</TabsTrigger>
          <TabsTrigger value="self-service">Self-Service</TabsTrigger>
          <TabsTrigger value="attendance">Attendance</TabsTrigger>
          <TabsTrigger value="handover">Handover</TabsTrigger>
          <TabsTrigger value="compliance">Compliance</TabsTrigger>
          <TabsTrigger value="payroll-feed">Payroll Feed</TabsTrigger>
          <TabsTrigger value="multi-branch">Multi-Branch</TabsTrigger>
          <TabsTrigger value="analytics">Analytics</TabsTrigger>
          <TabsTrigger value="optimizer">Optimizer</TabsTrigger>
          <TabsTrigger value="locum">Locum Staff</TabsTrigger>
          <TabsTrigger value="fatigue">Fatigue</TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
          <TabsTrigger value="emergency">Emergency</TabsTrigger>
          <TabsTrigger value="training">Training</TabsTrigger>
          <TabsTrigger value="shifts">Shift Master</TabsTrigger>
          <TabsTrigger value="dept-config">Dept Config</TabsTrigger>
          <TabsTrigger value="certifications">Certifications</TabsTrigger>
          <TabsTrigger value="holidays">Holiday Calendar</TabsTrigger>
          <TabsTrigger value="staff-profiles">Staff Profiles</TabsTrigger>
          <TabsTrigger value="config">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="dashboard"><DashboardTab /></TabsContent>
        <TabsContent value="roster-planning"><RosterPlanningTab /></TabsContent>
        <TabsContent value="oncall"><OnCallTab /></TabsContent>
        <TabsContent value="self-service"><SelfServiceTab /></TabsContent>
        <TabsContent value="attendance"><AttendanceTab /></TabsContent>
        <TabsContent value="handover"><HandoverTab /></TabsContent>
        <TabsContent value="compliance"><ComplianceTab /></TabsContent>
        <TabsContent value="payroll-feed"><PayrollFeedTab /></TabsContent>
        <TabsContent value="multi-branch"><MultiBranchTab /></TabsContent>
        <TabsContent value="analytics"><AnalyticsTab /></TabsContent>
        <TabsContent value="optimizer"><OptimizerTab /></TabsContent>
        <TabsContent value="locum"><LocumTab /></TabsContent>
        <TabsContent value="fatigue"><FatigueTab /></TabsContent>
        <TabsContent value="templates"><TemplatesTab /></TabsContent>
        <TabsContent value="emergency"><EmergencyTab /></TabsContent>
        <TabsContent value="training"><TrainingTab /></TabsContent>
        <TabsContent value="shifts"><ShiftMasterTab /></TabsContent>
        <TabsContent value="dept-config"><DeptConfigTab /></TabsContent>
        <TabsContent value="certifications"><CertificationsTab /></TabsContent>
        <TabsContent value="holidays"><HolidayCalendarTab /></TabsContent>
        <TabsContent value="staff-profiles"><StaffProfilesTab /></TabsContent>
        <TabsContent value="config"><ConfigTab /></TabsContent>
      </Tabs>
    </div>
  );
}
