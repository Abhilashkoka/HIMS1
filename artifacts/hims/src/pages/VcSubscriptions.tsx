import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { CreditCard, Pencil, Plus, RefreshCcw, Trash2, X } from "lucide-react";
import { VcSubNav } from "@/pages/vc/components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

type Cycle = "monthly" | "quarterly" | "yearly" | "annual";
type PlanType = "individual" | "family" | "corporate";

interface Plan {
  id: number;
  planCode: string;
  planName: string;
  description: string | null;
  planType: PlanType;
  cycle: Cycle;
  visitsPerCycle: number | null;
  maxMembers: number;
  priceAmount: string;
  currency: string;
  priorityQueue: boolean;
  carryForward: boolean;
  carryForwardMax: number | null;
  specialtiesAllowed: string[] | null;
  isActive: boolean;
}

interface Subscription {
  id: number;
  patientId: number;
  planId: number;
  planCodeSnapshot: string;
  startDate: string;
  endDate: string;
  visitsAllowed: number | null;
  visitsUsed: number;
  status: string;
  autoRenew: boolean;
  carryForwardVisits: number;
}

interface PlanDraft {
  planCode: string;
  planName: string;
  description: string;
  planType: PlanType;
  cycle: Cycle;
  visitsPerCycle: number | null;
  maxMembers: number;
  priceAmount: number;
  currency: string;
  priorityQueue: boolean;
  carryForward: boolean;
  carryForwardMax: number | null;
  specialtiesAllowed: string[];
}

const blankPlan: PlanDraft = {
  planCode: "",
  planName: "",
  description: "",
  planType: "individual",
  cycle: "monthly",
  visitsPerCycle: 4,
  maxMembers: 1,
  priceAmount: 0,
  currency: "INR",
  priorityQueue: false,
  carryForward: false,
  carryForwardMax: null,
  specialtiesAllowed: [],
};

// A small in-app picker for the `specialties_allowed` text[] column.
// Backed by the doctors directory so the admin doesn't have to type
// specialty names by hand and risk a typo that filters out every
// doctor at booking time.
function SpecialtiesPicker(props: {
  value: string[];
  onChange: (next: string[]) => void;
  options: string[];
}) {
  const { value, onChange, options } = props;
  const [draftInput, setDraftInput] = useState("");
  const remaining = options.filter((o) => !value.includes(o));
  function add(s: string) {
    const t = s.trim();
    if (!t || value.includes(t)) return;
    onChange([...value, t]);
    setDraftInput("");
  }
  function remove(s: string) {
    onChange(value.filter((v) => v !== s));
  }
  return (
    <div className="space-y-2" data-testid="specialties-picker">
      <div className="flex flex-wrap gap-1">
        {value.length === 0 ? (
          <span className="text-xs text-muted-foreground">All specialties (no restriction)</span>
        ) : value.map((s) => (
          <Badge key={s} variant="outline" className="flex items-center gap-1" data-testid={`specialty-chip-${s}`}>
            {s}
            <button type="button" onClick={() => remove(s)} aria-label={`Remove ${s}`}>
              <X className="h-3 w-3" />
            </button>
          </Badge>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          data-testid="input-specialty"
          placeholder="Pick or type a specialty…"
          list="specialty-options"
          value={draftInput}
          onChange={(e) => setDraftInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add(draftInput);
            }
          }}
        />
        <Button type="button" variant="outline" onClick={() => add(draftInput)}>Add</Button>
        <datalist id="specialty-options">
          {remaining.map((o) => <option key={o} value={o} />)}
        </datalist>
      </div>
    </div>
  );
}

export default function VcSubscriptions() {
  const { toast } = useToast();
  const [tab, setTab] = useState<"plans" | "subscribers">("plans");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [draft, setDraft] = useState<PlanDraft>(blankPlan);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [specialtyOptions, setSpecialtyOptions] = useState<string[]>([]);

  const [patientFilter, setPatientFilter] = useState<string>("");
  const [subs, setSubs] = useState<Subscription[]>([]);
  const [loadingSubs, setLoadingSubs] = useState(false);

  const isEditing = useMemo(() => editingId != null, [editingId]);

  async function loadPlans() {
    setLoadingPlans(true);
    try {
      const r = await authFetch(`${API}/vc/subscription-plans?includeInactive=1`);
      const j = await r.json();
      setPlans((j?.rows ?? []) as Plan[]);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Failed to load plans", description: msg, variant: "destructive" });
    } finally {
      setLoadingPlans(false);
    }
  }

  async function loadSubs() {
    setLoadingSubs(true);
    try {
      const q = patientFilter.trim() ? `?patientId=${encodeURIComponent(patientFilter.trim())}` : "";
      const r = await authFetch(`${API}/vc/subscriptions${q}`);
      const j = await r.json();
      setSubs((j?.rows ?? []) as Subscription[]);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Failed to load subscribers", description: msg, variant: "destructive" });
    } finally {
      setLoadingSubs(false);
    }
  }

  // Pull the org's distinct doctor specialties so the picker isn't a
  // free-text foot-gun. Failure is non-fatal — the picker still
  // accepts typed input.
  async function loadSpecialtyOptions() {
    try {
      const r = await authFetch(`${API}/doctors?limit=200`);
      if (!r.ok) return;
      const j = (await r.json()) as { rows?: Array<{ specialty?: string | null }> } | { docs?: Array<{ specialty?: string | null }> } | Array<{ specialty?: string | null }>;
      const list = Array.isArray(j)
        ? j
        : (j as { rows?: unknown[] }).rows ?? (j as { docs?: unknown[] }).docs ?? [];
      const set = new Set<string>();
      for (const row of list as Array<{ specialty?: string | null }>) {
        const s = (row?.specialty ?? "").trim();
        if (s) set.add(s);
      }
      setSpecialtyOptions(Array.from(set).sort());
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void loadPlans();
    void loadSubs();
    void loadSpecialtyOptions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openCreate() {
    setEditingId(null);
    setDraft(blankPlan);
    setShowCreate(true);
  }

  function openEdit(p: Plan) {
    setEditingId(p.id);
    setDraft({
      planCode: p.planCode,
      planName: p.planName,
      description: p.description ?? "",
      planType: p.planType,
      cycle: p.cycle,
      visitsPerCycle: p.visitsPerCycle,
      maxMembers: p.maxMembers,
      priceAmount: Number(p.priceAmount),
      currency: p.currency,
      priorityQueue: p.priorityQueue,
      carryForward: p.carryForward,
      carryForwardMax: p.carryForwardMax,
      specialtiesAllowed: p.specialtiesAllowed ?? [],
    });
    setShowCreate(true);
  }

  async function submitPlan(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const body = {
        ...draft,
        // Plan code is immutable on the API once created; only send on create.
        ...(isEditing ? { planCode: undefined } : {}),
        specialtiesAllowed: draft.specialtiesAllowed.length === 0 ? null : draft.specialtiesAllowed,
        description: draft.description.trim() === "" ? null : draft.description,
      };
      const url = isEditing
        ? `${API}/vc/subscription-plans/${editingId}`
        : `${API}/vc/subscription-plans`;
      const method = isEditing ? "PUT" : "POST";
      const r = await authFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const errBody = await r.json().catch(() => ({}));
        throw new Error(String(errBody?.code ?? r.statusText));
      }
      toast({ title: isEditing ? "Plan updated" : "Plan created" });
      setShowCreate(false);
      setEditingId(null);
      setDraft(blankPlan);
      await loadPlans();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: isEditing ? "Update failed" : "Create failed", description: msg, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  async function deactivate(planId: number) {
    if (!confirm("Deactivate this plan? Existing subscribers are unaffected.")) return;
    try {
      const r = await authFetch(`${API}/vc/subscription-plans/${planId}`, { method: "DELETE" });
      if (!r.ok) throw new Error(String(r.status));
      toast({ title: "Plan deactivated" });
      await loadPlans();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Deactivate failed", description: msg, variant: "destructive" });
    }
  }

  async function cancelSub(subId: number) {
    if (!confirm("Cancel this subscription?")) return;
    try {
      const r = await authFetch(`${API}/vc/subscriptions/${subId}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "admin_cancelled" }),
      });
      if (!r.ok) throw new Error(String(r.status));
      toast({ title: "Subscription cancelled" });
      await loadSubs();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Cancel failed", description: msg, variant: "destructive" });
    }
  }

  return (
    <div className="p-6 space-y-6" data-testid="vc-subscriptions-page">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <CreditCard className="h-7 w-7 text-sky-600" />
            VC Subscriptions
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Curate plans your patients can subscribe to and manage who is enrolled.
          </p>
        </div>
        <Button variant="outline" onClick={() => { void loadPlans(); void loadSubs(); }} data-testid="btn-refresh">
          <RefreshCcw className="h-4 w-4 mr-1" /> Refresh
        </Button>
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as "plans" | "subscribers")}>
        <TabsList>
          <TabsTrigger value="plans" data-testid="tab-plans">Plans</TabsTrigger>
          <TabsTrigger value="subscribers" data-testid="tab-subscribers">Subscribers</TabsTrigger>
        </TabsList>

        <TabsContent value="plans" className="space-y-4">
          <div className="flex justify-end">
            <Button onClick={openCreate} data-testid="btn-new-plan">
              <Plus className="h-4 w-4 mr-1" /> New plan
            </Button>
          </div>

          {showCreate ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{isEditing ? "Edit plan" : "Create plan"}</CardTitle>
                <CardDescription>
                  {isEditing
                    ? "Updates apply to new sign-ups; existing subscriptions keep their snapshot."
                    : "Patients will see this on the in-app subscribe page."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={submitPlan} className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="plan-code">Plan code</Label>
                    <Input id="plan-code" data-testid="input-plan-code" value={draft.planCode}
                      onChange={(e) => setDraft({ ...draft, planCode: e.target.value })}
                      required maxLength={50} disabled={isEditing} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-name">Plan name</Label>
                    <Input id="plan-name" data-testid="input-plan-name" value={draft.planName}
                      onChange={(e) => setDraft({ ...draft, planName: e.target.value })}
                      required maxLength={150} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-type">Type</Label>
                    <select id="plan-type" data-testid="select-plan-type" className="w-full h-10 border rounded px-2"
                      value={draft.planType}
                      onChange={(e) => setDraft({ ...draft, planType: e.target.value as PlanType })}>
                      <option value="individual">Individual</option>
                      <option value="family">Family</option>
                      <option value="corporate">Corporate</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-cycle">Billing cycle</Label>
                    <select id="plan-cycle" data-testid="select-plan-cycle" className="w-full h-10 border rounded px-2"
                      value={draft.cycle}
                      onChange={(e) => setDraft({ ...draft, cycle: e.target.value as Cycle })}>
                      <option value="monthly">Monthly</option>
                      <option value="quarterly">Quarterly</option>
                      <option value="yearly">Yearly</option>
                      <option value="annual">Annual</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-visits">Visits per cycle (blank = unlimited)</Label>
                    <Input id="plan-visits" data-testid="input-plan-visits" type="number" min={0}
                      placeholder="Leave blank for unlimited"
                      value={draft.visitsPerCycle ?? ""}
                      onChange={(e) => setDraft({ ...draft, visitsPerCycle: e.target.value === "" ? null : Number(e.target.value) })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-members">Max members</Label>
                    <Input id="plan-members" data-testid="input-plan-members" type="number" min={1} max={20}
                      value={draft.maxMembers}
                      onChange={(e) => setDraft({ ...draft, maxMembers: Number(e.target.value) })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="plan-price">Price (₹)</Label>
                    <Input id="plan-price" data-testid="input-plan-price" type="number" min={0} step="0.01"
                      value={draft.priceAmount}
                      onChange={(e) => setDraft({ ...draft, priceAmount: Number(e.target.value) })} />
                  </div>
                  <div className="flex items-center gap-2 mt-6">
                    <Switch id="plan-priority" checked={draft.priorityQueue}
                      onCheckedChange={(v) => setDraft({ ...draft, priorityQueue: v })} />
                    <Label htmlFor="plan-priority">Priority queue</Label>
                  </div>
                  <div className="flex items-center gap-2 mt-6">
                    <Switch id="plan-carry" checked={draft.carryForward}
                      onCheckedChange={(v) => setDraft({ ...draft, carryForward: v })} />
                    <Label htmlFor="plan-carry">Carry-forward unused visits</Label>
                  </div>
                  {draft.carryForward ? (
                    <div className="space-y-1">
                      <Label htmlFor="plan-carry-max">Carry-forward max</Label>
                      <Input id="plan-carry-max" type="number" min={0} value={draft.carryForwardMax ?? ""}
                        onChange={(e) => setDraft({ ...draft, carryForwardMax: e.target.value === "" ? null : Number(e.target.value) })} />
                    </div>
                  ) : null}
                  <div className="col-span-2 space-y-1">
                    <Label>Allowed specialties (empty = all)</Label>
                    <SpecialtiesPicker
                      value={draft.specialtiesAllowed}
                      onChange={(v) => setDraft({ ...draft, specialtiesAllowed: v })}
                      options={specialtyOptions}
                    />
                    <p className="text-xs text-muted-foreground">
                      Patients on this plan can only book consults with doctors whose specialty matches one of these.
                    </p>
                  </div>
                  <div className="col-span-2 flex justify-end gap-2 mt-2">
                    <Button type="button" variant="ghost" onClick={() => { setShowCreate(false); setEditingId(null); }}>Cancel</Button>
                    <Button type="submit" disabled={saving} data-testid="btn-save-plan">
                      {saving ? "Saving…" : isEditing ? "Save changes" : "Save plan"}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardContent className="p-0">
              <table className="w-full text-sm">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="text-left px-3 py-2">Code</th>
                    <th className="text-left px-3 py-2">Name</th>
                    <th className="text-left px-3 py-2">Type</th>
                    <th className="text-left px-3 py-2">Cycle</th>
                    <th className="text-right px-3 py-2">Visits</th>
                    <th className="text-right px-3 py-2">Price</th>
                    <th className="text-left px-3 py-2">Specialties</th>
                    <th className="text-left px-3 py-2">Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {loadingPlans ? (
                    <tr><td colSpan={9} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
                  ) : plans.length === 0 ? (
                    <tr><td colSpan={9} className="px-3 py-6 text-center text-muted-foreground">No plans yet.</td></tr>
                  ) : plans.map((p) => (
                    <tr key={p.id} className="border-t" data-testid={`plan-row-${p.id}`}>
                      <td className="px-3 py-2 font-mono">{p.planCode}</td>
                      <td className="px-3 py-2">{p.planName}</td>
                      <td className="px-3 py-2">{p.planType}</td>
                      <td className="px-3 py-2">{p.cycle}</td>
                      <td className="px-3 py-2 text-right">{p.visitsPerCycle ?? "∞"}</td>
                      <td className="px-3 py-2 text-right">{p.currency} {p.priceAmount}</td>
                      <td className="px-3 py-2 text-xs">
                        {p.specialtiesAllowed && p.specialtiesAllowed.length > 0
                          ? p.specialtiesAllowed.join(", ")
                          : <span className="text-muted-foreground">All</span>}
                      </td>
                      <td className="px-3 py-2">
                        {p.isActive
                          ? <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50">Active</Badge>
                          : <Badge variant="outline">Inactive</Badge>}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => openEdit(p)} data-testid={`btn-edit-${p.id}`}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          {p.isActive ? (
                            <Button size="sm" variant="ghost" onClick={() => void deactivate(p.id)} data-testid={`btn-deactivate-${p.id}`}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="subscribers" className="space-y-4">
          <div className="flex gap-2 items-end">
            <div className="space-y-1">
              <Label htmlFor="filter-patient">Filter by patient ID</Label>
              <Input id="filter-patient" data-testid="input-patient-filter" className="w-48"
                value={patientFilter} onChange={(e) => setPatientFilter(e.target.value)} placeholder="e.g. 123" />
            </div>
            <Button onClick={() => void loadSubs()} data-testid="btn-apply-filter">Apply</Button>
          </div>
          <Card>
            <CardContent className="p-0">
              <table className="w-full text-sm">
                <thead className="bg-muted/40">
                  <tr>
                    <th className="text-left px-3 py-2">ID</th>
                    <th className="text-left px-3 py-2">Patient</th>
                    <th className="text-left px-3 py-2">Plan</th>
                    <th className="text-left px-3 py-2">Status</th>
                    <th className="text-right px-3 py-2">Visits</th>
                    <th className="text-left px-3 py-2">End date</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {loadingSubs ? (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
                  ) : subs.length === 0 ? (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">No subscribers.</td></tr>
                  ) : subs.map((s) => {
                    const remaining = s.visitsAllowed == null
                      ? "∞"
                      : Math.max(0, (s.visitsAllowed + (s.carryForwardVisits ?? 0)) - s.visitsUsed);
                    return (
                      <tr key={s.id} className="border-t" data-testid={`sub-row-${s.id}`}>
                        <td className="px-3 py-2 font-mono">{s.id}</td>
                        <td className="px-3 py-2">#{s.patientId}</td>
                        <td className="px-3 py-2">{s.planCodeSnapshot}</td>
                        <td className="px-3 py-2"><Badge variant="outline">{s.status}</Badge></td>
                        <td className="px-3 py-2 text-right">{s.visitsUsed}/{s.visitsAllowed ?? "∞"} ({remaining} left)</td>
                        <td className="px-3 py-2">{s.endDate}</td>
                        <td className="px-3 py-2 text-right">
                          {s.status === "active" || s.status === "draft" ? (
                            <Button size="sm" variant="ghost" onClick={() => void cancelSub(s.id)} data-testid={`btn-cancel-${s.id}`}>
                              Cancel
                            </Button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
