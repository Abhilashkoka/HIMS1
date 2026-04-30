import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Plus, Building2, Globe2 } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

function useFetch<T>(key: string[], url: string) {
  return useQuery<T>({ queryKey: key, queryFn: () => authFetch(`${API}${url}`).then(r => r.json()) });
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

// ─── Designations panel ───
function DesignationsPanel({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { data: rows = [] } = useFetch<any[]>(["hr-designations"], "/hr/designations");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>({ title: "", category: "", level: "" });
  const [scopeOrg, setScopeOrg] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => { setForm({ title: "", category: "", level: "" }); setScopeOrg(false); setError(null); };

  const addMutation = useMutation({
    mutationFn: async (data: any) => {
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

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <div>
          <h3 className="text-base font-semibold">Designations</h3>
          <p className="text-xs text-muted-foreground">Org-wide titles like "Senior Consultant" reused across every branch.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Add Designation</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Designation</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div><Label>Title *</Label><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Category</Label><Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="e.g. clinical" /></div>
                <div><Label>Level</Label><Input type="number" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })} /></div>
              </div>
              <OrgScopeField isAdmin={isAdmin} scopeOrg={scopeOrg} setScopeOrg={setScopeOrg} />
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.title || addMutation.isPending}>
                {addMutation.isPending ? "Saving..." : "Save"}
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
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={4} className="text-center py-8 text-muted-foreground">No designations yet.</td></tr>}
            {rows.map((d: any) => (
              <tr key={d.id} className="border-t hover:bg-muted/20">
                <td className="py-2 px-3 font-medium">{d.title}</td>
                <td className="py-2 px-3 text-muted-foreground">{d.category || "--"}</td>
                <td className="py-2 px-3 text-muted-foreground">{d.level ?? "--"}</td>
                <td className="py-2 px-3"><ScopeBadge branchId={d.branchId} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── Leave types panel ───
function LeaveTypesPanel({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { data: rows = [] } = useFetch<any[]>(["hr-leave-types"], "/hr/leave-types");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<any>({ name: "", code: "", annualQuota: "12", carryForward: false, isPaid: true });
  const [scopeOrg, setScopeOrg] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setForm({ name: "", code: "", annualQuota: "12", carryForward: false, isPaid: true });
    setScopeOrg(false); setError(null);
  };

  const addMutation = useMutation({
    mutationFn: async (data: any) => {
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

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <div>
          <h3 className="text-base font-semibold">Leave Types</h3>
          <p className="text-xs text-muted-foreground">Categories like "Annual Leave" shared across the organisation.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Add Leave Type</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Leave Type</DialogTitle></DialogHeader>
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
              <OrgScopeField isAdmin={isAdmin} scopeOrg={scopeOrg} setScopeOrg={setScopeOrg} />
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.name || !form.code || addMutation.isPending}>
                {addMutation.isPending ? "Saving..." : "Save"}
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
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-muted-foreground">No leave types yet.</td></tr>}
            {rows.map((l: any) => (
              <tr key={l.id} className="border-t hover:bg-muted/20">
                <td className="py-2 px-3 font-medium">{l.name}</td>
                <td className="py-2 px-3 text-muted-foreground font-mono text-xs">{l.code}</td>
                <td className="py-2 px-3">{l.annualQuota}</td>
                <td className="py-2 px-3 text-muted-foreground">{l.isPaid ? "Yes" : "No"}</td>
                <td className="py-2 px-3 text-muted-foreground">{l.carryForward ? "Yes" : "No"}</td>
                <td className="py-2 px-3"><ScopeBadge branchId={l.branchId} /></td>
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
  const [form, setForm] = useState<any>({ name: "", startTime: "09:00", endTime: "17:00", breakMinutes: "", isNightShift: false });
  const [scopeOrg, setScopeOrg] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setForm({ name: "", startTime: "09:00", endTime: "17:00", breakMinutes: "", isNightShift: false });
    setScopeOrg(false); setError(null);
  };

  const addMutation = useMutation({
    mutationFn: async (data: any) => {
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

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <div>
          <h3 className="text-base font-semibold">Shifts</h3>
          <p className="text-xs text-muted-foreground">Standard shift patterns reused by attendance and roster.</p>
        </div>
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
          <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Add Shift</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Add Shift</DialogTitle></DialogHeader>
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
              <OrgScopeField isAdmin={isAdmin} scopeOrg={scopeOrg} setScopeOrg={setScopeOrg} />
              {error && <p className="text-sm text-red-600">{error}</p>}
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button onClick={() => addMutation.mutate(form)} disabled={!form.name || !form.startTime || !form.endTime || addMutation.isPending}>
                {addMutation.isPending ? "Saving..." : "Save"}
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
          </tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-muted-foreground">No shifts yet.</td></tr>}
            {rows.map((s: any) => (
              <tr key={s.id} className="border-t hover:bg-muted/20">
                <td className="py-2 px-3 font-medium">{s.name}</td>
                <td className="py-2 px-3">{s.startTime}</td>
                <td className="py-2 px-3">{s.endTime}</td>
                <td className="py-2 px-3 text-muted-foreground">{s.breakMinutes ?? "--"}</td>
                <td className="py-2 px-3 text-muted-foreground">{s.isNightShift ? "Yes" : "No"}</td>
                <td className="py-2 px-3"><ScopeBadge branchId={s.branchId} /></td>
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
          ? "As an org admin, you can publish entries org-wide so every branch sees them."
          : "Ask an org admin to publish an entry org-wide if all branches need it."}
      </div>
      <DesignationsPanel isAdmin={isAdmin} />
      <LeaveTypesPanel isAdmin={isAdmin} />
      <ShiftsPanel isAdmin={isAdmin} />
    </div>
  );
}
