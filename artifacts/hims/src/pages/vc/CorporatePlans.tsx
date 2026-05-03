import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { Building2, Copy, FileText, KeyRound, Pencil, Plus, RefreshCcw, Receipt, Users } from "lucide-react";
import { VcSubNav } from "./components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

/**
 * Admin page for VC corporate plans (Task #987).
 *
 * Lists corporate plans with seat utilisation + last invoice month and
 * lets an org admin:
 *   - create / edit a plan (full POST/PATCH /vc/corporate/plans body),
 *   - copy the public HR portal link,
 *   - rotate the HR portal token,
 *   - trigger a consolidated invoice run for a given month,
 *   - drill into a plan to see its employees and past invoices.
 *
 * Reads use `vc_settings:view`; writes are gated server-side by
 * `vc_corporate:manage` so unauthorised users will see 403s in the
 * toast. RBAC checks on the buttons themselves are intentionally light
 * — the server is authoritative.
 */

type BillingModel = "prepaid" | "postpaid";

interface Plan {
  id: number;
  contractCode: string;
  corporateName: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  gstin: string | null;
  billingAddress: string | null;
  billingModel: BillingModel;
  visitsPerEmployeePerMonth: number | null;
  maxEmployees: number | null;
  perVisitRate: string | number | null;
  monthlyBaseFee: string | number | null;
  perSeatPrice: string | number | null;
  seatsPurchased: number;
  seatsEnrolled: number;
  gstPercent: string | number;
  currency: string;
  startDate: string;
  endDate: string | null;
  hrPortalToken: string | null;
  hrPortalAdminEmail: string | null;
  crmAccountId: number | null;
  status: string;
  notes: string | null;
  lastInvoiceMonth?: string | null;
}

interface Employee {
  id: number;
  employeeCode: string;
  fullName: string;
  email: string | null;
  department: string | null;
  status: string;
}

interface Invoice {
  id: number;
  billingMonth: string;
  invoiceNo: string;
  status: string;
  totalAmount: string;
  currency: string;
}

interface PlanDraft {
  contractCode: string;
  corporateName: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  gstin: string;
  billingAddress: string;
  billingModel: BillingModel;
  visitsPerEmployeePerMonth: number | null;
  maxEmployees: number | null;
  perVisitRate: number | null;
  monthlyBaseFee: number | null;
  perSeatPrice: number | null;
  seatsPurchased: number;
  gstPercent: number;
  currency: string;
  startDate: string;
  endDate: string;
  hrPortalAdminEmail: string;
  crmAccountId: number | null;
  notes: string;
}

const blankDraft: PlanDraft = {
  contractCode: "",
  corporateName: "",
  contactName: "",
  contactEmail: "",
  contactPhone: "",
  gstin: "",
  billingAddress: "",
  billingModel: "postpaid",
  visitsPerEmployeePerMonth: null,
  maxEmployees: null,
  perVisitRate: null,
  monthlyBaseFee: null,
  perSeatPrice: null,
  seatsPurchased: 0,
  gstPercent: 18,
  currency: "INR",
  startDate: new Date().toISOString().slice(0, 10),
  endDate: "",
  hrPortalAdminEmail: "",
  crmAccountId: null,
  notes: "",
};

function hrPortalLinkFor(token: string | null): string | null {
  if (!token) return null;
  if (typeof window === "undefined") return `/vc/hr/${token}`;
  return `${window.location.origin}/vc/hr/${token}`;
}

function fmtMoney(value: string | number | null | undefined, currency: string): string {
  if (value == null || value === "") return "—";
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return "—";
  return `${currency} ${n.toFixed(2)}`;
}

export default function CorporatePlans() {
  const { toast } = useToast();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<"active" | "archived" | "all">("active");

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState<PlanDraft>(blankDraft);
  const [saving, setSaving] = useState(false);

  const [drillPlan, setDrillPlan] = useState<Plan | null>(null);
  const [drillEmployees, setDrillEmployees] = useState<Employee[]>([]);
  const [drillInvoices, setDrillInvoices] = useState<Invoice[]>([]);
  const [drillLoading, setDrillLoading] = useState(false);

  const [invoicePlan, setInvoicePlan] = useState<Plan | null>(null);
  const [invoiceMonth, setInvoiceMonth] = useState<string>(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });
  const [invoiceRunning, setInvoiceRunning] = useState(false);

  const isEditing = useMemo(() => editingId != null, [editingId]);

  async function loadPlans() {
    setLoading(true);
    try {
      const r = await authFetch(`${API}/vc/corporate/plans`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = (await r.json()) as { rows: Plan[] };
      setPlans(j.rows ?? []);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Failed to load corporate plans", description: msg, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadPlans();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openCreate() {
    setEditingId(null);
    setDraft(blankDraft);
    setShowForm(true);
  }

  function openEdit(p: Plan) {
    setEditingId(p.id);
    setDraft({
      contractCode: p.contractCode,
      corporateName: p.corporateName,
      contactName: p.contactName ?? "",
      contactEmail: p.contactEmail ?? "",
      contactPhone: p.contactPhone ?? "",
      gstin: p.gstin ?? "",
      billingAddress: p.billingAddress ?? "",
      billingModel: p.billingModel,
      visitsPerEmployeePerMonth: p.visitsPerEmployeePerMonth,
      maxEmployees: p.maxEmployees,
      perVisitRate: p.perVisitRate == null ? null : Number(p.perVisitRate),
      monthlyBaseFee: p.monthlyBaseFee == null ? null : Number(p.monthlyBaseFee),
      perSeatPrice: p.perSeatPrice == null ? null : Number(p.perSeatPrice),
      seatsPurchased: p.seatsPurchased,
      gstPercent: Number(p.gstPercent ?? 0),
      currency: p.currency,
      startDate: p.startDate,
      endDate: p.endDate ?? "",
      hrPortalAdminEmail: p.hrPortalAdminEmail ?? "",
      crmAccountId: p.crmAccountId,
      notes: p.notes ?? "",
    });
    setShowForm(true);
  }

  async function submitPlan(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const body = {
        contractCode: draft.contractCode.trim(),
        corporateName: draft.corporateName.trim(),
        contactName: draft.contactName.trim() || null,
        contactEmail: draft.contactEmail.trim() || null,
        contactPhone: draft.contactPhone.trim() || null,
        gstin: draft.gstin.trim() || null,
        billingAddress: draft.billingAddress.trim() || null,
        billingModel: draft.billingModel,
        visitsPerEmployeePerMonth: draft.visitsPerEmployeePerMonth,
        maxEmployees: draft.maxEmployees,
        perVisitRate: draft.perVisitRate,
        monthlyBaseFee: draft.monthlyBaseFee,
        perSeatPrice: draft.perSeatPrice,
        seatsPurchased: draft.seatsPurchased,
        gstPercent: draft.gstPercent,
        currency: draft.currency,
        startDate: draft.startDate,
        endDate: draft.endDate || null,
        hrPortalAdminEmail: draft.hrPortalAdminEmail.trim() || null,
        crmAccountId: draft.crmAccountId,
        notes: draft.notes.trim() || null,
      };
      const url = isEditing
        ? `${API}/vc/corporate/plans/${editingId}`
        : `${API}/vc/corporate/plans`;
      const method = isEditing ? "PATCH" : "POST";
      const r = await authFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const errBody = await r.json().catch(() => ({}));
        throw new Error(String(errBody?.code ?? errBody?.message ?? r.statusText));
      }
      toast({ title: isEditing ? "Plan updated" : "Plan created" });
      setShowForm(false);
      setEditingId(null);
      setDraft(blankDraft);
      await loadPlans();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: isEditing ? "Update failed" : "Create failed", description: msg, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  async function archivePlan(p: Plan) {
    if (!confirm(`Archive plan ${p.contractCode}? Existing employees keep access until their seat ends.`)) return;
    try {
      const r = await authFetch(`${API}/vc/corporate/plans/${p.id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(String(r.status));
      toast({ title: "Plan archived" });
      await loadPlans();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Archive failed", description: msg, variant: "destructive" });
    }
  }

  async function copyHrLink(p: Plan) {
    const link = hrPortalLinkFor(p.hrPortalToken);
    if (!link) {
      toast({ title: "No HR portal token", description: "Rotate the token to generate a fresh link.", variant: "destructive" });
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      toast({ title: "HR portal link copied", description: link });
    } catch {
      // Fallback for browsers / contexts without clipboard access.
      window.prompt("Copy the HR portal link:", link);
    }
  }

  async function rotateToken(p: Plan) {
    if (!confirm(`Rotate the HR portal token for ${p.corporateName}? The previous link will stop working immediately.`)) return;
    try {
      const r = await authFetch(`${API}/vc/corporate/plans/${p.id}/rotate-token`, { method: "POST" });
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { hrPortalToken: string };
      const link = hrPortalLinkFor(j.hrPortalToken);
      toast({ title: "Token rotated", description: link ? `New link: ${link}` : undefined });
      await loadPlans();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Rotate failed", description: msg, variant: "destructive" });
    }
  }

  function openInvoiceDialog(p: Plan) {
    setInvoicePlan(p);
  }

  async function runInvoice() {
    if (!invoicePlan) return;
    if (!/^\d{4}-\d{2}$/.test(invoiceMonth)) {
      toast({ title: "Invalid month", description: "Use YYYY-MM.", variant: "destructive" });
      return;
    }
    setInvoiceRunning(true);
    try {
      const billingMonth = `${invoiceMonth}-01`;
      const r = await authFetch(`${API}/vc/corporate/plans/${invoicePlan.id}/generate-invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billingMonth }),
      });
      if (!r.ok) {
        const errBody = await r.json().catch(() => ({}));
        throw new Error(String(errBody?.code ?? errBody?.message ?? r.statusText));
      }
      toast({ title: "Invoice generated", description: `${invoicePlan.contractCode} · ${invoiceMonth}` });
      setInvoicePlan(null);
      await loadPlans();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Invoice failed", description: msg, variant: "destructive" });
    } finally {
      setInvoiceRunning(false);
    }
  }

  async function openDrill(p: Plan) {
    setDrillPlan(p);
    setDrillEmployees([]);
    setDrillInvoices([]);
    setDrillLoading(true);
    try {
      const [empRes, invRes] = await Promise.all([
        authFetch(`${API}/vc/corporate/plans/${p.id}/employees`),
        authFetch(`${API}/vc/corporate/plans/${p.id}/invoices`),
      ]);
      if (!empRes.ok) throw new Error(`employees HTTP ${empRes.status}`);
      if (!invRes.ok) throw new Error(`invoices HTTP ${invRes.status}`);
      const emp = (await empRes.json()) as { rows: Employee[] };
      const inv = (await invRes.json()) as { rows: Invoice[] };
      setDrillEmployees(emp.rows ?? []);
      setDrillInvoices(inv.rows ?? []);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      toast({ title: "Failed to load plan detail", description: msg, variant: "destructive" });
    } finally {
      setDrillLoading(false);
    }
  }

  const visiblePlans = useMemo(() => {
    if (filter === "all") return plans;
    if (filter === "archived") return plans.filter((p) => p.status !== "active");
    return plans.filter((p) => p.status === "active");
  }, [plans, filter]);

  return (
    <div className="p-6 space-y-6" data-testid="corporate-plans-page">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Building2 className="h-7 w-7 text-sky-600" />
            Corporate plans
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Manage corporate VC contracts, hand HR portal links to customers, and run consolidated invoices.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => void loadPlans()} data-testid="btn-refresh">
            <RefreshCcw className="h-4 w-4 mr-1" /> Refresh
          </Button>
          <Button onClick={openCreate} data-testid="btn-new-plan">
            <Plus className="h-4 w-4 mr-1" /> New plan
          </Button>
        </div>
      </div>

      <Tabs value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
        <TabsList>
          <TabsTrigger value="active" data-testid="tab-active">Active</TabsTrigger>
          <TabsTrigger value="archived" data-testid="tab-archived">Archived</TabsTrigger>
          <TabsTrigger value="all" data-testid="tab-all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      {showForm ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{isEditing ? "Edit plan" : "Create corporate plan"}</CardTitle>
            <CardDescription>
              All fields map 1:1 to the corporate-plans API. Leave optional fields blank to skip.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={submitPlan} className="grid grid-cols-2 gap-4">
              <Field label="Contract code" required>
                <Input value={draft.contractCode} maxLength={50} required disabled={isEditing}
                  data-testid="input-contract-code"
                  onChange={(e) => setDraft({ ...draft, contractCode: e.target.value })} />
              </Field>
              <Field label="Corporate name" required>
                <Input value={draft.corporateName} maxLength={200} required
                  data-testid="input-corporate-name"
                  onChange={(e) => setDraft({ ...draft, corporateName: e.target.value })} />
              </Field>
              <Field label="Contact name">
                <Input value={draft.contactName} maxLength={150}
                  onChange={(e) => setDraft({ ...draft, contactName: e.target.value })} />
              </Field>
              <Field label="Contact email">
                <Input type="email" value={draft.contactEmail} maxLength={200}
                  onChange={(e) => setDraft({ ...draft, contactEmail: e.target.value })} />
              </Field>
              <Field label="Contact phone">
                <Input value={draft.contactPhone} maxLength={30}
                  onChange={(e) => setDraft({ ...draft, contactPhone: e.target.value })} />
              </Field>
              <Field label="HR portal admin email">
                <Input type="email" value={draft.hrPortalAdminEmail}
                  data-testid="input-hr-admin-email"
                  onChange={(e) => setDraft({ ...draft, hrPortalAdminEmail: e.target.value })} />
              </Field>
              <Field label="GSTIN">
                <Input value={draft.gstin} maxLength={20}
                  onChange={(e) => setDraft({ ...draft, gstin: e.target.value })} />
              </Field>
              <Field label="CRM account ID">
                <Input type="number" min={1} value={draft.crmAccountId ?? ""}
                  onChange={(e) => setDraft({ ...draft, crmAccountId: e.target.value === "" ? null : Number(e.target.value) })} />
              </Field>
              <Field label="Billing model">
                <select className="w-full h-10 border rounded px-2"
                  data-testid="select-billing-model"
                  value={draft.billingModel}
                  onChange={(e) => setDraft({ ...draft, billingModel: e.target.value as BillingModel })}>
                  <option value="postpaid">Postpaid</option>
                  <option value="prepaid">Prepaid</option>
                </select>
              </Field>
              <Field label="Currency">
                <Input value={draft.currency} maxLength={5}
                  onChange={(e) => setDraft({ ...draft, currency: e.target.value.toUpperCase() })} />
              </Field>
              <Field label="Visits / employee / month (blank = unlimited)">
                <Input type="number" min={0} value={draft.visitsPerEmployeePerMonth ?? ""}
                  onChange={(e) => setDraft({ ...draft, visitsPerEmployeePerMonth: e.target.value === "" ? null : Number(e.target.value) })} />
              </Field>
              <Field label="Max employees (blank = no cap)">
                <Input type="number" min={0} value={draft.maxEmployees ?? ""}
                  onChange={(e) => setDraft({ ...draft, maxEmployees: e.target.value === "" ? null : Number(e.target.value) })} />
              </Field>
              <Field label="Seats purchased">
                <Input type="number" min={0} value={draft.seatsPurchased}
                  data-testid="input-seats-purchased"
                  onChange={(e) => setDraft({ ...draft, seatsPurchased: Number(e.target.value || 0) })} />
              </Field>
              <Field label="Per-seat price">
                <Input type="number" min={0} step="0.01" value={draft.perSeatPrice ?? ""}
                  onChange={(e) => setDraft({ ...draft, perSeatPrice: e.target.value === "" ? null : Number(e.target.value) })} />
              </Field>
              <Field label="Per-visit rate">
                <Input type="number" min={0} step="0.01" value={draft.perVisitRate ?? ""}
                  onChange={(e) => setDraft({ ...draft, perVisitRate: e.target.value === "" ? null : Number(e.target.value) })} />
              </Field>
              <Field label="Monthly base fee">
                <Input type="number" min={0} step="0.01" value={draft.monthlyBaseFee ?? ""}
                  onChange={(e) => setDraft({ ...draft, monthlyBaseFee: e.target.value === "" ? null : Number(e.target.value) })} />
              </Field>
              <Field label="GST %">
                <Input type="number" min={0} max={100} step="0.01" value={draft.gstPercent}
                  onChange={(e) => setDraft({ ...draft, gstPercent: Number(e.target.value || 0) })} />
              </Field>
              <Field label="Start date" required>
                <Input type="date" value={draft.startDate} required
                  onChange={(e) => setDraft({ ...draft, startDate: e.target.value })} />
              </Field>
              <Field label="End date">
                <Input type="date" value={draft.endDate}
                  onChange={(e) => setDraft({ ...draft, endDate: e.target.value })} />
              </Field>
              <div className="col-span-2 space-y-1">
                <Label>Billing address</Label>
                <textarea className="w-full min-h-[60px] border rounded px-2 py-1 text-sm"
                  value={draft.billingAddress}
                  onChange={(e) => setDraft({ ...draft, billingAddress: e.target.value })} />
              </div>
              <div className="col-span-2 space-y-1">
                <Label>Notes</Label>
                <textarea className="w-full min-h-[60px] border rounded px-2 py-1 text-sm"
                  value={draft.notes}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })} />
              </div>
              <div className="col-span-2 flex justify-end gap-2 mt-2">
                <Button type="button" variant="ghost" onClick={() => { setShowForm(false); setEditingId(null); }}>Cancel</Button>
                <Button type="submit" disabled={saving} data-testid="btn-save-plan">
                  {saving ? "Saving…" : isEditing ? "Save changes" : "Create plan"}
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
                <th className="text-left px-3 py-2">Contract</th>
                <th className="text-left px-3 py-2">Corporate</th>
                <th className="text-right px-3 py-2">Seats (enrolled / purchased)</th>
                <th className="text-left px-3 py-2">Billing</th>
                <th className="text-left px-3 py-2">Last invoice</th>
                <th className="text-left px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
              ) : visiblePlans.length === 0 ? (
                <tr><td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">No plans.</td></tr>
              ) : visiblePlans.map((p) => {
                const utilisation = p.seatsPurchased > 0
                  ? Math.round((p.seatsEnrolled / p.seatsPurchased) * 100)
                  : 0;
                return (
                  <tr key={p.id} className="border-t" data-testid={`plan-row-${p.id}`}>
                    <td className="px-3 py-2 font-mono">{p.contractCode}</td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className="text-sky-700 hover:underline text-left"
                        onClick={() => void openDrill(p)}
                        data-testid={`btn-drill-${p.id}`}
                      >
                        {p.corporateName}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <span data-testid={`seats-${p.id}`}>
                        {p.seatsEnrolled} / {p.seatsPurchased}
                      </span>
                      <span className="text-xs text-muted-foreground ml-1">({utilisation}%)</span>
                    </td>
                    <td className="px-3 py-2">{p.billingModel}</td>
                    <td className="px-3 py-2">
                      {p.lastInvoiceMonth
                        ? String(p.lastInvoiceMonth).slice(0, 7)
                        : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="px-3 py-2">
                      {p.status === "active"
                        ? <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50">Active</Badge>
                        : <Badge variant="outline">{p.status}</Badge>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1 flex-wrap">
                        <Button size="sm" variant="ghost" title="Copy HR portal link"
                          onClick={() => void copyHrLink(p)}
                          data-testid={`btn-copy-link-${p.id}`}>
                          <Copy className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" title="Rotate HR token"
                          onClick={() => void rotateToken(p)}
                          data-testid={`btn-rotate-${p.id}`}>
                          <KeyRound className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" title="Generate invoice"
                          onClick={() => openInvoiceDialog(p)}
                          data-testid={`btn-invoice-${p.id}`}>
                          <Receipt className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" title="Edit plan"
                          onClick={() => openEdit(p)}
                          data-testid={`btn-edit-${p.id}`}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        {p.status === "active" ? (
                          <Button size="sm" variant="ghost" title="Archive plan"
                            onClick={() => void archivePlan(p)}
                            data-testid={`btn-archive-${p.id}`}>
                            <FileText className="h-4 w-4" />
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Dialog open={drillPlan != null} onOpenChange={(open) => { if (!open) setDrillPlan(null); }}>
        <DialogContent className="max-w-3xl" data-testid="drill-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-5 w-5" />
              {drillPlan?.corporateName} · {drillPlan?.contractCode}
            </DialogTitle>
            <DialogDescription>
              {drillPlan
                ? `${drillPlan.seatsEnrolled} of ${drillPlan.seatsPurchased} seats enrolled · ${drillPlan.billingModel}`
                : null}
            </DialogDescription>
          </DialogHeader>
          {drillLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : drillPlan ? (
            <div className="space-y-6 max-h-[70vh] overflow-y-auto">
              <section>
                <h3 className="text-sm font-semibold mb-2">Employees ({drillEmployees.length})</h3>
                {drillEmployees.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No employees enrolled yet.</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="py-1">Code</th>
                        <th className="py-1">Name</th>
                        <th className="py-1">Department</th>
                        <th className="py-1">Email</th>
                        <th className="py-1">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {drillEmployees.map((e) => (
                        <tr key={e.id} className="border-t" data-testid={`drill-emp-${e.id}`}>
                          <td className="py-1 font-mono text-xs">{e.employeeCode}</td>
                          <td className="py-1">{e.fullName}</td>
                          <td className="py-1">{e.department ?? "—"}</td>
                          <td className="py-1">{e.email ?? "—"}</td>
                          <td className="py-1"><Badge variant="outline">{e.status}</Badge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
              <section>
                <h3 className="text-sm font-semibold mb-2">Invoices ({drillInvoices.length})</h3>
                {drillInvoices.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No invoices issued yet.</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs uppercase text-muted-foreground">
                      <tr>
                        <th className="py-1">Month</th>
                        <th className="py-1">Invoice no.</th>
                        <th className="py-1">Status</th>
                        <th className="py-1 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {drillInvoices.map((inv) => (
                        <tr key={inv.id} className="border-t" data-testid={`drill-inv-${inv.id}`}>
                          <td className="py-1">{String(inv.billingMonth).slice(0, 7)}</td>
                          <td className="py-1 font-mono text-xs">{inv.invoiceNo}</td>
                          <td className="py-1"><Badge variant="outline">{inv.status}</Badge></td>
                          <td className="py-1 text-right">{fmtMoney(inv.totalAmount, inv.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={invoicePlan != null} onOpenChange={(open) => { if (!open) setInvoicePlan(null); }}>
        <DialogContent data-testid="invoice-dialog">
          <DialogHeader>
            <DialogTitle>Generate consolidated invoice</DialogTitle>
            <DialogDescription>
              {invoicePlan
                ? `Run a consolidated invoice for ${invoicePlan.corporateName}.`
                : null}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="invoice-month">Billing month (YYYY-MM)</Label>
            <Input id="invoice-month" type="month" value={invoiceMonth}
              data-testid="input-invoice-month"
              onChange={(e) => setInvoiceMonth(e.target.value)} />
            <p className="text-xs text-muted-foreground">
              The invoice covers all consultations in the selected month plus any monthly base fee.
            </p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setInvoicePlan(null)}>Cancel</Button>
            <Button onClick={() => void runInvoice()} disabled={invoiceRunning} data-testid="btn-run-invoice">
              {invoiceRunning ? "Running…" : "Generate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>
        {label}
        {required ? <span className="text-rose-600 ml-0.5">*</span> : null}
      </Label>
      {children}
    </div>
  );
}
