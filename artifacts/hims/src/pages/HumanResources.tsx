import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  Users, Clock, CalendarDays, Wallet, ClipboardList,
  Briefcase, GraduationCap, Shield, Plus, Search,
  UserPlus, CheckCircle, XCircle, AlertTriangle, Building2,
  ArrowUpDown, FileText, BadgeCheck, TrendingUp,
  LogOut, ChevronRight, DollarSign, ArrowLeft, BarChart3, Star, Settings,
} from "lucide-react";
import AnalyticsTab from "./hr/AnalyticsTab";
import AppraisalTab from "./hr/AppraisalTab";
import AttendanceBiometricsTab from "./hr/AttendanceBiometricsTab";
import HRSettingsTab from "./hr/HRSettingsTab";

const API = import.meta.env.VITE_API_URL || "/api";

function useFetch<T>(key: readonly unknown[], url: string) {
  return useQuery<T>({ queryKey: key as unknown[], queryFn: () => authFetch(`${API}${url}`).then(r => r.json()) });
}

const tabs = [
  { value: "employees", label: "Employee Directory", icon: <Users className="h-3.5 w-3.5 mr-1" /> },
  { value: "attendance", label: "Attendance & Biometrics", icon: <Clock className="h-3.5 w-3.5 mr-1" /> },
  { value: "leaves", label: "Leave Management", icon: <CalendarDays className="h-3.5 w-3.5 mr-1" /> },
  { value: "payroll", label: "Payroll", icon: <Wallet className="h-3.5 w-3.5 mr-1" /> },
  { value: "roster", label: "Duty Roster", icon: <ClipboardList className="h-3.5 w-3.5 mr-1" /> },
  { value: "recruitment", label: "Recruitment", icon: <Briefcase className="h-3.5 w-3.5 mr-1" /> },
  { value: "training", label: "Training", icon: <GraduationCap className="h-3.5 w-3.5 mr-1" /> },
  { value: "compliance", label: "Compliance", icon: <Shield className="h-3.5 w-3.5 mr-1" /> },
  { value: "separation", label: "Separation / Exit", icon: <LogOut className="h-3.5 w-3.5 mr-1" /> },
  { value: "analytics", label: "Analytics & Reports", icon: <BarChart3 className="h-3.5 w-3.5 mr-1" /> },
  { value: "appraisal", label: "Performance Appraisal", icon: <Star className="h-3.5 w-3.5 mr-1" /> },
  { value: "settings", label: "HR Settings", icon: <Settings className="h-3.5 w-3.5 mr-1" /> },
];

export default function HumanResources() {
  const [activeTab, setActiveTab] = useState("employees");
  const { data: stats } = useFetch<any>(["hr-stats"], "/hr/stats");

  return (
    <div className="flex-1 space-y-4 p-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Human Resources</h2>
        <p className="text-sm text-muted-foreground">Workforce Management & Administration</p>
      </div>

      <div className="grid grid-cols-5 gap-3">
        <StatCard icon={<Users className="h-5 w-5 text-blue-600" />} label="Total Employees" value={stats?.totalEmployees ?? 0} />
        <StatCard icon={<Clock className="h-5 w-5 text-emerald-600" />} label="Today Attendance" value={stats?.todayAttendance ?? 0} />
        <StatCard icon={<CalendarDays className="h-5 w-5 text-amber-600" />} label="Pending Leaves" value={stats?.pendingLeaves ?? 0} />
        <StatCard icon={<Briefcase className="h-5 w-5 text-violet-600" />} label="Open Positions" value={stats?.openPositions ?? 0} />
        <StatCard icon={<Shield className="h-5 w-5 text-red-600" />} label="Compliance Due" value={stats?.pendingCompliance ?? 0} />
      </div>

      <div className="flex flex-wrap gap-1 border-b pb-1">
        {tabs.map((t) => (
          <button key={t.value} onClick={() => setActiveTab(t.value)}
            className={`flex items-center px-3 py-2 text-sm font-medium rounded-t transition-colors ${activeTab === t.value ? "bg-white border-b-2 border-primary text-primary" : "text-muted-foreground hover:text-foreground"}`}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {activeTab === "employees" && <EmployeesTab />}
      {activeTab === "attendance" && <AttendanceBiometricsTab />}
      {activeTab === "leaves" && <LeavesTab />}
      {activeTab === "payroll" && <PayrollTab />}
      {activeTab === "roster" && <DutyRosterTab />}
      {activeTab === "recruitment" && <RecruitmentTab />}
      {activeTab === "training" && <TrainingTab />}
      {activeTab === "compliance" && <ComplianceTab />}
      {activeTab === "separation" && <SeparationTab />}
      {activeTab === "analytics" && <AnalyticsTab />}
      {activeTab === "appraisal" && <AppraisalTab />}
      {activeTab === "settings" && <HRSettingsTab />}
    </div>
  );
}

function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <div className="rounded-lg border bg-card p-4 flex items-center gap-3">
      <div className="p-2 rounded-full bg-muted/40">{icon}</div>
      <div>
        <p className="text-2xl font-bold">{value}</p>
        <p className="text-xs text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    active: "bg-emerald-50 text-emerald-700", inactive: "bg-gray-100 text-gray-600",
    present: "bg-emerald-50 text-emerald-700", absent: "bg-red-50 text-red-700",
    late: "bg-amber-50 text-amber-700", "half-day": "bg-orange-50 text-orange-700",
    pending: "bg-amber-50 text-amber-700", approved: "bg-emerald-50 text-emerald-700",
    rejected: "bg-red-50 text-red-700", cancelled: "bg-gray-100 text-gray-600",
    draft: "bg-gray-100 text-gray-600", processed: "bg-blue-50 text-blue-700",
    paid: "bg-emerald-50 text-emerald-700",
    open: "bg-blue-50 text-blue-700", closed: "bg-gray-100 text-gray-600",
    applied: "bg-blue-50 text-blue-700", shortlisted: "bg-violet-50 text-violet-700",
    interviewed: "bg-amber-50 text-amber-700", selected: "bg-emerald-50 text-emerald-700",
    upcoming: "bg-blue-50 text-blue-700", ongoing: "bg-emerald-50 text-emerald-700",
    completed: "bg-gray-100 text-gray-600",
    assigned: "bg-blue-50 text-blue-700", scheduled: "bg-blue-50 text-blue-700",
    overdue: "bg-red-50 text-red-700",
  };
  return <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${colors[status] || "bg-gray-100 text-gray-600"}`}>{status}</span>;
}

// ─── EMPLOYEES TAB ───
function EmployeesTab() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);

  const { data: employees = [] } = useFetch<any[]>(["hr-employees", search, statusFilter, typeFilter],
    `/hr/employees?search=${search}${statusFilter !== "all" ? `&status=${statusFilter}` : ""}${typeFilter !== "all" ? `&employmentType=${typeFilter}` : ""}`);
  const { data: departments = [] } = useFetch<any[]>(["departments"], "/departments");
  const { data: designations = [] } = useFetch<any[]>(["hr-designations"], "/hr/designations");

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/employees`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-employees"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); setShowAdd(false); },
  });

  const [form, setForm] = useState<any>({ firstName: "", lastName: "", dateOfJoining: new Date().toISOString().split("T")[0], employmentType: "full-time" });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search employees..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
          </SelectContent>
        </Select>
        <Select value={typeFilter} onValueChange={setTypeFilter}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Types</SelectItem>
            <SelectItem value="full-time">Full-time</SelectItem>
            <SelectItem value="part-time">Part-time</SelectItem>
            <SelectItem value="consultant">Consultant</SelectItem>
            <SelectItem value="locum">Locum</SelectItem>
            <SelectItem value="casual">Casual</SelectItem>
          </SelectContent>
        </Select>
        <Dialog open={showAdd} onOpenChange={setShowAdd}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-1" /> Add Employee</Button>
          </DialogTrigger>
          <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Add New Employee</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-4">
              <div><Label>First Name *</Label><Input value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} /></div>
              <div><Label>Last Name *</Label><Input value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} /></div>
              <div><Label>Email</Label><Input type="email" value={form.email || ""} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              <div><Label>Phone</Label><Input value={form.phone || ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
              <div><Label>Gender</Label>
                <Select value={form.gender || ""} onValueChange={(v) => setForm({ ...form, gender: v })}>
                  <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent><SelectItem value="Male">Male</SelectItem><SelectItem value="Female">Female</SelectItem><SelectItem value="Other">Other</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label>Date of Birth</Label><Input type="date" value={form.dateOfBirth || ""} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} /></div>
              <div><Label>Date of Joining *</Label><Input type="date" value={form.dateOfJoining} onChange={(e) => setForm({ ...form, dateOfJoining: e.target.value })} /></div>
              <div><Label>Employment Type</Label>
                <Select value={form.employmentType} onValueChange={(v) => setForm({ ...form, employmentType: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="full-time">Full-time</SelectItem><SelectItem value="part-time">Part-time</SelectItem>
                    <SelectItem value="consultant">Consultant</SelectItem><SelectItem value="locum">Locum</SelectItem><SelectItem value="casual">Casual</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Department</Label>
                <Select value={form.departmentId?.toString() || ""} onValueChange={(v) => setForm({ ...form, departmentId: parseInt(v) })}>
                  <SelectTrigger><SelectValue placeholder="Select department" /></SelectTrigger>
                  <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Designation</Label>
                <Select value={form.designationId?.toString() || ""} onValueChange={(v) => setForm({ ...form, designationId: parseInt(v) })}>
                  <SelectTrigger><SelectValue placeholder="Select designation" /></SelectTrigger>
                  <SelectContent>{designations.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.title}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Specialization</Label><Input value={form.specialization || ""} onChange={(e) => setForm({ ...form, specialization: e.target.value })} /></div>
              <div><Label>Base Salary</Label><Input type="number" value={form.baseSalary || ""} onChange={(e) => setForm({ ...form, baseSalary: e.target.value })} /></div>
              <div><Label>Aadhaar Number</Label><Input value={form.aadhaarNumber || ""} onChange={(e) => setForm({ ...form, aadhaarNumber: e.target.value })} /></div>
              <div><Label>PAN Number</Label><Input value={form.panNumber || ""} onChange={(e) => setForm({ ...form, panNumber: e.target.value })} /></div>
              <div><Label>PF Number</Label><Input value={form.pfNumber || ""} onChange={(e) => setForm({ ...form, pfNumber: e.target.value })} /></div>
              <div><Label>ESI Number</Label><Input value={form.esiNumber || ""} onChange={(e) => setForm({ ...form, esiNumber: e.target.value })} /></div>
              <div><Label>Bank Name</Label><Input value={form.bankName || ""} onChange={(e) => setForm({ ...form, bankName: e.target.value })} /></div>
              <div><Label>Bank Account</Label><Input value={form.bankAccountNumber || ""} onChange={(e) => setForm({ ...form, bankAccountNumber: e.target.value })} /></div>
              <div><Label>IFSC Code</Label><Input value={form.ifscCode || ""} onChange={(e) => setForm({ ...form, ifscCode: e.target.value })} /></div>
              <div><Label>Blood Group</Label><Input value={form.bloodGroup || ""} onChange={(e) => setForm({ ...form, bloodGroup: e.target.value })} /></div>
              <div className="col-span-2"><Label>Address</Label><Textarea value={form.address || ""} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
              <div><Label>Emergency Contact</Label><Input value={form.emergencyContact || ""} onChange={(e) => setForm({ ...form, emergencyContact: e.target.value })} /></div>
              <div><Label>Emergency Phone</Label><Input value={form.emergencyPhone || ""} onChange={(e) => setForm({ ...form, emergencyPhone: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.firstName || !form.lastName}>Save Employee</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/40 text-xs text-muted-foreground">
              <th className="text-left py-2.5 px-3 font-medium">Employee</th>
              <th className="text-left py-2.5 px-3 font-medium">Code</th>
              <th className="text-left py-2.5 px-3 font-medium">Department</th>
              <th className="text-left py-2.5 px-3 font-medium">Designation</th>
              <th className="text-left py-2.5 px-3 font-medium">Type</th>
              <th className="text-left py-2.5 px-3 font-medium">Joined</th>
              <th className="text-center py-2.5 px-3 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {employees.length === 0 && <tr><td colSpan={7} className="text-center py-8 text-muted-foreground">No employees found. Add your first employee to get started.</td></tr>}
            {employees.map((emp: any) => (
              <tr key={emp.id} className="border-t hover:bg-muted/20">
                <td className="py-2.5 px-3 font-medium">{emp.firstName} {emp.lastName}</td>
                <td className="py-2.5 px-3 text-muted-foreground font-mono text-xs">{emp.employeeCode}</td>
                <td className="py-2.5 px-3">{emp.departmentName || "--"}</td>
                <td className="py-2.5 px-3">{emp.designationTitle || "--"}</td>
                <td className="py-2.5 px-3"><span className="px-2 py-0.5 rounded text-xs bg-slate-100">{emp.employmentType}</span></td>
                <td className="py-2.5 px-3 text-muted-foreground">{emp.dateOfJoining}</td>
                <td className="py-2.5 px-3 text-center"><StatusBadge status={emp.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── ATTENDANCE TAB ───
function AttendanceTab() {
  const qc = useQueryClient();
  const [dateFilter, setDateFilter] = useState(new Date().toISOString().split("T")[0]);
  const [showMark, setShowMark] = useState(false);

  const { data: attendance = [] } = useFetch<any[]>(["hr-attendance", dateFilter], `/hr/attendance?date=${dateFilter}`);
  const { data: employees = [] } = useFetch<any[]>(["hr-employees"], "/hr/employees");
  const { data: shifts = [] } = useFetch<any[]>(["hr-shifts"], "/hr/shifts");

  const [form, setForm] = useState<any>({ employeeId: "", date: dateFilter, status: "present", source: "manual" });

  const markMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/attendance`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, employeeId: parseInt(data.employeeId), shiftId: data.shiftId ? parseInt(data.shiftId) : undefined }) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-attendance"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); setShowMark(false); },
  });

  const presentCount = attendance.filter((a: any) => a.status === "present").length;
  const absentCount = attendance.filter((a: any) => a.status === "absent").length;
  const lateCount = attendance.filter((a: any) => a.status === "late").length;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="w-44" />
        <div className="flex gap-2 text-xs">
          <span className="px-2 py-1 rounded bg-emerald-50 text-emerald-700">Present: {presentCount}</span>
          <span className="px-2 py-1 rounded bg-red-50 text-red-700">Absent: {absentCount}</span>
          <span className="px-2 py-1 rounded bg-amber-50 text-amber-700">Late: {lateCount}</span>
        </div>
        <div className="flex-1" />
        <Dialog open={showMark} onOpenChange={setShowMark}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Mark Attendance</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Mark Attendance</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Employee *</Label>
                <Select value={form.employeeId} onValueChange={(v) => setForm({ ...form, employeeId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                  <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id.toString()}>{e.firstName} {e.lastName} ({e.employeeCode})</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Date</Label><Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></div>
              <div><Label>Shift</Label>
                <Select value={form.shiftId || ""} onValueChange={(v) => setForm({ ...form, shiftId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select shift" /></SelectTrigger>
                  <SelectContent>{shifts.map((s: any) => <SelectItem key={s.id} value={s.id.toString()}>{s.name} ({s.startTime}-{s.endTime})</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Status</Label>
                <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="present">Present</SelectItem><SelectItem value="absent">Absent</SelectItem>
                    <SelectItem value="late">Late</SelectItem><SelectItem value="half-day">Half Day</SelectItem>
                    <SelectItem value="on-leave">On Leave</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Source</Label>
                <Select value={form.source} onValueChange={(v) => setForm({ ...form, source: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="manual">Manual</SelectItem><SelectItem value="biometric">Biometric</SelectItem><SelectItem value="app">Mobile App</SelectItem></SelectContent>
                </Select>
              </div>
              <div><Label>Remarks</Label><Input value={form.remarks || ""} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowMark(false)}>Cancel</Button>
              <Button onClick={() => markMutation.mutate(form)} disabled={!form.employeeId}>Save</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2.5 px-3 font-medium">Employee</th>
            <th className="text-left py-2.5 px-3 font-medium">Code</th>
            <th className="text-left py-2.5 px-3 font-medium">Shift</th>
            <th className="text-left py-2.5 px-3 font-medium">Check In</th>
            <th className="text-left py-2.5 px-3 font-medium">Check Out</th>
            <th className="text-left py-2.5 px-3 font-medium">Source</th>
            <th className="text-center py-2.5 px-3 font-medium">Status</th>
          </tr></thead>
          <tbody>
            {attendance.length === 0 && <tr><td colSpan={7} className="text-center py-8 text-muted-foreground">No attendance records for this date.</td></tr>}
            {attendance.map((a: any) => (
              <tr key={a.id} className="border-t hover:bg-muted/20">
                <td className="py-2.5 px-3 font-medium">{a.employeeName}</td>
                <td className="py-2.5 px-3 text-muted-foreground font-mono text-xs">{a.employeeCode}</td>
                <td className="py-2.5 px-3">{a.shiftName || "--"}</td>
                <td className="py-2.5 px-3">{a.checkIn ? new Date(a.checkIn).toLocaleTimeString() : "--"}</td>
                <td className="py-2.5 px-3">{a.checkOut ? new Date(a.checkOut).toLocaleTimeString() : "--"}</td>
                <td className="py-2.5 px-3 text-xs">{a.source}</td>
                <td className="py-2.5 px-3 text-center"><StatusBadge status={a.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── LEAVES TAB ───
function LeavesTab() {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showApply, setShowApply] = useState(false);

  const { data: leaves = [] } = useFetch<any[]>(["hr-leaves", statusFilter], `/hr/leaves${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: employees = [] } = useFetch<any[]>(["hr-employees"], "/hr/employees");
  const { data: leaveTypes = [] } = useFetch<any[]>(["hr-leave-types"], "/hr/leave-types");

  const [form, setForm] = useState<any>({ employeeId: "", leaveTypeId: "", fromDate: "", toDate: "", days: "1", reason: "" });

  const applyMutation = useMutation({
    mutationFn: async (data: any) => {
      const r = await authFetch(`${API}/hr/leaves`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, employeeId: parseInt(data.employeeId), leaveTypeId: parseInt(data.leaveTypeId) }) });
      if (!r.ok) { const err = await r.json().catch(() => ({})); throw new Error(err.error || "Failed to submit leave"); }
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-leaves"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); setShowApply(false); setForm({ employeeId: "", leaveTypeId: "", fromDate: "", toDate: "", days: "1", reason: "" }); },
  });

  const approveMutation = useMutation({
    mutationFn: async (id: number) => { const r = await authFetch(`${API}/hr/leaves/${id}/approve`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ approvedBy: 1 }) }); if (!r.ok) throw new Error("Failed to approve"); return r.json(); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-leaves"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); },
  });

  const rejectMutation = useMutation({
    mutationFn: async (id: number) => { const r = await authFetch(`${API}/hr/leaves/${id}/reject`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rejectionReason: "Not approved" }) }); if (!r.ok) throw new Error("Failed to reject"); return r.json(); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-leaves"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Leaves</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="rejected">Rejected</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Dialog open={showApply} onOpenChange={setShowApply}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Apply Leave</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Apply for Leave</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Employee *</Label>
                <Select value={form.employeeId} onValueChange={(v) => setForm({ ...form, employeeId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                  <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id.toString()}>{e.firstName} {e.lastName}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Leave Type *</Label>
                <Select value={form.leaveTypeId} onValueChange={(v) => setForm({ ...form, leaveTypeId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
                  <SelectContent>{leaveTypes.map((lt: any) => <SelectItem key={lt.id} value={lt.id.toString()}>{lt.name} ({lt.code})</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>From Date *</Label><Input type="date" value={form.fromDate} onChange={(e) => setForm({ ...form, fromDate: e.target.value })} /></div>
                <div><Label>To Date *</Label><Input type="date" value={form.toDate} onChange={(e) => setForm({ ...form, toDate: e.target.value })} /></div>
              </div>
              <div><Label>Days</Label><Input type="number" step="0.5" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} /></div>
              <div><Label>Reason</Label><Textarea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></div>
            </div>
            {applyMutation.isError && <p className="text-sm text-red-600">{(applyMutation.error as Error)?.message || "Failed to submit"}</p>}
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowApply(false)}>Cancel</Button>
              <Button onClick={() => applyMutation.mutate(form)} disabled={!form.employeeId || !form.leaveTypeId || !form.fromDate || !form.toDate || applyMutation.isPending}>{applyMutation.isPending ? "Submitting..." : "Submit"}</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2.5 px-3 font-medium">Employee</th>
            <th className="text-left py-2.5 px-3 font-medium">Leave Type</th>
            <th className="text-left py-2.5 px-3 font-medium">From</th>
            <th className="text-left py-2.5 px-3 font-medium">To</th>
            <th className="text-center py-2.5 px-3 font-medium">Days</th>
            <th className="text-left py-2.5 px-3 font-medium">Reason</th>
            <th className="text-center py-2.5 px-3 font-medium">Status</th>
            <th className="text-center py-2.5 px-3 font-medium">Actions</th>
          </tr></thead>
          <tbody>
            {leaves.length === 0 && <tr><td colSpan={8} className="text-center py-8 text-muted-foreground">No leave applications found.</td></tr>}
            {leaves.map((l: any) => (
              <tr key={l.id} className="border-t hover:bg-muted/20">
                <td className="py-2.5 px-3 font-medium">{l.employeeName}</td>
                <td className="py-2.5 px-3">{l.leaveTypeName}</td>
                <td className="py-2.5 px-3">{l.fromDate}</td>
                <td className="py-2.5 px-3">{l.toDate}</td>
                <td className="py-2.5 px-3 text-center">{l.days}</td>
                <td className="py-2.5 px-3 text-xs text-muted-foreground max-w-[200px] truncate">{l.reason || "--"}</td>
                <td className="py-2.5 px-3 text-center"><StatusBadge status={l.status} /></td>
                <td className="py-2.5 px-3 text-center">
                  {l.status === "pending" && (
                    <div className="flex gap-1 justify-center">
                      <Button size="sm" variant="ghost" className="h-7 text-emerald-600" onClick={() => approveMutation.mutate(l.id)}><CheckCircle className="h-3.5 w-3.5" /></Button>
                      <Button size="sm" variant="ghost" className="h-7 text-red-600" onClick={() => rejectMutation.mutate(l.id)}><XCircle className="h-3.5 w-3.5" /></Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── PAYROLL TAB ───
function PayrollTab() {
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [selectedPayroll, setSelectedPayroll] = useState<number | null>(null);

  const { data: payrolls = [] } = useFetch<any[]>(["hr-payroll"], "/hr/payroll");
  const { data: payslips = [] } = useFetch<any[]>(["hr-payslips", selectedPayroll], selectedPayroll ? `/hr/payslips?payrollId=${selectedPayroll}` : "/hr/payslips");

  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const [form, setForm] = useState({ month: new Date().getMonth() + 1, year: new Date().getFullYear() });

  const createMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/payroll`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-payroll"] }); setShowCreate(false); },
  });

  const processMutation = useMutation({
    mutationFn: (id: number) => authFetch(`${API}/hr/payroll/${id}/process`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ processedBy: "HR Manager" }) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-payroll"] }); qc.invalidateQueries({ queryKey: ["hr-payslips"] }); },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h3 className="text-lg font-semibold">Payroll Batches</h3>
        <div className="flex-1" />
        <Dialog open={showCreate} onOpenChange={setShowCreate}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Create Payroll</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Payroll Batch</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Month</Label>
                <Select value={form.month.toString()} onValueChange={(v) => setForm({ ...form, month: parseInt(v) })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{months.map((m, i) => <SelectItem key={i} value={(i + 1).toString()}>{m}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Year</Label><Input type="number" value={form.year} onChange={(e) => setForm({ ...form, year: parseInt(e.target.value) })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button onClick={() => createMutation.mutate(form)}>Create</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {payrolls.length === 0 && <div className="col-span-3 text-center py-8 text-muted-foreground border rounded-lg">No payroll batches yet. Create one to get started.</div>}
        {payrolls.map((p: any) => (
          <div key={p.id} className={`border rounded-lg p-4 cursor-pointer transition-colors ${selectedPayroll === p.id ? "border-primary bg-primary/5" : "hover:bg-muted/20"}`}
            onClick={() => setSelectedPayroll(selectedPayroll === p.id ? null : p.id)}>
            <div className="flex items-center justify-between mb-2">
              <span className="font-semibold">{months[p.month - 1]} {p.year}</span>
              <StatusBadge status={p.status} />
            </div>
            <div className="text-xs text-muted-foreground space-y-1">
              <div>Employees: {p.totalEmployees}</div>
              <div>Gross: {parseFloat(p.totalGross || 0).toLocaleString("en-IN", { style: "currency", currency: "INR" })}</div>
              <div>Net: {parseFloat(p.totalNet || 0).toLocaleString("en-IN", { style: "currency", currency: "INR" })}</div>
            </div>
            {p.status === "draft" && (
              <Button size="sm" className="mt-2 w-full" onClick={(e) => { e.stopPropagation(); processMutation.mutate(p.id); }}>
                <TrendingUp className="h-3.5 w-3.5 mr-1" /> Process Payroll
              </Button>
            )}
          </div>
        ))}
      </div>

      {selectedPayroll && payslips.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold mb-2">Payslips</h4>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2.5 px-3 font-medium">Employee</th>
                <th className="text-right py-2.5 px-3 font-medium">Basic</th>
                <th className="text-right py-2.5 px-3 font-medium">HRA</th>
                <th className="text-right py-2.5 px-3 font-medium">Gross</th>
                <th className="text-right py-2.5 px-3 font-medium">PF</th>
                <th className="text-right py-2.5 px-3 font-medium">ESI</th>
                <th className="text-right py-2.5 px-3 font-medium">TDS</th>
                <th className="text-right py-2.5 px-3 font-medium">Net Pay</th>
              </tr></thead>
              <tbody>
                {payslips.map((ps: any) => (
                  <tr key={ps.id} className="border-t hover:bg-muted/20">
                    <td className="py-2.5 px-3 font-medium">{ps.employeeName}<br/><span className="text-xs text-muted-foreground">{ps.employeeCode}</span></td>
                    <td className="py-2.5 px-3 text-right">{parseFloat(ps.basicPay).toLocaleString()}</td>
                    <td className="py-2.5 px-3 text-right">{parseFloat(ps.hra).toLocaleString()}</td>
                    <td className="py-2.5 px-3 text-right font-medium">{parseFloat(ps.grossPay).toLocaleString()}</td>
                    <td className="py-2.5 px-3 text-right text-red-600">{parseFloat(ps.pfDeduction).toLocaleString()}</td>
                    <td className="py-2.5 px-3 text-right text-red-600">{parseFloat(ps.esiDeduction).toLocaleString()}</td>
                    <td className="py-2.5 px-3 text-right text-red-600">{parseFloat(ps.tds).toLocaleString()}</td>
                    <td className="py-2.5 px-3 text-right font-bold text-emerald-700">{parseFloat(ps.netPay).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── DUTY ROSTER TAB ───
function DutyRosterTab() {
  const qc = useQueryClient();
  const today = new Date().toISOString().split("T")[0];
  const [dateFrom, setDateFrom] = useState(today);
  const [dateTo, setDateTo] = useState(today);
  const [showAdd, setShowAdd] = useState(false);

  const { data: roster = [] } = useFetch<any[]>(["hr-duty-roster", dateFrom, dateTo], `/hr/duty-roster?from=${dateFrom}&to=${dateTo}`);
  const { data: employees = [] } = useFetch<any[]>(["hr-employees"], "/hr/employees");
  const { data: shifts = [] } = useFetch<any[]>(["hr-shifts"], "/hr/shifts");
  const { data: departments = [] } = useFetch<any[]>(["departments"], "/departments");

  const [form, setForm] = useState<any>({ employeeId: "", shiftId: "", date: today, departmentId: "" });

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/duty-roster`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, employeeId: parseInt(data.employeeId), shiftId: parseInt(data.shiftId), departmentId: data.departmentId ? parseInt(data.departmentId) : undefined }) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-duty-roster"] }); setShowAdd(false); },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <Label className="text-xs whitespace-nowrap">From</Label>
          <Input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="w-40" />
          <Label className="text-xs whitespace-nowrap">To</Label>
          <Input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="w-40" />
        </div>
        <div className="flex-1" />
        <Dialog open={showAdd} onOpenChange={setShowAdd}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Assign Duty</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Assign Duty</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Employee *</Label>
                <Select value={form.employeeId} onValueChange={(v) => setForm({ ...form, employeeId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                  <SelectContent>{employees.map((e: any) => <SelectItem key={e.id} value={e.id.toString()}>{e.firstName} {e.lastName}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Shift *</Label>
                <Select value={form.shiftId} onValueChange={(v) => setForm({ ...form, shiftId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select shift" /></SelectTrigger>
                  <SelectContent>{shifts.map((s: any) => <SelectItem key={s.id} value={s.id.toString()}>{s.name} ({s.startTime}-{s.endTime})</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Date *</Label><Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></div>
              <div><Label>Department</Label>
                <Select value={form.departmentId} onValueChange={(v) => setForm({ ...form, departmentId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select department" /></SelectTrigger>
                  <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.employeeId || !form.shiftId}>Assign</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2.5 px-3 font-medium">Employee</th>
            <th className="text-left py-2.5 px-3 font-medium">Date</th>
            <th className="text-left py-2.5 px-3 font-medium">Shift</th>
            <th className="text-left py-2.5 px-3 font-medium">Time</th>
            <th className="text-left py-2.5 px-3 font-medium">Department</th>
            <th className="text-center py-2.5 px-3 font-medium">Status</th>
          </tr></thead>
          <tbody>
            {roster.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-muted-foreground">No duty assignments for selected dates.</td></tr>}
            {roster.map((r: any) => (
              <tr key={r.id} className="border-t hover:bg-muted/20">
                <td className="py-2.5 px-3 font-medium">{r.employeeName}</td>
                <td className="py-2.5 px-3">{r.date}</td>
                <td className="py-2.5 px-3">{r.shiftName}</td>
                <td className="py-2.5 px-3 text-muted-foreground">{r.shiftStart} - {r.shiftEnd}</td>
                <td className="py-2.5 px-3">{r.departmentName || "--"}</td>
                <td className="py-2.5 px-3 text-center"><StatusBadge status={r.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── RECRUITMENT TAB ───
function RecruitmentTab() {
  const qc = useQueryClient();
  const [showPost, setShowPost] = useState(false);
  const [selectedJob, setSelectedJob] = useState<number | null>(null);

  const { data: jobs = [] } = useFetch<any[]>(["hr-recruitment"], "/hr/recruitment");
  const { data: applicants = [] } = useFetch<any[]>(["hr-applicants", selectedJob], selectedJob ? `/hr/applicants?recruitmentId=${selectedJob}` : "/hr/applicants");
  const { data: departments = [] } = useFetch<any[]>(["departments"], "/departments");
  const { data: designations = [] } = useFetch<any[]>(["hr-designations"], "/hr/designations");

  const [form, setForm] = useState<any>({ title: "", positions: 1, employmentType: "full-time" });
  const [appForm, setAppForm] = useState<any>({ name: "", email: "", phone: "", experience: "", qualification: "" });
  const [showApplicant, setShowApplicant] = useState(false);

  const postMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/recruitment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, departmentId: data.departmentId ? parseInt(data.departmentId) : undefined, designationId: data.designationId ? parseInt(data.designationId) : undefined }) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-recruitment"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); setShowPost(false); },
  });

  const addApplicantMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/applicants`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, recruitmentId: selectedJob }) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-applicants"] }); setShowApplicant(false); },
  });

  const updateStageMutation = useMutation({
    mutationFn: ({ id, stage }: { id: number; stage: string }) => authFetch(`${API}/hr/applicants/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stage }) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-applicants"] }); },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h3 className="text-lg font-semibold">Job Postings</h3>
        <div className="flex-1" />
        <Dialog open={showPost} onOpenChange={setShowPost}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Post Job</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Post New Job</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Job Title *</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Department</Label>
                  <Select value={form.departmentId || ""} onValueChange={(v) => setForm({ ...form, departmentId: v })}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><Label>Designation</Label>
                  <Select value={form.designationId || ""} onValueChange={(v) => setForm({ ...form, designationId: v })}>
                    <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                    <SelectContent>{designations.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.title}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Positions</Label><Input type="number" value={form.positions} onChange={(e) => setForm({ ...form, positions: parseInt(e.target.value) })} /></div>
                <div><Label>Salary Range</Label><Input value={form.salaryRange || ""} onChange={(e) => setForm({ ...form, salaryRange: e.target.value })} /></div>
              </div>
              <div><Label>Description</Label><Textarea value={form.description || ""} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
              <div><Label>Requirements</Label><Textarea value={form.requirements || ""} onChange={(e) => setForm({ ...form, requirements: e.target.value })} /></div>
              <div><Label>Closing Date</Label><Input type="date" value={form.closingDate || ""} onChange={(e) => setForm({ ...form, closingDate: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowPost(false)}>Cancel</Button>
              <Button onClick={() => postMutation.mutate(form)} disabled={!form.title}>Post Job</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {jobs.length === 0 && <div className="col-span-2 text-center py-8 text-muted-foreground border rounded-lg">No job postings yet.</div>}
        {jobs.map((job: any) => (
          <div key={job.id} className={`border rounded-lg p-4 cursor-pointer transition-colors ${selectedJob === job.id ? "border-primary bg-primary/5" : "hover:bg-muted/20"}`}
            onClick={() => setSelectedJob(selectedJob === job.id ? null : job.id)}>
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold">{job.title}</span>
              <StatusBadge status={job.status} />
            </div>
            <div className="text-xs text-muted-foreground">
              {job.departmentName && <span>{job.departmentName}</span>}
              {job.designationTitle && <span> -- {job.designationTitle}</span>}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {job.positions} position(s) | {job.employmentType} {job.salaryRange && `| ${job.salaryRange}`}
            </div>
          </div>
        ))}
      </div>

      {selectedJob && (
        <div>
          <div className="flex items-center gap-3 mb-2">
            <h4 className="text-sm font-semibold">Applicants</h4>
            <div className="flex-1" />
            <Dialog open={showApplicant} onOpenChange={setShowApplicant}>
              <DialogTrigger asChild><Button size="sm"><UserPlus className="h-3.5 w-3.5 mr-1" /> Add Applicant</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader><DialogTitle>Add Applicant</DialogTitle></DialogHeader>
                <div className="space-y-3">
                  <div><Label>Name *</Label><Input value={appForm.name} onChange={(e) => setAppForm({ ...appForm, name: e.target.value })} /></div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Email</Label><Input type="email" value={appForm.email} onChange={(e) => setAppForm({ ...appForm, email: e.target.value })} /></div>
                    <div><Label>Phone</Label><Input value={appForm.phone} onChange={(e) => setAppForm({ ...appForm, phone: e.target.value })} /></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Experience</Label><Input value={appForm.experience} onChange={(e) => setAppForm({ ...appForm, experience: e.target.value })} /></div>
                    <div><Label>Qualification</Label><Input value={appForm.qualification} onChange={(e) => setAppForm({ ...appForm, qualification: e.target.value })} /></div>
                  </div>
                </div>
                <div className="flex justify-end gap-2 mt-4">
                  <Button variant="outline" onClick={() => setShowApplicant(false)}>Cancel</Button>
                  <Button onClick={() => addApplicantMutation.mutate(appForm)} disabled={!appForm.name}>Add</Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2 px-3 font-medium">Name</th>
                <th className="text-left py-2 px-3 font-medium">Email</th>
                <th className="text-left py-2 px-3 font-medium">Experience</th>
                <th className="text-left py-2 px-3 font-medium">Qualification</th>
                <th className="text-center py-2 px-3 font-medium">Stage</th>
                <th className="text-center py-2 px-3 font-medium">Actions</th>
              </tr></thead>
              <tbody>
                {applicants.length === 0 && <tr><td colSpan={6} className="text-center py-6 text-muted-foreground">No applicants yet.</td></tr>}
                {applicants.map((a: any) => (
                  <tr key={a.id} className="border-t hover:bg-muted/20">
                    <td className="py-2 px-3 font-medium">{a.name}</td>
                    <td className="py-2 px-3 text-muted-foreground">{a.email || "--"}</td>
                    <td className="py-2 px-3">{a.experience || "--"}</td>
                    <td className="py-2 px-3">{a.qualification || "--"}</td>
                    <td className="py-2 px-3 text-center"><StatusBadge status={a.stage} /></td>
                    <td className="py-2 px-3 text-center">
                      <Select value="" onValueChange={(v) => updateStageMutation.mutate({ id: a.id, stage: v })}>
                        <SelectTrigger className="h-7 w-28 text-xs"><SelectValue placeholder="Move to..." /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="shortlisted">Shortlist</SelectItem>
                          <SelectItem value="interviewed">Interviewed</SelectItem>
                          <SelectItem value="selected">Selected</SelectItem>
                          <SelectItem value="rejected">Rejected</SelectItem>
                        </SelectContent>
                      </Select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── TRAINING TAB ───
function TrainingTab() {
  const qc = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);

  const { data: programs = [] } = useFetch<any[]>(["hr-training"], "/hr/training");
  const { data: certifications = [] } = useFetch<any[]>(["hr-certifications"], "/hr/certifications");
  const { data: departments = [] } = useFetch<any[]>(["departments"], "/departments");

  const [form, setForm] = useState<any>({ title: "", trainer: "", startDate: "", endDate: "" });

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/training`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data, departmentId: data.departmentId ? parseInt(data.departmentId) : undefined, maxParticipants: data.maxParticipants ? parseInt(data.maxParticipants) : undefined }) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-training"] }); setShowAdd(false); },
  });

  const expiringSoon = certifications.filter((c: any) => {
    if (!c.expiryDate) return false;
    const diff = new Date(c.expiryDate).getTime() - Date.now();
    return diff > 0 && diff < 90 * 24 * 60 * 60 * 1000;
  });

  return (
    <div className="space-y-4">
      {expiringSoon.length > 0 && (
        <div className="border border-amber-200 bg-amber-50 rounded-lg p-3">
          <div className="flex items-center gap-2 text-amber-800 text-sm font-medium mb-1">
            <AlertTriangle className="h-4 w-4" /> Certifications Expiring Soon
          </div>
          <div className="text-xs text-amber-700">
            {expiringSoon.map((c: any) => (
              <div key={c.id}>{c.employeeName} -- {c.name} (expires {c.expiryDate})</div>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <h3 className="text-lg font-semibold">Training Programs</h3>
        <div className="flex-1" />
        <Dialog open={showAdd} onOpenChange={setShowAdd}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Add Program</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Create Training Program</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Title *</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
              <div><Label>Trainer</Label><Input value={form.trainer} onChange={(e) => setForm({ ...form, trainer: e.target.value })} /></div>
              <div><Label>Department</Label>
                <Select value={form.departmentId || ""} onValueChange={(v) => setForm({ ...form, departmentId: v })}>
                  <SelectTrigger><SelectValue placeholder="All departments" /></SelectTrigger>
                  <SelectContent>{departments.map((d: any) => <SelectItem key={d.id} value={d.id.toString()}>{d.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Start Date</Label><Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></div>
                <div><Label>End Date</Label><Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></div>
              </div>
              <div><Label>Max Participants</Label><Input type="number" value={form.maxParticipants || ""} onChange={(e) => setForm({ ...form, maxParticipants: e.target.value })} /></div>
              <div><Label>Description</Label><Textarea value={form.description || ""} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.title}>Create</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {programs.length === 0 && <div className="col-span-3 text-center py-8 text-muted-foreground border rounded-lg">No training programs yet.</div>}
        {programs.map((p: any) => (
          <div key={p.id} className="border rounded-lg p-4">
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold text-sm">{p.title}</span>
              <StatusBadge status={p.status} />
            </div>
            <div className="text-xs text-muted-foreground space-y-0.5">
              {p.trainer && <div>Trainer: {p.trainer}</div>}
              {p.departmentName && <div>Dept: {p.departmentName}</div>}
              {p.startDate && <div>{p.startDate} to {p.endDate || "TBD"}</div>}
              {p.maxParticipants && <div>Max: {p.maxParticipants} participants</div>}
            </div>
          </div>
        ))}
      </div>

      {certifications.length > 0 && (
        <div>
          <h3 className="text-lg font-semibold mb-2">Employee Certifications</h3>
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2 px-3 font-medium">Employee</th>
                <th className="text-left py-2 px-3 font-medium">Certification</th>
                <th className="text-left py-2 px-3 font-medium">Authority</th>
                <th className="text-left py-2 px-3 font-medium">Issue Date</th>
                <th className="text-left py-2 px-3 font-medium">Expiry Date</th>
                <th className="text-center py-2 px-3 font-medium">Status</th>
              </tr></thead>
              <tbody>
                {certifications.map((c: any) => (
                  <tr key={c.id} className="border-t hover:bg-muted/20">
                    <td className="py-2 px-3 font-medium">{c.employeeName}</td>
                    <td className="py-2 px-3">{c.name}</td>
                    <td className="py-2 px-3">{c.issuingAuthority || "--"}</td>
                    <td className="py-2 px-3">{c.issueDate || "--"}</td>
                    <td className="py-2 px-3">{c.expiryDate || "--"}</td>
                    <td className="py-2 px-3 text-center"><StatusBadge status={c.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── COMPLIANCE TAB ───
function ComplianceTab() {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showAdd, setShowAdd] = useState(false);

  const { data: records = [] } = useFetch<any[]>(["hr-compliance", statusFilter], `/hr/compliance${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);

  const [form, setForm] = useState<any>({ type: "ESIC", title: "", dueDate: "", assignedTo: "" });
  const complianceTypes = ["ESIC", "PF", "TDS", "Professional Tax", "Labor Law", "POSH", "Fire Safety", "Medical License", "Other"];

  const addMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/compliance`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-compliance"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); setShowAdd(false); },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, ...data }: any) => authFetch(`${API}/hr/compliance/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-compliance"] }); qc.invalidateQueries({ queryKey: ["hr-stats"] }); },
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
            <SelectItem value="overdue">Overdue</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Dialog open={showAdd} onOpenChange={setShowAdd}>
          <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-1" /> Add Record</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Compliance Record</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Type *</Label>
                <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{complianceTypes.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Title *</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
              <div><Label>Description</Label><Textarea value={form.description || ""} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
              <div><Label>Due Date</Label><Input type="date" value={form.dueDate} onChange={(e) => setForm({ ...form, dueDate: e.target.value })} /></div>
              <div><Label>Assigned To</Label><Input value={form.assignedTo} onChange={(e) => setForm({ ...form, assignedTo: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.title}>Add</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2.5 px-3 font-medium">Type</th>
            <th className="text-left py-2.5 px-3 font-medium">Title</th>
            <th className="text-left py-2.5 px-3 font-medium">Due Date</th>
            <th className="text-left py-2.5 px-3 font-medium">Assigned To</th>
            <th className="text-center py-2.5 px-3 font-medium">Status</th>
            <th className="text-center py-2.5 px-3 font-medium">Actions</th>
          </tr></thead>
          <tbody>
            {records.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-muted-foreground">No compliance records found.</td></tr>}
            {records.map((r: any) => (
              <tr key={r.id} className={`border-t hover:bg-muted/20 ${r.status === "overdue" ? "bg-red-50/30" : ""}`}>
                <td className="py-2.5 px-3"><span className="px-2 py-0.5 rounded text-xs bg-slate-100 font-medium">{r.type}</span></td>
                <td className="py-2.5 px-3 font-medium">{r.title}</td>
                <td className="py-2.5 px-3">{r.dueDate || "--"}</td>
                <td className="py-2.5 px-3">{r.assignedTo || "--"}</td>
                <td className="py-2.5 px-3 text-center"><StatusBadge status={r.status} /></td>
                <td className="py-2.5 px-3 text-center">
                  {r.status !== "completed" && (
                    <Button size="sm" variant="ghost" className="h-7 text-emerald-600 text-xs"
                      onClick={() => updateMutation.mutate({ id: r.id, status: "completed", completedDate: new Date().toISOString().split("T")[0] })}>
                      <CheckCircle className="h-3.5 w-3.5 mr-1" /> Complete
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── SEPARATION / EXIT MANAGEMENT TAB ───
function SeparationTab() {
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("all");
  const [showInitiate, setShowInitiate] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data: separations = [] } = useFetch<any[]>(["hr-separations", statusFilter],
    `/hr/separations${statusFilter !== "all" ? `?status=${statusFilter}` : ""}`);
  const { data: employees = [] } = useFetch<any[]>(["hr-employees-active"], "/hr/employees?status=active");
  const { data: detail } = useQuery<any>({
    queryKey: ["hr-separation-detail", selectedId],
    queryFn: () => authFetch(`${API}/hr/separations/${selectedId}`).then(r => r.json()),
    enabled: !!selectedId,
  });

  const [form, setForm] = useState<any>({
    employeeId: "", type: "resignation", reason: "",
    resignationDate: new Date().toISOString().split("T")[0],
    noticePeriodDays: 30,
  });

  const initiateMutation = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/hr/separations`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...data, employeeId: parseInt(data.employeeId) }),
    }).then(r => r.json()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hr-separations"] });
      setShowInitiate(false);
      setForm({ employeeId: "", type: "resignation", reason: "", resignationDate: new Date().toISOString().split("T")[0], noticePeriodDays: 30 });
    },
  });

  const updateSepMutation = useMutation({
    mutationFn: ({ id, ...data }: any) => authFetch(`${API}/hr/separations/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }).then(r => r.json()),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["hr-separations"] });
      qc.invalidateQueries({ queryKey: ["hr-separation-detail"] });
      qc.invalidateQueries({ queryKey: ["hr-employees"] });
      qc.invalidateQueries({ queryKey: ["hr-stats"] });
    },
  });

  const clearItemMutation = useMutation({
    mutationFn: ({ id, ...data }: any) => authFetch(`${API}/hr/clearance/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-separation-detail"] }); },
  });

  const fnfMutation = useMutation({
    mutationFn: ({ id, ...data }: any) => authFetch(`${API}/hr/fnf/${id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }).then(r => r.json()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-separation-detail"] }); },
  });

  if (selectedId && detail) {
    return <SeparationDetail
      detail={detail}
      onBack={() => setSelectedId(null)}
      onUpdateSep={updateSepMutation.mutate}
      onClearItem={clearItemMutation.mutate}
      onUpdateFnf={fnfMutation.mutate}
    />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="initiated">Initiated</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="clearance">Clearance</SelectItem>
            <SelectItem value="fnf">F&F Pending</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex-1" />
        <Dialog open={showInitiate} onOpenChange={setShowInitiate}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4 mr-1" /> Initiate Separation</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Initiate Separation</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Employee *</Label>
                <Select value={form.employeeId} onValueChange={(v) => setForm({ ...form, employeeId: v })}>
                  <SelectTrigger><SelectValue placeholder="Select employee" /></SelectTrigger>
                  <SelectContent>
                    {employees.map((e: any) => (
                      <SelectItem key={e.id} value={e.id.toString()}>
                        {e.firstName} {e.lastName} ({e.employeeCode})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Type</Label>
                <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="resignation">Resignation</SelectItem>
                    <SelectItem value="termination">Termination</SelectItem>
                    <SelectItem value="retirement">Retirement</SelectItem>
                    <SelectItem value="absconding">Absconding</SelectItem>
                    <SelectItem value="contract-end">Contract End</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div><Label>Resignation / Separation Date</Label>
                <Input type="date" value={form.resignationDate} onChange={(e) => setForm({ ...form, resignationDate: e.target.value })} />
              </div>
              <div><Label>Notice Period (days)</Label>
                <Input type="number" value={form.noticePeriodDays} onChange={(e) => setForm({ ...form, noticePeriodDays: parseInt(e.target.value) || 30 })} />
              </div>
              <div><Label>Reason</Label>
                <Textarea value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Reason for separation..." />
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setShowInitiate(false)}>Cancel</Button>
              <Button onClick={() => initiateMutation.mutate(form)} disabled={!form.employeeId}>Initiate</Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-muted/40 text-xs text-muted-foreground">
              <th className="text-left py-2.5 px-3 font-medium">Employee</th>
              <th className="text-left py-2.5 px-3 font-medium">Code</th>
              <th className="text-left py-2.5 px-3 font-medium">Type</th>
              <th className="text-left py-2.5 px-3 font-medium">Resignation Date</th>
              <th className="text-left py-2.5 px-3 font-medium">Last Working Day</th>
              <th className="text-left py-2.5 px-3 font-medium">Notice</th>
              <th className="text-center py-2.5 px-3 font-medium">Status</th>
              <th className="text-center py-2.5 px-3 font-medium"></th>
            </tr>
          </thead>
          <tbody>
            {separations.length === 0 && (
              <tr><td colSpan={8} className="text-center py-8 text-muted-foreground">No separation records found.</td></tr>
            )}
            {separations.map((s: any) => (
              <tr key={s.id} className="border-t hover:bg-muted/20 cursor-pointer" onClick={() => setSelectedId(s.id)}>
                <td className="py-2.5 px-3 font-medium">{s.employeeName}</td>
                <td className="py-2.5 px-3 text-muted-foreground font-mono text-xs">{s.employeeCode}</td>
                <td className="py-2.5 px-3"><span className="px-2 py-0.5 rounded text-xs bg-slate-100 capitalize">{s.type}</span></td>
                <td className="py-2.5 px-3">{s.resignationDate || "--"}</td>
                <td className="py-2.5 px-3">{s.lastWorkingDate || "--"}</td>
                <td className="py-2.5 px-3 text-center">{s.noticePeriodDays}d</td>
                <td className="py-2.5 px-3 text-center"><StatusBadge status={s.status} /></td>
                <td className="py-2.5 px-3 text-center"><ChevronRight className="h-4 w-4 text-muted-foreground inline" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SeparationDetail({ detail, onBack, onUpdateSep, onClearItem, onUpdateFnf }: {
  detail: any; onBack: () => void;
  onUpdateSep: (data: any) => void;
  onClearItem: (data: any) => void;
  onUpdateFnf: (data: any) => void;
}) {
  const [activeSection, setActiveSection] = useState<"overview" | "clearance" | "fnf">("overview");
  const [showFnfEdit, setShowFnfEdit] = useState(false);
  const [fnfForm, setFnfForm] = useState<any>(null);

  const clearanceItems: any[] = detail.clearanceItems || [];
  const fnf = detail.fnfSettlement;
  const clearedCount = clearanceItems.filter((c: any) => c.status === "cleared").length;
  const totalItems = clearanceItems.length;
  const allCleared = totalItems > 0 && clearedCount === totalItems;

  const groupedClearance: Record<string, any[]> = {};
  clearanceItems.forEach((c: any) => {
    if (!groupedClearance[c.department]) groupedClearance[c.department] = [];
    groupedClearance[c.department].push(c);
  });

  const statusSteps = [
    { key: "initiated", label: "Initiated" },
    { key: "approved", label: "Approved" },
    { key: "clearance", label: "Clearance" },
    { key: "fnf", label: "F&F Settlement" },
    { key: "completed", label: "Completed" },
  ];
  const currentStep = statusSteps.findIndex(s => s.key === detail.status);

  const INR = (v: string) => parseFloat(v || "0").toLocaleString("en-IN", { style: "currency", currency: "INR" });

  const openFnfEdit = () => {
    setFnfForm({
      lastSalary: fnf?.lastSalary || "0", leaveEncashment: fnf?.leaveEncashment || "0",
      bonus: fnf?.bonus || "0", gratuity: fnf?.gratuity || "0", otherEarnings: fnf?.otherEarnings || "0",
      pfDeduction: fnf?.pfDeduction || "0", taxDeduction: fnf?.taxDeduction || "0",
      noticePeriodRecovery: fnf?.noticePeriodRecovery || "0", otherDeductions: fnf?.otherDeductions || "0",
      remarks: fnf?.remarks || "",
    });
    setShowFnfEdit(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="h-4 w-4 mr-1" /> Back</Button>
        <div>
          <h3 className="text-lg font-semibold">{detail.employeeName}</h3>
          <p className="text-xs text-muted-foreground">
            {detail.employeeCode} | {detail.departmentName || "No Dept"} | {detail.designationTitle || "No Designation"} | Joined: {detail.dateOfJoining}
          </p>
        </div>
        <div className="flex-1" />
        <StatusBadge status={detail.status} />
      </div>

      <div className="flex items-center gap-0 border rounded-lg p-3 bg-muted/20">
        {statusSteps.map((step, i) => (
          <div key={step.key} className="flex items-center flex-1">
            <div className={`flex items-center gap-1.5 ${i <= currentStep ? "text-primary" : "text-muted-foreground"}`}>
              <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold border-2 ${i < currentStep ? "bg-primary text-white border-primary" : i === currentStep ? "border-primary text-primary" : "border-muted-foreground/30"}`}>
                {i < currentStep ? <CheckCircle className="h-3.5 w-3.5" /> : i + 1}
              </div>
              <span className="text-xs font-medium whitespace-nowrap">{step.label}</span>
            </div>
            {i < statusSteps.length - 1 && <div className={`flex-1 h-0.5 mx-2 ${i < currentStep ? "bg-primary" : "bg-muted-foreground/20"}`} />}
          </div>
        ))}
      </div>

      <div className="flex gap-1 border-b pb-1">
        {([
          { key: "overview" as const, label: "Overview" },
          { key: "clearance" as const, label: `Clearance (${clearedCount}/${totalItems})` },
          { key: "fnf" as const, label: "F&F Settlement" },
        ]).map((s) => (
          <button key={s.key} onClick={() => setActiveSection(s.key)}
            className={`px-3 py-2 text-sm font-medium rounded-t transition-colors ${activeSection === s.key ? "bg-white border-b-2 border-primary text-primary" : "text-muted-foreground hover:text-foreground"}`}>
            {s.label}
          </button>
        ))}
      </div>

      {activeSection === "overview" && (
        <div className="grid grid-cols-2 gap-4">
          <div className="border rounded-lg p-4 space-y-3">
            <h4 className="font-semibold text-sm">Separation Details</h4>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div><span className="text-muted-foreground">Type:</span> <span className="capitalize font-medium">{detail.type}</span></div>
              <div><span className="text-muted-foreground">Notice Period:</span> <span className="font-medium">{detail.noticePeriodDays} days</span></div>
              <div><span className="text-muted-foreground">Resignation Date:</span> <span className="font-medium">{detail.resignationDate || "--"}</span></div>
              <div><span className="text-muted-foreground">Last Working Day:</span> <span className="font-medium">{detail.lastWorkingDate || "--"}</span></div>
              <div><span className="text-muted-foreground">Notice Waived:</span> <span className="font-medium">{detail.noticePeriodWaived ? "Yes" : "No"}</span></div>
              <div><span className="text-muted-foreground">Exit Interview:</span> <span className="font-medium">{detail.exitInterviewDone ? "Done" : "Pending"}</span></div>
            </div>
            {detail.reason && <div className="text-sm"><span className="text-muted-foreground">Reason:</span> {detail.reason}</div>}
          </div>
          <div className="border rounded-lg p-4 space-y-3">
            <h4 className="font-semibold text-sm">Actions</h4>
            <div className="space-y-2">
              {detail.status === "initiated" && (
                <>
                  <Button className="w-full" onClick={() => onUpdateSep({ id: detail.id, status: "approved", approvedBy: "HR Manager" })}>
                    <CheckCircle className="h-4 w-4 mr-1" /> Approve Resignation
                  </Button>
                  <Button variant="outline" className="w-full" onClick={() => {
                    const lwd = new Date(detail.resignationDate);
                    lwd.setDate(lwd.getDate() + detail.noticePeriodDays);
                    onUpdateSep({ id: detail.id, lastWorkingDate: lwd.toISOString().split("T")[0] });
                  }}>
                    <CalendarDays className="h-4 w-4 mr-1" /> Set Last Working Day (auto)
                  </Button>
                </>
              )}
              {detail.status === "approved" && (
                <Button className="w-full" onClick={() => onUpdateSep({ id: detail.id, status: "clearance" })}>
                  <ClipboardList className="h-4 w-4 mr-1" /> Begin Clearance Process
                </Button>
              )}
              {detail.status === "clearance" && allCleared && (
                <Button className="w-full" onClick={() => onUpdateSep({ id: detail.id, status: "fnf" })}>
                  <DollarSign className="h-4 w-4 mr-1" /> Proceed to F&F Settlement
                </Button>
              )}
              {detail.status === "clearance" && !allCleared && (
                <div className="text-sm text-amber-600 flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> Complete all clearance items before F&F</div>
              )}
              {detail.status === "fnf" && fnf?.status === "processed" && (
                <Button className="w-full" onClick={() => onUpdateSep({ id: detail.id, status: "completed" })}>
                  <CheckCircle className="h-4 w-4 mr-1" /> Complete Separation
                </Button>
              )}
              {detail.status === "fnf" && fnf?.status !== "processed" && (
                <div className="text-sm text-amber-600 flex items-center gap-1"><AlertTriangle className="h-4 w-4" /> Process F&F settlement first</div>
              )}
              {!detail.exitInterviewDone && detail.status !== "completed" && (
                <Button variant="outline" className="w-full" onClick={() => onUpdateSep({ id: detail.id, exitInterviewDone: true })}>
                  <FileText className="h-4 w-4 mr-1" /> Mark Exit Interview Done
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {activeSection === "clearance" && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <div className="flex-1 bg-muted/40 rounded-full h-2.5 overflow-hidden">
              <div className="bg-emerald-500 h-full rounded-full transition-all" style={{ width: `${totalItems ? (clearedCount / totalItems) * 100 : 0}%` }} />
            </div>
            <span className="text-xs font-medium text-muted-foreground">{clearedCount}/{totalItems} cleared</span>
          </div>
          {Object.entries(groupedClearance).map(([dept, items]) => (
            <div key={dept} className="border rounded-lg overflow-hidden">
              <div className="bg-muted/40 px-3 py-2 text-xs font-semibold text-muted-foreground flex items-center gap-1">
                <Building2 className="h-3.5 w-3.5" /> {dept}
              </div>
              {items.map((item: any) => (
                <div key={item.id} className="flex items-center gap-3 px-3 py-2.5 border-t">
                  <div className={`w-5 h-5 rounded-full flex items-center justify-center ${item.status === "cleared" ? "bg-emerald-100" : "bg-muted/40"}`}>
                    {item.status === "cleared" ? <CheckCircle className="h-3.5 w-3.5 text-emerald-600" /> : <div className="w-2 h-2 rounded-full bg-muted-foreground/30" />}
                  </div>
                  <div className="flex-1">
                    <p className={`text-sm ${item.status === "cleared" ? "line-through text-muted-foreground" : ""}`}>{item.item}</p>
                    {item.clearedBy && <p className="text-xs text-muted-foreground">Cleared by {item.clearedBy} on {item.clearedAt ? new Date(item.clearedAt).toLocaleDateString() : ""}</p>}
                  </div>
                  {item.status !== "cleared" && (detail.status === "clearance" || detail.status === "approved") && (
                    <Button size="sm" variant="ghost" className="h-7 text-emerald-600 text-xs"
                      onClick={() => onClearItem({ id: item.id, status: "cleared", clearedBy: "HR Admin" })}>
                      <CheckCircle className="h-3.5 w-3.5 mr-1" /> Clear
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {activeSection === "fnf" && fnf && (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <h4 className="text-sm font-semibold">Full & Final Settlement</h4>
            <StatusBadge status={fnf.status} />
            <div className="flex-1" />
            {fnf.status === "draft" && (
              <>
                <Button variant="outline" size="sm" onClick={openFnfEdit}><FileText className="h-3.5 w-3.5 mr-1" /> Edit Details</Button>
                <Button size="sm" onClick={() => onUpdateFnf({ id: fnf.id, ...fnf, status: "processed", processedBy: "HR Manager" })}>
                  <DollarSign className="h-3.5 w-3.5 mr-1" /> Process Settlement
                </Button>
              </>
            )}
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div className="border rounded-lg p-4 space-y-2">
              <h5 className="text-xs font-semibold text-emerald-700 uppercase">Earnings</h5>
              <div className="space-y-1 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Last Salary</span><span>{INR(fnf.lastSalary)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Leave Encashment</span><span>{INR(fnf.leaveEncashment)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Bonus</span><span>{INR(fnf.bonus)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Gratuity</span><span>{INR(fnf.gratuity)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Other</span><span>{INR(fnf.otherEarnings)}</span></div>
                <div className="flex justify-between font-semibold border-t pt-1"><span>Total</span><span className="text-emerald-700">{INR(fnf.totalEarnings)}</span></div>
              </div>
            </div>
            <div className="border rounded-lg p-4 space-y-2">
              <h5 className="text-xs font-semibold text-red-700 uppercase">Deductions</h5>
              <div className="space-y-1 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">PF</span><span>{INR(fnf.pfDeduction)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Tax</span><span>{INR(fnf.taxDeduction)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Notice Recovery</span><span>{INR(fnf.noticePeriodRecovery)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Other</span><span>{INR(fnf.otherDeductions)}</span></div>
                <div className="flex justify-between font-semibold border-t pt-1"><span>Total</span><span className="text-red-700">{INR(fnf.totalDeductions)}</span></div>
              </div>
            </div>
            <div className="border rounded-lg p-4 flex flex-col items-center justify-center">
              <p className="text-xs text-muted-foreground uppercase font-semibold mb-1">Net Payable</p>
              <p className="text-3xl font-bold text-primary">{INR(fnf.netPayable)}</p>
              {fnf.processedBy && <p className="text-xs text-muted-foreground mt-2">Processed by {fnf.processedBy}</p>}
              {fnf.remarks && <p className="text-xs text-muted-foreground italic mt-1">{fnf.remarks}</p>}
            </div>
          </div>

          <Dialog open={showFnfEdit} onOpenChange={setShowFnfEdit}>
            <DialogContent className="max-w-lg">
              <DialogHeader><DialogTitle>Edit F&F Settlement</DialogTitle></DialogHeader>
              {fnfForm && (
                <div className="space-y-3">
                  <h5 className="text-xs font-semibold text-emerald-700 uppercase">Earnings</h5>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Last Salary</Label><Input type="number" step="0.01" value={fnfForm.lastSalary} onChange={(e) => setFnfForm({ ...fnfForm, lastSalary: e.target.value })} /></div>
                    <div><Label>Leave Encashment</Label><Input type="number" step="0.01" value={fnfForm.leaveEncashment} onChange={(e) => setFnfForm({ ...fnfForm, leaveEncashment: e.target.value })} /></div>
                    <div><Label>Bonus</Label><Input type="number" step="0.01" value={fnfForm.bonus} onChange={(e) => setFnfForm({ ...fnfForm, bonus: e.target.value })} /></div>
                    <div><Label>Gratuity</Label><Input type="number" step="0.01" value={fnfForm.gratuity} onChange={(e) => setFnfForm({ ...fnfForm, gratuity: e.target.value })} /></div>
                    <div><Label>Other Earnings</Label><Input type="number" step="0.01" value={fnfForm.otherEarnings} onChange={(e) => setFnfForm({ ...fnfForm, otherEarnings: e.target.value })} /></div>
                  </div>
                  <h5 className="text-xs font-semibold text-red-700 uppercase pt-2">Deductions</h5>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>PF Deduction</Label><Input type="number" step="0.01" value={fnfForm.pfDeduction} onChange={(e) => setFnfForm({ ...fnfForm, pfDeduction: e.target.value })} /></div>
                    <div><Label>Tax Deduction</Label><Input type="number" step="0.01" value={fnfForm.taxDeduction} onChange={(e) => setFnfForm({ ...fnfForm, taxDeduction: e.target.value })} /></div>
                    <div><Label>Notice Recovery</Label><Input type="number" step="0.01" value={fnfForm.noticePeriodRecovery} onChange={(e) => setFnfForm({ ...fnfForm, noticePeriodRecovery: e.target.value })} /></div>
                    <div><Label>Other Deductions</Label><Input type="number" step="0.01" value={fnfForm.otherDeductions} onChange={(e) => setFnfForm({ ...fnfForm, otherDeductions: e.target.value })} /></div>
                  </div>
                  <div><Label>Remarks</Label><Textarea value={fnfForm.remarks} onChange={(e) => setFnfForm({ ...fnfForm, remarks: e.target.value })} /></div>
                </div>
              )}
              <div className="flex justify-end gap-2 mt-4">
                <Button variant="outline" onClick={() => setShowFnfEdit(false)}>Cancel</Button>
                <Button onClick={() => { onUpdateFnf({ id: fnf.id, ...fnfForm }); setShowFnfEdit(false); }}>Save</Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      )}
    </div>
  );
}
