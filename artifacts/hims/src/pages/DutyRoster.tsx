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

const API = "/api";
const getToken = () => localStorage.getItem("hims_access_token") || "";
const apiFetch = async (url: string, opts?: any) => {
  const r = await fetch(`${API}${url}`, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${getToken()}`, ...opts?.headers } });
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
  useEffect(() => { apiFetch("/roster/dashboard").then(setData); }, []);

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

export default function DutyRoster() {
  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">Duty Roster Management</h1>
      <Tabs defaultValue="dashboard">
        <TabsList className="mb-4 flex-wrap">
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="shifts">Shift Master</TabsTrigger>
          <TabsTrigger value="dept-config">Dept Config</TabsTrigger>
          <TabsTrigger value="certifications">Certifications</TabsTrigger>
          <TabsTrigger value="holidays">Holiday Calendar</TabsTrigger>
          <TabsTrigger value="staff-profiles">Staff Profiles</TabsTrigger>
          <TabsTrigger value="config">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="dashboard"><DashboardTab /></TabsContent>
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
