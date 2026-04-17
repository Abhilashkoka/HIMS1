import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import {
  BarChart3,
  BookOpen,
  Clock,
  DollarSign,
  FileText,
  Building2,
  TrendingUp,
  Plus,
  RefreshCw,
  CheckCircle,
} from "lucide-react";

const API = "/api";

function getToken() {
  return localStorage.getItem("hims_access_token") || "";
}

function authHeaders() {
  return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" };
}

async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

function formatCurrency(n: number | string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n || 0));
}

function formatDate(d: string | null) {
  if (!d) return "--";
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

type Tab = "dashboard" | "ledger" | "aging" | "reconciliation" | "tds" | "corporate";

const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: "dashboard", label: "Dashboard", icon: BarChart3 },
  { id: "ledger", label: "TPA Ledger", icon: BookOpen },
  { id: "aging", label: "Aging Analysis", icon: Clock },
  { id: "reconciliation", label: "Reconciliation", icon: FileText },
  { id: "tds", label: "TDS Tracker", icon: DollarSign },
  { id: "corporate", label: "Corporate Outstanding", icon: Building2 },
];

const TX_TYPE_LABELS: Record<string, string> = {
  claim_submitted: "Claim Submitted",
  settlement_received: "Settlement Received",
  deduction: "Deduction",
  tds: "TDS",
  dispute_credit: "Dispute Credit",
  write_off: "Write-off",
};

const TX_BADGE_COLORS: Record<string, string> = {
  claim_submitted: "bg-blue-100 text-blue-800",
  settlement_received: "bg-green-100 text-green-800",
  deduction: "bg-orange-100 text-orange-800",
  tds: "bg-purple-100 text-purple-800",
  dispute_credit: "bg-cyan-100 text-cyan-800",
  write_off: "bg-red-100 text-red-800",
};

export default function AccountsReceivable() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_reconciliation");
  const [tab, setTab] = useState<Tab>("dashboard");

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Accounts Receivable & Reconciliation</h1>
          <p className="text-sm text-muted-foreground mt-1">TPA receivables, aging analysis, and monthly reconciliation</p>
        </div>
      </div>

      <div className="flex gap-1 border-b">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                tab === t.id
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-4 w-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {tab === "dashboard" && <DashboardTab />}
      {tab === "ledger" && <LedgerTab />}
      {tab === "aging" && <AgingTab />}
      {tab === "reconciliation" && <ReconciliationTab />}
      {tab === "tds" && <TdsTrackerTab />}
      {tab === "corporate" && <CorporateTab />}
    </div>
  );
}

function DashboardTab() {
  const { data, isLoading } = useQuery({
    queryKey: ["ar-dashboard"],
    queryFn: () => apiFetch("/ar/dashboard"),
  });

  if (isLoading) return <div className="text-sm text-muted-foreground">Loading...</div>;

  const cards = [
    { label: "Total Outstanding", value: formatCurrency(data?.totalOutstanding || 0), icon: TrendingUp, color: "text-blue-600" },
    { label: "This Month Submitted", value: formatCurrency(data?.monthSubmitted || 0), icon: FileText, color: "text-green-600" },
    { label: "This Month Received", value: formatCurrency(data?.monthReceived || 0), icon: DollarSign, color: "text-emerald-600" },
    { label: "Overdue > 90 Days", value: formatCurrency(data?.overdue90 || 0), icon: Clock, color: "text-red-600" },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <Card key={c.label}>
              <CardContent className="pt-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-xs text-muted-foreground uppercase tracking-wide">{c.label}</p>
                    <p className={`text-2xl font-bold mt-1 ${c.color}`}>{c.value}</p>
                  </div>
                  <Icon className={`h-8 w-8 ${c.color} opacity-20`} />
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Summary</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Total Submitted</span><span className="font-medium">{formatCurrency(data?.totalSubmitted || 0)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Total Received</span><span className="font-medium">{formatCurrency(data?.totalReceived || 0)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Total Deductions</span><span className="font-medium">{formatCurrency(data?.totalDeductions || 0)}</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Total TDS</span><span className="font-medium">{formatCurrency(data?.totalTds || 0)}</span></div>
              <div className="border-t pt-2 flex justify-between font-semibold"><span>Net Outstanding</span><span>{formatCurrency(data?.totalOutstanding || 0)}</span></div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Top TPA Outstanding</CardTitle>
          </CardHeader>
          <CardContent>
            {data?.topTpas?.length > 0 ? (
              <div className="space-y-2">
                {data.topTpas.map((t: any) => (
                  <div key={t.id} className="flex justify-between items-center text-sm">
                    <span>{t.tpa_name}</span>
                    <span className="font-medium">{formatCurrency(t.outstanding)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No outstanding receivables</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function LedgerTab() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_reconciliation");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filters, setFilters] = useState({ tpa_id: "", from_date: "", to_date: "" });
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({ tpaId: "", transactionType: "", amount: "", transactionDate: "", referenceNumber: "", narration: "" });

  const { data: options } = useQuery({ queryKey: ["ar-options"], queryFn: () => apiFetch("/ar/lookup-options") });

  const params = new URLSearchParams();
  if (filters.tpa_id) params.set("tpa_id", filters.tpa_id);
  if (filters.from_date) params.set("from_date", filters.from_date);
  if (filters.to_date) params.set("to_date", filters.to_date);

  const { data: ledger, isLoading } = useQuery({
    queryKey: ["ar-ledger", filters],
    queryFn: () => apiFetch(`/ar/ledger?${params.toString()}`),
  });

  const createMut = useMutation({
    mutationFn: (d: any) => apiFetch("/ar/ledger", { method: "POST", body: JSON.stringify(d) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ar-ledger"] }); qc.invalidateQueries({ queryKey: ["ar-dashboard"] }); setShowNew(false); setForm({ tpaId: "", transactionType: "", amount: "", transactionDate: "", referenceNumber: "", narration: "" }); toast({ title: "Transaction recorded" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-end gap-3 flex-wrap">
        <div className="w-48">
          <Label className="text-xs">TPA</Label>
          <Select value={filters.tpa_id || "all"} onValueChange={(v) => setFilters((p) => ({ ...p, tpa_id: v === "all" ? "" : v }))}>
            <SelectTrigger className="mt-1"><SelectValue placeholder="All TPAs" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All TPAs</SelectItem>
              {options?.tpas?.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs">From</Label>
          <Input type="date" className="mt-1 w-40" value={filters.from_date} onChange={(e) => setFilters((p) => ({ ...p, from_date: e.target.value }))} />
        </div>
        <div>
          <Label className="text-xs">To</Label>
          <Input type="date" className="mt-1 w-40" value={filters.to_date} onChange={(e) => setFilters((p) => ({ ...p, to_date: e.target.value }))} />
        </div>
        {canWrite && <Button size="sm" onClick={() => setShowNew(true)}>
          <Plus className="h-4 w-4 mr-1" /> New Entry
        </Button>}
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>TPA</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Reference</TableHead>
                  <TableHead>Narration</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead>Sync</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ledger?.length === 0 && (
                  <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">No ledger entries</TableCell></TableRow>
                )}
                {ledger?.map((row: any) => (
                  <TableRow key={row.id}>
                    <TableCell className="text-sm">{formatDate(row.transaction_date)}</TableCell>
                    <TableCell className="text-sm">{row.tpa_name || "--"}</TableCell>
                    <TableCell>
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${TX_BADGE_COLORS[row.transaction_type] || "bg-gray-100"}`}>
                        {TX_TYPE_LABELS[row.transaction_type] || row.transaction_type}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm font-mono">{row.reference_number || "--"}</TableCell>
                    <TableCell className="text-sm max-w-[200px] truncate">{row.narration || "--"}</TableCell>
                    <TableCell className={`text-sm text-right font-medium ${row.transaction_type === 'claim_submitted' || row.transaction_type === 'dispute_credit' ? 'text-blue-600' : 'text-green-600'}`}>
                      {row.transaction_type === 'claim_submitted' || row.transaction_type === 'dispute_credit' ? '' : '-'}{formatCurrency(row.amount)}
                    </TableCell>
                    <TableCell className="text-sm text-right font-medium">{formatCurrency(row.running_balance)}</TableCell>
                    <TableCell>
                      <Badge variant={row.finance_sync_status === 'synced' ? 'default' : row.finance_sync_status === 'failed' ? 'destructive' : 'secondary'} className="text-xs">
                        {row.finance_sync_status}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Dialog open={showNew} onOpenChange={setShowNew}>
        <DialogContent>
          <DialogHeader><DialogTitle>New Ledger Entry</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>TPA</Label>
              <Select value={form.tpaId || "none"} onValueChange={(v) => setForm((p) => ({ ...p, tpaId: v === "none" ? "" : v }))}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select TPA" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Select TPA</SelectItem>
                  {options?.tpas?.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Transaction Type</Label>
              <Select value={form.transactionType || "none"} onValueChange={(v) => setForm((p) => ({ ...p, transactionType: v === "none" ? "" : v }))}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select type" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Select type</SelectItem>
                  {Object.entries(TX_TYPE_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Amount</Label>
                <Input type="number" className="mt-1" value={form.amount} onChange={(e) => setForm((p) => ({ ...p, amount: e.target.value }))} />
              </div>
              <div>
                <Label>Date</Label>
                <Input type="date" className="mt-1" value={form.transactionDate} onChange={(e) => setForm((p) => ({ ...p, transactionDate: e.target.value }))} />
              </div>
            </div>
            <div>
              <Label>Reference Number</Label>
              <Input className="mt-1" value={form.referenceNumber} onChange={(e) => setForm((p) => ({ ...p, referenceNumber: e.target.value }))} />
            </div>
            <div>
              <Label>Narration</Label>
              <Textarea className="mt-1" rows={2} value={form.narration} onChange={(e) => setForm((p) => ({ ...p, narration: e.target.value }))} />
            </div>
            <Button
              className="w-full"
              disabled={!form.tpaId || !form.transactionType || !form.amount || createMut.isPending}
              onClick={() => createMut.mutate(form)}
            >
              {createMut.isPending ? "Recording..." : "Record Entry"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AgingTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: aging, isLoading } = useQuery({ queryKey: ["ar-aging"], queryFn: () => apiFetch("/ar/aging") });

  const snapshotMut = useMutation({
    mutationFn: () => apiFetch("/ar/aging/snapshot", { method: "POST" }),
    onSuccess: (d) => { toast({ title: `Snapshot saved (${d.count} TPAs)` }); qc.invalidateQueries({ queryKey: ["ar-aging"] }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const totals = aging?.reduce((acc: any, r: any) => ({
    b030: acc.b030 + Number(r.bucket_0_30 || 0),
    b3160: acc.b3160 + Number(r.bucket_31_60 || 0),
    b6190: acc.b6190 + Number(r.bucket_61_90 || 0),
    b91180: acc.b91180 + Number(r.bucket_91_180 || 0),
    b180: acc.b180 + Number(r.bucket_above_180 || 0),
    total: acc.total + Number(r.total_outstanding || 0),
  }), { b030: 0, b3160: 0, b6190: 0, b91180: 0, b180: 0, total: 0 }) || {};

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-medium">Aging Analysis by TPA</h2>
        <Button size="sm" variant="outline" onClick={() => snapshotMut.mutate()} disabled={snapshotMut.isPending}>
          <RefreshCw className={`h-4 w-4 mr-1 ${snapshotMut.isPending ? 'animate-spin' : ''}`} /> Save Snapshot
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>TPA</TableHead>
                  <TableHead className="text-right">0-30 Days</TableHead>
                  <TableHead className="text-right">31-60 Days</TableHead>
                  <TableHead className="text-right">61-90 Days</TableHead>
                  <TableHead className="text-right">91-180 Days</TableHead>
                  <TableHead className="text-right">{">"} 180 Days</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {aging?.length === 0 && (
                  <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground py-8">No outstanding claims</TableCell></TableRow>
                )}
                {aging?.map((row: any) => (
                  <TableRow key={row.tpa_id}>
                    <TableCell className="text-sm font-medium">{row.tpa_name}</TableCell>
                    <TableCell className="text-sm text-right">
                      {formatCurrency(row.bucket_0_30)}
                      {Number(row.count_0_30) > 0 && <span className="text-xs text-muted-foreground ml-1">({row.count_0_30})</span>}
                    </TableCell>
                    <TableCell className="text-sm text-right">
                      {formatCurrency(row.bucket_31_60)}
                      {Number(row.count_31_60) > 0 && <span className="text-xs text-muted-foreground ml-1">({row.count_31_60})</span>}
                    </TableCell>
                    <TableCell className="text-sm text-right">
                      {formatCurrency(row.bucket_61_90)}
                      {Number(row.count_61_90) > 0 && <span className="text-xs text-muted-foreground ml-1">({row.count_61_90})</span>}
                    </TableCell>
                    <TableCell className="text-sm text-right text-orange-600">
                      {formatCurrency(row.bucket_91_180)}
                      {Number(row.count_91_180) > 0 && <span className="text-xs ml-1">({row.count_91_180})</span>}
                    </TableCell>
                    <TableCell className="text-sm text-right text-red-600">
                      {formatCurrency(row.bucket_above_180)}
                      {Number(row.count_above_180) > 0 && <span className="text-xs ml-1">({row.count_above_180})</span>}
                    </TableCell>
                    <TableCell className="text-sm text-right font-semibold">{formatCurrency(row.total_outstanding)}</TableCell>
                  </TableRow>
                ))}
                {aging?.length > 0 && (
                  <TableRow className="bg-muted/50 font-semibold">
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right">{formatCurrency(totals.b030)}</TableCell>
                    <TableCell className="text-right">{formatCurrency(totals.b3160)}</TableCell>
                    <TableCell className="text-right">{formatCurrency(totals.b6190)}</TableCell>
                    <TableCell className="text-right text-orange-600">{formatCurrency(totals.b91180)}</TableCell>
                    <TableCell className="text-right text-red-600">{formatCurrency(totals.b180)}</TableCell>
                    <TableCell className="text-right">{formatCurrency(totals.total)}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ReconciliationTab() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_reconciliation");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filterTpa, setFilterTpa] = useState("");
  const [filterYear, setFilterYear] = useState(String(new Date().getFullYear()));
  const [showGenerate, setShowGenerate] = useState(false);
  const [genForm, setGenForm] = useState({ tpaId: "", month: String(new Date().getMonth() + 1), year: String(new Date().getFullYear()) });
  const [editId, setEditId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState({ discrepancyAmount: "", discrepancyNotes: "", status: "" });

  const { data: options } = useQuery({ queryKey: ["ar-options"], queryFn: () => apiFetch("/ar/lookup-options") });

  const params = new URLSearchParams();
  if (filterTpa) params.set("tpa_id", filterTpa);
  if (filterYear) params.set("year", filterYear);

  const { data: recons, isLoading } = useQuery({
    queryKey: ["ar-reconciliation", filterTpa, filterYear],
    queryFn: () => apiFetch(`/ar/reconciliation?${params.toString()}`),
  });

  const generateMut = useMutation({
    mutationFn: (d: any) => apiFetch("/ar/reconciliation", { method: "POST", body: JSON.stringify(d) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ar-reconciliation"] }); setShowGenerate(false); toast({ title: "Reconciliation generated" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, ...d }: any) => apiFetch(`/ar/reconciliation/${id}`, { method: "PUT", body: JSON.stringify(d) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["ar-reconciliation"] }); setEditId(null); toast({ title: "Reconciliation updated" }); },
    onError: (e: any) => toast({ title: e.message, variant: "destructive" }),
  });

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  return (
    <div className="space-y-4">
      <div className="flex items-end gap-3 flex-wrap">
        <div className="w-48">
          <Label className="text-xs">TPA</Label>
          <Select value={filterTpa || "all"} onValueChange={(v) => setFilterTpa(v === "all" ? "" : v)}>
            <SelectTrigger className="mt-1"><SelectValue placeholder="All TPAs" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All TPAs</SelectItem>
              {options?.tpas?.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="w-28">
          <Label className="text-xs">Year</Label>
          <Input className="mt-1" value={filterYear} onChange={(e) => setFilterYear(e.target.value)} />
        </div>
        {canWrite && <Button size="sm" onClick={() => setShowGenerate(true)}>
          <Plus className="h-4 w-4 mr-1" /> Generate
        </Button>}
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>TPA</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead className="text-right">Opening</TableHead>
                  <TableHead className="text-right">Submitted</TableHead>
                  <TableHead className="text-right">Received</TableHead>
                  <TableHead className="text-right">Deductions</TableHead>
                  <TableHead className="text-right">TDS</TableHead>
                  <TableHead className="text-right">Closing</TableHead>
                  <TableHead className="text-right">Discrepancy</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recons?.length === 0 && (
                  <TableRow><TableCell colSpan={11} className="text-center text-muted-foreground py-8">No reconciliation records</TableCell></TableRow>
                )}
                {recons?.map((r: any) => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm">{r.tpa_name}</TableCell>
                    <TableCell className="text-sm">{MONTHS[r.reconciliation_month - 1]} {r.reconciliation_year}</TableCell>
                    <TableCell className="text-sm text-right">{formatCurrency(r.opening_balance)}</TableCell>
                    <TableCell className="text-sm text-right text-blue-600">+{formatCurrency(r.claims_submitted_amount)} ({r.claims_submitted_count})</TableCell>
                    <TableCell className="text-sm text-right text-green-600">-{formatCurrency(r.settlements_received_amount)} ({r.settlements_received_count})</TableCell>
                    <TableCell className="text-sm text-right">-{formatCurrency(r.deductions_amount)}</TableCell>
                    <TableCell className="text-sm text-right">-{formatCurrency(r.tds_amount)}</TableCell>
                    <TableCell className="text-sm text-right font-semibold">{formatCurrency(r.closing_balance)}</TableCell>
                    <TableCell className={`text-sm text-right ${Number(r.discrepancy_amount) !== 0 ? 'text-red-600 font-medium' : ''}`}>
                      {formatCurrency(r.discrepancy_amount)}
                    </TableCell>
                    <TableCell>
                      <Badge variant={r.status === 'approved' ? 'default' : r.status === 'reconciled' ? 'secondary' : 'outline'} className="text-xs">
                        {r.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {r.status !== 'approved' && (
                        <Button size="sm" variant="ghost" onClick={() => { setEditId(r.id); setEditForm({ discrepancyAmount: String(r.discrepancy_amount || 0), discrepancyNotes: r.discrepancy_notes || "", status: r.status }); }}>
                          Edit
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Dialog open={showGenerate} onOpenChange={setShowGenerate}>
        <DialogContent>
          <DialogHeader><DialogTitle>Generate Monthly Reconciliation</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>TPA</Label>
              <Select value={genForm.tpaId || "none"} onValueChange={(v) => setGenForm((p) => ({ ...p, tpaId: v === "none" ? "" : v }))}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="Select TPA" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Select TPA</SelectItem>
                  {options?.tpas?.map((t: any) => <SelectItem key={t.id} value={String(t.id)}>{t.tpa_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Month</Label>
                <Select value={genForm.month} onValueChange={(v) => setGenForm((p) => ({ ...p, month: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {MONTHS.map((m, i) => <SelectItem key={i + 1} value={String(i + 1)}>{m}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Year</Label>
                <Input className="mt-1" value={genForm.year} onChange={(e) => setGenForm((p) => ({ ...p, year: e.target.value }))} />
              </div>
            </div>
            <Button className="w-full" disabled={!genForm.tpaId || generateMut.isPending} onClick={() => generateMut.mutate(genForm)}>
              {generateMut.isPending ? "Generating..." : "Generate Reconciliation"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editId !== null} onOpenChange={() => setEditId(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Update Reconciliation</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Discrepancy Amount</Label>
              <Input type="number" className="mt-1" value={editForm.discrepancyAmount} onChange={(e) => setEditForm((p) => ({ ...p, discrepancyAmount: e.target.value }))} />
            </div>
            <div>
              <Label>Discrepancy Notes</Label>
              <Textarea className="mt-1" rows={3} value={editForm.discrepancyNotes} onChange={(e) => setEditForm((p) => ({ ...p, discrepancyNotes: e.target.value }))} />
            </div>
            <div>
              <Label>Status</Label>
              <Select value={editForm.status} onValueChange={(v) => setEditForm((p) => ({ ...p, status: v }))}>
                <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="draft">Draft</SelectItem>
                  <SelectItem value="reconciled">Reconciled</SelectItem>
                  <SelectItem value="approved">Approved</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button className="w-full" disabled={updateMut.isPending} onClick={() => updateMut.mutate({ id: editId, ...editForm })}>
              {updateMut.isPending ? "Updating..." : "Update"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TdsTrackerTab() {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(String(currentYear));

  const { data: tds, isLoading } = useQuery({
    queryKey: ["ar-tds", year],
    queryFn: () => apiFetch(`/ar/tds-tracker?year=${year}`),
  });

  return (
    <div className="space-y-4">
      <div className="flex items-end gap-3">
        <div>
          <Label className="text-xs">Financial Year Starting</Label>
          <Select value={year} onValueChange={setYear}>
            <SelectTrigger className="mt-1 w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              {[currentYear - 2, currentYear - 1, currentYear].map((y) => (
                <SelectItem key={y} value={String(y)}>FY {y}-{String(y + 1).slice(2)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>TPA</TableHead>
                  <TableHead className="text-right">Q1 (Apr-Jun)</TableHead>
                  <TableHead className="text-right">Q2 (Jul-Sep)</TableHead>
                  <TableHead className="text-right">Q3 (Oct-Dec)</TableHead>
                  <TableHead className="text-right">Q4 (Jan-Mar)</TableHead>
                  <TableHead className="text-right">Total TDS</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tds?.length === 0 && (
                  <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">No TDS records for this financial year</TableCell></TableRow>
                )}
                {tds?.map((row: any) => (
                  <TableRow key={row.tpa_id}>
                    <TableCell className="text-sm font-medium">{row.tpa_name}</TableCell>
                    <TableCell className="text-sm text-right">{formatCurrency(row.q1_tds)}</TableCell>
                    <TableCell className="text-sm text-right">{formatCurrency(row.q2_tds)}</TableCell>
                    <TableCell className="text-sm text-right">{formatCurrency(row.q3_tds)}</TableCell>
                    <TableCell className="text-sm text-right">{formatCurrency(row.q4_tds)}</TableCell>
                    <TableCell className="text-sm text-right font-semibold">{formatCurrency(row.total_tds)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function CorporateTab() {
  const { data: corporates, isLoading } = useQuery({
    queryKey: ["ar-corporate"],
    queryFn: () => apiFetch("/ar/corporate-outstanding"),
  });

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-medium">Corporate Outstanding</h2>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Company</TableHead>
                  <TableHead className="text-right">Credit Limit</TableHead>
                  <TableHead className="text-right">Outstanding</TableHead>
                  <TableHead className="text-right">Available</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {corporates?.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground py-8">No corporate accounts</TableCell></TableRow>
                )}
                {corporates?.map((c: any) => {
                  const available = Number(c.credit_limit || 0) - Number(c.outstanding_balance || 0);
                  return (
                    <TableRow key={c.id}>
                      <TableCell className="text-sm font-medium">{c.company_name}</TableCell>
                      <TableCell className="text-sm text-right">{formatCurrency(c.credit_limit)}</TableCell>
                      <TableCell className="text-sm text-right font-medium">{formatCurrency(c.outstanding_balance)}</TableCell>
                      <TableCell className={`text-sm text-right font-medium ${available < 0 ? 'text-red-600' : 'text-green-600'}`}>
                        {formatCurrency(available)}
                      </TableCell>
                      <TableCell>
                        {c.credit_limit_breached ? (
                          <Badge variant="destructive" className="text-xs">Limit Breached</Badge>
                        ) : (
                          <Badge variant="secondary" className="text-xs">{c.status}</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
