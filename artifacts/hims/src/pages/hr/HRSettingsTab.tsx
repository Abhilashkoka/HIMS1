import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Plus, Building2, Globe2, Pencil, Users } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

function useFetch<T>(key: string[], url: string) {
  return useQuery<T>({ queryKey: key, queryFn: () => authFetch(`${API}${url}`).then(r => r.json()) });
}

type UsageBranch = { branchId: number | null; branchName: string; count: number };
type UsageResponse = { label: string; total: number; byBranch: UsageBranch[] };

// Shows "Used by N <label>" for a shared HR catalog row. Org/super admins can
// click it to open a per-branch breakdown of which branches reference the entry.
function UsageBadge({ kind, id, isAdmin }: { kind: "designations" | "leave-types" | "shifts"; id: number; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading, isError } = useQuery<UsageResponse>({
    queryKey: ["hr-usage", kind, id],
    queryFn: async () => {
      const r = await authFetch(`${API}/hr/${kind}/${id}/usage`);
      if (!r.ok) throw new Error(`${r.status}`);
      return r.json();
    },
  });

  if (isError) {
    return <span className="text-xs text-muted-foreground">Usage unavailable</span>;
  }

  if (isLoading || !data) {
    return <span className="text-xs text-muted-foreground">…</span>;
  }

  const text = `Used by ${data.total} ${data.label}`;
  const badgeClass = data.total === 0
    ? "bg-slate-100 text-slate-500"
    : "bg-emerald-50 text-emerald-700";

  if (!isAdmin) {
    return (
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${badgeClass}`}>
        <Users className="h-3 w-3" /> {text}
      </span>
    );
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium transition-colors hover:ring-1 hover:ring-emerald-300 ${badgeClass}`}
          title="View per-branch breakdown"
        >
          <Users className="h-3 w-3" /> {text}
        </button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Branch usage</DialogTitle></DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2 mb-1">
          {data.total === 0
            ? "No branches reference this entry yet — safe to retire or rename."
            : `Referenced by ${data.total} ${data.label} across ${data.byBranch.length} ${data.byBranch.length === 1 ? "branch" : "branches"}.`}
        </p>
        {data.byBranch.length > 0 && (
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left py-2 px-3 font-medium">Branch</th>
                <th className="text-right py-2 px-3 font-medium">{data.label}</th>
              </tr></thead>
              <tbody>
                {data.byBranch.map((b, i) => (
                  <tr key={b.branchId ?? `none-${i}`} className="border-t">
                    <td className="py-2 px-3">{b.branchName}</td>
                    <td className="py-2 px-3 text-right font-medium">{b.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ScopeBadge({ branchId }: { branchId: number | null }) {
  if (branchId === null) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-violet-50 text-violet-700">
        <Globe2 className="h-3 w-3" /> Org-wide
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-700">
      <Building2 className="h-3 w-3" /> Branch
    </span>
  );
}

function StatusBadge({ isActive }: { isActive: boolean }) {
  if (isActive) {
    return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-emerald-50 text-emerald-700">Active</span>;
  }
  return <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-500">Retired</span>;
}

// A branch-scoped user can only edit/retire org-wide rows if they are an admin.
// Branch-owned rows are always editable by users who can see them (the backend
// enforces the real scope; this just hides controls the user can't action).
function canManage(row: any, isAdmin: boolean) {
  return isAdmin || row.branchId !== null;
}

function RowActions({
  row, isAdmin, onEdit, onToggleActive, pending,
}: {
  row: any; isAdmin: boolean; onEdit: () => void; onToggleActive: () => void; pending: boolean;
}) {
  if (!canManage(row, isAdmin)) {
    return <span className="text-xs text-muted-foreground">--</span>;
  }
  return (
    <div className="flex items-center justify-end gap-1">
      <Button variant="ghost" size="sm" className="h-7 px-2" onClick={onEdit} disabled={pending}>
        <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className={row.isActive ? "h-7 px-2 text-red-600 hover:text-red-700" : "h-7 px-2 text-emerald-600 hover:text-emerald-700"}
        onClick={onToggleActive}
        disabled={pending}
      >
        {row.isActive ? "Deactivate" : "Reactivate"}
      </Button>
    </div>
  );
}

// ─── Designations panel ───
function DesignationsPanel({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { data: rows = [] } = useFetch<any[]>(["hr-designations"], "/hr/designations");
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<any>({ title: "", category: "", level: "" });
  const [scopeOrg, setScopeOrg] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => { setEditId(null); setForm({ title: "", category: "", level: "" }); setScopeOrg(false); setError(null); };

  const openEdit = (d: any) => {
    setEditId(d.id);
    setForm({ title: d.title ?? "", category: d.category ?? "", level: d.level ?? "" });
    setScopeOrg(false);
    setError(null);
    setOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: async (data: any) => {
      if (editId != null) {
        const payload: any = { title: data.title, category: data.category || null };
        payload.level = (data.level !== "" && data.level != null) ? parseInt(data.level) : undefined;
        const r = await authFetch(`${API}/hr/designations/${editId}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
        });
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
        return r.json();
      }
      const payload: any = { title: data.title };
      if (data.category) payload.category = data.category;
      if (data.level !== "" && data.level != null) payload.level = parseInt(data.level);
      if (scopeOrg) payload.scope = "org";
      const r = await authFetch(`${API}/hr/designations`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-designations"] }); setOpen(false); reset(); },
    onError: (e: any) => setError(e?.message || "Failed to save"),
  });

  const toggleMutation = useMutation({
    mutationFn: async (d: any) => {
      const r = await authFetch(`${API}/hr/designations/${d.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isActive: !d.isActive }),
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
      return r.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["hr-designations"] }),
  });

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <div>
          <h3 className="text-base font-semibold">Designations</h3>
          <p className="text-xs text-muted-foreground">Org-wide titles like "Senior Consultant" reused across every branch.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
          <DialogTrigger asChild><Button size="sm" onClick={reset}><Plus className="h-4 w-4 mr-1" /> Add Designation</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{editId != null ? "Edit Designation" : "Add Designation"}</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Title *</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Category</Label><Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="e.g. clinical" /></div>
                <div><Label>Level</Label><Input type="number" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })} /></div>
              </div>
              {editId == null && <OrgScopeField isAdmin={isAdmin} scopeOrg={scopeOrg} setScopeOrg={setScopeOrg} />}
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)} disabled={!form.title || saveMutation.isPending}>
                {saveMutation.isPending ? "Saving..." : "Save"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2 px-3 font-medium">Title</th>
            <th className="text-left py-2 px-3 font-medium">Category</th>
            <th className="text-left py-2 px-3 font-medium">Level</th>
            <th className="text-left py-2 px-3 font-medium">Scope</th>
            <th className="text-left py-2 px-3 font-medium">Usage</th>
            <th className="text-left py-2 px-3 font-medium">Status</th>
            <th className="text-right py-2 px-3 font-medium">Actions</th>
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={7} className="text-center py-8 text-muted-foreground">No designations yet.</td></tr>}
            {rows.map((d: any) => (
              <tr key={d.id} className={`border-t hover:bg-muted/20 ${d.isActive ? "" : "opacity-60"}`}>
                <td className="py-2 px-3 font-medium">{d.title}</td>
                <td className="py-2 px-3 text-muted-foreground">{d.category || "--"}</td>
                <td className="py-2 px-3 text-muted-foreground">{d.level ?? "--"}</td>
                <td className="py-2 px-3"><ScopeBadge branchId={d.branchId} /></td>
                <td className="py-2 px-3"><UsageBadge kind="designations" id={d.id} isAdmin={isAdmin} /></td>
                <td className="py-2 px-3"><StatusBadge isActive={d.isActive} /></td>
                <td className="py-2 px-3">
                  <RowActions row={d} isAdmin={isAdmin} pending={toggleMutation.isPending}
                    onEdit={() => openEdit(d)} onToggleActive={() => toggleMutation.mutate(d)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function OrgScopeField({
  isAdmin, scopeOrg, setScopeOrg,
}: { isAdmin: boolean; scopeOrg: boolean; setScopeOrg: (v: boolean) => void }) {
  if (!isAdmin) return null;
  return (
    <div className="flex items-start gap-2 rounded border border-violet-100 bg-violet-50/50 p-2.5">
      <Checkbox id="scope-org" checked={scopeOrg} onCheckedChange={(v) => setScopeOrg(v === true)} className="mt-0.5" />
      <div className="text-xs">
        <Label htmlFor="scope-org" className="text-sm font-medium text-violet-900 cursor-pointer">
          Publish org-wide
        </Label>
        <p className="text-violet-700/80">Visible to every branch. Leave unchecked to keep this scoped to your branch.</p>
      </div>
    </div>
  );
}

// ─── Leave types panel ───
function LeaveTypesPanel({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { data: rows = [] } = useFetch<any[]>(["hr-leave-types"], "/hr/leave-types");
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<any>({ name: "", code: "", annualQuota: "12", carryForward: false, isPaid: true });
  const [scopeOrg, setScopeOrg] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setEditId(null);
    setForm({ name: "", code: "", annualQuota: "12", carryForward: false, isPaid: true });
    setScopeOrg(false); setError(null);
  };

  const openEdit = (l: any) => {
    setEditId(l.id);
    setForm({
      name: l.name ?? "", code: l.code ?? "",
      annualQuota: l.annualQuota != null ? String(l.annualQuota) : "",
      carryForward: !!l.carryForward, isPaid: !!l.isPaid,
    });
    setScopeOrg(false); setError(null);
    setOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: async (data: any) => {
      if (editId != null) {
        const payload: any = {
          name: data.name, code: data.code,
          carryForward: !!data.carryForward, isPaid: !!data.isPaid,
        };
        payload.annualQuota = (data.annualQuota !== "" && data.annualQuota != null) ? parseInt(data.annualQuota) : undefined;
        const r = await authFetch(`${API}/hr/leave-types/${editId}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
        });
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
        return r.json();
      }
      const payload: any = {
        name: data.name, code: data.code,
        carryForward: !!data.carryForward, isPaid: !!data.isPaid,
      };
      if (data.annualQuota !== "" && data.annualQuota != null) payload.annualQuota = parseInt(data.annualQuota);
      if (scopeOrg) payload.scope = "org";
      const r = await authFetch(`${API}/hr/leave-types`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-leave-types"] }); setOpen(false); reset(); },
    onError: (e: any) => setError(e?.message || "Failed to save"),
  });

  const toggleMutation = useMutation({
    mutationFn: async (l: any) => {
      const r = await authFetch(`${API}/hr/leave-types/${l.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isActive: !l.isActive }),
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
      return r.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["hr-leave-types"] }),
  });

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <div>
          <h3 className="text-base font-semibold">Leave Types</h3>
          <p className="text-xs text-muted-foreground">Categories like "Annual Leave" shared across the organisation.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
          <DialogTrigger asChild><Button size="sm" onClick={reset}><Plus className="h-4 w-4 mr-1" /> Add Leave Type</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{editId != null ? "Edit Leave Type" : "Add Leave Type"}</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Name *</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
                <div><Label>Code *</Label><Input value={form.code} maxLength={10} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="e.g. CL" /></div>
              </div>
              <div><Label>Annual Quota (days)</Label><Input type="number" value={form.annualQuota} onChange={(e) => setForm({ ...form, annualQuota: e.target.value })} /></div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={form.isPaid} onCheckedChange={(v) => setForm({ ...form, isPaid: v === true })} />
                  Paid leave
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={form.carryForward} onCheckedChange={(v) => setForm({ ...form, carryForward: v === true })} />
                  Carry forward
                </label>
              </div>
              {editId == null && <OrgScopeField isAdmin={isAdmin} scopeOrg={scopeOrg} setScopeOrg={setScopeOrg} />}
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)} disabled={!form.name || !form.code || saveMutation.isPending}>
                {saveMutation.isPending ? "Saving..." : "Save"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2 px-3 font-medium">Name</th>
            <th className="text-left py-2 px-3 font-medium">Code</th>
            <th className="text-left py-2 px-3 font-medium">Quota</th>
            <th className="text-left py-2 px-3 font-medium">Paid</th>
            <th className="text-left py-2 px-3 font-medium">Carry Fwd</th>
            <th className="text-left py-2 px-3 font-medium">Scope</th>
            <th className="text-left py-2 px-3 font-medium">Usage</th>
            <th className="text-left py-2 px-3 font-medium">Status</th>
            <th className="text-right py-2 px-3 font-medium">Actions</th>
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={9} className="text-center py-8 text-muted-foreground">No leave types yet.</td></tr>}
            {rows.map((l: any) => (
              <tr key={l.id} className={`border-t hover:bg-muted/20 ${l.isActive ? "" : "opacity-60"}`}>
                <td className="py-2 px-3 font-medium">{l.name}</td>
                <td className="py-2 px-3 text-muted-foreground font-mono text-xs">{l.code}</td>
                <td className="py-2 px-3">{l.annualQuota}</td>
                <td className="py-2 px-3 text-muted-foreground">{l.isPaid ? "Yes" : "No"}</td>
                <td className="py-2 px-3 text-muted-foreground">{l.carryForward ? "Yes" : "No"}</td>
                <td className="py-2 px-3"><ScopeBadge branchId={l.branchId} /></td>
                <td className="py-2 px-3"><UsageBadge kind="leave-types" id={l.id} isAdmin={isAdmin} /></td>
                <td className="py-2 px-3"><StatusBadge isActive={l.isActive} /></td>
                <td className="py-2 px-3">
                  <RowActions row={l} isAdmin={isAdmin} pending={toggleMutation.isPending}
                    onEdit={() => openEdit(l)} onToggleActive={() => toggleMutation.mutate(l)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── Shifts panel ───
function ShiftsPanel({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { data: rows = [] } = useFetch<any[]>(["hr-shifts"], "/hr/shifts");
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<any>({ name: "", startTime: "09:00", endTime: "17:00", breakMinutes: "", isNightShift: false });
  const [scopeOrg, setScopeOrg] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setEditId(null);
    setForm({ name: "", startTime: "09:00", endTime: "17:00", breakMinutes: "", isNightShift: false });
    setScopeOrg(false); setError(null);
  };

  const openEdit = (s: any) => {
    setEditId(s.id);
    setForm({
      name: s.name ?? "", startTime: s.startTime ?? "09:00", endTime: s.endTime ?? "17:00",
      breakMinutes: s.breakMinutes != null ? String(s.breakMinutes) : "",
      isNightShift: !!s.isNightShift,
    });
    setScopeOrg(false); setError(null);
    setOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: async (data: any) => {
      if (editId != null) {
        const payload: any = {
          name: data.name, startTime: data.startTime, endTime: data.endTime,
          isNightShift: !!data.isNightShift,
        };
        payload.breakMinutes = (data.breakMinutes !== "" && data.breakMinutes != null) ? parseInt(data.breakMinutes) : undefined;
        const r = await authFetch(`${API}/hr/shifts/${editId}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
        });
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
        return r.json();
      }
      const payload: any = {
        name: data.name, startTime: data.startTime, endTime: data.endTime,
        isNightShift: !!data.isNightShift,
      };
      if (data.breakMinutes !== "" && data.breakMinutes != null) payload.breakMinutes = parseInt(data.breakMinutes);
      if (scopeOrg) payload.scope = "org";
      const r = await authFetch(`${API}/hr/shifts`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
      return r.json();
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["hr-shifts"] }); setOpen(false); reset(); },
    onError: (e: any) => setError(e?.message || "Failed to save"),
  });

  const toggleMutation = useMutation({
    mutationFn: async (s: any) => {
      const r = await authFetch(`${API}/hr/shifts/${s.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isActive: !s.isActive }),
      });
      if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || `${r.status}`); }
      return r.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["hr-shifts"] }),
  });

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <div>
          <h3 className="text-base font-semibold">Shifts</h3>
          <p className="text-xs text-muted-foreground">Standard shift patterns reused by attendance and roster.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
          <DialogTrigger asChild><Button size="sm" onClick={reset}><Plus className="h-4 w-4 mr-1" /> Add Shift</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>{editId != null ? "Edit Shift" : "Add Shift"}</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Name *</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Morning" /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Start Time *</Label><Input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></div>
                <div><Label>End Time *</Label><Input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></div>
              </div>
              <div className="grid grid-cols-2 gap-3 items-end">
                <div><Label>Break (minutes)</Label><Input type="number" value={form.breakMinutes} onChange={(e) => setForm({ ...form, breakMinutes: e.target.value })} /></div>
                <label className="flex items-center gap-2 text-sm pb-2">
                  <Checkbox checked={form.isNightShift} onCheckedChange={(v) => setForm({ ...form, isNightShift: v === true })} />
                  Night shift
                </label>
              </div>
              {editId == null && <OrgScopeField isAdmin={isAdmin} scopeOrg={scopeOrg} setScopeOrg={setScopeOrg} />}
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={() => saveMutation.mutate(form)} disabled={!form.name || !form.startTime || !form.endTime || saveMutation.isPending}>
                {saveMutation.isPending ? "Saving..." : "Save"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
      <div className="border rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead><tr className="bg-muted/40 text-xs text-muted-foreground">
            <th className="text-left py-2 px-3 font-medium">Name</th>
            <th className="text-left py-2 px-3 font-medium">Start</th>
            <th className="text-left py-2 px-3 font-medium">End</th>
            <th className="text-left py-2 px-3 font-medium">Break</th>
            <th className="text-left py-2 px-3 font-medium">Night</th>
            <th className="text-left py-2 px-3 font-medium">Scope</th>
            <th className="text-left py-2 px-3 font-medium">Usage</th>
            <th className="text-left py-2 px-3 font-medium">Status</th>
            <th className="text-right py-2 px-3 font-medium">Actions</th>
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={9} className="text-center py-8 text-muted-foreground">No shifts yet.</td></tr>}
            {rows.map((s: any) => (
              <tr key={s.id} className={`border-t hover:bg-muted/20 ${s.isActive ? "" : "opacity-60"}`}>
                <td className="py-2 px-3 font-medium">{s.name}</td>
                <td className="py-2 px-3">{s.startTime}</td>
                <td className="py-2 px-3">{s.endTime}</td>
                <td className="py-2 px-3 text-muted-foreground">{s.breakMinutes ?? "--"}</td>
                <td className="py-2 px-3 text-muted-foreground">{s.isNightShift ? "Yes" : "No"}</td>
                <td className="py-2 px-3"><ScopeBadge branchId={s.branchId} /></td>
                <td className="py-2 px-3"><UsageBadge kind="shifts" id={s.id} isAdmin={isAdmin} /></td>
                <td className="py-2 px-3"><StatusBadge isActive={s.isActive} /></td>
                <td className="py-2 px-3">
                  <RowActions row={s} isAdmin={isAdmin} pending={toggleMutation.isPending}
                    onEdit={() => openEdit(s)} onToggleActive={() => toggleMutation.mutate(s)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function HRSettingsTab() {
  const { user } = useAuth();
  const isAdmin = user?.role === "org_admin" || user?.role === "super_admin";

  return (
    <div className="space-y-6">
      <div className="rounded-lg border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
        These three lists are <span className="font-medium text-foreground">shared HR catalogs</span>. Branch-scoped users
        see org-wide entries plus their own branch's entries. {isAdmin
          ? "As an org admin, you can publish entries org-wide, edit any entry, and retire ones you no longer need."
          : "You can edit and retire your own branch's entries. Ask an org admin to change org-wide entries."}
      </div>
      <DesignationsPanel isAdmin={isAdmin} />
      <LeaveTypesPanel isAdmin={isAdmin} />
      <ShiftsPanel isAdmin={isAdmin} />
    </div>
  );
}
